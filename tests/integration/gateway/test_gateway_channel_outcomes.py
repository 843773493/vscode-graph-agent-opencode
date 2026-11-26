"""真实 Gateway／Workspace 通道交接的终态与不重放边界。"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import cast

import httpx
import pytest

from app.testing.model_stream import (
    StreamFrame,
    build_cassette,
    chat_completion_frames,
    done_frame,
)
from tests.integration.gateway.test_gateway_channels import (
    ChannelGatewayCase,
    _channel_snapshot,
    _emit_fixture_message,
    _mutate_fixture_account,
    _save_fixture_account,
    channel_gateway_case,
    prepared_channel_provider_package,
)
from tests.support.workspaces import (
    install_test_workspace_config,
    prepare_default_test_workspace,
)

_MODEL = "big-pickle"
_MODEL_URL = "https://opencode.ai/zen/v1/chat/completions"
_TERMINAL_DELIVERY_STATES = frozenset({
    "not_received", "sent", "partial", "failed", "cancelled", "empty", "unknown",
})


@dataclass(frozen=True, slots=True)
class _BoundChat:
    workspace_id: str
    session_id: str
    thread_id: str


def _text_interaction(asset_id: str, text: str) -> dict[str, object]:
    cassette = build_cassette(
        asset_id=asset_id,
        model=_MODEL,
        url=_MODEL_URL,
        frames=chat_completion_frames(
            response_id=f"chatcmpl-{asset_id}",
            model=_MODEL,
            deltas=({"role": "assistant", "content": text},),
            finish_reason="stop",
        ),
    )
    return cast(dict[str, object], cassette.raw["interactions"][0])


def _failure_interaction() -> dict[str, object]:
    cassette = build_cassette(
        asset_id="gateway-channel-provider-failure",
        model=_MODEL,
        url=_MODEL_URL,
        frames=(
            StreamFrame(
                kind="data",
                encoding="json",
                payload={
                    "error": {
                        "type": "permission_error",
                        "message": "通道终态验收的受控 Provider 拒绝",
                    },
                },
            ),
            done_frame(),
        ),
    )
    return cast(dict[str, object], cassette.raw["interactions"][0])


async def _wait_chat(
    case: ChannelGatewayCase,
    conversation_id: str,
    *,
    timeout_seconds: float = 15,
) -> dict[str, object]:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        snapshot = await _channel_snapshot(case.client, case.gateway_id)
        chat = next((
            item
            for item in cast(list[dict[str, object]], snapshot["chats"])
            if cast(dict[str, object], item["identity"])["conversation_id"]
            == conversation_id
        ), None)
        if chat is not None:
            return chat
        await asyncio.sleep(0.05)
    raise TimeoutError(f"通道聊天未在期限内被发现: {conversation_id}")


async def _create_bound_chat(
    case: ChannelGatewayCase,
    control: httpx.AsyncClient,
    *,
    account_id: str,
    conversation_id: str,
    title: str,
    workspace_id: str | None = None,
) -> _BoundChat:
    target_workspace_id = workspace_id or case.workspace_id
    workspace_headers = {"X-BoxTeam-Workspace-Id": target_workspace_id}
    await _emit_fixture_message(
        control,
        provider_id=case.provider_id,
        account_id=account_id,
        conversation_id=conversation_id,
        source_message_id=f"discover-{conversation_id}",
        text=f"发现并绑定 {conversation_id}",
    )
    chat = await _wait_chat(case, conversation_id)

    response = await case.client.post(
        "/api/v1/sessions",
        json={"title": title, "agent_id": "default"},
        headers=workspace_headers,
    )
    response.raise_for_status()
    session = cast(dict[str, object], response.json()["data"])
    session_id = cast(str, session["session_id"])
    response = await case.client.patch(
        f"/api/v1/sessions/{session_id}",
        json={"model": {"provider_id": "primary", "model_id": "default"}},
        headers=workspace_headers,
    )
    response.raise_for_status()
    response = await case.client.get(
        f"/api/v1/sessions/{session_id}/main-thread",
        headers=workspace_headers,
    )
    response.raise_for_status()
    thread_id = cast(str, response.json()["data"]["thread_id"])

    response = await case.client.post(
        "/api/gateway/channels/bindings",
        json={
            "target": {"gateway_id": case.gateway_id},
            "action": "bind",
            "chat": chat["identity"],
            "binding_target": {
                "gateway_id": case.gateway_id,
                "workspace_id": target_workspace_id,
                "session_id": session_id,
                "thread_id": thread_id,
            },
            "expected_revision": 0,
        },
    )
    response.raise_for_status()
    return _BoundChat(
        workspace_id=target_workspace_id,
        session_id=session_id,
        thread_id=thread_id,
    )


async def _wait_delivery(
    case: ChannelGatewayCase,
    source_message_id: str,
    expected_status: str,
    *,
    timeout_seconds: float = 90,
) -> tuple[dict[str, object], dict[str, object]]:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        snapshot = await _channel_snapshot(case.client, case.gateway_id)
        delivery = next((
            item
            for item in cast(list[dict[str, object]], snapshot["deliveries"])
            if item["source_message_id"] == source_message_id
        ), None)
        if delivery is not None and delivery["status"] == expected_status:
            return snapshot, delivery
        if delivery is not None and delivery["status"] in _TERMINAL_DELIVERY_STATES:
            raise AssertionError(
                f"通道交接以非预期终态结清: expected={expected_status} actual={delivery}"
            )
        await asyncio.sleep(0.05)
    raise TimeoutError(
        f"通道交接未在期限内结清: source={source_message_id} expected={expected_status}"
    )


async def _turn_detail(
    case: ChannelGatewayCase,
    bound: _BoundChat,
    delivery: dict[str, object],
) -> dict[str, object]:
    turn_id = cast(str, delivery["turn_id"])
    response = await case.client.post(
        f"/api/v1/sessions/{bound.session_id}/threads/{bound.thread_id}/history",
        json={"turn_ids": [turn_id], "include": ["final_response"]},
        headers={"X-BoxTeam-Workspace-Id": bound.workspace_id},
    )
    response.raise_for_status()
    items = cast(list[dict[str, object]], response.json()["data"]["items"])
    if len(items) != 1 or items[0]["turn_id"] != turn_id:
        raise AssertionError(f"通道 Turn 终态读取不唯一: {items}")
    return items[0]


async def _send_state(control: httpx.AsyncClient) -> dict[str, object]:
    response = await control.get("/test/channels/sends")
    response.raise_for_status()
    return cast(dict[str, object], response.json())


def _for_source(state: dict[str, object], field: str, source: str) -> list[dict[str, object]]:
    return [
        item
        for item in cast(list[dict[str, object]], state[field])
        if item["source_message_id"] == source
    ]


async def _wait_workspace_status(
    case: ChannelGatewayCase,
    workspace_id: str,
    expected: str,
    *,
    timeout_seconds: float = 60,
) -> None:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        response = await case.client.get("/api/gateway/workspaces")
        response.raise_for_status()
        items = cast(list[dict[str, object]], response.json()["data"]["items"])
        workspace = next(item for item in items if item["workspace_id"] == workspace_id)
        if workspace["status"] == expected:
            return
        await asyncio.sleep(0.05)
    raise TimeoutError(f"Workspace 未在期限内进入 {expected}")


async def _create_nondefault_workspace(case: ChannelGatewayCase) -> tuple[str, str]:
    root = case.context.workspace_root / "channel-offline-managed"
    prepare_default_test_workspace(
        workspace_root=root,
        template_root=case.context.project_root
        / "tests/fixtures/workspaces/default_test_workspace",
        shared_skill_root=case.context.project_root / "resources/skills",
        fresh_identity=True,
    )
    install_test_workspace_config(
        workspace_root=root,
        config_path=case.context.workspace_root / ".boxteam/workspace.jsonc",
        schema_path=case.context.workspace_root / ".boxteam/workspace_schema.jsonc",
    )
    response = await case.client.post(
        "/api/gateway/workspaces/local",
        json={"root_path": str(root), "name": "Channel offline managed"},
    )
    assert response.status_code == 200, response.text
    items = cast(list[dict[str, object]], response.json()["data"]["items"])
    workspace = next(item for item in items if item["name"] == "Channel offline managed")
    assert workspace["status"] == "ready" and workspace["system_default"] is False
    return cast(str, workspace["workspace_id"]), str(root)


async def _started_account(
    case: ChannelGatewayCase,
    platform_identity: str,
) -> dict[str, object]:
    snapshot = await _channel_snapshot(case.client, case.gateway_id)
    snapshot, account = await _save_fixture_account(
        case,
        snapshot,
        platform_identity,
    )
    snapshot = await _mutate_fixture_account(
        case,
        snapshot,
        cast(str, account["account_id"]),
        "start",
    )
    account = next(
        item
        for item in cast(list[dict[str, object]], snapshot["accounts"])
        if item["account_id"] == account["account_id"]
    )
    assert account["connection_state"] == "connected"
    return account


@pytest.mark.asyncio
async def test_execution_terminals_and_reply_limit_settle_through_the_real_channel(
    channel_gateway_case: ChannelGatewayCase,
) -> None:
    case = channel_gateway_case
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{case.plugin_port}",
        headers={"X-Local-Token": case.plugin_token},
        timeout=30,
        trust_env=False,
    ) as control:
        account = await _started_account(case, "outcome-account")
        account_id = cast(str, account["account_id"])
        evidence: dict[str, object] = {}

        failed = await _create_bound_chat(
            case,
            control,
            account_id=account_id,
            conversation_id="execution-failed",
            title="Channel execution failed",
        )
        failed_call, = case.replay.control.plan_model_calls(
            failed.session_id,
            failed.thread_id,
            [_failure_interaction()],
        )
        failed_source = "source-execution-failed"
        await _emit_fixture_message(
            control,
            provider_id=case.provider_id,
            account_id=account_id,
            conversation_id="execution-failed",
            source_message_id=failed_source,
            text="触发真实 Provider 失败终态",
        )
        _snapshot, failed_delivery = await _wait_delivery(case, failed_source, "sent")
        failed_sends = _for_source(await _send_state(control), "receipts", failed_source)
        assert [item["text"] for item in failed_sends] == [
            "本次执行失败，请在工作台查看详情。"
        ]
        failed_turn = await _turn_detail(case, failed, failed_delivery)
        assert failed_turn["status"] == "failed" and not failed_turn["final_response"]
        assert (case.replay.artifacts / f"{failed_call}.json").is_file()
        evidence["provider_failure"] = {
            "call_id": failed_call,
            "delivery": failed_delivery,
            "turn": failed_turn,
            "receipts": failed_sends,
        }

        empty = await _create_bound_chat(
            case,
            control,
            account_id=account_id,
            conversation_id="execution-empty",
            title="Channel empty execution",
        )
        empty_interaction = _text_interaction("gateway-channel-empty-reply", "")
        empty_calls = case.replay.control.plan_model_calls(
            empty.session_id,
            empty.thread_id,
            [empty_interaction, empty_interaction, empty_interaction],
        )
        empty_source = "source-execution-empty"
        await _emit_fixture_message(
            control,
            provider_id=case.provider_id,
            account_id=account_id,
            conversation_id="execution-empty",
            source_message_id=empty_source,
            text="触发连续空回复的有限重试",
        )
        _snapshot, empty_delivery = await _wait_delivery(case, empty_source, "sent")
        empty_sends = _for_source(await _send_state(control), "receipts", empty_source)
        assert [item["text"] for item in empty_sends] == [
            "本次执行失败，请在工作台查看详情。"
        ]
        empty_turn = await _turn_detail(case, empty, empty_delivery)
        assert empty_turn["status"] == "failed" and not empty_turn["final_response"]
        assert all((case.replay.artifacts / f"{call_id}.json").is_file() for call_id in empty_calls)
        evidence["empty_reply_retries"] = {
            "call_ids": empty_calls,
            "delivery": empty_delivery,
            "turn": empty_turn,
            "receipts": empty_sends,
        }

        cancelled = await _create_bound_chat(
            case,
            control,
            account_id=account_id,
            conversation_id="execution-cancelled",
            title="Channel execution cancelled",
        )
        cancelled_call, = case.replay.control.plan_model_calls(
            cancelled.session_id,
            cancelled.thread_id,
            case.model_interactions,
        )
        case.replay.control.arm(cancelled_call, "model.response_ready")
        cancelled_source = "source-execution-cancelled"
        try:
            await _emit_fixture_message(
                control,
                provider_id=case.provider_id,
                account_id=account_id,
                conversation_id="execution-cancelled",
                source_message_id=cancelled_source,
                text="等待真实用户取消",
            )
            await asyncio.to_thread(
                case.replay.control.acknowledged,
                cancelled_call,
                "model.response_ready",
                30,
            )
            response = await case.client.post(
                f"/api/v1/sessions/{cancelled.session_id}/interrupt",
                params={"thread_id": cancelled.thread_id},
            )
            response.raise_for_status()
        finally:
            case.replay.control.release(cancelled_call, "model.response_ready")
        _snapshot, cancelled_delivery = await _wait_delivery(
            case,
            cancelled_source,
            "sent",
        )
        cancelled_sends = _for_source(
            await _send_state(control),
            "receipts",
            cancelled_source,
        )
        assert [item["text"] for item in cancelled_sends] == ["本次执行已取消。"]
        cancelled_turn = await _turn_detail(case, cancelled, cancelled_delivery)
        assert cancelled_turn["status"] == "cancelled"
        evidence["cancelled"] = {
            "call_id": cancelled_call,
            "delivery": cancelled_delivery,
            "turn": cancelled_turn,
            "receipts": cancelled_sends,
        }

        limited = await _create_bound_chat(
            case,
            control,
            account_id=account_id,
            conversation_id="reply-segment-limit",
            title="Channel reply segment limit",
        )
        long_reply = "0123456789abcdef" * 96
        assert len(long_reply) == 1536
        limited_call, = case.replay.control.plan_model_calls(
            limited.session_id,
            limited.thread_id,
            [_text_interaction("gateway-channel-segment-limit", long_reply)],
        )
        limited_source = "source-reply-segment-limit"
        await _emit_fixture_message(
            control,
            provider_id=case.provider_id,
            account_id=account_id,
            conversation_id="reply-segment-limit",
            source_message_id=limited_source,
            text="返回超过平台分段次数额度的正文",
        )
        _snapshot, limited_delivery = await _wait_delivery(case, limited_source, "partial")
        limited_state = await _send_state(control)
        limited_receipts = _for_source(limited_state, "receipts", limited_source)
        limited_attempts = _for_source(limited_state, "attempts", limited_source)
        assert [item["segment_index"] for item in limited_receipts] == list(range(8))
        assert len(limited_attempts) == len(limited_receipts) == 8
        assert "".join(cast(str, item["text"]) for item in limited_receipts) == long_reply[:1024]
        assert limited_delivery["sent_segments"] == 8
        assert cast(int, limited_delivery["total_segments"]) > 8
        assert cast(dict[str, object], limited_delivery["failure"])["code"] == "reply_segment_limit"
        limited_turn = await _turn_detail(case, limited, limited_delivery)
        assert limited_turn["status"] == "completed"
        assert limited_turn["final_response"] == long_reply
        assert (case.replay.artifacts / f"{limited_call}.json").is_file()
        evidence["segment_limit"] = {
            "call_id": limited_call,
            "delivery": limited_delivery,
            "turn": limited_turn,
            "attempts": limited_attempts,
            "receipts": limited_receipts,
        }

        (case.context.artifacts_dir / "channel-terminal-outcomes.json").write_text(
            json.dumps(evidence, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )


@pytest.mark.asyncio
async def test_offline_workspace_and_unknown_send_are_never_replayed(
    channel_gateway_case: ChannelGatewayCase,
) -> None:
    case = channel_gateway_case
    async with httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{case.plugin_port}",
        headers={"X-Local-Token": case.plugin_token},
        timeout=30,
        trust_env=False,
    ) as control:
        account = await _started_account(case, "recovery-account")
        account_id = cast(str, account["account_id"])
        offline_workspace_id, offline_root = await _create_nondefault_workspace(case)
        await _create_bound_chat(
            case,
            control,
            account_id=account_id,
            conversation_id="workspace-offline",
            title="Channel workspace offline",
            workspace_id=offline_workspace_id,
        )
        calls_before = {path.name for path in case.replay.artifacts.glob("*.json")}
        sends_before = await _send_state(control)
        offline_workspace_headers = {
            "X-BoxTeam-Workspace-Id": offline_workspace_id,
        }

        response = await case.client.post(
            f"/api/gateway/workspaces/{offline_workspace_id}/runtime/stop",
            headers=offline_workspace_headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"]["status"] == "stopped"
        await _wait_workspace_status(case, offline_workspace_id, "offline")
        offline_source = "source-workspace-offline"
        await _emit_fixture_message(
            control,
            provider_id=case.provider_id,
            account_id=account_id,
            conversation_id="workspace-offline",
            source_message_id=offline_source,
            text="Workspace 离线时不得积压或补跑",
        )
        _snapshot, offline_delivery = await _wait_delivery(
            case,
            offline_source,
            "not_received",
        )
        assert offline_delivery["turn_id"] is None
        assert cast(dict[str, object], offline_delivery["failure"])["code"] == "workspace_not_received"
        assert await _send_state(control) == sends_before
        assert {path.name for path in case.replay.artifacts.glob("*.json")} == calls_before

        response = await case.client.post(
            f"/api/gateway/workspaces/{offline_workspace_id}/runtime/start",
            headers=offline_workspace_headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"]["status"] == "started"
        await _wait_workspace_status(case, offline_workspace_id, "ready")
        await asyncio.sleep(0.2)
        restored = await _channel_snapshot(case.client, case.gateway_id)
        restored_offline = next(
            item
            for item in cast(list[dict[str, object]], restored["deliveries"])
            if item["source_message_id"] == offline_source
        )
        assert restored_offline == offline_delivery
        assert await _send_state(control) == sends_before
        assert {path.name for path in case.replay.artifacts.glob("*.json")} == calls_before

        unknown = await _create_bound_chat(
            case,
            control,
            account_id=account_id,
            conversation_id="unknown-send",
            title="Channel unknown send",
        )
        unknown_call, = case.replay.control.plan_model_calls(
            unknown.session_id,
            unknown.thread_id,
            case.model_interactions,
        )
        response = await control.post(
            "/test/channels/send-outcome",
            json={"outcome": "unknown"},
        )
        response.raise_for_status()
        unknown_source = "source-platform-send-unknown"
        await _emit_fixture_message(
            control,
            provider_id=case.provider_id,
            account_id=account_id,
            conversation_id="unknown-send",
            source_message_id=unknown_source,
            text="平台发送开始后丢失终态",
        )
        snapshot, unknown_delivery = await _wait_delivery(case, unknown_source, "unknown")
        assert cast(dict[str, object], unknown_delivery["failure"])["code"] == "platform_send_unknown"
        unknown_state = await _send_state(control)
        unknown_attempts = _for_source(unknown_state, "attempts", unknown_source)
        assert len(unknown_attempts) == 1 and unknown_attempts[0]["outcome"] == "unknown"
        assert _for_source(unknown_state, "receipts", unknown_source) == []
        assert (case.replay.artifacts / f"{unknown_call}.json").is_file()

        snapshot = await _mutate_fixture_account(case, snapshot, account_id, "stop")
        snapshot = await _mutate_fixture_account(case, snapshot, account_id, "start")
        await asyncio.sleep(0.1)
        replay_state = await _send_state(control)
        assert _for_source(replay_state, "attempts", unknown_source) == unknown_attempts
        assert _for_source(replay_state, "receipts", unknown_source) == []
        after_reconnect = await _channel_snapshot(case.client, case.gateway_id)
        replay_delivery = next(
            item
            for item in cast(list[dict[str, object]], after_reconnect["deliveries"])
            if item["source_message_id"] == unknown_source
        )
        assert replay_delivery == unknown_delivery

        (case.context.artifacts_dir / "channel-recovery-outcomes.json").write_text(
            json.dumps(
                {
                    "workspace_offline": {
                        "workspace_id": offline_workspace_id,
                        "workspace_root": offline_root,
                        "delivery": offline_delivery,
                        "restored_delivery": restored_offline,
                        "model_artifacts": sorted(calls_before),
                    },
                    "unknown_send": {
                        "call_id": unknown_call,
                        "delivery": unknown_delivery,
                        "attempts_before_reconnect": unknown_attempts,
                        "attempts_after_reconnect": _for_source(
                            replay_state,
                            "attempts",
                            unknown_source,
                        ),
                    },
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )


__all__ = ["channel_gateway_case", "prepared_channel_provider_package"]
