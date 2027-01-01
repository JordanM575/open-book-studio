import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Mic, MicOff, Pause, Play, Square, Volume2 } from "lucide-react";
import { createPortal } from "react-dom";
import { FloatingVoiceAvatarIndicator, type VoiceAvatarMeasurement } from "./FloatingVoiceAvatarIndicator";
import { FloatingVoiceConversationBubbles, FloatingVoiceConversationLayer, type FloatingVoiceLayerProbeReceipt, type FloatingVoiceLayerRefusal, type FloatingVoiceLayerTerminalNoFit, type FloatingVoiceMessage } from "./FloatingVoiceConversationLayer";
import type { AmbientConversationEmptySurfaceRefusal, AmbientConversationGeometryDiagnostic, AmbientConversationGeometryStage, AmbientConversationLayerPlacement, AmbientConversationTargetRole } from "../lib/ambient-conversation-placement";
import { useAmbientIdleAvatar, type RetainedEmptyAvatarRefusal } from "../hooks/use-ambient-idle-avatar";
import { useAmbientIdleMore } from "../hooks/use-ambient-idle-more";
import { captureCheckedEmptyAmbientReceipt, type CheckedEmptyAmbientReceipt } from "../lib/checked-empty-ambient-receipt";
import { createCompactConversationRegistry } from "../lib/compact-conversation-registry";
import type { AmbientIdleMoreAccess } from "../lib/ambient-idle-more";
import type { AmbientStatus } from "@ai-book-studio/core/agent/ambient";
import type { AgentEvent } from "@ai-book-studio/core/agent";
import { Button } from "@ai-book-studio/ui/button";
import { NativeSelect, NativeSelectOption } from "@ai-book-studio/ui/components/native-select";
import { must } from "../lib/utils";
import { useSpeech } from "../hooks/use-speech";
import { useDictation } from "../hooks/use-dictation";
import { voiceReceiptLine, playbackStoppedLine } from "../lib/voice-receipt";

export type AmbientLandscapeIdleFailure = "owner-dead" | "bridge-replaced" | "bridge-owner" | "bridge-retired" |
  "proof-missing" | "bridge-read-missing" | "bridge-read-scope" | "bridge-read-owner" | "bridge-read-stale" |
  "proof-scope" | "committed-scope" | "proof-anchor" | "anchor-replaced" | "anchor-detached" | "anchor-focused" |
  "proof-bridge" | "bridge-current" | "proof-read" | "attempted" | "floating-open" | "busy" | "stopping" |
  "start-unconfirmed" | "turn" | "floating-turn" | "local-ops" | "dictation" | "draft" | "caret" | "reply";
export type AmbientLandscapeIdleObservation = { failure: AmbientLandscapeIdleFailure | null };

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
  /** The actual Workspace More owner may supply a checked idle-only fallback. */
  moreAccess?: AmbientIdleMoreAccess | undefined;
  /** Read-only current local owner admission for a new workspace navigation modal. */
  registerLandscapeModalSafety?: ((read: (observation?: AmbientLandscapeIdleObservation) => boolean,
    readCheckedEmptyOwner?: () => object | null) => () => void) | undefined;
  /** Exact committed parent saved-empty observation; neither fact grants presentation authority. */
  emptyParentVisit?: object | null | undefined;
  readCheckedEmptyParentVisit?: (() => object | null) | undefined;
  onLandscapeModalSafetyChange?: (() => void) | undefined;
  /** Exact currently checked nonmodal Workspace navigation surface, not a modal exemption. */
  readCheckedLandscapeMenu?: (() => HTMLElement | null) | undefined;
  /** Actual parent current-editor observation; unknown cannot permit intentional overlap. */
  readEditorComposing?: (() => boolean | null) | undefined;
  /** The next chapter, when there is one. */
  onNextChapter: () => void;
  /** One of this strip's turns, or its undo, may have changed chapters, so the workspace reloads them. */
  onChanged?: (() => Promise<void> | void) | undefined;
  /** Something went wrong. */
  onNotice: (error: unknown) => void;
}

const unavailableVoiceMessage = "Your selected computer voice is no longer available locally. Your choice is kept. Choose an available local voice or Device default before using a computer voice.";

const ambientActionIds: ReadonlySet<string> = new Set([
  "read_aloud", "keep_going", "stop", "next_chapter", "undo", "where_am_i"
]);

// The transport is typed, but an absent/malformed result is not an idle receipt. Do not
// adopt its text or actions. A different chapter may be the host's fallback, not this view.
function checkedAmbientStatus(value: unknown, bookId: string, chapterId: string | null): AmbientStatus | null {
  const record = (candidate: unknown): candidate is Record<string, unknown> =>
    !!candidate && typeof candidate === "object" && !Array.isArray(candidate);
  const text = (candidate: unknown): candidate is string => typeof candidate === "string";
  const nonempty = (candidate: unknown): candidate is string => text(candidate) && candidate.trim().length > 0;
  const count = (candidate: unknown): candidate is number =>
    typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0;
  try {
    if (!record(value) || !record(value.book) || value.book.id !== bookId || !nonempty(value.book.id) ||
        !text(value.book.title) || !text(value.book.stage)) return null;
    const chapter = value.chapter;
    if (chapter !== null && (!record(chapter) || !nonempty(chapter.id) || !text(chapter.title) ||
        !count(chapter.order) || !count(chapter.wordCount))) return null;
    if (chapterId !== null && (!record(chapter) || chapter.id !== chapterId)) return null;
    if (!record(value.progress) || !count(value.progress.chapters) || !count(value.progress.words) ||
        !count(value.progress.lastOrder) || typeof value.working !== "boolean" || !nonempty(value.say)) return null;
    if (value.lastChange !== null && (!record(value.lastChange) || !text(value.lastChange.what) ||
        !text(value.lastChange.at))) return null;
    if (value.lastSaid !== null && !text(value.lastSaid)) return null;
    if (!Array.isArray(value.actions) || value.actions.length === 0 || value.actions.length > ambientActionIds.size) return null;
    const seen = new Set<string>();
    for (const action of value.actions) {
      if (!record(action) || !text(action.id) || !ambientActionIds.has(action.id) || seen.has(action.id) ||
          !nonempty(action.label) || !nonempty(action.spoken) || typeof action.available !== "boolean" ||
          (action.why !== undefined && !text(action.why))) return null;
      seen.add(action.id);
    }
    return value as unknown as AmbientStatus;
  } catch {
    return null;
  }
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
  moreAccess,
  registerLandscapeModalSafety,
  emptyParentVisit,
  readCheckedEmptyParentVisit,
  onLandscapeModalSafetyChange,
  readCheckedLandscapeMenu,
  readEditorComposing,
  onNextChapter,
  onChanged,
  onNotice
}: Props) {
  const [status, setStatus] = useState<AmbientStatus | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Compaction is a presentation of this never-used local owner, not a host admission receipt.
  // Once an operation has been attempted, keep the ordinary strip and its retained evidence.
  const [hasActed, setHasActed] = useState(false);
  const landscapeAttempted = useRef(false);
  const landscapeSafetyNotify = useRef(onLandscapeModalSafetyChange);
  landscapeSafetyNotify.current = onLandscapeModalSafetyChange;
  const markLandscapeAttempt = useCallback(() => {
    landscapeAttempted.current = true;
    setHasActed(true);
    landscapeSafetyNotify.current?.();
  }, []);
  const [startUnconfirmed, setStartUnconfirmed] = useState(false);
  type FloatingSession = { readonly owner: object; readonly visit: object; readonly bookId: string; readonly chapterId: string | null;
    readonly scopeEpoch: object; readonly intent: object; readonly open: boolean };
  const [floatingSession, setFloatingSession] = useState<FloatingSession | null>(null);
  const floatingSessionRef = useRef<FloatingSession | null>(null);
  type EmptySlotOpening = { readonly parentVisit: object; readonly slotIdentity: object; readonly measurement: VoiceAvatarMeasurement };
  type EmptyExpandedRetirement = RetainedEmptyAvatarRefusal | "parent-visit" | "bridge" | "bridge-owner" |
    "ambient-scope" | "session" | "anchor" | "source-detached" | "portal" | "source-portal" | "source-document" | "retained-unknown";
  type EmptyExpandedVisit = EmptySlotOpening & {
    readonly session: FloatingSession;
    readonly scope: { bookId: string; chapterId: string | null };
    readonly bridge: typeof window.studio;
    readonly bridgeOwner: { bridge: typeof window.studio; retired: boolean };
    readonly anchor: HTMLElement;
    readonly source: HTMLButtonElement;
    readonly portal: HTMLElement;
    retired: boolean;
    retirement: EmptyExpandedRetirement | null;
  };
  const emptyExpandedVisit = useRef<EmptyExpandedVisit | null>(null);
  // One mounted registry owns historical terminal custody and future alternate claims.
  // No action is exposed until the separate presenter has actual owner/paint proof.
  const [compactRegistry] = useState(() => createCompactConversationRegistry<FloatingVoiceLayerTerminalNoFit>());
  const compactViewportVisit = useRef<object>(Object.freeze({}));
  const retireEmptyExpandedVisit = useCallback(() => {
    compactRegistry.retire();
    compactViewportVisit.current = Object.freeze({});
    if (emptyExpandedVisit.current) emptyExpandedVisit.current.retired = true;
    emptyExpandedVisit.current = null;
  }, [compactRegistry]);
  const commitFloatingSession = useCallback((next: FloatingSession) => {
    floatingSessionRef.current = next;
    setFloatingSession(next);
  }, []);
  const [floatingMessages, setFloatingMessages] = useState<FloatingVoiceMessage[]>([]);
  const [floatingSettled, setFloatingSettled] = useState(true);
  const floatingSequence = useRef(0);
  const floatingTurn = useRef<{ sessionVisit: object; human: string; assistant: string; turnId: string | null } | null>(null);
  const floatingDictation = useRef<{ visit: object; scopeEpoch: object; bookId: string; chapterId: string | null } | null>(null);
  const localFloatingOps = useRef(new Set<object>());
  const [floatingLocalPending, setFloatingLocalPending] = useState(0);
  const beginFloatingLocal = useCallback(() => {
    if (!floatingSessionRef.current?.open) return () => {};
    const ticket = {};
    localFloatingOps.current.add(ticket);
    setFloatingLocalPending(localFloatingOps.current.size);
    return () => {
      if (localFloatingOps.current.delete(ticket)) setFloatingLocalPending(localFloatingOps.current.size);
    };
  }, []);
  const [floatingAvatarButton, setFloatingAvatarButton] = useState<HTMLButtonElement | null>(null);
  const floatingFallbackRef = useRef<HTMLElement>(null);
  const openingFocus = useRef<{ intent: object; source: HTMLButtonElement } | null>(null);
  const closingFocus = useRef<{ visit: object; anchor: HTMLElement } | null>(null);
  const floatingComposerRef = useRef<HTMLInputElement>(null);
  const retainedCaret = useRef<{ visit: object; text: string; start: number; end: number } | null>(null);
  const currentFloatingInput = useRef("");
  const attachFloatingFallback = useCallback((node: HTMLElement | null) => {
    floatingFallbackRef.current = node;
    const request = openingFocus.current;
    const session = floatingSessionRef.current;
    if (!node || !request || !session || request.intent !== session.intent) return;
    openingFocus.current = null;
    const doc = node.ownerDocument;
    if (doc.activeElement !== request.source && doc.activeElement !== doc.body) return;
    node.focus({ preventScroll: true });
    const retained = retainedCaret.current;
    if (!retained || retained.visit !== session.visit || retained.text !== currentFloatingInput.current) return;
    // The fallback's ref can attach before its actual composer ref. One post-commit
    // check, bound to the exact open visit and original focus transfer, never retries.
    queueMicrotask(() => {
      const field = floatingComposerRef.current, view = doc.defaultView;
      if (!field || !view) return;
      const visible = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        if (!element.getClientRects().length || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) ||
            rect.width <= 0 || rect.height <= 0) return false;
        for (let current: HTMLElement | null = element; current; current = current.parentElement) {
          const style = view.getComputedStyle(current);
          if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
              (style.opacity && !(Number(style.opacity) > 0))) return false;
        }
        return true;
      };
      const stillCurrent = (): boolean => {
        const current = floatingSessionRef.current;
        return current === session && current.open && current.scopeEpoch === floatingScopeEpoch.current &&
          current.intent === request.intent && retainedCaret.current === retained && retained.visit === current.visit &&
          retained.text === currentFloatingInput.current && floatingFallbackRef.current === node && node.isConnected &&
          floatingComposerRef.current === field && field.isConnected && field.ownerDocument === doc && node.contains(field) &&
          field.value === retained.text && !field.disabled && !field.readOnly && field.selectionStart !== null &&
          field.selectionEnd !== null && !field.closest('[hidden],[inert],[aria-hidden="true"]') &&
          Number.isSafeInteger(retained.start) && Number.isSafeInteger(retained.end) && retained.start >= 0 &&
          retained.end >= retained.start && retained.end <= retained.text.length && visible(node) && visible(field);
      };
      const focus = doc.activeElement;
      if (!stillCurrent() || (focus !== node && (focus !== request.source || !request.source.isConnected))) return;
      field.focus({ preventScroll: true });
      // Focus handlers can synchronously retire the current owner or disable/replace
      // the field. Repeat all the same current facts before touching its selection.
      if (doc.activeElement !== field || !stillCurrent()) return;
      try {
        field.setSelectionRange(retained.start, retained.end);
        if (doc.activeElement === field && stillCurrent() && field.selectionStart === retained.start &&
            field.selectionEnd === retained.end) retainedCaret.current = null;
      } catch { /* The retained token remains available for a later explicit valid reopen. */ }
    });
  }, []);
  const [floatingLayerReceipt, setFloatingLayerReceipt] = useState<Extract<AmbientConversationLayerPlacement, { kind: "placed" }> | null>(null);
  const currentFloatingLayerReceipt = useRef<Extract<AmbientConversationLayerPlacement, { kind: "placed" }> | null>(null);
  const receiveFloatingLayer = useCallback((receipt: Extract<AmbientConversationLayerPlacement, { kind: "placed" }> | null) => {
    if (receipt) {
      compactRegistry.retire();
      openingFocus.current = null;
    }
    currentFloatingLayerReceipt.current = receipt;
    setFloatingLayerReceipt(receipt);
  }, [compactRegistry]);
  const [unconfirmedPrompt, setUnconfirmedPrompt] = useState<string | null>(null);
  const [idleReceipt, setIdleReceipt] = useState<{ bookId: string; chapterId: string | null; read: number } | null>(null);
  const statusRead = useRef(0);
  const lastStatus = useRef<{ bookId: string; chapterId: string | null; value: AmbientStatus } | null>(null);
  const committedScope = useRef({ bookId, chapterId });
  const landscapeIdleBridge = useRef<{ scope: typeof committedScope.current; bridge: typeof window.studio; read: number } | null>(null);
  const landscapeBridgeOwner = useRef<{ bridge: typeof window.studio; retired: boolean } | null>(null);
  const checkedEmptyParentRead = useRef<{ parent: object; scope: typeof committedScope.current; bridge: typeof window.studio; read: number } | null>(null);
  const requestedEmptyParent = useRef<object | null>(null);
  const floatingScopeEpoch = useRef<object>(Object.freeze({}));
  // Bind each read to the exact committed chapter before the new view can act.
  useLayoutEffect(() => {
    committedScope.current = { bookId, chapterId };
    floatingScopeEpoch.current = Object.freeze({});
    lastStatus.current = null;
    landscapeIdleBridge.current = null;
    statusRead.current++;
    retireEmptyExpandedVisit();
    return () => {
      statusRead.current++;
      landscapeIdleBridge.current = null;
      retireEmptyExpandedVisit();
    };
  }, [bookId, chapterId, retireEmptyExpandedVisit]);
  const startUnconfirmedRef = useRef(false);
  const [reply, setReply] = useState<string | null>(null);
  const [note, setNote] = useState("");
  // Keep the settled facts visible even if a later speech/status operation fails.
  const [outcomeNote, setOutcomeNote] = useState("");
  const [input, setInput] = useState("");
  currentFloatingInput.current = input;
  const draftScope = useRef<object | null>(null);
  const priorDraft = useCallback(() => draftScope.current !== null && draftScope.current !== floatingScopeEpoch.current, []);
  const retainedPriorDraft = priorDraft();
  const [running, setRunning] = useState(false);
  const [turnAcknowledged, setTurnAcknowledged] = useState(false);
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
  const ambientAnchor = useRef<HTMLElement>(null);
  const removedWithFocus = useRef<{ button: HTMLButtonElement; scopeEpoch: object; visit: object | null; intent: object | null } | null>(null);
  const readingControlRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    const scopeEpoch = floatingScopeEpoch.current;
    const session = floatingSessionRef.current;
    const visit = session?.visit ?? null, intent = session?.intent ?? null;
    return () => {
      // Ref cleanup runs before removal, while the browser can still identify the focused button.
      removedWithFocus.current = button.ownerDocument.activeElement === button ? { button, scopeEpoch, visit, intent } : null;
    };
  }, []);
  useLayoutEffect(() => {
    const removed = removedWithFocus.current;
    removedWithFocus.current = null;
    if (showReadingControl || !removed || removed.button.isConnected || removed.scopeEpoch !== floatingScopeEpoch.current) return;
    const session = floatingSessionRef.current;
    if (removed.visit !== (session?.visit ?? null) || removed.intent !== (session?.intent ?? null)) return;
    const ownerDocument = removed.button.ownerDocument;
    if (ownerDocument.activeElement !== ownerDocument.body) return;
    if (session?.open) {
      const field = floatingComposerRef.current;
      const receipt = floatingLayerReceipt;
      const fallback = floatingFallbackRef.current;
      if (session.scopeEpoch === removed.scopeEpoch && field?.isConnected && field.ownerDocument === ownerDocument &&
          !field.closest("[hidden],[inert],[aria-hidden=true]") &&
          ((!!receipt && receipt.owner === session.owner && receipt.expandedIntent === session.intent && receipt.card.isConnected &&
            receipt.card.getAttribute("data-paint-qualified") === "true" && receipt.card.contains(field)) ||
            (!!fallback?.isConnected && !fallback.closest("[hidden],[inert],[aria-hidden=true]") && fallback.contains(field)))) field.focus({ preventScroll: true });
      return;
    }
    const where = whereButton.current;
    const destination = where && !where.disabled && !where.closest("[hidden]") ? where : actionsToggle.current;
    if (destination?.isConnected && !destination.closest("[hidden]")) destination.focus();
  }, [showReadingControl, floatingLayerReceipt]);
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
      const captured = floatingDictation.current;
      if (captured) {
        // This explicit floating session keeps recognized words as a draft. It never auto-sends.
        floatingDictation.current = null;
        if (floatingSessionRef.current?.visit === captured.visit && floatingScopeEpoch.current === captured.scopeEpoch &&
            bookId === captured.bookId && chapterId === captured.chapterId) {
          draftScope.current = captured.scopeEpoch;
          setInput(text);
        } else {
          setNote("The recognized words belong to the original conversation and were not sent.");
        }
        return;
      }
      if (startUnconfirmedRef.current || priorDraft()) return;
      draftScope.current = null;
      setInput("");
      void ask(text, { spoken: true });
    },
    onError: (error) => {
      floatingDictation.current = null;
      setNote(error.message);
    }
  });
  useEffect(() => {
    if (dictation.state === "idle") floatingDictation.current = null;
  }, [dictation.state]);

  const refresh = useCallback(async () => {
    const scope = committedScope.current;
    if (scope.bookId !== bookId || scope.chapterId !== chapterId) {
      return { kind: "superseded" as const, read: statusRead.current };
    }
    const bridge = window.studio;
    const landscapeOwner = landscapeBridgeOwner.current;
    if (landscapeOwner && landscapeOwner.bridge !== bridge) landscapeOwner.retired = true;
    const read = ++statusRead.current;
    const emptyParent = chapterId === null ? readCheckedEmptyParentVisit?.() ?? null : null;
    requestedEmptyParent.current = emptyParent;
    checkedEmptyParentRead.current = null;
    landscapeIdleBridge.current = null;
    setIdleReceipt(null);
    landscapeSafetyNotify.current?.();
    try {
      const next = await must(bridge.agent.ambient(bookId, chapterId));
      if (landscapeOwner && landscapeBridgeOwner.current === landscapeOwner && window.studio !== bridge) landscapeOwner.retired = true;
      if (read !== statusRead.current || committedScope.current !== scope) return { kind: "superseded" as const, read };
      const checked = checkedAmbientStatus(next, bookId, chapterId);
      setStatus(checked);
      lastStatus.current = checked ? { bookId, chapterId, value: checked } : null;
      // These two history fields come from the book's saved checkpoint/thread, not this
      // mounted owner's captured words, Stop receipt or pending work. Keep the history in
      // checked status for explicit details; local never-used/retained/active guards still
      // decide whether the idle launcher can replace the static strip.
      if (checked?.working === false) {
        setIdleReceipt({ bookId, chapterId, read });
        // The ordinary visual receipt is unchanged. Only navigation additionally binds
        // the exact bridge that actually supplied this read, never the one present later.
        if (window.studio === bridge && (!landscapeOwner || !landscapeOwner.retired)) {
          landscapeIdleBridge.current = { scope, bridge, read };
          if (emptyParent && readCheckedEmptyParentVisit?.() === emptyParent && checked.chapter === null &&
              checked.progress.chapters === 0 && checked.progress.words === 0 && checked.progress.lastOrder === 0) {
            checkedEmptyParentRead.current = { parent: emptyParent, scope, bridge, read };
          }
        } else if (landscapeOwner && landscapeBridgeOwner.current === landscapeOwner) landscapeOwner.retired = true;
      }
      return { kind: "current" as const, read, value: checked };
    } catch (error) {
      if (landscapeOwner && landscapeBridgeOwner.current === landscapeOwner && window.studio !== bridge) landscapeOwner.retired = true;
      if (read !== statusRead.current || committedScope.current !== scope) return { kind: "superseded" as const, read };
      onNotice(error);
      return { kind: "refused" as const, read };
    }
  }, [bookId, chapterId, onNotice, readCheckedEmptyParentVisit]);

  useEffect(() => {
    void refresh();
    return () => { statusRead.current++; };
  }, [refresh]);
  // Initial status may have returned before books.open established a saved-empty parent.
  // Only an actual newly committed parent observation may request this local read, once.
  useEffect(() => {
    if (chapterId === null && emptyParentVisit && readCheckedEmptyParentVisit?.() === emptyParentVisit &&
        requestedEmptyParent.current !== emptyParentVisit) void refresh();
  }, [chapterId, emptyParentVisit, readCheckedEmptyParentVisit, refresh]);

  // A saved change to the same open chapter moves its word count, so the line
  // follows it a moment later. Scope changes already have their own immediate
  // checked refresh above, including initial chapter hydration.
  const savedContent = useRef({ bookId, chapterId, content: chapterContent });
  useEffect(() => {
    const previous = savedContent.current;
    savedContent.current = { bookId, chapterId, content: chapterContent };
    if (previous.bookId !== bookId || previous.chapterId !== chapterId || previous.content === chapterContent) return;
    const timer = window.setTimeout(() => void refresh(), 600);
    return () => window.clearTimeout(timer);
  }, [bookId, chapterId, chapterContent, refresh]);

  // The agent's own voice, heard as it happens. It is reinstalled when the speaking function changes,
  // so the answer is spoken through the voice service once that has loaded.
  useEffect(() => {
    const unsubscribe = window.studio.agent.onEvent((event: AgentEvent) => {
      // A turn from the chat can change the book too, so the line catches up when any turn ends.
      if (event.turnId !== turnRef.current) {
        // An older idle read cannot conceal an operation announced by another agent owner.
        statusRead.current++;
        lastStatus.current = null;
        landscapeIdleBridge.current = null;
        setIdleReceipt(null);
        landscapeSafetyNotify.current?.();
        if (event.type === "done" || event.type === "stopped" || event.type === "error") void refresh();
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
        const attempt = floatingTurn.current;
        const answer = replyRef.current;
        if (attempt?.turnId === event.turnId && floatingSessionRef.current?.visit === attempt.sessionVisit && answer.trim()) setFloatingMessages((previous) => previous.some((row) => row.id === attempt.assistant)
          ? previous.map((row) => row.id === attempt.assistant ? { ...row, text: answer, receipt: "streaming-answer" } : row)
          : [...previous, { id: attempt.assistant, role: "assistant", text: answer, receipt: "streaming-answer" }]);
      } else if (event.type === "done" || event.type === "stopped" || event.type === "error") {
        // Only the matching terminal releases ownership. Late events and Stop replies cannot
        // change this outcome or a later turn, including before React has rendered again.
        turnRef.current = null;
        busyRef.current = false;
        stoppingRef.current = false;
        stopConfirmedRef.current = false;
        setStopping(false);
        setRunning(false);
        setTurnAcknowledged(false);
        setStatus((current) => (current ? { ...current, working: false } : current));
        const summary = terminalNote(event);
        setOutcomeNote(summary);
        setNote("");
        if (event.type === "done") {
          replyRef.current = event.text ?? replyRef.current;
          setReply(replyRef.current);
        }
        const attempt = floatingTurn.current;
        if (attempt?.turnId === event.turnId && floatingSessionRef.current?.visit === attempt.sessionVisit) {
          floatingTurn.current = null;
          const answer = replyRef.current;
          if (answer.trim()) setFloatingMessages((previous) => previous.some((row) => row.id === attempt.assistant)
            ? previous.map((row) => row.id === attempt.assistant ? { ...row, text: answer, receipt: "received-answer" } : row)
            : [...previous, { id: attempt.assistant, role: "assistant", text: answer, receipt: "received-answer" }]);
          setFloatingSettled((event.type === "done" || event.type === "stopped") && !event.persistenceError && (!event.changed || event.undoAvailable === true));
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
      if (busyRef.current || startUnconfirmedRef.current || priorDraft() || (floatingSessionRef.current?.open && floatingDictation.current)) return;
      markLandscapeAttempt();
      setExpanded(true);
      const session = floatingSessionRef.current;
      const sequence = ++floatingSequence.current;
      const floatingAttempt = session?.open && session.bookId === bookId && session.chapterId === chapterId &&
        session.scopeEpoch === floatingScopeEpoch.current
        ? { sessionVisit: session.visit, human: `local-human-${sequence}`, assistant: `local-assistant-${sequence}`, turnId: null as string | null } : null;
      floatingTurn.current = floatingAttempt;
      if (floatingAttempt) {
        setFloatingSettled(false);
        setFloatingMessages((previous) => [...previous, { id: floatingAttempt.human, role: "human", text: prompt, receipt: "pending-request" }]);
      }
      busyRef.current = true;
      setRunning(true);
      setTurnAcknowledged(false);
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
        const turnId = started.data?.turnId;
        // A successful envelope is not an acknowledgement without a usable turn identity.
        // Stored agent messages admit IDs of 1–80 characters. Keep the exact ID, never a coerced one.
        if (typeof turnId !== "string" || turnId.trim().length === 0 || turnId.trim() !== turnId || turnId.length > 80) {
          throw new Error("The writing agent returned no usable turn identity.");
        }
        turnRef.current = turnId;
        if (floatingAttempt && floatingTurn.current === floatingAttempt && floatingSessionRef.current?.visit === floatingAttempt.sessionVisit) {
          floatingAttempt.turnId = turnId;
          setFloatingMessages((previous) => previous.map((row) => row.id === floatingAttempt.human
            ? { ...row, receipt: "acknowledged-request" } : row));
        }
        setTurnAcknowledged(true);
        // Only a turn that actually started can be spoken back, so the flag is set once it has.
        spokenRef.current = options.spoken === true;
        setStatus((current) => (current ? { ...current, working: true } : current));
      } catch (error) {
        busyRef.current = false;
        setRunning(false);
        // A generic start failure does not establish that no host admission occurred.
        startUnconfirmedRef.current = true;
        setStartUnconfirmed(true);
        if (floatingAttempt && floatingTurn.current === floatingAttempt && floatingSessionRef.current?.visit === floatingAttempt.sessionVisit) {
          setFloatingMessages((previous) => previous.map((row) => row.id === floatingAttempt.human
            ? { ...row, receipt: "unconfirmed-request" } : row));
        }
        if (options.spoken !== true) setUnconfirmedPrompt(prompt);
        setNote(error instanceof Error ? error.message : String(error));
        onNotice(error);
      }
    },
    [bookId, chapterId, onNotice, priorDraft, markLandscapeAttempt]
  );

  const readAloud = useCallback(() => {
    markLandscapeAttempt();
    const text = chapterContent.trim();
    if (!text) {
      setNote("There is nothing to read in this chapter yet.");
      return;
    }
    setNote("");
    const finish = beginFloatingLocal();
    void speech.speak(`${chapterTitle}. ${text}`, chapterTitle).finally(finish);
  }, [chapterContent, chapterTitle, speech, beginFloatingLocal, markLandscapeAttempt]);

  // Asked out loud, the answer is read fresh, so it is never a line from before the last change.
  const whereAmI = useCallback(async () => {
    markLandscapeAttempt();
    setNote("");
    const finish = beginFloatingLocal();
    try {
      const observed = await refresh();
      if (observed.kind === "superseded" || observed.read !== statusRead.current) return;
      const previous = lastStatus.current;
      const currentRefusalFallback = previous?.bookId === bookId && previous.chapterId === chapterId
        ? previous.value : null;
      const fresh = observed.kind === "current" ? observed.value : currentRefusalFallback;
      if (!fresh) return;
      await speech.speak(fresh.say);
    } finally { finish(); }
  }, [bookId, chapterId, refresh, speech, beginFloatingLocal, markLandscapeAttempt]);

  const undo = useCallback(async () => {
    if (busyRef.current || startUnconfirmedRef.current) return;
    markLandscapeAttempt();
    const finish = beginFloatingLocal();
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
    } finally { finish(); }
  }, [bookId, onNotice, refresh, beginFloatingLocal, markLandscapeAttempt]);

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
    if (!text || busyRef.current || startUnconfirmedRef.current || priorDraft() ||
        (floatingSessionRef.current?.open && (floatingDictation.current || dictation.state !== "idle"))) return;
    draftScope.current = null;
    setInput("");
    void ask(text);
  }, [ask, input, dictation.state, priorDraft]);

  const reportedActions = status?.actions ?? [];
  // The local acknowledged turn owns Stop, even if a later status read is unavailable.
  // This is not permission to stop any turn named by an unrelated status response.
  const actions: AmbientStatus["actions"] = running && !reportedActions.some((action) => action.id === "stop")
    ? [...reportedActions, { id: "stop", label: "Stop", spoken: "stop", available: true }]
    : reportedActions;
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

  const holdActions = running || stopping || startUnconfirmed || dictation.state !== "idle" || input.trim().length > 0;
  const showActions = expanded || holdActions;
  const scopeIdle = idleReceipt?.bookId === bookId && idleReceipt.chapterId === chapterId && status?.working === false;
  const floatingCurrent = floatingSession?.bookId === bookId && floatingSession.chapterId === chapterId &&
    floatingSession.scopeEpoch === floatingScopeEpoch.current;
  const floatingOpenCurrent = !!floatingCurrent && floatingSession?.open === true;
  const voiceReceiptsSettled = [speech.receipt, dictation.receipt].every((receipt) => !receipt ||
    (receipt.status === "success" && (receipt.charge.state === "reported" || receipt.charge.state === "none")));
  const floatingActive = running || stopping || startUnconfirmed || dictation.state !== "idle";
  // A purely local unsent draft is not active work. Explicit collapse retains it and its caret.
  const safeFloatingCollapse = !!scopeIdle && !floatingActive && floatingLocalPending === 0 &&
    !busyRef.current && !startUnconfirmedRef.current &&
    !speech.error && unavailableDeviceVoice === null && speech.phase === "idle" && !speech.speaking && !speech.paused &&
    dictation.state === "idle" && !unconfirmedPrompt && voiceReceiptsSettled && !note && floatingSettled;
  const legacyCompact = !showActions && !hasActed && scopeIdle && !reply && !heard &&
    !note && !outcomeNote && !voiceReceipt && unavailableDeviceVoice === null && !speech.error && speech.phase === "idle" &&
    !speech.speaking && !speech.paused && dictation.state === "idle";
  const compact = !!legacyCompact || (!!floatingCurrent && !floatingOpenCurrent && safeFloatingCollapse);
  // A current mounted local idle receipt is a navigation-only observation. Neither an
  // absent DOM control nor historical host activity can attest that obscuring this owner
  // is safe. No new conversation, voice operation, or host turn is admitted here.
  const landscapeSafetyProof = useRef<{ scope: typeof committedScope.current; anchor: HTMLElement; bridge: typeof window.studio; read: number } | null>(null);
  const currentLandscapeRead = useRef<(() => boolean) | null>(null);
  const currentCheckedEmptyOwner = useRef<(() => object | null) | null>(null);
  const emptyInteractionRead = useRef<((target: HTMLElement) => boolean) | null>(null);
  const registerEmptyInteractionRead = useCallback((read: (target: HTMLElement) => boolean) => {
    emptyInteractionRead.current = read;
    return () => { if (emptyInteractionRead.current === read) emptyInteractionRead.current = null; };
  }, []);
  // Opening deliberately retires idle authority. Only an explicit, current same-native
  // avatar opening can carry its opaque slot identity across this expanded visit.
  // This reader is presentation continuity, never a new capture or turn permit.
  const readExpandedEmptyVisit = useCallback((parentVisit: object): EmptyExpandedVisit | null => {
    const visit = emptyExpandedVisit.current;
    if (!visit || visit.retired) return null;
    const session = floatingSessionRef.current;
    const refuse = (reason: EmptyExpandedRetirement): null => {
      visit.retirement ??= reason;
      visit.retired = true;
      return null;
    };
    if (visit.parentVisit !== parentVisit || readCheckedEmptyParentVisit?.() !== parentVisit) return refuse("parent-visit");
    if (visit.bridge !== window.studio) return refuse("bridge");
    if (visit.bridgeOwner !== landscapeBridgeOwner.current || visit.bridgeOwner.retired || visit.bridgeOwner.bridge !== visit.bridge)
      return refuse("bridge-owner");
    if (visit.scope !== committedScope.current) return refuse("ambient-scope");
    if (session !== visit.session || !session.open || session.scopeEpoch !== floatingScopeEpoch.current ||
        session.chapterId !== null || session.bookId !== visit.scope.bookId) return refuse("session");
    if (visit.anchor !== ambientAnchor.current || !visit.anchor.isConnected) return refuse("anchor");
    if (!visit.source.isConnected) return refuse("source-detached");
    if (!visit.portal.isConnected || !visit.portal.contains(visit.source)) return refuse("portal");
    if (visit.source.closest('[data-testid="ambient-idle-avatar-portal"]') !== visit.portal) return refuse("source-portal");
    if (visit.source.ownerDocument !== visit.anchor.ownerDocument) return refuse("source-document");
    return visit;
  }, [readCheckedEmptyParentVisit]);
  const readCurrentCheckedEmptyOwner = useCallback((parentVisit: object) => {
    if (floatingSessionRef.current?.open) return readExpandedEmptyVisit(parentVisit)?.slotIdentity ?? null;
    return readCheckedEmptyParentVisit?.() === parentVisit ? currentCheckedEmptyOwner.current?.() ?? null : null;
  }, [readCheckedEmptyParentVisit, readExpandedEmptyVisit]);
  const landscapeLastPublished = useRef(false);
  useLayoutEffect(() => {
    const anchor = ambientAnchor.current;
    const checked = lastStatus.current;
    const currentScope = committedScope.current;
    const bridgeRead = landscapeIdleBridge.current;
    landscapeSafetyProof.current = anchor?.isConnected && safeFloatingCollapse && !floatingOpenCurrent &&
      !landscapeAttempted.current && !expanded && !retainedPriorDraft && !input.trim() && !reply && !heard &&
      !note && !outcomeNote && !unconfirmedPrompt && !voiceReceipt && floatingMessages.length === 0 &&
      !!idleReceipt && idleReceipt.read === statusRead.current && currentScope.bookId === bookId && currentScope.chapterId === chapterId &&
      !!bridgeRead && bridgeRead.scope === currentScope && bridgeRead.read === idleReceipt.read && bridgeRead.bridge === window.studio &&
      !!checked && checked.bookId === bookId && checked.chapterId === chapterId && checked.value.working === false
      ? { scope: currentScope, anchor, bridge: bridgeRead.bridge, read: idleReceipt.read } : null;
    const next = currentLandscapeRead.current?.() === true;
    if (next !== landscapeLastPublished.current) {
      landscapeLastPublished.current = next;
      landscapeSafetyNotify.current?.();
    }
  });
  useLayoutEffect(() => {
    const anchor = ambientAnchor.current;
    const scope = committedScope.current;
    const bridge = window.studio;
    if (!registerLandscapeModalSafety || !anchor?.isConnected || scope.bookId !== bookId || scope.chapterId !== chapterId) return;
    const bridgeOwner = { bridge, retired: false };
    landscapeBridgeOwner.current = bridgeOwner;
    let live = true;
    const read = (observation?: AmbientLandscapeIdleObservation) => {
      const refuse = (failure: AmbientLandscapeIdleFailure): false => {
        if (observation) observation.failure = failure;
        return false;
      };
      const proof = landscapeSafetyProof.current;
      if (live && window.studio !== bridge) {
        // Once this owner observes another bridge, a later restoration cannot re-use its idle receipt.
        bridgeOwner.retired = true;
        landscapeIdleBridge.current = null;
        landscapeSafetyProof.current = null;
        return refuse("bridge-replaced");
      }
      const bridgeRead = landscapeIdleBridge.current;
      if (!live) return refuse("owner-dead");
      if (landscapeBridgeOwner.current !== bridgeOwner) return refuse("bridge-owner");
      if (bridgeOwner.retired) return refuse("bridge-retired");
      if (!proof) return refuse("proof-missing");
      if (!bridgeRead) return refuse("bridge-read-missing");
      if (bridgeRead.scope !== scope) return refuse("bridge-read-scope");
      if (bridgeRead.bridge !== bridge) return refuse("bridge-read-owner");
      if (bridgeRead.read !== proof.read) return refuse("bridge-read-stale");
      if (proof.scope !== scope) return refuse("proof-scope");
      if (committedScope.current !== scope) return refuse("committed-scope");
      if (proof.anchor !== anchor) return refuse("proof-anchor");
      if (ambientAnchor.current !== anchor) return refuse("anchor-replaced");
      if (!anchor.isConnected) return refuse("anchor-detached");
      if (anchor.contains(anchor.ownerDocument.activeElement)) return refuse("anchor-focused");
      if (proof.bridge !== bridge) return refuse("proof-bridge");
      if (window.studio !== bridge) return refuse("bridge-current");
      if (proof.read !== statusRead.current) return refuse("proof-read");
      if (landscapeAttempted.current) return refuse("attempted");
      if (floatingSessionRef.current?.open) return refuse("floating-open");
      if (busyRef.current) return refuse("busy");
      if (stoppingRef.current) return refuse("stopping");
      if (startUnconfirmedRef.current) return refuse("start-unconfirmed");
      if (turnRef.current) return refuse("turn");
      if (floatingTurn.current) return refuse("floating-turn");
      if (localFloatingOps.current.size) return refuse("local-ops");
      if (floatingDictation.current) return refuse("dictation");
      if (draftScope.current) return refuse("draft");
      if (retainedCaret.current) return refuse("caret");
      if (replyRef.current) return refuse("reply");
      return true;
    };
    let receipt: CheckedEmptyAmbientReceipt | null = null;
    let receiptRead = 0;
    // Independent lower-evidence observation: same registered owner, actual local read
    // and parent visit at both read boundaries. Geometry separately requires the same
    // receipt identity, real empty rail, Add target and painted avatar before suppression.
    const readCheckedEmptyOwner = (): object | null => {
      const parent = readCheckedEmptyParentVisit?.() ?? null;
      const observed = checkedEmptyParentRead.current;
      const checked = lastStatus.current;
      if (!read() || !parent || !observed || observed.parent !== parent ||
          observed.scope !== scope || observed.bridge !== bridge || observed.read !== statusRead.current ||
          !checked || checked.bookId !== bookId || checked.chapterId !== null || chapterId !== null) {
        receipt?.retire();
        if (observed && observed.read === statusRead.current) receiptRead = observed.read;
        return null;
      }
      const facts = {
        parentVisit: parent, ambientVisit: scope, bridge, checkedBridge: observed.bridge,
        checkedAmbientVisit: observed.scope, currentRead: statusRead.current, checkedRead: observed.read,
        bookId, checkedBookId: checked.value.book.id, parentSavedEmpty: true, parentBusy: false,
        chapterId, checkedChapterId: checked.value.chapter?.id ?? null,
        checkedChapters: checked.value.progress.chapters, checkedWords: checked.value.progress.words,
        checkedLastOrder: checked.value.progress.lastOrder, checkedWorking: checked.value.working,
        localIdle: true,
      };
      if (receiptRead !== observed.read) {
        receipt?.retire();
        receiptRead = observed.read;
        receipt = captureCheckedEmptyAmbientReceipt(facts);
      }
      return receipt?.read(facts) === "current-checked-empty" ? receipt : null;
    };
    currentCheckedEmptyOwner.current = readCheckedEmptyOwner;
    currentLandscapeRead.current = read;
    const retire = registerLandscapeModalSafety(read, readCheckedEmptyOwner);
    const notifyFocus = () => {
      queueMicrotask(() => { if (live && currentLandscapeRead.current === read) landscapeSafetyNotify.current?.(); });
    };
    anchor.ownerDocument.addEventListener("focusin", notifyFocus);
    anchor.ownerDocument.addEventListener("focusout", notifyFocus);
    return () => {
      live = false;
      receipt?.retire();
      if (currentCheckedEmptyOwner.current === readCheckedEmptyOwner) currentCheckedEmptyOwner.current = null;
      anchor.ownerDocument.removeEventListener("focusin", notifyFocus);
      anchor.ownerDocument.removeEventListener("focusout", notifyFocus);
      if (currentLandscapeRead.current === read) currentLandscapeRead.current = null;
      if (landscapeBridgeOwner.current === bridgeOwner) landscapeBridgeOwner.current = null;
      retire();
    };
  }, [bookId, chapterId, registerLandscapeModalSafety, readCheckedEmptyParentVisit]);
  // The independently reachable 44px launcher stays measured while its explicitly opened
  // bubble layer is active; it is not proof that listening/turn work is idle.
  const avatar = useAmbientIdleAvatar({ eligible: compact || floatingOpenCurrent, bookId, chapterId, anchor: ambientAnchor,
    checkedEmptyParentVisit: chapterId === null ? emptyParentVisit : undefined,
    readCheckedEmptyOwner: chapterId === null && readCheckedEmptyParentVisit ? readCurrentCheckedEmptyOwner : undefined,
    localToggle: actionsToggle, readCheckedLandscapeMenu: !(chapterId === null && readCheckedEmptyParentVisit) &&
      legacyCompact && safeFloatingCollapse && !floatingOpenCurrent ? readCheckedLandscapeMenu : undefined });
  // Opening provenance and actual slot paint are separate current checks. The
  // avatar geometry reader itself asks for the provenance-only slot identity,
  // so do not make readExpandedEmptyVisit recurse into geometry.
  const readEmptyLayerContinuation = useCallback((): EmptyExpandedVisit | null => {
    const visit = emptyExpandedVisit.current;
    const current = visit ? readExpandedEmptyVisit(visit.parentVisit) : null;
    if (!current) return null;
    if (avatar.readRetainedEmptyButton(current.session.owner, current.measurement,
      current.slotIdentity, current.source, current.portal, (reason) => { current.retirement ??= reason; }) !== current.source) {
      current.retirement ??= "retained-unknown";
      current.retired = true;
      return null;
    }
    return current;
  }, [readExpandedEmptyVisit, avatar.readRetainedEmptyButton]);
  const receiveTerminalEmptyNoFit = useCallback((receipt: FloatingVoiceLayerTerminalNoFit) => {
    const visit = emptyExpandedVisit.current;
    if (!visit || readExpandedEmptyVisit(visit.parentVisit) !== visit || receipt.continuation !== visit ||
        receipt.owner !== visit.session.owner || receipt.expandedIntent !== visit.session.intent ||
        receipt.layoutRevision !== visit.session.intent || receipt.anchor !== visit.anchor || receipt.avatar !== visit.source ||
        !receipt.card.isConnected || receipt.card.ownerDocument !== visit.anchor.ownerDocument ||
        compactRegistry.historical()) return;
    compactRegistry.retain(receipt, { parentVisit: visit.parentVisit, ambientVisit: visit.scope, bridge: visit.bridge,
      bridgeOwner: visit.bridgeOwner, sessionOwner: visit.session.owner, sessionVisit: visit.session.visit,
      sessionIntent: visit.session.intent, bookId: visit.session.bookId, chapterId: visit.session.chapterId,
      parentSavedEmpty: true, sessionOpen: visit.session.open }, compactViewportVisit.current, receipt.reason, visit.anchor);
  }, [readExpandedEmptyVisit, compactRegistry]);
  const openFloatingDetails = useCallback((source?: HTMLButtonElement, emptyOpening?: EmptySlotOpening) => {
    const previous = floatingSessionRef.current;
    if (priorDraft()) return;
    const same = previous?.bookId === bookId && previous.chapterId === chapterId &&
      previous.scopeEpoch === floatingScopeEpoch.current;
    if (!same && previous && (!floatingSettled || busyRef.current || startUnconfirmedRef.current || input.trim())) {
      // A new A→B→A visit cannot silently rebind earlier unresolved work or unsent words.
      setNote("The earlier floating conversation belongs to its original visit. Its retained words are not a new request.");
      return;
    }
    const scope = committedScope.current, anchor = ambientAnchor.current;
    const portal = source?.closest<HTMLElement>('[data-testid="ambient-idle-avatar-portal"]');
    const bridge = window.studio, bridgeOwner = landscapeBridgeOwner.current;
    if (emptyOpening && (previous?.open || chapterId !== null || scope.chapterId !== null || scope.bookId !== bookId ||
        !bridgeOwner || bridgeOwner.retired || bridgeOwner.bridge !== bridge ||
        !source?.isConnected || !portal?.isConnected || !anchor?.isConnected ||
        source.ownerDocument !== anchor.ownerDocument ||
        readCheckedEmptyParentVisit?.() !== emptyOpening.parentVisit ||
        currentCheckedEmptyOwner.current?.() !== emptyOpening.slotIdentity ||
        emptyOpening.measurement.owner !== avatar.owner ||
        avatar.readRetainedEmptyButton(avatar.owner, emptyOpening.measurement, emptyOpening.slotIdentity, source, portal) !== source ||
        (same && previous.owner !== avatar.owner))) return;
    if (!same) {
      retainedCaret.current = null;
      setFloatingMessages([]);
      setFloatingSettled(true);
    }
    const intent = Object.freeze({});
    const session: FloatingSession = { owner: same ? previous.owner : avatar.owner, visit: same ? previous.visit : Object.freeze({}),
      bookId, chapterId, scopeEpoch: floatingScopeEpoch.current, intent, open: true };
    retireEmptyExpandedVisit();
    if (emptyOpening && source && portal && anchor && bridgeOwner) {
      emptyExpandedVisit.current = { ...emptyOpening, session, scope, bridge, bridgeOwner, anchor, source, portal, retired: false, retirement: null };
    }
    openingFocus.current = source && source.ownerDocument.activeElement === source ? { intent, source } : null;
    commitFloatingSession(session);
    setExpanded(true);
    if (registerLandscapeModalSafety) landscapeIdleBridge.current = null;
    landscapeSafetyNotify.current?.();
  }, [bookId, chapterId, avatar.owner, commitFloatingSession, floatingSettled, input, priorDraft, registerLandscapeModalSafety,
    readCheckedEmptyParentVisit, retireEmptyExpandedVisit, avatar.readRetainedEmptyButton]);
  const more = useAmbientIdleMore({ eligible: compact && avatar.fallbackRequired, owner: avatar.owner,
    bookId, chapterId, anchor: ambientAnchor, localToggle: actionsToggle, access: moreAccess, openDetails: openFloatingDetails });
  const moreHidden = more.hideLauncher;
  const hideIdleLauncher = (compact && (avatar.hideLauncher || moreHidden)) || floatingOpenCurrent;
  const floating = avatar.candidate;
  useLayoutEffect(() => {
    const button = floating && avatar.hideLauncher ? avatar.readExposedButton(avatar.owner, floating.measurement) : null;
    setFloatingAvatarButton(button);
  }, [floating, avatar.hideLauncher, avatar.owner, avatar.readExposedButton]);
  useLayoutEffect(() => {
    const retained = retainedCaret.current;
    const session = floatingSessionRef.current;
    const field = floatingComposerRef.current;
    if (!floatingOpenCurrent || !floatingLayerReceipt || !retained || !session || retained.visit !== session.visit ||
        retained.text !== input || !field?.isConnected || floatingLayerReceipt.owner !== session.owner ||
        floatingLayerReceipt.expandedIntent !== session.intent || !floatingLayerReceipt.card.isConnected ||
        !floatingLayerReceipt.card.contains(field) || floatingLayerReceipt.card.getAttribute("data-paint-qualified") !== "true") return;
    const doc = field.ownerDocument, receipt = floatingLayerReceipt;
    const interactionRead = emptyInteractionRead.current;
    const stillCurrent = (): boolean => {
      const current = floatingSessionRef.current;
      return current === session && current.open && current.scopeEpoch === floatingScopeEpoch.current &&
        currentFloatingLayerReceipt.current === receipt && receipt.owner === current.owner && receipt.expandedIntent === current.intent &&
        receipt.card.isConnected && receipt.card.contains(field) && receipt.card.getAttribute("data-paint-qualified") === "true" &&
        retainedCaret.current === retained && retained.visit === current.visit && retained.text === currentFloatingInput.current &&
        floatingComposerRef.current === field && field.isConnected && field.value === retained.text &&
        !field.disabled && !field.readOnly && field.selectionStart !== null && field.selectionEnd !== null &&
        !field.closest('[hidden],[inert],[aria-hidden="true"]') && Number.isSafeInteger(retained.start) &&
        Number.isSafeInteger(retained.end) && retained.start >= 0 && retained.end >= retained.start &&
        retained.end <= retained.text.length && (!receipt.checkedEmpty || !!interactionRead) &&
        (!interactionRead || (emptyInteractionRead.current === interactionRead && interactionRead(field)));
    };
    const focus = doc.activeElement;
    const opener = receipt.checkedEmpty ? readEmptyLayerContinuation()?.source ?? null : floatingAvatarButton;
    if (!stillCurrent() || (focus !== receipt.card &&
        (focus !== opener || opener !== receipt.avatar || !opener?.isConnected))) return;
    field.focus({ preventScroll: true });
    if (doc.activeElement !== field || !stillCurrent()) return;
    try {
      field.setSelectionRange(retained.start, retained.end);
      if (doc.activeElement === field && stillCurrent() && field.selectionStart === retained.start &&
          field.selectionEnd === retained.end) retainedCaret.current = null;
    } catch { /* Retain the exact caret for a later explicit valid reopen. */ }
  }, [floatingOpenCurrent, floatingLayerReceipt, input, floatingAvatarButton, readEmptyLayerContinuation]);
  useLayoutEffect(() => {
    const request = closingFocus.current;
    const session = floatingSessionRef.current;
    if (!request || !session || session.open || !floatingCurrent) return;
    if (request.visit !== session.visit || request.anchor !== ambientAnchor.current) {
      closingFocus.current = null;
      return;
    }
    const doc = request.anchor.ownerDocument;
    if (doc.activeElement !== doc.body) { closingFocus.current = null; return; }
    const button = floating && avatar.hideLauncher ? avatar.readExposedButton(avatar.owner, floating.measurement) :
      moreHidden ? more.readLauncher() : !hideIdleLauncher ? actionsToggle.current : null;
    if (button?.isConnected) { closingFocus.current = null; button.focus({ preventScroll: true }); }
  }, [floatingCurrent, floating, avatar.hideLauncher, avatar.owner, avatar.readExposedButton, moreHidden, more.readLauncher, hideIdleLauncher]);
  const collapseFloating = () => {
    const session = floatingSessionRef.current;
    if (!session || session !== floatingSession || !floatingOpenCurrent || !safeFloatingCollapse ||
        busyRef.current || stoppingRef.current || startUnconfirmedRef.current || localFloatingOps.current.size ||
        floatingDictation.current) return;
    const field = floatingComposerRef.current;
    if (input.trim() && field && field.selectionStart !== null && field.selectionEnd !== null) {
      retainedCaret.current = { visit: session.visit, text: input, start: field.selectionStart, end: field.selectionEnd };
    }
    const button = floating ? avatar.readExposedButton(avatar.owner, floating.measurement) : null;
    if (button) button.focus({ preventScroll: true });
    else if (ambientAnchor.current) closingFocus.current = { visit: session.visit, anchor: ambientAnchor.current };
    openingFocus.current = null;
    retireEmptyExpandedVisit();
    commitFloatingSession({ ...session, open: false });
    setExpanded(false);
    if (registerLandscapeModalSafety && !landscapeAttempted.current) void refresh();
  };
  const activeTurnRole: AmbientConversationTargetRole | null = running && turnAcknowledged
    ? stopping ? "pending-turn-stop" : note.startsWith("Stop could not be confirmed:") ? "retry-turn-stop" : "turn-stop" : null;
  const listeningRole: AmbientConversationTargetRole | null = dictation.state === "cancelling"
    ? "pending-listening-stop" : dictating || transcribing ? "listening-stop" : null;
  const floatingSendEnabled = !running && !startUnconfirmed && dictation.state === "idle" && !!input.trim();
  const checkedEmptyExpanded = floatingOpenCurrent && chapterId === null && emptyExpandedVisit.current?.session === floatingSession;
  const emptyLayerVisit = checkedEmptyExpanded ? emptyExpandedVisit.current : null;
  // Source loss after the actual measured refusal is expected. It does not make this
  // historical occurrence actionable. Clear on current parent/session/bridge loss,
  // or a new viewport occurrence; do not revive a retired physical avatar.
  useLayoutEffect(() => {
    const receipt = compactRegistry.historical();
    if (!receipt) return;
    const visit = emptyExpandedVisit.current, session = floatingSessionRef.current;
    if (!visit || receipt.continuation !== visit || session !== visit.session || !session.open ||
        session.scopeEpoch !== floatingScopeEpoch.current || visit.scope !== committedScope.current ||
        visit.bridge !== window.studio || visit.bridgeOwner !== landscapeBridgeOwner.current || visit.bridgeOwner.retired ||
        visit.anchor !== ambientAnchor.current || !visit.anchor.isConnected ||
        emptyParentVisit !== visit.parentVisit) compactRegistry.retire();
  });
  useLayoutEffect(() => {
    const session = floatingSession;
    if (!checkedEmptyExpanded || !session || floatingSessionRef.current !== session) return;
    const view = ambientAnchor.current?.ownerDocument.defaultView;
    if (!view) return;
    const retire = () => {
      if (floatingSessionRef.current !== session) return;
      compactViewportVisit.current = Object.freeze({});
      const receipt = compactRegistry.historical();
      if (receipt?.owner === session.owner && receipt.expandedIntent === session.intent) compactRegistry.viewportChanged(compactViewportVisit.current);
    };
    view.addEventListener("resize", retire);
    const viewport = view.visualViewport;
    viewport?.addEventListener("resize", retire);
    return () => {
      view.removeEventListener("resize", retire);
      viewport?.removeEventListener("resize", retire);
    };
  }, [checkedEmptyExpanded, floatingSession, compactRegistry]);
  // The admitted native source is already part of this exact explicit visit.
  // The Layer's collect/paint reads must still validate current continuation and
  // real geometry; this candidate is not a permit to use a stale cached button.
  const layerAvatar = emptyLayerVisit
    ? !emptyLayerVisit.retired && emptyLayerVisit.source.isConnected ? emptyLayerVisit.source : null
    : floatingAvatarButton;
  const emptyListeningEnabled = checkedEmptyExpanded && dictation.state === "idle" && !running && !startUnconfirmed && !retainedPriorDraft;
  // The checked empty card requires a current measured native invoker for every mutation.
  // Existing visible same-owner local/fallback surfaces and active Stop retain their existing guards.
  const canMutateEmptyPresentation = (target: HTMLElement): boolean => {
    if (chapterId !== null || !readCheckedEmptyParentVisit) return true;
    if (!target.isConnected || target.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    if (ambientAnchor.current?.contains(target) || floatingFallbackRef.current?.contains(target)) return true;
    return emptyInteractionRead.current?.(target) === true;
  };
  const requiredLayerTargets = useMemo<readonly AmbientConversationTargetRole[]>(() => [
    "status", "move", "composer", "menu-toggle", safeFloatingCollapse ? "close" : "collapse-blocked",
    ...(showReadingControl ? ["reading-toggle" as const] : []),
    ...(speaking && speech.phase !== "cancelling" ? ["reading-stop" as const] : []),
    ...(activeTurnRole ? [activeTurnRole] : []), ...(listeningRole ? [listeningRole] : []),
    ...(emptyListeningEnabled ? ["listening-start" as const] : []),
    ...(floatingSendEnabled ? ["send" as const] : [])
  ], [safeFloatingCollapse, showReadingControl, speaking, speech.phase, activeTurnRole, listeningRole, floatingSendEnabled, emptyListeningEnabled]);
  const floatingProtected = !safeFloatingCollapse && (holdActions || floatingLocalPending > 0 || speaking || !!note || !!voiceReceipt || !!unconfirmedPrompt ||
    unavailableDeviceVoice !== null || !floatingSettled);
  const toggleBlocked = holdActions && !(floatingCurrent && !floatingOpenCurrent && safeFloatingCollapse);

  const statusContent = (
<div className={compact ? "sr-only" : "min-w-0 flex-1"}>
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
          {reply && !floatingOpenCurrent ? (
            <p
              className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]"
              data-testid="ambient-reply"
            >
              {reply}
            </p>
          ) : null}
          {floatingOpenCurrent && heard && input.trim() === heard.trim() ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" data-testid="ambient-heard">
              Heard: “{heard}” · Draft, not sent.
            </p>
          ) : null}
          {heard && !floatingOpenCurrent ? (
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
          {floatingOpenCurrent && floatingLocalPending > 0 ? (
            <p role="status" className="mt-1 text-(length:--text-caption-size) text-muted-foreground">Finishing the current reading action.</p>
          ) : null}
          {floatingOpenCurrent && stopping ? (
            <p role="status" data-voice-layer-target="pending-turn-stop" className="mt-1 text-(length:--text-caption-size) text-muted-foreground">
              Stopping the acknowledged turn…
            </p>
          ) : null}
          {running && !turnAcknowledged ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" role="status" data-testid="ambient-start-pending">
              Starting… Waiting for the turn identity before Stop is available.
            </p>
          ) : null}
          {startUnconfirmed ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" role="status" data-testid="ambient-start-unconfirmed">
              A previous start could not be confirmed. Its turn identity and outcome are not known here.
              New writing requests and Undo are unavailable in this panel while that outcome is unknown.
            </p>
          ) : null}
          {unconfirmedPrompt ? (
            <p className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground" data-testid="ambient-unconfirmed-prompt">
              Unconfirmed request: {unconfirmedPrompt}
            </p>
          ) : null}
          {(!showActions || floatingOpenCurrent) && unavailableDeviceVoice !== null ? (
            <p id={voiceAvailabilityId} role="status" data-testid="ambient-reading-voice-status"
              className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">
              {unavailableVoiceMessage}
            </p>
          ) : null}
          {voiceReceiptText ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" role="status" data-testid="ambient-voice-receipt">
              {voiceReceiptText}
            </p>
          ) : null}
        </div>
  );
  const readingSafetyControls = (<>
{showReadingControl ? (
            <Button
              ref={readingControlRef}
              variant="ghost"
              size="icon"
              onClick={(event) => {
                if (!canMutateEmptyPresentation(event.currentTarget)) return;
                if (speech.paused) speech.resume();
                else speech.pause();
              }}
              aria-label={speech.paused ? "Resume reading" : "Pause reading"}
              title={speech.paused ? "Resume reading" : "Pause reading"}
              className={floatingOpenCurrent ? "min-h-11 min-w-11" : undefined}
              data-voice-layer-target={floatingOpenCurrent ? "reading-toggle" : undefined}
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
              className={floatingOpenCurrent ? "min-h-11 min-w-11" : undefined}
              data-voice-layer-target={floatingOpenCurrent && speech.phase !== "cancelling" ? "reading-stop" : undefined}
              data-testid="ambient-stop-speaking"
            >
              <Square size={16} />
            </Button>
          ) : null}
  </>);
  const locationControl = (
          <Button
            ref={whereButton}
            onFocus={(event) => { if (canMutateEmptyPresentation(event.currentTarget)) setHasActed(true); }}
            className={compact ? "hidden" : floatingOpenCurrent ? "min-h-11 min-w-11" : undefined}
            variant="ghost"
            size="icon"
            onClick={(event) => { if (canMutateEmptyPresentation(event.currentTarget)) void whereAmI(); }}
            data-voice-layer-option={checkedEmptyExpanded ? "where" : undefined}
            disabled={!status}
            aria-label="Say where you are"
            title="Say where you are"
            data-testid="ambient-where"
          >
            <Volume2 size={16} />
          </Button>
  );
  const readingControls = <>{readingSafetyControls}{locationControl}</>;
  const localToggle = (
<Button
            ref={actionsToggle}
            variant="ghost"
            size="icon"
            className={compact ? "min-h-11 min-w-11 px-3 w-auto gap-1.5" : "min-h-11 min-w-11"}
            onClick={(event) => {
              if (toggleBlocked) return;
              if (floatingCurrent && !floatingOpenCurrent) openFloatingDetails(event.currentTarget);
              else {
                // Keep the original visual toggle. This read-only navigation proof
                // retires during local expansion and refreshes only on ordinary close.
                if (registerLandscapeModalSafety) {
                  landscapeIdleBridge.current = null;
                  landscapeSafetyNotify.current?.();
                }
                setExpanded((open) => !open);
                if (expanded && registerLandscapeModalSafety && !landscapeAttempted.current) void refresh();
              }
            }}
            aria-disabled={toggleBlocked || undefined}
            aria-expanded={floatingCurrent ? floatingOpenCurrent : showActions}
            aria-label={floatingCurrent && !floatingOpenCurrent ? input.trim() ? "Open conversation, draft retained" : "Open conversation" :
              toggleBlocked ? "Agent actions retained" : showActions ? "Hide the agent's actions" : "Show the agent's actions"}
            title={toggleBlocked ? "Actions remain visible while work, an unconfirmed start, or a draft is retained" :
              floatingCurrent && !floatingOpenCurrent ? "Open conversation" : showActions ? "Hide the agent's actions" : "Show the agent's actions"}
            data-testid="ambient-toggle"
          >
            {compact ? <><Mic size={16} /><span>{floatingCurrent ? input.trim() ? "Conversation · draft retained" : "Open conversation" : "Show the agent's actions"}</span></> :
              showActions ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </Button>
  );
  const renderQuickActions = (visibleActions: ReadonlyArray<AmbientStatus["actions"][number]>) => (
<div className="flex flex-wrap gap-2">
            {visibleActions.map((action) => (
              <Button
                key={action.id}
                variant={action.id === "read_aloud" ? "primary" : "secondary"}
                size="sm"
                className={floatingOpenCurrent ? "min-h-11" : undefined}
                data-voice-layer-target={floatingOpenCurrent && action.id === "stop" && running && turnAcknowledged && !stopping ?
                  note.startsWith("Stop could not be confirmed:") ? "retry-turn-stop" : "turn-stop" : undefined}
                data-voice-layer-option={checkedEmptyExpanded && action.id !== "stop" ? action.id : undefined}
                disabled={action.id === "stop" ? !running || !turnAcknowledged || stopping :
                !action.available || running || (floatingOpenCurrent && dictation.state !== "idle" && action.id === "keep_going") ||
                ((startUnconfirmed || retainedPriorDraft) && (action.id === "undo" || action.id === "keep_going" || action.id === "next_chapter"))}
                title={action.id === "stop" && running ? "Stop this turn" : action.available ? action.spoken : action.why}
                data-testid={`ambient-action-${action.id}`}
                onClick={(event) => {
                  if (action.id !== "stop" && !canMutateEmptyPresentation(event.currentTarget)) return;
                  if (priorDraft() && (action.id === "undo" || action.id === "keep_going" || action.id === "next_chapter")) return;
                  markLandscapeAttempt();
                  if (action.id === "read_aloud") readAloud();
                  else if (action.id === "where_am_i") void whereAmI();
                  else if (action.id === "next_chapter") onNextChapter();
                  else if (action.id === "undo") void undo();
                  else if (action.id === "stop") void stop();
                  else if (action.id === "keep_going") void ask("Carry on with the next scene, in the author's voice.");
                }}
              >
                {floatingOpenCurrent && action.id === "stop" && running && turnAcknowledged && !stopping && note.startsWith("Stop could not be confirmed:")
                  ? "Retry Stop" : action.label}
              </Button>
            ))}
          </div>
  );
  const quickActions = renderQuickActions(actions);
  // Ordinary reading/writing verbs belong to the explicit scrollable disclosure, not the
  // permanent footer. The independently acknowledged Stop is never moved into that disclosure.
  const floatingSafetyActions = running ? renderQuickActions(actions.filter((action) => action.id === "stop")) : null;
  const floatingOrdinaryActions = renderQuickActions(actions.filter((action) => action.id !== "stop" &&
    (action.id !== "where_am_i" || action.available)));
  const conversationComposer = (<>
<div className={floatingOpenCurrent ? "flex items-center gap-2" : "mt-3 flex items-center gap-2"}>
            <Button
              variant={dictating ? "primary" : "secondary"}
              size="icon"
              onClick={(event) => {
                if (!dictating && !transcribing && !canMutateEmptyPresentation(event.currentTarget)) return;
                markLandscapeAttempt();
                if (dictating) {
                  dictation.stop();
                } else if (transcribing) {
                  dictation.cancel();
                } else {
                  if (startUnconfirmedRef.current || priorDraft()) return;
                  setHeard(null);
                  floatingDictation.current = floatingOpenCurrent && floatingSession ? {
                    visit: floatingSession.visit, scopeEpoch: floatingSession.scopeEpoch, bookId: floatingSession.bookId, chapterId: floatingSession.chapterId
                  } : null;
                  void dictation.start();
                }
              }}
              // Disabled only before the request can be cancelled; mid-transcription the same
              // press asks the host to stop the request without sending anything further.
              disabled={(dictation.state === "requesting" || dictation.state === "cancelling") ||
                (running && (!floatingOpenCurrent || dictation.state === "idle")) || ((startUnconfirmed || retainedPriorDraft) && dictation.state === "idle")}
              aria-label={dictating ? floatingOpenCurrent ? "Stop and keep draft" : "Stop and send what you said" : transcribing ? "Stop transcription" : "Speak to the agent"}
              aria-pressed={dictating}
              title={
                dictation.state === "requesting"
                  ? "Waiting for the microphone…"
                  : transcribing
                    ? "Stop the transcription request"
                    : dictating
                      ? floatingOpenCurrent ? "Stop and keep draft" : "Stop and send"
                      : "Speak to the agent"
              }
              className={floatingOpenCurrent ? "min-h-11 min-w-11" : undefined}
              data-voice-layer-target={floatingOpenCurrent && dictation.state !== "cancelling" && (dictating || transcribing) ?
                "listening-stop" : emptyListeningEnabled ? "listening-start" : undefined}
              data-testid="ambient-mic"
            >
              {dictating ? <MicOff size={14} /> : transcribing ? <Square size={14} /> : <Mic size={14} />}
            </Button>
            <input
              ref={floatingOpenCurrent ? floatingComposerRef : undefined}
              className={`min-w-0 flex-1 rounded-[var(--corner-md)] border border-border bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size) outline-none ${floatingOpenCurrent ? "min-h-11" : ""}`}
              data-voice-layer-target={floatingOpenCurrent ? "composer" : undefined}
              placeholder="Type what you want"
              value={input}
              readOnly={retainedPriorDraft}
              onChange={(event) => {
                if (priorDraft() || !canMutateEmptyPresentation(event.currentTarget)) return;
                markLandscapeAttempt();
                draftScope.current = event.target.value.trim() && floatingOpenCurrent ? floatingScopeEpoch.current : null;
                setInput(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (canMutateEmptyPresentation(event.currentTarget)) send();
                }
              }}
              aria-label="Tell the agent"
              data-testid="ambient-input"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={(event) => { if (canMutateEmptyPresentation(event.currentTarget)) send(); }}
              disabled={retainedPriorDraft || (floatingOpenCurrent ? !floatingSendEnabled : running || startUnconfirmed || !input.trim())}
              className={floatingOpenCurrent ? "min-h-11" : undefined}
              data-voice-layer-target={floatingOpenCurrent && floatingSendEnabled ? "send" : undefined}
              data-testid="ambient-send"
            >
              <Mic size={14} />
              {floatingOpenCurrent ? "Send" : "Tell it"}
            </Button>
          </div>
          {retainedPriorDraft ? <div role="status" data-testid="ambient-prior-draft" className="mt-2 text-xs text-muted-foreground">
            This draft belongs to the earlier conversation. It will not be sent in this visit.
            <Button variant="secondary" size="sm" className="min-h-11" data-testid="ambient-clear-prior-draft"
              disabled={running || stopping || startUnconfirmed || dictation.state !== "idle" || !floatingSettled}
              onClick={(event) => {
                if (!canMutateEmptyPresentation(event.currentTarget) || !priorDraft() || busyRef.current || stoppingRef.current || startUnconfirmedRef.current ||
                    dictation.state !== "idle" || floatingDictation.current || !floatingSettled) return;
                draftScope.current = null;
                retainedCaret.current = null;
                setInput("");
              }}>Clear earlier draft</Button>
          </div> : null}
          {dictation.state !== "idle" ? (
            <p className="mt-2 text-(length:--text-caption-size) text-muted-foreground" data-testid="ambient-dictation"
              data-voice-layer-target={floatingOpenCurrent && dictation.state === "cancelling" ? "pending-listening-stop" : undefined}>
              {dictation.state === "requesting"
                ? "Waiting for the microphone…"
                : dictation.state === "transcribing"
                  ? "Turning what you said into text…"
                  : dictation.state === "cancelling"
                    ? "Stopping…"
                    : `Listening… ${(dictation.elapsedMs / 1000).toFixed(1)}s`}
            </p>
          ) : null}
  </>);
  const readingOptions = (<>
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
                onChange={(event) => { if (canMutateEmptyPresentation(event.currentTarget)) speech.setSpeed(Number(event.target.value)); }}
                data-voice-layer-option={checkedEmptyExpanded ? "reading-speed" : undefined}
                aria-label="Reading speed"
                data-testid="ambient-reading-speed"
                className={`${checkedEmptyExpanded ? "min-h-11 min-w-11" : "h-6 min-w-0"} flex-1 accent-[var(--primary)]`}
              />
              <span>{speech.speed}×</span>
            </label>
            {speech.deviceVoices.length > 0 || unavailableDeviceVoice !== null ? (
              <label className="flex items-center gap-2 text-(length:--text-caption-size)">
                <span>Computer voice</span>
                <NativeSelect
                  value={speech.deviceVoiceURI ?? ""}
                  onChange={(event) => {
                    if (!canMutateEmptyPresentation(event.currentTarget)) return;
                    const uri = event.target.value;
                    if (uri === "" || speech.deviceVoices.some((voice) => voice.uri === uri)) {
                      speech.setDeviceVoiceURI(uri || null);
                    }
                  }}
                  aria-label="Computer voice for reading"
                  aria-describedby={unavailableDeviceVoice !== null ? voiceAvailabilityId : undefined}
                  data-testid="ambient-reading-voice"
                  data-voice-layer-option={checkedEmptyExpanded ? "reading-voice" : undefined}
                  className={checkedEmptyExpanded ? "min-h-11 min-w-11 flex-1" : "min-w-0 flex-1"}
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
            {!floatingOpenCurrent ? <p
              id={voiceAvailabilityId}
              role="status"
              data-testid="ambient-reading-voice-status"
              className={unavailableDeviceVoice !== null ? "text-(length:--text-caption-size) text-muted-foreground" : "sr-only"}
            >
              {unavailableDeviceVoice !== null
                ? unavailableVoiceMessage
                : ""}
            </p> : null}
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
  </>);
  // A missing qualified nonmodal slot leaves this exact same owner's existing controls
  // reachable. The parent must qualify a separate dedicated window before replacing this
  // honest fallback; no modal or new conversation is opened by an observer.
  const fallback = (reason: FloatingVoiceLayerRefusal, stage?: AmbientConversationGeometryStage,
    diagnostic?: AmbientConversationGeometryDiagnostic, probe?: FloatingVoiceLayerProbeReceipt,
    emptySurfaceRefusal?: AmbientConversationEmptySurfaceRefusal) => (
    <section ref={attachFloatingFallback} tabIndex={-1} className="ambient-panel glass mx-3 mb-2 rounded-[var(--corner-xl)] px-4 py-3"
      aria-label="Reading and writing conversation, current fallback" data-testid="ambient-floating-conversation-fallback"
      data-voice-layer-refusal={reason} data-voice-layer-refusal-stage={stage}
      data-voice-layer-empty-surface-refusal={emptySurfaceRefusal}
      data-voice-layer-empty-owner-refusal={emptyLayerVisit?.retirement ??
        (emptyLayerVisit && !emptyLayerVisit.source.isConnected ? "source-detached-at-render" : undefined)}
      data-voice-layer-diagnostic={diagnostic ? JSON.stringify(diagnostic) : undefined}
      data-voice-layer-probe={probe?.name} data-voice-layer-probe-count={probe?.count}>
      <p role="status" className="text-xs text-muted-foreground" data-testid="ambient-floating-conversation-refusal">
        No checked floating slot is available. Reading and writing controls remain here.
      </p>
      <div className="flex items-start gap-3">{statusContent}{readingControls}
        {safeFloatingCollapse ? <Button variant="ghost" className="min-h-11 min-w-11" aria-label="Collapse conversation"
          data-testid="ambient-floating-conversation-collapse" onClick={collapseFloating}>Collapse</Button> : null}
      </div>
      <div className="mt-3 min-w-0 space-y-2">
        <FloatingVoiceConversationBubbles messages={floatingMessages} />
        {quickActions}{conversationComposer}{readingOptions}
      </div>
    </section>
  );

  return (
    <>
      {/* Same physical local anchor and launcher stay mounted, but contribute zero layout
          while a checked avatar/More or explicitly requested floating window owns presentation. */}
      <section ref={ambientAnchor} hidden={hideIdleLauncher}
        className={hideIdleLauncher ? "hidden" : compact ? "ambient-panel mx-3 mb-2 flex justify-end" :
          "ambient-panel glass mx-3 mb-2 rounded-[var(--corner-xl)] px-4 py-3"}
        data-ambient-presentation={floatingOpenCurrent ? (floatingLayerReceipt ? "floating-conversation" : "floating-conversation-fallback") :
          avatar.hideLauncher ? "floating-avatar" : moreHidden ? "more-fallback" : compact ? "launcher" : "strip"}
        aria-label="The writing agent, in brief" data-testid="ambient-panel">
        <div className="flex items-start gap-3">
          {!floatingOpenCurrent ? statusContent : null}
          <div className="flex shrink-0 items-center gap-1">
            {!floatingOpenCurrent ? readingControls : null}
            {localToggle}
          </div>
        </div>
        {!floatingOpenCurrent && showActions ? (
          <div className="mt-3 border-t border-border pt-3">
            {floatingSession && !floatingCurrent && floatingMessages.length ? <>
              <p role="status" className="text-xs text-muted-foreground">Earlier floating conversation, original visit. These retained messages are not a new request.</p>
              <FloatingVoiceConversationBubbles messages={floatingMessages} />
            </> : null}
            {quickActions}{conversationComposer}{readingOptions}
          </div>
        ) : null}
      </section>
      {floating ? createPortal(
        <div ref={avatar.portalRef} className="contents titlebar-no-drag" data-testid="ambient-idle-avatar-portal">
          <FloatingVoiceAvatarIndicator mode="legacy-reading-actions"
            state={{ kind: "idle", owner: floating.measurement.owner, layoutRevision: floating.measurement.layoutRevision }}
            measurement={floating.measurement} detailsOpen={false} externalLayerOpen={floatingOpenCurrent}
            retainedDraft={!!floatingCurrent && !floatingOpenCurrent && !!input.trim()}
            onOpenDetails={(owner) => {
              if (!avatar.owns(owner, floating.measurement)) return;
              if (compact && floating.geometry.checkedEmpty) {
                const source = avatar.readExposedButton(owner, floating.measurement);
                const parentVisit = emptyParentVisit;
                if (!source || !parentVisit || floating.geometry.checkedEmpty.anchor !== ambientAnchor.current) return;
                openFloatingDetails(source, { parentVisit, slotIdentity: floating.geometry.checkedEmpty.receipt, measurement: floating.measurement });
              } else if (compact) openFloatingDetails(avatar.readExposedButton(owner, floating.measurement) ?? undefined);
              else if (floatingOpenCurrent && floatingLayerReceipt?.owner === owner) {
                const cards = ambientAnchor.current?.ownerDocument.querySelectorAll<HTMLElement>('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]');
                if (cards?.length === 1) cards[0]?.focus({ preventScroll: true });
              } else if (floatingOpenCurrent && floatingFallbackRef.current?.isConnected) {
                floatingFallbackRef.current.focus({ preventScroll: true });
              }
            }}
            checkedDetails={<></>} checkedFallback={<></>}
          />
        </div>, floating.geometry.portalTarget
      ) : null}
      {floatingOpenCurrent && floatingSession ? (
        <FloatingVoiceConversationLayer mode="legacy-reading-actions" owner={floatingSession.owner}
          layoutRevision={floatingSession.intent} expandedIntent={floatingSession.intent} allowInactiveProseOverlap={true}
          readEditorComposing={readEditorComposing}
          anchor={ambientAnchor.current} avatar={layerAvatar} open={true} protectedOwner={floatingProtected}
          checkedEmptyContinuation={emptyLayerVisit ?? undefined}
          readCheckedEmptyContinuation={readEmptyLayerContinuation} retainedEmptyDraft={input.length > 0}
          registerEmptyInteractionRead={registerEmptyInteractionRead}
          collapseAllowed={safeFloatingCollapse} onCollapse={collapseFloating} messages={floatingMessages}
          status={statusContent} actions={<>{readingSafetyControls}{floatingSafetyActions}</>} composer={conversationComposer}
          details={<><div className="flex flex-wrap items-center gap-2">{actions.some((action) => action.id === "where_am_i" && action.available) ? null : locationControl}{floatingOrdinaryActions}</div>{readingOptions}</>}
          required={requiredLayerTargets} checkedFallback={fallback}
          onPresentation={receiveFloatingLayer} onTerminalMeasuredNoFit={receiveTerminalEmptyNoFit} />
      ) : null}
    </>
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
