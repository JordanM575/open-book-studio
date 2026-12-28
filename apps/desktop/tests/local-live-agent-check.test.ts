import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  createLocalLiveEnvelopeCheck, evaluateLocalLiveCapture, evaluateLocalLiveEvidence, recordLocalLiveResponseShape,
  LOCAL_LIVE_FIXTURE, LOCAL_LIVE_EXPECTED_SYSTEM, LOCAL_LIVE_FIXTURE_BOOK_JSON, LOCAL_LIVE_FIXTURE_CHAPTER_MD,
  LOCAL_LIVE_FIXTURE_MANIFEST_SHA256, type LocalLiveCandidate, type LocalLiveEvidence, type LocalLiveExpected
} from "./support/local-live-agent-shape";
import { bookSchema, chapterMetaSchema } from "@ai-book-studio/core/schema";
import { buildPrompt } from "../src/main/agent/prompt";

const SYSTEM = LOCAL_LIVE_EXPECTED_SYSTEM;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const SCOPE = { workspaceScope: "synthetic-workspace", keyScope: "synthetic-key-scope" } as const;
const BUILD = "synthetic-build";
const MODEL = "prime-intellect/intellect-4:free";
const ROUTE = "primeintellect/mxfp8";
const NOW = 1000;
const TRIAL = "synthetic-trial";
const AUTHORITY = { authorityReceiptId: "synthetic-independent-authority", authorityReceiptSha256: sha256("synthetic authority receipt") } as const;
function expected(trialId = TRIAL): LocalLiveExpected { return { ...SCOPE, ...AUTHORITY, buildScope: BUILD, trialId }; }

function evidence(trialId = TRIAL): LocalLiveEvidence {
  return {
    ...expected(trialId), observedAt: NOW, systemPromptSha256: sha256(SYSTEM),
    key: { ...SCOPE, authenticated: true, limitUsd: 0, remainingUsd: 0, includeByokInLimit: true },
    byok: { ...SCOPE, configured: 0, absentAtDispatch: true },
    route: {
      ...SCOPE, modelId: MODEL, endpointId: ROUTE, wireSelector: ROUTE, matchingEndpoints: 1,
      prices: { prompt: 0, completion: 0, request: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      allChargeUpperBoundUsd: 0, requestTimeBound: true, providerEnforcedNoFallback: true
    }
  };
}
function candidate(trialId = TRIAL): LocalLiveCandidate {
  const result = evaluateLocalLiveEvidence(evidence(trialId), expected(trialId), NOW);
  if (!result.shapeMatched || result.dispatchAllowed) throw new Error("Synthetic evidence did not qualify in pure shape check");
  return result.candidate;
}
function request(trialId = TRIAL) {
  return {
    ...expected(trialId),
    bookId: LOCAL_LIVE_FIXTURE.bookId, chapterId: LOCAL_LIVE_FIXTURE.chapterId,
    connectionId: LOCAL_LIVE_FIXTURE.connectionId, mode: "discuss", background: false,
    wire: {
      url: "https://openrouter.ai/api/v1/chat/completions", method: "POST", redirect: "error",
      body: {
        model: MODEL, stream: true, max_tokens: LOCAL_LIVE_FIXTURE.maxTokens,
        provider: { only: [ROUTE], allow_fallbacks: false, require_parameters: true,
          max_price: { prompt: 0, completion: 0, request: 0 } },
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: LOCAL_LIVE_FIXTURE.prompt }]
      }
    }
  };
}
function receipt(trialId = TRIAL) {
  const answer = "The Lantern at Dusk";
  const manuscriptHash = sha256(LOCAL_LIVE_FIXTURE.chapterText);
  return {
    ...expected(trialId), connectionId: LOCAL_LIVE_FIXTURE.connectionId, bookId: LOCAL_LIVE_FIXTURE.bookId, chapterId: LOCAL_LIVE_FIXTURE.chapterId,
    mode: "discuss", turnId: "synthetic-turn", threadId: "synthetic-thread", generationId: "synthetic-generation",
    sent: 1, retries: 0, tools: 0, publications: 0, assistantTextSha256: sha256(answer),
    generation: { ...expected(trialId), connectionId: LOCAL_LIVE_FIXTURE.connectionId, provider: "openrouter",
      id: "synthetic-generation", turnId: "synthetic-turn", threadId: "synthetic-thread", assistantTextSha256: sha256(answer),
      modelId: MODEL, endpointId: ROUTE, settled: true, allChargesSettled: true, costBasis: "provider-reported-total",
      costUsd: 0, byok: false, outputTokens: 9 },
    bookManifestBeforeSha256: LOCAL_LIVE_FIXTURE_MANIFEST_SHA256, bookManifestAfterSha256: LOCAL_LIVE_FIXTURE_MANIFEST_SHA256,
    bookTitle: LOCAL_LIVE_FIXTURE.bookTitle, chapterTitle: LOCAL_LIVE_FIXTURE.chapterTitle, chapterOrder: 1,
    manuscriptBeforeHash: manuscriptHash, manuscriptAfterHash: manuscriptHash,
    manuscriptBeforeVersion: 1, manuscriptAfterVersion: 1,
    ui: { state: "settled", error: false, provider: "openrouter", modelId: MODEL, mode: "discuss",
      turnId: "synthetic-turn", threadId: "synthetic-thread", userBubble: LOCAL_LIVE_FIXTURE.prompt,
      assistantBubble: answer, editorVisible: true, chatVisible: true }
  };
}

type TestWireInput = Omit<ReturnType<typeof request>, "bookId" | "wire"> & {
  bookId: string;
  wire: { url: string; method: string; redirect: string; body: unknown };
};
function wireInput(input: TestWireInput) {
  // Test helper only. The future host must capture original SDK wire text, not reconstruct it.
  const { body, ...rest } = input.wire;
  const bodyText = JSON.stringify(body);
  if (typeof bodyText !== "string") throw new Error("Synthetic request body did not serialize");
  return { ...input, wire: { ...rest, bodyText } };
}
function responseShape(trialId: string) {
  return {
    ...expected(trialId), connectionId: LOCAL_LIVE_FIXTURE.connectionId,
    provider: "openrouter", modelId: MODEL, endpointId: ROUTE, responseCount: 1,
    generationId: "synthetic-generation", turnId: "synthetic-turn", threadId: "synthetic-thread",
    assistantTextSha256: sha256("The Lantern at Dusk")
  };
}

describe("non-dispatching local live Discuss contract", () => {
  test("the fixed synthetic system is the actual production Discuss prompt for the exact seeded book", () => {
    const book = bookSchema.parse(JSON.parse(LOCAL_LIVE_FIXTURE_BOOK_JSON));
    const chapter = { ...chapterMetaSchema.parse({ id: LOCAL_LIVE_FIXTURE.chapterId, title: LOCAL_LIVE_FIXTURE.chapterTitle,
      order: 1, version: 1, createdAt: book.createdAt, updatedAt: book.updatedAt }),
      content: LOCAL_LIVE_FIXTURE.chapterText, path: "0001-the-light.md", wordCount: 15,
      hash: sha256(LOCAL_LIVE_FIXTURE_CHAPTER_MD) };
    expect(buildPrompt({ book, chapters: [chapter], activeChapter: chapter, skills: null, mode: "discuss" }).system).toBe(SYSTEM);
  });

  test("shape qualification needs same-scope fresh all-charge authority, not a free model label", () => {
    const baseline = evidence();
    expect(evaluateLocalLiveEvidence(baseline, expected(), NOW)).toMatchObject({ shapeMatched: true, dispatchAllowed: false });
    expect(evaluateLocalLiveEvidence(baseline, { ...expected(), authorityReceiptSha256: sha256("other authority") }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "scope" });
    for (const [value, reason] of [
      [{ ...baseline, systemPromptSha256: "" }, "malformed"],
      [{ ...baseline, systemPromptSha256: sha256("caller chosen text") }, "malformed"],
      [{ ...baseline, key: { ...baseline.key, keyScope: "other" } }, "scope"],
      [{ ...baseline, byok: { ...baseline.byok, workspaceScope: "other" } }, "scope"],
      [{ ...baseline, key: { ...baseline.key, limitUsd: 1 } }, "key"],
      [{ ...baseline, key: { ...baseline.key, remainingUsd: null } }, "key"],
      [{ ...baseline, key: { ...baseline.key, includeByokInLimit: false } }, "key"],
      [{ ...baseline, byok: { ...baseline.byok, configured: 1 } }, "byok"],
      [{ ...baseline, byok: { ...baseline.byok, absentAtDispatch: false } }, "byok"],
      [{ ...baseline, route: { ...baseline.route, requestTimeBound: false } }, "route"],
      [{ ...baseline, route: { ...baseline.route, allChargeUpperBoundUsd: null } }, "route"],
      [{ ...baseline, route: { ...baseline.route, providerEnforcedNoFallback: false } }, "route"],
      [{ ...baseline, route: { ...baseline.route, matchingEndpoints: 2 } }, "route"],
      [{ ...baseline, route: { ...baseline.route, modelId: "paid/model" } }, "route"],
      [{ ...baseline, route: { ...baseline.route, endpointId: "other-endpoint" } }, "route"],
      [{ ...baseline, route: { ...baseline.route, wireSelector: "guessed-selector" } }, "route"],
      [{ ...baseline, route: { ...baseline.route, prices: { prompt: 0, completion: 0 } } }, "route"],
      [{ ...baseline, route: { ...baseline.route, prices: { ...baseline.route.prices, reasoning: 0.01 } } }, "route"]
    ] as const) expect(evaluateLocalLiveEvidence(value, expected(), NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason });
    expect(evaluateLocalLiveEvidence(baseline, expected(), NOW - 1)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "stale" });
    expect(evaluateLocalLiveEvidence(baseline, expected(), NOW + LOCAL_LIVE_FIXTURE.maxEvidenceAgeMs)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "stale" });
  });

  test("the final SDK envelope permits exactly one bounded and scoped Discuss POST", () => {
    const chosen = candidate();
    expect(() => createLocalLiveEnvelopeCheck({ ...chosen })).toThrow("Local live candidate did not come from the shape check.");
    const rawGate = createLocalLiveEnvelopeCheck(chosen);
    const otherGate = createLocalLiveEnvelopeCheck(candidate());
    const gate = (input: TestWireInput, now: number) => rawGate(wireInput(input), now);
    const baseline = request();
    expect(gate({ ...baseline, mode: "edit" }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "ownership" });
    expect(gate({ ...baseline, bookId: "another-book" }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "ownership" });
    expect(gate({ ...baseline, background: true }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "ownership" });
    expect(gate({ ...baseline, wire: { ...baseline.wire, url: "https://example.invalid/" } }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    expect(gate({ ...baseline, wire: { ...baseline.wire, redirect: "follow" } }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    for (const body of [
      { ...baseline.wire.body, models: [MODEL, "paid/model"] },
      { ...baseline.wire.body, plugins: [{ id: "web" }] },
      { ...baseline.wire.body, tools: [{ type: "function" }] },
      { ...baseline.wire.body, model: "paid/model" },
      { ...baseline.wire.body, max_tokens: LOCAL_LIVE_FIXTURE.maxTokens + 1 },
      { ...baseline.wire.body, provider: { ...baseline.wire.body.provider, allow_fallbacks: true } },
      { ...baseline.wire.body, provider: { ...baseline.wire.body.provider, only: [ROUTE, "other"] } },
      { ...baseline.wire.body, provider: { ...baseline.wire.body.provider, max_price: { prompt: 0, completion: 1, request: 0 } } },
      { ...baseline.wire.body, messages: [{ role: "system", content: "different prompt" }, baseline.wire.body.messages[1]] },
      { ...baseline.wire.body, messages: [...baseline.wire.body.messages, { role: "user", content: "extra" }] }
    ]) expect(gate({ ...baseline, wire: { ...baseline.wire, body } }, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    expect(gate(baseline, NOW - 1)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "stale" });
    expect(gate(baseline, NOW + LOCAL_LIVE_FIXTURE.maxEvidenceAgeMs)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "stale" });
    const encoded = wireInput(baseline);
    const duplicate = { ...encoded, wire: { ...encoded.wire, bodyText: encoded.wire.bodyText.replace('"model":', '"model":"paid/model","model":') } };
    expect(rawGate(duplicate, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    const oversized = { ...encoded, wire: { ...encoded.wire, bodyText: encoded.wire.bodyText + " ".repeat(LOCAL_LIVE_FIXTURE.maxWireBytes) } };
    expect(rawGate(oversized, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    const checked = gate(baseline, NOW);
    expect(checked).toMatchObject({ shapeMatched: true, dispatchAllowed: false });
    if (!checked.shapeMatched) throw new Error("Synthetic envelope refused");
    expect(checked.checkedEnvelope).toEqual({
      url: "https://openrouter.ai/api/v1/chat/completions", method: "POST", redirect: "error",
      bodyText: encoded.wire.bodyText
    });
    expect(Object.isFrozen(checked.checkedEnvelope)).toBe(true);
    baseline.wire.body.provider.only[0] = "mutated";
    expect(checked.checkedEnvelope.bodyText).toBe(encoded.wire.bodyText);
    expect(gate(request(), NOW + 1)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "already-used" });
    expect(otherGate(wireInput(request()), NOW + 1)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "already-used" });
  });

  test("malformed getter evidence or raw envelope does not invoke accessors", () => {
    let reads = 0;
    const poison = <T extends object>(value: T, key: string) => Object.defineProperty(value, key, {
      configurable: true, enumerable: true,
      get() { reads += 1; throw new Error("No getter should run"); }
    });
    expect(evaluateLocalLiveEvidence(poison(evidence(), "key"), expected(), NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    const trial = "synthetic-getter-trial";
    const gate = createLocalLiveEnvelopeCheck(candidate(trial));
    const baseline = wireInput(request(trial));
    poison(baseline.wire, "bodyText");
    expect(gate(baseline, NOW)).toEqual({ shapeMatched: false, dispatchAllowed: false, reason: "malformed" });
    expect(reads).toBe(0);
    expect(gate(wireInput(request(trial)), NOW)).toMatchObject({ shapeMatched: true, dispatchAllowed: false });
  });

  test("capture needs settled exact generation, reported zero, actual same-turn bubbles and unchanged fixture", () => {
    const trial = "synthetic-capture-trial";
    const baseline = receipt(trial), selected = candidate(trial);
    expect(evaluateLocalLiveCapture(selected, baseline)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
    expect(createLocalLiveEnvelopeCheck(selected)(wireInput(request(trial)), NOW)).toMatchObject({ shapeMatched: true, dispatchAllowed: false });
    expect(evaluateLocalLiveCapture(selected, baseline)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
    const badTrial = "synthetic-multiple-response-trial", bad = candidate(badTrial);
    expect(createLocalLiveEnvelopeCheck(bad)(wireInput(request(badTrial)), NOW)).toMatchObject({ shapeMatched: true, dispatchAllowed: false });
    const badObserved = responseShape(badTrial);
    expect(recordLocalLiveResponseShape(bad, { ...badObserved, responseCount: 2 })).toEqual({ responseShapeMatched: false, publicationAllowed: false });
    expect(recordLocalLiveResponseShape(bad, badObserved)).toEqual({ responseShapeMatched: false, publicationAllowed: false });
    expect(evaluateLocalLiveCapture(bad, receipt(badTrial))).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
    const observed = responseShape(trial);
    expect(recordLocalLiveResponseShape(selected, observed)).toEqual({ responseShapeMatched: true, publicationAllowed: false });
    expect(evaluateLocalLiveCapture(selected, baseline)).toEqual({ receiptShapeMatched: true, publicationAllowed: false });
    expect(evaluateLocalLiveCapture({ ...selected }, baseline)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
    for (const changed of [
      { ...baseline, sent: 2 }, { ...baseline, retries: 1 }, { ...baseline, tools: 1 }, { ...baseline, publications: 1 },
      { ...baseline, generation: { ...baseline.generation, id: "wrong" } },
      { ...baseline, generation: { ...baseline.generation, costUsd: null } },
      { ...baseline, generation: { ...baseline.generation, allChargesSettled: false } },
      { ...baseline, generation: { ...baseline.generation, buildScope: "other-build" } },
      { ...baseline, generation: { ...baseline.generation, assistantTextSha256: sha256("other answer") } },
      { ...baseline, generation: { ...baseline.generation, connectionId: "other-connection" } },
      { ...baseline, generationId: "different", generation: { ...baseline.generation, id: "different" } },
      { ...baseline, bookManifestAfterSha256: sha256("changed-book") },
      { ...baseline, bookManifestBeforeSha256: sha256("wrong-book"), bookManifestAfterSha256: sha256("wrong-book") },
      { ...baseline, chapterOrder: 2 },
      { ...baseline, generation: { ...baseline.generation, costUsd: 0.01 } },
      { ...baseline, generation: { ...baseline.generation, settled: false } },
      { ...baseline, generation: { ...baseline.generation, byok: true } },
      { ...baseline, generation: { ...baseline.generation, endpointId: "other-endpoint" } },
      { ...baseline, generation: { ...baseline.generation, outputTokens: 97 } },
      { ...baseline, manuscriptAfterHash: sha256("other") }, { ...baseline, manuscriptAfterVersion: 2 },
      { ...baseline, manuscriptBeforeHash: sha256("other"), manuscriptAfterHash: sha256("other") },
      { ...baseline, ui: { ...baseline.ui, turnId: "old-turn" } },
      { ...baseline, ui: { ...baseline.ui, assistantBubble: "unrelated transcript" } },
      { ...baseline, ui: { ...baseline.ui, assistantBubble: "" } },
      { ...baseline, ui: { ...baseline.ui, editorVisible: false } },
      { ...baseline, ui: { ...baseline.ui, error: true } }
    ]) expect(evaluateLocalLiveCapture(selected, changed)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
    // These negative capture checks must not mask the one-response rule: baseline is still valid.
    expect(evaluateLocalLiveCapture(selected, baseline)).toEqual({ receiptShapeMatched: true, publicationAllowed: false });
    expect(recordLocalLiveResponseShape(selected, { ...observed, generationId: "spoofed" })).toEqual({ responseShapeMatched: false, publicationAllowed: false });
    expect(evaluateLocalLiveCapture(selected, baseline)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
    expect(recordLocalLiveResponseShape(selected, observed)).toEqual({ responseShapeMatched: false, publicationAllowed: false });
    expect(evaluateLocalLiveCapture(selected, baseline)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });

    const replayTrial = "synthetic-identical-replay-trial", replay = candidate(replayTrial);
    expect(createLocalLiveEnvelopeCheck(replay)(wireInput(request(replayTrial)), NOW)).toMatchObject({ shapeMatched: true, dispatchAllowed: false });
    const replayObserved = responseShape(replayTrial), replayReceipt = receipt(replayTrial);
    expect(recordLocalLiveResponseShape(replay, replayObserved)).toEqual({ responseShapeMatched: true, publicationAllowed: false });
    expect(evaluateLocalLiveCapture(replay, replayReceipt)).toEqual({ receiptShapeMatched: true, publicationAllowed: false });
    expect(recordLocalLiveResponseShape(replay, replayObserved)).toEqual({ responseShapeMatched: false, publicationAllowed: false });
    expect(evaluateLocalLiveCapture(replay, replayReceipt)).toEqual({ receiptShapeMatched: false, publicationAllowed: false });
  });
});
