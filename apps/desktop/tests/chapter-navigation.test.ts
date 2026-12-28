import { describe, expect, test } from "bun:test";
import {
  ChapterNavigationGate,
  type ChapterNavigationScope,
  type ChapterNavigationSnapshot,
  type ChapterNavigationTicket,
  type ChapterNavigationVisit
} from "@ai-book-studio/app/lib/chapter-navigation";

const A = "ch_navigation01";
const B = "ch_navigation02";
const C = "ch_navigation03";
const ids = [A, B, C];
const beforeHash = "a".repeat(64);
const savedHash = "b".repeat(64);

function scope(chapterId = A, viewGeneration = "editor-visit-1"): ChapterNavigationScope {
  return { libraryId: "library-fixture", bookId: "book_navigation01", chapterId, viewGeneration, reloadEpoch: 0 };
}

function enter(gate: ChapterNavigationGate, owner = {}, value = scope()): ChapterNavigationVisit {
  const visit = gate.enter(value, owner);
  if (!visit) throw new Error("Invalid synthetic navigation scope.");
  return visit;
}

function snapshot(visit: ChapterNavigationVisit, changes: Partial<ChapterNavigationSnapshot> = {}): ChapterNavigationSnapshot {
  return {
    scope: visit, owner: visit.owner, editGeneration: 4, version: 1, hash: beforeHash, body: "Synthetic draft.",
    status: "dirty", clean: false, pending: false, composing: false, held: false, draftPresent: true,
    ...changes
  };
}

function confirmed(visit: ChapterNavigationVisit, changes: Partial<ChapterNavigationSnapshot> = {}): ChapterNavigationSnapshot {
  return snapshot(visit, {
    status: "saved", clean: true, pending: false, composing: false, held: false, draftPresent: false,
    version: 2, hash: savedHash, ...changes
  });
}

function readback(origin: ChapterNavigationSnapshot) {
  return {
    libraryId: origin.scope.libraryId, bookId: origin.scope.bookId, chapterId: origin.scope.chapterId,
    version: origin.version, hash: origin.hash, body: origin.body
  };
}

function begin(gate: ChapterNavigationGate, visit: ChapterNavigationVisit, target = B): ChapterNavigationTicket {
  const result = gate.begin(visit, target, snapshot(visit), ids);
  if (result.state !== "flush") throw new Error("Synthetic navigation did not enter a checked flush.");
  return result.ticket;
}

describe("checked ordinary chapter navigation gate", () => {
  test("only exact saved flush, authoritative body/version/hash readback and current commit select once", () => {
    const gate = new ChapterNavigationGate();
    const visit = enter(gate);
    const ticket = begin(gate, visit);
    expect(gate.begin(visit, C, snapshot(visit), ids)).toEqual({ state: "busy" });
    expect(gate.commit(ticket, confirmed(visit), ids)).toEqual({ state: "stale" });
    expect(gate.afterFlush(ticket, { kind: "saved" }, confirmed(visit))).toEqual({ state: "read" });
    expect(gate.commit(ticket, confirmed(visit), ids)).toEqual({ state: "stale" });
    expect(gate.afterReadback(ticket, readback(confirmed(visit)), confirmed(visit))).toEqual({ state: "ready" });
    expect(gate.commit(ticket, confirmed(visit), ids)).toEqual({ state: "commit", target: B });
    expect(gate.commit(ticket, confirmed(visit), ids)).toEqual({ state: "stale" });
  });

  test("dirty, saving, error, conflict or missing flush proof never permits a switch", () => {
    const gate = new ChapterNavigationGate();
    const visit = enter(gate);
    for (const kind of ["dirty", "saving", "error", "conflict"] as const) {
      const ticket = begin(gate, visit);
      expect(gate.afterFlush(ticket, { kind }, snapshot(visit, { status: kind }))).toEqual({ state: "save-not-confirmed" });
      expect(gate.afterReadback(ticket, readback(confirmed(visit)), confirmed(visit))).toEqual({ state: "stale" });
      expect(gate.commit(ticket, confirmed(visit), ids)).toEqual({ state: "stale" });
    }
    const noAck = begin(gate, visit);
    expect(gate.afterFlush(noAck, null, confirmed(visit))).toEqual({ state: "save-not-confirmed" });
    for (const changed of [
      { status: "dirty" as const }, { clean: false }, { pending: true }, { composing: true }, { held: true }, { draftPresent: true }
    ]) {
      const ticket = begin(gate, visit);
      expect(gate.afterFlush(ticket, { kind: "saved" }, confirmed(visit, changed))).toEqual({ state: "save-not-confirmed" });
    }
  });

  test("a new edit while save waits, even an ABA to identical words, invalidates the exact ticket", () => {
    const gate = new ChapterNavigationGate();
    const visit = enter(gate);
    const old = begin(gate, visit);
    expect(gate.afterFlush(old, { kind: "saved" }, confirmed(visit, { editGeneration: 6 }))).toEqual({ state: "stale" });
    const next = begin(gate, visit);
    expect(gate.afterFlush(next, { kind: "saved" }, confirmed(visit))).toEqual({ state: "read" });
    expect(gate.afterReadback(next, readback(confirmed(visit)), confirmed(visit, { editGeneration: 6 }))).toEqual({ state: "stale" });
    const last = begin(gate, visit);
    expect(gate.afterFlush(last, { kind: "saved" }, confirmed(visit))).toEqual({ state: "read" });
    expect(gate.afterReadback(last, readback(confirmed(visit)), confirmed(visit))).toEqual({ state: "ready" });
    expect(gate.commit(last, confirmed(visit, { editGeneration: 6 }), ids)).toEqual({ state: "stale" });
  });

  test("authoritative readback cannot substitute equal words, wrong hash/version, or a different source", () => {
    const gate = new ChapterNavigationGate();
    const visit = enter(gate);
    const current = confirmed(visit);
    for (const mismatch of [
      null, { ...readback(current), body: "Other synthetic words." },
      { ...readback(current), hash: beforeHash }, { ...readback(current), version: 1 },
      { ...readback(current), libraryId: "other-library" }, { ...readback(current), bookId: "other-book" },
      { ...readback(current), chapterId: B }
    ]) {
      const ticket = begin(gate, visit);
      expect(gate.afterFlush(ticket, { kind: "saved" }, current)).toEqual({ state: "read" });
      expect(gate.afterReadback(ticket, mismatch, current)).toEqual({ state: "readback-mismatch" });
      expect(gate.commit(ticket, current, ids)).toEqual({ state: "stale" });
    }
  });

  test("retired visits, forged tickets and explicit chooser cancellation cannot move a later editor", () => {
    const gate = new ChapterNavigationGate();
    const first = enter(gate);
    const old = begin(gate, first);
    expect(gate.cancel({ ...old })).toBe(false);
    expect(gate.cancel(old)).toBe(true);
    expect(gate.afterFlush(old, { kind: "saved" }, confirmed(first))).toEqual({ state: "stale" });
    const next = begin(gate, first);
    expect(gate.afterFlush(next, { kind: "saved" }, confirmed(first))).toEqual({ state: "read" });
    enter(gate, {}, scope(B, "editor-visit-2"));
    const returned = enter(gate, first.owner, scope());
    expect(returned).not.toBe(first);
    const fresh = begin(gate, returned, C);
    expect(gate.afterReadback(next, readback(confirmed(first)), confirmed(first))).toEqual({ state: "stale" });
    expect(gate.cancel(next)).toBe(false);
    expect(gate.begin(returned, B, snapshot(returned), ids)).toEqual({ state: "busy" });
    expect(gate.afterFlush(fresh, { kind: "saved" }, confirmed(returned))).toEqual({ state: "read" });
    expect(gate.afterReadback(fresh, readback(confirmed(returned)), confirmed(returned))).toEqual({ state: "ready" });
    expect(gate.leave(first)).toBe(false);
    expect(gate.leave(returned)).toBe(true);
    expect(gate.commit(fresh, confirmed(returned), ids)).toEqual({ state: "stale" });
  });

  test("no-op and navigation require a live origin and a unique target; busy editor cannot switch", () => {
    const gate = new ChapterNavigationGate();
    expect(gate.enter({ ...scope(), libraryId: "" }, {})).toBeNull();
    const visit = enter(gate);
    expect(gate.begin(visit, A, null, ids)).toEqual({ state: "origin-unavailable" });
    expect(gate.begin(visit, A, snapshot(visit, { owner: {} }), ids)).toEqual({ state: "origin-unavailable" });
    expect(gate.begin(visit, A, snapshot(visit), ids)).toEqual({ state: "already-current" });
    expect(gate.begin(visit, B, snapshot(visit), [A, B, B])).toEqual({ state: "target-unavailable" });
    expect(gate.begin(visit, B, snapshot(visit, { composing: true }), ids)).toEqual({ state: "editor-busy" });
    expect(gate.begin(visit, B, snapshot(visit, { held: true }), ids)).toEqual({ state: "editor-busy" });
    const ticket = begin(gate, visit);
    expect(gate.afterFlush(ticket, { kind: "saved" }, confirmed(visit))).toEqual({ state: "read" });
    expect(gate.afterReadback(ticket, readback(confirmed(visit)), confirmed(visit))).toEqual({ state: "ready" });
    expect(gate.commit(ticket, confirmed(visit), [A, C])).toEqual({ state: "target-unavailable" });
  });

  test("a clean-looking rebase or unconfirmed current facts before layout commit still refuse", () => {
    const gate = new ChapterNavigationGate();
    const visit = enter(gate);
    const current = confirmed(visit);
    for (const changes of [
      { version: 3 }, { hash: beforeHash }, { body: "Other words" }, { clean: false },
      { pending: true }, { composing: true }, { held: true }, { draftPresent: true }, { status: "error" as const }
    ]) {
      const ticket = begin(gate, visit);
      expect(gate.afterFlush(ticket, { kind: "saved" }, current)).toEqual({ state: "read" });
      expect(gate.afterReadback(ticket, readback(current), current)).toEqual({ state: "ready" });
      expect(gate.commit(ticket, confirmed(visit, changes), ids)).toEqual({ state: "stale" });
    }
  });
});
