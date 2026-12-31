/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { chapterMetaSchema } from "@ai-book-studio/core/schema";
import type { Chapter } from "@ai-book-studio/core/schema";

let testing!: typeof import("@testing-library/react/pure");
let ChapterRail!: typeof import("@ai-book-studio/app/components/ChapterRail").ChapterRail;

beforeAll(async () => {
  testing = await mountDom();
  ({ ChapterRail } = await import("@ai-book-studio/app/components/ChapterRail"));
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/**
 * Chapter rail behavior (spec 012 T012): the author sees every chapter with its
 * position and length, selects, adds, reorders and deletes through labelled
 * controls, and every row is reachable by keyboard.
 */

const NOW = "2026-11-03T00:00:00.000Z";

function chapter(id: string, title: string, order: number, wordCount: number): Chapter {
  return {
    ...chapterMetaSchema.parse({ id, title, order, createdAt: NOW, updatedAt: NOW }),
    content: `${title} line.\n`,
    path: `000${order}-${title.toLowerCase()}.md`,
    wordCount,
    hash: "a".repeat(64)
  };
}

const CHAPTERS = [
  chapter("ch_rail000001", "The Light", 1, 120),
  chapter("ch_rail000002", "The Door", 2, 90),
  chapter("ch_rail000003", "The Road", 3, 1)
];

interface RailMocks {
  onSelect: ReturnType<typeof mock>;
  onAdd: ReturnType<typeof mock>;
  onMoveTo: ReturnType<typeof mock>;
  onActions: ReturnType<typeof mock>;
}

function renderRail(chapters: Chapter[] = CHAPTERS, selectedId: string | null = "ch_rail000001", busy = false): RailMocks {
  const mocks: RailMocks = {
    onSelect: mock((_id: string) => {}),
    onAdd: mock(() => {}),
    onMoveTo: mock((_chapter: Chapter, _index: number) => {}),
    onActions: mock((_chapterId: string, _launcher: HTMLButtonElement) => {})
  };
  testing.render(
    React.createElement(ChapterRail, {
      chapters,
      selectedId,
      busy,
      onSelect: mocks.onSelect,
      onAdd: mocks.onAdd,
      onMoveTo: mocks.onMoveTo,
      onActions: mocks.onActions
    })
  );
  return mocks;
}

describe("chapter rail", () => {
  test("lists every chapter with position, title and length", () => {
    renderRail();
    const view = testing.within(document.body);
    const rows = view.getAllByTestId("chapter-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent ?? "").toContain("The Light");
    expect(rows[0]?.textContent ?? "").toContain("120 words");
    expect(rows[2]?.textContent ?? "").toContain("1 word");
    expect(view.getByTestId("chapter-rail").textContent ?? "").toContain("Chapters");
  });

  test("long chapter titles keep their full text and wrap within a bounded two-line row", () => {
    const titles = ["A very long title about the lantern and the crossing", "UnbrokenSyntheticChapterTitleAcrossTheHarbor"];
    const chapters = CHAPTERS.map((chapter, index) => ({ ...chapter, title: titles[index] ?? chapter.title }));
    const mocks = renderRail(chapters);
    const view = testing.within(document.body);
    const rows = view.getAllByTestId("chapter-row");
    for (const [index, title] of titles.entries()) {
      const row = rows[index];
      if (!row) throw new Error("Missing chapter row");
      const text = testing.within(row).getByText(title);
      expect(text.getAttribute("title")).toBe(title);
      expect(text.classList.contains("line-clamp-2")).toBe(true);
      expect(text.classList.contains("wrap-anywhere")).toBe(true);
      expect(text.classList.contains("truncate")).toBe(false);
      expect(row.textContent).toContain(title);
      const actions = row.parentElement?.querySelector('[data-testid="chapter-actions-launcher"]');
      expect(actions).toBeTruthy();
      expect(row.contains(actions ?? null)).toBe(false);
    }
    testing.fireEvent.click(rows[1]!);
    expect(mocks.onSelect).toHaveBeenCalledTimes(1);
    expect(mocks.onSelect.mock.calls[0]?.[0]).toBe(CHAPTERS[1]?.id);
    expect(mocks.onMoveTo).not.toHaveBeenCalled();
    expect(mocks.onActions).not.toHaveBeenCalled();
  });

  test("a dense rail keeps the full long titles and distinct touch-sized controls for a long manuscript", () => {
    const chapters = Array.from({ length: 22 }, (_, index) => chapter(
      `ch_density${String(index + 1).padStart(6, "0")}`,
      index % 2 === 0 ? `Chapter ${index + 1}: The lantern beside the harbor that nobody could see` : `Chapter ${index + 1}`,
      index + 1,
      (index + 1) * 120
    ));
    const target = chapters[20];
    if (!target) throw new Error("Missing target chapter");
    const mocks = renderRail(chapters, target.id);
    const view = testing.within(document.body);
    const scroll = view.getByTestId("chapter-list-scroll");
    expect(scroll.classList.contains("min-h-0")).toBe(true);
    expect(scroll.classList.contains("overflow-y-auto")).toBe(true);
    const rows = testing.within(scroll).getAllByTestId("chapter-row");
    const launchers = testing.within(scroll).getAllByTestId("chapter-actions-launcher");
    expect(rows).toHaveLength(chapters.length);
    expect(launchers).toHaveLength(chapters.length);
    for (const [index, expected] of chapters.entries()) {
      const row = rows[index];
      const launcher = launchers[index];
      if (!row || !launcher) throw new Error("The rail lost a chapter/control");
      expect(row.classList.contains("min-h-11")).toBe(true);
      expect(row.classList.contains("py-1")).toBe(true);
      expect(row.getAttribute("data-chapter-id")).toBe(expected.id);
      const title = testing.within(row).getByTestId("chapter-title");
      expect(title.textContent).toBe(expected.title);
      expect(title.getAttribute("title")).toBe(expected.title);
      expect(title.classList.contains("line-clamp-2")).toBe(true);
      expect(title.classList.contains("wrap-anywhere")).toBe(true);
      expect(launcher.getAttribute("aria-label")).toBe(`Actions for ${expected.title}`);
      expect(launcher.classList.contains("self-center")).toBe(true);
      expect(launcher.classList.contains("min-h-11")).toBe(true);
      expect(launcher.classList.contains("min-w-11")).toBe(true);
      expect(row.contains(launcher)).toBe(false);
    }
    const row = rows[20];
    const launcher = launchers[20];
    if (!row || !launcher) throw new Error("The selected chapter lost its controls");
    expect(row.getAttribute("aria-current")).toBe("page");
    const add = view.getByRole("button", { name: "Add chapter" });
    expect(add.classList.contains("min-h-11")).toBe(true);
    expect(add.classList.contains("min-w-11")).toBe(true);
    testing.fireEvent.click(launcher);
    expect(mocks.onActions.mock.calls[0]?.[0]).toBe(target.id);
    expect(mocks.onActions.mock.calls[0]?.[1] === launcher).toBe(true);
    expect(mocks.onSelect).not.toHaveBeenCalled();
    expect(mocks.onMoveTo).not.toHaveBeenCalled();
  });

  test("an empty book invites the first chapter", () => {
    renderRail([], null);
    const view = testing.within(document.body);
    expect(view.getByTestId("chapter-rail").textContent ?? "").toContain("No chapters yet");
    expect(view.queryAllByTestId("chapter-row")).toHaveLength(0);
  });

  test("clicking a row selects it and marks it current", () => {
    const mocks = renderRail(CHAPTERS, "ch_rail000001");
    const view = testing.within(document.body);
    const rows = view.getAllByTestId("chapter-row");
    expect(rows[0]?.getAttribute("aria-current")).toBe("page");
    expect(rows[1]?.getAttribute("aria-current")).toBeNull();
    testing.fireEvent.click(rows[1]!);
    expect(mocks.onSelect).toHaveBeenCalledTimes(1);
    expect(mocks.onSelect.mock.calls[0]?.[0]).toBe("ch_rail000002");
  });

  test("the add button adds a chapter", () => {
    const mocks = renderRail();
    testing.fireEvent.click(testing.within(document.body).getByTitle("Add chapter"));
    expect(mocks.onAdd).toHaveBeenCalledTimes(1);
  });

  test("one named 44px actions launcher per chapter passes only the exact row owner", () => {
    const mocks = renderRail();
    const view = testing.within(document.body);
    const launchers = view.getAllByTestId("chapter-actions-launcher");
    expect(launchers).toHaveLength(CHAPTERS.length);
    for (const [index, launcher] of launchers.entries()) {
      const chapter = CHAPTERS[index];
      if (!chapter) throw new Error("Missing expected chapter");
      expect(launcher.classList.contains("min-h-11")).toBe(true);
      expect(launcher.classList.contains("min-w-11")).toBe(true);
      expect(launcher.getAttribute("aria-haspopup")).toBe("dialog");
      expect(launcher.getAttribute("aria-label")).toBe(`Actions for ${chapter.title}`);
      expect(launcher.getAttribute("data-chapter-id")).toBe(chapter.id);
      expect(launcher.parentElement?.querySelector('[data-testid="chapter-row"]')?.contains(launcher)).toBe(false);
    }
    const target = launchers[1];
    if (!target) throw new Error("Missing second chapter actions launcher");
    target.focus();
    expect(document.activeElement).toBe(target);
    testing.fireEvent.click(target);
    expect(mocks.onActions).toHaveBeenCalledTimes(1);
    expect(mocks.onActions.mock.calls[0]).toEqual([CHAPTERS[1]?.id, target]);
    expect(mocks.onSelect).not.toHaveBeenCalled();
    expect(mocks.onMoveTo).not.toHaveBeenCalled();
    expect(view.queryByTestId("move-chapter-up")).toBeNull();
    expect(view.queryByTestId("delete-chapter")).toBeNull();
  });

  test("repeated chapter names remain uniquely actionable by visible row order after reorder", () => {
    const chapters = [
      { ...CHAPTERS[0]!, title: "Shared" },
      { ...CHAPTERS[1]!, title: "Shared", isPrologue: true },
      { ...CHAPTERS[2]!, title: " shared " },
      chapter("ch_duplicate0004", "", 4, 0),
      chapter("ch_duplicate0005", "Untitled chapter", 5, 0),
      chapter("ch_duplicate0006", "Chapter 1: actions for Shared", 6, 0)
    ];
    const onActions = mock((_chapterId: string, _launcher: HTMLButtonElement) => {});
    const onSelect = mock((_id: string) => {});
    const onMoveTo = mock((_chapter: Chapter, _index: number) => {});
    const onAdd = mock(() => {});
    const props = { selectedId: chapters[0]!.id, onActions, onSelect, onMoveTo, onAdd };
    const mounted = testing.render(React.createElement(ChapterRail, { ...props, chapters }));
    const view = testing.within(document.body);
    const names = [
      "Chapter 1: actions for Shared", "Prologue (position 2): actions for Shared",
      "Chapter 3: actions for shared", "Chapter 4: actions for Untitled chapter",
      "Chapter 5: actions for Untitled chapter", "Actions for Chapter 1: actions for Shared"
    ];
    const launchers = view.getAllByTestId("chapter-actions-launcher");
    expect(launchers.map((node) => node.getAttribute("aria-label"))).toEqual(names);
    expect(new Set(names).size).toBe(names.length);
    for (const [index, name] of names.entries()) {
      expect(view.getByRole("button", { name }) === launchers[index]).toBe(true);
      expect(launchers[index]?.getAttribute("data-chapter-id")).toBe(chapters[index]?.id);
    }
    const target = launchers[0];
    if (!target) throw new Error("Missing chapter actions launcher");
    target.focus();
    expect(document.activeElement === target).toBe(true);
    const reordered = [...chapters.slice(1), chapters[0]!];
    mounted.rerender(React.createElement(ChapterRail, { ...props, chapters: reordered }));
    const moved = view.getAllByTestId("chapter-actions-launcher");
    const reorderedNames = [
      "Prologue (position 1): actions for Shared", "Chapter 2: actions for shared",
      "Chapter 3: actions for Untitled chapter", "Chapter 4: actions for Untitled chapter",
      "Actions for Chapter 1: actions for Shared", "Chapter 6: actions for Shared"
    ];
    expect(moved.map((node) => node.getAttribute("aria-label"))).toEqual(reorderedNames);
    expect(new Set(reorderedNames).size).toBe(reorderedNames.length);
    const movedTarget = view.getByRole("button", { name: "Chapter 6: actions for Shared" });
    expect(movedTarget === target).toBe(true);
    expect(movedTarget.getAttribute("data-chapter-id")).toBe(chapters[0]!.id);
    expect(movedTarget.parentElement?.querySelector('[data-testid="chapter-row"]')?.textContent?.startsWith("6")).toBe(true);
    testing.fireEvent.click(movedTarget);
    expect(onActions).toHaveBeenCalledTimes(1);
    expect(onActions.mock.calls[0]?.[0]).toBe(chapters[0]!.id);
    expect(onActions.mock.calls[0]?.[1] === movedTarget).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onMoveTo).not.toHaveBeenCalled();
  });

  test("a busy rail disables every actions launcher without disabling its ordinary selection", () => {
    renderRail(CHAPTERS, "ch_rail000001", true);
    const view = testing.within(document.body);
    for (const button of view.getAllByTestId("chapter-actions-launcher")) {
      expect(button).toHaveProperty("disabled", true);
    }
    for (const row of view.getAllByTestId("chapter-row")) expect(row).toHaveProperty("disabled", false);
  });

  test("only a current local chapter pointer drag can request a move", () => {
    const onMoveTo = mock((_chapter: Chapter, _index: number) => {});
    const props = { chapters: CHAPTERS, selectedId: CHAPTERS[0]!.id, onMoveTo,
      onSelect: mock(() => {}), onAdd: mock(() => {}), onActions: mock(() => {}) };
    const mounted = testing.render(React.createElement(ChapterRail, props));
    const view = testing.within(document.body);
    const [first, second] = view.getAllByTestId("chapter-item");
    const row = testing.within(first!).getByTestId("chapter-row");
    const data = new Map<string, string>();
    const transfer = { effectAllowed: "none", dropEffect: "none", get types() { return [...data.keys()]; },
      setData: (key: string, value: string) => { data.set(key, value); },
      getData: (key: string) => data.get(key) ?? "" };
    const start = () => {
      testing.fireEvent.pointerDown(row, { isPrimary: true, button: 0 });
      testing.fireEvent.dragStart(first!, { dataTransfer: transfer });
    };
    const drop = () => testing.fireEvent.drop(second!, { dataTransfer: transfer });
    transfer.setData("text/plain", CHAPTERS[0]!.id);
    drop();
    expect(onMoveTo).not.toHaveBeenCalled();
    testing.fireEvent.dragStart(first!, { dataTransfer: transfer });
    drop();
    expect(onMoveTo).not.toHaveBeenCalled();
    start();
    testing.fireEvent.dragOver(second!, { dataTransfer: transfer });
    drop();
    const expectedChapter = CHAPTERS[0];
    if (!expectedChapter) throw new Error("Expected first fixture chapter");
    expect(onMoveTo.mock.calls).toEqual([[expectedChapter, 1]]);
    drop();
    expect(onMoveTo).toHaveBeenCalledTimes(1);
    start();
    testing.fireEvent.dragEnd(first!, { dataTransfer: transfer });
    drop();
    expect(onMoveTo).toHaveBeenCalledTimes(1);
    start();
    mounted.rerender(React.createElement(ChapterRail, { ...props, busy: true }));
    mounted.rerender(React.createElement(ChapterRail, props));
    drop();
    expect(onMoveTo).toHaveBeenCalledTimes(1);
  });

  test("rows are natively keyboard-focusable", () => {
    renderRail();
    const view = testing.within(document.body);
    for (const row of view.getAllByTestId("chapter-row")) {
      expect(row.tagName).toBe("BUTTON");
      (row as HTMLElement).focus();
      expect(document.activeElement).toBe(row);
    }
  });
});
