import { describe, expect, test } from "bun:test";
import type { FinishReason, LanguageModel } from "ai";
import { ProviderError, type StoredCredential } from "@ai-book-studio/core/providers/types";
import { buildReviewEnvelope, serializeProviderRequest } from "@ai-book-studio/core/review/envelope";
import { builtinReaderProfile } from "@ai-book-studio/core/review/profiles";
import { input, stamp } from "../../../packages/core/tests/review/scoped-fixtures";
import { AiSdkReviewTransport, ReviewGenerationRefusedError, type ReviewGenerate, type ReviewGenerateOptions } from "../src/main/review/transport";

const credential: StoredCredential = {
  id: "conn_123456", provider: "meta", label: "Synthetic work account", kind: "api-key",
  createdAt: stamp, secret: "synthetic-secret"
};

async function readerEnvelope() {
  return buildReviewEnvelope({ ...input(), kind: "reader-review", profile: await builtinReaderProfile("alpha") });
}

function harness(reason: FinishReason = "stop", text = '{"findings":[]}') {
  const calls: ReviewGenerateOptions[] = [];
  const models: Array<{ credential: StoredCredential; modelId: string }> = [];
  const model = { provider: "synthetic", modelId: "synthetic/model" } as unknown as LanguageModel;
  const generate: ReviewGenerate = async (options) => {
    calls.push(options);
    return { text, finishReason: reason };
  };
  const transport = new AiSdkReviewTransport(generate, (selected, modelId) => {
    models.push({ credential: selected, modelId });
    return model;
  });
  return { calls, models, model, transport };
}

describe("one AI SDK reader transport call", () => {
  test("sends the exact validated messages once with empty tools, no retry and the abort signal", async () => {
    const envelope = await readerEnvelope();
    const wire = JSON.parse(serializeProviderRequest(envelope)) as {
      messages: NonNullable<ReviewGenerateOptions["messages"]>;
      tools: unknown[];
    };
    const { calls, models, model, transport } = harness("stop", "exact synthetic text");
    const controller = new AbortController();
    const result = await transport.run({ envelope, credential, signal: controller.signal, guard: () => true });
    expect(result).toEqual({ output: "exact synthetic text" });
    expect(calls).toHaveLength(1);
    const options = calls[0];
    if (!options) throw new Error("Missing synthetic generator call");
    expect(wire.tools).toEqual([]);
    expect([{ role: "system", content: options.instructions }, ...(options.messages ?? [])]).toEqual(wire.messages);
    expect(options.messages).toHaveLength(1);
    expect(options.tools).toEqual({});
    expect(Array.isArray(options.tools)).toBe(false);
    expect(options.maxRetries).toBe(0);
    expect(options.abortSignal).toBe(controller.signal);
    expect(options.model).toBe(model);
    expect(models).toEqual([{ credential, modelId: envelope.destination.model }]);
    for (const unsupported of ["output", "outputMode", "stopWhen", "toolChoice", "maxSteps", "prepareStep", "experimental_repairToolCall"]) {
      expect(Object.hasOwn(options, unsupported)).toBe(false);
    }
  });

  test("the wire carries the schema in the system message and no responseContract", async () => {
    const envelope = await readerEnvelope();
    const wire = JSON.parse(serializeProviderRequest(envelope)) as { messages: { role: string; content: string }[]; tools: unknown[]; responseContract?: unknown };
    expect(wire.tools).toEqual([]);
    expect(Object.hasOwn(wire, "responseContract")).toBe(false);
    expect(wire.messages).toHaveLength(2);
    expect(wire.messages[0]?.content).toContain('"findingId"');
    expect(wire.messages[0]?.content).toContain("Return exactly one JSON object");
  });

  test.each([
    ["stop", "stop text", { output: "stop text" }],
    ["other", "other text", { output: "other text" }],
    ["tool-calls", "ignored tool text", { output: "" }]
  ] as const)("finish reason %s returns %o without another call", async (reason, text, expected) => {
    const { calls, transport } = harness(reason, text);
    await expect(transport.run({ envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => true })).resolves.toEqual(expected);
    expect(calls).toHaveLength(1);
  });

  test.each([
    ["content-filter", "refusal"],
    ["length", "context"],
    ["error", "unknown"],
    ["interrupted", "unknown"]
  ] as const)("finish reason %s throws %s after one call", async (reason, code) => {
    const { calls, transport } = harness(reason, "PRIVATE_PROVIDER_TEXT_SENTINEL");
    const failure = transport.run({ envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => true });
    const error = await failure.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code });
    expect((error as Error).message).not.toContain("PRIVATE_PROVIDER_TEXT_SENTINEL");
    expect(calls).toHaveLength(1);
  });

  test("a generator exception is not retried, repaired or completed", async () => {
    let calls = 0;
    const transport = new AiSdkReviewTransport(async () => {
      calls++;
      throw new ProviderError("rate-limit", "PRIVATE_GENERATOR_FAILURE");
    }, () => ({} as unknown as LanguageModel));
    await expect(transport.run({ envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => true }))
      .rejects.toMatchObject({ code: "rate-limit" });
    expect(calls).toBe(1);
  });
});

describe("guarded generation fetch", () => {
  function guardedHarness(underlyingFetch?: typeof fetch) {
    const underlyingCalls: Array<{ input: string | URL | Request; init: RequestInit | undefined }> = [];
    const underlying: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      underlyingCalls.push({ input, init });
      return Response.json({ ok: true });
    }) as typeof fetch;
    let capturedFetch: typeof fetch | undefined;
    const model = { provider: "synthetic", modelId: "synthetic/model" } as unknown as LanguageModel;
    const generate: ReviewGenerate = async () => {
      if (!capturedFetch) throw new Error("Missing guarded fetch");
      await capturedFetch("https://reader-review.invalid/v1/chat/completions", { method: "POST" });
      return { text: "guarded synthetic text", finishReason: "stop" };
    };
    const transport = new AiSdkReviewTransport(generate, (_selected, _modelId, fetchImpl) => {
      capturedFetch = fetchImpl;
      return model;
    }, underlyingFetch ?? underlying);
    return { transport, underlyingCalls };
  }

  test("guard pass forwards to the injected underlying fetch exactly once", async () => {
    const { transport, underlyingCalls } = guardedHarness();
    const result = await transport.run({
      envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => true
    });
    expect(result).toEqual({ output: "guarded synthetic text" });
    expect(underlyingCalls).toHaveLength(1);
    expect(String(underlyingCalls[0]?.input)).toBe("https://reader-review.invalid/v1/chat/completions");
  });

  test("guard failure forwards zero times and throws the named refusal error", async () => {
    const { transport, underlyingCalls } = guardedHarness();
    const failure = transport.run({
      envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => false
    });
    const error = await failure.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ReviewGenerationRefusedError);
    expect((error as Error).name).toBe("ReviewGenerationRefusedError");
    expect(underlyingCalls).toHaveLength(0);
  });

  test("a wrapped SDK error still maps to the named refusal error when the guard refused", async () => {
    let capturedFetch: typeof fetch | undefined;
    const model = { provider: "synthetic", modelId: "synthetic/model" } as unknown as LanguageModel;
    const transport = new AiSdkReviewTransport(async () => {
      try {
        await capturedFetch?.("https://reader-review.invalid/v1/chat/completions");
      } catch {
        throw new Error("SDK wrapped fetch failure");
      }
      return { text: "unreachable", finishReason: "stop" };
    }, (_selected, _modelId, fetchImpl) => { capturedFetch = fetchImpl; return model; },
    (async () => Response.json({})) as unknown as typeof fetch);
    const error = await transport.run({
      envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => false
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ReviewGenerationRefusedError);
  });

  test("the underlying fetch is late-bound to the host fetch when none is injected", async () => {
    let capturedFetch: typeof fetch | undefined;
    const model = { provider: "synthetic", modelId: "synthetic/model" } as unknown as LanguageModel;
    const transport = new AiSdkReviewTransport(async () => {
      await capturedFetch?.("https://reader-review.invalid/late-bound");
      return { text: "late bound", finishReason: "stop" };
    }, (_selected, _modelId, fetchImpl) => { capturedFetch = fetchImpl; return model; });
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      calls.push(String(input));
      return Response.json({});
    }) as typeof fetch;
    try {
      const result = await transport.run({
        envelope: await readerEnvelope(), credential, signal: new AbortController().signal, guard: () => true
      });
      expect(result).toEqual({ output: "late bound" });
      expect(calls).toEqual(["https://reader-review.invalid/late-bound"]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("transport credential hygiene", () => {
  test("the wire and the generator options never carry the credential secret", async () => {
    const envelope = await readerEnvelope();
    const { calls, transport } = harness("stop", "synthetic output");
    const controller = new AbortController();
    await transport.run({ envelope, credential, signal: controller.signal, guard: () => true });
    expect(calls).toHaveLength(1);
    const wire = serializeProviderRequest(envelope);
    expect(wire).not.toContain(credential.secret);
    expect(JSON.stringify(calls[0])).not.toContain(credential.secret);
    const options = calls[0] as unknown as Record<string, unknown>;
    for (const key of Object.keys(options)) {
      expect(key.toLowerCase()).not.toContain("credential");
      expect(key.toLowerCase()).not.toContain("apikey");
      expect(key.toLowerCase()).not.toContain("secret");
    }
  });
});
