import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactElement, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Move, X } from "lucide-react";
import { Button } from "@ai-book-studio/ui/button";
import {
  measureAmbientConversationLayer, sameMeasuredAmbientConversationSlot, verifyAmbientConversationLayerPaint, verifyCheckedEmptyInteraction,
  type AmbientConversationEmptySurfaceRefusal, type AmbientConversationGeometryDiagnostic, type AmbientConversationGeometryStage, type AmbientConversationLayerInput, type AmbientConversationLayerPlacement, type AmbientConversationTargetRole
} from "../lib/ambient-conversation-placement";
import type { VoicePlacementCorner } from "../lib/floating-voice-placement";
import type { CompactConversationRegistryClaim } from "../lib/compact-conversation-registry";
import { checkedAmbientExposedTarget } from "../lib/ambient-idle-more";
import { Bubble, BubbleContent } from "@ai-book-studio/ui/components/bubble";
import { Message as MessageRow, MessageContent } from "@ai-book-studio/ui/components/message";

export interface FloatingVoiceMessage {
  readonly id: string;
  readonly role: "human" | "assistant";
  readonly text: string;
  /** Truthful receipt belonging to these words. Never a synthetic answer or provider claim. */
  readonly receipt?: "unconfirmed-request" | "pending-request" | "acknowledged-request" | "streaming-answer" | "received-answer";
}

function visibleFloatingVoiceMessage(message: FloatingVoiceMessage): boolean {
  return (message.role === "human" || message.role === "assistant") &&
    typeof message.text === "string" && !!message.text.trim();
}

/** A view of the existing local session's actual words. No history reconstruction or message
 * dispatch. An empty answer remains absent; its separate owner status supplies pending/error. */
export function FloatingVoiceConversationBubbles({ messages }: { messages: readonly FloatingVoiceMessage[] }) {
  return (
    <div aria-label="Voice conversation" role="log" aria-live="polite"
      className="flex min-w-0 flex-col gap-[var(--space-3)]"
      data-testid="floating-voice-conversation-messages">
      {messages.map((message) => {
        if (!visibleFloatingVoiceMessage(message)) return null;
        const human = message.role === "human";
        return (
          <MessageRow key={message.id} align={human ? "end" : "start"}
            data-testid={human ? "floating-voice-human-message" : "floating-voice-assistant-message"}
            data-voice-receipt={message.receipt}>
            <MessageContent>
              <Bubble variant={human ? "author" : "agent"} align={human ? "end" : "start"} className="max-w-[90%]">
                <span className="px-1 text-(length:--text-caption-size) text-muted-foreground">
                  {human ? "You" : "Writing agent"}
                  {message.receipt === "unconfirmed-request" ? " · Start unconfirmed" :
                    message.receipt === "pending-request" ? " · Awaiting acknowledgement" :
                    message.receipt === "acknowledged-request" ? " · Acknowledged" :
                    message.receipt === "streaming-answer" ? " · Answering" : ""}
                </span>
                <BubbleContent className="whitespace-pre-wrap wrap-anywhere">{message.text}</BubbleContent>
              </Bubble>
            </MessageContent>
          </MessageRow>
        );
      })}
    </div>
  );
}

type Placed = Extract<AmbientConversationLayerPlacement, { kind: "placed" }>;
export type FloatingVoiceLayerRefusal = Extract<AmbientConversationLayerPlacement, { kind: "no-fit" }>["reason"] |
  "avatar-unavailable" | "owner-protected" | "paint-unqualified" | "targets-unavailable";
export type FloatingVoiceLayerProbeReceipt = Readonly<{ name: "standard" | "compact" | "narrow"; count: 1 | 2 | 3 }>;
/** Historical measurement occurrence only: neither a current input nor a placement permit. */
export interface FloatingVoiceLayerTerminalNoFit {
  readonly owner: object;
  readonly layoutRevision: object;
  readonly expandedIntent: object;
  readonly continuation: object;
  readonly anchor: HTMLElement;
  readonly avatar: HTMLButtonElement;
  readonly card: HTMLElement;
  readonly reason: "protected-space" | "insufficient-space";
  readonly stage: "overlap-refused" | "card-size";
  readonly probe: "narrow";
  readonly count: 3;
}

/** Physical source custody only. The parent owns the actual registry claim and
 * native destination. Returning is not a current presentation/interaction grant. */
export interface FloatingVoiceLayerDedicatedHold {
  readonly receipt: FloatingVoiceLayerTerminalNoFit;
  readonly claim: CompactConversationRegistryClaim;
  readonly fallback: HTMLElement;
  readonly invoker: HTMLButtonElement;
  readonly phase: "holding" | "returning" | "returned";
}

export type FloatingVoiceLayerDedicatedHoldStatus = "current" | "return-required" | "returning" | "returned";

const sameHeldSource = (a: FloatingVoiceLayerDedicatedHold, b: FloatingVoiceLayerDedicatedHold): boolean =>
  a.receipt === b.receipt && a.claim === b.claim && a.fallback === b.fallback && a.invoker === b.invoker;

/** Current source proof deliberately excludes the retired physical avatar; the exact
 * native anchor and current continuation remain mandatory. No geometry/dispatch grant. */
export function currentFloatingDedicatedSource(hold: FloatingVoiceLayerDedicatedHold,
  receipt: FloatingVoiceLayerTerminalNoFit | null, owner: object, revision: object, intent: object,
  continuation: object | undefined, anchor: HTMLElement | null): boolean {
  if (!hold || hold.phase !== "holding" || hold.claim?.mode !== "dedicated" || hold.receipt !== receipt ||
      !receipt || receipt.owner !== owner || receipt.layoutRevision !== revision || receipt.expandedIntent !== intent ||
      receipt.continuation !== continuation || receipt.anchor !== anchor || !anchor?.isConnected) return false;
  const { fallback, invoker } = hold, doc = anchor.ownerDocument, view = doc.defaultView;
  return !!view && fallback instanceof view.HTMLElement && invoker instanceof view.HTMLButtonElement &&
    fallback.ownerDocument === doc && invoker.ownerDocument === doc && fallback.isConnected && invoker.isConnected &&
    fallback.contains(invoker) && invoker.type === "button";
}

interface LayerProps {
  mode: "legacy-reading-actions" | "trusted-discuss";
  /** Same existing owner of every message, action and retained word. */
  owner: object;
  layoutRevision: object;
  /** Exact owner-issued token created only when the author explicitly opens this layer. */
  expandedIntent: object;
  allowInactiveProseOverlap: boolean;
  readEditorComposing?: (() => boolean | null) | undefined;
  checkedEmptyContinuation?: object | undefined;
  readCheckedEmptyContinuation?: (() => object | null) | undefined;
  retainedEmptyDraft?: boolean | undefined;
  registerEmptyInteractionRead?: ((read: (target: HTMLElement) => boolean) => () => void) | undefined;
  anchor: HTMLElement | null;
  avatar: HTMLButtonElement | null;
  open: boolean;
  /** A pending/active/uncertain owner or required retained evidence cannot be dismissed. */
  protectedOwner: boolean;
  collapseAllowed: boolean;
  onCollapse: () => void;
  messages: readonly FloatingVoiceMessage[];
  status: ReactElement;
  /** Current independently owned Stop/retry/settling controls, no fabricated target. */
  actions: ReactElement;
  composer: ReactElement;
  details?: ReactElement | undefined;
  /** Exact current owner required target roles. Each role must be found on the actual card. */
  required: readonly AmbientConversationTargetRole[];
  /** Same-owner concrete fallback, mounted only when no safe expanded card fits. */
  checkedFallback: (reason: FloatingVoiceLayerRefusal, stage?: AmbientConversationGeometryStage,
    diagnostic?: AmbientConversationGeometryDiagnostic, probe?: FloatingVoiceLayerProbeReceipt,
    emptySurfaceRefusal?: AmbientConversationEmptySurfaceRefusal, holdStatus?: FloatingVoiceLayerDedicatedHoldStatus) => ReactElement;
  /** Actual painted evidence only; owner must retain its fallback until this is positive. */
  onPresentation: (receipt: Placed | null) => void;
  onTerminalMeasuredNoFit?: ((receipt: FloatingVoiceLayerTerminalNoFit) => void) | undefined;
  /** Exact historical occurrence held by the same owner during a dedicated handoff.
   * This only keeps the physical fallback renderer stable; it is not a modal,
   * interaction receipt, or authority to move controls into another owner. */
  retainedDedicatedFallback?: FloatingVoiceLayerDedicatedHold | undefined;
  onDedicatedSourceReturnRequired?: ((source: FloatingVoiceLayerDedicatedHold) => void) | undefined;
}

const CORNERS: readonly VoicePlacementCorner[] = ["top-right", "bottom-right", "bottom-left", "top-left"];
const targets = "min-h-11 min-w-11 shrink-0";
// Each probe is the real card with real content and controls. Narrower/shorter layouts
// are attempted only for an explicitly opened, safely collapsible owner after no fit.
const PROBES = [
  { name: "standard", count: 1, width: 420, height: 520 },
  { name: "compact", count: 2, width: 360, height: 440 },
  { name: "narrow", count: 3, width: 300, height: 380 }
] as const;
// Explicit checked-empty short-landscape probes retain real 44px native targets.
// Width/height declarations are only bounds; the measured card must still actually fit.
const EMPTY_PROBES = [
  { name: "standard", count: 1, width: 280, height: 220 },
  { name: "compact", count: 2, width: 260, height: 220 },
  { name: "narrow", count: 3, width: 240, height: 220 }
] as const;
const SAFETY_ACTIONS = new Set<AmbientConversationTargetRole>([
  "listening-stop", "turn-stop", "reading-stop", "retry-listening-stop", "retry-turn-stop"
]);

/** Separate body-level nonmodal conversation window. All actions/words come from the existing
 * owner. Nothing is sent, recorded, closed, or auto-opened here. A fixed measurement probe
 * cannot displace the manuscript and cannot authorize an action before actual paint verifies.
 * Competing modal or no-fit keeps the owner-supplied checked dedicated presentation. */
export function FloatingVoiceConversationLayer({
  mode, owner, layoutRevision, expandedIntent, allowInactiveProseOverlap, readEditorComposing,
  checkedEmptyContinuation, readCheckedEmptyContinuation, retainedEmptyDraft, registerEmptyInteractionRead, anchor, avatar, open, protectedOwner, collapseAllowed, onCollapse,
  messages, status, actions, composer, details, required, checkedFallback, onPresentation, onTerminalMeasuredNoFit,
  retainedDedicatedFallback, onDedicatedSourceReturnRequired
}: LayerProps) {
  const terminalReported = useRef<FloatingVoiceLayerTerminalNoFit | null>(null);
  const admittedDedicatedSource = useRef<FloatingVoiceLayerDedicatedHold | null>(null);
  const invalidatedDedicatedClaim = useRef<CompactConversationRegistryClaim | null>(null);
  const admitted = admittedDedicatedSource.current;
  const sameLocalSession = !!admitted && open && mode === "legacy-reading-actions" && admitted.receipt.owner === owner &&
    admitted.receipt.layoutRevision === layoutRevision && admitted.receipt.expandedIntent === expandedIntent;
  const sameSource = !!admitted && !!retainedDedicatedFallback && sameHeldSource(admitted, retainedDedicatedFallback);
  const currentHold = open && mode === "legacy-reading-actions" && retainedDedicatedFallback &&
    (!admitted || (sameLocalSession && sameSource)) && invalidatedDedicatedClaim.current !== retainedDedicatedFallback.claim &&
    currentFloatingDedicatedSource(retainedDedicatedFallback, terminalReported.current, owner, layoutRevision, expandedIntent,
      checkedEmptyContinuation, anchor) ? retainedDedicatedFallback : null;
  // Once admitted, preserve the original physical fallback route until this exact local
  // session is explicitly closed. Invalid source/owner facts require return, not new
  // old floating probes or a revived current hold. The parent must restore actual
  // retained Stop before closing its native pane; this status never authorizes actions.
  const heldSource = currentHold ?? (sameLocalSession ? admitted : null);
  const heldFallback = heldSource?.receipt ?? null;
  const holdStatus: FloatingVoiceLayerDedicatedHoldStatus | undefined = currentHold ? "current" : heldSource ?
    sameSource && retainedDedicatedFallback?.phase === "returning" ? "returning" :
      sameSource && retainedDedicatedFallback?.phase === "returned" ? "returned" : "return-required" : undefined;
  const requested = open && !heldFallback;
  useLayoutEffect(() => {
    if (!sameLocalSession && admittedDedicatedSource.current) {
      admittedDedicatedSource.current = null;
      invalidatedDedicatedClaim.current = null;
    }
    if (currentHold) admittedDedicatedSource.current = currentHold;
    if (!heldSource || holdStatus === "current") return;
    const firstInvalidation = invalidatedDedicatedClaim.current !== heldSource.claim;
    invalidatedDedicatedClaim.current = heldSource.claim;
    if (firstInvalidation && holdStatus === "return-required") onDedicatedSourceReturnRequired?.(heldSource);
  }, [currentHold, heldSource, holdStatus, sameLocalSession, onDedicatedSourceReturnRequired]);
  const portalRef = useRef<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<AmbientConversationLayerPlacement | null>(null);
  const [probeIndex, setProbeIndex] = useState(0);
  const viewport = anchor?.ownerDocument.defaultView?.visualViewport;
  const shortEmpty = mode === "legacy-reading-actions" && !!checkedEmptyContinuation && !!viewport && viewport.scale === 1 &&
    viewport.width >= 480 && viewport.width <= 699 && viewport.height <= 480 && viewport.width > viewport.height;
  // The intrinsic empty log has no useful minimum of its own. Reserve only the
  // existing checked-empty transcript requirement inside the bounded short card;
  // actual measured target, clip and paint still determine whether it fits.
  const shortEmptyTranscriptMinimum = shortEmpty ? (messages.some(visibleFloatingVoiceMessage) ? 64 : 48) : undefined;
  const probes = shortEmpty ? EMPTY_PROBES : PROBES;
  const probe = probes[probeIndex] ?? probes[0];
  const [refusal, setRefusal] = useState<FloatingVoiceLayerRefusal | null>(null);
  const [refusalStage, setRefusalStage] = useState<AmbientConversationGeometryStage | undefined>(undefined);
  const [refusalDiagnostic, setRefusalDiagnostic] = useState<AmbientConversationGeometryDiagnostic | undefined>(undefined);
  const [verified, setVerified] = useState<Placed | null>(null);
  const [corner, setCorner] = useState<VoicePlacementCorner>("top-right");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const transcriptRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const detailsFocus = useRef<{ intent: object; source: HTMLButtonElement } | null>(null);
  const current = useRef<{ input: AmbientConversationLayerInput; placement: Placed } | null>(null);
  const published = useRef<Placed | null>(null);
  const terminalProgress = useRef<{ owner: object; revision: object; intent: object; continuation: object;
    anchor: HTMLElement; avatar: HTMLButtonElement; card: HTMLElement; count: 1 | 2 } | null>(null);
  const focusedIntent = useRef<object | null>(null);
  const committed = useRef<{ owner: object; layoutRevision: object; expandedIntent: object;
    anchor: HTMLElement | null; avatar: HTMLButtonElement | null; emptyContinuation: object | undefined } | null>(null);

  const collect = useCallback((): AmbientConversationLayerInput | null => {
    const card = portalRef.current;
    const visit = committed.current;
    if (!requested || !visit || visit.owner !== owner || visit.layoutRevision !== layoutRevision ||
        visit.expandedIntent !== expandedIntent || visit.anchor !== anchor || visit.avatar !== avatar ||
        visit.emptyContinuation !== checkedEmptyContinuation || !anchor || !avatar || !card || !anchor.isConnected || !avatar.isConnected || !card.isConnected) return null;
    if (checkedEmptyContinuation && (mode !== "legacy-reading-actions" ||
        readCheckedEmptyContinuation?.() !== checkedEmptyContinuation)) return null;
    const measured = [...card.querySelectorAll<HTMLElement>("[data-voice-layer-target]")].map((element) => ({
      role: element.getAttribute("data-voice-layer-target") as AmbientConversationTargetRole, element
    }));
    if (measured.length !== required.length || measured.some(({ role }, index) => !required.includes(role) ||
      measured.slice(0, index).some((entry) => entry.role === role))) return null;
    if (required.some((role) => !measured.some((entry) => entry.role === role))) return null;
    return { owner, layoutRevision, expandedIntent, allowInactiveProseOverlap, collapseAllowed: collapseAllowed && !protectedOwner,
      ...(readEditorComposing ? { readEditorComposing } : {}),
      ...(checkedEmptyContinuation && readCheckedEmptyContinuation ? { checkedEmptyContinuation, readCheckedEmptyContinuation } : {}),
      anchor, avatar, card, targets: measured, preferredCorner: corner };
  }, [requested, anchor, avatar, owner, layoutRevision, expandedIntent, allowInactiveProseOverlap, collapseAllowed,
    protectedOwner, readEditorComposing, required, corner, mode, checkedEmptyContinuation, readCheckedEmptyContinuation]);

  const publish = useCallback((receipt: Placed | null) => {
    if (published.current === receipt) return;
    published.current = receipt;
    onPresentation(receipt);
  }, [onPresentation]);

  const trySmallerProbe = useCallback(() => {
    if (protectedOwner || !collapseAllowed || (checkedEmptyContinuation && retainedEmptyDraft) || probeIndex + 1 >= probes.length) return false;
    current.current = null;
    publish(null);
    setVerified(null);
    setPlacement(null);
    setRefusal(null);
    setRefusalStage(undefined);
    setRefusalDiagnostic(undefined);
    setProbeIndex(probeIndex + 1);
    return true;
  }, [protectedOwner, collapseAllowed, probeIndex, publish, probes.length, checkedEmptyContinuation, retainedEmptyDraft]);

  const measure = useCallback(() => {
    const input = collect();
    if (!input) {
      terminalProgress.current = null;
      current.current = null;
      publish(null);
      setVerified(null);
      setRefusal("targets-unavailable");
      setRefusalStage(undefined);
      setRefusalDiagnostic(undefined);
      setPlacement({ kind: "no-fit", reason: "invalid-geometry", fallback: "checked-dedicated-presentation" });
      return;
    }
    let next: AmbientConversationLayerPlacement;
    try { next = measureAmbientConversationLayer(input); }
    catch { next = { kind: "no-fit", reason: "unqualified", fallback: "checked-dedicated-presentation" }; }
    if (next.kind === "placed") terminalProgress.current = null;
    const previous = current.current;
    if (next.kind === "placed" && previous?.placement.kind === "placed" &&
        previous.input.owner === input.owner && previous.input.layoutRevision === input.layoutRevision &&
        previous.input.expandedIntent === input.expandedIntent && previous.input.preferredCorner === input.preferredCorner &&
        verifyAmbientConversationLayerPaint(input, previous.placement)) return;
    // An unrelated protected rectangle can change the signature even though the exact
    // current card, controls, owner and placement remain painted. Publish only a *new*
    // minted receipt after its full current paint check, never retain an old signature.
    // Actual geometry, role, owner or overlap changes take the ordinary revocation path.
    if (next.kind === "placed" && previous && published.current === previous.placement &&
        sameMeasuredAmbientConversationSlot(previous.placement, next) &&
        verifyAmbientConversationLayerPaint(input, next)) {
      current.current = { input, placement: next };
      setPlacement(next);
      setVerified(next);
      setRefusal(null);
      setRefusalStage(undefined);
      setRefusalDiagnostic(undefined);
      publish(next);
      return;
    }
    const terminalCandidate = shortEmpty && input.checkedEmptyContinuation &&
      !protectedOwner && collapseAllowed && !retainedEmptyDraft && next.kind === "no-fit" &&
      ((next.reason === "protected-space" && next.stage === "overlap-refused") ||
       (next.reason === "insufficient-space" && next.stage === "card-size"));
    const progress = terminalProgress.current;
    const sameProgress = !!progress && progress.owner === input.owner && progress.revision === input.layoutRevision &&
      progress.intent === input.expandedIntent && progress.continuation === input.checkedEmptyContinuation &&
      progress.anchor === input.anchor && progress.avatar === input.avatar && progress.card === input.card;
    if (next.kind === "no-fit" && (next.reason === "protected-space" || next.reason === "insufficient-space") && trySmallerProbe()) {
      // Record only an actual successful bounded probe transition, never an inherited
      // narrow render from an earlier visit before React commits the new index.
      if (terminalCandidate && input.checkedEmptyContinuation && (probe.count === 1 ||
          (probe.count === 2 && sameProgress && progress.count === 1))) {
        terminalProgress.current = { owner: input.owner, revision: input.layoutRevision, intent: input.expandedIntent,
          continuation: input.checkedEmptyContinuation, anchor: input.anchor, avatar: input.avatar, card: input.card, count: probe.count };
      } else if (!terminalCandidate || !sameProgress || progress.count !== probe.count) terminalProgress.current = null;
      return;
    }
    terminalProgress.current = null;
    // Only the final real short checked-empty probe with both preceding transitions
    // may report exhaustion, synchronously before fallback paint detaches this source.
    if (terminalCandidate && input.checkedEmptyContinuation && probe.name === "narrow" && probe.count === 3 &&
        sameProgress && progress.count === 2 && next.kind === "no-fit" &&
        ((next.reason === "protected-space" && next.stage === "overlap-refused") ||
         (next.reason === "insufficient-space" && next.stage === "card-size"))) {
      const previousTerminal = terminalReported.current;
      if (!previousTerminal || previousTerminal.owner !== input.owner || previousTerminal.expandedIntent !== input.expandedIntent ||
          previousTerminal.continuation !== input.checkedEmptyContinuation) {
        const receipt: FloatingVoiceLayerTerminalNoFit = Object.freeze({ owner: input.owner, layoutRevision: input.layoutRevision,
          expandedIntent: input.expandedIntent, continuation: input.checkedEmptyContinuation, anchor: input.anchor,
          avatar: input.avatar, card: input.card, reason: next.reason, stage: next.stage, probe: "narrow", count: 3 });
        terminalReported.current = receipt;
        try { onTerminalMeasuredNoFit?.(receipt); } catch { /* Observation only; retain the existing fallback. */ }
      }
    }
    publish(null);
    setVerified(null);
    setRefusal(next.kind === "no-fit" ? next.reason : null);
    setRefusalStage(next.kind === "no-fit" ? next.stage : undefined);
    setRefusalDiagnostic(next.kind === "no-fit" ? next.diagnostic : undefined);
    current.current = next.kind === "placed" ? { input, placement: next } : null;
    setPlacement(next);
  }, [collect, publish, trySmallerProbe, shortEmpty, probe.name, probe.count, protectedOwner, collapseAllowed,
    retainedEmptyDraft, onTerminalMeasuredNoFit]);

  useLayoutEffect(() => {
    const oldTerminal = terminalReported.current;
    if (oldTerminal && (oldTerminal.anchor !== anchor || !anchor?.isConnected || oldTerminal.owner !== owner ||
        oldTerminal.layoutRevision !== layoutRevision || oldTerminal.expandedIntent !== expandedIntent ||
        oldTerminal.continuation !== checkedEmptyContinuation || (holdStatus !== undefined && holdStatus !== "current") ||
        (!requested && oldTerminal !== currentHold?.receipt)))
      terminalReported.current = null;
    const oldProgress = terminalProgress.current;
    if (oldProgress && (!requested || oldProgress.owner !== owner || oldProgress.revision !== layoutRevision ||
        oldProgress.intent !== expandedIntent || oldProgress.continuation !== checkedEmptyContinuation ||
        oldProgress.anchor !== anchor || oldProgress.avatar !== avatar)) terminalProgress.current = null;
    committed.current = requested ? { owner, layoutRevision, expandedIntent, anchor, avatar, emptyContinuation: checkedEmptyContinuation } : null;
    current.current = null;
    publish(null);
    setVerified(null);
    setPlacement(null);
    setRefusal(null);
    setRefusalStage(undefined);
    setRefusalDiagnostic(undefined);
    setProbeIndex(0);
    if (!requested || !anchor || !avatar) return;
    // The actual probe mounts off flow, then its real DOM shape is measured by the effect below.
  }, [requested, anchor, avatar, owner, layoutRevision, expandedIntent, publish, checkedEmptyContinuation, currentHold, holdStatus]);

  const placed = placement?.kind === "placed" && placement.owner === owner && placement.layoutRevision === layoutRevision &&
    current.current?.input.expandedIntent === expandedIntent ? placement : null;
  const qualified = placed !== null && verified === placed && current.current?.placement === placed;
  const noFit = placement?.kind === "no-fit";
  const readEmptyInteraction = useCallback((target?: HTMLElement): boolean => {
    if (!checkedEmptyContinuation) return false;
    try {
      const input = collect();
      if (!input || !placed || !qualified) return false;
      return target ? verifyCheckedEmptyInteraction(input, placed, target) : verifyAmbientConversationLayerPaint(input, placed);
    } catch { return false; }
  }, [checkedEmptyContinuation, collect, placed, qualified]);
  useLayoutEffect(() => {
    if (heldFallback || !checkedEmptyContinuation || !registerEmptyInteractionRead) return;
    return registerEmptyInteractionRead((target) => readEmptyInteraction(target));
  }, [heldFallback, checkedEmptyContinuation, registerEmptyInteractionRead, readEmptyInteraction]);
  useLayoutEffect(() => {
    if (!requested || !anchor || !avatar || noFit) return;
    const input = collect();
    if (!input) { measure(); return; }
    if (!placed || current.current?.input.preferredCorner !== corner) { measure(); return; }
    if (current.current?.placement !== placed) return;
    // A newly required real Stop/alert/compose target changes the measured content. Re-evaluate
    // the actual card once rather than treating the prior role receipt as permanent.
    const recorded = current.current.input.targets;
    if (recorded.length !== input.targets.length || input.targets.some((target) =>
        !recorded.some((entry) => entry.role === target.role && entry.element === target.element))) {
      measure();
      return;
    }
    let checked = false;
    let failedStage: AmbientConversationGeometryStage | undefined;
    let failedDiagnostic: AmbientConversationGeometryDiagnostic | undefined;
    try { checked = verifyAmbientConversationLayerPaint(input, placed, (stage, diagnostic) => { failedStage = stage; failedDiagnostic = diagnostic; }); }
    catch { /* leave checked fallback */ }
    if (!checked) {
      current.current = null;
      publish(null);
      setVerified(null);
      setRefusal("paint-unqualified");
      setRefusalStage(failedStage);
      setRefusalDiagnostic(failedDiagnostic);
      setPlacement({ kind: "no-fit", reason: "unqualified", fallback: "checked-dedicated-presentation" });
      return;
    }
    if (!qualified) {
      setVerified(placed);
      publish(placed);
      // Focus the explicitly opened card once, only from its actual surviving launcher.
      // Requalification, resizing or a later owner observation must not steal focus.
      if (focusedIntent.current !== expandedIntent) {
        focusedIntent.current = expandedIntent;
        if (input.card.ownerDocument.activeElement === input.avatar) input.card.focus({ preventScroll: true });
      }
    }
  }, [requested, anchor, avatar, placed, noFit, collect, measure, qualified, publish, corner, expandedIntent]);

  const checkedEmptyNodes = placed?.checkedEmpty;
  useLayoutEffect(() => {
    if (!requested || !anchor || !avatar) return;
    const doc = anchor.ownerDocument;
    const view = doc.defaultView;
    if (!view || !view.ResizeObserver || !view.MutationObserver || !view.requestAnimationFrame) return;
    let live = true;
    let frame = 0;
    const schedule = () => {
      if (!live || frame) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        if (!live) return;
        if (!portalRef.current) return;
        measure();
      });
    };
    const observer = new view.ResizeObserver(schedule);
    observer.observe(anchor.closest('[data-testid="workspace-view"]') ?? anchor);
    if (portalRef.current) observer.observe(portalRef.current);
    if (checkedEmptyNodes) {
      for (const node of [checkedEmptyNodes.outer, checkedEmptyNodes.emptyCard, checkedEmptyNodes.add,
        checkedEmptyNodes.heading, checkedEmptyNodes.guidance, checkedEmptyNodes.transcript]) observer.observe(node);
    }
    const mutation = new view.MutationObserver(schedule);
    mutation.observe(doc.documentElement, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "role", "data-testid", "data-state", "aria-hidden", "aria-modal",
        "aria-disabled", "disabled", "tabindex", "inert", "open"] });
    const onResize = () => {
      terminalReported.current = null;
      terminalProgress.current = null;
      // A genuine viewport resize can retry an explicit idle expanded intent. Mutation of
      // our own fallback/portal cannot spin repeated probes or manufacture a modal.
      if (noFit && !protectedOwner) {
        setProbeIndex(0);
        setRefusal(null);
        setRefusalStage(undefined);
        setRefusalDiagnostic(undefined);
        setPlacement(null);
      }
      else schedule();
    };
    view.addEventListener("resize", onResize);
    view.addEventListener("scroll", schedule, true);
    doc.addEventListener("focusin", schedule);
    doc.addEventListener("selectionchange", schedule);
    doc.addEventListener("transitionend", schedule, true);
    doc.addEventListener("transitioncancel", schedule, true);
    doc.addEventListener("animationend", schedule, true);
    doc.addEventListener("animationcancel", schedule, true);
    const viewport = view.visualViewport;
    viewport?.addEventListener("resize", onResize);
    viewport?.addEventListener("scroll", schedule);
    return () => {
      live = false;
      if (frame) view.cancelAnimationFrame(frame);
      observer.disconnect();
      mutation.disconnect();
      view.removeEventListener("resize", onResize);
      view.removeEventListener("scroll", schedule, true);
      doc.removeEventListener("focusin", schedule);
      doc.removeEventListener("selectionchange", schedule);
      doc.removeEventListener("transitionend", schedule, true);
      doc.removeEventListener("transitioncancel", schedule, true);
      doc.removeEventListener("animationend", schedule, true);
      doc.removeEventListener("animationcancel", schedule, true);
      viewport?.removeEventListener("resize", onResize);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, [requested, anchor, avatar, measure, noFit, protectedOwner, checkedEmptyNodes]);

  useLayoutEffect(() => () => { committed.current = null; current.current = null; publish(null); }, [publish]);
  useLayoutEffect(() => {
    const request = detailsFocus.current;
    if (!request) return;
    if (!detailsOpen || request.intent !== expandedIntent) { detailsFocus.current = null; return; }
    if (!qualified || current.current?.placement !== placed) return;
    const transcript = transcriptRef.current;
    const detail = detailsRef.current;
    detailsFocus.current = null;
    if (!transcript?.isConnected || !detail?.isConnected || !transcript.contains(detail) || !request.source.isConnected ||
        !portalRef.current?.contains(request.source)) return;
    // Explicit disclosure scrolls only its own bounded transcript, never the manuscript.
    // Move keyboard focus only if the actual initiating control still owns it.
    transcript.scrollTop = 0;
    if (detail.ownerDocument.activeElement === request.source) detail.focus({ preventScroll: true });
  }, [detailsOpen, expandedIntent, qualified, placed]);

  if (heldFallback) return checkedFallback(heldFallback.reason, heldFallback.stage, undefined,
    { name: heldFallback.probe, count: heldFallback.count }, undefined, holdStatus);
  if (!requested) return protectedOwner ? checkedFallback("owner-protected") : null;
  const doc = anchor?.ownerDocument;
  // Never substitute a hidden probe for an already active/uncertain owner. It must have
  // the existing concrete same-owner fallback or a current placed surface while active.
  if (!doc?.body || !avatar) return checkedFallback("avatar-unavailable");
  if (noFit) return checkedFallback(refusal ?? "paint-unqualified", refusalStage, refusalDiagnostic,
    refusal === "targets-unavailable" ? undefined : { name: probe.name, count: probe.count },
    placement?.kind === "no-fit" ? placement.emptySurfaceRefusal : undefined);
  if ((protectedOwner || (checkedEmptyContinuation && retainedEmptyDraft)) && !placed) return checkedFallback("owner-protected");
  const canCollapse = collapseAllowed && !protectedOwner;
  const close = () => { if (qualified && canCollapse) onCollapse(); };
  const reachableSafetyAction = (target: EventTarget | null): boolean => {
    if (!protectedOwner || !(target instanceof Element)) return false;
    const button = target.closest<HTMLButtonElement>("[data-voice-layer-target]");
    const role = button?.getAttribute("data-voice-layer-target") as AmbientConversationTargetRole | null;
    // During a same-owner layout requalification never disable an already independently
    // exposed real Stop. All other interaction waits for the whole-card receipt.
    return !!button && !!role && SAFETY_ACTIONS.has(role) && required.includes(role) &&
      !!portalRef.current?.contains(button) && checkedAmbientExposedTarget(button) !== null;
  };
  const emptyInteractionQualified = (target: EventTarget | null, navigation = false): boolean => {
    if (!checkedEmptyContinuation) return true;
    if (navigation || !(target instanceof Element)) return readEmptyInteraction();
    const actionable = target.closest<HTMLElement>("button,input,select,textarea,a[href],[role=button],[role=menuitem],[role=tab],[contenteditable=true]");
    return readEmptyInteraction(actionable ?? undefined);
  };
  const guardEmptyMutation = (event: SyntheticEvent<HTMLElement>) => {
    if (!checkedEmptyContinuation || emptyInteractionQualified(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    measure();
  };
  const changePosition = () => {
    if (!qualified) return;
    const next = CORNERS[(CORNERS.indexOf(corner) + 1) % CORNERS.length];
    if (next) setCorner(next);
  };
  return createPortal(
    <div className="contents" data-testid="floating-voice-conversation-portal">
      <aside ref={portalRef} tabIndex={-1} aria-label={mode === "legacy-reading-actions" ? "Reading and writing conversation" : "Hands-free Discuss conversation"}
        data-testid="floating-voice-conversation-card" data-voice-mode={mode} data-paint-qualified={qualified ? "true" : "false"}
        data-inactive-prose-overlap={qualified && placed ? String(placed.overlapsInactiveProse) : undefined}
        data-voice-layer-probe={probe.name} data-checked-empty-layout={shortEmpty ? "compact" : undefined}
        className="glass-strong fixed z-[35] flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--corner-xl)] border border-[var(--glass-outline)] shadow-[var(--elevation-2)]"
        style={placed ? { position: "fixed", zIndex: 35, left: placed.rect.x, top: placed.rect.y, width: placed.rect.width, height: placed.rect.height } :
          { position: "fixed", zIndex: 35, left: 0, top: 0, width: probe.width, maxWidth: "calc(100vw - 24px)",
            maxHeight: `min(${probe.height}px, calc(100dvh - 32px))`, visibility: "hidden" }}
        inert={!placed}
        aria-hidden={!placed || undefined}
        onBeforeInputCapture={guardEmptyMutation} onInputCapture={guardEmptyMutation} onChangeCapture={guardEmptyMutation}
        onPasteCapture={guardEmptyMutation} onCompositionStartCapture={guardEmptyMutation}
        onCompositionUpdateCapture={guardEmptyMutation} onCompositionEndCapture={guardEmptyMutation}
        onClickCapture={(event) => {
          if ((!qualified || !emptyInteractionQualified(event.target)) && !reachableSafetyAction(event.target)) {
            event.preventDefault(); event.stopPropagation();
            if (checkedEmptyContinuation) measure();
          }
        }}
        onKeyDownCapture={(event) => {
          if ((!qualified || !emptyInteractionQualified(event.target, event.key === "Tab")) && !reachableSafetyAction(event.target)) {
            event.preventDefault(); event.stopPropagation();
            if (checkedEmptyContinuation) measure();
          } else if (event.key === "Escape" && canCollapse) { event.preventDefault(); close(); }
        }}>
        <header className={`flex shrink-0 items-start border-b border-[var(--glass-outline)] ${shortEmpty ? "gap-[var(--space-1)] p-[var(--space-1)]" : "gap-[var(--space-2)] p-[var(--space-2)]"}`}>
          <div className="min-w-0 flex-1" data-voice-layer-target="status">{status}</div>
          <Button type="button" variant="ghost" size="icon" className={targets} aria-label="Move conversation"
            title="Move conversation" data-testid="floating-voice-conversation-move" data-voice-layer-target="move"
            onClick={changePosition}><Move size={18} aria-hidden="true" /></Button>
          {canCollapse ? (
            <Button type="button" variant="ghost" size="icon" className={targets}
              data-testid="floating-voice-conversation-close" data-voice-layer-target="close"
              aria-label="Collapse conversation" title="Collapse conversation" onClick={close}><X size={18} aria-hidden="true" /></Button>
          ) : <span role="status" data-testid="floating-voice-conversation-collapse-blocked" data-voice-layer-target="collapse-blocked"
            className="max-w-[9rem] wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">Finish or resolve the current work before collapsing.</span>}
        </header>
        <div ref={transcriptRef} className={`thin-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain ${shortEmpty ? "p-[var(--space-1)]" : "p-[var(--space-3)]"}`}
          style={shortEmptyTranscriptMinimum === undefined ? undefined : { minHeight: shortEmptyTranscriptMinimum }}
          data-testid="floating-voice-conversation-transcript">
          {details ? <div ref={detailsRef} id={detailsId} tabIndex={-1} hidden={!detailsOpen}
            data-testid="floating-voice-conversation-details">{details}</div> : null}
          <FloatingVoiceConversationBubbles messages={messages} />
        </div>
        <footer className={`shrink-0 border-t border-[var(--glass-outline)] ${shortEmpty ? "space-y-[var(--space-1)] p-[var(--space-1)]" : "space-y-[var(--space-2)] p-[var(--space-2)]"}`}
          data-testid="floating-voice-conversation-footer">
          <div className={`flex flex-wrap items-center ${shortEmpty ? "gap-[var(--space-1)]" : "gap-[var(--space-2)]"}`}>{actions}
            {details ? <Button type="button" variant="ghost" className="min-h-11 min-w-11 max-w-full whitespace-normal"
              aria-label={shortEmpty ? "Reading actions & options" : undefined}
              aria-expanded={detailsOpen} aria-controls={detailsId} data-testid="floating-voice-conversation-options" data-voice-layer-target="menu-toggle"
              onClick={(event) => {
                if (!qualified || current.current?.placement !== placed || !checkedAmbientExposedTarget(event.currentTarget)) return;
                detailsFocus.current = detailsOpen ? null : { intent: expandedIntent, source: event.currentTarget };
                setDetailsOpen(!detailsOpen);
              }}><ChevronDown size={16} aria-hidden="true" className={detailsOpen ? "rotate-180" : undefined} /> {shortEmpty ? "Options" : "Reading actions & options"}</Button> : null}
          </div>
          {composer}
        </footer>
      </aside>
    </div>, doc.body);
}
