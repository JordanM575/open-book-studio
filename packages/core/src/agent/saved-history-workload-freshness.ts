import { measureHistoryCompaction, type HistoryCompactionMeasurement } from "./history-compaction-measurement";
import type { HistoryInputLimits } from "./history-input-budget";
import { agentBookIdSchema, agentThreadIdSchema, type AgentThread } from "./messages";

export const SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION = "saved-history-workload-freshness-v1" as const;

/**
 * Host-owned local read fact, derived from an exact ThreadStore.readSnapshot.
 * The same opaque visit owner must also certify that the library is current.
 * This helper does not obtain, compute, or verify storage hashes itself.
 */
export interface SavedHistoryReadFact {
  readonly owner: object;
  readonly thread: AgentThread;
  readonly baseHash: string;
}

type MeasuredWorkload = Extract<HistoryCompactionMeasurement, { status: "measured" }>;
type RefusedWorkload = Extract<HistoryCompactionMeasurement, { status: "refused" }>;
type SourceRefusal = "snapshot-unavailable" | "invalid-source-binding" | "owner-changed" | "thread-changed" | "source-changed";
type DiagnosticBase = {
  readonly version: typeof SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION;
  readonly routeTokenFacts: "unverified";
  readonly dispatchAllowed: false;
  readonly writesAllowed: false;
};

export type SavedHistoryWorkloadDiagnostic = DiagnosticBase & (
  | { readonly status: "current-raw-workload"; readonly workload: MeasuredWorkload }
  | { readonly status: "refused"; readonly reason: SourceRefusal; readonly workload: null }
  | { readonly status: "refused"; readonly reason: "workload-refused"; readonly workload: RefusedWorkload }
);

type ReadBinding = {
  readonly owner: object;
  readonly bookId: string;
  readonly threadId: string;
  readonly baseHash: string;
  readonly thread: AgentThread;
};

function ownData(object: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function plainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The thread is already schema-decoded. Read only its necessary local identity fields. */
function readBinding(fact: SavedHistoryReadFact): ReadBinding | null {
  try {
    if (!plainRecord(fact)) return null;
    const owner = ownData(fact, "owner");
    const hash = ownData(fact, "baseHash");
    const descriptor = Object.getOwnPropertyDescriptor(fact, "thread");
    if (!plainRecord(owner) || !Object.isFrozen(owner) || typeof hash !== "string" || hash.length !== 64 || !/^[a-f0-9]{64}$/.test(hash) ||
        !descriptor || !("value" in descriptor)) return null;
    // The host's typed snapshot is the trusted decoded thread; the descriptor avoids
    // an accessor read. The local identity checks do not replace thread decoding.
    const thread: AgentThread = descriptor.value;
    if (!plainRecord(thread)) return null;
    const book = agentBookIdSchema.safeParse(ownData(thread, "bookId"));
    const id = agentThreadIdSchema.safeParse(ownData(thread, "id"));
    if (!book.success || !id.success || book.data.trim() !== book.data || id.data.trim() !== id.data) return null;
    return { owner, bookId: book.data, threadId: id.data, baseHash: hash, thread };
  } catch {
    return null;
  }
}

const base: DiagnosticBase = Object.freeze({
  version: SAVED_HISTORY_WORKLOAD_FRESHNESS_VERSION, routeTokenFacts: "unverified", dispatchAllowed: false, writesAllowed: false
});
function refuse(reason: SourceRefusal): SavedHistoryWorkloadDiagnostic {
  return Object.freeze({ ...base, status: "refused", reason, workload: null });
}

/**
 * Compare two trusted local snapshot facts, then measure only the fresh decoded
 * source with the existing bounded compaction diagnostic. No raw identities or
 * payloads leave the receipt. Equal counts are not source freshness; equal hashes
 * are meaningful only because the host owns exact readback and the same visit.
 * The host must retain immutable decoded facts and retire a visit on observed
 * change; this stateless helper cannot prove unobserved ABA or a storage CAS.
 * No current request, plan, consent, tokenizer, route or provider qualification.
 * This is not an arbitrary-JavaScript or Proxy sandbox.
 */
export function diagnoseSavedHistoryWorkload(
  captured: SavedHistoryReadFact | null, current: SavedHistoryReadFact | null, limits: HistoryInputLimits
): SavedHistoryWorkloadDiagnostic {
  if (captured === null || current === null) return refuse("snapshot-unavailable");
  const before = readBinding(captured);
  const after = readBinding(current);
  if (!before || !after) return refuse("invalid-source-binding");
  if (before.owner !== after.owner) return refuse("owner-changed");
  if (before.bookId !== after.bookId || before.threadId !== after.threadId) return refuse("thread-changed");
  if (before.baseHash !== after.baseHash) return refuse("source-changed");
  const workload = measureHistoryCompaction(after.thread, limits);
  if (workload.status === "refused")
    return Object.freeze({ ...base, status: "refused", reason: "workload-refused", workload });
  return Object.freeze({ ...base, status: "current-raw-workload", workload });
}
