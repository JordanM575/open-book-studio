import { checkedAmbientExposedTarget } from "./ambient-idle-more";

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
