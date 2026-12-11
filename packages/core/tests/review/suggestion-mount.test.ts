import { describe, expect, test } from "bun:test";
import { canonicalJson, REVIEW_LIMITS } from "../../src/review/contract";
import { citationKeyOf } from "../../src/review/citation-key";
import { buildReviewEnvelope, reviewToolNameSchema } from "../../src/review/envelope";
import { buildReaderRun, revalidateAdmittedReaderRun, type ReaderFinding } from "../../src/review/findings";
import { builtinReaderProfile } from "../../src/review/profiles";
import { captureChapterSource } from "../../src/review/sources";
import { afterRun, readerEnvelope, stamp } from "./record-fixtures";

const bookId = "book_123456";
const runId = "run_00000001";
const hash = "a".repeat(64);

const body = "Alpha one.\nBeta two.\nGamma three.";
const alphaStart = body.indexOf("Alpha one.");
const alphaEnd = alphaStart + "Alpha one.".length;
const betaStart = body.indexOf("Beta two.");
const betaEnd = betaStart + "Beta two.".length;

const identity = { bookId, chapterId: "ch_123456", version: 3, hash };
function citation(quote: string, start: number, end: number) {
  return { kind: "chapter" as const, sourceId: "source-1", identity, start, end, quote };
}
const alpha = citation("Alpha one.", alphaStart, alphaEnd);
const beta = citation("Beta two.", betaStart, betaEnd);

async function envelope() {
  const profile = await builtinReaderProfile("alpha");
  return buildReviewEnvelope({
    contractVersion: 1,
    kind: "reader-review",
    requestId: runId,
    capturedAt: stamp,
    destination: {
      connectionId: "connection-1",
      provider: "Synthetic provider",
      model: "synthetic/model",
      endpointIdentity: "endpoint-revision-1"
    },
    environment: {
      hostId: "synthetic-host",
      hostSupported: true,
      connectionAvailable: true,
      modelSupported: true,
      capabilityRevision: "capability-1",
      estimatedCostUsd: null,
      priceAsOf: null,
      catalogContextTokens: null,
      catalogAsOf: null,
      contextFit: "unknown"
    },
    books: [{
      bookId,
      title: "Synthetic book",
      consentSatisfied: true,
      consentRevision: "consent-1",
      termsRevision: "terms-1",
      enabledTools: [...reviewToolNameSchema.options]
    }],
    prompt: "Review the selected passage.",
    profile,
    priorFeedback: [],
    sources: [captureChapterSource({
      sourceId: "source-1",
      saved: { bookId, chapterId: "ch_123456", version: 3, hash, body },
      bookTitle: "Synthetic book",
      title: "Synthetic chapter",
      position: 1,
      capturedAt: stamp,
      ranges: [
        { start: alphaStart, end: alphaEnd },
        { start: betaStart, end: betaEnd }
      ]
    })]
  });
}

async function runWithEvidence(evidence: unknown[], suggestion?: unknown) {
  const profile = (await envelope()).profile;
  if (!profile) throw new Error("missing profile");
  const output = JSON.stringify({
    runId,
    readerId: profile.id,
    readerVersion: profile.version,
    findings: [{
      findingId: "finding-1",
      category: "clarity",
      readerId: profile.id,
      readerVersion: profile.version,
      runId,
      interpretation: "A synthetic impression.",
      claim: "observation",
      evidence,
      ...(suggestion === undefined ? {} : { suggestion })
    }]
  });
  return buildReaderRun({
    runId,
    startedAt: stamp,
    completedAt: afterRun,
    envelope: await envelope(),
    output
  });
}

describe("citation key", () => {
  test("is synchronous, canonical and independent of the quote", async () => {
    const key = citationKeyOf(alpha as never);
    const sameSpanDifferentQuote = { ...alpha, quote: "Alpha one!" };
    expect(citationKeyOf(sameSpanDifferentQuote as never)).toBe(key);
    expect(key).toBe(canonicalJson([
      "chapter", "source-1", alphaStart, alphaEnd, bookId, "ch_123456", 3, hash
    ]));
    expect(key).not.toContain("Alpha one.");
  });
});

describe("raw suggestion classification", () => {
  test("resolves the raw index to the third item, never the second verified item", async () => {
    const withheld = { kind: "chapter", sourceId: "source-1", identity, start: 0, end: 1, quote: "x" };
    const run = await runWithEvidence([alpha, withheld, beta], {
      evidenceIndex: 2, replacement: "BETA"
    });
    const finding = run.findings[0];
    expect(finding?.suggestion?.citationKey).toBe(citationKeyOf(beta as never));
    expect(finding?.suggestion?.citationKey).not.toBe(citationKeyOf(alpha as never));
    expect(finding?.invalidEvidence.map((entry) => entry.index)).toEqual([1]);
    expect(finding?.evidenceState).toBe("incomplete-evidence");
    expect(canonicalJson(finding)).not.toContain("evidenceIndex");
  });

  test("accepts an empty replacement as a legal deletion", async () => {
    const run = await runWithEvidence([alpha], { evidenceIndex: 0, replacement: "" });
    expect(run.findings[0]?.suggestion).toEqual({ citationKey: citationKeyOf(alpha as never), replacement: "" });
    expect(run.findings[0]?.suggestionWithheld).toBeUndefined();
  });

  test("withholds malformed suggestions without dropping the finding or changing evidence state", async () => {
    for (const suggestion of [null, "text", [1], { evidenceIndex: 0 }, { evidenceIndex: 0, replacement: 3 }, { evidenceIndex: 0, replacement: "x", extra: true }]) {
      const run = await runWithEvidence([alpha], suggestion);
      expect(run.findings[0]?.suggestionWithheld).toBe("malformed");
      expect(run.findings[0]?.suggestion).toBeUndefined();
      expect(run.findings[0]?.evidenceState).toBe("complete");
      expect(run.findings[0]?.evidence).toHaveLength(1);
    }
  });

  test("withholds an over-limit or invalid-Unicode replacement as replacement-limit", async () => {
    const over = await runWithEvidence([alpha], { evidenceIndex: 0, replacement: "x".repeat(2_001) });
    expect(over.findings[0]?.suggestionWithheld).toBe("replacement-limit");
    const bad = await runWithEvidence([alpha], { evidenceIndex: 0, replacement: "\ud800" });
    expect(bad.findings[0]?.suggestionWithheld).toBe("replacement-limit");
    expect(bad.findings[0]?.evidenceState).toBe("complete");
  });

  test("withholds an out-of-range or withheld raw index as unverified-evidence", async () => {
    const outOfRange = await runWithEvidence([alpha], { evidenceIndex: 4, replacement: "x" });
    expect(outOfRange.findings[0]?.suggestionWithheld).toBe("unverified-evidence");
    const withheld = { kind: "chapter", sourceId: "source-1", identity, start: 0, end: 1, quote: "x" };
    const run = await runWithEvidence([withheld], { evidenceIndex: 0, replacement: "x" });
    expect(run.findings[0]?.suggestionWithheld).toBe("unverified-evidence");
    expect(run.findings[0]?.invalidEvidence).toHaveLength(1);
  });

  test("withholds every repeated key, including canonically identical duplicates, as ambiguous-evidence", async () => {
    const run = await runWithEvidence([alpha, { ...alpha }], { evidenceIndex: 0, replacement: "ALPHA" });
    expect(run.findings[0]?.suggestionWithheld).toBe("ambiguous-evidence");
    expect(run.findings[0]?.suggestion).toBeUndefined();
    expect(run.findings[0]?.evidence).toHaveLength(2);
  });

  test("the output byte limit still fails the run before parsing", async () => {
    await expect(buildReaderRun({
      runId,
      startedAt: stamp,
      completedAt: afterRun,
      envelope: await readerEnvelope(bookId),
      output: "x".repeat(REVIEW_LIMITS.outputBytes + 1)
    })).rejects.toThrow("output-byte-limit");
  });
});

describe("revalidateAdmittedReaderRun", () => {
  test("preserves a valid suggestion and withholds a missing or repeated key", async () => {
    const run = await runWithEvidence([alpha], { evidenceIndex: 0, replacement: "ALPHA" });
    const [finding] = run.findings;
    if (!finding) throw new Error("missing finding");
    const kept = revalidateAdmittedReaderRun(run.envelope, [finding]);
    expect(kept[0]?.suggestion).toEqual(finding.suggestion);

    const missing: ReaderFinding = { ...finding, suggestion: { citationKey: "[\"no\"]", replacement: "ALPHA" } };
    expect(revalidateAdmittedReaderRun(run.envelope, [missing])[0]?.suggestionWithheld).toBe("unverified-evidence");

    const duplicated: ReaderFinding = { ...finding, evidence: [finding.evidence[0]!, finding.evidence[0]!] };
    expect(revalidateAdmittedReaderRun(run.envelope, [duplicated])[0]?.suggestionWithheld).toBe("ambiguous-evidence");
  });

  test("withholds an unverified citation only when the volatile admission path asks", async () => {
    const run = await runWithEvidence([alpha]);
    const [finding] = run.findings;
    if (!finding) throw new Error("missing finding");
    const broken: ReaderFinding = {
      ...finding,
      evidence: [{ ...finding.evidence[0]!, citation: { ...alpha, quote: "not the bytes" } as never }]
    };
    const [kept] = revalidateAdmittedReaderRun(run.envelope, [broken], { withholdInvalidCitations: true });
    expect(kept?.evidence).toEqual([]);
    expect(kept?.invalidEvidence).toEqual([{ index: 0, reason: "quote" }]);
    expect(kept?.evidenceState).toBe("insufficient-evidence");
    expect(() => revalidateAdmittedReaderRun(run.envelope, [broken])).toThrow("Unverified quotation.");
  });

  test("still throws for an unverified citation, not for a suggestion", async () => {
    const run = await runWithEvidence([alpha]);
    const [finding] = run.findings;
    if (!finding) throw new Error("missing finding");
    const broken: ReaderFinding = {
      ...finding,
      evidence: [{ ...finding.evidence[0]!, citation: { ...alpha, quote: "not the bytes" } as never }]
    };
    expect(() => revalidateAdmittedReaderRun(run.envelope, [broken])).toThrow("Unverified quotation.");
  });
});
