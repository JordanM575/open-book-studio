import { describe, expect, test } from "bun:test";
import type { AgentEvent, AgentTurnStarted, AgentUndoResult } from "@ai-book-studio/core/agent";
import type { Result } from "@ai-book-studio/core/ipc";
import { AmbientOperationLedger, type AmbientBookVisit } from "@ai-book-studio/app/lib/ambient-operation-ledger";

const A = "book_ambient0001";
const B = "book_ambient0002";
const TURN_A = "turn_ambient0001";
const TURN_B = "turn_ambient0002";
const THREAD = "thread_ambient0001";

function enter(ledger: AmbientOperationLedger, library: object, bookId: string) {
  const visit = ledger.enter(library, bookId);
  if (!visit) throw new Error("Invalid synthetic visit");
  return visit;
}

function begin(ledger: AmbientOperationLedger, visit: AmbientBookVisit, kind: "start" | "undo") {
  const ticket = ledger.begin(visit, kind);
  if (!ticket) throw new Error("Synthetic operation not admitted");
  return ticket;
}

function ack(turnId = TURN_A): Result<AgentTurnStarted> {
  return { ok: true, data: { turnId, threadId: THREAD, mode: "edit" } };
}

function stopped(turnId = TURN_A): AgentEvent {
  return { type: "stopped", turnId };
}

const failed = { ok: false as const, error: { code: "invalid-request", message: "Unqualified remote error" } };
const genericRefused = { ok: false as const, error: {
  code: "invalid-request", message: "Unqualified error with an outcome flag", outcome: "refused" as const
} };

describe("legacy Ambient process-local retained owner contract", () => {
  test("unknown Start survives A→B→A; old exact acknowledgement and terminal belong only to A", () => {
    const ledger = new AmbientOperationLedger();
    const root = {};
    const a = enter(ledger, root, A);
    const start = begin(ledger, a, "start");
    expect(ledger.begin(a, "start")).toBeNull();
    expect(ledger.begin(a, "undo")).toBeNull();
    expect(ledger.startReply(start, null)).toBe(false);
    expect(ledger.view(a)?.pending).toEqual({ kind: "start", phase: "possible-admission", turnId: null });
    expect(ledger.beginStop(a)).toBeNull();

    const b = enter(ledger, root, B);
    const other = begin(ledger, b, "undo");
    const bView = ledger.view(b);
    expect(ledger.view(a)).toBeNull();
    expect(ledger.begin(a, "start")).toBeNull();
    expect(ledger.startReply(start, ack())).toBe(true);
    expect(ledger.view(b)).toEqual(bView);
    expect(ledger.terminal(start, stopped())).toBe(true);
    expect(ledger.view(b)).toEqual(bView);
    expect(ledger.undoReply(other, { ok: true, data: { restored: 2, skipped: 0 } })).toBe(true);

    const returned = enter(ledger, root, A);
    expect(returned === a).toBe(false);
    expect(ledger.view(returned)).toEqual({ bookId: A, pending: null, receipt: {
      kind: "start-terminal", turnId: TURN_A, terminal: "stopped", changed: null, undoAvailable: null, persistenceWarning: false
    } });
    const next = begin(ledger, returned, "start");
    expect(ledger.terminal(start, stopped())).toBe(false);
    expect(ledger.startReply(start, ack())).toBe(false);
    expect(ledger.view(returned)?.pending).toEqual({ kind: "start", phase: "awaiting-ack", turnId: null });
    expect(ledger.startReply(next, ack(TURN_B))).toBe(true);
  });

  test("A→B→A before any qualified Start resolution blocks both new Start and Undo", () => {
    const ledger = new AmbientOperationLedger();
    const root = {};
    const a = enter(ledger, root, A);
    const start = begin(ledger, a, "start");
    expect(ledger.startReply(start, failed)).toBe(false);
    const b = enter(ledger, root, B);
    expect(ledger.view(b)?.pending).toBeNull();
    const again = enter(ledger, root, A);
    expect(ledger.view(again)?.pending).toEqual({ kind: "start", phase: "possible-admission", turnId: null });
    expect(ledger.begin(again, "start")).toBeNull();
    expect(ledger.begin(again, "undo")).toBeNull();
    expect(ledger.beginStop(again)).toBeNull();
    expect(ledger.terminal(start, stopped())).toBe(false);
    expect(ledger.view(again)?.receipt).toBeNull();
  });

  test("unknown Undo and late original success preserve skipped/kept facts without touching B", () => {
    const ledger = new AmbientOperationLedger();
    const root = {};
    const a = enter(ledger, root, A);
    const undo = begin(ledger, a, "undo");
    expect(ledger.undoReply(undo, genericRefused)).toBe(false);
    expect(ledger.view(a)?.pending).toEqual({ kind: "undo", phase: "unresolved" });
    const b = enter(ledger, root, B);
    expect(ledger.view(b)?.receipt).toBeNull();
    const returned = enter(ledger, root, A);
    expect(ledger.begin(returned, "undo")).toBeNull();
    expect(ledger.begin(returned, "start")).toBeNull();
    const bAgain = enter(ledger, root, B);
    const bBefore = ledger.view(bAgain);
    const result: AgentUndoResult = {
      restored: 1, skipped: 2, kept: [{ chapterId: "ch_ambient0001", title: "Synthetic", savedAs: "conflicts/synthetic.md" }],
      notes: ["Two chapters changed elsewhere."]
    };
    expect(ledger.undoReply(undo, { ok: true, data: result })).toBe(true);
    result.notes?.push("Caller mutation.");
    expect(ledger.view(bAgain)).toEqual(bBefore);
    const aAgain = enter(ledger, root, A);
    expect(ledger.view(aAgain)).toEqual({ bookId: A, pending: null, receipt: {
      kind: "undo-completed", restored: 1, skipped: 2, kept: 1, notes: ["Two chapters changed elsewhere."]
    } });
    expect(ledger.undoReply(undo, { ok: true, data: { restored: 0, skipped: 0 } })).toBe(false);
  });

  test.each(["start", "undo"] as const)("only exact positive pre-admission refusal releases this owner: %s", (kind) => {
    const ledger = new AmbientOperationLedger();
    const root = {};
    const visit = enter(ledger, root, A);
    const operation = begin(ledger, visit, kind);
    if (kind === "start") expect(ledger.startReply(operation, genericRefused)).toBe(false);
    else expect(ledger.undoReply(operation, genericRefused)).toBe(false);
    expect(ledger.begin(visit, kind)).toBeNull();
    const forged = { ...operation };
    expect(ledger.confirmPreAdmissionRefusal({ kind: "confirmed-pre-admission-refusal", operation: forged, reason: "refused" })).toBe(false);
    expect(ledger.confirmPreAdmissionRefusal({ kind: "confirmed-pre-admission-refusal", operation, reason: "refused" })).toBe(true);
    expect(ledger.view(visit)?.receipt).toEqual({ kind: kind === "start" ? "start-refused" : "undo-refused", reason: "refused" });
    const next = begin(ledger, visit, kind);
    expect(ledger.confirmPreAdmissionRefusal({ kind: "confirmed-pre-admission-refusal", operation, reason: "not-kept" })).toBe(false);
    expect(next === operation).toBe(false);
  });

  test("a valid typed ACK is the only way to bind; foreign and early terminal events cannot adopt a turn", () => {
    const ledger = new AmbientOperationLedger();
    const visit = enter(ledger, {}, A);
    const ticket = begin(ledger, visit, "start");
    expect(ledger.confirmStopping(ticket, { type: "stopping", turnId: TURN_A })).toBe(false);
    expect(ledger.terminal(ticket, stopped())).toBe(false);
    expect(ledger.startReply(ticket, { ok: true, data: { turnId: TURN_A, threadId: THREAD, mode: "discuss" } })).toBe(false);
    expect(ledger.startReply(ticket, { ok: true, data: { turnId: TURN_A, threadId: THREAD, mode: "edit",
      plan: { id: "plan_legacy0001", revision: 1, status: "running" } } })).toBe(false);
    expect(ledger.startReply(ticket, { ok: true, data: { turnId: "not-host-id", threadId: THREAD, mode: "edit" } })).toBe(false);
    expect(ledger.startReply(ticket, { ok: true, data: null } as unknown as Result<AgentTurnStarted>)).toBe(false);
    expect(ledger.startReply(ticket, { ok: "yes", data: { turnId: TURN_A, threadId: THREAD, mode: "edit" } } as unknown as Result<AgentTurnStarted>)).toBe(false);
    const arrayAck = Object.assign([], { turnId: TURN_A, threadId: THREAD, mode: "edit" });
    expect(ledger.startReply(ticket, { ok: true, data: arrayAck } as unknown as Result<AgentTurnStarted>)).toBe(false);
    expect(ledger.view(visit)?.pending).toEqual({ kind: "start", phase: "possible-admission", turnId: null });
    expect(ledger.startReply(ticket, ack())).toBe(true);
    expect(ledger.terminal(ticket, stopped(TURN_B))).toBe(false);
    expect(ledger.confirmPreAdmissionRefusal({
      kind: "confirmed-pre-admission-refusal", operation: ticket, reason: "refused"
    })).toBe(false);
    expect(ledger.terminal(ticket, { type: "stopped", turnId: TURN_A, changed: -1 })).toBe(false);
    expect(ledger.terminal(ticket, { type: "stopped", turnId: TURN_A,
      persistenceError: 42 } as unknown as AgentEvent)).toBe(false);
    expect(ledger.view(visit)?.pending).toEqual({ kind: "start", phase: "working", turnId: TURN_A });
    // Only a trusted terminal delivered after the exact binding can settle this ticket.
    expect(ledger.terminal(ticket, { type: "stopped", turnId: TURN_A, changed: 3, undoAvailable: false,
      persistenceError: "Synthetic persistence warning" })).toBe(true);
    expect(ledger.view(visit)?.receipt).toEqual({
      kind: "start-terminal", turnId: TURN_A, terminal: "stopped", changed: 3, undoAvailable: false, persistenceWarning: true
    });
  });

  test("a reused host turn ID never binds another local attempt, even after the old terminal", () => {
    const ledger = new AmbientOperationLedger();
    const root = {};
    const a = enter(ledger, root, A);
    const first = begin(ledger, a, "start");
    expect(ledger.startReply(first, ack())).toBe(true);
    expect(ledger.terminal(first, stopped())).toBe(true);
    const b = enter(ledger, root, B);
    const next = begin(ledger, b, "start");
    expect(ledger.startReply(next, ack())).toBe(false);
    expect(ledger.terminal(next, stopped())).toBe(false);
    expect(ledger.view(b)?.pending).toEqual({ kind: "start", phase: "possible-admission", turnId: null });
    expect(ledger.begin(b, "undo")).toBeNull();
  });

  test("Stop is current-book, acknowledged-turn only; unknown or successful Stop reply is not terminal", () => {
    const ledger = new AmbientOperationLedger();
    const root = {};
    const a = enter(ledger, root, A);
    const ticket = begin(ledger, a, "start");
    expect(ledger.beginStop(a)).toBeNull();
    expect(ledger.startReply(ticket, ack())).toBe(true);
    const b = enter(ledger, root, B);
    expect(ledger.beginStop(a)).toBeNull();
    expect(ledger.beginStop(b)).toBeNull();
    const returned = enter(ledger, root, A);
    const stop = ledger.beginStop(returned);
    if (!stop) throw new Error("Missing owned Stop");
    expect(stop.turnId).toBe(TURN_A);
    expect(stop.operation).toBe(ticket);
    expect(ledger.beginStop(returned)).toBeNull();
    expect(ledger.stopReply({ ...stop }, true)).toBe(false);
    expect(ledger.stopReply(stop, false)).toBe(true);
    expect(ledger.view(returned)?.pending).toEqual({ kind: "start", phase: "stop-unconfirmed", turnId: TURN_A });
    expect(ledger.begin(returned, "undo")).toBeNull();
    expect(ledger.stopReply(stop, true)).toBe(true);
    expect(ledger.view(returned)?.pending).toEqual({ kind: "start", phase: "stopping", turnId: TURN_A });
    expect(ledger.confirmStopping(ticket, { type: "stopping", turnId: TURN_A })).toBe(true);
    expect(ledger.stopReply(stop, false)).toBe(true);
    expect(ledger.view(returned)?.pending).not.toBeNull();
    expect(ledger.view(returned)?.receipt).toBeNull();
    expect(ledger.terminal(ticket, stopped())).toBe(true);
    expect(ledger.beginStop(returned)).toBeNull();
    expect(ledger.stopReply(stop, true)).toBe(false);
    expect(ledger.view(returned)?.pending).toBeNull();
  });

  test("malformed Undo success holds uncertainty and never makes partial counts look settled", () => {
    const ledger = new AmbientOperationLedger();
    const visit = enter(ledger, {}, A);
    const ticket = begin(ledger, visit, "undo");
    expect(ledger.undoReply(ticket, { ok: true, data: { restored: -1, skipped: 3 } })).toBe(false);
    expect(ledger.undoReply(ticket, { ok: true, data: null } as unknown as Result<AgentUndoResult>)).toBe(false);
    expect(ledger.undoReply(ticket, { ok: "yes", data: { restored: 1, skipped: 0 } } as unknown as Result<AgentUndoResult>)).toBe(false);
    const arrayResult = Object.assign([], { restored: 1, skipped: 0 });
    expect(ledger.undoReply(ticket, { ok: true, data: arrayResult } as unknown as Result<AgentUndoResult>)).toBe(false);
    expect(ledger.undoReply(ticket, { ok: true, data: { restored: 1, skipped: 0, kept: new Array(1) } })).toBe(false);
    expect(ledger.undoReply(ticket, { ok: true, data: { restored: 1, skipped: 0, notes: new Array(1) } })).toBe(false);
    expect(ledger.view(visit)?.pending).toEqual({ kind: "undo", phase: "unresolved" });
    expect(ledger.view(visit)?.receipt).toBeNull();
    expect(ledger.begin(visit, "start")).toBeNull();
    expect(ledger.undoReply(ticket, { ok: true, data: { restored: 0, skipped: 3 } })).toBe(true);
    expect(ledger.view(visit)?.receipt).toEqual({ kind: "undo-completed", restored: 0, skipped: 3, kept: 0, notes: [] });
  });

  test("same book id in a different selected root is not authority over the original operation", () => {
    const ledger = new AmbientOperationLedger();
    const leftRoot = {};
    const rightRoot = {};
    const left = enter(ledger, leftRoot, A);
    const original = begin(ledger, left, "undo");
    expect(ledger.undoReply(original, null)).toBe(false);
    expect(ledger.leave(left)).toBe(true);
    expect(ledger.view(left)).toBeNull();
    expect(ledger.begin(left, "undo")).toBeNull();
    const right = enter(ledger, rightRoot, A);
    const other = begin(ledger, right, "undo");
    const before = ledger.view(right);
    expect(ledger.undoReply(original, { ok: true, data: { restored: 1, skipped: 0 } })).toBe(true);
    expect(ledger.view(right)).toEqual(before);
    expect(ledger.undoReply(other, null)).toBe(false);
    const restored = enter(ledger, leftRoot, A);
    expect(ledger.view(restored)?.receipt).toEqual({ kind: "undo-completed", restored: 1, skipped: 0, kept: 0, notes: [] });
    const again = enter(ledger, rightRoot, A);
    expect(ledger.view(again)?.pending).toEqual({ kind: "undo", phase: "unresolved" });
    expect(ledger.begin(again, "undo")).toBeNull();
  });
});
