import { describe, expect, test } from "bun:test";
import { REVIEW_LIMITS } from "../../src/review/contract";
import { inlineSpanKey } from "../../src/review/inline/overlap";
import { prepareSuggestion, settleSuggestion } from "../../src/review/suggestion";

const hash = "a".repeat(64);
const otherHash = "b".repeat(64);

function request(body = "One alpha line.\nTwo beta line.\n", quote = "alpha", replacement = "ALPHA") {
  const from = body.indexOf(quote);
  const span = {
    runId: "run_1", findingId: "finding_1", evidenceId: "evidence_1", spanId: "span_1",
    category: "clarity", from, to: from + quote.length, quote
  };
  return {
    source: {
      bookId: "book_testbook1", chapterId: "ch_testchap1", version: 3, hash,
      body, state: "clean" as const, viewGeneration: 2, sourceEpoch: 5, draftPresent: false
    },
    span,
    replacement,
    expectation: {
      version: 3, hash, viewGeneration: 2, sourceEpoch: 5,
      evidenceKey: inlineSpanKey(span), reportHash: otherHash
    },
    useKey: "use_1"
  };
}

function prepared(input = request()) {
  const result = prepareSuggestion(input);
  expect(result.status).toBe("prepared");
  if (result.status !== "prepared") throw new Error("expected prepared");
  return result.preview;
}

function savedOutcome(preview: ReturnType<typeof prepared>) {
  return { kind: "saved" as const, version: preview.edit.baseVersion + 1, hash: otherHash, body: preview.resultingBody };
}

function legacyEqualPreview() {
  const preview = prepared();
  return {
    ...preview,
    after: preview.before,
    resultingBody: preview.originalBody,
    edit: { ...preview.edit, replacement: preview.before }
  };
}

describe("prepareSuggestion", () => {
  test("shows the literal before and after text and an exact edit with no normalisation", () => {
    const body = "One alpha line.\nTwo beta line.\n";
    const quote = "alpha line.\n";
    const preview = prepared(request(body, quote, "ALPHA\nX"));
    const from = body.indexOf(quote);
    expect(preview.before).toBe(quote);
    expect(preview.after).toBe("ALPHA\nX");
    expect(preview.resultingBody).toBe("One ALPHA\nXTwo beta line.\n");
    expect(preview.edit).toMatchObject({ from, to: from + quote.length, replacement: "ALPHA\nX", baseVersion: 3, baseHash: hash });
    expect(Object.isFrozen(preview)).toBe(true);
    expect(Object.isFrozen(preview.edit)).toBe(true);
  });

  test("refuses an identical replacement without returning a preview or use key", () => {
    const result = prepareSuggestion(request("One alpha line.\n", "alpha", "alpha"));
    expect(result).toStrictEqual({ status: "refused", code: "no-change" });
    expect(Object.isFrozen(result)).toBe(true);
  });

  test("prepares an exact replacement that changes interior whitespace", () => {
    const preview = prepared(request("One alpha line.\n", "alpha line", "alpha  line"));
    expect(preview.before).toBe("alpha line");
    expect(preview.after).toBe("alpha  line");
    expect(preview.resultingBody).toBe("One alpha  line.\n");
  });

  test("refuses a resulting body the ordinary checked writer would canonicalise", () => {
    expect(prepareSuggestion(request("alpha\n", "alpha", "beta\r\ngamma"))).toMatchObject({ status: "refused", code: "noncanonical-body" });
    expect(prepareSuggestion(request("alpha\n", "alpha", "\nalpha"))).toMatchObject({ status: "refused", code: "noncanonical-body" });
    expect(prepareSuggestion(request("alpha\n", "alpha", "beta\n\n"))).toMatchObject({ status: "refused", code: "noncanonical-body" });
    expect(prepareSuggestion(request("alpha\r\n", "alpha", "alpha"))).toStrictEqual({ status: "refused", code: "noncanonical-body" });
  });

  test("refuses an identical replacement with stale facts or a pending, composing or held source", () => {
    const input = request("alpha\n", "alpha", "alpha");
    expect(prepareSuggestion({ ...input, source: { ...input.source, version: 4 } })).toMatchObject({ status: "refused", code: "stale-source" });
    expect(prepareSuggestion({ ...input, expectation: { ...input.expectation, hash: otherHash } })).toMatchObject({ status: "refused", code: "stale-source" });
    expect(prepareSuggestion({ ...input, expectation: { ...input.expectation, viewGeneration: 3 } })).toMatchObject({ status: "refused", code: "stale-source" });
    expect(prepareSuggestion({ ...input, expectation: { ...input.expectation, sourceEpoch: 6 } })).toMatchObject({ status: "refused", code: "stale-source" });
    for (const state of ["pending", "composing", "held"] as const) {
      expect(prepareSuggestion({ ...input, source: { ...input.source, state } })).toMatchObject({ status: "refused", code: `target-${state}` });
    }
    expect(prepareSuggestion({ ...input, source: { ...input.source, draftPresent: true } })).toMatchObject({ status: "refused", code: "target-pending" });
  });

  test("refuses out-of-bounds and surrogate-splitting spans and a quote that is not the exact bytes", () => {
    const input = request("A \u{1F600} B\n", "\u{1F600}", "\u{1F600}");
    const split = structuredClone(input);
    split.span.from = 2;
    split.span.to = 3;
    split.expectation.evidenceKey = inlineSpanKey(split.span);
    expect(prepareSuggestion(split)).toMatchObject({ status: "refused", code: "invalid-span" });
    const wrongQuote = request("alpha\n", "alpha", "alpha");
    wrongQuote.span.quote = "ALPHA";
    wrongQuote.expectation.evidenceKey = inlineSpanKey(wrongQuote.span);
    expect(prepareSuggestion(wrongQuote)).toMatchObject({ status: "refused", code: "quote-mismatch" });
    const pastEnd = request("alpha\n", "alpha\n", "alpha\n");
    pastEnd.span.to = 10_000;
    pastEnd.expectation.evidenceKey = inlineSpanKey(pastEnd.span);
    expect(prepareSuggestion(pastEnd)).toMatchObject({ status: "refused", code: "invalid-span" });
  });

  test("refuses a second identical quote instead of relocating the edit by search", () => {
    expect(prepareSuggestion(request("alpha then alpha\n", "alpha", "alpha"))).toMatchObject({ status: "refused", code: "ambiguous-match" });
  });

  test("refuses a foreign evidence key or a malformed owning report hash", () => {
    expect(prepareSuggestion({ ...request(), expectation: { ...request().expectation, evidenceKey: "[]" } })).toMatchObject({ status: "refused", code: "identity-mismatch" });
    expect(prepareSuggestion({ ...request(), expectation: { ...request().expectation, reportHash: "not-a-hash" } })).toMatchObject({ status: "refused", code: "report-mismatch" });
  });

  test("accepts the scalar boundary and refuses one scalar past it without truncation", () => {
    expect(prepareSuggestion(request("body\n", "body", "x".repeat(REVIEW_LIMITS.interpretationScalars))).status).toBe("prepared");
    expect(prepareSuggestion(request("body\n", "body", "x".repeat(REVIEW_LIMITS.interpretationScalars + 1)))).toMatchObject({ status: "refused", code: "replacement-limit" });
  });

  test("accepts the source UTF-8 budget boundary and refuses one byte past it", () => {
    const body = `${"x".repeat(REVIEW_LIMITS.contentBytes - 5)}body\n`;
    expect(prepareSuggestion(request(body, "body", "ok")).status).toBe("prepared");
    expect(prepareSuggestion(request(`${body}x`, "body", "ok"))).toMatchObject({ status: "refused", code: "source-limit" });
  });
});

describe("settleSuggestion", () => {
  test("reports saved only for the exact resulting body, forward version and new hash", () => {
    const preview = prepared();
    expect(settleSuggestion(preview, savedOutcome(preview))).toMatchObject({
      status: "saved", claim: "text-saved", draftRetained: false, version: 4, hash: otherHash
    });
    expect(settleSuggestion(preview, { ...savedOutcome(preview), body: "changed" })).toMatchObject({ status: "refused", code: "saved-body-mismatch", claim: "none" });
    expect(settleSuggestion(preview, { ...savedOutcome(preview), version: 3 })).toMatchObject({ status: "refused", code: "version-mismatch" });
    expect(settleSuggestion(preview, { ...savedOutcome(preview), hash: preview.edit.baseHash })).toMatchObject({ status: "refused", code: "hash-mismatch" });
  });

  test.each(["saved", "review-state-failed"] as const)("%s refuses an equal-body preview before checking writer facts", (kind) => {
    const preview = legacyEqualPreview();
    const outcome = { ...savedOutcome(preview), kind };
    const refusal = {
      status: "refused", code: "no-change", useKey: preview.useKey, claim: "none", draftRetained: true
    };
    expect(settleSuggestion(preview, outcome)).toStrictEqual(refusal);
    expect(settleSuggestion(preview, { ...outcome, version: preview.edit.baseVersion, hash: preview.edit.baseHash })).toStrictEqual(refusal);
    expect(settleSuggestion(preview, { ...outcome, hash: preview.edit.baseHash })).toStrictEqual(refusal);
    expect(settleSuggestion(preview, { ...outcome, body: "A different returned body.\n" })).toStrictEqual(refusal);
    expect(Object.isFrozen(settleSuggestion(preview, outcome))).toBe(true);
  });

  test("checks consistency, prior use and outcome shape before refusing equal bodies", () => {
    const preview = legacyEqualPreview();
    const outcome = savedOutcome(preview);
    const refusal = { status: "refused", useKey: preview.useKey, claim: "none", draftRetained: true };
    expect(settleSuggestion({ ...preview, before: "wrong quote" }, outcome)).toStrictEqual({
      ...refusal, code: "invalid-outcome", contractCode: "preview-mismatch"
    });
    expect(settleSuggestion(preview, outcome, [preview.useKey])).toStrictEqual({
      ...refusal, code: "duplicate-apply"
    });
    expect(settleSuggestion(preview, { kind: "saved", version: outcome.version, hash: outcome.hash })).toStrictEqual({
      ...refusal, code: "invalid-outcome"
    });
  });

  test("preserves conflict facts, failure and uncertainty for an equal-body preview", () => {
    const preview = legacyEqualPreview();
    const retained = { useKey: preview.useKey, claim: "none", draftRetained: true };
    const { version, hash } = savedOutcome(preview);
    expect(settleSuggestion(preview, { kind: "conflict", version, hash })).toStrictEqual({
      ...retained, status: "conflict", version, hash
    });
    expect(settleSuggestion(preview, { kind: "failed" })).toStrictEqual({ ...retained, status: "failed" });
    expect(settleSuggestion(preview, { kind: "uncertain" })).toStrictEqual({ ...retained, status: "uncertain" });
  });

  test("keeps a conflict, uncertain or failed write distinct from an applied claim", () => {
    const preview = prepared();
    for (const kind of ["conflict", "uncertain", "failed"] as const) {
      const receipt = settleSuggestion(preview, { kind });
      expect(receipt.status).toBe(kind);
      expect(receipt.claim).toBe("none");
      expect(receipt.draftRetained).toBe(true);
    }
  });

  test("reports a saved chapter with failed review-state persistence separately", () => {
    const preview = prepared();
    const receipt = settleSuggestion(preview, { ...savedOutcome(preview), kind: "review-state-failed" });
    expect(receipt).toMatchObject({ status: "saved-review-state-not-saved", claim: "text-saved", version: 4, hash: otherHash });
  });

  test("refuses a repeated use of one settled application key", () => {
    const preview = prepared();
    expect(settleSuggestion(preview, savedOutcome(preview), [preview.useKey])).toMatchObject({ status: "refused", code: "duplicate-apply", claim: "none" });
  });

  test("refuses a malformed preview or outcome without claiming any write", () => {
    const preview = prepared();
    expect(settleSuggestion(preview, { kind: "model-says-applied" })).toMatchObject({ status: "refused", code: "invalid-outcome", claim: "none" });
    expect(settleSuggestion({ ...preview, after: "different" }, savedOutcome(preview))).toMatchObject({ status: "refused", code: "invalid-outcome", contractCode: "preview-mismatch" });
  });
  test("refuses a non-JSON or structurally invalid request as invalid-request", () => {
    expect(prepareSuggestion(null)).toMatchObject({ status: "refused", code: "invalid-request" });
    expect(prepareSuggestion({ source: {} })).toMatchObject({ status: "refused", code: "invalid-request" });
    expect(prepareSuggestion([])).toMatchObject({ status: "refused", code: "invalid-request" });
  });

});
