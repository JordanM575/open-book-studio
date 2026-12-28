import { describe, expect, test } from "bun:test";
import {
  checkedVoiceAvatarRect, placeFloatingVoice, placeFloatingVoiceAvatar, placeFloatingVoiceAvatarStatus,
  placeFloatingVoiceAvatarActive, type FloatingVoiceAvatarPlacementInput, type VoicePlacementProtected,
  type VoiceAvatarPresentation, type VoiceAvatarStopRole
} from "@ai-book-studio/app/lib/floating-voice-placement";

const absent: VoicePlacementProtected = {
  header: [], composer: [], approval: [], nav: [], caret: [], selection: [], prose: [],
  notice: [], editorControls: [], focus: [], stop: [], modal: [], transcript: []
};
const viewport = { x: 0, y: 0, width: 320, height: 568 };
const avatar = { x: 0, y: 0, width: 44, height: 44 };
const idle: FloatingVoiceAvatarPlacementInput = {
  available: viewport, visualViewport: viewport, safeInsets: { top: 20, right: 8, bottom: 16, left: 8 },
  protectedRects: absent, overlay: { width: 44, height: 44 },
  layout: { content: avatar, avatar, statuses: [], stops: [] }, clearance: 4, preferredCorner: "bottom-right"
};
const statusOnly: FloatingVoiceAvatarPlacementInput = {
  ...idle, overlay: { width: 160, height: 64 }, layout: {
    content: { x: 0, y: 0, width: 160, height: 64 }, avatar,
    statuses: [{ x: 52, y: 8, width: 108, height: 48 }], stops: []
  }
};
const active: FloatingVoiceAvatarPlacementInput = {
  ...idle, overlay: { width: 296, height: 172 }, layout: {
    content: { x: 0, y: 0, width: 296, height: 172 }, avatar,
    statuses: [{ x: 52, y: 0, width: 200, height: 24 }, { x: 52, y: 92, width: 200, height: 28 }],
    stops: [{ role: "listening", rect: { x: 52, y: 40, width: 100, height: 44 } },
      { role: "turn", rect: { x: 160, y: 40, width: 100, height: 44 } }]
  }
};

describe("measured floating avatar geometry (pure)", () => {
  test("44px avatar fits exact corner without fictitious status or Stop measurement", () => {
    const result = placeFloatingVoiceAvatar(idle);
    expect(result).toMatchObject({
      kind: "placed", presentation: "idle-avatar", rect: { x: 264, y: 504, width: 44, height: 44 },
      safeRect: { x: 12, y: 24, width: 296, height: 524 }, layout: idle.layout
    });
    expect(checkedVoiceAvatarRect(result, "idle-avatar", 0, [])).toEqual({ x: 264, y: 504, width: 44, height: 44 });
    expect(placeFloatingVoice({
      ...idle, statusWidth: 1, statusHeight: 1, stopTargetWidth: 44, stopTargetHeight: 44,
      horizontalPadding: 0, verticalPadding: 0, controlGap: 0
    })).toMatchObject({ kind: "no-fit", reason: "control-size" });
    for (const target of [{ ...avatar, width: 43 }, { ...avatar, height: 43 },
      { ...avatar, width: 45 }, { ...avatar, height: 45 }]) {
      expect(placeFloatingVoiceAvatar({ ...idle, layout: { ...idle.layout, avatar: target } })).toMatchObject({
        kind: "no-fit", reason: "control-size", fallback: "checked-dedicated-presentation"
      });
    }
  });

  test("the only free gutter fits a real 44px idle avatar, not active status or Stop", () => {
    // Safe right edge is x308. Content ends at x260, plus clearance4: exactly 44px remains.
    const protectedRects = { ...absent, prose: [{ x: 0, y: 0, width: 260, height: 568 }] };
    const receipt = placeFloatingVoiceAvatar({ ...idle, protectedRects });
    expect(checkedVoiceAvatarRect(receipt, "idle-avatar", 0, [])).toEqual({ x: 264, y: 504, width: 44, height: 44 });
    expect(checkedVoiceAvatarRect(receipt, "active-status-only", 1, [])).toBeNull();
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, ["listening", "turn"])).toBeNull();
    expect(placeFloatingVoiceAvatarStatus({ ...statusOnly, protectedRects })).toMatchObject({
      kind: "no-fit", reason: "protected-space", fallback: "checked-dedicated-presentation"
    });
    expect(placeFloatingVoiceAvatarActive({ ...active, protectedRects })).toMatchObject({
      kind: "no-fit", reason: "protected-space", fallback: "checked-dedicated-presentation"
    });
  });

  test("active status without an acknowledged Stop measures real avatar and all status content", () => {
    const result = placeFloatingVoiceAvatarStatus(statusOnly);
    expect(result).toMatchObject({
      kind: "placed", presentation: "active-status-only", rect: { x: 148, y: 484, width: 160, height: 64 },
      safeRect: { x: 12, y: 24, width: 296, height: 524 }
    });
    expect(checkedVoiceAvatarRect(result, "active-status-only", 1, [])).not.toBeNull();
    expect(checkedVoiceAvatarRect(result, "active-avatar", 1, ["turn"])).toBeNull();
    expect(checkedVoiceAvatarRect(result, "active-status-only", 2, [])).toBeNull();
    expect(placeFloatingVoiceAvatarStatus({ ...statusOnly, layout: {
      ...statusOnly.layout, statuses: [{ x: 52, y: 8, width: 109, height: 48 }]
    } })).toMatchObject({ kind: "no-fit", reason: "control-size" });
    expect(placeFloatingVoiceAvatarStatus({ ...statusOnly, layout: { ...statusOnly.layout, avatar: { ...avatar, width: 43 } } }))
      .toMatchObject({ kind: "no-fit", reason: "control-size" });
    expect(placeFloatingVoiceAvatarStatus({ ...statusOnly, layout: { ...statusOnly.layout, statuses: [{ x: 52, y: 8, width: 108, height: 0 }] } }))
      .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
    expect(placeFloatingVoiceAvatarStatus({ ...statusOnly, protectedRects: { ...absent, approval: [viewport] } }))
      .toMatchObject({ kind: "no-fit", reason: "protected-space" });
  });

  test("active avatar measures full content, both exact 44px Stop roles and every status", () => {
    const receipt = placeFloatingVoiceAvatarActive(active);
    if (receipt.kind !== "placed") throw new Error("active synthetic geometry did not fit");
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, ["listening", "turn"])).toEqual({ x: 12, y: 376, width: 296, height: 172 });
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, ["turn"])).toBeNull();
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 1, ["listening", "turn"])).toBeNull();
    expect(checkedVoiceAvatarRect({ ...receipt, rect: avatar }, "active-avatar", 2, ["listening", "turn"])).toBeNull();
    expect(checkedVoiceAvatarRect({ ...receipt, rect: { ...receipt.rect, y: 400 } }, "active-avatar", 2, ["listening", "turn"])).toBeNull();
    const oneStop = placeFloatingVoiceAvatarActive({ ...active, layout: { ...active.layout, stops: active.layout.stops.slice(0, 1) } });
    expect(checkedVoiceAvatarRect(oneStop, "active-avatar", 2, ["listening"])).not.toBeNull();
    expect(checkedVoiceAvatarRect(oneStop, "active-avatar", 2, ["listening", "turn"])).toBeNull();
    const first = active.layout.stops[0];
    const second = active.layout.stops[1];
    if (!first || !second) throw new Error("missing synthetic Stop");
    for (const stops of [
      [{ ...first, rect: { ...first.rect, width: 43 } }, second],
      [first, { ...second, rect: { ...second.rect, height: 43 } }],
      [first, { ...second, rect: first.rect }],
      [first, { ...second, rect: { ...second.rect, x: 280 } }]
    ]) {
      expect(placeFloatingVoiceAvatarActive({ ...active, layout: { ...active.layout, stops } })).toMatchObject({
        kind: "no-fit", reason: "control-size", fallback: "checked-dedicated-presentation"
      });
    }
    expect(placeFloatingVoiceAvatarActive({ ...active, layout: { ...active.layout, stops: [first, { ...second, role: first.role }] } }))
      .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
  });

  test("expected mode, count and dense distinct actual Stop roles cannot be forged or read through getters", () => {
    const receipt = placeFloatingVoiceAvatarActive(active);
    if (receipt.kind !== "placed") throw new Error("synthetic active geometry did not fit");
    const unknown = "unknown" as unknown as VoiceAvatarPresentation;
    expect(checkedVoiceAvatarRect({ ...receipt, presentation: unknown }, unknown, 2, ["listening", "turn"])).toBeNull();
    for (const count of [NaN, -1, 5, 1.5]) {
      expect(checkedVoiceAvatarRect(receipt, "active-avatar", count, ["listening", "turn"])).toBeNull();
    }
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, ["listening", "listening"])).toBeNull();
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, ["listening", "unknown" as unknown as VoiceAvatarStopRole])).toBeNull();
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, Array<VoiceAvatarStopRole>(2))).toBeNull();
    let reads = 0;
    const accessor: VoiceAvatarStopRole[] = ["listening", "turn"];
    Object.defineProperty(accessor, "0", { enumerable: true, get: () => { reads++; return "listening"; } });
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, accessor)).toBeNull();
    expect(reads).toBe(0);
    expect(checkedVoiceAvatarRect(receipt, "active-avatar", 2, ["listening", "turn"])).not.toBeNull();
  });

  test("same protected roles, safe viewport and modal arbitration apply to measured avatar shapes", () => {
    const composer = { x: 0, y: 470, width: 320, height: 98 };
    expect(placeFloatingVoiceAvatar({ ...idle, protectedRects: { ...absent, composer: [composer] } })).toMatchObject({
      kind: "placed", rect: { x: 264, y: 422, width: 44, height: 44 }
    });
    for (const role of ["prose", "selection", "header", "nav", "editorControls", "notice"] as const) {
      expect(placeFloatingVoiceAvatar({ ...idle, protectedRects: { ...absent, [role]: [viewport] } })).toMatchObject({
        kind: "no-fit", reason: "protected-space", fallback: "checked-dedicated-presentation"
      });
    }
    expect(placeFloatingVoiceAvatarActive({ ...active, protectedRects: { ...absent, modal: [{ x: 120, y: 120, width: 40, height: 40 }] } }))
      .toMatchObject({ kind: "no-fit", reason: "blocking-modal" });
    expect(placeFloatingVoiceAvatar({ ...idle, visualViewport: { x: 0, y: 0, width: 44, height: 44 } }))
      .toMatchObject({ kind: "no-fit", reason: "insufficient-space" });
    expect(placeFloatingVoiceAvatar({ ...idle, protectedRects: { ...absent, focus: undefined } as unknown as VoicePlacementProtected }))
      .toMatchObject({ kind: "no-fit", reason: "invalid-geometry" });
  });
});
