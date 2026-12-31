import { isWellFormedScalarText } from "../unicode";
import type { ReviewEvidenceSpan, ReviewMetricDefinition, ReviewSourceReference, ReviewSourceSnapshot } from "./index";

export const ADJACENT_EQUAL_TOKEN_VERSION = "adjacent-equal-token-candidates-v1";
export const ADJACENT_EQUAL_TOKEN_DEFINITION: ReviewMetricDefinition = {
  id: ADJACENT_EQUAL_TOKEN_VERSION,
  label: "Adjacent equal-token candidates",
  definition:
    "Count adjacent Unicode lexical tokens whose normalized keys are equal and whose entire intervening gap is one or more tabs or Unicode Space_Separator (Zs) characters. Tokens contain letters, numbers and combining marks, with straight or curly apostrophes only internally. Compare NFC-normalized, locale-independent lowercase tokens with curly apostrophes folded to straight. Punctuation, other whitespace and chapter boundaries do not form eligible pairs; overlapping pairs count. Report lexical tokens, eligible pairs and equal-token candidates separately, not the Studio whitespace-word denominator. Retain at most 64 full literal occurrence spans of up to 160 UTF-16 units in supplied reading order; count but omit longer spans. This raw saved-source heuristic identifies candidates for an author's review, not errors, grammar, overuse, writing quality or language/genre norms."
};

export const ADJACENT_EQUAL_TOKEN_LIMITS = {
  sourceUnits: 4_000_000, chapters: 2_048, evidence: 64, excerptUnits: 160,
  identityUnits: 200, titleUnits: 512, skippedFileUnits: 512, reasonUnits: 128, capturedAtUnits: 64
} as const;

type CandidateChapter = {
  source: ReviewSourceReference;
  status: "included" | "empty" | "no-eligible-pairs" | "malformed-unicode" | "skipped";
  tokenCount: number | null;
  eligiblePairs: number | null;
  candidates: number | null;
};
export type AdjacentEqualTokenCandidates = {
  status: "complete" | "partial" | "insufficient-evidence";
  metricId: typeof ADJACENT_EQUAL_TOKEN_VERSION;
  scope: ReviewSourceSnapshot["scope"];
  capturedAt: string;
  tokenCount: number;
  eligiblePairs: number;
  candidates: number;
  chapters: readonly CandidateChapter[];
  evidence: readonly ReviewEvidenceSpan[];
  omittedEvidence: number;
} | {
  status: "refused";
  reason: "source-limit" | "source-identity";
};

const TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const SPACE_SEPARATOR = /\p{Zs}/u;
const normalize = (token: string): string => token.normalize("NFC").toLowerCase().replaceAll("’", "'");

/** Test the actual inter-token gap without copying an arbitrarily long whitespace run. */
function eligibleGap(body: string, start: number, end: number): boolean {
  if (start >= end) return false;
  for (let offset = start; offset < end;) {
    const unit = body.charCodeAt(offset);
    if (unit === 0x09 || unit === 0x20) { offset += 1; continue; }
    const scalar = body.codePointAt(offset);
    if (scalar === undefined) return false;
    const value = String.fromCodePoint(scalar);
    if (offset + value.length > end || !SPACE_SEPARATOR.test(value)) return false;
    offset += value.length;
  }
  return true;
}

/**
 * Bounded pure synchronous leaf for a trusted saved-source snapshot. No IO,
 * edits, provider or freshness authority. No dictionary or semantic diagnosis;
 * interactive callers require an owned terminable worker and checked source.
 */
export function scanAdjacentEqualTokenCandidates(source: ReviewSourceSnapshot): AdjacentEqualTokenCandidates {
  const limits = ADJACENT_EQUAL_TOKEN_LIMITS;
  if (source.scope.kind !== "book" || typeof source.scope.bookId !== "string" || !source.scope.bookId ||
      typeof source.capturedAt !== "string" || !source.capturedAt) return { status: "refused", reason: "source-identity" };
  if (source.chapters.length > limits.chapters || source.scope.bookId.length > limits.identityUnits ||
      source.capturedAt.length > limits.capturedAtUnits) return { status: "refused", reason: "source-limit" };
  if (!isWellFormedScalarText(source.scope.bookId) || !isWellFormedScalarText(source.capturedAt))
    return { status: "refused", reason: "source-identity" };
  const seen = new Set<string>();
  const seenSkipped = new Set<string>();
  let sourceUnits = 0;
  for (const chapter of source.chapters) {
    if (chapter.status === "skipped") {
      if (typeof chapter.fileName !== "string" || !chapter.fileName || seenSkipped.has(chapter.fileName) ||
          typeof chapter.reason !== "string" || !chapter.reason ||
          !(chapter.order === null || (Number.isSafeInteger(chapter.order) && chapter.order >= 0)))
        return { status: "refused", reason: "source-identity" };
      if (chapter.fileName.length > limits.skippedFileUnits || chapter.reason.length > limits.reasonUnits)
        return { status: "refused", reason: "source-limit" };
      if (!isWellFormedScalarText(chapter.fileName) || !isWellFormedScalarText(chapter.reason))
        return { status: "refused", reason: "source-identity" };
      seenSkipped.add(chapter.fileName);
      continue;
    }
    if (!chapter.chapterId || typeof chapter.chapterId !== "string" || seen.has(chapter.chapterId) ||
        typeof chapter.title !== "string" || typeof chapter.body !== "string" ||
        !Number.isSafeInteger(chapter.version) || chapter.version < 1 ||
        !Number.isSafeInteger(chapter.order) || chapter.order < 0 ||
        typeof chapter.hash !== "string" || !/^[a-f0-9]{64}$/.test(chapter.hash)) return { status: "refused", reason: "source-identity" };
    if (chapter.chapterId.length > limits.identityUnits || chapter.title.length > limits.titleUnits)
      return { status: "refused", reason: "source-limit" };
    if (!isWellFormedScalarText(chapter.chapterId) || !isWellFormedScalarText(chapter.title))
      return { status: "refused", reason: "source-identity" };
    seen.add(chapter.chapterId);
    sourceUnits += chapter.body.length;
    if (sourceUnits > ADJACENT_EQUAL_TOKEN_LIMITS.sourceUnits) return { status: "refused", reason: "source-limit" };
  }

  const chapters: CandidateChapter[] = [];
  const evidence: ReviewEvidenceSpan[] = [];
  let tokenCount = 0, eligiblePairs = 0, candidates = 0, omitted = false;
  for (const chapter of source.chapters) {
    if (chapter.status === "skipped") {
      chapters.push({ source: { status: "skipped", fileName: chapter.fileName, order: chapter.order, reason: chapter.reason },
        status: "skipped", tokenCount: null, eligiblePairs: null, candidates: null });
      omitted = true;
      continue;
    }
    const reference: Extract<ReviewSourceReference, { status: "saved" }> = {
      status: "saved", chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
      version: chapter.version, hash: chapter.hash
    };
    if (!isWellFormedScalarText(chapter.body)) {
      chapters.push({ source: reference, status: "malformed-unicode", tokenCount: null, eligiblePairs: null, candidates: null });
      omitted = true;
      continue;
    }
    let previous: { key: string; start: number; end: number } | null = null;
    let chapterTokens = 0, chapterPairs = 0, chapterCandidates = 0;
    for (const match of chapter.body.matchAll(TOKEN)) {
      const current = { key: normalize(match[0]), start: match.index, end: match.index + match[0].length };
      chapterTokens += 1;
      if (previous && eligibleGap(chapter.body, previous.end, current.start)) {
        chapterPairs += 1;
        if (previous.key === current.key) {
          chapterCandidates += 1;
          if (evidence.length < ADJACENT_EQUAL_TOKEN_LIMITS.evidence &&
              current.end - previous.start <= ADJACENT_EQUAL_TOKEN_LIMITS.excerptUnits) {
            evidence.push({
              chapterId: reference.chapterId, title: reference.title, order: reference.order,
              sourceVersion: reference.version, sourceHash: reference.hash, startOffset: previous.start,
              endOffset: current.end, excerpt: chapter.body.slice(previous.start, current.end)
            });
          }
        }
      }
      previous = current;
    }
    tokenCount += chapterTokens;
    eligiblePairs += chapterPairs;
    candidates += chapterCandidates;
    chapters.push({ source: reference, status: chapterTokens === 0 ? "empty" : chapterPairs === 0 ? "no-eligible-pairs" : "included",
      tokenCount: chapterTokens, eligiblePairs: chapterPairs, candidates: chapterCandidates });
  }
  return {
    status: eligiblePairs === 0 ? "insufficient-evidence" : omitted ? "partial" : "complete",
    metricId: ADJACENT_EQUAL_TOKEN_VERSION,
    scope: { kind: source.scope.kind, bookId: source.scope.bookId }, capturedAt: source.capturedAt,
    tokenCount, eligiblePairs, candidates, chapters, evidence, omittedEvidence: candidates - evidence.length
  };
}
