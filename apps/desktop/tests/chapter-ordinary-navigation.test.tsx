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
let restoreOrdinaryViewport: (() => void) | null = null;
afterEach(async () => {
  try {
    testing.cleanup();
    // An unmounted editor may finish its ordinary save; never remove a fixture while a bridge
    // operation still owns it. A failed test also releases any intentionally held read.
    for (const fixture of fixtures.splice(0)) {
      for (const release of fixture.releases) release();
      while (fixture.tasks.size) await Promise.allSettled([...fixture.tasks]);
      await rm(fixture.root, { recursive: true, force: true });
    }
  } finally {
    const restore = restoreOrdinaryViewport;
    restoreOrdinaryViewport = null;
    restore?.();
  }
});

const A = "The tide was out.\n";
const B = "Mara walked on.\n";
const OWN = "The tide was out.\nMy kept words.\n";
const OTHER = "Another writer kept these words.\n";
const REVIEW_EVIDENCE = "The tide rose. The tide rose.\n";
const REVIEW_EVIDENCE_DIRTY = REVIEW_EVIDENCE + "My kept words.\n";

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

async function mountWorkspace(options: { initialRequest?: boolean; route?: Route; reviewEvidence?: boolean } = {}) {
  // Happy DOM defaults to a 1024×768 wide window. A compact route must start in a real
  // portrait fixture viewport rather than click a responsive control hidden by the wide layout.
  if (options.route === "compact-rail" || options.route === "search") {
    const detached = (window as unknown as { happyDOM?: { setWindowSize(size: { width: number; height: number }): void } }).happyDOM;
    if (!detached || restoreOrdinaryViewport) throw new Error("Missing unique fixture viewport owner");
    const prior = { width: window.innerWidth, height: window.innerHeight };
    restoreOrdinaryViewport = () => detached.setWindowSize(prior);
    detached.setWindowSize({ width: 393, height: 852 });
    expect(window.innerWidth).toBe(393);
    expect(window.innerHeight).toBe(852);
    expect(window.matchMedia("(min-width: 700px)").matches).toBe(false);
    expect(window.matchMedia("(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)").matches).toBe(false);
  } else if (options.route === "wide-rail") {
    expect(window.innerWidth).toBeGreaterThanOrEqual(700);
    expect(window.matchMedia("(min-width: 700px)").matches).toBe(true);
  }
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
  const firstBody = options.reviewEvidence ? REVIEW_EVIDENCE : A;
  const first = await library.createChapter(created.id, { title: "One", content: firstBody });
  const second = await library.createChapter(created.id, { title: "Two", content: B });
  const drafts = new DraftBuffer();
  const saveOutcomes: SaveChapterResult[] = [];
  const providerStarts = mock(async () => { throw new Error("No provider execution in this fixture"); });
  let savedBookReads = 0;
  let nextRead: ReadHold | null = null;
  let nextSave: ReadHold | null = null;
  const holdNextSave = (): ReadHold => {
    if (nextSave) throw new Error("Save already held");
    const hold = { entered: deferred(), release: deferred() };
    releases.push(hold.release.resolve);
    nextSave = hold;
    return hold;
  };
  const holdNextRead = (): ReadHold => {
    if (nextRead) throw new Error("Read already held");
    const hold = { entered: deferred(), release: deferred() };
    releases.push(hold.release.resolve);
    nextRead = hold;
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
        savedBookReads++;
        const hold = nextRead;
        nextRead = null;
        const book = await library.readBook(bookId);
        if (hold) {
          hold.entered.resolve();
          await hold.release.promise;
        }
        return ok(book);
      })()),
      search: (bookId: string, query: string) => track(library.search(bookId, query).then(ok))
    },
    chapters: {
      save: (input: SaveChapterInput) => track((async () => {
        const hold = nextSave;
        nextSave = null;
        if (hold) { hold.entered.resolve(); await hold.release.promise; }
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
  await testing.waitFor(() => expect(editorText()).toBe(initialRequest ? B : firstBody));
  return { root, library, bookId: created.id, first, second, saveOutcomes, providerStarts, holdNextRead, holdNextSave, drain,
    bookReads: () => savedBookReads,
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
      const fixture = await mountWorkspace({ route });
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
      const fixture = await mountWorkspace({ route });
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
      const fixture = await mountWorkspace({ route });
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

  test("actual Workspace review explicitly runs the two local editorial statistics and preserves saved chapters", async () => {
    const fixture = await mountWorkspace({ route: "wide-rail" });
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    expect(view().queryByTestId("editorial-metrics-sections") === null).toBe(true);
    expect((view().getByTestId("review-run-editorial") as HTMLButtonElement).disabled).toBe(true);
    click(view().getByLabelText("Measure named word frequency"));
    testing.fireEvent.change(view().getByLabelText("Word to count"), { target: { value: "tide" } });
    click(view().getByLabelText("Measure paragraph lengths"));
    click(view().getByTestId("review-run-editorial"));
    await testing.waitFor(() => {
      expect(view().queryByTestId("review-checking") === null).toBe(true);
      expect(view().getByTestId("editorial-named-occurrences").textContent).toBe("1");
      expect(view().getByTestId("editorial-named-denominator").textContent).toBe("7");
      expect(view().getByTestId("editorial-paragraph-count").textContent).toBe("2");
      expect(view().getByTestId("editorial-paragraph-denominator").textContent).toBe("7");
    }, { timeout: 5_000 });
    const stats = view().getByTestId("editorial-metrics-sections");
    expect(stats.textContent).toContain("Saved source identities match the current saved chapters");
    expect(stats.textContent).toContain("Saved-source lexical units per paragraph");
    expect(view().getByTestId("review-coverage")).toBeTruthy();
    expect(editorText()).toBe(A);
    expect(fixture.saveOutcomes).toEqual([]);
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);
    expect(fixture.providerStarts).not.toHaveBeenCalled();
    click(view().getByTestId("review-close"));
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => {
      expect(view().queryByTestId("review-checking") === null).toBe(true);
      expect(view().getByTestId("editorial-metrics-sections").textContent).toContain("Saved source identities match the current saved chapters");
    }, { timeout: 5_000 });
    expect(view().getByTestId("editorial-paragraph-count").textContent).toBe("2");
    expect(fixture.saveOutcomes).toEqual([]);
  });

  test("actual Workspace optional editorial request asks before running with a dirty retained report", async () => {
    const fixture = await mountWorkspace({ route: "wide-rail" });
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    click(view().getByTestId("review-close"));
    const heldSave = fixture.holdNextSave();
    typeOwn();
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    click(view().getByLabelText("Measure paragraph lengths"));
    click(view().getByTestId("review-run-editorial"));
    expect(view().getByTestId("review-save")).toBeTruthy();
    expect(view().queryByTestId("editorial-metrics-sections") === null).toBe(true);
    click(view().getByTestId("review-save"));
    await testing.act(async () => { await heldSave.entered.promise; heldSave.release.resolve(); });
    await testing.waitFor(() => {
      expect(view().queryByTestId("review-checking") === null).toBe(true);
      expect(view().getByTestId("editorial-paragraph-denominator").textContent).toBe("10");
      expect(view().getByTestId("editorial-paragraph-count").textContent).toBe("2");
    }, { timeout: 5_000 });
    expect(editorText()).toBe(OWN);
    expect(fixture.providerStarts).not.toHaveBeenCalled();
    expect((await fixture.library.readBook(fixture.bookId)).chapters[0]?.version).toBe(fixture.first.version + 1);
  });

  test("actual Workspace refused evidence navigation refreshes only the displayed optional owner", async () => {
    const fixture = await mountWorkspace({ route: "wide-rail", reviewEvidence: true });
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    click(view().getByTestId("review-close"));
    const heldSave = fixture.holdNextSave();
    testing.fireEvent.change(editor(), { target: { value: REVIEW_EVIDENCE_DIRTY } });
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    const evidence = view().getAllByTestId("review-evidence")[0];
    if (!evidence) throw new Error("Expected the planted repeated phrase");
    const readsBeforeRefusal = fixture.bookReads();
    click(evidence);
    expect(view().getAllByText(/That passage cannot be selected while the editor has unsaved changes or is busy/).length).toBeGreaterThan(0);
    expect(fixture.bookReads()).toBe(readsBeforeRefusal);
    expect(view().getByTestId("review-editorial-options")).toBeTruthy();
    expect(editorText()).toBe(REVIEW_EVIDENCE_DIRTY);
    await testing.act(async () => { await heldSave.entered.promise; heldSave.release.resolve(); await fixture.drain(); });
    await testing.waitFor(() => expect(saveStatus()).toMatch(/^Saved(?: |$)/), { timeout: 5_000 });
    const beforeRequest = fixture.bookReads();
    click(view().getByLabelText("Measure named word frequency"));
    testing.fireEvent.change(view().getByLabelText("Word to count"), { target: { value: "tide" } });
    click(view().getByTestId("review-run-editorial"));
    await testing.waitFor(() => {
      expect(view().queryByTestId("review-checking") === null).toBe(true);
      expect(view().getByTestId("editorial-named-occurrences").textContent).toBe("2");
      expect(view().getByTestId("editorial-named-denominator").textContent).toBe("12");
    }, { timeout: 5_000 });
    // One new owned source read and its one independent freshness read.
    expect(fixture.bookReads()).toBe(beforeRequest + 2);
    expect(fixture.saveOutcomes).toHaveLength(1);
    expect(editorText()).toBe(REVIEW_EVIDENCE_DIRTY);
    expect(fixture.providerStarts).not.toHaveBeenCalled();
  });

  test("actual Workspace replacement bridge cannot publish retained optional statistics", async () => {
    const fixture = await mountWorkspace({ route: "wide-rail" });
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    click(view().getByLabelText("Measure paragraph lengths"));
    const held = fixture.holdNextRead();
    click(view().getByTestId("review-run-editorial"));
    await testing.act(async () => { await held.entered.promise; });
    const bridge = window.studio;
    try {
      window.studio = { ...bridge };
      await testing.act(async () => { held.release.resolve(); await fixture.drain(); });
      await testing.waitFor(() => expect(view().getByTestId("review-run-again")).toBeTruthy(), { timeout: 5_000 });
      expect(view().queryByTestId("editorial-metrics-sections") === null).toBe(true);
      expect(fixture.saveOutcomes).toEqual([]);
      expect(fixture.providerStarts).not.toHaveBeenCalled();
    } finally { window.studio = bridge; held.release.resolve(); }
  });

  test("actual Workspace optional review cancel retires a held saved read without late metrics", async () => {
    const fixture = await mountWorkspace({ route: "wide-rail" });
    click(view().getByTestId("review-manuscript"));
    await testing.waitFor(() => expect(view().getByTestId("review-editorial-options")).toBeTruthy(), { timeout: 5_000 });
    click(view().getByLabelText("Measure paragraph lengths"));
    const held = fixture.holdNextRead();
    click(view().getByTestId("review-run-editorial"));
    await testing.act(async () => { await held.entered.promise; });
    try {
      click(view().getByTestId("review-cancel-run"));
      expect(view().queryByTestId("editorial-metrics-sections") === null).toBe(true);
    } finally {
      await testing.act(async () => { held.release.resolve(); await fixture.drain(); });
    }
    expect(view().queryByTestId("editorial-metrics-sections") === null).toBe(true);
    expect(view().getByTestId("review-run-again")).toBeTruthy();
    expect(fixture.saveOutcomes).toEqual([]);
    expect((await fixture.library.readBook(fixture.bookId)).chapters).toEqual([fixture.first, fixture.second]);
    expect(fixture.providerStarts).not.toHaveBeenCalled();
  });

  test("a new Search query retires a held prior result without closing the dialog", async () => {
    const fixture = await mountWorkspace({ route: "search" });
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
