import type { ReviewSourceSnapshot, SavedReviewChapter, ReviewSourceChapter } from "@ai-book-studio/core/review";
import { EDITORIAL_METRICS_VERSION, type EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_DEFINITION, NAMED_WORD_FREQUENCY_LIMITS } from "@ai-book-studio/core/review/word-frequency";
import { PARAGRAPH_LENGTH_DEFINITION, PARAGRAPH_LENGTH_LIMITS } from "@ai-book-studio/core/review/paragraph-length";
import { isWellFormedScalarText } from "@ai-book-studio/core/unicode";

type RecordValue = Record<string, unknown>;
const record = (v: unknown): v is RecordValue => v !== null && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function keys(v: unknown, expected: readonly string[]): v is RecordValue {
  return record(v) && Object.keys(v).length === expected.length && expected.every(key => Object.hasOwn(v, key));
}
const summaryKeys = ["metricId", "scope", "capturedAt", "status", "chapters", "evidence", "omittedEvidence"];
const spanKeys = ["chapterId", "title", "order", "sourceVersion", "sourceHash", "startOffset", "endOffset", "excerpt"];
const buckets = ["1-20", "21-50", "51-100", "101+"] as const;
type Bucket = typeof buckets[number];
const bucket = (n: number): Bucket => n <= 20 ? "1-20" : n <= 50 ? "21-50" : n <= 100 ? "51-100" : "101+";
type Dist = { paragraphs: number; lexicalWords: number; minimum: number | null; maximum: number | null; buckets: Record<Bucket, number> };
function empty(): Dist {
  return { paragraphs: 0, lexicalWords: 0, minimum: null, maximum: null, buckets: { "1-20": 0, "21-50": 0, "51-100": 0, "101+": 0 } };
}
function distribution(v: unknown, max: number): v is Dist {
  if (!keys(v, ["paragraphs", "lexicalWords", "minimum", "maximum", "buckets"]) ||
      !count(v.paragraphs) || !count(v.lexicalWords) || v.paragraphs > v.lexicalWords || v.lexicalWords > max ||
      !keys(v.buckets, buckets)) return false;
  const b = v.buckets;
  const sizes = buckets.map(k => b[k]);
  if (!sizes.every(count) || sizes.reduce((a, n) => a + n, 0) !== v.paragraphs) return false;
  if (v.paragraphs === 0) return v.lexicalWords === 0 && v.minimum === null && v.maximum === null;
  if (!count(v.minimum) || !count(v.maximum) || v.minimum < 1 || v.maximum < v.minimum || v.maximum > v.lexicalWords ||
      v.lexicalWords < v.minimum * v.paragraphs || v.lexicalWords > v.maximum * v.paragraphs) return false;
  // Reserve actual attained extrema before computing each occupied bucket's possible sum.
  // Every remaining paragraph has an integer length in the intersection of its bucket and extrema.
  // These ranges are contiguous, so their aggregate bounds are sufficient for arithmetic feasibility.
  const minimum = v.minimum, maximum = v.maximum;
  let lower = 0, upper = 0;
  for (const [index, k] of buckets.entries()) {
    const amount = b[k];
    if (!count(amount)) return false;
    const forcedMin = k === bucket(minimum) ? 1 : 0;
    const forcedMax = maximum !== minimum && k === bucket(maximum) ? 1 : 0;
    if (amount < forcedMin + forcedMax) return false;
    const remaining = amount - forcedMin - forcedMax;
    const low = Math.max(minimum, [1, 21, 51, 101][index]!);
    const high = Math.min(maximum, [20, 50, 100, max][index]!);
    if (amount > 0 && low > high) return false;
    const forced = forcedMin * minimum + forcedMax * maximum;
    lower += forced + remaining * low;
    upper += forced + remaining * high;
  }
  return v.lexicalWords >= lower && v.lexicalWords <= upper;
}
function add(a: Dist, b: Dist): void {
  a.paragraphs += b.paragraphs;
  a.lexicalWords += b.lexicalWords;
  if (b.minimum !== null) a.minimum = Math.min(a.minimum ?? b.minimum, b.minimum);
  if (b.maximum !== null) a.maximum = Math.max(a.maximum ?? b.maximum, b.maximum);
  for (const k of buckets) a.buckets[k] += b.buckets[k];
}
function sameDist(a: Dist, b: Dist): boolean {
  return a.paragraphs === b.paragraphs && a.lexicalWords === b.lexicalWords && a.minimum === b.minimum &&
    a.maximum === b.maximum && buckets.every(k => a.buckets[k] === b.buckets[k]);
}
function sameScope(v: unknown, source: ReviewSourceSnapshot): boolean {
  return keys(v, ["kind", "bookId"]) && v.kind === source.scope.kind && v.bookId === source.scope.bookId;
}
function sameSource(v: unknown, source: ReviewSourceChapter): boolean {
  return source.status === "saved"
    ? keys(v, ["status", "chapterId", "title", "order", "version", "hash"]) && v.status === "saved" &&
      v.chapterId === source.chapterId && v.title === source.title && v.order === source.order && v.version === source.version && v.hash === source.hash
    : keys(v, ["status", "fileName", "order", "reason"]) && v.status === "skipped" &&
      v.fileName === source.fileName && v.order === source.order && v.reason === source.reason;
}
const TOKEN = /^[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*$/u;
const normalized = (s: string) => s.normalize("NFC").toLowerCase().replaceAll("’", "'");
function validToken(s: string, limit: number): boolean {
  return s.length > 0 && s.length <= limit && isWellFormedScalarText(s) && TOKEN.exec(s)?.[0] === s;
}
function sourceRefusal(source: ReviewSourceSnapshot, limits: { chapters: number; sourceUnits: number }): "source-limit" | "source-identity" | null {
  if (source.chapters.length > limits.chapters) return "source-limit";
  let units = 0;
  const seen = new Set<string>();
  for (const c of source.chapters) {
    if (c.status !== "saved") continue;
    if (!c.chapterId || seen.has(c.chapterId) || !Number.isSafeInteger(c.version) || c.version < 1 ||
        !Number.isSafeInteger(c.order) || c.order < 0 || !/^[a-f0-9]{64}$/.test(c.hash)) return "source-identity";
    seen.add(c.chapterId);
    units += c.body.length;
    if (units > limits.sourceUnits) return "source-limit";
  }
  return null;
}
function splits(body: string, at: number): boolean {
  const a = body.charCodeAt(at - 1), b = body.charCodeAt(at);
  return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff;
}
function span(v: RecordValue, c: SavedReviewChapter, limit: number): boolean {
  return v.chapterId === c.chapterId && v.title === c.title && v.order === c.order &&
    v.sourceVersion === c.version && v.sourceHash === c.hash && count(v.startOffset) && count(v.endOffset) &&
    v.endOffset > v.startOffset && v.endOffset <= c.body.length && typeof v.excerpt === "string" &&
    v.excerpt.length <= limit && v.excerpt.length === v.endOffset - v.startOffset &&
    !splits(c.body, v.startOffset) && !splits(c.body, v.endOffset) &&
    c.body.slice(v.startOffset, v.endOffset) === v.excerpt;
}
function notRequested(v: unknown): boolean {
  return keys(v, ["status"]) && v.status === "not-requested";
}
function refused(v: unknown, reason: string): boolean {
  return keys(v, ["status", "reason"]) && v.status === "refused" && v.reason === reason;
}

/**
 * Validate exact bounded transport shape, snapshot identities, aggregate arithmetic and literal
 * evidence, not semantic completeness. Never rescan the manuscript or certify live freshness.
 * A later UI must re-read source and use metric-specific off-thread verification for navigation.
 */
async function validMetric(v: unknown, source: ReviewSourceSnapshot, word: string | null, paragraph: boolean,
  admitted: "source-limit" | "source-identity" | null, signal: AbortSignal): Promise<boolean> {
  if (!paragraph && word === null) return notRequested(v);
  if (!paragraph && word !== null && !validToken(word, NAMED_WORD_FREQUENCY_LIMITS.queryUnits)) return refused(v, "invalid-word");
  if (admitted) return refused(v, admitted);
  const definition = paragraph ? PARAGRAPH_LENGTH_DEFINITION : NAMED_WORD_FREQUENCY_DEFINITION;
  const fields = paragraph ? ["distribution"] : ["normalizedWord", "tokenCount", "occurrences"];
  if (!keys(v, [...summaryKeys, ...fields]) || v.metricId !== definition.id || !sameScope(v.scope, source) ||
      v.capturedAt !== source.capturedAt || !Array.isArray(v.chapters) || v.chapters.length !== source.chapters.length ||
      !Array.isArray(v.evidence) || !count(v.omittedEvidence)) return false;
  const limit = paragraph ? PARAGRAPH_LENGTH_LIMITS.evidencePerBucket * buckets.length : NAMED_WORD_FREQUENCY_LIMITS.evidence;
  if (v.evidence.length > limit) return false;
  const target = word === null ? null : normalized(word);
  if (!paragraph && v.normalizedWord !== target) return false;
  const totalDist = empty();
  let tokenCount = 0, occurrences = 0, omittedSource = false;
  const included = new Map<string, { chapter: SavedReviewChapter; index: number; count: number; distribution: Dist | null }>();
  for (let i = 0; i < source.chapters.length; i++) {
    if (signal.aborted) return false;
    const sourceChapter = source.chapters[i];
    const entry: unknown = v.chapters[i];
    if (!sourceChapter || !keys(entry, ["source", "status", ...(paragraph ? ["distribution"] : ["tokenCount", "occurrences"])]) ||
        !sameSource(entry.source, sourceChapter)) return false;
    if (sourceChapter.status === "skipped" || entry.status === "malformed-unicode") {
      if (entry.status !== (sourceChapter.status === "skipped" ? "skipped" : "malformed-unicode") ||
          (paragraph ? entry.distribution !== null : entry.tokenCount !== null || entry.occurrences !== null)) return false;
      omittedSource = true;
    } else {
      if (entry.status !== "empty" && entry.status !== "included") return false;
      const max = sourceChapter.body.length;
      if (paragraph) {
        const d = entry.distribution;
        if (!distribution(d, max) || (entry.status === "empty") !== (d.paragraphs === 0)) return false;
        add(totalDist, d);
        if (entry.status === "included") included.set(sourceChapter.chapterId, { chapter: sourceChapter, index: i, count: d.paragraphs, distribution: d });
      } else {
        if (!count(entry.tokenCount) || !count(entry.occurrences) || entry.tokenCount > max || entry.occurrences > entry.tokenCount ||
            (entry.status === "empty") !== (entry.tokenCount === 0)) return false;
        tokenCount += entry.tokenCount;
        occurrences += entry.occurrences;
        if (entry.status === "included") included.set(sourceChapter.chapterId, { chapter: sourceChapter, index: i, count: entry.occurrences, distribution: null });
      }
    }
    if ((i + 1) % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  if (paragraph ? !distribution(v.distribution, PARAGRAPH_LENGTH_LIMITS.sourceUnits) || !sameDist(v.distribution, totalDist)
    : v.tokenCount !== tokenCount || v.occurrences !== occurrences) return false;
  const evidenceTotal = paragraph ? totalDist.paragraphs : occurrences;
  const denominator = paragraph ? totalDist.paragraphs : tokenCount;
  if (v.status !== (denominator === 0 ? "insufficient-evidence" : omittedSource ? "partial" : "complete") ||
      v.omittedEvidence !== evidenceTotal - v.evidence.length) return false;
  let previousIndex = -1, previousEnd = 0;
  const seen = new Map<string, number>();
  const retained = empty();
  const localRetained = new Map<string, Dist>();
  for (const raw of v.evidence) {
    if (signal.aborted || !keys(raw, paragraph ? [...spanKeys, "paragraphStart", "paragraphEnd", "lexicalWords", "bucket"] : spanKeys) ||
        typeof raw.chapterId !== "string" || !count(raw.startOffset) || !count(raw.endOffset)) return false;
    const item = included.get(raw.chapterId);
    if (!item || !span(raw, item.chapter, paragraph ? PARAGRAPH_LENGTH_LIMITS.excerptUnits : NAMED_WORD_FREQUENCY_LIMITS.excerptUnits) ||
        item.index < previousIndex || (item.index === previousIndex && raw.startOffset < previousEnd)) return false;
    const n = (seen.get(raw.chapterId) ?? 0) + 1;
    if (n > item.count) return false;
    seen.set(raw.chapterId, n);
    previousIndex = item.index;
    previousEnd = raw.endOffset;
    if (paragraph) {
      if (!count(raw.paragraphStart) || !count(raw.paragraphEnd) || raw.paragraphStart !== raw.startOffset ||
          raw.paragraphEnd < raw.endOffset || raw.paragraphEnd > item.chapter.body.length || splits(item.chapter.body, raw.paragraphEnd) ||
          !count(raw.lexicalWords) || raw.lexicalWords < 1 || raw.lexicalWords > raw.paragraphEnd - raw.paragraphStart ||
          raw.bucket !== bucket(raw.lexicalWords) || !item.distribution || item.distribution.minimum === null || item.distribution.maximum === null ||
          raw.lexicalWords < item.distribution.minimum || raw.lexicalWords > item.distribution.maximum) return false;
      const k = bucket(raw.lexicalWords);
      let expectedEnd = Math.min(raw.paragraphEnd, raw.paragraphStart + PARAGRAPH_LENGTH_LIMITS.excerptUnits);
      if (splits(item.chapter.body, expectedEnd)) expectedEnd--;
      if (raw.endOffset !== expectedEnd) return false;
      const local = localRetained.get(raw.chapterId) ?? empty();
      const example = empty();
      example.paragraphs = 1;
      example.lexicalWords = raw.lexicalWords;
      example.minimum = raw.lexicalWords;
      example.maximum = raw.lexicalWords;
      example.buckets[k] = 1;
      add(local, example);
      add(retained, example);
      if (local.buckets[k] > item.distribution.buckets[k] || retained.buckets[k] > PARAGRAPH_LENGTH_LIMITS.evidencePerBucket ||
          local.lexicalWords > item.distribution.lexicalWords || retained.lexicalWords > totalDist.lexicalWords) return false;
      localRetained.set(raw.chapterId, local);
      previousEnd = raw.paragraphEnd;
    } else if (typeof raw.excerpt !== "string" || !validToken(raw.excerpt, NAMED_WORD_FREQUENCY_LIMITS.excerptUnits) ||
        normalized(raw.excerpt) !== target) return false;
  }
  if (paragraph) {
    if (buckets.some(k => retained.buckets[k] !== Math.min(totalDist.buckets[k], PARAGRAPH_LENGTH_LIMITS.evidencePerBucket))) return false;
    // When all examples are retained, their claimed lengths must exactly reproduce the summary.
    // This is cross-claim consistency, not an independent semantic scan of the manuscript.
    for (const [id, local] of localRetained) {
      const expected = included.get(id)?.distribution;
      if (!expected || (local.paragraphs === expected.paragraphs && !sameDist(local, expected))) return false;
    }
    if (retained.paragraphs === totalDist.paragraphs && !sameDist(retained, totalDist)) return false;
  }
  return !signal.aborted;
}

export async function validEditorialMetrics(value: unknown, source: ReviewSourceSnapshot,
  request: EditorialMetricsRequest, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || !keys(value, ["version", "scope", "capturedAt", "namedWordFrequency", "paragraphLengths", "metricDefinitions"]) ||
      value.version !== EDITORIAL_METRICS_VERSION || !sameScope(value.scope, source) || value.capturedAt !== source.capturedAt ||
      !Array.isArray(value.metricDefinitions) || value.metricDefinitions.length !== 2) return false;
  for (const [index, expected] of [NAMED_WORD_FREQUENCY_DEFINITION, PARAGRAPH_LENGTH_DEFINITION].entries()) {
    const d: unknown = value.metricDefinitions[index];
    if (!keys(d, ["id", "label", "definition"]) || d.id !== expected.id || d.label !== expected.label || d.definition !== expected.definition) return false;
  }
  const wordAdmission = request.namedWord !== null && validToken(request.namedWord, NAMED_WORD_FREQUENCY_LIMITS.queryUnits)
    ? sourceRefusal(source, NAMED_WORD_FREQUENCY_LIMITS) : null;
  const paragraphAdmission = request.paragraphLengths ? sourceRefusal(source, PARAGRAPH_LENGTH_LIMITS) : null;
  return await validMetric(value.namedWordFrequency, source, request.namedWord, false, wordAdmission, signal) &&
    (request.paragraphLengths ? await validMetric(value.paragraphLengths, source, null, true, paragraphAdmission, signal) : notRequested(value.paragraphLengths)) &&
    !signal.aborted;
}
