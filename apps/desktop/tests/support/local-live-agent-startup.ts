/**
 * Test-support design for the future local-native real Agent startup owner. Deliberately not
 * imported by production main. A shape match never permits startup or credentials/transport.
 * The eventual main owner must intercept this flag BEFORE userData/settings or instance lock.
 */
import { dirname, join } from "node:path";
import type { LocalLiveCandidate } from "./local-live-agent-shape";
import { inspectLocalScreenshotLaunch, type LocalLaunchShape } from "./local-agent-screenshot-plan";

export const LOCAL_AGENT_STARTUP_FLAG = "STUDIO_LOCAL_LIVE_AGENT_CHECK";
const SCENARIO = "single-discuss-screenshot-v1";
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_AGE = 30_000;

export interface NativeLocalStartupObservation {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly packaged: boolean;
  readonly headless: boolean;
  readonly platform: string;
  readonly appPath: string;
  readonly entry: string;
  readonly executable: string;
  readonly pid: number;
}

export interface NativeLocalStartupExpected {
  /** Host-local shape, bound to private launch authority independently of renderer or env. */
  readonly plan: LocalLaunchShape;
  readonly candidate: LocalLiveCandidate;
  readonly parentPid: number;
  readonly childPid: number;
  /** Digest of a one-time inherited local-channel challenge. Not a key or an env permit. */
  readonly launchChallengeSha256: string;
  readonly providerWorkspaceId: string;
  readonly providerKeyRef: string;
  readonly policyReceiptId: string;
  readonly policyReceiptSha256: string;
  readonly transportReceiptId: string;
  readonly transportReceiptSha256: string;
}

export interface NativeLocalTransportObservation {
  readonly workspaceScope: string;
  readonly keyScope: string;
  readonly buildScope: string;
  readonly trialId: string;
  readonly authorityReceiptId: string;
  readonly authorityReceiptSha256: string;
  readonly parentPid: number;
  readonly childPid: number;
  readonly launchChallengeSha256: string;
  readonly providerWorkspaceId: string;
  readonly providerKeyRef: string;
  readonly policyReceiptId: string;
  readonly policyReceiptSha256: string;
  readonly transportReceiptId: string;
  readonly transportReceiptSha256: string;
  readonly observedAt: number;
  readonly connectionId: "conn_localagentqa";
  readonly provider: "openrouter";
  readonly modelId: string;
  readonly endpointId: string;
  readonly wireSelector: string;
  /** Future trusted host actual observations; no booleans here are authority. */
  readonly localChannelBound: true;
  readonly selectedProtectedConnectionOnly: true;
  readonly noCredentialEnvOrProfileCopy: true;
  readonly effectiveWorkspacePolicyBound: true;
  readonly exactWireGateInstalled: true;
  readonly requestTimeAllChargesBoundToZero: true;
  readonly noProviderFallback: true;
  readonly oneShotTrial: true;
  readonly beforeSettings: true;
  readonly beforeInstanceLock: true;
}

function fields(value: unknown, expectedKeys: readonly string[]): Record<string, unknown> | null {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    // Fail on extra or missing names before requesting ANY property descriptor/value. In
    // particular, a misplaced credential env variable is refused without reading its value.
    const keys = Reflect.ownKeys(value);
    if (keys.length !== expectedKeys.length ||
        keys.some(key => typeof key !== "string" || !expectedKeys.includes(key))) return null;
    const result: Record<string, unknown> = Object.create(null);
    for (const key of expectedKeys) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      if (!d || !("value" in d)) return null;
      result[key] = d.value;
    }
    return result;
  } catch { return null; }
}

function id(value: unknown): value is string {
  // Opaque identifiers only; raw keys/URLs do not belong in this diagnostic contract.
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value) && !/^sk[-_]/i.test(value);
}
function digest(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}
function pid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function localAgentStartupRequested(env: NativeLocalStartupObservation["env"]): boolean {
  // Presence (even empty/invalid/accessor) is a refusal path, never ordinary launch fallthrough.
  try { return Object.hasOwn(env, LOCAL_AGENT_STARTUP_FLAG); }
  catch { return true; }
}

/** The future owner supplies this exact new environment to its visible child, not inherited shell state. */
export function localAgentStartupEnv(plan: LocalLaunchShape): Readonly<Record<string, string>> {
  return Object.freeze({
    PATH: "/usr/bin:/bin",
    HOME: dirname(plan.profile),
    STUDIO_TEST: "1",
    STUDIO_VISIBLE: "1",
    STUDIO_USER_DATA: plan.profile,
    STUDIO_WINDOW_SIZE: "1440x900",
    [LOCAL_AGENT_STARTUP_FLAG]: SCENARIO
  });
}

function exactEnvironment(actual: unknown, expected: Readonly<Record<string, string>>): boolean {
  const a = fields(actual, Object.keys(expected));
  if (!a || Object.keys(a).length !== Object.keys(expected).length) return false;
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(a, key) && a[key] === value);
}

const REQUIRED_PROOF_FIELDS = [
  "workspaceScope", "keyScope", "buildScope", "trialId", "authorityReceiptId", "authorityReceiptSha256",
  "parentPid", "childPid", "launchChallengeSha256", "providerWorkspaceId", "providerKeyRef",
  "policyReceiptId", "policyReceiptSha256", "transportReceiptId", "transportReceiptSha256", "observedAt",
  "connectionId", "provider", "modelId", "endpointId", "wireSelector", "localChannelBound",
  "selectedProtectedConnectionOnly", "noCredentialEnvOrProfileCopy", "effectiveWorkspacePolicyBound",
  "exactWireGateInstalled", "requestTimeAllChargesBoundToZero", "noProviderFallback", "oneShotTrial",
  "beforeSettings", "beforeInstanceLock"
] as const;

/** Test-only proof shape; never authorizes app.setPath, instance lock, provider or credential. */
export function inspectNativeLocalStartup(
  observed: NativeLocalStartupObservation, expected: NativeLocalStartupExpected, value: unknown, now: number
): { shapeMatched: boolean; startupAllowed: false } {
  const denied = { shapeMatched: false, startupAllowed: false } as const;
  try {
    const p = fields(value, REQUIRED_PROOF_FIELDS), c = expected.candidate, plan = expected.plan;
    if (!localAgentStartupRequested(observed.env) || !exactEnvironment(observed.env, localAgentStartupEnv(plan)) ||
        observed.packaged !== false || observed.headless !== false || observed.platform !== "darwin" ||
        observed.appPath !== plan.appDir || observed.entry !== join(plan.appDir, "out", "main", "index.cjs") ||
        observed.executable !== plan.electronExecutable || observed.pid !== expected.childPid ||
        !pid(expected.parentPid) || !pid(expected.childPid) || expected.parentPid === expected.childPid ||
        c.workspaceScope !== plan.workspaceScope || c.buildScope !== plan.buildScope ||
        !digest(expected.launchChallengeSha256) || !id(expected.providerWorkspaceId) || expected.providerWorkspaceId === c.workspaceScope || !id(expected.providerKeyRef) ||
        !id(expected.policyReceiptId) || !digest(expected.policyReceiptSha256) ||
        !id(expected.transportReceiptId) || !digest(expected.transportReceiptSha256) ||
        !Number.isSafeInteger(c.observedAt) || c.observedAt < 0 || c.observedAt > Number.MAX_SAFE_INTEGER - MAX_AGE ||
        !Number.isSafeInteger(c.expiresAt) || c.expiresAt !== c.observedAt + MAX_AGE ||
        !Number.isSafeInteger(now) || now < c.observedAt || now >= c.expiresAt ||
        !p || Object.keys(p).length !== REQUIRED_PROOF_FIELDS.length ||
        !REQUIRED_PROOF_FIELDS.every(key => Object.hasOwn(p, key))) return denied;
    if (p.workspaceScope !== c.workspaceScope || p.keyScope !== c.keyScope || p.buildScope !== c.buildScope ||
        p.trialId !== c.trialId || p.authorityReceiptId !== c.authorityReceiptId ||
        p.authorityReceiptSha256 !== c.authorityReceiptSha256 || p.parentPid !== expected.parentPid ||
        p.childPid !== expected.childPid || p.launchChallengeSha256 !== expected.launchChallengeSha256 ||
        p.providerWorkspaceId !== expected.providerWorkspaceId || p.providerKeyRef !== expected.providerKeyRef ||
        p.policyReceiptId !== expected.policyReceiptId || p.policyReceiptSha256 !== expected.policyReceiptSha256 ||
        p.transportReceiptId !== expected.transportReceiptId || p.transportReceiptSha256 !== expected.transportReceiptSha256 ||
        typeof p.observedAt !== "number" || !Number.isSafeInteger(p.observedAt) ||
        p.observedAt < c.observedAt || p.observedAt > now || now - p.observedAt >= MAX_AGE ||
        p.connectionId !== "conn_localagentqa" || p.provider !== "openrouter" || p.modelId !== c.modelId ||
        p.endpointId !== c.endpointId || p.wireSelector !== c.wireSelector ||
        !["localChannelBound", "selectedProtectedConnectionOnly", "noCredentialEnvOrProfileCopy",
          "effectiveWorkspacePolicyBound", "exactWireGateInstalled", "requestTimeAllChargesBoundToZero",
          "noProviderFallback", "oneShotTrial", "beforeSettings", "beforeInstanceLock"].every(key => p[key] === true)) return denied;
    return { shapeMatched: true, startupAllowed: false };
  } catch { return denied; }
}

interface NativeStartupOwner {
  /**
   * Future same-host authenticated one-shot channel before any settings or lock. No environment-provided
   * authority JSON, no renderer certificate, no direct provider request and no secret transfer.
   * The private owner independently verifies parent/child executable and instance, keychain scope,
   * provider workspace/default policy and actual installed transport before issuing observations.
   */
  receiveCheckedLocalStartup(): Promise<{ expected: NativeLocalStartupExpected; transport: unknown }>;
}

function qualifiedNativeStartupOwner(): NativeStartupOwner | undefined {
  return undefined;
}

export type NativeStartupDecision =
  | { kind: "not-requested"; startupAllowed: false }
  | { kind: "refused"; reason: "native-startup-owner-not-qualified" | "startup-shape-refused"; startupAllowed: false }
  | { kind: "shape-only"; startupAllowed: false };

/**
 * Future pre-lock gate; not wired. No caller-supplied owner, no exported registration, and no
 * app.setPath. Even a future installed owner cannot startup-grant from this test-only function.
 */
export async function inspectLocalAgentStartupIfRequested(observed: NativeLocalStartupObservation): Promise<NativeStartupDecision> {
  if (!localAgentStartupRequested(observed.env)) return { kind: "not-requested", startupAllowed: false };
  const owner = qualifiedNativeStartupOwner();
  if (!owner) return { kind: "refused", reason: "native-startup-owner-not-qualified", startupAllowed: false };
  try {
    const { expected, transport } = await owner.receiveCheckedLocalStartup();
    if (!inspectNativeLocalStartup(observed, expected, transport, Date.now()).shapeMatched) {
      return { kind: "refused", reason: "startup-shape-refused", startupAllowed: false };
    }
    // Actual main recheck of profile and entire pinned runtime closure, before any local settings.
    const actual = inspectLocalScreenshotLaunch(dirname(expected.plan.profile), expected.plan.build);
    if (!actual.shapeMatched || actual.dispatchAllowed !== false ||
        actual.plan.profile !== expected.plan.profile || actual.plan.libraryRoot !== expected.plan.libraryRoot ||
        actual.plan.workspaceScope !== expected.plan.workspaceScope || actual.plan.buildScope !== expected.plan.buildScope ||
        actual.plan.appDir !== expected.plan.appDir || actual.plan.electronExecutable !== expected.plan.electronExecutable ||
        !exactEnvironment(observed.env, localAgentStartupEnv(actual.plan)) ||
        !inspectNativeLocalStartup(observed, expected, transport, Date.now()).shapeMatched) {
      return { kind: "refused", reason: "startup-shape-refused", startupAllowed: false };
    }
    return { kind: "shape-only", startupAllowed: false };
  } catch {
    return { kind: "refused", reason: "startup-shape-refused", startupAllowed: false };
  }
}
