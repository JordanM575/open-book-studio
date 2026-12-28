/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { readFileSync } from "node:fs";
import { mountDom, unmountDom } from "./support/dom";
import { bookSchema, chapterMetaSchema } from "@ai-book-studio/core/schema";
import type { Chapter } from "@ai-book-studio/core/schema";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;

// The product closes the compact drawer when the 700 px breakpoint is crossed. Happy DOM has no
// layout, so the test owns that media signal and can flip it for the resize case.
let mediaMatches = false;
const mediaListeners = new Set<() => void>();
let originalMatchMedia: typeof window.matchMedia;

beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
  originalMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => {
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

function renderWorkspace() {
  testing.render(React.createElement(WorkspaceView, {
    bookId: BOOK,
    theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
    libraryRoot: LIBRARY,
    libraryStorage: undefined,
    onBack: () => {},
    onNotice: () => {},
    onSchemaRefusal: () => {}
  }));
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
async function dismissInFlightDeleteThenCancel(dismiss: "keep" | "escape"): Promise<void> {
  const pending = deferred<{ ok: true; data: null }>();
  const mocks = studio(mock(() => pending.promise));
  const view = renderWorkspace();
  await openBook(view);

  let overlay = openDrawer(view);
  testing.fireEvent.click(testing.within(overlay).getByRole("button", { name: "Delete First" }));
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
  testing.fireEvent.click(testing.within(overlay).getByRole("button", { name: "Delete Second" }));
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

describe("explicit agent panel close focus", () => {
  for (const [wide, returnWide] of [[true, true], [false, false], [true, false], [false, true]] as const) {
    test(`opens from ${wide ? "desktop" : "compact Agent"} and restores the ${returnWide ? "desktop" : "compact Agent"} launcher`, async () => {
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
    });
  }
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
    expect(compact.match(/\.chat-sheet \.chat-sheet-conversation\s*\{([^}]+)\}/)?.[1]).toContain("min-height: 2.5rem;");
    expect(compact.match(/\.chat-sheet \.chat-sheet-composer\s*\{([^}]+)\}/)?.[1]).toContain("max-height: none;");
    expect(compact.match(/\.chat-sheet \.chat-sheet-composer-options\s*\{([^}]+)\}/)?.[1]).toContain("max-height: min(20vh, 10rem);");
    const shortIndex = compact.indexOf("@media (max-height: 480px)");
    expect(shortIndex).toBeGreaterThan(0);
    const regular = compact.slice(0, shortIndex);
    const short = compact.slice(shortIndex);
    const supportedOptions = /@supports \(height: 100dvh\)\s*\{\s*\.chat-sheet \.chat-sheet-composer-options\s*\{([^}]+)\}/;
    expect(regular.match(supportedOptions)?.[1]).toContain("max-height: min(20dvh, 10rem);");
    expect(short.match(/\.chat-sheet \.chat-sheet-composer-options\s*\{([^}]+)\}/)?.[1]).toContain("max-height: min(20vh, 2.5rem);");
    expect(short.match(supportedOptions)?.[1]).toContain("max-height: min(20dvh, 2.5rem);");
    expect(compact.match(/\.chat-sheet \.chat-sheet-submit\s*\{([^}]+)\}/)?.[1]).toContain("min-height: 2.75rem;");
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
    testing.fireEvent.click(testing.within(overlay).getByRole("button", { name: "Delete First" }));
    await testing.waitFor(() => expect(view.getByRole("button", { name: "Delete chapter" })).toBeTruthy());
    testing.fireEvent.click(view.getByRole("button", { name: "Delete chapter" }));

    await until(() => mocks.delete.mock.calls.length === 1, "the delete to finish");
    await until(
      () => document.querySelector("[data-compact-rail='true']") === null,
      "the drawer to close after the delete"
    );
    expect(mocks.delete).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("button", { name: "Delete First" })).toBeNull();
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
