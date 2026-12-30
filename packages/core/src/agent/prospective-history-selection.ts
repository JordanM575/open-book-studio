import type { AgentTurnInput } from "../agent";
import { agentBookIdSchema, agentGuidanceTextSchema, agentMessageSchema, agentModeSchema, agentThreadIdSchema, messageText, type AgentMessage, type AgentThread } from "./messages";
import { HISTORY_INPUT_HARD_LIMITS, measureStoredHistoryInput, type HistoryInputBudgetReceipt, type HistoryInputLimits } from "./history-input-budget";

export const PROSPECTIVE_HISTORY_VERSION = "prospective-history-selection-v1" as const;
type SelectionInput = Pick<AgentTurnInput, "bookId" | "threadId" | "prompt" | "history"> &
  Partial<Pick<AgentTurnInput, "mode" | "guidance">>;
type Refusal = "invalid-request" | "source-unavailable" | "source-mismatch" | "seed-limit" | "history-refused";
type Measured = Extract<HistoryInputBudgetReceipt, { status: "measured" }>;
type Base = { readonly version: typeof PROSPECTIVE_HISTORY_VERSION; readonly dispatchAllowed: false; readonly writesAllowed: false };
export type ProspectiveHistoryReceipt = Base & (
  | { readonly status: "projected"; readonly source: "saved" | "seed"; readonly selection: "reuse" | "append";
      readonly before: Measured["counts"]; readonly after: Measured["counts"] }
  | { readonly status: "refused"; readonly reason: Refusal }
);
const base: Base = Object.freeze({ version: PROSPECTIVE_HISTORY_VERSION, dispatchAllowed: false, writesAllowed: false });
function refuse(reason: Refusal): ProspectiveHistoryReceipt {
  return Object.freeze({ ...base, status: "refused", reason });
}
const MAX_TEXT_UNITS = 200_000;
const FIXTURE_TIME = "2000-01-01T00:00:00.000Z";

/**
 * Nonmutating diagnostic for trusted immutable, decoded saved history and captured
 * input. Mirrors the bounded accepted subset of prepareThread at runtime
 * 781de2b0; the runtime still owns the actual selection, IDs, timestamp, writes
 * and plan/approval maintenance. Does not read storage or prove hash/visit/CAS.
 * No payload leaves the result. Counts omit guidance bytes just like the
 * existing raw-history measurement; they are not compacted/wire/token facts.
 * Not a hostile JavaScript sandbox. Diagnostic limits may refuse otherwise
 * valid submissions; never silently trim history beyond the runtime's own
 * prompt/seed whitespace rule.
 */
export function projectProspectiveHistory(
  input: SelectionInput, saved: AgentThread | null, limits: HistoryInputLimits, options: { forceNew?: boolean } = {}
): ProspectiveHistoryReceipt {
  try {
    if (!agentBookIdSchema.safeParse(input.bookId).success ||
        typeof input.prompt !== "string" || input.prompt.length > MAX_TEXT_UNITS ||
        (input.mode !== undefined && !agentModeSchema.safeParse(input.mode).success) ||
        (input.guidance !== undefined && !agentGuidanceTextSchema.safeParse(input.guidance).success) ||
        (options.forceNew !== undefined && typeof options.forceNew !== "boolean")) return refuse("invalid-request");
    const prompt = input.prompt.trim();
    if (!prompt) return refuse("invalid-request");

    const threadId = input.threadId;
    if (threadId !== undefined && threadId !== null && !agentThreadIdSchema.safeParse(threadId).success)
      return refuse("invalid-request");
    const source = threadId ? "saved" : "seed";
    let messages: AgentMessage[];
    if (source === "saved") {
      if (!saved) return refuse("source-unavailable");
      if (saved.bookId !== input.bookId || saved.id !== threadId) return refuse("source-mismatch");
      messages = saved.messages;
    } else {
      if (saved !== null) return refuse("source-mismatch");
      messages = [];
      const history = input.history ?? [];
      if (!Array.isArray(history) || history.length > HISTORY_INPUT_HARD_LIMITS.messages) return refuse("seed-limit");
      let rawUnits = 0;
      // A raw bounded input scan also covers whitespace that will be skipped.
      for (let index = 0; index < history.length; index++) {
        const turn = history[index];
        if (!turn || (turn.role !== "user" && turn.role !== "assistant") || typeof turn.text !== "string")
          return refuse("invalid-request");
        if (turn.text.length > MAX_TEXT_UNITS || turn.text.length > HISTORY_INPUT_HARD_LIMITS.textBytes - rawUnits)
          return refuse("seed-limit");
        rawUnits += turn.text.length;
        const text = turn.text.trim();
        if (!text) continue;
        messages.push(agentMessageSchema.parse({
          id: "msg_projection" + index, role: turn.role, parts: [{ type: "text", text }], createdAt: FIXTURE_TIME
        }));
      }
    }

    const before = measureStoredHistoryInput(messages, limits);
    if (before.status !== "measured") return refuse("history-refused");

    // This is the exact existing prepareThread selection predicate, evaluated
    // only after the bounded raw measurement, not a replacement dispatch policy.
    const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
    const last = messages[lastUserIndex];
    const failedAttempts = messages.slice(lastUserIndex + 1);
    if (!options.forceNew && last && messageText(last) === prompt && last.mode === input.mode &&
        last.parts.find((part) => part.type === "guidance")?.text === input.guidance &&
        failedAttempts.every((message) => message.role === "assistant" &&
          message.parts.some((part) => part.type === "error" && part.code !== "stopped"))) {
      return Object.freeze({ ...base, status: "projected", source, selection: "reuse", before: before.counts, after: before.counts });
    }

    const next = agentMessageSchema.parse({
      id: "msg_projection-request", role: "user", mode: input.mode,
      parts: [{ type: "text", text: prompt }, ...(input.guidance !== undefined ? [{ type: "guidance", text: input.guidance }] : [])],
      createdAt: FIXTURE_TIME
    });
    const after = measureStoredHistoryInput([...messages, next], limits);
    if (after.status !== "measured") return refuse("history-refused");
    return Object.freeze({ ...base, status: "projected", source, selection: "append", before: before.counts, after: after.counts });
  } catch {
    return refuse("invalid-request");
  }
}
