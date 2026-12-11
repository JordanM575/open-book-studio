import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { chapterPath } from "@ai-book-studio/core/library/paths";
import { LibraryService } from "@ai-book-studio/core/library/service";
import type { BookDetail } from "@ai-book-studio/core/schema";
import { createFileSystemEnvironment } from "../../src/main/library/fs-port";

const INVALID_UTF8 = [0x20, 0xe2, 0x28, 0xa1] as const;

async function inventory(root: string): Promise<Array<{ path: string; sha256: string }>> {
  const visit = async (directory: string): Promise<Array<{ path: string; sha256: string }>> => {
    const entries = await readdir(directory, { withFileTypes: true });
    const nested = await Promise.all(entries.map(async (entry) => {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) return visit(absolute);
      if (!entry.isFile()) throw new Error(`Unexpected library entry ${absolute}`);
      const bytes = await readFile(absolute);
      return [{ path: relative(root, absolute), sha256: createHash("sha256").update(bytes).digest("hex") }];
    }));
    return nested.flat();
  };
  await readdir(root);
  return (await visit(root)).sort((a, b) => a.path.localeCompare(b.path));
}

export interface RealUtf8Library {
  root: string;
  service: LibraryService;
  detail: BookDetail;
  malformedFiles: string[];
  validChapterId: string | undefined;
  inventory: () => Promise<Array<{ path: string; sha256: string }>>;
  cleanup: () => Promise<void>;
}

/**
 * A real filesystem library read through the real strict saved-read path.
 *
 * `validBodies` become readable chapters; `malformedCount` chapter files are created and then
 * given trailing bytes that are not valid UTF-8. The returned `detail` is exactly what
 * `LibraryService.readBook` produced, with no injected `chapterReadIssues`.
 */
export async function realUtf8Library(
  validBodies: readonly string[],
  malformedCount = 1
): Promise<RealUtf8Library> {
  const root = await mkdtemp(join(tmpdir(), "studio-utf8-read-"));
  const environment = createFileSystemEnvironment(root);
  const service = await LibraryService.open({ storage: environment.storage, runtime: environment.runtime });
  const book = await service.createBook({ title: "Malformed saved UTF-8" });
  const malformedFiles: string[] = [];
  for (let index = 0; index < malformedCount; index += 1) {
    const chapter = await service.createChapter(book.id, {
      title: `Malformed ${index + 1}`,
      content: "Replacement body.\n"
    });
    malformedFiles.push(chapter.path);
  }
  for (const [index, body] of validBodies.entries()) {
    await service.createChapter(book.id, { title: `Readable ${index + 1}`, content: body });
  }
  for (const file of malformedFiles) {
    const path = chapterPath(book.id, file);
    const snapshot = await environment.storage.readFile(path);
    if (!snapshot) throw new Error(`Missing malformed fixture ${file}`);
    const committed = await environment.storage.commitFile(
      path,
      new Uint8Array([...snapshot.bytes, ...INVALID_UTF8]),
      { kind: "sha256", value: snapshot.sha256 }
    );
    if (committed.status !== "written") throw new Error(`Could not write malformed fixture ${file}`);
  }
  const detail = await service.readBook(book.id);
  return {
    root,
    service,
    detail,
    malformedFiles,
    validChapterId: detail.chapters[0]?.id,
    inventory: () => inventory(root),
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}
