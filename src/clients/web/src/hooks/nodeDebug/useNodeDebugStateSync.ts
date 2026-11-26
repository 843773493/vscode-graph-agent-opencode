import { observeNodeDebugState } from "../../api/nodeDebug";
import { t } from "../../../../shared/core/i18n/index.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { errorMessage } from "../../utils/errorMessage";

import {
  getNodeDebugCapabilities,
  getNodeDebugState,
} from "../../api";
import type {
  NodeDebugCapabilities,
  NodeDebugState,
} from "../../types/backend";
import {
  NodeDebugMutationGate,
  type NodeDebugMutation,
} from "./nodeDebugMutationGate";
import { trackInFlightRequest } from "../runtime/inFlightRequests";

interface UseNodeDebugStateSyncOptions {
  apiPort: number;
  workspaceId: string | null;
  sessionId: string | null;
  threadId: string;
  ownerKey: string;
  enabled: boolean;
  mutationGate: NodeDebugMutationGate;
}

export interface NodeDebugStateSync {
  state: NodeDebugState | null;
  capabilities: NodeDebugCapabilities | null;
  error: string | null;
  loading: boolean;
  actionBusy: boolean;
  setState: Dispatch<SetStateAction<NodeDebugState | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  refresh: (force?: boolean) => Promise<void>;
  refreshAfterMutationFailure: (
    message: string,
    mutation: NodeDebugMutation,
  ) => Promise<void>;
  syncMutationFlags: () => void;
}

export function useNodeDebugStateSync({
  apiPort,
  workspaceId,
  sessionId,
  threadId,
  ownerKey,
  enabled,
  mutationGate,
}: UseNodeDebugStateSyncOptions): NodeDebugStateSync {
  const [state, setState] = useState<NodeDebugState | null>(null);
  const [capabilities, setCapabilities] = useState<NodeDebugCapabilities | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const observationGenerationRef = useRef(0);
  const stateRevisionRef = useRef(0);
  const stateRequestsRef = useRef<Map<string, Promise<NodeDebugState>>>(new Map());
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const syncMutationFlags = useCallback(() => {
    const busyFlags = mutationGate.busyFlags(enabledRef.current);
    setActionBusy(busyFlags.actionBusy);
    setLoading(busyFlags.loading);
  }, [mutationGate]);

  useLayoutEffect(() => {
    if (mutationGate.switchOwner(ownerKey)) {
      setState(null);
      setCapabilities(null);
      setError(null);
    }
    syncMutationFlags();
  }, [enabled, ownerKey, mutationGate, syncMutationFlags]);

  const loadState = useCallback((force = false): Promise<NodeDebugState> => {
    if (!sessionId) {
      return Promise.reject(new Error(t("debug.sync.noSession")));
    }
    const requestKey = `${apiPort}:${workspaceId ?? ""}:${sessionId}:${threadId}`;
    if (!force) {
      const inFlight = stateRequestsRef.current.get(requestKey);
      if (inFlight) return inFlight;
    }
    const request = getNodeDebugState(apiPort, sessionId, threadId, workspaceId);
    trackInFlightRequest(stateRequestsRef.current, requestKey, request);
    return request;
  }, [apiPort, sessionId, threadId, workspaceId]);

  const refresh = useCallback(async (force = false) => {
    const refreshOwnerKey = ownerKey;
    const refreshSnapshot = mutationGate.captureSnapshot(refreshOwnerKey);
    if (!enabledRef.current || !sessionId) {
      if (mutationGate.isCurrentOwner(refreshOwnerKey, refreshSnapshot.ownerGeneration)) {
        setState(null);
      }
      return;
    }
    if (mutationGate.hasMutation(refreshOwnerKey)) return;
    const stateRevision = stateRevisionRef.current;
    const nextState = await loadState(force);
    if (enabledRef.current && stateRevisionRef.current === stateRevision
      && mutationGate.isCurrentSnapshot(refreshSnapshot, true)) {
      setState(nextState);
    }
  }, [loadState, mutationGate, ownerKey, sessionId]);

  const refreshAfterMutationFailure = useCallback(async (
    message: string,
    mutation: NodeDebugMutation,
  ) => {
    const stateRevision = stateRevisionRef.current;
    try {
      const authoritativeState = await loadState(true);
      if (stateRevisionRef.current === stateRevision && mutationGate.isCurrentMutation(mutation)) {
        setState(authoritativeState);
      }
    } catch (refreshCause: unknown) {
      const refreshMessage = errorMessage(refreshCause);
      if (stateRevisionRef.current === stateRevision && mutationGate.isCurrentMutation(mutation)) {
        setError(t("debug.sync.refreshFailed", message, refreshMessage));
      }
    }
  }, [loadState, mutationGate]);

  useEffect(() => {
    const effectOwnerKey = ownerKey;
    const observationGeneration = ++observationGenerationRef.current;
    ++stateRevisionRef.current;
    stateRequestsRef.current.clear();
    setError(null);
    setState(null);
    if (!enabled) {
      setCapabilities(null);
      syncMutationFlags();
      return;
    }
    syncMutationFlags();
    let disposed = false;

    const loadCapabilities = async () => {
      const capabilitiesSnapshot = mutationGate.captureSnapshot(effectOwnerKey);
      try {
        const nextCapabilities = await getNodeDebugCapabilities(apiPort, workspaceId);
        if (
          !disposed
          && observationGenerationRef.current === observationGeneration
          && mutationGate.isCurrentSnapshot(capabilitiesSnapshot, true)
        ) {
          setCapabilities(nextCapabilities);
        }
      } catch (cause: unknown) {
        if (
          !disposed
          && observationGenerationRef.current === observationGeneration
          && mutationGate.isCurrentSnapshot(capabilitiesSnapshot, true)
        ) {
          setError(errorMessage(cause));
        }
      }
    };

    void loadCapabilities();
    const controller = new AbortController();
    if (sessionId) void observeNodeDebugState(apiPort, workspaceId, sessionId, threadId, controller.signal, nextState => {
      if (!disposed) {
        // 实时快照到达后，先前的 HTTP 补读失去发布权。
        ++stateRevisionRef.current;
        stateRequestsRef.current.clear();
        setState(nextState);
      }
    }).catch(cause => { if (!disposed) setError(errorMessage(cause)); });
    return () => { disposed = true; controller.abort(); };

  }, [apiPort, enabled, loadState, mutationGate, ownerKey, sessionId, threadId, syncMutationFlags, workspaceId]);

  return {
    state,
    capabilities,
    error,
    loading,
    actionBusy,
    setState,
    setError,
    refresh,
    refreshAfterMutationFailure,
    syncMutationFlags,
  };
}
