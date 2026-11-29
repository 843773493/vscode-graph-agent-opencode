import type { TurnResponseItem } from "../../types/backend";
import type { AppState, ConversationView } from "../../types/frontend";
import {
  messageStreamToResponseItems,
  messageStreamActivityItems,
  type MessageStreamState,
} from "../messageStream/index";
import { isTerminalStatus } from "../messageStream/state";
import { TERMINAL_TURN_STATUSES } from "./conversationMerge";

const ACTIVITY_PART_KINDS = new Set([
  "reasoning",
  "reasoning_summary",
  "reasoning_encrypted",
  "tool_call",
  "tool_result",
]);

// 消息流版本不可变；弱引用只复用展示派生值，不延长历史流的缓存生命周期。
const streamProjections = new WeakMap<MessageStreamState, TurnResponseItem[]>();

function messageStreamActivityStats(
  parts: TurnResponseItem[],
): NonNullable<ConversationView["activityStats"]> {
  let itemCount = 0;
  for (const part of parts) {
    if (ACTIVITY_PART_KINDS.has(part.kind)) itemCount += 1;
  }
  return {
    duration_ms: null,
    item_count: itemCount,
  };
}

function compareMessageStreamCandidates(
  left: MessageStreamState,
  right: MessageStreamState,
): number {
  return Number(isTerminalStatus(right.streamStatus))
    - Number(isTerminalStatus(left.streamStatus))
    || right.lastEventSeq - left.lastEventSeq
    || Number(right.connectionStatus === "terminal")
      - Number(left.connectionStatus === "terminal");
}

function preferredStreamsBySession(
  streams: Map<string, MessageStreamState>,
  sessionCacheKey: string,
  executionIds?: ReadonlyMap<string, string>,
): Map<string, Map<string, Map<string, MessageStreamState>>> {
  const bySession = new Map<string, Map<string, Map<string, MessageStreamState>>>();
  for (const candidate of streams.values()) {
    if (candidate.sessionCacheKey !== sessionCacheKey) continue;
    const executionId = executionIds?.get(candidate.turnId);
    if (executionId && candidate.executionId !== executionId) continue;
    let byThread = bySession.get(candidate.sessionId);
    if (!byThread) {
      byThread = new Map();
      bySession.set(candidate.sessionId, byThread);
    }
    let byTurn = byThread.get(candidate.threadId);
    if (!byTurn) {
      byTurn = new Map();
      byThread.set(candidate.threadId, byTurn);
    }
    const current = byTurn.get(candidate.turnId);
    if (!current || compareMessageStreamCandidates(candidate, current) < 0) {
      byTurn.set(candidate.turnId, candidate);
    }
  }
  return bySession;
}

export function applyMessageStreamProjection(
  conversations: ConversationView[],
  streams: Map<string, MessageStreamState>,
  sessionCacheKey: string,
): ConversationView[] {
  const executionIds = new Map<string, string>();
  for (const conversation of conversations) {
    if (conversation.turnId && conversation.executionId) executionIds.set(conversation.turnId, conversation.executionId);
  }
  const streamsBySession = preferredStreamsBySession(streams, sessionCacheKey, executionIds);
  return conversations.map((conversation) => {
    if (conversation.threadId === undefined || conversation.turnId === undefined) {
      return conversation;
    }
    const stream = streamsBySession.get(conversation.sessionId)
      ?.get(conversation.threadId)
      ?.get(conversation.turnId);
    if (!stream) return conversation;
    const terminalTurn = conversation.turnStatus
      && TERMINAL_TURN_STATUSES.has(conversation.turnStatus);
    const startedAt = stream.startedAt ?? conversation.turnStartedAt;
    let liveResponseItems = streamProjections.get(stream);
    if (!liveResponseItems) {
      liveResponseItems = messageStreamToResponseItems(stream);
      streamProjections.set(stream, liveResponseItems);
    }
    // 一次消息流只包含当前 attempt。此前已提交的过程继续使用原 canonical Item。
    const historicalProcess = (conversation.responseItems ?? []).filter(part =>
      part.kind !== "context_notice" && !part.final && part.source?.execution_id
      && stream.executionId && part.source.execution_id !== stream.executionId);
    const notices = (conversation.responseItems ?? []).filter(part => part.kind === "context_notice");
    const responseItems = [...historicalProcess, ...liveResponseItems, ...notices];
    const activityStats = messageStreamActivityStats(responseItems);
    if (terminalTurn) {
      // Job API/Turn projection 已经确认终态时，任何旧 stream（包括错误的
      // completed）只能作为诊断镜像保留，不能重新驱动聊天状态或活动遮罩。
      const terminalConversationStatus =
        conversation.turnStatus === "completed"
        || conversation.turnStatus === "succeeded"
          ? "done"
          : "error";
      return {
        ...conversation,
        ...(conversation.displayMode === "live"
          && isTerminalStatus(stream.streamStatus)
          ? {
              responseItems,
              activityStats,
            }
          : {}),
        status: terminalConversationStatus,
        activeJobOverlay: false,
        pending: false,
        activityItems: messageStreamActivityItems(stream),
        messageStream: {
          connectionStatus: stream.connectionStatus,
          streamStatus: stream.streamStatus,
          lastEventSeq: stream.lastEventSeq,
          failure: stream.failure,
          protocolError: stream.protocolError,
          recovery: stream.recovery,
          activeState: stream.activeState,
          modelCalls: stream.modelCalls,
          activities: stream.activities,
          resumable: stream.resumable,
        },
      };
    }
    const terminalStatus = stream.streamStatus === "completed"
      ? "done"
      : stream.streamStatus === "interrupted" || stream.streamStatus === "failed"
        ? "error"
        : "running";
    return {
      ...conversation,
      turnStartedAt: startedAt,
      executionId: stream.executionId ?? conversation.executionId,
      responseItems,
      activityStats,
      status: terminalStatus,
      activeJobOverlay: !isTerminalStatus(stream.streamStatus),
      activityItems: messageStreamActivityItems(stream),
      messageStream: {
        connectionStatus: stream.connectionStatus,
        streamStatus: stream.streamStatus,
        lastEventSeq: stream.lastEventSeq,
        failure: stream.failure,
        protocolError: stream.protocolError,
        recovery: stream.recovery,
        activeState: stream.activeState,
        modelCalls: stream.modelCalls,
        activities: stream.activities,
        resumable: stream.resumable,
      },
    };
  });
}

/**
 * 返回当前会话仍需消费的消息流 Turn。
 *
 * Job/Trace 终态可能先于 message.v1 的最后几帧到达。此时业务层会清除
 * activeJobIdsBySession，但消息流仍是当前 live 会话的展示来源，不能因为
 * Job 已结束就立刻卸载 SSE。
 */
export function messageStreamTurnIdForSession(
  sessionId: string,
  state: AppState,
  sessionCacheKey: string = sessionId,
): string | null {
  const activeJobId = state.activeJobIdsBySession.get(sessionCacheKey);
  const pending = state.pendingConversations.get(sessionCacheKey) ?? [];
  const timeline = state.turnTimelinesBySession?.get(sessionCacheKey);
  if (activeJobId) {
    const activePending = pending.find((conversation) => conversation.jobId === activeJobId
      && conversation.threadId === (timeline?.threadId ?? state.currentSession?.thread_id));
    if (activePending?.turnId) return activePending.turnId;
    if (timeline) {
      for (const turnKey in timeline.turnsById) {
        if (!Object.prototype.hasOwnProperty.call(timeline.turnsById, turnKey)) continue;
        const turn = timeline.turnsById[turnKey];
        if (turn.job_id === activeJobId) return turn.turn_id;
      }
    }
    return null;
  }

  const pendingTurnsByThread = new Map<string, Set<string>>();
  for (const conversation of pending) {
    if (conversation.threadId === undefined || conversation.turnId === undefined) continue;
    if (timeline?.threadId && conversation.threadId !== timeline.threadId) continue;
    let turnIds = pendingTurnsByThread.get(conversation.threadId);
    if (!turnIds) {
      turnIds = new Set();
      pendingTurnsByThread.set(conversation.threadId, turnIds);
    }
    turnIds.add(conversation.turnId);
  }

  const streamsByThread = preferredStreamsBySession(
    state.messageStreamsByTurnStream ?? new Map(), sessionCacheKey,
  ).get(sessionId);
  // 队列可以先退休；已确认的最新未结束 Turn 仍需消费消息流尾帧。
  // 不跨 Turn 比较事件序号，避免旧回合的高序号 open 镜像抢走当前订阅。
  const latestTurnId = timeline?.orderedTurnIds.at(-1);
  const latestTurn = latestTurnId ? timeline?.turnsById[latestTurnId] : undefined;
  if (timeline?.threadId && timeline.scopeKey === sessionCacheKey
    && !timeline.restoredFromCache
    && !timeline.hasAfter && latestTurn?.session_id === sessionId) {
    // 历史已接管终态且 live 镜像退休后，不再消费旧 open 流。
    if (TERMINAL_TURN_STATUSES.has(latestTurn.status)
      && !pendingTurnsByThread.get(timeline.threadId)?.has(latestTurn.turn_id)) return null;
    const stream = streamsByThread?.get(timeline.threadId)?.get(latestTurn.turn_id);
    return stream && !isTerminalStatus(stream.streamStatus) ? stream.turnId : null;
  }

  let candidate: MessageStreamState | undefined;
  for (const [threadId, streams] of streamsByThread ?? []) {
    for (const stream of streams.values()) {
      if (!pendingTurnsByThread.get(threadId)?.has(stream.turnId)
        || isTerminalStatus(stream.streamStatus)) continue;
      if (!candidate || stream.lastEventSeq > candidate.lastEventSeq) candidate = stream;
    }
  }
  return candidate?.turnId ?? null;
}
