/**
 * Fast-command gate list (spec 012 T004/T029), kept pure so it can be tested without
 * launching any gate. `scripts/verify.mjs` is the only consumer.
 *
 * Bun's default per-test timeout is 5s. Under shared-box load (several full suites at once)
 * that deadline can expire inside a hook before the test body starts; the shared happy-dom
 * lifecycle then reports a cascade of misleading DOM failures for unrelated files. A bounded
 * 60s timeout gives a slow hook room to finish without weakening any assertion or hiding a
 * genuine failure. Overall runtime stays gated by the 5m fast / 20m suite budgets.
 */
export const TEST_TIMEOUT_MS = 60_000;

export const GATES = [
  { name: "build:info", run: ["bun", "run", "build:info"] },
  { name: "lint", run: ["bun", "run", "lint"] },
  { name: "typecheck", run: ["bun", "run", "typecheck"] },
  { name: "quarantine:check", run: ["bun", "run", "quarantine:check"] },
  { name: "waiver:check", run: ["bun", "run", "waiver:check"] },
  { name: "test", run: ["bun", "test", "--timeout", String(TEST_TIMEOUT_MS)] },
  { name: "build", run: ["bun", "run", "build"] },
  { name: "build:web", run: ["bun", "run", "build:web"] }
];
