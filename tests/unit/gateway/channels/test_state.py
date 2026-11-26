"""通道绑定 CAS 与已开始发送的真实结清回归。"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from app.gateway.channels import state as channel_state_module
from app.gateway.channels.state import ChannelStateOwner
from app.gateway.control.gateway_state import GatewayStateStore
from app.schemas.gateway.channels import ChannelBindingTarget, ChannelChatIdentity
from app.services.infrastructure.config.state import ConfigConflictError

GATEWAY_ID = "gateway_00000000000040008000000000000001"
WORKSPACE_ID = "00000000-0000-4000-8000-000000000001"
SESSION_ID = "ses_019c0d94c86473198d801cbee5588f88"
THREAD_ID = "thr_019c0d94c86473198d801cbee5588f88"


@pytest.fixture
def channel_state(tmp_path: Path) -> Iterator[ChannelStateOwner]:
    with GatewayStateStore(path=tmp_path / "gateway.sqlite") as store:
        yield ChannelStateOwner(store)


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


def _prepare_waiting_delivery(
    state: ChannelStateOwner,
    chat: ChannelChatIdentity,
    target: ChannelBindingTarget,
    *,
    source_message_id: str,
) -> int:
    binding, _ = state.bind(chat=chat, target=target, expected_revision=0)
    state.record_source(
        chat=chat,
        source_message_id=source_message_id,
        reply_deadline_at=None,
        reply_budget=None,
    )
    state.mark_forwarding(chat=chat, source_message_id=source_message_id)
    state.mark_submission(
        chat=chat,
        source_message_id=source_message_id,
        status="accepted",
        turn_id="turn",
    )
    return binding.revision


def test_retained_receipt_preserves_source_deduplication(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(channel_state_module, "_MAX_RECENT_SOURCES", 2)
    monkeypatch.setattr(channel_state_module, "_MAX_TERMINAL_DELIVERIES", 1)
    _prepare_waiting_delivery(
        channel_state, channel_chat, binding_target, source_message_id="already-sent",
    )
    channel_state.qualify_segment(
        chat=channel_chat, source_message_id="already-sent", segment_index=0, total_segments=1,
    )
    channel_state.finish_segment(
        chat=channel_chat, source_message_id="already-sent", segment_index=0, result="sent",
    )
    # 未绑定聊天的发现也会占近期来源额度，但不能抹掉仍保留的发送事实。
    for index in range(3):
        channel_state.record_source(
            chat=channel_chat.model_copy(update={"conversation_id": f"unbound-{index}"}),
            source_message_id=f"discovered-{index}", reply_deadline_at=None, reply_budget=None,
        )
    before = channel_state.delivery_record(channel_chat, "already-sent")
    assert before is not None and before.delivery.status == "sent"
    _, created, _ = channel_state.record_source(
        chat=channel_chat, source_message_id="already-sent", reply_deadline_at=None, reply_budget=None,
    )
    assert not created
    assert channel_state.delivery_record(channel_chat, "already-sent") == before


def test_unbind_rebind_rejects_stale_binding_revision(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
) -> None:
    first, _ = channel_state.bind(chat=channel_chat, target=binding_target, expected_revision=0)
    channel_state.unbind(chat=channel_chat, expected_revision=first.revision)
    rebound, _ = channel_state.bind(chat=channel_chat, target=binding_target, expected_revision=0)

    assert rebound.revision > first.revision
    with pytest.raises(ConfigConflictError, match="revision 冲突"):
        channel_state.bind(
            chat=channel_chat,
            target=binding_target,
            expected_revision=first.revision,
        )


def test_sent_segment_finishes_without_failure(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
) -> None:
    _prepare_waiting_delivery(
        channel_state,
        channel_chat,
        binding_target,
        source_message_id="single-segment",
    )
    channel_state.qualify_segment(
        chat=channel_chat,
        source_message_id="single-segment",
        segment_index=0,
        total_segments=1,
    )

    finished, _ = channel_state.finish_segment(
        chat=channel_chat,
        source_message_id="single-segment",
        segment_index=0,
        result="sent",
    )

    assert finished.delivery.status == "sent"
    assert finished.delivery.sent_segments == 1
    assert finished.delivery.failure is None


def test_settle_without_send_cannot_revoke_active_segment(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
) -> None:
    _prepare_waiting_delivery(
        channel_state,
        channel_chat,
        binding_target,
        source_message_id="active-segment",
    )
    qualified, _ = channel_state.qualify_segment(
        chat=channel_chat,
        source_message_id="active-segment",
        segment_index=0,
        total_segments=1,
    )

    with pytest.raises(ConfigConflictError, match="正在发送"):
        channel_state.settle_without_send(
            chat=channel_chat,
            source_message_id="active-segment",
            status="failed",
        )

    assert channel_state.delivery_record(channel_chat, "active-segment") == qualified
    finished, _ = channel_state.finish_segment(
        chat=channel_chat,
        source_message_id="active-segment",
        segment_index=0,
        result="sent",
    )
    assert finished.delivery.status == "sent"
    assert finished.delivery.sent_segments == 1


def test_inflight_sent_receipt_after_unbind_finishes_partial(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
) -> None:
    revision = _prepare_waiting_delivery(
        channel_state,
        channel_chat,
        binding_target,
        source_message_id="multi-segment",
    )
    channel_state.qualify_segment(
        chat=channel_chat,
        source_message_id="multi-segment",
        segment_index=0,
        total_segments=2,
    )

    channel_state.unbind(chat=channel_chat, expected_revision=revision)
    finished, _ = channel_state.finish_segment(
        chat=channel_chat,
        source_message_id="multi-segment",
        segment_index=0,
        result="sent",
    )

    assert finished.delivery.status == "partial"
    assert finished.delivery.sent_segments == 1
    assert finished.delivery.failure is not None
    assert finished.delivery.failure.code == "binding_removed"


@pytest.mark.parametrize(
    ("operation", "failure_code"),
    [("stop", "account_stopped"), ("delete", "account_deleted")],
)
def test_account_revocation_during_active_segment_keeps_receipt_and_blocks_remainder(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
    operation: str,
    failure_code: str,
) -> None:
    _prepare_waiting_delivery(
        channel_state,
        channel_chat,
        binding_target,
        source_message_id="stop-during-send",
    )
    channel_state.qualify_segment(
        chat=channel_chat,
        source_message_id="stop-during-send",
        segment_index=0,
        total_segments=2,
    )

    if operation == "stop":
        channel_state.stop_account(
            account_id=channel_chat.account_id,
            code=failure_code,
            message="账号已停止",
        )
    else:
        channel_state.remove_account(account_id=channel_chat.account_id)
    active = channel_state.delivery_record(channel_chat, "stop-during-send")
    assert active is not None
    assert active.delivery.status == "sending"
    assert active.delivery.failure is not None
    assert active.delivery.failure.code == failure_code

    finished, _ = channel_state.finish_segment(
        chat=channel_chat,
        source_message_id="stop-during-send",
        segment_index=0,
        result="sent",
    )
    assert finished.delivery.status == "partial"
    assert finished.delivery.sent_segments == 1
    assert finished.delivery.failure is not None
    assert finished.delivery.failure.code == failure_code
    with pytest.raises(ConfigConflictError, match="投递已结清|绑定已变化"):
        channel_state.qualify_segment(
            chat=channel_chat,
            source_message_id="stop-during-send",
            segment_index=1,
            total_segments=2,
        )


def test_recover_interrupted_send_settles_source_with_delivery(
    channel_state: ChannelStateOwner,
    channel_chat: ChannelChatIdentity,
    binding_target: ChannelBindingTarget,
) -> None:
    _prepare_waiting_delivery(
        channel_state,
        channel_chat,
        binding_target,
        source_message_id="interrupted-send",
    )
    channel_state.qualify_segment(
        chat=channel_chat,
        source_message_id="interrupted-send",
        segment_index=0,
        total_segments=2,
    )

    channel_state.recover_interrupted_sends()

    delivery = channel_state.delivery_record(channel_chat, "interrupted-send")
    assert delivery is not None
    assert delivery.delivery.status == "unknown"
    assert channel_state.pending_deliveries() == ()
    source, created, _ = channel_state.record_source(
        chat=channel_chat,
        source_message_id="interrupted-send",
        reply_deadline_at=None,
        reply_budget=None,
    )
    assert not created
    assert source.state == "unknown"
