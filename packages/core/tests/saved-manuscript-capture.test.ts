import { describe, expect, test } from "bun:test";
import { LibraryService } from "../src/library/service";
import { LibraryPortError } from "../src/library/errors";
import { bookFilePath, bookPath, chapterPath, chaptersPath } from "../src/library/paths";
import type { LibraryPath } from "../src/library/port";
import { readMatter } from "../src/matter";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const samePath = (a: LibraryPath, b: LibraryPath) => a.join("/") === b.join("/");

async function fixture() {
  const port = new InMemoryLibraryPort();
  const service = await LibraryService.open({ storage: port, runtime: port });
  const book = await service.createBook({ title: "Synthetic journal" });
  const first = await service.createChapter(book.id, { title: "First", content: "Café 海 🌙" });
  const second = await service.createChapter(book.id, { title: "Second", content: "مرحبا" });
  const record = bookFilePath(book.id);
  const firstPath = chapterPath(book.id, first.path);
  const secondPath = chapterPath(book.id, second.path);
  const matter = {
    titlePage: false,
    author: "Synthetic author",
    sections: [{ id: "mat_synthetic1", kind: "dedication", position: "front", text: "For a test." }]
  };
  const raw = JSON.parse(text((await port.readFile(record))!.bytes));
  await port.commitFile(record, bytes(JSON.stringify({ ...raw, matter, future: { labels: ["private fixture"] } })), { kind: "any" });
  return { port, service, book, first, second, record, firstPath, secondPath };
}

describe("saved manuscript capture on the selected LibraryService (synthetic)", () => {
  test("captures only saved bytes, matter, canonical order and exact hashes; owns and freezes nested records", async () => {
    const { port, service, book, first, second, record, firstPath, secondPath } = await fixture();
    const before = await Promise.all([record, firstPath, secondPath].map((path) => port.readFile(path)));
    const read = port.readFile.bind(port);
    const observations: Array<{ path: string; maxBytes: number | undefined }> = [];
    port.readFile = async (path, options) => {
      observations.push({ path: path.join("/"), maxBytes: options?.maxBytes });
      return read(path, options);
    };
    // Any accidental mutation through the capture owner must fail this test.
    const write = port.commitFile.bind(port);
    port.commitFile = async () => { throw new Error("unexpected write"); };
    const capture = await service.captureSavedManuscript(book.id);
    expect(capture.bookSha256).toBe(before[0]!.sha256);
    expect(capture.detail.book.title).toBe("Synthetic journal");
    expect(readMatter(capture.detail.book).matter).toMatchObject({ titlePage: false, author: "Synthetic author" });
    expect(capture.detail.chapterReadIssues).toEqual([]);
    expect(capture.detail.chapters.map((chapter) => chapter.id)).toEqual([first.id, second.id]);
    expect(capture.detail.chapters.map((chapter) => chapter.hash)).toEqual([before[1]!.sha256, before[2]!.sha256]);
    expect(capture.detail.chapters.map((chapter) => chapter.content)).toEqual([first.content, second.content]);
    const future = capture.detail.book.future as { labels: string[] };
    expect(Object.isFrozen(capture)).toBe(true);
    expect(Object.isFrozen(capture.detail)).toBe(true);
    expect(Object.isFrozen(capture.detail.book)).toBe(true);
    expect(Object.isFrozen(future.labels)).toBe(true);
    expect(Object.isFrozen(capture.detail.chapters)).toBe(true);
    expect(Object.isFrozen(capture.detail.chapters[0])).toBe(true);
    expect(observations).toEqual([
      { path: record.join("/"), maxBytes: 16 * 1024 * 1024 },
      { path: firstPath.join("/"), maxBytes: 16 * 1024 * 1024 },
      { path: secondPath.join("/"), maxBytes: 16 * 1024 * 1024 },
      { path: record.join("/"), maxBytes: 16 * 1024 * 1024 },
      { path: firstPath.join("/"), maxBytes: before[1]!.bytes.byteLength },
      { path: secondPath.join("/"), maxBytes: before[2]!.bytes.byteLength }
    ]);
    expect(await Promise.all([record, firstPath, secondPath].map((path) => read(path)))).toEqual(before);
    port.commitFile = write;
    await service.updateBook(book.id, { title: "Later edit" });
    expect(capture.detail.book.title).toBe("Synthetic journal");
    expect((await service.readBook(book.id)).book.title).toBe("Later edit");
  });

  test("captures a genuinely empty saved chapter directory, but not a port without inspection", async () => {
    const port = new InMemoryLibraryPort();
    const service = await LibraryService.open({ storage: port, runtime: port });
    const book = await service.createBook({ title: "Empty synthetic book" });
    expect((await service.captureSavedManuscript(book.id)).detail.chapters).toEqual([]);
    Object.defineProperty(port, "inspectDirectory", { value: undefined });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("complete saved chapter set");
  });

  test("refuses malformed matter, substituted identity and invalid UTF-8 instead of partial output", async () => {
    const { port, service, book, record, firstPath } = await fixture();
    const original = (await port.readFile(record))!.bytes;
    const raw = JSON.parse(text(original));
    await port.commitFile(record, bytes(JSON.stringify({ ...raw, matter: { titlePage: "wrong" } })), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("front and back matter");
    await port.commitFile(record, bytes(JSON.stringify({ ...raw, id: "book_substitute1" })), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("identity does not match");
    const { schemaVersion: _version, ...missingVersion } = raw;
    await port.commitFile(record, bytes(JSON.stringify(missingVersion)), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("book schema is invalid");
    await port.commitFile(record, original, { kind: "any" });
    await port.commitFile(firstPath, new Uint8Array([0xff]), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("could not be read");
  });

  test("refuses ambiguous duplicate raw keys and bounded structure even when JSON.parse would discard it", async () => {
    const { port, service, book, record } = await fixture();
    const original = text((await port.readFile(record))!.bytes);
    const ambiguous = `{"\\u0069d":"book_substitute1",${original.slice(1)}`;
    await port.commitFile(record, bytes(ambiguous), { kind: "any" });
    const before = await port.readFile(record);
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("could not be read");
    expect(await port.readFile(record)).toEqual(before);
    const deep = `{"future":${"[".repeat(40)}0${"]".repeat(40)},${original.slice(1)}`;
    await port.commitFile(record, bytes(deep), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("collection limit");
    const wide = `{"future":[${Array(20_001).fill("0").join(",")}],${original.slice(1)}`;
    await port.commitFile(record, bytes(wide), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("collection limit");
  });

  test("uses quiet bounded recognized chapter headers but preserves ordinary plain Markdown fallback", async () => {
    const { port, service, book, firstPath } = await fixture();
    const original = text((await port.readFile(firstPath))!.bytes);
    for (const invalid of ["id: ch_substitute1", "unknown: !unsupported synthetic"]) {
      await port.commitFile(firstPath, bytes(original.replace("---\n", `---\n${invalid}\n`)), { kind: "any" });
      await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("could not be read");
    }
    const nested = `unknown: ${"[".repeat(40)}0${"]".repeat(40)}`;
    await port.commitFile(firstPath, bytes(original.replace("---\n", `---\n${nested}\n`)), { kind: "any" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("collection limit");
    await port.commitFile(firstPath, bytes("\r\nPlain synthetic Markdown.\r\n\r\n"), { kind: "any" });
    const saved = (await port.readFile(firstPath))!;
    const detail = await service.readBook(book.id);
    const capture = await service.captureSavedManuscript(book.id);
    expect(capture.detail.chapters[0]?.id).toBe(detail.chapters[0]?.id);
    expect(capture.detail.chapters[0]?.content).toBe("Plain synthetic Markdown.\n");
    expect(capture.detail.chapters[0]?.hash).toBe(saved.sha256);
  });

  test("refuses repeated chapter identity rather than silently choosing a ranked copy", async () => {
    const { port, service, book, firstPath } = await fixture();
    const original = (await port.readFile(firstPath))!.bytes;
    await port.commitFile(chapterPath(book.id, "0003-copy.md"), original, { kind: "absent" });
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("invalid or repeated identity");
  });

  test("refuses unsupported/placeholder entries and inspection/list mismatches", async () => {
    const { port, service, book } = await fixture();
    const inspect = port.inspectDirectory.bind(port);
    port.inspectDirectory = async (path) => {
      const entries = await inspect(path);
      return samePath(path, chaptersPath(book.id)) ? [...entries, { name: ".third.md.icloud", kind: "unsupported" }] : entries;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("complete saved chapter set");
    port.inspectDirectory = async (path) => {
      const entries = await inspect(path);
      return samePath(path, chaptersPath(book.id)) ? [...entries, { name: "0003-hidden.md", kind: "file" }] : entries;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("complete saved chapter set");
    port.inspectDirectory = async (path) => {
      const entries = await inspect(path);
      return samePath(path, bookPath(book.id)) ? entries.filter((entry) => entry.name !== "chapters") : entries;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("complete saved chapter set");
  });

  test("refuses a changed chapter at the closing observation without retrying or overwriting it", async () => {
    const { port, service, book, firstPath } = await fixture();
    const read = port.readFile.bind(port);
    let count = 0;
    port.readFile = async (path, options) => {
      const snapshot = await read(path, options);
      if (samePath(path, firstPath) && ++count === 1 && snapshot) {
        const replacement = bytes(text(snapshot.bytes).replace("Café", "Tafé"));
        await port.commitFile(path, replacement, { kind: "sha256", value: snapshot.sha256 });
      }
      return snapshot;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("changed during collection");
    expect(count).toBe(2);
    expect(text((await read(firstPath))!.bytes)).toContain("Tafé");
  });

  test("refuses new chapter membership during collection and a failed bounded read", async () => {
    const { port, service, book, firstPath, secondPath } = await fixture();
    const read = port.readFile.bind(port);
    let inserted = false;
    port.readFile = async (path, options) => {
      const snapshot = await read(path, options);
      if (samePath(path, secondPath) && !inserted && snapshot) {
        inserted = true;
        await port.commitFile(chapterPath(book.id, "0003-new.md"), snapshot.bytes, { kind: "absent" });
      }
      return snapshot;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("changed during collection");
    await port.removeFile(chapterPath(book.id, "0003-new.md"));
    port.readFile = async (path, options) => {
      if (samePath(path, firstPath)) {
        expect(options?.maxBytes).toBe(16 * 1024 * 1024);
        throw new LibraryPortError("too-large", "private fixture failure");
      }
      return read(path, options);
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("collection limit");
  });

  test("refuses membership changed during the last closing file read", async () => {
    const { port, service, book, secondPath } = await fixture();
    const read = port.readFile.bind(port);
    let count = 0;
    port.readFile = async (path, options) => {
      const snapshot = await read(path, options);
      if (samePath(path, secondPath) && ++count === 2 && snapshot) {
        await port.commitFile(chapterPath(book.id, "0003-late.md"), snapshot.bytes, { kind: "absent" });
      }
      return snapshot;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("changed during collection");
    expect(count).toBe(2);
  });

  test("refuses a snapshot whose claimed digest disagrees with its exact bytes", async () => {
    const { port, service, book, record } = await fixture();
    const read = port.readFile.bind(port);
    port.readFile = async (path, options) => {
      const snapshot = await read(path, options);
      return snapshot && samePath(path, record) ? { ...snapshot, sha256: "0".repeat(64) } : snapshot;
    };
    await expect(service.captureSavedManuscript(book.id)).rejects.toThrow("could not be read");
  });
});
