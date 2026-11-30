import { useRealtimeSocket } from "../../../../../../tests/harness/js/realtime-socket";
useRealtimeSocket();
import { HttpRequestError } from "../../api/http";
import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { REALTIME_IDLE_TIMEOUT_MS } from "../../api/stream/realtimeIdleTimeout";
import { useSessionMessageStream } from "./useSessionMessageStream";
import * as messageStreamApi from "../../api/stream/sessionMessageStream";
import * as api from "../../api";
import {
  MessageStreamCursorGoneError,
} from "../../api/stream/sessionMessageStream";
import { SESSION_STREAM_MAX_RECONNECT_ATTEMPTS } from "../sessionEventStream/sessionEventStreamPolicy";
import type { AppState } from "../../types/frontend";
import type { MessageStreamEvent, MessageStreamState } from "../../state/messageStream/index";
import { sessionScopeKey } from "../../state/session/sessionScope";
import { applySessionListConvergence } from "../../state/session/sessions";
import { useChildThreadLoader } from "./useChildThreadLoader";
import { useRequestLogLoader } from "../runtime/useRequestLogLoader";
import type { ChildThreadList } from "../../types/backend";
import { gatewayWorkspaceKey, type WorkspaceOwner } from "../../api/workspaceIdentity";
import { createAppStateMirror } from "../../tests/fixtures/session/appState";
import { createDeferredResult } from "../../tests/fixtures/session/asyncControl";
import {
  installGatewayFetch,
  restoreGatewayTestEnvironment,
} from "../../tests/fixtures/session/gatewayEnvironment";
import { installGatewayTestWindow } from "../../tests/fixtures/session/gatewayBrowserGlobals";
import {
  createSessionMessageStreamHarness,
} from "../../tests/fixtures/session/sessionMessageStream";

const OWNER = { gatewayId: "gateway_00000000000040008000000000000001", workspaceId: "00000000-0000-4000-8000-000000000001" };
const REMOTE_OWNER = { ...OWNER, gatewayId: "gateway_00000000000040008000000000000002" };
const WORKSPACE_KEY = gatewayWorkspaceKey(OWNER);
const REMOTE_WORKSPACE_KEY = gatewayWorkspaceKey(REMOTE_OWNER);

function expectOwnerHeaders(init: RequestInit | undefined): void {
  const headers = new Headers(init?.headers);
  expect(headers.get("X-BoxTeam-Target-Gateway-Id")).toBe(OWNER.gatewayId);
  expect(headers.get("X-BoxTeam-Workspace-Id")).toBe(OWNER.workspaceId);
}

afterEach(restoreGatewayTestEnvironment);

afterEach(() => {
  mock.restore();
  jest.useRealTimers();
});

/** 逐字复用的 AppState 镜像：会话级 map 全部给空值，用例只覆盖关心的字段。 */
function minimalState(): AppState {
  return {
    eventQueuesBySession: new Map(),
    sessionTraceHistoryBySession: new Map(),
    pendingConversations: new Map(),
    activeJobIdsBySession: new Map(),
    unreadSessionKeys: new Set(),
    sessionViewStates: new Map(),
    sessionAttachmentSummaries: new Map(),
    sessionsByWorkspace: new Map(),
    sessionGatewayWorkspaceById: new Map(),
    turnTimelinesBySession: new Map(),
    messageStreamsByTurnStream: new Map(),
  } as unknown as AppState;
}

type Mirror = ReturnType<typeof createAppStateMirror>;

/** 读镜像里第一条（唯一一条）Turn 消息流状态。 */
function streamOf(mirror: Mirror): MessageStreamState | undefined {
  return [...(mirror.current().messageStreamsByTurnStream ?? new Map()).values()][0];
}

test("当前 Item 的接收时刻只来自开始样本，正文增量不重新校准旧耗时", async () => {
  installZeroDelayWindow();
  const sessionId = "ses_activity_clock";
  const turnId = "turn_activity_clock";
  const initialState = minimalState();
  initialState.sessionsByWorkspace.set(WORKSPACE_KEY, [{ session_id: sessionId } as NonNullable<AppState["currentSession"]>]);
  const mirror = createAppStateMirror(initialState);
  let receive!: (event: MessageStreamEvent) => void;
  spyOn(messageStreamApi, "streamSessionMessageEvents").mockImplementation(async (_port, _session, _turn, options) => {
    receive = options!.onEvent!;
    await new Promise<void>(resolve => options!.signal!.addEventListener("abort", () => resolve(), {once:true}));
  });
  const Harness = createSessionMessageStreamHarness({apiPort:49_762, sessionId, turnId,
    threadId:"thr_00000000400070008000000000000002", workspaceId:WORKSPACE_KEY,
    sessionCacheKey:sessionScopeKey(WORKSPACE_KEY, sessionId)}, mirror.setState);
  let renderer!: ReactTestRenderer;
  try {
    await act(async () => { renderer = create(<Harness />); await Promise.resolve(); });
    await act(async () => { receive(streamEvent("clock", sessionId, turnId, 1, "block.started", {
      block_id:"thinking", carrier_type:"thinking", activity_timing:{elapsed_ms:1000},
    })); });
    expect(streamOf(mirror)?.lastEventReceivedAt).toBeNumber();
    await act(async () => { receive(streamEvent("clock", sessionId, turnId, 2, "block.delta", {
      block_id:"thinking", operation:"append", text:"继续思考",
    })); });
    expect(streamOf(mirror)?.blocks[0]?.activity_timing).toEqual({elapsed_ms:1000});
    expect(streamOf(mirror)?.lastEventReceivedAt).toBeUndefined();
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

/**
 * 把 window.setTimeout 压成 0 延迟，避免真实退避把有界重连用例拖到分钟级。
 * 由 afterEach(restoreGatewayTestEnvironment) 还原。
 */
function installZeroDelayWindow(): void {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      setTimeout: (handler: () => void) => globalThis.setTimeout(handler, 0),
      clearTimeout: (id: number) => globalThis.clearTimeout(id),
    },
  });
}

/** 构造一个 Turn 消息流事件信封，逐字段拼装避免每条用例手写完整 JSON。 */
function streamEvent(
  streamId: string,
  sessionId: string,
  turnId: string,
  eventSeq: number,
  type: MessageStreamEvent["type"],
  payload: Record<string, unknown>,
): MessageStreamEvent {
  return { thread_id: "thr_00000000400070008000000000000002",
    event_id: `evt_${streamId}_${eventSeq}`,
    session_id: sessionId,
    turn_id: turnId,
    turn_stream_id: `strm_${streamId}`,
    event_seq: eventSeq,
    type,
    payload,
  } as MessageStreamEvent;
}

/** NDJSON 线格式的事件块。 */
function eventBlock(event: MessageStreamEvent): string {
  return JSON.stringify({ type: "event", event: event.type, id: String(event.event_seq), data: event }) + "\n";
}

/** 由事件序列拼出完整的 application/x-ndjson 响应。 */
function eventResponse(events: MessageStreamEvent[]): Response {
  return new Response(events.map(eventBlock).join(""), {
    status: 200,
    headers: { "content-type": "application/x-ndjson", "X-Message-Stream-ID": events[0]!.turn_stream_id },
  });
}

/** 保持连接打开的 NDJSON 响应（用于「终态后服务端不关流」「半死连接」等场景）。 */
function eventStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/x-ndjson", "X-Message-Stream-ID": JSON.parse(chunks[0]!).data.turn_stream_id },
  });
}

/** opened + completed 的最小成功流。 */
function terminalStreamResponse(
  streamId: string,
  sessionId: string,
  turnId: string,
): Response {
  return eventResponse([
    streamEvent(streamId, sessionId, turnId, 1, "stream.opened", { status: "open" }),
    streamEvent(streamId, sessionId, turnId, 2, "stream.completed", {}),
  ]);
}

/** 只含前缀四种事件的非终态流，用于验收增量游标与正文。 */
function partialStreamResponse(): Response {
  return eventResponse([
    streamEvent("stream_async", "ses_stream_async", "turn_stream_async", 1, "stream.opened", { status: "open" }),
    streamEvent("stream_async", "ses_stream_async", "turn_stream_async", 2, "model.started", { model_call_id: "call_async", attempt: 1 }),
    streamEvent("stream_async", "ses_stream_async", "turn_stream_async", 3, "block.started", { block_id: "block_async", block_index: 0, carrier_type: "text" }),
    streamEvent("stream_async", "ses_stream_async", "turn_stream_async", 4, "block.delta", { block_id: "block_async", operation: "append", text: "实时增量" }),
  ]);
}

/** 终态后服务端仍保持事件连接：客户端不等待流关闭就必须收口。 */
function openAfterTerminalStreamResponse(): Response {
  return eventStreamResponse([
    eventBlock(streamEvent("stream_open", "ses_stream_open", "turn_stream_open", 1, "stream.opened", { status: "open" })),
    eventBlock(streamEvent("stream_open", "ses_stream_open", "turn_stream_open", 2, "stream.completed", {})),
  ]);
}

/** 终态 failure 用例的 stream.snapshot 快照流。 */
function snapshotStreamResponse(failureJson: string): Response {
  return eventResponse([
    streamEvent("failure_norm", "ses_failure_norm", "turn_failure_norm", 1, "stream.snapshot", {
      snapshot_seq: 1,
      stream_status: "failed",
      agent_loop_status: "failed",
      current_attempt: 1,
      blocks: [],
      tool_executions: [],
      tool_calls: [],
      model_calls: [],
      activities: [],
      resource_refs: [],
      resumable: false,
      failure: JSON.parse(failureJson),
    }),
  ]);
}

/** 终态 failure 用例的 stream.failed 事件流。 */
function failedStreamResponse(payload: Record<string, unknown>): Response {
  return eventResponse([
    streamEvent("failure_norm", "ses_failure_norm", "turn_failure_norm", 1, "stream.failed", payload),
  ]);
}

/** 权威 Turn 快照响应：只覆盖用例关心的字段，其余给安全的非终态默认值。 */
function streamSnapshot(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return { thread_id: "thr_00000000400070008000000000000002",
    session_id: "ses_snapshot",
    turn_id: "turn_snapshot",
    turn_stream_id: "strm_snapshot",
    snapshot_seq: 0,
    stream_status: "open",
    agent_loop_status: "running",
    current_attempt: 1,
    blocks: [],
    tool_executions: [],
    tool_calls: [],
    model_calls: [],
    activities: [],
    resource_refs: [],
    resumable: true,
    ...overrides,
  };
}

/**
 * 装配消息流用例：镜像 + Harness。sessionCacheKey 与 workspaceId/sessionId 一致，
 * 省掉每条用例重写的 props 块。
 */
function streamHarness(props: {
  port: number;
  sessionId: string;
  turnId: string;
  workspaceId: string;
  initialState?: AppState;
}): { mirror: Mirror; Harness: () => React.ReactNode } {
  const mirror = createAppStateMirror(props.initialState ?? minimalState());
  mirror.current().sessionsByWorkspace.set(props.workspaceId, [
    { session_id: props.sessionId, thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>,
  ]);
  const Harness = createSessionMessageStreamHarness({ threadId: "thr_00000000400070008000000000000002",
    apiPort: props.port,
    sessionId: props.sessionId,
    turnId: props.turnId,
    workspaceId: props.workspaceId,
    sessionCacheKey: sessionScopeKey(props.workspaceId, props.sessionId),
  }, mirror.setState);
  return { mirror, Harness };
}

/** 挂载渲染器，返回卸载函数。 */
async function renderHarness(
  Harness: () => React.ReactNode,
): Promise<{ renderer: ReactTestRenderer; unmount: () => void }> {
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(<Harness />);
  });
  return { renderer: renderer!, unmount: () => act(() => renderer!.unmount()) };
}

/** 挂载、等待真实时间 waitMs、卸载；用于单次终态收敛类用例。 */
async function runFor(
  Harness: () => React.ReactNode,
  waitMs: number,
): Promise<void> {
  const { unmount } = await renderHarness(Harness);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  });
  unmount();
}

/** 有界重连类用例：压平退避后冲刷远超上限的轮次。 */
async function flushReconnectRounds(
  Harness: () => React.ReactNode,
): Promise<void> {
  const { unmount } = await renderHarness(Harness);
  for (let round = 0; round < SESSION_STREAM_MAX_RECONNECT_ATTEMPTS + 10; round += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
  unmount();
}

describe("useSessionMessageStream 有界重连", () => {
  test("同步探测卸载不发订阅，存活挂载在微任务中立即订阅", async () => {
    installGatewayTestWindow(49_760);
    const { Harness } = streamHarness({
      port: 49_760, sessionId: "ses_effect_probe", turnId: "turn_effect_probe", workspaceId: WORKSPACE_KEY,
    });
    const signals: AbortSignal[] = [];
    spyOn(messageStreamApi, "streamSessionMessageEvents").mockImplementation(async (_port, _session, _turn, options) => {
      signals.push(options!.signal!);
      await new Promise<void>(resolve => options!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    });
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(<Harness />); });
    act(() => renderer.unmount());
    act(() => { renderer = create(<Harness />); });
    expect(signals).toHaveLength(0);
    try {
      await act(async () => { await Promise.resolve(); });
      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(false);
    } finally {
      act(() => renderer.unmount());
    }
    expect(signals[0]!.aborted).toBe(true);
  });

  test("显式重新同步撤销旧订阅，只为原 Thread 建立一次新订阅", async () => {
    installGatewayTestWindow(49_760);
    const sessionId = "ses_reload_status";
    const mirror = createAppStateMirror(minimalState());
    mirror.current().sessionsByWorkspace.set(WORKSPACE_KEY, [
      { session_id: sessionId, thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>,
    ]);
    const signals: AbortSignal[] = [];
    spyOn(messageStreamApi, "streamSessionMessageEvents").mockImplementation(async (_port, _session, _turn, options) => {
      signals.push(options!.signal!);
      await new Promise<void>(resolve => options!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    });
    function Harness({ reloadNonce }: { reloadNonce: number }) {
      useSessionMessageStream({ apiPort: 49_760, sessionId, threadId: "thr_00000000400070008000000000000002",
        turnId: "turn_reload", workspaceId: WORKSPACE_KEY, sessionCacheKey: sessionScopeKey(WORKSPACE_KEY, sessionId),
        setState: mirror.setState, reloadNonce });
      return null;
    }
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<Harness reloadNonce={0} />); await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(signals).toHaveLength(1);
    await act(async () => { renderer.update(<Harness reloadNonce={1} />); await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    await act(async () => { renderer.update(<Harness reloadNonce={1} />); await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(signals).toHaveLength(2);
    act(() => renderer.unmount());
    expect(signals[1]!.aborted).toBe(true);
  });

  test("child 列表切到同 Session ID 的另一 Gateway 时，新 render 不暴露旧 owner 列表", async () => {
    installGatewayTestWindow(49_761);
    const sessionId = "ses_same_children";
    const requests: WorkspaceOwner[] = [];
    let resolveSecond!: (response: Response) => void;
    installGatewayFetch(({ path, init }) => {
      if (path.endsWith("/child-threads/events")) {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"type":"event","event":"children_changed","id":null,"data":{"resource_ids":null}}\n'));
          },
        }));
      }
      if (!path.endsWith("/child-threads")) return undefined;
      const headers = new Headers(init?.headers);
      const owner = { gatewayId: headers.get("X-BoxTeam-Target-Gateway-Id")!, workspaceId: headers.get("X-BoxTeam-Workspace-Id")! };
      expect([OWNER, REMOTE_OWNER]).toContainEqual(owner);
      requests.push(owner);
      const result: ChildThreadList = { parent_session_id: sessionId, teams: [], total: 1,
        items: [{ thread_id: "thr_child_a", created_at: "2026-10-14T00:00:00Z", status: "idle" }] };
      return owner.gatewayId === OWNER.gatewayId ? Response.json({ data: result, request_id: "req_child_a" })
        : new Promise((resolve) => { resolveSecond = resolve; });
    });
    const renders: Array<{ owner: string; threads: string[] }> = [];
    function Harness({ owner }: { owner: string }): React.ReactNode {
      const snapshot = useChildThreadLoader({ apiPort: 49_761, workspaceId: owner, sessionId, enabled: true });
      renders.push({ owner, threads: snapshot.threads.map((thread) => thread.thread_id) });
      return null;
    }
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<Harness owner={WORKSPACE_KEY} />); await Promise.resolve(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(renders[renders.length - 1]).toEqual({ owner: WORKSPACE_KEY, threads: ["thr_child_a"] });
    await act(async () => { renderer.update(<Harness owner={REMOTE_WORKSPACE_KEY} />); await Promise.resolve(); });
    expect(renders.filter((render) => render.owner === REMOTE_WORKSPACE_KEY).every((render) => render.threads.length === 0)).toBe(true);
    expect(requests).toEqual([OWNER, REMOTE_OWNER]);
    resolveSecond(Response.json({ data: { parent_session_id: sessionId, items: [], teams: [], total: 0 }, request_id: "req_child_b" }));
    await act(async () => { await Promise.resolve(); renderer.unmount(); });
  });

  test("真实消息流入口在同 session/turn/stream ID 下分别保留两个 Gateway owner", async () => {
    installGatewayTestWindow(49_760);
    const sessionId = "ses_same_owner";
    const turnId = "turn_same_owner";
    const mirror = createAppStateMirror(minimalState());
    for (const workspaceId of ["gateway_a", "gateway_b"]) {
      mirror.current().sessionsByWorkspace.set(workspaceId, [{ session_id: sessionId, thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>]);
    }
    const targets: string[] = [];
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockImplementation(async (_port, _sessionId, _turnId, options) => {
        const workspaceId = options?.workspaceId;
        if (!workspaceId) throw new Error("消息流缺少冻结的 Gateway 目标");
        targets.push(workspaceId);
        options?.onConnected?.("strm_same_owner");
        options?.onEvent?.(streamEvent("same_owner", sessionId, turnId, 1, "stream.snapshot", {
          snapshot_seq: 1, stream_status: "completed", agent_loop_status: "completed", current_attempt: 1,
          blocks: [], tool_executions: [], tool_calls: [], model_calls: [], activities: [], resource_refs: [],
          resumable: false,
        }));
      });
    function Stream({ workspaceId }: { workspaceId: string }): React.ReactNode {
      useSessionMessageStream({ threadId: "thr_00000000400070008000000000000002", apiPort: 49_760, sessionId, turnId, workspaceId,
        sessionCacheKey: sessionScopeKey(workspaceId, sessionId), setState: mirror.setState });
      return null;
    }
    function Harness(): React.ReactNode {
      return <><Stream workspaceId="gateway_a" /><Stream workspaceId="gateway_b" /></>;
    }
    const { unmount } = await renderHarness(Harness);
    try {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(targets).toEqual(["gateway_a", "gateway_b"]);
      const streams = mirror.current().messageStreamsByTurnStream!;
      expect(streams.size).toBe(2);
      for (const workspaceId of targets) {
        const scope = sessionScopeKey(workspaceId, sessionId);
        expect(streams.get(`${scope}::thr_00000000400070008000000000000002::strm_same_owner`)).toMatchObject({
          sessionCacheKey: scope, sessionId, turnId, turnStreamId: "strm_same_owner", streamStatus: "completed",
        });
      }
    } finally {
      unmount();
      streamSpy.mockRestore();
    }
  });

  test("共享入口交付的永久 HTTP 错误只报告一次，不在 Hook 外层重开预算", async () => {
    installZeroDelayWindow();
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockRejectedValue(new HttpRequestError(404, "Not Found", "not found", "/stream", null));

    const { mirror, Harness } = streamHarness({
      port: 49_731,
      sessionId: "ses_bounded",
      turnId: "turn_bounded",
      workspaceId: "ws_bounded",
    });
    await flushReconnectRounds(Harness);

    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(streamOf(mirror)?.connectionStatus).toBe("disconnected");
    expect(streamOf(mirror)?.protocolError).toBe("not found");
    streamSpy.mockRestore();
  });

  test("共享入口恢复期间通过 onDisconnected 显示状态且不重建 Hook 订阅", async () => {
    installZeroDelayWindow();
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockImplementation(async (_port, _sessionId, _turnId, options) => {
        options?.onConnected?.(null);
        options?.onDisconnected?.(new TypeError("断开"));
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      });

    const { mirror, Harness } = streamHarness({
      port: 49_732,
      sessionId: "ses_bounded_active",
      turnId: "turn_bounded_active",
      workspaceId: "ws_bounded_active",
    });
    await flushReconnectRounds(Harness);

    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(streamOf(mirror)?.connectionStatus).toBe("disconnected");
    expect(streamOf(mirror)?.protocolError).toBe("断开");
    streamSpy.mockRestore();
  });

  test("410 游标失效且快照非终态时同走有界重连，不形成无上限紧循环", async () => {
    installZeroDelayWindow();
    // 上游持续对该 Turn 返回 410（保留窗口已裁掉游标），而快照端点仍可用且
    // 始终是非终态：恢复路径若不退避也不计数，就会退化成「流请求→快照→流请求」
    // 的紧循环，状态永远停在 connecting。这里必须与普通重连同一口径收敛。
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockRejectedValue(new MessageStreamCursorGoneError(7));
    const snapshotSpy = spyOn(messageStreamApi, "getSessionMessageStreamSnapshot")
      .mockResolvedValue(streamSnapshot({ thread_id: "thr_00000000400070008000000000000002",
        session_id: "ses_gone_loop",
        turn_id: "turn_gone_loop",
        turn_stream_id: "strm_gone_loop",
        snapshot_seq: 7,
      }) as never);

    const { mirror, Harness } = streamHarness({
      port: 49_733,
      sessionId: "ses_gone_loop",
      turnId: "turn_gone_loop",
      workspaceId: "ws_gone_loop",
    });
    await flushReconnectRounds(Harness);

    // 六次领域恢复各自读取权威快照；第七次 410 只负责收口，不再额外补读。
    expect(snapshotSpy).toHaveBeenCalledTimes(SESSION_STREAM_MAX_RECONNECT_ATTEMPTS);
    // 到达上限即停止，流请求次数保持有界，不得无界增长。
    expect(streamSpy).toHaveBeenCalledTimes(SESSION_STREAM_MAX_RECONNECT_ATTEMPTS + 1);
    expect(streamOf(mirror)?.connectionStatus).toBe("retry_exhausted");
    expect(streamOf(mirror)?.protocolError).toBe("消息流 event_seq 游标已失效: 7");
    streamSpy.mockRestore();
    snapshotSpy.mockRestore();
  });

  test("410 游标失效后快照给出终态时立即收口且不再重连", async () => {
    installZeroDelayWindow();
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockRejectedValue(new MessageStreamCursorGoneError(7));
    const snapshotSpy = spyOn(messageStreamApi, "getSessionMessageStreamSnapshot")
      .mockResolvedValue(streamSnapshot({ thread_id: "thr_00000000400070008000000000000002",
        session_id: "ses_gone_terminal",
        turn_id: "turn_gone_terminal",
        turn_stream_id: "strm_gone_terminal",
        snapshot_seq: 7,
        stream_status: "completed",
        agent_loop_status: "completed",
        resumable: false,
      }) as never);

    const { mirror, Harness } = streamHarness({
      port: 49_734,
      sessionId: "ses_gone_terminal",
      turnId: "turn_gone_terminal",
      workspaceId: "ws_gone_terminal",
    });
    await flushReconnectRounds(Harness);

    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
    expect(streamOf(mirror)?.streamStatus).toBe("completed");
    expect(streamOf(mirror)?.connectionStatus).toBe("terminal");
    streamSpy.mockRestore();
    snapshotSpy.mockRestore();
  });
});

describe("useSessionMessageStream 首次连接", () => {
  test("同 Session/Turn/stream 的 sibling 首帧前独立，切换后的旧终态不能收掉新队列", async () => {
    installZeroDelayWindow();
    const sessionId = "ses_thread_switch";
    const turnId = "turn_same";
    const scope = "workspace_thread::ses_thread_switch";
    const main = "thr_main";
    const child = "thr_child";
    const callbacks = new Map<string, (event: MessageStreamEvent) => void>();
    const requests: string[] = [];
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockImplementation(async (_port, _session, _turn, options) => {
        requests.push(options.threadId);
        callbacks.set(options.threadId, options.onEvent!);
        await new Promise<void>((resolve) => options.signal!.addEventListener("abort", () => resolve(), { once: true }));
      });
    const initial = minimalState();
    initial.sessionsByWorkspace.set("workspace_thread", [{ session_id: sessionId, thread_id: main } as NonNullable<AppState["currentSession"]>]);
    const mirror = createAppStateMirror(initial);
    function Harness({ threadId }: { threadId: string }): React.ReactNode {
      useSessionMessageStream({ apiPort: 49_883, sessionId, threadId, turnId,
        executionId: threadId === child ? "execution-child" : null,
        workspaceId: "workspace_thread", sessionCacheKey: scope, setState: mirror.setState });
      return null;
    }
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<Harness threadId={main} />); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(mirror.current().messageStreamsByTurnStream?.get(`${scope}::${main}::pending:${turnId}`)?.threadId).toBe(main);
      await act(async () => { renderer.update(<Harness threadId={child} />); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(requests).toEqual([main, child]);
      expect(mirror.current().messageStreamsByTurnStream?.size).toBe(2);
      mirror.setState((previous) => ({ ...previous,
        currentSession: { session_id: sessionId, thread_id: child } as NonNullable<AppState["currentSession"]>,
        currentSessionWorkspaceId: "workspace_thread", activeGatewayWorkspaceId: "workspace_thread", status: "child 正在运行",
        activeJobIdsBySession: new Map([[scope, "another-job"]]),
        pendingConversations: new Map([[scope, [{ conversationId: "same-message", displayMode: "live", sessionId,
          threadId: child, turnId, jobId: "child-job", executionId: "execution-child", userMessage: null, assistantMessages: [], events: [],
          status: "running", pending: true, source: "pending" }]]]),
      }));
      const before = mirror.current();
      await act(async () => { callbacks.get(main)!({ ...streamEvent("same", sessionId, turnId, 1, "stream.failed", {
        code: "old-failure", message: "main 的迟到失败", resumable: false,
      }), thread_id: main }); });
      expect(mirror.current()).toBe(before);
      expect(mirror.current().activeJobIdsBySession.get(scope)).toBe("another-job");
      expect(mirror.current().pendingConversations.get(scope)?.[0]?.pending).toBe(true);
      await act(async () => { callbacks.get(child)!({ ...streamEvent("same", sessionId, turnId, 1, "stream.completed", {}), thread_id: child }); });
      expect(mirror.current().activeJobIdsBySession.get(scope)).toBe("another-job");
      expect(mirror.current().pendingConversations.get(scope)?.[0]).toMatchObject({ jobId: "child-job", pending: false, status: "done" });
      expect(mirror.current().messageStreamsByTurnStream?.get(`${scope}::${child}::strm_same`)?.streamStatus).toBe("completed");
    } finally {
      if (renderer) act(() => renderer.unmount());
      streamSpy.mockRestore();
    }
  });

  for (const fails of [false, true]) {
    test(`同 Session ID 切 Gateway 后，旧请求日志${fails ? "失败" : "成功"}不覆盖新 owner`, async () => {
      const sessionId = "ses_same_logs";
      const mirror = createAppStateMirror({ ...minimalState(), currentSession: { session_id: sessionId, thread_id: "thr_00000000400070008000000000000002" } as AppState["currentSession"],
        currentSessionWorkspaceId: "gateway_logs_a", activeGatewayWorkspaceId: "gateway_logs_a", contentView: "requests" });
      const gate = createDeferredResult<Awaited<ReturnType<typeof api.getLLMRequestLogs>>>();
      const logSpy = spyOn(api, "getLLMRequestLogs").mockImplementation(async () => {
        const logs = await gate.promise;
        if (fails) throw new Error("旧 Gateway 日志失败");
        return logs;
      });
      let refresh!: ReturnType<typeof useRequestLogLoader>["refreshLLMRequestLogs"];
      function Logs({ workspaceId }: { workspaceId: string }): React.ReactNode {
        refresh = useRequestLogLoader({ apiPort: 49_763, workspaceId, setState: mirror.setState }).refreshLLMRequestLogs;
        return null;
      }
      let renderer!: ReactTestRenderer;
      await act(async () => { renderer = create(<Logs workspaceId="gateway_logs_a" />); });
      try {
        const oldRead = refresh(sessionId);
        mirror.setState((previous) => ({ ...previous, currentSessionWorkspaceId: "gateway_logs_b", activeGatewayWorkspaceId: "gateway_logs_b",
          status: "新 Gateway 日志状态", llmRequestLogsLoading: false, llmRequestLogsError: null }));
        const newOwner = mirror.current();
        await act(async () => { renderer.update(<Logs workspaceId="gateway_logs_b" />); });
        gate.release([]);
        await oldRead;
        expect(logSpy).toHaveBeenCalledWith(49_763, sessionId, "gateway_logs_a", expect.any(AbortSignal));
        expect(logSpy.mock.calls[0]?.[3]?.aborted).toBe(true);
        expect(mirror.current()).toBe(newOwner);
      } finally {
        act(() => renderer.unmount()); logSpy.mockRestore();
      }
    });
  }

  test("权威列表删除 owner 后，在途消息流 callback 不能重建被清除的缓存", async () => {
    installGatewayTestWindow(49_762);
    const sessionId = "ses_deleted_stream";
    const workspaceId = "gateway_deleted_stream";
    const scope = sessionScopeKey(workspaceId, sessionId);
    let onEvent!: (event: MessageStreamEvent) => void;
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents").mockImplementation(async (_port, _session, _turn, options) => {
      onEvent = options!.onEvent!;
      await new Promise<void>((resolve) => options!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    });
    const { mirror, Harness } = streamHarness({ port: 49_762, sessionId, turnId: "turn_deleted", workspaceId });
    const { unmount } = await renderHarness(Harness);
    try {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(onEvent).toBeDefined();
      expect(mirror.current().messageStreamsByTurnStream?.size).toBe(1);
      mirror.setState((previous) => applySessionListConvergence(previous, workspaceId, []));
      await act(async () => {
        onEvent(streamEvent("deleted", sessionId, "turn_deleted", 1, "stream.opened", { status: "open" }));
      });
      expect(mirror.current().messageStreamsByTurnStream?.has(`${scope}::thr_00000000400070008000000000000002::strm_deleted`)).toBe(false);
      expect(mirror.current().messageStreamsByTurnStream?.size).toBe(0);
    } finally {
      unmount(); streamSpy.mockRestore();
    }
  });

  test("首个 503 由共享入口有限退避重试，随后 200 继续消费终态", async () => {
    const port = 49_410;
    installGatewayTestWindow(port);
    let streamRequests = 0;
    installGatewayFetch(({ init }) => {
      expectOwnerHeaders(init);
      streamRequests += 1;
      if (streamRequests === 1) {
        return new Response("not ready", { status: 503, statusText: "Service Unavailable" });
      }
      return terminalStreamResponse("stream_retry", "ses_stream_retry", "turn_stream_retry");
    }, { token: "stream-retry-token" });

    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_stream_retry",
      turnId: "turn_stream_retry",
      workspaceId: WORKSPACE_KEY,
    });
    await runFor(Harness, 1_600);

    expect(streamRequests).toBe(2);
    expect(streamOf(mirror)?.streamStatus).toBe("completed");
    expect(streamOf(mirror)?.connectionStatus).toBe("terminal");
    expect(streamOf(mirror)?.protocolError).toBeNull();
  });

  test("组件更新不会重新建立已连接的消息流", async () => {
    const port = 49_411;
    installGatewayTestWindow(port);
    let streamRequests = 0;
    let releaseStream: ((response: Response) => void) | undefined;
    installGatewayFetch(({ init }) => {
      expectOwnerHeaders(init);
      streamRequests += 1;
      return new Promise<Response>((resolve) => {
        releaseStream = resolve;
      });
    }, { token: "stable-stream-token" });

    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_stream_stable",
      turnId: "turn_stream_stable",
      workspaceId: WORKSPACE_KEY,
    });
    const { renderer, unmount } = await renderHarness(Harness);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    expect(streamRequests).toBe(1);

    await act(async () => {
      renderer.update(<Harness />);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(streamRequests).toBe(1);

    await act(async () => {
      releaseStream?.(terminalStreamResponse("stream_stable", "ses_stream_stable", "turn_stream_stable"));
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(streamOf(mirror)?.streamStatus).toBe("completed");
    unmount();
  });

  test("收到终态事件后不等待 事件流关闭就清理前端运行态", async () => {
    const port = 49_412;
    installGatewayTestWindow(port);
    installGatewayFetch(
      ({ init }) => {
        expectOwnerHeaders(init);
        return openAfterTerminalStreamResponse();
      },
      { token: "stream-terminal-token" },
    );

    const initialState = minimalState();
    initialState.activeJobIdsBySession.set(sessionScopeKey(WORKSPACE_KEY, "ses_stream_open"), "job_stream_open");
    initialState.pendingConversations.set(sessionScopeKey(WORKSPACE_KEY, "ses_stream_open"), [{
      conversationId: "msg_stream_open", threadId: "thr_00000000400070008000000000000002", displayMode: "live", sessionId: "ses_stream_open",
      userMessage: null, events: [], status: "running", jobId: "job_stream_open",
      turnId: "turn_stream_open", pending: true, source: "pending",
    }]);
    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_stream_open",
      turnId: "turn_stream_open",
      workspaceId: WORKSPACE_KEY,
      initialState,
    });
    await runFor(Harness, 200);

    expect(mirror.current().activeJobIdsBySession.has(sessionScopeKey(WORKSPACE_KEY, "ses_stream_open"))).toBe(false);
    expect(streamOf(mirror)?.streamStatus).toBe("completed");
  });

  test("旧工作区迟到终态仍清理旧队列，但不覆盖新 owner 状态", async () => {
    const port = 49_414;
    installZeroDelayWindow();
    const sessionId = "ses_same_id";
    const turnId = "turn_old_owner";
    const oldWorkspaceId = "ws_old_owner";
    const newWorkspaceId = "ws_new_owner";
    const oldScope = sessionScopeKey(oldWorkspaceId, sessionId);
    let onEvent: ((event: MessageStreamEvent) => void) | undefined;
    const streamSpy = spyOn(messageStreamApi, "streamSessionMessageEvents")
      .mockImplementation(async (_port, _sessionId, _turnId, options) => {
        onEvent = options?.onEvent;
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      });

    const initialState = minimalState();
    initialState.currentSession = { session_id: sessionId, thread_id: "thr_00000000400070008000000000000002" } as AppState["currentSession"];
    initialState.currentSessionWorkspaceId = oldWorkspaceId;
    initialState.activeGatewayWorkspaceId = oldWorkspaceId;
    initialState.status = "旧 owner 状态";
    initialState.sessionsByWorkspace.set(oldWorkspaceId, [{ session_id: sessionId, thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>]);
    initialState.activeJobIdsBySession.set(oldScope, "job_old_owner");
    initialState.pendingConversations.set(oldScope, [{
      conversationId: "msg_old_owner", threadId: "thr_00000000400070008000000000000002",
      displayMode: "live",
      sessionId,
      userMessage: null,
      assistantMessages: [],
      events: [],
      status: "running",
      jobId: "job_old_owner",
      turnId,
      pending: true,
      activeJobOverlay: true,
      source: "pending",
    }] as never);

    let latestState = initialState;
    let updateAppState: React.Dispatch<React.SetStateAction<AppState>> | undefined;
    function Harness(): React.ReactNode {
      const [state, setState] = React.useState(initialState);
      latestState = state;
      updateAppState = setState;
      useSessionMessageStream({ threadId: "thr_00000000400070008000000000000002",
        apiPort: port,
        sessionId,
        turnId,
        workspaceId: oldWorkspaceId,
        sessionCacheKey: oldScope,
        setState,
      });
      return null;
    }

    let renderer: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(onEvent).toBeDefined();

    act(() => {
      updateAppState?.((previous) => ({
        ...previous,
        currentSessionWorkspaceId: newWorkspaceId,
        activeGatewayWorkspaceId: newWorkspaceId,
        status: "新 owner 状态",
      }));
    });
    await act(async () => {
      onEvent?.(streamEvent("old_owner", sessionId, turnId, 1, "stream.opened", { status: "open" }));
      onEvent?.(streamEvent("old_owner", sessionId, turnId, 2, "stream.interrupted", {
        interrupt_request_id: "intr_old_owner",
        status: "interrupted",
      }));
      await Promise.resolve();
    });

    expect(latestState.status).toBe("新 owner 状态");
    expect(latestState.activeJobIdsBySession.has(oldScope)).toBe(false);
    expect(latestState.pendingConversations.get(oldScope)?.[0]?.turnStatus).toBe("cancelled");
    act(() => renderer!.unmount());
    streamSpy.mockRestore();
  });

  test("真实 React 异步状态更新不会丢失增量事件游标和正文", async () => {
    const port = 49_413;
    installGatewayTestWindow(port);
    const messageStreamUrls: string[] = [];
    let streamRequests = 0;
    installGatewayFetch(({ url, init }) => {
      expectOwnerHeaders(init);
      messageStreamUrls.push(url);
      streamRequests += 1;
      return streamRequests === 1
        ? partialStreamResponse()
        : eventResponse([
            streamEvent("stream_async", "ses_stream_async", "turn_stream_async", 5, "stream.completed", {}),
          ]);
    }, { token: "stream-async-token" });

    // 本用例必须走真实 React 状态更新，才能复现异步 setState 下的游标丢失，
    // 因此保留独立的 useState Harness，不复用闭包镜像夹具。
    const initialState = minimalState();
    initialState.sessionsByWorkspace.set(WORKSPACE_KEY, [
      { session_id: "ses_stream_async", thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>,
    ]);
    let latestState = initialState;
    function Harness(): React.ReactNode {
      const [state, setState] = React.useState(initialState);
      latestState = state;
      useSessionMessageStream({ threadId: "thr_00000000400070008000000000000002",
        apiPort: port,
        sessionId: "ses_stream_async",
        turnId: "turn_stream_async",
        workspaceId: WORKSPACE_KEY,
        sessionCacheKey: sessionScopeKey(WORKSPACE_KEY, "ses_stream_async"),
        setState,
      });
      return null;
    }

    let renderer: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    });

    expect(messageStreamUrls).toHaveLength(2);
    const reconnectUrl = new URL(messageStreamUrls[1]!, "http://localhost");
    expect(reconnectUrl.searchParams.get("after_seq")).toBe("4");
    const stream = [...(latestState.messageStreamsByTurnStream ?? new Map()).values()][0];
    expect(stream?.blocks[0]?.text).toBe("实时增量");
    expect(stream?.streamStatus).toBe("completed");
    act(() => renderer!.unmount());
  });
});

describe("useSessionMessageStream 终态 failure 归一", () => {
  // 真实线格式：proto3 string 无 presence，空 message 会在编码时整个键被省略，
  // 因此「缺失 message」与「显式空串」都必须按同一语义处理。
  const cases: Array<{ label: string; snapshotFailure: string; eventPayload: Record<string, unknown>; expectStatus: string }> = [
    {
      label: "空串 message",
      snapshotFailure: JSON.stringify({ code: "execution_error", message: "" }),
      eventPayload: { code: "execution_error", message: "" },
      expectStatus: "任务失败前",
    },
    {
      label: "缺失 message",
      snapshotFailure: JSON.stringify({ code: "execution_error", after_interrupt_requested: false, resumable: false }),
      eventPayload: { code: "execution_error", resumable: false },
      expectStatus: "任务失败前",
    },
    {
      // 非字符串 message：前端校验只要求 payload 是对象，不会拦下非法 failure；
      // 唯一归一实现必须判定为无效 failure，不得伪造 "任务失败: 42" 这类假文案。
      label: "非字符串 message",
      snapshotFailure: JSON.stringify({ code: "execution_error", message: 42 }),
      eventPayload: { code: "execution_error", message: 42 },
      expectStatus: "任务失败前",
    },
    {
      label: "合法 message",
      snapshotFailure: JSON.stringify({ code: "execution_error", message: "真实失败原因" }),
      eventPayload: { code: "execution_error", message: "真实失败原因" },
      expectStatus: "任务失败: 真实失败原因",
    },
  ];

  async function runFailureCase(
    port: number,
    response: Response,
  ): Promise<{ status: string; failure: unknown }> {
    installGatewayTestWindow(port);
    installGatewayFetch(({ init }) => {
      expectOwnerHeaders(init);
      return response;
    }, { token: "failure-norm-token" });
    const initialState = minimalState();
    initialState.status = "任务失败前";
    initialState.currentSession = { session_id: "ses_failure_norm", thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>;
    initialState.currentSessionWorkspaceId = WORKSPACE_KEY;
    initialState.activeGatewayWorkspaceId = WORKSPACE_KEY;
    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_failure_norm",
      turnId: "turn_failure_norm",
      workspaceId: WORKSPACE_KEY,
      initialState,
    });
    await runFor(Harness, 250);
    return { status: mirror.current().status, failure: streamOf(mirror)?.failure };
  }

  let port = 49_510;
  for (const testCase of cases) {
    test(`${testCase.label}：stream.failed 与 stream.snapshot 归一一致`, async () => {
      port += 1;
      const eventResult = await runFailureCase(port, failedStreamResponse(testCase.eventPayload));
      port += 1;
      const snapshotResult = await runFailureCase(port, snapshotStreamResponse(testCase.snapshotFailure));

      expect(snapshotResult.status).toBe(eventResult.status);
      expect(snapshotResult.status).toBe(testCase.expectStatus);
      expect(snapshotResult.failure).toEqual(eventResult.failure);
    });
  }
});

describe("useSessionMessageStream 连接与终态语义", () => {
  test("协议非法事件必须写出可见诊断，不能只标记断开后无限静默重连", async () => {
    const port = 49_719;
    installGatewayTestWindow(port);
    installGatewayFetch(
      ({ init }): Response => {
        expectOwnerHeaders(init);
        return new Response(
          // 信封缺失 event_id / turn_stream_id：非法事件，重复取同一字节永远失败。
          JSON.stringify({ type: "event", event: "block.delta", id: "1", data:
            { session_id: "ses_protocol", turn_id: "turn_protocol", event_seq: 1, type: "block.delta", payload: {} } }) + "\n",
          { status: 200, headers: { "content-type": "application/x-ndjson", "X-Message-Stream-ID": "strm_test" } },
        );
      },
      { token: "ms-protocol-token" },
    );

    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_protocol",
      turnId: "turn_protocol",
      workspaceId: WORKSPACE_KEY,
    });
    await runFor(Harness, 250);

    // 非法协议事件不会自愈；必须把真实原因写进诊断字段供用户与开发者定位。
    expect(streamOf(mirror)?.protocolError).toBe("消息流事件缺少合法的信封字段");
  });

  test("游标失效且快照也读不到时写可见诊断，不停留在静默重连", async () => {
    const port = 49_720;
    installGatewayTestWindow(port);
    let snapshotRequests = 0;
    installGatewayFetch(({ path, init }) => {
      expectOwnerHeaders(init);
      if (path.includes("/message-stream/snapshot")) {
        snapshotRequests += 1;
        return new Response(JSON.stringify({ detail: "快照服务不可用" }), {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "content-type": "application/json" },
        });
      }
      if (path.includes("/message-stream")) {
        return new Response(JSON.stringify({ detail: "游标失效" }), {
          status: 410,
          statusText: "Gone",
          headers: { "content-type": "application/json" },
        });
      }
      return undefined;
    }, { token: "ms-guard-snapshot-token" });

    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_gap",
      turnId: "turn_gap",
      workspaceId: WORKSPACE_KEY,
    });
    await runFor(Harness, 400);

    // 连接已放弃时必须把快照读取失败的原因写进诊断字段，让界面能区分
    // 「协议/恢复失败」与「单纯断线重连」，不能只标 disconnected 后静默重试。
    expect(snapshotRequests).toBeGreaterThan(0);
    expect(streamOf(mirror)?.connectionStatus).toBe("disconnected");
    expect(streamOf(mirror)?.protocolError).toBe("快照服务不可用");
  });

  test("interrupted 终态归类为已取消而不是任务失败", async () => {
    const port = 49_721;
    installGatewayTestWindow(port);
    installGatewayFetch(({ init }) => {
      expectOwnerHeaders(init);
      return eventResponse([
        streamEvent("cancel", "ses_cancel", "turn_cancel", 1, "stream.interrupted", { interrupt_request_id: "ir_1", status: "interrupted" }),
      ]);
    }, { token: "ms-guard-cancel-token" });

    const initialState = minimalState();
    initialState.status = "任务失败前";
    initialState.currentSession = { session_id: "ses_cancel", thread_id: "thr_00000000400070008000000000000002" } as NonNullable<AppState["currentSession"]>;
    initialState.currentSessionWorkspaceId = WORKSPACE_KEY;
    initialState.activeGatewayWorkspaceId = WORKSPACE_KEY;
    initialState.activeJobIdsBySession.set(sessionScopeKey(WORKSPACE_KEY, "ses_cancel"), "job_cancel");
    initialState.pendingConversations.set(sessionScopeKey(WORKSPACE_KEY, "ses_cancel"), [
      {
        conversationId: "msg_cancel", threadId: "thr_00000000400070008000000000000002",
        displayMode: "live",
        sessionId: "ses_cancel",
        userMessage: null,
        assistantMessages: [],
        events: [],
        status: "running",
        jobId: "job_cancel",
        turnId: "turn_cancel",
        pending: true,
        activeJobOverlay: true,
        source: "pending",
      },
    ] as never);
    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_cancel",
      turnId: "turn_cancel",
      workspaceId: WORKSPACE_KEY,
      initialState,
    });
    await runFor(Harness, 250);

    // 用户主动取消产生的 interrupted 必须归入 cancelled，不能报成任务失败。
    expect(mirror.current().status).toBe("任务已取消");
    const pending = mirror.current().pendingConversations.get(sessionScopeKey(WORKSPACE_KEY, "ses_cancel")) ?? [];
    expect(pending[0]?.turnStatus).toBe("cancelled");
  });

  test("半死连接在默认空闲阈值后写出可见断开诊断，而不是无限挂起", async () => {
    const port = 49_723;
    jest.useFakeTimers();
    installGatewayTestWindow(port);
    installGatewayFetch(({ path, init }) => {
      expectOwnerHeaders(init);
      if (path.includes("/message-stream")) {
        // 建立连接后一个字节都不再发送：进程被 SIGSTOP / TCP 半开 / 网络黑洞。
        return new Response(
          new ReadableStream<Uint8Array>({ start() {} }),
          { status: 200, headers: { "content-type": "application/x-ndjson", "X-Message-Stream-ID": "strm_test" } },
        );
      }
      return undefined;
    }, { token: "ms-idle-token" });

    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_idle_visible",
      turnId: "turn_idle_visible",
      workspaceId: WORKSPACE_KEY,
    });
    const { unmount } = await renderHarness(Harness);
    // 逐轮推进计时器直到连接建立：凭据 + 流两条请求都要落地，且全程无业务字节。
    for (let round = 0; round < 20 && streamOf(mirror)?.connectionStatus !== "connected"; round += 1) {
      await act(async () => {
        jest.advanceTimersByTime(200);
        for (let micro = 0; micro < 50; micro += 1) await Promise.resolve();
      });
    }
    expect(streamOf(mirror)?.connectionStatus).toBe("connected");

    await act(async () => {
      // 越过全仓唯一的 实时空闲阈值：无字节连接必须响亮失败并留下可见诊断。
      jest.advanceTimersByTime(REALTIME_IDLE_TIMEOUT_MS);
      for (let round = 0; round < 60; round += 1) await Promise.resolve();
    });

    expect(streamOf(mirror)?.connectionStatus).toBe("disconnected");
    expect(streamOf(mirror)?.protocolError).toContain("未收到任何数据");
    unmount();
  });

  test("组件卸载会 abort 在途消息流连接", async () => {
    const port = 49_722;
    installGatewayTestWindow(port);
    let streamSignal: AbortSignal | null = null;
    const hanging = createDeferredResult<Response>();
    installGatewayFetch(({ path, init }) => {
      expectOwnerHeaders(init);
      if (path.includes("/message-stream/snapshot")) {
        return new Response(JSON.stringify({ detail: "无快照" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (path.includes("/message-stream")) {
        streamSignal = init?.signal ?? null;
        return hanging.promise;
      }
      return undefined;
    }, { token: "ms-guard-abort-token" });

    const { Harness } = streamHarness({
      port,
      sessionId: "ses_abort",
      turnId: "turn_abort",
      workspaceId: WORKSPACE_KEY,
    });
    const { unmount } = await renderHarness(Harness);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    // 连接已建立且仍在途，卸载必须主动取消它，否则长连接会泄漏。
    expect(streamSignal).not.toBeNull();
    const signal = streamSignal as unknown as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  test("gap 态主动读取一次权威快照补齐，同一缺口不重试也不轮询", async () => {
    const port = 49_724;
    installGatewayTestWindow(port);
    // 连接保持打开：1、2 连续，随后直接跳到 5，制造一个本连接内的事件序号缺口。
    // 这条路径没有任何错误分支可命中（连接没断），旧实现只能被动等 service 补发
    // stream.snapshot，页面会永久停在缺口态。
    installGatewayFetch(({ path, init }) => {
      expectOwnerHeaders(init);
      if (!path.includes("/message-stream")) return undefined;
      const encoder = new TextEncoder();
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode([
            eventBlock(streamEvent("gap_rescue", "ses_gap_rescue", "turn_gap_rescue", 1, "stream.opened", { status: "open" })),
            eventBlock(streamEvent("gap_rescue", "ses_gap_rescue", "turn_gap_rescue", 2, "model.started", { model_call_id: "call_gap", attempt: 1 })),
            eventBlock(streamEvent("gap_rescue", "ses_gap_rescue", "turn_gap_rescue", 5, "block.delta", { block_id: "block_gap", operation: "append", text: "缺口后" })),
          ].join("")));
          // 该乱序帧在兜底快照（seq 5）落地、兜底锁存之后才到达：同一缺口内的
          // 第二次乱序不得再次触发兜底请求。
          globalThis.setTimeout(() => {
            controller.enqueue(encoder.encode(
              eventBlock(streamEvent("gap_rescue", "ses_gap_rescue", "turn_gap_rescue", 8, "block.delta", { block_id: "block_gap", operation: "append", text: "仍在缺口" })),
            ));
          }, 150);
          // 之后保持连接不关闭。
        },
      }), { status: 200, headers: { "content-type": "application/x-ndjson", "X-Message-Stream-ID": "strm_gap_rescue" } });
    }, { token: "ms-gap-rescue-token" });

    let snapshotRequests = 0;
    const snapshotSpy = spyOn(messageStreamApi, "getSessionMessageStreamSnapshot")
      .mockImplementation(async () => {
        snapshotRequests += 1;
        return streamSnapshot({ thread_id: "thr_00000000400070008000000000000002",
          session_id: "ses_gap_rescue",
          turn_id: "turn_gap_rescue",
          turn_stream_id: "strm_gap_rescue",
          snapshot_seq: 5,
        }) as never;
      });

    const { mirror, Harness } = streamHarness({
      port,
      sessionId: "ses_gap_rescue",
      turnId: "turn_gap_rescue",
      workspaceId: WORKSPACE_KEY,
    });
    const { unmount } = await renderHarness(Harness);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    const stream = streamOf(mirror);
    // 缺口必须被主动补齐，而不是无限停在缺口态。这份快照只到 seq 5，未覆盖后续
    // 的乱序事件，因此缺口在兜底之后仍然存在——正是「服务端不补发」的真实场景。
    expect(snapshotRequests).toBe(1);
    expect(stream?.pendingEvents.map((item: { event_seq: number }) => item.event_seq))
      .toEqual([8]);
    expect(stream?.lastEventSeq).toBe(5);
    expect(stream?.connectionStatus).toBe("gap");

    // 再冲刷若干轮：缺口始终未被恢复，同一缺口内不得再次请求快照，证明兜底是
    // 一次性的、绝不重试或轮询。
    for (let round = 0; round < 5; round += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
    }
    expect(snapshotRequests).toBe(1);

    snapshotSpy.mockRestore();
    unmount();
  });
});
