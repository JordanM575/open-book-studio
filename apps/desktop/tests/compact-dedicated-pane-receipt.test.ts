import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { CompactDedicatedPaneInput, CompactDedicatedPaneReceipt, CompactDedicatedRecoveryInput } from "@ai-book-studio/app/lib/compact-dedicated-pane-receipt";
import { createCompactConversationRegistry, type CompactConversationRegistryChoice, type CompactDedicatedHandoff } from "@ai-book-studio/app/lib/compact-conversation-registry";

let testing!: typeof import("@testing-library/react/pure");
let NativeSelect!: typeof import("@ai-book-studio/ui/components/native-select").NativeSelect;
let NativeSelectOption!: typeof import("@ai-book-studio/ui/components/native-select").NativeSelectOption;
let measureCompactDedicatedPane!: typeof import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt").measureCompactDedicatedPane;
let verifyCompactDedicatedPaneInteraction!: typeof import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt").verifyCompactDedicatedPaneInteraction;
let verifyCompactDedicatedRecoveryInteraction!: typeof import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt").verifyCompactDedicatedRecoveryInteraction;
beforeAll(async () => {
  testing = await mountDom();
  ({ NativeSelect, NativeSelectOption } = await import("@ai-book-studio/ui/components/native-select"));
  ({ measureCompactDedicatedPane, verifyCompactDedicatedPaneInteraction, verifyCompactDedicatedRecoveryInteraction } = await import("@ai-book-studio/app/lib/compact-dedicated-pane-receipt"));
});
afterAll(async () => { await unmountDom(); });

function mounted() {
  const doc = document, root = doc.createElement("div"), anchor = doc.createElement("section"), pane = doc.createElement("dialog");
  root.id = "root"; root.append(anchor);
  pane.dataset.testid = "compact-conversation-pane"; pane.setAttribute("aria-modal", "true");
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
  const speed = doc.createElement("input"), voiceMount = doc.createElement("div"), retry = doc.createElement("button");
  retry.type = "button"; retry.textContent = "Retry status speech"; retry.dataset.compactConversationOption = "where_am_i";
  speed.type = "range"; speed.dataset.compactConversationOption = "reading-speed";
  details.append(speed, voiceMount);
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
  let selectedVoice = "";
  let authorizeVoiceChoice: (target: HTMLSelectElement) => boolean = () => false;
  const voiceView = testing.render(React.createElement(NativeSelect, { size: "touch", defaultValue: "",
    "aria-label": "Synthetic computer voice", ...{ "data-compact-conversation-option": "reading-voice" },
    onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
      if (authorizeVoiceChoice(event.currentTarget)) selectedVoice = event.target.value;
    } },
    React.createElement(NativeSelectOption, { value: "" }, "Device default"),
    React.createElement(NativeSelectOption, { value: "voice-b" }, "Synthetic voice")), { container: voiceMount });
  const voice = voiceMount.querySelector("select"), voiceWrapper = voice?.parentElement;
  if (!voice || !voiceWrapper) throw new Error("Missing mounted NativeSelect");
  const restore: Array<() => void> = [];
  function override(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
    const prior = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, configurable: true });
    restore.push(() => { if (prior) Object.defineProperty(target, key, prior); else Reflect.deleteProperty(target, key); });
  }
  const styled = [doc.documentElement, doc.body, root, anchor, pane, transcript, details, messages, status, close, menu, composer, send,
    stop, blocked, alert, speed, voiceMount, voiceWrapper, voice, populated, retry];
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
    if (n === retry) return new DOMRect(246, 130 - transcript.scrollTop, 180, 44);
    // Happy DOM has no CSS layout. Bind the modeled geometry to the actual native
    // select's authored minimum, rather than granting its wrapper a fabricated hit.
    if (n === voice) return new DOMRect(36, 210 - transcript.scrollTop, 180, Number.parseFloat(voice.style.minHeight) || 36);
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
      for (const n of [speed, voice, populated, retry]) if (inRect(rect(n), x, y)) return n;
      return transcript;
    }
    return inRect(rect(pane), x, y) ? pane : null;
  } });
  const owner = {}, claim = {}, geometryVisit = {};
  type Live = { owner: object; claim: object; geometryVisit: object; anchor: HTMLElement } | null;
  let live: Live = { owner, claim, geometryVisit, anchor };
  const input = (safety: CompactDedicatedPaneInput["safety"] = "idle"): CompactDedicatedPaneInput => {
    const targets = safety === "idle" ? base : [statusTarget, blockedTarget, ...base.slice(2), safety === "protected" ? stopTarget : alertTarget];
    return { owner, claim, geometryVisit, readCurrent: () => live, anchor, pane, safety,
      required: targets.map(t => t.role), targets };
  };
  const nativeMatches = pane.matches.bind(pane);
  let modal = false;
  override(pane, "matches", { value: (selector: string) => selector === ":modal" ? modal : nativeMatches(selector) });
  return { input, boxes, root, anchor, pane, transcript, details, messages, menu, close, composer, send, stop, blocked, alert, speed, voice, populated, retry,
    selectedVoice: () => selectedVoice, setVoiceChoiceGuard: (guard: typeof authorizeVoiceChoice) => { authorizeVoiceChoice = guard; },
    setModeledModal: (open: boolean) => { modal = open; pane.open = open; },
    owner, claim, geometryVisit, viewport, setLive: (v: Live) => { live = v; }, obscure: (v: HTMLElement | null) => { obscure = v; },
    obscureEdge: (v: HTMLElement | null) => { obscureEdge = v; },
    coverTranscript: (v: HTMLElement | null) => { transcriptCover = v; },
    cleanup() { for (const undo of restore.reverse()) undo(); voiceView.unmount(); root.remove(); pane.remove(); } };
}

function measured(input: CompactDedicatedPaneInput): CompactDedicatedPaneReceipt {
  const receipt = measureCompactDedicatedPane(input);
  if (!receipt) throw new Error("Expected actual synthetic mounted pane receipt");
  return receipt;
}

describe("dedicated compact conversation mounted geometry and interaction receipt", () => {
  test("touch size applies to the actual native select and preserves default sizing", () => {
    const view = testing.render(React.createElement("div", null,
      React.createElement(NativeSelect, { "aria-label": "Ordinary voice" }, React.createElement(NativeSelectOption, { value: "" }, "Default")),
      React.createElement(NativeSelect, { size: "touch", "aria-label": "Touch voice" }, React.createElement(NativeSelectOption, { value: "" }, "Default"))));
    try {
      const ordinary = view.getByRole("combobox", { name: "Ordinary voice" }) as HTMLSelectElement;
      const touch = view.getByRole("combobox", { name: "Touch voice" }) as HTMLSelectElement;
      expect(ordinary.getAttribute("data-size")).toBe("default");
      expect(ordinary.style.minHeight).toBe("");
      expect(ordinary.style.minWidth).toBe("");
      expect(touch.getAttribute("data-size")).toBe("touch");
      expect(touch.style.minHeight).toBe("44px");
      expect(touch.style.minWidth).toBe("44px");
    } finally { view.unmount(); }
  });
  test("blocked native return recovery allows only current physical Options, retry, and voice selection without revived presentation", () => {
    const f = mounted();
    try {
      f.setModeledModal(true);
      const capturedRoute = {}, replacement = {};
      let current: object | null = capturedRoute;
      const input: CompactDedicatedRecoveryInput = { route: capturedRoute, pane: f.pane, anchor: f.anchor,
        allowed: ["menu-toggle", "reading-voice", "where_am_i", "return"], readCurrent: () => current };
      // The full presented conversation cannot qualify, but an independent
      // exposed recovery target may still be safely operated.
      f.boxes.set(f.composer, new DOMRect(142, 204, 276, 36));
      expect(measureCompactDedicatedPane(f.input())).toBeNull();
      f.details.append(f.retry);
      let tries = 0;
      f.menu.addEventListener("click", () => {
        if (verifyCompactDedicatedRecoveryInteraction(input, f.menu, "menu-toggle")) {
          f.details.hidden = !f.details.hidden;
          f.menu.setAttribute("aria-expanded", String(!f.details.hidden));
        }
      });
      f.retry.addEventListener("click", () => {
        if (verifyCompactDedicatedRecoveryInteraction(input, f.retry, "where_am_i")) tries++;
      });
      f.setVoiceChoiceGuard(target => verifyCompactDedicatedRecoveryInteraction(input, target, "reading-voice"));
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.send, "menu-toggle")).toBe(false);
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.close, "close")).toBe(false);
      testing.fireEvent.click(f.retry);
      expect(tries).toBe(0);
      testing.fireEvent.click(f.menu);
      expect(f.details.hidden).toBe(false);
      testing.fireEvent.click(f.retry);
      expect(tries).toBe(1);
      testing.fireEvent.change(f.voice, { target: { value: "voice-b" } });
      expect(f.selectedVoice()).toBe("");
      testing.fireEvent.change(f.voice, { target: { value: "" } });
      f.transcript.scrollTop = 60;
      f.voice.style.minHeight = "36px";
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.voice, "reading-voice")).toBe(false);
      f.voice.style.minHeight = "44px";
      f.obscureEdge(f.voice);
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.voice, "reading-voice")).toBe(false);
      f.obscureEdge(null);
      testing.fireEvent.change(f.voice, { target: { value: "voice-b" } });
      expect(f.selectedVoice()).toBe("voice-b");
      current = replacement;
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.menu, "menu-toggle")).toBe(false);
      testing.fireEvent.change(f.voice, { target: { value: "" } });
      expect(f.selectedVoice()).toBe("voice-b");
      current = capturedRoute;
      const other = document.createElement("dialog");
      other.open = true; document.body.append(other);
      f.boxes.set(other, new DOMRect(10, 10, 100, 100));
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.menu, "menu-toggle")).toBe(false);
      other.remove();
      f.close.setAttribute("data-compact-recovery-control", "return");
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.close, "return")).toBe(true);
      f.setModeledModal(false);
      expect(verifyCompactDedicatedRecoveryInteraction(input, f.close, "return")).toBe(false);
    } finally { f.cleanup(); }
  });

  test("actual same-owner native targets and current option scroll require fresh receipt; no event/host authority", () => {
    const f = mounted();
    try {
      const input = f.input(), initial = measured(input);
      expect(f.pane.getAttribute("role")).toBeNull();
      f.pane.setAttribute("role", "alertdialog");
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.pane.removeAttribute("role");
      expect(measureCompactDedicatedPane(input)).not.toBeNull();
      expect(initial.dispatchAllowed).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(input, initial, f.composer)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, initial, f.close)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, initial, f.speed)).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(input, { ...initial }, f.composer)).toBe(false);
      f.details.hidden = false; f.menu.setAttribute("aria-expanded", "true");
      expect(verifyCompactDedicatedPaneInteraction(input, initial)).toBe(false);
      expect(f.voice.style.minHeight).toBe("44px");
      expect(f.voice.style.minWidth).toBe("44px");
      const voiceRect = f.voice.getBoundingClientRect();
      expect([voiceRect.x, voiceRect.y, voiceRect.width, voiceRect.height, f.voice.getClientRects().length]).toEqual([36, 210, 180, 44, 1]);
      // Under-sized native field must still refuse despite a correctly sized wrapper.
      f.voice.style.minHeight = "36px";
      expect(measureCompactDedicatedPane(input)).toBeNull();
      f.voice.style.minHeight = "44px";
      const options = measured(input);
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.speed)).toBe(true);
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.voice)).toBe(false);
      f.setVoiceChoiceGuard(target => verifyCompactDedicatedPaneInteraction(input, options, target));
      testing.fireEvent.change(f.voice, { target: { value: "voice-b" } });
      expect(f.selectedVoice()).toBe("");
      testing.fireEvent.change(f.voice, { target: { value: "" } });
      f.transcript.scrollTop = 60;
      expect(verifyCompactDedicatedPaneInteraction(input, options, f.voice)).toBe(false);
      const scrolledRect = f.voice.getBoundingClientRect();
      expect([scrolledRect.x, scrolledRect.y, scrolledRect.width, scrolledRect.height, f.voice.getClientRects().length]).toEqual([36, 150, 180, 44, 1]);
      const scrolled = measured(input);
      expect(verifyCompactDedicatedPaneInteraction(input, scrolled, f.voice)).toBe(true);
      f.setVoiceChoiceGuard(target => verifyCompactDedicatedPaneInteraction(input, scrolled, target));
      testing.fireEvent.change(f.voice, { target: { value: "voice-b" } });
      expect(f.selectedVoice()).toBe("voice-b");
      expect(verifyCompactDedicatedPaneInteraction(input, scrolled, f.voice)).toBe(true);
      expect(f.details.hidden).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(input, scrolled, f.speed)).toBe(false);
      f.transcript.scrollTop = 0;
      expect(verifyCompactDedicatedPaneInteraction(input, options)).toBe(false);
    } finally { f.cleanup(); }
  });

  test("mounted registry hands off once to a measured modeled modal with inert retained source; resize preserves presented claim", () => {
    const f = mounted();
    try {
      const fallback = document.createElement("section"), invoker = document.createElement("button");
      invoker.type = "button"; fallback.append(invoker); f.root.append(fallback);
      const refusal = {}, viewport = {};
      const c: CompactConversationRegistryChoice = {
        parentVisit: {}, ambientVisit: {}, bridge: {}, bridgeOwner: {}, sessionOwner: f.owner, sessionVisit: {},
        sessionIntent: {}, bookId: "synthetic-book", chapterId: null, parentSavedEmpty: true, sessionOpen: true,
        refusalVisit: refusal, terminalNoFit: true, refusal: "protected-space", anchor: f.anchor, fallback, invoker,
        currentFallback: true, currentInvoker: true, canChangePresentation: true, shortLandscape: true, viewportVisit: viewport
      };
      const makeRegistry = (openAfter = true) => {
        f.setModeledModal(false);
        f.root.removeAttribute("inert");
        const registry = createCompactConversationRegistry();
        expect(registry.retain(refusal, c, viewport, "protected-space", f.anchor)).toBe(true);
        const claim = registry.begin("dedicated", c);
        if (!claim) throw new Error("Missing modeled claim");
        if (openAfter) {
          f.setModeledModal(true);
          f.root.setAttribute("inert", "");
        }
        return { registry, claim };
      };
      const handoff: CompactDedicatedHandoff = { ...c, refusalVisit: refusal, anchor: f.anchor, fallback, invoker, pane: f.pane };
      const unopened = makeRegistry(false);
      expect(unopened.registry.commit(unopened.claim, c)).toBe(false);
      expect(unopened.registry.readDedicatedPending(unopened.claim, handoff)).toBeNull();
      expect(unopened.registry.historical()).toBeNull();
      const held = makeRegistry(), { registry, claim } = held;
      const input: CompactDedicatedPaneInput = { ...f.input(), claim, geometryVisit: viewport,
        readCurrent: () => registry.readDedicatedPending(claim, handoff) };
      const receipt = measured(input);
      expect(registry.commitDedicated(claim, () => handoff, input, { ...receipt })).toBe(false);
      expect(registry.historical()).toBeNull();
      const stale = makeRegistry();
      const staleInput = { ...input, claim: stale.claim,
        readCurrent: () => stale.registry.readDedicatedPending(stale.claim, handoff) };
      const staleReceipt = measured(staleInput);
      stale.registry.viewportChanged({});
      expect(stale.registry.commitDedicated(stale.claim, () => handoff, staleInput, staleReceipt)).toBe(false);
      expect(stale.registry.historical()).toBeNull();
      const live = makeRegistry();
      const liveInput = { ...input, claim: live.claim,
        readCurrent: () => live.registry.readDedicatedPending(live.claim, handoff) };
      const liveReceipt = measured(liveInput);
      expect(live.registry.commitDedicated(live.claim, () => handoff, liveInput, liveReceipt)).toBe(true);
      expect(live.registry.commitDedicated(live.claim, () => handoff, liveInput, liveReceipt)).toBe(false);
      const presentedInput = { ...liveInput,
        readCurrent: () => live.registry.readPresentedDedicated(live.claim, c, f.pane, viewport) };
      const presentedReceipt = measured(presentedInput);
      const resizedVisit = {};
      expect(live.registry.viewportChanged(resizedVisit)).toBe(true);
      expect(live.registry.viewportChanged(viewport)).toBe(false);
      expect(verifyCompactDedicatedPaneInteraction(presentedInput, presentedReceipt)).toBe(false);
      // Identical measured rectangles after viewport ABA cannot revive the old receipt.
      const restoredVisit = {};
      expect(live.registry.viewportChanged(restoredVisit)).toBe(true);
      const restoredInput = { ...presentedInput, geometryVisit: restoredVisit,
        readCurrent: () => live.registry.readPresentedDedicated(live.claim, c, f.pane, restoredVisit) };
      expect(verifyCompactDedicatedPaneInteraction(restoredInput, presentedReceipt)).toBe(false);
      expect(measured(restoredInput).claim).toBe(live.claim);
      expect(live.registry.close(live.claim, c, false)).toBe(false);
      expect(live.registry.readPresentedDedicated(live.claim, c, f.pane, restoredVisit)?.claim).toBe(live.claim);
      expect(live.registry.close(live.claim, c, true)).toBe(true);
      expect(live.registry.readPresentedDedicated(live.claim, c, f.pane, restoredVisit)).toBeNull();
      const replaced = makeRegistry();
      const replacementInvoker = document.createElement("button");
      replacementInvoker.type = "button"; fallback.append(replacementInvoker);
      expect(replaced.registry.readDedicatedPending(replaced.claim, { ...handoff, invoker: replacementInvoker })).toBeNull();
      expect(replaced.registry.readDedicatedPending(replaced.claim, handoff)).toBeNull();
      replacementInvoker.remove();
      const foreignAnchor = makeRegistry();
      const wrongAnchorInput = { ...input, anchor: fallback, claim: foreignAnchor.claim,
        readCurrent: () => foreignAnchor.registry.readDedicatedPending(foreignAnchor.claim, handoff) };
      expect(measureCompactDedicatedPane(wrongAnchorInput)).toBeNull();
      // Even a separately minted geometry receipt for a different root anchor
      // cannot commit the retained occurrence's exact native anchor.
      const foreignGeometryInput = { ...wrongAnchorInput, readCurrent: () => ({
        owner: f.owner, claim: foreignAnchor.claim, geometryVisit: viewport, anchor: fallback }) };
      const wrongAnchorReceipt = measured(foreignGeometryInput);
      expect(foreignAnchor.registry.commitDedicated(foreignAnchor.claim, () => handoff, foreignGeometryInput, wrongAnchorReceipt)).toBe(false);
      expect(foreignAnchor.registry.historical()).toBeNull();
      const changed = makeRegistry();
      const changedInput = { ...input, claim: changed.claim,
        readCurrent: () => changed.registry.readDedicatedPending(changed.claim, handoff) };
      const changedReceipt = measured(changedInput);
      let reads = 0;
      expect(changed.registry.commitDedicated(changed.claim, () => ++reads === 1 ? handoff :
        { ...handoff, parentVisit: {} }, changedInput, changedReceipt)).toBe(false);
      expect(changed.registry.readDedicatedPending(changed.claim, handoff)).toBeNull();
      for (const reentrantAt of ["handoff", "measurement", "throw"] as const) {
        const old = makeRegistry(), freshRefusal = {}, freshViewport = {};
        const freshChoice = { ...c, refusalVisit: freshRefusal, viewportVisit: freshViewport };
        const freshHandoff = { ...handoff, refusalVisit: freshRefusal, viewportVisit: freshViewport };
        let fresh: ReturnType<typeof old.registry.begin> = null;
        const replace = () => {
          old.registry.retire();
          f.setModeledModal(false); f.root.removeAttribute("inert");
          expect(old.registry.retain(freshRefusal, freshChoice, freshViewport, "protected-space", f.anchor)).toBe(true);
          fresh = old.registry.begin("dedicated", freshChoice);
          f.setModeledModal(true); f.root.setAttribute("inert", "");
        };
        let duringMeasure = false;
        const staleInput = { ...input, claim: old.claim, readCurrent: () => {
          if (duringMeasure && reentrantAt === "measurement" && !fresh) replace();
          return old.registry.readDedicatedPending(old.claim, handoff);
        } };
        const staleReceipt = measured(staleInput);
        duringMeasure = true;
        expect(old.registry.commitDedicated(old.claim, () => {
          if (reentrantAt === "handoff" || reentrantAt === "throw") replace();
          if (reentrantAt === "throw") throw new Error("Synthetic stale callback");
          return handoff;
        }, staleInput, staleReceipt)).toBe(false);
        if (!fresh) throw new Error("Expected a fresh modeled claim");
        expect(old.registry.historical()).toBe(freshRefusal);
        expect(old.registry.readDedicatedPending(fresh, freshHandoff)?.claim).toBe(fresh);
      }
      f.root.removeAttribute("inert");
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
      f.setLive({ owner: f.owner, claim: f.claim, geometryVisit: f.geometryVisit, anchor: f.anchor });
      expect(verifyCompactDedicatedPaneInteraction(input, receipt, f.composer)).toBe(false);
      const viewportReceipt = measured(input);
      f.viewport.width = 480;
      expect(verifyCompactDedicatedPaneInteraction(input, viewportReceipt)).toBe(false);
      f.viewport.width = 568;
      expect(verifyCompactDedicatedPaneInteraction(input, viewportReceipt)).toBe(false);
      let reads = 0;
      expect(measureCompactDedicatedPane({ ...input, readCurrent: () => ++reads === 1 ? { owner: f.owner, claim: f.claim, geometryVisit: f.geometryVisit, anchor: f.anchor } : null })).toBeNull();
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
      const nativeForeign = document.createElement("dialog");
      nativeForeign.open = true; nativeForeign.style.visibility = "visible"; nativeForeign.style.opacity = "1";
      document.body.append(nativeForeign); f.boxes.set(nativeForeign, new DOMRect(40, 40, 100, 100));
      try { expect(measureCompactDedicatedPane(input)).toBeNull(); } finally { nativeForeign.remove(); }
    } finally { f.cleanup(); }
  });
});
