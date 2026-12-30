import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Loader2, Mic, MicOff, Square } from "lucide-react";
import { createPortal } from "react-dom";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent } from "@ai-book-studio/ui/dialog";
import { dictationReadiness, useDictation } from "../hooks/use-dictation";
import { voiceReceiptLine } from "../lib/voice-receipt";

/** A local lifecycle reader tied to one mounted native microphone button, not host authority. */
export interface LocalDictationIdleRegistration {
  readonly owner: object;
  readonly button: HTMLButtonElement;
  readonly read: () => boolean;
  /** Current physical registration's non-authorizing local lifecycle read. */
  readonly readLifecycle?: () => boolean;
}

/** One explicit current selection action; its owner rechecks the captured range when chosen. */
export interface DictationSelectionOption {
  readonly kind: "arm" | "disarm";
  readonly apply: () => boolean;
}

interface Props {
  selectionOptionAvailable?: boolean;
  selectionReplaceArmed?: boolean;
  readSelectionOption?: (() => DictationSelectionOption | null) | undefined;
  onText: (text: string) => void;
  onError: (error: Error) => void;
  onAttempt?: () => void;
  disabled?: boolean;
  voiceStatusRevision?: number;
  registerLocalDictationIdle?: ((registration: LocalDictationIdleRegistration) => (() => void)) | undefined;
  onLocalDictationIdleChange?: (() => void) | undefined;
  /** Optional stable workspace header target. Only the button moves; status and receipt stay here. */
  buttonPortalTarget?: HTMLElement | null;
  /** Exact current editor-owned physical admission for a new portaled Start only. */
  canStartPortaled?: ((button: HTMLButtonElement) => boolean) | undefined;
}

type Availability = "checking" | "ready" | "unavailable";
type SuppressedIdleClick = Readonly<{ button: HTMLButtonElement; at: number }>;
type SelectionMenu = Readonly<{ button: HTMLButtonElement; option: DictationSelectionOption }>;
type TouchMenuFocus = { menu: SelectionMenu; release: SuppressedIdleClick; content: HTMLDivElement | null; remove: () => void };

function elapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * The indicator follows the saved selection, not the presence of an unrelated connection. The
 * button can still be pressed when unavailable so its reason is announced through onError.
 *
 * While a transcription is in flight the button is a Stop control: it asks the host to cancel the
 * request, keeps the slot honest, and shows the host's receipt — never a fabricated cost.
 */
export function VoiceButton({ onText, onError, onAttempt, selectionOptionAvailable = false, selectionReplaceArmed = false, readSelectionOption,
  disabled = false, voiceStatusRevision = 0,
  registerLocalDictationIdle, onLocalDictationIdleChange, buttonPortalTarget, canStartPortaled }: Props) {
  const [availability, setAvailability] = useState<Availability>("checking");
  const [reason, setReason] = useState("Checking voice access…");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const registrationOwner = useRef<object | null>(null);
  const notifyIdleRef = useRef(onLocalDictationIdleChange);
  notifyIdleRef.current = onLocalDictationIdleChange;
  const notifyIdle = useCallback(() => {
    try { notifyIdleRef.current?.(); } catch { /* Presentation only. */ }
  }, []);
  const { state, elapsedMs, start, stop, cancel, receipt, readLocalIdle } = useDictation({
    onText, onError, onAttempt, onLocalActivityChange: notifyIdle
  });
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!registerLocalDictationIdle || !button?.isConnected ||
        (buttonPortalTarget && button.parentElement !== buttonPortalTarget)) return;
    const owner = Object.freeze({});
    registrationOwner.current = owner;
    const readLifecycle = (): boolean => {
      if (registrationOwner.current !== owner) return false;
      if (buttonRef.current !== button || !button.isConnected) {
        registrationOwner.current = null; // Observed physical disappearance cannot ABA into authority.
        return false;
      }
      return readLocalIdle() && !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
        button.getAttribute("aria-label") === "Start dictation" && button.getAttribute("aria-pressed") === "false" &&
        !button.closest("[hidden],[inert]");
    };
    // Only the accepted modal's non-authorizing phase observation may omit
    // aria-hidden. New Start always uses the original full visible semantics.
    const read = (): boolean => {
      return readLifecycle() && !button.closest("[aria-hidden=true]");
    };
    let unregister: (() => void) | undefined;
    try { unregister = registerLocalDictationIdle(Object.freeze({ owner, button, read, readLifecycle })); }
    catch { registrationOwner.current = null; }
    notifyIdle();
    return () => {
      if (registrationOwner.current === owner) registrationOwner.current = null;
      try { unregister?.(); } catch { /* Presentation only. */ }
      notifyIdle();
    };
  }, [registerLocalDictationIdle, readLocalIdle, notifyIdle, buttonPortalTarget]);
  // The synchronous lifecycle transition can precede the native button's committed semantics.
  // Recheck after paint ownership commits; the workspace itself deduplicates equal availability.
  useLayoutEffect(() => { notifyIdle(); });
  const permissionStatusId = useId();
  const selectionHintId = useId();
  const ownsSpace = useRef<HTMLButtonElement | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenu | null>(null);
  const selectionMenuRef = useRef<SelectionMenu | null>(null);
  const selectionMenuContent = useRef<HTMLDivElement>(null);
  const touchContext = useRef<{ button: HTMLButtonElement; pointerId: number; x: number; y: number; at: number; option: DictationSelectionOption | null; cancelled: boolean; secondary: boolean; trusted: boolean } | null>(null);
  const suppressIdleClick = useRef<SuppressedIdleClick | null>(null);
  const touchMenuFocus = useRef<TouchMenuFocus | null>(null);
  const retireTouchMenuFocus = useCallback(() => {
    const pending = touchMenuFocus.current;
    touchMenuFocus.current = null;
    pending?.remove();
  }, []);
  useLayoutEffect(() => retireTouchMenuFocus, [retireTouchMenuFocus]);
  const bindNativeButton = useCallback((button: HTMLButtonElement | null) => {
    if (buttonRef.current !== button) retireTouchMenuFocus();
    buttonRef.current = button;
  }, [retireTouchMenuFocus]);
  const bindSelectionMenuContent = useCallback((content: HTMLDivElement | null) => {
    const pending = touchMenuFocus.current;
    if (pending) {
      if (pending.content && pending.content !== content) retireTouchMenuFocus();
      else if (content) pending.content = content;
    }
    selectionMenuContent.current = content;
  }, [retireTouchMenuFocus]);
  const closeSelectionMenu = useCallback(() => {
    retireTouchMenuFocus();
    selectionMenuRef.current = null;
    setSelectionMenu(null);
  }, [retireTouchMenuFocus]);
  const contextLifecycle = useRef<{ state: typeof state; disabled: boolean; target: typeof buttonPortalTarget } | null>(null);
  useLayoutEffect(() => {
    const previous = contextLifecycle.current;
    contextLifecycle.current = { state, disabled, target: buttonPortalTarget };
    if (previous && previous.state === state && previous.disabled === disabled && previous.target === buttonPortalTarget) return;
    const button = buttonRef.current;
    const touch = touchContext.current;
    if (touch && button && button.isConnected && touch.button === button) touch.cancelled = true;
    else touchContext.current = null;
    if (suppressIdleClick.current?.button !== button || !button?.isConnected) suppressIdleClick.current = null;
    closeSelectionMenu();
  }, [state, disabled, buttonPortalTarget, closeSelectionMenu]);
  // Native Space activates on release. Its keydown only authorizes the committed phase it began in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: phase, disabled and native portal target transitions retire a pending Space gesture
  useLayoutEffect(() => {
    ownsSpace.current = null;
  }, [state, disabled, buttonPortalTarget]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: voiceStatusRevision triggers a fresh local settings check after the author changes Voice settings
  useEffect(() => {
    let live = true;
    setAvailability("checking");
    setReason("Checking voice access…");
    void dictationReadiness()
      .then((result) => {
        if (!live) return;
        setAvailability(result.available ? "ready" : "unavailable");
        setReason(result.reason);
      });
    return () => {
      live = false;
    };
  }, [voiceStatusRevision]);

  const recording = state === "recording";
  const transcribing = state === "transcribing";
  const cancelling = state === "cancelling";
  const requesting = state === "requesting";
  const unavailable = availability !== "ready" || disabled;
  const contextCurrent = (button: HTMLButtonElement) => state === "idle" && !disabled && readLocalIdle() &&
    buttonRef.current === button && button.isConnected && (!buttonPortalTarget || canStartPortaled?.(button) === true);
  const openSelectionMenu = (button: HTMLButtonElement, option: DictationSelectionOption | null | undefined, release?: SuppressedIdleClick): boolean => {
    if (!option || !contextCurrent(button) || selectionMenuRef.current) return false;
    retireTouchMenuFocus();
    const menu = { button, option };
    selectionMenuRef.current = menu;
    // The browser may focus the exact touch opener again after the nonmodal
    // menu auto-focuses, before the already-suppressed compatibility click.
    // This presentation-only allowance belongs to one admitted native release.
    if (release && release.button === button && suppressIdleClick.current === release) {
      const doc = button.ownerDocument;
      const pending: TouchMenuFocus = {
        menu, release, content: null,
        remove: () => {
          doc.removeEventListener("pointerdown", newInput, true);
          doc.removeEventListener("keydown", newInput, true);
        }
      };
      function newInput() {
        if (touchMenuFocus.current === pending) retireTouchMenuFocus();
      }
      touchMenuFocus.current = pending;
      doc.addEventListener("pointerdown", newInput, true);
      doc.addEventListener("keydown", newInput, true);
    }
    setSelectionMenu(menu);
    return true;
  };
  const nativeButton = (
      <Button
        ref={bindNativeButton}
        type="button"
        variant={recording ? "danger" : state === "idle" && selectionReplaceArmed ? "primary" : "outline"}
        size="icon"
        className="size-11 shrink-0"
        aria-label={recording ? "Stop dictation" : transcribing || cancelling ? "Stop transcription" : "Start dictation"}
        aria-pressed={recording}
        title={
          unavailable && !recording
            ? reason
            : recording
              ? "Stop and transcribe"
              : transcribing || cancelling
                ? "Stop the transcription request"
                : selectionOptionAvailable ? "Start dictation; hold or open context menu for selection options" : "Start dictation"
        }
        disabled={disabled}
        aria-disabled={requesting || undefined}
        aria-describedby={requesting ? permissionStatusId : state === "idle" && selectionOptionAvailable ? selectionHintId : undefined}
        data-dictation-replace-armed={selectionReplaceArmed ? "true" : undefined}
        onBlur={() => { ownsSpace.current = null; if (touchContext.current) touchContext.current.cancelled = true; }}
        onPointerDown={(event) => {
          retireTouchMenuFocus();
          const previous = touchContext.current;
          if (!event.isPrimary) {
            if (previous?.button === event.currentTarget) previous.cancelled = true;
            return;
          }
          touchContext.current = null;
          suppressIdleClick.current = null;
          if (event.pointerType !== "touch" || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const current = contextCurrent(event.currentTarget);
          if (current && !selectionOptionAvailable) return;
          const option = current ? readSelectionOption?.() ?? null : null;
          // An idle-ineligible or active touch must not become a new Start when the phase
          // changes before release. Active Stop still takes priority in the native click.
          touchContext.current = { button: event.currentTarget, pointerId: event.pointerId,
            x: event.clientX, y: event.clientY, at: event.timeStamp, option, cancelled: !current, secondary: false,
            trusted: event.nativeEvent.isTrusted };
        }}
        onPointerMove={(event) => {
          const touch = touchContext.current;
          if (touch && (touch.pointerId !== event.pointerId || Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 8)) touch.cancelled = true;
        }}
        onPointerCancel={(event) => {
          const touch = touchContext.current;
          if (touch?.button === event.currentTarget && touch.pointerId === event.pointerId) {
            touch.cancelled = true;
            suppressIdleClick.current = { button: event.currentTarget, at: event.timeStamp };
          }
        }}
        onPointerUp={(event) => {
          const touch = touchContext.current;
          if (!touch || touch.button !== event.currentTarget || touch.pointerId !== event.pointerId) return;
          touchContext.current = null;
          const duration = event.timeStamp - touch.at;
          const cancelled = touch.cancelled || !event.isPrimary || event.pointerType !== "touch" ||
            Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 8 || !Number.isFinite(duration) || duration < 0;
          if (!cancelled && !touch.secondary && duration < 500) return;
          // Keep the retired matching gesture even if release precedes an idle transition.
          const release = { button: event.currentTarget, at: event.timeStamp };
          suppressIdleClick.current = release;
          if (state !== "idle") return;
          if (!cancelled && (touch.secondary || duration >= 500) &&
              !openSelectionMenu(event.currentTarget, touch.option, touch.trusted && event.nativeEvent.isTrusted ? release : undefined))
            onError(new Error("The manuscript or selection changed. Select the passage and try again."));
        }}
        onContextMenu={(event) => {
          const captured = touchContext.current;
          if (captured?.button === event.currentTarget) {
            // Mobile browsers can dispatch native contextmenu before pointerup. Retain the exact down receipt.
            event.preventDefault();
            captured.secondary = true;
            return;
          }
          const suppressed = suppressIdleClick.current;
          if (selectionMenuRef.current?.button === event.currentTarget || suppressed?.button === event.currentTarget &&
              event.timeStamp >= suppressed.at && event.timeStamp - suppressed.at <= 1000) { event.preventDefault(); return; }
          if (contextCurrent(event.currentTarget) && openSelectionMenu(event.currentTarget, readSelectionOption?.())) event.preventDefault();
        }}
        onKeyDown={(event) => {
          retireTouchMenuFocus();
          const activation = event.key === "ContextMenu" || event.key === "F10" && event.shiftKey || event.key === " " || event.key === "Enter";
          if (!event.repeat && activation && (recording || transcribing || cancelling || contextCurrent(event.currentTarget))) {
            touchContext.current = null;
            suppressIdleClick.current = null;
          }
          if (!event.repeat && (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) &&
              contextCurrent(event.currentTarget) && openSelectionMenu(event.currentTarget, readSelectionOption?.())) {
            ownsSpace.current = null;
            event.preventDefault();
            return;
          }
          if ((event.key === " " || event.key === "Enter") && !recording && !transcribing && !cancelling &&
              buttonPortalTarget && canStartPortaled?.(event.currentTarget) !== true) {
            ownsSpace.current = null;
            event.preventDefault();
            return;
          }
          if (event.key === "Enter" && (requesting || event.repeat)) event.preventDefault();
          if (event.key !== " ") return;
          if (requesting) event.preventDefault();
          if (!event.repeat) ownsSpace.current = !requesting && !disabled ? event.currentTarget : null;
        }}
        onKeyUp={(event) => {
          if (event.key !== " ") return;
          if (ownsSpace.current !== event.currentTarget) event.preventDefault();
          ownsSpace.current = null;
        }}
        onClick={(event) => {
          retireTouchMenuFocus();
          if (requesting) return;
          if (recording) stop();
          else if (transcribing || cancelling) cancel();
          else {
            const suppressed = suppressIdleClick.current;
            const captured = touchContext.current;
            suppressIdleClick.current = null;
            touchContext.current = null;
            if (selectionMenuRef.current || captured?.button === event.currentTarget &&
                (captured.cancelled || captured.secondary || event.timeStamp - captured.at >= 500) || suppressed?.button === event.currentTarget &&
                Number.isFinite(event.timeStamp - suppressed.at) && event.timeStamp >= suppressed.at && event.timeStamp - suppressed.at <= 1000) return;
            if (!buttonPortalTarget || canStartPortaled?.(event.currentTarget) === true) void start();
          }
        }}
      >
        {requesting ? (
          <Loader2 size={17} className="animate-spin" />
        ) : recording ? (
          <Square size={15} />
        ) : transcribing || cancelling ? (
          cancelling ? <Loader2 size={17} className="animate-spin" /> : <Square size={15} />
        ) : unavailable ? (
          <MicOff size={17} />
        ) : (
          <Mic size={17} />
        )}
      </Button>
  );
  return (
    <span className={`inline-flex min-w-0 items-center gap-2 ${!buttonPortalTarget || requesting || recording || transcribing || cancelling || receipt ? "manuscript-voice-inline-visible" : ""}`}>
      {buttonPortalTarget ? createPortal(nativeButton, buttonPortalTarget) : nativeButton}
      <span id={selectionHintId} className="sr-only">{selectionReplaceArmed ? "Next dictation is set to replace the selected words. Hold or open the context menu to cancel." :
        selectionOptionAvailable ? "Hold the microphone or open its context menu for selection options." : ""}</span>
      <Dialog modal={false} open={selectionMenu !== null} onOpenChange={(open) => { if (!open) closeSelectionMenu(); }}>
        {selectionMenu ? <DialogContent ref={bindSelectionMenuContent} title="Dictation options" description="A regular microphone tap keeps selected words unless replacement is explicitly armed."
          className="w-[320px] p-3 [&_[data-slot=dialog-heading-row]>button]:min-h-11 [&_[data-slot=dialog-heading-row]>button]:min-w-11" data-testid="dictation-selection-menu"
          onFocusOutside={(event) => {
            const pending = touchMenuFocus.current;
            if (!pending || pending.menu !== selectionMenu) return;
            // One use, even when the outside focus is refused. Fresh input,
            // menu close and every lifecycle change already retire this receipt.
            retireTouchMenuFocus();
            const original = event.detail.originalEvent;
            const button = selectionMenu.button, content = selectionMenuContent.current;
            const previous = original.relatedTarget, doc = button.ownerDocument;
            const elapsed = original.timeStamp - pending.release.at;
            if (event.defaultPrevented || !original.isTrusted || original.type !== "focusin" ||
                original.target !== button || doc.activeElement !== button || pending.release.button !== button ||
                suppressIdleClick.current !== pending.release || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 1000 ||
                selectionMenuRef.current !== selectionMenu || !contextCurrent(button) || !content?.isConnected ||
                pending.content !== content || content.ownerDocument !== doc || doc.querySelectorAll('[data-testid="dictation-selection-menu"]').length !== 1 ||
                doc.querySelector('[data-testid="dictation-selection-menu"]') !== content ||
                !(previous instanceof HTMLElement) || !previous.isConnected || previous.ownerDocument !== doc ||
                !content.contains(previous) || previous.tabIndex < 0 || previous.matches(':disabled,[aria-disabled="true"]') ||
                previous.closest('[hidden],[inert],[aria-hidden="true"]')) return;
            // Prevent only this exact trailing focus event's dismissal. Restore
            // the actual element the menu had focused, never a new or guessed one.
            event.preventDefault();
            try { previous.focus({ preventScroll: true }); } catch {
              if (selectionMenuRef.current === selectionMenu) closeSelectionMenu();
              return;
            }
            if (selectionMenuRef.current === selectionMenu &&
                (doc.activeElement !== previous || selectionMenuContent.current !== content ||
                  !content.isConnected || !content.contains(previous) || !contextCurrent(button)))
              closeSelectionMenu();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const button = selectionMenu.button, landed = button.ownerDocument.activeElement;
            if (buttonRef.current === button && button.isConnected && (!buttonPortalTarget || button.parentElement === buttonPortalTarget) &&
                (!landed || landed === button.ownerDocument.body || event.currentTarget instanceof Node && event.currentTarget.contains(landed))) button.focus({ preventScroll: true });
          }}>
          <Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal text-left" data-testid="dictation-selection-action"
            onClick={() => {
              if (selectionMenuRef.current !== selectionMenu || !contextCurrent(selectionMenu.button) || !selectionMenu.option.apply())
                onError(new Error("The manuscript or selection changed. Select the passage and try again."));
              closeSelectionMenu();
            }}>
            {selectionMenu.option.kind === "arm" ? "Replace selected words with next dictation" : "Cancel selected-word replacement"}
          </Button>
        </DialogContent> : null}
      </Dialog>
      <span
        id={permissionStatusId}
        role="status"
        aria-live="polite"
        className={requesting ? "whitespace-normal text-(length:--text-caption-size) text-muted-foreground" : "sr-only"}
      >
        {requesting ? "Requesting microphone access…" : null}
      </span>
      {recording ? (
        <span className="tabular text-(length:--text-caption-size) text-muted-foreground" role="status">
          {elapsed(elapsedMs)}
        </span>
      ) : transcribing ? (
        <span className="text-(length:--text-caption-size) text-muted-foreground" role="status">
          Transcribing…
        </span>
      ) : cancelling ? (
        <span className="text-(length:--text-caption-size) text-muted-foreground" role="status">
          Stopping…
        </span>
      ) : null}
      {receipt ? (
        <span className="max-w-64 text-(length:--text-caption-size) text-muted-foreground" role="status" data-testid="voice-receipt">
          {voiceReceiptLine(receipt)}
        </span>
      ) : null}
    </span>
  );
}
