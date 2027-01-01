/// <reference types="bun" />
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { AmbientStatus } from "@ai-book-studio/core/agent/ambient";
import type { AmbientIdleMoreAccess, AmbientIdleMoreOffer, AmbientIdleMoreReceipt } from "@ai-book-studio/app/lib/ambient-idle-more";
import { measureAmbientIdleAvatar, verifyAmbientIdleAvatarPaint } from "@ai-book-studio/app/lib/ambient-idle-avatar";
import type { Result, VoiceSpeakers } from "@ai-book-studio/core/ipc";
import type { AmbientConversationLayerPlacement } from "@ai-book-studio/app/lib/ambient-conversation-placement";
import type { FloatingVoiceLayerDedicatedHold, FloatingVoiceLayerTerminalNoFit } from "@ai-book-studio/app/components/FloatingVoiceConversationLayer";
import { readCurrentCompactConversationOffer, readTrustedCompactConversationInvoker } from "@ai-book-studio/app/lib/compact-conversation-native-choice";
import { createCompactConversationRegistry, type CompactConversationRegistryClaim } from "@ai-book-studio/app/lib/compact-conversation-registry";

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
let AmbientRetainedEvidence!: typeof import("@ai-book-studio/app/components/AmbientPanel").AmbientRetainedEvidence;
let resolveAmbientConversationMount!: typeof import("@ai-book-studio/app/components/AmbientPanel").resolveAmbientConversationMount;
let readAmbientReturnTarget!: typeof import("@ai-book-studio/app/components/AmbientPanel").readAmbientReturnTarget;
let readAmbientReturnComposer!: typeof import("@ai-book-studio/app/components/AmbientPanel").readAmbientReturnComposer;
let captureAmbientDedicatedCaret!: typeof import("@ai-book-studio/app/components/AmbientPanel").captureAmbientDedicatedCaret;
let captureAmbientAuthorCaret!: typeof import("@ai-book-studio/app/components/AmbientPanel").captureAmbientAuthorCaret;
let captureAmbientCloseCaret!: typeof import("@ai-book-studio/app/components/AmbientPanel").captureAmbientCloseCaret;
let releaseAmbientCloseCaret!: typeof import("@ai-book-studio/app/components/AmbientPanel").releaseAmbientCloseCaret;
let readAmbientCloseCaret!: typeof import("@ai-book-studio/app/components/AmbientPanel").readAmbientCloseCaret;
let closeAmbientReturnPane!: typeof import("@ai-book-studio/app/components/AmbientPanel").closeAmbientReturnPane;
let shouldRecoverClosedAmbientReturn!: typeof import("@ai-book-studio/app/components/AmbientPanel").shouldRecoverClosedAmbientReturn;
let FloatingVoiceConversationLayer!: typeof import("@ai-book-studio/app/components/FloatingVoiceConversationLayer").FloatingVoiceConversationLayer;
let currentFloatingDedicatedSource!: typeof import("@ai-book-studio/app/components/FloatingVoiceConversationLayer").currentFloatingDedicatedSource;
let useAmbientIdleAvatar!: typeof import("@ai-book-studio/app/hooks/use-ambient-idle-avatar").useAmbientIdleAvatar;
let FloatingVoiceAvatarIndicator!: typeof import("@ai-book-studio/app/components/FloatingVoiceAvatarIndicator").FloatingVoiceAvatarIndicator;
let createPortal!: typeof import("react-dom").createPortal;

/** The globals this file replaces, so the next file finds the ones this file found. */
const realGlobals = {
  MediaRecorder: (globalThis as { MediaRecorder?: unknown }).MediaRecorder,
  AudioContext: (globalThis as { AudioContext?: unknown }).AudioContext,
  SpeechSynthesisUtterance: (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance
};

beforeAll(async () => {
  testing = await mountDom();
  ({ AmbientPanel, AmbientRetainedEvidence, resolveAmbientConversationMount, readAmbientReturnTarget, readAmbientReturnComposer, captureAmbientDedicatedCaret, captureAmbientAuthorCaret, captureAmbientCloseCaret,
    releaseAmbientCloseCaret, readAmbientCloseCaret, closeAmbientReturnPane, shouldRecoverClosedAmbientReturn } =
    await import("@ai-book-studio/app/components/AmbientPanel"));
  ({ FloatingVoiceConversationLayer, currentFloatingDedicatedSource } = await import("@ai-book-studio/app/components/FloatingVoiceConversationLayer"));
  ({ useAmbientIdleAvatar } = await import("@ai-book-studio/app/hooks/use-ambient-idle-avatar"));
  ({ FloatingVoiceAvatarIndicator } = await import("@ai-book-studio/app/components/FloatingVoiceAvatarIndicator"));
  ({ createPortal } = await import("react-dom"));
});
afterAll(async () => {
  await unmountDom();
});



const BOOK = "book_amb000001";

interface PendingAvatarHarnessProps {
  readCurrentDialog: () => HTMLElement | null;
  observeAnchor: (element: HTMLElement) => void;
  onPortalMounted: (anchor: HTMLElement | null) => void;
}

/** Stable test component; each fixture supplies its own physical observer and current drawer. */
function PendingAvatarHarness({ readCurrentDialog, observeAnchor, onPortalMounted }: PendingAvatarHarnessProps) {
  const anchor = React.useRef<HTMLElement | null>(null);
  const localToggle = React.useRef<HTMLButtonElement | null>(null);
  const avatar = useAmbientIdleAvatar({ eligible: true, bookId: BOOK, chapterId: "ch_amb00000001",
    anchor, localToggle, readCheckedLandscapeMenu: readCurrentDialog });
  const ownAnchor = React.useCallback((element: HTMLElement | null) => {
    anchor.current = element;
    if (element) observeAnchor(element);
  }, [observeAnchor]);
  const attachPortal = React.useCallback((node: HTMLDivElement | null) => {
    if (node) onPortalMounted(anchor.current);
    return avatar.portalRef(node);
  }, [avatar.portalRef, onPortalMounted]);
  const candidate = avatar.candidate;
  return React.createElement(React.Fragment, null,
    React.createElement("section", { ref: ownAnchor, hidden: avatar.hideLauncher, "data-testid": "pending-avatar-anchor" },
      React.createElement("button", { ref: localToggle, type: "button" }, "Reading actions")),
    candidate ? createPortal(React.createElement("div", { ref: attachPortal, className: "contents" },
      React.createElement(FloatingVoiceAvatarIndicator, { mode: "legacy-reading-actions",
        state: { kind: "idle", owner: candidate.measurement.owner, layoutRevision: candidate.measurement.layoutRevision },
        measurement: candidate.measurement, detailsOpen: false, onOpenDetails: () => {},
        checkedDetails: React.createElement(React.Fragment), checkedFallback: React.createElement(React.Fragment) })),
      candidate.geometry.portalTarget) : null);
}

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

describe("current read-only landscape navigation safety", () => {
  test("only the live local owner with a fresh actual checked idle read may admit a new navigation modal", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const firstGate = Promise.withResolvers<{ ok: boolean; data: AmbientStatus }>();
    let replyGate = firstGate;
    agent.ambient = mock(() => replyGate.promise);
    let current: (() => boolean) | null = null;
    const registered: Array<() => boolean> = [];
    const registerLandscapeModalSafety = (read: () => boolean) => {
      current = read;
      registered.push(read);
      return () => { if (current === read) current = null; };
    };
    const onLandscapeModalSafetyChange = mock(() => {});
    const props = {
      bookId: BOOK, chapterId: status.chapter!.id, chapterTitle: "The Light", chapterContent: "The storm came in low.",
      onNextChapter: () => {}, onNotice: mock(() => {}), registerLandscapeModalSafety, onLandscapeModalSafetyChange
    };
    const view = testing.render(React.createElement(AmbientPanel, props));
    const read = () => current?.() === true;
    expect(registered).toHaveLength(1);
    expect(read()).toBe(false);
    await testing.act(async () => { firstGate.resolve({ ok: true, data: status }); await firstGate.promise; });
    await testing.waitFor(() => expect(read()).toBe(true));
    expect(onLandscapeModalSafetyChange).toHaveBeenCalled();
    const firstRead = registered[0]!;
    // An unrelated current event revokes the prior read synchronously, before a render.
    await testing.act(async () => {
      for (const listener of [...listeners]) listener({ turnId: "turn_other_navigation", type: "text", delta: "Synthetic" });
      expect(firstRead()).toBe(false);
    });
    replyGate = Promise.withResolvers<{ ok: boolean; data: AmbientStatus }>();
    await testing.act(async () => {
      for (const listener of [...listeners]) listener({ turnId: "turn_other_navigation", type: "done" });
      expect(firstRead()).toBe(false);
    });
    await testing.act(async () => { replyGate.resolve({ ok: true, data: status }); await replyGate.promise; });
    await testing.waitFor(() => expect(read()).toBe(true));

    // A harmless local focus/inspection is not a permanently attempted operation.
    // Opening and closing details retires the old read; ordinary close reads current idle.
    testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    expect(read()).toBe(false);
    view.getByTestId("ambient-where").focus();
    expect(read()).toBe(false);
    testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      outside.focus();
      await testing.waitFor(() => expect(read()).toBe(true));
    } finally { outside.remove(); }

    // Explicit local input is retained evidence even if the text is subsequently cleared.
    testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    const input = view.getByTestId("ambient-input");
    testing.fireEvent.change(input, { target: { value: "Synthetic retained words" } });
    expect(read()).toBe(false);
    testing.fireEvent.change(input, { target: { value: "" } });
    expect(read()).toBe(false);
    const nextChapter = "ch_amb00000002";
    const nextStatus: AmbientStatus = { ...status, chapter: { ...status.chapter!, id: nextChapter } };
    replyGate = Promise.withResolvers<{ ok: boolean; data: AmbientStatus }>();
    view.rerender(React.createElement(AmbientPanel, { ...props, chapterId: nextChapter }));
    expect(firstRead()).toBe(false);
    expect(registered).toHaveLength(2);
    await testing.act(async () => { replyGate.resolve({ ok: true, data: nextStatus }); await replyGate.promise; });
    expect(read()).toBe(false);
    const nextRead = registered[1]!;
    view.unmount();
    expect(current).toBeNull();
    expect(firstRead()).toBe(false);
    expect(nextRead()).toBe(false);
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(FakeRecorder.instances).toEqual([]);
    expect(voiceSpoken).toEqual([]);
  });
});

describe("Ambient saved-content refresh scope", () => {
  test("initial chapter hydration and scope changes use only the immediate read; same-scope saved changes debounce and revoke stale idle", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    let heldReply: Promise<{ ok: true; data: AmbientStatus }> | null = null;
    const ambient = mock((bookId?: string, chapterId?: string | null) => {
      const data: AmbientStatus = { ...status, book: { ...status.book, id: bookId ?? BOOK },
        chapter: chapterId ? { ...status.chapter!, id: chapterId } : null };
      return heldReply ?? Promise.resolve({ ok: true as const, data });
    });
    agent.ambient = ambient;
    const registered: Array<() => boolean> = [];
    const registerLandscapeModalSafety = (read: () => boolean) => { registered.push(read); return () => {}; };
    const props = {
      bookId: BOOK, chapterId: null as string | null, chapterTitle: "", chapterContent: "",
      onNextChapter: () => {}, onNotice: mock(() => {}), registerLandscapeModalSafety,
      onLandscapeModalSafetyChange: mock(() => {})
    };
    const scheduleDescriptor = Object.getOwnPropertyDescriptor(window, "setTimeout");
    const cancelDescriptor = Object.getOwnPropertyDescriptor(window, "clearTimeout");
    const schedule = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window);
    // Preserve actual numeric browser and native object handles without coercion.
    type TimerHandle = number | ReturnType<typeof window.setTimeout>;
    const pending = new Map<TimerHandle, () => void>();
    let debounceRegistrations = 0;
    // Hold only this component's exact 600ms saved-content timer until we
    // exercise its actual callback. Every other ordinary timer stays real.
    Object.defineProperty(window, "setTimeout", { configurable: true, value:
      (handler: Parameters<typeof window.setTimeout>[0], delay?: number, ...args: unknown[]) => {
        if (delay !== 600) return schedule(handler, delay, ...args);
        if (typeof handler !== "function") throw new Error("Expected actual Ambient debounce callback");
        debounceRegistrations++;
        const handle = schedule(() => {}, 60_000);
        pending.set(handle, () => handler(...args));
        return handle;
      }
    });
    Object.defineProperty(window, "clearTimeout", { configurable: true, value:
      (handle: TimerHandle) => { pending.delete(handle); cancel(handle); }
    });
    let mounted: ReturnType<typeof testing.render> | null = null;
    try {
      const view = testing.render(React.createElement(AmbientPanel, props));
      mounted = view;
      const read = () => registered.at(-1)?.() === true;
      await testing.waitFor(() => expect(read()).toBe(true));
      expect(ambient.mock.calls).toEqual([[BOOK, null]]);
      expect(debounceRegistrations).toBe(0);
      const firstRead = registered[0]!;
      const chapterId = status.chapter!.id;
      const selected = { ...props, chapterId, chapterTitle: "The Light", chapterContent: "Synthetic saved first body." };
      view.rerender(React.createElement(AmbientPanel, selected));
      await testing.waitFor(() => expect(read()).toBe(true));
      expect(firstRead()).toBe(false);
      expect(ambient.mock.calls).toEqual([[BOOK, null], [BOOK, chapterId]]);
      expect(debounceRegistrations).toBe(0);
      expect(pending.size).toBe(0);

      // A real changed saved value in the same scope still takes the original
      // 600ms path and the old receipt is false as soon as that read starts.
      const sameChapterRead = registered.at(-1)!;
      const changed = { ...selected, chapterContent: "Synthetic saved body changed." };
      view.rerender(React.createElement(AmbientPanel, changed));
      expect(debounceRegistrations).toBe(1);
      expect(pending.size).toBe(1);
      expect(ambient.mock.calls).toHaveLength(2);
      const timer = [...pending.entries()][0]!;
      const gate = Promise.withResolvers<{ ok: true; data: AmbientStatus }>();
      heldReply = gate.promise;
      cancel(timer[0]);
      pending.delete(timer[0]);
      await testing.act(async () => {
        timer[1]();
        expect(sameChapterRead()).toBe(false);
      });
      expect(ambient.mock.calls).toEqual([[BOOK, null], [BOOK, chapterId], [BOOK, chapterId]]);
      expect(sameChapterRead()).toBe(false);
      heldReply = null;
      await testing.act(async () => { gate.resolve({ ok: true, data: status }); await gate.promise; });
      await testing.waitFor(() => expect(sameChapterRead()).toBe(true));

      // A pending same-scope debounce is cancelled on a subsequent visit;
      // the new chapter does not start another delayed read as well.
      view.rerender(React.createElement(AmbientPanel, { ...changed, chapterContent: "One more saved revision." }));
      expect(debounceRegistrations).toBe(2);
      expect(pending.size).toBe(1);
      const nextChapter = "ch_amb00000002";
      view.rerender(React.createElement(AmbientPanel, { ...changed, chapterId: nextChapter, chapterContent: "Different saved chapter." }));
      await testing.waitFor(() => expect(read()).toBe(true));
      expect(sameChapterRead()).toBe(false);
      expect(debounceRegistrations).toBe(2);
      expect(pending.size).toBe(0);
      expect(ambient.mock.calls).toEqual([[BOOK, null], [BOOK, chapterId], [BOOK, chapterId], [BOOK, nextChapter]]);
      expect(started).toEqual([]);
      expect(spoken).toEqual([]);
      expect(FakeRecorder.instances).toEqual([]);
    } finally {
      try {
        mounted?.unmount();
      } finally {
        try {
          for (const handle of pending.keys()) cancel(handle);
        } finally {
          if (scheduleDescriptor) Object.defineProperty(window, "setTimeout", scheduleDescriptor);
          else Reflect.deleteProperty(window, "setTimeout");
          if (cancelDescriptor) Object.defineProperty(window, "clearTimeout", cancelDescriptor);
          else Reflect.deleteProperty(window, "clearTimeout");
        }
      }
    }
  });
});

describe("landscape navigation bridge custody", () => {
  test("a delayed B status read cannot be adopted by restored A or revive A's observed retired getter", async () => {
    const original = window.studio;
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    agent.ambient = mock(async () => ({ ok: true, data: status }));
    const registered: Array<() => boolean> = [];
    const registerLandscapeModalSafety = (read: () => boolean) => { registered.push(read); return () => {}; };
    const props = {
      bookId: BOOK, chapterId: status.chapter!.id, chapterTitle: "The Light", chapterContent: "The storm came in low.",
      onNextChapter: () => {}, onNotice: mock(() => {}), registerLandscapeModalSafety,
      onLandscapeModalSafetyChange: mock(() => {})
    };
    const view = testing.render(React.createElement(AmbientPanel, props));
    const read = registered[0]!;
    await testing.waitFor(() => expect(read()).toBe(true));
    const gate = Promise.withResolvers<{ ok: true; data: AmbientStatus }>();
    const foreignAmbient = mock(() => gate.promise);
    const foreign = { ...original, agent: { ...original.agent, ambient: foreignAmbient } };
    try {
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: foreign });
      await testing.act(async () => {
        // The actual existing event listener initiates an ordinary ambient read through B.
        for (const listener of [...listeners]) listener({ turnId: "turn_other_bridge", type: "stopped" });
      });
      expect(foreignAmbient).toHaveBeenCalledTimes(1);
      expect(read()).toBe(false);
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: original });
      await testing.act(async () => { gate.resolve({ ok: true, data: status }); await gate.promise; });
      // Ordinary existing visual status remains usable; it is not a navigation receipt.
      await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toBe(status.say));
      expect(read()).toBe(false);
      await testing.act(async () => {
        for (const listener of [...listeners]) listener({ turnId: "turn_other_bridge", type: "stopped" });
      });
      await testing.waitFor(() => expect(agent.ambient).toHaveBeenCalledTimes(2));
      expect(read()).toBe(false);
      expect(started).toEqual([]);
      expect(spoken).toEqual([]);
      expect(FakeRecorder.instances).toEqual([]);
    } finally {
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: original });
      view.unmount();
    }
    expect(read()).toBe(false);
  });
});

describe("checked empty Ambient parent read custody", () => {
  test("actual mounted read binds the parent before and after host reply, without hiding the local launcher", async () => {
    const original = window.studio;
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const empty: AmbientStatus = { ...status, chapter: null, progress: { chapters: 0, words: 0, lastOrder: 0 },
      say: "Synthetic empty book." };
    let gate = Promise.withResolvers<{ ok: true; data: AmbientStatus }>();
    const ambient = mock(() => gate.promise);
    agent.ambient = ambient;
    let currentParent: object | null = null;
    const readCheckedEmptyParentVisit = () => currentParent;
    const reads: Array<() => boolean> = [];
    const registerLandscapeModalSafety = (_read: () => boolean, readEmpty?: () => object | null) => {
      if (readEmpty) reads.push(() => readEmpty() !== null);
      return () => {};
    };
    const props = {
      bookId: BOOK, chapterId: null, chapterTitle: "", chapterContent: "",
      onNextChapter: () => {}, onNotice: mock(() => {}), registerLandscapeModalSafety,
      readCheckedEmptyParentVisit,
    };
    const view = testing.render(React.createElement(AmbientPanel, { ...props, emptyParentVisit: null }));
    const read = reads[0]!;
    expect(read()).toBe(false);
    const a = {};
    currentParent = a;
    await testing.act(async () => { gate.resolve({ ok: true, data: empty }); await gate.promise; });
    expect(read()).toBe(false);
    gate = Promise.withResolvers<{ ok: true; data: AmbientStatus }>();
    view.rerender(React.createElement(AmbientPanel, { ...props, emptyParentVisit: a }));
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(2));
    expect(read()).toBe(false);
    await testing.act(async () => { gate.resolve({ ok: true, data: empty }); await gate.promise; });
    await testing.waitFor(() => expect(read()).toBe(true));
    const panel = view.getByTestId("ambient-panel");
    expect(panel.hidden).toBe(false);
    expect(view.queryByTestId("floating-voice-avatar-open")).toBeNull();
    // Even exact identity restoration cannot revive the same already retired read.
    currentParent = {};
    expect(read()).toBe(false);
    currentParent = a;
    expect(read()).toBe(false);
    const b = {};
    currentParent = b;
    gate = Promise.withResolvers<{ ok: true; data: AmbientStatus }>();
    view.rerender(React.createElement(AmbientPanel, { ...props, emptyParentVisit: b }));
    await testing.waitFor(() => expect(ambient).toHaveBeenCalledTimes(3));
    expect(read()).toBe(false);
    await testing.act(async () => { gate.resolve({ ok: true, data: empty }); await gate.promise; });
    await testing.waitFor(() => expect(read()).toBe(true));
    try {
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: { ...original } });
      expect(read()).toBe(false);
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: original });
      expect(read()).toBe(false);
    } finally {
      Object.defineProperty(window, "studio", { configurable: true, writable: true, value: original });
      view.unmount();
    }
    expect(read()).toBe(false);
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(FakeRecorder.instances).toEqual([]);
  });
});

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

  test("saved checkpoint and conversation history remain in explicit details without forcing a permanent idle strip", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const historical: AmbientStatus = {
      ...status,
      lastChange: { what: "I changed The Light", at: "2026-10-26T12:00:00.000Z" },
      lastSaid: "A previous saved conversation, not words captured by this owner.",
      say: `${status.say} Last change: I changed The Light.`,
      actions: [...status.actions, { id: "undo", label: "Undo", spoken: "Undo", available: true }]
    };
    agent.ambient = async () => ({ ok: true, data: historical });
    const undo = mock(agent.undoLast);
    agent.undoLast = undo;
    const { view } = render();
    const panel = view.getByTestId("ambient-panel");
    const toggle = view.getByTestId("ambient-toggle");
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(view.getByTestId("ambient-line").textContent).toBe(historical.say);
    expect(view.getByTestId("ambient-line").parentElement?.className).toBe("sr-only");
    expect(view.queryByTestId("ambient-action-undo")).toBeNull();
    testing.fireEvent.click(toggle);
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(view.getByTestId("ambient-line").textContent).toBe(historical.say);
    expect(view.getByTestId("ambient-line").parentElement?.className).not.toBe("sr-only");
    expect(view.getByTestId("ambient-action-undo").hasAttribute("disabled")).toBe(false);
    testing.fireEvent.click(toggle);
    expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
    expect(undo).not.toHaveBeenCalled();
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
    expect(FakeRecorder.instances).toEqual([]);
  });

  test("unrelated current activity still invalidates idle, and local retained words outrank later historical status", async () => {
    const agent = (window as unknown as { studio: ReturnType<typeof studio> }).studio.agent;
    const { view } = render();
    const panel = view.getByTestId("ambient-panel");
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    const historical: AmbientStatus = {
      ...status,
      lastChange: { what: "I changed The Light", at: "2026-10-26T12:00:00.000Z" },
      lastSaid: "A stored earlier answer.",
      say: `${status.say} Last change: I changed The Light.`
    };
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "text", turnId: "turn_other0001", delta: "Synthetic current activity" });
    });
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    agent.ambient = async () => ({ ok: true, data: { ...historical, working: true } });
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_other0001" });
    });
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    agent.ambient = async () => ({ ok: true, data: historical });
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_other0002" });
    });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(view.getByTestId("ambient-line").textContent).toBe(historical.say);
    const toggle = view.getByTestId("ambient-toggle");
    testing.fireEvent.click(toggle);
    const input = view.getByTestId("ambient-input") as HTMLInputElement;
    testing.fireEvent.change(input, { target: { value: "Synthetic retained unsent words" } });
    testing.fireEvent.click(toggle);
    await testing.act(async () => {
      for (const listener of listeners) listener({ type: "done", turnId: "turn_other0003" });
    });
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByTestId("ambient-input") === input).toBe(true);
    expect(input.value).toBe("Synthetic retained unsent words");
    expect(view.getByTestId("ambient-line").textContent).toBe(historical.say);
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);
    expect(FakeRecorder.instances).toEqual([]);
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

describe("measured legacy idle avatar portal (synthetic DOM geometry only)", () => {
  test("only a painted safe titlebar avatar suppresses the row; the same local owner returns on open and no-fit", async () => {
    const doc = document;
    const root = doc.createElement("div");
    root.id = "root";
    root.style.padding = "0px";
    root.style.setProperty("--touch-target", "44px");
    root.style.setProperty("--space-1", "4px");
    const workspace = doc.createElement("div");
    workspace.setAttribute("data-testid", "workspace-view");
    const header = doc.createElement("header");
    header.setAttribute("data-testid", "workspace-header");
    header.tabIndex = -1;
    const back = doc.createElement("button");
    back.textContent = "Back";
    const save = doc.createElement("button");
    save.textContent = "Save";
    const more = doc.createElement("button");
    more.textContent = "Book tools";
    more.setAttribute("data-testid", "open-book-tools");
    header.append(back, save, more);
    const dialog = doc.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-more-menu-epoch", "1");
    const menuItem = doc.createElement("button");
    menuItem.setAttribute("data-testid", "more-reading-actions");
    menuItem.textContent = "Reading & quick actions";
    const scrollport = doc.createElement("div");
    scrollport.style.overflowY = "auto";
    scrollport.append(menuItem);
    dialog.append(scrollport);
    const container = doc.createElement("div");
    workspace.append(header, container);
    root.append(workspace);
    doc.body.append(root);

    let blockedHeader = false;
    let headerWidth = 640;
    let saveOffset = 0;
    let coveredAvatarEdge = false;
    let clippedAvatarParent = false;
    let badPaint = false;
    let badPaintAfterHide = false;
    let attemptedInvalidAvatarFocus = 0;
    let badPaintChecks = 0;
    let clippedLauncher = false;
    let coveredLauncherEdge = false;
    let clippedMenu = false;
    const workspaceOwner = {};
    const registration = { current: null as AmbientIdleMoreOffer | null };
    let published: AmbientIdleMoreReceipt | null = null;
    const subscriptions = new Set<() => void>();
    const notify = () => { for (const listener of [...subscriptions]) listener(); };
    const access: AmbientIdleMoreAccess = {
      workspaceOwner, bookId: BOOK, chapterId: null,
      register(offer) {
        registration.current = offer;
        notify();
        return () => { if (registration.current === offer) { registration.current = null; published = null; notify(); } };
      },
      subscribe(listener) { subscriptions.add(listener); return () => { subscriptions.delete(listener); }; },
      read() { return published; }
    };
    const restore: Array<() => void> = [];
    function override(target: object, key: string, value: unknown) {
      const previous = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true, writable: true });
      restore.push(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
    }
    const fixtureRect = (element: HTMLElement): DOMRect => {
      if (element === header) return new DOMRect(0, 0, headerWidth, 64);
      if (element === back) return blockedHeader ? new DOMRect(0, 0, headerWidth, 64) : new DOMRect(8, 10, 44, 44);
      if (element === save) return new DOMRect(580 + saveOffset, 10, 44, 44);
      if (element === more) return new DOMRect(460, clippedLauncher ? -8 : 10, 44, 44);
      if (element === dialog) return new DOMRect(160, 80, 320, 250);
      if (element === scrollport) return new DOMRect(180, 100, 280, 80);
      if (element === menuItem) return new DOMRect(200, clippedMenu ? 156 : 100, 240, 44);
      if (clippedAvatarParent && element.getAttribute("data-testid") === "ambient-idle-avatar-portal") {
        const avatar = element.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
        if (avatar) {
          const box = fixtureRect(avatar);
          return new DOMRect(box.x + 2, box.y, box.width - 2, box.height);
        }
      }
      if (element.getAttribute("data-testid") === "floating-voice-avatar-open") {
        const parent = element.closest<HTMLElement>('[data-testid="floating-voice-avatar"]');
        if (parent) {
          const invalid = badPaint || (badPaintAfterHide && !!doc.querySelector('[data-testid="ambient-panel"][hidden]'));
          if (invalid) badPaintChecks++;
          return new DOMRect(Number.parseFloat(parent.style.left), Number.parseFloat(parent.style.top),
            invalid ? 40 : Number.parseFloat(parent.style.width), Number.parseFloat(parent.style.height));
        }
      }
      return new DOMRect(0, 0, 0, 0);
    };
    const within = (box: DOMRect, x: number, y: number) =>
      x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;

    const originalFocus = HTMLElement.prototype.focus;
    override(HTMLElement.prototype, "focus", function(this: HTMLElement, options?: FocusOptions) {
      if (badPaintAfterHide && this.getAttribute("data-testid") === "floating-voice-avatar-open" &&
          doc.querySelector('[data-testid="ambient-panel"][hidden]')) attemptedInvalidAvatarFocus++;
      originalFocus.call(this, options);
    });
    override(HTMLElement.prototype, "getBoundingClientRect", function(this: HTMLElement) { return fixtureRect(this); });
    override(HTMLElement.prototype, "getClientRects", function(this: HTMLElement) {
      const box = fixtureRect(this);
      return box.width > 0 && box.height > 0 ? [box] : [];
    });
    override(doc, "elementFromPoint", (x: number, y: number) => {
      const avatar = doc.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
      if (avatar && within(fixtureRect(avatar), x, y)) {
        return coveredAvatarEdge && x <= fixtureRect(avatar).x + 2.5 ? header : avatar;
      }
      if (dialog.isConnected && within(fixtureRect(menuItem), x, y)) return menuItem;
      if (within(fixtureRect(more), x, y)) {
        return coveredLauncherEdge && x <= fixtureRect(more).x + 2.5 ? header : more;
      }
      if (within(fixtureRect(back), x, y)) return back;
      if (within(fixtureRect(save), x, y)) return save;
      return within(fixtureRect(header), x, y) ? header : null;
    });
    override(scrollport, "clientWidth", 280);
    override(scrollport, "clientHeight", 80);
    override(scrollport, "clientLeft", 0);
    override(scrollport, "clientTop", 0);
    override(window.studio, "platform", "darwin");
    override(window, "visualViewport", { width: 640, height: 568, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} });
    override(window, "ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    let unmount: (() => void) | undefined;
    try {
      expect(measureAmbientIdleAvatar(container, null)).toBeNull();
      window.studio.platform = "web";
      expect(measureAmbientIdleAvatar(container, null)).not.toBeNull();
      const view = testing.render(React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId: null, chapterTitle: "The Light", chapterContent: "The storm came in low.",
        moreAccess: access, onNextChapter: () => {}, onNotice: mock(() => {})
      }), { container });
      unmount = () => view.unmount();
      const body = testing.within(doc.body);
      const panel = body.getByTestId("ambient-panel");
      const localToggle = body.getByTestId("ambient-toggle");
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      const portal = body.getByTestId("ambient-idle-avatar-portal");
      const placed = body.getByTestId("floating-voice-avatar");
      const open = body.getByRole("button", { name: "Open Reading & quick actions" });
      expect(portal.parentElement === doc.body).toBe(true);
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(placed.style.position).toBe("fixed");
      expect(placed.style.width).toBe("44px");
      expect(placed.style.left).toBe("532px");
      expect(placed.style.top).toBe("4px");
      expect(started).toEqual([]);
      expect(spoken).toEqual([]);
      expect(FakeRecorder.instances).toEqual([]);
      open.focus();
      testing.fireEvent.click(open);
      // This fixture supplies only header/44px avatar geometry; no real card box is measured.
      // The same owner must retain explicit controls, not claim a qualified floating card.
      await testing.waitFor(() => expect(body.getByTestId("ambient-floating-conversation-fallback").isConnected).toBe(true));
      expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-conversation-fallback");
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(body.getByTestId("ambient-panel") === panel).toBe(true);
      expect(body.getByTestId("ambient-toggle") === localToggle).toBe(true);
      expect(body.getByTestId("ambient-input").isConnected).toBe(true);
      expect(body.getByTestId("ambient-floating-conversation-refusal").textContent).toContain("No checked floating slot");
      testing.fireEvent.click(body.getByTestId("ambient-floating-conversation-collapse"));
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      const reopened = body.getByRole("button", { name: "Open Reading & quick actions" });
      expect(document.activeElement === reopened).toBe(true);

      // A header that now has no safe unused slot must keep the exact ordinary launcher.
      blockedHeader = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
      expect(panel.hasAttribute("hidden")).toBe(false);
      expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull();
      expect(body.getByTestId("ambient-toggle") === localToggle).toBe(true);
      expect(document.activeElement === localToggle).toBe(true);

      // A pointer-hit DOMRect is not proof that the entire avatar is exposed/reachable.
      // Rotate actual available geometry for each genuinely new paint probe.
      const failures: Array<(button: HTMLButtonElement, host: HTMLElement) => void> = [
        (button) => { button.disabled = true; },
        (button) => { button.tabIndex = -1; },
        (button) => { button.setAttribute("aria-disabled", "true"); },
        (_button, host) => { host.setAttribute("inert", ""); },
        (_button, host) => { host.setAttribute("aria-hidden", "true"); },
        (button) => { button.style.opacity = "0"; },
        (_button, host) => { host.style.opacity = "0"; },
        (_button, host) => {
          clippedAvatarParent = true;
          host.style.overflow = "hidden";
          override(host, "clientWidth", 42);
          override(host, "clientHeight", 44);
          override(host, "clientLeft", 0);
          override(host, "clientTop", 0);
        },
        () => {
          coveredAvatarEdge = true;
          doc.body.dispatchEvent(new Event("transitioncancel", { bubbles: true }));
        },
        () => {
          coveredAvatarEdge = true;
          doc.body.dispatchEvent(new Event("animationcancel", { bubbles: true }));
        },
        () => { doc.documentElement.setAttribute("inert", ""); },
        () => { doc.documentElement.setAttribute("aria-hidden", "true"); }
      ];
      blockedHeader = false;
      for (const fail of failures) {
        headerWidth--;
        await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
        await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
        const button = body.getByRole("button", { name: "Open Reading & quick actions" }) as HTMLButtonElement;
        const host = body.getByTestId("ambient-idle-avatar-portal");
        // Observe the changed accessibility/style attributes and cancel events themselves.
        // Do not make a synthetic resize conceal a missing semantic observer.
        await testing.act(async () => { fail(button, host); });
        await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
        expect(panel.hasAttribute("hidden")).toBe(false);
        expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull();
        expect(body.getByTestId("ambient-toggle") === localToggle).toBe(true);
        clippedAvatarParent = false;
        coveredAvatarEdge = false;
        doc.documentElement.removeAttribute("inert");
        doc.documentElement.removeAttribute("aria-hidden");
      }

      // A competing element becomes a modal by role mutation alone, without new geometry or resize.
      dialog.removeAttribute("role");
      doc.body.append(dialog);
      headerWidth--;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      await testing.act(async () => { dialog.setAttribute("role", "dialog"); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
      expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull();
      dialog.remove();

      // The second, post-suppression check revokes a probe that first looked reachable.
      // In that same commit, a pending local focus transfer must never focus the invalid avatar.
      const beforeRevocation = badPaintChecks;
      headerWidth--;
      badPaintAfterHide = true;
      localToggle.focus();
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(badPaintChecks).toBeGreaterThan(beforeRevocation));
      await testing.waitFor(() => expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull());
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      expect(attemptedInvalidAvatarFocus).toBe(0);
      expect(document.activeElement === localToggle).toBe(true);
      badPaintAfterHide = false;

      // A replacement measured avatar in the same visit cannot carry an obsolete focus request
      // into a later no-fit after the author deliberately focused elsewhere and released focus.
      headerWidth--;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      const beforeReplacement = body.getByTestId("floating-voice-avatar").style.left;
      body.getByRole("button", { name: "Open Reading & quick actions" }).focus();
      headerWidth -= 2;
      // Shift the real save control too, so the preferred measured corner is genuinely different.
      saveOffset = -4;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(body.getByTestId("floating-voice-avatar").style.left).not.toBe(beforeReplacement));
      expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar");
      back.focus();
      back.blur();
      blockedHeader = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
      expect(document.activeElement === localToggle).toBe(false);
      blockedHeader = false;

      // An old focused avatar must not transfer focus to a new chapter's local launcher.
      headerWidth--;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      body.getByRole("button", { name: "Open Reading & quick actions" }).focus();
      blockedHeader = true;
      view.rerender(React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId: "ch_amb00000002", chapterTitle: "Second harbor", chapterContent: "A new boat reached shore.",
        moreAccess: access, onNextChapter: () => {}, onNotice: mock(() => {})
      }));
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).not.toBe("floating-avatar"));
      expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull();
      expect(document.activeElement === localToggle).toBe(false);
      expect(body.queryByTestId("ambient-input")).toBeNull();
      view.rerender(React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId: null, chapterTitle: "The Light", chapterContent: "The storm came in low.",
        moreAccess: access, onNextChapter: () => {}, onNotice: mock(() => {})
      }));
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
      expect(document.activeElement === localToggle).toBe(false);

      // Free space alone is insufficient if the actual portal control paints undersized.
      blockedHeader = false;
      badPaint = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(badPaintChecks).toBeGreaterThan(0));
      await testing.waitFor(() => expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull());
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      expect(panel.hasAttribute("hidden")).toBe(false);
      // Native Electron chrome is not qualified by DOM hit evidence alone.
      badPaint = false;
      window.studio.platform = "darwin";
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
      expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull();

      // On a measured no-fit web layout only the actual current More owner may replace the row.
      window.studio.platform = "web";
      blockedHeader = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(registration.current).not.toBeNull());
      const offer = registration.current;
      if (!offer) throw new Error("missing synthetic More offer");
      const fresh: AmbientIdleMoreReceipt = { offer, workspaceOwner, mode: "launcher", launcher: more, control: more };
      await testing.act(async () => { published = { ...fresh, workspaceOwner: {} }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      // A 44px DOMRect and center hit alone are insufficient for a partly offscreen target.
      clippedLauncher = true;
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      clippedLauncher = false;
      coveredLauncherEdge = true;
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      coveredLauncherEdge = false;
      // A pointer-hit control is not necessarily a perceived or keyboard-reachable one.
      more.tabIndex = -1;
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      more.tabIndex = 0;
      more.setAttribute("aria-disabled", "true");
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      more.removeAttribute("aria-disabled");
      header.setAttribute("inert", "");
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      header.removeAttribute("inert");
      header.setAttribute("aria-hidden", "true");
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      header.removeAttribute("aria-hidden");
      more.style.opacity = "0";
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      more.style.opacity = "1";
      header.style.opacity = "0";
      await testing.act(async () => { published = { ...fresh }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      header.style.opacity = "1";
      localToggle.focus();
      await testing.act(async () => { published = fresh; notify(); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("more-fallback"));
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(document.activeElement === more).toBe(true);
      expect(body.queryByTestId("ambient-idle-avatar-portal")).toBeNull();

      const menuReceipt: AmbientIdleMoreReceipt = { ...fresh, mode: "menu", control: menuItem, menuEpoch: "1" };
      // Its center is in the viewport/scrollport, but the bottom of this item is clipped.
      clippedMenu = true;
      await testing.act(async () => { doc.body.append(dialog); published = { ...menuReceipt }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      clippedMenu = false;
      menuItem.tabIndex = -1;
      await testing.act(async () => { published = { ...menuReceipt }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      menuItem.tabIndex = 0;
      dialog.style.opacity = "0";
      await testing.act(async () => { published = { ...menuReceipt }; notify(); });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      dialog.style.opacity = "1";
      // The menu item is the current actionable control. Its return launcher may be temporarily
      // hidden/inert behind this exact modal, but cannot authorize open until it is fresh again.
      more.tabIndex = -1;
      more.setAttribute("aria-hidden", "true");
      more.setAttribute("inert", "");
      more.style.opacity = "0";
      more.disabled = true;
      await testing.act(async () => { published = menuReceipt; notify(); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("more-fallback"));
      expect(offer.open(menuReceipt)).toBe(false);
      // Synthetic equivalent of the actual guarded More post-close callback, not an auto-open.
      const afterClose: AmbientIdleMoreReceipt = { ...fresh };
      await testing.act(async () => {
        dialog.remove();
        published = afterClose;
        notify();
        expect(offer.open(afterClose)).toBe(false);
      });
      expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
      more.tabIndex = 0;
      more.removeAttribute("aria-hidden");
      more.removeAttribute("inert");
      more.style.opacity = "1";
      more.disabled = false;
      const restored: AmbientIdleMoreReceipt = { ...afterClose };
      await testing.act(async () => {
        more.focus();
        published = restored;
        notify();
        expect(offer.open(restored)).toBe(true);
        expect(offer.open(restored)).toBe(false);
      });
      await testing.waitFor(() => expect(body.getByTestId("ambient-floating-conversation-fallback").isConnected).toBe(true));
      expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-conversation-fallback");
      expect(body.getByTestId("ambient-panel") === panel).toBe(true);
      expect(body.getByTestId("ambient-toggle") === localToggle).toBe(true);
      expect(body.getByTestId("ambient-input").isConnected).toBe(true);
      expect(body.getByTestId("ambient-floating-conversation-refusal").textContent).toContain("No checked floating slot");
      // Reuse the same physical More launcher but change the actual chapter before a later
      // offer is consumed. The old owner visit cannot open or steal focus in the new chapter.
      testing.fireEvent.click(body.getByTestId("ambient-floating-conversation-collapse"));
      await testing.waitFor(() => expect(registration.current !== null && registration.current !== offer).toBe(true));
      const later = registration.current;
      if (!later) throw new Error("missing later synthetic More offer");
      const oldScopeReceipt: AmbientIdleMoreReceipt = { ...fresh, offer: later };
      await testing.act(async () => { published = oldScopeReceipt; notify(); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("more-fallback"));
      more.focus();
      view.rerender(React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId: "ch_amb00000002", chapterTitle: "Second harbor", chapterContent: "A new boat reached shore.",
        moreAccess: access, onNextChapter: () => {}, onNotice: mock(() => {})
      }));
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).not.toBe("more-fallback"));
      expect(later.open(oldScopeReceipt)).toBe(false);
      expect(document.activeElement === more).toBe(true);
      expect(body.queryByTestId("ambient-input")).toBeNull();
      expect(started).toEqual([]);
      expect(spoken).toEqual([]);
      expect(voiceSpoken).toEqual([]);
      expect(FakeRecorder.instances).toEqual([]);
    } finally {
      unmount?.();
      dialog.remove();
      doc.documentElement.removeAttribute("inert");
      doc.documentElement.removeAttribute("aria-hidden");
      root.remove();
      for (const reset of restore.reverse()) reset();
    }
  });
});

test("checked empty expanded Layer uses actual compact width declarations and fails closed on continuation loss", async () => {
  const doc = document;
  const root = doc.createElement("div"); root.id = "root"; root.style.padding = "0px"; root.style.setProperty("--space-1", "4px");
  const workspace = doc.createElement("div"); workspace.dataset.testid = "workspace-view";
  const header = doc.createElement("header"); header.dataset.testid = "workspace-header";
  const avatar = doc.createElement("button"); avatar.dataset.testid = "floating-voice-avatar-open"; header.append(avatar);
  const main = doc.createElement("main"); main.className = "workspace-main";
  const outer = doc.createElement("section"); outer.className = "thin-scroll";
  const emptyCard = doc.createElement("div"); emptyCard.className = "workspace-empty-book";
  const heading = doc.createElement("h2"); heading.textContent = "An empty book";
  const guidance = doc.createElement("p"); guidance.textContent = "Add the first chapter.";
  const add = doc.createElement("button"); add.type = "button"; add.dataset.testid = "workspace-empty-add-chapter"; add.textContent = "Add chapter";
  emptyCard.append(heading, guidance, add); outer.append(emptyCard); main.append(outer);
  const barrier = doc.createElement("p"); barrier.setAttribute("role", "status"); barrier.textContent = "Synthetic protected region";
  const anchor = doc.createElement("section"); anchor.hidden = true;
  const container = doc.createElement("div");
  workspace.append(header, main, barrier, anchor, container); root.append(workspace); doc.body.append(root);
  const restore: Array<() => void> = [];
  const override = (target: object, key: PropertyKey, descriptor: PropertyDescriptor) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, configurable: true });
    restore.push(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
  };
  for (const node of [outer, main, workspace, root, doc.body, doc.documentElement]) {
    const style = node.style.cssText;
    node.style.overflow = node === outer ? "auto" : "visible";
    restore.push(() => { node.style.cssText = style; });
  }
  const widths: number[] = [];
  const probeCards: HTMLElement[] = [];
  let blockAll = false;
  let refuseCompactRead = false;
  let replaceCompactAvatar: HTMLButtonElement | null = null;
  const replacementReads: Array<{ card: HTMLElement; token: object | null; source: HTMLButtonElement; replacement: HTMLButtonElement; width: string; connected: boolean }> = [];
  const terminalEvents: Array<{ receipt: FloatingVoiceLayerTerminalNoFit; connected: boolean }> = [];
  const transcriptStyle = doc.createElement("style");
  transcriptStyle.textContent = '[data-testid="floating-voice-conversation-transcript"] { overflow-y: auto; position: static; }' +
    '[data-testid="floating-voice-conversation-details"] { overflow: visible; position: static; }' +
    '[data-voice-layer-option] { position: static; }';
  doc.head.append(transcriptStyle);
  restore.push(() => transcriptStyle.remove());
  const cardBox = (card: HTMLElement) => {
    const width = Number.parseFloat(card.style.width);
    if (card.style.visibility === "hidden" && (widths.at(-1) !== width || probeCards.at(-1) !== card)) {
      widths.push(width);
      probeCards.push(card);
    }
    return new DOMRect(Number.parseFloat(card.style.left) || 0, Number.parseFloat(card.style.top) || 0, width,
      Number.parseFloat(card.style.height) || 212);
  };
  // Actual mounted controls, modeled geometry only. The narrow blank-side region is
  // deliberate; this does not assert that the shipped centered empty card has this geometry.
  const bounds = (element: HTMLElement): DOMRect => {
    if (!element.isConnected) return new DOMRect(0, 0, 0, 0);
    if (element === root || element === workspace || element === doc.body || element === doc.documentElement) return new DOMRect(0, 0, 568, 320);
    if (element === header) return new DOMRect(0, 0, 568, 56);
    if (element === avatar) return new DOMRect(508, 8, 44, 44);
    if (element === main || element === outer) return new DOMRect(16, 60, 536, 252);
    if (element === emptyCard) return new DOMRect(300, 72, 250, 152);
    if (element === heading) return new DOMRect(316, 80, 218, 20);
    if (element === guidance) return new DOMRect(316, 112, 218, 40);
    if (element === add) return new DOMRect(350, 170, 160, 44);
    if (element === barrier) return new DOMRect(blockAll ? 16 : 264, 60, blockAll ? 283 : 35, 252);
    const card = element.closest<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
    if (card) {
      const box = cardBox(card);
      if (element === card) return box;
      if (element.getAttribute("data-testid") === "floating-voice-conversation-transcript")
        return new DOMRect(box.x + 4, box.y + 52, box.width - 8, 64);
      const role = element.getAttribute("data-voice-layer-target");
      const relative: Record<string, [number, number, number, number]> = {
        status: [4, 4, box.width - 104, 44], move: [box.width - 96, 4, 44, 44],
        close: [box.width - 48, 4, 44, 44], "menu-toggle": [4, 120, 84, 44],
        "listening-start": [4, 166, 44, 44], composer: [52, 166, box.width - 56, 44]
      };
      const part = role ? relative[role] : undefined;
      if (part) return new DOMRect(box.x + part[0], box.y + part[1], part[2], part[3]);
      const option = element.getAttribute("data-voice-layer-option");
      const transcript = card.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-transcript"]');
      if (option === "reading-speed" || option === "reading-voice") return new DOMRect(box.x + 4,
        box.y + 54 + (option === "reading-voice" ? 48 : 0) - (transcript?.scrollTop ?? 0), box.width - 8, 44);
    }
    return new DOMRect(0, 0, 0, 0);
  };
  const inside = (r: DOMRect, x: number, y: number) => x >= r.x && x < r.right && y >= r.y && y < r.bottom;
  override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return bounds(this); } });
  override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
    const r = bounds(this); return r.width > 0 && r.height > 0 ? [r] : [];
  } });
  override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) { return bounds(this).width; } });
  override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return bounds(this).height; } });
  override(HTMLElement.prototype, "scrollHeight", { get: function(this: HTMLElement) {
    if (this.getAttribute("data-testid") === "floating-voice-conversation-transcript") {
      const details = this.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-details"]');
      return details && !details.hidden ? 112 : this.clientHeight;
    }
    return bounds(this).height;
  } });
  override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
  override(HTMLElement.prototype, "clientTop", { get: () => 0 });
  override(Object.getPrototypeOf(doc.createRange()), "getClientRects", { value: function(this: Range) {
    const label = this.startContainer.parentElement;
    return label === heading ? [new DOMRect(328, 82, 130, 16)] : label === guidance ? [new DOMRect(326, 116, 184, 18)] : [];
  } });
  override(doc, "getSelection", { value: () => null });
  override(doc, "elementFromPoint", { value: (x: number, y: number) => {
    const card = doc.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
    if (card && card.style.visibility !== "hidden" && inside(cardBox(card), x, y)) {
      for (const part of card.querySelectorAll<HTMLElement>("[data-voice-layer-target]")) if (inside(bounds(part), x, y)) return part;
      const transcript = card.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-transcript"]');
      if (transcript && inside(bounds(transcript), x, y)) {
        for (const option of transcript.querySelectorAll<HTMLElement>("[data-voice-layer-option]")) if (inside(bounds(option), x, y)) return option;
        return transcript;
      }
      return card;
    }
    if (inside(bounds(avatar), x, y)) return avatar;
    if (inside(bounds(add), x, y)) return add;
    return workspace;
  } });
  override(window.studio, "platform", { value: "web" });
  override(window, "visualViewport", { value: { width: 568, height: 320, scale: 1, offsetLeft: 0, offsetTop: 0,
    addEventListener: () => {}, removeEventListener: () => {} } });
  override(window, "ResizeObserver", { value: class { observe() {} disconnect() {} } });
  const owner = {}, layoutRevision = {}, expandedIntent = {}, token = {};
  let current: object | null = token;
  const readCheckedEmptyContinuation = () => {
    const card = doc.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
    if (card?.style.visibility === "hidden" && card.style.width === "260px") {
      if (refuseCompactRead) return null;
      if (replaceCompactAvatar && avatar.isConnected) {
        replacementReads.push({ card, token: current, source: avatar, replacement: replaceCompactAvatar,
          width: card.style.width, connected: card.isConnected && avatar.isConnected });
        avatar.replaceWith(replaceCompactAvatar);
      }
    }
    return current;
  };
  const onCollapse = mock(() => {});
  const speedChanged = mock(() => {}), voiceChanged = mock(() => {}), micPressed = mock(() => {});
  const draftChanged = mock(() => {}), composed = mock(() => {});
  let readInteraction: ((target: HTMLElement) => boolean) | null = null;
  const registerEmptyInteractionRead = (read: (target: HTMLElement) => boolean) => {
    readInteraction = read;
    return () => { if (readInteraction === read) readInteraction = null; };
  };
  const canUse = (target: HTMLElement) => readInteraction?.(target) === true;
  const props = {
    mode: "legacy-reading-actions" as const, owner, layoutRevision, expandedIntent,
    allowInactiveProseOverlap: false, checkedEmptyContinuation: token, readCheckedEmptyContinuation, registerEmptyInteractionRead,
    anchor, avatar, open: true, protectedOwner: false, collapseAllowed: true, onCollapse, messages: [],
    status: React.createElement("span", null, "Synthetic current status"),
    actions: React.createElement(React.Fragment),
    composer: React.createElement(React.Fragment, null,
      React.createElement("button", { type: "button", "data-voice-layer-target": "listening-start", onClick: micPressed }, "Speak to the agent"),
      React.createElement("input", { type: "text", "aria-label": "Synthetic empty draft", "data-voice-layer-target": "composer",
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => { if (canUse(event.currentTarget)) draftChanged(); },
        onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement>) => { if (canUse(event.currentTarget)) composed(); } })),
    details: React.createElement(React.Fragment, null,
      React.createElement("input", { type: "range", "aria-label": "Synthetic reading speed", "data-voice-layer-option": "reading-speed",
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => { if (canUse(event.currentTarget)) speedChanged(); } }),
      React.createElement("select", { "aria-label": "Synthetic reading voice", "data-voice-layer-option": "reading-voice",
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { if (canUse(event.currentTarget)) voiceChanged(); } },
        React.createElement("option", { value: "a" }, "A"), React.createElement("option", { value: "b" }, "B"))),
    required: ["status", "move", "close", "composer", "menu-toggle", "listening-start"] as const,
    onPresentation: mock(() => {}),
    onTerminalMeasuredNoFit: (receipt: FloatingVoiceLayerTerminalNoFit) => {
      terminalEvents.push({ receipt, connected: receipt.anchor.isConnected && receipt.avatar.isConnected && receipt.card.isConnected });
    },
    checkedFallback: () => React.createElement("div", { "data-testid": "synthetic-empty-fallback" }, "Current fallback")
  };
  let unmount: (() => void) | undefined;
  try {
    avatar.focus();
    const view = testing.render(React.createElement(FloatingVoiceConversationLayer, props), { container });
    unmount = () => view.unmount();
    const body = testing.within(doc.body);
    await testing.waitFor(() => expect(body.getByTestId("floating-voice-conversation-card").getAttribute("data-paint-qualified")).toBe("true"));
    const card = body.getByTestId("floating-voice-conversation-card");
    expect(widths).toEqual([280, 260, 240]);
    expect(card.getAttribute("data-checked-empty-layout")).toBe("compact");
    expect(card.style.position).toBe("fixed");
    expect(card.getBoundingClientRect().width).toBe(240);
    expect(card.getAttribute("data-inactive-prose-overlap")).toBe("false");
    const compactTranscript = body.getByTestId("floating-voice-conversation-transcript");
    expect(compactTranscript.getBoundingClientRect().height).toBe(64);
    // Declaration witness only: the synthetic fixture still models actual bounds.
    // The real card protects the same minimum even before paint; blank messages
    // cannot manufacture the populated transcript's larger minimum.
    expect(compactTranscript.style.minHeight).toBe("48px");
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props,
      messages: [{ id: "blank", role: "assistant" as const, text: "   " }] }));
    expect(body.queryByTestId("floating-voice-assistant-message")).toBeNull();
    expect(body.getByTestId("floating-voice-conversation-transcript").style.minHeight).toBe("48px");
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props,
      messages: [{ id: "local", role: "human" as const, text: "Synthetic retained words" }] }));
    expect(body.getByTestId("floating-voice-human-message")).toBeTruthy();
    expect(body.getByTestId("floating-voice-conversation-transcript").style.minHeight).toBe("64px");
    view.rerender(React.createElement(FloatingVoiceConversationLayer, props));
    expect(body.queryByTestId("floating-voice-human-message")).toBeNull();
    expect(body.getByTestId("floating-voice-conversation-transcript") === compactTranscript).toBe(true);
    expect(compactTranscript.style.minHeight).toBe("48px");
    expect(testing.within(card).getByRole("button", { name: "Reading actions & options" }).textContent?.trim()).toBe("Options");
    expect(document.elementFromPoint(430, 192) === add).toBe(true);
    const mic = testing.within(card).getByRole("button", { name: "Speak to the agent" });
    expect(canUse(mic)).toBe(true);
    testing.fireEvent.click(mic);
    expect(micPressed).toHaveBeenCalledTimes(1);
    const draft = testing.within(card).getByRole("textbox", { name: "Synthetic empty draft" });
    testing.fireEvent.change(draft, { target: { value: "Current synthetic words" } });
    expect(draftChanged).toHaveBeenCalledTimes(1);
    const options = testing.within(card).getByRole("button", { name: "Reading actions & options" });
    testing.fireEvent.click(options);
    const speed = await testing.within(card).findByRole("slider", { name: "Synthetic reading speed" });
    const voice = testing.within(card).getByRole("combobox", { name: "Synthetic reading voice" });
    if (!(voice instanceof HTMLSelectElement)) throw new Error("Missing exact synthetic reading voice select");
    // Happy DOM's indexed select Proxy binds closest() to its underlying receiver.
    // Restore native self-match identity only on this retained synthetic select;
    // ancestor matches and every other element still use the ordinary DOM path.
    const originalVoiceClosest = voice.closest;
    const nativeVoiceSelf = voice.closest("select");
    expect(voice.matches("select")).toBe(true);
    expect(nativeVoiceSelf).toBeInstanceOf(HTMLSelectElement);
    expect(voice.isSameNode(nativeVoiceSelf)).toBe(true);
    expect(nativeVoiceSelf?.ownerDocument).toBe(doc);
    expect(nativeVoiceSelf?.parentElement).toBe(voice.parentElement);
    override(voice, "closest", { value: function(this: HTMLSelectElement, selector: string) {
      if ((this === voice || this === nativeVoiceSelf) && voice.matches(selector)) return voice;
      return originalVoiceClosest.call(this, selector);
    } });
    expect(voice.closest("select")).toBe(voice);
    expect(voice.closest("button,input,select,textarea,a[href],[role=button],[role=menuitem],[role=tab],[contenteditable=true]")).toBe(voice);
    expect(voice.closest('[data-testid="floating-voice-conversation-card"]')).toBe(card);
    await testing.waitFor(() => expect(canUse(speed)).toBe(true));
    expect(canUse(voice)).toBe(false);
    testing.fireEvent.change(speed, { target: { value: "60" } });
    expect(speedChanged).toHaveBeenCalledTimes(1);
    testing.fireEvent.change(voice, { target: { value: "b" } });
    expect(voiceChanged).not.toHaveBeenCalled();
    const transcript = body.getByTestId("floating-voice-conversation-transcript");
    expect(transcript.scrollHeight).toBe(112);
    transcript.scrollTop = 48;
    expect(transcript.scrollTop).toBe(48);
    expect(canUse(speed)).toBe(false);
    expect(canUse(voice)).toBe(true);
    testing.fireEvent.change(voice, { target: { value: "a" } });
    expect(voiceChanged).toHaveBeenCalledTimes(1);
    const close = testing.within(card).getByRole("button", { name: "Collapse conversation" });
    testing.fireEvent.click(close);
    expect(onCollapse).toHaveBeenCalledTimes(1);
    // Revoke before the observer: local setting, mic and close events cannot mutate.
    current = null;
    expect(canUse(voice)).toBe(false);
    testing.fireEvent.change(voice, { target: { value: "b" } });
    testing.fireEvent.paste(draft);
    testing.fireEvent.compositionEnd(draft, { data: "stale" });
    testing.fireEvent.change(draft, { target: { value: "Stale synthetic words" } });
    testing.fireEvent.click(mic);
    testing.fireEvent.click(close);
    expect(draftChanged).toHaveBeenCalledTimes(1);
    expect(composed).not.toHaveBeenCalled();
    expect(voiceChanged).toHaveBeenCalledTimes(1);
    expect(micPressed).toHaveBeenCalledTimes(1);
    expect(onCollapse).toHaveBeenCalledTimes(1);
    await body.findByTestId("synthetic-empty-fallback");
    expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull();
    const token2 = {};
    current = token2;
    const alreadyMeasured = widths.length;
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props, checkedEmptyContinuation: token2,
      expandedIntent: {}, retainedEmptyDraft: true }));
    await body.findByTestId("synthetic-empty-fallback");
    expect(widths.length).toBe(alreadyMeasured);
    expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull();
    expect(terminalEvents).toHaveLength(0);
    // After a real standard refusal, an unknown compact collection cannot carry
    // its preceding transition into a terminal occurrence.
    blockAll = true;
    refuseCompactRead = true;
    const gapToken = {}, gapIntent = {};
    current = gapToken;
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props, checkedEmptyContinuation: gapToken,
      expandedIntent: gapIntent }));
    await testing.waitFor(() => expect(widths.length).toBeGreaterThan(alreadyMeasured));
    await body.findByTestId("synthetic-empty-fallback");
    expect(widths.slice(alreadyMeasured)).toEqual([280]);
    expect(terminalEvents).toHaveLength(0);
    refuseCompactRead = false;
    // Replace the actual avatar during a separate compact collection while its
    // logical owner stays unchanged. The detached physical input cannot qualify.
    const priorFallback = body.getByTestId("synthetic-empty-fallback");
    const beforeReplacement = widths.length, replacementToken = {}, replacementIntent = {};
    const replacement = doc.createElement("button");
    replacement.dataset.testid = "floating-voice-avatar-open";
    replaceCompactAvatar = replacement;
    current = replacementToken;
    // The previous refused compact render must not supply this visit's first read.
    // A fresh mounted Layer starts the actual standard probe under this new intent.
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props, key: "replacement-visit",
      checkedEmptyContinuation: replacementToken, expandedIntent: replacementIntent }));
    expect(priorFallback.isConnected).toBe(false);
    await testing.waitFor(() => expect(replacement.isConnected).toBe(true));
    const replacementFallback = await body.findByTestId("synthetic-empty-fallback");
    expect(replacementFallback).not.toBe(priorFallback);
    // The compact collection itself removes the old native source before a second
    // geometry read can qualify. Prove the actual 260px probe DOM, not a fake measure.
    expect(widths.slice(beforeReplacement)).toEqual([280]);
    expect(replacementReads).toHaveLength(1);
    const replacementRead = replacementReads[0], replacementCard = probeCards[beforeReplacement];
    expect(probeCards.slice(beforeReplacement)).toHaveLength(1);
    if (!replacementRead || !replacementCard) throw new Error("Missing exact synthetic compact collection");
    expect(replacementRead.card).toBe(replacementCard);
    expect(replacementRead.width).toBe("260px");
    expect(replacementRead.token).toBe(replacementToken);
    expect(replacementRead.source).toBe(avatar);
    expect(replacementRead.replacement).toBe(replacement);
    expect(replacementRead.connected).toBe(true);
    expect(replacementRead.card.isConnected).toBe(false);
    expect(avatar.isConnected).toBe(false);
    expect(terminalEvents).toHaveLength(0);
    replaceCompactAvatar = null;
    replacement.replaceWith(avatar);
    // A fresh checked visit with the actual protected barrier covering the remaining
    // blank column exhausts all three modeled probes, without relaxing any predicate.
    const beforeTerminal = widths.length;
    const token3 = {}, intent3 = {};
    current = token3;
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props, key: "terminal-visit",
      checkedEmptyContinuation: token3, expandedIntent: intent3 }));
    expect(replacementFallback.isConnected).toBe(false);
    await testing.waitFor(() => expect(terminalEvents).toHaveLength(1));
    expect(await body.findByTestId("synthetic-empty-fallback")).not.toBe(replacementFallback);
    expect(widths.slice(beforeTerminal)).toEqual([280, 260, 240]);
    const terminal = terminalEvents[0];
    if (!terminal) throw new Error("Missing actual synthetic terminal occurrence");
    expect(terminal.connected).toBe(true);
    expect(terminal.receipt.owner).toBe(owner);
    expect(terminal.receipt.layoutRevision).toBe(layoutRevision);
    expect(terminal.receipt.expandedIntent).toBe(intent3);
    expect(terminal.receipt.continuation).toBe(token3);
    expect(terminal.receipt.anchor).toBe(anchor);
    expect(terminal.receipt.avatar).toBe(avatar);
    expect(terminal.receipt.reason).toBe("protected-space");
    expect(terminal.receipt.stage).toBe("overlap-refused");
    expect(terminal.receipt.probe).toBe("narrow");
    expect(terminal.receipt.count).toBe(3);
    expect(probeCards.slice(beforeTerminal)).toHaveLength(3);
    expect(probeCards.slice(beforeTerminal).every(node => node === terminal.receipt.card)).toBe(true);
    expect(terminal.receipt.card.isConnected).toBe(false);
    const retainedFallback = body.getByTestId("synthetic-empty-fallback");
    const heldProps = { ...props, key: "terminal-visit", checkedEmptyContinuation: token3, expandedIntent: intent3 };
    const stop = mock(() => {});
    const returnRequired = mock((_source: FloatingVoiceLayerDedicatedHold) => {});
    const fallbackWithControls = (protectedWork: boolean) => (...args: unknown[]) => (
      React.createElement("div", { "data-testid": "synthetic-empty-fallback",
        "data-held-route": typeof args[5] === "string" ? args[5] : undefined },
      React.createElement("button", { type: "button" }, "Synthetic native choice"),
      React.createElement("input", { "aria-label": "One retained synthetic composer" }),
      protectedWork ? React.createElement("button", { type: "button", onClick: stop }, "Stop retained work") : null));
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...heldProps, checkedFallback: fallbackWithControls(false) }));
    expect(body.getByTestId("synthetic-empty-fallback")).toBe(retainedFallback);
    const invoker = body.getByRole("button", { name: "Synthetic native choice" }) as HTMLButtonElement;
    // The synthetic claim here proves source identity only, not a trusted native choice.
    const source: FloatingVoiceLayerDedicatedHold = { receipt: terminal.receipt, claim: { mode: "dedicated" },
      fallback: retainedFallback, invoker, phase: "holding" };
    expect(currentFloatingDedicatedSource(source, terminal.receipt, owner, layoutRevision, intent3, token3, anchor)).toBe(true);
    expect(currentFloatingDedicatedSource(source, terminal.receipt, {}, layoutRevision, intent3, token3, anchor)).toBe(false);
    expect(currentFloatingDedicatedSource(source, terminal.receipt, owner, {}, intent3, token3, anchor)).toBe(false);
    expect(currentFloatingDedicatedSource(source, terminal.receipt, owner, layoutRevision, {}, token3, anchor)).toBe(false);
    expect(currentFloatingDedicatedSource(source, terminal.receipt, owner, layoutRevision, intent3, {}, anchor)).toBe(false);
    expect(currentFloatingDedicatedSource({ ...source, invoker: replacement }, terminal.receipt, owner, layoutRevision, intent3, token3, anchor)).toBe(false);
    const anchorB = doc.createElement("div");
    workspace.append(anchorB);
    expect(currentFloatingDedicatedSource(source, terminal.receipt, owner, layoutRevision, intent3, token3, anchorB)).toBe(false);
    // A structural copy of a terminal record is not the same held occurrence.
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...heldProps,
      retainedDedicatedFallback: { ...source, receipt: { ...terminal.receipt } }, checkedFallback: fallbackWithControls(false) }));
    expect(readInteraction).not.toBeNull();
    expect(body.getByTestId("synthetic-empty-fallback")).toBe(retainedFallback);
    const beforeHold = widths.length;
    const routeProps = { ...heldProps, retainedDedicatedFallback: source, onDedicatedSourceReturnRequired: returnRequired };
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, checkedFallback: fallbackWithControls(false) }));
    expect(body.getByTestId("synthetic-empty-fallback")).toBe(retainedFallback);
    expect(retainedFallback.getAttribute("data-held-route")).toBe("current");
    expect(readInteraction).toBeNull();
    expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull();
    expect(body.getAllByRole("textbox", { name: "One retained synthetic composer" })).toHaveLength(1);
    avatar.remove();
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, avatar: null,
      protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(retainedFallback.getAttribute("data-held-route")).toBe("current");
    expect(body.getByRole("button", { name: "Synthetic native choice" })).toBe(invoker);
    // An actual committed A→B→A native anchor transition is not reversible authority.
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, anchor: anchorB, avatar: null,
      protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    expect(retainedFallback.getAttribute("data-held-route")).toBe("return-required");
    expect(returnRequired).toHaveBeenCalledTimes(1);
    expect(returnRequired).toHaveBeenCalledWith(source);
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, avatar: null,
      protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    expect(retainedFallback.getAttribute("data-held-route")).toBe("return-required");
    expect(returnRequired).toHaveBeenCalledTimes(1);
    // Wrong continuation and replacement claim are not ordinary hold authority.
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, avatar: null,
      checkedEmptyContinuation: {}, protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    expect(retainedFallback.getAttribute("data-held-route")).toBe("return-required");
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, avatar: null,
      retainedDedicatedFallback: { ...source, claim: { mode: "dedicated" } }, protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    expect(retainedFallback.getAttribute("data-held-route")).toBe("return-required");
    anchor.remove();
    expect(currentFloatingDedicatedSource(source, terminal.receipt, owner, layoutRevision, intent3, token3, anchor)).toBe(false);
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, avatar: null,
      retainedDedicatedFallback: { ...source, phase: "returning" }, protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    expect(retainedFallback.getAttribute("data-held-route")).toBe("returning");
    expect(body.getByTestId("synthetic-empty-fallback")).toBe(retainedFallback);
    expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull();
    expect(body.getAllByRole("textbox", { name: "One retained synthetic composer" })).toHaveLength(1);
    testing.fireEvent.click(body.getByRole("button", { name: "Stop retained work" }));
    expect(stop).toHaveBeenCalledTimes(1);
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...routeProps, avatar: null,
      retainedDedicatedFallback: { ...source, phase: "returned" }, protectedOwner: true, checkedFallback: fallbackWithControls(true) }));
    expect(retainedFallback.getAttribute("data-held-route")).toBe("returned");
    expect(returnRequired).toHaveBeenCalledTimes(1);
    expect(widths).toHaveLength(beforeHold);
    expect(terminalEvents).toHaveLength(1);
  } finally {
    unmount?.(); root.remove();
    for (const reset of restore.reverse()) reset();
  }
});

test("mounted returned source requires finite visible status and real hit readback, and rejects reentrant native close", () => {
  const doc = document, root = doc.createElement("div");
  root.id = "root";
  root.style.padding = "0px";
  doc.body.append(root);
  const restore: Array<() => void> = [];
  const override = (target: object, key: PropertyKey, value: unknown) => {
    const prior = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    restore.push(() => { if (prior) Object.defineProperty(target, key, prior); else Reflect.deleteProperty(target, key); });
  };
  const view = testing.render(React.createElement("section", { "data-testid": "return-source" },
    React.createElement("div", { "data-testid": "return-status-wrapper" },
      React.createElement("p", { role: "status", style: { visibility: "visible" } }, "Stopping acknowledged work")),
    React.createElement("button", { type: "button", style: { pointerEvents: "auto", visibility: "visible" } }, "Stop"),
    React.createElement("dialog", { "data-testid": "return-native-pane" })), { container: root });
  try {
    const fallback = view.getByTestId("return-source"), statusWrapper = view.getByTestId("return-status-wrapper");
    const status = view.getByRole("status"), stop = view.getByRole("button", { name: "Stop" }) as HTMLButtonElement;
    const pane = view.getByTestId("return-native-pane") as HTMLDialogElement;
    let statusBox = new DOMRect(10, 10, 130, 16), stopBox = new DOMRect(160, 10, 44, 44);
    override(window, "visualViewport", { width: 480, height: 280, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} });
    override(status, "getBoundingClientRect", () => statusBox);
    override(status, "getClientRects", () => [statusBox]);
    override(stop, "getBoundingClientRect", () => stopBox);
    override(stop, "getClientRects", () => [stopBox]);
    let expose = false;
    override(doc, "elementFromPoint", (x: number) => expose ? x < 140 ? status : stop : root);
    expect(readAmbientReturnTarget(fallback, status, false, false)).toBe(true);
    expect(readAmbientReturnTarget(fallback, stop, true, false)).toBe(true);
    expect(readAmbientReturnTarget(fallback, status, false, true)).toBe(false);
    expect(readAmbientReturnTarget(fallback, stop, true, true)).toBe(false);
    statusWrapper.classList.add("sr-only");
    expect(readAmbientReturnTarget(fallback, status, false, false)).toBe(false);
    statusWrapper.classList.remove("sr-only");
    statusWrapper.hidden = true;
    expect(readAmbientReturnTarget(fallback, status, false, false)).toBe(false);
    statusWrapper.hidden = false;
    statusWrapper.style.visibility = "hidden";
    expect(readAmbientReturnTarget(fallback, status, false, false)).toBe(false);
    statusWrapper.style.visibility = "visible";
    statusBox = new DOMRect(10, 10, 1, 1);
    expect(readAmbientReturnTarget(fallback, status, false, false)).toBe(false);
    statusBox = new DOMRect(10, 10, 130, 16);
    stopBox = new DOMRect(450, 10, 44, 44);
    expect(readAmbientReturnTarget(fallback, stop, true, false)).toBe(false);
    stopBox = new DOMRect(Number.NaN, 10, 44, 44);
    expect(readAmbientReturnTarget(fallback, stop, true, false)).toBe(false);
    stopBox = new DOMRect(160, 10, 43, 44);
    expect(readAmbientReturnTarget(fallback, stop, true, false)).toBe(false);
    stopBox = new DOMRect(160, 10, 44, 44);
    stop.disabled = true;
    expect(readAmbientReturnTarget(fallback, stop, true, false)).toBe(false);
    stop.disabled = false;
    expose = true;
    expect(readAmbientReturnTarget(fallback, status, false, true)).toBe(true);
    expect(readAmbientReturnTarget(fallback, stop, true, true)).toBe(true);
    // Model close/focus reentrancy only. No showModal, trusted click or native
    // browser qualification is fabricated by this synthetic DOM case.
    const original = {}, replacement = {};
    let current = original;
    pane.setAttribute("open", "");
    override(pane, "close", () => { pane.removeAttribute("open"); current = replacement; });
    expect(closeAmbientReturnPane(pane, () => current === original)).toBe(false);
    expect(pane.open).toBe(false);
    expect(current).toBe(replacement);
    current = original;
    pane.setAttribute("open", "");
    override(pane, "close", () => {});
    expect(closeAmbientReturnPane(pane, () => current === original)).toBe(false);
    expect(pane.open).toBe(true);
    override(pane, "close", () => { pane.removeAttribute("open"); });
    expect(closeAmbientReturnPane(pane, () => current === original)).toBe(true);
    expect(pane.open).toBe(false);
  } finally {
    view.unmount(); root.remove();
    for (const reset of restore.reverse()) reset();
  }
});

test("dedicated native return refuses an offscreen or clipped retained composer before close and requires real edge hits afterward", () => {
  const doc = document, root = doc.createElement("div");
  doc.body.append(root);
  const restore: Array<() => void> = [];
  const override = (target: object, key: PropertyKey, value: unknown) => {
    const prior = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    restore.push(() => { if (prior) Object.defineProperty(target, key, prior); else Reflect.deleteProperty(target, key); });
  };
  const view = testing.render(React.createElement("section", { "data-testid": "source" },
    React.createElement("div", { "data-testid": "source-clip" },
      React.createElement("input", { type: "text", "aria-label": "Retained draft", defaultValue: "  retain this draft  ", style: { pointerEvents: "auto" } })),
    React.createElement("dialog", { "data-testid": "held-native-pane" })), { container: root });
  try {
    const fallback = view.getByTestId("source"), clip = view.getByTestId("source-clip");
    const field = view.getByRole("textbox", { name: "Retained draft" }) as HTMLInputElement;
    const pane = view.getByTestId("held-native-pane") as HTMLDialogElement;
    let box = new DOMRect(30, 290, 140, 44), clipBox = new DOMRect(20, 20, 220, 250);
    override(window, "visualViewport", { width: 568, height: 320, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} });
    override(field, "getBoundingClientRect", () => box);
    override(field, "getClientRects", () => [box]);
    override(clip, "getBoundingClientRect", () => clipBox);
    override(clip, "clientWidth", 220); override(clip, "clientHeight", 250);
    override(clip, "clientLeft", 0); override(clip, "clientTop", 0);
    let hitMode: "none" | "middle" | "all" = "none";
    override(doc, "elementFromPoint", (x: number, y: number) =>
      hitMode === "all" || hitMode === "middle" && x >= 55 && x <= 145 && y === 112 ? field : root);
    pane.setAttribute("open", "");
    const close = mock(() => { pane.removeAttribute("open"); });
    override(pane, "close", close);
    const attempt = () => readAmbientReturnComposer(fallback, field, false) &&
      closeAmbientReturnPane(pane, () => true);
    expect(attempt()).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(pane.open).toBe(true);
    expect(field.value).toBe("  retain this draft  ");
    box = new DOMRect(30, 90, 140, 43);
    expect(attempt()).toBe(false);
    box = new DOMRect(30, 90, 140, 44);
    clip.style.overflowY = "hidden"; clipBox = new DOMRect(20, 20, 220, 90);
    override(clip, "clientHeight", 90);
    expect(attempt()).toBe(false);
    expect(close).not.toHaveBeenCalled();
    clipBox = new DOMRect(20, 20, 220, 250); override(clip, "clientHeight", 250);
    expect(readAmbientReturnComposer(fallback, field, false)).toBe(true);
    expect(readAmbientReturnComposer(fallback, field, true)).toBe(false);
    expect(attempt()).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    hitMode = "middle"; expect(readAmbientReturnComposer(fallback, field, true)).toBe(false);
    hitMode = "all"; expect(readAmbientReturnComposer(fallback, field, true)).toBe(true);
    field.readOnly = true; expect(readAmbientReturnComposer(fallback, field, true)).toBe(true);
    field.disabled = true; expect(readAmbientReturnComposer(fallback, field, true)).toBe(false);
    field.disabled = false; expect(readAmbientReturnComposer(root, field, true)).toBe(true);
    const foreign = doc.createElement("section"); root.append(foreign);
    expect(readAmbientReturnComposer(foreign, field, true)).toBe(false);
    expect(field.value).toBe("  retain this draft  ");
  } finally {
    view.unmount(); root.remove();
    for (const reset of restore.reverse()) reset();
  }
});

type ModeledBlockedReturn = { source: { phase: "returning" | "holding"; claim: object }; returnBlocked: boolean; returnUnqualified: boolean };
function MountedReturn({ initial, onStop, onCollapse }: { initial: ModeledBlockedReturn; onStop: () => void;
  onCollapse?: (route: ModeledBlockedReturn, source: HTMLElement, field: HTMLInputElement) => void }) {
  const [route, setRoute] = React.useState(initial);
  const current = React.useRef(route), paneRef = React.useRef<HTMLDialogElement>(null);
  const sourceRef = React.useRef<HTMLElement>(null), fieldRef = React.useRef<HTMLInputElement>(null);
  current.current = route;
  const controls = () => React.createElement(React.Fragment, null,
    React.createElement("input", { ref: fieldRef, "aria-label": "One retained composer", defaultValue: "  retained draft  " }),
    React.createElement("button", { type: "button", onClick: onStop }, "Stop retained work"));
  return React.createElement("section", { ref: sourceRef, "data-testid": "original-return-source" },
    !route.returnBlocked ? React.createElement(React.Fragment, null, controls(),
      route.returnUnqualified ? React.createElement("button", { type: "button" }, "Check returned controls") : null,
      route.returnUnqualified && onCollapse ? React.createElement("button", { type: "button", onClick: () => {
        if (current.current === route && !paneRef.current?.open && sourceRef.current && fieldRef.current)
          onCollapse(route, sourceRef.current, fieldRef.current);
      } }, "Collapse retained conversation") : null) : null,
    React.createElement("dialog", { ref: paneRef, open: route.returnBlocked, "data-testid": "blocked-return-pane",
      onClose: (event: React.SyntheticEvent<HTMLDialogElement>) => {
        if (shouldRecoverClosedAmbientReturn(route, current.current, event.currentTarget, paneRef.current))
          setRoute({ ...route, returnBlocked: false, returnUnqualified: true });
      } }, route.returnBlocked ? controls() : null));
}

type ModeledSession = { id: string; owner: object; visit: object; intent: object };
type ModeledCaptured = { session: ModeledSession; source: { claim: CompactConversationRegistryClaim; phase: "holding" | "returning" | "returned" } };
function ParentMount({ current, open, route, onStop }: {
  current: ModeledSession; open: boolean; route: ModeledCaptured | null; onStop: () => void;
}) {
  const mount = resolveAmbientConversationMount(open, current, route);
  return React.createElement("div", null,
    mount.ownsConversation ? React.createElement("section", { key: mount.session?.id, "data-testid": "captured-local-owner" },
      React.createElement("input", { "aria-label": "One local composer", defaultValue: "  retained draft  " }),
      React.createElement("button", { type: "button", onClick: onStop }, "Stop original work")) :
      React.createElement("section", { "data-testid": "ordinary-current-owner" },
        React.createElement("input", { "aria-label": "One local composer" })));
}

test("an unsolicited close of a blocked return restores the one original protected surface", () => {
  const claim = {};
  const initial: ModeledBlockedReturn = { source: { phase: "returning", claim }, returnBlocked: true, returnUnqualified: false };
  const stop = mock(() => {});
  const view = testing.render(React.createElement(MountedReturn, { initial, onStop: stop }));
  try {
    const original = view.getByTestId("original-return-source"), pane = view.getByTestId("blocked-return-pane") as HTMLDialogElement;
    const foreignPane = document.createElement("dialog");
    expect(pane.open).toBe(true);
    expect(pane.contains(view.getByRole("button", { name: "Stop retained work" }))).toBe(true);
    expect(view.getAllByRole("textbox", { name: "One retained composer" })).toHaveLength(1);
    expect(shouldRecoverClosedAmbientReturn(initial, initial, pane, pane)).toBe(false);
    // Model an unsolicited native close without pretending to run actual showModal.
    pane.removeAttribute("open");
    expect(shouldRecoverClosedAmbientReturn(initial, { ...initial }, pane, pane)).toBe(false);
    expect(shouldRecoverClosedAmbientReturn(initial, initial, pane, foreignPane)).toBe(false);
    const holding: ModeledBlockedReturn = { ...initial, source: { phase: "holding", claim } };
    expect(shouldRecoverClosedAmbientReturn(holding, holding, pane, pane)).toBe(false);
    testing.fireEvent(pane, new window.Event("close"));
    expect(view.getByTestId("original-return-source")).toBe(original);
    expect(pane.open).toBe(false);
    expect(view.getAllByRole("textbox", { name: "One retained composer" })).toHaveLength(1);
    const composer = view.getByRole("textbox", { name: "One retained composer" });
    const stopButton = view.getByRole("button", { name: "Stop retained work" });
    expect(original.contains(composer) && !pane.contains(composer)).toBe(true);
    expect(original.contains(stopButton) && !pane.contains(stopButton)).toBe(true);
    expect(view.getByRole("button", { name: "Check returned controls" }).isConnected).toBe(true);
    testing.fireEvent.click(stopButton);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(pane.open).toBe(false);
  } finally { view.unmount(); }
});

test("blocked native close followed by unqualified safe collapse preserves exact earlier raw caret and scroll", () => {
  const visit = {}, claim = {}, raw = "  retained draft  ";
  const initial: ModeledBlockedReturn = { source: { phase: "returning", claim }, returnBlocked: true, returnUnqualified: false };
  let retained: ReturnType<typeof captureAmbientDedicatedCaret> = null;
  const onCollapse = mock((route: ModeledBlockedReturn, owner: HTMLElement, field: HTMLInputElement) => {
    expect(route.returnBlocked).toBe(false); expect(route.returnUnqualified).toBe(true);
    expect(field.value).toBe(raw);
    retained = captureAmbientDedicatedCaret(visit, raw, field, owner, retained, route);
  });
  const view = testing.render(React.createElement(MountedReturn, { initial, onStop: mock(() => {}), onCollapse }));
  try {
    const pane = view.getByTestId("blocked-return-pane") as HTMLDialogElement;
    const owner = view.getByTestId("original-return-source");
    const oldField = view.getByRole("textbox", { name: "One retained composer" }) as HTMLInputElement;
    oldField.setSelectionRange(4, 11, "backward"); oldField.scrollLeft = 31;
    const exact = captureAmbientDedicatedCaret(visit, raw, oldField, pane, null, { returnBlocked: false });
    expect(exact).toEqual({ visit, text: raw, start: 4, end: 11, direction: "backward", scrollLeft: 31 });
    retained = exact;
    // A blocked retry after remount must not replace the earlier caret.
    oldField.setSelectionRange(0, 0, "none"); oldField.scrollLeft = 0;
    expect(captureAmbientDedicatedCaret(visit, raw, oldField, pane, retained, initial)).toBe(exact);
    pane.removeAttribute("open");
    testing.fireEvent(pane, new window.Event("close"));
    const returned = view.getByRole("textbox", { name: "One retained composer" }) as HTMLInputElement;
    expect(returned).not.toBe(oldField); expect(oldField.isConnected).toBe(false);
    expect(owner.contains(returned) && !pane.contains(returned)).toBe(true);
    returned.setSelectionRange(0, 0, "none"); returned.scrollLeft = 0;
    expect(view.getByRole("button", { name: "Check returned controls" }).isConnected).toBe(true);
    expect(pane.open).toBe(false);
    testing.fireEvent.click(view.getByRole("button", { name: "Collapse retained conversation" }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(retained).toBe(exact);
    expect(pane.open).toBe(false);
    // Recovery retention is exact to visit/raw, not approval to revive another owner.
    expect(captureAmbientDedicatedCaret({}, raw, returned, owner, exact, { returnUnqualified: true })).not.toBe(exact);
    returned.value = "new raw";
    expect(captureAmbientDedicatedCaret(visit, "new raw", returned, owner, exact, { returnUnqualified: true })).not.toBe(exact);
  } finally { view.unmount(); }
});

test("returned draft keeps unresolved custody until a current focused author selection supersedes it", () => {
  const visit = {}, raw = "  retained draft  ", route = { source: { phase: "returned" } };
  const old = { visit, text: raw, start: 4, end: 11, direction: "backward" as const, scrollLeft: 31 };
  const view = testing.render(React.createElement("section", { "data-testid": "returned-owner" },
    React.createElement("input", { "aria-label": "Returned draft", defaultValue: raw })));
  try {
    const owner = view.getByTestId("returned-owner");
    const field = view.getByRole("textbox", { name: "Returned draft" }) as HTMLInputElement;
    field.setSelectionRange(0, 0, "none"); field.scrollLeft = 0;
    expect(captureAmbientDedicatedCaret(visit, raw, field, owner, old, route)).toBe(old);
    field.focus();
    field.setSelectionRange(2, 7, "forward"); field.scrollLeft = 12;
    // Programmatic focus/selection and a synthetic pointer event are not author intent.
    const synthetic = new window.Event("pointerup");
    field.dispatchEvent(synthetic);
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, old, synthetic, () => true)).toBe(old);
    expect(captureAmbientDedicatedCaret(visit, raw, field, owner, old, route)).toBe(old);
    // Model the receipt from the browser's trusted author pointer/key event.
    // This fixture does not fabricate or claim a real trusted native click.
    const pointer = { type: "pointerup", isTrusted: true, target: field, button: 0, isPrimary: true };
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, old, pointer, () => false)).toBe(old);
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, old, { ...pointer, target: owner }, () => true)).toBe(old);
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, old, { ...pointer, button: 2 }, () => true)).toBe(old);
    field.readOnly = true;
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, old, pointer, () => true)).toBe(old);
    field.readOnly = false;
    let reads = 0;
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, old, pointer, () => ++reads === 1)).toBe(old);
    const picked = captureAmbientAuthorCaret(visit, raw, field, owner, old, pointer, () => true);
    expect(picked).toEqual({ visit, text: raw, start: 2, end: 7, direction: "forward", scrollLeft: 12 });
    field.setSelectionRange(1, 5, "backward"); field.scrollLeft = 8;
    const key = { type: "keyup", isTrusted: true, target: field, key: "ArrowLeft", isComposing: false };
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, picked, { ...key, key: "Escape" }, () => true)).toBe(picked);
    expect(captureAmbientAuthorCaret(visit, raw, field, owner, picked, { ...key, isComposing: true }, () => true)).toBe(picked);
    const author = captureAmbientAuthorCaret(visit, raw, field, owner, picked, key, () => true);
    expect(author).toEqual({ visit, text: raw, start: 1, end: 5, direction: "backward", scrollLeft: 8 });
    field.setSelectionRange(0, 0, "none"); field.scrollLeft = 0;
    expect(captureAmbientDedicatedCaret(visit, raw, field, owner, author, route)).toBe(author);
  } finally { view.unmount(); }
});

test("native Close pointer receipt preserves the actual pre-blur horizontal caret, never a foreign or canceled press", () => {
  const route = {}, visit = {}, raw = "  retained draft before Close  ";
  const view = testing.render(React.createElement("dialog", { open: true, "data-testid": "native-close-pane" },
    React.createElement("input", { type: "text", "aria-label": "Focused draft", defaultValue: raw }),
    React.createElement("button", { type: "button" }, "Close")));
  try {
    const pane = view.getByTestId("native-close-pane") as HTMLDialogElement;
    const field = view.getByRole("textbox", { name: "Focused draft" }) as HTMLInputElement;
    const button = view.getByRole("button", { name: "Close" }) as HTMLButtonElement;
    field.focus(); field.setSelectionRange(4, 13, "backward"); field.scrollLeft = 37;
    // Model the trusted native pointer receipt, not a fabricated browser proof.
    const down = { type: "pointerdown", isTrusted: true, target: button, button: 0, pointerId: 1, isPrimary: true };
    const up = { ...down, type: "pointerup" };
    const click = { type: "click", isTrusted: true, target: button, button: 0, detail: 1, pointerId: 1 };
    expect(captureAmbientCloseCaret(route, visit, raw, pane, button, field, { ...down, isTrusted: false })).toBeNull();
    expect(captureAmbientCloseCaret(route, visit, raw, pane, button, field, { ...down, target: field })).toBeNull();
    const token = captureAmbientCloseCaret(route, visit, raw, pane, button, field, down);
    expect(token?.caret).toEqual({ visit, text: raw, start: 4, end: 13, direction: "backward", scrollLeft: 37 });
    expect(document.activeElement).toBe(field);
    // Model a browser that resets horizontal scroll during Close focus transfer.
    // No product helper writes scroll, focus or selection as part of the gesture.
    button.focus(); field.scrollLeft = 0;
    expect(document.activeElement).toBe(button);
    expect(captureAmbientCloseCaret(route, visit, raw, pane, button, field, down)).toBeNull();
    expect(readAmbientCloseCaret(token, route, pane, button, field, raw, click)).toBeNull();
    expect(releaseAmbientCloseCaret(token, route, button, { ...up, pointerId: 2 })).toBeNull();
    expect(releaseAmbientCloseCaret(token, route, button, { ...up, type: "pointercancel" })).toBeNull();
    const released = releaseAmbientCloseCaret(token, route, button, up);
    expect(released?.released).toBe(true);
    expect(readAmbientCloseCaret(released, route, pane, button, field, raw, { ...click, detail: 0 })).toBeNull();
    expect(readAmbientCloseCaret(released, route, pane, button, field, raw, { ...click, pointerId: 2 })).toBeNull();
    expect(readAmbientCloseCaret(released, route, pane, button, field, raw, { ...click, isTrusted: false })).toBeNull();
    expect(readAmbientCloseCaret(released, {}, pane, button, field, raw, click)).toBeNull();
    field.setSelectionRange(0, 0, "none");
    expect(readAmbientCloseCaret(released, route, pane, button, field, raw, click)).toBeNull();
    field.setSelectionRange(4, 13, "backward");
    expect(readAmbientCloseCaret(released, route, pane, button, field, "changed raw", click)).toBeNull();
    if (!token) throw new Error("missing pre-blur caret token");
    expect(readAmbientCloseCaret(released, route, pane, button, field, raw, click)).toBe(token.caret);
    expect(field.scrollLeft).toBe(0);
    expect(document.activeElement).toBe(button);
    expect(pane.open).toBe(true);
  } finally { view.unmount(); }
});

test("captured parent mount retains one original owner across chapter change and explicit return", () => {
  const anchor = document.createElement("div"), fallback = document.createElement("section"), invoker = document.createElement("button");
  invoker.type = "button";
  fallback.append(invoker);
  document.body.append(anchor, fallback);
  const registry = createCompactConversationRegistry<object>();
  const original = { id: "saved-empty-local-session", owner: {}, visit: {}, intent: {} };
  const next = { id: "new-chapter-local-session", owner: {}, visit: {}, intent: {} };
  const observation = { parentVisit: {}, ambientVisit: {}, bridge: {}, bridgeOwner: {}, sessionOwner: original.owner,
    sessionVisit: original.visit, sessionIntent: original.intent, bookId: BOOK, chapterId: null, parentSavedEmpty: true, sessionOpen: true };
  const terminal = {}, viewportVisit = {};
  expect(registry.retain(terminal, observation, viewportVisit, "protected-space", anchor)).toBe(true);
  const choice = { ...observation, terminalNoFit: true, refusalVisit: terminal, refusal: "protected-space" as const,
    fallback, invoker, currentFallback: true, currentInvoker: true, canChangePresentation: true, shortLandscape: true, viewportVisit, anchor };
  // Modeled owner/source test only: this registry call is not a trusted native click.
  const claim = registry.begin("dedicated", choice);
  if (!claim) throw new Error("Expected the exact modeled registry claim");
  expect(registry.begin("dedicated", choice)).toBeNull();
  const stop = mock(() => {});
  const captured: ModeledCaptured = { session: original, source: { claim, phase: "holding" } };
  const view = testing.render(React.createElement(ParentMount, { current: original, open: true, route: captured, onStop: stop }));
  try {
    const sourceOwner = view.getByTestId("captured-local-owner"), composer = view.getByRole("textbox", { name: "One local composer" });
    const stopButton = view.getByRole("button", { name: "Stop original work" });
    // A new chapter invalidates the original registry ownership, not its retained mount.
    expect(registry.observeOwner({ ...observation, chapterId: "ch_amb00000002" })).toBe(false);
    view.rerender(React.createElement(ParentMount, { current: next, open: false, route: captured, onStop: stop }));
    expect(view.getByTestId("captured-local-owner")).toBe(sourceOwner);
    expect(view.getByRole("textbox", { name: "One local composer" })).toBe(composer);
    expect(view.getByRole("button", { name: "Stop original work" })).toBe(stopButton);
    expect(view.queryByTestId("ordinary-current-owner")).toBeNull();
    const returning: ModeledCaptured = { ...captured, source: { claim, phase: "returning" } };
    view.rerender(React.createElement(ParentMount, { current: next, open: false, route: returning, onStop: stop }));
    expect(view.getByTestId("captured-local-owner")).toBe(sourceOwner);
    expect(view.getAllByRole("textbox", { name: "One local composer" })).toHaveLength(1);
    testing.fireEvent.click(stopButton);
    expect(stop).toHaveBeenCalledTimes(1);
    const returned: ModeledCaptured = { ...returning, source: { claim, phase: "returned" } };
    view.rerender(React.createElement(ParentMount, { current: next, open: false, route: returned, onStop: stop }));
    expect(view.getByRole("textbox", { name: "One local composer" })).toBe(composer);
    view.rerender(React.createElement(ParentMount, { current: next, open: false, route: null, onStop: stop }));
    expect(view.getByTestId("ordinary-current-owner").isConnected).toBe(true);
    expect(composer.isConnected).toBe(false);
    expect(view.getAllByRole("textbox", { name: "One local composer" })).toHaveLength(1);
    expect(view.queryByRole("button", { name: "Stop original work" })).toBeNull();
  } finally { view.unmount(); fallback.remove(); anchor.remove(); }
});

test("shared retained evidence renders the actual Undo and speech failure facts in the native transcript", () => {
  const skipped = "Restored 1 chapter, but skipped 1. Review the remaining changes.";
  const speechFailure = "This device could not play the speech. Try reading again.";
  const receipt = "The voice was rejected. Provider-reported cost: $1.25.";
  const view = testing.render(React.createElement("div", { "data-testid": "synthetic-dedicated-transcript" },
    React.createElement(AmbientRetainedEvidence, { note: skipped, speechError: speechFailure, outcomeNote: "Stopped",
      receiptText: receipt })));
  try {
    const transcript = view.getByTestId("synthetic-dedicated-transcript");
    const rendered = view.getByTestId("ambient-note");
    expect(transcript.contains(rendered)).toBe(true);
    expect(rendered.textContent).toBe(`Stopped · ${skipped} · ${speechFailure}`);
    expect(view.getByTestId("ambient-voice-receipt").textContent).toBe(receipt);
    expect(view.queryByRole("button")).toBeNull();
    view.rerender(React.createElement("div", { "data-testid": "synthetic-dedicated-transcript" },
      React.createElement(AmbientRetainedEvidence, { note: speechFailure, speechError: speechFailure, receiptText: receipt })));
    expect(view.getByTestId("ambient-note").textContent).toBe(speechFailure);
    expect(view.getByTestId("ambient-voice-receipt").textContent).toBe(receipt);
  } finally { view.unmount(); }
});

test("a detached avatar's current refusal is distinct from the exact historical dedicated offer", () => {
  const anchor = document.createElement("div"), avatar = document.createElement("button");
  const fallback = document.createElement("section"), invoker = document.createElement("button");
  invoker.type = "button";
  anchor.append(avatar);
  fallback.append(invoker);
  document.body.append(anchor, fallback);
  try {
    const terminal = Object.freeze({
      anchor, avatar, reason: "protected-space", stage: "overlap-refused", probe: "narrow", count: 3
    } as const);
    fallback.setAttribute("data-voice-layer-refusal", terminal.reason);
    fallback.setAttribute("data-voice-layer-refusal-stage", terminal.stage);
    const mark = (value: { reason: string; stage: string; probe: string; count: number } | null) => {
      for (const name of ["reason", "stage", "probe", "count"] as const) {
        const attribute = `data-compact-conversation-offer-${name}`;
        if (value) fallback.setAttribute(attribute, String(value[name]));
        else fallback.removeAttribute(attribute);
      }
    };
    mark(terminal);
    expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, invoker)).toBe(terminal);
    avatar.remove();
    fallback.setAttribute("data-voice-layer-refusal", "avatar-unavailable");
    fallback.removeAttribute("data-voice-layer-refusal-stage");
    expect(avatar.isConnected).toBe(false);
    expect(fallback.getAttribute("data-voice-layer-refusal")).toBe("avatar-unavailable");
    expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, invoker)).toBe(terminal);
    // Equal labels are not a current registry occurrence or an offered native button.
    expect(readCurrentCompactConversationOffer({ ...terminal }, terminal, fallback, invoker)).toBeNull();
    expect(readCurrentCompactConversationOffer(terminal, { ...terminal }, fallback, invoker)).toBeNull();
    expect(readCurrentCompactConversationOffer(terminal, null, fallback, invoker)).toBeNull();
    expect(readCurrentCompactConversationOffer(null, terminal, fallback, invoker)).toBeNull();
    const foreign = document.createElement("button");
    foreign.type = "button";
    document.body.append(foreign);
    try { expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, foreign)).toBeNull(); }
    finally { foreign.remove(); }
    for (const name of ["reason", "stage", "probe", "count"] as const) {
      fallback.setAttribute(`data-compact-conversation-offer-${name}`, "stale");
      expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, invoker)).toBeNull();
      mark(terminal);
    }
    mark(null);
    expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, invoker)).toBeNull();
    const sizeTerminal = Object.freeze({ ...terminal, reason: "insufficient-space", stage: "card-size" } as const);
    mark(sizeTerminal);
    expect(readCurrentCompactConversationOffer(sizeTerminal, sizeTerminal, fallback, invoker)).toBe(sizeTerminal);
    const mismatched = Object.freeze({ ...terminal, stage: "card-size" } as const);
    mark(mismatched);
    expect(readCurrentCompactConversationOffer(mismatched, mismatched, fallback, invoker)).toBeNull();
    mark(terminal);
    // Even a matching historical offer does not authorize an untrusted click.
    expect(readTrustedCompactConversationInvoker(new window.MouseEvent("click"), invoker, fallback)).toBeNull();
    invoker.remove();
    expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, invoker)).toBeNull();
    fallback.append(invoker);
    anchor.remove();
    expect(readCurrentCompactConversationOffer(terminal, terminal, fallback, invoker)).toBeNull();
  } finally { anchor.remove(); fallback.remove(); }
});

test("synthetic mounted click cannot establish the future compact conversation native choice", () => {
  const fallback = document.createElement("section"), invoker = document.createElement("button");
  invoker.type = "button";
  invoker.textContent = "Synthetic compact choice";
  fallback.append(invoker);
  document.body.append(fallback);
  const observed: Array<HTMLButtonElement | null> = [];
  const trusted: boolean[] = [];
  const activate = (event: MouseEvent) => {
    trusted.push(event.isTrusted === true);
    observed.push(readTrustedCompactConversationInvoker(event, invoker, fallback));
  };
  invoker.addEventListener("click", activate);
  try {
    testing.fireEvent.click(invoker);
    expect(trusted).toEqual([false]);
    expect(observed).toEqual([null]);
    expect(readTrustedCompactConversationInvoker(new window.MouseEvent("click"), invoker, fallback)).toBeNull();
    const ancestorReads: Array<HTMLButtonElement | null> = [];
    const ancestor = (event: MouseEvent) => {
      expect(event.currentTarget).toBe(fallback);
      ancestorReads.push(readTrustedCompactConversationInvoker(event, invoker, fallback));
    };
    fallback.addEventListener("click", ancestor);
    try {
      testing.fireEvent.click(invoker);
      expect(ancestorReads).toEqual([null]);
    } finally {
      fallback.removeEventListener("click", ancestor);
    }
  } finally {
    invoker.removeEventListener("click", activate);
    fallback.remove();
  }
});

test("a fresh same-slot conversation receipt preserves paint only after rechecking current targets", async () => {
  const doc = document;
  const root = doc.createElement("div");
  root.id = "root";
  root.style.padding = "0px";
  root.style.setProperty("--space-1", "4px");
  const workspace = doc.createElement("div");
  workspace.dataset.testid = "workspace-view";
  const header = doc.createElement("header");
  header.dataset.testid = "workspace-header";
  const avatar = doc.createElement("button");
  avatar.dataset.testid = "floating-voice-avatar-open";
  avatar.textContent = "Synthetic avatar";
  header.append(avatar);
  const main = doc.createElement("main");
  main.className = "workspace-main";
  const outer = doc.createElement("section");
  outer.className = "thin-scroll";
  const inner = doc.createElement("div");
  inner.className = "cm-scroller";
  const editor = doc.createElement("div");
  editor.dataset.testid = "manuscript-text";
  editor.textContent = "Synthetic visible manuscript.";
  inner.append(editor); outer.append(inner); main.append(outer);
  const obstacle = doc.createElement("div");
  obstacle.setAttribute("role", "status");
  obstacle.textContent = "Synthetic external status";
  const anchor = doc.createElement("div");
  const container = doc.createElement("div");
  workspace.append(header, main, obstacle, anchor, container);
  root.append(workspace);
  doc.body.append(root);
  const restore: Array<() => void> = [];
  function override(target: object, key: PropertyKey, value: unknown) {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    restore.push(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
  }
  let obstacleX = 20, composerWidth = 200, denseProse = false, blockUpperRight = false, coverComposer = false;
  const cardBox = (card: HTMLElement) => new DOMRect(Number.parseFloat(card.style.left) || 0, Number.parseFloat(card.style.top) || 0,
    Number.parseFloat(card.style.width), Number.parseFloat(card.style.height) || 220);
  const fixtureRect = (element: HTMLElement): DOMRect => {
    if (!element.isConnected) return new DOMRect(0, 0, 0, 0);
    if (element === root || element === workspace || element === doc.body || element === doc.documentElement) return new DOMRect(0, 0, 900, 700);
    if (element === header) return new DOMRect(0, 0, 900, 64);
    if (element === avatar) return new DOMRect(840, 10, 44, 44);
    if (element === main || element === outer || element === inner || element === editor) return new DOMRect(12, 68, 876, 620);
    if (element === obstacle) return blockUpperRight ? new DOMRect(450, 68, 438, 300) : new DOMRect(obstacleX, 92, 80, 20);
    const card = element.closest<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
    if (card) {
      const box = cardBox(card);
      if (element === card) return box;
      const role = element.getAttribute("data-voice-layer-target");
      const relative: Record<string, [number, number, number, number]> = {
        status: [8, 8, 220, 44], move: [250, 8, 44, 44], close: [304, 8, 44, 44],
        composer: [8, 166, composerWidth, 44]
      };
      const part = role ? relative[role] : undefined;
      if (part) return new DOMRect(box.x + part[0], box.y + part[1], part[2], part[3]);
    }
    return new DOMRect(0, 0, 0, 0);
  };
  const containsPoint = (r: DOMRect, x: number, y: number) => x >= r.x && x < r.right && y >= r.y && y < r.bottom;
  override(HTMLElement.prototype, "getBoundingClientRect", function(this: HTMLElement) { return fixtureRect(this); });
  override(HTMLElement.prototype, "getClientRects", function(this: HTMLElement) {
    const r = fixtureRect(this); return r.width > 0 && r.height > 0 ? [r] : [];
  });
  override(Object.getPrototypeOf(doc.createRange()), "getClientRects", function() {
    return (denseProse ? Array.from({ length: 27 }, (_, index) => new DOMRect(16, 70 + index * 22, 864, 20)) :
      [new DOMRect(16, 80, 280, 22)]) as unknown as DOMRectList;
  });
  override(doc, "getSelection", () => null);
  override(doc, "elementFromPoint", (x: number, y: number) => {
    const card = doc.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
    if (card && card.style.visibility !== "hidden" && containsPoint(cardBox(card), x, y)) {
      for (const part of card.querySelectorAll<HTMLElement>("[data-voice-layer-target]")) {
        if (containsPoint(fixtureRect(part), x, y)) return coverComposer && part.getAttribute("data-voice-layer-target") === "composer" ? workspace : part;
      }
      return card;
    }
    return containsPoint(fixtureRect(avatar), x, y) ? avatar : workspace;
  });
  override(window.studio, "platform", "web");
  override(window, "innerWidth", 900);
  override(window, "innerHeight", 700);
  override(window, "visualViewport", { width: 900, height: 700, scale: 1, offsetLeft: 0, offsetTop: 0,
    addEventListener: () => {}, removeEventListener: () => {} });
  override(window, "ResizeObserver", class { observe() {} disconnect() {} });
  const receipts: Array<Extract<AmbientConversationLayerPlacement, { kind: "placed" }> | null> = [];
  const onPresentation = (receipt: (typeof receipts)[number]) => { receipts.push(receipt); };
  const readEditorComposing = () => false;
  const onCollapse = mock(() => {});
  const owner = Object.freeze({}), layout = Object.freeze({}), intent = Object.freeze({});
  const props = {
    mode: "legacy-reading-actions" as const, owner, layoutRevision: layout, expandedIntent: intent,
    allowInactiveProseOverlap: true, readEditorComposing, anchor, avatar, open: true, protectedOwner: false,
    collapseAllowed: true, onCollapse, messages: [], status: React.createElement("span", null, "Synthetic current status"),
    actions: React.createElement(React.Fragment), composer: React.createElement("input", { type: "text", "data-voice-layer-target": "composer" }),
    required: ["status", "move", "close", "composer"] as const, onPresentation,
    checkedFallback: () => React.createElement("div", { className: "", "data-testid": "synthetic-current-fallback" }, "No checked card")
  };
  const body = () => testing.within(doc.body);
  const refresh = async () => { await testing.act(async () => { window.dispatchEvent(new Event("resize")); }); };
  const latestPositive = () => receipts.at(-1);
  const waitPositiveAfter = async (start: number) => {
    await testing.waitFor(() => {
      expect(receipts.length).toBeGreaterThan(start);
      const receipt = latestPositive();
      if (!receipt) throw new Error("No checked current paint receipt");
      const card = body().getByTestId("floating-voice-conversation-card");
      expect(receipt.card === card).toBe(true);
      expect(card.getAttribute("data-paint-qualified")).toBe("true");
      expect(card.getAttribute("data-inactive-prose-overlap")).toBe(String(receipt.overlapsInactiveProse));
    });
    const receipt = latestPositive();
    if (!receipt) throw new Error("No checked current paint receipt");
    return receipt;
  };
  let unmount: (() => void) | undefined;
  try {
    avatar.focus();
    const view = testing.render(React.createElement(FloatingVoiceConversationLayer, props), { container });
    unmount = () => view.unmount();
    const first = await waitPositiveAfter(0);
    const card = body().getByTestId("floating-voice-conversation-card");
    expect(first.card === card).toBe(true);
    expect(card.getAttribute("data-paint-qualified")).toBe("true");
    expect(card.getAttribute("data-inactive-prose-overlap")).toBe("false");
    const focused = doc.activeElement;
    let start = receipts.length;
    obstacleX = 32;
    await refresh();
    const benign = await waitPositiveAfter(start);
    expect(benign).not.toBe(first);
    expect(benign.signature).not.toBe(first.signature);
    expect(benign.rect).toEqual(first.rect);
    expect(benign.card === card).toBe(true);
    expect(receipts.slice(start).every(receipt => receipt !== null)).toBe(true);
    expect(card.getAttribute("data-paint-qualified")).toBe("true");
    expect(card.getAttribute("data-inactive-prose-overlap")).toBe("false");
    expect(doc.activeElement === focused).toBe(true);

    start = receipts.length;
    composerWidth = 212;
    await refresh();
    const resizedControl = await waitPositiveAfter(start);
    expect(receipts.slice(start)).toContain(null);
    expect(resizedControl.card === card).toBe(true);
    expect(resizedControl.signature).not.toBe(benign.signature);

    start = receipts.length;
    blockUpperRight = true;
    await refresh();
    const moved = await waitPositiveAfter(start);
    expect(receipts.slice(start)).toContain(null);
    expect(moved.rect).not.toEqual(resizedControl.rect);

    start = receipts.length;
    blockUpperRight = false;
    denseProse = true;
    await refresh();
    const overlap = await waitPositiveAfter(start);
    expect(receipts.slice(start)).toContain(null);
    expect(overlap.overlapsInactiveProse).toBe(true);
    expect(card.getAttribute("data-inactive-prose-overlap")).toBe("true");

    start = receipts.length;
    const replacementOwner = Object.freeze({});
    view.rerender(React.createElement(FloatingVoiceConversationLayer, { ...props, owner: replacementOwner,
      layoutRevision: Object.freeze({}), expandedIntent: Object.freeze({}) }));
    const replacement = await waitPositiveAfter(start);
    expect(receipts.slice(start)).toContain(null);
    expect(replacement.owner === replacementOwner).toBe(true);
    expect(replacement.owner === owner).toBe(false);

    start = receipts.length;
    coverComposer = true;
    await refresh();
    await testing.waitFor(() => expect(body().getByTestId("synthetic-current-fallback").isConnected).toBe(true));
    expect(receipts.slice(start)).toContain(null);
    expect(latestPositive()).toBeNull();
    expect(body().queryByTestId("floating-voice-conversation-card")).toBeNull();
    expect(onCollapse).not.toHaveBeenCalled();
    expect(started).toEqual([]);
    expect(spoken).toEqual([]);
  } finally {
    unmount?.();
    root.remove();
    for (const reset of restore.reverse()) reset();
  }
});

describe("same-owner floating legacy conversation (synthetic DOM and in-process fixture only)", () => {
  test("distinct body portals retain a local draft/caret and real bubbles, with explicit Send and no flow row", async () => {
    const doc = document;
    const root = doc.createElement("div");
    root.id = "root";
    root.style.padding = "0px";
    root.style.setProperty("--touch-target", "44px");
    root.style.setProperty("--space-1", "4px");
    const workspace = doc.createElement("div");
    workspace.setAttribute("data-testid", "workspace-view");
    const header = doc.createElement("header");
    header.setAttribute("data-testid", "workspace-header");
    const back = doc.createElement("button");
    back.textContent = "Back";
    const save = doc.createElement("button");
    save.textContent = "Save";
    header.append(back, save);
    const main = doc.createElement("main");
    main.className = "workspace-main";
    const outer = doc.createElement("section");
    outer.className = "thin-scroll";
    const inner = doc.createElement("div");
    inner.className = "cm-scroller";
    const editor = doc.createElement("div");
    editor.setAttribute("data-testid", "manuscript-text");
    editor.tabIndex = 0;
    editor.textContent = "Synthetic manuscript words.";
    inner.append(editor); outer.append(inner); main.append(outer);
    const container = doc.createElement("div");
    // A measured external safety surface leaves a real narrow right-hand column. The
    // standard and compact probes cannot fit, but the same 300px card can.
    const safetySurface = doc.createElement("div");
    safetySurface.setAttribute("role", "status");
    workspace.append(header, main, safetySurface, container);
    root.append(workspace);
    doc.body.append(root);
    const restore: Array<() => void> = [];
    const override = (target: object, key: string, value: unknown) => {
      const prior = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true, writable: true });
      restore.push(() => { if (prior) Object.defineProperty(target, key, prior); else Reflect.deleteProperty(target, key); });
    };
    // Model only this fixture's composer horizontal scroll and unequal native readback.
    const inputScroll = new WeakMap<HTMLInputElement, number>();
    let clampInputScroll = false;
    const previousInputScroll = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "scrollLeft");
    Object.defineProperty(HTMLInputElement.prototype, "scrollLeft", { configurable: true,
      get(this: HTMLInputElement) { return inputScroll.get(this) ?? 0; },
      set(this: HTMLInputElement, value: number) { inputScroll.set(this, clampInputScroll ? Math.min(3, value) : value); } });
    restore.push(() => {
      if (previousInputScroll) Object.defineProperty(HTMLInputElement.prototype, "scrollLeft", previousInputScroll);
      else Reflect.deleteProperty(HTMLInputElement.prototype, "scrollLeft");
    });
    const size = (value: string, fallback: number) => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };
    const measuredProbes: number[] = [];
    let blockCardSpace = false;
    let inactiveProseScenario = false;
    let foreignOnProbe: HTMLElement | null = null;
    const cardBox = (card: HTMLElement) => {
      // Happy DOM has no layout engine. Use the real numeric width declaration and model
      // its viewport max-width; never substitute one default size for every hidden probe.
      const declared = Number.parseFloat(card.style.width);
      if (!Number.isFinite(declared) || declared <= 0) throw new Error("Missing actual floating card width declaration");
      const hiddenProbe = card.style.visibility === "hidden";
      if (hiddenProbe && foreignOnProbe) {
        const foreign = foreignOnProbe;
        foreignOnProbe = null;
        doc.body.append(foreign);
        foreign.focus();
      }
      if (hiddenProbe && card.style.maxWidth !== "calc(100vw - 24px)") throw new Error("Missing actual floating card viewport clamp");
      const width = hiddenProbe ? Math.min(declared, 640 - 24) : declared;
      if (hiddenProbe && measuredProbes.at(-1) !== width) measuredProbes.push(width);
      return new DOMRect(Number.parseFloat(card.style.left) || 0, Number.parseFloat(card.style.top) || 0,
        width, size(card.style.height, 220));
    };
    const fixtureRect = (element: HTMLElement): DOMRect => {
      if (element === root || element === workspace) return new DOMRect(0, 0, 640, 568);
      if (element === header) return new DOMRect(0, 0, 640, 64);
      if (element === safetySurface) return inactiveProseScenario ? new DOMRect(320, 65, 320, 503) :
        new DOMRect(0, 65, blockCardSpace ? 640 : 320, 503);
      if (element === main || element === outer || element === inner || element === editor) return new DOMRect(12, 76, 300, 470);
      if (element === back) return new DOMRect(8, 10, 44, 44);
      if (element === save) return new DOMRect(580, 10, 44, 44);
      if (element.getAttribute("data-testid") === "floating-voice-avatar-open") {
        const avatar = element.closest<HTMLElement>('[data-testid="floating-voice-avatar"]');
        if (avatar) return new DOMRect(Number.parseFloat(avatar.style.left), Number.parseFloat(avatar.style.top), 44, 44);
      }
      const card = element.closest<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
      if (card) {
        const box = cardBox(card);
        if (element === card) return box;
        const role = element.getAttribute("data-voice-layer-target");
        const relative: Record<string, [number, number, number, number]> = {
          status: [8, 8, 126, 44], move: [140, 8, 44, 44], close: [192, 8, 44, 44],
          "menu-toggle": [8, 60, 220, 44],
          "collapse-blocked": [192, 8, 100, 44], composer: [8, 166, 190, 44], send: [206, 166, 86, 44],
          "listening-stop": [8, 108, 44, 44], "pending-listening-stop": [8, 108, 88, 44],
          "turn-stop": [100, 108, 80, 44], "retry-turn-stop": [100, 108, 80, 44], "pending-turn-stop": [100, 108, 80, 44],
          "reading-stop": [188, 108, 44, 44], "reading-toggle": [240, 108, 44, 44]
        };
        const part = role ? relative[role] : undefined;
        if (part) return new DOMRect(box.x + part[0], box.y + part[1], part[2], part[3]);
      }
      return new DOMRect(0, 0, 0, 0);
    };
    const containsPoint = (r: DOMRect, x: number, y: number) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
    override(HTMLElement.prototype, "getBoundingClientRect", function(this: HTMLElement) { return fixtureRect(this); });
    override(HTMLElement.prototype, "getClientRects", function(this: HTMLElement) {
      const r = fixtureRect(this); return r.width > 0 && r.height > 0 ? [r] : [];
    });
    override(Object.getPrototypeOf(doc.createRange()), "getClientRects", function() {
      return (inactiveProseScenario ? Array.from({ length: 19 }, (_, index) => new DOMRect(16, 80 + index * 25, 280, 22)) :
        [new DOMRect(16, 80, 280, 22)]) as unknown as DOMRectList;
    });
    override(doc, "getSelection", () => null);
    override(doc, "elementFromPoint", (x: number, y: number) => {
      const card = doc.querySelector<HTMLElement>('[data-testid="floating-voice-conversation-card"]');
      if (card && card.style.visibility !== "hidden" && containsPoint(cardBox(card), x, y)) {
        for (const element of card.querySelectorAll<HTMLElement>("[data-voice-layer-target]"))
          if (containsPoint(fixtureRect(element), x, y)) return element;
        return card;
      }
      const avatar = doc.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
      if (avatar && containsPoint(fixtureRect(avatar), x, y)) return avatar;
      for (const button of [back, save]) if (containsPoint(fixtureRect(button), x, y)) return button;
      return containsPoint(fixtureRect(header), x, y) ? header : containsPoint(fixtureRect(workspace), x, y) ? workspace : null;
    });
    const stops: string[] = [];
    override(window.studio.agent, "stop", async (id: string) => { stops.push(id); return { ok: true, data: null }; });
    override(window.studio, "platform", "web");
    override(window, "visualViewport", { width: 640, height: 568, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} });
    override(window, "ResizeObserver", class { observe() {} disconnect() {} });
    let unmount: (() => void) | undefined;
    try {
      const view = testing.render(React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId: null, chapterTitle: "The Light", chapterContent: "The storm came in low.",
        readEditorComposing: () => false, onNextChapter: () => {}, onNotice: mock(() => {})
      }), { container });
      unmount = () => view.unmount();
      const body = testing.within(doc.body);
      const panel = body.getByTestId("ambient-panel");
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      expect(panel.hasAttribute("hidden")).toBe(true);
      const avatar = body.getByTestId("floating-voice-avatar-open");
      const avatarPortal = body.getByTestId("ambient-idle-avatar-portal");
      expect(avatarPortal.parentElement === doc.body).toBe(true);
      avatar.focus();
      testing.fireEvent.click(avatar);
      const waitCard = async () => {
        await testing.waitFor(() => expect(body.getByTestId("floating-voice-conversation-card").getAttribute("data-paint-qualified")).toBe("true"));
        return body.getByTestId("floating-voice-conversation-card");
      };
      let card = await waitCard();
      expect(body.getByTestId("floating-voice-conversation-portal").parentElement === doc.body).toBe(true);
      expect(card.style.position).toBe("fixed");
      expect(card.style.zIndex).toBe("35");
      expect(measuredProbes.slice(0, 3)).toEqual([420, 360, 300]);
      expect(card.getAttribute("data-voice-layer-probe")).toBe("narrow");
      expect(card.getBoundingClientRect().width).toBe(300);
      expect(card.getAttribute("data-inactive-prose-overlap")).toBe("false");
      expect(card.getBoundingClientRect().left).toBeGreaterThanOrEqual(safetySurface.getBoundingClientRect().right + 4);
      expect(body.getByTestId("floating-voice-avatar").style.zIndex).toBe("30");
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(body.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
      expect(started).toEqual([]);
      expect(body.queryByTestId("floating-voice-human-message")).toBeNull();
      const footer = body.getByTestId("floating-voice-conversation-footer");
      const scroll = body.getByTestId("floating-voice-conversation-transcript");
      const disclosure = body.getByTestId("floating-voice-conversation-options");
      const details = body.getByTestId("floating-voice-conversation-details");
      expect(footer.contains(disclosure)).toBe(true);
      expect(disclosure.getAttribute("data-voice-layer-target")).toBe("menu-toggle");
      expect(disclosure.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
      expect(disclosure.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      expect(footer.contains(body.getByTestId("ambient-input"))).toBe(true);
      expect(footer.contains(body.getByTestId("ambient-mic"))).toBe(true);
      expect(body.getByTestId("ambient-input").parentElement?.classList.contains("mt-3")).toBe(false);
      expect(scroll.contains(details)).toBe(true);
      expect(details.hasAttribute("hidden")).toBe(true);
      expect(details.contains(body.getByTestId("ambient-action-read_aloud"))).toBe(true);
      expect(details.contains(body.getByTestId("ambient-action-where_am_i"))).toBe(true);
      expect(details.contains(body.getByTestId("ambient-reading-speed"))).toBe(true);
      expect(footer.contains(body.getByTestId("ambient-action-read_aloud"))).toBe(false);
      expect(body.queryByTestId("ambient-action-stop")).toBeNull();
      disclosure.focus();
      testing.fireEvent.click(disclosure);
      await testing.waitFor(() => expect(details.hasAttribute("hidden")).toBe(false));
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement === details).toBe(true);
      expect(started).toEqual([]);
      expect(spoken).toEqual([]);
      expect(FakeRecorder.instances).toEqual([]);
      disclosure.focus();
      testing.fireEvent.click(disclosure);
      await testing.waitFor(() => expect(details.hasAttribute("hidden")).toBe(true));
      // An actual bounded geometry refusal remains truthful, with coarse finite producer
      // diagnostics only. All three real width presets are measured under the same owner.
      const closeForBlocked = body.getByTestId("floating-voice-conversation-close");
      closeForBlocked.focus();
      testing.fireEvent.click(closeForBlocked);
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      blockCardSpace = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      const blockedAvatar = body.getByTestId("floating-voice-avatar-open");
      blockedAvatar.focus();
      testing.fireEvent.click(blockedAvatar);
      const refused = await body.findByTestId("ambient-floating-conversation-fallback");
      await testing.waitFor(() => expect(refused.getAttribute("data-voice-layer-refusal-stage")).toBe("protected-space"));
      expect(refused.getAttribute("data-voice-layer-refusal")).toBe("protected-space");
      expect(refused.getAttribute("data-voice-layer-probe")).toBe("narrow");
      expect(refused.getAttribute("data-voice-layer-probe-count")).toBe("3");
      expect(refused.hasAttribute("data-inactive-prose-overlap")).toBe(false);
      expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull();
      const diagnostic = JSON.parse(refused.getAttribute("data-voice-layer-diagnostic") ?? "null");
      expect(diagnostic).toMatchObject({ card: [304, 224], safe: [632, 560], target: null,
        obstacles: expect.arrayContaining([expect.objectContaining({ kind: "surface" })]) });
      expect(body.getByTestId("ambient-panel") === panel).toBe(true);
      expect(started).toEqual([]);
      expect(spoken).toEqual([]);
      testing.fireEvent.click(body.getByTestId("ambient-floating-conversation-collapse"));
      blockCardSpace = false;
      inactiveProseScenario = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      const overlapAvatar = body.getByTestId("floating-voice-avatar-open");
      overlapAvatar.focus();
      testing.fireEvent.click(overlapAvatar);
      card = await waitCard();
      expect(card.getAttribute("data-inactive-prose-overlap")).toBe("true");
      const overlapBounds = card.getBoundingClientRect();
      expect(overlapBounds.right <= safetySurface.getBoundingClientRect().left - 4).toBe(true);
      expect(overlapBounds.left < 296 && overlapBounds.right > 16 && overlapBounds.top < 552 && overlapBounds.bottom > 80).toBe(true);
      expect(body.getByTestId("floating-voice-conversation-move").isConnected).toBe(true);
      expect(body.getByTestId("floating-voice-conversation-close").isConnected).toBe(true);
      expect(started).toEqual([]);
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-close"));
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      inactiveProseScenario = false;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
      const recoveredAvatar = body.getByTestId("floating-voice-avatar-open");
      recoveredAvatar.focus();
      testing.fireEvent.click(recoveredAvatar);
      card = await waitCard();
      expect(card.getAttribute("data-inactive-prose-overlap")).toBe("false");
      // Whitespace alone is raw unsent input, not a new request.
      let field = body.getByTestId("ambient-input") as HTMLInputElement;
      testing.fireEvent.change(field, { target: { value: "   " } });
      field.focus();
      field.setSelectionRange(1, 2, "backward");
      await waitCard();
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-close"));
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      expect(body.getByTestId("floating-voice-avatar-draft").isConnected).toBe(true);
      const whitespaceAvatar = body.getByRole("button", { name: "Open conversation, draft retained" });
      whitespaceAvatar.focus();
      testing.fireEvent.click(whitespaceAvatar);
      card = await waitCard();
      field = body.getByTestId("ambient-input") as HTMLInputElement;
      expect(field.value).toBe("   ");
      await testing.waitFor(() => expect(field.selectionStart).toBe(1));
      expect(field.selectionEnd).toBe(2);
      expect(field.selectionDirection).toBe("backward");
      expect(started).toEqual([]);
      // The first nonblank draft can collapse without sending or losing its exact selection.
      testing.fireEvent.change(field, { target: { value: "  Keep this exact draft  " } });
      field.focus();
      field.setSelectionRange(5, 9, "backward");
      field.scrollLeft = 17;
      expect(field.scrollLeft).toBe(17);
      await waitCard();
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-close"));
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(body.getByTestId("floating-voice-avatar-draft").isConnected).toBe(true);
      expect(started).toEqual([]);
      const draftAvatar = body.getByRole("button", { name: "Open conversation, draft retained" });
      clampInputScroll = true;
      draftAvatar.focus();
      testing.fireEvent.click(draftAvatar);
      card = await waitCard();
      field = body.getByTestId("ambient-input") as HTMLInputElement;
      expect(field.value).toBe("  Keep this exact draft  ");
      await testing.waitFor(() => expect(field.selectionStart).toBe(5));
      expect(field.selectionEnd).toBe(9);
      expect(field.selectionDirection).toBe("backward");
      expect(field.scrollLeft).toBe(3);
      // The nonexact readback cannot consume the capture. A new real placement
      // occurrence, with focus deliberately returned to that card, uses the same
      // visit's still-held input snapshot rather than silently accepting the clamp.
      clampInputScroll = false;
      card.focus();
      inactiveProseScenario = true;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(field.scrollLeft).toBe(17));
      expect(field.value).toBe("  Keep this exact draft  ");
      expect(field.selectionDirection).toBe("backward");
      inactiveProseScenario = false;
      await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
      await testing.waitFor(() => expect(body.getByTestId("floating-voice-conversation-card").getAttribute("data-inactive-prose-overlap")).toBe("false"));
      card = await waitCard();
      field = body.getByTestId("ambient-input") as HTMLInputElement;
      field.setSelectionRange(3, 7);
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-close"));
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      const foreign = doc.createElement("aside");
      foreign.dataset.testid = "floating-voice-conversation-card";
      foreign.tabIndex = -1;
      foreign.style.width = "1px";
      foreign.style.height = "1px";
      const nextAvatar = body.getByRole("button", { name: "Open conversation, draft retained" });
      nextAvatar.focus();
      foreignOnProbe = foreign;
      try {
        testing.fireEvent.click(nextAvatar);
        const portal = await body.findByTestId("floating-voice-conversation-portal");
        card = testing.within(portal).getByTestId("floating-voice-conversation-card");
        await testing.waitFor(() => expect(card.getAttribute("data-paint-qualified")).toBe("true"));
        expect(foreignOnProbe === null).toBe(true);
        expect(doc.activeElement === foreign).toBe(true);
        field = body.getByTestId("ambient-input") as HTMLInputElement;
        expect(field.value).toBe("  Keep this exact draft  ");
        expect(started).toEqual([]);
      } finally {
        foreignOnProbe = null;
        foreign.remove();
      }
      // Real synthetic recognition populates only a draft; nothing dispatches until explicit Send.
      testing.fireEvent.change(field, { target: { value: "" } });
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-mic")));
      await testing.waitFor(() => expect(FakeRecorder.instances.length).toBe(1));
      await waitCard();
      expect(body.getByTestId("ambient-mic").getAttribute("aria-label")).toBe("Stop and keep draft");
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-mic")));
      await testing.waitFor(() => expect((body.getByTestId("ambient-input") as HTMLInputElement).value).toBe(transcript));
      expect(started).toEqual([]);
      expect(body.queryByTestId("floating-voice-human-message")).toBeNull();
      await waitCard();
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-send")));
      await testing.waitFor(() => expect(started).toHaveLength(1));
      expect(started[0]?.prompt).toBe(transcript);
      await waitCard();
      expect(body.getByTestId("floating-voice-human-message").textContent).toContain(transcript);
      expect(body.getByTestId("floating-voice-human-message").getAttribute("data-voice-receipt")).toBe("acknowledged-request");
      expect(body.getByTestId("ambient-action-stop").isConnected).toBe(true);
      expect(body.getByTestId("floating-voice-conversation-footer").contains(body.getByTestId("ambient-action-stop"))).toBe(true);
      expect(body.getByTestId("floating-voice-conversation-details").contains(body.getByTestId("ambient-action-stop"))).toBe(false);
      expect(body.getByTestId("floating-voice-conversation-card").getAttribute("data-voice-layer-probe")).toBe("narrow");
      expect(body.queryByTestId("floating-voice-conversation-close")).toBeNull();
      await testing.act(async () => { for (const receive of [...listeners]) receive({ type: "text", turnId, delta: "Actual synthetic reply." }); });
      expect(body.getByTestId("floating-voice-assistant-message").textContent).toContain("Actual synthetic reply.");
      await testing.act(async () => { for (const receive of [...listeners]) receive({ type: "done", turnId, text: "Actual synthetic reply.", changed: 0 }); });
      await waitCard();
      expect(body.getByTestId("floating-voice-assistant-message").getAttribute("data-voice-receipt")).toBe("received-answer");
      await testing.waitFor(() => expect(body.getByTestId("floating-voice-conversation-close").isConnected).toBe(true));
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-close"));
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(body.queryByTestId("ambient-floating-conversation-fallback")).toBeNull();
      const reopen = body.getByTestId("floating-voice-avatar-open");
      reopen.focus();
      testing.fireEvent.click(reopen);
      await waitCard();
      expect(body.getByTestId("floating-voice-human-message").textContent).toContain(transcript);
      expect(body.getByTestId("floating-voice-assistant-message").textContent).toContain("Actual synthetic reply.");
      expect(started).toHaveLength(1);
      expect(body.getByTestId("ambient-panel") === panel).toBe(true);
      // A later typed request must use its own actual prompt, not the previous Heard string.
      // The prior local utterance remains only in its own already submitted bubble.
      const firstTurnId = turnId;
      turnId = "turn_amb000002";
      const nextPrompt = "A distinct typed request.";
      field = body.getByTestId("ambient-input") as HTMLInputElement;
      testing.fireEvent.change(field, { target: { value: nextPrompt } });
      expect(started).toHaveLength(1);
      await waitCard();
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-send")));
      await testing.waitFor(() => expect(started).toHaveLength(2));
      expect(started.map((request) => request.prompt)).toEqual([transcript, nextPrompt]);
      await waitCard();
      const humans = body.getAllByTestId("floating-voice-human-message");
      expect(humans).toHaveLength(2);
      expect(humans[0]?.textContent).toContain(transcript);
      expect(humans[1]?.textContent).toContain(nextPrompt);
      expect(humans[1]?.textContent).not.toContain(transcript);
      await testing.act(async () => {
        for (const receive of [...listeners]) receive({ type: "text", turnId: firstTurnId, delta: "Stale foreign reply." });
        for (const receive of [...listeners]) receive({ type: "text", turnId, delta: "Actual second reply." });
      });
      expect(body.queryByText("Stale foreign reply.")).toBeNull();
      expect(body.getAllByTestId("floating-voice-assistant-message").map((row) => row.textContent?.includes("Actual second reply.")))
        .toEqual([false, true]);
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-action-stop")));
      await testing.waitFor(() => expect(stops).toEqual([turnId]));
      await waitCard();
      expect(body.queryByTestId("floating-voice-conversation-close")).toBeNull();
      expect(body.getByTestId("ambient-note").textContent).toContain("Stopping");
      await testing.act(async () => { for (const receive of [...listeners]) receive({ type: "stopped", turnId, changed: 0 }); });
      await waitCard();
      expect(body.getAllByTestId("floating-voice-assistant-message").map((row) => row.getAttribute("data-voice-receipt")))
        .toEqual(["received-answer", "received-answer"]);
      expect(started).toHaveLength(2);
      expect(body.getByText(/Stopped · 0 chapters changed/).isConnected).toBe(true);
      expect(body.getByTestId("floating-voice-conversation-close").isConnected).toBe(true);
      // A current parent receipt may still exist while its physical card has lost the
      // paint qualification in the same commit. Ending real local playback must not
      // focus that revoked composer, even transiently, before requalification.
      utteranceAutoEnd = false;
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-options"));
      await testing.waitFor(() => expect(body.getByTestId("floating-voice-conversation-details").hasAttribute("hidden")).toBe(false));
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-action-read_aloud")));
      const pause = await body.findByTestId("ambient-pause");
      card = await waitCard();
      expect(card.getAttribute("data-paint-qualified")).toBe("true");
      const prematureFocus = mock(() => {});
      const observeComposerFocus = (event: Event) => {
        if (event.target instanceof HTMLElement && event.target.getAttribute("data-testid") === "ambient-input") prematureFocus();
      };
      doc.addEventListener("focusin", observeComposerFocus);
      try {
        pause.focus();
        expect(document.activeElement).toBe(pause);
        // Model the actual child paint revocation before its parent's receipt update.
        card.setAttribute("data-paint-qualified", "false");
        const finishReading = pendingEnds.at(-1);
        if (!finishReading) throw new Error("Missing synthetic reading completion");
        await testing.act(async () => { finishReading(); });
        await testing.waitFor(() => expect(body.queryByTestId("ambient-pause")).toBeNull());
        await waitCard();
        await testing.waitFor(() => expect(body.getByTestId("floating-voice-conversation-close").isConnected).toBe(true));
        expect(prematureFocus).not.toHaveBeenCalled();
        expect(document.activeElement === body.getByTestId("ambient-input")).toBe(false);
      } finally { doc.removeEventListener("focusin", observeComposerFocus); }
      expect(started).toHaveLength(2);
      field = body.getByTestId("ambient-input") as HTMLInputElement;
      // Whitespace remains a draft owned by this visit; it must not rebind on A→B→A.
      testing.fireEvent.change(field, { target: { value: "   " } });
      await waitCard();
      testing.fireEvent.click(body.getByTestId("floating-voice-conversation-close"));
      await testing.waitFor(() => expect(body.queryByTestId("floating-voice-conversation-card")).toBeNull());
      const visit = (chapterId: string | null) => React.createElement(AmbientPanel, {
        bookId: BOOK, chapterId, chapterTitle: "The Light", chapterContent: "The storm came in low.",
        readEditorComposing: () => false, onNextChapter: () => {}, onNotice: mock(() => {})
      });
      view.rerender(visit("ch_amb00000002"));
      await testing.waitFor(() => expect(body.getByTestId("ambient-prior-draft").isConnected).toBe(true));
      view.rerender(visit(null));
      await testing.waitFor(() => expect(body.getByTestId("ambient-prior-draft").isConnected).toBe(true));
      field = body.getByTestId("ambient-input") as HTMLInputElement;
      expect(field.value).toBe("   ");
      expect(field.readOnly).toBe(true);
      expect((body.getByTestId("ambient-send") as HTMLButtonElement).disabled).toBe(true);
      expect((body.getByTestId("ambient-mic") as HTMLButtonElement).disabled).toBe(true);
      const carryOn = body.getByTestId("ambient-action-keep_going") as HTMLButtonElement;
      expect(carryOn.disabled).toBe(true);
      testing.fireEvent.click(carryOn);
      testing.fireEvent.keyDown(field, { key: "Enter" });
      testing.fireEvent.click(body.getByTestId("ambient-send"));
      expect(started).toHaveLength(2);
      testing.fireEvent.click(body.getByTestId("ambient-clear-prior-draft"));
      await testing.waitFor(() => expect(body.queryByTestId("ambient-prior-draft")).toBeNull());
      // Clearing the last retained draft releases the ordinary action hold. The old
      // input is unmounted; reopen the current visit explicitly, then read its real field.
      expect(field.isConnected).toBe(false);
      expect(body.queryByTestId("ambient-input")).toBeNull();
      expect(started).toHaveLength(2);
      const priorField = field;
      const currentToggle = body.getByTestId("ambient-toggle");
      expect(currentToggle.getAttribute("aria-expanded")).toBe("false");
      expect(currentToggle.getAttribute("aria-disabled")).not.toBe("true");
      testing.fireEvent.click(currentToggle);
      field = await body.findByTestId("ambient-input") as HTMLInputElement;
      expect(field === priorField).toBe(false);
      expect(field.isConnected).toBe(true);
      expect(body.getByTestId("ambient-panel") === panel).toBe(true);
      expect(field.readOnly).toBe(false);
      expect(field.value).toBe("");
      expect(started).toHaveLength(2);
      testing.fireEvent.change(field, { target: { value: "A new explicit request." } });
      turnId = "turn_amb000003";
      await testing.act(async () => testing.fireEvent.click(body.getByTestId("ambient-send")));
      await testing.waitFor(() => expect(started.map((request) => request.prompt)).toEqual([transcript, nextPrompt, "A new explicit request."]));
    } finally {
      unmount?.();
      root.remove();
      for (const reset of restore.reverse()) reset();
    }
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

  test("the ambient composer keeps IME confirmation Enter and sends only a later explicit Enter", async () => {
    const { view } = render();
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter One"));
    await testing.fireEvent.click(view.getByTestId("ambient-toggle"));
    const input = view.getByTestId("ambient-input") as HTMLInputElement;
    const draft = "続きを書く";
    input.focus();
    await testing.act(async () => {
      testing.fireEvent.compositionStart(input);
      testing.fireEvent.change(input, { target: { value: draft } });
    });
    const composingEnter = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true });
    expect(composingEnter.isComposing).toBe(true);
    await testing.act(async () => { testing.fireEvent(input, composingEnter); });
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(view.getByTestId("ambient-input") === input).toBe(true);
    expect(input.value).toBe(draft);
    expect(document.activeElement === input).toBe(true);
    expect(started).toEqual([]);
    expect(FakeRecorder.instances).toEqual([]);
    expect(spoken).toEqual([]);
    expect(voiceSpoken).toEqual([]);

    await testing.act(async () => { testing.fireEvent.compositionEnd(input, { data: draft }); });
    expect(input.value).toBe(draft);
    expect(started).toEqual([]);
    const explicitEnter = new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true, cancelable: true });
    await testing.act(async () => { testing.fireEvent(input, explicitEnter); });
    expect(explicitEnter.defaultPrevented).toBe(true);
    await testing.waitFor(() => expect(started).toEqual([{ bookId: BOOK, mode: "edit", prompt: draft }]));
    expect(view.getByTestId("ambient-input") === input).toBe(true);
    expect(input.value).toBe("");
    await testing.act(async () => {
      for (const listener of listeners) listener({ turnId, type: "done" });
    });
    expect(started).toHaveLength(1);
    expect(FakeRecorder.instances).toEqual([]);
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

  test("finishing an earlier chapter reading does not focus the current chapter controls", async () => {
    utteranceAutoEnd = false;
    const { view, openChapter } = render();
    const { agent } = (window as unknown as { studio: ReturnType<typeof studio> }).studio;
    await testing.fireEvent.click(await view.findByRole("button", { name: "Show the agent\u0027s actions" }));
    await testing.fireEvent.click(await view.findByRole("button", { name: "Read it aloud" }));
    const pause = await view.findByRole("button", { name: "Pause reading" });
    pause.focus();
    expect(document.activeElement).toBe(pause);
    agent.ambient = async () => ({ ok: true, data: {
      ...status, chapter: { id: "ch_amb00000002", title: "Second harbor", order: 2, wordCount: 5 }, say: "You\u0027re in Chapter Two, Second harbor."
    } });
    openChapter("ch_amb00000002", "Second harbor", "A new boat reached shore.");
    await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toContain("Chapter Two"));
    const where = view.getByRole("button", { name: "Say where you are" });
    const toggle = view.getByTestId("ambient-toggle");
    const unexpectedFocus = mock(() => {});
    where.addEventListener("focus", unexpectedFocus);
    toggle.addEventListener("focus", unexpectedFocus);
    expect(view.getByRole("button", { name: "Pause reading" }) === pause).toBe(true);
    expect(document.activeElement).toBe(pause);
    await testing.act(async () => { pendingEnds[0]?.(); });
    expect(view.queryByTestId("ambient-pause")).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(unexpectedFocus).not.toHaveBeenCalled();
    expect(spoken).toEqual(["The Light. The storm came in low."]);
    expect(started).toEqual([]);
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


test("compact idle avatar uses actual pre-title metadata whitespace only after titlebar no-fit", async () => {
  const doc = document;
  const root = doc.createElement("div");
  root.id = "root";
  root.style.padding = "0px";
  root.style.setProperty("--touch-target", "44px");
  root.style.setProperty("--space-1", "4px");
  root.style.setProperty("--space-2", "8px");
  const workspace = doc.createElement("div");
  workspace.dataset.testid = "workspace-view";
  const header = doc.createElement("header");
  header.dataset.testid = "workspace-header";
  const back = doc.createElement("button");
  back.textContent = "Synthetic completely occupied titlebar";
  const hamburger = doc.createElement("button");
  hamburger.dataset.testid = "mobile-workspace-menu";
  hamburger.setAttribute("aria-label", "Open workspace menu");
  hamburger.setAttribute("aria-haspopup", "dialog");
  hamburger.hidden = true;
  header.append(back, hamburger);
  const main = doc.createElement("main");
  main.className = "workspace-main";
  const outer = doc.createElement("section");
  outer.className = "thin-scroll";
  outer.style.overflowY = "auto";
  const editor = doc.createElement("div");
  editor.dataset.testid = "manuscript-editor";
  const page = doc.createElement("div");
  page.className = "manuscript-page";
  const meta = doc.createElement("div");
  meta.className = "manuscript-meta";
  const counts = doc.createElement("span");
  counts.textContent = "Chapter 1 · 292 words · 24 lines";
  const actions = doc.createElement("span");
  const mic = doc.createElement("button");
  mic.textContent = "Dictate";
  const replace = doc.createElement("button");
  replace.textContent = "Replace selection";
  replace.hidden = true;
  actions.append(replace, mic);
  meta.append(counts, actions);
  const warning = doc.createElement("p");
  warning.setAttribute("role", "alert");
  const title = doc.createElement("input");
  title.setAttribute("aria-label", "Chapter title");
  title.value = "The Ferry";
  const body = doc.createElement("div");
  body.className = "manuscript-body";
  const inner = doc.createElement("div");
  inner.className = "cm-scroller";
  inner.style.overflowY = "auto";
  const text = doc.createElement("div");
  text.dataset.testid = "manuscript-text";
  text.contentEditable = "true";
  text.tabIndex = 0;
  text.textContent = "The ferry crossed. The lantern burned.";
  inner.append(text);
  body.append(inner);
  page.append(meta, warning, title, body);
  editor.append(page);
  outer.append(editor);
  main.append(outer);
  const container = doc.createElement("div");
  workspace.append(header, main, container);
  root.append(workspace);
  doc.body.append(root);
  // A lookalike foreign control can appear beneath the portal; the current underlay must be
  // re-read rather than allowing the existing avatar to conceal an unqualified obstruction.
  const foreign = doc.createElement("button");
  foreign.textContent = "Foreign control";
  const checkedDialog = doc.createElement("div");
  checkedDialog.setAttribute("role", "dialog");
  checkedDialog.setAttribute("data-testid", "landscape-workspace-menu");
  checkedDialog.setAttribute("data-state", "open");
  const otherDialog = doc.createElement("div");
  otherDialog.setAttribute("role", "alertdialog");
  let dialogRect = new DOMRect(12, 200, 280, 400);
  let currentDialog: HTMLElement | null = null;
  let occupied = false, shortClip = false, foreignUnderlay = false, shortLandscape = false, overlappingHeader = false;
  let shortTight = false, wideLandscape = false, wideBodyExpanded = false;
  let wideLauncherReflow = false, wideGutterClipped = false;
  const voiceRail = doc.createElement("span");
  voiceRail.dataset.testid = "workspace-voice-rail";
  const dictationTarget = doc.createElement("span");
  dictationTarget.dataset.testid = "workspace-dictation-target";
  const avatarSlot = doc.createElement("span");
  avatarSlot.dataset.testid = "workspace-ambient-avatar-slot";
  voiceRail.append(dictationTarget, avatarSlot);
  let railClipped = false;
  let compactRailWidth = 0, overflowingHeading = false;
  const titleGroup = doc.createElement("div");
  const railHeading = doc.createElement("h1");
  const railSummary = doc.createElement("p");
  railHeading.textContent = "A synthetic long book title in the compact header";
  railSummary.textContent = "Chapter 1 · 292 words";
  for (const leaf of [railHeading, railSummary]) {
    leaf.style.overflowX = "hidden";
    leaf.style.overflowY = "hidden";
    leaf.style.textOverflow = "ellipsis";
    leaf.style.whiteSpace = "nowrap";
  }
  titleGroup.append(railHeading, railSummary);
  const wideScrollHeights = new Set<number>();
  let foreignRect: DOMRect | null = null;
  const restore: Array<() => void> = [];
  function override(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
    const before = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, configurable: true });
    restore.push(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
  }
  const fixtureRect = (node: HTMLElement): DOMRect => {
    if (!node.isConnected || node === title && title.hidden || node === hamburger && hamburger.hidden) return new DOMRect(0, 0, 0, 0);
    if (compactRailWidth) {
      const width = compactRailWidth, height = width === 320 ? 568 : 852;
      if (node === doc.body || node === doc.documentElement || node === root || node === workspace) return new DOMRect(0, 0, width, height);
      if (node === header) return new DOMRect(0, 0, width, 56);
      if (node === back) return new DOMRect(12, 6, 44, 44);
      if (node === voiceRail) return new DOMRect(width - 164, 2, 100, 52);
      if (node === dictationTarget || node === mic) return new DOMRect(width - 164, 6, 44, 44);
      if (node === avatarSlot) return new DOMRect(width - 116, 2, 52, 52);
      if (node === main || node === outer) return new DOMRect(12, 56, width - 24, height - 56);
      if (node === railHeading) return new DOMRect(64, 6.375, overflowingHeading ? width - 168 : width - 240, 21.25);
      if (node === railSummary) return new DOMRect(64, 30, width - 240, 14);
      if (node === titleGroup) return new DOMRect(64, 6, width - 240, 40);
    }
    if (wideLandscape) {
      if (node === doc.body || node === doc.documentElement || node === root || node === workspace) return new DOMRect(0, 0, 844, 390);
      if (node === header) return new DOMRect(0, 0, 844, 56);
      if (node === back) return new DOMRect(0, 0, 600, 56);
      if (node === hamburger) return new DOMRect(604, 4, 44, 44);
      if (voiceRail.isConnected) {
        if (node === voiceRail) return new DOMRect(652, 2, 100, 52);
        if (node === dictationTarget || node === mic) return new DOMRect(652, 6, 44, 44);
        if (node === avatarSlot) return new DOMRect(700, 2, railClipped ? 40 : 52, 52);
      }
      if (node === main || node === outer) {
        // Removing the real mounted bottom launcher gives this same physical
        // scrollport 60px back. Model the layout transition, not a fixed box.
        const mountedPanel = container.querySelector<HTMLElement>('[data-testid="ambient-panel"]');
        const height = wideGutterClipped ? 40 : wideLauncherReflow && mountedPanel && !mountedPanel.hidden ? 270 : 330;
        if (wideLauncherReflow) wideScrollHeights.add(height);
        return new DOMRect(16, 56, 812, height);
      }
      if (node === editor || node === page) return new DOMRect(42, 56, 760, 900);
      if (node === meta) return new DOMRect(95, 64, 654, 44);
      if (node === counts) return new DOMRect(95, 79, 208, 14);
      if (node === actions || node === mic) return new DOMRect(705, 64, 44, 44);
      if (node === title) return new DOMRect(95, 112, 654, 44);
      // A model of actual full editable bounds, not a claim about the historical screenshot.
      if (node === body || node === inner || node === text) return new DOMRect(wideBodyExpanded ? 42 : 95, 168, wideBodyExpanded ? 760 : 654, 572);
    }
    if (shortLandscape) {
      if (node === doc.body || node === doc.documentElement || node === root || node === workspace) return new DOMRect(0, 0, 568, 320);
      if (node === header) return new DOMRect(0, 0, 568, overlappingHeader ? 84 : 56);
      if (node === back) return new DOMRect(0, 0, 400, 56);
      if (node === hamburger) return new DOMRect(404, 4, 44, 44);
      if (node === main || node === outer) return new DOMRect(12, 56, 544, 197);
      if (node === editor || node === page) return new DOMRect(12, 56, 544, 900);
      if (node === meta) return new DOMRect(48, 64, 472, 44);
      if (node === counts) return new DOMRect(48, 79, 137, 14);
      if (node === actions || node === mic) return new DOMRect(476, 64, 44, 44);
      if (node === title) return new DOMRect(48, shortTight ? 112 : 124, 472, 44);
      if (node === body || node === inner || node === text) return new DOMRect(48, shortTight ? 168 : 171, 472, 82);
    }
    if (node === doc.body || node === doc.documentElement || node === root || node === workspace) return new DOMRect(0, 0, 393, 852);
    if (node === header || node === back) return new DOMRect(0, 0, 393, 56);
    if (node === main || node === outer) return new DOMRect(12, 56, 369, shortClip ? 32 : 704);
    if (node === editor || node === page) return new DOMRect(12, 56, 369, 900);
    if (node === meta) return new DOMRect(33, 72, 326, 44);
    if (node === counts) return new DOMRect(33, 85, 208, 14);
    if (node === actions) return new DOMRect(occupied ? 244 : 315, 72, occupied ? 115 : 44, 44);
    if (node === mic) return new DOMRect(315, 72, 44, 44);
    if (node === replace && occupied) return new DOMRect(244, 72, 67, 44);
    if (node === title) return new DOMRect(33, 132, 326, 44);
    if (node === body || node === inner || node === text) return new DOMRect(33, 188, 326, 572);
    if (node === foreign && foreignRect) return foreignRect;
    if (node === checkedDialog || node === otherDialog) return dialogRect;
    if (node.getAttribute("data-testid") === "floating-voice-avatar-open") {
      const host = node.closest<HTMLElement>('[data-testid="floating-voice-avatar"]');
      if (host) {
        return new DOMRect(Number.parseFloat(host.style.left), Number.parseFloat(host.style.top),
          Number.parseFloat(host.style.width), Number.parseFloat(host.style.height));
      }
    }
    return new DOMRect(0, 0, 0, 0);
  };
  const contains = (node: HTMLElement, x: number, y: number) => {
    const box = fixtureRect(node);
    return box.width > 0 && box.height > 0 && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
  };
  const underlying = (x: number, y: number): HTMLElement | null => {
    if (foreignUnderlay && foreign.isConnected && contains(foreign, x, y)) return foreign;
    for (const node of [back, hamburger, replace, mic, avatarSlot, title, text, counts, actions, meta, page, outer, header]) {
      if (contains(node, x, y)) return node;
    }
    return null;
  };
  override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return fixtureRect(this); } });
  override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
    const box = fixtureRect(this); return box.width > 0 && box.height > 0 ? [box] : [];
  } });
  override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) { return fixtureRect(this).width; } });
  override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return fixtureRect(this).height; } });
  override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
  override(HTMLElement.prototype, "clientTop", { get: () => 0 });
  override(Range.prototype, "getClientRects", { value: function(this: Range) {
    // The exact existing metadata text node is protected as a visible text fragment,
    // irrespective of the longer flex wrapper's empty space.
    const parent = this.startContainer.parentElement;
    if (parent === railHeading || parent === railSummary) {
      // Model actual Range geometry extending past the true overflow-hidden title
      // leaf, not an invented overlap waiver at the avatar slot.
      return [new DOMRect(64, parent === railHeading ? 6.375 : 30, 308.453125, 14)];
    }
    return parent === counts ? [fixtureRect(counts)] : [];
  } });
  override(doc, "elementsFromPoint", { value: (x: number, y: number) => {
    const avatar = doc.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
    const bottom = underlying(x, y);
    return [avatar && contains(avatar, x, y) ? avatar : null, bottom].filter(Boolean);
  } });
  override(doc, "elementFromPoint", { value: (x: number, y: number) => {
    const avatar = doc.querySelector<HTMLElement>('[data-testid="floating-voice-avatar-open"]');
    return avatar && contains(avatar, x, y) ? avatar : underlying(x, y);
  } });
  override(window, "innerWidth", { value: 393 });
  override(window, "innerHeight", { value: 852 });
  override(window, "visualViewport", { value: { width: 393, height: 852, scale: 1, offsetLeft: 0, offsetTop: 0,
    addEventListener: () => {}, removeEventListener: () => {} } });
  const originalMedia = window.matchMedia.bind(window);
  override(window, "matchMedia", { value: (query: string) => query.includes("max-width: 999px")
    ? { matches: shortLandscape || wideLandscape, media: query }
    : query.includes("min-width: 700px") ? { matches: wideLandscape, media: query } : originalMedia(query) });
  const resizeObservers: Array<{ targets: Set<Element>; notify: () => void }> = [];
  override(window, "ResizeObserver", { value: class {
    readonly targets = new Set<Element>();
    constructor(notify: () => void) { resizeObservers.push({ targets: this.targets, notify }); }
    observe(node: Element) { this.targets.add(node); }
    unobserve(node: Element) { this.targets.delete(node); }
    disconnect() { this.targets.clear(); }
  } });
  override(window.studio, "platform", { value: "darwin", writable: true });
  let unmount: (() => void) | undefined;
  try {
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    window.studio.platform = "web";
    // Same actual physical workspace at a short landscape size, with a legal header slot.
    // The detached pre-title slot must win, using the wider measured token; no text or mic
    // is moved and a blocked detached slot retains the independently checked header fallback.
    shortLandscape = true;
    hamburger.hidden = false;
    override(window, "innerWidth", { value: 568 });
    override(window, "innerHeight", { value: 320 });
    override(window, "visualViewport", { value: { width: 568, height: 320, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} } });
    const detached = measureAmbientIdleAvatar(container, null);
    if (!detached) throw new Error("Expected checked short landscape detached candidate");
    expect(detached.region === meta).toBe(true);
    const detachedBox = detached.placement.rect;
    expect(detachedBox.width).toBe(44);
    expect(detachedBox.height).toBe(44);
    expect(detachedBox.y >= fixtureRect(header).bottom + 8).toBe(true);
    expect(detachedBox.y + detachedBox.height <= fixtureRect(title).top - 8).toBe(true);
    expect(detachedBox.x >= fixtureRect(counts).right + 8).toBe(true);
    expect(detachedBox.x + detachedBox.width <= fixtureRect(mic).left - 8).toBe(true);
    // An offset/overlapping header can leave the same text/control gap but does not
    // establish the requested visual separation from the entire physical header.
    overlappingHeader = true;
    expect(measureAmbientIdleAvatar(container, null)?.region === header).toBe(true);
    overlappingHeader = false;
    foreignRect = new DOMRect(185, 56, 291, 68);
    foreignUnderlay = true;
    meta.append(foreign);
    const fallback = measureAmbientIdleAvatar(container, null);
    expect(fallback?.region === header).toBe(true);
    foreignUnderlay = false;
    foreign.remove();
    foreignRect = null;
    // Actual 44+8+8 cannot fit in a 56px pre-title band or 36px side margins.
    shortTight = true;
    const tight = measureAmbientIdleAvatar(container, null);
    expect(tight?.regionKind).toBe("header");
    expect(tight?.sourceNodes.includes(body)).toBe(true);
    expect(tight?.sourceNodes.includes(outer)).toBe(true);
    shortTight = false;
    shortLandscape = false;
    wideLandscape = true;
    override(window, "innerWidth", { value: 844 });
    override(window, "innerHeight", { value: 390 });
    override(window, "visualViewport", { value: { width: 844, height: 390, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} } });
    const wide = measureAmbientIdleAvatar(container, null);
    if (!wide) throw new Error("Expected a checked synthetic 844 side gutter");
    expect(wide.regionKind).toBe("detached-gutter");
    expect(wide.region === outer).toBe(true);
    expect(wide.placement.rect.width).toBe(44);
    expect(wide.placement.rect.height).toBe(44);
    expect(wide.placement.safeRect.height).toBe(44);
    expect(wide.placement.rect.y >= fixtureRect(header).bottom + 8).toBe(true);
    expect(wide.placement.rect.x >= fixtureRect(body).right + 8).toBe(true);
    expect(wide.placement.rect.x + 44 <= fixtureRect(outer).right - 8).toBe(true);
    expect(wide.sourceNodes.includes(hamburger) && wide.sourceNodes.includes(inner) && wide.sourceNodes.includes(text)).toBe(true);
    // Individual CSS transforms can leave computed transform="none" while changing
    // the actual mapping of client geometry. Never qualify that clipping ancestor.
    for (const [property, value] of [["scale", "0.9"], ["rotate", "5deg"], ["translate", "1px"]] as const) {
      outer.style.setProperty(property, value);
      expect(window.getComputedStyle(outer).getPropertyValue(property)).toBe(value);
      expect(measureAmbientIdleAvatar(container, null)?.regionKind).toBe("header");
      outer.style.removeProperty(property);
      expect(measureAmbientIdleAvatar(container, null)?.regionKind).toBe("detached-gutter");
    }
    // A clipped real scrollport cannot license the preferred 60px band or the full gutter.
    wideGutterClipped = true;
    expect(measureAmbientIdleAvatar(container, null)?.regionKind).toBe("header");
    wideGutterClipped = false;
    expect(measureAmbientIdleAvatar(container, null)?.regionKind).toBe("detached-gutter");
    // A presentation-hidden title is not needed for a side gutter; the whole actual
    // native body, scroller and metadata remain protected. This is not focus-mode integration.
    title.hidden = true;
    title.style.display = "none";
    expect(measureAmbientIdleAvatar(container, null)?.regionKind).toBe("detached-gutter");
    title.hidden = false;
    title.style.removeProperty("display");
    // A newly occupied real right gutter must not be covered; the opposite slot is
    // eligible only because its whole physical editor/client clearance remains measured.
    foreignRect = new DOMRect(749, 56, 79, 330);
    foreignUnderlay = true;
    doc.body.append(foreign);
    const shifted = measureAmbientIdleAvatar(container, null);
    expect(shifted?.regionKind).toBe("detached-gutter");
    expect(shifted !== null && shifted.placement.rect.x + 44 <= fixtureRect(body).left - 8).toBe(true);
    foreignUnderlay = false;
    foreign.remove();
    foreignRect = null;
    wideBodyExpanded = true;
    expect(measureAmbientIdleAvatar(container, null)?.regionKind).toBe("header");
    wideBodyExpanded = false;
    // Actual Workspace rail markers replace the old detached search, even though a
    // measured manuscript gutter is still available. Keep the physical mic native.
    // Mirror the actual Workspace native header, including its programmatic
    // focus-return tabindex; the old synthetic fixture omitted this attribute.
    header.tabIndex = -1;
    header.append(voiceRail);
    dictationTarget.append(mic);
    mic.setAttribute("aria-label", "Start dictation");
    const topLine = measureAmbientIdleAvatar(container, null);
    expect(topLine?.region === avatarSlot).toBe(true);
    expect(topLine?.placement.rect).toEqual({ x: 704, y: 6, width: 44, height: 44 });
    expect(topLine?.sourceNodes.includes(mic)).toBe(true);
    const falseEmptyCard = doc.createElement("div");
    falseEmptyCard.className = "workspace-empty-book";
    const falseEmptyAdd = doc.createElement("button");
    falseEmptyAdd.type = "button";
    falseEmptyAdd.dataset.testid = "workspace-empty-add-chapter";
    falseEmptyCard.append(falseEmptyAdd);
    outer.append(falseEmptyCard);
    mic.remove();
    const falseEmptyOwner = {};
    // Even a positive synthetic empty receipt and fake Add cannot waive the actual existing manuscript.
    expect(measureAmbientIdleAvatar(container, null, undefined, () => falseEmptyOwner)).toBeNull();
    falseEmptyCard.remove();
    dictationTarget.append(mic);
    expect(measureAmbientIdleAvatar(container, null)?.region === avatarSlot).toBe(true);
    header.focus();
    expect(doc.activeElement === header).toBe(true);
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    header.blur();
    expect(measureAmbientIdleAvatar(container, null)?.region === avatarSlot).toBe(true);
    header.tabIndex = 0;
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    header.tabIndex = -1;
    header.setAttribute("role", "button");
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    header.removeAttribute("role");
    expect(measureAmbientIdleAvatar(container, null)?.region === avatarSlot).toBe(true);
    // A tiny foreign fixed control overlaps the avatar corner, but not its five
    // center/cardinal samples. Full protected-rectangle collection must refuse it.
    foreignRect = new DOMRect(704, 6, 8, 8);
    foreignUnderlay = true;
    doc.body.append(foreign);
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    foreignUnderlay = false;
    foreign.remove();
    foreignRect = null;
    expect(measureAmbientIdleAvatar(container, null)?.region === avatarSlot).toBe(true);
    railClipped = true;
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    railClipped = false;
    mic.setAttribute("aria-disabled", "true");
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    mic.removeAttribute("aria-disabled");
    expect(measureAmbientIdleAvatar(container, null)?.region === avatarSlot).toBe(true);
    // Actual M118 compact proportions: a truncated plain title and metadata
    // leaf have a narrow physical border box while Range text extends into the
    // reserved rail. The full native controls and slot remain unchanged.
    header.insertBefore(titleGroup, voiceRail);
    wideLandscape = false;
    hamburger.hidden = true;
    for (const width of [320, 393]) {
      compactRailWidth = width;
      const height = width === 320 ? 568 : 852;
      override(window, "innerWidth", { value: width });
      override(window, "innerHeight", { value: height });
      override(window, "visualViewport", { value: { width, height, scale: 1, offsetLeft: 0, offsetTop: 0,
        addEventListener: () => {}, removeEventListener: () => {} } });
      const range = doc.createRange();
      range.selectNodeContents(railHeading.firstChild!);
      expect(range.getClientRects()[0]!.right > fixtureRect(avatarSlot).left).toBe(true);
      expect(fixtureRect(railHeading).right < fixtureRect(mic).left).toBe(true);
      const clippedTitle = measureAmbientIdleAvatar(container, null);
      expect(clippedTitle?.region === avatarSlot).toBe(true);
      expect(clippedTitle?.placement.rect).toEqual({ x: width - 112, y: 6, width: 44, height: 44 });
      // If the actual full title box reaches the slot, remain conservative.
      overflowingHeading = true;
      expect(measureAmbientIdleAvatar(container, null)).toBeNull();
      overflowingHeading = false;
      // No clipping proof, or an unsupported transformed/masked ancestor,
      // must retain the raw overlapping fragment and refuse the slot.
      railHeading.style.overflowX = "visible";
      expect(measureAmbientIdleAvatar(container, null)).toBeNull();
      railHeading.style.overflowX = "hidden";
      for (const [property, value] of [["scale", "0.9"], ["clip-path", "inset(1px)"], ["mask-image", "linear-gradient(black, transparent)"]] as const) {
        titleGroup.style.setProperty(property, value);
        expect(window.getComputedStyle(titleGroup).getPropertyValue(property)).toBe(value);
        expect(measureAmbientIdleAvatar(container, null)).toBeNull();
        titleGroup.style.removeProperty(property);
      }
      expect(measureAmbientIdleAvatar(container, null)?.region === avatarSlot).toBe(true);
    }
    compactRailWidth = 0;
    titleGroup.remove();
    mic.removeAttribute("aria-label");
    actions.append(mic);
    voiceRail.remove();
    header.removeAttribute("tabindex");
    wideLandscape = false;
    hamburger.hidden = true;
    override(window, "innerWidth", { value: 393 });
    override(window, "innerHeight", { value: 852 });
    override(window, "visualViewport", { value: { width: 393, height: 852, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} } });

    // Use the actual hook and indicator to insert the real DOM obstacle on the first
    // portal ref commit, before the candidate's first hidden-launcher acknowledgement.
    // A connected, hittable candidate is not the previous committed hidden receipt.
    let pendingPortalMounted = false;
    let pendingWasHidden = false;
    const pendingTransitions: MutationRecord[] = [];
    const pendingMonitor = new window.MutationObserver(records => { pendingTransitions.push(...records); });
    const readCurrentDialog = () => currentDialog;
    const observeAnchor = (element: HTMLElement) => pendingMonitor.observe(element, {
      attributes: true, attributeOldValue: true, attributeFilter: ["hidden"]
    });
    const onPortalMounted = (anchor: HTMLElement | null) => {
      if (pendingPortalMounted) return;
      pendingPortalMounted = true;
      // Only the exact boolean false proves the ordinary launcher was not hidden.
      pendingWasHidden = anchor?.hidden !== false;
      currentDialog = checkedDialog;
      doc.body.append(checkedDialog);
    };
    const pendingContainer = doc.createElement("div");
    workspace.append(pendingContainer);
    const pendingView = testing.render(React.createElement(PendingAvatarHarness, {
      readCurrentDialog, observeAnchor, onPortalMounted
    }), { container: pendingContainer });
    try {
      await testing.waitFor(() => {
        expect(pendingPortalMounted).toBe(true);
        expect(pendingWasHidden).toBe(false);
        expect(testing.within(doc.body).queryByTestId("floating-voice-avatar-open") === null).toBe(true);
        expect(pendingView.getByTestId("pending-avatar-anchor").hasAttribute("hidden")).toBe(false);
      });
      pendingTransitions.push(...pendingMonitor.takeRecords());
      expect(pendingTransitions).toHaveLength(0);
    } finally {
      pendingMonitor.disconnect();
      pendingView.unmount();
      pendingContainer.remove();
      currentDialog = null;
      checkedDialog.remove();
    }

    const measured = measureAmbientIdleAvatar(container, null);
    if (!measured) throw new Error("Expected checked compact metadata whitespace");
    expect(measured.header === header && measured.region === meta).toBe(true);
    expect(measured.sourceNodes.includes(outer) && measured.sourceNodes.includes(inner) &&
      measured.sourceNodes.includes(title) && measured.sourceNodes.includes(text)).toBe(true);
    const candidate = measured.placement.rect;
    expect(candidate.width).toBe(44);
    expect(candidate.height).toBe(44);
    expect(candidate.y + candidate.height <= fixtureRect(title).top - 4).toBe(true);
    expect(candidate.x >= fixtureRect(counts).right + 4).toBe(true);
    expect(candidate.x + candidate.width <= fixtureRect(mic).left - 4).toBe(true);

    const view = testing.render(React.createElement(AmbientPanel, {
      bookId: BOOK, chapterId: "ch_amb00000001", chapterTitle: "The Light", chapterContent: "The ferry crossed.",
      readCheckedLandscapeMenu: () => currentDialog,
      onNextChapter: () => {}, onNotice: mock(() => {})
    }), { container });
    unmount = () => view.unmount();
    const all = testing.within(doc.body), panel = all.getByTestId("ambient-panel");
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));
    const portal = all.getByTestId("ambient-idle-avatar-portal");
    const button = all.getByTestId("floating-voice-avatar-open");
    expect(panel.hasAttribute("hidden")).toBe(true);
    expect(verifyAmbientIdleAvatarPaint(portal, measured) === button).toBe(true);
    expect(portal.parentElement === doc.body).toBe(true);
    expect(started).toEqual([]); expect(spoken).toEqual([]); expect(FakeRecorder.instances).toEqual([]);

    // Resize the same mounted owner into a measured wide gutter. Then intrinsically
    // widen its actual editable surface: the fallback must be remeasured, not inferred.
    wideLauncherReflow = true;
    wideLandscape = true;
    hamburger.hidden = false;
    override(window, "innerWidth", { value: 844 });
    override(window, "innerHeight", { value: 390 });
    override(window, "visualViewport", { value: { width: 844, height: 390, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} } });
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => {
      const current = all.getByTestId("floating-voice-avatar-open");
      const currentPortal = all.getByTestId("ambient-idle-avatar-portal");
      const checked = measureAmbientIdleAvatar(container, currentPortal);
      expect(checked?.regionKind).toBe("detached-gutter");
      expect(checked !== null && verifyAmbientIdleAvatarPaint(currentPortal, checked) === current).toBe(true);
      expect(panel.hidden === true && all.getByTestId("ambient-panel") === panel).toBe(true);
    });
    expect([...wideScrollHeights].sort((a, b) => a - b)).toEqual([270, 330]);
    const gutterObserver = resizeObservers.find(({ targets }) => targets.has(body) && targets.has(inner) && targets.has(outer));
    if (!gutterObserver) throw new Error("Expected exact physical gutter dependencies");
    wideBodyExpanded = true;
    await testing.act(async () => {
      gutterObserver.notify();
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    });
    await testing.waitFor(() => {
      const current = all.getByTestId("floating-voice-avatar-open");
      const currentPortal = all.getByTestId("ambient-idle-avatar-portal");
      const checked = measureAmbientIdleAvatar(container, currentPortal);
      expect(checked?.regionKind).toBe("header");
      expect(checked !== null && verifyAmbientIdleAvatarPaint(currentPortal, checked) === current).toBe(true);
      expect(panel.hidden === true && all.getByTestId("ambient-panel") === panel).toBe(true);
    });
    wideBodyExpanded = false;
    await testing.act(async () => {
      gutterObserver.notify();
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    });
    await testing.waitFor(() => {
      const current = all.getByTestId("floating-voice-avatar-open");
      const currentPortal = all.getByTestId("ambient-idle-avatar-portal");
      const checked = measureAmbientIdleAvatar(container, currentPortal);
      expect(checked?.regionKind).toBe("detached-gutter");
      expect(checked !== null && verifyAmbientIdleAvatarPaint(currentPortal, checked) === current).toBe(true);
    });
    wideLandscape = false;
    hamburger.hidden = true;
    override(window, "innerWidth", { value: 393 });
    override(window, "innerHeight", { value: 852 });
    override(window, "visualViewport", { value: { width: 393, height: 852, scale: 1, offsetLeft: 0, offsetTop: 0,
      addEventListener: () => {}, removeEventListener: () => {} } });
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => {
      const current = all.getByTestId("floating-voice-avatar-open");
      const currentPortal = all.getByTestId("ambient-idle-avatar-portal");
      const checked = measureAmbientIdleAvatar(container, currentPortal);
      expect(checked?.regionKind).toBe("compact-meta");
      expect(checked !== null && verifyAmbientIdleAvatarPaint(currentPortal, checked) === current).toBe(true);
    });
    // Continue the original same-portal owner checks using the currently painted handles.
    expect(all.getByTestId("ambient-idle-avatar-portal") === portal).toBe(true);
    expect(all.getByTestId("floating-voice-avatar-open") === button).toBe(true);
    expect(started).toEqual([]); expect(spoken).toEqual([]); expect(FakeRecorder.instances).toEqual([]);

    // The actual mounted Ambient owner retains only the same exposed avatar when its
    // parent supplies the exact current nonmodal navigation node. This is a synthetic
    // geometry/owner fixture, not a browser drawer or host admission receipt.
    const dialogTransitions: MutationRecord[] = [];
    const dialogMonitor = new window.MutationObserver(records => { dialogTransitions.push(...records); });
    dialogMonitor.observe(panel, { attributes: true, attributeOldValue: true,
      attributeFilter: ["hidden", "data-ambient-presentation"] });
    try {
      currentDialog = checkedDialog;
      doc.body.append(checkedDialog);
      const retained = measureAmbientIdleAvatar(container, portal, () => currentDialog);
      if (!retained) throw new Error("Expected current checked drawer disjoint from painted avatar");
      expect(retained.checkedMenu === checkedDialog).toBe(true);
      expect(verifyAmbientIdleAvatarPaint(portal, retained) === button).toBe(true);
      expect(measureAmbientIdleAvatar(container, portal)).toBeNull();
      expect(measureAmbientIdleAvatar(container, null, () => currentDialog)).toBeNull();
      expect(measureAmbientIdleAvatar(container, portal, () => otherDialog)).toBeNull();
      checkedDialog.setAttribute("aria-modal", "true");
      expect(measureAmbientIdleAvatar(container, portal, () => currentDialog)).toBeNull();
      checkedDialog.removeAttribute("aria-modal");
      doc.body.append(otherDialog);
      expect(measureAmbientIdleAvatar(container, portal, () => currentDialog)).toBeNull();
      otherDialog.remove();
      const actual = fixtureRect(button);
      const priorDialogRect = dialogRect;
      // Real rectangle-only edge overlap is a refusal even though the modeled cardinal hits still see the avatar.
      dialogRect = new DOMRect(actual.x + actual.width - 2, actual.y + actual.height - 2, 24, 24);
      expect(measureAmbientIdleAvatar(container, portal, () => currentDialog)).toBeNull();
      dialogRect = priorDialogRect;
      await testing.act(async () => {
        window.dispatchEvent(new Event("resize"));
        await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      });
      expect(all.getByTestId("floating-voice-avatar-open") === button).toBe(true);
      expect(panel.hasAttribute("hidden")).toBe(true);
      expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar");
      dialogTransitions.push(...dialogMonitor.takeRecords());
      expect(dialogTransitions).toHaveLength(0);
    } finally {
      dialogMonitor.disconnect();
      currentDialog = null;
      checkedDialog.remove();
      otherDialog.remove();
    }

    // A newly visible control wholly inside already-protected metadata changes the
    // complete obstacle signature, but not the exact checked 44px slot. The actual
    // mounted owner must remain painted without even a transient in-flow launcher.
    const prior = measureAmbientIdleAvatar(container, portal);
    if (!prior) throw new Error("Expected current checked geometry before benign change");
    foreignRect = new DOMRect(40, 88, 8, 8);
    foreignUnderlay = true;
    const transitions: MutationRecord[] = [];
    const monitor = new window.MutationObserver(records => { transitions.push(...records); });
    monitor.observe(panel, { attributes: true, attributeOldValue: true,
      attributeFilter: ["hidden", "data-ambient-presentation"] });
    try {
      meta.append(foreign);
      const refreshed = measureAmbientIdleAvatar(container, portal);
      if (!refreshed) throw new Error("Benign protected fragment must not occupy the checked slot");
      expect(refreshed.signature === prior.signature).toBe(false);
      expect(JSON.stringify(refreshed.placement)).toBe(JSON.stringify(prior.placement));
      expect(verifyAmbientIdleAvatarPaint(portal, refreshed) === button).toBe(true);
      await testing.act(async () => {
        window.dispatchEvent(new Event("resize"));
        await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      });
      expect(all.getByTestId("floating-voice-avatar-open") === button).toBe(true);
      expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar");
      expect(panel.hasAttribute("hidden")).toBe(true);
      transitions.push(...monitor.takeRecords());
      expect(transitions).toHaveLength(0);
      expect(all.getByTestId("floating-voice-avatar-open") === button).toBe(true);
      expect(all.getByTestId("ambient-panel") === panel).toBe(true);
    } finally { monitor.disconnect(); }

    // A new descendant that was harmless at the prior size must actually be observed.
    // Model only its intrinsic resize, without a DOM mutation, parent resize or window event.
    const childObserver = resizeObservers.find(({ targets }) => targets.has(meta) && targets.has(foreign));
    if (!childObserver) throw new Error("Retained same-slot geometry did not observe the new metadata control");
    foreignRect = fixtureRect(button);
    await testing.act(async () => {
      childObserver.notify();
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(all.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(panel.hasAttribute("hidden")).toBe(false);
    foreignUnderlay = false;
    foreign.remove();
    foreignRect = null;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));

    // The armed replacement control occupies the real remaining gap. No collapsed avatar
    // may appear over it, title input, or prose; without a checked More owner keep local access.
    occupied = true;
    replace.hidden = false;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(all.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();

    occupied = false;
    replace.hidden = true;
    shortClip = true;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    shortClip = false;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));

    // A small actual foreign control intersects only the avatar corner; none of the five
    // center/cardinal samples would detect it. Its full physical rect must be protected.
    const beforeCorner = fixtureRect(all.getByTestId("floating-voice-avatar-open"));
    foreignRect = new DOMRect(beforeCorner.x, beforeCorner.y, 8, 8);
    foreignUnderlay = true;
    doc.body.append(foreign);
    const cx = beforeCorner.x + beforeCorner.width / 2, cy = beforeCorner.y + beforeCorner.height / 2;
    const cardinal: ReadonlyArray<readonly [number, number]> = [[cx, cy], [beforeCorner.x + 2, cy], [beforeCorner.right - 2, cy],
      [cx, beforeCorner.y + 2], [cx, beforeCorner.bottom - 2]];
    expect(cardinal.every(([x, y]) => !contains(foreign, x, y))).toBe(true);
    const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const cornerMeasured = measureAmbientIdleAvatar(container, all.getByTestId("ambient-idle-avatar-portal"));
    if (cornerMeasured) {
      const rect = cornerMeasured.placement.rect;
      expect(overlaps(new DOMRect(rect.x, rect.y, rect.width, rect.height), fixtureRect(foreign))).toBe(false);
    }
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => {
      const current = all.queryByTestId("floating-voice-avatar-open");
      if (!cornerMeasured) {
        expect(current === null && panel.getAttribute("data-ambient-presentation") === "launcher").toBe(true);
        return;
      }
      if (!current) throw new Error("Expected actual safe corner-repositioned avatar");
      expect(overlaps(fixtureRect(current), fixtureRect(foreign))).toBe(false);
      expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar");
      const checked = measureAmbientIdleAvatar(container, all.getByTestId("ambient-idle-avatar-portal"));
      expect(checked !== null && verifyAmbientIdleAvatarPaint(all.getByTestId("ambient-idle-avatar-portal"), checked) === current).toBe(true);
    });
    foreignUnderlay = false;
    foreign.remove();
    foreignRect = null;
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));

    // Losing the exact current nonmodal receipt does not keep an avatar hidden under
    // an unknown presentation. The mounted local launcher must become reachable again.
    currentDialog = null;
    doc.body.append(checkedDialog);
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(all.queryByTestId("floating-voice-avatar-open") === null).toBe(true);
    expect(panel.hasAttribute("hidden")).toBe(false);
    checkedDialog.remove();
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("floating-avatar"));

    // Actual new full underlay cannot be masked by the old fixed portal on remeasurement.
    // Freeze its physical bounds; the obstacle does not follow a repositioned avatar.
    foreignRect = fixtureRect(all.getByTestId("floating-voice-avatar-open"));
    foreignUnderlay = true;
    doc.body.append(foreign);
    await testing.act(async () => { window.dispatchEvent(new Event("resize")); });
    await testing.waitFor(() => expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher"));
    expect(all.queryByTestId("floating-voice-avatar-open")).toBeNull();
    expect(measureAmbientIdleAvatar(container, null)).toBeNull();
    expect(all.getByTestId("ambient-panel") === panel).toBe(true);
    expect(started).toEqual([]); expect(spoken).toEqual([]); expect(FakeRecorder.instances).toEqual([]);
  } finally {
    unmount?.();
    foreign.remove();
    checkedDialog.remove();
    otherDialog.remove();
    root.remove();
    for (const reset of restore.reverse()) reset();
  }
});
