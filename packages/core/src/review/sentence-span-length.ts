import { isWellFormedScalarText } from "../unicode";
import type { ReviewEvidenceSpan, ReviewMetricDefinition, ReviewSourceReference, ReviewSourceSnapshot } from "./index";

export const SENTENCE_SPAN_LENGTH_VERSION = "sentence-span-length-v1";
export const SENTENCE_SPAN_LENGTH_DEFINITION: ReviewMetricDefinition = {
  id: SENTENCE_SPAN_LENGTH_VERSION,
  label: "Lexical units per punctuation-delimited segment",
  definition:
    "A raw saved-source heuristic, not linguistic sentence segmentation or pacing. Within one saved chapter, a run of . ! ? … 。 ！ ？ ؟ ends a segment; a blank line (empty after JavaScript trim), U+2029 PARAGRAPH SEPARATOR or chapter end also closes it. CRLF, LF, CR and U+2028 LINE SEPARATOR otherwise carry a segment across lines; other Unicode line-break characters are not special boundaries. Count Unicode letter, number and combining-mark tokens with internal straight or curly apostrophes. Omit tokenless segments. A reported span starts at its first nonblank piece (including leading whitespace on that piece) and ends at its last piece or terminal mark run, excluding paragraph boundaries. Decimal points, abbreviations, initials, stylized dialogue, raw Markdown and unspaced languages are not interpreted. Report descriptive 1–10, 11–20, 21–40 and 41+ lexical-unit buckets, not scores, normative lengths or language/genre benchmarks. Retain at most eight literal examples per bucket in source order, each excerpt capped at 160 UTF-16 units without splitting a scalar."
};

export const SENTENCE_SPAN_LENGTH_LIMITS = {
  sourceUnits: 4_000_000, chapters: 2_048, evidencePerBucket: 8, excerptUnits: 160
} as const;

type Bucket = "1-10" | "11-20" | "21-40" | "41+";
type Distribution = {
  segments: number;
  lexicalUnits: number;
  minimum: number | null;
  maximum: number | null;
  buckets: Record<Bucket, number>;
};
type SegmentChapter = {
  source: ReviewSourceReference;
  status: "included" | "empty" | "malformed-unicode" | "skipped";
  distribution: Distribution | null;
};
type SegmentEvidence = ReviewEvidenceSpan & {
  segmentStart: number;
  segmentEnd: number;
  lexicalUnits: number;
  bucket: Bucket;
};
export type SentenceSpanLengthDistribution = {
  status: "complete" | "partial" | "insufficient-evidence";
  metricId: typeof SENTENCE_SPAN_LENGTH_VERSION;
  scope: ReviewSourceSnapshot["scope"];
  capturedAt: string;
  distribution: Distribution;
  chapters: readonly SegmentChapter[];
  evidence: readonly SegmentEvidence[];
  omittedEvidence: number;
} | {
  status: "refused";
  reason: "source-limit" | "source-identity";
};

const TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/gu;
const TERMINATORS = /[.!?…。！？؟]+/gu;

function emptyDistribution(): Distribution {
  return { segments: 0, lexicalUnits: 0, minimum: null, maximum: null,
    buckets: { "1-10": 0, "11-20": 0, "21-40": 0, "41+": 0 } };
}
function bucketFor(units: number): Bucket {
  return units <= 10 ? "1-10" : units <= 20 ? "11-20" : units <= 40 ? "21-40" : "41+";
}
function count(distribution: Distribution, units: number, bucket: Bucket): void {
  distribution.segments += 1;
  distribution.lexicalUnits += units;
  distribution.minimum = Math.min(distribution.minimum ?? units, units);
  distribution.maximum = Math.max(distribution.maximum ?? units, units);
  distribution.buckets[bucket] += 1;
}

/**
 * Pure bounded analysis of a trusted saved-source snapshot. No IO, edits,
 * locale detection, provider or freshness authority. Future interactive
 * callers require an owned terminable worker and checked source freshness.
 */
export function scanSentenceSpanLengths(source: ReviewSourceSnapshot): SentenceSpanLengthDistribution {
  if (source.chapters.length > SENTENCE_SPAN_LENGTH_LIMITS.chapters)
    return { status: "refused", reason: "source-limit" };
  const seen = new Set<string>();
  let sourceUnits = 0;
  for (const chapter of source.chapters) {
    if (chapter.status !== "saved") continue;
    if (!chapter.chapterId || seen.has(chapter.chapterId) ||
        !Number.isSafeInteger(chapter.version) || chapter.version < 1 ||
        !Number.isSafeInteger(chapter.order) || chapter.order < 0 ||
        !/^[a-f0-9]{64}$/.test(chapter.hash)) return { status: "refused", reason: "source-identity" };
    seen.add(chapter.chapterId);
    sourceUnits += chapter.body.length;
    if (sourceUnits > SENTENCE_SPAN_LENGTH_LIMITS.sourceUnits) return { status: "refused", reason: "source-limit" };
  }

  const distribution = emptyDistribution();
  const chapters: SegmentChapter[] = [];
  const evidence: SegmentEvidence[] = [];
  const retained: Record<Bucket, number> = { "1-10": 0, "11-20": 0, "21-40": 0, "41+": 0 };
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
    let segmentStart = -1, segmentEnd = 0, units = 0;

    function finish(): void {
      if (segmentStart >= 0 && units > 0) {
        const bucket = bucketFor(units);
        count(local, units, bucket);
        count(distribution, units, bucket);
        if (retained[bucket] < SENTENCE_SPAN_LENGTH_LIMITS.evidencePerBucket) {
          let end = Math.min(segmentEnd, segmentStart + SENTENCE_SPAN_LENGTH_LIMITS.excerptUnits);
          if (end < segmentEnd && body.charCodeAt(end) >= 0xdc00 && body.charCodeAt(end) <= 0xdfff) end -= 1;
          evidence.push({
            chapterId: reference.chapterId, title: reference.title, order: reference.order,
            sourceVersion: reference.version, sourceHash: reference.hash,
            segmentStart, segmentEnd, lexicalUnits: units, bucket,
            startOffset: segmentStart, endOffset: end, excerpt: body.slice(segmentStart, end)
          });
          retained[bucket] += 1;
        }
      }
      segmentStart = -1;
      segmentEnd = 0;
      units = 0;
    }

    function piece(start: number, end: number): void {
      const value = body.slice(start, end);
      if (segmentStart < 0 && value.trim().length === 0) return;
      if (segmentStart < 0) segmentStart = start;
      segmentEnd = end;
      for (const _match of value.matchAll(TOKEN)) units += 1;
    }

    function line(start: number, end: number): void {
      const value = body.slice(start, end);
      if (value.trim().length === 0) {
        finish();
        return;
      }
      let pieceStart = start;
      for (const mark of value.matchAll(TERMINATORS)) {
        const markEnd = start + mark.index + mark[0].length;
        piece(pieceStart, markEnd);
        finish();
        pieceStart = markEnd;
      }
      if (pieceStart < end) piece(pieceStart, end);
    }

    let start = 0;
    for (const separator of body.matchAll(LINE_BREAK)) {
      line(start, separator.index);
      if (separator[0] === "\u2029") finish();
      start = separator.index + separator[0].length;
    }
    line(start, body.length);
    finish();
    chapters.push({ source: reference, status: local.segments === 0 ? "empty" : "included", distribution: local });
  }
  return {
    status: distribution.segments === 0 ? "insufficient-evidence" : omitted ? "partial" : "complete",
    metricId: SENTENCE_SPAN_LENGTH_VERSION,
    scope: { kind: source.scope.kind, bookId: source.scope.bookId }, capturedAt: source.capturedAt,
    distribution, chapters, evidence, omittedEvidence: distribution.segments - evidence.length
  };
}
