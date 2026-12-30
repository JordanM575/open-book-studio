/** A presentation-only bridge for the actual Workspace More owner. Never a new voice/turn
 * authority. The parent registers the offer and publishes a cached, current mounted receipt
 * only for an exact reachable More launcher or its exact current menu item. */
export interface AmbientIdleMoreOffer {
  readonly owner: object;
  readonly bookId: string;
  readonly chapterId: string | null;
  readonly anchor: HTMLElement;
  /** Called once by the guarded More close handoff with the fresh surviving launcher receipt. */
  readonly open: (receipt: AmbientIdleMoreReceipt) => boolean;
}

/** The current Workspace must mint this only after its checked landscape More
 * action and ordinary close, linked to the fresh actual More epoch. It is not
 * closed-hamburger availability or authority to dispatch work. Both the trusted
 * Workspace handoff and its opaque link are immutable frozen objects. */
export interface AmbientShortMoreHandoff {
  readonly link: object;
  readonly phase: "menu" | "return";
  readonly launcher: HTMLButtonElement;
  readonly menuEpoch: string;
}

export interface AmbientIdleMoreReceipt {
  readonly offer: AmbientIdleMoreOffer;
  readonly workspaceOwner: object;
  readonly mode: "launcher" | "menu";
  readonly launcher: HTMLButtonElement;
  readonly control: HTMLButtonElement;
  readonly menuEpoch?: string | undefined;
  readonly shortHandoff?: AmbientShortMoreHandoff | undefined;
}

export interface AmbientIdleMoreAccess {
  readonly workspaceOwner: object;
  readonly bookId: string;
  readonly chapterId: string | null;
  /** Return an exact registration cleanup. No actual work begins here. */
  register(offer: AmbientIdleMoreOffer): () => void;
  /** Notify when ownership, registration, breakpoint, current launcher or More menu changes. */
  subscribe(listener: () => void): () => void;
  /** Return a cached positive current receipt or null. Never infer access from a stale ref. */
  read(offer: AmbientIdleMoreOffer): AmbientIdleMoreReceipt | null;
  /** Independent live short-route identity read; absent for direct-only owners. */
  readShortHandoff?(offer: AmbientIdleMoreOffer): AmbientShortMoreHandoff | null;
}

const MORE_LAUNCHERS = new Set(["open-book-tools", "mobile-more"]);
const CLIPPING = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
const px = (value: string): number | null => /^\d+(?:\.\d+)?px$/.test(value.trim()) ? Number.parseFloat(value) : null;

function painted(element: HTMLElement): DOMRect | null {
  const view = element.ownerDocument.defaultView;
  if (!view || !element.isConnected || element.getClientRects().length === 0) return null;
  const style = view.getComputedStyle(element);
  const box = element.getBoundingClientRect();
  return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse" &&
    [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0 ? box : null;
}

function fullyVisibleTarget(element: HTMLElement, exposed = true): DOMRect | null {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const viewport = view?.visualViewport;
  const root = doc.getElementById("root");
  const box = painted(element);
  if (!view || !viewport || !root || !box || box.width < 44 || box.height < 44 ||
      viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
      ![viewport.width, viewport.height].every(Number.isFinite)) return null;
  const rootStyle = view.getComputedStyle(root);
  const top = px(rootStyle.paddingTop), right = px(rootStyle.paddingRight);
  const bottom = px(rootStyle.paddingBottom), left = px(rootStyle.paddingLeft);
  if (top === null || right === null || bottom === null || left === null ||
      box.x < left || box.y < top || box.x + box.width > viewport.width - right ||
      box.y + box.height > viewport.height - bottom) return null;
  // A full DOMRect can still be cut by a scrolling or clipping ancestor. Require the whole
  // target inside each actual scrollport's inner clipping box, and reject unknown transforms
  // or masks instead of making unscaled client geometry look like painted reachability.
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    const style = view.getComputedStyle(parent);
    const opacity = style.opacity?.trim();
    if (exposed && opacity && Number(opacity) === 0) return null;
    if ((style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none")) return null;
    if (parent === element) continue;
    const clipsX = CLIPPING.has(style.overflowX || style.overflow);
    const clipsY = CLIPPING.has(style.overflowY || style.overflow);
    if (!clipsX && !clipsY) continue;
    if (style.transform && style.transform !== "none") return null;
    const outer = parent.getBoundingClientRect();
    const x = outer.x + parent.clientLeft, y = outer.y + parent.clientTop;
    if (clipsX && (!Number.isFinite(x) || parent.clientWidth <= 0 || box.x < x ||
        box.x + box.width > x + parent.clientWidth)) return null;
    if (clipsY && (!Number.isFinite(y) || parent.clientHeight <= 0 || box.y < y ||
        box.y + box.height > y + parent.clientHeight)) return null;
  }
  return box;
}

function targetHits(element: HTMLElement, box: DOMRect): boolean {
  const doc = element.ownerDocument;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const samples = [[x, y], [box.x + 2, y], [box.x + box.width - 2, y],
    [x, box.y + 2], [x, box.y + box.height - 2]] as const;
  return !!doc.elementFromPoint && samples.every(([px, py]) => {
    const hit = doc.elementFromPoint(px, py);
    return !!hit && (hit === element || element.contains(hit));
  });
}

/** Shared current exposed button qualification for an actual painted local presentation.
 * A complete 44px target must be visible, keyboard reachable, non-inert and hit at its
 * center and near each cardinal edge. This is DOM evidence only, not native authority. */
export function checkedAmbientExposedTarget(button: HTMLButtonElement): DOMRect | null {
  try {
    if (!button || button.tagName !== "BUTTON" || button.disabled || button.matches(":disabled") ||
        !Number.isFinite(button.tabIndex) || button.tabIndex < 0 ||
        button.closest('[inert],[aria-hidden="true"],[aria-disabled="true"],fieldset[disabled]')) return null;
    const box = fullyVisibleTarget(button);
    return box && targetHits(button, box) ? box : null;
  } catch { return null; }
}

/** Recheck the owner's positive More receipt before hiding the redundant idle launcher.
 * The native host still requires actual pointer/focus qualification; this is a local DOM check
 * of the existing control, not proof of a newly opened native/modal window. */
export function checkedAmbientIdleMoreReceipt(access: AmbientIdleMoreAccess, offer: AmbientIdleMoreOffer,
  receipt: AmbientIdleMoreReceipt | null): AmbientIdleMoreReceipt | null {
  try {
    if (!receipt || receipt.offer !== offer || !access.workspaceOwner || typeof access.workspaceOwner !== "object" || receipt.workspaceOwner !== access.workspaceOwner ||
        access.bookId !== offer.bookId || access.chapterId !== offer.chapterId || !offer.anchor.isConnected) return null;
    const workspace = offer.anchor.closest('[data-testid="workspace-view"]');
    const short = receipt.shortHandoff;
    if (!workspace || receipt.launcher.closest('[data-testid="workspace-view"]') !== workspace ||
        receipt.launcher.tagName !== "BUTTON" || !receipt.launcher.isConnected) return null;
    if (short) {
      if (access.readShortHandoff?.(offer) !== short || short.launcher !== receipt.launcher ||
          receipt.launcher.getAttribute("data-testid") !== "mobile-workspace-menu" ||
          receipt.launcher.getAttribute("aria-haspopup") !== "dialog" ||
          (short.phase === "menu" ? receipt.mode !== "menu" || receipt.menuEpoch !== short.menuEpoch :
            short.phase !== "return" || receipt.mode !== "launcher")) return null;
    } else if (!MORE_LAUNCHERS.has(receipt.launcher.getAttribute("data-testid") ?? "")) return null;
    const doc = offer.anchor.ownerDocument;
    if (receipt.control.tagName !== "BUTTON" || receipt.control.ownerDocument !== doc ||
        receipt.launcher.ownerDocument !== doc || receipt.control.disabled || !Number.isFinite(receipt.control.tabIndex) || receipt.control.tabIndex < 0 ||
        receipt.control.closest('[inert],[aria-hidden="true"],[aria-disabled="true"]')) return null;
    // The launcher may be temporarily inert/hidden by its own open modal. Only the current
    // menu item is actionable then; a fresh launcher receipt must pass all checks after close.
    const launcherBox = fullyVisibleTarget(receipt.launcher, receipt.mode === "launcher");
    const box = fullyVisibleTarget(receipt.control);
    // In menu mode the launcher is behind its own modal, but its geometry must still be
    // physically complete for return focus. The current menu item is the hit-tested target.
    if (!launcherBox || !box || !targetHits(receipt.control, box)) return null;
    const dialogs = [...doc.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')].filter(painted);
    if (receipt.mode === "launcher") {
      if (receipt.control !== receipt.launcher || receipt.menuEpoch !== undefined || dialogs.length !== 0) return null;
    } else if (receipt.mode === "menu") {
      const dialog = receipt.control.closest<HTMLElement>('[role="dialog"]');
      if (receipt.control.getAttribute("data-testid") !== "more-reading-actions" ||
          !receipt.menuEpoch || !dialog || dialog.getAttribute("data-more-menu-epoch") !== receipt.menuEpoch ||
          dialogs.length !== 1 || dialogs[0] !== dialog ||
          (short && (dialog.querySelectorAll('button[data-testid="more-reading-actions"]').length !== 1 ||
            dialog.querySelector('button[data-testid="more-reading-actions"]') !== receipt.control))) return null;
    } else return null;
    return receipt;
  } catch { return null; }
}
