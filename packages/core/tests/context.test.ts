import { describe, expect, test } from "bun:test";
import { contextBreakdown, estimateTokens, measureSdkContextEnvelope } from "../src/agent/context";

describe("context estimate", () => {
  test("counts four characters as one estimated token", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });

  test("keeps named sections and the conversation in one estimate", () => {
    const breakdown = contextBreakdown(
      [
        { id: "instructions", label: "Instructions", text: "abcd" },
        { id: "outline", label: "Outline", text: "" },
        { id: "chapters", label: "Chapters", text: "abcdefgh" }
      ],
      "abcdefghijkl"
    );
    expect(breakdown.estimated).toBe(true);
    expect(breakdown.sections.map((section) => section.id)).toEqual(["instructions", "chapters"]);
    expect(breakdown.sections[1]).toMatchObject({ characters: 8, estimatedTokens: 2 });
    expect(breakdown.conversationTokens).toBe(3);
    expect(breakdown.totalTokens).toBe(6);
  });
});

describe("SDK context envelope measurement", () => {
  test("counts exact UTF-8 JSON arrays and does not claim wire tokens or admission", () => {
    const system = [{ role: "system", content: "Synthetic system 🌊" }];
    const history = [{ role: "user", content: "Synthetic author" }, { role: "assistant", content: [{ type: "tool-call", toolName: "read" }] }];
    const toolMessages = [{ role: "tool", content: [{ type: "tool-result", output: "Synthetic result 海" }] }];
    const tools = [{ name: "read", inputSchema: { type: "object" } }];
    const prompt = [...system, ...history, ...toolMessages];
    const size = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const receipt = measureSdkContextEnvelope({ prompt, tools, maxOutputTokens: 300 }, 1_000);
    expect(receipt).toEqual({
      measurement: "sdk-json-utf8",
      bytes: {
        systemMessages: size(system),
        historyMessages: size(history),
        toolMessages: size(toolMessages),
        toolDefinitions: size(tools),
        promptAndTools: size({ prompt, tools })
      },
      contextWindowTokens: 1_000,
      requestedOutputTokens: 300,
      inputTokens: null,
      admission: "unqualified"
    });
    expect(size(system)).toBeGreaterThan(JSON.stringify(system).length);
    expect(JSON.stringify(receipt)).not.toContain("Synthetic");
  });

  test("distinguishes absent reserve and unavailable measurements from zero", () => {
    expect(measureSdkContextEnvelope({ prompt: [] }, null)).toMatchObject({
      bytes: { systemMessages: 2, historyMessages: 2, toolMessages: 2, toolDefinitions: 2 },
      contextWindowTokens: null,
      requestedOutputTokens: null,
      inputTokens: null,
      admission: "unqualified"
    });
    const cyclic: { role: string; content?: unknown } = { role: "user" };
    cyclic.content = cyclic;
    expect(measureSdkContextEnvelope({ prompt: [cyclic], maxOutputTokens: 0 }, Number.NaN)).toMatchObject({
      bytes: null, contextWindowTokens: null, requestedOutputTokens: null, admission: "unqualified"
    });
    expect(measureSdkContextEnvelope({ prompt: [{ role: "unexpected" }] }, 1_000).bytes).toBeNull();
  });
});
