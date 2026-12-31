/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import type { BookSummary, SearchHit } from "@ai-book-studio/core/schema";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let SearchDialog!: typeof import("@ai-book-studio/app/components/SearchDialog").SearchDialog;
let BookActionsDialog!: typeof import("@ai-book-studio/app/components/BookActionsDialog").BookActionsDialog;
let NewBookDialog!: typeof import("@ai-book-studio/app/components/NewBookDialog").NewBookDialog;

beforeAll(async () => {
  testing = await mountDom();
  ({ SearchDialog } = await import("@ai-book-studio/app/components/SearchDialog"));
  ({ BookActionsDialog } = await import("@ai-book-studio/app/components/BookActionsDialog"));
  ({ NewBookDialog } = await import("@ai-book-studio/app/components/NewBookDialog"));
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/*
 * The three book dialogs an author meets from the library and the workspace: search a book, rename
 * or delete it, and create one. The bridge is a stub; what is checked is what the author sees and
 * what each dialog asks the main process to do.
 */

const BOOK_ID = "book_dialogs01";

function studio(books: Record<string, unknown>): void {
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = { books };
}

/** A bridge call that stays pending until the test settles it, to see the busy state. */
function pending<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function view() {
  return testing.within(document.body);
}

/** The message of the first error a dialog handed to its notice callback. */
function noticed(onNotice: { mock: { calls: unknown[][] } }): string {
  const error = onNotice.mock.calls[0]?.[0];
  return error instanceof Error ? error.message : String(error);
}

const HITS: SearchHit[] = [
  { chapterId: "ch_dialogs01", chapterTitle: "The Tide", order: 1, line: 3, text: "The salt road was under water." },
  { chapterId: "ch_dialogs02", chapterTitle: "The Crossing", order: 2, line: 12, text: "Salt dried white on her boots." }
];

describe("search this book", () => {
  test("starts with a hint, searches for the trimmed words and lists every matching line", async () => {
    const search = mock(async () => ({ ok: true, data: HITS }));
    studio({ search });
    const onOpenChapter = mock((_chapterId: string) => {});
    const onClose = mock(() => {});
    testing.render(React.createElement(SearchDialog, { open: true, bookId: BOOK_ID, onClose, onOpenChapter }));

    const page = view();
    expect(page.getByText("Search finds lines, not whole paragraphs.")).toBeTruthy();
    const button = page.getByRole("button", { name: "Search" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    testing.fireEvent.change(page.getByRole("textbox", { name: "Search this book" }), { target: { value: "  salt  " } });
    expect(button.disabled).toBe(false);
    testing.fireEvent.click(button);

    await testing.waitFor(() => expect(page.getByText("2 matches")).toBeTruthy());
    expect(search).toHaveBeenCalledWith(BOOK_ID, "salt");
    const first = page.getByRole("button", { name: /Chapter 1 · The Tide · line 3/ });
    expect(first.textContent).toContain("The salt road was under water.");
    expect(page.getByRole("button", { name: /Chapter 2 · The Crossing · line 12/ })).toBeTruthy();

    testing.fireEvent.click(first);
    expect(onOpenChapter).toHaveBeenCalledWith("ch_dialogs01");
    // The mounted workspace owns the checked selection and closes only after commit.
    // A standalone result requests navigation without claiming that it succeeded.
    expect(onClose).not.toHaveBeenCalled();
    const dialog = page.getByRole("dialog", { name: "Search this book" });
    expect(dialog.contains(first)).toBe(true);
    testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("says when nothing matches, and counts a single match as one", async () => {
    const search = mock(async (_bookId: string, query: string) => ({
      ok: true,
      data: query === "lantern" ? [] : HITS.slice(0, 1)
    }));
    studio({ search });
    testing.render(
      React.createElement(SearchDialog, { open: true, bookId: BOOK_ID, onClose: () => {}, onOpenChapter: () => {} })
    );
    const page = view();
    const input = page.getByRole("textbox", { name: "Search this book" });

    testing.fireEvent.change(input, { target: { value: "lantern" } });
    testing.fireEvent.submit(input.closest("form") as HTMLFormElement);
    await testing.waitFor(() => expect(page.getByText("No matches for “lantern”.")).toBeTruthy());
    expect(page.queryByText("Search finds lines, not whole paragraphs.")).toBeNull();

    testing.fireEvent.change(input, { target: { value: "salt" } });
    testing.fireEvent.submit(input.closest("form") as HTMLFormElement);
    await testing.waitFor(() => expect(page.getByText("1 match")).toBeTruthy());
  });

  test("shows the search running, and why it failed when it does", async () => {
    const call = pending<unknown>();
    studio({ search: mock(() => call.promise) });
    testing.render(
      React.createElement(SearchDialog, { open: true, bookId: BOOK_ID, onClose: () => {}, onOpenChapter: () => {} })
    );
    const page = view();
    testing.fireEvent.change(page.getByRole("textbox", { name: "Search this book" }), { target: { value: "salt" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Search" }));

    const running = await page.findByRole("button", { name: "Searching…" });
    expect((running as HTMLButtonElement).disabled).toBe(true);
    await testing.act(async () => {
      call.settle({ ok: false, error: { code: "not-found", message: "That book is no longer in the library." } });
    });
    await testing.waitFor(() => expect(page.getByText("That book is no longer in the library.")).toBeTruthy());
    expect(page.queryByRole("button", { name: /Chapter/ })).toBeNull();
    expect((page.getByRole("button", { name: "Search" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("opening it again starts a fresh search", async () => {
    studio({ search: mock(async () => ({ ok: true, data: HITS })) });
    const props = { bookId: BOOK_ID, onClose: () => {}, onOpenChapter: () => {} };
    const rendered = testing.render(React.createElement(SearchDialog, { ...props, open: true }));
    const page = view();
    testing.fireEvent.change(page.getByRole("textbox", { name: "Search this book" }), { target: { value: "salt" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Search" }));
    await testing.waitFor(() => expect(page.getByText("2 matches")).toBeTruthy());

    rendered.rerender(React.createElement(SearchDialog, { ...props, open: false }));
    rendered.rerender(React.createElement(SearchDialog, { ...props, open: true }));
    expect((page.getByRole("textbox", { name: "Search this book" }) as HTMLInputElement).value).toBe("");
    expect(page.getByText("Search finds lines, not whole paragraphs.")).toBeTruthy();
    expect(page.queryByText("2 matches")).toBeNull();
  });
});

const SUMMARY: BookSummary = {
  id: BOOK_ID,
  title: "The Salt Road",
  description: "A road that floods twice a day.",
  stage: "drafting",
  chapterCount: 2,
  wordCount: 1478,
  updatedAt: "2026-11-03T00:00:00.000Z"
};

function bookSettings(books: Record<string, unknown>) {
  studio(books);
  const handlers = {
    onOpenChange: mock((_open: boolean) => {}),
    onSaved: mock((_book: unknown) => {}),
    onDeleted: mock((_bookId: string) => {}),
    onNotice: mock((_error: unknown) => {})
  };
  testing.render(React.createElement(BookActionsDialog, { book: SUMMARY, ...handlers }));
  return { page: view(), ...handlers };
}

describe("book settings", () => {
  test("shows the book as it is and saves a trimmed rename", async () => {
    const updated = { ...SUMMARY, title: "The Salt Road, Again" };
    const edit = mock(async (_bookId: string, _changes: unknown) => ({ ok: true, data: { status: "saved", book: updated } }));
    const { page, onSaved, onOpenChange } = bookSettings({ edit });
    const title = page.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    expect(title.value).toBe("The Salt Road");
    const about = page.getByRole("textbox", { name: /What is it about/ }) as HTMLTextAreaElement;
    expect(about.value).toBe("A road that floods twice a day.");

    testing.fireEvent.change(title, { target: { value: "  The Salt Road, Again  " } });
    testing.fireEvent.change(about, { target: { value: " A road that floods. " } });
    testing.fireEvent.click(page.getByRole("button", { name: "Save changes" }));

    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
    expect(edit).toHaveBeenCalledWith(BOOK_ID, {
      title: { from: "The Salt Road", to: "The Salt Road, Again" },
      description: { from: "A road that floods twice a day.", to: "A road that floods." }
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("a rename sends only the title, so a description written elsewhere meanwhile is kept", async () => {
    const edit = mock(async (_bookId: string, _changes: unknown) => ({ ok: true, data: { status: "saved", book: SUMMARY } }));
    const { page, onOpenChange } = bookSettings({ edit });
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "The Salt Crossing" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Save changes" }));

    await testing.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(edit).toHaveBeenCalledWith(BOOK_ID, { title: { from: "The Salt Road", to: "The Salt Crossing" } });
  });

  test("a rename another writer overlapped keeps their title, says so in the dialog and stays open", async () => {
    const theirs = { ...SUMMARY, title: "The Salt Causeway" };
    const edit = mock(async () => ({
      ok: true,
      data: { status: "conflict", book: theirs, savedAs: `books/${BOOK_ID}/conflicts/book.conflict-external-edit.device_a.json`, fields: ["title"] }
    }));
    const { page, onSaved, onNotice, onOpenChange } = bookSettings({ edit });
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "The Salt Crossing" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Save changes" }));

    // The note names the field and sits beside Show the copy, so it is not a notice that fades.
    const note = await testing.waitFor(() => page.getByTestId("book-settings-conflict"));
    expect(onSaved).toHaveBeenCalledWith(theirs);
    expect(note.textContent).toContain("The title");
    expect(note.textContent).toContain("your version was kept as a separate copy");
    expect(page.getByRole("button", { name: "Show the copy" })).toBeTruthy();
    expect(onNotice).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test("a book cannot be saved without a title, and Cancel saves nothing", () => {
    const edit = mock(async () => ({ ok: true, data: { status: "saved", book: SUMMARY } }));
    const { page, onOpenChange } = bookSettings({ edit });
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "   " } });
    expect((page.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);

    testing.fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(edit).not.toHaveBeenCalled();
  });

  test("a rename that fails is reported and the dialog stays open to try again", async () => {
    const edit = mock(async () => ({ ok: false, error: { code: "io", message: "The book folder is read-only." } }));
    const { page, onNotice, onSaved, onOpenChange } = bookSettings({ edit });
    testing.fireEvent.click(page.getByRole("button", { name: "Save changes" }));

    await testing.waitFor(() => expect(onNotice).toHaveBeenCalledTimes(1));
    expect(noticed(onNotice)).toBe("The book folder is read-only.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    await testing.waitFor(() =>
      expect((page.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(false)
    );
  });

  test("delete asks first: keeping the book backs out, confirming moves it to the trash", async () => {
    const call = pending<unknown>();
    const remove = mock(() => call.promise);
    const { page, onDeleted, onOpenChange } = bookSettings({ delete: remove });
    expect(page.getByText(/It moves to/).textContent).toContain(".studio/trash/books");

    testing.fireEvent.click(page.getByRole("button", { name: "Delete book…" }));
    testing.fireEvent.click(page.getByRole("button", { name: "Keep it" }));
    expect(page.queryByRole("button", { name: "Delete book" })).toBeNull();
    expect(remove).not.toHaveBeenCalled();

    testing.fireEvent.click(page.getByRole("button", { name: "Delete book…" }));
    testing.fireEvent.click(page.getByRole("button", { name: "Delete book" }));
    expect(((await page.findByRole("button", { name: "Moving…" })) as HTMLButtonElement).disabled).toBe(true);
    expect(remove).toHaveBeenCalledWith(BOOK_ID);

    await testing.act(async () => {
      call.settle({ ok: true, data: { trashedAt: "2026-11-03T00:00:00.000Z" } });
    });
    await testing.waitFor(() => expect(onDeleted).toHaveBeenCalledWith(BOOK_ID));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("a delete that fails is reported and can be tried again", async () => {
    const remove = mock(async () => ({ ok: false, error: { code: "io", message: "The trash folder could not be written." } }));
    const { page, onNotice, onDeleted } = bookSettings({ delete: remove });
    testing.fireEvent.click(page.getByRole("button", { name: "Delete book…" }));
    testing.fireEvent.click(page.getByRole("button", { name: "Delete book" }));

    await testing.waitFor(() => expect(onNotice).toHaveBeenCalledTimes(1));
    expect(noticed(onNotice)).toBe("The trash folder could not be written.");
    expect(onDeleted).not.toHaveBeenCalled();
    await testing.waitFor(() =>
      expect((page.getByRole("button", { name: "Delete book" }) as HTMLButtonElement).disabled).toBe(false)
    );
  });
});

function newBook(books: Record<string, unknown>, onCreated = mock(async (_bookId: string) => {})) {
  studio(books);
  const handlers = {
    onOpenChange: mock((_open: boolean) => {}),
    onCreated,
    onNotice: mock((_error: unknown) => {})
  };
  testing.render(React.createElement(NewBookDialog, { open: true, ...handlers }));
  return { page: view(), ...handlers };
}

describe("new book", () => {
  test("creates the book from the trimmed title and line, then hands over its id", async () => {
    const call = pending<unknown>();
    const create = mock(() => call.promise);
    const handoff = pending<void>();
    const onCreated = mock((_bookId: string) => handoff.promise);
    const { page, onOpenChange } = newBook({ create }, onCreated);
    const button = page.getByRole("button", { name: "Create book" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const input = page.getByRole("textbox", { name: "Title" });
    const form = input.closest("form");
    if (!form) throw new Error("Missing new book form");
    const body = input.closest(".thin-scroll");
    expect(form.id).toBeTruthy();
    expect(button.getAttribute("form")).toBe(form.id);
    expect(button.form).toBe(form);
    expect(button.type).toBe("submit");
    expect(body?.classList.contains("min-h-0")).toBe(true);
    expect(body?.classList.contains("overflow-y-auto")).toBe(true);
    expect(body?.contains(button)).toBe(false);
    const footer = button.closest('[data-slot="dialog-footer"]');
    expect(footer?.classList.contains("flex-wrap")).toBe(true);
    expect(footer?.contains(page.getByRole("button", { name: "Cancel" }))).toBe(true);
    expect(footer?.className).toContain("[&_button]:min-h-11");
    expect(footer?.className).toContain("[&_button]:min-w-11");
    expect(input.classList.contains("min-h-11")).toBe(true);
    expect(page.getByRole("textbox", { name: /What is it about/ }).classList.contains("min-h-11")).toBe(true);
    const dialog = page.getByRole("dialog", { name: "New book" });
    expect(dialog.className).toContain("[&_[aria-label=Close]]:min-h-11");
    expect(dialog.className).toContain("[&_[aria-label=Close]]:min-w-11");
    expect(dialog.textContent).toContain("This saves a book in your library. Nothing is sent to a provider.");

    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "  The Lighthouse  " } });
    testing.fireEvent.change(page.getByRole("textbox", { name: /What is it about/ }), {
      target: { value: " A keeper and her letters. " }
    });
    testing.fireEvent.click(button);
    expect(((await page.findByRole("button", { name: "Creating…" })) as HTMLButtonElement).disabled).toBe(true);
    expect(create).toHaveBeenCalledWith({ title: "The Lighthouse", description: "A keeper and her letters." });
    expect((input as HTMLInputElement).disabled).toBe(true);
    expect((page.getByRole("textbox", { name: /What is it about/ }) as HTMLTextAreaElement).disabled).toBe(true);
    const cancel = page.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    const close = testing.within(dialog).getByRole("button", { name: "Close" }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    expect(close.disabled).toBe(true);
    expect(testing.within(dialog).getByRole("status").textContent).toBe("Creating your book. Please wait.");
    expect(form.getAttribute("aria-busy")).toBe("true");
    testing.fireEvent.click(cancel);
    testing.fireEvent.click(close);
    testing.fireEvent.keyDown(dialog, { key: "Escape" });
    testing.fireEvent.submit(form);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);

    await testing.act(async () => {
      call.settle({ ok: true, data: { id: "book_created01", title: "The Lighthouse" } });
    });
    await testing.waitFor(() => expect(onCreated).toHaveBeenCalledWith("book_created01"));
    expect(onCreated).toHaveBeenCalledTimes(1);
    // The create ACK is not the completed parent handoff. Keep this visit
    // locked until the original refresh/navigation callback has settled.
    expect(page.getByRole("dialog", { name: "New book" }) === dialog).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(close.disabled).toBe(true);
    expect((input as HTMLInputElement).disabled).toBe(true);
    testing.fireEvent.keyDown(dialog, { key: "Escape" });
    testing.fireEvent.submit(form);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    await testing.act(async () => handoff.settle(undefined));
    await testing.waitFor(() => expect(cancel.disabled).toBe(false));
    expect(close.disabled).toBe(false);
    expect(form.getAttribute("aria-busy")).toBe("false");
    testing.fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("optional book details persist exact tags and a chosen narrator without a provider call", async () => {
    const create = mock(async () => ({ ok: true, data: { id: "book_created01" } }));
    const { page, onCreated } = newBook({ create });
    const dialog = page.getByRole("dialog", { name: "New book" });
    const summary = dialog.querySelector("details > summary");
    if (!summary) throw new Error("Missing book details disclosure");
    testing.fireEvent.click(summary);
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "  Field notes  " } });
    testing.fireEvent.change(page.getByRole("textbox", { name: /Tags/ }), { target: { value: " Journal \nField notes\n" } });
    const button = page.getByRole("button", { name: "Create book" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    const tagsField = page.getByRole("textbox", { name: /Tags/ });
    testing.fireEvent.change(tagsField, { target: { value: "x".repeat(81) } });
    expect(button.disabled).toBe(true);
    expect(page.getByRole("alert").textContent).toContain("up to 80 characters");
    expect(create).not.toHaveBeenCalled();
    testing.fireEvent.change(tagsField, { target: { value: " Journal \nField notes\n" } });
    expect(button.disabled).toBe(false);
    expect(tagsField.classList.contains("min-h-11")).toBe(true);
    expect(page.getByRole("combobox", { name: "Narrator voice" }).parentElement?.className).toContain("[&>select]:min-h-11");
    testing.fireEvent.change(page.getByRole("combobox", { name: "Narrator voice" }), { target: { value: "provider" } });
    expect(button.disabled).toBe(true);
    testing.fireEvent.change(page.getByRole("combobox", { name: "Voice provider" }), { target: { value: "openai" } });
    testing.fireEvent.change(page.getByRole("combobox", { name: "Voice model" }), { target: { value: "gpt-4o-mini-tts" } });
    testing.fireEvent.change(page.getByRole("combobox", { name: "Voice" }), { target: { value: "nova" } });
    expect(button.disabled).toBe(false);
    testing.fireEvent.click(button);
    await testing.waitFor(() => expect(onCreated).toHaveBeenCalledWith("book_created01"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      title: "Field notes", description: "",
      studioMetadata: {
        version: 1,
        tags: [" Journal ", "Field notes"],
        narrator: { kind: "provider", provider: "openai", model: "gpt-4o-mini-tts", voice: "nova" }
      }
    });
  });

  test("only explicitly local installed voices are offered, and an optional narrator can be skipped", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
    const speak = mock(() => {});
    const getVoices = mock(() => [
      { voiceURI: "local:fixture", name: "Local fixture", lang: "en-US", localService: true },
      { voiceURI: "remote:fixture", name: "Remote fixture", lang: "en-US", localService: false },
      { voiceURI: "ambiguous:fixture", name: "Ambiguous local fixture", lang: "en-US", localService: true },
      { voiceURI: "ambiguous:fixture", name: "Ambiguous remote fixture", lang: "en-US", localService: false },
      { voiceURI: "duplicate:fixture", name: "Duplicate fixture", lang: "en-US", localService: true },
      { voiceURI: "duplicate:fixture", name: "Duplicate fixture", lang: "en-US", localService: true }
    ]);
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: { getVoices, speak, addEventListener: () => {}, removeEventListener: () => {} }
    });
    try {
      const create = mock(async () => ({ ok: true, data: { id: "book_created01" } }));
      const { page, onCreated } = newBook({ create });
      const dialog = page.getByRole("dialog", { name: "New book" });
      const summary = dialog.querySelector("details > summary");
      if (!summary) throw new Error("Missing book details disclosure");
      testing.fireEvent.click(summary);
      testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "Journal" } });
      const kind = page.getByRole("combobox", { name: "Narrator voice" });
      testing.fireEvent.change(kind, { target: { value: "device" } });
      expect(page.getByRole("option", { name: /Local fixture/ })).toBeTruthy();
      expect(page.queryByRole("option", { name: /Remote fixture/ })).toBeNull();
      expect(page.queryByRole("option", { name: /Ambiguous/ })).toBeNull();
      expect(page.queryByRole("option", { name: /Duplicate/ })).toBeNull();
      const button = page.getByRole("button", { name: "Create book" }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      testing.fireEvent.change(page.getByRole("combobox", { name: "Local voice" }), { target: { value: "local:fixture" } });
      expect(button.disabled).toBe(false);
      // Capability disappears before a voiceschanged notification. Create must recheck, not send.
      getVoices.mockReturnValue([
        { voiceURI: "local:fixture", name: "Local fixture", lang: "en-US", localService: false }
      ]);
      testing.fireEvent.click(button);
      expect(create).not.toHaveBeenCalled();
      expect(button.disabled).toBe(true);
      expect(page.getByRole("alert").textContent).toContain("Choose an installed local voice");
      testing.fireEvent.change(kind, { target: { value: "none" } });
      testing.fireEvent.click(button);
      await testing.waitFor(() => expect(onCreated).toHaveBeenCalledWith("book_created01"));
      expect(create).toHaveBeenCalledWith({ title: "Journal", description: "" });
      expect(getVoices).toHaveBeenCalled();
      expect(speak).not.toHaveBeenCalled();
    } finally {
      if (descriptor) Object.defineProperty(window, "speechSynthesis", descriptor);
      else Reflect.deleteProperty(window, "speechSynthesis");
    }
  });

  test("the native form still submits by its own form event", async () => {
    const create = mock(async () => ({ ok: true, data: { id: "book_created01" } }));
    const { page, onCreated } = newBook({ create });
    const input = page.getByRole("textbox", { name: "Title" });
    testing.fireEvent.change(input, { target: { value: "  The Lighthouse  " } });
    const form = input.closest("form");
    if (!form) throw new Error("Missing new book form");
    testing.fireEvent.submit(form);
    await testing.waitFor(() => expect(onCreated).toHaveBeenCalledWith("book_created01"));
    expect(create).toHaveBeenCalledWith({ title: "The Lighthouse", description: "" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("a book that cannot be created is reported and the form can be sent again", async () => {
    const create = mock(async () => ({ ok: false, error: { code: "invalid", message: "Choose a library folder first." } }));
    const { page, onNotice, onCreated } = newBook({ create });
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "The Lighthouse" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Create book" }));

    await testing.waitFor(() => expect(onNotice).toHaveBeenCalledTimes(1));
    expect(noticed(onNotice)).toBe("Choose a library folder first.");
    expect(onCreated).not.toHaveBeenCalled();
    await testing.waitFor(() =>
      expect((page.getByRole("button", { name: "Create book" }) as HTMLButtonElement).disabled).toBe(false)
    );
  });

  test("Cancel closes without creating anything", () => {
    const create = mock(async () => ({ ok: true, data: { id: "book_created01" } }));
    const { page, onOpenChange } = newBook({ create });
    testing.fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(create).not.toHaveBeenCalled();
  });
});
