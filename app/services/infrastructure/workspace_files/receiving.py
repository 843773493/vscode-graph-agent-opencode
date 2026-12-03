"""接收记录与完整性证明由原 Workspace 文件 operation 持有。"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import re
import secrets
import shutil
import time
from collections import OrderedDict
from collections.abc import AsyncIterator
from pathlib import Path, PureWindowsPath
from typing import TYPE_CHECKING

import httpx

from app.core.atomic_fs import fsync_directory, native_io_path
from app.core.exceptions import ForbiddenError
from app.core.failures import mark_public_failure, report_failure
from app.core.file_permissions import restrict_private_path_access
from app.core.path_utils import safe_join
from app.core.resource_uri import file_uri_child, parse_resource_uri
from app.core.shielded_cleanup import run_sync_shielded
from app.schemas.internal_v2.workspace_file_operations import (
    WorkspaceDirectoryKeyDTO,
    WorkspaceFileMutationIntentDTO,
)
from app.schemas.internal_v2.workspace_file_transfers import (
    UPLOAD_LONG_REQUEST_SECONDS,
    UPLOAD_PUBLICATION_AUTH_PATH,
    WorkspaceUploadFile,
    WorkspaceUploadStart,
    upload_chunk_size,
)
from app.services.infrastructure.workspace_files.store import (
    WorkspaceFileOperationConflictError,
    canonical_json,
    digest,
)

if TYPE_CHECKING:
    from app.services.infrastructure.workspace_files.operations import (
        WorkspaceFileOperations,
    )
    from app.services.infrastructure.workspace_files.store import FileOperationRecord

UPLOAD_LIFETIME_SECONDS = 12 * 3600
PROGRESS_EVENT_INTERVAL_SECONDS = 1
PRIVATE_WIRE_NAME = "payload"
PRIVATE_PART_NAME = f".{PRIVATE_WIRE_NAME}.PARTIAL"


class UploadUpstreamError(RuntimeError):
    pass


class UploadIntegrityError(WorkspaceFileOperationConflictError):
    pass


class Up2kEndpoint:
    def __init__(self, url: str, password: str, request_id: str) -> None:
        base = httpx.URL(url)
        if (base.scheme != "http" or base.host != "127.0.0.1" or base.port is None
                or base.path != "/" or base.userinfo or base.query or base.fragment):
            raise ValueError("私有文件接收地址不是预期的本机监听")
        self.base = base
        self.headers = {"PW": password, "X-Request-ID": request_id}

    async def post(
        self, path: str, *, content=None, json=None, headers=None,
        query: bytes | None = None, allowed_status: tuple[int, ...] = (),
    ) -> httpx.Response:
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=55) as client:
                response = await client.post(self.base.copy_with(path=path, query=query), content=content, json=json,
                                             headers={**self.headers, **(headers or {})})
        except httpx.TransportError as error:
            raise UploadUpstreamError("私有文件接收连接中断") from error
        if not response.is_success and response.status_code not in allowed_status:
            raise UploadUpstreamError(f"私有文件接收拒绝请求 (HTTP {response.status_code})")
        return response

    async def unpost(self, path: str) -> None:
        response = await self.post(path, json=[path.lstrip("/")], query=b"delete&unpost&lim=1", allowed_status=(400, 404))
        # 上游进程可能已重启且没有恢复该分片记录。其明确的不存在回执允许清理由 owner 保管的残留文件。
        if response.is_success and response.text.startswith("deleted 1 files"):
            return
        if response.status_code in (400, 404) and "file not found" in response.text:
            return
        raise UploadUpstreamError("未确认私有接收端已撤销未完成文件")


def upload_staging_root(workspace: Path) -> Path:
    return workspace / ".boxteam/navigation/workspace-up2k"


def wire_chunk_hash(raw: bytes) -> str:
    return wire_digest(hashlib.sha512(raw).digest())


def wire_digest(value: bytes) -> str:
    return base64.urlsafe_b64encode(value[:33]).decode("ascii")


def verified_file(path: Path, descriptor: dict) -> dict:
    physical = native_io_path(path)
    sha256 = hashlib.sha256()
    chunk_size = upload_chunk_size(descriptor["size"])
    # Windows 的文件同步要求可写描述符，核验与同步继续使用同一文件身份。
    with physical.open("r+b") as stream:
        before = os.fstat(stream.fileno())
        remaining = descriptor["size"]
        for expected in descriptor["hashes"]:
            width = min(chunk_size, remaining)
            digest_chunk = hashlib.sha512()
            while width:
                raw = stream.read(min(256 * 1024, width))
                if not raw:
                    raise UploadIntegrityError("已接收文件的分片内容被截断")
                digest_chunk.update(raw)
                sha256.update(raw)
                width -= len(raw)
                remaining -= len(raw)
            if wire_digest(digest_chunk.digest()) != expected:
                raise UploadIntegrityError("已接收文件的分片内容校验失败")
        after = os.fstat(stream.fileno())
        if remaining or stream.read(1) or before.st_size != descriptor["size"] or before.st_mtime_ns != after.st_mtime_ns:
            raise UploadIntegrityError("已接收文件的长度或版本发生变化")
        os.fsync(stream.fileno())
    return {"kind": "file", "size": descriptor["size"], "hash": sha256.hexdigest()}


class WorkspaceUploadReceiver:
    def __init__(self, owner: WorkspaceFileOperations) -> None:
        self.owner = owner
        # 固定规模的锁覆盖认领、分片、取消、恢复和接收→发布的交接。
        self._locks = tuple(asyncio.Lock() for _ in range(64))
        self._event_lock = asyncio.Lock()
        self._event_generation: asyncio.Event | None = None
        self._event_batches: OrderedDict[int, list[tuple[int, str, dict]]] = OrderedDict()

    def lock(self, operation_id: str) -> asyncio.Lock:
        return self._locks[hash(operation_id) % len(self._locks)]

    @staticmethod
    def _manifest(files: list[WorkspaceUploadFile], empty_directories: list[str]) -> tuple[list[dict], list[str]]:
        paths: set[tuple[str, ...]] = set()
        def normalized(path: str) -> str:
            parts = path.replace("\\", "/").split("/")
            if (PureWindowsPath(path).drive
                    or any(part in ("", ".", "..") or "\x00" in part for part in parts)):
                raise ValueError("上传文件必须使用目标目录下的非空相对路径")
            key = tuple(os.path.normcase(part) for part in parts)
            if key in paths:
                raise FileExistsError("上传清单包含重复路径")
            paths.add(key)
            return "/".join(parts)

        manifest = [{**item.model_dump(), "path": normalized(item.path)} for item in files]
        directories = [normalized(path) for path in empty_directories]
        if any(parts[:length] in paths for parts in paths for length in range(1, len(parts))):
            raise ValueError("上传清单中文件或空目录同时用作上级目录")
        return manifest, directories

    async def begin(self, path: str, scope: str, payload: WorkspaceUploadStart, actor: str):
        self.owner.require_ready()
        async with self.owner._accept_lock:
            self.owner.require_ready()
            return await run_sync_shielded(self._begin, path, scope, payload, actor)

    def _begin(self, path: str, scope: str, payload: WorkspaceUploadStart, actor: str):
        intent = payload.intent
        key, target = self.owner._target(path, scope, intent, actor)
        if key != intent.directory_key:
            raise WorkspaceFileOperationConflictError("上传意图的目标与原目录路由不一致")
        if actor != "local" and parse_resource_uri(key.path).kind != "files":
            raise ForbiddenError("联邦文件上传只接受普通文件目录")
        files, directories = self._manifest(payload.files, payload.empty_directories)
        request_hash = digest({"kind": "upload", "intent": intent.model_dump(), "files": files,
                               "empty_directories": directories, "client_id": payload.client_id,
                               "server_source": payload.server_source, "source_version": payload.source_version})
        original = self.owner.store.replay(intent.client_operation_id, actor, request_hash)
        if original is not None:
            return original
        root = upload_staging_root(self.owner.workspace)
        if root.resolve() != root:
            raise WorkspaceFileOperationConflictError("工作区的私有接收卷路径已变更")
        try:
            native_io_path(root).mkdir(parents=True, exist_ok=True, mode=0o700)
            restrict_private_path_access(root, is_directory=True)
        except OSError as error:
            detail = f"私有文件接收卷准备失败: error={type(error).__name__}, errno={error.errno}"
            mark_public_failure(error, report_failure(error, detail=detail))
            raise
        transfer = {"files": files, "empty_directories": directories, "server_source": payload.server_source,
                    "source_version": payload.source_version,
                    "client_id": payload.client_id, "sender": None, "sender_actor": None,
                    "expires_at": int(time.time()) + UPLOAD_LIFETIME_SECONDS, "progress": {}}
        # SQLite 持久登记先于任何上游写入。实际暂存叶目录在首次认领后创建。
        return self.owner._accept("upload", key, target, intent, actor, {"transfer": transfer},
                                  root / intent.client_operation_id, request_hash)

    def get(self, operation_id: str, actor: str) -> FileOperationRecord:
        if actor == "local":
            actor = self.owner.store.transfer_actor(operation_id)
        record = self.owner.store.get(operation_id, actor)
        if "transfer" not in record.payload:
            raise KeyError("该操作不是可控制的文件传输")
        return record

    def require_receiving(self, record: FileOperationRecord, sender: str, actor: str) -> None:
        self.owner.require_ready()
        transfer = record.payload["transfer"]
        if record.state != "receiving" or transfer["sender"] != sender or transfer["sender_actor"] != actor:
            raise WorkspaceFileOperationConflictError("文件接收已停止或发送权已变更")
        if transfer.get("pause_requested"):
            raise WorkspaceFileOperationConflictError("文件传输正在等待发送方暂停")
        if record.payload["transfer"]["expires_at"] <= time.time():
            raise WorkspaceFileOperationConflictError("文件接收已过期")
        key = record.payload["target"]
        for item in record.payload["transfer"]["files"]:
            self.owner.paths.native(file_uri_child(key, *item["path"].split("/")), for_write=True)

    def claim(self, record: FileOperationRecord, files: list[WorkspaceUploadFile], actor: str, *, resume: bool = False,
              retry_path: str | None = None) -> str:
        self.owner.require_ready()
        manifest, _ = self._manifest(files, [])
        if retry_path is not None and record.state == "rejected":
            record = self._retry(record, retry_path, manifest)
        if record.state not in ("receiving", "paused"):
            raise WorkspaceFileOperationConflictError("此文件传输已进入发布或已有终态")
        transfer = record.payload["transfer"]
        pause_pending = transfer.get("pause_requested") and time.time() < transfer.get("pause_requested_at", 0) + UPLOAD_LONG_REQUEST_SECONDS
        if (not resume and (record.state == "paused" or transfer.get("pause_requested"))) or pause_pending:
            raise WorkspaceFileOperationConflictError("文件传输已暂停或正在暂停，请显式重新选择源文件")
        if record.payload["transfer"]["expires_at"] <= time.time():
            raise WorkspaceFileOperationConflictError("文件接收已过期")
        if transfer["files"] != manifest or retry_path is not None and retry_path != transfer.get("retry_path"):
            raise WorkspaceFileOperationConflictError("重新选择的文件与原内容清单不一致")
        sender = secrets.token_urlsafe(24)
        root = native_io_path(self.owner._incoming_path(record))
        created = False
        try:
            root.mkdir(mode=0o700)
            created = True
        except FileExistsError:
            if not root.is_dir() or root.is_symlink():
                raise WorkspaceFileOperationConflictError("原传输暂存归属无效") from None
        marker = root / "owner.json"
        expected = canonical_json({"workspace_id": self.owner.workspace_id, "operation_id": record.operation_id})
        if created:
            with marker.open("x", encoding="utf-8") as stream:
                stream.write(expected)
                stream.flush()
                os.fsync(stream.fileno())
            fsync_directory(root)
            fsync_directory(root.parent)
        elif not marker.is_file() or marker.is_symlink() or marker.read_text(encoding="utf-8") != expected:
            raise WorkspaceFileOperationConflictError("原传输暂存归属无效")
        self.owner.store.update_receiving(
            record, state="receiving",
            payload=self._with_transfer(record, sender=sender, sender_actor=actor, pause_requested=False),
        )
        return sender

    def _retry(self, record: FileOperationRecord, path: str, manifest: list[dict]) -> FileOperationRecord:
        transfer = record.payload["transfer"]
        result = next((item for item in record.receipt.items if item.path == path), None)
        if record.receipt.kind != "upload" or record.receipt.effect == "unverified" or result is None or result.state not in {"pending", "conflict"}:
            raise WorkspaceFileOperationConflictError("只能重试原传输中未发布且结果已核实的条目")
        target_uri = record.payload["target"]
        target_address = parse_resource_uri(target_uri)
        relative = "/".join(parse_resource_uri(path).tail_segments[len(target_address.tail_segments):])
        all_files = transfer.get("original_files", transfer["files"])
        all_directories = transfer.get("original_empty_directories", transfer["empty_directories"])
        files = [item for item in all_files if item["path"] == relative or item["path"].startswith(relative + "/")]
        directories = [item for item in all_directories if item == relative or item.startswith(relative + "/")]
        if files != manifest:
            raise WorkspaceFileOperationConflictError("重试条目与原文件内容清单不一致")
        key = WorkspaceDirectoryKeyDTO.model_validate(record.payload["directory_key"])
        with self.owner.paths.access(target_uri), self.owner.observation_lock:
            target = self.owner.paths.native(target_uri, for_write=True)
            destination = native_io_path(self.owner.paths.native(path, for_write=True))
            if destination.exists() or destination.is_symlink():
                raise WorkspaceFileOperationConflictError("重试目标仍存在，请先处理同名文件")
            current = self.owner.observe_directories([(key, target)])[0]
            original = WorkspaceFileMutationIntentDTO.model_validate(record.payload["intent"])
            if original.created_by_operation_id is not None:
                raise WorkspaceFileOperationConflictError("由前序操作创建的目标目录需要重新提交传输")
            intent = WorkspaceFileMutationIntentDTO(
                client_operation_id=record.operation_id, client_sequence=original.client_sequence,
                directory_key=key, expected_directory_revision=current.directory_revision,
            )
            attempt = {**transfer, "files": files, "empty_directories": directories, "original_files": all_files,
                       "original_empty_directories": all_directories, "retry_path": path,
                       "progress": {str(index): {"attempt": secrets.token_hex(8)} for index in range(len(files))},
                       "expires_at": int(time.time()) + UPLOAD_LIFETIME_SECONDS}
            payload = self.owner._prepare("upload", key, target, intent, record.actor, {"transfer": attempt},
                                          self.owner._incoming_path(record), record.payload["request_hash"])
            payload["execution_intent"], payload["intent"] = payload["intent"], record.payload["intent"]
            return self.owner.store.retry_receiving(record, payload)

    @staticmethod
    def _with_transfer(record: FileOperationRecord, **changes) -> dict:
        return {**record.payload, "transfer": {**record.payload["transfer"], **changes}}

    def part(self, record: FileOperationRecord, index: int) -> tuple[Path, dict]:
        files = record.payload["transfer"]["files"]
        if index < 0 or index >= len(files):
            raise KeyError("文件不属于此传输")
        progress = record.payload["transfer"]["progress"].get(str(index), {})
        attempt = progress.get("attempt")
        leaf = str(index) if attempt is None else f"{index}-{attempt}"
        return self.owner._incoming_path(record) / "parts" / leaf, files[index]

    @staticmethod
    def _wire_path(operation_id: str, part: Path) -> str:
        return f"/stage/{operation_id}/parts/{part.name}/"

    async def handshake(self, record: FileOperationRecord, index: int, endpoint: Up2kEndpoint,
                        *, recover_conflict: bool = True) -> list[str]:
        private_part, descriptor = self.part(record, index)
        physical = native_io_path(private_part)
        physical.mkdir(parents=True, exist_ok=True)
        path = self._wire_path(record.operation_id, private_part)
        response = await endpoint.post(path, json={
            "name": PRIVATE_WIRE_NAME, "hash": descriptor["hashes"],
            "size": descriptor["size"], "lmod": 1, "replace": "skip",
        }, allowed_status=(409,))
        if response.status_code == 409:
            if not recover_conflict:
                raise UploadUpstreamError("新建的私有接收目录出现同名冲突")
            # 快照落后时上游可能只留下同名占位，或已交付定稿但丢失最后回执。
            # 只有此任务的定稿通过全量校验才可复用，否则更换该条目的私有接收目录。
            try:
                await run_sync_shielded(verified_file, physical / PRIVATE_WIRE_NAME, descriptor)
            except (UploadIntegrityError, FileNotFoundError):
                await run_sync_shielded(self._reset_part, record, index, private_part, descriptor, None)
                return await self.handshake(
                    self.get(record.operation_id, record.actor), index, endpoint, recover_conflict=False,
                )
            await run_sync_shielded(self._update_progress, record, index, None, [])
            return []
        data = response.json()
        pending, handle = data.get("hash"), data.get("wark")
        if (data.get("purl") != path or data.get("name") != PRIVATE_WIRE_NAME
                or data.get("size") != descriptor["size"]
                or not isinstance(handle, str) or re.fullmatch(r"#[A-Za-z0-9_-]{43}", handle) is None
                or not isinstance(pending, list) or any(item not in descriptor["hashes"] for item in pending)):
            raise UploadUpstreamError("私有文件接收回执与已登记的清单或路径不一致")
        await run_sync_shielded(self._update_progress, record, index, handle, list(dict.fromkeys(pending)))
        return pending

    async def chunk(self, record: FileOperationRecord, index: int, chunk_hash: str, length: int,
                    body: AsyncIterator[bytes], endpoint: Up2kEndpoint) -> None:
        path, descriptor = self.part(record, index)
        progress = record.payload["transfer"]["progress"].get(str(index))
        if progress is None or chunk_hash not in progress["missing"]:
            raise WorkspaceFileOperationConflictError("分片不属于当前缺片清单，请重新握手")
        chunk_size = upload_chunk_size(descriptor["size"])
        offset = descriptor["hashes"].index(chunk_hash) * chunk_size
        if length != min(chunk_size, descriptor["size"] - offset):
            raise ValueError("分片长度与已登记清单不符")

        async def bounded_body() -> AsyncIterator[bytes]:
            remaining = length
            async for data in body:
                remaining -= len(data)
                if remaining < 0:
                    raise ValueError("分片正文超过已登记长度")
                yield data
            if remaining:
                raise ValueError("分片正文短于已登记长度")

        handle = progress["handle"]
        await endpoint.post(self._wire_path(record.operation_id, path), content=bounded_body(),
                            headers={"Content-Type": "application/octet-stream", "Content-Length": str(length),
                                     "X-Up2k-Hash": chunk_hash, "X-Up2k-Wark": handle})
        missing = [item for item in progress["missing"] if item != chunk_hash]
        await run_sync_shielded(self._update_progress, record, index, handle, missing)

    def _update_progress(self, record: FileOperationRecord, index: int, handle: str | None, missing: list[str]) -> None:
        transfer = record.payload["transfer"]
        old = transfer["progress"]
        part = {**old.get(str(index), {}), "handle": handle, "missing": missing}
        if old.get(str(index)) == part:
            return
        now = time.time()
        last = transfer.get("progress_event_at", 0)
        emit = not missing or now - last >= PROGRESS_EVENT_INTERVAL_SECONDS
        self.owner.store.update_receiving(
            record, state="receiving", emit_event=emit,
            payload=self._with_transfer(record, progress={**old, str(index): part}, progress_event_at=now if emit else last),
        )

    def request_pause(self, record: FileOperationRecord):
        transfer = record.payload["transfer"]
        if record.state != "receiving" or transfer.get("pause_requested"):
            return record.receipt
        if transfer["sender"] is None:
            return self._pause(record)
        return self.owner.store.update_receiving(
            record, state="receiving", payload=self._with_transfer(record, pause_requested=True, pause_requested_at=time.time()),
        )

    def _pause(self, record: FileOperationRecord, *, detail: str | None = None):
        return self.owner.store.update_receiving(
            record, state="paused",
            payload=self._with_transfer(record, sender=None, sender_actor=None, pause_requested=False),
            error_detail=detail,
        )

    def sender_stopped(self, record: FileOperationRecord, sender: str, actor: str):
        transfer = record.payload["transfer"]
        if record.state != "receiving" or (transfer["sender"], transfer["sender_actor"]) != (sender, actor):
            return record.receipt
        detail = None if transfer.get("pause_requested") else "源文件发送已中断，可在文件传输中继续"
        return self._pause(record, detail=detail)

    async def cancel(self, record: FileOperationRecord, endpoint: Up2kEndpoint | None):
        if record.state not in ("receiving", "paused"):
            return record.receipt
        if record.state == "receiving":
            await run_sync_shielded(self.request_pause, record)
            record = self.get(record.operation_id, record.actor)
        if endpoint is not None:
            for index, progress in record.payload["transfer"]["progress"].items():
                if progress.get("handle") and progress["missing"]:
                    part, _ = self.part(record, int(index))
                    # 最后一片可能已落盘但回执丢失；私有成品由 Workspace owner 收回。
                    if native_io_path(part / PRIVATE_PART_NAME).is_file():
                        await endpoint.unpost(self._wire_path(record.operation_id, part) + PRIVATE_WIRE_NAME)
        return await run_sync_shielded(self._cancel, record)

    def _cancel(self, record: FileOperationRecord, *, expired: bool = False):
        retry = record.payload["transfer"].get("retry_path") is not None
        receipt = self.owner.store.update_receiving(
            record, state="rejected" if retry else "cancelled", error_code="transfer_expired" if expired else None,
            error_detail="文件接收已过期" if expired else None,
            payload=self._with_transfer(record, sender=None, sender_actor=None, pause_requested=False),
        )
        self.owner._cleanup(record)
        return receipt

    async def collect_expired(self) -> None:
        for operation_id, actor in await run_sync_shielded(self.owner.store.expired_transfers):
            async with self.lock(operation_id):
                record = self.get(operation_id, actor)
                if record.state in ("receiving", "paused"):
                    await run_sync_shielded(self._cancel, record, expired=True)

    async def event_batch(self, after: int, changed: asyncio.Event):
        async with self._event_lock:
            if self._event_generation is not changed:
                self._event_batches.clear()
                self._event_generation = changed
            if after not in self._event_batches:
                self._event_batches[after] = await run_sync_shielded(self.owner.store.transfer_events, after)
                if len(self._event_batches) > 64:
                    self._event_batches.popitem(last=False)
            return self._event_batches[after]

    def _reset_part(self, record: FileOperationRecord, index: int, path: Path, descriptor: dict, detail: str | None) -> None:
        progress = record.payload["transfer"]["progress"]
        reset = {"attempt": secrets.token_hex(8), "missing": list(dict.fromkeys(descriptor["hashes"]))}
        # body 尚未交给发布队列，可以去掉上次完整校验后中断遗留的链接树。
        body = native_io_path(self.owner._incoming_path(record) / "body")
        if body.exists():
            shutil.rmtree(body)
            fsync_directory(body.parent)
        changes = {"sender": None, "sender_actor": None} if detail else {}
        self.owner.store.update_receiving(record, state="paused" if detail else "receiving", error_detail=detail,
                                          payload=self._with_transfer(record, **changes, progress={**progress, str(index): reset}))
        physical = native_io_path(path)
        if physical.exists():
            shutil.rmtree(physical)
            fsync_directory(path.parent)

    async def ready(self, record: FileOperationRecord, gateway_id: str, request_id: str):
        try:
            return await run_sync_shielded(self._verify_and_queue, record, gateway_id, request_id)
        finally:
            # 提交可能已落盘而 HTTP 等待已取消。让发布 worker 在事件循环内醒来读取同一队列。
            self.owner._changed.set()

    def _verify_and_queue(self, record: FileOperationRecord, gateway_id: str, request_id: str):
        incoming = self.owner._incoming_path(record)
        verified = {}
        for index, item in enumerate(record.payload["transfer"]["files"]):
            progress = record.payload["transfer"]["progress"].get(str(index))
            if progress is None or progress["missing"]:
                raise WorkspaceFileOperationConflictError("已登记文件仍有未获确认的分片")
            source, _descriptor = self.part(record, index)
            try:
                verified[item["path"]] = verified_file(source / PRIVATE_WIRE_NAME, item)
            except (UploadIntegrityError, FileNotFoundError) as error:
                detail = "目标暂存无法通过完整性校验，请选择原文件重新续传"
                self._reset_part(record, index, source, item, detail)
                raise UploadIntegrityError(detail) from error
        for index, item in enumerate(record.payload["transfer"]["files"]):
            source, _descriptor = self.part(record, index)
            physical = native_io_path(source / PRIVATE_WIRE_NAME)
            destination = native_io_path(safe_join(incoming / "body", *item["path"].split("/")))
            destination.parent.mkdir(parents=True, exist_ok=True)
            if not destination.exists():
                os.link(physical, destination)
            elif not os.path.samestat(physical.stat(), destination.stat()):
                raise WorkspaceFileOperationConflictError("已准备的接收内容与原文件身份不一致")
            fsync_directory(destination.parent)
        for directory in record.payload["transfer"].get("empty_directories", []):
            destination = native_io_path(safe_join(incoming / "body", *directory.split("/")))
            destination.mkdir(parents=True, exist_ok=True)
            fsync_directory(destination)
            fsync_directory(destination.parent)
            verified[directory] = {"kind": "directory", "children": {}}
        entries = []
        for entry in record.payload["entries"]:
            name = Path(entry["relative_path"]).as_posix()
            manifest = verified.get(name)
            if manifest is None:
                manifest = {"kind": "directory", "children": {}}
                for relative, child in verified.items():
                    if relative.startswith(name + "/"):
                        *directories, leaf = relative[len(name) + 1:].split("/")
                        parent = manifest
                        for segment in directories:
                            parent = parent["children"].setdefault(segment, {"kind": "directory", "children": {}})
                        parent["children"][leaf] = child
            self.owner._validate_destination(
                self.owner.paths.native(file_uri_child(record.payload["target"], *name.split("/")), for_write=True),
                manifest, root_uri=record.payload["target"],
            )
            entries.append({**entry, "source_proof": {"manifest": manifest}})
        fsync_directory(incoming)
        payload = self._with_transfer(record, sender=None, sender_actor=None,
                                      publication_gateway=gateway_id, publication_request_id=request_id)
        return self.owner.store.update_receiving(record, state="queued", payload={**payload, "entries": entries})

    def authorize_publication(self, record: FileOperationRecord) -> None:
        if not record.actor.startswith("federation:"):
            return
        transfer = record.payload["transfer"]
        token = os.environ.get("BOXTEAM_RUNTIME_CONTROL_TOKEN")
        if not token:
            raise WorkspaceFileOperationConflictError("目标工作区缺少 Gateway 发布授权检查凭据")
        gateway = httpx.URL(self.owner.gateway_url())
        if (gateway.scheme not in {"http", "https"} or gateway.host not in {"127.0.0.1", "::1", "localhost"}
                or gateway.userinfo or gateway.path != "/" or gateway.query or gateway.fragment):
            raise WorkspaceFileOperationConflictError("文件发布核验要求 Gateway 的本机控制地址")
        params = {"workspace_id": self.owner.workspace_id, "gateway_id": transfer["publication_gateway"],
                  "peer_gateway_id": record.actor.removeprefix("federation:")}
        request_id = transfer["publication_request_id"]
        try:
            with httpx.Client(trust_env=False, timeout=5) as client:
                response = client.get(gateway.copy_with(path=UPLOAD_PUBLICATION_AUTH_PATH), params=params,
                                      headers={"X-Local-Token": token, "X-Request-ID": request_id})
        except httpx.RequestError as error:
            raise WorkspaceFileOperationConflictError("无法核对目标 Gateway 的当前发布权限") from error
        if response.status_code != 204:
            raise WorkspaceFileOperationConflictError(f"目标 Gateway 未确认当前发布权限 (HTTP {response.status_code})")
        if response.headers.get("X-Request-ID") != request_id:
            raise WorkspaceFileOperationConflictError("文件发布核验的请求身份不一致")
