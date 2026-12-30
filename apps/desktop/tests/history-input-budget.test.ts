import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import {
  measureStoredHistoryInput, HISTORY_INPUT_BUDGET_VERSION, HISTORY_INPUT_HARD_LIMITS,
  type HistoryInputBudgetReceipt, type HistoryInputLimits
} from "@ai-book-studio/core/agent/history-input-budget";

const limits: HistoryInputLimits = { messages: 2000, parts: 20_000, textBytes: 4 * 1024 * 1024 };
const text = (value: string) => ({ type: "text", text: value });
const message = (role: "user" | "assistant", ...parts: unknown[]) => ({ role, parts });
type RefusedHistoryReceipt = Extract<HistoryInputBudgetReceipt, { status: "refused" }>;
const refusal = (reason: RefusedHistoryReceipt["reason"]): RefusedHistoryReceipt => ({ version: HISTORY_INPUT_BUDGET_VERSION,
  status: "refused", reason, counts: null, dispatchAllowed: false });

describe("bounded stored history text workload measurement", () => {
  test("one hundred old turns retain all raw text in the finite aggregate count", () => {
    const rows = Array.from({ length: 100 }, (_, index) => [
      message("user", text("  日本語 العربية 🚢\n" + index), text("x".repeat(4000))),
      message("assistant", { type: "tool-result", output: { synthetic: "unmeasured" } }, text("答え"))
    ]).flat();
    const before = JSON.stringify(rows);
    const raw = rows.flatMap(row => row.parts).filter(part =>
      typeof part === "object" && part !== null && "type" in part && part.type === "text" && "text" in part &&
      typeof part.text === "string").map(part => (part as { text: string }).text);
    const expected = Buffer.byteLength(raw.join("\n"), "utf8");
    const measured = measureStoredHistoryInput(rows, { ...limits, textBytes: expected });
    expect(measured).toEqual({ version: HISTORY_INPUT_BUDGET_VERSION, status: "measured", dispatchAllowed: false,
      counts: { messages: 200, userMessages: 100, assistantMessages: 100, parts: 400, textParts: 300,
        nontextParts: 100, rawTextBytes: expected - 299, separatorBytes: 299, textWithSeparatorsBytes: expected } });
    expect(measureStoredHistoryInput(rows, { ...limits, textBytes: expected - 1 })).toEqual(refusal("text-budget-exceeded"));
    expect(JSON.stringify(rows)).toBe(before);
    expect(Object.isFrozen(measured)).toBe(true);
    if (measured.status === "measured") expect(Object.isFrozen(measured.counts)).toBe(true);
  });

  test("exact UTF-8 inclusive bounds include possible LF but no trim or token claim", () => {
    const rows = [message("user", text("é"), text("🚢")), message("assistant", text(" "))];
    const bytes = Buffer.byteLength("é\n🚢\n ", "utf8");
    expect(measureStoredHistoryInput(rows, { ...limits, textBytes: bytes })).toMatchObject({
      status: "measured", counts: { rawTextBytes: 7, separatorBytes: 2, textWithSeparatorsBytes: 9 }, dispatchAllowed: false
    });
    expect(measureStoredHistoryInput(rows, { ...limits, textBytes: bytes - 1 })).toEqual(refusal("text-budget-exceeded"));
    expect(measureStoredHistoryInput([message("user", text("x".repeat(200_000)))], { ...limits, textBytes: 2 }))
      .toEqual(refusal("text-budget-exceeded"));
  });

  test("message and aggregate part limits refuse before scanning excess rows", () => {
    const row = message("assistant", { type: "tool-result" });
    expect(measureStoredHistoryInput(Array(2000).fill(row), limits)).toMatchObject({
      status: "measured", counts: { messages: 2000, parts: 2000, rawTextBytes: 0 }
    });
    const excessive = Array(2001).fill(row);
    let reads = 0;
    Object.defineProperty(excessive, "0", { get: () => { reads++; return row; } });
    expect(measureStoredHistoryInput(excessive, limits)).toEqual(refusal("message-limit"));
    const parts = Array(1000).fill({ type: "tool-result" });
    const many = Array.from({ length: 20 }, () => message("assistant", ...parts));
    expect(measureStoredHistoryInput(many, limits)).toMatchObject({ status: "measured", counts: { parts: 20_000 } });
    expect(measureStoredHistoryInput([...many, row], limits)).toEqual(refusal("part-limit"));
    expect(reads).toBe(0);
    expect(measureStoredHistoryInput([], limits)).toMatchObject({ status: "measured", counts: { messages: 0, parts: 0, textWithSeparatorsBytes: 0 } });
  });

  test("malformed or nondense shapes refuse without invoking arbitrary getters or tool payloads", () => {
    let reads = 0;
    const getter = () => { reads++; throw new Error("Unexpected synthetic getter"); };
    const tool = { type: "tool-result" };
    Object.defineProperty(tool, "output", { get: getter });
    const callable = { type: "tool-call" };
    Object.defineProperty(callable, "input", { get: getter });
    const ignored = message("assistant", tool, callable, { type: "guidance" }, { type: "reasoning" });
    expect(measureStoredHistoryInput([ignored], limits)).toMatchObject({ status: "measured",
      counts: { parts: 4, textParts: 0, nontextParts: 4, rawTextBytes: 0 } });
    const accessedText = { type: "text" };
    Object.defineProperty(accessedText, "text", { get: getter });
    const accessedParts = { role: "user" };
    Object.defineProperty(accessedParts, "parts", { get: getter });
    const sparse = [message("user", text("ok")), message("assistant", text("ok"))];
    Reflect.deleteProperty(sparse, "0");
    const iterator = [message("user", text("ok"))];
    Object.defineProperty(iterator, Symbol.iterator, { get: getter });
    for (const value of [sparse, iterator, [accessedParts], [message("user", accessedText)], [message("user", { type: "unknown" })],
      [{ role: "system", parts: [text("no")] }], [message("user")], [message("user", text("x".repeat(200_001)))]]){
      expect(measureStoredHistoryInput(value, limits)).toEqual(refusal("invalid-history"));
    }
    const limitGetter = { ...limits };
    Object.defineProperty(limitGetter, "textBytes", { get: getter });
    for (const invalid of [limitGetter, { ...limits, parts: HISTORY_INPUT_HARD_LIMITS.parts + 1 },
      { ...limits, textBytes: 0 }, { ...limits, messages: Number.NaN }]) {
      expect(measureStoredHistoryInput([], invalid)).toEqual(refusal("invalid-limits"));
    }
    expect(reads).toBe(0);
  });
});
