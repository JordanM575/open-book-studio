import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { ReviewSourceSnapshot, SavedReviewChapter, SkippedReviewChapter } from "@ai-book-studio/core/review";
import {
  NAMED_PHRASE_FREQUENCY_DEFINITION, NAMED_PHRASE_FREQUENCY_LIMITS, scanNamedPhraseFrequency
} from "@ai-book-studio/core/review/named-phrase-frequency";

function chapter(order: number, body: string, version = 1): SavedReviewChapter {
  return { status: "saved", chapterId: `ch_phrase${order}`, title: `Synthetic chapter ${order}`, order, version,
    hash: createHash("sha256").update(body, "utf8").digest("hex"), body };
}
function snapshot(...chapters: ReviewSourceSnapshot["chapters"]): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_phrase" }, capturedAt: "2026-12-29T00:00:00Z", chapters };
}
function measured(source: ReviewSourceSnapshot, phrase: string) {
  const result = scanNamedPhraseFrequency(source, phrase);
  if (result.status === "refused") throw new Error("Expected a bounded lexical phrase result");
  return result;
}

describe("named 2–5-token lexical window frequency", () => {
  test("overlapping 2, 3, 4 and 5-token windows have exact denominators and never join chapters", () => {
    const a = chapter(1, "one one one one one one");
    const b = chapter(2, "one");
    const c = chapter(3, "one one");
    const source = snapshot(a, b, c);
    const exact = [
      { phrase: "one one", n: 2, count: 6, windows: [5, 0, 1] },
      { phrase: "one one one", n: 3, count: 4, windows: [4, 0, 0] },
      { phrase: "one one one one", n: 4, count: 3, windows: [3, 0, 0] },
      { phrase: "one one one one one", n: 5, count: 2, windows: [2, 0, 0] }
    ];
    for (const row of exact) {
      const result = measured(source, row.phrase);
      expect(result.status).toBe("complete");
      expect<string>(result.metricId).toBe(NAMED_PHRASE_FREQUENCY_DEFINITION.id);
      expect(result.phraseTokens).toBe(row.n);
      expect(result.tokenCount).toBe(9);
      expect(result.eligibleWindows).toBe(row.count);
      expect(result.occurrences).toBe(row.count);
      expect(result.chapters.map(item => item.eligibleWindows)).toEqual(row.windows);
      expect(result.chapters.map(item => item.occurrences)).toEqual(row.windows);
      expect(result.chapters[1]?.status).toBe("too-short");
      expect(result.evidence.filter(item => item.chapterId === a.chapterId).map(item => item.startOffset))
        .toEqual(Array.from({ length: row.windows[0]! }, (_, i) => i * 4));
      expect(result.evidence.every(item => item.excerpt === row.phrase)).toBe(true);
    }
    expect(measured(snapshot(chapter(1, "red"), chapter(2, "lamp")), "red lamp"))
      .toMatchObject({ status: "insufficient-evidence", tokenCount: 2, eligibleWindows: 0, occurrences: 0 });
    expect(measured(snapshot(chapter(1, "red blue")), "red lamp"))
      .toMatchObject({ status: "complete", tokenCount: 2, eligibleWindows: 1, occurrences: 0 });
    expect(measured(snapshot(chapter(1, "red lamp")), "red lamp").occurrences).toBe(1);
  });

  test("normalization, RTL, supplementary letters and punctuation-crossing literal UTF-16 evidence", () => {
    const a = chapter(1, "🚢 CAFE\u0301,\r\nDON’T Arabic. cafe\u0301 — don't", 4);
    const source = snapshot(a, chapter(2, "𐐀?ليلى!\n𐐨 ليلى", 2));
    const result = measured(source, "café don't");
    expect(result.normalizedPhrase).toBe("café don't");
    expect(result.tokenCount).toBe(9);
    expect(result.eligibleWindows).toBe(7);
    expect(result.occurrences).toBe(2);
    expect(result.evidence.map(item => item.excerpt)).toEqual(["CAFE\u0301,\r\nDON’T", "cafe\u0301 — don't"]);
    for (const item of result.evidence) {
      expect(item.chapterId).toBe(a.chapterId);
      expect(item.sourceVersion).toBe(4);
      expect(item.sourceHash).toBe(a.hash);
      expect(item.startOffset).toBe(a.body.indexOf(item.excerpt));
      expect(item.endOffset).toBe(item.startOffset + item.excerpt.length);
      expect(a.body.slice(item.startOffset, item.endOffset)).toBe(item.excerpt);
    }
    const rtl = measured(source, "𐐨 ليلى");
    expect(rtl.occurrences).toBe(2);
    expect(rtl.evidence.map(item => [item.startOffset, item.endOffset, item.excerpt])).toEqual([
      [0, 7, "𐐀?ليلى"], [9, 16, "𐐨 ليلى"]
    ]);
    expect(NAMED_PHRASE_FREQUENCY_DEFINITION.definition).toContain("cross punctuation, sentence and line boundaries");
    expect(NAMED_PHRASE_FREQUENCY_DEFINITION.definition).toContain("never chapter boundaries");
  });

  test("exact bounded evidence retains complete spans, counts but omits longer punctuation gaps", () => {
    const long = `red${"-".repeat(200)}lamp`;
    const a = chapter(1, `${long}.\n${Array.from({ length: 70 }, () => "red lamp").join("\n")}`);
    const result = measured(snapshot(a), "red lamp");
    expect(result.tokenCount).toBe(142);
    expect(result.eligibleWindows).toBe(141);
    expect(result.occurrences).toBe(71);
    expect(result.evidence).toHaveLength(64);
    expect(result.omittedEvidence).toBe(7);
    expect(result.evidence[0]?.startOffset).toBe(long.length + 2);
    expect(result.evidence.every(item => item.excerpt === "red lamp" && a.body.slice(item.startOffset, item.endOffset) === item.excerpt)).toBe(true);
    const edge = chapter(2, `red${"-".repeat(153)}lamp. red${"-".repeat(154)}lamp`);
    const bounded = measured(snapshot(edge), "red lamp");
    expect(bounded.occurrences).toBe(2);
    expect(bounded.evidence).toHaveLength(1);
    expect(bounded.evidence[0]?.excerpt.length).toBe(160);
    expect(bounded.omittedEvidence).toBe(1);
  });

  test("strict explicit query, inclusive source caps, identity and known-only partial coverage", () => {
    const a = chapter(1, "red lamp");
    for (const phrase of ["", "red", "a b c d e f", " red lamp", "red  lamp", "red\tlamp", "red-lamp", "red lamp.", "a \ud800", `${"a".repeat(127)} b`])
      expect(scanNamedPhraseFrequency(snapshot(a), phrase)).toEqual({ status: "refused", reason: "invalid-phrase" });
    const query = `${"a".repeat(126)} b`;
    expect(measured(snapshot(chapter(1, query)), query).occurrences).toBe(1);
    const skipped: SkippedReviewChapter & { extra: string } = {
      status: "skipped", fileName: "chapter.md", order: null, reason: "unreadable", extra: "private"
    };
    const scope = { kind: "book" as const, bookId: "book_phrase", extra: "private" };
    const result = measured({ ...snapshot(a, chapter(2, "red lamp\ud800"), chapter(3, "—"), chapter(4, "red"), skipped), scope }, "red lamp");
    expect(result.status).toBe("partial");
    expect(result.tokenCount).toBe(3);
    expect(result.eligibleWindows).toBe(1);
    expect(result.occurrences).toBe(1);
    expect(result.chapters.map(row => row.status)).toEqual(["included", "malformed-unicode", "empty", "too-short", "skipped"]);
    expect(result.chapters.map(row => [row.tokenCount, row.eligibleWindows, row.occurrences]))
      .toEqual([[2, 1, 1], [null, null, null], [0, 0, 0], [1, 0, 0], [null, null, null]]);
    expect(result.scope).toEqual({ kind: "book", bookId: "book_phrase" });
    expect(result.chapters[4]?.source).toEqual({ status: "skipped", fileName: "chapter.md", order: null, reason: "unreadable" });
    expect(JSON.stringify(result)).not.toContain('"extra"');
    expect(measured(snapshot(skipped, chapter(4, "red")), "red lamp").status).toBe("insufficient-evidence");
    const count = NAMED_PHRASE_FREQUENCY_LIMITS.chapters;
    const empty = Array.from({ length: count }, (_, i) => chapter(i + 1, ""));
    expect(measured(snapshot(...empty), "red lamp").chapters).toHaveLength(count);
    expect(scanNamedPhraseFrequency(snapshot(...empty, chapter(count + 1, "")), "red lamp"))
      .toEqual({ status: "refused", reason: "source-limit" });
    const units = NAMED_PHRASE_FREQUENCY_LIMITS.sourceUnits;
    expect(measured(snapshot(chapter(1, " ".repeat(units))), "red lamp").status).toBe("insufficient-evidence");
    expect(scanNamedPhraseFrequency(snapshot(chapter(1, " ".repeat(units + 1))), "red lamp"))
      .toEqual({ status: "refused", reason: "source-limit" });
    for (const bad of [snapshot(a, a), snapshot({ ...a, version: 0 }), snapshot({ ...a, order: -1 }), snapshot({ ...a, hash: "bad" })])
      expect(scanNamedPhraseFrequency(bad, "red lamp")).toEqual({ status: "refused", reason: "source-identity" });
  });

  test("22 synthetic chapters and 70000 tokens: planted correction changes one occurrence without changing denominator", () => {
    const cycle = "red lamp blue lantern";
    const base = Array.from({ length: 22 }, (_, i) => chapter(i + 1,
      Array.from({ length: i === 0 ? 805 : 795 }, () => cycle).join(" ")));
    const before = snapshot(...base);
    const original = JSON.stringify(before);
    const first = measured(before, "red lamp");
    expect(first).toMatchObject({ status: "complete", tokenCount: 70000, eligibleWindows: 69978,
      occurrences: 17500, phraseTokens: 2, omittedEvidence: 17436 });
    expect(first.evidence).toHaveLength(64);
    const a = base[0]!;
    const changed = chapter(1, a.body.replace("red", "green"), 2);
    const second = measured(snapshot(changed, ...base.slice(1)), "red lamp");
    expect(second).toMatchObject({ status: "complete", tokenCount: 70000, eligibleWindows: 69978, occurrences: 17499, omittedEvidence: 17435 });
    expect(second.chapters.slice(1)).toEqual(first.chapters.slice(1));
    expect(second.chapters[0]?.occurrences).toBe(804);
    expect(second.chapters[0]?.eligibleWindows).toBe(3219);
    expect(second.evidence[0]).toMatchObject({ chapterId: changed.chapterId, sourceVersion: 2, sourceHash: changed.hash,
      startOffset: "green lamp blue lantern ".length, endOffset: "green lamp blue lantern red lamp".length, excerpt: "red lamp" });
    expect(JSON.stringify(before)).toBe(original);
  });
});
