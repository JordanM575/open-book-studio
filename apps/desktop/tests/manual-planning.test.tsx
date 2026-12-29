/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlanningApi, planningHandler, planningValue } from "@ai-book-studio/core/library/planning-api";
import type { PlanningSaveRequest } from "@ai-book-studio/core/planning/service";
import type { Planning } from "@ai-book-studio/core/planning/schema";
import type { SidecarRead, SidecarSave } from "@ai-book-studio/core/planning/checked-sidecar";
import { PlanningNavigation } from "../../../packages/app/src/components/planning/navigation";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let PlanningPanel!: typeof import("../../../packages/app/src/components/planning/PlanningPanel").PlanningPanel;
let ManualPlanningDialog!: typeof import("../../../packages/app/src/components/planning/ManualPlanningDialog").ManualPlanningDialog;
let Library!: typeof import("../src/main/library/store").Library;
const roots: string[] = [];
beforeAll(async () => {
  testing = await mountDom();
  ({ PlanningPanel } = await import("../../../packages/app/src/components/planning/PlanningPanel"));
  ({ ManualPlanningDialog } = await import("../../../packages/app/src/components/planning/ManualPlanningDialog"));
  ({ Library } = await import("../src/main/library/store"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);
afterAll(async () => { await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))); });
function page() { return testing.within(document.body); }
function click(name: string) { testing.fireEvent.click(page().getByRole("button", { name })); }
function input(name: string) { return page().getByRole("textbox", { name }) as HTMLInputElement; }
function change(name: string, value: string) { testing.fireEvent.change(input(name), { target: { value } }); }
async function ready() { await page().findByText(/Ready · changes save/); }
async function saved() { await page().findByText("Saved."); }
async function open(name: string) { testing.fireEvent.click(await page().findByRole("button", { name })); await ready(); }
function required<T>(value: T | null | undefined): T { if (value == null) throw new Error("Missing synthetic fixture value"); return value; }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
async function setup({ openPlanning = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "w08-v19-manual-")); roots.push(root);
  const library = await Library.open(root);
  const book = await library.createBook({ title: "Synthetic manual coast" });
  await library.updateBook(book.id, { outline: "Existing literal outline" });
  const chapter = await library.createChapter(book.id, { title: "Synthetic chapter", content: "Retained chapter text." });
  const api = createPlanningApi(planningHandler(() => library));
  const navigation = new PlanningNavigation();
  const mounted = testing.render(<PlanningPanel bookId={book.id} bookTitle={book.title} api={api} navigation={navigation}
    sourceGeneration="synthetic:1" manuscriptState="clean" />);
  if (openPlanning) {
    click("Story planning");
    await page().findByRole("button", { name: "New timeline event" });
  }
  return { root, library, book, chapter, api, navigation, mounted };
}

describe("mounted manual planning through real filesystem Library and handler", () => {
  test("Plan milestones follow a confirmed goal choice without changing chapter bytes or cluttering the editor dialog", async () => {
    const f = await setup({ openPlanning: false });
    const chapterFile = join(f.root, "books", f.book.id, "chapters", f.chapter.path);
    const chapterBefore = await readFile(chapterFile);
    await page().findByText(/Saved: 3 words · no saved goal/);
    expect(page().queryByTestId("saved-goal-milestone")).toBeNull();
    await open("Set saved-word goal");
    change("Total saved-word target", "70000");
    click("Save changes");
    await saved();
    const dialog = page().getByRole("dialog", { name: "Saved-word goal" });
    expect(testing.within(dialog).queryByTestId("saved-goal-milestone")).toBeNull();
    click("Close editor");
    await page().findByText("Next milestone: 17,500 saved words · 17,497 to go");
    expect(await readFile(chapterFile)).toEqual(chapterBefore);
    await open("Set saved-word goal");
    click("Clear goal");
    click("Save changes");
    await saved();
    click("Close editor");
    await page().findByText(/Saved: 3 words · no saved goal/);
    expect(page().queryByTestId("saved-goal-milestone")).toBeNull();
    expect(await readFile(chapterFile)).toEqual(chapterBefore);
  });

  test("World details and Story planning expose the same disclosure state", async () => {
    await setup({ openPlanning: false });

    function expectDisclosure(expanded: boolean) {
      expect(page().getByRole("button", { name: "World details", expanded })).toBeTruthy();
      expect(page().getByRole("button", { name: "Story planning", expanded })).toBeTruthy();
      expect(Boolean(page().queryByRole("heading", { name: "World details" }))).toBe(expanded);
      expect(Boolean(page().queryByRole("button", { name: "New world detail" }))).toBe(expanded);
    }

    expectDisclosure(false);
    click("World details");
    await page().findByRole("button", { name: "New world detail" });
    expectDisclosure(true);
    click("Story planning");
    expectDisclosure(false);
    click("Story planning");
    expectDisclosure(true);
    click("World details");
    expectDisclosure(false);
  });

  const recoveryKinds = [
    { kind: "timeline", editor: "New timeline event", group: "Timeline event 1 · read-only", fields: [["Title", "title"], ["When · literal label", "when"], ["Description", "description"], ["Notes", "notes"]] },
    { kind: "beat", editor: "New outline beat", group: "Outline beat 1 · read-only", fields: [["Title", "title"], ["Summary", "summary"], ["Notes", "notes"]] },
    { kind: "notes", editor: "Edit story notes", group: "Story notes · read-only", fields: [["Working notes", "workingNotes"], ["Style notes", "styleNotes"], ["Synopsis", "synopsis"]] },
    { kind: "world", editor: "New world detail", group: "World detail 1 · read-only", fields: [["Name", "name"], ["Category", "category"], ["Description", "description"], ["Notes", "notes"]] }
  ] as const;
  test.each(recoveryKinds)("$kind stale recovery re-enters decoded inspected fields through the correct fresh editor", async ({ kind, editor, group, fields }) => {
    const f = await setup();
    await open(editor);
    for (const [label] of fields) change(label, label === "Title" || label === "Name" ? "Recovered record"
      : `  ${label}: "literal" \\ path\nSecond line · e\u0301 界 😀  `);
    const before = await planningValue(f.api.read(f.book.id));
    await planningValue(f.api.save({ bookId: before.bookId, source: before.source, baselineJson: before.baselineJson,
      draft: { kind: "create-beat", fields: { title: "Competing saved beat", summary: "Retain winner", notes: "" } } }));
    const winner = required((await planningValue(f.api.read(f.book.id))).data?.beats[0]);
    click("Save changes"); await page().findByText(/Your submitted draft was kept in conflict copy/);
    click("Close editor"); click("Discard draft and close");
    const list = await planningValue(f.api.listCopies(f.book.id, 0));
    const name = required(list.names[0]);
    const copy = await planningValue(f.api.readCopy(f.book.id, name));
    testing.fireEvent.click(page().getByText("Planning recovery copies"));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect ${name}` }));
    const inspected = await page().findByRole("group", { name: group });
    const raw = input("Complete read-only copy");
    expect(raw.readOnly).toBe(true);
    expect(raw.value).toBe(copy.rawJson);
    expect(page().getByText(new RegExp(`reopen.*${editor}`, "i"))).toBeTruthy();
    const data = JSON.parse(copy.rawJson) as Planning;
    const intended = required(kind === "timeline" ? data.timeline[0] : kind === "beat" ? data.beats[0]
      : kind === "world" ? data.worldbuilding[0] : data.storyNotes);
    // Recovery values come from the decoded inspection, not from the known fixture or JSON text.
    const decoded = Object.fromEntries(fields.map(([label, key]) => {
      const term = testing.within(inspected).getByText(label, { exact: true });
      const value = required(term.nextElementSibling).textContent ?? "";
      expect(intended[key]).toBe(value);
      return [label, value];
    }));
    await open(editor);
    for (const [label] of fields) change(label, required(decoded[label]));
    click("Save changes"); await saved(); click("Close editor");
    const current = required((await planningValue(f.api.read(f.book.id))).data);
    expect(current.beats.find((record) => record.id === winner.id)).toEqual(winner);
    const recovered = required(kind === "timeline" ? current.timeline[0] : kind === "beat" ? current.beats[1]
      : kind === "world" ? current.worldbuilding[0] : current.storyNotes);
    for (const [label, key] of fields) expect(recovered[key]).toBe(decoded[label]);
    expect((await planningValue(f.api.readCopy(f.book.id, name))).rawJson).toBe(copy.rawJson);
  });

  test.each(recoveryKinds)("$kind exact-string recovery preserves mixed line endings, control characters and literal escapes", async ({ kind, editor, group, fields }) => {
    const f = await setup();
    await open(editor);
    const values = Object.fromEntries(fields.map(([label, key]) => [key, `${label}\r\nCR\rLF\n\t\0\\r "quoted" · e\u0301 界 😀 \ud800`]));
    for (const [label, key] of fields) {
      testing.fireEvent.click(page().getByRole("checkbox", { name: `Use exact JSON string · ${label}` }));
      change(label, JSON.stringify(values[key]));
    }
    const before = await planningValue(f.api.read(f.book.id));
    await planningValue(f.api.save({ bookId: before.bookId, source: before.source, baselineJson: before.baselineJson,
      draft: { kind: "create-beat", fields: { title: "Competing winner", summary: "Retain exact winner", notes: "" } } }));
    const winner = required((await planningValue(f.api.read(f.book.id))).data?.beats[0]);
    click("Save changes"); await page().findByText(/Your submitted draft was kept in conflict copy/);
    click("Close editor"); click("Discard draft and close");
    const name = required((await planningValue(f.api.listCopies(f.book.id, 0))).names[0]);
    const copy = await planningValue(f.api.readCopy(f.book.id, name));
    testing.fireEvent.click(page().getByText("Planning recovery copies"));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect ${name}` }));
    const inspected = await page().findByRole("group", { name: group });
    const encoded = Object.fromEntries(fields.map(([label, key]) => {
      const control = testing.within(inspected).getByRole("textbox", { name: `${label} · exact JSON string` }) as HTMLTextAreaElement;
      expect(control.readOnly).toBe(true);
      expect(JSON.parse(control.value)).toBe(values[key]);
      return [label, control.value];
    }));
    expect(JSON.parse(input("Complete exact copy · JSON string").value)).toBe(copy.rawJson);
    await open(editor);
    for (const [label] of fields) {
      testing.fireEvent.click(page().getByRole("checkbox", { name: `Use exact JSON string · ${label}` }));
      change(label, required(encoded[label]));
    }
    click("Save changes"); await saved();
    // Checked readback starts CR/null-containing values in exact mode, including after a save.
    for (const [label, key] of fields) {
      expect(JSON.parse(input(label).value)).toBe(values[key]);
      expect((page().getByRole("checkbox", { name: `Use exact JSON string · ${label}` }) as HTMLInputElement).disabled).toBe(true);
    }
    click("Save changes"); await page().findByText("Already current · no file was written."); click("Close editor");
    const current = required((await planningValue(f.api.read(f.book.id))).data);
    const recovered = required(kind === "timeline" ? current.timeline[0] : kind === "beat" ? current.beats[1]
      : kind === "world" ? current.worldbuilding[0] : current.storyNotes);
    for (const [, key] of fields) expect(recovered[key]).toBe(values[key]);
    expect(current.beats.find((record) => record.id === winner.id)).toEqual(winner);
    expect((await planningValue(f.api.readCopy(f.book.id, name))).rawJson).toBe(copy.rawJson);
  });

  test.each(recoveryKinds)("$kind incomplete/non-string exact input is guarded and never submits an older decoded value", async ({ editor, fields }) => {
    const f = await setup();
    const save = f.api.save;
    let calls = 0;
    f.api.save = (request) => { calls++; return save(request); };
    await open(editor);
    for (const [label] of fields) change(label, "Valid draft");
    const label = fields[0][0];
    testing.fireEvent.click(page().getByRole("checkbox", { name: `Use exact JSON string · ${label}` }));
    for (const invalid of ['"unfinished', '"bad\\q"', "{}", "42", "null"]) {
      change(label, invalid); click("Save changes");
      await page().findByText(/Check the exact JSON string fields/);
      expect(calls).toBe(0); expect(input(label).value).toBe(invalid);
      expect(input(label).getAttribute("aria-invalid")).toBe("true");
    }
    testing.act(() => expect(f.navigation.allow()).toBe(false)); click("Keep editing");
    expect(input(label).value).toBe("null");
    change(label, '"Repaired\\r\\nvalue"'); click("Save changes"); await saved();
    expect(calls).toBe(1);
  });

  test("exact input limits apply to decoded UTF-16 units and formatting never changes the publication", async () => {
    const f = await setup();
    const save = f.api.save;
    let calls = 0;
    f.api.save = (request) => { calls++; return save(request); };
    await open("New timeline event");
    testing.fireEvent.click(page().getByRole("checkbox", { name: "Use exact JSON string · Title" }));
    const tooLong = `"${"\\u0058".repeat(201)}"`;
    change("Title", tooLong); click("Save changes"); await page().findByText(/Check required titles and field limits/);
    expect(input("Title").value).toBe(tooLong); expect(calls).toBe(0);
    change("Title", `"${"\\u0058".repeat(200)}"`); click("Save changes"); await saved();
    expect(calls).toBe(1);
    expect((await planningValue(f.api.read(f.book.id))).data?.timeline[0]?.title).toBe("X".repeat(200));
  });

  test.each(["current", "legacy"])("%s full-copy representation decodes exact CR/CRLF/LF formatting without changing storage", async (format) => {
    const f = await setup();
    const before = await planningValue(f.api.read(f.book.id));
    const envelope = { bookId: before.bookId, source: before.source, baselineJson: before.baselineJson };
    await planningValue(f.api.save({ ...envelope, draft: { kind: "create-beat", fields: { title: "Winner", summary: "", notes: "" } } }));
    const conflict = await planningValue(f.api.save({ ...envelope, draft: { kind: "create-timeline", fields: { title: "Draft", when: "", description: "\r\n\r\n", notes: "" } } }));
    if (conflict.status !== "conflict") throw new Error("Expected synthetic conflict");
    const document = JSON.parse(conflict.preserved.rawJson);
    if (format === "legacy") { Reflect.deleteProperty(document.conflictMetadata, "requestHash"); Reflect.deleteProperty(document.conflictMetadata, "attempt"); }
    const raw = JSON.stringify(document, null, 2).split("\n").map((line, index) => line + ["\r\n", "\r", "\n"][index % 3]).join("");
    await writeFile(join(f.root, conflict.savedAs), raw);
    const name = required(conflict.savedAs.split("/").at(-1));
    click("Refresh planning"); testing.fireEvent.click(page().getByText("Planning recovery copies"));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect ${name}` }));
    await page().findByRole("textbox", { name: "Complete exact copy · JSON string" });
    const control = input("Complete exact copy · JSON string");
    expect(control.readOnly).toBe(true);
    expect(JSON.parse(control.value)).toBe(raw);
    expect(Buffer.from(JSON.parse(control.value))).toEqual(await readFile(join(f.root, conflict.savedAs)));
    expect((await planningValue(f.api.readCopy(f.book.id, name))).rawJson).toBe(raw);
    expect((await planningValue(f.api.read(f.book.id))).data?.beats[0]?.title).toBe("Winner");
  });

  test("duplicate-label order recovery maps displayed identities in both editors, including archived rows", async () => {
    const f = await setup();
    const save = async (draft: PlanningSaveRequest["draft"]) => {
      const read = await planningValue(f.api.read(f.book.id));
      return planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson, draft }));
    };
    for (let index = 0; index < 3; index++) {
      await save({ kind: "create-timeline", fields: { title: "Echo", when: "Dawn", description: "Same", notes: "Same" } });
      await save({ kind: "create-beat", fields: { title: "Echo", summary: "Same", notes: "Same" } });
    }
    const first = required((await planningValue(f.api.read(f.book.id))).data);
    await save({ kind: "archive-timeline", id: required(first.timeline[1]).id, archived: true });
    await save({ kind: "archive-beat", id: required(first.beats[1]).id, archived: true });
    const base = await planningValue(f.api.read(f.book.id));
    await save({ kind: "order-timeline", ids: [...first.timelineOrder].reverse() });
    await save({ kind: "order-beats", ids: [...first.beatOrder].reverse() });
    const winner = required((await planningValue(f.api.read(f.book.id))).data);
    const conflict = await planningValue(f.api.save({ bookId: base.bookId, source: base.source, baselineJson: base.baselineJson,
      draft: { kind: "order-timeline", ids: first.timelineOrder } }));
    if (conflict.status !== "conflict") throw new Error("Expected synthetic conflict");
    const name = required(conflict.savedAs.split("/").at(-1));
    click("Refresh planning"); testing.fireEvent.click(page().getByText("Planning recovery copies"));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect ${name}` }));
    await page().findByRole("group", { name: "Timeline order · read-only" });
    const desired = ["Timeline order", "Beat order"].map((label) => testing.within(page().getByRole("group", { name: `${label} · read-only` }))
      .getAllByRole("listitem").map((item) => required(item.querySelectorAll("span")[1]?.textContent)));
    for (const [index, editor] of ["Order timeline", "Order beats"].entries()) {
      await open(editor);
      const list = page().getByRole("list", { name: "Draft planning order" });
      for (const [position, id] of required(desired[index]).entries()) {
        const row = required([...list.children].find((item) => item.querySelector("code")?.textContent === id)) as HTMLElement;
        for (const button of testing.within(row).getAllByRole("button")) {
          expect(required(document.getElementById(required(button.getAttribute("aria-describedby")))).textContent).toBe(`Identity: ${id}`);
        }
        for (let move = 0; list.children[position] !== row && move < list.children.length; move++) {
          testing.fireEvent.click(testing.within(row).getByRole("button", { name: /^Move up/ }));
        }
        expect(list.children[position]).toBe(row);
      }
      expect(list.textContent).toContain("archived");
      click("Save changes"); await saved(); click("Close editor");
    }
    const recovered = required((await planningValue(f.api.read(f.book.id))).data);
    expect(recovered.timelineOrder).toEqual(required(desired[0])); expect(recovered.beatOrder).toEqual(required(desired[1]));
    expect(recovered.timeline).toEqual(winner.timeline); expect(recovered.beats).toEqual(winner.beats);
    expect((await planningValue(f.api.readCopy(f.book.id, name))).rawJson).toBe(conflict.preserved.rawJson);
  });

  test.each(["active", "archived"] as const)("%s identical world details recover by displayed identity through a fresh checked edit", async (state) => {
    const f = await setup();
    const save = async (draft: PlanningSaveRequest["draft"]) => {
      const read = await planningValue(f.api.read(f.book.id));
      return planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson, draft }));
    };
    for (let index = 0; index < 4; index++) await save({ kind: "create-worldbuilding",
      fields: { name: "Twin", category: "Same", description: "Same", notes: `Copied ${index}\r\n"literal" \\ path\rnotes` } });
    await save({ kind: "create-beat", fields: { title: "Unrelated witness", summary: "Keep", notes: "Keep" } });
    const base = await planningValue(f.api.read(f.book.id));
    const original = required(base.data);
    for (const [index, record] of original.worldbuilding.entries()) {
      await save({ kind: "edit-worldbuilding", id: record.id, fields: { name: "Twin", category: "Same", description: "Same", notes: "Current winner" } });
      if (index >= 2) await save({ kind: "archive-worldbuilding", id: record.id, archived: true });
    }
    const winner = required((await planningValue(f.api.read(f.book.id))).data);
    const conflict = await planningValue(f.api.save({ bookId: base.bookId, source: base.source, baselineJson: base.baselineJson,
      draft: { kind: "set-story-notes", fields: { workingNotes: "Stale request", styleNotes: "", synopsis: "" } } }));
    if (conflict.status !== "conflict") throw new Error("Expected synthetic stale copy");
    const name = required(conflict.savedAs.split("/").at(-1));
    click("Refresh planning"); testing.fireEvent.click(page().getByText("Planning recovery copies"));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect ${name}` }));
    const copied = await page().findByRole("group", { name: `World detail ${state === "active" ? 2 : 4} · read-only` });
    const fieldNames = ["Name", "Category", "Description", "Notes"] as const;
    const copiedId = JSON.parse((testing.within(copied).getByRole("textbox", { name: "Identity · exact JSON string" }) as HTMLTextAreaElement).value) as string;
    const encoded = fieldNames.map((label) => (testing.within(copied).getByRole("textbox", { name: `${label} · exact JSON string` }) as HTMLTextAreaElement).value);
    const currentControl = async (action: "Edit" | "Archive" | "Restore") => {
      const buttons = await page().findAllByRole("button", { name: new RegExp(`^World detail \\d+ · ${action} Twin$`) });
      for (const button of buttons) expect(button.getAttribute("aria-describedby")).toBeTruthy();
      return required(buttons.find((button) => document.getElementById(required(button.getAttribute("aria-describedby")))?.querySelector("code")?.textContent === copiedId));
    };
    if (state === "archived") {
      testing.fireEvent.click(await currentControl("Restore")); await ready();
      expect(page().getByRole("dialog").querySelector("code")?.textContent).toBe(copiedId);
      click("Save changes"); await saved(); click("Close editor");
    }
    expect(await currentControl("Archive")).toBeTruthy();
    testing.fireEvent.click(await currentControl("Edit")); await ready();
    expect(page().getByRole("dialog").querySelector("code")?.textContent).toBe(copiedId);
    expect(input("Notes").value).toBe("Current winner");
    for (const [index, label] of fieldNames.entries()) {
      testing.fireEvent.click(page().getByRole("checkbox", { name: `Use exact JSON string · ${label}` }));
      change(label, required(encoded[index]));
    }
    click("Save changes"); await saved(); click("Close editor");
    const current = required((await planningValue(f.api.read(f.book.id))).data);
    const recovered = required(current.worldbuilding.find((record) => record.id === copiedId));
    expect(recovered.archived).toBe(false);
    for (const [index, key] of ["name", "category", "description", "notes"].entries()) expect(recovered[key]).toBe(JSON.parse(required(encoded[index])));
    expect(recovered.revision).toBe(required(winner.worldbuilding.find((record) => record.id === copiedId)).revision + (state === "archived" ? 2 : 1));
    expect(current.worldbuilding.filter((record) => record.id !== copiedId)).toEqual(winner.worldbuilding.filter((record) => record.id !== copiedId));
    expect(current.beats).toEqual(winner.beats); expect(current.beatOrder).toEqual(winner.beatOrder);
    expect(current.storyNotes).toBeUndefined();
    expect((await planningValue(f.api.readCopy(f.book.id, name))).rawJson).toBe(conflict.preserved.rawJson);
  });

  test("legacy decoded copies retain archived records, explicit order and empty story-note fields", async () => {
    const f = await setup();
    const save = async (draft: PlanningSaveRequest["draft"]) => {
      const read = await planningValue(f.api.read(f.book.id));
      return planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson, draft }));
    };
    for (const title of ["First", "Second"]) {
      await save({ kind: "create-timeline", fields: { title, when: "Literal\\time", description: "Line one\r\nLine two", notes: "" } });
      await save({ kind: "create-beat", fields: { title, summary: "Summary\n\"quoted\"", notes: "" } });
    }
    await save({ kind: "set-story-notes", fields: { workingNotes: "Before clear", styleNotes: "", synopsis: "" } });
    await save({ kind: "clear-story-notes" });
    const base = await planningValue(f.api.read(f.book.id));
    const data = required(base.data);
    await save({ kind: "archive-timeline", id: required(data.timeline[0]).id, archived: true });
    await save({ kind: "archive-beat", id: required(data.beats[0]).id, archived: true });
    const latest = await planningValue(f.api.read(f.book.id));
    await save({ kind: "order-timeline", ids: [...data.timelineOrder].reverse() });
    const conflict = await planningValue(f.api.save({ bookId: latest.bookId, source: latest.source, baselineJson: latest.baselineJson,
      draft: { kind: "order-beats", ids: [...data.beatOrder].reverse() } }));
    if (conflict.status !== "conflict") throw new Error("Expected synthetic conflict");
    const legacy = JSON.parse(conflict.preserved.rawJson);
    Reflect.deleteProperty(legacy.conflictMetadata, "requestHash");
    Reflect.deleteProperty(legacy.conflictMetadata, "attempt");
    const legacyRaw = JSON.stringify(legacy);
    await writeFile(join(f.root, conflict.savedAs), legacyRaw);
    click("Refresh planning");
    testing.fireEvent.click(page().getByText("Planning recovery copies"));
    const name = required(conflict.savedAs.split("/").at(-1));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect ${name}` }));
    await page().findByRole("group", { name: "Timeline order · read-only" });
    const field = (group: string, label: string) => required(testing.within(page().getByRole("group", { name: `${group} · read-only` }))
      .getByText(label, { exact: true }).nextElementSibling).textContent;
    expect(field("Timeline event 1", "Status")).toBe("Archived");
    expect(field("Outline beat 1", "Status")).toBe("Archived");
    expect(field("Timeline event 1", "Description")).toBe("Line one\r\nLine two");
    expect(field("Story notes", "Working notes")).toBe("");
    for (const [label, expected] of [["Timeline order", legacy.timelineOrder], ["Beat order", legacy.beatOrder]] as const) {
      const items = testing.within(page().getByRole("group", { name: `${label} · read-only` })).getAllByRole("listitem");
      expect(items.map((item) => item.querySelectorAll("span")[1]?.textContent)).toEqual(expected);
    }
    expect(input("Complete read-only copy").value).toBe(legacyRaw);
    const current = required((await planningValue(f.api.read(f.book.id))).data);
    expect(current.timelineOrder).toEqual([...data.timelineOrder].reverse());
    expect(current.beatOrder).toEqual(data.beatOrder);
    await open("Order timeline"); click("Move up · position 2 · First · Literal\\time · archived");
    click("Save changes"); await saved(); click("Close editor");
    await open("Order beats"); click("Move up · position 2 · Second");
    click("Save changes"); await saved(); click("Close editor");
    const recovered = required((await planningValue(f.api.read(f.book.id))).data);
    expect(recovered.timelineOrder).toEqual(legacy.timelineOrder);
    expect(recovered.beatOrder).toEqual(legacy.beatOrder);
    expect(recovered.timeline).toEqual(current.timeline);
    expect(recovered.beats).toEqual(current.beats);
    expect((await planningValue(f.api.readCopy(f.book.id, name))).rawJson).toBe(legacyRaw);
  });

  test("create, continue editing stable IDs, reopen, order, archive confirmation and restore all list kinds", async () => {
    const f = await setup();
    const paths = [join(f.root, "books", f.book.id, "book.json"), join(f.root, "books", f.book.id, "chapters", f.chapter.path)];
    const before = await Promise.all(paths.map((path) => readFile(path)));
    await open("New timeline event");
    change("Title", "Winter"); change("When · literal label", "the winter after the siege"); change("Notes", "  exact event notes  ");
    click("Save changes"); await saved();
    const event = required((await planningValue(f.api.read(f.book.id))).data?.timeline[0]);
    expect(input("Title").value).toBe("Winter");
    change("Title", "Winter revised"); click("Save changes"); await saved(); click("Close editor");
    await open("Timeline event 1 · Edit Winter revised · the winter after the siege"); expect(input("When · literal label").value).toBe("the winter after the siege");
    expect(input("Notes").value).toBe("  exact event notes  "); click("Close editor");
    await open("New timeline event"); change("Title", "Before winter"); click("Save changes"); await saved(); click("Close editor");
    await open("Order timeline"); click("Move up · position 2 · Before winter"); click("Save changes"); await saved(); click("Close editor");
    const events = required((await planningValue(f.api.read(f.book.id))).data);
    expect(events.timeline).toHaveLength(2);
    expect(events.timeline[0]).toMatchObject({ id: event.id, revision: 2 });
    expect(events.timelineOrder).toEqual(events.timeline.map((item) => item.id).reverse());

    await open("New outline beat"); change("Title", "Arrival"); change("Summary", "  exact summary  "); click("Save changes"); await saved();
    change("Notes", "continued edit"); click("Save changes"); await saved(); click("Close editor");
    await open("New outline beat"); change("Title", "Departure"); click("Save changes"); await saved(); click("Close editor");
    await open("Order beats"); click("Move up · position 2 · Departure"); click("Save changes"); await saved(); click("Close editor");
    await open("New world detail"); change("Name", "Harbor"); click("Save changes"); await saved();
    change("Notes", "continued world edit"); click("Save changes"); await saved(); click("Close editor");
    const beforeArchive = required((await planningValue(f.api.read(f.book.id))).data);
    for (const [kind, title] of [["Timeline event 2", "Winter revised · the winter after the siege"], ["Outline beat 2", "Arrival"], ["World detail 1", "Harbor"]]) {
      await open(`${kind} · Archive ${title}`);
      click("Save changes"); await page().findByText(/Confirm the archive action before saving/);
      expect((await planningValue(f.api.read(f.book.id))).data).toEqual(beforeArchive);
      testing.fireEvent.click(page().getByRole("checkbox", { name: "Confirm archive · keep all content" }));
      click("Save changes"); await saved(); click("Close editor");
      await open(`${kind} · Restore ${title}`); click("Save changes"); await saved(); click("Close editor");
      // Other records stay unchanged while each affected record advances twice.
      const restored = required((await planningValue(f.api.read(f.book.id))).data);
      Object.assign(beforeArchive, restored);
    }
    const reopened = await Library.open(f.root);
    const data = required((await reopened.planning.read(f.book.id)).data);
    expect(data.beatOrder).toEqual(data.beats.map((item) => item.id).reverse());
    expect(data.beats[0]).toMatchObject({ summary: "  exact summary  ", notes: "continued edit", revision: 4, archived: false });
    expect(data.worldbuilding).toHaveLength(1);
    expect(data.worldbuilding[0]).toMatchObject({ notes: "continued world edit", revision: 4, archived: false });
    expect(await Promise.all(paths.map((path) => readFile(path)))).toEqual(before);
  });

  test("long references and journal entries retain exact duplicate identities, search, archive and cold readback", async () => {
    const f = await setup();
    const paths = [join(f.root, "books", f.book.id, "book.json"), join(f.root, "books", f.book.id, "chapters", f.chapter.path)];
    const before = await Promise.all(paths.map((path) => readFile(path)));
    const file = join(f.root, "books", f.book.id, "planning.json");
    const description = "  Journal marker · 界 😀 e\u0301\n" + "Long reference passage.\n".repeat(700) + "  final reference  ";
    const notes = "  Private study note\n" + "Research detail · 界\n".repeat(800) + "  retained end  ";
    expect(description.length).toBeGreaterThan(10_000);
    expect(notes.length).toBeGreaterThan(10_000);
    expect(description.length).toBeLessThanOrEqual(20_000);
    expect(notes.length).toBeLessThanOrEqual(20_000);
    const section = () => testing.within(page().getByRole("region", { name: "Reference and journal entries" }));
    const search = async (value: string) => {
      const region = await page().findByRole("region", { name: "Reference and journal entries" });
      testing.fireEvent.change(testing.within(region).getByRole("searchbox", { name: "Find references and journal entries" }), { target: { value } });
    };
    await open("New world detail");
    change("Name", "Duplicate entry"); change("Category", "Journal"); change("Description", description); change("Notes", notes);
    click("Save changes"); await saved(); click("Close editor");
    const first = required((await planningValue(f.api.read(f.book.id))).data?.worldbuilding[0]);
    await open("New world detail");
    change("Name", "Duplicate entry"); change("Category", "Reference"); change("Description", "Second exact entry.");
    click("Save changes"); await saved(); click("Close editor");
    const original = required((await planningValue(f.api.read(f.book.id))).data);
    const second = required(original.worldbuilding[1]);
    expect(first.id === second.id).toBe(false);
    expect(first.description).toBe(description);
    expect(first.notes).toBe(notes);
    const originalBytes = await readFile(file);
    await page().findByRole("button", { name: "World detail 2 · Edit Duplicate entry" });
    await search("jOuRnAl MaRkEr");
    expect(await section().findByRole("button", { name: "World detail 1 · Edit Duplicate entry" })).toBeTruthy();
    expect(section().queryByRole("button", { name: "World detail 2 · Edit Duplicate entry" })).toBeNull();
    await search("Reference"); // Both the category of the second entry and first entry body match.
    expect(await section().findByRole("button", { name: "World detail 2 · Edit Duplicate entry" })).toBeTruthy();
    expect(section().getByRole("button", { name: "World detail 1 · Edit Duplicate entry" })).toBeTruthy();
    await search("retained end");
    expect(section().getByRole("status").textContent).toContain("1 matching entry");
    expect(section().queryByRole("button", { name: "World detail 2 · Edit Duplicate entry" })).toBeNull();
    expect(await readFile(file)).toEqual(originalBytes);
    await open("World detail 1 · Edit Duplicate entry");
    expect(input("Description").value).toBe(description); expect(input("Notes").value).toBe(notes);
    const edited = description + "\n  deliberate edit  ";
    change("Description", edited); click("Save changes"); await saved(); click("Close editor");
    const editedData = required((await planningValue(f.api.read(f.book.id))).data);
    expect(editedData.worldbuilding[0]).toMatchObject({ id: first.id, revision: 2, description: edited, notes });
    expect(editedData.worldbuilding[1]).toEqual(second);
    const editedBytes = await readFile(file);
    await open("World detail 1 · Archive Duplicate entry");
    click("Save changes"); await page().findByText(/Confirm the archive action before saving/);
    expect(await readFile(file)).toEqual(editedBytes);
    click("Close editor");
    await open("World detail 1 · Archive Duplicate entry");
    testing.fireEvent.click(page().getByRole("checkbox", { name: "Confirm archive · keep all content" }));
    click("Save changes"); await saved(); click("Close editor");
    const archived = required((await planningValue(f.api.read(f.book.id))).data);
    expect(archived.worldbuilding[0]).toMatchObject({ id: first.id, revision: 3, archived: true, description: edited, notes });
    expect(archived.worldbuilding[1]).toEqual(second);
    expect(await page().findByRole("button", { name: "World detail 1 · Restore Duplicate entry" })).toBeTruthy();
    expect(section().queryByRole("button", { name: "World detail 1 · Edit Duplicate entry" })).toBeNull();
    f.mounted.unmount();
    const cold = await Library.open(f.root);
    const coldApi = createPlanningApi(planningHandler(() => cold));
    expect((await cold.planning.read(f.book.id)).data).toEqual(archived);
    testing.render(<PlanningPanel bookId={f.book.id} bookTitle={f.book.title} api={coldApi} navigation={new PlanningNavigation()}
      sourceGeneration="synthetic:cold" manuscriptState="clean" />);
    click("Story planning");
    await page().findByRole("button", { name: "World detail 1 · Restore Duplicate entry" });
    await search("retained end");
    expect(section().queryByRole("button", { name: "World detail 2 · Edit Duplicate entry" })).toBeNull();
    await open("World detail 1 · Restore Duplicate entry");
    click("Save changes"); await saved(); click("Close editor");
    const restored = required((await cold.planning.read(f.book.id)).data);
    expect(restored.worldbuilding[0]).toMatchObject({ id: first.id, revision: 4, archived: false, description: edited, notes });
    expect(restored.worldbuilding[1]).toEqual(second);
    await open("World detail 1 · Edit Duplicate entry");
    expect(input("Description").value).toBe(edited); expect(input("Notes").value).toBe(notes); click("Close editor");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(restored);
    expect(await Promise.all(paths.map((path) => readFile(path)))).toEqual(before);
  });

  test("optional notes no-op, save, edit, clear and reopen preserve identity and keep outline bytes", async () => {
    const f = await setup();
    const bookBytes = await readFile(join(f.root, "books", f.book.id, "book.json"));
    await open("Edit story notes"); click("Save changes"); await page().findByText("Already current · no file was written.");
    expect((await planningValue(f.api.read(f.book.id))).data).toBeNull();
    change("Working notes", "  Exact working notes  "); change("Style notes", "Literal style"); change("Synopsis", "Literal synopsis");
    click("Save changes"); await saved(); click("Close editor");
    const original = required((await planningValue(f.api.read(f.book.id))).data?.storyNotes);
    await open("Edit story notes"); expect(input("Working notes").value).toBe("  Exact working notes  ");
    change("Synopsis", "Revised synopsis"); click("Save changes"); await saved();
    click("Clear story notes"); expect(input("Working notes").value).toBe("");
    expect((await planningValue(f.api.read(f.book.id))).data?.storyNotes?.workingNotes).toBe("  Exact working notes  ");
    click("Save changes"); await saved(); click("Close editor");
    await open("Edit story notes"); expect(input("Synopsis").value).toBe("");
    expect((await planningValue(f.api.read(f.book.id))).data?.storyNotes).toMatchObject({ id: original.id, revision: 3, workingNotes: "", styleNotes: "", synopsis: "" });
    expect(await readFile(join(f.root, "books", f.book.id, "book.json"))).toEqual(bookBytes);
  });

  test("stale event keeps exact author fields, guards navigation and preserves a readable recovery copy", async () => {
    const f = await setup();
    await open("New timeline event"); change("Title", "  Local event  "); change("When · literal label", "  after the siege  "); change("Description", "Local description");
    const read = await f.library.planning.read(f.book.id);
    await f.library.planning.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson,
      draft: { kind: "create-beat", fields: { title: "Competing beat", summary: "Other", notes: "" } } });
    click("Save changes"); await page().findByText(/Your submitted draft was kept in conflict copy/);
    expect(input("Title").value).toBe("  Local event  "); expect(input("When · literal label").value).toBe("  after the siege  ");
    testing.act(() => expect(f.navigation.allow()).toBe(false));
    testing.fireEvent.click(testing.within(page().getByRole("group", { name: "Confirm draft discard" })).getByRole("button", { name: "Keep editing" }));
    expect(input("Title").value).toBe("  Local event  ");
    expect(page().getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(true);
    const list = await planningValue(f.api.listCopies(f.book.id, 0));
    const copy = await planningValue(f.api.readCopy(f.book.id, required(list.names[0])));
    expect(JSON.parse(copy.rawJson).timeline[0]).toMatchObject({ title: "  Local event  ", when: "  after the siege  ", description: "Local description" });
    click("Review saved version"); await page().findByRole("region", { name: "Saved version for comparison" });
    expect(input("Title").value).toBe("  Local event  ");
    click("Reload saved data"); click("Reload and discard draft"); await page().findByText(/Reloaded saved data/);
    expect(input("Title").value).toBe(""); click("Close editor");
    expect(f.navigation.allow()).toBe(true);
    await open("New timeline event"); change("Title", "  Local event  "); change("When · literal label", "  after the siege  ");
    click("Save changes"); await saved();
    const data = required((await planningValue(f.api.read(f.book.id))).data);
    expect(data.beats[0]?.title).toBe("Competing beat"); expect(data.timeline[0]?.title).toBe("  Local event  ");
  });

  test("pending and uncertain beat save never duplicates or permits navigation, reopen reads actual storage", async () => {
    const f = await setup();
    const save = f.api.save;
    const release = deferred<void>(); const entered = deferred<void>();
    let calls = 0;
    f.api.save = async (request) => { calls++; entered.resolve(); await release.promise; await save(request); throw new Error("Synthetic lost response after publication"); };
    await open("New outline beat"); change("Title", "  Exact beat  "); change("Summary", "  exact summary  "); click("Save changes");
    await entered.promise;
    expect(page().getByRole("button", { name: "Please wait…" }).hasAttribute("disabled")).toBe(true);
    testing.act(() => expect(f.navigation.allow()).toBe(false));
    click("Please wait…"); expect(calls).toBe(1); expect(input("Summary").value).toBe("  exact summary  ");
    release.resolve(); await page().findByText(/The save outcome is uncertain/);
    expect(input("Title").value).toBe("  Exact beat  ");
    click("Close editor"); click("Discard draft and close");
    f.api.save = save;
    await open("Outline beat 1 · Edit Exact beat"); expect(input("Summary").value).toBe("  exact summary  ");
    expect((await planningValue(f.api.read(f.book.id))).data?.beats).toHaveLength(1); expect(calls).toBe(1);
  });

  test.each(["corrupt", "future"] as const)("%s planning never becomes an empty writable form", async (scenario) => {
    const f = await setup();
    const path = join(f.root, "books", f.book.id, "planning.json");
    const raw = scenario === "corrupt" ? "{bad" : JSON.stringify({ schemaVersion: 2, bookId: f.book.id });
    await writeFile(path, raw);
    click("Refresh planning");
    const alert = await page().findByRole("alert");
    expect(alert.textContent).toBe("Planning could not be read. Refresh to inspect storage again.");
    expect(page().getByRole("button", { name: "World details", expanded: true })).toBeTruthy();
    expect(page().getByRole("button", { name: "Story planning", expanded: true })).toBeTruthy();
    expect(page().queryByRole("button", { name: "New world detail" })).toBeNull();
    expect(page().queryByRole("button", { name: "New timeline event" })).toBeNull();
    expect(await readFile(path, "utf8")).toBe(raw);
  });

  test("unavailable host disables planning entry points", () => {
    testing.render(<PlanningPanel bookId="book_synthetic01" bookTitle="Synthetic unavailable" api={undefined} navigation={new PlanningNavigation()}
      sourceGeneration="1" manuscriptState="clean" />);
    expect(page().getByText("Planning is unavailable on this host.")).toBeTruthy();
    expect(page().getByRole("button", { name: "World details", expanded: false }).hasAttribute("disabled")).toBe(true);
    expect(page().getByRole("button", { name: "Story planning", expanded: false }).hasAttribute("disabled")).toBe(true);
  });

  test("known output overflow retains the baseline and exact draft, then a shortened explicit save succeeds", async () => {
    const f = await setup();
    const base = await planningValue(f.api.read(f.book.id));
    await planningValue(f.api.save({ bookId: base.bookId, source: base.source, baselineJson: base.baselineJson,
      draft: { kind: "create-timeline", fields: { title: "Near limit", when: "literal", description: "", notes: "" } } }));
    const current = required((await f.library.planning.read(f.book.id)).data);
    const path = join(f.root, "books", f.book.id, "planning.json");
    const raw = JSON.stringify({ ...current, futurePayload: "x".repeat(2_499_000) });
    await writeFile(path, raw);
    click("Refresh planning"); await open("Timeline event 1 · Edit Near limit · literal");
    const oversized = "Y".repeat(2_000);
    change("Description", oversized); click("Save changes");
    await page().findByText(/Not saved.*2,500,000/);
    expect(input("Description").value).toBe(oversized);
    expect(await readFile(path, "utf8")).toBe(raw);
    expect((page().getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(false);
    change("Description", "Short enough"); click("Save changes"); await saved();
    expect((await f.library.planning.read(f.book.id)).data?.timeline[0]?.description).toBe("Short enough");
    expect((await f.library.planning.read(f.book.id)).data?.futurePayload).toBe("x".repeat(2_499_000));
  });

  test.each(["Draft A", "Draft B"])("same-book conflict replay never claims this submission of %s was kept", async (submittedTitle) => {
    const f = await setup();
    const base = await planningValue(f.api.read(f.book.id));
    const envelope = { bookId: base.bookId, source: base.source, baselineJson: base.baselineJson };
    await planningValue(f.api.save({ ...envelope, draft: { kind: "create-beat", fields: { title: "Winner", summary: "", notes: "" } } }));
    const receipt = await planningValue(f.api.save({ ...envelope, draft: { kind: "create-timeline", fields: { title: "Draft A", when: "", description: "", notes: "" } } }));
    expect(receipt.status).toBe("conflict");
    f.mounted.unmount();
    const replay = createPlanningApi(async () => ({ ok: true, data: receipt }));
    let calls = 0;
    testing.render(<ManualPlanningDialog open bookId={f.book.id} bookTitle="Synthetic replay" viewGeneration={1} editor={{ kind: "timeline" }}
      read={async () => base} save={(request) => { calls++; return planningValue(replay.save(request)); }} onClose={() => {}} />);
    await ready(); change("Title", submittedTitle); click("Save changes");
    await page().findByText(/The save outcome is uncertain/);
    expect(input("Title").value).toBe(submittedTitle);
    expect(page().queryByText(/Your submitted draft was kept/)).toBeNull();
    expect(page().queryByText(/Submitted draft copy/)).toBeNull();
    click("Save changes"); expect(calls).toBe(1);
  });

  test("duplicate edit/archive/restore labels identify each retained record and move labels follow live order", async () => {
    const f = await setup();
    for (let index = 0; index < 3; index++) {
      for (const kind of ["create-worldbuilding", "create-timeline", "create-beat"] as const) {
        const read = await planningValue(f.api.read(f.book.id));
        const draft = kind === "create-worldbuilding" ? { kind, fields: { name: "Echo", category: "", description: "", notes: `World ${index}` } }
          : kind === "create-timeline" ? { kind, fields: { title: "Echo", when: "same time", description: "", notes: `Event ${index}` } }
          : { kind, fields: { title: "Echo", summary: "", notes: `Beat ${index}` } };
        await planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson, draft }));
      }
    }
    const initial = required((await f.library.planning.read(f.book.id)).data);
    for (const [kind, id] of [["archive-worldbuilding", required(initial.worldbuilding[2]).id],
      ["archive-timeline", required(initial.timeline[2]).id], ["archive-beat", required(initial.beats[2]).id]] as const) {
      const read = await f.library.planning.read(f.book.id);
      await planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson, draft: { kind, id, archived: true } }));
    }
    click("Refresh planning");
    for (const [kind, expected] of [["World detail", "World"], ["Timeline event", "Event"], ["Outline beat", "Beat"]] as const) {
      const suffix = kind === "Timeline event" ? " · same time" : "";
      await open(`${kind} 2 · Edit Echo${suffix}`); expect(input("Notes").value).toBe(`${expected} 1`); click("Close editor");
      expect(await page().findByRole("button", { name: `${kind} 1 · Archive Echo${suffix}` })).toBeTruthy();
      await open(`${kind} 3 · Restore Echo${suffix}`); click("Save changes"); await saved(); click("Close editor");
    }
    await open("Order timeline");
    const list = page().getByRole("list", { name: "Draft planning order" });
    const second = required(list.children[1]);
    click("Move up · position 2 · Echo · same time");
    expect(list.children[0]).toBe(second);
    expect(testing.within(second as HTMLElement).getByRole("button", { name: "Move up · position 1 · Echo · same time" }).hasAttribute("disabled")).toBe(true);
    click("Save changes"); await saved(); click("Close editor");
    await open("Timeline event 1 · Edit Echo · same time"); expect(input("Notes").value).toBe("Event 1"); click("Close editor");
    await open("Order beats");
    click("Move up · position 2 · Echo"); click("Save changes"); await saved(); click("Close editor");
    await open("Outline beat 1 · Edit Echo"); expect(input("Notes").value).toBe("Beat 1");
  });

  test("action-like and generated-label titles cannot imitate another retained control", async () => {
    const f = await setup();
    const kinds = [
      { label: "World detail", create: "create-worldbuilding", archive: "archive-worldbuilding", key: "worldbuilding" },
      { label: "Timeline event", create: "create-timeline", archive: "archive-timeline", key: "timeline" },
      { label: "Outline beat", create: "create-beat", archive: "archive-beat", key: "beats" }
    ] as const;
    for (const kind of kinds) {
      const titles = ["Echo", "Archive Echo", "Restore Echo", "Echo · timeline event 1 · same time",
        `${kind.label} 1 · Edit Echo`, `${kind.label} 1 · Archive Echo`, "Move up · position 2 · Echo"];
      for (const title of titles) {
        const read = await planningValue(f.api.read(f.book.id));
        const draft = kind.create === "create-worldbuilding" ? { kind: kind.create, fields: { name: title, category: "", description: "", notes: title } }
          : kind.create === "create-timeline" ? { kind: kind.create, fields: { title, when: "same time", description: "", notes: title } }
          : { kind: kind.create, fields: { title, summary: "", notes: title } };
        await planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson, draft }));
      }
      for (const index of [2, 5]) {
        const read = await planningValue(f.api.read(f.book.id));
        const id = required(read.data?.[kind.key][index]).id;
        await planningValue(f.api.save({ bookId: read.bookId, source: read.source, baselineJson: read.baselineJson,
          draft: { kind: kind.archive, id, archived: true } }));
      }
    }
    const data = required((await planningValue(f.api.read(f.book.id))).data);
    const names = () => page().getAllByRole("button").map((button) => {
      const name = (button.getAttribute("aria-label") ?? button.textContent ?? "").trim().replace(/\s+/g, " ");
      expect(name).toContain((button.textContent ?? "").trim().replace(/\s+/g, " "));
      return name;
    });
    click("Refresh planning");
    await page().findByRole("button", { name: "World detail 1 · Edit Echo" });
    expect(new Set(names()).size).toBe(names().length);
    for (const kind of kinds) {
      const suffix = kind.key === "timeline" ? " · same time" : "";
      for (const [index, record] of data[kind.key].entries()) {
        const title = String(record.kind === "worldbuilding" ? record.name : record.title);
        const prefix = `${kind.label} ${index + 1}`;
        await open(`${prefix} · ${record.archived ? "Restore" : "Edit"} ${title}${suffix}`);
        if (record.archived) {
          const raw = required(page().getByRole("dialog").querySelector("pre")?.textContent);
          expect(JSON.parse(raw).id).toBe(record.id);
        } else expect(input("Notes").value).toBe(title);
        click("Close editor");
        if (!record.archived) {
          await open(`${prefix} · Archive ${title}${suffix}`);
          expect(page().getByRole("checkbox", { name: "Confirm archive · keep all content" })).toBeTruthy();
          const raw = required(page().getByRole("dialog").querySelector("pre")?.textContent);
          expect(JSON.parse(raw).id).toBe(record.id);
          click("Close editor");
        }
      }
    }
    await open("Order timeline");
    expect(new Set(names()).size).toBe(names().length);
    click("Move up · position 7 · Move up · position 2 · Echo · same time");
    expect(new Set(names()).size).toBe(names().length);
    testing.act(() => expect(f.navigation.allow()).toBe(false));
    click("Keep editing");
    expect(page().getByRole("button", { name: "Move down · position 6 · Move up · position 2 · Echo · same time" })).toBeTruthy();
  });
});

describe("manual editor lifetime and exact validation recovery", () => {
  const bookId = "book_synthetic01";
  const absent = (id = bookId): SidecarRead<Planning> => ({ bookId: id, data: null, source: { kind: "absent", revision: 0 }, baselineJson: null });
  test("over-limit literal fields remain editable and dirty close returns focus without submitting", async () => {
    const save = mock(async (_request: PlanningSaveRequest): Promise<SidecarSave<Planning>> => ({ status: "unchanged", current: absent() }));
    const onClose = mock(() => {});
    testing.render(<ManualPlanningDialog open bookId={bookId} bookTitle="Synthetic" viewGeneration={1} editor={{ kind: "timeline" }}
      read={async () => absent()} save={save} onClose={onClose} />);
    await ready(); change("Title", "Valid"); const text = "😀".repeat(101); change("When · literal label", text);
    click("Save changes"); await page().findByText(/Check required titles and field limits/);
    expect(input("When · literal label").value).toBe(text); expect(save).not.toHaveBeenCalled();
    click("Close editor"); click("Keep editing");
    expect(input("When · literal label").value).toBe(text); expect(document.activeElement).toBe(input("Title"));
    expect(onClose).not.toHaveBeenCalled();
  });

  test("A → B → A keys ignore late reads and late save notifications", async () => {
    const old = deferred<SidecarRead<Planning>>();
    const late = deferred<SidecarSave<Planning>>();
    const onResult = mock(() => {});
    const props = { open: true, bookId, bookTitle: "Synthetic A", viewGeneration: 1, editor: { kind: "notes" as const },
      read: () => old.promise, save: () => late.promise, onClose: () => {}, onResult };
    const mounted = testing.render(<ManualPlanningDialog {...props} />);
    mounted.rerender(<ManualPlanningDialog {...props} bookId="book_synthetic02" bookTitle="Synthetic B" viewGeneration={2} read={async () => absent("book_synthetic02")} />);
    await ready(); change("Working notes", "B draft");
    await testing.act(async () => { old.resolve(absent()); await old.promise; });
    expect(input("Working notes").value).toBe("B draft");
    click("Save changes");
    mounted.rerender(<ManualPlanningDialog {...props} viewGeneration={3} read={async () => absent()} />);
    await ready(); change("Working notes", "A new lifetime");
    await testing.act(async () => { late.resolve({ status: "unchanged", current: absent("book_synthetic02") }); await late.promise; });
    expect(input("Working notes").value).toBe("A new lifetime"); expect(onResult).not.toHaveBeenCalled();
    expect(page().queryByText("Saved.")).toBeNull();
  });
});
