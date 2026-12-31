/** Pure producer-owned notice lifecycle. It deliberately renders nothing and starts no timer. */
export type NoticeOrigin = "shell" | "library" | "workspace-export" | "workspace-agent" | "modal";
export interface NoticeScope {
  readonly origin: NoticeOrigin;
  readonly ownerId: string;
  /** Changes when this owner view is retired, even if its logical ID is opened again. */
  readonly epoch: number;
}

export type NoticeAttention = "critical" | "capability-refusal" | "information";

export interface NoticeTicket {
  readonly id: string;
  readonly scope: NoticeScope;
  readonly generation: number;
  readonly requestId: string;
}

export interface NoticeOccurrence {
  readonly ticket: NoticeTicket;
  readonly attention: NoticeAttention;
  readonly message: string;
  /** null means explicit acknowledgement or owner retirement only. */
  readonly visibleMs: number | null;
}

export interface NoticePresence {
  readonly visible: boolean;
  readonly obstructed: boolean;
  readonly focusWithin: boolean;
}

export interface NoticeSlot {
  readonly scope: NoticeScope;
  readonly generation: number;
  readonly lastRequestId: string | null;
  readonly pending: NoticeTicket | null;
  readonly current: NoticeOccurrence | null;
  readonly remainingMs: number | null;
  readonly visibleSince: number | null;
  readonly lastTime: number;
  readonly presence: NoticePresence;
}

type NoticeRejection = { readonly state: NoticeSlot; readonly accepted: false; readonly reason: "malformed" | "wrong-owner" | "stale" | "critical-pending" };
export type NoticeReservation = NoticeRejection | { readonly state: NoticeSlot; readonly accepted: true; readonly ticket: NoticeTicket };
export type NoticeOffer = NoticeRejection | { readonly state: NoticeSlot; readonly accepted: true };

const hidden: NoticePresence = Object.freeze({ visible: false, obstructed: true, focusWithin: false });
const origins = new Set<NoticeOrigin>(["shell", "library", "workspace-export", "workspace-agent", "modal"]);
const attentionKinds = new Set<NoticeAttention>(["critical", "capability-refusal", "information"]);

/** Snapshot ordinary own data descriptors only. Unknown records are never read through a getter. */
function dataFields(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const fields: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) return null;
      if (typeof key === "string") fields[key] = descriptor.value;
    }
    return fields;
  } catch {
    return null;
  }
}
function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
}
function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function readScope(value: unknown): NoticeScope | null {
  const fields = dataFields(value);
  if (!fields || !origins.has(fields.origin as NoticeOrigin) || !validId(fields.ownerId) || !natural(fields.epoch)) return null;
  return Object.freeze({ origin: fields.origin as NoticeOrigin, ownerId: fields.ownerId, epoch: fields.epoch });
}
function sameScope(a: NoticeScope, b: NoticeScope): boolean {
  return a.origin === b.origin && a.ownerId === b.ownerId && a.epoch === b.epoch;
}
function sameTicket(value: unknown, ticket: NoticeTicket): boolean {
  const fields = dataFields(value);
  const scope = readScope(fields?.scope);
  return !!fields && !!scope && sameScope(scope, ticket.scope) &&
    fields.id === ticket.id && fields.generation === ticket.generation && fields.requestId === ticket.requestId;
}
function clockTime(time: number): boolean {
  return Number.isFinite(time) && time >= 0 && time <= Number.MAX_SAFE_INTEGER - 60000;
}
function validTime(state: NoticeSlot, time: number): boolean {
  return clockTime(time) && time >= state.lastTime;
}
function counting(presence: NoticePresence): boolean {
  return presence.visible && !presence.obstructed && !presence.focusWithin;
}
function readPresence(value: unknown): NoticePresence | null {
  const fields = dataFields(value);
  if (!fields || typeof fields.visible !== "boolean" || typeof fields.obstructed !== "boolean" ||
      typeof fields.focusWithin !== "boolean") return null;
  return Object.freeze({ visible: fields.visible, obstructed: fields.obstructed, focusWithin: fields.focusWithin });
}

/** A slot belongs to one exact producer/view epoch. Never reuse it for another modal or book. */
export function createNoticeSlot(scope: NoticeScope, time: number): NoticeSlot {
  const owner = readScope(scope);
  if (!owner || !clockTime(time)) throw new Error("Invalid notice owner");
  return Object.freeze({
    scope: owner, generation: 0, lastRequestId: null, pending: null, current: null, remainingMs: null,
    visibleSince: null, lastTime: time, presence: hidden
  });
}

/** Reserve before an operation starts. Latest issued generation wins even before its result.
 * Reserving a new operation may retire a prior noncritical occurrence, never a critical one. */
export function reserveNoticeOccurrence(state: NoticeSlot, input: unknown, time: number): NoticeReservation {
  const fields = dataFields(input);
  const scope = readScope(fields?.scope);
  if (!validTime(state, time) || !fields || !scope ||
      !natural(fields.generation) || fields.generation === 0 || !validId(fields.requestId)) {
    return { accepted: false, state, reason: "malformed" };
  }
  if (!sameScope(state.scope, scope)) return { accepted: false, state, reason: "wrong-owner" };
  if (fields.generation <= state.generation || fields.requestId === state.lastRequestId) {
    return { accepted: false, state, reason: "stale" };
  }
  const ticket: NoticeTicket = Object.freeze({
    id: JSON.stringify([scope.origin, scope.ownerId, scope.epoch, fields.generation, fields.requestId]),
    scope, generation: fields.generation, requestId: fields.requestId
  });
  const prior = state.current?.attention === "critical" ? state : cleared(state, time);
  return {
    accepted: true, ticket,
    state: Object.freeze({
      ...prior, generation: ticket.generation, lastRequestId: ticket.requestId, pending: ticket, lastTime: time
    })
  };
}

/** Only a current, pre-issued operation may report a notice. Defaults to persistent critical. */
export function offerNotice(state: NoticeSlot, input: unknown, time: number): NoticeOffer {
  const fields = dataFields(input);
  const addressed = dataFields(fields?.ticket);
  const scope = readScope(addressed?.scope);
  if (!validTime(state, time) || !fields || !addressed || !scope ||
      typeof fields.message !== "string" || !fields.message.trim() ||
      (fields.attention !== undefined && !attentionKinds.has(fields.attention as NoticeAttention))) {
    return { accepted: false, state, reason: "malformed" };
  }
  const attention: NoticeAttention = fields.attention === undefined ? "critical" : fields.attention as NoticeAttention;
  const visibleMs = fields.visibleMs === undefined || fields.visibleMs === null ? null : fields.visibleMs;
  if (visibleMs !== null && (!natural(visibleMs) || visibleMs < 1000 || visibleMs > 60000 || attention === "critical")) {
    return { accepted: false, state, reason: "malformed" };
  }
  if (!sameScope(state.scope, scope)) return { accepted: false, state, reason: "wrong-owner" };
  if (!state.pending || !sameTicket(addressed, state.pending)) return { accepted: false, state, reason: "stale" };
  // Never silently supersede an unacknowledged critical error, even with another error.
  // The caller must keep the rejected result in its own durable recovery/operation surface.
  if (state.current?.attention === "critical") return { accepted: false, state, reason: "critical-pending" };
  return {
    accepted: true,
    state: Object.freeze({
      ...state, pending: null, current: Object.freeze({ ticket: state.pending, attention, message: fields.message, visibleMs }),
      remainingMs: visibleMs, visibleSince: null, lastTime: time, presence: hidden
    })
  };
}

/** A success/cancel with no notice retires only its exact pending ticket, not an earlier critical notice. */
export function retireNoticeReservation(state: NoticeSlot, ticket: unknown, time: number): NoticeSlot {
  if (!state.pending || !sameTicket(ticket, state.pending) || !validTime(state, time)) return state;
  return Object.freeze({ ...state, pending: null, lastTime: time });
}

function remainingAt(state: NoticeSlot, time: number): number | null {
  if (state.remainingMs === null || state.visibleSince === null) return state.remainingMs;
  return Math.max(0, state.remainingMs - (time - state.visibleSince));
}

/** Only the exact owner may report that its actual notice is visible and unobstructed.
 * Repeated renders do not restart the elapsed visible-time budget; focus/obstruction pause it.
 * No implicit acknowledgement, migration, or expiry occurs here. */
export function setNoticePresence(state: NoticeSlot, ticket: unknown, presence: unknown, time: number): NoticeSlot {
  const observed = readPresence(presence);
  if (!state.current || !sameTicket(ticket, state.current.ticket) || !observed ||
      !validTime(state, time)) return state;
  // Preserve the same absolute deadline even if a rerender occurs after it but before the
  // host dispatches the timer. A zero remaining budget must not turn into a fresh deadline.
  if (state.visibleSince !== null && counting(observed)) return Object.freeze({ ...state, presence: observed, lastTime: time });
  const remainingMs = remainingAt(state, time);
  return Object.freeze({
    ...state, presence: observed, remainingMs, lastTime: time,
    visibleSince: remainingMs !== null && counting(observed) ? time : null
  });
}

/** A host may schedule from this deadline. null means there is no eligible automatic expiry. */
export function noticeDeadline(state: NoticeSlot): number | null {
  return state.current && state.remainingMs !== null && state.visibleSince !== null
    ? state.visibleSince + state.remainingMs : null;
}

function cleared(state: NoticeSlot, time: number): NoticeSlot {
  return Object.freeze({
    ...state, current: null, remainingMs: null, visibleSince: null, lastTime: time,
    presence: hidden
  });
}

/** Explicit acknowledgement addresses one exact occurrence; stale dismissal is a no-op. */
export function dismissNoticeOccurrence(state: NoticeSlot, ticket: unknown, time: number): NoticeSlot {
  if (!state.current || !sameTicket(ticket, state.current.ticket) || !validTime(state, time)) return state;
  return cleared(state, time);
}

/** A timer from an expired owner, superseded occurrence, paused clock, or early deadline cannot clear anything. */
export function expireNoticeOccurrence(state: NoticeSlot, ticket: unknown, time: number): NoticeSlot {
  const deadline = noticeDeadline(state);
  if (!state.current || state.current.attention === "critical" || !sameTicket(ticket, state.current.ticket) ||
      !validTime(state, time) || deadline === null || time < deadline || !counting(state.presence)) return state;
  return cleared(state, time);
}
