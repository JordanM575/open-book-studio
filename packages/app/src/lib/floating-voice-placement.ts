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

/** The idle avatar has no status rail or Stop control. Its own measured 44px target is the
 * complete interactive surface; never supply fictitious status/Stop dimensions for this mode. */
type VoicePlacementGeometry = Omit<FloatingVoicePlacementInput,
  "statusWidth" | "statusHeight" | "stopTargetWidth" | "stopTargetHeight" |
  "horizontalPadding" | "verticalPadding" | "controlGap">;
export type VoiceAvatarPresentation = "idle-avatar" | "active-status-only" | "active-avatar";
export type VoiceAvatarStopRole = "listening" | "turn";

/** Actual measured rectangles in overlay-local CSS pixels, including wrapped/alert status text.
 * content must enclose all displayed targets and status (not merely the avatar). */
export interface VoiceAvatarMeasuredLayout {
  readonly content: VoicePlacementRect;
  readonly avatar: VoicePlacementRect;
  readonly statuses: readonly VoicePlacementRect[];
  readonly stops: readonly { readonly role: VoiceAvatarStopRole; readonly rect: VoicePlacementRect }[];
}
export interface FloatingVoiceAvatarPlacementInput extends VoicePlacementGeometry {
  readonly layout: VoiceAvatarMeasuredLayout;
}
export type FloatingVoiceAvatarStatusPlacementInput = FloatingVoiceAvatarPlacementInput;
export type FloatingVoiceAvatarActivePlacementInput = FloatingVoiceAvatarPlacementInput;

type VoicePlacementMeasurement =
  | { kind: "status-stop"; statusWidth: number; statusHeight: number; stopTargetWidth: number; stopTargetHeight: number;
      horizontalPadding: number; verticalPadding: number; controlGap: number }
  | { kind: "checked-avatar" };

export type FloatingVoicePlacementResult =
  | { readonly kind: "placed"; readonly rect: VoicePlacementRect; readonly safeRect: VoicePlacementRect }
  | { readonly kind: "no-fit"; readonly reason: "invalid-geometry" | "control-size" | "insufficient-space" | "protected-space" | "blocking-modal";
      readonly fallback: "checked-dedicated-presentation" };

export type FloatingVoiceAvatarPlacementResult =
  | (Extract<FloatingVoicePlacementResult, { kind: "placed" }> & {
      readonly presentation: VoiceAvatarPresentation;
      readonly layout: VoiceAvatarMeasuredLayout;
    })
  | (Extract<FloatingVoicePlacementResult, { kind: "no-fit" }> & { readonly presentation: VoiceAvatarPresentation });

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

function noFit(reason: Extract<FloatingVoicePlacementResult, { kind: "no-fit" }>["reason"]): Extract<FloatingVoicePlacementResult, { kind: "no-fit" }> {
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

function contains(outer: VoicePlacementRect, inner: VoicePlacementRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;
}

function avatarLayoutError(layout: VoiceAvatarMeasuredLayout, presentation: VoiceAvatarPresentation,
  overlay: Readonly<{ width: number; height: number }>): "invalid-geometry" | "control-size" | null {
  if (!layout || !overlay || !positive(overlay.width) || !positive(overlay.height) ||
      !validRect(layout.content) || !validRect(layout.avatar) || !Array.isArray(layout.statuses) ||
      !Array.isArray(layout.stops) || layout.statuses.length > 4 || layout.stops.length > 2) return "invalid-geometry";
  if (presentation === "idle-avatar" ? layout.statuses.length !== 0 || layout.stops.length !== 0 :
      presentation === "active-status-only" ? layout.statuses.length < 1 || layout.stops.length !== 0 :
      layout.statuses.length < 1 || layout.stops.length < 1) return "control-size";
  const roles = new Set<VoiceAvatarStopRole>();
  for (const stop of layout.stops) {
    if (!stop || (stop.role !== "listening" && stop.role !== "turn") || roles.has(stop.role) || !validRect(stop.rect)) {
      return "invalid-geometry";
    }
    roles.add(stop.role);
    if (stop.rect.width < MIN_STOP || stop.rect.height < MIN_STOP) return "control-size";
  }
  for (const status of layout.statuses) if (!validRect(status)) return "invalid-geometry";
  if (layout.avatar.width < MIN_STOP || layout.avatar.height < MIN_STOP) return "control-size";
  const overlayRect = { x: 0, y: 0, width: overlay.width, height: overlay.height };
  const visible = [layout.avatar, ...layout.statuses, ...layout.stops.map((stop) => stop.rect)];
  if (!contains(overlayRect, layout.content) || visible.some((rect) => !contains(layout.content, rect))) return "control-size";
  for (let index = 0; index < visible.length; index++) {
    const current = visible[index];
    if (current && visible.slice(index + 1).some((other) => overlaps(current, other))) return "control-size";
  }
  return null;
}

const copyRect = (rect: VoicePlacementRect): VoicePlacementRect => Object.freeze({
  x: rect.x, y: rect.y, width: rect.width, height: rect.height
});

function copyAvatarLayout(layout: VoiceAvatarMeasuredLayout): VoiceAvatarMeasuredLayout {
  return Object.freeze({
    content: copyRect(layout.content), avatar: copyRect(layout.avatar),
    statuses: Object.freeze(layout.statuses.map(copyRect)),
    stops: Object.freeze(layout.stops.map((stop) => Object.freeze({ role: stop.role, rect: copyRect(stop.rect) })))
  });
}

/** Read expected roles once as dense own-data values. A malformed/accessor-backed caller cannot
 * replace one real Stop role with a duplicate or introduce a different target during validation. */
function expectedAvatarRoles(input: readonly VoiceAvatarStopRole[]): readonly VoiceAvatarStopRole[] | null {
  try {
    if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) return null;
    const extent = Object.getOwnPropertyDescriptor(input, "length")?.value;
    if (!Number.isSafeInteger(extent) || extent < 0 || extent > 2 || Reflect.ownKeys(input).length !== extent + 1) return null;
    const roles: VoiceAvatarStopRole[] = [];
    for (let index = 0; index < extent; index++) {
      const entry = Object.getOwnPropertyDescriptor(input, String(index));
      if (!entry || !("value" in entry) || !entry.enumerable ||
          (entry.value !== "listening" && entry.value !== "turn") || roles.includes(entry.value)) return null;
      roles.push(entry.value);
    }
    return roles;
  } catch { return null; }
}

/** Recheck the actual rendered state's expected target roles/status count against the receipt.
 * No free mode label, fabricated/omitted target, or out-of-safe-rect placement qualifies. */
export function checkedVoiceAvatarRect(placement: FloatingVoiceAvatarPlacementResult,
  presentation: VoiceAvatarPresentation, statusCount: number, stopRoles: readonly VoiceAvatarStopRole[]): VoicePlacementRect | null {
  if (presentation !== "idle-avatar" && presentation !== "active-status-only" && presentation !== "active-avatar") return null;
  if (!Number.isSafeInteger(statusCount) || statusCount < 0 || statusCount > 4) return null;
  const roles = expectedAvatarRoles(stopRoles);
  if (!roles || (presentation === "idle-avatar" ? statusCount !== 0 || roles.length !== 0 :
      presentation === "active-status-only" ? statusCount < 1 || roles.length !== 0 :
      statusCount < 1 || roles.length < 1)) return null;
  if (!placement || placement.kind !== "placed" || placement.presentation !== presentation ||
      !validRect(placement.rect) || !validRect(placement.safeRect) || !contains(placement.safeRect, placement.rect) ||
      avatarLayoutError(placement.layout, presentation, placement.rect)) return null;
  if (placement.layout.statuses.length !== statusCount || placement.layout.stops.length !== roles.length ||
      !roles.every((role) => placement.layout.stops.some((stop) => stop.role === role))) return null;
  return placement.rect;
}

/**
 * Search corners and the finite set of protected-rectangle edge positions, nearest to the requested
 * corner/drag. Never scale the overlay or the Stop target. Layout callers must still measure actual
 * visibility/hit/focus after positioning; this is not proof of an admitted session or painted UI.
 * Modal geometry is a hard refusal: the checked fallback must respect the existing modal owner,
 * not open a competing modal on top of it.
 */
export function placeFloatingVoice(input: FloatingVoicePlacementInput): FloatingVoicePlacementResult {
  if (!input) return noFit("invalid-geometry");
  return placeVoiceGeometry(input, {
    kind: "status-stop", statusWidth: input.statusWidth, statusHeight: input.statusHeight,
    stopTargetWidth: input.stopTargetWidth, stopTargetHeight: input.stopTargetHeight,
    horizontalPadding: input.horizontalPadding, verticalPadding: input.verticalPadding, controlGap: input.controlGap
  });
}

function placeAvatar(input: FloatingVoiceAvatarPlacementInput, presentation: VoiceAvatarPresentation): FloatingVoiceAvatarPlacementResult {
  if (!input) return { ...noFit("invalid-geometry"), presentation };
  const error = avatarLayoutError(input.layout, presentation, input.overlay);
  if (error) return { ...noFit(error), presentation };
  const result = placeVoiceGeometry(input, { kind: "checked-avatar" });
  return result.kind === "placed" ? Object.freeze({
    ...result, rect: copyRect(result.rect), safeRect: copyRect(result.safeRect), presentation,
    layout: copyAvatarLayout(input.layout)
  }) : { ...result, presentation };
}

export function placeFloatingVoiceAvatar(input: FloatingVoiceAvatarPlacementInput): FloatingVoiceAvatarPlacementResult {
  return placeAvatar(input, "idle-avatar");
}

export function placeFloatingVoiceAvatarStatus(input: FloatingVoiceAvatarStatusPlacementInput): FloatingVoiceAvatarPlacementResult {
  return placeAvatar(input, "active-status-only");
}

export function placeFloatingVoiceAvatarActive(input: FloatingVoiceAvatarActivePlacementInput): FloatingVoiceAvatarPlacementResult {
  return placeAvatar(input, "active-avatar");
}

function placeVoiceGeometry(input: VoicePlacementGeometry, measurement: VoicePlacementMeasurement): FloatingVoicePlacementResult {
  const validMeasurement = measurement.kind === "status-stop"
    ? positive(measurement.statusWidth) && positive(measurement.statusHeight) &&
      positive(measurement.stopTargetWidth) && positive(measurement.stopTargetHeight) &&
      nonnegative(measurement.horizontalPadding) && nonnegative(measurement.verticalPadding) && nonnegative(measurement.controlGap)
    : true;
  if (!input || !validRect(input.available) || !validRect(input.visualViewport) ||
      !input.safeInsets || !input.overlay || !input.protectedRects ||
      !positive(input.overlay.width) || !positive(input.overlay.height) ||
      !validMeasurement || !nonnegative(input.clearance) ||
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
  if (measurement.kind === "status-stop") {
    const requiredWidth = measurement.statusWidth + measurement.stopTargetWidth + measurement.controlGap + 2 * measurement.horizontalPadding;
    const requiredHeight = Math.max(measurement.statusHeight, measurement.stopTargetHeight) + 2 * measurement.verticalPadding;
    if (measurement.stopTargetWidth < MIN_STOP || measurement.stopTargetHeight < MIN_STOP ||
        width < requiredWidth || height < requiredHeight) return noFit("control-size");
  }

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
