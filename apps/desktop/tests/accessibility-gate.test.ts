import { describe, expect, test } from "bun:test";
import {
  COMPOSER_FOCUS_LIMIT,
  EDITOR_FOCUS_LIMIT,
  TRAP_WINDOW,
  focusTrapped,
  reachFrom,
  summarizeAxe
} from "../../../scripts/accessibility-gate.mjs";

function violation(impact: string, id: string) {
  return { impact, id, help: `${id} help`, nodes: [] };
}

describe("accessibility gate", () => {
  test("critical and serious findings fail the gate", () => {
    const { failing, reported } = summarizeAxe([
      violation("critical", "button-name"),
      violation("serious", "label-content-name-mismatch"),
      violation("moderate", "landmark-one-main"),
      violation("minor", "region")
    ]);
    expect(failing.map((entry) => entry.id)).toEqual(["button-name", "label-content-name-mismatch"]);
    expect(reported.map((entry) => entry.id)).toEqual(["landmark-one-main", "region"]);
  });

  test("a clean scan passes with nothing reported", () => {
    expect(summarizeAxe([])).toEqual({ failing: [], reported: [] });
    expect(summarizeAxe([violation("moderate", "region")]).failing).toEqual([]);
  });

  test("reach counts the first matching tab stop and reports a miss honestly", () => {
    const stops = ["back", "search", "manuscript-text", "chapter-title"];
    const isEditor = (stop: string) => stop === "manuscript-text";
    expect(reachFrom(stops, isEditor)).toEqual({ reached: true, stops: 3 });
    expect(reachFrom(stops.slice(0, 2), isEditor)).toEqual({ reached: false, stops: 2 });
    expect(reachFrom([], isEditor)).toEqual({ reached: false, stops: 0 });
  });

  test("a trap is a repeated tail, not a short or varied one", () => {
    expect(focusTrapped([...Array(12).fill("toolbar"), ...Array(TRAP_WINDOW).fill("stuck")])).toBe(true);
    expect(focusTrapped(["one", "two", "three"])).toBe(false);
    expect(focusTrapped(["one", ...Array(TRAP_WINDOW - 1).fill("two")])).toBe(false);
  });

  test("the focus budgets stay finite and the editor keeps slack", () => {
    expect(EDITOR_FOCUS_LIMIT).toBeGreaterThan(0);
    expect(COMPOSER_FOCUS_LIMIT).toBeGreaterThan(0);
    // The measured editor stop at this head is 27; the budget must stay above it.
    expect(EDITOR_FOCUS_LIMIT).toBeGreaterThanOrEqual(27);
    expect(EDITOR_FOCUS_LIMIT).toBeLessThanOrEqual(COMPOSER_FOCUS_LIMIT);
  });
});
