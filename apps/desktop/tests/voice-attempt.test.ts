import { describe, expect, test } from "bun:test";
import type { VoiceOperationView } from "@ai-book-studio/core/ipc";
import { VoiceAttempt } from "@ai-book-studio/app/lib/voice-attempt";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb";

function view(overrides: Partial<VoiceOperationView> = {}): VoiceOperationView {
  return {
    rendererRequestId: A,
    operationId: 12,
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
    finalChunkOutcome: null,
    ...overrides
  };
}

function settled(overrides: Partial<VoiceOperationView> = {}): VoiceOperationView {
  return view({ phase: "settled", status: "success", viewRevision: 3, charge: { state: "none" }, ...overrides });
}

describe("renderer voice attempt ownership", () => {
  test("ignores legacy, foreign, wrong-kind, wrong-operation and stale views", () => {
    const attempt = new VoiceAttempt("tts", A);
    const { rendererRequestId: _legacy, ...legacy } = view();
    expect(attempt.accept(legacy)).toBe(false);
    expect(attempt.accept(view({ rendererRequestId: B }))).toBe(false);
    expect(attempt.accept(view({ kind: "stt" }))).toBe(false);
    expect(attempt.accept(view({ operationId: 0 }))).toBe(false);
    expect(attempt.accept(view({ phase: "settled", status: null }))).toBe(false);
    expect(attempt.accept(view({ phase: "invalid" as VoiceOperationView["phase"] }))).toBe(false);
    expect(attempt.accept(view({ phase: "settled", status: "invalid" as VoiceOperationView["status"] }))).toBe(false);
    expect(attempt.operationId).toBeNull();
    expect(attempt.accept(view())).toBe(true);
    expect(attempt.operationId).toBe(12);
    expect(attempt.accept(view({ operationId: 13, viewRevision: 2 }))).toBe(false);
    expect(attempt.accept(view({ viewRevision: 1, phase: "in-flight" }))).toBe(false);
    expect(attempt.accept(view({ viewRevision: 2, phase: "in-flight" }))).toBe(true);
    expect(attempt.pending).toBe(true);
  });

  test("cancel before an own host id binds sends at most once and never for a foreign id", () => {
    const attempt = new VoiceAttempt("tts", A);
    attempt.requestCancel();
    expect(attempt.takeCancelId()).toBeNull();
    expect(attempt.accept(view({ rendererRequestId: B, operationId: 99 }))).toBe(false);
    expect(attempt.takeCancelId()).toBeNull();
    expect(attempt.accept(view())).toBe(true);
    expect(attempt.takeCancelId()).toBe(12);
    attempt.requestCancel();
    expect(attempt.takeCancelId()).toBeNull();
    expect(attempt.accept(settled({ status: "cancellation", cancelled: true }))).toBe(true);
    expect(attempt.pending).toBe(true);
    expect(attempt.finish("cancellation", settled({ status: "cancellation", cancelled: true }))).toBe(true);
    expect(attempt.cancelled).toBe(true);
    expect(attempt.pending).toBe(false);
  });

  test("a terminal notice retains ownership until invoke acknowledgment, and cannot reopen", () => {
    const attempt = new VoiceAttempt("tts", A);
    expect(attempt.accept(settled())).toBe(true);
    expect(attempt.pending).toBe(true);
    expect(attempt.accept(view({ viewRevision: 4 }))).toBe(false);
    attempt.requestCancel();
    expect(attempt.takeCancelId()).toBeNull();
    expect(attempt.finish("success", settled())).toBe(true);
    expect(attempt.pending).toBe(false);
    expect(attempt.cancelled).toBe(true);
    expect(attempt.receipt).toEqual(settled());
    expect(attempt.finish("success", settled())).toBe(false);
  });

  test("lost invoke stays inhibited until an exact terminal notice, without allowing a replay", () => {
    const attempt = new VoiceAttempt("tts", A);
    expect(attempt.accept(view())).toBe(true);
    attempt.loseInvoke();
    expect(attempt.pending).toBe(true);
    expect(attempt.accept(settled({ rendererRequestId: B }))).toBe(false);
    expect(attempt.pending).toBe(true);
    expect(attempt.accept(settled())).toBe(true);
    expect(attempt.pending).toBe(false);
    expect(attempt.finish("success", settled())).toBe(false);
    const terminalFirst = new VoiceAttempt("tts", A);
    expect(terminalFirst.accept(settled())).toBe(true);
    terminalFirst.loseInvoke();
    expect(terminalFirst.pending).toBe(false);
  });

  test("a newer terminal receipt may repeat facts, never contradict them, and cancellation suppresses delivery", () => {
    const matching = new VoiceAttempt("tts", A);
    expect(matching.accept(settled())).toBe(true);
    expect(matching.mayDeliver).toBe(false);
    expect(matching.finish("success", settled({ viewRevision: 4 }))).toBe(true);
    expect(matching.receipt?.viewRevision).toBe(4);
    expect(matching.mayDeliver).toBe(true);
    matching.requestCancel();
    expect(matching.mayDeliver).toBe(false);
    const hostCancelled = new VoiceAttempt("tts", A);
    expect(hostCancelled.finish("success", settled({ cancelled: true }))).toBe(true);
    expect(hostCancelled.mayDeliver).toBe(false);
    for (const revision of [3, 4]) {
      const conflict = new VoiceAttempt("tts", A);
      expect(conflict.accept(settled())).toBe(true);
      expect(conflict.finish("success", settled({ viewRevision: revision, charge: { state: "unknown" } }))).toBe(false);
      expect(conflict.mayDeliver).toBe(false);
      expect(conflict.receipt).toEqual(settled());
    }
  });

  test("only an unbound pre-mint refusal may finish without a receipt", () => {
    const refused = new VoiceAttempt("tts", A);
    expect(refused.finish("refusal", null)).toBe(true);
    expect(refused.pending).toBe(false);
    for (const status of ["success", "failure", "cancellation"] as const) {
      const unknown = new VoiceAttempt("tts", A);
      expect(unknown.finish(status, null)).toBe(false);
      expect(unknown.pending).toBe(true);
    }
    const bound = new VoiceAttempt("tts", A);
    expect(bound.accept(view())).toBe(true);
    expect(bound.finish("refusal", null)).toBe(false);
    expect(bound.pending).toBe(true);
  });

  test("a mismatched terminal invoke receipt cannot authorize text or audio", () => {
    const attempt = new VoiceAttempt("tts", A);
    expect(attempt.accept(view())).toBe(true);
    expect(attempt.finish("success", settled({ operationId: 99 }))).toBe(false);
    expect(attempt.pending).toBe(true);
    expect(attempt.accept(settled())).toBe(true);
    expect(attempt.pending).toBe(false);
    const stt = new VoiceAttempt("stt", A);
    expect(stt.finish("success", settled())).toBe(false);
    expect(stt.pending).toBe(true);
    const wrongStatus = new VoiceAttempt("tts", A);
    expect(wrongStatus.finish("success", settled({ status: "failure" }))).toBe(false);
    expect(wrongStatus.pending).toBe(true);
  });

  test("rejects malformed or noncanonical correlation ids rather than minting locally-authorized ids", () => {
    expect(() => new VoiceAttempt("tts", A.toUpperCase())).toThrow();
    expect(() => new VoiceAttempt("tts", A + "\n")).toThrow();
    expect(() => new VoiceAttempt("tts", "")).toThrow();
  });
});
