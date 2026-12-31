import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { measureAmbientIdleAvatar, verifyAmbientIdleAvatarPaint, type AmbientAvatarGeometry } from "../lib/ambient-idle-avatar";
import type { VoiceAvatarMeasurement } from "../components/FloatingVoiceAvatarIndicator";

interface Props {
  eligible: boolean;
  bookId: string;
  chapterId: string | null;
  anchor: RefObject<HTMLElement | null>;
  localToggle: RefObject<HTMLButtonElement | null>;
  readCheckedLandscapeMenu?: (() => HTMLElement | null) | undefined;
  checkedEmptyParentVisit?: object | null | undefined;
  readCheckedEmptyOwner?: ((parentVisit: object) => object | null) | undefined;
}
function hasCompetingDialog(anchor: HTMLElement): boolean {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView;
  if (!view) return true;
  return [...doc.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')].some((dialog) => {
    const style = view.getComputedStyle(dialog);
    return dialog.getClientRects().length > 0 && style.display !== "none" &&
      style.visibility !== "hidden" && style.visibility !== "collapse";
  });
}

function samePhysicalSlot(a: AmbientAvatarGeometry, b: AmbientAvatarGeometry): boolean {
  return a.header === b.header && a.region === b.region && a.regionKind === b.regionKind && a.portalTarget === b.portalTarget &&
    a.checkedEmpty?.receipt === b.checkedEmpty?.receipt &&
    a.sourceNodes.length === b.sourceNodes.length && a.sourceNodes.every((node, index) => node === b.sourceNodes[index]) &&
    JSON.stringify(a.placement) === JSON.stringify(b.placement);
}

function sameGeometry(a: AmbientAvatarGeometry, b: AmbientAvatarGeometry): boolean {
  return a.signature === b.signature && samePhysicalSlot(a, b);
}

/** Finite diagnostic of the first rejected existing retained-native predicate. */
export type RetainedEmptyAvatarRefusal = "retained-owner" | "retained-measurement" | "retained-anchor" |
  "retained-portal" | "retained-source" | "retained-document" | "retained-receipt" | "retained-measure" |
  "retained-geometry-identity" | "retained-slot" | "retained-paint" | "retained-exception";

interface Candidate {
  readonly bookId: string;
  readonly chapterId: string | null;
  readonly geometry: AmbientAvatarGeometry;
  readonly measurement: VoiceAvatarMeasurement;
}

/** Only the already mounted legacy Ambient owner calls this hook. No capture or turn action.
 * A candidate is not enough to suppress the in-flow launcher: the real avatar node must paint
 * and hit in the measured slot, including after the old launcher no longer consumes space. */
export function useAmbientIdleAvatar({ eligible, bookId, chapterId, anchor, localToggle, readCheckedLandscapeMenu,
  checkedEmptyParentVisit, readCheckedEmptyOwner }: Props) {
  const readCurrentEmptyOwner = useCallback(() => checkedEmptyParentVisit ? readCheckedEmptyOwner?.(checkedEmptyParentVisit) ?? null : null,
    [checkedEmptyParentVisit, readCheckedEmptyOwner]);
  const [owner] = useState<object>(() => Object.freeze({}));
  const host = useRef<HTMLDivElement | null>(null);
  const current = useRef<Candidate | null>(null);
  const committedHidden = useRef<{ measurement: VoiceAvatarMeasurement; anchor: HTMLElement; portal: HTMLDivElement } | null>(null);
  const blocked = useRef<AmbientAvatarGeometry | null>(null);
  const scopeVisit = useRef<object>(Object.freeze({}));
  const focusTransfer = useRef<{
    readonly kind: "from-local" | "from-avatar";
    readonly visit: object;
    readonly anchor: HTMLElement;
    readonly measurement: VoiceAvatarMeasurement;
  } | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [verified, setVerified] = useState<object | null>(null);
  const [fallbackRequired, setFallbackRequired] = useState(false);

  // A candidate may already have a connected, hittable portal before its local launcher
  // was positively suppressed. A checked menu may only continue the exact prior committed
  // hidden receipt, never create one. Read current refs, without restarting the observer
  // when verification changes.
  const readContinuingLandscapeMenu = useCallback((): HTMLElement | null => {
    const prior = committedHidden.current;
    const element = anchor.current, portal = host.current;
    if (!prior || prior.measurement !== current.current?.measurement || prior.anchor !== element ||
        prior.portal !== portal || !element?.isConnected || !element.hidden || !portal?.isConnected) return null;
    return readCheckedLandscapeMenu?.() ?? null;
  }, [anchor, readCheckedLandscapeMenu]);

  const portalRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    host.current = node;
    const origin = current.current;
    const originAnchor = anchor.current;
    const visit = scopeVisit.current;
    return () => {
      if (host.current === node && origin && originAnchor && node.contains(node.ownerDocument.activeElement)) {
        focusTransfer.current = { kind: "from-avatar", visit, anchor: originAnchor, measurement: origin.measurement };
      }
      if (host.current === node) {
        committedHidden.current = null;
        host.current = null;
      }
    };
  }, [anchor]);

  useLayoutEffect(() => {
    // A→B→A still creates a new committed visit. Old portal/ref cleanup must never focus it.
    scopeVisit.current = Object.freeze({ bookId, chapterId });
    focusTransfer.current = null;
  }, [bookId, chapterId]);

  useLayoutEffect(() => {
    // Scope and visibility changes revoke any old measured receipt before it can suppress a
    // new owner's launcher. A stale observer is never permitted to publish again.
    committedHidden.current = null;
    current.current = null;
    blocked.current = null;
    setCandidate(null);
    setVerified(null);
    setFallbackRequired(false);
    const element = anchor.current;
    if (!eligible || !element) return;
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    if (!view || !view.ResizeObserver || !view.MutationObserver || !view.requestAnimationFrame) {
      setFallbackRequired(true);
      return;
    }
    let live = true;
    let frame = 0;
    const clear = () => {
      committedHidden.current = null;
      current.current = null;
      setCandidate(null);
      setVerified(null);
      // A temporarily obstructing dialog is not new actual layout no-fit. Preserve a
      // previously measured no-fit offer through its own More window, but never mint
      // a second route merely because a previously fitting avatar is behind a modal.
      if (!hasCompetingDialog(element)) setFallbackRequired(true);
    };
    const observe = new view.ResizeObserver(() => schedule());
    const observed = new WeakSet<Element>();
    const observeNode = (node: Element) => {
      if (observed.has(node)) return;
      observe.observe(node);
      observed.add(node);
    };
    const observeGeometry = (geometry: AmbientAvatarGeometry) => {
      observeNode(geometry.header);
      if (geometry.checkedMenu) observeNode(geometry.checkedMenu);
      for (const child of geometry.header.querySelectorAll("*")) observeNode(child);
      // New descendants must be watched even when a freshly checked slot stays identical:
      // an intrinsic size change may not mutate the DOM or resize its flex parent.
      for (const source of geometry.sourceNodes) observeNode(source);
      // A detached gutter is backed by its exact scrollport/page/body nodes, not by
      // observing every paragraph of a long manuscript. Also watch the inspected metadata
      // children when the fallback is a header slot so a later real fit can be found.
      const meta = geometry.sourceNodes.find(node => node.classList.contains("manuscript-meta"));
      if (meta) for (const child of meta.querySelectorAll("*")) observeNode(child);
    };
    const measure = () => {
      if (!live || anchor.current !== element) return;
      let geometry: AmbientAvatarGeometry | null;
      try { geometry = measureAmbientIdleAvatar(element, host.current, readContinuingLandscapeMenu, readCurrentEmptyOwner); }
      catch { geometry = null; }
      if (!geometry || (blocked.current && sameGeometry(geometry, blocked.current))) { clear(); return; }
      // A checked nonmodal drawer can retain only this already mounted physical slot.
      // It can never create a new avatar or relocate one while the drawer owns presentation.
      if (geometry.checkedMenu && (!current.current || committedHidden.current?.measurement !== current.current.measurement ||
          !samePhysicalSlot(current.current.geometry, geometry))) {
        clear();
        return;
      }
      observeGeometry(geometry);
      if (current.current && sameGeometry(current.current.geometry, geometry)) {
        if (host.current && !verifyAmbientIdleAvatarPaint(host.current, geometry)) {
          blocked.current = geometry;
          clear();
        }
        return;
      }
      // The same physical 44px slot can remain fully checked when another protected
      // fragment elsewhere in its region changes, for example as the conversation opens.
      // Do not transiently retire its already painted owner and force a flow fallback
      // that can itself collapse the compact metadata region. Recheck the entire fresh
      // measurement and the existing real target before retaining the exact revision.
      const previous = current.current;
      const portal = host.current;
      if (previous && portal && previous.bookId === bookId && previous.chapterId === chapterId &&
          previous.measurement.owner === owner && samePhysicalSlot(previous.geometry, geometry)) {
        let button: HTMLButtonElement | null = null;
        try { button = verifyAmbientIdleAvatarPaint(portal, geometry); } catch { /* no continuity without paint */ }
        if (!button) {
          blocked.current = geometry;
          clear();
          return;
        }
        const retained: Candidate = { ...previous, geometry };
        current.current = retained;
        setCandidate(retained);
        return;
      }
      const next: Candidate = {
        bookId, chapterId, geometry,
        measurement: { owner, layoutRevision: Object.freeze({}), placement: geometry.placement }
      };
      committedHidden.current = null;
      current.current = next;
      setVerified(null);
      setCandidate(next);
      // The exact current geometry and all bounded controls were observed before selecting
      // either the retained or newly mounted candidate.
    };
    const schedule = () => {
      if (!live || frame) return;
      frame = view.requestAnimationFrame(() => { frame = 0; measure(); });
    };
    const mutation = new view.MutationObserver(schedule);
    // Watch actual header/workspace reflow and body-level modal/notice/portal changes. Coalesce
    // churn to one read. Same immutable geometry retains the current portal and focus.
    mutation.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, characterData: true,
      attributeFilter: ["class", "style", "hidden", "role", "data-testid", "data-slot", "data-state", "aria-hidden",
        "aria-modal", "aria-disabled", "aria-expanded", "disabled", "tabindex", "inert", "open"] });
    observeNode(element.closest('[data-testid="workspace-view"]') ?? element);
    view.addEventListener("resize", schedule);
    view.addEventListener("scroll", schedule, true);
    doc.addEventListener("focusin", schedule);
    doc.addEventListener("focusout", schedule);
    doc.addEventListener("selectionchange", schedule);
    doc.addEventListener("transitionend", schedule, true);
    doc.addEventListener("transitioncancel", schedule, true);
    doc.addEventListener("animationend", schedule, true);
    doc.addEventListener("animationcancel", schedule, true);
    const viewport = view.visualViewport;
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    doc.fonts?.addEventListener("loadingdone", schedule);
    measure();
    return () => {
      live = false;
      committedHidden.current = null;
      if (frame) view.cancelAnimationFrame(frame);
      observe.disconnect();
      mutation.disconnect();
      view.removeEventListener("resize", schedule);
      view.removeEventListener("scroll", schedule, true);
      doc.removeEventListener("focusin", schedule);
      doc.removeEventListener("focusout", schedule);
      doc.removeEventListener("selectionchange", schedule);
      doc.removeEventListener("transitionend", schedule, true);
      doc.removeEventListener("transitioncancel", schedule, true);
      doc.removeEventListener("animationend", schedule, true);
      doc.removeEventListener("animationcancel", schedule, true);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      doc.fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [eligible, bookId, chapterId, anchor, owner, readContinuingLandscapeMenu, readCurrentEmptyOwner]);

  const liveCandidate = eligible && candidate?.bookId === bookId && candidate.chapterId === chapterId ? candidate : null;
  const hideLauncher = !!liveCandidate && verified === liveCandidate.measurement.layoutRevision;
  useLayoutEffect(() => {
    if (!liveCandidate || current.current !== liveCandidate || !host.current) return;
    const node = host.current;
    // Re-read after suppression too, because removing a flow row can resize the workspace.
    let geometry: AmbientAvatarGeometry | null = null;
    let button: HTMLButtonElement | null = null;
    try {
      geometry = anchor.current ? measureAmbientIdleAvatar(anchor.current, node, readContinuingLandscapeMenu, readCurrentEmptyOwner) : null;
      if (geometry && sameGeometry(geometry, liveCandidate.geometry)) {
        button = verifyAmbientIdleAvatarPaint(node, geometry);
      }
    } catch { /* an unqualified measurement retains the ordinary launcher */ }
    if (!button || (geometry?.checkedMenu && (!hideLauncher ||
        committedHidden.current?.measurement !== liveCandidate.measurement))) {
      committedHidden.current = null;
      blocked.current = liveCandidate.geometry;
      current.current = null;
      setCandidate(null);
      setVerified(null);
      if (anchor.current && !hasCompetingDialog(anchor.current)) setFallbackRequired(true);
      return;
    }
    setFallbackRequired(false);
    if (hideLauncher) {
      const element = anchor.current;
      committedHidden.current = element?.isConnected && element.hidden
        ? { measurement: liveCandidate.measurement, anchor: element, portal: node } : null;
    } else {
      if (node.ownerDocument.activeElement === localToggle.current && anchor.current) {
        focusTransfer.current = { kind: "from-local", visit: scopeVisit.current, anchor: anchor.current,
          measurement: liveCandidate.measurement };
      }
      setVerified(liveCandidate.measurement.layoutRevision);
    }
  }, [liveCandidate, hideLauncher, anchor, localToggle, readContinuingLandscapeMenu, readCurrentEmptyOwner]);

  useLayoutEffect(() => {
    const request = focusTransfer.current;
    if (!request) return;
    if (request.visit !== scopeVisit.current || request.anchor !== anchor.current) {
      focusTransfer.current = null;
      return;
    }
    const local = localToggle.current;
    const node = host.current;
    const doc = local?.ownerDocument ?? node?.ownerDocument;
    if (!doc) return;
    if (request.kind === "from-local") {
      if (!liveCandidate) {
        focusTransfer.current = null;
        if (doc.activeElement === doc.body && local?.isConnected && !local.disabled) local.focus({ preventScroll: true });
      } else if (request.measurement !== liveCandidate.measurement) {
        focusTransfer.current = null;
      } else if (hideLauncher && current.current === liveCandidate && node) {
        // The earlier layout effect may have revoked this receipt during the same commit.
        // Never focus the stale element, even once, before the queued fallback render.
        let button: HTMLButtonElement | null = null;
        try { button = verifyAmbientIdleAvatarPaint(node, liveCandidate.geometry); } catch { /* retain fallback */ }
        if (!button) {
          committedHidden.current = null;
          blocked.current = liveCandidate.geometry;
          current.current = null;
          setCandidate(null);
          setVerified(null);
          if (anchor.current && !hasCompetingDialog(anchor.current)) setFallbackRequired(true);
          return;
        }
        focusTransfer.current = null;
        if (doc.activeElement === doc.body || doc.activeElement === local) button.focus({ preventScroll: true });
      }
    } else {
      focusTransfer.current = null;
      if (!liveCandidate && doc.activeElement === doc.body && local?.isConnected && !local.disabled) local.focus({ preventScroll: true });
    }
  }, [hideLauncher, liveCandidate, anchor, localToggle]);

  const readExposedButton = useCallback((requestOwner: object, measured: VoiceAvatarMeasurement): HTMLButtonElement | null => {
    const existing = current.current;
    const element = anchor.current;
    const node = host.current;
    if (owner !== requestOwner || existing?.measurement !== measured || !element || !node) return null;
    try {
      const geometry = measureAmbientIdleAvatar(element, node, readContinuingLandscapeMenu, readCurrentEmptyOwner);
      // Recheck actual geometry on explicit click/read; a displaced/stale portal cannot act
      // during the brief interval before the next observer pass.
      return geometry && sameGeometry(geometry, existing.geometry) ? verifyAmbientIdleAvatarPaint(node, geometry) : null;
    } catch { return null; }
  }, [anchor, owner, readContinuingLandscapeMenu, readCurrentEmptyOwner]);
  // An explicit checked-empty opening may change protected geometry elsewhere in
  // the header without moving its exact painted native slot. Re-read the full
  // current geometry and paint, but never substitute another measurement, portal,
  // receipt, or button for the source actually admitted by the opener.
  const readRetainedEmptyButton = useCallback((requestOwner: object, measured: VoiceAvatarMeasurement,
    slotIdentity: object, source: HTMLButtonElement, expectedPortal: HTMLElement,
    onRefusal?: (reason: RetainedEmptyAvatarRefusal) => void): HTMLButtonElement | null => {
    const existing = current.current, element = anchor.current, node = host.current;
    const refused = (reason: RetainedEmptyAvatarRefusal): null => { onRefusal?.(reason); return null; };
    if (owner !== requestOwner) return refused("retained-owner");
    if (existing?.measurement !== measured) return refused("retained-measurement");
    if (!element?.isConnected) return refused("retained-anchor");
    if (!node?.isConnected || node !== expectedPortal) return refused("retained-portal");
    if (!source.isConnected || !node.contains(source)) return refused("retained-source");
    if (source.ownerDocument !== element.ownerDocument) return refused("retained-document");
    if (existing.geometry.checkedEmpty?.receipt !== slotIdentity || existing.geometry.checkedEmpty.anchor !== element)
      return refused("retained-receipt");
    try {
      const geometry = measureAmbientIdleAvatar(element, node, readContinuingLandscapeMenu, readCurrentEmptyOwner);
      if (!geometry) return refused("retained-measure");
      if (geometry.checkedEmpty?.receipt !== slotIdentity || geometry.checkedEmpty.anchor !== element)
        return refused("retained-geometry-identity");
      if (!samePhysicalSlot(existing.geometry, geometry)) return refused("retained-slot");
      return verifyAmbientIdleAvatarPaint(node, geometry) === source ? source : refused("retained-paint");
    } catch { return refused("retained-exception"); }
  }, [anchor, owner, readContinuingLandscapeMenu, readCurrentEmptyOwner]);
  const owns = useCallback((requestOwner: object, measured: VoiceAvatarMeasurement) =>
    readExposedButton(requestOwner, measured) !== null, [readExposedButton]);
  return { owner, candidate: liveCandidate, hideLauncher, fallbackRequired: eligible && fallbackRequired,
    portalRef, owns, readExposedButton, readRetainedEmptyButton };
}
