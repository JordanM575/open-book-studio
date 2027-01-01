import { expect, test } from "bun:test";
import type { LocalLiveCandidate } from "./support/local-live-agent-shape";
import type { LocalLaunchShape } from "./support/local-agent-screenshot-plan";
import {
  LOCAL_AGENT_STARTUP_FLAG, inspectLocalAgentStartupIfRequested, inspectNativeLocalStartup,
  localAgentStartupEnv, localAgentStartupRequested, type NativeLocalStartupExpected,
  type NativeLocalStartupObservation, type NativeLocalTransportObservation
} from "./support/local-live-agent-startup";

const NOW = 1_800_000_000_000;
const H = "a".repeat(64);

function fixture() {
  const plan: LocalLaunchShape = {
    profile: "/synthetic-scratch/profile", libraryRoot: "/synthetic-scratch/library",
    appDir: "/synthetic-source/apps/desktop", electronExecutable: "/synthetic-source/node_modules/electron",
    env: { PATH: "/usr/bin:/bin", HOME: "/synthetic-scratch", STUDIO_TEST: "1", STUDIO_VISIBLE: "1",
      STUDIO_USER_DATA: "/synthetic-scratch/profile", STUDIO_WINDOW_SIZE: "1440x900" },
    build: { sourceRoot: "/synthetic-source", commit: "a".repeat(40), tree: "b".repeat(40), version: "0.1.0",
      renderedCommit: "a".repeat(12), buildOutputSha256: H, lockSha256: H,
      runtimeClosureSha256: H, electronExecutable: "/synthetic-source/node_modules/electron", electronSha256: H },
    authorManifestSha256: H, workspaceScope: "local-workspace", buildScope: "local-build"
  };
  // Synthetic, deliberately not a minted real candidate. Shape-matched cannot grant startup.
  const candidate: LocalLiveCandidate = {
    workspaceScope: plan.workspaceScope, keyScope: "local-key-scope", buildScope: plan.buildScope,
    trialId: "synthetic-trial", authorityReceiptId: "synthetic-authority", authorityReceiptSha256: H,
    modelId: "prime-intellect/intellect-4:free", endpointId: "primeintellect/mxfp8",
    wireSelector: "synthetic-selector", observedAt: NOW - 1, systemPromptSha256: H, expiresAt: NOW + 29_999
  };
  const expected: NativeLocalStartupExpected = {
    plan, candidate, parentPid: 101, childPid: 102, launchChallengeSha256: H,
    providerWorkspaceId: "synthetic-provider-workspace", providerKeyRef: "opaque-key-ref",
    policyReceiptId: "synthetic-policy", policyReceiptSha256: H,
    transportReceiptId: "synthetic-transport", transportReceiptSha256: H
  };
  const observed: NativeLocalStartupObservation = {
    env: localAgentStartupEnv(plan), packaged: false, headless: false, platform: "darwin",
    appPath: plan.appDir, entry: plan.appDir + "/out/main/index.cjs", executable: plan.electronExecutable, pid: 102
  };
  const transport: NativeLocalTransportObservation = {
    workspaceScope: candidate.workspaceScope, keyScope: candidate.keyScope, buildScope: candidate.buildScope,
    trialId: candidate.trialId, authorityReceiptId: candidate.authorityReceiptId,
    authorityReceiptSha256: candidate.authorityReceiptSha256,
    parentPid: expected.parentPid, childPid: expected.childPid, launchChallengeSha256: H,
    providerWorkspaceId: expected.providerWorkspaceId, providerKeyRef: expected.providerKeyRef,
    policyReceiptId: expected.policyReceiptId, policyReceiptSha256: H,
    transportReceiptId: expected.transportReceiptId, transportReceiptSha256: H, observedAt: NOW,
    connectionId: "conn_localagentqa", provider: "openrouter", modelId: candidate.modelId,
    endpointId: candidate.endpointId, wireSelector: candidate.wireSelector,
    localChannelBound: true, selectedProtectedConnectionOnly: true, noCredentialEnvOrProfileCopy: true,
    effectiveWorkspacePolicyBound: true, exactWireGateInstalled: true, requestTimeAllChargesBoundToZero: true,
    noProviderFallback: true, oneShotTrial: true, beforeSettings: true, beforeInstanceLock: true
  };
  return { plan, candidate, expected, observed, transport };
}

test("visible native startup environment is exact, explicitly opted in and non-authorizing", () => {
  const f = fixture();
  expect(localAgentStartupEnv(f.plan)).toEqual({
    PATH: "/usr/bin:/bin", HOME: "/synthetic-scratch", STUDIO_TEST: "1", STUDIO_VISIBLE: "1",
    STUDIO_USER_DATA: "/synthetic-scratch/profile", STUDIO_WINDOW_SIZE: "1440x900",
    [LOCAL_AGENT_STARTUP_FLAG]: "single-discuss-screenshot-v1"
  });
  expect(inspectNativeLocalStartup(f.observed, f.expected, f.transport, NOW)).toEqual({ shapeMatched: true, startupAllowed: false });
  expect(localAgentStartupRequested({ [LOCAL_AGENT_STARTUP_FLAG]: "" })).toBe(true);
  expect(localAgentStartupRequested({})).toBe(false);
});

test("startup shape rejects wrong executable or child, real profile, or any extra runtime/credential flag", () => {
  const f = fixture(), refused = { shapeMatched: false, startupAllowed: false } as const;
  for (const observed of [
    { ...f.observed, packaged: true }, { ...f.observed, headless: true }, { ...f.observed, platform: "linux" },
    { ...f.observed, pid: 103 }, { ...f.observed, executable: "/other-electron" },
    { ...f.observed, entry: "/other-entry" }, { ...f.observed, appPath: "/other-app" },
    { ...f.observed, env: { ...f.observed.env, STUDIO_USER_DATA: "/existing-profile" } },
    { ...f.observed, env: { ...f.observed.env, STUDIO_VISIBLE: "0" } },
    { ...f.observed, env: { ...f.observed.env, [LOCAL_AGENT_STARTUP_FLAG]: "" } }
  ]) expect(inspectNativeLocalStartup(observed, f.expected, f.transport, NOW)).toEqual(refused);
  let inspected = 0;
  const extra = Object.defineProperty({ ...f.observed.env }, "OPENROUTER_API_KEY", { enumerable: true, get() { inspected++; throw new Error("must not read credential env"); } });
  expect(inspectNativeLocalStartup({ ...f.observed, env: extra }, f.expected, f.transport, NOW)).toEqual(refused);
  expect(inspected).toBe(0);
  for (const flag of ["STUDIO_CAPTURE", "STUDIO_LIVE_CHECK", "STUDIO_HEADLESS", "STUDIO_BACKEND",
    "STUDIO_BRIDGE", "STUDIO_TEST_MEMORY_VAULT", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE",
    "NODE_OPTIONS", "NODE_PATH", "OPENROUTER_API_KEY", "HEADROOM_PROXY"]) {
    expect(inspectNativeLocalStartup({ ...f.observed, env: { ...f.observed.env, [flag]: "synthetic-forbidden" } },
      f.expected, f.transport, NOW)).toEqual(refused);
  }
});

test("startup shape needs exact fresh bound transport and remote policy; no unknown or extra proof fields", () => {
  const f = fixture(), refused = { shapeMatched: false, startupAllowed: false } as const;
  for (const proof of [
    { ...f.transport, providerWorkspaceId: "other" }, { ...f.transport, providerKeyRef: "other" },
    { ...f.transport, childPid: 103 }, { ...f.transport, launchChallengeSha256: "b".repeat(64) },
    { ...f.transport, trialId: "other" }, { ...f.transport, endpointId: "other" },
    { ...f.transport, policyReceiptSha256: "b".repeat(64) },
    { ...f.transport, transportReceiptSha256: "b".repeat(64) },
    { ...f.transport, observedAt: NOW + 1 }, { ...f.transport, observedAt: NOW - 2 },
    { ...f.transport, localChannelBound: false }, { ...f.transport, selectedProtectedConnectionOnly: false },
    { ...f.transport, noCredentialEnvOrProfileCopy: false }, { ...f.transport, effectiveWorkspacePolicyBound: false },
    { ...f.transport, exactWireGateInstalled: false }, { ...f.transport, requestTimeAllChargesBoundToZero: false },
    { ...f.transport, noProviderFallback: false }, { ...f.transport, oneShotTrial: false },
    { ...f.transport, beforeSettings: false }, { ...f.transport, beforeInstanceLock: false },
    { ...f.transport, extra: "synthetic extra proof field" }
  ]) expect(inspectNativeLocalStartup(f.observed, f.expected, proof, NOW)).toEqual(refused);
  expect(inspectNativeLocalStartup(f.observed, f.expected, f.transport, f.candidate.expiresAt)).toEqual(refused);
  expect(inspectNativeLocalStartup(f.observed, { ...f.expected, providerWorkspaceId: f.candidate.workspaceScope },
    { ...f.transport, providerWorkspaceId: f.candidate.workspaceScope }, NOW)).toEqual(refused);
  for (const candidate of [
    { ...f.candidate, observedAt: Number.NaN }, { ...f.candidate, expiresAt: Number.NaN },
    { ...f.candidate, observedAt: -1 }, { ...f.candidate, observedAt: Number.MAX_SAFE_INTEGER },
    { ...f.candidate, expiresAt: f.candidate.expiresAt + 1 }
  ]) expect(inspectNativeLocalStartup(f.observed, { ...f.expected, candidate }, f.transport, NOW)).toEqual(refused);
  let invoked = 0;
  const getter = Object.defineProperty({ ...f.transport }, "transportReceiptId", { enumerable: true, get() { invoked++; throw new Error("must not read"); } });
  expect(inspectNativeLocalStartup(f.observed, f.expected, getter, NOW)).toEqual(refused);
  expect(invoked).toBe(0);
});

test("disconnected owner refuses before touching private profile, path, or provider, even with opt-in", async () => {
  const f = fixture();
  expect(await inspectLocalAgentStartupIfRequested(f.observed)).toEqual({ kind: "refused",
    reason: "native-startup-owner-not-qualified", startupAllowed: false });
  expect(await inspectLocalAgentStartupIfRequested({ ...f.observed, env: {} })).toEqual({ kind: "not-requested", startupAllowed: false });
  expect(await inspectLocalAgentStartupIfRequested({ ...f.observed, env: { [LOCAL_AGENT_STARTUP_FLAG]: "" } }))
    .toEqual({ kind: "refused", reason: "native-startup-owner-not-qualified", startupAllowed: false });
});
