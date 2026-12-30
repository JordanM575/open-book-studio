import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Loader2, Mic, MicOff, Square } from "lucide-react";
import { createPortal } from "react-dom";
import { Button } from "@ai-book-studio/ui/button";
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

interface Props {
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
export function VoiceButton({ onText, onError, onAttempt, disabled = false, voiceStatusRevision = 0,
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
  const ownsSpace = useRef<HTMLButtonElement | null>(null);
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
  const nativeButton = (
      <Button
        ref={buttonRef}
        type="button"
        variant={recording ? "danger" : "outline"}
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
                : "Start dictation"
        }
        disabled={disabled}
        aria-disabled={requesting || undefined}
        aria-describedby={requesting ? permissionStatusId : undefined}
        onBlur={() => { ownsSpace.current = null; }}
        onKeyDown={(event) => {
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
          if (requesting) return;
          if (recording) stop();
          else if (transcribing || cancelling) cancel();
          else if (!buttonPortalTarget || canStartPortaled?.(event.currentTarget) === true) void start();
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
