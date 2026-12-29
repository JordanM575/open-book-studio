import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React, { type ComponentProps } from "react";
import { mountDom, unmountDom } from "./support/dom";
import type { VoiceAvatarMeasurement, VoiceAvatarState } from "@ai-book-studio/app/components/FloatingVoiceAvatarIndicator";
import { placeFloatingVoiceAvatar, placeFloatingVoiceAvatarStatus, placeFloatingVoiceAvatarActive,
  type FloatingVoiceAvatarPlacementInput, type VoiceAvatarStopRole } from "@ai-book-studio/app/lib/floating-voice-placement";

let testing!: typeof import("@testing-library/react/pure");
let Indicator!: typeof import("@ai-book-studio/app/components/FloatingVoiceAvatarIndicator").FloatingVoiceAvatarIndicator;
beforeAll(async () => {
  testing = await mountDom();
  ({ FloatingVoiceAvatarIndicator: Indicator } = await import("@ai-book-studio/app/components/FloatingVoiceAvatarIndicator"));
});
afterEach(() => testing.cleanup());
afterAll(async () => { await unmountDom(); });

const owner = Object.freeze({});
const revision = Object.freeze({});
const idle: VoiceAvatarState = { kind: "idle", owner, layoutRevision: revision };
const viewport = { x: 0, y: 0, width: 320, height: 568 };
const avatar = { x: 0, y: 0, width: 44, height: 44 };
const baseGeometry: FloatingVoiceAvatarPlacementInput = {
  available: viewport, visualViewport: viewport, safeInsets: { top: 20, right: 8, bottom: 16, left: 8 },
  protectedRects: { header: [], composer: [], approval: [], nav: [], caret: [], selection: [], prose: [],
    notice: [], editorControls: [], focus: [], stop: [], modal: [], transcript: [] },
  overlay: { width: 44, height: 44 }, layout: { content: avatar, avatar, statuses: [], stops: [] },
  clearance: 4, preferredCorner: "bottom-right"
};
const idleMeasurement: VoiceAvatarMeasurement = {
  owner, layoutRevision: revision, placement: placeFloatingVoiceAvatar(baseGeometry)
};
function activeLayout(roles: readonly VoiceAvatarStopRole[], statusCount: number): FloatingVoiceAvatarPlacementInput {
  return {
    ...baseGeometry, preferredPoint: { x: 12, y: 200 }, overlay: { width: 296, height: 172 },
    layout: { content: { x: 0, y: 0, width: 296, height: 172 }, avatar,
      statuses: Array.from({ length: statusCount }, (_, index) => ({
        x: 52, y: index === 0 ? 0 : 92 + (index - 1) * 24, width: 200, height: 24
      })),
      stops: roles.map((role, index) => ({ role, rect: { x: 52 + index * 108, y: 40, width: 100, height: 44 } }))
    }
  };
}
function measuredActive(roles: readonly VoiceAvatarStopRole[], statusCount: number, layoutRevision = revision): VoiceAvatarMeasurement {
  return { owner, layoutRevision, placement: placeFloatingVoiceAvatarActive(activeLayout(roles, statusCount)) };
}
function measuredStatusOnly(statusCount: number): VoiceAvatarMeasurement {
  return { owner, layoutRevision: revision, placement: placeFloatingVoiceAvatarStatus({
    ...baseGeometry, preferredPoint: { x: 12, y: 200 }, overlay: { width: 160, height: 64 },
    layout: { content: { x: 0, y: 0, width: 160, height: 64 }, avatar,
      statuses: Array.from({ length: statusCount }, (_, index) => ({ x: 52, y: index * 28, width: 108, height: 24 })),
      stops: [] }
  }) };
}
const activeMeasurement = measuredActive(["listening", "turn"], 1);
const statusOnlyMeasurement = measuredStatusOnly(2);
const blocked = activeLayout(["listening", "turn"], 1);
const noFit: VoiceAvatarMeasurement = { owner, layoutRevision: revision, placement: placeFloatingVoiceAvatarActive({
  ...blocked, protectedRects: { ...blocked.protectedRects, prose: [viewport] }
}) };

function fixture() {
  const open = mock((_owner: object) => {});
  const stopListening = mock(() => {});
  const stopTurn = mock(() => {});
  const retryListening = mock(() => {});
  const retryTurn = mock(() => {});
  const props: ComponentProps<typeof Indicator> = {
    mode: "trusted-discuss", state: idle, measurement: idleMeasurement, detailsOpen: false, onOpenDetails: open,
    checkedDetails: React.createElement("section", { "data-testid": "checked-avatar-details" }, "Synthetic retained correction"),
    checkedFallback: React.createElement("section", { "data-testid": "checked-avatar-fallback" },
      React.createElement("p", { role: "status" }, "Synthetic owner status"))
  };
  const activeFallback = React.createElement("section", { "data-testid": "checked-avatar-fallback" },
    React.createElement("p", { role: "status" }, "Synthetic owner status"),
    React.createElement("button", { type: "button", onClick: stopListening }, "Synthetic checked Stop listening"),
    React.createElement("button", { type: "button", onClick: stopTurn }, "Synthetic checked Stop"));
  const activeDetails = React.createElement("section", { "data-testid": "checked-avatar-details" },
    "Synthetic retained correction",
    React.createElement("button", { type: "button", onClick: stopListening }, "Synthetic checked Stop listening"),
    React.createElement("button", { type: "button", onClick: stopTurn }, "Synthetic checked Stop"));
  const active: Extract<VoiceAvatarState, { kind: "active" }> = {
    kind: "active", owner, layoutRevision: revision,
    status: { text: "Synthetic active owner" }, listening: { kind: "stop-ready", stop: stopListening },
    turn: { kind: "acknowledged", stop: stopTurn }, retainedWords: false, detailsRequired: false
  };
  return { props, active, activeFallback, activeDetails, open, stopListening, stopTurn, retryListening, retryTurn };
}

describe("zero-flow voice avatar presentation (synthetic owner facts only)", () => {
  test("confirmed idle is one fixed avatar, opens details explicitly, and never starts an operation", () => {
    const f = fixture();
    const view = testing.render(React.createElement(Indicator, f.props));
    const avatar = view.getByTestId("floating-voice-avatar");
    const button = view.getByRole("button", { name: "Open Hands-free Discuss" });
    expect(avatar.style.position).toBe("fixed");
    expect(avatar.style.left).toBe("264px");
    expect(avatar.style.top).toBe("504px");
    expect(avatar.style.width).toBe("44px");
    expect(avatar.style.height).toBe("44px");
    expect(button.className).toContain("min-h-11");
    expect(button.className).toContain("min-w-11");
    expect(button.className).toContain("corner-full");
    expect(button.getAttribute("data-variant")).toBe("outline");
    expect(button.classList.contains("border-border")).toBe(true);
    expect(button.classList.contains("bg-card")).toBe(true);
    expect(button.classList.contains("text-foreground")).toBe(true);
    expect(button.classList.contains("hover:bg-secondary")).toBe(true);
    expect(button.classList.contains("bg-transparent")).toBe(false);
    expect(button.classList.contains("bg-primary")).toBe(false);
    expect(button.classList.contains("border-[var(--primary)]")).toBe(false);
    expect(button.className).toContain("shadow-[var(--elevation-2)]");
    expect(button.className).not.toContain("glass-strong");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(view.getAllByRole("button")).toHaveLength(1);
    expect(view.queryByTestId("floating-voice-avatar-status")).toBeNull();
    expect(view.queryByTestId("checked-avatar-details")).toBeNull();
    expect(view.queryByTestId("checked-avatar-fallback")).toBeNull();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.stopListening).not.toHaveBeenCalled();
    expect(f.stopTurn).not.toHaveBeenCalled();
    button.focus();
    testing.fireEvent.click(button);
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.open).toHaveBeenCalledWith(owner);
    expect(document.activeElement === button).toBe(true);
    view.rerender(React.createElement(Indicator, { ...f.props, detailsOpen: true }));
    expect(view.getByTestId("checked-avatar-details").textContent).toBe("Synthetic retained correction");
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(f.stopListening).not.toHaveBeenCalled();
    expect(f.stopTurn).not.toHaveBeenCalled();
  });

  test("legacy mode is named distinctly; absent or unqualified owners never produce a fake idle avatar", () => {
    const f = fixture();
    const view = testing.render(React.createElement(Indicator, { ...f.props, mode: "legacy-reading-actions" }));
    expect(view.getByRole("button", { name: "Open Reading & quick actions" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Open Hands-free Discuss" })).toBeNull();
    view.rerender(React.createElement(Indicator, { ...f.props, state: { kind: "absent" } }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.queryByTestId("checked-avatar-fallback")).toBeNull();
    view.rerender(React.createElement(Indicator, { ...f.props, state: { kind: "unconfirmed" } }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByTestId("checked-avatar-fallback").textContent).toContain("Synthetic owner status");
    expect(view.queryByRole("button", { name: "Synthetic checked Stop" })).toBeNull();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.stopTurn).not.toHaveBeenCalled();
  });

  test("old owner, old layout, wrong measurement kind or no-fit uses the checked fallback", () => {
    const f = fixture();
    const view = testing.render(React.createElement(Indicator, f.props));
    for (const measurement of [
      null, { ...idleMeasurement, owner: {} }, { ...idleMeasurement, layoutRevision: {} }, activeMeasurement, noFit
    ]) {
      view.rerender(React.createElement(Indicator, { ...f.props, measurement }));
      expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
      expect(view.getByTestId("checked-avatar-fallback").isConnected).toBe(true);
    }
    expect(f.open).not.toHaveBeenCalled();
    expect(f.stopTurn).not.toHaveBeenCalled();
  });

  test("active exact listening and turn controls are distinct, stopping keeps the focused node, retry is explicit", () => {
    const f = fixture();
    const view = testing.render(React.createElement(Indicator, { ...f.props, state: f.active, measurement: activeMeasurement }));
    const avatar = view.getByTestId("floating-voice-avatar");
    const listening = view.getByRole("button", { name: "Stop listening" });
    const turn = view.getByRole("button", { name: "Stop this turn" });
    expect(avatar.style.position).toBe("fixed");
    expect(view.getByTestId("floating-voice-avatar-status").textContent).toBe("Synthetic active owner");
    expect(view.getByTestId("floating-voice-avatar-open").getAttribute("data-variant")).toBe("outline");
    expect(listening.getAttribute("data-variant")).toBe("danger");
    expect(turn.getAttribute("data-variant")).toBe("outline");
    expect(listening.className).toContain("min-h-11");
    expect(turn.className).toContain("min-w-11");
    testing.fireEvent.click(listening);
    testing.fireEvent.click(turn);
    expect(f.stopListening).toHaveBeenCalledTimes(1);
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
    expect(f.open).not.toHaveBeenCalled();

    const nextRevision = {};
    const pending: VoiceAvatarState = { ...f.active, layoutRevision: nextRevision,
      listening: { kind: "stopping" }, turn: { kind: "stopping" } };
    const pendingMeasurement = measuredActive(["listening", "turn"], 1, nextRevision);
    turn.focus();
    view.rerender(React.createElement(Indicator, { ...f.props, state: pending, measurement: pendingMeasurement }));
    expect(view.getByRole("button", { name: "Stopping this turn…" }) === turn).toBe(true);
    expect(view.getByRole("button", { name: "Stopping listening…" }) === listening).toBe(true);
    expect(document.activeElement === turn).toBe(true);
    expect(turn.getAttribute("aria-disabled")).toBe("true");
    expect(listening.getAttribute("aria-disabled")).toBe("true");
    testing.fireEvent.click(turn);
    testing.fireEvent.click(listening);
    expect(f.stopListening).toHaveBeenCalledTimes(1);
    expect(f.stopTurn).toHaveBeenCalledTimes(1);

    const retryRevision = {};
    const unconfirmed: VoiceAvatarState = { ...f.active, layoutRevision: retryRevision,
      listening: { kind: "stop-unconfirmed", retryStop: f.retryListening },
      turn: { kind: "stop-unconfirmed", retryStop: f.retryTurn } };
    view.rerender(React.createElement(Indicator, { ...f.props, state: unconfirmed,
      measurement: measuredActive(["listening", "turn"], 3, retryRevision) }));
    expect(view.getByRole("button", { name: "Retry Stop this turn" }) === turn).toBe(true);
    expect(view.getByRole("button", { name: "Retry Stop listening" }) === listening).toBe(true);
    expect(document.activeElement === turn).toBe(true);
    expect(view.getAllByRole("alert")).toHaveLength(2);
    testing.fireEvent.click(listening);
    testing.fireEvent.click(turn);
    expect(f.retryListening).toHaveBeenCalledTimes(1);
    expect(f.retryTurn).toHaveBeenCalledTimes(1);
    expect(f.stopListening).toHaveBeenCalledTimes(1);
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
  });

  test("a separately open conversation keeps the same fixed avatar above workspace and below modal", () => {
    const f = fixture();
    const view = testing.render(React.createElement(Indicator, f.props));
    const button = view.getByTestId("floating-voice-avatar-open");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    view.rerender(React.createElement(Indicator, { ...f.props, externalLayerOpen: true }));
    expect(view.getByTestId("floating-voice-avatar-open") === button).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Focus conversation");
    expect(view.getByTestId("floating-voice-avatar").className).toContain("z-30");
    expect(view.getByTestId("floating-voice-avatar").getAttribute("data-voice-presentation")).toBe("conversation-launcher");
    expect(view.getByTestId("floating-voice-avatar").style.zIndex).toBe("30");
    expect(f.open).not.toHaveBeenCalled();
    testing.fireEvent.click(button);
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.open.mock.calls[0]?.[0] === owner).toBe(true);
  });

  test("a purely local retained draft is marked inside the same 44px avatar and opens only on explicit click", () => {
    const f = fixture();
    const view = testing.render(React.createElement(Indicator, { ...f.props, retainedDraft: true }));
    const avatar = view.getByTestId("floating-voice-avatar");
    expect(avatar.style.width).toBe("44px");
    expect(avatar.style.height).toBe("44px");
    const marker = view.getByTestId("floating-voice-avatar-draft");
    expect(marker.isConnected).toBe(true);
    const button = view.getByRole("button", { name: "Open conversation, draft retained" });
    expect(button.contains(marker)).toBe(true);
    expect(marker.getAttribute("aria-hidden")).toBe("true");
    expect(marker.classList.contains("bg-foreground")).toBe(true);
    expect(marker.classList.contains("border-card")).toBe(true);
    expect(marker.classList.contains("bg-[var(--primary-foreground)]")).toBe(false);
    expect(f.open).not.toHaveBeenCalled();
    testing.fireEvent.click(button);
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.open.mock.calls[0]?.[0] === owner).toBe(true);
  });

  test("an exact idle-only gutter shows a fixed avatar but active or unknown uses the real checked fallback", () => {
    const f = fixture();
    const protectedRects = { ...baseGeometry.protectedRects, prose: [{ x: 0, y: 0, width: 260, height: 568 }] };
    const idleGutter: VoiceAvatarMeasurement = { owner, layoutRevision: revision,
      placement: placeFloatingVoiceAvatar({ ...baseGeometry, protectedRects }) };
    const activeGutter: VoiceAvatarMeasurement = { owner, layoutRevision: revision,
      placement: placeFloatingVoiceAvatarActive({ ...activeLayout(["listening", "turn"], 1), protectedRects }) };
    expect(idleGutter.placement.kind).toBe("placed");
    expect(activeGutter.placement.kind).toBe("no-fit");
    const view = testing.render(React.createElement(Indicator, { ...f.props, measurement: idleGutter }));
    const shown = view.getByTestId("floating-voice-avatar");
    expect(shown.style.position).toBe("fixed");
    expect(shown.style.width).toBe("44px");
    expect(f.open).not.toHaveBeenCalled();
    view.rerender(React.createElement(Indicator, { ...f.props, state: f.active, measurement: idleGutter, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByRole("button", { name: "Synthetic checked Stop" }).isConnected).toBe(true);
    view.rerender(React.createElement(Indicator, { ...f.props, state: f.active, measurement: activeGutter, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByRole("button", { name: "Synthetic checked Stop listening" }).isConnected).toBe(true);
    view.rerender(React.createElement(Indicator, { ...f.props, state: { kind: "unconfirmed" }, measurement: idleGutter, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    testing.fireEvent.click(view.getByRole("button", { name: "Synthetic checked Stop" }));
    testing.fireEvent.click(view.getByRole("button", { name: "Synthetic checked Stop listening" }));
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
    expect(f.stopListening).toHaveBeenCalledTimes(1);
    expect(f.open).not.toHaveBeenCalled();
  });

  test("start-unconfirmed needs its own measured alert and only the independently owned listening Stop", () => {
    const f = fixture();
    const state: VoiceAvatarState = { ...f.active, listening: { kind: "none" }, turn: { kind: "start-unconfirmed" } };
    const view = testing.render(React.createElement(Indicator, { ...f.props, state, measurement: measuredStatusOnly(2) }));
    expect(view.getByTestId("floating-voice-avatar-start-unconfirmed").getAttribute("role")).toBe("alert");
    expect(view.getByTestId("floating-voice-avatar-start-unconfirmed").textContent).toContain("The agent start was not confirmed.");
    expect(view.queryByTestId("floating-voice-avatar-stop-turn")).toBeNull();
    expect(view.queryByTestId("floating-voice-avatar-stop-listening")).toBeNull();
    view.rerender(React.createElement(Indicator, { ...f.props, state, measurement: measuredStatusOnly(1) }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    view.rerender(React.createElement(Indicator, { ...f.props, state, measurement: measuredActive(["turn"], 2) }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    view.rerender(React.createElement(Indicator, { ...f.props, state: { ...state, listening: f.active.listening },
      measurement: measuredActive(["listening"], 2) }));
    expect(view.getByTestId("floating-voice-avatar-start-unconfirmed").isConnected).toBe(true);
    expect(view.queryByTestId("floating-voice-avatar-stop-turn")).toBeNull();
    testing.fireEvent.click(view.getByRole("button", { name: "Stop listening" }));
    expect(f.stopListening).toHaveBeenCalledTimes(1);
    expect(f.stopTurn).not.toHaveBeenCalled();
    expect(f.retryTurn).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });

  test("awaiting turn never invents Stop, active no-fit retains checked Stop, required correction stays visible", () => {
    const f = fixture();
    const awaiting: VoiceAvatarState = { ...f.active, listening: { kind: "none" }, turn: { kind: "awaiting-acknowledgement" } };
    const view = testing.render(React.createElement(Indicator, { ...f.props, state: awaiting, measurement: statusOnlyMeasurement }));
    expect(view.getByTestId("floating-voice-avatar-awaiting-turn").textContent).toContain("acknowledge");
    expect(view.queryByTestId("floating-voice-avatar-stop-turn")).toBeNull();
    expect(view.queryByTestId("floating-voice-avatar-stop-listening")).toBeNull();
    const unknownStart: VoiceAvatarState = { ...f.active, status: { text: "Synthetic start unconfirmed", failure: true },
      listening: { kind: "none" }, turn: { kind: "none" } };
    view.rerender(React.createElement(Indicator, { ...f.props, state: unknownStart, measurement: measuredStatusOnly(1) }));
    expect(view.getByRole("alert").textContent).toBe("Synthetic start unconfirmed");
    expect(view.queryByTestId("floating-voice-avatar-stop-turn")).toBeNull();
    expect(view.queryByTestId("floating-voice-avatar-stop-listening")).toBeNull();
    const mixed: VoiceAvatarState = { ...f.active, turn: { kind: "awaiting-acknowledgement" } };
    view.rerender(React.createElement(Indicator, { ...f.props, state: mixed, measurement: measuredActive(["listening"], 2) }));
    expect(view.queryByTestId("floating-voice-avatar-stop-turn")).toBeNull();
    expect(view.getByRole("button", { name: "Stop listening" }).isConnected).toBe(true);
    // A real visible Stop cannot use the smaller status-only placement, and awaiting cannot
    // manufacture a Stop measurement just to qualify a location.
    view.rerender(React.createElement(Indicator, { ...f.props, state: awaiting, measurement: activeMeasurement }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.queryByRole("button", { name: "Synthetic checked Stop" })).toBeNull();
    view.rerender(React.createElement(Indicator, { ...f.props, state: f.active, measurement: statusOnlyMeasurement, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByRole("button", { name: "Synthetic checked Stop" }).isConnected).toBe(true);
    expect(view.getByRole("button", { name: "Synthetic checked Stop listening" }).isConnected).toBe(true);
    // A qualified one-Stop layout cannot be relabelled as the two-Stop owner.
    const missingStop = measuredActive(["listening"], 1);
    view.rerender(React.createElement(Indicator, { ...f.props, state: f.active, measurement: missingStop, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByRole("button", { name: "Synthetic checked Stop listening" }).isConnected).toBe(true);
    expect(view.getByRole("button", { name: "Synthetic checked Stop" }).isConnected).toBe(true);
    if (activeMeasurement.placement.kind !== "placed") throw new Error("synthetic active receipt did not fit");
    const undersized: VoiceAvatarMeasurement = { ...activeMeasurement, placement: {
      ...activeMeasurement.placement, rect: { ...activeMeasurement.placement.rect, width: 44, height: 44 }
    } };
    view.rerender(React.createElement(Indicator, { ...f.props, state: f.active, measurement: undersized, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByRole("button", { name: "Synthetic checked Stop listening" }).isConnected).toBe(true);
    expect(view.getByRole("button", { name: "Synthetic checked Stop" }).isConnected).toBe(true);
    view.rerender(React.createElement(Indicator, { ...f.props, state: f.active, measurement: noFit, checkedFallback: f.activeFallback }));
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByText("Synthetic owner status")).toBeTruthy();
    testing.fireEvent.click(view.getByRole("button", { name: "Synthetic checked Stop" }));
    testing.fireEvent.click(view.getByRole("button", { name: "Synthetic checked Stop listening" }));
    expect(f.stopTurn).toHaveBeenCalledTimes(1);
    expect(f.stopListening).toHaveBeenCalledTimes(1);
    view.rerender(React.createElement(Indicator, { ...f.props, state: { ...f.active, retainedWords: true },
      measurement: activeMeasurement, checkedDetails: f.activeDetails }));
    expect(view.getByTestId("checked-avatar-details").textContent).toContain("Synthetic retained correction");
    expect(view.queryByTestId("floating-voice-avatar")).toBeNull();
    expect(view.getByRole("button", { name: "Synthetic checked Stop" }).isConnected).toBe(true);
    expect(view.getByRole("button", { name: "Synthetic checked Stop listening" }).isConnected).toBe(true);
    expect(f.open).not.toHaveBeenCalled();
    expect(f.stopListening).toHaveBeenCalledTimes(1);
  });
});
