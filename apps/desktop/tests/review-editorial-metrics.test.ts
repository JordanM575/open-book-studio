import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildReviewReport, analyzeReviewCoverage, type ReviewSourceSnapshot, type SavedReviewChapter } from "@ai-book-studio/core/review";
import { buildEditorialMetrics, EDITORIAL_METRICS_VERSION } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_LIMITS, scanNamedWordFrequency } from "@ai-book-studio/core/review/word-frequency";

function chapter(order: number, body: string): SavedReviewChapter {
  return { status: "saved", chapterId: "ch_editorial" + order, title: "Synthetic chapter " + order,
    order, version: 1, hash: createHash("sha256").update(body, "utf8").digest("hex"), body };
}
function snapshot(...chapters: ReviewSourceSnapshot["chapters"]): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_editorial" }, capturedAt: "2026-12-29T00:00:00Z", chapters };
}

describe("run-local editorial metric bundle v1", () => {
  test("requires explicit opt-in and keeps refusals distinct from absence and zero", () => {
    const source = snapshot(chapter(1, "Synthetic lantern."));
    const absent = buildEditorialMetrics(source, { namedWord: null, paragraphLengths: false });
    expect(absent.version).toBe(EDITORIAL_METRICS_VERSION);
    expect(absent.namedWordFrequency).toEqual({ status: "not-requested" });
    expect(absent.paragraphLengths).toEqual({ status: "not-requested" });
    const refused = buildEditorialMetrics(source, { namedWord: "two words", paragraphLengths: true });
    expect(refused.namedWordFrequency).toEqual({ status: "refused", reason: "invalid-word" });
    expect(refused.paragraphLengths).toMatchObject({ status: "complete", distribution: { paragraphs: 1, lexicalWords: 2 } });
    const zero = buildEditorialMetrics(source, { namedWord: "harbor", paragraphLengths: false });
    expect(zero.namedWordFrequency).toMatchObject({ status: "complete", occurrences: 0, tokenCount: 2 });
    expect(zero.paragraphLengths).toEqual({ status: "not-requested" });
    const bad = snapshot({ ...chapter(1, "Synthetic."), version: 0 });
    const invalid = buildEditorialMetrics(bad, { namedWord: "Synthetic", paragraphLengths: true });
    expect(invalid.namedWordFrequency).toEqual({ status: "refused", reason: "source-identity" });
    expect(invalid.paragraphLengths).toEqual({ status: "refused", reason: "source-identity" });
    const empty = buildEditorialMetrics(snapshot(chapter(1, "—")), { namedWord: "lamp", paragraphLengths: true });
    expect(empty.namedWordFrequency).toMatchObject({ status: "insufficient-evidence", tokenCount: 0, occurrences: 0 });
    expect(empty.paragraphLengths).toMatchObject({ status: "insufficient-evidence", distribution: { paragraphs: 0, lexicalWords: 0 } });
  });

  test("keeps lexical denominators and per-metric coverage apart from the ordinary run report", () => {
    const saved = chapter(1, "Lantern—lantern! — ...\n\nBlue lamp.");
    const malformed = chapter(2, "not counted\ud800");
    const skipped = { status: "skipped" as const, fileName: "missing.md", order: 3, reason: "Synthetic missing chapter" };
    const source = snapshot(saved, malformed, skipped);
    const stamps = { requestedAt: source.capturedAt, completedAt: "2026-12-29T00:01:00Z" };
    const ordinary = buildReviewReport(source, analyzeReviewCoverage(source), stamps);
    const bundle = buildEditorialMetrics(source, { namedWord: "lantern", paragraphLengths: true });
    expect(bundle.scope).toEqual(source.scope);
    expect(bundle.capturedAt).toBe(source.capturedAt);
    expect(bundle.metricDefinitions.map((metric) => metric.id)).toEqual(["named-word-frequency-v1", "paragraph-length-v1"]);
    const { namedWordFrequency: frequency, paragraphLengths: paragraphs } = bundle;
    if (frequency.status === "refused" || frequency.status === "not-requested" ||
        paragraphs.status === "refused" || paragraphs.status === "not-requested") throw new Error("Unexpected metric absence");
    expect(frequency).toMatchObject({ status: "partial", tokenCount: 4, occurrences: 2, omittedEvidence: 0 });
    expect(paragraphs).toMatchObject({ status: "partial", distribution: { paragraphs: 2, lexicalWords: 4 }, omittedEvidence: 0 });
    expect(frequency.chapters.map(({ status, tokenCount, occurrences }) => ({ status, tokenCount, occurrences }))).toEqual([
      { status: "included", tokenCount: 4, occurrences: 2 },
      { status: "malformed-unicode", tokenCount: null, occurrences: null },
      { status: "skipped", tokenCount: null, occurrences: null }
    ]);
    expect(paragraphs.chapters.map(({ status }) => status)).toEqual(["included", "malformed-unicode", "skipped"]);
    expect(paragraphs.chapters[1]?.distribution).toBeNull();
    expect(paragraphs.chapters[2]?.distribution).toBeNull();
    for (const evidence of [...frequency.evidence, ...paragraphs.evidence]) {
      expect(evidence.chapterId).toBe(saved.chapterId);
      expect(evidence.sourceVersion).toBe(saved.version);
      expect(evidence.sourceHash).toBe(saved.hash);
      expect(saved.body.slice(evidence.startOffset, evidence.endOffset)).toBe(evidence.excerpt);
    }
    expect(ordinary.wordCounts.totalWordCount).toBe(5);
    expect(ordinary.coverage.skipped).toBe(2);
    expect(ordinary.metricDefinitions.map((metric) => metric.id)).toEqual(["studio-word-count", "repetition-v1"]);
    expect(buildReviewReport(source, analyzeReviewCoverage(source), stamps)).toEqual(ordinary);
  });

  test("counts but entirely omits oversized raw canonical-equivalent occurrences", () => {
    const word = "각".repeat(80);
    const oversized = word.normalize("NFD");
    expect(word.length).toBeLessThanOrEqual(NAMED_WORD_FREQUENCY_LIMITS.queryUnits);
    expect(oversized.length).toBeGreaterThan(NAMED_WORD_FREQUENCY_LIMITS.excerptUnits);
    const saved = chapter(1, oversized + " " + word);
    const bundle = buildEditorialMetrics(snapshot(saved), { namedWord: word, paragraphLengths: false });
    const frequency = bundle.namedWordFrequency;
    if (frequency.status === "refused" || frequency.status === "not-requested") throw new Error("Unexpected frequency absence");
    expect(frequency.occurrences).toBe(2);
    expect(frequency.tokenCount).toBe(2);
    expect(frequency.omittedEvidence).toBe(1);
    expect(frequency.evidence).toEqual([{
      chapterId: saved.chapterId, title: saved.title, order: saved.order, sourceVersion: saved.version,
      sourceHash: saved.hash, startOffset: oversized.length + 1, endOffset: saved.body.length, excerpt: word
    }]);
    expect(scanNamedWordFrequency(snapshot(saved), word)).toEqual(frequency);
  });
});
