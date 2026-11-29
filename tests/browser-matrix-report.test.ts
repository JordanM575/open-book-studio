import { describe, expect, test } from "bun:test";
import { summariseChecks } from "../scripts/browser-matrix-report.mjs";

describe("browser matrix skip accounting", () => {
  test("a skip is reported apart from the gate, not counted as a pass", () => {
    const result = summariseChecks([
      { name: "pass", ok: true, skipped: false },
      { name: "unsupported api", ok: false, skipped: true },
      { name: "also pass", ok: true, skipped: false }
    ]);

    expect(result).toEqual({ required: 2, passed: 2, skipped: 1, ok: true });
  });

  test("a failed attempted check still fails the gate", () => {
    const result = summariseChecks([
      { name: "pass", ok: true, skipped: false },
      { name: "fail", ok: false, skipped: false },
      { name: "unsupported api", ok: false, skipped: true }
    ]);

    expect(result.ok).toBe(false);
    expect(result.passed).toBe(1);
    expect(result.skipped).toBe(1);
  });

  test("no checks at all cannot pass the gate", () => {
    expect(summariseChecks([])).toEqual({ required: 0, passed: 0, skipped: 0, ok: false });
  });
});
