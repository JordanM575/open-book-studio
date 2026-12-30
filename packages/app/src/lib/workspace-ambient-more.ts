import { checkedAmbientIdleMoreReceipt, type AmbientIdleMoreAccess, type AmbientIdleMoreOffer, type AmbientIdleMoreReceipt, type AmbientShortMoreHandoff } from "./ambient-idle-more";

export interface WorkspaceAmbientMoreContext {
  readonly workspace: HTMLElement | null;
  readonly launcher: HTMLButtonElement | null;
  readonly menu: HTMLDivElement | null;
  readonly menuEpoch: string;
  /** Web renderer evidence only until actual native titlebar/pointer geometry is qualified. */
  readonly platformQualified: boolean;
  readonly current: boolean;
  /** Only an already accepted, current short landscape More handoff. The
   * Workspace owns the actual accepted ticket, epoch, geometry and safety read. */
  readonly shortHandoff?: AmbientShortMoreHandoff | null | undefined;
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
    a.launcher === b.launcher && a.control === b.control && a.menuEpoch === b.menuEpoch &&
    a.shortHandoff === b.shortHandoff;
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
  let observedShort: { link: object; launcher: HTMLButtonElement; menuEpoch: string; menuQualified: boolean; returning: boolean;
    menu: HTMLDivElement | null; control: HTMLButtonElement | null } | null = null;
  const retiredShort = new WeakSet<object>();

  function retireShort(): void {
    if (observedShort) retiredShort.add(observedShort.link);
    observedShort = null;
  }
  function currentShort(offer: AmbientIdleMoreOffer, c: WorkspaceAmbientMoreContext): AmbientShortMoreHandoff | null {
    if (registered !== offer || committed !== offer) return null;
    const short = c.shortHandoff;
    if (!short || !c.current || !c.platformQualified || !c.workspace?.isConnected ||
        !offer.anchor.isConnected ||
        offer.anchor.closest('[data-testid="workspace-view"]') !== c.workspace ||
        !short.link || typeof short.link !== "object" || !Object.isFrozen(short.link) || !Object.isFrozen(short) ||
        retiredShort.has(short.link) ||
        short.launcher !== c.launcher || !short.launcher.isConnected ||
        !c.workspace.contains(short.launcher) || short.launcher.getAttribute("data-testid") !== "mobile-workspace-menu" ||
        short.launcher.getAttribute("aria-haspopup") !== "dialog" ||
        !/^[1-9][0-9]*$/.test(short.menuEpoch) || short.menuEpoch !== c.menuEpoch) {
      retireShort();
      return null;
    }
    if (observedShort && observedShort.link !== short.link) retireShort();
    if (!observedShort) {
      if (short.phase !== "menu") { retiredShort.add(short.link); return null; }
      observedShort = { link: short.link, launcher: short.launcher, menuEpoch: short.menuEpoch, menuQualified: false, returning: false, menu: null, control: null };
    } else if (observedShort.launcher !== short.launcher || observedShort.menuEpoch !== short.menuEpoch) {
      retireShort();
      return null;
    }
    if (observedShort.menuQualified && c.menu === observedShort.menu && c.menu?.isConnected &&
        c.menu.getAttribute("data-state") === "open" && c.menu.getAttribute("data-more-menu-epoch") !== short.menuEpoch) {
      retireShort();
      return null;
    }
    if (short.phase === "return") {
      if (!observedShort.menuQualified || c.menu && c.menu !== observedShort.menu ||
          !observedShort.returning && (c.menu !== observedShort.menu || !c.menu?.isConnected ||
            c.menu.getAttribute("data-state") !== "open" || c.menu.getAttribute("data-more-menu-epoch") !== short.menuEpoch ||
            !observedShort.control?.isConnected ||
            !c.menu.contains(observedShort.control))) { retireShort(); return null; }
      observedShort.returning = true;
    } else if (short.phase !== "menu" || observedShort.returning ||
        observedShort.menuQualified && (c.menu !== observedShort.menu || !c.menu?.isConnected ||
          c.menu.getAttribute("data-state") !== "open" || !observedShort.control?.isConnected ||
          !c.menu.contains(observedShort.control))) {
      // The first positively exposed menu/control is part of the physical link.
      // A lookalike replacement or unaccepted disappearance cannot revive it.
      retireShort();
      return null;
    }
    return short;
  }

  function measure(offer: AmbientIdleMoreOffer | null): AmbientIdleMoreReceipt | null {
    if (!offer || registered !== offer || committed !== offer ||
        offer.bookId !== bookId || offer.chapterId !== chapterId) { retireShort(); return null; }
    const c = context();
    const short = currentShort(offer, c);
    if (c.shortHandoff && !short) return null;
    if (!c.current || !c.platformQualified || !c.workspace?.isConnected || !offer.anchor.isConnected ||
        offer.anchor.closest('[data-testid="workspace-view"]') !== c.workspace || !c.launcher ||
        !c.workspace.contains(c.launcher) || !painted(c.launcher) ||
        c.launcher.getBoundingClientRect().width < 44 || c.launcher.getBoundingClientRect().height < 44 ||
        !short && !["open-book-tools", "mobile-more"].includes(c.launcher.getAttribute("data-testid") ?? "")) return null;
    const openDialogs = [...c.workspace.ownerDocument.querySelectorAll<HTMLElement>(DIALOGS)].filter(painted);
    if (c.menu?.isConnected && c.menu.getAttribute("data-state") === "open") {
      if (openDialogs.length !== 1 || openDialogs[0] !== c.menu ||
          c.menu.getAttribute("data-more-menu-epoch") !== c.menuEpoch) return null;
      if (short && short.phase !== "menu") return null;
      const controls = c.menu.querySelectorAll<HTMLButtonElement>('button[data-testid="more-reading-actions"]');
      const control = controls[0];
      if (!control || !actualTarget(control) || short && controls.length !== 1) return null;
      const checked = checkedAmbientIdleMoreReceipt(owner, offer, { offer, workspaceOwner, mode: "menu", launcher: c.launcher, control,
        menuEpoch: c.menuEpoch, ...(short ? { shortHandoff: short } : {}) });
      if (checked && short && observedShort?.link === short.link) {
        if (observedShort.menuQualified && (observedShort.menu !== c.menu || observedShort.control !== control)) {
          retireShort();
          return null;
        }
        observedShort.menuQualified = true;
        observedShort.menu = c.menu;
        observedShort.control = control;
      }
      return checked;
    }
    if (openDialogs.length !== 0 || !actualTarget(c.launcher) || short && (short.phase !== "return" || c.menu?.isConnected)) return null;
    return checkedAmbientIdleMoreReceipt(owner, offer, { offer, workspaceOwner, mode: "launcher", launcher: c.launcher, control: c.launcher,
      ...(short ? { shortHandoff: short } : {}) });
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
    readShortHandoff(offer) {
      return currentShort(offer, context());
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
