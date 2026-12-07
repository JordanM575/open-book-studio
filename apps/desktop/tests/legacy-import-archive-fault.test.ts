import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library } from "../src/main/library/store";

/*
 * Spec 003 T025 / FR-025: when the conversation archive cannot be written, the
 * book still imports and the report says the archive was not kept. Spec 003
 * T016 / FR-016 rides the same interposition: when the manuscript archive
 * cannot be written, the prose falls back to an extra chapter and a re-run
 * keeps the fallback without retrying the archive. The fault is injected by
 * interposing on the atomic writer for the archive paths only, in a dedicated
 * file so the shared bun process isolation matches the
 * review-service-stop-validation precedent.
 */

const actualAtomic = await import("../src/main/library/atomic");
const realWriteFileAtomic = actualAtomic.writeFileAtomic;
mock.module("../src/main/library/atomic", () => ({
  ...actualAtomic,
  writeFileAtomic: async (path: string, data: string | Uint8Array, options: { mode?: number } = {}) => {
    const normalised = path.replace(/\\/g, "/");
    if (
      normalised.endsWith("legacy/conversation.json") ||
      normalised.endsWith("legacy/earlier-manuscript.md")
    ) {
      throw new Error("synthetic archive write fault");
    }
    return realWriteFileAtomic(path, data, options);
  }
}));

const importerEntry: string = "../src/main/legacy-import.ts?archive-fault";
const { importLegacyBackup } = (await import(importerEntry)) as typeof import("../src/main/legacy-import");

afterAll(() => {
  mock.module("../src/main/library/atomic", () => actualAtomic);
});

describe("legacy conversation archive write fault", () => {
  test("a failed archive write keeps the book and warns without failing the import", async () => {
    const root = await mkdtemp(join(tmpdir(), "abs-legacy-archive-fault-"));
    try {
      const library = await Library.open(root);
      const report = await importLegacyBackup(library, {
        app: "moms-ai-book-studio",
        version: 1,
        books: [
          {
            title: "The Salt Road",
            manuscriptSettings: { bodyFont: "Georgia" },
            scenes: [{ title: "The Door", draftContent: "The hall was cold." }],
            chatState: { messages: ["Earlier words."] }
          }
        ]
      });

      expect(report.imported).toBe(1);
      expect(report.books[0]).toMatchObject({ title: "The Salt Road", chapters: 1 });
      // The fault fired only if this exact failure warning is present.
      expect(report.warnings).toEqual([
        "“The Salt Road” could not keep its old conversation archive: synthetic archive write fault"
      ]);
      expect(report.warnings.join("\n")).not.toContain("could not be imported");

      const bookId = (await library.listBooks())[0]!.id;
      const detail = await library.readBook(bookId);
      expect(detail.chapters).toHaveLength(1);
      expect(detail.chapters[0]?.title).toBe("The Door");

      const archiveExists = await stat(join(root, "books", bookId, "legacy", "conversation.json")).then(
        () => true,
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
          throw error;
        }
      );
      expect(archiveExists).toBe(false);
      // The chapters the book did import are all on disk.
      expect(await readdir(join(root, "books", bookId, "chapters"))).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/** Whether the manuscript archive file exists, tolerating its absence. */
async function manuscriptArchiveExists(root: string, bookId: string): Promise<boolean> {
  return stat(join(root, "books", bookId, "legacy", "earlier-manuscript.md")).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
      throw error;
    }
  );
}

/** Every file under a root as [relative path, bytes], for unchanged-inventory assertions. */
async function inventory(root: string): Promise<Array<[string, string]>> {
  const entries: Array<[string, string]> = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of (await readdir(dir)).sort()) {
      const full = join(dir, entry);
      if ((await stat(full)).isDirectory()) await walk(full);
      else entries.push([full.slice(root.length + 1), await readFile(full, "utf8")]);
    }
  }
  await walk(root);
  return entries;
}

describe("legacy manuscript archive write fault", () => {
  test("a failed manuscript archive write falls back to the extra chapter and never retries it", async () => {
    const root = await mkdtemp(join(tmpdir(), "abs-legacy-manuscript-fault-"));
    try {
      const library = await Library.open(root);
      const exported = {
        app: "moms-ai-book-studio",
        version: 1,
        books: [
          {
            title: "The Salt Road",
            manuscriptSettings: { bodyFont: "Georgia" },
            scenes: [{ title: "The Door", draftContent: "The hall was cold." }],
            manuscript: "  A draft that could not be archived.\r\nSecond line.  "
          }
        ]
      };
      const report = await importLegacyBackup(library, exported);

      expect(report.imported).toBe(1);
      expect(report.books[0]).toMatchObject({ title: "The Salt Road", chapters: 2 });
      // The fault fired only if this exact failure warning is present.
      expect(report.warnings).toEqual([
        "“The Salt Road” kept an earlier whole-book manuscript as an extra chapter because its archive could not be written: synthetic archive write fault"
      ]);
      expect(report.warnings.join("\n")).not.toContain("could not be imported");

      const bookId = (await library.listBooks())[0]!.id;
      const detail = await library.readBook(bookId);
      expect(detail.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "Earlier manuscript"]);
      expect(detail.chapters[1]?.content.trim()).toBe("A draft that could not be archived.\nSecond line.");
      expect(await manuscriptArchiveExists(root, bookId)).toBe(false);
      // The chapters the book did import are all on disk.
      expect(await readdir(join(root, "books", bookId, "chapters"))).toHaveLength(2);

      // A re-run recognises the book and writes nothing: the fallback chapter
      // stays and the archive is not retried.
      const before = await inventory(root);
      const rerun = await importLegacyBackup(library, exported);
      expect(rerun.imported).toBe(0);
      expect(rerun.recognised).toEqual([{ title: "The Salt Road", bookId }]);
      expect(rerun.warnings).toEqual([]);
      expect(await inventory(root)).toEqual(before);
      const again = await library.readBook(bookId);
      expect(again.chapters.map((chapter) => chapter.title)).toEqual(["The Door", "Earlier manuscript"]);
      expect(await manuscriptArchiveExists(root, bookId)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
