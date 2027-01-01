/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { AmbientStatus } from "@ai-book-studio/core/agent/ambient";
import type { VoiceChargeView, VoiceOperationView } from "@ai-book-studio/core/ipc";

/**
 * Read-aloud speed and offline voice choice, exercised through the same strip an author uses.
 * The provider path already has a host speed contract; this file proves the renderer passes it
 * and that the device path applies the author's choices without a provider request.
 */

let testing!: typeof import("@testing-library/react/pure");
let AmbientPanel!: typeof import("@ai-book-studio/app/components/AmbientPanel").AmbientPanel;
let claimAmbientRecoverySpeech!: typeof import("@ai-book-studio/app/components/AmbientPanel").claimAmbientRecoverySpeech;
let useSpeech!: typeof import("@ai-book-studio/app/hooks/use-speech").useSpeech;

const realUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
const BOOK = "book_read000001";

const status: AmbientStatus = {
  book: { id: BOOK, title: "The Salt Road", stage: "drafting" },
  chapter: { id: "ch_read0000001", title: "The Light", order: 1, wordCount: 5 },
  progress: { chapters: 1, words: 5, lastOrder: 1 },
  lastChange: null,
  lastSaid: null,
  working: false,
  actions: [{ id: "read_aloud", label: "Read it aloud", spoken: "read it aloud", available: true }],
  say: "You're in Chapter One."
};

interface Utterance {
  text: string;
  lang: string;
  rate: number;
  voice: { voiceURI: string } | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

const DEVICE_VOICES = [
  { voiceURI: "com.apple.ttsbundle.Samantha-compact", name: "Samantha", lang: "en_US", localService: true, default: true },
  { voiceURI: "com.apple.ttsbundle.Daniel-compact", name: "Daniel", lang: "en_GB", localService: true, default: false }
];

let utterances: Utterance[] = [];
let spoken: Array<{ text: string; speed?: number }> = [];
let providerAvailable = false;
let providerAudio: Array<{ src: string; playbackRate: number }> = [];
const voiceListeners = new Set<() => void>();

class FakeUtterance implements Utterance {
  lang = "en-US";
  rate = 1;
  voice: { voiceURI: string } | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {
    utterances.push(this);
  }
}

class FakeAudio {
  playbackRate = 1;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly src: string) {
    providerAudio.push(this);
  }
  play(): Promise<void> {
    return Promise.resolve();
  }
  pause(): void {}
}

beforeAll(async () => {
  testing = await mountDom();
  ({ AmbientPanel, claimAmbientRecoverySpeech } = await import("@ai-book-studio/app/components/AmbientPanel"));
  ({ useSpeech } = await import("@ai-book-studio/app/hooks/use-speech"));
});
afterAll(async () => {
  await unmountDom();
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = realUtterance;
});

beforeEach(() => {
  utterances = [];
  spoken = [];
  providerAudio = [];
  providerAvailable = false;
  voiceListeners.clear();
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
  const nativeAudio = (globalThis as { Audio?: unknown }).Audio;
  (globalThis as { Audio?: unknown }).Audio = FakeAudio;
  (window as { Audio?: unknown }).Audio = FakeAudio;
  Object.defineProperty(globalThis, "audioWasReplaced", { value: nativeAudio, configurable: true });
  Object.defineProperty(window, "speechSynthesis", {
    value: {
      getVoices: () => DEVICE_VOICES,
      speak: (utterance: Utterance) => utterance.onend?.(),
      cancel: () => {},
      pause: () => {},
      resume: () => {},
      addEventListener: (event: string, listener: () => void) => {
        if (event === "voiceschanged") voiceListeners.add(listener);
      },
      removeEventListener: (event: string, listener: () => void) => {
        if (event === "voiceschanged") voiceListeners.delete(listener);
      }
    },
    configurable: true
  });
  (window as unknown as { studio: unknown }).studio = {
    agent: {
      ambient: async () => ({ ok: true, data: status }),
      onEvent: () => () => {},
      start: async () => ({ ok: true, data: null }),
      stop: async () => ({ ok: true, data: null }),
      undoLast: async () => ({ ok: true, data: null })
    },
    voice: {
      settings: async () => ({ ok: true, data: {
        transcription: { connectionId: null, model: null },
        speaking: { connectionId: null, model: null, voice: null }
      } }),
      connections: async () => ({ ok: true, data: [] }),
      onOperation: () => () => {},
      cancel: async () => ({ ok: true, data: null }),
      speakers: async () => ({ ok: true, data: {
        available: providerAvailable,
        selected: providerAvailable,
        unavailable: false,
        connectionLabel: providerAvailable ? "OpenAI" : null,
        model: providerAvailable ? "gpt-4o-mini-tts" : null,
        voice: providerAvailable ? "alloy" : null,
        voices: providerAvailable ? ["alloy"] : []
      } }),
      speak: async (input: { text: string; speed?: number }) => {
        spoken.push(input);
        return { ok: true, data: {
          status: "success",
          reply: { dataUrl: "data:audio/mpeg;base64,AA", mimeType: "audio/mpeg", characters: input.text.length, chunks: 1, connectionLabel: "OpenAI", model: "gpt-4o-mini-tts", voice: "alloy" },
          receipt: null
        } };
      }
    }
  };
});

afterEach(() => {
  testing.cleanup();
  delete (window as { studio?: unknown }).studio;
  const nativeAudio = (globalThis as { audioWasReplaced?: unknown }).audioWasReplaced;
  (globalThis as { Audio?: unknown }).Audio = nativeAudio;
  (window as { Audio?: unknown }).Audio = nativeAudio;
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = realUtterance;
});

async function openOptions() {
  // AmbientStatus allows no open chapter; this fixture always has one, so fail loudly if it changes.
  const chapter = status.chapter;
  if (!chapter) throw new Error("read-aloud fixture requires an open chapter");
  const view = testing.render(React.createElement(AmbientPanel, {
    bookId: BOOK,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    chapterContent: "The storm came in low.",
    onNextChapter: () => {},
    onNotice: mock(() => {})
  }));
  await testing.act(async () => { await Promise.resolve(); });
  testing.fireEvent.click(view.getByTestId("ambient-toggle"));
  await testing.waitFor(() => expect(view.getByTestId("ambient-line").textContent).toBe(status.say));
  return view;
}

describe("blocked-return speech retry custody", () => {
  test("the live operation ticket is acquired before a synchronously reentrant notification", () => {
    const operations = new Set<object>(), observations: number[] = [];
    let duplicate: (() => void) | null = null;
    const eligible = () => true;
    const finish = claimAmbientRecoverySpeech(operations, eligible, count => {
      observations.push(count);
      if (count === 1) duplicate = claimAmbientRecoverySpeech(operations, eligible, () => {});
    });
    expect(finish).not.toBeNull();
    expect(duplicate).toBeNull();
    expect(operations.size).toBe(1);
    expect(claimAmbientRecoverySpeech(operations, eligible, () => {})).toBeNull();
    finish?.();
    finish?.();
    expect(observations).toEqual([1, 0]);
    expect(operations.size).toBe(0);
    expect(claimAmbientRecoverySpeech(operations, () => false, () => {})).toBeNull();
  });

  test("certain local/no-provider failure is retryable, a missing provider receipt is not", async () => {
    const view = testing.renderHook(() => useSpeech());
    Object.defineProperty(window.speechSynthesis, "getVoices", { value: () => [], configurable: true });
    await testing.act(async () => { await view.result.current.speak("Synthetic local failure"); });
    expect(view.result.current.error).not.toBeNull();
    expect(view.result.current.receipt).toBeNull();
    expect(view.result.current.readRecoveryRetrySafe()).toBe(true);
    expect(spoken).toHaveLength(0);
    providerAvailable = true;
    let providerCalls = 0;
    window.studio.voice.speak = async () => {
      providerCalls++;
      expect(view.result.current.readRecoveryRetrySafe()).toBe(false);
      throw new Error("Synthetic transport lost after invocation");
    };
    await testing.act(async () => { await view.result.current.speak("Synthetic provider failure"); });
    expect(providerCalls).toBe(1);
    expect(view.result.current.error).not.toBeNull();
    expect(view.result.current.receipt).toBeNull();
    expect(view.result.current.readRecoveryRetrySafe()).toBe(false);
    view.unmount();
  });

  test("only explicit settled reported or no-charge provider response receipts permit recovery retry", async () => {
    providerAvailable = true;
    let emit: (view: VoiceOperationView) => void = () => {};
    window.studio.voice.onOperation = listener => { emit = listener; return () => {}; };
    const view = testing.renderHook(() => useSpeech());
    const receipt = (charge: VoiceChargeView): VoiceOperationView => ({
      operationId: 42, viewRevision: 3, kind: "tts", phase: "settled", status: "failure", cancelled: false,
      connectionLabel: "Synthetic speaking service", model: "synthetic", voice: null,
      plannedChunks: 1, dispatchedChunks: 1, settledChunks: 1, unsentChunks: 0, charge,
      message: "Synthetic failure", finalChunkOutcome: "failure"
    });
    const cases: Array<{ retained: VoiceOperationView | null; safe: boolean }> = [
      { retained: null, safe: false },
      { retained: receipt({ state: "unknown" }), safe: false },
      { retained: receipt({ state: "mixed", reportedUsd: .01, unknownChunks: 1 }), safe: false },
      { retained: { ...receipt({ state: "none" }), phase: "in-flight", status: null }, safe: false },
      { retained: receipt({ state: "reported", usd: .01 }), safe: true },
      { retained: receipt({ state: "none" }), safe: true }
    ];
    for (const entry of cases) {
      window.studio.voice.speak = async () => ({ ok: true, data: { status: "failure", message: "Synthetic failed order", receipt: entry.retained } });
      await testing.act(async () => { await view.result.current.speak("Synthetic reading retry"); });
      expect(view.result.current.error).not.toBeNull();
      expect(view.result.current.readRecoveryRetrySafe()).toBe(entry.safe);
    }
    // An event-only known receipt cannot bypass the missing direct response.
    window.studio.voice.speak = async () => {
      const settled = receipt({ state: "none" });
      emit({ ...settled, viewRevision: 1, phase: "starting", status: null });
      emit(settled);
      return { ok: true, data: { status: "failure", message: "Synthetic missing response receipt", receipt: null } };
    };
    await testing.act(async () => { await view.result.current.speak("Synthetic event-only receipt"); });
    expect(view.result.current.receipt?.charge.state).toBe("none");
    expect(view.result.current.readRecoveryRetrySafe()).toBe(false);
    view.unmount();
  });
});

describe("read-aloud options", () => {
  test("the device voice and speed reach the device utterance, with no provider request", async () => {
    const view = await openOptions();
    const speed = view.getByLabelText("Reading speed") as HTMLInputElement;
    const voice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    expect(speed.value).toBe("1");
    expect(voice.value).toBe("");

    testing.fireEvent.change(speed, { target: { value: "1.5" } });
    testing.fireEvent.change(voice, { target: { value: "com.apple.ttsbundle.Daniel-compact" } });
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });

    expect(spoken).toHaveLength(0);
    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.rate).toBe(1.5);
    expect(utterances[0]?.voice?.voiceURI).toBe("com.apple.ttsbundle.Daniel-compact");
    expect(utterances[0]?.lang).toBe("en_GB");
  });

  test("speed reaches the provider request without being applied twice locally", async () => {
    providerAvailable = true;
    const view = await openOptions();
    const speed = view.getByLabelText("Reading speed") as HTMLInputElement;
    testing.fireEvent.change(speed, { target: { value: "0.75" } });
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });

    expect(spoken).toEqual([{ text: "The Light. The storm came in low.", speed: 0.75 }]);
    // The provider rendered the audio at 0.75; raising playbackRate again would double the change.
    expect(providerAudio[0]?.playbackRate).toBe(1);
    expect(utterances).toHaveLength(0);
  });

  for (const [name, replacement] of [
    ["removed", []],
    ["same name but different URI", [{ voiceURI: "device-b:Daniel", name: "Daniel", lang: "en_GB", localService: true, default: false }]],
    ["same URI now remote", [{ voiceURI: "com.apple.ttsbundle.Daniel-compact", name: "Daniel", lang: "en_GB", localService: false, default: false }]],
    ["same URI duplicated by local entries", [
      { voiceURI: "com.apple.ttsbundle.Daniel-compact", name: "Daniel", lang: "en_GB", localService: true, default: false },
      { voiceURI: "com.apple.ttsbundle.Daniel-compact", name: "Daniel alternate", lang: "en_GB", localService: true, default: false }
    ]],
    ["same URI advertised by local and remote entries", [
      { voiceURI: "com.apple.ttsbundle.Daniel-compact", name: "Daniel", lang: "en_GB", localService: true, default: false },
      { voiceURI: "com.apple.ttsbundle.Daniel-compact", name: "Daniel remote", lang: "en_GB", localService: false, default: false }
    ]]
  ] as const) {
    test(`a selected voice ${name} after opening the chooser refuses without fallback`, async () => {
      const view = await openOptions();
      const choice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
      testing.fireEvent.change(choice, { target: { value: "com.apple.ttsbundle.Daniel-compact" } });
      (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => [DEVICE_VOICES[0], ...replacement];
      view.getByTestId("ambient-action-read_aloud").click();
      await testing.act(async () => { await Promise.resolve(); });

      expect(utterances).toHaveLength(0);
      expect(spoken).toHaveLength(0);
      expect(choice.value).toBe("com.apple.ttsbundle.Daniel-compact");
      expect(view.getByRole("option", { name: "Selected voice unavailable" })).toHaveProperty("disabled", true);
      expect(view.getByTestId("ambient-reading-voice-status").textContent).toContain("Your choice is kept");
      expect([...choice.options].filter((option) => option.value === choice.value)).toHaveLength(1);
      expect(providerAudio).toHaveLength(0);
      expect(view.getByTestId("ambient-note").textContent).toContain("Your choice is kept");
    });
  }

  test("catalog changes keep the unavailable selected URI and explicitly choosing another local voice never starts speech", async () => {
    const view = await openOptions();
    const choice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    const defaultVoice = DEVICE_VOICES[0];
    const original = DEVICE_VOICES[1];
    if (!defaultVoice || !original) throw new Error("synthetic voices missing");
    const replacement = { ...original, voiceURI: "device-b:Daniel" };
    testing.fireEvent.change(choice, { target: { value: original.voiceURI } });
    choice.focus();
    const updateCatalog = async (voices: typeof DEVICE_VOICES) => {
      (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => voices;
      expect(voiceListeners.size).toBeGreaterThan(0);
      await testing.act(async () => {
        for (const listener of [...voiceListeners]) listener();
      });
    };

    for (const voices of [
      [defaultVoice, replacement],
      [original, { ...original, name: "Duplicate local" }],
      [original, { ...original, name: "Duplicate remote", localService: false }],
      [],
      [{ ...original, localService: false }]
    ]) {
      await updateCatalog(voices);
      expect(view.getByLabelText("Computer voice for reading") === choice).toBe(true);
      expect(choice.value).toBe(original.voiceURI);
      expect(document.activeElement === choice).toBe(true);
      const unavailable = view.getByRole("option", { name: "Selected voice unavailable" });
      expect(unavailable).toHaveProperty("disabled", true);
      expect(unavailable).toHaveProperty("value", original.voiceURI);
      expect([...choice.options].filter((option) => option.value === original.voiceURI)).toHaveLength(1);
      const status = view.getByTestId("ambient-reading-voice-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.textContent).toContain("Your choice is kept");
      expect(choice.getAttribute("aria-describedby")).toBe(status.id);
      expect(utterances).toHaveLength(0);
      expect(spoken).toHaveLength(0);
    }

    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    expect(choice.value).toBe(original.voiceURI);

    await updateCatalog([replacement]);
    testing.fireEvent.change(choice, { target: { value: replacement.voiceURI } });
    expect(choice.value).toBe(replacement.voiceURI);
    expect(view.queryByRole("option", { name: "Selected voice unavailable" })).toBeNull();
    expect(view.getByTestId("ambient-reading-voice-status").textContent).toBe("");
    expect(choice.getAttribute("aria-describedby")).toBeNull();
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });
    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.voice?.voiceURI).toBe(replacement.voiceURI);
    expect(spoken).toHaveLength(0);
  });

  test("a closed idle launcher restores the unavailable selected voice warning without starting speech", async () => {
    const view = await openOptions();
    const choice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    const panel = view.getByTestId("ambient-panel");
    const toggle = view.getByTestId("ambient-toggle");
    const defaultVoice = DEVICE_VOICES[0];
    const original = DEVICE_VOICES[1];
    if (!defaultVoice || !original) throw new Error("synthetic voices missing");
    const replacement = { ...original, voiceURI: "device-b:Daniel" };
    testing.fireEvent.change(choice, { target: { value: original.voiceURI } });
    testing.fireEvent.click(toggle);
    expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
    expect(view.queryByLabelText("Computer voice for reading")).toBeNull();
    expect(view.queryByTestId("ambient-reading-voice-status")).toBeNull();

    (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => [defaultVoice, replacement];
    await testing.act(async () => {
      for (const listener of [...voiceListeners]) listener();
    });
    expect(panel.getAttribute("data-ambient-presentation")).toBe("strip");
    expect(view.getByTestId("ambient-toggle") === toggle).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByLabelText("Computer voice for reading")).toBeNull();
    const warning = view.getByTestId("ambient-reading-voice-status");
    expect(warning.getAttribute("role")).toBe("status");
    expect(warning.textContent).toContain("Your choice is kept");
    expect(view.getAllByTestId("ambient-reading-voice-status")).toHaveLength(1);
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    expect(providerAudio).toHaveLength(0);

    testing.fireEvent.click(toggle);
    const reopened = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    expect(reopened.value).toBe(original.voiceURI);
    expect(view.getByRole("option", { name: "Selected voice unavailable" })).toHaveProperty("disabled", true);
    expect(view.getAllByTestId("ambient-reading-voice-status")).toHaveLength(1);
    const openWarning = view.getByTestId("ambient-reading-voice-status");
    expect(openWarning.textContent).toContain("Your choice is kept");
    expect(reopened.getAttribute("aria-describedby")).toBe(openWarning.id);

    testing.fireEvent.change(reopened, { target: { value: replacement.voiceURI } });
    expect(reopened.value).toBe(replacement.voiceURI);
    expect(openWarning.textContent).toBe("");
    testing.fireEvent.click(toggle);
    expect(panel.getAttribute("data-ambient-presentation")).toBe("launcher");
    expect(view.queryByTestId("ambient-reading-voice-status")).toBeNull();
    testing.fireEvent.click(toggle);
    expect((view.getByLabelText("Computer voice for reading") as HTMLSelectElement).value).toBe(replacement.voiceURI);
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    expect(providerAudio).toHaveLength(0);
  });

  test("choosing Device default after a catalog removal is explicit and waits for Read aloud", async () => {
    const view = await openOptions();
    const choice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    testing.fireEvent.change(choice, { target: { value: "com.apple.ttsbundle.Daniel-compact" } });
    (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => [DEVICE_VOICES[0]];
    await testing.act(async () => {
      for (const listener of [...voiceListeners]) listener();
    });
    expect(choice.value).toBe("com.apple.ttsbundle.Daniel-compact");
    expect(view.getByRole("option", { name: "Selected voice unavailable" })).toHaveProperty("disabled", true);
    testing.fireEvent.change(choice, { target: { value: "" } });
    expect(choice.value).toBe("");
    expect(view.queryByRole("option", { name: "Selected voice unavailable" })).toBeNull();
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });
    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.voice?.voiceURI).toBe("com.apple.ttsbundle.Samantha-compact");
    expect(spoken).toHaveLength(0);
  });

  test("no selected URI refuses a remote OS default instead of choosing a different local voice", async () => {
    const view = await openOptions();
    (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => [
      { voiceURI: "remote-default", name: "Remote", lang: "en_US", localService: false, default: true },
      { voiceURI: "local-other", name: "Local", lang: "en_US", localService: true, default: false }
    ];
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    expect(view.getByTestId("ambient-note").textContent).toContain("No local default computer voice");
  });

  test("a failed fresh device catalogue read keeps the selected URI unavailable and refuses without falling back", async () => {
    const view = await openOptions();
    const choice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    testing.fireEvent.change(choice, { target: { value: "com.apple.ttsbundle.Daniel-compact" } });
    (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => { throw new Error("synthetic catalogue unavailable"); };
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });
    expect(utterances).toHaveLength(0);
    expect(spoken).toHaveLength(0);
    expect(providerAudio).toHaveLength(0);
    expect(choice.value).toBe("com.apple.ttsbundle.Daniel-compact");
    expect(view.getByRole("option", { name: "Selected voice unavailable" })).toHaveProperty("disabled", true);
    expect(view.getByTestId("ambient-note").textContent).toContain("Your choice is kept");
  });

  for (const [name, alternative] of [
    ["another local default", { voiceURI: "other-default", name: "Other local", lang: "en_US", localService: true, default: true }],
    ["another remote default", { voiceURI: "remote-default", name: "Remote", lang: "en_US", localService: false, default: true }],
    ["a duplicate local URI", { voiceURI: "com.apple.ttsbundle.Samantha-compact", name: "Duplicate local", lang: "en_US", localService: true, default: false }],
    ["a duplicate remote URI", { voiceURI: "com.apple.ttsbundle.Samantha-compact", name: "Duplicate remote", lang: "en_US", localService: false, default: false }]
  ] as const) {
    test("Device default refuses " + name + " and never silently uses an unrelated voice", async () => {
      const view = await openOptions();
      const choice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
      (window.speechSynthesis as { getVoices: () => unknown }).getVoices = () => [...DEVICE_VOICES, alternative];
      view.getByTestId("ambient-action-read_aloud").click();
      await testing.act(async () => { await Promise.resolve(); });
      expect(choice.value).toBe("");
      expect(utterances).toHaveLength(0);
      expect(spoken).toHaveLength(0);
      expect(providerAudio).toHaveLength(0);
      expect(view.getByTestId("ambient-note").textContent).toContain("No local default computer voice");

      // Explicit selection of a separate, uniquely local voice remains available.
      testing.fireEvent.change(choice, { target: { value: "com.apple.ttsbundle.Daniel-compact" } });
      expect(utterances).toHaveLength(0);
      expect(spoken).toHaveLength(0);
      view.getByTestId("ambient-action-read_aloud").click();
      await testing.act(async () => { await Promise.resolve(); });
      expect(utterances).toHaveLength(1);
      expect(utterances[0]?.voice?.voiceURI).toBe("com.apple.ttsbundle.Daniel-compact");
      expect(spoken).toHaveLength(0);
      expect(providerAudio).toHaveLength(0);
    });
  }

  test("choosing the device default clears the selected voice", async () => {
    const view = await openOptions();
    const voice = view.getByLabelText("Computer voice for reading") as HTMLSelectElement;
    testing.fireEvent.change(voice, { target: { value: "com.apple.ttsbundle.Samantha-compact" } });
    testing.fireEvent.change(voice, { target: { value: "" } });
    view.getByTestId("ambient-action-read_aloud").click();
    await testing.act(async () => { await Promise.resolve(); });

    expect(voice.value).toBe("");
    expect(utterances[0]?.voice?.voiceURI).toBe("com.apple.ttsbundle.Samantha-compact");
    expect(utterances[0]?.lang).toBe("en_US");
  });
});
