import { describe, expect, test } from "bun:test";
import { LibraryService } from "../src/library/service";
import { createPortableMetadataHost } from "../src/library/portable-metadata-api";
import { createLibraryArchive } from "../src/archive/export";
import { archiveSourceFromBytes, importLibraryArchive } from "../src/archive/import";
import { readHistoryEnvelope } from "../src/library/history";
import { toLibraryPath, type LibraryPath } from "../src/library/path";
import type { FileExpectation, LibraryFileSnapshot } from "../src/library/port";
import type { NarrationCue } from "../src/portable-metadata";
import { serializeChapter } from "../src/markdown";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const voice = { kind: "provider", provider: "synthetic-provider", model: "stock-model", voice: "stock-voice" } as const;
const first: NarrationCue = { id: "cue_first01", speaker: { kind: "narrator" }, text: "Low and slow." };
const second: NarrationCue = { id: "cue_second02", speaker: { kind: "character", characterId: "char_ada0001" }, text: "Quiet." };

function rawBody(raw: string): string {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!match) throw new Error("No saved envelope");
  return raw.slice(match[0].length);
}

class ControlledPort extends InMemoryLibraryPort {
  target: LibraryPath | null = null;
  mode: "normal" | "competing" | "uncertain" | "lost-ack" | "changed-after-ack" | "wrong-ack" = "normal";
  competing: Uint8Array | null = null;
  targetCalls = 0;

  override async commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation) {
    if (!this.target || path.join("/") !== this.target.join("/")) return super.commitFile(path, bytes, expected);
    this.targetCalls++;
    if (this.mode === "competing") {
      if (!this.competing) throw new Error("Missing competing bytes");
      await super.commitFile(path, this.competing, { kind: "any" });
    }
    const result = await super.commitFile(path, bytes, expected);
    if (result.status !== "written") return result;
    if (this.mode === "lost-ack") throw new Error("Synthetic lost acknowledgement");
    if (this.mode === "uncertain") return { status: "changed" as const, current: result.snapshot, publication: "uncertain" as const };
    if (this.mode === "changed-after-ack") {
      if (!this.competing) throw new Error("Missing competing bytes");
      await super.commitFile(path, this.competing, { kind: "any" });
    }
    if (this.mode === "wrong-ack") return { status: "written" as const, snapshot: {
      ...result.snapshot, bytes: encoder.encode("Not the intended bytes")
    } };
    return result;
  }
}

async function fixture() {
  const port = new ControlledPort();
  const library = await LibraryService.open({ storage: port, runtime: port });
  const book = await library.createBook({ title: "A synthetic book" });
  const chapter = await library.createChapter(book.id, { title: "A synthetic chapter", content: "First.\nSecond.\n" });
  const bookPath = toLibraryPath(["books", book.id, "book.json"]);
  const chapterPath = toLibraryPath(["books", book.id, "chapters", chapter.path]);
  const stored = async (path: LibraryPath): Promise<LibraryFileSnapshot> => {
    const file = await port.readFile(path);
    if (!file) throw new Error("Missing fixture file");
    return file;
  };
  const seed = async (path: LibraryPath, text: string | Uint8Array) => {
    const current = await stored(path);
    const bytes = typeof text === "string" ? encoder.encode(text) : text;
    const result = await port.commitFile(path, bytes, { kind: "sha256", value: current.sha256 });
    expect(result.status).toBe("written");
  };
  const readChapter = () => library.readChapterPortableMetadata(book.id, chapter.id);
  return { port, library, book, chapter, bookPath, chapterPath, stored, seed, readChapter };
}

describe("explicit checked portable metadata writes", () => {
  test("book tags preserve narrator, unrelated raw fields and existing cast; unchanged writes nothing", async () => {
    const f = await fixture();
    const raw = JSON.parse(decoder.decode((await f.stored(f.bookPath)).bytes));
    raw.studioMetadata = { version: 1, narrator: voice, tags: ["old tag"], future: { nested: ["keep"] } };
    raw.futureBook = { untouched: true };
    raw.characters = [{ id: "char_ada0001", name: "Ada", studioMetadata: { version: 1, voice, futureCharacter: 7 } }];
    await f.seed(f.bookPath, JSON.stringify(raw));
    const before = await f.library.readBookPortableMetadata(f.book.id);
    const chapterBefore = await f.stored(f.chapterPath);
    f.port.target = f.bookPath;
    const result = await f.library.saveBookTags({ bookId: f.book.id, expected: { bookHash: before.bookHash }, tags: [" exact ", "Mystery"] });
    if (result.status !== "saved") throw new Error("Book tag save refused");
    expect(f.port.targetCalls).toBe(1);
    const disk = await f.stored(f.bookPath);
    expect(disk.sha256).toBe(result.snapshot.bookHash);
    const after = JSON.parse(decoder.decode(disk.bytes));
    expect(after.studioMetadata).toEqual({ ...raw.studioMetadata, tags: [" exact ", "Mystery"] });
    expect(after.futureBook).toEqual(raw.futureBook);
    expect(after.characters).toEqual(raw.characters);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(chapterBefore.bytes);
    const unchanged = await f.library.saveBookTags({ bookId: f.book.id, expected: { bookHash: disk.sha256 }, tags: [" exact ", "Mystery"] });
    expect(unchanged.status).toBe("unchanged");
    expect(f.port.targetCalls).toBe(1);
    expect((await f.stored(f.bookPath)).bytes).toEqual(disk.bytes);
  });

  test("ordered hidden cues retain exact raw CRLF prose suffix and unknown fields by stable id", async () => {
    const f = await fixture();
    const { content: _content, hash: _hash, wordCount: _wordCount, path: _path, ...meta } = f.chapter;
    const original = serializeChapter({ ...meta, notes: "Existing notes.", hash: { raw: "untouched" },
      studioMetadata: { version: 1, tags: ["old"], futureChapter: "keep", narration: [
        { ...first, unknownCue: { marker: "first" } }, { ...second, unknownCue: { marker: "second" } }
      ] }
    }, "");
    const suffix = "\r\n\r\nFirst line.  \r\n\r\nSecond line.\r\n\r\n";
    // The delimiter ends in CRLF as well. The entire following suffix must survive unchanged.
    const prefix = original.slice(0, original.length - rawBody(original).length).replace(/\n/g, "\r\n");
    await f.seed(f.chapterPath, prefix + suffix);
    const before = await f.readChapter();
    const bookBefore = await f.stored(f.bookPath);
    const replacement = [
      { ...second, text: "HIDDEN CUE\n---\n# heading\n<!-- comment -->\nquotes: \"x\"\n😀\n" },
      first
    ];
    f.port.target = f.chapterPath;
    const result = await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected: {
        bookHash: before.bookHash, baseVersion: before.baseVersion, baseHash: before.baseHash
      }, tags: [], narration: replacement
    });
    if (result.status !== "saved") throw new Error("Chapter metadata save refused");
    const disk = await f.stored(f.chapterPath);
    const raw = decoder.decode(disk.bytes);
    expect(rawBody(raw)).toBe(suffix);
    const stored = readHistoryEnvelope(raw).metadata as Record<string, unknown>;
    expect(stored.notes).toBe("Existing notes.");
    expect(stored.hash).toEqual({ raw: "untouched" });
    expect(stored.studioMetadata).toEqual({ version: 1, tags: [], futureChapter: "keep", narration: [
      { ...replacement[0], unknownCue: { marker: "second" } },
      { ...first, unknownCue: { marker: "first" } }
    ] });
    expect(result.snapshot.baseHash).toBe(disk.sha256);
    expect(result.snapshot.baseVersion).toBe(before.baseVersion + 1);
    expect(f.port.targetCalls).toBe(1);
    expect((await f.stored(f.bookPath)).bytes).toEqual(bookBefore.bytes);
    const reopened = await LibraryService.open({ storage: f.port, runtime: f.port });
    const chapter = await reopened.readChapter(f.book.id, f.chapter.id);
    expect(chapter.content).toBe("First line.  \n\nSecond line.\n");
    expect(chapter.content).not.toContain("HIDDEN CUE");
    expect(chapter.wordCount).toBe(4);
    const now = await f.readChapter();
    const unchanged = await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected: { bookHash: now.bookHash, baseVersion: now.baseVersion, baseHash: now.baseHash }, narration: replacement
    });
    expect(unchanged.status).toBe("unchanged");
    expect(f.port.targetCalls).toBe(1);
  });

  test("old absent metadata can be set and explicit empty clears only the named field", async () => {
    const f = await fixture();
    const before = await f.readChapter();
    expect(before.metadata.status).toBe("absent");
    const input = { bookId: f.book.id, chapterId: f.chapter.id,
      expected: { bookHash: before.bookHash, baseVersion: before.baseVersion, baseHash: before.baseHash },
      tags: ["keeper"], narration: [first] };
    const saved = await f.library.saveChapterPortableMetadata(input);
    if (saved.status !== "saved") throw new Error("Initial metadata save refused");
    const { bookHash, baseVersion, baseHash } = saved.snapshot;
    const cleared = await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected: { bookHash, baseVersion, baseHash }, narration: []
    });
    expect(cleared.status).toBe("saved");
    expect((await f.readChapter()).metadata).toEqual({ status: "supported", metadata: { version: 1, tags: ["keeper"], narration: [] } });
  });

  test.each([null, { version: 2, future: ["keep"] }, { version: 1, tags: [23] }])(
    "unsupported or malformed stored book/chapter extensions are never replaced (%j)", async (extension) => {
      const f = await fixture();
      const rawBook = JSON.parse(decoder.decode((await f.stored(f.bookPath)).bytes));
      await f.seed(f.bookPath, JSON.stringify({ ...rawBook, studioMetadata: extension }));
      const { content, hash: _hash, path: _path, wordCount: _wordCount, ...meta } = f.chapter;
      await f.seed(f.chapterPath, serializeChapter({ ...meta, studioMetadata: extension }, content));
      const book = await f.library.readBookPortableMetadata(f.book.id);
      const chapter = await f.readChapter();
      const oldBook = await f.stored(f.bookPath);
      const oldChapter = await f.stored(f.chapterPath);
      f.port.target = f.bookPath;
      expect((await f.library.saveBookTags({ bookId: f.book.id, expected: { bookHash: book.bookHash }, tags: [] })).status).toBe("refused");
      f.port.target = f.chapterPath;
      const { bookHash, baseVersion, baseHash } = chapter;
      expect((await f.library.saveChapterPortableMetadata({
        bookId: f.book.id, chapterId: f.chapter.id, expected: { bookHash, baseVersion, baseHash }, narration: []
      })).status).toBe("refused");
      expect(f.port.targetCalls).toBe(0);
      expect((await f.stored(f.bookPath)).bytes).toEqual(oldBook.bytes);
      expect((await f.stored(f.chapterPath)).bytes).toEqual(oldChapter.bytes);
    }
  );

  test("stale book hash, stale chapter version and wrong book never authorize the selected chapter", async () => {
    const f = await fixture();
    const before = await f.readChapter();
    const file = await f.stored(f.chapterPath);
    const wrong = await f.library.createBook({ title: "Other synthetic book" });
    const wrongBook = await f.library.readBookPortableMetadata(wrong.id);
    const { bookHash, baseVersion, baseHash } = before;
    const expected = { bookHash, baseVersion, baseHash };
    f.port.target = f.chapterPath;
    await expect(f.library.saveChapterPortableMetadata({
      bookId: wrong.id, chapterId: f.chapter.id, expected: { ...expected, bookHash: wrongBook.bookHash }, narration: [first]
    })).rejects.toThrow();
    expect((await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected: { ...expected, baseVersion: baseVersion + 1 }, narration: [first]
    })).status).toBe("stale");
    expect((await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected: { ...expected, baseHash: "0".repeat(64) }, narration: [first]
    })).status).toBe("stale");
    await f.library.updateBook(f.book.id, { description: "Author changed another book field." });
    expect((await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected, narration: [first]
    })).status).toBe("stale");
    expect(f.port.targetCalls).toBe(0);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(file.bytes);
    expect(await f.library.listConflicts(f.book.id)).toEqual([]);
  });

  test.each(["invalid-utf8", "missing-version"] as const)("ambiguous saved chapter refuses without a target write: %s", async (kind) => {
    const f = await fixture();
    const before = await f.readChapter();
    const original = await f.stored(f.chapterPath);
    if (kind === "invalid-utf8") {
      const invalid = new Uint8Array(original.bytes.length + 1);
      invalid.set(original.bytes);
      invalid[invalid.length - 1] = 255;
      await f.seed(f.chapterPath, invalid);
    } else {
      const raw = decoder.decode(original.bytes);
      const removed = raw.replace(/^version: \d+\n/m, "");
      expect(removed === raw).toBe(false);
      await f.seed(f.chapterPath, removed);
    }
    const damaged = await f.stored(f.chapterPath);
    f.port.target = f.chapterPath;
    const { bookHash, baseVersion, baseHash } = before;
    await expect(f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id, expected: { bookHash, baseVersion, baseHash }, narration: [first]
    })).rejects.toThrow();
    expect(f.port.targetCalls).toBe(0);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(damaged.bytes);
  });

  test.each(["duplicate", "unreadable"] as const)("an ambiguous saved chapter set is never a metadata write target: %s", async (mode) => {
    const f = await fixture();
    const before = await f.readChapter();
    const original = await f.stored(f.chapterPath);
    const other = toLibraryPath(["books", f.book.id, "chapters", "9999-another.md"]);
    const bytes = mode === "duplicate" ? original.bytes : new Uint8Array([255]);
    expect((await f.port.commitFile(other, bytes, { kind: "absent" })).status).toBe("written");
    const otherBefore = await f.stored(other);
    f.port.target = f.chapterPath;
    await expect(f.readChapter()).rejects.toThrow();
    await expect(f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id,
      expected: { bookHash: before.bookHash, baseVersion: before.baseVersion, baseHash: before.baseHash },
      narration: [first]
    })).rejects.toThrow();
    expect(f.port.targetCalls).toBe(0);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(original.bytes);
    expect((await f.stored(other)).bytes).toEqual(otherBefore.bytes);
    expect(await f.library.listConflicts(f.book.id)).toEqual([]);
  });

  test("checked author metadata edits transfer and reopen exact saved bytes outside manuscript prose", async () => {
    const f = await fixture();
    const rawBook = JSON.parse(decoder.decode((await f.stored(f.bookPath)).bytes));
    rawBook.characters = [{ id: "char_ada0001", name: "Ada" }];
    await f.seed(f.bookPath, JSON.stringify(rawBook));
    const originalChapter = await f.stored(f.chapterPath);
    const originalBody = rawBody(decoder.decode(originalChapter.bytes));
    const initialChapter = await f.library.readChapter(f.book.id, f.chapter.id);
    const book = await f.library.readBookPortableMetadata(f.book.id);
    const tags = ["Ferry", "Research", "Ferry"];
    const bookSaved = await f.library.saveBookTags({
      bookId: f.book.id, expected: { bookHash: book.bookHash }, tags
    });
    if (bookSaved.status !== "saved") throw new Error("Expected checked book tags");
    const chapter = await f.readChapter();
    const chapterTags = ["Opening", "Scene"];
    const cues = [second, { ...first, text: "Hidden cue.\n# Not a manuscript heading" }];
    const saved = await f.library.saveChapterPortableMetadata({
      bookId: f.book.id, chapterId: f.chapter.id,
      expected: { bookHash: chapter.bookHash, baseVersion: chapter.baseVersion, baseHash: chapter.baseHash },
      tags: chapterTags, narration: cues
    });
    if (saved.status !== "saved") throw new Error("Expected checked chapter metadata");
    const savedChapter = await f.stored(f.chapterPath);
    expect(rawBody(decoder.decode(savedChapter.bytes))).toBe(originalBody);
    const archive = await createLibraryArchive({ storage: f.port, runtime: f.port }, { appVersion: "0.1.0" });
    const chunks: Uint8Array[] = [];
    for await (const chunk of archive.chunks) chunks.push(chunk);
    const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const target = new InMemoryLibraryPort();
    await importLibraryArchive(archiveSourceFromBytes(bytes), target, target);
    for (const path of [f.bookPath, f.chapterPath]) {
      const original = await f.stored(path);
      const restored = await target.readFile(path);
      expect(restored?.sha256).toBe(original.sha256);
      expect(restored?.bytes).toEqual(original.bytes);
    }
    const reopened = await LibraryService.open({ storage: target, runtime: target });
    expect(await reopened.readBookPortableMetadata(f.book.id)).toEqual(bookSaved.snapshot);
    expect(await reopened.readChapterPortableMetadata(f.book.id, f.chapter.id)).toEqual(saved.snapshot);
    expect(saved.snapshot.metadata).toEqual({ status: "supported", metadata: { version: 1, tags: chapterTags, narration: cues } });
    const restoredChapter = await reopened.readChapter(f.book.id, f.chapter.id);
    expect(restoredChapter.content).toBe(initialChapter.content);
    expect(restoredChapter.wordCount).toBe(initialChapter.wordCount);
    expect(restoredChapter.content).not.toContain("Hidden cue.");
  });

  test("strict author intent refuses invalid cue IDs, duplicate cues and raw extra fields before writing", async () => {
    const f = await fixture();
    const before = await f.readChapter();
    const { bookHash, baseVersion, baseHash } = before;
    const input = { bookId: f.book.id, chapterId: f.chapter.id, expected: { bookHash, baseVersion, baseHash } };
    const original = await f.stored(f.chapterPath);
    f.port.target = f.chapterPath;
    expect(() => f.library.saveChapterPortableMetadata({ ...input, narration: [first, first] })).toThrow();
    expect(() => f.library.saveChapterPortableMetadata({ ...input, narration: [{ ...first, id: "not-a-cue" }] })).toThrow();
    expect(() => f.library.saveChapterPortableMetadata({ ...input, narration: [], studioMetadata: { version: 2 } } as typeof input)).toThrow();
    expect(f.port.targetCalls).toBe(0);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(original.bytes);
  });

  test.each(["rounded-number", "duplicate-key", "invalid-utf8"] as const)(
    "raw book outside the lossless writer domain remains untouched: %s", async (kind) => {
      const f = await fixture();
      const before = await f.library.readBookPortableMetadata(f.book.id);
      const current = await f.stored(f.bookPath);
      const raw = decoder.decode(current.bytes);
      if (kind === "invalid-utf8") {
        const broken = new Uint8Array(current.bytes.length + 1);
        broken.set(current.bytes);
        broken[broken.length - 1] = 255;
        await f.seed(f.bookPath, broken);
      } else {
        const insertion = kind === "rounded-number"
          ? '"unknownFuture": 9007199254740993,'
          : '"unknownFuture": 1, "unknownFuture": 2,';
        await f.seed(f.bookPath, raw.replace("{", `{${insertion}`));
      }
      const damaged = await f.stored(f.bookPath);
      f.port.target = f.bookPath;
      await expect(f.library.saveBookTags({
        bookId: f.book.id, expected: { bookHash: before.bookHash }, tags: ["new"]
      })).rejects.toThrow();
      expect(f.port.targetCalls).toBe(0);
      expect((await f.stored(f.bookPath)).bytes).toEqual(damaged.bytes);
    }
  );

  test.each(["competing", "lost-ack"] as const)("book tag commit checks the exact revision and retains uncertainty: %s", async (mode) => {
    const f = await fixture();
    const before = await f.library.readBookPortableMetadata(f.book.id);
    const original = await f.stored(f.bookPath);
    const raw = JSON.parse(decoder.decode(original.bytes));
    f.port.competing = encoder.encode(JSON.stringify({ ...raw, title: "Author's new title" }));
    f.port.target = f.bookPath;
    f.port.mode = mode;
    expect(await f.library.saveBookTags({ bookId: f.book.id, expected: { bookHash: before.bookHash }, tags: ["new"] }))
      .toEqual({ status: mode === "competing" ? "stale" : "unresolved" });
    expect(f.port.targetCalls).toBe(1);
    const disk = await f.stored(f.bookPath);
    if (mode === "competing") expect(disk.bytes).toEqual(f.port.competing);
    else expect((await f.library.readBookPortableMetadata(f.book.id)).metadata).toEqual({ status: "supported", metadata: { version: 1, tags: ["new"] } });
    expect(await f.library.listConflicts(f.book.id)).toEqual([]);
  });

  test.each(["competing", "uncertain", "lost-ack", "changed-after-ack", "wrong-ack"] as const)(
    "publication outcome stays truthful with one checked write and no conflict-copy claim: %s", async (mode) => {
      const f = await fixture();
      const before = await f.readChapter();
      const original = await f.stored(f.chapterPath);
      const raw = decoder.decode(original.bytes);
      f.port.competing = encoder.encode(raw.replace("First.", "Author changed first."));
      f.port.target = f.chapterPath;
      f.port.mode = mode;
      const { bookHash, baseVersion, baseHash } = before;
      const result = await f.library.saveChapterPortableMetadata({
        bookId: f.book.id, chapterId: f.chapter.id, expected: { bookHash, baseVersion, baseHash }, narration: [first]
      });
      expect(result).toEqual({ status: mode === "competing" ? "stale" : "unresolved" });
      expect(f.port.targetCalls).toBe(1);
      expect(await f.library.listConflicts(f.book.id)).toEqual([]);
      const file = await f.stored(f.chapterPath);
      if (mode === "competing" || mode === "changed-after-ack") {
        expect(file.bytes).toEqual(f.port.competing);
      } else {
        expect((await f.readChapter()).metadata).toEqual({ status: "supported", metadata: { version: 1, narration: [first] } });
      }
    }
  );
});

describe("portable metadata host guard prerequisites", () => {
  test("requires a unique current same-book character for a new assignment and refuses a lost port owner", async () => {
    const f = await fixture();
    const original = await f.stored(f.chapterPath);
    const scope = { bookId: f.book.id, chapterId: f.chapter.id };
    const read = await f.readChapter();
    const edit = { ...scope, expected: { bookHash: read.bookHash, baseVersion: read.baseVersion, baseHash: read.baseHash },
      narration: [second] };
    f.port.target = f.chapterPath;
    expect(await f.library.saveChapterPortableMetadata(edit)).toEqual({ status: "refused", reason: "speaker-unavailable" });
    expect(f.port.targetCalls).toBe(0);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(original.bytes);

    const rawBook = JSON.parse(decoder.decode((await f.stored(f.bookPath)).bytes));
    rawBook.characters = [{ id: "char_ada0001", name: "Ada" }, { id: "char_ada0001", name: "Duplicate" }];
    await f.seed(f.bookPath, JSON.stringify(rawBook));
    const duplicate = await f.readChapter();
    expect(await f.library.saveChapterPortableMetadata({ ...edit, expected: {
      bookHash: duplicate.bookHash, baseVersion: duplicate.baseVersion, baseHash: duplicate.baseHash
    } })).toEqual({ status: "refused", reason: "speaker-unavailable" });
    expect(f.port.targetCalls).toBe(0);

    rawBook.characters.pop();
    await f.seed(f.bookPath, JSON.stringify(rawBook));
    const unique = await f.readChapter();
    const request = { ...edit, expected: { bookHash: unique.bookHash, baseVersion: unique.baseVersion, baseHash: unique.baseHash } };
    let checks = 0;
    expect(await f.library.saveChapterPortableMetadata(request, () => ++checks < 3)).toEqual({ status: "unresolved" });
    expect(checks).toBe(3);
    expect(f.port.targetCalls).toBe(0);
    expect((await f.stored(f.chapterPath)).bytes).toEqual(original.bytes);
    const saved = await f.library.saveChapterPortableMetadata(request, () => true);
    expect(saved.status).toBe("saved");
    expect(f.port.targetCalls).toBe(1);
  });
});

test("author host returns only known intent, binds a physical library and never retries an uncertain write", async () => {
  const f = await fixture();
  const other = await fixture();
  const raw = JSON.parse(decoder.decode((await f.stored(f.bookPath)).bytes));
  raw.studioMetadata = { version: 1, tags: ["known"], future: { opaque: "keep on disk" } };
  await f.seed(f.bookPath, JSON.stringify(raw));
  let owner = f.library;
  let starts = 0;
  const tokens = ["123e4567-e89b-42d3-a456-426614174000", "123e4567-e89b-42d3-a456-426614174001"];
  const host = createPortableMetadataHost({ current: () => owner, newToken: () => tokens[starts++] ?? "",
    chapterHeld: () => false });
  const book = await host.readBook({ bookId: f.book.id });
  if (!book.ok) throw new Error("Expected checked book metadata");
  expect(book.data.snapshot.metadata).toEqual({ status: "supported", metadata: { version: 1, tags: ["known"] } });
  const request = { libraryToken: book.data.libraryToken, edit: { bookId: f.book.id,
    expected: { bookHash: book.data.snapshot.bookHash }, tags: ["changed"] } };
  f.port.target = f.bookPath;
  expect(await host.saveBookTags({ ...request, edit: { ...request.edit, studioMetadata: { version: 2 } } })).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(f.port.targetCalls).toBe(0);
  f.port.mode = "lost-ack";
  expect(await host.saveBookTags(request)).toEqual({ ok: true, data: { status: "unresolved" } });
  expect(f.port.targetCalls).toBe(1);
  expect(JSON.parse(decoder.decode((await f.stored(f.bookPath)).bytes)).studioMetadata).toEqual({
    version: 1, tags: ["changed"], future: { opaque: "keep on disk" }
  });
  owner = other.library;
  expect(await host.saveBookTags(request)).toMatchObject({ ok: false, error: { code: "invalid" } });
  owner = f.library;
  expect(await host.saveBookTags(request)).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(f.port.targetCalls).toBe(1);
  const reopened = await host.readBook({ bookId: f.book.id });
  if (!reopened.ok) throw new Error("Expected new current read");
  expect(reopened.data.libraryToken).not.toBe(book.data.libraryToken);
  expect(reopened.data.snapshot.metadata).toEqual({ status: "supported", metadata: { version: 1, tags: ["changed"] } });
});
