/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { bookSchema, chapterMetaSchema } from "@ai-book-studio/core/schema";
import type { Chapter } from "@ai-book-studio/core/schema";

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

function studio(): StudioMocks {
  const book = bookSchema.parse({ id: BOOK, title: "The Salt Road", outline: "Two sisters.", createdAt: NOW, updatedAt: NOW });
  const create = mock(async () => ({ ok: true, data: CHAPTERS[0] }));
  const reorder = mock(async () => ({ ok: true, data: { status: "saved", chapters: CHAPTERS } }));
  const move = mock(async () => ({ ok: true, data: { status: "saved", chapters: CHAPTERS } }));
  const remove = mock(async () => ({ ok: true, data: null }));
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
    agent: { onEvent: mock(() => () => {}), ambient: mock(async () => ({ ok: true, data: null })) },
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

function focusableControls(overlay: HTMLElement): HTMLElement[] {
  return Array.from(overlay.querySelectorAll<HTMLElement>(
    "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]"
  )).filter((element) => element.tabIndex >= 0 && element.getAttribute("aria-hidden") !== "true");
}

/** Dispatch the Tab the browser receives, and move focus the way native Tab would inside the rail. */
function pressTab(overlay: HTMLElement, shiftKey: boolean): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  (active ?? document.body).dispatchEvent(event);
  if (event.defaultPrevented) return;
  const controls = focusableControls(overlay);
  const index = active ? controls.indexOf(active) : -1;
  controls[index + (shiftKey ? -1 : 1)]?.focus();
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

describe("compact chapter drawer focus", () => {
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
  });

  test("forward Tab never leaves the overlay", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    for (let index = 0; index < 16; index += 1) {
      pressTab(overlay, false);
      expectInside(overlay);
    }
  });

  test("Shift+Tab never leaves the overlay", async () => {
    studio();
    const view = renderWorkspace();
    await openBook(view);

    const overlay = openDrawer(view);
    for (let index = 0; index < 12; index += 1) {
      pressTab(overlay, true);
      expectInside(overlay);
    }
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
});
