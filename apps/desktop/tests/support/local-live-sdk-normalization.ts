/**
 * Test-only characterization follow-up for the pinned OpenRouter SDK wire.
 * The installed SDK emits one system text-part array and an implicit follow redirect.
 * No network, credential access, production import, or dispatch authorization belongs here.
 * The only supported transformation is that exact system part to its exact string, and
 * an explicit error redirect, before the existing strict #436 envelope checker consumes it.
 */
import { createHash } from "node:crypto";
import {
  createLocalLiveEnvelopeCheck, LOCAL_LIVE_EXPECTED_SYSTEM, LOCAL_LIVE_FIXTURE,
  type LocalLiveCandidate, type LocalLiveWireRequest
} from "./local-live-agent-shape";

const URL = "https://openrouter.ai/api/v1/chat/completions";
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const TRANSFORMS = Object.freeze(["exact-system-single-text-part-to-string", "enforce-redirect-error"] as const);
const OUTER_KEYS = ["workspaceScope", "keyScope", "buildScope", "trialId", "authorityReceiptId",
  "authorityReceiptSha256", "bookId", "chapterId", "connectionId", "mode", "background", "wire"] as const;

export type LocalSdkNormalizationShape =
  | { readonly normalizationShapeMatched: false; readonly dispatchAllowed: false;
      readonly reason: "ownership" | "sdk-shape" | "strict-shape" }
  | { readonly normalizationShapeMatched: true; readonly dispatchAllowed: false;
      readonly checkedEnvelope: LocalLiveWireRequest; readonly originalBodySha256: string;
      readonly normalizedBodySha256: string; readonly transformations: typeof TRANSFORMS };

function exactFields(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const actual = Reflect.ownKeys(value);
    if (actual.length !== keys.length || actual.some((key) => typeof key !== "string" || !keys.includes(key))) return null;
    const result: Record<string, unknown> = Object.create(null);
    // Preserve the observed canonical JSON key order, not a newly invented order.
    for (const key of actual) {
      if (typeof key !== "string") return null;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) return null;
      result[key] = descriptor.value;
    }
    return result;
  } catch { return null; }
}
function exactArray(value: unknown, length: number): unknown[] | null {
  try {
    if (!Array.isArray(value)) return null;
    const keys = Reflect.ownKeys(value), size = Object.getOwnPropertyDescriptor(value, "length");
    if (keys.length !== length + 1 || !size || !("value" in size) || size.value !== length) return null;
    const result: unknown[] = [];
    for (let i = 0; i < length; i++) {
      const entry = Object.getOwnPropertyDescriptor(value, String(i));
      if (!entry || !("value" in entry)) return null;
      result.push(entry.value);
    }
    return result;
  } catch { return null; }
}

type Refusal = Extract<LocalSdkNormalizationShape, { normalizationShapeMatched: false }>["reason"];
function refused(reason: Refusal): LocalSdkNormalizationShape {
  return { normalizationShapeMatched: false, dispatchAllowed: false, reason };
}

/**
 * Checks the original full SDK wire and constructs only the reviewed explicit transformation.
 * A successful shape still returns dispatchAllowed:false. The existing gate must match the
 * normalized envelope and consumes the trial exactly once; no fallback normalization is tried.
 */
export function normalizeLocalSdkEnvelopeShape(
  candidate: LocalLiveCandidate, value: unknown, now: number
): LocalSdkNormalizationShape {
  let gate: ReturnType<typeof createLocalLiveEnvelopeCheck>;
  try { gate = createLocalLiveEnvelopeCheck(candidate); } catch { return refused("strict-shape"); }
  const input = exactFields(value, OUTER_KEYS);
  if (!input || input.workspaceScope !== candidate.workspaceScope || input.keyScope !== candidate.keyScope ||
      input.buildScope !== candidate.buildScope || input.trialId !== candidate.trialId ||
      input.authorityReceiptId !== candidate.authorityReceiptId || input.authorityReceiptSha256 !== candidate.authorityReceiptSha256 ||
      input.bookId !== LOCAL_LIVE_FIXTURE.bookId || input.chapterId !== LOCAL_LIVE_FIXTURE.chapterId ||
      input.connectionId !== LOCAL_LIVE_FIXTURE.connectionId || input.mode !== "discuss" || input.background !== false) {
    return refused("ownership");
  }
  const wire = exactFields(input.wire, ["url", "method", "redirect", "bodyText"]);
  if (!wire || wire.url !== URL || wire.method !== "POST" ||
      (wire.redirect !== "follow" && wire.redirect !== "error") || typeof wire.bodyText !== "string" ||
      new TextEncoder().encode(wire.bodyText).length > LOCAL_LIVE_FIXTURE.maxWireBytes) return refused("sdk-shape");
  let parsed: unknown;
  try { parsed = JSON.parse(wire.bodyText); } catch { return refused("sdk-shape"); }
  if (JSON.stringify(parsed) !== wire.bodyText) return refused("sdk-shape");
  const body = exactFields(parsed, ["model", "messages", "stream", "max_tokens", "provider"]);
  const provider = exactFields(body?.provider, ["only", "allow_fallbacks", "require_parameters", "max_price"]);
  const only = exactArray(provider?.only, 1), prices = exactFields(provider?.max_price, ["prompt", "completion", "request"]);
  if (!body || body.model !== candidate.modelId || body.stream !== true || body.max_tokens !== LOCAL_LIVE_FIXTURE.maxTokens ||
      !provider || !only || only[0] !== candidate.wireSelector || provider.allow_fallbacks !== false ||
      provider.require_parameters !== true || !prices || prices.prompt !== 0 || prices.completion !== 0 || prices.request !== 0) {
    return refused("sdk-shape");
  }
  const messages = exactArray(body.messages, 2);
  const system = exactFields(messages?.[0], ["role", "content"]), user = exactFields(messages?.[1], ["role", "content"]);
  const parts = exactArray(system?.content, 1), textPart = exactFields(parts?.[0], ["type", "text"]);
  if (!messages || !system || system.role !== "system" || !textPart || textPart.type !== "text" ||
      textPart.text !== LOCAL_LIVE_EXPECTED_SYSTEM || !user || user.role !== "user" || user.content !== LOCAL_LIVE_FIXTURE.prompt) {
    return refused("sdk-shape");
  }
  // The canonical original permits one verifiable byte-level change only: the exact system
  // message object. Every other serialized field, key ordering, value and user byte is preserved.
  const originalSystem = JSON.stringify(system);
  const normalizedSystem = { ...system, content: LOCAL_LIVE_EXPECTED_SYSTEM };
  const replacement = JSON.stringify(normalizedSystem);
  if (wire.bodyText.split(originalSystem).length !== 2) return refused("sdk-shape");
  const normalizedBody = wire.bodyText.replace(originalSystem, () => replacement);
  if (normalizedBody !== JSON.stringify({ ...body, messages: [normalizedSystem, messages[1]] }) ||
      new TextEncoder().encode(normalizedBody).length > LOCAL_LIVE_FIXTURE.maxWireBytes) return refused("sdk-shape");
  try {
    const checked = gate({ ...input, wire: { url: URL, method: "POST", redirect: "error", bodyText: normalizedBody } }, now);
    if (!checked.shapeMatched || checked.dispatchAllowed !== false ||
        checked.checkedEnvelope.bodyText !== normalizedBody || checked.checkedEnvelope.redirect !== "error") {
      return refused("strict-shape");
    }
    return {
      normalizationShapeMatched: true, dispatchAllowed: false, checkedEnvelope: checked.checkedEnvelope,
      originalBodySha256: sha256(wire.bodyText), normalizedBodySha256: sha256(normalizedBody),
      transformations: TRANSFORMS
    };
  } catch { return refused("strict-shape"); }
}
