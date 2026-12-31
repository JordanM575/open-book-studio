/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import React from "react";
import { NoticePresentationProvider } from "@ai-book-studio/ui/notice";
import type { AmbientShortMoreHandoff } from "@ai-book-studio/app/lib/ambient-idle-more";
import { createWorkspaceAmbientMoreOwner } from "@ai-book-studio/app/lib/workspace-ambient-more";
import { readFileSync } from "node:fs";
import { mountDom, unmountDom } from "./support/dom";
import { bookSchema, chapterMetaSchema } from "@ai-book-studio/core/schema";
import type { Chapter } from "@ai-book-studio/core/schema";
import { countWords } from "@ai-book-studio/core/words";
import type { AgentEvent } from "@ai-book-studio/core/agent";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;

// The product closes the compact drawer when the 700 px breakpoint is crossed. Happy DOM has no
// layout, so the test owns that media signal and can flip it for the resize case.
let mediaMatches = false;
let shortLandscapeMatches = false;
const landscapeListeners = new Set<() => void>();
const mediaListeners = new Set<() => void>();
let originalMatchMedia: typeof window.matchMedia;

beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
  originalMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => {
    if (query.includes("max-height: 480px") && query.includes("orientation: landscape") && query.includes("max-width: 999px")) {
      return {
        get matches() { return shortLandscapeMatches; }, media: query, onchange: null,
        addEventListener: (_type: string, listener: () => void) => { landscapeListeners.add(listener); },
        removeEventListener: (_type: string, listener: () => void) => { landscapeListeners.delete(listener); },
        addListener: (listener: () => void) => { landscapeListeners.add(listener); },
        removeListener: (listener: () => void) => { landscapeListeners.delete(listener); },
        dispatchEvent: () => true
      } as unknown as MediaQueryList;
    }
    if (!query.includes("min-width: 700px")) return originalMatchMedia.call(window, query);
    return {
      get matches() { return mediaMatches; },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => { mediaListeners.add(listener); },
      removeEventListener: (_type: string, listener: () => void) => { mediaListeners.delete(listener); },
      addListener: (listener: () => void) => { mediaListeners.add(listener); },
      removeListener: (listener: () => void) => { mediaListeners.delete(listener); },
      dispatchEvent: () => true
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
});
afterAll(async () => {
  window.matchMedia = originalMatchMedia;
  await unmountDom();
});
afterEach(() => {
  mediaMatches = false;
  shortLandscapeMatches = false;
  landscapeListeners.clear();
  mediaListeners.clear();
  testing.cleanup();
});

/**
 * The compact chapter drawer is a modal surface below 700 CSS px. Its synthetic bridge answers
 * only what the workspace reads on mount; no storage, provider, timer or real author data is used.
 */

const NOW = "2026-12-10T00:00:00.000Z";
const BOOK = "book_drawer001";
const LIBRARY = "/tmp/studio-library";

function chapter(id: string, title: string, order: number): Chapter {
  return {
    ...chapterMetaSchema.parse({ id, title, order, createdAt: NOW, updatedAt: NOW }),
    content: `${title} line.\n`,
    path: `${String(order).padStart(4, "0")}-${title.toLowerCase()}.md`,
    wordCount: 2,
    hash: "a".repeat(64)
  };
}

const CHAPTERS = [
  chapter("ch_drawer0001", "First", 1),
  chapter("ch_drawer0002", "Second", 2),
  chapter("ch_drawer0003", "Third", 3)
];

interface StudioMocks {
  create: ReturnType<typeof mock>;
  reorder: ReturnType<typeof mock>;
  move: ReturnType<typeof mock>;
  delete: ReturnType<typeof mock>;
}

function studio(remove: StudioMocks["delete"] = mock(async () => ({ ok: true, data: null }))): StudioMocks {
  const book = bookSchema.parse({ id: BOOK, title: "The Salt Road", outline: "Two sisters.", createdAt: NOW, updatedAt: NOW });
  const create = mock(async () => ({ ok: true, data: CHAPTERS[0] }));
  const reorder = mock(async () => ({ ok: true, data: { status: "saved", chapters: CHAPTERS } }));
  const move = mock(async () => ({ ok: true, data: { status: "saved", chapters: CHAPTERS } }));
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: {
      open: mock(async () => ({ ok: true, data: { book, chapters: CHAPTERS, chapterReadIssues: [] } })),
      edit: mock(async () => ({ ok: true, data: null }))
    },
    chapters: {
      create,
      reorder,
      move,
      delete: remove,
      save: mock(async () => ({ ok: true, data: { status: "saved", chapter: CHAPTERS[0] } }))
    },
    conflicts: { list: mock(async () => ({ ok: true, data: [] })), reveal: mock(async () => ({ ok: true, data: null })) },
    drafts: { set: mock(async () => ({ ok: true, data: null })), clear: mock(async () => ({ ok: true, data: null })), onFlushRequest: mock(() => () => {}) },
    recovery: { list: mock(async () => ({ ok: true, data: [] })) },
    images: { list: mock(async () => ({ ok: true, data: { manifest: { images: [] } } })) },
    library: { onChange: mock(() => () => {}) },
    agent: {
      onEvent: mock(() => () => {}),
      ambient: mock(async () => ({ ok: true, data: null })),
      threads: { list: mock(async () => ({ ok: true, data: [] })) }
    },
    voice: {
      connections: mock(async () => ({ ok: true, data: [] })),
      speakers: mock(async () => ({ ok: true, data: { available: false, connectionLabel: null, endpoint: null, model: null, voices: [] } }))
    }
  };
  return { create, reorder, move, delete: remove };
}

function WarningHost({ children, onPublish, onDismiss }: {
  children: React.ReactNode; onPublish: (setter: (message: string | null) => void) => void; onDismiss: () => void;
}) {
  const [message, setMessage] = React.useState<string | null>("Synthetic browser warning");
  React.useLayoutEffect(() => { onPublish(setMessage); }, [onPublish]);
  return React.createElement(NoticePresentationProvider, { message, onDismiss: () => { onDismiss(); setMessage(null); }, children });
}

function renderWorkspace(extra: Partial<React.ComponentProps<typeof WorkspaceView>> = {}, wrap?: (child: React.ReactElement) => React.ReactElement) {
  const child = React.createElement(WorkspaceView, {
    bookId: BOOK,
    theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
    libraryRoot: LIBRARY,
    libraryStorage: undefined,
    onBack: () => {},
    onNotice: () => {},
    onSchemaRefusal: () => {},
    ...extra
  });
  testing.render(wrap ? wrap(child) : child);
  return testing.within(document.body);
}

async function openBook(view: ReturnType<typeof renderWorkspace>): Promise<void> {
  await testing.waitFor(() => expect(view.getAllByTestId("chapter-row")).toHaveLength(CHAPTERS.length));
  await testing.waitFor(() => expect(view.getByTestId("manuscript-text")).toBeTruthy());
}

function openDrawer(view: ReturnType<typeof renderWorkspace>): HTMLElement {
  testing.fireEvent.click(view.getByTestId("mobile-chapters"));
  return view.getByRole("dialog", { name: "Chapters" });
}

const TABBABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]"
].join(",");

/** The document's own tab order, including everything behind the drawer. */
function documentTabbables(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter((element) => {
    if (element.tabIndex < 0 || element.getAttribute("aria-hidden") === "true" || element.hidden) return false;
    const check = (element as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
    return typeof check !== "function" || check.call(element) !== false;
  });
}

/**
 * Dispatch the Tab the browser receives and, only when the app did not prevent it, move focus the
 * way native Tab would through the whole document. If the drawer's trap is removed, focus therefore
 * walks out to the background controls and the containment assertions fail.
 */
function pressTab(shiftKey: boolean): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  (active ?? document.body).dispatchEvent(event);
  if (event.defaultPrevented) return;
  const controls = documentTabbables();
  const index = active ? controls.indexOf(active) : -1;
  const next = shiftKey ? controls[index - 1] : controls[index + 1];
  if (next) next.focus();
  else active?.blur();
}

function expectInside(overlay: HTMLElement): void {
  expect(overlay.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement?.getAttribute("data-testid")).not.toBe("mobile-search");
  expect(document.activeElement?.getAttribute("data-testid")).not.toBe("mobile-agent");
  expect(document.activeElement?.getAttribute("data-testid")).not.toBe("mobile-more");
}

/** An async selection settles after React has committed the new visit; poll inside act. */
async function until(ready: () => boolean, label: string): Promise<void> {
  const started = Date.now();
  while (!ready()) {
    if (Date.now() - started > 3000) throw new Error(`${label} after ${Date.now() - started}ms`);
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

/**
 * Dismiss the confirmation while `chapters.delete` is still pending, let the request settle, then
 * cancel a fresh confirmation in the reopened drawer. The first dismissal used to leave the
 * launcher restore armed for the second cancel, which put focus behind the still-open drawer.
 */
async function openChapterDeleteFromDrawer(view: ReturnType<typeof testing.within>, drawer: HTMLElement, title: string): Promise<HTMLElement> {
  const launcher = testing.within(drawer).getByRole("button", { name: `Actions for ${title}` });
  launcher.focus();
  testing.fireEvent.click(launcher);
  const actions = await view.findByRole("dialog", { name: "Chapter actions" });
  testing.fireEvent.click(testing.within(actions).getByTestId("delete-chapter"));
  await view.findByRole("dialog", { name: "Delete this chapter?" });
  expect(view.queryByRole("dialog", { name: "Chapter actions" })).toBeNull();
  return launcher;
}

async function dismissInFlightDeleteThenCancel(dismiss: "keep" | "escape"): Promise<void> {
  const pending = deferred<{ ok: true; data: null }>();
  const mocks = studio(mock(() => pending.promise));
  const view = renderWorkspace();
  await openBook(view);

  let overlay = openDrawer(view);
  await openChapterDeleteFromDrawer(view, overlay, "First");
  await testing.waitFor(() => expect(view.getByRole("button", { name: "Delete chapter" })).toBeTruthy());
  testing.fireEvent.click(view.getByRole("button", { name: "Delete chapter" }));
  await until(() => mocks.delete.mock.calls.length === 1, "the delete to start");

  if (dismiss === "keep") {
    testing.fireEvent.click(view.getByRole("button", { name: "Keep chapter" }));
  } else {
    testing.fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  }
  await until(
    () => view.queryByRole("dialog", { name: "Delete this chapter?" }) === null,
    "the in-flight confirmation to close"
  );
  // Let the dialog's close focus work finish before the delete settles, as it does in the app.
  await testing.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  // Only the confirmation closed; the compact drawer is still open while the request runs.
  expect(view.queryByRole("dialog", { name: "Chapters" })).toBeTruthy();

  await testing.act(async () => {
    pending.resolve({ ok: true, data: null });
    await pending.promise;
  });
  await until(
    () => document.querySelector("[data-compact-rail='true']") === null,
    "the drawer to close once the dismissed delete settles"
  );

  overlay = openDrawer(view);
  const secondActions = await openChapterDeleteFromDrawer(view, overlay, "Second");
  await testing.waitFor(() => expect(view.getByRole("button", { name: "Delete chapter" })).toBeTruthy());
  testing.fireEvent.click(view.getByRole("button", { name: "Keep chapter" }));
  await until(
    () => view.queryByRole("dialog", { name: "Delete this chapter?" }) === null,
    "the later confirmation to close"
  );

  // The later cancel must return focus inside the still-open drawer, never to the launcher behind it.
  expect(view.getByRole("dialog", { name: "Chapters" })).toBe(overlay);
  // The dialog's fallback returns focus to its opener on a timer; one task is enough to settle it.
  await testing.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(overlay.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(secondActions);
  expect(document.activeElement).not.toBe(view.getByTestId("mobile-chapters"));
  expect(document.activeElement).not.toBe(document.body);
  for (let index = 0; index < 8; index += 1) {
    pressTab(false);
    expectInside(overlay);
  }
  for (let index = 0; index < 8; index += 1) {
    pressTab(true);
    expectInside(overlay);
  }

  testing.fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());
  expect(document.activeElement).toBe(view.getByTestId("mobile-chapters"));
}

/** Check the actual semantic grouping, not CSS paint in Happy DOM. */
function expectUnifiedWorkspaceHeader(view: ReturnType<typeof renderWorkspace>, short: boolean): void {
  const header = view.getByTestId("workspace-header");
  const within = testing.within(header);
  const back = within.getByRole("button", { name: "Back to library" });
  const heading = within.getByRole("heading", { level: 1, name: "The Salt Road" });
  const identity = heading.parentElement;
  const meta = heading.nextElementSibling;
  const status = within.getByTestId("save-status");
  const rail = within.getByTestId("workspace-voice-rail");
  const target = testing.within(rail).getByTestId("workspace-dictation-target");
  const slot = testing.within(rail).getByTestId("workspace-ambient-avatar-slot");
  const mic = testing.within(target).getByRole("button", { name: "Start dictation" });
  expect(mic.tagName === "BUTTON" && mic.parentElement === target).toBe(true);
  expect(mic.classList.contains("size-11") && target.nextElementSibling === slot).toBe(true);
  expect(rail.nextElementSibling === status).toBe(true);
  expect(within.getAllByRole("button", { name: "Start dictation" }).length).toBe(1);
  expect(header.querySelectorAll("h1").length).toBe(1);
  expect(back.tagName).toBe("BUTTON");
  expect(back.classList.contains("size-11")).toBe(true);
  expect(back.classList.contains("shrink-0")).toBe(true);
  expect(identity !== null && back.nextElementSibling === identity).toBe(true);
  expect(identity?.classList.contains("min-w-0")).toBe(true);
  expect(heading.classList.contains("truncate")).toBe(true);
  expect(meta?.classList.contains("truncate")).toBe(true);
  const chapterCounts = view.queryByTestId("manuscript-chapter-counts");
  if (short) {
    const countTarget = within.getByTestId("workspace-chapter-counts-target");
    expect(countTarget.parentElement === meta && countTarget.tagName === "P" && countTarget.childNodes.length === 1).toBe(true);
    expect(countTarget.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(meta?.tagName).toBe("SECTION");
    expect(meta?.hasAttribute("role")).toBe(false);
    expect(meta?.getAttribute("aria-label")).toBe("Saved book total: 3 chapters · 6 words");
    expect(within.getByRole("region", { name: "Saved book total: 3 chapters · 6 words" }) === meta).toBe(true);
    expect(meta?.textContent).not.toContain("3 chapters");
    expect(chapterCounts).toBeNull();
    expect(view.getByTestId("manuscript-line-count").classList.contains("sr-only")).toBe(true);
    expect(view.getByTestId("manuscript-editor").querySelector(".manuscript-meta")?.classList.contains("manuscript-meta--counts-portaled")).toBe(true);
  } else {
    expect(meta?.textContent).toContain("3 chapters");
    expect(chapterCounts?.closest(".manuscript-meta")).toBeTruthy();
    expect(view.getAllByTestId("manuscript-chapter-counts")).toHaveLength(1);
    expect(within.queryByTestId("workspace-chapter-counts-target")).toBeNull();
  }
  expect(status.parentElement !== back.parentElement).toBe(true);
  if (short) {
    const menu = within.getByRole("button", { name: "Open workspace menu" });
    expect(menu.tagName).toBe("BUTTON");
    expect(menu !== back && menu.nextElementSibling === rail && rail.nextElementSibling === status).toBe(true);
    expect(menu.classList.contains("min-h-11") && menu.classList.contains("min-w-11")).toBe(true);
    expect(menu.getAttribute("aria-haspopup")).toBe("dialog");
    expect(menu.getAttribute("aria-expanded")).toBe("false");
  } else {
    expect(within.queryByRole("button", { name: "Open workspace menu" }) === null).toBe(true);
  }
}

async function runOrdinaryWorkspaceBack(viewWidth: number, viewHeight: number) {
  studio();
  mediaMatches = viewWidth >= 700;
  const onBack = mock(() => {});
  const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: viewWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: viewHeight });
  try {
    const view = renderWorkspace({ onBack });
    await openBook(view);
    expectUnifiedWorkspaceHeader(view, false);
    if (mediaMatches) expect(view.getByTestId("workspace-tool-strip").hasAttribute("hidden")).toBe(false);
    else expect(view.getByRole("navigation", { name: "Workspace actions" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Start dictation" })).toBeTruthy();
    testing.fireEvent.click(view.getByRole("button", { name: "Back to library" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  } finally {
    if (width) Object.defineProperty(window, "innerWidth", width);
    else Reflect.deleteProperty(window, "innerWidth");
    if (height) Object.defineProperty(window, "innerHeight", height);
    else Reflect.deleteProperty(window, "innerHeight");
  }
}
test("ordinary 320 workspace keeps a single book identity by Back and its existing routes", async () => {
  await runOrdinaryWorkspaceBack(320, 568);
});
test("ordinary 1440 workspace keeps a single book identity by Back and its existing routes", async () => {
  await runOrdinaryWorkspaceBack(1440, 900);
});

describe("tablet writing toolbar", () => {
  test("retains all fourteen named controls, touch targets and the model action while allowing wrap", async () => {
    mediaMatches = true;
    const actions = studio();
    const noHistoryCalls = mock(async () => ({ ok: false, error: { code: "unsupported", message: "Synthetic history unavailable" } }));
    const noProviderModels = mock(async () => ({ ok: false, error: { code: "unsupported", message: "Synthetic catalogue unavailable" } }));
    Object.assign(window.studio, {
      history: { list: noHistoryCalls, read: noHistoryCalls, compare: noHistoryCalls, capture: noHistoryCalls },
      providers: { list: mock(async () => ({ ok: true, data: [] })), models: noProviderModels },
      connections: { list: mock(async () => ({ ok: true, data: [] })) }
    });
    const view = renderWorkspace();
    await openBook(view);
    expectUnifiedWorkspaceHeader(view, false);
    const strip = view.getByTestId("workspace-tool-strip");
    const controls = testing.within(strip).getAllByRole("button");
    expect(controls).toHaveLength(14);
    expect(controls.map((button) => button.getAttribute("data-testid") ?? button.getAttribute("aria-label"))).toEqual([
      "open-search", "open-story-bible", "open-illustration", "review-manuscript", "open-chapter-history",
      "format-book", "export-docx", "export-markdown", "Theme: light", "open-settings", "toggle-chat",
      "open-agent", "open-book-tools", "open-model-picker"
    ]);
    // Happy DOM checks the real mounted control contract, not actual CSS layout.
    expect(strip.classList.contains("flex-wrap")).toBe(true);
    for (const token of [
      "min-[700px]:max-[1000px]:gap-0!",
      "min-[700px]:max-[1000px]:[&>button]:shrink-0",
      "min-[700px]:max-[1000px]:[&>button]:min-h-[var(--touch-target)]",
      "min-[700px]:max-[1000px]:[&>button]:min-w-[var(--touch-target)]"
    ]) expect(strip.classList.contains(token)).toBe(true);
    const model = testing.within(strip).getByRole("button", { name: "Choose a model" });
    expect(model.getAttribute("title")).toBe("Choose the model for this book");
    expect(model.classList.contains("min-[700px]:max-[1000px]:w-[88px]")).toBe(true);
    expect(model.querySelector('span[aria-hidden="true"]')?.textContent).toBe("Model");
    expect(model.querySelector('span:not([aria-hidden])')?.textContent).toBe("Choose a model");
    testing.fireEvent.click(model);
    const picker = await view.findByRole("dialog", { name: "Model for this book" });
    testing.fireEvent.click(testing.within(picker).getByRole("button", { name: "Close" }));
    await until(() => !picker.isConnected, "the model picker to close");
    await testing.act(async () => {
      mediaMatches = false;
      for (const listener of mediaListeners) listener();
      mediaMatches = true;
      for (const listener of mediaListeners) listener();
    });
    expect(view.getByTestId("open-model-picker") === model).toBe(true);
    expect(noHistoryCalls).not.toHaveBeenCalled();
    expect(noProviderModels).not.toHaveBeenCalled();
    expect(actions.create).not.toHaveBeenCalled();
    expect(actions.move).not.toHaveBeenCalled();
  });
});

/** Hold only the ordinary editor's two synchronous debounce schedules caused by this
 * one synthetic dirty change. Other callbacks, including dialog/focus/resize, stay real. */
function holdLandscapeEditorChange(change: () => void, held: Array<ReturnType<typeof setTimeout>>): number[] {
  const original = globalThis.setTimeout;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setTimeout");
  if (!descriptor) throw new Error("Missing editor timer descriptor");
  const delays: number[] = [];
  Object.defineProperty(globalThis, "setTimeout", { ...descriptor, value:
    (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if ((delay === 300 || delay === 700) && args.length === 0) {
        delays.push(delay);
        const handle = original(() => {}, 24 * 60 * 60 * 1000);
        held.push(handle);
        return handle;
      }
      return original(callback, delay, ...args);
    }
  });
  try { change(); }
  finally { Object.defineProperty(globalThis, "setTimeout", descriptor); }
  return delays.sort((a, b) => a - b);
}

test("saved empty Workspace commits one fresh local Ambient read after its held book open", async () => {
  const writes = studio();
  const book = bookSchema.parse({ id: BOOK, title: "The Salt Road", createdAt: NOW, updatedAt: NOW });
  const detail = { book, chapters: [] as Chapter[], chapterReadIssues: [] };
  const gate = Promise.withResolvers<{ ok: true; data: typeof detail }>();
  const freshGate = Promise.withResolvers<{ ok: true; data: typeof detail }>();
  let openReply = gate;
  const start = mock(async () => { throw new Error("Unexpected synthetic Agent start"); });
  const ambient = mock(async (bookId: string, chapterId: string | null) => {
    expect(bookId).toBe(BOOK);
    expect(chapterId).toBeNull();
    return { ok: true as const, data: {
      book: { id: bookId, title: book.title, stage: "drafting" },
      chapter: null, progress: { chapters: 0, words: 0, lastOrder: 0 },
      lastChange: null, lastSaid: null, working: false, say: "Synthetic empty book.",
      actions: [{ id: "where_am_i", label: "Where am I", spoken: "where am I", available: true }]
    } };
  });
  const changes = new Set<Parameters<typeof window.studio.library.onChange>[0]>();
  const createGate = Promise.withResolvers<never>();
  const create = mock(() => createGate.promise);
  Object.assign(window.studio.library, {
    onChange: (listener: Parameters<typeof window.studio.library.onChange>[0]) => {
      changes.add(listener);
      return () => { changes.delete(listener); };
    }
  });
  const open = mock(() => openReply.promise);
  Object.assign(window.studio.books, { open });
  Object.assign(window.studio.chapters, { create });
  Object.assign(window.studio.agent, { ambient, start });
  const view = renderWorkspace();
  try {
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(1));
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toBe("Synthetic empty book."));
    expect(view.getByTestId("ambient-panel").hidden).toBe(false);
    await testing.act(async () => { gate.resolve({ ok: true, data: detail }); await gate.promise; });
    const emptyHeading = await view.findByRole("heading", { name: "An empty book" });
    expect(emptyHeading.classList.contains("leading-[var(--text-title-3-leading)]")).toBe(true);
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(2));
    expect(view.getByTestId("ambient-panel").hidden).toBe(false);
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(view.queryByTestId("manuscript-text")).toBeNull();
    expect(view.queryByRole("button", { name: "Start dictation" })).toBeNull();
    const emptyAdd = view.getByTestId("workspace-empty-add-chapter");
    expect(view.getAllByRole("button", { name: "Add chapter" })).toContain(emptyAdd);
    expect(emptyAdd.closest(".workspace-empty-book")).toBeTruthy();
    expect(writes.create).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    // Exercise actual parent state transitions, not fake calls to the parent reader.
    testing.fireEvent.click(view.getByTestId("mobile-agent"));
    const chat = await view.findByTestId("chat-panel");
    expect(ambient).toHaveBeenCalledTimes(2);
    testing.fireEvent.click(testing.within(chat).getByRole("button", { name: "Close the writing agent" }));
    await testing.waitFor(() => expect(view.queryByTestId("chat-panel")).toBeNull());
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(3));

    await testing.act(async () => {
      for (const listener of changes) listener({ paths: ["synthetic.md"], at: NOW });
    });
    const external = await view.findByTestId("external-change");
    expect(ambient).toHaveBeenCalledTimes(3);
    testing.fireEvent.click(testing.within(external).getByRole("button", { name: "Dismiss" }));
    await testing.waitFor(() => expect(view.queryByTestId("external-change")).toBeNull());
    expect(ambient).toHaveBeenCalledTimes(3);
    expect(open).toHaveBeenCalledTimes(1);

    // Dismissed evidence cannot mint a new saved-empty observation; only actual disk read.
    await testing.act(async () => {
      for (const listener of changes) listener({ paths: ["synthetic.md"], at: NOW });
    });
    const nextExternal = await view.findByTestId("external-change");
    openReply = freshGate;
    testing.fireEvent.click(testing.within(nextExternal).getByRole("button", { name: "Refresh" }));
    await testing.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(ambient).toHaveBeenCalledTimes(3);
    await testing.act(async () => {
      freshGate.resolve({ ok: true, data: { ...detail, chapters: [], chapterReadIssues: [] } });
      await freshGate.promise;
    });
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(4));

    const refreshedAdd = view.getByTestId("workspace-empty-add-chapter");
    expect(view.getAllByRole("button", { name: "Add chapter" })).toContain(refreshedAdd);
    expect(refreshedAdd.closest(".workspace-empty-book")).toBeTruthy();
    testing.fireEvent.click(refreshedAdd);
    await testing.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(ambient).toHaveBeenCalledTimes(4);
    await testing.act(async () => {
      createGate.reject(new Error("Synthetic checked create refusal"));
      await createGate.promise.catch(() => {});
    });
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(5));
    expect(view.getByTestId("ambient-panel").hidden).toBe(false);
    expect(view.queryByTestId("manuscript-text")).toBeNull();
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(start).not.toHaveBeenCalled();
  } finally {
    gate.resolve({ ok: true, data: detail });
    freshGate.resolve({ ok: true, data: detail });
    createGate.reject(new Error("Synthetic fixture settled"));
    void createGate.promise.catch(() => {});
    testing.cleanup();
  }
});

describe("short landscape workspace menu (synthetic physical geometry)", () => {
  async function runLandscapeFixture(landscapeWidth: number, landscapeHeight: number, preferredOnly = false, alternateOnly = false,
    shortReadingOnly = false, ultraCountOnly = false, provisionalOnly = false, countReturnOnly = false) {
    const writes = studio();
    const notice = mock((_error: unknown) => {});
    const starts = mock(async () => { throw new Error("Unexpected Agent start"); });
    const agentListeners = new Set<(event: AgentEvent) => void>();
    const changedTitle = "First — edited title";
    const titleUpdate = mock(async (...args: Parameters<typeof window.studio.chapters.updateMeta>) => {
      expect(args).toEqual([BOOK, CHAPTERS[0]!.id, { title: changedTitle },
        { baseVersion: CHAPTERS[0]!.version, baseHash: CHAPTERS[0]!.hash }]);
      return { ok: true as const, data: { status: "saved" as const, chapter: { ...CHAPTERS[0]!,
        title: changedTitle, version: CHAPTERS[0]!.version + 1, hash: "b".repeat(64) } } };
    });
    let expectedDirtyBody = "";
    let checkedSavedChapter: Chapter | null = null;
    const savedBodyAmbientLine = "Synthetic current chapter after checked body save.";
    const checkedBlurSave = mock(async (request: Parameters<typeof window.studio.chapters.save>[0]) => {
      expect(request).toEqual({ bookId: BOOK, chapterId: CHAPTERS[0]!.id,
        content: expectedDirtyBody, baseVersion: CHAPTERS[0]!.version + 1, baseHash: "b".repeat(64) });
      const saved: Chapter = { ...CHAPTERS[0]!, title: changedTitle, content: expectedDirtyBody,
        version: CHAPTERS[0]!.version + 2, hash: "c".repeat(64) };
      checkedSavedChapter = saved;
      return { ok: true as const, data: { status: "saved" as const, chapter: saved } };
    });
    Object.assign(window.studio.chapters, { updateMeta: titleUpdate, save: checkedBlurSave });
    Object.assign(window.studio, { platform: "web" });
    Object.assign(window.studio.agent, {
      start: starts,
      onEvent: (listener: (event: AgentEvent) => void) => {
        agentListeners.add(listener);
        return () => { agentListeners.delete(listener); };
      },
      ambient: mock(async (bookId: string, chapterId?: string | null) => {
        const saved = checkedSavedChapter && bookId === BOOK && chapterId === checkedSavedChapter.id
          ? checkedSavedChapter : null;
        const chapter = saved ?? CHAPTERS.find(candidate => candidate.id === chapterId) ?? CHAPTERS[0]!;
        return { ok: true as const, data: {
          book: { id: bookId, title: "The Salt Road", stage: "drafting" },
          chapter: { id: chapter.id, title: chapter.title, order: chapter.order, wordCount: chapter.wordCount },
          progress: { chapters: CHAPTERS.length, words: 6, lastOrder: 3 },
          lastChange: null, lastSaid: null, working: false,
          say: saved ? savedBodyAmbientLine : "Synthetic current chapter.",
          actions: [
            { id: "read_aloud", label: "Read it aloud", spoken: "read it aloud", available: true },
            { id: "where_am_i", label: "Where am I", spoken: "where am I", available: true }
          ]
        }};
      })
    });
    const restore: Array<() => void> = [];
    const held: Array<ReturnType<typeof setTimeout>> = [];
    let width = 393, height = 852, visualHeight = 852, viewportScale = 1, paintedMenuOffset = 0;
    let clippedMenuMore = false, coveredMenuMore = false, mainInset = 0;
    let pendingPaintInteraction: { height: number; run: (menu: HTMLElement) => void } | null = null;
    let preferredObstacle: "left" | "clear" = "clear", preferredObstacleReads = 0;
    let shortReadingReturnObstacle: DOMRect | null = null;
    let coveredProvisionalLabel = false, clippedProvisionalLabel = false, fragmentedProvisionalTitle = false;
    let blockProvisionalAvatar = false, holdPreviewAdmission = false, previewAdmissionCancelled = false;
    const pendingAdmissionFrame: { current: { id: number; callback: FrameRequestCallback } | null } = { current: null };
    function override(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
      const original = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { ...descriptor, configurable: true });
      restore.push(() => { if (original) Object.defineProperty(target, key, original); else Reflect.deleteProperty(target, key); });
    }
    const fixtureRect = (node: HTMLElement): DOMRect => {
      if (!node.isConnected) return new DOMRect(0, 0, 0, 0);
      const id = node.getAttribute("data-testid");
      if (node === document.body || node === document.documentElement || node.id === "root" ||
          id === "workspace-view" || node.getAttribute("data-slot") === "dialog-safe-frame") return new DOMRect(0, 0, width, height);
      if (node.classList.contains("workspace-main")) {
        if (ultraCountOnly && width === landscapeWidth && node.parentElement?.querySelector(':scope > nav[aria-label="Workspace actions"]')) {
          const panel = node.parentElement.querySelector<HTMLElement>('[data-testid="ambient-panel"]');
          const fallbackHeight = provisionalOnly && panel && !panel.hidden ? 48 : 0;
          return new DOMRect(12, 56, width - 24, height - 56 - 63 - fallbackHeight);
        }
        return new DOMRect(12, 56, width - 24, height - 76 - mainInset);
      }
      if (countReturnOnly && id === "count-return-foreign") return new DOMRect(60.5, 33.5, 1, 1);
      if (provisionalOnly) {
        if (id === "ambient-panel" && !node.hidden) return new DOMRect(12, height - 63 - 48, width - 24, 48);
        if (node.getAttribute("aria-label") === "Back to library") return new DOMRect(8, 6, 44, 44);
        if (node.closest('[data-testid="workspace-header"]') && node.tagName === "H1") return new DOMRect(60, 8, width - 272, 24);
        if (node.closest('[data-testid="workspace-header"]') && node.tagName === "P") return new DOMRect(60, 32, width - 272, 16);
        if (id === "floating-voice-avatar-open") {
          const host = node.closest<HTMLElement>('[data-testid="floating-voice-avatar"]');
          if (host) return new DOMRect(Number.parseFloat(host.style.left), Number.parseFloat(host.style.top),
            Number.parseFloat(host.style.width), Number.parseFloat(host.style.height));
        }
        if (node.matches('nav[aria-label="Workspace actions"]')) return new DOMRect(12, height - 63, width - 24, 59);
        const index = ["mobile-chapters", "mobile-search", "mobile-agent", "mobile-more"].indexOf(id ?? "");
        if (index >= 0) return new DOMRect(16 + index * ((width - 32) / 4), height - 56, (width - 44) / 4, 44);
      }
      if (id === "workspace-header") return new DOMRect(0, 0, width, 56);
      // Model the trailing hamburger, actual header mic/adjacent reserved avatar slot,
      // and separate save status as distinct controls on the same top line.
      if (id === "mobile-workspace-menu") return new DOMRect(width - 240, 6, 44, 44);
      if (id === "workspace-voice-rail") return new DOMRect(width - 188, 2, 100, 52);
      if (id === "workspace-dictation-target" || node.getAttribute("aria-label") === "Start dictation") return new DOMRect(width - 188, 6, 44, 44);
      if (id === "workspace-ambient-avatar-slot") return new DOMRect(width - 140, 2, 52, 52);
      if (id === "save-status") return provisionalOnly && blockProvisionalAvatar ?
        new DOMRect(width - 140, 6, 118, 44) : new DOMRect(width - 80, 6, 70, 44);
      if (id === "landscape-test-critical" || node.id === "landscape-test-retained-card" || node.id === "landscape-test-modal")
        return new DOMRect(12, 56, width - 24, height - 76);
      if (id === "landscape-test-segment")
        return new DOMRect(12, 56 + Math.floor((height - 76) / 2) - 10, width - 24, 20);
      if (id === "landscape-test-preferred") {
        preferredObstacleReads++;
        return preferredObstacle === "left" ? new DOMRect(20, 56, 24, height - 76) : new DOMRect(20, 0, 24, 44);
      }
      // A separately opted-in synthetic journey models the actual More modal
      // and its actual Reading action, not a manufactured route receipt.
      if (shortReadingOnly || provisionalOnly) {
        if (id === "short-reading-return-obstacle" && shortReadingReturnObstacle) return shortReadingReturnObstacle;
        const more = node.closest<HTMLElement>('[data-more-menu-epoch]');
        if (more) {
          if (node === more) return new DOMRect(24, 16, width - 48, height - 32);
          if (node.classList.contains("thin-scroll")) return new DOMRect(32, 60, width - 64, height - 92);
          if (id === "more-reading-actions" || id === "more-provisional-navigation") return new DOMRect(40, 116, width - 80, 44);
          if (node.getAttribute("aria-label") === "Close") return new DOMRect(width - 80, 20, 44, 44);
        }
      }
      const menu = node.closest<HTMLElement>('[data-testid="landscape-workspace-menu"]');
      if (menu) {
        const x = Number.parseFloat(menu.style.left) + paintedMenuOffset, y = Number.parseFloat(menu.style.top);
        const w = Number.parseFloat(menu.style.width), h = Number.parseFloat(menu.style.height);
        if (node === menu) {
          // Exercise an actual event at the first read of the newly committed frame,
          // while the former paint proof has been revoked and before requalification.
          const interaction = pendingPaintInteraction;
          if (interaction && h === interaction.height) {
            pendingPaintInteraction = null;
            interaction.run(menu);
          }
          return new DOMRect(x, y, w, h);
        }
        const provisional = menu.getAttribute("data-landscape-provisional") === "true";
        if (provisional && node.getAttribute("data-slot") === "dialog-heading-row") return new DOMRect(x + 12, y + 12, w - 24, 44);
        if (provisional && node.getAttribute("data-slot") === "dialog-title") return new DOMRect(x + 12, y + 16, 150, 22);
        if (node.getAttribute("data-slot") === "dialog-scroll-body")
          return provisional ? new DOMRect(x + 12, y + 64, w - 24, h - 76) : new DOMRect(x + 8, y + 48, w - 16, h - 56);
        if (provisional && node.hasAttribute("data-provisional-label") && node.parentElement) {
          const box = fixtureRect(node.parentElement);
          return new DOMRect(box.left + 5, box.top + 14, box.width - 10, 16);
        }
        const index = ["landscape-menu-chapters", "landscape-menu-search", "landscape-menu-agent", "landscape-menu-more"].indexOf(id ?? "");
        if (index >= 0) {
          if (provisional) return new DOMRect(x + 12 + index * 65, y + 64, 61, 44);
          const cellWidth = (w - 20) / 2;
          const cellX = x + 8 + (index % 2) * (cellWidth + 4);
          const cellY = clippedMenuMore && index === 3 ? height - 20 : y + 48 + Math.floor(index / 2) * 52;
          return new DOMRect(cellX, cellY, cellWidth, 48);
        }
        if (node.getAttribute("aria-label") === "Close") return new DOMRect(x + w - (provisional ? 56 : 52), y + (provisional ? 12 : 4), 44, 44);
      }
      return new DOMRect(0, 0, 0, 0);
    };
    override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return fixtureRect(this); } });
    override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
      const box = fixtureRect(this); return box.width > 0 && box.height > 0 ? [box] : [];
    } });
    override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) {
      const box = fixtureRect(this);
      return clippedProvisionalLabel && this.hasAttribute("data-provisional-label") ? box.width - 2 : box.width;
    } });
    override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return fixtureRect(this).height; } });
    override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
    override(HTMLElement.prototype, "clientTop", { get: () => 0 });
    if (provisionalOnly) {
      // Track only the actual bounded admission callback; unrelated Avatar,
      // editor, and Radix RAF work continues through the real scheduler.
      const nativeRaf = window.requestAnimationFrame.bind(window);
      const nativeCancel = window.cancelAnimationFrame.bind(window);
      override(window, "requestAnimationFrame", { value: (callback: FrameRequestCallback) => {
        if (!holdPreviewAdmission || callback.name !== "observeAdmission") return nativeRaf(callback);
        if (pendingAdmissionFrame.current) throw new Error("Unexpected second held preview observation");
        const id = nativeRaf(() => {});
        pendingAdmissionFrame.current = { id, callback };
        return id;
      } });
      override(window, "cancelAnimationFrame", { value: (id: number) => {
        if (pendingAdmissionFrame.current?.id === id) previewAdmissionCancelled = true;
        nativeCancel(id);
      } });
      // The mounted model supplies actual clipping axes for its modeled layout.
      // HappyDOM does not evaluate Tailwind CSS; the real browser remains the gate.
      const nativeComputed = window.getComputedStyle.bind(window);
      override(window, "getComputedStyle", { value: (node: Element, pseudo?: string | null) => {
        const style = nativeComputed(node, pseudo);
        return new Proxy(style, { get(target, key) {
          const countTarget = countReturnOnly ? document.querySelector('[data-testid="workspace-chapter-counts-target"]') : null;
          if (countTarget && (node === countTarget || node.contains(countTarget))) {
            if (key === "display") return "block";
            if (key === "visibility") return "visible";
            if (key === "opacity") return "1";
            if (["transform", "scale", "rotate", "translate", "clipPath", "maskImage"].includes(String(key))) return "none";
            if (["paddingLeft", "paddingRight", "paddingTop", "paddingBottom"].includes(String(key))) return "0px";
            if (key === "overflow" || key === "overflowX" || key === "overflowY") return node === countTarget ? "hidden" : "visible";
          }
          if (key === "overflow" || key === "overflowX" || key === "overflowY") {
            if (node instanceof HTMLElement && (node.getAttribute("data-testid") === "landscape-workspace-menu" ||
                node.getAttribute("data-slot") === "dialog-scroll-body" ||
                clippedProvisionalLabel && node.hasAttribute("data-provisional-label"))) return "hidden";
            return Reflect.get(target, key, target) || target.overflow || "visible";
          }
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        } });
      } });
      const nativeRange = document.createRange.bind(document);
      override(document, "createRange", { value: () => {
        const range = nativeRange();
        const original = range.getClientRects?.bind(range);
        Object.defineProperty(range, "getClientRects", { configurable: true, value: () => {
          const node = range.startContainer;
          const countTarget = countReturnOnly ? document.querySelector('[data-testid="workspace-chapter-counts-target"]') : null;
          if (countTarget && (range.commonAncestorContainer === countTarget || countTarget.contains(range.commonAncestorContainer)))
            return [new DOMRect(60, 33, 100, 14)];
          if (node instanceof HTMLElement && (node.hasAttribute("data-provisional-label") || node.getAttribute("data-slot") === "dialog-title")) {
            const box = fixtureRect(node);
            // Model multiple client rects even though the single-line style is
            // requested: it must not waive the actual complete Range proof.
            if (fragmentedProvisionalTitle && node.getAttribute("data-slot") === "dialog-title")
              return [new DOMRect(box.left, box.top, box.width / 2, box.height),
                new DOMRect(box.left + box.width / 2, box.top, box.width / 2, box.height)];
            return [box];
          }
          return original ? original() : [];
        } });
        return range;
      } });
    }
    const provisionalHeaderHits = (x: number, y: number): HTMLElement[] => {
      const root = document.getElementById("root");
      const header = root?.querySelector<HTMLElement>('[data-testid="workspace-header"]');
      if (!root || !header || document.querySelector('[data-more-menu-epoch][data-state="open"]')) return [];
      const avatar = document.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
      const controls = [...header.querySelectorAll<HTMLElement>("button,[role=status],h1,p")];
      const slot = header.querySelector<HTMLElement>('[data-testid="workspace-ambient-avatar-slot"]');
      return [avatar, ...controls, slot, header, root].filter((node): node is HTMLElement => {
        if (!node) return false;
        const box = fixtureRect(node);
        return box.width > 0 && box.height > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
      });
    };
    if (provisionalOnly) override(document, "elementsFromPoint", { value: provisionalHeaderHits });
    override(document, "elementFromPoint", { value: (x: number, y: number) => {
      const menu = document.querySelector<HTMLElement>('[data-testid="landscape-workspace-menu"]');
      const nodes = menu ? [...menu.querySelectorAll<HTMLElement>(provisionalOnly ? 'button,[data-slot="dialog-title"]' : "button"), menu] : [];
      const hit = nodes.find(node => {
        const box = fixtureRect(node);
        return box.width > 0 && box.height > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
      });
      if (coveredProvisionalLabel && hit?.getAttribute("data-testid") === "landscape-menu-chapters") {
        const label = hit.querySelector<HTMLElement>("[data-provisional-label]");
        if (label) {
          const box = fixtureRect(label);
          if (x === box.left + 1 && y === box.top + 1) return document.getElementById("root");
        }
      }
      if (coveredMenuMore && hit?.getAttribute("data-testid") === "landscape-menu-more") return document.getElementById("root");
      if (hit) return hit;
      if ((shortReadingOnly || provisionalOnly) && !menu) {
        const more = document.querySelector<HTMLElement>('[data-more-menu-epoch][data-state="open"]');
        const actual = more ? [...more.querySelectorAll<HTMLElement>("button"), more] :
          [...document.querySelectorAll<HTMLElement>('button[data-testid="mobile-workspace-menu"]')];
        const exposed = actual.find(node => {
          const box = fixtureRect(node);
          return box.width > 0 && box.height > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
        });
        if (exposed) return exposed;
      }
      if (provisionalOnly) {
        const headerHit = provisionalHeaderHits(x, y)[0];
        if (headerHit && headerHit !== document.getElementById("root")) return headerHit;
        const nodes = [...document.querySelectorAll<HTMLElement>('nav[aria-label="Workspace actions"] button,button[aria-label="Start dictation"]')];
        const hit = nodes.find(node => {
          const box = fixtureRect(node);
          return box.width > 0 && box.height > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
        });
        if (hit) return hit;
      }
      return document.getElementById("root");
    } });
    override(window, "innerWidth", { get: () => width });
    override(window, "innerHeight", { get: () => height });
    override(window, "visualViewport", { value: { get width() { return width; }, get height() { return visualHeight; },
      get scale() { return viewportScale; }, offsetLeft: 0, offsetTop: 0, addEventListener: () => {}, removeEventListener: () => {} } });
    override(window, "ResizeObserver", { value: class { observe() {} disconnect() {} unobserve() {} } });
    const portrait = () => {
      width = 393; height = 852; visualHeight = 852; shortLandscapeMatches = false; mediaMatches = false;
      for (const fn of landscapeListeners) fn();
      for (const fn of mediaListeners) fn();
      window.dispatchEvent(new Event("resize"));
    };
    const landscape = () => {
      width = landscapeWidth; height = landscapeHeight; visualHeight = landscapeHeight; shortLandscapeMatches = true; mediaMatches = width >= 700;
      for (const fn of landscapeListeners) fn();
      for (const fn of mediaListeners) fn();
      window.dispatchEvent(new Event("resize"));
    };
    let editor: HTMLTextAreaElement | null = null;
    let originalBody = "";
    let settleMicRequest: ((result: Awaited<ReturnType<typeof window.studio.voice.settings>>) => void) | undefined;
    const micRefused = { ok: false, error: { code: "invalid", message: "Synthetic local microphone unavailable" } } as const;
    try {
      const view = renderWorkspace({ onNotice: notice }, child => React.createElement("div", {
        id: "root", style: { padding: "0px", "--touch-target": "44px", "--space-1": "4px", ...(provisionalOnly ? { "--space-2": "8px" } : {}) } as React.CSSProperties
      }, child));
      await openBook(view);
      editor = view.getByTestId("manuscript-text") as HTMLTextAreaElement;
      originalBody = editor.value;
      const mic = view.getByRole("button", { name: "Start dictation" });
      if (ultraCountOnly) {
        await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe(provisionalOnly ? "floating-avatar" : "launcher"));
        await testing.act(async () => landscape());
        const target = await view.findByTestId("workspace-chapter-counts-target");
        const group = view.getByTestId("workspace-chapter-summary");
        if (countReturnOnly) {
          const meta = view.getByTestId("manuscript-editor").querySelector(".manuscript-meta");
          if (!meta) throw new Error("Expected current manuscript metadata");
          const nav = view.getByRole("navigation", { name: "Workspace actions" });
          const qualified = async () => {
            await testing.waitFor(() => expect(meta.getAttribute("data-ultrashort-count-fit")).toBe("qualified"));
            expect(view.getByTestId("workspace-chapter-counts-target") === target).toBe(true);
            expect(target.textContent).toMatch(/^Chapter 1 · \d+ words?$/);
            expect(view.queryByTestId("manuscript-chapter-counts") === null).toBe(true);
            expect(meta.classList.contains("manuscript-meta--counts-portaled")).toBe(true);
          };
          const fallback = () => {
            expect(target.textContent).toBe("");
            expect(view.getByTestId("workspace-chapter-summary-fallback").textContent).toBe("3 chapters · 6 words");
            expect(view.getByTestId("manuscript-chapter-counts")).toBeTruthy();
            expect(meta.classList.contains("manuscript-meta--counts-portaled")).toBe(false);
          };
          const sameOwner = () => {
            expect(view.getByTestId("manuscript-text") === editor).toBe(true);
            expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
            expect(view.getByRole("navigation", { name: "Workspace actions" }) === nav).toBe(true);
            expect(view.getByTestId("workspace-chapter-summary") === group).toBe(true);
            expect(editor?.value).toBe(originalBody);
          };
          await qualified();
          const chapters = testing.within(nav).getByRole("button", { name: "Chapters" });
          testing.fireEvent.click(chapters);
          const panel = await view.findByRole("dialog", { name: "Chapters" });
          await testing.waitFor(() => expect(meta.getAttribute("data-ultrashort-count-fit")).toBe("pending"));
          fallback();
          testing.fireEvent.click(testing.within(testing.within(panel).getByTestId("chapter-rail")).getByRole("button", { name: "Close chapters" }));
          await testing.waitFor(() => expect(panel.isConnected).toBe(false));
          await qualified();
          sameOwner();

          const agent = testing.within(nav).getByRole("button", { name: "Agent" });
          testing.fireEvent.click(agent);
          const chat = await view.findByTestId("chat-panel");
          await testing.waitFor(() => expect(meta.getAttribute("data-ultrashort-count-fit")).toBe("pending"));
          fallback();
          testing.fireEvent.click(testing.within(chat).getByRole("button", { name: "Close the writing agent" }));
          await testing.waitFor(() => expect(chat.isConnected).toBe(false));
          await qualified();
          sameOwner();

          // A real foreign corner remains physically present after an owned
          // panel closes. Its full rectangle must still block the new probe.
          testing.fireEvent.click(agent);
          const nextChat = await view.findByTestId("chat-panel");
          await testing.waitFor(() => expect(meta.getAttribute("data-ultrashort-count-fit")).toBe("pending"));
          const foreign = document.createElement("button");
          foreign.dataset.testid = "count-return-foreign";
          foreign.textContent = "Foreign control";
          try {
            await testing.act(async () => { document.body.append(foreign); });
            testing.fireEvent.click(testing.within(nextChat).getByRole("button", { name: "Close the writing agent" }));
            await testing.waitFor(() => expect(nextChat.isConnected).toBe(false));
            await testing.waitFor(() => expect(meta.getAttribute("data-ultrashort-count-fit")).toBe("refused"));
            expect(foreign.isConnected).toBe(true);
            fallback();
            sameOwner();
          } finally { foreign.remove(); }
          expect(starts).not.toHaveBeenCalled();
          expect(checkedBlurSave).not.toHaveBeenCalled();
          return;
        }
        // This fixture deliberately provides no physical count Range fit. The
        // actual ultrashort Workspace must keep ordinary navigation and inline counts.
        await testing.waitFor(() => expect(view.getByTestId("manuscript-editor").querySelector(".manuscript-meta")?.getAttribute("data-ultrashort-count-fit")).toBe("refused"));
        expect(target.textContent).toBe("");
        expect(group.classList.contains("workspace-ultrashort-counts-probe")).toBe(true);
        expect(group.getAttribute("aria-label")).toBe("Saved book total: 3 chapters · 6 words");
        expect(view.getByTestId("workspace-chapter-summary-fallback").textContent).toBe("3 chapters · 6 words");
        expect(view.getByTestId("manuscript-chapter-counts")).toBeTruthy();
        expect(view.queryByTestId("mobile-workspace-menu") === null).toBe(true);
        const nav = view.getByRole("navigation", { name: "Workspace actions" });
        for (const label of ["Chapters", "Search", "Agent", "More"])
          expect(testing.within(nav).getByRole("button", { name: label })).toBeTruthy();
        expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
        expect(view.getByTestId("manuscript-text") === editor).toBe(true);
        expect(editor.value).toBe(originalBody);
        expect(starts).not.toHaveBeenCalled();
        expect(checkedBlurSave).not.toHaveBeenCalled();
        if (!provisionalOnly) return;
        const ordinary = ["Chapters", "Search", "Agent", "More"].map(label => testing.within(nav).getByRole("button", { name: label }));
        const ordinaryMore = ordinary[3]!;
        const workspace = view.getByTestId("workspace-view");
        const panel = view.getByTestId("ambient-panel");
        const readAvatar = async () => {
          await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
          expect(panel.hidden).toBe(true);
          const anchorBox = panel.getBoundingClientRect();
          expect(panel.getClientRects().length === 0 && anchorBox.width === 0 && anchorBox.height === 0 &&
            panel.clientWidth === 0 && panel.clientHeight === 0).toBe(true);
          const avatar = view.getByTestId("floating-voice-avatar-open");
          const box = avatar.getBoundingClientRect(), micBox = mic.getBoundingClientRect();
          expect(box.width === 44 && box.height === 44 && box.left - micBox.right === 8 && box.top === micBox.top).toBe(true);
          expect(document.elementFromPoint(box.left + 22, box.top + 22) === avatar).toBe(true);
          return avatar;
        };
        await readAvatar();
        const stillOrdinary = () => {
          expect(view.getByRole("navigation", { name: "Workspace actions" }) === nav).toBe(true);
          expect(["Chapters", "Search", "Agent", "More"].every((label, index) =>
            testing.within(nav).getByRole("button", { name: label }) === ordinary[index])).toBe(true);
          expect(view.queryByTestId("mobile-workspace-menu") === null).toBe(true);
          expect(view.getByTestId("manuscript-text") === editor).toBe(true);
          expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
          expect(editor?.value).toBe(originalBody);
        };
        const beginPreview = async (afterClick?: () => void) => {
          stillOrdinary();
          await readAvatar();
          ordinaryMore.focus();
          testing.fireEvent.click(ordinaryMore);
          const more = await view.findByRole("dialog", { name: "More" });
          // Ordinary modal paint may temporarily retire the old avatar; never
          // require its DOM identity to survive the modal accessibility boundary.
          await testing.act(async () => { await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))); });
          const preview = testing.within(more).getByTestId("more-provisional-navigation");
          preview.focus();
          await testing.act(async () => {
            testing.fireEvent.click(preview);
            afterClick?.();
          });
          await testing.waitFor(() => expect(more.isConnected).toBe(false));
        };
        const openPreview = async () => {
          await beginPreview();
          const menu = await view.findByRole("dialog", { name: "Workspace menu" });
          await testing.waitFor(() => expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true"));
          expect(menu.getAttribute("data-landscape-provisional")).toBe("true");
          expect(menu.getBoundingClientRect().width).toBe(280);
          expect(menu.getBoundingClientRect().height).toBe(landscapeHeight - 56 - 63);
          expect(menu.querySelectorAll("button").length).toBe(5);
          const heading = menu.querySelector<HTMLElement>('[data-slot="dialog-heading-row"]');
          if (!heading) throw new Error("Expected actual provisional heading row");
          const headingTitle = testing.within(heading).getByRole("heading", { name: /^Workspace menu$/ });
          expect(headingTitle.getAttribute("data-slot")).toBe("dialog-title");
          expect(menu.classList.contains("[&_[data-slot=dialog-title]]:whitespace-nowrap")).toBe(true);
          expect(menu.classList.contains("[&_[data-slot=dialog-title]]:text-(length:--text-headline-size)")).toBe(true);
          expect(menu.classList.contains("[&_[data-slot=dialog-title]]:leading-[var(--text-headline-leading)]")).toBe(true);
          const headingBox = heading.getBoundingClientRect();
          const closeBox = testing.within(menu).getByRole("button", { name: "Close" }).getBoundingClientRect();
          expect(closeBox.right).toBe(headingBox.right);
          expect(closeBox.top === headingBox.top && closeBox.bottom === headingBox.bottom).toBe(true);
          for (const label of ["Chapters", "Search", "Agent", "More", "Close"]) {
            const control = testing.within(menu).getByRole("button", { name: label });
            expect(control.getBoundingClientRect().width >= 44 && control.getBoundingClientRect().height >= 44).toBe(true);
          }
          stillOrdinary();
          const avatar = await readAvatar();
          // Exercise the existing real observer after Preview mounts, proving
          // continuity of this exact requalified physical avatar, not a new one.
          await testing.act(async () => { await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))); });
          expect(await readAvatar() === avatar).toBe(true);
          expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true");
          return menu;
        };
        const waitPreviewClosed = async (menu: HTMLElement, returnTarget: HTMLElement = ordinaryMore) => {
          await testing.waitFor(() => expect(menu.isConnected).toBe(false));
          await testing.waitFor(() => expect(document.activeElement === returnTarget).toBe(true));
          stillOrdinary();
          await readAvatar();
        };
        // Invalidate the exact captured viewport after accepted Preview but before
        // its deferred ordinary-close handoff, then return to the original numerical
        // viewport. Restore the original physical More
        // despite the refusal, without opening or minting a provisional menu ticket.
        const beforePreviewEpoch = workspace.getAttribute("data-landscape-close-receipt");
        const beforeWarningMain = workspace.querySelector<HTMLElement>("main.workspace-main")?.getBoundingClientRect().height;
        expect(beforeWarningMain).toBe(landscapeHeight - 56 - 63);
        await beginPreview(() => {
          visualHeight -= 1;
          window.dispatchEvent(new Event("resize"));
          visualHeight += 1;
          window.dispatchEvent(new Event("resize"));
        });
        const warning = view.getByTestId("provisional-navigation-status");
        await testing.waitFor(() => expect(document.activeElement === ordinaryMore).toBe(true));
        stillOrdinary();
        expect(workspace.getAttribute("data-landscape-close-receipt")).toBe(beforePreviewEpoch);
        expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true);
        expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
        // The old accepted request must not latch a warning into the new
        // viewport visit, even after numerical ABA and ordinary focus return.
        expect(warning.getAttribute("data-provisional-refusal")).toBeNull();
        expect(warning.getAttribute("data-provisional-target")).toBeNull();
        expect(warning.getAttribute("data-provisional-detail")).toBeNull();
        expect(warning.textContent).toBe("");
        expect(testing.within(ordinaryMore).queryByTestId("provisional-navigation-warning") === null).toBe(true);
        expect(ordinaryMore.hasAttribute("aria-describedby")).toBe(false);
        await readAvatar();
        expect(workspace.querySelector<HTMLElement>("main.workspace-main")?.getBoundingClientRect().height).toBe(beforeWarningMain);
        await testing.act(async () => landscape());

        // The requested single-line style is not evidence that the complete
        // title has one real Range. Refuse an actual two-fragment observation.
        fragmentedProvisionalTitle = true;
        try {
          await beginPreview();
          await testing.waitFor(() => expect(warning.getAttribute("data-provisional-refusal")).toBe("paint-title"));
          expect(warning.getAttribute("data-provisional-target")).toBe("title");
          expect(warning.getAttribute("data-provisional-detail")).toBe("range-count");
          expect(workspace.getAttribute("data-landscape-close-receipt")?.endsWith(":initial-target")).toBe(true);
          await testing.waitFor(() => expect(document.activeElement === ordinaryMore).toBe(true));
          expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true);
          expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
          stillOrdinary();
        } finally { fragmentedProvisionalTitle = false; }
        await readAvatar();

        // A genuine initial-paint refusal uses the same actual mounted label
        // proof. The finite detail identifies this modeled corner obstruction,
        // not an inferred cause for prior browser failures.
        coveredProvisionalLabel = true;
        try {
          await beginPreview();
          await testing.waitFor(() => expect(warning.getAttribute("data-provisional-refusal")).toBe("paint-label"));
          expect(warning.getAttribute("data-provisional-target")).toBe("chapters");
          expect(warning.getAttribute("data-provisional-detail")).toBe("text-hit");
          expect(workspace.getAttribute("data-landscape-close-receipt")?.endsWith(":initial-target")).toBe(true);
          await testing.waitFor(() => expect(document.activeElement === ordinaryMore).toBe(true));
          expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true);
          expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
          stillOrdinary();
        } finally { coveredProvisionalLabel = false; }
        await readAvatar();

        // Keep a real modeled protected status over the previously qualified
        // avatar slot after accepted Preview. While the exact requalification
        // callback is pending, an actual direct click with no preceding pointer,
        // key, or focus change must retire it without swallowing the click.
        const status = view.getByTestId("save-status");
        const beforeDirectClick = workspace.getAttribute("data-landscape-close-receipt");
        try {
          await beginPreview(() => {
            blockProvisionalAvatar = true;
            holdPreviewAdmission = true;
            status.style.setProperty("--fixture-provisional-obstacle", "1");
          });
          await testing.waitFor(() => expect(pendingAdmissionFrame.current !== null).toBe(true));
          const pending = pendingAdmissionFrame.current;
          if (!pending) throw new Error("Expected actual pending preview observation");
          expect(document.activeElement === ordinaryMore).toBe(true);
          expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true);
          expect(view.queryByTestId("floating-voice-avatar-open") === null).toBe(true);
          expect(previewAdmissionCancelled).toBe(false);
          const direct = new MouseEvent("click", { bubbles: true, cancelable: true });
          await testing.act(async () => { nav.dispatchEvent(direct); });
          expect(direct.defaultPrevented).toBe(false);
          expect(previewAdmissionCancelled).toBe(true);
          expect(document.activeElement === ordinaryMore).toBe(true);
          // Model a callback already queued before cancellation. The captured
          // actual function must not publish a ticket or replay the click.
          await testing.act(async () => { pending.callback(window.performance.now()); });
          expect(workspace.getAttribute("data-landscape-close-receipt")).toBe(beforeDirectClick);
          expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true);
          expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
          stillOrdinary();
        } finally {
          holdPreviewAdmission = false;
          if (pendingAdmissionFrame.current) window.cancelAnimationFrame(pendingAdmissionFrame.current.id);
          pendingAdmissionFrame.current = null;
          blockProvisionalAvatar = false;
          status.style.removeProperty("--fixture-provisional-obstacle");
        }
        await readAvatar();

        let menu = await openPreview();
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Close" }));
        await waitPreviewClosed(menu);

        menu = await openPreview();
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Chapters" }));
        const rail = await view.findByRole("dialog", { name: "Chapters" });
        testing.fireEvent.click(testing.within(testing.within(rail).getByTestId("chapter-rail")).getByRole("button", { name: "Close chapters" }));
        await testing.waitFor(() => expect(rail.isConnected).toBe(false));
        await waitPreviewClosed(menu);

        menu = await openPreview();
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Search" }));
        const search = await view.findByRole("dialog", { name: "Search this book" });
        testing.fireEvent.click(testing.within(search).getByRole("button", { name: "Close" }));
        await testing.waitFor(() => expect(search.isConnected).toBe(false));
        await waitPreviewClosed(menu);

        menu = await openPreview();
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Agent" }));
        const chat = await view.findByTestId("chat-panel");
        testing.fireEvent.click(testing.within(chat).getByRole("button", { name: "Close the writing agent" }));
        await testing.waitFor(() => expect(chat.isConnected).toBe(false));
        await waitPreviewClosed(menu, ordinary[2]);

        menu = await openPreview();
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "More" }));
        const more = await view.findByRole("dialog", { name: "More" });
        expect(menu.isConnected).toBe(false);
        testing.fireEvent.click(testing.within(more).getByRole("button", { name: "Close" }));
        await testing.waitFor(() => expect(more.isConnected).toBe(false));
        await waitPreviewClosed(menu);

        menu = await openPreview();
        // Only a label corner fails, not the native target's normal central hit.
        coveredProvisionalLabel = true;
        const priorEpoch = menu.getAttribute("data-landscape-menu-epoch");
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Chapters" }));
        await waitPreviewClosed(menu);
        expect(workspace.getAttribute("data-landscape-close-receipt")).toBe(priorEpoch + ":action-paint");
        expect(warning.getAttribute("data-provisional-refusal")).toBe("action-paint");
        expect(warning.getAttribute("data-provisional-target")).toBe("chapters");
        expect(warning.getAttribute("data-provisional-detail")).toBe("text-hit");
        const message = "Compact navigation could not fit without covering current controls. Use the ordinary workspace actions.";
        expect(warning.textContent).toBe(message);
        expect(warning.getAttribute("role")).toBe("status");
        expect(warning.getAttribute("aria-live")).toBe("polite");
        expect(warning.classList.contains("sr-only")).toBe(true);
        expect(ordinaryMore.getAttribute("aria-describedby")).toBe(warning.id);
        expect(ordinaryMore.getAttribute("title")).toBe(message);
        expect(testing.within(ordinaryMore).getByTestId("provisional-navigation-warning")).toBeTruthy();
        expect(notice.mock.calls.some(([error]) => error instanceof Error && error.message === message)).toBe(false);
        expect(workspace.querySelector<HTMLElement>("main.workspace-main")?.getBoundingClientRect().height).toBe(beforeWarningMain);
        expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
        coveredProvisionalLabel = false;
        // A genuine same-visit refusal is immediate. Reopening ordinary More
        // shows its full text; focused native Dismiss returns to the same modal.
        ordinaryMore.focus();
        testing.fireEvent.click(ordinaryMore);
        const warningMore = await view.findByRole("dialog", { name: "More" });
        expect(testing.within(warningMore).getByTestId("more-provisional-refusal").textContent).toContain(message);
        const dismiss = testing.within(warningMore).getByRole("button", { name: "Dismiss compact navigation warning" });
        const closeWarningMore = testing.within(warningMore).getByRole("button", { name: "Close" });
        dismiss.focus();
        expect(document.activeElement === dismiss).toBe(true);
        testing.fireEvent.click(dismiss);
        await testing.waitFor(() => expect(warning.textContent).toBe(""));
        expect(document.activeElement === closeWarningMore || document.activeElement === warningMore).toBe(true);
        expect(testing.within(ordinaryMore).queryByTestId("provisional-navigation-warning") === null).toBe(true);
        testing.fireEvent.click(closeWarningMore);
        await testing.waitFor(() => expect(warningMore.isConnected).toBe(false));
        await testing.waitFor(() => expect(document.activeElement === ordinaryMore).toBe(true));
        stillOrdinary();
        await readAvatar();

        menu = await openPreview();
        // Whole Range exceeds the modeled label client clip, even though every
        // button hit and the label border box remain unchanged.
        clippedProvisionalLabel = true;
        const clippedEpoch = menu.getAttribute("data-landscape-menu-epoch");
        testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Chapters" }));
        await waitPreviewClosed(menu);
        expect(workspace.getAttribute("data-landscape-close-receipt")).toBe(clippedEpoch + ":action-paint");
        expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
        expect(warning.getAttribute("data-provisional-refusal")).toBe("action-paint");
        expect(warning.getAttribute("data-provisional-target")).toBe("chapters");
        expect(warning.getAttribute("data-provisional-detail")).toBe("ancestor-clip");
        clippedProvisionalLabel = false;
        await testing.act(async () => {
          visualHeight -= 1;
          window.dispatchEvent(new Event("resize"));
          visualHeight += 1;
          window.dispatchEvent(new Event("resize"));
        });
        await testing.waitFor(() => expect(warning.textContent).toBe(""));
        expect(testing.within(ordinaryMore).queryByTestId("provisional-navigation-warning") === null).toBe(true);
        expect(ordinaryMore.hasAttribute("aria-describedby")).toBe(false);
        stillOrdinary();
        await readAvatar();

        menu = await openPreview();
        // A real current accepted destination cannot replay after resize ABA
        // while its exact controlled physical menu is closing.
        const acceptedEpoch = menu.getAttribute("data-landscape-menu-epoch");
        const chapters = testing.within(menu).getByRole("button", { name: "Chapters" });
        chapters.focus();
        await testing.act(async () => {
          testing.fireEvent.click(chapters);
          visualHeight -= 1;
          window.dispatchEvent(new Event("resize"));
          visualHeight += 1;
          window.dispatchEvent(new Event("resize"));
        });
        await waitPreviewClosed(menu);
        expect(workspace.getAttribute("data-landscape-close-receipt")?.startsWith(acceptedEpoch + ":accepted")).toBe(true);
        expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);

        menu = await openPreview();
        await testing.act(async () => {
          visualHeight -= 1;
          window.dispatchEvent(new Event("resize"));
        });
        await waitPreviewClosed(menu);
        expect(view.queryByRole("dialog", { name: "More" }) === null).toBe(true);
        expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
        await testing.act(async () => landscape());

        // A real local VoiceButton enters its pending settings phase without
        // recording or provider work. The preview must not retain idle authority;
        // the original microphone and ordinary navigation remain accessible.
        menu = await openPreview();
        const micSettings = mock(() => new Promise<Awaited<ReturnType<typeof window.studio.voice.settings>>>(resolve => { settleMicRequest = resolve; }));
        Object.assign(window.studio.voice, { settings: micSettings });
        testing.fireEvent.click(mic);
        await testing.waitFor(() => expect(mic.getAttribute("aria-disabled")).toBe("true"));
        expect(micSettings).toHaveBeenCalledTimes(1);
        if (menu.isConnected) testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Chapters" }));
        await testing.waitFor(() => expect(menu.isConnected).toBe(false));
        expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
        stillOrdinary();
        expect(mic.getAttribute("aria-disabled")).toBe("true");
        await testing.act(async () => { settleMicRequest?.(micRefused); });
        await testing.waitFor(() => expect(mic.getAttribute("aria-disabled")).not.toBe("true"));
        await readAvatar();
        expect(starts).not.toHaveBeenCalled();
        expect(checkedBlurSave).not.toHaveBeenCalled();
        return;
      }
      if (shortReadingOnly) {
        // Current actual editor, microphone and Ambient owner survive the whole
        // two-step native route. This model does not assert actual browser pixels.
        const panel = view.getByTestId("ambient-panel");
        await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
        await testing.act(async () => landscape());
        const hamburger = await view.findByTestId("mobile-workspace-menu");
        const countTarget = view.getByTestId("workspace-chapter-counts-target");
        await testing.waitFor(() => expect(countTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
        expect(view.queryByTestId("manuscript-chapter-counts") === null).toBe(true);
        await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
        expect(panel.hasAttribute("hidden")).toBe(false);
        const finiteShortRoute = () => {
          const workspace = view.getByTestId("workspace-view");
          const finite = (name: string) => {
            const value = workspace.getAttribute(name);
            return value && /^[0-9]+:[a-z0-9,\-]{0,2048}$/.test(value) ? value : "none";
          };
          return `route=${finite("data-short-reading-route-receipt")} render=${finite("data-short-reading-render")}`;
        };
        const routeHas = (more: HTMLElement, code: string) => {
          const epoch = more.getAttribute("data-more-menu-epoch");
          const receipt = view.getByTestId("workspace-view").getAttribute("data-short-reading-route-receipt");
          if (!epoch || !/^[1-9][0-9]*$/.test(epoch) || !receipt || !receipt.startsWith(`${epoch}:`)) return false;
          return receipt.slice(epoch.length + 1).split(",").includes(code);
        };
        const closedAndRestored = (more: HTMLElement) =>
          !more.isConnected && view.queryByRole("dialog", { name: "More" }) === null &&
          countTarget.textContent?.match(/^Chapter 1 · \d+ words?$/) &&
          view.queryByTestId("manuscript-chapter-counts") === null &&
          !countTarget.closest('[aria-hidden="true"]') && !mic.closest('[aria-hidden="true"]') &&
          panel.getAttribute("data-ambient-presentation") === "launcher" && !panel.hasAttribute("hidden");
        const waitClosedAndRestored = async (more: HTMLElement, linked: boolean) => {
          await testing.waitFor(() => {
            if (!closedAndRestored(more) || linked && !routeHas(more, "close-no-reading"))
              throw new Error(`Expected actual ordinary close and restored local owner; ${finiteShortRoute()}`);
          }, { onTimeout: error => error });
        };
        const openLinkedMore = async () => {
          hamburger.focus();
          testing.fireEvent.click(hamburger);
          const menu = await view.findByRole("dialog", { name: "Workspace menu" });
          await testing.waitFor(() => expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true"));
          const frame = menu.getBoundingClientRect();
          const action = testing.within(menu).getByTestId("landscape-menu-more");
          action.focus();
          testing.fireEvent.click(action);
          const more = await view.findByRole("dialog", { name: "More" });
          const reading = await testing.waitFor(() => {
            const control = testing.within(more).queryByTestId("more-reading-actions");
            if (!control) throw new Error(`Expected actual current Reading action; ${finiteShortRoute()}`);
            return control;
          }, { container: more, onTimeout: error => error });
          await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("more-fallback"));
          expect(panel.hasAttribute("hidden")).toBe(true);
          // Real mounted Radix modal hides its sibling native control from
          // accessibility. This does not make the lifecycle unknown or Start legal.
          const workspace = view.getByTestId("workspace-view");
          const header = view.getByTestId("workspace-header");
          const micHidden = mic.closest('[aria-hidden="true"]');
          const countHidden = countTarget.closest('[aria-hidden="true"]');
          const liveStatus = workspace.querySelector('[data-testid="manuscript-editor"] [aria-live="polite"]');
          // Radix hideOthers keeps explicit aria-live subtrees and their ancestors.
          // Verify the actual native header targets are hidden by current Radix
          // branches, without assuming both share any particular ancestor.
          expect(!!liveStatus && !liveStatus.closest('[aria-hidden="true"]')).toBe(true);
          expect(workspace.contains(header) && header.contains(mic) && header.contains(countTarget)).toBe(true);
          expect(!!micHidden && micHidden.getAttribute("data-aria-hidden") === "true" &&
            (header.contains(micHidden) || micHidden.contains(header))).toBe(true);
          expect(!!countHidden && countHidden.getAttribute("data-aria-hidden") === "true" &&
            (header.contains(countHidden) || countHidden.contains(header))).toBe(true);
          // The actual count target is hidden by the modal; its exact current
          // portal owner must retire header counts until the ordinary modal closes.
          await testing.waitFor(() => expect(view.getByTestId("manuscript-chapter-counts")).toBeTruthy());
          expect(countTarget.textContent).toBe("");
          expect(view.getByTestId("manuscript-text") === editor).toBe(true);
          expect(view.getByTestId("workspace-dictation-target").querySelector('button[aria-label="Start dictation"]') === mic).toBe(true);
          return { more, reading, frame };
        };
        // Resize after the accepted physical click but before the deferred
        // close handoff: ordinary More may open, but the stale click cannot link.
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        const staleMenu = await view.findByRole("dialog", { name: "Workspace menu" });
        await testing.waitFor(() => expect(staleMenu.getAttribute("data-landscape-menu-qualified")).toBe("true"));
        const staleAction = testing.within(staleMenu).getByTestId("landscape-menu-more");
        await testing.act(async () => {
          testing.fireEvent.click(staleAction);
          visualHeight = height - 1;
          window.dispatchEvent(new Event("resize"));
        });
        const ordinary = await view.findByRole("dialog", { name: "More" });
        expect(testing.within(ordinary).queryByTestId("more-reading-actions") === null).toBe(true);
        expect(panel.hasAttribute("hidden")).toBe(false);
        testing.fireEvent.click(testing.within(ordinary).getByRole("button", { name: "Close" }));
        await waitClosedAndRestored(ordinary, false);
        await testing.act(async () => { visualHeight = height; window.dispatchEvent(new Event("resize")); });
        // An ordinary dismissal cannot manufacture a return or retain a closed shortcut.
        let current = await openLinkedMore();
        const earlierEpoch = current.more.getAttribute("data-more-menu-epoch");
        testing.fireEvent.click(testing.within(current.more).getByRole("button", { name: "Close" }));
        await waitClosedAndRestored(current.more, true);
        await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
        await testing.waitFor(() => expect(countTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
        expect(view.queryByTestId("manuscript-chapter-counts") === null).toBe(true);
        expect(panel.hasAttribute("hidden")).toBe(false);
        expect(view.queryByTestId("ambient-floating-conversation-fallback") === null).toBe(true);
        current = await openLinkedMore();
        expect(current.more.getAttribute("data-more-menu-epoch")).not.toBe(earlierEpoch);
        // A changed actual viewport retires the linked route before a stale action.
        await testing.act(async () => {
          visualHeight = height - 1;
          window.dispatchEvent(new Event("resize"));
        });
        await testing.waitFor(() => expect(panel.hasAttribute("hidden")).toBe(false));
        if (current.reading.isConnected) testing.fireEvent.click(current.reading);
        expect(view.queryByTestId("ambient-floating-conversation-fallback") === null).toBe(true);
        testing.fireEvent.click(testing.within(current.more).getByRole("button", { name: "Close" }));
        await waitClosedAndRestored(current.more, true);
        await testing.act(async () => { visualHeight = height; window.dispatchEvent(new Event("resize")); });
        current = await openLinkedMore();
        // A new genuinely occupied prior frame after accepted Reading cannot
        // authorize return merely because the opposite manuscript segment fits.
        const main = view.getByTestId("workspace-view").querySelector("main.workspace-main");
        if (!main) throw new Error("Missing actual manuscript area");
        const obstacle = document.createElement("p");
        obstacle.dataset.testid = "short-reading-return-obstacle";
        obstacle.setAttribute("role", "alert");
        obstacle.textContent = "Synthetic current frame obstruction";
        shortReadingReturnObstacle = new DOMRect(current.frame.x + 4, current.frame.y + 4, 24, current.frame.height - 8);
        try {
          current.reading.focus();
          await testing.act(async () => {
            testing.fireEvent.click(current.reading);
            main.append(obstacle);
          });
          await testing.waitFor(() => expect(!current.more.isConnected && view.queryByRole("dialog", { name: "More" }) === null).toBe(true));
          // Local visibility can return before the ordinary close callback's
          // final frame check. Keep the obstacle until that exact epoch refused.
          await testing.waitFor(() => {
            const frameRefused = routeHas(current.more, "read-frame-ready-preferred-obstacle-alternate") ||
              routeHas(current.more, "read-frame-ready-preferred-invalid-alternate");
            if (!closedAndRestored(current.more) || !obstacle.isConnected ||
                !routeHas(current.more, "reading-accepted") || !frameRefused ||
                !routeHas(current.more, "return-link") || routeHas(current.more, "return-opened"))
              throw new Error(`Expected accepted Reading return refused by current frame; ${finiteShortRoute()}`);
          }, { onTimeout: error => error });
          expect(panel.hasAttribute("hidden")).toBe(false);
          expect(view.queryByTestId("ambient-floating-conversation-fallback") === null).toBe(true);
        } finally {
          obstacle.remove();
          shortReadingReturnObstacle = null;
        }
        current = await openLinkedMore();
        // The accepted own More teardown is not a license to ignore a different
        // actual dialog. A current foreign physical obstacle must still refuse.
        const foreign = document.createElement("div");
        foreign.id = "landscape-test-modal";
        foreign.setAttribute("role", "dialog");
        foreign.setAttribute("aria-label", "Synthetic concurrent dialog");
        try {
          current.reading.focus();
          await testing.act(async () => {
            testing.fireEvent.click(current.reading);
            document.body.append(foreign);
          });
          await testing.waitFor(() => expect(!current.more.isConnected && view.queryByRole("dialog", { name: "More" }) === null).toBe(true));
          // Do not remove a real competing dialog until the accepted same-epoch
          // ordinary return actually observed that refusal.
          await testing.waitFor(() => {
            const refused = routeHas(current.more, "read-frame-ready-foreign-dialog-unchecked") &&
              routeHas(current.more, "return-link") || routeHas(current.more, "return-dialog");
            if (!closedAndRestored(current.more) || !foreign.isConnected ||
                !routeHas(current.more, "reading-accepted") || !refused || routeHas(current.more, "return-opened"))
              throw new Error(`Expected accepted Reading return refused by competing dialog; ${finiteShortRoute()}`);
          }, { onTimeout: error => error });
          expect(panel.hasAttribute("hidden")).toBe(false);
          expect(view.queryByTestId("ambient-floating-conversation-fallback") === null).toBe(true);
          expect(foreign.isConnected).toBe(true);
        } finally {
          foreign.remove();
        }
        current = await openLinkedMore();
        current.reading.focus();
        testing.fireEvent.click(current.reading);
        await testing.waitFor(() => expect(!current.more.isConnected && view.queryByRole("dialog", { name: "More" }) === null).toBe(true));
        await testing.waitFor(() => {
          if (panel.getAttribute("data-ambient-presentation") !== "floating-conversation-fallback")
            throw new Error(`Expected actual floating-conversation-fallback; ${finiteShortRoute()}`);
        }, { onTimeout: error => error });
        expect(view.getByTestId("ambient-floating-conversation-fallback").textContent).toContain("No checked floating slot is available.");
        expect(view.getByTestId("ambient-panel") === panel).toBe(true);
        expect(view.getByTestId("manuscript-text") === editor).toBe(true);
        await testing.waitFor(() => expect(countTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
        expect(view.queryByTestId("manuscript-chapter-counts") === null).toBe(true);
        expect(editor.value).toBe(originalBody);
        expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
        expect(starts).not.toHaveBeenCalled();
        expect(titleUpdate).not.toHaveBeenCalled();
        expect(checkedBlurSave).not.toHaveBeenCalled();
        expect(writes.create).not.toHaveBeenCalled();
        expect(writes.move).not.toHaveBeenCalled();
        expect(writes.delete).not.toHaveBeenCalled();
        return;
      }
      const title = view.getByRole("textbox", { name: "Chapter title" }) as HTMLInputElement;
      title.focus();
      testing.fireEvent.change(title, { target: { value: changedTitle } });
      expect(titleUpdate).not.toHaveBeenCalled();
      editor.focus();
      testing.fireEvent.click(editor);
      await testing.waitFor(() => expect(titleUpdate).toHaveBeenCalledTimes(1));
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(view.getByRole("textbox", { name: "Chapter title" }) === title).toBe(true);
      expect(title.value).toBe(changedTitle);
      // Model a height-only keyboard contraction, even with a misleading orientation
      // media signal. This is browser fixture evidence, not a native keyboard receipt.
      visualHeight = 300;
      shortLandscapeMatches = true;
      await testing.act(async () => {
        for (const fn of landscapeListeners) fn();
        window.dispatchEvent(new Event("resize"));
      });
      expect(view.queryByTestId("mobile-workspace-menu")).toBeNull();
      expect(view.getByRole("navigation", { name: "Workspace actions" })).toBeTruthy();
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(document.activeElement === editor || editor.contains(document.activeElement)).toBe(true);
      visualHeight = 852;
      shortLandscapeMatches = false;
      await testing.act(async () => { for (const fn of landscapeListeners) fn(); window.dispatchEvent(new Event("resize")); });
      const dirty = originalBody + "Synthetic unsaved landscape words.\n";
      expectedDirtyBody = dirty;
      expect(holdLandscapeEditorChange(() => testing.fireEvent.change(editor!, { target: { value: dirty } }), held)).toEqual([300, 700]);
      expect(editor.value).toBe(dirty);
      editor.selectionStart = 3;
      editor.selectionEnd = 3;
      expect(view.queryByTestId("mobile-workspace-menu")).toBeNull();
      expect(view.getByRole("navigation", { name: "Workspace actions" })).toBeTruthy();
      // Unsupported geometry is a real fallback, not a dead hamburger that hides existing routes.
      viewportScale = 2;
      await testing.act(async () => landscape());
      expect(view.queryByTestId("mobile-workspace-menu")).toBeNull();
      expect(view.getByRole("navigation", { name: "Workspace actions", hidden: true })).toBeTruthy();
      expect(view.getByTestId("workspace-tool-strip").hasAttribute("hidden")).toBe(false);
      viewportScale = 1;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      const tallHamburger = await view.findByTestId("mobile-workspace-menu");
      // An actual current short layout loses its basic frame, not just a protected segment.
      // The ordinary routes return without replacing the writing or microphone owner.
      await testing.act(async () => {
        height = 240;
        visualHeight = 240;
        window.dispatchEvent(new Event("resize"));
      });
      await testing.waitFor(() => expect(tallHamburger.isConnected).toBe(false));
      expect(view.queryByTestId("mobile-workspace-menu")).toBeNull();
      expect(view.getByRole("navigation", { name: "Workspace actions", hidden: true })).toBeTruthy();
      expect(view.getByTestId("workspace-tool-strip").hasAttribute("hidden")).toBe(false);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
      await testing.act(async () => {
        height = landscapeHeight;
        visualHeight = landscapeHeight;
        window.dispatchEvent(new Event("resize"));
      });
      const hamburger = await view.findByTestId("mobile-workspace-menu");
      expect(hamburger === tallHamburger).toBe(false);
      expectUnifiedWorkspaceHeader(view, true);
      const liveCounts = view.getByTestId("workspace-chapter-counts-target");
      expect(liveCounts.textContent).toBe(`Chapter 1 · ${countWords(dirty)} words`);
      expect(countWords(dirty)).toBeGreaterThan(countWords(originalBody));
      expect(view.getByTestId("manuscript-editor").querySelector(".manuscript-voice-inline-visible")).toBeNull();
      expect(view.getByTestId("manuscript-editor").querySelector(".manuscript-replace-control")).toBeNull();
      expect(hamburger.classList.contains("min-h-11")).toBe(true);
      expect(hamburger.classList.contains("min-w-11")).toBe(true);
      expect(view.queryByRole("navigation", { name: "Workspace actions" })).toBeNull();
      expect(view.getByTestId("workspace-tool-strip").hasAttribute("hidden")).toBe(true);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
      const openMenu = async () => {
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        const menu = await view.findByRole("dialog", { name: "Workspace menu" });
        await testing.waitFor(() => expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true"));
        expect(hamburger.getAttribute("aria-expanded")).toBe("true");
        const epoch = menu.getAttribute("data-landscape-menu-epoch");
        expect(epoch).toMatch(/^[1-9][0-9]*$/);
        expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(epoch + ":open");
        for (const action of ["chapters", "search", "agent", "more"]) {
          const button = testing.within(menu).getByTestId("landscape-menu-" + action);
          expect(button.classList.contains("min-h-11")).toBe(true);
          expect(button.classList.contains("min-w-11")).toBe(true);
          expect(button.parentElement?.classList.contains("grid-cols-2")).toBe(true);
          const rect = button.getBoundingClientRect();
          expect(rect.width >= 44 && rect.height >= 44 && rect.bottom <= height).toBe(true);
          expect(button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true);
        }
        return menu;
      };
      const checkPreferredFrame = async (main: Element) => {
        // An initial protected obstacle excludes the left slot. When it leaves the
        // manuscript area, the newly ranked best slot is left, but the current right
        // frame remains safe. The physical menu and all its native targets must stay.
        const preferenceObstacle = document.createElement("p");
        preferenceObstacle.setAttribute("role", "alert");
        preferenceObstacle.dataset.testid = "landscape-test-preferred";
        preferenceObstacle.textContent = "Synthetic protected layout marker";
        preferredObstacle = "left";
        main.append(preferenceObstacle);
        const measurePreferredChange = async (mode: "left" | "clear") => {
          const previousReads = preferredObstacleReads;
          await testing.act(async () => {
            preferredObstacle = mode;
            preferenceObstacle.style.setProperty("--synthetic-obstacle-mode", mode);
            window.dispatchEvent(new Event("resize"));
            await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
          });
          expect(preferredObstacleReads > previousReads).toBe(true);
        };
        try {
          const before = notice.mock.calls.length;
          const retainedMenu = await openMenu();
          const retainedEpoch = retainedMenu.getAttribute("data-landscape-menu-epoch");
          const retainedBox = retainedMenu.getBoundingClientRect();
          const retainedActions = ["chapters", "search", "agent", "more"].map(action =>
            testing.within(retainedMenu).getByTestId("landscape-menu-" + action));
          const retainedMore = testing.within(retainedMenu).getByTestId("landscape-menu-more");
          expect(retainedBox.x).toBe(width - 12 - 280);
          await measurePreferredChange("clear");
          expect(view.queryByRole("dialog", { name: "Workspace menu" }) === retainedMenu).toBe(true);
          expect(retainedMenu.isConnected && retainedMore.isConnected).toBe(true);
          expect(retainedMenu.getAttribute("data-landscape-menu-qualified")).toBe("true");
          expect(retainedMenu.getAttribute("data-landscape-menu-epoch")).toBe(retainedEpoch);
          expect(retainedMenu.getBoundingClientRect().x).toBe(retainedBox.x);
          expect(retainedMenu.getBoundingClientRect().y).toBe(retainedBox.y);
          expect(retainedMenu.getBoundingClientRect().width).toBe(retainedBox.width);
          expect(retainedMenu.getBoundingClientRect().height).toBe(retainedBox.height);
          for (const [index, action] of ["chapters", "search", "agent", "more"].entries()) {
            const button = testing.within(retainedMenu).getByTestId("landscape-menu-" + action);
            expect(button === retainedActions[index]).toBe(true);
            const rect = button.getBoundingClientRect();
            expect(rect.width >= 44 && rect.height >= 44 && rect.bottom <= height).toBe(true);
            expect(button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true);
          }
          expect(notice.mock.calls.length).toBe(before);
          testing.fireEvent.click(retainedMore);
          const retainedDestination = await view.findByRole("dialog", { name: "More" });
          testing.fireEvent.click(testing.within(retainedDestination).getByRole("button", { name: "Close" }));
          await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));

          // A newly opened left frame actually intersects the same moved obstacle;
          // even though a right slot exists, it is not authority to retain this frame.
          const unsafeMenu = await openMenu();
          const unsafeEpoch = unsafeMenu.getAttribute("data-landscape-menu-epoch");
          expect(unsafeMenu.getBoundingClientRect().x).toBe(12);
          const noticesBeforeLoss = notice.mock.calls.length;
          await measurePreferredChange("left");
          await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null ? "preferred-nosafe-absent" : "preferred-nosafe-present").toBe("preferred-nosafe-absent"));
          expect(unsafeMenu.isConnected).toBe(false);
          expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(unsafeEpoch + ":refresh-frame");
          expect(notice.mock.calls.slice(noticesBeforeLoss).some(([error]) =>
            error instanceof Error && error.message.includes("no longer fits"))).toBe(true);
          expect(view.queryByRole("dialog", { name: "More" }) === null).toBe(true);
          await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));
          expect(view.getByTestId("manuscript-text") === editor).toBe(true);
          expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
        } finally {
          preferredObstacle = "clear";
          preferenceObstacle.remove();
        }
      };
      const checkAlternateFrame = async (main: Element) => {
        const settleInset = async (inset: number) => {
          await testing.act(async () => {
            mainInset = inset;
            window.dispatchEvent(new Event("resize"));
            await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
          });
        };
        const noDestination = () => {
          expect(view.queryByRole("dialog", { name: "More" }) === null).toBe(true);
          expect(view.queryByRole("dialog", { name: "Chapters" }) === null).toBe(true);
          expect(view.getByTestId("manuscript-text") === editor).toBe(true);
          expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
        };
        const verifyAdjusted = async (menu: HTMLElement, original: DOMRect, epoch: string | null,
          focus: Element | null, targets: readonly HTMLElement[]) => {
          await testing.waitFor(() => {
            expect(view.queryByRole("dialog", { name: "Workspace menu" }) === menu).toBe(true);
            expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true");
            expect(menu.getBoundingClientRect().height).toBe(original.height - 20);
          });
          expect(menu.getAttribute("data-landscape-menu-epoch")).toBe(epoch);
          expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(epoch + ":open");
          expect(document.activeElement === focus).toBe(true);
          const current = [testing.within(menu).getByRole("button", { name: "Close" }),
            ...["chapters", "search", "agent", "more"].map(action => testing.within(menu).getByTestId("landscape-menu-" + action))];
          expect(current.every((target, index) => target === targets[index] && target.isConnected)).toBe(true);
          const frame = menu.getBoundingClientRect(), bounds = main.getBoundingClientRect();
          expect(frame.left >= bounds.left && frame.right <= bounds.right &&
            frame.top >= bounds.top && frame.bottom <= bounds.bottom).toBe(true);
          for (const target of current) {
            const rect = target.getBoundingClientRect();
            expect(rect.width >= 44 && rect.height >= 44 && rect.bottom <= frame.bottom).toBe(true);
            expect(target.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true);
          }
          noDestination();
        };
        const actualTargets = (menu: HTMLElement) => [testing.within(menu).getByRole("button", { name: "Close" }),
          ...["chapters", "search", "agent", "more"].map(action => testing.within(menu).getByTestId("landscape-menu-" + action))];
        try {
          // The originally maximal frame no longer fits the fresh real main bounds,
          // but a shorter alternate remains safe. Before any input, retain the physical
          // owner/menu/targets once and fully requalify the actual painted shorter frame.
          let menu = await openMenu();
          let original = menu.getBoundingClientRect();
          let epoch = menu.getAttribute("data-landscape-menu-epoch");
          let targets = actualTargets(menu);
          let focus = document.activeElement;
          expect(focus === targets[0] || focus === hamburger).toBe(true);
          const noticesBeforeAdjustment = notice.mock.calls.length;
          await settleInset(20);
          await verifyAdjusted(menu, original, epoch, focus, targets);
          expect(notice.mock.calls.length).toBe(noticesBeforeAdjustment);
          testing.fireEvent.click(testing.within(menu).getByTestId("landscape-menu-more"));
          const destination = await view.findByRole("dialog", { name: "More" });
          testing.fireEvent.click(testing.within(destination).getByRole("button", { name: "Close" }));
          await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));
          await settleInset(0);

          // A second bounds contraction in the same physical visit is not a new
          // adjustment opportunity, even with another safe alternate and no input.
          menu = await openMenu();
          original = menu.getBoundingClientRect();
          epoch = menu.getAttribute("data-landscape-menu-epoch");
          targets = actualTargets(menu);
          focus = document.activeElement;
          await settleInset(20);
          await verifyAdjusted(menu, original, epoch, focus, targets);
          await settleInset(40);
          await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true));
          expect(menu.isConnected).toBe(false);
          expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(epoch + ":refresh-frame");
          noDestination();
          await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));
          await settleInset(0);

          // A real observed pointer gesture, key input or focus on another item
          // retires the one-time adjustment. No click is replayed in the fixture.
          for (const interaction of ["hover", "pointer", "key", "other-focus", "outside-focus"] as const) {
            menu = await openMenu();
            original = menu.getBoundingClientRect();
            const more = testing.within(menu).getByTestId("landscape-menu-more");
            if (interaction === "hover") testing.fireEvent.pointerMove(more, {
              pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 0
            });
            else if (interaction === "pointer") testing.fireEvent.pointerDown(more, {
              pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1
            });
            else if (interaction === "key") testing.fireEvent.keyDown(testing.within(menu).getByRole("button", { name: "Close" }), { key: "Shift" });
            else if (interaction === "other-focus") more.focus();
            else editor!.focus();
            await settleInset(20);
            await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null
              ? interaction + "-closed" : interaction + "-still-open").toBe(interaction + "-closed"));
            expect(menu.isConnected).toBe(false);
            expect(Number.parseFloat(menu.style.height)).toBe(original.height);
            noDestination();
            await settleInset(0);
          }

          // Reentrant native Close or genuine outside focus during the actual new
          // frame read must retire the pending same physical menu immediately. Its
          // older paint is absent; no later completion may republish qualification.
          for (const interaction of ["close", "foreign-focus"] as const) {
            menu = await openMenu();
            original = menu.getBoundingClientRect();
            epoch = menu.getAttribute("data-landscape-menu-epoch");
            const exactMenu = menu, nativeClose = testing.within(menu).getByRole("button", { name: "Close" }) as HTMLButtonElement;
            const records: MutationRecord[] = [];
            const monitor = new window.MutationObserver(changes => { records.push(...changes); });
            monitor.observe(exactMenu, { attributes: true, attributeOldValue: true, attributeFilter: ["data-landscape-menu-qualified"] });
            let delivered = false, exactUnqualified = false;
            const beforeCancellation = notice.mock.calls.length;
            pendingPaintInteraction = { height: original.height - 20, run: current => {
              delivered = true;
              exactUnqualified = current === exactMenu && current.getAttribute("data-landscape-menu-epoch") === epoch &&
                current.getAttribute("data-landscape-menu-qualified") === "false" && nativeClose.isConnected;
              if (interaction === "close") nativeClose.click();
              else editor!.focus();
            } };
            try {
              await settleInset(20);
              await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true));
              expect(delivered).toBe(true);
              expect(exactUnqualified).toBe(true);
              expect(exactMenu.isConnected).toBe(false);
              expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt"))
                .toBe(epoch + ":" + (interaction === "close" ? "explicit-close" : "outside-focus"));
              records.push(...monitor.takeRecords());
              expect(records.length).toBeGreaterThan(0);
              const afterValues = records.map((_, index) => index + 1 < records.length ? records[index + 1]!.oldValue
                : exactMenu.getAttribute("data-landscape-menu-qualified"));
              expect(afterValues.includes("true")).toBe(false);
              expect(notice.mock.calls.length).toBe(beforeCancellation);
              noDestination();
              await testing.waitFor(() => expect(document.activeElement === (interaction === "close" ? hamburger : editor)).toBe(true));
            } finally {
              monitor.disconnect();
              pendingPaintInteraction = null;
            }
            await settleInset(0);
          }

          // The alternate can be measured but its newly painted fourth target fails.
          // No old receipt or intended style can authorize the destination.
          menu = await openMenu();
          const beforePaintFailure = notice.mock.calls.length;
          coveredMenuMore = true;
          await settleInset(20);
          await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true));
          expect(notice.mock.calls.slice(beforePaintFailure).some(([error]) =>
            error instanceof Error && error.message.includes("did not fit"))).toBe(true);
          noDestination();
          coveredMenuMore = false;
          await settleInset(0);

          // A new protected full-area obstacle leaves no alternate even with adequate
          // base bounds; do not move the existing menu or remove the ordinary owner.
          menu = await openMenu();
          original = menu.getBoundingClientRect();
          const critical = document.createElement("p");
          critical.setAttribute("role", "alert");
          critical.dataset.testid = "landscape-test-critical";
          critical.textContent = "Synthetic unavailable alternate";
          main.append(critical);
          try {
            await settleInset(20);
            await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null).toBe(true));
            expect(Number.parseFloat(menu.style.height)).toBe(original.height);
            noDestination();
            expect(view.getByTestId("mobile-workspace-menu") === hamburger).toBe(true);
          } finally {
            critical.remove();
          }
        } finally {
          coveredMenuMore = false;
          mainInset = 0;
          pendingPaintInteraction = null;
        }
      };
      if (preferredOnly || alternateOnly) {
        // Establish the same actual editor blur and checked save without entering
        // the original menu-dismissal journey. Its original full cases remain below.
        const savedAmbientPanel = view.getByTestId("ambient-panel");
        const savedAmbientLauncher = testing.within(savedAmbientPanel).getByTestId("ambient-toggle");
        hamburger.focus();
        await testing.waitFor(() => expect(checkedBlurSave).toHaveBeenCalledTimes(1));
        await testing.waitFor(() => expect(window.studio.drafts.clear).toHaveBeenCalledTimes(1));
        expect(checkedBlurSave.mock.calls[0]?.[0]?.content).toBe(dirty);
        // The same-scope saved-body Ambient refresh is a separate receipt from
        // the checked save and draft clear. Establish its current idle owner before
        // opening the first menu, so a pending refresh is not the tested bounds loss.
        await testing.waitFor(() => {
          const currentLauncher = document.activeElement === hamburger && hamburger.isConnected &&
            view.queryByTestId("mobile-workspace-menu") === hamburger && hamburger.getAttribute("aria-expanded") === "false";
          const currentAmbient = view.queryByTestId("ambient-panel") === savedAmbientPanel &&
            savedAmbientPanel.isConnected && !savedAmbientPanel.hasAttribute("hidden") &&
            savedAmbientPanel.getAttribute("data-ambient-presentation") === "launcher" &&
            testing.within(savedAmbientPanel).queryByTestId("ambient-toggle") === savedAmbientLauncher &&
            savedAmbientLauncher.isConnected && !savedAmbientLauncher.closest('[hidden],[aria-hidden="true"]') &&
            testing.within(savedAmbientPanel).queryByTestId("ambient-line")?.textContent === savedBodyAmbientLine;
          if (!currentLauncher || !currentAmbient) throw new Error(`Expected checked saved-body Ambient refresh before frame test: launcher=${currentLauncher ? "current" : "pending"}, ambient=${currentAmbient ? "current" : "pending"}`);
        }, { onTimeout: error => error });
        const main = view.getByTestId("workspace-view").querySelector("main.workspace-main");
        if (!main) throw new Error("Missing actual manuscript area");
        if (alternateOnly) await checkAlternateFrame(main);
        else await checkPreferredFrame(main);
        expect(view.getByTestId("manuscript-text") === editor).toBe(true);
        expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
        expect(editor.value).toBe(dirty);
        expect(editor.selectionStart).toBe(3);
        expect(editor.selectionEnd).toBe(3);
        expect(starts).not.toHaveBeenCalled();
        expect(titleUpdate).toHaveBeenCalledTimes(1);
        expect(checkedBlurSave).toHaveBeenCalledTimes(1);
        expect(window.studio.drafts.set).not.toHaveBeenCalled();
        expect(window.studio.drafts.clear).toHaveBeenCalledTimes(1);
        expect(writes.create).not.toHaveBeenCalled();
        expect(writes.move).not.toHaveBeenCalled();
        expect(writes.delete).not.toHaveBeenCalled();
        return;
      }
      const savedAmbientPanel = view.getByTestId("ambient-panel");
      const savedAmbientLauncher = testing.within(savedAmbientPanel).getByTestId("ambient-toggle");
      expect(checkedSavedChapter === null).toBe(true);
      let menu = await openMenu();
      // The real focused editor blurs when the ordinary hamburger receives focus.
      // Admit exactly that normal checked save and its real base/title receipt; no menu action may add writes.
      await testing.waitFor(() => expect(checkedBlurSave).toHaveBeenCalledTimes(1));
      await testing.waitFor(() => expect(window.studio.drafts.clear).toHaveBeenCalledTimes(1));
      expect(checkedBlurSave.mock.calls[0]?.[0]?.content).toBe(dirty);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(editor.value).toBe(dirty);
      const escapedEpoch = menu.getAttribute("data-landscape-menu-epoch");
      testing.within(menu).getByTestId("landscape-menu-chapters").focus();
      testing.fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
      await testing.waitFor(() => {
        expect(document.activeElement === hamburger).toBe(true);
        // The actual checked save schedules a same-scope Ambient refresh. Its
        // current selected-chapter reply must have reached the same idle owner
        // before the next ordinary action, not merely the save promise or draft clear.
        const restored = !menu.isConnected && hamburger.isConnected &&
          view.queryByTestId("mobile-workspace-menu") === hamburger && hamburger.getAttribute("aria-expanded") === "false";
        const currentAmbient = view.queryByTestId("ambient-panel") === savedAmbientPanel &&
          savedAmbientPanel.isConnected && !savedAmbientPanel.hasAttribute("hidden") &&
          savedAmbientPanel.getAttribute("data-ambient-presentation") === "launcher" &&
          testing.within(savedAmbientPanel).queryByTestId("ambient-toggle") === savedAmbientLauncher &&
          savedAmbientLauncher.isConnected && !savedAmbientLauncher.closest('[hidden],[aria-hidden="true"]') &&
          testing.within(savedAmbientPanel).queryByTestId("ambient-line")?.textContent === savedBodyAmbientLine;
        if (!restored || !currentAmbient) throw new Error(`Expected checked saved-body Ambient refresh and ordinary launcher restored: menu=${restored ? "restored" : "pending"}, ambient=${currentAmbient ? "current" : "pending"}`);
      }, { onTimeout: error => error });
      expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(escapedEpoch + ":escape");

      // The real native Close is cancellation, not an accepted destination.
      menu = await openMenu();
      const closedEpoch = menu.getAttribute("data-landscape-menu-epoch");
      testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null ? "native-close-menu-absent" : "native-close-menu-present").toBe("native-close-menu-absent"));
      await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));
      expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(closedEpoch + ":explicit-close");
      expect(view.queryByRole("dialog", { name: "Chapters" }) === null ? "native-close-chapters-absent" : "native-close-chapters-present").toBe("native-close-chapters-absent");
      expect(view.queryByRole("dialog", { name: "More" }) === null ? "native-close-more-absent" : "native-close-more-present").toBe("native-close-more-absent");

      menu = await openMenu();
      testing.fireEvent.click(testing.within(menu).getByTestId("landscape-menu-chapters"));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
      const rail = await view.findByRole("dialog", { name: "Chapters" });
      testing.fireEvent.click(testing.within(testing.within(rail).getByTestId("chapter-rail")).getByRole("button", { name: "Close chapters" }));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));

      menu = await openMenu();
      testing.fireEvent.click(testing.within(menu).getByTestId("landscape-menu-search"));
      const search = await view.findByRole("dialog", { name: "Search this book" });
      expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
      testing.fireEvent.click(testing.within(search).getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));

      menu = await openMenu();
      testing.fireEvent.click(testing.within(menu).getByTestId("landscape-menu-agent"));
      const chat = await view.findByTestId("chat-panel");
      expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
      testing.fireEvent.click(testing.within(chat).getByRole("button", { name: "Close the writing agent" }));
      await testing.waitFor(() => expect(view.queryByTestId("chat-panel")).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));

      menu = await openMenu();
      const acceptedEpoch = menu.getAttribute("data-landscape-menu-epoch");
      testing.fireEvent.click(testing.within(menu).getByTestId("landscape-menu-more"));
      const more = await view.findByRole("dialog", { name: "More" });
      expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
      expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(acceptedEpoch + ":accepted");
      testing.fireEvent.click(testing.within(more).getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));

      // A current qualified action click must not override a new, meaningful physical
      // focus destination during its asynchronous dialog-close handoff.
      menu = await openMenu();
      const departingMore = testing.within(menu).getByTestId("landscape-menu-more");
      await testing.act(async () => {
        expect(menu.isConnected && departingMore.isConnected).toBe(true);
        testing.fireEvent.click(departingMore);
        editor!.focus({ preventScroll: true });
      });
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null ? "foreign-focus-menu-absent" : "foreign-focus-menu-present").toBe("foreign-focus-menu-absent"));
      await testing.act(async () => {
        // Let the actual Radix focus-scope close task and Workspace's handoff task settle.
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(view.queryByRole("dialog", { name: "More" }) === null ? "foreign-focus-more-absent" : "foreign-focus-more-present").toBe("foreign-focus-more-absent");
      expect(document.activeElement === editor).toBe(true);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
      expect(editor.value).toBe(dirty);

      // A genuine outside pointer may cancel the open nonmodal menu; it must
      // not be treated as an accepted destination or reopen a previous one.
      menu = await openMenu();
      await testing.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      // Passive finite observation only. Keep the one existing pointerDown and
      // its absence assertion; report the actual synthetic event and exact ticket's
      // disposition if it did not close. No raw DOM or event object is retained.
      const outsideMenu = menu;
      const outsideEpoch = outsideMenu.getAttribute("data-landscape-menu-epoch");
      const outsideRoot = view.getByTestId("workspace-view");
      const pointerRecords: string[] = [];
      let pointerOverflow = false;
      const boolDigit = (value: unknown) => value === true ? "1" : value === false ? "0" : "x";
      const observePointer = (event: Event, phase: "c" | "b") => {
        if (pointerRecords.length >= 2) { pointerOverflow = true; return; }
        const pointer = typeof window.PointerEvent === "function" && event instanceof window.PointerEvent ? event : null;
        const mouse = typeof window.MouseEvent === "function" && event instanceof window.MouseEvent ? event : null;
        const kind = pointer ? event.constructor === window.PointerEvent ? "p" : "s"
          : mouse ? "m" : event.constructor === window.Event ? "e" : "x";
        const pointerType = !pointer ? "x" : pointer.pointerType === "mouse" ? "m"
          : pointer.pointerType === "touch" ? "t" : pointer.pointerType === "pen" ? "p"
          : pointer.pointerType === "" ? "e" : "o";
        const target = event.target instanceof Node ? event.target : null;
        const button = mouse ? mouse.button === 0 ? "0" : "o" : "x";
        const buttons = mouse ? mouse.buttons === 0 ? "0" : mouse.buttons === 1 ? "1" : "o" : "x";
        pointerRecords.push(phase + kind + pointerType + boolDigit(pointer?.isPrimary) + button + buttons +
          boolDigit(target === editor) + boolDigit(target?.isConnected) +
          boolDigit(target ? !outsideMenu.contains(target) : undefined) + boolDigit(event.bubbles) +
          boolDigit(event.composed) + boolDigit(event.defaultPrevented) + boolDigit(event.isTrusted));
      };
      const captureOutsidePointer = (event: Event) => observePointer(event, "c");
      const bubbleOutsidePointer = (event: Event) => observePointer(event, "b");
      const readOutsideDisposition = () => {
        if (!outsideEpoch || !/^[1-9][0-9]{0,15}$/.test(outsideEpoch) || !Number.isSafeInteger(Number(outsideEpoch))) return "unavailable";
        const roots = document.querySelectorAll('[data-testid="workspace-view"]');
        if (!outsideRoot.isConnected || roots.length !== 1 || roots[0] !== outsideRoot) return "unavailable";
        const marker = outsideRoot.getAttribute("data-landscape-close-receipt");
        const prefix = outsideEpoch + ":";
        if (!marker || marker.length > 80 || !marker.startsWith(prefix)) return "unavailable";
        const receipt = marker.slice(prefix.length);
        if (receipt === "open") return receipt;
        const overflow = receipt.endsWith("!");
        const ordered = (overflow ? receipt.slice(0, -1) : receipt).split(",");
        return ordered.length >= 1 && ordered.length <= 3 && (!overflow || ordered.length === 3) &&
          new Set(ordered).size === ordered.length && ordered.every(reason =>
            /^(?:scope|initial-frame|initial-target|refresh-frame|refresh-target|base-orientation|base-bounds|base-safety|action-safety|action-paint|accepted|generic|explicit-close|escape|outside-pointer|outside-focus|unknown)$/.test(reason))
          ? receipt : "unavailable";
      };
      const outsideState = () => {
        const dialogs = document.querySelectorAll('[data-testid="landscape-workspace-menu"]');
        if (dialogs.length > 1) return "ambiguous";
        if (!outsideMenu.isConnected) return dialogs.length === 0 ? "detached" : "replaced";
        if (dialogs.length !== 1 || dialogs[0] !== outsideMenu) return "ambiguous";
        if (outsideMenu.getAttribute("data-landscape-menu-epoch") !== outsideEpoch) return "replaced";
        return outsideMenu.getAttribute("data-state") === "open"
          ? outsideMenu.getAttribute("data-landscape-menu-qualified") === "true" ? "qualified" : "unqualified"
          : outsideMenu.getAttribute("data-state") === "closed" ? "closed" : "unknown";
      };
      try {
        document.addEventListener("pointerdown", captureOutsidePointer, { capture: true, passive: true });
        document.addEventListener("pointerdown", bubbleOutsidePointer, { passive: true });
        expect(editor!.isConnected && !outsideMenu.contains(editor!)).toBe(true);
        // Radix Dialog defers primary outside-pointer dismissal until the same ordinary click.
        // Complete one gesture; a pointerdown alone is not an outside-click dismissal.
        testing.fireEvent.pointerDown(editor!, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1 });
        testing.fireEvent.pointerUp(editor!, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 0 });
        testing.fireEvent.click(editor!, { button: 0, buttons: 0 });
        await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null
          ? "outside-pointer-menu-absent"
          : "outside-pointer-menu-present-" + (pointerRecords.join("") || "none") +
            (pointerOverflow ? "-overflow-" : "-complete-") + outsideState() + "-" + readOutsideDisposition())
          .toBe("outside-pointer-menu-absent"));
      } finally {
        document.removeEventListener("pointerdown", captureOutsidePointer, true);
        document.removeEventListener("pointerdown", bubbleOutsidePointer, false);
      }
      await testing.act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(view.queryByRole("dialog", { name: "More" }) === null ? "outside-pointer-more-absent" : "outside-pointer-more-present").toBe("outside-pointer-more-absent");
      expect(view.queryByRole("dialog", { name: "Chapters" }) === null ? "outside-pointer-chapters-absent" : "outside-pointer-chapters-present").toBe("outside-pointer-chapters-absent");

      // The actual Ambient event owner invalidates the old checked idle read while
      // the drawer is already open. A previously available destination cannot force a modal.
      menu = await openMenu();
      const currentAction = testing.within(menu).getByTestId("landscape-menu-chapters");
      const refusedEpoch = menu.getAttribute("data-landscape-menu-epoch");
      const priorNotices = notice.mock.calls.length;
      await testing.act(async () => {
        // The Ambient listener clears its actual idle receipt synchronously, before React
        // commits or the nonmodal drawer's geometry/focus observer can retire this menu.
        for (const listener of agentListeners) listener({ type: "text", turnId: "turn_other_landscape", delta: "Synthetic" });
        expect(menu.isConnected && currentAction.isConnected && menu.contains(currentAction)).toBe(true);
        expect(document.querySelector('[data-testid="landscape-workspace-menu"]') === menu).toBe(true);
        expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true");
        testing.fireEvent.click(currentAction);
      });
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
      expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull();
      expect(notice.mock.calls.slice(priorNotices).some(([error]) =>
        error instanceof Error && error.message.includes("current hands-free controls"))).toBe(true);
      expect(view.getByTestId("workspace-view").getAttribute("data-landscape-close-receipt")).toBe(refusedEpoch + ":action-safety");
      await testing.act(async () => {
        for (const listener of agentListeners) listener({ type: "stopped", turnId: "turn_other_landscape" });
      });
      await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).not.toBe("strip"));

      // Independently re-establish a real modal route after the prior refusal and
      // settlement. Only then exercise an owner event during a different close handoff.
      menu = await openMenu();
      testing.fireEvent.click(testing.within(menu).getByTestId("landscape-menu-more"));
      const reopenedMore = await view.findByRole("dialog", { name: "More" });
      testing.fireEvent.click(testing.within(reopenedMore).getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));

      // Retire a current action with an actual synchronous owner event during the
      // same close handoff. A late route must not launch after the qualified click.
      menu = await openMenu();
      const closingAction = testing.within(menu).getByTestId("landscape-menu-more");
      await testing.act(async () => {
        expect(menu.isConnected && closingAction.isConnected && menu.contains(closingAction)).toBe(true);
        expect(menu.getAttribute("data-landscape-menu-qualified")).toBe("true");
        testing.fireEvent.click(closingAction);
        for (const listener of agentListeners) listener({ type: "text", turnId: "turn_other_after_close", delta: "Synthetic" });
      });
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" }) === null ? "owner-close-menu-absent" : "owner-close-menu-present").toBe("owner-close-menu-absent"));
      await testing.act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      expect(view.queryByRole("dialog", { name: "More" }) === null ? "owner-close-more-absent" : "owner-close-more-present").toBe("owner-close-more-absent");
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
      await testing.act(async () => {
        for (const listener of agentListeners) listener({ type: "stopped", turnId: "turn_other_after_close" });
      });
      await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).not.toBe("strip"));

      const main = view.getByTestId("workspace-view").querySelector("main.workspace-main");
      if (!main) throw new Error("Missing actual manuscript area");

      await checkPreferredFrame(main);

      const critical = document.createElement("p");
      critical.setAttribute("role", "alert");
      critical.dataset.testid = "landscape-test-critical";
      critical.textContent = "Synthetic protected critical control";
      main.append(critical);
      try {
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
        expect(notice).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("cannot fit") }));
      } finally { critical.remove(); }
      // A valid overall frame can still have no safe 176px segment. A protected
      // control is not authority to remount the navigation or displace the current owner.
      // Keep the explicit no-fit refusal, without opening another modal or changing routes.
      const segment = document.createElement("p");
      segment.setAttribute("role", "alert");
      segment.dataset.testid = "landscape-test-segment";
      segment.textContent = "Synthetic protected segment";
      main.append(segment);
      try {
        const before = notice.mock.calls.length;
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
        expect(notice.mock.calls.slice(before).some(([error]) =>
          error instanceof Error && error.message.includes("cannot fit"))).toBe(true);
        expect(view.getByTestId("mobile-workspace-menu") === hamburger).toBe(true);
        expect(view.getByTestId("manuscript-text") === editor).toBe(true);
        expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
        expect(view.queryByRole("dialog", { name: "More" })).toBeNull();
      } finally { segment.remove(); }
      // A current retained floating surface is protected as a whole, even without a Stop
      // child. A competing visible modal also cannot be substituted by the drawer.
      const retained = document.createElement("div");
      retained.dataset.testid = "floating-voice-conversation-card";
      retained.setAttribute("data-paint-qualified", "true");
      retained.id = "landscape-test-retained-card";
      main.append(retained);
      try {
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
      } finally { retained.remove(); }
      const competing = document.createElement("div");
      competing.setAttribute("role", "dialog");
      competing.id = "landscape-test-modal";
      main.append(competing);
      try {
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull();
      } finally { competing.remove(); }

      // A partially clipped or covered fourth destination must not qualify the other three as a complete menu.
      for (const obstruction of ["clip", "cover"] as const) {
        clippedMenuMore = obstruction === "clip";
        coveredMenuMore = obstruction === "cover";
        const before = notice.mock.calls.length;
        hamburger.focus();
        testing.fireEvent.click(hamburger);
        await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
        expect(notice.mock.calls.slice(before).some(([error]) =>
          error instanceof Error && error.message.includes("did not fit"))).toBe(true);
        await testing.waitFor(() => expect(document.activeElement === hamburger).toBe(true));
        expect(view.queryByRole("dialog", { name: "More" })).toBeNull();
      }
      clippedMenuMore = false;
      coveredMenuMore = false;

      // The intended style is not actual paint. Model an independently displaced
      // physical content box; it must never qualify or dispatch any destination.
      paintedMenuOffset = width;
      hamburger.focus();
      testing.fireEvent.click(hamburger);
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
      expect(notice).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("did not fit") }));
      paintedMenuOffset = 0;

      await openMenu();
      await testing.act(async () => portrait());
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
      expect(view.queryByTestId("mobile-workspace-menu")).toBeNull();
      expect(view.getByRole("navigation", { name: "Workspace actions" })).toBeTruthy();
      await testing.waitFor(() => expect(document.activeElement === view.getByTestId("mobile-more")).toBe(true));
      expectUnifiedWorkspaceHeader(view, false);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(editor.value).toBe(dirty);
      expect(editor.selectionStart).toBe(3);
      expect(editor.selectionEnd).toBe(3);
      expect(view.getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
      expect(starts).not.toHaveBeenCalled();
      expect(titleUpdate).toHaveBeenCalledTimes(1);
      expect(checkedBlurSave).toHaveBeenCalledTimes(1);
      expect(window.studio.drafts.set).not.toHaveBeenCalled();
      expect(window.studio.drafts.clear).toHaveBeenCalledTimes(1);
      expect(writes.create).not.toHaveBeenCalled();
      expect(writes.move).not.toHaveBeenCalled();
      expect(writes.delete).not.toHaveBeenCalled();
      // Real VoiceButton pending local settings: no audio or host recording operation is admitted.
      await testing.act(async () => landscape());
      const nextHamburger = await view.findByTestId("mobile-workspace-menu");
      nextHamburger.focus();
      testing.fireEvent.click(nextHamburger);
      const requestMenu = await view.findByRole("dialog", { name: "Workspace menu" });
      await testing.waitFor(() => expect(requestMenu.getAttribute("data-landscape-menu-qualified")).toBe("true"));
      const micSettings = mock(() => new Promise<Awaited<ReturnType<typeof window.studio.voice.settings>>>(resolve => { settleMicRequest = resolve; }));
      Object.assign(window.studio.voice, { settings: micSettings });
      testing.fireEvent.click(mic);
      await testing.waitFor(() => expect(mic.getAttribute("aria-disabled")).toBe("true"));
      expect(micSettings).toHaveBeenCalledTimes(1);
      expect(mic.isConnected).toBe(true);
      const pendingMenu = view.queryByRole("dialog", { name: "Workspace menu" });
      if (pendingMenu) testing.fireEvent.click(testing.within(pendingMenu).getByTestId("landscape-menu-chapters"));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Workspace menu" })).toBeNull());
      expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull();
      expect(mic.getAttribute("aria-disabled")).toBe("true");
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      expect(checkedBlurSave).toHaveBeenCalledTimes(1);
      await testing.act(async () => { settleMicRequest?.(micRefused); });
      await testing.waitFor(() => expect(mic.getAttribute("aria-disabled")).not.toBe("true"));
    } finally {
      try {
        settleMicRequest?.(micRefused);
        testing.cleanup();
      } finally {
        for (const timer of held) clearTimeout(timer);
        for (const reset of restore.reverse()) reset();
      }
    }
  }

  test("ultrashort 480x280 ordinary nav retained when header count fit is unknown", async () => {
    await runLandscapeFixture(480, 280, false, false, false, true);
  });
  test("ultrashort 568x260 ordinary nav retained when header count fit is unknown", async () => {
    await runLandscapeFixture(568, 260, false, false, false, true);
  });
  test("ultrashort 480x280 owned Chapters and Agent close recheck actual count fit", async () => {
    await runLandscapeFixture(480, 280, false, false, false, true, true, true);
  });
  test("ultrashort 568x260 owned Chapters and Agent close recheck actual count fit", async () => {
    await runLandscapeFixture(568, 260, false, false, false, true, true, true);
  });
  test("ultrashort 480x280 provisional navigation keeps all ordinary controls and checks real destinations", async () => {
    await runLandscapeFixture(480, 280, false, false, false, true, true);
  });
  test("ultrashort 568x260 provisional navigation keeps all ordinary controls and checks real destinations", async () => {
    await runLandscapeFixture(568, 260, false, false, false, true, true);
  });
  test("portrait → 568x320 short landscape → portrait keeps one editor and existing routes", async () => {
    await runLandscapeFixture(568, 320);
  });
  test("portrait → 844x390 short landscape → portrait keeps one editor and existing routes", async () => {
    await runLandscapeFixture(844, 390);
  });
  test("short landscape 568x320 ordinary Hands-free More handoff is linked, current and one-use", async () => {
    await runLandscapeFixture(568, 320, false, false, true);
  });
  test("short landscape 844x390 ordinary Hands-free More handoff is linked, current and one-use", async () => {
    await runLandscapeFixture(844, 390, false, false, true);
  });
  test("short landscape 568x320 retains only a still-safe preferred physical menu frame", async () => {
    await runLandscapeFixture(568, 320, true);
  });
  test("short landscape 844x390 retains only a still-safe preferred physical menu frame", async () => {
    await runLandscapeFixture(844, 390, true);
  });
  test("short landscape 568x320 requalifies one untouched same-menu alternate before input only", async () => {
    await runLandscapeFixture(568, 320, false, true);
  });
  test("short landscape 844x390 requalifies one untouched same-menu alternate before input only", async () => {
    await runLandscapeFixture(844, 390, false, true);
  });
});

describe("mounted Workspace floating Hands-free More route (synthetic geometry)", () => {
  test("qualified avatar has no duplicate More item; actual no-fit More opens only the same current owner", async () => {
    studio();
    const start = mock(async () => { throw new Error("Unexpected synthetic Agent start"); });
    const speak = mock(async () => { throw new Error("Unexpected synthetic speech"); });
    const transcribe = mock(async () => { throw new Error("Unexpected synthetic transcription"); });
    const notice = mock(() => {});
    Object.assign(window.studio, { platform: "web" });
    Object.assign(window.studio.agent, {
      start,
      ambient: mock(async (bookId: string, chapterId?: string | null) => {
        const current = CHAPTERS.find(chapter => chapter.id === chapterId) ?? CHAPTERS[0]!;
        return { ok: true as const, data: {
          book: { id: bookId, title: "The Salt Road", stage: "drafting" },
          chapter: { id: current.id, title: current.title, order: current.order, wordCount: current.wordCount },
          progress: { chapters: CHAPTERS.length, words: 6, lastOrder: 3 },
          lastChange: null, lastSaid: null, working: false, say: "Synthetic current chapter.",
          actions: [
            { id: "read_aloud", label: "Read it aloud", spoken: "read it aloud", available: true },
            { id: "where_am_i", label: "Where am I", spoken: "where am I", available: true },
            { id: "keep_going", label: "Keep going", spoken: "keep going", available: false }
          ]
        } };
      })
    });
    Object.assign(window.studio.voice, { speak, transcribe });
    const restore: Array<() => void> = [];
    function override(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
      const previous = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { ...descriptor, configurable: true });
      restore.push(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
    }
    // Happy DOM cannot paint. Model exact actual mounted DOM elements, not invented owner
    // receipts: initially an exact adjacent header voice rail, then no fit while the same More is reachable.
    // The expanded card intentionally has no qualified paint here. Actual browser geometry is
    // separately required; this test only proves ordinary route ownership and refusal.
    let blockedHeader = false;
    const fixtureRect = (element: HTMLElement): DOMRect => {
      if (!element.isConnected) return new DOMRect(0, 0, 0, 0);
      const id = element.getAttribute("data-testid");
      // The real modal scroll lock can clip at body/html. Model those actual document
      // viewport boxes too; zero-sized document ancestors are not a 393×852 layout.
      if (element === document.body || element === document.documentElement ||
          element.id === "root" || id === "workspace-view") return new DOMRect(0, 0, 393, 852);
      if (id === "workspace-header") return new DOMRect(0, 0, 393, 56);
      if (element.getAttribute("aria-label") === "Back to library") return new DOMRect(8, 6, 44, 44);
      if (id === "workspace-voice-rail") return new DOMRect(218, 2, 100, 52);
      if (id === "workspace-dictation-target" || element.getAttribute("aria-label") === "Start dictation")
        return new DOMRect(218, 6, 44, 44);
      if (id === "workspace-ambient-avatar-slot") return new DOMRect(266, 2, 52, 52);
      // A real existing status box can occupy the reserved avatar slot without
      // covering the independently persistent microphone. Do not fake a portal hit.
      if (id === "save-status") return blockedHeader ? new DOMRect(266, 6, 118, 44) : new DOMRect(326, 6, 58, 44);
      if (element.closest('[data-testid="workspace-header"]') && element.tagName === "H1")
        return new DOMRect(60, 8, 134, 24);
      if (element.closest('[data-testid="workspace-header"]') && element.tagName === "P")
        return new DOMRect(60, 32, 134, 16);
      if (element.classList.contains("workspace-mobile-actions")) return new DOMRect(12, 786, 369, 54);
      if (id === "mobile-more") return new DOMRect(292, 791, 88, 44);
      if (id === "mobile-chapters") return new DOMRect(16, 791, 88, 44);
      if (id === "mobile-search") return new DOMRect(108, 791, 88, 44);
      if (id === "mobile-agent") return new DOMRect(200, 791, 88, 44);
      if (element.matches('[data-slot="dialog-content"][data-state="open"]')) return new DOMRect(24, 80, 345, 672);
      if (element.closest('[data-slot="dialog-content"][data-state="open"]') && element.classList.contains("thin-scroll"))
        return new DOMRect(32, 120, 329, 560);
      if (id === "more-reading-actions") return new DOMRect(40, 184, 313, 44);
      if (element.closest('[data-slot="dialog-content"][data-state="open"]') && element.getAttribute("aria-label") === "Close")
        return new DOMRect(312, 88, 44, 44);
      if (id === "floating-voice-avatar-open") {
        const host = element.closest<HTMLElement>('[data-testid="floating-voice-avatar"]');
        if (host) return new DOMRect(Number.parseFloat(host.style.left), Number.parseFloat(host.style.top),
          Number.parseFloat(host.style.width), Number.parseFloat(host.style.height));
      }
      return new DOMRect(0, 0, 0, 0);
    };
    const inside = (node: HTMLElement, x: number, y: number) => {
      const box = fixtureRect(node);
      return box.width > 0 && box.height > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    };
    override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return fixtureRect(this); } });
    override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
      const box = fixtureRect(this);
      return box.width > 0 && box.height > 0 ? [box] : [];
    } });
    override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) { return fixtureRect(this).width; } });
    override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return fixtureRect(this).height; } });
    override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
    override(HTMLElement.prototype, "clientTop", { get: () => 0 });
    const fixtureHits = (x: number, y: number): HTMLElement[] => {
      const modal = document.querySelector<HTMLElement>('[data-slot="dialog-content"][data-state="open"]');
      if (modal) {
        const control = Array.from(modal.querySelectorAll<HTMLElement>("button")).find(node => inside(node, x, y));
        return control ? [control, modal] : inside(modal, x, y) ? [modal] : [];
      }
      const avatar = document.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
      const header = document.querySelector<HTMLElement>('[data-testid="workspace-header"]');
      const root = document.getElementById("root");
      if (!root) return [];
      const controls = Array.from(root.querySelectorAll<HTMLElement>("button,[role=status],h1,p"));
      const slot = header?.querySelector<HTMLElement>('[data-testid="workspace-ambient-avatar-slot"]');
      // The actual painted portal can be topmost, but its exact underlying slot
      // or occupying control must still be independently observable on remeasure.
      return [avatar, ...controls, slot, header, root].filter((node): node is HTMLElement => !!node && inside(node, x, y));
    };
    override(document, "elementFromPoint", { value: (x: number, y: number) => fixtureHits(x, y)[0] ?? null });
    override(document, "elementsFromPoint", { value: fixtureHits });
    // The current More owner checks both the layout viewport and the visual viewport.
    // Happy DOM otherwise retains its unrelated default window dimensions.
    override(window, "innerWidth", { value: 393 });
    override(window, "innerHeight", { value: 852 });
    override(window, "visualViewport", { value: { width: 393, height: 852, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} } });
    override(window, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} } });
    try {
      const view = renderWorkspace({ onNotice: notice }, child => React.createElement("div", {
        id: "root", style: { padding: "0px", "--touch-target": "44px", "--space-1": "4px", "--space-2": "8px" } as React.CSSProperties
      }, child));
      await openBook(view);
      const panel = view.getByTestId("ambient-panel");
      const editor = view.getByTestId("manuscript-text");
      const more = view.getByTestId("mobile-more");
      // Preserve the exact presentation predicate and default waitFor budget, while naming
      // each distinct physical route stage for actionable CI failures.
      const waitForMoreFallback = (phase: string) => testing.waitFor(() => {
        const observed = panel.getAttribute("data-ambient-presentation");
        if (observed !== "more-fallback") {
          const bodyStyle = window.getComputedStyle(document.body);
          throw new Error(`Expected more-fallback ${phase}; got ${observed}; body overflow=${bodyStyle.overflow}, x=${bodyStyle.overflowX}, y=${bodyStyle.overflowY}, scrollLock=${document.body.hasAttribute("data-scroll-locked")}.`);
        }
      });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      expect(panel.hasAttribute("hidden")).toBe(true);
      const avatar = view.getByTestId("floating-voice-avatar-open");
      const mic = testing.within(view.getByTestId("workspace-dictation-target")).getByRole("button", { name: "Start dictation" });
      const avatarBox = avatar.getBoundingClientRect(), micBox = mic.getBoundingClientRect();
      expect(avatarBox.width === 44 && avatarBox.height === 44 && avatarBox.left - micBox.right === 8 && avatarBox.top === micBox.top).toBe(true);
      expect(document.elementFromPoint(micBox.left + 22, micBox.top + 22) === mic).toBe(true);
      more.focus();
      testing.fireEvent.click(more);
      let menu = await view.findByRole("dialog", { name: "More" });
      // A temporary competing More modal may suppress avatar paint, but is not proof a
      // qualified previous placement cannot fit. Do not add a duplicate route on that basis.
      await testing.act(async () => {
        window.dispatchEvent(new Event("resize"));
        // Give the actual coalesced DOM observers a paint opportunity before testing absence.
        await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      });
      expect(testing.within(menu).queryByTestId("more-reading-actions")).toBeNull();
      testing.fireEvent.click(testing.within(menu).getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "More" }) === null).toBe(true));
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));

      blockedHeader = true;
      // Check the modeled target is inside both coordinate spaces before asking the real
      // observer/owner to publish a receipt; do not manufacture a checked receipt.
      const moreBounds = more.getBoundingClientRect();
      expect(moreBounds.right <= window.innerWidth && moreBounds.bottom <= window.innerHeight).toBe(true);
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await waitForMoreFallback("after no-fit resize");
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
      expect(testing.within(view.getByTestId("workspace-dictation-target")).getByRole("button", { name: "Start dictation" }) === mic).toBe(true);
      expect(document.elementFromPoint(micBox.left + 22, micBox.top + 22) === mic).toBe(true);
      more.focus();
      testing.fireEvent.click(more);
      menu = await view.findByRole("dialog", { name: "More" });
      const item = await testing.within(menu).findByTestId("more-reading-actions");
      await waitForMoreFallback("after More modal opens");
      // Refuse a stale/semantically disabled route even with an unchanged rectangle/hit.
      await testing.act(async () => { item.setAttribute("aria-disabled", "true"); });
      testing.fireEvent.click(item);
      expect(testing.within(menu).getByText(/Reading controls are not available through More/)).toBeTruthy();
      expect(view.getByRole("dialog", { name: "More" }) === menu).toBe(true);
      expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
      await testing.act(async () => { item.removeAttribute("aria-disabled"); window.dispatchEvent(new Event("resize")); });
      await waitForMoreFallback("after More item enabled again");
      item.focus();
      testing.fireEvent.click(item);
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "More" }) === null).toBe(true));
      // The current owner is allowed to open explicitly; without qualified card paint it
      // reports the actual fallback rather than pretending to be a floating conversation.
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-conversation-fallback"));
      expect(view.getByTestId("ambient-floating-conversation-fallback").textContent).toContain("No checked floating slot is available.");
      expect(document.querySelector('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]')).toBeNull();
      expect(view.getByTestId("ambient-panel") === panel).toBe(true);
      expect(view.getByTestId("manuscript-text") === editor).toBe(true);
      const collapse = view.getByTestId("ambient-floating-conversation-collapse");
      collapse.focus();
      expect(document.activeElement === collapse).toBe(true);
      testing.fireEvent.click(collapse);
      await waitForMoreFallback("after explicit Collapse");
      await testing.waitFor(() => expect(document.activeElement === more).toBe(true));
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
      expect(start).not.toHaveBeenCalled();
      expect(speak).not.toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
      expect(window.studio.chapters.save).not.toHaveBeenCalled();
    } finally {
      testing.cleanup();
      for (const reset of restore.reverse()) reset();
    }
  });
});

test("checked empty short Workspace mounts the header avatar only after idle and exact slot paint", async () => {
  studio();
  shortLandscapeMatches = true;
  const book = bookSchema.parse({ id: BOOK, title: "The Salt Road", createdAt: NOW, updatedAt: NOW });
  const release = Promise.withResolvers<void>();
  const listeners = new Set<(event: AgentEvent) => void>();
  const libraryListeners = new Set<Parameters<typeof window.studio.library.onChange>[0]>();
  const start = mock(async () => { throw new Error("Unexpected synthetic Agent start"); });
  const speak = mock(async () => { throw new Error("Unexpected synthetic speech"); });
  const transcribe = mock(async () => { throw new Error("Unexpected synthetic transcription"); });
  Object.assign(window.studio, { platform: "web" });
  Object.assign(window.studio.library, { onChange: (listener: Parameters<typeof window.studio.library.onChange>[0]) => {
    libraryListeners.add(listener);
    return () => { libraryListeners.delete(listener); };
  } });
  Object.assign(window.studio.books, { open: mock(async () => ({ ok: true, data: { book, chapters: [], chapterReadIssues: [] } })) });
  const ambient = mock(async (bookId: string) => {
    await release.promise;
    return { ok: true as const, data: {
      book: { id: bookId, title: book.title, stage: "drafting" },
      chapter: null, progress: { chapters: 0, words: 0, lastOrder: 0 },
      lastChange: null, lastSaid: null, working: false, say: "Synthetic empty book.",
      actions: [{ id: "where_am_i", label: "Where am I", spoken: "where am I", available: true }]
    } };
  });
  Object.assign(window.studio.agent, {
    start,
    onEvent: (listener: (event: AgentEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    ambient
  });
  Object.assign(window.studio.voice, { speak, transcribe });
  const restore: Array<() => void> = [];
  const override = (target: object, key: PropertyKey, descriptor: PropertyDescriptor) => {
    const prior = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, configurable: true });
    restore.push(() => { if (prior) Object.defineProperty(target, key, prior); else Reflect.deleteProperty(target, key); });
  };
  let cover = false, clipAdd = false, caretFallback = false;
  const box = (node: HTMLElement): DOMRect => {
    if (!node.isConnected || node.hidden) return new DOMRect(0, 0, 0, 0);
    const id = node.getAttribute("data-testid");
    if (caretFallback && id === "ambient-floating-conversation-fallback") return new DOMRect(12, 180, 544, 132);
    if (caretFallback && id === "ambient-input" && node.closest('[data-testid="ambient-floating-conversation-fallback"]'))
      return new DOMRect(72, 250, 420, 44);
    if (node === document.body || node === document.documentElement || node.id === "root" || id === "workspace-view")
      return new DOMRect(0, 0, 568, 320);
    if (id === "workspace-header") return new DOMRect(0, 0, 568, 56);
    if (node.getAttribute("aria-label") === "Back to library") return new DOMRect(8, 6, 44, 44);
    if (id === "mobile-workspace-menu") return new DOMRect(350, 6, 44, 44);
    if (id === "workspace-voice-rail") return new DOMRect(402, 2, 100, 52);
    if (id === "workspace-dictation-target") return new DOMRect(402, 6, 44, 44);
    if (id === "workspace-ambient-avatar-slot") return new DOMRect(450, 2, 52, 52);
    if (id === "save-status") return cover ? new DOMRect(450, 6, 110, 44) : new DOMRect(510, 6, 50, 44);
    if (node.closest('[data-testid="workspace-header"]') && node.tagName === "H1") return new DOMRect(60, 8, 270, 24);
    if (node.closest('[data-testid="workspace-header"]') && node.tagName === "P") return new DOMRect(60, 32, 270, 16);
    if (node.classList.contains("workspace-empty-book")) return new DOMRect(46, 72, 476, 216);
    if (id === "workspace-empty-add-chapter") return new DOMRect(204, clipAdd ? 286 : 238, 160, 44);
    if (node.matches("main.workspace-main, main.workspace-main > section.thin-scroll")) {
      const panel = document.querySelector<HTMLElement>('[data-testid="ambient-panel"]');
      return new DOMRect(12, 56, 544, panel?.hidden ? 264 : 204);
    }
    if (id === "floating-voice-avatar-open") {
      const host = node.closest<HTMLElement>('[data-testid="floating-voice-avatar"]');
      if (host) return new DOMRect(Number.parseFloat(host.style.left), Number.parseFloat(host.style.top),
        Number.parseFloat(host.style.width), Number.parseFloat(host.style.height));
    }
    return new DOMRect(0, 0, 0, 0);
  };
  const inside = (node: HTMLElement, x: number, y: number) => {
    const r = box(node);
    return r.width > 0 && r.height > 0 && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  };
  const hits = (x: number, y: number): HTMLElement[] => {
    const root = document.getElementById("root");
    if (!root) return [];
    const avatar = document.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
    const header = root.querySelector<HTMLElement>('[data-testid="workspace-header"]');
    const slot = header?.querySelector<HTMLElement>('[data-testid="workspace-ambient-avatar-slot"]');
    return [avatar, ...Array.from(root.querySelectorAll<HTMLElement>("button,[role=status],h1,p")), slot, header, root]
      .filter((node): node is HTMLElement => !!node && inside(node, x, y));
  };
  override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return box(this); } });
  override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
    const r = box(this); return r.width > 0 && r.height > 0 ? [r] : [];
  } });
  override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) { return box(this).width; } });
  override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return box(this).height; } });
  override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
  override(HTMLElement.prototype, "clientTop", { get: () => 0 });
  override(document, "elementFromPoint", { value: (x: number, y: number) => hits(x, y)[0] ?? null });
  override(document, "elementsFromPoint", { value: hits });
  override(window, "innerWidth", { value: 568 });
  override(window, "innerHeight", { value: 320 });
  override(window, "visualViewport", { value: {
    // A two-pixel change outside the reserved 450..502 slot changes the measured
    // viewport signature while leaving its exact safe rectangle and paint intact.
    get width() { return document.querySelector('[data-testid="floating-voice-avatar-open"][aria-expanded="true"]') ? 566 : 568; },
    height: 320, scale: 1, offsetLeft: 0, offsetTop: 0,
    addEventListener: () => {}, removeEventListener: () => {}
  } });
  override(window, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} } });
  try {
    const view = renderWorkspace({}, child => React.createElement("div", {
      id: "root", style: { padding: "0px", "--touch-target": "44px", "--space-1": "4px", "--space-2": "8px" } as React.CSSProperties
    }, child));
    await view.findByRole("heading", { name: "An empty book" });
    const panel = view.getByTestId("ambient-panel");
    const main = view.getByTestId("workspace-view").querySelector("main");
    if (!(main instanceof HTMLElement)) throw new Error("Missing exact Workspace main");
    const waitForCheckedAvatar = (stage: "initial-idle" | "cover-clear" | "foreign-stop" | "external-refresh" | "explicit-collapse") =>
      testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"), {
        onTimeout(error) {
          try {
            const avatars = view.queryAllByTestId("floating-voice-avatar-open");
            const portals = document.querySelectorAll('[data-testid="ambient-idle-avatar-portal"]');
            const fallbacks = view.queryAllByTestId("ambient-floating-conversation-fallback");
            const adds = view.queryAllByTestId("workspace-empty-add-chapter");
            const add = adds.length === 1 ? adds[0] : null;
            const target = add?.getBoundingClientRect();
            const focus = document.activeElement;
            const toggles = view.queryAllByTestId("ambient-toggle");
            const presentation = panel.getAttribute("data-ambient-presentation");
            const finiteCount = (count: number) => count === 0 ? "0" : count === 1 ? "1" : "many";
            const witness = {
              stage,
              presentation: presentation === "launcher" || presentation === "floating-avatar" ||
                presentation === "floating-conversation-fallback" ? presentation : "other",
              panel: !panel.isConnected ? "detached" : panel.hidden ? "hidden" : "shown",
              avatar: finiteCount(avatars.length), portal: finiteCount(portals.length), fallback: finiteCount(fallbacks.length),
              adds: finiteCount(adds.length),
              addBox: target?.height === 44 ? target.y === 238 ? "normal" : target.y === 286 ? "clipped" : "other" : "unknown",
              addHit: !!add && !!target && document.elementFromPoint(target.x + target.width / 2, target.y + target.height / 2) === add,
              focus: focus === document.body ? "body" : focus === panel ? "panel" :
                toggles.length === 1 && focus === toggles[0] ? "launcher-toggle" :
                focus && panel.contains(focus) ? "panel-descendant" :
                avatars.some(node => node === focus) ? "avatar" : add && focus === add ? "add" : "other",
              external: finiteCount(view.queryAllByTestId("external-change").length),
              viewport: window.visualViewport?.width === 568 ? "idle-width" : window.visualViewport?.width === 566 ? "expanded-width" : "other",
              cover, clipAdd
            };
            return new Error(`[checked-empty-avatar-wait] ${JSON.stringify(witness)}`, { cause: error });
          } catch {
            return new Error(`[checked-empty-avatar-wait] stage=${stage} witness=unknown`, { cause: error });
          }
        }
      });
    expect(panel.hidden).toBe(false);
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(main.getBoundingClientRect().height).toBe(204);
    expect(view.getByTestId("workspace-dictation-target").childNodes.length).toBe(0);
    expect(view.queryByRole("button", { name: "Start dictation" })).toBeNull();
    await testing.act(async () => { release.resolve(); });
    await waitForCheckedAvatar("initial-idle");
    const avatar = view.getByTestId("floating-voice-avatar-open");
    expect(panel.hidden).toBe(true);
    const avatarBox = avatar.getBoundingClientRect();
    expect([avatarBox.x, avatarBox.y, avatarBox.width, avatarBox.height]).toEqual([454, 6, 44, 44]);
    expect(document.elementFromPoint(476, 28) === avatar).toBe(true);
    expect(main.getBoundingClientRect().height).toBe(264);
    const add = view.getByTestId("workspace-empty-add-chapter");
    expect(add === view.getByRole("button", { name: "Add chapter" })).toBe(true);
    expect(add.getBoundingClientRect().height).toBe(44);
    expect(document.elementFromPoint(284, 260) === add).toBe(true);
    expect(view.getByTestId("mobile-workspace-menu")).toBeTruthy();
    // No fit must restore the ordinary local row, never hide access behind a closed menu.
    cover = true;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.hidden).toBe(false));
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(main.getBoundingClientRect().height).toBe(204);
    cover = false;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await waitForCheckedAvatar("cover-clear");
    // Post-suppression actual Add clipping revokes the candidate rather than hiding access.
    clipAdd = true;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.hidden).toBe(false));
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    // A foreign active event revokes the current checked idle immediately.
    await testing.act(async () => {
      for (const listener of [...listeners]) listener({ type: "text", turnId: "synthetic-foreign-turn", delta: "Work pending" });
    });
    expect(panel.hidden).toBe(false);
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    clipAdd = false;
    await testing.act(async () => {
      for (const listener of [...listeners]) listener({ type: "stopped", turnId: "synthetic-foreign-turn" });
    });
    await waitForCheckedAvatar("foreign-stop");
    const staleAvatar = view.getByTestId("floating-voice-avatar-open");
    expect(document.elementFromPoint(476, 28) === staleAvatar).toBe(true);
    // Invalidate the saved parent before the old native occurrence can open.
    await testing.act(async () => {
      for (const listener of libraryListeners) listener({ paths: ["synthetic.md"], at: NOW });
      staleAvatar.click();
    });
    await testing.waitFor(() => expect(panel.hidden).toBe(false));
    expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
    expect(staleAvatar.isConnected).toBe(false);
    const notice = await view.findByTestId("external-change");
    testing.fireEvent.click(testing.within(notice).getByRole("button", { name: "Refresh" }));
    await waitForCheckedAvatar("external-refresh");
    let currentAvatar = view.getByTestId("floating-voice-avatar-open");
    expect(currentAvatar === staleAvatar).toBe(false);
    expect(document.elementFromPoint(476, 28) === currentAvatar).toBe(true);
    currentAvatar.focus();
    expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
    const { measureAmbientIdleAvatar, verifyAmbientIdleAvatarPaint } = await import("@ai-book-studio/app/lib/ambient-idle-avatar");
    const exactHost = currentAvatar.closest<HTMLElement>('[data-testid="ambient-idle-avatar-portal"]');
    if (!exactHost?.isConnected) throw new Error("Missing exact current avatar portal");
    // Independent geometry witness on the mounted DOM. This fixture receipt is
    // never supplied to the mounted product's actual parent or action reader.
    const geometryFixtureReceipt = Object.freeze({});
    const readGeometryFixtureReceipt = () => geometryFixtureReceipt;
    const beforeGeometry = measureAmbientIdleAvatar(panel, exactHost, undefined, readGeometryFixtureReceipt);
    if (!beforeGeometry) throw new Error("Missing exact pre-open avatar geometry");
    expect(verifyAmbientIdleAvatarPaint(exactHost, beforeGeometry) === currentAvatar).toBe(true);
    expect(window.visualViewport?.width).toBe(568);
    const probes: HTMLElement[] = [], refusals: string[] = [];
    const observe = (node: Node) => {
      if (!(node instanceof HTMLElement)) return;
      for (const candidate of [node, ...node.querySelectorAll<HTMLElement>(
        '[data-testid="floating-voice-conversation-card"],[data-testid="ambient-floating-conversation-fallback"]')]) {
        if (candidate.matches('[data-testid="floating-voice-conversation-card"]') && !probes.includes(candidate)) probes.push(candidate);
        if (candidate.matches('[data-testid="ambient-floating-conversation-fallback"]')) {
          const reason = candidate.getAttribute("data-voice-layer-refusal");
          if (reason) refusals.push(reason);
        }
      }
    };
    const openingObserver = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) observe(node);
        if (record.type === "attributes") observe(record.target);
      }
    });
    openingObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-voice-layer-refusal"] });
    let observedExpanded: HTMLElement | null = null;
    try {
      testing.fireEvent.click(currentAvatar);
      observedExpanded = await view.findByTestId("ambient-floating-conversation-fallback");
      await testing.waitFor(() => expect(probes.length).toBeGreaterThan(0));
      // The synthetic model intentionally has no real card bounds. Passing the
      // source handoff must reach actual measurement, not claim a fitting card.
      expect(observedExpanded.getAttribute("data-voice-layer-refusal")).toBe("invalid-geometry");
      expect(observedExpanded.getAttribute("data-voice-layer-refusal-stage")).toBe("safe-geometry");
      expect(observedExpanded.getAttribute("data-voice-layer-empty-owner-refusal")).toBeNull();
      expect(refusals).not.toContain("avatar-unavailable");
      expect(window.visualViewport?.width).toBe(566);
      const afterGeometry = measureAmbientIdleAvatar(panel, exactHost, undefined, readGeometryFixtureReceipt);
      if (!afterGeometry) throw new Error("Missing exact post-open avatar geometry");
      expect(afterGeometry.signature).not.toBe(beforeGeometry.signature);
      expect(afterGeometry.placement).toEqual(beforeGeometry.placement);
      expect(afterGeometry.header === beforeGeometry.header && afterGeometry.region === beforeGeometry.region &&
        afterGeometry.portalTarget === beforeGeometry.portalTarget &&
        afterGeometry.sourceNodes.length === beforeGeometry.sourceNodes.length &&
        afterGeometry.sourceNodes.every((node, index) => node === beforeGeometry.sourceNodes[index])).toBe(true);
      expect(verifyAmbientIdleAvatarPaint(exactHost, afterGeometry) === currentAvatar).toBe(true);
    } finally { openingObserver.disconnect(); }
    if (!observedExpanded) throw new Error("Missing actual expanded fallback");
    let expanded = observedExpanded;
    expect(testing.within(expanded).getByTestId("ambient-floating-conversation-collapse")).toBeTruthy();
    expect(view.queryByTestId("floating-voice-conversation-card")).toBeNull();
    // Even while the empty expanded layer has no fit, the exact same current avatar
    // may remain independently exposed; the idle predicate is not reused as active authority.
    expect(view.getByTestId("floating-voice-avatar-open") === currentAvatar).toBe(true);
    expect(document.elementFromPoint(476, 28) === currentAvatar).toBe(true);
    // A clipped current Add target invalidates the exact expanded native source.
    // Re-exposing the same geometry must not revive that already retired visit.
    clipAdd = true;
    // Scroll schedules the existing geometry readers without the Layer's
    // deliberate viewport-resize retry. Observe a real queued synthetic frame.
    await testing.act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    });
    await testing.waitFor(() => expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull());
    expect(currentAvatar.isConnected).toBe(false);
    expect(view.queryByTestId("floating-voice-conversation-card")).toBeNull();
    expect(view.getAllByTestId("ambient-floating-conversation-fallback")).toHaveLength(1);
    clipAdd = false;
    await testing.act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    });
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(view.queryByTestId("floating-voice-conversation-card")).toBeNull();
    const currentFallbacks = view.getAllByTestId("ambient-floating-conversation-fallback");
    expect(currentFallbacks).toHaveLength(1);
    if (!currentFallbacks[0]?.isConnected) throw new Error("Missing current retained fallback");
    expect(view.getByTestId("ambient-panel") === panel).toBe(true);
    expanded = currentFallbacks[0];
    const currentAdd = view.getByTestId("workspace-empty-add-chapter");
    if (!(currentAdd instanceof HTMLButtonElement) || !currentAdd.isConnected) throw new Error("Missing current checked Add");
    testing.fireEvent.click(testing.within(expanded).getByTestId("ambient-floating-conversation-collapse"));
    // The retired avatar cannot receive close focus. The real surviving local
    // launcher owns focus and must not be hidden while that ownership continues.
    await testing.waitFor(() => {
      const launcher = view.getByTestId("ambient-toggle");
      expect(launcher.isConnected && launcher instanceof HTMLButtonElement && panel.contains(launcher)).toBe(true);
      expect(document.activeElement === launcher).toBe(true);
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      expect(panel.hidden).toBe(false);
      expect(view.getByTestId("ambient-panel") === panel).toBe(true);
      expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
      expect(view.queryByTestId("floating-voice-conversation-card")).toBeNull();
      expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
    });
    // A normal focus departure to the actual surviving Add does not invoke it.
    // Observe another real idle status through the existing mocked terminal route.
    expect(view.getByTestId("workspace-empty-add-chapter") === currentAdd).toBe(true);
    expect(document.elementFromPoint(284, 260) === currentAdd).toBe(true);
    await testing.act(async () => { currentAdd.focus(); });
    expect(document.activeElement === currentAdd).toBe(true);
    const readsBefore = ambient.mock.calls.length;
    await testing.act(async () => {
      for (const listener of [...listeners]) listener({ type: "stopped", turnId: "synthetic-collapse-idle-refresh" });
    });
    expect(ambient.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(ambient.mock.calls.at(-1)?.[0]).toBe(BOOK);
    await waitForCheckedAvatar("explicit-collapse");
    expect(document.activeElement === currentAdd).toBe(true);
    expect(window.studio.chapters.create).not.toHaveBeenCalled();
    const freshAvatar = view.getByTestId("floating-voice-avatar-open");
    expect(freshAvatar === currentAvatar).toBe(false);
    currentAvatar = freshAvatar;
    currentAvatar.focus();
    testing.fireEvent.click(currentAvatar);
    expanded = await view.findByTestId("ambient-floating-conversation-fallback");
    expect(view.getByTestId("floating-voice-avatar-open") === currentAvatar).toBe(true);
    // The real existing status refresh observes B even if A is restored before a paint.
    // The expanded slot may not revive from A's nominally matching parent/bridge values.
    const originalBridge = window.studio;
    try {
      await testing.act(async () => {
        Object.defineProperty(window, "studio", { configurable: true, writable: true, value: { ...originalBridge } });
        for (const listener of [...listeners]) listener({ type: "stopped", turnId: "synthetic-bridge-change" });
        Object.defineProperty(window, "studio", { configurable: true, writable: true, value: originalBridge });
      });
    } finally {
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: originalBridge });
    }
    await testing.waitFor(() => expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull());
    await testing.act(async () => {
      for (const listener of libraryListeners) listener({ paths: ["synthetic.md"], at: NOW });
    });
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(currentAvatar.isConnected).toBe(false);
    expect(view.getByTestId("ambient-floating-conversation-fallback") === expanded).toBe(true);
    const laterNotice = await view.findByTestId("external-change");
    testing.fireEvent.click(testing.within(laterNotice).getByRole("button", { name: "Dismiss" }));
    expect(view.getByTestId("ambient-floating-conversation-fallback") === expanded).toBe(true);
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    // The current actual empty owner no longer has a qualified floating slot.
    // Its visible fallback must retain the same local draft and exact caret.
    caretFallback = true;
    let field = testing.within(expanded).getByTestId("ambient-input") as HTMLInputElement;
    testing.fireEvent.change(field, { target: { value: "Keep this exact draft" } });
    field.focus();
    field.setSelectionRange(5, 9);
    testing.fireEvent.click(testing.within(expanded).getByTestId("ambient-floating-conversation-collapse"));
    await testing.waitFor(() => expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull());
    let local = view.getByTestId("ambient-toggle");
    local.focus();
    testing.fireEvent.click(local);
    let fallback = await view.findByTestId("ambient-floating-conversation-fallback");
    field = testing.within(fallback).getByTestId("ambient-input") as HTMLInputElement;
    expect(field.value).toBe("Keep this exact draft");
    await testing.waitFor(() => expect(document.activeElement === field).toBe(true));
    expect(field.selectionStart).toBe(5);
    expect(field.selectionEnd).toBe(9);
    field.setSelectionRange(2, 7);
    testing.fireEvent.click(testing.within(fallback).getByTestId("ambient-floating-conversation-collapse"));
    await testing.waitFor(() => expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull());
    const back = view.getByRole("button", { name: "Back to library" });
    back.focus();
    expect(document.activeElement === back).toBe(true);
    local = view.getByTestId("ambient-toggle");
    // No opener focus ownership: the same draft may render, but must not steal focus.
    testing.fireEvent.click(local);
    fallback = await view.findByTestId("ambient-floating-conversation-fallback");
    field = testing.within(fallback).getByTestId("ambient-input") as HTMLInputElement;
    expect(field.value).toBe("Keep this exact draft");
    await testing.act(async () => { await Promise.resolve(); });
    expect(document.activeElement === back).toBe(true);
    field.focus();
    field.setSelectionRange(3, 7);
    testing.fireEvent.click(testing.within(fallback).getByTestId("ambient-floating-conversation-collapse"));
    await testing.waitFor(() => expect(view.queryByTestId("ambient-floating-conversation-fallback")).toBeNull());
    local = view.getByTestId("ambient-toggle");
    local.focus();
    const invalidated: HTMLInputElement[] = [];
    let selectionWrites = 0;
    const invalidateDuringFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.dataset.testid !== "ambient-input" ||
          !target.closest('[data-testid="ambient-floating-conversation-fallback"]') || invalidated.length) return;
      invalidated.push(target);
      target.readOnly = true;
      const original = target.setSelectionRange.bind(target);
      Object.defineProperty(target, "setSelectionRange", { configurable: true, value: (...args: Parameters<typeof original>) => {
        selectionWrites++;
        original(...args);
      } });
    };
    document.addEventListener("focusin", invalidateDuringFocus);
    try {
      testing.fireEvent.click(local);
      fallback = await view.findByTestId("ambient-floating-conversation-fallback");
      field = testing.within(fallback).getByTestId("ambient-input") as HTMLInputElement;
      await testing.waitFor(() => expect(invalidated.length).toBe(1));
      expect(invalidated[0] === field).toBe(true);
      expect(field.readOnly).toBe(true);
      expect(field.value).toBe("Keep this exact draft");
      expect(selectionWrites).toBe(0);
    } finally {
      document.removeEventListener("focusin", invalidateDuringFocus);
      for (const target of invalidated) {
        target.readOnly = false;
        Reflect.deleteProperty(target, "setSelectionRange");
      }
    }
    expect(start).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    testing.cleanup();
    for (const reset of restore.reverse()) reset();
  }
});

describe("Workspace Ambient More navigation receipt (synthetic DOM geometry)", () => {
  test("only the committed exact current physical owner gets a stable positive launcher or menu receipt", () => {
    const workspace = document.createElement("div");
    workspace.dataset.testid = "workspace-view";
    const launcher = document.createElement("button");
    launcher.dataset.testid = "mobile-more";
    const anchor = document.createElement("span");
    workspace.append(launcher, anchor);
    const frame = document.createElement("div");
    frame.id = "root";
    frame.style.padding = "0px";
    frame.style.overflow = "visible";
    frame.append(workspace);
    document.body.append(frame);
    const menu = document.createElement("div");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-modal", "true");
    menu.dataset.slot = "dialog-content";
    menu.dataset.state = "open";
    menu.dataset.moreMenuEpoch = "8";
    const control = document.createElement("button");
    control.dataset.testid = "more-reading-actions";
    menu.append(control);
    // Happy DOM has no real layout. Model finite geometry/hit identity only; never claim native pixels.
    let launcherRect = new DOMRect(4, 4, 44, 44);
    for (const node of [launcher, control, menu]) {
      node.style.overflow = "visible";
      node.getBoundingClientRect = () => node === launcher ? launcherRect : new DOMRect(4, 4, 44, 44);
      node.getClientRects = () => [node.getBoundingClientRect()] as unknown as DOMRectList;
      Object.defineProperty(node, "checkVisibility", { configurable: true, value: () => true });
    }
    let hit: HTMLElement = launcher;
    let clipNearEdge = false;
    const oldHit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    const oldViewport = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: {
      width: 800, height: 600, scale: 1, offsetLeft: 0, offsetTop: 0
    } });
    Object.defineProperty(document, "elementFromPoint", { configurable: true,
      value: (x: number) => clipNearEdge && x < 8 ? workspace : hit });
    let current = true, platformQualified = true, menuEpoch = "8", menuNode: HTMLDivElement | null = null;
    let shortHandoff: AmbientShortMoreHandoff | null = null;
    const changed = mock(() => {});
    const registration = mock(() => {});
    const access = createWorkspaceAmbientMoreOwner(BOOK, CHAPTERS[0]!.id, () => ({
      workspace, launcher, menu: menuNode, menuEpoch, current, platformQualified, shortHandoff
    }), registration);
    const offer = { owner: {}, bookId: BOOK, chapterId: CHAPTERS[0]!.id, anchor, open: mock(() => true) };
    const unsubscribe = access.subscribe(changed);
    const cleanup = access.register(offer);
    try {
      expect(access.read(offer)).toBeNull();
      access.commit(offer);
      const initial = access.read(offer);
      if (!initial) throw new Error("Missing positive committed launcher receipt");
      expect(initial.mode).toBe("launcher");
      expect(initial.control === launcher && initial.launcher === launcher).toBe(true);
      expect(initial.workspaceOwner === access.workspaceOwner && access.read(offer) === initial).toBe(true);
      const impostor = { ...offer, owner: {} };
      const otherCleanup = access.register(impostor);
      expect(access.read(impostor)).toBeNull();
      otherCleanup();
      expect(access.read(offer) === initial).toBe(true);
      for (const [attribute, value] of [["aria-disabled", "true"], ["tabindex", "-1"], ["hidden", ""], ["inert", ""]] as const) {
        launcher.setAttribute(attribute, value);
        expect(access.read(offer)).toBeNull(); // Semantic changes invalidate an existing positive receipt.
        const before = changed.mock.calls.length;
        access.refresh();
        expect(changed.mock.calls.length).toBe(before + 1);
        launcher.removeAttribute(attribute);
        access.refresh();
        expect(access.read(offer)?.mode).toBe("launcher");
      }
      hit = workspace;
      expect(access.read(offer)).toBeNull(); // stale positive is refused before a refresh/poll.
      access.refresh();
      hit = launcher;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("launcher");
      clipNearEdge = true; // center still hits, but one required near-edge sample is obstructed.
      expect(access.read(offer)).toBeNull();
      clipNearEdge = false;
      access.refresh();
      launcherRect = new DOMRect(780, 4, 44, 44);
      expect(access.read(offer)).toBeNull(); // full target exceeds the real visual viewport.
      launcherRect = new DOMRect(4, 4, 44, 44);
      access.refresh();
      expect(access.read(offer)?.mode).toBe("launcher");
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      const inMenu = access.read(offer);
      if (!inMenu) throw new Error("Missing exact current More item receipt");
      expect(inMenu.mode).toBe("menu");
      expect(inMenu.control === control && inMenu.launcher === launcher && inMenu.menuEpoch === "8").toBe(true);
      menuEpoch = "9";
      expect(access.read(offer)).toBeNull();
      menu.dataset.moreMenuEpoch = "9";
      access.refresh();
      expect(access.read(offer)?.menuEpoch).toBe("9");
      current = false;
      expect(access.read(offer)).toBeNull();
      current = true;
      platformQualified = false;
      access.refresh();
      expect(access.read(offer)).toBeNull(); // Native geometry is not inferred from a DOM mock.
      platformQualified = true;
      menu.remove();
      menuNode = null;
      hit = launcher;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("launcher");

      // Short navigation is not the direct More launcher. Only a separately
      // supplied, exact linked current handoff may qualify its actual More item.
      launcher.dataset.testid = "mobile-workspace-menu";
      launcher.setAttribute("aria-haspopup", "dialog");
      access.refresh();
      expect(access.read(offer)).toBeNull();
      let link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)).toBeNull(); // unseen nested menu is no closed-route receipt.
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      const linked = access.read(offer);
      expect(linked?.mode).toBe("menu");
      expect(linked?.shortHandoff === shortHandoff).toBe(true);
      expect(linked?.control === control).toBe(true);
      clipNearEdge = true;
      expect(access.read(offer)).toBeNull();
      clipNearEdge = false;
      access.refresh();
      expect(access.read(offer)?.shortHandoff === shortHandoff).toBe(true);
      const duplicate = document.createElement("button");
      duplicate.dataset.testid = "more-reading-actions";
      menu.append(duplicate);
      expect(access.read(offer)).toBeNull();
      duplicate.remove();
      access.refresh();
      // An observed actual open-menu epoch mismatch is sticky even if
      // the trusted context and physical node have not changed.
      menu.dataset.moreMenuEpoch = "10";
      expect(access.read(offer)).toBeNull();
      menu.dataset.moreMenuEpoch = "9";
      access.refresh();
      expect(access.read(offer)).toBeNull();
      link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      // Same-epoch physical action replacement retires the old link even
      // if a lookalike takes its coordinates and the original later returns.
      control.replaceWith(duplicate);
      expect(access.read(offer)).toBeNull();
      duplicate.replaceWith(control);
      access.refresh();
      expect(access.read(offer)).toBeNull();
      link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      // An ordinary menu disappearance without the accepted return phase
      // cannot later manufacture a return receipt for that same link.
      menu.remove();
      menuNode = null;
      hit = launcher;
      expect(access.read(offer)).toBeNull();
      shortHandoff = Object.freeze({ link, phase: "return", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)).toBeNull();
      link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      // First observing a return only after the physical menu disappeared
      // is not evidence that the accepted action advanced while it was open.
      menu.remove();
      menuNode = null;
      hit = launcher;
      shortHandoff = Object.freeze({ link, phase: "return", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)).toBeNull();
      link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      // The real DOM epoch must match at the first return observation,
      // independently of the unchanged trusted context epoch.
      menu.dataset.moreMenuEpoch = "10";
      shortHandoff = Object.freeze({ link, phase: "return", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)).toBeNull();
      menu.remove();
      menuNode = null;
      hit = launcher;
      access.refresh();
      expect(access.read(offer)).toBeNull();
      menu.dataset.moreMenuEpoch = "9";
      link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      // Even after the first accepted return observation, an open actual
      // menu epoch mismatch retires the link before ordinary close.
      shortHandoff = Object.freeze({ link, phase: "return", launcher, menuEpoch: "9" });
      access.refresh();
      menu.dataset.moreMenuEpoch = "10";
      access.refresh();
      menu.dataset.moreMenuEpoch = "9";
      menu.remove();
      menuNode = null;
      hit = launcher;
      access.refresh();
      expect(access.read(offer)).toBeNull();
      link = Object.freeze({});
      shortHandoff = Object.freeze({ link, phase: "menu", launcher, menuEpoch: "9" });
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      // The trusted Workspace may advance this link only after an actual
      // accepted Reading click. With the dialog still present, return refuses.
      shortHandoff = Object.freeze({ link, phase: "return", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)).toBeNull();
      // Even a visually closed marker cannot authorize while the pinned
      // physical owner remains connected during ordinary teardown.
      menu.dataset.state = "closed";
      hit = launcher;
      access.refresh();
      expect(access.read(offer)).toBeNull();
      menu.remove();
      menu.dataset.state = "open";
      menuNode = null;
      hit = launcher;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("launcher");
      expect(access.read(offer)?.shortHandoff === shortHandoff).toBe(true);
      // Once this current link observes an epoch/owner loss it cannot revive.
      menuEpoch = "10";
      expect(access.read(offer)).toBeNull();
      menuEpoch = "9";
      access.refresh();
      expect(access.read(offer)).toBeNull();
      // A return without the linked positively measured menu is never admitted.
      shortHandoff = Object.freeze({ link: Object.freeze({}), phase: "return", launcher, menuEpoch: "9" });
      access.refresh();
      expect(access.read(offer)).toBeNull();
      // An observed current menu owner loss retires that object, even if it returns.
      const nextLink = Object.freeze({});
      shortHandoff = Object.freeze({ link: nextLink, phase: "menu", launcher, menuEpoch: "9" });
      document.body.append(menu);
      menuNode = menu;
      hit = control;
      access.refresh();
      expect(access.read(offer)?.mode).toBe("menu");
      current = false;
      expect(access.read(offer)).toBeNull();
      current = true;
      access.refresh();
      expect(access.read(offer)).toBeNull();
      cleanup();
      expect(access.read(offer)).toBeNull();
      expect(changed).toHaveBeenCalled();
      expect(offer.open).not.toHaveBeenCalled(); // Registration/receipt never starts or opens a session.
    } finally {
      cleanup();
      access.dispose();
      unsubscribe();
      menu.remove();
      frame.remove();
      if (oldViewport) Object.defineProperty(window, "visualViewport", oldViewport);
      else Reflect.deleteProperty(window, "visualViewport");
      if (oldHit) Object.defineProperty(document, "elementFromPoint", oldHit);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  });
});

describe("dedicated workspace book tool windows", () => {
  test("desktop and compact launch actual windows, detach them on close and preserve continuation input", async () => {
    mediaMatches = true;
    studio();
    const view = renderWorkspace();
    await openBook(view);
    const manuscript = view.getByTestId("manuscript-text");
    expect(view.queryByRole("button", { name: "Open reader review" })).toBeNull();
    expect(view.queryByRole("button", { name: "Saved reviews" })).toBeNull();
    expect(view.queryByRole("textbox", { name: "Campaign identity" })).toBeNull();
    const desktop = view.getByTestId("open-book-tools");

    const openTool = async (launcher: HTMLElement, name: string) => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      const more = await view.findByRole("dialog", { name: "More" });
      testing.fireEvent.click(testing.within(more).getByRole("button", { name }));
      await until(() => view.queryByRole("dialog", { name: "More" }) === null, "More to close");
      const tool = await view.findByRole("dialog", { name });
      await until(() => tool.contains(document.activeElement), "the tool window to receive focus");
      return tool;
    };
    const closeTool = async (tool: HTMLElement, launcher: HTMLElement) => {
      testing.fireEvent.click(testing.within(tool).getByRole("button", { name: "Close" }));
      await until(() => !tool.isConnected, "the tool window to detach");
      await until(() => document.activeElement === launcher, "the current Book tools launcher to receive focus");
      expect(launcher.closest('[aria-hidden="true"]')).toBeNull();
      expect(document.body.style.pointerEvents).not.toBe("none");
    };
    for (const name of ["Reader review", "Saved reviews", "Planning"]) {
      const tool = await openTool(desktop, name);
      await closeTool(tool, desktop);
    }
    const first = await openTool(desktop, "Continuation check-in");
    const input = testing.within(first).getByRole("textbox", { name: "Campaign identity" }) as HTMLInputElement;
    testing.fireEvent.change(input, { target: { value: "synthetic-campaign" } });
    await testing.act(async () => {
      mediaMatches = false;
      for (const listener of mediaListeners) listener();
    });
    const compact = view.getByTestId("mobile-more");
    await closeTool(first, compact);
    expect(input.isConnected).toBe(false);
    const second = await openTool(compact, "Continuation check-in");
    expect(testing.within(second).getByRole("textbox", { name: "Campaign identity" }) === input).toBe(true);
    expect(input.value).toBe("synthetic-campaign");
    await testing.act(async () => {
      mediaMatches = true;
      for (const listener of mediaListeners) listener();
    });
    await closeTool(second, desktop);
    expect(view.getByTestId("manuscript-text") === manuscript).toBe(true);
    expect(view.queryByRole("textbox", { name: "Campaign identity" })).toBeNull();
  });
});

/**
 * Hold only the pinned Radix FocusScope close event on this actual DOM instance.
 * Radix still detaches the scope; a later delivery uses its retained listener on
 * the old node, with a fresh cancelable event and the original currentTarget.
 */
function holdDialogClose(dialog: HTMLElement) {
  const eventName = "focusScope.autoFocusOnUnmount";
  const target: Pick<EventTarget, "addEventListener" | "removeEventListener" | "dispatchEvent"> = dialog;
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  const dispatch = target.dispatchEvent.bind(target);
  let listener: EventListenerOrEventListenerObject | null = null;
  let held = false;
  const addSpy = spyOn(target, "addEventListener").mockImplementation((type, callback, options) => {
    if (type === eventName) listener = callback;
    add(type, callback, options);
  });
  try {
    const dispatchSpy = spyOn(target, "dispatchEvent").mockImplementation((event) => {
      if (event.type === eventName) {
        held = true;
        event.preventDefault();
        return false;
      }
      return dispatch(event);
    });
    let restored = false;
    const cleanup = () => {
      if (restored) return;
      restored = true;
      dispatchSpy.mockRestore();
      addSpy.mockRestore();
    };
    return {
      ready: () => held && listener !== null,
      replay: () => {
        const callback = listener;
        if (!held || !callback) throw new Error("Missing held dialog close");
        cleanup();
        add(eventName, callback);
        try {
          return dispatch(new window.Event(eventName, { cancelable: true }));
        } finally {
          remove(eventName, callback);
        }
      },
      cleanup
    };
  } catch (error) {
    addSpy.mockRestore();
    throw error;
  }
}

describe("Agent turn-model provider Settings focus", () => {
  test("transfers the exact options opener across provider Settings and rejects retired close events", async () => {
    studio();
    const listConnections = mock(async () => ({ ok: true, data: [] }));
    const providerTest = mock(async () => ({ ok: true, data: null }));
    const providerStart = mock(async () => ({ ok: true, data: null }));
    Object.assign(window.studio, {
      providers: { list: mock(async () => ({ ok: true, data: [] })) },
      connections: {
        list: listConnections,
        status: mock(async () => ({ ok: true, data: { available: false, backend: "Protected storage", detail: "", connections: 0 } })),
        test: providerTest, startOpenRouter: providerStart
      }
    });
    const view = renderWorkspace();
    await openBook(view);
    testing.fireEvent.click(view.getByTestId("mobile-agent"));
    await view.findByTestId("chat-panel");
    const launcher = view.getByTestId("agent-turn-options");
    const openOptions = async () => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      return view.findByRole("dialog", { name: "Turn options" });
    };
    const openModel = async () => {
      const options = await openOptions();
      testing.fireEvent.click(testing.within(options).getByTestId("agent-turn-model"));
      const model = await view.findByRole("dialog", { name: "Model for this turn" });
      await until(() => !options.isConnected && model.contains(document.activeElement), "model handoff focus");
      await testing.within(model).findByTestId("open-provider-settings");
      return model;
    };
    const openSettings = async (model: HTMLElement) => {
      testing.fireEvent.click(testing.within(model).getByTestId("open-provider-settings"));
      const settings = await view.findByRole("dialog", { name: "Settings" });
      const section = testing.within(settings).getByRole("region", { name: "Provider connections" });
      await until(() => !model.isConnected && document.activeElement === section, "provider section focus");
      expect(settings.getAttribute("data-agent-dialog-epoch")).toBe(model.getAttribute("data-agent-dialog-epoch"));
      return settings;
    };
    const holds: Array<ReturnType<typeof holdDialogClose>> = [];
    const hold = (dialog: HTMLElement) => {
      const gate = holdDialogClose(dialog);
      holds.push(gate);
      return gate;
    };
    try {
      const staleOptions = await openOptions();
      const optionsClose = hold(staleOptions);
      testing.fireEvent.click(testing.within(staleOptions).getByTestId("agent-turn-model"));
      await until(() => !staleOptions.isConnected && optionsClose.ready(), "stale options handoff held");
      const freshOptions = await openOptions();
      expect(freshOptions.getAttribute("data-agent-options-epoch")).not.toBe(staleOptions.getAttribute("data-agent-options-epoch"));
      const freshFocus = document.activeElement;
      await testing.act(async () => { expect(optionsClose.replay()).toBe(false); });
      expect(view.queryByRole("dialog", { name: "Model for this turn" })).toBeNull();
      expect(document.activeElement === freshFocus).toBe(true);
      testing.fireEvent.click(testing.within(freshOptions).getByTestId("agent-options-done"));
      await until(() => !freshOptions.isConnected && document.activeElement === launcher, "fresh options return");

      const oldModel = await openModel();
      const modelClose = hold(oldModel);
      const oldSettings = await openSettings(oldModel);
      await until(modelClose.ready, "retired model close held");
      const providerFocus = document.activeElement;
      await testing.act(async () => { expect(modelClose.replay()).toBe(false); });
      expect(document.activeElement === providerFocus).toBe(true);
      const oldClose = hold(oldSettings);
      testing.fireEvent.click(testing.within(oldSettings).getByRole("button", { name: "Done" }));
      await until(() => !oldSettings.isConnected && oldClose.ready(), "retired Settings close held");

      const currentModel = await openModel();
      expect(currentModel.getAttribute("data-agent-dialog-epoch")).not.toBe(oldModel.getAttribute("data-agent-dialog-epoch"));
      const currentSettings = await openSettings(currentModel);
      const before = document.activeElement;
      await testing.act(async () => { expect(oldClose.replay()).toBe(false); });
      expect(currentSettings.contains(document.activeElement)).toBe(true);
      expect(document.activeElement === before).toBe(true);
      testing.fireEvent.click(testing.within(currentSettings).getByRole("button", { name: "Done" }));
      await until(() => !currentSettings.isConnected && document.activeElement === launcher, "current Agent options focus return");
      expect(view.queryByRole("dialog", { name: "Turn options" })).toBeNull();
      expect(providerTest).not.toHaveBeenCalled();
      expect(providerStart).not.toHaveBeenCalled();
    } finally {
      for (const gate of holds) gate.cleanup();
    }
  });
});

describe("More menu Settings and Notebook focus", () => {
  test("late callbacks from old menu and destination instances cannot consume a newer selection or return focus", async () => {
    studio();
    Object.assign(window.studio, {
      providers: { list: mock(async () => ({ ok: true, data: [] })) },
      connections: {
        list: mock(async () => ({ ok: true, data: [] })),
        status: mock(async () => ({ ok: true, data: { available: false, backend: "Protected storage", detail: "", connections: 0 } }))
      }
    });
    const view = renderWorkspace();
    await openBook(view);
    const compact = view.getByTestId("mobile-more");
    const desktop = view.getByTestId("open-book-tools");
    const holds: Array<ReturnType<typeof holdDialogClose>> = [];
    const hold = (dialog: HTMLElement) => {
      const gate = holdDialogClose(dialog);
      holds.push(gate);
      return gate;
    };
    const openMenu = async () => {
      compact.focus();
      expect(document.activeElement === compact).toBe(true);
      testing.fireEvent.click(compact);
      return view.findByRole("dialog", { name: "More" });
    };
    const choose = (menu: HTMLElement, name: string) => {
      const trigger = testing.within(menu).getByRole("button", { name });
      trigger.focus();
      testing.fireEvent.click(trigger);
    };
    try {
      const oldMenu = await openMenu();
      const oldChoice = hold(oldMenu);
      choose(oldMenu, "Settings");
      await until(() => !oldMenu.isConnected && oldChoice.ready(), "old menu close held");

      const newMenu = await openMenu();
      expect(newMenu.getAttribute("data-more-menu-epoch") === oldMenu.getAttribute("data-more-menu-epoch")).toBe(false);
      const newChoice = hold(newMenu);
      choose(newMenu, "Notebook");
      await until(() => !newMenu.isConnected && newChoice.ready(), "new menu close held");
      await testing.act(async () => {
        expect(oldChoice.replay()).toBe(false);
      });
      expect(view.queryByRole("dialog", { name: "Settings" }) === null).toBe(true);
      expect(view.queryByRole("dialog", { name: "Notebook" }) === null).toBe(true);
      await testing.act(async () => {
        expect(newChoice.replay()).toBe(false);
      });
      const bible = await view.findByRole("dialog", { name: "Notebook" });
      testing.fireEvent.click(testing.within(bible).getByRole("button", { name: "Cancel" }));
      await until(() => !bible.isConnected && document.activeElement === compact, "current Bible return");

      const menu = await openMenu();
      choose(menu, "Settings");
      const oldSettings = await view.findByRole("dialog", { name: "Settings" });
      await until(() => !menu.isConnected && oldSettings.contains(document.activeElement), "old Settings focus");
      const oldClose = hold(oldSettings);
      testing.fireEvent.click(testing.within(oldSettings).getByRole("button", { name: "Done" }));
      await until(() => !oldSettings.isConnected && oldClose.ready(), "old Settings close held");

      const nextMenu = await openMenu();
      choose(nextMenu, "Settings");
      const currentSettings = await view.findByRole("dialog", { name: "Settings" });
      await until(() => !nextMenu.isConnected && currentSettings.contains(document.activeElement), "current Settings focus");
      expect(currentSettings.getAttribute("data-more-dialog-epoch") === oldSettings.getAttribute("data-more-dialog-epoch")).toBe(false);
      const before = document.activeElement;
      await testing.act(async () => {
        expect(oldClose.replay()).toBe(false);
      });
      expect(document.activeElement === before).toBe(true);
      expect(currentSettings.contains(document.activeElement)).toBe(true);
      await testing.act(async () => {
        mediaMatches = true;
        for (const listener of mediaListeners) listener();
      });
      testing.fireEvent.click(testing.within(currentSettings).getByRole("button", { name: "Done" }));
      await until(() => !currentSettings.isConnected && document.activeElement === desktop, "current Settings return after resize");
      expect(view.queryByRole("dialog", { name: "More" }) === null).toBe(true);
    } finally {
      for (const gate of holds) gate.cleanup();
    }
  });


  test("closing either destination returns to the current launcher after resize without reopening More", async () => {
    studio();
    const providers = mock(async () => ({ ok: true, data: [] }));
    const listConnections = mock(async () => ({ ok: true, data: [] }));
    const status = mock(async () => ({ ok: true, data: { available: false, backend: "Protected storage", detail: "", connections: 0 } }));
    const openRouter = mock(async () => ({ ok: true, data: null }));
    const testConnection = mock(async () => ({ ok: true, data: null }));
    Object.assign(window.studio, {
      providers: { list: providers },
      connections: { list: listConnections, status, startOpenRouter: openRouter, test: testConnection }
    });
    const edit = window.studio.books.edit;
    const save = window.studio.chapters.save;
    const view = renderWorkspace();
    await openBook(view);
    const manuscript = view.getByTestId("manuscript-text");
    const compact = view.getByTestId("mobile-more");
    const desktop = view.getByTestId("open-book-tools");
    const initialReads = providers.mock.calls.length;
    const initialStatus = status.mock.calls.length;
    const initialConnections = listConnections.mock.calls.length;
    const menuEpochs = new Set<string>();
    const destinationEpochs = new Set<string>();
    const resize = async (wide: boolean) => {
      await testing.act(async () => {
        mediaMatches = wide;
        for (const listener of mediaListeners) listener();
      });
    };
    const fromMenu = async (name: string, launcher: HTMLElement, wide: boolean, closeName: string) => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      const more = await view.findByRole("dialog", { name: "More" });
      const menuEpoch = more.getAttribute("data-more-menu-epoch");
      if (!menuEpoch) throw new Error("Missing menu focus visit");
      expect(menuEpochs.has(menuEpoch)).toBe(false);
      menuEpochs.add(menuEpoch);
      const trigger = testing.within(more).getByRole("button", { name });
      trigger.focus();
      testing.fireEvent.click(trigger);
      const destination = await view.findByRole("dialog", { name });
      await until(() => !more.isConnected && destination.contains(document.activeElement), "menu handoff focus");
      const destinationEpoch = destination.getAttribute("data-more-dialog-epoch");
      if (!destinationEpoch) throw new Error("Missing destination focus visit");
      expect(destinationEpochs.has(destinationEpoch)).toBe(false);
      destinationEpochs.add(destinationEpoch);
      await resize(wide);
      testing.fireEvent.click(testing.within(destination).getByRole("button", { name: closeName }));
      await until(() => !destination.isConnected && document.activeElement === (wide ? desktop : compact), "destination return focus");
      expect(view.queryByRole("dialog", { name: "More" })).toBeNull();
      expect((wide ? desktop : compact).closest('[aria-hidden="true"]')).toBeNull();
    };

    for (const [name, closeName] of [["Settings", "Done"], ["Notebook", "Cancel"]] as const) {
      await fromMenu(name, compact, true, closeName);
      await fromMenu(name, desktop, false, closeName);
    }

    await resize(true);
    for (const [name, testId, closeName] of [["Settings", "open-settings", "Done"], ["Notebook", "open-story-bible", "Cancel"]] as const) {
      const direct = view.getByTestId(testId);
      direct.focus();
      testing.fireEvent.click(direct);
      const destination = await view.findByRole("dialog", { name });
      await until(() => destination.contains(document.activeElement), "direct dialog focus");
      expect(destination.hasAttribute("data-more-dialog-epoch")).toBe(false);
      testing.fireEvent.click(testing.within(destination).getByRole("button", { name: closeName }));
      await until(() => !destination.isConnected && document.activeElement === direct, "direct launcher return");
    }

    const illustration = view.getByTestId("open-illustration");
    illustration.focus();
    testing.fireEvent.click(illustration);
    const imageDialog = await view.findByRole("dialog", { name: "Illustration" });
    const reconnect = testing.within(imageDialog).getByRole("button", { name: "Open Settings" });
    reconnect.focus();
    testing.fireEvent.click(reconnect);
    const settings = await view.findByRole("dialog", { name: "Settings" });
    expect(settings.hasAttribute("data-more-dialog-epoch")).toBe(false);
    const providerSection = testing.within(settings).getByRole("heading", { name: "Provider connections" }).closest("section");
    if (!providerSection) throw new Error("Missing provider destination");
    await until(() => !imageDialog.isConnected && document.activeElement === providerSection, "provider handoff focus");
    testing.fireEvent.click(testing.within(settings).getByRole("button", { name: "Done" }));
    await until(() => !settings.isConnected, "provider Settings to close");
    // Drain the existing Radix close and shared focus fallback tasks before checking no stale menu return.
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.queryByRole("dialog", { name: "More" })).toBeNull();
    expect(document.activeElement === desktop || document.activeElement === compact).toBe(false);

    expect(providers.mock.calls.length - initialReads).toBe(4);
    expect(status.mock.calls.length - initialStatus).toBe(4);
    expect(listConnections.mock.calls.length - initialConnections).toBe(5);
    expect(openRouter).not.toHaveBeenCalled();
    expect(testConnection).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(view.getByTestId("manuscript-text") === manuscript).toBe(true);
  });
});

describe("explicit agent panel close focus", () => {
  async function runAgentCloseFocus(wide: boolean, returnWide: boolean) {
    mediaMatches = wide;
    studio();
    const view = renderWorkspace();
    await openBook(view);
    const launcher = view.getByTestId(wide ? "toggle-chat" : "mobile-agent");
    launcher.focus();
    testing.fireEvent.click(launcher);
    const chat = await view.findByTestId("chat-panel");
    const close = testing.within(chat).getByRole("button", { name: "Close the writing agent" });
    close.focus();
    await testing.act(async () => {
      mediaMatches = returnWide;
      for (const listener of mediaListeners) listener();
    });
    const returnLauncher = view.getByTestId(returnWide ? "toggle-chat" : "mobile-agent");
    testing.fireEvent.click(close);
    await until(() => view.queryByTestId("chat-panel") === null, "the agent panel to close");
    expect(document.activeElement === returnLauncher).toBe(true);
  }
  test("opens from desktop and restores the desktop launcher", async () => {
    await runAgentCloseFocus(true, true);
  });
  test("opens from compact Agent and restores the compact Agent launcher", async () => {
    await runAgentCloseFocus(false, false);
  });
  test("opens from desktop and restores the compact Agent launcher", async () => {
    await runAgentCloseFocus(true, false);
  });
  test("opens from compact Agent and restores the desktop launcher", async () => {
    await runAgentCloseFocus(false, true);
  });
});

describe("compact Agent sheet layout contract", () => {
  test("the fixed sheet reserves every safe-area edge and the desktop panel resets them", () => {
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    const sheet = css.match(/\.chat-sheet\s*\{([^}]+)\}/)?.[1] ?? "";
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(sheet).toContain(`padding-${edge}: env(safe-area-inset-${edge}, 0px);`);
    }
    expect(sheet).toContain("max-height: 100vh;");
    expect(css.match(/@supports \(height: 100dvh\)\s*\{\s*\.chat-sheet\s*\{([^}]+)\}/)?.[1]).toContain("max-height: 100dvh;");
    expect(sheet).toContain("width: auto;");
    expect(sheet).toContain("height: auto;");
    const desktop = css.match(/@media \(min-width: 1000px\)\s*\{\s*\.chat-sheet\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(desktop).toContain("position: static;");
    expect(desktop).toContain("width: clamp(320px, 30vw, 400px);");
    expect(desktop).toContain("padding: 0;");
    expect(desktop).toContain("max-height: none;");
    const compact = css.slice(css.indexOf("@media not all and (min-width: 1000px)"), css.indexOf("@media (min-width: 1000px)"));
    expect(compact).toContain("overflow: hidden;");
    expect(compact).not.toContain("overflow-y: auto;");
    const conversation = css.match(/\.chat-sheet \.chat-sheet-conversation\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(conversation).toContain("min-height: 0;");
    expect(conversation).toContain("flex: 1 1 0%;");
    const composer = css.match(/\.chat-sheet \.chat-sheet-composer\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(composer).toContain("flex: 0 0 auto;");
    expect(composer).toContain("max-height: none;");
    const input = css.match(/\.chat-sheet \.chat-sheet-input\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(input).toContain("min-height: 2.75rem;");
    expect(input).toContain("height: clamp(3rem, 12vh, 6rem);");
    expect(css.match(/@supports \(height: 100dvh\)\s*\{\s*\.chat-sheet \.chat-sheet-input\s*\{([^}]+)\}/)?.[1]).toContain("height: clamp(3rem, 12dvh, 6rem);");
    expect(css.match(/\.chat-sheet \.chat-sheet-submit\s*\{([^}]+)\}/)?.[1]).toContain("min-height: 2.75rem;");
  });

  test("short empty book keeps the first chapter action and local Agent fallback before one checked create", async () => {
    shortLandscapeMatches = true;
    const mocks = studio();
    const book = bookSchema.parse({ id: BOOK, title: "The Salt Road", outline: "", createdAt: NOW, updatedAt: NOW });
    const first = CHAPTERS[0]!;
    let savedChapters: Chapter[] = [];
    const release = Promise.withResolvers<void>();
    const checkedOpen = mock(async () => ({ ok: true as const, data: {
      book, chapters: [...savedChapters], chapterReadIssues: []
    } }));
    const start = mock(async () => { throw new Error("Unexpected synthetic Agent start"); });
    const speak = mock(async () => { throw new Error("Unexpected synthetic speech"); });
    const transcribe = mock(async () => { throw new Error("Unexpected synthetic transcription"); });
    const notice = mock(() => {});
    mocks.create.mockImplementation(async () => {
      await release.promise;
      savedChapters = [first];
      return { ok: true, data: first };
    });
    Object.assign(window.studio.books, { open: checkedOpen });
    Object.assign(window.studio.agent, {
      start,
      ambient: mock(async (bookId: string, chapterId?: string | null) => {
        const current = savedChapters.find((chapter) => chapter.id === chapterId);
        return { ok: true as const, data: {
          book: { id: bookId, title: book.title, stage: "drafting" },
          chapter: current ? { id: current.id, title: current.title, order: current.order, wordCount: current.wordCount } : null,
          progress: { chapters: savedChapters.length, words: current?.wordCount ?? 0, lastOrder: current?.order ?? 0 },
          lastChange: null, lastSaid: null, working: false, say: "Synthetic current workspace.",
          actions: [{ id: "where_am_i", label: "Where am I", spoken: "where am I", available: true }]
        } };
      })
    });
    Object.assign(window.studio.voice, { speak, transcribe });
    // Model a short viewport, but do not fabricate a qualified physical menu frame.
    // This native-platform fixture must retain ordinary navigation and the local Agent route.
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 568 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 320 });
      const view = renderWorkspace({ onNotice: notice });
      const add = await view.findByTestId("workspace-empty-add-chapter");
      expect(view.getAllByRole("button", { name: "Add chapter" })).toContain(add);
      expect(add.tagName).toBe("BUTTON");
      expect(add.getAttribute("type")).toBe("button");
      expect(add.classList.contains("min-h-11")).toBe(true);
      expect(add.closest(".workspace-empty-book")).toBeTruthy();
      expect(add).toHaveProperty("disabled", false);
      expect(view.queryByTestId("manuscript-editor")).toBeNull();
      expect(view.queryByRole("button", { name: "Start dictation" })).toBeNull();
      const header = testing.within(view.getByTestId("workspace-header"));
      expect(header.getByRole("button", { name: "Back to library" })).toBeTruthy();
      expect(header.getByRole("heading", { level: 1, name: "The Salt Road" })).toBeTruthy();
      const voiceRail = header.getByTestId("workspace-voice-rail");
      const dictationTarget = testing.within(voiceRail).getByTestId("workspace-dictation-target");
      expect(dictationTarget.childNodes.length).toBe(0);
      expect(dictationTarget.nextElementSibling === testing.within(voiceRail).getByTestId("workspace-ambient-avatar-slot")).toBe(true);
      expect(voiceRail.nextElementSibling === header.getByTestId("save-status")).toBe(true);
      expect(header.queryByTestId("mobile-workspace-menu")).toBeNull();
      expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
      const navigation = view.getByRole("navigation", { name: "Workspace actions" });
      expect(navigation.classList.contains("workspace-mobile-actions")).toBe(true);
      for (const label of ["Chapters", "Search", "Agent", "More"]) {
        expect(testing.within(navigation).getByRole("button", { name: label })).toHaveProperty("disabled", false);
      }
      const localAgent = testing.within(navigation).getByRole("button", { name: "Agent" });
      expect(localAgent === view.getByTestId("mobile-agent")).toBe(true);
      testing.fireEvent.click(localAgent);
      const chat = await view.findByTestId("chat-panel");
      testing.fireEvent.click(testing.within(chat).getByRole("button", { name: "Close the writing agent" }));
      await testing.waitFor(() => expect(view.queryByTestId("chat-panel")).toBeNull());
      expect(view.getByTestId("workspace-empty-add-chapter") === add).toBe(true);
      expect(mocks.create).not.toHaveBeenCalled();
      const ambient = view.getByTestId("ambient-panel");
      await testing.waitFor(() => expect(ambient.getAttribute("data-ambient-presentation")).toBe("launcher"));
      expect(ambient.hidden).toBe(false);
      expect(testing.within(ambient).getByTestId("ambient-toggle")).toHaveProperty("disabled", false);
      add.focus();
      expect(document.activeElement === add).toBe(true);
      testing.fireEvent.click(add);
      await testing.waitFor(() => {
        expect(mocks.create.mock.calls).toEqual([[BOOK, {}]]);
        expect(add).toHaveProperty("disabled", true);
      });
      expect(view.getByTestId("workspace-empty-add-chapter") === add).toBe(true);
      expect(savedChapters).toEqual([]);
      expect(ambient.hidden).toBe(false);
      await testing.act(async () => { release.resolve(); });
      await view.findByTestId("manuscript-text");
      expect(view.queryByTestId("workspace-empty-add-chapter")).toBeNull();
      expect(view.getAllByTestId("manuscript-editor")).toHaveLength(1);
      expect(view.getByRole("textbox", { name: "Chapter title" })).toHaveProperty("value", first.title);
      expect(view.getByRole("button", { name: "Start dictation" }).parentElement ===
        view.getByTestId("workspace-dictation-target")).toBe(true);
      expect(mocks.create.mock.calls).toEqual([[BOOK, {}]]);
      expect(checkedOpen.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(start).not.toHaveBeenCalled();
      expect(speak).not.toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
      expect(notice).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      testing.cleanup();
      if (width) Object.defineProperty(window, "innerWidth", width);
      else Reflect.deleteProperty(window, "innerWidth");
      if (height) Object.defineProperty(window, "innerHeight", height);
      else Reflect.deleteProperty(window, "innerHeight");
    }
  });

  test("short writing density retains the same mounted editor, reading controls and pinned composer", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);
    const workspace = view.getByTestId("workspace-view");
    const main = workspace.querySelector("main");
    expect(main?.classList.contains("workspace-main")).toBe(true);
    const navigation = view.getByRole("navigation", { name: "Workspace actions" });
    expect(navigation.classList.contains("workspace-mobile-actions")).toBe(true);
    for (const label of ["Chapters", "Search", "Agent", "More"]) {
      expect(testing.within(navigation).getByRole("button", { name: label })).toBeTruthy();
    }
    const ambient = view.getByTestId("ambient-panel");
    expect(ambient.classList.contains("ambient-panel")).toBe(true);
    expect(testing.within(ambient).getByTestId("ambient-line")).toBeTruthy();
    expect(testing.within(ambient).getByTestId("ambient-where")).toBeTruthy();
    expect(testing.within(ambient).getByTestId("ambient-toggle")).toBeTruthy();
    const editor = view.getByTestId("manuscript-editor");
    const manuscript = view.getByTestId("manuscript-text");
    expect(editor.querySelector(".manuscript-page")).toBeTruthy();
    expect(editor.querySelector(".manuscript-meta")).toBeTruthy();
    expect(editor.querySelector(".manuscript-body")?.contains(manuscript)).toBe(true);
    expect(view.getByRole("textbox", { name: "Chapter title" })).toBeTruthy();
    const dictation = view.getByRole("button", { name: "Start dictation" });
    const header = view.getByTestId("workspace-header");
    const voiceRail = testing.within(header).getByTestId("workspace-voice-rail");
    const target = testing.within(voiceRail).getByTestId("workspace-dictation-target");
    const avatarSlot = testing.within(voiceRail).getByTestId("workspace-ambient-avatar-slot");
    expect(dictation.parentElement).toBe(target);
    expect(target.nextElementSibling).toBe(avatarSlot);
    expect(dictation.classList.contains("size-11")).toBe(true);
    expect(workspace.querySelectorAll('button[aria-label="Start dictation"]').length).toBe(1);
    expect(editor.contains(dictation)).toBe(false);
    expect(view.queryByTestId("replace-selection")).toBeNull();
    await testing.act(async () => {
      expect(Reflect.set(manuscript, "selectionStart", 0)).toBe(true);
      expect(Reflect.set(manuscript, "selectionEnd", 1)).toBe(true);
    });
    expect(view.queryByTestId("replace-selection")).toBeNull();
    expect(editor.querySelector(".manuscript-replace-control")).toBeNull();
    expect(view.getByRole("button", { name: "Start dictation" })).toBe(dictation);
    expect(dictation.parentElement).toBe(target);
    expect(dictation.hasAttribute("data-dictation-replace-armed")).toBe(false);
    const hintId = dictation.getAttribute("aria-describedby");
    if (!hintId) throw new Error("The current selected-range dictation option needs an accessible hint.");
    const hint = document.getElementById(hintId);
    expect(hint?.textContent).toBe("Hold the microphone or open its context menu for selection options.");
    expect(hint?.classList.contains("sr-only")).toBe(true);
    expect(editor.querySelector(".manuscript-meta")?.contains(hint)).toBe(true);

    // The current physical header microphone owns the selected-range option;
    // the option no longer adds another persistent control or manuscript row.
    dictation.focus();
    testing.fireEvent.keyDown(dictation, { key: "ContextMenu" });
    const selectionMenu = await view.findByRole("dialog", { name: "Dictation options" });
    const replaceAction = testing.within(selectionMenu).getByRole("button", { name: "Replace selected words with next dictation" });
    expect(replaceAction).toBe(testing.within(selectionMenu).getByTestId("dictation-selection-action"));
    expect(replaceAction.tagName).toBe("BUTTON");
    expect(replaceAction.classList.contains("min-h-11")).toBe(true);
    expect(replaceAction).toHaveProperty("disabled", false);
    expect(dictation.hasAttribute("data-dictation-replace-armed")).toBe(false);
    expect(workspace.querySelectorAll('button[aria-label="Start dictation"]').length).toBe(1);
    expect(Reflect.get(manuscript, "selectionStart")).toBe(0);
    expect(Reflect.get(manuscript, "selectionEnd")).toBe(1);
    testing.fireEvent.click(testing.within(selectionMenu).getByRole("button", { name: "Close" }));
    await until(() => view.queryByTestId("dictation-selection-menu") === null, "the dictation options to close");
    await until(() => document.activeElement === dictation, "the physical dictation control to regain focus");
    expect(view.getByTestId("manuscript-text")).toBe(manuscript);

    await testing.act(async () => {
      expect(Reflect.set(manuscript, "selectionEnd", 0)).toBe(true);
    });
    expect(view.queryByTestId("replace-selection")).toBeNull();
    expect(dictation.getAttribute("aria-describedby")).toBeNull();
    expect(dictation.hasAttribute("data-dictation-replace-armed")).toBe(false);
    expect(dictation.parentElement).toBe(target);
    expect(view.getByRole("button", { name: "Start dictation" })).toBe(dictation);

    testing.fireEvent.click(view.getByTestId("mobile-agent"));
    const chat = await view.findByTestId("chat-panel");
    const composer = chat.querySelector(".chat-sheet-composer-body");
    expect(composer?.contains(view.getByTestId("chat-input"))).toBe(true);
    expect(composer?.contains(view.getByTestId("chat-send"))).toBe(true);
    expect(composer?.contains(view.getByTestId("agent-mode"))).toBe(true);
    expect(composer?.contains(view.getByTestId("agent-turn-options"))).toBe(true);
    expect(chat.querySelector(".chat-sheet-conversation")).toBeTruthy();
    expect(view.getByTestId("manuscript-text") === manuscript).toBe(true);

    // Happy DOM cannot establish actual pixel geometry. Keep the narrow CSS contract explicit;
    // the unchanged responsive48 receipt must measure these same real controls in Chromium.
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    const start = css.indexOf("/* Short writing windows reclaim only decorative block spacing.");
    const end = css.indexOf(".glass::before,", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const short = css.slice(start, end);
    const emptyBook = short.match(/\.workspace-empty-book\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(emptyBook).toContain("margin-block-start: var(--space-2)");
    expect(emptyBook).toContain("padding-block: var(--space-4)");
    const emptyAdd = short.match(/\.workspace-empty-book-add\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(emptyAdd).toContain("margin-block-start: var(--space-3)");
    expect(short).toContain("@media (max-height: 480px)");
    expect(short).toContain("@media (min-width: 1000px) and (max-height: 480px)");
    expect(short).toContain(".workspace-mobile-actions > button");
    expect(short).toContain(".ambient-panel");
    expect(short).toContain(".manuscript-page");
    expect(short).toContain(".manuscript-meta");
    expect(short).toContain(".manuscript-body");
    expect(short).toContain("flex: 0 0 auto;");
    expect(short).toContain("min-height: 3rem;");
    expect(short).toContain("max-height: 3rem;");
    expect(short).toContain(".chat-sheet .chat-sheet-composer-body");
    // Only the redundant visual Send label may disappear in the compact composer:
    // the same native action stays named, reachable, and explicitly 44px wide.
    const send = testing.within(chat).getByRole("button", { name: "Send" });
    expect(send.getAttribute("aria-label")).toBe("Send");
    expect(send.getAttribute("title")).toBe("Send message");
    expect(send.classList.contains("chat-sheet-send")).toBe(true);
    expect(send.querySelector(".chat-sheet-send-label")?.textContent).toBe("Send");
    expect(short).toContain(".chat-sheet .chat-sheet-send {\n    width: 2.75rem;\n    min-width: 2.75rem;");
    const compactLabelRule = "  .chat-sheet .chat-sheet-send-label {\n    display: none;\n  }";
    expect(short.split(compactLabelRule)).toHaveLength(2);
    const structuralShort = short.replace(compactLabelRule, "");
    expect(structuralShort).not.toContain("display: none");
    expect(structuralShort).not.toContain("visibility: hidden");
    expect(structuralShort).not.toContain("overflow: hidden");
    expect(structuralShort).not.toContain("max-height: 0");
  });

  test("an active warning has one dismissible surface and does not overlay the Agent composer", async () => {
    studio();
    const dismiss = mock(() => {});
    let publish!: (message: string | null) => void;
    const view = renderWorkspace({}, (children) => React.createElement(WarningHost, {
      children, onPublish: (setter) => { publish = setter; }, onDismiss: dismiss
    }));
    await openBook(view);
    expect(view.getAllByTestId("app-notice")).toHaveLength(1);
    const workspaceWarning = view.getByTestId("app-notice");
    expect(workspaceWarning.parentElement).toBe(view.getByTestId("workspace-view"));
    expect(workspaceWarning.classList.contains("shrink-0")).toBe(true);
    expect(workspaceWarning.className).not.toContain("fixed!");
    expect(workspaceWarning.className).not.toContain("bottom-6");
    expect(workspaceWarning.textContent).toContain("Synthetic browser warning");
    expect(workspaceWarning.getAttribute("role")).toBe("alert");
    expect(testing.within(workspaceWarning).getByRole("region", { name: "Notice message" })).toHaveProperty("tabIndex", 0);
    expect(testing.within(workspaceWarning).getByRole("button", { name: "Dismiss" }).classList.contains("size-11")).toBe(true);
    expect(workspaceWarning.compareDocumentPosition(view.getByRole("navigation", { name: "Workspace actions" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    testing.fireEvent.click(view.getByTestId("mobile-agent"));
    const chat = await view.findByTestId("chat-panel");
    const inline = testing.within(chat).getByTestId("app-notice");
    expect(view.getAllByTestId("app-notice")).toHaveLength(1);
    expect(inline.textContent).toContain("Synthetic browser warning");
    expect(inline.getAttribute("role")).toBe("alert");
    expect(testing.within(inline).getByRole("region", { name: "Notice message" })).toHaveProperty("tabIndex", 0);
    expect(inline.className).not.toContain("fixed!");
    expect(inline.className).not.toContain("bottom-6");
    const composer = chat.querySelector(".chat-sheet-composer");
    expect(composer?.contains(view.getByTestId("chat-input"))).toBe(true);
    expect(composer?.contains(view.getByTestId("chat-send"))).toBe(true);
    expect(composer?.contains(inline)).toBe(false);
    const launcher = testing.within(chat).getByTestId("agent-turn-options");
    launcher.focus();
    testing.fireEvent.click(launcher);
    const modal = await view.findByRole("dialog", { name: "Turn options" });
    const modalWarning = await testing.within(modal).findByTestId("app-notice");
    expect(view.getAllByTestId("app-notice")).toHaveLength(1);
    expect(modalWarning.textContent).toContain("Synthetic browser warning");
    expect(modalWarning.closest('[aria-hidden="true"]')).toBeNull();
    expect(modal.contains(document.activeElement)).toBe(true);
    testing.fireEvent.pointerDown(modalWarning);
    testing.fireEvent.pointerUp(modalWarning);
    testing.fireEvent.click(modalWarning);
    expect(view.getByRole("dialog", { name: "Turn options" }) === modal).toBe(true);
    testing.fireEvent.click(testing.within(modal).getByTestId("agent-options-done"));
    const returned = await testing.within(chat).findByTestId("app-notice");
    await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
    expect(view.getAllByTestId("app-notice")).toHaveLength(1);
    const close = testing.within(returned).getByRole("button", { name: "Dismiss" });
    expect(close.classList.contains("size-11")).toBe(true);
    testing.fireEvent.click(close);
    expect(dismiss).toHaveBeenCalledTimes(1);
    await testing.waitFor(() => expect(view.queryByTestId("app-notice") === null).toBe(true));
    testing.act(() => publish("A second synthetic warning"));
    testing.fireEvent.click(launcher);
    const reopened = await view.findByRole("dialog", { name: "Turn options" });
    const nextWarning = await testing.within(reopened).findByTestId("app-notice");
    const dismissInside = testing.within(nextWarning).getByRole("button", { name: "Dismiss" });
    dismissInside.focus();
    testing.fireEvent.pointerDown(dismissInside);
    testing.fireEvent.pointerUp(dismissInside);
    testing.fireEvent.click(dismissInside);
    expect(dismiss).toHaveBeenCalledTimes(2);
    await testing.waitFor(() => expect(view.queryByTestId("app-notice") === null).toBe(true));
    expect(view.getByRole("dialog", { name: "Turn options" }) === reopened).toBe(true);
    await testing.waitFor(() => expect(reopened.contains(document.activeElement)).toBe(true));
  });

  test("resize keeps one mounted composer, unsent draft and active turn Stop", async () => {
    studio();
    const start = mock(async (_request: unknown) => ({ ok: true, data: { turnId: "turn_drawer0001", threadId: "thread_drawer0001" } }));
    const stop = mock(async (_turnId: string) => ({ ok: true, data: null }));
    const read = mock(async (_bookId: string, _threadId: string) => ({ ok: true as const, data: { thread: null, planRuntime: null } }));
    Object.assign(window.studio.agent.threads, { read });
    const handlers = new Set<(event: import("@ai-book-studio/core/agent").AgentEvent) => void>();
    Object.assign(window.studio.agent, {
      start,
      stop,
      onEvent: (handler: (event: import("@ai-book-studio/core/agent").AgentEvent) => void) => {
        handlers.add(handler);
        return () => { handlers.delete(handler); };
      }
    });
    const view = renderWorkspace();
    await openBook(view);
    testing.fireEvent.click(view.getByTestId("mobile-agent"));
    const chat = await view.findByTestId("chat-panel");
    const input = testing.within(chat).getByTestId("chat-input") as HTMLTextAreaElement;
    expect(chat.classList.contains("chat-sheet")).toBe(true);
    testing.fireEvent.change(input, { target: { value: "Synthetic draft before resize." } });
    input.focus();
    await testing.act(async () => {
      mediaMatches = true;
      for (const listener of mediaListeners) listener();
    });
    expect(view.getAllByTestId("chat-panel")).toHaveLength(1);
    expect(view.getByTestId("chat-panel") === chat).toBe(true);
    expect(view.getByTestId("chat-input") === input).toBe(true);
    expect(input.value).toBe("Synthetic draft before resize.");
    expect(start).not.toHaveBeenCalled();
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-send")); });
    await until(() => start.mock.calls.length === 1, "the synthetic turn to start");
    const activeStop = await view.findByTestId("chat-stop");
    testing.fireEvent.change(input, { target: { value: "Unsent next message." } });
    await testing.act(async () => {
      mediaMatches = false;
      for (const listener of mediaListeners) listener();
    });
    expect(view.getAllByTestId("chat-panel")).toHaveLength(1);
    expect(view.getByTestId("chat-panel") === chat).toBe(true);
    expect(view.getByTestId("chat-input") === input).toBe(true);
    expect(view.getByTestId("chat-stop") === activeStop).toBe(true);
    expect(activeStop.classList.contains("chat-sheet-submit")).toBe(true);
    expect(input.value).toBe("Unsent next message.");
    expect(view.queryByTestId("chat-send")).toBeNull();
    await testing.act(async () => { testing.fireEvent.click(activeStop); });
    await until(() => stop.mock.calls.length === 1, "the same active turn to receive Stop");
    expect(stop.mock.calls[0]?.[0]).toBe("turn_drawer0001");
    await testing.act(async () => {
      for (const handler of [...handlers]) handler({ type: "stopped", turnId: "turn_drawer0001", changed: 0, undoAvailable: false });
    });
    await view.findByTestId("chat-send");
    await until(() => read.mock.calls.length === 1, "the settled thread to be read");
    expect(read).toHaveBeenCalledWith(BOOK, "thread_drawer0001");
    expect(start).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("Unsent next message.");
  });
});

describe("compact chapter drawer focus", () => {
  test("the custom Chapters drawer reserves safe insets and the standard gutter on every edge", () => {
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    const frame = css.match(/\.chapter-drawer-safe-frame\s*\{([^}]+)\}/)?.[1] ?? "";
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(frame).toContain(`padding-${edge}: max(var(--space-3), env(safe-area-inset-${edge}, 0px));`);
    }
  });

  test("opens as a named modal and moves focus into the rail", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    expect(overlay.getAttribute("role")).toBe("dialog");
    expect(overlay.getAttribute("aria-modal")).toBe("true");
    expect(overlay.getAttribute("aria-label")).toBe("Chapters");
    expectInside(overlay);
    const rail = overlay.querySelector("[data-testid='chapter-rail']");
    expect(rail?.contains(document.activeElement)).toBe(true);
    // Happy DOM checks the sizing contract, not physical device geometry.
    expect(overlay.classList.contains("chapter-drawer-safe-frame")).toBe(true);
    expect(overlay.classList.contains("fixed")).toBe(true);
    expect(overlay.classList.contains("inset-0")).toBe(true);
    expect(rail?.classList.contains("max-w-full")).toBe(true);
    expect(rail?.classList.contains("min-w-0")).toBe(true);
    expect(rail?.classList.contains("min-h-0")).toBe(true);
    expect(rail?.classList.contains("m-3")).toBe(false);
    expect(rail?.querySelector(".thin-scroll")?.classList.contains("overflow-y-auto")).toBe(true);
  });

  test("the backdrop is not a tab stop", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    const backdrop = overlay.querySelector<HTMLElement>("button[aria-label='Close chapters']");
    expect(backdrop).toBeTruthy();
    expect(backdrop?.classList.contains("absolute")).toBe(true);
    expect(backdrop?.classList.contains("inset-0")).toBe(true);
    expect(backdrop?.tabIndex).toBe(-1);
    for (let index = 0; index < 16; index += 1) {
      pressTab(false);
      expect(document.activeElement).not.toBe(backdrop);
      expectInside(overlay);
    }
  });

  test("forward Tab never leaves the overlay", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    for (let index = 0; index < 16; index += 1) {
      pressTab(false);
      expectInside(overlay);
    }
  });

  test("pointer on non-focusable drawer chrome keeps the keyboard inside", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    const heading = overlay.querySelector("h2");
    expect(heading?.textContent).toBe("Chapters");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    heading?.dispatchEvent(down);
    // The browser's pointer default can land on the body; the drawer repairs that on the next task.
    document.body.focus();
    await testing.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expectInside(overlay);
  });

  test("body focus cannot let Escape or Shift+Tab escape the open drawer", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    pressTab(true);
    expectInside(overlay);

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    testing.fireEvent.keyDown(document.body, { key: "Escape" });
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());
    await testing.waitFor(() => expect(document.activeElement).toBe(view.getByTestId("mobile-chapters")));
  });

  test("Shift+Tab never leaves the overlay", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    for (let index = 0; index < 12; index += 1) {
      pressTab(true);
      expectInside(overlay);
    }
  });

  test("Escape in a confirmation on top owns the key and leaves the drawer open", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    openDrawer(view);
    const confirmation = document.createElement("div");
    confirmation.setAttribute("role", "dialog");
    confirmation.setAttribute("aria-label", "Delete this chapter?");
    const confirmButton = document.createElement("button");
    confirmButton.textContent = "Delete";
    confirmation.append(confirmButton);
    confirmation.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      confirmation.remove();
    });
    document.body.append(confirmation);
    confirmButton.focus();

    testing.fireEvent.keyDown(confirmButton, { key: "Escape" });
    await testing.act(async () => {});

    expect(confirmation.isConnected).toBe(false);
    expect(view.queryByRole("dialog", { name: "Chapters" })).toBeTruthy();
    confirmation.remove();
  });

  test("crossing to the wide breakpoint closes the drawer and releases the keyboard", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    openDrawer(view);
    mediaMatches = true;
    await testing.act(async () => {
      for (const listener of [...mediaListeners]) listener();
    });
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());

    const before = document.activeElement;
    pressTab(false);
    expect(document.activeElement).not.toBe(before);
    expect(document.activeElement).not.toBe(document.body);
  });

  test("the advertised move shortcut still runs with the compact drawer open", async () => {
    const mocks = studio();
    const view = renderWorkspace();
    await openBook(view);

    openDrawer(view);
    testing.fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "ArrowUp",
      ctrlKey: true,
      altKey: true
    });
    await testing.waitFor(() => expect(mocks.reorder).toHaveBeenCalled());
  });

  test("Escape closes the drawer and returns focus to Chapters", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    openDrawer(view);
    testing.fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());
    expect(document.activeElement).toBe(view.getByTestId("mobile-chapters"));
  });

  test("the backdrop closes the drawer and returns focus to Chapters", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    const backdrop = overlay.querySelector<HTMLElement>("button[aria-label='Close chapters']");
    expect(backdrop).toBeTruthy();
    expect(backdrop?.closest("[data-testid='chapter-rail']")).toBeNull();
    testing.fireEvent.click(backdrop!);
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());
    expect(document.activeElement).toBe(view.getByTestId("mobile-chapters"));
  });

  test("the rail Close chapters control closes the drawer and returns focus to Chapters", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    const rail = overlay.querySelector("[data-testid='chapter-rail']");
    const close = rail?.querySelector<HTMLElement>("button[aria-label='Close chapters']");
    expect(close).toBeTruthy();
    testing.fireEvent.click(close!);
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Chapters" })).toBeNull());
    expect(document.activeElement).toBe(view.getByTestId("mobile-chapters"));
  });

  test("chapter selection still selects and closes, and the focus work runs no chapter action", async () => {
    const mocks = studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    const rows = testing.within(overlay).getAllByTestId("chapter-row");
    expect(rows).toHaveLength(CHAPTERS.length);
    testing.fireEvent.click(rows[1]!);
    await until(
      () => view.queryByRole("dialog", { name: "Chapters" }) === null,
      "the drawer to close"
    );
    await until(
      () => (document.querySelector<HTMLTextAreaElement>("[data-testid='manuscript-text']")?.value ?? "").includes("Second line."),
      "the selected chapter to load"
    );
    expect((view.getByTestId("manuscript-text") as HTMLTextAreaElement).value).toContain("Second line.");
    expect(document.activeElement).toBe(view.getByTestId("mobile-chapters"));
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.reorder).not.toHaveBeenCalled();
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
  });

  test("completing a delete from the open drawer closes it and restores launcher focus", async () => {
    const mocks = studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    await openChapterDeleteFromDrawer(view, overlay, "First");
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Delete chapter" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Delete chapter" }));

    await until(() => mocks.delete.mock.calls.length === 1, "the delete to finish");
    await until(
      () => document.querySelector("[data-compact-rail='true']") === null,
      "the drawer to close after the delete"
    );
    expect(mocks.delete).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("button", { name: "Actions for First" })).toBeNull();
    expect(document.querySelectorAll("[role='dialog']")).toHaveLength(0);
    expect(document.activeElement).toBe(view.getByTestId("mobile-chapters"));
  });

  test("Keep chapter during an in-flight delete cannot steal focus in a later confirmation", async () => {
    await dismissInFlightDeleteThenCancel("keep");
  });

  test("Escape during an in-flight delete cannot steal focus in a later confirmation", async () => {
    await dismissInFlightDeleteThenCancel("escape");
  });
});
