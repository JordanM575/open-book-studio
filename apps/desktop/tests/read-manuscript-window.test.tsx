/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { ReadManuscriptChapter, ReadManuscriptSnapshot } from "@ai-book-studio/app/components/ReadManuscriptWindow";

let testing!: typeof import("@testing-library/react/pure");
let ReadManuscriptWindow!: typeof import("@ai-book-studio/app/components/ReadManuscriptWindow").ReadManuscriptWindow;
beforeAll(async () => {
  testing = await mountDom();
  ({ ReadManuscriptWindow } = await import("@ai-book-studio/app/components/ReadManuscriptWindow"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);

const owner = Object.freeze({});
const BOOK = "book_synthetic_reader";
const DRAFT = "The lantern burned.\n\n    A literal <b>word</b> and  two spaces.\n";
const SAVED = "The ferry crossed.\nThe wind paused.\n";

function frozenSnapshot(draft = DRAFT): ReadManuscriptSnapshot {
  const chapters: readonly ReadManuscriptChapter[] = Object.freeze([
    Object.freeze({ id: "chapter_saved", label: "Chapter 1", title: "Harbor", source: "saved", content: SAVED }),
    Object.freeze({ id: "chapter_draft", label: "Chapter 2", title: "Lantern", source: "draft", content: draft }),
    Object.freeze({ id: "unavailable:3", label: "Chapter 3", title: "Missing", source: "unavailable", reason: "unavailable" })
  ]);
  return Object.freeze({ owner, revision: Object.freeze({}), bookId: BOOK,
    bookTitle: "Synthetic Lighthouse", initialChapterId: "chapter_saved", chapters });
}

interface HarnessProps {
  snapshot: ReadManuscriptSnapshot | null;
  sourceCurrent?: boolean;
  onReturn: () => void;
  onClose: () => void;
}

/** Synthetic owner only, not real Workspace focus or a real editor integration. */
function Harness({ snapshot, sourceCurrent = true, onReturn, onClose }: HarnessProps) {
  const [open, setOpen] = React.useState(false);
  const opener = React.useRef<HTMLButtonElement>(null);
  return <>
    <button ref={opener} type="button" onClick={() => setOpen(true)}>Open reader from tools</button>
    <textarea aria-label="Synthetic underlying draft" defaultValue={DRAFT} />
    <ReadManuscriptWindow open={open} snapshot={snapshot} sourceCurrent={sourceCurrent}
      onRequestClose={() => { onClose(); setOpen(false); }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onReturn();
        opener.current?.focus({ preventScroll: true });
      }} />
  </>;
}

test("the real Studio dialog renders read-only exact saved, draft and unavailable chapters without changing the underlying draft", async () => {
  const snapshot = frozenSnapshot();
  const onReturn = mock(() => {});
  const onClose = mock(() => {});
  const view = testing.render(<Harness snapshot={snapshot} onReturn={onReturn} onClose={onClose} />);
  const body = testing.within(document.body);
  const opener = view.getByRole("button", { name: "Open reader from tools" });
  const draft = view.getByRole("textbox", { name: "Synthetic underlying draft" }) as HTMLTextAreaElement;
  draft.setSelectionRange(4, 12);
  draft.scrollTop = 19;
  const selection = [draft.selectionStart, draft.selectionEnd];
  const scroll = draft.scrollTop;
  opener.focus();
  testing.fireEvent.click(opener);
  const dialog = await body.findByRole("dialog", { name: "Read manuscript" });
  const scope = testing.within(dialog);
  const region = scope.getByRole("region", { name: "Manuscript reading" });
  await testing.waitFor(() => expect(document.activeElement === region).toBe(true));
  expect(dialog.className).toContain("h-full");
  expect(dialog.className).toContain("w-full");
  expect(dialog.className).toContain("[&>[data-slot=dialog-heading-row]>button]:min-h-11");
  expect(dialog.className).toContain("[&>[data-slot=dialog-heading-row]>button]:min-w-11");
  expect(scope.getByRole("heading", { name: "Synthetic Lighthouse" })).toBeTruthy();
  const chapters = scope.getAllByTestId("read-manuscript-chapter");
  expect(chapters.map(chapter => chapter.getAttribute("data-chapter-id"))).toEqual([
    "chapter_saved", "chapter_draft", "unavailable:3"
  ]);
  const prose = scope.getAllByTestId("read-manuscript-prose");
  expect(prose.map(item => item.textContent)).toEqual([SAVED, DRAFT]);
  expect(prose[1]?.querySelector("b")).toBeNull();
  expect(prose[0]?.className).toContain("whitespace-pre-wrap");
  expect(prose[0]?.className).toContain("leading-[1.65]");
  expect(scope.getByTestId("read-manuscript-book").className).toContain("max-w-[70ch]");
  expect(scope.getByTestId("read-manuscript-book").classList.contains("manuscript")).toBe(true);
  expect(scope.getByTestId("read-manuscript-draft").textContent).toBe("Unsaved draft at opening");
  expect(scope.getByTestId("read-manuscript-chapter-unavailable").textContent).toContain("not available");
  expect(scope.queryByTestId("read-manuscript-stale")).toBeNull();
  expect(scope.queryByRole("textbox")).toBeNull();
  expect(dialog.querySelector('[contenteditable="true"]')).toBeNull();
  expect(scope.getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["Close"]);
  expect(draft.value).toBe(DRAFT);
  expect([draft.selectionStart, draft.selectionEnd]).toEqual(selection);
  expect(draft.scrollTop).toBe(scroll);

  testing.fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await testing.waitFor(() => expect(body.queryByRole("dialog", { name: "Read manuscript" })).toBeNull());
  await testing.waitFor(() => expect(document.activeElement === opener).toBe(true));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onReturn).toHaveBeenCalledTimes(1);
  expect(view.getByRole("textbox", { name: "Synthetic underlying draft" }) === draft).toBe(true);
  expect(draft.value).toBe(DRAFT);
  expect([draft.selectionStart, draft.selectionEnd]).toEqual(selection);
  expect(draft.scrollTop).toBe(scroll);
  expect(document.body.style.pointerEvents).not.toBe("none");
});

test("a changed source stays the original reading snapshot until a new explicit open", async () => {
  const before = frozenSnapshot();
  const after = frozenSnapshot("Later synthetic draft.");
  const onReturn = mock(() => {});
  const onClose = mock(() => {});
  const view = testing.render(<Harness snapshot={before} onReturn={onReturn} onClose={onClose} />);
  const body = testing.within(document.body);
  const opener = view.getByRole("button", { name: "Open reader from tools" });
  opener.focus();
  testing.fireEvent.click(opener);
  let dialog = await body.findByRole("dialog", { name: "Read manuscript" });
  let scope = testing.within(dialog);
  const originalRegion = scope.getByRole("region", { name: "Manuscript reading" });
  originalRegion.scrollTop = 77;
  const originalScroll = originalRegion.scrollTop;

  view.rerender(<Harness snapshot={after} sourceCurrent onReturn={onReturn} onClose={onClose} />);
  expect(scope.getByRole("region", { name: "Manuscript reading" }) === originalRegion).toBe(true);
  expect(scope.getAllByTestId("read-manuscript-prose").map(item => item.textContent)).toEqual([SAVED, DRAFT]);
  expect(scope.getByTestId("read-manuscript-stale").textContent).toContain("original reading words");
  expect(originalRegion.scrollTop).toBe(originalScroll);
  expect(onClose).not.toHaveBeenCalled();
  expect(onReturn).not.toHaveBeenCalled();
  // An apparent A→B→A return cannot silently requalify a retired reading visit.
  view.rerender(<Harness snapshot={before} sourceCurrent onReturn={onReturn} onClose={onClose} />);
  expect(scope.getByTestId("read-manuscript-stale").textContent).toContain("no longer confirmed current");
  expect(scope.getAllByTestId("read-manuscript-prose").map(item => item.textContent)).toEqual([SAVED, DRAFT]);
  view.rerender(<Harness snapshot={after} sourceCurrent onReturn={onReturn} onClose={onClose} />);

  testing.fireEvent.click(scope.getByRole("button", { name: "Close" }));
  await testing.waitFor(() => expect(body.queryByRole("dialog", { name: "Read manuscript" })).toBeNull());
  await testing.waitFor(() => expect(document.activeElement === opener).toBe(true));
  testing.fireEvent.click(opener);
  dialog = await body.findByRole("dialog", { name: "Read manuscript" });
  scope = testing.within(dialog);
  expect(scope.getAllByTestId("read-manuscript-prose").map(item => item.textContent)).toEqual([SAVED, "Later synthetic draft."]);
  expect(scope.queryByTestId("read-manuscript-stale")).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onReturn).toHaveBeenCalledTimes(1);

  view.rerender(<Harness snapshot={after} sourceCurrent={false} onReturn={onReturn} onClose={onClose} />);
  expect(scope.getByTestId("read-manuscript-stale").textContent).toContain("no longer confirmed current");
  expect(scope.getAllByTestId("read-manuscript-prose").map(item => item.textContent)).toEqual([SAVED, "Later synthetic draft."]);
});

test("missing, mutable or inconsistent chapter snapshots refuse prose but keep the dialog exit", async () => {
  const valid = frozenSnapshot();
  const mutable = { ...valid };
  const mutableChapter = Object.freeze({ ...valid, chapters: Object.freeze([{ ...valid.chapters[0]! }]) });
  const missingActive = Object.freeze({ ...valid, initialChapterId: "another-chapter" });
  const duplicate = Object.freeze({ ...valid, chapters: Object.freeze([valid.chapters[0]!, valid.chapters[0]!]) });
  const sparseChapters = Object.freeze(Array<ReadManuscriptChapter>(1));
  const sparse = Object.freeze({ ...valid, chapters: sparseChapters });
  let getterReads = 0;
  const accessor = Object.freeze(Object.defineProperty({ ...valid }, "bookTitle", {
    enumerable: true, get() { getterReads++; throw new Error("invalid snapshot getter"); }
  }));
  for (const snapshot of [null, mutable, mutableChapter, missingActive, duplicate, sparse, accessor]) {
    const onReturn = mock(() => {});
    const onClose = mock(() => {});
    const view = testing.render(<Harness snapshot={snapshot} onReturn={onReturn} onClose={onClose} />);
    const body = testing.within(document.body);
    const opener = view.getByRole("button", { name: "Open reader from tools" });
    opener.focus();
    testing.fireEvent.click(opener);
    const dialog = await body.findByRole("dialog", { name: "Read manuscript" });
    const scope = testing.within(dialog);
    expect(scope.getByTestId("read-manuscript-unavailable").textContent).toContain("snapshot is not available");
    expect(scope.queryByTestId("read-manuscript-prose")).toBeNull();
    testing.fireEvent.click(scope.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(body.queryByRole("dialog", { name: "Read manuscript" })).toBeNull());
    await testing.waitFor(() => expect(document.activeElement === opener).toBe(true));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onReturn).toHaveBeenCalledTimes(1);
    view.unmount();
  }
  expect(getterReads).toBe(0);
});

test("an initially unconfirmed source refuses prose until a new explicit qualified open", async () => {
  const snapshot = frozenSnapshot();
  const onReturn = mock(() => {});
  const onClose = mock(() => {});
  const view = testing.render(<Harness snapshot={snapshot} sourceCurrent={false} onReturn={onReturn} onClose={onClose} />);
  const body = testing.within(document.body);
  const opener = view.getByRole("button", { name: "Open reader from tools" });
  opener.focus();
  testing.fireEvent.click(opener);
  let dialog = await body.findByRole("dialog", { name: "Read manuscript" });
  let scope = testing.within(dialog);
  expect(scope.getByTestId("read-manuscript-unavailable").textContent).toContain("snapshot is not available");
  expect(scope.queryByTestId("read-manuscript-prose")).toBeNull();
  view.rerender(<Harness snapshot={snapshot} sourceCurrent onReturn={onReturn} onClose={onClose} />);
  expect(scope.queryByTestId("read-manuscript-prose")).toBeNull();
  testing.fireEvent.click(scope.getByRole("button", { name: "Close" }));
  await testing.waitFor(() => expect(body.queryByRole("dialog", { name: "Read manuscript" })).toBeNull());
  await testing.waitFor(() => expect(document.activeElement === opener).toBe(true));
  testing.fireEvent.click(opener);
  dialog = await body.findByRole("dialog", { name: "Read manuscript" });
  scope = testing.within(dialog);
  expect(scope.getAllByTestId("read-manuscript-prose").map(item => item.textContent)).toEqual([SAVED, DRAFT]);
  expect(scope.queryByTestId("read-manuscript-stale")).toBeNull();
});
