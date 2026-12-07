import { describe, expect, spyOn, test } from "bun:test";
import { LibraryError } from "../src/library/errors";
import { LibraryService } from "../src/library/service";
import { bookFilePath, chapterPath, chaptersPath, conflictsPath, libraryIndexPath, syncJournalPath } from "../src/library/paths";
import { matterHash, NO_MATTER } from "../src/matter";
import { SCHEMA_VERSION } from "../src/schema";
import type { LibraryPath } from "../src/library/path";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const fatalDecoder = new TextDecoder("utf-8", { fatal: true });

class TestPort extends InMemoryLibraryPort {
  unreadable = false;
  override async readFile(path: LibraryPath) {
    if (this.unreadable && path.includes("chapters")) throw new Error("unreadable");
    return super.readFile(path);
  }
}

async function setup() {
  const port = new TestPort(); // fixed clock and device
  const service = await LibraryService.open({ storage: port, runtime: port });
  const book = await service.createBook({ title: "Original" });
  return { port, service, book };
}

function watchMutations(port: TestPort) {
  return ([
    "ensureDirectory", "commitFile", "createImmutableFile", "moveFile",
    "moveDirectory", "removeFile", "removeDirectory"
  ] as const).map((method) => spyOn(port, method));
}

async function chapterFootprint(port: TestPort, bookId: string, fileName: string) {
  const { id } = await port.deviceInfo();
  return {
    chapter: (await port.readFile(chapterPath(bookId, fileName)))?.bytes ?? null,
    book: (await port.readFile(bookFilePath(bookId)))?.bytes ?? null,
    journal: (await port.readFile(syncJournalPath(id)))?.bytes ?? null,
    copies: await port.listDirectory(conflictsPath(bookId))
  };
}

function readBody(bytes: Uint8Array): string {
  const raw = fatalDecoder.decode(bytes);
  const separator = "\n---\n\n";
  const endOfHeader = raw.indexOf(separator);
  expect(endOfHeader).toBeGreaterThan(0);
  return raw.slice(endOfHeader + separator.length);
}

describe("checked chapter body Unicode", () => {
  for (const base of ["matching", "stale", "unreadable"] as const) {
    test(`refuses malformed bodies without storage mutations (${base} base)`, async () => {
      const { port, service, book } = await setup();
      const chapter = await service.createChapter(book.id, { title: "Door", content: "Original." });
      const expected = { baseVersion: chapter.version, baseHash: chapter.hash };
      if (base !== "unreadable") await service.establishBaseline();
      if (base === "stale") {
        const outside = await service.saveChapter(book.id, chapter.id, "Outside edit.", expected);
        if (outside.status !== "saved") throw new Error("Could not advance the fixture base");
        expect(outside.chapter.version).toBe(chapter.version + 1);
        expect(outside.chapter.hash).not.toBe(chapter.hash);
      }
      const before = await chapterFootprint(port, book.id, chapter.path);
      expect(before.chapter).not.toBeNull();
      if (base === "unreadable") expect(before.journal).toBeNull();
      else expect(before.journal).not.toBeNull();
      const mutations = watchMutations(port);
      port.unreadable = base === "unreadable";
      for (const content of ["Intent \uD800 here", "Intent ends \uDBFF", "Intent \uDC00 here", "Intent \uD800\n\uDC00 here"]) {
        const refusal: unknown = await service.saveChapter(book.id, chapter.id, content, expected).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(LibraryError);
        expect(refusal).toMatchObject({
          code: "invalid",
          message: "The chapter contains an incomplete character. Replace it or undo the edit to save your changes."
        });
      }
      port.unreadable = false;
      for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
      expect(await chapterFootprint(port, book.id, chapter.path)).toEqual(before);

      if (base === "matching") {
        const corrected = "Corrected \u{1F30A}\r\nLiteral \uFFFD\r\n";
        const canonical = "Corrected \u{1F30A}\nLiteral \uFFFD\n";
        const saved = await service.saveChapter(book.id, chapter.id, corrected, expected);
        if (saved.status !== "saved") throw new Error("The corrected body did not save");
        expect(saved.chapter.version).toBe(chapter.version + 1);
        expect(saved.chapter.content).toBe(canonical);
        const after = await chapterFootprint(port, book.id, chapter.path);
        if (!after.chapter) throw new Error("The corrected chapter was absent");
        expect(readBody(after.chapter)).toBe(canonical);
        expect(await port.sha256(after.chapter)).toBe(saved.chapter.hash);

        for (const mutation of mutations) mutation.mockClear();
        const unchanged = await service.saveChapter(book.id, chapter.id, canonical, {
          baseVersion: saved.chapter.version,
          baseHash: saved.chapter.hash
        });
        expect(unchanged).toEqual(saved);
        for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
        expect(await chapterFootprint(port, book.id, chapter.path)).toEqual(after);
      }
    });
  }

  test("a newer book schema takes precedence over the malformed body", async () => {
    const { port, service, book } = await setup();
    const chapter = await service.createChapter(book.id, { title: "Door", content: "Original." });
    await service.establishBaseline();
    const bookPath = bookFilePath(book.id);
    const original = await port.readFile(bookPath);
    if (!original) throw new Error("The fixture book was absent");
    const newer = encoder.encode(JSON.stringify({
      ...JSON.parse(decoder.decode(original.bytes)), schemaVersion: SCHEMA_VERSION + 1
    }));
    expect((await port.commitFile(bookPath, newer, { kind: "sha256", value: original.sha256 })).status).toBe("written");
    const before = await chapterFootprint(port, book.id, chapter.path);
    expect(before.book).toEqual(newer);
    expect(before.chapter).not.toBeNull();
    expect(before.journal).not.toBeNull();
    const mutations = watchMutations(port);
    await expect(service.saveChapter(book.id, chapter.id, "Intent \uD800", {
      baseVersion: chapter.version, baseHash: chapter.hash
    })).rejects.toMatchObject({ code: "newer-schema" });
    for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
    expect(await chapterFootprint(port, book.id, chapter.path)).toEqual(before);
  });
});

describe("checked chapter create Unicode", () => {
  test("create refuses lone surrogates without storage mutations", async () => {
    const { port, service, book } = await setup();
    const first = await service.createChapter(book.id, { title: "Door", content: "Original." });
    await service.establishBaseline();
    const { id } = await port.deviceInfo();
    const before = {
      count: (await service.readChapters(book.id)).length,
      listing: await port.listDirectory(chaptersPath(book.id)),
      book: (await port.readFile(bookFilePath(book.id)))?.bytes ?? null,
      catalog: (await port.readFile(libraryIndexPath()))?.bytes ?? null,
      journal: (await port.readFile(syncJournalPath(id)))?.bytes ?? null,
      copies: await port.listDirectory(conflictsPath(book.id))
    };
    expect(before.count).toBe(1);
    expect(before.book).not.toBeNull();
    expect(before.catalog).not.toBeNull();
    expect(before.journal).not.toBeNull();
    const mutations = watchMutations(port);
    for (const content of ["Intent \uD800 here", "Intent ends \uDBFF", "Intent \uDC00 here", "Intent \uD800\n\uDC00 here"]) {
      const refusal: unknown = await service.createChapter(book.id, { title: "Intent", content }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(LibraryError);
      expect(refusal).toMatchObject({
        code: "invalid",
        message: "The chapter contains an incomplete character. Replace it or undo the edit to save your changes."
      });
    }
    for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
    expect((await service.readChapters(book.id)).map((chapter) => chapter.id)).toEqual([first.id]);
    expect(await port.listDirectory(chaptersPath(book.id))).toEqual(before.listing);
    expect((await port.readFile(bookFilePath(book.id)))?.bytes ?? null).toEqual(before.book);
    expect((await port.readFile(libraryIndexPath()))?.bytes ?? null).toEqual(before.catalog);
    expect((await port.readFile(syncJournalPath(id)))?.bytes ?? null).toEqual(before.journal);
    expect(await port.listDirectory(conflictsPath(book.id))).toEqual(before.copies);
  });

  test("valid create keeps supplementary characters and CRLF normalisation", async () => {
    const { port, service, book } = await setup();
    const created = await service.createChapter(book.id, {
      title: "Wave",
      content: "Created \u{1F30A}\r\nLiteral \uFFFD\r\n"
    });
    const canonical = "Created \u{1F30A}\nLiteral \uFFFD\n";
    expect(created.version).toBe(1);
    expect(created.content).toBe(canonical);
    const raw = await port.readFile(chapterPath(book.id, created.path));
    if (!raw) throw new Error("The created chapter was absent");
    expect(readBody(raw.bytes)).toBe(canonical);
    expect(await port.sha256(raw.bytes)).toBe(created.hash);
    const empty = await service.createChapter(book.id, { title: "Blank" });
    expect(empty.content).toBe("");
  });
});

describe("conflict copy integrity", () => {
  test("same-time stale matter saves keep distinct intents and an occupied sentinel", async () => {
    const { port, service, book } = await setup();
    const expected = { baseVersion: 0, baseHash: await matterHash(null) };
    await service.saveMatter(book.id, { ...NO_MATTER, author: "disk" }, expected);
    const name = "front-and-back-matter.conflict-newer-version.device_test000001.2026-10-24T00-00-00-000Z.json";
    const sentinel = [...conflictsPath(book.id), name];
    await port.commitFile(sentinel, encoder.encode("sentinel"), { kind: "absent" });
    const first = await service.saveMatter(book.id, { ...NO_MATTER, author: "first" }, expected);
    const second = await service.saveMatter(book.id, { ...NO_MATTER, author: "second" }, expected);
    if (first.status !== "conflict" || second.status !== "conflict") throw new Error("Expected conflicts");
    expect(first.savedAs).not.toBe(second.savedAs);
    expect(decoder.decode((await port.readFile(sentinel))?.bytes)).toBe("sentinel");
    for (const [result, author] of [[first, "first"], [second, "second"]] as const) {
      const raw = await port.readFile(result.savedAs.split("/"));
      expect(JSON.parse(decoder.decode(raw?.bytes)).matter.author).toBe(author);
    }
  });

  for (const mode of ["changed", "throw"] as const) {
    test(`copy ${mode} never claims success and leaves caller intent available`, async () => {
      const { port, service, book } = await setup();
      const expected = { baseVersion: 0, baseHash: await matterHash(null) };
      await service.saveMatter(book.id, { ...NO_MATTER, author: "disk" }, expected);
      const before = await port.readFile(bookFilePath(book.id));
      const intent = { ...NO_MATTER, author: "unsaved intent" };
      const commit = port.commitFile.bind(port);
      let attempts = 0;
      port.commitFile = async (path, bytes, expectation) => {
        if (path.includes("conflicts")) {
          attempts++;
          if (mode === "throw") throw new Error("injected copy failure");
          return { status: "changed", current: null };
        }
        return commit(path, bytes, expectation);
      };
      await expect(service.saveMatter(book.id, intent, expected)).rejects.toThrow();
      expect(attempts).toBe(mode === "changed" ? 100 : 1);
      expect(intent.author).toBe("unsaved intent");
      expect((await port.readFile(bookFilePath(book.id)))?.bytes).toEqual(before?.bytes);
      expect(await port.listDirectory(conflictsPath(book.id))).toEqual([]);
    });
  }

  for (const unreadable of [false, true]) {
    test(`chapter conflicts retain both intents when ${unreadable ? "unreadable" : "stale"}`, async () => {
      const { port, service, book } = await setup();
      const chapter = await service.createChapter(book.id, { title: "Door", content: "original" });
      const expected = { baseVersion: chapter.version, baseHash: chapter.hash };
      if (!unreadable) await service.saveChapter(book.id, chapter.id, "disk", expected);
      const before = await port.readFile(chapterPath(book.id, chapter.path));
      port.unreadable = unreadable;
      const first = await service.saveChapter(book.id, chapter.id, "first intent \u{1F30A}\r\n", expected);
      const second = await service.saveChapter(book.id, chapter.id, "second intent \uFFFD\r\n", expected);
      if (first.status !== "conflict" || second.status !== "conflict") throw new Error("Expected conflicts");
      expect(first.conflict.savedAs).not.toBe(second.conflict.savedAs);
      for (const [copy, body] of [[first, "first intent \u{1F30A}\n"], [second, "second intent \uFFFD\n"]] as const) {
        const raw = await port.readFile(copy.conflict.savedAs.split("/"));
        if (!raw) throw new Error("The reported conflict copy was absent");
        expect(readBody(raw.bytes)).toBe(body);
      }
      port.unreadable = false;
      expect((await port.readFile(chapterPath(book.id, chapter.path)))?.bytes).toEqual(before?.bytes);
    });

    test(`chapter ${unreadable ? "placeholder" : "stale"} copy rejection does not report a saved path`, async () => {
      const { port, service, book } = await setup();
      const chapter = await service.createChapter(book.id, { title: "Door", content: "original" });
      const expected = { baseVersion: chapter.version, baseHash: chapter.hash };
      if (!unreadable) await service.saveChapter(book.id, chapter.id, "disk", expected);
      const before = await port.readFile(chapterPath(book.id, chapter.path));
      const commit = port.commitFile.bind(port);
      let attempts = 0;
      port.commitFile = async (path, bytes, expectation) => {
        if (path.includes("conflicts")) {
          attempts++;
          return { status: "changed", current: null };
        }
        return commit(path, bytes, expectation);
      };
      port.unreadable = unreadable;
      const intent = "chapter intent";
      await expect(service.saveChapter(book.id, chapter.id, intent, expected)).rejects.toThrow("Could not keep a conflict copy");
      expect(attempts).toBe(100);
      expect(intent).toBe("chapter intent");
      port.unreadable = false;
      expect((await port.readFile(chapterPath(book.id, chapter.path)))?.bytes).toEqual(before?.bytes);
    });
  }

  test("metadata update refuses an outside edit before the port expectation check", async () => {
    const { port, service, book } = await setup();
    const path = bookFilePath(book.id);
    const before = await port.readFile(path);
    const outside = encoder.encode(`${JSON.stringify({ ...book, title: "Outside" })}\n`);
    const commit = port.commitFile.bind(port);
    let expectationKind = "";
    port.commitFile = async (target, bytes, expected) => {
      if (target.join("/") === path.join("/")) {
        expectationKind = expected.kind;
        await commit(path, outside, { kind: "any" });
      }
      return commit(target, bytes, expected);
    };
    const patch = { title: "Author intent" };
    await expect(service.updateBook(book.id, patch)).rejects.toThrow();
    expect(expectationKind).toBe("sha256");
    expect(before?.bytes).not.toEqual(outside);
    expect((await port.readFile(path))?.bytes).toEqual(outside);
    expect(patch.title).toBe("Author intent");
  });

  test("a written result with different readback bytes is not reported as a saved conflict copy", async () => {
    const { port, service, book } = await setup();
    const expected = { baseVersion: 0, baseHash: await matterHash(null) };
    await service.saveMatter(book.id, { ...NO_MATTER, author: "disk" }, expected);
    const commit = port.commitFile.bind(port);
    port.commitFile = async (path, bytes, expectation) => {
      if (path.includes("conflicts")) return commit(path, encoder.encode("outside replacement"), expectation);
      return commit(path, bytes, expectation);
    };
    await expect(service.saveMatter(book.id, { ...NO_MATTER, author: "intent" }, expected)).rejects.toThrow("could not be verified");
    const copies = await port.listDirectory(conflictsPath(book.id));
    expect(copies).toHaveLength(1);
    expect(decoder.decode((await port.readFile([...conflictsPath(book.id), copies[0]!.name]))?.bytes)).toBe("outside replacement");
    expect((await service.readBook(book.id)).book.matter?.author).toBe("disk");
  });
});
