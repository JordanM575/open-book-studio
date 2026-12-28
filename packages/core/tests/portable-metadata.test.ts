import { describe, expect, test } from "bun:test";
import { createLibraryArchive } from "../src/archive/export";
import { archiveSourceFromBytes, importLibraryArchive } from "../src/archive/import";
import { LibraryService } from "../src/library/service";
import { mergeValue } from "../src/library/book-merge";
import { toLibraryPath } from "../src/library/path";
import { countWords, parseChapterFile, serializeChapter } from "../src/markdown";
import {
  bookStudioMetadataSchema,
  characterStudioMetadataSchema,
  chapterStudioMetadataSchema,
  portableVoiceReferenceSchema,
  readBookStudioMetadata,
  readCharacterStudioMetadata,
  readChapterStudioMetadata
} from "../src/portable-metadata";
import { bookSchema, chapterMetaSchema, characterSchema } from "../src/schema";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const AT = "2026-12-01T00:00:00.000Z";
const CHARACTER_ID = "char_portable01";
const HIDDEN = "HIDDEN NARRATION CUE\n---\n# heading\n<!-- comment -->\nquotes: \"x\"\n😀\n";
const NARRATOR = { kind: "provider", provider: "synthetic-provider", model: "speech-model", voice: "voice-exact-id" } as const;
const CHARACTER_VOICE = { kind: "device", voiceURI: "device-voice-exact-id", localService: true } as const;
const BOOK_METADATA = { version: 1, tags: ["Ferry", "Literary fiction"], narrator: NARRATOR } as const;
const CHARACTER_METADATA = { version: 1, tags: ["Cast"], voice: CHARACTER_VOICE } as const;
const CHAPTER_METADATA = {
  version: 1,
  tags: ["Opening"],
  narration: [
    { id: "cue_narrator01", speaker: { kind: "narrator" }, text: HIDDEN },
    { id: "cue_character01", speaker: { kind: "character", characterId: CHARACTER_ID }, text: "Lower the voice." }
  ]
} as const;

function chapterMeta() {
  return chapterMetaSchema.parse({ id: "ch_portable0001", title: "The Ferry", order: 1, notes: "Existing author notes.", createdAt: AT, updatedAt: AT });
}

describe("portable Studio metadata V1", () => {
  test("new references are exact, optional, bounded and cannot carry local credentials or endpoints", () => {
    expect(bookStudioMetadataSchema.parse(BOOK_METADATA)).toEqual(BOOK_METADATA);
    expect(characterStudioMetadataSchema.parse(CHARACTER_METADATA)).toEqual(CHARACTER_METADATA);
    expect(chapterStudioMetadataSchema.parse(CHAPTER_METADATA)).toEqual(CHAPTER_METADATA);
    for (const value of [
      { ...NARRATOR, connectionId: "local-connection" },
      { ...NARRATOR, apiKey: "synthetic-refused-key" },
      { ...NARRATOR, endpoint: "https://invalid.test" },
      { ...NARRATOR, voice: "" },
      { ...CHARACTER_VOICE, localService: false },
      { ...CHARACTER_VOICE, voiceURI: "" }
    ]) expect(portableVoiceReferenceSchema.safeParse(value).success).toBe(false);
    expect(bookStudioMetadataSchema.safeParse({ version: 1, tags: ["\n"] }).success).toBe(false);
    expect(bookStudioMetadataSchema.safeParse({ version: 1, tags: Array.from({ length: 65 }, () => "tag") }).success).toBe(false);
    expect(chapterStudioMetadataSchema.safeParse({
      ...CHAPTER_METADATA, narration: [CHAPTER_METADATA.narration[0], CHAPTER_METADATA.narration[0]]
    }).success).toBe(false);
    expect(chapterStudioMetadataSchema.safeParse({
      version: 1, narration: [{ id: "cue_invalid01", speaker: { kind: "character", characterId: "book_portable01" }, text: "Cue" }]
    }).success).toBe(false);
  });

  test("older and future or malformed author metadata opens without inserting defaults or losing raw values", () => {
    const book = bookSchema.parse({ id: "book_portable01", createdAt: AT, updatedAt: AT });
    const character = characterSchema.parse({ id: CHARACTER_ID, name: "Ada" });
    const meta = chapterMeta();
    expect(book).not.toHaveProperty("studioMetadata");
    expect(character).not.toHaveProperty("studioMetadata");
    expect(meta).not.toHaveProperty("studioMetadata");
    expect(readBookStudioMetadata(book.studioMetadata)).toEqual({ status: "absent" });
    const future = { version: 2, future: { value: "kept" } };
    const malformed = { version: 1, voice: { kind: "provider", provider: "unknown" } };
    const reloaded = bookSchema.parse(JSON.parse(JSON.stringify({
      ...book, studioMetadata: future, characters: [{ ...character, studioMetadata: malformed }]
    })));
    expect(reloaded.studioMetadata).toEqual(future);
    expect(reloaded.characters[0]?.studioMetadata).toEqual(malformed);
    expect(readBookStudioMetadata(reloaded.studioMetadata)).toEqual({ status: "unsupported", version: 2 });
    expect(readCharacterStudioMetadata(reloaded.characters[0]?.studioMetadata)).toEqual({ status: "invalid" });
    const chapter = parseChapterFile(serializeChapter({ ...meta, studioMetadata: future }, "The ferry left.\n"), "chapter.md", meta);
    expect(chapter.meta.studioMetadata).toEqual(future);
    expect(readChapterStudioMetadata(chapter.meta.studioMetadata)).toEqual({ status: "unsupported", version: 2 });
    expect(chapter.content).toBe("The ferry left.\n");

    const extended = { ...CHAPTER_METADATA, futureField: "preserved", narration: [
      { ...CHAPTER_METADATA.narration[0], futureCueField: "kept" }, CHAPTER_METADATA.narration[1]
    ] };
    expect(readChapterStudioMetadata(extended)).toEqual({ status: "supported", metadata: extended });
    // New author input validation is strict; existing unknown extension fields must be preserved
    // by a checked merge rather than discarded by resaving a narrower projection.
    expect(chapterStudioMetadataSchema.safeParse(extended).success).toBe(false);
  });

  test("concurrent narrator or character voice choices remain whole, while independent tags merge", () => {
    const base = NARRATOR;
    const mine = { ...base, model: "another-model" };
    const theirs = { ...base, voice: "another-voice" };
    for (const path of [["studioMetadata", "narrator"], ["characters", CHARACTER_ID, "studioMetadata", "voice"]]) {
      const overlaps: string[] = [];
      expect(mergeValue(base, mine, theirs, path, overlaps)).toEqual({ value: theirs, mine });
      expect(overlaps).toEqual([path.join(".")]);
    }
    const before = { version: 1, tags: ["Ferry"], narrator: base };
    const edited = { ...before, tags: ["Opening"] };
    const fresh = { ...before, narrator: theirs };
    const overlaps: string[] = [];
    const merged = mergeValue(before, edited, fresh, ["studioMetadata"], overlaps);
    expect(merged.value).toEqual({ ...edited, narrator: theirs });
    expect(merged.mine).toEqual(merged.value);
    expect(overlaps).toEqual([]);

    for (const [path, field] of [
      [["studioMetadata"], "narrator"],
      [["characters", CHARACTER_ID, "studioMetadata"], "voice"]
    ] as const) {
      const initial = { version: 1, tags: ["Ferry"], [field]: base };
      const author = { ...initial, tags: ["Opening"] };
      for (const current of [
        { version: 2, future: { opaque: "retained" }, [field]: theirs },
        { version: 1, [field]: { kind: "provider", provider: "incomplete" }, unknown: "kept" }
      ]) {
        const envelopeOverlap: string[] = [];
        expect(mergeValue(initial, author, current, [...path], envelopeOverlap)).toEqual({ value: current, mine: author });
        expect(envelopeOverlap).toEqual([path.join(".")]);
      }
    }
  });

  test("hidden cues round-trip as YAML metadata, never prose or existing notes", () => {
    const meta = chapterMeta();
    const prose = "The hall was cold.\n";
    const raw = serializeChapter({ ...meta, studioMetadata: CHAPTER_METADATA }, prose);
    const parsed = parseChapterFile(raw, "chapter.md", meta);
    expect(parsed.hadFrontMatter).toBe(true);
    expect(readChapterStudioMetadata(parsed.meta.studioMetadata)).toEqual({ status: "supported", metadata: CHAPTER_METADATA });
    expect(parsed.meta.notes).toBe(meta.notes);
    expect(parsed.content).toBe(prose);
    expect(parsed.content).not.toContain("HIDDEN NARRATION CUE");
    expect(countWords(parsed.content)).toBe(4);
    expect(parseChapterFile(serializeChapter(parsed.meta, parsed.content), "chapter.md", meta)).toEqual(parsed);
  });

  test("existing checked saves and Studio archive transfer preserve author metadata and cue bytes outside the manuscript", async () => {
    const port = new InMemoryLibraryPort();
    const service = await LibraryService.open({ storage: port, runtime: port });
    const book = await service.createBook({ title: "The Ferry" });
    const chapter = await service.createChapter(book.id, { title: "The Door", content: "The hall was cold.\n" });
    const bookPath = toLibraryPath(["books", book.id, "book.json"]);
    const chapterPath = toLibraryPath(["books", book.id, "chapters", chapter.path]);
    const bookSnapshot = await port.readFile(bookPath);
    const chapterSnapshot = await port.readFile(chapterPath);
    if (!bookSnapshot || !chapterSnapshot) throw new Error("Missing fixture files");
    const encoder = new TextEncoder();
    // Seed the documented portable format directly; this does not claim a new create/edit UI exists.
    const character = characterSchema.parse({ id: CHARACTER_ID, name: "Ada", studioMetadata: CHARACTER_METADATA });
    const bookText = `${JSON.stringify({ ...book, studioMetadata: BOOK_METADATA, characters: [character] }, null, 2)}\n`;
    expect((await port.commitFile(bookPath, encoder.encode(bookText), { kind: "sha256", value: bookSnapshot.sha256 })).status).toBe("written");
    const parsed = parseChapterFile(new TextDecoder().decode(chapterSnapshot.bytes), chapter.path, chapterMeta());
    const chapterText = serializeChapter({ ...parsed.meta, studioMetadata: CHAPTER_METADATA }, parsed.content);
    expect((await port.commitFile(chapterPath, encoder.encode(chapterText), { kind: "sha256", value: chapterSnapshot.sha256 })).status).toBe("written");

    const detail = await service.readBook(book.id);
    expect(readBookStudioMetadata(detail.book.studioMetadata)).toEqual({ status: "supported", metadata: BOOK_METADATA });
    expect(readCharacterStudioMetadata(detail.book.characters[0]?.studioMetadata)).toEqual({ status: "supported", metadata: CHARACTER_METADATA });
    const current = detail.chapters[0];
    if (!current) throw new Error("Missing chapter");
    expect(readChapterStudioMetadata(current.studioMetadata)).toEqual({ status: "supported", metadata: CHAPTER_METADATA });
    await service.updateBook(book.id, { description: "An unrelated metadata edit." });
    const prose = "The hall was cold.\nAda waited.\n";
    const saved = await service.saveChapter(book.id, current.id, prose, { baseVersion: current.version, baseHash: current.hash });
    if (saved.status !== "saved") throw new Error("Checked save refused");
    expect(saved.chapter.studioMetadata).toEqual(CHAPTER_METADATA);
    expect(saved.chapter.content).toBe(prose);
    expect(saved.chapter.wordCount).toBe(6);

    const archive = await createLibraryArchive({ storage: port, runtime: port }, { appVersion: "0.1.0" });
    const chunks: Uint8Array[] = [];
    for await (const chunk of archive.chunks) chunks.push(chunk);
    const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const target = new InMemoryLibraryPort();
    await importLibraryArchive(archiveSourceFromBytes(bytes), target, target);
    for (const path of [bookPath, chapterPath]) {
      const source = await port.readFile(path);
      const destination = await target.readFile(path);
      expect(destination?.sha256).toBe(source?.sha256);
      expect(destination?.bytes).toEqual(source?.bytes);
    }
    const reopened = await LibraryService.open({ storage: target, runtime: target });
    const transfer = await reopened.readBook(book.id);
    expect(transfer.book.studioMetadata).toEqual(BOOK_METADATA);
    expect(transfer.book.characters[0]?.studioMetadata).toEqual(CHARACTER_METADATA);
    expect(transfer.chapters[0]?.studioMetadata).toEqual(CHAPTER_METADATA);
    expect(transfer.chapters[0]?.content).toBe(prose);
    expect(transfer.chapters[0]?.wordCount).toBe(6);
    expect(transfer.chapters[0]?.content).not.toContain("HIDDEN NARRATION CUE");
  });
});
