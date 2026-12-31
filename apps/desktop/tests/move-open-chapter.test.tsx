/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import type { AgentEvent } from "@ai-book-studio/core/agent";
import type { DraftInput, LibraryChangeEvent, SaveChapterInput } from "@ai-book-studio/core/ipc";
import type { Chapter, ReorderChapterResult, ReorderDirection } from "@ai-book-studio/core/schema";
import type { ChapterRequest } from "@ai-book-studio/app/views/WorkspaceView";
import { DraftBuffer } from "../src/main/drafts";
import { Library } from "../src/main/library/store";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;

beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
});
afterAll(async () => {
  await unmountDom();
});

const roots: string[] = [];
const heldStructuralReplies = new Set<() => void>();
const bridgeTasks = new Set<Promise<unknown>>();

function trackBridge<T>(task: Promise<T>): Promise<T> {
  bridgeTasks.add(task);
  void task.then(() => bridgeTasks.delete(task), () => bridgeTasks.delete(task));
  return task;
}

async function drainBridge(): Promise<void> {
  while (bridgeTasks.size) await Promise.allSettled([...bridgeTasks]);
}

afterEach(async () => {
  testing.cleanup();
  // A failing assertion may leave a synthetic storage reply held. Release it before
  // draining actual bridge operations; never remove a library while one still owns it.
  for (const release of [...heldStructuralReplies]) release();
  await drainBridge();
  // Retain the preexisting unmount-save grace; also drain any operation started in it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  await drainBridge();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/*
 * Moving chapters while one is open (QA D5). A move rewrites `order` in every chapter file it shifts,
 * the open chapter's included, so that file's version and hash change although its words do not. The
 * workspace, the rail, the editor and the chat are the real components; the bridge behind them
 * answers from a real library in a temporary folder, the way the main process does, so every save
 * below is checked against the file's version and hash, and a stale base becomes a conflict copy.
 */

const TURN = "turn_move000001";

function ok<T>(data: T): { ok: true; data: T } {
  return { ok: true, data };
}

interface Workspace {
  root: string;
  library: Library;
  bookId: string;
  chapters: Chapter[];
  notices: unknown[];
  saveReceipts: Chapter[];
  drafts: DraftBuffer;
  clearDraft: ReturnType<typeof mock>;
  handledRequests: ChapterRequest[];
  requestChapter: (request: ChapterRequest | null) => void;
  read: ReturnType<typeof mock>;
  create: ReturnType<typeof mock>;
  remove: ReturnType<typeof mock>;
  start: ReturnType<typeof mock>;
  reorder: ReturnType<typeof mock>;
  move: ReturnType<typeof mock>;
  emitAgent: (event: AgentEvent) => void;
}

interface MountOptions {
  /** Hold each move's answer this long after the library has written it, like a long book on a slow disk. */
  moveReplyDelayMs?: number;
  /** Replace the library's reorder, for example with one that meets an outside edit. */
  reorder?: (workspace: Workspace, chapterId: string, direction: ReorderDirection) => Promise<ReorderChapterResult>;
  /** Hold the actual checked drag result at its existing bridge boundary. */
  move?: (workspace: Workspace, chapterId: string, targetIndex: number) => Promise<ReorderChapterResult>;
  /** Chapter titles and text, opened on the first. */
  book?: Array<{ title: string; content: string }>;
  /** Refuse checked text saves without changing the real library. */
  refuseSave?: () => boolean;
}

const SALT_ROAD = [
  { title: "One", content: "The tide was out.\n" },
  { title: "Two", content: "Mara walked on.\n" },
  { title: "Three", content: "The gate was shut.\n" }
];

async function mountWorkspace({ moveReplyDelayMs = 0, reorder, move, book = SALT_ROAD, refuseSave }: MountOptions = {}): Promise<Workspace> {
  const root = await mkdtemp(join(tmpdir(), "studio-move-open-"));
  roots.push(root);
  const library = await Library.open(root);
  const created = await library.createBook({ title: "The Salt Road" });
  const chapters: Chapter[] = [];
  for (const chapter of book) chapters.push(await library.createChapter(created.id, chapter));
  const drafts = new DraftBuffer();
  const agentListeners = new Set<(event: AgentEvent) => void>();
  const start = mock(async (_request: unknown) => ok({ turnId: TURN, threadId: "thread_move000001" }));
  const reply = async <T,>(result: T): Promise<{ ok: true; data: T }> => {
    if (moveReplyDelayMs) await new Promise((resolve) => setTimeout(resolve, moveReplyDelayMs));
    return ok(result);
  };
  const workspace: Workspace = {
    root,
    library,
    bookId: created.id,
    chapters,
    notices: [],
    saveReceipts: [],
    drafts,
    clearDraft: mock(async (bookId: string, chapterId: string) => { drafts.clear(bookId, chapterId); return ok(null); }),
    handledRequests: [],
    requestChapter: () => { throw new Error("fixture is not mounted"); },
    read: mock(async (bookId: string) => ok(await library.readBook(bookId))),
    create: mock(async (bookId: string) => ok(await library.createChapter(bookId, {}))),
    remove: mock(async (bookId: string, chapterId: string) => ok(await library.deleteChapter(bookId, chapterId))),
    start,
    reorder: mock(async (bookId: string, chapterId: string, direction: ReorderDirection) =>
      reply(await (reorder ? reorder(workspace, chapterId, direction) : library.reorderChapter(bookId, chapterId, direction)))
    ),
    move: mock(async (bookId: string, chapterId: string, targetIndex: number) =>
      reply(await (move ? move(workspace, chapterId, targetIndex) : library.moveChapterTo(bookId, chapterId, targetIndex)))
    ),
    emitAgent: (event) => {
      for (const listener of [...agentListeners]) listener(event);
    }
  };

  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: {
      open: (bookId: string) => trackBridge(workspace.read(bookId))
    },
    chapters: {
      save: (input: SaveChapterInput) => trackBridge((async () => {
        if (refuseSave?.()) return { ok: false, error: { code: "io", message: "Synthetic checked-save refusal." } };
        const result = await library.saveChapter(input.bookId, input.chapterId, input.content, {
          baseVersion: input.baseVersion,
          baseHash: input.baseHash
        });
        if (result.status === "saved") workspace.saveReceipts.push(result.chapter);
        return ok(result);
      })()),
      create: (bookId: string) => trackBridge(workspace.create(bookId)),
      reorder: (bookId: string, chapterId: string, direction: ReorderDirection) => trackBridge(workspace.reorder(bookId, chapterId, direction)),
      move: (bookId: string, chapterId: string, targetIndex: number) => trackBridge(workspace.move(bookId, chapterId, targetIndex)),
      delete: (bookId: string, chapterId: string) => trackBridge(workspace.remove(bookId, chapterId))
    },
    conflicts: {
      list: (bookId: string) => trackBridge(library.listConflicts(bookId).then(ok)),
      reveal: mock(async () => ok(null))
    },
    drafts: {
      set: async (input: DraftInput) => {
        drafts.set(input);
        return ok(null);
      },
      clear: (bookId: string, chapterId: string) => trackBridge(workspace.clearDraft(bookId, chapterId)),
      onFlushRequest: () => () => {}
    },
    recovery: { list: async () => ok([]) },
    images: { list: async () => ok({ manifest: { images: [] } }) },
    library: { onChange: (_callback: (change: LibraryChangeEvent) => void) => () => {} },
    agent: {
      onEvent: (callback: (event: AgentEvent) => void) => {
        agentListeners.add(callback);
        return () => agentListeners.delete(callback);
      },
      ambient: async () => ok(null),
      start,
      stop: mock(async () => ok(null)),
      approve: mock(async () => ok(null)),
      undoLast: mock(async () => ok({ restored: 0, skipped: 0 })),
      threads: {
        list: async () => ok([]),
        read: async () => ok({ thread: null, planRuntime: null }),
        fork: mock(async () => ok(null)),
        remove: mock(async () => ok(null)),
        rename: mock(async () => ok(null))
      }
    },
    voice: {
      connections: async () => ok([]),
      speakers: async () => ok({ available: false, connectionLabel: null, endpoint: null, model: null, voices: [] })
    }
  };

  const props = {
    bookId: created.id,
    theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
    libraryRoot: root,
    libraryStorage: undefined,
    onBack: () => {},
    onNotice: (error: unknown) => workspace.notices.push(error),
    onSchemaRefusal: () => {},
    onChapterRequestHandled: (request: ChapterRequest) => { workspace.handledRequests.push(request); }
  };
  const mounted = testing.render(React.createElement(WorkspaceView, props));
  workspace.requestChapter = (chapterRequest) => {
    mounted.rerender(React.createElement(WorkspaceView, { ...props, chapterRequest }));
  };
  if (book.length) await testing.waitFor(() => expect(editorText()).toBe(book[0]?.content ?? ""));
  else await testing.waitFor(() => expect(view().getByRole("heading", { name: created.title })).toBeTruthy());
  return workspace;
}

function view(): ReturnType<typeof testing.within> {
  return testing.within(document.body);
}

function textarea(): HTMLTextAreaElement {
  return view().getByTestId("manuscript-text") as HTMLTextAreaElement;
}

function editorText(): string {
  return textarea().value;
}

function type(text: string): void {
  testing.fireEvent.change(textarea(), { target: { value: editorText() + text } });
}

function railTitles(): string[] {
  return view()
    .getAllByTestId("chapter-row")
    .map((row: HTMLElement) => row.querySelector('[data-testid="chapter-title"]')?.textContent ?? "");
}

function saveStatus(): string {
  return view().getByTestId("save-status").getAttribute("aria-label") ?? "";
}

async function settle(ms: number): Promise<void> {
  await testing.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function chapterFile(workspace: Workspace, chapter: Chapter): Promise<string> {
  return readFile(join(workspace.root, "books", workspace.bookId, "chapters", chapter.path), "utf8");
}

async function conflictFiles(workspace: Workspace): Promise<string[]> {
  const names = await readdir(join(workspace.root, "books", workspace.bookId, "conflicts")).catch(() => []);
  return names.filter((name) => name.endsWith(".md")).sort();
}

/** Wait until the open chapter's file holds `text`, then prove it got there by an ordinary save. */
async function expectSavedNormally(workspace: Workspace, chapter: Chapter, text: string): Promise<void> {
  await testing.waitFor(
    async () => {
      // The chapter file can be visible while the checked save is still rebuilding its catalog.
      // Require the actual saved bridge receipt as well as disk bytes within the same deadline.
      expect(workspace.saveReceipts.some((saved) => saved.id === chapter.id && saved.content.includes(text))).toBe(true);
      expect(await chapterFile(workspace, chapter)).toContain(text);
    },
    { timeout: 4000 }
  );
  await testing.waitFor(() => expect(saveStatus()).toStartWith("Saved"));
  expect(await conflictFiles(workspace)).toEqual([]);
  expect(await workspace.library.listConflicts(workspace.bookId)).toHaveLength(0);
  expect(view().queryByText("This chapter was saved somewhere else")).toBeNull();
  expect(workspace.notices).toEqual([]);
}

async function chooseChapterAction(launcher: HTMLElement | undefined, action: "move-chapter-down" | "delete-chapter"): Promise<void> {
  if (!launcher) throw new Error("Missing chapter actions launcher");
  launcher.focus();
  await testing.act(async () => { testing.fireEvent.click(launcher); });
  const dialog = await view().findByRole("dialog", { name: "Chapter actions" });
  await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByTestId(action)); });
  await testing.waitFor(() => expect(view().queryByRole("dialog", { name: "Chapter actions" })).toBeNull());
}

async function moveFirstDown(): Promise<void> {
  await chooseChapterAction(view().getAllByTestId("chapter-actions-launcher")[0], "move-chapter-down");
}

async function requestChapterDelete(title: string): Promise<void> {
  await chooseChapterAction(view().getByRole("button", { name: `Actions for ${title}` }), "delete-chapter");
  await view().findByRole("dialog", { name: "Delete this chapter?" });
}

/** The drag the rail listens for: pick up one row, hold it over another and let go. */
async function drag(fromIndex: number, toIndex: number): Promise<void> {
  const items = view().getAllByTestId("chapter-item");
  const source = items[fromIndex];
  const target = items[toIndex];
  if (!(source instanceof HTMLLIElement) || !(target instanceof HTMLLIElement) ||
      !source.isConnected || !target.isConnected || source.parentElement !== target.parentElement ||
      source.getAttribute("draggable") !== "true") throw new Error("the rail lost a draggable local chapter");
  // Happy DOM 21.0.4 exposes the React-rendered enumerated attribute, not
  // HTMLElement.draggable. Require the exact explicit true value here.
  const row = testing.within(source).getByTestId("chapter-row");
  if (!(row instanceof HTMLButtonElement) || row.parentElement !== source) throw new Error("the rail lost its native source row");
  const store = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: "uninitialized",
    dropEffect: "none",
    get types() { return [...store.keys()]; },
    setData: (format: string, value: string) => void store.set(format, value),
    getData: (format: string) => store.get(format) ?? ""
  };
  await testing.act(async () => {
    testing.fireEvent.pointerDown(row, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1 });
    const started = testing.fireEvent.dragStart(source, { dataTransfer });
    if (!started || !store.get("application/x-open-book-chapter-rail")) throw new Error("the local chapter drag was not admitted");
  });
  await testing.act(async () => {
    if (testing.fireEvent.dragOver(target, { dataTransfer })) throw new Error("the local chapter drag over was not admitted");
    if (testing.fireEvent.drop(target, { dataTransfer })) throw new Error("the local chapter drop was not admitted");
    testing.fireEvent.dragEnd(source, { dataTransfer });
  });
}

describe("moving the open chapter keeps the editor's base (QA D5)", () => {
  test("type, move the open chapter with its button, type again: both save, with no conflict copy", async () => {
    const workspace = await mountWorkspace();
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");
    const editor = textarea();

    type("Mara counted the gulls.\n");
    await moveFirstDown();
    await testing.waitFor(() => expect(railTitles()).toEqual(["Two", "One", "Three"]));
    expect(workspace.reorder).toHaveBeenCalledTimes(1);

    type("The road showed through the sand.\n");
    await expectSavedNormally(workspace, one, "The road showed through the sand.");
    const saved = await workspace.library.readChapter(workspace.bookId, one.id);
    expect(saved.content).toBe("The tide was out.\nMara counted the gulls.\nThe road showed through the sand.\n");
    // Two saves and the move's own rewrite.
    expect(saved.version).toBe(one.version + 3);
    expect(saved.order).toBe(2);
    // The editor was never swapped out: the caret and undo stay where the author left them.
    expect(textarea()).toBe(editor);
  }, 15_000);

  test("the same with ⌘⌥↓ pressed while writing, and the text keeps the focus", async () => {
    const workspace = await mountWorkspace();
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");
    const editor = textarea();
    editor.focus();

    type("Mara counted the gulls.\n");
    testing.fireEvent.keyDown(editor, { key: "ArrowDown", metaKey: true, altKey: true });
    await testing.waitFor(() => expect(railTitles()).toEqual(["Two", "One", "Three"]));
    expect(workspace.reorder).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(editor);

    type("The road showed through the sand.\n");
    await expectSavedNormally(workspace, one, "The road showed through the sand.");
    expect((await workspace.library.readChapter(workspace.bookId, one.id)).content).toContain("Mara counted the gulls.");
    expect(textarea()).toBe(editor);
  }, 15_000);

  test("the same when the open chapter is dragged to a new place", async () => {
    const workspace = await mountWorkspace();
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");

    type("Mara counted the gulls.\n");
    await drag(0, 2);
    await testing.waitFor(() => expect(railTitles()).toEqual(["Two", "Three", "One"]));
    expect(workspace.move).toHaveBeenCalledTimes(1);
    expect(workspace.move.mock.calls[0]?.slice(1)).toEqual([one.id, 2]);

    type("The road showed through the sand.\n");
    await expectSavedNormally(workspace, one, "The road showed through the sand.");
    expect((await workspace.library.readChapter(workspace.bookId, one.id)).order).toBe(3);
  }, 15_000);

  test("words typed in the open chapter while another chapter is dragged past it are kept", async () => {
    const reply = deferredStructuralReply();
    let moved = false;
    const workspace = await mountWorkspace({
      move: async ({ library, bookId }, chapterId, targetIndex) => {
        const result = await library.moveChapterTo(bookId, chapterId, targetIndex);
        if (result.status !== "saved") throw new Error("the synthetic drag did not save");
        moved = true;
        await reply.promise;
        return result;
      }
    });
    const [one, , three] = workspace.chapters;
    if (!one || !three) throw new Error("no chapters");
    const editor = textarea();
    let orderDeadline = 0;

    try {
      // Chapter Three goes to the top, which renumbers the open chapter One too.
      // Observe the actual checked mutation, not elapsed time before admission.
      type("Mara counted the gulls.\n");
      await drag(2, 0);
      // The prior fixture spent 100 + 900ms settling, then at most 3000ms
      // waiting for the visible order. Share that same 4000ms phase budget.
      orderDeadline = performance.now() + 4000;
      await testing.waitFor(() => expect(moved).toBe(true), { timeout: 3000 });
      expect(workspace.move).toHaveBeenCalledTimes(1);
      expect(workspace.move.mock.calls[0]).toEqual([workspace.bookId, three.id, 0]);
      const movedBook = await workspace.library.readBook(workspace.bookId);
      expect(movedBook.chapters.map(chapter => chapter.title)).toEqual(["Three", "One", "Two"]);
      const movedSource = await workspace.library.readChapter(workspace.bookId, one.id);
      expect(movedSource.order).toBe(2);
      expect(movedSource.content).toBe("The tide was out.\nMara counted the gulls.\n");
      await settle(100);
      expect(railTitles()).toEqual(["One", "Two", "Three"]);
      expect(textarea()).toBe(editor);
      expect(editorText()).toBe(movedSource.content);
      type("She stopped at the gate.\n");
      await settle(900);
      expect(railTitles()).toEqual(["One", "Two", "Three"]);
      expect(editorText()).toContain("She stopped at the gate.");
      expect(textarea()).toBe(editor);
      expect((await workspace.library.readChapter(workspace.bookId, one.id)).content).toBe(movedSource.content);
    } finally {
      await testing.act(async () => { reply.resolve(); await reply.promise; });
    }

    // The dragged chapter opens once it lands; One's last words are saved on the way out.
    const remainingOrderTime = Math.min(3000, Math.floor(orderDeadline - performance.now()));
    if (remainingOrderTime <= 0) throw new Error("The checked drag exhausted its existing order deadline");
    await testing.waitFor(() => expect(railTitles()).toEqual(["Three", "One", "Two"]), { timeout: remainingOrderTime });
    await testing.waitFor(() => expect(editorText()).toBe(three.content));
    await testing.waitFor(
      async () => {
        expect(await chapterFile(workspace, one)).toContain("She stopped at the gate.");
      },
      { timeout: 4000 }
    );
    await settle(100);
    expect(await conflictFiles(workspace)).toEqual([]);
    const saved = await workspace.library.readChapter(workspace.bookId, one.id);
    expect(saved.content).toBe("The tide was out.\nMara counted the gulls.\nShe stopped at the gate.\n");
    expect(saved.version).toBe(one.version + 3);
    expect(workspace.notices).toEqual([]);
  }, 15_000);

  test("words typed while a move is on its way are kept and save after it, with no conflict copy", async () => {
    // Hold the real checked move reply until the 0.7 s autosave falls inside the issued move.
    // Closing the actions dialog alone does not prove that the pre-move save/read admitted it.
    const reply = deferredStructuralReply();
    let moved = false;
    const workspace = await mountWorkspace({
      reorder: async ({ library, bookId }, chapterId, direction) => {
        const result = await library.reorderChapter(bookId, chapterId, direction);
        if (result.status !== "saved") throw new Error("the synthetic move did not save");
        moved = true;
        await reply.promise;
        return result;
      }
    });
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");
    const editor = textarea();

    type("Mara counted the gulls.\n");
    await moveFirstDown();
    await testing.waitFor(() => expect(moved).toBe(true), { timeout: 3000 });
    expect(workspace.reorder).toHaveBeenCalledTimes(1);
    expect(workspace.reorder.mock.calls[0]).toEqual([workspace.bookId, one.id, "down"]);
    const movedSource = await workspace.library.readChapter(workspace.bookId, one.id);
    expect(movedSource.order).toBe(2);
    expect(movedSource.content).toBe("The tide was out.\nMara counted the gulls.\n");
    await settle(100);
    type("She stopped at the gate.\n");
    await settle(900);
    expect(railTitles()).toEqual(["One", "Two", "Three"]);
    expect(editorText()).toContain("She stopped at the gate.");
    expect(textarea() === editor).toBe(true);
    expect((await workspace.library.readChapter(workspace.bookId, one.id)).content).toBe(movedSource.content);

    await testing.act(async () => { reply.resolve(); await reply.promise; });
    await testing.waitFor(() => expect(railTitles()).toEqual(["Two", "One", "Three"]), { timeout: 3000 });
    await expectSavedNormally(workspace, one, "She stopped at the gate.");
    const saved = await workspace.library.readChapter(workspace.bookId, one.id);
    expect(saved.content).toBe("The tide was out.\nMara counted the gulls.\nShe stopped at the gate.\n");
    expect(saved.version).toBe(one.version + 3);
    expect(saved.order).toBe(2);
    expect(editorText()).toBe(saved.content);
    expect(textarea() === editor).toBe(true);
    expect(workspace.reorder).toHaveBeenCalledTimes(1);
  }, 15_000);

  test("a move that meets an outside edit and is undone again leaves the editor saving normally", async () => {
    const workspace = await mountWorkspace({
      // What the library does when the second file of a swap changed on disk: it moved the first
      // file, then put it back, and reports the conflict.
      reorder: async ({ library, bookId }, chapterId) => {
        const current = await library.readChapter(bookId, chapterId);
        const there = await library.updateChapterMeta(bookId, chapterId, { order: 2 }, {
          baseVersion: current.version,
          baseHash: current.hash
        });
        if (there.status !== "saved") throw new Error("the first write should have landed");
        const back = await library.updateChapterMeta(bookId, chapterId, { order: 1 }, {
          baseVersion: there.chapter.version,
          baseHash: there.chapter.hash
        });
        if (back.status !== "saved") throw new Error("the rollback should have landed");
        const result: ReorderChapterResult = {
          status: "conflict",
          conflict: {
            bookId,
            chapterId,
            chapterTitle: "Two",
            savedAs: `books/${bookId}/conflicts/0002-two.conflict-external-edit.md`,
            reason: "external-edit",
            diskVersion: 2,
            localVersion: 2
          }
        };
        return result;
      }
    });
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");

    await moveFirstDown();
    await testing.waitFor(() => expect(workspace.notices).toHaveLength(1));
    expect(String(workspace.notices[0])).toContain("The chapter order changed outside the studio.");
    workspace.notices.splice(0);
    expect(railTitles()).toEqual(["One", "Two", "Three"]);

    type("The road showed through the sand.\n");
    await expectSavedNormally(workspace, one, "The road showed through the sand.");
    expect((await workspace.library.readChapter(workspace.bookId, one.id)).version).toBe(one.version + 3);
  }, 15_000);
});

function deferredStructuralReply() {
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => { finish = resolve; });
  const resolve = () => {
    heldStructuralReplies.delete(resolve);
    finish();
  };
  heldStructuralReplies.add(resolve);
  return { promise, resolve };
}

async function savedStructure(workspace: Workspace) {
  const book = await workspace.library.readBook(workspace.bookId);
  return book.chapters.map(({ id, order, version, hash, content }) => ({ id, order, version, hash, content }));
}

// Keep the identity assertion exact, but avoid recursively formatting an entire HappyDOM
// element while Radix's deferred close-focus callback is still waiting to run.
function waitForExactFocus(target: HTMLElement, label: string): Promise<void> {
  return testing.waitFor(() => {
    const active = document.activeElement;
    if (active === target) return;
    const observed = active?.getAttribute("aria-label") ?? active?.getAttribute("data-testid") ?? active?.tagName ?? "none";
    throw new Error(`Expected focus on ${label}; found ${observed.slice(0, 120)}.`);
  });
}

function expectNoStructuralWrites(workspace: Workspace): void {
  expect(workspace.create).not.toHaveBeenCalled();
  expect(workspace.reorder).not.toHaveBeenCalled();
  expect(workspace.move).not.toHaveBeenCalled();
  expect(workspace.remove).not.toHaveBeenCalled();
}

describe("structural chapter actions require a checked current saved source", () => {
  test("the single chapter actions window preserves edge guards, no mutation on cancel, and exact opener focus", async () => {
    const workspace = await mountWorkspace();
    const before = await savedStructure(workspace);
    const first = view().getByRole("button", { name: "Actions for One" });
    first.focus();
    testing.fireEvent.click(first);
    let dialog = await view().findByRole("dialog", { name: "Chapter actions" });
    expect(document.querySelectorAll('[role="dialog"][data-state="open"]')).toHaveLength(1);
    let menu = testing.within(dialog);
    expect(menu.getByTestId("move-chapter-up")).toHaveProperty("disabled", true);
    expect(menu.getByTestId("move-chapter-down")).toHaveProperty("disabled", false);
    expect(menu.getByTestId("delete-chapter")).toHaveProperty("disabled", false);
    for (const action of ["move-chapter-up", "move-chapter-down", "delete-chapter"]) {
      expect(menu.getByTestId(action).classList.contains("min-h-11")).toBe(true);
    }
    testing.fireEvent.click(menu.getByRole("button", { name: "Done" }));
    await waitForExactFocus(first, "Actions for One");
    expectNoStructuralWrites(workspace);

    const last = view().getByRole("button", { name: "Actions for Three" });
    last.focus();
    testing.fireEvent.click(last);
    dialog = await view().findByRole("dialog", { name: "Chapter actions" });
    menu = testing.within(dialog);
    expect(menu.getByTestId("move-chapter-down")).toHaveProperty("disabled", true);
    expect(menu.getByTestId("move-chapter-up")).toHaveProperty("disabled", false);
    testing.fireEvent.click(menu.getByTestId("delete-chapter"));
    const confirmation = await view().findByRole("dialog", { name: "Delete this chapter?" });
    expect(view().queryByRole("dialog", { name: "Chapter actions" })).toBeNull();
    expectNoStructuralWrites(workspace);
    testing.fireEvent.click(testing.within(confirmation).getByRole("button", { name: "Keep chapter" }));
    await waitForExactFocus(last, "Actions for Three");
    expectNoStructuralWrites(workspace);
    expect(await savedStructure(workspace)).toEqual(before);

    await requestChapterDelete("Three");
    const selectedBefore = view().getAllByTestId("chapter-row").find((row: HTMLElement) => row.getAttribute("aria-current") === "page");
    if (!selectedBefore) throw new Error("Missing selected chapter before deleting another");
    const scrollport = view().getByTestId("chapter-list-scroll");
    // Happy DOM has no layout. Model a long rail scrolled away from the surviving selection,
    // while retaining real focus, dialog, and checked-delete behavior.
    Object.defineProperties(scrollport, {
      clientHeight: { configurable: true, value: 200 },
      clientTop: { configurable: true, value: 0 },
      scrollTop: { configurable: true, writable: true, value: 1000 }
    });
    scrollport.getBoundingClientRect = () => new DOMRect(0, 100, 200, 200);
    selectedBefore.getBoundingClientRect = () => new DOMRect(0, 100 - scrollport.scrollTop, 140, 44);
    expect(selectedBefore.getBoundingClientRect().bottom < scrollport.getBoundingClientRect().top).toBe(true);
    testing.fireEvent.click(await view().findByRole("button", { name: "Delete chapter" }));
    await testing.waitFor(() => expect(workspace.remove).toHaveBeenCalledTimes(1));
    const selected = view().getAllByTestId("chapter-row").find((row: HTMLElement) => row.getAttribute("aria-current") === "page");
    if (!selected) throw new Error("Missing surviving selected chapter");
    expect(selected === selectedBefore).toBe(true);
    await waitForExactFocus(selected, "the surviving selected chapter");
    expect(scrollport.scrollTop).toBe(0);
    expect(selected.getBoundingClientRect().top).toBe(scrollport.getBoundingClientRect().top);
    expect(last.isConnected).toBe(false);
    expect((await savedStructure(workspace)).map((entry) => entry.id)).toEqual(before.slice(0, 2).map((entry) => entry.id));
  }, 15_000);

  test("a repeated chapter is identified by its current position in actions and delete confirmation", async () => {
    const workspace = await mountWorkspace({ book: [
      { title: "Shared", content: "First synthetic line.\n" },
      { title: "Shared", content: "Second synthetic line.\n" },
      { title: "Distinct", content: "Third synthetic line.\n" }
    ] });
    const before = await savedStructure(workspace);
    const second = workspace.chapters[1];
    if (!second) throw new Error("Missing second synthetic chapter");
    const duplicate = view().getByRole("button", { name: "Chapter 2: actions for Shared" });
    expect(duplicate.getAttribute("data-chapter-id")).toBe(second.id);
    duplicate.focus();
    testing.fireEvent.click(duplicate);
    let dialog = await view().findByRole("dialog", { name: "Chapter actions" });
    let menu = testing.within(dialog);
    expect(menu.getByText("Chapter 2 · Shared", { exact: true })).toBeTruthy();
    expect(menu.getByRole("button", { name: "Move Chapter 2, Shared up" }).getAttribute("data-testid")).toBe("move-chapter-up");
    expect(menu.getByRole("button", { name: "Move Chapter 2, Shared down" }).getAttribute("data-testid")).toBe("move-chapter-down");
    testing.fireEvent.click(menu.getByRole("button", { name: "Delete Chapter 2, Shared" }));
    const confirmation = await view().findByRole("dialog", { name: "Delete this chapter?" });
    const confirm = testing.within(confirmation);
    const context = confirm.getByText("Chapter 2 · Shared", { exact: true });
    expect(context.id).toBe("chapter-delete-duplicate-context");
    expect(confirm.getByRole("button", { name: "Delete chapter" }).getAttribute("aria-describedby")).toBe(context.id);
    expectNoStructuralWrites(workspace);
    testing.fireEvent.click(confirm.getByRole("button", { name: "Keep chapter" }));
    await waitForExactFocus(duplicate, "the second Shared chapter actions");
    expectNoStructuralWrites(workspace);
    expect(await savedStructure(workspace)).toEqual(before);

    const unique = view().getByRole("button", { name: "Actions for Distinct" });
    unique.focus();
    testing.fireEvent.click(unique);
    dialog = await view().findByRole("dialog", { name: "Chapter actions" });
    menu = testing.within(dialog);
    expect(menu.getByText("Distinct", { exact: true })).toBeTruthy();
    expect(menu.getByRole("button", { name: "Move Distinct up" }).getAttribute("data-testid")).toBe("move-chapter-up");
    expect(menu.getByRole("button", { name: "Delete Distinct" }).getAttribute("data-testid")).toBe("delete-chapter");
    testing.fireEvent.click(menu.getByRole("button", { name: "Done" }));
    await waitForExactFocus(unique, "Actions for Distinct");
    expectNoStructuralWrites(workspace);
    expect(await savedStructure(workspace)).toEqual(before);
  }, 15_000);

  test("deleting the only chapter through the separate confirmation returns focus to Add chapter", async () => {
    const workspace = await mountWorkspace({ book: [{ title: "Only chapter", content: "Synthetic words.\n" }] });
    await requestChapterDelete("Only chapter");
    expectNoStructuralWrites(workspace);
    testing.fireEvent.click(await view().findByRole("button", { name: "Delete chapter" }));
    await testing.waitFor(() => expect(workspace.remove).toHaveBeenCalledTimes(1));
    await testing.waitFor(() => expect(view().queryAllByTestId("chapter-row")).toHaveLength(0));
    const railAdd = testing.within(view().getByTestId("chapter-rail")).getByRole("button", { name: "Add chapter" });
    await waitForExactFocus(railAdd, "the rail Add chapter button");
    expect(await savedStructure(workspace)).toEqual([]);
  }, 15_000);

  for (const action of ["add", "button", "keyboard", "drag", "delete-current", "delete-other"] as const) {
    test(`${action} refuses a failed save without replacing the exact draft or touching chapter files`, async () => {
      const workspace = await mountWorkspace({ refuseSave: () => true });
      const editor = textarea();
      const before = await savedStructure(workspace);
      type("The unsaved words stay here.\n");
      const typed = editorText();
      editor.selectionStart = 3;
      editor.selectionEnd = 9;
      expect([editor.selectionStart, editor.selectionEnd]).toEqual([3, 9]);
      if (action === "add") testing.fireEvent.click(view().getByRole("button", { name: "Add chapter" }));
      if (action === "button") await moveFirstDown();
      if (action === "keyboard") testing.fireEvent.keyDown(editor, { key: "ArrowDown", metaKey: true, altKey: true });
      if (action === "drag") await drag(2, 0);
      if (action === "delete-current" || action === "delete-other") {
        await requestChapterDelete(action === "delete-current" ? "One" : "Two");
        expectNoStructuralWrites(workspace);
        testing.fireEvent.click(await view().findByRole("button", { name: "Delete chapter" }));
      }
      await testing.waitFor(() => expect(workspace.notices.some((notice) => String(notice).includes("The chapter change was not made"))).toBe(true));
      expectNoStructuralWrites(workspace);
      expect(textarea() === editor).toBe(true);
      expect(editorText()).toBe(typed);
      expect([editor.selectionStart, editor.selectionEnd]).toEqual([3, 9]);
      expect(saveStatus()).toBe("Not saved. Synthetic checked-save refusal. Your words are still here, and the studio keeps trying to save them.");
      expect(railTitles()).toEqual(["One", "Two", "Three"]);
      expect(await savedStructure(workspace)).toEqual(before);
      expect(await conflictFiles(workspace)).toEqual([]);
      if (action === "delete-current" || action === "delete-other") {
        expect(view().getByRole("dialog", { name: "Delete this chapter?" })).toBeTruthy();
        testing.fireEvent.click(view().getByRole("button", { name: "Keep chapter" }));
        await testing.waitFor(() => expect(view().queryByRole("dialog", { name: "Delete this chapter?" })).toBeNull());
        expectNoStructuralWrites(workspace);
      }
    }, 15_000);
  }

  test("a new draft during the authoritative read prevents Add admission", async () => {
    let refuse = false;
    const workspace = await mountWorkspace({ refuseSave: () => refuse });
    const editor = textarea();
    const before = await savedStructure(workspace);
    const reply = deferredStructuralReply();
    let reading = false;
    workspace.read.mockImplementation(async (bookId: string) => {
      const result = await workspace.library.readBook(bookId);
      reading = true;
      await reply.promise;
      return ok(result);
    });
    testing.fireEvent.click(view().getByRole("button", { name: "Add chapter" }));
    await testing.waitFor(() => expect(reading).toBe(true));
    refuse = true;
    type("Newer draft during the checked read.\n");
    const typed = editorText();
    await testing.act(async () => { reply.resolve(); await reply.promise; });
    await testing.waitFor(() => expect(workspace.notices.some((notice) => String(notice).includes("The chapter change was not made"))).toBe(true));
    expectNoStructuralWrites(workspace);
    expect(textarea() === editor).toBe(true);
    expect(editorText()).toBe(typed);
    expect(railTitles()).toEqual(["One", "Two", "Three"]);
    expect(await savedStructure(workspace)).toEqual(before);
    expect(saveStatus()).not.toStartWith("Saved");
  }, 15_000);

  test("a stale saved target refuses reorder without issuing a mutation", async () => {
    const workspace = await mountWorkspace();
    const editor = textarea();
    const source = workspace.chapters[0];
    const target = workspace.chapters[1];
    if (!source || !target) throw new Error("missing move source or target");
    const changed = await workspace.library.saveChapter(workspace.bookId, target.id, "External saved target.\n", {
      baseVersion: target.version, baseHash: target.hash
    });
    expect(changed.status).toBe("saved");
    const before = await savedStructure(workspace);
    await moveFirstDown();
    await testing.waitFor(() => expect(workspace.notices.some((notice) => String(notice).includes("The chapter change was not made"))).toBe(true));
    expectNoStructuralWrites(workspace);
    expect(textarea() === editor).toBe(true);
    expect(editorText()).toBe(source.content);
    expect(await savedStructure(workspace)).toEqual(before);
  }, 15_000);

  test("cancelling confirmation during the checked read retires Delete before issuance", async () => {
    const workspace = await mountWorkspace();
    const editor = textarea();
    const before = await savedStructure(workspace);
    const reply = deferredStructuralReply();
    let reading = false;
    workspace.read.mockImplementation(async (bookId: string) => {
      const result = await workspace.library.readBook(bookId);
      reading = true;
      await reply.promise;
      return ok(result);
    });
    await requestChapterDelete("One");
    testing.fireEvent.click(await view().findByRole("button", { name: "Delete chapter" }));
    await testing.waitFor(() => expect(reading).toBe(true));
    testing.fireEvent.click(view().getByRole("button", { name: "Keep chapter" }));
    await testing.waitFor(() => expect(view().queryByRole("dialog", { name: "Delete this chapter?" })).toBeNull());
    await testing.act(async () => { reply.resolve(); await reply.promise; });
    await testing.waitFor(() => expect(view().getAllByTestId("chapter-actions-launcher")[0]?.hasAttribute("disabled")).toBe(false));
    expectNoStructuralWrites(workspace);
    expect(textarea() === editor).toBe(true);
    expect(await savedStructure(workspace)).toEqual(before);
  }, 15_000);

  test("an issued Add preserves a newer refused draft in its original editor", async () => {
    let refuse = false;
    const workspace = await mountWorkspace({ refuseSave: () => refuse });
    const editor = textarea();
    const before = await savedStructure(workspace);
    const reply = deferredStructuralReply();
    let published: Chapter | undefined;
    workspace.create.mockImplementation(async (bookId: string) => {
      const chapter = await workspace.library.createChapter(bookId, {});
      published = chapter;
      await reply.promise;
      return ok(chapter);
    });
    testing.fireEvent.click(view().getByRole("button", { name: "Add chapter" }));
    await testing.waitFor(() => expect(!!published).toBe(true));
    refuse = true;
    type("Newer words while Add was issued.\n");
    const typed = editorText();
    await testing.act(async () => { reply.resolve(); await reply.promise; });
    await testing.waitFor(() => expect(workspace.notices.some((notice) => String(notice).includes("the current draft is still open"))).toBe(true));
    expect(workspace.create).toHaveBeenCalledTimes(1);
    expect(textarea() === editor).toBe(true);
    expect(editorText()).toBe(typed);
    expect(saveStatus()).toBe("Not saved. Synthetic checked-save refusal. Your words are still here, and the studio keeps trying to save them.");
    const after = await savedStructure(workspace);
    expect(after.filter((item) => item.id !== published?.id)).toEqual(before);
    expect(after.some((item) => item.id === published?.id)).toBe(true);
  }, 15_000);

  for (const lostAcknowledgement of [false, true]) {
    test(`an issued selected Delete (${lostAcknowledgement ? "lost acknowledgement" : "acknowledged"}) never presents newer words as a saved chapter`, async () => {
      const workspace = await mountWorkspace();
      const editor = textarea();
      const first = workspace.chapters[0];
      if (!first) throw new Error("missing first chapter");
      const reply = deferredStructuralReply();
      let deleted = false;
      workspace.remove.mockImplementation(async (bookId: string, chapterId: string) => {
        const result = await workspace.library.deleteChapter(bookId, chapterId);
        deleted = true;
        await reply.promise;
        if (lostAcknowledgement) throw new Error("Synthetic lost deletion acknowledgement");
        return ok(result);
      });
      await requestChapterDelete("One");
      testing.fireEvent.click(await view().findByRole("button", { name: "Delete chapter" }));
      await testing.waitFor(() => expect(deleted).toBe(true));
      testing.fireEvent.click(view().getByRole("button", { name: "Keep chapter" }));
      await testing.waitFor(() => expect(view().queryByRole("dialog", { name: "Delete this chapter?" })).toBeNull());
      type("Newer words after Delete was issued.\n");
      const typed = editorText();
      await testing.act(async () => { reply.resolve(); await reply.promise; });
      await testing.waitFor(() => expect(view().getByTestId("deleted-chapter-draft").textContent).toContain("No saved copy is confirmed."));
      expect(view().getByTestId("deleted-chapter-draft").textContent).toContain(lostAcknowledgement ?
        "The delete outcome is unconfirmed." : "This chapter was deleted");
      expect(workspace.remove).toHaveBeenCalledTimes(1);
      expect(textarea() === editor).toBe(true);
      expect(editorText()).toBe(typed);
      expect(saveStatus()).toBe(lostAcknowledgement ?
        "Not saved. The delete outcome is unconfirmed; no saved copy of this draft is confirmed. Your words are still here, and the studio keeps trying to save them." :
        "Not saved. The chapter was deleted; no saved copy of this draft is confirmed. Your words are still here, and the studio keeps trying to save them.");
      const copy = mock(async (_text: string) => {});
      const priorClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
      try {
        expect(copy).not.toHaveBeenCalled();
        testing.fireEvent.click(view().getByRole("button", { name: "Copy draft" }));
        await testing.waitFor(() => expect(copy).toHaveBeenCalledWith(typed));
      } finally {
        if (priorClipboard) Object.defineProperty(navigator, "clipboard", priorClipboard);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
      expect((await savedStructure(workspace)).some((item) => item.id === first.id)).toBe(false);
      await testing.waitFor(() => expect(workspace.drafts.holds(workspace.bookId, first.id)).toBe(true));
    }, 15_000);
  }

  test("a lost Delete acknowledgement for another chapter leaves the current saved editor intact", async () => {
    const workspace = await mountWorkspace();
    const editor = textarea();
    const target = workspace.chapters[1];
    if (!target) throw new Error("missing delete target");
    const body = editorText();
    workspace.remove.mockImplementation(async (bookId: string, chapterId: string) => {
      await workspace.library.deleteChapter(bookId, chapterId);
      throw new Error("Synthetic lost deletion acknowledgement");
    });
    await requestChapterDelete("Two");
    testing.fireEvent.click(await view().findByRole("button", { name: "Delete chapter" }));
    await testing.waitFor(() => expect(workspace.notices.some((notice) => String(notice).includes("The delete outcome is unconfirmed"))).toBe(true));
    expect(workspace.remove).toHaveBeenCalledTimes(1);
    expect(textarea() === editor).toBe(true);
    expect(editorText()).toBe(body);
    expect(saveStatus()).toStartWith("Saved");
    expect(view().queryByTestId("deleted-chapter-draft")).toBeNull();
    expect((await savedStructure(workspace)).some((item) => item.id === target.id)).toBe(false);
  }, 15_000);

  for (const moveOutcome of ["conflict", "saved"] as const) {
    test(`a ${moveOutcome} move reply with an externally removed source does not fall back to another chapter`, async () => {
      const reply = deferredStructuralReply();
      let removed = false;
      const workspace = await mountWorkspace({
        reorder: async ({ library, bookId }, chapterId, direction) => {
          const current = await library.readChapter(bookId, chapterId);
          if (moveOutcome === "saved") {
            // First perform the actual checked move. A subsequent outside removal races the
            // returned chapter projection, which can legitimately omit the selected chapter.
            const moved = await library.reorderChapter(bookId, chapterId, direction);
            if (moved.status !== "saved") throw new Error("the synthetic move did not save");
            await library.deleteChapter(bookId, chapterId);
            removed = true;
            await reply.promise;
            return { ...moved, chapters: (await library.readBook(bookId)).chapters };
          }
          await library.deleteChapter(bookId, chapterId);
          removed = true;
          await reply.promise;
          return { status: "conflict", conflict: {
            bookId, chapterId, chapterTitle: current.title, savedAs: "",
            reason: "external-edit", diskVersion: current.version, localVersion: current.version
          } };
        }
      });
      const first = workspace.chapters[0];
      const second = workspace.chapters[1];
      if (!first || !second) throw new Error("missing open or next chapter");
      const editor = textarea();
      await moveFirstDown();
      await testing.waitFor(() => expect(removed).toBe(true));
      type("Newer words during the move.\n");
      const typed = editorText();
      const queued: ChapterRequest = { bookId: workspace.bookId, chapterId: second.id, nonce: 13, revert: true };
      const clears = workspace.clearDraft.mock.calls.length;
      workspace.requestChapter(queued);
      expect(workspace.handledRequests).toEqual([]);
      await testing.act(async () => { reply.resolve(); await reply.promise; });
      await testing.waitFor(() => expect(view().getByTestId("deleted-chapter-draft").textContent).toContain("The open chapter could not be confirmed"));
      expect(workspace.notices.some((notice) => String(notice).includes(moveOutcome === "saved" ?
        "The chapter move was acknowledged." : "The chapter order changed outside the studio."))).toBe(true);
      expect(workspace.reorder).toHaveBeenCalledTimes(1);
      expect(textarea() === editor).toBe(true);
      expect(editorText()).toBe(typed);
      expect(saveStatus()).toBe("Not saved. The open chapter could not be confirmed; no saved copy of this draft is confirmed. Your words are still here, and the studio keeps trying to save them.");
      await testing.waitFor(() => expect(workspace.handledRequests).toEqual([queued]));
      expect(workspace.handledRequests[0]).toBe(queued);
      expect(workspace.clearDraft.mock.calls.length).toBe(clears);
      const saved = await savedStructure(workspace);
      expect(saved.some((item) => item.id === first.id)).toBe(false);
      if (moveOutcome === "saved") expect(saved.find((item) => item.id === second.id)?.order).toBe(1);
      // A second ordinary rail choice cannot replace the retained manuscript.
      const target = view().getAllByTestId("chapter-row")[1];
      if (!target) throw new Error("missing second chapter");
      await testing.waitFor(() => expect(target.hasAttribute("disabled")).toBe(false));
      testing.fireEvent.click(target);
      await testing.waitFor(() => expect(workspace.notices.some((notice) => String(notice).includes("copy the retained draft before switching"))).toBe(true));
      expect(textarea() === editor).toBe(true);
      expect(editorText()).toBe(typed);
      expect(workspace.reorder).toHaveBeenCalledTimes(1);
      expect(await conflictFiles(workspace)).toEqual([]);
    }, 15_000);
  }

  test("an external selection waits for a structural owner and only the latest exact request commits", async () => {
    const reply = deferredStructuralReply();
    let moved = false;
    const workspace = await mountWorkspace({
      reorder: async ({ library, bookId }, chapterId, direction) => {
        const result = await library.reorderChapter(bookId, chapterId, direction);
        moved = true;
        await reply.promise;
        return result;
      }
    });
    const [first, second, third] = workspace.chapters;
    if (!first || !second || !third) throw new Error("missing synthetic chapters");
    const editor = textarea();
    await moveFirstDown();
    await testing.waitFor(() => expect(moved).toBe(true));
    const obsolete: ChapterRequest = { bookId: workspace.bookId, chapterId: second.id, nonce: 10, revert: false };
    const latest: ChapterRequest = { bookId: workspace.bookId, chapterId: third.id, nonce: 11, revert: false };
    workspace.requestChapter(obsolete);
    workspace.requestChapter(latest);
    expect(workspace.handledRequests).toEqual([]);
    expect(textarea() === editor).toBe(true);
    expect(editorText()).toBe(first.content);
    await testing.act(async () => { reply.resolve(); await reply.promise; });
    await testing.waitFor(() => expect(editorText()).toBe(third.content));
    await testing.waitFor(() => expect(workspace.handledRequests).toEqual([latest]));
    expect(workspace.handledRequests[0]).toBe(latest);
    expect(workspace.reorder).toHaveBeenCalledTimes(1);
    expect(await conflictFiles(workspace)).toEqual([]);
  }, 15_000);

  test("an explicit revert owns its draft clear and guarded load before another structural mutation", async () => {
    const workspace = await mountWorkspace();
    const first = workspace.chapters[0];
    if (!first) throw new Error("missing synthetic source");
    const editor = textarea();
    const reply = deferredStructuralReply();
    let entered = false;
    workspace.clearDraft.mockImplementation(async (bookId: string, chapterId: string) => {
      if (!entered) {
        entered = true;
        await reply.promise;
      }
      workspace.drafts.clear(bookId, chapterId);
      return ok(null);
    });
    const request: ChapterRequest = { bookId: workspace.bookId, chapterId: first.id, nonce: 12, revert: true };
    workspace.requestChapter(request);
    await testing.waitFor(() => expect(entered).toBe(true));
    testing.fireEvent.click(view().getByRole("button", { name: "Add chapter" }));
    expect(workspace.create).not.toHaveBeenCalled();
    expect(textarea() === editor).toBe(true);
    expect(workspace.handledRequests).toEqual([]);
    expect(workspace.notices.some((notice) => String(notice).includes("Wait for the current chapter restore"))).toBe(true);
    await testing.act(async () => { reply.resolve(); await reply.promise; });
    await testing.waitFor(() => expect(workspace.handledRequests).toEqual([request]));
    await testing.waitFor(() => expect(editorText()).toBe(first.content));
    expect(workspace.create).not.toHaveBeenCalled();
    expect((await savedStructure(workspace)).map((chapter) => chapter.id)).toEqual(workspace.chapters.map((chapter) => chapter.id));
  }, 15_000);

  test("an empty checked book can create its first chapter", async () => {
    const workspace = await mountWorkspace({ book: [] });
    const content = document.querySelector("main > section.thin-scroll");
    if (!(content instanceof HTMLElement)) throw new Error("missing workspace content");
    const add = await testing.within(content).findByRole("button", { name: "Add chapter" });
    testing.fireEvent.click(add);
    await testing.waitFor(() => expect(view().getByTestId("manuscript-text")).toBeTruthy());
    expect(workspace.create).toHaveBeenCalledTimes(1);
    expect((await savedStructure(workspace))).toHaveLength(1);
  }, 15_000);
});

/** Ask the agent for a change from the chat, let the turn write, then end it. */
async function runTurn(workspace: Workspace, write: () => Promise<unknown>): Promise<void> {
  testing.fireEvent.click(view().getByTestId("toggle-chat"));
  const input = await testing.waitFor(() => view().getByTestId("chat-input"));
  testing.fireEvent.change(input, { target: { value: "Move this chapter after the next one." } });
  testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
  // The actual start receipt binds the turn id before the waiting view clears.
  // Observe both the running control and the settled waiting state, not elapsed time.
  await testing.waitFor(() => {
    expect(workspace.start).toHaveBeenCalledTimes(1);
    const chat = testing.within(view().getByTestId("chat-panel"));
    expect(chat.queryByTestId("chat-stop") !== null).toBe(true);
    expect(chat.queryByText("Reading and thinking…") === null).toBe(true);
  });
  await write();
  await testing.act(async () => {
    workspace.emitAgent({
      type: "done",
      turnId: TURN,
      text: "I moved the chapter.",
      model: { provider: "openrouter", modelId: "test-model", connectionLabel: "Test connection", name: "Test Model" },
      inputTokens: 100,
      outputTokens: 12,
      costUsd: 0.0012,
      costBasis: "reported",
      contextLength: 1000,
      context: {
        estimated: true as const,
        sections: [{ id: "chapters", label: "Chapters", characters: 400, estimatedTokens: 100 }],
        conversationTokens: 0,
        totalTokens: 100
      },
      changed: 1,
      undoAvailable: true
    } as AgentEvent);
  });
}

describe("an agent's structural change to the open chapter (QA D5)", () => {
  test("words typed during a turn that moves the open chapter save normally when it ends, in the same editor", async () => {
    const workspace = await mountWorkspace();
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");
    const editor = textarea();

    // This fixture's original ordering is dirty text, an actual metadata-only
    // move, then the agent terminal/rebase/flush. Keep only the editor's actual
    // 700ms callback pending if the checked disk move takes longer under coverage.
    // The terminal may cancel it with the ordinary flush, or release its
    // actual callback after the handoff. Other timers keep real time.
    type TimerHandle = number | ReturnType<typeof globalThis.setTimeout>;
    type HeldSave = { handle: TimerHandle; callback: () => void; due: boolean; fired: boolean; cancelled: boolean };
    const held: HeldSave[] = [];
    let captureTyping = false;
    let terminalHandoff = false;
    const fireHeld = (entry: HeldSave) => {
      if (!terminalHandoff || entry.cancelled || entry.fired) return;
      entry.fired = true;
      entry.callback();
    };
    const scheduleDescriptor = Object.getOwnPropertyDescriptor(globalThis, "setTimeout");
    const cancelDescriptor = Object.getOwnPropertyDescriptor(globalThis, "clearTimeout");
    const schedule = globalThis.setTimeout.bind(globalThis), cancel = globalThis.clearTimeout.bind(globalThis);
    try {
      Object.defineProperty(globalThis, "setTimeout", { configurable: true, writable: true, value:
        (handler: Parameters<typeof globalThis.setTimeout>[0], delay?: number, ...args: unknown[]) => {
          if (!captureTyping || delay !== 700) return schedule(handler, delay, ...args);
          if (typeof handler !== "function" || held.length !== 0) throw new Error("Expected one actual editor autosave timer");
          const handle = schedule(() => {
            if (entry.cancelled) return;
            // The original native timer remains real; its own callback can
            // be held at the due boundary until the accepted terminal.
            entry.due = true;
            fireHeld(entry);
          }, delay);
          const entry: HeldSave = { handle, callback: () => handler(...args), due: false, fired: false, cancelled: false };
          held.push(entry);
          return handle;
        }
      });
      Object.defineProperty(globalThis, "clearTimeout", { configurable: true, writable: true, value:
        (handle: TimerHandle) => {
          const entry = held.find(item => item.handle === handle);
          if (entry) entry.cancelled = true;
          cancel(handle);
        }
      });
      await runTurn(workspace, async () => {
        await testing.act(async () => {
          captureTyping = true;
          try { type("Mara counted the gulls.\n"); }
          finally { captureTyping = false; }
        });
        expect(held).toHaveLength(1);
        expect(held[0]?.cancelled).toBe(false);
        expect(workspace.saveReceipts).toHaveLength(0);
        expect(textarea()).toBe(editor);
        expect(editorText()).toBe(one.content + "Mara counted the gulls.\n");
        expect(saveStatus()).toBe("Unsaved changes");
        const result = await workspace.library.moveChapterTo(workspace.bookId, one.id, 1);
        if (result.status !== "saved") throw new Error("Expected the actual checked agent chapter move");
        expect(result.chapters.map(chapter => chapter.title)).toEqual(["Two", "One", "Three"]);
        const moved = await workspace.library.readChapter(workspace.bookId, one.id);
        expect(moved.order).toBe(2);
        expect(moved.version).toBe(one.version + 1);
        expect(moved.content).toBe(one.content);
        expect(workspace.saveReceipts).toHaveLength(0);
        expect(held[0]?.cancelled).toBe(false);
        expect(railTitles()).toEqual(["One", "Two", "Three"]);
        expect(textarea()).toBe(editor);
        expect(editorText()).toBe(one.content + "Mara counted the gulls.\n");
        expect(saveStatus()).toBe("Unsaved changes");
      });

      const chat = testing.within(view().getByTestId("chat-panel"));
      expect(chat.queryByTestId("chat-stop") === null).toBe(true);
      expect(chat.queryByText("I moved the chapter.") !== null).toBe(true);
      // The actual terminal handler entered the Workspace rebase/flush path.
      // If the timer already became due, release exactly its original callback;
      // if the flush cancelled it, the old callback remains retired.
      terminalHandoff = true;
      const pending = held[0];
      if (!pending) throw new Error("Expected the held editor autosave");
      if (pending.due) await testing.act(async () => { fireHeld(pending); });
      await expectSavedNormally(workspace, one, "Mara counted the gulls.");
      expect(pending.cancelled || pending.fired).toBe(true);
      expect(railTitles()).toEqual(["Two", "One", "Three"]);
      expect(textarea()).toBe(editor);
      expect((await workspace.library.readChapter(workspace.bookId, one.id)).version).toBe(one.version + 2);
    } finally {
      captureTyping = false;
      try {
        for (const entry of held) {
          if (!entry.cancelled && !entry.fired) {
            entry.cancelled = true;
            cancel(entry.handle);
          }
        }
      } finally {
        if (scheduleDescriptor) Object.defineProperty(globalThis, "setTimeout", scheduleDescriptor);
        else Reflect.deleteProperty(globalThis, "setTimeout");
        if (cancelDescriptor) Object.defineProperty(globalThis, "clearTimeout", cancelDescriptor);
        else Reflect.deleteProperty(globalThis, "clearTimeout");
      }
    }
  }, 15_000);

  test("after a turn moves the open chapter, the author's next words save normally", async () => {
    const workspace = await mountWorkspace();
    const [one] = workspace.chapters;
    if (!one) throw new Error("no first chapter");

    await runTurn(workspace, () => workspace.library.moveChapterTo(workspace.bookId, one.id, 2));
    await testing.waitFor(() => expect(railTitles()).toEqual(["Two", "Three", "One"]), { timeout: 3000 });

    type("The road showed through the sand.\n");
    await expectSavedNormally(workspace, one, "The road showed through the sand.");
    expect((await workspace.library.readChapter(workspace.bookId, one.id)).version).toBe(one.version + 2);
  }, 15_000);

  test("after a turn merges the next chapter into the open one, the editor shows it and the next words save normally", async () => {
    const workspace = await mountWorkspace();
    const [one, two] = workspace.chapters;
    if (!one || !two) throw new Error("no chapters");

    await runTurn(workspace, async () => {
      // What merge_chapters does: the second chapter goes to the trash and its text joins the first.
      await workspace.library.deleteChapter(workspace.bookId, two.id);
      await workspace.library.saveChapter(workspace.bookId, one.id, "The tide was out.\n\nMara walked on.\n", {
        baseVersion: one.version,
        baseHash: one.hash
      });
    });
    await testing.waitFor(() => expect(editorText()).toBe("The tide was out.\n\nMara walked on.\n"), { timeout: 3000 });
    expect(railTitles()).toEqual(["One", "Three"]);

    type("The road showed through the sand.\n");
    await expectSavedNormally(workspace, one, "The road showed through the sand.");
    expect((await workspace.library.readChapter(workspace.bookId, one.id)).content).toContain("Mara walked on.");
  }, 15_000);
});
