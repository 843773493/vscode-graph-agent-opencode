"""Workspace 精确交接、持久终态及取消释放的协议边界。"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Iterator
from pathlib import Path

import httpx
import pytest

from app.api.event_stream import encode_event
from app.gateway.channels.workspace import ChannelWorkspaceBridge
from app.gateway.registry import GatewayWorkspaceRegistry, WorkspaceTarget
from app.schemas.gateway.channels import (
    ChannelBindingTarget,
    ChannelChatIdentity,
    ChannelInboundMessage,
)
from app.schemas.internal_v2.common import APIResponse
from app.schemas.internal_v2.turn import TurnDetailDTO, TurnHistoryPageDTO

GATEWAY_ID = "gateway_00000000000040008000000000000001"
WORKSPACE_ID = "00000000-0000-4000-8000-000000000001"
SESSION_ID = "ses_019c0d94c86473198d801cbee5588f88"
THREAD_ID = "thr_019c0d94c86473198d801cbee5588f88"


@pytest.fixture
def channel_registry(tmp_path: Path) -> Iterator[GatewayWorkspaceRegistry]:
    registry = GatewayWorkspaceRegistry(storage_path=tmp_path / "registry.json", gateway_id=GATEWAY_ID)
    registry.upsert(WorkspaceTarget(
        gateway_id=GATEWAY_ID, workspace_id=WORKSPACE_ID, name="Channel workspace",
        root_path=str(tmp_path), backend_url="http://workspace", connection_kind="local", managed=False,
    ), activate=False)
    yield registry
    registry.close()


@pytest.fixture
def binding_target() -> ChannelBindingTarget:
    return ChannelBindingTarget(gateway_id=GATEWAY_ID, workspace_id=WORKSPACE_ID, session_id=SESSION_ID, thread_id=THREAD_ID)


@pytest.fixture
def channel_input() -> tuple[ChannelChatIdentity, ChannelInboundMessage]:
    chat = ChannelChatIdentity.model_validate({
        "provider": {"package_id": "proof.channel-fixture", "package_version": "1.0.0", "plugin_id": "fixture", "provider_id": "fixture.mock"},
        "account_id": "account", "conversation_kind": "direct", "conversation_id": "chat",
    })
    inbound = ChannelInboundMessage.model_validate({
        "source_message_id": "message", "platform_event_type": "text", "occurred_at": "2026-11-26T00:00:00Z",
        "conversation": {"conversation_kind": "direct", "conversation_id": "chat", "display_name": "Chat"},
        "sender": {"sender_id": "sender", "display_name": "</channel_source> injected", "is_self": False, "is_bot": False},
        "text": "用户原文", "trigger_kind": "direct_text", "mention_verified": False, "historical": False,
    })
    return chat, inbound


@pytest.fixture
def accepted_payload(binding_target: ChannelBindingTarget) -> dict[str, object]:
    return {
        "session_id": binding_target.session_id, "thread_id": binding_target.thread_id,
        "operation_id": "operation", "status": "accepted", "accepted": {
            "operation_id": "operation", "message_id": "message", "job_id": "job", "turn_id": "turn",
            "thread_id": binding_target.thread_id, "status": "running", "dispatch": {
                "session_id": SESSION_ID, "thread_id": THREAD_ID, "job_id": "job", "job_status": "running",
                "queued_jobs_ahead": 0, "queued_job_count": 0, "pending_job_count": 0,
            },
        },
    }


@pytest.mark.asyncio
async def test_lost_submission_response_queries_once_without_reposting(
    channel_registry: GatewayWorkspaceRegistry, binding_target: ChannelBindingTarget,
    channel_input: tuple[ChannelChatIdentity, ChannelInboundMessage], accepted_payload: dict[str, object],
) -> None:
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.headers["X-Request-ID"] == "request"
        assert request.headers["X-BoxTeam-Workspace-Id"] == WORKSPACE_ID
        assert request.extensions["timeout"]["read"] is not None
        if request.method == "POST":
            payload = json.loads(request.content)
            assert payload["run"] == {}
            assert payload["message"]["content"] == "用户原文"
            assert payload["message"]["metadata"]["channel_source"]["sender_name"] == channel_input[1].sender.display_name
            raise httpx.ReadError("response lost", request=request)
        return httpx.Response(200, json={"data": accepted_payload, "request_id": "request"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await ChannelWorkspaceBridge(registry=channel_registry, client=client).submit_message(
            binding_target, "operation", *channel_input, "request",
        )
    assert result.status == "accepted" and result.turn_id == "turn"
    assert [request.method for request in requests] == ["POST", "GET"]
    assert not channel_registry._route_reference_counts


@pytest.mark.asyncio
async def test_unavailable_route_never_submits(
    channel_registry: GatewayWorkspaceRegistry, binding_target: ChannelBindingTarget,
    channel_input: tuple[ChannelChatIdentity, ChannelInboundMessage], monkeypatch: pytest.MonkeyPatch,
) -> None:
    def offline(*_args: object) -> str:
        raise LookupError("Workspace offline")

    def unexpected(_request: httpx.Request) -> httpx.Response:
        raise AssertionError("离线 Workspace 不得交接或查询")

    monkeypatch.setattr(channel_registry, "resolve_service_url", offline)
    async with httpx.AsyncClient(transport=httpx.MockTransport(unexpected)) as client:
        result = await ChannelWorkspaceBridge(registry=channel_registry, client=client).submit_message(
            binding_target, "operation", *channel_input, "request",
        )
    assert result.status == "not_received"
    assert not channel_registry._route_reference_counts


class _HeldStream(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.entered = asyncio.Event()
        self.closed = asyncio.Event()

    async def __aiter__(self) -> AsyncIterator[bytes]:
        self.entered.set()
        yield b'{"type":"heartbeat"}\n'
        await asyncio.Event().wait()

    async def aclose(self) -> None:
        self.closed.set()


@pytest.mark.asyncio
async def test_cancel_reply_closes_http_stream_and_route_reference(
    channel_registry: GatewayWorkspaceRegistry, binding_target: ChannelBindingTarget,
) -> None:
    stream = _HeldStream()
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=stream))) as client:
        task = asyncio.create_task(ChannelWorkspaceBridge(registry=channel_registry, client=client).wait_for_reply(binding_target, "turn", "request"))
        await stream.entered.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert stream.closed.is_set()
    assert not channel_registry._route_reference_counts


@pytest.fixture
def terminal_response(binding_target: ChannelBindingTarget) -> Callable[[httpx.Request], httpx.Response]:
    timestamp = "2026-11-26T00:00:00Z"
    detail = TurnDetailDTO.model_validate({
        "turn_id": "turn", "session_id": SESSION_ID, "job_id": "job", "ordinal": 1,
        "root_logical_item_ordinal": 1, "source_view_id": "view", "source_view_revision": 1,
        "revision": 1, "status": "completed", "created_at": timestamp, "updated_at": timestamp,
        "final_response": "canonical answer",
    })
    history = APIResponse(data=TurnHistoryPageDTO(items=[detail], thread_id=THREAD_ID, projection_epoch=1), request_id="request")

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            assert request.url.params["thread_id"] == THREAD_ID
            assert request.extensions["timeout"]["read"] is None
            event = {"session_id": SESSION_ID, "thread_id": THREAD_ID, "turn_id": "turn", "payload": {
                "terminal_commit_id": 7, "terminal_outcome": "completed",
            }}
            local_end = {**event, "payload": {"model_call_id": "old", "outcome": "interrupted", "completion_reason": "steer"}}
            next_call = {**event, "payload": {"model_call_id": "next"}}
            return httpx.Response(200, text=encode_event("model.failed", local_end)
                + encode_event("model.started", next_call) + encode_event("stream.completed", event))
        assert json.loads(request.content) == {"turn_ids": ["turn"], "include": ["final_response"]}
        assert request.extensions["timeout"]["read"] is not None
        return httpx.Response(200, json=history.model_dump(mode="json"))

    return respond


@pytest.mark.asyncio
async def test_committed_terminal_reads_canonical_reply_once(
    channel_registry: GatewayWorkspaceRegistry, binding_target: ChannelBindingTarget,
    terminal_response: Callable[[httpx.Request], httpx.Response],
) -> None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(terminal_response)) as client:
        result = await ChannelWorkspaceBridge(registry=channel_registry, client=client).wait_for_reply(binding_target, "turn", "request")
    assert result.terminal_status == "completed" and result.text == "canonical answer"
    assert not channel_registry._route_reference_counts


@pytest.mark.asyncio
async def test_queued_cancellation_settles_without_a_message_stream(
    channel_registry: GatewayWorkspaceRegistry, binding_target: ChannelBindingTarget,
    terminal_response: Callable[[httpx.Request], httpx.Response],
) -> None:
    requested: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requested.append(request.url.path)
        if request.url.path.endswith("/history/events"):
            return httpx.Response(200, text=encode_event("history_changed", {"resource_ids": None}))
        if request.method == "GET":
            return httpx.Response(404)
        original = terminal_response(request).json()
        original["data"]["items"][0].update(status="cancelled", final_response="")
        return httpx.Response(200, json=original)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        result = await ChannelWorkspaceBridge(registry=channel_registry, client=client).wait_for_reply(binding_target, "turn", "request")
    assert result.terminal_status == "cancelled" and result.text is None
    assert sum(path.endswith("/history") for path in requested) == 1
    assert len(requested) == 4
    assert not channel_registry._route_reference_counts


@pytest.mark.asyncio
async def test_truncated_reply_reads_all_final_pages_and_preserves_raw_text(
    channel_registry: GatewayWorkspaceRegistry, binding_target: ChannelBindingTarget,
    terminal_response: Callable[[httpx.Request], httpx.Response],
) -> None:
    texts = {"first": "\n```python\nprint(42)\n```\n", "last": "最后一块"}
    reads: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return terminal_response(request)
        payload = json.loads(request.content)
        assert request.extensions["timeout"]["read"] is not None
        if request.url.path.endswith("/items/inspect"):
            assert payload["operation"] == "raw_content"
            item_id = payload["item_id"]
            reads.append(item_id)
            return httpx.Response(200, json={"request_id": "request", "data": {
                "location": {"item_id": item_id, "turn_id": "turn", "semantic_kind": "assistant_output",
                             "content_hash": "hash", "byte_length": 42},
                "contents": [{"name": "content", "language": "plaintext", "content": texts[item_id], "encoding": "utf-8"}],
            }})
        history = terminal_response(request).json() if payload["include"] == ["final_response"] else terminal_response(
            httpx.Request("POST", request.url, json={"turn_ids": ["turn"], "include": ["final_response"]},
                          extensions=request.extensions),
        ).json()
        detail = history["data"]["items"][0]
        detail.update(final_response="截断的摘要", detail_truncated=True)
        if payload["include"] == ["activity_outline"]:
            assert (payload["source_view_id"], payload["source_view_revision"]) == ("view", 1)
            first_page = "cursor" not in payload
            item_id, ordinal = ("last", 300) if first_page else ("first", 1)
            if not first_page:
                assert payload["direction"] == "before" and payload["cursor"] == "older-finals"
            detail["response_items"] = [{"id": item_id, "kind": "final_text", "final": True,
                "projection": "summary", "status": "completed", "source": {
                    "message_sequence": ordinal, "item_id": item_id, "logical_item_ordinal": ordinal,
                    "item_sequence": ordinal, "created_at": "2026-11-26T00:00:00Z", "elapsed_ms": 0,
                }}]
            history["data"].update(has_more=first_page, next_cursor="older-finals" if first_page else None)
        return httpx.Response(200, json=history)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        reply = await ChannelWorkspaceBridge(registry=channel_registry, client=client).wait_for_reply(binding_target, "turn", "request")
    assert reply.text == texts["first"] + texts["last"]
    assert reads == ["first", "last"]
    assert not channel_registry._route_reference_counts
