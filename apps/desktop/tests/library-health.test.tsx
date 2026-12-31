/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { bookSchema } from "@ai-book-studio/core/schema";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let LibraryView!: typeof import("@ai-book-studio/app/views/LibraryView").LibraryView;
let useLibraryArchive!: typeof import("@ai-book-studio/app/hooks/use-library-archive").useLibraryArchive;

beforeAll(async () => {
  testing = await mountDom();
  ({ LibraryView } = await import("@ai-book-studio/app/views/LibraryView"));
  ({ useLibraryArchive } = await import("@ai-book-studio/app/hooks/use-library-archive"));
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/**
 * Spec 028 T005: the library list shows the location health line. The line
 * carries the derived state label and author copy; a failed check reports
 * through onNotice and leaves no stale line behind.
 */

interface HealthData {
  state: string;
  label: string;
  count: number;
  severity: "info" | "warning" | "danger";
  message: string;
  action: { id: string; label: string; safe: true };
}

const READY: HealthData = {
  state: "ready",
  label: "Ready",
  count: 0,
  severity: "info",
  message: "This location is ready.",
  action: { id: "continue", label: "Continue working", safe: true }
};

const NOT_DOWNLOADED: HealthData = {
  state: "not-downloaded",
  label: "Not downloaded",
  count: 2,
  severity: "danger",
  message: "2 files are still online-only. The studio cannot read them; open them to download before editing.",
  action: { id: "download-files", label: "Open files to download", safe: true }
};

function stubStudio(locationHealth: () => Promise<unknown>) {
  const onNotice = mock((_error: unknown) => {});
  const onOpenBook = mock((_bookId: string) => {});
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: { listWithIssues: mock(() => Promise.resolve({ ok: true, data: { books: [], bookReadIssues: [] } })) },
    library: {
      importLegacy: mock(() => Promise.resolve({ ok: true, data: null })),
      exportArchive: mock(() => Promise.resolve({ ok: true, data: null })),
      importArchive: mock(() => Promise.resolve({ ok: true, data: null })),
      locationHealth,
      reveal: mock(() => Promise.resolve({ ok: true, data: null }))
    }
  };
  return { onNotice, onOpenBook };
}

function LibraryVisits({ visible = true, ...props }: Omit<React.ComponentProps<typeof LibraryView>, "archive"> & { visible?: boolean }) {
  const archive = useLibraryArchive();
  return visible ? React.createElement(LibraryView, { ...props, archive }) : null;
}

function libraryProps(mocks: ReturnType<typeof stubStudio>, root = "/tmp/studio-library") {
  return {
    library: { root, deviceId: "device_test000001", deviceName: "Test device" },
    theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
    onOpenBook: mocks.onOpenBook,
    onChooseLibrary: () => {},
    onLibraryImported: () => {},
    onNotice: mocks.onNotice
  };
}

function renderLibrary(mocks: ReturnType<typeof stubStudio>) {
  testing.render(React.createElement(LibraryVisits, libraryProps(mocks)));
  return testing.within(document.body);
}

describe("Library book management", () => {
  test("book management is named separately from app Settings and returns focus without changing the book", async () => {
    const health = mock(async () => ({ ok: true, data: READY }));
    const mocks = stubStudio(health);
    const book = {
      id: "book_manage0001",
      title: "The Salt Road",
      description: "A road that floods.",
      chapterCount: 1,
      wordCount: 12,
      stage: "drafting" as const,
      updatedAt: "2026-12-09T16:00:00.000Z"
    };
    const list = mock(async () => ({
      ok: true as const,
      data: { books: [book, { ...book, id: "book_manage0002", title: "" }], bookReadIssues: [] }
    }));
    const edit = mock(async () => ({ ok: false as const, error: { code: "io" as const, message: "Unexpected edit" } }));
    const remove = mock(async () => ({ ok: false as const, error: { code: "io" as const, message: "Unexpected delete" } }));
    const exportImages = mock(async () => ({ ok: true as const, data: { status: "cancelled" as const } }));
    window.studio.books.listWithIssues = list;
    window.studio.books.edit = edit;
    window.studio.books.delete = remove;
    window.studio.books.exportImages = exportImages;
    const view = renderLibrary(mocks);
    await view.findByTestId("location-health");
    const manage = await view.findByRole("button", { name: "Manage The Salt Road" });
    const untitled = view.getByRole("button", { name: "Manage this book" });
    expect(view.getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Settings for The Salt Road" })).toBeNull();
    for (const button of [manage, untitled]) {
      expect(button.getAttribute("data-testid")).toBe("book-actions");
      expect(button.getAttribute("title")).toBe("Manage book");
      expect(button.tagName).toBe("BUTTON");
      button.focus();
      expect(document.activeElement === button).toBe(true);
      testing.fireEvent.click(button);
      const dialog = view.getByRole("dialog", { name: "Manage book" });
      const content = testing.within(dialog);
      const title = content.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
      expect(title.value).toBe(button === manage ? book.title : "");
      expect(content.getByRole("button", { name: "Save changes" })).toBeTruthy();
      expect(content.getByRole("button", { name: "Export images" })).toBeTruthy();
      expect(content.getByRole("button", { name: "Delete book…" })).toBeTruthy();
      testing.fireEvent.click(content.getByRole("button", { name: "Cancel" }));
      await testing.waitFor(() => {
        expect(view.queryByRole("dialog", { name: "Manage book" }) === null).toBe(true);
        expect(document.activeElement === button).toBe(true);
      });
    }
    expect(list).toHaveBeenCalledTimes(1);
    expect(health).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(exportImages).not.toHaveBeenCalled();
    expect(mocks.onOpenBook).not.toHaveBeenCalled();
    expect(mocks.onNotice).not.toHaveBeenCalled();
  });

});

describe("Library keyboard card reveal", () => {
  test("reveals only a whole fitting current keyboard card in its own scrollport", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    const book = {
      id: "book_focus0001", title: "Older book", description: "A synthetic book.",
      chapterCount: 1, wordCount: 12, stage: "drafting" as const, updatedAt: "2026-12-09T16:00:00.000Z"
    };
    window.studio.books.listWithIssues = mock(async () => ({
      ok: true as const, data: { books: [{ ...book, id: "book_focus0002", title: "Newer book" }, book], bookReadIssues: [] }
    }));
    const rendered = testing.render(React.createElement(LibraryVisits, libraryProps(mocks)));
    const view = testing.within(document.body);
    const card = (await view.findByRole("heading", { name: book.title })).closest("button");
    const owner = view.getByTestId("library-view"), main = owner.querySelector("main.thin-scroll");
    const settings = view.getByRole("button", { name: "Settings" });
    if (!(card instanceof HTMLButtonElement) || !(main instanceof HTMLElement)) throw new Error("missing native card");
    const descriptors = new Map(["requestAnimationFrame", "cancelAnimationFrame"].map(key => [key, Object.getOwnPropertyDescriptor(window, key)] as const));
    const globals = [document.documentElement, document.body].map(node => [node, node.getAttribute("style")] as const);
    const callbacks = new Map<number, FrameRequestCallback>(), cancelled = new Set<number>();
    let sequence = 0, top = 20, extent = 300, targetTop = 160, height = 60, keyboard = true, writes = 0, outerWrites = 0;
    const nativeMatches = card.matches.bind(card);
    settings.focus();
    try {
      Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: (callback: FrameRequestCallback) => { callbacks.set(++sequence, callback); return sequence; } });
      Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: (handle: number) => { cancelled.add(handle); } });
      Object.defineProperty(card, "matches", { configurable: true, value: (selector: string) => selector === ":focus-visible" ? keyboard : nativeMatches(selector) });
      for (let node: HTMLElement | null = card; node; node = node.parentElement) Object.assign(node.style, { visibility: "visible", opacity: "1", display: "block", overflowX: "visible", overflowY: "visible" });
      Object.assign(main.style, { overflowX: "hidden", overflowY: "auto", scrollBehavior: "auto" });
      Object.defineProperties(main, {
        clientLeft: { configurable: true, value: 0 }, clientTop: { configurable: true, value: 0 },
        clientWidth: { configurable: true, value: 200 }, clientHeight: { configurable: true, value: 100 },
        scrollHeight: { configurable: true, get: () => extent }, scrollLeft: { configurable: true, value: 0 },
        scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = value; writes++; } },
        getBoundingClientRect: { configurable: true, value: () => new DOMRect(10, 100, 200, 100) }
      });
      Object.defineProperty(owner, "scrollTop", { configurable: true, get: () => 7, set: () => { outerWrites++; } });
      Object.defineProperty(card, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(20, targetTop - (top - 20), 120, height) });

      // This is a mounted geometry model, not native layout or a trusted keyboard receipt.
      const first = sequence + 1;
      card.focus();
      expect(document.activeElement).toBe(card);
      expect(sequence).toBe(first);
      callbacks.get(first)?.(0);
      expect(top).toBe(40);
      expect(writes).toBe(1);
      expect(card.getBoundingClientRect().bottom).toBe(200);
      expect(document.activeElement).toBe(card);

      // Already exposed, oversized, insufficient capacity, and fractional
      // exact fit with neither safe projected integer edge must not scroll.
      for (const geometry of [{ y: 120, h: 60, extent: 300 }, { y: 160, h: 120, extent: 300 }, { y: 160, h: 60, extent: 125 }, { y: 100.4, h: 100, extent: 300 }]) {
        settings.focus();
        top = 20; targetTop = geometry.y; height = geometry.h; extent = geometry.extent;
        card.focus();
        callbacks.get(sequence)?.(0);
        expect(top).toBe(20);
        expect(writes).toBe(1);
        expect(document.activeElement).toBe(card);
      }

      // A newer focus or input owns the scroll. Late canceled callbacks do nothing.
      settings.focus(); top = 20; targetTop = 160; height = 60; extent = 300;
      card.focus(); const stale = sequence;
      settings.focus();
      expect(cancelled.has(stale)).toBe(true);
      callbacks.get(stale)?.(0);
      expect(document.activeElement).toBe(settings);
      card.focus(); const wheel = sequence;
      testing.fireEvent.wheel(main);
      expect(cancelled.has(wheel)).toBe(true);
      callbacks.get(wheel)?.(0);
      expect(writes).toBe(1);

      settings.focus(); keyboard = false;
      const beforePointer = sequence;
      card.focus();
      expect(sequence).toBe(beforePointer);
      expect(writes).toBe(1);

      settings.focus(); keyboard = true;
      targetTop = 140.4;
      card.focus();
      callbacks.get(sequence)?.(0);
      expect(top).toBe(21);
      expect(writes).toBe(2);
      expect(card.getBoundingClientRect().top >= 100).toBe(true);
      expect(card.getBoundingClientRect().bottom <= 200).toBe(true);
      expect(document.activeElement).toBe(card);
      expect(owner.scrollTop).toBe(7);
      expect(outerWrites).toBe(0);
      expect(mocks.onOpenBook).not.toHaveBeenCalled();

      settings.focus(); card.focus(); const unmounted = sequence;
      rendered.unmount();
      expect(cancelled.has(unmounted)).toBe(true);
      callbacks.get(unmounted)?.(0);
      expect(writes).toBe(2);
    } finally {
      try { rendered.unmount(); } finally {
        for (const [node, style] of globals) {
          if (style === null) node.removeAttribute("style");
          else node.setAttribute("style", style);
        }
        for (const [key, descriptor] of descriptors) {
          if (descriptor) Object.defineProperty(window, key, descriptor);
          else Reflect.deleteProperty(window, key);
        }
      }
    }
  });
});

describe("Library archive controls", () => {
  for (const action of ["export", "import"] as const) {
    test(`keeps focus on ${action} through the busy render and disables it when focus leaves`, async () => {
      const view = renderLibrary(stubStudio(async () => ({ ok: true, data: READY })));
      await view.findByTestId("location-health");
      const active = view.getByTestId<HTMLButtonElement>(`${action}-archive`);
      const peer = view.getByTestId<HTMLButtonElement>(action === "export" ? "import-archive" : "export-archive");
      const next = view.getByRole("button", { name: "Settings" });
      const reply = Promise.withResolvers<{ ok: true; data: null }>();
      const dispatch = mock(() => {
        // A competing action can fire before React commits its disabled state.
        if (dispatch.mock.calls.length === 1) {
          active.click();
          peer.click();
        }
        return reply.promise;
      });
      const competing = mock(async () => ({ ok: true as const, data: null }));
      window.studio.library.exportArchive = action === "export" ? dispatch : competing;
      window.studio.library.importArchive = action === "import" ? dispatch : competing;

      active.focus();
      testing.act(() => active.click());
      expect(document.activeElement).toBe(active);
      expect(active.disabled).toBe(false);
      expect(active.getAttribute("aria-disabled")).toBe("true");
      expect(active.tabIndex).toBe(-1);
      expect(peer.disabled).toBe(true);
      testing.act(() => {
        active.click();
        peer.click();
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(competing).not.toHaveBeenCalled();

      testing.act(() => next.focus());
      expect(active.disabled).toBe(true);
      await testing.act(async () => reply.resolve({ ok: true, data: null }));
      expect(document.activeElement).toBe(next);
      expect(active.hasAttribute("aria-disabled")).toBe(false);
      expect(active.tabIndex).toBe(0);
      expect(peer.disabled).toBe(false);
      await testing.act(async () => peer.click());
      expect(competing).toHaveBeenCalledTimes(1);
    });
  }

  test("announces a completed export and keeps focus on the Export control", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    window.studio.library.exportArchive = mock(async () => ({
      ok: true as const,
      data: { path: "/tmp/out/library.zip", entryCount: 6, expandedBytes: 1234 }
    }));
    const view = renderLibrary(mocks);
    await view.findByTestId("location-health");
    const button = view.getByTestId<HTMLButtonElement>("export-archive");
    button.focus();
    await testing.act(async () => button.click());
    const status = view.getByTestId("library-archive-status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("Exported 6 files to library.zip.");
    expect(document.activeElement).toBe(button);
  });

  test("announces a completed import and moves focus to the named result", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    let listing = 0;
    window.studio.books.listWithIssues = mock(() => {
      listing += 1;
      const books =
        listing > 1
          ? [
              {
                id: "book_imported0001",
                title: "Imported book",
                description: "",
                chapterCount: 1,
                wordCount: 12,
                stage: "drafting" as const,
                updatedAt: "2026-12-09T16:00:00.000Z"
              }
            ]
          : [];
      return Promise.resolve({ ok: true as const, data: { books, bookReadIssues: [] } });
    });
    window.studio.library.importArchive = mock(async () => ({
      ok: true as const,
      data: {
        library: { root: "/tmp/imported", deviceId: "device_imported01", deviceName: "Test device" },
        bookCount: 1
      }
    }));
    const view = renderLibrary(mocks);
    await view.findByTestId("location-health");
    const button = view.getByTestId<HTMLButtonElement>("import-archive");
    button.focus();
    await testing.act(async () => button.click());
    const status = view.getByTestId("library-archive-status");
    expect(status.textContent).toBe("Imported 1 book into /tmp/imported.");
    expect(document.activeElement).toBe(view.getByTestId("book-card"));
    expect(view.getByTestId("book-card")).toBeTruthy();
  });

  test("returns focus to the Import control after a refusal", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    window.studio.library.importArchive = mock(async () => ({
      ok: false as const,
      error: { code: "io", message: "Archive refused." }
    }));
    const view = renderLibrary(mocks);
    await view.findByTestId("location-health");
    const button = view.getByTestId<HTMLButtonElement>("import-archive");
    button.focus();
    await testing.act(async () => button.click());
    expect(mocks.onNotice).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
  });

  test("announces a cancelled export and keeps focus on the Export control", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    window.studio.library.exportArchive = mock(async () => ({ ok: true as const, data: null }));
    const view = renderLibrary(mocks);
    await view.findByTestId("location-health");
    const button = view.getByTestId<HTMLButtonElement>("export-archive");
    button.focus();
    await testing.act(async () => button.click());
    const status = view.getByTestId("library-archive-status");
    expect(status.textContent).toBe("Export cancelled. Nothing was written.");
    expect(document.activeElement).toBe(button);
  });

  test("clears the archive status when the active library changes", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    window.studio.library.exportArchive = mock(async () => ({
      ok: true as const,
      data: { path: "/tmp/out/library.zip", entryCount: 1, expandedBytes: 1234 }
    }));
    const props = libraryProps(mocks);
    const rendered = testing.render(React.createElement(LibraryVisits, props));
    const view = testing.within(rendered.container);
    await view.findByTestId("location-health");
    const button = view.getByTestId<HTMLButtonElement>("export-archive");
    button.focus();
    await testing.act(async () => button.click());
    expect(view.getByTestId("library-archive-status").textContent).toBe("Exported 1 file to library.zip.");

    rendered.rerender(React.createElement(LibraryVisits, libraryProps(mocks, "/tmp/second-library")));
    await testing.waitFor(() => {
      if (view.getByTestId("library-archive-status").textContent !== "") {
        throw new Error("archive status has not cleared after the library change");
      }
    });
  });

  test("holds the original archive request across Library visits and admits one fresh request after settlement", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    const props = libraryProps(mocks);
    const rendered = testing.render(React.createElement(LibraryVisits, props));
    const view = testing.within(rendered.container);
    await view.findByTestId("location-health");
    const original = view.getByTestId<HTMLButtonElement>("export-archive");
    const exportReply = Promise.withResolvers<{ ok: true; data: null }>();
    const refusal = { ok: false, error: { code: "io", message: "Archive refused." } } as const;
    const importReply = Promise.withResolvers<typeof refusal>();
    const exportArchive = mock(() => exportReply.promise);
    const importArchive = mock(() => importReply.promise);
    window.studio.library.exportArchive = exportArchive;
    window.studio.library.importArchive = importArchive;

    original.focus();
    testing.act(() => original.click());
    expect(document.activeElement).toBe(original);
    rendered.rerender(React.createElement(LibraryVisits, { ...props, visible: false }));
    expect(original.isConnected).toBe(false);
    rendered.rerender(React.createElement(LibraryVisits, props));
    await view.findByTestId("location-health");
    const freshExport = view.getByTestId<HTMLButtonElement>("export-archive");
    const freshImport = view.getByTestId<HTMLButtonElement>("import-archive");
    expect(freshExport).not.toBe(original);
    expect(freshExport.disabled).toBe(true);
    expect(freshImport.disabled).toBe(true);
    const newBook = testing.within(view.getByRole("banner")).getByRole("button", { name: "New book" });
    newBook.focus();
    testing.act(() => {
      freshExport.click();
      freshImport.click();
      testing.fireEvent.click(freshExport);
      testing.fireEvent.click(freshImport);
    });
    expect(exportArchive).toHaveBeenCalledTimes(1);
    expect(importArchive).toHaveBeenCalledTimes(0);

    await testing.act(async () => exportReply.resolve({ ok: true, data: null }));
    expect(document.activeElement).toBe(newBook);
    expect(freshExport.disabled).toBe(false);
    expect(freshImport.disabled).toBe(false);
    testing.act(() => {
      freshImport.click();
      freshImport.click();
      freshExport.click();
    });
    expect(importArchive).toHaveBeenCalledTimes(1);
    expect(exportArchive).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(newBook);
    expect(freshImport.disabled).toBe(true);
    expect(freshExport.disabled).toBe(true);

    await testing.act(async () => importReply.resolve(refusal));
    expect(mocks.onNotice).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(newBook);
    await testing.act(async () => freshExport.click());
    expect(exportArchive).toHaveBeenCalledTimes(2);
  });
});

describe("Library New Book handoff", () => {
  test("keeps the created book's original dialog visit through the held Library refresh", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    const created = bookSchema.parse({ id: "book_pending01", title: "Synthetic acknowledged book", createdAt: "2026-12-09T16:00:00.000Z", updatedAt: "2026-12-09T16:00:00.000Z" });
    const createReply = Promise.withResolvers<{ ok: true; data: typeof created }>();
    const result = { ok: true as const, data: { books: [{ id: created.id, title: created.title, description: created.description, stage: created.stage, updatedAt: created.updatedAt, chapterCount: 0, wordCount: 0 }], bookReadIssues: [] } };
    const refreshReply = Promise.withResolvers<typeof result>();
    const create = mock(() => createReply.promise);
    let visits = 0;
    const list = mock(() => ++visits === 1 ? Promise.resolve({ ok: true as const, data: { books: [], bookReadIssues: [] } }) : refreshReply.promise);
    window.studio.books.create = create;
    window.studio.books.listWithIssues = list;
    const view = renderLibrary(mocks);
    const empty = await view.findByTestId("library-empty");
    const launcher = testing.within(empty).getByRole("button", { name: "New book" });
    testing.fireEvent.click(launcher);
    const dialog = view.getByRole("dialog", { name: "New book" });
    const content = testing.within(dialog);
    const title = content.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    testing.fireEvent.change(title, { target: { value: created.title } });
    testing.fireEvent.click(content.getByRole("button", { name: "Create book" }));
    const cancel = content.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    const close = content.getByRole("button", { name: "Close" }) as HTMLButtonElement;
    try {
      expect(create).toHaveBeenCalledTimes(1);
      await testing.act(async () => createReply.resolve({ ok: true, data: created }));
      await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      expect(view.getByRole("dialog", { name: "New book" }) === dialog).toBe(true);
      expect(dialog.isConnected).toBe(true);
      expect(title.value).toBe(created.title);
      expect(title.disabled).toBe(true);
      expect(cancel.disabled).toBe(true);
      expect(close.disabled).toBe(true);
      testing.fireEvent.click(cancel);
      testing.fireEvent.click(close);
      testing.fireEvent.keyDown(dialog, { key: "Escape" });
      expect(view.getByRole("dialog", { name: "New book" }) === dialog).toBe(true);
      expect(mocks.onOpenBook).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledTimes(1);
      await testing.act(async () => refreshReply.resolve(result));
      await testing.waitFor(() => {
        expect(view.queryByRole("dialog", { name: "New book" })).toBeNull();
        expect(mocks.onOpenBook).toHaveBeenCalledWith(created.id);
      });
      expect(mocks.onOpenBook).toHaveBeenCalledTimes(1);
      expect(mocks.onNotice).not.toHaveBeenCalled();
    } finally {
      createReply.resolve({ ok: true, data: created });
      refreshReply.resolve(result);
    }
  });
});

describe("compact Library density and explicit actions", () => {
  test("keeps archive actions named and cancel returns to the exact empty-library launcher without creating", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    const create = mock(async () => ({ ok: false as const, error: { code: "io" as const, message: "Unexpected create" } }));
    window.studio.books.create = create;
    const view = renderLibrary(mocks);
    const empty = await view.findByTestId("library-empty");
    for (const rule of ["mt-4", "px-4", "py-8", "min-[700px]:mt-10", "min-[700px]:px-8", "min-[700px]:py-14"]) {
      expect(empty.classList.contains(rule)).toBe(true);
    }
    const exportControl = view.getByRole("button", { name: "Export library archive" });
    const importControl = view.getByRole("button", { name: "Import library archive" });
    const folderControl = view.getByRole("button", { name: "Change folder…" });
    for (const control of [exportControl, importControl, folderControl]) {
      expect(control.classList.contains("max-[999px]:min-h-11")).toBe(true);
      expect(control.classList.contains("max-[999px]:min-w-11")).toBe(true);
    }
    expect(exportControl.textContent?.startsWith("Export")).toBe(true);
    expect(importControl.textContent?.startsWith("Import")).toBe(true);
    for (const control of [exportControl, importControl]) {
      expect(control.querySelector("span span")?.textContent).toBe(" archive…");
      expect(control.querySelector("span span")?.classList.contains("min-[520px]:inline")).toBe(true);
    }
    const launcher = testing.within(empty).getByRole("button", { name: "New book" });
    const headerLauncher = testing.within(view.getByRole("banner")).getByRole("button", { name: "New book" });
    expect(launcher === headerLauncher).toBe(false);
    launcher.focus();
    testing.fireEvent.click(launcher);
    const dialog = view.getByRole("dialog", { name: "New book" });
    const form = testing.within(dialog);
    testing.fireEvent.change(form.getByRole("textbox", { name: "Title" }), { target: { value: "Synthetic cancelled draft" } });
    testing.fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    await testing.waitFor(() => {
      expect(view.queryByRole("dialog", { name: "New book" })).toBeNull();
      expect(document.activeElement === launcher).toBe(true);
    });
    expect(create).not.toHaveBeenCalled();
    expect(mocks.onOpenBook).not.toHaveBeenCalled();
    expect(mocks.onNotice).not.toHaveBeenCalled();
  });
});

describe("library location health line", () => {
  test("a ready location shows the state label and copy", async () => {
    const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
    renderLibrary(mocks);

    await testing.waitFor(() => {
      expect(testing.within(document.body).getByTestId("location-health")).toBeTruthy();
    });
    const line = testing.within(document.body).getByTestId("location-health");
    expect(line.textContent).toContain("Ready");
    expect(line.textContent).toContain("This location is ready.");
    expect(line.classList.contains("wrap-anywhere")).toBe(true);
    expect(testing.within(line).getByText(READY.message).classList.contains("truncate")).toBe(false);
    expect(mocks.onNotice).not.toHaveBeenCalled();
  });

  test("a danger state marks the label destructive and names the count", async () => {
    const mocks = stubStudio(() => Promise.resolve({ ok: true, data: NOT_DOWNLOADED }));
    renderLibrary(mocks);

    await testing.waitFor(() => {
      expect(testing.within(document.body).getByTestId("location-health")).toBeTruthy();
    });
    const line = testing.within(document.body).getByTestId("location-health");
    expect(line.textContent).toContain("Not downloaded");
    expect(line.textContent).toContain(NOT_DOWNLOADED.message);
    expect(line.classList.contains("wrap-anywhere")).toBe(true);
    expect(testing.within(line).getByText(NOT_DOWNLOADED.message).classList.contains("truncate")).toBe(false);
    const label = line.querySelector("span");
    expect(label?.className).toContain("text-destructive");
  });

  test("a failed check reports through onNotice and leaves no line", async () => {
    const mocks = stubStudio(() =>
      Promise.resolve({ ok: false, error: { code: "io", message: "Scan failed." } })
    );
    const view = renderLibrary(mocks);

    await testing.waitFor(() => expect(mocks.onNotice).toHaveBeenCalled());
    expect(view.queryByTestId("location-health")).toBeNull();
  });

  test("switching libraries refreshes the line instead of keeping the old state", async () => {
    const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
    const rendered = testing.render(
      React.createElement(LibraryVisits, libraryProps(mocks, "/tmp/first"))
    );
    await testing.waitFor(() => {
      expect(testing.within(document.body).getByTestId("location-health")).toBeTruthy();
    });

    (globalThis as unknown as { window: { studio: { library: { locationHealth: unknown } } } }).window.studio.library.locationHealth =
      () => Promise.resolve({ ok: true, data: NOT_DOWNLOADED });
    rendered.rerender(
      React.createElement(LibraryVisits, libraryProps(mocks, "/tmp/second"))
    );

    await testing.waitFor(() => {
      const line = testing.within(document.body).queryByTestId("location-health");
      if (!line?.textContent?.includes("Not downloaded")) throw new Error("health line has not refreshed yet");
    });
  });
});

test("a settled Legacy import result keeps its keyboard visit when it stops scrolling", async () => {
  const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
  window.studio.platform = "linux";
  let tall = true;
  let imported = 0;
  window.studio.library.importLegacy = mock(async () => ({
    ok: true as const,
    data: { imported: ++imported, books: [], recognised: [], warnings: [], notImported: [], oldModelId: null }
  }));
  const view = renderLibrary(mocks);
  const importButton = view.getByRole("button", { name: "Import backup" });
  const newBook = view.getAllByRole("button", { name: "New book" })[0]!;

  testing.fireEvent.click(importButton);
  const result = await view.findByRole("region", { name: "Library operation result" });
  // Supply only the two sizes happy-dom cannot measure for the rendered result.
  Object.defineProperties(result, {
    clientHeight: { value: 80 },
    scrollHeight: { get: () => tall ? 200 : 80 }
  });

  testing.fireEvent.click(importButton);
  await testing.waitFor(() => expect(result.tabIndex).toBe(0));
  result.focus();
  expect(document.activeElement).toBe(result);
  result.scrollTop = 120;

  tall = false;
  testing.fireEvent.click(importButton);
  await testing.waitFor(() => expect(result.getAttribute("tabindex")).toBe("-1"));
  expect(result.textContent).toBe("Imported 3 books and 0 chapters.");
  expect(document.activeElement).toBe(result);
  expect(result.scrollTop).toBe(0);

  newBook.focus();
  tall = true;
  testing.fireEvent.click(importButton);
  await testing.waitFor(() => expect(result.tabIndex).toBe(0));
  expect(document.activeElement).toBe(newBook);
  tall = false;
  testing.fireEvent.click(importButton);
  await testing.waitFor(() => expect(result.getAttribute("tabindex")).toBe("-1"));
  expect(result.textContent).toBe("Imported 5 books and 0 chapters.");
  expect(document.activeElement).toBe(newBook);
  expect(mocks.onNotice).not.toHaveBeenCalled();
});

/**
 * Spec 003 T025: the accessible Library success result shows every warning the
 * legacy import handler returns, scoped to the destination library visit.
 */
describe("Library legacy import warnings", () => {
  const archiveWarning = "The old conversation was saved to legacy/conversation.json.";
  const secondWarning = "The old model “old-model” was reported but not adopted.";
  const summary = "Imported 1 book and 2 chapters with 1 picture.";

  function legacyReport(warnings: string[]) {
    return {
      imported: 1,
      books: [{ title: "Earlier book", chapters: 2, characters: 120, memories: 1, images: 1 }],
      recognised: [] as Array<{ title: string; bookId: string }>,
      warnings,
      notImported: [] as string[],
      oldModelId: null
    };
  }

  async function renderAndImport(warnings: string[]) {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    window.studio.platform = "linux";
    window.studio.library.importLegacy = mock(async () => ({ ok: true as const, data: legacyReport(warnings) }));
    const view = renderLibrary(mocks);
    await view.findByTestId("location-health");
    await testing.act(async () => view.getByRole("button", { name: "Import backup" }).click());
    return { mocks, view };
  }

  test("shows every handler warning in the named result", async () => {
    const { view } = await renderAndImport([archiveWarning, secondWarning]);

    const result = await view.findByRole("region", { name: "Library operation result" });
    expect(result.getAttribute("aria-live")).toBe("polite");
    expect(result.textContent).toContain(summary);

    const warnings = view.getByRole("list", { name: "Import warnings" });
    expect(result.contains(warnings)).toBe(true);
    expect(testing.within(warnings).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      archiveWarning,
      secondWarning
    ]);
  });

  test("an empty warning list keeps the exact summary and renders no list", async () => {
    const { view } = await renderAndImport([]);

    const result = await view.findByRole("region", { name: "Library operation result" });
    expect(result.textContent).toBe(summary);
    expect(view.queryByRole("list", { name: "Import warnings" })).toBeNull();
  });

  test("keeps the result for the same library root and clears it for a different root", async () => {
    const mocks = stubStudio(async () => ({ ok: true, data: READY }));
    window.studio.platform = "linux";
    window.studio.library.importLegacy = mock(async () => ({
      ok: true as const,
      data: legacyReport([archiveWarning])
    }));
    const rendered = testing.render(
      React.createElement(LibraryVisits, libraryProps(mocks, "/tmp/first-library"))
    );
    const view = testing.within(rendered.container);
    await view.findByTestId("location-health");
    await testing.act(async () => view.getByRole("button", { name: "Import backup" }).click());
    expect((await view.findByRole("region", { name: "Library operation result" })).textContent).toContain(
      archiveWarning
    );

    rendered.rerender(React.createElement(LibraryVisits, libraryProps(mocks, "/tmp/first-library")));
    expect(view.getByRole("region", { name: "Library operation result" }).textContent).toContain(archiveWarning);

    rendered.rerender(React.createElement(LibraryVisits, libraryProps(mocks, "/tmp/second-library")));
    await testing.waitFor(() => {
      if (view.queryByRole("region", { name: "Library operation result" })) {
        throw new Error("legacy import result has not cleared after the library change");
      }
    });
  });

  test("clears the prior result as a later import starts and stays clear after cancellation", async () => {
    const { view } = await renderAndImport([archiveWarning]);
    const button = view.getByRole("button", { name: "Import backup" });
    expect(view.getByRole("region", { name: "Library operation result" })).toBeTruthy();

    const reply = Promise.withResolvers<{ ok: true; data: null }>();
    window.studio.library.importLegacy = mock(() => reply.promise);
    testing.act(() => button.click());
    await testing.waitFor(() => {
      if (view.getByRole("region", { name: "Library operation result" }).textContent !== "") {
        throw new Error("legacy import result has not cleared as the import started");
      }
    });
    expect(view.queryByRole("list", { name: "Import warnings" })).toBeNull();
    await testing.act(async () => reply.resolve({ ok: true, data: null }));
    expect(view.queryByRole("region", { name: "Library operation result" })).toBeNull();
  });

  test("clears a settled result when a later import fails", async () => {
    const { mocks, view } = await renderAndImport([archiveWarning]);
    window.studio.library.importLegacy = mock(async () => ({
      ok: false as const,
      error: { code: "io", message: "The backup could not be read." }
    }));
    await testing.act(async () => view.getByRole("button", { name: "Import backup" }).click());
    await testing.waitFor(() => expect(mocks.onNotice).toHaveBeenCalledTimes(1));
    expect(view.queryByRole("region", { name: "Library operation result" })).toBeNull();
  });
});
