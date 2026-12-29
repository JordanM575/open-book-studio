import { describe, expect, test } from "bun:test";
import type { ReviewSourceSnapshot, SavedReviewChapter } from "@ai-book-studio/core/review";
import {
  NAMED_WORD_FREQUENCY_DEFINITION, NAMED_WORD_FREQUENCY_LIMITS, scanNamedWordFrequency
} from "@ai-book-studio/core/review/word-frequency";

function chapter(order: number, body: string, version = 1): SavedReviewChapter {
  return {
    status: "saved", chapterId: "ch_frequency" + order, title: "Synthetic chapter " + order,
    order, version, hash: String(order).padStart(64, "0"), body
  };
}
function snapshot(...chapters: ReviewSourceSnapshot["chapters"]): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_frequency" }, capturedAt: "2026-12-29T00:00:00Z", chapters };
}
function analyzed(source: ReviewSourceSnapshot, word: string) {
  const result = scanNamedWordFrequency(source, word);
  if (result.status === "refused") throw new Error("Expected a bounded synthetic frequency result");
  return result;
}

describe("named lexical word frequency", () => {
  test("counts whole lexical tokens across selected chapters and preserves exact revision-bound excerpts", () => {
    const a = chapter(1, "Lantern lanterns — LANTERN. 🕯 lantern\n");
    const b = chapter(2, "A lantern, another lantern. lantern-like", 3);
    const source = snapshot(a, b);
    const result = analyzed(source, "Lantern");
    expect(result).toMatchObject({
      status: "complete", normalizedWord: "lantern", tokenCount: 10, occurrences: 6, omittedEvidence: 0
    });
    expect(result.chapters.map(({ tokenCount, occurrences }) => [tokenCount, occurrences])).toEqual([[4, 3], [6, 3]]);
    expect(result.evidence.map(item => item.excerpt)).toEqual(["Lantern", "LANTERN", "lantern", "lantern", "lantern", "lantern"]);
    for (const item of result.evidence) {
      const exact = item.chapterId === a.chapterId ? a : b;
      expect(item.sourceVersion).toBe(exact.version);
      expect(item.sourceHash).toBe(exact.hash);
      expect(exact.body.slice(item.startOffset, item.endOffset)).toBe(item.excerpt);
    }
    expect(result.chapters.map(item => item.source)).toEqual([
      { status: "saved", chapterId: a.chapterId, title: a.title, order: a.order, version: a.version, hash: a.hash },
      { status: "saved", chapterId: b.chapterId, title: b.title, order: b.order, version: b.version, hash: b.hash }
    ]);
    expect(source.chapters).toEqual([a, b]);
    expect(analyzed(source, "Lantern")).toEqual(result);
    expect(NAMED_WORD_FREQUENCY_DEFINITION.definition).toContain("not the Studio whitespace word count");
  });

  test("Unicode canonical equivalence, apostrophe boundaries, Arabic and supplementary letters use exact UTF-16 spans", () => {
    const a = chapter(1, "CAFÉ cafe\u0301 Café; don’t DON'T 'don’t' dont; ليلى ليلى؛ 𐐀 𐐨.");
    const source = snapshot(a);
    expect(analyzed(source, "café").evidence.map(x => x.excerpt)).toEqual(["CAFÉ", "cafe\u0301", "Café"]);
    expect(analyzed(source, "don't").evidence.map(x => x.excerpt)).toEqual(["don’t", "DON'T", "don’t"]);
    expect(analyzed(source, "ليلى").occurrences).toBe(2);
    const supplementary = analyzed(source, "𐐨");
    expect(supplementary.occurrences).toBe(2);
    for (const item of supplementary.evidence) {
      expect(item.endOffset - item.startOffset).toBe(2);
      expect(a.body.slice(item.startOffset, item.endOffset)).toBe(item.excerpt);
    }
  });

  test("empty and skipped bodies remain explicit; malformed trailing Unicode contributes no partial counts", () => {
    const a = chapter(1, "lamp lamp.");
    const b = chapter(2, "— 🕯");
    const c = chapter(3, "lamp lamp\ud800");
    const skipped = { status: "skipped", fileName: "missing.md", order: null, reason: "Synthetic missing" } as const;
    const result = analyzed(snapshot(a, b, c, skipped), "lamp");
    expect(result).toMatchObject({ status: "partial", tokenCount: 2, occurrences: 2, omittedEvidence: 0 });
    expect(result.chapters.map(x => [x.status, x.tokenCount, x.occurrences])).toEqual([
      ["included", 2, 2], ["empty", 0, 0], ["malformed-unicode", null, null], ["skipped", null, null]
    ]);
    expect(result.evidence.every(x => x.chapterId === a.chapterId)).toBe(true);
    expect(analyzed(snapshot(b, c, skipped), "lamp")).toMatchObject({
      status: "insufficient-evidence", tokenCount: 0, occurrences: 0, evidence: []
    });
    expect(analyzed(snapshot(a), "absent")).toMatchObject({ status: "complete", tokenCount: 2, occurrences: 0 });
  });

  test("rejects empty, multiple or nonlexical query tokens, malformed input and duplicate source identities", () => {
    const a = chapter(1, "lamp");
    for (const word of ["", "lamp post", "lamp\n", "'lamp", "lamp’", "🕯", "\ud800", "x".repeat(129)]) {
      expect(scanNamedWordFrequency(snapshot(a), word)).toEqual({ status: "refused", reason: "invalid-word" });
    }
    expect(scanNamedWordFrequency(snapshot(a, { ...a, version: 2 }), "lamp")).toEqual({
      status: "refused", reason: "source-identity"
    });
    expect(scanNamedWordFrequency(snapshot({ ...a, hash: "bad" }), "lamp")).toEqual({
      status: "refused", reason: "source-identity"
    });
    expect(scanNamedWordFrequency(snapshot(chapter(1, "x".repeat(NAMED_WORD_FREQUENCY_LIMITS.sourceUnits + 1))), "lamp")).toEqual({
      status: "refused", reason: "source-limit"
    });
  });

  test("chapter and source-unit ceilings are inclusive and malformed revision or order refuses", () => {
    const { chapters, sourceUnits } = NAMED_WORD_FREQUENCY_LIMITS;
    const atChapterLimit = snapshot(...Array.from({ length: chapters }, (_, i) => chapter(i + 1, "")));
    const accepted = analyzed(atChapterLimit, "lamp");
    expect(accepted).toMatchObject({ status: "insufficient-evidence", tokenCount: 0, occurrences: 0 });
    expect(accepted.chapters).toHaveLength(chapters);
    expect(scanNamedWordFrequency(snapshot(...atChapterLimit.chapters, chapter(chapters + 1, "")), "lamp")).toEqual({
      status: "refused", reason: "source-limit"
    });
    // Whitespace-only bodies exercise the inclusive total UTF-16 budget without constructing
    // millions of token occurrences or retaining additional excerpts.
    const atUnitLimit = snapshot(chapter(1, " ".repeat(sourceUnits - 4)), chapter(2, "lamp"));
    const boundary = analyzed(atUnitLimit, "lamp");
    expect(boundary).toMatchObject({ status: "complete", tokenCount: 1, occurrences: 1, omittedEvidence: 0 });
    expect(boundary.chapters.map(x => [x.status, x.tokenCount, x.occurrences])).toEqual([
      ["empty", 0, 0], ["included", 1, 1]
    ]);
    expect(scanNamedWordFrequency(snapshot(...atUnitLimit.chapters, chapter(3, " ")), "lamp")).toEqual({
      status: "refused", reason: "source-limit"
    });
    const a = chapter(1, "lamp");
    for (const malformed of [
      { ...a, version: 0 }, { ...a, version: 1.5 }, { ...a, order: -1 }, { ...a, order: Number.NaN }
    ]) {
      expect(scanNamedWordFrequency(snapshot(malformed), "lamp")).toEqual({ status: "refused", reason: "source-identity" });
    }
  });

  test("projects known scope and skipped source fields without retaining structural extras", () => {
    const skipped = { status: "skipped", fileName: "missing.md", order: null, reason: "Synthetic missing",
      privateExtra: "not a result field", body: "hidden synthetic extra" } as const;
    const original = snapshot(chapter(1, "lamp"), skipped);
    const scope = { ...original.scope, privateExtra: "not a scope field" };
    const result = analyzed({ ...original, scope }, "lamp");
    expect(result.scope).toEqual(original.scope);
    expect(result.chapters[1]?.source).toEqual({
      status: "skipped", fileName: "missing.md", order: null, reason: "Synthetic missing"
    });
    expect(result).toMatchObject({ status: "partial", tokenCount: 1, occurrences: 1 });
    expect(JSON.stringify(result)).not.toContain("privateExtra");
    expect(JSON.stringify(result)).not.toContain("hidden synthetic extra");
  });

  test("70k lexical tokens retain exact counts and only first bounded evidence in reading order", () => {
    const source = snapshot(...Array.from({ length: 7 }, (_, i) => chapter(i + 1, "lamp harbor ".repeat(5_000))));
    const result = analyzed(source, "lamp");
    expect(result).toMatchObject({ status: "complete", tokenCount: 70_000, occurrences: 35_000, omittedEvidence: 34_936 });
    expect(result.chapters.map(x => [x.tokenCount, x.occurrences])).toEqual(Array(7).fill([10_000, 5_000]));
    expect(result.evidence).toHaveLength(NAMED_WORD_FREQUENCY_LIMITS.evidence);
    expect(result.evidence.every((x, i) => x.chapterId === "ch_frequency1" && x.startOffset === i * 12)).toBe(true);
  });
});
