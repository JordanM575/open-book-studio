import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library } from "../src/main/library/store";
import { ToolBridge, ToolError } from "../src/main/agent/tool-bridge";
import { chapterToolCatalog } from "../src/main/agent/tools";

const cleanups: string[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-tool-bridge-"));
  cleanups.push(root);
  const library = await Library.open(root);
  const book = await library.createBook({ title: "The Salt Road" });
  const chapter = await library.createChapter(book.id, {
    title: "The Door",
    content: "The door was open.\n"
  });
  return { library, book, chapter, bridge: new ToolBridge(() => library) };
}

describe("tool catalog", () => {
  test("lists every studio tool with a schema and a tier", () => {
    const catalog = chapterToolCatalog();
    expect(catalog.length).toBeGreaterThan(15);
    for (const tool of catalog) {
      expect(tool.name).toMatch(/^[a-z_]+$/);
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toHaveProperty("type", "object");
      expect(["read", "write", "destructive"]).toContain(tool.tier);
    }
  });

  test("projects only visible built-in descriptors before schema conversion", () => {
    const eager = chapterToolCatalog();
    const names = new Set(eager.filter(({ tier }) => tier === "read").map(({ name }) => name));
    names.delete("table_of_contents");
    expect(names.size).toBe(5);
    const visited: string[] = [];
    const projected = chapterToolCatalog((name) => {
      visited.push(name);
      return names.has(name);
    });
    expect(visited).toEqual(eager.map(({ name }) => name));
    expect(projected).toEqual(eager.filter(({ name }) => names.has(name)));
    expect(JSON.stringify(projected)).toBe(JSON.stringify(eager.filter(({ name }) => names.has(name))));
    expect(chapterToolCatalog(() => false)).toEqual([]);
    expect(chapterToolCatalog()).toEqual(eager);
  });

  test("actual Discuss and Edit catalogs retain exact visible schemas and existing plugin behavior", async () => {
    const { library, book } = await fixture();
    const current = (await library.readBook(book.id)).book;
    const disabledTools = ["table_of_contents", "append_to_chapter"];
    await library.updateBook(book.id, {
      settings: { ...current.settings, agent: { ...current.settings.agent, disabledTools } }
    });
    const saved = await library.readBook(book.id);
    let folderReads = 0;
    const bridge = new ToolBridge(() => library, () => { folderReads++; return null; });
    const eager = chapterToolCatalog();
    const discuss = await bridge.catalogFor(book.id, "discuss");
    expect(discuss).toEqual(eager.filter(({ name, tier }) => tier === "read" && !disabledTools.includes(name)));
    expect(discuss).toHaveLength(5);
    expect(folderReads).toBe(0);
    const edit = await bridge.catalogFor(book.id, "edit");
    expect(edit).toEqual(eager.filter(({ name }) => !disabledTools.includes(name)));
    expect(folderReads).toBe(1);
    expect(await bridge.catalog()).toEqual(eager);
    expect(folderReads).toBe(2);
    expect(await library.readBook(book.id)).toEqual(saved);
  });

  test("does not publish a tool catalog for a library replaced while its saved book read is pending", async () => {
    const first = await fixture();
    const second = await fixture();
    const beforeFirst = await first.library.readBook(first.book.id);
    const secondBook = (await second.library.readBook(second.book.id)).book;
    await second.library.updateBook(second.book.id, {
      settings: { ...secondBook.settings, agent: { ...secondBook.settings.agent, disabledTools: ["table_of_contents"] } }
    });
    const beforeSecond = await second.library.readBook(second.book.id);
    let current: Library | null = first.library;
    let pluginReads = 0;
    const bridge = new ToolBridge(() => current, () => {
      pluginReads += 1;
      throw new Error("Discuss must not load a plugin");
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const originalRead = first.library.readBook.bind(first.library);
    const heldRead = spyOn(first.library, "readBook").mockImplementationOnce(async (bookId) => {
      const saved = await originalRead(bookId);
      entered.resolve();
      await release.promise;
      return saved;
    });
    const pending = bridge.catalogFor(first.book.id, "discuss");
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Catalog finished before the held read."); })]);
      expect(heldRead).toHaveBeenCalledTimes(1);
      current = second.library;
      release.resolve();
      expect(await pending).toEqual([]);
      const fresh = await bridge.catalogFor(second.book.id, "discuss");
      expect(fresh.map(({ name }) => name).toSorted()).toEqual(chapterToolCatalog()
        .filter(({ tier, name }) => tier === "read" && name !== "table_of_contents")
        .map(({ name }) => name).toSorted());
      expect(fresh.length).toBeGreaterThan(0);
      expect(pluginReads).toBe(0);
      const reopenedFirst = await Library.open(first.library.root);
      const reopenedSecond = await Library.open(second.library.root);
      expect(await reopenedFirst.readBook(first.book.id)).toEqual(beforeFirst);
      expect(await reopenedSecond.readBook(second.book.id)).toEqual(beforeSecond);
    } finally {
      release.resolve();
      try { await pending.catch(() => {}); } finally { heldRead.mockRestore(); }
    }
  });

  test("does not publish an Edit catalog for a library replaced during catalog discovery", async () => {
    const first = await fixture();
    const second = await fixture();
    const beforeFirst = await first.library.readBook(first.book.id);
    const secondBook = (await second.library.readBook(second.book.id)).book;
    await second.library.updateBook(second.book.id, {
      settings: { ...secondBook.settings, agent: { ...secondBook.settings.agent, disabledTools: ["append_to_chapter"] } }
    });
    const beforeSecond = await second.library.readBook(second.book.id);
    let current: Library | null = first.library;
    let folderReads = 0;
    const bridge = new ToolBridge(() => current, () => {
      folderReads += 1;
      return null;
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const originalCatalog = bridge.catalog.bind(bridge);
    const heldCatalog = spyOn(bridge, "catalog").mockImplementationOnce(async (includeBuiltIn) => {
      const saved = await originalCatalog(includeBuiltIn);
      expect(saved).toEqual(chapterToolCatalog());
      entered.resolve();
      await release.promise;
      return saved;
    });
    const pending = bridge.catalogFor(first.book.id, "edit");
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Catalog finished before held discovery."); })]);
      expect(heldCatalog).toHaveBeenCalledTimes(1);
      expect(folderReads).toBe(1);
      current = second.library;
      release.resolve();
      expect(await pending).toEqual([]);
      const fresh = await bridge.catalogFor(second.book.id, "edit");
      expect(fresh).toEqual(chapterToolCatalog().filter(({ name }) => name !== "append_to_chapter"));
      expect(fresh.length).toBeGreaterThan(0);
      expect(folderReads).toBe(2);
      const reopenedFirst = await Library.open(first.library.root);
      const reopenedSecond = await Library.open(second.library.root);
      expect(await reopenedFirst.readBook(first.book.id)).toEqual(beforeFirst);
      expect(await reopenedSecond.readBook(second.book.id)).toEqual(beforeSecond);
    } finally {
      release.resolve();
      try { await pending.catch(() => {}); } finally { heldCatalog.mockRestore(); }
    }
  });

  test("separates the read, write and destructive tools", () => {
    const catalog = chapterToolCatalog();
    const tier = (name: string) => catalog.find((tool) => tool.name === name)?.tier;
    expect(tier("read_story_bible")).toBe("read");
    expect(tier("table_of_contents")).toBe("read");
    expect(tier("append_to_chapter")).toBe("write");
    expect(tier("replace_in_chapter")).toBe("write");
    expect(tier("overwrite_chapter")).toBe("destructive");
    expect(tier("delete_chapter")).toBe("destructive");
    expect(tier("remove_memory")).toBe("destructive");
  });
});

describe("tool bridge", () => {
  test("reads the Story Bible of the open book", async () => {
    const { bridge, book } = await fixture();
    const result = (await bridge.run({ bookId: book.id, name: "read_story_bible", args: {} })) as unknown as {
      ok: boolean;
      book: { title: string };
    };
    expect(result.ok).toBe(true);
    expect(result.book.title).toBe("The Salt Road");
  });

  test("writes through the library, so the file on disk changes", async () => {
    const { bridge, book, chapter, library } = await fixture();
    const result = (await bridge.run({
      bookId: book.id,
      name: "append_to_chapter",
      args: { chapterId: chapter.id, text: "The hall was cold." }
    })) as { ok: boolean };
    expect(result.ok).toBe(true);
    const disk = await library.readChapter(book.id, chapter.id);
    expect(disk.content).toContain("The hall was cold.");
  });

  test("rejects arguments that do not fit the tool's schema", async () => {
    const { bridge, book, chapter } = await fixture();
    await expect(
      bridge.run({ bookId: book.id, name: "append_to_chapter", args: { chapterId: chapter.id } })
    ).rejects.toThrow(/arguments do not fit/i);
  });

  test("refuses an unknown tool", async () => {
    const { bridge, book } = await fixture();
    await expect(
      bridge.run({ bookId: book.id, name: "not_a_tool", args: {} })
    ).rejects.toThrow(/Unknown tool/);
  });

  test("refuses a destructive tool unless the caller opts in", async () => {
    const { bridge, book, chapter, library } = await fixture();
    await expect(
      bridge.run({
        bookId: book.id,
        name: "overwrite_chapter",
        args: { chapterId: chapter.id, content: "Replaced.\n" }
      })
    ).rejects.toThrow(/destructive/i);
    expect((await library.readChapter(book.id, chapter.id)).content).not.toBe("Replaced.\n");
  });

  test("leaves an undo checkpoint the studio can restore", async () => {
    const { bridge, book, chapter, library } = await fixture();
    const before = (await library.readChapter(book.id, chapter.id)).content;
    await bridge.run({
      bookId: book.id,
      name: "append_to_chapter",
      args: { chapterId: chapter.id, text: "Added by another agent." }
    });
    expect((await library.readChapter(book.id, chapter.id)).content).not.toBe(before);

    const { CheckpointStore } = await import("../src/main/agent/checkpoints");
    const store = new CheckpointStore(library.root);
    const checkpoint = await store.latest(book.id);
    expect(checkpoint?.entries[0]?.before).toBe(before);
  });

  test("a delete leaves a checkpoint that can bring back the chapter itself", async () => {
    const { bridge, book, chapter, library } = await fixture();
    await bridge.run({ bookId: book.id, name: "delete_chapter", args: { chapterId: chapter.id }, allowDestructive: true });

    const { CheckpointStore } = await import("../src/main/agent/checkpoints");
    const entry = (await new CheckpointStore(library.root).latest(book.id))?.entries[0];
    expect(entry).toMatchObject({ chapterId: chapter.id, deleted: true, order: 1 });
    expect(entry?.trashedAt).toMatch(new RegExp(`^\\.studio/trash/${book.id}/[a-z0-9]+-0001-the-door\\.md$`));

    const back = await library.restoreChapter(book.id, chapter.id, entry?.trashedAt ?? "");
    expect([back.id, back.content]).toEqual([chapter.id, chapter.content]);
  });

  test("explains that no library is open", async () => {
    const bridge = new ToolBridge(() => null);
    await expect(
      bridge.run({ bookId: "book_test0001", name: "read_story_bible", args: {} })
    ).rejects.toBeInstanceOf(ToolError);
  });
});
