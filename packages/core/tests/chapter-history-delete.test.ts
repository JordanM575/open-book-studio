import { describe, expect, spyOn, test } from "bun:test";
import { HistoryError, historyFilePath, serializeHistoryRecord, type HistoryMeta, type StoredHistoryRecord } from "../src/library/history";
import { historyReference, type HistoryMutationResult } from "../src/library/history-restore";
import { libraryPathFromArchivePath } from "../src/library/path";
import { chapterPath, trashPath } from "../src/library/paths";
import { LibraryService } from "../src/library/service";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const savedSource = (chapter: { version: number; hash: string }) => ({ status: "saved" as const, version: chapter.version, hash: chapter.hash });

function saved(result: HistoryMutationResult) {
  expect(result.status).toBe("saved");
  if (result.status !== "saved") throw new Error(JSON.stringify(result));
  return result;
}

async function fixture() {
  const port = new InMemoryLibraryPort();
  const service = await LibraryService.open({ storage: port, runtime: port });
  const book = await service.createBook({ title: "Synthetic history trash" });
  const chapter = await service.createChapter(book.id, { title: "Door", content: "Saved body." });
  const scope = { bookId: book.id, chapterId: chapter.id };
  const capture = (label: string) => service.captureChapterHistory({ ...scope, label, source: savedSource(chapter) });
  const address = (record: StoredHistoryRecord) => ({ ...scope, fileName: record.fileName, hash: record.hash });
  const pathOf = (record: StoredHistoryRecord) => historyFilePath({ ...scope, fileName: record.fileName });
  const edit = async (content: string) => {
    const result = await service.saveChapter(book.id, chapter.id, content, {
      baseVersion: chapter.version, baseHash: chapter.hash
    });
    if (result.status !== "saved") throw new Error(`Synthetic save failed: ${JSON.stringify(result)}`);
    return result.chapter;
  };
  return { port, service, book, chapter, scope, capture, address, pathOf, edit };
}

/** An intent whose raw reference deliberately names only one property of the target record. */
async function writeIntent(port: InMemoryLibraryPort, scope: { bookId: string; chapterId: string },
  selected: { fileName: string; id: string }) {
  const meta: HistoryMeta = {
    schemaVersion: 1, kind: "intent", id: "hist_reference1", ...scope, label: "Reference probe",
    capturedAt: "2026-11-07T00:00:00.000Z", sourceVersion: 1, sourceHash: "a".repeat(64),
    bodyHash: await port.sha256(new Uint8Array()), selected: { ...selected, hash: "b".repeat(64) },
    safety: { fileName: "safety-probe.md", id: "hist_saf0001", hash: "c".repeat(64) },
    intendedBodyHash: "d".repeat(64), state: "prepared"
  };
  const text = await serializeHistoryRecord({ meta, content: "" }, port);
  await port.commitFile(historyFilePath({ ...scope, fileName: "intent-probe.md" }), encoder.encode(text), { kind: "absent" });
}

describe("explicit recoverable chapter-history deletion", () => {
  test("moves the listed record's exact bytes into this book's trash and never unlinks it", async () => {
    const f = await fixture();
    const record = await f.capture("Milestone");
    const source = f.pathOf(record);
    const before = await f.port.readFile(source);
    const chapterBefore = await f.port.readFile(chapterPath(f.book.id, f.chapter.path));
    if (!before) throw new Error("Expected a stored history fixture");
    const unlink = spyOn(f.port, "removeFile");

    const deleted = await f.service.deleteChapterHistory(f.address(record));

    expect(deleted.trashedAt.startsWith(`.studio/trash/${f.book.id}/`)).toBe(true);
    expect(deleted.trashedAt.endsWith(".md")).toBe(true);
    expect(deleted.trashedAt).toContain(record.fileName.replace(/\.md$/, ""));
    const trashed = await f.port.readFile(libraryPathFromArchivePath(deleted.trashedAt));
    expect(trashed?.bytes).toEqual(before.bytes);
    expect(trashed?.sha256).toBe(record.hash);
    expect(await f.port.readFile(source)).toBeNull();
    expect(unlink).not.toHaveBeenCalled();
    expect((await f.service.listChapterHistory(f.scope)).records).toEqual([]);
    await expect(f.service.readChapterHistory({ ...f.scope, fileName: record.fileName })).rejects.toMatchObject({ code: "not-found" });
    expect(await f.port.readFile(chapterPath(f.book.id, f.chapter.path))).toEqual(chapterBefore);
  });

  test("refuses a stale listed hash and a changed record before moving anything", async () => {
    const f = await fixture();
    const record = await f.capture("Checkpoint");
    const before = await f.port.readFile(f.pathOf(record));
    await expect(f.service.deleteChapterHistory({ ...f.address(record), hash: "0".repeat(64) }))
      .rejects.toMatchObject({ code: "stale-source" });
    expect(await f.port.readFile(f.pathOf(record))).toEqual(before);

    const changed = new TextEncoder().encode(decoder.decode(before?.bytes ?? new Uint8Array()).replace("Saved body.", "Outside edit."));
    await f.port.commitFile(f.pathOf(record), changed, { kind: "any" });
    await expect(f.service.deleteChapterHistory(f.address(record))).rejects.toBeInstanceOf(HistoryError);
    expect((await f.port.readFile(f.pathOf(record)))?.bytes).toEqual(changed);
    expect(await f.port.listDirectory(trashPath(f.book.id))).toEqual([]);
  });

  test("refuses an intent in the prepared, applied and undone states", async () => {
    for (const state of ["prepared", "applied", "undone"] as const) {
      const f = await fixture();
      const selected = await f.capture("Named version");
      const current = await f.edit("Current saved words");
      const controller = new AbortController();
      if (state === "prepared") {
        const commit = f.port.commitFile.bind(f.port);
        f.port.commitFile = async (path, bytes, expected) => {
          const result = await commit(path, bytes, expected);
          if (path.includes("history") && decoder.decode(bytes).includes("kind: intent")) controller.abort();
          return result;
        };
      }
      const result = await f.service.restoreChapterHistory({
        ...f.scope, selected: historyReference(selected), source: savedSource(current)
      }, controller.signal);
      let intent: StoredHistoryRecord;
      if (state === "prepared") {
        expect(result.status).toBe("canceled");
        if (result.status !== "canceled" || !result.intent) throw new Error("Expected a prepared intent");
        intent = result.intent;
      } else {
        intent = saved(result).intent;
        if (state === "undone") {
          const post = saved(await f.service.undoChapterHistory({
            ...f.scope, intent: historyReference(intent), source: savedSource(saved(result).chapter)
          }));
          intent = post.intent;
        }
      }
      expect(intent.meta.kind).toBe("intent");
      expect(intent.meta.state).toBe(state);
      const before = await f.port.readFile(f.pathOf(intent));
      await expect(f.service.deleteChapterHistory(f.address(intent))).rejects.toMatchObject({ code: "preserved" });
      expect(await f.port.readFile(f.pathOf(intent))).toEqual(before);
    }
  });

  test("keeps the selected snapshot and the safety copy an applied intent names", async () => {
    const f = await fixture();
    const selected = await f.capture("Selected");
    const unrelated = await f.capture("Unrelated");
    const current = await f.edit("Current saved words");
    const restored = saved(await f.service.restoreChapterHistory({
      ...f.scope, selected: historyReference(selected), source: savedSource(current)
    }));
    for (const record of [selected, restored.safety]) {
      const before = await f.port.readFile(f.pathOf(record));
      await expect(f.service.deleteChapterHistory(f.address(record))).rejects.toMatchObject({ code: "preserved" });
      expect(await f.port.readFile(f.pathOf(record))).toEqual(before);
    }
    expect((await f.service.reconcileChapterHistory({ ...f.scope, fileName: restored.intent.fileName })).status).toBe("restore-matches");
    const deleted = await f.service.deleteChapterHistory(f.address(unrelated));
    expect(deleted.trashedAt.startsWith(`.studio/trash/${f.book.id}/`)).toBe(true);
  });

  test.each(["id", "fileName"] as const)("refuses a record named by an intent's %s alone", async (field) => {
    const f = await fixture();
    const target = await f.capture("Named");
    await writeIntent(f.port, f.scope, field === "id"
      ? { fileName: "not-the-target.md", id: target.meta.id }
      : { fileName: target.fileName, id: "hist_sel0001" });
    const before = await f.port.readFile(f.pathOf(target));
    await expect(f.service.deleteChapterHistory(f.address(target))).rejects.toMatchObject({ code: "preserved" });
    expect(await f.port.readFile(f.pathOf(target))).toEqual(before);
    const intentBefore = await f.port.readFile(historyFilePath({ ...f.scope, fileName: "intent-probe.md" }));
    await expect(f.service.deleteChapterHistory({ ...f.scope, fileName: "intent-probe.md", hash: intentBefore?.sha256 ?? "" }))
      .rejects.toMatchObject({ code: "preserved" });
    expect(await f.port.readFile(historyFilePath({ ...f.scope, fileName: "intent-probe.md" }))).toEqual(intentBefore);
  });

  test("a storage failure reports without removing the record", async () => {
    const f = await fixture();
    const record = await f.capture("Kept");
    const before = await f.port.readFile(f.pathOf(record));
    f.port.moveFile = async () => { throw new Error("Synthetic storage failure"); };
    await expect(f.service.deleteChapterHistory(f.address(record))).rejects.toMatchObject({ code: "io" });
    expect(await f.port.readFile(f.pathOf(record))).toEqual(before);
    expect(await f.port.listDirectory(trashPath(f.book.id))).toEqual([]);
  });

  test("keeps every record when an unreadable file names the target", async () => {
    const f = await fixture();
    const target = await f.capture("Named");
    await f.port.commitFile(historyFilePath({ ...f.scope, fileName: "unreadable.md" }),
      encoder.encode(`---\nnot: [valid\nselected: ${target.fileName}\n---\n\nbody`), { kind: "absent" });
    const before = await f.port.readFile(f.pathOf(target));
    await expect(f.service.deleteChapterHistory(f.address(target))).rejects.toMatchObject({ code: "preserved" });
    expect(await f.port.readFile(f.pathOf(target))).toEqual(before);
  });

  test("revalidates the selected bytes at the move boundary", async () => {
    const f = await fixture();
    const record = await f.capture("Guarded");
    const source = f.pathOf(record);
    // Replace the file inside the dependency scan: after the listed-hash check but before the move.
    const inspect = f.port.inspectDirectory?.bind(f.port);
    let replaced = false;
    f.port.inspectDirectory = async (path) => {
      const entries = inspect ? await inspect(path) : await f.port.listDirectory(path);
      if (!replaced) {
        replaced = true;
        await f.port.commitFile(source, encoder.encode("Replaced by another writer."), { kind: "any" });
      }
      return entries;
    };
    await expect(f.service.deleteChapterHistory(f.address(record))).rejects.toMatchObject({ code: "stale-source" });
    expect(decoder.decode((await f.port.readFile(source))?.bytes)).toBe("Replaced by another writer.");
    expect(await f.port.listDirectory(trashPath(f.book.id))).toEqual([]);
  });

  test("decodes YAML-escaped references in an otherwise unreadable intent", async () => {
    const f = await fixture();
    const target = await f.capture("Escaped target");
    const quote = (value: string) => `"${[...value].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}"`;
    const raw = [
      "---",
      "schemaVersion: 1",
      "kind: intent",
      "id: hist_escape01",
      `bookId: ${f.scope.bookId}`,
      `chapterId: ${f.scope.chapterId}`,
      "label: Escaped references",
      'capturedAt: "2026-11-07T00:00:00.000Z"',
      "sourceVersion: 1",
      `sourceHash: ${"a".repeat(64)}`,
      // A wrong body hash makes full validation fail, so the envelope fallback must decide.
      `bodyHash: ${"0".repeat(64)}`,
      "selected:",
      `  fileName: ${quote(target.fileName)}`,
      `  id: ${quote(target.meta.id)}`,
      `  hash: ${"b".repeat(64)}`,
      "safety:",
      "  fileName: safety-escaped.md",
      "  id: hist_safe0001",
      `  hash: ${"c".repeat(64)}`,
      `intendedBodyHash: ${"d".repeat(64)}`,
      "state: prepared",
      "---",
      "",
      ""
    ].join("\n");
    await f.port.commitFile(historyFilePath({ ...f.scope, fileName: "escaped.md" }), encoder.encode(raw), { kind: "absent" });
    const before = await f.port.readFile(f.pathOf(target));
    await expect(f.service.deleteChapterHistory(f.address(target))).rejects.toMatchObject({ code: "preserved" });
    expect(await f.port.readFile(f.pathOf(target))).toEqual(before);
  });

  test("a damaged non-intent record does not block deletion", async () => {
    const f = await fixture();
    const target = await f.capture("Deletable");
    const valid = await serializeHistoryRecord({ meta: target.meta, content: target.content }, f.port);
    const damaged = valid.replace(`bodyHash: ${target.meta.bodyHash}`, `bodyHash: ${"0".repeat(64)}`);
    expect(damaged).not.toBe(valid);
    await f.port.commitFile(historyFilePath({ ...f.scope, fileName: "damaged-snapshot.md" }), encoder.encode(damaged), { kind: "absent" });
    const deleted = await f.service.deleteChapterHistory(f.address(target));
    expect(deleted.trashedAt).toContain(target.fileName.replace(/\.md$/, ""));
  });
});
