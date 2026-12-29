import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { ToolLoopAgent } from "ai";
import type { StoredCredential } from "@ai-book-studio/core/providers/types";
import { modelFor } from "../src/main/agent/transport";
import {
  createLocalLiveEnvelopeCheck, evaluateLocalLiveEvidence, LOCAL_LIVE_EXPECTED_SYSTEM, LOCAL_LIVE_FIXTURE,
  type LocalLiveExpected
} from "./support/local-live-agent-shape";
import { normalizeLocalSdkEnvelopeShape } from "./support/local-live-sdk-normalization";

/**
 * Offline characterization of the exact pinned OpenRouter SDK wire, not a live trial or provider
 * authority. The app's real modelFor adapter receives a dummy credential and injected no-network
 * fetch. The global fetch is also refused for the duration, so no fallback may escape.
 */
const DUMMY = "synthetic-sdk-wire-only-not-a-provider-key";
const MODEL = "prime-intellect/intellect-4:free";
const ENDPOINT = "primeintellect/mxfp8";
const ANSWER = "Synthetic transport response only.";
const NOW = 1000;
const SCOPE = {
  workspaceScope: "synthetic-sdk-local-workspace", keyScope: "synthetic-sdk-key-scope",
  buildScope: "synthetic-sdk-build", trialId: "synthetic-sdk-wire-characterization",
  authorityReceiptId: "synthetic-sdk-shape-authority",
  authorityReceiptSha256: createHash("sha256").update("synthetic shape receipt").digest("hex")
} as const;

const PROVIDER = {
  only: [ENDPOINT], allow_fallbacks: false, require_parameters: true,
  max_price: { prompt: 0, completion: 0, request: 0 }
};

function shapeCandidate(scope: LocalLiveExpected = SCOPE) {
  const keyScope = { workspaceScope: scope.workspaceScope, keyScope: scope.keyScope };
  const candidate = evaluateLocalLiveEvidence({
    ...scope, observedAt: NOW,
    systemPromptSha256: createHash("sha256").update(LOCAL_LIVE_EXPECTED_SYSTEM).digest("hex"),
    key: { ...keyScope, authenticated: true, limitUsd: 0, remainingUsd: 0, includeByokInLimit: true },
    byok: { ...keyScope, configured: 0, absentAtDispatch: true },
    route: {
      ...keyScope, modelId: MODEL, endpointId: ENDPOINT, wireSelector: ENDPOINT, matchingEndpoints: 1,
      prices: { prompt: 0, completion: 0, request: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      allChargeUpperBoundUsd: 0, requestTimeBound: true, providerEnforcedNoFallback: true
    }
  }, scope, NOW);
  if (!candidate.shapeMatched || candidate.dispatchAllowed) throw new Error("Synthetic shape was not matched");
  return candidate.candidate;
}

function fakeStream(): Response {
  const frame = (delta: object, finishReason: string | null) => ({
    id: "synthetic-no-provider-generation", model: MODEL, created: 1767225600, object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  });
  const events = [
    frame({ role: "assistant", content: ANSWER }, null),
    { ...frame({}, "stop"), usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 } }
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", {
    status: 200, headers: { "content-type": "text/event-stream" }
  });
}

describe("offline actual modelFor OpenRouter wire characterization", () => {
  test("pinned SDK emits a system text-part array and implicit redirect; strict local shape refuses both", async () => {
    const wire: Array<{ url: string; method: string; redirect: Request["redirect"]; bodyText: string }> = [];
    let dummyHeaderMatches = false;
    let fallbackAttempts = 0;
    const originalFetch = globalThis.fetch;
    const denyNetwork = (): never => {
      fallbackAttempts += 1;
      throw new Error("Network forbidden during offline wire characterization");
    };
    const denied: typeof fetch = Object.assign(async () => denyNetwork(), { preconnect: denyNetwork });
    const fake: typeof fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request
        ? new Request(input, init)
        : new Request(typeof input === "string" ? input : input.href, init);
      dummyHeaderMatches = request.headers.get("authorization") === `Bearer ${DUMMY}`;
      wire.push({ url: request.url, method: request.method, redirect: request.redirect, bodyText: await request.text() });
      // This is an in-memory response. No global/original fetch, sockets or provider call.
      return fakeStream();
    }, { preconnect: denyNetwork });
    const credential: StoredCredential = {
      id: LOCAL_LIVE_FIXTURE.connectionId, provider: "openrouter", label: "Synthetic SDK wire check",
      kind: "api-key", createdAt: "2026-11-03T00:00:00.000Z", secret: DUMMY
    };
    let text = "";
    let streamError = false;
    globalThis.fetch = denied;
    try {
      const model = modelFor(credential, MODEL, fake);
      const agent = new ToolLoopAgent({
        id: "offline-synthetic-wire", model, instructions: LOCAL_LIVE_EXPECTED_SYSTEM,
        tools: {}, maxOutputTokens: LOCAL_LIVE_FIXTURE.maxTokens, maxRetries: 0,
        stopWhen: ({ steps }) => steps.length >= 1,
        providerOptions: { openrouter: { provider: PROVIDER } }
      });
      const result = await agent.stream({
        messages: [{ role: "user", content: LOCAL_LIVE_FIXTURE.prompt }],
        abortSignal: AbortSignal.timeout(3000)
      });
      for await (const part of result.fullStream) {
        if (part.type === "text-delta") text += part.text;
        if (part.type === "error") streamError = true;
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(fallbackAttempts).toBe(0);
    expect(dummyHeaderMatches).toBe(true);
    expect(wire).toHaveLength(1);
    expect(streamError).toBe(false);
    expect(text).toBe(ANSWER);
    const actual = wire[0];
    if (!actual) throw new Error("Synthetic SDK request was not observed");
    expect(actual.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(actual.method).toBe("POST");
    expect(actual.redirect).toBe("follow");
    expect(JSON.parse(actual.bodyText)).toEqual({
      model: MODEL, max_tokens: LOCAL_LIVE_FIXTURE.maxTokens,
      messages: [
        { role: "system", content: [{ type: "text", text: LOCAL_LIVE_EXPECTED_SYSTEM }] },
        { role: "user", content: LOCAL_LIVE_FIXTURE.prompt }
      ],
      provider: PROVIDER, stream: true
    });
    const gate = createLocalLiveEnvelopeCheck(shapeCandidate());
    const request = {
      ...SCOPE, bookId: LOCAL_LIVE_FIXTURE.bookId, chapterId: LOCAL_LIVE_FIXTURE.chapterId,
      connectionId: LOCAL_LIVE_FIXTURE.connectionId, mode: "discuss", background: false, wire: actual
    };
    expect(gate(request, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    // Even modeling an explicit redirect-error wrapper cannot fix the incompatible system wire.
    // No normalization or dispatch occurs in this test.
    expect(gate({ ...request, wire: { ...actual, redirect: "error" } }, NOW)).toEqual({
      shapeMatched: false, dispatchAllowed: false, reason: "malformed"
    });
  });

  test("actual SDK normalization consumes a local transport attempt before parsing and constructs only an offline redirect-error request", async () => {
    // This is still synthetic and test-owned. The production AgentRuntime, legacy floating
    // Edit owner, provider admission and real screenshot publication are not exercised.
    for (const invalidLimit of [false, true]) {
      const selectedScope: LocalLiveExpected = {
        ...SCOPE, trialId: invalidLimit ? "synthetic-sdk-integration-refusal" : "synthetic-sdk-integration-shape"
      };
      const candidate = shapeCandidate(selectedScope);
      const originalFetch = globalThis.fetch;
      let attempts = 0;
      let fallbackAttempts = 0;
      let syntheticResponses = 0;
      let refusalObserved = false;
      let replayRefused = false;
      const captured: { retry?: Request; originalBody?: string; normalizedBody?: string } = {};
      const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
      const denyNetwork = (): never => {
        fallbackAttempts += 1;
        throw new Error("Network forbidden during offline normalization integration");
      };
      const denied: typeof fetch = Object.assign(async () => denyNetwork(), { preconnect: denyNetwork });
      const fake: typeof fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
        // This local effect boundary is stricter than the shape predicate: even a malformed
        // first observation consumes the sole transport attempt. Never retry/forward it.
        attempts += 1;
        if (attempts !== 1) {
          replayRefused = true;
          throw new Error("Synthetic transport attempt already consumed");
        }
        const observed = input instanceof Request
          ? new Request(input, init)
          : new Request(typeof input === "string" ? input : input.href, init);
        const bodyText = await observed.text();
        captured.originalBody = bodyText;
        expect(observed.headers.get("authorization")).toBe(`Bearer ${DUMMY}`);
        expect(observed.redirect).toBe("follow");
        expect(observed.method).toBe("POST");
        expect(observed.url).toBe("https://openrouter.ai/api/v1/chat/completions");
        // A later corrected request would still be refused by this same local effect latch.
        const retryBody = invalidLimit
          ? bodyText.replace(`"max_tokens":${LOCAL_LIVE_FIXTURE.maxTokens + 1}`, `"max_tokens":${LOCAL_LIVE_FIXTURE.maxTokens}`)
          : bodyText;
        if (invalidLimit) expect(retryBody).not.toBe(bodyText);
        captured.retry = new Request(observed.url, {
          method: "POST", redirect: "follow", headers: observed.headers, body: retryBody
        });
        const normalized = normalizeLocalSdkEnvelopeShape(candidate, {
          ...selectedScope, bookId: LOCAL_LIVE_FIXTURE.bookId, chapterId: LOCAL_LIVE_FIXTURE.chapterId,
          connectionId: LOCAL_LIVE_FIXTURE.connectionId, mode: "discuss", background: false,
          wire: { url: observed.url, method: observed.method, redirect: observed.redirect, bodyText }
        }, NOW);
        expect(normalized.dispatchAllowed).toBe(false);
        if (!normalized.normalizationShapeMatched) {
          expect(normalized.reason).toBe("sdk-shape");
          refusalObserved = true;
          throw new Error("Synthetic normalization shape refused");
        }
        // Construct a Request only. No original/global fetch, sockets, HTTP or provider call.
        const checked = new Request(normalized.checkedEnvelope.url, {
          method: normalized.checkedEnvelope.method, redirect: normalized.checkedEnvelope.redirect,
          headers: observed.headers, body: normalized.checkedEnvelope.bodyText
        });
        expect(checked.redirect).toBe("error");
        expect(checked.method).toBe("POST");
        expect(checked.url).toBe(observed.url);
        expect(checked.headers.get("authorization")).toBe(`Bearer ${DUMMY}`);
        expect([...checked.headers.entries()]).toEqual([...observed.headers.entries()]);
        const normalizedBody = await checked.text();
        captured.normalizedBody = normalizedBody;
        expect(normalized.originalBodySha256).toBe(sha256(bodyText));
        expect(normalized.normalizedBodySha256).toBe(sha256(normalizedBody));
        expect(normalizedBody).toBe(normalized.checkedEnvelope.bodyText);
        const systemPart = JSON.stringify({ role: "system", content: [{ type: "text", text: LOCAL_LIVE_EXPECTED_SYSTEM }] });
        const systemString = JSON.stringify({ role: "system", content: LOCAL_LIVE_EXPECTED_SYSTEM });
        expect(bodyText.split(systemPart)).toHaveLength(2);
        expect(normalizedBody).toBe(bodyText.replace(systemPart, () => systemString));
        syntheticResponses += 1;
        return fakeStream();
      }, { preconnect: denyNetwork });
      const credential: StoredCredential = {
        id: LOCAL_LIVE_FIXTURE.connectionId, provider: "openrouter", label: "Synthetic normalization integration",
        kind: "api-key", createdAt: "2026-11-03T00:00:00.000Z", secret: DUMMY
      };
      let answer = "";
      let streamError = false;
      globalThis.fetch = denied;
      try {
        const agent = new ToolLoopAgent({
          id: "offline-synthetic-normalization", model: modelFor(credential, MODEL, fake),
          instructions: LOCAL_LIVE_EXPECTED_SYSTEM, tools: {},
          maxOutputTokens: LOCAL_LIVE_FIXTURE.maxTokens + (invalidLimit ? 1 : 0), maxRetries: 0,
          stopWhen: ({ steps }) => steps.length >= 1,
          providerOptions: { openrouter: { provider: PROVIDER } }
        });
        try {
          const result = await agent.stream({
            messages: [{ role: "user", content: LOCAL_LIVE_FIXTURE.prompt }],
            abortSignal: AbortSignal.timeout(3000)
          });
          for await (const part of result.fullStream) {
            if (part.type === "text-delta") answer += part.text;
            if (part.type === "error") streamError = true;
          }
        } catch { streamError = true; }
        expect(attempts).toBe(1);
        expect(refusalObserved).toBe(invalidLimit);
        expect(streamError).toBe(invalidLimit);
        expect(syntheticResponses).toBe(invalidLimit ? 0 : 1);
        expect(answer).toBe(invalidLimit ? "" : ANSWER);
        expect(typeof captured.originalBody).toBe("string");
        expect(typeof captured.normalizedBody).toBe(invalidLimit ? "undefined" : "string");
        if (!captured.retry) throw new Error("Synthetic retry fixture missing");
        await expect(fake(captured.retry)).rejects.toThrow("Synthetic transport attempt already consumed");
        expect(attempts).toBe(2);
        expect(replayRefused).toBe(true);
        expect(syntheticResponses).toBe(invalidLimit ? 0 : 1);
        expect(fallbackAttempts).toBe(0);
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  });
});
