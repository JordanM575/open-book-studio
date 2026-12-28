import { describe, expect, test } from "bun:test";
import {
  createNoticeSlot, dismissNoticeOccurrence, expireNoticeOccurrence, noticeDeadline, offerNotice,
  reserveNoticeOccurrence, retireNoticeReservation, setNoticePresence
} from "@ai-book-studio/app/lib/notice-lifecycle";
import type { NoticeOccurrence, NoticeScope, NoticeSlot, NoticeTicket } from "@ai-book-studio/app/lib/notice-lifecycle";

const OWNER: NoticeScope = { origin: "workspace-export", ownerId: "book-a", epoch: 7 };
const VISIBLE = { visible: true, obstructed: false, focusWithin: false };
const OBSTRUCTED = { ...VISIBLE, obstructed: true };
const FOCUSED = { ...VISIBLE, focusWithin: true };
const MESSAGE = "Synthetic capability refusal";

function draft(generation: number, overrides: Record<string, unknown> = {}) {
  return { scope: OWNER, generation, requestId: `attempt-${generation}`, ...overrides };
}
function report(ticket: NoticeTicket, overrides: Record<string, unknown> = {}) {
  return { ticket, attention: "capability-refusal", message: MESSAGE, ...overrides };
}
function reserved(state: NoticeSlot, generation: number, time: number) {
  const result = reserveNoticeOccurrence(state, draft(generation), time);
  if (!result.accepted) throw new Error("Synthetic reservation refused");
  return result;
}
function accepted(state: NoticeSlot, generation: number, time: number, overrides: Record<string, unknown> = {}): NoticeSlot {
  const issued = reserved(state, generation, time);
  const result = offerNotice(issued.state, report(issued.ticket, overrides), time);
  if (!result.accepted || !result.state.current) throw new Error("Synthetic notice not accepted");
  return result.state;
}
function current(state: NoticeSlot): NoticeOccurrence {
  if (!state.current) throw new Error("Synthetic notice missing");
  return state.current;
}

describe("producer-owned notice lifecycle", () => {
  test("malformed fields or another owner cannot reserve, move or acknowledge a notice", () => {
    const empty = createNoticeSlot(OWNER, 0);
    expect(() => createNoticeSlot({ ...OWNER, epoch: -1 }, 0)).toThrow("Invalid notice owner");
    expect(() => createNoticeSlot(OWNER, Number.MAX_VALUE)).toThrow("Invalid notice owner");
    for (const value of [null, [], draft(0), draft(-1), draft(0.5), draft(1, { requestId: "" }),
      draft(1, { scope: { ...OWNER, ownerId: "" } })]) {
      const refused = reserveNoticeOccurrence(empty, value, 0);
      expect(refused).toEqual({ accepted: false, state: empty, reason: "malformed" });
      expect(refused.state === empty).toBe(true);
    }
    for (const scope of [{ ...OWNER, ownerId: "book-b" }, { ...OWNER, epoch: 8 }, { ...OWNER, origin: "modal" }]) {
      expect(reserveNoticeOccurrence(empty, draft(1, { scope }), 0)).toEqual({ accepted: false, state: empty, reason: "wrong-owner" });
    }
    const issued = reserved(empty, 1, 10);
    for (const value of [null, [], report(issued.ticket, { message: " " }), report(issued.ticket, { attention: "unknown" }),
      report(issued.ticket, { visibleMs: 999 }), report(issued.ticket, { visibleMs: 60001 }),
      report(issued.ticket, { visibleMs: Number.NaN }), report(issued.ticket, { visibleMs: "9000" }),
      report(issued.ticket, { attention: "critical", visibleMs: 9000 })]) {
      const refused = offerNotice(issued.state, value, 10);
      expect(refused).toEqual({ accepted: false, state: issued.state, reason: "malformed" });
      expect(refused.state === issued.state).toBe(true);
    }
    const result = offerNotice(issued.state, report(issued.ticket), 10);
    expect(result.accepted).toBe(true);
    const state = result.state;
    const impostor = { ...issued.ticket, scope: { ...OWNER, origin: "modal" } };
    expect(setNoticePresence(state, impostor, VISIBLE, 11) === state).toBe(true);
    expect(dismissNoticeOccurrence(state, impostor, 11) === state).toBe(true);
    expect(expireNoticeOccurrence(state, impostor, 11) === state).toBe(true);
    expect(setNoticePresence(state, issued.ticket, { visible: true }, 11) === state).toBe(true);
    expect(dismissNoticeOccurrence(state, issued.ticket, 9) === state).toBe(true);
  });

  test("owned snapshots retain only known scalars and cannot be rewritten through the returned ticket", () => {
    const inputScope = { ...OWNER, extraneous: "not retained" };
    const empty = createNoticeSlot(inputScope, 0);
    expect(Object.keys(empty.scope).sort()).toEqual(["epoch", "origin", "ownerId"]);
    const first = reserved(empty, 1, 0);
    const second = reserveNoticeOccurrence(first.state, draft(2, { scope: inputScope, extra: "ignored" }), 1);
    if (!second.accepted) throw new Error("Synthetic reservation refused");
    expect(Object.keys(second.ticket.scope).sort()).toEqual(["epoch", "origin", "ownerId"]);
    expect(Object.keys(second.ticket).sort()).toEqual(["generation", "id", "requestId", "scope"]);
    expect(Object.isFrozen(second.ticket)).toBe(true);
    expect(Object.isFrozen(second.ticket.scope)).toBe(true);
    expect(Object.isFrozen(second.state)).toBe(true);
    inputScope.ownerId = "attacker-other-book";
    for (const key of ["id", "generation", "requestId"] as const) {
      expect(Reflect.set(second.ticket, key, first.ticket[key])).toBe(false);
    }
    expect(Reflect.set(second.ticket.scope, "ownerId", "attacker-other-book")).toBe(false);
    expect(second.state.pending?.id).toBe(second.ticket.id);
    expect(second.state.pending?.scope.ownerId).toBe(OWNER.ownerId);
    expect(offerNotice(second.state, report(first.ticket), 2)).toEqual({ accepted: false, state: second.state, reason: "stale" });
    const result = offerNotice(second.state, report(second.ticket), 2);
    if (!result.accepted) throw new Error("Synthetic offer refused");
    expect(Object.isFrozen(current(result.state))).toBe(true);
    expect(Reflect.set(current(result.state), "message", "rewritten")).toBe(false);
    const suppliedPresence = { ...VISIBLE, unnecessary: "not retained" };
    const shown = setNoticePresence(result.state, second.ticket, suppliedPresence, 3);
    expect(Object.keys(shown.presence).sort()).toEqual(["focusWithin", "obstructed", "visible"]);
    expect(Object.isFrozen(shown.presence)).toBe(true);
    suppliedPresence.visible = false;
    expect(shown.presence.visible).toBe(true);
    expect(current(shown).message).toBe(MESSAGE);
  });

  test("malformed accessor records are rejected without invoking getters, including nested tickets and presence", () => {
    let reads = 0;
    const poison = <T extends object>(value: T, key: string) => Object.defineProperty(value, key, {
      enumerable: true,
      get() { reads += 1; throw new Error("Getter must not be invoked"); }
    });
    const empty = createNoticeSlot(OWNER, 0);
    const badScope = poison({ ...OWNER }, "ownerId");
    expect(() => createNoticeSlot(badScope, 0)).toThrow("Invalid notice owner");
    expect(reserveNoticeOccurrence(empty, poison(draft(1), "generation"), 0)).toEqual({ accepted: false, state: empty, reason: "malformed" });
    expect(reserveNoticeOccurrence(empty, draft(1, { scope: badScope }), 0)).toEqual({ accepted: false, state: empty, reason: "malformed" });
    const issued = reserved(empty, 1, 0);
    expect(offerNotice(issued.state, poison(report(issued.ticket), "message"), 1)).toEqual({ accepted: false, state: issued.state, reason: "malformed" });
    expect(offerNotice(issued.state, report(issued.ticket, { ticket: poison({ ...issued.ticket }, "scope") }), 1)).toEqual({ accepted: false, state: issued.state, reason: "malformed" });
    const state = offerNotice(issued.state, report(issued.ticket), 1).state;
    expect(setNoticePresence(state, issued.ticket, poison({ ...VISIBLE }, "visible"), 2) === state).toBe(true);
    expect(dismissNoticeOccurrence(state, poison({ ...issued.ticket }, "id"), 2) === state).toBe(true);
    expect(expireNoticeOccurrence(state, poison({ ...issued.ticket }, "generation"), 2) === state).toBe(true);
    expect(reads).toBe(0);
  });

  test("newest reservation wins before its reply; retirement refuses a late result", () => {
    const first = reserved(createNoticeSlot(OWNER, 0), 1, 0);
    const second = reserved(first.state, 2, 10);
    expect(offerNotice(second.state, report(first.ticket), 20)).toEqual({ accepted: false, state: second.state, reason: "stale" });
    expect(retireNoticeReservation(second.state, first.ticket, 20) === second.state).toBe(true);
    const retired = retireNoticeReservation(second.state, second.ticket, 30);
    expect(retired.pending).toBeNull();
    expect(offerNotice(retired, report(second.ticket), 40)).toEqual({ accepted: false, state: retired, reason: "stale" });
    expect(reserveNoticeOccurrence(retired, draft(2, { requestId: "different" }), 40)).toEqual({ accepted: false, state: retired, reason: "stale" });
    expect(reserveNoticeOccurrence(retired, draft(3, { requestId: second.ticket.requestId }), 40)).toEqual({ accepted: false, state: retired, reason: "stale" });
  });

  test("same text on a fresh checked attempt has a new identity; stale timers and dismissals do not clear it", () => {
    const first = accepted(createNoticeSlot(OWNER, 0), 1, 0, { visibleMs: 9000 });
    const old = current(first).ticket;
    const visible = setNoticePresence(first, old, VISIBLE, 0);
    expect(noticeDeadline(visible)).toBe(9000);
    expect(offerNotice(visible, report(old), 100)).toEqual({ accepted: false, state: visible, reason: "stale" });
    const acknowledged = dismissNoticeOccurrence(visible, old, 100);
    expect(acknowledged.current).toBeNull();
    const second = accepted(acknowledged, 2, 100, { visibleMs: 9000 });
    const fresh = current(second).ticket;
    expect(current(second).message).toBe(current(first).message);
    expect(fresh.id).not.toBe(old.id);
    const shown = setNoticePresence(second, fresh, VISIBLE, 100);
    expect(noticeDeadline(shown)).toBe(9100);
    expect(dismissNoticeOccurrence(shown, old, 10000) === shown).toBe(true);
    expect(expireNoticeOccurrence(shown, old, 10000) === shown).toBe(true);
    expect(expireNoticeOccurrence(shown, fresh, 9099) === shown).toBe(true);
    expect(expireNoticeOccurrence(shown, fresh, 9100).current).toBeNull();
  });

  test("only explicitly opted-in visible time counts; same-presence renders preserve the deadline", () => {
    let state = accepted(createNoticeSlot(OWNER, 0), 1, 0, { visibleMs: 9000 });
    const ticket = current(state).ticket;
    expect(noticeDeadline(state)).toBeNull();
    expect(expireNoticeOccurrence(state, ticket, 20000) === state).toBe(true);
    state = setNoticePresence(state, ticket, VISIBLE, 1000);
    expect(noticeDeadline(state)).toBe(10000);
    state = setNoticePresence(state, ticket, VISIBLE, 3000);
    expect(noticeDeadline(state)).toBe(10000);
    state = setNoticePresence(state, ticket, OBSTRUCTED, 4000);
    expect(state.remainingMs).toBe(6000);
    expect(noticeDeadline(state)).toBeNull();
    expect(expireNoticeOccurrence(state, ticket, 10000) === state).toBe(true);
    state = setNoticePresence(state, ticket, VISIBLE, 15000);
    expect(noticeDeadline(state)).toBe(21000);
    state = setNoticePresence(state, ticket, FOCUSED, 17000);
    expect(state.remainingMs).toBe(4000);
    expect(noticeDeadline(state)).toBeNull();
    expect(expireNoticeOccurrence(state, ticket, 21000) === state).toBe(true);
    state = setNoticePresence(state, ticket, VISIBLE, 25000);
    expect(noticeDeadline(state)).toBe(29000);
    expect(expireNoticeOccurrence(state, ticket, 28999) === state).toBe(true);
    state = setNoticePresence(state, ticket, VISIBLE, 29050);
    expect(noticeDeadline(state)).toBe(29000);
    expect(expireNoticeOccurrence(state, ticket, 29050).current).toBeNull();
  });

  test("capability refusal remains with its origin, not a new modal or reopened book", () => {
    let state = accepted(createNoticeSlot(OWNER, 0), 1, 0);
    const original = current(state).ticket;
    state = setNoticePresence(state, original, VISIBLE, 100);
    state = setNoticePresence(state, original, OBSTRUCTED, 10000);
    expect(noticeDeadline(state)).toBeNull();
    expect(expireNoticeOccurrence(state, original, 999999) === state).toBe(true);
    const modal = createNoticeSlot({ ...OWNER, origin: "modal", ownerId: "settings" }, 10000);
    expect(offerNotice(modal, report(original), 10000)).toEqual({ accepted: false, state: modal, reason: "wrong-owner" });
    state = setNoticePresence(state, original, VISIBLE, 1000000);
    expect(current(state).ticket.id).toBe(original.id);
    const reentered = createNoticeSlot({ ...OWNER, epoch: 8 }, 1000000);
    expect(offerNotice(reentered, report(original), 1000000)).toEqual({ accepted: false, state: reentered, reason: "wrong-owner" });
    const replacement = accepted(state, 2, 1000001);
    expect(current(replacement).ticket.id).not.toBe(original.id);
    expect(dismissNoticeOccurrence(replacement, original, 1000002) === replacement).toBe(true);
  });

  test("default critical errors persist across reservations and cannot be replaced by another result", () => {
    let state = accepted(createNoticeSlot(OWNER, 0), 1, 0, { attention: undefined, message: "Synthetic save recovery needed" });
    const ticket = current(state).ticket;
    expect(current(state).attention).toBe("critical");
    state = setNoticePresence(state, ticket, VISIBLE, 10);
    expect(noticeDeadline(state)).toBeNull();
    expect(expireNoticeOccurrence(state, ticket, 100000) === state).toBe(true);
    const next = reserved(state, 2, 100001);
    expect(current(next.state).ticket.id).toBe(ticket.id);
    for (const input of [report(next.ticket, { visibleMs: 9000 }), report(next.ticket, { attention: "critical" })]) {
      const refused = offerNotice(next.state, input, 100002);
      expect(refused).toEqual({ accepted: false, state: next.state, reason: "critical-pending" });
      expect(refused.state === next.state).toBe(true);
    }
    const acknowledged = dismissNoticeOccurrence(next.state, ticket, 100003);
    expect(acknowledged.current).toBeNull();
    const nextResult = offerNotice(acknowledged, report(next.ticket), 100004);
    expect(nextResult.accepted).toBe(true);
    expect(nextResult.state.current?.attention).toBe("capability-refusal");
    const later = reserved(state, 3, 100005);
    expect(retireNoticeReservation(later.state, later.ticket, 100006).current?.ticket.id).toBe(ticket.id);
  });
});
