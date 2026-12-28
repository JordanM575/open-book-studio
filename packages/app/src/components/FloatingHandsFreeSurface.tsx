import { useId, type ReactElement } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@ai-book-studio/ui/button";
import type { FloatingVoicePlacementResult, VoicePlacementCorner } from "../lib/floating-voice-placement";

/**
 * Presentation only. The existing HandsFreeSession/Chat owner supplies authoritative snapshots,
 * controls and checked fallback. Never instantiate a session, capture port or owner here.
 */
export type FloatingListeningReceipt =
  | { readonly kind: "none" }
  | { readonly kind: "stop-ready"; readonly stop: () => void }
  | { readonly kind: "stopping" }
  | { readonly kind: "stop-unconfirmed"; readonly retryStop: () => void };

export type FloatingTurnReceipt =
  | { readonly kind: "none" }
  | { readonly kind: "awaiting-acknowledgement" }
  | { readonly kind: "start-unconfirmed" }
  | { readonly kind: "acknowledged"; readonly stop: () => void }
  | { readonly kind: "stopping" }
  | { readonly kind: "stop-unconfirmed"; readonly retryStop: () => void };

interface Props {
  /** Opening is explicit; a blocking owner or retained words remain visible even if this is false. */
  requestedOpen: boolean;
  /** The authoritative owner must provide its synchronous blocking-session fact. */
  ownerBlocking: boolean;
  retainedWords: boolean;
  /** A correction/required disclosure may never be collapsed. Its editor stays owner-supplied. */
  detailsRequired: boolean;
  detailsOpen: boolean;
  onDetailsChange: (open: boolean) => void;
  /** Owner-controlled/retained content; a float↔fallback subtree change may remount this view. */
  details: ReactElement;
  status: { readonly text: string; readonly failure?: boolean | undefined };
  listening: FloatingListeningReceipt;
  turn: FloatingTurnReceipt;
  placement: FloatingVoicePlacementResult;
  /**
   * The owner supplies its existing checked fallback, with the same session and controls. This
   * surface never opens a second modal, requests closure, transfers session ownership, or
   * qualifies fallback geometry. Both surfaces must bind the same owner-controlled draft/state.
   */
  checkedFallback: ReactElement;
  onDismiss: () => void;
  reposition?: { readonly corner: VoicePlacementCorner; readonly choose: (corner: VoicePlacementCorner) => void } | undefined;
}

const CORNERS: readonly { id: VoicePlacementCorner; label: string }[] = [
  { id: "top-left", label: "Top left" },
  { id: "top-right", label: "Top right" },
  { id: "bottom-left", label: "Bottom left" },
  { id: "bottom-right", label: "Bottom right" }
];

const target = "min-h-[var(--touch-target)] min-w-[var(--touch-target)] h-auto max-w-full whitespace-normal py-2";

/**
 * A nonmodal floating region for measured placements only. No initial focus, focus trap,
 * automatic send, timer, or effect. The owner must mount it at the viewport-level presentation
 * host, outside transformed/backdrop-filter ancestors, after the chat sheet and before modal
 * frames; it must remeasure actual bounds and test visibility/hits on any viewport/content change.
 * The owner also retains the safe modal stack and ADR stop-before-hide/scope transition.
 */
export function FloatingHandsFreeSurface({
  requestedOpen, ownerBlocking, retainedWords, detailsRequired, detailsOpen, onDetailsChange, details,
  status, listening, turn, placement, checkedFallback, onDismiss, reposition
}: Props) {
  const statusId = useId();
  const detailId = useId();
  const turnStatusId = useId();
  const protectedOwner = ownerBlocking || listening.kind !== "none" || turn.kind !== "none" || retainedWords || detailsRequired;
  if (!requestedOpen && !protectedOwner) return null;
  if (placement.kind !== "placed") return checkedFallback;
  const mustShowDetails = detailsRequired || retainedWords;
  const showDetails = mustShowDetails || detailsOpen;
  const listeningPending = listening.kind === "stopping";
  const turnPending = turn.kind === "stopping";
  // Pending controls stay in the tree and keep their focus; aria-disabled plus guarded handlers
  // prevents a second action without making focused buttons vanish while a receipt settles.
  const stopListening = () => {
    if (listening.kind === "stop-ready") listening.stop();
    else if (listening.kind === "stop-unconfirmed") listening.retryStop();
  };
  const stopTurn = () => {
    if (turn.kind === "acknowledged") turn.stop();
    else if (turn.kind === "stop-unconfirmed") turn.retryStop();
  };
  const dismiss = () => { if (!protectedOwner) onDismiss(); };
  const { rect } = placement;
  return (
    <aside
      aria-label="Hands-free Discuss"
      data-testid="floating-hands-free"
      className="glass-strong z-50 flex min-w-0 flex-col rounded-[var(--corner-xl)] border border-[var(--glass-outline)] p-[var(--space-3)] shadow-[var(--elevation-2)]"
      style={{ position: "fixed", left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    >
      <div className="min-w-0 shrink-0">
        <div className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
          <p id={statusId} role={status.failure ? "alert" : "status"} aria-live={status.failure ? "assertive" : "polite"}
            className="min-w-0 flex-1 wrap-anywhere text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]"
            data-testid="floating-hands-free-status">
            {status.text}
          </p>
          {listening.kind !== "none" ? (
            <Button variant="danger" className={target} aria-describedby={statusId}
              aria-disabled={listeningPending || undefined} onClick={stopListening}
              data-testid="floating-hands-free-stop-listening">
              {listeningPending ? "Stopping listening…" : listening.kind === "stop-unconfirmed" ? "Retry Stop listening" : "Stop listening"}
            </Button>
          ) : null}
          {!mustShowDetails ? (
            <Button variant="ghost" className={target} aria-expanded={showDetails} aria-controls={detailId}
              aria-label={showDetails ? "Hide details" : "Show details"} title={showDetails ? "Hide details" : "Show details"}
              onClick={() => onDetailsChange(!showDetails)} data-testid="floating-hands-free-details-toggle">
              {showDetails ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
            </Button>
          ) : null}
          {!protectedOwner ? (
            <Button variant="secondary" className={target} onClick={dismiss} data-testid="floating-hands-free-dismiss">Done</Button>
          ) : null}
        </div>
        {turn.kind === "awaiting-acknowledgement" ? (
          <p role="status" className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground"
            data-testid="floating-hands-free-awaiting-turn">
            Waiting for the agent to acknowledge the turn. Stop this turn will become available after acknowledgement.
          </p>
        ) : turn.kind === "start-unconfirmed" ? (
          <p role="alert" className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-destructive-text"
            data-testid="floating-hands-free-start-unconfirmed">
            The agent start was not confirmed. Check this conversation before sending another turn.
          </p>
        ) : turn.kind !== "none" ? (
          <div className="mt-2 min-w-0">
            <Button variant="outline" className={target} aria-disabled={turnPending || undefined}
              aria-describedby={turn.kind === "stop-unconfirmed" ? turnStatusId : undefined}
              onClick={stopTurn} data-testid="floating-hands-free-stop-turn">
              {turnPending ? "Stopping this turn…" : turn.kind === "stop-unconfirmed" ? "Retry Stop this turn" : "Stop this turn"}
            </Button>
            {turn.kind === "stop-unconfirmed" ? (
              <p id={turnStatusId} role="alert" className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-destructive-text">
                Stop for this turn was not confirmed. The turn may still be active.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <div id={detailId} hidden={!showDetails} className="thin-scroll mt-2 min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
          data-testid="floating-hands-free-details">
          {details}
          {reposition ? (
            <label className="mt-2 flex min-w-0 flex-wrap items-center gap-[var(--space-2)] text-(length:--text-caption-size)">
              Float position
              <select className="min-h-[var(--touch-target)] min-w-0 max-w-full rounded-[var(--corner-sm)] border border-[var(--input)] bg-[var(--card)] px-2"
                value={reposition.corner} onChange={(event) => {
                  const selected = CORNERS.find((corner) => corner.id === event.target.value);
                  if (selected) reposition.choose(selected.id);
                }} data-testid="floating-hands-free-position">
                {CORNERS.map((corner) => <option key={corner.id} value={corner.id}>{corner.label}</option>)}
              </select>
            </label>
          ) : null}
      </div>
    </aside>
  );
}
