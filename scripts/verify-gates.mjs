/**
 * Fast-command gate list (spec 012 T004/T029), kept pure so it can be tested without
 * launching any gate. `scripts/verify.mjs` is the only consumer.
 *
 * Bun's default per-test timeout is 5s. Under shared-box load (several full suites at once)
 * that deadline can expire inside a hook before the test body starts; the shared happy-dom
 * lifecycle then reports a cascade of misleading DOM failures for unrelated files. A bounded
 * 60s timeout gives a slow hook room to finish without weakening any assertion or hiding a
 * genuine failure. Overall runtime stays gated by the 5m fast / 20m suite budgets.
 *
 * Synthetic fixtures are written through the process temporary directory. Some hosts put it on
 * a quota-limited tmpfs where a many-file fixture fails with EDQUOT even though the assertion is
 * sound. `verifyTempRoot` names a stable, owned scratch root under the user's home so the runner
 * can give each invocation its own directory; no assertion, budget or gate is widened by it.
 */
import { homedir } from "node:os";
import { join } from "node:path";

export const TEST_TIMEOUT_MS = 60_000;

/** Owned scratch root for verification fixtures. Pure: no directory is created here. */
export function verifyTempRoot(base = homedir()) {
  return join(base, ".open-book-studio", "verify-tmp");
}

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
