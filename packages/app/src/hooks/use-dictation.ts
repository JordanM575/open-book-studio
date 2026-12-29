import { useCallback, useEffect, useRef, useState } from "react";
import { speechModels } from "@ai-book-studio/core/providers/speech";
import type { TranscriptionSelection } from "@ai-book-studio/core/providers/voice-preferences";
import type { VoiceOperationView } from "@ai-book-studio/core/ipc";
import { recordedBlobToWav } from "../lib/audio";

export type DictationState = "idle" | "requesting" | "recording" | "transcribing" | "cancelling";

export interface DictationOptions {
  onText: (text: string) => void;
  onError: (error: Error) => void;
  /** Called synchronously once Start has been admitted, before the readiness check. */
  onAttempt?: (() => void) | undefined;
  /** Advisory notification only; it cannot admit, cancel or settle an operation. */
  onLocalActivityChange?: (() => void) | undefined;
  /** Meta accepts at most ten minutes. */
  maxMs?: number;
}

const MAX_DICTATION_MS = 10 * 60 * 1000;
const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

/** Read local settings only; the main process still validates the selection before sending audio. */
export async function dictationReadiness(): Promise<
  | { available: true; reason: string; selection: TranscriptionSelection }
  | { available: false; reason: string }
> {
  const voice = window.studio?.voice;
  if (!voice) return { available: false, reason: "Voice dictation is available in the desktop app." };
  try {
    const settings = await voice.settings();
    if (!settings.ok) return { available: false, reason: settings.error.message };
    const selected = settings.data.transcription;
    if (!selected.connectionId || !selected.model) {
      return { available: false, reason: "Choose a transcription connection and model in Settings before using dictation." };
    }
    const connections = await voice.connections();
    if (!connections.ok) return { available: false, reason: connections.error.message };
    const connection = connections.data.find((entry) => entry.id === selected.connectionId);
    if (!connection || !speechModels(connection.provider).some((choice) => choice.id === selected.model)) {
      return { available: false, reason: "The selected transcription connection or model is unavailable. Choose another in Settings." };
    }
    return {
      available: true,
      reason: "Dictate using the selected transcription service.",
      selection: { connectionId: selected.connectionId, model: selected.model }
    };
  } catch {
    return { available: false, reason: "Voice settings could not be read. Try again." };
  }
}

/**
 * Microphone lifecycle for one dictation. It records, converts to the WAV Meta accepts and calls
 * the desktop transcription service. The hook never persists audio and stops every track on exit.
 */
export function useDictation({ onText, onError, onAttempt, onLocalActivityChange, maxMs = MAX_DICTATION_MS }: DictationOptions) {
  const [state, setRenderedState] = useState<DictationState>("idle");
  const localPhase = useRef<DictationState>("idle");
  const mounted = useRef(true);
  const localActivityNotify = useRef(onLocalActivityChange);
  localActivityNotify.current = onLocalActivityChange;
  const notifyLocalActivity = useCallback(() => {
    if (!mounted.current) return;
    try { localActivityNotify.current?.(); } catch { /* Presentation only. */ }
  }, []);
  const setState = useCallback((next: DictationState) => {
    localPhase.current = next;
    setRenderedState(next);
    notifyLocalActivity();
  }, [notifyLocalActivity]);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [receipt, setReceipt] = useState<VoiceOperationView | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const startedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const attempt = useRef(0);
  const starting = useRef(false);
  // A canceled attempt can still be waiting for a permission/result. Its late
  // completion is already handled by the existing attempt fence; do not attest idle meanwhile.
  const pendingStarts = useRef(0);
  const pendingTranscriptions = useRef(0);
  /** The host's public id for the in-flight transcription, learned from the operation event. */
  const operationId = useRef<number | null>(null);
  const operationRevision = useRef(0);
  /** True between the transcribe call and its resolution; a starting event may belong to us. */
  const expectingOperation = useRef(false);
  /** A stop was pressed before the host announced the operation; cancel as soon as it does. */
  const cancelArmed = useRef(false);
  /** Positive current local lifecycle observation only; not global/provider settlement. */
  const readLocalIdle = useCallback(() => mounted.current && localPhase.current === "idle" &&
    !starting.current && pendingStarts.current === 0 && pendingTranscriptions.current === 0 &&
    recorder.current === null && stream.current === null && timer.current === null &&
    operationId.current === null && !expectingOperation.current && !cancelArmed.current, []);

  const clearTimer = useCallback(() => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  }, []);

  const release = useCallback(() => {
    stream.current?.getTracks().forEach((track) => {
      track.stop();
    });
    stream.current = null;
  }, []);

  // Operation events from the host: adopt the minted id, keep the newest view, settle at the end.
  useEffect(() => {
    const onOperation = window.studio?.voice?.onOperation;
    if (!onOperation) return undefined;
    return onOperation((view) => {
      if (view.kind !== "stt") return;
      if (operationId.current === null) {
        if (view.phase !== "starting" || !expectingOperation.current) return;
        operationId.current = view.operationId;
        operationRevision.current = view.viewRevision;
        // The author pressed Stop before the host minted the id; cancel right now.
        if (cancelArmed.current) {
          cancelArmed.current = false;
          void window.studio?.voice?.cancel?.({ operationId: view.operationId })?.catch(() => {});
          if (mounted.current) setState("cancelling");
        }
        return;
      }
      if (view.operationId !== operationId.current) return;
      if (view.viewRevision <= operationRevision.current) return;
      operationRevision.current = view.viewRevision;
      if (view.phase === "cancelling") {
        if (mounted.current) setState("cancelling");
        return;
      }
      if (view.phase === "settled") {
        setReceipt(view);
        operationId.current = null;
        cancelArmed.current = false;
        expectingOperation.current = false;
        if (mounted.current) {
          setState("idle");
          setElapsedMs(0);
        }
      }
    });
  }, [setState]);

  const fail = useCallback(
    (message: string) => {
      if (!mounted.current) return;
      starting.current = false;
      cancelArmed.current = false;
      operationId.current = null;
      setState("idle");
      setElapsedMs(0);
      onError(new Error(message));
    },
    [onError, setState]
  );

  const stop = useCallback(() => {
    const active = recorder.current;
    if (!active || active.state === "inactive") return;
    active.stop();
  }, []);

  // Ask the host to cancel the in-flight transcription, if there is one. The host keeps the id;
  // the renderer may only ask for the stop to happen.
  const cancelHostRequest = useCallback(() => {
    const id = operationId.current;
    if (id === null) return;
    void window.studio?.voice?.cancel?.({ operationId: id })?.catch(() => {});
  }, []);

  const cancel = useCallback(() => {
    attempt.current += 1;
    starting.current = false;
    clearTimer();
    const active = recorder.current;
    recorder.current = null;
    if (active && active.state !== "inactive") active.stop();
    release();
    if (operationId.current !== null || expectingOperation.current) {
      cancelArmed.current = true;
      cancelHostRequest();
      if (mounted.current) setState("cancelling");
      return;
    }
    cancelArmed.current = false;
    if (mounted.current) {
      setState("idle");
      setElapsedMs(0);
    }
  }, [cancelHostRequest, clearTimer, release, setState]);

  const start = useCallback(async () => {
    if (state !== "idle" && state !== "cancelling") return;
    if (starting.current) return;
    starting.current = true;
    pendingStarts.current += 1;
    try {
    onAttempt?.();
    cancelArmed.current = false;
    operationId.current = null;
    operationRevision.current = 0;
    expectingOperation.current = false;
    setReceipt(null);
    const current = ++attempt.current;
    setState("requesting");
    const readiness = await dictationReadiness();
    if (current !== attempt.current || !mounted.current) return;
    if (!readiness.available) {
      starting.current = false;
      fail(readiness.reason);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      starting.current = false;
      fail("This build cannot record audio. Voice dictation needs the desktop app.");
      return;
    }
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
      });
    } catch (error) {
      if (current !== attempt.current || !mounted.current) return;
      starting.current = false;
      const name = error instanceof Error ? error.name : "";
      fail(
        name === "NotAllowedError"
          ? "Microphone access was denied. Allow it in System Settings and try again."
          : "The microphone could not be opened. Check that it is connected and not in use."
      );
      return;
    }
    if (current !== attempt.current || !mounted.current) {
      media.getTracks().forEach((track) => {
        track.stop();
      });
      return;
    }
    stream.current = media;
    let active: MediaRecorder;
    try {
      const mimeType = MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
      active = mimeType ? new MediaRecorder(media, { mimeType }) : new MediaRecorder(media);
    } catch {
      release();
      fail("The microphone could not start recording. Try again.");
      return;
    }
    const chunks: Blob[] = [];
    recorder.current = active;
    active.addEventListener("dataavailable", (event) => {
      if (current === attempt.current && event.data.size > 0) chunks.push(event.data);
    });
    active.addEventListener("stop", () => {
      // A cancelled recorder may deliver its stop event after a new recording has started.
      if (current !== attempt.current || !mounted.current) {
        chunks.length = 0;
        return;
      }
      clearTimer();
      release();
      recorder.current = null;
      const recorded = new Blob(chunks, { type: active.mimeType || "audio/webm" });
      chunks.length = 0;
      if (recorded.size === 0) {
        fail("The recording was empty. Try again and speak after the microphone starts.");
        return;
      }
      pendingTranscriptions.current += 1;
      void (async () => {
        if (mounted.current) setState("transcribing");
        try {
          if (!window.studio.voice) {
            throw new Error("Voice dictation is available in the desktop app.");
          }
          const wav = await recordedBlobToWav(recorded);
          if (current !== attempt.current || !mounted.current) return;
          expectingOperation.current = true;
          const result = await window.studio.voice.transcribe({
            audio: wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer,
            expectedSelection: readiness.selection
          });
          if (current !== attempt.current || !mounted.current) return;
          expectingOperation.current = false;
          operationId.current = null;
          cancelArmed.current = false;
          starting.current = false;
          if (!result.ok) {
            setState("idle");
            setElapsedMs(0);
            onError(new Error(result.error.message));
            return;
          }
          const outcome = result.data;
          setReceipt(outcome.receipt);
          setState("idle");
          setElapsedMs(0);
          if (outcome.status === "success") {
            if (!outcome.transcript.text) {
              onError(new Error("No speech was detected. Try again a little closer to the microphone."));
              return;
            }
            onText(outcome.transcript.text);
            return;
          }
          // A refusal or failure surfaces once; a cancel is a deliberate stop, not an error.
          if (outcome.status === "refusal" || outcome.status === "failure") {
            onError(new Error(outcome.message));
          }
        } catch (error) {
          if (current !== attempt.current || !mounted.current) return;
          fail(error instanceof Error ? error.message : String(error));
        } finally {
          pendingTranscriptions.current -= 1;
          notifyLocalActivity();
        }
      })();
    });

    startedAt.current = Date.now();
    setElapsedMs(0);
    setState("recording");
    try {
      active.start(500);
    } catch {
      recorder.current = null;
      release();
      fail("The microphone could not start recording. Try again.");
      return;
    }
    timer.current = setInterval(() => {
      const elapsed = Date.now() - startedAt.current;
      if (mounted.current) setElapsedMs(elapsed);
      if (elapsed >= maxMs) stop();
    }, 250);
    } finally {
      pendingStarts.current -= 1;
      notifyLocalActivity();
    }
  }, [clearTimer, fail, maxMs, notifyLocalActivity, onAttempt, onError, onText, release, setState, state, stop]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      attempt.current += 1;
      starting.current = false;
      cancelArmed.current = false;
      operationId.current = null;
      clearTimer();
      const active = recorder.current;
      recorder.current = null;
      if (active && active.state !== "inactive") active.stop();
      release();
    };
  }, [clearTimer, release]);

  return { state, elapsedMs, start, stop, cancel, receipt, readLocalIdle };
}
