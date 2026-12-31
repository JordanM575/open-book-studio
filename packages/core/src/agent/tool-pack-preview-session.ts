import {
  selectScopedToolNames, WRITING_TOOL_PACK_MANIFEST, WRITING_TOOL_PACK_MANIFEST_SHA256,
  type ScopedToolPackRequest, type ScopedToolSelection, type ScopedToolSelectionInput
} from "./tool-packs";

/**
 * Host-owned synthetic preview context only. A host must establish the actual
 * task/owner binding, not accept an owner supplied by a model or a wire peer.
 * This does not authorize, construct, or expose a tool.
 */
export interface ScopedToolPreviewContext extends Omit<ScopedToolSelectionInput, "request"> {
  readonly owner: object;
  readonly manifestSha256: string;
}

type SelectorRefusal = Extract<ScopedToolSelection, { status: "refused" }>["reason"];
type PreviewRefusal = SelectorRefusal | "stale-generation" | "malformed-request" | "generation-exhausted" | "unobserved-context";

export interface ScopedToolPreview {
  readonly generation: number;
  readonly selection: ScopedToolSelection;
  readonly refusal: PreviewRefusal | null;
  /** A local projection changed. This is not an MCP notification or a live catalog. */
  readonly relistRequired: boolean;
  readonly dispatchAllowed: false;
}

function frozenSelection(selection: ScopedToolSelection): ScopedToolSelection {
  if (selection.status === "refused") return Object.freeze({ ...selection });
  return Object.freeze({ ...selection,
    toolNames: Object.freeze([...selection.toolNames]),
    approvalRequiredToolNames: Object.freeze([...selection.approvalRequiredToolNames])
  });
}

/** Accept decoded plain JSON data in the receiving realm; descriptors avoid
 * ordinary getter invocation. Foreign-realm/custom-prototype arrays are not
 * the local decoded JSON array shape. Proxy reflective traps are not an
 * isolation or resource boundary. */
function readRequest(raw: unknown): ScopedToolPackRequest | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    const prototype = Object.getPrototypeOf(raw);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const keys = Reflect.ownKeys(raw);
    if (keys.length !== 4 || !["manifestSha256", "scopeDigest", "packId", "toolNames"].every(k => keys.includes(k))) return null;
    const data = (key: string): unknown => Object.getOwnPropertyDescriptor(raw, key)?.value;
    const manifestSha256 = data("manifestSha256"), scopeDigest = data("scopeDigest"), packId = data("packId"), names = data("toolNames");
    if (typeof manifestSha256 !== "string" || typeof scopeDigest !== "string" || typeof packId !== "string" || !Array.isArray(names)) return null;
    if (!/^[a-f0-9]{64}$/.test(manifestSha256) || !/^[a-f0-9]{64}$/.test(scopeDigest)) return null;
    const maxPackId = Math.max(...WRITING_TOOL_PACK_MANIFEST.packs.map(pack => pack.id.length));
    const maxName = Math.max(...WRITING_TOOL_PACK_MANIFEST.packs.flatMap(pack => pack.toolNames.map(name => name.length)));
    const maxNames = Math.max(...WRITING_TOOL_PACK_MANIFEST.packs.map(pack => pack.toolNames.length));
    const length: unknown = Object.getOwnPropertyDescriptor(names, "length")?.value;
    if (packId.length === 0 || packId.length > maxPackId || typeof length !== "number" ||
      !Number.isSafeInteger(length) || length === 0 || length > maxNames || length < 0) return null;
    // A decoded array has only its own dense indexed data and length. Check
    // the bounded logical length first; never iterate caller-supplied contents.
    // Reflection is intentional only for the plain decoded JSON contract.
    if (Object.getPrototypeOf(names) !== Array.prototype || Reflect.ownKeys(names).length !== length + 1) return null;
    const toolNames: string[] = [];
    for (let i = 0; i < length; i++) {
      const name: unknown = Object.getOwnPropertyDescriptor(names, String(i))?.value;
      if (typeof name !== "string" || name.length === 0 || name.length > maxName) return null;
      toolNames.push(name);
    }
    return Object.freeze({ manifestSha256, scopeDigest, packId, toolNames: Object.freeze(toolNames) });
  } catch {
    return null;
  }
}

function bindingKey(context: ScopedToolPreviewContext): string {
  return JSON.stringify([context.mode, context.phase, context.scopeDigest, context.manifestSha256,
    context.catalog.map(({ name, tier }) => [name, tier]).sort(),
    [...new Set(context.disabledToolNames)].sort()
  ]);
}

/**
 * Process-local deterministic selection-preview lifecycle. No runtime wiring,
 * schema construction, provider dispatch, persisted token, or grant authority.
 * An old generation is never revived when an identical context returns.
 */
export function createScopedToolPackPreviewSession() {
  let generation = 0;
  let exhausted = false;
  let binding: { owner: object; key: string; manifestSha256: string } | null = null;
  const emptyBaseline = frozenSelection({ status: "selected", toolNames: [], activatedPack: null,
    approvalRequiredToolNames: [], dispatchAllowed: false });
  let baseline = emptyBaseline;
  let active: ScopedToolSelection | null = null;

  const retire = () => {
    active = null;
    if (generation === Number.MAX_SAFE_INTEGER) exhausted = true;
    else generation += 1;
  };
  const result = (selection: ScopedToolSelection, refusal: PreviewRefusal | null, relistRequired: boolean): ScopedToolPreview =>
    Object.freeze({ generation, selection: frozenSelection(selection), refusal, relistRequired, dispatchAllowed: false });

  function matches(context: ScopedToolPreviewContext): boolean {
    return binding !== null && binding.owner === context.owner && binding.key === bindingKey(context);
  }

  // Only the authoritative host observation establishes a committed context.
  function observe(context: ScopedToolPreviewContext): ScopedToolPreview {
    const observed = selectScopedToolNames({ ...context, request: null });
    if (observed.status === "refused") {
      const changed = binding !== null || active !== null || baseline.status !== "refused" || baseline.reason !== observed.reason;
      if (changed) retire();
      binding = null;
      baseline = frozenSelection(observed);
      return result(baseline, observed.reason, changed);
    }
    const changed = !matches(context);
    if (changed) {
      retire();
      binding = { owner: context.owner, key: bindingKey(context), manifestSha256: context.manifestSha256 };
      baseline = frozenSelection(observed);
    }
    if (exhausted) return result(baseline, "generation-exhausted", changed);
    if (binding?.manifestSha256 !== WRITING_TOOL_PACK_MANIFEST_SHA256) return result(baseline, "manifest-mismatch", changed);
    return result(active ?? baseline, null, changed);
  }

  function activate(context: ScopedToolPreviewContext, expectedGeneration: number, raw: unknown): ScopedToolPreview {
    // Do not even consult a stale caller's context or payload. Its receipt is
    // read-only and uses only the last host-observed baseline, never old grants.
    if (expectedGeneration !== generation) return result(baseline, "stale-generation", false);
    if (exhausted) return result(baseline, "generation-exhausted", false);
    if (!matches(context)) return result(baseline, "unobserved-context", false);
    if (binding?.manifestSha256 !== WRITING_TOOL_PACK_MANIFEST_SHA256) return result(baseline, "manifest-mismatch", false);
    const request = readRequest(raw);
    if (request === null) {
      retire();
      return result(baseline, "malformed-request", true);
    }
    const selection = selectScopedToolNames({ ...context, request });
    if (selection.status === "refused") {
      retire();
      return result(baseline, selection.reason, true);
    }
    // Every accepted selection is a new preview generation; an older queued
    // request from the same context cannot replace a more recent choice.
    retire();
    if (exhausted) return result(baseline, "generation-exhausted", true);
    active = frozenSelection(selection);
    return result(active, null, true);
  }

  function revoke(context: ScopedToolPreviewContext): ScopedToolPreview {
    if (!matches(context)) return result(baseline, "unobserved-context", false);
    retire();
    return result(baseline, exhausted ? "generation-exhausted" : null, true);
  }

  function close(): void {
    retire();
    binding = null;
    baseline = emptyBaseline;
  }

  return Object.freeze({ observe, activate, revoke, close });
}
