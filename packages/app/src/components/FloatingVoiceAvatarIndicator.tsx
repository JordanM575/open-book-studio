import { useId, type ReactElement } from "react";
import { Bot } from "lucide-react";
import { Button } from "@ai-book-studio/ui/button";
import { checkedVoiceAvatarRect, type FloatingVoiceAvatarPlacementResult,
  type VoiceAvatarStopRole } from "../lib/floating-voice-placement";
import type { FloatingListeningReceipt, FloatingTurnReceipt } from "./FloatingHandsFreeSurface";

export type VoiceAvatarMode = "trusted-discuss" | "legacy-reading-actions";
type MeasuredOwner = {
  /** Supplied by the same retained controller; identity only, not activation authority. */
  readonly owner: object;
  /** The owner rotates this on content/controls/viewport changes before remeasurement. */
  readonly layoutRevision: object;
};

export type VoiceAvatarState =
  | { readonly kind: "absent" }
  | { readonly kind: "unconfirmed" }
  | (MeasuredOwner & { readonly kind: "idle" })
  | (MeasuredOwner & {
      readonly kind: "active";
      readonly status: { readonly text: string; readonly failure?: boolean | undefined };
      readonly listening: FloatingListeningReceipt;
      readonly turn: FloatingTurnReceipt;
      readonly retainedWords: boolean;
      readonly detailsRequired: boolean;
    });

export interface VoiceAvatarMeasurement extends MeasuredOwner {
  readonly placement: FloatingVoiceAvatarPlacementResult;
}

interface Props {
  /** Never present the legacy auto-Edit owner as trusted Hands-free Discuss. */
  mode: VoiceAvatarMode;
  state: VoiceAvatarState;
  measurement: VoiceAvatarMeasurement | null;
  /** Explicit open state belongs to the already retained controller. */
  detailsOpen: boolean;
  /** True only for a separate same-owner conversation layer; never opens it here. */
  externalLayerOpen?: boolean | undefined;
  retainedDraft?: boolean | undefined;
  onOpenDetails: (owner: object) => void;
  /** Same owner, controlled draft/details; active exact status and Stop remain available here. */
  checkedDetails: ReactElement;
  /**
   * Same owner with the checked dedicated/no-fit presentation. For admitted idle this may be the
   * current More launcher; required/active fallback must retain exact Stop/status and respect the
   * existing modal stack. Not an in-flow bar. The caller owns fallback geometry and focus.
   */
  checkedFallback: ReactElement;
}

// Match the ordinary outline controls, but keep the fixed FAB surface opaque over its underlay.
const avatarTarget = "titlebar-no-drag pointer-events-auto h-[var(--touch-target)] w-[var(--touch-target)] min-h-11 min-w-11 shrink-0 rounded-[var(--corner-full)] border border-border bg-card text-foreground hover:bg-secondary p-0 shadow-[var(--elevation-2)]";
const stopTarget = "pointer-events-auto min-h-11 min-w-11 h-auto whitespace-normal py-2";

function usableRect(measurement: VoiceAvatarMeasurement | null, state: Extract<VoiceAvatarState, { kind: "idle" | "active" }>) {
  if (!measurement || measurement.owner !== state.owner || measurement.layoutRevision !== state.layoutRevision) return null;
  const stops: VoiceAvatarStopRole[] = [];
  let statusCount = 0;
  if (state.kind === "active") {
    statusCount++;
    if (state.listening.kind !== "none") stops.push("listening");
    if (state.turn.kind !== "none" && state.turn.kind !== "awaiting-acknowledgement" && state.turn.kind !== "start-unconfirmed") stops.push("turn");
    if (state.listening.kind === "stop-unconfirmed") statusCount++;
    if (state.turn.kind === "stop-unconfirmed" || state.turn.kind === "awaiting-acknowledgement" || state.turn.kind === "start-unconfirmed") statusCount++;
  }
  const presentation = state.kind === "idle" ? "idle-avatar" : stops.length ? "active-avatar" : "active-status-only";
  return checkedVoiceAvatarRect(measurement.placement, presentation, statusCount, stops);
}

/**
 * A fixed avatar indicator, presentation only. No effect, portal, capture, startup, timer, send,
 * automatic speech or focus trap. Mount at the existing viewport-level overlay host outside
 * transformed ancestors; the adapter must measure from actual safe-area and visualViewport
 * coordinates against protected controls, prose and current modal ownership. Avatar-only
 * measurement uses placeFloatingVoiceAvatar; active with no visible Stop uses
 * placeFloatingVoiceAvatarStatus. When Stop is visible, use placeFloatingVoiceAvatarActive:
 * measured full content, actual avatar, each visible status and each eligible 44px Stop role.
 * The component rechecks role/count, bounds and safe rect against the rendered state.
 *
 * A stale owner/layout measurement or no-fit selects the supplied checked fallback. The adapter
 * retains every receipt/draft and must verify the real painted bounds, center hits, keyboard
 * focus and safe fallback/return on resize. This component never names a new host turn or
 * transfers ownership; it is not evidence that an existing owner has been wired.
 */
export function FloatingVoiceAvatarIndicator({
  mode, state, measurement, detailsOpen, externalLayerOpen, retainedDraft, onOpenDetails, checkedDetails, checkedFallback
}: Props) {
  const statusId = useId();
  const listeningFailureId = useId();
  const turnFailureId = useId();
  if (state.kind === "absent") return null;
  if (state.kind === "unconfirmed") return checkedFallback;
  if (!state.owner || typeof state.owner !== "object" ||
      !state.layoutRevision || typeof state.layoutRevision !== "object") return checkedFallback;
  if (detailsOpen || (state.kind === "active" && (state.retainedWords || state.detailsRequired))) return checkedDetails;
  const rect = usableRect(measurement, state);
  if (!rect) return checkedFallback;

  const label = externalLayerOpen ? "Focus conversation" : retainedDraft ? "Open conversation, draft retained" :
    mode === "trusted-discuss" ? "Open Hands-free Discuss" : "Open Reading & quick actions";
  const active = state.kind === "active" ? state : null;
  const open = () => onOpenDetails(state.owner);
  const stopListening = () => {
    if (active?.listening.kind === "stop-ready") active.listening.stop();
    else if (active?.listening.kind === "stop-unconfirmed") active.listening.retryStop();
  };
  const stopTurn = () => {
    if (active?.turn.kind === "acknowledged") active.turn.stop();
    else if (active?.turn.kind === "stop-unconfirmed") active.turn.retryStop();
  };

  return (
    <aside aria-label={mode === "trusted-discuss" ? "Hands-free Discuss" : "Reading & quick actions"}
      data-testid="floating-voice-avatar" data-voice-mode={mode}
      data-voice-presentation={externalLayerOpen ? "conversation-launcher" : state.kind}
      className="pointer-events-none z-30 flex items-start gap-[var(--space-2)]"
      style={{ position: "fixed", zIndex: 30, left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <Button type="button" variant="outline" className={`${avatarTarget} relative`} aria-expanded={externalLayerOpen === true}
        aria-describedby={active ? statusId : undefined} aria-label={label} title={label}
        onClick={open} data-testid="floating-voice-avatar-open">
        <Bot size={21} aria-hidden="true" />
        {retainedDraft && !externalLayerOpen ? <span aria-hidden="true" data-testid="floating-voice-avatar-draft"
          className="absolute end-1 top-1 size-2 rounded-full border border-card bg-foreground" /> : null}
      </Button>
      {active ? (
        <div className="glass-strong flex min-w-0 flex-1 flex-wrap items-center gap-[var(--space-2)] rounded-[var(--corner-xl)] border border-[var(--glass-outline)] p-[var(--space-2)] shadow-[var(--elevation-2)]">
          <p id={statusId} role={active.status.failure ? "alert" : "status"} aria-live={active.status.failure ? "assertive" : "polite"}
            className="min-w-0 flex-1 wrap-anywhere text-(length:--text-caption-size)"
            data-testid="floating-voice-avatar-status">{active.status.text}</p>
          {active.listening.kind !== "none" ? (
            <Button type="button" variant="danger" className={stopTarget}
              aria-disabled={active.listening.kind === "stopping" || undefined}
              aria-describedby={active.listening.kind === "stop-unconfirmed" ? listeningFailureId : statusId} onClick={stopListening} data-testid="floating-voice-avatar-stop-listening">
              {active.listening.kind === "stopping" ? "Stopping listening…" :
                active.listening.kind === "stop-unconfirmed" ? "Retry Stop listening" : "Stop listening"}
            </Button>
          ) : null}
          {active.listening.kind === "stop-unconfirmed" ? (
            <p id={listeningFailureId} role="alert" className="basis-full wrap-anywhere text-(length:--text-caption-size) text-destructive-text">
              Stop listening was not confirmed. Listening may still be active.
            </p>
          ) : null}
          {active.turn.kind === "awaiting-acknowledgement" ? (
            <p role="status" className="basis-full wrap-anywhere text-(length:--text-caption-size)"
              data-testid="floating-voice-avatar-awaiting-turn">
              Waiting for the agent to acknowledge the turn.
            </p>
          ) : active.turn.kind === "start-unconfirmed" ? (
            <p role="alert" className="basis-full wrap-anywhere text-(length:--text-caption-size) text-destructive-text"
              data-testid="floating-voice-avatar-start-unconfirmed">
              The agent start was not confirmed. Check this conversation before sending another turn.
            </p>
          ) : active.turn.kind !== "none" ? (
            <Button type="button" variant="outline" className={stopTarget}
              aria-disabled={active.turn.kind === "stopping" || undefined}
              aria-describedby={active.turn.kind === "stop-unconfirmed" ? turnFailureId : statusId}
              onClick={stopTurn} data-testid="floating-voice-avatar-stop-turn">
              {active.turn.kind === "stopping" ? "Stopping this turn…" :
                active.turn.kind === "stop-unconfirmed" ? "Retry Stop this turn" : "Stop this turn"}
            </Button>
          ) : null}
          {active.turn.kind === "stop-unconfirmed" ? (
            <p id={turnFailureId} role="alert" className="basis-full wrap-anywhere text-(length:--text-caption-size) text-destructive-text">
              Stop for this turn was not confirmed. The turn may still be active.
            </p>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
