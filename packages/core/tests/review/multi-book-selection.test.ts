import { describe, expect, test } from "bun:test";
import type { BookDetail, BookMeta } from "../../src/schema";
import { buildReviewEnvelope, reviewToolNameSchema } from "../../src/review/envelope";
import { captureMultiBookReaderSelection, captureReaderSelection } from "../../src/review/selection";

const stamp = "2026-11-07T12:00:00Z";
const hashA = "a".repeat(64);
const hashB = "b".repeat(64);

function chapter(id: string, content: string, overrides: Partial<BookDetail["chapters"][number]> = {}): BookDetail["chapters"][number] {
  return {
    id, title: `Chapter ${id.slice(-1)}`, order: 1, arc: "middle", purpose: "", synopsis: "", notes: "",
    isPrologue: false, color: null, version: 3, createdAt: stamp, updatedAt: stamp,
    content, path: `${id}.md`, wordCount: content.trim().split(/\s+/).filter(Boolean).length, hash: hashA, ...overrides
  };
}

function detail(bookId: string, title: string, chapters: BookDetail["chapters"]): BookDetail {
  return {
    book: { id: bookId, title } as BookMeta,
    chapters,
    chapterReadIssues: []
  };
}

const bookA = () => detail("book_aaaaaa", "First synthetic book", [
  chapter("ch_123456", "ALPHA_BEFORE\nAlpha selected.\nALPHA_AFTER", { version: 3, hash: hashA })
]);
const bookB = () => detail("book_bbbbbb", "Second synthetic book", [
  chapter("ch_123456", "BETA_BEFORE\nBeta selected.\nBETA_AFTER", { version: 7, hash: hashB, order: 2, title: "Beta chapter" })
]);
const bookById = (bookId: string) => detail(bookId, `Synthetic ${bookId}`, [
  chapter("ch_123456", "BODY_BEFORE\nSelected.\nBODY_AFTER")
]);

function select(selection: unknown, books: readonly BookDetail[]) {
  return captureMultiBookReaderSelection({ selection, books, capturedAt: stamp });
}

describe("explicit multi-book saved-chapter selection", () => {
  test("same chapter id in two books resolves to distinct namespaced sources in request order", () => {
    const bodyA = "ALPHA_BEFORE\nAlpha selected.\nALPHA_AFTER";
    const bodyB = "BETA_BEFORE\nBeta selected.\nBETA_AFTER";
    const result = select({
      books: [
        { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: [{ start: bodyB.indexOf("Beta"), end: bodyB.indexOf("\nBETA_AFTER") }] }] },
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: [{ start: bodyA.indexOf("Alpha"), end: bodyA.indexOf("\nALPHA_AFTER") }] }] }
      ]
    }, [bookA(), bookB()]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(result.selections.map((selection) => selection.bookId)).toEqual(["book_bbbbbb", "book_aaaaaa"]);
    expect(result.selections).toEqual([
      { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", sourceId: "chapter:book_bbbbbb:ch_123456", ranges: [{ start: 12, end: 26 }] }] },
      { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", sourceId: "chapter:book_aaaaaa:ch_123456", ranges: [{ start: 13, end: 28 }] }] }
    ]);
    const first = result.sources[0];
    const second = result.sources[1];
    if (first?.kind !== "chapter" || second?.kind !== "chapter") throw new Error("Missing chapter sources");
    expect(first.sourceId).toBe("chapter:book_bbbbbb:ch_123456");
    expect(second.sourceId).toBe("chapter:book_aaaaaa:ch_123456");
    expect(first.identity).toEqual({ bookId: "book_bbbbbb", chapterId: "ch_123456", version: 7, hash: hashB });
    expect(second.identity).toEqual({ bookId: "book_aaaaaa", chapterId: "ch_123456", version: 3, hash: hashA });
    expect(first.bookTitle).toBe("Second synthetic book");
    expect(second.bookTitle).toBe("First synthetic book");
    expect(first.title).toBe("Beta chapter");
    expect(first.segments.map((segment) => segment.text)).toEqual(["Beta selected."]);
    expect(second.segments.map((segment) => segment.text)).toEqual(["Alpha selected."]);
    expect(JSON.stringify(result)).not.toContain("ALPHA_BEFORE");
    expect(JSON.stringify(result)).not.toContain("BETA_AFTER");
  });

  test("per-book segments equal the single-book capture of the same ranges", () => {
    const bodies = { a: "one two three four", b: "red green blue yellow" };
    const rangesA = [{ start: 0, end: 4 }, { start: 3, end: 7 }, { start: 12, end: 15 }];
    const rangesB = [{ start: 0, end: 9 }, { start: 10, end: 14 }];
    const details = [
      detail("book_aaaaaa", "First synthetic book", [chapter("ch_123456", bodies.a)]),
      detail("book_bbbbbb", "Second synthetic book", [chapter("ch_123456", bodies.b, { version: 7, hash: hashB })])
    ];
    const multi = select({
      books: [
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: rangesA }] },
        { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: rangesB }] }
      ]
    }, details);
    const singleA = captureReaderSelection({
      selection: { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: rangesA }] },
      book: details[0] as BookDetail, capturedAt: stamp
    });
    const singleB = captureReaderSelection({
      selection: { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: rangesB }] },
      book: details[1] as BookDetail, capturedAt: stamp
    });
    const multiA = multi.sources[0];
    const multiB = multi.sources[1];
    const onlyA = singleA.sources[0];
    const onlyB = singleB.sources[0];
    if (multiA?.kind !== "chapter" || multiB?.kind !== "chapter" || onlyA?.kind !== "chapter" || onlyB?.kind !== "chapter") {
      throw new Error("Missing chapter sources");
    }
    expect(multiA.segments).toEqual(onlyA.segments);
    expect(multiB.segments).toEqual(onlyB.segments);
    expect(multiA.identity).toEqual(onlyA.identity);
    expect(multiB.identity).toEqual(onlyB.identity);
    expect(multiA.sourceId).toBe("chapter:book_aaaaaa:ch_123456");
    expect(onlyA.sourceId).toBe("chapter:ch_123456");
  });

  test("captured sources compose into one envelope with matching book facts", async () => {
    const result = select({
      books: [
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: [{ start: 13, end: 28 }] }] },
        { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: [{ start: 12, end: 26 }] }] }
      ]
    }, [bookA(), bookB()]);
    const envelope = await buildReviewEnvelope({
      contractVersion: 1, kind: "guided-review", requestId: "request-1", capturedAt: stamp,
      destination: { connectionId: "connection-1", provider: "Synthetic provider", model: "synthetic/model", endpointIdentity: "endpoint-revision-1" },
      environment: { hostId: "synthetic-host", hostSupported: true, connectionAvailable: true, modelSupported: true,
        capabilityRevision: "capability-1", estimatedCostUsd: null, priceAsOf: null, catalogContextTokens: null,
        catalogAsOf: null, contextFit: "unknown" },
      books: [
        { bookId: "book_aaaaaa", title: "First synthetic book", consentSatisfied: true, consentRevision: "consent-1",
          termsRevision: "terms-1", enabledTools: [...reviewToolNameSchema.options] },
        { bookId: "book_bbbbbb", title: "Second synthetic book", consentSatisfied: true, consentRevision: "consent-1",
          termsRevision: "terms-1", enabledTools: [...reviewToolNameSchema.options] }
      ],
      prompt: "Review the selected passages.", profile: null, priorFeedback: [],
      sources: [...result.sources]
    });
    expect(envelope.books.map((book) => book.bookId)).toEqual(["book_aaaaaa", "book_bbbbbb"]);
    expect(envelope.sources.map((source) => source.sourceId)).toEqual([
      "chapter:book_aaaaaa:ch_123456", "chapter:book_bbbbbb:ch_123456"
    ]);
  });

  test("strict shapes refuse an extra book-wrapper field and a fifth book", () => {
    const chapters = [{ chapterId: "ch_123456", ranges: [{ start: 0, end: 2 }] }];
    expect(() => select({
      books: [{ bookId: "book_aaaaaa", chapters, path: "/tmp/other" }]
    }, [bookA()])).toThrow();
    const fiveIds = ["book_aaaaaa", "book_bbbbbb", "book_cccccc", "book_dddddd", "book_eeeeee"];
    const five = fiveIds.map((bookId) => ({ bookId, chapters }));
    expect(() => select({ books: five }, fiveIds.map(bookById))).toThrow("Too big");
  });

  test("duplicate requested books, absent books and duplicate supplied details refuse", () => {
    const chapters = [{ chapterId: "ch_123456", ranges: [{ start: 0, end: 2 }] }];
    expect(() => select({
      books: [{ bookId: "book_aaaaaa", chapters }, { bookId: "book_aaaaaa", chapters }]
    }, [bookA()])).toThrow("duplicate-selected-book");
    expect(() => select({
      books: [{ bookId: "book_aaaaaa", chapters }, { bookId: "book_bbbbbb", chapters }]
    }, [bookA()])).toThrow("missing-selected-book");
    expect(() => select({
      books: [{ bookId: "book_aaaaaa", chapters }]
    }, [bookA(), bookA()])).toThrow("ambiguous-selected-book");
  });

  test("duplicate and missing chapters refuse whole with no partial result", () => {
    const chapters = [{ chapterId: "ch_123456", ranges: [{ start: 0, end: 2 }] }];
    const repeated = { chapterId: "ch_123456", ranges: [{ start: 0, end: 2 }] };
    expect(() => select({
      books: [{ bookId: "book_aaaaaa", chapters: [repeated, repeated] }]
    }, [bookA()])).toThrow("duplicate-selected-chapter");
    let refused: unknown = null;
    try {
      select({
        books: [
          { bookId: "book_aaaaaa", chapters },
          { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_999999", ranges: [{ start: 0, end: 2 }] }] }
        ]
      }, [bookA(), bookB()]);
    } catch (error) { refused = error; }
    expect(String(refused)).toContain("missing-selected-chapter");
    expect(refused).toBeInstanceOf(Error);
  });

  test("a cross-book total of 65 merged segments refuses while 64 pass", () => {
    const body65 = "a ".repeat(65);
    const ranges33 = Array.from({ length: 33 }, (_, index) => ({ start: index * 2, end: index * 2 + 1 }));
    const ranges32 = Array.from({ length: 32 }, (_, index) => ({ start: index * 2, end: index * 2 + 1 }));
    const details = [
      detail("book_aaaaaa", "First synthetic book", [chapter("ch_123456", body65)]),
      detail("book_bbbbbb", "Second synthetic book", [chapter("ch_123456", body65, { hash: hashB })])
    ];
    expect(() => select({
      books: [
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: ranges33 }] },
        { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: ranges32 }] }
      ]
    }, details)).toThrow("source-item-limit");
    const passing = select({
      books: [
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: ranges32 }] },
        { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: ranges32 }] }
      ]
    }, details);
    expect(passing.sources.reduce((total, source) => total + (source.kind === "chapter" ? source.segments.length : 0), 0)).toBe(64);
  });

  test("the first violation in precedence order wins", () => {
    const chapters = [{ chapterId: "ch_123456", ranges: [{ start: 0, end: 2 }] }];
    // Duplicate requested book wins over a missing book later in the request.
    expect(() => select({
      books: [
        { bookId: "book_aaaaaa", chapters },
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_999999", ranges: [{ start: 0, end: 2 }] }] },
        { bookId: "book_bbbbbb", chapters }
      ]
    }, [bookA()])).toThrow("duplicate-selected-book");
    // The first book's missing detail wins over the second book's duplicate chapter.
    const repeated = { chapterId: "ch_123456", ranges: [{ start: 0, end: 2 }] };
    expect(() => select({
      books: [
        { bookId: "book_cccccc", chapters },
        { bookId: "book_aaaaaa", chapters: [repeated, repeated] }
      ]
    }, [bookA()])).toThrow("missing-selected-book");
  });

  test("a supplied detail no book entry requests is ignored", () => {
    const third = detail("book_cccccc", "Third synthetic book", [chapter("ch_123456", "IGNORED_BOOK_BODY")]);
    const result = select({
      books: [
        { bookId: "book_aaaaaa", chapters: [{ chapterId: "ch_123456", ranges: [{ start: 13, end: 28 }] }] },
        { bookId: "book_bbbbbb", chapters: [{ chapterId: "ch_123456", ranges: [{ start: 12, end: 26 }] }] }
      ]
    }, [bookA(), bookB(), third]);
    expect(result.selections.map((selection) => selection.bookId)).toEqual(["book_aaaaaa", "book_bbbbbb"]);
    expect(result.sources).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain("IGNORED_BOOK_BODY");
    expect(JSON.stringify(result)).not.toContain("book_cccccc");
  });
});
