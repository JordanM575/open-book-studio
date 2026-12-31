/**
 * Portable geometry and committed preference for the two writing panels. The caller alone owns
 * DOM measurement, pointer capture and the current workspace visit. No storage or host effects.
 */
export const WORKSPACE_SPLIT = {
  wideViewport: 1000,
  minimumPane: 320,
  dividerWidth: 44,
  keyboardStep: 24
} as const;

export type AgentSide = "left" | "right";
export type WritingPanel = "editor" | "agent";

export interface WorkspaceSplitPreference {
  readonly agentSide: AgentSide;
  /** null preserves the existing desktop default instead of committing a measured clamp. */
  readonly agentShare: number | null;
}

export interface WorkspaceSplitLayout {
  readonly viewportWidth: number;
  /** The editor/Agent group width, after Chapters and outer gutters, including the divider. */
  readonly groupWidth: number;
  readonly contentWidth: number;
  readonly dividerWidth: number;
  readonly agentSide: AgentSide;
  readonly editorWidth: number;
  readonly agentWidth: number;
  /** Physical offset of the divider's left edge within the measured group. */
  readonly dividerOffset: number;
  readonly minOffset: number;
  readonly maxOffset: number;
}

export function defaultWorkspaceSplit(): WorkspaceSplitPreference {
  return { agentSide: "right", agentShare: null };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/** A narrow or unmeasured frame uses the existing compact sheet; it never erases a preference. */
export function resolveWorkspaceSplit(
  preference: WorkspaceSplitPreference,
  measuredGroupWidth: number,
  viewportWidth: number
): WorkspaceSplitLayout | null {
  if (!Number.isFinite(measuredGroupWidth) || !Number.isFinite(viewportWidth) ||
      viewportWidth < WORKSPACE_SPLIT.wideViewport || measuredGroupWidth > viewportWidth) return null;
  // Floor available space rather than overflowing a fractional client rectangle.
  const groupWidth = Math.floor(measuredGroupWidth);
  if (!Number.isSafeInteger(groupWidth)) return null;
  const contentWidth = groupWidth - WORKSPACE_SPLIT.dividerWidth;
  const minimum = WORKSPACE_SPLIT.minimumPane;
  if (contentWidth < minimum * 2) return null;
  const agentSide = preference.agentSide === "left" ? "left" : "right";
  const share = preference.agentShare;
  const desired = share !== null && Number.isFinite(share) && share >= 0 && share <= 1
    ? share * contentWidth
    : clamp(viewportWidth * 0.3, 320, 400);
  const agentWidth = clamp(Math.round(desired), minimum, contentWidth - minimum);
  const editorWidth = contentWidth - agentWidth;
  return {
    viewportWidth, groupWidth, contentWidth, dividerWidth: WORKSPACE_SPLIT.dividerWidth,
    agentSide, editorWidth, agentWidth,
    dividerOffset: agentSide === "left" ? agentWidth : editorWidth,
    minOffset: minimum,
    maxOffset: contentWidth - minimum
  };
}

/** The physical splitter position is the same keyboard/pointer value in either panel order. */
export function resizeWorkspaceSplit(
  preference: WorkspaceSplitPreference,
  layout: WorkspaceSplitLayout,
  dividerOffset: number
): WorkspaceSplitPreference {
  if (preference.agentSide !== layout.agentSide || !Number.isFinite(dividerOffset)) return preference;
  const offset = clamp(Math.round(dividerOffset), layout.minOffset, layout.maxOffset);
  if (offset === layout.dividerOffset) return preference;
  const agentWidth = layout.agentSide === "left" ? offset : layout.contentWidth - offset;
  return { agentSide: preference.agentSide, agentShare: agentWidth / layout.contentWidth };
}

export function resizeWorkspaceSplitByKey(
  preference: WorkspaceSplitPreference,
  layout: WorkspaceSplitLayout,
  key: string
): WorkspaceSplitPreference {
  switch (key) {
    case "ArrowLeft":
      return resizeWorkspaceSplit(preference, layout, layout.dividerOffset - WORKSPACE_SPLIT.keyboardStep);
    case "ArrowRight":
      return resizeWorkspaceSplit(preference, layout, layout.dividerOffset + WORKSPACE_SPLIT.keyboardStep);
    case "Home":
      return resizeWorkspaceSplit(preference, layout, layout.minOffset);
    case "End":
      return resizeWorkspaceSplit(preference, layout, layout.maxOffset);
    default:
      return preference;
  }
}

/** Named non-drag action; the other panel still keeps its minimum width. */
export function expandWritingPanel(
  preference: WorkspaceSplitPreference,
  layout: WorkspaceSplitLayout,
  panel: WritingPanel
): WorkspaceSplitPreference {
  const left = panel === (layout.agentSide === "left" ? "agent" : "editor");
  return resizeWorkspaceSplit(preference, layout, left ? layout.maxOffset : layout.minOffset);
}

/** Idempotent drop/menu destination, not a toggle that a repeated event could reverse. */
export function placeAgentPanel(preference: WorkspaceSplitPreference, agentSide: AgentSide): WorkspaceSplitPreference {
  return preference.agentSide === agentSide ? preference : { ...preference, agentSide };
}

export interface WorkspaceSplitDrag {
  readonly owner: object;
  readonly pointerId: number;
  readonly groupLeft: number;
  readonly startX: number;
  readonly layout: WorkspaceSplitLayout;
  readonly preference: WorkspaceSplitPreference;
}

/** Start only inside a valid measured split with room to move. Keep preview separate from commit. */
export function beginWorkspaceSplitDrag(
  preference: WorkspaceSplitPreference,
  layout: WorkspaceSplitLayout,
  owner: object,
  pointerId: number,
  groupLeft: number,
  clientX: number
): WorkspaceSplitDrag | null {
  if (preference.agentSide !== layout.agentSide || layout.minOffset === layout.maxOffset ||
      !Number.isSafeInteger(pointerId) || pointerId < 0 ||
      !Number.isFinite(groupLeft) || !Number.isFinite(clientX) ||
      clientX < groupLeft + layout.dividerOffset ||
      clientX > groupLeft + layout.dividerOffset + layout.dividerWidth) return null;
  return { owner, pointerId, groupLeft, startX: clientX, layout, preference };
}

/**
 * Absolute delta from the captured start, not incremental edits. The caller supplies its live
 * gesture/visit owner and stable committed preference object (not the preview). A retired owner,
 * changed committed preference, different pointer, moved/reflowed group, changed order or compact
 * frame cannot produce a preview/commit. Discard the session on pointercancel/lost capture, Escape,
 * close or resize; nothing is queued.
 */
export function previewWorkspaceSplitDrag(
  drag: WorkspaceSplitDrag,
  owner: object,
  pointerId: number,
  groupLeft: number,
  clientX: number,
  current: WorkspaceSplitLayout | null,
  committed: WorkspaceSplitPreference
): WorkspaceSplitPreference | null {
  if (owner !== drag.owner || committed !== drag.preference || pointerId !== drag.pointerId || groupLeft !== drag.groupLeft ||
      !Number.isFinite(clientX) || !current ||
      current.groupWidth !== drag.layout.groupWidth || current.viewportWidth !== drag.layout.viewportWidth ||
      current.agentSide !== drag.layout.agentSide) return null;
  return resizeWorkspaceSplit(drag.preference, drag.layout, drag.layout.dividerOffset + clientX - drag.startX);
}
