import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { checkedAmbientIdleMoreReceipt, type AmbientIdleMoreAccess, type AmbientIdleMoreOffer,
  type AmbientIdleMoreReceipt } from "../lib/ambient-idle-more";

interface Props {
  eligible: boolean;
  owner: object;
  bookId: string;
  chapterId: string | null;
  anchor: RefObject<HTMLElement | null>;
  localToggle: RefObject<HTMLButtonElement | null>;
  access?: AmbientIdleMoreAccess | undefined;
  openDetails: (launcher: HTMLButtonElement) => void;
}

/** Optional exact More fallback for the same legacy owner. No port, turn or microphone action.
 * A missing, stale or unqualified registration keeps the existing row accessible. */
export function useAmbientIdleMore({ eligible, owner, bookId, chapterId, anchor, localToggle, access, openDetails }: Props) {
  const offerRef = useRef<AmbientIdleMoreOffer | null>(null);
  const focusTransfer = useRef<{
    direction: "to-more" | "from-more";
    target: HTMLButtonElement;
    offer: AmbientIdleMoreOffer;
    workspaceOwner: object;
  } | null>(null);
  const [receipt, setReceipt] = useState<AmbientIdleMoreReceipt | null>(null);
  const [verified, setVerified] = useState<AmbientIdleMoreReceipt | null>(null);

  useLayoutEffect(() => {
    setReceipt(null);
    setVerified(null);
    const element = anchor.current;
    if (!eligible || !element || !access || access.bookId !== bookId || access.chapterId !== chapterId) return;
    let live = true;
    let opened = false;
    const offer: AmbientIdleMoreOffer = {
      owner, bookId, chapterId, anchor: element,
      open(request) {
        if (!live || opened || offerRef.current !== offer || anchor.current !== element || request.mode !== "launcher") return false;
        try {
          // The actual More owner calls only after its checked menu-close handoff. Reject stale
          // receipts/foreign scopes and consume this exact offer before revealing local details.
          if (access.read(offer) !== request || !checkedAmbientIdleMoreReceipt(access, offer, request)) return false;
          opened = true;
          offerRef.current = null;
          if (element.ownerDocument.activeElement === request.launcher) {
            focusTransfer.current = { direction: "from-more", target: request.launcher, offer, workspaceOwner: access.workspaceOwner };
          }
          setReceipt(null);
          setVerified(null);
          openDetails(request.launcher);
          return true;
        } catch { return false; }
      }
    };
    offerRef.current = offer;
    const publish = () => {
      if (!live || opened || offerRef.current !== offer || anchor.current !== element) return;
      let next: AmbientIdleMoreReceipt | null = null;
      try { next = checkedAmbientIdleMoreReceipt(access, offer, access.read(offer)); }
      catch { /* an uncertain owner is not a fallback */ }
      setReceipt(next);
      setVerified((prior) => prior === next ? prior : null);
    };
    let unsubscribe: (() => void) | undefined;
    let unregister: (() => void) | undefined;
    try {
      unsubscribe = access.subscribe(publish);
      unregister = access.register(offer);
      publish();
    } catch {
      live = false;
      if (offerRef.current === offer) offerRef.current = null;
      unsubscribe?.();
      unregister?.();
      unsubscribe = undefined;
      unregister = undefined;
      setReceipt(null);
      setVerified(null);
    }
    return () => {
      live = false;
      if (offerRef.current === offer) offerRef.current = null;
      if (focusTransfer.current?.direction === "to-more") focusTransfer.current = null;
      unsubscribe?.();
      unregister?.();
    };
  }, [eligible, owner, bookId, chapterId, anchor, access, openDetails]);

  const liveReceipt = eligible && receipt?.workspaceOwner === access?.workspaceOwner &&
    receipt?.offer.owner === owner && receipt.offer.bookId === bookId && receipt.offer.chapterId === chapterId
    ? receipt : null;
  // A short return receipt is only the accepted ordinary-close action handoff.
  // It never substitutes the absent future menu for the visible local launcher.
  const hideLauncher = !!liveReceipt && verified === liveReceipt &&
    (!liveReceipt.shortHandoff || liveReceipt.mode === "menu");
  useLayoutEffect(() => {
    if (!liveReceipt || !access || offerRef.current !== liveReceipt.offer) return;
    let checked = false;
    try { checked = access.read(liveReceipt.offer) === liveReceipt && !!checkedAmbientIdleMoreReceipt(access, liveReceipt.offer, liveReceipt); }
    catch { /* keep the local launcher */ }
    if (!checked) { setVerified(null); return; }
    if (!hideLauncher && (!liveReceipt.shortHandoff || liveReceipt.mode === "menu")) {
      const local = localToggle.current;
      if (local?.ownerDocument.activeElement === local) {
        focusTransfer.current = { direction: "to-more", target: liveReceipt.control, offer: liveReceipt.offer,
          workspaceOwner: liveReceipt.workspaceOwner };
      }
      setVerified(liveReceipt);
    }
  }, [liveReceipt, hideLauncher, access, localToggle]);

  useLayoutEffect(() => {
    const request = focusTransfer.current;
    const local = localToggle.current;
    const doc = local?.ownerDocument;
    if (!request || !local || !doc) return;
    // A surviving physical More button is not proof of the same chapter/workspace visit.
    // Preserve an intended same-scope open, but retire any transfer for a different owner.
    if (request.offer.owner !== owner || request.offer.bookId !== bookId || request.offer.chapterId !== chapterId ||
        request.offer.anchor !== anchor.current || request.workspaceOwner !== access?.workspaceOwner) {
      focusTransfer.current = null;
      return;
    }
    if (request.direction === "to-more" && hideLauncher) {
      focusTransfer.current = null;
      if (request.target === liveReceipt?.control && request.target.isConnected &&
          (doc.activeElement === local || doc.activeElement === doc.body)) request.target.focus({ preventScroll: true });
    } else if (request.direction === "from-more" && !eligible) {
      focusTransfer.current = null;
      if (!local.closest("[hidden]") && (doc.activeElement === request.target || doc.activeElement === doc.body)) local.focus({ preventScroll: true });
    }
  }, [hideLauncher, liveReceipt, eligible, localToggle, owner, bookId, chapterId, anchor, access]);

  const readLauncher = useCallback((): HTMLButtonElement | null => {
    const offer = offerRef.current;
    if (!offer || !access) return null;
    try {
      const checked = checkedAmbientIdleMoreReceipt(access, offer, access.read(offer));
      return checked?.mode === "launcher" ? checked.launcher : null;
    } catch { return null; }
  }, [access]);
  return { hideLauncher, readLauncher };
}
