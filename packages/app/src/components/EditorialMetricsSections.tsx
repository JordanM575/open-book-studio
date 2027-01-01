import { useId } from "react";
import type { EditorialMetricsBundle } from "@ai-book-studio/core/review/editorial-metrics";
import type { ParagraphLengthDistribution } from "@ai-book-studio/core/review/paragraph-length";
import type { ReviewEvidenceSpan, ReviewSourceReference } from "@ai-book-studio/core/review";
import type { EditorialMetricsFreshness } from "../lib/review-editorial-run";

/** Independent metric source check, never the ordinary report badge. */
export type EditorialMetricsDisplayFreshness = EditorialMetricsFreshness
  | { readonly status: "checking" }
  | { readonly status: "unavailable"; readonly reason: "read" | "evidence" };

interface Props {
  /** Only the report's current run-bound, validated local worker bundle belongs here.
   * Structural/source identity validation does not prove arithmetic or completeness. */
  bundle: Readonly<EditorialMetricsBundle>;
  freshness: EditorialMetricsDisplayFreshness;
}

const copyClass = "min-w-0 break-words [overflow-wrap:anywhere] text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]";
const mutedClass = copyClass + " text-muted-foreground";
const disclosureClass = "min-h-11 cursor-pointer rounded-[var(--corner-md)] py-3 font-medium";
const count = (value: number) => value.toLocaleString("en-US");
type MetricCoverage = {
  source: ReviewSourceReference;
  status: "included" | "empty" | "malformed-unicode" | "skipped";
};
type ResultStatus = "complete" | "partial" | "insufficient-evidence";

function freshnessCopy(freshness: EditorialMetricsDisplayFreshness): string {
  if (freshness.status === "current") return "Saved source identities match the current saved chapters. Metric counts and completeness are not independently verified.";
  if (freshness.status === "checking") return "Historical saved snapshot · Checking current source identities. Metric counts are not independently verified.";
  if (freshness.status === "stale") return "Historical saved snapshot · The saved chapters changed after this run. These are not current counts.";
  return "Historical saved snapshot · Current source identities could not be checked. These are not verified current counts.";
}

function resultCopy(status: ResultStatus): string {
  if (status === "complete") return "Complete worker-reported coverage. The local metric counts are not independently verified against saved text.";
  if (status === "partial") return "Partial worker-reported coverage · Counts are subtotals of readable saved text. Skipped or malformed chapters are unknown.";
  return "Insufficient lexical evidence · No aggregate count is shown. Readable chapters and unavailable chapters are listed separately.";
}

function refusalCopy(reason: "invalid-word" | "source-limit" | "source-identity"): string {
  if (reason === "invalid-word") return "Not calculated · Select exactly one lexical token, up to 128 UTF-16 code units.";
  if (reason === "source-limit") return "Not calculated · The saved source exceeds the local metric scan limit.";
  return "Not calculated · Saved source identity could not be accepted.";
}

function chapterLabel(source: ReviewSourceReference): string {
  if (source.status === "skipped") return source.fileName;
  return "Chapter " + count(source.order) + ": " + source.title + " · Saved version " + count(source.version);
}

function chapterKey(source: ReviewSourceReference): string {
  return source.status === "skipped" ? "skipped:" + source.fileName + ":" + source.order : "saved:" + source.chapterId;
}

function Coverage<T extends MetricCoverage>({ rows, emptyCopy, renderIncluded }: {
  rows: readonly T[];
  emptyCopy: string;
  renderIncluded: (row: T) => string;
}) {
  const included = rows.filter(row => row.status === "included").length;
  const empty = rows.filter(row => row.status === "empty").length;
  const skipped = rows.filter(row => row.status === "skipped").length;
  const malformed = rows.filter(row => row.status === "malformed-unicode").length;
  return <div className="min-w-0 space-y-1">
    <p className={mutedClass}>Worker-reported coverage: {count(included)} with lexical evidence · {count(empty)} empty · {count(skipped)} skipped · {count(malformed)} malformed Unicode · {count(rows.length)} in scope</p>
    {rows.length > 0 ? <details>
      <summary className={disclosureClass}>Chapter coverage ({count(rows.length)})</summary>
      <ul className="space-y-2">
        {rows.map((row, index) => {
          // biome-ignore lint/suspicious/noArrayIndexKey: The immutable snapshot fixes row order; skipped name/order pairs may repeat. Index is a presentation key only.
          return <li key={chapterKey(row.source) + ":" + index} className="min-w-0">
            <p className={copyClass}>{chapterLabel(row.source)}</p>
            <p className={mutedClass}>{row.status === "included" ? renderIncluded(row)
              : row.status === "empty" ? emptyCopy
                : row.status === "malformed-unicode" ? "Malformed Unicode · Counts unavailable"
                  : "Skipped · Counts unavailable"}</p>
            {row.source.status === "skipped" ? <p className={mutedClass}>{row.source.reason}</p> : null}
          </li>;
        })}
      </ul>
    </details> : null}
  </div>;
}

function ExactExcerpt({ evidence }: { evidence: ReviewEvidenceSpan }) {
  return <>
    <blockquote className={copyClass + " whitespace-pre-wrap rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2"}>{evidence.excerpt}</blockquote>
    <p className={mutedClass}>Chapter {count(evidence.order)}: {evidence.title} · Saved version {count(evidence.sourceVersion)} · UTF-16 range [{count(evidence.startOffset)}, {count(evidence.endOffset)})</p>
  </>;
}

function EvidenceNote({ retained, omitted }: { retained: number; omitted: number }) {
  return <p className={mutedClass}>{count(retained)} retained examples · {count(omitted)} not retained. Literal saved-snapshot excerpts are read-only; opening or editing a passage is not available here.</p>;
}

function NamedFrequency({ result, definition }: { result: EditorialMetricsBundle["namedWordFrequency"]; definition: string }) {
  const heading = useId();
  return <section aria-labelledby={heading} className="min-w-0 space-y-2 border-t border-[var(--border)] pt-4" data-testid="editorial-named-word">
    <h4 id={heading} className="text-(length:--text-callout-size) font-semibold">Named lexical word frequency</h4>
    {result.status === "not-requested" ? <p className={mutedClass}>Not requested · No named word was measured.</p>
      : result.status === "refused" ? <p className={mutedClass}>{refusalCopy(result.reason)}</p>
        : <>
          <p className={copyClass}>Normalized lexical token: <span className="font-medium">{result.normalizedWord}</span></p>
          <p className={mutedClass}>{resultCopy(result.status)}</p>
          {result.status !== "insufficient-evidence" && result.tokenCount > 0 ? <dl className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2">
            <div><dt className={mutedClass}>Occurrences in scanned text</dt><dd className="font-semibold tabular-nums" data-testid="editorial-named-occurrences">{count(result.occurrences)}</dd></div>
            <div><dt className={mutedClass}>Total lexical tokens scanned</dt><dd className="font-semibold tabular-nums" data-testid="editorial-named-denominator">{count(result.tokenCount)}</dd></div>
          </dl> : null}
          <Coverage rows={result.chapters} emptyCopy="No lexical tokens in this readable chapter" renderIncluded={row =>
            row.occurrences === null || row.tokenCount === null || row.tokenCount <= 0 ? "Counts unavailable"
              : count(row.occurrences) + " occurrences · " + count(row.tokenCount) + " lexical tokens"} />
          {result.status === "insufficient-evidence" ? <p className={mutedClass}>No retained lexical evidence for this metric.</p>
            : <EvidenceNote retained={result.evidence.length} omitted={result.omittedEvidence} />}
          {result.evidence.length > 0 ? <details>
            <summary className={disclosureClass}>Retained word examples ({count(result.evidence.length)})</summary>
            <ul className="space-y-3">{result.evidence.map(evidence => <li key={evidence.chapterId + ":" + evidence.startOffset + ":" + evidence.endOffset} className="min-w-0 space-y-1">
              <ExactExcerpt evidence={evidence} />
            </li>)}</ul>
          </details> : null}
        </>}
    <details><summary className={disclosureClass}>Lexical definition</summary><p className={mutedClass}>{definition}</p></details>
  </section>;
}

type ParagraphResult = Exclude<ParagraphLengthDistribution, { status: "refused" }>;

function ParagraphStats({ distribution }: { distribution: ParagraphResult["distribution"] }) {
  const buckets = [
    { label: "1–20", value: distribution.buckets["1-20"] },
    { label: "21–50", value: distribution.buckets["21-50"] },
    { label: "51–100", value: distribution.buckets["51-100"] },
    { label: "101+", value: distribution.buckets["101+"] }
  ];
  return <>
    <dl className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2">
      <div><dt className={mutedClass}>Saved-source paragraphs scanned</dt><dd className="font-semibold tabular-nums" data-testid="editorial-paragraph-count">{count(distribution.paragraphs)}</dd></div>
      <div><dt className={mutedClass}>Saved-source lexical units scanned</dt><dd className="font-semibold tabular-nums" data-testid="editorial-paragraph-denominator">{count(distribution.lexicalWords)}</dd></div>
      <div><dt className={mutedClass}>Shortest paragraph (lexical units)</dt><dd>{distribution.minimum === null ? "Not available" : count(distribution.minimum)}</dd></div>
      <div><dt className={mutedClass}>Longest paragraph (lexical units)</dt><dd>{distribution.maximum === null ? "Not available" : count(distribution.maximum)}</dd></div>
    </dl>
    <p className={copyClass}>Paragraphs by lexical-unit range</p>
    <dl aria-label="Paragraph length ranges" className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2">
      {buckets.map(bucket => <div key={bucket.label} className="flex min-w-0 flex-wrap justify-between gap-2 rounded-[var(--corner-md)] bg-[var(--secondary)] p-2">
        <dt className={mutedClass}>{bucket.label} units</dt><dd className="font-semibold tabular-nums">{count(bucket.value)}</dd>
      </div>)}
    </dl>
  </>;
}

function ParagraphLengths({ result, definition }: { result: EditorialMetricsBundle["paragraphLengths"]; definition: string }) {
  const heading = useId();
  return <section aria-labelledby={heading} className="min-w-0 space-y-2 border-t border-[var(--border)] pt-4" data-testid="editorial-paragraph-length">
    <h4 id={heading} className="text-(length:--text-callout-size) font-semibold">Saved-source lexical units per paragraph</h4>
    {result.status === "not-requested" ? <p className={mutedClass}>Not requested · No paragraph lengths were measured.</p>
      : result.status === "refused" ? <p className={mutedClass}>{refusalCopy(result.reason)}</p>
        : <>
          <p className={mutedClass}>{resultCopy(result.status)}</p>
          <p className={mutedClass}>Counts tokens in raw saved text, including tokens in Markdown link destinations. This is not a rendered-prose word count or language-aware word segmentation.</p>
          {result.status !== "insufficient-evidence" && result.distribution.paragraphs > 0 ? <ParagraphStats distribution={result.distribution} /> : null}
          <Coverage rows={result.chapters} emptyCopy="No lexical paragraphs in this readable chapter" renderIncluded={row =>
            !row.distribution || row.distribution.paragraphs <= 0 ? "Counts unavailable"
              : count(row.distribution.paragraphs) + " paragraphs · " + count(row.distribution.lexicalWords) + " saved-source lexical units · Shortest " +
                (row.distribution.minimum === null ? "not available" : count(row.distribution.minimum)) + " · Longest " +
                (row.distribution.maximum === null ? "not available" : count(row.distribution.maximum)) +
                " · 1–20: " + count(row.distribution.buckets["1-20"]) + " · 21–50: " + count(row.distribution.buckets["21-50"]) +
                " · 51–100: " + count(row.distribution.buckets["51-100"]) + " · 101+: " + count(row.distribution.buckets["101+"])} />
          {result.status === "insufficient-evidence" ? <p className={mutedClass}>No retained lexical evidence for this metric.</p>
            : <EvidenceNote retained={result.evidence.length} omitted={result.omittedEvidence} />}
          {result.evidence.length > 0 ? <details>
            <summary className={disclosureClass}>Retained paragraph examples ({count(result.evidence.length)})</summary>
            <ul className="space-y-3">{result.evidence.map(evidence => <li key={evidence.chapterId + ":" + evidence.paragraphStart + ":" + evidence.paragraphEnd} className="min-w-0 space-y-1">
              <p className={copyClass}>{count(evidence.lexicalWords)} lexical units · Range {evidence.bucket} · {evidence.endOffset < evidence.paragraphEnd ? "Literal prefix, not the full paragraph" : "Full paragraph example"}</p>
              <ExactExcerpt evidence={evidence} />
              <p className={mutedClass}>Full paragraph UTF-16 range [{count(evidence.paragraphStart)}, {count(evidence.paragraphEnd)})</p>
            </li>)}</ul>
          </details> : null}
        </>}
    <details><summary className={disclosureClass}>Paragraph definition</summary><p className={mutedClass}>{definition}</p></details>
  </section>;
}

/** Present local saved-source metrics only. No worker call, consent, action, navigation,
 * mutation or freshness decision is performed here. Native disclosures reveal read-only details. */
export function EditorialMetricsSections({ bundle, freshness }: Props) {
  const heading = useId();
  return <section aria-labelledby={heading} className="mt-4 min-w-0 space-y-3" data-testid="editorial-metrics-sections">
    <h3 id={heading} className="text-(length:--text-callout-size) font-semibold">Editorial statistics</h3>
    <p className={mutedClass}>Local descriptive statistics · Whole saved book · Snapshot captured {bundle.capturedAt}. Lexical tokens are not the Studio whitespace word count. These measures do not judge writing quality, overuse or pacing.</p>
    <p role="status" className={mutedClass}>{freshnessCopy(freshness)}</p>
    <NamedFrequency result={bundle.namedWordFrequency} definition={bundle.metricDefinitions[0].definition} />
    <ParagraphLengths result={bundle.paragraphLengths} definition={bundle.metricDefinitions[1].definition} />
  </section>;
}
