import type { BookDetail } from "../schema";
import { freeze, validSpan } from "./contract";
import type { CitationNavigation } from "./findings";
import type { ReviewReport } from "./record-format";
import { sameSavedIdentity, savedEditorSchema, type SavedIdentity } from "./sources";
import { citationSchema } from "./wire-schema";

/**
 * Prove one retained citation against one fresh saved read, then hand it to the existing editor
 * seam. The saved record is the authority for book/chapter/version/hash/source/start/end/quote; this
 * function never searches by title, order, nearest text or quote. Bodies are absent from the record,
 * so the exact quote can only be confirmed here, against the current saved chapter.
 */
export function savedCitationNavigation(input: {
  report: ReviewReport;
  findingId: string;
  evidenceIndex: number;
  /** The book the panel and editor are showing. A citation in another book is refused, not read. */
  openBookId: string;
  /** One fresh, read-only `books.open` result. */
  current: BookDetail;
  /** The actual editor fact when the host already holds it; a wrong or dirty one is stale. */
  editor?: { clean: boolean; identity: SavedIdentity };
}): CitationNavigation {
  const findings = Array.isArray(input.report?.findings) ? input.report.findings : [];
  const finding = findings.find((item) => item?.findingId === input.findingId);
  const evidence = finding && Array.isArray(finding.evidence) ? finding.evidence[input.evidenceIndex] : undefined;
  if (!finding || !Number.isInteger(input.evidenceIndex) || input.evidenceIndex < 0 || !evidence) {
    return { status: "unavailable", reason: "shape" };
  }
  const parsed = citationSchema.safeParse(evidence.citation);
  if (!parsed.success) return { status: "unavailable", reason: "shape" };
  const citation = parsed.data;

  const sources = Array.isArray(input.report?.sources) ? input.report.sources : [];
  const matches = sources.filter((source) => source?.sourceId === citation.sourceId);
  const source = matches.length === 1 ? matches[0] : undefined;
  if (!source || source.kind !== citation.kind) return { status: "unavailable", reason: "source" };
  // Story Bible evidence stays readable but has no editor navigation in this slice.
  if (source.kind !== "chapter") return { status: "unavailable", reason: "kind" };

  if (citation.kind !== "chapter") return { status: "unavailable", reason: "kind" };
  if (source.bookId !== citation.identity.bookId || source.bookId !== input.openBookId) {
    return { status: "unavailable", reason: "source" };
  }
  const captured: SavedIdentity = {
    bookId: source.bookId, chapterId: source.chapterId, version: source.version, hash: source.hash
  };
  if (!sameSavedIdentity(captured, citation.identity)) return { status: "unavailable", reason: "revision" };
  if (citation.end <= citation.start || citation.end > source.bodyLength) {
    return { status: "unavailable", reason: "range" };
  }
  if (citation.quote.length !== citation.end - citation.start) return { status: "unavailable", reason: "quote" };
  if (!source.segments.some((segment) => citation.start >= segment.start && citation.end <= segment.end)) {
    return { status: "unavailable", reason: "range" };
  }

  const chapters = input.current && Array.isArray(input.current.chapters) ? input.current.chapters : [];
  const found = chapters.filter((chapter) => chapter?.id === source.chapterId);
  if (found.length === 0) return { status: "unavailable", reason: "missing" };
  if (found.length > 1) return { status: "unavailable", reason: "ambiguous" };
  const chapter = found[0];
  if (!chapter) return { status: "unavailable", reason: "missing" };
  if (chapter.version !== source.version || chapter.hash !== source.hash) {
    return { status: "stale", reason: "stale" };
  }
  // Identity matched but the bytes disagree: refuse, never relocate to a nearby or similar passage.
  if (!validSpan(chapter.content, citation) || chapter.content.slice(citation.start, citation.end) !== citation.quote) {
    return { status: "unavailable", reason: "quote" };
  }

  if (input.editor !== undefined) {
    const destination = savedEditorSchema.safeParse(input.editor);
    if (!destination.success || destination.data.clean !== true ||
        !sameSavedIdentity(captured, destination.data.identity)) {
      return { status: "stale", reason: "editor" };
    }
  }

  return { status: "ready", evidence: freeze({ citation, label: evidence.label }) };
}
