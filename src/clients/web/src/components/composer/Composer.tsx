import { t } from "../../../../shared/core/i18n/index.js";
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_BACKEND_PORT } from "../../api";
import { discardSessionAttachment, uploadSessionAttachment, MessageSubmissionRejectedError, MessageSubmissionUnknownError } from "../../api/session/sessionMessages";
import { useComposerState } from "../../hooks/app/appContext";
import { useComposerSlashCommands } from "../../hooks/composer/useComposerSlashCommands";
import { useComposerAttachments, useComposerDraft, writeComposerAttachments, type ComposerDraftController } from "../../hooks/composer/useComposerDraft";
import { useSkillUntrackCommand } from "../../hooks/composer/useSkillUntrackCommand";
import { useExecutionControls } from "../../hooks/composer/useExecutionControls";
import {
  composerDraftScopeKey,
  composerDraftExceedsLimit,
  writeComposerDraft,
} from "../../state/composerDrafts/storage";
import { VIEW_OPTIONS } from "../../state/contentViews";
import { sessionScopeKey } from "../../state/session/sessionScope";
import {
  firstEnabledSlashCommandIndex,
  getSlashCommandArgs,
  nextEnabledSlashCommandIndex,
} from "../../state/slashCommands";
import type { ConversationContentView } from "../../types/frontend";
import type { QueueDispatchPolicy } from "../../types/backend";
import {
  fileToSelectedAttachment,
  MEDIA_ONLY_PROMPT,
  attachmentFilesFromClipboard,
  type SelectedAttachment,
} from "../../utils/media/mediaAttachments";
import ComposerActionButtons from "./ComposerActionButtons";
import ComposerAgentControl from "./ComposerAgentControl";
import ComposerModelControl from "./ComposerModelControl";
import {
  ModelPlanDirectory, observePlanSelection, planSelectionStatus, withPlanSelection, type ModelPickerRequest,
} from "../../state/modelPicker";
import ComposerAttachmentTray from "./ComposerAttachmentTray";
import MessageSubmissionRecovery from "./MessageSubmissionRecovery";
import ComposerSlashCommandMenu from "./ComposerSlashCommandMenu";
import ComposerViewControl from "./ComposerViewControl";
import SessionNameDialog from "../overlays/SessionNameDialog";
import WarmActionDialog from "../overlays/WarmActionDialog";
import { useWarmConfirm } from "../shell/WarmConfirmProvider";
import {
  formatBrowserElementSelections,
  parseBrowserElementSelectionBundle,
  type BrowserElementSelection,
} from "../../utils/selection/browserElementSelection";
import {
  GOAL_STATUS_LABELS,
  goalCanResume,
  goalEditStatus,
  goalNeedsReplacementConfirmation,
  parseGoalSlashAction,
} from "../../state/sessionGoal";
import { errorMessage } from "../../utils/errorMessage";
import ThreadStatusBar, { type ThreadStatusBarProps } from "./ThreadStatusBar";
import { ComposerDiagnosticsContext } from "./ComposerDiagnosticsContext";
import { latestThreadExecutionNotice, type ThreadSystemNotice } from "../../state/threadStatus";

function resizeTextarea(textarea: HTMLTextAreaElement | null) {
  if (!textarea) {
    return;
  }

  textarea.style.height = "0px";
  textarea.style.height = `${Math.min(textarea.scrollHeight, 220)}px`;
}

function insertLineBreak(value: string, start: number, end: number): string {
  return value.slice(0, start) + "\n" + value.slice(end);
}

function nextQueueDispatchPolicy(policy: QueueDispatchPolicy): QueueDispatchPolicy {
  return policy === "after_execution" ? "after_execution_interrupt" : "after_execution";
}

function Composer({ threadId, onDraftReady, onManageConfiguration, onPickModel, status, readOnly }: { readOnly?: { message: string; action?: { label: string; run: () => void } }; threadId?: string; onDraftReady?: (controller: ComposerDraftController | undefined) => void;
  status?: Omit<ThreadStatusBarProps, "submission" | "syncError" | "activeJobId">;
  onManageConfiguration?: (kind: 'providers' | 'agents' | 'modelPlans', id: string, modelId?: string, revealAgentTools?: boolean) => void;
  onPickModel?: (request: ModelPickerRequest) => Promise<void> }) {
  const reportDiagnostic = useContext(ComposerDiagnosticsContext);
  const {
    state,
    setStatus,
    sendMessage,
    compactSession,
    refreshGoal,
    updateGoal,
    clearGoal,
    switchAgent,
    switchModelPlan,
    switchContentView,
    createSession,
    renameSession,
    updateUiSettings,
    getLatestAssistantContent,
    refreshTurnHistory,
  } =
    useComposerState();
  const [selectedBrowserElements, setSelectedBrowserElements] = useState<
    BrowserElementSelection[]
  >([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [sendFailure, setSendFailure] = useState<{ scope: string | null; notice: ThreadSystemNotice }>();
  const sendFailureSequence = useRef(0);
  const [composerNotice, setComposerFeedback] = useState<{ scope: string | null; notice: ThreadSystemNotice }>();
  const feedbackSequence = useRef(0);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [slashCommandIndex, setSlashCommandIndex] = useState(0);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameDialogSubmitting, setRenameDialogSubmitting] = useState(false);
  const [renameDialogError, setRenameDialogError] = useState<string | null>(null);
  const [goalEditOpen, setGoalEditOpen] = useState(false);
  const confirm = useWarmConfirm();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  // 同一份输入内容的重入闸门。产品明确支持「生成中继续排队下一条消息」
  // （运行状态显示在输入区上方），因此不能
  // 禁用发送或整个会话级加锁——那会一并挡掉合法的排队。这里只挡「同一次提交
  // 被瞬时重复触发」：Enter 提交会同步 setInput("")，但同一事件循环内的
  // 重复触发仍可能读到尚未刷新的旧 input，导致同一 payload 被提交两次。
  // 该身份在每次提交同步建立、按 payload 去重，成功的同内容再提交不会被误挡，
  // 失败回填后也会被清空以允许重试。
  const inFlightSubmissionRef = useRef<{ content: string; policy: QueueDispatchPolicy; executionId?: string } | null>(null);
  const agentMenuRef = useRef<HTMLDivElement | null>(null);
  const currentSessionId = state.currentSession?.session_id ?? null;
  const currentWorkspaceId =
    state.currentSessionWorkspaceId ?? state.activeGatewayWorkspaceId;
  const sessionKey = currentSessionId && currentWorkspaceId
    ? sessionScopeKey(currentWorkspaceId, currentSessionId) : currentSessionId;
  const selectedThreadId = threadId ?? state.currentSession?.thread_id;
  const currentSessionCacheKey = selectedThreadId === undefined ? sessionKey
    : JSON.stringify([currentWorkspaceId, currentSessionId, selectedThreadId]);
  const [input, setInput, draftController] = useComposerDraft(
    currentWorkspaceId,
    currentSessionId,
    state.browserViewScope,
    threadId,
    setAttachmentError,
  );
  const draftScopeKey = composerDraftScopeKey(currentWorkspaceId, currentSessionId, state.browserViewScope, threadId);
  useEffect(() => {
    onDraftReady?.(readOnly ? undefined : draftController);
    return () => onDraftReady?.(undefined);
  }, [onDraftReady, draftController, Boolean(readOnly)]);
  const [attachments, setAttachments] = useComposerAttachments(draftScopeKey, setAttachmentError);
  // 最近一次渲染的会话作用域键。提交失败回填必须按「发起提交时的作用域」归属，
  // 否则用户在发送在途期间切走会话后，失败回填会把上一个会话的输入写进新会话。
  const currentScopeKeyRef = useRef(currentSessionCacheKey);
  currentScopeKeyRef.current = currentSessionCacheKey;
  const setComposerNotice = useCallback((message: string) => {
    if (currentScopeKeyRef.current !== currentSessionCacheKey) return;
    setComposerFeedback(message ? { scope: currentSessionCacheKey,
      notice: { id: `composer:${++feedbackSequence.current}`, kind: "feedback", message } } : undefined);
  }, [currentSessionCacheKey]);
  const attachmentScope = useMemo(() => ({
    active: false, preparing: new Set<symbol>(), pending: new Map<string, AbortController>(),
  }), [currentSessionCacheKey]);
  useEffect(() => {
    attachmentScope.active = true;
    return () => {
      attachmentScope.active = false;
      attachmentScope.preparing.clear();
      for (const controller of attachmentScope.pending.values()) controller.abort();
      attachmentScope.pending.clear();
    };
  }, [attachmentScope]);
  const previousSessionIdRef = useRef<string | null>(currentSessionCacheKey);
  const visibleGoal = state.currentGoalSessionId === currentSessionId
    ? state.currentGoal
    : null;
  useEffect(() => { if (attachmentError) reportDiagnostic(attachmentError); }, [reportDiagnostic, attachmentError]);

  const hasContent = input.trim().length > 0
    || attachments.length > 0
    || selectedBrowserElements.length > 0;
  const selection = state.threadSelection?.session_id === currentSessionId
    && state.threadSelection?.thread_id === selectedThreadId ? state.threadSelection : null;
  const currentAgent = selection?.agent_id;
  const currentAgentConfig = state.agents.find(
    (agent) => agent.agent_id === currentAgent,
  );
  const currentPlanId = selection?.model_plan_id ?? null;
  const agentDefaultPlanId = currentAgentConfig?.default_model_plan_id;
  const directory = useMemo(() => currentWorkspaceId
    ? ModelPlanDirectory.forWorkspace(state.apiPort ?? DEFAULT_BACKEND_PORT, currentWorkspaceId) : undefined,
  [state.apiPort, currentWorkspaceId]);
  const catalog = useSyncExternalStore(directory?.subscribe ?? (() => () => {}), directory?.getSnapshot ?? (() => undefined));
  const plan = catalog?.value?.plans.find(item => item.model_plan_id === currentPlanId);
  const planInvalid = Boolean(currentPlanId && catalog?.value && !plan);
  const selectionKey = currentSessionId ? currentSessionCacheKey : null;
  const planSelection = useSyncExternalStore(observePlanSelection, () => planSelectionStatus(selectionKey));
  const agentInvalid = Boolean(state.agents.length && currentAgent && !currentAgentConfig);
  const selectionBlocked = Boolean(currentSessionId && (planSelection || planInvalid || !currentAgentConfig || !selection));
  const defaultQueueDispatchPolicy =
    state.uiSettings.layout.queue_dispatch_policy_default ?? "after_execution";
  const currentView =
    VIEW_OPTIONS.find((option) => option.id === state.contentView) ??
    VIEW_OPTIONS[0];
  const executionControls = useExecutionControls({
    apiPort: state.apiPort ?? DEFAULT_BACKEND_PORT, workspaceId: currentWorkspaceId,
    sessionId: currentSessionId, threadId: threadId ?? state.currentSession?.thread_id ?? null,
    active: status?.active ?? true,
  });
  const showInterrupt = Boolean(executionControls.snapshot?.job_id);
  useEffect(() => { if (executionControls.error) reportDiagnostic(executionControls.error); }, [executionControls.error, reportDiagnostic]);
  const refreshExecutionControls = () => { void executionControls.refresh().catch(() => {}); };

  useEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [input]);

  useEffect(() => {
    if (previousSessionIdRef.current === currentSessionCacheKey) {
      return;
    }
    previousSessionIdRef.current = currentSessionCacheKey;
    setSelectedBrowserElements([]);
    setAttachmentError("");
    setComposerNotice("");
    setSendFailure(undefined);
    setAgentMenuOpen(false);
    setViewMenuOpen(false);
    setSlashCommandIndex(0);
    setRenameDialogOpen(false);
    setRenameDialogError(null);
    setRenameDialogSubmitting(false);
    setGoalEditOpen(false);
  }, [currentSessionCacheKey]);

  useEffect(() => {
    const acceptBrowserElementSelection = (value: unknown) => {
      const selectionBundle = parseBrowserElementSelectionBundle(value);
      if (!selectionBundle || selectionBundle.workspaceId !== currentWorkspaceId) {
        return;
      }
      setSelectedBrowserElements((currentSelections) => {
        const retainedSelections = currentSelections.filter(
          (selection) => selection.browserId !== selectionBundle.browserId,
        );
        const latestSelectionByRef = new Map<string, BrowserElementSelection>();
        // 解析器已将相同 browserId 绑定到 bundle 内全部元素，因此按 ref 合并即可。
        for (const selection of selectionBundle.elements) {
          // 删除再写入可保留重复 ref 的最后一个载荷及其最后出现顺序。
          latestSelectionByRef.delete(selection.ref);
          latestSelectionByRef.set(selection.ref, selection);
        }
        return [...retainedSelections, ...latestSelectionByRef.values()];
      });
      const lastSelection = selectionBundle.elements[selectionBundle.elements.length - 1];
      setComposerNotice(
        selectionBundle.mode === "rich"
          ? t("composer.richElementSelected", lastSelection.tag)
          : t("composer.elementSelected", lastSelection.tag),
      );
      textareaRef.current?.focus();
    };
    const handleBrowserElementSelected = (event: MessageEvent<unknown>) => {
      if (event.origin === window.location.origin) {
        acceptBrowserElementSelection(event.data);
      }
    };
    const channel = new BroadcastChannel("boxteam-browser-elements");
    channel.addEventListener("message", (event) => acceptBrowserElementSelection(event.data));
    window.addEventListener("message", handleBrowserElementSelected);
    return () => {
      window.removeEventListener("message", handleBrowserElementSelected);
      channel.close();
    };
  }, [currentWorkspaceId]);

  const renameCurrentSession = (inlineTitle: string) => {
    const session = state.currentSession;
    if (!session) {
      setAttachmentError(t("composer.noSessionToName"));
      return;
    }

    const title = inlineTitle.trim();
    if (!title) {
      setRenameDialogError(null);
      setRenameDialogOpen(true);
      return;
    }

    void renameSession(session.session_id, title)
      .then(() => {
        setComposerNotice(t("composer.renamed", title));
      })
      .catch((error: unknown) => {
        setAttachmentError(
          t("composer.renameFailed", errorMessage(error)),
        );
      });
  };

  const submitRenameDialog = (title: string) => {
    const session = state.currentSession;
    if (!session) {
      setRenameDialogError(t("composer.noSessionToName"));
      return;
    }

    setRenameDialogSubmitting(true);
    setRenameDialogError(null);
    void renameSession(session.session_id, title)
      .then(() => {
        setRenameDialogOpen(false);
        setComposerNotice(t("composer.renamed", title));
      })
      .catch((error: unknown) => {
        setRenameDialogError(
          errorMessage(error),
        );
      })
      .finally(() => {
        setRenameDialogSubmitting(false);
      });
  };

  const closeRenameDialog = () => {
    if (renameDialogSubmitting) {
      return;
    }
    setRenameDialogOpen(false);
    setRenameDialogError(null);
  };

  const runGoalMutation = async (
    operation: () => Promise<unknown>,
    successMessage: string,
  ) => {
    setAttachmentError("");
    setComposerNotice("");
    try {
      await operation();
      setComposerNotice(successMessage);
    } catch (error) {
      const message = errorMessage(error);
      setAttachmentError(t("composer.goalFailed", message));
      throw error;
    }
  };

  const createGoal = async (objective: string) => {
    if (visibleGoal && goalNeedsReplacementConfirmation(visibleGoal.status)) {
      const confirmed = await confirm({
        title: t("composer.replaceGoal"),
        message: t("composer.replaceGoalDetail", visibleGoal.objective),
        confirmText: t("composer.replaceGoalConfirm"),
        danger: true,
      });
      if (!confirmed) {
        setComposerNotice(t("composer.goalKept"));
        return;
      }
    }

    let targetSession = state.currentSession;
    const targetWorkspaceId = currentWorkspaceId;
    if (!targetSession) {
      targetSession = await createSession(objective.slice(0, 80), targetWorkspaceId ?? undefined);
    }
    const targetThreadId = targetSession.thread_id;
    if (!targetThreadId) throw new Error("Goal 目标会话缺少 main Thread 身份");
    await runGoalMutation(
      () => updateGoal(
        {
          objective, status: "active", replace: true,
          expected_control_revision: targetSession.session_id === state.currentSession?.session_id
            ? state.currentGoalControlRevision : 0,
        },
        { sessionId: targetSession.session_id, threadId: targetThreadId, workspaceId: targetWorkspaceId },
      ),
      t("composer.goalStarted"),
    );
  };

  const pauseGoal = async () => {
    if (!visibleGoal || visibleGoal.status !== "active") {
      throw new Error(t("composer.goalPauseInvalid"));
    }
    await runGoalMutation(() => updateGoal({ status: "paused", expected_control_revision: visibleGoal.control_revision }), t("composer.goalPaused"));
  };

  const resumeGoal = async () => {
    if (!visibleGoal || !goalCanResume(visibleGoal.status)) {
      throw new Error(t("composer.goalResumeInvalid"));
    }
    await runGoalMutation(() => updateGoal({ status: "active", expected_control_revision: visibleGoal.control_revision }), t("composer.goalResumed"));
  };

  const clearCurrentGoal = async () => {
    if (!visibleGoal) {
      throw new Error(t("composer.goalMissing"));
    }
    await runGoalMutation(() => clearGoal({
      sessionId: visibleGoal.session_id, threadId: visibleGoal.thread_id,
      workspaceId: currentWorkspaceId,
    }, visibleGoal.control_revision), t("composer.goalCleared"));
  };

  const runGoalCommand = (args: string) => {
    const action = parseGoalSlashAction(args);
    const command = async () => {
      switch (action.kind) {
        case "show": {
          if (!state.currentSession) {
            setComposerNotice(t("composer.newGoalHint"));
            return;
          }
          const goal = await refreshGoal();
          setComposerNotice(goal
            ? t("composer.goalSummary", GOAL_STATUS_LABELS[goal.status], goal.objective)
            : t("composer.goalHint"));
          return;
        }
        case "edit":
          if (!visibleGoal) {
            throw new Error(t("composer.goalNotEditable"));
          }
          setGoalEditOpen(true);
          return;
        case "pause":
          await pauseGoal();
          return;
        case "resume":
          await resumeGoal();
          return;
        case "clear":
          await clearCurrentGoal();
          return;
        case "create":
          await createGoal(action.objective);
      }
    };
    void command().catch((error: unknown) => {
      setAttachmentError(
        t("composer.goalCommandFailed", errorMessage(error)),
      );
    });
  };

  const runSkillUntrackCommand = useSkillUntrackCommand({
    state,
    sessionId: currentSessionId,
    workspaceId: currentWorkspaceId,
    scopeKey: currentSessionCacheKey,
    setNotice: setComposerNotice,
    setError: setAttachmentError,
  });

  const {
    slashQuery,
    matchingSlashCommands,
    slashCommandMode,
    runSlashCommand,
    submitSlashInput,
  } = useComposerSlashCommands({
    input,
    currentSession: state.currentSession,
    compactLoading: state.compactLoading,
    getLatestAssistantContent,
    setInput,
    clearAttachments,
    setAttachmentError,
    setComposerNotice,
    setAgentMenuOpen,
    setViewMenuOpen,
    setStatus,
    createSession: async (title) => {
      await createSession(title);
    },
    renameCurrentSession,
    switchContentView,
    compactSession,
    runGoalCommand,
    runSkillUntrackCommand,
  });

  useEffect(() => {
    setSlashCommandIndex(firstEnabledSlashCommandIndex(matchingSlashCommands));
  }, [matchingSlashCommands]);

  const handleSend = (queueDispatchPolicy: QueueDispatchPolicy = defaultQueueDispatchPolicy, executionId?: string) => {
    if (readOnly) return;
    if (executionId === undefined && submitSlashInput(slashCommandIndex)) {
      return;
    }
    if (executionId === undefined && (planSelectionStatus(selectionKey) || selectionBlocked)) return;
    if (attachmentScope.preparing.size > 0 || attachments.some(attachment => attachment.uploadState)) {
      setAttachmentError(t("composer.attachments.waitForUpload"));
      return;
    }

    const typedContent = input.trim();
    if (!typedContent && attachments.length === 0 && selectedBrowserElements.length === 0) {
      return;
    }

    const elementContext = formatBrowserElementSelections(selectedBrowserElements);
    const content = [typedContent || (attachments.length > 0 ? MEDIA_ONLY_PROMPT : ""), elementContext]
      .filter(Boolean)
      .join("\n\n");
    // 同步重入守卫：同一 payload 的提交尚在进行时，重复触发直接返回，不重复
    // 清空/发送/反馈。仅按 payload 身份去重，排队下一条不同内容不受影响。
    const inFlight = inFlightSubmissionRef.current;
    if (inFlight && inFlight.content === content && inFlight.policy === queueDispatchPolicy && inFlight.executionId === executionId) {
      return;
    }
    const submission = {
      content,
      policy: queueDispatchPolicy,
      executionId,
      scopeKey: currentSessionCacheKey,
      draftScopeKey: composerDraftScopeKey(
        currentWorkspaceId,
        currentSessionId,
        state.browserViewScope,
        threadId,
      ),
    };
    inFlightSubmissionRef.current = submission;
    const sentAttachments = attachments;
    const sentBrowserElementSelections = selectedBrowserElements;
    setInput("");
    setAttachments([]);
    setSelectedBrowserElements([]);
    setAttachmentError("");
    setComposerNotice("");
    setSendFailure(undefined);
    void sendMessage(
      content,
      sentAttachments.map((attachment) => ({
        file_id: attachment.file_id,
        directory_uri: attachment.directory_uri,
        name: attachment.name,
        content_type: attachment.content_type,
        data_url: attachment.data_url,
      })),
      queueDispatchPolicy,
      executionId,
    ).catch((error: unknown) => {
      const latestSubmission = inFlightSubmissionRef.current === submission;
      if (latestSubmission) {
        inFlightSubmissionRef.current = null;
      }
      if (error instanceof MessageSubmissionUnknownError || error instanceof MessageSubmissionRejectedError) {
        return;
      }
      if (currentScopeKeyRef.current === submission.scopeKey) {
        // 只填空输入：发送在途期间用户可能已经写下下一条内容，失败回填绝不能
        // 覆盖它。空输入时才把未发出的内容恢复回来，避免用户的草稿凭空消失。
        setInput((current) => (current ? current : typedContent));
        setAttachments((current) => (current.length > 0 ? current : sentAttachments));
        setSelectedBrowserElements((currentSelections) => (
          currentSelections.length > 0 ? currentSelections : sentBrowserElementSelections
        ));
        if (latestSubmission) setSendFailure({ scope: submission.scopeKey,
          notice: { id: `send-failure-${++sendFailureSequence.current}`, kind: "submission", message: errorMessage(error) } });
        return;
      }
      // 用户已切走会话：把未发出的输入写回发起会话自己的持久草稿，避免把它
      // 污染成当前会话的输入，同时用户切回该会话时内容仍在。失败原因已由
      // AppProvider 写入 AppState.status，不会静默消失。
      if (!composerDraftExceedsLimit(typedContent)) {
        void Promise.all([
          writeComposerDraft(submission.draftScopeKey, typedContent),
          writeComposerAttachments(submission.draftScopeKey, sentAttachments),
        ]).catch(cause => setStatus(t("composer.draftRestoreFailed", errorMessage(cause))));
      }
    }).then(() => {
      if (inFlightSubmissionRef.current === submission) {
        inFlightSubmissionRef.current = null;
      }
    });
  };

  const handleAttachClick = () => {
    fileInputRef.current?.click();
  };

  const uploadAttachment = async (attachment: SelectedAttachment, file: Blob) => {
    if (!attachmentScope.active || attachmentScope.pending.has(attachment.file_id)) return;
    const targetThread = threadId ?? state.currentSession?.thread_id;
    if (!currentWorkspaceId || !currentSessionId || !targetThread) {
      setAttachmentError(t("composer.attachments.missingOwner"));
      setAttachments(current => current.map(item => item.file_id === attachment.file_id ? { ...item, uploadState: "failed" } : item));
      return;
    }
    const controller = new AbortController();
    attachmentScope.pending.set(attachment.file_id, controller);
    setAttachments(current => current.map(item => item.file_id === attachment.file_id ? { ...item, uploadState: "uploading" } : item));
    try {
      const uploaded = await uploadSessionAttachment(state.apiPort ?? DEFAULT_BACKEND_PORT,
        currentSessionId, targetThread, currentWorkspaceId, file, attachment.name ?? "attachment",
        attachment.content_type ?? "application/octet-stream", controller.signal);
      if (controller.signal.aborted || !attachmentScope.active) {
        await discardSessionAttachment(state.apiPort ?? DEFAULT_BACKEND_PORT,
          currentSessionId, targetThread, currentWorkspaceId, uploaded.file_id)
          .catch(error => reportDiagnostic(t("composer.attachments.removeFailed", errorMessage(error))));
        return;
      }
      setAttachments(current => current.map(item => item.file_id === attachment.file_id
        ? { ...uploaded, mediaKind: attachment.mediaKind, previewUrl: attachment.previewUrl } : item));
    } catch (error) {
      if (!controller.signal.aborted && attachmentScope.active) {
        setAttachments(current => current.map(item => item.file_id === attachment.file_id ? { ...item, uploadState: "failed" } : item));
        setAttachmentError(t("composer.attachments.uploadFailed", errorMessage(error)));
      }
    } finally {
      if (attachmentScope.pending.get(attachment.file_id) === controller) attachmentScope.pending.delete(attachment.file_id);
    }
  };

  const appendFilesToAttachments = async (files: File[]) => {
    if (files.length === 0) {
      return;
    }

    const batch = Symbol();
    attachmentScope.preparing.add(batch);
    const results = await Promise.allSettled(files.map(async (file, index) => {
      if (file.size > 30 * 1024 * 1024) throw new Error(t("composer.attachments.tooLarge"));
      return { file, attachment: { ...await fileToSelectedAttachment(file, attachments.length + index), uploadState: "uploading" as const } };
    }));
    if (!attachmentScope.preparing.delete(batch) || !attachmentScope.active) return;
    const nextAttachments = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value.attachment] : [],
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected"
        ? [errorMessage(result.reason)]
        : [],
    );

    if (nextAttachments.length > 0) {
      setAttachments((current) => [...current, ...nextAttachments]);
      for (const result of results) if (result.status === "fulfilled") void uploadAttachment(result.value.attachment, result.value.file);
    }
    if (errors.length > 0) {
      setAttachmentError(errors.join("；"));
    } else {
      setAttachmentError("");
    }
    setComposerNotice("");
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void appendFilesToAttachments(files);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = attachmentFilesFromClipboard(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    void appendFilesToAttachments(files);
  };

  const handleRemoveAttachment = (fileId: string) => {
    attachmentScope.pending.get(fileId)?.abort();
    const attachment = attachments.find(item => item.file_id === fileId);
    const targetThread = threadId ?? state.currentSession?.thread_id;
    const scopeKey = currentSessionCacheKey;
    if (attachment?.directory_uri && currentSessionId && currentWorkspaceId && targetThread) {
      void discardSessionAttachment(state.apiPort ?? DEFAULT_BACKEND_PORT, currentSessionId, targetThread, currentWorkspaceId, fileId)
        .catch(error => { if (currentScopeKeyRef.current === scopeKey) setAttachmentError(t("composer.attachments.removeFailed", errorMessage(error))); });
    }
    setAttachments((current) =>
      current.filter((attachment) => attachment.file_id !== fileId),
    );
    setAttachmentError("");
    setComposerNotice("");
  };

  function clearAttachments() {
    attachmentScope.preparing.clear();
    for (const attachment of attachments) handleRemoveAttachment(attachment.file_id);
  }

  const handleClear = () => {
    setInput("");
    clearAttachments();
    setAttachments([]);
    setSelectedBrowserElements([]);
    setAttachmentError("");
    setComposerNotice("");
  };

  const handleViewSelect = (view: ConversationContentView) => {
    setViewMenuOpen(false);
    void switchContentView(view);
  };

  const handleAgentSelect = (agentId: string) => {
    setAgentMenuOpen(false);
    setAttachmentError("");
    if (!selectionKey) return;
    void withPlanSelection(selectionKey, () => switchAgent(agentId)).catch((error: unknown) => {
      // 切换失败必须让用户看得见：写进 Composer 本地错误区，同时 AppProvider
      // 已把同一条失败写进 AppState.status，状态栏也会显示。
      if (currentScopeKeyRef.current === currentSessionCacheKey) setAttachmentError(
        t("composer.agentFailed", errorMessage(error)),
      );
    });
  };

  const handleModelPicker = (anchor?: HTMLButtonElement) => {
    const scopeKey = currentSessionCacheKey;
    setAttachmentError("");
    const open = async () => {
      if (!onPickModel) throw new Error(t("composer.model.pickerMissing"));
      if (!directory || !selectionKey || !selection) throw new Error(t("composer.model.sourceGone"));
      if (planSelectionStatus(selectionKey) === "pending") return;
      if (planSelectionStatus(selectionKey) === "unconfirmed") {
        await withPlanSelection(selectionKey, () => switchModelPlan());
        return;
      }
      const select = (planId: string | null) => withPlanSelection(selectionKey, async () => {
          if (currentScopeKeyRef.current !== scopeKey) throw new Error(t("composer.model.sourceGone"));
          await switchModelPlan(planId);
        }).catch(error => { throw new Error(t("composer.plan.switchFailed", errorMessage(error)), { cause: error }); });
      await onPickModel({
        anchor, directory, currentPlanId, agentId: selection.agent_id,
        onSelect: select,
        onManage: onManageConfiguration ? planId => onManageConfiguration('modelPlans', planId ?? currentPlanId ?? '') : undefined,
      });
    };
    return open().catch((error: unknown) => {
      if (currentScopeKeyRef.current === scopeKey) setAttachmentError(errorMessage(error));
    });
  };

  const handleViewMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") {
      return;
    }
    e.preventDefault();
    setViewMenuOpen(false);
  };

  const handleAgentMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") {
      return;
    }
    e.preventDefault();
    setAgentMenuOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashCommandMode) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashCommandIndex((index) =>
          nextEnabledSlashCommandIndex(matchingSlashCommands, index, 1),
        );
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashCommandIndex((index) =>
          nextEnabledSlashCommandIndex(matchingSlashCommands, index, -1),
        );
        return;
      }
      if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        submitSlashInput(slashCommandIndex);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setInput("");
        setAttachmentError("");
        setComposerNotice("");
        return;
      }
    }

    if (e.key !== "Enter") {
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const start = e.currentTarget.selectionStart ?? input.length;
      const end = e.currentTarget.selectionEnd ?? input.length;
      setInput(insertLineBreak(input, start, end));
      return;
    }

    if (e.shiftKey) {
      return;
    }

    e.preventDefault();
    if (!hasContent && attachmentScope.preparing.size === 0) {
      if (executionControls.snapshot?.can_resume && !executionControls.pending) void executionControls.control("resume");
      return;
    }
    if (e.altKey && showInterrupt) {
      handleSend(nextQueueDispatchPolicy(defaultQueueDispatchPolicy));
      return;
    }
    handleSend(defaultQueueDispatchPolicy);
  };

  return (
    <>
      <footer className="composer">
        <MessageSubmissionRecovery port={state.apiPort ?? DEFAULT_BACKEND_PORT}
          owner={currentWorkspaceId && currentSessionId && (threadId ?? state.currentSession?.thread_id)
            ? { workspaceKey: currentWorkspaceId, sessionId: currentSessionId, threadId: (threadId ?? state.currentSession!.thread_id)! } : null}
          onAccepted={refreshTurnHistory} render={submission => {
            const conversations = status?.conversations ?? [];
            const failure = (sendFailure?.scope === currentSessionCacheKey ? sendFailure.notice : undefined) ?? submission.rejection;
            const selectedNotice = status?.systemNotices?.selected;
            const latestNotice = latestThreadExecutionNotice(conversations, Boolean(status?.timeline?.hasAfter));
            const feedback = composerNotice?.scope === currentSessionCacheKey ? composerNotice.notice : undefined;
            const controlFailure: ThreadSystemNotice | undefined = executionControls.error ? {
              id: `execution-control:${executionControls.error}`, kind: "execution-control", message: executionControls.error,
            } : undefined;
            const notices = [failure, selectedNotice, latestNotice?.id === selectedNotice?.id ? null : latestNotice,
              controlFailure, ...(status?.systemNotices?.notices ?? []), feedback]
              .filter((notice): notice is ThreadSystemNotice => Boolean(notice));
            return <ThreadStatusBar key={currentSessionCacheKey} {...(readOnly ? undefined : status)}
              conversations={conversations} timeline={status?.timeline ?? null}
              active={status?.active ?? true} activeJobId={state.currentActiveJobId}
              syncError={state.sessionExecutionSyncError} submission={submission}
              historySync={status?.historySync}
              systemNotices={{ ...status?.systemNotices, notices,
                onRefreshExecution: readOnly ? undefined : refreshExecutionControls,
                onInspectContext: currentSessionId ? status?.systemNotices?.onInspectContext : undefined,
                onPickModel: !readOnly && onPickModel && directory && selection && !selectionBlocked ? handleModelPicker : undefined }} />;
          }} />
        {readOnly ? <div className="composer-read-only" role="status">
          <span className="codicon codicon-lock" aria-hidden="true" />
          <span>{readOnly.message}</span>
          {readOnly.action ? <button type="button" className="button-with-icon" onClick={readOnly.action.run}>{readOnly.action.label}</button> : null}
        </div> : null}
        <div className="composer-surface new-chat-input-container" style={readOnly ? { display: "none" } : undefined}>
          <div className="new-chat-input-area">
            <span className="composer-ornament" aria-hidden="true">
              <span className="composer-ornament-band"><span className="composer-ornament-cap" /><span className="composer-ornament-body" /><span className="composer-ornament-cap right" /></span>
              <span className="composer-ornament-corner top-left" /><span className="composer-ornament-corner top-right" />
              <span className="composer-ornament-corner bottom-left" /><span className="composer-ornament-corner bottom-right" />
              <span className="composer-ornament-edging top" /><span className="composer-ornament-edging bottom" />
            </span>
            <div className="composer-copy sessions-chat-editor">
              <ComposerSlashCommandMenu
                query={readOnly ? null : slashQuery}
                commands={matchingSlashCommands}
                activeIndex={slashCommandIndex}
                anchorRef={textareaRef}
                onSelect={(command) =>
                  runSlashCommand(command, getSlashCommandArgs(input, command.command))
                }
              />
              <textarea
                ref={textareaRef}
                id="input"
                data-testid="composer-input"
                placeholder={t("composer.placeholder")}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setComposerNotice("");
                  setAttachmentError("");
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                rows={1}
              />
              <ComposerAttachmentTray
                attachments={attachments}
                error={attachmentError}
                onRemove={handleRemoveAttachment}
                onRetry={fileId => {
                  const attachment = attachments.find(item => item.file_id === fileId);
                  if (!attachment?.data_url) return;
                  void fetch(attachment.data_url).then(response => response.blob()).then(file => uploadAttachment(attachment, file))
                    .catch(error => setAttachmentError(t("composer.attachments.uploadFailed", errorMessage(error))));
                }}
              />
              {selectedBrowserElements.length > 0 ? (
                <div className="composer-browser-elements" aria-label={t("composer.selectedElements")}>
                  {selectedBrowserElements.map((element) => (
                    <div className="composer-browser-element" key={`${element.browserId}:${element.ref}`}>
                      <span className="codicon codicon-symbol-interface" aria-hidden="true" />
                      <span className="composer-browser-element-name" title={`${element.selector}\n${element.url}`}>
                        {`<${element.tag}> ${element.text || element.ref}`}
                      </span>
                      <button
                        type="button"
                        className="composer-attachment-remove"
                        aria-label={t("composer.removeElement", element.text || element.ref)}
                        onClick={() => setSelectedBrowserElements((currentSelections) =>
                          currentSelections.filter((selection) =>
                            selection.browserId !== element.browserId || selection.ref !== element.ref
                          )
                        )}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="composer-actions sessions-chat-toolbar">
              <div className="composer-actions-left">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="*/*"
                  className="composer-file-input"
                  onChange={handleFileChange}
                />
                <button
                  id="attachButton"
                  type="button"
                  className="composer-icon-button sessions-chat-attach-button"
                  onClick={handleAttachClick}
                  title={t("composer.attach")}
                  aria-label={t("composer.attach")}
                >
                  +
                </button>
                <ComposerViewControl
                  controlRef={viewMenuRef}
                  currentView={currentView}
                  selectedView={state.contentView}
                  open={!readOnly && viewMenuOpen}
                  onToggle={() => setViewMenuOpen((open) => !open)}
                  onClose={() => setViewMenuOpen(false)}
                  onSelect={handleViewSelect}
                  onKeyDown={handleViewMenuKeyDown}
                />
                <div className="composer-hint">{t("composer.sendHint")}</div>
              </div>
              <div className="composer-actions-right">
                <div className="composer-actions-row sessions-chat-config-toolbar">
                  {currentSessionId && <ComposerAgentControl
                    controlRef={agentMenuRef}
                    agents={state.agents}
                    currentAgent={currentAgent}
                    invalid={agentInvalid}
                    pending={planSelection === "pending"}
                    open={!readOnly && agentMenuOpen}
                    onToggle={() => setAgentMenuOpen((open) => !open)}
                    onClose={() => setAgentMenuOpen(false)}
                    onSelect={handleAgentSelect}
                    onKeyDown={handleAgentMenuKeyDown}
                    onManage={onManageConfiguration ? () => { setAgentMenuOpen(false); onManageConfiguration('agents', currentAgent ?? ''); } : undefined}
                    onManageTools={onManageConfiguration && currentAgent ? () => {
                      setAgentMenuOpen(false);
                      onManageConfiguration('agents', currentAgent, undefined, true);
                    } : undefined}
                  />}
                  {currentSessionId && <ComposerModelControl name={plan?.name ?? currentPlanId ?? undefined}
                    isAgentDefault={currentPlanId === agentDefaultPlanId} invalid={planInvalid}
                    pending={!selection || planSelection === "pending"} unconfirmed={planSelection === "unconfirmed"} onOpen={handleModelPicker} />}
                  <ComposerActionButtons
                    hasContent={hasContent}
                    sendBlocked={!slashCommandMode && (selectionBlocked || attachments.some(attachment => Boolean(attachment.uploadState)))}
                    showInterrupt={showInterrupt}
                    stopPending={executionControls.pending}
                    pausing={executionControls.snapshot?.state === "pausing"}
                    controlReady={executionControls.snapshot !== null}
                    canResume={executionControls.snapshot?.can_resume ?? false}
                    advancementPaused={executionControls.snapshot?.advancement_paused ?? false}
                    onClear={handleClear}
                    onControl={action => { void executionControls.control(action); }}
                    onRefreshControl={refreshExecutionControls}
                    onSend={() => handleSend(defaultQueueDispatchPolicy)}
                    canSteer={!slashCommandMode && Boolean(executionControls.snapshot?.can_steer)}
                    steerUnavailableReason={executionControls.snapshot?.steer_unavailable_reason ?? "idle"}
                    onSteer={() => {
                      const snapshot = executionControls.snapshot;
                      if (snapshot?.can_steer && snapshot.execution_id) handleSend(defaultQueueDispatchPolicy, snapshot.execution_id);
                    }}
                    onAlternate={() => handleSend(nextQueueDispatchPolicy(defaultQueueDispatchPolicy))}
                    defaultQueueDispatchPolicy={defaultQueueDispatchPolicy}
                    onToggleDefault={() => {
                      const nextPolicy = nextQueueDispatchPolicy(defaultQueueDispatchPolicy);
                      void updateUiSettings({
                        layout: {
                          queue_dispatch_policy_default: nextPolicy,
                        },
                      }).catch((error: unknown) => {
                        setAttachmentError(
                          t("composer.saveDeliveryFailed", errorMessage(error)),
                        );
                      });
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </footer>
      <SessionNameDialog
        open={!readOnly && renameDialogOpen}
        title={t("composer.nameSession")}
        label={t("composer.sessionName")}
        initialValue={state.currentSession?.title || t("composer.newSession")}
        confirmText={t("composer.saveName")}
        submitting={renameDialogSubmitting}
        error={renameDialogError}
        onCancel={closeRenameDialog}
        onSubmit={submitRenameDialog}
      />
      <WarmActionDialog
        open={!readOnly && goalEditOpen && visibleGoal !== null}
        title={t("composer.editGoal")}
        description={t("composer.editGoalDescription")}
        inputLabel={t("composer.objective")}
        initialValue={visibleGoal?.objective ?? ""}
        inputMaxLength={4000}
        inputMultiline
        confirmText={t("composer.saveGoal")}
        onClose={() => setGoalEditOpen(false)}
        onConfirm={async (objective) => {
          if (!visibleGoal) {
            throw new Error(t("composer.goalGone"));
          }
          await runGoalMutation(
            () => updateGoal({
              objective,
              status: goalEditStatus(visibleGoal.status),
              expected_control_revision: visibleGoal.control_revision,
            }),
            t("composer.goalUpdated"),
          );
        }}
      />
    </>
  );
}

export default React.memo(Composer);
