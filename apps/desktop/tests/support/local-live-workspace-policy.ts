/**
 * Non-dispatching test support for the effective remote workspace policy of a local Discuss trial.
 * The local fixture workspace scope is NOT an OpenRouter workspace ID. The future qualified host
 * must independently bind the dedicated authenticated key to the remote workspace and read its
 * effective inherited policy; none of these caller-provided shapes authorizes credentials or fetch.
 */
import type { LocalLiveCandidate } from "./local-live-agent-shape";

const MAX_POLICY_AGE_MS = 30_000;

export interface LocalLiveWorkspacePolicyExpected {
  readonly workspaceScope: string;
  readonly keyScope: string;
  readonly buildScope: string;
  readonly trialId: string;
  readonly authorityReceiptId: string;
  readonly authorityReceiptSha256: string;
  /** Opaque non-secret provider identifiers, never the API key or a UI label. */
  readonly providerWorkspaceId: string;
  readonly providerKeyRef: string;
  readonly policyReceiptId: string;
  readonly policyReceiptSha256: string;
  readonly preventOverrides: boolean;
}

export interface LocalLiveWorkspacePolicyObservation extends LocalLiveWorkspacePolicyExpected {
  readonly observedAt: number;
  readonly key: {
    readonly providerWorkspaceId: string;
    readonly providerKeyRef: string;
    readonly authenticatedKeyRead: true;
    readonly workspaceBindingVerified: true;
    readonly limitUsd: 0;
    readonly remainingUsd: 0;
    readonly includeByokInLimit: true;
  };
  readonly byok: {
    readonly providerWorkspaceId: string;
    readonly providerKeyRef: string;
    readonly applicableWorkspaceCredentials: 0;
    /** Includes shared/applicable account integrations inherited into this workspace. */
    readonly applicableInheritedCredentials: 0;
    readonly unknownApplicableCredentials: 0;
    readonly inheritanceResolved: true;
    readonly effectiveIntegrationsResolved: true;
    /** Must be independently provider-enforceable at dispatch, not a screenshot or an old read. */
    readonly noByokAtDispatch: true;
  };
  readonly plugins: {
    readonly providerWorkspaceId: string;
    readonly providerKeyRef: string;
    readonly workspaceDefaultsRead: true;
    readonly inheritedDefaultsRead: true;
    readonly effectiveDefaultsResolved: true;
    readonly effectiveEnabledDefaults: 0;
    readonly effectiveBillableDefaults: 0;
    readonly unknownEffectiveDefaults: 0;
    readonly preventOverridesRead: true;
    readonly preventOverrides: boolean;
    /** Omission of request plugins alone is never evidence for this condition. */
    readonly noDefaultPluginsAtDispatch: true;
  };
}

export type LocalLiveWorkspacePolicyDecision =
  | { readonly policyShapeMatched: true; readonly dispatchAllowed: false }
  | { readonly policyShapeMatched: false; readonly dispatchAllowed: false;
      readonly reason: "malformed" | "scope" | "stale" | "key" | "byok" | "plugins" };

function fields(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const result: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor) || typeof key !== "string") return null;
      result[key] = descriptor.value;
    }
    return result;
  } catch { return null; }
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value &&
    !value.startsWith("sk-or-") && !value.startsWith("Bearer ");
}
function digest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}
function clock(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= 0 && value <= Number.MAX_SAFE_INTEGER - MAX_POLICY_AGE_MS;
}
const LOCAL_ID_FIELDS = ["workspaceScope", "keyScope", "buildScope", "trialId", "authorityReceiptId"] as const;
const REMOTE_ID_FIELDS = ["providerWorkspaceId", "providerKeyRef", "policyReceiptId"] as const;
type Refusal = Extract<LocalLiveWorkspacePolicyDecision, { policyShapeMatched: false }>["reason"];
function refused(reason: Refusal): LocalLiveWorkspacePolicyDecision {
  return { policyShapeMatched: false, dispatchAllowed: false, reason };
}

/**
 * Shape-check the independently expected policy receipt against the same isolated trial, exact
 * provider workspace/key binding, effective BYOK inheritance and effective plugin defaults.
 * Both Prevent overrides states are representable: the state must match the independent receipt
 * and the effective defaults must all be known absent. Never infer that omission overrides defaults.
 * This function does not verify a provider signature, qualify D-116, change settings, or permit dispatch.
 */
export function evaluateLocalLiveWorkspacePolicy(
  candidateValue: LocalLiveCandidate,
  expectedValue: unknown,
  observationValue: unknown,
  now: number
): LocalLiveWorkspacePolicyDecision {
  const candidate = fields(candidateValue), expected = fields(expectedValue), observation = fields(observationValue);
  if (!candidate || !expected || !observation || !clock(now) ||
      !LOCAL_ID_FIELDS.every((key) => id(candidate[key]) && id(expected[key]) && id(observation[key])) ||
      !REMOTE_ID_FIELDS.every((key) => id(expected[key]) && id(observation[key])) ||
      !digest(candidate.authorityReceiptSha256) || !digest(expected.authorityReceiptSha256) ||
      !digest(observation.authorityReceiptSha256) || !digest(expected.policyReceiptSha256) ||
      !digest(observation.policyReceiptSha256) || typeof expected.preventOverrides !== "boolean" ||
      typeof observation.preventOverrides !== "boolean" || !clock(candidate.observedAt) ||
      !clock(candidate.expiresAt) || !clock(observation.observedAt)) return refused("malformed");
  if (expected.providerWorkspaceId === candidate.workspaceScope ||
      !LOCAL_ID_FIELDS.every((key) => candidate[key] === expected[key] && expected[key] === observation[key]) ||
      !REMOTE_ID_FIELDS.every((key) => expected[key] === observation[key]) ||
      candidate.authorityReceiptSha256 !== expected.authorityReceiptSha256 ||
      expected.authorityReceiptSha256 !== observation.authorityReceiptSha256 ||
      expected.policyReceiptSha256 !== observation.policyReceiptSha256 ||
      expected.preventOverrides !== observation.preventOverrides) return refused("scope");
  if (candidate.expiresAt !== candidate.observedAt + MAX_POLICY_AGE_MS ||
      now < candidate.observedAt || now >= candidate.expiresAt ||
      now < observation.observedAt || now >= observation.observedAt + MAX_POLICY_AGE_MS) return refused("stale");
  const key = fields(observation.key), byok = fields(observation.byok), plugins = fields(observation.plugins);
  if (!key || !byok || !plugins) return refused("malformed");
  if (![key, byok, plugins].every((part) => part.providerWorkspaceId === expected.providerWorkspaceId &&
      part.providerKeyRef === expected.providerKeyRef)) return refused("scope");
  if (key.authenticatedKeyRead !== true || key.workspaceBindingVerified !== true ||
      key.limitUsd !== 0 || key.remainingUsd !== 0 || key.includeByokInLimit !== true) return refused("key");
  if (byok.applicableWorkspaceCredentials !== 0 || byok.applicableInheritedCredentials !== 0 ||
      byok.unknownApplicableCredentials !== 0 || byok.inheritanceResolved !== true ||
      byok.effectiveIntegrationsResolved !== true || byok.noByokAtDispatch !== true) return refused("byok");
  if (plugins.workspaceDefaultsRead !== true || plugins.inheritedDefaultsRead !== true ||
      plugins.effectiveDefaultsResolved !== true || plugins.effectiveEnabledDefaults !== 0 ||
      plugins.effectiveBillableDefaults !== 0 || plugins.unknownEffectiveDefaults !== 0 ||
      plugins.preventOverridesRead !== true || plugins.preventOverrides !== expected.preventOverrides ||
      plugins.noDefaultPluginsAtDispatch !== true) return refused("plugins");
  return { policyShapeMatched: true, dispatchAllowed: false };
}
