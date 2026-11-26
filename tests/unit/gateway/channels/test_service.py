"""通道终态正文和精确 Turn 观察的最小业务回归。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import ANY, AsyncMock, MagicMock, call

import pytest

from app.gateway.channels.configuration import (
    ChannelAccountConfigurationOwner,
    ConfiguredChannelAccount,
)
from app.gateway.channels.registration import _FlowRecord
from app.gateway.channels.runtime import ChannelPluginRuntimeBridge
from app.gateway.channels.service import ChannelService
from app.gateway.channels.state import ChannelStateOwner, chat_state_key
from app.gateway.channels.workspace import (
    ChannelWorkspaceBridge,
    WorkspaceReply,
    WorkspaceSubmissionResult,
)
from app.gateway.control.gateway_state import GatewayStateStore
from app.gateway.runtime.service_plugins.runtime import PluginSlot
from app.schemas.gateway.channels import (
    ChannelAccountMutationRequest,
    ChannelAccountRuntimeStatus,
    ChannelBindingMutationRequest,
    ChannelBindingTarget,
    ChannelChatDTO,
    ChannelChatIdentity,
    ChannelProviderIdentity,
    ChannelProviderRegistration,
    ChannelRegistrationFlowCallResult,
    ChannelRegistrationFlowDTO,
    ChannelRegistrationFlowRequest,
    ChannelRuntimeEventDTO,
    ChannelSendEventDTO,
)
from app.schemas.gateway.service_plugin import PluginBinding

GATEWAY_ID = "gateway_00000000000040008000000000000001"
WORKSPACE_ID = "00000000-0000-4000-8000-000000000001"
SESSION_ID = "ses_019c0d94c86473198d801cbee5588f88"
THREAD_ID = "thr_019c0d94c86473198d801cbee5588f88"


def _provider_identity(*, provider_id: str = "fixture.mock") -> ChannelProviderIdentity:
    return ChannelProviderIdentity(
        package_id="proof.channel-fixture",
        package_version="1.0.0",
        plugin_id="fixture",
        provider_id=provider_id,
    )


def _registration_flow(
    *,
    status: str,
    next_action: str,
    expires_at: str | None = None,
    next_poll_at: str | None = None,
) -> ChannelRegistrationFlowDTO:
    return ChannelRegistrationFlowDTO.model_validate({
        "flow_id": "flow-proof",
        "provider": _provider_identity().model_dump(mode="json"),
        "registration_method": "credentials",
        "status": status,
        "next_action": next_action,
        "expires_at": expires_at,
        "next_poll_at": next_poll_at,
    })


def _provider_registration(
    *,
    max_segment_characters: int = 128,
    max_reply_segments: int = 8,
) -> ChannelProviderRegistration:
    return ChannelProviderRegistration.model_validate({
        "provider_id": "fixture.mock",
        "service_id": "fixture",
        "registration_id": "registration",
        "registration_methods": ["credentials"],
        "capabilities": ["direct_text"],
        "text_limits": {
            "max_segment_characters": max_segment_characters,
            "max_reply_segments": max_reply_segments,
            "reply_window_seconds": 60,
        },
    })


def _flow_request(action: str) -> ChannelRegistrationFlowRequest:
    payload: dict[str, object] = {
        "target": {"gateway_id": GATEWAY_ID},
        "action": action,
        "flow_id": "flow-proof",
    }
    if action == "save":
        payload["config"] = {
            "source_key": "gateway_mutable_override",
            "expected_configuration_revision": "revision",
            "operation_id": "save-proof",
        }
    return ChannelRegistrationFlowRequest.model_validate(payload)


def _slot() -> PluginSlot:
    return PluginSlot(
        binding=PluginBinding(
            package_id="proof.channel-fixture",
            package_version="1.0.0",
            plugin_id="fixture",
            enabled=True,
        ),
        revision="revision",
        declaration=None,
        gateway_id=GATEWAY_ID,
        package_digest=None,
    )


def _account(*, connect_enabled: bool, provider_id: str = "fixture.mock") -> ConfiguredChannelAccount:
    return ConfiguredChannelAccount(
        package_id="proof.channel-fixture",
        plugin_id="fixture",
        account_id="account",
        provider_id=provider_id,
        platform_identity="platform-account",
        tenant_id=None,
        display_name="Account",
        registration_method="credentials",
        connect_enabled=connect_enabled,
        parameters={},
        credentials={"app_id": "platform-account", "app_secret": "secret"},
        revision="revision",
    )


def _message_event(*, text: str = "hello", display_name: str = "Chat") -> ChannelRuntimeEventDTO:
    return ChannelRuntimeEventDTO.model_validate({
        "instance_id": "instance",
        "registration_id": "registration",
        "provider_id": "fixture.mock",
        "stream_id": "stream",
        "sequence": 1,
        "event_id": "event",
        "occurred_at": "2026-11-26T00:00:00Z",
        "kind": "message",
        "account_id": "account",
        "message": {
            "source_message_id": "source",
            "platform_event_type": "fixture.direct",
            "occurred_at": "2026-11-26T00:00:00Z",
            "conversation": {
                "conversation_kind": "direct",
                "conversation_id": "chat",
                "display_name": display_name,
            },
            "sender": {
                "sender_id": "sender",
                "display_name": "Sender",
                "is_self": False,
                "is_bot": False,
            },
            "text": text,
            "trigger_kind": "direct_text",
            "mention_verified": False,
            "historical": False,
        },
    })


def _status_event(connection_state: str) -> ChannelRuntimeEventDTO:
    return ChannelRuntimeEventDTO.model_validate({
        "instance_id": "instance",
        "registration_id": "registration",
        "provider_id": "fixture.mock",
        "stream_id": "stream",
        "sequence": 1,
        "event_id": "status-event",
        "occurred_at": "2026-11-26T00:00:00Z",
        "kind": "account_status",
        "account_id": "account",
        "account_status": {
            "account_id": "account",
            "connection_state": connection_state,
        },
    })


@pytest.fixture
def gateway_state_store(tmp_path: Path) -> Iterator[GatewayStateStore]:
    with GatewayStateStore(path=tmp_path / "gateway.sqlite") as store:
        yield store


@pytest.fixture
def channel_state(gateway_state_store: GatewayStateStore) -> ChannelStateOwner:
    return ChannelStateOwner(gateway_state_store)


@pytest.fixture
def channel_chat() -> ChannelChatIdentity:
    return ChannelChatIdentity.model_validate({
        "provider": {
            "package_id": "proof.channel-fixture",
            "package_version": "1.0.0",
            "plugin_id": "fixture",
            "provider_id": "fixture.mock",
        },
        "account_id": "account",
        "conversation_kind": "direct",
        "conversation_id": "chat",
    })


@pytest.fixture
def binding_target() -> ChannelBindingTarget:
    return ChannelBindingTarget(
        gateway_id=GATEWAY_ID,
        workspace_id=WORKSPACE_ID,
        session_id=SESSION_ID,
        thread_id=THREAD_ID,
    )


@pytest.fixture
def waiting_delivery(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
):
    channel_state.bind(chat=channel_chat, target=binding_target, expected_revision=0)
    channel_state.record_source(
        chat=channel_chat,
        source_message_id="message",
        reply_deadline_at=None,
        reply_budget=None,
    )
    channel_state.mark_forwarding(chat=channel_chat, source_message_id="message")
    delivery, _, _ = channel_state.mark_submission(
        chat=channel_chat,
        source_message_id="message",
        status="accepted",
        turn_id="turn",
    )
    return delivery


@pytest.fixture
def workspace_bridge() -> MagicMock:
    return MagicMock(spec=ChannelWorkspaceBridge)


@pytest.fixture
def channel_service(
    channel_state: ChannelStateOwner,
    workspace_bridge: MagicMock,
) -> ChannelService:
    return ChannelService(
        gateway_id=GATEWAY_ID,
        state=channel_state,
        configuration=MagicMock(spec=ChannelAccountConfigurationOwner),
        workspace=workspace_bridge,
        network_proxy=lambda: None,
    )


@pytest.mark.asyncio
async def test_closing_old_gateway_preserves_send_owned_by_new_gateway(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    waiting_delivery,
) -> None:
    # 新 Gateway 已从共享 KV 取得发送资格；旧 owner 没有持有它的任务。
    channel_state.qualify_segment(
        chat=channel_chat, source_message_id="message", segment_index=0, total_segments=1,
    )
    before = channel_state.delivery_record(channel_chat, "message")
    assert before is not None and before.active_segment == 0
    await channel_service.close()
    assert channel_state.delivery_record(channel_chat, "message") == before
    finished, _ = channel_state.finish_segment(
        chat=channel_chat, source_message_id="message", segment_index=0, result="sent",
    )
    assert finished.delivery.status == "sent"


@pytest.mark.asyncio
async def test_late_accepted_submission_cannot_revive_stopped_delivery(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    channel_state.bind(chat=channel_chat, target=binding_target, expected_revision=0)
    channel_state.record_source(
        chat=channel_chat,
        source_message_id="late-accepted",
        reply_deadline_at=None,
        reply_budget=None,
    )
    forwarding, _ = channel_state.mark_forwarding(
        chat=channel_chat,
        source_message_id="late-accepted",
    )
    channel_state.stop_account(
        account_id=channel_chat.account_id,
        code="account_stopped",
        message="账号已停止",
    )
    stopped = channel_state.delivery_record(channel_chat, "late-accepted")
    assert stopped is not None
    assert stopped.delivery.status == "cancelled"
    revision = channel_state.revision()
    observe_reply = AsyncMock()
    monkeypatch.setattr(channel_service, "_observe_reply", observe_reply)

    await channel_service._apply_submission(
        forwarding,
        WorkspaceSubmissionResult("accepted", "late-turn"),
    )

    assert channel_state.revision() == revision
    assert channel_state.delivery_record(channel_chat, "late-accepted") == stopped
    observe_reply.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "competing_path",
    ["qualify", "provider_unavailable", "workspace_reply_unknown"],
)
async def test_competing_observer_cannot_cancel_active_send(
    competing_path: str,
    gateway_state_store: GatewayStateStore,
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    waiting_delivery,
) -> None:
    registration = _provider_registration()
    first_runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    first_runtime.registration.return_value = (MagicMock(), registration)
    send_started = asyncio.Event()
    release_send = asyncio.Event()

    async def blocked_send(**values):
        segment = values["segment"]
        send_started.set()
        await release_send.wait()
        common = {
            "instance_id": "instance",
            "registration_id": "registration",
            "provider_id": "fixture.mock",
            "delivery_id": segment.delivery_id,
            "request_id": values["request_id"],
        }
        return (
            ChannelSendEventDTO(**common, sequence=1, kind="started"),
            ChannelSendEventDTO(
                **common,
                sequence=2,
                kind="sent",
                platform_message_id="platform-message",
            ),
        )

    first_runtime.send_segment = AsyncMock(side_effect=blocked_send)
    channel_service.bind_runtime(first_runtime)

    competing_workspace = MagicMock(spec=ChannelWorkspaceBridge)
    competing = ChannelService(
        gateway_id=GATEWAY_ID,
        state=ChannelStateOwner(gateway_state_store),
        configuration=MagicMock(spec=ChannelAccountConfigurationOwner),
        workspace=competing_workspace,
        network_proxy=lambda: None,
    )
    competing_runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    competing_runtime.send_segment = AsyncMock()
    if competing_path == "provider_unavailable":
        competing_runtime.registration.side_effect = LookupError("provider unavailable")
    else:
        competing_runtime.registration.return_value = (MagicMock(), registration)
    competing.bind_runtime(competing_runtime)
    if competing_path == "workspace_reply_unknown":
        competing_workspace.wait_for_reply = AsyncMock(side_effect=[
            RuntimeError("first observation failed"),
            RuntimeError("second observation failed"),
        ])
        competing_call = competing._observe_reply(waiting_delivery)
    else:
        competing_call = competing._deliver_reply(
            waiting_delivery,
            WorkspaceReply("completed", "canonical reply"),
        )

    first = asyncio.create_task(channel_service._deliver_reply(
        waiting_delivery,
        WorkspaceReply("completed", "canonical reply"),
    ))
    try:
        await asyncio.wait_for(send_started.wait(), timeout=1)
        await competing_call
        active = channel_state.delivery_record(channel_chat, "message")
        assert active is not None
        assert active.active_segment == 0
        assert active.delivery.status == "sending"
    finally:
        release_send.set()
        await asyncio.gather(first, return_exceptions=True)

    first.result()
    competing_runtime.send_segment.assert_not_awaited()
    finished = channel_state.delivery_record(channel_chat, "message")
    assert finished is not None
    assert finished.delivery.status == "sent"
    assert finished.delivery.sent_segments == 1


@pytest.mark.parametrize(
    ("terminal_status", "expected"),
    [
        ("completed", "本次执行已完成，但没有可见正文。"),
        ("completed_empty", "本次执行已完成，但没有可见正文。"),
        ("failed", "本次执行失败，请在工作台查看详情。"),
        ("cancelled", "本次执行已取消。"),
        ("interrupted", "本次执行已中断。"),
        ("execution_lost", "本次执行状态已丢失，请在工作台查看详情。"),
        ("unknown", "本次执行结果无法确认，请在工作台查看详情。"),
    ],
)
def test_reply_text_maps_every_terminal_without_empty_send(
    terminal_status: str,
    expected: str,
) -> None:
    assert ChannelService._reply_text(WorkspaceReply(terminal_status, None)) == expected


def test_reply_text_validates_status_before_using_canonical_text() -> None:
    assert ChannelService._reply_text(WorkspaceReply("failed", "canonical reply")) == "canonical reply"
    with pytest.raises(ValueError, match="回复终态不受支持"):
        ChannelService._reply_text(WorkspaceReply("future_status", "must not be sent"))


@pytest.mark.asyncio
async def test_observe_reply_retries_same_turn_once_without_resubmitting(
    channel_service: ChannelService,
    workspace_bridge: MagicMock,
    waiting_delivery,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = WorkspaceReply("completed", "canonical reply")
    workspace_bridge.wait_for_reply = AsyncMock(side_effect=[RuntimeError("stream lost"), reply])
    deliver = AsyncMock()
    monkeypatch.setattr(channel_service, "_deliver_reply", deliver)

    await channel_service._observe_reply(waiting_delivery)

    assert workspace_bridge.wait_for_reply.await_args_list == [
        call(target=waiting_delivery.target, turn_id="turn", request_id=ANY),
        call(target=waiting_delivery.target, turn_id="turn", request_id=ANY),
    ]
    workspace_bridge.submit_message.assert_not_awaited()
    deliver.assert_awaited_once_with(waiting_delivery, reply)


@pytest.mark.asyncio
async def test_observe_reply_settles_unknown_after_second_failure(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    workspace_bridge: MagicMock,
    waiting_delivery,
) -> None:
    workspace_bridge.wait_for_reply = AsyncMock(
        side_effect=[RuntimeError("first observation failed"), RuntimeError("second observation failed")],
    )

    await channel_service._observe_reply(waiting_delivery)

    assert workspace_bridge.wait_for_reply.await_count == 2
    workspace_bridge.submit_message.assert_not_awaited()
    delivery = channel_state.delivery_record(channel_chat, "message")
    assert delivery is not None
    assert delivery.delivery.status == "unknown"
    assert delivery.delivery.failure is not None
    assert delivery.delivery.failure.code == "workspace_reply_unknown"
    assert "second observation failed" in delivery.delivery.failure.message


@pytest.mark.asyncio
async def test_save_after_known_expiration_settles_expired_without_calling_candidate(
    channel_service: ChannelService,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    channel_service.bind_runtime(runtime)
    flow = _registration_flow(
        status="save_ready",
        next_action="confirm",
        expires_at=(datetime.now(UTC) - timedelta(seconds=1)).isoformat(),
    )
    channel_service._flows[flow.flow_id] = _FlowRecord(flow=flow, account_id=None)
    snapshot = MagicMock()
    monkeypatch.setattr(channel_service, "snapshot", AsyncMock(return_value=snapshot))

    assert await channel_service.registration(_flow_request("save")) is snapshot

    runtime.registration_flow.assert_not_awaited()
    settled = channel_service._flows[flow.flow_id].flow
    assert settled.status == "expired"
    assert settled.next_action == "done"
    assert settled.failure is not None
    assert settled.failure.code == "registration_expired"


@pytest.mark.asyncio
async def test_page_poll_rejection_does_not_cancel_gateway_poll_task(
    channel_service: ChannelService,
) -> None:
    channel_service.bind_runtime(MagicMock(spec=ChannelPluginRuntimeBridge))
    flow = _registration_flow(status="waiting", next_action="poll")
    blocker = asyncio.Event()
    task = asyncio.create_task(blocker.wait())
    channel_service._flows[flow.flow_id] = _FlowRecord(
        flow=flow,
        account_id=None,
        poll_task=task,
    )
    try:
        with pytest.raises(ValueError, match="页面不得主动轮询"):
            await channel_service.registration(_flow_request("poll"))
        assert not task.done()
        assert channel_service._flows[flow.flow_id].poll_task is task
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_poll_invalid_transition_releases_candidate_and_settles_failed(
    channel_service: ChannelService,
) -> None:
    runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    channel_service.bind_runtime(runtime)
    flow = _registration_flow(status="waiting", next_action="poll")
    invalid = _registration_flow(status="waiting", next_action="confirm")
    cancelled = _registration_flow(status="cancelled", next_action="done")
    runtime.registration_flow = AsyncMock(side_effect=[
        ChannelRegistrationFlowCallResult(flow=invalid),
        ChannelRegistrationFlowCallResult(flow=cancelled),
    ])
    channel_service._flows[flow.flow_id] = _FlowRecord(flow=flow, account_id=None)

    await channel_service._poll_flow(flow.flow_id)

    assert [item.kwargs["action"] for item in runtime.registration_flow.await_args_list] == [
        "poll",
        "cancel",
    ]
    settled = channel_service._flows[flow.flow_id].flow
    assert settled.status == "failed"
    assert settled.failure is not None
    assert settled.failure.code == "registration_poll_failed"


@pytest.mark.asyncio
async def test_local_poll_expiration_releases_candidate_before_expired(
    channel_service: ChannelService,
) -> None:
    runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    channel_service.bind_runtime(runtime)
    flow = _registration_flow(
        status="waiting",
        next_action="poll",
        expires_at=(datetime.now(UTC) - timedelta(seconds=1)).isoformat(),
    )
    cancelled = _registration_flow(status="cancelled", next_action="done")
    runtime.registration_flow = AsyncMock(
        return_value=ChannelRegistrationFlowCallResult(flow=cancelled),
    )
    channel_service._flows[flow.flow_id] = _FlowRecord(flow=flow, account_id=None)

    await channel_service._poll_flow(flow.flow_id)

    runtime.registration_flow.assert_awaited_once_with(
        identity=flow.provider,
        action="cancel",
        flow_id=flow.flow_id,
    )
    settled = channel_service._flows[flow.flow_id].flow
    assert settled.status == "expired"
    assert settled.failure is not None
    assert settled.failure.code == "registration_expired"


@pytest.mark.asyncio
async def test_confirm_failure_releases_candidate_and_settles_flow_failed(
    channel_service: ChannelService,
) -> None:
    runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    channel_service.bind_runtime(runtime)
    flow = _registration_flow(
        status="save_ready",
        next_action="confirm",
        expires_at=(datetime.now(UTC) + timedelta(minutes=1)).isoformat(),
    )
    cancelled = _registration_flow(status="cancelled", next_action="done")
    runtime.registration_flow = AsyncMock(side_effect=[
        RuntimeError("confirm failed"),
        ChannelRegistrationFlowCallResult(flow=cancelled),
    ])
    channel_service._flows[flow.flow_id] = _FlowRecord(flow=flow, account_id=None)

    with pytest.raises(RuntimeError, match="confirm failed"):
        await channel_service.registration(_flow_request("save"))

    assert [item.kwargs["action"] for item in runtime.registration_flow.await_args_list] == [
        "confirm",
        "cancel",
    ]
    settled = channel_service._flows[flow.flow_id].flow
    assert settled.status == "failed"
    assert settled.failure is not None
    assert settled.failure.code == "registration_save_failed"


@pytest.mark.asyncio
@pytest.mark.parametrize("account_state", ["deleted", "stopped"])
async def test_late_message_for_revoked_account_does_not_change_channel_state(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    account_state: str,
) -> None:
    if account_state == "deleted":
        channel_service.configuration.account.side_effect = LookupError("deleted")
    else:
        channel_service.configuration.account.return_value = _account(connect_enabled=False)
    before = channel_state.revision()

    await channel_service.on_event(_slot(), _message_event())

    assert channel_state.revision() == before
    assert channel_service._chats == {}
    channel_service.workspace.submit_message.assert_not_awaited()


@pytest.mark.asyncio
async def test_late_connected_status_cannot_override_disabled_account(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
) -> None:
    channel_service.configuration.account.return_value = _account(connect_enabled=False)
    stopped = ChannelAccountRuntimeStatus(
        account_id="account",
        connection_state="stopped",
    )
    channel_service._account_statuses["account"] = stopped
    before = channel_state.revision()

    await channel_service.on_event(_slot(), _status_event("connected"))

    assert channel_service._account_statuses["account"] == stopped
    assert channel_state.revision() == before


@pytest.mark.asyncio
async def test_delete_account_removes_discovery_settles_flow_and_rejects_old_chat_binding(
    channel_service: ChannelService,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    account = _account(connect_enabled=True)
    channel_service.configuration.account.return_value = account
    channel_service.configuration.delete = AsyncMock()
    channel_service._chats[chat_state_key(channel_chat)] = ChannelChatDTO(
        identity=channel_chat,
        display_name="Chat",
        last_sender_name="Sender",
        preview="hello",
        observed_at="2026-11-26T00:00:00Z",
        trigger_kind="direct_text",
    )
    flow = _registration_flow(status="save_ready", next_action="confirm")
    channel_service._flows[flow.flow_id] = _FlowRecord(
        flow=flow,
        account_id=account.account_id,
    )
    runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    runtime.registration_flow = AsyncMock(return_value=ChannelRegistrationFlowCallResult(
        flow=_registration_flow(status="cancelled", next_action="done"),
    ))
    channel_service.bind_runtime(runtime)
    snapshot = MagicMock()
    monkeypatch.setattr(channel_service, "snapshot", AsyncMock(return_value=snapshot))
    deleted = ChannelAccountMutationRequest.model_validate({
        "target": {"gateway_id": GATEWAY_ID},
        "action": "delete",
        "account_id": account.account_id,
        "expected_account_revision": account.revision,
        "config": {
            "source_key": "gateway_mutable_override",
            "expected_configuration_revision": "configuration",
            "operation_id": "delete-account",
        },
    })

    assert await channel_service.mutate_account(deleted) is snapshot

    assert channel_service._chats == {}
    assert channel_service._flows[flow.flow_id].flow.status == "cancelled"
    runtime.registration_flow.assert_awaited_once_with(
        identity=flow.provider,
        action="cancel",
        flow_id=flow.flow_id,
    )
    binding = ChannelBindingMutationRequest.model_validate({
        "target": {"gateway_id": GATEWAY_ID},
        "action": "bind",
        "chat": channel_chat.model_dump(mode="json"),
        "binding_target": binding_target.model_dump(mode="json"),
        "expected_revision": 0,
    })
    with pytest.raises(LookupError, match="尚未在当前 Gateway 发现"):
        await channel_service.mutate_binding(binding, request_id="bind-after-delete")
    channel_service.workspace.resolve_target.assert_not_awaited()


@pytest.mark.asyncio
async def test_bind_rechecks_account_after_target_resolution(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
) -> None:
    channel_service._chats[chat_state_key(channel_chat)] = ChannelChatDTO(
        identity=channel_chat,
        display_name="Chat",
        last_sender_name="Sender",
        preview="hello",
        observed_at="2026-11-26T00:00:00Z",
        trigger_kind="direct_text",
    )
    channel_service.workspace.resolve_target = AsyncMock(return_value=binding_target)
    channel_service.configuration.account.side_effect = LookupError("account deleted")
    request = ChannelBindingMutationRequest.model_validate({
        "target": {"gateway_id": GATEWAY_ID},
        "action": "bind",
        "chat": channel_chat.model_dump(mode="json"),
        "binding_target": binding_target.model_dump(mode="json"),
        "expected_revision": 0,
    })

    with pytest.raises(LookupError, match="account deleted"):
        await channel_service.mutate_binding(request, request_id="delete-during-resolve")

    assert channel_state.binding(channel_chat) is None


@pytest.mark.asyncio
async def test_late_message_still_rejects_cross_provider_account_identity(
    channel_service: ChannelService,
) -> None:
    channel_service.configuration.account.return_value = _account(
        connect_enabled=False,
        provider_id="other.mock",
    )

    with pytest.raises(ValueError, match="不属于当前插件 provider"):
        await channel_service.on_event(_slot(), _message_event())


@pytest.mark.asyncio
async def test_duplicate_source_with_changed_chat_projection_advances_revision(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
) -> None:
    channel_service.configuration.account.return_value = _account(connect_enabled=True)
    channel_service._account_statuses["account"] = ChannelAccountRuntimeStatus(
        account_id="account",
        connection_state="connected",
    )
    slot = _slot()
    await channel_service.on_event(slot, _message_event(text="first", display_name="First"))
    first_revision = channel_state.revision()

    await channel_service.on_event(slot, _message_event(text="changed", display_name="Changed"))

    assert channel_state.revision() == first_revision + 1
    chat = next(iter(channel_service._chats.values()))
    assert chat.display_name == "Changed"
    assert chat.preview == "changed"


@pytest.mark.asyncio
async def test_reply_segment_limit_sends_only_qualified_prefix(
    channel_service: ChannelService,
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    waiting_delivery,
) -> None:
    runtime = MagicMock(spec=ChannelPluginRuntimeBridge)
    runtime.registration.return_value = (
        MagicMock(),
        _provider_registration(max_segment_characters=3, max_reply_segments=2),
    )

    async def send_segment(**values):
        segment = values["segment"]
        common = {
            "instance_id": "instance",
            "registration_id": "registration",
            "provider_id": "fixture.mock",
            "delivery_id": segment.delivery_id,
            "request_id": values["request_id"],
        }
        return (
            ChannelSendEventDTO(**common, sequence=1, kind="started"),
            ChannelSendEventDTO(
                **common,
                sequence=2,
                kind="sent",
                platform_message_id=f"platform-{segment.segment_index}",
            ),
        )

    runtime.send_segment = AsyncMock(side_effect=send_segment)
    channel_service.bind_runtime(runtime)

    await channel_service._deliver_reply(
        waiting_delivery,
        WorkspaceReply("completed", "abcdefghi"),
    )

    assert [
        item.kwargs["segment"].text for item in runtime.send_segment.await_args_list
    ] == ["abc", "def"]
    delivery = channel_state.delivery_record(channel_chat, "message")
    assert delivery is not None
    assert delivery.delivery.status == "partial"
    assert delivery.delivery.sent_segments == 2
    assert delivery.delivery.failure is not None
    assert delivery.delivery.failure.code == "reply_segment_limit"
