import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { LibraryError } from "@ai-book-studio/core/library/errors";
import { LibraryService } from "@ai-book-studio/core/library/service";
import type { Annotations } from "@ai-book-studio/core/organization/annotations";
import type { CollectionRead, CollectionSave, CollectionsFile } from "@ai-book-studio/core/organization/collections";
import type { Goal } from "@ai-book-studio/core/organization/goals";
import { SidecarWriteError, type SidecarRead, type SidecarSave } from "@ai-book-studio/core/planning/checked-sidecar";
import { createFileSystemEnvironment } from "../src/main/library/fs-port";

// Spec 033 T004: collections, goals and annotations contracts pinned against a temporary
// filesystem library. No production change; every service is reached through
// LibraryService.open(createFileSystemEnvironment(root)).

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "033-t004-templibrary-"));
  roots.push(root);
  const env = createFileSystemEnvironment(root);
  const library = await LibraryService.open(env);
  const book = await library.createBook({ title: "Synthetic organization" });
  const chapter = await library.createChapter(book.id, { title: "Synthetic", content: "one two" });
  return { root, env, library, book, chapter };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Whole-tree byte map, the `filesUnder` pattern adapted to `node:fs`. Keys use `/`. */
async function byteMap(root: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) found.set(relative(root, absolute).split(sep).join("/"), sha256Hex(await readFile(absolute)));
    }
  };
  await walk(root);
  return found;
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

/** Conflict copy files under a conflicts directory. Book layouts pre-create the empty directory. */
async function conflictCopyNames(dir: string): Promise<string[]> {
  if (!(await exists(dir))) return [];
  return (await readdir(dir)).sort();
}

function absent() {
  return { source: { kind: "absent" as const, revision: 0 as const }, baselineJson: null };
}

function span(content: string, excerpt: string) {
  const start = content.indexOf(excerpt);
  if (start < 0) throw new Error("Excerpt missing");
  return { startOffset: start, endOffset: start + excerpt.length, excerpt };
}

function savedCollection(result: CollectionSave): CollectionRead {
  if (result.status !== "saved") throw new Error(`Expected a saved collection, got ${result.status}`);
  return result.current;
}

function savedSidecar<T>(result: SidecarSave<T>): SidecarRead<T> {
  if (result.status !== "saved") throw new Error(`Expected a saved sidecar, got ${result.status}`);
  return result.current;
}

async function rejectionCode(attempt: Promise<unknown>): Promise<string> {
  const error = await attempt.then(() => null, (cause: unknown) => cause);
  expect(error).toBeInstanceOf(LibraryError);
  return (error as LibraryError).code;
}

/** Organization-only invariance: only the named addition may appear, nothing else may move. */
function expectOnlyAdded(before: Map<string, string>, after: Map<string, string>, added: string[], changedAllowed: string[] = []): void {
  expect([...after.keys()].filter((key) => !before.has(key)).sort()).toEqual([...added].sort());
  expect([...before.keys()].filter((key) => !after.has(key))).toEqual([]);
  const changed = [...after.keys()].filter((key) => before.has(key) && before.get(key) !== after.get(key));
  expect(changed.filter((key) => !changedAllowed.includes(key))).toEqual([]);
}

async function expectRefusedUnchanged(root: string, attempt: () => Promise<unknown>, code: string): Promise<void> {
  const before = await byteMap(root);
  expect(await rejectionCode(attempt())).toBe(code);
  expect(await byteMap(root)).toEqual(before);
}

describe("organization services on a temporary library", () => {
  test("collections round-trip with on-disk equality after every save", async () => {
    const { root, library, book } = await fixture();
    const twin = await library.createBook({ title: "Synthetic twin" });
    const activePath = join(root, "collections.json");
    const expectMatchesDisk = async (): Promise<CollectionsFile> => {
      const disk = JSON.parse(await readFile(activePath, "utf8")) as CollectionsFile;
      expect((await library.collections.read()).data).toEqual(disk);
      return disk;
    };

    const created = savedCollection(await library.collections.save({ ...absent(), draft: { kind: "create", name: "Night shelf" } }));
    await expectMatchesDisk();
    const id = created.data?.collections[0]?.id;
    if (!id) throw new Error("Expected a collection id");
    expect(id).toMatch(/^col_[A-Za-z0-9-]{6,40}$/);

    const renamed = savedCollection(await library.collections.save({
      source: created.source, baselineJson: created.baselineJson,
      draft: { kind: "rename", id, name: "Day shelf" }
    }));
    await expectMatchesDisk();

    const added = savedCollection(await library.collections.save({
      source: renamed.source, baselineJson: renamed.baselineJson,
      draft: { kind: "add-members", id, bookIds: [twin.id, book.id, book.id] }
    }));
    await expectMatchesDisk();

    const archived = savedCollection(await library.collections.save({
      source: added.source, baselineJson: added.baselineJson, draft: { kind: "archive", id }
    }));
    await expectMatchesDisk();

    const restored = savedCollection(await library.collections.save({
      source: archived.source, baselineJson: archived.baselineJson, draft: { kind: "restore", id }
    }));
    await expectMatchesDisk();

    expect(restored.data?.collections).toHaveLength(1);
    expect(restored.data?.collections[0]?.bookIds).toEqual([book.id, twin.id].sort());
    expect(restored.data?.collections[0]).toMatchObject({ id, name: "Day shelf", archived: false, revision: 5 });
    expect(restored.data).toMatchObject({ revision: 5 });
  });

  test("idempotent organization saves write nothing", async () => {
    const { root, library, book, chapter } = await fixture();
    const twin = await library.createBook({ title: "Synthetic twin" });
    const created = savedCollection(await library.collections.save({ ...absent(), draft: { kind: "create", name: "Shelf" } }));
    const id = created.data?.collections[0]?.id;
    if (!id) throw new Error("Expected a collection id");
    const activePath = join(root, "collections.json");

    const renameBytes = await readFile(activePath);
    const renameTree = await byteMap(root);
    const renameBase = await library.collections.read();
    const renamed = await library.collections.save({
      source: renameBase.source, baselineJson: renameBase.baselineJson,
      draft: { kind: "rename", id, name: "Shelf" }
    });
    expect(renamed.status).toBe("unchanged");
    expect(sha256Hex(await readFile(activePath))).toBe(sha256Hex(renameBytes));
    expect(await byteMap(root)).toEqual(renameTree);
    expect(await conflictCopyNames(join(root, "conflicts"))).toEqual([]);

    const added = savedCollection(await library.collections.save({
      source: renameBase.source, baselineJson: renameBase.baselineJson,
      draft: { kind: "add-members", id, bookIds: [book.id, twin.id] }
    }));
    const addBytes = await readFile(activePath);
    const addTree = await byteMap(root);
    const addBase = await library.collections.read();
    expect(addBase.data?.collections[0]?.bookIds).toEqual([book.id, twin.id].sort());
    const again = await library.collections.save({
      source: addBase.source, baselineJson: addBase.baselineJson,
      draft: { kind: "add-members", id, bookIds: [twin.id, book.id] }
    });
    expect(again.status).toBe("unchanged");
    expect(added.data?.collections[0]?.bookIds).toEqual([book.id, twin.id].sort());
    expect(sha256Hex(await readFile(activePath))).toBe(sha256Hex(addBytes));
    expect(await byteMap(root)).toEqual(addTree);
    expect(await conflictCopyNames(join(root, "conflicts"))).toEqual([]);

    const body = (await library.readChapter(book.id, chapter.id)).content;
    const noteBase = await library.annotations.read(book.id);
    const noteSaved = savedSidecar(await library.annotations.save({
      bookId: book.id, source: noteBase.source, baselineJson: noteBase.baselineJson,
      draft: { kind: "create-note", note: "Margin", anchor: { chapterId: chapter.id, ...span(body, "two") } }
    }));
    const noteId = noteSaved.data?.annotations[0]?.id;
    if (!noteId) throw new Error("Expected a note id");
    const annotationsPath = join(root, "books", book.id, "annotations.json");
    const noteBytes = await readFile(annotationsPath);
    const noteTree = await byteMap(root);
    const noteFresh = await library.annotations.read(book.id);
    const edited = await library.annotations.save({
      bookId: book.id, source: noteFresh.source, baselineJson: noteFresh.baselineJson,
      draft: { kind: "edit-note", id: noteId, note: "Margin" }
    });
    expect(edited.status).toBe("unchanged");
    expect(sha256Hex(await readFile(annotationsPath))).toBe(sha256Hex(noteBytes));
    expect(await byteMap(root)).toEqual(noteTree);
    expect(await conflictCopyNames(join(root, "books", book.id, "conflicts"))).toEqual([]);
  });

  test("stale-base organization saves keep verified recovery copies", async () => {
    const { root, library, book, chapter } = await fixture();

    const created = savedCollection(await library.collections.save({ ...absent(), draft: { kind: "create", name: "First" } }));
    const staleCollections = { source: created.source, baselineJson: created.baselineJson };
    const collectionsPath = join(root, "collections.json");
    const seededCollections = JSON.parse(await readFile(collectionsPath, "utf8")) as CollectionsFile;
    const seededRecord = seededCollections.collections[0];
    if (!seededRecord) throw new Error("Expected a seeded collection");
    const externalCollections = `${JSON.stringify({ ...seededCollections, collections: [{ ...seededRecord, name: "External" }] }, null, 2)}\n`;
    await writeFile(collectionsPath, externalCollections);
    const collectionsBefore = await byteMap(root);
    const collectionsConflict = await library.collections.save({
      ...staleCollections, draft: { kind: "create", name: "Third" }
    });
    expect(collectionsConflict.status).toBe("conflict");
    if (collectionsConflict.status !== "conflict") throw new Error("Expected a collections conflict");
    expect(collectionsConflict.savedAs.startsWith("conflicts/")).toBe(true);
    const collectionsCopyPath = join(root, ...collectionsConflict.savedAs.split("/"));
    const collectionsCopyText = await readFile(collectionsCopyPath, "utf8");
    expect(collectionsCopyText).toBe(collectionsConflict.preserved.rawJson);
    expect(sha256Hex(await readFile(collectionsCopyPath))).toBe(collectionsConflict.preserved.hash);
    const collectionsParsed = JSON.parse(collectionsCopyText) as { collections: Array<{ name: string }>; conflictMetadata: { reason: string } };
    expect(collectionsParsed.collections.map((record) => record.name)).toContain("Third");
    expect(collectionsParsed.conflictMetadata).toMatchObject({ reason: "external-edit" });
    expect(await readFile(collectionsPath, "utf8")).toBe(externalCollections);
    expectOnlyAdded(collectionsBefore, await byteMap(root), [collectionsConflict.savedAs], ["collections.json"]);

    const goalBase = await library.goals.read(book.id);
    const goalSaved = savedSidecar(await library.goals.save({
      bookId: book.id, source: goalBase.source, baselineJson: goalBase.baselineJson,
      draft: { kind: "set-goal", targetWords: 10 }
    }));
    const goalsPath = join(root, "books", book.id, "goals.json");
    const seededGoal = JSON.parse(await readFile(goalsPath, "utf8")) as Goal;
    const externalGoals = `${JSON.stringify({ ...seededGoal, targetWords: 999 }, null, 2)}\n`;
    await writeFile(goalsPath, externalGoals);
    const goalsBefore = await byteMap(root);
    const goalsConflict = await library.goals.save({
      bookId: book.id, source: goalSaved.source, baselineJson: goalSaved.baselineJson,
      draft: { kind: "set-goal", targetWords: 30 }
    });
    expect(goalsConflict.status).toBe("conflict");
    if (goalsConflict.status !== "conflict") throw new Error("Expected a goals conflict");
    expect(goalsConflict.savedAs.includes("/conflicts/")).toBe(true);
    const goalsCopyPath = join(root, ...goalsConflict.savedAs.split("/"));
    const goalsCopyText = await readFile(goalsCopyPath, "utf8");
    expect(goalsCopyText).toBe(goalsConflict.preserved.rawJson);
    expect(sha256Hex(await readFile(goalsCopyPath))).toBe(goalsConflict.preserved.hash);
    const goalsParsed = JSON.parse(goalsCopyText) as { targetWords: number; bookId: string; conflictMetadata: { reason: string } };
    expect(goalsParsed).toMatchObject({ targetWords: 30, bookId: book.id, conflictMetadata: { reason: "external-edit" } });
    expect(await readFile(goalsPath, "utf8")).toBe(externalGoals);
    expectOnlyAdded(goalsBefore, await byteMap(root), [goalsConflict.savedAs], [`books/${book.id}/goals.json`]);

    const body = (await library.readChapter(book.id, chapter.id)).content;
    const annotationBase = await library.annotations.read(book.id);
    const noteSaved = savedSidecar(await library.annotations.save({
      bookId: book.id, source: annotationBase.source, baselineJson: annotationBase.baselineJson,
      draft: { kind: "create-note", note: "Keep this", anchor: { chapterId: chapter.id, ...span(body, "two") } }
    }));
    const note = noteSaved.data?.annotations[0];
    if (!note || note.kind !== "note") throw new Error("Expected a note record");
    const staleAnnotations = await library.annotations.read(book.id);
    const annotationsPath = join(root, "books", book.id, "annotations.json");
    const seededAnnotations = JSON.parse(await readFile(annotationsPath, "utf8")) as Annotations;
    const seededNote = seededAnnotations.annotations[0];
    if (!seededNote || seededNote.kind !== "note") throw new Error("Expected a seeded note");
    const externalAnnotations = `${JSON.stringify({ ...seededAnnotations, annotations: [{ ...seededNote, note: "External note" }] }, null, 2)}\n`;
    await writeFile(annotationsPath, externalAnnotations);
    const annotationsBefore = await byteMap(root);
    const annotationsConflict = await library.annotations.save({
      bookId: book.id, source: staleAnnotations.source, baselineJson: staleAnnotations.baselineJson,
      draft: { kind: "archive", id: note.id, archived: true }
    });
    expect(annotationsConflict.status).toBe("conflict");
    if (annotationsConflict.status !== "conflict") throw new Error("Expected an annotations conflict");
    expect(annotationsConflict.savedAs.includes("/conflicts/")).toBe(true);
    const annotationsCopyPath = join(root, ...annotationsConflict.savedAs.split("/"));
    const annotationsCopyText = await readFile(annotationsCopyPath, "utf8");
    expect(annotationsCopyText).toBe(annotationsConflict.preserved.rawJson);
    expect(sha256Hex(await readFile(annotationsCopyPath))).toBe(annotationsConflict.preserved.hash);
    const annotationsParsed = JSON.parse(annotationsCopyText) as { annotations: Array<{ id: string; archived: boolean }>; conflictMetadata: { reason: string } };
    expect(annotationsParsed.annotations.find((entry) => entry.id === note.id)).toMatchObject({ archived: true });
    expect(annotationsParsed.conflictMetadata).toMatchObject({ reason: "external-edit" });
    expect(await readFile(annotationsPath, "utf8")).toBe(externalAnnotations);
    expectOnlyAdded(annotationsBefore, await byteMap(root), [annotationsConflict.savedAs], [`books/${book.id}/annotations.json`]);
  });

  test("goal progress stays honest about unreadable and settled-deleted chapters", async () => {
    const { root, library, book } = await fixture();
    const doomed = await library.createChapter(book.id, { title: "Doomed", content: "Doomed chapter text" });
    const doomedPath = join(root, "books", book.id, "chapters", doomed.path);
    await writeFile(doomedPath, "---\nid: [unterminated\n---\nNot countable");
    expect(await library.goals.progress(book.id)).toEqual({
      status: "incomplete", bookId: book.id, targetWords: null, unreadableChapters: 1
    });
    await rm(doomedPath);
    expect(await library.goals.progress(book.id)).toEqual({
      status: "complete", bookId: book.id, targetWords: null, savedWords: 2, remaining: null
    });
  });

  test("annotation anchors verify, go stale on rewrite and keep unknown fields", async () => {
    const { root, library, book } = await fixture();
    const chapter = await library.createChapter(book.id, { title: "Saved", content: "Alpha beta gamma" });
    const body = (await library.readChapter(book.id, chapter.id)).content;
    const base = await library.annotations.read(book.id);
    const created = savedSidecar(await library.annotations.save({
      bookId: book.id, source: base.source, baselineJson: base.baselineJson,
      draft: { kind: "create-note", note: "Keep this", anchor: { chapterId: chapter.id, ...span(body, "beta") } }
    }));
    const record = created.data?.annotations[0];
    if (!record || record.kind !== "note") throw new Error("Expected a note record");

    const beforeInspect = await byteMap(root);
    expect(await library.annotations.inspectAnchor(book.id, record.id)).toEqual({
      status: "verified",
      annotation: { id: record.id, note: "Keep this", excerpt: "beta" },
      anchor: record.anchor
    });
    expect(await byteMap(root)).toEqual(beforeInspect);

    const current = await library.readChapter(book.id, chapter.id);
    const rewritten = await library.saveChapter(book.id, chapter.id, "Alpha beta gamma revised", {
      baseVersion: current.version, baseHash: current.hash
    });
    expect(rewritten.status).toBe("saved");
    if (rewritten.status !== "saved") throw new Error("Expected a chapter save");
    expect(await library.annotations.inspectAnchor(book.id, record.id)).toEqual({
      status: "stale",
      annotation: { id: record.id, note: "Keep this", excerpt: "beta" }
    });
    const retained = await library.annotations.read(book.id);
    expect(retained.data?.annotations[0]).toMatchObject({ id: record.id, kind: "note", note: "Keep this", anchor: { excerpt: "beta" } });

    const annotationsPath = join(root, "books", book.id, "annotations.json");
    const seeded = JSON.parse(await readFile(annotationsPath, "utf8")) as Annotations;
    await writeFile(annotationsPath, `${JSON.stringify({
      ...seeded,
      future: { literal: "  界\r\n " },
      annotations: seeded.annotations.map((entry) => ({ ...entry, futureNote: "preserve me" }))
    }, null, 2)}\n`);
    const fresh = await library.annotations.read(book.id);
    const edited = await library.annotations.save({
      bookId: book.id, source: fresh.source, baselineJson: fresh.baselineJson,
      draft: { kind: "edit-note", id: record.id, note: "Keep this always" }
    });
    expect(edited.status).toBe("saved");
    const roundTripped = await library.annotations.read(book.id);
    expect(roundTripped.data).toMatchObject({ future: { literal: "  界\r\n " } });
    expect(roundTripped.data?.annotations[0]).toMatchObject({ note: "Keep this always", futureNote: "preserve me" });
  });

  test("corrupt and newer-schema sidecars refuse without writing", async () => {
    const corrupt = "{not valid json";
    const seed = async (path: string, value: string): Promise<void> => { await writeFile(path, value); };
    const seedJson = async (path: string, value: unknown): Promise<void> => {
      await seed(path, `${JSON.stringify(value, null, 2)}\n`);
    };

    const collections = await fixture();
    const collectionsPath = join(collections.root, "collections.json");
    await seed(collectionsPath, corrupt);
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.read(), "format");
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.save({
      ...absent(), draft: { kind: "create", name: "Replacement" }
    }), "format");
    expect(await conflictCopyNames(join(collections.root, "conflicts"))).toEqual([]);

    const collectionsNewer = await fixture();
    const collectionsNewerPath = join(collectionsNewer.root, "collections.json");
    await seedJson(collectionsNewerPath, { schemaVersion: 2, revision: 1, collections: [] });
    await expectRefusedUnchanged(collectionsNewer.root, () => collectionsNewer.library.collections.read(), "newer-schema");
    expect(await conflictCopyNames(join(collectionsNewer.root, "conflicts"))).toEqual([]);

    const goals = await fixture();
    const goalsPath = join(goals.root, "books", goals.book.id, "goals.json");
    await seed(goalsPath, corrupt);
    await expectRefusedUnchanged(goals.root, () => goals.library.goals.read(goals.book.id), "format");
    expect(await conflictCopyNames(join(goals.root, "books", goals.book.id, "conflicts"))).toEqual([]);

    const goalsNewer = await fixture();
    const goalsNewerPath = join(goalsNewer.root, "books", goalsNewer.book.id, "goals.json");
    await seedJson(goalsNewerPath, { schemaVersion: 2, bookId: goalsNewer.book.id, revision: 1, targetWords: null });
    await expectRefusedUnchanged(goalsNewer.root, () => goalsNewer.library.goals.read(goalsNewer.book.id), "newer-schema");
    expect(await conflictCopyNames(join(goalsNewer.root, "books", goalsNewer.book.id, "conflicts"))).toEqual([]);

    const annotations = await fixture();
    const annotationsPath = join(annotations.root, "books", annotations.book.id, "annotations.json");
    await seed(annotationsPath, corrupt);
    await expectRefusedUnchanged(annotations.root, () => annotations.library.annotations.read(annotations.book.id), "format");
    expect(await conflictCopyNames(join(annotations.root, "books", annotations.book.id, "conflicts"))).toEqual([]);

    const annotationsNewer = await fixture();
    const annotationsNewerPath = join(annotationsNewer.root, "books", annotationsNewer.book.id, "annotations.json");
    await seedJson(annotationsNewerPath, { schemaVersion: 2, bookId: annotationsNewer.book.id, revision: 1, annotations: [] });
    await expectRefusedUnchanged(annotationsNewer.root, () => annotationsNewer.library.annotations.read(annotationsNewer.book.id), "newer-schema");
    expect(await conflictCopyNames(join(annotationsNewer.root, "books", annotationsNewer.book.id, "conflicts"))).toEqual([]);
  });

  test("oversize sidecars refuse without writing", async () => {
    const seedJson = async (path: string, value: unknown): Promise<void> => {
      await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
    };
    // Otherwise-valid documents padded past the 2,500,000-byte cap, so size is the only refusal reason.
    const padding = "x".repeat(2_500_001);

    const collections = await fixture();
    const collectionsPath = join(collections.root, "collections.json");
    await seedJson(collectionsPath, { schemaVersion: 1, revision: 1, collections: [], padding });
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.read(), "invalid");
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.save({
      ...absent(), draft: { kind: "create", name: "Replacement" }
    }), "invalid");
    expect(await conflictCopyNames(join(collections.root, "conflicts"))).toEqual([]);

    const goals = await fixture();
    const goalsPath = join(goals.root, "books", goals.book.id, "goals.json");
    await seedJson(goalsPath, { schemaVersion: 1, bookId: goals.book.id, revision: 1, targetWords: null, padding });
    await expectRefusedUnchanged(goals.root, () => goals.library.goals.read(goals.book.id), "invalid");
    expect(await conflictCopyNames(join(goals.root, "books", goals.book.id, "conflicts"))).toEqual([]);

    const annotations = await fixture();
    const annotationsPath = join(annotations.root, "books", annotations.book.id, "annotations.json");
    await seedJson(annotationsPath, { schemaVersion: 1, bookId: annotations.book.id, revision: 1, annotations: [], padding });
    await expectRefusedUnchanged(annotations.root, () => annotations.library.annotations.read(annotations.book.id), "invalid");
    expect(await conflictCopyNames(join(annotations.root, "books", annotations.book.id, "conflicts"))).toEqual([]);
  });

  test("recovery copies refuse as active sidecars", async () => {
    const seedJson = async (path: string, value: unknown): Promise<void> => {
      await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
    };
    const conflictMetadata = { reason: "external-edit" };

    const collections = await fixture();
    const collectionsPath = join(collections.root, "collections.json");
    await seedJson(collectionsPath, { schemaVersion: 1, revision: 1, collections: [], conflictMetadata });
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.read(), "invalid");
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.save({
      ...absent(), draft: { kind: "create", name: "Replacement" }
    }), "invalid");
    expect(await conflictCopyNames(join(collections.root, "conflicts"))).toEqual([]);

    const goals = await fixture();
    const goalsPath = join(goals.root, "books", goals.book.id, "goals.json");
    await seedJson(goalsPath, { schemaVersion: 1, bookId: goals.book.id, revision: 1, targetWords: null, conflictMetadata });
    await expectRefusedUnchanged(goals.root, () => goals.library.goals.read(goals.book.id), "invalid");
    expect(await conflictCopyNames(join(goals.root, "books", goals.book.id, "conflicts"))).toEqual([]);

    const annotations = await fixture();
    const annotationsPath = join(annotations.root, "books", annotations.book.id, "annotations.json");
    await seedJson(annotationsPath, { schemaVersion: 1, bookId: annotations.book.id, revision: 1, annotations: [], conflictMetadata });
    await expectRefusedUnchanged(annotations.root, () => annotations.library.annotations.read(annotations.book.id), "invalid");
    expect(await conflictCopyNames(join(annotations.root, "books", annotations.book.id, "conflicts"))).toEqual([]);
  });

  test("foreign-owner sidecars refuse without writing", async () => {
    const seedJson = async (path: string, value: unknown): Promise<void> => {
      await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
    };

    const collections = await fixture();
    const collectionsPath = join(collections.root, "collections.json");
    await seedJson(collectionsPath, { schemaVersion: 1, bookId: collections.book.id, revision: 1, targetWords: null });
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.read(), "invalid");
    await expectRefusedUnchanged(collections.root, () => collections.library.collections.save({
      ...absent(), draft: { kind: "create", name: "Replacement" }
    }), "invalid");
    expect(await conflictCopyNames(join(collections.root, "conflicts"))).toEqual([]);

    const goals = await fixture();
    const goalsTwin = await goals.library.createBook({ title: "Foreign owner" });
    const goalsPath = join(goals.root, "books", goals.book.id, "goals.json");
    await seedJson(goalsPath, { schemaVersion: 1, bookId: goalsTwin.id, revision: 1, targetWords: null });
    await expectRefusedUnchanged(goals.root, () => goals.library.goals.read(goals.book.id), "invalid");
    expect(await conflictCopyNames(join(goals.root, "books", goals.book.id, "conflicts"))).toEqual([]);

    const annotations = await fixture();
    const annotationsTwin = await annotations.library.createBook({ title: "Foreign owner" });
    const annotationsPath = join(annotations.root, "books", annotations.book.id, "annotations.json");
    await seedJson(annotationsPath, { schemaVersion: 1, bookId: annotationsTwin.id, revision: 1, annotations: [] });
    await expectRefusedUnchanged(annotations.root, () => annotations.library.annotations.read(annotations.book.id), "invalid");
    expect(await conflictCopyNames(join(annotations.root, "books", annotations.book.id, "conflicts"))).toEqual([]);
  });

  test("a collections write failure keeps the old bytes", async () => {
    const { root, env, library } = await fixture();
    const created = savedCollection(await library.collections.save({ ...absent(), draft: { kind: "create", name: "Shelf" } }));
    const recordId = created.data?.collections[0]?.id;
    if (!recordId) throw new Error("Expected a collection id");
    const activePath = join(root, "collections.json");
    const beforeHash = sha256Hex(await readFile(activePath));
    const beforeTree = await byteMap(root);
    const commit = env.storage.commitFile.bind(env.storage);
    let activeAttempts = 0;
    env.storage.commitFile = async (path, bytes, expected) => {
      if (path.at(-1) === "collections.json") {
        activeAttempts += 1;
        throw new Error("Synthetic refusal before publication");
      }
      return commit(path, bytes, expected);
    };
    try {
      const error = await library.collections.save({
        source: created.source, baselineJson: created.baselineJson,
        draft: { kind: "rename", id: recordId, name: "Renamed" }
      }).then(() => null, (cause: unknown) => cause);
      expect(error).toBeInstanceOf(SidecarWriteError);
      expect(error).toMatchObject({ outcome: "uncertain", phase: "active" });
      expect(activeAttempts).toBe(1);
      expect(await byteMap(root)).toEqual(beforeTree);
    } finally {
      env.storage.commitFile = commit;
    }
    expect((await library.collections.read()).data).toEqual(created.data);
    expect(sha256Hex(await readFile(activePath))).toBe(beforeHash);
  });

  test("an annotations write failure keeps the old bytes", async () => {
    const { root, env, library, book, chapter } = await fixture();
    const body = (await library.readChapter(book.id, chapter.id)).content;
    const noteBase = await library.annotations.read(book.id);
    const noteSaved = savedSidecar(await library.annotations.save({
      bookId: book.id, source: noteBase.source, baselineJson: noteBase.baselineJson,
      draft: { kind: "create-note", note: "Margin", anchor: { chapterId: chapter.id, ...span(body, "two") } }
    }));
    const noteId = noteSaved.data?.annotations[0]?.id;
    if (!noteId) throw new Error("Expected a note id");
    const activePath = join(root, "books", book.id, "annotations.json");
    const beforeHash = sha256Hex(await readFile(activePath));
    const beforeTree = await byteMap(root);
    const commit = env.storage.commitFile.bind(env.storage);
    let activeAttempts = 0;
    env.storage.commitFile = async (path, bytes, expected) => {
      if (path.at(-1) === "annotations.json") {
        activeAttempts += 1;
        throw new Error("Synthetic refusal before publication");
      }
      return commit(path, bytes, expected);
    };
    try {
      const error = await library.annotations.save({
        bookId: book.id, source: noteSaved.source, baselineJson: noteSaved.baselineJson,
        draft: { kind: "edit-note", id: noteId, note: "Edited" }
      }).then(() => null, (cause: unknown) => cause);
      expect(error).toBeInstanceOf(SidecarWriteError);
      expect(error).toMatchObject({ outcome: "uncertain", phase: "active" });
      expect(activeAttempts).toBe(1);
      expect(await byteMap(root)).toEqual(beforeTree);
    } finally {
      env.storage.commitFile = commit;
    }
    expect((await library.annotations.read(book.id)).data).toEqual(noteSaved.data);
    expect(sha256Hex(await readFile(activePath))).toBe(beforeHash);
  });

  test("organization calls refuse escaping book ids", async () => {
    const { root, library } = await fixture();
    const before = await byteMap(root);
    expect(await rejectionCode(library.goals.read("../escape"))).toBe("invalid");
    expect(await rejectionCode(library.annotations.save({
      bookId: "../escape",
      source: { kind: "absent", revision: 0 },
      baselineJson: null,
      draft: { kind: "archive", id: "ann_valid01", archived: true }
    }))).toBe("invalid");
    expect(await byteMap(root)).toEqual(before);
    expect(await exists(join(dirname(root), "escape"))).toBe(false);
    expect(await exists(join(root, "escape"))).toBe(false);
  });
});
