import { describe, expect, test } from "bun:test";
import {
  applyDisposition, createDisposition, dispositionRecordSchema, evidenceRefKey, relateRerun
} from "../../src/review/disposition";
import { dispositionStateSchema as savedDispositionStateSchema } from "../../src/review/record-format";

const reportHash = "a".repeat(64);
const otherReportHash = "b".repeat(64);
const source = { bookId: "book_123456", chapterId: "ch_123456", version: 3, hash: "c".repeat(64) };
const changedSource = { ...source, version: 4, hash: "d".repeat(64) };
const ref = {
  runId: "run_1", findingId: "finding_1", evidenceId: "0", source,
  start: 10, end: 20, quote: "exact passage"
};
const stamp = "2026-11-29T10:00:00.000Z";
const later = "2026-11-29T10:01:00.000Z";

function created() {
  const result = createDisposition({ ref, reportHash });
  if (result.status !== "applied") throw new Error("fixture refused");
  return result.record;
}

function acted(state: "ignored" | "author-resolved" | "reopened", eventId = "event_1") {
  const result = applyDisposition(created(), { eventId, at: stamp, next: state });
  if (result.status !== "applied") throw new Error("fixture refused");
  return result.record;
}

describe("disposition record", () => {
  test("starts open with no events and is frozen", () => {
    const record = created();
    expect(record.state).toBe("open");
    expect(record.history).toEqual([]);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.ref)).toBe(true);
    expect(dispositionRecordSchema.safeParse(record).success).toBe(true);
  });

  test("records only explicit author transitions", () => {
    const ignored = applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", note: "Not a defect"
    });
    expect(ignored.status).toBe("applied");
    if (ignored.status !== "applied") return;
    expect(ignored.record.state).toBe("ignored");
    expect(ignored.record.history[0]?.actor).toBe("author");
    expect(ignored.record.history[0]?.note).toBe("Not a defect");

    const reopened = applyDisposition(ignored.record, { eventId: "e2", at: later, next: "reopened" });
    expect(reopened.status).toBe("applied");
    if (reopened.status !== "applied") return;
    const resolved = applyDisposition(reopened.record, { eventId: "e3", at: later, next: "author-resolved" });
    expect(resolved.status).toBe("applied");
  });

  test("refuses an unauthorised or missing-author action", () => {
    const result = applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", actor: "model"
    });
    expect(result.status).toBe("refused");
    const empty = applyDisposition(created(), { eventId: "e1", at: stamp, next: "ignored" });
    expect(empty.status).toBe("applied");
  });

  test("refuses invalid transitions, including reopening an open finding", () => {
    const reopened = applyDisposition(acted("ignored"), { eventId: "e2", at: later, next: "reopened" });
    expect(reopened.status).toBe("applied");
    if (reopened.status !== "applied") return;
    const illegal = [
      { record: created(), next: "reopened" },
      { record: created(), next: "open" },
      { record: acted("ignored"), next: "ignored" },
      { record: acted("ignored"), next: "open" },
      { record: acted("author-resolved"), next: "author-resolved" },
      { record: acted("author-resolved"), next: "open" },
      { record: reopened.record, next: "reopened" },
      { record: reopened.record, next: "open" }
    ];
    for (const [index, step] of illegal.entries()) {
      const result = applyDisposition(step.record, { eventId: `illegal_${index}`, at: later, next: step.next });
      expect(result.status).toBe("refused");
      if (result.status === "refused") expect(result.code).toBe("invalid-transition");
    }
  });

  test("refuses stale ref/report guards and stale event order", () => {
    const guarded = applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", ref: { ...ref, findingId: "finding_2" }
    });
    expect(guarded.status).toBe("refused");
    if (guarded.status === "refused") expect(guarded.code).toBe("ref-mismatch");
    const wrongReport = applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", reportHash: otherReportHash
    });
    expect(wrongReport.status).toBe("refused");
    if (wrongReport.status === "refused") expect(wrongReport.code).toBe("report-mismatch");
    const record = acted("ignored");
    const duplicate = applyDisposition(record, { eventId: "event_1", at: later, next: "reopened" });
    expect(duplicate.status).toBe("refused");
    if (duplicate.status === "refused") expect(duplicate.code).toBe("duplicate-event");
    const backward = applyDisposition(record, { eventId: "e2", at: "2026-11-29T09:59:00.000Z", next: "reopened" });
    expect(backward.status).toBe("refused");
    if (backward.status === "refused") expect(backward.code).toBe("event-order");
  });

  test("refuses unknown fields, non-JSON shapes and an oversized note", () => {
    expect(applyDisposition(created(), { eventId: "e1", at: stamp, next: "ignored", extra: true }).status).toBe("refused");
    const getters = { get eventId() { return "e1"; }, at: stamp, next: "ignored" };
    expect(applyDisposition(created(), getters).status).toBe("refused");
    // A 501-scalar note fails the action schema before the unreachable note-limit check.
    const oversized = applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", note: "x".repeat(501)
    });
    expect(oversized.status).toBe("refused");
    if (oversized.status === "refused") expect(oversized.code).toBe("invalid-action");
  });

  test("accepts a note at the 500-scalar bound", () => {
    const result = applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", note: "x".repeat(500)
    });
    expect(result.status).toBe("applied");
  });

  test("refuses a 65th event once the history holds 64 legal transitions", () => {
    // Alternating states walk legal transitions; a same-state repeat would refuse.
    let record = created();
    const base = Date.parse(stamp);
    for (let index = 1; index <= 64; index += 1) {
      const next = record.state === "ignored" ? "reopened" : "ignored";
      const at = new Date(base + index * 1000).toISOString();
      const result = applyDisposition(record, { eventId: `history_${index}`, at, next });
      expect(result.status).toBe("applied");
      if (result.status !== "applied") return;
      record = result.record;
    }
    expect(record.history).toHaveLength(64);
    const overflow = applyDisposition(record, {
      eventId: "history_65",
      at: new Date(base + 65 * 1000).toISOString(),
      next: record.state === "ignored" ? "reopened" : "ignored"
    });
    expect(overflow.status).toBe("refused");
    if (overflow.status === "refused") expect(overflow.code).toBe("history-limit");
  });

  test("evidence identity is exact, not quote-search relocatable", () => {
    const key = evidenceRefKey(ref);
    expect(evidenceRefKey({ ...ref })).toBe(key);
    expect(evidenceRefKey({ ...ref, source: changedSource })).not.toBe(key);
    expect(evidenceRefKey({ ...ref, start: 11 })).not.toBe(key);
    expect(evidenceRefKey({ ...ref, quote: "another passage" })).not.toBe(key);
    expect(() => evidenceRefKey({ ...ref, end: 10 })).toThrow();
  });
});

describe("state-name reconciliation", () => {
  test("every pure state name is a saved disposition state name", () => {
    const reopened = applyDisposition(acted("ignored"), { eventId: "e2", at: later, next: "reopened" });
    expect(reopened.status).toBe("applied");
    if (reopened.status !== "applied") return;
    for (const record of [created(), acted("ignored"), acted("author-resolved"), reopened.record]) {
      expect(savedDispositionStateSchema.safeParse(record.state).success).toBe(true);
    }
  });

  test("every legal pure transition target names the same saved state", () => {
    const reopened = applyDisposition(acted("ignored"), { eventId: "e2", at: later, next: "reopened" });
    expect(reopened.status).toBe("applied");
    if (reopened.status !== "applied") return;
    const legal = [
      { record: created(), next: "ignored" },
      { record: created(), next: "author-resolved" },
      { record: acted("ignored"), next: "reopened" },
      { record: acted("ignored"), next: "author-resolved" },
      { record: acted("author-resolved"), next: "reopened" },
      { record: acted("author-resolved"), next: "ignored" },
      { record: reopened.record, next: "ignored" },
      { record: reopened.record, next: "author-resolved" }
    ];
    for (const [index, step] of legal.entries()) {
      const result = applyDisposition(step.record, { eventId: `legal_${index}`, at: later, next: step.next });
      expect(result.status).toBe("applied");
      if (result.status !== "applied") continue;
      expect(savedDispositionStateSchema.safeParse(result.record.state).success).toBe(true);
    }
  });

  test("histories the saved side permits but the pure table forbids refuse on replay", () => {
    const event = (eventId: string, at: string, state: string) => ({ eventId, at, actor: "author", state });
    const withHistory = (state: string, history: unknown[]) => ({ ...created(), state, history });
    const current = {
      runId: "run_2", startedAt: later, source, profileId: "reader_1", profileVersion: 1,
      priorRef: ref, improvementClaimed: false
    };
    const records = [
      withHistory("reopened", [event("e1", stamp, "reopened")]),
      withHistory("open", [event("e1", stamp, "ignored"), event("e2", later, "open")]),
      withHistory("ignored", [event("e1", stamp, "ignored"), event("e2", later, "ignored")])
    ];
    for (const record of records) {
      const applied = applyDisposition(record, { eventId: "e9", at: later, next: "author-resolved" });
      expect(applied.status).toBe("refused");
      if (applied.status === "refused") expect(applied.code).toBe("invalid-history");
      const related = relateRerun(record, current);
      expect(related.status).toBe("refused");
      if (related.status === "refused") expect(related.code).toBe("invalid-history");
    }
  });
});

describe("stored record history validation", () => {
  const event = (eventId: string, at: string, state: string) => ({ eventId, at, actor: "author", state });
  const withHistory = (state: string, history: unknown[]) => ({ ...created(), state, history });
  const current = {
    runId: "run_2", startedAt: later, source, profileId: "reader_1", profileVersion: 1,
    priorRef: ref, improvementClaimed: false
  };

  test("replays a consistent stored history before either operation accepts it", () => {
    const record = withHistory("ignored", [event("e1", stamp, "ignored")]);
    expect(applyDisposition(record, { eventId: "e2", at: later, next: "reopened" }).status).toBe("applied");
    expect(relateRerun(record, current).status).toBe("related");
  });

  test("refuses a resolved state with no author event", () => {
    const record = withHistory("author-resolved", []);
    const applied = applyDisposition(record, { eventId: "e2", at: later, next: "reopened" });
    const related = relateRerun(record, current);
    expect(applied.status).toBe("refused");
    if (applied.status === "refused") expect(applied.code).toBe("invalid-history");
    expect(related.status).toBe("refused");
    if (related.status === "refused") expect(related.code).toBe("invalid-history");
  });

  test("refuses duplicate ids, backward times, illegal steps and a final-state mismatch", () => {
    const cases = [
      withHistory("reopened", [event("e1", stamp, "ignored"), event("e1", later, "reopened")]),
      withHistory("reopened", [event("e2", later, "ignored"), event("e1", stamp, "reopened")]),
      withHistory("reopened", [event("e1", stamp, "reopened")]),
      withHistory("author-resolved", [event("e1", stamp, "ignored")])
    ];
    for (const record of cases) {
      const applied = applyDisposition(record, { eventId: "e9", at: later, next: "ignored" });
      const related = relateRerun(record, current);
      expect(applied.status).toBe("refused");
      if (applied.status === "refused") expect(applied.code).toBe("invalid-history");
      expect(related.status).toBe("refused");
      if (related.status === "refused") expect(related.code).toBe("invalid-history");
    }
  });

  test("refuses stored histories that still use the old reopen spelling", () => {
    // Deliberate old-spelling fixtures: the rename offers no silent alias, so a stored
    // "reopen" state fails schema decode before replay and refuses invalid-record.
    const records = [
      withHistory("reopen", [event("e1", stamp, "ignored")]),
      withHistory("ignored", [event("e1", stamp, "reopen")])
    ];
    for (const record of records) {
      const applied = applyDisposition(record, { eventId: "e9", at: later, next: "author-resolved" });
      expect(applied.status).toBe("refused");
      if (applied.status === "refused") expect(applied.code).toBe("invalid-record");
      const related = relateRerun(record, current);
      expect(related.status).toBe("refused");
      if (related.status === "refused") expect(related.code).toBe("invalid-record");
    }
  });
});

describe("rerun relation", () => {
  const current = {
    runId: "run_2", startedAt: later, source, profileId: "reader_1", profileVersion: 1,
    priorRef: ref, improvementClaimed: true
  };

  test("same-source rerun has a new open state and never inherits disposition", () => {
    const prior = acted("author-resolved");
    const result = relateRerun(prior, { ...current, improvementClaimed: false });
    expect(result.status).toBe("related");
    if (result.status !== "related") return;
    expect(result.relation.kind).toBe("same-source");
    expect(result.relation.priorState).toBe("author-resolved");
    expect(result.relation.currentState).toBe("open");
    expect(result.relation.inherited).toBe(false);
    expect(result.relation.improvementClaimed).toBe(false);
    expect(result.relation.currentRunId).toBe("run_2");
    expect(Object.isFrozen(result.relation)).toBe(true);
  });

  test("refuses a same-source rerun that claims improvement", () => {
    const result = relateRerun(acted("ignored"), current);
    expect(result.status).toBe("refused");
    if (result.status === "refused") expect(result.code).toBe("improvement-unauthorized");
  });

  test("changed source may claim improvement but still starts open", () => {
    const result = relateRerun(acted("ignored"), { ...current, source: changedSource });
    expect(result.status).toBe("related");
    if (result.status !== "related") return;
    expect(result.relation.kind).toBe("changed-source");
    expect(result.relation.improvementClaimed).toBe(true);
    expect(result.relation.currentState).toBe("open");
    expect(result.relation.priorState).toBe("ignored");
  });

  test("refuses missing exact relation, same run id and time regression", () => {
    expect(relateRerun(acted("ignored"), { ...current, priorRef: { ...ref, findingId: "finding_2" } }).status).toBe("refused");
    expect(relateRerun(acted("ignored"), { ...current, runId: "run_1" }).status).toBe("refused");
    expect(relateRerun(acted("ignored"), { ...current, startedAt: "2026-11-29T09:59:00.000Z" }).status).toBe("refused");
    expect(relateRerun(acted("ignored"), { ...current, profileVersion: 0 }).status).toBe("refused");
    expect(relateRerun(acted("ignored"), { ...current, improvementClaimed: "yes" as unknown as boolean }).status).toBe("refused");
  });

  test("a disappearing source does not auto-resolve or move a disposition", () => {
    const prior = acted("ignored");
    const result = relateRerun(prior, { ...current, source: changedSource, improvementClaimed: false });
    expect(result.status).toBe("related");
    if (result.status !== "related") return;
    expect(result.relation.currentState).toBe("open");
    expect(prior.state).toBe("ignored");
  });

  test("relation keys differ by target identity and run", () => {
    const first = relateRerun(acted("ignored"), { ...current, improvementClaimed: false });
    const second = relateRerun(acted("ignored"), { ...current, runId: "run_3", improvementClaimed: false });
    expect(first.status).toBe("related");
    expect(second.status).toBe("related");
    if (first.status !== "related" || second.status !== "related") return;
    expect(first.relation.relationKey).not.toBe(second.relation.relationKey);
  });
});

describe("module closure", () => {
  test("imports no provider, Library, filesystem or app/editor module", async () => {
    const source = await Bun.file(new URL("../../src/review/disposition.ts", import.meta.url)).text();
    const specifiers = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    expect(specifiers.sort()).toEqual(["./contract", "./sources", "zod"]);
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/node:fs|node:path|electron|ipcRenderer|window\.studio/);
  });
});
