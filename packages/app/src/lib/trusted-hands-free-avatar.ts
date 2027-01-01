import { chargeViewOfReceipt, type Binding } from "../../../core/src/voice-session";
import {
  handsFreePhase, sameScope, type HandsFreePhase, type HandsFreeScope, type HandsFreeState
} from "./hands-free";
import { checkedTurnStopPresentation, type CheckedTurnStopState } from "./checked-turn-stop";
import { voiceChargeCopy } from "./voice-receipt";

/**
 * Data-only projection for the future retained trusted Discuss owner. No port, hook,
 * route, provider, event subscription, Stop invocation or activation is created here.
 * The actual adapter must capture the same mounted controller and chat visit at the
 * real dispatch/receipt boundaries; a matching book/thread string alone is not ownership.
 */
export interface TrustedAvatarOwner {
  readonly controller: object;
  readonly chatVisit: object;
  readonly libraryId: string;
  readonly scope: HandsFreeScope;
}

export type TrustedAvatarTurnObservation =
  | { readonly kind: "absent" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "checked"; readonly owner: TrustedAvatarOwner; readonly state: CheckedTurnStopState };

export interface TrustedAvatarObservation {
  /** Exact current retained owner receipt, not a fresh object reconstructed from IDs. */
  readonly owner: TrustedAvatarOwner;
  readonly session: HandsFreeState;
  /** Synchronous ticket can precede the reducer's opening/active state. */
  readonly startingRequest: boolean;
  readonly blockingSession: boolean;
  /** Current adapter qualification. The actual build has only a synthetic port seam. */
  readonly qualification: "unsupported" | "synthetic-current" | "synthetic-unknown";
  /** The exact associated voice-origin turn, not any ordinary chat running/waiting flag. */
  readonly turn: TrustedAvatarTurnObservation;
}

export type TrustedAvatarListening = "none" | "stop-ready" | "stopping" | "stop-unconfirmed";
export type TrustedAvatarTurn = "none" | "awaiting-acknowledgement" | "start-unconfirmed" |
  "acknowledged" | "stopping" | "stop-unconfirmed" | "terminal" | "start-refused";

export type TrustedAvatarProjection =
  | { readonly kind: "unqualified"; readonly reason: "owner-changed" | "session-unqualified" | "turn-unqualified" }
  | {
      readonly kind: "idle" | "active";
      readonly phase: HandsFreePhase;
      /** Explicitly unavailable can be opened for details, never labelled capture-ready. */
      readonly captureAvailable: boolean;
      readonly listening: TrustedAvatarListening;
      readonly turn: TrustedAvatarTurn;
      readonly retainedWords: boolean;
      readonly detailsRequired: boolean;
      readonly requiresRetention: boolean;
      readonly failure: boolean;
      /** Existing truthful notes/charge; no draft or conversation text is copied here. */
      readonly statusNotes: readonly string[];
    };

const identifyingText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const opaque = (value: unknown): value is object => !!value && typeof value === "object";

function validOwner(owner: TrustedAvatarOwner): boolean {
  const scope = owner?.scope;
  return !!owner && opaque(owner.controller) && opaque(owner.chatVisit) && identifyingText(owner.libraryId) &&
    !!scope && scope.mode === "discuss" && identifyingText(scope.bookId) &&
    (scope.chapterId === null || identifyingText(scope.chapterId)) &&
    (scope.threadId === null || identifyingText(scope.threadId));
}

function matchesBinding(binding: Binding, owner: TrustedAvatarOwner): boolean {
  return binding.libraryId === owner.libraryId && binding.bookId === owner.scope.bookId &&
    binding.chapterId === owner.scope.chapterId && binding.threadId === owner.scope.threadId &&
    binding.mode === owner.scope.mode;
}

function checkedTurnForOwner(observation: TrustedAvatarTurnObservation, owner: TrustedAvatarOwner):
  CheckedTurnStopState | null {
  if (observation.kind !== "checked" || observation.owner !== owner) return null;
  const state = observation.state;
  if (!state) return null;
  if (state.kind === "idle") return state;
  // Trusted capture requires an existing bound conversation. Do not silently move this
  // owner's controls to a newly returned/different thread.
  if (!owner.scope.threadId || !state.start || state.start.owner.viewVisit !== owner.chatVisit ||
      state.start.owner.bookId !== owner.scope.bookId || state.start.owner.requestedThreadId !== owner.scope.threadId ||
      ((state.kind === "owned" || state.kind === "terminal") && state.turn.threadId !== owner.scope.threadId)) return null;
  return state;
}

/** Derive visible roles; actual actions must still bind their own exact current owner and
 * #432 Stop attempt. Unqualified is a checked dedicated fallback, not permission to hide. */
export function trustedHandsFreeAvatarProjection(expected: TrustedAvatarOwner, observation: TrustedAvatarObservation): TrustedAvatarProjection {
  try { return projectTrustedAvatar(expected, observation); }
  catch { return { kind: "unqualified", reason: "session-unqualified" }; }
}

function projectTrustedAvatar(expected: TrustedAvatarOwner, observation: TrustedAvatarObservation): TrustedAvatarProjection {
  if (!validOwner(expected) || !observation || observation.owner !== expected) return { kind: "unqualified", reason: "owner-changed" };
  if (typeof observation.startingRequest !== "boolean" || typeof observation.blockingSession !== "boolean" ||
      !observation.session || !observation.turn ||
      !["unsupported", "synthetic-current", "synthetic-unknown"].includes(observation.qualification)) {
    return { kind: "unqualified", reason: "session-unqualified" };
  }

  const state = observation.session;
  if ((state.scope && !sameScope(state.scope, expected.scope)) ||
      (state.binding !== null && !matchesBinding(state.binding, expected)) ||
      (state.session.binding !== null && !matchesBinding(state.session.binding, expected)) ||
      (state.availability.ready && !matchesBinding(state.availability.binding, expected)) ||
      (state.session.active && (!state.scope || !state.session.token || !state.binding || !state.session.binding))) {
    return { kind: "unqualified", reason: "session-unqualified" };
  }
  const phase = handsFreePhase(state);
  const shownPhase = phase === "stop-unconfirmed" || phase === "stopping" ? phase :
    state.send.status === "sending" ? "confirming" :
    observation.startingRequest && !state.session.active ? "starting" : phase;
  const listening: TrustedAvatarListening = phase === "stopping" ? "stopping" :
    phase === "stop-unconfirmed" ? "stop-unconfirmed" :
    observation.startingRequest || state.session.active ? "stop-ready" : "none";
  // A positively unsupported port cannot invent a capture-ready owner. If stale facts
  // nevertheless report activity, keep the checked fallback, including actual owner controls.
  if (observation.qualification === "unsupported" && listening !== "none") {
    return { kind: "unqualified", reason: "session-unqualified" };
  }

  let turn: TrustedAvatarTurn = "none";
  let turnBlocks = false;
  let reconciliation = false;
  let terminalError = false;
  let terminalStopped = false;
  if (observation.turn.kind === "checked") {
    const checked = checkedTurnForOwner(observation.turn, expected);
    if (!checked) return { kind: "unqualified", reason: "turn-unqualified" };
    const presentation = checkedTurnStopPresentation(checked);
    turn = presentation.turn;
    turnBlocks = presentation.blockScopeChange;
    reconciliation = presentation.reconciliationRequired;
    if (turn === "start-refused" && state.send.dispatched) return { kind: "unqualified", reason: "turn-unqualified" };
    terminalError = checked.kind === "terminal" && checked.terminal === "error";
    terminalStopped = checked.kind === "terminal" && checked.terminal === "stopped";
    // A dispatched voice send cannot be reconciled by an empty controller projection.
    if (turn === "none" && state.send.dispatched && state.send.status !== "idle") {
      turn = "start-unconfirmed";
      turnBlocks = true;
    }
  } else if (observation.turn.kind === "unconfirmed" ||
      (observation.turn.kind === "absent" && state.send.dispatched && state.send.status !== "idle")) {
    turn = "start-unconfirmed";
    turnBlocks = true;
  } else if (observation.turn.kind !== "absent") {
    return { kind: "unqualified", reason: "turn-unqualified" };
  }

  const words = state.preserved !== null || state.session.draft.length > 0 || state.editing || state.session.correctionPending;
  const sessionFailure = !!(state.session.failures.stt || state.session.failures.work || state.session.failures.tts);
  const failure = sessionFailure || state.send.status === "failed" || state.stop.status === "failed" ||
    turn === "start-unconfirmed" || turn === "stop-unconfirmed" || reconciliation || terminalError;
  // Correction/recovery and failed-send controls must stay in the checked existing details.
  const detailsRequired = words || sessionFailure || state.send.status === "failed";
  const notes: string[] = [];
  if (identifyingText(state.note)) notes.push(state.note);
  if (observation.qualification === "synthetic-unknown") notes.push("The audio host status is not confirmed.");
  if (terminalError) notes.push("The associated Discuss turn ended with an error. Review the conversation.");
  if (terminalStopped) notes.push("The associated Discuss turn stopped.");
  if (turn === "start-unconfirmed") notes.push("The agent start was not confirmed. No new turn is available until it is reconciled.");
  if (reconciliation) notes.push("Earlier agent events were not fully observed. Check this conversation.");
  if (state.lastReceipt) {
    const unsent = state.lastReceipt.unsentChunks;
    notes.push(`Last transcription receipt: ${voiceChargeCopy(chargeViewOfReceipt(state.lastReceipt))}${unsent > 0 ? ` ${unsent} requests were not sent.` : ""}`);
  }
  const requiresRetention = observation.blockingSession || listening !== "none" || turnBlocks ||
    state.send.status === "sending" || detailsRequired || notes.length > 0;
  return Object.freeze({
    kind: requiresRetention ? "active" : "idle",
    phase: shownPhase, captureAvailable: observation.qualification === "synthetic-current" && state.availability.ready,
    listening, turn, retainedWords: words,
    detailsRequired, requiresRetention, failure, statusNotes: Object.freeze(notes)
  });
}
