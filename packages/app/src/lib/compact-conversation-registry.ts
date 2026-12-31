import { captureCompactConversationIntent, isCompactConversationOwnerObservation,
  type CompactConversationChoiceObservation, type CompactConversationIntent, type CompactConversationMode,
  type CompactConversationOwnerObservation } from "./compact-conversation-intent";

export interface CompactConversationRegistryChoice extends CompactConversationChoiceObservation {
  readonly viewportVisit: object;
}

type TerminalReason = "protected-space" | "insufficient-space";
export interface CompactConversationRegistryClaim { readonly mode: CompactConversationMode }

/** One mounted local registry. Its retained terminal record is historical, never
 * a current click, geometry or dispatch receipt. The adapter owns actual event,
 * current native fallback/invoker and destination qualification. */
export function createCompactConversationRegistry<T extends object>() {
  let terminal: { receipt: T; owner: CompactConversationOwnerObservation; viewportVisit: object; reason: TerminalReason } | null = null;
  let pending: { claim: CompactConversationRegistryClaim; intent: CompactConversationIntent; fallback: object; invoker: object } | null = null;
  let presented: { claim: CompactConversationRegistryClaim; intent: CompactConversationIntent } | null = null;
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
  return Object.freeze({
    /** Called only from actual terminal measured refusal custody; a retired receipt
     * object is never reusable even if its owner/viewport later look identical. */
    retain(receipt: T, owner: CompactConversationOwnerObservation, viewportVisit: object, reason: TerminalReason): boolean {
      if (terminal || pending || presented || !opaque(receipt) || !opaque(viewportVisit) || seen.has(receipt) ||
          !isCompactConversationOwnerObservation(owner) || (reason !== "protected-space" && reason !== "insufficient-space")) return false;
      seen.add(receipt);
      const { parentVisit, ambientVisit, bridge, bridgeOwner, sessionOwner, sessionVisit, sessionIntent, bookId,
        chapterId, parentSavedEmpty, sessionOpen } = owner;
      terminal = { receipt, owner: { parentVisit, ambientVisit, bridge, bridgeOwner, sessionOwner, sessionVisit,
        sessionIntent, bookId, chapterId, parentSavedEmpty, sessionOpen }, viewportVisit, reason };
      return true;
    },
    /** Historical custody only; a future action must re-read all current facts. */
    historical(): T | null { return terminal?.receipt ?? null; },
    begin(mode: CompactConversationMode, current: CompactConversationRegistryChoice): CompactConversationRegistryClaim | null {
      if (pending || presented || !terminal) return null;
      if (!sameChoice(current)) { retire(); return null; }
      const intent = captureCompactConversationIntent(mode, current);
      if (!intent || !current.fallback || !current.invoker || current.fallback === current.invoker) { retire(); return null; }
      const claim = Object.freeze({ mode });
      pending = { claim, intent, fallback: current.fallback, invoker: current.invoker };
      return claim;
    },
    observePending,
    commit(claim: CompactConversationRegistryClaim, current: CompactConversationRegistryChoice): boolean {
      const active = pending;
      if (active?.claim !== claim || !observePending(current)) return false;
      if (!active.intent.commit(current)) { retire(); return false; }
      pending = null;
      presented = { claim, intent: active.intent };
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
