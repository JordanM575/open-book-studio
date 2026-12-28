import { describe, expect, test } from "bun:test";
import type { VoiceSpokenOutcome, VoiceTranscriptionOutcome } from "@ai-book-studio/core/ipc";
import { SyntheticVoiceOperations, syntheticPremintRefusal } from "./fixtures/voice-operation";

const idA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const idB = "bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb";
const idC = "cccccccc-cccc-4ccc-accc-cccccccccccc";
const routeStt = { connectionLabel: "Synthetic STT", model: "synthetic-stt", voice: null };
const routeTts = { connectionLabel: "Synthetic TTS", model: "synthetic-tts", voice: "fixture" };
const blankRoute = { connectionLabel: "", model: "", voice: null };
const transcript: Extract<VoiceTranscriptionOutcome, { status: "success" }>["transcript"] = {
  text: "Synthetic words.", provider: "openrouter", connectionLabel: routeStt.connectionLabel,
  model: routeStt.model, durationMs: 1000, costUsd: 0.01000049, turns: []
};
const reply: Extract<VoiceSpokenOutcome, { status: "success" }>["reply"] = {
  dataUrl: "data:audio/mpeg;base64,", mimeType: "audio/mpeg", characters: 12, chunks: 1,
  connectionLabel: routeTts.connectionLabel, model: routeTts.model, voice: routeTts.voice
};

describe("synthetic correlated voice operation fixtures", () => {
  test("normal fixtures require the actual invoke identity and mint independent host ids and revisions", () => {
    const host = new SyntheticVoiceOperations();
    for (const input of [undefined, null, {}, { rendererRequestId: "" }, { rendererRequestId: idA.toUpperCase() }]) {
      expect(() => host.begin("tts", input)).toThrow("fresh canonical renderer request id");
    }
    const first = host.begin("tts", { rendererRequestId: idA, text: "Synthetic first" });
    expect(host.view(first)).toMatchObject({
      rendererRequestId: idA, operationId: 1, viewRevision: 1, kind: "tts",
      phase: "starting", status: null, charge: { state: "pending" }
    });
    const second = host.begin("tts", { rendererRequestId: idB, text: "Synthetic second" });
    const third = host.begin("stt", { rendererRequestId: idC });
    expect(host.view(second)).toMatchObject({ rendererRequestId: idB, operationId: 2, viewRevision: 2, kind: "tts" });
    expect(host.view(third)).toMatchObject({ rendererRequestId: idC, operationId: 3, viewRevision: 3, kind: "stt" });
    expect(() => host.begin("stt", { rendererRequestId: idA })).toThrow("reused");
    expect(() => host.view({ ...first })).toThrow("Unknown synthetic voice handle");
    expect(() => host.receipt(first)).toThrow("cannot acknowledge before settlement");
  });

  test("explicit terminal receipt supplies the matching ACK and remains detached from test callers", () => {
    const host = new SyntheticVoiceOperations();
    const stt = host.begin("stt", { rendererRequestId: idA });
    expect(host.advance(stt, {
      phase: "in-flight", route: routeStt, dispatchedChunks: 1, settledChunks: 0
    })).toMatchObject({ phase: "in-flight", viewRevision: 2, status: null, rendererRequestId: idA });
    const event = host.settle(stt, {
      status: "success", cancelled: false, settledChunks: 1, route: routeStt,
      charge: { state: "reported", usd: 0.01 }, message: null, finalChunkOutcome: "success"
    });
    const exact = host.receipt(stt);
    const ack = host.transcription(stt, transcript);
    expect(ack).toEqual({ status: "success", transcript, receipt: event });
    expect(transcript.costUsd).toBe(0.01000049);
    expect(event.charge).toEqual({ state: "reported", usd: 0.01 });
    expect(() => host.transcription(stt, { ...transcript, model: "different" })).toThrow("receipt route");
    expect(() => host.transcription(stt, { ...transcript, costUsd: 0 })).toThrow("reported charge");
    expect(() => host.transcription(stt, { ...transcript, costUsd: null })).toThrow("reported charge");
    expect(exact).toEqual(event);
    event.rendererRequestId = idB;
    if (event.charge.state === "reported") event.charge.usd = 99;
    expect(host.receipt(stt)).toEqual(exact);
    expect(host.receipt(stt, true)).toEqual({ ...exact, viewRevision: exact.viewRevision + 1 });
    expect(() => host.speech(stt, reply)).toThrow("successful TTS receipt");
    expect(() => host.advance(stt, {
      phase: "in-flight", route: routeStt, dispatchedChunks: 1, settledChunks: 1
    })).toThrow("cannot reopen");
    expect(() => host.settle(stt, {
      status: "success", cancelled: false, settledChunks: 1, route: routeStt,
      charge: { state: "reported", usd: 0.01 }, message: null, finalChunkOutcome: "success"
    })).toThrow("cannot be replaced");
  });

  test("partial cancellation remains explicit, does not fabricate a zero charge or a success ACK", () => {
    const host = new SyntheticVoiceOperations();
    const tts = host.begin("tts", { rendererRequestId: idA }, 2);
    host.advance(tts, { phase: "in-flight", route: routeTts, dispatchedChunks: 1, settledChunks: 0 });
    expect(() => host.advance(tts, { phase: "in-flight", route: { ...routeTts, voice: "other" },
      dispatchedChunks: 1, settledChunks: 0 })).toThrow("pinned voice route");
    host.advance(tts, { phase: "cancelling", route: routeTts, dispatchedChunks: 1, settledChunks: 0 });
    expect(() => host.advance(tts, { phase: "cancelling", route: routeTts, dispatchedChunks: 2, settledChunks: 0 })).toThrow("cannot dispatch another chunk");
    expect(() => host.settle(tts, {
      status: "cancellation", cancelled: true, settledChunks: 2, route: routeTts,
      charge: { state: "unknown" }, message: "Stopped", finalChunkOutcome: "cancellation"
    })).toThrow("cannot dispatch another chunk");
    expect(() => host.settle(tts, {
      status: "cancellation", cancelled: true, settledChunks: 1, route: { ...routeTts, voice: "other" },
      charge: { state: "unknown" }, message: "Stopped", finalChunkOutcome: "cancellation"
    })).toThrow("pinned voice route");
    expect(() => host.advance(tts, {
      phase: "in-flight", route: routeTts, dispatchedChunks: 1, settledChunks: 0
    })).toThrow("cannot reverse");
    expect(() => host.settle(tts, {
      status: "cancellation", cancelled: true, settledChunks: 1, route: routeTts,
      charge: { state: "none" }, message: "Stopped", finalChunkOutcome: "cancellation"
    })).toThrow("charge does not match dispatch");
    const event = host.settle(tts, {
      status: "cancellation", cancelled: true, settledChunks: 1, route: routeTts,
      charge: { state: "unknown" }, message: "Stopped", finalChunkOutcome: "cancellation"
    });
    expect(event).toMatchObject({
      operationId: tts.operationId, rendererRequestId: idA, kind: "tts", phase: "settled", status: "cancellation",
      cancelled: true, dispatchedChunks: 1, settledChunks: 1, unsentChunks: 1, charge: { state: "unknown" }
    });
    expect(host.refusal(tts)).toEqual({ status: "cancellation", message: "Stopped", receipt: event });
    expect(() => host.speech(tts, reply)).toThrow("successful TTS receipt");
    const other = host.begin("tts", { rendererRequestId: idB });
    const success = host.settle(other, {
      status: "success", cancelled: false, settledChunks: 1, route: routeTts,
      charge: { state: "reported", usd: 0 }, message: null, finalChunkOutcome: "success"
    });
    expect(host.speech(other, reply)).toEqual({ status: "success", reply, receipt: success });
    expect(() => host.speech(other, { ...reply, voice: "different" })).toThrow("receipt route or chunks");
    expect(() => host.speech(other, { ...reply, chunks: 2 })).toThrow("receipt route or chunks");
    expect(success.operationId).not.toBe(event.operationId);
  });

  test("a rounded zero subtotal with an unknown chunk remains mixed, not free", () => {
    const host = new SyntheticVoiceOperations();
    const tts = host.begin("tts", { rendererRequestId: idA }, 2);
    const event = host.settle(tts, {
      status: "success", cancelled: false, settledChunks: 2, route: routeTts,
      charge: { state: "mixed", reportedUsd: 0, unknownChunks: 1 }, message: null, finalChunkOutcome: "success"
    });
    expect(event.charge).toEqual({ state: "mixed", reportedUsd: 0, unknownChunks: 1 });
    expect(host.speech(tts, { ...reply, chunks: 2 })).toMatchObject({ status: "success", receipt: event });
  });

  test("only pre-mint refusal is deliberately null; a reserved refusal has an exact terminal id", () => {
    expect(syntheticPremintRefusal("No route")).toEqual({ status: "refusal", message: "No route", receipt: null });
    const host = new SyntheticVoiceOperations();
    const reserved = host.begin("tts", { rendererRequestId: idA });
    const event = host.settle(reserved, {
      status: "refusal", cancelled: false, settledChunks: 0, route: blankRoute,
      charge: { state: "none" }, message: "No route", finalChunkOutcome: null
    });
    expect(host.refusal(reserved)).toEqual({ status: "refusal", message: "No route", receipt: event });
    expect(event).toMatchObject({ rendererRequestId: idA, operationId: 1, dispatchedChunks: 0, unsentChunks: 1 });
  });
});
