import { checkedAmbientExposedTarget } from "./ambient-idle-more";

/** A historical offer is never the fallback's current geometry refusal. The
 * native invoker, click, registry and current owner must still independently
 * qualify. Match the exact offered record and its current physical marker;
 * no placement, presentation or dispatch authority is minted here. */
interface CompactConversationHistoricalOffer {
  readonly anchor: HTMLElement;
  readonly reason: "protected-space" | "insufficient-space";
  readonly stage: "overlap-refused" | "card-size";
  readonly probe: "narrow";
  readonly count: 3;
}

export function readCurrentCompactConversationOffer<T extends CompactConversationHistoricalOffer>(
  offered: T | null, historical: T | null, fallback: HTMLElement, invoker: HTMLButtonElement): T | null {
  try {
    const doc = fallback.ownerDocument, view = doc.defaultView;
    if (!offered || offered !== historical || !view || !(fallback instanceof view.HTMLElement) ||
        !(invoker instanceof view.HTMLButtonElement) || invoker.type !== "button" || !fallback.isConnected ||
        !invoker.isConnected || invoker.ownerDocument !== doc || !fallback.contains(invoker) ||
        !(offered.anchor instanceof view.HTMLElement) || !offered.anchor.isConnected || offered.anchor.ownerDocument !== doc ||
        offered.probe !== "narrow" || offered.count !== 3 ||
        !((offered.reason === "protected-space" && offered.stage === "overlap-refused") ||
          (offered.reason === "insufficient-space" && offered.stage === "card-size")) ||
        fallback.getAttribute("data-compact-conversation-offer-reason") !== offered.reason ||
        fallback.getAttribute("data-compact-conversation-offer-stage") !== offered.stage ||
        fallback.getAttribute("data-compact-conversation-offer-probe") !== offered.probe ||
        fallback.getAttribute("data-compact-conversation-offer-count") !== String(offered.count)) return null;
    return offered;
  } catch { return null; }
}

/** Actual native activation boundary for the future alternate-view invoker. A
 * direct native listener on the actual button must supply the current target. The
 * mounted adapter must still prove the exact current refusal, owner and registry
 * occurrence. The returned node grants no host, placement or dispatch authority. */
export function readTrustedCompactConversationInvoker(event: MouseEvent,
  currentTarget: HTMLButtonElement, fallback: HTMLElement): HTMLButtonElement | null {
  try {
    const doc = fallback.ownerDocument, view = doc.defaultView;
    if (!view || !(event instanceof view.MouseEvent) || event.type !== "click" || event.isTrusted !== true ||
        event.defaultPrevented || event.button !== 0 || event.currentTarget !== currentTarget ||
        !(currentTarget instanceof view.HTMLButtonElement) ||
        currentTarget.type !== "button" || !fallback.isConnected || !currentTarget.isConnected ||
        currentTarget.ownerDocument !== doc || !fallback.contains(currentTarget) ||
        !(event.target instanceof view.Node) || !currentTarget.contains(event.target) ||
        currentTarget.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') ||
        !checkedAmbientExposedTarget(currentTarget)) return null;
    return currentTarget;
  } catch { return null; }
}
