import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mountDom, unmountDom } from "./support/dom";
import type { AmbientConversationGeometryStage, AmbientConversationLayerInput, AmbientConversationLayerPlacement } from "@ai-book-studio/app/lib/ambient-conversation-placement";

let measure!: typeof import("@ai-book-studio/app/lib/ambient-conversation-placement").measureAmbientConversationLayer;
let verify!: typeof import("@ai-book-studio/app/lib/ambient-conversation-placement").verifyAmbientConversationLayerPaint;
beforeAll(async () => {
  await mountDom();
  ({ measureAmbientConversationLayer: measure, verifyAmbientConversationLayerPaint: verify } =
    await import("@ai-book-studio/app/lib/ambient-conversation-placement"));
});
afterAll(async () => { await unmountDom(); });

/** Synthetic actual mounted DOM ownership/offsets, not native or browser paint evidence. */
function fixture() {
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
  card.append(status, close, blocked, move, stop, composer, send); doc.body.append(avatar, card);

  const targets: AmbientConversationLayerInput["targets"] = [
    { role: "status", element: status }, { role: "close", element: close }, { role: "move", element: move },
    { role: "turn-stop", element: stop }, { role: "composer", element: composer }, { role: "send", element: send }
  ];
  let composing: boolean | null = false;
  const input: AmbientConversationLayerInput = { owner: {}, layoutRevision: {}, expandedIntent: {},
    anchor, avatar, card, targets, allowInactiveProseOverlap: true, collapseAllowed: true, readEditorComposing: () => composing };
  let cardX = 0, cardY = 0, selectionBlocks = false, cardSelection = false, edgeCovered = false;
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
    [send, new DOMRect(236, 154, 44, 48)]
  ]);
  const rectFor = (el: Element) => {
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
    return (this.collapsed ? [new DOMRect(200, 120, 0, 22)] : prose) as unknown as DOMRectList;
  });
  override(doc, "getSelection", () => selectionBlocks
    ? { rangeCount: 1, getRangeAt: () => ({ getClientRects: () => [new DOMRect(16, 60, 361, 720)] }) }
    : cardSelection ? { rangeCount: 1, getRangeAt: () => ({ startContainer: status, endContainer: status,
       getClientRects: () => [rectFor(status)] }) } : null);
  override(doc, "elementFromPoint", (x: number, y: number) => {
    if (within(rectFor(avatar), x, y)) return avatar;
    if (card.style.visibility !== "hidden" && within(rectFor(card), x, y)) {
      if (edgeCovered && x <= cardX + 2.5) return editor;
      for (const { element } of targets) if (within(rectFor(element), x, y)) return element;
      return card;
    }
    return editor;
  });
  function paint(value: AmbientConversationLayerPlacement) {
    if (value.kind !== "placed") throw new Error("Missing synthetic placed card");
    cardX = value.rect.x; cardY = value.rect.y;
    card.style.visibility = "visible"; card.removeAttribute("inert");
  }
  return { input, avatar, card, editor, stop, close, blocked, nav, fixed, paint,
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
    coverEdge: () => { edgeCovered = true; },
    dispose: () => { root.remove(); card.remove(); avatar.remove(); for (const reset of restore.reverse()) reset(); } };
}

describe("independent floating Ambient conversation card geometry", () => {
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
