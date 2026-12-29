import { describe, expect, test } from "bun:test";
import { measureSdkContextEnvelope } from "@ai-book-studio/core/agent/context";
import {
  assessContextBudget, type ContextBudgetBinding, type ContextBudgetFacts
} from "@ai-book-studio/core/agent/context-admission";

const binding: ContextBudgetBinding = {
  routeId: "synthetic-route", routeRevision: 1, modelId: "synthetic-model-a",
  tokenizerProfileId: "synthetic-tokenizer-v1", requestDigest: "a".repeat(64)
};
const prompt = [{ role: "system", content: "Synthetic instructions" }, { role: "user", content: "Synthetic request" }];
const tools = [{ name: "read", inputSchema: { type: "object" } }];

function envelope(output = 200, window = 1_000) {
  return measureSdkContextEnvelope({ prompt, tools, maxOutputTokens: output }, window);
}

function facts(overrides: Partial<ContextBudgetFacts> = {}): ContextBudgetFacts {
  return {
    binding, measuredPromptAndToolsBytes: envelope().bytes!.promptAndTools,
    contextWindowTokens: 1_000, estimatedInputTokens: 780, inputReserveTokens: 20, outputReserveTokens: 200,
    ...overrides
  };
}

describe("pure context budget fit assessment", () => {
  test("same serialized bytes yield different outcomes for qualified synthetic estimates and reserves", () => {
    const a = envelope();
    const b = envelope(201);
    expect(a.bytes).toEqual(b.bytes);
    expect(assessContextBudget(binding, a, facts())).toEqual({
      status: "fits", requiredTokens: 1_000, remainingTokens: 0, dispatchAllowed: false
    });
    expect(assessContextBudget(binding, a, facts({ estimatedInputTokens: 781 }))).toEqual({
      status: "refused", reason: "context-window-exceeded", requiredTokens: 1_001, dispatchAllowed: false
    });
    // The cap is part of the exact request identity even though prompt/tool bytes are unchanged.
    const changedOutputBinding = { ...binding, requestDigest: "d".repeat(64) };
    expect(assessContextBudget(changedOutputBinding, b, facts())).toMatchObject({
      status: "refused", reason: "re-admission-required", requiredTokens: null, dispatchAllowed: false
    });
    expect(assessContextBudget(changedOutputBinding, b, facts({
      binding: changedOutputBinding, outputReserveTokens: 201
    }))).toMatchObject({
      status: "refused", reason: "context-window-exceeded", requiredTokens: 1_001, dispatchAllowed: false
    });
    expect(assessContextBudget(binding, a, facts({ inputReserveTokens: 0 }))).toEqual({
      status: "fits", requiredTokens: 980, remainingTokens: 20, dispatchAllowed: false
    });
  });

  test("unknown window, estimate, reserve, or actual requested SDK output never means zero", () => {
    const unknownFacts: Array<Partial<ContextBudgetFacts>> = [
      { contextWindowTokens: null }, { estimatedInputTokens: null }, { inputReserveTokens: null }, { outputReserveTokens: null }
    ];
    for (const unknown of unknownFacts) {
      expect(assessContextBudget(binding, envelope(), facts(unknown))).toMatchObject({
        status: "refused", reason: "unknown-token-facts", requiredTokens: null, dispatchAllowed: false
      });
    }
    const noOutput = measureSdkContextEnvelope({ prompt, tools }, 1_000);
    const noWindow = measureSdkContextEnvelope({ prompt, tools, maxOutputTokens: 200 }, null);
    for (const incomplete of [noOutput, noWindow]) {
      expect(assessContextBudget(binding, incomplete, facts())).toMatchObject({
        status: "refused", reason: "unknown-token-facts", requiredTokens: null
      });
    }
    const unavailable = measureSdkContextEnvelope({ prompt: [{ role: "unexpected" }] }, 1_000);
    expect(assessContextBudget(binding, unavailable, facts())).toMatchObject({
      status: "refused", reason: "missing-envelope-measurement", requiredTokens: null
    });
  });

  test("invalid, inconsistent, and overflowing numerical facts fail closed", () => {
    const invalidFacts: Array<Partial<ContextBudgetFacts>> = [
      { estimatedInputTokens: -1 }, { estimatedInputTokens: Number.NaN }, { inputReserveTokens: 0.5 },
      { outputReserveTokens: 0 }, { contextWindowTokens: Number.POSITIVE_INFINITY }, { measuredPromptAndToolsBytes: 0 }
    ];
    for (const invalid of invalidFacts) {
      expect(assessContextBudget(binding, envelope(), facts(invalid))).toMatchObject({
        status: "refused", reason: "invalid-token-facts", requiredTokens: null
      });
    }
    const inconsistentFacts: Array<Partial<ContextBudgetFacts>> = [
      { outputReserveTokens: 199 }, { contextWindowTokens: 999 },
      { measuredPromptAndToolsBytes: envelope().bytes!.promptAndTools + 1 }
    ];
    for (const inconsistent of inconsistentFacts) {
      expect(assessContextBudget(binding, envelope(), facts(inconsistent))).toMatchObject({
        status: "refused", reason: "re-admission-required", requiredTokens: null
      });
    }
    expect(assessContextBudget(binding, envelope(), facts({ estimatedInputTokens: Number.MAX_SAFE_INTEGER }))).toMatchObject({
      status: "refused", reason: "token-total-overflow", requiredTokens: null
    });
  });

  test("route, model, profile, revision or request identity changes require new evidence even with identical byte counts", () => {
    for (const changed of [
      { ...binding, routeId: "synthetic-route-b" }, { ...binding, routeRevision: 2 },
      { ...binding, modelId: "synthetic-model-b" }, { ...binding, tokenizerProfileId: "synthetic-tokenizer-v2" },
      { ...binding, requestDigest: "b".repeat(64) }
    ]) {
      expect(assessContextBudget(changed, envelope(), facts())).toMatchObject({
        status: "refused", reason: "re-admission-required", dispatchAllowed: false
      });
    }
    expect(assessContextBudget({ ...binding, requestDigest: "invalid" }, envelope(), facts())).toMatchObject({
      status: "refused", reason: "invalid-binding"
    });
    const newModel = { ...binding, modelId: "synthetic-model-b" };
    expect(assessContextBudget(newModel, envelope(), facts({ binding: newModel, estimatedInputTokens: 600 }))).toEqual({
      status: "fits", requiredTokens: 820, remainingTokens: 180, dispatchAllowed: false
    });
  });

  test("next tool result changes the request and tips the newly measured budget over the window", () => {
    const first = envelope();
    const nextPrompt = [...prompt, { role: "assistant", content: [{ type: "tool-call", toolName: "read" }] },
      { role: "tool", content: [{ type: "tool-result", output: "Synthetic chapter result" }] }];
    const second = measureSdkContextEnvelope({ prompt: nextPrompt, tools, maxOutputTokens: 200 }, 1_000);
    expect(second.bytes!.promptAndTools).toBeGreaterThan(first.bytes!.promptAndTools);
    expect(second.bytes!.toolMessages).toBeGreaterThan(first.bytes!.toolMessages);
    expect(assessContextBudget(binding, first, facts({ estimatedInputTokens: 700 }))).toMatchObject({ status: "fits" });
    const nextBinding = { ...binding, requestDigest: "c".repeat(64) };
    expect(assessContextBudget(nextBinding, second, facts({ estimatedInputTokens: 700 }))).toMatchObject({
      status: "refused", reason: "re-admission-required"
    });
    expect(assessContextBudget(nextBinding, second, facts({
      binding: nextBinding, measuredPromptAndToolsBytes: second.bytes!.promptAndTools, estimatedInputTokens: 800
    }))).toEqual({
      status: "refused", reason: "context-window-exceeded", requiredTokens: 1_020, dispatchAllowed: false
    });
  });
});
