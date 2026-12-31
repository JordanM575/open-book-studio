import type { VoicePlacementCorner, VoicePlacementRect } from "./floating-voice-placement";
import { checkedAmbientExposedTarget } from "./ambient-idle-more";

/** A separate viewport-local bubble surface for the existing legacy Ambient controller.
 * This helper only measures DOM. It never opens a window, moves focus, sends, listens, stops,
 * creates a new owner or permits hiding the existing safety surface before actual paint. */
export type AmbientConversationTargetRole = "status" | "alert" | "close" | "move" | "composer" | "send" |
  "listening-start" | "listening-stop" | "turn-stop" | "reading-stop" | "retry-listening-stop" | "retry-turn-stop" |
  "pending-listening-stop" | "pending-turn-stop" | "details" | "collapse-blocked" | "menu-toggle" | "reading-toggle";

export interface AmbientConversationLayerInput {
  readonly owner: object;
  readonly layoutRevision: object;
  /** Actual explicit expanded-owner intent. Never create one for a collapsed/automatic state. */
  readonly expandedIntent: object;
  readonly allowInactiveProseOverlap?: boolean;
  /** Exact current owner permits actual Close; never invent collapse for protected activity. */
  readonly collapseAllowed: boolean;
  /** Live read-only current editor owner. Only explicit false qualifies inactive-prose overlap. */
  readonly readEditorComposing?: () => boolean | null;
  readonly checkedEmptyContinuation?: object;
  readonly readCheckedEmptyContinuation?: () => object | null;
  readonly preferredCorner?: VoicePlacementCorner;
  readonly anchor: HTMLElement;
  readonly avatar: HTMLButtonElement;
  /** The single actual card, possibly hidden/inert during prepaint sizing. No duplicate owner. */
  readonly card: HTMLElement;
  /** Exact current eligible targets from the actual owner, not inferred from a display label. */
  readonly targets: readonly { readonly role: AmbientConversationTargetRole; readonly element: HTMLElement }[];
}

/** Finite product-only diagnostics. No DOM text, exact coordinates, exception or raw owner data. */
export type AmbientConversationGeometryStage =
  "input" | "owner-dom" | "viewport" | "safe-geometry" | "card-size" | "editor-surfaces" |
  "target-array" | "target-record" | "target-identity" | "target-shape" |
  `target-bounds-${AmbientConversationTargetRole}` | "collapse-controls" | "blocking-dialog" |
  "protected-bound" | "text-bound" | "selection-bound" | "strict-search-bound" | "overlap-refused" |
  "protected-space" | "measure-exception" | "paint-receipt" | "paint-remeasure" | "paint-owner" |
  "paint-targets" | "paint-signature" | "paint-card-bounds" | "paint-card-exposure" | "paint-card-hit" |
  `paint-target-exposure-${AmbientConversationTargetRole}` | "paint-exception";

/** Secondary finite category for the existing checked-empty editor-surfaces refusal. */
export type AmbientConversationEmptySurfaceRefusal =
  "continuation-start" | "manuscript-present" | "empty-shell" | "empty-child" |
  "ancestor-style" | "ancestor-client" | "outer-available" | "add-exposure" |
  "label-exposure" | `label-fragments-${"heading" | "guidance"}-${"count" | "shape" | "outside-label" | "outside-clip"}` |
  "transcript-shape" | "transcript-minimum" |
  "continuation-end" | "options-wrapper" | "options-client" | "options-controls" |
  "option-identity" | "option-kind" | "option-bounds" | "option-reach" | "option-paint";
export type AmbientConversationDiagnosticKind = "avatar" | "surface" | "control" | "prose" | "selection" | "focus";
type DiagnosticRect = readonly [number, number, number, number];
export interface AmbientConversationGeometryDiagnostic {
  readonly card: readonly [number, number];
  readonly safe: readonly [number, number];
  /** Coarse target bounds relative to its measured card, never document coordinates. */
  readonly target: DiagnosticRect | null;
  /** Count and largest rectangle per finite obstacle kind, relative to the safe viewport. */
  readonly obstacles: readonly { readonly kind: AmbientConversationDiagnosticKind; readonly count: number; readonly largest: DiagnosticRect }[];
}

interface CheckedEmptySurface {
  readonly identity: object;
  readonly read: () => object | null;
  readonly outer: HTMLElement;
  readonly emptyCard: HTMLElement;
  readonly add: HTMLButtonElement;
  readonly heading: HTMLElement;
  readonly guidance: HTMLElement;
  readonly transcript: HTMLElement;
  readonly details: HTMLElement | null;
  readonly options: readonly { name: string; element: HTMLElement }[];
  readonly available: VoicePlacementRect;
  readonly protectedRects: readonly VoicePlacementRect[];
}

export type AmbientConversationLayerPlacement =
  | Readonly<{ kind: "placed"; owner: object; layoutRevision: object; expandedIntent: object; anchor: HTMLElement; avatar: HTMLButtonElement;
      card: HTMLElement; collapseAllowed: boolean; readEditorComposing: AmbientConversationLayerInput["readEditorComposing"];
      rect: Readonly<VoicePlacementRect>; safeRect: Readonly<VoicePlacementRect>;
      avatarRect: Readonly<VoicePlacementRect>; targets: AmbientConversationLayerInput["targets"];
      checkedEmpty?: CheckedEmptySurface;
      overlapsInactiveProse: boolean; signature: string; slotSignature: string }>
  | Readonly<{ kind: "no-fit"; reason: "unqualified" | "invalid-geometry" | "blocking-modal" |
      "protected-space" | "insufficient-space"; stage?: AmbientConversationGeometryStage; diagnostic?: AmbientConversationGeometryDiagnostic;
       emptySurfaceRefusal?: AmbientConversationEmptySurfaceRefusal; fallback: "checked-dedicated-presentation" }>;

const ROLES = ["status", "alert", "close", "move", "composer", "send", "listening-stop", "turn-stop", "reading-stop",
  "retry-listening-stop", "retry-turn-stop", "pending-listening-stop", "pending-turn-stop", "details", "collapse-blocked", "menu-toggle", "reading-toggle", "listening-start"] as const;
const INTERACTIVE = new Set<AmbientConversationTargetRole>(["close", "move", "composer", "send", "listening-start", "listening-stop",
  "turn-stop", "reading-stop", "retry-listening-stop", "retry-turn-stop", "menu-toggle", "reading-toggle"]);
const CONTROLS = 'button,a[href],input,select,textarea,[role="button"],[role="menuitem"],[role="tab"],[tabindex]';
const CLIPPING = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
const MAX_PROTECTED = 128;
const mintedPlacements = new WeakSet<object>();
const MAX_TEXT_NODES = 4096;
const positive = (value: number) => Number.isFinite(value) && value > 0;
const px = (value: string): number | null => /^\d+(?:\.\d+)?px$/.test(value.trim()) ? Number.parseFloat(value) : null;
const opaque = (value: unknown): value is object => !!value && typeof value === "object";
const frozen = (rect: VoicePlacementRect): Readonly<VoicePlacementRect> => Object.freeze({ ...rect });
const noFit = (reason: Extract<AmbientConversationLayerPlacement, { kind: "no-fit" }>["reason"],
  stage: AmbientConversationGeometryStage, diagnostic?: AmbientConversationGeometryDiagnostic,
  emptySurfaceRefusal?: AmbientConversationEmptySurfaceRefusal): AmbientConversationLayerPlacement =>
  Object.freeze({ kind: "no-fit", reason, stage, ...(diagnostic ? { diagnostic } : {}),
    ...(emptySurfaceRefusal ? { emptySurfaceRefusal } : {}), fallback: "checked-dedicated-presentation" });

// Advisory evidence only. Rounded CSS-pixel geometry cannot be used as a placement receipt.
const coarse = (n: number) => Math.max(-16384, Math.min(16384, Math.round(n / 8) * 8)) || 0;
const dimension = (n: number) => Math.max(8, coarse(n));
const coarseRect = (r: VoicePlacementRect, origin: VoicePlacementRect): DiagnosticRect =>
  Object.freeze([coarse(r.x - origin.x), coarse(r.y - origin.y), r.width === 0 ? 0 : dimension(r.width), r.height === 0 ? 0 : dimension(r.height)]);
function diagnosticGeometry(card: VoicePlacementRect, safe: VoicePlacementRect, target: VoicePlacementRect | null = null,
  groups: ReadonlyMap<AmbientConversationDiagnosticKind, { count: number; largest: VoicePlacementRect }> = new Map()): AmbientConversationGeometryDiagnostic {
  return Object.freeze({ card: Object.freeze([dimension(card.width), dimension(card.height)] as const),
    safe: Object.freeze([dimension(safe.width), dimension(safe.height)] as const),
    target: target ? coarseRect(target, card) : null,
    obstacles: Object.freeze([...groups].map(([kind, group]) => Object.freeze({ kind, count: Math.min(MAX_PROTECTED, group.count),
      largest: coarseRect(group.largest, safe) }))) });
}

function box(value: DOMRect | DOMRectReadOnly): VoicePlacementRect | null {
  const rect = { x: value.x, y: value.y, width: value.width, height: value.height };
  return [rect.x, rect.y, rect.width, rect.height, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite) &&
    rect.width >= 0 && rect.height >= 0 ? rect : null;
}
function sizeBox(element: Element): VoicePlacementRect | null {
  if (!element.isConnected || !element.getClientRects().length) return null;
  const rect = box(element.getBoundingClientRect());
  return rect && positive(rect.width) && positive(rect.height) ? rect : null;
}
function paintedBox(element: Element, view: Window): VoicePlacementRect | null {
  const style = view.getComputedStyle(element);
  return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ? null : sizeBox(element);
}
function intersect(a: VoicePlacementRect, b: VoicePlacementRect): VoicePlacementRect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width >= 0 && height >= 0 ? { x, y, width, height } : null;
}
function contains(a: VoicePlacementRect, b: VoicePlacementRect): boolean {
  return a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
}
function overlaps(a: VoicePlacementRect, b: VoicePlacementRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}
function closeRect(a: VoicePlacementRect, b: VoicePlacementRect): boolean {
  return Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 &&
    Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5;
}
function hits(element: HTMLElement, rect: VoicePlacementRect): boolean {
  const doc = element.ownerDocument;
  if (!doc.elementFromPoint) return false;
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  const dx = Math.min(2, rect.width / 4), dy = Math.min(2, rect.height / 4);
  return ([[x, y], [rect.x + dx, y], [rect.x + rect.width - dx, y], [x, rect.y + dy], [x, rect.y + rect.height - dy]] as const)
    .every(([px, py]) => {
      const hit = doc.elementFromPoint(px, py);
      return !!hit && element.contains(hit);
    });
}

/** Verify an actually painted required element and its full clipping ancestry. Interactive
 * roles need a current keyboard target and 44px hit area; status/pending text does not invent Stop. */
function exposed(element: HTMLElement, safe: VoicePlacementRect, interactive: boolean): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view || element.closest('[inert],[aria-hidden="true"]')) return false;
  if (interactive && (element.tabIndex < 0 || !Number.isFinite(element.tabIndex) || element.matches(":disabled") ||
      element.closest('[aria-disabled="true"],fieldset[disabled]'))) return false;
  const rect = paintedBox(element, view);
  if (!rect || !contains(safe, rect) || (interactive && (rect.width < 44 || rect.height < 44))) return false;
  for (let item: HTMLElement | null = element; item; item = item.parentElement) {
    const style = view.getComputedStyle(item);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
        (style.opacity?.trim() && Number(style.opacity) === 0) ||
        (style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none")) return false;
    if (item === element) continue;
    const clipsX = CLIPPING.has(style.overflowX || style.overflow), clipsY = CLIPPING.has(style.overflowY || style.overflow);
    if (!clipsX && !clipsY) continue;
    if (style.transform && style.transform !== "none") return false;
    const p = box(item.getBoundingClientRect());
    if (!p) return false;
    const left = p.x + item.clientLeft, top = p.y + item.clientTop;
    if (clipsX && (!positive(item.clientWidth) || rect.x < left || rect.x + rect.width > left + item.clientWidth)) return false;
    if (clipsY && (!positive(item.clientHeight) || rect.y < top || rect.y + rect.height > top + item.clientHeight)) return false;
  }
  return !interactive || hits(element, rect);
}

const EMPTY_OPTIONS = new Set(["where", "where_am_i", "read_aloud", "keep_going", "next_chapter", "undo", "reading-speed", "reading-voice"]);

function transcriptClient(transcript: HTMLElement, view: Window): VoicePlacementRect | null {
  const rect = sizeBox(transcript), style = view.getComputedStyle(transcript);
  if (!rect || !["auto", "scroll"].includes(style.overflowY || style.overflow) ||
      !["static", "relative"].includes(style.position) || (style.transform && style.transform !== "none") ||
      (style.scale && style.scale !== "none") || (style.rotate && style.rotate !== "none") ||
      (style.translate && style.translate !== "none") || (style.clipPath && style.clipPath !== "none") ||
      (style.maskImage && style.maskImage !== "none") || !positive(transcript.clientWidth) || !positive(transcript.clientHeight)) return null;
  const client = { x: rect.x + transcript.clientLeft, y: rect.y + transcript.clientTop,
    width: transcript.clientWidth, height: transcript.clientHeight };
  return [client.x, client.y].every(Number.isFinite) && contains(rect, client) ? client : null;
}

/** A real current scrollport must be able to bring the whole native target into view.
 * A positive intrinsic size or an offscreen DOMRect alone is not reachability. */
function optionReachableInTranscript(element: HTMLElement, transcript: HTMLElement, client: VoicePlacementRect,
  rect: VoicePlacementRect, view: Window): boolean {
  const scrollTop = transcript.scrollTop, scrollHeight = transcript.scrollHeight;
  const maxScroll = scrollHeight - client.height;
  if (!Number.isSafeInteger(scrollHeight) || !Number.isFinite(scrollTop) ||
      scrollHeight < client.height || scrollTop < 0 || scrollTop > maxScroll || rect.height > client.height) return false;
  // Only the actual transcript may supply vertical scroll displacement. A nested
  // clipped/scrolled, positioned, transformed or otherwise unknown owner is not equivalent.
  let node: HTMLElement | null = element;
  while (node && node !== transcript) {
    const style = view.getComputedStyle(node);
    if (!["static", "relative"].includes(style.position) || (style.transform && style.transform !== "none") ||
        (style.scale && style.scale !== "none") || (style.rotate && style.rotate !== "none") ||
        (style.translate && style.translate !== "none") || (style.clipPath && style.clipPath !== "none") ||
        (style.maskImage && style.maskImage !== "none")) return false;
    if (node !== element && ((style.overflowX || style.overflow) !== "visible" ||
        (style.overflowY || style.overflow) !== "visible" || node.scrollTop !== 0)) return false;
    node = node.parentElement;
  }
  if (node !== transcript) return false;
  const logicalStart = rect.y - client.y + scrollTop;
  const logicalEnd = logicalStart + rect.height;
  if (!Number.isFinite(logicalStart) || !Number.isFinite(logicalEnd) ||
      logicalStart < 0 || logicalEnd > scrollHeight) return false;
  // Intersect the scroll positions that expose the full target with the actual legal
  // scroll range. Partly visible/offscreen targets are not actionable until a real scroll.
  return Math.max(0, logicalEnd - client.height) <= Math.min(maxScroll, logicalStart);
}

function checkedEmptyOptions(input: AmbientConversationLayerInput, transcript: HTMLElement,
  view: Window, refuse: (reason: AmbientConversationEmptySurfaceRefusal) => null):
  { details: HTMLElement | null; options: ReadonlyArray<{ name: string; element: HTMLElement }> } | null {
  const wrappers = transcript.querySelectorAll<HTMLElement>('[data-testid="floating-voice-conversation-details"]');
  if (wrappers.length > 1) return refuse("options-wrapper");
  const details = wrappers[0] ?? null, client = transcriptClient(transcript, view);
  if (!client) return refuse("options-client");
  if (details && details.parentElement !== transcript) return refuse("options-wrapper");
  const options: Array<{ name: string; element: HTMLElement }> = [], names = new Set<string>();
  const seen = input.card.querySelectorAll<HTMLElement>(CONTROLS + ",[contenteditable=true]");
  if (seen.length > 128) return refuse("options-controls");
  for (const element of seen) {
    if (element === details || (details?.hidden && details.contains(element)) || element.matches(":disabled")) continue;
    if (element.hasAttribute("data-voice-layer-target")) continue;
    const name = element.getAttribute("data-voice-layer-option");
    if (!details || details.hidden || !details.contains(element) || !name || !EMPTY_OPTIONS.has(name) ||
        names.has(name) || element.tabIndex < 0 || element.closest('[hidden],[aria-disabled="true"]')) return refuse("option-identity");
    if (name === "reading-speed" ? element.tagName !== "INPUT" || element.getAttribute("type") !== "range" :
        name === "reading-voice" ? element.tagName !== "SELECT" : element.tagName !== "BUTTON") return refuse("option-kind");
    const rect = sizeBox(element);
    if (!rect || rect.width < 44 || rect.height < 44 || rect.x < client.x || rect.x + rect.width > client.x + client.width)
      return refuse("option-bounds");
    if (!optionReachableInTranscript(element, transcript, client, rect, view)) return refuse("option-reach");
    // A clipped/offscreen descendant can be reached by scrolling the exact transcript;
    // it never acquires action permission until its whole native target is exposed.
    if (input.card.style.visibility !== "hidden" && contains(client, rect) && !exposed(element, client, true)) return refuse("option-paint");
    names.add(name);
    options.push(Object.freeze({ name, element }));
  }
  return { details, options: Object.freeze(options) };
}

/** The explicitly admitted empty owner has an actual scrollport, but no manuscript.
 * Measure only its real usable client clip and protect every actual text/control box. */
function checkedEmptySurface(input: AmbientConversationLayerInput, workspace: HTMLElement, safe: VoicePlacementRect,
  measuredCard: VoicePlacementRect, view: Window, refuse: (reason: AmbientConversationEmptySurfaceRefusal) => null): CheckedEmptySurface | null {
  const identity = input.checkedEmptyContinuation, read = input.readCheckedEmptyContinuation;
  if (!identity || !read || read() !== identity) return refuse("continuation-start");
  if (workspace.querySelector('[data-testid="manuscript-text"],.manuscript-page,.cm-editor')) return refuse("manuscript-present");
  const outers = workspace.querySelectorAll<HTMLElement>("main.workspace-main > section.thin-scroll");
  const cards = workspace.querySelectorAll<HTMLElement>(".workspace-empty-book");
  const outer = outers.length === 1 ? outers[0] : null, emptyCard = cards.length === 1 ? cards[0] : null;
  if (!outer || !emptyCard || emptyCard.parentElement !== outer || emptyCard.children.length !== 3) return refuse("empty-shell");
  const [heading, guidance, add] = [...emptyCard.children];
  const doc = workspace.ownerDocument, win = doc.defaultView;
  if (!win || win !== view || !(heading instanceof win.HTMLElement) || heading.tagName !== "H2" ||
      !(guidance instanceof win.HTMLElement) || guidance.tagName !== "P" ||
      !(add instanceof win.HTMLButtonElement) || add.type !== "button" ||
      add.getAttribute("data-testid") !== "workspace-empty-add-chapter" ||
      input.card.ownerDocument !== doc) return refuse("empty-child");
  let available: VoicePlacementRect | null = safe;
  for (let node: HTMLElement | null = outer; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    const x = style.overflowX || style.overflow, y = style.overflowY || style.overflow;
    if ((x !== "visible" && !CLIPPING.has(x)) || (y !== "visible" && !CLIPPING.has(y)) ||
        (style.transform && style.transform !== "none") || (style.scale && style.scale !== "none") ||
        (style.rotate && style.rotate !== "none") || (style.translate && style.translate !== "none") ||
        (style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none") ||
        style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
        (style.opacity && Number(style.opacity) === 0)) return refuse("ancestor-style");
    if (node !== outer && !CLIPPING.has(x) && !CLIPPING.has(y)) continue;
    const bounds = sizeBox(node);
    if (!bounds || !positive(node.clientWidth) || !positive(node.clientHeight)) return refuse("ancestor-client");
    const client = { x: bounds.x + node.clientLeft, y: bounds.y + node.clientTop,
      width: node.clientWidth, height: node.clientHeight };
    if (![client.x, client.y, client.width, client.height].every(Number.isFinite) || !contains(bounds, client)) return refuse("ancestor-client");
    if (!available) return refuse("outer-available");
    const clipped = { x: node === outer || CLIPPING.has(x) ? client.x : available.x,
      y: node === outer || CLIPPING.has(y) ? client.y : available.y,
      width: node === outer || CLIPPING.has(x) ? client.width : available.width,
      height: node === outer || CLIPPING.has(y) ? client.height : available.height };
    available = intersect(available, clipped);
  }
  if (!available || !positive(available.width) || !positive(available.height)) return refuse("outer-available");
  const addDom = checkedAmbientExposedTarget(add), addRect = addDom ? box(addDom) : null;
  if (!addRect || !contains(available, addRect)) return refuse("add-exposure");
  const protectedRects = [addRect];
  for (const label of [heading, guidance]) {
    const r = paintedBox(label, view);
    if (!r || !exposed(label, available, false) || label.childNodes.length !== 1 ||
        label.firstChild?.nodeType !== 3 || !label.textContent?.trim()) return refuse("label-exposure");
    protectedRects.push(r);
    const range = doc.createRange();
    range.selectNodeContents(label.firstChild);
    const fragments = range.getClientRects();
    const labelKind = label === heading ? "heading" : "guidance";
    if (fragments.length < 1 || fragments.length > 32) return refuse(`label-fragments-${labelKind}-count`);
    for (const fragment of fragments) {
      const text = box(fragment);
      if (!text || !positive(text.width) || !positive(text.height)) return refuse(`label-fragments-${labelKind}-shape`);
      if (!contains(r, text)) return refuse(`label-fragments-${labelKind}-outside-label`);
      if (!contains(available, text)) return refuse(`label-fragments-${labelKind}-outside-clip`);
      protectedRects.push(text);
    }
  }
  const transcripts = input.card.querySelectorAll<HTMLElement>('[data-testid="floating-voice-conversation-transcript"]');
  const transcript = transcripts.length === 1 ? transcripts[0] : null;
  const transcriptRect = transcript && sizeBox(transcript);
  const populated = !!transcript?.querySelector('[data-testid="floating-voice-human-message"],[data-testid="floating-voice-assistant-message"]');
  if (!transcript || transcript.parentElement !== input.card || !transcriptRect || !contains(measuredCard, transcriptRect))
    return refuse("transcript-shape");
  if (transcriptRect.height < (populated ? 64 : 48)) return refuse("transcript-minimum");
  if (read() !== identity) return refuse("continuation-end");
  const disclosure = checkedEmptyOptions(input, transcript, view, refuse);
  if (!disclosure) return null;
  return { identity, read, outer, emptyCard, add, heading, guidance, transcript, ...disclosure, available, protectedRects };
}

function sameCheckedEmptySurface(a: CheckedEmptySurface | undefined, b: CheckedEmptySurface | undefined): boolean {
  if (!a || !b) return a === b;
  return a.identity === b.identity && a.read === b.read && a.outer === b.outer && a.emptyCard === b.emptyCard &&
    a.add === b.add && a.heading === b.heading && a.guidance === b.guidance && a.transcript === b.transcript &&
    a.details === b.details && a.options.length === b.options.length &&
    a.options.every((option, index) => option.name === b.options[index]?.name && option.element === b.options[index]?.element);
}

/** Finite rectangle-edge search for the actual measured card; never invent avatar/Stop size.
 * The avatar is a separate protected obstacle. Prefer a card adjacent to it, with no overlap. */
function placeCard(safe: VoicePlacementRect, avatar: VoicePlacementRect, card: VoicePlacementRect,
  protectedRects: readonly VoicePlacementRect[], clearance: number, preferredCorner?: VoicePlacementCorner): VoicePlacementRect | null {
  if (card.width > safe.width || card.height > safe.height) return null;
  const minX = safe.x, minY = safe.y, maxX = safe.x + safe.width - card.width, maxY = safe.y + safe.height - card.height;
  const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
  const preferredX = preferredCorner ? (preferredCorner.endsWith("right") ? maxX : minX)
    : clamp(avatar.x + avatar.width - card.width, minX, maxX);
  const preferredY = preferredCorner ? (preferredCorner.startsWith("bottom") ? maxY : minY)
    : clamp(avatar.y + avatar.height + clearance, minY, maxY);
  const obstacles = protectedRects.map((r) => ({ x: r.x - clearance, y: r.y - clearance,
    width: r.width + 2 * clearance, height: r.height + 2 * clearance })).filter((r) => overlaps(r, safe));
  const xs = new Set([minX, maxX, preferredX]), ys = new Set([minY, maxY, preferredY]);
  for (const r of obstacles) {
    xs.add(clamp(r.x - card.width, minX, maxX));
    xs.add(clamp(r.x + r.width, minX, maxX));
    ys.add(clamp(r.y - card.height, minY, maxY));
    ys.add(clamp(r.y + r.height, minY, maxY));
  }
  let best: VoicePlacementRect | null = null, score = Infinity;
  for (const y of ys) for (const x of xs) {
    const candidate = { x, y, width: card.width, height: card.height };
    if (obstacles.some((r) => overlaps(candidate, r))) continue;
    const d = (x - preferredX) ** 2 + (y - preferredY) ** 2;
    if (d < score) { score = d; best = candidate; }
  }
  return best;
}

export function measureAmbientConversationLayer(input: AmbientConversationLayerInput): AmbientConversationLayerPlacement {
  let exceptionStage: AmbientConversationGeometryStage = "measure-exception";
  try {
    if (!input || !opaque(input.owner) || !opaque(input.layoutRevision) || !opaque(input.expandedIntent) ||
        (input.allowInactiveProseOverlap !== undefined && typeof input.allowInactiveProseOverlap !== "boolean") ||
        typeof input.collapseAllowed !== "boolean" ||
        (input.readEditorComposing !== undefined && typeof input.readEditorComposing !== "function") ||
        (input.checkedEmptyContinuation !== undefined && !opaque(input.checkedEmptyContinuation)) ||
        (input.readCheckedEmptyContinuation !== undefined && typeof input.readCheckedEmptyContinuation !== "function") ||
        ((input.checkedEmptyContinuation === undefined) !== (input.readCheckedEmptyContinuation === undefined)) ||
        (input.preferredCorner !== undefined && !["top-left", "top-right", "bottom-left", "bottom-right"].includes(input.preferredCorner))) return noFit("unqualified", "input");
    const { anchor, avatar, card } = input;
    const doc = anchor.ownerDocument, view = doc.defaultView;
    const root = doc.getElementById("root"), workspace = anchor.closest<HTMLElement>('[data-testid="workspace-view"]');
    // Browser geometry never proves native titlebar / window pointer behavior.
    if (!view || (view as Window & { studio?: { platform?: unknown } }).studio?.platform !== "web" ||
        !root || !workspace || !root.contains(workspace) || !anchor.isConnected || !doc.body?.contains(card) ||
        card.getAttribute("data-testid") !== "floating-voice-conversation-card" ||
        avatar.getAttribute("data-testid") !== "floating-voice-avatar-open" ||
        avatar.ownerDocument !== doc || card.ownerDocument !== doc || card.contains(avatar)) return noFit("unqualified", "owner-dom");
    const viewport = view.visualViewport;
    if (!viewport || viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
        !positive(viewport.width) || !positive(viewport.height)) return noFit("unqualified", "viewport");
    const style = view.getComputedStyle(root);
    const top = px(style.paddingTop), right = px(style.paddingRight), bottom = px(style.paddingBottom), left = px(style.paddingLeft);
    const clearance = px(style.getPropertyValue("--space-1"));
    const workspaceRect = sizeBox(workspace), measuredCard = sizeBox(card);
    const avatarDom = checkedAmbientExposedTarget(avatar);
    const measuredAvatar = avatarDom ? box(avatarDom) : null;
    if (top === null || right === null || bottom === null || left === null || clearance === null ||
        !workspaceRect || !measuredCard || !measuredAvatar) return noFit("invalid-geometry", "safe-geometry");
    const safeViewport = { x: left + clearance, y: top + clearance,
      width: viewport.width - left - right - 2 * clearance, height: viewport.height - top - bottom - 2 * clearance };
    const safe = intersect(safeViewport, workspaceRect);
    if (!safe || !positive(safe.width) || !positive(safe.height) || measuredCard.width > safe.width ||
        measuredCard.height > safe.height) return noFit("insufficient-space", "card-size", safe && positive(safe.width) && positive(safe.height)
        ? diagnosticGeometry(measuredCard, safe) : undefined);

    // Exactly one actual editor and both current scroll surfaces. Never treat a missing editor
    // or missing Range geometry as free space. A compact no-fit uses the existing dedicated route.
    const editors = workspace.querySelectorAll<HTMLElement>('[data-testid="manuscript-text"]');
    const editor = editors.length === 1 ? editors[0] : null;
    const outer = editor?.closest<HTMLElement>("main.workspace-main > section.thin-scroll");
    const inner = editor?.closest<HTMLElement>(".cm-scroller");
    const outerRect = outer && paintedBox(outer, view), innerRect = inner && paintedBox(inner, view);
    let emptySurfaceRefusal: AmbientConversationEmptySurfaceRefusal | undefined;
    const emptySurface = input.checkedEmptyContinuation ? checkedEmptySurface(input, workspace, safe, measuredCard, view, (reason) => {
      emptySurfaceRefusal = reason;
      return null;
    }) : null;
    if (input.checkedEmptyContinuation && !emptySurface) return noFit("unqualified", "editor-surfaces", undefined, emptySurfaceRefusal);
    const scrollClip = outerRect && innerRect ? intersect(outerRect, innerRect) : null;
    if (!emptySurface && (!editor || !inner || !outer?.contains(inner) || !scrollClip)) return noFit("unqualified", "editor-surfaces");
    const searchSafe = emptySurface?.available ?? safe;
    const shortEmpty = !!emptySurface && viewport.width >= 480 && viewport.width <= 699 && viewport.height <= 480 && viewport.width > viewport.height;
    if (shortEmpty && (measuredCard.width < 240 || measuredCard.width > 280 || measuredCard.height > 220))
      return noFit("invalid-geometry", "card-size", diagnosticGeometry(measuredCard, searchSafe));
    if (measuredCard.width > searchSafe.width || measuredCard.height > searchSafe.height)
      return noFit("insufficient-space", "card-size", diagnosticGeometry(measuredCard, searchSafe));

    const targets: Array<AmbientConversationLayerInput["targets"][number]> = [];
    const targetRects: Array<{ role: AmbientConversationTargetRole; rect: VoicePlacementRect }> = [];
    const roles = new Set<AmbientConversationTargetRole>();
    const elements = new Set<HTMLElement>();
    const inputTargets = input.targets;
    if (!Array.isArray(inputTargets) || Object.getPrototypeOf(inputTargets) !== Array.prototype) return noFit("invalid-geometry", "target-array");
    const count = Object.getOwnPropertyDescriptor(inputTargets, "length")?.value;
    if (!Number.isSafeInteger(count) || count < 1 || count > ROLES.length || Reflect.ownKeys(inputTargets).length !== count + 1) return noFit("invalid-geometry", "target-array");
    for (let index = 0; index < count; index++) {
      const entry = Object.getOwnPropertyDescriptor(inputTargets, String(index));
      const target = entry && "value" in entry && entry.enumerable ? entry.value : null;
      if (!opaque(target) || (Object.getPrototypeOf(target) !== Object.prototype && Object.getPrototypeOf(target) !== null) ||
          Reflect.ownKeys(target).length !== 2) return noFit("invalid-geometry", "target-record");
      const roleField = Object.getOwnPropertyDescriptor(target, "role"), elementField = Object.getOwnPropertyDescriptor(target, "element");
      if (!roleField || !("value" in roleField) || !elementField || !("value" in elementField)) return noFit("invalid-geometry", "target-record");
      const role: AmbientConversationTargetRole = roleField.value, element: HTMLElement = elementField.value;
      if (!ROLES.includes(role) || roles.has(role) || !element || !(element instanceof view.HTMLElement) ||
          elements.has(element) || element.ownerDocument !== doc || !card.contains(element) ||
          element === card || !element.isConnected) return noFit("invalid-geometry", "target-identity");
      const interactive = INTERACTIVE.has(role);
      // Different independent Stop/status roles cannot use the same physical element.
      // An eligible Stop/Move/Close/Send is an actual button; composer is an actual field.
      // Pending/alert/detail/status copy is not a disguised actionable target.
      if (interactive ? (role === "composer" ? !["INPUT", "TEXTAREA"].includes(element.tagName) : element.tagName !== "BUTTON")
          : element.tabIndex >= 0 || element.matches('button,a[href],input,select,textarea,[role="button"],[role="menuitem"],[role="tab"]')) return noFit("invalid-geometry", "target-shape");
      const r = sizeBox(element);
      if (!r || !contains(measuredCard, r) ||
          (INTERACTIVE.has(role) && (r.width < 44 || r.height < 44))) return noFit("invalid-geometry", `target-bounds-${role}`,
        diagnosticGeometry(measuredCard, safe, r));
      roles.add(role);
      elements.add(element);
      targets.push(Object.freeze({ role, element }));
      targetRects.push({ role, rect: { x: r.x - measuredCard.x, y: r.y - measuredCard.y, width: r.width, height: r.height } });
    }

    if (emptySurface) {
      const tagged = input.card.querySelectorAll<HTMLElement>("[data-voice-layer-target]");
      if (tagged.length !== targets.length || [...tagged].some(element =>
        !targets.some(target => target.element === element && target.role === element.getAttribute("data-voice-layer-target"))))
        return noFit("invalid-geometry", "target-identity");
      const transcriptRect = sizeBox(emptySurface.transcript);
      if (!transcriptRect || targets.some(({ element }, index) => {
        const target = sizeBox(element);
        return !target || overlaps(target, transcriptRect) || targets.slice(0, index).some((other) => {
          const prior = sizeBox(other.element);
          return !prior || overlaps(target, prior);
        });
      })) return noFit("invalid-geometry", "target-shape");
    }
    // Move is always real. Protected activity has truthful blocked-collapse copy, never a fake Close.
    if (!roles.has("move") || (input.collapseAllowed
      ? !roles.has("close") || roles.has("collapse-blocked")
      : roles.has("close") || !roles.has("collapse-blocked"))) return noFit("invalid-geometry", "collapse-controls");
    for (const modal of doc.querySelectorAll('[role="dialog"],[role="alertdialog"]')) {
      if (!card.contains(modal) && paintedBox(modal, view)) return noFit("blocking-modal", "blocking-dialog");
    }
    const protectedRects: VoicePlacementRect[] = [measuredAvatar];
    const proseRects: VoicePlacementRect[] = [];
    const groups = new Map<AmbientConversationDiagnosticKind, { count: number; largest: VoicePlacementRect }>();
    const record = (kind: AmbientConversationDiagnosticKind, r: VoicePlacementRect) => {
      const old = groups.get(kind);
      groups.set(kind, { count: Math.min(MAX_PROTECTED, (old?.count ?? 0) + 1),
        largest: old && old.largest.width * old.largest.height >= r.width * r.height ? old.largest : r });
    };
    record("avatar", measuredAvatar);
    let proseOverflow = false;
    const add = (r: VoicePlacementRect | null, kind: AmbientConversationDiagnosticKind, clip?: VoicePlacementRect) => {
      if (!r) return;
      const clipped = clip ? intersect(r, clip) : r;
      const visible = clipped ? intersect(clipped, safeViewport) : null;
      if (visible) record(kind, visible);
      if (visible && kind === "prose") {
        if (proseRects.length < MAX_PROTECTED) proseRects.push(visible);
        else proseOverflow = true;
      } else if (visible) protectedRects.push(visible);
      if (protectedRects.length > MAX_PROTECTED) { exceptionStage = "protected-bound"; throw new Error("bounded geometry"); }
    };
    if (emptySurface) for (const rect of emptySurface.protectedRects) add(rect, "surface");
    const ignored = (node: Element) => card.contains(node) || anchor.contains(node) || avatar.contains(node);
    // Protect whole navigation/other conversation/safety surfaces, not merely their labels.
    for (const element of doc.querySelectorAll('[data-testid="workspace-header"],[data-testid="chapter-rail"],[data-testid="chat-panel"],nav[aria-label="Workspace actions"],[data-testid="agent-approval"],[role="alert"],[role="status"]')) {
      if (!ignored(element)) add(paintedBox(element, view), "surface");
    }
    // CodeMirror 6.43.15 owns a programmatic-only scrollDOM (tabIndex=-1) immediately
    // containing its contentDOM. It is not a separate interactive control while inactive.
    // A foreign wrapper, uncertain selection or live composition keeps the full obstacle.
    const selection = doc.getSelection(), focus = doc.activeElement;
    let inactiveOwnedScroll = false;
    if (!emptySurface && editor && inner && outer && input.allowInactiveProseOverlap === true && input.collapseAllowed && inner.tagName === "DIV" &&
        inner.getAttribute("tabindex") === "-1" && editor.parentElement === inner &&
        outer.querySelectorAll(".cm-scroller").length === 1 && !inner.hasAttribute("role") &&
        !inner.hasAttribute("contenteditable") && focus && !inner.contains(focus) && selection && Number.isSafeInteger(selection.rangeCount) &&
        selection.rangeCount >= 0 && selection.rangeCount <= 8 && input.readEditorComposing?.() === false) {
      inactiveOwnedScroll = true;
      for (let index = 0; index < selection.rangeCount; index++) {
        const range = selection.getRangeAt(index);
        if (!range.startContainer || !range.endContainer || inner.contains(range.startContainer) ||
            inner.contains(range.endContainer) || !range.intersectsNode || range.intersectsNode(inner) !== false) {
          inactiveOwnedScroll = false; break;
        }
      }
    }
    for (const element of workspace.querySelectorAll(CONTROLS + ",img,svg[role=img],canvas,video")) {
      if (!ignored(element) && element !== editor && !(element === inner && inactiveOwnedScroll)) add(paintedBox(element, view), "control");
    }
    // A foreign document-level control is still a real obstacle to an empty overlay,
    // even when none of the five final card hit samples would touch its corner.
    if (emptySurface) for (const element of doc.querySelectorAll(CONTROLS + ",img,svg[role=img],canvas,video")) {
      if (!workspace.contains(element) && !ignored(element)) add(paintedBox(element, view), "control");
    }
    // Actual visible prose fragments, clipped by both the owned editor scroll surfaces.
    // Include all fragments (even whitespace) within the bound; refusal never drops a line.
    if (editor && scrollClip) {
      const walker = doc.createTreeWalker(editor, 4);
      let node = walker.nextNode(), visited = 0;
      while (node) {
        if (++visited > MAX_TEXT_NODES) return noFit("invalid-geometry", "text-bound");
        if (node.parentElement && node.textContent && paintedBox(node.parentElement, view)) {
          const range = doc.createRange();
          range.selectNodeContents(node);
          for (const fragment of range.getClientRects()) add(box(fragment), "prose", scrollClip);
        }
        node = walker.nextNode();
      }
    }
    // A caret or selected prose reserves clearance even with zero width. A focused editor or
    // other active control is protected in its entirety while the author uses it.
    if (selection) {
      if (selection.rangeCount > 8) return noFit("invalid-geometry", "selection-bound");
      for (let index = 0; index < selection.rangeCount; index++) {
        const range = selection.getRangeAt(index);
        // Selecting/copying text within the same conversation card must not evict it.
        // A cross-surface or unqualified range is still protected, including manuscript carets.
        const start = range.startContainer, end = range.endContainer;
        if (start && end && ((card.contains(start) && card.contains(end)) ||
            (anchor.contains(start) && anchor.contains(end)) || (avatar.contains(start) && avatar.contains(end)))) continue;
        for (const fragment of range.getClientRects()) add(box(fragment), "selection");
      }
    }
    if (focus && focus !== doc.body && focus !== doc.documentElement && !ignored(focus)) add(paintedBox(focus, view), "focus");

    const unique = [...new Map(protectedRects.map((r) => [JSON.stringify(r), r])).values()];
    const withProse = [...new Map([...unique, ...proseRects].map((r) => [JSON.stringify(r), r])).values()];
    const strictSearched = !proseOverflow && withProse.length <= MAX_PROTECTED;
    let placed = strictSearched
      ? placeCard(searchSafe, measuredAvatar, measuredCard, withProse, clearance, input.preferredCorner) : null;
    let overlapsInactiveProse = false;
    // Only an explicitly opened, movable/dismissible card may cover inactive background prose
    // when no text-free placement fits. Active editor focus/caret/selection and every other
    // protected region stay reserved. This must never be reused for a collapsed avatar.
    const editorFocused = !!focus && !!editor && (focus === editor || editor.contains(focus));
    // The actual owner must positively report no active composition; missing/unknown refuses.
    // This applies at every viewport after attempting strict text-free placement first.
    let overlapSearched = false;
    if (!emptySurface && !placed && strictSearched && input.allowInactiveProseOverlap === true && input.collapseAllowed && !editorFocused &&
        input.readEditorComposing?.() === false) {
      overlapSearched = true;
      placed = placeCard(safe, measuredAvatar, measuredCard, unique, clearance, input.preferredCorner);
      overlapsInactiveProse = !!placed;
    }
    if (!placed) return noFit("protected-space", !strictSearched ? "strict-search-bound" :
      overlapSearched ? "protected-space" : "overlap-refused", diagnosticGeometry(measuredCard, safe, null, groups));
    if (emptySurface && emptySurface.read() !== emptySurface.identity) return noFit("unqualified", "owner-dom");
    const signature = JSON.stringify({ safe: searchSafe, avatar: measuredAvatar, card: { width: measuredCard.width, height: measuredCard.height },
      clearance, corner: input.preferredCorner ?? null, protected: overlapsInactiveProse ? unique : withProse,
      overlapsInactiveProse, targets: targetRects });
    // A fresh measurement may change only unrelated protected rectangles while leaving
    // the exact physical card slot intact. This is comparison evidence, never paint proof.
    const slotSignature = JSON.stringify({ safe: searchSafe, avatar: measuredAvatar, card: { width: measuredCard.width, height: measuredCard.height },
      clearance, corner: input.preferredCorner ?? null, overlapsInactiveProse, targets: targetRects });
    const receipt = Object.freeze({ kind: "placed" as const, owner: input.owner, layoutRevision: input.layoutRevision,
      expandedIntent: input.expandedIntent, anchor, avatar, card, collapseAllowed: input.collapseAllowed,
      readEditorComposing: input.readEditorComposing,
      rect: frozen(placed), safeRect: frozen(searchSafe), avatarRect: frozen(measuredAvatar),
      ...(emptySurface ? { checkedEmpty: Object.freeze(emptySurface) } : {}),
      targets: Object.freeze(targets), overlapsInactiveProse, signature, slotSignature });
    mintedPlacements.add(receipt);
    return receipt;
  } catch { return noFit("invalid-geometry", exceptionStage); }
}

/** Compare only genuine minted measurements of the exact same physical card slot. The
 * complete protected-rectangle signature is intentionally not used for this comparison;
 * callers still must verify the fresh receipt against actual current paint and ALL gates. */
export function sameMeasuredAmbientConversationSlot(a: AmbientConversationLayerPlacement, b: AmbientConversationLayerPlacement): boolean {
  if (!mintedPlacements.has(a) || !mintedPlacements.has(b) || a.kind !== "placed" || b.kind !== "placed") return false;
  return a.owner === b.owner && a.layoutRevision === b.layoutRevision && a.expandedIntent === b.expandedIntent &&
    a.anchor === b.anchor && a.avatar === b.avatar && a.card === b.card && a.collapseAllowed === b.collapseAllowed &&
    a.readEditorComposing === b.readEditorComposing && sameCheckedEmptySurface(a.checkedEmpty, b.checkedEmpty) &&
    a.overlapsInactiveProse === b.overlapsInactiveProse &&
    a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.width === b.rect.width && a.rect.height === b.rect.height &&
    a.slotSignature === b.slotSignature && a.targets.length === b.targets.length &&
    a.targets.every((target, index) => target.role === b.targets[index]?.role && target.element === b.targets[index]?.element);
}

/** After the real card is placed, recheck the exact same owner/layout, geometry, actual card
 * and each current required role. A stale/unpainted/unreachable card cannot hide the fallback. */
export function verifyAmbientConversationLayerPaint(input: AmbientConversationLayerInput,
  placement: AmbientConversationLayerPlacement, report?: (stage: AmbientConversationGeometryStage, diagnostic?: AmbientConversationGeometryDiagnostic) => void): boolean {
  const reject = (stage: AmbientConversationGeometryStage, diagnostic?: AmbientConversationGeometryDiagnostic): false => {
    // Reporting is advisory only. Its failure cannot authorize hidden/unreachable controls.
    try { report?.(stage, diagnostic); } catch { /* diagnostic only */ }
    return false;
  };
  try {
    if (placement.kind !== "placed" || !mintedPlacements.has(placement)) return reject("paint-receipt");
    const current = measureAmbientConversationLayer(input);
    const actual = sizeBox(input.card);
    if (current.kind !== "placed") return reject(current.stage ?? "paint-remeasure", current.diagnostic);
    if (!(current.owner === placement.owner && current.layoutRevision === placement.layoutRevision &&
        current.expandedIntent === placement.expandedIntent && current.anchor === placement.anchor &&
        current.avatar === placement.avatar && current.card === placement.card &&
        current.collapseAllowed === placement.collapseAllowed && current.readEditorComposing === placement.readEditorComposing &&
        sameCheckedEmptySurface(current.checkedEmpty, placement.checkedEmpty)))
      return reject("paint-owner");
    if (current.targets.length !== placement.targets.length ||
        !current.targets.every((t, index) => t.role === placement.targets[index]?.role && t.element === placement.targets[index]?.element))
      return reject("paint-targets");
    if (current.signature !== placement.signature || !closeRect(current.rect, placement.rect)) return reject("paint-signature");
    if (!actual || !closeRect(actual, placement.rect)) return reject("paint-card-bounds");
    if (!exposed(input.card, placement.safeRect, false)) return reject("paint-card-exposure");
    if (!hits(input.card, actual)) return reject("paint-card-hit");
    for (const target of placement.targets) {
      if (!exposed(target.element, placement.rect, INTERACTIVE.has(target.role))) return reject(`paint-target-exposure-${target.role}`);
    }
    if (placement.checkedEmpty) {
      const transcript = placement.checkedEmpty.transcript, rect = sizeBox(transcript);
      if (!rect || !exposed(transcript, placement.rect, false) || !hits(transcript, rect)) return reject("paint-card-exposure");
    }
    return true;
  } catch { return reject("paint-exception"); }
}

/** Current action permission for a checked-empty measured native control, never a new turn permit. */
export function verifyCheckedEmptyInteraction(input: AmbientConversationLayerInput, placement: AmbientConversationLayerPlacement,
  element: HTMLElement): boolean {
  try {
    if (placement.kind !== "placed" || !placement.checkedEmpty || !verifyAmbientConversationLayerPaint(input, placement)) return false;
    const fixed = placement.targets.find(target => target.element === element && INTERACTIVE.has(target.role));
    if (fixed) return exposed(element, placement.rect, true);
    const { details, options, transcript } = placement.checkedEmpty;
    const view = element.ownerDocument.defaultView;
    const client = view && transcriptClient(transcript, view);
    return !!client && !!details && !details.hidden && details.contains(element) &&
      options.some(option => option.element === element) && exposed(element, client, true);
  } catch { return false; }
}
