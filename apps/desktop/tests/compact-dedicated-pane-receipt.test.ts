import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mountDom, unmountDom } from "./support/dom";
import type { CompactDedicatedPaneInput, CompactDedicatedPaneReceipt } from "@ai-book-studio/app/lib/compact-dedicated-pane-receipt";

let measureCompactDedicatedPane!: typeof import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt").measureCompactDedicatedPane;
let verifyCompactDedicatedPaneInteraction!: typeof import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt").verifyCompactDedicatedPaneInteraction;
beforeAll(async () => {
  await mountDom();
  ({ measureCompactDedicatedPane, verifyCompactDedicatedPaneInteraction } = await import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt"));
});
afterAll(async () => { await unmountDom(); });

function mounted() {
  const doc = document, root = doc.createElement("div"), anchor = doc.createElement("section"), pane = doc.createElement("aside");
  root.id = "root"; root.append(anchor);
  pane.dataset.testid = "compact-conversation-pane"; pane.setAttribute("role", "dialog"); pane.setAttribute("aria-modal", "true");
  const transcript = doc.createElement("div"), details = doc.createElement("div"), messages = doc.createElement("div");
  transcript.dataset.testid = "compact-conversation-transcript"; details.dataset.testid = "compact-conversation-details";
  details.id = "synthetic-compact-details"; details.hidden = true;
  messages.dataset.testid = "floating-voice-conversation-messages"; messages.setAttribute("role", "log"); messages.setAttribute("aria-live", "polite");
  transcript.append(details, messages);
  const status = doc.createElement("div"), close = doc.createElement("button"), menu = doc.createElement("button");
  const composer = doc.createElement("input"), send = doc.createElement("button"), stop = doc.createElement("button"),
    blocked = doc.createElement("div"), alert = doc.createElement("div");
  status.textContent = "Synthetic current status"; close.textContent = "Close"; menu.textContent = "Options"; send.textContent = "Send";
  stop.textContent = "Stop"; blocked.textContent = "Finish current work before closing"; alert.textContent = "Start unconfirmed";
  for (const b of [close, menu, send, stop]) b.type = "button";
  composer.type = "text"; composer.setAttribute("aria-label", "Synthetic composer");
  menu.setAttribute("aria-expanded", "false"); menu.setAttribute("aria-controls", details.id);
  const speed = doc.createElement("input"), voice = doc.createElement("select");
  speed.type = "range"; speed.dataset.compactConversationOption = "reading-speed";
  voice.dataset.compactConversationOption = "reading-voice"; details.append(speed, voice);
  const populated = doc.createElement("div"); populated.dataset.testid = "floating-voice-human-message";
  populated.textContent = "Synthetic local words";
  const role = (element: HTMLElement, value: CompactDedicatedPaneInput["targets"][number]["role"]) => {
    element.setAttribute("data-compact-conversation-target", value);
    return { role: value, element };
  };
  const statusTarget = role(status, "status");
  const base = [statusTarget, role(close, "close"), role(menu, "menu-toggle"), role(composer, "composer"), role(send, "send")];
  const stopTarget = role(stop, "turn-stop"), blockedTarget = role(blocked, "collapse-blocked"), alertTarget = role(alert, "alert");
  pane.append(status, close, transcript, menu, composer, send);
  doc.body.append(root, pane);
  const restore: Array<() => void> = [];
  function override(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
    const prior = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, configurable: true });
    restore.push(() => { if (prior) Object.defineProperty(target, key, prior); else Reflect.deleteProperty(target, key); });
  }
  const styled = [doc.documentElement, doc.body, root, anchor, pane, transcript, details, messages, status, close, menu, composer, send,
    stop, blocked, alert, speed, voice, populated];
  for (const n of styled) {
    const old = n.style.cssText;
    n.style.visibility = "visible"; n.style.opacity = "1"; n.style.overflow = "visible"; n.style.position = "static";
    n.style.pointerEvents = "auto"; n.style.display = "block";
    restore.push(() => { n.style.cssText = old; });
  }
  root.style.padding = "0px"; pane.style.position = "fixed"; transcript.style.overflowY = "auto"; transcript.style.overflowX = "hidden";
  const boxes = new Map<HTMLElement, DOMRect>([
    [doc.documentElement, new DOMRect(0, 0, 568, 320)], [doc.body, new DOMRect(0, 0, 568, 320)],
    [root, new DOMRect(0, 0, 568, 320)], [anchor, new DOMRect(0, 0, 568, 320)],
    [pane, new DOMRect(16, 12, 536, 296)], [status, new DOMRect(28, 20, 350, 44)],
    [close, new DOMRect(494, 20, 44, 44)], [blocked, new DOMRect(410, 20, 128, 44)],
    [transcript, new DOMRect(28, 74, 512, 120)], [details, new DOMRect(28, 74, 512, 180)],
    [menu, new DOMRect(28, 204, 100, 44)], [composer, new DOMRect(142, 204, 276, 44)],
    [send, new DOMRect(430, 204, 100, 44)], [stop, new DOMRect(28, 256, 120, 44)],
    [alert, new DOMRect(28, 256, 120, 44)], [populated, new DOMRect(36, 82, 180, 32)],
  ]);
  const rect = (n: HTMLElement): DOMRect => {
    if (!n.isConnected || n.closest("[hidden]")) return new DOMRect();
    if (n === speed) return new DOMRect(36, 82 - transcript.scrollTop, 180, 44);
    if (n === voice) return new DOMRect(36, 210 - transcript.scrollTop, 180, 44);
    return boxes.get(n) ?? new DOMRect();
  };
  const inRect = (r: DOMRect, x: number, y: number) => x >= r.x && x < r.right && y >= r.y && y < r.bottom;
  let obscure: HTMLElement | null = null;
  let obscureEdge: HTMLElement | null = null;
  let transcriptCover: HTMLElement | null = null;
  override(HTMLElement.prototype, "getBoundingClientRect", { value: function(this: HTMLElement) { return rect(this); } });
  override(HTMLElement.prototype, "getClientRects", { value: function(this: HTMLElement) {
    const r = rect(this); return r.width > 0 && r.height > 0 ? [r] : [];
  } });
  // The modeled select is a native Happy DOM Proxy whose inherited methods bind
  // to its backing target, not the retained public node used by rect().
  // Keep the exact same geometry model on this one physical fixture element.
  override(voice, "getBoundingClientRect", { value: () => rect(voice) });
  override(voice, "getClientRects", { value: () => {
    const r = rect(voice); return r.width > 0 && r.height > 0 ? [r] : [];
  } });
  override(HTMLElement.prototype, "clientWidth", { get: function(this: HTMLElement) { return rect(this).width; } });
  override(HTMLElement.prototype, "clientHeight", { get: function(this: HTMLElement) { return rect(this).height; } });
  override(HTMLElement.prototype, "clientLeft", { get: () => 0 });
  override(HTMLElement.prototype, "clientTop", { get: () => 0 });
  override(HTMLElement.prototype, "scrollHeight", { get: function(this: HTMLElement) {
    return this === transcript && !details.hidden ? 180 : rect(this).height;
  } });
  const viewport = { width: 568, height: 320, scale: 1, offsetLeft: 0, offsetTop: 0 };
  override(window, "visualViewport", { value: viewport });
  override(doc, "elementFromPoint", { value: (x: number, y: number) => {
    if (transcriptCover && inRect(rect(transcriptCover), x, y)) return transcriptCover;
    if (obscure && inRect(rect(obscure), x, y)) return root;
    if (obscureEdge) {
      const r = rect(obscureEdge);
      if (inRect(r, x, y) && x < r.x + 3) return root;
    }
    for (const n of [status, close, blocked, menu, composer, send, stop, alert]) if (inRect(rect(n), x, y)) return n;
    if (inRect(rect(transcript), x, y)) {
      for (const n of [speed, voice, populated]) if (inRect(rect(n), x, y)) return n;
      return transcript;
    }
    return inRect(rect(pane), x, y) ? pane : null;
  } });
  const owner = {}, claim = {};
  type Live = { owner: object; claim: object } | null;
  let live: Live = { owner, claim };
  const input = (safety: CompactDedicatedPaneInput["safety"] = "idle"): CompactDedicatedPaneInput => {
    const targets = safety === "idle" ? base : [statusTarget, blockedTarget, ...base.slice(2), safety === "protected" ? stopTarget : alertTarget];
    return { owner, claim, readCurrent: () => live, anchor, pane, safety,
      required: targets.map(t => t.role), targets };
  };
  return { input, boxes, pane, transcript, details, messages, menu, close, composer, send, stop, blocked, alert, speed, voice, populated,
    owner, claim, viewport, setLive: (v: Live) => { live = v; }, obscure: (v: HTMLElement | null) => { obscure = v; },
    obscureEdge: (v: HTMLElement | null) => { obscureEdge = v; },
    coverTranscript: (v: HTMLElement | null) => { transcriptCover = v; },
    cleanup() { root.remove(); pane.remove(); for (const undo of restore.reverse()) undo(); } };
}

function measured(input: CompactDedicatedPaneInput): CompactDedicatedPaneReceipt {
  const receipt = measureCompactDedicatedPane(input);
  if (!receipt) throw new Error("Expected actual synthetic mounted pane receipt");
  return receipt;
}

describe("dedicated compact conversation mounted geometry and interaction receipt", () => {
  test("actual same-owner native targets and current option scroll require fresh receipt; no event/host authority", () => {
    const f = mounted();
    try {
      const input = f.input(), initial = measured(input);
      expect(initial.dispatchAllowed).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(input, initial, f.composer)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, initial, f.close)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, initial, f.speed)).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(input, { ...initial }, f.composer)).toBe(false);
      f.details.hidden = false; f.menu.setAttribute("aria-expanded", "true");
      expect(verifyCompactDedicatedPaneInteraction(input, initial)).toBe(false);
      const voiceRect = f.voice.getBoundingClientRect();
      expect([voiceRect.x, voiceRect.y, voiceRect.width, voiceRect.height, f.voice.getClientRects().length]).toEqual([36, 210, 180, 44, 1]);
      const options = measured(input);
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.speed)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.voice)).toBe(false);
      f.transcript.scrollTop = 60;
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.voice)).toBe(false);
      const scrolledRect = f.voice.getBoundingClientRect();
      expect([scrolledRect.x, scrolledRect.y, scrolledRect.width, scrolledRect.height, f.voice.getClientRects().length]).toEqual([36, 150, 180, 44, 1]);
      const scrolled = measured(input);
      expect(verifyCompactDedicatedPaneInteraction(input, scrolled, f.voice)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, scrolled, f.speed)).toBe(false);
      f.transcript.scrollTop = 0;
      expect(verifyCompactDedicatedPaneInteraction(input, options)).toBe(false);
    } finally { f.cleanup(); }
  });

  test("native transcript accepts its real descendant content but refuses a painted noninteractive sibling cover", () => {
    const f = mounted();
    try {
      const input = f.input();
      f.messages.append(f.populated);
      expect(document.elementFromPoint(156, 104)).toBe(f.populated);
      const visible = measured(input);
      expect(visible.transcript).toBe(f.transcript);
      const cover = document.createElement("div");
      cover.style.position = "absolute"; cover.style.backgroundColor = "#000"; cover.style.pointerEvents = "auto";
      f.pane.append(cover);
      f.boxes.set(cover, new DOMRect(28, 74, 512, 120));
      f.coverTranscript(cover);
      expect(document.elementFromPoint(284, 134)).toBe(cover);
      expect(f.pane.contains(cover)).toBe(true);
      expect(f.transcript.contains(cover)).toBe(false);
      expect(document.elementFromPoint(280, 226)).toBe(f.composer);
      expect(document.elementFromPoint(516, 42)).toBe(f.close);
      expect(document.elementFromPoint(78, 226)).toBe(f.menu);
      expect(document.elementFromPoint(480, 226)).toBe(f.send);
      expect(measureCompactDedicatedPane(input)).toBeNull();
      expect(verifyCompactDedicatedPaneInteraction(input, visible)).toBe(false);
      f.boxes.set(cover, new DOMRect(28, 74, 3, 120));
      expect(document.elementFromPoint(30, 134)).toBe(cover);
      expect(document.elementFromPoint(284, 134)).toBe(f.transcript);
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.coverTranscript(null); cover.remove();
      expect(measured(input).transcript).toBe(f.transcript);
    } finally { f.cleanup(); }
  });

  test("native composer, range and select cardinal edge hits and offscreen option enabled style are mandatory", () => {
    const f = mounted();
    try {
      const input = f.input();
      measured(input);
      f.obscureEdge(f.composer);
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.obscureEdge(null);
      f.details.hidden = false; f.menu.setAttribute("aria-expanded", "true");
      measured(input);
      f.obscureEdge(f.speed);
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.obscureEdge(null);
      const options = measured(input);
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.voice)).toBe(false);
      f.voice.disabled = true;
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.voice.disabled = false; f.voice.style.pointerEvents = "none";
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.voice.style.pointerEvents = "auto"; f.voice.style.opacity = ".5";
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.voice.style.opacity = "1";
      measured(input);
      f.transcript.scrollTop = 60;
      const exposed = measured(input);
      expect(verifyCompactDedicatedPaneInteraction(input, exposed, f.voice)).toBe(true);
      f.obscureEdge(f.voice);
      expect(measureCompactDedicatedPane(input)).toBeNull();
      expect(verifyCompactDedicatedPaneInteraction(input, exposed, f.voice)).toBe(false);
      f.obscureEdge(null);
      expect(verifyCompactDedicatedPaneInteraction(input, measured(input), f.voice)).toBe(true);
    } finally { f.cleanup(); }
  });

  test("protected Stop and unknown alert remain distinct, with no fabricated Close or alert action", () => {
    const f = mounted();
    try {
      f.close.replaceWith(f.blocked); f.pane.append(f.stop);
      const protectedInput = f.input("protected"), protectedReceipt = measured(protectedInput);
      expect(verifyCompactDedicatedPaneInteraction(protectedInput, protectedReceipt, f.stop)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(protectedInput, protectedReceipt, f.composer)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(protectedInput, protectedReceipt, f.blocked)).toBe(false);
      f.stop.remove();
      expect(measureCompactDedicatedPane(protectedInput)).toBeNull();
      f.pane.append(f.alert);
      const unknown = f.input("unknown"), unknownReceipt = measured(unknown);
      expect(verifyCompactDedicatedPaneInteraction(unknown, unknownReceipt, f.alert)).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(unknown, unknownReceipt, f.composer)).toBe(true);
      f.alert.textContent = "";
      expect(measureCompactDedicatedPane(unknown)).toBeNull();
    } finally { f.cleanup(); }
  });

  test("actual owner ABA, clipped or obscured native target, populated transcript minimum and foreign modal refuse", () => {
    const f = mounted();
    try {
      const input = f.input(), receipt = measured(input);
      f.setLive(null);
      expect(verifyCompactDedicatedPaneInteraction(input, receipt, f.composer)).toBe(false);
      f.setLive({ owner: f.owner, claim: f.claim });
      expect(verifyCompactDedicatedPaneInteraction(input, receipt, f.composer)).toBe(false);
      const viewportReceipt = measured(input);
      f.viewport.width = 480;
      expect(verifyCompactDedicatedPaneInteraction(input, viewportReceipt)).toBe(false);
      f.viewport.width = 568;
      expect(verifyCompactDedicatedPaneInteraction(input, viewportReceipt)).toBe(false);
      let reads = 0;
      expect(measureCompactDedicatedPane({ ...input, readCurrent: () => ++reads === 1 ? { owner: f.owner, claim: f.claim } : null })).toBeNull();
      f.obscure(f.composer);
      expect(measureCompactDedicatedPane(input)).toBeNull(); f.obscure(null);
      f.composer.readOnly = true; expect(measureCompactDedicatedPane(input)).toBeNull(); f.composer.readOnly = false;
      f.boxes.set(f.close, new DOMRect(494, 20, 43, 44)); expect(measureCompactDedicatedPane(input)).toBeNull();
      f.boxes.set(f.close, new DOMRect(494, 20, 44, 44));
      f.boxes.set(f.transcript, new DOMRect(28, 74, 512, 48));
      expect(measureCompactDedicatedPane(input)).not.toBeNull();
      f.transcript.append(f.populated); expect(measureCompactDedicatedPane(input)).toBeNull();
      f.messages.append(f.populated); expect(measureCompactDedicatedPane(input)).toBeNull();
      f.boxes.set(f.transcript, new DOMRect(28, 74, 512, 64));
      expect(measureCompactDedicatedPane(input)).not.toBeNull();
      const foreign = document.createElement("section");
      foreign.setAttribute("role", "dialog"); foreign.style.visibility = "visible"; foreign.style.opacity = "1";
      document.body.append(foreign); f.boxes.set(foreign, new DOMRect(40, 40, 100, 100));
      try { expect(measureCompactDedicatedPane(input)).toBeNull(); } finally { foreign.remove(); }
    } finally { f.cleanup(); }
  });
});
