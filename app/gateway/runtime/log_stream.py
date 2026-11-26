"""按实际日志文件共享追加观察；首次及重连只交付有界尾部快照。"""

from __future__ import annotations

import asyncio
import codecs
import hashlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from watchfiles import awatch

from app.core.shielded_cleanup import run_sync_shielded
from app.gateway.runtime.log_query import open_runtime_log
from app.services.infrastructure.events.event_channel_service import (
    EventChannelService,
    EventChannelSpec,
    channel_name,
)

MAX_LOG_TAIL_BYTES = 256 * 1024
MAX_LOG_TAIL_LINES = 300


@dataclass(frozen=True)
class LogChunk:
    mode: Literal["snapshot", "append"]
    text: str
    size: int
    updated_at: str | None
    truncated: bool = False


class _LogSource:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.users = 0
        self.ready: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self.channel = EventChannelService().ensure_channel(EventChannelSpec(
            name=channel_name("resource.observe", hashlib.sha256(str(path).encode()).hexdigest()),
            overflow_policy="gap", max_queue_size=16, history_size=0,
        ))
        self.error: Exception | None = None
        self.snapshot = LogChunk("snapshot", "", 0, None)
        self._position: tuple[tuple[str, str], int, int] | None = None
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self.task = asyncio.create_task(self._observe(), name="runtime-log-tail")

    def _read(self) -> LogChunk | None:
        with open_runtime_log(self.path) as (stream, current):
            position = (current.identity, current.size, current.modified_ns)
            if position == self._position:
                return None
            previous = self._position
            reset = previous is None or previous[0] != current.identity or current.size < previous[1] or (
                current.size == previous[1] and current.modified_ns != previous[2]
            ) or current.size - previous[1] > MAX_LOG_TAIL_BYTES
            offset = max(0, current.size - MAX_LOG_TAIL_BYTES) if reset else previous[1]
            stream.seek(offset)
            raw = stream.read(min(MAX_LOG_TAIL_BYTES, current.size - offset))
            if reset:
                self._decoder.reset()
                if offset:
                    # 尾部从完整物理行开始，避免把截断的 UTF-8 或半行显示成新记录。
                    raw = raw.partition(b"\n")[2]
            text = self._decoder.decode(raw)
            self._position = (current.identity, offset + min(MAX_LOG_TAIL_BYTES, current.size - offset), current.modified_ns)
            return LogChunk("snapshot" if reset else "append", text, current.size,
                            datetime.fromtimestamp(current.modified_ns / 1e9, UTC).isoformat(), offset > 0)

    async def _refresh(self) -> None:
        chunk = await run_sync_shielded(self._read)
        if chunk is None:
            return
        text = chunk.text if chunk.mode == "snapshot" else self.snapshot.text + chunk.text
        lines = text.splitlines(keepends=True)
        truncated = chunk.truncated or (chunk.mode == "append" and self.snapshot.truncated)
        if len(lines) > MAX_LOG_TAIL_LINES:
            text = "".join(lines[-MAX_LOG_TAIL_LINES:])
            truncated = True
        if len(text.encode("utf-8")) > MAX_LOG_TAIL_BYTES:
            text = text.encode("utf-8")[-MAX_LOG_TAIL_BYTES:].decode("utf-8", errors="replace")
            truncated = True
        self.snapshot = LogChunk("snapshot", text, chunk.size, chunk.updated_at, truncated)
        self.channel.publish(self.snapshot if chunk.mode == "snapshot" else chunk)

    async def _observe(self) -> None:
        try:
            await self._refresh()
            self.ready.set_result(None)
            async for _ in awatch(self.path.parent, recursive=False,
                                  watch_filter=lambda _change, path: Path(path) == self.path,
                                  debounce=100, step=50, rust_timeout=1000, yield_on_timeout=True):
                # timeout 仅核文件元数据，补足 watch 建立窗口；不探测进程、枚举目录或扫描数据库。
                await self._refresh()
        except Exception as error:  # noqa: BLE001 - 向所有订阅端交付源故障
            self.error = error
            if not self.ready.done():
                self.ready.set_exception(error)
            else:
                self.channel.publish(error)


class RuntimeLogStreams:
    """同一文件的观察与读取不随窗口／工作区别名数量增加。"""

    def __init__(self) -> None:
        self._sources: dict[Path, _LogSource] = {}

    @asynccontextmanager
    async def lifespan(self) -> AsyncIterator[RuntimeLogStreams]:
        try:
            yield self
        finally:
            sources = list(self._sources.values())
            self._sources.clear()
            for source in sources:
                source.task.cancel()
            await asyncio.gather(*(source.task for source in sources), return_exceptions=True)

    async def stream(self, path: Path) -> AsyncIterator[LogChunk]:
        source = self._sources.get(path)
        if source is None:
            source = self._sources[path] = _LogSource(path)
        source.users += 1
        subscription = None
        try:
            await asyncio.shield(source.ready)
            if source.error is not None:
                raise source.error
            subscription = source.channel.subscribe(label="output-log")
            # 无 await 地取得首次快照和订阅；增量只会在它之后进入队列。
            yield source.snapshot
            while True:
                delivery = await subscription.next()
                # 慢端的 gap 会合并通知；源故障仍须按源状态交付，不能被合并掉。
                if source.error is not None:
                    raise source.error
                if delivery.gap:
                    subscription.pending()
                    yield source.snapshot
                elif isinstance(delivery.event, Exception):
                    raise delivery.event
                elif delivery.event is not None:
                    yield delivery.event
        finally:
            if subscription is not None:
                source.channel.unsubscribe(subscription)
            source.users -= 1
            if not source.users:
                if self._sources.get(path) is source:
                    del self._sources[path]
                source.task.cancel()
                await asyncio.gather(source.task, return_exceptions=True)
