import { describe, expect, test } from "bun:test";
import {
  RecoveryWindowGate,
  type RecoveryAttempt,
  type RecoveryEditor,
  type RecoveryEditorFacts,
  type RecoveryPublication,
  type RecoveryPublicationAck,
  type RecoveryPublicationReadback,
  type RecoveryRow,
  type RecoveryVisit
} from "@ai-book-studio/app/lib/recovery-window-gate";

const safety = { essentialControlsReachable: true, safetyDialogOpen: false };
const root = {};
const bookA = "book_recovery01";
const bookB = "book_recovery02";
const chapter = "ch_recovery001";
const oldHash = "a".repeat(64);
const newHash = "b".repeat(64);
const recordHash = "c".repeat(64);
const first: RecoveryRow = { id: "rec_0000000000000001", bookId: bookA, chapterId: chapter, recordHash };
const second: RecoveryRow = { ...first, id: "rec_0000000000000002" };

function enter(gate: RecoveryWindowGate, bookId = bookA, library = root): RecoveryVisit {
  const visit = gate.enter({ library, bookId }, {});
  if (!visit) throw new Error("Invalid synthetic recovery visit");
  return visit;
}

function list(gate: RecoveryWindowGate, visit: RecoveryVisit, rows: RecoveryRow[] = [first, second]) {
  const ticket = gate.beginList(visit);
  if (!ticket) throw new Error("Missing recovery list ticket");
  expect(gate.receiveList(ticket, rows, true)).toBe(true);
}

function fixture(rows: RecoveryRow[] = [first, second]) {
  const gate = new RecoveryWindowGate();
  const visit = enter(gate);
  list(gate, visit, rows);
  expect(gate.open(visit, safety)).toBe(true);
  return { gate, visit };
}

function noEditor(visit: RecoveryVisit): RecoveryEditor {
  return { kind: "no-editor", visit };
}

function editor(visit: RecoveryVisit, owner: object, changes: Partial<RecoveryEditorFacts> = {}): RecoveryEditor {
  return { kind: "editor", facts: {
    visit, owner, chapterId: chapter, editGeneration: 7, version: 1, hash: oldHash,
    clean: false, pending: false, draftPresent: true, held: false, composing: false, status: "dirty",
    ...changes
  } };
}

function savedEditor(visit: RecoveryVisit, owner: object, changes: Partial<RecoveryEditorFacts> = {}): RecoveryEditor {
  return editor(visit, owner, {
    version: 2, hash: newHash, clean: true, draftPresent: false, status: "saved", ...changes
  });
}

function readback(visit: RecoveryVisit) {
  return { visit, chapterId: chapter, version: 2, hash: newHash };
}

function bound(attempt: RecoveryAttempt) {
  return { attempt, library: attempt.visit.library, row: attempt.row };
}

function ack(attempt: RecoveryAttempt, publication: RecoveryPublication): RecoveryPublicationAck {
  return { ...bound(attempt), kind: "checked-publication-ack", publication };
}

function check(attempt: RecoveryAttempt, publication: RecoveryPublication): RecoveryPublicationReadback {
  return { ...bound(attempt), kind: "independent-publication-readback", record: "verified-absent", publication };
}

const restored: RecoveryPublication = { kind: "restored", chapterId: chapter, version: 3, hash: newHash };
const conflict: RecoveryPublication = { kind: "conflict-copy", chapterId: chapter, copyId: "synthetic-conflict", hash: oldHash };
const discarded: RecoveryPublication = { kind: "discarded" };

function restore(gate: RecoveryWindowGate, visit: RecoveryVisit, row = first): RecoveryAttempt {
  const ticket = gate.beginRestore(visit, row, noEditor(visit), safety);
  if (!ticket) throw new Error("Missing restore ticket");
  expect(gate.admitRestore(ticket, noEditor(visit), null, null, safety)).toBe(true);
  return ticket;
}

function discard(gate: RecoveryWindowGate, visit: RecoveryVisit, row = first): RecoveryAttempt {
  const confirmation = gate.askDiscard(visit, row, safety);
  if (!confirmation) throw new Error("Missing discard confirmation");
  const attempt = gate.confirmDiscard(confirmation, safety);
  if (!attempt) throw new Error("Missing discard ticket");
  return attempt;
}

describe("checked recovery window ownership", () => {
  test("open does not mutate, safety owner controls remain reachable, cancel has no discard admission", () => {
    const gate = new RecoveryWindowGate();
    const visit = enter(gate);
    list(gate, visit);
    expect(gate.open(visit, { ...safety, essentialControlsReachable: false })).toBe(false);
    expect(gate.open(visit, { ...safety, safetyDialogOpen: true })).toBe(false);
    expect(gate.open(visit, safety)).toBe(true);
    const confirmation = gate.askDiscard(visit, first, safety);
    if (!confirmation) throw new Error("Missing confirmation");
    expect(gate.close(visit)).toBeNull();
    expect(gate.confirmDiscard({ ...confirmation }, safety)).toBeNull();
    expect(gate.keepWords(confirmation)).toBe(true);
    expect(gate.confirmDiscard(confirmation, safety)).toBeNull();
    expect(gate.view(visit)).toMatchObject({ rows: [first, second], pending: null, receipt: null, confirmation: null });
  });

  test("list owner is single flight, exact stable rows alone qualify, old refresh cannot reopen or select", () => {
    const gate = new RecoveryWindowGate();
    const a = enter(gate);
    const old = gate.beginList(a);
    if (!old) throw new Error("Missing list");
    const b = enter(gate, bookB);
    list(gate, b, [{ ...first, bookId: bookB }]);
    expect(gate.receiveList(old, [first], true)).toBe(false);
    expect(gate.view(a)).toBeNull();
    const again = enter(gate);
    expect(gate.open(again, safety)).toBe(true);
    expect(gate.askDiscard(again, first, safety)).toBeNull();
    const latest = gate.beginList(again);
    if (!latest) throw new Error("Missing list");
    expect(gate.receiveList(latest, [first, { ...first, recordHash: newHash }], true)).toBe(false);
    expect(gate.askDiscard(again, first, safety)).toBeNull();
    list(gate, again);
    expect(gate.askDiscard(again, { ...first, recordHash: newHash }, safety)).toBeNull();
    const confirm = gate.askDiscard(again, first, safety);
    if (!confirm) throw new Error("Missing confirmation");
    const refresh = gate.beginList(again);
    if (!refresh) throw new Error("Missing refresh");
    expect(gate.receiveList(refresh, [{ ...first, recordHash: newHash }], true)).toBe(true);
    expect(gate.confirmDiscard(confirm, safety)).toBeNull();
    expect(gate.view(again)?.pending).toBeNull();
  });

  test("restore requires exact live editor and checked saved facts before admitting a port", () => {
    const { gate, visit } = fixture();
    const owner = {};
    for (const changed of [
      { status: "dirty" as const }, { clean: false }, { pending: true }, { draftPresent: true },
      { composing: true }, { held: true }, { editGeneration: 8 }, { owner: {} }, { hash: oldHash }
    ]) {
      const pending = gate.beginRestore(visit, first, editor(visit, owner), safety);
      if (!pending) throw new Error("Missing preparing ticket");
      expect(gate.admitRestore(pending, savedEditor(visit, owner, changed), "saved", readback(visit), safety)).toBe(false);
      expect(gate.view(visit)?.rows).toEqual([first, second]);
      expect(gate.view(visit)?.pending).toBeNull();
    }
    for (const revision of [
      { version: 0, hash: oldHash }, { version: 1, hash: newHash }, { version: 2, hash: oldHash }
    ]) {
      const pending = gate.beginRestore(visit, first, editor(visit, owner), safety);
      if (!pending) throw new Error("Missing preparing ticket");
      expect(gate.admitRestore(pending, savedEditor(visit, owner, revision), "saved",
        { ...readback(visit), ...revision }, safety)).toBe(false);
    }
    const pending = gate.beginRestore(visit, first, editor(visit, owner), safety);
    if (!pending) throw new Error("Missing preparing ticket");
    expect(gate.admitRestore(pending, savedEditor(visit, owner), null, readback(visit), safety)).toBe(false);
    const exact = gate.beginRestore(visit, first, editor(visit, owner), safety);
    if (!exact) throw new Error("Missing preparing ticket");
    expect(gate.admitRestore(exact, savedEditor(visit, owner), "saved", readback(visit), safety)).toBe(true);
    expect(gate.view(visit)?.pending?.phase).toBe("admitted");
    expect(gate.beginRestore(visit, second, noEditor(visit), safety)).toBeNull();
    expect(gate.askDiscard(visit, second, safety)).toBeNull();
  });

  test("explicit close retires unadmitted preparation but detaches admitted owner; incomplete list never proves empty", () => {
    const { gate, visit } = fixture([first]);
    const preparation = gate.beginRestore(visit, first, noEditor(visit), safety);
    if (!preparation) throw new Error("Missing preparing ticket");
    expect(gate.close(visit)).not.toBeNull();
    expect(gate.view(visit)).toMatchObject({ open: false, pending: null, showPendingBadge: false });
    expect(gate.admitRestore(preparation, noEditor(visit), null, null, safety)).toBe(false);
    expect(gate.open(visit, safety)).toBe(true);
    const incomplete = gate.beginList(visit);
    if (!incomplete) throw new Error("Missing list");
    expect(gate.receiveList(incomplete, [], false)).toBe(false);
    expect(gate.view(visit)).toMatchObject({ fresh: false, confirmedEmpty: false, rows: [first] });
    expect(gate.beginRestore(visit, first, noEditor(visit), safety)).toBeNull();
    list(gate, visit, [first]);
    const attempt = restore(gate, visit);
    const focus = gate.close(visit);
    if (!focus) throw new Error("Missing focus");
    expect(gate.view(visit)).toMatchObject({ open: false, pending: { phase: "admitted" }, showPendingBadge: true });
    expect(gate.takeFocus(focus, { ...safety, safetyDialogOpen: true }, true)).toBe(false);
    expect(gate.open(visit, safety)).toBe(true);
    expect(gate.beginRestore(visit, first, noEditor(visit), safety)).toBeNull();
    expect(gate.acknowledge(attempt, ack(attempt, restored))).toBe(true);
    expect(gate.close(visit)).not.toBeNull();
    expect(gate.confirmReadback(attempt, check(attempt, restored))).toBe(true);
    expect(gate.view(visit)).toMatchObject({ open: false, pending: null, showPendingBadge: false, receipt: { row: first, publication: restored } });
    expect(gate.open(visit, safety)).toBe(true);
    expect(gate.view(visit)?.receipt?.publication).toEqual(restored);
  });

  test("prepared unadmitted restore retires at book change, stale completion cannot mutate new visit", () => {
    const { gate, visit } = fixture();
    const pending = gate.beginRestore(visit, first, noEditor(visit), safety);
    if (!pending) throw new Error("Missing preparing ticket");
    enter(gate, bookB);
    const again = enter(gate);
    list(gate, again);
    gate.open(again, safety);
    expect(gate.admitRestore(pending, noEditor(visit), null, null, safety)).toBe(false);
    expect(gate.view(again)?.pending).toBeNull();
    expect(gate.beginRestore(again, first, noEditor(again), safety)).not.toBeNull();
  });

  test.each([restored, conflict])("restore receipt stays distinct and checked before last item disappears", (publication) => {
    const { gate, visit } = fixture([first]);
    const ticket = restore(gate, visit);
    expect(gate.confirmReadback(ticket, check(ticket, publication))).toBe(false);
    expect(gate.acknowledge(ticket, ack(ticket, publication))).toBe(true);
    expect(gate.view(visit)?.rows).toEqual([first]);
    const detached = gate.close(visit);
    if (!detached) throw new Error("Missing focus on explicit detach");
    expect(gate.view(visit)).toMatchObject({ open: false, showPendingBadge: true, pending: { phase: "checking" }, confirmedEmpty: false });
    expect(gate.open(visit, safety)).toBe(true);
    expect(gate.takeFocus(detached, safety, true)).toBe(false);
    // A list omission is never a removal receipt, and does not close the window.
    list(gate, visit, []);
    expect(gate.view(visit)?.pending?.phase).toBe("checking");
    expect(gate.view(visit)?.confirmedEmpty).toBe(false);
    expect(gate.view(visit)?.receipt).toBeNull();
    expect(gate.confirmReadback(ticket, { ...check(ticket, publication), record: "missing-from-list" } as unknown as RecoveryPublicationReadback)).toBe(false);
    expect(gate.view(visit)?.pending?.phase).toBe("unresolved");
    expect(gate.confirmReadback(ticket, check(ticket, publication))).toBe(true);
    expect(gate.view(visit)).toMatchObject({ open: true, rows: [], receipt: { row: first, publication }, pending: null, confirmedEmpty: false });
    list(gate, visit, []);
    expect(gate.view(visit)?.confirmedEmpty).toBe(true);
    const focus = gate.close(visit);
    if (!focus) throw new Error("Missing explicit Done focus");
    expect(gate.takeFocus(focus, safety, true)).toBe(true);
    expect(gate.takeFocus(focus, safety, true)).toBe(false);
  });

  test("lost and malformed outcomes remain owned across A to B to A and same ids on another library", () => {
    const { gate, visit } = fixture([first]);
    const attempt = restore(gate, visit);
    expect(gate.unresolved(attempt)).toBe(true);
    const detached = gate.close(visit);
    if (!detached) throw new Error("Missing focus on explicit detach");
    expect(gate.view(visit)).toMatchObject({ open: false, showPendingBadge: true, pending: { phase: "unresolved" } });
    expect(gate.open(visit, safety)).toBe(true);
    expect(gate.askDiscard(visit, first, safety)).toBeNull();
    const b = enter(gate, bookB);
    list(gate, b, [{ ...first, bookId: bookB }]);
    gate.open(b, safety);
    const ownB = discard(gate, b, { ...first, bookId: bookB });
    expect(gate.acknowledge(attempt, ack(attempt, restored))).toBe(true);
    expect(gate.view(b)?.pending?.row.bookId).toBe(bookB);
    expect(gate.confirmReadback(attempt, { ...check(attempt, restored), library: {} })).toBe(false);
    const other = enter(gate, bookA, {});
    list(gate, other, [first]);
    gate.open(other, safety);
    expect(gate.view(other)?.pending).toBeNull();
    const again = enter(gate);
    list(gate, again, [first]);
    gate.open(again, safety);
    expect(gate.beginRestore(again, first, noEditor(again), safety)).toBeNull();
    expect(gate.askDiscard(again, first, safety)).toBeNull();
    expect(gate.acknowledge(ownB, ack(ownB, discarded))).toBe(true);
    expect(gate.confirmReadback(ownB, check(ownB, discarded))).toBe(true);
    expect(gate.view(again)?.pending?.phase).toBe("checking");
    expect(gate.confirmReadback(attempt, check(attempt, restored))).toBe(true);
    expect(gate.view(again)).toMatchObject({ open: true, receipt: { row: first, publication: restored }, pending: null });
  });

  test("wrong scope/publication and forged attempt cannot settle; positive pre-admission refusal is explicit", () => {
    const { gate, visit } = fixture([first]);
    const attempt = discard(gate, visit);
    expect(gate.acknowledge({ ...attempt }, ack(attempt, discarded))).toBe(false);
    expect(gate.acknowledge(attempt, { ...ack(attempt, discarded), row: second })).toBe(false);
    expect(gate.acknowledge(attempt, ack(attempt, restored))).toBe(false);
    expect(gate.view(visit)?.pending?.phase).toBe("unresolved");
    expect(gate.preAdmissionRefused(attempt, { ...bound(attempt), kind: "confirmed-pre-admission-refusal", library: {} })).toBe(false);
    expect(gate.preAdmissionRefused(attempt, { ...bound(attempt), kind: "confirmed-pre-admission-refusal" })).toBe(true);
    expect(gate.view(visit)).toMatchObject({ rows: [first], pending: null, receipt: null, fresh: false });
    expect(gate.askDiscard(visit, first, safety)).toBeNull();
    list(gate, visit, [first]);
    const actual = discard(gate, visit);
    expect(gate.acknowledge(actual, ack(actual, discarded))).toBe(true);
    expect(gate.preAdmissionRefused(actual, { ...bound(actual), kind: "confirmed-pre-admission-refusal" })).toBe(false);
    expect(gate.confirmReadback(actual, check(actual, discarded))).toBe(true);
    expect(gate.view(visit)).toMatchObject({ rows: [], receipt: { row: first, publication: discarded } });
    expect(gate.confirmReadback(actual, check(actual, discarded))).toBe(false);
  });

  test("normal close focus is one shot and old chooser cannot steal focus after another window/visit", () => {
    const { gate, visit } = fixture([first]);
    const focus = gate.close(visit);
    if (!focus) throw new Error("Missing focus intent");
    expect(gate.open(visit, safety)).toBe(true);
    expect(gate.takeFocus(focus, safety, true)).toBe(false);
    const blocked = gate.close(visit);
    if (!blocked) throw new Error("Missing focus intent");
    expect(gate.takeFocus(blocked, { ...safety, safetyDialogOpen: true }, true)).toBe(false);
    expect(gate.takeFocus(blocked, safety, true)).toBe(false);
    expect(gate.open(visit, safety)).toBe(true);
    const otherFocus = gate.close(visit);
    if (!otherFocus) throw new Error("Missing focus intent");
    expect(gate.takeFocus(otherFocus, safety, false)).toBe(false);
    expect(gate.takeFocus(otherFocus, safety, true)).toBe(false);
    expect(gate.open(visit, safety)).toBe(true);
    const next = gate.close(visit);
    if (!next) throw new Error("Missing focus intent");
    const replacement = enter(gate);
    expect(gate.takeFocus(next, safety, true)).toBe(false);
    expect(gate.open(replacement, safety)).toBe(true);
    expect(gate.leave(visit)).toBe(false);
    expect(gate.view(replacement)?.open).toBe(true);
  });
});
