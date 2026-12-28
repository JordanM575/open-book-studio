/**
 * Pure checked turn Stop receipt lifecycle. Not an IPC, host, provider or conversation owner.
 * An adapter must supply exact current owner and attributable start/turn receipts. A missing
 * receipt never proves that a start/stop was not dispatched.
 */
export interface CheckedTurnOwner {
  readonly viewVisit: object;
  readonly bookId: string;
  readonly requestedThreadId: string | null;
}

export interface CheckedTurnStart {
  readonly owner: Readonly<CheckedTurnOwner>;
  readonly attempt: object;
}

export interface CheckedTurnIdentity {
  readonly turnId: string;
  readonly threadId: string;
}

export type CheckedTurnTerminal = "done" | "error" | "stopped";
export type CheckedTurnEventKind = "stopping" | CheckedTurnTerminal;

interface EarlyTurnFact {
  readonly turnId: string;
  readonly kind: CheckedTurnEventKind;
}

type StopPhase =
  | Readonly<{ kind: "ready" }>
  | Readonly<{ kind: "requested"; attempt: object; response: "pending" | "accepted" }>
  | Readonly<{ kind: "unconfirmed" }>
  | Readonly<{ kind: "host-confirmed" }>;

type WaitingStart = Readonly<{
  kind: "awaiting-ack" | "start-unconfirmed";
  start: CheckedTurnStart;
  early: readonly EarlyTurnFact[];
  earlyOverflow: boolean;
}>;

type OwnedTurn = Readonly<{
  kind: "owned";
  start: CheckedTurnStart;
  turn: Readonly<CheckedTurnIdentity>;
  stop: StopPhase;
  /** Earlier events were not exhaustively observed; never assert that no earlier terminal happened. */
  reconciliationRequired: boolean;
}>;

export type CheckedTurnStopState = Readonly<{ kind: "idle" }> | WaitingStart | OwnedTurn |
  Readonly<{ kind: "start-refused"; start: CheckedTurnStart }> |
  Readonly<{ kind: "terminal"; start: CheckedTurnStart; turn: Readonly<CheckedTurnIdentity>; terminal: CheckedTurnTerminal }>;

export interface CheckedStopRequest {
  readonly ownerVisit: object;
  readonly turnId: string;
  readonly attempt: object;
}

export interface CheckedStopPresentation {
  readonly blockScopeChange: boolean;
  readonly listeningIndependent: true;
  readonly turn: "none" | "awaiting-acknowledgement" | "start-unconfirmed" | "acknowledged" |
    "stopping" | "stop-unconfirmed" | "terminal" | "start-refused";
  readonly stopAllowed: boolean;
  readonly retryAllowed: boolean;
  readonly reconciliationRequired: boolean;
}

const IDLE: CheckedTurnStopState = Object.freeze({ kind: "idle" });
const READY: StopPhase = Object.freeze({ kind: "ready" });
const UNCONFIRMED: StopPhase = Object.freeze({ kind: "unconfirmed" });
const CONFIRMED: StopPhase = Object.freeze({ kind: "host-confirmed" });
const MAX_EARLY_TURNS = 16;
const validId = (id: string): boolean => typeof id === "string" && id.trim().length > 0 && id.length <= 200;

function validOwner(owner: CheckedTurnOwner): boolean {
  return !!owner && typeof owner.viewVisit === "object" && owner.viewVisit !== null &&
    validId(owner.bookId) && (owner.requestedThreadId === null || validId(owner.requestedThreadId));
}

function waiting(state: CheckedTurnStopState): state is WaitingStart {
  return state.kind === "awaiting-ack" || state.kind === "start-unconfirmed";
}

function terminalKind(kind: CheckedTurnEventKind): kind is CheckedTurnTerminal {
  return kind === "done" || kind === "error" || kind === "stopped";
}

export function idleCheckedTurnStop(): CheckedTurnStopState {
  return IDLE;
}

/** Only an explicit new start can create a ticket. Never replace an unsettled owner. */
export function beginCheckedTurnStart(state: CheckedTurnStopState, owner: CheckedTurnOwner):
  { readonly state: CheckedTurnStopState; readonly start: CheckedTurnStart | null } {
  if (!validOwner(owner) || (state.kind !== "idle" && state.kind !== "terminal" && state.kind !== "start-refused")) {
    return { state, start: null };
  }
  const capturedOwner = Object.freeze({
    viewVisit: owner.viewVisit, bookId: owner.bookId, requestedThreadId: owner.requestedThreadId
  });
  const start = Object.freeze({ owner: capturedOwner, attempt: Object.freeze({}) });
  return { state: Object.freeze({ kind: "awaiting-ack", start, early: Object.freeze([]), earlyOverflow: false }), start };
}

/** Only an attributable positive acknowledgement binds a turn/thread to a start attempt. */
export function acknowledgeCheckedTurn(
  state: CheckedTurnStopState, start: CheckedTurnStart, turn: CheckedTurnIdentity
): CheckedTurnStopState {
  if (!waiting(state) || state.start !== start || !turn || !validId(turn.turnId) || !validId(turn.threadId) ||
      (start.owner.requestedThreadId !== null && start.owner.requestedThreadId !== turn.threadId)) return state;
  const identity = Object.freeze({ turnId: turn.turnId, threadId: turn.threadId });
  const early = state.early.find((fact) => fact.turnId === identity.turnId);
  if (early && terminalKind(early.kind)) {
    return Object.freeze({ kind: "terminal", start, turn: identity, terminal: early.kind });
  }
  return Object.freeze({
    kind: "owned", start, turn: identity, stop: early?.kind === "stopping" ? CONFIRMED : READY,
    reconciliationRequired: state.earlyOverflow
  });
}

/**
 * An adapter may assert definite refusal only before dispatch. A generic transport error after
 * possible dispatch stays blocked and can still receive an exact later ACK. Never infer no work.
 */
export function refuseCheckedTurnStart(
  state: CheckedTurnStopState, start: CheckedTurnStart, receipt: "before-dispatch-refused" | "unconfirmed"
): CheckedTurnStopState {
  if (!waiting(state) || state.start !== start) return state;
  if (receipt === "before-dispatch-refused" && state.kind === "awaiting-ack" && state.early.length === 0 && !state.earlyOverflow) {
    return Object.freeze({ kind: "start-refused", start });
  }
  return state.kind === "start-unconfirmed" ? state : Object.freeze({ ...state, kind: "start-unconfirmed" });
}

/**
 * The subscription supplies its exact view owner. Pre-ACK events contain no attributable start
 * ticket: retain only bounded turn-id/kind evidence, never expose a stop or infer ownership.
 * Match that evidence only to the later exact ACK. Terminal evidence wins over later stopping.
 */
export function observeCheckedTurnEvent(
  state: CheckedTurnStopState, ownerVisit: object, turnId: string, kind: CheckedTurnEventKind
): CheckedTurnStopState {
  if ((!waiting(state) && state.kind !== "owned") || state.start.owner.viewVisit !== ownerVisit ||
      !validId(turnId) || (kind !== "stopping" && !terminalKind(kind))) return state;
  if (waiting(state)) {
    const previous = state.early.find((fact) => fact.turnId === turnId);
    if (previous && (terminalKind(previous.kind) || previous.kind === kind)) return state;
    if (!previous && state.early.length >= MAX_EARLY_TURNS) {
      return state.earlyOverflow ? state : Object.freeze({ ...state, earlyOverflow: true });
    }
    const fact = Object.freeze({ turnId, kind });
    const early = previous ? state.early.map((item) => item === previous ? fact : item) : [...state.early, fact];
    return Object.freeze({ ...state, early: Object.freeze(early) });
  }
  if (state.turn.turnId !== turnId) return state;
  if (terminalKind(kind)) return Object.freeze({ kind: "terminal", start: state.start, turn: state.turn, terminal: kind });
  return state.stop.kind === "host-confirmed" ? state : Object.freeze({ ...state, stop: CONFIRMED });
}

/** Only an owned exact turn can request Stop. Pending/confirmed or foreign turns cannot duplicate. */
export function requestCheckedTurnStop(state: CheckedTurnStopState, ownerVisit: object, turnId: string):
  { readonly state: CheckedTurnStopState; readonly request: CheckedStopRequest | null } {
  if (state.kind !== "owned" || state.start.owner.viewVisit !== ownerVisit || state.turn.turnId !== turnId ||
      (state.stop.kind !== "ready" && state.stop.kind !== "unconfirmed")) return { state, request: null };
  const attempt = Object.freeze({});
  const request = Object.freeze({ ownerVisit, turnId, attempt });
  return { state: Object.freeze({ ...state, stop: Object.freeze({ kind: "requested", attempt, response: "pending" }) }), request };
}

/**
 * Response success is not terminal or host-stop confirmation. Refusal/transport error means
 * unconfirmed unless the exact host stopping event already won. A newer attempt or terminal
 * always wins over a stale response.
 */
export function settleCheckedTurnStop(
  state: CheckedTurnStopState, request: CheckedStopRequest, outcome: "accepted" | "unconfirmed"
): CheckedTurnStopState {
  if (!request || state.kind !== "owned" || state.start.owner.viewVisit !== request.ownerVisit ||
      state.turn.turnId !== request.turnId || state.stop.kind !== "requested" ||
      state.stop.attempt !== request.attempt || state.stop.response !== "pending") return state;
  if (outcome === "unconfirmed") return Object.freeze({ ...state, stop: UNCONFIRMED });
  if (outcome === "accepted") return Object.freeze({ ...state, stop: Object.freeze({ ...state.stop, response: "accepted" }) });
  return state;
}

/** Presentation derives from attributable facts only and never hides independent listening Stop. */
export function checkedTurnStopPresentation(state: CheckedTurnStopState): CheckedStopPresentation {
  switch (state.kind) {
    case "idle":
      return { blockScopeChange: false, listeningIndependent: true, turn: "none", stopAllowed: false,
        retryAllowed: false, reconciliationRequired: false };
    case "awaiting-ack":
      return { blockScopeChange: true, listeningIndependent: true, turn: "awaiting-acknowledgement", stopAllowed: false,
        retryAllowed: false, reconciliationRequired: state.earlyOverflow };
    case "start-unconfirmed":
      return { blockScopeChange: true, listeningIndependent: true, turn: "start-unconfirmed", stopAllowed: false,
        retryAllowed: false, reconciliationRequired: true };
    case "start-refused":
      return { blockScopeChange: false, listeningIndependent: true, turn: "start-refused", stopAllowed: false,
        retryAllowed: false, reconciliationRequired: false };
    case "terminal":
      return { blockScopeChange: false, listeningIndependent: true, turn: "terminal", stopAllowed: false,
        retryAllowed: false, reconciliationRequired: false };
    case "owned":
      return { blockScopeChange: true, listeningIndependent: true,
        turn: state.stop.kind === "ready" ? "acknowledged" : state.stop.kind === "unconfirmed" ? "stop-unconfirmed" : "stopping",
        stopAllowed: state.stop.kind === "ready" || state.stop.kind === "unconfirmed",
        retryAllowed: state.stop.kind === "unconfirmed", reconciliationRequired: state.reconciliationRequired };
  }
}
