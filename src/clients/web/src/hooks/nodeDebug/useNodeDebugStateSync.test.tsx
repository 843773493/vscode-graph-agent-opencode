import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import * as api from "../../api";
import * as debugApi from "../../api/nodeDebug";
import type {
  NodeDebugCapabilities,
  NodeDebugState,
} from "../../types/backend";
import { NodeDebugMutationGate } from "./nodeDebugMutationGate";
import {
  useNodeDebugStateSync,
  type NodeDebugStateSync,
} from "./useNodeDebugStateSync";
import { installNodeDebugBrowserGlobals } from "./nodeDebugTestFixtures";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (cause: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function state(threadId: string, status: NodeDebugState["status"] = "idle"): NodeDebugState {
  return {
    session_id: "session-state-sync",
    status,
    configurations: [],
    args: [],
    call_stack: [],
    breakpoints: [],
    output: [],
    evaluations: [],
    actions: [],
    source_changed_paths: [],
    thread_id: threadId,
  };
}

const capabilities: NodeDebugCapabilities = {
  enabled: true,
  default_adapter: "debugpy",
  supported_adapters: [],
  launch_profiles: [],
};

let renderer: ReactTestRenderer | undefined;
let restoreApi = () => {};
let restoreNodeDebugGlobals = () => {};

const observations: { signal: AbortSignal; emit: (state: NodeDebugState) => void }[] = [];
function installApiSpies(pending: Deferred<NodeDebugState>[]): void {
  observations.length = 0;
  const observeSpy = spyOn(debugApi, "observeNodeDebugState").mockImplementation(
    async (_port, _workspace, _session, _thread, signal, emit) => {
      observations.push({ signal, emit });
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  );
  const stateSpy = spyOn(api, "getNodeDebugState").mockImplementation(
    async () => {
      const next = deferred<NodeDebugState>();
      pending.push(next);
      return next.promise;
    },
  );
  const capabilitiesSpy = spyOn(api, "getNodeDebugCapabilities").mockResolvedValue(capabilities);
  restoreApi = () => {
    observeSpy.mockRestore();
    stateSpy.mockRestore();
    capabilitiesSpy.mockRestore();
  };
}

interface ProbeProps {
  apiPort: number;
  workspaceId: string | null;
  sessionId: string | null;
  threadId: string;
  ownerKey: string;
  enabled: boolean;
  mutationGate: NodeDebugMutationGate;
}

let latest: NodeDebugStateSync;

function Probe(props: ProbeProps): React.ReactNode {
  latest = useNodeDebugStateSync(props);
  return null;
}

function props(
  mutationGate: NodeDebugMutationGate,
  overrides: Partial<ProbeProps> = {},
): ProbeProps {
  return {
    apiPort: 49_411,
    workspaceId: "workspace-state-sync",
    sessionId: "session-state-sync",
    threadId: "thread-a",
    ownerKey: "owner-a",
    enabled: false,
    mutationGate,
    ...overrides,
  };
}

beforeEach(() => {
  restoreNodeDebugGlobals = installNodeDebugBrowserGlobals();
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  restoreApi();
  restoreNodeDebugGlobals();
  restoreNodeDebugGlobals = () => {};
});

describe("useNodeDebugStateSync", () => {
  test("初始化仅订阅，并发显式 refresh 共享同一个状态请求", async () => {
    const pending: Deferred<NodeDebugState>[] = [];
    installApiSpies(pending);
    const gate = new NodeDebugMutationGate("owner-a");

    await act(async () => {
      renderer = create(<Probe {...props(gate)} />);
      await Promise.resolve();
    });
    await act(async () => {
      renderer!.update(<Probe {...props(gate, { enabled: true })} />);
      await Promise.resolve();
    });
    expect(pending).toHaveLength(0);
    expect(observations).toHaveLength(1);

    let firstRefresh!: Promise<void>;
    let secondRefresh!: Promise<void>;
    await act(async () => {
      firstRefresh = latest.refresh();
      secondRefresh = latest.refresh();
      await Promise.resolve();
    });
    expect(pending).toHaveLength(1);

    pending[0].resolve(state("thread-a"));
    await act(async () => {
      await Promise.all([firstRefresh, secondRefresh]);
    });
    expect(latest.state?.thread_id).toBe("thread-a");
  });

  test("owner 切换释放旧订阅，旧事件不能覆盖新 owner", async () => {
    const pending: Deferred<NodeDebugState>[] = [];
    installApiSpies(pending);
    const gate = new NodeDebugMutationGate("owner-a");
    await act(async () => { renderer = create(<Probe {...props(gate, { enabled: true })} />); });
    expect(observations).toHaveLength(1);
    await act(async () => {
      renderer!.update(<Probe {...props(gate, { enabled: true, ownerKey: "owner-b", threadId: "thread-b" })} />);
    });
    expect(observations[0].signal.aborted).toBe(true);
    expect(observations).toHaveLength(2);
    await act(async () => { observations[1].emit(state("thread-b", "running")); });
    await act(async () => { observations[0].emit(state("thread-a", "failed")); });
    expect(latest.state?.thread_id).toBe("thread-b");
    expect(latest.state?.status).toBe("running");
    expect(pending).toHaveLength(0);
  });

  for (const mode of ["refresh", "recovery"] as const) {
    test(`${mode} 的迟到 HTTP 结果不能覆盖较新的实时快照`, async () => {
      const pending: Deferred<NodeDebugState>[] = [];
      installApiSpies(pending);
      const gate = new NodeDebugMutationGate("owner-a");
      await act(async () => { renderer = create(<Probe {...props(gate, { enabled: true })} />); });
      let reading!: Promise<void>;
      const mutation = mode === "recovery" ? gate.beginMutation("owner-a", "action") : null;
      await act(async () => {
        reading = mutation ? latest.refreshAfterMutationFailure("动作失败", mutation) : latest.refresh();
      });
      expect(pending).toHaveLength(1);
      const current = state("thread-a", "paused");
      await act(async () => { observations[0].emit(current); });
      let nextReading: Promise<void> | undefined;
      if (mode === "refresh") {
        await act(async () => { nextReading = latest.refresh(); });
        expect(pending).toHaveLength(2);
      }
      await act(async () => {
        pending[0].resolve(state("thread-a", "running"));
        await reading;
      });
      expect(latest.state).toEqual(current);
      if (nextReading) {
        const latestState = state("thread-a", "exited");
        await act(async () => { pending[1].resolve(latestState); await nextReading; });
        expect(latest.state).toEqual(latestState);
      }
      if (mutation) gate.releaseMutation(mutation);
    });
  }

  test("mutation 失败后强制读取后端权威状态", async () => {
    const pending: Deferred<NodeDebugState>[] = [];
    installApiSpies(pending);
    const gate = new NodeDebugMutationGate("owner-a");
    const mutation = gate.beginMutation("owner-a", "action");
    if (!mutation) throw new Error("测试需要一个可验证的 mutation");

    await act(async () => {
      renderer = create(<Probe {...props(gate)} />);
      await Promise.resolve();
    });

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = latest.refreshAfterMutationFailure("动作失败", mutation);
      await Promise.resolve();
    });
    expect(pending).toHaveLength(1);

    const authoritative = state("thread-a", "paused");
    pending[0].resolve(authoritative);
    await act(async () => {
      await refreshPromise;
    });
    expect(latest.state).toEqual(authoritative);
  });
});
