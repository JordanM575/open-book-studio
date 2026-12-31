/// <reference types="bun" />
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, opendir, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReadableStream, TransformStream, WritableStream } from "node:stream/web";
import React from "react";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { AgentEvent, AgentTurnInput } from "@ai-book-studio/core/agent";
import type { HandsFreePort, HandsFreeSnapshot } from "@ai-book-studio/app/lib/hands-free";
import type { DraftInput, SaveChapterInput } from "@ai-book-studio/core/ipc";
import type { Chapter } from "@ai-book-studio/core/schema";
import { DraftBuffer } from "../src/main/drafts";
import type { AgentPlan, AgentThread } from "@ai-book-studio/core/agent/messages";
import type { ProviderService } from "../src/main/providers";
import type { Studio } from "../src/main/studio";
import { Library } from "../src/main/library/store";
import { AgentRuntime } from "../src/main/agent/runtime";
import { DISCUSS_NEXT_STEP } from "../src/main/agent/mode";
import { READ_TOOL_NAMES } from "../src/main/agent/tools";
import { mountDom, unmountDom } from "./support/dom";

/*
 * One synthetic author journey through the real chat panel, the real AgentRuntime and a temporary
 * Library. Only the provider-shaped model and the preload/IPC hop are synthetic: the bridge calls
 * the production runtime, and every file fact is read from the production store.
 */

let testing!: typeof import("@testing-library/react/pure");
let ChatPanel!: typeof import("@ai-book-studio/app/components/ChatPanel").ChatPanel;
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;

beforeAll(async () => {
  testing = await mountDom();
  // The model streams are scripted with the AI SDK, which pipes native web streams. Happy DOM
  // registers its own constructors; the journey keeps Node's so the production runtime and the
  // SDK see one stream implementation, while the panel still renders in the DOM.
  Object.assign(globalThis, { ReadableStream, TransformStream, WritableStream });
  ({ ChatPanel } = await import("@ai-book-studio/app/components/ChatPanel"));
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
});
afterAll(async () => {
  await unmountDom();
});

const BOOK_TITLE = "Synthetic author journey";
const CHAPTER_TITLE = "Light";
const BASELINE = "A synthetic lantern shone.\n";
const PLAN_PURPOSE = "Revise the lantern scene";
const PLAN_STEPS = [
  "Read the current opening",
  "Add the lantern passage",
  "Replace the final scene"
] as const;
const DISCUSS_PROMPT = "Rewrite the opening and change the ending.";
const DISCUSS_WRITE = "This must never reach the page.\n";
const DISCUSS_REPLY = "I can't change the book in Discuss. Send a new turn in Edit mode to request changes.";
const EDIT_PROMPT = "Add a second light.";
const EDIT_APPEND = "A second light crossed the room.";
const EDIT_REPLY = "Added the second light.";
const PLAN_APPEND = "The lantern stayed lit.";
const REFRESH_GUIDANCE = "Use the lantern motif; keep the past tense.";
const DESTRUCTIVE_CONTENT = "A rewritten final scene replaced the author's words.\n";
const PROPOSAL_REPLY = "The plan is ready for your review.";
const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined }
};

let callId = 0;

function toolStream(calls: Array<{ name: string; input: unknown }>) {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: "stream-start" as const, warnings: [] },
        ...calls.map((call) => ({
          type: "tool-call" as const,
          toolCallId: `call-${callId++}`,
          toolName: call.name,
          input: JSON.stringify(call.input)
        })),
        { type: "finish" as const, finishReason: { unified: "tool-calls" as const, raw: undefined }, usage: USAGE }
      ]
    })
  };
}

function replyStream(text: string) {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: "stream-start" as const, warnings: [] },
        { type: "text-start" as const, id: "text" },
        { type: "text-delta" as const, id: "text", delta: text },
        { type: "text-end" as const, id: "text" },
        { type: "finish" as const, finishReason: { unified: "stop" as const, raw: undefined }, usage: USAGE }
      ]
    })
  };
}

function failedStream() {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: "stream-start" as const, warnings: [] },
        { type: "error" as const, error: new Error("Synthetic transport interrupted.") }
      ]
    })
  };
}

type StreamEntry = ReturnType<typeof toolStream> | ReturnType<typeof replyStream> | ReturnType<typeof failedStream>;

function failure(error: unknown): { code: string; message: string } {
  if (error instanceof Error) {
    const code = "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "error";
    return { code, message: error.message };
  }
  return { code: "error", message: String(error) };
}

async function wrap<T>(
  run: () => Promise<T>
): Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string } }> {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    return { ok: false, error: failure(error) };
  }
}

interface JourneyAgent {
  start(input: AgentTurnInput): Promise<unknown>;
  stop(turnId: string): Promise<unknown>;
  cancelPlan(input: { bookId: string; threadId: string; planId: string }): Promise<unknown>;
  refreshPlanGuidance(input: {
    bookId: string;
    threadId: string;
    planId: string;
    revision: number;
    guidance: string;
  }): Promise<unknown>;
  approve(turnId: string, approvalId: string, approved: boolean): Promise<unknown>;
  undoLast(bookId: string, turnId?: string): Promise<unknown>;
  threads: {
    list(bookId: string): Promise<unknown>;
    read(bookId: string, threadId: string): Promise<unknown>;
    rename(bookId: string, threadId: string, title: string): Promise<unknown>;
    remove(bookId: string, threadId: string): Promise<unknown>;
    fork(bookId: string, threadId: string, turnId: string): Promise<unknown>;
  };
  onEvent(listener: (event: AgentEvent) => void): () => void;
}

interface RuntimeWiring {
  readonly runtime: AgentRuntime;
  readonly delivered: AgentEvent[];
  readonly factoryCalls: () => number;
  readonly subscribe: (listener: (event: AgentEvent) => void) => () => void;
}

/**
 * The runtime over one library and one scripted model. `emit` records the event immediately and
 * delivers it on a later task, standing in for the asynchronous preload hop: no event can reach
 * the panel before `agent.start` resolved and the panel recorded the acknowledged turn id.
 */
function createRuntime(library: Library, model: MockLanguageModelV4): RuntimeWiring {
  const delivered: AgentEvent[] = [];
  const listeners = new Set<(event: AgentEvent) => void>();
  let factoryCalls = 0;
  const runtime = new AgentRuntime(
    { library, requireLibrary: () => library } as unknown as Studio,
    {
      credential: async () => ({
        id: "conn_synthetic",
        provider: "openrouter",
        label: "Synthetic",
        kind: "api-key",
        secret: "synthetic-only"
      }),
      models: async () => ({
        models: [{
          id: "synthetic-model",
          name: "Synthetic model",
          supportsTools: true,
          supportsImages: false,
          contextLength: 10000
        }]
      })
    } as unknown as ProviderService,
    (event) => {
      delivered.push(event);
      setTimeout(() => {
        for (const listener of [...listeners]) listener(event);
      }, 0);
    },
    () => {
      factoryCalls += 1;
      return model;
    },
    () => {}
  );
  return {
    runtime,
    delivered,
    factoryCalls: () => factoryCalls,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

interface JourneyBridge {
  readonly agent: JourneyAgent;
  readonly starts: AgentTurnInput[];
  readonly turns: string[];
  readonly stops: string[];
  readonly cancelPlanInputs: Array<{ bookId: string; threadId: string; planId: string }>;
  readonly cancelPlanCalls: () => number;
  readonly refreshInputs: Array<{
    bookId: string;
    threadId: string;
    planId: string;
    revision: number;
    guidance: string;
  }>;
}

function createBridge(library: Library, wiring: RuntimeWiring): JourneyBridge {
  const starts: AgentTurnInput[] = [];
  const turns: string[] = [];
  const stops: string[] = [];
  const cancelPlanInputs: Array<{ bookId: string; threadId: string; planId: string }> = [];
  const refreshInputs: Array<{
    bookId: string;
    threadId: string;
    planId: string;
    revision: number;
    guidance: string;
  }> = [];
  let cancelPlanCalls = 0;
  const agent: JourneyAgent = {
    start: async (input) => {
      starts.push(structuredClone(input));
      try {
        const data = await wiring.runtime.start(input);
        turns.push(data.turnId);
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: failure(error) };
      }
    },
    stop: async (turnId) => {
      stops.push(turnId);
      return wrap(() => wiring.runtime.stop(turnId));
    },
    cancelPlan: async (input) => {
      cancelPlanCalls += 1;
      cancelPlanInputs.push({ ...input });
      return wrap(() => wiring.runtime.cancelPlan(input.bookId, input.threadId, input.planId));
    },
    refreshPlanGuidance: async (input) => {
      refreshInputs.push({ ...input });
      return wrap(() => wiring.runtime.refreshPlanGuidance(
        input.bookId,
        input.threadId,
        input.planId,
        input.revision,
        input.guidance
      ));
    },
    approve: async (turnId, approvalId, approved) =>
      wrap(() => wiring.runtime.approve(turnId, approvalId, approved)),
    undoLast: async (bookId, turnId) => wrap(() => wiring.runtime.undoLast(bookId, turnId)),
    threads: {
      list: async (bookId) => wrap(() => library.threads.list(bookId)),
      read: async (bookId, threadId) => wrap(() => wiring.runtime.readThread(bookId, threadId)),
      rename: async () => ({ ok: true, data: null }),
      remove: async () => ({ ok: true, data: null }),
      fork: async () => ({ ok: true, data: null })
    },
    onEvent: (listener) => wiring.subscribe(listener)
  };
  return { agent, starts, turns, stops, cancelPlanInputs, cancelPlanCalls: () => cancelPlanCalls, refreshInputs };
}

async function createJourney(script: (chapterId: string) => StreamEntry[], content = BASELINE) {
  const root = await mkdtemp(join(tmpdir(), "studio-author-journey-"));
  const library = await Library.open(root);
  const book = await library.createBook({ title: BOOK_TITLE });
  const chapter = await library.createChapter(book.id, { title: CHAPTER_TITLE, content });
  await library.updateBook(book.id, {
    defaultConnectionId: "conn_synthetic",
    defaultModelId: "synthetic-model"
  });
  const model = new MockLanguageModelV4({ doStream: script(chapter.id) });
  const wiring = createRuntime(library, model);
  const bridge = createBridge(library, wiring);
  return {
    root,
    library,
    model,
    runtime: wiring.runtime,
    bookId: book.id,
    chapterId: chapter.id,
    delivered: wiring.delivered,
    factoryCalls: wiring.factoryCalls,
    ...bridge,
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}

type Journey = Awaited<ReturnType<typeof createJourney>>;
type View = ReturnType<typeof testing.within>;

function mountChat(journey: Journey) {
  (window as unknown as { studio: unknown }).studio = {
    platform: "linux",
    agent: journey.agent
  };
  const rendered = testing.render(
    React.createElement(ChatPanel, {
      bookId: journey.bookId,
      chapterId: journey.chapterId,
      onClose: () => {},
      onBeforeSend: async () => {},
      onChanged: () => {},
      onReconnect: () => {},
      onChooseModel: () => {},
      onChooseTurnModel: () => {},
      turnModel: null,
      onTurnModelUsed: () => {},
      onNotice: () => {}
    })
  );
  return { view: testing.within(document.body), unmount: rendered.unmount };
}

/** The existing Agent bridge plus the real Library operations used by WorkspaceView. Only the
 * preload hop and unrelated recovery/voice/watcher features are synthetic. No manuscript result is
 * fabricated: a save is the ordinary version/hash-checked Library save. */
function mountWorkspace(journey: Journey) {
  const drafts = new DraftBuffer();
  const notices: unknown[] = [];
  const saves: SaveChapterInput[] = [];
  const { library, root, bookId } = journey;
  (window as unknown as { studio: unknown }).studio = {
    platform: "linux",
    books: { open: (id: string) => wrap(() => library.readBook(id)) },
    chapters: { save: (input: SaveChapterInput) => {
      saves.push(structuredClone(input));
      return wrap(() => library.saveChapter(input.bookId, input.chapterId, input.content, {
        baseVersion: input.baseVersion, baseHash: input.baseHash
      }));
    } },
    conflicts: { list: (id: string) => wrap(() => library.listConflicts(id)) },
    drafts: {
      set: async (input: DraftInput) => { drafts.set(input); return { ok: true, data: null }; },
      clear: async (id: string, chapterId: string) => { drafts.clear(id, chapterId); return { ok: true, data: null }; },
      onFlushRequest: () => () => {}
    },
    recovery: { list: async () => ({ ok: true, data: [] }) },
    images: { list: (id: string) => wrap(() => library.listImages(id)) },
    library: { onChange: () => () => {} },
    agent: { ...journey.agent, ambient: async () => ({ ok: true, data: null }) },
    voice: {
      connections: async () => ({ ok: true, data: [] }),
      speakers: async () => ({ ok: true, data: { available: false, connectionLabel: null, endpoint: null, voices: [] } })
    }
  };
  const rendered = testing.render(React.createElement(WorkspaceView, {
    bookId, libraryRoot: root, libraryStorage: undefined,
    theme: { choice: "light", set: () => {}, cycle: () => {} },
    onBack: () => {}, onNotice: (error: unknown) => notices.push(error), onSchemaRefusal: () => {}
  }));
  return { view: testing.within(document.body), unmount: rendered.unmount, notices, saves };
}

async function chapterBytes(journey: Journey, chapter: Chapter): Promise<Buffer> {
  const bytes = await readFile(join(journey.root, "books", journey.bookId, "chapters", chapter.path));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(chapter.hash);
  return bytes;
}

function renderedManuscript(view: View): string {
  return (view.getByTestId("manuscript-text") as HTMLTextAreaElement).value;
}

async function selectChapter(view: View, chapter: Chapter): Promise<void> {
  const row = await testing.waitFor(() => {
    const found = view.getAllByTestId("chapter-row").find((element: HTMLElement) => element.getAttribute("data-chapter-id") === chapter.id);
    if (!found) throw new Error("The chapter row is missing.");
    return found;
  });
  await testing.act(async () => { testing.fireEvent.click(row); });
  await testing.waitFor(() => expect(row.getAttribute("aria-current")).toBe("page"));
  await testing.waitFor(() => expect(renderedManuscript(view)).toBe(chapter.content));
}

async function send(
  journey: Journey,
  view: View,
  mode: "discuss" | "edit",
  text: string
): Promise<void> {
  const expectedStarts = journey.starts.length + 1;
  testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: mode } });
  const input = view.getByTestId("chat-input");
  testing.fireEvent.change(input, { target: { value: text } });
  await testing.act(async () => {
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await testing.waitFor(() => {
    if (journey.starts.length !== expectedStarts) throw new Error("The turn was not sent.");
  }, { timeout: 5_000 });
  await testing.waitFor(() => {
    if (view.queryByTestId("chat-stop") === null) throw new Error("The turn is not running.");
  }, { timeout: 5_000 });
  await testing.waitFor(() => {
    const mode = view.getByTestId("agent-mode") as HTMLSelectElement;
    if (view.queryByTestId("chat-stop") !== null || mode.disabled) {
      throw new Error("The turn has not finished.");
    }
  }, { timeout: 5_000 });
}

async function storedThread(library: Library, bookId: string, threadId: string): Promise<AgentThread> {
  const thread = await library.threads.read(bookId, threadId);
  if (!thread) throw new Error("The journey's conversation is missing.");
  return thread;
}

async function storedPlan(library: Library, bookId: string, threadId: string): Promise<AgentPlan> {
  const plan = (await storedThread(library, bookId, threadId)).plans.at(-1);
  if (!plan) throw new Error("The journey's plan is missing.");
  return plan;
}

function assertOneModelChooser(view: View): void {
  expect(view.getAllByTestId("agent-turn-options")).toHaveLength(1);
  expect(view.getAllByTestId("agent-turn-model-summary")).toHaveLength(1);
  expect(view.queryAllByTestId("agent-turn-model")).toHaveLength(0);
}

function assertNoGenericCards(view: View): void {
  expect(view.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(view.queryByRole("button", { name: "Reject" })).toBeNull();
  expect(view.queryByText(/^Apply$/)).toBeNull();
  expect(view.queryByText(/^Reject$/)).toBeNull();
  const region = view.queryByTestId("plan-region");
  if (!region) return;
  const card = testing.within(region);
  for (const name of ["Apply", "Reject", "Allow", "Deny"]) {
    expect(card.queryByRole("button", { name })).toBeNull();
  }
  expect(card.queryByTestId("agent-approve")).toBeNull();
  expect(card.queryByTestId("agent-deny")).toBeNull();
  expect(card.queryByTestId("agent-approval")).toBeNull();
  expect(card.queryByRole("button", { name: /model/i })).toBeNull();
}

describe("synthetic author journey (T020)", () => {
  test("Discuss writes nothing, Edit writes and undoes, a plan proposes and starts, approval waits, cancel keeps partial work, and the stored outcome reads back", async () => {
    callId = 0;
    const journey = await createJourney((chapterId) => [
      toolStream([{ name: "overwrite_chapter", input: { chapterId, content: DISCUSS_WRITE } }]),
      replyStream(DISCUSS_REPLY),
      toolStream([{ name: "append_to_chapter", input: { chapterId, text: EDIT_APPEND } }]),
      replyStream(EDIT_REPLY),
      toolStream([{
        name: "propose_plan",
        input: { purpose: PLAN_PURPOSE, steps: [...PLAN_STEPS] }
      }]),
      replyStream(PROPOSAL_REPLY),
      toolStream([{ name: "plan_step", input: { step: 1 } }]),
      toolStream([{ name: "read_chapter", input: { chapterId } }]),
      toolStream([{ name: "plan_step", input: { step: 2 } }]),
      toolStream([{ name: "append_to_chapter", input: { chapterId, text: PLAN_APPEND } }]),
      toolStream([{ name: "plan_step", input: { step: 3 } }]),
      toolStream([{
        name: "overwrite_chapter",
        input: { chapterId, content: DESTRUCTIVE_CONTENT }
      }])
    ]);
    let close: (() => void) | null = null;
    try {
      const before = await journey.library.readChapter(journey.bookId, journey.chapterId);
      const chapterPath = join(journey.root, "books", journey.bookId, "chapters", before.path);
      const bookPath = join(journey.root, "books", journey.bookId, "book.json");
      const chapterBytes = await readFile(chapterPath, "utf8");
      const bookBytes = await readFile(bookPath, "utf8");

      // Phase 0: the Discuss default and one model control.
      const chat = mountChat(journey);
      close = chat.unmount;
      const view = chat.view;
      await testing.waitFor(() => {
        if (view.queryByTestId("agent-mode") === null) throw new Error("The panel did not mount.");
      }, { timeout: 5_000 });
      expect(view.getByTestId("agent-mode")).toHaveProperty("value", "discuss");
      expect(view.queryByTestId("plan-first")).toBeNull();
      expect(view.queryByTestId("plan-region")).toBeNull();
      assertOneModelChooser(view);
      assertNoGenericCards(view);
      expect(view.getByText("Read-only. Send a new turn in Edit mode to request changes.")).toBeTruthy();
      expect(view.queryAllByTestId("plan-card")).toHaveLength(0);

      // Phase 1: Discuss refuses the scripted write and changes no file.
      await send(journey, view, "discuss", DISCUSS_PROMPT);
      expect(view.getByText(DISCUSS_REPLY)).toBeTruthy();
      const refusedRow = view.getByText("Asked to replace a chapter");
      expect(refusedRow.closest('[data-slot="trace-line"]')?.getAttribute("data-status")).toBe("error");
      expect(view.getByTestId("agent-mode")).toHaveProperty("value", "discuss");
      expect(view.queryByTestId("plan-first")).toBeNull();
      expect(view.queryByTestId("plan-region")).toBeNull();
      assertOneModelChooser(view);
      assertNoGenericCards(view);
      expect(view.queryAllByTestId("plan-card")).toHaveLength(0);

      const discussOffered = journey.model.doStreamCalls[0]?.tools?.map((tool) => tool.name).sort() ?? [];
      expect(discussOffered).toEqual([...READ_TOOL_NAMES].sort());
      for (const withheld of ["overwrite_chapter", "append_to_chapter", "propose_plan", "plan_step"]) {
        expect(discussOffered).not.toContain(withheld);
      }

      const discussTurn = journey.turns[0];
      if (!discussTurn) throw new Error("The Discuss turn did not start.");
      const discussEvents = journey.delivered.filter((event) => event.turnId === discussTurn);
      const refusal = discussEvents.find(
        (event) => event.type === "tool" && event.name === "overwrite_chapter" && event.status === "end"
      );
      expect(refusal?.type === "tool" ? refusal.detail : null).toBe(DISCUSS_NEXT_STEP);
      expect(discussEvents.some((event) => event.type === "approval")).toBe(false);
      expect(discussEvents.some((event) => event.type === "plan" || event.type === "plan-step")).toBe(false);
      const discussDone = discussEvents.find((event) => event.type === "done");
      // undoAvailable reports that a checkpoint was saved, not that a change exists. The
      // no-change guarantee is the empty checkpoint list and the unchanged bytes below.
      expect(discussDone?.type === "done" ? {
        changed: discussDone.changed,
        undoAvailable: discussDone.undoAvailable
      } : null).toEqual({ changed: 0, undoAvailable: true });
      expect(view.queryByTestId("agent-undo-turn")).toBeNull();

      const afterDiscuss = await journey.library.readChapter(journey.bookId, journey.chapterId);
      expect(afterDiscuss.content).toBe(before.content);
      expect(afterDiscuss.hash).toBe(before.hash);
      expect(await readFile(chapterPath, "utf8")).toBe(chapterBytes);
      expect(await readFile(bookPath, "utf8")).toBe(bookBytes);

      const firstThreadId = (await journey.library.threads.list(journey.bookId))[0]?.id;
      if (!firstThreadId) throw new Error("The Discuss turn stored no conversation.");
      const discussThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      expect(discussThread.messages).toHaveLength(2);
      expect(discussThread.messages.map((message) => message.mode)).toEqual(["discuss", "discuss"]);
      expect(discussThread.plans).toEqual([]);
      expect(discussThread.checkpointTurns).toEqual([]);
      expect(discussThread.messages.flatMap((message) => message.parts).some((part) => part.type === "approval"))
        .toBe(false);
      const refusedResult = discussThread.messages
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool-result" && part.name === "overwrite_chapter");
      expect(refusedResult?.type === "tool-result" ? refusedResult.isError : null).toBe(true);
      expect(refusedResult?.type === "tool-result" ? refusedResult.output : null).toMatchObject({
        ok: false,
        message: DISCUSS_NEXT_STEP
      });
      expect(afterDiscuss.content).not.toContain(DISCUSS_WRITE);
      expect(chapterBytes).not.toContain(DISCUSS_WRITE);

      // Phase 2: a new Edit turn writes once, offers one-turn undo, and the undo restores the chapter content.
      testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
      await testing.waitFor(() => {
        if (view.queryByTestId("open-plan-first") === null) throw new Error("Plan first launcher is not mounted.");
      }, { timeout: 5_000 });
      expect(view.queryByTestId("plan-first")).toBeNull();
      expect(view.getByText(
        "Changes use checked saves and turn undo. Destructive actions still ask for approval."
      )).toBeTruthy();
      assertOneModelChooser(view);
      await send(journey, view, "edit", EDIT_PROMPT);
      await testing.waitFor(() => {
        if (view.queryByTestId("agent-undo-turn") === null) throw new Error("Undo is not offered.");
      }, { timeout: 5_000 });

      const editTurn = journey.turns[1];
      if (!editTurn) throw new Error("The Edit turn did not start.");
      const editRequest = journey.starts[1];
      expect(editRequest).toMatchObject({ mode: "edit", threadId: firstThreadId });
      expect(editRequest).not.toHaveProperty("plan");
      const ordinaryEditCall = journey.model.doStreamCalls.find((call) =>
        call.tools?.some((tool) => tool.name === "append_to_chapter") &&
        !call.tools?.some((tool) => tool.name === "plan_step")
      );
      expect(ordinaryEditCall?.tools?.map((tool) => tool.name)).toContain("append_to_chapter");
      expect(ordinaryEditCall?.tools?.map((tool) => tool.name)).not.toContain("plan_step");

      const editEvents = journey.delivered.filter((event) => event.turnId === editTurn);
      const editDone = editEvents.find((event) => event.type === "done");
      expect(editDone?.type === "done" ? {
        changed: editDone.changed,
        undoAvailable: editDone.undoAvailable
      } : null).toEqual({ changed: 1, undoAvailable: true });
      const afterEdit = await journey.library.readChapter(journey.bookId, journey.chapterId);
      expect(afterEdit.content).toContain(EDIT_APPEND);
      expect(afterEdit.hash).not.toBe(before.hash);
      const editThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      expect(editThread.messages.slice(-2).map((message) => message.mode)).toEqual(["edit", "edit"]);
      expect(editThread.checkpointTurns).toEqual([editTurn]);
      expect(editThread.plans).toEqual([]);
      expect(editThread.messages.flatMap((message) => message.parts).some((part) => part.type === "approval"))
        .toBe(false);
      expect(view.queryByTestId("plan-region")).toBeNull();
      assertOneModelChooser(view);
      assertNoGenericCards(view);
      expect(view.queryAllByTestId("plan-card")).toHaveLength(0);

      await testing.act(async () => {
        testing.fireEvent.click(view.getByTestId("agent-undo-turn"));
      });
      await testing.waitFor(() => {
        if (view.queryByTestId("agent-undo-turn") !== null) throw new Error("Undo is still offered.");
      }, { timeout: 5_000 });
      const undone = await journey.library.readChapter(journey.bookId, journey.chapterId);
      // Undo restores the content through a normal checked write, so the save counter and
      // updatedAt advance; the raw file hash is expected to differ from the pre-turn file.
      expect(undone.content).toBe(before.content);
      const undoneThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      expect(undoneThread.checkpointTurns).toEqual([]);
      expect(undoneThread.messages.slice(-2).map((message) => message.mode)).toEqual(["edit", "edit"]);

      // Phase 3: Ask for plan is one read-only Edit proposal; nothing is written before Start.
      testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
      await testing.waitFor(() => {
        if (view.queryByTestId("open-plan-first") === null) throw new Error("Plan first launcher is not mounted.");
      }, { timeout: 5_000 });
      await testing.act(async () => testing.fireEvent.click(view.getByTestId("open-plan-first")));
      const planDialog = await view.findByRole("dialog", { name: "Plan first" });
      const planForm = testing.within(planDialog);
      expect(planForm.getByTestId("plan-turn-model").tagName).toBe("P");
      testing.fireEvent.change(planForm.getByTestId("plan-purpose"), { target: { value: PLAN_PURPOSE } });
      const firstStep = planForm.getAllByTestId("plan-step")[0];
      if (!firstStep) throw new Error("The plan form had no first step.");
      testing.fireEvent.change(firstStep, { target: { value: PLAN_STEPS[0] } });
      testing.fireEvent.click(planForm.getByRole("button", { name: "Add step" }));
      const secondStep = planForm.getAllByTestId("plan-step")[1];
      if (!secondStep) throw new Error("The plan form did not add a second step.");
      testing.fireEvent.change(secondStep, { target: { value: PLAN_STEPS[1] } });
      testing.fireEvent.click(planForm.getByRole("button", { name: "Add step" }));
      const thirdStep = planForm.getAllByTestId("plan-step")[2];
      if (!thirdStep) throw new Error("The plan form did not add a third step.");
      testing.fireEvent.change(thirdStep, { target: { value: PLAN_STEPS[2] } });
      expect(planForm.getByTestId("plan-propose").textContent).toBe("Ask for plan");
      expect(planForm.getByTestId("plan-propose")).toHaveProperty("disabled", false);

      await testing.act(async () => {
        testing.fireEvent.click(planForm.getByTestId("plan-propose"));
      });
      await testing.waitFor(() => {
        if (view.queryByTestId("plan-region") === null) throw new Error("The plan region is not shown.");
      }, { timeout: 5_000 });
      await testing.waitFor(() => {
        const region = view.queryByTestId("plan-region");
        if (region === null || testing.within(region).queryByTestId("plan-start") === null) {
          throw new Error("Start is not offered.");
        }
      }, { timeout: 5_000 });

      const proposalRequest = journey.starts[2];
      expect(proposalRequest).toMatchObject({
        mode: "edit",
        planProposal: true,
        threadId: firstThreadId
      });
      expect(proposalRequest).not.toHaveProperty("plan");
      expect(proposalRequest).not.toHaveProperty("guidance");
      expect(proposalRequest).not.toHaveProperty("model");
      const proposalPrompt = String(proposalRequest?.prompt);
      expect(proposalPrompt).toContain(PLAN_PURPOSE);
      expect(proposalPrompt).toContain("Steps to consider:");
      for (const step of PLAN_STEPS) expect(proposalPrompt).toContain(step);
      const proposalCall = journey.model.doStreamCalls.find((call) =>
        call.tools?.some((tool) => tool.name === "propose_plan")
      );
      expect(proposalCall?.tools?.map((tool) => tool.name).sort())
        .toEqual([...READ_TOOL_NAMES, "propose_plan"].sort());

      const proposedChapter = await journey.library.readChapter(journey.bookId, journey.chapterId);
      expect(proposedChapter.content).toBe(before.content);
      expect(proposedChapter.hash).toBe(undone.hash);
      const proposedThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      const proposed = await storedPlan(journey.library, journey.bookId, firstThreadId);
      expect(proposedThread.plans).toHaveLength(1);
      expect(proposed).toMatchObject({
        purpose: PLAN_PURPOSE,
        mode: "edit",
        status: "proposed",
        revision: 1
      });
      expect(proposed.steps.map((step) => [step.text, step.state])).toEqual(
        PLAN_STEPS.map((text) => [text, "pending"])
      );
      expect(proposed.startedAt).toBeUndefined();
      expect(proposed.terminalAt).toBeUndefined();
      expect(proposed.guidance).toBeUndefined();
      expect(proposedThread.checkpointTurns).toEqual([]);
      const proposalMessage = proposedThread.messages.at(-1);
      if (!proposalMessage) throw new Error("The proposal message was not stored.");
      if (!proposalMessage.turnId) throw new Error("The proposal message has no turn id.");
      expect(proposalMessage.role).toBe("assistant");
      expect(proposalMessage.mode).toBe("edit");
      expect(proposed.parent.messageId).toBe(proposalMessage.id);
      expect(proposed.parent.turnId).toBe(proposalMessage.turnId);

      expect(view.getByTestId("agent-mode")).toHaveProperty("value", "discuss");
      expect(view.queryByTestId("plan-first")).toBeNull();
      const proposedRegion = view.getByTestId("plan-region");
      expect(view.getAllByTestId("plan-card")).toHaveLength(1);
      const proposedCard = testing.within(proposedRegion);
      expect(proposedCard.getByTestId("plan-status").textContent).toBe("Proposed");
      expect(proposedCard.getByTestId("plan-revision").textContent).toBe("Revision 1 · Edit plan");
      expect(proposedCard.getByTestId("plan-model").textContent).toBe("Model: book default");
      expect(proposedCard.getByTestId("plan-model").tagName).toBe("P");
      expect(proposedCard.getByTestId("plan-purpose-text").textContent).toBe(PLAN_PURPOSE);
      expect(proposedCard.getAllByTestId("plan-step-text").map((node) => node.textContent)).toEqual([
        ...PLAN_STEPS
      ]);
      expect(proposedCard.getAllByTestId("plan-step-state").map((node) => node.textContent)).toEqual([
        "Pending",
        "Pending",
        "Pending"
      ]);
      expect(proposedCard.getByTestId("plan-guidance-omitted").textContent).toBe("No plan guidance");
      expect(proposedCard.getByTestId("plan-start")).toBeTruthy();
      expect(proposedCard.getByTestId("plan-cancel")).toBeTruthy();
      expect(proposedCard.queryByTestId("plan-pause")).toBeNull();
      expect(proposedCard.queryByTestId("plan-resume")).toBeNull();
      assertOneModelChooser(view);
      assertNoGenericCards(view);

      // Phase 4: refresh the proposed guidance visibly before Start. This is a plan-record write:
      // no model request, no turn, no event, and no chapter or book byte.
      const streamsBeforeRefresh = journey.model.doStreamCalls.length;
      const startsBeforeRefresh = journey.starts.length;
      const deliveredBeforeRefresh = journey.delivered.length;
      const messagesBeforeRefresh = proposedThread.messages.length;
      const checkpointsBeforeRefresh = [...proposedThread.checkpointTurns];
      const chapterBeforeRefresh = await readFile(chapterPath, "utf8");
      const bookBeforeRefresh = await readFile(bookPath, "utf8");

      testing.fireEvent.click(proposedCard.getByTestId("plan-guidance-edit"));
      const guidanceField = proposedCard.getByTestId("plan-guidance-field");
      expect(document.activeElement).toBe(guidanceField);
      testing.fireEvent.change(guidanceField, { target: { value: REFRESH_GUIDANCE } });
      await testing.act(async () => {
        testing.fireEvent.click(proposedCard.getByTestId("plan-guidance-save"));
      });
      await testing.waitFor(() => {
        const card = testing.within(view.getByTestId("plan-region"));
        if (card.getByTestId("plan-revision").textContent !== "Revision 2 · Edit plan") {
          throw new Error("The refreshed revision is not shown.");
        }
      }, { timeout: 5_000 });

      const refreshedCard = testing.within(view.getByTestId("plan-region"));
      expect(refreshedCard.getByTestId("plan-guidance-text").textContent).toBe(REFRESH_GUIDANCE);
      expect(refreshedCard.getByTestId("plan-start-revision").textContent).toBe("Start uses revision 2.");
      expect(refreshedCard.getByTestId("plan-announcement").textContent).toBe(
        "Plan guidance saved. Revision 2. Start uses revision 2."
      );
      expect(view.getByTestId("agent-mode")).toHaveProperty("value", "discuss");
      expect(journey.refreshInputs).toEqual([{
        bookId: journey.bookId,
        threadId: firstThreadId,
        planId: proposed.id,
        revision: 1,
        guidance: REFRESH_GUIDANCE
      }]);
      expect(journey.starts).toHaveLength(startsBeforeRefresh);
      expect(journey.delivered).toHaveLength(deliveredBeforeRefresh);
      expect(journey.model.doStreamCalls).toHaveLength(streamsBeforeRefresh);
      expect(await readFile(chapterPath, "utf8")).toBe(chapterBeforeRefresh);
      expect(await readFile(bookPath, "utf8")).toBe(bookBeforeRefresh);

      const refreshedThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      const refreshed = await storedPlan(journey.library, journey.bookId, firstThreadId);
      expect(refreshedThread.messages).toHaveLength(messagesBeforeRefresh);
      expect(refreshedThread.checkpointTurns).toEqual(checkpointsBeforeRefresh);
      expect(refreshed).toMatchObject({
        purpose: PLAN_PURPOSE,
        mode: "edit",
        status: "proposed",
        revision: 2,
        guidance: REFRESH_GUIDANCE,
        parent: proposed.parent,
        createdAt: proposed.createdAt
      });
      expect(refreshed.steps.map((step) => [step.text, step.state])).toEqual(
        proposed.steps.map((step) => [step.text, step.state])
      );
      expect(refreshed.startedAt).toBeUndefined();
      expect(refreshed.terminalAt).toBeUndefined();
      expect(view.getAllByTestId("plan-card")).toHaveLength(1);
      assertOneModelChooser(view);
      assertNoGenericCards(view);

      // Phase 5: Start is one explicit Edit turn with observed step progress.
      await testing.act(async () => {
        testing.fireEvent.click(refreshedCard.getByTestId("plan-start"));
      });
      await testing.waitFor(() => {
        expect(testing.within(view.getByTestId("plan-region")).getByTestId("plan-status").textContent)
          .toBe("Running");
      }, { timeout: 5_000, interval: 1 });
      await testing.waitFor(() => {
        expect(testing.within(view.getByTestId("plan-region")).getByTestId("plan-status").textContent)
          .toBe("Waiting for approval");
      }, { timeout: 5_000, interval: 1 });
      await testing.waitFor(() => {
        if (view.queryByTestId("agent-approval") === null) throw new Error("The approval is not shown.");
      }, { timeout: 5_000 });

      const startTurn = journey.turns[3];
      if (!startTurn) throw new Error("The Start turn did not start.");
      const startRequest = journey.starts[3];
      expect(startRequest).toMatchObject({
        mode: "edit",
        threadId: firstThreadId,
        prompt: "Start the reviewed plan.",
        plan: { id: proposed.id, revision: 2, action: "start" }
      });
      expect(startRequest).not.toHaveProperty("guidance");
      expect(startRequest).not.toHaveProperty("planProposal");
      expect(startRequest).not.toHaveProperty("model");
      const startCall = journey.model.doStreamCalls.find((call) =>
        call.tools?.some((tool) => tool.name === "plan_step")
      );
      const startTools = startCall?.tools?.map((tool) => tool.name) ?? [];
      expect(startTools).toContain("plan_step");
      expect(startTools).toContain("append_to_chapter");
      expect(startTools).toContain("overwrite_chapter");
      expect(JSON.stringify(startCall?.prompt)).toContain(REFRESH_GUIDANCE);
      expect(view.queryByText("plan_step")).toBeNull();
      expect(view.queryByText("propose_plan")).toBeNull();

      const startEvents = journey.delivered.filter((event) => event.turnId === startTurn);
      const stepNotices = startEvents
        .filter((event): event is Extract<AgentEvent, { type: "plan-step" }> => event.type === "plan-step")
        .map((event) => `${event.index}:${event.state}`);
      expect(stepNotices).toEqual([
        "0:in-progress",
        "0:completed",
        "1:in-progress",
        "1:completed",
        "2:in-progress"
      ]);
      const planChanges = startEvents
        .filter((event): event is Extract<AgentEvent, { type: "plan" }> => event.type === "plan")
        .map((event) => event.change);
      expect(planChanges[0]).toBe("request-approval");
      expect(planChanges).not.toContain("proposed");
      expect(planChanges).not.toContain("complete");

      const waitingCard = testing.within(view.getByTestId("plan-region"));
      expect(waitingCard.getByTestId("plan-status").textContent).toBe("Waiting for approval");
      expect(waitingCard.getAllByTestId("plan-step-state").map((node) => node.textContent)).toEqual([
        "Completed",
        "Completed",
        "In progress"
      ]);
      expect(waitingCard.getByTestId("plan-pause")).toBeTruthy();
      expect(waitingCard.getByTestId("plan-cancel")).toBeTruthy();
      expect(waitingCard.queryByTestId("plan-start")).toBeNull();
      expect(waitingCard.queryByTestId("plan-resume")).toBeNull();
      expect(view.getByTestId("chat-stop")).toBeTruthy();
      assertOneModelChooser(view);
      assertNoGenericCards(view);

      const waitingPlan = await storedPlan(journey.library, journey.bookId, firstThreadId);
      expect(waitingPlan.status).toBe("waiting-for-approval");
      expect(waitingPlan.revision).toBe(2);
      expect(waitingPlan.guidance).toBe(REFRESH_GUIDANCE);
      expect(waitingPlan.steps.map((step) => step.state)).toEqual([
        "completed",
        "completed",
        "in-progress"
      ]);
      const waitingChapter = await journey.library.readChapter(journey.bookId, journey.chapterId);
      expect(waitingChapter.content).toContain(PLAN_APPEND);
      expect(waitingChapter.content).not.toContain(DESTRUCTIVE_CONTENT);
      expect(waitingChapter.hash).not.toBe(before.hash);
      const waitingThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      const waitingMessage = waitingThread.messages.find(
        (message) => message.role === "assistant" && message.turnId === startTurn
      );
      if (!waitingMessage) throw new Error("The Start turn stored no assistant message.");
      expect(waitingMessage.parts.some(
        (part) => part.type === "tool-result" && part.name === "overwrite_chapter"
      )).toBe(false);
      expect(waitingMessage.parts.find((part) => part.type === "approval")).toMatchObject({
        type: "approval",
        name: "overwrite_chapter",
        status: "pending",
        turnId: startTurn
      });

      // Phase 6: the plan card cannot answer the approval; the existing 002 card is the only answer.
      expect(waitingCard.getByTestId("plan-guidance-text").textContent).toBe(REFRESH_GUIDANCE);
      expect(waitingCard.queryByTestId("plan-guidance-edit")).toBeNull();
      expect(waitingCard.queryByTestId("plan-guidance-field")).toBeNull();
      expect(waitingCard.getAllByRole("button").map((button) => button.textContent).sort()).toEqual([
        "Cancel plan",
        "Pause plan"
      ]);
      expect(waitingCard.queryByRole("button", { name: "Allow" })).toBeNull();
      expect(waitingCard.queryByRole("button", { name: "Deny" })).toBeNull();
      expect(waitingCard.getByText(/Cancel does not allow or deny any action\./)).toBeTruthy();
      expect(view.getByTestId("plan-region").contains(view.getByTestId("agent-approval"))).toBe(false);
      expect(view.getAllByTestId("agent-approval")).toHaveLength(1);
      const approvalCard = testing.within(view.getByTestId("agent-approval"));
      expect(approvalCard.getByText("Replace a chapter's text?")).toBeTruthy();
      expect(approvalCard.getByText(
        "The agent will wait for your answer before changing anything."
      )).toBeTruthy();
      expect(approvalCard.getByRole("button", { name: "Allow" })).toBeTruthy();
      expect(approvalCard.getByRole("button", { name: "Deny" })).toBeTruthy();
      const approvalEvent = startEvents.find(
        (event): event is Extract<AgentEvent, { type: "approval" }> => event.type === "approval"
      );
      expect(approvalEvent).toMatchObject({
        name: "overwrite_chapter",
        planId: proposed.id,
        planRevision: 2
      });
      expect(waitingChapter.content).not.toContain(DESTRUCTIVE_CONTENT);
      expect(waitingMessage.parts.some(
        (part) => part.type === "tool-result" && part.name === "overwrite_chapter"
      )).toBe(false);
      expect(view.queryByTestId("plan-first")).toBeNull();
      expect(view.getAllByTestId("plan-card")).toHaveLength(1);
      expect(journey.model.doStreamCalls).toHaveLength(12);

      // Phase 7: Cancel keeps the partial write, stops later work, and expires the approval.
      await testing.act(async () => {
        testing.fireEvent.click(waitingCard.getByTestId("plan-cancel"));
      });
      await testing.waitFor(() => {
        if (waitingCard.queryByTestId("plan-cancel-confirmation") === null) {
          throw new Error("Cancel did not ask for confirmation.");
        }
      }, { timeout: 5_000 });
      const confirmation = testing.within(waitingCard.getByTestId("plan-cancel-confirmation"));
      expect(confirmation.getByText(
        "Cancel this plan? Completed edits stay; Cancel does not undo them."
      )).toBeTruthy();
      expect(confirmation.getByTestId("plan-cancel-confirm").textContent).toBe("Yes, cancel plan");
      expect(confirmation.getByTestId("plan-cancel-keep").textContent).toBe("Keep plan");
      expect(journey.cancelPlanCalls()).toBe(0);

      await testing.act(async () => {
        testing.fireEvent.click(waitingCard.getByTestId("plan-cancel-confirm"));
      });
      expect(journey.cancelPlanCalls()).toBe(1);
      expect(journey.cancelPlanInputs[0]).toEqual({
        bookId: journey.bookId,
        threadId: firstThreadId,
        planId: proposed.id
      });
      await testing.waitFor(() => {
        expect(testing.within(view.getByTestId("plan-region")).getByTestId("plan-status").textContent)
          .toBe("Cancelled · 2 of 3 steps completed · 1 chapter changed · undo available");
      }, { timeout: 5_000, interval: 5 });

      const cancelledCard = testing.within(view.getByTestId("plan-region"));
      expect(cancelledCard.getAllByTestId("plan-step-state").map((node) => node.textContent)).toEqual([
        "Completed",
        "Completed",
        "Not completed"
      ]);
      expect(cancelledCard.getByTestId("plan-cancel-note").textContent)
        .toBe("Completed steps stay. Cancel does not undo them.");
      expect(testing.within(view.getByTestId("agent-approval")).getByText("Expired")).toBeTruthy();
      expect(view.queryByTestId("agent-approve")).toBeNull();
      expect(view.queryByTestId("agent-deny")).toBeNull();
      expect(view.getByTestId("agent-undo-turn")).toBeTruthy();
      expect(cancelledCard.queryByTestId("plan-start")).toBeNull();
      expect(cancelledCard.queryByTestId("plan-pause")).toBeNull();
      expect(cancelledCard.queryByTestId("plan-resume")).toBeNull();
      expect(cancelledCard.queryByTestId("plan-cancel")).toBeNull();
      assertOneModelChooser(view);
      assertNoGenericCards(view);
      expect(view.getAllByTestId("plan-card")).toHaveLength(1);
      expect(journey.model.doStreamCalls).toHaveLength(12);

      const stoppingIndex = journey.delivered.findIndex(
        (event) => event.type === "stopping" && event.turnId === startTurn
      );
      const cancelIndex = journey.delivered.findIndex(
        (event) => event.type === "plan" && event.change === "cancel" && event.turnId === startTurn
      );
      const stoppedIndex = journey.delivered.findIndex(
        (event) => event.type === "stopped" && event.turnId === startTurn
      );
      expect(stoppingIndex).toBeGreaterThanOrEqual(0);
      expect(cancelIndex).toBeGreaterThan(stoppingIndex);
      expect(stoppedIndex).toBeGreaterThan(cancelIndex);
      const afterStop = journey.delivered.slice(stoppingIndex + 1);
      expect(afterStop.some((event) => event.type === "tool" && event.status === "start")).toBe(false);
      expect(afterStop.some((event) => event.type === "approval")).toBe(false);
      const stoppedEvent = journey.delivered[stoppedIndex];
      expect(stoppedEvent?.type === "stopped" ? {
        changed: stoppedEvent.changed,
        undoAvailable: stoppedEvent.undoAvailable
      } : null).toEqual({ changed: 1, undoAvailable: true });

      const cancelledPlan = await storedPlan(journey.library, journey.bookId, firstThreadId);
      expect(cancelledPlan.status).toBe("cancelled");
      expect(cancelledPlan.terminalAt).toBeTruthy();
      expect(cancelledPlan.steps.map((step) => step.state)).toEqual([
        "completed",
        "completed",
        "not-completed"
      ]);
      const cancelledThread = await storedThread(journey.library, journey.bookId, firstThreadId);
      const cancelledApproval = cancelledThread.messages
        .flatMap((message) => message.parts)
        .find((part) => part.type === "approval" && part.name === "overwrite_chapter");
      expect(cancelledApproval?.type === "approval" ? cancelledApproval.status : null).toBe("expired");
      expect(cancelledThread.messages.flatMap((message) => message.parts).some(
        (part) => part.type === "approval" && (part.status === "approved" || part.status === "denied")
      )).toBe(false);
      expect(cancelledThread.checkpointTurns).toEqual([startTurn]);
      expect(cancelledThread.checkpointTurns).not.toContain(editTurn);
      const cancelledChapter = await journey.library.readChapter(journey.bookId, journey.chapterId);
      expect(cancelledChapter.content).toContain(PLAN_APPEND);
      expect(cancelledChapter.content).not.toContain(DESTRUCTIVE_CONTENT);
      expect(cancelledChapter.hash).not.toBe(before.hash);
      const bookAfterCancel = await readFile(bookPath, "utf8");
      expect(bookAfterCancel).not.toContain(proposed.id);
      const overwriteResults = cancelledThread.messages
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool-result" && part.name === "overwrite_chapter");
      expect(overwriteResults).toHaveLength(1);
      expect(overwriteResults[0]).toMatchObject({ isError: true });
      expect(cancelledThread.messages.find(
        (message) => message.role === "assistant" && message.turnId === startTurn
      )?.parts.some((part) => part.type === "tool-result" && part.name === "overwrite_chapter")).toBe(false);

      // Phase 8: the stored outcome survives a new library read and a new runtime with no replay.
      chat.unmount();
      close = null;
      const reopened = await Library.open(journey.root);
      const secondWiring = createRuntime(reopened, journey.model);
      const second = createBridge(reopened, secondWiring);
      const secondRead = await secondWiring.runtime.readThread(journey.bookId, firstThreadId);
      expect(secondRead.planRuntime).toBeNull();
      expect(secondRead.expiry).toBeUndefined();
      expect(secondWiring.factoryCalls()).toBe(0);
      expect(second.starts).toEqual([]);
      expect(secondWiring.delivered).toEqual([]);

      const secondChat = mountChat({ ...journey, agent: second.agent });
      close = secondChat.unmount;
      const secondView = secondChat.view;
      await testing.waitFor(() => {
        if (secondView.queryAllByTestId("plan-card").length !== 1) {
          throw new Error("The stored plan card is not shown once.");
        }
      }, { timeout: 5_000 });
      const reopenedRegion = testing.within(secondView.getByTestId("plan-region"));
      expect(reopenedRegion.getByTestId("plan-status").textContent)
        .toBe("Cancelled · 2 of 3 steps completed");
      expect(reopenedRegion.getAllByTestId("plan-step-state").map((node) => node.textContent)).toEqual([
        "Completed",
        "Completed",
        "Not completed"
      ]);
      expect(reopenedRegion.getByTestId("plan-cancel-note")).toBeTruthy();
      expect(reopenedRegion.queryByTestId("plan-start")).toBeNull();
      expect(reopenedRegion.queryByTestId("plan-pause")).toBeNull();
      expect(reopenedRegion.queryByTestId("plan-resume")).toBeNull();
      expect(reopenedRegion.queryByTestId("plan-cancel")).toBeNull();
      expect(secondView.getByTestId("agent-undo-turn").textContent).toBe("Undo this turn");
      expect(testing.within(secondView.getByTestId("agent-approval")).getByText("Expired")).toBeTruthy();
      expect(secondView.queryByTestId("agent-approve")).toBeNull();
      expect(secondView.queryByTestId("agent-deny")).toBeNull();
      expect(secondView.getAllByTestId("agent-message-mode").map((node) => node.textContent)).toEqual([
        "Discuss",
        "Discuss",
        "Edit",
        "Edit",
        "Edit",
        "Edit",
        "Edit",
        "Edit"
      ]);
      assertOneModelChooser(secondView);
      assertNoGenericCards(secondView);
      expect(secondView.getAllByTestId("plan-card")).toHaveLength(1);
      expect(secondView.queryByText("plan_step")).toBeNull();
      expect(secondView.queryByText("propose_plan")).toBeNull();
      expect(document.body.textContent).not.toContain(proposed.id);

      const reopenedThread = await storedThread(reopened, journey.bookId, firstThreadId);
      const reopenedPlan = reopenedThread.plans.at(-1);
      expect(reopenedPlan).toEqual(cancelledPlan);
      expect(reopenedThread.checkpointTurns).toEqual(cancelledThread.checkpointTurns);
      expect(reopenedThread.messages.flatMap((message) => message.parts).find(
        (part) => part.type === "approval" && part.name === "overwrite_chapter"
      )).toMatchObject({ status: "expired" });
      const reopenedChapter = await reopened.readChapter(journey.bookId, journey.chapterId);
      expect(reopenedChapter.content).toBe(cancelledChapter.content);
      expect(reopenedChapter.hash).toBe(cancelledChapter.hash);
      expect(secondWiring.factoryCalls()).toBe(0);
      expect(second.starts).toEqual([]);
      expect(secondWiring.delivered).toEqual([]);
    } finally {
      close?.();
      await journey.cleanup();
    }
  }, 20_000);
});


test("Workspace chapter quest: real Agent edit reloads the mounted editor and chapter switches preserve saved bytes", async () => {
  const literal = "A literal $& lantern shone.";
  const journey = await createJourney((chapterId) => [
    toolStream([{ name: "replace_in_chapter", input: { chapterId, find: BASELINE.trim(), replace: literal } }]),
    replyStream("Replaced that exact passage.")
  ]);
  let mounted: ReturnType<typeof mountWorkspace> | undefined;
  let completed = false;
  try {
    const before = await journey.library.readChapter(journey.bookId, journey.chapterId);
    const other = await journey.library.createChapter(journey.bookId, { title: "Other light", content: BASELINE });
    const beforeBytes = await chapterBytes(journey, before);
    const otherBytes = await chapterBytes(journey, other);
    mounted = mountWorkspace(journey);
    const { view } = mounted;
    await selectChapter(view, before);
    testing.fireEvent.click(view.getByTestId("toggle-chat"));
    await send(journey, view, "edit", "Replace that literal passage only in the open chapter.");
    const edited = await journey.library.readChapter(journey.bookId, before.id);
    expect(edited.content).toBe(`${literal}\n`);
    expect(edited.version).toBe(before.version + 1);
    expect(await chapterBytes(journey, edited)).not.toEqual(beforeBytes);
    expect(journey.starts.at(-1)).toMatchObject({ bookId: journey.bookId, chapterId: before.id, mode: "edit" });
    expect(journey.delivered.find((event) => event.type === "done")).toMatchObject({ changed: 1, undoAvailable: true });
    await testing.waitFor(() => expect(renderedManuscript(view)).toBe(edited.content));
    expect(mounted.saves).toHaveLength(0);
    await selectChapter(view, other);
    expect(await journey.library.readChapter(journey.bookId, other.id)).toEqual(other);
    expect(await chapterBytes(journey, other)).toEqual(otherBytes);
    await selectChapter(view, edited);
    expect(await journey.library.readChapter(journey.bookId, before.id)).toEqual(edited);
    expect(mounted.notices).toEqual([]);
    expect(await journey.library.listConflicts(journey.bookId)).toEqual([]);
    expect(journey.factoryCalls()).toBe(1);
    expect(journey.model.doStreamCalls).toHaveLength(2);
    completed = true;
  } finally {
    mounted?.unmount();
    // Do not remove a failed fixture underneath a late editor save or pending turn.
    const unsettled = journey.turns.some((turnId) => !journey.delivered.some(event =>
      event.turnId === turnId && (event.type === "done" || event.type === "error" || event.type === "stopped")));
    if (!completed || unsettled) {
      await journey.runtime.stopBook(journey.bookId);
      console.warn("[test] Retaining unresolved synthetic chapter quest fixture:", journey.root);
    } else await journey.cleanup();
  }
}, 20_000);


test("Workspace chapter quest: three precise edits in a 3k-word chapter and an author save survive chapter switches", async () => {
  const anchors = ["Opening lamp anchor.", "Middle tide anchor.", "Closing gate anchor."] as const;
  const literals = ["Opening $& lamp stayed lit.", "Middle $$ tide carried a café note.", "Closing $' gate stood ajar."] as const;
  const block = (word: string) => Array.from({ length: 997 }, () => word).join(" ");
  const initial = `${anchors[0]} ${block("harbor")}\n\n${anchors[1]} ${block("lantern")}\n\n${block("shore")} ${anchors[2]}\n`;
  const journey = await createJourney((chapterId) => anchors.flatMap((find, index) => [
    toolStream([{ name: "replace_in_chapter", input: { chapterId, find, replace: literals[index] } }]),
    replyStream(`Replaced passage ${index + 1}.`)
  ]), initial);
  let mounted: ReturnType<typeof mountWorkspace> | undefined;
  let completed = false;
  try {
    let current = await journey.library.readChapter(journey.bookId, journey.chapterId);
    expect(current.wordCount).toBe(3000);
    const other = await journey.library.createChapter(journey.bookId, { title: "Untouched chapter", content: anchors.join("\n") });
    const otherBytes = await chapterBytes(journey, other);
    let expected = initial;
    mounted = mountWorkspace(journey);
    const { view } = mounted;
    await selectChapter(view, current);
    testing.fireEvent.click(view.getByTestId("toggle-chat"));
    for (const [index, anchor] of anchors.entries()) {
      const prior = current;
      const priorBytes = await chapterBytes(journey, prior);
      const literal = literals[index]!;
      expected = expected.replace(anchor, () => literal); // JS replacement tokens are literal author text.
      await send(journey, view, "edit", `Replace only “${anchor}” with “${literal}” in this chapter.`);
      current = await journey.library.readChapter(journey.bookId, current.id);
      expect(current.content).toBe(expected);
      expect(current.version).toBe(prior.version + 1);
      expect(await chapterBytes(journey, current)).not.toEqual(priorBytes);
      await testing.waitFor(() => expect(renderedManuscript(view)).toBe(expected));
      expect(journey.starts.at(-1)).toMatchObject({ bookId: journey.bookId, chapterId: current.id, mode: "edit" });
      expect(journey.delivered.find(event => event.turnId === journey.turns.at(-1) && event.type === "done"))
        .toMatchObject({ changed: 1, undoAvailable: true });
      expect(await journey.library.readChapter(journey.bookId, other.id)).toEqual(other);
      expect(await chapterBytes(journey, other)).toEqual(otherBytes);
      await selectChapter(view, other);
      await selectChapter(view, current);
    }
    expect(mounted.saves).toHaveLength(0);
    const userText = `${expected}\nThe author left a final handwritten note.\n`;
    const beforeAuthor = current;
    // The author types into the production editor; switching chapters must flush the real save.
    testing.fireEvent.change(view.getByTestId("manuscript-text"), { target: { value: userText } });
    await selectChapter(view, other);
    current = await journey.library.readChapter(journey.bookId, current.id);
    expect(current.content).toBe(userText);
    expect(current.version).toBe(beforeAuthor.version + 1);
    expect(mounted.saves).toHaveLength(1);
    expect(mounted.saves[0]).toMatchObject({ bookId: journey.bookId, chapterId: current.id,
      baseVersion: beforeAuthor.version, baseHash: beforeAuthor.hash, content: userText });
    const finalBytes = await chapterBytes(journey, current);
    await selectChapter(view, current);
    expect(await chapterBytes(journey, current)).toEqual(finalBytes);
    expect(await journey.library.readChapter(journey.bookId, other.id)).toEqual(other);
    expect(await chapterBytes(journey, other)).toEqual(otherBytes);
    expect(await journey.library.listConflicts(journey.bookId)).toEqual([]);
    expect(mounted.notices).toEqual([]);
    expect(journey.model.doStreamCalls).toHaveLength(6);
    expect(journey.factoryCalls()).toBe(3);

    // The actual three successful Edit attempts belong to one retained conversation.
    const threadIds = (await journey.library.threads.list(journey.bookId)).map((thread) => thread.id);
    expect(threadIds).toHaveLength(1);
    const threadId = threadIds[0];
    if (!threadId) throw new Error("Missing chapter quest conversation");
    const prior = await journey.library.threads.readSnapshot(journey.bookId, threadId);
    if (!prior) throw new Error("Missing checked chapter quest thread");
    expect(prior.thread.messages.map((message) => [message.role, message.mode])).toEqual([
      ["user", "edit"], ["assistant", "edit"], ["user", "edit"], ["assistant", "edit"], ["user", "edit"], ["assistant", "edit"]
    ]);
    const assistantTurns = prior.thread.messages.filter((message) => message.role === "assistant").map((message) => message.turnId);
    expect(new Set(assistantTurns).size).toBe(3);
    expect(assistantTurns).toEqual(journey.turns);
    expect(prior.thread.checkpointTurns).toEqual(journey.turns);
    expect(prior.thread.plans).toEqual([]);
    expect(new Set(prior.thread.messages.map((message) => message.id)).size).toBe(6);

    // Inventory only the exact disposable book's thread and checkpoint files, including raw
    // entries the public list could skip. Do not mistake unchanged list counts for no writes.
    const bookDirectory = join(journey.root, "books", journey.bookId);
    const inventory = async (directory: string) => {
      const handle = await opendir(directory);
      const entries: Array<{ name: string; bytes: Buffer }> = [];
      try {
        for (let entry = await handle.read(); entry; entry = await handle.read()) {
          if (!entry.isFile() || !entry.name.endsWith(".json") || entries.length >= 8) {
            throw new Error("Unexpected chapter quest fixture file");
          }
          entries.push({ name: entry.name, bytes: await readFile(join(directory, entry.name)) });
        }
      } finally {
        await handle.close();
      }
      return entries.sort((left, right) => left.name.localeCompare(right.name));
    };
    const rawThreadDirectory = join(bookDirectory, "threads");
    const rawCheckpointDirectory = join(bookDirectory, ".studio", "checkpoints");
    const threadFiles = await inventory(rawThreadDirectory);
    const checkpointFiles = await inventory(rawCheckpointDirectory);
    expect(threadFiles.map((entry) => entry.name)).toEqual([`${threadId}.json`]);
    expect(createHash("sha256").update(threadFiles[0]!.bytes).digest("hex")).toBe(prior.baseHash);
    expect(checkpointFiles).toHaveLength(3);
    const bookBytes = await readFile(join(bookDirectory, "book.json"));

    mounted.unmount();
    mounted = undefined;
    const reopened = await Library.open(journey.root);
    const coldWiring = createRuntime(reopened, journey.model);
    const coldBridge = createBridge(reopened, coldWiring);
    expect((await reopened.threads.list(journey.bookId)).map((thread) => thread.id)).toEqual(threadIds);
    const coldRead = await coldWiring.runtime.readThread(journey.bookId, threadId);
    expect(coldRead.thread).toEqual(prior.thread);
    expect(coldRead.planRuntime).toBeNull();
    const coldMounted = mountWorkspace({ ...journey, library: reopened, agent: coldBridge.agent });
    mounted = coldMounted;
    const coldView = coldMounted.view;
    await selectChapter(coldView, current);
    testing.fireEvent.click(coldView.getByTestId("toggle-chat"));
    await testing.waitFor(() => {
      for (let index = 1; index <= 3; index += 1) {
        expect(coldView.getAllByText(`Replaced passage ${index}.`, { exact: true })).toHaveLength(1);
      }
      expect(coldView.queryByTestId("chat-stop")).toBeNull();
    }, { timeout: 5_000 });
    await selectChapter(coldView, other);
    await selectChapter(coldView, current);
    expect(coldMounted.saves).toEqual([]);
    expect(coldMounted.notices).toEqual([]);
    mounted.unmount();
    mounted = undefined;
    expect(coldWiring.factoryCalls()).toBe(0);
    expect(coldBridge.starts).toEqual([]);
    expect(coldBridge.turns).toEqual([]);
    expect(coldBridge.stops).toEqual([]);
    expect(coldWiring.delivered).toEqual([]);
    expect(journey.model.doStreamCalls).toHaveLength(6);
    expect(await reopened.readChapter(journey.bookId, current.id)).toEqual(current);
    expect(await reopened.readChapter(journey.bookId, other.id)).toEqual(other);
    expect(await chapterBytes(journey, current)).toEqual(finalBytes);
    expect(await chapterBytes(journey, other)).toEqual(otherBytes);
    expect(await readFile(join(bookDirectory, "book.json"))).toEqual(bookBytes);
    expect((await reopened.threads.list(journey.bookId)).map((thread) => thread.id)).toEqual(threadIds);
    expect(await reopened.threads.readSnapshot(journey.bookId, threadId)).toEqual(prior);
    expect(await inventory(rawThreadDirectory)).toEqual(threadFiles);
    expect(await inventory(rawCheckpointDirectory)).toEqual(checkpointFiles);
    expect(await reopened.listConflicts(journey.bookId)).toEqual([]);
    completed = true;
  } finally {
    mounted?.unmount();
    const unsettled = journey.turns.some((turnId) => !journey.delivered.some(event =>
      event.turnId === turnId && (event.type === "done" || event.type === "error" || event.type === "stopped")));
    if (!completed || unsettled) {
      await journey.runtime.stopBook(journey.bookId);
      console.warn("[test] Retaining unresolved synthetic chapter quest fixture:", journey.root);
    } else await journey.cleanup();
  }
}, 20_000);


test("ordinary Edit Stop and explicit Discuss Retry retain exact attempts through a cold conversation reopen", async () => {
  const stopPrompt = "Replace the opening only if I approve.";
  const retryPrompt = "Describe the opening without changing it.";
  const guidance = "Keep the original words intact.";
  const reply = "The opening describes a lantern.";
  const journey = await createJourney((chapterId) => [
    toolStream([{ name: "overwrite_chapter", input: { chapterId, content: DISCUSS_WRITE } }]),
    failedStream(),
    replyStream(reply)
  ]);
  let close: (() => void) | null = null;
  let completed = false;
  try {
    const before = await journey.library.readChapter(journey.bookId, journey.chapterId);
    const beforeBytes = await chapterBytes(journey, before);
    const bookPath = join(journey.root, "books", journey.bookId, "book.json");
    const bookBytes = await readFile(bookPath);
    const mounted = mountChat(journey);
    close = mounted.unmount;
    const { view } = mounted;
    await testing.waitFor(() => expect(view.getByTestId("agent-mode")).toHaveProperty("value", "discuss"));
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
    testing.fireEvent.change(view.getByTestId("chat-input"), { target: { value: stopPrompt } });
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-send")); });
    const approval = await view.findByTestId("agent-approval", {}, { timeout: 5_000 });
    const stoppedTurn = journey.turns[0];
    if (!stoppedTurn) throw new Error("Missing actual ordinary Edit turn");
    expect(journey.starts).toHaveLength(1);
    expect(journey.starts[0]).toMatchObject({ mode: "edit", prompt: stopPrompt });
    expect(journey.starts[0]).not.toHaveProperty("plan");
    expect(journey.delivered.find((event) => event.type === "approval" && event.turnId === stoppedTurn))
      .toMatchObject({ name: "overwrite_chapter" });
    expect(testing.within(approval).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(view.queryByTestId("chat-send") === null).toBe(true);
    expect(journey.stops).toEqual([]);
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-stop")); });
    await testing.waitFor(() => {
      expect(journey.delivered.some((event) => event.turnId === stoppedTurn && event.type === "stopped")).toBe(true);
      expect(view.queryByText("Stopped · 0 chapters changed") !== null).toBe(true);
      expect(view.queryByTestId("chat-stop") === null).toBe(true);
    }, { timeout: 5_000 });
    expect(journey.stops).toEqual([stoppedTurn]);
    expect(journey.starts).toHaveLength(1);
    expect(journey.cancelPlanCalls()).toBe(0);
    expect(journey.model.doStreamCalls).toHaveLength(1);
    expect(journey.delivered.filter((event) => event.turnId === stoppedTurn &&
      (event.type === "done" || event.type === "stopped" || event.type === "error")))
      .toEqual([expect.objectContaining({ type: "stopped", turnId: stoppedTurn, changed: 0 })]);
    expect(view.queryByTestId("agent-retry-request") === null).toBe(true);
    expect(testing.within(view.getByTestId("agent-approval")).getByText("Expired")).toBeTruthy();
    expect(view.queryByTestId("agent-approve") === null).toBe(true);
    const threadId = (await journey.library.threads.list(journey.bookId))[0]?.id;
    if (!threadId) throw new Error("Missing stored ordinary conversation");
    const stopped = await storedThread(journey.library, journey.bookId, threadId);
    expect(stopped.messages.map((message) => [message.role, message.mode])).toEqual([
      ["user", "edit"], ["assistant", "edit"]
    ]);
    expect(stopped.messages[1]).toMatchObject({ turnId: stoppedTurn });
    expect(stopped.messages[1]?.parts).toContainEqual(expect.objectContaining({ type: "error", code: "stopped" }));
    expect(stopped.messages[1]?.parts).toContainEqual(expect.objectContaining({ type: "approval", status: "expired" }));
    expect(stopped.checkpointTurns).toEqual([]);

    expect(view.getByTestId("agent-mode")).toHaveProperty("value", "discuss");
    const optionsLauncher = view.getByTestId("agent-turn-options");
    optionsLauncher.focus();
    await testing.act(async () => { testing.fireEvent.click(optionsLauncher); });
    const options = testing.within(await view.findByRole("dialog", { name: "Turn options" }));
    testing.fireEvent.change(options.getByTestId("agent-guidance"), { target: { value: guidance } });
    await testing.act(async () => { testing.fireEvent.click(options.getByTestId("agent-options-done")); });
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Turn options" }) === null).toBe(true));
    testing.fireEvent.change(view.getByTestId("chat-input"), { target: { value: retryPrompt } });
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-send")); });
    const retryButton = await view.findByTestId("agent-retry-request", {}, { timeout: 5_000 });
    const failedTurn = journey.turns[1];
    if (!failedTurn) throw new Error("Missing actual failed Discuss turn");
    expect(journey.starts).toHaveLength(2);
    expect(journey.starts[1]).toMatchObject({ mode: "discuss", threadId, prompt: retryPrompt, guidance });
    expect(journey.factoryCalls()).toBe(2);
    expect(journey.model.doStreamCalls).toHaveLength(2);
    expect(journey.delivered.filter((event) => event.turnId === failedTurn &&
      (event.type === "done" || event.type === "stopped" || event.type === "error")))
      .toEqual([expect.objectContaining({ type: "error", turnId: failedTurn, changed: 0 })]);
    const failed = await storedThread(journey.library, journey.bookId, threadId);
    expect(failed.messages.slice(0, 2)).toEqual(stopped.messages);
    expect(failed.messages.map((message) => [message.role, message.mode])).toEqual([
      ["user", "edit"], ["assistant", "edit"], ["user", "discuss"], ["assistant", "discuss"]
    ]);
    const request = failed.messages[2], failedAnswer = failed.messages[3];
    if (!request || !failedAnswer) throw new Error("Missing persisted failed request");
    expect(request.parts).toContainEqual({ type: "text", text: retryPrompt });
    expect(request.parts).toContainEqual({ type: "guidance", text: guidance });
    expect(failedAnswer.turnId).toBe(failedTurn);
    expect(failedAnswer.parts.some((part) => part.type === "error")).toBe(true);
    expect(await chapterBytes(journey, before)).toEqual(beforeBytes);
    expect(await readFile(bookPath)).toEqual(bookBytes);

    await testing.act(async () => { testing.fireEvent.click(retryButton); });
    await testing.waitFor(() => {
      // Streaming text may arrive before the terminal event and before Stop retires.
      // Keep each failed poll primitive so Bun never recursively formats the live DOM.
      const current = journey.turns[2];
      expect(typeof current === "string" && journey.delivered.some((event) => event.turnId === current && event.type === "done")).toBe(true);
      expect(view.queryByText(reply) !== null).toBe(true);
      expect(view.queryByTestId("chat-stop") === null).toBe(true);
      expect(view.queryByTestId("agent-retry-request") === null).toBe(true);
    }, { timeout: 5_000 });
    const retriedTurn = journey.turns[2];
    if (!retriedTurn) throw new Error("Missing actual retried Discuss turn");
    expect(new Set([stoppedTurn, failedTurn, retriedTurn]).size).toBe(3);
    expect(journey.starts).toHaveLength(3);
    expect(journey.starts[2]).toEqual(journey.starts[1]);
    expect(journey.stops).toEqual([stoppedTurn]);
    expect(journey.factoryCalls()).toBe(3);
    expect(journey.model.doStreamCalls).toHaveLength(3);
    expect(journey.delivered.filter((event) => event.turnId === retriedTurn &&
      (event.type === "done" || event.type === "stopped" || event.type === "error")))
      .toEqual([expect.objectContaining({ type: "done", turnId: retriedTurn, changed: 0 })]);
    const retried = await storedThread(journey.library, journey.bookId, threadId);
    expect(retried.messages.slice(0, 4)).toEqual(failed.messages);
    expect(retried.messages).toHaveLength(5);
    expect(new Set(retried.messages.map((message) => message.id)).size).toBe(5);
    expect(retried.messages[4]).toMatchObject({ role: "assistant", mode: "discuss", turnId: retriedTurn });
    expect(retried.messages[4]?.parts).toContainEqual({ type: "text", text: reply });
    expect(retried.checkpointTurns).toEqual([]);
    expect(retried.plans).toEqual([]);
    expect(await journey.library.listConflicts(journey.bookId)).toEqual([]);

    mounted.unmount();
    close = null;
    const reopened = await Library.open(journey.root);
    const coldWiring = createRuntime(reopened, journey.model);
    const coldBridge = createBridge(reopened, coldWiring);
    const coldRead = await coldWiring.runtime.readThread(journey.bookId, threadId);
    expect(coldRead.thread).toEqual(retried);
    expect(coldRead.planRuntime).toBeNull();
    const coldChat = mountChat({ ...journey, agent: coldBridge.agent });
    close = coldChat.unmount;
    await testing.waitFor(() => {
      expect(coldChat.view.getByText(reply)).toBeTruthy();
      expect(coldChat.view.getAllByText(retryPrompt)).toHaveLength(1);
      expect(coldChat.view.getByText(stopPrompt)).toBeTruthy();
      expect(coldChat.view.getAllByTestId("agent-message-mode").map((node) => node.textContent)).toEqual([
        "Edit", "Edit", "Discuss", "Discuss", "Discuss"
      ]);
    }, { timeout: 5_000 });
    expect(coldChat.view.queryByTestId("chat-stop") === null).toBe(true);
    expect(coldChat.view.queryByTestId("agent-retry-request") === null).toBe(true);
    expect(coldWiring.factoryCalls()).toBe(0);
    expect(coldBridge.starts).toEqual([]);
    expect(coldBridge.stops).toEqual([]);
    expect(coldWiring.delivered).toEqual([]);
    expect(journey.model.doStreamCalls).toHaveLength(3);
    expect(await reopened.readChapter(journey.bookId, journey.chapterId)).toEqual(before);
    expect(await chapterBytes(journey, before)).toEqual(beforeBytes);
    expect(await readFile(bookPath)).toEqual(bookBytes);
    expect(await reopened.listConflicts(journey.bookId)).toEqual([]);
    completed = true;
  } finally {
    close?.();
    if (completed) await journey.cleanup();
    else {
      await journey.runtime.stopBook(journey.bookId);
      console.warn("[test] Retaining unresolved synthetic ordinary Agent journey fixture.");
    }
  }
}, 20_000);


/** JMC189: a synthetic capture/STT port with real disposable Library/AgentRuntime receipts.
 * No native authority: the fixture alone publishes checked source changes to its in-process facts.
 */
test("confirmed Hands-free Discuss revokes a changed saved source before dispatch and cold-reopens only a fresh exact turn", async () => {
  const rejectedWords = "Synthetic words from the old saved source.";
  const confirmedWords = "Describe the current synthetic lantern.";
  const reply = "Synthetic current-source response.";
  const journey = await createJourney((chapterId) => [
    toolStream([{ name: "read_chapter", input: { chapterId } }]),
    replyStream(reply)
  ]);
  const { library, bookId, chapterId } = journey;
  const voiceStarts: AgentTurnInput[] = [];
  const voiceTurns: string[] = [];
  let close: (() => void) | null = null;
  let releaseFlush: () => void = () => {};
  const flush = new Promise<void>((resolve) => { releaseFlush = resolve; });
  let flushes = 0;
  let completed = false;
  const libraryId = createHash("sha256").update(journey.root, "utf8").digest("hex");
  const sourceDigest = (chapter: Chapter) =>
    createHash("sha256").update(JSON.stringify([libraryId, bookId, chapter.id, chapter.version, chapter.hash]), "utf8").digest("hex");

  function host(threadId: string, chapter: Chapter, text: string, generation: number) {
    const identity = { hostId: "synthetic-host", windowId: "synthetic-window", frameId: "synthetic-frame",
      origin: "file://", libraryId };
    const grant = { grantId: `synthetic-grant-${generation}`, sessionId: `synthetic-session-${generation}`,
      generation, hostId: identity.hostId, windowId: identity.windowId, frameId: identity.frameId,
      origin: identity.origin, active: true, audioOnly: true, expiresAt: 60_000 };
    const route = { connectionId: "conn_synthetic", provider: "openrouter", model: "synthetic-model",
      destination: "synthetic", voice: null, revision: 1 };
    let facts: HandsFreeSnapshot = { hostRevision: 1, identity, routes: { stt: route, tts: null, agent: route },
      grant, sourceDigest: sourceDigest(chapter), available: true, visible: true, unlocked: true };
    const listeners = new Set<(revision: number) => void>();
    let segment: ((event: { segmentId: number }) => void) | null = null;
    let retiredSegment: ((event: { segmentId: number }) => void) | null = null;
    let captureOpen = false;
    let captureStarts = 0;
    let transcriptions = 0;
    let observedCurrentScope = false;
    const port: HandsFreePort = {
      qualification: "synthetic-in-process-v1",
      currentRevision: () => facts.hostRevision,
      onFactsChanged(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      snapshot: async (scope) => {
        // Passive fixture readiness only: the real mounted HandsFree owner receives the
        // selected thread after ChatPanel's asynchronous saved-thread read commits.
        if (scope.bookId === bookId && scope.chapterId === chapterId && scope.threadId === threadId && scope.mode === "discuss") {
          observedCurrentScope = true;
        }
        return facts;
      },
      now: () => 1_000,
      admit(input, start) {
        if (input.revision !== facts.hostRevision || !facts.available || !facts.visible || !facts.unlocked ||
            facts.identity !== identity || facts.grant !== grant || !facts.sourceDigest ||
            input.scope.bookId !== bookId || input.scope.chapterId !== chapterId ||
            input.scope.threadId !== threadId || input.scope.mode !== "discuss") return { admitted: false };
        return { admitted: true, value: start() };
      },
      async startCapture(token) {
        if (captureOpen || token.sessionId !== grant.sessionId || token.generation !== generation) {
          return { ok: false, reason: "Synthetic capture owner mismatch" };
        }
        captureOpen = true;
        captureStarts++;
        return { ok: true };
      },
      async stopCapture(token) {
        if (token.sessionId !== grant.sessionId || token.generation !== generation) {
          return { ok: false, reason: "Synthetic capture owner mismatch" };
        }
        captureOpen = false;
        return { ok: true };
      },
      async transcribeSegment() {
        if (captureOpen) return { ok: false, reason: "Synthetic capture is still open" };
        transcriptions++;
        return { ok: true, text };
      },
      async startAgent(request) {
        voiceStarts.push(structuredClone(request));
        if (request.bookId !== bookId || request.chapterId !== chapterId || request.threadId !== threadId ||
            request.mode !== "discuss" || request.plan || request.planProposal || request.prompt !== text) {
          return { ok: false, error: { code: "synthetic-scope", message: "Unexpected synthetic voice request" } };
        }
        const outcome = await wrap(() => journey.runtime.start(request));
        if (outcome.ok) voiceTurns.push(outcome.data.turnId);
        return outcome;
      },
      onSegment(listener) {
        segment = listener;
        retiredSegment = listener;
        return () => { if (segment === listener) segment = null; };
      }
    };
    return {
      port,
      emit: () => segment?.({ segmentId: 1 }),
      late: () => retiredSegment?.({ segmentId: 2 }),
      counts: () => ({ captureStarts, transcriptions }),
      observedCurrentScope: () => observedCurrentScope,
      open: () => captureOpen,
      publishCheckedSource(next: Chapter) {
        captureOpen = false; // The synthetic host independently closes on its own fact loss.
        facts = { ...facts, hostRevision: facts.hostRevision + 1, sourceDigest: sourceDigest(next) };
        for (const listener of [...listeners]) listener(facts.hostRevision);
      }
    };
  }

  function mounted(threadId: string, port: HandsFreePort, before: () => Promise<void>) {
    (window as unknown as { studio: unknown }).studio = { platform: "linux", agent: journey.agent };
    const render = testing.render(React.createElement(ChatPanel, {
      bookId, chapterId, openThreadId: threadId, handsFreePort: port,
      onClose: () => {}, onBeforeSend: before, onChanged: () => {}, onReconnect: () => {},
      onChooseModel: () => {}, onChooseTurnModel: () => {}, onTurnModelUsed: () => {}, onNotice: () => {}
    }));
    return { view: testing.within(document.body), unmount: render.unmount };
  }

  // Public indexes cannot prove that raw invalid records were not written. Count only bounded
  // disposable fixture entries, distinguishing absence from an empty directory.
  async function directoryCount(path: string): Promise<number | null> {
    let directory: Awaited<ReturnType<typeof opendir>>;
    try {
      directory = await opendir(path);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
    try {
      let count = 0;
      while (await directory.read()) {
        if (++count > 64) throw new Error("Unexpected synthetic fixture directory inventory");
      }
      return count;
    } finally {
      await directory.close();
    }
  }

  async function sourceArtifactInventory() {
    return {
      checkpoints: await directoryCount(join(journey.root, "books", bookId, ".studio", "checkpoints")),
      bookConflicts: await directoryCount(join(journey.root, "books", bookId, "conflicts")),
      rootConflicts: await directoryCount(join(journey.root, "conflicts"))
    };
  }

  async function begin(view: View, owner: ReturnType<typeof host>, text: string) {
    await testing.act(async () => {});
    // Do not manufacture a stale Turn options handoff while the saved-thread read is
    // still binding the real selected conversation. The actual dialog path remains required.
    await testing.waitFor(() => expect(owner.observedCurrentScope()).toBe(true));
    const launcher = view.getByTestId("agent-turn-options");
    launcher.focus();
    await testing.act(async () => { testing.fireEvent.click(launcher); });
    const options = testing.within(await view.findByRole("dialog", { name: "Turn options" }));
    await testing.act(async () => { testing.fireEvent.click(options.getByTestId("open-hands-free")); });
    await view.findByRole("dialog", { name: "Hands-free Discuss" });
    await testing.waitFor(() => expect((view.getByTestId("hands-free-start") as HTMLButtonElement).disabled).toBe(false));
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("hands-free-start")); });
    await testing.waitFor(() => expect(view.getByTestId("hands-free-status").textContent).toContain("Listening"));
    await testing.act(async () => owner.emit());
    await testing.waitFor(() => expect((view.getByTestId("hands-free-draft") as HTMLTextAreaElement).value).toBe(text));
    expect(owner.counts()).toEqual({ captureStarts: 1, transcriptions: 1 });
    expect(voiceStarts).toEqual([]);
  }

  try {
    const original = await library.readChapter(bookId, chapterId);
    const neighbor = await library.createChapter(bookId, { title: "Neighbor", content: "Untouched synthetic neighbor.\n" });
    const rawArtifacts = await sourceArtifactInventory();
    expect(Object.values(rawArtifacts).every((count) => count === null || count === 0)).toBe(true);
    const threadsDirectory = join(journey.root, "books", bookId, "threads");
    const initialThreadCount = await directoryCount(threadsDirectory);
    expect(initialThreadCount === null || initialThreadCount === 0).toBe(true);
    expect(await library.threads.list(bookId)).toEqual([]);
    const oldThread = await library.threads.create(bookId, "Old source conversation");
    const oldThreadCount = await directoryCount(threadsDirectory);
    expect(oldThreadCount).toBe(1);
    expect((await library.threads.list(bookId)).map((thread) => thread.id)).toEqual([oldThread.id]);
    const first = host(oldThread.id, original, rejectedWords, 1);
    const a = mounted(oldThread.id, first.port, async () => { flushes++; await flush; });
    close = a.unmount;
    await begin(a.view, first, rejectedWords);
    await testing.act(async () => { testing.fireEvent.click(a.view.getByTestId("hands-free-confirm")); });
    await testing.waitFor(() => expect(flushes).toBe(1));
    expect(voiceStarts).toEqual([]);
    const external = await Library.open(journey.root);
    const edited = await external.saveChapter(bookId, chapterId, "The author updated the synthetic source.\n",
      { baseVersion: original.version, baseHash: original.hash });
    if (edited.status !== "saved") throw new Error("Missing independent checked source revision");
    expect(edited.chapter.version).toBe(original.version + 1);
    expect(edited.chapter.hash).not.toBe(original.hash);
    await testing.act(async () => { first.publishCheckedSource(edited.chapter); releaseFlush(); });
    await testing.waitFor(() => {
      expect(a.view.queryByTestId("hands-free-confirm") === null).toBe(true);
      expect(a.view.queryByTestId("agent-retry-request") === null).toBe(true);
      expect(a.view.queryAllByText(rejectedWords).length > 0).toBe(true);
      expect(a.view.queryAllByText("The voice session ended before dispatch. Nothing was sent.").length > 0).toBe(true);
    });
    expect(voiceStarts).toEqual([]);
    expect(journey.starts).toEqual([]);
    expect(journey.factoryCalls()).toBe(0);
    expect(journey.model.doStreamCalls).toHaveLength(0);
    expect((await storedThread(library, bookId, oldThread.id)).messages).toEqual([]);
    expect((await library.threads.list(bookId)).map((thread) => thread.id)).toEqual([oldThread.id]);
    expect(await directoryCount(threadsDirectory)).toBe(oldThreadCount);
    expect(await sourceArtifactInventory()).toEqual(rawArtifacts);
    expect(first.open()).toBe(false);
    a.unmount();
    close = null;
    await testing.act(async () => first.late());
    expect(voiceStarts).toEqual([]);

    const current = await library.readChapter(bookId, chapterId);
    expect(current).toEqual(edited.chapter);
    const currentBytes = await chapterBytes(journey, current);
    const neighborBytes = await chapterBytes(journey, neighbor);
    const bookPath = join(journey.root, "books", bookId, "book.json");
    const bookBytes = await readFile(bookPath);
    const newThread = await library.threads.create(bookId, "Fresh source conversation");
    expect(newThread.id).not.toBe(oldThread.id);
    const expectedThreadIds = [oldThread.id, newThread.id].sort();
    expect((await library.threads.list(bookId)).map((thread) => thread.id).sort()).toEqual(expectedThreadIds);
    expect(await directoryCount(threadsDirectory)).toBe(2);
    const second = host(newThread.id, current, confirmedWords, 2);
    const b = mounted(newThread.id, second.port, async () => { flushes++; });
    close = b.unmount;
    await begin(b.view, second, confirmedWords);
    await testing.act(async () => { first.late(); testing.fireEvent.click(b.view.getByTestId("hands-free-confirm")); });
    await testing.waitFor(() => {
      const turn = voiceTurns[0];
      expect(typeof turn === "string" && journey.delivered.some((event) => event.turnId === turn && event.type === "done")).toBe(true);
      expect(b.view.queryAllByText(reply).length > 0).toBe(true);
      expect(b.view.queryByTestId("hands-free-stop-turn") === null).toBe(true);
    }, { timeout: 5_000 });
    expect(flushes).toBe(2);
    expect(voiceStarts).toHaveLength(1);
    expect(voiceStarts[0]).toMatchObject({ bookId, chapterId, threadId: newThread.id, mode: "discuss", prompt: confirmedWords });
    expect(voiceStarts[0]).not.toHaveProperty("plan");
    expect(voiceStarts[0]).not.toHaveProperty("planProposal");
    expect(voiceTurns).toHaveLength(1);
    expect(journey.starts).toEqual([]);
    expect(journey.factoryCalls()).toBe(1);
    expect(journey.model.doStreamCalls).toHaveLength(2);
    for (const call of journey.model.doStreamCalls) {
      expect(call.tools?.map((tool) => tool.name).sort()).toEqual([...READ_TOOL_NAMES].sort());
    }
    const expectedRead = {
      ok: true, message: `Read “${current.title}”.`, id: chapterId,
      title: current.title, wordCount: current.wordCount, text: current.content
    };
    const readEvents = journey.delivered.filter((event) => event.type === "tool" && event.status === "end");
    expect(readEvents).toEqual([expect.objectContaining({
      type: "tool", status: "end", turnId: voiceTurns[0], name: "read_chapter",
      output: expectedRead
    })]);
    const readEvent = readEvents[0];
    if (!readEvent || readEvent.type !== "tool") throw new Error("Missing exact Hands-free read receipt");
    expect(readEvent.output).toEqual(expectedRead);
    expect(journey.delivered.filter((event) => event.type === "tool" && event.status === "start"))
      .toEqual([expect.objectContaining({
        type: "tool", status: "start", turnId: voiceTurns[0], id: readEvent.id,
        name: "read_chapter", input: { chapterId }
      })]);
    const continuation = journey.model.doStreamCalls[1]?.prompt.filter((message) => message.role === "tool");
    expect(continuation).toEqual([expect.objectContaining({
      role: "tool", content: [expect.objectContaining({
        type: "tool-result", toolCallId: readEvent.id, toolName: "read_chapter",
        output: { type: "json", value: readEvent.output }
      })]
    })]);
    expect(journey.delivered.filter((event) => event.type === "done" || event.type === "error" || event.type === "stopped"))
      .toEqual([expect.objectContaining({ type: "done", turnId: voiceTurns[0], changed: 0 })]);
    expect(journey.delivered.some((event) => event.type === "approval")).toBe(false);
    await testing.act(async () => { testing.fireEvent.click(b.view.getByTestId("hands-free-stop")); });
    await testing.waitFor(() => expect(b.view.getByTestId("hands-free-status").textContent).toBe("Stopped."));
    expect(second.open()).toBe(false);
    b.unmount();
    close = null;
    await testing.act(async () => { first.late(); second.late(); });
    expect(voiceStarts).toHaveLength(1);

    const reopened = await Library.open(journey.root);
    expect((await reopened.threads.list(bookId)).map((thread) => thread.id).sort()).toEqual(expectedThreadIds);
    expect(await directoryCount(threadsDirectory)).toBe(2);
    const oldCold = await storedThread(reopened, bookId, oldThread.id);
    const freshCold = await storedThread(reopened, bookId, newThread.id);
    expect(oldCold.messages).toEqual([]);
    expect(oldCold.checkpointTurns).toEqual([]);
    expect(freshCold.messages.map((message) => [message.role, message.mode])).toEqual([["user", "discuss"], ["assistant", "discuss"]]);
    expect(freshCold.messages[0]?.parts).toContainEqual({ type: "text", text: confirmedWords });
    expect(freshCold.messages[1]).toMatchObject({ turnId: voiceTurns[0] });
    expect(freshCold.messages[1]?.parts).toContainEqual({ type: "text", text: reply });
    const readParts = freshCold.messages[1]?.parts.filter((part) => part.type === "tool-result");
    expect(readParts).toEqual([expect.objectContaining({
      type: "tool-result", id: readEvent.id, name: "read_chapter",
      output: readEvent.output
    })]);
    expect(journey.model.doStreamCalls).toHaveLength(2);
    expect(freshCold.checkpointTurns).toEqual([]);
    expect(freshCold.plans).toEqual([]);
    expect(await reopened.readChapter(bookId, chapterId)).toEqual(current);
    expect(await reopened.readChapter(bookId, neighbor.id)).toEqual(neighbor);
    expect(await chapterBytes(journey, current)).toEqual(currentBytes);
    expect(await chapterBytes(journey, neighbor)).toEqual(neighborBytes);
    expect(await readFile(bookPath)).toEqual(bookBytes);
    expect(await reopened.listConflicts(bookId)).toEqual([]);
    expect(await sourceArtifactInventory()).toEqual(rawArtifacts);
    expect(voiceStarts).toHaveLength(1);
    expect(journey.factoryCalls()).toBe(1);
    completed = true;
  } finally {
    releaseFlush();
    close?.();
    await journey.runtime.stopBook(bookId);
    if (completed) await journey.cleanup();
    else console.warn("[test] Retaining unresolved synthetic hands-free fixture.");
  }
}, 20_000);

// Hold only the real pinned Radix FocusScope close event on this exact dialog node.
// The original mounted listener is delivered once after the explicit saved-thread barrier.
function holdHandsFreeOptionsClose(dialog: HTMLElement) {
  const eventName = "focusScope.autoFocusOnUnmount";
  const target: Pick<EventTarget, "addEventListener" | "removeEventListener" | "dispatchEvent"> = dialog;
  const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target), dispatch = target.dispatchEvent.bind(target);
  let listener: EventListenerOrEventListenerObject | null = null;
  let held = false;
  const addSpy = spyOn(target, "addEventListener").mockImplementation((type, callback, options) => {
    if (type === eventName) listener = callback;
    add(type, callback, options);
  });
  try {
    const dispatchSpy = spyOn(target, "dispatchEvent").mockImplementation(event => {
      if (event.type === eventName) {
        held = true;
        event.preventDefault();
        return false;
      }
      return dispatch(event);
    });
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      dispatchSpy.mockRestore(); addSpy.mockRestore();
    };
    return {
      ready: () => held && listener !== null,
      replay: () => {
        const callback = listener;
        if (!held || !callback) throw new Error("Missing held options close");
        cleanup();
        listener = null;
        add(eventName, callback);
        try { return dispatch(new window.Event(eventName, { cancelable: true })); }
        finally { remove(eventName, callback); }
      },
      cleanup
    };
  } catch (error) {
    addSpy.mockRestore();
    throw error;
  }
}

test.each(["read-before-click", "read-after-close"] as const)("real saved-thread handoff ordering: %s", async (order) => {
  const journey = await createJourney(() => [replyStream("Unused synthetic response.")]);
  const { bookId, chapterId } = journey;
  let close: (() => void) | null = null;
  let gate: ReturnType<typeof holdHandsFreeOptionsClose> | null = null;
  let releaseRead = () => {};
  const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
  let readReturned = false, observedThread = false, dispatchedRead = false;
  let captureCalls = 0, admissionCalls = 0, sttCalls = 0, voiceCalls = 0;
  try {
    // Read the actual disposable saved thread through the same runtime bridge. Only
    // delivery of its completed result is held; no thread, scope or owner is fabricated.
    const thread = await journey.library.threads.create(bookId, "Synthetic ordering thread");
    const port: HandsFreePort = {
      qualification: "synthetic-in-process-v1",
      currentRevision: () => 1,
      onFactsChanged: () => () => {},
      snapshot: async scope => {
        if (scope.bookId === bookId && scope.chapterId === chapterId && scope.threadId === thread.id && scope.mode === "discuss") {
          observedThread = true;
        }
        return null; // Deliberately no host capability, permission or audio.
      },
      admit() { admissionCalls++; return { admitted: false }; },
      async startCapture() { captureCalls++; return { ok: false }; },
      async stopCapture() { return { ok: false }; },
      async transcribeSegment() { sttCalls++; return { ok: false, reason: "Synthetic disabled" }; },
      async startAgent() { voiceCalls++; return { ok: false, error: { code: "synthetic", message: "Synthetic disabled" } }; },
      onSegment: () => () => {}
    };
    const actualRead = journey.agent.threads.read;
    const agent = { ...journey.agent, threads: { ...journey.agent.threads, read: async (book: string, id: string) => {
      expect([book, id]).toEqual([bookId, thread.id]);
      const result = await actualRead(book, id);
      readReturned = true;
      await readGate;
      dispatchedRead = true;
      return result;
    } } };
    (window as unknown as { studio: unknown }).studio = { platform: "linux", agent };
    const rendered = testing.render(React.createElement(ChatPanel, {
      bookId, chapterId, openThreadId: thread.id, handsFreePort: port,
      onClose: () => {}, onBeforeSend: async () => {}, onChanged: () => {}, onReconnect: () => {},
      onChooseModel: () => {}, onChooseTurnModel: () => {}, onTurnModelUsed: () => {}, onNotice: () => {}
    }));
    close = rendered.unmount;
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(readReturned).toBe(true));
    expect(dispatchedRead).toBe(false);
    expect(observedThread).toBe(false);
    const bindSavedThread = async () => {
      await testing.act(async () => { releaseRead(); });
      await testing.waitFor(() => expect(observedThread).toBe(true));
      expect(dispatchedRead).toBe(true);
    };
    if (order === "read-before-click") await bindSavedThread();
    const launcher = view.getByTestId("agent-turn-options");
    const openOptions = async () => {
      launcher.focus();
      await testing.act(async () => { testing.fireEvent.click(launcher); });
      return view.findByRole("dialog", { name: "Turn options" });
    };
    const options = await openOptions();
    expect(observedThread).toBe(order === "read-before-click");
    gate = holdHandsFreeOptionsClose(options);
    await testing.act(async () => { testing.fireEvent.click(testing.within(options).getByTestId("open-hands-free")); });
    await testing.waitFor(() => expect(!options.isConnected && gate?.ready() === true).toBe(true));
    expect(view.queryByRole("dialog", { name: "Hands-free Discuss" }) === null).toBe(true);
    expect(observedThread).toBe(order === "read-before-click");
    if (order === "read-after-close") await bindSavedThread();
    // The actual retained Radix listener sees current scope at its real deferred handoff.
    // A zero-delay task barrier drains the already scheduled restore, not an extended retry.
    const heldGate = gate;
    let restoreScheduled = 0, restoreDelivered = false;
    await testing.act(async () => {
      // The actual browser method has a numeric handle; do not ask Bun to mock the
      // global Node overload merged onto typeof window by the test type environment.
      const timerTarget: Pick<Window, "setTimeout"> = window;
      const originalTimeout = timerTarget.setTimeout.bind(window);
      // Observe only zero-delay calls synchronously scheduled by this one retained
      // autofocus listener; keep their actual timing and original callback intact.
      const timer = spyOn(timerTarget, "setTimeout").mockImplementation((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (delay === 0 && typeof handler === "function" && args.length === 0) {
          restoreScheduled++;
          return originalTimeout(() => { handler(); restoreDelivered = true; }, delay);
        }
        return originalTimeout(handler, delay, ...args);
      });
      try { expect(heldGate.replay()).toBe(false); }
      finally { timer.mockRestore(); }
      expect(restoreScheduled).toBe(1);
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    });
    expect(restoreDelivered).toBe(true);
    if (order === "read-after-close") {
      expect(view.queryByRole("dialog", { name: "Hands-free Discuss" }) === null).toBe(true);
      // The old visit is refused, but an explicit new action on the current scope works.
      const fresh = await openOptions();
      await testing.act(async () => { testing.fireEvent.click(testing.within(fresh).getByTestId("open-hands-free")); });
    }
    await view.findByRole("dialog", { name: "Hands-free Discuss" });
    expect([captureCalls, admissionCalls, sttCalls, voiceCalls]).toEqual([0, 0, 0, 0]);
    expect(journey.starts).toEqual([]);
    expect(journey.factoryCalls()).toBe(0);
    expect(journey.model.doStreamCalls).toHaveLength(0);
    expect((await storedThread(journey.library, bookId, thread.id)).messages).toEqual([]);
  } finally {
    releaseRead();
    gate?.cleanup();
    close?.();
    await journey.runtime.stopBook(bookId);
    await journey.cleanup();
  }
});
