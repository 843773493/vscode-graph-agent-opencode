import { t } from "../../../../../shared/core/i18n/index.js";
import React from "react";

import type { QueueDispatchPolicy } from "../../../types/backend";
import {
  QUEUE_DISPATCH_POLICIES,
  QUEUE_DISPATCH_POLICY_LABELS,
} from "../../queueDispatchPolicyPresentation";

export default function PendingRequestActions({
  queueDispatchPolicy,
  disabled,
  onRemove,
  onChangePolicy,
}: {
  queueDispatchPolicy: QueueDispatchPolicy;
  disabled: boolean;
  onRemove: () => void;
  onChangePolicy: (policy: QueueDispatchPolicy) => void;
}): React.ReactNode {
  return (
    <div
      className="chat-pending-actions"
      role="toolbar"
      aria-label={t("chat.pending.policy")}
    >
      <span className="chat-pending-kind">{QUEUE_DISPATCH_POLICY_LABELS[queueDispatchPolicy]}</span>
      {QUEUE_DISPATCH_POLICIES.map((policy) => (
        <button
          key={policy}
          type="button"
          disabled={disabled || policy === queueDispatchPolicy}
          aria-pressed={policy === queueDispatchPolicy}
          title={QUEUE_DISPATCH_POLICY_LABELS[policy]}
          aria-label={QUEUE_DISPATCH_POLICY_LABELS[policy]}
          onClick={() => onChangePolicy(policy)}
        >
          {policy === queueDispatchPolicy ? "✓" : "·"}
        </button>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={onRemove}
        title={t("chat.pending.removeFifo")}
        aria-label={t("chat.pending.removeFifo")}
      >
        <span className="codicon codicon-close" aria-hidden="true" />
      </button>
    </div>
  );
}
