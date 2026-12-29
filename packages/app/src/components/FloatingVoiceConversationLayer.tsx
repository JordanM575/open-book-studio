import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Move, X } from "lucide-react";
import { Button } from "@ai-book-studio/ui/button";
import {
  measureAmbientConversationLayer, sameMeasuredAmbientConversationSlot, verifyAmbientConversationLayerPaint,
  type AmbientConversationGeometryDiagnostic, type AmbientConversationGeometryStage, type AmbientConversationLayerInput, type AmbientConversationLayerPlacement, type AmbientConversationTargetRole
} from "../lib/ambient-conversation-placement";
import type { VoicePlacementCorner } from "../lib/floating-voice-placement";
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

/** A view of the existing local session's actual words. No history reconstruction or message
 * dispatch. An empty answer remains absent; its separate owner status supplies pending/error. */
export function FloatingVoiceConversationBubbles({ messages }: { messages: readonly FloatingVoiceMessage[] }) {
  return (
    <div aria-label="Voice conversation" role="log" aria-live="polite"
      className="flex min-w-0 flex-col gap-[var(--space-3)]"
      data-testid="floating-voice-conversation-messages">
      {messages.map((message) => {
        if ((message.role !== "human" && message.role !== "assistant") ||
            typeof message.text !== "string" || !message.text.trim()) return null;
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

interface LayerProps {
  mode: "legacy-reading-actions" | "trusted-discuss";
  /** Same existing owner of every message, action and retained word. */
  owner: object;
  layoutRevision: object;
  /** Exact owner-issued token created only when the author explicitly opens this layer. */
  expandedIntent: object;
  allowInactiveProseOverlap: boolean;
  readEditorComposing?: (() => boolean | null) | undefined;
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
    diagnostic?: AmbientConversationGeometryDiagnostic, probe?: FloatingVoiceLayerProbeReceipt) => ReactElement;
  /** Actual painted evidence only; owner must retain its fallback until this is positive. */
  onPresentation: (receipt: Placed | null) => void;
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
const SAFETY_ACTIONS = new Set<AmbientConversationTargetRole>([
  "listening-stop", "turn-stop", "reading-stop", "retry-listening-stop", "retry-turn-stop"
]);

/** Separate body-level nonmodal conversation window. All actions/words come from the existing
 * owner. Nothing is sent, recorded, closed, or auto-opened here. A fixed measurement probe
 * cannot displace the manuscript and cannot authorize an action before actual paint verifies.
 * Competing modal or no-fit keeps the owner-supplied checked dedicated presentation. */
export function FloatingVoiceConversationLayer({
  mode, owner, layoutRevision, expandedIntent, allowInactiveProseOverlap, readEditorComposing, anchor, avatar, open, protectedOwner, collapseAllowed, onCollapse,
  messages, status, actions, composer, details, required, checkedFallback, onPresentation
}: LayerProps) {
  const requested = open;
  const portalRef = useRef<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<AmbientConversationLayerPlacement | null>(null);
  const [probeIndex, setProbeIndex] = useState(0);
  const probe = PROBES[probeIndex] ?? PROBES[0];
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
  const focusedIntent = useRef<object | null>(null);
  const committed = useRef<{ owner: object; layoutRevision: object; expandedIntent: object;
    anchor: HTMLElement | null; avatar: HTMLButtonElement | null } | null>(null);

  const collect = useCallback((): AmbientConversationLayerInput | null => {
    const card = portalRef.current;
    const visit = committed.current;
    if (!requested || !visit || visit.owner !== owner || visit.layoutRevision !== layoutRevision ||
        visit.expandedIntent !== expandedIntent || visit.anchor !== anchor || visit.avatar !== avatar ||
        !anchor || !avatar || !card || !anchor.isConnected || !avatar.isConnected || !card.isConnected) return null;
    const measured = [...card.querySelectorAll<HTMLElement>("[data-voice-layer-target]")].map((element) => ({
      role: element.getAttribute("data-voice-layer-target") as AmbientConversationTargetRole, element
    }));
    if (measured.length !== required.length || measured.some(({ role }, index) => !required.includes(role) ||
      measured.slice(0, index).some((entry) => entry.role === role))) return null;
    if (required.some((role) => !measured.some((entry) => entry.role === role))) return null;
    return { owner, layoutRevision, expandedIntent, allowInactiveProseOverlap, collapseAllowed: collapseAllowed && !protectedOwner,
      ...(readEditorComposing ? { readEditorComposing } : {}),
      anchor, avatar, card, targets: measured, preferredCorner: corner };
  }, [requested, anchor, avatar, owner, layoutRevision, expandedIntent, allowInactiveProseOverlap, collapseAllowed,
    protectedOwner, readEditorComposing, required, corner]);

  const publish = useCallback((receipt: Placed | null) => {
    if (published.current === receipt) return;
    published.current = receipt;
    onPresentation(receipt);
  }, [onPresentation]);

  const trySmallerProbe = useCallback(() => {
    if (protectedOwner || !collapseAllowed || probeIndex + 1 >= PROBES.length) return false;
    current.current = null;
    publish(null);
    setVerified(null);
    setPlacement(null);
    setRefusal(null);
    setRefusalStage(undefined);
    setRefusalDiagnostic(undefined);
    setProbeIndex(probeIndex + 1);
    return true;
  }, [protectedOwner, collapseAllowed, probeIndex, publish]);

  const measure = useCallback(() => {
    const input = collect();
    if (!input) {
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
    if (next.kind === "no-fit" && (next.reason === "protected-space" || next.reason === "insufficient-space") && trySmallerProbe()) return;
    publish(null);
    setVerified(null);
    setRefusal(next.kind === "no-fit" ? next.reason : null);
    setRefusalStage(next.kind === "no-fit" ? next.stage : undefined);
    setRefusalDiagnostic(next.kind === "no-fit" ? next.diagnostic : undefined);
    current.current = next.kind === "placed" ? { input, placement: next } : null;
    setPlacement(next);
  }, [collect, publish, trySmallerProbe]);

  useLayoutEffect(() => {
    committed.current = requested ? { owner, layoutRevision, expandedIntent, anchor, avatar } : null;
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
  }, [requested, anchor, avatar, owner, layoutRevision, expandedIntent, publish]);

  const placed = placement?.kind === "placed" && placement.owner === owner && placement.layoutRevision === layoutRevision &&
    current.current?.input.expandedIntent === expandedIntent ? placement : null;
  const qualified = placed !== null && verified === placed && current.current?.placement === placed;
  const noFit = placement?.kind === "no-fit";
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
    const mutation = new view.MutationObserver(schedule);
    mutation.observe(doc.documentElement, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "role", "data-testid", "data-state", "aria-hidden", "aria-modal",
        "aria-disabled", "disabled", "tabindex", "inert", "open"] });
    const onResize = () => {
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
  }, [requested, anchor, avatar, measure, noFit, protectedOwner]);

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

  if (!requested) return protectedOwner ? checkedFallback("owner-protected") : null;
  const doc = anchor?.ownerDocument;
  // Never substitute a hidden probe for an already active/uncertain owner. It must have
  // the existing concrete same-owner fallback or a current placed surface while active.
  if (!doc?.body || !avatar) return checkedFallback("avatar-unavailable");
  if (noFit) return checkedFallback(refusal ?? "paint-unqualified", refusalStage, refusalDiagnostic,
    refusal === "targets-unavailable" ? undefined : { name: probe.name, count: probe.count });
  if (protectedOwner && !placed) return checkedFallback("owner-protected");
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
        data-voice-layer-probe={probe.name}
        className="glass-strong fixed z-[35] flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--corner-xl)] border border-[var(--glass-outline)] shadow-[var(--elevation-2)]"
        style={placed ? { position: "fixed", zIndex: 35, left: placed.rect.x, top: placed.rect.y, width: placed.rect.width, height: placed.rect.height } :
          { position: "fixed", zIndex: 35, left: 0, top: 0, width: probe.width, maxWidth: "calc(100vw - 24px)",
            maxHeight: `min(${probe.height}px, calc(100dvh - 32px))`, visibility: "hidden" }}
        inert={!placed}
        aria-hidden={!placed || undefined}
        onClickCapture={(event) => { if (!qualified && !reachableSafetyAction(event.target)) { event.preventDefault(); event.stopPropagation(); } }}
        onKeyDownCapture={(event) => {
          if (!qualified && !reachableSafetyAction(event.target)) { event.preventDefault(); event.stopPropagation(); }
          else if (event.key === "Escape" && canCollapse) { event.preventDefault(); close(); }
        }}>
        <header className="flex shrink-0 items-start gap-[var(--space-2)] border-b border-[var(--glass-outline)] p-[var(--space-2)]">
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
        <div ref={transcriptRef} className="thin-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-[var(--space-3)]"
          data-testid="floating-voice-conversation-transcript">
          {details ? <div ref={detailsRef} id={detailsId} tabIndex={-1} hidden={!detailsOpen}
            data-testid="floating-voice-conversation-details">{details}</div> : null}
          <FloatingVoiceConversationBubbles messages={messages} />
        </div>
        <footer className="shrink-0 space-y-[var(--space-2)] border-t border-[var(--glass-outline)] p-[var(--space-2)]"
          data-testid="floating-voice-conversation-footer">
          <div className="flex flex-wrap items-center gap-[var(--space-2)]">{actions}
            {details ? <Button type="button" variant="ghost" className="min-h-11 min-w-11 max-w-full whitespace-normal"
              aria-expanded={detailsOpen} aria-controls={detailsId} data-testid="floating-voice-conversation-options" data-voice-layer-target="menu-toggle"
              onClick={(event) => {
                if (!qualified || current.current?.placement !== placed || !checkedAmbientExposedTarget(event.currentTarget)) return;
                detailsFocus.current = detailsOpen ? null : { intent: expandedIntent, source: event.currentTarget };
                setDetailsOpen(!detailsOpen);
              }}><ChevronDown size={16} aria-hidden="true" className={detailsOpen ? "rotate-180" : undefined} /> Reading actions &amp; options</Button> : null}
          </div>
          {composer}
        </footer>
      </aside>
    </div>, doc.body);
}
