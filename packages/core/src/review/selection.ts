import { z } from "zod";
import type { BookDetail } from "../schema";
import {
  assertReviewData, bookIdSchema, chapterIdSchema, freeze, requireContract, REVIEW_LIMITS, spanSchema,
  timestampSchema, type Immutable, type Span
} from "./contract";
import { captureChapterSource, type ChapterSource } from "./sources";

/**
 * The renderer's explicit saved-chapter selection. It names no host path, quote, label or source
 * alias: chapter identity and exact half-open UTF-16 ranges are the whole input.
 */
const readerSelectionChapterSchema = z.strictObject({
  chapterId: chapterIdSchema,
  ranges: z.array(spanSchema).min(1).max(REVIEW_LIMITS.items * 4)
});

export const readerSelectionRequestSchema = z.strictObject({
  bookId: bookIdSchema,
  chapters: z.array(readerSelectionChapterSchema).min(1).max(REVIEW_LIMITS.items)
});
export type ReaderSelectionRequest = Immutable<z.infer<typeof readerSelectionRequestSchema>>;

/**
 * The renderer's explicit multi-book saved-chapter selection. Each book entry reuses the
 * single-book chapter-entry shape; every level is strict so unknown fields refuse at parse.
 */
export const multiBookReaderSelectionRequestSchema = z.strictObject({
  books: z.array(z.strictObject({
    bookId: bookIdSchema,
    chapters: z.array(readerSelectionChapterSchema).min(1).max(REVIEW_LIMITS.items)
  })).min(1).max(REVIEW_LIMITS.books)
});
export type MultiBookReaderSelectionRequest = Immutable<z.infer<typeof multiBookReaderSelectionRequestSchema>>;

/** A captured selection. The service assigns `sourceId`; the renderer never chooses one. */
export interface ReaderSelectionChapter {
  readonly chapterId: string;
  readonly sourceId: string;
  readonly ranges: readonly Span[];
}
export interface ReaderSelection {
  readonly bookId: string;
  readonly chapters: readonly ReaderSelectionChapter[];
}
export interface CapturedReaderSelection {
  readonly selection: ReaderSelection;
  readonly sources: readonly ChapterSource[];
}
export interface CapturedMultiBookReaderSelection {
  readonly selections: readonly ReaderSelection[];
  readonly sources: readonly ChapterSource[];
}

const capturedAtSchema = timestampSchema;

/**
 * Resolves only the explicitly named saved chapters of one already-read book. It never promotes a
 * chapter read issue, searches by title/path/quote, or bridges an unselected gap. Overlapping and
 * adjacent ranges merge through the existing saved-source capture; a selection that does not resolve
 * to exactly one readable chapter refuses whole.
 */
export function captureReaderSelection(input: {
  selection: unknown;
  book: BookDetail;
  capturedAt: string;
}): CapturedReaderSelection {
  assertReviewData(input);
  const selection = readerSelectionRequestSchema.parse(input.selection);
  const capturedAt = capturedAtSchema.parse(input.capturedAt);
  const book = input.book;
  requireContract(book.book.id === selection.bookId, "selection-book-mismatch");
  requireContract(new Set(selection.chapters.map((chapter) => chapter.chapterId)).size === selection.chapters.length,
    "duplicate-selected-chapter");

  const chapters: ReaderSelectionChapter[] = [];
  const sources: ChapterSource[] = [];
  for (const selected of selection.chapters) {
    const matches = book.chapters.filter((chapter) => chapter.id === selected.chapterId);
    const chapter = matches[0];
    requireContract(matches.length === 1 && chapter, matches.length === 0 ? "missing-selected-chapter" : "ambiguous-selected-chapter");
    const sourceId = `chapter:${chapter.id}`;
    const source = captureChapterSource({
      sourceId,
      saved: { bookId: book.book.id, chapterId: chapter.id, version: chapter.version, hash: chapter.hash, body: chapter.content },
      bookTitle: book.book.title,
      title: chapter.title,
      position: chapter.order,
      capturedAt,
      ranges: selected.ranges
    });
    sources.push(source);
    chapters.push({ chapterId: chapter.id, sourceId, ranges: source.segments.map(({ start, end }) => ({ start, end })) });
  }
  const items = sources.reduce((total, source) => total + source.segments.length, 0);
  requireContract(items <= REVIEW_LIMITS.items, "source-item-limit");
  return freeze({
    selection: { bookId: selection.bookId, chapters },
    sources
  });
}

/**
 * Resolves only the explicitly named saved chapters of already-read books, in request order.
 * Source ids are namespaced `chapter:<bookId>:<chapterId>` so identical chapter ids in different
 * books never collide. A supplied detail that no book entry requests is ignored, never selected.
 * Any refusal throws a whole-request `ReviewContractError` and no partial result escapes; the
 * first violation wins in this order: schema parse, duplicate requested book, then per requested
 * book in request order (missing/ambiguous detail, duplicate chapter, missing/ambiguous chapter),
 * then the cross-book merged-segment total.
 */
export function captureMultiBookReaderSelection(input: {
  selection: unknown;
  books: readonly BookDetail[];
  capturedAt: string;
}): CapturedMultiBookReaderSelection {
  assertReviewData(input);
  const selection = multiBookReaderSelectionRequestSchema.parse(input.selection);
  const capturedAt = capturedAtSchema.parse(input.capturedAt);
  const books = input.books;
  requireContract(new Set(selection.books.map((book) => book.bookId)).size === selection.books.length,
    "duplicate-selected-book");

  const selections: ReaderSelection[] = [];
  const sources: ChapterSource[] = [];
  for (const requested of selection.books) {
    const matches = books.filter((detail) => detail.book.id === requested.bookId);
    const detail = matches[0];
    requireContract(matches.length === 1 && detail, matches.length === 0 ? "missing-selected-book" : "ambiguous-selected-book");
    requireContract(new Set(requested.chapters.map((chapter) => chapter.chapterId)).size === requested.chapters.length,
      "duplicate-selected-chapter");
    const chapters: ReaderSelectionChapter[] = [];
    for (const selected of requested.chapters) {
      const chapterMatches = detail.chapters.filter((chapter) => chapter.id === selected.chapterId);
      const chapter = chapterMatches[0];
      requireContract(chapterMatches.length === 1 && chapter,
        chapterMatches.length === 0 ? "missing-selected-chapter" : "ambiguous-selected-chapter");
      const sourceId = `chapter:${detail.book.id}:${chapter.id}`;
      const source = captureChapterSource({
        sourceId,
        saved: { bookId: detail.book.id, chapterId: chapter.id, version: chapter.version, hash: chapter.hash, body: chapter.content },
        bookTitle: detail.book.title,
        title: chapter.title,
        position: chapter.order,
        capturedAt,
        ranges: selected.ranges
      });
      sources.push(source);
      chapters.push({ chapterId: chapter.id, sourceId, ranges: source.segments.map(({ start, end }) => ({ start, end })) });
    }
    selections.push({ bookId: requested.bookId, chapters });
  }
  const items = sources.reduce((total, source) => total + source.segments.length, 0);
  requireContract(items <= REVIEW_LIMITS.items, "source-item-limit");
  return freeze({ selections, sources });
}
