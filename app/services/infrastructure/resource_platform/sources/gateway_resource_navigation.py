"""文件工具经已配置 Gateway 导航；联邦选路及执行仍归原 owner。"""

from __future__ import annotations

import asyncio
import contextvars
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

import httpx
from boxteam_plugin_sdk.request_context import require_current_request_id
from pydantic import ValidationError

from app.core.failures import (
    failure_detail,
    mark_public_failure,
    public_failure_message,
)
from app.core.resource_uri import (
    ResourceUriGrammarError,
    parse_resource_uri,
    resource_display_uri,
)
from app.gateway.federation.errors import (
    FEDERATION_ERROR_CODES,
    FEDERATION_MALFORMED_FRAME,
    FederationError,
)
from app.schemas.internal_v2.common import APIResponse
from app.schemas.internal_v2.resource_navigation import (
    ResourceNavigationNodeDTO,
    ResourceNavigationRequest,
    ResourceNavigationResultDTO,
)
from app.services.infrastructure.gateway_client_common import GatewayTransportConnection
from app.services.infrastructure.resource_platform.sources.resource_navigation import (
    NAVIGATION_DEADLINE_HEADER,
    ResourceFileOperationError,
    ResourceNavigation,
    navigation_deadline,
    navigation_deadline_at,
)
from app.services.infrastructure.resource_platform.virtual_resources.resolver import (
    ResourceUriResolveError,
    resource_navigation_node,
)


def navigation_http_error(error: httpx.HTTPStatusError, *, uri: str, request_id: str) -> httpx.HTTPStatusError:
    """工具与 HTTP 入口共用同一次失败投影，原响应及完整诊断只留原因链。"""
    if public_failure_message(error) is not None:
        return error
    error.add_note(f"Gateway 文件导航原始响应: {error.response.text}")
    detail = failure_detail(error, stage="gateway_navigation_http", label=(
        f"Gateway 文件导航失败: uri={uri}, request_id={request_id}, status={error.response.status_code}"
    ))
    failure = httpx.HTTPStatusError(detail, request=error.request, response=error.response)
    failure.__cause__ = error
    return mark_public_failure(failure, detail)


async def send_navigation_request(outgoing: httpx.Request, *, deadline: float) -> httpx.Response:
    """HTTPX 分阶段 timeout 之外，整个发送/读取共用原调用总期限。"""
    ResourceNavigation._check_deadline(deadline)
    try:
        async with asyncio.timeout(max(0, deadline - time.monotonic())):
            async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
                return await client.send(outgoing)
    except (TimeoutError, httpx.TimeoutException) as error:
        raise ResourceFileOperationError("output_limit_exceeded", "文件导航超过本次总期限", reason="deadline") from error


def send_navigation_request_sync(outgoing: httpx.Request, *, deadline: float) -> httpx.Response:
    # 同步工具也使用同一有界 HTTP 实现；独立事件循环不借用来源观察连接。
    context = contextvars.copy_context()
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="file-navigation") as executor:
        return executor.submit(context.run, asyncio.run, send_navigation_request(outgoing, deadline=deadline)).result()



def reserve_navigation_envelope(request: ResourceNavigationRequest, request_id: str) -> ResourceNavigationRequest:
    """原生查询在生产页时预留实际 HTTP 信封，不在交付后截断或重跑。"""
    if request.operation != "list" and not (request.operation == "search" and request.search_mode in {"glob", "content"}):
        return request
    overhead = len(APIResponse(data={}, request_id=request_id).model_dump_json().encode()) - 2
    return request.model_copy(update={"max_response_bytes": request.max_response_bytes - overhead})


def qualify_navigation_result(
    result: ResourceNavigationResultDTO, *, uri: str, gateway_id: str,
) -> ResourceNavigationResultDTO:
    """各边界共用归属校验；文件匹配必须属于已返回节点及原请求根。"""
    root = parse_resource_uri(uri, local_gateway_id=gateway_id)
    try:
        resource_navigation_node(root, resource_shape=result.node.resource_shape)
    except ResourceUriResolveError as error:
        raise FederationError(FEDERATION_MALFORMED_FRAME, "导航响应的节点形态不符合资源根合同") from error

    canonical_root = root
    if result.node.canonical_uri is not None:
        try:
            canonical_root = parse_resource_uri(result.node.canonical_uri, local_gateway_id=gateway_id)
        except ResourceUriGrammarError as error:
            raise FederationError(FEDERATION_MALFORMED_FRAME, "文件规范引用包含非法 URI") from error
        if (root.kind != "files" or canonical_root.gateway_authority is not None
                or (canonical_root.scope, canonical_root.scope_id, canonical_root.kind) != (root.scope, root.scope_id, root.kind)
                or len(canonical_root.tail_segments) != len(root.tail_segments)
                or canonical_root.tail_segments[:1] != root.tail_segments[:1]):
            raise FederationError(FEDERATION_MALFORMED_FRAME, "文件规范引用改变资源根或归属")

    def qualify_uri(value: str, *, child: bool, canonical: bool = False) -> str:
        try:
            resource = parse_resource_uri(value, local_gateway_id=gateway_id)
        except ResourceUriGrammarError as error:
            raise FederationError(FEDERATION_MALFORMED_FRAME, "导航响应包含非法 URI") from error
        if resource.gateway_authority is not None or (resource.scope, resource.scope_id, resource.kind) != (root.scope, root.scope_id, root.kind):
            raise FederationError(FEDERATION_MALFORMED_FRAME, "导航响应改变资源归属")
        tail = resource.tail_segments
        boundary = canonical_root if canonical else root
        same_file = result.node.resource_shape == "file" and tail == boundary.tail_segments
        if (not child and tail != boundary.tail_segments) or (child and not same_file and (len(tail) <= len(boundary.tail_segments) or tail[:len(boundary.tail_segments)] != boundary.tail_segments)):
            raise FederationError(FEDERATION_MALFORMED_FRAME, "导航响应越出请求根")
        return resource_display_uri(scope=resource.scope, scope_id=resource.scope_id, kind=resource.kind,
            tail_segments=tail, gateway_authority=None if canonical else gateway_id)

    file_uris = {node.uri for node in result.entries if node.resource_shape == "file"}
    if any(match.uri not in file_uris for match in (*result.matches, *result.contexts, *result.counts)):
        raise FederationError(FEDERATION_MALFORMED_FRAME, "搜索匹配没有对应的文件节点")
    def qualify_node(node: ResourceNavigationNodeDTO, *, child: bool) -> ResourceNavigationNodeDTO:
        canonical = node.canonical_uri
        if canonical is not None and (result.node.canonical_uri is None or (
            canonical != result.node.canonical_uri + node.uri[len(result.node.uri):]
        )):
            raise FederationError(FEDERATION_MALFORMED_FRAME, "文件节点的规范引用与本次根不配对")
        return node.model_copy(update={"uri": qualify_uri(node.uri, child=child),
            "canonical_uri": None if canonical is None else qualify_uri(canonical, child=child, canonical=True)})

    return result.model_copy(update={
        "node": qualify_node(result.node, child=False),
        "entries": tuple(qualify_node(node, child=True) for node in result.entries),
        "matches": tuple(match.model_copy(update={"uri": qualify_uri(match.uri, child=True)}) for match in result.matches),
        "counts": tuple(count.model_copy(update={"uri": qualify_uri(count.uri, child=True)}) for count in result.counts),
        "skip_examples": tuple(qualify_uri(uri, child=True) for uri in result.skip_examples),
        "contexts": tuple(line.model_copy(update={"uri": qualify_uri(line.uri, child=True)}) for line in result.contexts),
    })


class GatewayResourceNavigation:
    """只传输固定 URI，不接受宿主路径、endpoint 或激活工作区。"""

    def __init__(self, *, workspace_id: str, connection: GatewayTransportConnection, local_token_supplier: Callable[[], str]) -> None:
        self._workspace_id = workspace_id
        self._connection, self._local_token_supplier = connection, local_token_supplier

    def _request(self, request: ResourceNavigationRequest, *, deadline: float) -> tuple[str, httpx.Request]:
        parsed = parse_resource_uri(request.uri)
        if parsed.gateway_authority is None or parsed.scope not in {"workspace", "gateway"}:
            raise ResourceUriResolveError("scope_mismatch", "Gateway 文件传输必须固定目标 authority 和资源根")
        request_id = require_current_request_id("Gateway 文件导航")
        outgoing = httpx.Request("POST", self._connection.resolve_gateway_url()
            + f"/api/gateway/resource-navigation/workspaces/{self._workspace_id}",
            headers={"X-Local-Token": self._local_token_supplier(), "X-Request-ID": request_id,
                     NAVIGATION_DEADLINE_HEADER: str(navigation_deadline_at(deadline))},
            json=request.model_dump(), extensions={"timeout": httpx.Timeout(min(
                self._connection.resolve_timeout_seconds(), max(0, deadline - time.monotonic()),
            )).as_dict()})
        return parsed.gateway_authority, outgoing

    def navigate_sync(self, request: ResourceNavigationRequest, *, deadline: float | None = None) -> ResourceNavigationResultDTO:
        deadline = navigation_deadline(request, deadline=deadline)
        gateway_id, outgoing = self._request(request, deadline=deadline)
        response = send_navigation_request_sync(outgoing, deadline=deadline)
        result = self._response(response, request, outgoing.headers["X-Request-ID"], gateway_id)
        ResourceNavigation._check_deadline(deadline)
        return result

    async def navigate(self, request: ResourceNavigationRequest, *, deadline: float | None = None) -> ResourceNavigationResultDTO:
        deadline = navigation_deadline(request, deadline=deadline)
        gateway_id, outgoing = self._request(request, deadline=deadline)
        response = await send_navigation_request(outgoing, deadline=deadline)
        result = self._response(response, request, outgoing.headers["X-Request-ID"], gateway_id)
        ResourceNavigation._check_deadline(deadline)
        return result

    @staticmethod
    def _response(response: httpx.Response, request: ResourceNavigationRequest,
                  request_id: str, gateway_id: str) -> ResourceNavigationResultDTO:
        payload = response.json()
        if response.headers.get("X-Request-ID") != request_id or payload.get("request_id") != request_id:
            raise FederationError(FEDERATION_MALFORMED_FRAME, "Gateway 文件导航响应 request_id 漂移")
        if response.is_error:
            detail = payload.get("detail")
            if isinstance(detail, dict):
                owner_detail = detail.get("detail", detail)
                if isinstance(owner_detail, dict) and owner_detail.get("owner") == "resource_file_operations":
                    raise ResourceFileOperationError(owner_detail["code"], owner_detail["message"], reason=owner_detail["reason"])
                if detail.get("owner") == "resource_uri_resolver":
                    raise ResourceUriResolveError(detail["code"], detail["message"])
                if detail.get("code") in FEDERATION_ERROR_CODES:
                    raise FederationError(detail["code"], detail["message"], detail=detail.get("detail"))
        try:
            response.raise_for_status()
        except httpx.HTTPStatusError as error:
            raise navigation_http_error(error, uri=request.uri, request_id=request_id) from error
        try:
            envelope = APIResponse[ResourceNavigationResultDTO].model_validate(payload)
        except ValidationError as error:
            raise FederationError(FEDERATION_MALFORMED_FRAME, "Gateway 文件导航响应不符合目标 owner 合同") from error
        if envelope.code != 0 or envelope.data is None:
            raise FederationError(FEDERATION_MALFORMED_FRAME, "Gateway 文件导航响应缺少成功结果")
        if len(response.content) > request.max_response_bytes:
            raise ResourceFileOperationError("output_limit_exceeded", "Gateway 文件导航回执超过响应预算", reason="response_byte_limit")
        return qualify_navigation_result(envelope.data, uri=request.uri, gateway_id=gateway_id)
