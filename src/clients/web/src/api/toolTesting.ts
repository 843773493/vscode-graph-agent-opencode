import type { APIResponse, ModelReference } from "../types/backend";
import type {
  ToolCatalogItem,
  ToolSelectionChange,
  ToolTestRun,
  ToolTestRunList,
} from "../types/toolTesting";
import { gatewayWorkspaceRequestHeaders, normalizePageResult, requestJson, unwrapApiData } from "./http";
import type { GatewayWorkspaceRequestTarget } from "./workspaceIdentity";

export async function getToolCatalog(
  port: number,
  agentId: string,
  target?: GatewayWorkspaceRequestTarget,
): Promise<ToolCatalogItem[]> {
  const query = new URLSearchParams({ agent_id: agentId });
  return unwrapApiData(await requestJson<APIResponse<ToolCatalogItem[]>>(
    port,
    `/api/v1/tools?${query.toString()}`,
    { headers: target && gatewayWorkspaceRequestHeaders(target) },
  ));
}

export async function updateToolSelection(
  port: number,
  agentId: string,
  changes: ToolSelectionChange[],
  target?: GatewayWorkspaceRequestTarget,
): Promise<ToolCatalogItem[]> {
  return unwrapApiData(await requestJson<APIResponse<ToolCatalogItem[]>>(
    port,
    "/api/v1/tools/selection",
    {
      method: "PATCH",
      headers: target && gatewayWorkspaceRequestHeaders(target),
      body: JSON.stringify({ agent_id: agentId, changes }),
    },
  ));
}

export async function startToolTest(
  port: number,
  toolId: string,
  agentId: string,
  target?: GatewayWorkspaceRequestTarget,
  modelRefs: ModelReference[] = [],
  repetitions = 1,
): Promise<ToolTestRun> {
  return unwrapApiData(await requestJson<APIResponse<ToolTestRun>>(
    port,
    `/api/v1/tools/${encodeURIComponent(toolId)}/tests`,
    {
      method: "POST",
      headers: target && gatewayWorkspaceRequestHeaders(target),
      body: JSON.stringify({ agent_id: agentId, model_refs: modelRefs, repetitions }),
    },
  ));
}

export async function getToolTestRun(
  port: number,
  runId: string,
  target?: GatewayWorkspaceRequestTarget,
): Promise<ToolTestRun> {
  return unwrapApiData(await requestJson<APIResponse<ToolTestRun>>(
    port,
    `/api/v1/tools/tests/${encodeURIComponent(runId)}`,
    { headers: target && gatewayWorkspaceRequestHeaders(target) },
  ));
}

export async function listToolTestRuns(
  port: number,
  target?: GatewayWorkspaceRequestTarget,
): Promise<ToolTestRun[]> {
  return normalizePageResult<ToolTestRun>(
    unwrapApiData(await requestJson<APIResponse<ToolTestRunList>>(
      port,
      "/api/v1/tools/tests?limit=50",
      { headers: target && gatewayWorkspaceRequestHeaders(target) },
    )),
    "工具测试记录列表",
  ).items;
}
