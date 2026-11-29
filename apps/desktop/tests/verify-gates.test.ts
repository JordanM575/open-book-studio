import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { FAST_BUDGET_MS, SUITE_BUDGET_MS } from "../../../scripts/verify-summary.mjs";
import { GATES, TEST_TIMEOUT_MS, verifyTempRoot } from "../../../scripts/verify-gates.mjs";

describe("fast-command gate list", () => {
  test("runs the named gates in order, unchanged", () => {
    expect(GATES.map((gate) => gate.name)).toEqual([
      "build:info",
      "lint",
      "typecheck",
      "quarantine:check",
      "waiver:check",
      "test",
      "build",
      "build:web"
    ]);
    for (const gate of GATES.filter((gate) => gate.name !== "test")) {
      expect(gate.run).toEqual(["bun", "run", gate.name]);
    }
  });

  test("bounds the test gate with a finite, generous timeout", () => {
    const testGate = GATES.find((gate) => gate.name === "test");
    expect(testGate).toBeDefined();
    expect(testGate?.run.slice(0, 2)).toEqual(["bun", "test"]);
    expect(testGate?.run[2]).toBe("--timeout");
    expect(testGate?.run[3]).toBe(String(TEST_TIMEOUT_MS));
    expect(testGate?.run.length).toBe(4);
    expect(Number.isSafeInteger(TEST_TIMEOUT_MS) && TEST_TIMEOUT_MS > 0).toBe(true);
    expect(TEST_TIMEOUT_MS).toBeLessThan(SUITE_BUDGET_MS);
  });

  test("the runtime budgets still fail an overlong gate", () => {
    // The timeout is a per-test grace period, not a substitute for the whole-command budgets.
    expect(FAST_BUDGET_MS).toBeLessThan(SUITE_BUDGET_MS);
    expect(TEST_TIMEOUT_MS).toBeLessThan(FAST_BUDGET_MS);
  });
});

describe("verification scratch root", () => {
  test("names an owned root under the given base without creating it", () => {
    const base = join(homedir(), `.abs-verify-root-${randomUUID()}`);
    expect(verifyTempRoot(base)).toBe(join(base, ".open-book-studio", "verify-tmp"));
    expect(existsSync(base)).toBe(false);
  });

  test("defaults to the user's home, not the process temporary directory", () => {
    expect(verifyTempRoot()).toBe(join(homedir(), ".open-book-studio", "verify-tmp"));
  });
});
