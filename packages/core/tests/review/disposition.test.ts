import { describe, expect, test } from "bun:test";
import {
  applyDisposition, createDisposition, dispositionRecordSchema, evidenceRefKey, relateRerun
} from "../../src/review/disposition";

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

function acted(state: "ignored" | "author-resolved" | "reopen", eventId = "event_1") {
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

    const reopened = applyDisposition(ignored.record, { eventId: "e2", at: later, next: "reopen" });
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
    expect(applyDisposition(created(), { eventId: "e1", at: stamp, next: "reopen" }).status).toBe("refused");
    expect(applyDisposition(acted("ignored"), { eventId: "e2", at: later, next: "ignored" }).status).toBe("refused");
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
    const record = acted("ignored");
    expect(applyDisposition(record, { eventId: "event_1", at: later, next: "reopen" }).status).toBe("refused");
    expect(applyDisposition(record, { eventId: "e2", at: "2026-11-29T09:59:00.000Z", next: "reopen" }).status).toBe("refused");
  });

  test("refuses unknown fields, non-JSON shapes and an oversized note", () => {
    expect(applyDisposition(created(), { eventId: "e1", at: stamp, next: "ignored", extra: true }).status).toBe("refused");
    const getters = { get eventId() { return "e1"; }, at: stamp, next: "ignored" };
    expect(applyDisposition(created(), getters).status).toBe("refused");
    expect(applyDisposition(created(), {
      eventId: "e1", at: stamp, next: "ignored", note: "x".repeat(501)
    }).status).toBe("refused");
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
