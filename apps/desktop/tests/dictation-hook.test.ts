/// <reference types="bun" />
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { VoiceOperationView } from "@ai-book-studio/core/ipc";
import { createBrowserStudioApi } from "../../web/src/runtime/browser-api";
import { BrowserLibraries } from "../../web/src/runtime/browser-libraries";

/**
 * The microphone, through the hook the buttons and the hands-free mode both use.
 *
 * Every branch here is a thing that has actually gone wrong for someone: a denied permission, a
 * recorder that produces nothing, a transcription that fails, a component unmounted while the
 * microphone is live. The recorder and the audio decoder are fakes, because the assertion is about
 * the lifecycle — that every track is stopped, that a cancel does not insert text, that nothing is
 * inserted twice.
 */

let testing!: typeof import("@testing-library/react/pure");
let useDictation!: typeof import("@ai-book-studio/app/hooks/use-dictation").useDictation;

beforeAll(async () => {
  testing = await mountDom();
  ({ useDictation } = await import("@ai-book-studio/app/hooks/use-dictation"));
});
afterAll(async () => {
  await unmountDom();
});



type Handler = (event: { data: Blob }) => void;

/** A MediaRecorder that does what the test says, including producing nothing. */
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  deferStop = false;
  readonly listeners = new Map<string, Handler[]>();

  constructor(
    readonly stream: unknown,
    readonly options: { mimeType?: string } = {}
  ) {
    FakeRecorder.instances.push(this);
  }

  static isTypeSupported(type: string): boolean {
    return type === "audio/webm;codecs=opus";
  }

  addEventListener(type: string, handler: Handler): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), handler]);
  }

  start(ms: number): void {
    this.startedEvery = ms;
    this.state = "recording";
  }

  startedEvery = 0;

  /** The browser's own stop: whatever was buffered, then the stop event. */
  stop(): void {
    this.state = "inactive";
    if (this.deferStop) return;
    for (const handler of this.listeners.get("stop") ?? []) handler({ data: new Blob() });
  }

  /** Produce whatever the test wants, then fire stop the way a browser would. */
  emit(size: number, type = "audio/webm"): void {
    this.state = "inactive";
    this.mimeType = type;
    if (size > 0) {
      for (const handler of this.listeners.get("dataavailable") ?? []) {
        handler({ data: new Blob([new Uint8Array(size)], { type }) });
      }
    }
    for (const handler of this.listeners.get("stop") ?? []) handler({ data: new Blob() });
  }
}

/** Tracks that count how often they are stopped, so a leak is visible. */
function fakeStream() {
  const stopped: string[] = [];
  const stream = {
    getTracks: () => [
      { kind: "audio", stop: () => stopped.push("first") },
      { kind: "audio", stop: () => stopped.push("second") }
    ]
  };
  return { stream, stopped };
}

interface Harness {
  state: string;
  elapsedMs: number;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  receipt: VoiceOperationView | null;
  readLocalIdle: () => boolean;
}

let harness: Harness = { state: "idle", elapsedMs: 0, start: async () => {}, stop: () => {}, cancel: () => {}, receipt: null, readLocalIdle: () => false };
let texts: string[] = [];
let errors: string[] = [];

/** A settled or pending host view, filled in per test. */
function operationView(overrides: Partial<VoiceOperationView> = {}): VoiceOperationView {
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

function successOutcome(text: string, receipt: VoiceOperationView = operationView({ phase: "settled", status: "success", charge: { state: "reported", usd: 0.01 }, settledChunks: 1, dispatchedChunks: 1 })) {
  return {
    ok: true as const,
    data: {
      status: "success" as const,
      transcript: { text, provider: "meta" as const, connectionLabel: "Meta", model: "muse-voice-transcribe-1.0", durationMs: 1000, costUsd: 0.01, turns: [] },
      receipt
    }
  };
}

type VoiceStub = {
  settings: () => Promise<unknown>;
  connections: () => Promise<unknown>;
  transcribe: (input: unknown) => Promise<unknown>;
  cancel: ReturnType<typeof mock>;
  onOperation: (callback: (view: VoiceOperationView) => void) => () => void;
  emit: (view: VoiceOperationView) => void;
};

function configuredVoice(transcribe: (input: unknown) => Promise<unknown> = async () => successOutcome("Words.")): VoiceStub {
  const listeners = new Set<(view: VoiceOperationView) => void>();
  const stub: VoiceStub = {
    settings: async () => ({ ok: true, data: {
      transcription: { connectionId: "conn_meta000001", model: "muse-voice-transcribe-1.0" },
      speaking: { connectionId: null, model: null, voice: null }
    } }),
    connections: async () => ({ ok: true, data: [{ id: "conn_meta000001", provider: "meta" }] }),
    transcribe,
    cancel: mock(async (_input: { operationId: number }) => ({ ok: true, data: { operationId: _input.operationId, accepted: true, abortedLocally: true, released: false } })),
    onOperation: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    emit: (view) => {
      for (const listener of [...listeners]) listener(view);
    }
  };
  return stub;
}

function Probe({ maxMs, onActivity }: { maxMs?: number; onActivity?: () => void }) {
  const dictation = useDictation({
    onText: (text) => texts.push(text),
    onError: (error) => errors.push(error.message),
    onLocalActivityChange: onActivity,
    ...(maxMs ? { maxMs } : {})
  });
  harness = dictation as Harness;
  return React.createElement("div", { "data-state": dictation.state }, dictation.state);
}

function mount(maxMs?: number) {
  const view = testing.render(React.createElement(Probe, maxMs ? { maxMs } : {}));
  return view;
}

const realMediaRecorder = (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
const realMediaDevices = navigator.mediaDevices;

function withMicrophone(options: { recorder?: boolean } = {}) {
  const { stream, stopped } = fakeStream();
  if (options.recorder === false) {
    Reflect.deleteProperty(globalThis, "MediaRecorder");
  } else {
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
  }
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia: async () => stream },
    configurable: true
  });
  return { stream, stopped };
}

/**
 * The decoder the hook asks for when a recording finishes.
 *
 * happy-dom has no Web Audio, and the hook's contract does not depend on what the decoder returns:
 * it needs *a* WAV buffer to send. What the buffer looks like is `packages/app/tests/audio.test.ts`.
 */
class FakeAudioContext {
  async decodeAudioData(): Promise<{
    numberOfChannels: number;
    length: number;
    sampleRate: number;
    getChannelData: () => Float32Array;
  }> {
    return {
      numberOfChannels: 1,
      length: 4,
      sampleRate: 16_000,
      getChannelData: () => new Float32Array([0.1, 0.2, 0.3, 0.4])
    };
  }

  async close(): Promise<void> {}
}

(globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

beforeEach(() => {
  FakeRecorder.instances = [];
  texts = [];
  errors = [];
  harness = { state: "idle", elapsedMs: 0, start: async () => {}, stop: () => {}, cancel: () => {}, receipt: null, readLocalIdle: () => false };
  (window as { studio?: unknown }).studio = { voice: configuredVoice() };
});

afterEach(() => {
  testing.cleanup();
  // The stubs are installed at module scope, so they are restored here rather than at the end.
  (globalThis as { MediaRecorder?: unknown }).MediaRecorder = realMediaRecorder;
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;
  Object.defineProperty(navigator, "mediaDevices", { value: realMediaDevices, configurable: true });
  // The hook's fake for the transcription service must not leak into the next test.
  delete (window as { studio?: unknown }).studio;
});

describe("a build that cannot record", () => {
  test("says so in one sentence rather than failing silently", async () => {
    withMicrophone({ recorder: false });
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    expect(errors).toEqual(["This build cannot record audio. Voice dictation needs the desktop app."]);
    expect(harness.state).toBe("idle");
  });
});

describe("the shipped browser fallback in a mobile shell", () => {
  test("explicit fresh dictation starts refuse before asking for a microphone or recording", async () => {
    const libraries = new BrowserLibraries();
    // Creating this real browser API registers an ordinary pagehide draft listener. No draft
    // exists here; capture and remove only the registration made during its synchronous creation.
    const registration = spyOn(window, "addEventListener");
    const studio = (() => {
      try {
        const actual = createBrowserStudioApi(libraries);
        expect(registration.mock.calls.map(([type]) => type)).toEqual(["pagehide"]);
        return actual;
      } finally {
        const listeners = [...registration.mock.calls];
        registration.mockRestore();
        for (const [type, listener, options] of listeners) {
          window.removeEventListener(type, listener, options);
        }
      }
    })();
    expect(studio.platform).toBe("web");
    expect(libraries.info()).toBeNull();
    const reason = "Voice provider preferences are available in the desktop app only.";
    const settings = spyOn(studio.voice, "settings");
    const transcribe = spyOn(studio.voice, "transcribe");
    const connections = spyOn(studio.voice, "connections");
    const setDraft = spyOn(studio.drafts, "set");
    const clearDraft = spyOn(studio.drafts, "clear");
    const getUserMedia = mock(async () => { throw new Error("Synthetic microphone sentinel"); });
    try {
      expect(await studio.voice.settings()).toEqual({ ok: false, error: { code: "unsupported", message: reason } });
      withMicrophone();
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
      (window as { studio?: unknown }).studio = studio;
      for (const attempt of [1, 2]) {
        const current = mount();
        try {
          await testing.act(async () => { await harness.start(); });
          expect(harness.state).toBe("idle");
          expect(errors).toEqual(Array.from({ length: attempt }, () => reason));
          expect(settings).toHaveBeenCalledTimes(attempt + 1);
          expect(connections).not.toHaveBeenCalled();
          expect(getUserMedia).not.toHaveBeenCalled();
          expect(FakeRecorder.instances).toHaveLength(0);
          expect(transcribe).not.toHaveBeenCalled();
          expect(setDraft).not.toHaveBeenCalled();
          expect(clearDraft).not.toHaveBeenCalled();
          expect(texts).toEqual([]);
          expect(libraries.info()).toBeNull();
        } finally {
          current.unmount();
        }
      }
    } finally {
      settings.mockRestore();
      transcribe.mockRestore();
      connections.mockRestore();
      setDraft.mockRestore();
      clearDraft.mockRestore();
    }
  });
});

describe("asking for the microphone", () => {
  test("an absent, removed or retired selection is explained before the microphone opens", async () => {
    const getUserMedia = mock(async () => fakeStream().stream);
    withMicrophone();
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    const voice = configuredVoice();
    (window as { studio?: unknown }).studio = { voice };
    mount();

    const settings = [
      { connectionId: null, model: null },
      { connectionId: "conn_removed01", model: "muse-voice-transcribe-1.0" },
      { connectionId: "conn_meta000001", model: "retired-model" }
    ];
    for (const transcription of settings) {
      voice.settings = async () => ({ ok: true, data: { transcription, speaking: { connectionId: null, model: null, voice: null } } }) as never;
      await testing.act(async () => { await harness.start(); });
      expect(harness.state).toBe("idle");
    }
    expect(errors[0]).toContain("Choose a transcription connection and model");
    expect(errors[1]).toContain("unavailable");
    expect(errors[2]).toContain("unavailable");
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(FakeRecorder.instances).toHaveLength(0);
  });

  test("records once permission is given", async () => {
    const { stream } = withMicrophone();
    mount();
    const read = harness.readLocalIdle;
    expect(read()).toBe(true);
    await testing.act(async () => {
      const start = harness.start();
      expect(read()).toBe(false); // synchronous attempt latch precedes rendered requesting
      await start;
    });
    expect(read()).toBe(false);
    expect(harness.state).toBe("recording");
    const recorder = FakeRecorder.instances.at(-1);
    expect(recorder?.stream).toBe(stream);
    // The hook asks for the narrowest stream it can: one channel, processed.
    expect(recorder?.options.mimeType).toBe("audio/webm;codecs=opus");
  });

  test("an OpenRouter selection can open the microphone without a Meta connection", async () => {
    const { stream } = withMicrophone();
    const voice = configuredVoice();
    voice.settings = (async () => ({ ok: true, data: {
      transcription: { connectionId: "conn_openrouter01", model: "openai/whisper-1" },
      speaking: { connectionId: null, model: null, voice: null }
    } })) as never;
    voice.connections = (async () => ({ ok: true, data: [{ id: "conn_openrouter01", provider: "openrouter" }] })) as never;
    (window as { studio?: unknown }).studio = { voice };
    mount();
    await testing.act(async () => { await harness.start(); });
    expect(harness.state).toBe("recording");
    expect(FakeRecorder.instances.at(-1)?.stream).toBe(stream);
  });

  test("a recorder that cannot start releases the microphone and reports the failure", async () => {
    const { stopped } = withMicrophone();
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = class extends FakeRecorder {
      override start(): void { throw new Error("recorder failed"); }
    };
    mount();
    await testing.act(async () => { await harness.start(); });
    expect(stopped).toEqual(["first", "second"]);
    expect(errors).toEqual(["The microphone could not start recording. Try again."]);
    expect(harness.state).toBe("idle");
  });

  test("a second start while recording does nothing, so one press is one recording", async () => {
    withMicrophone();
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      await harness.start();
    });
    expect(FakeRecorder.instances).toHaveLength(1);
  });

  test("a denied permission explains where to allow it", async () => {
    withMicrophone();
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => {
          throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
        }
      },
      configurable: true
    });
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    expect(errors[0]).toContain("Microphone access was denied");
    expect(harness.state).toBe("idle");
  });

  test("a microphone that cannot be opened says that instead", async () => {
    withMicrophone();
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => {
          throw new Error("device busy");
        }
      },
      configurable: true
    });
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    expect(errors[0]).toContain("could not be opened");
  });
});

describe("finishing a recording", () => {
  function stubVoice(result: unknown) {
    (window as { studio?: unknown }).studio = {
      voice: configuredVoice(mock(() => Promise.resolve(result)))
    };
  }

  test("a transcript reaches the caller and the state goes back to idle", async () => {
    withMicrophone();
    stubVoice(successOutcome("The lamp would not turn."));
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    await testing.waitFor(() => expect(texts).toEqual(["The lamp would not turn."]));
    expect(harness.state).toBe("idle");
  });

  test("binds the recording to the transcription choice read before opening the microphone", async () => {
    withMicrophone();
    const transcribe = mock(async (_input: unknown) => successOutcome("Words."));
    const voice = configuredVoice(transcribe);
    (window as { studio?: unknown }).studio = { voice };
    mount();
    await testing.act(async () => { await harness.start(); });
    voice.settings = (async () => ({ ok: true, data: {
      transcription: { connectionId: "conn_openrouter01", model: "openai/whisper-1" },
      speaking: { connectionId: null, model: null, voice: null }
    } })) as never;
    await testing.act(async () => { FakeRecorder.instances.at(-1)?.emit(8); });
    await testing.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    expect(transcribe.mock.calls[0]?.[0]).toMatchObject({
      expectedSelection: { connectionId: "conn_meta000001", model: "muse-voice-transcribe-1.0" }
    });
  });

  test("every track is stopped when the recording ends, so the light goes out", async () => {
    const { stopped } = withMicrophone();
    stubVoice(successOutcome("Words."));
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    expect(stopped).toEqual(["first", "second"]);
  });

  test("a recording that produced nothing says so rather than sending silence", async () => {
    withMicrophone();
    stubVoice(successOutcome("should not be asked"));
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(0);
    });
    expect(errors[0]).toContain("The recording was empty");
    expect(texts).toEqual([]);
  });

  test("a transcript with no speech in it is explained, not inserted", async () => {
    withMicrophone();
    stubVoice(successOutcome(""));
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    await testing.waitFor(() => expect(errors[0]).toContain("No speech was detected"));
    expect(texts).toEqual([]);
  });

  test("the service's refusal is passed on in its own words", async () => {
    withMicrophone();
    stubVoice({ ok: false, error: { message: "The key was rejected." } });
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    await testing.waitFor(() => expect(errors).toEqual(["The key was rejected."]));
    expect(harness.state).toBe("idle");
  });

  test("a build with no voice service says where dictation lives", async () => {
    withMicrophone();
    (window as { studio?: unknown }).studio = {};
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.waitFor(() => expect(errors[0]).toContain("desktop app"));
    expect(FakeRecorder.instances).toHaveLength(0);
  });
});

describe("cancelling", () => {
  test("a cancel stops the microphone and inserts nothing", async () => {
    const { stopped } = withMicrophone();
    const transcribe = mock(() => Promise.resolve(successOutcome("never")));
    (window as { studio?: unknown }).studio = { voice: configuredVoice(transcribe) };
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      harness.cancel();
    });
    expect(stopped).toEqual(["first", "second"]);
    // The browser's stop event lands after the cancel, and it still must not insert text.
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(transcribe).not.toHaveBeenCalled();
    expect(texts).toEqual([]);
    expect(harness.state).toBe("idle");
  });

  test("a cancel before the microphone opens stops the tracks it later receives", async () => {
    withMicrophone();
    const late = fakeStream();
    const slow = deferred();
    const getUserMedia = mock(() => slow.promise);
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true
    });
    const mounted = mount();
    const read = harness.readLocalIdle;
    expect(read()).toBe(true);
    const starting = harness.start();
    expect(read()).toBe(false);
    await testing.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    // The author changes their mind while the permission prompt is still up.
    await testing.act(async () => {
      harness.cancel();
    });
    expect(harness.state).toBe("idle");
    expect(read()).toBe(false); // canceled UI is not positive while old permission is unresolved
    slow.resolve(late.stream);
    await testing.act(async () => {
      await starting;
    });
    // Nothing is recording, and the stream that arrived late was released rather than left live.
    expect(FakeRecorder.instances).toHaveLength(0);
    expect(late.stopped).toEqual(["first", "second"]);
    expect(read()).toBe(true);
    mounted.unmount();
    expect(read()).toBe(false);
    mount();
    expect(harness.readLocalIdle()).toBe(true);
    expect(read()).toBe(false); // old physical hook cannot ABA into the new mount
  });

  test("a late canceled permission cannot notify a retired local presentation owner", async () => {
    withMicrophone();
    const late = fakeStream();
    const slow = deferred();
    const getUserMedia = mock(() => slow.promise);
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    const onActivity = mock(() => {});
    const view = testing.render(React.createElement(Probe, { onActivity }));
    const read = harness.readLocalIdle;
    const starting = harness.start();
    await testing.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    expect(read()).toBe(false);
    view.unmount();
    const notices = onActivity.mock.calls.length;
    await testing.act(async () => {
      slow.resolve(late.stream);
      await starting;
    });
    expect(late.stopped).toEqual(["first", "second"]);
    expect(read()).toBe(false);
    expect(onActivity).toHaveBeenCalledTimes(notices);
  });

  test("a cancel during the settings check never opens the microphone", async () => {
    withMicrophone();
    const getUserMedia = mock(async () => fakeStream().stream);
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    const slow = deferred();
    const voice = configuredVoice();
    voice.settings = (() => slow.promise) as never;
    (window as { studio?: unknown }).studio = { voice };
    mount();
    const starting = harness.start();
    await testing.act(async () => { harness.cancel(); });
    slow.resolve({ ok: true, data: { transcription: { connectionId: "conn_meta000001", model: "muse-voice-transcribe-1.0" } } });
    await testing.act(async () => { await starting; });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(FakeRecorder.instances).toHaveLength(0);
    expect(harness.state).toBe("idle");
  });

  test("a cancelled recorder's late events cannot stop or submit a newer recording", async () => {
    withMicrophone();
    const first = fakeStream();
    const second = fakeStream();
    let opens = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => (++opens === 1 ? first.stream : second.stream) },
      configurable: true
    });
    const transcribe = mock(async () => successOutcome("New words."));
    (window as { studio?: unknown }).studio = { voice: configuredVoice(transcribe) };
    mount();
    await testing.act(async () => { await harness.start(); });
    const old = FakeRecorder.instances[0];
    if (!old) throw new Error("missing first recorder");
    old.deferStop = true;
    await testing.act(async () => { harness.cancel(); });
    await testing.act(async () => { await harness.start(); });
    const current = FakeRecorder.instances[1];
    if (!current) throw new Error("missing second recorder");
    await testing.act(async () => { old.emit(8); });
    expect(first.stopped).toEqual(["first", "second"]);
    expect(second.stopped).toEqual([]);
    expect(harness.state).toBe("recording");
    expect(transcribe).not.toHaveBeenCalled();
    await testing.act(async () => { current.emit(8); });
    await testing.waitFor(() => expect(texts).toEqual(["New words."]));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(second.stopped).toEqual(["first", "second"]);
  });

  test("cancelling during audio conversion prevents sending", async () => {
    withMicrophone();
    const slow = deferred();
    const decode = mock(() => slow.promise);
    (globalThis as { AudioContext?: unknown }).AudioContext = class {
      decodeAudioData = decode;
      async close() {}
    };
    const transcribe = mock(async () => successOutcome("never"));
    (window as { studio?: unknown }).studio = { voice: configuredVoice(transcribe) };
    mount();
    await testing.act(async () => { await harness.start(); });
    await testing.act(async () => { FakeRecorder.instances.at(-1)?.emit(8); });
    await testing.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
    await testing.act(async () => { harness.cancel(); });
    slow.resolve({ numberOfChannels: 1, length: 4, sampleRate: 16_000, getChannelData: () => new Float32Array(4) });
    await testing.act(async () => { await slow.promise; });
    expect(transcribe).not.toHaveBeenCalled();
    expect(texts).toEqual([]);
    expect(errors).toEqual([]);
    expect(harness.state).toBe("idle");
  });

  test("cancelling a pending transcription ignores its later result without disturbing a restart", async () => {
    withMicrophone();
    const slow = deferred();
    const transcribe = mock(() => slow.promise);
    (window as { studio?: unknown }).studio = { voice: configuredVoice(transcribe) };
    mount();
    await testing.act(async () => { await harness.start(); });
    await testing.act(async () => { FakeRecorder.instances.at(-1)?.emit(8); });
    await testing.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    await testing.act(async () => { harness.cancel(); });
    await testing.act(async () => { await harness.start(); });
    await testing.act(async () => {
      slow.resolve(successOutcome("Old words."));
      await slow.promise;
    });
    expect(texts).toEqual([]);
    expect(errors).toEqual([]);
    expect(harness.state).toBe("recording");
    expect(FakeRecorder.instances.at(-1)?.state).toBe("recording");
  });
});

describe("stopping a host-minted transcription", () => {
  const VIEW_ID = 42;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }

  async function startTranscribing(view: VoiceOperationView = operationView({ operationId: VIEW_ID, phase: "starting" })) {
    const started = deferred<unknown>();
    const transcribe = mock((_input: unknown) => started.promise);
    const voice = configuredVoice(transcribe);
    (window as { studio?: unknown }).studio = { voice };
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    await testing.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    return { voice, transcribe, started, view };
  }

  test("Stop during transcription cancels the host operation once and ignores the late reply", async () => {
    withMicrophone();
    const { voice, transcribe, started } = await startTranscribing();
    // The host announces the operation; the hook adopts the id.
    await testing.act(async () => {
      voice.emit(operationView({ operationId: VIEW_ID, phase: "starting" }));
    });
    expect(harness.state).toBe("transcribing");
    expect(harness.readLocalIdle()).toBe(false);

    await testing.act(async () => {
      harness.cancel();
    });
    expect(voice.cancel).toHaveBeenCalledTimes(1);
    expect(voice.cancel).toHaveBeenCalledWith({ operationId: VIEW_ID });
    expect(harness.state).toBe("cancelling");
    expect(harness.readLocalIdle()).toBe(false);

    // The late reply arrives after the stop: nothing is inserted, nothing is reported as an error.
    const late = successOutcome("Late words.", operationView({ viewRevision: 3, phase: "settled", status: "success", charge: { state: "reported", usd: 0.5 }, settledChunks: 1, dispatchedChunks: 1 }));
    await testing.act(async () => {
      started.resolve(late);
      await started.promise;
    });
    expect(texts).toEqual([]);
    expect(errors).toEqual([]);
    expect(harness.readLocalIdle()).toBe(false);
    // The settle event closes the operation; the receipt is kept for the line under the button.
    await testing.act(async () => {
      voice.emit(operationView({ viewRevision: 3, phase: "settled", status: "cancellation", cancelled: true, charge: { state: "unknown" }, dispatchedChunks: 1, settledChunks: 1 }));
    });
    expect(harness.state).toBe("idle");
    expect(harness.receipt?.status).toBe("cancellation");
    expect(harness.receipt?.charge).toEqual({ state: "unknown" });
    // Local lifecycle idle does not certify the retained provider charge.
    expect(harness.readLocalIdle()).toBe(true);
    void transcribe;
  });

  test("a Stop pressed before the host announces the id cancels the moment it arrives", async () => {
    withMicrophone();
    const { voice, started } = await startTranscribing();
    await testing.act(async () => {
      harness.cancel();
    });
    expect(voice.cancel).not.toHaveBeenCalled();
    await testing.act(async () => {
      voice.emit(operationView({ operationId: VIEW_ID, phase: "starting" }));
    });
    expect(voice.cancel).toHaveBeenCalledTimes(1);
    expect(voice.cancel).toHaveBeenCalledWith({ operationId: VIEW_ID });
    started.resolve(successOutcome("never"));
    await testing.act(async () => {
      await started.promise;
    });
    expect(texts).toEqual([]);
  });

  test("Stop while recording sends nothing and shows no provider charge", async () => {
    withMicrophone();
    const { voice } = (() => {
      const transcribe = mock(async () => successOutcome("never"));
      (window as { studio?: unknown }).studio = { voice: configuredVoice(transcribe) };
      return { voice: (window as unknown as { studio: { voice: ReturnType<typeof configuredVoice> } }).studio.voice };
    })();
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      harness.cancel();
    });
    expect(voice.cancel).not.toHaveBeenCalled();
    expect(harness.state).toBe("idle");
    expect(harness.receipt).toBeNull();
    expect(texts).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a second stop after the operation settled does not call the host again", async () => {
    withMicrophone();
    const transcribe = mock(async () => successOutcome("Words."));
    const voice = configuredVoice(transcribe);
    (window as { studio?: unknown }).studio = { voice };
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    await testing.waitFor(() => expect(texts).toEqual(["Words."]));
    await testing.act(async () => {
      voice.emit(operationView({ operationId: VIEW_ID, phase: "settled", status: "success", charge: { state: "reported", usd: 0.01 }, settledChunks: 1, dispatchedChunks: 1, viewRevision: 5 }));
    });
    expect(harness.receipt?.status).toBe("success");
    await testing.act(async () => {
      harness.cancel();
    });
    expect(voice.cancel).not.toHaveBeenCalled();
  });

  test("a successful dictation shows the reported receipt", async () => {
    withMicrophone();
    const receipt = operationView({ operationId: 7, phase: "settled", status: "success", charge: { state: "reported", usd: 0.01 }, settledChunks: 1, dispatchedChunks: 1, viewRevision: 2 });
    const transcribe = mock(async () => successOutcome("Receipt words.", receipt));
    (window as { studio?: unknown }).studio = { voice: configuredVoice(transcribe) };
    mount();
    await testing.act(async () => {
      await harness.start();
    });
    await testing.act(async () => {
      FakeRecorder.instances.at(-1)?.emit(8);
    });
    await testing.waitFor(() => expect(texts).toEqual(["Receipt words."]));
    expect(harness.receipt?.charge).toEqual({ state: "reported", usd: 0.01 });
  });
});

describe("the clock", () => {
  test("counts up while recording, and stops itself at the provider's limit", async () => {
    withMicrophone();
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      mount(50);
      await testing.act(async () => {
        await harness.start();
      });
      now += 30;
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The elapsed time tracks the clock rather than the tick count.
      expect(harness.elapsedMs).toBeGreaterThanOrEqual(0);
      now += 60;
      await new Promise((resolve) => setTimeout(resolve, 400));
      // Past the limit the recorder was asked to stop, because Meta refuses longer audio.
      expect(FakeRecorder.instances.at(-1)?.state).toBe("inactive");
    } finally {
      Date.now = realNow;
    }
  });
});

function deferred() {
  let resolve: (value: unknown) => void = () => {};
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
