"""Gateway 通道的唯一业务 owner；组合配置、插件运行和 Workspace 精确交接。"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Literal, cast
from uuid import uuid4

from boxteam_plugin_sdk.failures import failure_message

from app.core.failures import report_failure
from app.gateway.channels.configuration import (
    ChannelAccountConfigurationOwner,
    ConfiguredChannelAccount,
)
from app.gateway.channels.registration import (
    _TERMINAL_FLOW_STATES,
    ChannelRegistrationMixin,
    _FlowRecord,
)
from app.gateway.channels.runtime import ChannelPluginRuntimeBridge
from app.gateway.channels.state import (
    ChannelStateOwner,
    chat_state_key,
    delivery_id,
    source_state_key,
)
from app.gateway.channels.values import channel_failure, parse_channel_deadline
from app.gateway.channels.workspace import (
    ChannelWorkspaceBridge,
    WorkspaceReply,
    WorkspaceSubmissionResult,
)
from app.gateway.runtime.service_plugins.runtime import PluginSlot
from app.schemas.gateway.channels import (
    ChannelAccountDTO,
    ChannelAccountMutationRequest,
    ChannelAccountRuntimeStatus,
    ChannelBindingMutationRequest,
    ChannelChatDTO,
    ChannelChatIdentity,
    ChannelFailureDTO,
    ChannelOutboundSegment,
    ChannelProviderDTO,
    ChannelProviderIdentity,
    ChannelProviderRegistration,
    ChannelRegistrationFlowDTO,
    ChannelRuntimeConversation,
    ChannelRuntimeEventDTO,
    ChannelSnapshotDTO,
)
from app.services.infrastructure.config.state import ConfigConflictError

logger = logging.getLogger(__name__)

_MAX_DISCOVERED_CHATS = 256
_TERMINAL_DELIVERY_STATES = frozenset({
    "not_received", "sent", "partial", "failed", "cancelled", "empty", "unknown",
})


def _provider_key(identity: ChannelProviderIdentity) -> tuple[str, str, str]:
    return identity.stable_key


def _slot_provider_key(slot: PluginSlot, provider_id: str) -> tuple[str, str, str]:
    return slot.binding.package_id, slot.binding.plugin_id, provider_id


def _conversation(chat: ChannelChatIdentity, display_name: str) -> ChannelRuntimeConversation:
    return ChannelRuntimeConversation(
        tenant_id=chat.tenant_id,
        conversation_kind=chat.conversation_kind,
        conversation_id=chat.conversation_id,
        topic_id=chat.topic_id,
        display_name=display_name,
    )


class ChannelService(ChannelRegistrationMixin):
    """通道快照、有限操作和来源回复的单一内存协调者。"""

    def __init__(
        self,
        *,
        gateway_id: str,
        state: ChannelStateOwner,
        configuration: ChannelAccountConfigurationOwner,
        workspace: ChannelWorkspaceBridge,
        network_proxy,
    ) -> None:
        self.gateway_id = gateway_id
        self.state = state
        self.configuration = configuration
        self.workspace = workspace
        self._network_proxy = network_proxy
        self.runtime: ChannelPluginRuntimeBridge | None = None
        self._lock = asyncio.Lock()
        self._changed = asyncio.Event()
        self._chats: dict[str, ChannelChatDTO] = {}
        self._flows: dict[str, _FlowRecord] = {}
        self._account_statuses: dict[str, ChannelAccountRuntimeStatus] = {}
        self._runtime_failures: dict[tuple[str, str, str], ChannelFailureDTO] = {}
        self._delivery_tasks: dict[str, asyncio.Task[None]] = {}
        self._started = False
        self._closed = False

    @property
    def changed(self) -> asyncio.Event:
        return self._changed

    def bind_runtime(self, runtime: ChannelPluginRuntimeBridge) -> None:
        if self.runtime is not None:
            raise RuntimeError("通道插件 runtime 已装配")
        self.runtime = runtime

    def _signal(self) -> None:
        changed, self._changed = self._changed, asyncio.Event()
        changed.set()

    def _touch(self) -> None:
        self.state.touch()
        self._signal()

    def _require_runtime(self) -> ChannelPluginRuntimeBridge:
        if self.runtime is None:
            raise RuntimeError("通道插件 runtime 尚未装配")
        return self.runtime

    def _provider_identity(self, slot: PluginSlot, provider_id: str) -> ChannelProviderIdentity:
        return ChannelProviderIdentity(
            package_id=slot.binding.package_id,
            package_version=slot.binding.package_version,
            plugin_id=slot.binding.plugin_id,
            provider_id=provider_id,
        )

    async def start(self) -> None:
        if self._started or self._closed:
            raise RuntimeError("通道 owner 不能重复启动或在关闭后启动")
        self._started = True
        revision = self.state.recover_interrupted_sends()
        pending = self.state.pending_deliveries()
        changed = False
        for item in pending:
            status = item.delivery.status
            if status == "preparing":
                _, transitioned, _ = self.state.mark_submission(
                    chat=item.delivery.chat,
                    source_message_id=item.delivery.source_message_id,
                    status="not_received",
                    failure=channel_failure(
                        "gateway_restarted_before_forwarding",
                        "Gateway 在消息转发前重启；原消息未交给 Workspace，也不会自动补跑",
                    ),
                )
                changed = changed or transitioned
            elif status == "forwarding":
                self._spawn_delivery(
                    item.delivery.chat,
                    item.delivery.source_message_id,
                    self._recover_forwarding(item),
                )
            elif status in {"accepted", "waiting_reply"} and item.delivery.turn_id is not None:
                self._spawn_delivery(
                    item.delivery.chat,
                    item.delivery.source_message_id,
                    self._observe_reply(item),
                )
        if changed or revision:
            self._signal()

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        flow_tasks = [record.poll_task for record in self._flows.values() if record.poll_task is not None]
        delivery_tasks = list(self._delivery_tasks.values())
        for task in (*flow_tasks, *delivery_tasks):
            task.cancel()
        await asyncio.gather(*flow_tasks, *delivery_tasks, return_exceptions=True)
        # 本 owner 的在途发送在取消分支逐笔结清；换代时不能改写新 owner 的发送。
        self._signal()

    def _spawn_delivery(
        self,
        chat: ChannelChatIdentity,
        source_message_id: str,
        operation,
    ) -> None:
        key = source_state_key(chat, source_message_id)
        if key in self._delivery_tasks:
            raise RuntimeError("同一通道来源已经持有交接任务")
        task = asyncio.create_task(operation, name=f"channel-delivery:{key[:16]}")
        self._delivery_tasks[key] = task

        def finished(done: asyncio.Task[None]) -> None:
            if self._delivery_tasks.get(key) is done:
                self._delivery_tasks.pop(key, None)
            if done.cancelled():
                return
            error = done.exception()
            if error is not None:
                report_failure(error, detail="通道来源交接任务异常退出", diagnostic_logger=logger)

        task.add_done_callback(finished)

    def _providers(self) -> list[ChannelProviderDTO]:
        runtime = self._require_runtime().runtime
        providers: list[ChannelProviderDTO] = []
        for slot in runtime.slots.values():
            declaration = slot.declaration
            if slot.binding.workspace_id is not None or declaration is None:
                continue
            for contributed in declaration.contributes.channels:
                identity = self._provider_identity(slot, contributed.id)
                registration = slot.channel_registrations.get(contributed.id)
                failure = self._runtime_failures.get(identity.stable_key)
                if failure is None and slot.error:
                    failure = channel_failure("plugin_runtime_failed", slot.error)
                state = cast(
                    Literal["installed", "starting", "ready", "stopping", "stopped", "failed", "unavailable"],
                    slot.state,
                )
                if slot.state == "ready" and (failure is not None or registration is None):
                    state = "failed"
                providers.append(ChannelProviderDTO(
                    identity=identity,
                    name=contributed.name,
                    service_id=contributed.service_id,
                    contract_version=contributed.contract_version,
                    registration_methods=list(contributed.registration_methods),
                    capabilities=list(contributed.capabilities),
                    runtime_state=state,
                    instance_id=slot.receipt.instance_id if slot.receipt is not None else None,
                    registration_id=(
                        registration.registration_id
                        if isinstance(registration, ChannelProviderRegistration) else None
                    ),
                    failure=failure,
                ))
        providers.sort(key=lambda item: item.identity.stable_key)
        return providers

    @staticmethod
    def _provider_for_account(
        account: ConfiguredChannelAccount,
        providers: list[ChannelProviderDTO],
    ) -> ChannelProviderDTO | None:
        return next((provider for provider in providers if provider.identity.stable_key == (
            account.package_id, account.plugin_id, account.provider_id,
        )), None)

    def _accounts(
        self,
        providers: list[ChannelProviderDTO],
    ) -> list[ChannelAccountDTO]:
        result = []
        for account in self.configuration.accounts():
            provider = self._provider_for_account(account, providers)
            identity = (
                provider.identity if provider is not None else ChannelProviderIdentity(
                    package_id=account.package_id,
                    package_version="",
                    plugin_id=account.plugin_id,
                    provider_id=account.provider_id,
                )
            )
            status = self._account_statuses.get(account.account_id)
            failure = status.failure if status is not None else None
            if provider is None or provider.runtime_state != "ready":
                connection_state = "unavailable"
                failure = failure or (provider.failure if provider is not None else channel_failure(
                    "provider_unavailable", "账号所属通道 provider 当前不可用",
                ))
            elif status is not None:
                connection_state = status.connection_state
            elif account.connect_enabled:
                connection_state = "connecting"
            else:
                connection_state = "saved"
            result.append(ChannelAccountDTO(
                account_id=account.account_id,
                provider=identity,
                platform_identity=account.platform_identity,
                tenant_id=account.tenant_id,
                display_name=account.display_name,
                registration_method=account.registration_method,
                connect_enabled=account.connect_enabled,
                connection_state=connection_state,
                revision=account.revision,
                credentials_configured=account.credentials_configured,
                failure=failure,
            ))
        result.sort(key=lambda item: item.account_id)
        return result

    async def snapshot(self) -> ChannelSnapshotDTO:
        async with self._lock:
            revision, bindings, deliveries = self.state.snapshot()
            providers = self._providers()
            accounts = self._accounts(providers)
            writable = [
                source.source_key
                for source in sorted(
                    self.configuration.reload.config.source_details,
                    key=lambda item: item.precedence,
                    reverse=True,
                )
                if source.source_key is not None and source.source_key != "inline:0"
            ]
            return ChannelSnapshotDTO(
                gateway_id=self.gateway_id,
                revision=str(revision),
                configuration_revision=self.configuration.reload.config.revision,
                writable_source_keys=writable,
                providers=providers,
                accounts=accounts,
                chats=sorted(self._chats.values(), key=lambda item: chat_state_key(item.identity)),
                bindings=list(bindings),
                deliveries=list(deliveries),
                flows=[
                    record.flow for _, record in sorted(self._flows.items())
                ],
            )

    async def mutate_account(
        self,
        request: ChannelAccountMutationRequest,
    ) -> ChannelSnapshotDTO:
        account = self.configuration.account(request.account_id)
        if account.revision != request.expected_account_revision:
            raise ConfigConflictError("账号 revision 冲突，请重新读取通道快照")
        if request.action == "delete":
            await self.configuration.delete(account=account, mutation=request.config)
            self.state.remove_account(account_id=account.account_id)
            cancelled_flows: list[ChannelRegistrationFlowDTO] = []
            poll_tasks: list[asyncio.Task[None]] = []
            async with self._lock:
                self._account_statuses.pop(account.account_id, None)
                self._chats = {
                    key: chat for key, chat in self._chats.items()
                    if chat.identity.account_id != account.account_id
                }
                for record in self._flows.values():
                    if (record.account_id != account.account_id
                            or record.flow.status in _TERMINAL_FLOW_STATES):
                        continue
                    cancelled_flows.append(record.flow)
                    if record.poll_task is not None:
                        record.poll_task.cancel()
                        poll_tasks.append(record.poll_task)
                        record.poll_task = None
                    record.flow = record.flow.model_copy(update={
                        "status": "cancelled",
                        "next_action": "done",
                        "failure": channel_failure(
                            "account_deleted",
                            "通道账号已删除，关联注册操作已取消",
                        ),
                    })
                self._cancel_terminal_delivery_tasks(account_id=account.account_id)
                self._touch()
            if poll_tasks:
                await asyncio.gather(*poll_tasks, return_exceptions=True)
            for flow in cancelled_flows:
                try:
                    settled = await self._cancel_flow_candidate(flow)
                except asyncio.CancelledError:
                    raise
                except Exception as error:  # noqa: BLE001 — 删除已提交，候选释放失败必须留在 flow 中。
                    report_failure(
                        error,
                        detail="已删除账号的通道注册候选释放失败",
                        diagnostic_logger=logger,
                    )
                    async with self._lock:
                        current = self._flows.get(flow.flow_id)
                        if current is not None:
                            current.flow = current.flow.model_copy(update={
                                "status": "failed",
                                "failure": channel_failure(
                                    "account_delete_flow_release_failed",
                                    "通道账号已删除，但关联注册候选释放失败: "
                                    + failure_message(error),
                                ),
                            })
                            self._touch()
                else:
                    async with self._lock:
                        current = self._flows.get(flow.flow_id)
                        if current is not None:
                            current.flow = settled
                            self._touch()
            return await self.snapshot()
        enabled = request.action == "start"
        await self.configuration.set_connect_enabled(
            account=account,
            enabled=enabled,
            mutation=request.config,
        )
        if not enabled:
            self.state.stop_account(
                account_id=account.account_id,
                code="account_stopped",
                message="通道账号已停止，原执行结果不再发送",
            )
            async with self._lock:
                self._cancel_terminal_delivery_tasks(account_id=account.account_id)
                self._signal()
        return await self.snapshot()

    async def mutate_binding(
        self,
        request: ChannelBindingMutationRequest,
        *,
        request_id: str,
    ) -> ChannelSnapshotDTO:
        if chat_state_key(request.chat) not in self._chats and self.state.binding(request.chat) is None:
            raise LookupError("通道聊天尚未在当前 Gateway 发现")
        if request.action == "unbind":
            self.state.unbind(chat=request.chat, expected_revision=request.expected_revision)
        else:
            assert request.binding_target is not None
            if request.binding_target.gateway_id != self.gateway_id:
                raise ValueError("通道绑定目标必须属于当前 Gateway")
            target = await self.workspace.resolve_target(
                request.binding_target,
                request_id=request_id,
            )
            async with self._lock:
                account = self.configuration.account(request.chat.account_id)
                if (
                    account.package_id,
                    account.plugin_id,
                    account.provider_id,
                ) != request.chat.provider.stable_key:
                    raise ValueError("通道聊天不属于原账号 provider")
                if (chat_state_key(request.chat) not in self._chats
                        and self.state.binding(request.chat) is None):
                    raise LookupError("通道聊天已不再可绑定")
                self.state.bind(
                    chat=request.chat,
                    target=target,
                    expected_revision=request.expected_revision,
                )
                self._cancel_terminal_delivery_tasks(chat=request.chat)
                self._signal()
            return await self.snapshot()
        async with self._lock:
            self._cancel_terminal_delivery_tasks(chat=request.chat)
            self._signal()
        return await self.snapshot()

    def _cancel_terminal_delivery_tasks(
        self,
        *,
        chat: ChannelChatIdentity | None = None,
        account_id: str | None = None,
    ) -> None:
        pending = {
            source_state_key(record.delivery.chat, record.delivery.source_message_id)
            for record in self.state.pending_deliveries()
        }
        _, _, deliveries = self.state.snapshot()
        settled = {
            source_state_key(delivery.chat, delivery.source_message_id): delivery
            for delivery in deliveries
        }
        for key, task in tuple(self._delivery_tasks.items()):
            if key in pending:
                continue
            # 终态任务不再需要 Workspace 观察；已开始发送仍在 pending 集合中，不会被取消。
            delivery = settled.get(key)
            record_matches = chat is None and account_id is None
            if delivery is not None:
                record_matches = (
                    chat is not None and chat_state_key(delivery.chat) == chat_state_key(chat)
                    or account_id is not None and delivery.chat.account_id == account_id
                )
            if record_matches:
                task.cancel()

    async def on_statuses(
        self,
        slot: PluginSlot,
        provider_id: str,
        statuses: tuple[ChannelAccountRuntimeStatus, ...],
    ) -> None:
        configured = {
            account.account_id: account for account in self.configuration.accounts()
            if (account.package_id, account.plugin_id, account.provider_id) == (
                slot.binding.package_id, slot.binding.plugin_id, provider_id,
            )
        }
        actual = {status.account_id: status for status in statuses}
        if len(actual) != len(statuses) or set(actual) != set(configured):
            raise ValueError("插件账号状态回执不属于当前完整 provider 账号集合")
        async with self._lock:
            for account_id in configured:
                self._account_statuses[account_id] = actual[account_id]
            self._runtime_failures.pop(_slot_provider_key(slot, provider_id), None)
            self._touch()

    async def on_runtime_change(self, slot: PluginSlot, detail: str | None) -> None:
        providers = (
            [item.id for item in slot.declaration.contributes.channels]
            if slot.declaration is not None else []
        )
        accounts = [
            account for account in self.configuration.accounts()
            if (account.package_id, account.plugin_id) == (
                slot.binding.package_id, slot.binding.plugin_id,
            )
        ]
        async with self._lock:
            for provider_id in providers:
                key = _slot_provider_key(slot, provider_id)
                if detail is None:
                    self._runtime_failures.pop(key, None)
                else:
                    self._runtime_failures[key] = channel_failure(
                        "provider_runtime_unavailable",
                        detail,
                    )
            if detail is not None:
                for account in accounts:
                    self._account_statuses.pop(account.account_id, None)
                    self.state.stop_account(
                        account_id=account.account_id,
                        code="provider_runtime_unavailable",
                        message="通道 provider 已停止或事件观察失败，原执行结果不再发送",
                    )
                    self._cancel_terminal_delivery_tasks(account_id=account.account_id)
                for record in self._flows.values():
                    if record.flow.provider.stable_key[:2] == (
                        slot.binding.package_id, slot.binding.plugin_id,
                    ) and record.flow.status not in _TERMINAL_FLOW_STATES:
                        if record.poll_task is not None:
                            record.poll_task.cancel()
                        record.flow = record.flow.model_copy(update={
                            "status": "failed",
                            "next_action": "done",
                            "failure": channel_failure(
                                "provider_runtime_unavailable",
                                detail,
                            ),
                        })
            self._touch()

    async def on_event(self, slot: PluginSlot, event: ChannelRuntimeEventDTO) -> None:
        if event.kind == "account_status":
            assert event.account_status is not None
            try:
                account = self.configuration.account(event.account_id)
            except LookupError:
                # 配置提交后的 reconcile 可能晚到一个旧账号 stopped 事件；
                # 当前配置已不再归属该账号时只丢弃该事件，不能终止整个 provider 事件流。
                async with self._lock:
                    self._account_statuses.pop(event.account_id, None)
                return
            if (account.package_id, account.plugin_id, account.provider_id) != (
                slot.binding.package_id, slot.binding.plugin_id, event.provider_id,
            ):
                raise ValueError("插件账号状态事件不属于当前 provider")
            if (
                not account.connect_enabled
                and event.account_status.connection_state in {"connecting", "connected"}
            ):
                # stop 配置已提交后，平台重连回调可能晚于 reconcile 的 stopped 回执；
                # 当前期望已经撤销连接，旧状态不能把账号重新投影为连接中或已连接。
                return
            async with self._lock:
                self._account_statuses[event.account_id] = event.account_status
                self._touch()
            return
        message = event.message
        assert message is not None
        if message.historical or message.sender.is_self or message.sender.is_bot or not message.text:
            return
        if (
            message.conversation.conversation_kind == "direct"
            and message.trigger_kind != "direct_text"
        ) or (
            message.conversation.conversation_kind == "group"
            and (message.trigger_kind != "group_mention_text" or not message.mention_verified)
        ):
            return
        try:
            account = self.configuration.account(event.account_id)
        except LookupError:
            # 删除配置前已进入 SDK 队列的迟到消息不再有执行资格；
            # 丢弃该账号事件，不能让一个旧消息终止同 provider 的兄弟账号事件流。
            return
        if (
            account.package_id,
            account.plugin_id,
            account.provider_id,
        ) != (slot.binding.package_id, slot.binding.plugin_id, event.provider_id):
            raise ValueError("通道事件账号不属于当前插件 provider")
        if not account.connect_enabled:
            # stop 写入完成后，SDK 队列中可能仍有旧消息；配置事实已经撤销其准入。
            return
        status = self._account_statuses.get(account.account_id)
        if status is None or status.connection_state != "connected":
            raise ConfigConflictError("通道事件账号当前未连接")
        identity = self._provider_identity(slot, event.provider_id)
        chat = ChannelChatIdentity(
            provider=identity,
            account_id=account.account_id,
            tenant_id=message.conversation.tenant_id or account.tenant_id,
            conversation_kind=message.conversation.conversation_kind,
            conversation_id=message.conversation.conversation_id,
            topic_id=message.conversation.topic_id,
        )
        discovered = ChannelChatDTO(
            identity=chat,
            display_name=message.conversation.display_name,
            last_sender_name=message.sender.display_name,
            preview=message.text[:1000],
            observed_at=message.occurred_at,
            trigger_kind=message.trigger_kind,
        )
        async with self._lock:
            key = chat_state_key(chat)
            chat_changed = self._chats.get(key) != discovered
            self._chats[key] = discovered
            if len(self._chats) > _MAX_DISCOVERED_CHATS:
                oldest = min(self._chats.values(), key=lambda item: (item.observed_at, chat_state_key(item.identity)))
                self._chats.pop(chat_state_key(oldest.identity), None)
                chat_changed = True
            source, created, _ = self.state.record_source(
                chat=chat,
                source_message_id=message.source_message_id,
                reply_deadline_at=message.reply_deadline_at,
                reply_budget=message.reply_budget,
            )
            if created:
                self._signal()
            elif chat_changed:
                self._touch()
            if not created or source.target is None:
                return
            self._spawn_delivery(chat, message.source_message_id, self._forward(source, message))

    async def _forward(self, source, message) -> None:
        try:
            item, _ = self.state.mark_forwarding(
                chat=source.chat,
                source_message_id=source.source_message_id,
            )
            self._signal()
            result = await self.workspace.submit_message(
                target=item.target,
                operation_id=item.delivery.operation_id,
                chat=source.chat,
                inbound=message,
                request_id=uuid4().hex,
            )
            await self._apply_submission(item, result)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 — 已开始转发后的未知结果必须持久结清。
            report_failure(error, detail="通道消息交给 Workspace 失败", diagnostic_logger=logger)
            try:
                _, transitioned, _ = self.state.mark_submission(
                    chat=source.chat,
                    source_message_id=source.source_message_id,
                    status="unknown",
                    failure=channel_failure(
                        "workspace_submission_unknown",
                        failure_message(error),
                    ),
                )
                if transitioned:
                    self._signal()
            except (ConfigConflictError, KeyError):
                pass

    async def _recover_forwarding(self, item) -> None:
        try:
            result = await self.workspace.recover_submission(
                target=item.target,
                operation_id=item.delivery.operation_id,
                request_id=uuid4().hex,
            )
            await self._apply_submission(item, result)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 — 恢复只查一次精确 operation，失败即 unknown。
            report_failure(error, detail="通道 Workspace operation 恢复失败", diagnostic_logger=logger)
            _, transitioned, _ = self.state.mark_submission(
                chat=item.delivery.chat,
                source_message_id=item.delivery.source_message_id,
                status="unknown",
                failure=channel_failure(
                    "workspace_submission_unknown",
                    failure_message(error),
                ),
            )
            if transitioned:
                self._signal()

    async def _apply_submission(self, item, result: WorkspaceSubmissionResult) -> None:
        if result.status == "accepted" and result.turn_id is None:
            raise ValueError("Workspace 已接收回执缺少 turn_id")
        updated, transitioned, _ = self.state.mark_submission(
            chat=item.delivery.chat,
            source_message_id=item.delivery.source_message_id,
            status=result.status,
            turn_id=result.turn_id,
            failure=result.failure,
        )
        if not transitioned:
            return
        self._signal()
        if updated.delivery.status == "waiting_reply":
            await self._observe_reply(updated)

    async def _observe_reply(self, item) -> None:
        turn_id = item.delivery.turn_id
        if turn_id is None:
            raise ValueError("待回复投递缺少 turn_id")
        for attempt in range(2):
            try:
                reply = await self.workspace.wait_for_reply(
                    target=item.target,
                    turn_id=turn_id,
                    request_id=uuid4().hex,
                )
            except asyncio.CancelledError:
                raise
            except Exception as error:  # noqa: BLE001 — 只重新观察同一 Turn 一次，不重投输入或扫描历史。
                report_failure(
                    error,
                    detail=f"通道等待 Workspace 终态失败（{attempt + 1}/2）",
                    diagnostic_logger=logger,
                )
                if attempt == 0:
                    continue
                try:
                    self.state.settle_without_send(
                        chat=item.delivery.chat,
                        source_message_id=item.delivery.source_message_id,
                        status="unknown",
                        failure=channel_failure(
                            "workspace_reply_unknown",
                            failure_message(error),
                        ),
                    )
                    self._signal()
                except ConfigConflictError:
                    pass
                return
            await self._deliver_reply(item, reply)
            return

    @staticmethod
    def _reply_text(reply: WorkspaceReply) -> str:
        labels = {
            "completed": "本次执行已完成，但没有可见正文。",
            "completed_empty": "本次执行已完成，但没有可见正文。",
            "failed": "本次执行失败，请在工作台查看详情。",
            "cancelled": "本次执行已取消。",
            "interrupted": "本次执行已中断。",
            "execution_lost": "本次执行状态已丢失，请在工作台查看详情。",
            "unknown": "本次执行结果无法确认，请在工作台查看详情。",
        }
        if reply.terminal_status not in labels:
            raise ValueError(f"Workspace 回复终态不受支持: {reply.terminal_status}")
        return reply.text or labels[reply.terminal_status]

    async def _deliver_reply(self, item, reply: WorkspaceReply) -> None:
        text = self._reply_text(reply)
        runtime = self._require_runtime()
        try:
            _slot, registration = runtime.registration(item.delivery.chat.provider)
        except (LookupError, TypeError) as error:
            try:
                self.state.settle_without_send(
                    chat=item.delivery.chat,
                    source_message_id=item.delivery.source_message_id,
                    status="failed",
                    failure=channel_failure("provider_unavailable", failure_message(error)),
                )
            except ConfigConflictError:
                return
            self._signal()
            return
        chunks = [
            text[index:index + registration.text_limits.max_segment_characters]
            for index in range(0, len(text), registration.text_limits.max_segment_characters)
        ]
        budget = item.reply_budget
        allowed = registration.text_limits.max_reply_segments
        if budget is not None:
            allowed = min(allowed, budget)
        if allowed <= 0:
            self.state.settle_without_send(
                chat=item.delivery.chat,
                source_message_id=item.delivery.source_message_id,
                status="failed",
                failure=channel_failure(
                    "reply_budget_exhausted",
                    "平台回复次数额度已经用尽",
                ),
            )
            self._signal()
            return
        visible = self._chats.get(chat_state_key(item.delivery.chat))
        conversation = _conversation(
            item.delivery.chat,
            visible.display_name if visible is not None else item.delivery.chat.conversation_id,
        )
        maximum = min(len(chunks), allowed)
        for index in range(maximum):
            if (
                (deadline := parse_channel_deadline(item.reply_deadline_at)) is not None
                and datetime.now(UTC) >= deadline
            ):
                current = self.state.delivery_record(item.delivery.chat, item.delivery.source_message_id)
                self.state.settle_without_send(
                    chat=item.delivery.chat,
                    source_message_id=item.delivery.source_message_id,
                    status="partial" if current is not None and current.delivery.sent_segments else "failed",
                    failure=channel_failure(
                        "reply_deadline_expired",
                        "平台回复期限已过，剩余正文不会发送",
                    ),
                )
                self._signal()
                return
            try:
                self.state.qualify_segment(
                    chat=item.delivery.chat,
                    source_message_id=item.delivery.source_message_id,
                    segment_index=index,
                    total_segments=len(chunks),
                )
            except ConfigConflictError:
                return
            self._signal()
            segment = ChannelOutboundSegment(
                delivery_id=delivery_id(item.delivery.chat, item.delivery.source_message_id),
                segment_index=index,
                text=chunks[index],
            )
            try:
                _started, terminal = await runtime.send_segment(
                    identity=item.delivery.chat.provider,
                    account_id=item.delivery.chat.account_id,
                    conversation=conversation,
                    source_message_id=item.delivery.source_message_id,
                    segment=segment,
                    reply_deadline_at=item.reply_deadline_at,
                    request_id=uuid4().hex,
                )
                if terminal is None:
                    self.state.finish_segment(
                        chat=item.delivery.chat,
                        source_message_id=item.delivery.source_message_id,
                        segment_index=index,
                        result="unknown",
                        failure=channel_failure(
                            "platform_send_unknown",
                            "平台发送已开始但没有取得终态，结果未知且不会自动重放",
                        ),
                    )
                    self._signal()
                    return
                if terminal.kind == "sent":
                    finished, _ = self.state.finish_segment(
                        chat=item.delivery.chat,
                        source_message_id=item.delivery.source_message_id,
                        segment_index=index,
                        result="sent",
                    )
                    self._signal()
                    if finished.delivery.status in _TERMINAL_DELIVERY_STATES:
                        return
                else:
                    self.state.finish_segment(
                        chat=item.delivery.chat,
                        source_message_id=item.delivery.source_message_id,
                        segment_index=index,
                        result="failed",
                        failure=terminal.failure,
                    )
                    self._signal()
                    return
            except asyncio.CancelledError:
                self.state.finish_segment(
                    chat=item.delivery.chat,
                    source_message_id=item.delivery.source_message_id,
                    segment_index=index,
                    result="unknown",
                    failure=channel_failure(
                        "platform_send_cancelled",
                        "平台发送已开始但本地观察被取消，结果未知且不会自动重放",
                    ),
                )
                self._signal()
                raise
            except Exception as error:  # noqa: BLE001 — 取得发送资格后无法证明未发送，保守记 unknown。
                report_failure(error, detail="通道平台发送失败", diagnostic_logger=logger)
                self.state.finish_segment(
                    chat=item.delivery.chat,
                    source_message_id=item.delivery.source_message_id,
                    segment_index=index,
                    result="unknown",
                    failure=channel_failure(
                        "platform_send_unknown",
                        failure_message(error),
                    ),
                )
                self._signal()
                return
        if len(chunks) > maximum:
            self.state.settle_without_send(
                chat=item.delivery.chat,
                source_message_id=item.delivery.source_message_id,
                status="partial",
                failure=channel_failure(
                    "reply_segment_limit",
                    "平台回复分段额度不足，剩余正文请在工作台查看",
                ),
            )
            self._signal()


__all__ = ["ChannelService"]
