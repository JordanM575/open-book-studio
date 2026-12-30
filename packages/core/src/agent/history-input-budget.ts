import { AGENT_PART_TYPES } from "./messages";

/**
 * Pure pre-compaction workload measurement for trusted decoded stored messages.
 * It counts raw text parts and possible LF separators only. No stored tool
 * input/output, files, reasoning, approval payloads or guidance are projected.
 * This is not the compacted history, SDK JSON, wire bytes, tokens or admission.
 * Host-owned decoding remains prerequisite; this is not a hostile Proxy sandbox.
 */
export const HISTORY_INPUT_BUDGET_VERSION = "stored-history-text-v1" as const;
export const HISTORY_INPUT_HARD_LIMITS = Object.freeze({
  messages: 2000,
  parts: 20_000,
  textBytes: 4 * 1024 * 1024
});
const MAX_PARTS_PER_MESSAGE = 1000;
const MAX_TEXT_PART_UNITS = 200_000;

export interface HistoryInputLimits {
  readonly messages: number;
  readonly parts: number;
  readonly textBytes: number;
}
export interface HistoryInputCounts {
  readonly messages: number;
  readonly userMessages: number;
  readonly assistantMessages: number;
  readonly parts: number;
  readonly textParts: number;
  readonly nontextParts: number;
  readonly rawTextBytes: number;
  /** One LF between every text part, including across messages; no trim. */
  readonly separatorBytes: number;
  readonly textWithSeparatorsBytes: number;
}
type HistoryInputRefusal = "invalid-limits" | "invalid-history" | "message-limit" | "part-limit" | "text-budget-exceeded";
export type HistoryInputBudgetReceipt =
  | { readonly version: typeof HISTORY_INPUT_BUDGET_VERSION; readonly status: "measured";
      readonly counts: Readonly<HistoryInputCounts>; readonly dispatchAllowed: false }
  | { readonly version: typeof HISTORY_INPUT_BUDGET_VERSION; readonly status: "refused";
      readonly reason: HistoryInputRefusal; readonly counts: null; readonly dispatchAllowed: false };

function refuse(reason: HistoryInputRefusal): HistoryInputBudgetReceipt {
  return Object.freeze({ version: HISTORY_INPUT_BUDGET_VERSION, status: "refused", reason, counts: null, dispatchAllowed: false });
}
function ownData(object: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
function plainRecord(value: unknown): value is object {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function denseArrayLength(value: unknown): number | null {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertyDescriptor(value, Symbol.iterator)) return null;
  const length = ownData(value, "length");
  return typeof length === "number" && Number.isSafeInteger(length) && length >= 0 ? length : null;
}
function ownLimit(value: object, key: keyof HistoryInputLimits): number | null {
  const limit = ownData(value, key);
  return typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 && limit <= HISTORY_INPUT_HARD_LIMITS[key]
    ? limit : null;
}
const partTypes = new Set<string>(AGENT_PART_TYPES);

/** Never truncate a message or return a partial measured receipt. */
export function measureStoredHistoryInput(messages: unknown, limits: HistoryInputLimits): HistoryInputBudgetReceipt {
  let messageLimit: number | null, partLimit: number | null, textLimit: number | null;
  try {
    if (!plainRecord(limits)) return refuse("invalid-limits");
    messageLimit = ownLimit(limits, "messages");
    partLimit = ownLimit(limits, "parts");
    textLimit = ownLimit(limits, "textBytes");
  } catch {
    return refuse("invalid-limits");
  }
  if (messageLimit === null || partLimit === null || textLimit === null) return refuse("invalid-limits");
  try {
    const messageCount = denseArrayLength(messages);
    if (messageCount === null || !Array.isArray(messages)) return refuse("invalid-history");
    if (messageCount > messageLimit) return refuse("message-limit");
    const encoder = new TextEncoder();
    let userMessages = 0, assistantMessages = 0, partCount = 0, textParts = 0;
    let rawTextBytes = 0, separatorBytes = 0;
    for (let index = 0; index < messageCount; index++) {
      const message = ownData(messages, String(index));
      if (!plainRecord(message)) return refuse("invalid-history");
      const role = ownData(message, "role");
      if (role === "user") userMessages++;
      else if (role === "assistant") assistantMessages++;
      else return refuse("invalid-history");
      const parts = ownData(message, "parts");
      const length = denseArrayLength(parts);
      if (length === null || !Array.isArray(parts) || length < 1 || length > MAX_PARTS_PER_MESSAGE) return refuse("invalid-history");
      if (length > partLimit - partCount) return refuse("part-limit");
      partCount += length;
      for (let partIndex = 0; partIndex < length; partIndex++) {
        const part = ownData(parts, String(partIndex));
        if (!plainRecord(part)) return refuse("invalid-history");
        const kind = ownData(part, "type");
        if (typeof kind !== "string" || !partTypes.has(kind)) return refuse("invalid-history");
        if (kind !== "text") continue;
        const text = ownData(part, "text");
        if (typeof text !== "string" || text.length < 1 || text.length > MAX_TEXT_PART_UNITS) return refuse("invalid-history");
        const separator = textParts === 0 ? 0 : 1;
        const remaining = textLimit - rawTextBytes - separatorBytes - separator;
        // UTF-8 bytes are never fewer than UTF-16 code units here. Reject
        // oversized input before allocating even one encoded text buffer.
        if (text.length > remaining) return refuse("text-budget-exceeded");
        const bytes = encoder.encode(text).byteLength;
        if (bytes > remaining) return refuse("text-budget-exceeded");
        rawTextBytes += bytes;
        separatorBytes += separator;
        textParts++;
      }
    }
    const counts = Object.freeze({
      messages: messageCount, userMessages, assistantMessages, parts: partCount, textParts,
      nontextParts: partCount - textParts, rawTextBytes, separatorBytes,
      textWithSeparatorsBytes: rawTextBytes + separatorBytes
    });
    return Object.freeze({ version: HISTORY_INPUT_BUDGET_VERSION, status: "measured", counts, dispatchAllowed: false });
  } catch {
    return refuse("invalid-history");
  }
}
