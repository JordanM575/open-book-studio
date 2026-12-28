/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test, type Mock } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { bookSchema, chapterMetaSchema } from "@ai-book-studio/core/schema";
import type { Chapter, SaveChapterResult } from "@ai-book-studio/core/schema";
import type { Result, SaveChapterInput } from "@ai-book-studio/core/ipc";
import type { HistoryComparison, HistoryListing, HistoryReadInput, HistoryRestoreInput, HistoryUndoInput, StoredHistoryRecord } from "@ai-book-studio/core/library/history";
import type { HistoryMutationResult, HistoryRecovery } from "@ai-book-studio/core/library/history-restore";
import type { BoundChapterHistoryApi } from "../../../packages/app/src/lib/chapter-history-host";
import { clearEditorHistory, historyFor } from "../../../packages/app/src/lib/editor-history";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;

beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
});
afterAll(async () => {
  await unmountDom();
});
afterEach(() => testing.cleanup());

/**
 * The desktop writing screen's own entry to saved chapter history. The history client is synthetic:
 * it records what the screen asked for, and it never stands in for a browser runtime.
 */

const NOW = "2026-11-16T00:00:00.000Z";
const BOOK = "book_hist0001";
const LIBRARY = "/tmp/studio-library";

function chapter(id: string, title: string, order: number): Chapter {
  return {
    ...chapterMetaSchema.parse({ id, title, order, createdAt: NOW, updatedAt: NOW }),
    content: `${title} line.\n`,
    path: `${String(order).padStart(4, "0")}-${title.toLowerCase()}.md`,
    wordCount: 2,
    hash: id === "ch_hist0001" ? "a".repeat(64) : "b".repeat(64)
  };
}

const FIRST = chapter("ch_hist0001", "First", 1);
const SECOND = chapter("ch_hist0002", "Second", 2);

function saved(content: string, version: number): Result<SaveChapterResult> {
  return { ok: true, data: { status: "saved", chapter: { ...FIRST, content, version, hash: "c".repeat(64), updatedAt: NOW } } };
}

const RECORD: StoredHistoryRecord = {
  fileName: "kept.md",
  hash: "d".repeat(64),
  content: "Saved history text.\n",
  meta: {
    schemaVersion: 1,
    id: "hist_kept0001",
    kind: "snapshot",
    bookId: BOOK,
    chapterId: FIRST.id,
    label: "Kept",
    sourceVersion: 1,
    sourceHash: "a".repeat(64),
    bodyHash: "e".repeat(64),
    capturedAt: NOW
  }
};

function historyClient(overrides: {
  current?: { version: number; hash: string; content: string };
  restore?: (input: HistoryRestoreInput) => Promise<Result<HistoryMutationResult>>;
  undo?: (input: HistoryUndoInput) => Promise<Result<HistoryMutationResult>>;
  reconcile?: (input: HistoryReadInput) => Promise<Result<HistoryRecovery>>;
} = {}) {
  const listing: HistoryListing = { records: [{ fileName: RECORD.fileName, hash: RECORD.hash, meta: RECORD.meta, size: 24 }], issues: [] };
  const comparison: HistoryComparison = {
    basis: "saved",
    snapshot: RECORD,
    current: { bookId: BOOK, chapterId: FIRST.id, version: 1, hash: "a".repeat(64), content: FIRST.content, ...overrides.current },
    equal: false
  };
  return {
    list: mock(async () => ({ ok: true as const, data: listing })),
    read: mock(async () => ({ ok: true as const, data: RECORD })),
    compare: mock(async () => ({ ok: true as const, data: comparison })),
    capture: mock(async () => ({ ok: true as const, data: RECORD })),
    ...(overrides.restore ? { restore: mock(overrides.restore) } : {}),
    ...(overrides.undo ? { undo: mock(overrides.undo) } : {}),
    ...(overrides.reconcile ? { reconcile: mock(overrides.reconcile) } : {})
  };
}

const RESTORED_SAFETY: StoredHistoryRecord = {
  fileName: "safety.md",
  hash: "5".repeat(64),
  content: "Current saved body.\n",
  meta: {
    schemaVersion: 1,
    id: "hist_safety001",
    kind: "safety",
    bookId: BOOK,
    chapterId: FIRST.id,
    label: "Before restoration",
    sourceVersion: 2,
    sourceHash: "d".repeat(64),
    bodyHash: "6".repeat(64),
    capturedAt: NOW
  }
};

const RESTORED_INTENT: StoredHistoryRecord = {
  fileName: "intent.md",
  hash: "7".repeat(64),
  content: "",
  meta: {
    schemaVersion: 1,
    id: "hist_intent001",
    kind: "intent",
    bookId: BOOK,
    chapterId: FIRST.id,
    label: "Restore snapshot",
    sourceVersion: 2,
    sourceHash: "d".repeat(64),
    bodyHash: "0".repeat(64),
    capturedAt: NOW,
    selected: { fileName: RECORD.fileName, id: RECORD.meta.id, hash: RECORD.hash },
    safety: { fileName: RESTORED_SAFETY.fileName, id: RESTORED_SAFETY.meta.id, hash: RESTORED_SAFETY.hash },
    intendedBodyHash: "e".repeat(64),
    state: "applied",
    result: { version: 3, hash: "e".repeat(64) }
  }
};

function restoredChapter(version: number, hash: string, content: string): Chapter {
  return { ...FIRST, content, version, hash, updatedAt: NOW };
}

function savedRestoration(chapter: Chapter): HistoryMutationResult {
  return { status: "saved", chapter, intent: RESTORED_INTENT, safety: RESTORED_SAFETY, finalized: true };
}

function studio(history: ReturnType<typeof historyClient> | undefined, save: Mock<(input: SaveChapterInput) => Promise<Result<SaveChapterResult>>> = mock(async () => saved(FIRST.content, 1))) {
  const book = bookSchema.parse({ id: BOOK, title: "The Salt Road", outline: "Two sisters.", createdAt: NOW, updatedAt: NOW });
  const remove = mock(async () => ({ ok: true as const, data: null }));
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: { open: mock(async () => ({ ok: true, data: { book, chapters: [FIRST, SECOND], chapterReadIssues: [] } })), edit: mock(async () => ({ ok: true, data: null })) },
    chapters: {
      create: mock(async () => ({ ok: true, data: FIRST })),
      reorder: mock(async () => ({ ok: true, data: { status: "saved", chapters: [FIRST, SECOND] } })),
      move: mock(async () => ({ ok: true, data: { status: "saved", chapters: [FIRST, SECOND] } })),
      delete: remove,
      save
    },
    conflicts: { list: mock(async () => ({ ok: true, data: [] })), reveal: mock(async () => ({ ok: true, data: null })) },
    drafts: { set: mock(async () => ({ ok: true, data: null })), clear: mock(async () => ({ ok: true, data: null })), onFlushRequest: mock(() => () => {}) },
    recovery: { list: mock(async () => ({ ok: true, data: [] })) },
    images: { list: mock(async () => ({ ok: true, data: { manifest: { images: [] } } })) },
    library: { onChange: mock(() => () => {}) },
    agent: { onEvent: mock(() => () => {}), ambient: mock(async () => ({ ok: true, data: null })) },
    voice: {
      connections: mock(async () => ({ ok: true, data: [] })),
      speakers: mock(async () => ({ ok: true, data: { available: false, connectionLabel: null, endpoint: null, model: null, voices: [] } }))
    },
    ...(history ? { history } : {})
  };
  return { save, history, remove };
}

function renderWorkspace(onNotice: (error: unknown) => void = () => {}) {
  testing.render(React.createElement(WorkspaceView, {
    bookId: BOOK,
    theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
    libraryRoot: LIBRARY,
    libraryStorage: undefined,
    onBack: () => {},
    onNotice,
    onSchemaRefusal: () => {}
  }));
  return testing.within(document.body);
}

async function openBook(view: ReturnType<typeof renderWorkspace>) {
  await testing.waitFor(() => expect(view.getAllByTestId("chapter-row")).toHaveLength(2));
  await testing.waitFor(() => expect(view.getByTestId("manuscript-text")).toBeTruthy());
}

function workspace(): HTMLElement & { historyApi?: BoundChapterHistoryApi } {
  return document.querySelector("[data-testid='workspace-view']") as HTMLElement & { historyApi?: BoundChapterHistoryApi };
}

function viewId(): string {
  return workspace().getAttribute("data-history-view") ?? "";
}

function revisionOf(): number {
  return Number(workspace().getAttribute("data-history-revision"));
}

function openHistory(view: ReturnType<typeof renderWorkspace>): BoundChapterHistoryApi {
  testing.fireEvent.click(view.getByTestId("mobile-more"));
  testing.fireEvent.click(view.getByTestId("more-chapter-history"));
  view.getByRole("dialog", { name: "Chapter history" });
  const api = workspace().historyApi;
  if (!api) throw new Error("The open chapter history has no adapter.");
  return api;
}

const CLEAN_HISTORY = "No unsaved editor draft is reported. Comparisons use only the confirmed saved text.";

function conflictReply(): Result<SaveChapterResult> {
  return {
    ok: true,
    data: {
      status: "conflict",
      conflict: {
        bookId: BOOK,
        chapterId: FIRST.id,
        chapterTitle: "First",
        savedAs: "conflicts/first.md",
        reason: "newer-version",
        diskVersion: 3,
        localVersion: 2
      }
    }
  };
}

/** The other chapter's rail control, then the confirm button. The open chapter stays selected. */
async function deleteOtherChapter(view: ReturnType<typeof renderWorkspace>): Promise<void> {
  const control = document.querySelector("[data-testid='chapter-actions-launcher'][data-chapter-id='ch_hist0002']");
  if (!(control instanceof HTMLElement)) throw new Error("The other chapter has no actions launcher.");
  control.focus();
  testing.fireEvent.click(control);
  const actions = await view.findByRole("dialog", { name: "Chapter actions" });
  testing.fireEvent.click(testing.within(actions).getByTestId("delete-chapter"));
  const confirmation = await view.findByRole("dialog", { name: "Delete this chapter?" });
  testing.fireEvent.click(testing.within(confirmation).getByRole("button", { name: "Delete chapter" }));
}

function pageText(): string {
  return document.body?.textContent ?? "";
}

/**
 * Poll a boolean. Do not pass a live node to `expect`: printing one stalls the runner
 * before the delete's flush can finish, and a testing-library dump of the page does the same.
 */
async function until(ready: () => boolean, label: string): Promise<void> {
  const started = Date.now();
  while (!ready()) {
    if (Date.now() - started > 1200) throw new Error(`${label} after ${Date.now() - started}ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function otherChapterPresent(): boolean {
  return document.querySelector("[data-chapter-id='ch_hist0002']") !== null;
}

function dialogTitles(): string[] {
  return Array.from(document.querySelectorAll("[data-slot='dialog-title']"), (node) => node.textContent ?? "");
}

describe("desktop chapter history entry", () => {
  test("the desktop toolbar opens history for the selected chapter", async () => {
    const history = historyClient();
    studio(history);
    const view = renderWorkspace();
    await openBook(view);

    testing.fireEvent.click(view.getByRole("button", { name: "Chapter history" }));
    const dialog = view.getByRole("dialog", { name: "Chapter history" });
    expect(testing.within(dialog).getByText(FIRST.title)).toBeTruthy();
    await testing.waitFor(() => expect(history.list).toHaveBeenCalledWith({ bookId: BOOK, chapterId: FIRST.id }));
    expect(history.list).toHaveBeenCalledTimes(1);
  });

  test("opens saved chapter history from More and lists the selected chapter", async () => {
    const history = historyClient();
    studio(history);
    const view = renderWorkspace();
    await openBook(view);

    expect(view.queryByTestId("more-chapter-history")).toBeNull();
    const api = openHistory(view);
    expect(view.queryByRole("dialog", { name: "More" })).toBeNull();
    await testing.waitFor(() => expect(view.getAllByRole("button", { name: "Open record" }).length).toBeGreaterThan(0));
    expect(history.list).toHaveBeenCalledTimes(1);
    expect(history.list).toHaveBeenCalledWith({ bookId: BOOK, chapterId: FIRST.id });
    expect(api.viewId).toBe(viewId());
    expect(view.getByText(/Current saved source · version 1/)).toBeTruthy();
    expect(view.getByText("No unsaved editor draft is reported. Comparisons use only the confirmed saved text.")).toBeTruthy();
  });

  test("a new visit gets a new id, and a late call from the old visit is refused", async () => {
    const history = historyClient();
    studio(history);
    const view = renderWorkspace();
    await openBook(view);
    const first = openHistory(view);
    const firstId = viewId();
    expect(first.viewId).toBe(firstId);
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));

    testing.fireEvent.click(view.getAllByTestId("chapter-row")[1]!);
    await testing.waitFor(() => expect(viewId()).not.toBe(firstId));
    const secondId = viewId();
    const second = openHistory(view);
    expect(second).not.toBe(first);
    expect(second.viewId).toBe(secondId);

    const target = { libraryId: LIBRARY, bookId: BOOK, chapterId: FIRST.id, viewId: firstId };
    const callsBefore = history.list.mock.calls.length;
    await expect(first.list(target)).rejects.toThrow(/another visit/);
    expect(history.list.mock.calls).toHaveLength(callsBefore);
    await second.list({ ...target, chapterId: SECOND.id, viewId: secondId });
    expect(history.list).toHaveBeenLastCalledWith({ bookId: BOOK, chapterId: SECOND.id });
  });

  test("dirty, saving, conflict, and failed map onto the dialog, and only a confirmed save is clean", async () => {
    let reply: Result<SaveChapterResult> | Promise<Result<SaveChapterResult>> = saved("Dirty line.\n", 2);
    const save = mock(async () => reply);
    studio(historyClient(), save);
    const view = renderWorkspace();
    await openBook(view);

    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: "Dirty line.\n" } });
    openHistory(view);
    expect(view.getByText("Your unsaved editor draft is excluded from history and comparisons.")).toBeTruthy();
    const dirtyRevision = revisionOf();
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));

    let releaseSave!: (value: Result<SaveChapterResult>) => void;
    reply = new Promise<Result<SaveChapterResult>>((resolve) => { releaseSave = resolve; });
    testing.fireEvent.blur(view.getByTestId("manuscript-text"));
    await testing.waitFor(() => expect(save).toHaveBeenCalled());
    openHistory(view);
    expect(view.getByText("A save is pending. Its editor text is excluded from comparisons until confirmed saved.")).toBeTruthy();
    const pendingRevision = revisionOf();
    expect(pendingRevision).toBeGreaterThan(dirtyRevision);
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));
    releaseSave(saved("Dirty line.\n", 2));
    reply = saved("Dirty line.\n", 2);
    await testing.waitFor(() => expect(view.getByTestId("save-status").getAttribute("aria-label") ?? "").toMatch(/^Saved /));
    openHistory(view);
    expect(view.getByText("No unsaved editor draft is reported. Comparisons use only the confirmed saved text.")).toBeTruthy();
    expect(view.getByText(/Current saved source · version 2/)).toBeTruthy();
    expect(revisionOf()).toBeGreaterThan(pendingRevision);
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));

    reply = { ok: true, data: { status: "conflict", conflict: { bookId: BOOK, chapterId: FIRST.id, chapterTitle: "First", savedAs: "conflicts/first.md", reason: "newer-version", diskVersion: 3, localVersion: 2 } } };
    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: "Conflicting line.\n" } });
    testing.fireEvent.blur(view.getByTestId("manuscript-text"));
    await testing.waitFor(() => expect(save.mock.calls.length).toBeGreaterThan(1));
    openHistory(view);
    expect(view.getByText("A conflict is unresolved. Editor drafts and conflict copies are excluded from comparisons.")).toBeTruthy();
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));

    reply = { ok: false, error: { code: "io", message: "The disk is full." } };
    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: "Failed line.\n" } });
    testing.fireEvent.blur(view.getByTestId("manuscript-text"));
    const failed = openHistory(view);
    await testing.waitFor(() => expect(view.getByText("The last save failed. Unsaved editor text is excluded from comparisons.")).toBeTruthy());
    expect(failed.viewId).toBe(viewId());
  });

  test("the same visit may list again, and a return to the chapter does not reuse the id", async () => {
    const history = historyClient();
    studio(history);
    const view = renderWorkspace();
    await openBook(view);
    const first = openHistory(view);
    await first.list({ libraryId: LIBRARY, bookId: BOOK, chapterId: FIRST.id, viewId: first.viewId });
    const listed = history.list.mock.calls.length;
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));
    const again = openHistory(view);
    expect(again).toBe(first);
    expect(again.viewId).toBe(first.viewId);
    await again.list({ libraryId: LIBRARY, bookId: BOOK, chapterId: FIRST.id, viewId: again.viewId });
    expect(history.list.mock.calls.length).toBeGreaterThan(listed);
    expect(history.list).toHaveBeenLastCalledWith({ bookId: BOOK, chapterId: FIRST.id });
    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));

    testing.fireEvent.click(view.getAllByTestId("chapter-row")[1]!);
    await testing.waitFor(() => expect(viewId()).not.toBe(first.viewId));
    testing.fireEvent.click(view.getAllByTestId("chapter-row")[0]!);
    await testing.waitFor(() => expect(view.getByTestId("manuscript-text")).toBeTruthy());
    const returned = openHistory(view);
    expect(returned.viewId).not.toBe(first.viewId);
    await expect(first.list({ libraryId: LIBRARY, bookId: BOOK, chapterId: FIRST.id, viewId: first.viewId })).rejects.toThrow(/another visit/);
  });

  test("without a history API neither opener is offered and nothing is adapted", async () => {
    studio(undefined);
    const view = renderWorkspace();
    await openBook(view);
    expect(view.queryByRole("button", { name: "Chapter history" })).toBeNull();
    testing.fireEvent.click(view.getByTestId("mobile-more"));
    expect(view.queryByTestId("more-chapter-history")).toBeNull();
    expect(view.queryByRole("dialog", { name: "Chapter history" })).toBeNull();
    expect(view.getByTestId("more-story-bible")).toBeTruthy();
  });

  test("a parent re-render keeps the open history adapter and the opened record", async () => {
    const history = historyClient();
    studio(history);
    const props = {
      bookId: BOOK,
      theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
      libraryRoot: LIBRARY,
      libraryStorage: undefined,
      onBack: () => {},
      onNotice: () => {},
      onSchemaRefusal: () => {}
    };
    const rendered = testing.render(React.createElement(WorkspaceView, props));
    const view = testing.within(document.body);
    await openBook(view);
    const api = openHistory(view);
    await testing.waitFor(() => expect(view.getAllByRole("button", { name: "Open record" }).length).toBeGreaterThan(0));
    testing.fireEvent.click(view.getByRole("button", { name: "Open record" }));
    await testing.waitFor(() => expect(view.getByText("Saved history text.")).toBeTruthy());
    const listed = history.list.mock.calls.length;
    const visit = viewId();
    const revision = revisionOf();

    rendered.rerender(React.createElement(WorkspaceView, props));
    expect(history.list.mock.calls).toHaveLength(listed);
    expect(view.getByText("Saved history text.")).toBeTruthy();
    expect(workspace().historyApi).toBe(api);
    expect(viewId()).toBe(visit);
    expect(revisionOf()).toBe(revision);

    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: "Dirty line.\n" } });
    expect(history.list.mock.calls).toHaveLength(listed);
    expect(view.getByText("Saved history text.")).toBeTruthy();
    expect(view.getByText("Your unsaved editor draft is excluded from history and comparisons.")).toBeTruthy();
    expect(workspace().historyApi).toBe(api);
    expect(viewId()).toBe(visit);
    expect(revisionOf()).toBe(revision + 1);
  });

  test("deleting another chapter does not invent a clean saved history state", async () => {
    const diskFull: Result<SaveChapterResult> = { ok: false, error: { code: "io", message: "The disk is full." } };
    const conflicted = "A conflict is unresolved. Editor drafts and conflict copies are excluded from comparisons.";
    const failed = "The last save failed. Unsaved editor text is excluded from comparisons.";

    // The structural gate now refuses Delete until the current editor is checked saved.
    // Every former failure/history scenario must retain the chapter, draft and original view.
    const notices = mock((_error: unknown) => {});
    const refused = async (view: ReturnType<typeof renderWorkspace>, remove: ReturnType<typeof studio>["remove"],
      editor: HTMLElement, words: string, status: string) => {
      const priorNotices = notices.mock.calls.length;
      const visit = viewId();
      const api = workspace().historyApi;
      if (!api) throw new Error("The original open history has no adapter.");
      // The original synthetic background rail click is no longer an ordinary route while
      // Chapter history is modal. Prove it cannot stack another action window, then close it.
      const history = view.getByRole("dialog", { name: "Chapter history" });
      const control = document.querySelector("[data-testid='chapter-actions-launcher'][data-chapter-id='ch_hist0002']");
      if (!(control instanceof HTMLElement)) throw new Error("The other chapter has no actions launcher.");
      testing.fireEvent.click(control);
      expect(view.queryByRole("dialog", { name: "Chapter actions" })).toBeNull();
      expect(view.getByRole("dialog", { name: "Chapter history" })).toBe(history);
      expect(remove).not.toHaveBeenCalled();
      testing.fireEvent.click(testing.within(history).getByRole("button", { name: "Close" }));
      await until(() => !view.queryByRole("dialog", { name: "Chapter history" }), "history did not close");
      await deleteOtherChapter(view);
      await until(() => notices.mock.calls.slice(priorNotices).some(([notice]) =>
        String(notice).includes("The chapter change was not made.")),
      "the unsafe delete was not explicitly refused");
      expect(remove).not.toHaveBeenCalled();
      expect(otherChapterPresent()).toBe(true);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect((editor as HTMLTextAreaElement).value).toBe(words);
      expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
      expect(view.getByRole("dialog", { name: "Delete this chapter?" })).toBeTruthy();
      testing.fireEvent.click(view.getByRole("button", { name: "Keep chapter" }));
      await until(() => !view.queryByRole("dialog", { name: "Delete this chapter?" }), "delete confirmation did not close");
      expect(remove).not.toHaveBeenCalled();
      expect(otherChapterPresent()).toBe(true);
      // Reopen the original history visit after the ordinary refusal. Closing presentation
      // must not replace the selected editor, reset its provenance, or invent a clean state.
      expect(openHistory(view)).toBe(api);
      await until(() => pageText().includes(status), "the original unsafe history state was not retained");
      expect(viewId()).toBe(visit);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect((editor as HTMLTextAreaElement).value).toBe(words);
      expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
      expect(dialogTitles()).toContain("Chapter history");
    };

    const saveDirty = mock(async (): Promise<Result<SaveChapterResult>> => diskFull);
    const dirty = studio(historyClient(), saveDirty);
    const dirtyView = renderWorkspace(notices);
    await openBook(dirtyView);
    testing.fireEvent.change(dirtyView.getByTestId("manuscript-text"), { target: { value: "Dirty line.\n" } });
    openHistory(dirtyView);
    expect(pageText().includes("Your unsaved editor draft is excluded from history and comparisons.")).toBe(true);
    const dirtyVisit = viewId();
    const dirtyRevision = revisionOf();
    const dirtyStarted = Date.now();
    await refused(dirtyView, dirty.remove, dirtyView.getByTestId("manuscript-text"), "Dirty line.\n", failed);
    expect(Date.now() - dirtyStarted).toBeLessThan(1200);
    expect(saveDirty.mock.calls).toHaveLength(1);
    expect(dirty.remove.mock.calls).toHaveLength(0);
    expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
    expect(viewId()).toBe(dirtyVisit);
    expect(revisionOf()).toBeGreaterThan(dirtyRevision);
    expect(dialogTitles()).toContain("Chapter history");
    testing.cleanup();

    let releaseSave!: (value: Result<SaveChapterResult>) => void;
    let reply: Result<SaveChapterResult> | Promise<Result<SaveChapterResult>> = saved("Dirty line.\n", 2);
    const savePending = mock(async () => reply);
    const pending = studio(historyClient(), savePending);
    const pendingView = renderWorkspace(notices);
    await openBook(pendingView);
    testing.fireEvent.change(pendingView.getByTestId("manuscript-text"), { target: { value: "Dirty line.\n" } });
    reply = new Promise<Result<SaveChapterResult>>((resolve) => { releaseSave = resolve; });
    testing.fireEvent.blur(pendingView.getByTestId("manuscript-text"));
    await testing.waitFor(() => expect(savePending).toHaveBeenCalled());
    openHistory(pendingView);
    expect(pageText().includes("A save is pending. Its editor text is excluded from comparisons until confirmed saved.")).toBe(true);
    const pendingVisit = viewId();
    const pendingRevision = revisionOf();
    releaseSave(conflictReply());
    await until(() => pageText().includes(conflicted), "the pending save did not become a conflict");
    expect(revisionOf()).toBeGreaterThan(pendingRevision);
    const conflictedRevision = revisionOf();
    await refused(pendingView, pending.remove, pendingView.getByTestId("manuscript-text"), "Dirty line.\n", conflicted);
    expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
    expect(pageText().includes(conflicted)).toBe(true);
    expect(viewId()).toBe(pendingVisit);
    expect(revisionOf()).toBe(conflictedRevision);
    expect(dialogTitles()).toContain("Chapter history");
    testing.cleanup();

    const saveConflict = mock(async (): Promise<Result<SaveChapterResult>> => conflictReply());
    const conflict = studio(historyClient(), saveConflict);
    const conflictView = renderWorkspace(notices);
    await openBook(conflictView);
    testing.fireEvent.change(conflictView.getByTestId("manuscript-text"), { target: { value: "Conflicting line.\n" } });
    testing.fireEvent.blur(conflictView.getByTestId("manuscript-text"));
    await testing.waitFor(() => expect(saveConflict).toHaveBeenCalled());
    openHistory(conflictView);
    await until(() => pageText().includes(conflicted), "the conflict was not shown");
    const conflictVisit = viewId();
    const conflictRevision = revisionOf();
    const conflictSaves = saveConflict.mock.calls.length;
    await refused(conflictView, conflict.remove, conflictView.getByTestId("manuscript-text"), "Conflicting line.\n", conflicted);
    expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
    expect(pageText().includes(conflicted)).toBe(true);
    expect(viewId()).toBe(conflictVisit);
    expect(revisionOf()).toBe(conflictRevision);
    expect(saveConflict.mock.calls).toHaveLength(conflictSaves);
    testing.fireEvent.change(conflictView.getByTestId("manuscript-text"), { target: { value: "Edited after the other chapter delete was refused.\n" } });
    expect(viewId()).toBe(conflictVisit);
    expect(revisionOf()).toBeGreaterThan(conflictRevision);
    expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
    expect(pageText().includes("Your unsaved editor draft is excluded from history and comparisons.")).toBe(true);
    testing.cleanup();

    const saveError = mock(async (): Promise<Result<SaveChapterResult>> => diskFull);
    const error = studio(historyClient(), saveError);
    const errorView = renderWorkspace(notices);
    await openBook(errorView);
    testing.fireEvent.change(errorView.getByTestId("manuscript-text"), { target: { value: "Failed line.\n" } });
    testing.fireEvent.blur(errorView.getByTestId("manuscript-text"));
    openHistory(errorView);
    await until(() => pageText().includes(failed), "the failed save was not shown");
    const errorVisit = viewId();
    const errorRevision = revisionOf();
    const errorSaves = saveError.mock.calls.length;
    await refused(errorView, error.remove, errorView.getByTestId("manuscript-text"), "Failed line.\n", failed);
    expect(pageText().includes(CLEAN_HISTORY)).toBe(false);
    expect(viewId()).toBe(errorVisit);
    expect(revisionOf()).toBeGreaterThan(errorRevision);
    expect(saveError.mock.calls.length).toBeGreaterThan(errorSaves);
    expect(dialogTitles()).toContain("Chapter history");
  });

  test("a saved restore on a clean editor remounts on the restored text with an empty undo stack", async () => {
    clearEditorHistory(FIRST.id);
    clearEditorHistory(SECOND.id);
    const restored = restoredChapter(3, "e".repeat(64), RECORD.content);
    const history = historyClient({
      current: { version: 2, hash: "d".repeat(64), content: "Intermediate line.\n" },
      restore: async () => ({ ok: true, data: savedRestoration(restored) }),
      undo: async () => ({ ok: true, data: savedRestoration(restored) }),
      reconcile: async () => ({ ok: true, data: { status: "restore-matches", undoAvailable: true, intent: RESTORED_INTENT, current: restored } })
    });
    const save = mock(async (input: SaveChapterInput): Promise<Result<SaveChapterResult>> => ({
      ok: true,
      data: { status: "saved", chapter: { ...FIRST, content: input.content, version: 2, hash: "d".repeat(64), updatedAt: NOW } }
    }));
    studio(history, save);
    const view = renderWorkspace();
    await openBook(view);

    // Build pre-restore editor undo depth, then save so the editor is clean for the restore.
    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: "Intermediate line.\n" } });
    testing.fireEvent.blur(view.getByTestId("manuscript-text"));
    await testing.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await testing.waitFor(() => expect(view.getByTestId("save-status").getAttribute("aria-label") ?? "").toMatch(/^Saved /));
    expect(historyFor(FIRST.id).undo).toEqual(["First line.\n"]);

    const api = openHistory(view);
    const visit = viewId();
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Compare saved text" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Compare saved text" }));
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Restore this snapshot" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Restore this snapshot" }));
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Restore snapshot" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Restore snapshot" }));
    await testing.waitFor(() => expect(view.getByText(/Restored “Kept”/)).toBeTruthy());

    // The handoff never flushes: not one save beyond the intermediate one.
    expect(save.mock.calls).toHaveLength(1);
    // The editor remounted on the restored chapter with its restored hash.
    await testing.waitFor(() => expect((view.getByTestId("manuscript-text") as HTMLTextAreaElement).value).toBe(RECORD.content));
    await testing.waitFor(() => expect(view.getByTestId("save-status").getAttribute("aria-label") ?? "").toMatch(/^Saved /));
    // The dialog stayed open on the same visit with Undo still offered, and the saved picture
    // is the post-restore chapter. A stable visit proves reloadKey never moved: the restore
    // path does not exercise reloadAfterAgent.
    expect(view.getByRole("dialog", { name: "Chapter history" })).toBeTruthy();
    expect(viewId()).toBe(visit);
    expect(workspace().historyApi).toBe(api);
    expect(view.getByRole("button", { name: "Undo restore" })).toBeTruthy();
    expect(view.getByText(/Current saved source · version 3 · raw file hash e{64}/)).toBeTruthy();
    expect(historyFor(FIRST.id).undo).toEqual([]);

    // Typing then undoing reaches a floor at the restored text, never the pre-restore text.
    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: `${RECORD.content}After restore.\n` } });
    const surface = document.querySelector(".cm-content");
    if (!surface) throw new Error("Missing editor surface");
    testing.fireEvent.keyDown(surface, { key: "z", ctrlKey: true });
    await testing.waitFor(() => expect((view.getByTestId("manuscript-text") as HTMLTextAreaElement).value).toBe(RECORD.content));
    testing.fireEvent.keyDown(surface, { key: "z", ctrlKey: true });
    await Bun.sleep(20);
    const floored = (view.getByTestId("manuscript-text") as HTMLTextAreaElement).value;
    expect(floored).toBe(RECORD.content);
    expect(floored).not.toContain("Intermediate");
  });

  test("a racing draft keeps its buffer while detail still updates to the restored chapter", async () => {
    clearEditorHistory(FIRST.id);
    clearEditorHistory(SECOND.id);
    const restored = restoredChapter(2, "e".repeat(64), RECORD.content);
    let releaseRestore!: (value: Result<HistoryMutationResult>) => void;
    const history = historyClient({
      restore: () => new Promise<Result<HistoryMutationResult>>((resolve) => { releaseRestore = resolve; }),
      undo: async () => ({ ok: true, data: savedRestoration(restored) }),
      reconcile: async () => ({ ok: true, data: { status: "restore-matches", undoAvailable: true, intent: RESTORED_INTENT, current: restored } })
    });
    const save = mock(async (): Promise<Result<SaveChapterResult>> => saved(FIRST.content, 1));
    studio(history, save);
    const view = renderWorkspace();
    await openBook(view);
    const api = openHistory(view);
    const visit = viewId();
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Compare saved text" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Compare saved text" }));
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Restore this snapshot" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Restore this snapshot" }));
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Restore snapshot" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Restore snapshot" }));
    await testing.waitFor(() => expect(history.restore).toHaveBeenCalledTimes(1));
    // The author keeps typing while the restore is in flight.
    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: "Racing words.\n" } });
    releaseRestore({ ok: true, data: savedRestoration(restored) });
    await testing.waitFor(() => expect(view.getByText(/Your unsaved text is still in the editor\./)).toBeTruthy());

    // No flush, no remount: the buffer is byte-identical and the pre-restore undo entry survived.
    expect((view.getByTestId("manuscript-text") as HTMLTextAreaElement).value).toBe("Racing words.\n");
    expect(save.mock.calls).toHaveLength(0);
    expect(historyFor(FIRST.id).undo).toEqual(["First line.\n"]);
    // Detail still updated to the restored chapter in the racing branch.
    expect(view.getByText(/Current saved source · version 2 · raw file hash e{64}/)).toBeTruthy();
    expect(view.getByRole("dialog", { name: "Chapter history" })).toBeTruthy();
    expect(viewId()).toBe(visit);
    expect(workspace().historyApi).toBe(api);
    expect(view.getByRole("button", { name: "Undo restore" })).toBeTruthy();
    // The next save is checked against the pre-restore base, the ordinary conflict path.
    testing.fireEvent.blur(view.getByTestId("manuscript-text"));
    await testing.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({
      bookId: BOOK,
      chapterId: FIRST.id,
      content: "Racing words.\n",
      baseVersion: 1,
      baseHash: "a".repeat(64)
    });
  });
});
