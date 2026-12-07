import { redact } from "../providers/redact";
import { ReviewRecordError } from "./record-error";
import {
  reviewDispositionsSchema,
  reviewReportSchema,
  type ReviewDispositions,
  type ReviewReport
} from "./record-format";

/**
 * Spec 034 T019 / 039 T015 — safe Markdown output for one explicitly saved review report.
 *
 * The saved record is the only input: this module reads no files, clocks, providers or conversation
 * history. ADR 0020 requires scope, profile/model/rule attribution, exact quotations, the captured
 * revision and export-time freshness. It forbids secrets, raw errors, credential-bearing URLs and
 * hidden conversation data, so the renderer never prints the analyzer endpoint, uses the shared
 * redactor on every free-form scalar, and emits only the fixed reason labels the schema permits.
 * Quotations are the only manuscript text that leaves the record, and an output that cannot be
 * bounded is refused rather than trimmed.
 */

/** The maximum serialized Markdown this export will produce, in UTF-8 bytes. */
export const REVIEW_MARKDOWN_LIMIT_BYTES = 2_000_000;

/** Freshness at export time, supplied by the caller after its own read-only check. */
export type ReviewMarkdownFreshness =
  | { status: "current" }
  | { status: "stale"; changes: readonly string[] }
  | { status: "unavailable" };

export interface SavedReviewMarkdownInput {
  /** The already verified, immutable saved report. */
  report: ReviewReport;
  /** Exact hash of the report bytes; required to bind author feedback to this report. */
  reportHash: string;
  /** Author feedback saved under the same report, when the caller has inspected it. */
  dispositions: ReviewDispositions | null;
  /** UTC millisecond timestamp chosen by the caller; never read from the system here. */
  exportedAt: string;
  /** What the caller actually knows about the current source, never inferred from the report. */
  freshness: ReviewMarkdownFreshness;
}

const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const encoder = new TextEncoder();

function refusal(message: string): never {
  throw new ReviewRecordError("invalid", message);
}

/** Single-line Markdown-safe text: no headings, links, emphasis, tables or HTML can be injected. */
function escapeMarkdown(value: string): string {
  return value
    .replace(/[\\`*_[\]|<>!#]/g, (character) => `\\${character}`)
    .replace(/\r/g, "")
    .replace(/\n/g, " ");
}

/** One scheme character after the leading letter: the old regex's `[A-Za-z0-9+.-]`. */
const schemeChar = /[A-Za-z0-9+.-]/;
/** A scheme-leading letter: the old regex's first `[A-Za-z]`. */
const schemeStart = /[A-Za-z]/;
/** One URL-body character: the old regex's `[^\s<>()"']`. */
const forwardChar = /[^\s<>()"']/;

/**
 * Redact one regex-shaped URL candidate. This is the old global-regex callback, unchanged: the
 * URL parser decides whether credentials are present and consumes an unescaped '@' inside a
 * password, so replacing only up to the first '@' cannot leak the tail
 * (`p@ssword` -> `[redacted]@ssword`).
 */
function redactUrlCandidate(match: string): string {
  let parsed: URL;
  try {
    parsed = new URL(match);
  } catch {
    return match;
  }
  if (parsed.username === "" && parsed.password === "") return match;
  const authorityStart = match.indexOf("://") + 3;
  const authorityEnd = match.slice(authorityStart).search(/[/?#]/);
  const authority = authorityEnd === -1
    ? match.slice(authorityStart)
    : match.slice(authorityStart, authorityStart + authorityEnd);
  const separator = authority.lastIndexOf("@");
  if (separator === -1) return match;
  return `${match.slice(0, authorityStart)}[redacted]@${match.slice(authorityStart + separator + 1)}`;
}

/**
 * Redact the entire userinfo component of each URL in free-form text.
 *
 * Linear single-pass scan over `indexOf("://")` anchors (Spec 039 T015): the old global regex
 * backtracked quadratically inside scheme-charset tokens without "://", freezing the renderer on
 * a long token. Matching is byte-identical to that regex on all inputs — each anchor extends one
 * maximal backward scheme run, starts at its first letter, extends one maximal forward URL-body
 * run only after scheme validation, and every candidate consumes through its end — and the
 * per-candidate redaction above is unchanged, so only it decides what changes.
 *
 * Test-facing export: the corpus, differential and perf gates call this unit directly. It is pure
 * and secret-free, and widens no other API.
 */
export function redactUrlCredentials(value: string): string {
  let from = 0;
  let out = "";
  for (;;) {
    const anchor = value.indexOf("://", from);
    if (anchor === -1) return out + value.slice(from);
    let run = anchor;
    while (run > from && schemeChar.test(value.charAt(run - 1))) run--;
    let start = -1;
    for (let i = run; i < anchor; i++) {
      if (schemeStart.test(value.charAt(i))) {
        start = i;
        break;
      }
    }
    if (start === -1) {
      const resume = anchor + 3;
      out += value.slice(from, resume);
      from = resume;
      continue;
    }
    let end = anchor + 3;
    while (end < value.length && forwardChar.test(value.charAt(end))) end++;
    if (end === anchor + 3) {
      out += value.slice(from, end);
      from = end;
      continue;
    }
    out += value.slice(from, start);
    out += redactUrlCandidate(value.slice(start, end));
    from = end;
  }
}

/** Redact secrets and URL credentials, then neutralize Markdown control characters. */
function safe(value: string): string {
  return escapeMarkdown(redactUrlCredentials(redact(value)));
}

/**
 * Render a verified quotation as a blockquote without flattening the manuscript. Each captured
 * line gets its own '>' prefix; an empty line keeps the paragraph break inside the quote while
 * every line is redacted and escaped exactly like any other free-form scalar.
 */
function safeQuotation(value: string): string {
  return redactUrlCredentials(redact(value))
    .split(/\r\n|\n|\r/)
    .map((line) => (line === "" ? "  >" : `  > ${escapeMarkdown(line)}`))
    .join("\n");
}

/** A short, non-secret identity label; the full hash never has to appear in prose. */
function shortHash(value: string): string {
  return value.slice(0, 12);
}

function line(text: string): string {
  return `${text}\n`;
}

/**
 * Render one saved report and its inspected feedback as bounded, self-describing Markdown.
 * The function is pure and deterministic for a given input, including the caller's export time.
 */
export function renderSavedReviewMarkdown(input: SavedReviewMarkdownInput): string {
  if (!timestamp.test(input.exportedAt) || Number.isNaN(Date.parse(input.exportedAt))) {
    refusal("The export time is not a UTC timestamp. Nothing was exported.");
  }
  const report = reviewReportSchema.parse(input.report);
  if (!/^[a-f0-9]{64}$/.test(input.reportHash)) {
    refusal("The report identity is not a file hash. Nothing was exported.");
  }
  const dispositions = input.dispositions === null ? null : reviewDispositionsSchema.parse(input.dispositions);
  if (dispositions && dispositions.report.hash !== input.reportHash) {
    refusal("The feedback belongs to another report. Nothing was exported.");
  }
  if (report.verification !== "verified-at-capture") {
    refusal("This report was not verified at capture. Nothing was exported.");
  }

  const byId = new Map(dispositions?.dispositions.map((entry) => [entry.findingId, entry]) ?? []);
  const out: string[] = [];
  out.push(line("# Saved review"));
  out.push(line(`Exported ${input.exportedAt} · verified at capture · quotations are not current-source proof`));
  out.push(line(`Freshness at export: ${freshnessCopy(input.freshness)}`));
  out.push("");

  out.push(line("## Attribution"));
  out.push(line(`- Reader: ${safe(report.profile.name)} (${safe(report.profile.id)}, version ${report.profile.version})`));
  out.push(line(`- Reader focus: ${report.profile.focus.map(safe).join(", ")}`));
  out.push(line(`- Provider: ${safe(report.analyzer.provider)} · Model: ${safe(report.analyzer.model)}`));
  for (const book of report.books) {
    out.push(line(`- Scope: ${safe(book.title)} (${safe(book.bookId)}) · consent ${safe(book.consentRevision)} · terms ${safe(book.termsRevision)}`));
  }
  out.push(line(`- Captured ${report.sources[0]?.capturedAt ?? report.disclosure.capturedAt} · completed ${report.run.completedAt} · saved ${report.savedAt}`));
  out.push(line(`- Verification: verified at capture; the analyzer endpoint is never exported`));
  out.push("");

  out.push(line("## Coverage"));
  out.push(line(`- Books ${report.coverage.books} · sources ${report.coverage.sources} · items ${report.coverage.items} · source bytes ${report.coverage.sourceBytes}`));
  for (const source of report.sources) {
    if (source.kind === "chapter") {
      out.push(line(`- Chapter: ${safe(source.title)} in ${safe(source.bookTitle)} · position ${source.position} · saved version ${source.version} · hash ${shortHash(source.hash)}`));
    } else {
      out.push(line(`- Story Bible: ${safe(source.label)} in ${safe(source.bookTitle)} · saved file hash ${shortHash(source.containingFileHash)}`));
    }
  }
  out.push("");

  out.push(line("## Findings"));
  if (report.findings.length === 0) out.push(line("No findings were recorded for this run."));
  report.findings.forEach((finding, index) => {
    out.push("");
    out.push(line(`### ${index + 1}. ${safe(finding.claim)} · ${safe(finding.category)} · ${safe(finding.findingId)}`));
    out.push(line(`Rule: ${safe(finding.readerId)} version ${finding.readerVersion} · evidence state ${finding.evidenceState}`));
    out.push(line(safe(finding.interpretation)));
    for (const entry of finding.evidence) {
      const source = report.sources.find((item) => item.sourceId === entry.citation.sourceId);
      const identity = entry.citation.kind === "chapter" ? entry.citation.identity : null;
      const revision = identity ? `saved version ${identity.version} · hash ${shortHash(identity.hash)}` : "Story Bible value";
      const origin = source?.kind === "chapter" ? `Chapter ${safe(source.title)}` : source?.kind === "story-bible" ? `Story Bible ${safe(source.label)}` : "Selected source";
      out.push(line(`- ${safe(entry.label)} · ${origin} · ${revision} · offsets ${entry.citation.start}–${entry.citation.end}`));
      out.push(line(safeQuotation(entry.citation.quote)));
    }
    if (finding.invalidEvidence.length > 0) {
      out.push(line(`- Evidence withheld: ${finding.invalidEvidence.length} (${finding.invalidEvidence.map((item) => safe(item.reason)).join(", ")})`));
    }
    const feedback = byId.get(finding.findingId);
    if (feedback) {
      const note = [...feedback.events].reverse().find((event) => event.note !== undefined)?.note;
      out.push(line(`- Author state: ${safe(feedback.state)} · updated ${feedback.updatedAt}`));
      if (note !== undefined) out.push(line(`  - Latest note: ${safe(note)}`));
    }
  });

  const text = out.join("");
  if (encoder.encode(text).byteLength > REVIEW_MARKDOWN_LIMIT_BYTES) {
    refusal("The export would exceed the safe size limit. Nothing was exported.");
  }
  return text;
}

function freshnessCopy(freshness: ReviewMarkdownFreshness): string {
  if (freshness.status === "current") return "current at export";
  if (freshness.status === "unavailable") return "unavailable here; quotations were verified at capture";
  const changes = freshness.changes.length > 0 ? ` (${freshness.changes.map(safe).join(", ")})` : "";
  return `stale; the saved source changed${changes}`;
}
