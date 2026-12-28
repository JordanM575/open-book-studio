import { LibraryError } from "./library/errors";
import { matterPlan, readMatter, sectionName, type MatterPlan } from "./matter";
import type { BookDetail } from "./schema";

/**
 * What goes around the chapters in every export (spec 035, D-169). Matter the studio cannot read
 * stops the export rather than being left out of it.
 */
export function exportPlan(detail: BookDetail): MatterPlan {
  const { matter, issue } = readMatter(detail.book);
  if (issue) {
    throw new LibraryError(
      "format",
      `The front and back matter in book.json could not be read, so nothing was exported. Correct the file, then export again. (${issue})`
    );
  }
  return matterPlan(detail.book, matter);
}

/** What the author reads when an export is refused because some chapter files could not be read. */
export const UNREADABLE_CHAPTERS_EXPORT_MESSAGE =
  "The manuscript was not exported because some chapter files could not be read. Reopen the book and review the affected files.";

/**
 * A manuscript export is a statement that this is the book. When some chapter files could not be read
 * the readable chapters are only a subset, so every manuscript export refuses before it asks for a
 * destination, builds a file or writes anything, rather than hand over a book with chapters missing.
 */
export function assertNoUnreadableChapters(detail: BookDetail): void {
  if (detail.chapterReadIssues.length > 0) throw new LibraryError("format", UNREADABLE_CHAPTERS_EXPORT_MESSAGE);
}

/**
 * Builds a Markdown manuscript from the book's files.
 *
 * The Markdown body is already the source of truth, so chapters join in reading order under
 * their own headings with their text unchanged, one blank line between blocks. Front matter comes
 * before them and back matter after, each section under its heading, or its kind when it has
 * none. Nothing is written to the library.
 */
export function buildMarkdown(detail: BookDetail): string {
  const { book, chapters } = detail;
  const plan = exportPlan(detail);
  const blocks: string[] = [];
  const add = (heading: string, content: string): void => {
    blocks.push(`## ${heading}`);
    const body = content.replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd();
    if (body) blocks.push(body);
  };
  if (plan.titlePage) {
    if (book.title.trim()) blocks.push(`# ${book.title.trim()}`);
    if (plan.subtitle) blocks.push(`_${plan.subtitle}_`);
    if (plan.author) blocks.push(plan.author);
  }
  for (const section of plan.front) add(sectionName(section), section.text);
  const ordered = [...chapters].sort((a, b) => a.order - b.order);
  for (const chapter of ordered) add(chapter.title || `Chapter ${chapter.order}`, chapter.content);
  for (const section of plan.back) add(sectionName(section), section.text);
  return `${blocks.join("\n\n")}\n`;
}

/**
 * Encode a complete saved projection for an authorized manuscript sink.
 * This does not read a library, choose a destination or grant host authority.
 * The caller must obtain the projection from the current checked LibraryService.
 */
export function encodeMarkdownManuscript(detail: BookDetail): Uint8Array {
  assertNoUnreadableChapters(detail);
  return new TextEncoder().encode(buildMarkdown(detail));
}
