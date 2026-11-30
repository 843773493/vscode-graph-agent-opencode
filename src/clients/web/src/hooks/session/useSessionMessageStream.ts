import { RealtimeConnectionExhaustedError } from "../../api/stream/realtime";
import { useEffect, useRef } from "react";
import {
  registerWorkspaceObservation,
  useWorkspaceObservationState,
} from "../workspace/workspaceObservationLifecycle";
import {
  getSessionMessageStreamSnapshot,
  MessageStreamCursorGoneError,
  streamSessionMessageEvents,
} from "../../api/stream/sessionMessageStream";
import {
  applyMessageStreamEvent,
  applyMessageStreamSnapshot,
  createMessageStreamState,
  writeMessageStreamCache,
  type MessageStreamEvent,
  type MessageStreamState,
} from "../../state/messageStream/index";
import { failureFromValue } from "../../state/messageStream/state";
import { cloneMaps } from "../../state/appStateMaps";
import { completePendingForJob } from "../../state/conversations";
import type { SetAppState } from "../contentViewLoaderTypes";
import {
  SESSION_STREAM_MAX_RECONNECT_ATTEMPTS,
  sessionStreamReconnectDelay,
} from "../sessionEventStream/sessionEventStreamPolicy";
import { waitForReconnect } from "../sessionEventStream/waitForReconnect";
import { errorMessage } from "../../utils/errorMessage";
import { sessionScopeKey } from "../../state/session/sessionScope";
import { hasSessionOwner } from "../../state/session/sessions";

export function useSessionMessageStream({
  apiPort,
  sessionId,
  threadId,
  turnId,
  workspaceId,
  sessionCacheKey,
  setState,
  reloadNonce = 0,
  executionId = null,
}: {
  apiPort: number | null;
  sessionId: string | null;
  threadId: string | null;
  turnId: string | null;
  workspaceId: string | null;
  sessionCacheKey: string | null;
  setState: SetAppState;
  reloadNonce?: number;
  executionId?: string | null;
}) {
  const observationState = useWorkspaceObservationState(workspaceId);
  const streamAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    if (apiPort === null || !sessionId || !threadId || !turnId || !sessionCacheKey || observationState.paused) return;

    const controller = new AbortController();
    const unregisterObservation = registerWorkspaceObservation(workspaceId, controller);
    streamAbortRef.current = controller;
    const targetSessionId = sessionId;
    const targetThreadId = threadId;
    const targetTurnId = turnId;
    const targetWorkspaceId = workspaceId;
    const streamCacheKey = (streamId: string) => `${sessionCacheKey}::${targetThreadId}::${streamId}`;
    const pendingStreamKey = streamCacheKey(executionId === null ? `pending:${targetTurnId}` : `pending:${targetTurnId}:${executionId}`);
    let lastEventSeq = 0;
    let turnStreamId: string | null = null;
    let terminalSeen = false;
    let terminalStateApplied = false;
    let terminalStatus: MessageStreamState["streamStatus"] = "open";
    let terminalFailure: MessageStreamState["failure"] = null;
    let cursorRecoveryAttempt = 0;

    const updateState = (update: (current: MessageStreamState) => MessageStreamState) => {
      setState((previous) => {
        if (controller.signal.aborted || !hasSessionOwner(previous, targetSessionId, targetWorkspaceId)) return previous;
        // 此更新只改消息流镜像；其余状态映射保持共享，避免每个 事件帧都复制整份 AppState。
        const next = { ...previous };
        const messageStreams = previous.messageStreamsByTurnStream ?? new Map();
        const currentKey = turnStreamId ? streamCacheKey(turnStreamId) : pendingStreamKey;
        let existing: MessageStreamState | undefined;
        for (const [key, value] of messageStreams) {
          if (
            value.sessionCacheKey === sessionCacheKey
            && value.threadId === targetThreadId
            && (key === currentKey || value.turnId === targetTurnId
              && (executionId === null || value.executionId === executionId))
          ) {
            existing = value;
            break;
          }
        }
        const current = existing && existing.turnId === targetTurnId
          ? existing
          : createMessageStreamState(targetSessionId, targetTurnId, "", sessionCacheKey, targetThreadId);
        const updated = update(executionId && !current.executionId ? { ...current, executionId } : current);
        const resolvedKey = updated.turnStreamId ? streamCacheKey(updated.turnStreamId) : currentKey;
        next.messageStreamsByTurnStream = writeMessageStreamCache(
          messageStreams,
          resolvedKey,
          updated,
        );
        return next;
      });
    };

    const markConnection = (status: MessageStreamState["connectionStatus"]) => {
      updateState((current) => ({ ...current, connectionStatus: status, lastEventReceivedAt: undefined }));
    };

    const notifyTerminal = () => {
      if (!terminalSeen || terminalStateApplied) return;
      terminalStateApplied = true;
      setState((previous) => {
        if (controller.signal.aborted || !hasSessionOwner(previous, targetSessionId, targetWorkspaceId)) return previous;
        const next = cloneMaps(previous);
        const currentSessionId = previous.currentSession?.session_id;
        const currentWorkspaceId = previous.currentSessionWorkspaceId
          ?? previous.activeGatewayWorkspaceId;
        const ownsGlobalStatus = currentSessionId === targetSessionId
          && (previous.turnTimelinesBySession.get(sessionCacheKey)?.threadId ?? previous.currentSession?.thread_id) === targetThreadId
          && sessionScopeKey(currentWorkspaceId, currentSessionId)
            === sessionScopeKey(targetWorkspaceId, targetSessionId);
        const conversation = previous.pendingConversations.get(sessionCacheKey)?.find((item) =>
          item.turnId === targetTurnId && item.threadId === targetThreadId
          && (executionId === null || item.executionId === executionId));
        const activeJobId = previous.activeJobIdsBySession.get(sessionCacheKey);
        const terminalJobId = conversation?.jobId;
        if (terminalJobId && activeJobId === terminalJobId) {
          next.activeJobIdsBySession.delete(sessionCacheKey);
        }
        if (terminalJobId) completePendingForJob(
          next.pendingConversations,
          targetSessionId,
          terminalJobId,
          terminalStatus === "completed"
            ? "completed"
            : terminalStatus === "interrupted"
              ? "cancelled"
              : "failed",
          sessionCacheKey,
          targetThreadId,
        );
        const canUpdateGlobalStatus = ownsGlobalStatus
          && (executionId === null || !activeJobId || activeJobId === terminalJobId);
        if (canUpdateGlobalStatus && terminalStatus === "failed" && terminalFailure?.message) {
          next.status = `任务失败: ${terminalFailure.message}`;
        } else if (canUpdateGlobalStatus && terminalStatus === "interrupted") {
          next.status = "任务已取消";
        }
        return next;
      });
    };

    // 先建立消息流展示镜像；聊天主时间线在消息流尚未连接时只显示连接状态。
    updateState((current) => ({
      ...current,
      connectionStatus: "connecting",
    }));

    const applySnapshot = async () => {
      const snapshot = await getSessionMessageStreamSnapshot(
        apiPort,
        targetSessionId,
        targetTurnId,
        {
          workspaceId: targetWorkspaceId,
          threadId: targetThreadId,
          turnStreamId,
          executionId,
          signal: controller.signal,
        },
      );
      const snapshotTurnStreamId = snapshot.turn_stream_id;
      if (typeof snapshotTurnStreamId === "string" && snapshotTurnStreamId) {
        turnStreamId = snapshotTurnStreamId;
      }
      if (snapshot.thread_id !== targetThreadId) throw new Error("消息流快照 thread owner 与请求不一致");
      updateState((current) => ({...applyMessageStreamSnapshot(current, snapshot), lastEventReceivedAt: undefined}));
      lastEventSeq = Math.max(lastEventSeq, snapshot.snapshot_seq);
      terminalSeen = snapshot.stream_status === "completed"
        || snapshot.stream_status === "interrupted"
        || snapshot.stream_status === "failed";
      if (terminalSeen) {
        terminalStatus = snapshot.stream_status;
        terminalFailure = failureFromValue(snapshot.failure);
        notifyTerminal();
      }
    };

    // gap 态有界兜底：事件连接保持打开、但本连接内事件序号不连续时，reducer 会把
    // 连接镜像置为 "gap" 并缓冲乱序事件，服务端通常会在下一次投递时补发
    // stream.snapshot 收敛。但这条路径没有任何错误分支可命中（连接未断），若服务端
    // 因保留窗口或丢帧不再补发，页面会永久停在缺口态。turn-message-stream 规范的
    // 「Concurrent live events do not get lost around a snapshot」要求客户端在存在
    // 中间缺口时继续 replay 或重新请求 snapshot，因此这里在进入 gap 时主动读一次
    // 权威快照。兜底有界：同一个缺口最多补一次（读到能收敛缺口的连续帧或快照帧后
    // 复位），绝不重试、绝不轮询；兜底失败只把真实原因写进诊断，让界面区分
    // 「服务端补发前缺口的短暂态」与「确实恢复失败」。
    let gapSnapshotRescueUsed = false;
    let gapSnapshotRescueRunning = false;

    const rescueGapWithSnapshot = async () => {
      if (
        gapSnapshotRescueUsed
        || gapSnapshotRescueRunning
        || terminalSeen
        || controller.signal.aborted
      ) {
        return;
      }
      gapSnapshotRescueUsed = true;
      gapSnapshotRescueRunning = true;
      try {
        await applySnapshot();
      } catch (error) {
        if (controller.signal.aborted) return;
        updateState((current) => ({
          ...current,
          protocolError: errorMessage(error),
        }));
      } finally {
        gapSnapshotRescueRunning = false;
      }
    };

    const applyEvent = (event: MessageStreamEvent) => {
      if (event.thread_id !== targetThreadId) throw new Error("消息流 thread owner 与请求不一致");
      turnStreamId = event.turn_stream_id;
      // React 的函数式 setState updater 可能在当前回调返回后才执行，不能
      // 在 updater 内给这里的游标和终态变量赋值。否则真实浏览器会一直用旧
      // 的 after_seq 重连，并在 事件流结束时才一次性从历史看到完整响应。
      const previousSeq = lastEventSeq;
      lastEventSeq = Math.max(lastEventSeq, event.event_seq);
      cursorRecoveryAttempt = 0;
      const receivedAt = performance.now();
      updateState((current) => {
        const updated = applyMessageStreamEvent(current, event);
        return updated === current ? current : {...updated,
          // 只有带新样本的开始事件才能校准时钟；正文增量不能把旧 elapsed 当成新样本。
          lastEventReceivedAt: (event.type === "tool.started" || event.type === "block.started")
            && updated.lastEventSeq === event.event_seq
            ? receivedAt : undefined};
      });

      if (event.type === "stream.snapshot" || event.event_seq === previousSeq + 1) {
        // 能收敛缺口的帧（连续业务事件或权威快照）到达后复位，允许下一次真实缺口
        // 再次兜底；否则同一个缺口最多补一次快照。
        gapSnapshotRescueUsed = false;
      } else if (event.event_seq > previousSeq) {
        void rescueGapWithSnapshot();
      }

      const eventTerminalStatus = terminalStatusFromEvent(event);
      if (eventTerminalStatus) {
        terminalSeen = true;
        terminalStatus = eventTerminalStatus;
        terminalFailure = failureFromEvent(event);
        // 终态由事件本身确定，不应等待 事件连接自然关闭；服务端可能在
        // 发送终态后继续保持连接，前端仍必须立即允许下一条消息。
        notifyTerminal();
      }
    };

    const connect = async () => {
      while (!controller.signal.aborted) {
        try {
          markConnection("connecting");
          await streamSessionMessageEvents(
            apiPort,
            targetSessionId,
            targetTurnId,
            {
              workspaceId: targetWorkspaceId,
              threadId: targetThreadId,
              turnStreamId,
              executionId,
              afterSeq: lastEventSeq,
              signal: controller.signal,
              onDisconnected: (error) => {
                if (controller.signal.aborted) return;
                updateState((current) => ({
                  ...current,
                  connectionStatus: "disconnected",
                  protocolError: errorMessage(error),
                }));
              },
              onConnected: (resolvedStreamId) => {
                turnStreamId = resolvedStreamId ?? turnStreamId;
                updateState((current) => ({
                  ...current,
                  turnStreamId: turnStreamId ?? current.turnStreamId,
                  connectionStatus: "connected",
                  lastEventReceivedAt: undefined,
                }));
              },
              onEvent: applyEvent,
            },
          );
          // 先让 实时订阅 完整消费终态帧，再清理活动 Job，避免最后一个
          // 正常响应被流清理误判为 ERR_ABORTED。
          notifyTerminal();
          if (!terminalSeen && !controller.signal.aborted) {
            updateState((current) => ({
              ...current,
              connectionStatus: "disconnected",
              protocolError: "消息流在终态前意外结束",
            }));
          }
          return;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof RealtimeConnectionExhaustedError) {
            updateState(current => ({
              ...current,
              connectionStatus: "retry_exhausted",
              protocolError: errorMessage(error.cause ?? error),
            }));
            return;
          }
          if (error instanceof MessageStreamCursorGoneError) {
            // 410 是消息流 owner 的领域恢复：读取权威快照后以新 after_seq 重建同一
            // 逻辑订阅。传输异常不能进入这层循环，否则会叠加第二份恢复预算。
            if (cursorRecoveryAttempt >= SESSION_STREAM_MAX_RECONNECT_ATTEMPTS) {
              updateState((current) => ({
                ...current,
                connectionStatus: "retry_exhausted",
                protocolError: errorMessage(error),
              }));
              return;
            }
            try {
              await applySnapshot();
              if (terminalSeen) {
                notifyTerminal();
                return;
              }
            } catch (snapshotError) {
              if (controller.signal.aborted) return;
              updateState((current) => ({
                ...current,
                connectionStatus: "disconnected",
                protocolError: errorMessage(snapshotError),
              }));
              return;
            }
            await waitForReconnect(
              controller.signal,
              sessionStreamReconnectDelay(cursorRecoveryAttempt),
            );
            if (controller.signal.aborted) return;
            cursorRecoveryAttempt += 1;
            continue;
          }
          // 协议、消费、永久 HTTP 与补读外的领域错误不会因重建相同请求而自愈。
          updateState((current) => ({
            ...current,
            connectionStatus: "disconnected",
            protocolError: errorMessage(error),
          }));
          return;
        }
      }
    };
    // StrictMode 的同步 cleanup 先撤销探测订阅；存活的 effect 在微任务中
    // 立即连接，不为每个新 Turn 添加固定等待。
    queueMicrotask(() => {
      void connect();
    });

    return () => {
      unregisterObservation();
      controller.abort();
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
    };
  }, [apiPort, sessionId, threadId, turnId, workspaceId, sessionCacheKey, observationState, setState, reloadNonce, executionId]);
}

type TerminalStreamStatus = Extract<
  MessageStreamState["streamStatus"],
  "completed" | "interrupted" | "failed"
>;

function terminalStatusFromEvent(event: MessageStreamEvent): TerminalStreamStatus | null {
  if (
    event.type === "stream.completed"
    || event.type === "stream.interrupted"
    || event.type === "stream.failed"
  ) {
    return event.type.slice("stream.".length) as TerminalStreamStatus;
  }
  if (event.type !== "stream.snapshot") return null;
  const streamStatus = event.payload.stream_status;
  return streamStatus === "completed"
    || streamStatus === "interrupted"
    || streamStatus === "failed"
    ? streamStatus
    : null;
}

/**
 * 终态事件到 failure 的唯一适配：快照事件读 payload.failure，其余事件读 payload
 * 顶层，两者共用 state/messageStream 的唯一归一实现；不得在此另写一套构造。
 */
function failureFromEvent(event: MessageStreamEvent): MessageStreamState["failure"] {
  return failureFromValue(
    event.type === "stream.snapshot" ? event.payload.failure : event.payload,
  );
}
