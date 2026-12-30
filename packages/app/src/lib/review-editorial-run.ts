import type {
  ReviewReportResult, ReviewScope, ReviewSourceReference, ReviewSourceSnapshot, ReviewWorkResult
} from "@ai-book-studio/core/review";
import { EDITORIAL_METRICS_VERSION, type EditorialMetricsBundle, type EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_LIMITS, scanNamedWordFrequency } from "@ai-book-studio/core/review/word-frequency";
import { PARAGRAPH_LENGTH_LIMITS } from "@ai-book-studio/core/review/paragraph-length";

const referenceLimit = Math.min(NAMED_WORD_FREQUENCY_LIMITS.chapters, PARAGRAPH_LENGTH_LIMITS.chapters);

type SourceIdentity = {
  readonly scope: Readonly<ReviewScope>;
  readonly capturedAt: string;
  readonly chapters: readonly Readonly<ReviewSourceReference>[];
};

export type EditorialMetricsIntent =
  | { readonly kind: "not-requested" }
  | { readonly kind: "requested"; readonly request: Readonly<EditorialMetricsRequest> };

export type EditorialMetricsRun =
  | { readonly kind: "not-requested" }
  | {
    readonly kind: "requested";
    readonly request: Readonly<EditorialMetricsRequest>;
    /** No identity projection is retained when the source exceeds the metric chapter bound. */
    readonly source: SourceIdentity | null;
  };

type RequestedRun = Extract<EditorialMetricsRun, { kind: "requested" }>;

export type EditorialMetricsCompletion = {
  /** The exact locally captured operation, not a reconstructed request or host authority. */
  readonly run: RequestedRun;
  /** The caller owns the validated complete bundle and treats it as immutable for
   * the whole local report visit. This helper retains that same object, without
   * cloning another copy or claiming a new validation/authority boundary. */
  readonly result: ReviewWorkResult<Readonly<EditorialMetricsBundle>>;
};

export type EditorialMetricsOutcome =
  | { readonly kind: "not-requested" }
  | { readonly kind: "complete"; readonly request: Readonly<EditorialMetricsRequest>; readonly bundle: Readonly<EditorialMetricsBundle> }
  | {
    readonly kind: "unavailable";
    readonly request: Readonly<EditorialMetricsRequest>;
    readonly reason: "not-completed" | "worker-failed" | "cancelled" | "source-limit" | "source-mismatch" | "completion-mismatch";
  };

/** Run-local only; no storage format, body copy, provider, worker start or navigation authority. */
export type ReviewReportWithEditorialMetrics = ReviewReportResult & {
  readonly editorialMetrics?: EditorialMetricsOutcome;
};

export type EditorialMetricsFreshness =
  | { readonly status: "current" }
  | { readonly status: "stale"; readonly reason: "scope" | "source-references" };

function scopeMatches(a: ReviewScope, b: ReviewScope): boolean {
  return a.kind === b.kind && a.bookId === b.bookId;
}

/** Explicit reference projection: do not retain a saved body's mutable object or extra fields. */
function sourceIdentity(source: ReviewSourceSnapshot): SourceIdentity {
  const chapters: Readonly<ReviewSourceReference>[] = source.chapters.map(chapter => chapter.status === "saved"
    ? Object.freeze({ status: "saved" as const, chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
      version: chapter.version, hash: chapter.hash })
    : Object.freeze({ status: "skipped" as const, fileName: chapter.fileName, order: chapter.order, reason: chapter.reason }));
  return Object.freeze({
    scope: Object.freeze({ kind: source.scope.kind, bookId: source.scope.bookId }),
    capturedAt: source.capturedAt, chapters: Object.freeze(chapters)
  });
}

/** Compare every reference in reading order, including repeated skipped name/order pairs.
 * A keyed Map would silently collapse duplicate skipped sources and lose multiplicity. */
function orderedReferencesMatch(a: readonly Readonly<ReviewSourceReference>[], b: readonly Readonly<ReviewSourceReference>[]): boolean {
  return a.length === b.length && a.every((prior, index) => {
    const current = b[index];
    if (!current || prior.status !== current.status) return false;
    if (prior.status === "saved" && current.status === "saved") {
      return prior.chapterId === current.chapterId && prior.title === current.title && prior.order === current.order &&
        prior.version === current.version && prior.hash === current.hash;
    }
    return prior.status === "skipped" && current.status === "skipped" && prior.fileName === current.fileName &&
      prior.order === current.order && prior.reason === current.reason;
  });
}

/** Freeze the author's exact explicit options before any async save/read gate.
 * No trimming or normalization. The actual worker adapter owns query bounds and validation. */
export function captureEditorialMetricsRequest(request: EditorialMetricsRequest | null): EditorialMetricsIntent {
  if (request === null || (request.namedWord === null && request.paragraphLengths === false)) {
    return Object.freeze({ kind: "not-requested" as const });
  }
  return Object.freeze({
    kind: "requested" as const,
    request: Object.freeze({ namedWord: request.namedWord, paragraphLengths: request.paragraphLengths })
  });
}

/** Bind the explicit intent to references in the actual saved snapshot, after the save gate.
 * An oversized input retains no reference projection; no run or worker is started here. */
export function beginEditorialMetricsRun(intent: EditorialMetricsIntent, source: ReviewSourceSnapshot): EditorialMetricsRun {
  if (intent.kind === "not-requested") return Object.freeze({ kind: "not-requested" as const });
  return Object.freeze({
    kind: "requested" as const, request: intent.request,
    source: source.chapters.length <= referenceLimit ? sourceIdentity(source) : null
  });
}

function reportMatches(identity: SourceIdentity, report: ReviewReportResult): boolean {
  return scopeMatches(identity.scope, report.scope) && identity.capturedAt === report.source.capturedAt &&
    orderedReferencesMatch(identity.chapters, report.source.chapters);
}

/** Ask the existing leaf to normalize only the bounded selected token, with no manuscript
 * rows. This cannot scan any saved body or prove worker arithmetic/completeness. Invalid
 * words must retain the leaf's specific refusal rather than match a different query. */
function namedRequestMatches(run: RequestedRun, identity: SourceIdentity, result: EditorialMetricsBundle["namedWordFrequency"]): boolean {
  const word = run.request.namedWord;
  if (word === null) return result.status === "not-requested";
  if (result.status === "not-requested") return false;
  const expected = scanNamedWordFrequency({ scope: identity.scope, capturedAt: identity.capturedAt, chapters: [] }, word);
  if (expected.status === "refused") {
    return expected.reason === "invalid-word" && result.status === "refused" && result.reason === "invalid-word";
  }
  if (result.status === "refused") return result.reason !== "invalid-word";
  return result.normalizedWord === expected.normalizedWord;
}

function bundleMatches(run: RequestedRun, identity: SourceIdentity, bundle: Readonly<EditorialMetricsBundle>): boolean {
  if (bundle.version !== EDITORIAL_METRICS_VERSION || !scopeMatches(identity.scope, bundle.scope) ||
      identity.capturedAt !== bundle.capturedAt ||
      !namedRequestMatches(run, identity, bundle.namedWordFrequency) ||
      (!run.request.paragraphLengths) !== (bundle.paragraphLengths.status === "not-requested")) return false;
  const named = bundle.namedWordFrequency;
  if (named.status !== "not-requested" && named.status !== "refused" &&
      (!scopeMatches(identity.scope, named.scope) || identity.capturedAt !== named.capturedAt ||
        named.chapters.length !== identity.chapters.length ||
        !orderedReferencesMatch(identity.chapters, named.chapters.map(row => row.source)))) return false;
  const paragraphs = bundle.paragraphLengths;
  if (paragraphs.status !== "not-requested" && paragraphs.status !== "refused" &&
      (!scopeMatches(identity.scope, paragraphs.scope) || identity.capturedAt !== paragraphs.capturedAt ||
        paragraphs.chapters.length !== identity.chapters.length ||
        !orderedReferencesMatch(identity.chapters, paragraphs.chapters.map(row => row.source)))) return false;
  return true;
}

/** Bind an already validated worker result to the same run-local ordinary report.
 * Completion identity is for the future caller's cancellation/race bookkeeping, not a
 * proof of worker arithmetic, semantic coverage, live freshness, or permission to act.
 * A cancelled overall run must still be discarded by its controller. The outcome
 * wrapper is frozen. A complete bundle remains the caller's owned, validated,
 * immutable value; this helper does not clone or freeze its nested objects. It never
 * turns a refusal/failure/omission into zero, and never retains a worker failure message. */
export function finishEditorialMetricsRun(
  run: EditorialMetricsRun, report: ReviewReportResult, completion: EditorialMetricsCompletion | null
): EditorialMetricsOutcome {
  if (run.kind === "not-requested") return Object.freeze({ kind: "not-requested" as const });
  const unavailable = (reason: Extract<EditorialMetricsOutcome, { kind: "unavailable" }>["reason"]): EditorialMetricsOutcome =>
    Object.freeze({ kind: "unavailable" as const, request: run.request, reason });
  const identity = run.source;
  if (!identity) return unavailable("source-limit");
  if (!reportMatches(identity, report)) return unavailable("source-mismatch");
  if (!completion) return unavailable("not-completed");
  if (completion.run !== run) return unavailable("completion-mismatch");
  const result = completion.result;
  if (result.status !== "complete") {
    if (!scopeMatches(identity.scope, result.scope) || result.requestedAt !== identity.capturedAt) return unavailable("completion-mismatch");
    return unavailable(result.status === "cancelled" ? "cancelled" : "worker-failed");
  }
  if (!bundleMatches(run, identity, result.value)) return unavailable("completion-mismatch");
  return Object.freeze({ kind: "complete" as const, request: run.request, bundle: result.value });
}

/** Display-only state transitions for the same retained report visit. The caller
 * must own the current report, bridge, visit and exact saved readback. */
export type EditorialMetricsSourceState = {
  readonly outcome: EditorialMetricsOutcome;
  readonly freshness: EditorialMetricsFreshness | { readonly status: "checking" } |
    { readonly status: "unavailable"; readonly reason: "read" | "evidence" };
};

export type EditorialMetricsSourceCheck =
  | { readonly kind: "checking" }
  | { readonly kind: "unavailable"; readonly reason: "read" | "evidence" }
  | { readonly kind: "checked"; readonly source: ReviewSourceSnapshot; readonly expectedOutcome: EditorialMetricsOutcome | undefined };

/** Exact object identity, including absence, captured before an asynchronous read. */
export function retainsEditorialMetricsOutcome(
  retained: EditorialMetricsSourceState | undefined, expected: EditorialMetricsOutcome | undefined
): boolean {
  return retained?.outcome === expected;
}

/** Retain the exact outcome; only an explicit same-owner saved-source read may
 * upgrade source freshness. Never infer it from ordinary finding navigation,
 * create a missing outcome, restart a worker, or grant evidence authority. */
export function transitionEditorialMetricsSource(
  report: ReviewReportResult, retained: EditorialMetricsSourceState | undefined, check: EditorialMetricsSourceCheck
): EditorialMetricsSourceState | undefined {
  if (retained === undefined) return undefined;
  if (check.kind === "checked" && !retainsEditorialMetricsOutcome(retained, check.expectedOutcome)) return retained;
  const freshness: EditorialMetricsSourceState["freshness"] = check.kind === "checked"
    ? checkEditorialMetricsFreshness(report, check.source)
    : check.kind === "checking" ? { status: "checking" }
      : { status: "unavailable", reason: check.reason };
  return Object.freeze({ outcome: retained.outcome, freshness: Object.freeze(freshness) });
}

/** Compare a metric-bearing report's original source references with a newly checked saved
 * snapshot. A new capture timestamp is allowed, but scope, row order and multiplicity must
 * match exactly. This is separate from the ordinary report badge, and does not prove worker
 * calculations or confer evidence navigation authority. The caller must also retain the
 * exact current physical book/library/report generation around the async source read. */
export function checkEditorialMetricsFreshness(report: ReviewReportResult, current: ReviewSourceSnapshot): EditorialMetricsFreshness {
  if (!scopeMatches(report.scope, current.scope)) return { status: "stale", reason: "scope" };
  return report.source.chapters.length <= referenceLimit && current.chapters.length <= referenceLimit &&
    orderedReferencesMatch(report.source.chapters, current.chapters)
    ? { status: "current" } : { status: "stale", reason: "source-references" };
}
