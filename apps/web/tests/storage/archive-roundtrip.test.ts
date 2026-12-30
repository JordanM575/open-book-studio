import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { IDBFactory } from "fake-indexeddb";
import { unzipSync, strFromU8 } from "fflate";
import type { Result, StudioApi } from "@ai-book-studio/core/ipc";
import { bookChanges } from "@ai-book-studio/core/library/book-merge";
import { chapterPath } from "@ai-book-studio/core/library/paths";
import { sidecarPath } from "@ai-book-studio/core/planning/checked-sidecar";
import { countWords } from "@ai-book-studio/core/words";
import { encodeMarkdownManuscript } from "@ai-book-studio/core/manuscript-export";
import { parseChapterFile, serializeChapterEnvelope } from "@ai-book-studio/core/markdown";
import type { Character } from "@ai-book-studio/core/schema";
import { matterHash, newMatterSection, NO_MATTER } from "@ai-book-studio/core/matter";
import { createBrowserStudioApi } from "../../src/runtime/browser-api";
import { BrowserLibraries } from "../../src/runtime/browser-libraries";
import { readStorageSetting, resetIndexedDbConnection } from "../../src/storage/indexeddb";
import { FakeDirectory } from "./support/fake-directory";

const NativeFile = globalThis.File;
const registered = typeof document === "undefined";
if (registered) GlobalRegistrator.register({ url: "http://localhost" });
afterAll(() => { if (registered) GlobalRegistrator.unregister(); });

function must<T>(value: T | undefined | null): T {
  if (value == null) throw new Error("Synthetic backup fixture incomplete.");
  return value;
}
function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function inventory(root: FakeDirectory) {
  const files: Array<{ path: string; size: number; sha256: string; lastModified: number }> = [];
  const dirs: string[] = [];
  function visit(dir: FakeDirectory, prefix: string): void {
    for (const [name, file] of dir.files) files.push({ path: prefix + name, size: file.bytes.length, sha256: sha(file.bytes), lastModified: file.lastModified });
    for (const [name, child] of dir.directories) { dirs.push(prefix + name); visit(child, `${prefix}${name}/`); }
  }
  visit(root, "");
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), dirs: dirs.sort() };
}
function profile(root: FakeDirectory): void {
  // Independent OPFS-like directory AND a separately instantiated IndexedDB database.
  resetIndexedDbConnection();
  Object.defineProperty(globalThis, "indexedDB", { value: new IDBFactory(), configurable: true });
  Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { storage: { getDirectory: async () => root, persist: async () => true, estimate: async () => ({ usage: 0, quota: 1_000_000 }) } }, configurable: true });
}
async function chapterWith(studio: StudioApi, bookId: string, title: string, content: string) {
  const created = value(await studio.chapters.create(bookId, { title }));
  const result = value(await studio.chapters.save({ bookId, chapterId: created.id, content, baseVersion: created.version, baseHash: created.hash }));
  if (result.status !== "saved") throw new Error("Initial fixture save conflicted.");
  return result.chapter;
}

/** The source and destination in this test are separate synthetic profiles, not real OPFS/native Files. */
test("a late mixed-language saved edit survives an actual archive ZIP into an independent clean browser profile", async () => {
  const source = new FakeDirectory("source-profile");
  const external = new FakeDirectory("external-selected-copy");
  const target = new FakeDirectory("destination-profile");
  const globals = ["indexedDB", "navigator", "isSecureContext"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const pickerWindow = window as unknown as { showSaveFilePicker?: unknown };
  const oldPicker = Object.getOwnPropertyDescriptor(pickerWindow, "showSaveFilePicker");
  const oldClick = HTMLInputElement.prototype.click;
  let sourceTouchesAfterRetirement = 0;
  function retire(dir: FakeDirectory): void {
    const denied = () => { sourceTouchesAfterRetirement += 1; throw new Error("Retired source profile was accessed."); };
    dir.getDirectoryHandle = denied;
    dir.getFileHandle = denied;
    dir.entries = denied;
    dir.removeEntry = denied;
    dir.hooks.onRead = denied;
    for (const child of dir.directories.values()) retire(child);
  }
  try {
    profile(source);
    expect(await readStorageSetting("library-selection")).toBeNull();
    const seeded = await (async () => {
      const libraries = new BrowserLibraries();
      const info = await libraries.openBrowserStorage();
      const studio = createBrowserStudioApi(libraries);
      const book = value(await studio.books.create({ title: "Synthetic ferry / الميناء", description: "Mixed-language synthetic backup" }));
      // These are synthetic portable author references, never a provider credential or a local connection.
      const narrator = { kind: "provider", provider: "fixture-provider", model: "fixture-model", voice: "SYNTHETIC_PRIVATE_NARRATOR" } as const;
      const voice = { kind: "device", voiceURI: "SYNTHETIC_PRIVATE_LOCAL_VOICE", localService: true } as const;
      const bookMetadata = { version: 1, tags: ["SYNTHETIC_PRIVATE_BOOK_TAG"], narrator, unknownBookDetail: { retained: ["Exact"] } };
      const characterMetadata = { version: 1, tags: ["SYNTHETIC_PRIVATE_CHARACTER_TAG"], unknownCharacterDetail: { retained: ["Case"] } };
      const cast: Character = { id: "char_backup00001", name: "ليلى / Layla", role: "Guide", description: "Synthetic character.", motivations: "Return.", notes: "Keep this.", studioMetadata: characterMetadata };
      const metadataSeed = value(await studio.books.edit(book.id, bookChanges(book, { studioMetadata: bookMetadata, characters: [cast] })));
      if (metadataSeed.status !== "saved") throw new Error("Synthetic portable details did not save");
      expect(metadataSeed.book.studioMetadata).toEqual(bookMetadata);
      expect(metadataSeed.book.characters).toEqual([cast]);
      const characterVoice = { ...cast, studioMetadata: { ...characterMetadata, voice } };
      const assigned = value(await studio.books.edit(book.id, bookChanges(metadataSeed.book, { characters: [characterVoice] })));
      if (assigned.status !== "saved") throw new Error("Synthetic character voice did not save");
      expect(assigned.book.characters).toEqual([characterVoice]);
      expect(assigned.book.studioMetadata).toEqual(bookMetadata);
      const first = await chapterWith(studio, book.id, "Fog / ضباب", "First saved draft.\nليلى: ١٢ 🌙\n");
      const second = await chapterWith(studio, book.id, "Tide / 潮", "航海—café—مرحبا.\n");
      // Verify the actual shared whitespace estimate, not linguistic segmentation.
      // This target's first quarter is 16; punctuation spacing alone will cross it.
      const goals = libraries.require().goals;
      const absentGoal = await goals.read(book.id);
      expect(absentGoal.data).toBeNull();
      const setGoal = await goals.save({ bookId: book.id, source: absentGoal.source, baselineJson: absentGoal.baselineJson,
        draft: { kind: "set-goal", targetWords: 64 } });
      if (setGoal.status !== "saved") throw new Error("Synthetic goal did not save.");
      const savedGoal = await goals.read(book.id);
      expect(savedGoal).toEqual(setGoal.current);
      expect(savedGoal.data).toEqual({ schemaVersion: 1, bookId: book.id, revision: 1, targetWords: 64 });
      expect(countWords(first.content)).toBe(6);
      expect(countWords(second.content)).toBe(1);
      expect(await goals.progress(book.id)).toEqual({ status: "complete", bookId: book.id, targetWords: 64, savedWords: 7, remaining: 57 });
      value(await studio.books.update(book.id, { description: "Updated synthetic metadata – café" }));
      const matterSave = await libraries.require().saveMatter(book.id, { ...NO_MATTER, sections: [newMatterSection("dedication", "mat_ferry01", "For Zoë / أمينة.")] }, { baseVersion: 0, baseHash: await matterHash(null) });
      expect(matterSave.status).toBe("saved");
      const late = "LATEST-SAVED: ليلى عادت إلى الميناء 🌙\n海の物語 — café — naïve.\n";
      const revised = value(await studio.chapters.save({ bookId: book.id, chapterId: first.id, content: late, baseVersion: first.version, baseHash: first.hash }));
      if (revised.status !== "saved") throw new Error("Late fixture save conflicted.");
      expect(revised.chapter.version).toBe(first.version + 1);
      expect(revised.chapter.hash).not.toBe(first.hash);
      expect(countWords(revised.chapter.content)).toBe(11);
      expect(await goals.progress(book.id)).toEqual({ status: "complete", bookId: book.id, targetWords: 64, savedWords: 12, remaining: 52 });
      const spaced = "航海 — café — مرحبا.\n";
      expect(spaced.replace(/\s+/gu, "")).toBe(second.content.replace(/\s+/gu, ""));
      expect(countWords(spaced)).toBe(5);
      const spacedSave = value(await studio.chapters.save({ bookId: book.id, chapterId: second.id, content: spaced,
        baseVersion: second.version, baseHash: second.hash }));
      if (spacedSave.status !== "saved") throw new Error("Synthetic punctuation spacing save conflicted.");
      expect(spacedSave.chapter.content).toBe(spaced);
      expect(spacedSave.chapter.wordCount).toBe(5);
      expect(spacedSave.chapter.version).toBe(second.version + 1);
      const goalProgress = { status: "complete", bookId: book.id, targetWords: 64, savedWords: 16, remaining: 48 } as const;
      expect(await goals.progress(book.id)).toEqual(goalProgress);
      // Simulate another portable-folder writer before the archive: this checked raw fixture
      // does not assume the not-yet-shipping author narration UI/IPC exists.
      const hidden = "SYNTHETIC_PRIVATE_NARRATION_CUE";
      const chapterMetadata = { version: 1, tags: ["SYNTHETIC_PRIVATE_CHAPTER_TAG"], narration: [{ id: "cue_backup00001", speaker: { kind: "character", characterId: cast.id }, text: hidden }], unknownChapterDetail: { retained: ["Exact"] } };
      const path = chapterPath(book.id, revised.chapter.path);
      const port = libraries.requirePort();
      const beforeCue = must(await port.readFile(path));
      expect(sha(beforeCue.bytes)).toBe(revised.chapter.hash);
      const { content, path: _path, hash: _hash, wordCount: _wordCount, ...fallback } = revised.chapter;
      const parsed = parseChapterFile(new TextDecoder("utf-8", { fatal: true }).decode(beforeCue.bytes), revised.chapter.path, fallback);
      expect(parsed.hadFrontMatter).toBe(true);
      expect(parsed.content).toBe(content);
      expect(content).toBe(late);
      const cueBytes = new TextEncoder().encode(serializeChapterEnvelope({ ...parsed.meta, version: parsed.meta.version + 1, studioMetadata: chapterMetadata }, parsed.content));
      const cueWrite = await port.commitFile(path, cueBytes, { kind: "sha256", value: beforeCue.sha256 });
      expect(cueWrite.status).toBe("written");
      expect(sha(must(await port.readFile(path)).bytes)).toBe(sha(cueBytes));
      const expected = value(await studio.books.open(book.id));
      expect(expected.book.studioMetadata).toEqual(bookMetadata);
      expect(expected.book.characters).toEqual([characterVoice]);
      expect(expected.chapters[0]?.studioMetadata).toEqual(chapterMetadata);
      expect(expected.chapters[0]?.version).toBe(revised.chapter.version + 1);
      expect(expected.chapters[0]?.hash).toBe(sha(cueBytes));
      const ordinary = encodeMarkdownManuscript(expected);
      const publication = new TextDecoder("utf-8", { fatal: true }).decode(ordinary);
      expect(publication).toContain(late.trimEnd());
      expect(publication).toContain("航海 — café — مرحبا.");
      expect(publication).toContain("For Zoë / أمينة.");
      expect(publication).not.toContain("SYNTHETIC_PRIVATE_");
      expect(expected.book.matter).toMatchObject({ version: 1, sections: [{ id: "mat_ferry01", kind: "dedication", text: "For Zoë / أمينة." }] });
      expect(expected.chapters.map(chapter => chapter.id)).toEqual([first.id, second.id]);
      expect(expected.chapters[0]?.content).toBe(late);
      expect(expected.chapterReadIssues).toEqual([]);
      expect(expected.chapters.map(chapter => chapter.wordCount)).toEqual([11, 5]);
      expect(await goals.read(book.id)).toEqual(savedGoal);
      expect(await goals.progress(book.id)).toEqual(goalProgress);
      const goalPath = sidecarPath(book.id, "goals");
      const goalBytes = must(await port.readFile(goalPath));
      expect(savedGoal.source).toEqual({ kind: "sha256", revision: 1, value: sha(goalBytes.bytes) });
      const sourceBefore = inventory(source);
      const disk = must(must(source.directories.get("libraries")).directories.get(info.root.slice("browser://".length)));
      const portableFiles = inventory(disk).files.filter(file => file.path !== "library.json" && !file.path.startsWith(".studio/"));
      const chunks: Uint8Array[] = [];
      let closes = 0, aborts = 0, requests = 0;
      const name = "independent-synthetic-library.zip";
      Object.defineProperty(pickerWindow, "showSaveFilePicker", { configurable: true, value: async () => {
        requests += 1;
        return { name, async createWritable() {
          return {
            async write(bytes: Uint8Array) { chunks.push(bytes.slice()); },
            async close() { closes += 1; external.files.set(name, { bytes: Uint8Array.from(Buffer.concat(chunks)), lastModified: 1 }); },
            async abort() { aborts += 1; }
          };
        } };
      } });
      const outcome = must(value(await studio.library.exportArchive()));
      expect(outcome.path).toBe(name);
      expect(requests).toBe(1);
      expect(closes).toBe(1);
      expect(aborts).toBe(0);
      expect(chunks.length).toBeGreaterThan(1);
      const zipped = must(external.files.get(name)).bytes.slice();
      const archive = unzipSync(zipped);
      const manifest = JSON.parse(strFromU8(must(archive["manifest.json"]))) as { entries: Array<{ path: string; size: number; sha256: string }>; entryCount: number; expandedBytes: number; formatVersion: number };
      expect(manifest.formatVersion).toBe(1);
      expect(manifest.entryCount).toBe(outcome.entryCount);
      expect(manifest.expandedBytes).toBe(outcome.expandedBytes);
      expect(manifest.entries).toEqual(portableFiles.map(({ path, size, sha256 }) => ({ path, size, sha256 })));
      expect(Object.keys(archive).filter(path => path !== "manifest.json").sort()).toEqual(manifest.entries.map(entry => entry.path).sort());
      for (const entry of manifest.entries) {
        const actual = must(archive[entry.path]);
        expect(actual.byteLength).toBe(entry.size);
        expect(sha(actual)).toBe(entry.sha256);
      }
      expect(must(archive[goalPath.join("/")])).toEqual(new Uint8Array(goalBytes.bytes));
      expect(inventory(source)).toEqual(sourceBefore);
      return { expected, ordinary, savedGoal, goalProgress, goalPath, goalBytes, sourceBefore, sourceDevice: info.deviceId, sourceLibrary: info.root, name, manifest, zipped };
    })();
    // No source service/port is passed to the destination. Source I/O must fail if reached.
    retire(source);
    profile(target);
    expect(await readStorageSetting("library-selection")).toBeNull();
    const restored = new BrowserLibraries();
    await restored.restore();
    expect(restored.info()).toBeNull();
    expect(inventory(target)).toEqual({ files: [], dirs: [] });
    // The only transport is a new File made from the previously closed external ZIP bytes.
    const transported = new NativeFile([must(external.files.get(seeded.name)).bytes.slice()], seeded.name, { type: "application/zip" });
    expect(sha(new Uint8Array(await transported.arrayBuffer()))).toBe(sha(seeded.zipped));
    HTMLInputElement.prototype.click = function () {
      if (this.type !== "file") return;
      Object.defineProperty(this, "files", { value: [transported], configurable: true });
      this.dispatchEvent(new Event("change"));
    };
    const destination = createBrowserStudioApi(restored);
    const imported = must(value(await destination.library.importArchive()));
    expect(imported.bookCount).toBe(1);
    expect(imported.library.root).not.toBe(seeded.sourceLibrary);
    expect(imported.library.deviceId).not.toBe(seeded.sourceDevice);
    const bookId = seeded.expected.book.id;
    expect(value(await destination.books.list()).map(book => book.id)).toEqual([bookId]);
    expect(value(await destination.books.open(bookId))).toEqual(seeded.expected);
    expect(await restored.require().goals.read(bookId)).toEqual(seeded.savedGoal);
    expect(await restored.require().goals.progress(bookId)).toEqual(seeded.goalProgress);
    expect(must(await restored.requirePort().readFile(seeded.goalPath)).bytes).toEqual(seeded.goalBytes.bytes);
    const destinationDisk = must(must(target.directories.get("libraries")).directories.get(imported.library.root.slice("browser://".length)));
    const importedFiles = new Map(inventory(destinationDisk).files.map(file => [file.path, file]));
    for (const entry of seeded.manifest.entries) {
      expect(must(importedFiles.get(entry.path)).sha256).toBe(entry.sha256);
      expect(must(importedFiles.get(entry.path)).size).toBe(entry.size);
    }
    // Fresh service from the destination selection (not a new OS process).
    const reopened = new BrowserLibraries();
    await reopened.restore();
    expect(reopened.service).not.toBe(restored.service);
    const final = value(await createBrowserStudioApi(reopened).books.open(bookId));
    expect(final).toEqual(seeded.expected);
    expect(await reopened.require().goals.read(bookId)).toEqual(seeded.savedGoal);
    expect(await reopened.require().goals.progress(bookId)).toEqual(seeded.goalProgress);
    expect(must(await reopened.requirePort().readFile(seeded.goalPath)).bytes).toEqual(seeded.goalBytes.bytes);
    const reopenedOrdinary = encodeMarkdownManuscript(final);
    expect(reopenedOrdinary).toEqual(seeded.ordinary);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(reopenedOrdinary)).not.toContain("SYNTHETIC_PRIVATE_");
    expect(sourceTouchesAfterRetirement).toBe(0);
    expect(inventory(source)).toEqual(seeded.sourceBefore);
    expect(sha(must(external.files.get(seeded.name)).bytes)).toBe(sha(seeded.zipped));
    if (process.env.STUDIO_SYNTHETIC_BACKUP_EVIDENCE === "1") {
      // Opt-in bounded synthetic diagnostic only; never writes a path chosen by an environment variable.
      console.log(`SYNTHETIC_ARCHIVE_BASE64:${Buffer.from(seeded.zipped).toString("base64")}`);
      console.log(`SYNTHETIC_ARCHIVE_RESULT:${JSON.stringify({ archiveSha256: sha(seeded.zipped), archiveBytes: seeded.zipped.length, entryCount: seeded.manifest.entryCount, expandedBytes: seeded.manifest.expandedBytes, sourceDevice: seeded.sourceDevice, destinationDevice: imported.library.deviceId, sourceLibrary: seeded.sourceLibrary, destinationLibrary: imported.library.root, sourceTouchesAfterRetirement, sourceBefore: seeded.sourceBefore, sourceAfter: inventory(source), imported: final })}`);
    }
  } finally {
    HTMLInputElement.prototype.click = oldClick;
    if (oldPicker) Object.defineProperty(pickerWindow, "showSaveFilePicker", oldPicker);
    else Reflect.deleteProperty(pickerWindow, "showSaveFilePicker");
    resetIndexedDbConnection();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});
