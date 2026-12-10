import { describe, expect, test } from "bun:test";
import { LibraryService } from "../src/library/service";
import { chapterPath } from "../src/library/paths";
import { analyzeReviewCoverage, reviewSourceSnapshotFromBookDetail } from "../src/review";
import { InMemoryLibraryPort } from "./support/in-memory-port";
import { snapshotLibraryFiles } from "./support/library-snapshot";

/**
 * Damaged-file isolation at the library-open path (spec 012 T008). A
 * truncated or malformed chapter file fails alone: the rest of the book stays
 * readable, the affected file is reported with a stable reason, and the book
 * keeps working.
 */

async function openLibrary() {
  const port = new InMemoryLibraryPort();
  const service = await LibraryService.open({ storage: port, runtime: port });
  return { port, service };
}

function bytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

/** Bytes that are not valid UTF-8: continuation, paren, continuation. */
const INVALID_UTF8 = [0x20, 0xe2, 0x28, 0xa1] as const;

/** Replace a chapter's file with the same bytes followed by invalid UTF-8. */
async function corruptChapterFile(
  port: InMemoryLibraryPort,
  bookId: string,
  path: string
): Promise<Uint8Array> {
  const current = await port.readFile(chapterPath(bookId, path));
  if (!current) throw new Error(`Missing chapter file ${path}`);
  const invalid = new Uint8Array([...current.bytes, ...INVALID_UTF8]);
  const result = await port.commitFile(chapterPath(bookId, path), invalid, { kind: "sha256", value: current.sha256 });
  expect(result.status).toBe("written");
  return invalid;
}

describe("damaged-file isolation", () => {
  test("malformed chapter files fail alone and are reported per file", async () => {
    const { port, service } = await openLibrary();
    const book = await service.createBook({ title: "Isolation" });
    const good = await service.createChapter(book.id, { title: "Kept", content: "Kept line.\n" });

    // Front matter that is not valid YAML, fenced and closed.
    await port.commitFile(
      chapterPath(book.id, "0002-broken.md"),
      bytes(`---\ntitle: [unclosed\norder: 2\n---\n\nBody that never parses.\n`),
      { kind: "absent" }
    );
    // Front matter that parses but violates the chapter schema.
    await port.commitFile(
      chapterPath(book.id, "0003-wrong.md"),
      bytes(`---\nid: ch_damaged000001\ntitle: Wrong\norder: "third"\nversion: 1\ncreatedAt: 2026-11-03T00:00:00.000Z\nupdatedAt: 2026-11-03T00:00:00.000Z\n---\n\nBody with a bad order.\n`),
      { kind: "absent" }
    );

    const detail = await service.readBook(book.id);
    expect(detail.chapters.map((chapter) => chapter.id)).toEqual([good.id]);
    expect(detail.chapterReadIssues).toEqual([
      { fileName: "0002-broken.md", order: 2, reason: "invalid-format" },
      { fileName: "0003-wrong.md", order: 3, reason: "invalid-format" }
    ]);

    // The book still lists, and its healthy chapters still save.
    expect((await service.listBooks()).map((summary) => summary.id)).toContain(book.id);
    const saved = await service.saveChapter(book.id, good.id, "Kept line.\nMore.\n", {
      baseVersion: good.version,
      baseHash: good.hash
    });
    expect(saved.status).toBe("saved");
  });

  test("a file without front matter stays readable prose, not an issue", async () => {
    const { port, service } = await openLibrary();
    const book = await service.createBook({ title: "Pasted" });
    // An author-pasted file, truncated or never fenced: prose, not a failure.
    await port.commitFile(chapterPath(book.id, "notes.md"), bytes("Just pasted prose.\n"), { kind: "absent" });

    const detail = await service.readBook(book.id);
    expect(detail.chapterReadIssues).toEqual([]);
    expect(detail.chapters.map((chapter) => chapter.content)).toEqual(["Just pasted prose.\n"]);
  });

  test("invalid saved UTF-8 becomes one read issue and never replacement-text chapter", async () => {
    const { port, service } = await openLibrary();
    const book = await service.createBook({ title: "Malformed saved UTF-8" });
    const good = await service.createChapter(book.id, { title: "Kept", content: "Kept line.\n" });
    const broken = await service.createChapter(book.id, { title: "Broken", content: "Alpha beta gamma\n" });
    await corruptChapterFile(port, book.id, broken.path);
    // A literal U+FFFD is valid UTF-8 author text and must remain countable.
    const literal = await service.createChapter(book.id, { title: "Literal", content: "Literal \uFFFD stays.\n" });

    const before = await snapshotLibraryFiles(port);
    const detail = await service.readBook(book.id);

    expect(detail.chapters.map(({ id, path, content, version, hash, wordCount }) => ({ id, path, content, version, hash, wordCount }))).toEqual([
      { id: good.id, path: good.path, content: good.content, version: good.version, hash: good.hash, wordCount: good.wordCount },
      { id: literal.id, path: literal.path, content: literal.content, version: literal.version, hash: literal.hash, wordCount: literal.wordCount }
    ]);
    expect(detail.chapters.some((chapter) => chapter.id === broken.id || chapter.content.includes("Alpha"))).toBe(false);
    // The malformed file's bytes are replaced with U+FFFD by a non-fatal decoder; strict reading must not admit it.
    expect(detail.chapters.filter((chapter) => chapter.content.includes("beta"))).toEqual([]);
    expect(detail.chapterReadIssues).toEqual([
      { fileName: broken.path, order: 2, reason: "invalid-format" }
    ]);
    expect(literal.content).toContain("\uFFFD");
    expect(await snapshotLibraryFiles(port)).toEqual(before);
  });

  test("strict roster reads still accept BOM-prefixed UTF-8, literal replacement characters and parsed chapters", async () => {
    const { port, service } = await openLibrary();
    const book = await service.createBook({ title: "Encoding controls" });
    const ordinary = await service.createChapter(book.id, { title: "Ordinary", content: "Ordinary body stays.\n" });
    const literal = await service.createChapter(book.id, { title: "Literal", content: "Literal \uFFFD stays here.\n" });
    const bom = await service.createChapter(book.id, { title: "Bom", content: "Bom body.\n" });
    const bomPath = chapterPath(book.id, bom.path);
    const bomSnapshot = await port.readFile(bomPath);
    if (!bomSnapshot) throw new Error("Missing BOM fixture file");
    const prefixed = new Uint8Array([0xef, 0xbb, 0xbf, ...bomSnapshot.bytes]);
    expect((await port.commitFile(bomPath, prefixed, { kind: "sha256", value: bomSnapshot.sha256 })).status).toBe("written");
    // Valid UTF-8 with broken YAML still fails on the unchanged parser path.
    await port.commitFile(
      chapterPath(book.id, "0004-broken.md"),
      bytes("---\ntitle: [unclosed\norder: 4\n---\n\nBody.\n"),
      { kind: "absent" }
    );

    const detail = await service.readBook(book.id);
    expect(detail.chapters.map(({ id, content, version, wordCount }) => ({ id, content, version, wordCount }))).toEqual([
      { id: ordinary.id, content: ordinary.content, version: ordinary.version, wordCount: ordinary.wordCount },
      { id: literal.id, content: literal.content, version: literal.version, wordCount: literal.wordCount },
      { id: bom.id, content: bom.content, version: bom.version, wordCount: bom.wordCount }
    ]);
    expect(detail.chapters[1]?.content).toContain("\uFFFD");
    expect(detail.chapters[2]?.hash).toBe((await port.readFile(bomPath))?.sha256);
    expect(detail.chapterReadIssues).toEqual([
      { fileName: "0004-broken.md", order: 4, reason: "invalid-format" }
    ]);
  });

  test("an all-malformed book has no chapters, one issue per file and failed coverage", async () => {
    const { port, service } = await openLibrary();
    const book = await service.createBook({ title: "All malformed" });
    const first = await service.createChapter(book.id, { title: "First", content: "First body.\n" });
    const second = await service.createChapter(book.id, { title: "Second", content: "Second body.\n" });
    await corruptChapterFile(port, book.id, first.path);
    await corruptChapterFile(port, book.id, second.path);

    const before = await snapshotLibraryFiles(port);
    const detail = await service.readBook(book.id);
    const snapshot = reviewSourceSnapshotFromBookDetail(detail, "2026-12-10T00:00:00.000Z");
    const analysis = analyzeReviewCoverage(snapshot);

    expect(detail.chapters).toEqual([]);
    expect(detail.chapterReadIssues).toEqual([
      { fileName: first.path, order: 1, reason: "invalid-format" },
      { fileName: second.path, order: 2, reason: "invalid-format" }
    ]);
    expect(analysis.status).toBe("failed");
    expect(analysis.findings).toEqual([]);
    expect(analysis.coverage.chapters.map((entry) => entry.status)).toEqual(["skipped", "skipped"]);
    expect(await snapshotLibraryFiles(port)).toEqual(before);
  });

  test("createChapter reuses the order of a malformed highest file (bounded residual)", async () => {
    const { port, service } = await openLibrary();
    const book = await service.createBook({ title: "Order residual" });
    const first = await service.createChapter(book.id, { title: "First", content: "First body.\n" });
    const malformed = await service.createChapter(book.id, { title: "Second", content: "Second body.\n" });
    const malformedBytes = await corruptChapterFile(port, book.id, malformed.path);
    expect((await service.readBook(book.id)).chapterReadIssues).toEqual([
      { fileName: malformed.path, order: 2, reason: "invalid-format" }
    ]);

    const added = await service.createChapter(book.id, { title: "Added" });

    // The strict read no longer sees order 2, so the add reuses it beside the skipped file.
    expect({ order: added.order, path: added.path }).toEqual({ order: 2, path: "0002-added.md" });
    expect((await service.readBook(book.id)).chapters.map(({ id, order }) => ({ id, order }))).toEqual([
      { id: first.id, order: 1 },
      { id: added.id, order: 2 }
    ]);
    expect((await port.readFile(chapterPath(book.id, malformed.path)))?.bytes).toEqual(malformedBytes);
  });
});
