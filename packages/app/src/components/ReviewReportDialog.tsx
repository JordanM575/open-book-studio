import { useEffect, useMemo, useState, type ReactElement } from "react";
import type {
  ReviewCoverageEntry,
  ReviewFinding,
  ReviewReportFreshness,
  ReviewReportResult
} from "@ai-book-studio/core/review";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@ai-book-studio/ui/dialog";
import { formatWords, pluralize } from "../lib/utils";
import { validVisibleEvidence, type ReviewFailureCoverageEntry } from "../lib/review-worker-validation";
import type { EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_LIMITS } from "@ai-book-studio/core/review/word-frequency";
import type { EditorialMetricsOutcome } from "../lib/review-editorial-run";
import { EditorialMetricsSections, type EditorialMetricsDisplayFreshness } from "./EditorialMetricsSections";

export type ReviewRunView =
  | { kind: "running" }
  | { kind: "stopped" }
  | { kind: "failed"; message: string; guidance: string; coverage?: readonly ReviewFailureCoverageEntry[] }
  | { kind: "report"; report: ReviewReportResult; freshness: ReviewDisplayFreshness; editorialMetrics?: EditorialMetricsReportView };

/** Only the checked run-local owner can supply the optional outcome and its source check. */
export type EditorialMetricsReportView = {
  readonly outcome: EditorialMetricsOutcome;
  readonly freshness: EditorialMetricsDisplayFreshness;
};

/** Source identity and individual worker excerpts are distinct checks. */
export type ReviewDisplayFreshness = ReviewReportFreshness
  | { status: "checking"; cancellableRun: boolean }
  | { status: "unavailable"; reason: "read" | "evidence" };

interface Props {
  open: boolean;
  view: ReviewRunView;
  bookTitle: string;
  /** Cancel the in-progress run. Partial results are discarded. */
  onCancelRun: () => void;
  /** Start a new run over the current saved chapters. */
  onRunAgain: () => void;
  /** Optional future owner; absent means no metric request controls exist. This
   * callback is intent only: the owner must capture it before the checked save gate. */
  onRunWithEditorialMetrics?: (request: Readonly<EditorialMetricsRequest>) => void;
  onClose: () => void;
  /** Open a finding's evidence span in the manuscript after revalidation. */
  onNavigate: (findingId: string, evidenceIndex: number) => void;
  /** Retry a failed saved-source comparison without rerunning analysis. */
  onRetryFreshness?: () => void;
  /** A malformed visible worker occurrence must fail the report, not crash rendering. */
  onMalformedEvidence?: () => void;
  onOpenChange?: (open: boolean) => void;
}

function coverageRowLabel(entry: ReviewCoverageEntry): string {
  if (entry.status === "included") return `${formatWords(entry.wordCount)} · unverified`;
  if (entry.status === "empty") return "Empty · unverified";
  return `Skipped · ${entry.reason} · unverified coverage`;
}

function coverageRowTitle(entry: ReviewCoverageEntry): string {
  if (entry.status === "skipped") return entry.fileName;
  return `${entry.title} · ${entry.order === null ? "un-ordered" : `Chapter ${entry.order}`}`;
}

const CHAPTER_LENGTH_SPREAD_LIMIT = 2048;

type ChapterLengthSpread =
  | { kind: "unavailable" }
  | { kind: "insufficient" }
  | { kind: "measured"; count: number; minimum: number; maximum: number; median: string };

/** Arithmetic over the existing shape-checked worker claims only. This does
 * not scan manuscript text or independently verify the worker's counts. */
function chapterLengthSpread(report: ReviewReportResult): ChapterLengthSpread {
  const unavailable: ChapterLengthSpread = { kind: "unavailable" };
  const { coverage, wordCounts } = report;
  const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
  if (!count(coverage.inScope) || coverage.inScope > CHAPTER_LENGTH_SPREAD_LIMIT ||
      !count(coverage.included) || !count(coverage.empty) || !count(coverage.skipped) ||
      !count(wordCounts.totalWordCount) ||
      coverage.chapters.length !== coverage.inScope || wordCounts.chapters.length !== coverage.inScope) return unavailable;

  const lengths: number[] = [];
  const seen = new Set<string>();
  let empty = 0, skipped = 0, total = 0;
  for (let index = 0; index < coverage.inScope; index++) {
    const row = coverage.chapters[index], words = wordCounts.chapters[index];
    if (!row || !words || row.status !== words.status) return unavailable;
    if (row.status === "skipped") {
      if (words.status !== "skipped" || row.fileName !== words.fileName || row.order !== words.order ||
          words.wordCount !== null) return unavailable;
      skipped++;
      continue;
    }
    if (words.status === "skipped" || row.chapterId !== words.chapterId || row.title !== words.title ||
        row.order !== words.order || seen.has(row.chapterId) || !count(row.wordCount) ||
        row.wordCount !== words.wordCount || row.wordCount > Number.MAX_SAFE_INTEGER - total) return unavailable;
    seen.add(row.chapterId);
    total += row.wordCount;
    if (row.status === "empty") {
      if (row.wordCount !== 0) return unavailable;
      empty++;
    } else if (row.status === "included") {
      if (row.wordCount === 0) return unavailable;
      lengths.push(row.wordCount);
    } else return unavailable;
  }
  if (lengths.length !== coverage.included || empty !== coverage.empty || skipped !== coverage.skipped ||
      total !== wordCounts.totalWordCount) return unavailable;
  if (lengths.length < 2) return { kind: "insufficient" };

  lengths.sort((a, b) => a - b);
  const middle = Math.floor(lengths.length / 2);
  const upper = lengths[middle], lower = lengths[middle - 1];
  const minimum = lengths[0], maximum = lengths[lengths.length - 1];
  if (upper === undefined || lower === undefined || minimum === undefined || maximum === undefined) return unavailable;
  // Avoid an overflowing sum or loss of a half-word at large safe integers.
  const difference = upper - lower;
  const median = lengths.length % 2 === 1
    ? String(upper) : String(lower + Math.floor(difference / 2)) + (difference % 2 === 1 ? ".5" : "");
  return { kind: "measured", count: lengths.length, minimum, maximum, median };
}

function ChapterLengthSpreadSection({ report, freshness }: { report: ReviewReportResult; freshness: ReviewDisplayFreshness }) {
  const spread = chapterLengthSpread(report);
  return (
    <section aria-label="Chapter length spread" data-testid="review-chapter-length-spread" className="mt-3 space-y-1">
      <h4 className="text-(length:--text-subheadline-size) font-medium">Chapter length spread</h4>
      <p className="text-(length:--text-caption-size) text-muted-foreground">
        Unverified worker-reported Studio word counts.{" "}
        {freshness.status === "stale" ? "Earlier report; these are not current counts."
          : freshness.status !== "current" ? "Saved-source identity is not confirmed."
            : "Matching source identities do not verify these counts."}
      </p>
      {spread.kind === "measured" ? (
        <>
          <p data-testid="review-chapter-length-values" className="break-words text-(length:--text-subheadline-size)">
            Median {spread.median} words · range {spread.minimum}–{spread.maximum} words
          </p>
          <p className="text-(length:--text-caption-size) text-muted-foreground">
            {spread.count} nonempty chapters compared; empty and skipped chapters excluded.
          </p>
        </>
      ) : (
        <p className="text-(length:--text-caption-size) text-muted-foreground">
          {spread.kind === "insufficient" ? "At least two nonempty chapters are needed to compare lengths."
            : "Chapter length spread is unavailable for these reported counts."}
        </p>
      )}
    </section>
  );
}

function staleChapterLabels(report: ReviewReportResult, freshness: ReviewDisplayFreshness): string[] {
  if (freshness.status !== "stale") return [];
  const titles = new Map<string, string>();
  for (const chapter of report.source.chapters) {
    if (chapter.status === "saved") titles.set(chapter.chapterId, chapter.title);
    else titles.set(chapter.fileName, chapter.fileName);
  }
  return freshness.changes.map((change) => {
    if (change.kind === "scope-changed") return "the book scope";
    const key = "chapterId" in change ? change.chapterId : change.fileName;
    return titles.get(key) ?? key;
  });
}

function StatusCopy({ view }: { view: Extract<ReviewRunView, { kind: "report" }> }): ReactElement | null {
  const { report } = view;
  if (report.status === "insufficient-evidence") {
    return (
      <p role="status" data-testid="review-status" className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
        Unverified result · Not enough saved text to review, according to the local review worker.
        This classification of the readable chapters has not been checked against saved text. Check
        the saved chapters, then run again. If they need more text, add it and save first.
        {report.coverage.skipped > 0 ? (
          <> Worker-reported skipped coverage: {report.coverage.skipped} of {report.coverage.inScope}{" "}
            {pluralize(report.coverage.inScope, "chapter")}. Skipped chapters were not scanned; their contents are unknown.</>
        ) : null}
      </p>
    );
  }
  if (report.status === "partial") {
    return (
      <p role="status" data-testid="review-status" className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
        Partial report · Unverified coverage. The local review worker reports {report.coverage.skipped}{" "}
        of {report.coverage.inScope} {pluralize(report.coverage.inScope, "chapter")} skipped, so that text
        is not included in the counts below.
      </p>
    );
  }
  return null;
}

/**
 * The author-facing manuscript review report (spec 034 T011). Read-only and run-local: the
 * report is held in memory, never written anywhere, and a new run replaces it. Evidence
 * navigation rechecks the saved version and hash before opening a span (T012).
 */
export function ReviewReportDialog({ open, view, bookTitle, onCancelRun, onRunAgain, onRunWithEditorialMetrics, onClose, onNavigate, onMalformedEvidence, onRetryFreshness, onOpenChange }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Manuscript review"
        description="A read-only check of saved chapter text. Nothing was changed."
        data-testid="review-report"
      >
        {view.kind === "running" ? (
          <>
            <p role="status" data-testid="review-status" className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
              Reading saved chapters…
            </p>
            <DialogFooter>
              <Button variant="ghost" onClick={onCancelRun} data-testid="review-cancel-run">
                Cancel run
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {view.kind === "stopped" ? (
          <>
            <p role="status" data-testid="review-status" className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
              The review was stopped. Partial results are discarded and nothing was changed. Run again
              when ready.
            </p>
            <DialogFooter>
              <Button variant="ghost" onClick={onClose} data-testid="review-close">
                Close
              </Button>
              <Button variant="secondary" onClick={onRunAgain} data-testid="review-run-again">
                Run again
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {view.kind === "failed" ? (
          <>
            <p role="status" data-testid="review-status" className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
              {view.message} {view.guidance}
            </p>
            {view.coverage && view.coverage.length > 0 ? (
              <section aria-label="Skipped chapters" className="mt-4" data-testid="review-failure-coverage">
                <h3 className="text-(length:--text-callout-size) font-semibold">Skipped chapters</h3>
                <ul className="mt-2 space-y-2">
                  {view.coverage.map((entry, index) => (
                    <li key={`${entry.origin}:${entry.fileName}`} data-testid={`review-failure-row-${index}`} className="break-words text-(length:--text-subheadline-size)">
                      <p className="font-medium">{entry.fileName}</p>
                      <p className="text-muted-foreground">
                        {entry.origin === "source-read" ? "Source-read issue" : "Worker-reported skip · unverified"} · {entry.reason}
                      </p>
                      {entry.origin === "worker" ? (
                        <p className="text-muted-foreground">This classification has not been checked against saved text.</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <DialogFooter>
              <Button variant="ghost" onClick={onClose} data-testid="review-close">
                Close
              </Button>
              <Button variant="secondary" onClick={onRunAgain} data-testid="review-run-again">
                Run again
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {view.kind === "report" ? (
          <ReportBody
            key={`${view.report.scope.bookId}:${view.report.requestedAt}:${view.report.completedAt}`}
            bookTitle={bookTitle}
            report={view.report}
            freshness={view.freshness}
            editorialMetrics={view.editorialMetrics}
            onRunWithEditorialMetrics={onRunWithEditorialMetrics}
            onNavigate={onNavigate}
            onMalformedEvidence={onMalformedEvidence}
            onRetryFreshness={onRetryFreshness}
            onCancelRun={onCancelRun}
            onRunAgain={onRunAgain}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ReportBody({
  bookTitle,
  report,
  freshness,
  editorialMetrics,
  onRunWithEditorialMetrics,
  onNavigate,
  onMalformedEvidence,
  onRetryFreshness,
  onCancelRun,
  onRunAgain,
  onClose
}: {
  bookTitle: string;
  report: ReviewReportResult;
  freshness: ReviewDisplayFreshness;
  editorialMetrics: EditorialMetricsReportView | undefined;
  onRunWithEditorialMetrics: Props["onRunWithEditorialMetrics"];
  onNavigate: (findingId: string, evidenceIndex: number) => void;
  onMalformedEvidence: Props["onMalformedEvidence"];
  onRetryFreshness: Props["onRetryFreshness"];
  onCancelRun: Props["onCancelRun"];
  onRunAgain: () => void;
  onClose: () => void;
}) {
  const stale = freshness.status === "stale";
  const navigationDisabled = freshness.status !== "current";
  const staleLabels = staleChapterLabels(report, freshness);
  return (
    <>
      <p data-testid="review-run-meta" className="text-(length:--text-caption-size) text-muted-foreground">
        {bookTitle} · {report.coverage.inScope} {pluralize(report.coverage.inScope, "chapter")} in scope ·{" "}
        {formatWords(report.wordCounts.totalWordCount)} (unverified studio count) · {new Date(report.completedAt).toLocaleString()}
      </p>

      {stale ? (
        <div data-testid="review-stale" role="status" className="mt-3 rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2">
          <p className="text-(length:--text-subheadline-size) font-medium">This report is stale</p>
          <p className="mt-0.5 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
            Changed since this run: {staleLabels.join(", ")}. Evidence navigation is disabled until a new
            run reads the current text.
          </p>
          <Button variant="ghost" size="sm" className="mt-2" onClick={onRunAgain} data-testid="review-run-again">
            Run again
          </Button>
        </div>
      ) : null}

      {freshness.status === "checking" ? (
        <div data-testid="review-checking" role="status" className="mt-3 rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size)">
          Checking the saved chapters. Evidence cannot be opened until this check finishes.
          {freshness.cancellableRun ? (
            <Button variant="ghost" size="sm" className="mt-2" onClick={onCancelRun} data-testid="review-cancel-run">Cancel run</Button>
          ) : null}
        </div>
      ) : null}

      {freshness.status === "unavailable" ? (
        <div data-testid="review-unavailable" role="status" className="mt-3 rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size)">
          <p className="font-medium">This report cannot be verified</p>
          <p className="mt-0.5 text-muted-foreground">
            {freshness.reason === "read"
              ? "The saved chapters could not be checked. Evidence navigation is unavailable."
              : "A passage could not be verified against the saved chapters. Run the review again for current results."}
          </p>
          {freshness.reason === "read" && onRetryFreshness ? (
            <Button variant="ghost" size="sm" className="mt-2" onClick={onRetryFreshness} data-testid="review-retry-freshness">Retry check</Button>
          ) : null}
        </div>
      ) : null}

      <StatusCopy view={{ kind: "report", report, freshness }} />

      <section aria-label="Coverage" className="mt-4" data-testid="review-coverage">
        <h3 className="text-(length:--text-callout-size) font-semibold">Coverage</h3>
        <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground">
          Unverified coverage · The local review worker reports the counts and classifications below.
          These have not been checked against saved text. Opening a passage checks only that occurrence.
        </p>
        <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground">
          {report.coverage.included} with text · {report.coverage.empty} empty · {report.coverage.skipped} skipped · {report.coverage.inScope} in scope
        </p>
        <ul className="mt-2 space-y-1.5">
          {report.coverage.chapters.map((entry, index) => (
            <li
              key={entry.status === "skipped" ? `skipped-${entry.fileName}` : entry.chapterId}
              data-testid={`review-coverage-row-${index}`}
              className="flex items-baseline justify-between gap-3 text-(length:--text-subheadline-size)"
            >
              <span className="min-w-0 truncate">{coverageRowTitle(entry)}</span>
              <span className="min-w-0 break-words text-right text-muted-foreground">{coverageRowLabel(entry)}</span>
            </li>
          ))}
        </ul>
        <ChapterLengthSpreadSection report={report} freshness={freshness} />
      </section>

      <section aria-label="Definitions" className="mt-4" data-testid="review-definitions">
        <h3 className="text-(length:--text-callout-size) font-semibold">What was measured</h3>
        <ul className="mt-2 space-y-2">
          {report.metricDefinitions.map((definition) => (
            <li key={definition.id} className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]">
              <span className="font-medium">{definition.label}. </span>
              <span className="text-muted-foreground">{definition.definition}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Findings" className="mt-4" data-testid="review-findings">
        <h3 className="text-(length:--text-callout-size) font-semibold">Findings</h3>
        {report.findings.length === 0 ? (
          <p className="mt-2 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
            {report.status === "insufficient-evidence"
              ? "Unverified result · The local review worker reported insufficient saved text for phrase findings. This does not confirm that the saved chapters contain no readable prose."
              : report.status === "partial"
                ? "Unverified result · The local review worker reported no repeated three-token sequences in the analyzed chapters. This does not confirm that none exist. Skipped chapters were not scanned."
                : "Unverified result · The local review worker reported no repeated three-token sequences in the saved chapters. This does not confirm that none exist."}
          </p>
        ) : (
          <PagedFindings findings={report.findings} sources={report.source.chapters} navigationDisabled={navigationDisabled} onNavigate={onNavigate} onMalformedEvidence={onMalformedEvidence} />
        )}
      </section>

      {editorialMetrics?.outcome.kind === "complete" ? (
        <EditorialMetricsSections bundle={editorialMetrics.outcome.bundle} freshness={editorialMetrics.freshness} />
      ) : editorialMetrics?.outcome.kind === "unavailable" ? (
        <EditorialMetricsUnavailable reason={editorialMetrics.outcome.reason} />
      ) : null}
      {onRunWithEditorialMetrics && freshness.status !== "checking" && editorialMetrics?.freshness.status !== "checking" ? (
        <EditorialMetricsRequestControls onRequest={onRunWithEditorialMetrics} />
      ) : null}

      <DialogFooter>
        <Button variant="ghost" onClick={onClose} data-testid="review-close">
          Close
        </Button>
        <Button variant="secondary" onClick={onRunAgain} data-testid="review-run-again">
          Run again
        </Button>
      </DialogFooter>
    </>
  );
}

/** Explicit optional intent only. Never starts a worker or saves from a form effect,
 * relies on neither ordinary report freshness nor a provider, and is not rendered without
 * a real owning callback. The future Workspace must retire intent on visit/gate loss. */
function EditorialMetricsRequestControls({ onRequest }: { onRequest: NonNullable<Props["onRunWithEditorialMetrics"]> }) {
  const [namedEnabled, setNamedEnabled] = useState(false);
  const [word, setWord] = useState("");
  const [paragraphLengths, setParagraphLengths] = useState(false);
  const enabled = namedEnabled || paragraphLengths;
  return <fieldset className="mt-4 min-w-0 space-y-2 rounded-[var(--corner-md)] border border-[var(--border)] p-3"
    data-testid="review-editorial-options">
    <legend className="px-1 text-(length:--text-callout-size) font-semibold">Optional editorial statistics</legend>
    <p className="text-(length:--text-subheadline-size) text-muted-foreground">
      Run a new review over saved chapters with these optional local measurements. They describe the text, not its quality.
    </p>
    <label className="flex min-h-11 items-center gap-2 text-(length:--text-subheadline-size)">
      <input type="checkbox" checked={namedEnabled} onChange={event => setNamedEnabled(event.currentTarget.checked)} />
      Measure named word frequency
    </label>
    {namedEnabled ? <label className="block min-w-0 space-y-1 text-(length:--text-subheadline-size)">
      <span>Word to count</span>
      <input type="text" value={word} maxLength={NAMED_WORD_FREQUENCY_LIMITS.queryUnits}
        onChange={event => setWord(event.currentTarget.value)}
        className="min-h-11 w-full rounded-[var(--corner-sm)] border border-[var(--border)] bg-background px-3"
        autoComplete="off" spellCheck={false} />
    </label> : null}
    <label className="flex min-h-11 items-center gap-2 text-(length:--text-subheadline-size)">
      <input type="checkbox" checked={paragraphLengths} onChange={event => setParagraphLengths(event.currentTarget.checked)} />
      Measure paragraph lengths
    </label>
    <Button type="button" variant="secondary" className="min-h-11 w-full whitespace-normal" disabled={!enabled}
      data-testid="review-run-editorial" onClick={() => {
        if (enabled) onRequest(Object.freeze({ namedWord: namedEnabled ? word : null, paragraphLengths }));
      }}>Run with optional statistics</Button>
  </fieldset>;
}

function EditorialMetricsUnavailable({ reason }: { reason: Extract<EditorialMetricsOutcome, { kind: "unavailable" }>["reason"] }) {
  const copy = reason === "source-limit" ? "The saved source exceeds the local metric scan limit."
    : reason === "source-mismatch" || reason === "completion-mismatch" ? "The result could not be matched to this exact saved review."
      : reason === "cancelled" ? "The optional measurement was cancelled."
        : reason === "not-completed" ? "The optional measurement did not complete."
          : "The optional local measurement could not be completed.";
  return <section aria-label="Editorial statistics" className="mt-4 min-w-0 space-y-2" data-testid="review-editorial-unavailable">
    <h3 className="text-(length:--text-callout-size) font-semibold">Editorial statistics unavailable</h3>
    <p role="status" className="text-(length:--text-subheadline-size) text-muted-foreground">
      {copy} No optional counts are shown. The ordinary manuscript review remains available.
    </p>
  </section>;
}

const FINDINGS_PER_PAGE = 5;
const OCCURRENCES_PER_PAGE = 10;

/** View-only slices: every finding and occurrence remains in the completed volatile report. */
function PagedFindings({ findings, sources, navigationDisabled, onNavigate, onMalformedEvidence }: {
  findings: readonly ReviewFinding[];
  sources: ReviewReportResult["source"]["chapters"];
  navigationDisabled: boolean;
  onNavigate: Props["onNavigate"];
  onMalformedEvidence: Props["onMalformedEvidence"];
}) {
  const [page, setPage] = useState(0);
  const totalOccurrences = useMemo(() => findings.reduce((total, finding) => total + finding.evidence.length, 0), [findings]);
  const savedSources = useMemo(() => new Map(sources.flatMap((source) => source.status === "saved" ? [[source.chapterId, source] as const] : [])), [sources]);
  return (
    <>
      <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground">
        Unverified totals · {findings.length} {pluralize(findings.length, "sequence")} · {totalOccurrences} occurrences, including overlaps. All results are retained; paging changes only this view.
      </p>
      <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground">
        Sequence labels, counts and excerpts are unverified worker results. Opening a passage checks only that occurrence against its sequence and the saved text; it does not verify the totals.
      </p>
      <ReviewPages label="Sequences" page={page} size={FINDINGS_PER_PAGE} total={findings.length} onPage={setPage} />
      <ul className="mt-2 space-y-3">
        {findings.slice(page * FINDINGS_PER_PAGE, (page + 1) * FINDINGS_PER_PAGE).map((finding) => (
          <FindingOccurrences key={finding.id} finding={finding} sources={savedSources} navigationDisabled={navigationDisabled} onNavigate={onNavigate} onMalformedEvidence={onMalformedEvidence} />
        ))}
      </ul>
    </>
  );
}

function FindingOccurrences({ finding, sources, navigationDisabled, onNavigate, onMalformedEvidence }: {
  finding: ReviewFinding;
  sources: ReadonlyMap<string, Extract<ReviewReportResult["source"]["chapters"][number], { status: "saved" }>>;
  navigationDisabled: boolean;
  onNavigate: Props["onNavigate"];
  onMalformedEvidence: Props["onMalformedEvidence"];
}) {
  const [page, setPage] = useState(0);
  const start = page * OCCURRENCES_PER_PAGE;
  const visible = finding.evidence.slice(start, start + OCCURRENCES_PER_PAGE);
  // Array methods such as some/map skip holes: inspect every index in this bounded page.
  let malformed = false;
  for (let index = 0; index < visible.length; index++) {
    const span = visible[index];
    if (!validVisibleEvidence(span)) { malformed = true; break; }
    const source = sources.get(span.chapterId);
    if (!source || source.title !== span.title || source.order !== span.order ||
        source.version !== span.sourceVersion || source.hash !== span.sourceHash) { malformed = true; break; }
  }
  useEffect(() => {
    if (malformed) onMalformedEvidence?.();
  }, [malformed, onMalformedEvidence]);
  if (malformed) return <li role="status">The local review worker returned an invalid result. Run the review again.</li>;
  return (
    <li data-testid="review-finding">
      <p className="break-words text-(length:--text-subheadline-size) font-medium">Unverified sequence · {finding.label} · {finding.evidence.length} occurrences (unverified count)</p>
      <ReviewPages label="Occurrences" page={page} size={OCCURRENCES_PER_PAGE} total={finding.evidence.length} onPage={setPage} />
      <ul className="mt-1 space-y-1.5">
        {visible.map((span, index) => (
          <li key={`${span.chapterId}:${span.startOffset}:${span.endOffset}`} className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 break-words text-(length:--text-caption-size) text-muted-foreground">
              Unverified excerpt · Chapter {span.order} · {span.title} · “{span.excerpt}”
            </span>
            <Button variant="ghost" size="sm" disabled={navigationDisabled}
              onClick={() => onNavigate(finding.id, start + index)} data-testid="review-evidence">
              Show in chapter
            </Button>
          </li>
        ))}
      </ul>
    </li>
  );
}

function ReviewPages({ label, page, size, total, onPage }: {
  label: string; page: number; size: number; total: number; onPage: (page: number) => void;
}) {
  if (total <= size) return null;
  const hasNext = (page + 1) * size < total;
  return (
    <fieldset aria-label={`${label} pages`} className="mt-2 flex flex-wrap items-center gap-2">
      {/* Keep the controls mounted and focusable at boundaries; unavailable actions are inert. */}
      <Button variant="ghost" size="sm" aria-disabled={page === 0} onClick={() => { if (page > 0) onPage(page - 1); }}>
        Previous {label.toLowerCase()}
      </Button>
      <span role="status" aria-live="polite" className="text-(length:--text-caption-size) text-muted-foreground">
        {label} {page * size + 1}–{Math.min((page + 1) * size, total)} of {total}
      </span>
      <Button variant="ghost" size="sm" aria-disabled={!hasNext} onClick={() => { if (hasNext) onPage(page + 1); }}>
        Next {label.toLowerCase()}
      </Button>
    </fieldset>
  );
}
