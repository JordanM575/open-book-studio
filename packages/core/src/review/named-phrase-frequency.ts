import { isWellFormedScalarText } from "../unicode";
import type { ReviewEvidenceSpan, ReviewMetricDefinition, ReviewSourceReference, ReviewSourceSnapshot } from "./index";

export const NAMED_PHRASE_FREQUENCY_VERSION = "named-phrase-frequency-v1";
export const NAMED_PHRASE_FREQUENCY_DEFINITION: ReviewMetricDefinition = {
  id: NAMED_PHRASE_FREQUENCY_VERSION,
  label: "Named 2–5-token lexical window frequency",
  definition:
    "Count one explicitly selected sequence of two to five lexical tokens, entered with one ASCII space between tokens. Tokens contain Unicode letters, numbers and combining marks, with straight or curly apostrophes only internally. Compare NFC-normalized, locale-independent lowercase tokens with curly apostrophes folded to straight. Punctuation and whitespace separate tokens; overlapping windows can cross punctuation, sentence and line boundaries within a saved chapter, never chapter boundaries. Counts include zero or one occurrence, not only repeated phrases. Report total lexical tokens and the number of eligible windows (per chapter, max(0, token count minus sequence length plus one)); these are not the Studio whitespace-word denominator. Retain at most 64 full literal occurrence spans of up to 160 UTF-16 units in reading order, including intervening punctuation and whitespace; count but omit longer spans. This is a raw saved-source lexical heuristic, not linguistic segmentation, overuse, writing quality or genre norms."
};

export const NAMED_PHRASE_FREQUENCY_LIMITS = {
  queryUnits: 128, sourceUnits: 4_000_000, chapters: 2_048, evidence: 64, excerptUnits: 160
} as const;

type PhraseChapter = {
  source: ReviewSourceReference;
  status: "included" | "empty" | "too-short" | "malformed-unicode" | "skipped";
  tokenCount: number | null;
  eligibleWindows: number | null;
  occurrences: number | null;
};
export type NamedPhraseFrequency = {
  status: "complete" | "partial" | "insufficient-evidence";
  metricId: typeof NAMED_PHRASE_FREQUENCY_VERSION;
  scope: ReviewSourceSnapshot["scope"];
  capturedAt: string;
  normalizedPhrase: string;
  phraseTokens: number;
  tokenCount: number;
  eligibleWindows: number;
  occurrences: number;
  chapters: readonly PhraseChapter[];
  evidence: readonly ReviewEvidenceSpan[];
  omittedEvidence: number;
} | {
  status: "refused";
  reason: "invalid-phrase" | "source-limit" | "source-identity";
};

const TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const normalize = (token: string): string => token.normalize("NFC").toLowerCase().replaceAll("’", "'");

/**
 * Bounded pure synchronous leaf for a trusted saved-source snapshot. Only the
 * requested window is counted, with no dictionary of all phrases. No IO,
 * edits, locale detection, provider or live freshness certification. Future
 * interactive callers require a terminable worker and checked source freshness.
 */
export function scanNamedPhraseFrequency(source: ReviewSourceSnapshot, phrase: string): NamedPhraseFrequency {
  if (phrase.length === 0 || phrase.length > NAMED_PHRASE_FREQUENCY_LIMITS.queryUnits ||
      !isWellFormedScalarText(phrase)) return { status: "refused", reason: "invalid-phrase" };
  const selected = [...phrase.matchAll(TOKEN)].map(match => match[0]);
  if (selected.length < 2 || selected.length > 5 || selected.join(" ") !== phrase)
    return { status: "refused", reason: "invalid-phrase" };

  if (source.chapters.length > NAMED_PHRASE_FREQUENCY_LIMITS.chapters)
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
    if (sourceUnits > NAMED_PHRASE_FREQUENCY_LIMITS.sourceUnits) return { status: "refused", reason: "source-limit" };
  }

  const keys = selected.map(normalize);
  const phraseTokens = keys.length;
  const chapters: PhraseChapter[] = [];
  const evidence: ReviewEvidenceSpan[] = [];
  let tokenCount = 0, eligibleWindows = 0, occurrences = 0, omitted = false;
  for (const chapter of source.chapters) {
    if (chapter.status === "skipped") {
      chapters.push({ source: { status: "skipped", fileName: chapter.fileName, order: chapter.order, reason: chapter.reason },
        status: "skipped", tokenCount: null, eligibleWindows: null, occurrences: null });
      omitted = true;
      continue;
    }
    const reference: Extract<ReviewSourceReference, { status: "saved" }> = {
      status: "saved", chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
      version: chapter.version, hash: chapter.hash
    };
    if (!isWellFormedScalarText(chapter.body)) {
      chapters.push({ source: reference, status: "malformed-unicode", tokenCount: null, eligibleWindows: null, occurrences: null });
      omitted = true;
      continue;
    }
    const window: Array<{ key: string; start: number }> = [];
    let chapterTokens = 0, chapterWindows = 0, chapterOccurrences = 0;
    for (const match of chapter.body.matchAll(TOKEN)) {
      chapterTokens += 1;
      window.push({ key: normalize(match[0]), start: match.index });
      if (window.length < phraseTokens) continue;
      chapterWindows += 1;
      if (window.every((item, i) => item.key === keys[i])) {
        chapterOccurrences += 1;
        const first = window[0];
        const end = match.index + match[0].length;
        if (first && evidence.length < NAMED_PHRASE_FREQUENCY_LIMITS.evidence &&
            end - first.start <= NAMED_PHRASE_FREQUENCY_LIMITS.excerptUnits) {
          evidence.push({
            chapterId: reference.chapterId, title: reference.title, order: reference.order,
            sourceVersion: reference.version, sourceHash: reference.hash, startOffset: first.start,
            endOffset: end, excerpt: chapter.body.slice(first.start, end)
          });
        }
      }
      window.shift();
    }
    tokenCount += chapterTokens;
    eligibleWindows += chapterWindows;
    occurrences += chapterOccurrences;
    chapters.push({ source: reference, status: chapterTokens === 0 ? "empty" : chapterWindows === 0 ? "too-short" : "included",
      tokenCount: chapterTokens, eligibleWindows: chapterWindows, occurrences: chapterOccurrences });
  }
  return {
    status: eligibleWindows === 0 ? "insufficient-evidence" : omitted ? "partial" : "complete",
    metricId: NAMED_PHRASE_FREQUENCY_VERSION,
    scope: { kind: source.scope.kind, bookId: source.scope.bookId }, capturedAt: source.capturedAt,
    normalizedPhrase: keys.join(" "), phraseTokens, tokenCount, eligibleWindows, occurrences,
    chapters, evidence, omittedEvidence: occurrences - evidence.length
  };
}
