import { afterEach, expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { useState } from "react";
import { useRealtimeSocket } from "../../../../../../tests/harness/js/realtime-socket";
import type { AppState } from "../../types/frontend";
import { INITIAL_APP_STATE } from "../app/appStateSeed";
import { cloneMaps } from "../../state/appStateMaps";
import { apiSuccessResponse, installGatewayFetch, restoreGatewayTestEnvironment,
  TEST_GATEWAY_WORKSPACE_KEY as workspace } from "../../tests/fixtures/session/gatewayEnvironment";
import { useSessionExecutionSnapshot } from "./useSessionExecutionSnapshot";

useRealtimeSocket();
let renderer: ReactTestRenderer | undefined;
let state = INITIAL_APP_STATE;
let controller: ReturnType<typeof useSessionExecutionSnapshot>;
const key = JSON.stringify([workspace, "session", "child"]);
function Probe({ active = true }: { active?: boolean }) {
  const [view, setState] = useState<AppState>(() => ({ ...cloneMaps(INITIAL_APP_STATE), currentSessionWorkspaceId: workspace,
    currentSession: { session_id: "session", thread_id: "main", workspace_id: "workspace-one", resource_identity: "session:one", uri: "boxteam://workspace/workspace-one/resources/session/session-one", scope: "workspace", title: "会话", current_agent_id: "default",
      created_at: "2026-11-15T00:00:00Z", updated_at: "2026-11-15T00:00:00Z" } }));
  state = view;
  controller = useSessionExecutionSnapshot({ active, apiPort: 8111, currentSessionId: "session", currentThreadId: "child",
    currentSessionCacheKey: key, currentWorkspaceId: workspace, setState });
  return null;
}
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; restoreGatewayTestEnvironment(); });
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1)); });
  }
  throw new Error("执行摘要未收到权威状态");
}

test("执行摘要消费实时队列；显式确认才补读，停用仅释放订阅", async () => {
  const snapshot = { session_id: "session", thread_id: "child", active_job_id: "job-child", requests: [], snapshot_version: 1 };
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = 0;
  const requests: string[] = [];
  installGatewayFetch(({ path }) => {
    requests.push(path);
    if (path === "/api/v1/jobs/control/events") return new Response(new ReadableStream<Uint8Array>({
      start(value) { stream = value; value.enqueue(new TextEncoder().encode(JSON.stringify({ type: "event", event: "pending", id: null, data: snapshot }) + "\n")); },
      cancel() { cancelled++; },
    }), { headers: { "Content-Type": "application/x-ndjson" } });
    expect(path).toBe("/api/v1/sessions/session/pending-requests");
    return apiSuccessResponse(snapshot);
  });
  await act(async () => { renderer = create(<Probe />); });
  await until(() => state.activeJobIdsBySession.get(key) === "job-child");
  expect(requests).toEqual(["/api/v1/jobs/control/events"]);
  await act(async () => { stream.enqueue(new TextEncoder().encode(JSON.stringify({ type: "event", event: "pending", id: null, data: { ...snapshot, active_job_id: null, snapshot_version: 2 } }) + "\n")); });
  await until(() => !state.activeJobIdsBySession.has(key));
  expect(requests).toHaveLength(1);
  snapshot.snapshot_version = 3;
  await act(async () => { await controller.confirmExecutionSnapshot(); });
  expect(requests).toEqual(["/api/v1/jobs/control/events", "/api/v1/sessions/session/pending-requests"]);
  await act(async () => { renderer!.update(<Probe active={false} />); });
  await until(() => cancelled === 1);
  await act(async () => { renderer!.update(<Probe />); });
  await until(() => state.activeJobIdsBySession.get(key) === "job-child");
  expect(requests.filter(path => path.endsWith('/control/events'))).toHaveLength(2);
});
