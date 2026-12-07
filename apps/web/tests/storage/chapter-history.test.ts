import "fake-indexeddb/auto";
import { afterEach, describe, expect, test } from "bun:test";
import type { Result, StudioApi } from "@ai-book-studio/core/ipc";
import { HISTORY_RESTORE_GATE_MESSAGE, type HistoryListing } from "@ai-book-studio/core/library/history";
import { createBrowserStudioApi } from "../../src/runtime/browser-api";
import { BrowserLibraries } from "../../src/runtime/browser-libraries";
import { FakeDirectory } from "./support/fake-directory";

/**
 * Saved-only chapter history over the real browser storage adapter (spec 032 T005).
 *
 * The shared dialog mounts itself when `window.studio.history` exists. These checks drive that
 * exact surface against site storage: capture, list, open and compare must work on a confirmed
 * saved chapter, must never touch its bytes, and must refuse renderer-supplied paths, unsaved
 * drafts and failed saves with typed, author-readable errors.
 */

type Global = { navigator?: unknown; isSecureContext?: boolean; window?: unknown };
const globals = globalThis as Global;
const originalNavigator = globals.navigator;
const originalSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");

afterEach(() => {
  if (originalNavigator === undefined) delete globals.navigator;
  else globals.navigator = originalNavigator;
  if (originalSecure) Object.defineProperty(globalThis, "isSecureContext", originalSecure);
  else delete globals.isSecureContext;
});

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected success, got ${result.error.code}: ${result.error.message}`);
  return result.data;
}

function refusal(result: Result<unknown>): string {
  if (result.ok) throw new Error("expected a refusal, got success");
  expect(result.error.message.length).toBeGreaterThan(0);
  return result.error.code;
}

function restoreFamily(history: NonNullable<StudioApi["history"]>) {
  if (!history.restore || !history.undo || !history.reconcile) {
    throw new Error("the browser API does not expose restore, undo and reconcile");
  }
  return { restore: history.restore, undo: history.undo, reconcile: history.reconcile };
}

function gateRefusal(result: Result<unknown>): void {
  expect(refusal(result)).toBe("saved-source-required");
  if (result.ok) throw new Error("expected a refusal, got success");
  expect(result.error.message).toBe(HISTORY_RESTORE_GATE_MESSAGE);
}

async function setup() {
  const root = new FakeDirectory("synthetic-history");
  Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true });
  globals.navigator = {
    storage: {
      getDirectory: async () => root,
      persist: async () => true,
      estimate: async () => ({ usage: 0, quota: 1_000_000 })
    }
  };
  const libraries = new BrowserLibraries();
  await libraries.openBrowserStorage();
  const studio = createBrowserStudioApi(libraries);
  const book = value(await studio.books.create({ title: "Browser chapter history" }));
  const created = value(await studio.chapters.create(book.id, { title: "One" }));
  const saved = value(
    await studio.chapters.save({
      bookId: book.id,
      chapterId: created.id,
      content: "The tide came in at dusk.\n",
      baseVersion: created.version,
      baseHash: created.hash
    })
  );
  if (saved.status !== "saved") throw new Error("the first save of a new chapter conflicted");
  const history = studio.history;
  if (!history) throw new Error("the browser API does not expose chapter history");

  const libraryRoot = await (await root.getDirectoryHandle("libraries")).getDirectoryHandle(
    libraries.rootLabel().replace("browser://", "")
  );
  const bookDir = await (await libraryRoot.getDirectoryHandle("books")).getDirectoryHandle(book.id);
  const scope = { bookId: book.id, chapterId: saved.chapter.id };
  const source = { status: "saved" as const, version: saved.chapter.version, hash: saved.chapter.hash };
  return { root, libraries, studio, history, book, chapter: saved.chapter, bookDir, scope, source };
}

async function chapterState(studio: StudioApi, bookId: string, chapterId: string) {
  const detail = value(await studio.books.open(bookId));
  const chapter = detail.chapters.find((entry) => entry.id === chapterId);
  if (!chapter) throw new Error("the saved chapter disappeared");
  return { content: chapter.content, version: chapter.version, hash: chapter.hash };
}

describe("chapter history over browser storage", () => {
  test("capture, list, read and compare work on the confirmed saved chapter", async () => {
    const { studio, history, book, chapter, scope, source } = await setup();
    const before = await chapterState(studio, book.id, chapter.id);

    const captured = value(
      await history.capture({ ...scope, label: "First draft", source })
    );
    expect(captured.meta.label).toBe("First draft");
    expect(captured.meta.sourceVersion).toBe(chapter.version);

    const listing = value(await history.list(scope));
    expect(listing.issues).toEqual([]);
    expect(listing.records.map((record) => record.fileName)).toContain(captured.fileName);

    const opened = value(await history.read({ ...scope, fileName: captured.fileName }));
    expect(opened.content).toBe("The tide came in at dusk.\n");
    expect(opened.hash).toBe(captured.hash);

    const compared = value(await history.compare({ ...scope, fileName: captured.fileName }));
    expect(compared.basis).toBe("saved");
    expect(compared.equal).toBe(true);
    expect(compared.current.hash).toBe(chapter.hash);

    // Browsing and comparing history never flush a draft or rewrite the saved chapter.
    expect(await chapterState(studio, book.id, chapter.id)).toEqual(before);
  });

  test("a later saved revision compares as different without rewriting the snapshot", async () => {
    const { studio, history, chapter, scope, source } = await setup();
    const captured = value(await history.capture({ ...scope, label: "Before revision", source }));
    const saved = value(
      await studio.chapters.save({
        ...scope,
        content: "The tide came in at dawn.\n",
        baseVersion: chapter.version,
        baseHash: chapter.hash
      })
    );
    if (saved.status !== "saved") throw new Error("the revised save conflicted");

    const compared = value(await history.compare({ ...scope, fileName: captured.fileName }));
    expect(compared.equal).toBe(false);
    expect(compared.snapshot.content).toBe("The tide came in at dusk.\n");
    expect(compared.current.version).toBe(chapter.version + 1);
  });

  test("invalid ids, labels and file names are refused before any history write", async () => {
    const { history, scope, source } = await setup();
    expect(refusal(await history.list({ ...scope, bookId: "not-a-book" }))).toBe("invalid");
    expect(refusal(await history.capture({ ...scope, label: "  ", source }))).toBe("invalid");
    expect(refusal(await history.capture({ ...scope, label: "A label", source: { ...source, status: "draft" as never } }))).toBe("invalid");
    expect(refusal(await history.read({ ...scope, fileName: "../escape.md" }))).toBe("invalid");
    expect(refusal(await history.read({ ...scope, fileName: "missing-history.md" }))).toBe("not-found");
    expect(value(await history.list(scope)).records).toEqual([]);
  });

  test("an unsaved draft is refused at the capture boundary, then capture works after save", async () => {
    const { studio, history, book, chapter, scope, source } = await setup();
    value(await studio.drafts.set({ ...scope, content: "Unsaved words.\n", baseVersion: chapter.version, baseHash: chapter.hash }));

    const held = await history.capture({ ...scope, label: "Not saved", source });
    expect(refusal(held)).toBe("saved-source-required");
    expect(value(await history.list(scope)).records).toEqual([]);

    value(await studio.drafts.clear(book.id, chapter.id));
    const captured = value(await history.capture({ ...scope, label: "Now saved", source }));
    expect(captured.meta.label).toBe("Now saved");
  });

  test("a failed pagehide flush is per chapter and clears after an explicit save", async () => {
    // A pagehide listener is registered only when `window` exists at construction time.
    const listeners: Array<() => void> = [];
    globals.window = {
      addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
      removeEventListener: () => {}
    };
    try {
      const { studio, history, book, chapter, scope, source } = await setup();
      const second = value(await studio.chapters.create(book.id, { title: "Two" }));
      const secondSaved = value(
        await studio.chapters.save({
          bookId: book.id,
          chapterId: second.id,
          content: "A second saved chapter.\n",
          baseVersion: second.version,
          baseHash: second.hash
        })
      );
      if (secondSaved.status !== "saved") throw new Error("the second chapter save conflicted");

      // A wrong base hash makes the hidden pagehide flush conflict for this chapter only.
      value(
        await studio.drafts.set({
          ...scope,
          content: "Unsaved words.\n",
          baseVersion: chapter.version,
          baseHash: "0".repeat(64)
        })
      );
      expect(listeners.length).toBeGreaterThan(0);
      for (const listener of listeners) listener();
      await Bun.sleep(0);

      // The unrelated saved chapter is still capturable.
      const other = value(
        await history.capture({
          bookId: book.id,
          chapterId: second.id,
          label: "Other chapter",
          source: {
            status: "saved",
            version: secondSaved.chapter.version,
            hash: secondSaved.chapter.hash
          }
        })
      );
      expect(other.meta.label).toBe("Other chapter");

      // The chapter whose flush conflicted stays refused until it is saved explicitly.
      expect(refusal(await history.capture({ ...scope, label: "Not saved", source }))).toBe(
        "saved-source-required"
      );
      const saved = value(
        await studio.chapters.save({
          ...scope,
          content: "The tide came in at dusk.\n",
          baseVersion: chapter.version,
          baseHash: chapter.hash
        })
      );
      if (saved.status !== "saved") throw new Error("the explicit save conflicted");
      const after = value(
        await history.capture({
          ...scope,
          label: "Now saved",
          source: { status: "saved", version: saved.chapter.version, hash: saved.chapter.hash }
        })
      );
      expect(after.meta.label).toBe("Now saved");
    } finally {
      delete globals.window;
    }
  });

  test("restore, reconcile and undo return exact bytes over the browser API", async () => {
    const { studio, history, book, chapter, scope, source } = await setup();
    const { restore, undo, reconcile } = restoreFamily(history);
    const captured = value(await history.capture({ ...scope, label: "Before revision", source }));
    const revised = value(
      await studio.chapters.save({
        ...scope,
        content: "The tide came in at dawn.\n",
        baseVersion: chapter.version,
        baseHash: chapter.hash
      })
    );
    if (revised.status !== "saved") throw new Error("the revised save conflicted");

    const restored = value(
      await restore({
        ...scope,
        source: { status: "saved", version: revised.chapter.version, hash: revised.chapter.hash },
        selected: { fileName: captured.fileName, id: captured.meta.id, hash: captured.hash }
      })
    );
    if (restored.status !== "saved") throw new Error(`expected a saved restore, got ${restored.status}`);
    expect(restored.finalized).toBe(true);
    expect(restored.chapter.content).toBe("The tide came in at dusk.\n");
    expect(restored.safety.meta.label).toBe("Before restoration");
    expect(await chapterState(studio, book.id, chapter.id)).toMatchObject({
      content: "The tide came in at dusk.\n",
      version: restored.chapter.version
    });

    const recovered = value(await reconcile({ ...scope, fileName: restored.intent.fileName }));
    expect(recovered.status).toBe("restore-matches");
    expect(recovered.undoAvailable).toBe(true);

    const undone = value(
      await undo({
        ...scope,
        intent: { fileName: restored.intent.fileName, id: restored.intent.meta.id, hash: restored.intent.hash },
        source: { status: "saved", version: restored.chapter.version, hash: restored.chapter.hash }
      })
    );
    if (undone.status !== "saved") throw new Error(`expected a saved undo, got ${undone.status}`);
    expect(undone.chapter.content).toBe("The tide came in at dawn.\n");
    expect(await chapterState(studio, book.id, chapter.id)).toMatchObject({ content: "The tide came in at dawn.\n" });
    const listing = value(await history.list(scope));
    expect(listing.issues).toEqual([]);
    expect(listing.records.map((record) => record.meta.kind).sort()).toEqual(["intent", "safety", "snapshot"]);
  });

  test("a held draft refuses restore and undo at the boundary, while reconcile stays ungated", async () => {
    const { studio, history, book, chapter, scope, source } = await setup();
    const { restore, undo, reconcile } = restoreFamily(history);
    const captured = value(await history.capture({ ...scope, label: "Before revision", source }));
    const selected = { fileName: captured.fileName, id: captured.meta.id, hash: captured.hash };
    const clean = value(await restore({ ...scope, source, selected }));
    if (clean.status !== "saved") throw new Error("the clean restore did not save");
    const before = await chapterState(studio, book.id, chapter.id);
    const recordsBefore = value(await history.list(scope)).records.length;

    value(await studio.drafts.set({ ...scope, content: "Unsaved words.\n", baseVersion: before.version, baseHash: before.hash }));
    gateRefusal(await restore({ ...scope, source, selected }));
    gateRefusal(
      await undo({
        ...scope,
        intent: { fileName: clean.intent.fileName, id: clean.intent.meta.id, hash: clean.intent.hash },
        source: { status: "saved", version: before.version, hash: before.hash }
      })
    );
    // Nothing reached the library: chapter bytes and the record count are unchanged.
    expect(await chapterState(studio, book.id, chapter.id)).toEqual(before);
    expect(value(await history.list(scope)).records.length).toBe(recordsBefore);
    const held = value(await reconcile({ ...scope, fileName: clean.intent.fileName }));
    expect(held.status).toBe("restore-matches");

    // Once the draft clears, the same boundary runs the operation.
    value(await studio.drafts.clear(book.id, chapter.id));
    const undone = value(
      await undo({
        ...scope,
        intent: { fileName: clean.intent.fileName, id: clean.intent.meta.id, hash: clean.intent.hash },
        source: { status: "saved", version: before.version, hash: before.hash }
      })
    );
    expect(undone.status).toBe("saved");
  });

  test("an unresolved flush refuses restore and undo for that chapter only", async () => {
    // A pagehide listener is registered only when `window` exists at construction time.
    const listeners: Array<() => void> = [];
    globals.window = {
      addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
      removeEventListener: () => {}
    };
    try {
      const { studio, history, book, chapter, scope, source } = await setup();
      const { restore, undo, reconcile } = restoreFamily(history);
      const captured = value(await history.capture({ ...scope, label: "Before revision", source }));
      const selected = { fileName: captured.fileName, id: captured.meta.id, hash: captured.hash };
      const clean = value(await restore({ ...scope, source, selected }));
      if (clean.status !== "saved") throw new Error("the clean restore did not save");
      const before = await chapterState(studio, book.id, chapter.id);

      // A wrong base hash makes the hidden pagehide flush conflict: the draft leaves the
      // buffer, so only the unresolved marker can refuse what follows.
      value(
        await studio.drafts.set({
          ...scope,
          content: "Unsaved words.\n",
          baseVersion: before.version,
          baseHash: "0".repeat(64)
        })
      );
      expect(listeners.length).toBeGreaterThan(0);
      for (const listener of listeners) listener();
      await Bun.sleep(0);

      gateRefusal(await restore({ ...scope, source, selected }));
      gateRefusal(
        await undo({
          ...scope,
          intent: { fileName: clean.intent.fileName, id: clean.intent.meta.id, hash: clean.intent.hash },
          source: { status: "saved", version: before.version, hash: before.hash }
        })
      );
      expect(await chapterState(studio, book.id, chapter.id)).toEqual(before);
      const held = value(await reconcile({ ...scope, fileName: clean.intent.fileName }));
      expect(held.status).toBe("restore-matches");
    } finally {
      delete globals.window;
    }
  });

  test("schema refusal precedes the gate for the restore family", async () => {
    const { studio, history, chapter, scope, source } = await setup();
    const { restore, undo, reconcile } = restoreFamily(history);
    value(await studio.drafts.set({ ...scope, content: "Unsaved words.\n", baseVersion: chapter.version, baseHash: chapter.hash }));
    const selected = { fileName: "record.md", id: "hist_record1", hash: "a".repeat(64) };
    // Malformed requests are invalid even while a held draft would refuse a well-formed one.
    expect(refusal(await restore({ ...scope, selected, source: { ...source, status: "draft" as never } }))).toBe("invalid");
    expect(refusal(await restore({ ...scope, selected, source, extra: true } as never))).toBe("invalid");
    expect(refusal(await restore({ ...scope, selected: { ...selected, id: "nope" }, source }))).toBe("invalid");
    expect(refusal(await undo({ ...scope, intent: selected, source: { ...source, version: -1 } }))).toBe("invalid");
    expect(refusal(await undo({ ...scope, source } as never))).toBe("invalid");
    expect(refusal(await reconcile({ ...scope, fileName: "../escape.md" }))).toBe("invalid");
    expect(refusal(await reconcile({ ...scope, fileName: "record.md", extra: true } as never))).toBe("invalid");
    expect(value(await history.list(scope)).records).toEqual([]);
  });

  test("a corrupt record is reported and left untouched, while the chapter stays readable", async () => {
    const { studio, history, book, chapter, bookDir, scope, source } = await setup();

    // A malformed file is listed as an issue and refused on open; its bytes and the saved
    // chapter stay exactly as they were.
    const captured = value(await history.capture({ ...scope, label: "Good record", source }));
    const historyDir = await bookDir.getDirectoryHandle("history");
    const chapterDir = await historyDir.getDirectoryHandle(chapter.id);
    const badName = "corrupt-record.md";
    chapterDir.files.set(badName, { bytes: new TextEncoder().encode("not front matter\n"), lastModified: 1 });

    const listing: HistoryListing = value(await history.list(scope));
    expect(listing.records.map((record) => record.fileName)).toContain(captured.fileName);
    expect(listing.issues.map((issue) => issue.fileName)).toContain(badName);
    expect(refusal(await history.read({ ...scope, fileName: badName }))).toBe("corrupt");
    expect(chapterDir.files.get(badName)?.bytes).toEqual(new TextEncoder().encode("not front matter\n"));
    expect(await chapterState(studio, book.id, chapter.id)).toEqual({
      content: "The tide came in at dusk.\n",
      version: chapter.version,
      hash: chapter.hash
    });
  });
});
