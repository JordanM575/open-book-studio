import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { ToolLoopAgent } from "ai";
import type { StoredCredential } from "@ai-book-studio/core/providers/types";
import { modelFor } from "../src/main/agent/transport";
import {
  createLocalLiveEnvelopeCheck, evaluateLocalLiveEvidence, LOCAL_LIVE_EXPECTED_SYSTEM, LOCAL_LIVE_FIXTURE
} from "./support/local-live-agent-shape";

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

function shapeCandidate() {
  const keyScope = { workspaceScope: SCOPE.workspaceScope, keyScope: SCOPE.keyScope };
  const candidate = evaluateLocalLiveEvidence({
    ...SCOPE, observedAt: NOW,
    systemPromptSha256: createHash("sha256").update(LOCAL_LIVE_EXPECTED_SYSTEM).digest("hex"),
    key: { ...keyScope, authenticated: true, limitUsd: 0, remainingUsd: 0, includeByokInLimit: true },
    byok: { ...keyScope, configured: 0, absentAtDispatch: true },
    route: {
      ...keyScope, modelId: MODEL, endpointId: ENDPOINT, wireSelector: ENDPOINT, matchingEndpoints: 1,
      prices: { prompt: 0, completion: 0, request: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      allChargeUpperBoundUsd: 0, requestTimeBound: true, providerEnforcedNoFallback: true
    }
  }, SCOPE, NOW);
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
});
