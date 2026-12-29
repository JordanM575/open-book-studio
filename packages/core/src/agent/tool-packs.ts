import type { AgentMode } from "./messages";
import type { ToolDescriptor, ToolTier } from "./tools";

function pack(id: string, description: string, tier: Exclude<ToolTier, "read">, toolNames: string[]) {
  return Object.freeze({ id, description, tier, toolNames: Object.freeze(toolNames) });
}

/** Text-only first-party discovery metadata. No schemas, handlers or imported plugins. */
export const WRITING_TOOL_PACK_MANIFEST = Object.freeze({
  version: "writing-tool-packs-v1",
  alwaysReadTools: Object.freeze([
    "table_of_contents", "read_story_bible", "read_chapter", "chapter_stats", "find_in_chapter", "find_in_chapters"
  ]),
  packs: Object.freeze([
    pack("chapter-draft", "Create or revise chapter prose with checked saves.", "write",
      ["create_chapter", "append_to_chapter", "insert_at_line", "replace_in_chapter"]),
    pack("book-continuity", "Maintain book, chapter, character and memory metadata.", "write",
      ["set_chapter_meta", "update_book_details", "update_character", "add_memory", "update_memory"]),
    pack("chapter-structure", "Request destructive chapter changes; each existing approval remains required.", "destructive",
      ["overwrite_chapter", "delete_lines_in_chapter", "split_chapter", "merge_chapters", "delete_chapter", "move_chapter"]),
    pack("memory-removal", "Request removal of saved memory; existing approval remains required.", "destructive",
      ["remove_memory"])
  ])
});

/** SHA-256 of UTF-8 JSON.stringify(WRITING_TOOL_PACK_MANIFEST), tested against the actual catalog. */
export const WRITING_TOOL_PACK_MANIFEST_SHA256 = "21a99c12df893ebf149e98760a84ef4c275ea6023e5b1baa737bf0d763a3f9d9";

export interface ScopedToolPackRequest {
  readonly manifestSha256: string;
  /** Caller-established digest of the exact author/task/book/thread/current selection scope. */
  readonly scopeDigest: string;
  readonly packId: string;
  readonly toolNames: readonly string[];
}

export interface ScopedToolSelectionInput {
  /** Only the host-owned built-in registry. Plugin descriptors are not accepted. */
  readonly catalog: readonly Pick<ToolDescriptor, "name" | "tier">[];
  readonly mode: AgentMode;
  readonly phase: "ordinary" | "plan-proposal" | "plan-step";
  readonly scopeDigest: string;
  readonly disabledToolNames: readonly string[];
  readonly request: ScopedToolPackRequest | null;
}

type Refusal =
  | "catalog-mismatch" | "invalid-mode-phase" | "invalid-scope" | "read-only-mode"
  | "manifest-mismatch" | "scope-mismatch" | "unknown-pack" | "invalid-tool-selection" | "tool-disabled";

export type ScopedToolSelection =
  | { status: "selected"; toolNames: readonly string[]; activatedPack: string | null;
      approvalRequiredToolNames: readonly string[]; dispatchAllowed: false }
  | { status: "refused"; reason: Refusal; dispatchAllowed: false };

function refuse(reason: Refusal): ScopedToolSelection {
  return { status: "refused", reason, dispatchAllowed: false };
}

function digest(value: string): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function expectedCatalog(): Map<string, ToolTier> {
  const expected = new Map<string, ToolTier>();
  for (const name of WRITING_TOOL_PACK_MANIFEST.alwaysReadTools) expected.set(name, "read");
  for (const entry of WRITING_TOOL_PACK_MANIFEST.packs) {
    for (const name of entry.toolNames) expected.set(name, entry.tier);
  }
  return expected;
}

/** Pure selection proposal, never a capability or a tool factory. */
export function selectScopedToolNames(input: ScopedToolSelectionInput): ScopedToolSelection {
  const expected = expectedCatalog();
  const names = new Set<string>();
  if (input.catalog.length !== expected.size) return refuse("catalog-mismatch");
  for (const descriptor of input.catalog) {
    if (names.has(descriptor.name) || !expected.has(descriptor.name) ||
        expected.get(descriptor.name) !== descriptor.tier) return refuse("catalog-mismatch");
    names.add(descriptor.name);
  }
  if ((input.mode !== "discuss" && input.mode !== "edit") ||
      !["ordinary", "plan-proposal", "plan-step"].includes(input.phase) ||
      (input.mode === "discuss" && input.phase !== "ordinary")) return refuse("invalid-mode-phase");
  if (!digest(input.scopeDigest)) return refuse("invalid-scope");
  const disabled = new Set(input.disabledToolNames);
  const baseline = WRITING_TOOL_PACK_MANIFEST.alwaysReadTools.filter((name) => !disabled.has(name));
  if (input.request === null) {
    return { status: "selected", toolNames: baseline, activatedPack: null, approvalRequiredToolNames: [], dispatchAllowed: false };
  }
  // A proposal never runs ordinary writes; a reviewed plan's host controls and step gate remain separate.
  if (input.mode === "discuss" || input.phase === "plan-proposal") return refuse("read-only-mode");
  const request = input.request;
  if (request.manifestSha256 !== WRITING_TOOL_PACK_MANIFEST_SHA256) return refuse("manifest-mismatch");
  if (!digest(request.scopeDigest) || request.scopeDigest !== input.scopeDigest) return refuse("scope-mismatch");
  const selected = WRITING_TOOL_PACK_MANIFEST.packs.find((entry) => entry.id === request.packId);
  if (!selected) return refuse("unknown-pack");
  if (request.toolNames.length === 0 || request.toolNames.length > selected.toolNames.length) {
    return refuse("invalid-tool-selection");
  }
  // Bound before copying. A sparse array becomes dense with undefined entries, which fail membership.
  const requestedNames = [...request.toolNames];
  if (new Set(requestedNames).size !== requestedNames.length ||
      requestedNames.some((name) => !selected.toolNames.includes(name))) return refuse("invalid-tool-selection");
  if (requestedNames.some((name) => disabled.has(name))) return refuse("tool-disabled");
  const requested = new Set(requestedNames);
  const activation = selected.toolNames.filter((name) => requested.has(name));
  return {
    status: "selected", toolNames: [...baseline, ...activation], activatedPack: selected.id,
    approvalRequiredToolNames: selected.tier === "destructive" ? activation : [], dispatchAllowed: false
  };
}
