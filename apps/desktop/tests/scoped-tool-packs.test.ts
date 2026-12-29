import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  selectScopedToolNames, WRITING_TOOL_PACK_MANIFEST, WRITING_TOOL_PACK_MANIFEST_SHA256,
  type ScopedToolPackRequest, type ScopedToolSelectionInput
} from "@ai-book-studio/core/agent/tool-packs";
import { chapterToolCatalog, DESTRUCTIVE_TOOL_NAMES, READ_TOOL_NAMES } from "../src/main/agent/tools";

const scopeDigest = "a".repeat(64);
function input(overrides: Partial<ScopedToolSelectionInput> = {}): ScopedToolSelectionInput {
  return { catalog: chapterToolCatalog(), mode: "edit", phase: "ordinary", scopeDigest,
    disabledToolNames: [], request: null, ...overrides };
}
function request(packId: string, toolNames: string[]): ScopedToolPackRequest {
  return { manifestSha256: WRITING_TOOL_PACK_MANIFEST_SHA256, scopeDigest, packId, toolNames };
}

describe("first-party progressive writing-tool selection proposal", () => {
  test("versioned metadata hash and exact tool names and tiers agree with actual built-in registry", () => {
    const manifest = WRITING_TOOL_PACK_MANIFEST;
    expect(createHash("sha256").update(JSON.stringify(manifest), "utf8").digest("hex")).toBe(WRITING_TOOL_PACK_MANIFEST_SHA256);
    expect(manifest.alwaysReadTools).toEqual(READ_TOOL_NAMES);
    const entries = [
      ...manifest.alwaysReadTools.map((name) => [name, "read"]),
      ...manifest.packs.flatMap((pack) => pack.toolNames.map((name) => [name, pack.tier]))
    ];
    const catalog = chapterToolCatalog().map((descriptor) => [descriptor.name, descriptor.tier]);
    expect(entries).toHaveLength(22);
    expect(new Set(entries.map(([name]) => name)).size).toBe(22);
    expect(entries.toSorted()).toEqual(catalog.toSorted());
    expect(manifest.packs.filter((pack) => pack.tier === "destructive").flatMap((pack) => pack.toolNames).toSorted())
      .toEqual([...DESTRUCTIVE_TOOL_NAMES].toSorted());
    expect(Object.isFrozen(manifest.packs[0]!.toolNames)).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain("inputSchema");
  });

  test("always-on reads remain author-enabled only; Discuss and plan proposal cannot activate a write pack", () => {
    const baseline = selectScopedToolNames(input({ mode: "discuss", disabledToolNames: ["table_of_contents"] }));
    expect(baseline).toEqual({ status: "selected", toolNames: READ_TOOL_NAMES.filter((name) => name !== "table_of_contents"),
      activatedPack: null, approvalRequiredToolNames: [], dispatchAllowed: false });
    expect(selectScopedToolNames(input())).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null, dispatchAllowed: false });
    expect(selectScopedToolNames(input({ phase: "plan-proposal" }))).toMatchObject({ toolNames: READ_TOOL_NAMES, dispatchAllowed: false });
    const draft = request("chapter-draft", ["create_chapter"]);
    expect(selectScopedToolNames(input({ mode: "discuss", request: draft }))).toEqual({
      status: "refused", reason: "read-only-mode", dispatchAllowed: false
    });
    expect(selectScopedToolNames(input({ phase: "plan-proposal", request: draft }))).toMatchObject({
      status: "refused", reason: "read-only-mode"
    });
  });

  test("explicit task scope and manifest bind bounded selected names, never plugins or host controls", () => {
    const req = request("chapter-draft", ["replace_in_chapter", "create_chapter"]);
    const selected = selectScopedToolNames(input({ request: req }));
    expect(selected).toEqual({ status: "selected", toolNames: [...READ_TOOL_NAMES, "create_chapter", "replace_in_chapter"],
      activatedPack: "chapter-draft", approvalRequiredToolNames: [], dispatchAllowed: false });
    expect(selectScopedToolNames(input({ request: { ...req, scopeDigest: "b".repeat(64) } }))).toMatchObject({
      status: "refused", reason: "scope-mismatch"
    });
    expect(selectScopedToolNames(input({ request: { ...req, manifestSha256: "b".repeat(64) } }))).toMatchObject({
      status: "refused", reason: "manifest-mismatch"
    });
    expect(selectScopedToolNames(input({ request: request("outside", ["create_chapter"]) }))).toMatchObject({
      status: "refused", reason: "unknown-pack"
    });
    const sparse = Array<string>(1);
    expect(0 in sparse).toBe(false);
    for (const names of [[], sparse, ["create_chapter", "create_chapter"], ["say_hello"], ["plan_step"], ["propose_plan"],
      ["overwrite_chapter"], ["read_chapter"]]) {
      expect(selectScopedToolNames(input({ request: request("chapter-draft", names) }))).toMatchObject({
        status: "refused", reason: "invalid-tool-selection", dispatchAllowed: false
      });
    }
    expect(selectScopedToolNames(input({ request: req, disabledToolNames: ["create_chapter"] }))).toEqual({
      status: "refused", reason: "tool-disabled", dispatchAllowed: false
    });
  });

  test("registry drift, missing and duplicate descriptors or any plugin refuse the entire proposal", () => {
    const catalog = chapterToolCatalog();
    const first = catalog[0]!;
    for (const malformed of [catalog.slice(1), [...catalog.slice(1), catalog[1]!],
      [...catalog.slice(1), { ...first, tier: "write" as const }],
      [...catalog.slice(1), { ...first, name: "synthetic_plugin" }], [...catalog, { ...first, name: "synthetic_plugin" }]]) {
      expect(selectScopedToolNames(input({ catalog: malformed }))).toEqual({
        status: "refused", reason: "catalog-mismatch", dispatchAllowed: false
      });
    }
  });

  test("plan-step selection retains destructive approval markers and never authorizes dispatch", () => {
    const structural = request("chapter-structure", ["split_chapter", "move_chapter"]);
    expect(selectScopedToolNames(input({ phase: "plan-step", request: structural }))).toEqual({
      status: "selected", toolNames: [...READ_TOOL_NAMES, "split_chapter", "move_chapter"],
      activatedPack: "chapter-structure", approvalRequiredToolNames: ["split_chapter", "move_chapter"], dispatchAllowed: false
    });
    expect(selectScopedToolNames(input({ request: request("memory-removal", ["remove_memory"]) }))).toMatchObject({
      approvalRequiredToolNames: ["remove_memory"], dispatchAllowed: false
    });
    expect(selectScopedToolNames(input({ phase: "plan-step", mode: "discuss" }))).toMatchObject({
      status: "refused", reason: "invalid-mode-phase"
    });
  });

  test("the same synthetic draft task selects a smaller actual catalog projection than eager definitions", () => {
    const catalog = chapterToolCatalog();
    const selected = selectScopedToolNames(input({ catalog, request: request("chapter-draft", ["append_to_chapter"]) }));
    if (selected.status !== "selected") throw new Error("Synthetic selection refused.");
    const actual = catalog.filter((descriptor) => selected.toolNames.includes(descriptor.name));
    const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    expect(catalog).toHaveLength(22);
    expect(actual).toHaveLength(7);
    expect(size(actual)).toBeLessThan(size(catalog));
    // Local catalog projection only, not SDK wire bytes, model latency, token usage or product parity.
    expect(selected.dispatchAllowed).toBe(false);
  });
});
