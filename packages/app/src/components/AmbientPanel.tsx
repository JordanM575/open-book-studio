import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Mic, MicOff, Pause, Play, Square, Volume2 } from "lucide-react";
import type { AmbientStatus } from "@ai-book-studio/core/agent/ambient";
import type { AgentEvent } from "@ai-book-studio/core/agent";
import { Button } from "@ai-book-studio/ui/button";
import { NativeSelect, NativeSelectOption } from "@ai-book-studio/ui/components/native-select";
import { must } from "../lib/utils";
import { useSpeech } from "../hooks/use-speech";
import { useDictation } from "../hooks/use-dictation";
import { voiceReceiptLine, playbackStoppedLine } from "../lib/voice-receipt";

interface Props {
  bookId: string;
  /** The open chapter, so "where you are" is the chapter on screen rather than the last one. */
  chapterId: string | null;
  /** The chapter the author is looking at, so "read it" means this one. */
  chapterTitle: string;
  /** The chapter's text, so it can be read aloud without another round trip. */
  chapterContent: string;
  /** Changes when Settings has saved a voice choice or changed a connection. */
  voiceStatusRevision?: number;
  /** The next chapter, when there is one. */
  onNextChapter: () => void;
  /** One of this strip's turns, or its undo, may have changed chapters, so the workspace reloads them. */
  onChanged?: (() => Promise<void> | void) | undefined;
  /** Something went wrong. */
  onNotice: (error: unknown) => void;
}

/**
 * The minimal mode.
 *
 * The chat panel is for talking to the agent. This is for the rest of the time: a strip that
 * knows where you are in the book, says it out loud when you ask, offers to read the prose, and
 * takes a sentence when you have something to say.
 *
 * It is deliberately small. The status is one line, the actions are the studio's own verbs, and
 * everything it says is also on the screen.
 *
 * The microphone is the hands-free path: press it, speak, and the sentence goes to the agent
 * without a keyboard. What was heard is shown before it is sent, so a misheard word is something
 * the author can see rather than something that quietly changed their book.
 */
export function AmbientPanel({
  bookId,
  chapterId,
  chapterTitle,
  chapterContent,
  voiceStatusRevision,
  onNextChapter,
  onChanged,
  onNotice
}: Props) {
  const [status, setStatus] = useState<AmbientStatus | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const [note, setNote] = useState("");
  // Keep the settled facts visible even if a later speech/status operation fails.
  const [outcomeNote, setOutcomeNote] = useState("");
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const busyRef = useRef(false);
  const stoppingRef = useRef(false);
  const stopConfirmedRef = useRef(false);
  const turnRef = useRef<string | null>(null);
  /** Whether the turn that just finished was spoken to, so its answer is spoken back. */
  const spokenRef = useRef(false);
  /** The answer so far. It is in state for the screen, and here for the handler that speaks it. */
  const replyRef = useRef("");
  // Read through a ref for the same reason: the event handler is not reinstalled for it.
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const speech = useSpeech(voiceStatusRevision);
  const voiceAvailabilityId = useId();
  const unavailableDeviceVoice = speech.deviceVoiceURI !== null &&
    !speech.deviceVoices.some((voice) => voice.uri === speech.deviceVoiceURI) ? speech.deviceVoiceURI : null;
  const showReadingControl = speech.speaking || speech.paused;
  const whereButton = useRef<HTMLButtonElement>(null);
  const actionsToggle = useRef<HTMLButtonElement>(null);
  const removedWithFocus = useRef<HTMLButtonElement | null>(null);
  const readingControlRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      // Ref cleanup runs before removal, while the browser can still identify the focused button.
      removedWithFocus.current = button.ownerDocument.activeElement === button ? button : null;
    };
  }, []);
  useLayoutEffect(() => {
    const removed = removedWithFocus.current;
    removedWithFocus.current = null;
    if (showReadingControl || !removed || removed.isConnected) return;
    const ownerDocument = removed.ownerDocument;
    if (ownerDocument.activeElement !== ownerDocument.body) return;
    const where = whereButton.current;
    const destination = where && !where.disabled ? where : actionsToggle.current;
    destination?.focus();
  }, [showReadingControl]);
  const [heard, setHeard] = useState<string | null>(null);

  useEffect(() => {
    if (speech.error) setNote(speech.error);
  }, [speech.error]);

  /*
   * The microphone.
   *
   * A transcript is put on screen and sent in the same breath, because the point of holding a
   * button and speaking is not to then press another one. It is shown first, and the reply is
   * spoken back, so the loop closes: speak, hear what was heard, hear the answer.
   */
  const dictation = useDictation({
    onText: (text) => {
      setHeard(text);
      setInput("");
      void ask(text, { spoken: true });
    },
    onError: (error) => {
      setNote(error.message);
    }
  });

  const refresh = useCallback(async (): Promise<AmbientStatus | null> => {
    try {
      const next = await must(window.studio.agent.ambient(bookId, chapterId));
      setStatus(next);
      return next;
    } catch (error) {
      onNotice(error);
      return null;
    }
  }, [bookId, chapterId, onNotice]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A saved change to the open chapter moves its word count, so the line follows it a moment later.
  const savedContent = useRef(chapterContent);
  useEffect(() => {
    if (savedContent.current === chapterContent) return;
    savedContent.current = chapterContent;
    const timer = window.setTimeout(() => void refresh(), 600);
    return () => window.clearTimeout(timer);
  }, [chapterContent, refresh]);

  // The agent's own voice, heard as it happens. It is reinstalled when the speaking function changes,
  // so the answer is spoken through the voice service once that has loaded.
  useEffect(() => {
    const unsubscribe = window.studio.agent.onEvent((event: AgentEvent) => {
      // A turn from the chat can change the book too, so the line catches up when any turn ends.
      if (event.turnId !== turnRef.current) {
        if (event.type === "done") void refresh();
        return;
      }
      if (event.type === "stopping") {
        stoppingRef.current = true;
        stopConfirmedRef.current = true;
        setStopping(true);
        setNote("Stopping… Waiting for in-flight work to settle.");
      } else if (event.type === "text") {
        replyRef.current += event.delta;
        setReply(replyRef.current);
      } else if (event.type === "done" || event.type === "stopped" || event.type === "error") {
        // Only the matching terminal releases ownership. Late events and Stop replies cannot
        // change this outcome or a later turn, including before React has rendered again.
        turnRef.current = null;
        busyRef.current = false;
        stoppingRef.current = false;
        stopConfirmedRef.current = false;
        setStopping(false);
        setRunning(false);
        setStatus((current) => (current ? { ...current, working: false } : current));
        const summary = terminalNote(event);
        setOutcomeNote(summary);
        setNote("");
        if (event.type === "done") {
          replyRef.current = event.text ?? replyRef.current;
          setReply(replyRef.current);
        }
        void refresh();
        if (event.type !== "error" || event.changed) void changedRef.current?.();
        /*
         * In the hands-free loop the answer is spoken as well as shown, because the author is not
         * looking at the screen — that is what makes it hands-free. The text stays on screen for
         * anyone who cannot hear it, which is why this is additive rather than a replacement.
         */
        if (spokenRef.current) {
          spokenRef.current = false;
          void speech.speak(event.type === "done"
            ? [replyRef.current.trim() || "Done.", event.persistenceError].filter(Boolean).join(" ")
            : summary);
        }
      }
    });
    return unsubscribe;
  }, [refresh, speech.speak]);

  const ask = useCallback(
    async (prompt: string, options: { spoken?: boolean } = {}) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setRunning(true);
      stoppingRef.current = false;
      stopConfirmedRef.current = false;
      setStopping(false);
      replyRef.current = "";
      setReply("");
      setNote("");
      setOutcomeNote("");
      try {
        const started = await window.studio.agent.start({ bookId, prompt, mode: "edit" });
        if (!started.ok) {
          throw Object.assign(new Error(started.error.message), { code: started.error.code });
        }
        turnRef.current = started.data.turnId;
        // Only a turn that actually started can be spoken back, so the flag is set once it has.
        spokenRef.current = options.spoken === true;
        setStatus((current) => (current ? { ...current, working: true } : current));
      } catch (error) {
        busyRef.current = false;
        setRunning(false);
        setNote(error instanceof Error ? error.message : String(error));
        onNotice(error);
      }
    },
    [bookId, onNotice]
  );

  const readAloud = useCallback(() => {
    const text = chapterContent.trim();
    if (!text) {
      setNote("There is nothing to read in this chapter yet.");
      return;
    }
    setNote("");
    void speech.speak(`${chapterTitle}. ${text}`, chapterTitle);
  }, [chapterContent, chapterTitle, speech]);

  // Asked out loud, the answer is read fresh, so it is never a line from before the last change.
  const whereAmI = useCallback(async () => {
    setNote("");
    const fresh = (await refresh()) ?? status;
    if (!fresh) return;
    void speech.speak(fresh.say);
  }, [refresh, status, speech]);

  const undo = useCallback(async () => {
    if (busyRef.current) return;
    try {
      // The strip names no turn: it undoes the book's newest change on purpose, whoever made it.
      const result = await must(window.studio.agent.undoLast(bookId));
      const restored = `Restored ${result.restored} chapter${result.restored === 1 ? "" : "s"}`;
      const notes = result.notes?.length ? ` ${result.notes.join(" ")}` : "";
      // A skipped chapter changed during or after the turn and was left alone, so it is never "nothing".
      setNote(
        (result.skipped > 0
          ? `${restored}, but skipped ${result.skipped}. Review the remaining changes.`
          : result.restored > 0
            ? `${restored}.`
            : "There was nothing to restore.") + notes
      );
      await changedRef.current?.();
      await refresh();
    } catch (error) {
      onNotice(error);
    }
  }, [bookId, onNotice, refresh]);

  const stop = useCallback(async () => {
    const turnId = turnRef.current;
    if (!turnId || stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    setNote("Stopping… Waiting for in-flight work to settle.");
    try {
      await must(window.studio.agent.stop(turnId));
    } catch (error) {
      if (turnRef.current !== turnId) return;
      // A failed request is not a terminal, nor proof that an already received host Stop failed.
      stoppingRef.current = stopConfirmedRef.current;
      setStopping(stopConfirmedRef.current);
      const detail = error instanceof Error ? error.message : String(error);
      setNote(stopConfirmedRef.current
        ? `Stopping… Waiting for in-flight work to settle. The Stop reply failed: ${detail}`
        : `Stop could not be confirmed: ${detail} The turn is still owned; try Stop again.`);
      onNotice(error);
    }
  }, [onNotice]);

  const send = useCallback(() => {
    const text = input.trim();
    if (!text || busyRef.current) return;
    setInput("");
    void ask(text);
  }, [ask, input]);

  const actions = status?.actions ?? [];
  const dictating = dictation.state === "recording";
  const transcribing = dictation.state === "transcribing" || dictation.state === "cancelling";
  // The voice receipt is its own line, never folded into the agent note: a stop is not a failure,
  // and an unreported charge is not a free one.
  const voiceReceipt = speech.receipt ?? dictation.receipt;
  const voiceReceiptText = voiceReceipt
    ? speech.playbackStopped && voiceReceipt === speech.receipt
      ? playbackStoppedLine(voiceReceipt)
      : voiceReceiptLine(voiceReceipt)
    : null;
  const synthesising = speech.phase === "synthesizing" || speech.phase === "cancelling";
  const speaking = synthesising || speech.phase === "playing" || speech.phase === "paused";

  return (
    <section
      className="glass mx-3 mb-2 rounded-[var(--corner-xl)] px-4 py-3"
      aria-label="The writing agent, in brief"
      data-testid="ambient-panel"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p
            className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground"
            data-testid="ambient-line"
          >
            {status?.say ?? "Looking at your book…"}
          </p>
          <p
            className="mt-1 wrap-anywhere text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground empty:mt-0"
            role="status"
            aria-live="polite"
            data-testid="ambient-reading-source"
          >
            {speech.readingChapterTitle === null ? null : `Reading from “${speech.readingChapterTitle}”`}
          </p>
          {reply ? (
            <p
              className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]"
              data-testid="ambient-reply"
            >
              {reply}
            </p>
          ) : null}
          {heard ? (
            <p
              className="mt-1 text-(length:--text-caption-size) text-muted-foreground"
              data-testid="ambient-heard"
            >
              Heard: “{heard}”
            </p>
          ) : null}
          {outcomeNote || note ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" role="status" data-testid="ambient-note">
              {[outcomeNote, note].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          {voiceReceiptText ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" role="status" data-testid="ambient-voice-receipt">
              {voiceReceiptText}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {showReadingControl ? (
            <Button
              ref={readingControlRef}
              variant="ghost"
              size="icon"
              onClick={() => {
                if (speech.paused) speech.resume();
                else speech.pause();
              }}
              aria-label={speech.paused ? "Resume reading" : "Pause reading"}
              title={speech.paused ? "Resume reading" : "Pause reading"}
              data-testid="ambient-pause"
            >
              {speech.paused ? <Play size={16} /> : <Pause size={16} />}
            </Button>
          ) : null}
          {speaking ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => speech.cancel()}
              aria-label="Stop speaking"
              title={synthesising ? "Stop the speaking request" : "Stop playback"}
              disabled={speech.phase === "cancelling"}
              data-testid="ambient-stop-speaking"
            >
              <Square size={16} />
            </Button>
          ) : null}
          <Button
            ref={whereButton}
            variant="ghost"
            size="icon"
            onClick={whereAmI}
            disabled={!status}
            aria-label="Say where you are"
            title="Say where you are"
            data-testid="ambient-where"
          >
            <Volume2 size={16} />
          </Button>
          <Button
            ref={actionsToggle}
            variant="ghost"
            size="icon"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            aria-label={expanded ? "Hide the agent's actions" : "Show the agent's actions"}
            title={expanded ? "Hide the agent's actions" : "Show the agent's actions"}
            data-testid="ambient-toggle"
          >
            {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </Button>
        </div>
      </div>

      {expanded ? (
        <div className="mt-3 border-t border-border pt-3">
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <Button
                key={action.id}
                variant={action.id === "read_aloud" ? "primary" : "secondary"}
                size="sm"
                disabled={action.id === "stop" ? !running || stopping : !action.available || running}
                title={action.id === "stop" && running ? "Stop this turn" : action.available ? action.spoken : action.why}
                data-testid={`ambient-action-${action.id}`}
                onClick={() => {
                  if (action.id === "read_aloud") readAloud();
                  else if (action.id === "where_am_i") void whereAmI();
                  else if (action.id === "next_chapter") onNextChapter();
                  else if (action.id === "undo") void undo();
                  else if (action.id === "stop") void stop();
                  else if (action.id === "keep_going") void ask("Carry on with the next scene, in the author's voice.");
                }}
              >
                {action.label}
              </Button>
            ))}
          </div>

          <div className="mt-3 flex items-center gap-2">
            <Button
              variant={dictating ? "primary" : "secondary"}
              size="icon"
              onClick={() => {
                if (dictating) {
                  dictation.stop();
                } else if (transcribing) {
                  dictation.cancel();
                } else {
                  setHeard(null);
                  void dictation.start();
                }
              }}
              // Disabled only before the request can be cancelled; mid-transcription the same
              // press asks the host to stop the request without sending anything further.
              disabled={(dictation.state === "requesting" || dictation.state === "cancelling") || running}
              aria-label={dictating ? "Stop and send what you said" : transcribing ? "Stop transcription" : "Speak to the agent"}
              aria-pressed={dictating}
              title={
                dictation.state === "requesting"
                  ? "Waiting for the microphone…"
                  : transcribing
                    ? "Stop the transcription request"
                    : dictating
                      ? "Stop and send"
                      : "Speak to the agent"
              }
              data-testid="ambient-mic"
            >
              {dictating ? <MicOff size={14} /> : transcribing ? <Square size={14} /> : <Mic size={14} />}
            </Button>
            <input
              className="min-w-0 flex-1 rounded-[var(--corner-md)] border border-border bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size) outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
              placeholder="Type what you want"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  send();
                }
              }}
              aria-label="Tell the agent"
              data-testid="ambient-input"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={send}
              disabled={running || !input.trim()}
              data-testid="ambient-send"
            >
              <Mic size={14} />
              Tell it
            </Button>
          </div>
          {dictation.state !== "idle" ? (
            <p className="mt-2 text-(length:--text-caption-size) text-muted-foreground" data-testid="ambient-dictation">
              {dictation.state === "requesting"
                ? "Waiting for the microphone…"
                : dictation.state === "transcribing"
                  ? "Turning what you said into text…"
                  : dictation.state === "cancelling"
                    ? "Stopping…"
                    : `Listening… ${(dictation.elapsedMs / 1000).toFixed(1)}s`}
            </p>
          ) : null}
          <div className="mt-3 space-y-2" data-testid="ambient-reading-options">
            <p className="text-(length:--text-caption-size) font-medium text-muted-foreground">Read-aloud options</p>
            <label className="flex items-center gap-2 text-(length:--text-caption-size)">
              <span>Speed</span>
              <input
                type="range"
                min={0.25}
                max={4}
                step={0.25}
                value={speech.speed}
                onChange={(event) => speech.setSpeed(Number(event.target.value))}
                aria-label="Reading speed"
                data-testid="ambient-reading-speed"
                className="h-6 min-w-0 flex-1 accent-[var(--primary)]"
              />
              <span>{speech.speed}×</span>
            </label>
            {speech.deviceVoices.length > 0 || unavailableDeviceVoice !== null ? (
              <label className="flex items-center gap-2 text-(length:--text-caption-size)">
                <span>Computer voice</span>
                <NativeSelect
                  value={speech.deviceVoiceURI ?? ""}
                  onChange={(event) => {
                    const uri = event.target.value;
                    if (uri === "" || speech.deviceVoices.some((voice) => voice.uri === uri)) {
                      speech.setDeviceVoiceURI(uri || null);
                    }
                  }}
                  aria-label="Computer voice for reading"
                  aria-describedby={unavailableDeviceVoice !== null ? voiceAvailabilityId : undefined}
                  data-testid="ambient-reading-voice"
                  className="min-w-0 flex-1"
                >
                  <NativeSelectOption value="">Device default</NativeSelectOption>
                  {unavailableDeviceVoice !== null ? (
                    <NativeSelectOption value={unavailableDeviceVoice} disabled>Selected voice unavailable</NativeSelectOption>
                  ) : null}
                  {speech.deviceVoices.map((voice) => (
                    <NativeSelectOption key={voice.uri} value={voice.uri}>
                      {voice.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            ) : null}
            <p
              id={voiceAvailabilityId}
              role="status"
              data-testid="ambient-reading-voice-status"
              className={unavailableDeviceVoice !== null ? "text-(length:--text-caption-size) text-muted-foreground" : "sr-only"}
            >
              {unavailableDeviceVoice !== null
                ? "Your selected computer voice is no longer available locally. Your choice is kept. Choose an available local voice or Device default before using a computer voice."
                : ""}
            </p>
            <p className="text-(length:--text-caption-size) text-muted-foreground">
              Speed applies to read-aloud and spoken replies. The computer voice applies when no
              speaking service is selected; a provider voice is chosen in Settings. These choices
              stay on this screen and are not sent to the agent.
            </p>
          </div>
          {speech.using === "device" ? (
            <p className="mt-2 text-(length:--text-caption-size) text-muted-foreground">
              Speaking with this computer&apos;s own voice. Choose a provider, model and voice in Settings for read-aloud and spoken replies.
            </p>
          ) : null}
          {speech.statusMessage ? (
            <p className="mt-2 text-(length:--text-caption-size) text-muted-foreground">
              {speech.statusMessage}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function terminalNote(event: Extract<AgentEvent, { type: "done" | "stopped" | "error" }>): string {
  const changed = event.changed ?? 0;
  return [
    event.type === "error" ? event.message : event.type === "stopped" ? "Stopped" : "Done",
    `${changed} ${changed === 1 ? "chapter" : "chapters"} changed`,
    changed > 0 ? event.undoAvailable === true ? "undo available"
      : event.undoAvailable === false ? "no undo checkpoint" : "undo availability not confirmed" : "",
    event.persistenceError
  ].filter(Boolean).join(" · ");
}
