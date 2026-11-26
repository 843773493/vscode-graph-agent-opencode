from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterable, Mapping
from datetime import UTC, datetime
from typing import Literal

from app.schemas.internal_v2.node_debug import (
    ExtensionCatalogBindingAuditDTO,
    NodeDebugActionRecordDTO,
    NodeDebugBreakpointDTO,
    NodeDebugSessionManifestDTO,
)
from app.services.infrastructure.events.event_channel_service import (
    EventChannelService,
    EventChannelSpec,
    channel_name,
)
from app.services.infrastructure.node_debug.breakpoint.breakpoints import (
    persistable_breakpoint,
    portable_breakpoint,
)
from app.services.infrastructure.node_debug.configuration.configuration_registry import (
    NodeDebugConfigurationRegistry,
    NodeDebugLaunchSelection,
)
from app.services.infrastructure.node_debug.runtime_state import NodeDebugRuntime
from app.services.infrastructure.node_debug.session.session_store import (
    NodeDebugSessionStore,
)
from app.services.infrastructure.node_debug.session.snapshot import (
    MAX_NODE_DEBUG_ACTIONS,
    append_pending_debug_action,
)
from app.services.infrastructure.node_debug.session.thread_owner import (
    NodeDebugOwner,
    normalize_node_debug_owner,
)


class NodeDebugSessionState:
    """集中保存待安装断点和 manifest 动作历史。

    这些状态属于 SessionThread 运行投影，不属于配置文件 registry。所有读写都
    通过本类的行为方法进行，调用方不会拿到可变 mapping，也不会建立第二份缓存。
    """

    def __init__(
        self,
        *,
        configuration_registry: NodeDebugConfigurationRegistry,
        runtimes: Mapping[NodeDebugOwner, NodeDebugRuntime],
        store: NodeDebugSessionStore | None = None,
    ) -> None:
        self._events = EventChannelService().ensure_channel(EventChannelSpec(
            name=channel_name("resource.observe", "node-debug"), overflow_policy="gap", max_queue_size=1,
        ))
        self._loop: asyncio.AbstractEventLoop | None = None
        self._configuration_registry = configuration_registry
        self._runtimes = runtimes
        self._store = store
        self._pending_breakpoints: dict[NodeDebugOwner, list[NodeDebugBreakpointDTO]] = {}
        self._pending_actions: dict[NodeDebugOwner, list[NodeDebugActionRecordDTO]] = {}

    def notify(self, session_id: str, thread_id: str) -> None:
        if self._loop is not None:
            self._loop.call_soon_threadsafe(self._events.publish, (session_id, thread_id))

    async def changes(self, session_id: str, thread_id: str) -> AsyncIterator[None]:
        self._loop = asyncio.get_running_loop()
        subscription = self._events.subscribe(label="debug-state")
        try:
            yield None
            while True:
                deliveries = (await subscription.next(), *subscription.pending())
                if any(item.gap or item.event == (session_id, thread_id) for item in deliveries):
                    yield None
        finally:
            self._events.unsubscribe(subscription)
            if not self._events.subscriber_ids:
                self._loop = None

    def ensure_loaded(
        self, session_id: str, thread_id: str
    ) -> NodeDebugSessionManifestDTO | None:
        manifest = self._configuration_registry.ensure_loaded(session_id, thread_id)
        if manifest is not None:
            self.set_pending_actions(
                normalize_node_debug_owner(session_id, thread_id),
                manifest.actions,
            )
            self.sync_active_configuration(session_id, thread_id)
        return manifest

    def sync_active_configuration(self, session_id: str, thread_id: str) -> None:
        self.set_pending_breakpoints(
            (session_id, thread_id),
            self._configuration_registry.active_breakpoints(session_id, thread_id),
        )

    def pending_breakpoints(
        self, owner: NodeDebugOwner
    ) -> list[NodeDebugBreakpointDTO]:
        pending_breakpoints = self._pending_breakpoints.get(owner)
        if pending_breakpoints is None:
            return []
        return [
            breakpoint.model_copy(deep=True)
            for breakpoint in pending_breakpoints
        ]

    def set_pending_breakpoints(
        self,
        owner: NodeDebugOwner,
        breakpoints: Iterable[NodeDebugBreakpointDTO],
    ) -> None:
        self._pending_breakpoints[owner] = [
            breakpoint.model_copy(deep=True) for breakpoint in breakpoints
        ]

    def append_pending_breakpoint(
        self, owner: NodeDebugOwner, breakpoint: NodeDebugBreakpointDTO
    ) -> None:
        pending_breakpoints = self._pending_breakpoints.get(owner)
        if pending_breakpoints is None:
            pending_breakpoints = self._pending_breakpoints.setdefault(owner, [])
        pending_breakpoints.append(breakpoint.model_copy(deep=True))

    def find_pending_breakpoint(
        self, owner: NodeDebugOwner, breakpoint_id: str
    ) -> NodeDebugBreakpointDTO | None:
        pending_breakpoints = self._pending_breakpoints.get(owner)
        if pending_breakpoints is None:
            return None
        return next(
            (
                breakpoint.model_copy(deep=True)
                for breakpoint in pending_breakpoints
                if breakpoint.breakpoint_id == breakpoint_id
            ),
            None,
        )

    def replace_pending_breakpoint(
        self,
        owner: NodeDebugOwner,
        breakpoint_id: str,
        replacement: NodeDebugBreakpointDTO,
    ) -> None:
        breakpoints = self._pending_breakpoints.get(owner)
        if breakpoints is None:
            raise ValueError(f"源码断点不存在: {breakpoint_id}")
        for index, breakpoint in enumerate(breakpoints):
            if breakpoint.breakpoint_id == breakpoint_id:
                breakpoints[index] = replacement.model_copy(deep=True)
                return
        raise ValueError(f"源码断点不存在: {breakpoint_id}")

    def remove_pending_breakpoint(
        self, owner: NodeDebugOwner, breakpoint_id: str
    ) -> NodeDebugBreakpointDTO:
        pending_breakpoints = self._pending_breakpoints.get(owner)
        if pending_breakpoints is not None:
            for index, breakpoint in enumerate(pending_breakpoints):
                if breakpoint.breakpoint_id == breakpoint_id:
                    removed = pending_breakpoints.pop(index)
                    if not pending_breakpoints:
                        self._pending_breakpoints.pop(owner, None)
                    return removed.model_copy(deep=True)
        raise ValueError(f"源码断点不存在: {breakpoint_id}")

    def clear_pending_breakpoints(self, owner: NodeDebugOwner) -> int:
        pending_breakpoints = self._pending_breakpoints.pop(owner, None)
        return len(pending_breakpoints) if pending_breakpoints is not None else 0

    def consume_pending_breakpoints(
        self, owner: NodeDebugOwner
    ) -> list[NodeDebugBreakpointDTO]:
        breakpoints = self.pending_breakpoints(owner)
        self._pending_breakpoints.pop(owner, None)
        return breakpoints

    def pending_actions(self, owner: NodeDebugOwner) -> list[NodeDebugActionRecordDTO]:
        pending_actions = self._pending_actions.get(owner)
        if pending_actions is None:
            return []
        return [
            action.model_copy(deep=True)
            for action in pending_actions
        ]

    def set_pending_actions(
        self,
        owner: NodeDebugOwner,
        actions: Iterable[NodeDebugActionRecordDTO],
    ) -> None:
        copied = [action.model_copy(deep=True) for action in actions]
        self._pending_actions[owner] = copied[-MAX_NODE_DEBUG_ACTIONS:]

    def replace_pending_action(
        self,
        owner: NodeDebugOwner,
        index: int,
        replacement: NodeDebugActionRecordDTO,
    ) -> None:
        actions = self._pending_actions.get(owner)
        if actions is None:
            actions = self._pending_actions.setdefault(owner, [])
        actions[index] = replacement.model_copy(deep=True)

    def append_pending_action(
        self,
        session_id: str,
        thread_id: str,
        action: str,
        message: str,
        *,
        actor: Literal["human", "ai", "system"],
        tool_name: str | None = None,
        tool_call_id: str | None = None,
        extension_catalog_binding: ExtensionCatalogBindingAuditDTO | None = None,
        result: Literal["success", "error"] = "success",
    ) -> None:
        # 冷恢复也会追加结算动作；必须先加载原 manifest，避免覆盖方案选择及历史。
        self.ensure_loaded(session_id, thread_id)
        owner = normalize_node_debug_owner(session_id, thread_id)
        actions = self._pending_actions.get(owner)
        if actions is None:
            actions = self._pending_actions.setdefault(owner, [])
        append_pending_debug_action(
            actions,
            session_id=session_id,
            thread_id=thread_id,
            action=action,
            message=message,
            actor=actor,
            tool_name=tool_name,
            tool_call_id=tool_call_id,
            result=result,
            max_actions=MAX_NODE_DEBUG_ACTIONS,
            extension_catalog_binding=extension_catalog_binding,
        )

    def consume_pending_actions(
        self, owner: NodeDebugOwner
    ) -> list[NodeDebugActionRecordDTO]:
        actions = self.pending_actions(owner)
        self._pending_actions.pop(owner, None)
        return actions

    def write_session_manifest(self, session_id: str, thread_id: str) -> None:
        self.notify(session_id, thread_id)
        if self._store is None:
            return
        owner = normalize_node_debug_owner(session_id, thread_id)
        runtime = self._runtimes.get(owner)
        self._store.write_manifest(
            NodeDebugSessionManifestDTO(
                session_id=session_id,
                thread_id=thread_id,
                active_configuration_id=self._configuration_registry.active_id(
                    session_id, thread_id
                ),
                actions=runtime.actions if runtime is not None else self.pending_actions(owner),
                updated_at=datetime.now(UTC),
            )
        )

    def persist_runtime_state(
        self,
        session_id: str,
        thread_id: str,
        runtime: NodeDebugRuntime | None,
    ) -> None:
        owner = normalize_node_debug_owner(session_id, thread_id)
        configuration_id = self._configuration_registry.active_id(session_id, thread_id)
        selection = self._configuration_registry.selection(session_id, thread_id)
        if runtime is not None:
            configuration_id = runtime.configuration_id
            self._configuration_registry.set_active(
                session_id, configuration_id, thread_id
            )
            working_directory = (
                runtime.working_directory.relative_to(runtime.workspace_root).as_posix()
                if runtime.working_directory is not None
                and runtime.working_directory != runtime.workspace_root
                else ""
            )
            selection = NodeDebugLaunchSelection(
                script_path=runtime.relative_script_path,
                working_directory=working_directory,
                launch_profile_name=runtime.launch_profile_name,
                args=list(runtime.args),
            )
            self._configuration_registry.set_selection(owner, selection)
            breakpoints = runtime.breakpoints.values()
        else:
            breakpoints = self.pending_breakpoints(owner)
        if configuration_id is None:
            self.write_session_manifest(session_id, thread_id)
            return
        current = self._configuration_registry.get(
            session_id, thread_id, configuration_id
        )
        normalized_breakpoints = [
            portable_breakpoint(persistable_breakpoint(breakpoint))
            for breakpoint in breakpoints
        ]
        if (
            current.script_path != selection.script_path
            or current.working_directory != (selection.working_directory or "")
            or current.launch_profile_name != selection.launch_profile_name
            or current.args != list(selection.args)
            or current.breakpoints != normalized_breakpoints
        ):
            self._configuration_registry.put(
                session_id,
                current.model_copy(
                    update={
                        "revision": current.revision + 1,
                        "script_path": selection.script_path,
                        "working_directory": selection.working_directory or "",
                        "launch_profile_name": selection.launch_profile_name,
                        "args": list(selection.args),
                        "breakpoints": normalized_breakpoints,
                        "updated_at": datetime.now(UTC),
                    }
                ),
                thread_id,
            )
        self.write_session_manifest(session_id, thread_id)


__all__ = ["NodeDebugSessionState"]
