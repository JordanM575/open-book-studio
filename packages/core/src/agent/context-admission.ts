import type { SdkContextEnvelopeReceipt } from "./context";

/**
 * A pure, caller-supplied numerical fit check. A real host must establish the
 * route and tokenizer profile, digest the exact immutable request and enforce
 * its output cap at each SDK dispatch. This is not that authority.
 */
export interface ContextBudgetBinding {
  readonly routeId: string;
  readonly routeRevision: number;
  readonly modelId: string;
  readonly tokenizerProfileId: string;
  readonly requestDigest: string;
}

export interface ContextBudgetFacts {
  readonly binding: ContextBudgetBinding;
  readonly measuredPromptAndToolsBytes: number;
  readonly contextWindowTokens: number | null;
  readonly estimatedInputTokens: number | null;
  /** Extra input/framing allowance, not an output allowance. Explicit zero is known. */
  readonly inputReserveTokens: number | null;
  readonly outputReserveTokens: number | null;
}

type ContextBudgetRefusal =
  | "invalid-binding"
  | "re-admission-required"
  | "missing-envelope-measurement"
  | "unknown-token-facts"
  | "invalid-token-facts"
  | "token-total-overflow"
  | "context-window-exceeded";

export type ContextBudgetAssessment =
  | { status: "fits"; requiredTokens: number; remainingTokens: number; dispatchAllowed: false }
  | { status: "refused"; reason: ContextBudgetRefusal; requiredTokens: number | null; dispatchAllowed: false };

function nonnegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function boundedIdentity(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.trim() === value;
}

function validBinding(binding: ContextBudgetBinding): boolean {
  return boundedIdentity(binding.routeId) && Number.isSafeInteger(binding.routeRevision) && binding.routeRevision > 0 &&
    boundedIdentity(binding.modelId) && boundedIdentity(binding.tokenizerProfileId) &&
    typeof binding.requestDigest === "string" && /^[a-f0-9]{64}$/.test(binding.requestDigest);
}

function sameBinding(a: ContextBudgetBinding, b: ContextBudgetBinding): boolean {
  return a.routeId === b.routeId && a.routeRevision === b.routeRevision && a.modelId === b.modelId &&
    a.tokenizerProfileId === b.tokenizerProfileId && a.requestDigest === b.requestDigest;
}

function refuse(reason: ContextBudgetRefusal, requiredTokens: number | null = null): ContextBudgetAssessment {
  return { status: "refused", reason, requiredTokens, dispatchAllowed: false };
}

/**
 * The digest and tokenizer estimates are external facts, not derived from byte
 * counts here. Changing a route, model, profile or request demands new facts
 * even if its serialized byte count is unchanged. No payload or identity is
 * retained in the result, and a numerical fit never authorizes transport.
 */
export function assessContextBudget(
  current: ContextBudgetBinding,
  envelope: SdkContextEnvelopeReceipt,
  facts: ContextBudgetFacts
): ContextBudgetAssessment {
  if (!validBinding(current) || !validBinding(facts.binding)) return refuse("invalid-binding");
  if (!sameBinding(current, facts.binding)) return refuse("re-admission-required");
  const bytes = envelope.bytes?.promptAndTools;
  if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes <= 0) return refuse("missing-envelope-measurement");
  if (!Number.isSafeInteger(facts.measuredPromptAndToolsBytes) || facts.measuredPromptAndToolsBytes <= 0) {
    return refuse("invalid-token-facts");
  }
  if (bytes !== facts.measuredPromptAndToolsBytes) return refuse("re-admission-required");
  const { contextWindowTokens: window, estimatedInputTokens: estimate, inputReserveTokens: inputReserve,
    outputReserveTokens: outputReserve } = facts;
  if (window === null || estimate === null || inputReserve === null || outputReserve === null ||
      envelope.contextWindowTokens === null || envelope.requestedOutputTokens === null) return refuse("unknown-token-facts");
  if (!nonnegativeInteger(estimate) || !nonnegativeInteger(inputReserve) ||
      !nonnegativeInteger(window) || window === 0 || !nonnegativeInteger(outputReserve) || outputReserve === 0 ||
      !nonnegativeInteger(envelope.contextWindowTokens) || envelope.contextWindowTokens === 0 ||
      !nonnegativeInteger(envelope.requestedOutputTokens) || envelope.requestedOutputTokens === 0) {
    return refuse("invalid-token-facts");
  }
  if (window !== envelope.contextWindowTokens || outputReserve !== envelope.requestedOutputTokens) {
    return refuse("re-admission-required");
  }
  if (estimate > Number.MAX_SAFE_INTEGER - inputReserve ||
      estimate + inputReserve > Number.MAX_SAFE_INTEGER - outputReserve) return refuse("token-total-overflow");
  const requiredTokens = estimate + inputReserve + outputReserve;
  if (requiredTokens > window) return refuse("context-window-exceeded", requiredTokens);
  return { status: "fits", requiredTokens, remainingTokens: window - requiredTokens, dispatchAllowed: false };
}
