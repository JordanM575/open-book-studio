/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { normalizeBody } from "@ai-book-studio/core/markdown";
import type { Chapter, ChapterConflict } from "@ai-book-studio/core/schema";
import type { EditorHandle, SaveStatus } from "@ai-book-studio/app/components/ManuscriptEditor";
import type { InlineEditor } from "../../../packages/app/src/components/inline-editor/editor";
import type { InlineSource } from "../../../packages/app/src/components/inline-editor/contracts";

let testing!: typeof import("@testing-library/react/pure");
let ManuscriptEditor!: typeof import("@ai-book-studio/app/components/ManuscriptEditor").ManuscriptEditor;

beforeAll(async () => {
  testing = await mountDom();
  ({ ManuscriptEditor } = await import("@ai-book-studio/app/components/ManuscriptEditor"));
});
afterAll(async () => {
  await unmountDom();
});
afterEach(() => testing.cleanup());

const BOOK = "book_mount001";
const CHAPTER_ID = "ch_mount001";
const STAMP = "2026-11-07T12:00:00Z";
const LATER = "2026-11-07T12:01:00Z";
const PASSAGE = "The gulls came back at noon.";
const SECOND = "Mara waited by the door.";
const BODY = `The lamp was out.\n${SECOND}\n${PASSAGE}\n`;

let CHAPTER: Chapter;
let RAW: string;
let HASH: string;

beforeAll(async () => {
  const { normalizeBody, serializeChapter } = await import("@ai-book-studio/core/markdown");
  const body = normalizeBody(BODY);
  RAW = serializeChapter(
    {
      id: CHAPTER_ID,
      title: "One",
      order: 1,
      arc: "middle",
      purpose: "",
      synopsis: "",
      notes: "",
      isPrologue: false,
      color: null,
      version: 3,
      createdAt: "2026-10-25T12:00:00.000Z",
      updatedAt: "2026-10-25T12:00:00.000Z"
    },
    body
  );
  HASH = await sha256(new TextEncoder().encode(RAW));
  CHAPTER = {
    id: CHAPTER_ID,
    title: "One",
    order: 1,
    arc: "middle",
    purpose: "",
    synopsis: "",
    notes: "",
    isPrologue: false,
    color: null,
    version: 3,
    createdAt: "2026-10-25T12:00:00.000Z",
    updatedAt: "2026-10-25T12:00:00.000Z",
    content: body,
    path: "0001-one.md",
    wordCount: 9,
    hash: HASH
  };
});

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function studioWithSave(
  reply: ((input: { content: string }) => unknown) | undefined = (input) => ({
    ok: true,
    data: {
      status: "saved",
      chapter: { ...CHAPTER, content: input.content, version: CHAPTER.version + 1, hash: "b".repeat(64) }
    }
  })
) {
  const save = mock(async (input: { bookId: string; chapterId: string; content: string; baseVersion: number; baseHash: string }) =>
    reply(input)
  );
  const updateMeta = mock(async () => ({ ok: true, data: { status: "saved", chapter: CHAPTER } }));
  const setDraft = mock(async () => ({ ok: true, data: null }));
  const clear = mock(async () => ({ ok: true, data: null }));
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    chapters: { save, updateMeta },
    drafts: { set: setDraft, clear, onFlushRequest: () => () => {} }
  };
  return { save, updateMeta, setDraft, clear };
}

function canonicalSave({ content }: { content: string }) {
  return {
    ok: true,
    data: {
      status: "saved",
      chapter: { ...CHAPTER, content: normalizeBody(content), version: CHAPTER.version + 1, hash: "b".repeat(64) }
    }
  };
}

interface Mounted {
  ref: React.RefObject<EditorHandle | null>;
  surface(): HTMLElement;
  editor(): InlineEditor;
  save: ReturnType<typeof studioWithSave>["save"];
  setDraft: ReturnType<typeof studioWithSave>["setDraft"];
  rerender: (extra: Record<string, unknown>) => void;
  statuses: SaveStatus[];
}

function mount(
  extra: Record<string, unknown> = {},
  reply?: (input: { content: string }) => unknown,
  container?: HTMLElement
): Mounted {
  const studio = studioWithSave(reply);
  let editor: InlineEditor | null = null;
  const ref = React.createRef<EditorHandle>();
  const statuses: SaveStatus[] = [];
  const element = (props: Record<string, unknown>) =>
    React.createElement(ManuscriptEditor, {
      ref,
      bookId: BOOK,
      chapter: CHAPTER,
      ordinal: 1,
      onSaved: () => {},
      onStatus: (status: SaveStatus) => statuses.push(status),
      onEditorReady: (next: InlineEditor | null) => {
        editor = next;
      },
      ...props
    });
  const rendered = testing.render(element(extra), container ? { container } : undefined);
  const surface = () => testing.within(document.body).getByTestId("manuscript-text");
  return {
    ref,
    surface,
    editor: () => {
      if (!editor) throw new Error("the mounted editor never became ready");
      return editor;
    },
    save: studio.save,
    setDraft: studio.setDraft,
    rerender: (next: Record<string, unknown>) => rendered.rerender(element(next)),
    statuses
  };
}

function mountedHandle(mounted: Mounted): EditorHandle {
  const handle = mounted.ref.current;
  if (!handle) throw new Error("the editor handle is not available");
  return handle;
}

function editorText(): string {
  return (testing.within(document.body).getByTestId("manuscript-text") as HTMLElement & { value: string }).value;
}

function type(text: string): void {
  testing.fireEvent.change(testing.within(document.body).getByTestId("manuscript-text"), { target: { value: text } });
}

/** A synthetic, isolated review request; the real shared verifier checks it, no provider runs. */
async function reviewRequest(snapshot: InlineSource) {
  const { captureChapterSource } = await import("@ai-book-studio/core/review/sources");
  const { buildReviewEnvelope, reviewToolNameSchema } = await import("@ai-book-studio/core/review/envelope");
  const { builtinReaderProfile } = await import("@ai-book-studio/core/review/profiles");
  const saved = { bookId: BOOK, chapterId: CHAPTER_ID, version: CHAPTER.version, hash: HASH, body: CHAPTER.content };
  const source = captureChapterSource({
    sourceId: "source-1",
    saved,
    bookTitle: "Synthetic book",
    title: CHAPTER.title,
    position: 1,
    capturedAt: STAMP,
    ranges: [{ start: 0, end: CHAPTER.content.length }]
  });
  const profile = await builtinReaderProfile("alpha");
  const envelope = await buildReviewEnvelope({
    contractVersion: 1,
    kind: "reader-review",
    requestId: "request-1",
    capturedAt: STAMP,
    destination: {
      connectionId: "connection-1",
      provider: "Synthetic provider",
      model: "synthetic/model",
      endpointIdentity: "endpoint-revision-1"
    },
    environment: {
      hostId: "synthetic-host",
      hostSupported: true,
      connectionAvailable: true,
      modelSupported: true,
      capabilityRevision: "capability-1",
      estimatedCostUsd: null,
      priceAsOf: null,
      catalogContextTokens: null,
      catalogAsOf: null,
      contextFit: "unknown"
    },
    books: [
      {
        bookId: BOOK,
        title: "Synthetic book",
        consentSatisfied: true,
        consentRevision: "consent-1",
        termsRevision: "terms-1",
        enabledTools: [...reviewToolNameSchema.options]
      }
    ],
    prompt: "Review the selected passage.",
    profile,
    priorFeedback: [],
    sources: [source]
  });
  const identity = { bookId: BOOK, chapterId: CHAPTER_ID, version: CHAPTER.version, hash: HASH };
  const citation = (start: number, end: number, quote: string) => ({
    kind: "chapter" as const,
    sourceId: "source-1",
    identity,
    start,
    end,
    quote
  });
  const gulls = CHAPTER.content.indexOf(PASSAGE);
  const mara = CHAPTER.content.indexOf(SECOND);
  const finding = (findingId: string, category: string, start: number, quote: string) => ({
    findingId,
    category,
    readerId: "reader-alpha",
    readerVersion: 1,
    runId: "request-1",
    interpretation: "A synthetic subjective observation.",
    claim: "observation",
    evidence: [citation(start, start + quote.length, quote)]
  });
  const output = JSON.stringify({
    runId: "request-1",
    readerId: "reader-alpha",
    readerVersion: 1,
    findings: [
      finding("finding-1", "clarity", gulls, PASSAGE),
      finding("finding-2", "character-motivation", mara, SECOND)
    ]
  });
  return {
    envelope,
    raw: { text: RAW, bytes: new TextEncoder().encode(RAW) },
    scope: [{ start: 0, end: CHAPTER.content.length }],
    expected: {
      libraryId: snapshot.libraryId,
      bookId: snapshot.bookId,
      chapterId: snapshot.chapterId,
      viewGeneration: snapshot.viewGeneration,
      sourceEpoch: snapshot.sourceEpoch,
      version: snapshot.version,
      rawHash: snapshot.rawHash,
      savedBody: snapshot.savedBody,
      clean: true,
      pending: false,
      available: true
    },
    output,
    startedAt: STAMP,
    completedAt: LATER
  };
}

describe("mounted editor surface", () => {
  test("replaces the textarea with one plain-text editor and keeps the smoke hooks", () => {
    mount();
    const body = testing.within(document.body);
    expect(body.getByTestId("manuscript-editor")).toBeTruthy();
    const surface = body.getByTestId("manuscript-text");
    expect(surface.tagName).toBe("DIV");
    expect(surface.getAttribute("contenteditable")).toBe("true");
    expect(surface.getAttribute("aria-label")).toBe("Chapter text");
    expect(document.querySelectorAll(".cm-editor")).toHaveLength(1);
    expect(document.querySelector("textarea")).toBeNull();
    expect(editorText()).toBe(CHAPTER.content);
    expect(body.getByTestId("manuscript-editor").textContent).toContain("3 lines");
  });

  test("typing takes the existing debounce, draft and save path, and plain Enter adds one line break", async () => {
    const mounted = mount();
    const surface = mounted.surface();
    type(`${CHAPTER.content}Mara counted the gulls.\n`);
    expect(editorText()).toContain("Mara counted the gulls.");
    expect(mounted.statuses.at(-1)?.kind).toBe("dirty");
    expect(mounted.save).not.toHaveBeenCalled();

    await testing.waitFor(() => expect(mounted.setDraft).toHaveBeenCalledTimes(1), { timeout: 1000 });
    await testing.waitFor(() => expect(mounted.save).toHaveBeenCalledTimes(1), { timeout: 2500 });
    expect(mounted.save).toHaveBeenCalledWith({
      bookId: BOOK,
      chapterId: CHAPTER_ID,
      content: `${CHAPTER.content}Mara counted the gulls.\n`,
      baseVersion: CHAPTER.version,
      baseHash: HASH
    });

    const atEnd = editorText().length;
    (surface as HTMLElement & { selectionStart: number; selectionEnd: number }).selectionStart = atEnd;
    (surface as HTMLElement & { selectionStart: number; selectionEnd: number }).selectionEnd = atEnd;
    testing.fireEvent.keyDown(surface, { key: "Enter" });
    await testing.act(async () => {});
    expect(editorText()).toContain("Mara counted the gulls.\n\n");
  });

  test("paste normalizes and dictation inserts at the caret through the same change owner", async () => {
    const mounted = mount();
    const surface = mounted.surface();
    (surface as HTMLElement & { selectionStart: number; selectionEnd: number }).selectionStart = CHAPTER.content.length;
    (surface as HTMLElement & { selectionStart: number; selectionEnd: number }).selectionEnd = CHAPTER.content.length;
    testing.fireEvent.paste(surface, {
      clipboardData: { getData: () => "“Quoted.”\r\nline  \r\n\r\n\r\nend" }
    });
    expect(editorText()).toBe(`${CHAPTER.content}"Quoted."\nline  \n\nend`);

    const editor = mounted.editor();
    const inserted = editor.getSnapshot().body.length;
    expect(editor.insertDictation("spoken words", editor.getSnapshot().revision)).toBe(true);
    expect(editor.getSnapshot().body).toBe(`${CHAPTER.content}"Quoted."\nline  \n\nend spoken words`);
    expect(editor.getSnapshot().body.length).toBeGreaterThan(inserted);
    expect(editor.getSnapshot().selection).toEqual({
      anchor: editor.getSnapshot().body.length,
      head: editor.getSnapshot().body.length
    });
  });

  test("local dictation idle reader retires when its actual mounted microphone leaves the manuscript owner", () => {
    const mounted = mount();
    const handle = mountedHandle(mounted);
    const scope = testing.within(document.body);
    const mic = scope.getByRole("button", { name: "Start dictation" });
    expect(handle.readLocalDictationIdle?.()).toBe(true);
    const parent = mic.parentNode;
    if (!parent) throw new Error("missing actual microphone parent");
    const sibling = mic.nextSibling;
    document.body.append(mic);
    expect(handle.readLocalDictationIdle?.()).toBe(false);
    parent.insertBefore(mic, sibling);
    expect(handle.readLocalDictationIdle?.()).toBe(false);
    expect(mounted.save).not.toHaveBeenCalled();
    testing.cleanup();
    expect(handle.readLocalDictationIdle?.()).toBe(false);
    const next = mount();
    expect(mountedHandle(next).readLocalDictationIdle?.()).toBe(true);
    expect(handle.readLocalDictationIdle?.()).toBe(false);
  });

  test("header microphone fences new Start and stale Space to its current editor-owned native target", async () => {
    const workspace = document.createElement("div");
    workspace.dataset.testid = "workspace-view";
    const header = document.createElement("header");
    header.dataset.testid = "workspace-header";
    const rail = document.createElement("span");
    rail.dataset.testid = "workspace-voice-rail";
    const target = document.createElement("span");
    target.dataset.testid = "workspace-dictation-target";
    rail.append(target);
    header.append(rail);
    const container = document.createElement("div");
    workspace.append(header, container);
    document.body.append(workspace);
    try {
      const mounted = mount({ dictationHeaderTarget: target }, undefined, container);
      const handle = mountedHandle(mounted);
      const mic = testing.within(target).getByRole("button", { name: "Start dictation" });
      const surface = mounted.surface();
      expect(mic.parentElement).toBe(target);
      expect(workspace.querySelectorAll('button[aria-label="Start dictation"]').length).toBe(1);
      expect(handle.readLocalDictationIdle?.()).toBe(true);
      mounted.rerender({ dictationHeaderTarget: target });
      expect(testing.within(target).getByRole("button", { name: "Start dictation" })).toBe(mic);
      expect(mounted.surface()).toBe(surface);
      expect(handle.readLocalDictationIdle?.()).toBe(true);
      const settings = mock(async () => ({ ok: false, error: { message: "Synthetic local refusal." } }));
      Object.assign(window.studio, { voice: { settings } });
      // An actual modal can hide the sibling native microphone from accessibility
      // while the current local registration remains idle. The phase read is not
      // exposure or authority: a real attempted Start must still refuse.
      workspace.setAttribute("aria-hidden", "true");
      expect(handle.readLocalDictationLifecycleIdle?.()).toBe(true);
      expect(handle.readLocalDictationIdle?.()).toBe(false);
      await testing.act(async () => { testing.fireEvent.click(mic); });
      expect(settings).not.toHaveBeenCalled();
      workspace.setAttribute("inert", "");
      expect(handle.readLocalDictationLifecycleIdle?.()).toBe(false);
      workspace.removeAttribute("inert");
      workspace.removeAttribute("aria-hidden");
      expect(handle.readLocalDictationIdle?.()).toBe(true);
      // A pending Space began on the old physical button. Replacing the target
      // must retire that gesture even if the browser did not deliver blur.
      testing.fireEvent.keyDown(mic, { key: " ", repeat: false });
      const nextTarget = document.createElement("span");
      nextTarget.dataset.testid = "workspace-dictation-target";
      rail.replaceChild(nextTarget, target);
      mounted.rerender({ dictationHeaderTarget: nextTarget });
      const nextMic = testing.within(nextTarget).getByRole("button", { name: "Start dictation" });
      const current = mountedHandle(mounted);
      expect(nextMic === mic).toBe(false);
      expect(handle.readLocalDictationIdle?.()).toBe(false);
      expect(handle.readLocalDictationLifecycleIdle?.()).toBe(false);
      expect(current.readLocalDictationIdle?.()).toBe(true);
      expect(current.readLocalDictationLifecycleIdle?.()).toBe(true);
      const staleRelease = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
      testing.fireEvent(nextMic, staleRelease);
      expect(staleRelease.defaultPrevented).toBe(true);
      expect(settings).not.toHaveBeenCalled();
      // A fresh ordinary activation reaches the actual local refusal boundary,
      // not a provider or a permission prompt.
      await testing.act(async () => { testing.fireEvent.click(nextMic); });
      expect(settings).toHaveBeenCalledTimes(1);
      expect(testing.within(container).getByRole("alert").textContent).toBe("Synthetic local refusal.");
      expect(current.readLocalDictationIdle?.()).toBe(true);
      // Do not pre-read idle: the attempted new Start itself must detect the
      // relocated target, retire its registration, and refuse the restored ABA.
      document.body.append(nextTarget);
      await testing.act(async () => { testing.fireEvent.click(nextMic); });
      expect(settings).toHaveBeenCalledTimes(1);
      expect(current.readLocalDictationIdle?.()).toBe(false);
      expect(current.readLocalDictationLifecycleIdle?.()).toBe(false);
      rail.append(nextTarget);
      await testing.act(async () => { testing.fireEvent.click(nextMic); });
      expect(settings).toHaveBeenCalledTimes(1);
      expect(current.readLocalDictationIdle?.()).toBe(false);
      // Reuse the original physical A target after B. The old A and B handles
      // must never read or retire the fresh A registration (same element, new visit).
      rail.replaceChild(target, nextTarget);
      mounted.rerender({ dictationHeaderTarget: target });
      const freshMic = testing.within(target).getByRole("button", { name: "Start dictation" });
      const fresh = mountedHandle(mounted);
      expect(freshMic === mic || freshMic === nextMic).toBe(false);
      expect(handle.readLocalDictationIdle?.()).toBe(false);
      expect(current.readLocalDictationIdle?.()).toBe(false);
      expect(fresh.readLocalDictationIdle?.()).toBe(true);
      await testing.act(async () => { testing.fireEvent.click(mic); testing.fireEvent.click(nextMic); });
      expect(settings).toHaveBeenCalledTimes(1);
      expect(fresh.readLocalDictationIdle?.()).toBe(true);
      await testing.act(async () => { testing.fireEvent.click(freshMic); });
      expect(settings).toHaveBeenCalledTimes(2);
      expect(mounted.surface()).toBe(surface);
      expect(mounted.save).not.toHaveBeenCalled();
    } finally {
      testing.cleanup();
      workspace.remove();
    }
  });

  test("short header counts stay with their actual editor Workspace and preserve inline controls", async () => {
    const workspace = document.createElement("div");
    workspace.dataset.testid = "workspace-view";
    const header = document.createElement("header");
    header.dataset.testid = "workspace-header";
    const group = document.createElement("section");
    group.dataset.testid = "workspace-chapter-summary";
    group.setAttribute("aria-label", "Saved book total: 3 chapters · 6 words");
    const countsTarget = document.createElement("p");
    countsTarget.dataset.testid = "workspace-chapter-counts-target";
    group.append(countsTarget);
    const rail = document.createElement("span");
    rail.dataset.testid = "workspace-voice-rail";
    const micTarget = document.createElement("span");
    micTarget.dataset.testid = "workspace-dictation-target";
    rail.append(micTarget);
    header.append(group, rail);
    const container = document.createElement("div");
    workspace.append(header, container);
    const otherWorkspace = document.createElement("div"), otherHeader = document.createElement("header");
    otherWorkspace.dataset.testid = "workspace-view";
    otherHeader.dataset.testid = "workspace-header";
    otherWorkspace.append(otherHeader);
    const ownerHost = document.createElement("div");
    ownerHost.append(workspace);
    document.body.append(ownerHost, otherWorkspace);
    const owner = { dictationHeaderTarget: micTarget, chapterCountsHeaderTarget: countsTarget };
    const pending = Promise.withResolvers<{ ok: false; error: { message: string } }>();
    const refusal = { ok: false as const, error: { message: "Synthetic local refusal." } };
    try {
      const mounted = mount(owner, undefined, container);
      const scope = testing.within(container), editor = mounted.editor(), surface = mounted.surface();
      const mic = testing.within(micTarget).getByRole("button", { name: "Start dictation" });
      const meta = scope.getByTestId("manuscript-editor").querySelector(".manuscript-meta");
      if (!meta) throw new Error("Expected actual metadata owner.");
      await testing.waitFor(() => expect(countsTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
      expect(countsTarget.childNodes.length).toBe(1);
      expect(countsTarget.firstChild?.nodeType).toBe(Node.TEXT_NODE);
      expect(scope.queryByTestId("manuscript-chapter-counts")).toBeNull();
      expect(scope.getByTestId("manuscript-line-count").classList.contains("sr-only")).toBe(true);
      expect(meta.classList.contains("manuscript-meta--counts-portaled")).toBe(true);
      expect(meta.querySelector(".manuscript-voice-inline-visible")).toBeNull();
      // A visibility attribute on the exact ancestor outside Workspace must
      // retire the header presentation, then restore it without remounting.
      await testing.act(async () => { ownerHost.setAttribute("aria-hidden", "true"); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(countsTarget.textContent).toBe("");
      expect(meta.classList.contains("manuscript-meta--counts-portaled")).toBe(false);
      await testing.act(async () => { ownerHost.removeAttribute("aria-hidden"); });
      await testing.waitFor(() => expect(countsTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
      expect(scope.queryByTestId("manuscript-chapter-counts")).toBeNull();
      expect(mounted.surface()).toBe(surface);
      expect(testing.within(micTarget).getByRole("button", { name: "Start dictation" })).toBe(mic);
      await testing.act(async () => { expect(editor.setSelection({ anchor: 0, head: 2 })).toBe(true); });
      expect(meta.querySelector(".manuscript-replace-control")).toBeNull();
      expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
      await testing.act(async () => { expect(editor.setSelection({ anchor: 0, head: 0 })).toBe(true); });
      expect(meta.querySelector(".manuscript-replace-control")).toBeNull();

      // Hold the real local settings check only; never reach any microphone or provider.
      const settings = mock(() => pending.promise);
      Object.assign(window.studio, { voice: { settings } });
      await testing.act(async () => { testing.fireEvent.click(mic); });
      await testing.waitFor(() => expect(meta.querySelector(".manuscript-voice-inline-visible")).toBeTruthy());
      expect(scope.getByText("Requesting microphone access…")).toBeTruthy();
      expect(settings).toHaveBeenCalledTimes(1);
      await testing.act(async () => { pending.resolve(refusal); });
      await testing.waitFor(() => expect(meta.querySelector(".manuscript-voice-inline-visible")).toBeNull());

      // Moving both targets together cannot make a foreign header own this live count.
      await testing.act(async () => { otherHeader.append(group, rail); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(countsTarget.textContent).toBe("");
      expect(meta.classList.contains("manuscript-meta--counts-portaled")).toBe(false);
      await testing.act(async () => { header.append(group, rail); });
      await testing.waitFor(() => expect(countsTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
      await testing.act(async () => { group.remove(); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(countsTarget.textContent).toBe("");
      await testing.act(async () => { header.insertBefore(group, rail); });
      await testing.waitFor(() => expect(countsTarget.textContent).toMatch(/^Chapter 1 · \d+ words?$/));
      mounted.rerender({ dictationHeaderTarget: micTarget, chapterCountsHeaderTarget: null });
      expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy();
      expect(countsTarget.textContent).toBe("");
      expect(mounted.surface()).toBe(surface);
      expect(testing.within(micTarget).getByRole("button", { name: "Start dictation" })).toBe(mic);
      expect(mounted.save).not.toHaveBeenCalled();
    } finally {
      pending.resolve(refusal);
      testing.cleanup();
      ownerHost.remove();
      otherWorkspace.remove();
    }
  });

  async function runUltrashortCountFit(width: number, height: number) {
    // Synthetic browser geometry on the actual mounted Workspace/editor owner.
    // The visible ordinary bottom nav remains present during every probe.
    const root = document.createElement("div"), workspace = document.createElement("div");
    root.id = "root";
    workspace.dataset.testid = "workspace-view";
    const header = document.createElement("header"), group = document.createElement("section");
    header.dataset.testid = "workspace-header";
    group.dataset.testid = "workspace-chapter-summary";
    group.className = "workspace-ultrashort-counts-probe";
    group.setAttribute("aria-label", "Saved book total: 3 chapters · 6 words");
    const target = document.createElement("p"), fallback = document.createElement("p");
    target.dataset.testid = "workspace-chapter-counts-target";
    fallback.dataset.testid = "workspace-chapter-summary-fallback";
    fallback.textContent = "3 chapters · 6 words";
    group.append(target, fallback);
    const rail = document.createElement("span"), micTarget = document.createElement("span");
    rail.dataset.testid = "workspace-voice-rail";
    micTarget.dataset.testid = "workspace-dictation-target";
    rail.append(micTarget);
    header.append(group, rail);
    const container = document.createElement("div"), nav = document.createElement("nav");
    nav.setAttribute("aria-label", "Workspace actions");
    for (const label of ["Chapters", "Search", "Agent", "More"]) {
      const button = document.createElement("button");
      button.textContent = label;
      nav.append(button);
    }
    workspace.append(header, container, nav);
    root.append(workspace);
    document.body.append(root);
    const foreign = document.createElement("button");
    foreign.textContent = "Foreign";
    const restore: Array<() => void> = [];
    function override(object: object, key: PropertyKey, value: PropertyDescriptor) {
      const descriptor = Object.getOwnPropertyDescriptor(object, key);
      Object.defineProperty(object, key, { configurable: true, ...value });
      restore.push(() => { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); });
    }
    let clipped = false, covered = false;
    const rect = (node: HTMLElement): DOMRect => {
      if (node === target || node === group || node === fallback) return new DOMRect(64, 30, clipped ? 50 : width - 236, 16);
      if (node === header) return new DOMRect(0, 0, width, 56);
      if (node === micTarget || node === rail || node.parentElement === micTarget) return new DOMRect(width - 164, 6, 44, 44);
      if (node === nav) return new DOMRect(0, height - 63, width, 63);
      return new DOMRect(0, 0, width, height);
    };
    const style = window.getComputedStyle.bind(window);
    const createRange = document.createRange.bind(document);
    const owner = { dictationHeaderTarget: micTarget, chapterCountsHeaderTarget: target, requireChapterCountsHeaderFit: true };
    try {
      override(window, "innerWidth", { value: width });
      override(window, "innerHeight", { value: height });
      override(window, "visualViewport", { value: { width, height, scale: 1, offsetLeft: 0, offsetTop: 0,
        addEventListener: () => {}, removeEventListener: () => {} } });
      override(window, "ResizeObserver", { value: class { observe() {} disconnect() {} } });
      override(window, "getComputedStyle", { value: (node: Element) => {
        const current = style(node);
        if (node !== target && node !== group && node !== header && node !== workspace && node !== root &&
            node !== document.body && node !== document.documentElement) return current;
        // The model explicitly supplies the ordinary visible, untransformed clip chain.
        return new Proxy(current, { get(object, key) {
          if (key === "display") return "block";
          if (key === "visibility") return "visible";
          if (key === "opacity") return "1";
          if (["transform", "scale", "rotate", "translate", "clipPath", "maskImage"].includes(String(key))) return "none";
          if (["paddingLeft", "paddingRight", "paddingTop", "paddingBottom"].includes(String(key))) return "0px";
          if (key === "overflowX" || key === "overflowY") return node === target ? "hidden" : "visible";
          const value = Reflect.get(object, key, object);
          return typeof value === "function" ? value.bind(object) : value;
        } });
      } });
      for (const node of [target, group, header, workspace, root, document.body, document.documentElement]) {
        override(node, "getBoundingClientRect", { value: () => rect(node) });
        override(node, "clientWidth", { get: () => rect(node).width });
        override(node, "clientHeight", { get: () => rect(node).height });
        override(node, "clientLeft", { value: 0 });
        override(node, "clientTop", { value: 0 });
      }
      // This actual document-level control overlaps only a tiny top corner of
      // the live glyph; the modeled text hit samples still reach the target.
      override(foreign, "getBoundingClientRect", { value: () => new DOMRect(63.5, 30.5, 1, 1) });
      override(foreign, "getClientRects", { value: () => [foreign.getBoundingClientRect()] });
      override(document, "elementFromPoint", { value: () => covered ? nav.firstElementChild : target });
      override(document, "createRange", { value: () => {
        const range = createRange(), original = range.getClientRects?.bind(range);
        Object.defineProperty(range, "getClientRects", { configurable: true, value: () =>
          range.commonAncestorContainer === target || target.contains(range.commonAncestorContainer) ?
            [new DOMRect(64, 31, 100, 14)] : original?.() ?? [] });
        return range;
      } });
      const mounted = mount(owner, undefined, container), scope = testing.within(container);
      const surface = mounted.surface(), mic = testing.within(micTarget).getByRole("button", { name: "Start dictation" });
      const navButtons = [...nav.querySelectorAll("button")];
      await testing.waitFor(() => expect(scope.queryByTestId("manuscript-chapter-counts") === null).toBe(true));
      expect(target.textContent).toMatch(/^Chapter 1 · \d+ words?$/);
      expect(target.childNodes.length).toBe(1);
      expect(group.getAttribute("aria-label")).toBe("Saved book total: 3 chapters · 6 words");
      // Physical clipping and covering both restore inline counts and empty the
      // candidate, so the original visible saved aggregate can return.
      clipped = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(target.textContent).toBe("");
      expect(fallback.textContent).toBe("3 chapters · 6 words");
      clipped = false;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(scope.queryByTestId("manuscript-chapter-counts") === null).toBe(true));
      covered = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(target.textContent).toBe("");
      covered = false;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(scope.queryByTestId("manuscript-chapter-counts") === null).toBe(true));
      // Post-positive body-portaled obstacle, outside the header and with no
      // resize event: the current projected receipt must retire on its own.
      await testing.act(async () => { document.body.append(foreign); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(target.textContent).toBe("");
      expect(foreign.isConnected).toBe(true);
      foreign.remove();
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(scope.queryByTestId("manuscript-chapter-counts") === null).toBe(true));
      await testing.act(async () => { root.setAttribute("aria-hidden", "true"); });
      await testing.waitFor(() => expect(scope.getByTestId("manuscript-chapter-counts")).toBeTruthy());
      expect(target.textContent).toBe("");
      await testing.act(async () => { root.removeAttribute("aria-hidden"); });
      await testing.waitFor(() => expect(scope.queryByTestId("manuscript-chapter-counts") === null).toBe(true));
      expect(mounted.surface()).toBe(surface);
      expect(testing.within(micTarget).getByRole("button", { name: "Start dictation" })).toBe(mic);
      expect(nav.isConnected && navButtons.every((button, index) => nav.children[index] === button)).toBe(true);
      expect(mounted.save).not.toHaveBeenCalled();
    } finally {
      try { testing.cleanup(); } finally {
        for (const reset of restore.reverse()) reset();
        foreign.remove();
        root.remove();
      }
    }
  }

  test("provisional header trial proves retained ordinary targets and complete current header geometry without route authority", async () => {
    const { checkedProvisionalHeaderTrial } = await import("../../../packages/app/src/lib/provisional-header-trial");
    for (const [width, height] of [[480, 280], [568, 260]] as const) {
      const root = document.createElement("div"), workspace = document.createElement("div"), header = document.createElement("header");
      const nav = document.createElement("nav"), meta = document.createElement("div");
      root.id = "root";
      workspace.dataset.testid = "workspace-view";
      header.dataset.testid = "workspace-header";
      nav.setAttribute("aria-label", "Workspace actions");
      meta.className = "manuscript-meta manuscript-meta--counts-portaled";
      meta.setAttribute("data-ultrashort-count-fit", "qualified");
      const makeButton = (id: string, label: string) => {
        const button = document.createElement("button");
        button.dataset.testid = id;
        button.setAttribute("aria-label", label);
        return button;
      };
      const back = makeButton("trial-back", "Back to library");
      const launcher = makeButton("mobile-workspace-header-trial", "Preview workspace menu");
      launcher.setAttribute("aria-haspopup", "dialog");
      const micTarget = document.createElement("span"), slot = document.createElement("span");
      micTarget.dataset.testid = "workspace-dictation-target";
      slot.dataset.testid = "workspace-ambient-avatar-slot";
      const mic = makeButton("trial-mic", "Start dictation");
      micTarget.append(mic);
      const anchor = document.createElement("div"), portal = document.createElement("div");
      anchor.dataset.testid = "ambient-panel";
      anchor.dataset.ambientPresentation = "floating-avatar";
      anchor.hidden = true;
      portal.dataset.testid = "ambient-idle-avatar-portal";
      const avatar = makeButton("floating-voice-avatar-open", "Hands-free");
      portal.append(avatar);
      const title = document.createElement("h1"), group = document.createElement("section");
      title.textContent = "A synthetic title";
      group.dataset.testid = "workspace-chapter-summary";
      group.className = "workspace-ultrashort-counts-probe";
      group.setAttribute("aria-label", "Saved book total: 3 chapters · 6 words");
      const count = document.createElement("p"), fallback = document.createElement("p");
      count.dataset.testid = "workspace-chapter-counts-target";
      count.textContent = "Chapter 1 · 6 words";
      fallback.dataset.testid = "workspace-chapter-summary-fallback";
      fallback.textContent = "3 chapters · 6 words";
      group.append(count, fallback);
      const save = document.createElement("span"), saveText = document.createElement("span");
      save.dataset.testid = "save-status";
      save.setAttribute("role", "status");
      save.setAttribute("aria-label", "Saved");
      saveText.textContent = "Saved";
      save.append(document.createElement("span"), saveText);
      const navTargets = ["Chapters", "Search", "Agent", "More"].map(label => {
        const button = makeButton("mobile-" + label.toLowerCase(), label);
        button.textContent = label;
        return button;
      });
      nav.append(...navTargets);
      header.append(back, title, group, launcher, micTarget, slot, save);
      workspace.append(header, meta, anchor, nav);
      root.append(workspace);
      document.body.append(root, portal);
      const foreign = makeButton("trial-foreign", "Foreign control");
      const restore: Array<() => void> = [];
      function override(object: object, key: PropertyKey, value: PropertyDescriptor) {
        const descriptor = Object.getOwnPropertyDescriptor(object, key);
        Object.defineProperty(object, key, { configurable: true, ...value });
        restore.push(() => { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); });
      }
      let truncate = false, longTitle = false, clipSave = false, transformed = false;
      let scrollTitle = false, clipSaveBorder = false, preserveWhitespace = false;
      const boxes = new Map<HTMLElement, DOMRect>([
        [root, new DOMRect(0, 0, width, height)], [workspace, new DOMRect(0, 0, width, height)],
        [document.body, new DOMRect(0, 0, width, height)], [document.documentElement, new DOMRect(0, 0, width, height)],
        [header, new DOMRect(0, 0, width, 56)], [nav, new DOMRect(12, height - 63, width - 24, 59)],
        [back, new DOMRect(12, 6, 44, 44)], [launcher, new DOMRect(width - 220, 6, 44, 44)],
        [micTarget, new DOMRect(width - 164, 6, 44, 44)], [mic, new DOMRect(width - 164, 6, 44, 44)],
        [slot, new DOMRect(width - 116, 2, 52, 52)], [avatar, new DOMRect(width - 112, 6, 44, 44)],
        [portal, new DOMRect(width - 112, 6, 44, 44)], [title, new DOMRect(64, 6, width - 296, 22)],
        [group, new DOMRect(64, 30, width - 296, 16)], [count, new DOMRect(64, 30, width - 296, 16)],
        [save, new DOMRect(width - 56, 17, 48, 22)], [saveText, new DOMRect(width - 46, 21, 34, 14)],
        [foreign, new DOMRect(width - 219.5, 6.5, 1, 1)]
      ]);
      for (const [i, button] of navTargets.entries())
        boxes.set(button, new DOMRect(16 + i * ((width - 32) / 4), height - 56, (width - 44) / 4, 44));
      const rect = (node: HTMLElement) => node.isConnected ? boxes.get(node) ?? new DOMRect() : new DOMRect();
      const style = window.getComputedStyle.bind(window), makeRange = document.createRange.bind(document);
      try {
        override(window, "innerWidth", { value: width });
        override(window, "innerHeight", { value: height });
        override(window, "visualViewport", { value: { width, height, scale: 1, offsetLeft: 0, offsetTop: 0 } });
        override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return rect(this); } });
        override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
          const b = rect(this);
          return b.width > 0 && b.height > 0 ? [b] : [];
        } });
        override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) {
          return this === saveText && clipSave ? 20 : this === header && clipSaveBorder ? width - 10 : rect(this).width;
        } });
        override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return rect(this).height; } });
        override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
        override(HTMLElement.prototype, "clientTop", { get: () => 0 });
        override(window, "getComputedStyle", { value: (node: Element) => {
          const actual = style(node);
          return new Proxy(actual, { get(object, key) {
            if (key === "display") return node === fallback || node === anchor ? "none" : "block";
            if (key === "visibility") return "visible";
            if (key === "opacity") return "1";
            if (key === "scale" && transformed && node === header) return "1.05";
            if (["transform", "scale", "rotate", "translate", "clipPath", "maskImage"].includes(String(key))) return "none";
            if (["paddingLeft", "paddingRight", "paddingTop", "paddingBottom"].includes(String(key))) return "0px";
            if (key === "overflow" || key === "overflowX" || key === "overflowY") {
              if (node === title && scrollTitle) return "auto";
              return node === title || node === count || node === saveText || node === header && clipSaveBorder ? "hidden" : "visible";
            }
            if (key === "whiteSpace") return node === nav && preserveWhitespace ? "pre-wrap" : node === title && truncate ? "nowrap" : "normal";
            if (key === "getPropertyValue" && node === nav) return (name: string) => name === "white-space-collapse" ? preserveWhitespace ? "preserve" : "collapse" : actual.getPropertyValue(name);
            if (key === "textOverflow") return node === title && truncate ? "ellipsis" : "clip";
            const value = Reflect.get(object, key, object);
            return typeof value === "function" ? value.bind(object) : value;
          } });
        } });
        override(document, "createRange", { value: () => {
          const range = makeRange(), original = range.getClientRects?.bind(range);
          Object.defineProperty(range, "getClientRects", { configurable: true, value: () => {
            const ancestor = range.commonAncestorContainer;
            if (title.contains(ancestor)) return [new DOMRect(64, 8, range.endOffset === 1 && range.startContainer === title.firstChild ? 8 : longTitle ? width : 140, 18)];
            if (count.contains(ancestor)) return [new DOMRect(64, 31, 100, 14)];
            if (saveText.contains(ancestor)) return [rect(saveText)];
            return original?.() ?? [];
          } });
          return range;
        } });
        override(document, "elementFromPoint", { value: (x: number, y: number) =>
          [foreign, avatar, launcher, back, mic, saveText, title, count, ...navTargets].find(node => {
            const b = rect(node);
            return b.width > 0 && b.height > 0 && x >= b.left && x < b.right && y >= b.top && y < b.bottom;
          }) ?? root });
        const current = { workspace, header, launcher, nav, navTargets, back, mic, avatar, anchor, title, titleText: "A synthetic title",
          count, countText: "Chapter 1 · 6 words", aggregateText: "Saved book total: 3 chapters · 6 words",
          save, saveText, saveLabel: "Saved", saveTextValue: "Saved" };
        expect(checkedProvisionalHeaderTrial(current)).toBe(true);
        longTitle = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        truncate = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(true);
        scrollTitle = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        scrollTitle = false;
        clipSaveBorder = true;
        // The Save text remains in the client box, but the full status does not.
        expect(rect(saveText).right <= rect(header).left + header.clientWidth).toBe(true);
        expect(rect(save).right > rect(header).left + header.clientWidth).toBe(true);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        clipSaveBorder = false;
        clipSave = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        clipSave = false;
        transformed = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        transformed = false;
        expect(checkedProvisionalHeaderTrial({ ...current, countText: "Chapter 1 · 7 words" })).toBe(false);
        document.body.append(foreign);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        foreign.remove();
        launcher.disabled = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        launcher.disabled = false;
        const replacement = launcher.cloneNode(true);
        header.replaceChild(replacement, launcher);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        header.replaceChild(launcher, replacement);
        const prior = navTargets[0]!;
        const other = prior.cloneNode(true);
        nav.replaceChild(other, prior);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        nav.replaceChild(prior, other);
        nav.append(prior);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        nav.prepend(prior);
        const extra = document.createElement("span");
        nav.append(extra);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        extra.remove();
        const visibleText = document.createTextNode("Unexpected navigation text");
        nav.append(visibleText);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        visibleText.remove();
        const nonbreaking = document.createTextNode("\u00a0");
        nav.append(nonbreaking);
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        nonbreaking.remove();
        const whitespace = document.createTextNode(" \t\n\r\f");
        const comment = document.createComment("fixture");
        nav.append(whitespace, comment);
        expect(checkedProvisionalHeaderTrial(current)).toBe(true);
        preserveWhitespace = true;
        expect(checkedProvisionalHeaderTrial(current)).toBe(false);
        preserveWhitespace = false;
        whitespace.remove();
        comment.remove();
        expect(checkedProvisionalHeaderTrial(current)).toBe(true);
        expect(navTargets.every((button, i) => nav.children[i] === button)).toBe(true);
      } finally {
        try { for (const reset of restore.reverse()) reset(); } finally { foreign.remove(); portal.remove(); root.remove(); }
      }
    }
  });

  test("ultrashort 480x280 live count only replaces inline after actual header fit", async () => {
    await runUltrashortCountFit(480, 280);
  });
  test("ultrashort 568x260 live count only replaces inline after actual header fit", async () => {
    await runUltrashortCountFit(568, 260);
  });

  test("opens explicit dictation selection options without a static pill or remounting the mic or editor", async () => {
    const mounted = mount();
    const scope = testing.within(document.body);
    const settings = mock(async () => ({ ok: false, error: { message: "Synthetic ordinary dictation refusal." } }));
    const connections = mock(async () => ({ ok: true, data: [] }));
    const transcribe = mock(async () => ({ ok: false, error: { message: "Unexpected transcription." } }));
    Object.assign(window.studio, { voice: { settings, connections, transcribe } });
    const editor = mounted.editor();
    const surface = mounted.surface();
    const mic = scope.getByRole("button", { name: "Start dictation" });
    const counts = scope.getByTestId("manuscript-chapter-counts");
    const lineCount = scope.getByTestId("manuscript-line-count");
    const meta = counts.closest(".manuscript-meta");
    const page = meta?.closest(".manuscript-page");
    const title = scope.getByRole("textbox", { name: "Chapter title" });
    expect(counts.textContent).toContain("Chapter 1");
    expect(counts.textContent).toContain("15 words");
    expect(lineCount.textContent?.trim()).toBe("3 lines");
    expect(lineCount.classList.contains("sr-only")).toBe(true);
    expect(lineCount.classList.contains("min-[700px]:not-sr-only")).toBe(true);
    expect(meta?.contains(mic)).toBe(true);
    expect(mic.classList.contains("size-11")).toBe(true);
    expect(meta?.classList.contains("mb-1")).toBe(true);
    expect(meta?.classList.contains("min-[700px]:mb-2")).toBe(true);
    expect(page?.classList.contains("pt-3")).toBe(true);
    expect(page?.querySelector(".manuscript-body")?.classList.contains("mt-3")).toBe(true);
    expect(meta?.parentElement === page && title.parentElement === page).toBe(true);
    const start = CHAPTER.content.indexOf(PASSAGE);
    const selected = { anchor: start, head: start + PASSAGE.length };
    const collapsed = { anchor: start, head: start };
    const menu = () => scope.getByRole("dialog", { name: "Dictation options" });
    const action = () => testing.within(menu()).getByTestId("dictation-selection-action");
    const closed = async () => {
      await testing.waitFor(() => expect(scope.queryByTestId("dictation-selection-menu")).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === mic).toBe(true));
    };
    const open = async (key = "ContextMenu", shiftKey = false) => {
      mic.focus();
      testing.fireEvent.keyDown(mic, { key, shiftKey });
      await scope.findByRole("dialog", { name: "Dictation options" });
    };
    expect(scope.queryByRole("button", { name: "Replace selection" })).toBeNull();
    testing.fireEvent.keyDown(mic, { key: "ContextMenu" });
    expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
    await testing.act(async () => { expect(editor.setSelection(selected)).toBe(true); });
    expect(scope.queryByRole("button", { name: "Replace selection" })).toBeNull();
    expect(meta?.querySelector(".manuscript-replace-control")).toBeNull();
    expect(scope.getByRole("button", { name: "Start dictation" })).toBe(mic);

    await open("F10", true);
    expect(action().textContent).toBe("Replace selected words with next dictation");
    expect(action().classList.contains("min-h-11")).toBe(true);
    // The captured option may not silently arm a newer selection.
    await testing.act(async () => { expect(editor.setSelection(collapsed)).toBe(true); });
    testing.fireEvent.click(action());
    await closed();
    expect(mic.hasAttribute("data-dictation-replace-armed")).toBe(false);
    expect(scope.getByRole("alert").textContent).toBe("The manuscript or selection changed. Select the passage and try again.");

    await testing.act(async () => { expect(editor.setSelection(selected)).toBe(true); });
    await open();
    testing.fireEvent.click(action());
    await closed();
    expect(mic.getAttribute("data-dictation-replace-armed")).toBe("true");
    await testing.act(async () => { expect(editor.setSelection(collapsed)).toBe(true); });
    expect(mic.getAttribute("data-dictation-replace-armed")).toBe("true");
    await open();
    expect(action().textContent).toBe("Cancel selected-word replacement");
    testing.fireEvent.click(action());
    await closed();
    expect(mic.hasAttribute("data-dictation-replace-armed")).toBe(false);
    expect(scope.queryByRole("button", { name: "Replace selection" })).toBeNull();

    // Same actual primary touch on the microphone, not the platform text selection.
    await testing.act(async () => { expect(editor.setSelection(selected)).toBe(true); });
    const touch = (type: string, at: number, clientX = 8) => {
      const event = new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: 43, isPrimary: true, button: 0, clientX, clientY: 8 });
      Object.defineProperty(event, "timeStamp", { value: at });
      testing.fireEvent(mic, event);
    };
    const nativeContext = (at: number) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: at });
      testing.fireEvent(mic, event);
      expect(event.defaultPrevented).toBe(true);
      expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
    };
    touch("pointerdown", 100);
    nativeContext(650);
    touch("pointerup", 700);
    await scope.findByRole("dialog", { name: "Dictation options" });
    expect(action().textContent).toBe("Replace selected words with next dictation");
    expect(mic.hasAttribute("data-dictation-replace-armed")).toBe(false);
    const duplicateContext = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    testing.fireEvent(mic, duplicateContext);
    expect(duplicateContext.defaultPrevented).toBe(true);
    expect(scope.getAllByRole("dialog", { name: "Dictation options" })).toHaveLength(1);
    // A touch follow-on click is not an ordinary Start.
    const follow = new MouseEvent("click", { bubbles: true, detail: 1 });
    Object.defineProperty(follow, "timeStamp", { value: 701 });
    testing.fireEvent(mic, follow);
    expect(scope.getByRole("button", { name: "Start dictation" })).toBe(mic);
    testing.fireEvent.click(testing.within(menu()).getByRole("button", { name: "Close" }));
    await closed();

    expect(editor.getSnapshot().selection).toEqual(selected);
    const releaseContextHold = Promise.withResolvers<void>();
    const heldContext = mountedHandle(mounted).hold(() => releaseContextHold.promise);
    try {
      expect(editor.getSnapshot().held).toBe(true);
      touch("pointerdown", 1100);
      nativeContext(1650);
      touch("pointerup", 1700);
      expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
      const refusedFollow = new MouseEvent("click", { bubbles: true, detail: 1 });
      Object.defineProperty(refusedFollow, "timeStamp", { value: 1701 });
      testing.fireEvent(mic, refusedFollow);
      expect(mic.hasAttribute("data-dictation-replace-armed")).toBe(false);
      expect(scope.getByRole("button", { name: "Start dictation" })).toBe(mic);
      expect(scope.getByRole("alert").textContent).toBe("The manuscript or selection changed. Select the passage and try again.");
    } finally { releaseContextHold.resolve(); await heldContext; }

    const expectNoContextStart = (at: number) => {
      const event = new MouseEvent("click", { bubbles: true, detail: 1 });
      Object.defineProperty(event, "timeStamp", { value: at });
      testing.fireEvent(mic, event);
      expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
      expect(mic.hasAttribute("data-dictation-replace-armed")).toBe(false);
      expect(scope.getByRole("button", { name: "Start dictation" })).toBe(mic);
    };
    touch("pointerdown", 2100);
    nativeContext(2650);
    touch("pointermove", 2660, 25);
    touch("pointerup", 2700, 25);
    expectNoContextStart(2701);
    touch("pointerdown", 3100);
    touch("pointercancel", 3650);
    nativeContext(3660);
    expectNoContextStart(3700);
    touch("pointerdown", 4100);
    nativeContext(4650);
    testing.fireEvent.blur(mic);
    touch("pointerup", 4700);
    expectNoContextStart(4701);
    // A genuinely new keyboard action clears the retired touch receipt.
    await open();
    expect(action().textContent).toBe("Replace selected words with next dictation");
    testing.fireEvent.click(testing.within(menu()).getByRole("button", { name: "Close" }));
    await closed();
    const rightClick = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    testing.fireEvent.pointerDown(mic, { pointerType: "mouse", isPrimary: true, button: 2 });
    testing.fireEvent(mic, rightClick);
    expect(rightClick.defaultPrevented).toBe(true);
    await scope.findByRole("dialog", { name: "Dictation options" });
    testing.fireEvent.click(testing.within(menu()).getByRole("button", { name: "Close" }));
    await closed();
    expect(settings).not.toHaveBeenCalled();
    expect(connections).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();

    // Happy DOM does not synthesize all native activation clicks; deliver one click per
    // ordinary short-touch, Space-release and Enter sequence to the same actual button.
    const ordinaryClick = async (at: number, detail: number, expectedCalls: number) => {
      const event = new MouseEvent("click", { bubbles: true, detail });
      Object.defineProperty(event, "timeStamp", { value: at });
      await testing.act(async () => { testing.fireEvent(mic, event); });
      await testing.waitFor(() => expect(settings).toHaveBeenCalledTimes(expectedCalls));
      await testing.waitFor(() => expect(scope.getByRole("alert").textContent).toBe("Synthetic ordinary dictation refusal."));
      expect(scope.getByRole("button", { name: "Start dictation" })).toBe(mic);
      expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
    };
    touch("pointerdown", 5100);
    touch("pointerup", 5200);
    await ordinaryClick(5201, 1, 1);
    mic.focus();
    testing.fireEvent.keyDown(mic, { key: " " });
    testing.fireEvent.keyUp(mic, { key: " " });
    await ordinaryClick(5300, 0, 2);
    testing.fireEvent.keyDown(mic, { key: "Enter" });
    await ordinaryClick(5400, 0, 3);
    testing.fireEvent.keyUp(mic, { key: "Enter" });
    expect(connections).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();

    expect(mounted.editor()).toBe(editor);
    expect(mounted.surface()).toBe(surface);
    expect(scope.getByRole("button", { name: "Start dictation" })).toBe(mic);
    expect(editor.getSnapshot().body).toBe(CHAPTER.content);
    expect(mounted.statuses.map(({ kind }) => kind)).toEqual(["saved"]);
    expect(mounted.setDraft).not.toHaveBeenCalled();
    expect(mounted.save).not.toHaveBeenCalled();
  });

  test("secondary and cancelled native microphone gestures make no dictation attempt", async () => {
    const { VoiceButton } = await import("@ai-book-studio/app/components/VoiceButton");
    studioWithSave();
    const settings = mock(async () => ({ ok: false, error: { message: "Synthetic local readiness refusal." } }));
    const connections = mock(async () => ({ ok: true, data: [] }));
    const transcribe = mock(async () => ({ ok: false, error: { message: "Unexpected transcription." } }));
    Object.assign(window.studio, { voice: { settings, connections, transcribe } });
    const onAttempt = mock(() => {});
    const onText = mock((_text: string) => {});
    const onError = mock((_error: Error) => {});
    const apply = mock(() => true);
    let available = true;
    testing.render(<VoiceButton selectionOptionAvailable readSelectionOption={() => available ? { kind: "arm", apply } : null}
      onAttempt={onAttempt} onText={onText} onError={onError} />);
    const scope = testing.within(document.body);
    const mic = scope.getByRole("button", { name: "Start dictation" });
    await testing.waitFor(() => expect(mic.getAttribute("title")).toBe("Synthetic local readiness refusal."));
    expect(settings).toHaveBeenCalledTimes(1); // Initial readiness only.
    const eventAt = (event: Event, at: number) => {
      Object.defineProperty(event, "timeStamp", { value: at });
      testing.fireEvent(mic, event);
    };
    const touch = (type: string, at: number, x = 8) => eventAt(new PointerEvent(type, {
      bubbles: true, pointerType: "touch", pointerId: 41, isPrimary: true, button: 0, clientX: x, clientY: 8
    }), at);
    const context = (at: number) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      eventAt(event, at);
      expect(event.defaultPrevented).toBe(true);
      expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
    };
    const follow = (at: number) => eventAt(new MouseEvent("click", { bubbles: true, detail: 1 }), at);
    const noAttempt = () => {
      expect(onAttempt).not.toHaveBeenCalled();
      expect(settings).toHaveBeenCalledTimes(1);
      expect(connections).not.toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
      expect(onText).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    };
    touch("pointerdown", 100); context(650); touch("pointerup", 700); follow(701);
    await scope.findByRole("dialog", { name: "Dictation options" });
    noAttempt();
    testing.fireEvent.click(testing.within(scope.getByTestId("dictation-selection-menu")).getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(scope.queryByTestId("dictation-selection-menu")).toBeNull());
    available = false;
    touch("pointerdown", 1100); context(1650); touch("pointerup", 1700); follow(1701);
    expect(onError).toHaveBeenCalledTimes(1);
    noAttempt();
    available = true;
    touch("pointerdown", 2100); context(2650); touch("pointermove", 2660, 25); touch("pointerup", 2700, 25); follow(2701);
    noAttempt();
    touch("pointerdown", 3100); touch("pointercancel", 3650); context(3660); follow(3700);
    noAttempt();
    touch("pointerdown", 4100); context(4650); testing.fireEvent.blur(mic); touch("pointerup", 4700); follow(4701);
    noAttempt();
    expect(scope.queryByTestId("dictation-selection-menu")).toBeNull();
  });

  test("ordinary and untrusted focus outside a contextual microphone menu still dismisses without dictation", async () => {
    const { VoiceButton } = await import("@ai-book-studio/app/components/VoiceButton");
    studioWithSave();
    const settings = mock(async () => ({ ok: false, error: { message: "Synthetic focus refusal." } }));
    const connections = mock(async () => ({ ok: true, data: [] }));
    const transcribe = mock(async () => ({ ok: false, error: { message: "Unexpected transcription." } }));
    Object.assign(window.studio, { voice: { settings, connections, transcribe } });
    const onAttempt = mock(() => {}), onText = mock((_text: string) => {}), onError = mock((_error: Error) => {});
    const apply = mock(() => true);
    testing.render(<>
      <VoiceButton selectionOptionAvailable readSelectionOption={() => ({ kind: "arm", apply })}
        onAttempt={onAttempt} onText={onText} onError={onError} />
      <button type="button" aria-label="Start dictation" data-testid="foreign-microphone">Foreign opener</button>
      <button type="button" data-testid="ordinary-outside">Outside</button>
    </>);
    const scope = testing.within(document.body);
    const foreign = scope.getByTestId("foreign-microphone");
    const mic = scope.getAllByRole("button", { name: "Start dictation" }).find(button => button !== foreign);
    if (!mic) throw new Error("Missing current synthetic microphone");
    const outside = scope.getByTestId("ordinary-outside");
    await testing.waitFor(() => expect(mic.getAttribute("title")).toBe("Synthetic focus refusal."));
    const menu = () => scope.queryByTestId("dictation-selection-menu");
    const open = async (gesture: "keyboard" | "touch") => {
      await testing.act(async () => { mic.focus(); });
      if (gesture === "keyboard") testing.fireEvent.keyDown(mic, { key: "ContextMenu" });
      else {
        // Happy DOM cannot attest trusted hardware input. This exercises the
        // real mounted refusal of the exemption; the trusted positive remains
        // the existing actual browser long-hold capture.
        for (const [type, at] of [["pointerdown", 100], ["pointerup", 750]] as const) {
          const event = new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: 61, isPrimary: true,
            button: 0, clientX: 8, clientY: 8 });
          Object.defineProperty(event, "timeStamp", { value: at });
          expect(event.isTrusted === true).toBe(false);
          testing.fireEvent(mic, event);
        }
      }
      const current = await scope.findByRole("dialog", { name: "Dictation options" });
      const close = testing.within(current).getByRole("button", { name: "Close" });
      await testing.act(async () => { close.focus(); });
      expect(document.activeElement === close).toBe(true);
      return close;
    };
    const closed = async (scenario: "untrusted-touch-focus" | "keyboard-focus" | "foreign-touch-focus" | "ordinary-outside-click" | "escape") => {
      await testing.waitFor(() => expect(menu() === null ? scenario + "-closed" : scenario + "-open").toBe(scenario + "-closed"), { onTimeout: error => error });
      expect(scope.getAllByRole("button", { name: "Start dictation" }).includes(mic)).toBe(true);
      expect(onAttempt).not.toHaveBeenCalled();
      expect(settings).toHaveBeenCalledTimes(1);
      expect(connections).not.toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
      expect(onText).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    };
    await open("touch");
    await testing.act(async () => { mic.focus(); }); // Untrusted release cannot borrow the native return.
    await closed("untrusted-touch-focus");

    await open("keyboard");
    await testing.act(async () => { mic.focus(); }); // No touch receipt for an ordinary keyboard context.
    await closed("keyboard-focus");

    await open("touch");
    await testing.act(async () => { foreign.focus(); }); // Same accessible name, different physical owner.
    await closed("foreign-touch-focus");
    expect(document.activeElement === foreign).toBe(true);

    await open("keyboard");
    await testing.act(async () => {
      // Radix Dialog defers a primary outside pointerdown until its click
      // and deliberately ignores intervening outside focus. Complete one
      // ordinary mouse gesture on the same physical outside control.
      testing.fireEvent.pointerDown(outside, { pointerType: "mouse", button: 0, isPrimary: true });
      outside.focus();
      expect(document.activeElement === outside).toBe(true);
      testing.fireEvent.pointerUp(outside, { pointerType: "mouse", button: 0, isPrimary: true });
      testing.fireEvent.click(outside, { button: 0 });
    });
    await closed("ordinary-outside-click");
    expect(document.activeElement === outside).toBe(true);

    const close = await open("keyboard");
    testing.fireEvent.keyDown(close, { key: "Escape" });
    await closed("escape");
  });

  test("committed microphone lifecycle retires contextual gestures only on actual phase, disabled or portal transitions", async () => {
    const { VoiceButton } = await import("@ai-book-studio/app/components/VoiceButton");
    studioWithSave();
    const pending = Promise.withResolvers<{ ok: false; error: { message: string } }>();
    const refusal = { ok: false as const, error: { message: "Synthetic lifecycle refusal." } };
    let settingsReads = 0;
    const settings = mock(async () => {
      settingsReads++;
      return settingsReads === 1 ? refusal : pending.promise;
    });
    const connections = mock(async () => ({ ok: true, data: [] }));
    const transcribe = mock(async () => ({ ok: false, error: { message: "Unexpected transcription." } }));
    Object.assign(window.studio, { voice: { settings, connections, transcribe } });
    const onAttempt = mock(() => {});
    const onError = mock((_error: Error) => {});
    const onText = mock((_text: string) => {});
    const apply = mock(() => true);
    const readSelectionOption = () => ({ kind: "arm" as const, apply });
    const canStartPortaled = () => true;
    const first = document.createElement("div"), second = document.createElement("div");
    document.body.append(first, second);
    const element = (target: HTMLElement, disabled = false) => <VoiceButton
      selectionOptionAvailable readSelectionOption={readSelectionOption} buttonPortalTarget={target}
      canStartPortaled={canStartPortaled} disabled={disabled} onAttempt={onAttempt} onError={onError} onText={onText} />;
    const view = testing.render(element(first));
    const scope = testing.within(document.body);
    const mic = () => scope.getByRole("button", { name: "Start dictation" });
    const menu = () => scope.queryByTestId("dictation-selection-menu");
    const open = async (button: HTMLElement) => {
      button.focus();
      testing.fireEvent.keyDown(button, { key: "ContextMenu" });
      return scope.findByRole("dialog", { name: "Dictation options" });
    };
    const touch = (button: HTMLElement, type: string, at: number) => {
      const event = new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: 45, isPrimary: true, button: 0, clientX: 8, clientY: 8 });
      Object.defineProperty(event, "timeStamp", { value: at });
      testing.fireEvent(button, event);
    };
    const follow = (button: HTMLElement, at: number) => {
      const event = new MouseEvent("click", { bubbles: true, detail: 1 });
      Object.defineProperty(event, "timeStamp", { value: at });
      testing.fireEvent(button, event);
    };
    const noProvider = () => {
      expect(connections).not.toHaveBeenCalled();
      expect(transcribe).not.toHaveBeenCalled();
      expect(onText).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    };
    try {
      const original = mic();
      await testing.waitFor(() => expect(original.getAttribute("title")).toBe("Synthetic lifecycle refusal."));
      const initialMenu = await open(original);
      view.rerender(element(first));
      expect(menu()).toBe(initialMenu);
      expect(mic()).toBe(original);

      view.rerender(element(first, true));
      await testing.waitFor(() => expect(menu()).toBeNull());
      expect(original).toHaveProperty("disabled", true);
      view.rerender(element(first));
      expect(mic()).toBe(original);
      touch(original, "pointerdown", 100);
      view.rerender(element(first, true));
      view.rerender(element(first));
      touch(original, "pointerup", 700);
      follow(original, 701);
      expect(menu()).toBeNull();
      expect(onAttempt).not.toHaveBeenCalled();
      expect(settings).toHaveBeenCalledTimes(1);
      noProvider();

      // A completed secondary hold may be followed by a transient disable before its compatibility click.
      touch(original, "pointerdown", 800);
      touch(original, "pointerup", 1400);
      await scope.findByRole("dialog", { name: "Dictation options" });
      view.rerender(element(first, true));
      await testing.waitFor(() => expect(menu()).toBeNull());
      view.rerender(element(first));
      expect(mic()).toBe(original);
      follow(original, 1401);
      expect(onAttempt).not.toHaveBeenCalled();
      expect(settings).toHaveBeenCalledTimes(1);
      noProvider();

      await open(original);
      view.rerender(element(second));
      await testing.waitFor(() => expect(menu()).toBeNull());
      const moved = mic();
      expect(original.isConnected).toBe(false);
      expect(moved.parentElement).toBe(second);
      touch(moved, "pointerdown", 1500);
      view.rerender(element(first));
      const returned = mic();
      expect(returned.parentElement).toBe(first);
      expect(moved.isConnected).toBe(false);
      touch(returned, "pointerup", 2100);
      expect(menu()).toBeNull();
      expect(onAttempt).not.toHaveBeenCalled();
      expect(settings).toHaveBeenCalledTimes(1);

      // A fresh deliberate ordinary short touch retires all old receipts and starts once.
      touch(returned, "pointerdown", 2200);
      touch(returned, "pointerup", 2300);
      await testing.act(async () => { follow(returned, 2301); });
      await testing.waitFor(() => expect(returned.getAttribute("aria-disabled")).toBe("true"));
      expect(onAttempt).toHaveBeenCalledTimes(1);
      expect(settings).toHaveBeenCalledTimes(2);
      touch(returned, "pointerdown", 2400);
      testing.fireEvent.keyDown(returned, { key: "ContextMenu" });
      expect(menu()).toBeNull();
      await testing.act(async () => { pending.resolve(refusal); });
      await testing.waitFor(() => expect(returned.getAttribute("aria-disabled")).toBeNull());
      touch(returned, "pointerup", 3000);
      follow(returned, 3001);
      expect(menu()).toBeNull();
      expect(mic()).toBe(returned);
      expect(onAttempt).toHaveBeenCalledTimes(1);
      expect(settings).toHaveBeenCalledTimes(2);
      noProvider();
      await open(returned);
      expect(menu()).not.toBeNull();
    } finally {
      pending.resolve(refusal);
      view.unmount();
      first.remove();
      second.remove();
    }
  });

  test("each fast dictation refusal updates the same alert even when the wording repeats", async () => {
    const mounted = mount();
    const scope = testing.within(document.body);
    const mic = scope.getByRole("button", { name: "Start dictation" });
    const alert = scope.getByRole("alert");
    expect(alert.textContent).toBe("");
    const settings = mock(async () => ({ ok: false, error: { message: "Voice is unavailable in this fixture." } }));
    Object.assign(window.studio, { voice: { settings } });
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(alert, { childList: true, subtree: true });
    try {
      await testing.act(async () => { testing.fireEvent.click(mic); });
      const first = alert.firstChild;
      expect(first?.textContent).toBe("Voice is unavailable in this fixture.");
      await testing.act(async () => { testing.fireEvent.click(mic); });
      expect(scope.getByRole("alert")).toBe(alert);
      expect(alert.firstChild).not.toBe(first);
      expect(alert.firstChild?.textContent).toBe(first?.textContent);
      await testing.waitFor(() => {
        expect(mutations.some(({ addedNodes }) => Array.from(addedNodes).some((node) => node === alert.firstChild))).toBe(true);
      });
      expect(settings).toHaveBeenCalledTimes(2);
      expect(mounted.statuses.map(({ kind }) => kind)).toEqual(["saved"]);
      expect(mounted.save).not.toHaveBeenCalled();
      expect(mounted.setDraft).not.toHaveBeenCalled();
    } finally {
      observer.disconnect();
    }
  });

  test("a matching armed dictation reports the held editor and replaces the range once writable", async () => {
    const mounted = mount();
    const scope = testing.within(document.body);
    const editor = mounted.editor();
    const handle = mountedHandle(mounted);
    const initialStatus = handle.getStatus();
    const start = CHAPTER.content.indexOf(PASSAGE);
    const selection = { anchor: start, head: start + PASSAGE.length };
    const transcript = "Fresh verse.\n\nAnother line.";
    const transcribe = mock(async () => ({
      ok: true, data: { status: "success", transcript: { text: transcript }, receipt: null }
    }));
    Object.assign(window.studio, { voice: {
      settings: async () => ({ ok: true, data: {
        transcription: { connectionId: "conn_meta000001", model: "muse-voice-transcribe-1.0" }
      } }),
      connections: async () => ({ ok: true, data: [{ id: "conn_meta000001", provider: "meta" }] }),
      transcribe
    } });
    const mediaDescriptors = [
      [navigator, "mediaDevices"], [globalThis, "MediaRecorder"], [globalThis, "AudioContext"]
    ] as const;
    const originals = mediaDescriptors.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
    class Recorder extends EventTarget {
      static isTypeSupported() { return true; }
      state = "inactive";
      mimeType = "audio/webm";
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        const data = new Blob([new Uint8Array([1])]);
        this.dispatchEvent(Object.assign(new Event("dataavailable"), { data }));
        this.dispatchEvent(new Event("stop"));
      }
    }
    class Decoder {
      async decodeAudioData() {
        return { numberOfChannels: 1, length: 2, sampleRate: 16_000, getChannelData: () => new Float32Array([0.1, 0.2]) };
      }
      async close() {}
    }
    const replacements = [{ getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) }, Recorder, Decoder];
    const release = Promise.withResolvers<void>();
    const releaseStale = Promise.withResolvers<void>();
    let holding: Promise<void> | null = null;
    const arm = async () => {
      await testing.act(async () => { expect(editor.setSelection(selection)).toBe(true); });
      const button = scope.getByRole("button", { name: "Start dictation" });
      testing.fireEvent.keyDown(button, { key: "ContextMenu" });
      const option = await scope.findByRole("button", { name: "Replace selected words with next dictation" });
      testing.fireEvent.click(option);
      await testing.waitFor(() => expect(scope.queryByTestId("dictation-selection-menu")).toBeNull());
      expect(button.getAttribute("data-dictation-replace-armed")).toBe("true");
      return button;
    };
    const dictate = async (touchStop = false) => {
      await testing.act(async () => { testing.fireEvent.click(scope.getByRole("button", { name: "Start dictation" })); });
      const stop = scope.getByRole("button", { name: "Stop dictation" });
      if (touchStop) {
        for (const [type, at] of [["pointerdown", 100], ["pointerup", 750]] as const) {
          const event = new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: 62, isPrimary: true,
            button: 0, clientX: 8, clientY: 8 });
          Object.defineProperty(event, "timeStamp", { value: at });
          testing.fireEvent(stop, event);
        }
        expect(scope.queryByTestId("dictation-selection-menu") === null).toBe(true);
        expect(scope.getByRole("button", { name: "Stop dictation" }) === stop).toBe(true);
      }
      await testing.act(async () => { testing.fireEvent.click(stop); });
      await testing.waitFor(() => expect(scope.getByRole("button", { name: "Start dictation" })).toBeTruthy());
    };
    try {
      mediaDescriptors.forEach(([target, key], index) => {
        Object.defineProperty(target, key, { configurable: true, value: replacements[index] });
      });
      const microphone = await arm();
      const beforeHold = editor.getSnapshot();
      holding = handle.hold(() => release.promise);
      const armed = editor.getSnapshot();
      expect(armed.held).toBe(true);
      expect(armed.revision).toBeGreaterThan(beforeHold.revision);
      expect(armed.sourceEpoch).toBe(beforeHold.sourceEpoch);
      expect(armed.viewGeneration).toBe(beforeHold.viewGeneration);
      expect(armed.body).toBe(beforeHold.body);
      expect(armed.selection).toEqual(selection);
      await dictate(true);
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(editor.getSnapshot()).toMatchObject({ held: true, revision: armed.revision, selection });
      expect(microphone.hasAttribute("data-dictation-replace-armed")).toBe(false);
      expect(scope.getByRole("alert").textContent).toBe(
        "The transcript could not be inserted while the editor is busy. Dictate again when it is ready."
      );

      release.resolve();
      await holding;
      expect(editorText()).toBe(CHAPTER.content);
      expect(handle.getStatus()).toBe(initialStatus);
      expect(mounted.statuses).toEqual([initialStatus]);
      expect(mounted.setDraft).not.toHaveBeenCalled();
      expect(mounted.save).not.toHaveBeenCalled();

      // A held editor with a genuinely different range is still stale, not a
      // matching busy selection. Neither refusal can write or retain the arm.
      await arm();
      holding = handle.hold(() => releaseStale.promise);
      const moved = { anchor: selection.head, head: selection.head };
      await testing.act(async () => { expect(editor.setSelection(moved)).toBe(true); });
      expect(editor.getSnapshot()).toMatchObject({ held: true, selection: moved });
      await dictate();
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(microphone.hasAttribute("data-dictation-replace-armed")).toBe(false);
      expect(scope.getByRole("alert").textContent).toBe("The manuscript or selection changed. Select the passage and dictate again.");
      expect(editorText()).toBe(CHAPTER.content);
      expect(mounted.setDraft).not.toHaveBeenCalled();
      expect(mounted.save).not.toHaveBeenCalled();
      releaseStale.resolve();
      await holding;

      await arm();
      expect(editor.getSnapshot().held).toBe(false);
      await dictate();
      expect(transcribe).toHaveBeenCalledTimes(3);
      const expected = CHAPTER.content.slice(0, selection.anchor) + transcript + CHAPTER.content.slice(selection.head);
      expect(editorText()).toBe(expected);
      expect(scope.getByRole("alert").textContent).toBe("");
      expect((await handle.flush()).kind).toBe("saved");
      expect(mounted.save).toHaveBeenCalledWith({
        bookId: BOOK, chapterId: CHAPTER_ID, content: expected, baseVersion: CHAPTER.version, baseHash: HASH
      });
    } finally {
      release.resolve();
      releaseStale.resolve();
      await holding;
      mediaDescriptors.forEach(([target, key], index) => {
        const original = originals[index];
        if (original) Object.defineProperty(target, key, original);
        else Reflect.deleteProperty(target, key);
      });
    }
  });

  test("undo, redo and save commands delegate to the wrapper's one owner", async () => {
    const mounted = mount();
    const surface = mounted.surface();
    type(`${CHAPTER.content}Mara counted the gulls.\n`);
    expect(editorText()).toContain("Mara counted the gulls.");

    testing.fireEvent.keyDown(surface, { key: "z", metaKey: true });
    expect(editorText()).toBe(CHAPTER.content);
    testing.fireEvent.keyDown(surface, { key: "z", metaKey: true, shiftKey: true });
    expect(editorText()).toContain("Mara counted the gulls.");

    testing.fireEvent.keyDown(surface, { key: "s", metaKey: true });
    await testing.act(async () => {});
    expect(mounted.save).toHaveBeenCalledTimes(1);
  });

  test("composition and hold refuse programmatic replacement while typed words still land", async () => {
    const mounted = mount();
    const surface = mounted.surface();
    const editor = mounted.editor();

    testing.fireEvent.compositionStart(surface);
    expect(editor.getSnapshot().composing).toBe(true);
    expect(editor.replaceText("must not replace", editor.getSnapshot().revision)).toBe(false);
    expect(editorText()).toBe(CHAPTER.content);
    testing.fireEvent.compositionEnd(surface, { data: "" });
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(editor.getSnapshot().composing).toBe(false);

    await mountedHandle(mounted).hold(async () => {
      expect(editor.getSnapshot().held).toBe(true);
      expect(editor.replaceText("controlled during hold", editor.getSnapshot().revision)).toBe(false);
      // Typing is not a controlled replacement: the author's words still land during a move.
      type(`${CHAPTER.content}She stopped at the gate.\n`);
      expect(editorText()).toContain("She stopped at the gate.");
    });
    expect(editor.getSnapshot().held).toBe(false);
  });

  test("a canonical save supports exact evidence without adding an undo step", async () => {
    const mounted = mount({}, canonicalSave);
    const typed = `${CHAPTER.content}Mara wrote on.`;
    const editor = mounted.editor();
    type(typed);
    const start = typed.indexOf(PASSAGE);
    expect(editor.setSelection({ anchor: start, head: start + PASSAGE.length })).toBe(true);

    await testing.act(async () => { await mountedHandle(mounted).flush(); });

    const saved = normalizeBody(typed);
    const visit = mountedHandle(mounted).getEvidenceSnapshot();
    expect(visit?.body).toBe(saved);
    expect(editor.getSnapshot().selectedText).toBe(PASSAGE);
    expect(editor.getSnapshot().selection.anchor).toBe(saved.indexOf(PASSAGE));
    await testing.act(async () => { await mountedHandle(mounted).flush(); });
    expect(mounted.save).toHaveBeenCalledTimes(1);

    testing.fireEvent.keyDown(mounted.surface(), { key: "z", ctrlKey: true });
    expect(editor.getSnapshot().body).toBe(CHAPTER.content);
  });

  test("a canonical save leaves typing that arrived during the request dirty", async () => {
    const reply = Promise.withResolvers<unknown>();
    const mounted = mount({}, () => reply.promise);
    const submitted = `${CHAPTER.content}Mara wrote on.`;
    type(submitted);
    let saved: Promise<SaveStatus> | undefined;
    await testing.act(async () => {
      saved = mountedHandle(mounted).flush();
      await Promise.resolve();
    });
    expect(mounted.save).toHaveBeenCalledTimes(1);

    const later = `${submitted}\nThen the lamp came back on.`;
    type(later);
    await testing.act(async () => {
      reply.resolve(canonicalSave({ content: submitted }));
      await saved;
    });

    expect(mounted.editor().getSnapshot().body).toBe(later);
    expect(mountedHandle(mounted).getStatus().kind).toBe("dirty");
    expect(mountedHandle(mounted).getEvidenceSnapshot()).toBeNull();
  });

  test("a queued no-op keeps the newest text dirty and preserves its backup", async () => {
    const reply = Promise.withResolvers<unknown>();
    const mounted = mount({}, () => reply.promise);
    const handle = mountedHandle(mounted);
    const submitted = `${CHAPTER.content}Mara wrote on.`;
    type(submitted);
    const first = handle.flush();
    await testing.waitFor(() => expect(mounted.save).toHaveBeenCalledTimes(1));
    const saved = normalizeBody(submitted);
    type(saved);
    const queued = handle.flush();
    const newer = `${saved}Then the lamp came back on.`;
    type(newer);

    await testing.act(async () => {
      reply.resolve(canonicalSave({ content: submitted }));
      await Promise.all([first, queued]);
    });

    expect(handle.getStatus().kind).toBe("dirty");
    expect(editorText()).toBe(newer);
    expect(mounted.save).toHaveBeenCalledTimes(1);
    await testing.waitFor(() =>
      expect(mounted.setDraft).toHaveBeenCalledWith(expect.objectContaining({ content: newer, baseVersion: CHAPTER.version + 1 }))
    );
  });

  test.each([
    { name: "hold", blocked: "hold", rebased: false },
    { name: "composition", blocked: "composition", rebased: false },
    { name: "hold with a metadata rebase", blocked: "hold", rebased: true },
    { name: "composition with a held metadata rebase", blocked: "composition", rebased: true }
  ] as const)("an acknowledged newline settles after $name", async ({ blocked, rebased }) => {
    const reply = Promise.withResolvers<unknown>();
    const release = Promise.withResolvers<void>();
    const mounted = mount({}, () => reply.promise);
    const handle = mountedHandle(mounted);
    const submitted = `${CHAPTER.content}Mara wrote on.`;
    type(submitted);
    const selection = { anchor: submitted.indexOf(PASSAGE) + PASSAGE.length, head: submitted.indexOf(PASSAGE) };
    expect(mounted.editor().setSelection(selection)).toBe(true);
    const nextChapter = { ...CHAPTER, version: CHAPTER.version + 2, hash: "c".repeat(64), content: normalizeBody(submitted) };
    const saving = handle.flush();
    await testing.waitFor(() => expect(mounted.save).toHaveBeenCalledTimes(1));
    const holding = blocked === "hold" ? handle.hold(async () => {
      await release.promise;
      if (rebased) expect(handle.rebase([nextChapter])).toBe(true);
    }) : null;
    if (blocked === "composition") testing.fireEvent.compositionStart(mounted.surface());

    await testing.act(async () => {
      reply.resolve(canonicalSave({ content: submitted }));
      await saving;
    });
    expect(editorText()).toBe(submitted);
    expect(handle.getEvidenceSnapshot()).toBeNull();

    if (holding) {
      await testing.act(async () => {
        release.resolve();
        await holding;
      });
    } else {
      if (rebased) {
        await testing.act(async () => {
          await handle.hold(async () => { expect(handle.rebase([nextChapter])).toBe(true); });
        });
        expect(handle.getEvidenceSnapshot()).toBeNull();
      }
      testing.fireEvent.compositionEnd(mounted.surface(), { data: "" });
    }

    await testing.waitFor(() => expect(handle.getEvidenceSnapshot()).toMatchObject({
      body: normalizeBody(submitted), selection,
      version: rebased ? nextChapter.version : CHAPTER.version + 1,
      rawHash: rebased ? nextChapter.hash : "b".repeat(64)
    }));
    expect(mounted.save).toHaveBeenCalledTimes(1);
    testing.fireEvent.keyDown(mounted.surface(), { key: "z", ctrlKey: true });
    expect(editorText()).toBe(CHAPTER.content);
  });

  test("editing and returning to the submitted text cancels a held newline settlement", async () => {
    const reply = Promise.withResolvers<unknown>();
    const release = Promise.withResolvers<void>();
    const mounted = mount({}, () => reply.promise);
    const handle = mountedHandle(mounted);
    const submitted = `${CHAPTER.content}Mara wrote on.`;
    type(submitted);
    const saving = handle.flush();
    await testing.waitFor(() => expect(mounted.save).toHaveBeenCalledTimes(1));
    const holding = handle.hold(() => release.promise);
    await testing.act(async () => {
      reply.resolve(canonicalSave({ content: submitted }));
      await saving;
    });

    type(`${submitted} More words.`);
    type(submitted);
    await testing.act(async () => {
      release.resolve();
      await holding;
    });

    expect(editorText()).toBe(submitted);
    expect(handle.getStatus().kind).toBe("dirty");
    expect(handle.getEvidenceSnapshot()).toBeNull();
  });

  test("idle autosave preserves a paragraph break for the next words", async () => {
    const mounted = mount({}, canonicalSave);
    const handle = mountedHandle(mounted);
    const editor = mounted.editor();
    const afterEnter = `${CHAPTER.content}\n`;
    type(afterEnter);
    expect(editor.setSelection({ anchor: afterEnter.length, head: afterEnter.length })).toBe(true);
    await testing.waitFor(() => {
      expect(mounted.save).toHaveBeenCalledTimes(1);
      expect(handle.getStatus().kind).toBe("saved");
    }, { timeout: 1500 });

    const { body, selection } = editor.getSnapshot();
    expect(body).toBe(afterEnter);
    expect(selection.anchor).toBe(afterEnter.length);
    type(`${body.slice(0, selection.anchor)}A new paragraph.${body.slice(selection.head)}`);
    await testing.act(async () => { await handle.flush(); });
    expect(handle.getEvidenceSnapshot()?.body).toBe(`${afterEnter}A new paragraph.\n`);
  });

  test("a host evidence selection moves the mounted selection on each new request", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const start = CHAPTER.content.indexOf(SECOND);
    const end = start + SECOND.length;
    const selection = () => ({ start, end, source: editor.getSnapshot(), visit: mountedHandle(mounted).getEvidenceSnapshot(),
      isCurrent: () => true, onResult: () => {} });
    mounted.rerender({ selection: selection() });
    await testing.act(async () => {});
    expect(editor.getSnapshot().selection).toEqual({ anchor: start, head: end });
    expect(editor.getSnapshot().selectedText).toBe(SECOND);

    // A new request for the same offsets still refocuses the selection.
    mounted.surface().blur();
    expect(editor.setSelection({ anchor: 0, head: 0 })).toBe(true);
    mounted.rerender({ selection: selection() });
    await testing.act(async () => {});
    expect(editor.getSnapshot().selection).toEqual({ anchor: start, head: end });
  });

  test.each(["libraryId", "bookId", "chapterId", "version", "rawHash", "savedBody"] as const)(
    "evidence selection refuses a mismatched %s without changing the text", (field) => {
      const mounted = mount();
      const editor = mounted.editor();
      const visit = mountedHandle(mounted).getEvidenceSnapshot();
      if (!visit) throw new Error("Expected a clean mounted visit");
      const source = { ...visit, [field]: field === "version" ? visit.version + 1 : "other" };
      const onResult = mock((_applied: boolean) => {});
      mounted.rerender({ selection: { start: 0, end: 3, source, visit, isCurrent: () => true, onResult } });
      expect(onResult).toHaveBeenCalledWith(false);
      expect(editor.getSnapshot().body).toBe(CHAPTER.content);
      expect(editor.getSnapshot().selection).toEqual({ anchor: 0, head: 0 });
    }
  );

  test("a dirty buffer and an edit-undo-save ABA both invalidate an earlier selection", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const visit = mountedHandle(mounted).getEvidenceSnapshot();
    if (!visit) throw new Error("Expected a clean mounted visit");
    const onResult = mock((_applied: boolean) => {});
    const selection = () => ({ start: 0, end: 3, source: visit, visit, isCurrent: () => true, onResult });
    type(`${CHAPTER.content}unsaved words`);
    mounted.rerender({ selection: selection() });
    expect(onResult).toHaveBeenLastCalledWith(false);
    expect(editorText()).toContain("unsaved words");
    type(CHAPTER.content);
    await testing.act(async () => { await mountedHandle(mounted).flush(); });
    expect(mountedHandle(mounted).getStatus().kind).toBe("saved");
    expect(mountedHandle(mounted).getEvidenceSnapshot()).not.toBeNull();
    mounted.rerender({ selection: selection() });
    expect(onResult).toHaveBeenLastCalledWith(false);
    expect(editor.getSnapshot().body).toBe(CHAPTER.content);
    expect(editor.getSnapshot().selection).toEqual({ anchor: 0, head: 0 });
  });

  test("composition and hold, including completed ABA transitions, invalidate a captured visit", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const first = mountedHandle(mounted).getEvidenceSnapshot();
    if (!first) throw new Error("Expected a clean mounted visit");
    const onResult = mock((_applied: boolean) => {});
    const request = (visit: typeof first) => ({ start: 0, end: 3, source: visit, visit, isCurrent: () => true, onResult });
    testing.fireEvent.compositionStart(mounted.surface());
    mounted.rerender({ selection: request(first) });
    expect(onResult).toHaveBeenLastCalledWith(false);
    testing.fireEvent.compositionEnd(mounted.surface(), { data: "" });
    await testing.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    mounted.rerender({ selection: request(first) });
    expect(onResult).toHaveBeenLastCalledWith(false);
    const second = mountedHandle(mounted).getEvidenceSnapshot();
    if (!second) throw new Error("Expected a clean visit after composition");
    let release!: () => void;
    const held = mountedHandle(mounted).hold(() => new Promise<void>((resolve) => { release = resolve; }));
    mounted.rerender({ selection: request(second) });
    expect(onResult).toHaveBeenLastCalledWith(false);
    await testing.act(async () => { await Promise.resolve(); release(); await held; });
    mounted.rerender({ selection: request(second) });
    expect(onResult).toHaveBeenLastCalledWith(false);
    expect(editor.getSnapshot().body).toBe(CHAPTER.content);
  });

  test("saving and failed saves refuse evidence without replacing the live buffer", async () => {
    let release!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => { release = resolve; });
    const mounted = mount({}, () => pending);
    const visit = mountedHandle(mounted).getEvidenceSnapshot();
    if (!visit) throw new Error("Expected a clean mounted visit");
    const onResult = mock((_applied: boolean) => {});
    const selection = () => ({ start: 0, end: 3, source: visit, visit, isCurrent: () => true, onResult });
    type(`${CHAPTER.content}unsaved words`);
    let save!: Promise<SaveStatus>;
    await testing.act(async () => { save = mountedHandle(mounted).flush(); await Promise.resolve(); });
    expect(mountedHandle(mounted).getStatus().kind).toBe("saving");
    mounted.rerender({ selection: selection() });
    expect(onResult).toHaveBeenLastCalledWith(false);
    await testing.act(async () => { release({ ok: false, error: { message: "synthetic failure" } }); await save; });
    expect(mountedHandle(mounted).getStatus().kind).toBe("error");
    mounted.rerender({ selection: selection() });
    expect(onResult).toHaveBeenLastCalledWith(false);
    expect(editorText()).toContain("unsaved words");
  });

  test("a late text acknowledgement keeps the original A visit across A to B to A", async () => {
    const reply = Promise.withResolvers<unknown>();
    const submitted = normalizeBody(`${CHAPTER.content}Synthetic repeated text.`);
    const receipts: Array<{ chapter: Chapter; submission: { submitted: string; viewGeneration: string; editGeneration: number } }> = [];
    const onTextSaved = (chapter: Chapter, submission: { submitted: string; viewGeneration: string; editGeneration: number }) => {
      receipts.push({ chapter, submission });
    };
    const first = mount({ onTextSaved }, () => reply.promise);
    const oldHandle = mountedHandle(first);
    const oldVisit = oldHandle.getReviewSnapshot();
    if (!oldVisit) throw new Error("Missing old A visit");
    let oldSaving: Promise<SaveStatus> | null = null;
    let oldDrain: Promise<SaveStatus> | null = null;
    try {
      type(submitted);
      oldSaving = oldHandle.flush();
      await testing.waitFor(() => expect(first.save).toHaveBeenCalledTimes(1));
      testing.cleanup();
      // Queue behind the unmount's ordinary flush; this can only be a no-op after exact ack.
      oldDrain = oldHandle.flush();
      const middle = mount({ chapter: { ...CHAPTER, id: "ch_mount002" }, onTextSaved });
      const middleVisit = mountedHandle(middle).getReviewSnapshot();
      if (!middleVisit) throw new Error("Missing B visit");
      expect(middleVisit.viewGeneration).not.toBe(oldVisit.viewGeneration);
      testing.cleanup();
      const latest = mount({ onTextSaved }, canonicalSave);
      const latestHandle = mountedHandle(latest);
      const latestVisit = latestHandle.getReviewSnapshot();
      if (!latestVisit) throw new Error("Missing returned A visit");
      expect(latestVisit.viewGeneration).not.toBe(oldVisit.viewGeneration);
      expect(latestVisit.viewGeneration).not.toBe(middleVisit.viewGeneration);
      type(submitted);
      await testing.act(async () => { await latestHandle.flush(); });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.submission).toEqual({ submitted, viewGeneration: latestVisit.viewGeneration, editGeneration: latestHandle.getTextEditGeneration() });
      await testing.act(async () => {
        reply.resolve(canonicalSave({ content: submitted }));
        await Promise.all([oldSaving, oldDrain]);
      });
      expect(receipts).toHaveLength(2);
      expect(receipts[1]?.chapter).toEqual(receipts[0]?.chapter);
      expect(receipts[1]?.submission).toEqual({ submitted, viewGeneration: oldVisit.viewGeneration, editGeneration: oldHandle.getTextEditGeneration() });
      expect(latestHandle.getReviewSnapshot()?.viewGeneration).toBe(latestVisit.viewGeneration);
      expect(first.save).toHaveBeenCalledTimes(1);
      expect(latest.save).toHaveBeenCalledTimes(1);
    } finally {
      reply.resolve(canonicalSave({ content: submitted }));
      await testing.act(async () => { await Promise.allSettled([oldSaving, oldDrain]); });
      testing.cleanup();
    }
  });

  test("a captured visit cannot select in a later mount of the same chapter", () => {
    const first = mount();
    const visit = mountedHandle(first).getEvidenceSnapshot();
    if (!visit) throw new Error("Expected a clean mounted visit");
    testing.cleanup();
    const second = mount();
    const onResult = mock((_applied: boolean) => {});
    second.rerender({ selection: { start: 0, end: 3, source: visit, visit, isCurrent: () => true, onResult } });
    expect(onResult).toHaveBeenCalledWith(false);
    expect(second.editor().getSnapshot().body).toBe(CHAPTER.content);
  });

  test("a conflict keeps the author's words, reports it, and a second flush writes no new copy", async () => {
    const conflict: ChapterConflict = {
      bookId: BOOK,
      chapterId: CHAPTER_ID,
      chapterTitle: "One",
      savedAs: "books/book_mount001/conflicts/0001-one.conflict-external-edit.md",
      reason: "external-edit",
      diskVersion: 4,
      localVersion: 4
    };
    const mounted = mount({}, () => ({ ok: true, data: { status: "conflict", conflict } }));
    const studio = { save: mounted.save };
    type(`${CHAPTER.content}Mara wrote on.\n`);

    let flushed: SaveStatus | undefined;
    await testing.act(async () => {
      flushed = await mountedHandle(mounted).flush();
    });
    expect(flushed).toEqual({ kind: "conflict", conflict });
    expect(editorText()).toContain("Mara wrote on.");
    expect(mounted.statuses.at(-1)).toEqual({ kind: "conflict", conflict });

    await testing.act(async () => {
      await mountedHandle(mounted).flush();
    });
    expect(studio.save).toHaveBeenCalledTimes(1);
  });

  test("a synthetic shared-verifier layer paints underlines and lists findings accessibly", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    mounted.rerender({ reviewRequest: request, reviewLabel: "Synthetic review" });

    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(2));
    const body = testing.within(document.body);
    const aside = body.getByRole("complementary", { name: "Review findings" });
    expect(aside.textContent).toContain("Synthetic review");
    expect(body.getByTestId("review-count").textContent).toBe("2 of 2 findings shown");
    for (const name of ["Previous evidence", "Next evidence", "Inspect evidence", "Return to finding"]) {
      expect(testing.within(aside).getByRole("button", { name })).toBeTruthy();
    }
    expect(mounted.save).not.toHaveBeenCalled();

    const dbg = editor.getSnapshot();
    expect(dbg.body).toBe(dbg.savedBody);
    expect(editor.getLayer()).not.toBeNull();
    testing.fireEvent.click(testing.within(aside).getByRole("button", { name: "Previous evidence" }));
    expect(editor.getSnapshot().selectedText).toBe(PASSAGE);
    testing.fireEvent.click(testing.within(aside).getByRole("button", { name: "Inspect evidence" }));
    expect(document.activeElement).toBe(mounted.surface());

    testing.fireEvent.click(testing.within(aside).getByRole("button", { name: "Return to finding" }));
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const activeRow = aside.querySelector('button[aria-current="true"]');
    expect(activeRow).not.toBeNull();
    expect(document.activeElement).toBe(activeRow);

    testing.fireEvent.change(testing.within(aside).getByRole("combobox", { name: "Filter findings by category" }), {
      target: { value: "clarity" }
    });
    await testing.act(async () => {});
    expect(body.getByTestId("review-count").textContent).toBe("1 of 2 findings shown");
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(1);
  });

  test("an edit retains verified historical quotes without navigating or restoring marks on undo", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    mounted.rerender({ reviewRequest: request, reviewLabel: "Synthetic review" });
    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(2));

    type(`${CHAPTER.content}new words`);
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(0);
    const body = testing.within(document.body);
    const aside = body.getByRole("complementary", { name: "Review findings" });
    expect(testing.within(aside).getByRole("heading", { name: "Synthetic review" })).toBeTruthy();
    expect(testing.within(aside).getByRole("status").textContent).toContain("Historical findings from saved revision 3");
    expect(aside.textContent).toContain(PASSAGE);
    expect(aside.textContent).toContain(SECOND);
    expect(testing.within(aside).queryAllByRole("button")).toHaveLength(0);
    expect(testing.within(aside).queryByRole("combobox")).toBeNull();
    expect(editor.getLayer()).toBeNull();

    testing.fireEvent.keyDown(mounted.surface(), { key: "z", metaKey: true });
    expect(editorText()).toBe(CHAPTER.content);
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(0);
    expect(aside.textContent).toContain(PASSAGE);
    expect(testing.within(aside).queryAllByRole("button")).toHaveLength(0);
    expect(mounted.save).not.toHaveBeenCalled();

    mounted.rerender({ reviewRequest: request, reviewLabel: "Another review label" });
    expect(testing.within(aside).getByRole("heading", { name: "Synthetic review" })).toBeTruthy();

    mounted.rerender({ reviewRequest: null });
    expect(body.queryByRole("complementary", { name: "Review findings" })).toBeNull();
  });

  test("a different owner cannot inherit historical findings from the previous editor visit", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    const body = testing.within(document.body);
    mounted.rerender({ reviewRequest: request });
    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(2));

    type(`${CHAPTER.content}new words`);
    expect(body.getByRole("complementary", { name: "Review findings" }).textContent).toContain(PASSAGE);
    mounted.rerender({ libraryId: "synthetic-other-library", reviewRequest: request });
    expect(body.queryByRole("complementary", { name: "Review findings" })).toBeNull();
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(0);
    await testing.act(async () => {});
    expect(body.queryByRole("complementary", { name: "Review findings" })).toBeNull();
  });

  test("an invented layer is refused by the shared verifier and paints nothing", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    mounted.rerender({ reviewRequest: { ...request, raw: { text: `${RAW}\n` } } });
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(0);
    expect(testing.within(document.body).queryByRole("complementary", { name: "Review findings" })).toBeNull();
  });
});

describe("review aside corrections", () => {
  test("filtering out the active finding and returning clears aria-current", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    mounted.rerender({ reviewRequest: request });
    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(2));
    const body = testing.within(document.body);
    const aside = body.getByRole("complementary", { name: "Review findings" });

    testing.fireEvent.click(testing.within(aside).getByRole("button", { name: "Inspect evidence" }));
    testing.fireEvent.click(testing.within(aside).getByRole("button", { name: "Return to finding" }));
    await testing.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(aside.querySelector('button[aria-current="true"]')).not.toBeNull();

    // Hide the active finding, then show everything again.
    const filter = testing.within(aside).getByRole("combobox", { name: "Filter findings by category" });
    testing.fireEvent.change(filter, { target: { value: "character-motivation" } });
    await testing.act(async () => {});
    testing.fireEvent.change(filter, { target: { value: "all" } });
    await testing.act(async () => {});
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(2);
    expect(aside.querySelector('button[aria-current="true"]')).toBeNull();
  });

  test("a historical finding shows both quotes when it cites two passages", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    const parsed = JSON.parse(request.output) as { findings: Array<{ evidence: unknown[] }> };
    const secondEvidence = parsed.findings[1]?.evidence[0];
    if (!secondEvidence) throw new Error("missing fixture evidence");
    parsed.findings[0]?.evidence.push(secondEvidence);

    mounted.rerender({ reviewRequest: { ...request, output: JSON.stringify(parsed) } });
    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(2));
    const body = testing.within(document.body);
    const aside = body.getByRole("complementary", { name: "Review findings" });

    expect(body.getByTestId("review-count").textContent).toBe("2 of 2 findings shown");
    expect(aside.textContent).toContain("2 passages");
    expect(aside.querySelectorAll("li").length).toBe(2);

    type(`${CHAPTER.content}another line`);
    const historical = testing.within(aside).getAllByRole("listitem").find((row) => row.textContent?.includes("2 passages"));
    expect(historical?.textContent).toContain(PASSAGE);
    expect(historical?.textContent).toContain(SECOND);
    expect(testing.within(aside).queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(0);
    expect(mounted.save).not.toHaveBeenCalled();
  });
});

describe("editor review corrections P2", () => {
  test("undo restores text after a one-character emoji edit leaves the caret at offset 1", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    type("a");
    await testing.act(async () => {});
    expect(editorText()).toBe("a");
    expect(editor.setSelection({ anchor: 1, head: 1 })).toBe(true);

    testing.fireEvent.keyDown(mounted.surface(), { key: "z", metaKey: true });
    await testing.act(async () => {});
    // The caret offset would split an emoji in the restored text; the undo must still land.
    expect(editorText()).toBe(CHAPTER.content);
  });

  test("clicking a row selects that finding by identity when two share a passage", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    const parsed = JSON.parse(request.output) as { findings: Array<{ evidence: unknown[] }> };
    const shared = parsed.findings[0]?.evidence[0];
    if (!shared) throw new Error("missing fixture evidence");
    parsed.findings[1]?.evidence.splice(0, 1, shared);

    mounted.rerender({ reviewRequest: { ...request, output: JSON.stringify(parsed) } });
    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(1));
    const body = testing.within(document.body);
    expect(body.getAllByRole("button", { name: /^Show .* finding \d in the text$/ })).toHaveLength(2);
    const motivation = () => body.getByRole("button", { name: /Show character-motivation finding/ });
    const clarity = () => body.getByRole("button", { name: /Show clarity finding/ });

    testing.fireEvent.click(motivation());
    await testing.waitFor(() => expect(motivation().getAttribute("aria-current")).toBe("true"));
    expect(clarity().getAttribute("aria-current")).toBeNull();
  });
});

describe("review request withdrawal", () => {
  test("removing the host request clears marks, list and status", async () => {
    const mounted = mount();
    const editor = mounted.editor();
    const request = await reviewRequest(editor.getSnapshot());
    mounted.rerender({ reviewRequest: request });
    await testing.waitFor(() => expect(document.querySelectorAll(".inline-review-mark").length).toBe(2));
    const body = testing.within(document.body);
    expect(body.queryByRole("complementary", { name: "Review findings" })).not.toBeNull();

    mounted.rerender({ reviewRequest: null });
    await testing.act(async () => {});
    expect(document.querySelectorAll(".inline-review-mark")).toHaveLength(0);
    expect(body.queryByRole("complementary", { name: "Review findings" })).toBeNull();
    expect(editor.getLayer()).toBeNull();
  });
});
