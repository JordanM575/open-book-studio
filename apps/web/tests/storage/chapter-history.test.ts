import "fake-indexeddb/auto";
import { afterEach, describe, expect, test } from "bun:test";
import type { Result, StudioApi } from "@ai-book-studio/core/ipc";
import type { HistoryListing } from "@ai-book-studio/core/library/history";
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
