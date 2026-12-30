import type {
  ReviewReportResult, ReviewScope, ReviewSourceReference, ReviewSourceSnapshot, ReviewWorkResult
} from "@ai-book-studio/core/review";
import { EDITORIAL_METRICS_VERSION, type EditorialMetricsBundle, type EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_LIMITS, scanNamedWordFrequency } from "@ai-book-studio/core/review/word-frequency";
import { PARAGRAPH_LENGTH_LIMITS } from "@ai-book-studio/core/review/paragraph-length";
import type { SaveStatus } from "../components/ManuscriptEditor";
import { runAfterReviewSave, type ReviewSaveDecision, type ReviewSaveGateResult } from "./review-save-gate";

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


/** Unactivated preparation seam. Its owner is one opaque committed report visit,
 * supplied by the future Workspace caller; equality is identity, not a reconstructed
 * report or an authorization to invoke an external service. */
export type EditorialPreparationOwner = Readonly<{
  visit: object;
  bridge: object;
  report: ReviewReportResult;
  generation: number;
  bookId: string;
  libraryRoot: string;
}>;

export type EditorialPreparationTicket = Readonly<{
  owner: EditorialPreparationOwner;
  intent: Extract<EditorialMetricsIntent, { kind: "requested" }>;
}>;

type EditorialPreparationActive = {
  ticket: EditorialPreparationTicket;
  controller: AbortController;
  phase: "pending" | "running";
};

type EditorialPreparedValue =
  | { status: "retired" }
  | { status: "ordinary-mismatch" }
  | { status: "ordinary-incomplete"; outcome: Exclude<ReviewWorkResult<ReviewReportResult>, { status: "complete" }> }
  | { status: "report"; report: ReviewReportResult; editorialMetrics: EditorialMetricsOutcome };

export type EditorialPreparationResult = EditorialPreparedValue |
  Exclude<ReviewSaveGateResult<EditorialPreparedValue>, { status: "ready" }>;

/** Callbacks must be local, cancellable work on a newly owned saved snapshot.
 * No UI callback is attached here. Save is the only permitted mutation and is
 * still the existing checked save gate's explicit author decision. */
export type EditorialPreparationPorts = {
  flush: () => Promise<SaveStatus>;
  readSaved: () => Promise<ReviewSourceSnapshot>;
  ordinary: (source: ReviewSourceSnapshot, signal: AbortSignal) => Promise<ReviewWorkResult<ReviewReportResult>>;
  optional: (source: ReviewSourceSnapshot, request: Readonly<EditorialMetricsRequest>,
    signal: AbortSignal) => Promise<ReviewWorkResult<Readonly<EditorialMetricsBundle>>>;
};

/** One explicit owner ticket; callers must rotate their opaque committed owner
 * on replacement, close, identity or bridge loss, and call retire on invalidation.
 * This seam does not establish production Workspace authorization or freshness. */
export class EditorialPreparationGate {
  private active: EditorialPreparationActive | null = null;
  constructor(private readonly readOwner: () => EditorialPreparationOwner | null) {}

  private ownerCurrent(owner: EditorialPreparationOwner): boolean {
    try { return this.readOwner() === owner; } catch { return false; }
  }

  private current(active: EditorialPreparationActive): boolean {
    return this.active === active && !active.controller.signal.aborted && this.ownerCurrent(active.ticket.owner) &&
      this.active === active && !active.controller.signal.aborted;
  }

  begin(owner: EditorialPreparationOwner, request: EditorialMetricsRequest): EditorialPreparationTicket | null {
    const previous = this.active;
    if (!Object.isFrozen(owner) || !this.ownerCurrent(owner) || owner.report.scope.bookId !== owner.bookId ||
        this.active !== previous) return null;
    const intent = captureEditorialMetricsRequest(request);
    if (intent.kind !== "requested" || this.active !== previous) return null;
    this.retire();
    if (this.active !== null) return null;
    // The injected owner read may synchronously enter a new same-owner request.
    // Never overwrite or abort that newer ticket, even if its owner equals ours.
    const stillCurrent = this.ownerCurrent(owner);
    if (!stillCurrent || this.active !== null) return null;
    const ticket = Object.freeze({ owner, intent });
    this.active = { ticket, controller: new AbortController(), phase: "pending" };
    return ticket;
  }

  retire(ticket?: EditorialPreparationTicket): void {
    const active = this.active;
    if (!active || (ticket !== undefined && active.ticket !== ticket)) return;
    this.active = null;
    active.controller.abort();
  }

  async confirm(ticket: EditorialPreparationTicket, status: SaveStatus, decision: ReviewSaveDecision,
    ports: EditorialPreparationPorts): Promise<EditorialPreparationResult> {
    const active = this.active;
    if (!active || active.ticket !== ticket) return { status: "retired" };
    if (!this.current(active)) { this.retire(ticket); return { status: "retired" }; }
    if (decision === "cancel") { this.retire(ticket); return { status: "cancelled" }; }
    if (active.phase !== "pending") return { status: "retired" };
    active.phase = "running";
    const current = () => this.current(active);
    try {
      const gated = await runAfterReviewSave<EditorialPreparedValue>(status, decision, () =>
        current() ? ports.flush() : Promise.resolve({ kind: "error", message: "The review owner changed." }), async () => {
        if (!current()) return { status: "retired" };
        const snapshot = await ports.readSaved();
        if (!current()) return { status: "retired" };
        if (snapshot.scope.bookId !== ticket.owner.bookId) return { status: "retired" };
        // Both local jobs receive this same exact run-owned snapshot, never a second read or
        // a body copy. A later caller must still check current saved freshness before publication.
        Object.freeze(snapshot.scope);
        for (const chapter of snapshot.chapters) Object.freeze(chapter);
        Object.freeze(snapshot.chapters);
        Object.freeze(snapshot);
        const signal = active.controller.signal;
        const run = beginEditorialMetricsRun(ticket.intent, snapshot);
        const ordinary = await ports.ordinary(snapshot, signal);
        if (!current()) return { status: "retired" };
        if (ordinary.status !== "complete") return { status: "ordinary-incomplete", outcome: ordinary };
        const report = ordinary.value;
        if (!scopeMatches(snapshot.scope, report.scope) || report.source.capturedAt !== snapshot.capturedAt ||
            !orderedReferencesMatch(snapshot.chapters, report.source.chapters)) return { status: "ordinary-mismatch" };
        if (run.kind !== "requested" || !run.source || !reportMatches(run.source, report)) {
          return { status: "report", report, editorialMetrics: finishEditorialMetricsRun(run, report, null) };
        }
        let completion: EditorialMetricsCompletion | null = null;
        try {
          const result = await ports.optional(snapshot, run.request, signal);
          if (!current()) return { status: "retired" };
          completion = { run, result };
        } catch {
          if (!current()) return { status: "retired" };
          // Optional failure retains the ordinary report; never surface raw worker errors.
          completion = { run, result: { status: "failed", scope: snapshot.scope, requestedAt: snapshot.capturedAt,
            message: "The optional local editorial work could not finish." } };
        }
        return { status: "report", report, editorialMetrics: finishEditorialMetricsRun(run, report, completion) };
      });
      if (!current()) return { status: "retired" };
      if (gated.status === "choice-required") active.phase = "pending";
      return gated.status === "ready" ? gated.value : gated;
    } catch (error) {
      if (!current()) return { status: "retired" };
      throw error; // Ordinary current failures remain visible to the future actual owner.
    } finally {
      if (this.active === active && active.phase === "running") this.retire(ticket);
    }
  }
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
