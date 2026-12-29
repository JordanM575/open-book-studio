import { isWellFormedScalarText } from "../unicode";
import type { ReviewEvidenceSpan, ReviewMetricDefinition, ReviewSourceReference, ReviewSourceSnapshot } from "./index";

export const NAMED_WORD_FREQUENCY_VERSION = "named-word-frequency-v1";
export const NAMED_WORD_FREQUENCY_DEFINITION: ReviewMetricDefinition = {
  id: NAMED_WORD_FREQUENCY_VERSION,
  label: "Named lexical word frequency",
  definition:
    "Count one explicitly selected lexical token in every readable saved chapter. Tokens contain Unicode letters, numbers and combining marks, with straight or curly apostrophes only internally. Compare NFC-normalized, locale-independent lowercase tokens with curly apostrophes folded to straight. Punctuation separates tokens. Report occurrences and total lexical tokens per chapter and across the selected book; this denominator is not the Studio whitespace word count. Retain up to 64 exact occurrences of at most 160 UTF-16 code units in reading order; larger occurrences are counted but not retained. Frequency does not establish overuse, genre norms or writing quality."
};

export const NAMED_WORD_FREQUENCY_LIMITS = {
  queryUnits: 128,
  sourceUnits: 4_000_000,
  chapters: 2_048,
  evidence: 64,
  excerptUnits: 160
} as const;

type FrequencyChapter = {
  source: ReviewSourceReference;
  status: "included" | "empty" | "malformed-unicode" | "skipped";
  tokenCount: number | null;
  occurrences: number | null;
};

export type NamedWordFrequency = {
  status: "complete" | "partial" | "insufficient-evidence";
  metricId: typeof NAMED_WORD_FREQUENCY_VERSION;
  scope: ReviewSourceSnapshot["scope"];
  capturedAt: string;
  normalizedWord: string;
  tokenCount: number;
  occurrences: number;
  chapters: readonly FrequencyChapter[];
  evidence: readonly ReviewEvidenceSpan[];
  omittedEvidence: number;
} | {
  status: "refused";
  reason: "invalid-word" | "source-limit" | "source-identity";
};

const TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const normalize = (token: string): string => token.normalize("NFC").toLowerCase().replaceAll("’", "'");

/**
 * Pure synchronous leaf for a trusted saved-source snapshot; no IO, provider, edits or UI.
 * It does not certify that the snapshot is still current. A future interactive caller must
 * use a terminable worker and the report's existing exact source freshness checks.
 */
export function scanNamedWordFrequency(source: ReviewSourceSnapshot, word: string): NamedWordFrequency {
  if (word.length === 0 || word.length > NAMED_WORD_FREQUENCY_LIMITS.queryUnits ||
      !isWellFormedScalarText(word)) return { status: "refused", reason: "invalid-word" };
  const selected = [...word.matchAll(TOKEN)];
  if (selected.length !== 1 || selected[0]?.[0] !== word) return { status: "refused", reason: "invalid-word" };

  if (source.chapters.length > NAMED_WORD_FREQUENCY_LIMITS.chapters) {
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
    if (units > NAMED_WORD_FREQUENCY_LIMITS.sourceUnits) return { status: "refused", reason: "source-limit" };
  }

  const normalizedWord = normalize(word);
  const chapters: FrequencyChapter[] = [];
  const evidence: ReviewEvidenceSpan[] = [];
  let tokenCount = 0;
  let occurrences = 0;
  let omitted = false;
  for (const chapter of source.chapters) {
    if (chapter.status === "skipped") {
      chapters.push({ source: { status: "skipped", fileName: chapter.fileName, order: chapter.order, reason: chapter.reason },
        status: "skipped", tokenCount: null, occurrences: null });
      omitted = true;
      continue;
    }
    const reference: ReviewSourceReference = {
      status: "saved", chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
      version: chapter.version, hash: chapter.hash
    };
    // Reject a malformed body in its entirety before accepting any evidence or count from it.
    if (!isWellFormedScalarText(chapter.body)) {
      chapters.push({ source: reference, status: "malformed-unicode", tokenCount: null, occurrences: null });
      omitted = true;
      continue;
    }
    let chapterTokens = 0;
    let chapterOccurrences = 0;
    for (const match of chapter.body.matchAll(TOKEN)) {
      chapterTokens += 1;
      if (normalize(match[0]) !== normalizedWord) continue;
      chapterOccurrences += 1;
      const start = match.index;
      if (evidence.length < NAMED_WORD_FREQUENCY_LIMITS.evidence &&
          match[0].length <= NAMED_WORD_FREQUENCY_LIMITS.excerptUnits && start !== undefined) {
        evidence.push({
          chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
          sourceVersion: chapter.version, sourceHash: chapter.hash, startOffset: start,
          endOffset: start + match[0].length, excerpt: match[0]
        });
      }
    }
    tokenCount += chapterTokens;
    occurrences += chapterOccurrences;
    chapters.push({
      source: reference, status: chapterTokens === 0 ? "empty" : "included",
      tokenCount: chapterTokens, occurrences: chapterOccurrences
    });
  }
  return {
    status: tokenCount === 0 ? "insufficient-evidence" : omitted ? "partial" : "complete",
    metricId: NAMED_WORD_FREQUENCY_VERSION,
    scope: { kind: source.scope.kind, bookId: source.scope.bookId }, capturedAt: source.capturedAt, normalizedWord, tokenCount, occurrences,
    chapters, evidence, omittedEvidence: occurrences - evidence.length
  };
}
