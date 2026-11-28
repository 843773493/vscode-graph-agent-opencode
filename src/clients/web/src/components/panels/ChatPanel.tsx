import { failureSummary } from "../../../../shared/core/failurePresentation";
import { TranscriptViewContext, useTranscriptView } from "../chat/TranscriptViewContext";
import { ProcessActivity } from "../chat/turn/TurnActivitySummary";
import { buildRenderGroups } from "../../state/timeline/chatResponseGroups";
import { responseItemsToTimelineItems } from "../../state/timeline/responseItems";
import { childExecutionStatusLabel } from "../../state/childThreadDisplay";
import { t } from "../../../../shared/core/i18n/index.js";
import type { LoadAroundTurn, TurnNavigationTarget } from "../../api/session/sessionTurnHistory";
import type { SessionViewState } from "../../state/sessionViewState";
import React from "react";
import { Virtuoso } from "react-virtuoso";
import type {
  Components as VirtuosoComponents,
  ComputeItemKey,
  ItemContent,
} from "react-virtuoso";
import type {
  AttachmentRef,
  QueueDispatchPolicy,
  SessionChangesSummary,
  InternalDisplayProvenance,
} from "../../types/backend";
import type { ConversationView } from "../../types/frontend";
import { conversationTurnKey } from "../../state/session/turnIdentity";
import type { TurnProjectionState } from "../../state/session/turnTimeline";
import type { ExecutionItemReference, InternalExecutionRecord } from "../../state/session/internalExecutionHistory";
import { isLiveConversationView } from "../../state/trace/traceAggregation";
import ChatHistoryEmptyState from "../chat/ChatHistoryEmptyState";
import ToolApprovalPanel from "./ToolApprovalPanel";
import ChatHistoryPageHeader from "../chat/ChatHistoryPageHeader";
import ChatTurn from "../chat/turn/ChatTurn";
import InternalExecutionTranscriptItem from "../chat/InternalExecutionTranscriptItem";
import ContextNotice from "../chat/ContextNotice";
import { ChatItemOwnerContext, copyItemAction, useChatItemMenu } from "../chat/itemContextMenu";
import ChatTurnErrorBoundary from "../chat/turn/ChatTurnErrorBoundary";
import { chatTranscriptItems, type ChatTranscriptItem } from "../chat/transcriptItems";
import type { TranscriptViewportPosition, TranscriptViewportChangeReason } from "../chat/useTranscriptNavigation";
import { useTranscriptVirtualScroller, type TranscriptViewportController } from "../chat/useTranscriptVirtualScroller";
import { useTurnBodyWindow } from "../chat/useTurnBodyWindow";
import { errorDiagnostic, errorMessage } from "../../utils/errorMessage";
import type { ChatTurnHandlers, LoadTurnDetails } from "../chat/turn/types";
import { MessageSearchLocationContext } from "../chat/messageSearchLocation";

interface ChatPanelRenderState extends ChatTurnHandlers {
  apiPort: number;
  workspaceId?: string | null;
  sessionId: string | null;
  threadId: string | null;
  onOpenChildReport?: (source: InternalDisplayProvenance) => void;
  expandDetails: boolean;
  lastTurnKey: string | null;
  sessionBusy: boolean;
  onLoadAgentStateMessageRawContent: (
    sessionId: string,
    messageId: string,
  ) => Promise<string>;
  internalExecutions: readonly import("../../state/session/internalExecutionHistory").InternalExecutionRecord[];
  onLoadTurnDetails: LoadTurnDetails;
  onOpenAttachment?: (sessionId: string, attachment: AttachmentRef) => void;
  loadingOlderMessages: boolean;
  historyError: string | null;
  onRetryHistory: () => void;
  pendingActionError: string | null;
  bodyHeights: Map<string, number>;
}

interface ChatPanelVirtuosoContext {
  stateRef: React.MutableRefObject<ChatPanelRenderState | null>;
}

function currentChatPanelRenderState(
  context: ChatPanelVirtuosoContext,
): ChatPanelRenderState {
  const state = context.stateRef.current;
  if (!state) {
    throw new Error("ChatPanel Virtuoso 渲染上下文尚未初始化");
  }
  return state;
}

function ChatPanelHistoryHeader({
  context,
}: {
  context: ChatPanelVirtuosoContext;
}): React.ReactNode {
  const state = currentChatPanelRenderState(context);
  const retryHistory = React.useCallback(() => {
    currentChatPanelRenderState(context).onRetryHistory();
  }, [context]);
  return (
    <ChatHistoryPageHeader
      loadingOlderMessages={state.loadingOlderMessages}
      error={state.historyError}
      onRetry={retryHistory}
    />
  );
}

function ChatPanelFooter({
  context,
}: {
  context: ChatPanelVirtuosoContext;
}): React.ReactNode {
  const { pendingActionError } = currentChatPanelRenderState(context);
  return <div className="chat-history-page-footer">{pendingActionError ? (
    <div className="chat-turn-action-error failure-summary" role="alert">
      {failureSummary(pendingActionError)}
    </div>
  ) : null}</div>;
}

const CHAT_PANEL_VIRTUOSO_COMPONENTS: VirtuosoComponents<
  ChatTranscriptItem,
  ChatPanelVirtuosoContext
> = {
  Header: ChatPanelHistoryHeader,
  Footer: ChatPanelFooter,
};

const computeChatPanelItemKey: ComputeItemKey<
  ChatTranscriptItem,
  ChatPanelVirtuosoContext
> = (_, item) => item.key;

const renderChatPanelItem: ItemContent<
  ChatTranscriptItem,
  ChatPanelVirtuosoContext
> = (_index, item, context) => {
  const state = currentChatPanelRenderState(context);
  if (item.kind === "execution_response" || item.kind === "execution_header") {
    const execution = state.internalExecutions.find(execution => execution.execution_id === item.executionId);
    if (!execution) throw new Error("内部展示段缺少原 execution");
    const settled = execution.terminal_commit_id != null;
    const interrupted = execution.status === "interrupted" || execution.status === "cancelled";
    const uncertain = execution.status === "unknown" || execution.status === "execution_lost";
    return <ChatItemOwnerContext.Provider value={state.sessionId && state.threadId ? {sessionId:state.sessionId,threadId:state.threadId}:null}>
      <div className="chat-virtual-item" data-execution-id={item.executionId}>
        <ProcessActivity process={{kind:"execution",id:item.executionId}} segment={item.kind === "execution_response" ? item.itemId : undefined}
          groups={item.kind === "execution_response" ? buildRenderGroups(responseItemsToTimelineItems(item.parts,
            {terminalFailure:settled && !interrupted && (!!execution.failure || uncertain),terminalCancellation:settled && interrupted})) : []}
          settled={settled}
          showRawDetails={state.expandDetails} loadDetails={state.onLoadTurnDetails}
          outline={execution.activityOutline}
          status={{title:childExecutionStatusLabel(execution.status),detail:execution.failure?.message,
            icon:execution.failure ? "codicon-error" : interrupted ? "codicon-debug-stop" : uncertain ? "codicon-question" : "codicon-check"}}
          binding={execution.sourceViewId && execution.sourceViewRevision !== undefined ? {sourceViewId:execution.sourceViewId,sourceViewRevision:execution.sourceViewRevision}:undefined} />
      </div>
    </ChatItemOwnerContext.Provider>;
  }
  if (item.kind === "context_event") {
    return <ChatItemOwnerContext.Provider value={state.sessionId && state.threadId ? { sessionId: state.sessionId, threadId: state.threadId } : null}>
      <ContextNotice notices={item.notices} />
    </ChatItemOwnerContext.Provider>;
  }
  if (item.kind === "internal_execution") {
    if (item.displayPart.bodyEvicted) return <div className="chat-virtual-item"
      data-item-id={item.displayPart.item_id} style={{ height: state.bodyHeights.get(item.key) }} aria-busy="true">
      <div role="status">{t("chat.turn.loadingFull")}</div>
    </div>;
    const source = item.displayPart.provenance;
    const canOpenReport = state.onOpenChildReport && source.source_session_id === state.sessionId
      && source.source_thread_id && source.source_thread_id !== state.threadId && source.source_execution_id;
    return (
      <div className="chat-virtual-item">
        <InternalExecutionTranscriptItem displayPart={item.displayPart} />
        {canOpenReport ? <button type="button" onClick={() => state.onOpenChildReport?.(source)}>{t("chat.sourceReport")}</button> : null}
      </div>
    );
  }
  if (item.conversation.bodyEvicted) {
    return <div className="chat-virtual-item" data-turn-id={item.conversation.turnId}
      style={{ height: state.bodyHeights.get(item.key) }} aria-busy="true">
      <div role="status">{t("chat.turn.loadingFull")}</div>
    </div>;
  }
  return (
    <div
      className="chat-virtual-item"
      data-turn-id={item.conversation.turnId}
      data-transcript-process={JSON.stringify({kind:"turn",id:item.conversation.turnId})}
    >
      <div>
        <ChatTurnErrorBoundary
          conversationId={item.conversation.conversationId}
        >
          <ChatTurn
            apiPort={state.apiPort}
            workspaceId={state.workspaceId}
            conversation={item.conversation}
            showRawDetails={state.expandDetails}
            isLastTurn={item.key === state.lastTurnKey}
            sessionBusy={state.sessionBusy}
            onLoadAgentStateMessageRawContent={state.onLoadAgentStateMessageRawContent}
            onLoadTurnDetails={state.onLoadTurnDetails}
            onReplayTurn={state.onReplayTurn}
            onRemovePending={state.onRemovePending}
            onChangePendingPolicy={state.onChangePendingPolicy}
            onOpenAttachment={state.onOpenAttachment}
            onForkConversation={state.onForkConversation}
          />
        </ChatTurnErrorBoundary>
      </div>
    </div>
  );
};

export function transcriptConversationsForDisplay(
  conversations: readonly ConversationView[],
): ConversationView[] {
  return conversations.filter((conversation) =>
    !conversation.pending || conversation.activeJobOverlay,
  );
}

export default function ChatPanel({
  apiPort,
  workspaceId,
  sessionId,
  threadId,
  conversations,
  internalExecutions = [],
  expandDetails,
  hasActiveSession,
  hasNewerMessages,
  hasOlderMessages,
  loadingNewerMessages,
  loadingOlderMessages,
  historyLoading,
  projectionState,
  historyError,
  onLoadAroundTurn,
  onLoadNewerMessages,
  onLoadLatestMessages,
  onLoadOlderMessages,
  onLoadTurnDetails,
  onRetainTurnBodies,
  onLoadAgentStateMessageRawContent,
  onRetryHistory,
  sessionChangeSummary,
  sessionChangesLoading,
  onOpenChanges,
  onReplayTurn,
  onRemovePending,
  onChangePendingPolicy,
  onOpenAttachment,
  onForkConversation,
  onOpenChildReport,
  viewState,
  onViewStateChange,
  onViewStateRestoreStatus,
  messageNavigation,
  onCloseMessageNavigation,
  onViewportReady,
}: {
  apiPort: number;
  workspaceId?: string | null;
  sessionId: string | null;
  threadId: string | null;
  conversations: ConversationView[];
  internalExecutions?: InternalExecutionRecord[];
  expandDetails: boolean;
  hasActiveSession: boolean;
  hasNewerMessages: boolean;
  hasOlderMessages: boolean;
  loadingNewerMessages: boolean;
  loadingOlderMessages: boolean;
  historyLoading: boolean;
  projectionState: TurnProjectionState;
  historyError: string | null;
  onLoadAroundTurn: LoadAroundTurn;
  onLoadNewerMessages: () => Promise<void>;
  onLoadLatestMessages: () => Promise<void>;
  onLoadOlderMessages: () => Promise<void>;
  onLoadTurnDetails: LoadTurnDetails;
  onRetainTurnBodies?: (turnIds: string[], executionItems?: ExecutionItemReference[]) => Promise<void>;
  onLoadAgentStateMessageRawContent: (
    sessionId: string,
    messageId: string,
  ) => Promise<string>;
  onRetryHistory: () => void;
  sessionChangeSummary?: SessionChangesSummary | null;
  sessionChangesLoading?: boolean;
  onOpenChanges?: () => void;
  onOpenAttachment?: (sessionId: string, attachment: AttachmentRef) => void;
  onOpenChildReport?: (source: InternalDisplayProvenance) => void;
  viewState?: SessionViewState | null;
  onViewStateChange?: (payload: TranscriptViewportPosition, reason: TranscriptViewportChangeReason) => void;
  onViewStateRestoreStatus?: (message: string) => void;
  messageNavigation?: TurnNavigationTarget;
  onCloseMessageNavigation?: () => void;
  onViewportReady?: (controller: TranscriptViewportController | undefined) => void;
} & ChatTurnHandlers): React.ReactNode {
  const ownerScope = JSON.stringify([workspaceId, sessionId, threadId]);
  const viewportRef = React.useRef<TranscriptViewportController>();
  const capturePosition = React.useCallback(() => viewportRef.current?.capture(), []);
  const {transcriptView, publishPosition} = useTranscriptView(ownerScope, viewState, onViewStateChange, capturePosition);
  const connectViewport = React.useCallback((controller: TranscriptViewportController | undefined) => {
    viewportRef.current = controller; onViewportReady?.(controller);
  }, [onViewportReady]);
  const [pendingActionError, setPendingActionError] = React.useState<string | null>(null);
  const [pendingActionRunning, setPendingActionRunning] = React.useState(false);
  const transcriptConversations = React.useMemo(
    () => transcriptConversationsForDisplay(conversations),
    [conversations],
  );
  const transcriptItems = React.useMemo(
    () => chatTranscriptItems(transcriptConversations, internalExecutions, true),
    [transcriptConversations, internalExecutions],
  );
  const lastTurnKey = React.useMemo(() => {
    for (let index = transcriptItems.length - 1; index >= 0; index -= 1) {
      const item = transcriptItems[index];
      if (item.kind === "turn") return item.key;
    }
    return null;
  }, [transcriptItems]);
  const scopeKey = JSON.stringify([workspaceId ?? null, sessionId, threadId]);
  const {
    bindScroller,
    firstItemIndex,
    followOutput,
    viewportAnchored,
    handleTranscriptClickCapture,
    handleAtBottomChange,
    handleEndReached,
    handleStartReached,
    navigation,
    handleListHeightChanged,
    scheduleAnchorAlignment,
    scrollToLatest,
    showJumpToLatest,
    streamRef,
    locatedMessage,
    locatedTool,
    locatedItem,
    cancelMessageNavigation,
  } = useTranscriptVirtualScroller({
    items: transcriptItems,
    scopeKey,
    onLoadNewerMessages,
  onLoadLatestMessages,
    onLoadOlderMessages,
    onLoadAroundTurn,
    hasNewerMessages,
    hasOlderMessages,
    loadingNewerMessages,
    loadingOlderMessages,
    historyLoading,
    viewState,
    onViewStateChange: publishPosition,
    onViewStateRestoreStatus,
    messageNavigation,
    onViewportReady: connectViewport,
  });
  const navigationMenu = useChatItemMenu(() => navigation
    ? [copyItemAction(navigation.cause === undefined ? navigation.message : errorDiagnostic(navigation.cause))] : [],
    navigation?.phase === "error" || navigation?.phase === "unavailable");
  const sessionBusy = conversations.some(
    (conversation) => isLiveConversationView(conversation)
      && (conversation.status === "running" || conversation.status === "queued"),
  );
  const { heights: bodyHeights, itemsRendered } = useTurnBodyWindow({
    items: transcriptItems, scopeKey, retain: onRetainTurnBodies,
    onRendered: scheduleAnchorAlignment, onError: error => setPendingActionError(errorMessage(error)),
  });
  // 等待事件及其恢复快照是入口；普通会话不查询工具确认。
  const approvalWaits = conversations.flatMap((conversation) =>
    conversation.sessionId === sessionId && conversation.threadId === threadId
      && isLiveConversationView(conversation) && conversation.status === "running"
      ? (conversation.messageStream?.activities ?? [])
        .filter((activity) => activity.kind === "approval.wait"
          && (activity.status === "running" || activity.status === "waiting"))
        .map((activity) => [conversation.jobId, activity.activity_id])
      : [],
  );
  const pendingRequests = conversations
    .filter((conversation) =>
      conversation.pending
      && !conversation.activeJobOverlay
      && conversation.userMessage
      && conversation.queueDispatchPolicy,
    )
    .map((conversation) => ({
      message_id: conversation.userMessage!.message_id,
      queueDispatchPolicy: conversation.queueDispatchPolicy!,
      enqueueSequence: conversation.enqueueSequence ?? Number.MAX_SAFE_INTEGER,
      waitingReason: conversation.waitingReason,
      threadRevision: conversation.queueThreadRevision,
    }))
    .sort((left, right) => left.enqueueSequence - right.enqueueSequence);

  const runPendingAction = React.useCallback(async (
    action: () => Promise<void>,
  ) => {
    if (pendingActionRunning) {
      return;
    }
    setPendingActionRunning(true);
    setPendingActionError(null);
    try {
      await action();
    } catch (error) {
      setPendingActionError(errorMessage(error));
      throw error;
    } finally {
      setPendingActionRunning(false);
    }
  }, [pendingActionRunning]);

  const changePendingPolicy = React.useCallback(async (
    messageId: string,
    policy: QueueDispatchPolicy,
  ) => {
    const request = pendingRequests.find((item) => item.message_id === messageId);
    await onChangePendingPolicy(messageId, policy, request?.threadRevision);
  }, [onChangePendingPolicy, pendingRequests]);

  const removePending = React.useCallback((messageId: string) => runPendingAction(
    () => onRemovePending(messageId),
  ), [onRemovePending, runPendingAction]);
  const updatePendingPolicy = React.useCallback((
    messageId: string,
    policy: QueueDispatchPolicy,
  ) => runPendingAction(
    () => changePendingPolicy(messageId, policy),
  ), [changePendingPolicy, runPendingAction]);
  const retryHistory = React.useCallback(() => {
    onRetryHistory();
  }, [onRetryHistory]);
  const renderStateRef = React.useRef<ChatPanelRenderState | null>(null);
  const virtuosoContext = React.useMemo<ChatPanelVirtuosoContext>(
    () => ({ stateRef: renderStateRef }),
    [
      expandDetails,
      transcriptItems.length,
      lastTurnKey,
      sessionBusy,
      projectionState,
      hasOlderMessages,
      loadingOlderMessages,
      historyError,
      pendingActionError,
      navigation,
    ],
  );
  renderStateRef.current = {
    apiPort,
    workspaceId,
    sessionId,
    threadId,
    onOpenChildReport,
    expandDetails,
    lastTurnKey,
    sessionBusy,
    onLoadAgentStateMessageRawContent,
    internalExecutions,
    onLoadTurnDetails,
    onReplayTurn,
    onRemovePending: removePending,
    onChangePendingPolicy: updatePendingPolicy,
    onOpenAttachment,
    onForkConversation,
    loadingOlderMessages,
    historyError,
    onRetryHistory: retryHistory,
    pendingActionError,
    bodyHeights,
  };

  return (
    <TranscriptViewContext.Provider value={transcriptView}><MessageSearchLocationContext.Provider value={{ message: locatedMessage, tool: locatedTool, item: locatedItem,
      close: () => { cancelMessageNavigation(); onCloseMessageNavigation?.(); }, onMount: scheduleAnchorAlignment }}><section className="chat-stream-shell panel-feedback-host" aria-busy={loadingOlderMessages || historyLoading}>
      {navigation ? <p className="panel-feedback" role={navigation.phase === "error" ? "alert" : "status"} {...navigationMenu}>
        {navigation.message}
        {navigation.phase === "error" || navigation.phase === "unavailable" ? <button type="button" onClick={() => {
          cancelMessageNavigation(); onCloseMessageNavigation?.();
        }}>{t("chat.location.close")}</button> : null}
      </p> : null}
      {hasActiveSession && sessionId && threadId && approvalWaits.length > 0 ? <ToolApprovalPanel key={JSON.stringify([apiPort, workspaceId, sessionId, threadId, approvalWaits])}
        apiPort={apiPort} workspaceId={workspaceId} sessionId={sessionId} threadId={threadId} /> : null}
      <section
        data-expand-details={String(expandDetails)}
        data-owner-session-id={sessionId ?? ""}
        data-owner-thread-id={threadId ?? ""}
        data-first-item-index={firstItemIndex}
        data-turn-count={transcriptConversations.length}
        data-transcript-item-count={transcriptItems.length}
        data-first-turn-id={transcriptConversations[0] ? conversationTurnKey(transcriptConversations[0]) : ""}
        className="chat-stream-virtual-shell"
        onClickCapture={handleTranscriptClickCapture}
      >
      {transcriptItems.length === 0 ? (
        hasActiveSession ? (
          <ChatHistoryEmptyState
            historyError={historyError}
            historyLoading={historyLoading}
            projectionState={projectionState}
            onRetryHistory={retryHistory}
            sessionChangeSummary={sessionChangeSummary}
            sessionChangesLoading={sessionChangesLoading}
            onOpenChanges={onOpenChanges}
          />
        ) : (
          <div className="chat-stream-blank" aria-hidden="true" />
        )
      ) : (
      <Virtuoso
        key={scopeKey}
        ref={streamRef}
        scrollerRef={bindScroller}
        className="chat-stream chat-transcript chat-virtual-list"
        context={virtuosoContext}
        data={transcriptItems}
        firstItemIndex={firstItemIndex}
        initialTopMostItemIndex={transcriptItems.length - 1}
        computeItemKey={computeChatPanelItemKey}
        startReached={handleStartReached}
        endReached={handleEndReached}
        // 尺寸变化分支只判断 prop 是否为 false，不调用跟随回调。
        followOutput={viewportAnchored ? false : followOutput}
        atBottomStateChange={handleAtBottomChange}
        itemsRendered={itemsRendered}
        totalListHeightChanged={handleListHeightChanged}
        components={CHAT_PANEL_VIRTUOSO_COMPONENTS}
        itemContent={renderChatPanelItem}
      />
      )}
      </section>
      {showJumpToLatest ? (
        <button
          type="button"
          className="chat-jump-to-latest"
          onClick={() => scrollToLatest("smooth")}
        >
          <span className="codicon codicon-arrow-down" aria-hidden="true" />

          {t("chat.latest")}
        </button>
      ) : null}
    </section></MessageSearchLocationContext.Provider></TranscriptViewContext.Provider>
  );
}
