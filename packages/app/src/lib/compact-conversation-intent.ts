/**
 * Local presentation intent only. No DOM measurement, user-event proof, host dispatch,
 * fallback suppression, or placement is authorized by this helper. The mounted adapter
 * must independently establish each observation from the exact current physical owner.
 */
export type CompactConversationMode = "two-region" | "dedicated";

export interface CompactConversationOwnerObservation {
  readonly parentVisit: object | null;
  readonly ambientVisit: object | null;
  readonly bridge: object | null;
  readonly bridgeOwner: object | null;
  readonly sessionOwner: object | null;
  readonly sessionVisit: object | null;
  readonly sessionIntent: object | null;
  readonly bookId: string;
  readonly chapterId: string | null;
  readonly parentSavedEmpty: boolean;
  readonly sessionOpen: boolean;
}

export interface CompactConversationChoiceObservation extends CompactConversationOwnerObservation {
  /** The exact terminal measured refusal occurrence, not a generic or detached fallback. */
  readonly refusalVisit: object | null;
  readonly terminalNoFit: boolean;
  readonly refusal: "protected-space" | "insufficient-space" | null;
  readonly fallback: object | null;
  readonly invoker: object | null;
  readonly currentFallback: boolean;
  readonly currentInvoker: boolean;
  /** False or unknown while protected activity, a modal, or a structural transition owns the view. */
  readonly canChangePresentation: boolean;
  readonly shortLandscape: boolean;
}

type IntentState = "pending" | "presented" | "retired";

export interface CompactConversationIntent {
  readonly mode: CompactConversationMode;
  readonly ownerCurrent: (current: CompactConversationOwnerObservation) => IntentState;
  readonly commit: (current: CompactConversationChoiceObservation) => boolean;
  readonly commitDedicated: (current: CompactConversationOwnerObservation) => boolean;
  readonly close: (current: CompactConversationOwnerObservation, canChangePresentation: boolean) => boolean;
  readonly retire: () => void;
  readonly dispatchAllowed: false;
  readonly placementQualified: false;
}

function opaque(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function isCompactConversationOwnerObservation(observation: CompactConversationOwnerObservation): boolean {
  return opaque(observation) && opaque(observation.parentVisit) && opaque(observation.ambientVisit) &&
    opaque(observation.bridge) && opaque(observation.bridgeOwner) &&
    opaque(observation.sessionOwner) && opaque(observation.sessionVisit) && opaque(observation.sessionIntent) &&
    typeof observation.bookId === "string" && observation.bookId.trim().length > 0 && observation.chapterId === null &&
    observation.parentSavedEmpty === true && observation.sessionOpen === true;
}

function choicePositive(observation: CompactConversationChoiceObservation): boolean {
  return isCompactConversationOwnerObservation(observation) && opaque(observation.refusalVisit) && observation.terminalNoFit === true &&
    (observation.refusal === "protected-space" || observation.refusal === "insufficient-space") &&
    opaque(observation.fallback) && opaque(observation.invoker) && observation.currentFallback === true &&
    observation.currentInvoker === true && observation.canChangePresentation === true &&
    observation.shortLandscape === true;
}

/** Call only for the explicit alternate-view action, not for measurement or fallback
 * render. Capture a single occurrence; a second action must not reuse this intent.
 * The mounted adapter owns one intent per current occurrence and must reject concurrent
 * choices. It must commit the owner handoff before removing the current fallback
 * and independently qualify actual destination geometry before allowing interaction. */
export function captureCompactConversationIntent(mode: CompactConversationMode,
  initial: CompactConversationChoiceObservation): CompactConversationIntent | null {
  if ((mode !== "two-region" && mode !== "dedicated") || !choicePositive(initial)) return null;
  const { parentVisit, ambientVisit, bridge, bridgeOwner, sessionOwner, sessionVisit, sessionIntent, bookId,
    refusalVisit, refusal, fallback, invoker } = initial;
  let state: IntentState = "pending";
  const ownerCurrent = (current: CompactConversationOwnerObservation): IntentState => {
    if (state === "retired" || !isCompactConversationOwnerObservation(current) || current.parentVisit !== parentVisit ||
        current.ambientVisit !== ambientVisit || current.bridge !== bridge || current.bridgeOwner !== bridgeOwner ||
        current.sessionOwner !== sessionOwner || current.sessionVisit !== sessionVisit ||
        current.sessionIntent !== sessionIntent || current.bookId !== bookId) state = "retired";
    return state;
  };
  return Object.freeze({
    mode,
    ownerCurrent,
    commit(current: CompactConversationChoiceObservation): boolean {
      if (mode !== "two-region" || ownerCurrent(current) !== "pending") return false;
      if (!choicePositive(current) || current.refusalVisit !== refusalVisit || current.refusal !== refusal ||
          current.fallback !== fallback || current.invoker !== invoker) {
        state = "retired";
        return false;
      }
      state = "presented";
      return true;
    },
    // Only the mounted registry establishes exact retained physical source, viewport
    // and positive dedicated destination before invoking this local transition.
    commitDedicated(current: CompactConversationOwnerObservation): boolean {
      if (mode !== "dedicated" || ownerCurrent(current) !== "pending") return false;
      state = "presented";
      return true;
    },
    close(current: CompactConversationOwnerObservation, canChangePresentation: boolean): boolean {
      if (ownerCurrent(current) !== "presented" || canChangePresentation !== true) return false;
      state = "retired";
      return true;
    },
    retire() {
      state = "retired";
    },
    dispatchAllowed: false,
    placementQualified: false,
  });
}
