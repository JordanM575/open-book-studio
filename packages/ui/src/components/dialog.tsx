import { useLayoutEffect, useRef, useState, type ComponentProps, type FocusEvent, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "#lib/utils";
import { NoticeDialogSlot } from "./notice";

/*
 * shadcn/ui's Dialog parts on Liquid Glass (D-185). DialogContent keeps the studio's shape: a
 * required title, an optional description and footer, a glass sheet over the scrim, and a close
 * button labelled "Close" that the smoke run and the dialog helpers look for.
 */
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogPortal = DialogPrimitive.Portal;

export function DialogOverlay({ className, ...props }: ComponentProps<typeof DialogPrimitive.Overlay>) {
  return <DialogPrimitive.Overlay data-slot="dialog-overlay" className={cn("scrim z-40", className)} {...props} />;
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "text-(length:--text-title-2-size) leading-[var(--text-title-2-leading)] font-semibold tracking-[-0.2px]",
        className
      )}
      {...props}
    />
  );
}

export function DialogDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("space-y-1.5", className)} {...props} />;
}

/**
 * Reads which element had focus during the dialog's first render. Rendering happens before React
 * commits the dialog, so a field with `autoFocus` inside it has not taken focus yet (QA E3).
 */
function OpenerProbe({ onOpener }: { onOpener: (element: Element | null) => void }) {
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  useLayoutEffect(() => onOpener(opener), [opener, onOpener]);
  return null;
}

/**
 * Native focus may reveal only a caret or nearest edge of a control. A compact
 * dialog can reveal a whole fitting native target, by moving only its own
 * current scroll body. This does not move focus or replace the outer fallback.
 */
function revealCompactBodyFocus(body: HTMLDivElement, target: HTMLElement, dialog: HTMLElement): void {
  const view = body.ownerDocument.defaultView;
  if (!view || typeof view.matchMedia !== "function" || !view.matchMedia("(max-height: 480px), (max-width: 360px)").matches ||
    !body.isConnected || !target.isConnected || !dialog.isConnected || body.parentElement !== dialog || !dialog.matches('[data-slot="dialog-content"][data-state="open"]') ||
    !dialog.parentElement?.matches('[data-slot="dialog-safe-frame"]') ||
    !body.matches('[data-slot="dialog-scroll-body"]') || !body.contains(target) ||
    target.closest('[data-slot="dialog-content"]') !== dialog || body.ownerDocument.activeElement !== target ||
    !target.matches(":focus-visible") || target.tabIndex < 0 ||
    !target.matches("button, textarea, input, select") || target.matches(":disabled,[aria-disabled=true]") ||
    target.closest('[hidden],[inert],[aria-hidden="true"]')) return;
  const style = view.getComputedStyle(body);
  if ((style.overflowY !== "auto" && style.overflowY !== "scroll") || style.scrollBehavior !== "auto") return;
  const r = target.getBoundingClientRect();
  const b = body.getBoundingClientRect();
  const d = dialog.getBoundingClientRect();
  const left = b.left + body.clientLeft, top = b.top + body.clientTop;
  const right = left + body.clientWidth, bottom = top + body.clientHeight;
  const now = body.scrollTop, maximum = body.scrollHeight - body.clientHeight;
  if (![r.left, r.right, r.top, r.bottom, r.width, r.height, d.left, d.right, d.top, d.bottom, left, top, right, bottom, now, maximum].every(Number.isFinite) ||
    r.width < 44 || r.height < 44 || r.width > body.clientWidth || r.height > body.clientHeight ||
    r.left < left || r.right > right || left < d.left || right > d.right || top < d.top || bottom > d.bottom || left < 0 || top < 0 || right > view.innerWidth || bottom > view.innerHeight || now < 0 || now > maximum) return;

  // An intervening clipping/transforming owner may not be repaired by moving
  // this body. Leave it and the ordinary outer scroll route unchanged.
  let outsideDialog = false;
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const s = view.getComputedStyle(node);
    if (s.visibility !== "visible" || s.display === "none" || Number(s.opacity) !== 1 ||
      [s.clipPath, s.maskImage, s.rotate, s.scale, s.transform, s.translate].some(value => value && value !== "none")) return;
    if (node !== target && node !== body && node !== dialog) {
      const a = node.getBoundingClientRect(), x = a.left + node.clientLeft, y = a.top + node.clientTop;
      const checked = outsideDialog ? { left, top, right, bottom } : r;
      if (![x, y, node.clientWidth, node.clientHeight].every(Number.isFinite) ||
        (s.overflowX !== "visible" && (checked.left < x || checked.right > x + node.clientWidth)) ||
        (s.overflowY !== "visible" && (checked.top < y || checked.bottom > y + node.clientHeight))) return;
    }
    if (node === dialog) outsideDialog = true;
  }

  const delta = r.bottom > bottom ? Math.ceil(r.bottom - bottom) : r.top < top ? Math.floor(r.top - top) : 0;
  const next = now + delta;
  if (delta === 0 || next < 0 || next > maximum || r.top - delta < top || r.bottom - delta > bottom) return;
  // scrollTop is deliberately immediate and body-local; no smooth scroll,
  // focus retarget, click replay, outer scroll or retry.
  body.scrollTop = next;
}

export function DialogContent({
  className,
  children,
  title,
  description,
  footer,
  onOpenAutoFocus,
  onCloseAutoFocus,
  closeDisabled = false,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & { title: string; description?: ReactNode; footer?: ReactNode; closeDisabled?: boolean }) {
  // The control that opened the dialog. The studio opens dialogs from plain buttons rather than a
  // DialogTrigger, so Radix has nothing to return focus to; closing goes back here instead of the page.
  // It is read each time the dialog opens, because a workspace keeps its dialogs mounted while closed.
  const opener = useRef<Element | null>(null);
  const rememberOpener = useRef((element: Element | null) => {
    opener.current = element === document.body ? null : element;
  }).current;
  const pendingReveal = useRef<{ view: Window; handle: number } | null>(null);
  const cancelReveal = () => {
    const pending = pendingReveal.current;
    pendingReveal.current = null;
    if (pending) pending.view.cancelAnimationFrame(pending.handle);
  };
  useLayoutEffect(() => () => {
    const pending = pendingReveal.current;
    pendingReveal.current = null;
    if (pending) pending.view.cancelAnimationFrame(pending.handle);
  }, []);
  const queueReveal = (event: FocusEvent<HTMLDivElement>) => {
    cancelReveal();
    const body = event.currentTarget, target = event.target, view = body.ownerDocument.defaultView, dialog = body.parentElement;
    if (!view || typeof view.matchMedia !== "function" || !dialog?.matches('[data-slot="dialog-content"][data-state="open"]') || !(target instanceof HTMLElement) || target === body || !body.contains(target) ||
      !view.matchMedia("(max-height: 480px), (max-width: 360px)").matches) return;
    const receipt = { view, handle: 0 };
    pendingReveal.current = receipt;
    receipt.handle = view.requestAnimationFrame(() => {
      if (pendingReveal.current !== receipt) return;
      pendingReveal.current = null;
      revealCompactBodyFocus(body, target, dialog);
    });
  };
  return (
    <DialogPortal>
      <DialogOverlay />
      {/* The portal is outside #root, so it needs its own safe-area rectangle. The frame
          leaves outside presses to the scrim, while the content retains Radix focus ownership. */}
      <div data-slot="dialog-safe-frame" className="dialog-safe-frame pointer-events-none fixed z-50 flex items-center justify-center">
        <DialogPrimitive.Content
          data-slot="dialog-content"
          className={cn(
            "glass-dialog pointer-events-auto relative flex min-h-0 min-w-0 max-h-full w-[512px] max-w-full flex-col overflow-hidden rounded-[var(--corner-2xl)] p-[var(--space-6)]",
            className
          )}
          {...props}
          onOpenAutoFocus={(event) => {
            // A fallback for an opener the probe could not see; an autoFocus field may already hold focus.
            if (opener.current === null || opener.current === document.body) opener.current = document.activeElement;
            onOpenAutoFocus?.(event);
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            if (event.defaultPrevented) return;
            const target = opener.current;
            const closing = event.currentTarget;
            // Radix returns focus to a DialogTrigger itself. Only when there is none does focus fall to
            // the page, and only then does it go back to the opener. A closing dialog can still be the
            // active element when this callback runs, so treat its own subtree as no landing.
            window.setTimeout(() => {
              const landed = document.activeElement;
              const insideClosing = closing instanceof Node && landed !== null && closing.contains(landed);
              if (landed !== null && landed !== document.body && landed.isConnected && !insideClosing) return;
              if (target instanceof HTMLElement && target.isConnected && target !== document.body) target.focus();
            }, 0);
          }}
        >
          <OpenerProbe onOpener={rememberOpener} />
          <div data-slot="dialog-heading-row" className="flex items-start justify-between gap-4">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              {description ? <DialogDescription>{description}</DialogDescription> : null}
            </DialogHeader>
            <DialogPrimitive.Close
              className={cn("inline-flex shrink-0 items-center justify-center rounded-full p-1.5 text-muted-foreground transition-colors duration-[var(--duration-fast)] hover:bg-accent hover:text-foreground", closeDisabled && "disabled:opacity-40")}
              aria-label="Close"
              disabled={closeDisabled}
            >
              <X size={16} />
            </DialogPrimitive.Close>
          </div>
          <div
            data-slot="dialog-scroll-body"
            className="thin-scroll mt-5 min-h-0 flex-1 overflow-y-auto"
            onFocusCapture={queueReveal}
            onBlurCapture={cancelReveal}
            onWheelCapture={cancelReveal}
            onPointerDownCapture={cancelReveal}
            onKeyDownCapture={cancelReveal}
          >{children}</div>
          {footer ? <div data-slot="dialog-footer-frame" className="mt-4 shrink-0 border-t border-border pt-4">{footer}</div> : null}
          <NoticeDialogSlot />
        </DialogPrimitive.Content>
      </div>
    </DialogPortal>
  );
}

export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("mt-6 flex items-center justify-end gap-2", className)} {...props} />;
}
