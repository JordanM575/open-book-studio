import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { historyReference } from "@ai-book-studio/core/library/history-restore";
import { createLibraryArchive } from "@ai-book-studio/core/archive/export";
import { archiveSourceFromBytes, importLibraryArchive } from "@ai-book-studio/core/archive/import";
import { toLibraryPath } from "@ai-book-studio/core/library/path";
import { LibraryService } from "@ai-book-studio/core/library/service";
import { LibraryPortError } from "@ai-book-studio/core/library/errors";
import type { CommitFileResult, FileExpectation, LibraryPath } from "@ai-book-studio/core/library/port";
import { DraftBuffer } from "../src/main/drafts";
import { createFileSystemEnvironment, FileSystemLibraryPort } from "../src/main/library/fs-port";
import { Library } from "../src/main/library/store";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "studio-restore-synthetic-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const source = (chapter: { version: number; hash: string }) => ({ status: "saved" as const, version: chapter.version, hash: chapter.hash });

test("desktop facade reopens durable undo and a racing draft remains available for normal conflict handling", async () => {
  const library = await Library.open(join(root, "library"));
  const book = await library.createBook({ title: "Synthetic restore" });
  const first = await library.createChapter(book.id, { title: "Door", content: "Named text" });
  const scope = { bookId: book.id, chapterId: first.id };
  const selected = await library.captureChapterHistory({ ...scope, label: "Milestone", source: source(first) });
  const edited = await library.saveChapter(book.id, first.id, "Before restore", { baseVersion: first.version, baseHash: first.hash });
  if (edited.status !== "saved") throw new Error("Fixture save failed");
  const drafts = new DraftBuffer();
  const restoring = library.restoreChapterHistory({ ...scope, selected: historyReference(selected), source: source(edited.chapter) });
  drafts.set({ ...scope, content: "Draft typed while restore runs", baseVersion: edited.chapter.version, baseHash: edited.chapter.hash });
  const restored = await restoring;
  expect(restored.status).toBe("saved");
  if (restored.status !== "saved") throw new Error("Restore failed");
  const reopened = await Library.open(library.root);
  expect(drafts.dirtyChapterIds()).toEqual([first.id]);
  expect(await reopened.reconcileChapterHistory({ ...scope, fileName: restored.intent.fileName })).toMatchObject({ undoAvailable: true });
  const undone = await reopened.undoChapterHistory({ ...scope, intent: historyReference(restored.intent), source: source(restored.chapter) });
  expect(undone.status).toBe("saved");
  expect((await reopened.readChapter(book.id, first.id)).content).toBe("Before restore\n");
  expect(drafts.dirtyChapterIds()).toEqual([first.id]);
  const flushed = await drafts.flushOne(reopened, book.id, first.id);
  expect(flushed?.status).toBe("conflict");
  if (flushed?.status !== "conflict") throw new Error("Racing draft must conflict");
  expect(await readFile(join(reopened.root, flushed.conflict.savedAs), "utf8")).toContain("Draft typed while restore runs");
  expect(await reopened.readChapterHistory({ ...scope, fileName: selected.fileName })).toEqual(selected);
});

test("filesystem failed finalization retains exact intent bytes and archive carries safety/intent through live and trash", async () => {
  class FinalizationFailure extends FileSystemLibraryPort {
    fail = false;
    prepared: Uint8Array | undefined;
    override async commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation): Promise<CommitFileResult> {
      if (path.includes("history") && new TextDecoder().decode(bytes).includes("kind: intent")) {
        if (this.fail && expected.kind === "sha256") throw new LibraryPortError("io", "Synthetic finalization fault");
        if (expected.kind === "absent") this.prepared = bytes.slice();
      }
      return super.commitFile(path, bytes, expected);
    }
  }
  const folder = join(root, "library");
  const environment = createFileSystemEnvironment(folder);
  const storage = new FinalizationFailure(folder);
  const service = await LibraryService.open({ ...environment, storage });
  const book = await service.createBook({ title: "Synthetic recovery transport" });
  const chapter = await service.createChapter(book.id, { title: "Door", content: "Selected text" });
  const scope = { bookId: book.id, chapterId: chapter.id };
  const selected = await service.captureChapterHistory({ ...scope, label: "Milestone", source: source(chapter) });
  const changed = await service.saveChapter(book.id, chapter.id, "Safety text", { baseVersion: chapter.version, baseHash: chapter.hash });
  if (changed.status !== "saved") throw new Error("Fixture failed");
  storage.fail = true;
  const result = await service.restoreChapterHistory({ ...scope, selected: historyReference(selected), source: source(changed.chapter) });
  expect(result.status).toBe("saved");
  if (result.status !== "saved") throw new Error("Restore failed");
  expect(result.finalized).toBe(false);
  if (!storage.prepared) throw new Error("Missing prepared bytes");
  expect(Array.from(await readFile(join(folder, "books", book.id, "history", chapter.id, result.intent.fileName)))).toEqual(Array.from(storage.prepared));
  const reopened = await Library.open(folder);
  expect(await reopened.reconcileChapterHistory({ ...scope, fileName: result.intent.fileName })).toMatchObject({ status: "restore-matches", undoAvailable: true });
  for (const trashed of [false, true]) {
    if (trashed) await service.deleteBook(book.id);
    const archive = await createLibraryArchive({ ...environment, storage }, { appVersion: "synthetic" });
    const records = archive.manifest.entries.filter((entry) => entry.path.includes(`/history/${chapter.id}/`));
    expect(records).toHaveLength(3);
    const chunks: Uint8Array[] = [];
    for await (const chunk of archive.chunks) chunks.push(chunk);
    const target = createFileSystemEnvironment(join(root, trashed ? "import-trash" : "import-live"));
    await importLibraryArchive(archiveSourceFromBytes(new Uint8Array(Buffer.concat(chunks))), target.storage, target.runtime);
    for (const record of records) {
      const path = toLibraryPath(record.path.split("/"));
      expect((await target.storage.readFile(path))?.bytes).toEqual((await storage.readFile(path))?.bytes);
    }
  }
});

// 032 T013 desktop restore fault pins (test-only). Each case asserts the typed
// refusal outcome AND byte-identity of the chapter file, history records and
// intent files before vs after, captured with node readFile/readdir.
const chapterFile = (folder: string, bookId: string, fileName: string) =>
  join(folder, "books", bookId, "chapters", fileName);
const historyDir = (folder: string, bookId: string, chapterId: string) =>
  join(folder, "books", bookId, "history", chapterId);
const historyFile = (folder: string, bookId: string, chapterId: string, fileName: string) =>
  join(historyDir(folder, bookId, chapterId), fileName);

test("T013 storage-full during restore refuses at the chapter boundary and offers no undo", async () => {
  class ChapterIoFault extends FileSystemLibraryPort {
    fail = false;
    override async commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation): Promise<CommitFileResult> {
      if (this.fail && path.includes("chapters")) throw new LibraryPortError("io", "Synthetic storage-full fault");
      return super.commitFile(path, bytes, expected);
    }
  }
  const folder = join(root, "library");
  const environment = createFileSystemEnvironment(folder);
  const storage = new ChapterIoFault(folder);
  const service = await LibraryService.open({ ...environment, storage });
  const book = await service.createBook({ title: "Synthetic storage fault" });
  const chapter = await service.createChapter(book.id, { title: "Door", content: "Selected text" });
  const scope = { bookId: book.id, chapterId: chapter.id };
  const selected = await service.captureChapterHistory({ ...scope, label: "Milestone", source: source(chapter) });
  const changed = await service.saveChapter(book.id, chapter.id, "Current text", { baseVersion: chapter.version, baseHash: chapter.hash });
  if (changed.status !== "saved") throw new Error("Fixture save failed");
  storage.fail = true;
  const chapterBefore = await readFile(chapterFile(folder, book.id, changed.chapter.path));
  const selectedBefore = await readFile(historyFile(folder, book.id, chapter.id, selected.fileName));
  const result = await service.restoreChapterHistory({ ...scope, selected: historyReference(selected), source: source(changed.chapter) });
  expect(result.status).toBe("uncertain");
  if (result.status !== "uncertain") throw new Error(`Expected an uncertain restore: ${JSON.stringify(result)}`);
  expect(result.stage).toBe("chapter");
  expect(result.code).toBe("io");
  if (!result.intent) throw new Error("Missing prepared intent");
  expect(result.intent.meta.kind).toBe("intent");
  if (result.intent.meta.kind !== "intent") throw new Error("Expected an intent record");
  expect(result.intent.meta.state).toBe("prepared");
  expect(result.intent.meta.result).toBeUndefined();
  expect(await readFile(chapterFile(folder, book.id, changed.chapter.path))).toEqual(chapterBefore);
  expect(await readFile(historyFile(folder, book.id, chapter.id, selected.fileName))).toEqual(selectedBefore);
  expect((await readdir(historyDir(folder, book.id, chapter.id))).sort()).toHaveLength(3);
  const reopened = await Library.open(folder);
  expect(await reopened.reconcileChapterHistory({ ...scope, fileName: result.intent.fileName }))
    .toMatchObject({ status: "base-matches", undoAvailable: false });
  expect(await readFile(chapterFile(folder, book.id, changed.chapter.path))).toEqual(chapterBefore);
});

test("T013 permission-loss during restore intent commit refuses with chapter and history bytes unchanged", async () => {
  class IntentPermissionFault extends FileSystemLibraryPort {
    override async commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation): Promise<CommitFileResult> {
      if (path.includes("history") && expected.kind === "absent" && new TextDecoder().decode(bytes).includes("kind: intent")) {
        throw new LibraryPortError("permission-required", "Synthetic permission fault");
      }
      return super.commitFile(path, bytes, expected);
    }
  }
  const folder = join(root, "library");
  const environment = createFileSystemEnvironment(folder);
  const service = await LibraryService.open({ ...environment, storage: new IntentPermissionFault(folder) });
  const book = await service.createBook({ title: "Synthetic permission fault" });
  const chapter = await service.createChapter(book.id, { title: "Door", content: "Selected text" });
  const scope = { bookId: book.id, chapterId: chapter.id };
  const selected = await service.captureChapterHistory({ ...scope, label: "Milestone", source: source(chapter) });
  const changed = await service.saveChapter(book.id, chapter.id, "Current text", { baseVersion: chapter.version, baseHash: chapter.hash });
  if (changed.status !== "saved") throw new Error("Fixture save failed");
  const chapterBefore = await readFile(chapterFile(folder, book.id, changed.chapter.path));
  const selectedBefore = await readFile(historyFile(folder, book.id, chapter.id, selected.fileName));
  const result = await service.restoreChapterHistory({ ...scope, selected: historyReference(selected), source: source(changed.chapter) });
  expect(result).toMatchObject({ status: "failed", stage: "intent", code: "permission-required" });
  if (result.status !== "failed") throw new Error(`Expected a failed restore: ${JSON.stringify(result)}`);
  expect(result.intent).toBeUndefined();
  expect(result.safety?.meta.kind).toBe("safety");
  expect(await readFile(chapterFile(folder, book.id, changed.chapter.path))).toEqual(chapterBefore);
  expect(await readFile(historyFile(folder, book.id, chapter.id, selected.fileName))).toEqual(selectedBefore);
  expect((await readdir(historyDir(folder, book.id, chapter.id))).sort()).toHaveLength(2);
  expect((await service.listChapterHistory(scope)).records.every((record) => record.meta.kind !== "intent")).toBe(true);
});

test("T013 corrupt selected record refuses before any chapter write and keeps the corrupt bytes", async () => {
  const library = await Library.open(join(root, "library"));
  const book = await library.createBook({ title: "Synthetic corrupt record" });
  const first = await library.createChapter(book.id, { title: "Door", content: "Selected text" });
  const scope = { bookId: book.id, chapterId: first.id };
  const selected = await library.captureChapterHistory({ ...scope, label: "Milestone", source: source(first) });
  const changed = await library.saveChapter(book.id, first.id, "Current text", { baseVersion: first.version, baseHash: first.hash });
  if (changed.status !== "saved") throw new Error("Fixture save failed");
  const recordPath = historyFile(library.root, book.id, first.id, selected.fileName);
  const corrupt = Buffer.from("{synthetic garbage: not a history record}\n", "utf8");
  await writeFile(recordPath, corrupt);
  const chapterBefore = await readFile(chapterFile(library.root, book.id, changed.chapter.path));
  const filesBefore = (await readdir(historyDir(library.root, book.id, first.id))).sort();
  const result = await library.restoreChapterHistory({ ...scope, selected: historyReference(selected), source: source(changed.chapter) });
  expect(result).toMatchObject({ status: "failed", stage: "preflight", code: "corrupt" });
  if (result.status !== "failed") throw new Error(`Expected a failed restore: ${JSON.stringify(result)}`);
  expect(result.intent).toBeUndefined();
  expect(result.safety).toBeUndefined();
  expect(await readFile(chapterFile(library.root, book.id, changed.chapter.path))).toEqual(chapterBefore);
  expect(await readFile(recordPath)).toEqual(corrupt);
  expect((await readdir(historyDir(library.root, book.id, first.id))).sort()).toEqual(filesBefore);
});

test("T013 restore cancellation refuses quietly when already aborted and after intent publication", async () => {
  const library = await Library.open(join(root, "library"));
  const book = await library.createBook({ title: "Synthetic cancellation" });
  const first = await library.createChapter(book.id, { title: "Door", content: "Selected text" });
  const scope = { bookId: book.id, chapterId: first.id };
  const selected = await library.captureChapterHistory({ ...scope, label: "Milestone", source: source(first) });
  const changed = await library.saveChapter(book.id, first.id, "Current text", { baseVersion: first.version, baseHash: first.hash });
  if (changed.status !== "saved") throw new Error("Fixture save failed");
  const chapterBefore = await readFile(chapterFile(library.root, book.id, changed.chapter.path));
  const selectedBefore = await readFile(historyFile(library.root, book.id, first.id, selected.fileName));
  const aborted = new AbortController();
  aborted.abort();
  const refused = await library.restoreChapterHistory(
    { ...scope, selected: historyReference(selected), source: source(changed.chapter) }, aborted.signal);
  expect(refused.status).toBe("canceled");
  if (refused.status !== "canceled") throw new Error(`Expected a canceled restore: ${JSON.stringify(refused)}`);
  expect(refused.intent).toBeUndefined();
  expect(refused.safety).toBeUndefined();
  expect(await readFile(chapterFile(library.root, book.id, changed.chapter.path))).toEqual(chapterBefore);
  expect(await readFile(historyFile(library.root, book.id, first.id, selected.fileName))).toEqual(selectedBefore);
  expect(await readdir(historyDir(library.root, book.id, first.id))).toHaveLength(1);

  class AbortAfterIntent extends FileSystemLibraryPort {
    constructor(root: string, private readonly controller: AbortController) { super(root); }
    override async commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation): Promise<CommitFileResult> {
      const result = await super.commitFile(path, bytes, expected);
      if (path.includes("history") && expected.kind === "absent" && new TextDecoder().decode(bytes).includes("kind: intent")) {
        this.controller.abort();
      }
      return result;
    }
  }
  const folder = join(root, "late-cancel");
  const environment = createFileSystemEnvironment(folder);
  const controller = new AbortController();
  const service = await LibraryService.open({ ...environment, storage: new AbortAfterIntent(folder, controller) });
  const late = await service.createBook({ title: "Synthetic late cancellation" });
  const chapter = await service.createChapter(late.id, { title: "Door", content: "Selected text" });
  const lateScope = { bookId: late.id, chapterId: chapter.id };
  const lateSelected = await service.captureChapterHistory({ ...lateScope, label: "Milestone", source: source(chapter) });
  const lateChanged = await service.saveChapter(late.id, chapter.id, "Current text", { baseVersion: chapter.version, baseHash: chapter.hash });
  if (lateChanged.status !== "saved") throw new Error("Fixture save failed");
  const lateChapterBefore = await readFile(chapterFile(folder, late.id, lateChanged.chapter.path));
  const lateSelectedBefore = await readFile(historyFile(folder, late.id, chapter.id, lateSelected.fileName));
  const lateResult = await service.restoreChapterHistory(
    { ...lateScope, selected: historyReference(lateSelected), source: source(lateChanged.chapter) }, controller.signal);
  expect(lateResult.status).toBe("canceled");
  if (lateResult.status !== "canceled") throw new Error(`Expected a canceled restore: ${JSON.stringify(lateResult)}`);
  expect(lateResult.safety?.meta.kind).toBe("safety");
  expect(lateResult.intent?.meta.kind).toBe("intent");
  expect(await readFile(chapterFile(folder, late.id, lateChanged.chapter.path))).toEqual(lateChapterBefore);
  expect(await readFile(historyFile(folder, late.id, chapter.id, lateSelected.fileName))).toEqual(lateSelectedBefore);
  expect(await readdir(historyDir(folder, late.id, chapter.id))).toHaveLength(3);
});

test("T013 stale undo after an external rewrite refuses and preserves the external bytes and intent", async () => {
  const folder = join(root, "library");
  const library = await Library.open(folder);
  const book = await library.createBook({ title: "Synthetic stale undo" });
  const first = await library.createChapter(book.id, { title: "Door", content: "Selected text" });
  const scope = { bookId: book.id, chapterId: first.id };
  const selected = await library.captureChapterHistory({ ...scope, label: "Milestone", source: source(first) });
  const changed = await library.saveChapter(book.id, first.id, "Before restore", { baseVersion: first.version, baseHash: first.hash });
  if (changed.status !== "saved") throw new Error("Fixture save failed");
  const restored = await library.restoreChapterHistory({ ...scope, selected: historyReference(selected), source: source(changed.chapter) });
  expect(restored.status).toBe("saved");
  if (restored.status !== "saved") throw new Error(`Restore failed: ${JSON.stringify(restored)}`);
  const outside = await Library.open(folder);
  const external = await outside.saveChapter(book.id, first.id, "Outside writer owns these words",
    { baseVersion: restored.chapter.version, baseHash: restored.chapter.hash });
  expect(external.status).toBe("saved");
  if (external.status !== "saved") throw new Error(`Outside save failed: ${JSON.stringify(external)}`);
  const externalBytes = await readFile(chapterFile(folder, book.id, external.chapter.path));
  const intentBefore = await readFile(historyFile(folder, book.id, first.id, restored.intent.fileName));
  const safetyBefore = await readFile(historyFile(folder, book.id, first.id, restored.safety.fileName));
  const undone = await library.undoChapterHistory({ ...scope, intent: historyReference(restored.intent), source: source(restored.chapter) });
  expect(undone.status).toBe("conflict");
  if (undone.status !== "conflict") throw new Error(`Expected a refused undo: ${JSON.stringify(undone)}`);
  expect(await readFile(chapterFile(folder, book.id, external.chapter.path))).toEqual(externalBytes);
  expect(await readFile(historyFile(folder, book.id, first.id, restored.intent.fileName))).toEqual(intentBefore);
  expect(await readFile(historyFile(folder, book.id, first.id, restored.safety.fileName))).toEqual(safetyBefore);
  expect(await library.reconcileChapterHistory({ ...scope, fileName: restored.intent.fileName }))
    .toMatchObject({ status: "changed", undoAvailable: false });
});

test("T013 restore and undo with a history reference from a different chapter refuse without mutation", async () => {
  const library = await Library.open(join(root, "library"));
  const book = await library.createBook({ title: "Synthetic wrong identity" });
  const alpha = await library.createChapter(book.id, { title: "Alpha", content: "Alpha selected" });
  const bravo = await library.createChapter(book.id, { title: "Bravo", content: "Bravo selected" });
  const alphaScope = { bookId: book.id, chapterId: alpha.id };
  const bravoScope = { bookId: book.id, chapterId: bravo.id };
  const alphaSelected = await library.captureChapterHistory({ ...alphaScope, label: "Milestone alpha", source: source(alpha) });
  const bravoSelected = await library.captureChapterHistory({ ...bravoScope, label: "Milestone bravo", source: source(bravo) });
  const alphaChanged = await library.saveChapter(book.id, alpha.id, "Alpha current", { baseVersion: alpha.version, baseHash: alpha.hash });
  if (alphaChanged.status !== "saved") throw new Error("Fixture save failed");
  expect((await readdir(historyDir(library.root, book.id, alpha.id))).sort()).not.toContain(bravoSelected.fileName);
  const alphaChapterBefore = await readFile(chapterFile(library.root, book.id, alphaChanged.chapter.path));
  const bravoChapterBefore = await readFile(chapterFile(library.root, book.id, bravo.path));
  const alphaSelectedBefore = await readFile(historyFile(library.root, book.id, alpha.id, alphaSelected.fileName));
  const bravoSelectedBefore = await readFile(historyFile(library.root, book.id, bravo.id, bravoSelected.fileName));
  const alphaFilesBefore = (await readdir(historyDir(library.root, book.id, alpha.id))).sort();
  const bravoFilesBefore = (await readdir(historyDir(library.root, book.id, bravo.id))).sort();
  const restore = await library.restoreChapterHistory(
    { ...alphaScope, selected: historyReference(bravoSelected), source: source(alphaChanged.chapter) });
  expect(restore).toMatchObject({ status: "failed", stage: "preflight", code: "not-found" });
  const undo = await library.undoChapterHistory(
    { ...alphaScope, intent: historyReference(bravoSelected), source: source(alphaChanged.chapter) });
  expect(undo).toMatchObject({ status: "failed", stage: "preflight", code: "not-found" });
  expect(await readFile(chapterFile(library.root, book.id, alphaChanged.chapter.path))).toEqual(alphaChapterBefore);
  expect(await readFile(chapterFile(library.root, book.id, bravo.path))).toEqual(bravoChapterBefore);
  expect(await readFile(historyFile(library.root, book.id, alpha.id, alphaSelected.fileName))).toEqual(alphaSelectedBefore);
  expect(await readFile(historyFile(library.root, book.id, bravo.id, bravoSelected.fileName))).toEqual(bravoSelectedBefore);
  expect((await readdir(historyDir(library.root, book.id, alpha.id))).sort()).toEqual(alphaFilesBefore);
  expect((await readdir(historyDir(library.root, book.id, bravo.id))).sort()).toEqual(bravoFilesBefore);
});
