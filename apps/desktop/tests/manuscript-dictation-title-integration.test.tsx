/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import React from "react";
import { parseChapterFile } from "@ai-book-studio/core/markdown";
import type { DraftInput, SaveChapterInput } from "@ai-book-studio/core/ipc";
import type { Chapter, ChapterConflict, SaveChapterResult } from "@ai-book-studio/core/schema";
import { DraftBuffer } from "../src/main/drafts";
import { Library } from "../src/main/library/store";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;
beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
});
afterAll(async () => { await unmountDom(); });

const BODY = "One old two 🌊.\n";
const TRANSCRIPT = "new";
const VOICE = { connectionId: "conn_meta000001", model: "muse-voice-transcribe-1.0" };
const originalTitle = "The original ferry";
const roots: string[] = [];
const restores: Array<() => void> = [];
const releases = new Set<() => void>();
const tasks = new Set<Promise<unknown>>();

function ok<T>(data: T): { ok: true; data: T } { return { ok: true, data }; }
function deferred() {
  let finish!: () => void;
  const promise = new Promise<void>((resolvePromise) => { finish = resolvePromise; });
  const release = () => {
    releases.delete(release);
    finish();
  };
  releases.add(release);
  return { promise, release };
}
function track<T>(promise: Promise<T>): Promise<T> {
  tasks.add(promise);
  void promise.then(() => tasks.delete(promise), () => tasks.delete(promise));
  return promise;
}
async function drain(): Promise<void> {
  while (tasks.size) await Promise.allSettled([...tasks]);
}
function replaceProperty(target: object, key: PropertyKey, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restores.push(() => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  });
}
afterEach(async () => {
  try {
    testing.cleanup();
  } finally {
    for (const release of [...releases]) release();
    await drain();
    // Keep the same unmount-save grace as the existing real workspace fixtures.
    await new Promise((done) => setTimeout(done, 50));
    await drain();
    for (const restore of restores.splice(0).reverse()) restore();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  }
});

// No actual media device, hardware audio or provider is called by this fixture. The real
// VoiceButton and dictation hook receive only the deterministic local synthetic recorder/host.
function mountSyntheticAudio() {
  const stopTrack = mock(() => {});
  const getUserMedia = mock(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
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
  replaceProperty(navigator, "mediaDevices", { getUserMedia });
  replaceProperty(globalThis, "MediaRecorder", Recorder);
  replaceProperty(globalThis, "AudioContext", Decoder);
  // There is no fallback to a real network service in the test.
  const denyFetch = mock(async () => { throw new Error("Unexpected network request in synthetic manuscript integration"); });
  replaceProperty(globalThis, "fetch", denyFetch);
  if (!Object.is(window.fetch, denyFetch)) replaceProperty(window, "fetch", denyFetch);
  return { stopTrack, getUserMedia, denyFetch };
}

interface MountOptions {
  voiceReply?: ReturnType<typeof deferred>;
  titleReply?: ReturnType<typeof deferred>;
}
async function mountWorkspace(options: MountOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "studio-manuscript-voice-title-"));
  roots.push(root);
  const library = await Library.open(root);
  const book = await library.createBook({ title: "The synthetic ferry" });
  const chapter = await library.createChapter(book.id, { title: originalTitle, content: BODY });
  const drafts = new DraftBuffer();
  const saved: SaveChapterResult[] = [];
  const metadata: SaveChapterResult[] = [];
  const audio = mountSyntheticAudio();
  const notices: unknown[] = [];
  const save = mock((input: SaveChapterInput) => track((async () => {
    const result = await library.saveChapter(input.bookId, input.chapterId, input.content, {
      baseVersion: input.baseVersion, baseHash: input.baseHash
    });
    saved.push(result);
    return ok(result);
  })()));
  const updateMeta = mock((...args: Parameters<Library["updateChapterMeta"]>) => track((async () => {
    const result = await library.updateChapterMeta(...args);
    metadata.push(result);
    if (options.titleReply) await options.titleReply.promise;
    return ok(result);
  })()));
  const transcribe = mock((input: { audio: ArrayBuffer; expectedSelection: typeof VOICE }) => track((async () => {
    expect(input.expectedSelection).toEqual(VOICE);
    expect(input.audio.byteLength).toBeGreaterThan(44);
    if (options.voiceReply) await options.voiceReply.promise;
    return ok({ status: "success" as const, transcript: { text: TRANSCRIPT }, receipt: null });
  })()));
  const setDraft = mock(async (input: DraftInput) => { drafts.set(input); return ok(null); });
  const clearDraft = mock(async (bookId: string, chapterId: string) => { drafts.clear(bookId, chapterId); return ok(null); });
  const agentStart = mock(async () => { throw new Error("Unexpected Agent start"); });
  replaceProperty(window, "studio", {
    platform: "darwin",
    books: { open: (id: string) => track(library.readBook(id).then(ok)) },
    chapters: { save, updateMeta },
    conflicts: { list: (id: string) => track(library.listConflicts(id).then(ok)) },
    drafts: { set: setDraft, clear: clearDraft, onFlushRequest: () => () => {} },
    recovery: { list: async () => ok([]) },
    images: { list: async () => ok({ manifest: { images: [] } }) },
    library: { onChange: () => () => {} },
    agent: { onEvent: () => () => {}, ambient: async () => ok(null), start: agentStart },
    voice: {
      settings: async () => ok({ transcription: VOICE }),
      connections: async () => ok([{ id: VOICE.connectionId, provider: "meta" }]),
      speakers: async () => ok({ available: false, connectionLabel: null, endpoint: null, model: null, voices: [] }),
      transcribe
    }
  });
  testing.render(React.createElement(WorkspaceView, {
    bookId: book.id,
    theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
    libraryRoot: root, libraryStorage: undefined,
    onBack: () => {}, onNotice: (error: unknown) => notices.push(error), onSchemaRefusal: () => {}
  }));
  await testing.waitFor(() => {
    expect(surface().value).toBe(BODY);
    expect(title().value).toBe(originalTitle);
    expect(saveStatus()).toStartWith("Saved");
  }, { timeout: 4000 });
  return { root, library, book, chapter, drafts, saved, metadata, save, updateMeta, transcribe,
    setDraft, clearDraft, agentStart, notices, audio };
}
type Fixture = Awaited<ReturnType<typeof mountWorkspace>>;
function scope() { return testing.within(document.body); }
function surface(): HTMLTextAreaElement { return scope().getByTestId("manuscript-text") as HTMLTextAreaElement; }
function title(): HTMLInputElement { return scope().getByRole("textbox", { name: "Chapter title" }) as HTMLInputElement; }
function saveStatus(): string { return scope().getByTestId("save-status").getAttribute("aria-label") ?? ""; }
function manuscript() { return testing.within(scope().getByTestId("manuscript-editor")); }
function dictationTarget(): HTMLElement {
  const workspace = scope().getByTestId("workspace-view");
  const header = testing.within(workspace).getByTestId("workspace-header");
  const rail = testing.within(header).getByTestId("workspace-voice-rail");
  const target = testing.within(rail).getByTestId("workspace-dictation-target");
  expect(header.parentElement === workspace).toBe(true);
  expect(target.parentElement === rail).toBe(true);
  return target;
}
function dictationControl(name: "Start dictation" | "Stop dictation" | "Stop transcription"): HTMLElement {
  const target = dictationTarget();
  const button = testing.within(target).getByRole("button", { name });
  expect(button.parentElement === target).toBe(true);
  expect(scope().getAllByRole("button", { name })).toHaveLength(1);
  return button;
}
function mic(): HTMLElement { return dictationControl("Start dictation"); }
async function armReplace(microphone: HTMLElement): Promise<void> {
  testing.fireEvent.keyDown(microphone, { key: "ContextMenu" });
  const action = await scope().findByRole("button", { name: "Replace selected words with next dictation" });
  testing.fireEvent.click(action);
  await testing.waitFor(() => expect(scope().queryByTestId("dictation-selection-menu")).toBeNull());
  expect(microphone.getAttribute("data-dictation-replace-armed")).toBe("true");
}

async function selectRange(editor: HTMLTextAreaElement, anchor: number, head: number): Promise<void> {
  await testing.act(async () => {
    editor.focus();
    expect(Reflect.set(editor, "selectionStart", anchor)).toBe(true);
    expect(Reflect.set(editor, "selectionEnd", head)).toBe(true);
  });
  expect(editor.selectionStart).toBe(anchor);
  expect(editor.selectionEnd).toBe(head);
}
async function startAndStop(expectedMic: HTMLElement): Promise<void> {
  expect(mic() === expectedMic).toBe(true);
  await testing.act(async () => { testing.fireEvent.click(expectedMic); });
  const stop = await testing.within(dictationTarget()).findByRole("button", { name: "Stop dictation" });
  expect(dictationControl("Stop dictation") === stop).toBe(true);
  expect(stop === expectedMic).toBe(true);
  await testing.act(async () => { testing.fireEvent.click(stop); });
}
async function waitIdle(expectedMic: HTMLElement): Promise<void> {
  await testing.waitFor(() => expect(mic() === expectedMic).toBe(true), { timeout: 4000 });
}
async function pause(ms: number): Promise<void> {
  await testing.act(async () => { await new Promise((done) => setTimeout(done, ms)); });
}
async function cold(f: Fixture): Promise<Chapter> {
  return (await Library.open(f.root)).readChapter(f.book.id, f.chapter.id);
}
async function expectSaved(f: Fixture, text: string, version: number): Promise<Chapter> {
  await testing.waitFor(() => {
    expect(f.saved.some((result) => result.status === "saved" && result.chapter.content === text)).toBe(true);
    expect(saveStatus()).toStartWith("Saved");
  }, { timeout: 4000 });
  const disk = await cold(f);
  expect(disk.content).toBe(text);
  expect(disk.version).toBe(version);
  const receipt = f.saved.findLast((result) => result.status === "saved" && result.chapter.content === text);
  if (!receipt || receipt.status !== "saved") throw new Error("Missing actual save receipt");
  expect(disk.hash).toBe(receipt.chapter.hash);
  expect(await f.library.listConflicts(f.book.id)).toEqual([]);
  expect(f.drafts.holds(f.book.id, f.chapter.id)).toBe(false);
  expect(f.clearDraft.mock.calls.some((call) => call[0] === f.book.id && call[1] === f.chapter.id)).toBe(true);
  expect(f.notices).toEqual([]);
  return disk;
}
async function expectConflictCopy(f: Fixture, conflict: ChapterConflict, expectedBody: string): Promise<void> {
  expect(conflict.bookId).toBe(f.book.id);
  expect(conflict.chapterId).toBe(f.chapter.id);
  expect(conflict.reason).toBe("newer-version");
  expect(conflict.diskVersion).toBe(f.chapter.version + 1);
  expect(conflict.localVersion).toBe(f.chapter.version + 1);
  const path = resolve(f.root, conflict.savedAs);
  expect(path.startsWith(join(f.root, "books", f.book.id, "conflicts") + sep)).toBe(true);
  const content = parseChapterFile(await readFile(path, "utf8"), path, f.chapter);
  expect(content.hadFrontMatter).toBe(true);
  expect(content.meta.id).toBe(f.chapter.id);
  expect(content.meta.title).toBe(conflict.chapterTitle);
  expect(content.meta.version).toBe(conflict.localVersion);
  expect(content.content).toBe(expectedBody);
  const listed = await (await Library.open(f.root)).listConflicts(f.book.id);
  expect(listed.map((entry) => entry.savedAs)).toEqual([conflict.savedAs]);
  const listedCopy = listed.find((entry) => entry.savedAs === conflict.savedAs);
  expect(listedCopy).toMatchObject({ bookId: f.book.id, chapterId: "", reason: "provider-conflict-copy", diskVersion: 0, localVersion: 0 });
}
function expectNoExternalCalls(f: Fixture): void {
  expect(f.agentStart).not.toHaveBeenCalled();
  expect(f.audio.denyFetch).not.toHaveBeenCalled();
}

test("default mounted dictation retains the selected words and saves one checked chapter to cold storage", async () => {
  const f = await mountWorkspace();
  const editor = surface(), microphone = mic();
  const anchor = BODY.indexOf("old"), head = anchor + 3;
  await selectRange(editor, anchor, head);
  expect(microphone.hasAttribute("data-dictation-replace-armed")).toBe(false);
  expect(scope().queryByTestId("dictation-selection-menu")).toBeNull();
  await startAndStop(microphone);
  await waitIdle(microphone);
  const expected = "One new old two 🌊.\n";
  expect(surface() === editor).toBe(true);
  expect(editor.value).toBe(expected);
  const disk = await expectSaved(f, expected, f.chapter.version + 1);
  expect(disk.hash).not.toBe(f.chapter.hash);
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.save.mock.calls[0]?.[0]).toEqual({
    bookId: f.book.id, chapterId: f.chapter.id, content: expected, baseVersion: f.chapter.version, baseHash: f.chapter.hash
  });
  expect(f.transcribe).toHaveBeenCalledTimes(1);
  expect(f.audio.getUserMedia).toHaveBeenCalledTimes(1);
  expect(f.audio.stopTrack).toHaveBeenCalledTimes(1);
  expect(f.updateMeta).not.toHaveBeenCalled();
  expectNoExternalCalls(f);
}, 15_000);

test("late transcript with another selection cannot fall back to insert, then reversed scalar replacement and undo save exactly", async () => {
  const reply = deferred();
  const f = await mountWorkspace({ voiceReply: reply });
  const editor = surface(), microphone = mic();
  const anchor = BODY.indexOf("old");
  await selectRange(editor, anchor, anchor + 3);
  await armReplace(microphone);
  await startAndStop(microphone);
  await testing.waitFor(() => expect(f.transcribe).toHaveBeenCalledTimes(1));
  expect(dictationControl("Stop transcription") === microphone).toBe(true);
  const other = BODY.indexOf("two");
  await selectRange(editor, other, other + 3);
  expect(editor.value).toBe(BODY);
  await testing.act(async () => { reply.release(); await reply.promise; });
  await waitIdle(microphone);
  await testing.waitFor(() => expect(manuscript().getByRole("alert").textContent).toBe(
    "The manuscript or selection changed. Select the passage and dictate again."
  ));
  expect(editor.value).toBe(BODY);
  expect(f.save).not.toHaveBeenCalled();
  expect(f.setDraft).not.toHaveBeenCalled();
  expect(await cold(f)).toMatchObject({ content: BODY, version: f.chapter.version, hash: f.chapter.hash });
  expect(await f.library.listConflicts(f.book.id)).toEqual([]);

  const scalar = BODY.indexOf("🌊");
  await selectRange(editor, scalar + "🌊".length, scalar);
  await armReplace(microphone);
  await startAndStop(microphone);
  await waitIdle(microphone);
  const expected = "One old two new.\n";
  expect(editor.value).toBe(expected);
  expect(surface() === editor).toBe(true);
  const replaced = await expectSaved(f, expected, f.chapter.version + 1);
  expect(f.transcribe).toHaveBeenCalledTimes(2);
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.audio.stopTrack).toHaveBeenCalledTimes(2);

  testing.fireEvent.keyDown(editor, { key: "z", metaKey: true });
  await testing.waitFor(() => expect(editor.value).toBe(BODY));
  await expectSaved(f, BODY, f.chapter.version + 2);
  expect(f.save).toHaveBeenCalledTimes(2);
  expect(f.save.mock.calls[1]?.[0]).toEqual({
    bookId: f.book.id, chapterId: f.chapter.id, content: BODY, baseVersion: replaced.version, baseHash: replaced.hash
  });
  expect(surface() === editor).toBe(true);
  expect(mic() === microphone).toBe(true);
  expect(f.updateMeta).not.toHaveBeenCalled();
  expectNoExternalCalls(f);
}, 15_000);

test("a title write acknowledged late cannot claim Saved over a newer body kept only in a checked conflict copy", async () => {
  const acknowledgement = deferred();
  const f = await mountWorkspace({ titleReply: acknowledgement });
  const editor = surface(), titleInput = title(), microphone = mic();
  const authoredTitle = "The renamed ferry";
  const authoredBody = BODY + "The keeper wrote while the title was on its way.\n";
  titleInput.focus();
  testing.fireEvent.change(titleInput, { target: { value: authoredTitle } });
  await testing.act(async () => { editor.focus(); });
  await testing.waitFor(() => expect(f.metadata).toHaveLength(1), { timeout: 4000 });
  expect(f.updateMeta).toHaveBeenCalledTimes(1);
  expect(f.updateMeta.mock.calls[0]).toEqual([
    f.book.id, f.chapter.id, { title: authoredTitle }, { baseVersion: f.chapter.version, baseHash: f.chapter.hash }
  ]);
  const metadata = f.metadata[0];
  if (!metadata || metadata.status !== "saved") throw new Error("Expected actual checked metadata write");
  expect(await cold(f)).toMatchObject({
    title: authoredTitle, content: BODY, version: f.chapter.version + 1, hash: metadata.chapter.hash
  });
  testing.fireEvent.change(editor, { target: { value: authoredBody } });
  await pause(900);
  // Current renderer may issue a stale body write, or a repaired renderer may wait for the
  // metadata acknowledgement. Both outcomes must preserve words and report status truthfully.
  if (f.save.mock.calls.length > 0) {
    await testing.waitFor(() => expect(f.saved).toHaveLength(1), { timeout: 4000 });
    const early = f.saved[0], submitted = f.save.mock.calls[0]?.[0];
    if (!early || !submitted) throw new Error("Missing an issued body save receipt");
    if (submitted.baseVersion === f.chapter.version && submitted.baseHash === f.chapter.hash) {
      if (early.status !== "conflict") throw new Error("An early old-base body write must preserve a conflict");
      await expectConflictCopy(f, early.conflict, authoredBody);
      expect(saveStatus()).toBe("Not saved");
    } else {
      expect(submitted.baseVersion).toBe(metadata.chapter.version);
      expect(submitted.baseHash).toBe(metadata.chapter.hash);
      if (early.status !== "saved") throw new Error("Expected exact current-base body save");
      expect(early.chapter.content).toBe(authoredBody);
    }
  }
  await testing.act(async () => { acknowledgement.release(); await acknowledgement.promise; await drain(); });
  await testing.waitFor(() => expect(f.saved.length).toBeGreaterThan(0), { timeout: 4000 });
  await testing.act(async () => {});
  const disk = await cold(f);
  expect(disk.title).toBe(authoredTitle);
  expect(titleInput.value).toBe(authoredTitle);
  expect(editor.value).toBe(authoredBody);
  expect(surface() === editor).toBe(true);
  expect(title() === titleInput).toBe(true);
  expect(mic() === microphone).toBe(true);
  const final = f.saved.at(-1);
  if (!final) throw new Error("Missing actual body persistence outcome");
  if (final.status === "saved") {
    expect(disk.content).toBe(authoredBody);
    expect(disk.hash).toBe(final.chapter.hash);
    expect(disk.version).toBe(f.chapter.version + 2);
    expect(saveStatus()).toStartWith("Saved");
    expect(await f.library.listConflicts(f.book.id)).toEqual([]);
  } else {
    expect(disk.content).toBe(BODY);
    expect(disk.hash).toBe(metadata.chapter.hash);
    expect(disk.version).toBe(metadata.chapter.version);
    await expectConflictCopy(f, final.conflict, authoredBody);
    expect(saveStatus()).toBe("Not saved");
    // An ordinary subsequent blur must not publish the already-retained words over the title
    // revision or create a second conflict merely because its acknowledgement changed the base.
    await testing.act(async () => { editor.focus(); titleInput.focus(); await drain(); });
    await testing.act(async () => { await drain(); });
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(saveStatus()).toBe("Not saved");
    expect(editor.value).toBe(authoredBody);
    expect(await cold(f)).toEqual(disk);
    await expectConflictCopy(f, final.conflict, authoredBody);
  }
  expect(f.updateMeta).toHaveBeenCalledTimes(1);
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.transcribe).not.toHaveBeenCalled();
  expectNoExternalCalls(f);
}, 15_000);

test("stale title blur refuses an authoritative outside edit and keeps the author's current title visible", async () => {
  const f = await mountWorkspace();
  const editor = surface(), titleInput = title();
  const authoredTitle = "My unsaved title";
  const outsideBody = BODY + "An outside writer saved new words.\n";
  const outside = await f.library.saveChapter(f.book.id, f.chapter.id, outsideBody, {
    baseVersion: f.chapter.version, baseHash: f.chapter.hash
  });
  if (outside.status !== "saved") throw new Error("Expected the actual outside edit");
  titleInput.focus();
  testing.fireEvent.change(titleInput, { target: { value: authoredTitle } });
  testing.fireEvent.keyDown(titleInput, { key: "Enter" });
  await testing.waitFor(() => expect(f.metadata).toHaveLength(1), { timeout: 4000 });
  await testing.waitFor(() => expect(saveStatus()).toBe("Not saved"));
  const result = f.metadata[0];
  if (!result || result.status !== "conflict") throw new Error("The stale metadata write was not refused");
  expect(f.updateMeta).toHaveBeenCalledTimes(1);
  expect(f.updateMeta.mock.calls[0]).toEqual([
    f.book.id, f.chapter.id, { title: authoredTitle }, { baseVersion: f.chapter.version, baseHash: f.chapter.hash }
  ]);
  expect(titleInput.value).toBe(authoredTitle);
  expect(title() === titleInput).toBe(true);
  expect(surface() === editor).toBe(true);
  expect(await cold(f)).toMatchObject({
    title: originalTitle, content: outsideBody, version: outside.chapter.version, hash: outside.chapter.hash
  });
  // The existing metadata conflict copy preserves the checked disk body, not the unsaved title.
  // Keep the authored title visibly unresolved; do not claim a durable copy of that title exists.
  await expectConflictCopy(f, result.conflict, outsideBody);
  expect(f.save).not.toHaveBeenCalled();
  expect(f.transcribe).not.toHaveBeenCalled();
  expectNoExternalCalls(f);
}, 15_000);
