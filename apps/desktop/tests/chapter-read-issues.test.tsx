/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { bookSchema, chapterMetaSchema, type BookDetail } from "@ai-book-studio/core/schema";
import { realUtf8Library } from "./support/utf8-library";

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
 * Damaged-file explanation in the workspace (spec 012 T008). The real view
 * opens a book whose saved read skipped a malformed chapter file: the healthy
 * chapter stays usable and the affected file is named plainly.
 */

const NOW = "2026-11-03T00:00:00.000Z";

function fixtureBook() {
  return bookSchema.parse({ id: "book_iso000001", title: "Isolation", createdAt: NOW, updatedAt: NOW });
}

function fixtureChapter() {
  return {
    ...chapterMetaSchema.parse({
      id: "ch_iso000001",
      title: "Kept",
      order: 1,
      createdAt: NOW,
      updatedAt: NOW
    }),
    content: "Kept line.\n",
    path: "0001-kept.md",
    wordCount: 2,
    hash: "a".repeat(64)
  };
}

function mockStudioDetail(detail: BookDetail) {
  const onNotice = mock((_error: unknown) => {});
  const save = mock(async (input: { content: string }) => {
    const chapter = detail.chapters[0];
    if (!chapter) throw new Error("The fixture has no readable chapter");
    const content = input.content.endsWith("\n") ? input.content : `${input.content}\n`;
    return {
      ok: true as const,
      data: {
        status: "saved" as const,
        chapter: { ...chapter, content, version: chapter.version + 1, hash: "b".repeat(64) }
      }
    };
  });
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: { open: mock(() => Promise.resolve({ ok: true, data: detail })) },
    chapters: {
      save,
      updateMeta: mock(() => Promise.resolve({ ok: true }))
    },
    conflicts: { list: mock(() => Promise.resolve({ ok: true, data: [] })) },
    drafts: {
      set: mock(() => Promise.resolve({ ok: true, data: null })),
      clear: mock(() => Promise.resolve({ ok: true, data: null })),
      onFlushRequest: mock(() => () => {})
    },
    recovery: { list: mock(() => Promise.resolve({ ok: true, data: [] })) },
    images: { list: mock(() => Promise.resolve({ ok: true, data: { manifest: { images: [] } } })) },
    library: { onChange: mock(() => () => {}) },
    agent: { onEvent: mock(() => () => {}) },
    voice: {
      connections: mock(async () => ({ ok: true, data: [] })),
      speakers: mock(async () => ({
        ok: true,
        data: { available: false, connectionLabel: null, endpoint: null, model: null, voices: [] }
      }))
    }
  };
  return { onNotice, save };
}

function mockStudio(chapterReadIssues: Array<{ fileName: string; order: number | null; reason: "invalid-format" }>) {
  return mockStudioDetail({ book: fixtureBook(), chapters: [fixtureChapter()], chapterReadIssues });
}

function renderWorkspace(bookId = "book_iso000001") {
  testing.render(
    React.createElement(WorkspaceView, {
      bookId,
      theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
      libraryRoot: "/tmp/studio-library",
      libraryStorage: undefined,
      onBack: () => {},
      onNotice: () => {},
      onSchemaRefusal: () => {}
    })
  );
  return testing.within(document.body);
}

describe("damaged chapter explanation", () => {
  test("a skipped file is named while the healthy chapter stays usable", async () => {
    mockStudio([{ fileName: "0002-broken.md", order: 2, reason: "invalid-format" }]);
    const view = renderWorkspace();

    await testing.waitFor(() => {
      expect(view.getByTestId("chapter-read-issues").textContent ?? "").toContain("0002-broken.md");
    });
    const notice = view.getByTestId("chapter-read-issues").textContent ?? "";
    expect(notice).toContain("invalid format");
    expect(notice).toContain("The rest of the book is unchanged.");
    // The healthy chapter is listed and opens in the editor.
    expect(view.getByText("Kept")).toBeTruthy();
    await testing.waitFor(() => {
      expect(view.getByTestId("manuscript-text")).toBeTruthy();
    });

    testing.fireEvent.click(view.getByTestId("dismiss-read-issues"));
    expect(view.queryByTestId("chapter-read-issues")).toBeNull();
    expect(view.getByText("Kept")).toBeTruthy();
  });

  test("a clean book shows no explanation", async () => {
    mockStudio([]);
    const view = renderWorkspace();
    await testing.waitFor(() => {
      expect(view.getByTestId("workspace-view")).toBeTruthy();
    });
    await testing.waitFor(() => {
      expect(view.getByText("Kept")).toBeTruthy();
    });
    expect(view.queryByTestId("chapter-read-issues")).toBeNull();
  });

  test("a real saved read names the malformed file while the valid chapter opens, saves and undoes", async () => {
    const library = await realUtf8Library(["Valid sentence stays.\n"]);
    const malformedFile = library.malformedFiles[0];
    if (!malformedFile) throw new Error("Missing malformed fixture file");
    try {
      const { save } = mockStudioDetail(library.detail);
      const view = renderWorkspace(library.detail.book.id);

      await testing.waitFor(() => {
        expect(view.getByTestId("chapter-read-issues").textContent ?? "").toContain(malformedFile);
      });
      const notice = view.getByTestId("chapter-read-issues").textContent ?? "";
      expect(notice).toContain("invalid format");
      expect(notice).toContain("The rest of the book is unchanged.");

      await testing.waitFor(() => expect(view.getByTestId("manuscript-text")).toBeTruthy());
      const editor = view.getByTestId("manuscript-text") as HTMLTextAreaElement;
      expect(editor.value).toBe("Valid sentence stays.\n");
      expect(editor.value).not.toContain("\uFFFD");

      // The valid chapter still navigates through its row.
      testing.fireEvent.click(view.getByTestId("chapter-row"));
      expect(view.getByText("Readable 1")).toBeTruthy();
      expect((view.getByTestId("manuscript-text") as HTMLTextAreaElement).value).toBe("Valid sentence stays.\n");

      // It still saves through the editor's own save command.
      testing.fireEvent.change(editor, { target: { value: "Edited valid words." } });
      testing.fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
      await testing.waitFor(() => expect(save).toHaveBeenCalled());
      expect(save.mock.calls[0]?.[0]).toMatchObject({ content: "Edited valid words." });

      // It still undoes through the editor's own undo command.
      testing.fireEvent.keyDown(editor, { key: "z", ctrlKey: true });
      await testing.waitFor(() => expect(editor.value).toBe("Valid sentence stays.\n"));
    } finally {
      await library.cleanup();
    }
  });
});
