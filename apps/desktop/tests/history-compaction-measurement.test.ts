import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { compactHistory, HISTORY_RECENT_TURNS, HISTORY_USER_MAX_CHARS } from "@ai-book-studio/core/agent/history";
import { HISTORY_INPUT_HARD_LIMITS, type HistoryInputBudgetReceipt, type HistoryInputLimits } from "@ai-book-studio/core/agent/history-input-budget";
import {
  measureHistoryCompaction, HISTORY_COMPACTION_MEASUREMENT_VERSION,
  type HistoryCompactionMeasurement
} from "@ai-book-studio/core/agent/history-compaction-measurement";
import { agentThreadSchema, type AgentMessage, type AgentPart, type AgentThread } from "@ai-book-studio/core/agent/messages";

const at = "2026-12-29T00:00:00.000Z";
const limits: HistoryInputLimits = HISTORY_INPUT_HARD_LIMITS;
function decodedThread(count: number, userText: string, assistantText?: string): AgentThread {
  const messages = Array.from({ length: count }, (_, index) => {
    const suffix = String(index).padStart(4, "0");
    const parts: AgentPart[] = [
      { type: "tool-call", id: `call_${suffix}`, name: "read_chapter", input: { synthetic: "private-fixture-input" } },
      { type: "tool-result", id: `call_${suffix}`, name: "read_chapter", output: { synthetic: "private-fixture-output" } }
    ];
    if (assistantText !== undefined) parts.push({ type: "text", text: assistantText });
    return [
      { id: `msg_${String(index * 2 + 1).padStart(8, "0")}`, role: "user", parts: [{ type: "text", text: userText }], createdAt: at },
      { id: `msg_${String(index * 2 + 2).padStart(8, "0")}`, role: "assistant", parts, createdAt: at }
    ];
  }).flat();
  return agentThreadSchema.parse({
    schemaVersion: 1, id: "thread_budget0001", bookId: "book_budget0001",
    title: "Synthetic history workload", createdAt: at, updatedAt: at, messages
  });
}

function independentTextBytes(messages: AgentMessage[]): { rawTextBytes: number; separatorBytes: number; textWithSeparatorsBytes: number } {
  const texts: string[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "text") texts.push(part.text);
    }
  }
  const separatorBytes = Math.max(0, texts.length - 1);
  const joined = Buffer.byteLength(texts.join("\n"), "utf8");
  return { rawTextBytes: joined - separatorBytes, separatorBytes, textWithSeparatorsBytes: joined };
}

type Refusal = Extract<HistoryCompactionMeasurement, { status: "refused" }>;
type InputRefusal = Extract<HistoryInputBudgetReceipt, { status: "refused" }>["reason"];
function refused(stage: "preflight" | "compacted", reason: InputRefusal): Refusal {
  return {
    version: HISTORY_COMPACTION_MEASUREMENT_VERSION, status: "refused", stage, reason,
    before: null, after: null, compactedMessages: null, dispatchAllowed: false
  };
}

describe("bounded stored history compaction comparison", () => {
  test("actual default compactor retains six newest turns and measures old multilingual text without changing the saved thread", () => {
    const thread = decodedThread(100, "日本語 العربية 🚢 " + "x".repeat(HISTORY_USER_MAX_CHARS), "答え " + "a".repeat(300));
    const original = JSON.stringify(thread);
    const actual = compactHistory(thread);
    expect(actual.compacted).toBe(2 * (100 - HISTORY_RECENT_TURNS));
    expect(actual.messages).toHaveLength(thread.messages.length);
    for (let index = thread.messages.length - 2 * HISTORY_RECENT_TURNS; index < thread.messages.length; index++)
      expect(actual.messages[index]).toBe(thread.messages[index]);
    const receipt = measureHistoryCompaction(thread, limits);
    expect(receipt).toEqual({
      version: HISTORY_COMPACTION_MEASUREMENT_VERSION, status: "measured", compactedMessages: 188, dispatchAllowed: false,
      before: { messages: 200, userMessages: 100, assistantMessages: 100, parts: 400, textParts: 200, nontextParts: 200,
        ...independentTextBytes(thread.messages) },
      after: { messages: 200, userMessages: 100, assistantMessages: 100, parts: 212, textParts: 200, nontextParts: 12,
        ...independentTextBytes(actual.messages) }
    });
    expect(JSON.stringify(thread)).toBe(original);
    expect(JSON.stringify(receipt)).not.toContain("private-fixture");
    expect(JSON.stringify(receipt)).not.toContain("read_chapter");
    expect(Object.isFrozen(receipt)).toBe(true);
    if (receipt.status === "measured") {
      expect(Object.isFrozen(receipt.before)).toBe(true);
      expect(Object.isFrozen(receipt.after)).toBe(true);
    }
  });

  test("short and empty decoded history have unchanged raw measurements", () => {
    for (const count of [0, HISTORY_RECENT_TURNS]) {
      const thread = decodedThread(count, "  é 🚢  ", "Synthetic reply");
      expect(compactHistory(thread).messages).toBe(thread.messages);
      const receipt = measureHistoryCompaction(thread, limits);
      expect(receipt.status).toBe("measured");
      if (receipt.status !== "measured") throw new Error("Expected a measured fixture");
      expect(receipt.compactedMessages).toBe(0);
      expect(receipt.after).toEqual(receipt.before);
      expect(receipt.before).toMatchObject({ messages: 2 * count, ...independentTextBytes(thread.messages) });
      expect(receipt.dispatchAllowed).toBe(false);
    }
  });

  test("raw refusal stops before compaction even when the default compactor would shorten old text", () => {
    const thread = decodedThread(HISTORY_RECENT_TURNS + 1, "x".repeat(5000), "Synthetic reply");
    const original = JSON.stringify(thread);
    const raw = independentTextBytes(thread.messages).textWithSeparatorsBytes;
    const compacted = independentTextBytes(compactHistory(thread).messages).textWithSeparatorsBytes;
    expect(compacted).toBeLessThan(raw);
    expect(measureHistoryCompaction(thread, { ...limits, textBytes: raw - 1 }))
      .toEqual(refused("preflight", "text-budget-exceeded"));
    expect(measureHistoryCompaction(thread, { ...limits, messages: 1 }))
      .toEqual(refused("preflight", "message-limit"));
    expect(JSON.stringify(thread)).toBe(original);
    // Deliberately invalid post-decode shape: the otherwise reachable older
    // tool-name read must not run when the raw preflight already refuses.
    const tool = thread.messages[1]?.parts[0];
    if (tool?.type !== "tool-call") throw new Error("Expected the synthetic old tool");
    let reads = 0;
    Object.defineProperty(tool, "name", { get: () => { reads++; return "read_chapter"; } });
    const rejected = measureHistoryCompaction(thread, { ...limits, textBytes: raw - 1 });
    expect(rejected).toEqual(refused("preflight", "text-budget-exceeded"));
    expect(Object.isFrozen(rejected)).toBe(true);
    expect(reads).toBe(0);
    const originalMessages = thread.messages;
    Object.defineProperty(thread, "messages", { get: () => { reads++; return originalMessages; } });
    expect(measureHistoryCompaction(thread, limits)).toEqual(refused("preflight", "invalid-history"));
    expect(reads).toBe(0);
  });

  test("generated old tool summary can increase raw text and independently refuse the compacted measurement", () => {
    const thread = decodedThread(HISTORY_RECENT_TURNS + 1, "u");
    const original = JSON.stringify(thread);
    const raw = independentTextBytes(thread.messages).textWithSeparatorsBytes;
    const compacted = independentTextBytes(compactHistory(thread).messages).textWithSeparatorsBytes;
    expect(compacted).toBeGreaterThan(raw);
    const measured = measureHistoryCompaction(thread, { ...limits, textBytes: compacted });
    expect(measured).toMatchObject({ status: "measured", compactedMessages: 1, dispatchAllowed: false,
      before: { textWithSeparatorsBytes: raw }, after: { textWithSeparatorsBytes: compacted } });
    expect(measureHistoryCompaction(thread, { ...limits, textBytes: raw }))
      .toEqual(refused("compacted", "text-budget-exceeded"));
    expect(JSON.stringify(thread)).toBe(original);
  });
});
