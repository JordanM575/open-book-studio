import "fake-indexeddb/auto";
import { afterEach, describe, expect, test } from "bun:test";
import type { Result } from "@ai-book-studio/core/ipc";
import type { Chapter } from "@ai-book-studio/core/schema";
import { chapterPath, conflictDisplayPath, conflictPath, conflictsPath } from "@ai-book-studio/core/library/paths";
import { parseChapterFile } from "@ai-book-studio/core/markdown";
import { createBrowserStudioApi } from "../../src/runtime/browser-api";
import { BrowserLibraries, browserRuntime } from "../../src/runtime/browser-libraries";
import { deleteStorageSetting, readStorageSetting, writeStorageSetting } from "../../src/storage/indexeddb";
import { FakeDirectory } from "./support/fake-directory";

type GlobalWithWindow = { window?: unknown };
const originalWindow = (globalThis as GlobalWithWindow).window;

afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as GlobalWithWindow).window;
  else (globalThis as GlobalWithWindow).window = originalWindow;
});

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`Expected browser folder success: ${result.error.code}`);
  return result.data;
}

describe("browser folder mode", () => {
  test("opens a picked folder and writes a book through it", async () => {
    const root = new FakeDirectory("Novel");
    (globalThis as GlobalWithWindow).window = {
      showDirectoryPicker: async () => root as unknown as FileSystemDirectoryHandle
    };
    const libraries = new BrowserLibraries();

    const info = await libraries.chooseFolder();
    expect(info?.root).toBe("folder://Novel");
    expect(info?.storage?.tier).toBe("folder");

    const book = await libraries.require().createBook({ title: "Folder Book" });
    const chapter = await libraries.require().createChapter(book.id, { title: "One", content: "Folder prose.\n" });
    const saved = await libraries.require().saveChapter(book.id, chapter.id, "Updated.\n", {
      baseVersion: chapter.version,
      baseHash: chapter.hash
    });

    expect(saved.status).toBe("saved");
    expect((await libraries.require().readChapter(book.id, chapter.id)).content).toBe("Updated.\n");
  });

  test("a 70k-word folder manuscript survives new owners, a checked edit and a stale conflict", async () => {
    const root = new FakeDirectory("Synthetic novel");
    const originalSelection = await readStorageSetting<unknown>("library-selection");
    const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    let pickerCalls = 0;
    const openVisit = async () => {
      // Each visit has its own page target and API/service. The explicit picker grants the same
      // modeled physical directory, not a same-name substitute or an OPFS fallback.
      const pageTarget = Object.assign(new EventTarget(), {
        showDirectoryPicker: async () => {
          pickerCalls++;
          return root as unknown as FileSystemDirectoryHandle;
        }
      });
      Object.defineProperty(globalThis, "window", { configurable: true, value: pageTarget });
      const libraries = new BrowserLibraries();
      const studio = createBrowserStudioApi(libraries);
      expect(value(await studio.library.current())).toBeNull();
      const info = value(await studio.library.choose());
      if (!info) throw new Error("Synthetic folder picker unexpectedly cancelled");
      expect(info.root).toBe("folder://Synthetic novel");
      expect(info.storage?.tier).toBe("folder");
      return { libraries, studio, info };
    };
    try {
      const first = await openVisit();
      const book = value(await first.studio.books.create({ title: "Synthetic 70k novel" }));
      const bodies = Array.from({ length: 7 }, (_, chapter) =>
        `${Array.from({ length: 10_000 }, (_, word) => `chapter${chapter}word${word}`).join(" ")}\n`);
      const original: Chapter[] = [];
      for (const [index, content] of bodies.entries()) {
        const created = value(await first.studio.chapters.create(book.id, { title: `Chapter ${index + 1}` }));
        const saved = value(await first.studio.chapters.save({
          bookId: book.id, chapterId: created.id, content, baseVersion: created.version, baseHash: created.hash
        }));
        if (saved.status !== "saved") throw new Error("Synthetic chapter seed was not saved");
        expect(saved.chapter.content).toBe(content);
        expect(saved.chapter.wordCount).toBe(10_000);
        original.push(saved.chapter);
      }
      expect(original.reduce((sum, chapter) => sum + chapter.wordCount, 0)).toBe(70_000);
      const rawBefore = await Promise.all(original.map(async (chapter) => {
        const snapshot = await first.libraries.requirePort().readFile(chapterPath(book.id, chapter.path));
        if (!snapshot) throw new Error("Synthetic chapter bytes are missing");
        expect(await browserRuntime.sha256(snapshot.bytes)).toBe(chapter.hash);
        return snapshot.bytes.slice();
      }));
      const second = await openVisit();
      expect(second.libraries.require()).not.toBe(first.libraries.require());
      expect(second.libraries.requirePort()).not.toBe(first.libraries.requirePort());
      expect(second.info.deviceId).toBe(first.info.deviceId);
      const reopened = value(await second.studio.books.open(book.id));
      expect(reopened.book.id).toBe(book.id);
      expect(reopened.chapterReadIssues).toEqual([]);
      expect(reopened.chapters).toEqual(original);
      const middle = reopened.chapters[3];
      if (!middle) throw new Error("Expected the fourth synthetic chapter");
      const edited = middle.content.replace("chapter3word5000", "checkedrevision");
      const staleText = middle.content.replace("chapter3word5000", "stalerevision");
      expect(edited).not.toBe(middle.content);
      expect(staleText).not.toBe(edited);
      const winner = value(await second.studio.chapters.save({
        bookId: book.id, chapterId: middle.id, content: edited, baseVersion: middle.version, baseHash: middle.hash
      }));
      if (winner.status !== "saved") throw new Error("Checked edit was not saved");
      expect(winner.chapter).toMatchObject({ id: middle.id, path: middle.path, order: middle.order,
        content: edited, version: middle.version + 1, wordCount: 10_000 });
      expect(winner.chapter.hash).not.toBe(middle.hash);
      const winningSnapshot = await second.libraries.requirePort().readFile(chapterPath(book.id, middle.path));
      if (!winningSnapshot) throw new Error("Checked winner bytes are missing");
      const winningBytes = winningSnapshot.bytes.slice();
      expect(await browserRuntime.sha256(winningBytes)).toBe(winner.chapter.hash);
      // The earlier independent owner still has the exact pre-edit base. Its stale save must
      // retain the submitted words separately, never overwrite the checked winner.
      const stale = value(await first.studio.chapters.save({
        bookId: book.id, chapterId: middle.id, content: staleText, baseVersion: middle.version, baseHash: middle.hash
      }));
      if (stale.status !== "conflict") throw new Error("Stale writer did not preserve a conflict");
      expect(stale.conflict).toMatchObject({ bookId: book.id, chapterId: middle.id, reason: "newer-version",
        diskVersion: winner.chapter.version, localVersion: middle.version + 1 });
      const third = await openVisit();
      expect(third.libraries.require()).not.toBe(first.libraries.require());
      expect(third.libraries.require()).not.toBe(second.libraries.require());
      expect(third.libraries.requirePort()).not.toBe(second.libraries.requirePort());
      expect(third.info.deviceId).toBe(first.info.deviceId);
      expect(pickerCalls).toBe(3);
      const finalBook = value(await third.studio.books.open(book.id));
      expect(finalBook.book.id).toBe(book.id);
      expect(finalBook.chapterReadIssues).toEqual([]);
      expect(finalBook.chapters).toEqual(original.map((chapter) => chapter.id === middle.id ? winner.chapter : chapter));
      expect(finalBook.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0)).toBe(70_000);
      for (const [index, chapter] of finalBook.chapters.entries()) {
        const snapshot = await third.libraries.requirePort().readFile(chapterPath(book.id, chapter.path));
        const expectedBytes = chapter.id === middle.id ? winningBytes : rawBefore[index];
        if (!snapshot || !expectedBytes) throw new Error("Cold chapter byte proof is missing");
        expect(snapshot.bytes.length === expectedBytes.length &&
          snapshot.bytes.every((byte, offset) => byte === expectedBytes[offset])).toBe(true);
        expect(await browserRuntime.sha256(snapshot.bytes)).toBe(chapter.hash);
      }
      const conflicts = value(await third.studio.conflicts.list(book.id));
      expect(conflicts.map((conflict) => conflict.savedAs)).toEqual([stale.conflict.savedAs]);
      const files = await third.libraries.requirePort().listDirectory(conflictsPath(book.id));
      const kept = files.filter((entry) => entry.kind === "file");
      expect(kept).toHaveLength(1);
      const copy = kept[0];
      if (!copy) throw new Error("Expected the sole retained conflict file");
      expect(conflictDisplayPath(book.id, copy.name)).toBe(stale.conflict.savedAs);
      const retained = await third.libraries.requirePort().readFile(conflictPath(book.id, copy.name));
      if (!retained) throw new Error("Retained conflict bytes are missing");
      const parsed = parseChapterFile(new TextDecoder().decode(retained.bytes), copy.name, middle);
      expect(parsed.hadFrontMatter).toBe(true);
      expect(parsed.meta.id).toBe(middle.id);
      expect(parsed.meta.version).toBe(middle.version + 1);
      expect(parsed.content).toBe(staleText);
    } finally {
      if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
      else Reflect.deleteProperty(globalThis, "window");
      if (originalSelection === null) await deleteStorageSetting("library-selection");
      else await writeStorageSetting("library-selection", originalSelection);
    }
  });
});
