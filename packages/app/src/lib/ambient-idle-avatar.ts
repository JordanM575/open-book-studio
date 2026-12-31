import { placeFloatingVoiceAvatar, type FloatingVoiceAvatarPlacementResult, type VoicePlacementProtectedRole,
  type VoicePlacementRect } from "./floating-voice-placement";
import { checkedAmbientExposedTarget } from "./ambient-idle-more";

export interface AmbientAvatarGeometry {
  readonly header: HTMLElement;
  /** Exact physical region and geometry dependencies; never a reconstructed editor visit. */
  readonly region: HTMLElement;
  readonly regionKind: "header" | "compact-meta" | "detached-gutter";
  readonly sourceNodes: readonly HTMLElement[];
  /** Sole live checked nonmodal obstacle, observed independently of the physical avatar slot. */
  readonly checkedMenu?: HTMLElement;
  /** Exact current empty owner; not a microphone receipt or permission to bypass real paint. */
  readonly checkedEmpty?: { readonly receipt: object; readonly read: () => object | null;
    readonly anchor: HTMLElement; readonly add: HTMLButtonElement };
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

interface ManuscriptRegion {
  readonly main: HTMLElement;
  readonly editor: HTMLElement;
  readonly region: HTMLElement;
  readonly page: HTMLElement;
  readonly title: HTMLInputElement;
  readonly body: HTMLElement;
  readonly inner: HTMLElement;
  readonly outer: HTMLElement;
  readonly text: HTMLElement;
  readonly sourceNodes: readonly HTMLElement[];
}
interface CompactRegion extends ManuscriptRegion {
  readonly available: VoicePlacementRect;
  readonly kind: "compact-meta" | "detached-gutter";
}
const clipping = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
function clientBox(node: HTMLElement): VoicePlacementRect | null {
  const box = node.getBoundingClientRect();
  const x = box.x + node.clientLeft, y = box.y + node.clientTop;
  const width = node.clientWidth, height = node.clientHeight;
  return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null;
}
function clippedRegion(box: VoicePlacementRect, node: HTMLElement, view: Window): VoicePlacementRect | null {
  let { x, y, width, height } = box;
  // The floating portal is not a child of the manuscript scrollport. Admit only geometry
  // that is actually visible through every clipping ancestor, not a scrolled-off page.
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    const style = view.getComputedStyle(current);
    if ((style.transform && style.transform !== "none") ||
        (style.scale && style.scale !== "none") || (style.rotate && style.rotate !== "none") ||
        (style.translate && style.translate !== "none") ||
        (style.clipPath && style.clipPath !== "none") ||
        (style.maskImage && style.maskImage !== "none") || style.display === "none" || style.visibility === "hidden" ||
        style.visibility === "collapse" || (style.opacity && Number(style.opacity) === 0)) return null;
    const clipX = clipping.has(style.overflowX || style.overflow), clipY = clipping.has(style.overflowY || style.overflow);
    if (!clipX && !clipY) continue;
    const clip = clientBox(current);
    if (!clip) return null;
    if (clipX) { const right = Math.min(x + width, clip.x + clip.width); x = Math.max(x, clip.x); width = right - x; }
    if (clipY) { const bottom = Math.min(y + height, clip.y + clip.height); y = Math.max(y, clip.y); height = bottom - y; }
    if (width <= 0 || height <= 0) return null;
  }
  return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null;
}
function only<T extends Element>(parent: ParentNode, selector: string): T | null {
  const nodes = parent.querySelectorAll<T>(selector);
  return nodes.length === 1 ? nodes[0]! : null;
}
function manuscriptRegion(workspace: HTMLElement, header: HTMLElement): ManuscriptRegion | null {
  const main = only<HTMLElement>(workspace, ":scope > main.workspace-main");
  const editor = main && only<HTMLElement>(main, '[data-testid="manuscript-editor"]');
  const outer = editor?.closest<HTMLElement>("main.workspace-main > section.thin-scroll");
  const page = editor && only<HTMLElement>(editor, ":scope > .manuscript-page");
  const region = page && only<HTMLElement>(page, ":scope > .manuscript-meta");
  const title = page && only<HTMLInputElement>(page, ':scope > input[aria-label="Chapter title"]');
  const body = page && only<HTMLElement>(page, ":scope > .manuscript-body");
  const inner = body && only<HTMLElement>(body, ".cm-scroller");
  const text = body && only<HTMLElement>(body, '[data-testid="manuscript-text"]');
  if (!main || !editor || !outer || outer.parentElement !== main || !page || !region || !title || !body || !inner || !text ||
      !inner.contains(text) || !outer.contains(editor) || !clientBox(outer) || !clientBox(inner) ||
      region.closest('[inert],[aria-hidden="true"]') || page.children.length > 16) return null;
  return { main, editor, region, page, title, body, inner, outer, text,
    sourceNodes: [...new Set([header, main, editor, page, region, title, body, outer, inner, text,
      ...Array.from(page.children).filter((child): child is HTMLElement => child instanceof HTMLElement)])] };
}
function compactRegion(workspace: HTMLElement, header: HTMLElement, view: Window, detached = false,
  source = manuscriptRegion(workspace, header)): CompactRegion | null {
  const viewport = view.visualViewport;
  if (!viewport || typeof view.matchMedia !== "function" || !source ||
      (!detached && (viewport.width >= 700 || view.matchMedia("(min-width: 700px)").matches))) return null;
  const { page, region, title, body, inner } = source;
  const pageBox = visibleRect(page, view), metaBox = visibleRect(region, view), titleBox = visibleRect(title, view);
  const bodyBox = visibleRect(body, view), innerBox = visibleRect(inner, view);
  if (!pageBox || !metaBox || !titleBox || !bodyBox || !innerBox ||
      metaBox.x < pageBox.x || metaBox.x + metaBox.width > pageBox.x + pageBox.width ||
      metaBox.y < pageBox.y || metaBox.y + metaBox.height > titleBox.y ||
      titleBox.y > pageBox.y + pageBox.height || bodyBox.y < titleBox.y || innerBox.y < titleBox.y) return null;
  // Only the existing metadata/header whitespace above the actual full-width title input.
  // The line may wrap at 320px; never extend into the title, body or a different panel.
  const available = clippedRegion({ x: metaBox.x, y: pageBox.y, width: metaBox.width,
    height: titleBox.y - pageBox.y }, region, view);
  return available ? { ...source, available, kind: "compact-meta" } : null;
}
/** A side gutter is outside the entire actual editable/reading surface, not a blank
 * painted paragraph or an assumed page width. The browser's current scrollport supplies
 * the visible physical space; no extra layout row, padding, or writing reflow is created. */
function detachedGutters(source: ManuscriptRegion, header: VoicePlacementRect, view: Window,
  topBandHeight: number): CompactRegion[] {
  const { main, page, region, title, body, inner, outer, text } = source;
  const pageBox = visibleRect(page, view), mainBox = visibleRect(main, view), outerBox = clientBox(outer);
  const metaBox = visibleRect(region, view), bodyBox = visibleRect(body, view), innerBox = visibleRect(inner, view);
  const textBox = visibleRect(text, view), titleBox = visibleRect(title, view);
  // A presentation-hidden native title is not an anchor for this side gutter. A title
  // whose geometry is unknown or merely scrolled/clipped must not be treated as absent.
  const titleHidden = title.hidden && view.getComputedStyle(title).display === "none" && title.getClientRects().length === 0;
  if (!pageBox || !mainBox || !outerBox || !metaBox || !bodyBox || !innerBox || !textBox ||
      (!titleBox && !titleHidden)) return [];
  const content = [metaBox, bodyBox, innerBox, textBox, ...(titleBox ? [titleBox] : [])];
  if (content.some(box => ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
      box.x < pageBox.x || box.x + box.width > pageBox.x + pageBox.width)) return [];
  // These are full actual native/content boxes. Protect direct extra page children again
  // during slot qualification; do not infer spare space from text fragment density.
  const left = Math.min(...content.map(box => box.x));
  const right = Math.max(...content.map(box => box.x + box.width));
  const x = Math.max(outerBox.x, mainBox.x);
  const end = Math.min(outerBox.x + outerBox.width, mainBox.x + mainBox.width);
  const y = Math.max(outerBox.y, mainBox.y, pageBox.y, header.y + header.height);
  const bottom = Math.min(outerBox.y + outerBox.height, mainBox.y + mainBox.height, pageBox.y + pageBox.height);
  if (![x,end,y,bottom,left,right].every(Number.isFinite) || bottom <= y) return [];
  const regions = [{ x: right, y, width: end - right, height: bottom - y },
    { x, y, width: left - x, height: bottom - y }];
  const result: CompactRegion[] = [];
  for (const box of regions) {
    if (box.width <= 0) continue;
    const available = clippedRegion(box, outer, view);
    if (available) {
      // Prefer a fully measured top band that does not change when removing the
      // ordinary bottom launcher expands the same scrollport. The complete slot
      // is still checked against every actual protected rectangle and painted hit.
      // Keep the full gutter as a separate alternative if this band cannot fit.
      if (available.height > topBandHeight) {
        result.push({ ...source, available: { ...available, height: topBandHeight }, kind: "detached-gutter" });
      }
      result.push({ ...source, available, kind: "detached-gutter" });
    }
  }
  return result;
}

type SlotResult =
  | { kind: "placed"; geometry: AmbientAvatarGeometry }
  | { kind: "no-fit" }
  | { kind: "unqualified" };

/** Measure a conservative unused titlebar slot, never an assumed lower-right corner. The
 * workspace and its safe-area padded root must be the actual current DOM ancestors. All
 * geometry stays local; unknown viewport/paint/measurement leaves the existing launcher. */
export function measureAmbientIdleAvatar(anchor: HTMLElement, portalHost: HTMLElement | null,
  readCheckedLandscapeMenu?: () => HTMLElement | null, readCheckedEmptyOwner?: () => object | null): AmbientAvatarGeometry | null {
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

  // A competing dialog ordinarily revokes the avatar. The sole exception is continued
  // paint alongside the exact current Workspace nonmodal navigation owner. It must remain
  // a full physical obstacle and cannot authorize a new or repositioned avatar.
  let checkedMenu: HTMLElement | undefined;
  let checkedMenuBox: VoicePlacementRect | undefined;
  for (const modal of doc.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]')) {
    const measured = visibleRect(modal, view);
    if (!measured) continue;
    if (checkedMenu || !portalHost?.isConnected || !readCheckedLandscapeMenu ||
        modal.getAttribute("role") !== "dialog" ||
        (modal.hasAttribute("aria-modal") && modal.getAttribute("aria-modal") !== "false") ||
        modal.getAttribute("data-testid") !== "landscape-workspace-menu" || modal.getAttribute("data-state") !== "open" ||
        modal.closest("[hidden],[inert],[aria-hidden=true]") ||
        ![measured.x, measured.y, measured.width, measured.height].every(Number.isFinite)) return null;
    try { if (readCheckedLandscapeMenu() !== modal) return null; } catch { return null; }
    checkedMenu = modal;
    checkedMenuBox = measured;
  }
  const selection = doc.getSelection();
  if (selection && selection.rangeCount > 8) return null;

  function slot(available: VoicePlacementRect, region: HTMLElement, compact: CompactRegion | null,
    slotClearance = clearance!): SlotResult {
    const protectedRects: Record<VoicePlacementProtectedRole, VoicePlacementRect[]> = {
      header: [], composer: [], approval: [], nav: [], caret: [], selection: [], prose: [], notice: [],
      editorControls: [], focus: [], stop: [], modal: [], transcript: []
    };
    const add = (role: VoicePlacementProtectedRole, box: VoicePlacementRect | null) => {
      if (!box || !intersects(box, available)) return;
      // Retain the intersection (including a zero-width caret or touching edge) rather than
      // invalidate an otherwise identical slot for unrelated geometry elsewhere.
      const x = Math.max(box.x, available.x), y = Math.max(box.y, available.y);
      protectedRects[role].push({ x, y, width: Math.min(box.x + box.width, available.x + available.width) - x,
        height: Math.min(box.y + box.height, available.y + available.height) - y });
    };
    const collect = (role: VoicePlacementProtectedRole, selector: string, within: ParentNode = workspace!,
      exactStructuralContainer?: HTMLElement) => {
      for (const element of within.querySelectorAll(selector)) {
        if (element === exactStructuralContainer || portalHost?.contains(element)) continue;
        add(role, visibleRect(element, view!));
      }
    };
    const isControl = (element: Element, container: HTMLElement) => {
      const control = element.closest(controlSelector);
      return !!control && control !== container && container.contains(control);
    };
    const collectText = (container: HTMLElement, role: VoicePlacementProtectedRole): boolean => {
      const walker = doc.createTreeWalker(container, 4); // NodeFilter.SHOW_TEXT
      let node = walker.nextNode(), count = 0;
      while (node) {
        // The titlebar and the compact metadata row are bounded chrome, not manuscript text.
        if (++count > 256) return false;
        const parent = node.parentElement;
        if (parent && !isControl(parent, container) && node.textContent?.trim() && visibleRect(parent, view!)) {
          // A Range measures laid-out text, including glyphs beyond the native
          // truncation clip. Only the dedicated top-line rail may use this stronger
          // physical bound, and only for a direct, plain heading/summary text leaf.
          // Protect the entire existing border box (a conservative superset of its
          // own overflow-hidden client clip and ellipsis). Unknown clipping geometry
          // retains the original raw fragments; never discard an actual obstacle.
          const bounds = visibleRect(parent, view!);
          const style = view!.getComputedStyle(parent);
          const checkedTruncation = region !== header && !compact && container === header &&
            (parent.tagName === "H1" || parent.tagName === "P") && parent.childNodes.length === 1 &&
            style.overflowX === "hidden" && style.overflowY === "hidden" &&
            style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap" &&
            bounds && clippedRegion(bounds, parent, view!);
          if (checkedTruncation) {
            add(role, bounds);
          } else {
            const range = doc.createRange();
            range.selectNodeContents(node);
            for (const fragment of range.getClientRects()) add(role, rect(fragment));
          }
        }
        node = walker.nextNode();
      }
      return true;
    };
    collect("header", controlSelector, header!);
    if (!collectText(header!, "header")) return { kind: "unqualified" };
    if (checkedMenuBox && checkedMenu) {
      add("modal", checkedMenuBox);
      collect("modal", controlSelector, checkedMenu);
    }
    collect("composer", ".chat-sheet-composer");
    collect("approval", '[data-testid="agent-approval"]');
    collect("nav", 'nav[aria-label="Workspace actions"],[data-testid="chapter-rail"]');
    if (compact) {
      // Only permit this precise pre-title chrome region. Every actual editable/reading
      // surface remains protected, including the full title input and inner manuscript clip.
      add("editorControls", visibleRect(compact.title, view!));
      add("prose", visibleRect(compact.body, view!));
      add("prose", visibleRect(compact.inner, view!));
      add("prose", visibleRect(compact.text, view!));
      if (compact.kind === "detached-gutter") {
        // The entire metadata row and every additional actual page child is protected.
        // No prose, editable whitespace, illustration, or active control is a gutter.
        for (const child of compact.page.children) add("editorControls", visibleRect(child, view!));
        add("header", headerRect);
      } else if (!collectText(compact.region, "editorControls")) return { kind: "unqualified" };
      // The fixed portal must not cover even a corner of an actual document-level control.
      // Five point hits alone cannot establish complete non-overlap. The collector retains
      // the existing exact portal exclusion, intersection and bounded deduplication.
      collect("editorControls", controlSelector, doc);
      // An additional presentation inserted above the title is never assumed blank.
      for (const child of compact.page.children) {
        if (child === compact.title) break;
        if (child !== compact.region) add("editorControls", visibleRect(child, view!));
      }
    } else {
      collect("prose", "main");
      // A known header rail slot must protect even a tiny document-level foreign
      // control that does not intersect the center or cardinal hit samples.
      if (region !== header) {
        // Workspace uses a programmatically focusable native header as the route
        // focus fallback. Its whole structural box is not an interactive target;
        // the exact current header descendants and actual focus remain protected.
        // Do not exempt any other tabindex node or an actionable header.
        const structuralHeader = header!.tagName === "HEADER" && header!.getAttribute("tabindex") === "-1" &&
          !header!.matches("[role],[contenteditable],[aria-label],[aria-labelledby],[aria-haspopup],[aria-expanded],[aria-pressed],[aria-disabled],[aria-controls],[href],[onclick]")
          ? header! : undefined;
        collect("editorControls", controlSelector, doc, structuralHeader);
      }
    }
    collect("notice", '[role="alert"],[role="status"]', doc);
    collect("editorControls", `main :is(${controlSelector})`);
    collect("stop", '[data-testid="chat-stop"],[data-testid="hands-free-stop"],[data-testid="hands-free-stop-turn"]');
    collect("transcript", '[data-testid="chat-panel"]');
    const focus = doc.activeElement;
    if (focus && focus !== doc.body && focus !== doc.documentElement && focus !== root && focus !== workspace &&
        !portalHost?.contains(focus)) add("focus", visibleRect(focus, view!));
    if (selection) {
      for (let index = 0; index < selection.rangeCount; index++) {
        for (const fragment of selection.getRangeAt(index).getClientRects()) {
          add(selection.isCollapsed ? "caret" : "selection", rect(fragment));
        }
      }
    }
    // Deduplicate exact rectangles; never drop an obstacle to force a fit.
    for (const role of roles) {
      protectedRects[role] = [...new Map(protectedRects[role].map((box) => [JSON.stringify(box), box])).values()];
    }
    if (roles.reduce((count, role) => count + protectedRects[role].length, 0) > 32) return { kind: "unqualified" };
    const avatar = { x: 0, y: 0, width: target!, height: target! };
    const visualViewport = { x: 0, y: 0, width: viewport!.width, height: viewport!.height };
    const safeInsets = { top: top!, right: right!, bottom: bottom!, left: left! };
    const measurement = {
      available, visualViewport, safeInsets, protectedRects, overlay: { width: target!, height: target! },
      layout: { content: avatar, avatar, statuses: [], stops: [] }, clearance: slotClearance, preferredCorner: "top-right" as const
    };
    const placement = placeFloatingVoiceAvatar(measurement);
    if (placement.kind !== "placed") return placement.reason === "protected-space" || placement.reason === "insufficient-space"
      ? { kind: "no-fit" } : { kind: "unqualified" };
    // The exact proposed slot must hit real background, never foreign controls or prose.
    // Preserve the established titlebar samples; require the full cardinal-edge samples
    // when using the compact metadata whitespace, as well as the post-paint full44 gate.
    const box = placement.rect, cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const samples = compact || region !== header ? [[cx, cy], [box.x + 2, cy], [box.x + box.width - 2, cy],
      [cx, box.y + 2], [cx, box.y + box.height - 2]] as const : points(box);
    let obstructed = false;
    for (const [x, y] of samples) {
      let hit = doc.elementFromPoint(x, y);
      if (!hit) return { kind: "unqualified" };
      if (portalHost?.contains(hit)) {
        if (!compact && region === header) continue; // Preserve the legacy titlebar remeasurement contract.
        // A painted portal can otherwise conceal a newly inserted underlying control.
        // Recheck the real background beneath it, not the old avatar itself.
        if (typeof doc.elementsFromPoint !== "function") return { kind: "unqualified" };
        hit = doc.elementsFromPoint(x, y).find(element => !portalHost.contains(element)) ?? null;
        if (!hit) return { kind: "unqualified" };
      }
      const background = compact?.kind === "detached-gutter"
        ? (hit === compact.page || hit === compact.outer ||
          (compact.outer.contains(hit) && hit.contains(compact.page))) && !hit.matches(controlSelector)
        : compact ? hit === compact.page ||
          (region.contains(hit) && (hit === region || hit.tagName === "DIV" || hit.tagName === "SPAN") && !isControl(hit, region))
          : region !== header ? hit === region || (region.contains(hit) && !hit.matches(controlSelector))
          : header!.contains(hit) && (hit === header || hit.tagName === "DIV" || hit.tagName === "SPAN") && !isControl(hit, header!);
      if (!background) obstructed = true;
    }
    if (obstructed) return { kind: "no-fit" };
    const geometry: AmbientAvatarGeometry = { header: header!, region,
      regionKind: compact?.kind ?? "header",
      sourceNodes: compact?.sourceNodes ?? [header!], ...(checkedMenu ? { checkedMenu } : {}), portalTarget: doc.body, placement,
      signature: compact ? JSON.stringify({ region: compact.kind, measurement }) : JSON.stringify(measurement) };
    if (checkedMenu && checkedMenuBox) {
      // Protect the full drawer, including its edge just outside this candidate region.
      // Only the existing physical portal may remain, with exact measured placement and real hits.
      const expanded = { x: checkedMenuBox.x - slotClearance, y: checkedMenuBox.y - slotClearance,
        width: checkedMenuBox.width + 2 * slotClearance, height: checkedMenuBox.height + 2 * slotClearance };
      if (intersects(box, expanded) || !portalHost || !verifyAmbientIdleAvatarPaint(portalHost, geometry)) return { kind: "no-fit" };
    }
    return { kind: "placed", geometry };
  }

  // A real Workspace voice rail expresses the current top-line design. Never fall
  // back to a distant manuscript slot when that rail is present but cannot fit.
  const rails = header.querySelectorAll<HTMLElement>('[data-testid="workspace-voice-rail"]');
  if (rails.length > 0) {
    if (rails.length !== 1) return null;
    const rail = rails[0]!;
    const targetHost = only<HTMLElement>(rail, '[data-testid="workspace-dictation-target"]');
    const avatarSlot = only<HTMLElement>(rail, '[data-testid="workspace-ambient-avatar-slot"]');
    const mic = targetHost && only<HTMLButtonElement>(targetHost, 'button');
    // The actual saved-empty route has no manuscript mic. Admit it only from the exact
    // owner callback, real reserved rail, real Add control and no rendered manuscript.
    // This is not a missing-mic waiver on any nonempty or unchecked Workspace.
    if (!mic && targetHost && avatarSlot && readCheckedEmptyOwner && !checkedMenu) {
      const receipt = readCheckedEmptyOwner();
      const card = only<HTMLElement>(workspace, ".workspace-empty-book");
      const add = card && only<HTMLButtonElement>(card, 'button[data-testid="workspace-empty-add-chapter"]');
      if (!receipt || !card?.isConnected || !add?.isConnected || add.disabled || add.matches(":disabled") ||
          add.type !== "button" || add.tabIndex < 0 || targetHost.parentElement !== rail || avatarSlot.parentElement !== rail ||
          targetHost.childNodes.length !== 0 || target !== 44 ||
          workspace.querySelector('[data-testid="manuscript-text"],.manuscript-page,.cm-editor')) return null;
      const blank = visibleRect(targetHost, view), slotBox = visibleRect(avatarSlot, view);
      const margin = px(rootStyle.getPropertyValue("--space-2"));
      if (!blank || !slotBox || blank.width !== 44 || blank.height !== 44 || margin === null || margin < 8 ||
          JSON.stringify(clippedRegion(blank, targetHost, view)) !== JSON.stringify(blank) ||
          JSON.stringify(clippedRegion(slotBox, avatarSlot, view)) !== JSON.stringify(slotBox)) return null;
      // The old row may clip Add before the avatar paints. Only retain suppression when
      // the same real native Add target is fully exposed after the row leaves flow.
      if (anchor.hidden && !checkedAmbientExposedTarget(add)) return null;
      const result = slot(slotBox, avatarSlot, null);
      if (result.kind !== "placed") return null;
      const box = result.geometry.placement.rect;
      if (box.x - (blank.x + blank.width) < margin || box.x - (blank.x + blank.width) > margin + 1 ||
          Math.abs(box.y + box.height / 2 - (blank.y + blank.height / 2)) > 0.5 ||
          readCheckedEmptyOwner() !== receipt) return null;
      return { ...result.geometry, sourceNodes: [header, rail, targetHost, avatarSlot, card, add],
        checkedEmpty: { receipt, read: readCheckedEmptyOwner, anchor, add } };
    }
    if (!targetHost || !avatarSlot || !mic || targetHost.parentElement !== rail || avatarSlot.parentElement !== rail ||
        mic.parentElement !== targetHost || !["Start dictation", "Stop dictation", "Stop transcription"].includes(mic.getAttribute("aria-label") ?? "")) return null;
    const micBox = checkedAmbientExposedTarget(mic);
    const slotBox = visibleRect(avatarSlot, view);
    const margin = px(rootStyle.getPropertyValue("--space-2"));
    if (!micBox || !slotBox || margin === null || margin < 8) return null;
    const clipped = clippedRegion(slotBox, avatarSlot, view);
    if (!clipped || JSON.stringify(clipped) !== JSON.stringify(slotBox)) return null;
    const result = slot(slotBox, avatarSlot, null);
    if (result.kind !== "placed") return null;
    const box = result.geometry.placement.rect;
    if (box.x - (micBox.x + micBox.width) < margin || box.x - (micBox.x + micBox.width) > margin + 1 ||
        Math.abs(box.y + box.height / 2 - (micBox.y + micBox.height / 2)) > 0.5) return null;
    return { ...result.geometry, sourceNodes: [header, rail, targetHost, mic, avatarSlot] };
  }
  const primary = slot(headerRect, header, null);
  // Never license another placement from unknown titlebar/native geometry.
  if (primary.kind === "unqualified") return null;
  // Match the actual shipped short-landscape navigation branch. Only this deliberate
  // detached-placement search may extend past 700px; the old compact fallback is unchanged.
  const shortLandscape = viewport.width >= 480 && viewport.width <= 999 &&
    viewport.height <= 480 && viewport.width > viewport.height &&
    typeof view.matchMedia === "function" &&
    view.matchMedia("(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)").matches;
  const launcher = shortLandscape ? only<HTMLButtonElement>(header, 'button[data-testid="mobile-workspace-menu"]') : null;
  const detachedClearance = px(rootStyle.getPropertyValue("--space-2"));
  let detachedSource: ManuscriptRegion | null = null;
  if (shortLandscape && launcher?.isConnected && launcher.getAttribute("aria-haspopup") === "dialog" &&
      checkedAmbientExposedTarget(launcher) && detachedClearance !== null && detachedClearance >= 8) {
    detachedSource = manuscriptRegion(workspace, header);
    if (detachedSource) {
      detachedSource = { ...detachedSource, sourceNodes: [...detachedSource.sourceNodes, launcher] };
      const margin = Math.max(clearance, detachedClearance);
      const pretitle = compactRegion(workspace, header, view, true, detachedSource);
      const alternatives = [...(pretitle ? [pretitle] : []), ...detachedGutters(detachedSource, headerRect, view, target + 2 * margin)];
      for (const detached of alternatives) {
        const result = slot(detached.available, detached.kind === "detached-gutter" ? detached.outer : detached.region, detached, margin);
        if (result.kind === "placed" && result.geometry.placement.rect.y >= headerRect.y + headerRect.height + margin) {
          return result.geometry;
        }
      }
    }
  }
  // A safe header fallback remains reachable, but is not detached-FAB visual evidence.
  // Observe the actual inspected manuscript nodes even when neither detached candidate fits.
  if (primary.kind === "placed") return detachedSource
    ? { ...primary.geometry, sourceNodes: detachedSource.sourceNodes }
    : primary.geometry;
  // Preserve the existing compact safety fallback when a wider detached fit is impossible.
  const secondary = compactRegion(workspace, header, view);
  if (!secondary) return null;
  const result = slot(secondary.available, secondary.region, secondary);
  return result.kind === "placed" ? result.geometry : null;
}

/** After the actual avatar has mounted, qualify its current painted shape and center/cardinal
 * hit targets. No CSS-token or preflight-only claim can suppress the ordinary launcher. */
export function verifyAmbientIdleAvatarPaint(host: HTMLElement, geometry: AmbientAvatarGeometry): HTMLButtonElement | null {
  const button = host.querySelector<HTMLButtonElement>('[data-testid="floating-voice-avatar-open"]');
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  if (!button || !view || !host.isConnected || !geometry.header.isConnected || !geometry.region.isConnected ||
      geometry.sourceNodes.some(node => !node.isConnected)) return null;
  const checkedEmpty = geometry.checkedEmpty;
  if (checkedEmpty) {
    try {
      if (checkedEmpty.read() !== checkedEmpty.receipt || !checkedEmpty.anchor.isConnected ||
          (checkedEmpty.anchor.hidden && !checkedAmbientExposedTarget(checkedEmpty.add))) return null;
    } catch { return null; }
  }
  const actual = checkedAmbientExposedTarget(button);
  const wanted = geometry.placement.rect;
  if (!actual || Math.abs(actual.x - wanted.x) > 0.5 || Math.abs(actual.y - wanted.y) > 0.5 ||
      Math.abs(actual.width - wanted.width) > 0.5 || Math.abs(actual.height - wanted.height) > 0.5) return null;
  return button;
}
