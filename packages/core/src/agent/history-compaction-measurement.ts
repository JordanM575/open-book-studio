import { compactHistory } from "./history";
import {
  measureStoredHistoryInput, type HistoryInputBudgetReceipt, type HistoryInputCounts, type HistoryInputLimits
} from "./history-input-budget";
import type { AgentThread } from "./messages";

export const HISTORY_COMPACTION_MEASUREMENT_VERSION = "stored-history-compaction-v1" as const;
type InputRefusal = Extract<HistoryInputBudgetReceipt, { status: "refused" }>["reason"];
type CompactionRefusal =
  | { readonly stage: "preflight" | "compacted"; readonly reason: InputRefusal }
  | { readonly stage: "compaction"; readonly reason: "compaction-failed" | "unexpected-compaction" };

export type HistoryCompactionMeasurement =
  | {
      readonly version: typeof HISTORY_COMPACTION_MEASUREMENT_VERSION;
      readonly status: "measured";
      readonly before: Readonly<HistoryInputCounts>;
      readonly after: Readonly<HistoryInputCounts>;
      readonly compactedMessages: number;
      readonly dispatchAllowed: false;
    }
  | ({
      readonly version: typeof HISTORY_COMPACTION_MEASUREMENT_VERSION;
      readonly status: "refused";
      readonly before: null;
      readonly after: null;
      readonly compactedMessages: null;
      readonly dispatchAllowed: false;
    } & CompactionRefusal);

function refuse(failure: CompactionRefusal): HistoryCompactionMeasurement {
  return Object.freeze({
    version: HISTORY_COMPACTION_MEASUREMENT_VERSION, status: "refused",
    ...failure, before: null, after: null, compactedMessages: null, dispatchAllowed: false
  });
}

/**
 * Non-authorizing workload comparison on one trusted, schema-decoded local thread.
 * Bound raw text/part/message work before calling the existing default compactor.
 * The decoded schema is a prerequisite for the compactor's tool-name and message
 * fields; this is not an arbitrary-JavaScript validator or a Proxy sandbox.
 * Both measurements count raw text parts and possible LF separators only.
 * Compaction can increase text through generated summaries. This is neither the
 * runtime's final model messages (including current guidance), SDK/wire, nor tokens.
 * No payload, source text, provider route, or compacted messages leave the receipt.
 */
export function measureHistoryCompaction(
  thread: AgentThread, limits: HistoryInputLimits
): HistoryCompactionMeasurement {
  let before: HistoryInputBudgetReceipt;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(thread, "messages");
    if (!descriptor || !("value" in descriptor)) return refuse({ stage: "preflight", reason: "invalid-history" });
    before = measureStoredHistoryInput(descriptor.value, limits);
  } catch {
    return refuse({ stage: "preflight", reason: "invalid-history" });
  }
  if (before.status === "refused") return refuse({ stage: "preflight", reason: before.reason });

  try {
    const compacted = compactHistory(thread);
    const after = measureStoredHistoryInput(compacted.messages, limits);
    if (after.status === "refused") return refuse({ stage: "compacted", reason: after.reason });
    if (!Number.isSafeInteger(compacted.compacted) || compacted.compacted < 0 ||
        compacted.compacted > before.counts.messages || after.counts.messages !== before.counts.messages)
      return refuse({ stage: "compaction", reason: "unexpected-compaction" });
    return Object.freeze({
      version: HISTORY_COMPACTION_MEASUREMENT_VERSION, status: "measured",
      before: before.counts, after: after.counts, compactedMessages: compacted.compacted, dispatchAllowed: false
    });
  } catch {
    return refuse({ stage: "compaction", reason: "compaction-failed" });
  }
}
