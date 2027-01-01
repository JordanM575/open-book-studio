import { checkedAmbientExposedTarget } from "./ambient-idle-more";
import { checkedUltrashortCountText } from "./chapter-counts-header-fit";

const NAV_IDS = ["mobile-chapters", "mobile-search", "mobile-agent", "mobile-more"] as const;
const NAV_LABELS = ["Chapters", "Search", "Agent", "More"] as const;
const CLIPPING = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
const PROTECTED = 'button,input,select,textarea,a[href],[role="button"],[role="status"],[role="alert"],[aria-live="assertive"],h1,[role="dialog"],[role="alertdialog"],[data-testid="app-notice"],[data-testid="floating-voice-conversation-card"],[data-testid="ambient-floating-conversation-fallback"]';

/** The caller owns the immutable workspace/visit and the current trusted text.
 * This local, read-only geometry observation cannot authorize any action. */
export interface ProvisionalHeaderTrialOccurrence {
  readonly workspace: HTMLElement;
  readonly header: HTMLElement;
  readonly launcher: HTMLButtonElement;
  readonly nav: HTMLElement;
  readonly navTargets: readonly HTMLButtonElement[];
  readonly back: HTMLButtonElement;
  readonly mic: HTMLButtonElement;
  readonly avatar: HTMLButtonElement;
  readonly anchor: HTMLElement;
  readonly title: HTMLElement;
  readonly titleText: string;
  readonly count: HTMLParagraphElement;
  readonly countText: string;
  readonly aggregateText: string;
  readonly save: HTMLElement;
  readonly saveText: HTMLElement;
  readonly saveLabel: string;
  readonly saveTextValue: string;
}

function sole(root: ParentNode, selector: string, expected: Element) {
  const nodes = root.querySelectorAll(selector);
  return nodes.length === 1 && nodes[0] === expected;
}
function valid(box: DOMRect): boolean {
  return [box.left, box.top, box.right, box.bottom, box.width, box.height].every(Number.isFinite) &&
    box.width > 0 && box.height > 0;
}
function inside(a: DOMRect, b: DOMRect): boolean {
  return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
}
function overlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
/** Full client clip independently rejects unscaled/unknown transforms and
 * masks. The actual viewport/root safe rectangle is checked by the caller. */
function exposedRect(node: HTMLElement, box: DOMRect, hit: boolean, borderBox = false): boolean {
  const doc = node.ownerDocument, view = doc.defaultView;
  if (!view || !valid(box) || !node.isConnected) return false;
  let depth = 0;
  for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
    if (++depth > 64 || ancestor.matches('[hidden],[inert],[aria-hidden="true"]')) return false;
    const s = view.getComputedStyle(ancestor), opacity = Number(s.opacity);
    if (!Number.isFinite(opacity) || opacity <= 0 || s.display === "none" || s.visibility !== "visible" ||
        [s.transform, s.scale, s.rotate, s.translate, s.maskImage, s.clipPath].some(v => !!v && v !== "none")) return false;
    const ox = s.overflowX || s.overflow, oy = s.overflowY || s.overflow;
    if (![ox, oy].every(v => v === "visible" || CLIPPING.has(v))) return false;
    if (borderBox && ancestor === node) continue;
    const outer = ancestor.getBoundingClientRect(), left = outer.left + ancestor.clientLeft, top = outer.top + ancestor.clientTop;
    const w = ancestor.clientWidth, h = ancestor.clientHeight;
    if (![left, top, w, h].every(Number.isFinite) ||
        CLIPPING.has(ox) && (w <= 0 || box.left < left || box.right > left + w) ||
        CLIPPING.has(oy) && (h <= 0 || box.top < top || box.bottom > top + h)) return false;
  }
  if (!hit) return true;
  const dx = Math.min(1, box.width / 4), dy = Math.min(1, box.height / 4);
  return [box.top + dy, (box.top + box.bottom) / 2, box.bottom - dy].every(y =>
    [box.left + dx, (box.left + box.right) / 2, box.right - dx].every(x => {
      const target = doc.elementFromPoint(x, y);
      return !!target && node.contains(target);
    }));
}
function directTextRect(node: HTMLElement, expected: string, firstGlyph = false): DOMRect | null {
  if (!expected || node.childNodes.length !== 1 || node.firstChild?.nodeType !== 3 || node.textContent !== expected) return null;
  const range = node.ownerDocument.createRange();
  if (firstGlyph) {
    const first = /\S/u.exec(expected);
    if (!first) return null;
    range.setStart(node.firstChild, first.index);
    range.setEnd(node.firstChild, first.index + first[0].length);
  } else range.selectNodeContents(node);
  const boxes = range.getClientRects();
  return boxes.length === 1 && boxes[0] && valid(boxes[0]) ? boxes[0] : null;
}

/** Full title when it fits; only a positively proved ordinary ellipsis may
 * expose a readable first glyph instead. Never treat clipped unpainted text
 * or a title/Save collision as reachable. */
function checkedTitle(node: HTMLElement, expected: string, box: DOMRect): boolean {
  const full = directTextRect(node, expected), view = node.ownerDocument.defaultView;
  if (!view || !full || !exposedRect(node, box, false, true)) return false;
  if (inside(full, box)) return exposedRect(node, full, true);
  const s = view.getComputedStyle(node);
  const ellipsisClip = (value: string) => value === "hidden" || value === "clip";
  if (s.whiteSpace !== "nowrap" || s.textOverflow !== "ellipsis" || !ellipsisClip(s.overflowX || s.overflow) || !ellipsisClip(s.overflowY || s.overflow) ||
      full.left < box.left || full.top < box.top || full.bottom > box.bottom || full.right <= box.right) return false;
  const first = directTextRect(node, expected, true);
  return !!first && inside(first, box) && exposedRect(node, first, true);
}

/** Current physical header trial only. Do not use as route admission alone:
 * the Workspace still owns the exact opaque visit, safety reader, current
 * source, ordinary nav, former frame, and all five menu controls. */
export function checkedProvisionalHeaderTrial(o: ProvisionalHeaderTrialOccurrence): boolean {
  try {
    const { workspace, header, launcher, nav, navTargets, back, mic, avatar, anchor, title, count, save, saveText } = o;
    const doc = workspace.ownerDocument, view = doc.defaultView, viewport = view?.visualViewport;
    const root = doc.getElementById("root");
    const navStyle = view?.getComputedStyle(nav), collapse = navStyle?.getPropertyValue("white-space-collapse").trim();
    const collapsesWhitespace = !!navStyle && (collapse ? collapse === "collapse" : navStyle.whiteSpace === "normal" || navStyle.whiteSpace === "nowrap");
    if (!view || !viewport || !root || !root.contains(workspace) || !workspace.isConnected ||
        !sole(doc, "#root", root) || !sole(doc, '[data-testid="workspace-view"]', workspace) || !sole(workspace, ':scope > [data-testid="workspace-header"]', header) ||
        !sole(workspace, ':scope > nav[aria-label="Workspace actions"]', nav) ||
        !sole(header, 'button[data-testid="mobile-workspace-header-trial"]', launcher) ||
        launcher.getAttribute("aria-label") !== "Preview workspace menu" || launcher.getAttribute("aria-haspopup") !== "dialog" ||
        !sole(header, 'button[aria-label="Back to library"]', back) ||
        !sole(header, '[data-testid="workspace-dictation-target"] > button[aria-label="Start dictation"]', mic) ||
        !sole(workspace, '[data-testid="ambient-panel"]', anchor) ||
        !sole(doc, '[data-testid="ambient-idle-avatar-portal"] button[data-testid="floating-voice-avatar-open"]', avatar) ||
        !sole(header, "h1", title) || !sole(header, '[data-testid="workspace-chapter-counts-target"]', count) ||
        !sole(header, '[data-testid="save-status"]', save) || save.getAttribute("role") !== "status" ||
        save.getAttribute("aria-label") !== o.saveLabel || save.children.length !== 2 || save.lastElementChild !== saveText ||
        navTargets.length !== 4 || nav.children.length !== 4 || nav.querySelectorAll("button").length !== 4 ||
        !Array.from(nav.childNodes).every(node => navTargets.some(target => target === node) ||
          node.nodeType === 8 || node.nodeType === 3 && (node.textContent === "" ||
            collapsesWhitespace && /^[\t\n\f\r ]+$/u.test(node.textContent ?? ""))) ||
        !NAV_IDS.every((id, i) => {
          const node = navTargets[i];
          return !!node && nav.children[i] === node && sole(nav, `button[data-testid="${id}"]`, node) && node.parentElement === nav && node.textContent?.trim() === NAV_LABELS[i];
        }) ||
        viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
        ![view.innerWidth, view.innerHeight, viewport.width, viewport.height].every(Number.isFinite) ||
        view.innerWidth < 480 || view.innerWidth >= 700 || view.innerWidth <= view.innerHeight) return false;
    const group = count.parentElement, fallback = count.nextElementSibling;
    const meta = workspace.querySelector<HTMLElement>(".manuscript-meta");
    const portal = avatar.closest('[data-testid="ambient-idle-avatar-portal"]');
    if (!portal || !sole(doc, '[data-testid="ambient-idle-avatar-portal"]', portal) || !meta ||
        !sole(workspace, '.manuscript-meta[data-ultrashort-count-fit="qualified"]', meta) || !meta.classList.contains("manuscript-meta--counts-portaled") ||
        meta.getBoundingClientRect().height !== 0 || meta.clientHeight !== 0 ||
        meta.querySelector(".manuscript-replace-control,.manuscript-voice-inline-visible")) return false;
    if (!group || group.tagName !== "SECTION" || group.getAttribute("data-testid") !== "workspace-chapter-summary" ||
        group.getAttribute("aria-label") !== o.aggregateText || !group.classList.contains("workspace-ultrashort-counts-probe") ||
        group.children.length !== 2 || group.firstElementChild !== count || fallback?.getAttribute("data-testid") !== "workspace-chapter-summary-fallback" ||
        view.getComputedStyle(fallback).display !== "none" || fallback.getClientRects().length !== 0 ||
        !checkedUltrashortCountText(count, o.countText) ||
        workspace.querySelector('[data-testid="manuscript-chapter-counts"]')) return false;
    const slot = header.querySelectorAll<HTMLElement>('[data-testid="workspace-ambient-avatar-slot"]');
    if (slot.length !== 1 || !slot[0] || !anchor.hidden || anchor.getAttribute("data-ambient-presentation") !== "floating-avatar") return false;
    const ab = anchor.getBoundingClientRect();
    if (anchor.getClientRects().length !== 0 || ab.width !== 0 || ab.height !== 0 || anchor.clientWidth !== 0 || anchor.clientHeight !== 0) return false;
    const rs = view.getComputedStyle(root);
    const px = (v: string) => /^\d+(?:\.\d+)?px$/.test(v.trim()) ? Number.parseFloat(v) : NaN;
    const left = px(rs.paddingLeft), top = px(rs.paddingTop);
    const right = Math.min(view.innerWidth, viewport.width) - px(rs.paddingRight), bottom = Math.min(view.innerHeight, viewport.height) - px(rs.paddingBottom);
    if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return false;
    const safe = new DOMRect(left, top, right - left, bottom - top), h = header.getBoundingClientRect(), nb = nav.getBoundingClientRect();
    if (!valid(h) || h.height !== 56 || !inside(h, safe) || !valid(nb) || !inside(nb, safe) || !exposedRect(nav, nb, false, true) || overlap(h, nb)) return false;
    const buttons = [launcher, back, mic, avatar, ...navTargets];
    if (new Set(buttons).size !== buttons.length) return false;
    const boxes = buttons.map(button => checkedAmbientExposedTarget(button));
    if (boxes.some((b, i) => !b || !inside(b, i < 4 ? h : nb) || !exposedRect(buttons[i]!, b, true, true))) return false;
    const physical = boxes.filter((box): box is DOMRect => box !== null);
    if (physical.length !== buttons.length) return false;
    const [lb, bb, mb, av] = physical;
    if (!lb || !bb || !mb || !av || [lb, bb, mb, av].some(b => b.width !== 44 || b.height !== 44) ||
        !inside(av, slot[0].getBoundingClientRect()) || av.left - mb.right < 8 || av.left - mb.right > 9 || Math.abs(av.top - mb.top) > 0.5) return false;
    const tb = title.getBoundingClientRect(), cb = count.getBoundingClientRect(), sb = save.getBoundingClientRect();
    const saveRange = directTextRect(saveText, o.saveTextValue);
    if (![tb, cb, sb].every(b => valid(b) && inside(b, h)) || !checkedTitle(title, o.titleText, tb) ||
        !exposedRect(save, sb, false, true) || !saveRange || !inside(saveRange, sb) || !inside(saveRange, saveText.getBoundingClientRect()) ||
        !exposedRect(saveText, saveRange, true)) return false;
    const owned = [...buttons, title, count, save];
    const protectedBoxes = [...physical, tb, cb, sb];
    if (protectedBoxes.some((a, i) => protectedBoxes.slice(i + 1).some(b => overlap(a, b)))) return false;
    // Disjointness against every actual bounded native/portal obstacle, even an
    // untested tiny corner. Known owned descendants are covered by their box.
    const foreign = doc.querySelectorAll<HTMLElement>(PROTECTED);
    if (foreign.length > 256) return false;
    for (const node of foreign) {
      if (owned.some(current => current === node || current.contains(node)) || node.closest("[hidden]")) continue;
      const style = view.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || !node.getClientRects().length) continue;
      const box = node.getBoundingClientRect();
      if (!valid(box) || protectedBoxes.some(b => overlap(b, box))) return false;
    }
    return true;
  } catch { return false; }
}
