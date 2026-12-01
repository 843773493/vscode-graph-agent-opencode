import { createContext } from "react";
import { formatNumber, t } from "../../../../shared/core/i18n/index.js";
import { failureSummary } from "../../../../shared/core/failurePresentation";
import type { ThreadSystemNotice } from "../../state/threadStatus";
import type { TranscriptNodeKey } from "../../state/timeline/transcriptNodes";
import { copyItemAction, useChatItemMenu } from "../chat/itemContextMenu";

/** 当前编辑器把历史失败交给同一会话状态栏呈现。 */
export const ThreadSystemNoticeContext = createContext<((notice: ThreadSystemNotice) => void) | null>(null);

const failureTitles = {
  submission: "thread.status.sendBlocked",
  execution: "chat.status.turnFailed",
  "execution-control": "thread.status.executionControlFailed",
  navigation: "thread.status.navigationFailed",
} as const;

function NoticeMessage({ notice }: { notice: ThreadSystemNotice }) {
  const menu = useChatItemMenu(() => [copyItemAction(notice.diagnostic ?? notice.message)], notice.kind === "navigation");
  return <p title={notice.message || undefined} {...menu}>
    {notice.message ? failureSummary(notice.message) : t("chat.status.noDetails")}
  </p>;
}

export function ThreadSystemNotices({ notices, onDismiss, onClear, onLocate, onPickModel, onInspectContext, onRefreshExecution }: {
  notices: readonly ThreadSystemNotice[];
  onDismiss: (id: string) => void;
  onClear: () => void;
  onLocate?: (location: TranscriptNodeKey) => void;
  onPickModel?: (anchor: HTMLButtonElement) => void;
  onInspectContext?: () => void;
  onRefreshExecution?: () => void;
}) {
  const clearLabel = t("thread.status.clearNotices");
  const dismissLabel = t("child.dismiss");
  return <>
    <div className="thread-status-list-actions">
      <button type="button" className="composer-status-icon" aria-label={clearLabel} title={clearLabel} onClick={onClear}>
        <span className="codicon codicon-clear-all" aria-hidden="true" />
      </button>
    </div>
    <ul className="thread-system-notices">
    {notices.map(notice => {
      const value = notice.details?.context_budget;
      const budget = value && typeof value === "object" ? value as Record<string, unknown> : null;
      const input = budget?.input_tokens;
      const available = budget?.input_budget_tokens;
      const hasBudget = typeof input === "number" && typeof available === "number";
      const location = notice.location;
      const refresh = notice.kind === "execution-control" ? onRefreshExecution : undefined;
      return <li key={notice.id} className="thread-system-notice">
        <div className="thread-system-notice-heading">
          <strong>{notice.kind === "feedback" ? notice.message
            : t(hasBudget ? "thread.status.contextBlocked" : failureTitles[notice.kind])}</strong>
          <button type="button" className="composer-status-icon" aria-label={dismissLabel} title={dismissLabel}
            onClick={() => onDismiss(notice.id)}><span className="codicon codicon-close" aria-hidden="true" /></button>
        </div>
        {notice.kind === "feedback" ? null : hasBudget ? <>
          <dl>
            <div><dt>{t(budget?.scope === "retained" ? "thread.status.retainedInput" : "thread.status.requestInput")}</dt>
              <dd>{t(budget?.count_quality === "unknown" ? "thread.status.knownTokens" : "thread.status.estimatedTokens", formatNumber(input))}</dd></div>
            <div><dt>{t("thread.status.inputBudget")}</dt><dd>{t("thread.status.tokens", formatNumber(Math.max(available, 0)))}</dd></div>
            {typeof budget?.output_reservation_tokens === "number" ? <div><dt>{t("thread.status.outputReservation")}</dt>
              <dd>{t("thread.status.tokens", formatNumber(budget.output_reservation_tokens))}</dd></div> : null}
            {budget?.blocking_limit === "compaction" && typeof budget.apply_fraction === "number" ? <div>
              <dt>{t("thread.status.compactionLimit")}</dt><dd>{t("thread.status.tokens", formatNumber(Math.ceil(available * budget.apply_fraction)))}</dd></div> : null}
          </dl>
          <p>{t("thread.status.modelRequestBlocked")}</p>
        </> : <NoticeMessage notice={notice} />}
        {(hasBudget && (onPickModel || onInspectContext) || location && onLocate || refresh) ? <div className="thread-system-notice-actions">
          {hasBudget && onInspectContext ? <button type="button" onClick={onInspectContext}>
            {t("thread.status.inspectContext")}</button> : null}
          {hasBudget && onPickModel ? <button type="button" onClick={event => onPickModel(event.currentTarget)}>
            {t("thread.status.switchModelPlan")}</button> : null}
          {location && onLocate ? <button type="button" onClick={() => onLocate(location)}>{t("thread.status.locateExecution")}</button> : null}
          {refresh ? <button type="button" onClick={refresh}>{t("thread.status.refresh")}</button> : null}
        </div> : null}
      </li>;
    })}
    </ul>
  </>;
}
