/**
 * Pure floating voice control placement. Inputs are caller-measured CSS-pixel geometry only;
 * this module owns no DOM, session, capture, permission, provider, focus or dispatch.
 * A no-fit result requires the checked presentation fallback, never a hidden Stop control.
 */
export interface VoicePlacementRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface VoicePlacementInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export type VoicePlacementCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

const PROTECTED_ROLES = ["header", "composer", "approval", "nav", "caret", "selection", "prose", "notice", "editorControls", "focus", "stop", "modal", "transcript"] as const;
export type VoicePlacementProtectedRole = (typeof PROTECTED_ROLES)[number];
/** Explicit empty arrays mean the measured role is absent. A missing role is invalid geometry. */
export type VoicePlacementProtected = Readonly<Record<VoicePlacementProtectedRole, readonly VoicePlacementRect[]>>;

export interface FloatingVoicePlacementInput {
  /** All rectangles are already in the same layout CSS-pixel coordinate system. */
  readonly available: VoicePlacementRect;
  readonly visualViewport: VoicePlacementRect;
  readonly safeInsets: VoicePlacementInsets;
  readonly protectedRects: VoicePlacementProtected;
  /** Actual measured overlay bounds, including visible status and eligible Stop target. */
  readonly overlay: Readonly<{ width: number; height: number }>;
  readonly statusWidth: number;
  readonly statusHeight: number;
  readonly stopTargetWidth: number;
  readonly stopTargetHeight: number;
  /** Measured inner horizontal padding and gap between persistent status/Stop. */
  readonly horizontalPadding: number;
  readonly verticalPadding: number;
  readonly controlGap: number;
  /** CSS token clearance around available bounds and all measured protected controls. */
  readonly clearance: number;
  readonly preferredCorner: VoicePlacementCorner;
  /** Optional measured desired top-left after keyboard reposition or pointer drag. */
  readonly preferredPoint?: Readonly<{ x: number; y: number }> | undefined;
}

export type FloatingVoicePlacementResult =
  | { readonly kind: "placed"; readonly rect: VoicePlacementRect; readonly safeRect: VoicePlacementRect }
  | { readonly kind: "no-fit"; readonly reason: "invalid-geometry" | "control-size" | "insufficient-space" | "protected-space" | "blocking-modal";
      readonly fallback: "checked-dedicated-presentation" };

const LIMIT = 1_000_000;
const MAX_PROTECTED = 32;
const MIN_STOP = 44;
const finite = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= LIMIT;
const nonnegative = (value: number): boolean => finite(value) && value >= 0;
const positive = (value: number): boolean => finite(value) && value > 0;

function validRect(rect: VoicePlacementRect, permitEmpty = false): boolean {
  if (!rect || !finite(rect.x) || !finite(rect.y) ||
      !(permitEmpty ? nonnegative(rect.width) && nonnegative(rect.height) : positive(rect.width) && positive(rect.height))) return false;
  return finite(rect.x + rect.width) && finite(rect.y + rect.height);
}

function noFit(reason: Extract<FloatingVoicePlacementResult, { kind: "no-fit" }>["reason"]): FloatingVoicePlacementResult {
  return { kind: "no-fit", reason, fallback: "checked-dedicated-presentation" };
}

function intersect(a: VoicePlacementRect, b: VoicePlacementRect): VoicePlacementRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

function overlaps(a: VoicePlacementRect, b: VoicePlacementRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x &&
    a.y < b.y + b.height && a.y + a.height > b.y;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/**
 * Search corners and the finite set of protected-rectangle edge positions, nearest to the requested
 * corner/drag. Never scale the overlay or the Stop target. Layout callers must still measure actual
 * visibility/hit/focus after positioning; this is not proof of an admitted session or painted UI.
 * Modal geometry is a hard refusal: the checked fallback must respect the existing modal owner,
 * not open a competing modal on top of it.
 */
export function placeFloatingVoice(input: FloatingVoicePlacementInput): FloatingVoicePlacementResult {
  if (!input || !validRect(input.available) || !validRect(input.visualViewport) ||
      !input.safeInsets || !input.overlay || !input.protectedRects ||
      !positive(input.overlay.width) || !positive(input.overlay.height) ||
      !positive(input.statusWidth) || !positive(input.statusHeight) || !positive(input.stopTargetWidth) || !positive(input.stopTargetHeight) ||
      !nonnegative(input.horizontalPadding) || !nonnegative(input.verticalPadding) || !nonnegative(input.controlGap) || !nonnegative(input.clearance) ||
      ![input.safeInsets.top, input.safeInsets.right, input.safeInsets.bottom, input.safeInsets.left].every(nonnegative) ||
      !["top-left", "top-right", "bottom-left", "bottom-right"].includes(input.preferredCorner) ||
      (input.preferredPoint !== undefined && (!input.preferredPoint || !finite(input.preferredPoint.x) || !finite(input.preferredPoint.y)))) {
    return noFit("invalid-geometry");
  }
  const protectedRects: VoicePlacementRect[] = [];
  for (const role of PROTECTED_ROLES) {
    const measured = input.protectedRects[role];
    if (!Array.isArray(measured) || measured.length > MAX_PROTECTED - protectedRects.length) return noFit("invalid-geometry");
    for (const rect of measured) {
      if (!validRect(rect, true)) return noFit("invalid-geometry");
      protectedRects.push(rect);
    }
  }
  if (input.protectedRects.modal.length) return noFit("blocking-modal");

  const { width, height } = input.overlay;
  const requiredWidth = input.statusWidth + input.stopTargetWidth + input.controlGap + 2 * input.horizontalPadding;
  const requiredHeight = Math.max(input.statusHeight, input.stopTargetHeight) + 2 * input.verticalPadding;
  if (input.stopTargetWidth < MIN_STOP || input.stopTargetHeight < MIN_STOP ||
      width < requiredWidth || height < requiredHeight) return noFit("control-size");

  const viewport = input.visualViewport;
  const insets = input.safeInsets;
  const visualSafe = {
    x: viewport.x + insets.left,
    y: viewport.y + insets.top,
    width: viewport.width - insets.left - insets.right,
    height: viewport.height - insets.top - insets.bottom
  };
  if (!validRect(visualSafe)) return noFit("insufficient-space");
  const visibleAvailable = intersect(input.available, visualSafe);
  if (!visibleAvailable) return noFit("insufficient-space");
  const clearance = input.clearance;
  const safeRect = {
    x: visibleAvailable.x + clearance,
    y: visibleAvailable.y + clearance,
    width: visibleAvailable.width - 2 * clearance,
    height: visibleAvailable.height - 2 * clearance
  };
  if (!validRect(safeRect) || width > safeRect.width || height > safeRect.height) return noFit("insufficient-space");

  const minX = safeRect.x;
  const minY = safeRect.y;
  const maxX = safeRect.x + safeRect.width - width;
  const maxY = safeRect.y + safeRect.height - height;
  const cornerX = input.preferredCorner.endsWith("right") ? maxX : minX;
  const cornerY = input.preferredCorner.startsWith("bottom") ? maxY : minY;
  const preferredX = clamp(input.preferredPoint?.x ?? cornerX, minX, maxX);
  const preferredY = clamp(input.preferredPoint?.y ?? cornerY, minY, maxY);

  // A zero-width caret/focus rect still reserves clearance. Use original coordinates to preserve
  // the physical margin even when the measured obstacle extends beyond the available rectangle.
  const obstacles = protectedRects.map((rect) => ({
    x: rect.x - clearance,
    y: rect.y - clearance,
    width: rect.width + 2 * clearance,
    height: rect.height + 2 * clearance
  })).filter((rect) => overlaps(rect, safeRect));
  const xs = new Set([minX, maxX, preferredX]);
  const ys = new Set([minY, maxY, preferredY]);
  for (const obstacle of obstacles) {
    xs.add(clamp(obstacle.x - width, minX, maxX));
    xs.add(clamp(obstacle.x + obstacle.width, minX, maxX));
    ys.add(clamp(obstacle.y - height, minY, maxY));
    ys.add(clamp(obstacle.y + obstacle.height, minY, maxY));
  }
  let best: VoicePlacementRect | null = null;
  let bestDistance = Infinity;
  let bestCornerDistance = Infinity;
  for (const y of ys) {
    for (const x of xs) {
      const candidate = { x, y, width, height };
      if (obstacles.some((obstacle) => overlaps(candidate, obstacle))) continue;
      const distance = (x - preferredX) ** 2 + (y - preferredY) ** 2;
      const cornerDistance = (x - cornerX) ** 2 + (y - cornerY) ** 2;
      if (distance < bestDistance || (distance === bestDistance && cornerDistance < bestCornerDistance) ||
          (distance === bestDistance && cornerDistance === bestCornerDistance &&
            best !== null && (y < best.y || (y === best.y && x < best.x)))) {
        best = candidate;
        bestDistance = distance;
        bestCornerDistance = cornerDistance;
      }
    }
  }
  return best ? { kind: "placed", rect: best, safeRect } : noFit("protected-space");
}
