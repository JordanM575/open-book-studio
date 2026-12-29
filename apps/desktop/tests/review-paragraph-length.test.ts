import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { ReviewSourceSnapshot, SavedReviewChapter } from "@ai-book-studio/core/review";
import {
  PARAGRAPH_LENGTH_DEFINITION, PARAGRAPH_LENGTH_LIMITS, scanParagraphLengths
} from "@ai-book-studio/core/review/paragraph-length";

function chapter(order: number, body: string, version = 1): SavedReviewChapter {
  return {
    status: "saved", chapterId: "ch_paragraph" + order, title: "Synthetic chapter " + order,
    order, version, hash: createHash("sha256").update(body, "utf8").digest("hex"), body
  };
}
function snapshot(...chapters: ReviewSourceSnapshot["chapters"]): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_paragraph" }, capturedAt: "2026-12-29T00:00:00Z", chapters };
}
function analyzed(source: ReviewSourceSnapshot) {
  const result = scanParagraphLengths(source);
  if (result.status === "refused") throw new Error("Expected a bounded paragraph length result");
  return result;
}
const paragraph = (words: number): string => Array.from({ length: words }, () => "lamp").join(" ");

describe("lexical paragraph length distribution", () => {
  test("uses explicit Unicode and blank-line boundaries and exact descriptive bucket edges", () => {
    const a = chapter(1, "  One two\r\nthree.\r\n \t\r\n—\r\n\r\n𐐀 cafe\u0301\u2028don’t.\u2029ليلى هنا");
    const b = chapter(2, [21, 50, 51, 100, 101, 20].map(paragraph).join("\n\n"), 3);
    const source = snapshot(a, b);
    const result = analyzed(source);
    expect(result.status).toBe("complete");
    expect(result.distribution).toEqual({
      paragraphs: 9, lexicalWords: 351, minimum: 2, maximum: 101,
      buckets: { "1-20": 4, "21-50": 2, "51-100": 2, "101+": 1 }
    });
    expect(result.chapters[0]?.distribution).toEqual({
      paragraphs: 3, lexicalWords: 8, minimum: 2, maximum: 3,
      buckets: { "1-20": 3, "21-50": 0, "51-100": 0, "101+": 0 }
    });
    expect(result.evidence.slice(0, 3).map(item => item.excerpt)).toEqual([
      "  One two\r\nthree.", "𐐀 cafe\u0301\u2028don’t.", "ليلى هنا"
    ]);
    expect(result.evidence.slice(3).map(item => item.lexicalWords)).toEqual([21, 50, 51, 100, 101, 20]);
    for (const item of result.evidence) {
      const exact = item.chapterId === a.chapterId ? a : b;
      expect(item.sourceVersion).toBe(exact.version);
      expect(item.sourceHash).toBe(exact.hash);
      expect(item.startOffset).toBe(item.paragraphStart);
      expect(item.endOffset).toBeLessThanOrEqual(item.paragraphEnd);
      expect(exact.body.slice(item.startOffset, item.endOffset)).toBe(item.excerpt);
    }
    expect(result.omittedEvidence).toBe(0);
    expect(source.chapters).toEqual([a, b]);
    expect(analyzed(source)).toEqual(result);
    expect(PARAGRAPH_LENGTH_DEFINITION.definition).toContain("not quality or pacing judgments");
  });

  test("wrapped nonblank lines remain one paragraph, CR blank lines split, chapters never join", () => {
    const a = chapter(1, "Light\rstone\r \rHarbor");
    const b = chapter(2, "Still");
    const result = analyzed(snapshot(a, b));
    expect(result.distribution).toEqual({
      paragraphs: 3, lexicalWords: 4, minimum: 1, maximum: 2,
      buckets: { "1-20": 3, "21-50": 0, "51-100": 0, "101+": 0 }
    });
    expect(result.evidence.map(item => [item.chapterId, item.paragraphStart, item.paragraphEnd, item.excerpt])).toEqual([
      [a.chapterId, 0, 11, "Light\rstone"], [a.chapterId, 14, 20, "Harbor"], [b.chapterId, 0, 5, "Still"]
    ]);
  });

  test("bounds literal excerpts without splitting a supplementary scalar and preserves full paragraph extent", () => {
    const body = "x".repeat(159) + "𐐀 z";
    const a = chapter(1, body);
    const result = analyzed(snapshot(a));
    expect(result.evidence[0]).toMatchObject({
      paragraphStart: 0, paragraphEnd: body.length, lexicalWords: 2,
      startOffset: 0, endOffset: 159, excerpt: "x".repeat(159)
    });
    expect(result.distribution.lexicalWords).toBe(2);
  });

  test("reports missing, empty and malformed chapters without accepting partial counts from them", () => {
    const a = chapter(1, "lamp.\n\nstone");
    const empty = chapter(2, "— 🕯");
    const malformed = chapter(3, "harbor\n\nlamp\ud800");
    const skipped = { status: "skipped", fileName: "missing.md", order: null, reason: "Synthetic missing" } as const;
    const result = analyzed(snapshot(a, empty, malformed, skipped));
    expect(result.status).toBe("partial");
    expect(result.distribution).toMatchObject({ paragraphs: 2, lexicalWords: 2 });
    expect(result.chapters.map(item => item.status)).toEqual(["included", "empty", "malformed-unicode", "skipped"]);
    expect(result.chapters[1]?.distribution).toMatchObject({ paragraphs: 0, lexicalWords: 0, minimum: null, maximum: null });
    expect(result.chapters[2]?.distribution).toBeNull();
    expect(result.chapters[3]?.distribution).toBeNull();
    expect(result.evidence.every(item => item.chapterId === a.chapterId)).toBe(true);
    expect(analyzed(snapshot(empty, malformed, skipped))).toMatchObject({
      status: "insufficient-evidence", distribution: { paragraphs: 0, lexicalWords: 0 }, evidence: []
    });
  });

  test("projects known scope and skipped source fields without retaining structural extras", () => {
    const skipped = { status: "skipped", fileName: "missing.md", order: null, reason: "Synthetic missing",
      privateExtra: "not a report field", body: "hidden synthetic extra" } as const;
    const original = snapshot(chapter(1, "lamp"), skipped);
    const scope = { ...original.scope, privateExtra: "not a scope field" };
    const result = analyzed({ ...original, scope });
    expect(result.scope).toEqual(original.scope);
    expect(result.chapters[1]?.source).toEqual({
      status: "skipped", fileName: "missing.md", order: null, reason: "Synthetic missing"
    });
    expect(JSON.stringify(result)).not.toContain("privateExtra");
    expect(JSON.stringify(result)).not.toContain("hidden synthetic extra");
  });

  test("inclusive source and chapter limits and exact source identity refusal", () => {
    const { chapters, sourceUnits } = PARAGRAPH_LENGTH_LIMITS;
    const atChapterLimit = snapshot(...Array.from({ length: chapters }, (_, i) => chapter(i + 1, "")));
    expect(analyzed(atChapterLimit).chapters).toHaveLength(chapters);
    expect(scanParagraphLengths(snapshot(...atChapterLimit.chapters, chapter(chapters + 1, "")))).toEqual({
      status: "refused", reason: "source-limit"
    });
    const atUnitLimit = snapshot(chapter(1, " ".repeat(sourceUnits - 4)), chapter(2, "lamp"));
    expect(analyzed(atUnitLimit).distribution).toMatchObject({ paragraphs: 1, lexicalWords: 1 });
    expect(scanParagraphLengths(snapshot(...atUnitLimit.chapters, chapter(3, " ")))).toEqual({
      status: "refused", reason: "source-limit"
    });
    const a = chapter(1, "lamp");
    expect(scanParagraphLengths(snapshot(a, { ...a, version: 2 }))).toEqual({ status: "refused", reason: "source-identity" });
    for (const malformed of [{ ...a, hash: "bad" }, { ...a, version: 0 }, { ...a, order: -1 }]) {
      expect(scanParagraphLengths(snapshot(malformed))).toEqual({ status: "refused", reason: "source-identity" });
    }
  });

  test("22 synthetic chapters and 70k lexical words have exact bounded evidence before and after a planted split", () => {
    const hundred = paragraph(100);
    const make = (n: number): string => Array(n).fill(hundred).join("\n\n");
    const chapters = Array.from({ length: 22 }, (_, i) => chapter(i + 1, make(i === 21 ? 70 : 30)));
    const initial = analyzed(snapshot(...chapters));
    expect(initial.distribution).toEqual({
      paragraphs: 700, lexicalWords: 70_000, minimum: 100, maximum: 100,
      buckets: { "1-20": 0, "21-50": 0, "51-100": 700, "101+": 0 }
    });
    expect(initial.evidence).toHaveLength(PARAGRAPH_LENGTH_LIMITS.evidencePerBucket);
    expect(initial.omittedEvidence).toBe(692);
    expect(initial.evidence.every((item, i) =>
      item.chapterId === "ch_paragraph1" && item.paragraphStart === i * (hundred.length + 2) &&
      item.paragraphEnd - item.paragraphStart === hundred.length)).toBe(true);
    const corrected = chapter(1, [paragraph(50), paragraph(50), make(29)].join("\n\n"), 2);
    const updated = analyzed(snapshot(corrected, ...chapters.slice(1)));
    expect(updated.distribution).toEqual({
      paragraphs: 701, lexicalWords: 70_000, minimum: 50, maximum: 100,
      buckets: { "1-20": 0, "21-50": 2, "51-100": 699, "101+": 0 }
    });
    expect(updated.chapters.slice(1)).toEqual(initial.chapters.slice(1));
    expect(updated.evidence).toHaveLength(10);
    expect(updated.omittedEvidence).toBe(691);
    expect(updated.evidence.every(item => item.chapterId === corrected.chapterId && item.sourceVersion === 2)).toBe(true);
  });
});
