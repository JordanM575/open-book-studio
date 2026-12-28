import { placeFloatingVoiceAvatar, type FloatingVoiceAvatarPlacementResult, type VoicePlacementProtectedRole,
  type VoicePlacementRect } from "./floating-voice-placement";
import { checkedAmbientExposedTarget } from "./ambient-idle-more";

export interface AmbientAvatarGeometry {
  readonly header: HTMLElement;
  readonly portalTarget: HTMLElement;
  readonly placement: Extract<FloatingVoiceAvatarPlacementResult, { kind: "placed" }>;
  readonly signature: string;
}

const controlSelector = "button,a[href],input,select,textarea,[role=button],[role=menuitem],[role=tab],[tabindex]";
const roles: readonly VoicePlacementProtectedRole[] = [
  "header", "composer", "approval", "nav", "caret", "selection", "prose", "notice",
  "editorControls", "focus", "stop", "modal", "transcript"
];
const px = (value: string): number | null => /^\d+(?:\.\d+)?px$/.test(value.trim()) ? Number.parseFloat(value) : null;
function rect(value: DOMRect | DOMRectReadOnly): VoicePlacementRect {
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}
function intersects(a: VoicePlacementRect, b: VoicePlacementRect): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}
function visibleRect(element: Element, view: Window): VoicePlacementRect | null {
  const style = view.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
      element.getClientRects().length === 0) return null;
  const measured = rect(element.getBoundingClientRect());
  return measured.width > 0 && measured.height > 0 ? measured : null;
}
function points(box: VoicePlacementRect): ReadonlyArray<readonly [number, number]> {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return [[x, y], [x + 12, y], [x - 12, y], [x, y + 12], [x, y - 12]];
}

/** Measure a conservative unused titlebar slot, never an assumed lower-right corner. The
 * workspace and its safe-area padded root must be the actual current DOM ancestors. All
 * geometry stays local; unknown viewport/paint/measurement leaves the existing launcher. */
export function measureAmbientIdleAvatar(anchor: HTMLElement, portalHost: HTMLElement | null): AmbientAvatarGeometry | null {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView;
  const workspace = anchor.closest<HTMLElement>('[data-testid="workspace-view"]');
  const root = doc.getElementById("root");
  const headers = workspace?.querySelectorAll<HTMLElement>('[data-testid="workspace-header"]');
  const header = headers?.length === 1 ? headers[0] : null;
  if (!view || !workspace || !root || !header || !anchor.isConnected || header.parentElement !== workspace ||
      !root.contains(workspace) || !doc.body?.isConnected || !doc.elementFromPoint) return null;
  // The actual browser bridge reports "web". Electron titlebars reserve native controls/drag
  // regions not represented in DOM hit testing (Mac traffic lights are in the wide 92px inset).
  // Until a host adapter qualifies native chrome and OS pointer reachability, do not float there.
  const platform = (view as Window & { studio?: { platform?: unknown } }).studio?.platform;
  if (platform !== "web") return null;
  const viewport = view.visualViewport;
  // At zoom or panned viewport offsets, eligibility is unknown until a coordinate adapter
  // qualifies the native host. Never position a fixed control using guessed offsets.
  if (!viewport || viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
      viewport.width <= 0 || viewport.height <= 0) return null;
  const rootStyle = view.getComputedStyle(root);
  const top = px(rootStyle.paddingTop), right = px(rootStyle.paddingRight);
  const bottom = px(rootStyle.paddingBottom), left = px(rootStyle.paddingLeft);
  const target = px(rootStyle.getPropertyValue("--touch-target"));
  const clearance = px(rootStyle.getPropertyValue("--space-1"));
  if (top === null || right === null || bottom === null || left === null ||
      target === null || target < 44 || clearance === null) return null;
  const headerRect = visibleRect(header, view);
  if (!headerRect) return null;

  const protectedRects: Record<VoicePlacementProtectedRole, VoicePlacementRect[]> = {
    header: [], composer: [], approval: [], nav: [], caret: [], selection: [], prose: [], notice: [],
    editorControls: [], focus: [], stop: [], modal: [], transcript: []
  };
  const add = (role: VoicePlacementProtectedRole, box: VoicePlacementRect | null) => {
    if (!box || !intersects(box, headerRect)) return;
    // Retain the intersection (including a zero-width caret or touching edge) so an unrelated
    // main-panel height change cannot invalidate an otherwise identical titlebar slot.
    const x = Math.max(box.x, headerRect.x), y = Math.max(box.y, headerRect.y);
    protectedRects[role].push({ x, y, width: Math.min(box.x + box.width, headerRect.x + headerRect.width) - x,
      height: Math.min(box.y + box.height, headerRect.y + headerRect.height) - y });
  };
  const collect = (role: VoicePlacementProtectedRole, selector: string, within: ParentNode = workspace) => {
    for (const element of within.querySelectorAll(selector)) {
      if (portalHost?.contains(element)) continue;
      add(role, visibleRect(element, view));
    }
  };
  const isHeaderControl = (element: Element) => {
    const control = element.closest(controlSelector);
    return !!control && control !== header && header.contains(control);
  };
  collect("header", controlSelector, header);
  // The title, save status and count text may occupy only part of a flex wrapper. Measure their
  // painted text fragments instead of reserving the whole flex container or its unseen space.
  const walker = doc.createTreeWalker(header, 4); // NodeFilter.SHOW_TEXT
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !isHeaderControl(parent) && node.textContent?.trim() && visibleRect(parent, view)) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      for (const fragment of range.getClientRects()) add("header", rect(fragment));
    }
    node = walker.nextNode();
  }
  collect("composer", ".chat-sheet-composer");
  collect("approval", '[data-testid="agent-approval"]');
  collect("nav", 'nav[aria-label="Workspace actions"],[data-testid="chapter-rail"]');
  collect("prose", "main");
  collect("notice", '[role="alert"],[role="status"]', doc);
  collect("editorControls", `main :is(${controlSelector})`);
  collect("stop", '[data-testid="chat-stop"],[data-testid="hands-free-stop"],[data-testid="hands-free-stop-turn"]');
  collect("transcript", '[data-testid="chat-panel"]');
  const focus = doc.activeElement;
  if (focus && focus !== doc.body && focus !== doc.documentElement && focus !== root && focus !== workspace &&
      !portalHost?.contains(focus)) add("focus", visibleRect(focus, view));
  const selection = doc.getSelection();
  if (selection) {
    if (selection.rangeCount > 8) return null;
    for (let index = 0; index < selection.rangeCount; index++) {
      for (const fragment of selection.getRangeAt(index).getClientRects()) {
        add(selection.isCollapsed ? "caret" : "selection", rect(fragment));
      }
    }
  }

  // Every actual visible dialog is a competing presentation owner, not just a rectangle that
  // might be avoided. Do not float into its z-order or use it as a hiding place.
  for (const modal of doc.querySelectorAll('[role="dialog"],[role="alertdialog"]')) {
    if (visibleRect(modal, view)) return null;
  }

  // Deduplicate exact rectangles within each role. Never drop an actual obstacle to fit the
  // helper's bounded input. Excess geometry conservatively leaves the current launcher.
  for (const role of roles) {
    protectedRects[role] = [...new Map(protectedRects[role].map((box) => [JSON.stringify(box), box])).values()];
  }
  if (roles.reduce((count, role) => count + protectedRects[role].length, 0) > 32) return null;

  const avatar = { x: 0, y: 0, width: target, height: target };
  const available = headerRect;
  const visualViewport = { x: 0, y: 0, width: viewport.width, height: viewport.height };
  const safeInsets = { top, right, bottom, left };
  const measurement = {
    available, visualViewport, safeInsets, protectedRects, overlay: { width: target, height: target },
    layout: { content: avatar, avatar, statuses: [], stops: [] }, clearance, preferredCorner: "top-right" as const
  };
  const placement = placeFloatingVoiceAvatar(measurement);
  if (placement.kind !== "placed") return null;
  // Before portal paint, the exact slot must hit header background, never a foreign element.
  // The already-mounted avatar may occupy the same slot during remeasurement.
  if (!points(placement.rect).every(([x, y]) => {
    const hit = doc.elementFromPoint(x, y);
    if (!hit) return false;
    if (portalHost?.contains(hit)) return true;
    return header.contains(hit) && (hit === header || hit.tagName === "DIV" || hit.tagName === "SPAN") &&
      !isHeaderControl(hit);
  })) return null;
  return { header, portalTarget: doc.body, placement, signature: JSON.stringify(measurement) };
}

/** After the actual avatar has mounted, qualify its current painted shape and center/cardinal
 * hit targets. No CSS-token or preflight-only claim can suppress the ordinary launcher. */
export function verifyAmbientIdleAvatarPaint(host: HTMLElement, geometry: AmbientAvatarGeometry): HTMLButtonElement | null {
  const button = host.querySelector<HTMLButtonElement>('[data-testid="floating-voice-avatar-open"]');
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  if (!button || !view || !host.isConnected || !geometry.header.isConnected) return null;
  const actual = checkedAmbientExposedTarget(button);
  const wanted = geometry.placement.rect;
  if (!actual || Math.abs(actual.x - wanted.x) > 0.5 || Math.abs(actual.y - wanted.y) > 0.5 ||
      Math.abs(actual.width - wanted.width) > 0.5 || Math.abs(actual.height - wanted.height) > 0.5) return null;
  return button;
}
