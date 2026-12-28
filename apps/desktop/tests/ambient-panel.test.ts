/// <reference types="bun" />
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { AmbientStatus } from "@ai-book-studio/core/agent/ambient";
import type { Result, VoiceSpeakers } from "@ai-book-studio/core/ipc";

/**
 * The minimal mode, end to end through its own component.
 *
 * This is the hands-free loop the whole ambient design exists for: speak, hear what was heard,
 * watch the agent work, hear that it is done. The pieces are tested on their own elsewhere; what
 * this file checks is that they are wired to each other — that a transcript reaches the agent, that
 * the agent's answer is spoken only when the turn came from the microphone, and that a keyboard is
 * never required.
 */

let testing!: typeof import("@testing-library/react/pure");
let AmbientPanel!: typeof import("@ai-book-studio/app/components/AmbientPanel").AmbientPanel;
let AmbientToolWindow!: typeof import("@ai-book-studio/app/components/AmbientToolWindow").AmbientToolWindow;

/** The globals this file replaces, so the next file finds the ones this file found. */
const realGlobals = {
  MediaRecorder: (globalThis as { MediaRecorder?: unknown }).MediaRecorder,
  AudioContext: (globalThis as { AudioContext?: unknown }).AudioContext,
  SpeechSynthesisUtterance: (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance
};

beforeAll(async () => {
  testing = await mountDom();
  ({ AmbientPanel } = await import("@ai-book-studio/app/components/AmbientPanel"));
  ({ AmbientToolWindow } = await import("@ai-book-studio/app/components/AmbientToolWindow"));
});
afterAll(async () => {
  await unmountDom();
});



const BOOK = "book_amb000001";

const status: AmbientStatus = {
  book: { id: BOOK, title: "The Salt Road", stage: "drafting" },
  chapter: { id: "ch_amb00000001", title: "The Light", order: 1, wordCount: 5 },
  progress: { chapters: 1, words: 5, lastOrder: 1 },
  lastChange: null,
  lastSaid: null,
  working: false,
  actions: [
    { id: "read_aloud", label: "Read it aloud", spoken: "read it aloud", available: true },
    { id: "where_am_i", label: "Where am I", spoken: "where am I", available: true },
    { id: "keep_going", label: "Keep going", spoken: "keep going", available: true }
  ],
  say: "You're in Chapter One, The Light, of The Salt Road. 5 words so far."
};

/** A recorder the test can drive, because the microphone is not available here. */
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  readonly listeners = new Map<string, Array<(event: { data: Blob }) => void>>();

  constructor(readonly stream: unknown) {
    FakeRecorder.instances.push(this);
  }

  static isTypeSupported(): boolean {
    return true;
  }

  addEventListener(type: string, handler: (event: { data: Blob }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), handler]);
  }

  start(): void {
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
    this.emit();
  }

  /** Finish the recording with a chunk, the way the browser would. */
  emit(): void {
    for (const handler of this.listeners.get("dataavailable") ?? []) {
      handler({ data: new Blob([new Uint8Array([1, 2, 3])]) });
    }
    for (const handler of this.listeners.get("stop") ?? []) handler({ data: new Blob() });
  }
}

class FakeAudioContext {
  async decodeAudioData(): Promise<unknown> {
    return {
      numberOfChannels: 1,
      length: 2,
      sampleRate: 16_000,
      getChannelData: () => new Float32Array([0.1, 0.2])
    };
  }
  async close(): Promise<void> {}
}

/**
 * What was said out loud.
 *
 * Most tests select no service and record the utterances spoken by the device. A selected service
 * never falls back to the device after a refusal or when the selection becomes unavailable.
 */
let spoken: string[] = [];
let started: Array<{ bookId: string; mode: string; prompt: string }> = [];
let transcript = "carry on with the next scene";
let transcribeFails = false;
type TestEvent = {
  turnId: string; type: string; delta?: string; message?: string; text?: string;
  changed?: number; undoAvailable?: boolean; persistenceError?: string;
};
let listeners: Array<(event: TestEvent) => void> = [];
let turnId = "turn_amb000001";
let voiceSpoken: string[] = [];
let speakersAvailable = false;
let speakersSelected = false;
let startRefusal: string | null = null;
let speakFails = false;
/** When set, the fake speak waits on this gate before resolving, to hold the synthesis phase open. */
let speakGate: { promise: Promise<void>; resolve: () => void } | null = null;
/** When false, utterances stay open until a test ends them, which makes pausing observable. */
let utteranceAutoEnd = true;
let holdUtteranceStart = false;
let deviceStartFailure: "constructor" | "speak" | null = null;
let pendingEnds: Array<() => void> = [];
let pendingStarts: Array<() => void> = [];
let pendingErrors: Array<() => void> = [];

/** A host operation view for the fixture, filled in per test. */
function voiceView(overrides: Record<string, unknown> = {}) {
  return {
    operationId: 42,
    viewRevision: 1,
    kind: "stt",
    phase: "starting",
    status: null,
    cancelled: false,
    connectionLabel: "Meta",
    model: "muse-voice-transcribe-1.0",
    voice: null,
    plannedChunks: 1,
    dispatchedChunks: 0,
    settledChunks: 0,
    unsentChunks: 0,
    charge: { state: "pending" },
    message: null,
    finalChunkOutcome: null,
    ...overrides
  };
}

function settledReceipt(overrides: Record<string, unknown> = {}) {
  return voiceView({ phase: "settled", status: "success", charge: { state: "reported", usd: 1.25 }, dispatchedChunks: 1, settledChunks: 1, viewRevision: 9, ...overrides });
}

let operationListenersSet: Array<(view: ReturnType<typeof voiceView>) => void> = [];

let synthesisPauseCalls = 0;
let synthesisResumeCalls = 0;
/** The voice the room had before a test replaced it with the fake service reply. */
let nativeAudio: unknown;
let audioOverridden = false;

/** The voice service's reply, recorded rather than played. */
class FakeAudio {
  static instances: FakeAudio[] = [];
  static nextInitialPlay: Promise<void> | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  playedCount = 0;
  pausedCount = 0;
  playResults: Array<Promise<void>> = [];

  constructor(readonly src: string) {
    FakeAudio.instances.push(this);
    if (FakeAudio.nextInitialPlay) {
      this.playResults.push(FakeAudio.nextInitialPlay);
      FakeAudio.nextInitialPlay = null;
    }
  }

  async play(): Promise<void> {
    this.playedCount += 1;
    return this.playResults.shift();
  }

  pause(): void {
    this.pausedCount += 1;
  }

  /** Finish the audio, the way the element would. */
  end(): void {
    this.onended?.();
  }

  fail(): void {
    this.onerror?.();
  }
}

function deferredPlay() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

function studio() {
  return {
    agent: {
      ambient: async (_bookId?: string, chapterId?: string | null) => ({ ok: true, data: chapterId
        ? { ...status, chapter: { id: chapterId, title: "The Light", order: 1, wordCount: 5 } }
        : status }),
      start: async (input: { bookId: string; mode: string; prompt: string }) => {
        started.push(input);
        if (startRefusal) return { ok: false, error: { code: "invalid", message: startRefusal } };
        return { ok: true, data: { turnId, threadId: "thread_amb000001", text: "", changed: 0 } };
      },
      stop: async () => ({ ok: true, data: null }),
      undoLast: async () => ({ ok: true, data: { restored: 0, skipped: 0 } }),
      onEvent: (handler: (event: unknown) => void) => {
        listeners.push(handler as never);
        return () => {
          listeners = listeners.filter((entry) => entry !== handler);
        };
      }
    },
    voice: {
      settings: async () => ({ ok: true, data: {
        transcription: { connectionId: "conn_meta000001", model: "muse-voice-transcribe-1.0" },
        speaking: { connectionId: null, model: null, voice: null }
      } }),
      connections: async () => ({ ok: true, data: [{ id: "conn_meta000001", provider: "meta" }] }),
      transcribe: async () => {
        if (transcribeFails) return { ok: true, data: { status: "failure", message: "The key was rejected.", receipt: settledReceipt({ status: "failure", charge: { state: "unknown" }, message: "The voice was rejected." }) } };
        return { ok: true, data: { status: "success", transcript: { text: transcript, provider: "meta", connectionLabel: "Meta", model: "muse-voice-transcribe-1.0", durationMs: 1000, costUsd: null, turns: [] }, receipt: settledReceipt() } };
      },
      cancel: async (input: { operationId: number }) => ({ ok: true, data: { operationId: input.operationId, accepted: true, abortedLocally: true, released: false } }),
      operation: async () => ({ ok: true, data: null }),
      onOperation: (callback: (view: ReturnType<typeof voiceView>) => void) => {
        operationListenersSet.push(callback);
        return () => {
          operationListenersSet = operationListenersSet.filter((entry) => entry !== callback);
        };
      },
      emitOperation: (view: ReturnType<typeof voiceView>) => {
        for (const entry of [...operationListenersSet]) entry(view);
      },
      // No speaking connection unless a test asks for one, which is what most authors have on day one.
      speakers: async () => ({ ok: true, data: {
        available: speakersAvailable,
        selected: speakersSelected || speakersAvailable,
        unavailable: speakersSelected && !speakersAvailable,
        connectionLabel: null,
        model: null,
        voices: speakersAvailable ? ["alloy"] : []
      } }),
      speak: async (input: { text: string }) => {
        voiceSpoken.push(input.text);
        if (speakGate) await speakGate.promise;
        if (speakFails) return { ok: true, data: { status: "failure", message: "The voice was rejected.", receipt: settledReceipt({ status: "failure", charge: { state: "unknown" }, message: "The voice was rejected." }) } };
        return { ok: true, data: { status: "success", reply: { dataUrl: "data:audio/mpeg;base64,", mimeType: "audio/mpeg", characters: input.text.length, chunks: 1, connectionLabel: "OpenAI", model: "gpt-4o-mini-tts", voice: "alloy" }, receipt: settledReceipt() } };
      }
    }
  };
}

beforeEach(() => {
  spoken = [];
  started = [];
  listeners = [];
  transcript = "carry on with the next scene";
  transcribeFails = false;
  voiceSpoken = [];
  speakersAvailable = false;
  speakersSelected = false;
  startRefusal = null;
  turnId = "turn_amb000001";
  speakFails = false;
  speakGate = null;
  operationListenersSet = [];
  utteranceAutoEnd = true;
  holdUtteranceStart = false;
  deviceStartFailure = null;
  pendingEnds = [];
  pendingStarts = [];
  pendingErrors = [];
  synthesisPauseCalls = 0;
  synthesisResumeCalls = 0;
  FakeAudio.instances = [];
  FakeAudio.nextInitialPlay = null;
  FakeRecorder.instances = [];
  (window as unknown as { studio: unknown }).studio = studio();
  (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
  // The device's own voice, recorded rather than played. It ends each utterance at once
  // unless a test holds the ending back, which is what makes pausing observable.
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = class {
    lang = "en-US";
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly text: string) {
      if (deviceStartFailure === "constructor") throw new Error("private device startup detail");
    }
  };
  Object.defineProperty(window, "speechSynthesis", {
    value: {
      getVoices: () => [{ voiceURI: "synthetic-local-default", name: "Synthetic local", lang: "en-US", default: true, localService: true }],
      speak: (utterance: { text: string; onstart?: (() => void) | null; onend?: (() => void) | null; onerror?: (() => void) | null }) => {
        if (!utteranceAutoEnd) {
          const { onend, onerror } = utterance;
          pendingEnds.push(() => onend?.());
          pendingErrors.push(() => onerror?.());
        }
        if (deviceStartFailure === "speak") throw new Error("private device startup detail");
        spoken.push(utterance.text);
        const { onstart } = utterance;
        if (holdUtteranceStart) pendingStarts.push(() => onstart?.());
        else onstart?.();
        if (utteranceAutoEnd) utterance.onend?.();
      },
      cancel: () => {},
      pause: () => {
        synthesisPauseCalls += 1;
      },
      resume: () => {
        synthesisResumeCalls += 1;
      }
    },
    configurable: true
  });
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  Object.defineProperty(navigator, "mediaDevices", {
    value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] })
    },
    configurable: true
  });
});

afterEach(() => {
  testing.cleanup();
  delete (window as { studio?: unknown }).studio;
  Object.assign(globalThis, realGlobals);
  // Only the test that replaced the room's voice puts it back; the other globals are restored
  // by value above, but the voice is saved at replacement time because it arrives after import.
  if (audioOverridden) {
    (globalThis as { Audio?: unknown }).Audio = nativeAudio;
    if ((window as { Audio?: unknown }).Audio === (FakeAudio as unknown))
      (window as { Audio?: unknown }).Audio = nativeAudio;
    audioOverridden = false;
  }
});

function render(voiceStatusRevision = 0) {
  const onNotice = mock(() => {});
  const onChanged = mock(() => {});
  const props = {
    bookId: BOOK,
    chapterId: null as string | null,
    chapterTitle: "The Light",
    chapterContent: "The storm came in low.",
    onNextChapter: () => {},
    onNotice,
    onChanged
  };
  const view = testing.render(React.createElement(AmbientPanel, { ...props, voiceStatusRevision }));
  const reviseVoiceStatus = (revision: number) =>
    view.rerender(React.createElement(AmbientPanel, { ...props, voiceStatusRevision: revision }));
  const openChapter = (chapterId: string, chapterTitle: string, chapterContent: string) =>
    view.rerender(React.createElement(AmbientPanel, { ...props, voiceStatusRevision, chapterId, chapterTitle, chapterContent }));
  return { view, onNotice, onChanged, reviseVoiceStatus, openChapter };
}

function installFakeAudio() {
  nativeAudio = (globalThis as { Audio?: unknown }).Audio;
  (globalThis as { Audio?: unknown }).Audio = FakeAudio;
  (window as { Audio?: unknown }).Audio = FakeAudio;
  audioOverridden = true;
}

async function openProviderRead() {
  speakersAvailable = true;
  installFakeAudio();
  const { view, openChapter } = render();
  await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
  await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
  await testing.act(async () => { await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud")); });
  await testing.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
  await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading"));
  return { view, openChapter, reply: FakeAudio.instances[0] as FakeAudio };
}

describe("confirmed initial Ambient launcher", () => {
  test("retains one owner and opens a 44px launcher only after a current never-used idle receipt", async () => {
    const gate = Promise.withResolvers<{ ok: boolean; data: AmbientStatus }>();
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const ambient = mock(() => gate.promise);
    agent.ambient = ambient;
    const { view } = render();
    const panel = view.getByTestId("ambient-panel");
    const toggle = view.getByTestId("ambient-toggle");
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(view.getByTestId("ambient-line").textContent).toBe("Looking at your book…");
    await testing.act(async () => { gate.resolve({ ok: true, data: status }); await gate.promise; });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(view.getByTestId("ambient-toggle") === toggle).toBe(true);
    expect(toggle.className).toContain("min-h-11");
    expect(toggle.className).toContain("min-w-11");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(view.getByTestId("ambient-line").parentElement?.className).toBe("sr-only");
    expect(view.getByTestId("ambient-where").className).toContain("hidden");
    expect(view.queryByTestId("ambient-mic")).toBeNull();
    toggle.focus();
    testing.fireEvent.click(toggle);
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByTestId("ambient-line").parentElement?.className).not.toBe("sr-only");
    expect(view.getByTestId("ambient-mic").isConnected).toBe(true);
    testing.fireEvent.click(toggle);
    expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
    expect(document.activeElement === toggle).toBe(true);
    expect(view.getByTestId("ambient-toggle") === toggle).toBe(true);
    expect(ambient).toHaveBeenCalledTimes(1);
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(FakeRecorder.instances).toEqual([]);
    expect(voiceSpoken).toEqual([]);
  });

  test("a prior idle read cannot compact after an unrelated activity event, a failed refresh or a changed scope", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const old = Promise.withResolvers<{ ok: boolean; data: AmbientStatus }>();
    agent.ambient = () => old.promise;
    const { view, openChapter, onNotice } = render();
    const panel = view.getByTestId("ambient-panel");
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "text", turnId: "turn_other0001", delta: "Synthetic" });
      old.resolve({ ok: true, data: status });
      await old.promise;
    });
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    agent.ambient = async () => ({ ok: true, data: status });
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_other0001" });
    });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    agent.ambient = async () => { throw new Error("Synthetic status refusal"); };
    openChapter("ch_amb00000002", "Second", "New chapter.");
    await testing.waitFor(() => expect(onNotice).toHaveBeenCalled());
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(started).toEqual([]);
  });

  test("an edited draft or an attempted start cannot hide retained text, the warning, or the actions", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const activeStatus: AmbientStatus = { ...status, actions: [
      ...status.actions,
      { id: "undo", label: "Undo", spoken: "undo", available: true },
      { id: "stop", label: "Stop", spoken: "stop", available: false }
    ] };
    agent.ambient = async () => ({ ok: true, data: activeStatus });
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof agent.start>>>();
    const start = mock(() => gate.promise);
    agent.start = start;
    const { view } = render();
    const panel = view.getByTestId("ambient-panel");
    const toggle = view.getByTestId("ambient-toggle");
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    testing.fireEvent.click(toggle);
    const input = view.getByTestId("ambient-input") as HTMLInputElement;
    testing.fireEvent.change(input, { target: { value: "Synthetic retained request" } });
    testing.fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(input.value).toBe("Synthetic retained request");
    testing.fireEvent.click(view.getByTestId("ambient-send"));
    expect(start).toHaveBeenCalledTimes(1);
    expect(view.getByTestId("ambient-start-pending").textContent).toContain("Waiting for the turn identity");
    expect(view.getByTestId("ambient-action-stop").hasAttribute("disabled")).toBe(true);
    testing.fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await testing.act(async () => {
      gate.resolve({ ok: false, error: { code: "unknown", message: "Synthetic start receipt missing" } });
      await gate.promise;
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-start-unconfirmed").textContent).toContain("not known"));
    expect(view.getByTestId("ambient-note").textContent).toContain("Synthetic start receipt missing");
    expect(view.getByTestId("ambient-unconfirmed-prompt").textContent).toContain("Synthetic retained request");
    expect(view.getByTestId("ambient-action-undo").hasAttribute("disabled")).toBe(true);
    testing.fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(view.getByTestId("ambient-input") === input).toBe(true);
    expect(view.getByTestId("ambient-toggle") === toggle).toBe(true);
    expect(view.getByTestId("ambient-action-keep_going").hasAttribute("disabled")).toBe(true);
    expect(view.getByTestId("ambient-mic").hasAttribute("disabled")).toBe(true);
    testing.fireEvent.change(input, { target: { value: "A second retained request" } });
    expect(view.getByTestId("ambient-send").hasAttribute("disabled")).toBe(true);
    testing.fireEvent.keyDown(input, { key: "Enter" });
    testing.fireEvent.click(view.getByTestId("ambient-action-keep_going"));
    testing.fireEvent.click(view.getByTestId("ambient-mic"));
    expect(start).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("A second retained request");
    expect(FakeRecorder.instances).toEqual([]);
  });

  for (const [label, data] of [
    ["null", null], ["missing", {}], ["empty", { turnId: "" }], ["whitespace", { turnId: "  " }],
    ["padded", { turnId: " turn_amb000001" }], ["numeric", { turnId: 123 }], ["oversized", { turnId: "x".repeat(81) }]
  ] as const) {
    test(`a successful start envelope with ${label} identity cannot acknowledge Stop or admit another local Edit`, async () => {
      const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
      agent.ambient = async () => ({ ok: true, data: { ...status, actions: [
        ...status.actions, { id: "stop", label: "Stop", spoken: "stop", available: false }
      ] } });
      const start = mock(async () => ({ ok: true, data } as unknown as Awaited<ReturnType<typeof agent.start>>));
      const stop = mock(agent.stop);
      agent.start = start;
      agent.stop = stop;
      const { view } = render();
      await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe("launcher"));
      testing.fireEvent.click(view.getByTestId("ambient-toggle"));
      const input = view.getByTestId("ambient-input") as HTMLInputElement;
      testing.fireEvent.change(input, { target: { value: "Synthetic unconfirmed request" } });
      await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-send")); });
      await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent).toContain("no usable turn identity"));
      expect(view.getByTestId("ambient-start-unconfirmed").textContent).toContain("not known");
      expect(view.getByTestId("ambient-unconfirmed-prompt").textContent).toContain("Synthetic unconfirmed request");
      expect(view.queryByTestId("ambient-start-pending")).toBeNull();
      const stopButton = view.getByTestId("ambient-action-stop");
      expect(stopButton.hasAttribute("disabled")).toBe(true);
      testing.fireEvent.click(stopButton);
      testing.fireEvent.change(input, { target: { value: "A second request" } });
      testing.fireEvent.keyDown(input, { key: "Enter" });
      expect(input.value).toBe("A second request");
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      expect(view.getByTestId("ambient-toggle").getAttribute("aria-expanded")).toBe("true");
      expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe("strip");
    });
  }

  test("a null status success remains unknown without creating a synthetic notice", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const read = mock(async () => ({ ok: true, data: null as unknown as AmbientStatus }));
    agent.ambient = read;
    const { view, onNotice } = render();
    await testing.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await testing.act(async () => {});
    expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe("strip");
    expect(view.getByTestId("ambient-line").textContent).toBe("Looking at your book…");
    expect(onNotice).not.toHaveBeenCalled();
  });

  test("incomplete or malformed idle-shaped status remains unknown without adopting its actions", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const malformed = [
      { book: { id: BOOK }, chapter: null, working: false, lastChange: null, lastSaid: null },
      { ...status, say: undefined },
      { ...status, progress: { ...status.progress, words: -1 } },
      { ...status, actions: [{ ...status.actions[0], available: "yes" }] },
      { ...status, actions: [status.actions[0], status.actions[0]] },
      { ...status, book: { ...status.book, id: "other-book" } }
    ];
    let candidate: unknown = malformed[0];
    agent.ambient = async () => ({ ok: true, data: candidate as AmbientStatus });
    const { view, onNotice } = render();
    const panel = view.getByTestId("ambient-panel");
    const toggle = view.getByTestId("ambient-toggle");
    for (const item of malformed) {
      candidate = item;
      await testing.act(async () => {
        for (const listener of listeners) listener({ type: "done", turnId: "turn_other0001" });
      });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
      expect(view.getByTestId("ambient-line").textContent).toBe("Looking at your book…");
      expect(view.getByTestId("ambient-where").hasAttribute("disabled")).toBe(true);
    }
    expect(view.getByTestId("ambient-toggle") === toggle).toBe(true);
    expect(onNotice).not.toHaveBeenCalled();
    candidate = status;
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_other0001" });
    });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
  });

  test("a malformed status read cannot remove the acknowledged local Stop", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe("launcher"));
    testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-action-keep_going")); });
    await testing.waitFor(() => expect(view.getByTestId("ambient-action-stop").hasAttribute("disabled")).toBe(false));
    const stop = view.getByTestId("ambient-action-stop");
    agent.ambient = async () => ({ ok: true, data: null as unknown as AmbientStatus });
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_other0001" });
    });
    expect(view.getByTestId("ambient-line").textContent).toBe("Looking at your book…");
    expect(view.getByTestId("ambient-action-stop") === stop).toBe(true);
    expect(stop.hasAttribute("disabled")).toBe(false);
    const stopped = mock(agent.stop);
    agent.stop = stopped;
    await testing.act(async () => { testing.fireEvent.click(stop); });
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveBeenCalledWith(turnId);
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "stopped", turnId, changed: 0 });
    });
    expect(view.getByTestId("ambient-note").textContent).toContain("Stopped");
  });

  test("a delayed Where am I from another committed chapter cannot speak its old or fallback text", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const { view, openChapter } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe("launcher"));
    testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    const delayed = Promise.withResolvers<{ ok: boolean; data: AmbientStatus }>();
    const held = mock(() => delayed.promise);
    agent.ambient = held;
    testing.fireEvent.click(view.getByTestId("ambient-where"));
    expect(held).toHaveBeenCalledTimes(1);
    const next = { ...status, chapter: { id: "ch_amb00000002", title: "Second harbor", order: 2, wordCount: 2 },
      say: "Synthetic second harbor." };
    agent.ambient = async () => ({ ok: true, data: next });
    openChapter("ch_amb00000002", "Second harbor", "New chapter.");
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toBe(next.say));
    await testing.act(async () => { delayed.resolve({ ok: true, data: status }); await delayed.promise; });
    expect(view.getByTestId("ambient-line").textContent).toBe(next.say);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-where")); });
    await testing.waitFor(() => expect(spoken).toEqual([next.say]));
  });

  test("an ordinary same-scope Where refusal can use its last checked scope and report the refusal", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const { view, onNotice } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-panel").getAttribute("data-ambient-presentation")).toBe("launcher"));
    testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    agent.ambient = async () => { throw new Error("Synthetic current read refusal"); };
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-where")); });
    await testing.waitFor(() => expect(spoken).toEqual([status.say]));
    expect(onNotice).toHaveBeenCalledTimes(1);
  });
});

describe("the status line", () => {
  test("says where the author is, in the studio's own words", async () => {
    const { view } = render();
    // The strip starts with a placeholder, because the status is a round trip.
    expect(view.getByTestId("ambient-line").textContent).toBe("Looking at your book…");
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("You're in Chapter One")
    );
  });

  test("asks about the chapter on screen, and asks again when the author switches chapters", async () => {
    const asked: Array<string | null | undefined> = [];
    (window as unknown as { studio: { agent: { ambient: unknown } } }).studio.agent.ambient = async (
      _bookId: string,
      chapterId?: string | null
    ) => {
      asked.push(chapterId);
      const chapter = chapterId
        ? { id: chapterId, title: "The Light", order: 1, wordCount: 5 }
        : status.chapter;
      return { ok: true, data: { ...status, chapter } };
    };
    const props = {
      bookId: BOOK,
      chapterTitle: "The Light",
      chapterContent: "The storm came in low.",
      onNextChapter: () => {},
      onNotice: () => {}
    };
    const view = testing.render(React.createElement(AmbientPanel, { ...props, chapterId: "ch_amb000001" }));
    await testing.waitFor(() => expect(asked).toEqual(["ch_amb000001"]));
    view.rerender(React.createElement(AmbientPanel, { ...props, chapterId: "ch_amb000002", chapterTitle: "The Door" }));
    await testing.waitFor(() => expect(asked).toEqual(["ch_amb000001", "ch_amb000002"]));
  });

  test("a turn from the chat brings the line up to date, and where-am-I speaks the fresh line", async () => {
    let calls = 0;
    const later = { ...status, say: "You're in Chapter One, The Light, of The Salt Road. 9 words so far." };
    (window as unknown as { studio: { agent: { ambient: unknown } } }).studio.agent.ambient = async () => {
      calls += 1;
      return { ok: true, data: calls === 1 ? status : later };
    };
    const { view } = render();
    await testing.waitFor(() => expect(calls).toBe(1));
    // A turn the strip did not start, such as one from the chat panel, finishes.
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_chat000001" });
    });
    await testing.waitFor(() => expect(calls).toBe(2));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("ambient-action-where_am_i"));
    });
    await testing.waitFor(() => expect(spoken.at(-1)).toBe(later.say));
  });

  test("exposes the expanded state and shows actions only while open", async () => {
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    const showActions = { name: "Show the agent's actions", expanded: false };
    const readAloud = { name: "Read it aloud" };
    expect(view.queryByRole("button", readAloud)).toBeNull();

    testing.fireEvent.click(view.getByRole("button", showActions));
    const hideActions = view.getByRole("button", { name: "Hide the agent's actions", expanded: true });
    expect(view.getByRole("button", readAloud)).toBeDefined();
    expect(view.getByRole("button", { name: "Where am I" })).toBeDefined();

    testing.fireEvent.click(hideActions);
    expect(view.getByRole("button", showActions)).toBeDefined();
    expect(view.queryByRole("button", readAloud)).toBeNull();
  });

  test("an undo that leaves a chapter changed since says so", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    agent.ambient = async () => ({
      ok: true,
      data: { ...status, actions: [...status.actions, { id: "undo", label: "Undo", spoken: "undo", available: true }] }
    });
    const asked: unknown[][] = [];
    agent.undoLast = async (...args: unknown[]) => {
      asked.push(args);
      return { ok: true, data: { restored: 1, skipped: 1 } };
    };
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-undo"));
    });
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-note").textContent).toBe(
        "Restored 1 chapter, but skipped 1. Review the remaining changes."
      )
    );
    // The strip undoes the book's newest turn on purpose, so it names none.
    expect(asked).toEqual([[BOOK]]);
  });
});

describe("Ambient terminal ownership", () => {
  function stopActions() {
    window.studio.agent.ambient = async () => ({ ok: true, data: {
      ...status, actions: [...status.actions,
        { id: "stop", label: "Stop", spoken: "stop", available: false },
        { id: "undo", label: "Undo", spoken: "undo", available: true }]
    } });
  }

  async function openTurn() {
    stopActions();
    const result = render();
    await testing.waitFor(() => expect(result.view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(result.view.getByTestId("ambient-toggle"));
    await testing.act(async () => { testing.fireEvent.click(result.view.getByTestId("ambient-action-keep_going")); });
    await testing.waitFor(() => expect(started).toHaveLength(1));
    return result;
  }

  async function emit(event: TestEvent) {
    await testing.act(async () => { for (const listener of listeners) listener(event); });
  }

  test("a request-only Stop keeps controls busy until the matching terminal, and ignores late events", async () => {
    const stopped: string[] = [];
    window.studio.agent.stop = async (id) => {
      stopped.push(id);
      for (const listener of listeners) listener({ type: "stopping", turnId: id });
      return { ok: true, data: null };
    };
    const { view, onChanged } = await openTurn();
    // A just-started turn owns Stop even when the earlier ambient snapshot called it unavailable.
    expect(view.getByTestId("ambient-action-stop").hasAttribute("disabled")).toBe(false);
    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("ambient-action-stop"));
      testing.fireEvent.click(view.getByTestId("ambient-action-stop"));
    });
    expect(stopped).toEqual([turnId]);
    expect(view.getByTestId("ambient-note").textContent).toContain("Stopping…");
    expect(view.getByTestId("ambient-note").textContent).not.toContain("Stopped");
    expect(view.getByTestId("ambient-action-keep_going").hasAttribute("disabled")).toBe(true);
    expect(view.getByTestId("ambient-action-undo").hasAttribute("disabled")).toBe(true);
    expect(view.getByTestId("ambient-mic").hasAttribute("disabled")).toBe(true);
    await testing.fireEvent.change(view.getByTestId("ambient-input"), { target: { value: "Keep this pending request" } });
    await testing.fireEvent.keyDown(view.getByTestId("ambient-input"), { key: "Enter" });
    expect((view.getByTestId("ambient-input") as HTMLInputElement).value).toBe("Keep this pending request");
    expect(view.getByTestId("ambient-send").hasAttribute("disabled")).toBe(true);
    expect(started).toHaveLength(1);
    const warning = "The conversation outcome could not be fully saved. Changes to the book remain.";
    await emit({ type: "stopped", turnId, changed: 1, undoAvailable: false, persistenceError: warning });
    const terminal = view.getByTestId("ambient-note").textContent;
    expect(terminal).toBe(`Stopped · 1 chapter changed · no undo checkpoint · ${warning}`);
    expect(view.getByTestId("ambient-note").getAttribute("role")).toBe("status");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(view.getByTestId("ambient-send").hasAttribute("disabled")).toBe(false);
    await emit({ type: "stopping", turnId });
    await emit({ type: "text", turnId, delta: "Late answer" });
    await emit({ type: "error", turnId, message: "Late failure" });
    expect(view.getByTestId("ambient-note").textContent).toBe(terminal);
    expect(view.queryByTestId("ambient-reply")).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  for (const hostStopping of [false, true]) {
    test(`a failed Stop Result retains ownership${hostStopping ? " after host stopping" : " and permits a retry"}`, async () => {
      window.studio.agent.stop = async (id) => {
        if (hostStopping) for (const listener of listeners) listener({ type: "stopping", turnId: id });
        return { ok: false, error: { code: "unknown", message: "Synthetic transport failure" } };
      };
      const { view, onNotice } = await openTurn();
      await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-action-stop")); });
      expect(view.getByTestId("ambient-note").textContent).toContain("Synthetic transport failure");
      expect(view.getByTestId("ambient-note").textContent).not.toContain("Stopped");
      expect(view.getByTestId("ambient-action-keep_going").hasAttribute("disabled")).toBe(true);
      expect(view.getByTestId("ambient-action-stop").hasAttribute("disabled")).toBe(hostStopping);
      expect(onNotice).toHaveBeenCalledTimes(1);
      await emit({ type: "stopped", turnId, changed: 2, undoAvailable: true });
      expect(view.getByTestId("ambient-note").textContent).toBe("Stopped · 2 chapters changed · undo available");
    });
  }

  for (const reply of ["resolve", "reject", "refuse"] as const) {
    test(`a late Stop ${reply} cannot overwrite a terminal or release a newer turn`, async () => {
      let finish!: (value: Result<null>) => void;
      let fail!: (error: Error) => void;
      window.studio.agent.stop = () => new Promise((resolve, reject) => { finish = resolve; fail = reject; });
      const { view, onNotice } = await openTurn();
      await testing.fireEvent.click(view.getByTestId("ambient-action-stop"));
      const oldTurn = turnId;
      await emit({ type: "stopped", turnId, changed: 1, undoAvailable: true, persistenceError: "Usage save failed." });
      expect(view.getByTestId("ambient-note").textContent).toContain("Usage save failed.");
      turnId = "turn_amb000002";
      await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-action-keep_going")); });
      await testing.waitFor(() => expect(started).toHaveLength(2));
      await testing.act(async () => {
        if (reply === "reject") fail(new Error("Late failure"));
        else finish(reply === "resolve" ? { ok: true, data: null }
          : { ok: false, error: { code: "unknown", message: "Late refusal" } });
      });
      await emit({ type: "done", turnId: oldTurn, text: "Late old answer" });
      expect(view.queryByTestId("ambient-note")).toBeNull();
      expect(view.queryByTestId("ambient-reply")).toBeNull();
      expect(view.getByTestId("ambient-action-keep_going").hasAttribute("disabled")).toBe(true);
      expect(onNotice).not.toHaveBeenCalled();
    });
  }

  for (const type of ["done", "error"] as const) {
    test(`${type} retains its answer/error, changes and save warning`, async () => {
      const { view, onChanged } = await openTurn();
      await emit({ type, turnId, text: "Final answer", message: "Original provider failure", changed: 1,
        undoAvailable: true, persistenceError: "Usage save failed." });
      expect(view.getByTestId("ambient-note").textContent).toBe(
        `${type === "done" ? "Done" : "Original provider failure"} · 1 chapter changed · undo available · Usage save failed.`);
      if (type === "done") expect(view.getByTestId("ambient-reply").textContent).toBe("Final answer");
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
  }

  test("two starts in one event batch cannot dispatch overlapping turns", async () => {
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      testing.fireEvent.click(view.getByTestId("ambient-action-keep_going"));
      testing.fireEvent.click(view.getByTestId("ambient-action-keep_going"));
    });
    expect(started).toHaveLength(1);
  });
});

describe("the hands-free loop", () => {
  test("a spoken sentence reaches the agent, and what was heard is shown", async () => {
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-mic"));
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.stop();
    });

    await testing.waitFor(() => expect(started).toEqual([{ bookId: BOOK, mode: "edit", prompt: transcript }]));
    await testing.waitFor(() => expect(view.getByTestId("ambient-heard").textContent).toContain(transcript));
  });

  test("the microphone is a button, not a keyboard, and says whether it is live", async () => {
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    const mic = view.getByTestId("ambient-mic");
    expect(mic.getAttribute("aria-label")).toBe("Speak to the agent");
    expect(mic.getAttribute("aria-pressed")).toBe("false");

    await testing.act(async () => {
      await testing.fireEvent.click(mic);
    });
    expect(view.getByTestId("ambient-mic").getAttribute("aria-pressed")).toBe("true");
    expect(view.getByTestId("ambient-dictation").textContent).toContain("Listening");
  });

  test("the answer to a spoken request is spoken back", async () => {
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-mic"));
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.stop();
    });
    await testing.waitFor(() => expect(started).toHaveLength(1));

    await testing.act(async () => {
      for (const listener of listeners) listener({ turnId, type: "text", delta: "The storm is quieter now." });
      for (const listener of listeners) listener({ turnId, type: "done" });
    });
    await testing.waitFor(() => expect(spoken).toEqual(["The storm is quieter now."]));
  });

  test("a spoken answer includes its local save warning", async () => {
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => { testing.fireEvent.click(view.getByTestId("ambient-mic")); });
    await testing.act(async () => { FakeRecorder.instances.at(-1)?.stop(); });
    await testing.waitFor(() => expect(started).toHaveLength(1));
    await testing.act(async () => {
      for (const listener of listeners) listener({ turnId, type: "done", text: "The storm is quieter now.",
        persistenceError: "The conversation could not be saved." });
    });
    await testing.waitFor(() => expect(spoken).toEqual(["The storm is quieter now. The conversation could not be saved."]));
    expect(view.getByTestId("ambient-note").textContent).toContain("The conversation could not be saved.");
  });

  test("the answer is spoken as words, without its markup", async () => {
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-mic"));
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.stop();
    });
    await testing.waitFor(() => expect(started).toHaveLength(1));

    await testing.act(async () => {
      for (const listener of listeners) {
        listener({ turnId, type: "text", delta: "## Reply\n\n**The storm** is quieter, see [the chapter](x)." });
      }
      for (const listener of listeners) listener({ turnId, type: "done" });
    });
    await testing.waitFor(() => expect(spoken).toEqual(["Reply.\n\nThe storm is quieter, see the chapter."]));
  });

  test("the answer goes to the voice service once one is connected", async () => {
    // The status and the voice service both arrive after the first render. A handler that kept the
    // first render's voice would speak through the device although the service is there now.
    speakersAvailable = true;
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-mic"));
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.stop();
    });
    await testing.waitFor(() => expect(started).toHaveLength(1));

    await testing.act(async () => {
      for (const listener of listeners) listener({ turnId, type: "text", delta: "The storm is quieter now." });
      for (const listener of listeners) listener({ turnId, type: "done" });
    });
    await testing.waitFor(() => expect(voiceSpoken).toEqual(["The storm is quieter now."]));
    expect(spoken).toEqual([]);
  });

  test("an unconfirmed spoken start refuses another local Edit and cannot speak an unrelated turn", async () => {
    // The generic failure does not prove whether a turn started. No new local Edit is admitted,
    // and an unattributed later terminal must not be spoken by this owner.
    startRefusal = "The agent is not ready.";
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-mic"));
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.stop();
    });
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-note").textContent).toContain("The agent is not ready.")
    );

    startRefusal = null;
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-keep_going"));
    });
    expect(started).toHaveLength(1);
    expect(view.getByTestId("ambient-action-keep_going").hasAttribute("disabled")).toBe(true);
    expect(view.getByTestId("ambient-mic").hasAttribute("disabled")).toBe(true);
    expect(view.getByTestId("ambient-start-unconfirmed").textContent).toContain("not known");

    await testing.act(async () => {
      for (const listener of listeners) listener({ turnId, type: "text", delta: "Carrying on." });
      for (const listener of listeners) listener({ turnId, type: "done" });
    });
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
  });

  test("a typed request is answered on the screen and not out loud", async () => {
    // Someone at a desk with a keyboard has not asked to be read to.
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.change(view.getByTestId("ambient-input"), { target: { value: "tighten the opening" } });
    });
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-send"));
    });
    await testing.waitFor(() => expect(started).toEqual([{ bookId: BOOK, mode: "edit", prompt: "tighten the opening" }]));

    await testing.act(async () => {
      for (const listener of listeners) listener({ turnId, type: "done" });
    });
    expect(spoken).toEqual([]);
  });

  test("a transcription that fails says why, and does not start a turn", async () => {
    transcribeFails = true;
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-mic"));
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.stop();
    });

    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent).toContain("The key was rejected."));
    // Nothing was asked, so nothing can have changed in the book.
    expect(started).toEqual([]);
  });
});

describe("reading the prose", () => {
  test("refreshes speaking status after a Settings change and never falls back from an unavailable selection", async () => {
    const { view, reviseVoiceStatus } = render();
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.waitFor(() => expect(view.getByText(/Speaking with this computer/)).toBeDefined());

    speakersSelected = true;
    reviseVoiceStatus(1);
    await testing.waitFor(() => expect(view.getByText(/selected speaking connection is unavailable/)).toBeDefined());
    expect(view.queryByText(/Speaking with this computer/)).toBeNull();
    expect(view.queryByText(/This device cannot speak/)).toBeNull();
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent).toContain("unavailable"));
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);

    speakersSelected = false;
    reviseVoiceStatus(2);
    await testing.waitFor(() => expect(view.getByText(/Speaking with this computer/)).toBeDefined());
  });

  test("an old speaking-status response cannot overwrite a newer Settings change", async () => {
    let finishFirst!: (result: Result<VoiceSpeakers>) => void;
    let reads = 0;
    const voice = (window as unknown as { studio: { voice: { speakers: () => Promise<Result<VoiceSpeakers>> } } }).studio.voice;
    voice.speakers = async () => {
      reads += 1;
      if (reads === 1) return new Promise((resolve) => { finishFirst = resolve; });
      return { ok: true, data: { available: false, selected: true, unavailable: true, connectionLabel: null, model: null, voices: [] } };
    };
    const { view, reviseVoiceStatus } = render();
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.waitFor(() => expect(reads).toBe(1));
    reviseVoiceStatus(1);
    await testing.waitFor(() => expect(view.getByText(/selected speaking connection is unavailable/)).toBeDefined());
    await testing.act(async () => {
      finishFirst({ ok: true, data: { available: false, selected: false, unavailable: false, connectionLabel: null, model: null, voices: [] } });
    });
    expect(view.getByText(/selected speaking connection is unavailable/)).toBeDefined();
    expect(view.queryByText(/Speaking with this computer/)).toBeNull();
  });

  test("a stale status read cannot start device speech after Settings changes", async () => {
    let finishSpeechRead!: (result: Result<VoiceSpeakers>) => void;
    let reads = 0;
    const voice = (window as unknown as { studio: { voice: { speakers: () => Promise<Result<VoiceSpeakers>> } } }).studio.voice;
    voice.speakers = async () => {
      reads += 1;
      if (reads === 2) return new Promise((resolve) => { finishSpeechRead = resolve; });
      return { ok: true, data: {
        available: false, selected: reads > 2, unavailable: reads > 2,
        connectionLabel: null, model: null, voices: []
      } };
    };
    const { view, reviseVoiceStatus } = render();
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.waitFor(() => expect(view.getByText(/Speaking with this computer/)).toBeDefined());
    await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    await testing.waitFor(() => expect(reads).toBe(2));

    reviseVoiceStatus(1);
    await testing.waitFor(() => expect(view.getByText(/selected speaking connection is unavailable/)).toBeDefined());
    await testing.act(async () => {
      finishSpeechRead({ ok: true, data: {
        available: false, selected: false, unavailable: false,
        connectionLabel: null, model: null, voices: []
      } });
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent).toContain("Speaking settings changed"));
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
  });

  test("a failed status read does not claim the device cannot speak", async () => {
    const voice = (window as unknown as { studio: { voice: { speakers: () => Promise<Result<VoiceSpeakers>> } } }).studio.voice;
    voice.speakers = async () => ({ ok: false, error: { code: "unknown", message: "Unavailable." } });
    const { view } = render();
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.waitFor(() => expect(view.getByText(/Speaking settings could not be read/)).toBeDefined());
    expect(view.queryByText(/This device cannot speak/)).toBeNull();
  });

  test("offers to read the chapter, and reads it when asked", async () => {
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(spoken[0] ?? "").toContain("The Light. The storm came in low."));
  });

  test("a refused selected voice service does not fall back to another voice", async () => {
    speakersAvailable = true;
    speakFails = true;
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent).toContain("The voice was rejected."));
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual(["The Light. The storm came in low."]);
  });

  test("says where you are out loud, from the same status the line shows", async () => {
    const { view } = render();
    // Open the explicit launcher before using its detailed status action.
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    // The button is off until the status has arrived, which is what stops it saying nothing.
    await testing.waitFor(
      () => expect(view.getByTestId("ambient-where").hasAttribute("disabled")).toBe(false),
      { timeout: 3000 }
    );
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-where"));
    });
    await testing.waitFor(() => expect(spoken[0] ?? "").toContain("You're in Chapter One"));
  });

  test("holds the chapter being read and goes on when asked", async () => {
    // The utterance stays open so the panel has something to hold.
    utteranceAutoEnd = false;
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-pause")).toBeDefined());
    expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading");

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    });
    expect(synthesisPauseCalls).toBe(1);
    expect(synthesisResumeCalls).toBe(0);
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading")
    );

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    });
    expect(synthesisResumeCalls).toBe(1);
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading")
    );

    await testing.act(async () => {
      for (const end of pendingEnds) end();
    });
    await testing.waitFor(() => expect(view.queryByTestId("ambient-pause")).toBeNull());
  });

  for (const [paused, whereAvailable] of [[false, true], [true, true], [false, false]] as const) {
    test(`moves focus from ${paused ? "Resume reading" : "Pause reading"} to ${whereAvailable ? "Say where you are" : "the agent-actions toggle"} on completion`, async () => {
      utteranceAutoEnd = false;
      const { view } = render();
      const toggle = await view.findByRole("button", { name: "Show the agent's actions" });
      await testing.fireEvent.click(toggle);
      await testing.fireEvent.click(await view.findByRole("button", { name: "Read it aloud" }));
      const pause = await view.findByRole("button", { name: "Pause reading" });
      const where = view.getByRole("button", { name: "Say where you are" }) as HTMLButtonElement;
      // Exercise an unavailable destination at the point where focus is handed off.
      where.disabled = !whereAvailable;
      pause.focus();
      if (paused) await testing.fireEvent.click(pause);
      expect(view.getByRole("button", { name: paused ? "Resume reading" : "Pause reading" })).toBe(pause);
      expect(document.activeElement).toBe(pause);

      await testing.act(async () => { pendingEnds[0]?.(); });

      expect(view.queryByTestId("ambient-pause")).toBeNull();
      expect(document.activeElement === (whereAvailable ? where : toggle)).toBe(true);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(spoken).toEqual(["The Light. The storm came in low."]);
    });
  }

  test("leaves focus where the author moved it and never restores it on a later playback", async () => {
    utteranceAutoEnd = false;
    const { view } = render();
    const outside = testing.render(React.createElement("button", { type: "button" }, "Another chapter"))
      .getByRole("button", { name: "Another chapter" });
    const toggle = view.getByRole("button", { name: "Show the agent's actions" });
    await testing.fireEvent.click(toggle);
    const read = await view.findByRole("button", { name: "Read it aloud" });
    await testing.fireEvent.click(read);
    const pause = await view.findByRole("button", { name: "Pause reading" });
    const where = view.getByRole("button", { name: "Say where you are" });
    const unexpectedFocus = mock(() => {});
    where.addEventListener("focus", unexpectedFocus);
    toggle.addEventListener("focus", unexpectedFocus);
    pause.focus();
    outside.focus();
    expect(document.activeElement).toBe(outside);

    await testing.act(async () => { pendingEnds[0]?.(); });
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(document.activeElement).toBe(outside);
    outside.blur();
    expect(document.activeElement === document.body).toBe(true);

    await testing.fireEvent.click(read);
    await view.findByRole("button", { name: "Pause reading" });
    await testing.act(async () => { pendingEnds[1]?.(); });
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(unexpectedFocus).not.toHaveBeenCalled();
  });

  test("does not restore reading focus when the agent region unmounts", async () => {
    utteranceAutoEnd = false;
    const { view } = render();
    const toggle = view.getByRole("button", { name: "Show the agent's actions" });
    await testing.fireEvent.click(toggle);
    await testing.fireEvent.click(await view.findByRole("button", { name: "Read it aloud" }));
    const pause = await view.findByRole("button", { name: "Pause reading" });
    const where = view.getByRole("button", { name: "Say where you are" });
    const unexpectedFocus = mock(() => {});
    where.addEventListener("focus", unexpectedFocus);
    toggle.addEventListener("focus", unexpectedFocus);
    pause.focus();
    expect(document.activeElement).toBe(pause);

    view.unmount();
    await testing.act(async () => { pendingEnds[0]?.(); });

    expect(document.activeElement).toBe(document.body);
    expect(unexpectedFocus).not.toHaveBeenCalled();
  });

  test("keeps the requested chapter title through navigation, pause and rename", async () => {
    utteranceAutoEnd = false;
    const { view, openChapter } = render();
    const { agent } = (window as unknown as { studio: ReturnType<typeof studio> }).studio;
    const source = view.getByTestId("ambient-reading-source");
    expect(source.getAttribute("role")).toBe("status");
    expect(source.getAttribute("aria-live")).toBe("polite");
    expect(source.textContent).toBe("");
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toBe(status.say));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    const read = view.getByTestId("ambient-action-read_aloud");
    read.focus();
    await testing.fireEvent.click(read);
    await testing.waitFor(() => expect(source.textContent).toBe("Reading from “The Light”"));
    expect(document.activeElement).toBe(read);

    agent.ambient = async () => ({ ok: true, data: {
      ...status, chapter: { id: "ch_amb00000002", title: "The Light", order: 2, wordCount: 5 }, say: "You're in Chapter Two, The Light."
    } });
    openChapter("ch_amb00000002", "The Light", "A new boat reached shore.");
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter Two"));
    expect(source.textContent).toBe("Reading from “The Light”");
    expect(spoken).toEqual(["The Light. The storm came in low."]);
    const pause = view.getByTestId("ambient-pause");
    await testing.fireEvent.click(pause);
    expect(pause.getAttribute("aria-label")).toBe("Resume reading");
    expect(source.textContent).toBe("Reading from “The Light”");
    await testing.fireEvent.click(pause);
    expect(pause.getAttribute("aria-label")).toBe("Pause reading");
    expect(source.textContent).toBe("Reading from “The Light”");

    await testing.fireEvent.click(view.getByTestId("ambient-stop-speaking"));
    expect(source.textContent).toBe("");
    await testing.fireEvent.click(read);
    await testing.waitFor(() => expect(spoken).toEqual([
      "The Light. The storm came in low.", "The Light. A new boat reached shore."
    ]));
    openChapter("ch_amb00000002", "Second harbor", "A new boat reached shore.");
    expect(source.textContent).toBe("Reading from “The Light”");
    await testing.fireEvent.click(read);
    await testing.waitFor(() => expect(source.textContent).toBe("Reading from “Second harbor”"));
    await testing.act(async () => { pendingEnds[0]?.(); pendingErrors[1]?.(); });
    expect(source.textContent).toBe("Reading from “Second harbor”");
    expect(view.queryByTestId("ambient-note")).toBeNull();

    await testing.fireEvent.click(view.getByTestId("ambient-where"));
    await testing.waitFor(() => expect(spoken).toEqual([
      "The Light. The storm came in low.", "The Light. A new boat reached shore.",
      "Second harbor. A new boat reached shore.", "You're in Chapter Two, The Light."
    ]));
    expect(view.getByTestId("ambient-stop-speaking")).toBeDefined();
    expect(source.textContent).toBe("");
    await testing.act(async () => { pendingEnds[2]?.(); });
    expect(view.getByTestId("ambient-stop-speaking")).toBeDefined();
    await testing.act(async () => { pendingEnds[3]?.(); });
    expect(view.queryByTestId("ambient-stop-speaking")).toBeNull();
    expect(view.getByTestId("ambient-reading-source")).toBe(source);
    expect(source.textContent).toBe("");
    expect(voiceSpoken).toEqual([]);
  });

  test("a fresh read starts unpaused after a held one", async () => {
    utteranceAutoEnd = false;
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-pause")).toBeDefined());
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    });
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading")
    );

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading")
    );
    expect(synthesisPauseCalls).toBe(1);
  });

test("announces a queued device chapter only when its own utterance starts", async () => {
  holdUtteranceStart = true;
  utteranceAutoEnd = false;
  const { view, openChapter } = render();
  await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
  await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
  const read = view.getByTestId("ambient-action-read_aloud");
  const source = view.getByTestId("ambient-reading-source");
  await testing.fireEvent.click(read);
  await testing.waitFor(() => expect(pendingStarts).toHaveLength(1));
  expect(source.textContent).toBe("");
  openChapter("ch_amb00000002", "Second harbor", "A new boat reached shore.");
  await testing.fireEvent.click(read);
  await testing.waitFor(() => expect(pendingStarts).toHaveLength(2));
  await testing.act(async () => { pendingStarts[0]?.(); });
  expect(source.textContent).toBe("");
  await testing.act(async () => { pendingStarts[1]?.(); });
  expect(source.textContent).toBe("Reading from “Second harbor”");
  await testing.act(async () => { pendingStarts[0]?.(); });
  expect(source.textContent).toBe("Reading from “Second harbor”");
});

  for (const outcome of ["resolve", "reject"] as const) {
    test(`an old resume ${outcome} cannot change a newer paused provider utterance`, async () => {
      const { view, reply } = await openProviderRead();
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading"));
      const pending = deferredPlay();
      reply.playResults.push(pending.promise);
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      expect(reply.playedCount).toBe(2);

      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
      await testing.waitFor(() => expect(FakeAudio.instances).toHaveLength(2));
      const newer = FakeAudio.instances[1] as FakeAudio;
      await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading"));
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading"));
      await testing.act(async () => {
        if (outcome === "resolve") pending.resolve();
        else pending.reject(new Error("old playback failure"));
      });
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading");
      expect(view.queryByTestId("ambient-note")).toBeNull();
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      await testing.waitFor(() => expect(newer.playedCount).toBe(2));
      await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading"));
      expect(spoken).toEqual([]);
    });
  }

  test("a failed resume reports playback failure without switching voice", async () => {
    const { view, reply } = await openProviderRead();
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    const pending = deferredPlay();
    reply.playResults.push(pending.promise);
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    await testing.act(async () => { pending.reject(new Error("private playback detail")); });
    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent)
      .toBe("The selected speaking service returned audio, but playback was blocked. Try reading again."));
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One");
    expect(voiceSpoken).toEqual(["The Light. The storm came in low."]);
    expect(spoken).toEqual([]);
  });

  test("repeated resume presses do not start overlapping play attempts", async () => {
    const { view, reply } = await openProviderRead();
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    const pending = deferredPlay();
    reply.playResults.push(pending.promise);
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    expect(reply.playedCount).toBe(2);
    await testing.act(async () => { pending.resolve(); });
    await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading"));
  });

  for (const rejectAfterResume of [false, true]) {
    test(`an interrupted initial play rejection cannot end the utterance ${rejectAfterResume ? "after resume" : "while paused"}`, async () => {
      const pending = deferredPlay();
      FakeAudio.nextInitialPlay = pending.promise;
      const { view, reply } = await openProviderRead();
    const source = view.getByTestId("ambient-reading-source");
    expect(source.textContent).toBe("");
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    expect(source.textContent).toBe("");
      if (!rejectAfterResume) {
        await testing.act(async () => { pending.reject(new Error("play interrupted by pause")); });
        expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading");
      }
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      await testing.waitFor(() => expect(reply.playedCount).toBe(2));
      await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading"));
    expect(source.textContent).toBe("Reading from “The Light”");
      if (rejectAfterResume) {
        await testing.act(async () => { pending.reject(new Error("play interrupted by pause")); });
        expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading");
      }
      expect(view.queryByTestId("ambient-note")).toBeNull();
    });
  }

test("a replaced provider play cannot announce its title while the new play is pending", async () => {
  const first = deferredPlay();
  FakeAudio.nextInitialPlay = first.promise;
  const { view, openChapter } = await openProviderRead();
  const source = view.getByTestId("ambient-reading-source");
  expect(source.textContent).toBe("");
  openChapter("ch_amb00000002", "Second harbor", "A new boat reached shore.");
  const second = deferredPlay();
  FakeAudio.nextInitialPlay = second.promise;
  await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
  await testing.waitFor(() => expect(FakeAudio.instances).toHaveLength(2));
  await testing.act(async () => { first.resolve(); });
  expect(source.textContent).toBe("");
  await testing.act(async () => { second.reject(new Error("blocked playback")); });
  expect(source.textContent).toBe("");
  expect(view.getByTestId("ambient-note").textContent).toContain("playback was blocked");
});

  for (const event of ["end", "fail"] as const) {
    test(`an old provider ${event} callback cannot change a newer utterance`, async () => {
      const { view, openChapter, reply } = await openProviderRead();
      const source = view.getByTestId("ambient-reading-source");
      expect(source.textContent).toBe("Reading from “The Light”");
      openChapter("ch_amb00000002", "Second harbor", "A new boat reached shore.");
      expect(source.textContent).toBe("Reading from “The Light”");
      const { voice } = (window as unknown as { studio: ReturnType<typeof studio> }).studio;
      const speak = mock(voice.speak);
      voice.speak = speak;
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
      await testing.waitFor(() => expect(FakeAudio.instances).toHaveLength(2));
      const newer = FakeAudio.instances[1] as FakeAudio;
      await testing.waitFor(() => expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading"));
      expect(speak.mock.calls).toEqual([[{ text: "Second harbor. A new boat reached shore." }]]);
      expect(view.getByTestId("ambient-voice-receipt").textContent).toBe("Provider-reported cost: $1.25.");
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      await testing.act(async () => { reply[event](); });
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading");
      expect(source.textContent).toBe("Reading from “Second harbor”");
      expect(view.queryByTestId("ambient-note")).toBeNull();
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      await testing.waitFor(() => expect(newer.playedCount).toBe(2));
      await testing.act(async () => { newer.end(); });
      await testing.waitFor(() => expect(view.queryByTestId("ambient-pause")).toBeNull());
      expect(source.textContent).toBe("");
      expect(view.getByTestId("ambient-voice-receipt").textContent).toBe("Provider-reported cost: $1.25.");
    });
  }

  for (const event of ["end", "error"] as const) {
    test(`an old device ${event} callback cannot change a newer utterance`, async () => {
      utteranceAutoEnd = false;
      const { view } = render();
      await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
      await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
      await testing.waitFor(() => expect(pendingEnds).toHaveLength(1));
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
      await testing.waitFor(() => expect(pendingEnds).toHaveLength(2));
      const pause = view.getByRole("button", { name: "Pause reading" });
      pause.focus();
      await testing.fireEvent.click(pause);
      const focusDeparted = mock(() => {});
      pause.addEventListener("blur", focusDeparted);
      await testing.act(async () => { (event === "end" ? pendingEnds[0] : pendingErrors[0])?.(); });
      expect(view.getByRole("button", { name: "Resume reading" })).toBe(pause);
      expect(document.activeElement).toBe(pause);
      expect(focusDeparted).not.toHaveBeenCalled();
      expect(view.queryByTestId("ambient-note")).toBeNull();
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
      expect(synthesisResumeCalls).toBe(1);
      await testing.act(async () => { pendingEnds[1]?.(); });
      await testing.waitFor(() => expect(view.queryByTestId("ambient-pause")).toBeNull());
    });
  }

  test("an old provider failure cannot interrupt a newer device utterance", async () => {
    utteranceAutoEnd = false;
    const { view, reply } = await openProviderRead();
    speakersAvailable = false;
    await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    await testing.waitFor(() => expect(pendingEnds).toHaveLength(1));
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    await testing.act(async () => { reply.fail(); });
    expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading");
    expect(view.queryByTestId("ambient-note")).toBeNull();
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    expect(synthesisResumeCalls).toBe(1);
  });

  test("an old device failure cannot interrupt a newer provider utterance", async () => {
    utteranceAutoEnd = false;
    installFakeAudio();
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    await testing.waitFor(() => expect(pendingEnds).toHaveLength(1));
    speakersAvailable = true;
    await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    await testing.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    const reply = FakeAudio.instances[0] as FakeAudio;
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    await testing.act(async () => { pendingErrors[0]?.(); });
    expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading");
    expect(view.queryByTestId("ambient-note")).toBeNull();
    await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    await testing.waitFor(() => expect(reply.playedCount).toBe(2));
    expect(spoken).toEqual(["The Light. The storm came in low."]);
  });

  test("a current provider audio failure is visible", async () => {
    const { view, reply } = await openProviderRead();
    await testing.act(async () => { reply.fail(); });
    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent)
      .toBe("The selected speaking service returned audio that could not be played."));
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(view.getByTestId("ambient-reading-source").textContent).toBe("");
    expect(spoken).toEqual([]);
  });

  test("a current device speech failure is visible", async () => {
    utteranceAutoEnd = false;
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    await testing.waitFor(() => expect(pendingErrors).toHaveLength(1));
    await testing.act(async () => { pendingErrors[0]?.(); });
    await testing.waitFor(() => expect(view.getByTestId("ambient-note").textContent)
      .toBe("This device could not play the speech. Try reading again."));
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(view.getByTestId("ambient-reading-source").textContent).toBe("");
    expect(voiceSpoken).toEqual([]);
  });

  for (const failure of ["constructor", "speak"] as const) {
    test(`a synchronous device ${failure} failure settles and can be retried`, async () => {
      deviceStartFailure = failure;
      utteranceAutoEnd = false;
      const { voice } = (window as unknown as { studio: ReturnType<typeof studio> }).studio;
      const providerCancel = mock(voice.cancel);
      voice.cancel = providerCancel;
      const { view } = render();
      await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toBe(status.say));
      await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
      const read = view.getByTestId("ambient-action-read_aloud");

      await testing.act(async () => { await testing.fireEvent.click(read); });
      const note = view.getByTestId("ambient-note");
      expect(note.getAttribute("role")).toBe("status");
      expect(note.textContent).toBe("This device could not play the speech. Try reading again.");
      expect(view.getByTestId("ambient-line").textContent).toBe(status.say);
      expect(view.queryByTestId("ambient-pause")).toBeNull();
      expect(view.queryByTestId("ambient-stop-speaking")).toBeNull();
      expect(spoken).toEqual([]);
      expect(pendingEnds).toHaveLength(failure === "speak" ? 1 : 0);
      expect(pendingErrors).toHaveLength(pendingEnds.length);
      const [failedEnd] = pendingEnds;
      const [failedError] = pendingErrors;

      deviceStartFailure = null;
      await testing.act(async () => { await testing.fireEvent.click(read); });
      expect(spoken).toEqual(["The Light. The storm came in low."]);
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading");
      expect(view.queryByTestId("ambient-note")).toBeNull();

      if (failure === "speak") {
        await testing.fireEvent.click(view.getByTestId("ambient-pause"));
        await testing.act(async () => { failedEnd?.(); failedError?.(); });
        expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading");
        expect(view.queryByTestId("ambient-note")).toBeNull();
        await testing.fireEvent.click(view.getByTestId("ambient-pause"));
        expect(synthesisResumeCalls).toBe(1);
      }

      await testing.act(async () => { pendingEnds.at(-1)?.(); });
      expect(view.queryByTestId("ambient-pause")).toBeNull();
      expect(view.queryByTestId("ambient-stop-speaking")).toBeNull();
      expect(view.queryByTestId("ambient-voice-receipt")).toBeNull();
      expect(voiceSpoken).toEqual([]);
      expect(providerCancel).not.toHaveBeenCalled();
    });
  }

  test("holds and goes on with the voice service's reply the same way", async () => {
    speakersAvailable = true;
    installFakeAudio();
    const { view } = render();
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One")
    );
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(FakeAudio.instances.length).toBe(1));
    const reply = FakeAudio.instances[0] as FakeAudio;
    expect(reply.playedCount).toBe(1);
    await testing.waitFor(() => expect(view.getByTestId("ambient-pause")).toBeDefined());

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    });
    expect(reply.pausedCount).toBe(1);
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Resume reading")
    );

    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-pause"));
    });
    await testing.waitFor(() => expect(reply.playedCount).toBe(2));
    await testing.waitFor(() =>
      expect(view.getByTestId("ambient-pause").getAttribute("aria-label")).toBe("Pause reading")
    );

    await testing.act(async () => {
      reply.end();
    });
    await testing.waitFor(() => expect(view.queryByTestId("ambient-pause")).toBeNull());
  });
});

describe("the voice receipt line", () => {
  function emitVoice(view: ReturnType<typeof voiceView>) {
    const voice = (window as unknown as { studio: { voice: { emitOperation: (v: ReturnType<typeof voiceView>) => void } } }).studio.voice;
    voice.emitOperation(view);
  }

  test("a provider read-aloud settles into a receipt line with the reported cost", async () => {
    speakersAvailable = true;
    installFakeAudio();
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(FakeAudio.instances.length).toBe(1));
    const receipt = view.getByTestId("ambient-voice-receipt");
    expect(receipt.textContent).toBe("Provider-reported cost: $1.25.");
  });

  test("device speech shows no provider receipt line", async () => {
    speakersAvailable = false;
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    expect(spoken).toEqual(["The Light. The storm came in low."]);
    expect(view.queryByTestId("ambient-voice-receipt")).toBeNull();
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(view.queryByTestId("ambient-stop-speaking")).toBeNull();
  });

  test("stopping synthesis asks the host to cancel and never plays audio", async () => {
    speakersAvailable = true;
    installFakeAudio();
    const cancelMock = mock(async (input: { operationId: number }) => ({ ok: true, data: { operationId: input.operationId, accepted: true, abortedLocally: true, released: false } }));
    const gate = (() => {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => { resolve = done; });
      return { promise, resolve };
    })();
    speakGate = gate;
    const { view } = render();
    (window as unknown as { studio: { voice: Record<string, unknown> } }).studio.voice.cancel = cancelMock;
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    // The host announces the operation; the panel enters the synthesizing phase.
    await testing.act(async () => {
      emitVoice(voiceView({ kind: "tts", operationId: 42, viewRevision: 1, phase: "starting" }));
    });
    expect(view.getByTestId("ambient-reading-source").textContent).toBe("");
    const stop = view.getByTestId("ambient-stop-speaking");
    await testing.act(async () => {
      await testing.fireEvent.click(stop);
    });
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(cancelMock).toHaveBeenCalledWith({ operationId: 42 });
    // The synthesis resolves late; no audio element may appear and no playback may start.
    gate.resolve();
    await testing.act(async () => {
      await gate.promise;
    });
    expect(FakeAudio.instances.length).toBe(0);
    expect(view.getByTestId("ambient-reading-source").textContent).toBe("");
    await testing.act(async () => {
      emitVoice(voiceView({ kind: "tts", operationId: 42, viewRevision: 2, phase: "settled", status: "cancellation", cancelled: true, charge: { state: "unknown" }, dispatchedChunks: 1, settledChunks: 1 }));
    });
    expect(view.getByTestId("ambient-voice-receipt").textContent).toContain("unknown");
  });

  test("stopping playback does not cancel the settled operation and keeps the receipt", async () => {
    speakersAvailable = true;
    installFakeAudio();
    const cancelMock = mock(async (input: { operationId: number }) => ({ ok: true, data: { operationId: input.operationId, accepted: true, abortedLocally: false, released: false } }));
    const { view } = render();
    (window as unknown as { studio: { voice: Record<string, unknown> } }).studio.voice.cancel = cancelMock;
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(FakeAudio.instances.length).toBe(1));
    const reply = FakeAudio.instances[0] as FakeAudio;
    expect(view.getByTestId("ambient-voice-receipt").textContent).toBe("Provider-reported cost: $1.25.");
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-stop-speaking"));
    });
    expect(cancelMock).not.toHaveBeenCalled();
    expect(reply.pausedCount).toBe(1);
    expect(view.getByTestId("ambient-reading-source").textContent).toBe("");
    expect(view.getByTestId("ambient-voice-receipt").textContent).toBe("Stopped playing. No further provider request was made. Provider-reported cost: $1.25.");
  });

  test("a refusal with parts dispatched reports them as not played rather than as sent", async () => {
    speakersAvailable = true;
    installFakeAudio();
    speakFails = true;
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    await testing.act(async () => {
      await testing.fireEvent.click(view.getByTestId("ambient-action-read_aloud"));
    });
    await testing.waitFor(() => expect(view.getByTestId("ambient-voice-receipt").textContent).toContain("The voice was rejected."));
    expect(FakeAudio.instances.length).toBe(0);
  });
});

describe("detached reading and quick-action surface (visual owner seam only)", () => {
  test("ordinary open, close and reopen preserve the actual Ambient child without starting anything", async () => {
    function Harness() {
      const [open, setOpen] = React.useState(false);
      const launcher = React.useRef<HTMLButtonElement>(null);
      return React.createElement(AmbientToolWindow, {
        open, activityKnown: true, activities: [], launcherRef: launcher,
        onOpen: () => setOpen(true),
        onRequestClose: () => setOpen(false),
        onCloseAutoFocus: (event) => {
          event.preventDefault();
          launcher.current?.focus({ preventScroll: true });
        }
      }, React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId: status.chapter?.id ?? null, chapterTitle: "The Light",
        chapterContent: "The storm came in low.", onNextChapter: () => {}, onNotice: mock(() => {})
      }));
    }
    const view = testing.render(React.createElement(Harness));
    const body = testing.within(document.body);
    const launcher = view.getByTestId("open-ambient-window");
    expect(launcher.className).toContain("min-h-11");
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    expect(body.queryByRole("dialog")).toBeNull();
    expect(body.queryByTestId("ambient-panel")).toBeNull();
    expect(view.queryByTestId("ambient-detached-activity")).toBeNull();
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
    expect(FakeRecorder.instances).toHaveLength(0);

    launcher.focus();
    testing.fireEvent.click(launcher);
    let dialog = await body.findByRole("dialog", { name: "Reading & quick actions" });
    await testing.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const panel = testing.within(dialog);
    await testing.waitFor(() => expect(panel.getByTestId("ambient-line").textContent).toBe(status.say));
    testing.fireEvent.click(panel.getByTestId("ambient-toggle"));
    for (const id of ["ambient-action-read_aloud", "ambient-action-where_am_i", "ambient-action-keep_going",
      "ambient-mic", "ambient-send", "ambient-reading-speed", "ambient-reading-voice"]) {
      expect(panel.getByTestId(id)).toBeDefined();
    }
    const input = panel.getByTestId("ambient-input") as HTMLInputElement;
    const speed = panel.getByTestId("ambient-reading-speed") as HTMLInputElement;
    testing.fireEvent.change(input, { target: { value: "Keep this unsent draft" } });
    testing.fireEvent.change(speed, { target: { value: "1.25" } });
    testing.fireEvent.click(panel.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
    await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
    expect(input.isConnected).toBe(false);
    expect(body.queryByTestId("ambient-panel")).toBeNull();

    testing.fireEvent.click(launcher);
    dialog = await body.findByRole("dialog", { name: "Reading & quick actions" });
    const reopened = testing.within(dialog);
    expect(reopened.getByTestId("ambient-input") === input).toBe(true);
    expect(reopened.getByTestId("ambient-reading-speed") === speed).toBe(true);
    expect(input.value).toBe("Keep this unsent draft");
    expect(speed.value).toBe("1.25");
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
    expect(FakeRecorder.instances).toHaveLength(0);
  });

  test("detached activity stays visible without an invented Stop; exact owner actions are explicit", async () => {
    const onOpen = mock(() => {});
    const onRequestClose = mock(() => {});
    const onCloseAutoFocus = mock(() => {});
    const stop = mock(() => {});
    const base = { open: false, onOpen, onRequestClose, onCloseAutoFocus };
    const view = testing.render(React.createElement(AmbientToolWindow, {
      ...base, activityKnown: false, activities: [{ id: "agent", label: "Waiting for the turn acknowledgement" }]
    }));
    const activity = testing.within(view.getByTestId("ambient-detached-activity"));
    expect(activity.getByText("Activity is not confirmed. Open Reading & quick actions for details.")).toBeDefined();
    expect(activity.getByText("Waiting for the turn acknowledgement")).toBeDefined();
    expect(activity.queryByRole("button")).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onRequestClose).not.toHaveBeenCalled();
    expect(testing.within(document.body).queryByRole("dialog")).toBeNull();

    view.rerender(React.createElement(AmbientToolWindow, {
      ...base, activityKnown: true, activities: [{ id: "agent", label: "The turn is working",
        stop: { label: "Stop this turn", request: stop, disabled: false } }]
    }));
    const stopButton = view.getByRole("button", { name: "Stop this turn" });
    expect(stopButton.className).toContain("min-h-11");
    expect(stop).not.toHaveBeenCalled();
    testing.fireEvent.click(stopButton);
    expect(stop).toHaveBeenCalledTimes(1);
    view.rerender(React.createElement(AmbientToolWindow, {
      ...base, activityKnown: true, activities: [{ id: "agent", label: "Stopping…",
        stop: { label: "Stop this turn", request: stop, disabled: true } }]
    }));
    expect(view.getByText("Stopping…")).toBeDefined();
    expect(view.getByRole("button", { name: "Stop this turn" })).toHaveProperty("disabled", true);
    testing.fireEvent.click(view.getByRole("button", { name: "Stop this turn" }));
    expect(stop).toHaveBeenCalledTimes(1);
    testing.fireEvent.click(view.getByTestId("open-ambient-window"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onRequestClose).not.toHaveBeenCalled();
    view.rerender(React.createElement(AmbientToolWindow, {
      ...base, open: true, activityKnown: true, activities: [{ id: "agent", label: "Stopping…",
        stop: { label: "Stop this turn", request: stop, disabled: true } }]
    }));
    const dialog = await testing.within(document.body).findByRole("dialog", { name: "Reading & quick actions" });
    expect(view.queryByTestId("ambient-detached-activity")).toBeNull();
    const active = testing.within(dialog).getByTestId("ambient-window-activity");
    expect(testing.within(active).getByText("Stopping…")).toBeDefined();
    expect(testing.within(active).getByRole("button", { name: "Stop this turn" })).toHaveProperty("disabled", true);
    expect(testing.within(document.body).getAllByRole("button", { name: "Stop this turn" })).toHaveLength(1);
    expect(stop).toHaveBeenCalledTimes(1);
    testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Close" }));
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    view.rerender(React.createElement(AmbientToolWindow, {
      ...base, activityKnown: true, activities: [{ id: "agent", label: "Stopping…",
        stop: { label: "Stop this turn", request: stop, disabled: true } }]
    }));
    await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(view.getByTestId("ambient-detached-activity").textContent).toContain("Stopping…");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
  });
});
