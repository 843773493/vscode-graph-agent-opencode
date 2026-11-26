import { failureSummary } from "../../../../shared/core/failurePresentation";
import { t } from "../../../../shared/core/i18n/index.js";
import { useContext, useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { errorMessage } from "../../utils/errorMessage";
import { OverlayRootContext } from "./OverlayRootContext";

interface WarmActionDialogProps {
  open: boolean;
  title: string;
  description?: string;
  inputLabel?: string;
  initialValue?: string;
  inputMaxLength?: number;
  inputMultiline?: boolean;
  confirmText: string;
  danger?: boolean;
  confirmDisabled?: boolean;
  closeOnConfirm?: boolean;
  busy?: boolean;
  children?: ReactNode;
  onClose: () => void;
  onConfirm: (value: string) => Promise<void>;
}

export default function WarmActionDialog({
  open,
  title,
  description,
  inputLabel,
  initialValue = "",
  inputMaxLength = 200,
  inputMultiline = false,
  confirmText,
  danger = false,
  confirmDisabled = false,
  closeOnConfirm = true,
  busy = false,
  children,
  onClose,
  onConfirm,
}: WarmActionDialogProps) {
  const overlayRoot = useContext(OverlayRootContext);
  const [value, setValue] = useState(initialValue);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const pending = submitting || busy;

  useEffect(() => {
    if (!open) {
      return;
    }
    setValue(initialValue);
    setSubmitting(false);
    setError(null);
  }, [initialValue, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open, pending]);

  if (!open) {
    return null;
  }

  const normalizedValue = value.trim();
  const submit = async () => {
    if (pending || confirmDisabled) return;
    if (inputLabel && !normalizedValue) {
      setError(t("dialogs.fieldRequired", inputLabel));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(normalizedValue);
      if (closeOnConfirm) onClose();
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="workspace-dialog-backdrop"
      role="presentation"
      onPointerDown={() => {
        if (!pending) {
          onClose();
        }
      }}
    >
      <form
        className={`workspace-dialog workspace-action-dialog${
          inputMultiline ? " workspace-action-dialog-multiline" : ""
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onPointerDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="workspace-dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="workspace-dialog-icon-button"
            aria-label={t("dialogs.close")}
            disabled={pending}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        {description ? <p className="workspace-action-dialog-description">{description}</p> : null}
        {inputLabel ? (
          <div className="workspace-dialog-grid">
            <label className="workspace-dialog-wide">
              <span>{inputLabel}</span>
              {inputMultiline ? (
                <textarea
                  autoFocus
                  value={value}
                  disabled={pending}
                  maxLength={inputMaxLength}
                  rows={7}
                  onChange={(event) => {
                    setValue(event.target.value);
                    setError(null);
                  }}
                />
              ) : (
                <input
                  autoFocus
                  value={value}
                  disabled={pending}
                  maxLength={inputMaxLength}
                  onChange={(event) => {
                    setValue(event.target.value);
                    setError(null);
                  }}
                />
              )}
            </label>
          </div>
        ) : null}
        {children ? <fieldset className="workspace-dialog-grid" disabled={pending}>{children}</fieldset> : null}
        {error ? <div className="workspace-dialog-error failure-summary" role="alert">{failureSummary(error)}</div> : null}
        <footer className="workspace-dialog-actions">
          <button type="button" disabled={pending} onClick={onClose}>{t("dialogs.cancel")}</button>
          <button
            type="submit"
            className={danger ? "workspace-dialog-danger" : "workspace-dialog-primary"}
            disabled={pending || confirmDisabled || Boolean(inputLabel && !normalizedValue)}
          >
            {pending ? t("dialogs.processing") : confirmText}
          </button>
        </footer>
      </form>
    </div>,
    overlayRoot ?? document.body,
  );
}
