import { describe, expect, test } from "bun:test";
import {
  beginWorkspaceSplitDrag,
  defaultWorkspaceSplit,
  expandWritingPanel,
  placeAgentPanel,
  previewWorkspaceSplitDrag,
  resizeWorkspaceSplit,
  resizeWorkspaceSplitByKey,
  resolveWorkspaceSplit,
  WORKSPACE_SPLIT,
  type WorkspaceSplitPreference
} from "@ai-book-studio/app/lib/workspace-split";

function wide(preference: WorkspaceSplitPreference, groupWidth = 1144, viewportWidth = 1440) {
  const layout = resolveWorkspaceSplit(preference, groupWidth, viewportWidth);
  if (!layout) throw new Error("fixture requires a measured desktop split");
  return layout;
}

describe("writing panel split geometry (pure, no DOM or host)", () => {
  test("preserves the old desktop Agent width default and reserves an actual 44px divider", () => {
    const preference = defaultWorkspaceSplit();
    expect(preference).toEqual({ agentSide: "right", agentShare: null });
    const desktop = wide(preference);
    expect(desktop).toMatchObject({
      groupWidth: 1144, contentWidth: 1100, dividerWidth: 44, editorWidth: 700,
      agentWidth: 400, dividerOffset: 700, minOffset: 320, maxOffset: 780
    });
    const smaller = wide(preference, 728, 1024);
    expect(smaller).toMatchObject({ editorWidth: 364, agentWidth: 320, dividerOffset: 364 });
    expect(smaller.editorWidth + smaller.agentWidth + smaller.dividerWidth).toBe(728);
    expect(wide(preference, 704, 1000)).toMatchObject({ editorWidth: 340, agentWidth: 320 });
    expect(preference.agentShare).toBeNull();
  });

  test("compact/unmeasured/insufficient frames fail closed without erasing preference", () => {
    const preference = { agentSide: "left", agentShare: 0.65 } as const;
    for (const width of [320, 393, 744, 768, 852, 999]) {
      expect(resolveWorkspaceSplit(preference, width, width)).toBeNull();
    }
    expect(resolveWorkspaceSplit(preference, 683.99, 1024)).toBeNull();
    expect(resolveWorkspaceSplit(preference, Number.NaN, 1440)).toBeNull();
    expect(resolveWorkspaceSplit(preference, Infinity, 1440)).toBeNull();
    expect(resolveWorkspaceSplit(preference, 1450, 1440)).toBeNull();
    expect(resolveWorkspaceSplit(preference, 1144, Number.NaN)).toBeNull();
    const resumed = wide(preference);
    expect(resumed.agentSide).toBe("left");
    expect(resumed.agentWidth).toBe(715);
    expect(preference).toEqual({ agentSide: "left", agentShare: 0.65 });
  });

  test("a measured clamp never overwrites an authored share; fractional group space never overflows", () => {
    const preference = { agentSide: "right", agentShare: 0.8 } as const;
    const small = wide(preference, 728.9, 1024);
    expect(small.editorWidth).toBe(320);
    expect(small.agentWidth).toBe(364);
    expect(small.editorWidth + small.agentWidth + small.dividerWidth).toBe(728);
    expect(preference.agentShare).toBe(0.8);
    const large = wide(preference, 1500, 1920);
    expect(large.editorWidth).toBe(320);
    expect(large.agentWidth).toBe(1136);
    const restored = wide(preference, 2044, 2560);
    expect(restored.agentWidth).toBe(1600);
    expect(restored.editorWidth).toBe(400);
    for (const invalid of [NaN, Infinity, -0.25, 1.5]) {
      expect(wide({ agentSide: "right", agentShare: invalid }).agentWidth).toBe(400);
    }
  });

  test("physical keyboard divider movement is coherent on either side, Home/End stay in bounds", () => {
    const original = defaultWorkspaceSplit();
    const right = wide(original);
    const leftStep = resizeWorkspaceSplitByKey(original, right, "ArrowLeft");
    expect(wide(leftStep).dividerOffset).toBe(700 - WORKSPACE_SPLIT.keyboardStep);
    expect(wide(leftStep).agentWidth).toBe(424);
    const rightStep = resizeWorkspaceSplitByKey(original, right, "ArrowRight");
    expect(wide(rightStep).agentWidth).toBe(376);
    const swapped = placeAgentPanel(original, "left");
    const left = wide(swapped);
    expect(left.agentWidth).toBe(400);
    expect(wide(resizeWorkspaceSplitByKey(swapped, left, "ArrowLeft")).agentWidth).toBe(376);
    expect(wide(resizeWorkspaceSplitByKey(swapped, left, "ArrowRight")).agentWidth).toBe(424);
    for (const preference of [original, swapped]) {
      const layout = wide(preference);
      expect(wide(resizeWorkspaceSplitByKey(preference, layout, "Home")).dividerOffset).toBe(320);
      expect(wide(resizeWorkspaceSplitByKey(preference, layout, "End")).dividerOffset).toBe(780);
      expect(resizeWorkspaceSplitByKey(preference, layout, "Tab")).toBe(preference);
      expect(resizeWorkspaceSplit(preference, layout, layout.dividerOffset)).toBe(preference);
      expect(resizeWorkspaceSplit(preference, layout, Infinity)).toBe(preference);
    }
  });

  test("named non-drag expansion and side placement preserve the other pane and reset the default", () => {
    const original = defaultWorkspaceSplit();
    const expanded = expandWritingPanel(original, wide(original), "agent");
    expect(wide(expanded)).toMatchObject({ editorWidth: 320, agentWidth: 780 });
    const moved = placeAgentPanel(expanded, "left");
    expect(wide(moved)).toMatchObject({ editorWidth: 320, agentWidth: 780, dividerOffset: 780 });
    expect(moved.agentShare).toBe(expanded.agentShare);
    expect(placeAgentPanel(moved, "left")).toBe(moved); // Repeated identical drop cannot toggle.
    const manuscript = expandWritingPanel(moved, wide(moved), "editor");
    expect(wide(manuscript)).toMatchObject({ editorWidth: 780, agentWidth: 320, dividerOffset: 320 });
    const reset = defaultWorkspaceSplit();
    expect(reset).toEqual(original);
    expect(wide(reset).agentWidth).toBe(400);
  });

  test("pointer preview is absolute, commits no preference until the caller accepts it", () => {
    const preference = defaultWorkspaceSplit();
    const layout = wide(preference);
    const owner = {};
    const groupLeft = 296;
    const x = groupLeft + layout.dividerOffset + 22;
    const drag = beginWorkspaceSplitDrag(preference, layout, owner, 7, groupLeft, x);
    if (!drag) throw new Error("fixture requires a valid divider drag");
    const first = previewWorkspaceSplitDrag(drag, owner, 7, groupLeft, x - 80, layout, preference);
    if (!first) throw new Error("first preview missing");
    expect(wide(first).agentWidth).toBe(480);
    const next = previewWorkspaceSplitDrag(drag, owner, 7, groupLeft, x - 20, wide(first), preference);
    if (!next) throw new Error("second preview missing");
    expect(wide(next).agentWidth).toBe(420);
    expect(preference.agentShare).toBeNull();
    const clamped = previewWorkspaceSplitDrag(drag, owner, 7, groupLeft, x - 2000, wide(next), preference);
    expect(clamped && wide(clamped).dividerOffset).toBe(layout.minOffset);
    const returned = previewWorkspaceSplitDrag(drag, owner, 7, groupLeft, x, wide(next), preference);
    expect(returned).toBe(preference);
  });

  test("stale owner, pointer, commitment, geometry or breakpoint cannot preview or commit", () => {
    const preference = defaultWorkspaceSplit();
    const layout = wide(preference);
    const owner = {};
    const left = 296;
    const x = left + layout.dividerOffset;
    const drag = beginWorkspaceSplitDrag(preference, layout, owner, 7, left, x);
    if (!drag) throw new Error("fixture requires a valid divider drag");
    expect(previewWorkspaceSplitDrag(drag, {}, 7, left, x + 10, layout, preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 8, left, x + 10, layout, preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left + 1, x + 10, layout, preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left, NaN, layout, preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left, x + 10, null, preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left, x + 10, wide(preference, 1145), preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left, x + 10, wide(preference, 1144, 1441), preference)).toBeNull();
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left, x + 10, wide(placeAgentPanel(preference, "left")), preference)).toBeNull();
    // Even an ABA reset to equal values has a new committed object; an old drag cannot win.
    expect(previewWorkspaceSplitDrag(drag, owner, 7, left, x + 10, layout, defaultWorkspaceSplit())).toBeNull();
    expect(beginWorkspaceSplitDrag(preference, layout, owner, -1, left, x)).toBeNull();
    expect(beginWorkspaceSplitDrag(preference, layout, owner, 7, left, x - 1)).toBeNull();
    expect(beginWorkspaceSplitDrag(preference, layout, owner, 7, left, x + layout.dividerWidth + 1)).toBeNull();
    const fixed = wide(preference, 684, 1000);
    expect(fixed.minOffset).toBe(fixed.maxOffset);
    expect(beginWorkspaceSplitDrag(preference, fixed, owner, 7, left, left + fixed.dividerOffset)).toBeNull();
  });
});
