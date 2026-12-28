/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { NoticePresentationProvider } from "@ai-book-studio/ui/notice";
import { ambientStatus } from "@ai-book-studio/core/agent/ambient";
import type { DraftInput, LibraryChangeEvent, SaveChapterInput } from "@ai-book-studio/core/ipc";
import type { Chapter, SaveChapterResult } from "@ai-book-studio/core/schema";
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
afterAll(async () => { await unmountDom(); });

function ok<T>(data: T): { ok: true; data: T } { return { ok: true, data }; }

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => { resolve = yes; });
  return { promise, resolve };
}

interface ReadHold {
  entered: ReturnType<typeof deferred>;
  release: ReturnType<typeof deferred>;
}

const fixtures: Array<{ root: string; tasks: Set<Promise<unknown>>; releases: Array<() => void> }> = [];
afterEach(async () => {
  testing.cleanup();
  // An unmounted editor may finish its ordinary save; never remove a fixture while a bridge
  // operation still owns it. A failed test also releases any intentionally held read.
  for (const fixture of fixtures.splice(0)) {
    for (const release of fixture.releases) release();
    while (fixture.tasks.size) await Promise.allSettled([...fixture.tasks]);
    await rm(fixture.root, { recursive: true, force: true });
  }
});

const A = "The tide was out.\n";
const B = "Mara walked on.\n";
const OWN = "The tide was out.\nMy kept words.\n";
const OTHER = "Another writer kept these words.\n";

interface NavigationHostProps {
  bookId: string;
  root: string;
  initialRequest: ChapterRequest | null;
  onHandledRequest: (handled: ChapterRequest) => void;
  onPublishRequest: (publish: (request: ChapterRequest) => void) => void;
}

function NavigationHost({ bookId, root, initialRequest, onHandledRequest, onPublishRequest }: NavigationHostProps) {
  const [message, setMessage] = React.useState<string | null>(null);
  const [request, setRequest] = React.useState<ChapterRequest | null>(initialRequest);
  React.useLayoutEffect(() => {
    onPublishRequest((next) => setRequest(next));
  }, [onPublishRequest]);
  const onHandled = React.useCallback((handled: ChapterRequest) => {
    onHandledRequest(handled);
    setRequest((current) => current === handled ? null : current);
  }, [onHandledRequest]);
  const onSchemaRefusal = React.useCallback(() => {}, []);
  const onNotice = React.useCallback((error: unknown) => {
    setMessage(error instanceof Error ? error.message : String(error));
  }, []);
  return (
    <NoticePresentationProvider message={message} onDismiss={() => setMessage(null)}>
      <WorkspaceView bookId={bookId} theme={{ choice: "light", set: () => {}, cycle: () => {} }}
        libraryRoot={root} libraryStorage={undefined} onBack={() => {}}
        chapterRequest={request} onChapterRequestHandled={onHandled}
        onNotice={onNotice} onSchemaRefusal={onSchemaRefusal} />
    </NoticePresentationProvider>
  );
}

async function mountWorkspace(options: { initialRequest?: boolean; secondContent?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "studio-ordinary-navigation-"));
  const tasks = new Set<Promise<unknown>>();
  const releases: Array<() => void> = [];
  fixtures.push({ root, tasks, releases });
  const track = <T,>(task: Promise<T>): Promise<T> => {
    tasks.add(task);
    void task.then(() => tasks.delete(task), () => tasks.delete(task));
    return task;
  };
  const library = await Library.open(root);
  const created = await library.createBook({ title: "Synthetic navigation" });
  const first = await library.createChapter(created.id, { title: "One", content: A });
  const second = await library.createChapter(created.id, { title: "Two", content: options.secondContent ?? B });
  const drafts = new DraftBuffer();
  const saveOutcomes: SaveChapterResult[] = [];
  const providerStarts = mock(async () => { throw new Error("No provider execution in this fixture"); });
  let nextRead: ReadHold | null = null;
  const holdNextRead = (): ReadHold => {
    if (nextRead) throw new Error("Read already held");
    const hold = { entered: deferred(), release: deferred() };
    releases.push(hold.release.resolve);
    nextRead = hold;
    return hold;
  };
  let nextSearchFailure: ReadHold | null = null;
  const holdNextSearchFailure = (): ReadHold => {
    if (nextSearchFailure) throw new Error("Search failure already held");
    const hold = { entered: deferred(), release: deferred() };
    releases.push(hold.release.resolve);
    nextSearchFailure = hold;
    return hold;
  };
  const drain = async (): Promise<void> => {
    while (tasks.size) await Promise.allSettled([...tasks]);
  };
  const initialRequest: ChapterRequest | null = options.initialRequest
    ? { bookId: created.id, chapterId: second.id, nonce: 1, revert: false } : null;
  const initialHold = initialRequest ? holdNextRead() : null;
  const handledRequests: ChapterRequest[] = [];
  let publishRequest!: (request: ChapterRequest) => void;

  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: {
      open: (bookId: string) => track((async () => {
        const hold = nextRead;
        nextRead = null;
        const book = await library.readBook(bookId);
        if (hold) {
          hold.entered.resolve();
          await hold.release.promise;
        }
        return ok(book);
      })()),
      search: (bookId: string, query: string) => track((async () => {
        const hold = nextSearchFailure;
        nextSearchFailure = null;
        if (hold) {
          hold.entered.resolve();
          await hold.release.promise;
          throw new Error("Synthetic search retry refused");
        }
        return ok(await library.search(bookId, query));
      })())
    },
    chapters: {
      save: (input: SaveChapterInput) => track((async () => {
        const saved = await library.saveChapter(input.bookId, input.chapterId, input.content, {
          baseVersion: input.baseVersion, baseHash: input.baseHash
        });
        saveOutcomes.push(saved);
        return ok(saved);
      })())
    },
    conflicts: {
      list: (bookId: string) => track(library.listConflicts(bookId).then(ok)),
      reveal: mock(async () => ok(null))
    },
    drafts: {
      set: async (input: DraftInput) => { drafts.set(input); return ok(null); },
      clear: async (bookId: string, chapterId: string) => { drafts.clear(bookId, chapterId); return ok(null); },
      onFlushRequest: () => () => {}
    },
    recovery: { list: async () => ok([]) },
    images: { list: async () => ok({ manifest: { images: [] } }) },
    library: { onChange: (_callback: (change: LibraryChangeEvent) => void) => () => {} },
    agent: {
      onEvent: () => () => {},
      ambient: (bookId: string, chapterId: string | null) => track(library.readBook(bookId).then((detail) =>
        ok(ambientStatus({ book: detail.book, chapters: detail.chapters, activeChapterId: chapterId })))),
      start: providerStarts
    },
    voice: {
      connections: async () => ok([]),
      speakers: async () => ok({ available: false, connectionLabel: null, endpoint: null, model: null, voices: [] })
    }
  };

  testing.render(React.createElement(NavigationHost, {
    bookId: created.id, root, initialRequest,
    onHandledRequest: (handled) => { handledRequests.push(handled); },
    onPublishRequest: (publish) => { publishRequest = publish; }
  }));
  if (initialHold) {
    try {
      await testing.act(async () => { await initialHold.entered.promise; });
      expect(view().queryByTestId("manuscript-text")).toBeNull();
      expect(handledRequests).toEqual([]);
    } finally {
      await testing.act(async () => { initialHold.release.resolve(); await drain(); });
    }
  }
  await testing.waitFor(() => expect(editorText()).toBe(initialRequest ? (options.secondContent ?? B) : A));
  return { root, library, bookId: created.id, first, second, saveOutcomes, providerStarts, holdNextRead, holdNextSearchFailure, drain,
    initialRequest, handledRequests, publishRequest: (request: ChapterRequest) => publishRequest(request) };
}

function view() { return testing.within(document.body); }
function editor() { return view().getByTestId("manuscript-text") as HTMLTextAreaElement; }
function editorText() { return editor().value; }
function saveStatus() { return view().getByTestId("save-status").getAttribute("aria-label"); }
function typeOwn() { testing.fireEvent.change(editor(), { target: { value: OWN } }); }

type Route = "wide-rail" | "compact-rail" | "search" | "ambient";

async function targetControl(route: Route, target: Chapter): Promise<HTMLElement> {
  if (route === "compact-rail") {
    testing.fireEvent.click(view().getByTestId("mobile-chapters"));
    const drawer = view().getByRole("dialog", { name: "Chapters" });
    const row = testing.within(drawer).getAllByTestId("chapter-row")
      .find((item) => item.getAttribute("data-chapter-id") === target.id);
    if (!row) throw new Error("Target drawer row missing");
    return row;
  }
  if (route === "search") {
    testing.fireEvent.click(view().getByTestId("mobile-search"));
    const dialog = view().getByRole("dialog", { name: "Search this book" });
    const form = testing.within(dialog);
    testing.fireEvent.change(form.getByTestId("search-input"), { target: { value: "Mara" } });
    testing.fireEvent.click(form.getByTestId("search-submit"));
    return testing.waitFor(() => form.getByTestId("search-result"));
  }
  if (route === "ambient") {
    testing.fireEvent.click(view().getByTestId("ambient-toggle"));
    return testing.waitFor(() => {
      const button = view().getByTestId("ambient-action-next_chapter") as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      return button;
    });
  }
  const row = view().getAllByTestId("chapter-row").find((item) => item.getAttribute("data-chapter-id") === target.id);
  if (!row) throw new Error("Target wide row missing");
  return row;
}

function click(control: HTMLElement) {
  control.focus();
  testing.fireEvent.click(control);
}

function expectCurrent(id: string) {
  expect(view().getAllByTestId("chapter-row").filter((item) => item.getAttribute("aria-current") === "page")
    .every((item) => item.getAttribute("data-chapter-id") === id)).toBe(true);
  expect(view().getAllByTestId("chapter-row").some((item) => item.getAttribute("aria-current") === "page" &&
    item.getAttribute("data-chapter-id") === id)).toBe(true);
}

describe("ordinary chapter selection uses checked mounted editor and authoritative saved bytes", () => {
  test("a fresh workspace waits for actual book read and opens the requested second chapter", async () => {
    const fixture = await mountWorkspace({ initialRequest: true });
    expect(editorText()).toBe(B);
    expectCurrent(fixture.second.id);
    if (!fixture.initialRequest) throw new Error("Initial request fixture missing");
    expect(fixture.handledRequests).toEqual([fixture.initialRequest]);
    expect(fixture.saveOutcomes).toEqual([]);
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);
  });

  test("an older held request cannot handle or select over a newer request with the same nonce", async () => {
    const fixture = await mountWorkspace();
    const node = editor();
    const firstRequest: ChapterRequest = { bookId: fixture.bookId, chapterId: fixture.second.id, nonce: 1, revert: false };
    const newerRequest: ChapterRequest = { bookId: fixture.bookId, chapterId: fixture.first.id, nonce: 1, revert: false };
    const hold = fixture.holdNextRead();
    await testing.act(async () => { fixture.publishRequest(firstRequest); });
    try {
      await testing.act(async () => { await hold.entered.promise; });
      await testing.act(async () => { fixture.publishRequest(newerRequest); });
      await testing.waitFor(() => expect(fixture.handledRequests).toEqual([newerRequest]));
    } finally {
      await testing.act(async () => { hold.release.resolve(); await fixture.drain(); });
    }
    expect(fixture.handledRequests).toEqual([newerRequest]);
    expect(editor() === node).toBe(true);
    expect(editorText()).toBe(A);
    expectCurrent(fixture.first.id);
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);
  });

  for (const route of ["wide-rail", "compact-rail", "search", "ambient"] as const) {
    test(`${route}: a real stale save refuses selection without losing the mounted draft or original target focus`, async () => {
      const fixture = await mountWorkspace();
      const node = editor();
      const other = await fixture.library.saveChapter(fixture.bookId, fixture.first.id, OTHER, {
        baseVersion: fixture.first.version, baseHash: fixture.first.hash
      });
      expect(other.status).toBe("saved");
      if (other.status !== "saved") throw new Error("Outside writer failed");
      typeOwn();
      const target = await targetControl(route, fixture.second);
      click(target);
      await testing.waitFor(() => {
        const notice = route === "ambient" ? view().getByTestId("app-notice") : view().getByTestId("chapter-navigation-notice");
        expect(notice.textContent).toContain("The current chapter was not confirmed saved.");
        expect(saveStatus()).toBe("Not saved");
      }, { timeout: 4000 });
      expect(editor() === node).toBe(true);
      expect(editorText()).toBe(OWN);
      expectCurrent(fixture.first.id);
      expect(document.activeElement === target).toBe(true);
      if (route === "compact-rail") expect(view().getByRole("dialog", { name: "Chapters" }).contains(target)).toBe(true);
      if (route === "search") {
        const search = testing.within(view().getByRole("dialog", { name: "Search this book" }));
        expect(search.getByTestId("search-result") === target).toBe(true);
        expect((search.getByTestId("search-input") as HTMLInputElement).value).toBe("Mara");
      }
      const saved = await fixture.library.readBook(fixture.bookId);
      expect(saved.chapters).toEqual([other.chapter, fixture.second]);
      expect(saved.chapterReadIssues).toEqual([]);
      const conflict = fixture.saveOutcomes.find((outcome) => outcome.status === "conflict");
      expect(conflict?.status).toBe("conflict");
      if (conflict?.status !== "conflict") throw new Error("No actual checked conflict");
      const copies = await fixture.library.listConflicts(fixture.bookId);
      expect(copies.map((copy) => copy.savedAs)).toEqual([conflict.conflict.savedAs]);
      expect(await readFile(join(fixture.root, conflict.conflict.savedAs), "utf8")).toContain(OWN);
      expect(fixture.providerStarts).not.toHaveBeenCalled();
    });
  }

  for (const route of ["search", "ambient"] as const) {
    test(`${route}: checked dirty save then exact target opens normally`, async () => {
      const fixture = await mountWorkspace();
      typeOwn();
      const target = await targetControl(route, fixture.second);
      click(target);
      await testing.waitFor(() => {
        expect(editorText()).toBe(B);
        expectCurrent(fixture.second.id);
      }, { timeout: 4000 });
      const saved = await fixture.library.readBook(fixture.bookId);
      const first = saved.chapters.find((chapter) => chapter.id === fixture.first.id);
      expect(first?.content).toBe(OWN);
      expect(first?.version).toBe(fixture.first.version + 1);
      expect(first?.hash).not.toBe(fixture.first.hash);
      expect(saved.chapters[1]).toEqual(fixture.second);
      expect(await fixture.library.listConflicts(fixture.bookId)).toEqual([]);
      if (route === "search") expect(view().queryByRole("dialog", { name: "Search this book" })).toBeNull();
      expect(fixture.providerStarts).not.toHaveBeenCalled();
    });
  }

  for (const route of ["compact-rail", "search"] as const) {
    test(`${route}: closing during the actual saved read retires the exact selection`, async () => {
      const fixture = await mountWorkspace();
      const node = editor();
      const target = await targetControl(route, fixture.second);
      const hold = fixture.holdNextRead();
      click(target);
      await testing.act(async () => { await hold.entered.promise; });
      const dialog = view().getByRole("dialog", { name: route === "compact-rail" ? "Chapters" : "Search this book" });
      const controls = route === "compact-rail"
        ? testing.within(testing.within(dialog).getByTestId("chapter-rail"))
        : testing.within(dialog);
      const close = controls.getByRole("button", { name: route === "compact-rail" ? /^Close chapters$/ : /^Close$/ });
      click(close);
      try {
        await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
      } finally {
        await testing.act(async () => { hold.release.resolve(); await fixture.drain(); });
      }
      expect(editor() === node).toBe(true);
      expect(editorText()).toBe(A);
      expectCurrent(fixture.first.id);
      expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);
      expect(await fixture.library.listConflicts(fixture.bookId)).toEqual([]);
    });
  }

  test("Search presents the complete saved snippet in the dialog body without a nested scrollport", async () => {
    const line = `Mara ${"longword".repeat(22)} نهاية`;
    // Seed before the initial mounted library read. Changing the saved target after mount
    // would correctly refuse navigation when the checked target receipt differs.
    const fixture = await mountWorkspace({ secondContent: `${line}\n` });
    expect(fixture.second.content).toBe(`${line}\n`);
    const before = await fixture.library.readBook(fixture.bookId);
    testing.fireEvent.click(view().getByTestId("mobile-search"));
    const dialog = view().getByRole("dialog", { name: "Search this book" });
    const search = testing.within(dialog);
    const results = search.getByTestId("search-results");
    const status = testing.within(results).getByRole("status");
    const input = search.getByTestId("search-input");
    const submit = search.getByTestId("search-submit");
    expect(results.closest('[data-slot="dialog-scroll-body"]') === null).toBe(false);
    expect(results.classList.contains("overflow-y-auto")).toBe(false);
    expect(results.classList.contains("max-h-[48vh]")).toBe(false);

    testing.fireEvent.change(input, { target: { value: "unmatched synthetic phrase" } });
    testing.fireEvent.click(submit);
    await testing.waitFor(() => expect(status.textContent).toBe("No matches for “unmatched synthetic phrase”."));
    expect(search.queryByTestId("search-result")).toBeNull();

    testing.fireEvent.change(input, { target: { value: "Mara" } });
    testing.fireEvent.click(submit);
    const result = await testing.waitFor(() => search.getByTestId("search-result"));
    expect(status.textContent).toBe("1 match");
    const context = testing.within(result).getByTestId("search-result-context");
    expect(context.textContent).toBe(line);
    expect(context.getAttribute("dir")).toBe("auto");
    expect(context.classList.contains("truncate")).toBe(false);
    expect(context.classList.contains("wrap-anywhere")).toBe(true);
    expect(result.classList.contains("min-h-[var(--touch-target)]")).toBe(true);
    click(result);
    await testing.waitFor(() => {
      expect(editorText()).toBe(`${line}\n`);
      expectCurrent(fixture.second.id);
    }, { timeout: 4000 });
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual(before.chapters);
    expect(fixture.saveOutcomes).toEqual([]);
    expect(fixture.providerStarts).not.toHaveBeenCalled();
  });

  test("a same-query Search retry does not offer previous results while pending or refused", async () => {
    const fixture = await mountWorkspace();
    const previous = await targetControl("search", fixture.second);
    const dialog = view().getByRole("dialog", { name: "Search this book" });
    const search = testing.within(dialog);
    const results = testing.within(search.getByTestId("search-results"));
    const submit = search.getByTestId("search-submit");
    const hold = fixture.holdNextSearchFailure();
    try {
      testing.fireEvent.click(submit);
      await testing.act(async () => { await hold.entered.promise; });
      expect(search.queryByTestId("search-result")).toBeNull();
      expect(previous.isConnected).toBe(false);
      expect(results.getByRole("status").textContent).toBe("Searching…");
      expect(editorText()).toBe(A);
      expectCurrent(fixture.first.id);
    } finally {
      await testing.act(async () => { hold.release.resolve(); await fixture.drain(); });
    }
    await testing.waitFor(() => expect(results.getByRole("alert").textContent).toBe("Synthetic search retry refused"));
    expect(search.queryByTestId("search-result")).toBeNull();
    expect(editorText()).toBe(A);
    expectCurrent(fixture.first.id);
    expect(fixture.saveOutcomes).toEqual([]);
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);

    testing.fireEvent.click(submit);
    const fresh = await testing.waitFor(() => search.getByTestId("search-result"));
    expect(results.queryByRole("alert")).toBeNull();
    expect(results.getByRole("status").textContent).toBe("1 match");
    click(fresh);
    await testing.waitFor(() => {
      expect(editorText()).toBe(B);
      expectCurrent(fixture.second.id);
    }, { timeout: 4000 });
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);
    expect(fixture.saveOutcomes).toEqual([]);
    expect(fixture.providerStarts).not.toHaveBeenCalled();
  });

  test("a new Search query retires a held prior result without closing the dialog", async () => {
    const fixture = await mountWorkspace();
    const node = editor();
    const target = await targetControl("search", fixture.second);
    const hold = fixture.holdNextRead();
    click(target);
    await testing.act(async () => { await hold.entered.promise; });
    const dialog = view().getByRole("dialog", { name: "Search this book" });
    const query = testing.within(dialog).getByTestId("search-input") as HTMLInputElement;
    testing.fireEvent.change(query, { target: { value: "tide" } });
    await testing.act(async () => { hold.release.resolve(); await fixture.drain(); });
    expect(editor() === node).toBe(true);
    expect(editorText()).toBe(A);
    expectCurrent(fixture.first.id);
    expect(dialog.isConnected).toBe(true);
    expect(query.value).toBe("tide");
    expect(testing.within(dialog).queryByTestId("search-result")).toBeNull();
  });
});
