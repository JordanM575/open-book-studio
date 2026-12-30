import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { ReviewSourceSnapshot, SavedReviewChapter, SkippedReviewChapter } from "@ai-book-studio/core/review";
import {
  SENTENCE_SPAN_LENGTH_DEFINITION, SENTENCE_SPAN_LENGTH_LIMITS, scanSentenceSpanLengths
} from "@ai-book-studio/core/review/sentence-span-length";

function chapter(order: number, body: string, version = 1): SavedReviewChapter {
  return { status: "saved", chapterId: `ch_segment${order}`, title: `Synthetic chapter ${order}`, order, version,
    hash: createHash("sha256").update(body, "utf8").digest("hex"), body };
}
function snapshot(...chapters: ReviewSourceSnapshot["chapters"]): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_segment" }, capturedAt: "2026-12-29T00:00:00Z", chapters };
}
function analyzed(source: ReviewSourceSnapshot) {
  const result = scanSentenceSpanLengths(source);
  if (result.status === "refused") throw new Error("Expected a bounded segment length result");
  return result;
}
const words = (count: number): string => Array.from({ length: count }, () => "lamp").join(" ");

describe("raw punctuation-delimited lexical segment metric", () => {
  test("literal terminator runs, wrapped lines, blank/paragraph boundaries and Unicode have exact source spans", () => {
    const a = chapter(1, "  One two\r\nthree!?\r\n \t\r\n—\n\n𐐀 cafe\u0301\u2028don’t。日本語。 العربية؟\u2029last line", 3);
    const b = chapter(2, "next chapter");
    const result = analyzed(snapshot(a, b));
    const excerpts = ["  One two\r\nthree!?", "𐐀 cafe\u0301\u2028don’t。", "日本語。", " العربية؟", "last line", "next chapter"];
    expect(result.status).toBe("complete");
    expect<string>(result.metricId).toBe(SENTENCE_SPAN_LENGTH_DEFINITION.id);
    expect(result.distribution).toEqual({ segments: 6, lexicalUnits: 12, minimum: 1, maximum: 3,
      buckets: { "1-10": 6, "11-20": 0, "21-40": 0, "41+": 0 } });
    expect(result.evidence.map(item => item.excerpt)).toEqual(excerpts);
    expect(result.evidence.map(item => item.lexicalUnits)).toEqual([3, 3, 1, 1, 2, 2]);
    for (const [i, item] of result.evidence.entries()) {
      const owner = i < 5 ? a : b;
      const expected = excerpts[i]!;
      expect(item.chapterId).toBe(owner.chapterId);
      expect(item.sourceVersion).toBe(owner.version);
      expect(item.sourceHash).toBe(owner.hash);
      expect(item.startOffset).toBe(owner.body.indexOf(expected));
      expect(item.segmentStart).toBe(item.startOffset);
      expect(item.segmentEnd).toBe(item.startOffset + expected.length);
      expect(item.endOffset).toBe(item.segmentEnd);
      expect(owner.body.slice(item.startOffset, item.endOffset)).toBe(expected);
    }
  });

  test("transparent punctuation heuristic intentionally splits decimals and abbreviations, not a language or quality verdict", () => {
    const body = '"Dr. 3.14?" she said… 日本語。';
    const result = analyzed(snapshot(chapter(1, body)));
    expect(result.evidence.map(item => item.excerpt)).toEqual(['"Dr.', " 3.", "14?", '" she said…', " 日本語。"]);
    expect(result.evidence.map(item => item.lexicalUnits)).toEqual([1, 1, 1, 2, 1]);
    expect(result.distribution.lexicalUnits).toBe(6);
    expect(SENTENCE_SPAN_LENGTH_DEFINITION.definition).toContain("Decimal points, abbreviations");
    expect(SENTENCE_SPAN_LENGTH_DEFINITION.definition).toContain("not scores");
    expect(analyzed(snapshot(chapter(1, "!!! … —\r\n\r\n！？"))).status).toBe("insufficient-evidence");
  });

  test("descriptive buckets at exact edges and capped literal evidence preserve the complete scalar span", () => {
    const a = chapter(1, [1, 10, 11, 20, 21, 40, 41].map(n => `${words(n)}!`).join("\n"));
    const b = chapter(2, `${"a".repeat(159)}𐐀 more.`);
    const result = analyzed(snapshot(a, b));
    expect(result.distribution).toEqual({ segments: 8, lexicalUnits: 146, minimum: 1, maximum: 41,
      buckets: { "1-10": 3, "11-20": 2, "21-40": 2, "41+": 1 } });
    const item = result.evidence.find(row => row.chapterId === b.chapterId)!;
    expect(item.startOffset).toBe(0);
    expect(item.endOffset).toBe(159);
    expect(item.segmentEnd).toBe(b.body.length);
    expect(item.excerpt).toBe("a".repeat(159));
    const repeated = analyzed(snapshot(chapter(1, Array.from({ length: 10 }, () => "one.").join("\n"))));
    expect(repeated.distribution.segments).toBe(10);
    expect(repeated.evidence).toHaveLength(SENTENCE_SPAN_LENGTH_LIMITS.evidencePerBucket);
    expect(repeated.omittedEvidence).toBe(2);
  });

  test("partial and insufficient evidence omit invalid chapters and project only known source metadata", () => {
    const skipped = { status: "skipped", fileName: "chapter.md", order: null, reason: "unreadable",
      privateFixtureExtra: "never retain" } satisfies SkippedReviewChapter & { privateFixtureExtra: string };
    const scope = { kind: "book" as const, bookId: "book_segment", privateFixtureExtra: "never retain" };
    const source = { ...snapshot(chapter(1, "one."), chapter(2, "should not count.\ud800"), chapter(3, "—"), skipped), scope };
    const result = analyzed(source);
    expect(result.status).toBe("partial");
    expect(result.distribution.segments).toBe(1);
    expect(result.chapters.map(row => row.status)).toEqual(["included", "malformed-unicode", "empty", "skipped"]);
    expect(result.chapters.slice(1).map(row => row.distribution)).toEqual([null,
      { segments: 0, lexicalUnits: 0, minimum: null, maximum: null,
        buckets: { "1-10": 0, "11-20": 0, "21-40": 0, "41+": 0 } }, null]);
    expect(result.scope).toEqual({ kind: "book", bookId: "book_segment" });
    expect(result.chapters[3]?.source).toEqual({ status: "skipped", fileName: "chapter.md", order: null, reason: "unreadable" });
    expect(JSON.stringify(result)).not.toContain("privateFixtureExtra");
    expect(analyzed(snapshot(skipped, chapter(4, "—"))).status).toBe("insufficient-evidence");
  });

  test("inclusive exact limits and ambiguous or invalid source identity refuse before any partial report", () => {
    const count = SENTENCE_SPAN_LENGTH_LIMITS.chapters;
    const empty = Array.from({ length: count }, (_, i) => chapter(i + 1, ""));
    expect(analyzed(snapshot(...empty)).chapters).toHaveLength(count);
    expect(scanSentenceSpanLengths(snapshot(...empty, chapter(count + 1, "")))).toEqual({ status: "refused", reason: "source-limit" });
    const units = SENTENCE_SPAN_LENGTH_LIMITS.sourceUnits;
    expect(analyzed(snapshot(chapter(1, " ".repeat(units)))).status).toBe("insufficient-evidence");
    expect(scanSentenceSpanLengths(snapshot(chapter(1, " ".repeat(units + 1))))).toEqual({ status: "refused", reason: "source-limit" });
    const a = chapter(1, "a.");
    for (const bad of [snapshot(a, a), snapshot({ ...a, version: 0 }), snapshot({ ...a, order: -1 }), snapshot({ ...a, hash: "bad" })])
      expect(scanSentenceSpanLengths(bad)).toEqual({ status: "refused", reason: "source-identity" });
  });

  test("22 synthetic chapters and 70000 lexical units: one planted punctuation split has exact delta and unchanged others", () => {
    const long = words(30);
    const base = Array.from({ length: 22 }, (_, i) => chapter(i + 1,
      Array.from({ length: 106 }, () => `${long}.`).join("\n") + (i === 0 ? `\n${words(40)}.` : "")));
    const original = snapshot(...base);
    const frozen = JSON.stringify(original);
    const first = analyzed(original);
    expect(first.distribution).toEqual({ segments: 2333, lexicalUnits: 70000, minimum: 30, maximum: 40,
      buckets: { "1-10": 0, "11-20": 0, "21-40": 2333, "41+": 0 } });
    expect(first.evidence).toHaveLength(8);
    expect(first.omittedEvidence).toBe(2325);
    const old = base[0]!;
    const planted = chapter(1, old.body.replace(long, `${words(10)}. ${words(20)}`), 2);
    const second = analyzed(snapshot(planted, ...base.slice(1)));
    expect(second.distribution).toEqual({ segments: 2334, lexicalUnits: 70000, minimum: 10, maximum: 40,
      buckets: { "1-10": 1, "11-20": 1, "21-40": 2332, "41+": 0 } });
    expect(second.chapters.slice(1)).toEqual(first.chapters.slice(1));
    expect(second.evidence.slice(0, 2).map(item => [item.excerpt, item.sourceVersion, item.sourceHash])).toEqual([
      [`${words(10)}.`, 2, planted.hash], [` ${words(20)}.`, 2, planted.hash]
    ]);
    expect(second.evidence[0]?.segmentEnd).toBe(words(10).length + 1);
    expect(second.evidence[1]?.segmentStart).toBe(words(10).length + 1);
    expect(JSON.stringify(original)).toBe(frozen);
  });
});
