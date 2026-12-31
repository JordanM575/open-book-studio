import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, Info, TriangleAlert, X } from "lucide-react";

export type NoticeSeverity = "info" | "warning" | "danger";

export interface NoticeAction {
  label: string;
  onClick: () => void;
}

export interface NoticeProps {
  message: string | null;
  onDismiss: () => void;
  /** Defaults to warning so existing callers keep their transient behavior. */
  severity?: NoticeSeverity;
  /** Keep the safest action first. Only the first two actions are shown. */
  actions?: readonly NoticeAction[];
  placement?: "overlay" | "inline";
  /** Only the outside-dialog presentation may return focus to its own prior physical owner. */
  restoreOutsideFocus?: boolean;
}

const severityPresentation = {
  info: { Icon: Info, iconLabel: "Information", iconClassName: "text-primary", role: "status" },
  warning: {
    Icon: TriangleAlert,
    iconLabel: "Warning",
    iconClassName: "text-[var(--foreground)]",
    role: "alert"
  },
  danger: {
    Icon: CircleAlert,
    iconLabel: "Danger",
    iconClassName: "text-destructive-text",
    role: "alert"
  }
} as const;

interface NoticePresentation {
  scope: string;
  message: string | null;
  onDismiss: () => void;
  activeDialog: HTMLElement | null;
}

const NoticePresentationContext = createContext<NoticePresentation | null>(null);

function activeNoticeDialog(node: HTMLElement | null): node is HTMLElement {
  return !!node?.isConnected && node.getAttribute("data-state") === "open" && !node.closest('[aria-hidden="true"]');
}

/** One app-owned warning follows the actual modal layer; this is presentation, never action authority. */
export function NoticePresentationProvider({
  message, onDismiss, children
}: { message: string | null; onDismiss: () => void; children: ReactNode }) {
  const scope = useId();
  const [activeDialog, setActiveDialog] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!message) {
      setActiveDialog(null);
      return;
    }
    const update = () => {
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"][data-state="open"]'));
      const active = dialogs.reverse().find((node) => activeNoticeDialog(node) &&
        Array.from(node.children).some((child) => child instanceof HTMLElement && child.dataset.noticeScope === scope)) ?? null;
      setActiveDialog((current) => current === active ? current : active);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "aria-hidden"] });
    return () => observer.disconnect();
  }, [message, scope]);
  return <NoticePresentationContext.Provider value={{ scope, message, onDismiss, activeDialog }}>{children}</NoticePresentationContext.Provider>;
}

/** The active modal owns the notice as a real child in its focus/dismissal scope, not an external portal. */
export function NoticeDialogSlot() {
  const presentation = useContext(NoticePresentationContext);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  if (!presentation) return null;
  const active = presentation.activeDialog;
  const here = activeNoticeDialog(active) && host?.parentElement === active;
  return <div ref={setHost} data-notice-scope={presentation.scope} className="shrink-0">
    {here ? <Notice message={presentation.message} placement="inline" onDismiss={() => {
      // A focused dismiss/action is about to disappear. Keep focus in this actual modal, without
      // moving it when the author is already using another control.
      if (activeNoticeDialog(active) && host?.contains(document.activeElement)) active.focus({ preventScroll: true });
      presentation.onDismiss();
    }} /> : null}
  </div>;
}

const WIDE_WORKSPACE_NOTICE = "(min-width: 700px)";
const OUTSIDE_NOTICE_OWNER = '[data-testid="chat-panel"],[data-testid="workspace-view"],[data-testid="library-view"]';

/** Non-modal placement; never duplicate a notice inside a modal. */
export function NoticeOutsideDialog({ placement = "overlay" }: { placement?: "overlay" | "inline" | "workspace" }) {
  const presentation = useContext(NoticePresentationContext);
  const [wideWorkspace, setWideWorkspace] = useState(() =>
    placement !== "workspace" || (window.matchMedia?.(WIDE_WORKSPACE_NOTICE).matches ?? true)
  );
  useLayoutEffect(() => {
    if (placement !== "workspace") return;
    const media = window.matchMedia?.(WIDE_WORKSPACE_NOTICE);
    if (!media) return;
    const update = () => setWideWorkspace(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [placement]);
  if (!presentation || activeNoticeDialog(presentation.activeDialog)) return null;
  // Compact workspace navigation must remain usable during a transient refusal.
  // Reuse the bounded in-flow notice instead of covering the bottom action bar.
  const resolved = placement === "workspace" ? (wideWorkspace ? "overlay" : "inline") : placement;
  return <Notice message={presentation.message} onDismiss={presentation.onDismiss} placement={resolved} restoreOutsideFocus />;
}

/** A brief notice; danger notices stay visible until the author acknowledges them. */
export function Notice({
  message,
  onDismiss,
  severity = "warning",
  actions = [],
  placement = "overlay",
  restoreOutsideFocus = false
}: NoticeProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const focusSyncRef = useRef<(() => void) | null>(null);
  const outsideReturn = useRef<{ card: HTMLElement; owner: HTMLElement; target: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    outsideReturn.current = null;
    const card = cardRef.current;
    if (!message || !restoreOutsideFocus || !card) return;
    const owner = card.closest<HTMLElement>(OUTSIDE_NOTICE_OWNER);
    if (!owner?.isConnected) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.relatedTarget;
      if (target instanceof HTMLElement && card.contains(target)) return;
      outsideReturn.current = null;
      if (!(target instanceof HTMLElement) || !target.isConnected || target.ownerDocument !== card.ownerDocument ||
        target.closest(OUTSIDE_NOTICE_OWNER) !== owner || target.tabIndex < 0 || target.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],:disabled')) return;
      if (cardRef.current === card && card.isConnected && card.closest(OUTSIDE_NOTICE_OWNER) === owner &&
        card.contains(card.ownerDocument.activeElement)) outsideReturn.current = { card, owner, target };
    };
    const onFocusOut = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || !card.contains(event.relatedTarget)) outsideReturn.current = null;
    };
    card.addEventListener("focusin", onFocusIn);
    card.addEventListener("focusout", onFocusOut);
    return () => {
      card.removeEventListener("focusin", onFocusIn);
      card.removeEventListener("focusout", onFocusOut);
      outsideReturn.current = null;
    };
  }, [message, restoreOutsideFocus]);
  const dismissOutside = (pressed: HTMLButtonElement) => {
    const receipt = outsideReturn.current;
    outsideReturn.current = null;
    if (restoreOutsideFocus && receipt && receipt.card === cardRef.current &&
      receipt.card.isConnected && receipt.card.contains(pressed) && pressed.isConnected &&
      receipt.card.ownerDocument.activeElement === pressed && receipt.owner.isConnected &&
      receipt.card.closest(OUTSIDE_NOTICE_OWNER) === receipt.owner && receipt.target.isConnected &&
      receipt.target.ownerDocument === receipt.card.ownerDocument &&
      receipt.target.closest(OUTSIDE_NOTICE_OWNER) === receipt.owner && !receipt.card.contains(receipt.target) &&
      receipt.target.tabIndex >= 0 && !receipt.target.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],:disabled')) {
      receipt.target.focus({ preventScroll: true });
    }
    onDismiss();
  };
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!message || severity === "danger" || !card) return;
    let remaining = 9000;
    let startedAt = 0;
    let generation = 0;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const current = () => live && cardRef.current === card && card.isConnected;
    const containsFocus = () => card.contains(card.ownerDocument.activeElement);
    const pause = () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      generation += 1;
      remaining = Math.max(0, remaining - Math.max(0, performance.now() - startedAt));
    };
    const resume = () => {
      if (!current() || timer !== null || containsFocus()) return;
      startedAt = performance.now();
      const ticket = ++generation;
      timer = setTimeout(() => {
        if (!current() || generation !== ticket) return;
        // A focus event at the expiry boundary must be safe even if the timer won the queue.
        if (containsFocus()) { pause(); return; }
        timer = null;
        remaining = 0;
        live = false;
        onDismiss();
      }, remaining);
    };
    const syncFocus = () => {
      if (!current()) return;
      if (containsFocus()) pause();
      else resume();
    };
    const afterFocusOut = () => queueMicrotask(syncFocus);
    // Only actual focus pauses the remaining notice lifetime. Ordinary pointer movement,
    // display changes and movement between controls in this notice do not reset it.
    card.addEventListener("focusin", syncFocus);
    card.addEventListener("focusout", afterFocusOut);
    focusSyncRef.current = syncFocus;
    syncFocus();
    return () => {
      if (focusSyncRef.current === syncFocus) focusSyncRef.current = null;
      live = false;
      pause();
      card.removeEventListener("focusin", syncFocus);
      card.removeEventListener("focusout", afterFocusOut);
    };
  }, [message, onDismiss, severity]);
  // A focused child can be removed during a same-notice commit without a
  // focusout event. Recheck the existing clock's actual focus containment;
  // this neither replaces the clock nor restarts its remaining lifetime.
  useLayoutEffect(() => { focusSyncRef.current?.(); });

  if (!message) return null;

  const { Icon, iconLabel, iconClassName, role } = severityPresentation[severity];
  const visibleActions = actions.slice(0, 2);

  // Override glass-strong's relative position on the card itself so it inherits pointer policy.
  return (
    <div
      ref={cardRef}
      role={role}
      aria-live={severity === "info" ? "polite" : "assertive"}
      data-testid="app-notice"
      className={placement === "inline"
        ? "mx-3 mt-2 flex max-h-[clamp(3.25rem,20dvh,6rem)] shrink-0 items-start gap-2 overflow-hidden rounded-[var(--corner-md)] bg-[var(--secondary)] px-2 py-1"
        : "glass-strong fixed! inset-x-0 bottom-6 z-[60] mx-auto flex w-[calc(100%-2rem)] max-w-[560px] items-start gap-3 rounded-[var(--corner-lg)] py-3 pr-2 pl-4 shadow-[var(--elevation-overlay)]"}
    >
      <Icon
        size={18}
        role="img"
        aria-label={iconLabel}
        className={`mt-0.5 shrink-0 ${iconClassName}`}
      />
      <section aria-label={placement === "inline" ? "Notice message" : undefined}
        tabIndex={placement === "inline" ? 0 : undefined}
        className={placement === "inline" ? "thin-scroll min-w-0 flex-1 self-stretch overflow-y-auto wrap-anywhere" : "min-w-0 flex-1"}>
        <p className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-foreground">
          {message}
        </p>
        {visibleActions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {visibleActions.map((action, index) => (
              <button
                key={action.label}
                type="button"
                onClick={action.onClick}
                className={
                  index === 0
                    ? "rounded-[var(--corner-md)] bg-primary px-2.5 py-1 text-[13px] font-medium text-primary-foreground shadow-[var(--elevation-1)] hover:brightness-100 not-dark:hover:bg-[color-mix(in_srgb,var(--primary)_92%,var(--neutral-1000))] dark:hover:brightness-105"
                    : "rounded-[var(--corner-md)] bg-secondary px-2.5 py-1 text-[13px] font-medium text-secondary-foreground hover:bg-accent"
                }
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </section>
      <button
        type="button"
        onClick={(event) => dismissOutside(event.currentTarget)}
        aria-label="Dismiss"
        className={placement === "inline"
          ? "inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          : "inline-flex size-[24px] shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"}
      >
        <X size={14} />
      </button>
    </div>
  );
}
