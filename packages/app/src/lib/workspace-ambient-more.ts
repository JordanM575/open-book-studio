import { checkedAmbientIdleMoreReceipt, type AmbientIdleMoreAccess, type AmbientIdleMoreOffer, type AmbientIdleMoreReceipt } from "./ambient-idle-more";

export interface WorkspaceAmbientMoreContext {
  readonly workspace: HTMLElement | null;
  readonly launcher: HTMLButtonElement | null;
  readonly menu: HTMLDivElement | null;
  readonly menuEpoch: string;
  /** Web renderer evidence only until actual native titlebar/pointer geometry is qualified. */
  readonly platformQualified: boolean;
  readonly current: boolean;
}

export interface WorkspaceAmbientMoreOwner extends AmbientIdleMoreAccess {
  /** The exact registered offer whose More action has been committed by Workspace. */
  commit(offer: AmbientIdleMoreOffer | null): void;
  refresh(): void;
  dispose(): void;
}

const DIALOGS = '[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])';

function painted(node: HTMLElement): boolean {
  if (!node.isConnected || node.hidden) return false;
  try {
    if (typeof node.checkVisibility === "function" && !node.checkVisibility({ checkVisibilityCSS: true })) return false;
    const view = node.ownerDocument.defaultView;
    if (!view) return false;
    const style = view.getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.visibility !== "hidden" && style.display !== "none" &&
      Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0;
  } catch { return false; }
}

function actualTarget(node: HTMLButtonElement): boolean {
  if (!painted(node) || node.disabled || node.closest('[aria-hidden="true"], [inert]')) return false;
  try {
    const doc = node.ownerDocument, view = doc.defaultView;
    if (!view || typeof doc.elementFromPoint !== "function") return false;
    const rect = node.getBoundingClientRect(), vv = view.visualViewport;
    const left = Math.max(0, vv?.offsetLeft ?? 0), top = Math.max(0, vv?.offsetTop ?? 0);
    const right = Math.min(view.innerWidth, (vv?.offsetLeft ?? 0) + (vv?.width ?? view.innerWidth));
    const bottom = Math.min(view.innerHeight, (vv?.offsetTop ?? 0) + (vv?.height ?? view.innerHeight));
    if (![rect.left, rect.top, rect.right, rect.bottom, rect.width, rect.height, left, top, right, bottom].every(Number.isFinite) ||
        rect.width < 44 || rect.height < 44 || rect.left < left || rect.top < top || rect.right > right || rect.bottom > bottom) return false;
    const hit = doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return !!hit && node.contains(hit);
  } catch { return false; }
}

function matchesReceipt(a: AmbientIdleMoreReceipt | null, b: AmbientIdleMoreReceipt | null): boolean {
  if (a === b) return true;
  return !!a && !!b && a.offer === b.offer && a.workspaceOwner === b.workspaceOwner && a.mode === b.mode &&
    a.launcher === b.launcher && a.control === b.control && a.menuEpoch === b.menuEpoch;
}

/**
 * Only a positive checked physical More launcher or the exact currently mounted More action is
 * admitted. The receipt is navigation evidence, not authority over agent/voice/capture operations.
 * A stale or unqualified reading returns null; the Ambient owner must retain its local row.
 */
export function createWorkspaceAmbientMoreOwner(
  bookId: string, chapterId: string | null,
  context: () => WorkspaceAmbientMoreContext,
  onOffer: (owner: WorkspaceAmbientMoreOwner, offer: AmbientIdleMoreOffer | null) => void
): WorkspaceAmbientMoreOwner {
  const workspaceOwner = {};
  const listeners = new Set<() => void>();
  let registered: AmbientIdleMoreOffer | null = null;
  let committed: AmbientIdleMoreOffer | null = null;
  let receipt: AmbientIdleMoreReceipt | null = null;

  function measure(offer: AmbientIdleMoreOffer | null): AmbientIdleMoreReceipt | null {
    if (!offer || registered !== offer || committed !== offer ||
        offer.bookId !== bookId || offer.chapterId !== chapterId) return null;
    const c = context();
    if (!c.current || !c.platformQualified || !c.workspace?.isConnected || !offer.anchor.isConnected ||
        offer.anchor.closest('[data-testid="workspace-view"]') !== c.workspace || !c.launcher ||
        !c.workspace.contains(c.launcher) || !painted(c.launcher) ||
        c.launcher.getBoundingClientRect().width < 44 || c.launcher.getBoundingClientRect().height < 44 ||
        !["open-book-tools", "mobile-more"].includes(c.launcher.getAttribute("data-testid") ?? "")) return null;
    const openDialogs = [...c.workspace.ownerDocument.querySelectorAll<HTMLElement>(DIALOGS)].filter(painted);
    if (c.menu?.isConnected && c.menu.getAttribute("data-state") === "open") {
      if (openDialogs.length !== 1 || openDialogs[0] !== c.menu ||
          c.menu.getAttribute("data-more-menu-epoch") !== c.menuEpoch) return null;
      const control = c.menu.querySelector<HTMLButtonElement>('button[data-testid="more-reading-actions"]');
      if (!control || !actualTarget(control)) return null;
      return checkedAmbientIdleMoreReceipt(owner, offer, { offer, workspaceOwner, mode: "menu", launcher: c.launcher, control, menuEpoch: c.menuEpoch });
    }
    if (openDialogs.length !== 0 || !actualTarget(c.launcher)) return null;
    return checkedAmbientIdleMoreReceipt(owner, offer, { offer, workspaceOwner, mode: "launcher", launcher: c.launcher, control: c.launcher });
  }

  function refresh(): void {
    const next = measure(registered);
    if (matchesReceipt(receipt, next)) return;
    receipt = next;
    for (const listener of listeners) listener();
  }

  const owner: WorkspaceAmbientMoreOwner = {
    workspaceOwner, bookId, chapterId,
    register(offer) {
      // One exact physical child offer per owner. A second offer cannot replace a mounted visit.
      if (registered || offer.bookId !== bookId || offer.chapterId !== chapterId) return () => {};
      registered = offer;
      onOffer(owner, offer);
      refresh();
      return () => {
        if (registered !== offer) return;
        registered = null;
        if (committed === offer) committed = null;
        onOffer(owner, null);
        refresh();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read(offer) {
      // Keep getSnapshot identity stable. A stale positive snapshot is invalid immediately even
      // before the next coalesced DOM observation; only refresh can publish a new positive one.
      return registered === offer && receipt && matchesReceipt(receipt, measure(offer)) ? receipt : null;
    },
    commit(offer) {
      committed = registered === offer ? offer : null;
      refresh();
    },
    refresh,
    dispose() {
      // StrictMode may re-run the mounted parent/child effects with this same access object.
      // Current physical context still gates every receipt; an exact new registration can recover.
      registered = null;
      committed = null;
      refresh();
    }
  };
  return owner;
}
