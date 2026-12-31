import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mountDom, unmountDom } from "./support/dom";
import type { AmbientConversationGeometryStage, AmbientConversationLayerInput, AmbientConversationLayerPlacement } from "@ai-book-studio/app/lib/ambient-conversation-placement";

let measure!: typeof import("@ai-book-studio/app/lib/ambient-conversation-placement").measureAmbientConversationLayer;
let verify!: typeof import("@ai-book-studio/app/lib/ambient-conversation-placement").verifyAmbientConversationLayerPaint;
let sameSlot!: typeof import("@ai-book-studio/app/lib/ambient-conversation-placement").sameMeasuredAmbientConversationSlot;
let verifyInteraction!: typeof import("@ai-book-studio/app/lib/ambient-conversation-placement").verifyCheckedEmptyInteraction;
beforeAll(async () => {
  await mountDom();
  ({ measureAmbientConversationLayer: measure, verifyAmbientConversationLayerPaint: verify, sameMeasuredAmbientConversationSlot: sameSlot,
    verifyCheckedEmptyInteraction: verifyInteraction } =
    await import("@ai-book-studio/app/lib/ambient-conversation-placement"));
});
afterAll(async () => { await unmountDom(); });

/** Synthetic actual mounted DOM ownership/offsets, not native or browser paint evidence. */
function fixture(withMenu = false) {
  const doc = document;
  const root = doc.createElement("div");
  root.id = "root";
  root.style.padding = "0px";
  root.style.setProperty("--space-1", "4px");
  const workspace = doc.createElement("div"); workspace.dataset.testid = "workspace-view";
  const header = doc.createElement("header"); header.dataset.testid = "workspace-header";
  const main = doc.createElement("main"); main.className = "workspace-main";
  const outer = doc.createElement("section"); outer.className = "thin-scroll";
  const inner = doc.createElement("div"); inner.className = "cm-scroller";
  const editor = doc.createElement("div"); editor.dataset.testid = "manuscript-text";
  editor.tabIndex = 0; editor.textContent = "Synthetic manuscript lines.";
  inner.append(editor); outer.append(inner); main.append(outer);
  const anchor = doc.createElement("section"); anchor.dataset.testid = "ambient-panel";
  const nav = doc.createElement("nav"); nav.setAttribute("aria-label", "Workspace actions");
  workspace.append(header, main, anchor, nav); root.append(workspace); doc.body.append(root);
  const avatar = doc.createElement("button"); avatar.dataset.testid = "floating-voice-avatar-open";
  const card = doc.createElement("div"); card.dataset.testid = "floating-voice-conversation-card";
  card.style.visibility = "hidden"; card.setAttribute("inert", "");
  const status = doc.createElement("p"); status.setAttribute("role", "status"); status.textContent = "Synthetic status";
  const close = doc.createElement("button"); close.textContent = "Close";
  const blocked = doc.createElement("p"); blocked.textContent = "Stop or settle this activity before closing."; blocked.hidden = true;
  const move = doc.createElement("button"); move.textContent = "Move";
  const stop = doc.createElement("button"); stop.textContent = "Stop this turn";
  const composer = doc.createElement("textarea");
  const send = doc.createElement("button"); send.textContent = "Send";
  const menu = doc.createElement("button"); menu.textContent = "Actions and options";
  const reading = doc.createElement("button"); reading.textContent = "Pause reading";
  card.append(status, close, blocked, move, stop, composer, send);
  if (withMenu) card.append(menu, reading);
  doc.body.append(avatar, card);

  const targets: AmbientConversationLayerInput["targets"] = [
    { role: "status", element: status }, { role: "close", element: close }, { role: "move", element: move },
    { role: "turn-stop", element: stop }, { role: "composer", element: composer }, { role: "send", element: send },
    ...(withMenu ? [{ role: "menu-toggle" as const, element: menu }, { role: "reading-toggle" as const, element: reading }] : [])
  ];
  let composing: boolean | null = false;
  const input: AmbientConversationLayerInput = { owner: {}, layoutRevision: {}, expandedIntent: {},
    anchor, avatar, card, targets, allowInactiveProseOverlap: true, collapseAllowed: true, readEditorComposing: () => composing };
  let cardX = 0, cardY = 0, selectionBlocks = false, cardSelection = false, edgeCovered = false;
  let knownEmptySelection = false, caretSelection = false, coveredTarget: HTMLElement | null = null;
  let uncertainIntersection: unknown = false;
  const emptyLabels = new Map<Element, readonly DOMRect[]>();
  let emptyAdd: HTMLButtonElement | null = null;
  let emptyTranscript: HTMLElement | null = null;
  const optionElements: HTMLElement[] = [];
  // Happy DOM SELECT methods bind their receiver to the backing native element.
  // Keep the geometry model keyed by the same real fixture control, not a second owner.
  const geometryReceivers = new Map<Element, Element>();
  const prose = Array.from({ length: 28 }, (_, i) => new DOMRect(16, 80 + i * 25, 361, 22));
  const fixed = new Map<Element, DOMRect>([
    [root, new DOMRect(0, 0, 393, 852)], [workspace, new DOMRect(0, 0, 393, 852)],
    [header, new DOMRect(0, 0, 393, 56)], [nav, new DOMRect(0, 790, 393, 62)],
    [outer, new DOMRect(16, 60, 361, 720)], [inner, new DOMRect(16, 60, 361, 720)],
    [editor, new DOMRect(16, 60, 361, 720)], [avatar, new DOMRect(333, 8, 44, 44)]
  ]);
  const rel = new Map<Element, DOMRect>([
    [card, new DOMRect(0, 0, 300, 220)], [status, new DOMRect(12, 8, 170, 24)],
    [close, new DOMRect(244, 8, 44, 44)], [move, new DOMRect(196, 8, 44, 44)],
    [blocked, new DOMRect(12, 34, 170, 24)],
    [stop, new DOMRect(12, 60, 120, 44)], [composer, new DOMRect(12, 154, 212, 48)],
    [send, new DOMRect(236, 154, 44, 48)], [menu, new DOMRect(148, 60, 120, 44)],
    [reading, new DOMRect(12, 106, 44, 44)]
  ]);
  const rectFor = (receiver: Element) => {
    const el = geometryReceivers.get(receiver) ?? receiver;
    const r = rel.get(el);
    return r ? new DOMRect(cardX + r.x, cardY + r.y, r.width, r.height) : fixed.get(el) ?? new DOMRect(0, 0, 0, 0);
  };
  const within = (rect: DOMRect, x: number, y: number) => x >= rect.x && x < rect.right && y >= rect.y && y < rect.bottom;
  const restore: (() => void)[] = [];
  const override = (object: object, key: PropertyKey, value: unknown) => {
    const prior = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { configurable: true, value });
    restore.push(() => { if (prior) Object.defineProperty(object, key, prior); else Reflect.deleteProperty(object, key); });
  };
  override(window, "studio", { platform: "web" });
  const viewport = { width: 393, height: 852, scale: 1, offsetLeft: 0, offsetTop: 0 };
  override(window, "visualViewport", viewport);
  override(HTMLElement.prototype, "getBoundingClientRect", function(this: HTMLElement) { return rectFor(this); });
  override(HTMLElement.prototype, "getClientRects", function(this: HTMLElement) {
    const r = rectFor(this);
    return r.width || r.height ? [r] as unknown as DOMRectList : [] as unknown as DOMRectList;
  });
  override(Object.getPrototypeOf(doc.createRange()), "getClientRects", function(this: Range) {
    const label = this.startContainer.parentElement;
    const emptyLabel = label && emptyLabels.get(label);
    return (emptyLabel ?? (this.collapsed ? [new DOMRect(200, 120, 0, 22)] : prose)) as unknown as DOMRectList;
  });
  override(doc, "getSelection", () => selectionBlocks
    ? { rangeCount: 1, getRangeAt: () => ({ getClientRects: () => [new DOMRect(16, 60, 361, 720)] }) }
    : caretSelection ? { rangeCount: 1, getRangeAt: () => ({ startContainer: editor, endContainer: editor,
        intersectsNode: () => true, getClientRects: () => [new DOMRect(200, 120, 0, 22)] }) }
    : cardSelection ? { rangeCount: 1, getRangeAt: () => ({ startContainer: status, endContainer: status,
       intersectsNode: () => uncertainIntersection, getClientRects: () => [rectFor(status)] }) } : knownEmptySelection ? { rangeCount: 0 } : null);
  override(doc, "elementFromPoint", (x: number, y: number) => {
    if (within(rectFor(avatar), x, y)) return avatar;
    if (card.style.visibility !== "hidden" && within(rectFor(card), x, y)) {
      if (edgeCovered && x <= cardX + 2.5) return editor;
      if (coveredTarget && within(rectFor(coveredTarget), x, y) && x <= rectFor(coveredTarget).x + 2.5) return editor;
      for (const { element } of targets) if (within(rectFor(element), x, y)) return element;
      for (const element of optionElements) if (within(rectFor(element), x, y)) return element;
      if (emptyTranscript && within(rectFor(emptyTranscript), x, y)) return emptyTranscript;
      return card;
    }
    if (emptyAdd && within(rectFor(emptyAdd), x, y)) return emptyAdd;
    return editor;
  });
  function paint(value: AmbientConversationLayerPlacement) {
    if (value.kind !== "placed") throw new Error("Missing synthetic placed card");
    cardX = value.rect.x; cardY = value.rect.y;
    card.style.visibility = "visible"; card.removeAttribute("inert");
  }
  return { input, avatar, card, editor, stop, close, blocked, nav, fixed, paint, inner, outer, menu, reading,
    ownScroll: () => { inner.tabIndex = -1; knownEmptySelection = true; },
    unknownSelection: () => { knownEmptySelection = false; },
    caret: () => { caretSelection = true; },
    uncertainRange: (value: unknown) => { cardSelection = true; uncertainIntersection = value; },
    coverTarget: (element: HTMLElement | null) => { coveredTarget = element; },
    resizeTarget: (element: HTMLElement, bounds: DOMRect) => { rel.set(element, bounds); },
    addRealControl: () => {
      const button = doc.createElement("button"); button.textContent = "Actual editor control";
      inner.append(button); fixed.set(button, new DOMRect(16, 60, 361, 720));
    },
    addHeaderControl: () => {
      const button = doc.createElement("button"); button.textContent = "Another actual header control";
      header.append(button); fixed.set(button, new DOMRect(8, 8, 44, 44));
    },
    replaceMenu: () => {
      const replacement = doc.createElement("button"); replacement.textContent = "Replacement menu";
      menu.replaceWith(replacement);
      const bounds = rel.get(menu);
      if (!bounds) throw new Error("Missing synthetic menu bounds");
      rel.set(replacement, bounds);
      return replacement;
    },
    scrollProseOut: () => { prose.splice(0, prose.length, new DOMRect(16, 800, 361, 22)); },
    overflowProse: () => {
      prose.splice(0, prose.length, ...Array.from({ length: 129 }, (_, i) => new DOMRect(16, 80 + i, 361, 22)));
    },
    blockSelection: () => { selectionBlocks = true; }, selectCard: () => { cardSelection = true; },
    setComposing: (value: boolean | null) => { composing = value; },
    setViewport: (width: number, height: number) => {
      viewport.width = width; viewport.height = height;
      fixed.set(root, new DOMRect(0, 0, width, height)); fixed.set(workspace, new DOMRect(0, 0, width, height));
      fixed.set(header, new DOMRect(0, 0, width, 56)); fixed.set(nav, new DOMRect(0, height - 62, width, 62));
      const scroll = new DOMRect(16, 60, width - 32, height - 132);
      fixed.set(outer, scroll); fixed.set(inner, scroll); fixed.set(editor, scroll);
      fixed.set(avatar, new DOMRect(width - 60, 8, 44, 44));
      prose.splice(0, prose.length, ...Array.from({ length: 28 }, (_, i) => new DOMRect(16, 80 + i * 25, width - 32, 22)));
    },
    checkedEmpty: () => {
      inner.remove();
      nav.remove();
      viewport.width = 568; viewport.height = 320;
      fixed.set(root, new DOMRect(0, 0, 568, 320));
      fixed.set(workspace, new DOMRect(0, 0, 568, 320));
      fixed.set(header, new DOMRect(0, 0, 568, 56));
      fixed.set(outer, new DOMRect(16, 60, 536, 252));
      fixed.set(avatar, new DOMRect(508, 8, 44, 44));
      const emptyCard = doc.createElement("div"); emptyCard.className = "workspace-empty-book";
      const heading = doc.createElement("h2"); heading.textContent = "An empty book";
      const guidance = doc.createElement("p"); guidance.textContent = "Add the first chapter.";
      const add = doc.createElement("button"); add.type = "button"; add.dataset.testid = "workspace-empty-add-chapter";
      add.textContent = "Add chapter"; emptyAdd = add;
      emptyCard.append(heading, guidance, add); outer.append(emptyCard);
      // Actual synthetic blank side region: this is not a claim about current centered browser pixels.
      fixed.set(emptyCard, new DOMRect(300, 72, 250, 152));
      fixed.set(heading, new DOMRect(316, 80, 218, 20));
      fixed.set(guidance, new DOMRect(316, 112, 218, 40));
      fixed.set(add, new DOMRect(350, 170, 160, 44));
      emptyLabels.set(heading, [new DOMRect(328, 82, 130, 16)]);
      emptyLabels.set(guidance, [new DOMRect(326, 116, 184, 18)]);
      for (const node of [outer, main, workspace, root, doc.body, doc.documentElement]) {
        const style = node.style.cssText;
        node.style.overflow = node === outer ? "auto" : "visible";
        restore.push(() => { node.style.cssText = style; });
      }
      for (const [key, getter] of [
        ["clientWidth", function(this: HTMLElement) { return rectFor(this).width; }],
        ["clientHeight", function(this: HTMLElement) { return rectFor(this).height; }],
        ["clientLeft", () => 0], ["clientTop", () => 0],
      ] as const) {
        const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
        Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: getter });
        restore.push(() => { if (previous) Object.defineProperty(HTMLElement.prototype, key, previous); else Reflect.deleteProperty(HTMLElement.prototype, key); });
      }
      const transcript = doc.createElement("div"); transcript.dataset.testid = "floating-voice-conversation-transcript";
      transcript.style.overflowY = "auto";
      transcript.style.position = "static";
      Object.defineProperty(transcript, "scrollHeight", { configurable: true,
        get: () => optionElements.length ? 96 : transcript.clientHeight });
      card.append(transcript); emptyTranscript = transcript;
      for (const { role, element } of targets) element.setAttribute("data-voice-layer-target", role);
      rel.set(card, new DOMRect(0, 0, 260, 200)); rel.set(status, new DOMRect(8, 8, 104, 32));
      rel.set(move, new DOMRect(158, 8, 44, 44)); rel.set(close, new DOMRect(208, 8, 44, 44));
      rel.set(stop, new DOMRect(8, 54, 120, 44)); rel.set(transcript, new DOMRect(8, 100, 244, 48));
      rel.set(composer, new DOMRect(8, 150, 190, 44)); rel.set(send, new DOMRect(208, 150, 44, 44));
      const identity = {};
      let current: object | null = identity;
      const read = () => current;
      return { input: { ...input, checkedEmptyContinuation: identity, readCheckedEmptyContinuation: read },
        add, heading, guidance, transcript, retire: () => { current = null; }, replace: (token: object) => { current = token; },
        setLabelFragments: (label: HTMLElement, fragments: readonly DOMRect[]) => { emptyLabels.set(label, fragments); },
        addOptions: () => {
          const details = doc.createElement("div"); details.dataset.testid = "floating-voice-conversation-details"; details.tabIndex = -1;
          const speed = doc.createElement("input"); speed.type = "range"; speed.setAttribute("data-voice-layer-option", "reading-speed");
          const voice = doc.createElement("select"); voice.setAttribute("data-voice-layer-option", "reading-voice");
          details.style.position = "static"; details.style.overflow = "visible";
          speed.style.position = "static"; voice.style.position = "static";
          details.append(speed, voice); transcript.append(details); optionElements.push(speed, voice);
          // In the pinned synthetic DOM, closest('select') returns the backing receiver
          // rather than its Proxy. Only its exact native self may alias fixture geometry.
          const receiver = voice.closest("select");
          if (!(receiver instanceof HTMLSelectElement) || !voice.isSameNode(receiver) ||
              receiver.ownerDocument !== doc || receiver.parentElement !== details ||
              receiver.getAttribute("data-voice-layer-option") !== "reading-voice") throw new Error("Missing exact synthetic select receiver");
          geometryReceivers.set(receiver, voice);
          rel.set(speed, new DOMRect(8, 100, 244, 44)); rel.set(voice, new DOMRect(8, 148, 244, 44));
          return { details, speed, voice };
        } };
    },
    coverEdge: () => { edgeCovered = true; },
    dispose: () => { root.remove(); card.remove(); avatar.remove(); for (const reset of restore.reverse()) reset(); } };
}

describe("independent floating Ambient conversation card geometry", () => {
  test("checked empty compact card uses measured real blank space, never inactive prose or stale continuation", () => {
    const f = fixture();
    try {
      const empty = f.checkedEmpty();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", stage: "editor-surfaces" });
      const placed = measure(empty.input);
      if (placed.kind !== "placed") throw new Error("Expected synthetic blank-side compact card");
      expect(placed.overlapsInactiveProse).toBe(false);
      expect(placed.rect.width).toBe(260);
      expect(placed.rect.x + placed.rect.width).toBeLessThan(empty.heading.getBoundingClientRect().x);
      expect(verify(empty.input, placed)).toBe(false);
      f.paint(placed);
      expect(verify(empty.input, placed)).toBe(true);
      expect(document.elementFromPoint(430, 192) === empty.add).toBe(true);
      const nextIdentity = {};
      empty.replace(nextIdentity);
      expect(verify(empty.input, placed)).toBe(false);
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "continuation-start" });
      const rebound = { ...empty.input, checkedEmptyContinuation: nextIdentity };
      const next = measure(rebound);
      expect(next).toMatchObject({ kind: "placed", overlapsInactiveProse: false });
      expect(sameSlot(placed, next)).toBe(false);
      empty.retire();
      expect(verify(rebound, next)).toBe(false);
    } finally { f.dispose(); }
  });

  test("checked empty Options only admit exact native invokers fully exposed in their current transcript", () => {
    const f = fixture();
    try {
      const empty = f.checkedEmpty(), { details, speed, voice } = empty.addOptions();
      expect(speed.getBoundingClientRect()).toMatchObject({ x: 8, y: 100, width: 244, height: 44 });
      expect(voice.getBoundingClientRect()).toMatchObject({ x: 8, y: 148, width: 244, height: 44 });
      expect(voice.getClientRects()).toHaveLength(1);
      const placed = measure(empty.input);
      if (placed.kind !== "placed") throw new Error("Missing synthetic empty Options placement");
      f.paint(placed);
      expect(verifyInteraction(empty.input, placed, speed)).toBe(true);
      expect(verifyInteraction(empty.input, placed, voice)).toBe(false);
      // A target beyond the exact logical scroll extent is not a scroll-owned invoker.
      f.resizeTarget(voice, new DOMRect(8, 220, 244, 44));
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "option-reach" });
      f.resizeTarget(voice, new DOMRect(8, 148, 244, 44));
      details.style.overflowY = "auto";
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "option-reach" });
      details.style.overflowY = "visible";
      // Scrolling reveals the other exact control; actual scrollTop and modeled rect
      // displacement must agree, without placement or owner substitution.
      expect(empty.transcript.scrollHeight).toBe(96);
      empty.transcript.scrollTop = 48;
      expect(empty.transcript.scrollTop).toBe(48);
      f.resizeTarget(speed, new DOMRect(8, 52, 244, 44));
      f.resizeTarget(voice, new DOMRect(8, 100, 244, 44));
      expect(voice.getBoundingClientRect()).toMatchObject({ y: placed.rect.y + 100, width: 244, height: 44 });
      expect(verifyInteraction(empty.input, placed, speed)).toBe(false);
      expect(verifyInteraction(empty.input, placed, voice)).toBe(true);
      const unknown = document.createElement("button");
      details.append(unknown);
      expect(verifyInteraction(empty.input, placed, voice)).toBe(false);
      unknown.remove();
      empty.retire();
      expect(verifyInteraction(empty.input, placed, voice)).toBe(false);
    } finally { f.dispose(); }
  });

  test("checked empty compact no-fit refuses clipped Add, actual editor, and undersized transcript or Stop", () => {
    const f = fixture();
    try {
      const empty = f.checkedEmpty();
      const placed = measure(empty.input);
      expect(placed).toMatchObject({ kind: "placed" });
      f.paint(placed);
      expect(verify(empty.input, placed)).toBe(true);
      f.fixed.set(empty.add, new DOMRect(350, 300, 160, 44));
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "add-exposure" });
      f.fixed.set(empty.add, new DOMRect(350, 170, 160, 44));
      f.outer.append(f.inner);
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "manuscript-present" });
      f.inner.remove();
      f.resizeTarget(empty.transcript, new DOMRect(8, 100, 244, 40));
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "transcript-minimum" });
      f.resizeTarget(empty.transcript, new DOMRect(8, 100, 244, 48));
      const message = document.createElement("p"); message.dataset.testid = "floating-voice-human-message";
      empty.transcript.append(message);
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "transcript-minimum" });
      message.remove();
      f.resizeTarget(f.stop, new DOMRect(8, 54, 120, 40));
      expect(measure(empty.input)).toMatchObject({ kind: "no-fit", stage: "target-bounds-turn-stop" });
    } finally { f.dispose(); }
  });

  test("checked empty editor-surfaces keeps the first finite structural refusal without changing admission", () => {
    const f = fixture();
    try {
      const empty = f.checkedEmpty();
      const refusal = (emptySurfaceRefusal: string) =>
        expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal });
      expect(measure(empty.input)).toMatchObject({ kind: "placed" });
      const ordinary = measure(f.input);
      expect(ordinary).toMatchObject({ kind: "no-fit", stage: "editor-surfaces" });
      expect(ordinary).not.toHaveProperty("emptySurfaceRefusal");
      const extra = document.createElement("div");
      const card = empty.add.parentElement;
      if (!card) throw new Error("Missing synthetic empty card");
      card.append(extra);
      refusal("empty-shell");
      extra.remove();
      empty.add.type = "submit";
      refusal("empty-child");
      empty.add.type = "button";
      f.outer.style.transform = "translateX(1px)";
      refusal("ancestor-style");
      f.outer.style.transform = "none";
      f.fixed.set(f.outer, new DOMRect(16, 60, 0, 252));
      refusal("ancestor-client");
      f.fixed.set(f.outer, new DOMRect(600, 60, 536, 252));
      refusal("outer-available");
      f.fixed.set(f.outer, new DOMRect(16, 60, 536, 252));
      const before = empty.heading.textContent;
      empty.heading.textContent = "";
      refusal("label-exposure");
      empty.heading.textContent = before;
      f.fixed.set(empty.heading, new DOMRect(316, 80, 60, 20));
      refusal("label-fragments-heading-outside-label");
      f.fixed.set(empty.heading, new DOMRect(316, 80, 218, 20));
      empty.setLabelFragments(empty.heading, []);
      refusal("label-fragments-heading-count");
      empty.setLabelFragments(empty.heading, [new DOMRect(328, 82, 0, 16)]);
      refusal("label-fragments-heading-shape");
      empty.setLabelFragments(empty.heading, [new DOMRect(328, 82, 130, 16)]);
      empty.setLabelFragments(empty.guidance, []);
      refusal("label-fragments-guidance-count");
      empty.setLabelFragments(empty.guidance, [new DOMRect(326, 116, 184, 0)]);
      refusal("label-fragments-guidance-shape");
      empty.setLabelFragments(empty.guidance, [new DOMRect(326, 110, 184, 18)]);
      refusal("label-fragments-guidance-outside-label");
      empty.setLabelFragments(empty.guidance, [new DOMRect(326, 116, 184, 18)]);
      expect(measure(empty.input)).toMatchObject({ kind: "placed" });
      f.resizeTarget(empty.transcript, new DOMRect(8, 100, 244, 0));
      refusal("transcript-shape");
      f.resizeTarget(empty.transcript, new DOMRect(8, 100, 244, 48));
      const identity = empty.input.checkedEmptyContinuation;
      let reads = 0;
      const changed = { ...empty.input, readCheckedEmptyContinuation: () => ++reads === 1 ? identity : null };
      expect(measure(changed)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal: "continuation-end" });
      expect(reads).toBe(2);
      expect(measure(empty.input)).toMatchObject({ kind: "placed" });
    } finally { f.dispose(); }
  });

  test("checked empty editor-surfaces preserves exact finite Options refusal categories", () => {
    const f = fixture();
    try {
      const empty = f.checkedEmpty();
      const refusal = (emptySurfaceRefusal: string) =>
        expect(measure(empty.input)).toMatchObject({ kind: "no-fit", reason: "unqualified", stage: "editor-surfaces", emptySurfaceRefusal });
      const duplicate = [document.createElement("div"), document.createElement("div")];
      for (const node of duplicate) {
        node.dataset.testid = "floating-voice-conversation-details";
        empty.transcript.append(node);
      }
      refusal("options-wrapper");
      for (const node of duplicate) node.remove();
      empty.transcript.style.overflowY = "visible";
      refusal("options-client");
      empty.transcript.style.overflowY = "auto";
      const controls = Array.from({ length: 129 }, () => document.createElement("button"));
      f.card.append(...controls);
      refusal("options-controls");
      for (const control of controls) control.remove();
      const { details, speed } = empty.addOptions();
      const unknown = document.createElement("button");
      details.append(unknown);
      refusal("option-identity");
      unknown.remove();
      speed.type = "text";
      refusal("option-kind");
      speed.type = "range";
      f.resizeTarget(speed, new DOMRect(8, 100, 43, 44));
      refusal("option-bounds");
      f.resizeTarget(speed, new DOMRect(8, 100, 244, 44));
      const placed = measure(empty.input);
      if (placed.kind !== "placed") throw new Error("Missing synthetic checked-empty card");
      f.paint(placed);
      f.coverTarget(speed);
      refusal("option-paint");
      f.coverTarget(null);
      expect(verify(empty.input, placed)).toBe(true);
    } finally { f.dispose(); }
  });

  test("explicit expanded bubbles can cover inactive background only when no text-free placement fits", () => {
    const f = fixture();
    try {
      expect(measure({ ...f.input, allowInactiveProseOverlap: false })).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      const placed = measure(f.input);
      expect(placed).toMatchObject({ kind: "placed", overlapsInactiveProse: true,
        rect: { x: 77, y: 60, width: 300, height: 220 } });
      expect(verify(f.input, placed)).toBe(false); // hidden measurement is not a painted receipt.
      f.paint(placed);
      expect(verify(f.input, placed)).toBe(true);
      f.selectCard();
      expect(verify(f.input, placed)).toBe(true); // selecting the same card's words does not evict its owner.
      expect(verify({ ...f.input, owner: {} }, placed)).toBe(false);
      expect(verify({ ...f.input, layoutRevision: {} }, placed)).toBe(false);
      expect(verify({ ...f.input, expandedIntent: {} }, placed)).toBe(false);
      expect(verify(f.input, { ...placed })).toBe(false); // copy is not minted actual measurement.
      expect(verify({ ...f.input, targets: f.input.targets.filter((x) => x.role !== "turn-stop") }, placed)).toBe(false);
      f.stop.disabled = true;
      expect(verify(f.input, placed)).toBe(false); // never hide a real independent Stop.
    } finally { f.dispose(); }
  });

  test("same physical measured slot permits fresh full paint verification after unrelated protection changes only", () => {
    const f = fixture(true);
    try {
      const previous = measure(f.input);
      expect(previous.kind).toBe("placed");
      f.paint(previous);
      expect(verify(f.input, previous)).toBe(true);
      f.addHeaderControl();
      const current = measure(f.input);
      if (previous.kind !== "placed" || current.kind !== "placed") throw new Error("Expected measured same slot");
      expect(previous.signature === current.signature).toBe(false);
      expect(sameSlot(previous, current)).toBe(true);
      // Old paint evidence is NOT accepted. The actual fresh full proof is mandatory.
      expect(verify(f.input, previous)).toBe(false);
      expect(verify(f.input, current)).toBe(true);
      expect(sameSlot(previous, { ...current })).toBe(false);
      let readForged = false;
      const forged = { get kind() { readForged = true; return "placed"; } } as unknown as AmbientConversationLayerPlacement;
      expect(sameSlot(current, forged)).toBe(false);
      expect(readForged).toBe(false);
      expect(sameSlot(current, measure({ ...f.input, owner: {} }))).toBe(false);
      expect(sameSlot(current, measure({ ...f.input, layoutRevision: {} }))).toBe(false);
      expect(sameSlot(current, measure({ ...f.input, expandedIntent: {} }))).toBe(false);
      f.resizeTarget(f.menu, new DOMRect(148, 58, 120, 44));
      const changedTarget = measure(f.input);
      expect(changedTarget.kind).toBe("placed");
      expect(sameSlot(current, changedTarget)).toBe(false);
      f.resizeTarget(f.menu, new DOMRect(148, 60, 120, 44));
      f.scrollProseOut();
      const strict = measure(f.input);
      expect(strict).toMatchObject({ kind: "placed", overlapsInactiveProse: false });
      expect(sameSlot(current, strict)).toBe(false);
      f.addRealControl();
      const blocked = measure(f.input);
      expect(blocked.kind).toBe("no-fit");
      expect(sameSlot(current, blocked)).toBe(false);
    } finally { f.dispose(); }
    const replaced = fixture(true);
    try {
      const before = measure(replaced.input);
      if (before.kind !== "placed") throw new Error("Expected checked synthetic menu slot");
      const node = replaced.replaceMenu();
      const after = measure({ ...replaced.input, targets: replaced.input.targets.map(target =>
        target.role === "menu-toggle" ? { role: target.role, element: node } : target) });
      if (after.kind !== "placed") throw new Error("Expected replacement measurement");
      expect(before.slotSignature).toBe(after.slotSignature);
      expect(sameSlot(before, after)).toBe(false);
    } finally { replaced.dispose(); }
  });

  test("finite geometry stages diagnose the actual refusal without weakening any paint gate", () => {
    const f = fixture();
    try {
      expect(measure({ ...f.input, allowInactiveProseOverlap: false }))
        .toMatchObject({ kind: "no-fit", reason: "protected-space", stage: "overlap-refused" });
      f.blockSelection();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space", stage: "protected-space" });
      expect(measure({ ...f.input, targets: f.input.targets.filter((target) => target.role !== "move") }))
        .toMatchObject({ kind: "no-fit", reason: "invalid-geometry", stage: "collapse-controls" });
    } finally { f.dispose(); }
    const bounded = fixture();
    try {
      bounded.overflowProse();
      expect(measure(bounded.input)).toMatchObject({ kind: "no-fit", reason: "protected-space", stage: "strict-search-bound" });
    } finally { bounded.dispose(); }
    const painted = fixture();
    try {
      const stages: AmbientConversationGeometryStage[] = [];
      const report = (stage: AmbientConversationGeometryStage) => stages.push(stage);
      const placed = measure(painted.input);
      expect(placed.kind).toBe("placed");
      expect(verify(painted.input, placed, report)).toBe(false);
      expect(stages.splice(0)).toEqual(["paint-card-bounds"]);
      painted.paint(placed);
      expect(verify(painted.input, placed, report)).toBe(true);
      expect(stages).toEqual([]);
      expect(verify({ ...painted.input, owner: {} }, placed, report)).toBe(false);
      expect(stages.splice(0)).toEqual(["paint-owner"]);
      expect(verify(painted.input, { ...placed }, report)).toBe(false);
      expect(stages.splice(0)).toEqual(["paint-receipt"]);
      painted.stop.disabled = true;
      expect(verify(painted.input, placed, report)).toBe(false);
      expect(stages.splice(0)).toEqual(["paint-target-exposure-turn-stop"]);
      expect(verify(painted.input, placed, () => { throw new Error("Synthetic diagnostic failure"); })).toBe(false);
      painted.stop.disabled = false;
      painted.coverEdge();
      expect(verify(painted.input, placed, report)).toBe(false);
      expect(stages.splice(0)).toEqual(["paint-card-hit"]);
    } finally { painted.dispose(); }
  });

  test("exact programmatic CodeMirror scrollDOM no longer masquerades as an inactive visible control", () => {
    const f = fixture();
    try {
      f.ownScroll();
      f.avatar.focus();
      expect(measure({ ...f.input, allowInactiveProseOverlap: false })).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      const placed = measure(f.input);
      expect(placed).toMatchObject({ kind: "placed", overlapsInactiveProse: true });
      f.paint(placed);
      expect(verify(f.input, placed)).toBe(true);
      f.inner.focus();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.avatar.focus();
      f.setComposing(true);
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.setComposing(null);
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.setComposing(false);
      f.unknownSelection();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.ownScroll();
      for (const unknown of [undefined, null, 0, "false"]) {
        f.uncertainRange(unknown);
        expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      }
      f.uncertainRange(false);
      f.inner.setAttribute("role", "button");
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.inner.removeAttribute("role");
      f.inner.tabIndex = 0;
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.ownScroll();
      f.addRealControl();
      const refused = measure(f.input);
      expect(refused).toMatchObject({ kind: "no-fit", reason: "protected-space", stage: "protected-space",
        diagnostic: { card: [304, 224], safe: [384, 848], target: null,
          obstacles: expect.arrayContaining([expect.objectContaining({ kind: "control", count: 1 })]) } });
    } finally { f.dispose(); }
    const caret = fixture();
    try {
      caret.ownScroll();
      caret.avatar.focus();
      caret.caret();
      expect(measure(caret.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
    } finally { caret.dispose(); }
  });

  test("actual menu and reading toggles require their own complete 44px exposed button; bounds telemetry is coarse only", () => {
    const f = fixture(true);
    try {
      const stages: AmbientConversationGeometryStage[] = [];
      const report = (stage: AmbientConversationGeometryStage) => stages.push(stage);
      const placed = measure(f.input);
      expect(placed.kind).toBe("placed");
      f.paint(placed);
      expect(verify(f.input, placed, report)).toBe(true);
      for (const [element, role, bounds] of [
        [f.menu, "menu-toggle", new DOMRect(148, 60, 120, 44)],
        [f.reading, "reading-toggle", new DOMRect(12, 106, 44, 44)]
      ] as const) {
        element.disabled = true;
        expect(verify(f.input, placed, report)).toBe(false);
        expect(stages.splice(0)).toEqual([`paint-target-exposure-${role}`]);
        element.disabled = false;
        f.coverTarget(element);
        expect(verify(f.input, placed, report)).toBe(false);
        expect(stages.splice(0)).toEqual([`paint-target-exposure-${role}`]);
        f.coverTarget(null);
        expect(verify(f.input, placed, report)).toBe(true);
        f.resizeTarget(element, new DOMRect(bounds.x, bounds.y, 43, bounds.height));
        expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "invalid-geometry", stage: `target-bounds-${role}`,
          diagnostic: { card: [304, 224], safe: [384, 848], target: [Math.round(bounds.x / 8) * 8, Math.round(bounds.y / 8) * 8, 40, 48], obstacles: [] } });
        expect(verify(f.input, placed, report)).toBe(false);
        expect(stages.splice(0)).toEqual([`target-bounds-${role}`]);
        f.resizeTarget(element, bounds);
        expect(verify(f.input, placed, report)).toBe(true);
      }
    } finally { f.dispose(); }
  });

  test("active editor focus and actual selection cannot be covered by an expanded overlay", () => {
    const f = fixture();
    try {
      f.editor.focus();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.avatar.focus();
      f.blockSelection();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
    } finally { f.dispose(); }
  });

  test("independent card placement can move to an actual alternate corner and remains fully hit tested", () => {
    const f = fixture();
    try {
      const input = { ...f.input, preferredCorner: "bottom-left" as const };
      const placed = measure(input);
      expect(placed).toMatchObject({ kind: "placed", overlapsInactiveProse: true,
        rect: { x: 4, y: 566, width: 300, height: 220 } });
      f.paint(placed);
      expect(verify(input, placed)).toBe(true);
      f.coverEdge();
      expect(verify(input, placed)).toBe(false);
    } finally { f.dispose(); }
  });

  test("wide explicit open may overlap inactive prose only after strict no-fit and a live noncomposing receipt", () => {
    const f = fixture();
    try {
      f.setViewport(1000, 852);
      expect(measure({ ...f.input, allowInactiveProseOverlap: false })).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      const { readEditorComposing, ...withoutComposition } = f.input;
      expect(typeof readEditorComposing).toBe("function");
      expect(measure(withoutComposition)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.setComposing(null);
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.setComposing(true);
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      f.setComposing(false);
      const placed = measure(f.input);
      expect(placed).toMatchObject({ kind: "placed", overlapsInactiveProse: true,
        rect: { x: 684, y: 60, width: 300, height: 220 } });
      f.paint(placed);
      expect(verify(f.input, placed)).toBe(true);
      expect(verify({ ...f.input, readEditorComposing: () => false }, placed)).toBe(false);
      f.setComposing(true);
      expect(verify(f.input, placed)).toBe(false);
      f.setComposing(false);
      f.editor.focus();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
    } finally { f.dispose(); }
  });

  test("an unknown strict fit from too many visible fragments cannot become inactive-prose overlap", () => {
    const f = fixture();
    try {
      f.overflowProse();
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
    } finally { f.dispose(); }
  });

  test("expanded card needs separate real Move and Close controls before a placement can qualify", () => {
    const f = fixture();
    try {
      for (const role of ["move", "close"] as const) {
        const targets = f.input.targets.filter((x) => x.role !== role);
        expect(measure({ ...f.input, targets })).toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      }
      expect(measure({ ...f.input, targets: f.input.targets.filter((x) => x.role === "status") }))
        .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
    } finally { f.dispose(); }
  });

  test("protected activity has truthful blocked collapse, not fake Close, and cannot cover inactive prose", () => {
    const f = fixture();
    try {
      f.close.hidden = true; f.blocked.hidden = false;
      const targets = [...f.input.targets.filter((x) => x.role !== "close"),
        { role: "collapse-blocked" as const, element: f.blocked }];
      const active = { ...f.input, collapseAllowed: false, targets };
      expect(measure(active)).toMatchObject({ kind: "no-fit", reason: "protected-space" });
      expect(measure({ ...active, targets: f.input.targets })).toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      f.scrollProseOut();
      const placed = measure(active);
      expect(placed).toMatchObject({ kind: "placed", overlapsInactiveProse: false });
      f.paint(placed);
      expect(verify(active, placed)).toBe(true);
      expect(verify({ ...active, collapseAllowed: true }, placed)).toBe(false);
      f.stop.disabled = true;
      expect(verify(active, placed)).toBe(false);
    } finally { f.dispose(); }
  });

  test("one physical control cannot stand in for both independent Stop roles or noninteractive status", () => {
    const f = fixture();
    try {
      expect(measure({ ...f.input, targets: [...f.input.targets, { role: "listening-stop", element: f.stop }] }))
        .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      expect(measure({ ...f.input, targets: [{ role: "status", element: f.close }] }))
        .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      expect(measure({ ...f.input, targets: [{ role: "composer", element: f.close }] }))
        .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      const status = f.input.targets[0]?.element;
      if (!status) throw new Error("Missing synthetic status");
      expect(measure({ ...f.input, targets: [{ role: "turn-stop", element: status }] }))
        .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      expect(measure(f.input)).toMatchObject({ kind: "placed" });
    } finally { f.dispose(); }
  });

  test("competing modal, native-unqualified viewport or malformed target cannot float or suppress fallback", () => {
    const f = fixture();
    const modal = document.createElement("div");
    try {
      modal.setAttribute("role", "dialog"); document.body.append(modal);
      f.fixed.set(modal, new DOMRect(50, 50, 250, 250));
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "blocking-modal" });
      modal.remove();
      expect(measure({ ...f.input, expandedIntent: null as unknown as object })).toMatchObject({ kind: "no-fit", reason: "unqualified" });
      expect(measure({ ...f.input, targets: [...f.input.targets, f.input.targets[0]!] })).toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      expect(measure({ ...f.input, targets: Array(1) })).toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
      const desktop = window as unknown as { studio: { platform: string } };
      desktop.studio.platform = "darwin";
      expect(measure(f.input)).toMatchObject({ kind: "no-fit", reason: "unqualified" });
    } finally { modal.remove(); f.dispose(); }
  });
});
