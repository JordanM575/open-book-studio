import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  createLocalLiveEnvelopeCheck, evaluateLocalLiveEvidence, LOCAL_LIVE_EXPECTED_SYSTEM, LOCAL_LIVE_FIXTURE
} from "./support/local-live-agent-shape";
import { normalizeLocalSdkEnvelopeShape } from "./support/local-live-sdk-normalization";

const MODEL = "prime-intellect/intellect-4:free";
const ENDPOINT = "primeintellect/mxfp8";
const NOW = 1000;
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function scope(trialId: string) {
  return {
    workspaceScope: "synthetic-normalization-local-workspace", keyScope: "synthetic-normalization-key-scope",
    buildScope: "synthetic-normalization-build", trialId, authorityReceiptId: "synthetic-normalization-authority",
    authorityReceiptSha256: sha256("synthetic authority shape")
  };
}
function candidate(trialId: string) {
  const expected = scope(trialId), keyScope = { workspaceScope: expected.workspaceScope, keyScope: expected.keyScope };
  const evidence = evaluateLocalLiveEvidence({
    ...expected, observedAt: NOW, systemPromptSha256: sha256(LOCAL_LIVE_EXPECTED_SYSTEM),
    key: { ...keyScope, authenticated: true, limitUsd: 0, remainingUsd: 0, includeByokInLimit: true },
    byok: { ...keyScope, configured: 0, absentAtDispatch: true },
    route: {
      ...keyScope, modelId: MODEL, endpointId: ENDPOINT, wireSelector: ENDPOINT, matchingEndpoints: 1,
      prices: { prompt: 0, completion: 0, request: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      allChargeUpperBoundUsd: 0, requestTimeBound: true, providerEnforcedNoFallback: true
    }
  }, expected, NOW);
  if (!evidence.shapeMatched || evidence.dispatchAllowed !== false) throw new Error("Synthetic shape unavailable");
  return evidence.candidate;
}
function sdkBody() {
  return {
    model: MODEL, max_tokens: LOCAL_LIVE_FIXTURE.maxTokens,
    messages: [
      { role: "system", content: [{ type: "text", text: LOCAL_LIVE_EXPECTED_SYSTEM }] },
      { role: "user", content: LOCAL_LIVE_FIXTURE.prompt }
    ],
    provider: { only: [ENDPOINT], allow_fallbacks: false, require_parameters: true,
      max_price: { prompt: 0, completion: 0, request: 0 } },
    stream: true
  };
}
function serialize(value: unknown): string {
  const text = JSON.stringify(value);
  if (typeof text !== "string") throw new Error("Synthetic body did not serialize");
  return text;
}
function observed(trialId: string, body: unknown = sdkBody()) {
  return {
    ...scope(trialId), bookId: LOCAL_LIVE_FIXTURE.bookId, chapterId: LOCAL_LIVE_FIXTURE.chapterId,
    connectionId: LOCAL_LIVE_FIXTURE.connectionId, mode: "discuss", background: false,
    wire: { url: "https://openrouter.ai/api/v1/chat/completions", method: "POST", redirect: "follow", bodyText: serialize(body) }
  };
}

describe("offline explicit pinned SDK normalization shape (no dispatch authority)", () => {
  test("only the exact system text-part object changes bytes, redirect becomes error, and the original strict trial is consumed", () => {
    const trial = "synthetic-normalization-first", selected = candidate(trial);
    const raw = observed(trial), originalBody = raw.wire.bodyText, body = sdkBody();
    const expectedBody = originalBody.replace(serialize(body.messages[0]), () => serialize({
      role: "system", content: LOCAL_LIVE_EXPECTED_SYSTEM
    }));
    const normalized = normalizeLocalSdkEnvelopeShape(selected, raw, NOW);
    expect(normalized.normalizationShapeMatched).toBe(true);
    expect(normalized.dispatchAllowed).toBe(false);
    if (!normalized.normalizationShapeMatched) throw new Error("Synthetic normalization refused");
    expect(normalized.checkedEnvelope).toEqual({
      url: "https://openrouter.ai/api/v1/chat/completions", method: "POST", redirect: "error", bodyText: expectedBody
    });
    expect(normalized.originalBodySha256).toBe(sha256(originalBody));
    expect(normalized.normalizedBodySha256).toBe(sha256(expectedBody));
    expect(normalized.transformations).toEqual(["exact-system-single-text-part-to-string", "enforce-redirect-error"]);
    expect(raw.wire.bodyText).toBe(originalBody);
    expect(raw.wire.redirect).toBe("follow");
    expect(Object.isFrozen(normalized.checkedEnvelope)).toBe(true);
    expect(createLocalLiveEnvelopeCheck(selected)({ ...raw, wire: normalized.checkedEnvelope }, NOW)).toEqual({
      shapeMatched: false, dispatchAllowed: false, reason: "already-used"
    });
    expect(normalizeLocalSdkEnvelopeShape(selected, raw, NOW)).toEqual({
      normalizationShapeMatched: false, dispatchAllowed: false, reason: "strict-shape"
    });
  });

  test("unknown SDK fields, alternate message shapes, paid options and noncanonical complete JSON all refuse", () => {
    const trial = "synthetic-normalization-negative", selected = candidate(trial), body = sdkBody();
    const user = body.messages[1];
    const part = { type: "text", text: LOCAL_LIVE_EXPECTED_SYSTEM };
    const refused = { normalizationShapeMatched: false, dispatchAllowed: false, reason: "sdk-shape" } as const;
    for (const changed of [
      { ...body, tools: [] }, { ...body, plugins: [] }, { ...body, stream_options: { include_usage: true } },
      { ...body, models: [MODEL] }, { ...body, extra: null }, { ...body, max_tokens: LOCAL_LIVE_FIXTURE.maxTokens + 1 },
      { ...body, messages: [{ role: "system", content: LOCAL_LIVE_EXPECTED_SYSTEM }, user] },
      { ...body, messages: [{ role: "system", content: [part, part] }, user] },
      { ...body, messages: [{ role: "system", content: [{ ...part, cache_control: {} }] }, user] },
      { ...body, messages: [{ role: "system", content: [{ type: "text", text: "untrusted other system" }] }, user] },
      { ...body, messages: [{ role: "system", content: [part], name: "extra" }, user] },
      { ...body, messages: [body.messages[0], { role: "user", content: [{ type: "text", text: LOCAL_LIVE_FIXTURE.prompt }] }] },
      { ...body, messages: [body.messages[0], { role: "user", content: "another prompt" }] },
      { ...body, provider: { ...body.provider, allow_fallbacks: true } },
      { ...body, provider: { ...body.provider, only: [ENDPOINT, "other"] } },
      { ...body, provider: { ...body.provider, require_parameters: false } },
      { ...body, provider: { ...body.provider, max_price: { prompt: 0, completion: 0, request: 1 } } }
    ]) expect(normalizeLocalSdkEnvelopeShape(selected, observed(trial, changed), NOW)).toEqual(refused);
    const raw = observed(trial);
    for (const wire of [
      { ...raw.wire, url: "https://example.invalid/" }, { ...raw.wire, method: "GET" }, { ...raw.wire, redirect: "manual" },
      { ...raw.wire, headers: {} }, { ...raw.wire, bodyText: raw.wire.bodyText + " " },
      { ...raw.wire, bodyText: raw.wire.bodyText.replace('"model":', '"model":"paid/model","model":') },
      { ...raw.wire, bodyText: raw.wire.bodyText + " ".repeat(LOCAL_LIVE_FIXTURE.maxWireBytes) }
    ]) expect(normalizeLocalSdkEnvelopeShape(selected, { ...raw, wire }, NOW)).toEqual(refused);
    // Invalid observations never became a checked dispatch shape. Already error redirect
    // is the only other known input, and it still requires the exact system part.
    expect(normalizeLocalSdkEnvelopeShape(selected, { ...raw, wire: { ...raw.wire, redirect: "error" } }, NOW)).toMatchObject({
      normalizationShapeMatched: true, dispatchAllowed: false
    });
  });

  test("same candidate authority, scope, freshness and descriptor-safe observation are mandatory", () => {
    const trial = "synthetic-normalization-ownership", selected = candidate(trial), raw = observed(trial);
    const ownership = { normalizationShapeMatched: false, dispatchAllowed: false, reason: "ownership" } as const;
    const strict = { normalizationShapeMatched: false, dispatchAllowed: false, reason: "strict-shape" } as const;
    for (const changed of [
      { ...raw, workspaceScope: "other-workspace" }, { ...raw, keyScope: "other-key" }, { ...raw, buildScope: "other-build" },
      { ...raw, trialId: "other-trial" }, { ...raw, authorityReceiptSha256: sha256("other-authority") },
      { ...raw, authorityReceiptId: "other-id" }, { ...raw, bookId: "another-book" }, { ...raw, chapterId: "another-chapter" },
      { ...raw, connectionId: "another-connection" }, { ...raw, mode: "edit" }, { ...raw, background: true },
      { ...raw, unknown: "not part of exact observation" }
    ]) expect(normalizeLocalSdkEnvelopeShape(selected, changed, NOW)).toEqual(ownership);
    expect(normalizeLocalSdkEnvelopeShape(selected, raw, NOW - 1)).toEqual(strict);
    expect(normalizeLocalSdkEnvelopeShape(selected, raw, NOW + LOCAL_LIVE_FIXTURE.maxEvidenceAgeMs)).toEqual(strict);
    let reads = 0;
    const poison = <T extends object>(value: T, key: string) => Object.defineProperty(value, key, {
      enumerable: true, get() { reads += 1; throw new Error("must not invoke accessor"); }
    });
    expect(normalizeLocalSdkEnvelopeShape(selected, poison({ ...raw }, "wire"), NOW)).toEqual(ownership);
    expect(normalizeLocalSdkEnvelopeShape(selected, { ...raw, wire: poison({ ...raw.wire }, "bodyText") }, NOW)).toEqual({
      normalizationShapeMatched: false, dispatchAllowed: false, reason: "sdk-shape"
    });
    expect(normalizeLocalSdkEnvelopeShape(poison({ ...selected }, "workspaceScope"), raw, NOW)).toEqual(strict);
    expect(reads).toBe(0);
    expect(normalizeLocalSdkEnvelopeShape(selected, raw, NOW)).toMatchObject({
      normalizationShapeMatched: true, dispatchAllowed: false
    });
  });
});
