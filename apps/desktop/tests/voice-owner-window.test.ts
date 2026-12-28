import { describe, expect, test } from "bun:test";
import { VOICE_OPERATION_CHANNEL, type VoiceOperationView } from "@ai-book-studio/core/ipc";
import { currentVoiceOwnerContents, emitVoiceOperationToOwner } from "../src/main/voice-owner-window";

const starting: VoiceOperationView = {
  operationId: 1,
  viewRevision: 1,
  kind: "tts",
  phase: "starting",
  status: null,
  cancelled: false,
  connectionLabel: "",
  model: "",
  voice: null,
  plannedChunks: 1,
  dispatchedChunks: 0,
  settledChunks: 0,
  unsentChunks: 0,
  charge: { state: "pending" },
  message: null,
  finalChunkOutcome: null
};

function fakeWindow(id: number, contentsId: number) {
  let windowDestroyed = false;
  let contentsDestroyed = false;
  const sent: { channel: string; view: VoiceOperationView }[] = [];
  const contents = {
    id: contentsId,
    isDestroyed: () => contentsDestroyed,
    send: (channel: string, view: VoiceOperationView) => { sent.push({ channel, view }); }
  };
  const window = {
    id,
    isDestroyed: () => windowDestroyed,
    get webContents() {
      if (windowDestroyed) throw new Error("destroyed window contents accessed");
      return contents;
    }
  };
  return {
    window, contents, sent,
    destroyWindow: () => { windowDestroyed = true; },
    destroyContents: () => { contentsDestroyed = true; }
  };
}

describe("Voice operation event ownership", () => {
  test("uses the current webContents id, never a BrowserWindow id collision", () => {
    const studio = fakeWindow(23, 71);
    const other = fakeWindow(71, 82);
    let current: typeof studio.window | null = studio.window;
    const getCurrent = () => current;

    expect(currentVoiceOwnerContents(getCurrent, 71) === studio.contents).toBe(true);
    expect(currentVoiceOwnerContents(getCurrent, 23)).toBeNull();
    expect(emitVoiceOperationToOwner(getCurrent, 71, starting)).toBe(true);
    expect(studio.sent).toEqual([{ channel: VOICE_OPERATION_CHANNEL, view: starting }]);
    expect(other.sent).toHaveLength(0);
    expect(emitVoiceOperationToOwner(getCurrent, 23, starting)).toBe(false);

    // A different Studio renderer can replace the old one. Its BrowserWindow id collides with
    // the old webContents id, but the old owner no longer receives or redirects a late notice.
    current = other.window;
    expect(currentVoiceOwnerContents(getCurrent, 71)).toBeNull();
    expect(emitVoiceOperationToOwner(getCurrent, 71, starting)).toBe(false);
    expect(studio.sent).toHaveLength(1);
    expect(other.sent).toHaveLength(0);
    expect(currentVoiceOwnerContents(getCurrent, 82) === other.contents).toBe(true);
    expect(emitVoiceOperationToOwner(getCurrent, 82, starting)).toBe(true);
    expect(other.sent).toEqual([{ channel: VOICE_OPERATION_CHANNEL, view: starting }]);

    current = null;
    expect(currentVoiceOwnerContents(getCurrent, 82)).toBeNull();
    expect(emitVoiceOperationToOwner(getCurrent, 82, starting)).toBe(false);
    expect(other.sent).toHaveLength(1);
  });

  test("drops an event for destroyed windows or contents without reading destroyed window contents", () => {
    const studio = fakeWindow(23, 71);
    const getCurrent = () => studio.window;
    studio.destroyContents();
    expect(currentVoiceOwnerContents(getCurrent, 71)).toBeNull();
    expect(emitVoiceOperationToOwner(getCurrent, 71, starting)).toBe(false);
    studio.destroyWindow();
    expect(currentVoiceOwnerContents(getCurrent, 71)).toBeNull();
    expect(emitVoiceOperationToOwner(getCurrent, 71, starting)).toBe(false);
    expect(studio.sent).toHaveLength(0);
  });
});
