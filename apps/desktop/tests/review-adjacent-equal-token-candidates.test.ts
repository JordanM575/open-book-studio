import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { ReviewSourceSnapshot, SavedReviewChapter, SkippedReviewChapter } from "@ai-book-studio/core/review";
import { scanRepetition } from "@ai-book-studio/core/review/repetition";
import {
  ADJACENT_EQUAL_TOKEN_DEFINITION, ADJACENT_EQUAL_TOKEN_LIMITS, scanAdjacentEqualTokenCandidates
} from "@ai-book-studio/core/review/adjacent-equal-token-candidates";

function chapter(order: number, body: string, version = 1): SavedReviewChapter {
  return { status: "saved", chapterId: `ch_adjacent${order}`, title: `Synthetic chapter ${order}`, order, version,
    hash: createHash("sha256").update(body, "utf8").digest("hex"), body };
}
function snapshot(...chapters: ReviewSourceSnapshot["chapters"]): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_adjacent" }, capturedAt: "2026-12-31T00:00:00Z", chapters };
}
function measured(source: ReviewSourceSnapshot) {
  const result = scanAdjacentEqualTokenCandidates(source);
  if (result.status === "refused") throw new Error("Expected a bounded adjacent-token candidate result");
  return result;
}

describe("adjacent equal lexical token candidates", () => {
  test("finds a single adjacent duplicate not reported by repeated three-token windows, without asserting an error", () => {
    const a = chapter(1, "The the door opened.");
    const source = snapshot(a);
    expect(scanRepetition(source).findings).toEqual([]);
    const result = measured(source);
    expect<string>(result.metricId).toBe(ADJACENT_EQUAL_TOKEN_DEFINITION.id);
    expect(ADJACENT_EQUAL_TOKEN_DEFINITION.definition).toContain("not errors");
    expect(result).toMatchObject({ status: "complete", tokenCount: 4, eligiblePairs: 3, candidates: 1, omittedEvidence: 0 });
    expect(result.evidence).toEqual([{
      chapterId: a.chapterId, title: a.title, order: a.order, sourceVersion: a.version, sourceHash: a.hash,
      startOffset: 0, endOffset: 7, excerpt: "The the"
    }]);
  });

  test("counts overlapping NFC/case/apostrophe pairs with exact raw UTF-16 evidence and never joins chapters", () => {
    const a = chapter(1, "Had had HAD; café CAFE\u0301\tcafé\u00a0CAFÉ\ndon't don’t\nsame, same\nsame\nsame\nred blue", 7);
    const b = chapter(2, "blue");
    const c = chapter(3, "blue");
    const source = snapshot(a, b, c);
    const result = measured(source);
    expect(result).toMatchObject({ status: "complete", tokenCount: 17, eligiblePairs: 7, candidates: 6, omittedEvidence: 0 });
    expect(result.chapters.map(item => [item.status, item.tokenCount, item.eligiblePairs, item.candidates]))
      .toEqual([["included", 15, 7, 6], ["no-eligible-pairs", 1, 0, 0], ["no-eligible-pairs", 1, 0, 0]]);
    const excerpts = ["Had had", "had HAD", "café CAFE\u0301", "CAFE\u0301\tcafé", "café\u00a0CAFÉ", "don't don’t"];
    expect(result.evidence).toEqual(excerpts.map(excerpt => {
      const startOffset = a.body.indexOf(excerpt);
      return { chapterId: a.chapterId, title: a.title, order: a.order, sourceVersion: 7, sourceHash: a.hash,
        startOffset, endOffset: startOffset + excerpt.length, excerpt };
    }));
    expect(result.evidence.every(e => a.body.slice(e.startOffset, e.endOffset) === e.excerpt)).toBe(true);
  });

  test("only tabs and Unicode space separators form eligible gaps, not punctuation or line breaks", () => {
    const a = chapter(1, "word\u2003word\u2028word\rword\r\nword\nword, word-word' word\u000bword");
    const result = measured(snapshot(a));
    expect(result).toMatchObject({ status: "complete", tokenCount: 10, eligiblePairs: 1, candidates: 1, omittedEvidence: 0 });
    expect(result.evidence.map(item => item.excerpt)).toEqual(["word\u2003word"]);
    expect(measured(snapshot(chapter(1, "red blue")))).toMatchObject({
      status: "complete", tokenCount: 2, eligiblePairs: 1, candidates: 0, evidence: [], omittedEvidence: 0
    });
    expect(measured(snapshot(chapter(1, "red\nred")))).toMatchObject({
      status: "insufficient-evidence", tokenCount: 2, eligiblePairs: 0, candidates: 0
    });
  });

  test("keeps unknown coverage separate and projects no source bodies or structural extras", () => {
    const saved = { ...chapter(1, "go go"), privateExtra: "DO NOT RETAIN" };
    const malformed = chapter(2, "fake fake\ud800");
    const skipped: SkippedReviewChapter & { body: string } = {
      status: "skipped", fileName: "missing.md", order: 3, reason: "unreadable", body: "DO NOT RETAIN"
    };
    const src = snapshot(saved, malformed, skipped, chapter(4, ".."), chapter(5, "solo"));
    const source = { ...src, scope: { ...src.scope, extra: "DO NOT RETAIN" } };
    const result = measured(source);
    expect(result).toMatchObject({ status: "partial", tokenCount: 3, eligiblePairs: 1, candidates: 1 });
    expect(result.chapters.map(item => [item.status, item.tokenCount, item.eligiblePairs, item.candidates]))
      .toEqual([["included", 2, 1, 1], ["malformed-unicode", null, null, null], ["skipped", null, null, null], ["empty", 0, 0, 0], ["no-eligible-pairs", 1, 0, 0]]);
    expect(result.chapters[0]?.source).toEqual({
      status: "saved", chapterId: saved.chapterId, title: saved.title, order: saved.order, version: saved.version, hash: saved.hash
    });
    expect(result.chapters[2]?.source).toEqual({ status: "skipped", fileName: "missing.md", order: 3, reason: "unreadable" });
    expect(result.scope).toEqual(src.scope);
    expect(JSON.stringify(result)).not.toContain("DO NOT RETAIN");
    expect(JSON.stringify(result)).not.toContain("fake fake");
    expect(measured(snapshot(malformed, skipped))).toMatchObject({
      status: "insufficient-evidence", tokenCount: 0, eligiblePairs: 0, candidates: 0
    });
  });

  test("counts long candidates without truncating their literal evidence and keeps at most 64 full spans", () => {
    const token = "x".repeat(77) + "𐐀";
    const exact = token + "  " + token;
    const oversize = "a".repeat(80) + " " + "a".repeat(80);
    const a = chapter(1, [exact, oversize, ...Array<string>(65).fill("foo foo")].join("\n"));
    const result = measured(snapshot(a));
    expect(exact.length).toBe(ADJACENT_EQUAL_TOKEN_LIMITS.excerptUnits);
    expect(oversize.length).toBe(ADJACENT_EQUAL_TOKEN_LIMITS.excerptUnits + 1);
    expect(result).toMatchObject({ status: "complete", tokenCount: 134, eligiblePairs: 67, candidates: 67, omittedEvidence: 3 });
    expect(result.evidence.length).toBe(ADJACENT_EQUAL_TOKEN_LIMITS.evidence);
    expect(result.evidence[0]?.excerpt).toBe(exact);
    expect(result.evidence.slice(1).every(item => item.excerpt === "foo foo")).toBe(true);
    expect(result.evidence.every(item => a.body.slice(item.startOffset, item.endOffset) === item.excerpt &&
      item.endOffset - item.startOffset <= ADJACENT_EQUAL_TOKEN_LIMITS.excerptUnits)).toBe(true);
    expect(result.evidence.map(item => item.startOffset)).toEqual([0, ...Array.from({ length: 63 }, (_, i) => exact.length + oversize.length + 2 + i * 8)]);
  });

  test("refuses excess source units, source count, metadata and ambiguous or malformed identity without findings", () => {
    const limits = ADJACENT_EQUAL_TOKEN_LIMITS;
    const a = chapter(1, "go go");
    const sourceLimit = { status: "refused", reason: "source-limit" } as const;
    const identity = { status: "refused", reason: "source-identity" } as const;
    const skipped = (order: number): SkippedReviewChapter => ({ status: "skipped", order, fileName: `skipped${order}.md`, reason: "unreadable" });
    expect(measured(snapshot(...Array.from({ length: limits.chapters }, (_, i) => skipped(i))))).toMatchObject({
      status: "insufficient-evidence", tokenCount: 0, eligiblePairs: 0, candidates: 0
    });
    expect(scanAdjacentEqualTokenCandidates(snapshot(...Array.from({ length: limits.chapters + 1 }, (_, i) => skipped(i))))).toEqual(sourceLimit);
    expect(measured(snapshot(chapter(1, " ".repeat(limits.sourceUnits))))).toMatchObject({
      status: "insufficient-evidence", tokenCount: 0, eligiblePairs: 0, candidates: 0
    });
    expect(scanAdjacentEqualTokenCandidates(snapshot(chapter(1, " ".repeat(limits.sourceUnits + 1))))).toEqual(sourceLimit);
    expect(measured(snapshot({ ...a, title: "x".repeat(limits.titleUnits) }))).toMatchObject({ status: "complete", candidates: 1 });
    for (const source of [
      snapshot({ ...a, title: "x".repeat(limits.titleUnits + 1) }),
      snapshot({ ...a, chapterId: "x".repeat(limits.identityUnits + 1) }),
      snapshot({ ...skipped(1), fileName: "x".repeat(limits.skippedFileUnits + 1) }),
      snapshot({ ...skipped(1), reason: "x".repeat(limits.reasonUnits + 1) }),
      { ...snapshot(a), scope: { kind: "book" as const, bookId: "x".repeat(limits.identityUnits + 1) } },
      { ...snapshot(a), capturedAt: "x".repeat(limits.capturedAtUnits + 1) }
    ]) expect(scanAdjacentEqualTokenCandidates(source)).toEqual(sourceLimit);
    for (const source of [snapshot(a, { ...a, order: 2 }), snapshot({ ...a, version: 0 }),
      snapshot({ ...a, order: -1 }), snapshot({ ...a, hash: "bad" }), snapshot({ ...a, title: "bad\ud800" }),
      snapshot({ ...skipped(1), order: -1 }), snapshot(skipped(1), skipped(1))]) {
      expect(scanAdjacentEqualTokenCandidates(source)).toEqual(identity);
    }
  });
});
