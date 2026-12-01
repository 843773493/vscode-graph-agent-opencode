import { useEffect, useId, useRef, useState, type ComponentPropsWithoutRef } from "react";
import AnchoredOverlay from "./AnchoredOverlay";

/** 产品按钮保持原生语义，提示沿所属产品浮层根挂载。 */
export default function TooltipButton({ tooltip, ...button }: ComponentPropsWithoutRef<"button"> & { tooltip?: string }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const focus = useRef(false);
  const hovering = useRef(false);
  const [open, setOpen] = useState(false);
  const id = useId();

  const close = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  const leave = () => {
    clearTimeout(timer.current);
    if (!focus.current) timer.current = setTimeout(() => setOpen(false), 120);
  };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open || !tooltip) return;
    const owner = anchor.current!.ownerDocument;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
        if (event.composedPath().includes(anchor.current!)) {
          event.preventDefault();
          event.stopPropagation();
        }
        close();
      }
    };
    owner.addEventListener("keydown", keyboard, true);
    return () => owner.removeEventListener("keydown", keyboard, true);
  }, [open, tooltip]);

  return <>
    <button {...button} ref={anchor}
      aria-describedby={open && tooltip ? [button["aria-describedby"], id].filter(Boolean).join(" ") : button["aria-describedby"]}
      onPointerEnter={event => {
        button.onPointerEnter?.(event);
        if (event.pointerType === "touch" || !tooltip) return;
        hovering.current = true;
        clearTimeout(timer.current);
        if (!open) timer.current = setTimeout(() => setOpen(true), 350);
      }}
      onPointerLeave={event => {
        button.onPointerLeave?.(event);
        hovering.current = false;
        leave();
      }}
      onFocus={event => {
        button.onFocus?.(event);
        if (!event.currentTarget.matches(":focus-visible") || !tooltip) return;
        focus.current = true;
        clearTimeout(timer.current);
        setOpen(true);
      }}
      onBlur={event => {
        button.onBlur?.(event);
        focus.current = false;
        if (!hovering.current) close();
      }}
      onPointerDown={event => { close(); button.onPointerDown?.(event); }}
      onClick={event => { close(); button.onClick?.(event); }}
    />
    <AnchoredOverlay anchorRef={anchor} open={open && Boolean(tooltip)} placement="bottom"
      offset={0} dismissible={false} onClose={close}>
      <div className="product-tooltip" role="tooltip" id={id}
        onPointerEnter={() => { hovering.current = true; clearTimeout(timer.current); }}
        onPointerLeave={() => { hovering.current = false; leave(); }}>
        {tooltip}
      </div>
    </AnchoredOverlay>
  </>;
}
