import { describe, expect, test } from "bun:test";
import { measureSdkContextEnvelope } from "@ai-book-studio/core/agent/context";
import {
  assessContextBudget, assessInitialContextInputCeiling, CONTEXT_INPUT_CEILING_POLICY,
  type ContextBudgetBinding, type ContextBudgetFacts
} from "@ai-book-studio/core/agent/context-admission";

const binding: ContextBudgetBinding = {
  routeId: "synthetic-policy-route", routeRevision: 1, modelId: "synthetic-model",
  tokenizerProfileId: "synthetic-tokenizer-v1", requestDigest: "a".repeat(64)
};
const prompt = [{ role: "system", content: "Synthetic policy fixture" }];
function fixture(window = 1000, estimate = 730, framing = 20, output = 200) {
  const envelope = measureSdkContextEnvelope({ prompt, maxOutputTokens: output }, window);
  const facts: ContextBudgetFacts = {
    binding, measuredPromptAndToolsBytes: envelope.bytes!.promptAndTools,
    contextWindowTokens: window, estimatedInputTokens: estimate,
    inputReserveTokens: framing, outputReserveTokens: output
  };
  return { envelope, facts };
}
function assess(window: number, estimate: number, framing: number, output: number) {
  const { envelope, facts } = fixture(window, estimate, framing, output);
  return assessInitialContextInputCeiling(binding, envelope, facts);
}

describe("opt-in initial aggregate context input ceiling", () => {
  test("exact 75% input includes framing and leaves output reserve separate", () => {
    const exact = assess(1000, 730, 20, 200);
    expect(exact).toEqual({ policy: CONTEXT_INPUT_CEILING_POLICY, status: "fits",
      inputRequiredTokens: 750, inputCeilingTokens: 750, requiredTokens: 950, remainingTokens: 50, dispatchAllowed: false });
    const over = assess(1000, 731, 20, 200);
    expect(over).toEqual({ policy: CONTEXT_INPUT_CEILING_POLICY, status: "refused", reason: "input-ceiling-exceeded",
      inputRequiredTokens: 751, inputCeilingTokens: 750, requiredTokens: 951, dispatchAllowed: false });
    const { envelope, facts } = fixture(1000, 731, 20, 200);
    expect(assessContextBudget(binding, envelope, facts)).toEqual({
      status: "fits", requiredTokens: 951, remainingTokens: 49, dispatchAllowed: false
    });
    expect(assess(1000, 750, 0, 250)).toMatchObject({ status: "fits", inputRequiredTokens: 750, remainingTokens: 0 });
    expect(assess(1000, 750, 0, 251)).toMatchObject({
      status: "refused", reason: "context-window-exceeded", requiredTokens: 1001, dispatchAllowed: false
    });
  });

  test("integer rounding is exact at odd and maximum safe context windows", () => {
    for (const [window, ceiling] of [[1001, 750], [1002, 751], [1003, 752], [Number.MAX_SAFE_INTEGER, 6755399441055743]] as const) {
      expect(assess(window, ceiling, 0, 1)).toMatchObject({
        status: "fits", inputRequiredTokens: ceiling, inputCeilingTokens: ceiling, dispatchAllowed: false
      });
      expect(assess(window, ceiling + 1, 0, 1)).toMatchObject({
        status: "refused", reason: "input-ceiling-exceeded",
        inputRequiredTokens: ceiling + 1, inputCeilingTokens: ceiling, dispatchAllowed: false
      });
    }
  });

  test("unknown, invalid, overflowing or stale binding facts keep generic refusal", () => {
    const { envelope, facts } = fixture();
    const cases: Partial<ContextBudgetFacts>[] = [
      { contextWindowTokens: null }, { estimatedInputTokens: null }, { inputReserveTokens: null }, { outputReserveTokens: null },
      { estimatedInputTokens: -1 }, { outputReserveTokens: 0 }, { estimatedInputTokens: Number.MAX_SAFE_INTEGER },
      { measuredPromptAndToolsBytes: facts.measuredPromptAndToolsBytes + 1 },
      { binding: { ...binding, routeRevision: 2 } }, { binding: { ...binding, modelId: "other-model" } },
      { binding: { ...binding, tokenizerProfileId: "other-profile" } }, { binding: { ...binding, requestDigest: "b".repeat(64) } }
    ];
    for (const change of cases) {
      const changed = { ...facts, ...change };
      const generic = assessContextBudget(binding, envelope, changed);
      expect(generic.status).toBe("refused");
      expect(assessInitialContextInputCeiling(binding, envelope, changed)).toEqual({
        ...generic, policy: CONTEXT_INPUT_CEILING_POLICY, inputRequiredTokens: null, inputCeilingTokens: null
      });
    }
  });
});
