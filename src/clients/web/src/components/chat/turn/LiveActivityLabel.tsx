import React from "react";
import { getLocale, t } from "../../../../../shared/core/i18n/index.js";
import type { LiveActivityItem } from "../../../state/timeline/liveActivitySummary";
import { TranscriptVisibilityContext } from "../TranscriptViewContext";
import { useChatHover } from "../itemContextMenu";

export function formatItemDuration(elapsed: number): string {
  const seconds = Math.floor(elapsed / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = seconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return (hours ? t("chat.activity.itemHours", hours) : "")
    + (hours || minutes ? t("chat.activity.itemMinutes", hours ? pad(minutes) : minutes) : "")
    + t("chat.activity.itemSeconds", hours || minutes ? pad(rest) : rest);
}

/** 只维护正在显示的一个 Item；没有新样本的交接允许暂缺数字。 */
function useItemElapsed(item: LiveActivityItem | undefined, running: boolean): number | undefined {
  const [clock, setClock] = React.useState<{id: string; elapsed: number}>();
  const baseline = React.useRef<{id: string; elapsed: number; at: number}>();
  React.useEffect(() => {
    if (!running || !item) { baseline.current = undefined; setClock(undefined); return; }
    if (baseline.current?.id !== item.id) { baseline.current = undefined; setClock(undefined); }
    if (item.sampleCurrent && item.elapsed && item.receivedAt !== undefined) {
      baseline.current = {id: item.id, elapsed: item.elapsed.elapsed_ms, at: item.receivedAt};
    }
    if (!baseline.current) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      const current = baseline.current;
      if (current) setClock({id: current.id, elapsed: current.elapsed + performance.now() - current.at});
    };
    const visibility = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      if (document.visibilityState !== "hidden") { update(); timer = setInterval(update, 1000); }
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => { if (timer !== undefined) clearInterval(timer); document.removeEventListener("visibilitychange", visibility); };
  }, [item?.id, item?.elapsed, item?.receivedAt, item?.sampleCurrent, running]);
  return running && clock?.id === item?.id ? clock?.elapsed : undefined;
}

/** 秒级更新仅发生在标题的这个小区域，不重渲染详情或时间线。 */
export default function LiveActivityLabel({item, running, status}: {
  item?: LiveActivityItem; running: boolean; status?: string;
}): React.ReactNode {
  const visible = React.useContext(TranscriptVisibilityContext);
  const itemStatus = item?.status === "waiting" ? t("chat.activity.waiting")
    : item?.status === "stopping" ? t("chat.activity.stopping")
      : ["paused", "unknown"].includes(item?.status ?? "") ? t("chat.activity.connectionUnconfirmed") : undefined;
  const elapsed = useItemElapsed(item, running && visible && !itemStatus);
  const description = !item ? undefined : status || itemStatus ? status ?? itemStatus : item.kind === "thinking"
    ? t("chat.process.thinkingRunning")
    : item.ui?.activity?.running[getLocale()] ?? t("chat.process.toolRunning");
  const duration = elapsed === undefined ? undefined : formatItemDuration(elapsed);
  const hover = useChatHover([
    ...(description ? [{label:t("chat.process.activity"),value:description}] : []),
    ...(item?.toolName ? [{label:t("chat.activity.tool"),value:item.toolName}] : []),
    ...(duration ? [{label:t("chat.activity.itemDuration"),value:duration}] : []),
  ]);
  return <span className="chat-live-activity" ref={hover}>
    {description ? <span className="chat-live-activity-description">{description}</span> : null}
    {duration ? <span className="chat-live-activity-duration">{duration}</span> : null}
  </span>;
}
