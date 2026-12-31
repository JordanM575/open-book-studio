/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { mockElectron } from "./support/mock-electron";
import { IPC } from "@ai-book-studio/core/ipc";
import { bookSchema, type BookMeta } from "@ai-book-studio/core/schema";

type Handler = (event: unknown, payload: unknown) => Promise<unknown>;

let testing!: typeof import("@testing-library/react/pure");
// Loaded in beforeAll, once the DOM exists.
let StoryBibleDialog!: typeof import("@ai-book-studio/app/components/StoryBibleDialog").StoryBibleDialog;
let Library!: typeof import("../src/main/library/store").Library;
let DraftBuffer!: typeof import("../src/main/drafts").DraftBuffer;
let registerIpc!: typeof import("../src/main/ipc").registerIpc;
let createChapterTools!: typeof import("../src/main/agent/tools").createChapterTools;

const handlers = new Map<string, Handler>();
const shown: string[] = [];
const roots: string[] = [];

beforeAll(async () => {
  testing = await mountDom();
  mockElectron(tmpdir(), {
    handle: (channel, handler) => {
      handlers.set(channel, handler);
    },
    showItemInFolder: (path) => {
      shown.push(path);
    }
  });
  ({ StoryBibleDialog } = await import("@ai-book-studio/app/components/StoryBibleDialog"));
  ({ Library } = await import("../src/main/library/store"));
  ({ DraftBuffer } = await import("../src/main/drafts"));
  ({ registerIpc } = await import("../src/main/ipc"));
  ({ createChapterTools } = await import("../src/main/agent/tools"));
});
afterAll(async () => {
  // Later files share the one Electron mock, so it goes back to its defaults.
  mockElectron(tmpdir());
  await unmountDom();
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
afterEach(() => testing.cleanup());

const BOOK_ID = "book_bible000001";
const NOW = "2026-11-03T00:00:00.000Z";

function bibleBook(): BookMeta {
  return bookSchema.parse({
    id: BOOK_ID,
    title: "The Salt Road",
    description: "A crossing at low tide.",
    createdAt: NOW,
    updatedAt: NOW,
    characters: [
      { id: "char_bible000001", name: "Mara", role: "Keeper", description: "Keeps the light.", motivations: "", notes: "" }
    ],
    memories: [{ id: "mem_bible000001", text: "The lighthouse went dark once.", importance: "high", createdAt: NOW, updatedAt: NOW }]
  });
}

/** The dialog saves through `books.edit`; `update` is there to prove it is no longer used. */
function mockEdit(result: unknown) {
  const edit = mock((_bookId: string, _changes: unknown) => Promise.resolve(result));
  const update = mock(() => Promise.resolve({ ok: false, error: { code: "invalid", message: "Not this channel." } }));
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    books: { edit, update }
  };
  return edit;
}

function renderDialog(book: BookMeta, handlers: { onSaved?: () => void; onClose?: () => void; onNotice?: (error: unknown) => void } = {}) {
  const onSaved = mock(handlers.onSaved ?? (() => {}));
  const onClose = mock(handlers.onClose ?? (() => {}));
  const onNotice = mock(handlers.onNotice ?? ((_error: unknown) => {}));
  const onConflictCopy = mock(() => {});
  testing.render(
    React.createElement(StoryBibleDialog, { open: true, book, onClose, onSaved, onConflictCopy, onNotice })
  );
  return { onSaved, onClose, onNotice, onConflictCopy };
}

describe("StoryBibleDialog", () => {
  test("Notebook sections mount only their own fields while preserving every staged value until one checked save", async () => {
    const saved = bibleBook();
    const edit = mockEdit({ ok: true, data: { status: "saved", book: saved } });
    const { onClose } = renderDialog(saved);
    const page = testing.within(document.body);
    const select = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
    const dialog = page.getByRole("dialog", { name: "Notebook" });
    expect(dialog.className).toContain("h-[75dvh]");
    expect(dialog.className).toContain("[@media(max-width:360px)]:h-full");
    expect(dialog.className).toContain("[@media(max-height:480px)]:h-full");
    expect(dialog.className).not.toContain("[@media(min-width:600px)_and_(min-height:600px)]:h-auto");
    const overview = page.getByRole("button", { name: "Overview" });
    const navigation = overview.closest("fieldset");
    expect(navigation?.className).toContain("grid-cols-[repeat(auto-fit,minmax(min(100%,4rem),1fr))]");
    const body = dialog.querySelector<HTMLElement>('[data-slot="dialog-scroll-body"]');
    if (!body) throw new Error("Notebook scroll body missing");
    expect(body.contains(navigation)).toBe(true);
    expect(navigation?.classList.contains("sticky")).toBe(true);
    expect(navigation?.classList.contains("bg-card")).toBe(true);
    expect(navigation?.classList.contains("bg-background")).toBe(false);
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    expect(close).not.toBeNull();
    expect(dialog.className).toContain("[&_[data-slot=dialog-heading-row]>button]:min-h-11");
    for (const field of ["Title", "Genres", "Influences"]) {
      expect(page.getByRole("textbox", { name: field }).classList.contains("min-h-11")).toBe(true);
    }
    expect(overview.getAttribute("aria-pressed")).toBe("true");
    expect(overview.classList.contains("min-h-11")).toBe(true);
    expect(page.queryByRole("button", { name: "Add character" })).toBeNull();
    expect(page.queryByRole("textbox", { name: "Note 1" })).toBeNull();
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "Field journal" } });
    body.scrollTop = 125;
    expect(body.scrollTop).toBe(125);
    select("Structure");
    expect(body.scrollTop).toBe(0);
    expect(page.getByRole("button", { name: /beginning/i }).classList.contains("min-h-11")).toBe(true);
    const outline = page.getByPlaceholderText("A crossing at low tide. Two sisters, one letter, and the town that remembers.");
    testing.fireEvent.change(outline, { target: { value: "Reference plan" } });
    expect(page.queryByRole("textbox", { name: "Title" })).toBeNull();
    select("People");
    select("Edit character Mara");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Name of character 1" }), { target: { value: "Mara Voss" } });
    select("Done editing");
    await testing.waitFor(() => expect(document.activeElement === page.getByRole("button", { name: "Edit character Mara Voss" })).toBe(true));
    select("Notes");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Note 1" }), { target: { value: "Archive reference" } });
    expect(page.queryByRole("button", { name: "Edit character Mara Voss" })).toBeNull();
    select("Overview");
    expect((page.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Field journal");
    select("Structure");
    expect((page.getByPlaceholderText("A crossing at low tide. Two sisters, one letter, and the town that remembers.") as HTMLTextAreaElement).value).toBe("Reference plan");
    select("People");
    expect(page.getByRole("button", { name: "Edit character Mara Voss" })).toBeTruthy();
    select("Notes");
    expect((page.getByRole("textbox", { name: "Note 1" }) as HTMLTextAreaElement).value).toBe("Archive reference");
    const save = page.getByTestId("save-story-bible");
    expect(page.getByRole("textbox", { name: "Note 1" }).closest(".thin-scroll")?.contains(save)).toBe(false);
    expect(edit).not.toHaveBeenCalled();
    testing.fireEvent.click(save);
    await testing.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[1]).toMatchObject({
      title: { from: saved.title, to: "Field journal" },
      outline: { from: saved.outline, to: "Reference plan" },
      characters: { from: saved.characters, to: [{ ...saved.characters[0], name: "Mara Voss" }] },
      memories: { from: saved.memories, to: [{ ...saved.memories[0], text: "Archive reference", updatedAt: expect.any(String) }] }
    });
  });

  test("character labels stay visible and uniquely identify filled and newly added profiles", async () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    renderDialog(bibleBook());
    const page = testing.within(document.body);
    const open = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
    function field(label: string, number: number, value: string) {
      const profile = testing.within(page.getByRole("dialog", { name: "Character profile" }));
      const control = profile.getByRole("textbox", { name: `${label} of character ${number}` }) as HTMLInputElement | HTMLTextAreaElement;
      expect(control.value).toBe(value);
      const caption = control.closest("label")?.querySelector("span");
      expect(caption?.firstChild?.textContent).toBe(label);
      expect(caption?.classList.contains("sr-only")).toBe(false);
      return control;
    }
    testing.fireEvent.click(page.getByRole("button", { name: "People" }));
    open("Edit character Mara");
    const name = field("Name", 1, "Mara");
    field("Role", 1, "Keeper");
    field("Description", 1, "Keeps the light.");
    expect(page.getByRole("dialog", { name: "Character profile" }).className).toContain("h-[75dvh]");
    testing.fireEvent.change(name, { target: { value: "Mara Voss" } });
    field("Name", 1, "Mara Voss");
    open("Done editing");
    await testing.waitFor(() => expect(document.activeElement === page.getByRole("button", { name: "Edit character Mara Voss" })).toBe(true));
    open("Add character");
    field("Name", 2, "");
    field("Role", 2, "");
    field("Description", 2, "");
    expect(page.queryByRole("textbox", { name: "Name of character 1" })).toBeNull();
    open("Done editing");
    open("Edit character Mara Voss");
    field("Name", 1, "Mara Voss");
    expect(edit).not.toHaveBeenCalled();
  });

  test("profile keeps compact header and actions separate from the scrollable identity fields", async () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    renderDialog(bibleBook());
    const page = testing.within(document.body);
    testing.fireEvent.click(page.getByRole("button", { name: "People" }));
    testing.fireEvent.click(page.getByRole("button", { name: "Edit character Mara" }));
    const dialog = page.getByRole("dialog", { name: "Character profile" });
    expect(dialog.className).toContain("h-[75dvh]");
    expect(dialog.className).toContain("[@media(max-width:360px)]:h-full");
    expect(dialog.className).toContain("[@media(max-height:480px)]:h-full");
    expect(dialog.className).toContain("[@media(min-width:600px)_and_(min-height:600px)]:h-auto");
    expect(dialog.className).toContain("[@media(min-width:600px)_and_(min-height:600px)]:max-h-[75dvh]");
    const description = dialog.querySelector('[data-slot="dialog-description"]');
    expect(description?.textContent).toBe("Draft only until Save changes.");
    const scoped = testing.within(dialog);
    const name = scoped.getByRole("textbox", { name: "Name of character 1" });
    expect(name.closest("label")?.querySelector('[aria-hidden="true"]')?.textContent).toBe("M");
    expect(name.closest('[class*="min-[600px]:grid-cols-2"]')).not.toBeNull();
    expect(scoped.queryByTestId("character-profile-notes-identity")).toBeNull();
    const body = name.closest<HTMLElement>(".thin-scroll");
    if (!body) throw new Error("Profile scroll body missing");
    const profileNavigation = scoped.getByRole("button", { name: "Identity" }).closest("fieldset");
    expect(body.contains(profileNavigation)).toBe(true);
    expect(profileNavigation?.classList.contains("sticky")).toBe(true);
    expect(profileNavigation?.classList.contains("bg-card")).toBe(true);
    expect(profileNavigation?.classList.contains("bg-background")).toBe(false);
    expect(profileNavigation?.getAttribute("data-profile-section")).toBe("identity");
    expect(body.scrollTop).toBe(0);
    const footer = scoped.getByRole("button", { name: "Done editing" }).closest('[data-slot="dialog-footer"]');
    expect(body?.classList.contains("min-h-0")).toBe(true);
    expect(body?.classList.contains("overflow-y-auto")).toBe(true);
    expect(body?.contains(scoped.getByRole("button", { name: "Motivation & notes" }))).toBe(true);
    expect(body?.contains(footer)).toBe(false);
    expect(footer?.className).toContain("[&_button]:min-h-11");
    expect(footer?.className).toContain("[&_button]:h-auto");
    expect(footer?.className).toContain("[@media(max-width:360px)]:grid-cols-2");
    body.scrollTop = 100;
    expect(body.scrollTop).toBe(100);
    testing.fireEvent.click(scoped.getByRole("button", { name: "Motivation & notes" }));
    expect(body.scrollTop).toBe(0);
    expect(profileNavigation?.getAttribute("data-profile-section")).toBe("notes");
    const notesIdentity = scoped.getByTestId("character-profile-notes-identity");
    expect(notesIdentity.textContent).toContain("Mara");
    expect(scoped.queryByRole("textbox", { name: "Name of character 1" })).toBeNull();
    testing.fireEvent.click(scoped.getByRole("button", { name: "Identity" }));
    expect(scoped.queryByTestId("character-profile-notes-identity")).toBeNull();
    expect((scoped.getByRole("textbox", { name: "Name of character 1" }) as HTMLInputElement).value).toBe("Mara");
    testing.fireEvent.click(scoped.getByRole("button", { name: "Done editing" }));
    await testing.waitFor(() => expect(document.activeElement === page.getByRole("button", { name: "Edit character Mara" })).toBe(true));
    expect(edit).not.toHaveBeenCalled();
  });

  test("meaningful unnamed cards refuse every edit and focus the first invalid Name", () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    const { onSaved, onClose } = renderDialog(bibleBook());
    const page = testing.within(document.body);
    const click = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
    click("People");
    click("Add character");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Description of character 2" }), { target: { value: "Keeps a tide journal." } });
    click("Done editing");
    click("Add character");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Role of character 3" }), { target: { value: "Pilot" } });
    click("Done editing");
    click("Overview");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "Another title" } });
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    const name = page.getByRole("textbox", { name: "Name of character 2" });
    expect(document.activeElement === name).toBe(true);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe(page.getByRole("alert").id);
    expect(page.getByRole("alert").textContent).toContain("Enter a name");
    expect((page.getByRole("textbox", { name: "Description of character 2" }) as HTMLTextAreaElement).value).toBe("Keeps a tide journal.");
    expect(edit).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    testing.fireEvent.change(name, { target: { value: "Ada" } });
    click("Done editing");
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    const next = page.getByRole("textbox", { name: "Name of character 3" });
    expect(document.activeElement === next).toBe(true);
    expect(next.getAttribute("aria-describedby")).toBe(page.getByRole("alert").id);
    expect((page.getByRole("textbox", { name: "Role of character 3" }) as HTMLInputElement).value).toBe("Pilot");
    expect(edit).not.toHaveBeenCalled();
    click("Done editing");
    click("Remove character");
    expect(page.queryByRole("alert")).toBeNull();
    click("Edit character Ada");
    expect((page.getByRole("textbox", { name: "Description of character 2" }) as HTMLTextAreaElement).value).toBe("Keeps a tide journal.");
    expect(edit).not.toHaveBeenCalled();
  });

  test("clearing every field of an existing character is not removal; explicit Remove still saves", async () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: { ...bibleBook(), characters: [] } } });
    const { onClose } = renderDialog(bibleBook());
    const page = testing.within(document.body);
    testing.fireEvent.click(page.getByRole("button", { name: "People" }));
    testing.fireEvent.click(page.getByRole("button", { name: "Edit character Mara" }));
    for (const label of ["Name", "Role", "Description"]) {
      testing.fireEvent.change(page.getByRole("textbox", { name: `${label} of character 1` }), { target: { value: "" } });
    }
    testing.fireEvent.click(page.getByRole("button", { name: "Done editing" }));
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    expect(document.activeElement === page.getByRole("textbox", { name: "Name of character 1" })).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    testing.fireEvent.click(page.getByRole("button", { name: "Done editing" }));
    testing.fireEvent.click(page.getByRole("button", { name: "Remove character" }));
    expect(page.queryByRole("alert")).toBeNull();
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[1]).toEqual({ characters: { from: bibleBook().characters, to: [] } });
  });

  test("profile notes are staged and discard cancels only that profile draft", async () => {
    const saved = bibleBook();
    const edit = mockEdit({ ok: true, data: { status: "saved", book: saved } });
    renderDialog(saved);
    const page = testing.within(document.body);
    const click = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "Other Notebook draft" } });
    click("People");
    click("Edit character Mara");
    const identity = page.getByTestId("character-profile").getAttribute("data-character-id");
    click("Motivation & notes");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Motivations of character 1" }), { target: { value: "Find the letter." } });
    testing.fireEvent.change(page.getByRole("textbox", { name: "Notes of character 1" }), { target: { value: "Keeps a worn map." } });
    click("Cancel profile");
    expect(page.getByRole("alert").textContent).toContain("Other Notebook drafts stay intact.");
    click("Keep editing");
    expect(document.activeElement === page.getByRole("textbox", { name: "Motivations of character 1" })).toBe(true);
    expect((page.getByRole("textbox", { name: "Notes of character 1" }) as HTMLTextAreaElement).value).toBe("Keeps a worn map.");
    click("Cancel profile");
    click("Discard profile changes");
    click("Overview");
    expect((page.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Other Notebook draft");
    click("People");
    click("Edit character Mara");
    expect(page.getByTestId("character-profile").getAttribute("data-character-id")).toBe(identity);
    click("Motivation & notes");
    expect((page.getByRole("textbox", { name: "Motivations of character 1" }) as HTMLTextAreaElement).value).toBe("");
    expect((page.getByRole("textbox", { name: "Notes of character 1" }) as HTMLTextAreaElement).value).toBe("");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Motivations of character 1" }), { target: { value: "Find the letter." } });
    testing.fireEvent.change(page.getByRole("textbox", { name: "Notes of character 1" }), { target: { value: "Keeps a worn map." } });
    click("Done editing");
    expect(edit).not.toHaveBeenCalled();
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    expect(edit.mock.calls[0]?.[1]).toMatchObject({
      characters: { from: saved.characters, to: [{ ...saved.characters[0], motivations: "Find the letter.", notes: "Keeps a worn map." }] }
    });
  });

  test("a pending checked Notebook save cannot open or change the character roster", async () => {
    const saved = bibleBook();
    let release!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => { release = resolve; });
    const edit = mockEdit(pending);
    const { onSaved } = renderDialog(saved);
    const page = testing.within(document.body);
    testing.fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: "Checked title" } });
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    try {
      await testing.waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
      testing.fireEvent.click(page.getByRole("button", { name: "People" }));
      for (const name of ["Add character", "Edit character Mara", "Remove Mara"]) {
        const button = page.getByRole("button", { name }) as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        testing.fireEvent.click(button);
      }
      expect(page.queryByRole("dialog", { name: "Character profile" })).toBeNull();
      expect(page.getByRole("button", { name: "Edit character Mara" })).toBeTruthy();
    } finally {
      await testing.act(async () => { release({ ok: true, data: { status: "saved", book: { ...saved, title: "Checked title" } } }); await pending; });
    }
    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledTimes(1);
  });

  test("an existing note is removed only by its explicit Remove action", async () => {
    const saved = { ...bibleBook(), memories: [] };
    const edit = mockEdit({ ok: true, data: { status: "saved", book: saved } });
    const { onClose } = renderDialog(bibleBook());
    const page = testing.within(document.body);
    testing.fireEvent.click(page.getByRole("button", { name: "Notes" }));
    const note = page.getByRole("textbox", { name: "Note 1" });
    testing.fireEvent.change(note, { target: { value: " " } });
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    expect(document.activeElement === note).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    testing.fireEvent.click(page.getByRole("button", { name: "Remove note 1" }));
    expect(page.queryByRole("alert")).toBeNull();
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[1]).toEqual({ memories: { from: bibleBook().memories, to: [] } });
  });

  test("a new note touched and returned to its default shape still requires text or explicit Remove", async () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    const { onClose } = renderDialog(bibleBook());
    const page = testing.within(document.body);
    testing.fireEvent.click(page.getByRole("button", { name: "Notes" }));
    const save = page.getByTestId("save-story-bible");
    testing.fireEvent.click(page.getByRole("button", { name: "Add note" }));
    const text = page.getByRole("textbox", { name: "Note 2" });
    testing.fireEvent.change(text, { target: { value: "A draft note" } });
    testing.fireEvent.change(text, { target: { value: "" } });
    testing.fireEvent.click(save);
    expect(document.activeElement === text).toBe(true);
    expect(text.getAttribute("aria-invalid")).toBe("true");
    expect(edit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    testing.fireEvent.click(page.getByRole("button", { name: "Remove note 2" }));
    expect(page.queryByRole("alert")).toBeNull();

    testing.fireEvent.click(page.getByRole("button", { name: "Add note" }));
    const importance = page.getByRole("combobox", { name: "Importance of note 2" });
    testing.fireEvent.change(importance, { target: { value: "high" } });
    testing.fireEvent.change(importance, { target: { value: "medium" } });
    const blank = page.getByRole("textbox", { name: "Note 2" });
    testing.fireEvent.click(save);
    expect(document.activeElement === blank).toBe(true);
    expect(blank.getAttribute("aria-invalid")).toBe("true");
    expect(edit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    testing.fireEvent.click(page.getByRole("button", { name: "Remove note 2" }));
    expect(page.queryByRole("alert")).toBeNull();

    testing.fireEvent.click(page.getByRole("button", { name: "Add note" }));
    testing.fireEvent.click(save);
    // Only this never-touched placeholder may be omitted; nothing else changed.
    await testing.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[1]).toEqual({});
  });

  test("dark primary Save changes keeps an AA night label", () => {
    renderDialog(bibleBook());
    const save = testing.within(document.body).getByTestId("save-story-bible");
    expect(save.className).toContain("dark:text-(color:--night-950)");
  });

  test("stages character and memory edits and sends only them, each with the value it started from", async () => {
    const saved = { ...bibleBook(), title: "The Salt Road" };
    const edit = mockEdit({ ok: true, data: { status: "saved", book: saved } });
    const { onSaved, onClose } = renderDialog(bibleBook());

    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "People" }));
    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "Edit character Mara" }));
    testing.fireEvent.change(testing.within(document.body).getByPlaceholderText("Name") as HTMLInputElement, {
      target: { value: "Mara Voss" }
    });
    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "Done editing" }));
    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "Notes" }));
    testing.fireEvent.change(testing.within(document.body).getByDisplayValue("The lighthouse went dark once.") as HTMLTextAreaElement, {
      target: { value: "The lighthouse went dark twice." }
    });
    testing.fireEvent.change(testing.within(document.body).getByRole("combobox", { name: "Importance of note 1" }), {
      target: { value: "low" }
    });
    testing.fireEvent.click(testing.within(document.body).getByTestId("save-story-bible"));

    await testing.waitFor(() => expect(edit).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const [bookId, changes] = edit.mock.calls[0] as [string, Record<string, { from: unknown; to: unknown }>];
    expect(bookId).toBe(BOOK_ID);
    // The title, outline and the rest were not touched, so they are not sent and cannot be written.
    expect(Object.keys(changes).sort()).toEqual(["characters", "memories"]);
    expect(changes.characters).toEqual({
      from: bibleBook().characters,
      to: [{ id: "char_bible000001", name: "Mara Voss", role: "Keeper", description: "Keeps the light.", motivations: "", notes: "" }]
    });
    expect(changes.memories?.from).toEqual(bibleBook().memories);
    expect(changes.memories?.to).toEqual([expect.objectContaining({ text: "The lighthouse went dark twice.", importance: "low" })]);
    expect(onSaved).toHaveBeenCalledWith(saved);
    expect(onClose).toHaveBeenCalled();
  });

  test("cancel discards a staged removal without writing", () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    const { onClose } = renderDialog(bibleBook());

    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "People" }));
    testing.fireEvent.click(testing.within(document.body).getByLabelText("Remove Mara"));
    expect(testing.within(document.body).queryByRole("button", { name: "Edit character Mara" })).toBeNull();
    testing.fireEvent.click(testing.within(document.body).getByText("Cancel"));

    expect(edit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  test("a blank title disables saving", () => {
    const edit = mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    renderDialog(bibleBook());

    testing.fireEvent.change(testing.within(document.body).getByLabelText("Title") as HTMLInputElement, {
      target: { value: "   " }
    });
    expect((testing.within(document.body).getByTestId("save-story-bible") as HTMLButtonElement).disabled).toBe(true);
    expect(edit).not.toHaveBeenCalled();
  });

  test("a failed save keeps the dialog open and reports the error", async () => {
    const edit = mockEdit({ ok: false, error: { code: "io", message: "The disk gave up." } });
    const { onClose, onNotice } = renderDialog(bibleBook());

    testing.fireEvent.change(testing.within(document.body).getByLabelText("Title") as HTMLInputElement, {
      target: { value: "The Salt Crossing" }
    });
    testing.fireEvent.click(testing.within(document.body).getByTestId("save-story-bible"));

    await testing.waitFor(() => expect(onNotice).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(edit).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(testing.within(document.body).getByTestId("save-story-bible")).toBeTruthy();
  });

  test("each memory's controls have stable names tied to its row number", () => {
    mockEdit({ ok: true, data: { status: "saved", book: bibleBook() } });
    const book = bibleBook();
    book.memories = [
      { id: "mem_bible000001", text: "The lighthouse went dark once.", importance: "high", createdAt: NOW, updatedAt: NOW },
      { id: "mem_bible000002", text: "Mara keeps a spare key.", importance: "low", createdAt: NOW, updatedAt: NOW }
    ];
    renderDialog(book);

    const dialog = testing.within(testing.within(document.body).getByRole("dialog", { name: "Notebook" }));
    testing.fireEvent.click(dialog.getByRole("button", { name: "Notes" }));
    function expectMemory(number: number, text: string, value: string) {
      const textbox = dialog.getByRole("textbox", { name: `Note ${number}` }) as HTMLTextAreaElement;
      const importance = dialog.getByRole("combobox", { name: `Importance of note ${number}` }) as HTMLSelectElement;
      const remove = dialog.getByRole("button", { name: `Remove note ${number}` });
      expect(textbox.value).toBe(text);
      expect(importance.value).toBe(value);
      return { textbox, importance, remove };
    }

    const first = expectMemory(1, "The lighthouse went dark once.", "high");
    const second = expectMemory(2, "Mara keeps a spare key.", "low");

    testing.fireEvent.change(first.textbox, { target: { value: "The lighthouse went dark twice." } });
    testing.fireEvent.change(second.importance, { target: { value: "medium" } });
    expectMemory(1, "The lighthouse went dark twice.", "high");
    expectMemory(2, "Mara keeps a spare key.", "medium");

    testing.fireEvent.click(dialog.getByRole("button", { name: "Add note" }));
    expectMemory(1, "The lighthouse went dark twice.", "high");
    expectMemory(2, "Mara keeps a spare key.", "medium");
    expectMemory(3, "", "medium");

    testing.fireEvent.click(first.remove);
    expectMemory(1, "Mara keeps a spare key.", "medium");
    expectMemory(2, "", "medium");
    expect(dialog.queryByRole("textbox", { name: "Note 3" })).toBeNull();
    expect(dialog.queryByRole("combobox", { name: "Importance of note 3" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Remove note 3" })).toBeNull();
  });
});

/*
 * The same dialog over a real library in a temporary folder, through the main process's real IPC
 * handlers, called the way the preload calls them. While the dialog is open another writer changes
 * `book.json`: another device through a sync folder, or the agent's book tools from the toolkit. The
 * author then saves, and the bytes on disk are read back.
 */
describe("StoryBibleDialog over a book another writer changes", () => {
  // biome-ignore lint/suspicious/noExplicitAny: these checks reshape raw book.json the way another writer would
  type Raw = Record<string, any>;

  const MARA = { id: "char_mara000001", name: "Mara", role: "Keeper", description: "Keeps the light.", motivations: "", notes: "" };
  const JONAH = { id: "char_jonah00001", name: "Jonah", role: "Ferryman", description: "Rows the crossing.", motivations: "", notes: "" };

  async function realStudio() {
    const root = await mkdtemp(join(tmpdir(), "studio-bible-"));
    roots.push(root);
    const library = await Library.open(root);
    const studio = {
      library,
      drafts: new DraftBuffer(),
      current: () => ({ root: library.root, deviceId: library.deviceId, deviceName: library.deviceName }),
      requireLibrary: () => library,
      openLibrary: async () => null
    };
    handlers.clear();
    shown.length = 0;
    registerIpc(
      studio as never,
      () => null,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { get: () => ({}), update: async () => {} } as never,
      {} as never
    );
    const invoke = (channel: string, payload: unknown) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`No handler registered for ${channel}.`);
      return handler({}, payload);
    };
    // The preload's mapping from `window.studio` to channels.
    (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
      books: {
        update: (bookId: string, patch: unknown) => invoke(IPC.books.update, { bookId, patch }),
        edit: (bookId: string, changes: unknown) => invoke(IPC.books.edit, { bookId, changes })
      },
      conflicts: { reveal: (bookId: string, savedAs: string) => invoke(IPC.conflicts.reveal, { bookId, savedAs }) }
    };

    const created = await library.createBook({ title: "The Salt Road", description: "A crossing at low tide.", outline: "Two sisters." });
    await library.updateBook(created.id, {
      characters: [MARA],
      memories: [{ id: "mem_tide0000001", text: "The tide comes in early.", importance: "high", createdAt: NOW, updatedAt: NOW }]
    });
    const path = join(root, "books", created.id, "book.json");
    const { book } = await library.readBook(created.id);
    return { root, library, book, path };
  }

  async function readRaw(path: string): Promise<Raw> {
    return JSON.parse(await readFile(path, "utf8")) as Raw;
  }

  /** Another device writes the file through the sync folder. */
  async function writtenElsewhere(path: string, change: (raw: Raw) => void): Promise<void> {
    const raw = await readRaw(path);
    change(raw);
    raw.updatedAt = "2026-11-04T09:30:00.000Z";
    await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`);
  }

  function typeOutline(from: string, to: string): void {
    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "Structure" }));
    testing.fireEvent.change(testing.within(document.body).getByDisplayValue(from) as HTMLTextAreaElement, {
      target: { value: to }
    });
  }

  test("only a fresh unique local voice is staged, explicitly cleared and cold-reopened through checked Notebook save", async () => {
    const { root, library, book, path } = await realStudio();
    const device = { kind: "device", voiceURI: "fixture:local", localService: true } as const;
    const provider = { kind: "provider", provider: "fixture-provider", model: "fixture-model", voice: "fixture-voice" } as const;
    const metadata = { version: 1, tags: ["Exact Tag"], future: { retained: true } };
    await writtenElsewhere(path, (raw) => {
      raw.characters[0].studioMetadata = metadata;
      raw.characters[0].futureTrait = { retained: true };
      raw.characters.push({ ...JONAH, studioMetadata: { version: 1, voice: provider } });
      raw.characters.push({ ...JONAH, id: "char_future000001", name: "Future", studioMetadata: { version: 9, voice: provider } });
    });
    const { book: opened } = await library.readBook(book.id);
    const original = await readFile(path);
    const local = { ...device, name: "Local fixture", lang: "en-US" };
    const remote = { voiceURI: "fixture:remote", localService: false, name: "Remote fixture", lang: "en-US" };
    let voices = [local, remote];
    const synthesis = new EventTarget();
    const speak = mock(() => {});
    Object.assign(synthesis, { getVoices: () => voices, speak });
    const originalSynthesis = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synthesis });
    try {
      const page = testing.within(document.body);
      const click = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
      const choose = () => page.getByRole("combobox", { name: "Computer voice" }) as HTMLSelectElement;
      const open = (name: string) => { click("People"); click(`Edit character ${name}`); click("Voice"); };
      const saved = renderDialog(opened);
      open("Mara");
      const nav = page.getByRole("button", { name: "Voice" });
      expect(nav.classList.contains("min-h-11")).toBe(true);
      expect(choose().classList.contains("min-h-11")).toBe(true);
      expect(Array.from(choose().options).map((option) => option.value)).toEqual(["", device.voiceURI]);
      const stale = choose();
      // The browser has not emitted voiceschanged yet; the fresh read must still reject ambiguity.
      voices = [local, { ...local, localService: false }, remote];
      testing.fireEvent.change(stale, { target: { value: device.voiceURI } });
      expect(page.getByRole("alert").textContent).toContain("Your draft is unchanged");
      expect(page.queryByRole("button", { name: "Clear voice preference" })).toBeNull();
      expect(await readFile(path)).toEqual(original);
      voices = [local, remote];
      testing.act(() => { synthesis.dispatchEvent(new Event("voiceschanged")); });
      testing.fireEvent.change(choose(), { target: { value: device.voiceURI } });
      expect(page.getByRole("button", { name: "Clear voice preference" })).toBeTruthy();
      click("Cancel profile");
      click("Discard profile changes");
      expect(stale.isConnected).toBe(false);
      click("Edit character Mara");
      click("Voice");
      expect(choose().value).toBe("");
      expect(page.queryByRole("button", { name: "Clear voice preference" })).toBeNull();
      testing.fireEvent.change(choose(), { target: { value: device.voiceURI } });
      click("Done editing");
      click("Edit character Jonah");
      click("Voice");
      expect(page.queryByRole("combobox", { name: "Computer voice" })).toBeNull();
      expect(page.queryByRole("button", { name: "Clear voice preference" })).toBeNull();
      expect(page.getByText("These existing details are read-only here and will be kept unchanged.")).toBeTruthy();
      click("Done editing");
      click("Edit character Future");
      click("Voice");
      expect(page.queryByRole("combobox", { name: "Computer voice" })).toBeNull();
      expect(page.queryByRole("button", { name: "Clear voice preference" })).toBeNull();
      click("Done editing");
      expect(saved.onSaved).not.toHaveBeenCalled();
      expect(await readFile(path)).toEqual(original);
      testing.fireEvent.click(page.getByTestId("save-story-bible"));
      await testing.waitFor(() => expect(saved.onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });
      expect(saved.onClose).toHaveBeenCalledTimes(1);
      testing.cleanup();
      const reopened = (await (await Library.open(root)).readBook(book.id)).book;
      const first = opened.characters[0];
      if (!first || first.id !== MARA.id) throw new Error("Expected the original character in the checked fixture");
      expect(reopened.characters).toEqual([
        { ...first, studioMetadata: { ...metadata, voice: device } },
        ...opened.characters.slice(1)
      ]);
      expect(reopened.outline).toBe(opened.outline);
      expect(reopened.memories).toEqual(opened.memories);
      voices = [remote];
      const clear = renderDialog(reopened);
      open("Mara");
      expect(page.getByText("This saved voice is not uniquely listed as local on this device. It is kept unchanged.")).toBeTruthy();
      expect(choose().disabled).toBe(true);
      click("Clear voice preference");
      click("Done editing");
      expect(clear.onSaved).not.toHaveBeenCalled();
      testing.fireEvent.click(page.getByTestId("save-story-bible"));
      await testing.waitFor(() => expect(clear.onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });
      const final = (await (await Library.open(root)).readBook(book.id)).book;
      expect(final.characters).toEqual(opened.characters);
      expect(final.outline).toBe(opened.outline);
      expect(final.memories).toEqual(opened.memories);
      expect(speak).not.toHaveBeenCalled();
    } finally {
      testing.cleanup();
      if (originalSynthesis) Object.defineProperty(window, "speechSynthesis", originalSynthesis);
      else Reflect.deleteProperty(window, "speechSynthesis");
    }
  });

  test("a missing character voice is never remapped to another device's local voice without an explicit checked choice", async () => {
    const { root, library, book, path } = await realStudio();
    const originalVoice = { kind: "device", voiceURI: "fixture:device-a", localService: true } as const;
    const replacementVoice = { kind: "device", voiceURI: "fixture:device-b", localService: true } as const;
    const metadata = { version: 1, tags: ["Exact Tag"], future: { retained: true }, voice: originalVoice };
    await writtenElsewhere(path, (raw) => {
      raw.characters[0].studioMetadata = metadata;
      raw.characters[0].futureTrait = { retained: true };
      raw.characters.push({ ...JONAH, studioMetadata: { version: 1, voice: originalVoice } });
    });
    const opened = (await library.readBook(book.id)).book;
    const original = await readFile(path);
    const localA = { ...originalVoice, name: "Device A fixture", lang: "en-US" };
    const localB = { ...replacementVoice, name: "Device B fixture", lang: "en-US" };
    let voices: Array<{ voiceURI: string; localService: boolean; name: string; lang: string }> = [localA];
    const synthesis = new EventTarget();
    const speak = mock(() => {});
    Object.assign(synthesis, { getVoices: () => voices, speak });
    const originalSynthesis = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synthesis });
    try {
      const page = testing.within(document.body);
      const click = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
      const choose = () => page.getByRole("combobox", { name: "Computer voice" }) as HTMLSelectElement;
      const saved = renderDialog(opened);
      click("People"); click("Edit character Mara"); click("Voice");
      expect(choose().value).toBe(originalVoice.voiceURI);
      voices = [localB];
      testing.act(() => { synthesis.dispatchEvent(new Event("voiceschanged")); });
      expect(choose().value).toBe("");
      expect(choose().disabled).toBe(false);
      expect(Array.from(choose().options).map((option) => option.value)).toEqual(["", replacementVoice.voiceURI]);
      expect(page.getByText("This saved voice is not uniquely listed as local on this device. It is kept unchanged.")).toBeTruthy();
      expect(saved.onSaved).not.toHaveBeenCalled();
      expect(await readFile(path)).toEqual(original);

      // A separate profile also keeps the same unavailable portable reference.
      click("Done editing"); click("Edit character Jonah"); click("Voice");
      expect(choose().value).toBe("");
      expect(page.getByText("This saved voice is not uniquely listed as local on this device. It is kept unchanged.")).toBeTruthy();
      click("Done editing"); click("Edit character Mara"); click("Voice");
      expect(choose().value).toBe("");
      testing.fireEvent.change(choose(), { target: { value: replacementVoice.voiceURI } });
      expect(choose().value).toBe(replacementVoice.voiceURI);
      expect(page.getByText("This exact voice is listed as local on this device. Playback is not verified.")).toBeTruthy();
      click("Done editing");
      expect(saved.onSaved).not.toHaveBeenCalled();
      expect(await readFile(path)).toEqual(original);
      testing.fireEvent.click(page.getByTestId("save-story-bible"));
      await testing.waitFor(() => expect(saved.onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });
      expect(saved.onClose).toHaveBeenCalledTimes(1);
      expect(saved.onNotice).not.toHaveBeenCalled();
      testing.cleanup();
      const reopened = (await (await Library.open(root)).readBook(book.id)).book;
      const first = opened.characters[0];
      if (!first || first.id !== MARA.id) throw new Error("Expected exact original character");
      expect(reopened.characters).toEqual([
        { ...first, studioMetadata: { ...metadata, voice: replacementVoice } },
        ...opened.characters.slice(1)
      ]);
      expect(reopened.outline).toBe(opened.outline);
      expect(reopened.memories).toEqual(opened.memories);
      expect(speak).not.toHaveBeenCalled();
    } finally {
      testing.cleanup();
      if (originalSynthesis) Object.defineProperty(window, "speechSynthesis", originalSynthesis);
      else Reflect.deleteProperty(window, "speechSynthesis");
    }
  });

  test("refused cast save leaves exact disk bytes, then corrected names reopen with stable IDs and unknown fields", async () => {
    const { root, library, book, path } = await realStudio();
    await writtenElsewhere(path, (raw) => {
      raw.characters[0].futureTrait = { retained: true };
    });
    const { book: opened } = await library.readBook(book.id);
    const original = await readFile(path);
    const { onSaved, onClose } = renderDialog(opened);
    const page = testing.within(document.body);
    const click = (name: string) => testing.fireEvent.click(page.getByRole("button", { name }));
    click("People");
    click("Edit character Mara");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Name of character 1" }), { target: { value: " " } });
    click("Done editing");
    typeOutline("Two sisters.", "Two sisters and a letter.");
    click("People");
    click("Add character");
    testing.fireEvent.change(page.getByRole("textbox", { name: "Description of character 2" }), { target: { value: "Keeps a lost letter." } });
    click("Done editing");
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    const first = page.getByRole("textbox", { name: "Name of character 1" });
    expect(document.activeElement === first).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await readFile(path)).toEqual(original);
    testing.fireEvent.change(first, { target: { value: "Mara Voss" } });
    click("Done editing");
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    const second = page.getByRole("textbox", { name: "Name of character 2" });
    expect(document.activeElement === second).toBe(true);
    expect((page.getByRole("textbox", { name: "Description of character 2" }) as HTMLTextAreaElement).value).toBe("Keeps a lost letter.");
    expect(await readFile(path)).toEqual(original);
    testing.fireEvent.change(second, { target: { value: "Ada" } });
    click("Done editing");
    click("Add character");
    click("Done editing");
    // The third truly empty new placeholder may be omitted.
    testing.fireEvent.click(page.getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(onClose).toHaveBeenCalledTimes(1);
    const disk = await readRaw(path);
    expect(disk.characters).toHaveLength(2);
    expect(disk.characters[0]).toEqual({ ...MARA, name: "Mara Voss", futureTrait: { retained: true } });
    expect(disk.characters[1]).toMatchObject({ name: "Ada", description: "Keeps a lost letter." });
    expect(disk.characters[1].id).toMatch(/^char_[a-f0-9]{12}$/);
    expect(disk.characters[1].id).not.toBe(MARA.id);
    const fresh = await Library.open(root);
    const reopened = (await fresh.readBook(book.id)).book;
    expect(reopened.characters).toEqual(disk.characters);
    expect(reopened.outline).toBe("Two sisters and a letter.");
  });

  test("clearing a saved note refuses without writing; corrected notes reopen with original IDs and unknown fields", async () => {
    const { root, library, book, path } = await realStudio();
    await writtenElsewhere(path, (raw) => {
      raw.memories[0].futureReference = { category: "Research", source: "Synthetic reference" };
      raw.memories.push({ id: "mem_legacy000001", text: " ", importance: "low", createdAt: NOW, updatedAt: NOW, futureReference: { retained: true } });
      raw.memories.push({ id: "mem_legacy000002", text: "Long retained reference ".repeat(12), importance: "medium", createdAt: NOW, updatedAt: NOW, futureReference: { retained: true } });
    });
    const { book: opened } = await library.readBook(book.id);
    const original = await readFile(path);
    const { onSaved, onClose } = renderDialog(opened);
    const page = testing.within(document.body);
    testing.fireEvent.click(page.getByRole("button", { name: "Notes" }));
    const first = page.getByRole("textbox", { name: "Note 1" }) as HTMLTextAreaElement;
    expect(first.getAttribute("maxlength")).toBe("180");
    testing.fireEvent.change(first, { target: { value: "" } });
    typeOutline("Two sisters.", "A reference index.");
    const save = page.getByTestId("save-story-bible");
    testing.fireEvent.click(save);
    const focusedNote = page.getByRole("textbox", { name: "Note 1" });
    expect(document.activeElement === focusedNote).toBe(true);
    expect(focusedNote.getAttribute("aria-invalid")).toBe("true");
    expect(focusedNote.getAttribute("aria-describedby")).toBe(page.getByRole("alert").id);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await readFile(path)).toEqual(original);

    testing.fireEvent.change(focusedNote, { target: { value: "  Research source: archive 7.\nFollow up.  " } });
    testing.fireEvent.change(page.getByRole("combobox", { name: "Importance of note 2" }), { target: { value: "medium" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Add note" }));
    const fourth = page.getByRole("textbox", { name: "Note 4" }) as HTMLTextAreaElement;
    testing.fireEvent.change(page.getByRole("combobox", { name: "Importance of note 4" }), { target: { value: "high" } });
    testing.fireEvent.click(save);
    expect(document.activeElement === fourth).toBe(true);
    expect(fourth.getAttribute("aria-invalid")).toBe("true");
    expect(await readFile(path)).toEqual(original);
    testing.fireEvent.change(fourth, { target: { value: "Reference citation" } });
    testing.fireEvent.click(page.getByRole("button", { name: "Add note" }));
    // A truly empty new default placeholder has no authored data.
    testing.fireEvent.click(save);
    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(onClose).toHaveBeenCalledTimes(1);
    const disk = await readRaw(path);
    expect(disk.memories).toHaveLength(4);
    expect(disk.memories[0]).toMatchObject({ id: opened.memories[0]?.id, text: "  Research source: archive 7.\nFollow up.  ", importance: "high", futureReference: { category: "Research", source: "Synthetic reference" } });
    expect(disk.memories[1]).toMatchObject({ ...opened.memories[1], importance: "medium", updatedAt: expect.any(String) });
    expect(disk.memories[2]).toEqual(opened.memories[2]);
    expect(disk.memories[3]).toMatchObject({ text: "Reference citation", importance: "high" });
    expect(disk.memories[3].id).toMatch(/^mem_[a-f0-9]{12}$/);
    expect(disk.characters).toEqual(opened.characters);
    const fresh = await Library.open(root);
    const reopened = (await fresh.readBook(book.id)).book;
    expect(reopened.memories).toEqual(disk.memories);
    expect(reopened.outline).toBe("A reference index.");
  });

  test("a character another device added while the dialog was open survives the author's outline edit", async () => {
    const { book, path } = await realStudio();
    const { onSaved, onConflictCopy } = renderDialog(book);

    await writtenElsewhere(path, (raw) => {
      raw.characters.push(JONAH);
      raw.characters[0].futureTrait = { addedBy: "a newer build" };
    });
    typeOutline("Two sisters.", "Two sisters and a letter.");
    testing.fireEvent.click(testing.within(document.body).getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });

    const disk = await readRaw(path);
    expect(disk.outline).toBe("Two sisters and a letter.");
    expect(disk.characters.map((character: Raw) => character.name)).toEqual(["Mara", "Jonah"]);
    expect(disk.characters[0].futureTrait).toEqual({ addedBy: "a newer build" });
    // Nothing overlapped, so no copy was kept and the workspace has nothing to list again.
    expect(onConflictCopy).not.toHaveBeenCalled();
  });

  test("a memory the toolkit's add_memory saved while the dialog was open survives the author's save", async () => {
    const { library, book, path } = await realStudio();
    const { onSaved } = renderDialog(book);

    const tools = createChapterTools(library, book.id);
    const added = (await (tools.add_memory as unknown as { execute: (input: unknown, options: unknown) => Promise<{ ok: boolean }> }).execute(
      { text: "The lamp was lit at dusk.", importance: "high" },
      { toolCallId: "toolkit-call", messages: [] }
    )) as { ok: boolean };
    expect(added.ok).toBe(true);
    typeOutline("Two sisters.", "Two sisters and a letter.");
    testing.fireEvent.click(testing.within(document.body).getByTestId("save-story-bible"));
    await testing.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1), { timeout: 4000 });

    const disk = await readRaw(path);
    expect(disk.outline).toBe("Two sisters and a letter.");
    expect(disk.memories.map((memory: Raw) => memory.text)).toEqual(["The tide comes in early.", "The lamp was lit at dusk."]);
  });

  test("when both sides change the outline, the other value stays, the author's goes to a conflict copy, and the dialog says so", async () => {
    const { root, library, book, path } = await realStudio();
    const { onClose, onNotice, onConflictCopy } = renderDialog(book);

    await writtenElsewhere(path, (raw) => {
      raw.outline = "Three sisters.";
    });
    typeOutline("Two sisters.", "Two sisters and a letter.");
    testing.fireEvent.click(testing.within(document.body).getByRole("button", { name: "Overview" }));
    testing.fireEvent.change(testing.within(document.body).getByDisplayValue("A crossing at low tide.") as HTMLTextAreaElement, {
      target: { value: "A crossing at high tide." }
    });
    testing.fireEvent.click(testing.within(document.body).getByTestId("save-story-bible"));

    const note = await testing.waitFor(() => testing.within(document.body).getByTestId("story-bible-conflict"), { timeout: 4000 });
    expect(note.textContent).toContain("The outline changed on disk while you were editing");
    expect(note.textContent).toContain("kept as a separate copy");
    expect(onClose).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
    // The workspace lists the book's conflict copies again, so its banner offers the copy too.
    expect(onConflictCopy).toHaveBeenCalledTimes(1);

    const disk = await readRaw(path);
    expect(disk.outline).toBe("Three sisters.");
    // The part only the author changed is not an overlap, so it lands.
    expect(disk.description).toBe("A crossing at high tide.");

    const copies = await readdir(join(root, "books", book.id, "conflicts"));
    expect(copies).toHaveLength(1);
    const name = copies[0] ?? "";
    expect(name).toMatch(/^book\.conflict-external-edit\.device_[a-f0-9]+\..+\.json$/);
    const copy = await readRaw(join(root, "books", book.id, "conflicts", name));
    expect(copy.outline).toBe("Two sisters and a letter.");
    expect(copy.description).toBe("A crossing at high tide.");
    expect(copy.id).toBe(book.id);

    // The copy is listed with the book's other conflict copies.
    const listed = await library.listConflicts(book.id);
    expect(listed.map((entry) => entry.savedAs)).toContain(`books/${book.id}/conflicts/${name}`);

    testing.fireEvent.click(testing.within(note).getByText("Show the copy"));
    await testing.waitFor(() => expect(shown).toHaveLength(1), { timeout: 2000 });
    expect(shown[0]).toBe(join(root, "books", book.id, "conflicts", name));
  });
});
