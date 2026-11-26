"""通道交接只使用 Workspace 原消息、操作查询与精确 Turn 读取入口。"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Literal
from urllib.parse import quote

import httpx

from app.core.failures import failure_detail
from app.gateway.proxy_upstream import UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS
from app.gateway.registry import GatewayWorkspaceRegistry
from app.schemas.gateway.channels import (
    ChannelBindingRequestTarget,
    ChannelBindingTarget,
    ChannelChatIdentity,
    ChannelFailureDTO,
    ChannelInboundMessage,
)
from app.schemas.internal_v2.common import APIResponse
from app.schemas.internal_v2.message import (
    MessageRunAccepted,
    MessageSubmissionResultDTO,
)
from app.schemas.internal_v2.session import SessionMainThreadDTO
from app.schemas.internal_v2.turn import TurnDetailDTO, TurnHistoryPageDTO
from app.schemas.internal_v2.turn_search import ThreadItemInspectionDTO


@dataclass(frozen=True, slots=True)
class WorkspaceSubmissionResult:
    status: Literal["accepted", "not_received", "unknown"]
    turn_id: str | None = None
    failure: ChannelFailureDTO | None = None


@dataclass(frozen=True, slots=True)
class WorkspaceReply:
    terminal_status: str
    text: str | None


class ChannelWorkspaceBridge:
    def __init__(self, *, registry: GatewayWorkspaceRegistry, client: httpx.AsyncClient) -> None:
        self._registry = registry
        self._client = client

    @asynccontextmanager
    async def _route(
        self, target: ChannelBindingTarget | ChannelBindingRequestTarget, request_id: str,
        *, streaming: bool = False,
    ) -> AsyncIterator[tuple[str, dict[str, str]]]:
        resolved = self._registry.resolve_request_target(target.workspace_id, target.gateway_id)
        # 通道只归本 Gateway；SSH 工作区沿原本机 registry 路由访问。
        if resolved.gateway_id != self._registry.gateway_id:
            raise ValueError("通道不能绑定其他 Gateway 的工作区")
        url = self._registry.resolve_service_url(resolved.key, "workspace_api")
        headers = self._registry.target_request_headers(resolved)
        headers.update({"X-Request-ID": request_id, "X-BoxTeam-Gateway-Id": self._registry.gateway_id})
        self._registry.acquire_route_reference(resolved.key, streaming=streaming)
        try:
            yield url.rstrip("/"), headers
        finally:
            self._registry.release_route_reference(resolved.key, streaming=streaming)

    @staticmethod
    def _session_path(target: ChannelBindingTarget | ChannelBindingRequestTarget) -> str:
        return f"/api/v1/sessions/{quote(target.session_id, safe='')}"

    @classmethod
    def _thread_path(cls, target: ChannelBindingTarget) -> str:
        return cls._session_path(target) + f"/threads/{quote(target.thread_id, safe='')}"

    async def resolve_target(
        self, target: ChannelBindingRequestTarget, request_id: str,
    ) -> ChannelBindingTarget:
        async with self._route(target, request_id) as (url, headers):
            if not target.thread_id:
                response = await self._client.get(url + self._session_path(target) + "/main-thread", headers=headers,
                                                  timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS)
                response.raise_for_status()
                result = APIResponse[SessionMainThreadDTO].model_validate(response.json())
                if result.data is None or result.data.session_id != target.session_id:
                    raise ValueError("Workspace main Thread 回执归属错误")
                return target.persisted(result.data.thread_id)
            resolved = target.persisted(target.thread_id)
            # 精确历史入口负责真实 Thread 的访问和存在性；不复制 Backend 准入规则。
            response = await self._client.post(
                url + self._thread_path(resolved) + "/history", headers=headers,
                json={"turns": 1, "include": []}, timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            result = APIResponse[TurnHistoryPageDTO].model_validate(response.json())
            if result.data is None or result.data.thread_id != resolved.thread_id:
                raise ValueError("Workspace Thread 回执归属错误")
            return resolved

    @staticmethod
    def _accepted(value: MessageRunAccepted, target: ChannelBindingTarget, operation_id: str) -> WorkspaceSubmissionResult:
        if value.operation_id != operation_id or value.thread_id != target.thread_id or not value.turn_id:
            raise ValueError("Workspace 消息交接回执与原 operation／Thread 不一致")
        return WorkspaceSubmissionResult("accepted", value.turn_id)

    async def submit_message(
        self, target: ChannelBindingTarget, operation_id: str, chat: ChannelChatIdentity,
        inbound: ChannelInboundMessage, request_id: str,
    ) -> WorkspaceSubmissionResult:
        sent = False
        try:
            async with self._route(target, request_id) as (url, headers):
                sent = True
                response = await self._client.post(
                    url + self._thread_path(target) + "/messages", headers=headers,
                    timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS,
                    json={
                        "operation_id": operation_id, "run": {},
                        "message": {"role": "user", "content": inbound.text, "metadata": {
                            "channel_source": {
                                "gateway_id": target.gateway_id,
                                "package_id": chat.provider.package_id,
                                "plugin_id": chat.provider.plugin_id,
                                "provider_id": chat.provider.provider_id,
                                "account_id": chat.account_id,
                                "tenant_id": chat.tenant_id,
                                "conversation_kind": chat.conversation_kind,
                                "conversation_id": chat.conversation_id,
                                "topic_id": chat.topic_id,
                                "source_message_id": inbound.source_message_id,
                                "sender_id": inbound.sender.sender_id,
                                "sender_name": inbound.sender.display_name,
                            },
                        }},
                    },
                )
                response.raise_for_status()
                result = APIResponse[MessageRunAccepted].model_validate(response.json())
                if result.data is None:
                    raise ValueError("Workspace 消息交接缺少接收回执")
                return self._accepted(result.data, target, operation_id)
        except (LookupError, RuntimeError, httpx.HTTPError, ValueError) as error:
            if not sent or isinstance(error, httpx.HTTPStatusError) and 400 <= error.response.status_code < 500:
                return WorkspaceSubmissionResult("not_received", failure=ChannelFailureDTO(
                    code="workspace_not_received", message=failure_detail(error, stage="channel-submit", label="Workspace 未接收消息"),
                ))
            # POST 已发出后不能因响应丢失重新提交；只查询原 operation。
            return await self.recover_submission(target, operation_id, request_id)

    async def recover_submission(
        self, target: ChannelBindingTarget, operation_id: str, request_id: str,
    ) -> WorkspaceSubmissionResult:
        try:
            async with self._route(target, request_id) as (url, headers):
                response = await self._client.get(
                    url + self._thread_path(target) + "/message-submissions/" + quote(operation_id, safe=""),
                    headers=headers, timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS,
                )
                response.raise_for_status()
                result = APIResponse[MessageSubmissionResultDTO].model_validate(response.json()).data
                if result is None or (result.session_id, result.thread_id, result.operation_id) != (
                    target.session_id, target.thread_id, operation_id,
                ):
                    raise ValueError("Workspace 操作查询回执归属错误")
                if result.status == "accepted" and result.accepted is not None:
                    return self._accepted(result.accepted, target, operation_id)
        except (LookupError, RuntimeError, httpx.HTTPError, ValueError) as error:
            # 查询失败不证明原提交未接收；未知不保留正文，也不自动重放。
            return WorkspaceSubmissionResult("unknown", failure=ChannelFailureDTO(
                code="workspace_submission_unknown", message=failure_detail(error, stage="channel-submission-query", label="Workspace 消息接收查询失败"),
            ))
        return WorkspaceSubmissionResult("unknown", failure=ChannelFailureDTO(
            code="workspace_submission_unknown", message="Workspace 消息接收结果未知，未自动重发。",
        ))

    @asynccontextmanager
    async def _turn_stream(
        self, url: str, headers: dict[str, str], target: ChannelBindingTarget, turn_id: str,
    ) -> AsyncIterator[httpx.Response | WorkspaceReply]:
        path = self._session_path(target) + f"/turns/{quote(turn_id, safe='')}/message-stream"

        async def open_stream() -> httpx.Response:
            return await self._client.send(self._client.build_request(
                "GET", url + path, headers=headers, params={"thread_id": target.thread_id}, timeout=None,
            ), stream=True)

        response = await open_stream()
        try:
            if response.status_code == 404:
                await response.aclose()
                # 排队时尚未创建 Turn 流。原观察入口先订阅再发初始通知，避免订阅竞态。
                async with self._client.stream(
                    "GET", url + self._thread_path(target) + "/history/events", headers=headers, timeout=None,
                ) as changes:
                    changes.raise_for_status()
                    async for line in changes.aiter_lines():
                        if not line or json.loads(line).get("event") != "history_changed":
                            continue
                        response = await open_stream()
                        if response.status_code != 404:
                            break
                        await response.aclose()
                        # 取消排队的执行可能从未建流；只在原事件唤醒时查此 Turn 的终态。
                        detail = await self._turn_detail(url, headers, target, turn_id)
                        terminal = {"cancelled": "cancelled", "failed": "failed", "timed_out": "interrupted"}.get(detail.status)
                        if terminal is not None:
                            yield WorkspaceReply(terminal, None)
                            return
                    else:
                        raise RuntimeError("Workspace 历史观察结束，但排队 Turn 尚无消息流")
            response.raise_for_status()
            yield response
        finally:
            await response.aclose()

    async def _turn_detail(
        self, url: str, headers: dict[str, str], target: ChannelBindingTarget, turn_id: str,
    ) -> TurnDetailDTO:
        response = await self._client.post(
            url + self._thread_path(target) + "/history", headers=headers,
            json={"turn_ids": [turn_id], "include": ["final_response"]},
            timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        page = APIResponse[TurnHistoryPageDTO].model_validate(response.json()).data
        if page is None or page.thread_id != target.thread_id or len(page.items) != 1 or page.items[0].turn_id != turn_id:
            raise ValueError("Workspace 最终回复回执归属错误")
        return page.items[0]

    async def wait_for_reply(
        self, target: ChannelBindingTarget, turn_id: str, request_id: str,
    ) -> WorkspaceReply:
        async with self._route(target, request_id, streaming=True) as (url, headers):
            outcome: str | None = None
            async with self._turn_stream(url, headers, target, turn_id) as response:
                if isinstance(response, WorkspaceReply):
                    return response
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    frame = json.loads(line)
                    if frame.get("type") != "event":
                        continue
                    event = frame["data"]
                    if (event.get("session_id"), event.get("thread_id"), event.get("turn_id")) != (
                        target.session_id, target.thread_id, turn_id,
                    ):
                        raise ValueError("Workspace 消息事件归属错误")
                    payload = event["payload"]
                    if payload.get("terminal_commit_id") is not None:
                        outcome = payload.get("terminal_outcome")
                        if not isinstance(outcome, str) or not outcome:
                            raise ValueError("Workspace 已提交终态缺少 outcome")
                        break
            if outcome is None:
                raise RuntimeError("Workspace 消息流结束但没有已提交终态")
            detail = await self._turn_detail(url, headers, target, turn_id)
            # 正常回复只读一次原展示投影；超预算时沿原轮廓分页取得全部 final 引用。
            text = detail.final_response
            if detail.detail_truncated:
                finals: dict[int, str] = {}
                cursor: str | None = None
                while True:
                    outline = await self._client.post(
                        url + self._thread_path(target) + "/history", headers=headers,
                        timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS,
                        json={"turn_ids": [turn_id], "include": ["activity_outline"],
                              "source_view_id": detail.source_view_id, "source_view_revision": detail.source_view_revision,
                              **({"direction": "before", "cursor": cursor} if cursor else {})},
                    )
                    outline.raise_for_status()
                    page = APIResponse[TurnHistoryPageDTO].model_validate(outline.json()).data
                    if page is None or page.thread_id != target.thread_id or len(page.items) != 1 or page.items[0].turn_id != turn_id:
                        raise ValueError("Workspace 最终回复轮廓归属错误")
                    for part in page.items[0].response_items:
                        if part.final:
                            if part.source.item_id is None or part.source.logical_item_ordinal is None:
                                raise ValueError("Workspace 最终回复缺少 canonical Item 坐标")
                            finals[part.source.logical_item_ordinal] = part.source.item_id
                    if not page.has_more:
                        break
                    cursor = page.next_cursor
                    if cursor is None:
                        raise ValueError("Workspace 回复轮廓尚未读完但缺少续点")
                parts: list[str] = []
                for _, item_id in sorted(finals.items()):
                    content_response = await self._client.post(
                        url + self._thread_path(target) + "/items/inspect", headers=headers,
                        timeout=UPSTREAM_RESPONSE_HEADERS_TIMEOUT_SECONDS,
                        json={"item_id": item_id, "operation": "raw_content"},
                    )
                    content_response.raise_for_status()
                    content = APIResponse[ThreadItemInspectionDTO].model_validate(content_response.json()).data
                    if content is None or content.location is None or (content.location.item_id, content.location.turn_id) != (item_id, turn_id):
                        raise ValueError("Workspace 最终 Item 内容归属错误")
                    parts.extend(part.content for part in content.contents
                                 if part.name == "content" and part.encoding == "utf-8" and part.content is not None)
                text = "".join(parts)
            return WorkspaceReply(outcome, text or None)
