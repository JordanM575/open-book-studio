import { captureCompactConversationIntent, isCompactConversationOwnerObservation,
  type CompactConversationChoiceObservation, type CompactConversationIntent, type CompactConversationMode,
  type CompactConversationOwnerObservation } from "./compact-conversation-intent";

import { verifyCompactDedicatedPaneInteraction, type CompactDedicatedPaneInput,
  type CompactDedicatedPaneReceipt } from "./compact-dedicated-pane-receipt";

export interface CompactConversationRegistryChoice extends CompactConversationChoiceObservation {
  readonly viewportVisit: object;
  readonly anchor?: HTMLElement;
}

export interface CompactDedicatedHandoff extends CompactConversationOwnerObservation {
  readonly viewportVisit: object;
  readonly refusalVisit: object;
  readonly anchor: HTMLElement;
  readonly fallback: HTMLElement;
  readonly invoker: HTMLButtonElement;
  readonly pane: HTMLDialogElement;
  readonly canChangePresentation: boolean;
  readonly shortLandscape: boolean;
}

type TerminalReason = "protected-space" | "insufficient-space";
export interface CompactConversationRegistryClaim { readonly mode: CompactConversationMode }

/** One mounted local registry. Its retained terminal record is historical, never
 * a current click, geometry or dispatch receipt. The adapter owns actual event,
 * current native fallback/invoker and destination qualification. */
export function createCompactConversationRegistry<T extends object>() {
  let terminal: { receipt: T; owner: CompactConversationOwnerObservation; viewportVisit: object; reason: TerminalReason; anchor?: HTMLElement } | null = null;
  let pending: { claim: CompactConversationRegistryClaim; intent: CompactConversationIntent; fallback: object; invoker: object; pane?: HTMLDialogElement } | null = null;
  let presented: { claim: CompactConversationRegistryClaim; intent: CompactConversationIntent; pane?: HTMLDialogElement; geometryVisit?: object; geometryVisits?: WeakSet<object> } | null = null;
  const seen = new WeakSet<object>();
  const opaque = (value: unknown): value is object => typeof value === "object" && value !== null;
  const retire = () => {
    pending?.intent.retire();
    presented?.intent.retire();
    terminal = null;
    pending = null;
    presented = null;
  };
  const sameOwner = (current: CompactConversationOwnerObservation): boolean => {
    const owner = terminal?.owner;
    return !!owner && isCompactConversationOwnerObservation(current) && current.parentVisit === owner.parentVisit &&
      current.ambientVisit === owner.ambientVisit && current.bridge === owner.bridge && current.bridgeOwner === owner.bridgeOwner &&
      current.sessionOwner === owner.sessionOwner && current.sessionVisit === owner.sessionVisit &&
      current.sessionIntent === owner.sessionIntent && current.bookId === owner.bookId;
  };
  const sameChoice = (current: CompactConversationRegistryChoice): boolean => !!terminal && sameOwner(current) &&
    current.viewportVisit === terminal.viewportVisit && current.refusalVisit === terminal.receipt &&
    current.terminalNoFit === true && current.refusal === terminal.reason && current.shortLandscape === true &&
    current.currentFallback === true && current.currentInvoker === true && current.canChangePresentation === true;
  const observePending = (current: CompactConversationRegistryChoice): boolean => {
    if (!pending) return false;
    if (!sameChoice(current) || current.fallback !== pending.fallback || current.invoker !== pending.invoker ||
        pending.intent.ownerCurrent(current) !== "pending") {
      retire();
      return false;
    }
    return true;
  };
  const dedicatedPending = (claim: CompactConversationRegistryClaim, current: CompactDedicatedHandoff): boolean => {
    if (!pending || pending.claim !== claim || claim.mode !== "dedicated" || !terminal) return false;
    if (!current || !sameOwner(current)) { retire(); return false; }
    const { anchor, fallback, invoker, pane } = current;
    const view = fallback?.ownerDocument?.defaultView;
    if (!view || !(anchor instanceof view.HTMLElement) || anchor !== terminal.anchor || !anchor.isConnected ||
        anchor.ownerDocument !== fallback.ownerDocument || !(fallback instanceof view.HTMLElement) ||
        !(invoker instanceof view.HTMLButtonElement) || !(pane instanceof view.HTMLDialogElement) ||
        (pending.pane !== undefined && pending.pane !== pane) ||
        current.viewportVisit !== terminal.viewportVisit || current.refusalVisit !== terminal.receipt ||
        current.canChangePresentation !== true || current.shortLandscape !== true ||
        fallback !== pending.fallback || invoker !== pending.invoker || !fallback.isConnected || !invoker.isConnected ||
        !fallback.contains(invoker) || !pane.isConnected || pane.ownerDocument !== fallback.ownerDocument ||
        fallback.contains(pane) || !pane.open || !pane.matches(":modal") ||
        pending.intent.ownerCurrent(current) !== "pending") {
      retire();
      return false;
    }
    pending.pane = pane;
    return true;
  };
  return Object.freeze({
    /** Called only from actual terminal measured refusal custody; a retired receipt
     * object is never reusable even if its owner/viewport later look identical. */
    retain(receipt: T, owner: CompactConversationOwnerObservation, viewportVisit: object, reason: TerminalReason,
      anchor?: HTMLElement): boolean {
      if (terminal || pending || presented || !opaque(receipt) || !opaque(viewportVisit) || seen.has(receipt) ||
          !isCompactConversationOwnerObservation(owner) || (reason !== "protected-space" && reason !== "insufficient-space")) return false;
      seen.add(receipt);
      const { parentVisit, ambientVisit, bridge, bridgeOwner, sessionOwner, sessionVisit, sessionIntent, bookId,
        chapterId, parentSavedEmpty, sessionOpen } = owner;
      terminal = { receipt, owner: { parentVisit, ambientVisit, bridge, bridgeOwner, sessionOwner, sessionVisit,
        sessionIntent, bookId, chapterId, parentSavedEmpty, sessionOpen }, viewportVisit, reason, ...(anchor ? { anchor } : {}) };
      return true;
    },
    /** Historical custody only; a future action must re-read all current facts. */
    historical(): T | null { return terminal?.receipt ?? null; },
    begin(mode: CompactConversationMode, current: CompactConversationRegistryChoice): CompactConversationRegistryClaim | null {
      if (pending || presented || !terminal) return null;
      if (!sameChoice(current)) { retire(); return null; }
      if (mode === "dedicated") {
        const anchor = current.anchor, view = anchor?.ownerDocument?.defaultView;
        if (!view || !(anchor instanceof view.HTMLElement) || anchor !== terminal.anchor || !anchor.isConnected ||
            !(current.fallback instanceof view.HTMLElement) || !(current.invoker instanceof view.HTMLButtonElement) ||
            !current.fallback.isConnected || !current.invoker.isConnected || !current.fallback.contains(current.invoker) ||
            current.fallback.ownerDocument !== anchor.ownerDocument) { retire(); return null; }
      }
      const intent = captureCompactConversationIntent(mode, current);
      if (!intent || !current.fallback || !current.invoker || current.fallback === current.invoker) { retire(); return null; }
      const claim = Object.freeze({ mode });
      pending = { claim, intent, fallback: current.fallback, invoker: current.invoker };
      return claim;
    },
    observePending,
    commit(claim: CompactConversationRegistryClaim, current: CompactConversationRegistryChoice): boolean {
      const active = pending;
      if (active?.claim !== claim || claim.mode !== "two-region" || !observePending(current)) return false;
      if (!active.intent.commit(current)) { retire(); return false; }
      pending = null;
      presented = { claim, intent: active.intent };
      return true;
    },
    /** Read exact pending ownership after native showModal. The retained source is
     * now inert background, not an actionable target and never a second click. */
    readDedicatedPending(claim: CompactConversationRegistryClaim, current: CompactDedicatedHandoff) {
      return dedicatedPending(claim, current) && current.sessionOwner ?
        { owner: current.sessionOwner, claim, geometryVisit: current.viewportVisit, anchor: current.anchor } : null;
    },
    commitDedicated(claim: CompactConversationRegistryClaim, readHandoff: () => CompactDedicatedHandoff | null,
      input: CompactDedicatedPaneInput, receipt: CompactDedicatedPaneReceipt): boolean {
      const active = pending;
      if (active?.claim !== claim || claim.mode !== "dedicated") return false;
      const refuse = (): false => { if (pending === active) retire(); return false; };
      try {
        const current = readHandoff();
        if (pending !== active) return false;
        if (!current || !dedicatedPending(claim, current) || !input || !receipt ||
            input.owner !== current.sessionOwner || input.claim !== claim || input.pane !== current.pane ||
            input.anchor !== current.anchor || receipt.anchor !== current.anchor ||
            input.geometryVisit !== current.viewportVisit || receipt.geometryVisit !== current.viewportVisit ||
            receipt.owner !== input.owner || receipt.claim !== claim || receipt.pane !== current.pane) return refuse();
        const qualified = verifyCompactDedicatedPaneInteraction(input, receipt);
        if (pending !== active) return false;
        if (!qualified) return refuse();
        const refreshed = readHandoff();
        if (pending !== active) return false;
        if (!refreshed || !dedicatedPending(claim, refreshed) || !active.intent.commitDedicated(refreshed)) return refuse();
        pending = null;
        presented = { claim, intent: active.intent, pane: refreshed.pane, geometryVisit: refreshed.viewportVisit,
          geometryVisits: new WeakSet([refreshed.viewportVisit]) };
        return true;
      } catch { return refuse(); }
    },
    readPresentedDedicated(claim: CompactConversationRegistryClaim, current: CompactConversationOwnerObservation,
      pane: HTMLDialogElement, geometryVisit: object) {
      if (presented?.claim !== claim || claim.mode !== "dedicated") return null;
      if (!sameOwner(current) || presented.intent.ownerCurrent(current) !== "presented" ||
          presented.pane !== pane || !pane.isConnected || !pane.open || !pane.matches(":modal")) {
        retire();
        return null;
      }
      const anchor = terminal?.anchor;
      if (!anchor?.isConnected || anchor.ownerDocument !== pane.ownerDocument) { retire(); return null; }
      if (presented.geometryVisit !== geometryVisit || !opaque(geometryVisit)) return null;
      return current.sessionOwner ? { owner: current.sessionOwner, claim, geometryVisit, anchor } : null;
    },
    /** A new viewport retires unopened or pending source occurrences. Once
     * presented, the same claim survives; the presenter must remeasure actual
     * geometry before another ordinary interaction. */
    viewportChanged(geometryVisit: object): boolean {
      if (!presented || presented.claim.mode !== "dedicated" || !opaque(geometryVisit)) { retire(); return false; }
      if (!presented.geometryVisits || presented.geometryVisits.has(geometryVisit)) return false;
      presented.geometryVisits.add(geometryVisit);
      presented.geometryVisit = geometryVisit;
      return true;
    },
    /** Ownership observation only. A mounted presenter must retain protected
     * work and Stop independently; an invalid receipt is not permission to hide it. */
    observeOwner(current: CompactConversationOwnerObservation): boolean {
      if (!terminal) return false;
      if (!sameOwner(current) || (presented && presented.intent.ownerCurrent(current) !== "presented") ||
          (pending && pending.intent.ownerCurrent(current) !== "pending")) {
        retire();
        return false;
      }
      return true;
    },
    close(claim: CompactConversationRegistryClaim, current: CompactConversationOwnerObservation, canChangePresentation: boolean): boolean {
      if (presented?.claim !== claim) return false;
      if (!sameOwner(current)) { retire(); return false; }
      if (!presented.intent.close(current, canChangePresentation)) return false;
      retire();
      return true;
    },
    retire,
    dispatchAllowed: false,
    placementQualified: false,
  });
}
