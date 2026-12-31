/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { agentThreadSchema, type AgentThread } from "@ai-book-studio/core/agent/messages";
import type { AgentEvent } from "@ai-book-studio/core/agent";
import type { AgentThreadRead, Result, ThreadSummary } from "@ai-book-studio/core/ipc";

let testing!: typeof import("@testing-library/react/pure");
let ChatPanel!: typeof import("@ai-book-studio/app/components/ChatPanel").ChatPanel;
let noticeUi!: typeof import("@ai-book-studio/ui/notice");

beforeAll(async () => {
  testing = await mountDom();
  ({ ChatPanel } = await import("@ai-book-studio/app/components/ChatPanel"));
  noticeUi = await import("@ai-book-studio/ui/notice");
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/**
 * Chat composer behavior (spec 012 T012): the author types, sends with Enter,
 * keeps newlines with Shift+Enter, and sees exactly what the run will carry.
 */

const AT = "2026-01-01T00:00:00.000Z";
const BOOK = "book_cmp000001";
const CHAPTER = "ch_cmp000001";
const CHAPTERS = [{ id: CHAPTER, title: "The Painted Door", order: 2 }];

interface ComposerMocks {
  start: ReturnType<typeof mock>;
  stop: ReturnType<typeof mock>;
  onTurnModelUsed: ReturnType<typeof mock>;
  onChanged: ReturnType<typeof mock>;
}

function emptyThread() {
  return agentThreadSchema.parse({
    schemaVersion: 1,
    id: "thread_cmp000001",
    bookId: BOOK,
    title: "A short conversation",
    createdAt: AT,
    updatedAt: AT,
    messages: [],
    checkpointTurns: []
  });
}

function ComposerNoticeHarness({ panel, onNotice }: {
  panel: React.ReactElement<React.ComponentProps<typeof ChatPanel>>;
  onNotice: (error: unknown) => void;
}) {
  const [message, setMessage] = React.useState<string | null>(null);
  return <noticeUi.NoticePresentationProvider message={message} onDismiss={() => setMessage(null)}>
    {React.cloneElement(panel, {
      onNotice: (error: unknown) => {
        onNotice(error);
        setMessage(error instanceof Error ? error.message : String(error));
      },
      notice: <noticeUi.NoticeOutsideDialog placement="inline" />
    })}
  </noticeUi.NoticePresentationProvider>;
}

function renderComposer(
  turnModel: { connectionId: string; modelId: string } | null = null,
  startImpl: ((_request: unknown) => Promise<unknown>) | null = null,
  undoImpl: (() => Promise<unknown>) | null = null,
  seed: AgentThread | null = null,
  onPreviewModels?: () => void,
  fixture?: {
    listThreads: (bookId: string) => Promise<Result<ThreadSummary[]>>;
    readThread?: (bookId: string, threadId: string) => Promise<Result<AgentThreadRead>>;
    platform?: "darwin" | "web";
    onCommit?: React.ProfilerOnRenderCallback;
    presentNotices?: boolean;
    chatSheet?: boolean;
    onClose?: () => void;
    onChooseTurnModel?: (origin: import("@ai-book-studio/app/components/ChatPanel").AgentTurnOptionsOrigin) => void;
  }
): ComposerMocks & {
  onChooseModel: ReturnType<typeof mock>;
  fire: (event: AgentEvent) => void;
  undoLast: ReturnType<typeof mock>;
  approve: ReturnType<typeof mock>;
  listThreads: ReturnType<typeof mock>;
  readThread: ReturnType<typeof mock>;
  rename: ReturnType<typeof mock>;
  onNotice: ReturnType<typeof mock>;
  visit: (bookId: string, chapterId: string) => void;
} {
  const start = mock(
    startImpl ??
      ((_request: unknown) =>
        Promise.resolve({ ok: true, data: { turnId: "turn_cmp000001", threadId: "thread_cmp000001" } }))
  );
  const stop = mock(() => Promise.resolve({ ok: true, data: null }));
  const onTurnModelUsed = mock(() => {});
  const onChanged = mock(() => {});
  const onChooseModel = mock(() => {});
  const undoLast = mock(undoImpl ?? (() => Promise.resolve({ ok: true, data: null })));
  const approve = mock(() => Promise.resolve({ ok: true, data: null }));
  let emit: ((event: AgentEvent) => void) | null = null;
  const listed = seed
    ? [
        {
          id: seed.id,
          title: seed.title,
          createdAt: AT,
          updatedAt: AT,
          messageCount: seed.messages.length,
          preview: ""
        }
      ]
    : [
        {
          id: "thread_cmp000001",
          title: "A short conversation",
          createdAt: AT,
          updatedAt: AT,
          messageCount: 0,
          preview: ""
        }
      ];
  const listThreads = mock(fixture?.listThreads ?? (async () => ({ ok: true as const, data: listed })));
  const readThread = mock(fixture?.readThread ?? (() => Promise.resolve({ ok: true as const, data: { thread: seed ?? emptyThread(), planRuntime: null } })));
  const rename = mock(() => Promise.resolve({ ok: true, data: null }));
  const onNotice = mock((_error: unknown) => {});
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: fixture?.platform ?? "darwin",
    agent: {
      threads: {
        list: listThreads,
        read: readThread,
        fork: mock(() => Promise.resolve({ ok: true, data: emptyThread() })),
        remove: mock(() => Promise.resolve({ ok: true, data: null })),
        rename
      },
      start,
      stop,
      approve,
      undoLast,
      onEvent: mock((handler: (event: AgentEvent) => void) => {
        emit = handler;
        return () => {
          emit = null;
        };
      })
    }
  };
  const panel = React.createElement(ChatPanel, {
    ...(fixture?.chatSheet ? { className: "chat-sheet" } : {}),
    bookId: BOOK,
    chapterId: CHAPTER,
    chapters: CHAPTERS,
    onClose: fixture?.onClose ?? (() => {}),
    onBeforeSend: async () => {},
    onChanged,
    onReconnect: () => {},
    onChooseModel,
    onChooseTurnModel: fixture?.onChooseTurnModel ?? (() => {}),
    ...(onPreviewModels ? { onPreviewModels } : {}),
    turnModel,
    onTurnModelUsed,
    onNotice
  });
  const wrap = (element: typeof panel) => fixture?.presentNotices
    ? <ComposerNoticeHarness panel={element} onNotice={onNotice} /> : element;
  const rendered = testing.render(fixture?.onCommit
    ? <React.Profiler id="conversations" onRender={fixture.onCommit}>{wrap(panel)}</React.Profiler>
    : wrap(panel));
  const visit = (bookId: string, chapterId: string) => {
    const next = React.cloneElement(panel, { bookId, chapterId });
    rendered.rerender(fixture?.onCommit
      ? <React.Profiler id="conversations" onRender={fixture.onCommit}>{wrap(next)}</React.Profiler>
      : wrap(next));
  };
  const fire = (event: AgentEvent): void => {
    emit?.(event);
  };
  return { start, stop, onTurnModelUsed, onChanged, onChooseModel, fire, undoLast, approve, listThreads, readThread, rename, onNotice, visit };
}

function composer(): { input: HTMLElement; view: ReturnType<typeof testing.within> } {
  const view = testing.within(document.body);
  return { input: view.getByTestId("chat-input"), view };
}

async function openTurnOptions(view: ReturnType<typeof testing.within>) {
  const launcher = view.getByTestId("agent-turn-options");
  launcher.focus();
  await testing.act(async () => { testing.fireEvent.click(launcher); });
  return testing.within(await view.findByRole("dialog", { name: "Turn options" }));
}

async function closeTurnOptions(view: ReturnType<typeof testing.within>): Promise<void> {
  const dialog = testing.within(view.getByRole("dialog", { name: "Turn options" }));
  await testing.act(async () => { testing.fireEvent.click(dialog.getByTestId("agent-options-done")); });
  await testing.waitFor(() => {
    expect(view.queryByRole("dialog", { name: "Turn options" }) === null).toBe(true);
    expect(document.activeElement === view.getByTestId("agent-turn-options")).toBe(true);
  });
}

/** Synthetic viewport dimensions only: happy-dom cannot prove painted CSS
 * geometry. Real browser capture must measure the transcript and controls. */
async function withChatViewport(width: number, height: number, task: () => Promise<void>) {
  const priorWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const priorHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
  try {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
    await task();
  } finally {
    try { testing.cleanup(); } finally {
      if (priorWidth) Object.defineProperty(window, "innerWidth", priorWidth);
      else Reflect.deleteProperty(window, "innerWidth");
      if (priorHeight) Object.defineProperty(window, "innerHeight", priorHeight);
      else Reflect.deleteProperty(window, "innerHeight");
    }
  }
}

describe("ultrashort landscape chat sheet", () => {
  test("480 × 280 saved conversation keeps one textarea, options, keyboard and acknowledged Stop", async () => {
    await withChatViewport(480, 280, async () => {
      const seed = emptyThread();
      seed.messages = [
        { id: "msg_landscape01", role: "user", mode: "discuss", parts: [{ type: "text", text: "Synthetic question" }], createdAt: AT },
        { id: "msg_landscape02", role: "assistant", mode: "discuss", parts: [{ type: "text", text: "Synthetic saved reply" }], createdAt: AT }
      ];
      const mocks = renderComposer(null, null, null, seed, undefined, {
        chatSheet: true, listThreads: async () => ({ ok: true, data: [{ id: seed.id, title: seed.title, createdAt: AT,
          updatedAt: AT, messageCount: 2, preview: "" }] })
      });
      const { view } = composer();
      const pane = view.getByTestId("chat-panel");
      const transcript = pane.querySelector(".chat-sheet-transcript-content");
      const group = pane.querySelector(".chat-sheet-input-group");
      const tools = pane.querySelector(".chat-sheet-input-tools");
      const input = view.getByTestId("chat-input") as HTMLTextAreaElement;
      const reply = await view.findByText("Synthetic saved reply");
      expect(pane.classList.contains("chat-sheet")).toBe(true);
      // Mounted palette contract only. Real browser capture measures actual colors and contrast.
      expect(pane.classList.contains("glass")).toBe(false);
      for (const token of ["bg-card", "text-card-foreground", "[--bubble-author-bg:var(--secondary)]", "[--bubble-author-fg:var(--secondary-foreground)]",
        "[--bubble-agent-bg:var(--card)]", "[--bubble-agent-fg:var(--card-foreground)]", "[--muted-foreground:var(--glass-secondary-fg)]", "[--input:var(--glass-secondary-fg)]"]) {
        expect(pane.classList.contains(token)).toBe(true);
      }
      const author = view.getByText("Synthetic question").closest('[data-slot="bubble"]');
      const assistant = reply.closest('[data-slot="bubble"]');
      expect(author?.getAttribute("data-variant")).toBe("author");
      expect(author?.getAttribute("data-align")).toBe("end");
      expect(assistant?.getAttribute("data-variant")).toBe("agent");
      expect(assistant?.getAttribute("data-align")).toBe("start");
      expect(author?.querySelector('[data-testid="agent-message-mode"]')?.textContent).toBe("Discuss");
      expect(assistant?.querySelector('[data-testid="agent-message-mode"]')?.textContent).toBe("Discuss");
      const idleSend = view.getByTestId("chat-send");
      expect(idleSend).toHaveProperty("disabled", true);
      expect(idleSend.classList.contains("bg-foreground")).toBe(true);
      expect(idleSend.classList.contains("text-card")).toBe(true);
      // The inverse enabled Send needs the inverse integrated focus marker. This is the
      // unchanged native control; forced colors remain owned by the shared focus rule.
      expect(idleSend.classList.contains("enabled:[--focus-indicator:var(--card)]")).toBe(true);
      expect(idleSend.classList.contains("disabled:bg-muted")).toBe(true);
      expect(idleSend.classList.contains("disabled:text-muted-foreground")).toBe(true);
      expect(idleSend.classList.contains("disabled:opacity-100")).toBe(true);
      // The compact visual label may disappear, but the same native Send still has its explicit name.
      expect(view.getByRole("button", { name: "Send" })).toBe(idleSend);
      expect(idleSend.classList.contains("chat-sheet-send")).toBe(true);
      expect(idleSend.getAttribute("title")).toBe("Send message");
      expect(idleSend.querySelector(".chat-sheet-send-label")?.textContent).toBe("Send");
      for (const button of [idleSend, view.getByTestId("agent-turn-options")]) {
        expect(button.querySelector("svg")?.getAttribute("width")).toBe("18");
        expect(button.querySelector("svg")?.getAttribute("height")).toBe("18");
        expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
      }
      expect(transcript?.contains(reply) === true && transcript.contains(view.getByText("Synthetic question"))).toBe(true);
      expect(group?.contains(input) === true && group.contains(tools)).toBe(true);
      expect(pane.querySelectorAll("textarea")).toHaveLength(1);
      for (const id of ["agent-mode", "agent-turn-options", "chat-send"])
        expect(tools?.contains(view.getByTestId(id)) === true).toBe(true);
      expect(view.queryByTestId("agent-background") === null).toBe(true);
      expect(view.queryByTestId("agent-guidance") === null).toBe(true);
      testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
      expect(tools?.contains(view.getByTestId("open-plan-first")) === true).toBe(true);
      expect(view.getByTestId("open-plan-first").querySelector("svg")?.getAttribute("width")).toBe("18");
      expect(view.getByTestId("open-plan-first").querySelector("svg")?.getAttribute("height")).toBe("18");
      testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "discuss" } });
      expect(view.getByTestId("chat-input") === input).toBe(true);
      testing.fireEvent.change(input, { target: { value: "Draft first line\nSecond line" } });
      expect(view.getByTestId("chat-send")).toBe(idleSend);
      expect(idleSend).toHaveProperty("disabled", false);
      expect(idleSend.classList.contains("enabled:[--focus-indicator:var(--card)]")).toBe(true);
      input.focus();
      input.setSelectionRange(2, 8);
      await openTurnOptions(view);
      await closeTurnOptions(view);
      expect(view.getByTestId("chat-input") === input).toBe(true);
      expect(input.value).toBe("Draft first line\nSecond line");
      expect(input.selectionStart).toBe(2);
      expect(input.selectionEnd).toBe(8);
      await testing.act(async () => {
        testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
        testing.fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      });
      expect(mocks.start).not.toHaveBeenCalled();
      expect(input.value).toBe("Draft first line\nSecond line");
      testing.fireEvent.keyDown(input, { key: "Enter" });
      await testing.waitFor(() => {
        expect(view.getByTestId("chat-stop")).toBeDefined();
        expect(view.queryByText("Reading and thinking…") === null).toBe(true);
      });
      expect(mocks.start).toHaveBeenCalledTimes(1);
      expect(tools?.contains(view.getByTestId("chat-stop")) === true).toBe(true);
      expect(view.getByTestId("chat-stop").getAttribute("data-variant")).toBe("secondary");
      expect(view.getByTestId("chat-stop").classList.contains("bg-foreground")).toBe(false);
      const activeStop = view.getByRole("button", { name: "Stop" });
      expect(activeStop).toBe(view.getByTestId("chat-stop"));
      expect(activeStop.classList.contains("chat-sheet-stop")).toBe(true);
      expect(activeStop.textContent?.trim()).toBe("Stop");
      expect(activeStop.querySelector(".chat-sheet-send-label")).toBeNull();
      expect(activeStop.querySelector("svg")?.getAttribute("width")).toBe("18");
      expect(activeStop.querySelector("svg")?.getAttribute("height")).toBe("18");
      expect(activeStop.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
      expect(view.queryByTestId("chat-send") === null).toBe(true);
      await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-stop")); });
      expect(mocks.stop).toHaveBeenCalledTimes(1);
      expect(view.queryByTestId("chat-send") === null).toBe(true);
      await testing.act(async () => {
        mocks.fire({ type: "stopped", turnId: "turn_cmp000001", changed: 0, undoAvailable: false });
      });
      expect(view.getByTestId("chat-input") === input).toBe(true);
      expect(tools?.contains(view.getByTestId("chat-send")) === true).toBe(true);
    });
  });

  test("568 × 260 empty browser refusal leaves the composer and truthful status in the sheet", async () => {
    await withChatViewport(568, 260, async () => {
      const message = "The writing agent is not available in the browser build yet. Use the desktop app.";
      const mocks = renderComposer(null, null, null, null, undefined, {
        chatSheet: true, platform: "web", presentNotices: true,
        listThreads: async () => ({ ok: false, error: { code: "invalid", message } })
      });
      const { view } = composer();
      const pane = view.getByTestId("chat-panel");
      const status = await view.findByTestId("agent-browser-unavailable");
      const transcript = pane.querySelector(".chat-sheet-transcript-content");
      const group = pane.querySelector(".chat-sheet-input-group");
      const input = view.getByTestId("chat-input");
      expect(status.textContent?.trim()).toBe(message);
      expect(status.getAttribute("role")).toBe("status");
      expect(pane.contains(status)).toBe(true);
      expect(transcript !== null && pane.contains(transcript)).toBe(true);
      expect(group?.contains(input) === true).toBe(true);
      expect(pane.querySelectorAll("textarea")).toHaveLength(1);
      expect(view.queryByTestId("app-notice") === null).toBe(true);
      expect(pane.querySelector("[data-slot=conversation-empty-state]") === null).toBe(true);
      expect(view.queryByTestId("agent-guidance") === null).toBe(true);
      const options = await openTurnOptions(view);
      expect(options.getByTestId("agent-guidance")).toBeDefined();
      expect(options.queryByTestId("agent-browser-unavailable") === null).toBe(true);
      await closeTurnOptions(view);
      expect(view.getByTestId("chat-input") === input).toBe(true);
      expect(view.getByTestId("agent-browser-unavailable") === status).toBe(true);
      expect(mocks.start).not.toHaveBeenCalled();
    });
  });
});


describe("chat composer", () => {
  test("the exact browser refusal stays in the agent pane and never migrates into Turn options", async () => {
    const message = "The writing agent is not available in the browser build yet. Use the desktop app.";
    const mocks = renderComposer(null, null, null, null, undefined, {
      platform: "web", presentNotices: true,
      listThreads: async () => ({ ok: false, error: { code: "invalid", message } })
    });
    const view = testing.within(document.body);
    const pane = view.getByTestId("chat-panel");
    const status = await view.findByTestId("agent-browser-unavailable");
    expect(status.textContent?.trim()).toBe(message);
    expect(status.getAttribute("role")).toBe("status");
    expect(pane.contains(status)).toBe(true);
    expect(view.queryByTestId("app-notice")).toBeNull();
    expect(mocks.onNotice).not.toHaveBeenCalled();
    expect(mocks.readThread).not.toHaveBeenCalled();
    const options = await openTurnOptions(view);
    expect(options.queryByTestId("agent-browser-unavailable")).toBeNull();
    expect(options.queryByTestId("app-notice")).toBeNull();
    expect(pane.contains(status)).toBe(true);
    expect(view.getAllByTestId("agent-browser-unavailable")).toHaveLength(1);
    await closeTurnOptions(view);
    expect(view.getByTestId("agent-browser-unavailable")).toBe(status);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  test("a known browser refusal while reading a listed thread stays local too", async () => {
    const message = "The writing agent is not available in the browser build yet. Use the desktop app.";
    const thread = emptyThread();
    const mocks = renderComposer(null, null, null, thread, undefined, {
      platform: "web", presentNotices: true,
      listThreads: async () => ({ ok: true, data: [{ id: thread.id, title: thread.title, createdAt: AT,
        updatedAt: AT, messageCount: 0, preview: "" }] }),
      readThread: async () => ({ ok: false, error: { code: "invalid", message } })
    });
    const view = testing.within(document.body);
    expect((await view.findByTestId("agent-browser-unavailable")).textContent?.trim()).toBe(message);
    expect(mocks.readThread.mock.calls).toEqual([[BOOK, thread.id]]);
    expect(mocks.onNotice).not.toHaveBeenCalled();
    expect(view.queryByTestId("app-notice")).toBeNull();
  });

  test("a late browser refusal from a retired book cannot publish into the newly selected pane", async () => {
    const message = "The writing agent is not available in the browser build yet. Use the desktop app.";
    let finishList!: (result: Result<ThreadSummary[]>) => void;
    const held = new Promise<Result<ThreadSummary[]>>((resolve) => { finishList = resolve; });
    const mocks = renderComposer(null, null, null, null, undefined, {
      platform: "web", presentNotices: true,
      listThreads: (bookId) => bookId === BOOK ? held : Promise.resolve({ ok: true, data: [] })
    });
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(mocks.listThreads.mock.calls).toEqual([[BOOK]]));
    await testing.act(async () => { mocks.visit("book_cmp000002", "ch_cmp000002"); });
    await testing.waitFor(() => expect(mocks.listThreads.mock.calls).toEqual([[BOOK], ["book_cmp000002"]]));
    await testing.act(async () => { finishList({ ok: false, error: { code: "invalid", message } }); });
    expect(view.queryByTestId("agent-browser-unavailable")).toBeNull();
    expect(view.queryByTestId("app-notice")).toBeNull();
    expect(mocks.onNotice).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  test("same-book chapter changes keep a truthful capability result outside Turn options", async () => {
    const message = "The writing agent is not available in the browser build yet. Use the desktop app.";
    const thread = emptyThread();
    let finishRead!: (result: Result<AgentThreadRead>) => void;
    const held = new Promise<Result<AgentThreadRead>>((resolve) => { finishRead = resolve; });
    const mocks = renderComposer(null, null, null, thread, undefined, {
      platform: "web", presentNotices: true,
      listThreads: async () => ({ ok: true, data: [{ id: thread.id, title: thread.title, createdAt: AT,
        updatedAt: AT, messageCount: 0, preview: "" }] }),
      readThread: () => held
    });
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(mocks.readThread).toHaveBeenCalledTimes(1));
    await testing.act(async () => { mocks.visit(BOOK, "ch_cmp000002"); });
    const options = await openTurnOptions(view);
    await testing.act(async () => { finishRead({ ok: false, error: { code: "invalid", message } }); });
    expect((await view.findByTestId("agent-browser-unavailable")).textContent?.trim()).toBe(message);
    expect(options.queryByTestId("agent-browser-unavailable")).toBeNull();
    expect(options.queryByTestId("app-notice")).toBeNull();
    expect(mocks.readThread).toHaveBeenCalledTimes(1);
    expect(mocks.onNotice).not.toHaveBeenCalled();
    await closeTurnOptions(view);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  test("other browser failures and the same sentence on desktop still use the ordinary notice owner", async () => {
    const message = "The writing agent is not available in the browser build yet. Use the desktop app.";
    for (const fixture of [
      { platform: "web" as const, code: "io" as const, message },
      { platform: "web" as const, code: "invalid" as const, message: "Synthetic different error" },
      { platform: "darwin" as const, code: "invalid" as const, message }
    ]) {
      const mocks = renderComposer(null, null, null, null, undefined, {
        platform: fixture.platform, presentNotices: true,
        listThreads: async () => ({ ok: false, error: { code: fixture.code, message: fixture.message } })
      });
      const view = testing.within(document.body);
      expect((await view.findByTestId("app-notice")).textContent).toContain(fixture.message);
      expect(mocks.onNotice).toHaveBeenCalledTimes(1);
      expect(view.queryByTestId("agent-browser-unavailable")).toBeNull();
      const options = await openTurnOptions(view);
      expect((await options.findByTestId("app-notice")).textContent).toContain(fixture.message);
      expect(view.getAllByTestId("app-notice")).toHaveLength(1);
      await closeTurnOptions(view);
      expect(mocks.start).not.toHaveBeenCalled();
      testing.cleanup();
    }
  });

  test("turn-model focus ownership cannot survive a chapter A to B to A visit or a reopened options window", async () => {
    type Origin = import("@ai-book-studio/app/components/ChatPanel").AgentTurnOptionsOrigin;
    const origins: Origin[] = [];
    const onChooseTurnModel = mock((origin: Origin) => { origins.push(origin); });
    const { visit, start } = renderComposer(null, null, null, null, undefined, {
      listThreads: async () => ({ ok: true, data: [] }), onChooseTurnModel
    });
    const { view, input } = composer();
    const launcher = view.getByTestId("agent-turn-options");
    const handoff = async () => {
      const options = await openTurnOptions(view);
      testing.fireEvent.click(options.getByTestId("agent-turn-model"));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Turn options" })).toBeNull());
      await testing.waitFor(() => expect(origins.length).toBeGreaterThan(0));
      const receipt = origins.at(-1);
      if (!receipt) throw new Error("Missing current Agent origin");
      expect(receipt.isCurrent()).toBe(true);
      expect(document.activeElement === launcher).toBe(true);
      return receipt;
    };
    const first = await handoff();
    visit(BOOK, "ch_cmp000002");
    visit(BOOK, CHAPTER);
    expect(first.isCurrent()).toBe(false);
    input.focus();
    expect(first.restore(null)).toBe(false);
    expect(document.activeElement === input).toBe(true);

    const options = await openTurnOptions(view);
    testing.fireEvent.click(options.getByTestId("agent-turn-model"));
    await testing.waitFor(() => expect(origins).toHaveLength(2));
    const second = origins[1];
    if (!second) throw new Error("Missing second Agent origin");
    expect(second.isCurrent()).toBe(true);
    await openTurnOptions(view);
    expect(second.isCurrent()).toBe(false);
    expect(second.restore(null)).toBe(false);
    await closeTurnOptions(view);
    expect(start).not.toHaveBeenCalled();
  });

  test("an exact initial saved-thread read can bind the still-open options window without reviving an earlier handoff", async () => {
    type Origin = import("@ai-book-studio/app/components/ChatPanel").AgentTurnOptionsOrigin;
    const thread = emptyThread();
    let finishRead!: (value: Result<AgentThreadRead>) => void;
    const heldRead = new Promise<Result<AgentThreadRead>>((resolve) => { finishRead = resolve; });
    const onChooseTurnModel = mock((_origin: Origin) => {});
    const { readThread, start } = renderComposer(null, null, null, null, undefined, {
      listThreads: async () => ({ ok: true, data: [{
        id: thread.id, title: thread.title, createdAt: AT, updatedAt: AT, messageCount: 0, preview: ""
      }] }),
      readThread: () => heldRead, onChooseTurnModel
    });
    const { view } = composer();
    await testing.waitFor(() => expect(readThread).toHaveBeenCalledTimes(1));
    const options = await openTurnOptions(view);
    await testing.act(async () => { finishRead({ ok: true, data: { thread, planRuntime: null } }); });
    expect(view.getByRole("dialog", { name: "Turn options" })).toBeDefined();
    await testing.act(async () => { testing.fireEvent.click(options.getByTestId("agent-turn-model")); });
    await testing.waitFor(() => expect(onChooseTurnModel).toHaveBeenCalledTimes(1));
    const origin = onChooseTurnModel.mock.calls[0]?.[0];
    expect(origin?.isCurrent()).toBe(true);
    expect(document.activeElement).toBe(view.getByTestId("agent-turn-options"));
    expect(start).not.toHaveBeenCalled();
  });

  test("an initial saved-thread read never revives a queued handoff after its options close", async () => {
    type Origin = import("@ai-book-studio/app/components/ChatPanel").AgentTurnOptionsOrigin;
    const thread = emptyThread();
    let finishRead!: (value: Result<AgentThreadRead>) => void;
    const heldRead = new Promise<Result<AgentThreadRead>>((resolve) => { finishRead = resolve; });
    const onChooseTurnModel = mock((_origin: Origin) => {});
    const { readThread, start } = renderComposer(null, null, null, null, undefined, {
      listThreads: async () => ({ ok: true, data: [{
        id: thread.id, title: thread.title, createdAt: AT, updatedAt: AT, messageCount: 0, preview: ""
      }] }),
      readThread: () => heldRead, onChooseTurnModel
    });
    const { view } = composer();
    await testing.waitFor(() => expect(readThread).toHaveBeenCalledTimes(1));
    const options = await openTurnOptions(view);
    await testing.act(async () => {
      testing.fireEvent.click(options.getByTestId("agent-turn-model"));
      finishRead({ ok: true, data: { thread, planRuntime: null } });
    });
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Turn options" })).toBeNull());
    // Open a fresh options owner; the retired close callback cannot act on this window.
    const fresh = await openTurnOptions(view);
    expect(onChooseTurnModel).not.toHaveBeenCalled();
    await testing.act(async () => { testing.fireEvent.click(fresh.getByTestId("agent-turn-model")); });
    await testing.waitFor(() => expect(onChooseTurnModel).toHaveBeenCalledTimes(1));
    expect(onChooseTurnModel.mock.calls[0]?.[0]?.isCurrent()).toBe(true);
    expect(start).not.toHaveBeenCalled();
  });

  test("an initial saved-thread read cannot bind options opened after a chapter-only A to B to A visit", async () => {
    type Origin = import("@ai-book-studio/app/components/ChatPanel").AgentTurnOptionsOrigin;
    const thread = emptyThread();
    let finishRead!: (value: Result<AgentThreadRead>) => void;
    const heldRead = new Promise<Result<AgentThreadRead>>((resolve) => { finishRead = resolve; });
    const onChooseTurnModel = mock((_origin: Origin) => {});
    const { readThread, start, visit } = renderComposer(null, null, null, null, undefined, {
      listThreads: async () => ({ ok: true, data: [{
        id: thread.id, title: thread.title, createdAt: AT, updatedAt: AT, messageCount: 0, preview: ""
      }] }),
      readThread: () => heldRead, onChooseTurnModel
    });
    const { view } = composer();
    await testing.waitFor(() => expect(readThread).toHaveBeenCalledTimes(1));
    visit(BOOK, "ch_cmp000002");
    visit(BOOK, CHAPTER);
    expect(readThread).toHaveBeenCalledTimes(1);
    const stale = await openTurnOptions(view);
    await testing.act(async () => { finishRead({ ok: true, data: { thread, planRuntime: null } }); });
    await testing.act(async () => { testing.fireEvent.click(stale.getByTestId("agent-turn-model")); });
    expect(onChooseTurnModel).not.toHaveBeenCalled();
    expect(view.getByRole("dialog", { name: "Turn options" })).toBeDefined();
    await testing.act(async () => { testing.fireEvent.click(stale.getByTestId("agent-options-done")); });
    await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Turn options" })).toBeNull());
    const fresh = await openTurnOptions(view);
    await testing.act(async () => { testing.fireEvent.click(fresh.getByTestId("agent-turn-model")); });
    await testing.waitFor(() => expect(onChooseTurnModel).toHaveBeenCalledTimes(1));
    expect(onChooseTurnModel.mock.calls[0]?.[0]?.isCurrent()).toBe(true);
    expect(start).not.toHaveBeenCalled();
  });

  test("Turn options contains the preview and settings, and preserves dirty composer state across handoff", async () => {
    let focusAtHandoff: string | null | undefined;
    const onPreviewModels = mock(() => { focusAtHandoff = document.activeElement?.getAttribute("data-testid"); });
    const { start, onTurnModelUsed, onChanged } = renderComposer(
      { connectionId: "conn_test000001", modelId: "test/model" },
      null,
      null,
      null,
      onPreviewModels
    );
    const view = testing.within(document.body);
    const launcher = view.getByTestId("agent-turn-options");
    const mode = view.getByTestId("agent-mode");
    const input = view.getByTestId("chat-input") as HTMLTextAreaElement;
    const form = input.form;
    if (!form) throw new Error("Synthetic composer form is missing");
    expect(launcher.getAttribute("type")).toBe("button");
    expect(launcher.closest("form") === form).toBe(true);
    expect(launcher.classList.contains("min-h-11")).toBe(true);
    expect(view.getByTestId("agent-turn-model-summary").textContent).toContain("This turn: model");
    const label = mode.closest("label");
    if (!label) throw new Error("Synthetic mode label is missing");
    const row = launcher.parentElement;
    expect(row === label.parentElement).toBe(true);
    expect(row?.className).toContain("flex-wrap");
    expect(view.getByTestId("agent-turn-model-summary").classList.contains("sr-only")).toBe(true);
    expect(view.getByTestId("agent-background-summary").classList.contains("sr-only")).toBe(true);
    expect(view.getByText("Read-only. Send a new turn in Edit mode to request changes.").classList.contains("sr-only")).toBe(true);
    expect(view.queryByTestId("agent-suggestion")).toBeNull();
    expect(view.getByTestId("chat-panel").querySelector("[data-slot=conversation-empty-state]")).toBeNull();
    mode.focus();
    testing.fireEvent.click(mode);
    expect(document.activeElement === mode).toBe(true);
    for (const testid of ["open-task-preview", "agent-turn-model", "agent-background", "agent-guidance"]) {
      expect(view.queryByTestId(testid) === null).toBe(true);
      expect(form.querySelector(`[data-testid="${testid}"]`) === null).toBe(true);
    }

    testing.fireEvent.change(input, { target: { value: "Keep this synthetic draft." } });
    testing.fireEvent.change(mode, { target: { value: "edit" } });
    let options = await openTurnOptions(view);
    const entry = options.getByTestId("open-task-preview");
    expect(entry.textContent).toBe("Preview models");
    expect(entry.getAttribute("type")).toBe("button");
    expect(entry.closest("form") === null).toBe(true);
    expect(options.getByTestId("agent-turn-model").textContent).toContain("This turn: model");
    testing.fireEvent.change(options.getByTestId("agent-guidance"), { target: { value: "Keep the answer short." } });
    testing.fireEvent.click(options.getByTestId("agent-background"));
    expect(options.getByTestId("agent-background")).toHaveProperty("checked", true);
    await testing.act(async () => { entry.focus(); });
    const hint = await testing.waitFor(() => view.getByRole("tooltip"));
    expect(hint.textContent).toBe("Preview which connected models meet a writing task");

    let submits = 0;
    form.addEventListener("submit", () => { submits += 1; });
    await testing.act(async () => { testing.fireEvent.click(entry); });
    await testing.waitFor(() => expect(onPreviewModels).toHaveBeenCalledTimes(1));
    expect(focusAtHandoff).toBe("agent-turn-options");
    expect(view.queryByRole("dialog", { name: "Turn options" }) === null).toBe(true);
    expect(submits).toBe(0);
    expect(start).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(onTurnModelUsed).not.toHaveBeenCalled();
    expect(input.value).toBe("Keep this synthetic draft.");
    expect((mode as HTMLSelectElement).value).toBe("edit");
    expect(view.getByTestId("agent-turn-model-summary").textContent).toContain("This turn: model");
    expect(view.getByTestId("agent-background-summary").textContent).toBe("Background: On");
    options = await openTurnOptions(view);
    expect(options.getByTestId("agent-guidance")).toHaveProperty("value", "Keep the answer short.");
    expect(options.getByTestId("agent-background")).toHaveProperty("checked", true);
    await closeTurnOptions(view);
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", false);
    expect(start).not.toHaveBeenCalled();
  });

  test("the hidden Background checkbox keeps the same native focus and foreground cue owner", async () => {
    const { start, stop } = renderComposer();
    const view = testing.within(document.body);
    const options = await openTurnOptions(view);
    const checkbox = options.getByTestId("agent-background");
    const label = checkbox.parentElement;
    expect(checkbox.tagName).toBe("INPUT");
    expect(checkbox.getAttribute("type")).toBe("checkbox");
    expect(checkbox.classList.contains("sr-only")).toBe(true);
    expect(label?.tagName).toBe("LABEL");
    expect(label?.getAttribute("data-focus-proxy")).toBe("native-choice");
    expect(label?.classList.contains("relative")).toBe(true);
    expect(checkbox.nextElementSibling?.className).toContain("peer-checked:bg-[var(--accent)]");
    expect(checkbox.nextElementSibling?.className).toContain("hover:bg-[var(--accent)]");
    expect(checkbox).toHaveProperty("checked", false);
    checkbox.focus();
    expect(document.activeElement).toBe(checkbox);
    expect(checkbox).toHaveProperty("checked", false);
    testing.fireEvent.click(checkbox);
    expect(options.getByTestId("agent-background")).toBe(checkbox);
    expect(checkbox).toHaveProperty("checked", true);
    expect(document.activeElement).toBe(checkbox);
    testing.fireEvent.click(checkbox);
    expect(checkbox).toHaveProperty("checked", false);
    expect(document.activeElement).toBe(checkbox);
    await closeTurnOptions(view);
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  test("the preview entry is absent from Turn options without a handler", async () => {
    renderComposer();
    const view = testing.within(document.body);
    const options = await openTurnOptions(view);
    expect(options.queryByTestId("open-task-preview") === null).toBe(true);
    await closeTurnOptions(view);
  });

  test("ordinary typed retry preserves the request and its words remain eligible for the next history", async () => {
    const { start } = renderComposer(null, async () => ({ ok: false, error: { code: "offline", message: "Synthetic offline" } }));
    const { input, view } = composer();
    await testing.act(async () => {
      testing.fireEvent.change(input, { target: { value: "Deliberately typed first request." } });
      testing.fireEvent.keyDown(input, { key: "Enter" });
    });
    await view.findByTestId("agent-retry-request");
    const first = start.mock.calls[0]?.[0];
    await testing.act(async () => testing.fireEvent.click(view.getByTestId("agent-retry-request")));
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]?.[0]).toEqual(first);
    await view.findByTestId("chat-send");
    await testing.act(async () => {
      testing.fireEvent.change(input, { target: { value: "Separate typed request." } });
      testing.fireEvent.keyDown(input, { key: "Enter" });
    });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
    expect(start.mock.calls[2]?.[0]).toMatchObject({ prompt: "Separate typed request.",
      history: [{ role: "user", text: "Deliberately typed first request." }] });
  });

  test.each(["composer", "options"])("%s Stop keeps the composer stopping until the terminal receipt and shows persistence failure", async (surface) => {
    const { start, stop, fire } = renderComposer();
    const { input, view } = composer();
    testing.fireEvent.change(input, { target: { value: "Make a change" } });
    testing.fireEvent.keyDown(input, { key: "Enter" });
    await testing.waitFor(() => expect(view.getByTestId("chat-stop")).toBeDefined());
    if (surface === "options") {
      const options = await openTurnOptions(view);
      await testing.act(async () => { testing.fireEvent.click(options.getByTestId("agent-options-stop")); });
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Turn options" }) === null).toBe(true));
    } else {
      await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-stop")); });
    }
    expect(stop).toHaveBeenCalledTimes(1);
    expect(view.getByText("Stopping… Waiting for in-flight work to settle.")).toBeDefined();
    expect(view.queryByTestId("chat-send")).toBeNull();
    testing.fireEvent.change(input, { target: { value: "Do not send yet" } });
    testing.fireEvent.keyDown(input, { key: "Enter" });
    expect(start).toHaveBeenCalledTimes(1);
    await testing.act(async () => {
      fire({ type: "stopped", turnId: "turn_cmp000001", changed: 1, undoAvailable: false,
        persistenceError: "The conversation outcome could not be fully saved. Changes to the book remain." });
    });
    expect(view.getByTestId("chat-send")).toBeDefined();
    expect(view.getByText(/Stopped · 1 chapter changed · no undo checkpoint/).textContent).toContain("could not be fully saved");
    expect(view.queryByText("Stopping… Waiting for in-flight work to settle.")).toBeNull();
  });

  test("Discuss is the default; Edit is explicit, fixed on retry, and reset for the next turn", async () => {
    const { start } = renderComposer(null, () => Promise.resolve({ ok: false, error: { code: "offline", message: "Synthetic offline" } }));
    const { input, view } = composer();
    const guidance = " \tPlain words only\n ";
    const select = view.getByRole("combobox", { name: "Mode for next turn" }) as HTMLSelectElement;
    expect(select.value).toBe("discuss");
    select.focus();
    expect(document.activeElement).toBe(select);
    testing.fireEvent.change(select, { target: { value: "edit" } });
    testing.fireEvent.change(input, { target: { value: "Append a line" } });
    let options = await openTurnOptions(view);
    testing.fireEvent.change(options.getByTestId("agent-guidance"), { target: { value: guidance } });
    await closeTurnOptions(view);
    testing.fireEvent.keyDown(input, { key: "Enter" });
    await testing.waitFor(() => expect(view.getByTestId("agent-retry-request")).toBeDefined());
    expect(start.mock.calls[0]?.[0]).toMatchObject({ mode: "edit", guidance });
    expect(select.value).toBe("discuss");
    options = await openTurnOptions(view);
    expect(options.getByTestId("agent-guidance")).toHaveProperty("value", "");
    await closeTurnOptions(view);
    expect(view.getAllByTestId("agent-message-mode").map((node: HTMLElement) => node.textContent)).toEqual(["Edit", "Edit"]);
    testing.fireEvent.click(view.getByTestId("agent-retry-request"));
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start.mock.calls[1]?.[0]).toMatchObject({ mode: "edit", guidance });
    await testing.waitFor(() => expect(view.getByTestId("chat-send")).toBeDefined());
    testing.fireEvent.change(input, { target: { value: "Explain instead" } });
    testing.fireEvent.keyDown(input, { key: "Enter" });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
    expect(start.mock.calls[2]?.[0]).toMatchObject({ mode: "discuss" });
    expect(start.mock.calls[2]?.[0]).not.toHaveProperty("guidance");
  });

  test.each([
    { action: "Send", mode: "discuss", whitespace: " \t\n " },
    { action: "Enter", mode: "edit", whitespace: " \t\n ".repeat(500) }
  ])("$action in $mode omits whitespace-only guidance", async ({ action, mode, whitespace }) => {
    const { start } = renderComposer();
    const { input, view } = composer();
    const prompt = "Read the opening";
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: mode } });
    testing.fireEvent.change(input, { target: { value: prompt } });
    let options = await openTurnOptions(view);
    const guidance = options.getByTestId("agent-guidance");
    testing.fireEvent.change(guidance, { target: { value: whitespace } });
    expect(guidance).toHaveProperty("value", whitespace);
    expect(guidance.getAttribute("aria-invalid")).toBe("false");
    expect(options.getByText(`${whitespace.length.toLocaleString()} / 2,000 characters · This turn only`)).toBeDefined();
    await closeTurnOptions(view);
    if (action === "Send") {
      testing.fireEvent.click(view.getByTestId("chat-send"));
    } else {
      testing.fireEvent.keyDown(input, { key: "Enter" });
    }
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const request = start.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request).toMatchObject({ prompt, mode });
    expect(Object.hasOwn(request, "guidance")).toBe(false);
    expect(view.getByText(prompt)).toBeDefined();
    expect(view.queryByText("Guidance for this turn")).toBeNull();
    options = await openTurnOptions(view);
    expect(options.getByTestId("agent-guidance")).toHaveProperty("value", "");
    await closeTurnOptions(view);
  });

  test.each([
    { mode: "discuss", background: false },
    { mode: "edit", background: true }
  ])("oversized guidance blocks both button and Enter without truncation, and exact limit sends in $mode", async ({ mode, background }) => {
    const { start } = renderComposer();
    const { input, view } = composer();
    const prompt = "Read the opening";
    const oversized = " ".repeat(2001);
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: mode } });
    testing.fireEvent.change(input, { target: { value: prompt } });
    let options = await openTurnOptions(view);
    if (background) testing.fireEvent.click(options.getByTestId("agent-background"));
    let guidance = options.getByRole("textbox", { name: "Guidance for next turn" });
    testing.fireEvent.change(guidance, { target: { value: oversized } });
    expect(guidance.getAttribute("aria-invalid")).toBe("true");
    expect(options.getByRole("alert").textContent).toContain("Your text is kept");
    await closeTurnOptions(view);
    expect(view.getByRole("alert").textContent).toContain("Open Turn options");
    expect(view.getByRole("alert").textContent).toContain("Your text is kept");
    expect(view.getByTestId("agent-turn-options").textContent).toContain("guidance too long");
    expect(view.getByTestId("agent-turn-options").getAttribute("aria-describedby")).toBe("agent-turn-options-error");
    expect(view.getByTestId("agent-mode")).toHaveProperty("value", mode);
    expect(view.getByTestId("agent-background-summary").textContent).toBe(`Background: ${background ? "On" : "Off"}`);
    const send = view.getByTestId("chat-send");
    expect(send).toHaveProperty("disabled", true);
    await testing.act(async () => {
      testing.fireEvent.click(send);
      testing.fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(start).not.toHaveBeenCalled();
    expect(input).toHaveProperty("value", prompt);
    options = await openTurnOptions(view);
    guidance = options.getByRole("textbox", { name: "Guidance for next turn" });
    expect(guidance).toHaveProperty("value", oversized);
    const padded = ` \t${"g".repeat(1996)}\n `;
    expect(padded.length).toBe(2000);
    testing.fireEvent.change(guidance, { target: { value: padded } });
    await closeTurnOptions(view);
    expect(view.getByTestId("agent-turn-options").textContent).toBe("Turn options");
    expect(view.getByTestId("agent-mode")).toHaveProperty("value", mode);
    expect(view.getByTestId("agent-background-summary").textContent).toBe(`Background: ${background ? "On" : "Off"}`);
    expect(input).toHaveProperty("value", prompt);
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", false);
    testing.fireEvent.keyDown(input, { key: "Enter" });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const request = start.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request).toMatchObject({ prompt, mode, guidance: padded });
    if (background) expect(request.background).toBe(true);
    else expect(Object.hasOwn(request, "background")).toBe(false);
    expect(view.getByTestId("chat-stop")).toBeDefined();
    expect(view.getByTestId("agent-mode")).toHaveProperty("disabled", true);
    options = await openTurnOptions(view);
    expect(options.getByTestId("agent-guidance")).toHaveProperty("disabled", true);
    expect(options.getByTestId("agent-background")).toHaveProperty("disabled", true);
    expect(options.getByTestId("agent-options-stop")).toHaveProperty("disabled", false);
    await closeTurnOptions(view);
  });

  test("stored modes and guidance remain inspectable and legacy turns are unrecorded", async () => {
    const seed = emptyThread();
    seed.messages = [
      { id: "msg_legacy01", role: "assistant", parts: [{ type: "text", text: "Old answer" }], createdAt: AT },
      { id: "msg_request1", role: "user", mode: "edit", parts: [{ type: "text", text: "Write" }, { type: "guidance", text: "Only that turn" }], createdAt: AT },
      { id: "msg_answer01", role: "assistant", mode: "edit", parts: [{ type: "text", text: "Written" }], createdAt: AT }
    ];
    renderComposer(null, null, null, seed);
    const { view } = composer();
    await testing.waitFor(() => expect(view.getByText("Old answer")).toBeDefined());
    expect(view.getAllByTestId("agent-message-mode").map((node: HTMLElement) => node.textContent)).toEqual(["Mode unrecorded", "Edit", "Edit"]);
    expect(view.getByText("Only that turn")).toBeDefined();
    const options = await openTurnOptions(view);
    expect(options.getByTestId("agent-guidance")).toHaveProperty("value", "");
    await closeTurnOptions(view);
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
    expect(view.getByText("Mode unrecorded")).toBeDefined();
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "discuss" } });
    expect(view.getAllByTestId("agent-message-mode").map((node: HTMLElement) => node.textContent)).toEqual(["Mode unrecorded", "Edit", "Edit"]);
  });

  test("send stays disabled until there is a prompt", async () => {
    renderComposer();
    const { input, view } = composer();
    await testing.waitFor(() => {
      expect(input).toBeTruthy();
    });
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", true);
    testing.fireEvent.change(input, { target: { value: "  " } });
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", true);
    testing.fireEvent.change(input, { target: { value: "Trim the opening." } });
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", false);
  });

  test("Enter sends the prompt, clears the box and shows the message", async () => {
    const { start } = renderComposer();
    const { input, view } = composer();
    await testing.waitFor(() => {
      expect(input).toBeTruthy();
    });
    testing.fireEvent.change(input, { target: { value: "Trim the opening." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => {
      expect(start).toHaveBeenCalledTimes(1);
    });
    const request = start.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request).toMatchObject({ bookId: BOOK, chapterId: CHAPTER, prompt: "Trim the opening.", history: [] });
    expect("model" in request).toBe(false);
    // The mounted panel reloaded the listed conversation, so the turn continues it.
    expect(request.threadId).toBe("thread_cmp000001");
    expect((input as HTMLTextAreaElement).value).toBe("");
    expect(view.getByText("Trim the opening.")).toBeTruthy();
  });

  test("a refused turn names the refusal and offers another model", async () => {
    const { onChooseModel } = renderComposer(null, () =>
      Promise.resolve({
        ok: false,
        error: { code: "refusal", message: "The provider's content policy declined this request." }
      })
    );
    const { input, view } = composer();
    testing.fireEvent.change(input, { target: { value: "Write something daring." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    await testing.waitFor(() =>
      expect(view.getByText("The provider's content policy declined this request.")).toBeDefined()
    );
    const hint = view.getByTestId("agent-try-another-model");
    expect(hint.textContent).toBe("Try another model");
    testing.fireEvent.click(hint);
    expect(onChooseModel).toHaveBeenCalledTimes(1);
  });

  test("an offline failure says the studio still works and keeps the composer live", async () => {
    const { start } = renderComposer(null, () =>
      Promise.resolve({
        ok: false,
        error: { code: "offline", message: "The provider could not be reached. Check your connection." }
      })
    );
    const { input, view } = composer();
    testing.fireEvent.change(input, { target: { value: "Keep going." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    await testing.waitFor(() => expect(view.getByTestId("agent-offline-note")).toBeDefined());
    expect(view.getByTestId("agent-offline-note").textContent).toContain("still work");
    expect(view.getByTestId("agent-retry-request")).toBeDefined();

    // The studio stays usable: the next prompt sends as a new turn.
    testing.fireEvent.change(input, { target: { value: "I will write on my own." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(view.getByText("I will write on my own.")).toBeDefined();
  });

  test.each([90, 172_800])("a %s-second rate limit names the wait and releases the composer", async (retryAfterSeconds) => {
    const { start, fire } = renderComposer();
    const { input, view } = composer();
    testing.fireEvent.change(input, { target: { value: "Keep going." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    // Let the started turn register itself before its failure arrives.
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await testing.act(async () => {
      fire({
        type: "error",
        turnId: "turn_cmp000001",
        code: "rate-limit",
        message: "The provider asked us to slow down. Try again shortly.",
        retryAfterSeconds
      });
    });
    await testing.waitFor(() => expect(view.getByTestId("agent-rate-note")).toBeDefined());
    expect(view.getByTestId("agent-rate-note").textContent).toBe(
      `The provider asked to wait. Try again in about ${Math.round(retryAfterSeconds / 60)} minutes.`
    );
    expect(view.getByTestId("agent-retry-request")).toBeDefined();
    expect(view.getByTestId("agent-mode")).toHaveProperty("disabled", false);
    const options = await openTurnOptions(view);
    expect(options.getByTestId("agent-guidance")).toHaveProperty("disabled", false);
    await closeTurnOptions(view);
    testing.fireEvent.change(input, { target: { value: "A new request." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  });

  async function failAfterChange(
    fire: (event: AgentEvent) => void,
    start: ReturnType<typeof mock>,
    event: AgentEvent
  ): Promise<void> {
    const { input } = composer();
    testing.fireEvent.change(testing.within(document.body).getByTestId("agent-mode"), { target: { value: "edit" } });
    testing.fireEvent.change(input, { target: { value: "Replace the opening." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    // Let the started turn register itself before its failure arrives.
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await testing.act(async () => {
      fire(event);
    });
  }

  test("withholds retry until the changed chapters are undone", async () => {
    const { start, fire, undoLast, onChanged } = renderComposer(
      null,
      null,
      () => Promise.resolve({ ok: true, data: { restored: 1, skipped: 0 } })
    );
    const { view } = composer();
    await failAfterChange(fire, start, {
      type: "error",
      turnId: "turn_cmp000001",
      code: "unknown",
      message: "The model stopped mid-reply.",
      changed: 1,
      undoAvailable: true
    });

    await testing.waitFor(() => expect(view.getByText(/Undo it before retrying\./)).toBeDefined());
    expect(view.queryByTestId("agent-retry-request")).toBeNull();
    expect(view.getByTestId("agent-undo-turn")).toBeDefined();

    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("agent-undo-turn"));
    });
    expect(undoLast).toHaveBeenCalledWith(BOOK, "turn_cmp000001");
    await testing.waitFor(() => expect(view.getByText("Restored 1 chapter.")).toBeDefined());
    expect(view.getByTestId("agent-retry-request")).toBeDefined();
    expect(onChanged).toHaveBeenCalled();
  });

  test("an undo that kept a copy of words written during the turn says where they are", async () => {
    const note = "“The Gate” was edited during the turn, so undo kept its text from before the undo at books/b/conflicts/0002-the-gate.conflict-undo.md.";
    const { start, fire } = renderComposer(null, null, () =>
      Promise.resolve({
        ok: true,
        data: {
          restored: 1,
          skipped: 0,
          kept: [{ chapterId: "ch_cmp000002", title: "The Gate", savedAs: "books/b/conflicts/0002-the-gate.conflict-undo.md" }],
          notes: [note]
        }
      })
    );
    const { view } = composer();
    await failAfterChange(fire, start, {
      type: "error",
      turnId: "turn_cmp000001",
      code: "unknown",
      message: "The model stopped mid-reply.",
      changed: 1,
      undoAvailable: true
    });

    await testing.waitFor(() => expect(view.getByTestId("agent-undo-turn")).toBeDefined());
    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("agent-undo-turn"));
    });
    await testing.waitFor(() => expect(view.getByText(`Restored 1 chapter. ${note}`)).toBeDefined());
  });

  test("an undo that skips a chapter edited since says so and still withholds retry", async () => {
    const { start, fire, undoLast } = renderComposer(
      null,
      null,
      () => Promise.resolve({ ok: true, data: { restored: 1, skipped: 1 } })
    );
    const { view } = composer();
    await failAfterChange(fire, start, {
      type: "error",
      turnId: "turn_cmp000001",
      code: "unknown",
      message: "The model stopped mid-reply.",
      changed: 2,
      undoAvailable: true
    });

    await testing.waitFor(() => expect(view.getByTestId("agent-undo-turn")).toBeDefined());
    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("agent-undo-turn"));
    });
    expect(undoLast).toHaveBeenCalledWith(BOOK, "turn_cmp000001");
    await testing.waitFor(() =>
      expect(
        view.getByText("Restored 1 chapter, but skipped 1. Review the remaining changes before retrying.")
      ).toBeDefined()
    );
    // The skipped chapter still differs from before the turn, so a retry is not offered yet.
    expect(view.getByText(/This attempt changed 1 chapter\. Review the affected chapters before retrying\./))
      .toBeDefined();
    expect(view.queryByText(/Undo it before retrying\./)).toBeNull();
    expect(view.queryByTestId("agent-retry-request")).toBeNull();
    expect(view.queryByTestId("agent-undo-turn")).toBeNull();
  });

  test("withholds retry and undo when no checkpoint could be saved", async () => {
    const { start, fire } = renderComposer();
    const { view } = composer();
    await failAfterChange(fire, start, {
      type: "error",
      turnId: "turn_cmp000001",
      code: "unknown",
      message: "Boom. The turn changed the book, but its undo checkpoint could not be saved. Review the affected chapters before continuing.",
      changed: 1,
      undoAvailable: false
    });

    await testing.waitFor(() =>
      expect(view.getByText(/This attempt changed 1 chapter\. Review the affected chapters before retrying\./))
        .toBeDefined()
    );
    expect(view.queryByText(/Undo it before retrying\./)).toBeNull();
    expect(view.getByText(/Review the affected chapters before continuing\./)).toBeDefined();
    expect(view.queryByTestId("agent-retry-request")).toBeNull();
    expect(view.queryByTestId("agent-undo-turn")).toBeNull();
  });

  test("names a mid-conversation model change in plain words", async () => {
    const seed = agentThreadSchema.parse({
      schemaVersion: 1,
      id: "thread_cmp000002",
      bookId: BOOK,
      title: "Two models",
      createdAt: AT,
      updatedAt: AT,
      messages: [
        { id: "msg_cmp000010", role: "user", parts: [{ type: "text", text: "Write." }], createdAt: AT },
        {
          id: "msg_cmp000011",
          role: "assistant",
          parts: [{ type: "text", text: "First." }],
          model: { provider: "openrouter", modelId: "test-model-a", connectionLabel: "OpenRouter", name: "Model A" },
          turnId: "turn_cmp000010",
          createdAt: AT
        },
        { id: "msg_cmp000012", role: "user", parts: [{ type: "text", text: "And more." }], createdAt: AT },
        {
          id: "msg_cmp000013",
          role: "assistant",
          parts: [{ type: "text", text: "Second." }],
          model: { provider: "openrouter", modelId: "test-model-b", connectionLabel: "OpenRouter", name: "Model B" },
          turnId: "turn_cmp000011",
          createdAt: AT
        }
      ],
      checkpointTurns: []
    });
    renderComposer(null, null, null, seed);
    const view = testing.within(document.body);

    await testing.waitFor(() => expect(view.getAllByTestId("model-change")).toHaveLength(2));
    expect(view.getAllByTestId("model-change").map((mark) => mark.textContent)).toEqual([
      "Now answering with OpenRouter · Model A",
      "Now answering with OpenRouter · Model B"
    ]);
  });

  test("shows the turn's usage line when the answer lands", async () => {
    const { start, fire } = renderComposer();
    const { input, view } = composer();
    testing.fireEvent.change(input, { target: { value: "Tighten this." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    // Let the started turn register itself before its answer arrives.
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await testing.act(async () => {
      fire({
        type: "done",
        turnId: "turn_cmp000001",
        text: "Tightened.",
        model: { provider: "openrouter", modelId: "test-model", connectionLabel: "Test connection", name: "Test Model" },
        inputTokens: 100,
        outputTokens: 12,
        costUsd: 0.0012,
        costBasis: "reported",
        contextLength: 1000,
        context: {
          estimated: true as const,
          sections: [{ id: "chapters", label: "Chapters", characters: 400, estimatedTokens: 100 }],
          conversationTokens: 0,
          totalTokens: 100
        },
        changed: 0,
        undoAvailable: false
      });
    });

    await testing.waitFor(() => expect(view.getByText("Tightened.")).toBeDefined());
    expect(view.getByText("100 in · 12 out · $0.0012 · 10% of 1,000 context")).toBeDefined();
    expect(view.getAllByTestId("model-change").map((mark: HTMLElement) => mark.textContent)).toEqual([
      "Now answering with Test connection · Test Model"
    ]);
    expect(view.getByTestId("agent-context")).toBeDefined();
  });

  test("Shift+Enter keeps a newline and never sends", async () => {
    const { start } = renderComposer();
    const { input } = composer();
    await testing.waitFor(() => {
      expect(input).toBeTruthy();
    });
    testing.fireEvent.change(input, { target: { value: "First line" } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(start).not.toHaveBeenCalled();
  });

  test("a chosen turn model rides along and is marked used", async () => {
    const { start, onTurnModelUsed } = renderComposer({ connectionId: "conn_test000001", modelId: "test/model" });
    const { input, view } = composer();
    await testing.waitFor(() => {
      expect(input).toBeTruthy();
    });
    testing.fireEvent.change(input, { target: { value: "Continue." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => {
      expect(start).toHaveBeenCalledTimes(1);
    });
    const request = start.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request.model).toEqual({ connectionId: "conn_test000001", modelId: "test/model" });
    expect(view.getByText("This turn: model")).toBeTruthy();
    expect(onTurnModelUsed).toHaveBeenCalledTimes(1);
  });

  test("while a turn runs the composer offers Stop, not a second send", async () => {
    const { start } = renderComposer();
    const { input, view } = composer();
    await testing.waitFor(() => {
      expect(input).toBeTruthy();
    });
    testing.fireEvent.change(input, { target: { value: "Continue." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => {
      expect(view.getByTestId("chat-stop")).toBeTruthy();
    });
    testing.fireEvent.keyDown(view.getByTestId("chat-input"), { key: "Enter", shiftKey: false });
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("a suggestion fills the composer and never sends by itself", async () => {
    const { start } = renderComposer();
    const view = testing.within(document.body);
    expect(view.queryAllByTestId("agent-suggestion")).toHaveLength(0);
    let options = await openTurnOptions(view);
    const disclosure = options.getByTestId("agent-starter-ideas");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(options.queryAllByTestId("agent-suggestion")).toHaveLength(0);
    // Optional ideas follow the actual next-turn controls instead of crowding them out.
    expect(options.getByTestId("agent-turn-model").compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(options.getByTestId("agent-guidance").compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(options.getByTestId("agent-background").compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await testing.act(async () => { testing.fireEvent.click(disclosure); });
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(options.getAllByTestId("agent-suggestion")).toHaveLength(3);
    await closeTurnOptions(view);
    options = await openTurnOptions(view);
    const reopened = options.getByTestId("agent-starter-ideas");
    expect(reopened.getAttribute("aria-expanded")).toBe("false");
    expect(options.queryAllByTestId("agent-suggestion")).toHaveLength(0);
    await testing.act(async () => { testing.fireEvent.click(reopened); });
    expect(options.getAllByTestId("agent-suggestion").map((chip: HTMLElement) => chip.textContent)).toEqual([
      "Draft the next scene",
      "Tighten this paragraph",
      "Check what happened earlier"
    ]);

    const [first] = options.getAllByTestId("agent-suggestion");
    testing.fireEvent.click(first as HTMLElement);
    const input = view.getByTestId("chat-input") as HTMLTextAreaElement;
    await testing.waitFor(() => {
      expect(view.queryByRole("dialog", { name: "Turn options" }) === null).toBe(true);
      expect(input.value).toBe("Draft the next scene");
      expect(document.activeElement === input).toBe(true);
    });
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", false);
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(start).not.toHaveBeenCalled();
  });

  test("a destructive tool waits behind Allow and Deny", async () => {
    const { start, fire, approve } = renderComposer();
    const { input, view } = composer();
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
    testing.fireEvent.change(input, { target: { value: "Replace the opening." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    // Let the started turn register itself before its approval arrives.
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await testing.act(async () => {
      fire({
        type: "approval",
        turnId: "turn_cmp000001",
        approvalId: "approval_cmp000001",
        name: "overwrite_chapter",
        input: { chapterId: CHAPTER }
      });
    });
    const gate = await testing.waitFor(() => view.getByTestId("agent-approval"));
    expect(testing.within(gate).getByText("Replace a chapter's text?")).toBeDefined();
    expect(
      testing.within(gate).getByText(
        'Chapter 1: "The Painted Door". The agent will wait for your answer before changing anything.'
      )
    ).toBeDefined();
    expect(gate.textContent).not.toContain(CHAPTER);
    const description = gate.querySelector('[id^="approval-target-"]');
    expect(description?.getAttribute("id")).toBe("approval-target-approval_cmp000001");
    expect(view.getByTestId("agent-approve").getAttribute("aria-describedby")).toBe(description?.getAttribute("id"));
    expect(view.getByTestId("agent-deny").getAttribute("aria-describedby")).toBe(description?.getAttribute("id"));
    expect(view.getByText("Waiting for your approval.")).toBeDefined();

    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("agent-approve"));
    });
    expect(approve).toHaveBeenCalledWith("turn_cmp000001", "approval_cmp000001", true);
    await testing.waitFor(() => expect(view.getByText("Allowed")).toBeDefined());
    expect(view.queryByTestId("agent-approve")).toBeNull();
    expect(view.queryByTestId("agent-deny")).toBeNull();
  });

  test("an approval whose chapter is not loaded keeps the generic card", async () => {
    const { start, fire } = renderComposer();
    const { view, gate } = await pauseForApproval(fire, start, "ch_missing");
    expect(
      testing.within(gate).getByText("The agent will wait for your answer before changing anything.")
    ).toBeDefined();
    expect(gate.textContent).not.toContain("Chapter ");
    expect(gate.querySelector('[id^="approval-target-"]')).toBeNull();
    expect(view.getByTestId("agent-approve").getAttribute("aria-describedby")).toBeNull();
    expect(view.getByTestId("agent-deny").getAttribute("aria-describedby")).toBeNull();
  });

  /** Send a prompt and let the turn pause on a destructive tool. Returns the waiting card. */
  async function pauseForApproval(
    fire: (event: AgentEvent) => void,
    start: ReturnType<typeof mock>,
    approvalChapterId: string = CHAPTER
  ): Promise<{ view: ReturnType<typeof testing.within>; gate: HTMLElement }> {
    const { input, view } = composer();
    testing.fireEvent.change(view.getByTestId("agent-mode"), { target: { value: "edit" } });
    testing.fireEvent.change(input, { target: { value: "Replace the opening." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await testing.act(async () => {
      fire({ type: "tool", turnId: "turn_cmp000001", id: "call_1", name: "overwrite_chapter", status: "start" });
      fire({
        type: "approval",
        turnId: "turn_cmp000001",
        approvalId: "approval_cmp000001",
        name: "overwrite_chapter",
        input: { chapterId: approvalChapterId }
      });
    });
    return { view, gate: await testing.waitFor(() => view.getByTestId("agent-approval")) };
  }

  /** The approved turn writes, replies and finishes. */
  async function finishAfterApproval(fire: (event: AgentEvent) => void, reply: string): Promise<void> {
    await testing.act(async () => {
      fire({ type: "tool", turnId: "turn_cmp000001", id: "call_1", name: "overwrite_chapter", status: "end", output: { ok: true } });
      fire({ type: "text", turnId: "turn_cmp000001", delta: reply });
      fire({
        type: "done",
        turnId: "turn_cmp000001",
        text: reply,
        model: { provider: "openrouter", modelId: "test-model", connectionLabel: "Test connection", name: "Test Model" },
        inputTokens: 100,
        outputTokens: 12,
        costUsd: null,
        costBasis: "unknown",
        contextLength: null,
        context: { estimated: true as const, sections: [], conversationTokens: 0, totalTokens: 100 },
        changed: 1,
        undoAvailable: true
      });
    });
  }

  test("a late approval reply cannot replace stopping or resurrect a terminal turn", async () => {
    const { start, fire, approve } = renderComposer();
    let release!: () => void;
    approve.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ ok: true, data: null }); }));
    const { view } = await pauseForApproval(fire, start);
    testing.fireEvent.click(view.getByTestId("agent-approve"));
    await testing.waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
    await testing.act(async () => {
      fire({ type: "stopping", turnId: "turn_cmp000001" });
    });
    expect(view.getByText("Stopping… Waiting for in-flight work to settle.")).toBeDefined();
    await testing.act(async () => {
      fire({ type: "stopped", turnId: "turn_cmp000001", changed: 0, undoAvailable: true });
      release();
    });
    expect(view.getByText("Stopped · 0 chapters changed")).toBeDefined();
    expect(view.getByText("Allowed")).toBeDefined();
    expect(view.queryByText("Approved. Working…")).toBeNull();
    expect(view.getByTestId("chat-send")).toBeDefined();
  });

  test("stop before Allow refuses the stale approval in the composer", async () => {
    const { start, fire, approve } = renderComposer();
    const { view } = await pauseForApproval(fire, start);
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-stop")); });
    testing.fireEvent.click(view.getByTestId("agent-approve"));
    expect(approve).not.toHaveBeenCalled();
    expect(view.getByText("Stopping… Waiting for in-flight work to settle.")).toBeDefined();
  });

  // QA B13: a branch copies the conversation, and a waiting approval cannot be answered from a copy.
  test("a turn waiting for approval offers no branch until it is answered", async () => {
    const { start, fire } = renderComposer();
    const { view } = await pauseForApproval(fire, start);
    expect(view.getByText("Waiting for your approval.")).toBeDefined();
    expect(view.queryByTestId("agent-branch-turn")).toBeNull();

    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("agent-approve"));
    });
    await finishAfterApproval(fire, "I replaced the opening.");
    await testing.waitFor(() => expect(view.getByTestId("agent-branch-turn")).toBeDefined());
  });

  test("a reopened turn still waiting for approval offers no branch", async () => {
    const seed = agentThreadSchema.parse({
      schemaVersion: 1,
      id: "thread_cmp000003",
      bookId: BOOK,
      title: "Waiting",
      createdAt: AT,
      updatedAt: AT,
      messages: [
        { id: "msg_cmp000020", role: "user", parts: [{ type: "text", text: "Replace the opening." }], createdAt: AT },
        {
          id: "msg_cmp000021",
          role: "assistant",
          parts: [
            { type: "tool-call", id: "call_1", name: "overwrite_chapter", input: { chapterId: CHAPTER } },
            {
              type: "approval",
              approvalId: "approval_cmp000002",
              turnId: "turn_cmp000020",
              name: "overwrite_chapter",
              input: { chapterId: CHAPTER },
              status: "pending",
              requestedAt: AT
            }
          ],
          turnId: "turn_cmp000020",
          createdAt: AT
        }
      ],
      checkpointTurns: []
    });
    renderComposer(null, null, null, seed);
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(view.getByTestId("agent-approval")).toBeDefined());
    expect(view.getByTestId("agent-approve")).toBeDefined();
    expect(view.queryByTestId("agent-branch-turn")).toBeNull();
  });

  // QA B12: the answer buttons leave with the question, so focus goes to the card they were on.
  for (const [button, answer] of [
    ["agent-approve", "Allowed"],
    ["agent-deny", "Denied"]
  ] as const) {
    test(`answering ${answer.toLowerCase()} from the keyboard keeps focus on the answered card`, async () => {
      const { start, fire, approve } = renderComposer();
      const { view, gate } = await pauseForApproval(fire, start);
      const pressed = view.getByTestId(button);
      pressed.focus();
      expect(document.activeElement === pressed).toBe(true);

      await testing.act(async () => {
        testing.fireEvent.click(pressed);
      });
      expect(approve).toHaveBeenCalledWith("turn_cmp000001", "approval_cmp000001", button === "agent-approve");
      await testing.waitFor(() => expect(testing.within(gate).getByText(answer)).toBeDefined());
      expect(pressed.isConnected).toBe(false);
      expect(gate.isConnected).toBe(true);
      expect(document.activeElement?.getAttribute("data-testid")).toBe("agent-approval");
      expect(document.activeElement === gate).toBe(true);
    });
  }

  // QA B11: the turn reads in the order it happened, so the answered card comes before the reply.
  test("an answered card stays before the reply that followed it", async () => {
    const { start, fire } = renderComposer();
    const { view, gate } = await pauseForApproval(fire, start);
    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("agent-approve"));
    });
    await finishAfterApproval(fire, "I replaced the opening.");

    const reply = await testing.waitFor(() => view.getByText("I replaced the opening."));
    expect(testing.within(gate).getByText("Allowed")).toBeDefined();
    expect(gate.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a reopened turn shows its answered card before its reply", async () => {
    const seed = agentThreadSchema.parse({
      schemaVersion: 1,
      id: "thread_cmp000004",
      bookId: BOOK,
      title: "Answered",
      createdAt: AT,
      updatedAt: AT,
      messages: [
        { id: "msg_cmp000030", role: "user", parts: [{ type: "text", text: "Replace the opening." }], createdAt: AT },
        {
          id: "msg_cmp000031",
          role: "assistant",
          parts: [
            { type: "tool-call", id: "call_1", name: "overwrite_chapter", input: { chapterId: CHAPTER } },
            { type: "tool-result", id: "call_1", name: "overwrite_chapter", output: { ok: true } },
            { type: "text", text: "I replaced the opening." },
            {
              type: "approval",
              approvalId: "approval_cmp000003",
              turnId: "turn_cmp000030",
              name: "overwrite_chapter",
              input: { chapterId: CHAPTER },
              status: "approved",
              requestedAt: AT,
              resolvedAt: AT
            }
          ],
          turnId: "turn_cmp000030",
          createdAt: AT
        }
      ],
      checkpointTurns: []
    });
    renderComposer(null, null, null, seed);
    const view = testing.within(document.body);
    const gate = await testing.waitFor(() => view.getByTestId("agent-approval"));
    const reply = view.getByText("I replaced the opening.");
    expect(gate.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("the context share opens on a tap as well as a hover", async () => {
    const { start, fire } = renderComposer();
    const { input, view } = composer();
    testing.fireEvent.change(input, { target: { value: "Tighten this." } });
    testing.fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    await testing.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await testing.act(async () => {
      fire({
        type: "done",
        turnId: "turn_cmp000001",
        text: "Tightened.",
        model: { provider: "openrouter", modelId: "test-model", connectionLabel: "Test connection", name: "Test Model" },
        inputTokens: 250,
        outputTokens: 12,
        costUsd: 0.0012,
        costBasis: "reported",
        contextLength: 1000,
        context: {
          estimated: true as const,
          sections: [{ id: "chapters", label: "Chapters", characters: 800, estimatedTokens: 200 }],
          conversationTokens: 40,
          totalTokens: 240
        },
        changed: 0,
        undoAvailable: false
      });
    });

    const trigger = await testing.waitFor(() => view.getByTestId("agent-context"));
    expect(trigger.textContent).toBe("Context · ~240 tokens");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await testing.act(async () => {
      testing.fireEvent.click(trigger);
    });
    await testing.waitFor(() => expect(view.getByRole("progressbar", { name: "Context used" })).toBeDefined());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("250 / 1,000")).toBeDefined();
    expect(view.getByText("Chapters")).toBeDefined();
    expect(view.getByText("Estimated from characters. The provider's reported usage is authoritative.")).toBeDefined();
  });

  test("wide chat header keeps the same native target sizing and truthful active controls", async () => {
    await withChatViewport(1024, 768, async () => {
      const seed = emptyThread();
      const close = mock(() => {});
      const mocks = renderComposer(null, null, null, seed, undefined, {
        onClose: close,
        listThreads: async () => ({ ok: true, data: [{
          id: seed.id, title: seed.title, createdAt: AT, updatedAt: AT, messageCount: 0, preview: ""
        }] })
      });
      const { input, view } = composer();
      await testing.waitFor(() => expect(mocks.readThread.mock.calls).toEqual([[BOOK, seed.id]]));
      const names = ["New conversation", "Conversation history", "Close the writing agent"] as const;
      const buttons = names.map((name) => view.getByRole("button", { name }));
      for (const [index, button] of buttons.entries()) {
        expect(button.tagName).toBe("BUTTON");
        expect(button.getAttribute("type")).toBe("button");
        expect(button.getAttribute("data-variant")).toBe("ghost");
        expect(button.classList.contains("size-11")).toBe(true);
        expect(button.classList.contains("min-[1000px]:size-7")).toBe(false);
        expect(button.querySelector("svg")?.getAttribute("width")).toBe(index === 2 ? "16" : "15");
        expect(button).toHaveProperty("disabled", false);
        button.focus();
        expect(document.activeElement === button).toBe(true);
      }
      expect(mocks.start).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();

      testing.fireEvent.change(input, { target: { value: "Synthetic header control question." } });
      testing.fireEvent.keyDown(input, { key: "Enter" });
      await testing.waitFor(() => {
        expect(view.getByTestId("chat-stop")).toBeDefined();
        expect(view.queryByText("Reading and thinking…") === null).toBe(true);
      });
      expect(mocks.start).toHaveBeenCalledTimes(1);
      expect(names.every((name, index) => view.getByRole("button", { name }) === buttons[index])).toBe(true);
      expect(buttons[0]).toHaveProperty("disabled", true);
      expect(buttons[1]).toHaveProperty("disabled", true);
      const closeButton = view.getByRole("button", { name: "Close the writing agent" });
      expect(closeButton).toHaveProperty("disabled", false);
      closeButton.focus();
      expect(document.activeElement === closeButton).toBe(true);
      await testing.act(async () => { testing.fireEvent.click(closeButton); });
      expect(close).toHaveBeenCalledTimes(1);
      // The fixture observes the Close callback without unmounting; Stop stays available.
      await testing.act(async () => { testing.fireEvent.click(view.getByTestId("chat-stop")); });
      expect(mocks.stop).toHaveBeenCalledTimes(1);
      expect(buttons[0]).toHaveProperty("disabled", true);
      expect(buttons[1]).toHaveProperty("disabled", true);
      await testing.act(async () => {
        mocks.fire({ type: "stopped", turnId: "turn_cmp000001", changed: 0, undoAvailable: false });
      });
      expect(buttons[0]).toHaveProperty("disabled", false);
      expect(buttons[1]).toHaveProperty("disabled", false);
      expect(view.getByRole("button", { name: "Close the writing agent" }) === closeButton).toBe(true);
      expect(mocks.start).toHaveBeenCalledTimes(1);
      expect(mocks.onChanged).toHaveBeenCalledTimes(1);
      expect(mocks.approve).not.toHaveBeenCalled();
    });
  });

  test("the input and send are keyboard-focusable", async () => {
    renderComposer();
    const { input, view } = composer();
    await testing.waitFor(() => {
      expect(input).toBeTruthy();
    });
    (input as HTMLElement).focus();
    expect(document.activeElement).toBe(input);
    // Send stays disabled — and unfocusable — until there is a prompt.
    expect(view.getByTestId("chat-send")).toHaveProperty("disabled", true);
    testing.fireEvent.change(input, { target: { value: "Trim the opening." } });
    const send = view.getByTestId("chat-send");
    (send as HTMLElement).focus();
    expect(document.activeElement).toBe(send);
  });
});

describe("conversation rename cancellation", () => {
  const target: ThreadSummary = {
    id: "thread_cmp000003",
    title: "Matching synthetic title",
    preview: "Later synthetic preview",
    createdAt: AT,
    updatedAt: AT,
    messageCount: 1
  };
  const earlier: ThreadSummary = { ...target, id: "thread_cmp000002", preview: "Earlier synthetic preview" };
  const rows = [earlier, target];
  type ListRequest = ReturnType<typeof Promise.withResolvers<Result<ThreadSummary[]>>>;
  const renameName = `Rename ${target.title}`;
  const unsavedTitle = "Unsaved synthetic title";

  async function conversations(onCommit?: React.ProfilerOnRenderCallback) {
    const requests: ListRequest[] = [];
    const seed = agentThreadSchema.parse({
      ...emptyThread(),
      ...target,
      messages: [{
        id: "msg_cmp000003",
        role: "assistant",
        parts: [{ type: "text", text: target.preview }],
        createdAt: AT
      }]
    });
    let initialList = true;
    const mocks = renderComposer(null, null, null, seed, undefined, {
      listThreads: () => {
        if (initialList) {
          initialList = false;
          return Promise.resolve({ ok: true, data: [target] });
        }
        const request = Promise.withResolvers<Result<ThreadSummary[]>>();
        requests.push(request);
        return request.promise;
      },
      ...(onCommit ? { onCommit } : {})
    });
    const view = testing.within(document.body);
    await view.findByText(target.preview);
    expect(mocks.readThread.mock.calls).toEqual([[BOOK, target.id]]);
    const opener = view.getByRole("button", { name: "Conversation history" });
    const queryDialog = () => view.queryByRole("dialog", { name: "Conversations" });
    const dialog = () => view.getByRole("dialog", { name: "Conversations" });
    const closeButton = () => testing.within(dialog()).getByRole("button", { name: "Close" });

    function open() {
      const count = requests.length;
      opener.focus();
      testing.fireEvent.click(opener);
      expect(requests).toHaveLength(count + 1);
      expect(testing.within(dialog()).getByText("Loading conversations…")).toBeTruthy();
      return requests[count]!;
    }

    async function close() {
      const button = closeButton();
      button.focus();
      testing.fireEvent.click(button);
      await testing.waitFor(() => {
        expect(queryDialog()).toBeNull();
        expect(document.activeElement === opener).toBe(true);
      });
    }

    function expectNoActions(historyVisits: number) {
      expect(mocks.listThreads.mock.calls).toEqual(Array.from({ length: historyVisits + 1 }, () => [BOOK]));
      expect(mocks.rename).not.toHaveBeenCalled();
      expect(mocks.start).not.toHaveBeenCalled();
      expect(mocks.onNotice).not.toHaveBeenCalled();
    }

    return { open, close, queryDialog, dialog, closeButton, expectNoActions, mocks };
  }

  async function resolveList(request: ListRequest, data = rows) {
    await testing.act(async () => request.resolve({ ok: true, data }));
  }

  function rowFor(dialog: HTMLElement, thread: ThreadSummary) {
    return testing.within(dialog).getByText(thread.preview).closest("li")!;
  }

  function beginRename(row: HTMLElement) {
    const withinRow = testing.within(row);
    testing.fireEvent.click(withinRow.getByRole("button", { name: renameName }));
    const field = withinRow.getByRole<HTMLInputElement>("textbox", { name: "Conversation title" });
    expect(field.value).toBe(target.title);
    testing.fireEvent.change(field, { target: { value: unsavedTitle } });
    expect(field.value).toBe(unsavedTitle);
    const cancel = withinRow.getByRole("button", { name: "Cancel" });
    cancel.focus();
    expect(document.activeElement).toBe(cancel);
    return cancel;
  }

  async function cancelRename(history: Awaited<ReturnType<typeof conversations>>, row: HTMLElement) {
    testing.fireEvent.click(beginRename(row));
    const restored = testing.within(row).getByRole("button", { name: renameName });
    const sameRowFocused = document.activeElement === restored;
    if (!sameRowFocused) await history.close();
    expect(sameRowFocused).toBe(true);
    return restored;
  }

  async function observeReturningRename(run: () => Promise<void>) {
    const entries: HTMLElement[] = [];
    const onFocus = (event: FocusEvent) => {
      const control = event.target;
      if (control instanceof HTMLElement && control.matches('[data-testid="agent-rename-thread"]') &&
          control.closest("li")?.textContent?.includes(target.preview)) entries.push(control);
    };
    document.addEventListener("focusin", onFocus);
    try {
      await run();
      return entries;
    } finally {
      document.removeEventListener("focusin", onFocus);
    }
  }

  test("acknowledged rename returns actual focused Save to the exact restored row, not its duplicate title", async () => {
    const history = await conversations();
    await resolveList(history.open());
    const dialog = history.dialog();
    const first = rowFor(dialog, earlier);
    const row = rowFor(dialog, target);
    const firstRename = testing.within(first).getByRole("button", { name: renameName });
    const oldRename = testing.within(row).getByRole("button", { name: renameName });
    const reply = Promise.withResolvers<Result<ThreadSummary>>();
    history.mocks.rename.mockImplementation(() => reply.promise);
    beginRename(row);
    const save = testing.within(row).getByRole("button", { name: "Save" });
    save.focus();
    expect(document.activeElement).toBe(save);
    testing.fireEvent.click(save);
    expect(history.mocks.rename.mock.calls).toEqual([[BOOK, target.id, unsavedTitle]]);
    expect(save.isConnected).toBe(true);
    expect(document.activeElement).toBe(save);
    await testing.act(async () => reply.resolve({ ok: true, data: { ...target, title: unsavedTitle } }));
    expect(save.isConnected).toBe(false);
    expect(history.dialog()).toBe(dialog);
    expect(rowFor(dialog, target)).toBe(row);
    expect(rowFor(dialog, earlier)).toBe(first);
    const restored = testing.within(row).getByRole("button", { name: `Rename ${unsavedTitle}` });
    expect(restored).not.toBe(oldRename);
    expect(document.activeElement).toBe(restored);
    expect(testing.within(first).getByRole("button", { name: renameName })).toBe(firstRename);
    expect(history.mocks.start).not.toHaveBeenCalled();
    expect(history.mocks.onNotice).not.toHaveBeenCalled();
  });

  test("a held rename acknowledgement updates only its row without stealing a new focus choice", async () => {
    const history = await conversations();
    await resolveList(history.open());
    const dialog = history.dialog();
    const row = rowFor(dialog, target);
    const earlierRename = testing.within(rowFor(dialog, earlier)).getByRole("button", { name: renameName });
    const reply = Promise.withResolvers<Result<ThreadSummary>>();
    history.mocks.rename.mockImplementation(() => reply.promise);
    beginRename(row);
    const save = testing.within(row).getByRole("button", { name: "Save" });
    save.focus();
    testing.fireEvent.click(save);
    expect(history.mocks.rename.mock.calls).toEqual([[BOOK, target.id, unsavedTitle]]);
    expect(save.isConnected).toBe(true);
    earlierRename.focus();
    expect(document.activeElement).toBe(earlierRename);
    const entries = await observeReturningRename(() => testing.act(async () => reply.resolve({ ok: true, data: { ...target, title: unsavedTitle } })));
    expect(testing.within(row).getByRole("button", { name: `Rename ${unsavedTitle}` })).toBeTruthy();
    expect(document.activeElement).toBe(earlierRename);
    expect(entries).toEqual([]);
    expect(history.mocks.start).not.toHaveBeenCalled();
    expect(history.mocks.onNotice).not.toHaveBeenCalled();
  });

  test("matched cancel focuses the same row with duplicate titles", async () => {
    const history = await conversations();
    await resolveList(history.open());
    const dialog = history.dialog();
    const firstRow = rowFor(dialog, earlier);
    const laterRow = rowFor(dialog, target);
    const firstRename = testing.within(firstRow).getByRole("button", { name: renameName });
    const laterRename = testing.within(laterRow).getByRole("button", { name: renameName });
    expect(firstRow).not.toBe(laterRow);
    expect(firstRow.compareDocumentPosition(laterRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(testing.within(dialog).getAllByRole("button", { name: renameName })).toEqual([firstRename, laterRename]);

    const restored = await cancelRename(history, laterRow);
    expect(restored).not.toBe(laterRename);
    expect(history.dialog()).toBe(dialog);
    expect(rowFor(dialog, target)).toBe(laterRow);
    expect(rowFor(dialog, earlier)).toBe(firstRow);
    expect(testing.within(firstRow).getByRole("button", { name: renameName })).toBe(firstRename);
    expect(testing.within(dialog).getAllByText(`${target.title} · current`)).toEqual([
      testing.within(laterRow).getByText(`${target.title} · current`)
    ]);

    testing.fireEvent.click(restored);
    expect(testing.within(laterRow).getByRole<HTMLInputElement>("textbox", { name: "Conversation title" }).value)
      .toBe(target.title);
    await history.close();
    history.expectNoActions(1);
  });

  test("close and reopen with a missing then returning row keeps default dialog focus", async () => {
    const history = await conversations();
    await resolveList(history.open());
    const initialDialog = history.dialog();
    const originalRename = await cancelRename(history, rowFor(initialDialog, target));
    await history.close();

    let returnedRename: HTMLElement | undefined;
    const entries = await observeReturningRename(async () => {
      const missing = history.open();
      const missingDialog = history.dialog();
      expect(missingDialog).not.toBe(initialDialog);
      const missingClose = history.closeButton();
      await resolveList(missing, [earlier]);
      expect(testing.within(missingDialog).queryByText(target.preview)).toBeNull();
      expect(document.activeElement).toBe(missingClose);
      await history.close();

      const returning = history.open();
      const returningDialog = history.dialog();
      expect(returningDialog).not.toBe(missingDialog);
      await resolveList(returning);
      returnedRename = testing.within(rowFor(returningDialog, target)).getByRole("button", { name: renameName });
      expect(returnedRename).not.toBe(originalRename);
    });
    expect(entries).toHaveLength(0);
    expect(document.activeElement).toBe(history.closeButton());
    expect(document.activeElement).not.toBe(returnedRename);
    await history.close();
    history.expectNoActions(3);
  });

  test("a held return after reopening keeps focus on the pinned Close button", async () => {
    const history = await conversations();
    await resolveList(history.open());
    await cancelRename(history, rowFor(history.dialog(), target));
    await history.close();

    const returning = history.open();
    const dialog = history.dialog();
    const close = history.closeButton();
    close.focus();
    expect(document.activeElement).toBe(close);
    expect(testing.within(dialog).queryByText(target.preview)).toBeNull();

    const entries = await observeReturningRename(() => resolveList(returning));
    expect(rowFor(dialog, target)).toBeTruthy();
    expect(history.dialog()).toBe(dialog);
    expect(history.closeButton()).toBe(close);
    expect(entries).toHaveLength(0);
    expect(document.activeElement).toBe(close);
    await history.close();
    history.expectNoActions(2);
  });

  test("closed history lists cannot remove or restore current rows, and Cancel returns to the exact row", async () => {
    let recordCommit: (() => void) | undefined;
    const history = await conversations(() => recordCommit?.());
    const oldest = history.open();
    await history.close();
    const middle = history.open();
    await history.close();
    await resolveList(history.open());
    const dialog = history.dialog();
    const close = history.closeButton();
    const laterRow = rowFor(dialog, target);
    const firstRow = rowFor(dialog, earlier);
    const cancel = beginRename(laterRow);
    const commits: string[] = [];
    recordCommit = () => {
      if (history.queryDialog() !== dialog || history.closeButton() !== close) {
        commits.push("different dialog");
        return;
      }
      commits.push(testing.within(dialog).queryByText(target.preview) ? "returned" :
        testing.within(dialog).queryByRole("textbox", { name: "Conversation title" }) ? "form" : "absent");
    };
    try {
      await testing.act(async () => {
        oldest.resolve({ ok: true, data: [earlier] });
        await oldest.promise;
        await Promise.resolve();
        testing.fireEvent.click(cancel);
      });
      const restored = testing.within(laterRow).getByRole("button", { name: renameName });
      expect(document.activeElement === restored).toBe(true);
      expect(rowFor(dialog, target)).toBe(laterRow);
      expect(rowFor(dialog, earlier)).toBe(firstRow);
      const lateFocus = await observeReturningRename(() => resolveList(middle));
      expect(rowFor(dialog, target)).toBe(laterRow);
      expect(rowFor(dialog, earlier)).toBe(firstRow);
      expect(document.activeElement === restored).toBe(true);
      expect(lateFocus).toHaveLength(0);
      expect(commits).not.toContain("absent");
      expect(commits).not.toContain("different dialog");
      history.expectNoActions(3);
    } finally {
      recordCommit = undefined;
      await resolveList(oldest);
      await resolveList(middle);
      await history.close();
    }
  });
});

describe("conversation history ownership and unsent draft choices", () => {
  const row = (thread: AgentThread): ThreadSummary => ({ id: thread.id, title: thread.title, preview: "",
    createdAt: AT, updatedAt: AT, messageCount: thread.messages.length });

  test("browser refusal and failed history are not a confirmed empty list", async () => {
    const thread = emptyThread();
    let lists = 0;
    const mocked = renderComposer(null, null, null, thread, undefined, {
      platform: "web",
      listThreads: async () => {
        switch (++lists) {
          case 1: return { ok: true, data: [row(thread)] };
          case 2: return { ok: false, error: { code: "invalid", message: "The writing agent is not available in the browser build yet. Use the desktop app." } };
          case 3: return { ok: false, error: { code: "io", message: "Synthetic read failure" } };
          default: return { ok: true, data: [] };
        }
      }
    });
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(mocked.readThread.mock.calls).toEqual([[BOOK, thread.id]]));
    const opener = view.getByTestId("agent-history");
    const open = async () => {
      opener.focus();
      testing.fireEvent.click(opener);
      return testing.within(await view.findByRole("dialog", { name: "Conversations" }));
    };
    const close = async (dialog: ReturnType<typeof testing.within>) => {
      testing.fireEvent.click(dialog.getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(document.activeElement === opener).toBe(true));
    };
    let dialog = await open();
    expect(await dialog.findByTestId("agent-history-unavailable")).toBeTruthy();
    expect(dialog.queryByText("No earlier conversations yet. Send a message to start one.")).toBeNull();
    await close(dialog);
    dialog = await open();
    expect(await dialog.findByTestId("agent-history-failed")).toBeTruthy();
    expect(dialog.queryByText("No earlier conversations yet. Send a message to start one.")).toBeNull();
    await close(dialog);
    dialog = await open();
    expect(await dialog.findByText("No earlier conversations yet. Send a message to start one.")).toBeTruthy();
    await close(dialog);
    expect(mocked.start).not.toHaveBeenCalled();
  });

  test("history close cannot focus a hidden launcher or steal focus from a newer custom modal", async () => {
    const thread = emptyThread();
    const mocked = renderComposer(null, null, null, thread);
    const { input, view } = composer();
    await testing.waitFor(() => expect(mocked.readThread.mock.calls).toEqual([[BOOK, thread.id]]));
    const launcher = view.getByTestId("agent-history");
    const open = async () => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      const dialog = testing.within(await view.findByRole("dialog", { name: "Conversations" }));
      await dialog.findByTestId("thread-option");
      return dialog;
    };
    let dialog = await open();
    launcher.hidden = true;
    testing.fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => {
      expect(view.queryByRole("dialog", { name: "Conversations" })).toBeNull();
      expect(document.activeElement === input).toBe(true);
    });
    launcher.hidden = false;

    dialog = await open();
    const other = document.createElement("section");
    other.setAttribute("role", "dialog");
    other.setAttribute("aria-modal", "true");
    other.setAttribute("aria-label", "Synthetic newer safety window");
    const focus = mock(() => {});
    launcher.addEventListener("focus", focus);
    document.body.append(other);
    const oldTabIndex = document.body.getAttribute("tabindex");
    document.body.tabIndex = -1;
    try {
      testing.fireEvent.click(dialog.getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(view.queryByRole("dialog", { name: "Conversations" })).toBeNull());
      document.body.focus();
      // Drain the Radix close callback and the renderer's next-task focus restoration.
      await testing.act(async () => {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      });
      expect(view.getByRole("dialog", { name: "Synthetic newer safety window" }) === other).toBe(true);
      expect(document.activeElement === launcher).toBe(false);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      launcher.removeEventListener("focus", focus);
      other.remove();
      if (oldTabIndex === null) document.body.removeAttribute("tabindex");
      else document.body.setAttribute("tabindex", oldTabIndex);
    }
    expect(mocked.start).not.toHaveBeenCalled();
  });

  test("New conversation requires explicit choice, preserves input and guidance on Cancel or Keep", async () => {
    const thread = emptyThread();
    const mocked = renderComposer(null, null, null, thread);
    const { input, view } = composer();
    await testing.waitFor(() => expect(mocked.readThread.mock.calls).toEqual([[BOOK, thread.id]]));
    testing.fireEvent.change(input, { target: { value: "  Keep the unsent words.  " } });
    let options = await openTurnOptions(view);
    testing.fireEvent.change(options.getByTestId("agent-guidance"), { target: { value: "  Exact guidance.  " } });
    await closeTurnOptions(view);
    const launcher = view.getByTestId("agent-new-thread");
    const choose = async (control: string) => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      const dialog = testing.within(await view.findByRole("dialog", { name: "Keep your unsent draft?" }));
      testing.fireEvent.click(dialog.getByTestId(control));
      await testing.waitFor(() => {
        expect(view.queryByRole("dialog", { name: "Keep your unsent draft?" })).toBeNull();
        expect(document.activeElement === launcher).toBe(true);
      });
    };
    await choose("agent-draft-cancel");
    expect((input as HTMLTextAreaElement).value).toBe("  Keep the unsent words.  ");
    await choose("agent-draft-retain");
    expect((input as HTMLTextAreaElement).value).toBe("  Keep the unsent words.  ");
    options = await openTurnOptions(view);
    expect((options.getByTestId("agent-guidance") as HTMLTextAreaElement).value).toBe("  Exact guidance.  ");
    await closeTurnOptions(view);
    await choose("agent-draft-discard");
    expect((input as HTMLTextAreaElement).value).toBe("");
    options = await openTurnOptions(view);
    expect((options.getByTestId("agent-guidance") as HTMLTextAreaElement).value).toBe("");
    await closeTurnOptions(view);
    expect(mocked.start).not.toHaveBeenCalled();
  });

  test("closed history reads cannot change the current conversation; switching asks for exact unsent choice", async () => {
    const original = agentThreadSchema.parse({ ...emptyThread(), messages: [{
      id: "msg_cmp000001", role: "assistant", parts: [{ type: "text", text: "Current synthetic conversation." }], createdAt: AT
    }] });
    const other = agentThreadSchema.parse({ ...emptyThread(), id: "thread_cmp000002", title: "Another conversation", messages: [{
      id: "msg_cmp000002", role: "assistant", parts: [{ type: "text", text: "Other synthetic conversation." }], createdAt: AT
    }] });
    const reads: Array<ReturnType<typeof Promise.withResolvers<Result<AgentThreadRead>>>> = [];
    const mocked = renderComposer(null, null, null, original, undefined, {
      listThreads: async () => ({ ok: true, data: [row(original), row(other)] }),
      readThread: async (_bookId, threadId) => {
        if (threadId === original.id) return { ok: true, data: { thread: original, planRuntime: null } };
        const held = Promise.withResolvers<Result<AgentThreadRead>>();
        reads.push(held);
        return held.promise;
      }
    });
    const { input, view } = composer();
    await view.findByText("Current synthetic conversation.");
    const launcher = view.getByTestId("agent-history");
    const open = async () => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      const dialog = testing.within(await view.findByRole("dialog", { name: "Conversations" }));
      const target = await testing.waitFor(() => {
        const item = dialog.getAllByTestId("thread-option").find((node) => node.textContent?.includes(other.title));
        if (!item) throw new Error("Expected the other conversation row");
        return item;
      });
      return { dialog, target };
    };
    const settle = async (held: (typeof reads)[number]) => {
      await testing.act(async () => held.resolve({ ok: true, data: { thread: other, planRuntime: null } }));
    };
    try {
      let selection = await open();
      testing.fireEvent.click(selection.target);
      expect(reads).toHaveLength(1);
      testing.fireEvent.click(selection.dialog.getByRole("button", { name: "Close" }));
      await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
      await settle(reads[0]!);
      expect(view.getByText("Current synthetic conversation.")).toBeTruthy();
      expect(view.queryByText("Other synthetic conversation.")).toBeNull();
      testing.fireEvent.change(input, { target: { value: "Unsaved draft" } });
      selection = await open();
      testing.fireEvent.click(selection.target);
      await settle(reads[1]!);
      let choice = testing.within(await view.findByRole("dialog", { name: "Keep your unsent draft?" }));
      testing.fireEvent.click(choice.getByTestId("agent-draft-cancel"));
      const returned = testing.within(await view.findByRole("dialog", { name: "Conversations" }));
      const returnedRow = returned.getAllByTestId("thread-option").find((node) => node.textContent?.includes(other.title));
      if (!returnedRow) throw new Error("Expected the same conversation row");
      selection = { dialog: returned, target: returnedRow };
      expect(document.activeElement === selection.target).toBe(true);
      expect((input as HTMLTextAreaElement).value).toBe("Unsaved draft");
      expect(view.getByText("Current synthetic conversation.")).toBeTruthy();
      testing.fireEvent.click(selection.target);
      await settle(reads[2]!);
      choice = testing.within(await view.findByRole("dialog", { name: "Keep your unsent draft?" }));
      testing.fireEvent.click(choice.getByTestId("agent-draft-retain"));
      await view.findByText("Other synthetic conversation.");
      await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
      expect((input as HTMLTextAreaElement).value).toBe("Unsaved draft");
      expect(view.queryByText("Current synthetic conversation.")).toBeNull();
      expect(mocked.start).not.toHaveBeenCalled();
    } finally {
      for (const held of reads) await settle(held);
    }
  });

  test("an exact old A history read is retired through B and a fresh A visit", async () => {
    const original = agentThreadSchema.parse({ ...emptyThread(), messages: [{
      id: "msg_cmp000001", role: "assistant", parts: [{ type: "text", text: "Current A conversation." }], createdAt: AT
    }] });
    const oldOther = agentThreadSchema.parse({ ...emptyThread(), id: "thread_cmp000002", title: "Old A conversation", messages: [{
      id: "msg_cmp000002", role: "assistant", parts: [{ type: "text", text: "Old A history payload." }], createdAt: AT
    }] });
    const bookB = "book_cmp000002";
    const threadB = agentThreadSchema.parse({ ...emptyThread(), bookId: bookB, id: "thread_cmp000003", messages: [{
      id: "msg_cmp000003", role: "assistant", parts: [{ type: "text", text: "Current B conversation." }], createdAt: AT
    }] });
    const held = Promise.withResolvers<Result<AgentThreadRead>>();
    const mocked = renderComposer(null, null, null, original, undefined, {
      listThreads: async (bookId) => ({ ok: true, data: bookId === BOOK ? [row(original), row(oldOther)] : [row(threadB)] }),
      readThread: async (bookId, threadId) => threadId === oldOther.id ? held.promise
        : { ok: true, data: { thread: bookId === BOOK ? original : threadB, planRuntime: null } }
    });
    const view = testing.within(document.body);
    const payload = { ok: true as const, data: { thread: oldOther, planRuntime: null } };
    try {
      await view.findByText("Current A conversation.");
      const opener = view.getByTestId("agent-history");
      opener.focus();
      testing.fireEvent.click(opener);
      const dialog = testing.within(await view.findByRole("dialog", { name: "Conversations" }));
      const second = await testing.waitFor(() => {
        const item = dialog.getAllByTestId("thread-option").find((node) => node.textContent?.includes(oldOther.title));
        if (!item) throw new Error("Expected old A conversation");
        return item;
      });
      testing.fireEvent.click(second);
      await testing.waitFor(() => expect(mocked.readThread.mock.calls.some((call) => call[0] === BOOK && call[1] === oldOther.id)).toBe(true));
      await testing.act(async () => mocked.visit(bookB, "ch_cmp000002"));
      await view.findByText("Current B conversation.");
      expect(view.queryByRole("dialog", { name: "Conversations" })).toBeNull();
      await testing.act(async () => mocked.visit(BOOK, CHAPTER));
      await view.findByText("Current A conversation.");
      const input = view.getByTestId("chat-input");
      input.focus();
      await testing.act(async () => held.resolve(payload));
      expect(view.getByText("Current A conversation.")).toBeTruthy();
      expect(view.queryByText("Old A history payload.")).toBeNull();
      expect(document.activeElement === input).toBe(true);
      expect(mocked.start).not.toHaveBeenCalled();
    } finally {
      await testing.act(async () => held.resolve(payload));
    }
  });
});
