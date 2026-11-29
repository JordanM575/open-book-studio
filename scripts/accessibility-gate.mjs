/**
 * Pure gate logic for the T016 accessibility check (spec 012). Imported by both the Playwright
 * driver (`scripts/accessibility-check.mjs`) and the committed unit tests, so the fail/report
 * split is tested without launching a browser.
 */

/** Impacts that fail the gate; everything else is reported, never gated. */
export const FAILING_IMPACTS = ["critical", "serious"];

/**
 * Bounded tab budgets for the two focus journeys the gate walks from the top of the document.
 *
 * The editor budget was set at 20 when the workspace had few chrome controls. At the current head
 * the verified tab order reaches `manuscript-text` at stop 27: eleven toolbar actions, the chapter
 * rail, planning/recovery controls and the chapter-title field all precede the editor, and every
 * stop is a labelled control. The budget stays finite so a new trap or an accidental insertion
 * still fails; it is 30, not the observed 27, to leave three stops of slack for a nearby control.
 * The composer budget is unchanged at 40.
 */
export const EDITOR_FOCUS_LIMIT = 30;
export const COMPOSER_FOCUS_LIMIT = 40;
/** Consecutive identical stops that count as a keyboard trap. */
export const TRAP_WINDOW = 10;

/** Reduce a recorded tab order to the gate's reach verdict. */
export function reachFrom(stops, match) {
  const index = stops.findIndex((stop) => match(stop));
  return index === -1 ? { reached: false, stops: stops.length } : { reached: true, stops: index + 1 };
}

/** A trap is a tail of identical stops; a short or varied tail is not one. */
export function focusTrapped(stops, window = TRAP_WINDOW) {
  if (stops.length < window) return false;
  return new Set(stops.slice(-window)).size <= 1;
}

export function summarizeAxe(violations) {
  const list = violations ?? [];
  return {
    failing: list.filter((violation) => FAILING_IMPACTS.includes(violation.impact ?? "")),
    reported: list.filter((violation) => !FAILING_IMPACTS.includes(violation.impact ?? ""))
  };
}
