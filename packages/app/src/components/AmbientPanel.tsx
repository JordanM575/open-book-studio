import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Mic, MicOff, Pause, Play, Square, Volume2 } from "lucide-react";
import { createPortal } from "react-dom";
import { FloatingVoiceAvatarIndicator, type VoiceAvatarMeasurement } from "./FloatingVoiceAvatarIndicator";
import { FloatingVoiceConversationBubbles, FloatingVoiceConversationLayer, type FloatingVoiceLayerDedicatedHold, type FloatingVoiceLayerProbeReceipt, type FloatingVoiceLayerRefusal, type FloatingVoiceLayerTerminalNoFit, type FloatingVoiceMessage } from "./FloatingVoiceConversationLayer";
import type { AmbientConversationEmptySurfaceRefusal, AmbientConversationGeometryDiagnostic, AmbientConversationGeometryStage, AmbientConversationLayerPlacement, AmbientConversationTargetRole } from "../lib/ambient-conversation-placement";
import { useAmbientIdleAvatar, type RetainedEmptyAvatarRefusal } from "../hooks/use-ambient-idle-avatar";
import { useAmbientIdleMore } from "../hooks/use-ambient-idle-more";
import { captureCheckedEmptyAmbientReceipt, type CheckedEmptyAmbientReceipt } from "../lib/checked-empty-ambient-receipt";
import { createCompactConversationRegistry, type CompactConversationRegistryClaim, type CompactDedicatedHandoff } from "../lib/compact-conversation-registry";
import { measureCompactDedicatedPane, verifyCompactDedicatedPaneInteraction, verifyCompactDedicatedRecoveryInteraction, type CompactDedicatedPaneInput, type CompactDedicatedRecoveryControl } from "../lib/compact-dedicated-pane-receipt";
import { readCurrentCompactConversationOffer, readTrustedCompactConversationInvoker } from "../lib/compact-conversation-native-choice";
import type { CompactConversationOwnerObservation } from "../lib/compact-conversation-intent";
import { checkedAmbientExposedTarget, type AmbientIdleMoreAccess } from "../lib/ambient-idle-more";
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

/** Acquire the actual local operation ticket before notifying React or running
 * a retry callback. A reentrant attempt cannot observe an empty live set. */
export function claimAmbientRecoverySpeech(operations: Set<object>, eligible: () => boolean,
  changed: (pending: number) => void): (() => void) | null {
  if (operations.size !== 0 || !eligible() || operations.size !== 0) return null;
  const ticket = {};
  operations.add(ticket);
  changed(operations.size);
  return () => { if (operations.delete(ticket)) changed(operations.size); };
}

/** Parent mount ownership, independent of the current chapter. An admitted
 * dedicated route remains the sole local mount until its explicit release. This
 * selector grants no native claim, geometry, host action or interaction authority. */
export function resolveAmbientConversationMount<T>(currentOpen: boolean, current: T | null,
  captured: { readonly session: T } | null): { readonly session: T | null; readonly ownsConversation: boolean } {
  if (captured) return { session: captured.session, ownsConversation: true };
  return currentOpen && current !== null ? { session: current, ownsConversation: true } : { session: null, ownsConversation: false };
}

/** Before native close, its implicit background inertness prevents hit testing.
 * Check finite painted source geometry (including clipped/visually hidden ancestors)
 * without treating implicit inertness as reachability. After close, require actual
 * exposed target readback as well. Neither observation grants host operations. */
export function readAmbientReturnTarget(fallback: HTMLElement, target: HTMLElement | null,
  button: boolean, afterClose: boolean): boolean {
  try {
    const doc = fallback.ownerDocument, view = doc.defaultView;
    if (!view || !(target instanceof view.HTMLElement) || !fallback.isConnected || !target.isConnected ||
        target.ownerDocument !== doc || !fallback.contains(target) ||
        target.closest('[hidden],[inert],[aria-hidden="true"],.sr-only')) return false;
    if (button && (!(target instanceof view.HTMLButtonElement) || target.disabled || target.type !== "button" ||
        target.matches(":disabled") || target.tabIndex < 0 || target.closest('[aria-disabled="true"],fieldset[disabled]'))) return false;
    const rect = target.getBoundingClientRect(), viewport = view.visualViewport;
    const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? view.innerWidth, height = viewport?.height ?? view.innerHeight;
    const finiteRect = (r: DOMRect) => [r.left, r.top, r.right, r.bottom, r.width, r.height].every(Number.isFinite) &&
      r.width > 1 && r.height > 1;
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0 ||
        !target.getClientRects().length || !finiteRect(rect) ||
        rect.left < left || rect.top < top || rect.right > left + width || rect.bottom > top + height ||
        (button && (rect.width < 44 || rect.height < 44))) return false;
    for (let node: HTMLElement | null = target; node; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
          (style.opacity && !(Number(style.opacity) > 0)) || (style.clip && style.clip !== "auto") ||
          (style.clipPath && style.clipPath !== "none") || (node === target && button && style.pointerEvents !== "auto")) return false;
      if (node === target) continue;
      const clipsX = ["auto", "scroll", "hidden", "clip", "overlay"].includes(style.overflowX || style.overflow);
      const clipsY = ["auto", "scroll", "hidden", "clip", "overlay"].includes(style.overflowY || style.overflow);
      if (clipsX || clipsY) {
        const outer = node.getBoundingClientRect(), x = outer.left + node.clientLeft, y = outer.top + node.clientTop;
        if (!finiteRect(outer) || ![x, y, node.clientWidth, node.clientHeight].every(Number.isFinite) ||
            (clipsX && (node.clientWidth <= 0 || rect.left < x || rect.right > x + node.clientWidth)) ||
            (clipsY && (node.clientHeight <= 0 || rect.top < y || rect.bottom > y + node.clientHeight))) return false;
      }
    }
    if (!afterClose) return true;
    if (button) return !!checkedAmbientExposedTarget(target as HTMLButtonElement);
    return ([[.25, .5], [.5, .5], [.75, .5]] as const).every(([x, y]) => {
      const hit = doc.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y);
      return !!hit && target.contains(hit);
    });
  } catch { return false; }
}

type AmbientDedicatedCaret = { visit: object; text: string; start: number; end: number;
  direction: NonNullable<HTMLInputElement["selectionDirection"]>; scrollLeft: number };

/** A recovery remount is not new draft custody. Once either blocked or already
 * closed-unqualified, preserve the exact earlier same-visit/raw selection. */
export function captureAmbientDedicatedCaret(visit: object, raw: string, field: HTMLInputElement | null,
  container: HTMLElement, retained: AmbientDedicatedCaret | null, recovery: {
    returnBlocked?: boolean; returnUnqualified?: boolean; source?: { phase: string };
  }): AmbientDedicatedCaret | null {
  if ((recovery.returnBlocked || recovery.returnUnqualified || recovery.source?.phase === "returned") &&
      retained?.visit === visit && retained.text === raw) return retained;
  if (raw.length > 0 && field?.isConnected && container.contains(field) && field.value === raw &&
      field.selectionStart !== null && field.selectionEnd !== null && field.selectionDirection !== null && Number.isFinite(field.scrollLeft)) {
    return { visit, text: raw, start: field.selectionStart, end: field.selectionEnd,
      direction: field.selectionDirection, scrollLeft: field.scrollLeft };
  }
  return retained;
}

type AmbientCloseCaretPointer = Pick<PointerEvent, "type" | "isTrusted" | "target" | "button" | "pointerId" | "isPrimary">;
type AmbientCloseCaretClick = Pick<MouseEvent, "type" | "isTrusted" | "target" | "button" | "detail"> & { pointerId?: number };
type AmbientCloseCaretToken = Readonly<{
  route: object; pane: HTMLDialogElement; button: HTMLButtonElement; field: HTMLInputElement;
  pointerId: number; released: boolean; caret: AmbientDedicatedCaret;
}>;

/** A real Close press can blur a horizontally scrolled native input before
 * click. Capture its exact live caret while focused, without preventing the
 * native press or granting authority to close the current pane. */
export function captureAmbientCloseCaret(route: object, visit: object, raw: string, pane: HTMLDialogElement,
  button: HTMLButtonElement, field: HTMLInputElement | null, event: AmbientCloseCaretPointer): AmbientCloseCaretToken | null {
  if (event.type !== "pointerdown" || !event.isTrusted || event.target !== button || event.button !== 0 || !event.isPrimary ||
      !Number.isSafeInteger(event.pointerId) || event.pointerId < 0 || !pane.open || !pane.isConnected ||
      !button.isConnected || button.disabled || button.type !== "button" || !pane.contains(button) ||
      !field?.isConnected || field.type !== "text" || !pane.contains(field) || field.ownerDocument !== pane.ownerDocument ||
      field.ownerDocument.activeElement !== field || field.readOnly || field.disabled || field.value !== raw) return null;
  const caret = captureAmbientDedicatedCaret(visit, raw, field, pane, null, {});
  return caret ? { route, pane, button, field, pointerId: event.pointerId, released: false, caret } : null;
}

/** A canceled/foreign press cannot later contribute a pre-blur scroll value. */
export function releaseAmbientCloseCaret(token: AmbientCloseCaretToken | null, route: object,
  button: HTMLButtonElement, event: AmbientCloseCaretPointer): AmbientCloseCaretToken | null {
  return token && token.route === route && token.button === button && event.type === "pointerup" && event.isTrusted &&
    event.target === button && event.button === 0 && event.isPrimary && token.pointerId === event.pointerId &&
    token.pane.open && token.pane.isConnected && button.isConnected && !button.disabled && token.pane.contains(button)
    ? { ...token, released: true } : null;
}

/** Consume only the matching actual native click with unchanged raw/selection.
 * Horizontal scroll alone may have changed because the field lost focus.
 * The original close and geometry/registry guards still decide the action. */
export function readAmbientCloseCaret(token: AmbientCloseCaretToken | null, route: object, pane: HTMLDialogElement | null,
  button: HTMLButtonElement, field: HTMLInputElement | null, raw: string, event: AmbientCloseCaretClick): AmbientDedicatedCaret | null {
  if (!token?.released || token.route !== route || token.pane !== pane || token.button !== button || token.field !== field ||
      event.type !== "click" || !event.isTrusted || event.target !== button || event.button !== 0 ||
      !Number.isSafeInteger(event.detail) || event.detail <= 0 || event.pointerId !== token.pointerId || !pane?.open || !pane.isConnected ||
      !button.isConnected || button.disabled || !pane.contains(button) || !field?.isConnected || !pane.contains(field) || field.readOnly || field.disabled || field.value !== raw || token.caret.text !== raw ||
      field.selectionStart !== token.caret.start || field.selectionEnd !== token.caret.end ||
      field.selectionDirection !== token.caret.direction) return null;
  return token.caret;
}

type AmbientAuthorCaretGesture = Pick<Event, "type" | "isTrusted" | "target"> & {
  button?: number; isPrimary?: boolean; key?: string; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean;
};

/** A remount or programmatic focus is not an author selection. Only a trusted
 * completed primary pointer gesture or selection key on the actual focused
 * field can supersede unresolved same-visit/raw custody. Never move focus or
 * selection here. The caller supplies the current physical owner/hit guard. */
export function captureAmbientAuthorCaret(visit: object, raw: string, field: HTMLInputElement,
  container: HTMLElement, retained: AmbientDedicatedCaret | null, gesture: AmbientAuthorCaretGesture,
  current: () => boolean): AmbientDedicatedCaret | null {
  const pointer = gesture.type === "pointerup" && gesture.button === 0 && gesture.isPrimary === true;
  const key = gesture.type === "keyup" && !gesture.isComposing &&
    (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(gesture.key ?? "") ||
      ((gesture.ctrlKey || gesture.metaKey) && gesture.key?.toLowerCase() === "a"));
  if (!retained || retained.visit !== visit || retained.text !== raw || !gesture.isTrusted || gesture.target !== field ||
      (!pointer && !key) || field.readOnly || field.ownerDocument.activeElement !== field || !current()) return retained;
  const captured = captureAmbientDedicatedCaret(visit, raw, field, container, null, {});
  return captured && current() && field.ownerDocument.activeElement === field && field.value === raw ? captured : retained;
}

/** The sole source composer must actually fit before closing the native pane.
 * Implicit native inertness prevents hit testing until close; afterward every
 * interior and edge sample must reach this same input. Read-only historical
 * text remains eligible for safe viewing, not mutation. */
export function readAmbientReturnComposer(fallback: HTMLElement, field: HTMLInputElement | null, afterClose: boolean): boolean {
  try {
    const doc = fallback.ownerDocument, view = doc.defaultView;
    if (!view || !(field instanceof view.HTMLInputElement) || field.type !== "text" || field.disabled ||
        field.matches(":disabled") || field.tabIndex < 0 || field.closest('[aria-disabled="true"],fieldset[disabled]') ||
        view.getComputedStyle(field).pointerEvents !== "auto" ||
        !readAmbientReturnTarget(fallback, field, false, afterClose)) return false;
    const rect = field.getBoundingClientRect();
    if (rect.width < 44 || rect.height < 44) return false;
    if (!afterClose) return true;
    const points: Array<[number, number]> = [];
    for (const x of [.25, .5, .75]) for (const y of [.25, .5, .75])
      points.push([rect.left + rect.width * x, rect.top + rect.height * y]);
    const dx = Math.min(2, rect.width / 4), dy = Math.min(2, rect.height / 4);
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    points.push([rect.left + dx, cy], [rect.right - dx, cy], [cx, rect.top + dy], [cx, rect.bottom - dy]);
    return points.every(([x, y]) => { const hit = doc.elementFromPoint(x, y); return !!hit && field.contains(hit); });
  } catch { return false; }
}

/** Native close may synchronously run focus handlers. Never promote a changed
 * route, pane or source after that call; actual closed state is mandatory. */
export function closeAmbientReturnPane(pane: HTMLDialogElement | null, current: () => boolean): boolean {
  if (!current()) return false;
  try { if (pane?.open) pane.close(); } catch { return false; }
  return current() && !pane?.open;
}

/** A blocked return may keep protected controls in an open native pane only.
 * If that exact pane closes unexpectedly (or is absent), recover the original
 * fallback without treating the close as qualification or reopening the pane. */
export function shouldRecoverClosedAmbientReturn<T extends { readonly source: { readonly phase: string }; readonly returnBlocked?: boolean }>(
  route: T, current: T | null, pane: HTMLDialogElement | null, currentPane: HTMLDialogElement | null): boolean {
  return route === current && route.source.phase === "returning" && route.returnBlocked === true &&
    pane === currentPane && !pane?.open;
}

/** Retained local evidence is presentation-independent. Both the normal source
 * and the native transcript render these same facts without introducing controls
 * or changing the owning turn, receipt, undo result or speech error. */
export function AmbientRetainedEvidence({ note, outcomeNote, speechError, receiptText }: {
  note?: string | null; outcomeNote?: string | null; speechError?: string | null; receiptText?: string | null;
}) {
  const facts = [...new Set([outcomeNote, note, speechError].filter((value): value is string => !!value))];
  return <>
    {facts.length > 0 ? <p className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground"
      role="status" data-testid="ambient-note">{facts.join(" · ")}</p> : null}
    {receiptText ? <p className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground"
      role="status" data-testid="ambient-voice-receipt">{receiptText}</p> : null}
  </>;
}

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
  type DedicatedRoute = Readonly<{ session: FloatingSession; source: FloatingVoiceLayerDedicatedHold;
    returnBlocked?: boolean; returnUnqualified?: boolean }>;
  const [dedicatedRoute, setDedicatedRoute] = useState<DedicatedRoute | null>(null);
  const dedicatedRouteRef = useRef<DedicatedRoute | null>(null);
  const [landscapeResumeGeneration, setLandscapeResumeGeneration] = useState(0);
  const landscapeResumeGenerationRef = useRef(0);
  const dedicatedPane = useRef<HTMLDialogElement>(null);
  const dedicatedCloseCaret = useRef<AmbientCloseCaretToken | null>(null);
  const dedicatedChoice = useRef<{ button: HTMLButtonElement; listener: (event: MouseEvent) => void } | null>(null);
  const openedDedicatedClaim = useRef<CompactConversationRegistryClaim | null>(null);
  const presentedDedicatedClaim = useRef<CompactConversationRegistryClaim | null>(null);
  const dedicatedTranscript = useRef<HTMLDivElement>(null);
  const dedicatedScroll = useRef<{ visit: object; top: number } | null>(null);
  const attemptedDedicatedScroll = useRef<CompactConversationRegistryClaim | null>(null);
  const [dedicatedOptions, setDedicatedOptions] = useState(false);
  const dedicatedRecoveryObservation = useRef<object | null>(null);
  const dedicatedOptionsId = useId();
  const commitDedicatedRoute = useCallback((route: DedicatedRoute | null) => {
    dedicatedCloseCaret.current = null;
    dedicatedRouteRef.current = route;
    setDedicatedRoute(route);
  }, []);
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
  const retainedCaret = useRef<AmbientDedicatedCaret | null>(null);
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
          retained.end >= retained.start && retained.end <= retained.text.length && Number.isFinite(retained.scrollLeft) &&
          visible(node) && visible(field);
      };
      const focus = doc.activeElement;
      if (!stillCurrent() || (focus !== node && (focus !== request.source || !request.source.isConnected))) return;
      field.focus({ preventScroll: true });
      // Focus handlers can synchronously retire the current owner or disable/replace
      // the field. Repeat all the same current facts before touching its selection.
      if (doc.activeElement !== field || !stillCurrent()) return;
      try {
        field.setSelectionRange(retained.start, retained.end, retained.direction);
        if (doc.activeElement !== field || !stillCurrent()) return;
        field.scrollLeft = retained.scrollLeft;
        if (doc.activeElement === field && stillCurrent() && field.selectionStart === retained.start &&
            field.selectionEnd === retained.end && field.selectionDirection === retained.direction &&
            field.scrollLeft === retained.scrollLeft) retainedCaret.current = null;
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
  const readLiveRecoverySpeech = useCallback(() => localFloatingOps.current.size === 0 &&
    !!floatingSessionRef.current?.open && !busyRef.current && !stoppingRef.current && !startUnconfirmedRef.current &&
    !floatingDictation.current && speech.readRecoveryRetrySafe(), [speech.readRecoveryRetrySafe]);
  const beginRecoverySpeech = useCallback(() => claimAmbientRecoverySpeech(localFloatingOps.current,
    readLiveRecoverySpeech, setFloatingLocalPending), [readLiveRecoverySpeech]);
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
          draftScope.current = text.length > 0 ? captured.scopeEpoch : null;
          retainedCaret.current = null;
          setInput(text);
        } else {
          setNote("The recognized words belong to the original conversation and were not sent.");
        }
        return;
      }
      if (startUnconfirmedRef.current || priorDraft()) return;
      draftScope.current = null;
      retainedCaret.current = null;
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

  const readAloud = useCallback((recovery = false) => {
    const recoveryFinish = recovery ? beginRecoverySpeech() : null;
    if (recovery && !recoveryFinish) return;
    markLandscapeAttempt();
    const text = chapterContent.trim();
    if (!text) {
      setNote("There is nothing to read in this chapter yet.");
      recoveryFinish?.();
      return;
    }
    setNote("");
    const finish = recoveryFinish ?? beginFloatingLocal();
    void speech.speak(`${chapterTitle}. ${text}`, chapterTitle).finally(finish);
  }, [chapterContent, chapterTitle, speech, beginFloatingLocal, beginRecoverySpeech, markLandscapeAttempt]);

  // Asked out loud, the answer is read fresh, so it is never a line from before the last change.
  const whereAmI = useCallback(async (recovery = false) => {
    const recoveryFinish = recovery ? beginRecoverySpeech() : null;
    if (recovery && !recoveryFinish) return;
    markLandscapeAttempt();
    setNote("");
    const finish = recoveryFinish ?? beginFloatingLocal();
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
  }, [bookId, chapterId, refresh, speech, beginFloatingLocal, beginRecoverySpeech, markLandscapeAttempt]);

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
    retainedCaret.current = null;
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

  const holdActions = running || stopping || startUnconfirmed || dictation.state !== "idle" || input.length > 0;
  const showActions = expanded || holdActions;
  const scopeIdle = idleReceipt?.bookId === bookId && idleReceipt.chapterId === chapterId && status?.working === false;
  const floatingCurrent = floatingSession?.bookId === bookId && floatingSession.chapterId === chapterId &&
    floatingSession.scopeEpoch === floatingScopeEpoch.current;
  const floatingOpenCurrent = !!floatingCurrent && floatingSession?.open === true;
  // A native route owns the original local session even when the current page scope
  // changes (for example, a real first chapter is created). Never remount a new
  // ordinary composer/Stop before the retained source completes its return.
  const dedicatedOwned = dedicatedRoute !== null;
  const dedicatedHolding = dedicatedRoute?.source.phase === "holding";
  const dedicatedBlocked = dedicatedRoute?.source.phase === "returning" && dedicatedRoute.returnBlocked === true;
  const dedicatedDisplayPane = dedicatedHolding || dedicatedBlocked;
  const conversationMount = resolveAmbientConversationMount(floatingOpenCurrent, floatingSession, dedicatedRoute);
  const floatingDisplayOpen = conversationMount.ownsConversation;
  const mountedFloatingSession = conversationMount.session;
  const voiceReceiptsSettled = [speech.receipt, dictation.receipt].every((receipt) => !receipt ||
    (receipt.status === "success" && (receipt.charge.state === "reported" || receipt.charge.state === "none")));
  const floatingActive = running || stopping || startUnconfirmed || dictation.state !== "idle";
  // A purely local unsent draft is not active work. Explicit collapse retains it and its caret.
  const safeFloatingCollapse = !!scopeIdle && !floatingActive && floatingLocalPending === 0 &&
    !busyRef.current && !startUnconfirmedRef.current &&
    !speech.error && unavailableDeviceVoice === null && speech.phase === "idle" && !speech.speaking && !speech.paused &&
    dictation.state === "idle" && !unconfirmedPrompt && voiceReceiptsSettled && !note && floatingSettled;
  const speechRecoveryNeeded = !!speech.error || unavailableDeviceVoice !== null;
  // Never replace an outcome with unknown billing merely to escape a failed return.
  const retrySpeechRecovery = dedicatedBlocked && !!speech.error && speech.phase === "idle" && !speech.speaking && !speech.paused &&
    !floatingActive && floatingLocalPending === 0 && !busyRef.current && !stoppingRef.current && !startUnconfirmedRef.current &&
    !unconfirmedPrompt && readLiveRecoverySpeech();
  const recoveryObservation = Object.freeze({ route: dedicatedRoute, speechRecoveryNeeded, retrySpeechRecovery });
  dedicatedRecoveryObservation.current = recoveryObservation;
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
    if (dedicatedRouteRef.current) return null;
    if (floatingSessionRef.current?.open) return readExpandedEmptyVisit(parentVisit)?.slotIdentity ?? null;
    return readCheckedEmptyParentVisit?.() === parentVisit ? currentCheckedEmptyOwner.current?.() ?? null : null;
  }, [readCheckedEmptyParentVisit, readExpandedEmptyVisit]);
  const landscapeLastPublished = useRef(false);
  useLayoutEffect(() => {
    const anchor = ambientAnchor.current;
    const checked = lastStatus.current;
    const currentScope = committedScope.current;
    const bridgeRead = landscapeIdleBridge.current;
    landscapeSafetyProof.current = anchor?.isConnected && safeFloatingCollapse && !floatingOpenCurrent && !dedicatedRouteRef.current &&
      !landscapeAttempted.current && !expanded && !retainedPriorDraft && input.length === 0 && !reply && !heard &&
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
    // Keep the original bridge owner's negative reader while dedicated custody is
    // active. Do not register a new idle owner on a chapter/scope transition.
    if (dedicatedRouteRef.current || !registerLandscapeModalSafety || !anchor?.isConnected ||
        scope.bookId !== bookId || scope.chapterId !== chapterId) return;
    const bridgeOwner = { bridge, retired: false, generation: landscapeResumeGeneration };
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
      if (bridgeOwner.retired || bridgeOwner.generation !== landscapeResumeGenerationRef.current) return refuse("bridge-retired");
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
      if (dedicatedRouteRef.current || floatingSessionRef.current?.open) return refuse("floating-open");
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
  }, [bookId, chapterId, registerLandscapeModalSafety, readCheckedEmptyParentVisit, landscapeResumeGeneration]);
  // The independently reachable 44px launcher stays measured while its explicitly opened
  // bubble layer is active; it is not proof that listening/turn work is idle.
  const avatar = useAmbientIdleAvatar({ eligible: !dedicatedOwned && (compact || floatingOpenCurrent), bookId, chapterId, anchor: ambientAnchor,
    checkedEmptyParentVisit: chapterId === null ? emptyParentVisit : undefined,
    readCheckedEmptyOwner: chapterId === null && readCheckedEmptyParentVisit ? readCurrentCheckedEmptyOwner : undefined,
    localToggle: actionsToggle, readCheckedLandscapeMenu: !(chapterId === null && readCheckedEmptyParentVisit) &&
      !dedicatedOwned && legacyCompact && safeFloatingCollapse && !floatingOpenCurrent ? readCheckedLandscapeMenu : undefined });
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
  // Historical terminal custody needs a current parent and local session, but the
  // original floating avatar/card will deliberately detach. Never revive their
  // old geometry or use this owner observation as a current native click.
  const readRetainedCompactOwner = useCallback((receipt: FloatingVoiceLayerTerminalNoFit): CompactConversationOwnerObservation | null => {
    const visit = emptyExpandedVisit.current, session = floatingSessionRef.current;
    if (!visit || receipt.continuation !== visit || session !== visit.session || !session.open ||
        session.scopeEpoch !== floatingScopeEpoch.current || visit.scope !== committedScope.current ||
        session.chapterId !== null || session.bookId !== visit.scope.bookId ||
        visit.bridge !== window.studio || visit.bridgeOwner !== landscapeBridgeOwner.current || visit.bridgeOwner.retired ||
        receipt.owner !== session.owner || receipt.expandedIntent !== session.intent || receipt.layoutRevision !== session.intent ||
        receipt.anchor !== visit.anchor || receipt.avatar !== visit.source ||
        visit.anchor !== ambientAnchor.current || !visit.anchor.isConnected || emptyParentVisit !== visit.parentVisit ||
        readCheckedEmptyParentVisit?.() !== visit.parentVisit) return null;
    return { parentVisit: visit.parentVisit, ambientVisit: visit.scope, bridge: visit.bridge, bridgeOwner: visit.bridgeOwner,
      sessionOwner: session.owner, sessionVisit: session.visit, sessionIntent: session.intent, bookId: session.bookId,
      chapterId: session.chapterId, parentSavedEmpty: true, sessionOpen: session.open };
  }, [emptyParentVisit, readCheckedEmptyParentVisit]);
  const receiveTerminalEmptyNoFit = useCallback((receipt: FloatingVoiceLayerTerminalNoFit) => {
    const visit = emptyExpandedVisit.current;
    if (!visit || readExpandedEmptyVisit(visit.parentVisit) !== visit || receipt.continuation !== visit ||
        !receipt.card.isConnected || receipt.card.ownerDocument !== visit.anchor.ownerDocument ||
        compactRegistry.historical()) return;
    const owner = readRetainedCompactOwner(receipt);
    if (owner) compactRegistry.retain(receipt, owner, compactViewportVisit.current, receipt.reason, visit.anchor);
  }, [readExpandedEmptyVisit, readRetainedCompactOwner, compactRegistry]);
  const openFloatingDetails = useCallback((source?: HTMLButtonElement, emptyOpening?: EmptySlotOpening) => {
    const previous = floatingSessionRef.current;
    if (dedicatedRouteRef.current || priorDraft()) return;
    const same = previous?.bookId === bookId && previous.chapterId === chapterId &&
      previous.scopeEpoch === floatingScopeEpoch.current;
    if (!same && previous && (!floatingSettled || busyRef.current || startUnconfirmedRef.current || input.length > 0)) {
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
  const more = useAmbientIdleMore({ eligible: !dedicatedOwned && compact && avatar.fallbackRequired, owner: avatar.owner,
    bookId, chapterId, anchor: ambientAnchor, localToggle: actionsToggle, access: moreAccess, openDetails: openFloatingDetails });
  const moreHidden = more.hideLauncher;
  const hideIdleLauncher = (compact && (avatar.hideLauncher || moreHidden)) || floatingDisplayOpen;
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
        retained.end <= retained.text.length && Number.isFinite(retained.scrollLeft) && (!receipt.checkedEmpty || !!interactionRead) &&
        (!interactionRead || (emptyInteractionRead.current === interactionRead && interactionRead(field)));
    };
    const focus = doc.activeElement;
    const opener = receipt.checkedEmpty ? readEmptyLayerContinuation()?.source ?? null : floatingAvatarButton;
    if (!stillCurrent() || (focus !== receipt.card &&
        (focus !== opener || opener !== receipt.avatar || !opener?.isConnected))) return;
    field.focus({ preventScroll: true });
    if (doc.activeElement !== field || !stillCurrent()) return;
    try {
      field.setSelectionRange(retained.start, retained.end, retained.direction);
      if (doc.activeElement !== field || !stillCurrent()) return;
      field.scrollLeft = retained.scrollLeft;
      if (doc.activeElement === field && stillCurrent() && field.selectionStart === retained.start &&
          field.selectionEnd === retained.end && field.selectionDirection === retained.direction &&
          field.scrollLeft === retained.scrollLeft) retainedCaret.current = null;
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
    if (dedicatedRouteRef.current) return;
    const session = floatingSessionRef.current;
    if (!session || session !== floatingSession || !floatingOpenCurrent || !safeFloatingCollapse ||
        busyRef.current || stoppingRef.current || startUnconfirmedRef.current || localFloatingOps.current.size ||
        floatingDictation.current) return;
    const field = floatingComposerRef.current;
    if (input.length > 0 && field?.isConnected && field.value === input && field.selectionStart !== null &&
        field.selectionEnd !== null && field.selectionDirection !== null && Number.isFinite(field.scrollLeft)) {
      retainedCaret.current = { visit: session.visit, text: input, start: field.selectionStart, end: field.selectionEnd,
        direction: field.selectionDirection, scrollLeft: field.scrollLeft };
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
    const owner = readRetainedCompactOwner(receipt);
    if (!owner) compactRegistry.retire();
    else compactRegistry.observeOwner(owner);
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
      const route = dedicatedRouteRef.current;
      if (route?.session === session && route.source.phase === "holding") commitDedicatedRoute({ ...route });
    };
    view.addEventListener("resize", retire);
    const viewport = view.visualViewport;
    viewport?.addEventListener("resize", retire);
    return () => {
      view.removeEventListener("resize", retire);
      viewport?.removeEventListener("resize", retire);
    };
  }, [checkedEmptyExpanded, floatingSession, compactRegistry, commitDedicatedRoute]);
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
    const route = dedicatedRouteRef.current;
    if (route) {
      if (dedicatedPane.current?.contains(target)) return route.returnBlocked ? blockedDedicatedTargetCurrent(route, target) : dedicatedTargetCurrent(route, target);
      if (route.source.phase !== "returned" || !route.source.fallback.contains(target) ||
          !target.isConnected || target.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
      return !!readRetainedCompactOwner(route.source.receipt) || target.getAttribute("data-testid") === "ambient-clear-prior-draft";
    }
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
  const dedicatedSafety = safeFloatingCollapse ? "idle" : activeTurnRole || listeningRole || (speaking && speech.phase !== "cancelling")
    ? "protected" : "unknown";
  const dedicatedRequired: CompactDedicatedPaneInput["required"] = [
    ...requiredLayerTargets.filter((role): role is CompactDedicatedPaneInput["required"][number] => role !== "move" && role !== "details"),
    ...(dedicatedSafety === "unknown" ? ["alert" as const] : [])
  ];
  const shortCompactViewport = (anchor: HTMLElement): boolean => {
    const viewport = anchor.ownerDocument.defaultView?.visualViewport;
    return !!viewport && viewport.scale === 1 && viewport.offsetLeft === 0 && viewport.offsetTop === 0 &&
      viewport.width >= 480 && viewport.width <= 699 && viewport.height <= 480 && viewport.width > viewport.height;
  };
  const otherNativeModal = (doc: Document, except?: HTMLDialogElement): boolean =>
    [...doc.querySelectorAll<HTMLElement>('dialog[open],[role="dialog"],[role="alertdialog"]')]
      .some((dialog) => dialog !== except && dialog.getClientRects().length > 0 && !dialog.closest('[hidden],[inert],[aria-hidden="true"]'));
  const canChooseDedicated = (receipt: FloatingVoiceLayerTerminalNoFit): boolean => {
    const anchor = receipt.anchor, doc = anchor.ownerDocument;
    return !dedicatedRouteRef.current && compactRegistry.historical() === receipt && !!readRetainedCompactOwner(receipt) &&
      shortCompactViewport(anchor) && safeFloatingCollapse && !busyRef.current && !stoppingRef.current &&
      !startUnconfirmedRef.current && localFloatingOps.current.size === 0 && !floatingDictation.current &&
      typeof doc.defaultView?.HTMLDialogElement?.prototype.showModal === "function" && !otherNativeModal(doc);
  };
  const captureDedicatedDraft = (route: DedicatedRoute, container: HTMLElement) => {
    const field = floatingComposerRef.current, raw = currentFloatingInput.current;
    retainedCaret.current = captureAmbientDedicatedCaret(route.session.visit, raw, field, container, retainedCaret.current, route);
  };
  const recordReturnedAuthorCaret = (field: HTMLInputElement, gesture: PointerEvent | KeyboardEvent) => {
    const route = dedicatedRouteRef.current, retained = retainedCaret.current, raw = currentFloatingInput.current;
    if (!route || route.source.phase !== "returned" || !retained) return;
    const { fallback } = route.source;
    const owns = () => dedicatedRouteRef.current === route && retainedCaret.current === retained &&
      floatingSessionRef.current === route.session && floatingFallbackRef.current === fallback &&
      floatingComposerRef.current === field && field.value === raw && currentFloatingInput.current === raw && !field.readOnly;
    const current = () => owns() && !!readRetainedCompactOwner(route.source.receipt) &&
      readAmbientReturnComposer(fallback, field, true) && owns();
    const captured = captureAmbientAuthorCaret(route.session.visit, raw, field, fallback, retained, gesture, current);
    if (captured !== retained && current()) retainedCaret.current = captured;
  };
  const attachDedicatedChoice = (button: HTMLButtonElement | null, offered: FloatingVoiceLayerTerminalNoFit | null) => {
    const old = dedicatedChoice.current;
    if (old) old.button.removeEventListener("click", old.listener);
    dedicatedChoice.current = null;
    if (!button) return;
    const listener = (event: MouseEvent) => {
      const fallback = floatingFallbackRef.current, session = floatingSessionRef.current;
      if (!fallback || !session || dedicatedChoice.current?.button !== button ||
          !readTrustedCompactConversationInvoker(event, button, fallback)) return;
      const receipt = readCurrentCompactConversationOffer(offered, compactRegistry.historical(), fallback, button);
      if (!receipt || !canChooseDedicated(receipt)) return;
      const owner = readRetainedCompactOwner(receipt);
      if (!owner || session.owner !== owner.sessionOwner || session.intent !== owner.sessionIntent) return;
      const claim = compactRegistry.begin("dedicated", { ...owner, refusalVisit: receipt, terminalNoFit: true, refusal: receipt.reason,
        fallback, invoker: button, currentFallback: floatingFallbackRef.current === fallback && fallback.isConnected,
        currentInvoker: dedicatedChoice.current?.button === button && button.isConnected, canChangePresentation: true,
        shortLandscape: true, viewportVisit: compactViewportVisit.current, anchor: receipt.anchor });
      if (!claim) return;
      const route: DedicatedRoute = { session, source: { receipt, claim, fallback, invoker: button, phase: "holding" } };
      captureDedicatedDraft(route, fallback);
      setDedicatedOptions(false);
      commitDedicatedRoute(route);
    };
    dedicatedChoice.current = { button, listener };
    button.addEventListener("click", listener);
  };
  const readDedicatedHandoff = (route: DedicatedRoute): CompactDedicatedHandoff | null => {
    const { source } = route, pane = dedicatedPane.current, owner = readRetainedCompactOwner(source.receipt);
    if (dedicatedRouteRef.current !== route || source.phase !== "holding" || !owner || !pane ||
        floatingSessionRef.current !== route.session || floatingFallbackRef.current !== source.fallback ||
        dedicatedChoice.current?.button !== source.invoker || !shortCompactViewport(source.receipt.anchor) ||
        otherNativeModal(pane.ownerDocument, pane)) return null;
    return { ...owner, viewportVisit: compactViewportVisit.current, refusalVisit: source.receipt,
      anchor: source.receipt.anchor, fallback: source.fallback, invoker: source.invoker, pane,
      canChangePresentation: safeFloatingCollapse && !busyRef.current && !stoppingRef.current && !startUnconfirmedRef.current,
      shortLandscape: true };
  };
  const dedicatedInput = (route: DedicatedRoute): CompactDedicatedPaneInput | null => {
    const pane = dedicatedPane.current, { source } = route;
    if (dedicatedRouteRef.current !== route || source.phase !== "holding" || !pane || !pane.open || !pane.matches(":modal")) return null;
    const viewportVisit = compactViewportVisit.current;
    const readCurrent = () => {
      if (dedicatedRouteRef.current !== route || compactViewportVisit.current !== viewportVisit ||
          dedicatedPane.current !== pane || floatingFallbackRef.current !== source.fallback ||
          dedicatedChoice.current?.button !== source.invoker || !source.fallback.isConnected || !source.invoker.isConnected ||
          !source.fallback.contains(source.invoker) || otherNativeModal(pane.ownerDocument, pane)) return null;
      if (presentedDedicatedClaim.current === source.claim) {
        const owner = readRetainedCompactOwner(source.receipt);
        return owner ? compactRegistry.readPresentedDedicated(source.claim, owner, pane, viewportVisit) : null;
      }
      const handoff = readDedicatedHandoff(route);
      return handoff ? compactRegistry.readDedicatedPending(source.claim, handoff) : null;
    };
    const current = readCurrent();
    if (!current) return null;
    const targets = [...pane.querySelectorAll<HTMLElement>("[data-compact-conversation-target]")].map((element) => ({
      role: element.getAttribute("data-compact-conversation-target") as CompactDedicatedPaneInput["required"][number], element }));
    return { ...current, readCurrent, pane, safety: dedicatedSafety, required: dedicatedRequired, targets };
  };
  const dedicatedTargetCurrent = (route: DedicatedRoute, target?: HTMLElement): boolean => {
    if (presentedDedicatedClaim.current !== route.source.claim) return false;
    const current = dedicatedInput(route), receipt = current && measureCompactDedicatedPane(current);
    return !!current && !!receipt && verifyCompactDedicatedPaneInteraction(current, receipt, target);
  };
  // This is a distinct, limited recovery path. The registry's presented claim
  // is already retired. Only the exact retained source may retry returning;
  // read-only speech retry also requires the original live book/chapter owner.
  const blockedDedicatedSourceCurrent = (route: DedicatedRoute, pane: HTMLDialogElement): boolean => {
    const { source } = route;
    return dedicatedRouteRef.current === route && dedicatedRecoveryObservation.current === recoveryObservation &&
      recoveryObservation.route === route && source.phase === "returning" && route.returnBlocked === true &&
      openedDedicatedClaim.current === source.claim && presentedDedicatedClaim.current === null &&
      floatingSessionRef.current === route.session && route.session.open &&
      source.receipt.owner === route.session.owner && source.receipt.expandedIntent === route.session.intent &&
      dedicatedPane.current === pane && pane.isConnected && pane.open && pane.matches(":modal") &&
      source.receipt.anchor === ambientAnchor.current && source.receipt.anchor.isConnected &&
      floatingFallbackRef.current === source.fallback && source.fallback.isConnected &&
      dedicatedChoice.current?.button === source.invoker && source.invoker.isConnected && source.fallback.contains(source.invoker) &&
      !otherNativeModal(pane.ownerDocument, pane);
  };
  const blockedDedicatedTargetCurrent = (route: DedicatedRoute, target: HTMLElement,
    explicit?: "return" | "close" | "menu-toggle"): boolean => {
    const pane = dedicatedPane.current;
    if (!pane || !blockedDedicatedSourceCurrent(route, pane)) return false;
    const control = explicit ?? target.getAttribute("data-compact-conversation-option");
    const allowed: CompactDedicatedRecoveryControl[] = ["return"];
    if (safeFloatingCollapse) allowed.push("close");
    // Local recovery settings are associated with the captured speech controller.
    // They do not read or mutate manuscript data after a parent/chapter transition.
    if (speechRecoveryNeeded) allowed.push("menu-toggle", "reading-speed", "reading-voice");
    if (retrySpeechRecovery && readRetainedCompactOwner(route.source.receipt)) {
      if (chapterContent.trim() && actions.some(action => action.id === "read_aloud" && action.available)) allowed.push("read_aloud");
      if (status && actions.some(action => action.id === "where_am_i" && action.available)) allowed.push("where_am_i");
    }
    const name = allowed.find(value => value === control);
    if (!name) return false;
    const retry = name === "read_aloud" || name === "where_am_i";
    const readCurrent = () => blockedDedicatedSourceCurrent(route, pane) &&
      (!retry || (readLiveRecoverySpeech() && !!readRetainedCompactOwner(route.source.receipt))) ? route : null;
    return verifyCompactDedicatedRecoveryInteraction({ route, pane, anchor: route.source.receipt.anchor, allowed, readCurrent }, target, name);
  };
  const retryBlockedDedicatedReturn = (route: DedicatedRoute) => {
    const pane = dedicatedPane.current;
    if (!pane || !blockedDedicatedSourceCurrent(route, pane)) return;
    captureDedicatedDraft(route, pane);
    const transcript = dedicatedTranscript.current;
    if (transcript && Number.isFinite(transcript.scrollTop)) dedicatedScroll.current = { visit: route.session.visit, top: transcript.scrollTop };
    if (blockedDedicatedSourceCurrent(route, pane)) commitDedicatedRoute({ ...route, returnBlocked: false });
  };
  const returnDedicated = (route: DedicatedRoute, explicit: boolean, closeCaret: AmbientDedicatedCaret | null = null) => {
    if (dedicatedRouteRef.current !== route || route.source.phase !== "holding") return;
    const owner = readRetainedCompactOwner(route.source.receipt);
    if (explicit && (!safeFloatingCollapse || !owner || !dedicatedTargetCurrent(route) ||
        !compactRegistry.close(route.source.claim, owner, true))) return;
    if (!explicit) compactRegistry.retire();
    const pane = dedicatedPane.current;
    const field = floatingComposerRef.current;
    if (explicit && closeCaret?.visit === route.session.visit && pane?.open && field?.isConnected && pane.contains(field) &&
        currentFloatingInput.current === closeCaret.text && field.value === closeCaret.text &&
        field.selectionStart === closeCaret.start && field.selectionEnd === closeCaret.end && field.selectionDirection === closeCaret.direction)
      retainedCaret.current = closeCaret;
    else if (pane) captureDedicatedDraft(route, pane);
    const transcript = dedicatedTranscript.current;
    if (transcript && Number.isFinite(transcript.scrollTop)) dedicatedScroll.current = { visit: route.session.visit, top: transcript.scrollTop };
    presentedDedicatedClaim.current = null;
    commitDedicatedRoute({ ...route, source: { ...route.source, phase: "returning" } });
  };
  const returnDedicatedSource = (source: FloatingVoiceLayerDedicatedHold) => {
    const route = dedicatedRouteRef.current;
    if (route?.source.claim === source.claim && route.source.receipt === source.receipt &&
        route.source.fallback === source.fallback && route.source.invoker === source.invoker) returnDedicated(route, false);
  };
  const collapseReturnedDedicated = () => {
    const route = dedicatedRouteRef.current;
    if (!route || (route.source.phase !== "returned" && !(route.source.phase === "returning" && route.returnUnqualified &&
          !dedicatedPane.current?.open)) || !safeFloatingCollapse || floatingSessionRef.current !== route.session ||
        busyRef.current || stoppingRef.current || startUnconfirmedRef.current || localFloatingOps.current.size || floatingDictation.current) return;
    // Release is an explicit safe collapse, never renewed presentation authority.
    // A failed closed return may retain its original raw snapshot even if its old
    // physical source could not be measured; do not rebind to a replacement field.
    if (floatingFallbackRef.current === route.source.fallback && route.source.fallback.isConnected)
      captureDedicatedDraft(route, route.source.fallback);
    if (ambientAnchor.current) closingFocus.current = { visit: route.session.visit, anchor: ambientAnchor.current };
    retireEmptyExpandedVisit();
    commitFloatingSession({ ...route.session, open: false });
    // Synchronously retire the old negative reader before the captured route is
    // released. The new generation registers independently on the next commit.
    landscapeResumeGenerationRef.current++;
    commitDedicatedRoute(null);
    setLandscapeResumeGeneration(landscapeResumeGenerationRef.current);
    openedDedicatedClaim.current = null;
    setExpanded(false);
  };
  useLayoutEffect(() => {
    const route = dedicatedRoute;
    if (!route || dedicatedRouteRef.current !== route) return;
    const pane = dedicatedPane.current, { source } = route;
    if (source.phase === "holding") {
      if (!pane?.isConnected) { returnDedicated(route, false); return; }
      if (openedDedicatedClaim.current !== source.claim) {
        if (!readDedicatedHandoff(route) || pane.open) { returnDedicated(route, false); return; }
        openedDedicatedClaim.current = source.claim;
        try { pane.showModal(); } catch { returnDedicated(route, false); return; }
      }
      const current = dedicatedInput(route), receipt = current && measureCompactDedicatedPane(current);
      if (!current || !receipt) { returnDedicated(route, false); return; }
      if (presentedDedicatedClaim.current !== source.claim) {
        if (!compactRegistry.commitDedicated(source.claim, () => readDedicatedHandoff(route), current, receipt)) {
          returnDedicated(route, false); return;
        }
        presentedDedicatedClaim.current = source.claim;
      }
      const scroll = dedicatedScroll.current;
      if (scroll?.visit === route.session.visit && dedicatedTranscript.current && dedicatedTargetCurrent(route) &&
          attemptedDedicatedScroll.current !== source.claim) {
        attemptedDedicatedScroll.current = source.claim;
        dedicatedTranscript.current.scrollTop = scroll.top;
        if (dedicatedTranscript.current.scrollTop === scroll.top) dedicatedScroll.current = null;
      }
      const retained = retainedCaret.current, field = floatingComposerRef.current;
      if (retained?.visit === route.session.visit && field && pane.contains(field) &&
          field.value === retained.text && currentFloatingInput.current === retained.text && dedicatedTargetCurrent(route, field) &&
          (pane.contains(pane.ownerDocument.activeElement) || pane.ownerDocument.activeElement === source.invoker)) {
        field.focus({ preventScroll: true });
        if (pane.ownerDocument.activeElement !== field || !dedicatedTargetCurrent(route, field)) return;
        try {
          field.setSelectionRange(retained.start, retained.end, retained.direction);
          if (pane.ownerDocument.activeElement !== field || !dedicatedTargetCurrent(route, field)) return;
          field.scrollLeft = retained.scrollLeft;
          if (pane.ownerDocument.activeElement === field && dedicatedTargetCurrent(route, field) &&
              field.selectionStart === retained.start && field.selectionEnd === retained.end && field.selectionDirection === retained.direction &&
              field.scrollLeft === retained.scrollLeft) retainedCaret.current = null;
        } catch { /* Retain the raw same-visit capture if actual restoration is not confirmed. */ }
      }
    } else if (shouldRecoverClosedAmbientReturn(route, dedicatedRouteRef.current, pane, dedicatedPane.current)) {
      // Native close can occur asynchronously after a blocked return. Never leave
      // the only protected controls mounted in its now-closed dialog.
      commitDedicatedRoute({ ...route, returnBlocked: false, returnUnqualified: true });
    } else if (source.phase === "returning" && !route.returnBlocked && !route.returnUnqualified) {
      // Rehome the single physical controls first. A native modal implicitly inerts
      // its background; geometry can be checked before close, hit readback only after.
      const fallback = source.fallback, field = floatingComposerRef.current, raw = currentFloatingInput.current;
      const sourceCurrent = (expected: DedicatedRoute): boolean =>
        dedicatedRouteRef.current === expected && expected.source.claim === source.claim &&
        expected.source.receipt === source.receipt && expected.source.fallback === fallback && expected.source.invoker === source.invoker &&
        floatingSessionRef.current === route.session && floatingFallbackRef.current === fallback && fallback.isConnected &&
        dedicatedChoice.current?.button === source.invoker && source.invoker.isConnected && fallback.contains(source.invoker) &&
        floatingComposerRef.current === field && !!field?.isConnected && fallback.contains(field) &&
        field.value === raw && currentFloatingInput.current === raw &&
        (expected.source.phase === "returning" ? dedicatedPane.current === pane :
          expected.source.phase === "returned" && !pane?.open && (dedicatedPane.current === pane || dedicatedPane.current === null));
      const controlsCurrent = (expected: DedicatedRoute, afterClose: boolean): boolean => {
        if (!sourceCurrent(expected) || (afterClose && (pane?.open || otherNativeModal(fallback.ownerDocument, pane ?? undefined))) ||
            !readAmbientReturnComposer(fallback, field, afterClose)) return false;
        const visible = (selector: string, button = false): boolean =>
          readAmbientReturnTarget(fallback, fallback.querySelector<HTMLElement>(selector), button, afterClose);
        const currentStop = !!turnRef.current && !stoppingRef.current;
        if ((currentStop && !visible('button[data-testid="ambient-action-stop"]', true)) ||
            (stoppingRef.current && !visible('[data-voice-layer-target="pending-turn-stop"]')) ||
            (busyRef.current && !turnRef.current && !visible('[data-testid="ambient-start-pending"]')) ||
            (startUnconfirmedRef.current && !visible('[data-testid="ambient-start-unconfirmed"]')) ||
            (unconfirmedPrompt && !visible('[data-testid="ambient-unconfirmed-prompt"]')) ||
            (speaking && speech.phase !== "cancelling" && !visible('button[data-testid="ambient-stop-speaking"]', true)) ||
            (speech.phase === "cancelling" && !visible('[data-testid="ambient-reading-stop-pending"]')) ||
            ((dictating || transcribing) && !visible('button[data-testid="ambient-mic"]', true)) ||
            (listeningRole === "pending-listening-stop" && !visible('[data-voice-layer-target="pending-listening-stop"]')) ||
            (dictation.state === "requesting" && !visible('[data-testid="ambient-dictation"]')) ||
            (localFloatingOps.current.size > 0 && !visible('[data-testid="ambient-local-action-pending"]')) ||
            (unavailableDeviceVoice !== null && !visible('[data-testid="ambient-reading-voice-status"]')) ||
            (!safeFloatingCollapse && (note || outcomeNote) && !visible('[data-testid="ambient-note"]')) ||
            (!voiceReceiptsSettled && voiceReceiptText && !visible('[data-testid="ambient-voice-receipt"]')) ||
            (!safeFloatingCollapse && !visible('[data-testid="ambient-return-protected-status"]'))) return false;
        return sourceCurrent(expected);
      };
      const failReturn = () => {
        if (dedicatedRouteRef.current !== route || dedicatedPane.current !== pane) return;
        // Never move the only protected work into a closed modal or reopen one.
        // An open failing candidate retains that surface; a closed candidate keeps
        // the exact source controls and offers only explicit recovery or safe collapse.
        commitDedicatedRoute(pane?.open ? { ...route, returnBlocked: true } : { ...route, returnUnqualified: true });
      };
      if (!field || !controlsCurrent(route, !pane?.open)) { failReturn(); return; }
      if (!closeAmbientReturnPane(pane, () => sourceCurrent(route))) { failReturn(); return; }
      if (!controlsCurrent(route, true)) { failReturn(); return; }
      const returned: DedicatedRoute = { ...route, source: { ...source, phase: "returned" } };
      if (!sourceCurrent(route)) return;
      commitDedicatedRoute(returned);
      const retained = retainedCaret.current;
      const focus = fallback.ownerDocument.activeElement;
      const returnCurrent = () => controlsCurrent(returned, true) && retainedCaret.current === retained &&
        field.value === retained?.text && currentFloatingInput.current === retained?.text && !field.readOnly &&
        readAmbientReturnComposer(fallback, field, true);
      if (retained?.visit === route.session.visit && returnCurrent() &&
          (focus === source.invoker || focus === fallback.ownerDocument.body || focus === fallback)) {
        field.focus({ preventScroll: true });
        if (fallback.ownerDocument.activeElement === field && returnCurrent()) {
          try {
            field.setSelectionRange(retained.start, retained.end, retained.direction);
            if (fallback.ownerDocument.activeElement === field && returnCurrent()) {
              field.scrollLeft = retained.scrollLeft;
              if (fallback.ownerDocument.activeElement === field && returnCurrent() &&
                  field.selectionStart === retained.start && field.selectionEnd === retained.end &&
                  field.selectionDirection === retained.direction && field.scrollLeft === retained.scrollLeft) retainedCaret.current = null;
            }
          } catch { /* Keep the same-visit snapshot when native readback differs. */ }
        }
      }
    }
  });

  const statusEvidenceBeforeStop = (<>
          <p
            className="mt-1 wrap-anywhere text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground empty:mt-0"
            role="status"
            aria-live="polite"
            data-testid="ambient-reading-source"
          >
            {speech.readingChapterTitle === null ? null : `Reading from “${speech.readingChapterTitle}”`}
          </p>
          {reply && !floatingDisplayOpen ? (
            <p
              className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]"
              data-testid="ambient-reply"
            >
              {reply}
            </p>
          ) : null}
          {floatingDisplayOpen && heard && input.trim() === heard.trim() ? (
            <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground" data-testid="ambient-heard">
              Heard: “{heard}” · Draft, not sent.
            </p>
          ) : null}
          {heard && !floatingDisplayOpen ? (
            <p
              className="mt-1 text-(length:--text-caption-size) text-muted-foreground"
              data-testid="ambient-heard"
            >
              Heard: “{heard}”
            </p>
          ) : null}
          <AmbientRetainedEvidence note={note} outcomeNote={outcomeNote} speechError={speech.error} />
          {dedicatedOwned && !safeFloatingCollapse ? <p role="status" data-testid="ambient-return-protected-status"
            className="mt-1 text-(length:--text-caption-size) text-muted-foreground">This conversation retains unresolved state. Finish or resolve it before closing.</p> : null}
          {floatingDisplayOpen && speech.phase === "cancelling" ? <p role="status" data-testid="ambient-reading-stop-pending"
            className="mt-1 text-(length:--text-caption-size) text-muted-foreground">Stopping speech…</p> : null}
          {floatingDisplayOpen && floatingLocalPending > 0 ? (
            <p role="status" data-testid="ambient-local-action-pending" className="mt-1 text-(length:--text-caption-size) text-muted-foreground">Finishing the current reading action.</p>
          ) : null}
  </>);
  const statusEvidenceAfterStop = (<>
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
          {(!showActions || floatingDisplayOpen) && unavailableDeviceVoice !== null ? (
            <p id={voiceAvailabilityId} role="status" data-testid="ambient-reading-voice-status"
              className="mt-1 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">
              {unavailableVoiceMessage}
            </p>
          ) : null}
          <AmbientRetainedEvidence receiptText={voiceReceiptText} />
  </>);
  const statusContent = (
    <div className={compact && !dedicatedOwned ? "sr-only" : "min-w-0 flex-1"}>
      <p className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground"
        data-testid="ambient-line">{status?.say ?? "Looking at your book…"}</p>
      {statusEvidenceBeforeStop}
      {floatingDisplayOpen && stopping ? <p role="status" data-voice-layer-target="pending-turn-stop"
        className="mt-1 text-(length:--text-caption-size) text-muted-foreground">Stopping the acknowledged turn…</p> : null}
      {statusEvidenceAfterStop}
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
              className={floatingDisplayOpen ? "min-h-11 min-w-11" : undefined}
              data-voice-layer-target={floatingDisplayOpen ? "reading-toggle" : undefined}
              data-compact-conversation-target={dedicatedDisplayPane ? "reading-toggle" : undefined}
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
              className={floatingDisplayOpen ? "min-h-11 min-w-11" : undefined}
              data-voice-layer-target={floatingDisplayOpen && speech.phase !== "cancelling" ? "reading-stop" : undefined}
              data-compact-conversation-target={dedicatedDisplayPane && speech.phase !== "cancelling" ? "reading-stop" : undefined}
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
            className={compact ? "hidden" : floatingDisplayOpen ? "min-h-11 min-w-11" : undefined}
            variant="ghost"
            size="icon"
            onClick={(event) => { if (canMutateEmptyPresentation(event.currentTarget)) void whereAmI(); }}
            data-voice-layer-option={checkedEmptyExpanded ? "where" : undefined}
            data-compact-conversation-option={dedicatedDisplayPane && status ? "where" : undefined}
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
              if (dedicatedRouteRef.current || toggleBlocked) return;
              if (floatingCurrent && !floatingDisplayOpen) openFloatingDetails(event.currentTarget);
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
            aria-expanded={floatingCurrent ? floatingDisplayOpen : showActions}
            aria-label={floatingCurrent && !floatingDisplayOpen ? input.length > 0 ? "Open conversation, draft retained" : "Open conversation" :
              toggleBlocked ? "Agent actions retained" : showActions ? "Hide the agent's actions" : "Show the agent's actions"}
            title={toggleBlocked ? "Actions remain visible while work, an unconfirmed start, or a draft is retained" :
              floatingCurrent && !floatingDisplayOpen ? "Open conversation" : showActions ? "Hide the agent's actions" : "Show the agent's actions"}
            data-testid="ambient-toggle"
          >
            {compact ? <><Mic size={16} /><span>{floatingCurrent ? input.length > 0 ? "Conversation · draft retained" : "Open conversation" : "Show the agent's actions"}</span></> :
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
                className={floatingDisplayOpen ? "min-h-11" : undefined}
                data-voice-layer-target={floatingDisplayOpen && action.id === "stop" && running && turnAcknowledged && !stopping ?
                  note.startsWith("Stop could not be confirmed:") ? "retry-turn-stop" : "turn-stop" : undefined}
                data-voice-layer-option={checkedEmptyExpanded && action.id !== "stop" ? action.id : undefined}
                data-compact-conversation-target={dedicatedDisplayPane && action.id === "stop" && running && turnAcknowledged && !stopping ?
                  note.startsWith("Stop could not be confirmed:") ? "retry-turn-stop" : "turn-stop" : undefined}
                data-compact-conversation-option={dedicatedDisplayPane && action.id !== "stop" && action.available && !running &&
                  !(dictation.state !== "idle" && action.id === "keep_going") &&
                  !((startUnconfirmed || retainedPriorDraft) && (action.id === "undo" || action.id === "keep_going" || action.id === "next_chapter"))
                  ? action.id : undefined}
                disabled={action.id === "stop" ? !running || !turnAcknowledged || stopping :
                !action.available || running || (floatingDisplayOpen && dictation.state !== "idle" && action.id === "keep_going") ||
                ((startUnconfirmed || retainedPriorDraft) && (action.id === "undo" || action.id === "keep_going" || action.id === "next_chapter"))}
                title={action.id === "stop" && running ? "Stop this turn" : action.available ? action.spoken : action.why}
                data-testid={`ambient-action-${action.id}`}
                onClick={(event) => {
                  if (action.id !== "stop" && !canMutateEmptyPresentation(event.currentTarget)) return;
                  if (priorDraft() && (action.id === "undo" || action.id === "keep_going" || action.id === "next_chapter")) return;
                  // Acquire recovery custody before any callback that can synchronously reenter.
                  if (dedicatedBlocked && (action.id === "read_aloud" || action.id === "where_am_i")) {
                    if (action.id === "read_aloud") readAloud(true);
                    else void whereAmI(true);
                    return;
                  }
                  markLandscapeAttempt();
                  if (action.id === "read_aloud") readAloud();
                  else if (action.id === "where_am_i") void whereAmI();
                  else if (action.id === "next_chapter") onNextChapter();
                  else if (action.id === "undo") void undo();
                  else if (action.id === "stop") void stop();
                  else if (action.id === "keep_going") void ask("Carry on with the next scene, in the author's voice.");
                }}
              >
                {floatingDisplayOpen && action.id === "stop" && running && turnAcknowledged && !stopping && note.startsWith("Stop could not be confirmed:")
                  ? "Retry Stop" : dedicatedBlocked && action.id === "read_aloud" ? "Retry read aloud" :
                     dedicatedBlocked && action.id === "where_am_i" ? "Retry status speech" : action.label}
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
  const floatingRecoveryActions = renderQuickActions(actions.filter((action) => retrySpeechRecovery && action.available &&
    !!dedicatedRoute && !!readRetainedCompactOwner(dedicatedRoute.source.receipt) &&
    ((action.id === "read_aloud" && !!chapterContent.trim()) || action.id === "where_am_i")));
  const conversationComposer = (<>
<div className={floatingDisplayOpen ? "flex items-center gap-2" : "mt-3 flex items-center gap-2"}>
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
                  floatingDictation.current = floatingDisplayOpen && floatingSession ? {
                    visit: floatingSession.visit, scopeEpoch: floatingSession.scopeEpoch, bookId: floatingSession.bookId, chapterId: floatingSession.chapterId
                  } : null;
                  void dictation.start();
                }
              }}
              // Disabled only before the request can be cancelled; mid-transcription the same
              // press asks the host to stop the request without sending anything further.
              disabled={(dictation.state === "requesting" || dictation.state === "cancelling") ||
                (running && (!floatingDisplayOpen || dictation.state === "idle")) || ((startUnconfirmed || retainedPriorDraft || dedicatedBlocked) && dictation.state === "idle")}
              aria-label={dictating ? floatingDisplayOpen ? "Stop and keep draft" : "Stop and send what you said" : transcribing ? "Stop transcription" : "Speak to the agent"}
              aria-pressed={dictating}
              title={
                dictation.state === "requesting"
                  ? "Waiting for the microphone…"
                  : transcribing
                    ? "Stop the transcription request"
                    : dictating
                      ? floatingDisplayOpen ? "Stop and keep draft" : "Stop and send"
                      : "Speak to the agent"
              }
              className={floatingDisplayOpen ? "min-h-11 min-w-11" : undefined}
              data-voice-layer-target={floatingDisplayOpen && dictation.state !== "cancelling" && (dictating || transcribing) ?
                "listening-stop" : emptyListeningEnabled ? "listening-start" : undefined}
              data-compact-conversation-target={dedicatedDisplayPane ? dictation.state !== "cancelling" && (dictating || transcribing) ?
                "listening-stop" : emptyListeningEnabled ? "listening-start" : undefined : undefined}
              data-testid="ambient-mic"
            >
              {dictating ? <MicOff size={14} /> : transcribing ? <Square size={14} /> : <Mic size={14} />}
            </Button>
            <input
              ref={floatingDisplayOpen ? floatingComposerRef : undefined}
              className={`min-w-0 flex-1 rounded-[var(--corner-md)] border border-border bg-[var(--secondary)] px-3 py-2 text-(length:--text-subheadline-size) outline-none ${floatingDisplayOpen ? "min-h-11" : ""}`}
              data-voice-layer-target={floatingDisplayOpen ? "composer" : undefined}
              data-compact-conversation-target={dedicatedDisplayPane ? "composer" : undefined}
              placeholder="Type what you want"
              value={input}
              readOnly={retainedPriorDraft || dedicatedBlocked}
              onChange={(event) => {
                if (priorDraft() || !canMutateEmptyPresentation(event.currentTarget)) return;
                markLandscapeAttempt();
                draftScope.current = event.target.value.length > 0 && floatingDisplayOpen ? floatingScopeEpoch.current : null;
                retainedCaret.current = null;
                setInput(event.target.value);
              }}
              onPointerUp={(event) => recordReturnedAuthorCaret(event.currentTarget, event.nativeEvent)}
              onKeyUp={(event) => recordReturnedAuthorCaret(event.currentTarget, event.nativeEvent)}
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
              disabled={dedicatedBlocked || retainedPriorDraft || (floatingDisplayOpen ? !floatingSendEnabled : running || startUnconfirmed || !input.trim())}
              className={floatingDisplayOpen ? "min-h-11" : undefined}
              data-voice-layer-target={floatingDisplayOpen && floatingSendEnabled ? "send" : undefined}
              data-compact-conversation-target={dedicatedDisplayPane && floatingSendEnabled ? "send" : undefined}
              data-testid="ambient-send"
            >
              <Mic size={14} />
              {floatingDisplayOpen ? "Send" : "Tell it"}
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
              data-voice-layer-target={floatingDisplayOpen && dictation.state === "cancelling" ? "pending-listening-stop" : undefined}
              data-compact-conversation-target={dedicatedDisplayPane && dictation.state === "cancelling" ? "pending-listening-stop" : undefined}>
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
                data-compact-conversation-option={dedicatedDisplayPane ? "reading-speed" : undefined}
                aria-label="Reading speed"
                data-testid="ambient-reading-speed"
                className={`${checkedEmptyExpanded || dedicatedDisplayPane ? "min-h-11 min-w-11" : "h-6 min-w-0"} flex-1 accent-[var(--primary)]`}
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
                  data-compact-conversation-option={dedicatedDisplayPane ? "reading-voice" : undefined}
                  size={checkedEmptyExpanded || dedicatedDisplayPane ? "touch" : "default"}
                  className={checkedEmptyExpanded || dedicatedDisplayPane ? "min-h-11 min-w-11 flex-1" : "min-w-0 flex-1"}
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
            {!floatingDisplayOpen ? <p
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
  const dedicatedDialog = dedicatedRoute && dedicatedRoute.source.phase !== "returned" ? createPortal(
    <dialog ref={dedicatedPane} aria-modal="true" aria-label="Reading and writing conversation"
      data-testid="compact-conversation-pane"
      className="glass-strong fixed inset-0 m-auto open:flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--corner-xl)] border border-[var(--glass-outline)] shadow-[var(--elevation-2)] backdrop:bg-black/30"
      style={{ width: "min(620px, calc(100dvw - 32px))", height: "min(400px, calc(100dvh - 32px))", maxWidth: "none", maxHeight: "none" }}
      onCancel={(event) => {
        event.preventDefault();
        if (dedicatedRoute.returnBlocked && safeFloatingCollapse)
          retryBlockedDedicatedReturn(dedicatedRoute);
        else returnDedicated(dedicatedRoute, true);
      }}
      onClose={(event) => {
        const pane = event.currentTarget;
        if (dedicatedRouteRef.current !== dedicatedRoute || dedicatedPane.current !== pane || pane.open) return;
        if (dedicatedRoute.source.phase === "holding") returnDedicated(dedicatedRoute, false);
        else if (shouldRecoverClosedAmbientReturn(dedicatedRoute, dedicatedRouteRef.current, pane, dedicatedPane.current))
          commitDedicatedRoute({ ...dedicatedRoute, returnBlocked: false, returnUnqualified: true });
      }}
      onBeforeInputCapture={(event) => { if (event.target instanceof HTMLElement && !canMutateEmptyPresentation(event.target)) {
        event.preventDefault(); event.stopPropagation(); } }}
      onPasteCapture={(event) => { if (event.target instanceof HTMLElement && !canMutateEmptyPresentation(event.target)) {
        event.preventDefault(); event.stopPropagation(); } }}>
      {dedicatedDisplayPane ? <>
        <header className="flex shrink-0 items-start gap-2 border-b border-[var(--glass-outline)] p-2">
          <p className="min-w-0 flex-1 text-(length:--text-subheadline-size) text-muted-foreground"
            data-compact-conversation-target="status" data-testid="ambient-line">{status?.say ?? "Reading and writing conversation"}</p>
          {safeFloatingCollapse ? <Button type="button" variant="ghost" className="min-h-11 min-w-11"
            data-compact-conversation-target="close" data-testid="compact-conversation-close"
            onPointerDown={(event) => {
              dedicatedCloseCaret.current = null;
              const pane = dedicatedPane.current;
              if (!pane || dedicatedRoute.returnBlocked || !dedicatedTargetCurrent(dedicatedRoute, event.currentTarget)) return;
              dedicatedCloseCaret.current = captureAmbientCloseCaret(dedicatedRoute, dedicatedRoute.session.visit, currentFloatingInput.current,
                pane, event.currentTarget, floatingComposerRef.current, event.nativeEvent);
            }}
            onPointerUp={(event) => {
              dedicatedCloseCaret.current = releaseAmbientCloseCaret(dedicatedCloseCaret.current, dedicatedRoute, event.currentTarget, event.nativeEvent);
            }}
            onPointerCancel={() => { dedicatedCloseCaret.current = null; }}
            onClick={(event) => {
              const token = dedicatedCloseCaret.current;
              dedicatedCloseCaret.current = null;
              if (dedicatedRoute.returnBlocked) {
                if (blockedDedicatedTargetCurrent(dedicatedRoute, event.currentTarget, "close")) retryBlockedDedicatedReturn(dedicatedRoute);
                return;
              }
              if (dedicatedTargetCurrent(dedicatedRoute, event.currentTarget)) {
                const caret = readAmbientCloseCaret(token, dedicatedRoute, dedicatedPane.current, event.currentTarget,
                  floatingComposerRef.current, currentFloatingInput.current, event.nativeEvent);
                returnDedicated(dedicatedRoute, true, caret);
              }
            }}>Close</Button> : <p data-compact-conversation-target="collapse-blocked" role="status"
              className="max-w-[9rem] wrap-anywhere text-xs text-muted-foreground">Finish or resolve current work before closing.</p>}
        </header>
        {dedicatedSafety === "unknown" ? <p role="alert" data-compact-conversation-target="alert"
          className="shrink-0 px-2 text-xs text-muted-foreground">Current work or its outcome has not settled. See conversation status.</p> : null}
        {activeTurnRole === "pending-turn-stop" ? <p role="status" data-compact-conversation-target="pending-turn-stop"
          className="shrink-0 px-2 text-xs text-muted-foreground">Stopping the acknowledged turn…</p> : null}
        <div ref={dedicatedTranscript} data-testid="compact-conversation-transcript"
          className="thin-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-2"
          style={{ minHeight: floatingMessages.some((message) => message.text.trim().length > 0) ? 64 : 48 }}>
          <div data-testid="compact-conversation-retained-evidence" className="min-w-0 wrap-anywhere">
            {statusEvidenceBeforeStop}{statusEvidenceAfterStop}
          </div>
          <div id={dedicatedOptionsId} data-testid="compact-conversation-details" hidden={!dedicatedOptions}>
            <div className="flex flex-wrap items-center gap-2">
              {dedicatedBlocked ? floatingRecoveryActions : <>{actions.some((action) => action.id === "where_am_i" && action.available) ? null : locationControl}{floatingOrdinaryActions}</>}
            </div>{!dedicatedBlocked || speechRecoveryNeeded ? readingOptions : null}
          </div>
          <FloatingVoiceConversationBubbles messages={floatingMessages} />
        </div>
        <footer className="shrink-0 space-y-1 border-t border-[var(--glass-outline)] p-2">
          <div className="flex flex-wrap items-center gap-1">
            {readingSafetyControls}{floatingSafetyActions}
            <Button type="button" variant="ghost" className="min-h-11 min-w-11" data-compact-conversation-target="menu-toggle"
              disabled={dedicatedBlocked && !speechRecoveryNeeded}
              aria-controls={dedicatedOptionsId} aria-expanded={dedicatedOptions} onClick={(event) => {
                if (dedicatedBlocked ? blockedDedicatedTargetCurrent(dedicatedRoute, event.currentTarget, "menu-toggle") :
                    dedicatedTargetCurrent(dedicatedRoute, event.currentTarget)) setDedicatedOptions(!dedicatedOptions);
              }}>Options</Button>
            {dedicatedBlocked ? <Button type="button" variant="secondary" className="min-h-11 min-w-11"
              data-compact-recovery-control="return" data-testid="compact-conversation-retry-return" onClick={(event) => {
                if (blockedDedicatedTargetCurrent(dedicatedRoute, event.currentTarget, "return")) retryBlockedDedicatedReturn(dedicatedRoute);
              }}>Check returned controls</Button> : null}
          </div>
          {conversationComposer}
        </footer>
      </> : <p role="status" className="p-2">Returning to the existing conversation…</p>}
    </dialog>, dedicatedRoute.source.fallback.ownerDocument.body) : null;
  // Keep the actual native source section and invoker mounted through the handoff.
  // Exactly one subtree renders the current composer, transcript and owned Stop.
  const fallback = (reason: FloatingVoiceLayerRefusal, stage?: AmbientConversationGeometryStage,
    diagnostic?: AmbientConversationGeometryDiagnostic, probe?: FloatingVoiceLayerProbeReceipt,
    emptySurfaceRefusal?: AmbientConversationEmptySurfaceRefusal) => {
    const terminal = compactRegistry.historical();
    // The live fallback can truthfully report avatar loss after a measured no-fit.
    // Offer the distinct historical record only while its exact current owner
    // and viewport can still choose; never relabel the fallback's live reason.
    const offered = terminal && canChooseDedicated(terminal) ? terminal : null;
    const showChoice = dedicatedOwned || offered !== null;
    // Only the captured dedicated return needs a bounded source: keep its one
    // composer above scrollable optional content so a short frame can expose it.
    const boundedReturn = dedicatedOwned && !dedicatedDisplayPane;
    const fallbackBody = <>
        {dedicatedRoute?.returnUnqualified ? <div role="status" className="space-y-1 text-xs text-muted-foreground">
          <p>The dedicated window is closed, but current returned controls could not be verified. Retained work remains here.</p>
          <Button type="button" variant="secondary" className="min-h-11" data-testid="ambient-check-returned-controls"
            onClick={() => {
              const route = dedicatedRouteRef.current;
              if (route === dedicatedRoute && route.returnUnqualified && !dedicatedPane.current?.open)
                commitDedicatedRoute({ ...route, returnUnqualified: false });
            }}>Check returned controls</Button>
        </div> : null}
        <div className="flex items-start gap-3">{statusContent}{readingControls}
          {safeFloatingCollapse ? <Button variant="ghost" className="min-h-11 min-w-11" aria-label="Collapse conversation"
            data-testid="ambient-floating-conversation-collapse" onClick={dedicatedOwned ? collapseReturnedDedicated : collapseFloating}>Collapse</Button> : null}
        </div>
        <div className="mt-3 min-w-0 space-y-2">
          <FloatingVoiceConversationBubbles messages={floatingMessages} />
          {quickActions}{boundedReturn ? null : conversationComposer}{readingOptions}
        </div>
    </>;
    return (
    <section ref={attachFloatingFallback} tabIndex={-1}
      className={`ambient-panel glass mx-3 mb-2 rounded-[var(--corner-xl)] px-4 py-3${boundedReturn ? " flex min-h-0 shrink-0 flex-col gap-1 overflow-hidden" : ""}`}
      style={boundedReturn ? { maxHeight: "min(220px, calc(100dvh - 80px))" } : undefined}
      aria-label="Reading and writing conversation, current fallback" data-testid="ambient-floating-conversation-fallback"
      data-voice-layer-refusal={reason} data-voice-layer-refusal-stage={stage}
      data-compact-conversation-offer-reason={offered?.reason}
      data-compact-conversation-offer-stage={offered?.stage}
      data-compact-conversation-offer-probe={offered?.probe}
      data-compact-conversation-offer-count={offered?.count}
      data-voice-layer-empty-surface-refusal={emptySurfaceRefusal}
      data-voice-layer-empty-owner-refusal={emptyLayerVisit?.retirement ??
        (emptyLayerVisit && !emptyLayerVisit.source.isConnected ? "source-detached-at-render" : undefined)}
      data-voice-layer-diagnostic={diagnostic ? JSON.stringify(diagnostic) : undefined}
      data-voice-layer-probe={probe?.name} data-voice-layer-probe-count={probe?.count}>
      <p role="status" className="text-xs text-muted-foreground" data-testid="ambient-floating-conversation-refusal">
        {dedicatedDisplayPane ? "Conversation is in its dedicated window." : "No checked floating slot is available. Reading and writing controls remain here."}
      </p>
      {showChoice ?
        <Button ref={(button) => attachDedicatedChoice(button, offered)} type="button" variant="secondary" className="min-h-11"
          data-testid="compact-conversation-native-choice" disabled={dedicatedOwned}>Open dedicated conversation</Button> : null}
      {!dedicatedDisplayPane ? boundedReturn ? <>
        <div className="min-w-0 shrink-0" data-testid="compact-return-composer-row">{conversationComposer}</div>
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">{fallbackBody}</div>
      </> : fallbackBody : null}
      {dedicatedDialog}
    </section>
    );
  };

  return (
    <>
      {/* Same physical local anchor and launcher stay mounted, but contribute zero layout
          while a checked avatar/More or explicitly requested floating window owns presentation. */}
      <section ref={ambientAnchor} hidden={hideIdleLauncher}
        className={hideIdleLauncher ? "hidden" : compact ? "ambient-panel mx-3 mb-2 flex justify-end" :
          "ambient-panel glass mx-3 mb-2 rounded-[var(--corner-xl)] px-4 py-3"}
        data-ambient-presentation={floatingDisplayOpen ? (dedicatedDisplayPane ? "dedicated-conversation" :
          floatingLayerReceipt ? "floating-conversation" : "floating-conversation-fallback") :
          avatar.hideLauncher ? "floating-avatar" : moreHidden ? "more-fallback" : compact ? "launcher" : "strip"}
        aria-label="The writing agent, in brief" data-testid="ambient-panel">
        <div className="flex items-start gap-3">
          {!floatingDisplayOpen ? statusContent : null}
          <div className="flex shrink-0 items-center gap-1">
            {!floatingDisplayOpen ? readingControls : null}
            {dedicatedOwned ? null : localToggle}
          </div>
        </div>
        {!floatingDisplayOpen && showActions ? (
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
            measurement={floating.measurement} detailsOpen={false} externalLayerOpen={floatingDisplayOpen}
            retainedDraft={!!floatingCurrent && !floatingOpenCurrent && input.length > 0}
            onOpenDetails={(owner) => {
              if (dedicatedRouteRef.current || !avatar.owns(owner, floating.measurement)) return;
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
      {floatingDisplayOpen && mountedFloatingSession ? (
        <FloatingVoiceConversationLayer mode="legacy-reading-actions" owner={mountedFloatingSession.owner}
          layoutRevision={mountedFloatingSession.intent} expandedIntent={mountedFloatingSession.intent} allowInactiveProseOverlap={true}
          readEditorComposing={readEditorComposing}
          anchor={ambientAnchor.current} avatar={layerAvatar} open={true} protectedOwner={floatingProtected}
          checkedEmptyContinuation={emptyLayerVisit ?? undefined}
          readCheckedEmptyContinuation={readEmptyLayerContinuation} retainedEmptyDraft={input.length > 0}
          registerEmptyInteractionRead={registerEmptyInteractionRead}
          collapseAllowed={safeFloatingCollapse} onCollapse={dedicatedOwned ? collapseReturnedDedicated : collapseFloating} messages={floatingMessages}
          status={statusContent} actions={<>{readingSafetyControls}{floatingSafetyActions}</>} composer={conversationComposer}
          details={<><div className="flex flex-wrap items-center gap-2">{actions.some((action) => action.id === "where_am_i" && action.available) ? null : locationControl}{floatingOrdinaryActions}</div>{readingOptions}</>}
          required={requiredLayerTargets} checkedFallback={fallback}
          onPresentation={receiveFloatingLayer} onTerminalMeasuredNoFit={receiveTerminalEmptyNoFit}
          retainedDedicatedFallback={dedicatedRoute?.source} onDedicatedSourceReturnRequired={returnDedicatedSource} />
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
