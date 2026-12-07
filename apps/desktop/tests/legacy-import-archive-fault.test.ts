import { afterAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library } from "../src/main/library/store";

/*
 * Spec 003 T025 / FR-025: when the conversation archive cannot be written, the
 * book still imports and the report says the archive was not kept. The fault is
 * injected by interposing on the atomic writer for the archive path only, in a
 * dedicated file so the shared bun process isolation matches the
 * review-service-stop-validation precedent.
 */

const actualAtomic = await import("../src/main/library/atomic");
const realWriteFileAtomic = actualAtomic.writeFileAtomic;
mock.module("../src/main/library/atomic", () => ({
  ...actualAtomic,
  writeFileAtomic: async (path: string, data: string | Uint8Array, options: { mode?: number } = {}) => {
    if (path.replace(/\\/g, "/").endsWith("legacy/conversation.json")) {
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
