import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { LocalLiveCandidate } from "./support/local-live-agent-shape";
import {
  evaluateLocalLiveWorkspacePolicy, type LocalLiveWorkspacePolicyExpected, type LocalLiveWorkspacePolicyObservation
} from "./support/local-live-workspace-policy";

const NOW = 1000;
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const LOCAL = {
  workspaceScope: "synthetic-local-fixture-workspace", keyScope: "synthetic-local-key-scope",
  buildScope: "synthetic-build", trialId: "synthetic-trial", authorityReceiptId: "synthetic-authority-receipt",
  authorityReceiptSha256: digest("synthetic authority receipt")
} as const;
const REMOTE = { providerWorkspaceId: "synthetic-remote-workspace", providerKeyRef: "synthetic-remote-key-ref" } as const;
const CANDIDATE: LocalLiveCandidate = {
  ...LOCAL, modelId: "prime-intellect/intellect-4:free", endpointId: "primeintellect/mxfp8",
  wireSelector: "primeintellect/mxfp8", observedAt: NOW, expiresAt: NOW + 30_000,
  systemPromptSha256: digest("synthetic shape only")
};
function expected(preventOverrides = false): LocalLiveWorkspacePolicyExpected {
  return { ...LOCAL, ...REMOTE, preventOverrides, policyReceiptId: "synthetic-policy-receipt",
    policyReceiptSha256: digest("synthetic effective policy receipt") };
}
function observation(preventOverrides = false): LocalLiveWorkspacePolicyObservation {
  return {
    ...expected(preventOverrides), observedAt: NOW,
    key: { ...REMOTE, authenticatedKeyRead: true, workspaceBindingVerified: true,
      limitUsd: 0, remainingUsd: 0, includeByokInLimit: true },
    byok: { ...REMOTE, applicableWorkspaceCredentials: 0, applicableInheritedCredentials: 0,
      unknownApplicableCredentials: 0, inheritanceResolved: true, effectiveIntegrationsResolved: true,
      noByokAtDispatch: true },
    plugins: { ...REMOTE, workspaceDefaultsRead: true, inheritedDefaultsRead: true,
      effectiveDefaultsResolved: true, effectiveEnabledDefaults: 0, effectiveBillableDefaults: 0,
      unknownEffectiveDefaults: 0, preventOverridesRead: true, preventOverrides, noDefaultPluginsAtDispatch: true }
  };
}

describe("local real-Discuss remote workspace policy shape (never dispatch authority)", () => {
  test("the same independently expected provider workspace/key and effective no-default policy is necessary even with no explicit request plugins", () => {
    for (const prevent of [false, true]) {
      expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(prevent), observation(prevent), NOW)).toEqual({
        policyShapeMatched: true, dispatchAllowed: false
      });
    }
    const baseline = observation();
    for (const changed of [
      { ...baseline, providerWorkspaceId: "other-remote-workspace" },
      { ...baseline, providerKeyRef: "other-remote-key" },
      { ...baseline, key: { ...baseline.key, providerWorkspaceId: LOCAL.workspaceScope } },
      { ...baseline, key: { ...baseline.key, providerKeyRef: "other" } },
      { ...baseline, byok: { ...baseline.byok, providerWorkspaceId: "other" } },
      { ...baseline, plugins: { ...baseline.plugins, providerKeyRef: "other" } },
      { ...baseline, authorityReceiptSha256: digest("different authority") },
      { ...baseline, policyReceiptSha256: digest("different policy") },
      { ...baseline, buildScope: "other-build" }, { ...baseline, trialId: "other-trial" },
      { ...baseline, preventOverrides: true }
    ]) expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), changed, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "scope"
    });
    const conflated = { ...expected(), providerWorkspaceId: LOCAL.workspaceScope };
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, conflated, { ...baseline, ...conflated,
      key: { ...baseline.key, providerWorkspaceId: LOCAL.workspaceScope },
      byok: { ...baseline.byok, providerWorkspaceId: LOCAL.workspaceScope },
      plugins: { ...baseline.plugins, providerWorkspaceId: LOCAL.workspaceScope }
    }, NOW)).toEqual({ policyShapeMatched: false, dispatchAllowed: false, reason: "scope" });
    expect(evaluateLocalLiveWorkspacePolicy({ ...CANDIDATE, keyScope: "other" }, expected(), baseline, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "scope"
    });
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), baseline, NOW + 30_000)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "stale"
    });
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), { ...baseline, observedAt: NOW + 1 }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "stale"
    });
    expect(evaluateLocalLiveWorkspacePolicy({ ...CANDIDATE, expiresAt: NOW + 31_000 }, expected(), baseline, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "stale"
    });
  });

  test("the authenticated dedicated key must bind to the remote workspace, and inherited BYOK cannot be ignored", () => {
    const baseline = observation();
    for (const key of [
      { ...baseline.key, authenticatedKeyRead: false }, { ...baseline.key, workspaceBindingVerified: false },
      { ...baseline.key, limitUsd: null }, { ...baseline.key, remainingUsd: 1 },
      { ...baseline.key, includeByokInLimit: false }
    ]) expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), { ...baseline, key }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "key"
    });
    for (const byok of [
      { ...baseline.byok, applicableWorkspaceCredentials: 1 },
      { ...baseline.byok, applicableInheritedCredentials: 1 },
      { ...baseline.byok, unknownApplicableCredentials: null },
      { ...baseline.byok, inheritanceResolved: false },
      { ...baseline.byok, effectiveIntegrationsResolved: false },
      { ...baseline.byok, noByokAtDispatch: false }
    ]) expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), { ...baseline, byok }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "byok"
    });
  });

  test("workspace defaults, inherited defaults and Prevent overrides must be resolved; enabled or unknown defaults hold", () => {
    const baseline = observation(true);
    for (const plugins of [
      { ...baseline.plugins, workspaceDefaultsRead: false },
      { ...baseline.plugins, inheritedDefaultsRead: false },
      { ...baseline.plugins, effectiveDefaultsResolved: false },
      { ...baseline.plugins, effectiveEnabledDefaults: 1 },
      { ...baseline.plugins, effectiveBillableDefaults: 1 },
      { ...baseline.plugins, unknownEffectiveDefaults: null },
      { ...baseline.plugins, preventOverridesRead: false },
      { ...baseline.plugins, preventOverrides: false },
      { ...baseline.plugins, noDefaultPluginsAtDispatch: false }
    ]) expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(true), { ...baseline, plugins }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "plugins"
    });
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(true), { ...baseline, plugins: undefined }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "malformed"
    });
  });

  test("malformed accessors are never invoked and apparent secret-shaped references are not accepted", () => {
    let reads = 0;
    const poison = <T extends object>(value: T, field: string) => Object.defineProperty(value, field, {
      enumerable: true, get() { reads += 1; throw new Error("No getter should run"); }
    });
    const baseline = observation();
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, poison(expected(), "providerWorkspaceId"), baseline, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "malformed"
    });
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), poison(observation(), "byok"), NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "malformed"
    });
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, expected(), { ...baseline, plugins: poison({ ...baseline.plugins }, "preventOverrides") }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "malformed"
    });
    expect(evaluateLocalLiveWorkspacePolicy(CANDIDATE, { ...expected(), providerKeyRef: "sk-or-synthetic-placeholder" },
      { ...baseline, providerKeyRef: "sk-or-synthetic-placeholder" }, NOW)).toEqual({
      policyShapeMatched: false, dispatchAllowed: false, reason: "malformed"
    });
    expect(reads).toBe(0);
  });
});
