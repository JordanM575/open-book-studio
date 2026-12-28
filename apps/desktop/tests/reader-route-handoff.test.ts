import { describe, expect, test } from "bun:test";
import { createReaderRouteHandoff, type ReaderRouteFacts, type ReaderRouteSnapshotIdentity } from "../../../packages/app/src/lib/reader-route-handoff";

const required = <T,>(value: T | null): T => {
  if (value === null) throw new Error("Expected synthetic route receipt");
  return value;
};
function scene() {
  const workspaceOwner = {}, workspaceVisit = {}, editorOwner = {}, editorVisit = {}, editorSnapshot = {};
  const menuEpoch = {}, menuOwner = {}, menuItem = {}, launcher = {}, focusIntent = {}, safeToObscure = {}, readerWindow = {};
  const snapshot: Readonly<ReaderRouteSnapshotIdentity & { title: string; body: string; source: "draft" }> = Object.freeze({ owner: workspaceOwner, revision: editorSnapshot,
    bookId: "synthetic-book", initialChapterId: "synthetic-chapter",
    title: "Synthetic chapter", body: "Unsaved synthetic paragraph.", source: "draft" as const });
  const checkedBook = {};
  const facts: ReaderRouteFacts = {
    workspaceOwner, workspaceVisit, editorOwner, editorVisit, editorSnapshot,
    libraryId: "synthetic-library", bookId: "synthetic-book", chapterId: "synthetic-chapter",
    menuEpoch, focusIntent, safeToObscure,
    menu: { owner: menuOwner, epoch: menuEpoch, item: menuItem, opener: launcher, openerTestId: "mobile-more", mode: "compact" },
    readerWindow: null, competingWindow: false, focus: "route", launcher: null
  };
  const detached: ReaderRouteFacts = { ...facts, menu: null, focus: "opener",
    launcher: { owner: workspaceOwner, element: launcher, testId: "mobile-more", mode: "compact", reachable: true } };
  const mounted: ReaderRouteFacts = { ...detached, readerWindow, focus: "route", launcher: null };
  const route = createReaderRouteHandoff<typeof snapshot>();
  const choose = () => required(route.choose(facts, menuItem));
  const begin = () => required(route.beginRead(choose(), menuOwner, detached));
  const checked = (read: ReturnType<typeof begin>) => ({ read, editorSnapshot, snapshot, checkedBook, readerWindow });
  const publish = () => {
    const read = begin();
    return required(route.publish(read, checked(read), detached));
  };
  const open = () => {
    const receipt = publish();
    expect(route.acknowledgeMounted(receipt, mounted)).toBe(true);
    return receipt;
  };
  return { facts, detached, mounted, route, menuOwner, menuItem, editorSnapshot, launcher, snapshot, readerWindow,
    workspaceOwner, workspaceVisit, checkedBook, choose, begin, checked, publish, open };
}

describe("Read manuscript exact physical route handoff (pure synthetic receipts)", () => {
  test("one explicit menu visit, exact immutable live draft, ordinary close and same physical opener", () => {
    const s = scene();
    const choice = s.choose();
    expect(s.route.choose(s.facts, s.menuItem)).toBeNull();
    expect(s.route.beginRead({ ...choice }, s.menuOwner, s.detached)).toBeNull();
    const read = required(s.route.beginRead(choice, s.menuOwner, s.detached));
    expect(s.route.beginRead(choice, s.menuOwner, s.detached)).toBeNull();
    const open = required(s.route.publish(read, s.checked(read), s.detached));
    expect(open.snapshot === s.snapshot && open.checkedBook === s.checkedBook).toBe(true);
    expect(open.snapshot.source).toBe("draft");
    expect(s.route.publish(read, s.checked(read), s.detached)).toBeNull();
    expect(s.route.sourceCurrent(open, s.mounted)).toBe(false);
    expect(s.route.acknowledgeMounted(open, s.mounted)).toBe(true);
    expect(s.route.sourceCurrent(open, s.mounted)).toBe(true);
    expect(s.route.beginClose(open, {}, s.mounted)).toBeNull();
    const closing = required(s.route.beginClose(open, s.readerWindow, s.mounted));
    expect(s.route.beginClose(open, s.readerWindow, s.mounted)).toBeNull();
    const returned = required(s.route.takeReturn(closing, s.readerWindow, s.detached));
    expect(returned.launcher === s.launcher && returned.workspaceOwner === s.workspaceOwner &&
      returned.workspaceVisit === s.workspaceVisit).toBe(true);
    expect(s.route.takeReturn(closing, s.readerWindow, s.detached)).toBeNull();
  });

  test("rejects stale or unqualified menu selection; no saved-only substitute for a live draft", () => {
    const s = scene();
    expect(s.route.choose(s.facts, {})).toBeNull();
    expect(s.route.choose({ ...s.facts, menu: null }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, menuEpoch: {} }, s.menuItem)).toBeNull();
    const menu = required(s.facts.menu);
    expect(s.route.choose({ ...s.facts, menu: { ...menu, openerTestId: "workspace-header" } }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, menu: { ...menu, openerTestId: "open-book-tools" } }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, safeToObscure: null }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, editorSnapshot: null }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, focus: "unowned" }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, competingWindow: true }, s.menuItem)).toBeNull();
    expect(s.route.choose({ ...s.facts, readerWindow: {} }, s.menuItem)).toBeNull();
    expect(s.route.choose(s.facts, s.menuItem)).not.toBeNull();
  });

  test("all stale close, visit, scope, focus, source and ownership changes consume the exact choice", () => {
    const cases: ((s: ReturnType<typeof scene>) => ReaderRouteFacts)[] = [
      s => s.facts, // old More still open
      s => ({ ...s.detached, workspaceOwner: {} }),
      s => ({ ...s.detached, workspaceVisit: {} }), // A -> B -> A
      s => ({ ...s.detached, editorOwner: {} }),
      s => ({ ...s.detached, editorVisit: {} }),
      s => ({ ...s.detached, editorSnapshot: {} }), // text/title ABA
      s => ({ ...s.detached, libraryId: "other-library" }),
      s => ({ ...s.detached, bookId: "other-book" }),
      s => ({ ...s.detached, chapterId: "other-chapter" }),
      s => ({ ...s.detached, focusIntent: {} }),
      s => ({ ...s.detached, safeToObscure: null }),
      s => ({ ...s.detached, safeToObscure: {} }),
      s => ({ ...s.detached, menuEpoch: {} }),
      s => ({ ...s.detached, competingWindow: true }),
      s => ({ ...s.detached, focus: "unowned" }),
      s => ({ ...s.detached, readerWindow: {} })
    ];
    for (const changed of cases) {
      const s = scene(), choice = s.choose();
      expect(s.route.beginRead(choice, s.menuOwner, changed(s))).toBeNull();
      expect(s.route.beginRead(choice, s.menuOwner, s.detached)).toBeNull();
    }
    const s = scene(), choice = s.choose();
    expect(s.route.beginRead(choice, {}, s.detached)).toBeNull();
    expect(s.route.beginRead(choice, s.menuOwner, s.detached)).toBeNull();
  });

  test("wrong checked read token, revision, nonimmutable payload, recycled window and stale async facts cannot open", () => {
    {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), read: { ...read } }, s.detached)).toBeNull();
      expect(s.route.publish(read, s.checked(read), s.detached)).toBeNull();
    }
    {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), editorSnapshot: {} }, s.detached)).toBeNull();
    }
    {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), snapshot: { ...s.snapshot } }, s.detached)).toBeNull();
    }
    const cyclic: { loop?: object } = {};
    cyclic.loop = cyclic;
    const getter = Object.freeze(Object.defineProperty({}, "body", {
      get() { throw new Error("Snapshot getter must not be reached"); }
    }));
    for (const invalid of [null, 42, "not a snapshot", Object.freeze({ body: { mutable: true } }),
      Object.freeze(cyclic), Object.freeze(new Date(0)), getter]) {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), snapshot: invalid as unknown as typeof s.snapshot }, s.detached)).toBeNull();
    }
    {
      const s = scene(), read = s.begin();
      const deep = Object.freeze({ ...s.snapshot, chapters: Object.freeze([Object.freeze({ body: "Synthetic" })]) });
      const opened = required(s.route.publish(read, { ...s.checked(read), snapshot: deep }, s.detached));
      expect(opened.snapshot === deep).toBe(true);
    }
    for (const key of ["workspaceOwner", "workspaceVisit", "editorOwner", "editorVisit", "editorSnapshot",
      "focusIntent", "safeToObscure", "menuEpoch"] as const) {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), readerWindow: required(s.facts[key]) }, s.detached)).toBeNull();
    }
    {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), readerWindow: s.menuOwner }, s.detached)).toBeNull();
    }
    const wrongIdentities: ((s: ReturnType<typeof scene>) => ReturnType<typeof scene>["snapshot"])[] = [
      s => Object.freeze({ ...s.snapshot, owner: {} }),
      s => Object.freeze({ ...s.snapshot, revision: {} }),
      s => Object.freeze({ ...s.snapshot, bookId: "wrong" }),
      s => Object.freeze({ ...s.snapshot, initialChapterId: "wrong" })
    ];
    for (const wrong of wrongIdentities) {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, { ...s.checked(read), snapshot: wrong(s) }, s.detached)).toBeNull();
    }
    for (const key of ["editorSnapshot", "safeToObscure", "workspaceVisit", "focusIntent", "menuEpoch"] as const) {
      const s = scene(), read = s.begin();
      expect(s.route.publish(read, s.checked(read), { ...s.detached, [key]: {} })).toBeNull();
      expect(s.route.publish(read, s.checked(read), s.detached)).toBeNull();
    }
    const s = scene(), read = s.begin();
    s.route.retire();
    expect(s.route.publish(read, s.checked(read), s.detached)).toBeNull();
  });

  test("new actual mount identity and current source required; stale snapshot still closes without data mutation", () => {
    {
      const s = scene(), receipt = s.publish();
      expect(s.route.acknowledgeMounted(receipt, { ...s.mounted, readerWindow: {} })).toBe(false);
      expect(s.route.acknowledgeMounted(receipt, s.mounted)).toBe(false);
    }
    {
      const s = scene(), receipt = s.publish();
      expect(s.route.acknowledgeMounted(receipt, { ...s.mounted, editorSnapshot: {} })).toBe(false);
    }
    const s = scene(), receipt = s.open(), newEditorSnapshot = {};
    const stale = { ...s.mounted, editorSnapshot: newEditorSnapshot };
    expect(s.route.sourceCurrent(receipt, stale)).toBe(false);
    expect(receipt.snapshot === s.snapshot && receipt.snapshot.body === "Unsaved synthetic paragraph.").toBe(true);
    const closing = required(s.route.beginClose(receipt, s.readerWindow, stale));
    const returned = required(s.route.takeReturn(closing, s.readerWindow, { ...s.detached, editorSnapshot: newEditorSnapshot }));
    expect(returned.launcher === s.launcher).toBe(true);
  });

  test("only exact still-reachable original or host-checked other responsive More launcher may return", () => {
    const s = scene(), receipt = s.open();
    const closing = required(s.route.beginClose(receipt, s.readerWindow, s.mounted));
    const wide = {};
    const returned = required(s.route.takeReturn(closing, s.readerWindow, { ...s.detached,
      launcher: { owner: s.workspaceOwner, element: wide, testId: "open-book-tools", mode: "wide", reachable: true } }));
    expect(returned.launcher === wide).toBe(true);
    const changed: ((s: ReturnType<typeof scene>) => ReaderRouteFacts)[] = [
      s => ({ ...s.detached, launcher: null }),
      s => ({ ...s.detached, launcher: { owner: s.workspaceOwner, element: {}, testId: "mobile-more", mode: "compact", reachable: true } }),
      s => ({ ...s.detached, launcher: { owner: s.workspaceOwner, element: {}, testId: "workspace-header", mode: "wide", reachable: true } }),
      s => ({ ...s.detached, launcher: { owner: s.workspaceOwner, element: {}, testId: "mobile-more", mode: "wide", reachable: true } }),
      s => ({ ...s.detached, launcher: { owner: s.workspaceOwner, element: s.launcher, testId: "workspace-header", mode: "compact", reachable: true } }),
      s => ({ ...s.detached, launcher: { owner: {}, element: s.launcher, testId: "mobile-more", mode: "compact", reachable: true } }),
      s => ({ ...s.detached, launcher: { owner: s.workspaceOwner, element: s.launcher, testId: "mobile-more", mode: "compact", reachable: false } }),
      s => ({ ...s.detached, workspaceVisit: {} }), s => ({ ...s.detached, editorVisit: {} }),
      s => ({ ...s.detached, focusIntent: {} }), s => ({ ...s.detached, menuEpoch: {} }),
      s => ({ ...s.detached, focus: "unowned" }), s => ({ ...s.detached, competingWindow: true }),
      s => s.mounted, s => s.facts
    ];
    for (const alter of changed) {
      const s = scene(), receipt = s.open();
      const closing = required(s.route.beginClose(receipt, s.readerWindow, s.mounted));
      expect(s.route.takeReturn(closing, s.readerWindow, alter(s))).toBeNull();
      expect(s.route.takeReturn(closing, s.readerWindow, s.detached)).toBeNull();
    }
  });
});
