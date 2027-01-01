import type { AmbientConversationTargetRole } from "./ambient-conversation-placement";
import { checkedAmbientExposedTarget } from "./ambient-idle-more";

type PaneRole = Exclude<AmbientConversationTargetRole, "move" | "details">;
type Safety = "idle" | "protected" | "unknown";
type Rect = Readonly<{ x: number; y: number; width: number; height: number }>;
interface Target { readonly role: PaneRole; readonly element: HTMLElement }
interface Option { readonly name: string; readonly element: HTMLElement; readonly exposed: boolean }

export interface CompactDedicatedPaneInput {
  readonly owner: object;
  readonly claim: object;
  readonly geometryVisit: object;
  readonly readCurrent: () => { readonly owner: object; readonly claim: object; readonly geometryVisit: object; readonly anchor: HTMLElement } | null;
  readonly anchor: HTMLElement;
  readonly pane: HTMLElement;
  readonly safety: Safety;
  readonly required: readonly PaneRole[];
  readonly targets: readonly Target[];
}

export interface CompactDedicatedPaneReceipt {
  readonly owner: object;
  readonly claim: object;
  readonly geometryVisit: object;
  readonly anchor: HTMLElement;
  readonly pane: HTMLElement;
  readonly transcript: HTMLElement;
  readonly log: HTMLElement;
  readonly details: HTMLElement | null;
  readonly targets: readonly Target[];
  readonly options: readonly Option[];
  readonly signature: string;
  readonly dispatchAllowed: false;
}

const ROLES = new Set<PaneRole>(["status", "alert", "close", "composer", "send", "menu-toggle", "reading-toggle",
  "listening-start", "listening-stop", "turn-stop", "reading-stop", "retry-listening-stop", "retry-turn-stop",
  "pending-listening-stop", "pending-turn-stop", "collapse-blocked"]);
const BUTTONS = new Set<PaneRole>(["close", "send", "menu-toggle", "reading-toggle", "listening-start", "listening-stop",
  "turn-stop", "reading-stop", "retry-listening-stop", "retry-turn-stop"]);
const SAFETY = new Set<PaneRole>(["listening-stop", "turn-stop", "reading-stop", "retry-listening-stop", "retry-turn-stop",
  "pending-listening-stop", "pending-turn-stop"]);
const OPTIONS = new Set(["where", "where_am_i", "read_aloud", "keep_going", "next_chapter", "undo", "reading-speed", "reading-voice"]);
const CONTROLS = 'button,a[href],input,select,textarea,[role="button"],[role="menuitem"],[role="tab"],[tabindex],[contenteditable=true]';
const HIDDEN = '[hidden],[inert],[aria-hidden="true"]';
const CLIP = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
const minted = new WeakSet<object>();
const opaque = (v: unknown): v is object => typeof v === "object" && v !== null;
const positive = (v: number) => Number.isFinite(v) && v > 0;
const px = (v: string): number | null => /^\d+(?:\.\d+)?px$/.test(v.trim()) ? Number.parseFloat(v) : null;
const bounds = (element: HTMLElement): Rect | null => {
  const r = element.getBoundingClientRect();
  return element.isConnected && element.getClientRects().length > 0 && [r.x, r.y].every(Number.isFinite) &&
    positive(r.width) && positive(r.height) ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
};
const contains = (a: Rect, b: Rect) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width &&
  a.y < b.y + b.height && b.y < a.y + a.height;
const control = (element: HTMLElement) => element.matches(CONTROLS);

function untransformed(style: CSSStyleDeclaration): boolean {
  return ![style.transform, style.translate, style.rotate, style.scale, style.clipPath, style.maskImage].some(v => v && v !== "none");
}
function visibleStyle(element: HTMLElement, view: Window): boolean {
  const s = view.getComputedStyle(element);
  return s.display !== "none" && s.visibility === "visible" && (!s.opacity || Number(s.opacity) === 1) && untransformed(s);
}
function clientBox(element: HTMLElement, r: Rect): Rect | null {
  const client = { x: r.x + element.clientLeft, y: r.y + element.clientTop, width: element.clientWidth, height: element.clientHeight };
  return [client.x, client.y].every(Number.isFinite) && positive(client.width) && positive(client.height) && contains(r, client) ? client : null;
}
function fullyClipped(element: HTMLElement, r: Rect, safe: Rect, view: Window): boolean {
  if (!contains(safe, r) || element.closest(HIDDEN)) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (!visibleStyle(node, view)) return false;
    const s = view.getComputedStyle(node), x = s.overflowX || s.overflow, y = s.overflowY || s.overflow;
    if ((x !== "visible" && !CLIP.has(x)) || (y !== "visible" && !CLIP.has(y))) return false;
    if (node === element || (!CLIP.has(x) && !CLIP.has(y))) continue;
    const outer = bounds(node), client = outer && clientBox(node, outer);
    if (!client || (CLIP.has(x) && (r.x < client.x || r.x + r.width > client.x + client.width)) ||
        (CLIP.has(y) && (r.y < client.y || r.y + r.height > client.y + client.height))) return false;
  }
  return true;
}
function hits(element: HTMLElement, r: Rect): boolean {
  for (const x of [.25, .5, .75]) for (const y of [.25, .5, .75]) {
    const hit = element.ownerDocument.elementFromPoint(r.x + r.width * x, r.y + r.height * y);
    if (!hit || !element.contains(hit)) return false;
  }
  return true;
}
function edgeHits(element: HTMLElement, r: Rect): boolean {
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  const dx = Math.min(2, r.width / 4), dy = Math.min(2, r.height / 4);
  return [[r.x + dx, cy], [r.x + r.width - dx, cy], [cx, r.y + dy], [cx, r.y + r.height - dy]].every(([x, y]) => {
    if (x === undefined || y === undefined) return false;
    const hit = element.ownerDocument.elementFromPoint(x, y);
    return !!hit && element.contains(hit);
  });
}
function interactive(element: HTMLElement, r: Rect, safe: Rect, view: Window): boolean {
  return r.width >= 44 && r.height >= 44 && Number.isFinite(element.tabIndex) && element.tabIndex >= 0 &&
    !element.matches(":disabled") && !element.closest('[aria-disabled="true"],fieldset[disabled]') &&
    view.getComputedStyle(element).pointerEvents === "auto" && fullyClipped(element, r, safe, view) && hits(element, r) && edgeHits(element, r);
}
function current(input: CompactDedicatedPaneInput): boolean {
  const live = input.readCurrent();
  return opaque(input.owner) && opaque(input.claim) && opaque(input.geometryVisit) && !!live &&
    live.owner === input.owner && live.claim === input.claim && live.geometryVisit === input.geometryVisit && live.anchor === input.anchor;
}
function optionReachable(element: HTMLElement, r: Rect, transcript: HTMLElement, client: Rect, view: Window): boolean {
  if (r.width < 44 || r.height < 44 || r.x < client.x || r.x + r.width > client.x + client.width ||
      element.tabIndex < 0 || !Number.isFinite(element.tabIndex) || element.matches(":disabled") ||
      element.closest(HIDDEN + ',[aria-disabled="true"],fieldset[disabled]')) return false;
  const ownStyle = view.getComputedStyle(element);
  if (ownStyle.pointerEvents !== "auto" || !ownStyle.display || !ownStyle.opacity ||
      !Number.isFinite(Number(ownStyle.opacity)) || Number(ownStyle.opacity) !== 1) return false;
  for (let node: HTMLElement | null = element; node && node !== transcript; node = node.parentElement) {
    const s = view.getComputedStyle(node);
    if (!visibleStyle(node, view) || !["static", "relative"].includes(s.position) ||
        (node !== element && ((s.overflowX || s.overflow) !== "visible" || (s.overflowY || s.overflow) !== "visible"))) return false;
  }
  const top = r.y - client.y + transcript.scrollTop, bottom = top + r.height, max = transcript.scrollHeight - client.height;
  return Number.isFinite(top) && top >= 0 && bottom <= transcript.scrollHeight &&
    Math.max(0, bottom - client.height) <= Math.min(top, max);
}

/** Dedicated-only current DOM receipt. This never chooses a mode, opens a view,
 * moves focus, dispatches a request, or certifies a trusted user event.
 * The aria-modal attribute is declaration only; an actual presenter must
 * separately prove background inertness, focus containment and restoration. */
export function measureCompactDedicatedPane(input: CompactDedicatedPaneInput): CompactDedicatedPaneReceipt | null {
  try {
    if (!input || !current(input) || !["idle", "protected", "unknown"].includes(input.safety) ||
        !Array.isArray(input.required) || !Array.isArray(input.targets) ||
        input.required.length < 4 || input.required.length > ROLES.size || input.targets.length !== input.required.length) return null;
    const { pane, anchor } = input, doc = pane.ownerDocument, view = doc.defaultView, root = doc.getElementById("root");
    const viewport = view?.visualViewport;
    if (!view || !root || !anchor.isConnected || anchor.ownerDocument !== doc || !root.contains(anchor) ||
        !pane.isConnected || !doc.body.contains(pane) || root.contains(pane) ||
        !(pane.getAttribute("role") === "dialog" || (pane instanceof view.HTMLDialogElement && pane.getAttribute("role") === null)) ||
        pane.getAttribute("aria-modal") !== "true" || !pane.matches('[data-testid="compact-conversation-pane"]') ||
        doc.querySelectorAll('[data-testid="compact-conversation-pane"]').length !== 1 ||
        !viewport || viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
        !positive(viewport.width) || !positive(viewport.height)) return null;
    const rs = view.getComputedStyle(root), left = px(rs.paddingLeft), right = px(rs.paddingRight), top = px(rs.paddingTop), bottom = px(rs.paddingBottom);
    if (left === null || right === null || top === null || bottom === null) return null;
    const safe = { x: left, y: top, width: viewport.width - left - right, height: viewport.height - top - bottom };
    const paneRect = bounds(pane);
    if (!positive(safe.width) || !positive(safe.height) || !paneRect || !fullyClipped(pane, paneRect, safe, view) || !hits(pane, paneRect)) return null;
    for (const other of doc.querySelectorAll<HTMLElement>('dialog[open],[role="dialog"],[role="alertdialog"]')) {
      if (other !== pane && bounds(other) && !other.closest(HIDDEN)) return null;
    }
    const required = new Set(input.required);
    if (required.size !== input.required.length || [...required].some(role => !ROLES.has(role)) ||
        !(["status", "composer", "menu-toggle"] as const).every(role => required.has(role))) return null;
    const safetyRoles = [...required].filter(role => SAFETY.has(role));
    if (input.safety === "idle" ? !required.has("close") || required.has("collapse-blocked") || safetyRoles.length > 0 :
        required.has("close") || !required.has("collapse-blocked") ||
        (input.safety === "protected" ? safetyRoles.length < 1 : !required.has("alert"))) return null;
    const transcripts = pane.querySelectorAll<HTMLElement>('[data-testid="compact-conversation-transcript"]');
    const transcript = transcripts[0], tr = transcript && bounds(transcript);
    if (transcripts.length !== 1 || !transcript || transcript.parentElement !== pane || !tr ||
        !fullyClipped(transcript, tr, safe, view) || !contains(paneRect, tr)) return null;
    const logs = transcript.querySelectorAll<HTMLElement>('[data-testid="floating-voice-conversation-messages"][role="log"]'), log = logs[0];
    if (logs.length !== 1 || !log || log.parentElement !== transcript || log.closest(HIDDEN) ||
        log.getAttribute("aria-live") !== "polite" || !visibleStyle(log, view)) return null;
    const style = view.getComputedStyle(transcript), client = clientBox(transcript, tr);
    const messages = transcript.querySelectorAll<HTMLElement>('[data-testid="floating-voice-human-message"],[data-testid="floating-voice-assistant-message"]');
    if ([...messages].some(message => !log.contains(message) || !message.textContent?.trim())) return null;
    const populated = messages.length > 0;
    if (!client || client.height < (populated ? 64 : 48) || !hits(transcript, client) || !edgeHits(transcript, client) ||
        !["auto", "scroll"].includes(style.overflowY || style.overflow) ||
        !["static", "relative"].includes(style.position) || transcript.scrollLeft !== 0 ||
        !Number.isFinite(transcript.scrollTop) || !Number.isFinite(transcript.scrollHeight) ||
        transcript.scrollHeight < client.height || transcript.scrollTop < 0 || transcript.scrollTop > transcript.scrollHeight - client.height) return null;

    const tagged = pane.querySelectorAll<HTMLElement>("[data-compact-conversation-target]");
    if (tagged.length !== required.size) return null;
    const targets: Target[] = [], rects: Rect[] = [], seenRoles = new Set<PaneRole>(), physical = new Set<HTMLElement>();
    for (const target of input.targets) {
      const { role, element } = target;
      if (!required.has(role) || seenRoles.has(role) || !(element instanceof view.HTMLElement) || physical.has(element) ||
          element === pane || !pane.contains(element) || element.getAttribute("data-compact-conversation-target") !== role ||
          ![...tagged].includes(element)) return null;
      const r = bounds(element);
      if (!r || !contains(paneRect, r) || !fullyClipped(element, r, safe, view) || overlaps(r, tr) ||
          rects.some(other => overlaps(other, r))) return null;
      if (BUTTONS.has(role)) {
        if (!(element instanceof view.HTMLButtonElement) || element.type !== "button" ||
            !checkedAmbientExposedTarget(element) || !interactive(element, r, safe, view)) return null;
      } else if (role === "composer") {
        if (!(element instanceof view.HTMLInputElement || element instanceof view.HTMLTextAreaElement) ||
            element.readOnly || (element instanceof view.HTMLInputElement && element.type !== "text") ||
            !interactive(element, r, safe, view)) return null;
      } else if (control(element) || element.tabIndex >= 0 || !element.textContent?.trim() || !hits(element, r)) return null;
      seenRoles.add(role); physical.add(element); rects.push(r); targets.push(Object.freeze({ role, element }));
    }
    const wrappers = transcript.querySelectorAll<HTMLElement>('[data-testid="compact-conversation-details"]'), details = wrappers[0] ?? null;
    if (wrappers.length > 1 || (details && (details.parentElement !== transcript || (details.hidden && !!bounds(details))))) return null;
    const menu = targets.find(t => t.role === "menu-toggle")?.element;
    if (!menu || !details || menu.getAttribute("aria-expanded") !== String(!details.hidden) ||
        !details.id || menu.getAttribute("aria-controls") !== details.id) return null;
    const options: Option[] = [], optionRects: Rect[] = [], names = new Set<string>();
    const controls = pane.querySelectorAll<HTMLElement>(CONTROLS);
    if (controls.length > 128) return null;
    for (const element of controls) {
      if (physical.has(element) || element === details || element === transcript) continue;
      if (element.matches(":disabled") && !element.hasAttribute("data-compact-conversation-option")) continue;
      if (details?.hidden && details.contains(element)) {
        if (bounds(element)) return null;
        continue;
      }
      const name = element.getAttribute("data-compact-conversation-option"), r = bounds(element);
      if (!details || details.hidden || !details.contains(element) || !name || !OPTIONS.has(name) || names.has(name) || !r ||
          (name === "reading-speed" ? !(element instanceof view.HTMLInputElement) || element.type !== "range" :
           name === "reading-voice" ? !(element instanceof view.HTMLSelectElement) :
           !(element instanceof view.HTMLButtonElement) || element.type !== "button") ||
          !optionReachable(element, r, transcript, client, view) || optionRects.some(other => overlaps(other, r))) return null;
      const exposed = contains(client, r);
      if (exposed && !interactive(element, r, safe, view)) return null;
      names.add(name); optionRects.push(r); options.push(Object.freeze({ name, element, exposed }));
    }
    if (!current(input)) return null;
    const signature = JSON.stringify({ safety: input.safety, safe, paneRect, tr, client, populated, detailsHidden: details.hidden, scrollTop: transcript.scrollTop,
      scrollHeight: transcript.scrollHeight, targets: targets.map((t, i) => [t.role, rects[i]]),
      options: options.map((o, i) => [o.name, o.exposed, optionRects[i]]) });
    const receipt: CompactDedicatedPaneReceipt = Object.freeze({ owner: input.owner, claim: input.claim, geometryVisit: input.geometryVisit,
      anchor, pane, transcript, log, details, targets: Object.freeze(targets), options: Object.freeze(options), signature, dispatchAllowed: false });
    minted.add(receipt);
    return receipt;
  } catch { return null; }
}

export function verifyCompactDedicatedPaneInteraction(input: CompactDedicatedPaneInput,
  receipt: CompactDedicatedPaneReceipt, target?: HTMLElement): boolean {
  if (!receipt || !minted.has(receipt)) return false;
  const currentReceipt = measureCompactDedicatedPane(input);
  if (!currentReceipt || currentReceipt.owner !== receipt.owner || currentReceipt.claim !== receipt.claim ||
      currentReceipt.geometryVisit !== receipt.geometryVisit ||
      currentReceipt.anchor !== receipt.anchor || currentReceipt.pane !== receipt.pane || currentReceipt.transcript !== receipt.transcript ||
      currentReceipt.log !== receipt.log || currentReceipt.details !== receipt.details || currentReceipt.signature !== receipt.signature ||
      currentReceipt.targets.length !== receipt.targets.length || currentReceipt.options.length !== receipt.options.length ||
      !currentReceipt.targets.every((t, i) => t.role === receipt.targets[i]?.role && t.element === receipt.targets[i]?.element) ||
      !currentReceipt.options.every((o, i) => o.name === receipt.options[i]?.name && o.element === receipt.options[i]?.element)) {
    minted.delete(receipt);
    return false;
  }
  return target === undefined || currentReceipt.targets.some(t => t.element === target && (BUTTONS.has(t.role) || t.role === "composer")) ||
    currentReceipt.options.some(o => o.element === target && o.exposed);
}

/** Recovery is not a new presentation receipt. It checks only an explicitly
 * allowed physical control on an already-open, retained native pane. The
 * caller supplies the exact current blocked-return route reader; no retired
 * registry claim is revived and no other control gains interaction authority. */
export type CompactDedicatedRecoveryControl = "menu-toggle" | "reading-speed" | "reading-voice" |
  "read_aloud" | "where_am_i" | "return" | "close";

export interface CompactDedicatedRecoveryInput {
  readonly route: object;
  readonly pane: HTMLDialogElement;
  readonly anchor: HTMLElement;
  readonly allowed: readonly CompactDedicatedRecoveryControl[];
  readonly readCurrent: () => object | null;
}

export function verifyCompactDedicatedRecoveryInteraction(input: CompactDedicatedRecoveryInput,
  target: HTMLElement, controlName: CompactDedicatedRecoveryControl): boolean {
  try {
    const { pane, anchor } = input, doc = pane.ownerDocument, view = doc.defaultView, root = doc.getElementById("root");
    const viewport = view?.visualViewport;
    if (!opaque(input.route) || input.readCurrent() !== input.route || !input.allowed.includes(controlName) ||
        !view || !(pane instanceof view.HTMLDialogElement) || !pane.open || !pane.matches(":modal") ||
        pane.getAttribute("role") !== null || pane.getAttribute("aria-modal") !== "true" ||
        !pane.matches('[data-testid="compact-conversation-pane"]') ||
        doc.querySelectorAll('[data-testid="compact-conversation-pane"]').length !== 1 ||
        !root || !anchor.isConnected || anchor.ownerDocument !== doc || !root.contains(anchor) ||
        !pane.isConnected || !doc.body.contains(pane) || root.contains(pane) ||
        !(target instanceof view.HTMLElement) || target.ownerDocument !== doc || !pane.contains(target) ||
        !viewport || viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
        !positive(viewport.width) || !positive(viewport.height)) return false;
    for (const other of doc.querySelectorAll<HTMLElement>('dialog[open],[role="dialog"],[role="alertdialog"]')) {
      if (other !== pane && bounds(other) && !other.closest(HIDDEN)) return false;
    }
    const attribute = controlName === "return" ? "data-compact-recovery-control" :
      controlName === "close" || controlName === "menu-toggle" ? "data-compact-conversation-target" : "data-compact-conversation-option";
    const candidates = pane.querySelectorAll<HTMLElement>(`[${attribute}="${controlName}"]`);
    if (candidates.length !== 1 || candidates[0] !== target) return false;
    if (attribute === "data-compact-conversation-option" || controlName === "menu-toggle") {
      const details = pane.querySelectorAll<HTMLElement>('[data-testid="compact-conversation-details"]');
      if (details.length !== 1 || !details[0] ||
          (controlName === "menu-toggle" ? !details[0].id || target.getAttribute("aria-controls") !== details[0].id ||
            target.getAttribute("aria-expanded") !== String(!details[0].hidden) : details[0].hidden || !details[0].contains(target))) return false;
    }
    if (controlName === "reading-speed" ? !(target instanceof view.HTMLInputElement) || target.type !== "range" :
        controlName === "reading-voice" ? !(target instanceof view.HTMLSelectElement) :
        !(target instanceof view.HTMLButtonElement) || target.type !== "button" || !checkedAmbientExposedTarget(target)) return false;
    const rs = view.getComputedStyle(root), left = px(rs.paddingLeft), right = px(rs.paddingRight), top = px(rs.paddingTop), bottom = px(rs.paddingBottom);
    if (left === null || right === null || top === null || bottom === null) return false;
    const safe = { x: left, y: top, width: viewport.width - left - right, height: viewport.height - top - bottom };
    const paneRect = bounds(pane), targetRect = bounds(target);
    return positive(safe.width) && positive(safe.height) && !!paneRect && !!targetRect &&
      fullyClipped(pane, paneRect, safe, view) && contains(paneRect, targetRect) &&
      interactive(target, targetRect, safe, view) && input.readCurrent() === input.route &&
      pane.open && pane.matches(":modal") && target.isConnected && pane.contains(target) &&
      pane.querySelectorAll(`[${attribute}="${controlName}"]`).length === 1 &&
      pane.querySelector(`[${attribute}="${controlName}"]`) === target;
  } catch { return false; }
}
