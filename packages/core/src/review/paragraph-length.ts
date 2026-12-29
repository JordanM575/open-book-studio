import { isWellFormedScalarText } from "../unicode";
import type { ReviewEvidenceSpan, ReviewMetricDefinition, ReviewSourceReference, ReviewSourceSnapshot } from "./index";

export const PARAGRAPH_LENGTH_VERSION = "paragraph-length-v1";
export const PARAGRAPH_LENGTH_DEFINITION: ReviewMetricDefinition = {
  id: PARAGRAPH_LENGTH_VERSION,
  label: "Lexical words per paragraph",
  definition:
    "A paragraph is a maximal run of nonblank lines within one saved chapter, separated by blank (empty after JavaScript String.trim) lines or Unicode paragraph separators. LF, CRLF, CR and Unicode line separators are line boundaries, not automatically paragraph boundaries. Count Unicode letter, number and combining-mark tokens with internal straight or curly apostrophes, as in named lexical word frequency. Exclude runs with no lexical tokens. Report counts, total lexical words, min/max and descriptive buckets 1–20, 21–50, 51–100, 101+ per chapter and across the selected book. These are descriptive ranges, not quality or pacing judgments or genre benchmarks. Raw saved body markup is not parsed. Retain the first eight paragraph examples per bucket in source order with full offsets and bounded literal excerpts."
};

export const PARAGRAPH_LENGTH_LIMITS = {
  sourceUnits: 4_000_000,
  chapters: 2_048,
  evidencePerBucket: 8,
  excerptUnits: 160
} as const;

type Bucket = "1-20" | "21-50" | "51-100" | "101+";
type Distribution = {
  paragraphs: number;
  lexicalWords: number;
  minimum: number | null;
  maximum: number | null;
  buckets: Record<Bucket, number>;
};

type ParagraphChapter = {
  source: ReviewSourceReference;
  status: "included" | "empty" | "malformed-unicode" | "skipped";
  distribution: Distribution | null;
};

type ParagraphEvidence = ReviewEvidenceSpan & {
  paragraphStart: number;
  paragraphEnd: number;
  lexicalWords: number;
  bucket: Bucket;
};

export type ParagraphLengthDistribution = {
  status: "complete" | "partial" | "insufficient-evidence";
  metricId: typeof PARAGRAPH_LENGTH_VERSION;
  scope: ReviewSourceSnapshot["scope"];
  capturedAt: string;
  distribution: Distribution;
  chapters: readonly ParagraphChapter[];
  evidence: readonly ParagraphEvidence[];
  omittedEvidence: number;
} | {
  status: "refused";
  reason: "source-limit" | "source-identity";
};

const TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/gu;

function emptyDistribution(): Distribution {
  return { paragraphs: 0, lexicalWords: 0, minimum: null, maximum: null,
    buckets: { "1-20": 0, "21-50": 0, "51-100": 0, "101+": 0 } };
}

function bucketFor(words: number): Bucket {
  return words <= 20 ? "1-20" : words <= 50 ? "21-50" : words <= 100 ? "51-100" : "101+";
}

function count(distribution: Distribution, words: number, bucket: Bucket): void {
  distribution.paragraphs += 1;
  distribution.lexicalWords += words;
  distribution.minimum = Math.min(distribution.minimum ?? words, words);
  distribution.maximum = Math.max(distribution.maximum ?? words, words);
  distribution.buckets[bucket] += 1;
}

/**
 * Pure bounded synchronous analyzer of a trusted saved-source snapshot.
 * No IO, edits, provider or live freshness certification. Future interactive
 * callers must use a terminable worker and existing checked source freshness.
 */
export function scanParagraphLengths(source: ReviewSourceSnapshot): ParagraphLengthDistribution {
  if (source.chapters.length > PARAGRAPH_LENGTH_LIMITS.chapters) {
    return { status: "refused", reason: "source-limit" };
  }
  const seen = new Set<string>();
  let units = 0;
  for (const chapter of source.chapters) {
    if (chapter.status !== "saved") continue;
    if (!chapter.chapterId || seen.has(chapter.chapterId) ||
        !Number.isSafeInteger(chapter.version) || chapter.version < 1 ||
        !Number.isSafeInteger(chapter.order) || chapter.order < 0 ||
        !/^[a-f0-9]{64}$/.test(chapter.hash)) return { status: "refused", reason: "source-identity" };
    seen.add(chapter.chapterId);
    units += chapter.body.length;
    if (units > PARAGRAPH_LENGTH_LIMITS.sourceUnits) return { status: "refused", reason: "source-limit" };
  }

  const distribution = emptyDistribution();
  const chapters: ParagraphChapter[] = [];
  const evidence: ParagraphEvidence[] = [];
  const retained = { "1-20": 0, "21-50": 0, "51-100": 0, "101+": 0 };
  let omitted = false;
  for (const chapter of source.chapters) {
    if (chapter.status === "skipped") {
      chapters.push({ source: { status: "skipped", fileName: chapter.fileName, order: chapter.order, reason: chapter.reason },
        status: "skipped", distribution: null });
      omitted = true;
      continue;
    }
    const reference: Extract<ReviewSourceReference, { status: "saved" }> = {
      status: "saved", chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
      version: chapter.version, hash: chapter.hash
    };
    if (!isWellFormedScalarText(chapter.body)) {
      chapters.push({ source: reference, status: "malformed-unicode", distribution: null });
      omitted = true;
      continue;
    }
    const local = emptyDistribution();
    const body = chapter.body;
    let paragraphStart = -1;
    let paragraphEnd = 0;
    let words = 0;

    function finish(): void {
      if (paragraphStart >= 0 && words > 0) {
        const bucket = bucketFor(words);
        count(local, words, bucket);
        count(distribution, words, bucket);
        if (retained[bucket] < PARAGRAPH_LENGTH_LIMITS.evidencePerBucket) {
          // A prefix is a literal citation, not the entire paragraph. Keep full
          // paragraph offsets independently and never split a surrogate pair.
          let end = Math.min(paragraphEnd, paragraphStart + PARAGRAPH_LENGTH_LIMITS.excerptUnits);
          if (end < paragraphEnd && body.charCodeAt(end) >= 0xdc00 && body.charCodeAt(end) <= 0xdfff) end -= 1;
          evidence.push({
            chapterId: reference.chapterId, title: reference.title, order: reference.order,
            sourceVersion: reference.version, sourceHash: reference.hash,
            paragraphStart, paragraphEnd, lexicalWords: words, bucket,
            startOffset: paragraphStart, endOffset: end, excerpt: body.slice(paragraphStart, end)
          });
          retained[bucket] += 1;
        }
      }
      paragraphStart = -1;
      paragraphEnd = 0;
      words = 0;
    }

    function line(start: number, end: number): void {
      const text = body.slice(start, end);
      if (text.trim().length === 0) {
        finish();
        return;
      }
      if (paragraphStart < 0) paragraphStart = start;
      paragraphEnd = end;
      for (const _match of text.matchAll(TOKEN)) words += 1;
    }

    let start = 0;
    const breaks = new RegExp(LINE_BREAK);
    for (let separator = breaks.exec(body); separator; separator = breaks.exec(body)) {
      const end = separator.index;
      line(start, end);
      if (separator[0] === "\u2029") finish();
      start = end + separator[0].length;
    }
    line(start, body.length);
    finish();
    chapters.push({ source: reference, status: local.paragraphs === 0 ? "empty" : "included", distribution: local });
  }
  return {
    status: distribution.paragraphs === 0 ? "insufficient-evidence" : omitted ? "partial" : "complete",
    metricId: PARAGRAPH_LENGTH_VERSION,
    scope: { kind: source.scope.kind, bookId: source.scope.bookId }, capturedAt: source.capturedAt,
    distribution, chapters, evidence, omittedEvidence: distribution.paragraphs - evidence.length
  };
}
