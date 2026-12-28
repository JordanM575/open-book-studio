import { describe, expect, test } from "bun:test";
import {
  placeFloatingVoice,
  type FloatingVoicePlacementInput,
  type VoicePlacementProtected,
  type VoicePlacementRect
} from "@ai-book-studio/app/lib/floating-voice-placement";

const box = (x: number, y: number, width: number, height: number): VoicePlacementRect => ({ x, y, width, height });
const empty: VoicePlacementProtected = {
  header: [], composer: [], approval: [], nav: [], caret: [], selection: [], prose: [], notice: [], editorControls: [],
  focus: [], stop: [], modal: [], transcript: []
};
const input = (overrides: Partial<FloatingVoicePlacementInput> = {}): FloatingVoicePlacementInput => ({
  available: box(0, 0, 393, 852),
  visualViewport: box(0, 0, 393, 852),
  safeInsets: { top: 44, right: 0, bottom: 34, left: 0 },
  protectedRects: empty,
  overlay: { width: 196, height: 60 },
  statusWidth: 120,
  statusHeight: 24,
  stopTargetWidth: 44,
  stopTargetHeight: 44,
  horizontalPadding: 12,
  verticalPadding: 8,
  controlGap: 8,
  clearance: 8,
  preferredCorner: "bottom-right",
  ...overrides
});
type ExpectedNoFit = Extract<ReturnType<typeof placeFloatingVoice>, { kind: "no-fit" }>;
const noFit = (reason: ExpectedNoFit["reason"]): ExpectedNoFit => ({ kind: "no-fit", reason, fallback: "checked-dedicated-presentation" });

function placed(result: ReturnType<typeof placeFloatingVoice>) {
  if (result.kind !== "placed") throw new Error("Expected a measured placement");
  return result;
}

function hasClearance(a: VoicePlacementRect, b: VoicePlacementRect, gap: number) {
  return a.x + a.width <= b.x - gap || a.x >= b.x + b.width + gap ||
    a.y + a.height <= b.y - gap || a.y >= b.y + b.height + gap;
}

describe("floating voice placement (pure measured geometry)", () => {
  test("intersects the offset visual viewport, keyboard-safe height and workspace without shrinking Stop", () => {
    const result = placed(placeFloatingVoice(input({
      available: box(10, 25, 350, 780),
      visualViewport: box(20, 180, 340, 430),
      safeInsets: { top: 10, right: 12, bottom: 16, left: 14 }
    })));
    expect(result.safeRect).toEqual(box(42, 198, 298, 388));
    expect(result.rect).toEqual(box(144, 526, 196, 60));
  });

  test("clamps out-of-view drag/reposition geometry and preserves the full measured control", () => {
    const result = placed(placeFloatingVoice(input({
      preferredPoint: { x: -500, y: 999 }
    })));
    expect(result.rect).toEqual(box(8, 750, 196, 60));
    expect(result.safeRect).toEqual(box(8, 52, 377, 758));
    const corner = placed(placeFloatingVoice(input({ preferredCorner: "top-left" })));
    expect(corner.rect).toEqual(box(8, 52, 196, 60));
  });

  test("uses measured obstruction edges, not only corners; preserves composer, approval, nav, caret and focus", () => {
    const rectangles: VoicePlacementProtected = {
      ...empty,
      header: [box(0, 0, 393, 124)],
      composer: [box(0, 690, 393, 92)],
      approval: [box(170, 492, 223, 198)],
      nav: [box(0, 782, 393, 70)],
      caret: [box(197, 400, 0, 22)],
      focus: [box(0, 332, 100, 44)],
      stop: [box(312, 384, 44, 44)]
    };
    const config = input({ protectedRects: rectangles });
    const first = placed(placeFloatingVoice(config));
    expect(first.rect.width).toBe(config.overlay.width);
    expect(first.rect.height).toBe(config.overlay.height);
    for (const rect of Object.values(rectangles).flat()) expect(hasClearance(first.rect, rect, config.clearance)).toBe(true);
    expect(first.rect.y + first.rect.height <= 690 - config.clearance).toBe(true);
    expect(placeFloatingVoice(config)).toEqual(first);
  });

  test("honors exact fit at a protected boundary and will not cover a zero-width caret", () => {
    const base = input({
      available: box(0, 0, 320, 200), visualViewport: box(0, 0, 320, 200),
      safeInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      preferredCorner: "top-left",
      protectedRects: { ...empty, composer: [box(0, 76, 320, 124)] }
    });
    const fitted = placed(placeFloatingVoice(base));
    expect(fitted.rect).toEqual(box(8, 8, 196, 60));
    const blocked = placeFloatingVoice({
      ...base, protectedRects: { ...base.protectedRects, caret: [box(160, 0, 0, 76)] }
    });
    expect(blocked).toEqual(noFit("protected-space"));
  });

  test("finds a middle gap when both preferred corners are occupied", () => {
    const result = placed(placeFloatingVoice(input({
      available: box(0, 0, 600, 300), visualViewport: box(0, 0, 600, 300),
      safeInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      protectedRects: { ...empty, header: [box(0, 0, 600, 80)], composer: [box(0, 220, 600, 80)],
        approval: [box(0, 80, 150, 140)], nav: [box(450, 80, 150, 140)] }
    })));
    expect(result.rect).toEqual(box(246, 152, 196, 60));
  });

  test("six responsive viewports either retain an exact 44px Stop layout or explicitly refuse", () => {
    const cases = [
      [320, 568], [393, 852], [744, 1133], [1440, 900], [568, 320], [1000, 400]
    ] as const;
    for (const [width, height] of cases) {
      const screen = box(0, 0, width, height);
      const protectedRects: VoicePlacementProtected = {
        ...empty, header: [box(0, 0, width, 64)],
        composer: [box(0, height - 110, width, 110)],
        nav: width < 700 ? [box(0, height - 64, width, 64)] : [],
        focus: [box(8, 72, 44, 44)]
      };
      const config = input({ available: screen, visualViewport: screen, protectedRects,
        safeInsets: { top: 0, right: 0, bottom: 0, left: 0 } });
      const result = placed(placeFloatingVoice(config));
      expect(result.rect.width).toBe(196);
      expect(result.rect.height).toBe(60);
      for (const rect of Object.values(protectedRects).flat()) expect(hasClearance(result.rect, rect, 8)).toBe(true);
      const blocked = placeFloatingVoice({ ...config, protectedRects: { ...protectedRects, transcript: [screen] } });
      expect(blocked).toEqual(noFit("protected-space"));
    }
  });

  test("protects explicit visible prose, selection, notice and editor controls rather than treating them as optional caret hints", () => {
    const protectedRects: VoicePlacementProtected = {
      ...empty,
      prose: [box(0, 360, 393, 60), box(0, 422, 393, 60)],
      selection: [box(0, 492, 393, 60)],
      notice: [box(0, 692, 393, 160)],
      editorControls: [box(0, 0, 393, 164)]
    };
    const result = placed(placeFloatingVoice(input({ protectedRects })));
    expect(result.rect).toEqual(box(189, 624, 196, 60));
    for (const role of ["prose", "selection", "notice", "editorControls"] as const) {
      for (const rect of protectedRects[role]) expect(hasClearance(result.rect, rect, 8)).toBe(true);
      const incomplete = { ...protectedRects, [role]: undefined } as unknown as VoicePlacementProtected;
      expect(placeFloatingVoice(input({ protectedRects: incomplete }))).toEqual(noFit("invalid-geometry"));
    }
    const blocked = placeFloatingVoice(input({ protectedRects: { ...protectedRects, prose: [box(0, 164, 393, 528)] } }));
    expect(blocked).toEqual(noFit("protected-space"));
  });

  test("no silent fallback for missing geometry, modal stack, unreachable control or crowded viewport", () => {
    expect(placeFloatingVoice(input({ protectedRects: { ...empty, modal: [box(1, 1, 50, 50)] } }))).toEqual(noFit("blocking-modal"));
    expect(placeFloatingVoice(input({ stopTargetHeight: 43 }))).toEqual(noFit("control-size"));
    expect(placeFloatingVoice(input({ stopTargetWidth: 43 }))).toEqual(noFit("control-size"));
    expect(placeFloatingVoice(input({ overlay: { width: 195, height: 60 } }))).toEqual(noFit("control-size"));
    expect(placeFloatingVoice(input({ overlay: { width: 196, height: 59 } }))).toEqual(noFit("control-size"));
    expect(placeFloatingVoice(input({ statusHeight: 45 }))).toEqual(noFit("control-size"));
    expect(placeFloatingVoice(input({ visualViewport: box(0, 0, 190, 300) }))).toEqual(noFit("insufficient-space"));
    expect(placeFloatingVoice(input({ available: box(700, 700, 300, 200) }))).toEqual(noFit("insufficient-space"));
    expect(placeFloatingVoice(input({ safeInsets: { top: 800, bottom: 60, left: 0, right: 0 } }))).toEqual(noFit("insufficient-space"));
    expect(placeFloatingVoice(input({ clearance: -1 }))).toEqual(noFit("invalid-geometry"));
    expect(placeFloatingVoice(input({ visualViewport: box(0, 0, Infinity, 300) }))).toEqual(noFit("invalid-geometry"));
    expect(placeFloatingVoice(input({ available: box(Number.NaN, 0, 393, 852) }))).toEqual(noFit("invalid-geometry"));
    expect(placeFloatingVoice(input({ protectedRects: { ...empty, caret: [box(0, 0, -1, 44)] } }))).toEqual(noFit("invalid-geometry"));
    const incomplete = { ...empty, focus: undefined } as unknown as VoicePlacementProtected;
    expect(placeFloatingVoice(input({ protectedRects: incomplete }))).toEqual(noFit("invalid-geometry"));
    expect(placeFloatingVoice(input({ protectedRects: { ...empty, caret: Array<VoicePlacementRect>(1) } }))).toEqual(noFit("invalid-geometry"));
    expect(placeFloatingVoice(input({ protectedRects: { ...empty, focus: Array.from({ length: 33 }, () => box(0, 0, 1, 1)) } }))).toEqual(noFit("invalid-geometry"));
  });

  test("placement reads immutable inputs without changing session, focus, or geometry facts", () => {
    const frozen = Object.freeze(input({
      available: Object.freeze(box(0, 0, 393, 852)),
      protectedRects: Object.freeze({ ...empty, caret: Object.freeze([Object.freeze(box(300, 770, 0, 24))]) }),
      preferredPoint: Object.freeze({ x: 300, y: 780 })
    }));
    const before = JSON.stringify(frozen);
    const first = placed(placeFloatingVoice(frozen));
    expect(JSON.stringify(frozen)).toBe(before);
    expect(placeFloatingVoice(frozen)).toEqual(first);
    expect(hasClearance(first.rect, frozen.protectedRects.caret[0]!, frozen.clearance)).toBe(true);
  });
});
