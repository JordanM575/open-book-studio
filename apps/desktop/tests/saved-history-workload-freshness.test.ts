import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { agentThreadSchema, type AgentThread } from "@ai-book-studio/core/agent/messages";
import { measureHistoryCompaction } from "@ai-book-studio/core/agent/history-compaction-measurement";
import { HISTORY_INPUT_HARD_LIMITS } from "@ai-book-studio/core/agent/history-input-budget";
import {
  diagnoseSavedHistoryWorkload, SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION,
  type SavedHistoryReadFact, type SavedHistoryWorkloadDiagnostic
} from "@ai-book-studio/core/agent/saved-history-workload-freshness";

const at = "2026-12-29T00:00:00.000Z";
const owner = Object.freeze({});
const limits = HISTORY_INPUT_HARD_LIMITS;
function thread(text: string, bookId = "book_fresh0001", id = "thread_fresh0001"): AgentThread {
  return agentThreadSchema.parse({
    schemaVersion: 1, id, bookId, title: "Synthetic freshness fixture", createdAt: at, updatedAt: at,
    messages: [{ id: "msg_fresh0001", role: "user", parts: [{ type: "text", text }], createdAt: at }]
  });
}
// Synthetic exact JSON bytes only; actual host readSnapshot supplies its own raw file hash.
function fact(value: AgentThread, visit = owner): SavedHistoryReadFact {
  return { owner: visit, thread: value, baseHash: createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex") };
}
type RefusedSource = Extract<SavedHistoryWorkloadDiagnostic, { status: "refused"; workload: null }>;
function refused(reason: RefusedSource["reason"]): RefusedSource {
  return {
    version: SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION, status: "refused", reason, workload: null,
    routeTokenFacts: "unverified", dispatchAllowed: false, writesAllowed: false
  };
}

describe("saved history source freshness is not route admission", () => {
  test("same exact local owner and independently decoded raw source return only its existing bounded workload", () => {
    const original = thread("Synthetic private words 🚢");
    const captured = fact(original);
    const current = fact(agentThreadSchema.parse(JSON.parse(JSON.stringify(original))));
    expect(current.thread === captured.thread).toBe(false);
    expect(current.baseHash).toBe(captured.baseHash);
    const before = JSON.stringify(captured.thread);
    const result = diagnoseSavedHistoryWorkload(captured, current, limits);
    const workload = measureHistoryCompaction(current.thread, limits);
    if (workload.status !== "measured") throw new Error("Expected measured fixture workload");
    expect(result).toEqual({
      version: SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION, status: "current-raw-workload",
      workload,
      routeTokenFacts: "unverified", dispatchAllowed: false, writesAllowed: false
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(captured.thread)).toBe(before);
    const serialized = JSON.stringify(result);
    for (const privateValue of [original.id, original.bookId, captured.baseHash, "Synthetic private words"])
      expect(serialized).not.toContain(privateValue);
  });

  test("same counts with a different raw source hash are not a current receipt", () => {
    const a = fact(thread("red lamp"));
    const b = fact(thread("tan lamp"));
    expect(b.baseHash === a.baseHash).toBe(false);
    expect(measureHistoryCompaction(a.thread, limits)).toEqual(measureHistoryCompaction(b.thread, limits));
    expect(diagnoseSavedHistoryWorkload(a, b, limits)).toEqual(refused("source-changed"));
    // The decoded readback is deliberately malformed after decoding here: stale
    // identity must refuse before even asking the existing workload helper to read.
    let reads = 0;
    Object.defineProperty(b.thread, "messages", { get: () => { reads++; throw new Error("Unexpected old read"); } });
    expect(diagnoseSavedHistoryWorkload(a, b, limits)).toEqual(refused("source-changed"));
    expect(reads).toBe(0);
  });

  test("same source hash cannot substitute a different host visit or thread identity", () => {
    const captured = fact(thread("one"));
    const otherOwner = fact(thread("one"), Object.freeze({}));
    expect(otherOwner.baseHash).toBe(captured.baseHash);
    expect(diagnoseSavedHistoryWorkload(captured, otherOwner, limits)).toEqual(refused("owner-changed"));
    const otherBook = { ...fact(thread("one", "book_fresh0002")), baseHash: captured.baseHash };
    const otherThread = { ...fact(thread("one", "book_fresh0001", "thread_fresh0002")), baseHash: captured.baseHash };
    expect(diagnoseSavedHistoryWorkload(captured, otherBook, limits)).toEqual(refused("thread-changed"));
    expect(diagnoseSavedHistoryWorkload(captured, otherThread, limits)).toEqual(refused("thread-changed"));
    // A returned visit uses a new opaque owner even if its decoded facts look equal.
    const returned = fact(thread("one"), Object.freeze({}));
    expect(diagnoseSavedHistoryWorkload(captured, returned, limits)).toEqual(refused("owner-changed"));
  });

  test("unavailable or malformed source facts fail closed without accessor reads", () => {
    const captured = fact(thread("one"));
    expect(diagnoseSavedHistoryWorkload(captured, null, limits)).toEqual(refused("snapshot-unavailable"));
    expect(diagnoseSavedHistoryWorkload(null, captured, limits)).toEqual(refused("snapshot-unavailable"));
    let reads = 0;
    const accessor = { ...captured };
    Object.defineProperty(accessor, "baseHash", { get: () => { reads++; return captured.baseHash; } });
    const invalidThread = { ...captured, thread: { ...captured.thread, id: "invalid" } };
    for (const invalid of [accessor, { ...captured, owner: {} }, { ...captured, baseHash: "unknown" },
      { ...captured, baseHash: captured.baseHash + "\n" }, invalidThread])
      expect(diagnoseSavedHistoryWorkload(captured, invalid, limits)).toEqual(refused("invalid-source-binding"));
    expect(reads).toBe(0);
  });

  test("exact source equality does not turn a bounded-workload refusal into qualification", () => {
    const captured = fact(thread("red lamp"));
    const small = { ...limits, textBytes: 1 };
    const result = diagnoseSavedHistoryWorkload(captured, fact(thread("red lamp")), small);
    const workload = measureHistoryCompaction(captured.thread, small);
    if (workload.status !== "refused") throw new Error("Expected refused fixture workload");
    expect(result).toEqual({
      version: SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION, status: "refused", reason: "workload-refused",
      workload,
      routeTokenFacts: "unverified", dispatchAllowed: false, writesAllowed: false
    });
  });
});
