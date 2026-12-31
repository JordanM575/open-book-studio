import { describe, expect, test } from "bun:test";
import {
  WRITING_TOOL_PACK_MANIFEST, WRITING_TOOL_PACK_MANIFEST_SHA256, type ScopedToolPackRequest
} from "@ai-book-studio/core/agent/tool-packs";
import {
  createScopedToolPackPreviewSession, type ScopedToolPreviewContext
} from "@ai-book-studio/core/agent/tool-pack-preview-session";
import { chapterToolCatalog, READ_TOOL_NAMES } from "../src/main/agent/tools";

const scope = "a".repeat(64);
const owner = {};
function context(overrides: Partial<ScopedToolPreviewContext> = {}): ScopedToolPreviewContext {
  return { catalog: chapterToolCatalog(), mode: "edit", phase: "ordinary", scopeDigest: scope,
    disabledToolNames: [], manifestSha256: WRITING_TOOL_PACK_MANIFEST_SHA256, owner, ...overrides };
}
function request(packId = "chapter-draft", toolNames = ["append_to_chapter"], scopeDigest = scope): ScopedToolPackRequest {
  return { manifestSha256: WRITING_TOOL_PACK_MANIFEST_SHA256, scopeDigest, packId, toolNames };
}

describe("first-party tool pack preview lifecycle (not dispatch authority)", () => {
  test("explicit current activation is immutable, bounded and strictly newer than a previous choice", () => {
    const session = createScopedToolPackPreviewSession();
    const current = context();
    const initial = session.observe(current);
    expect(initial.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null, dispatchAllowed: false });
    const names = ["append_to_chapter"];
    const selected = session.activate(current, initial.generation, request("chapter-draft", names));
    expect(selected.generation).toBeGreaterThan(initial.generation);
    expect(selected.selection).toEqual({ status: "selected", toolNames: [...READ_TOOL_NAMES, "append_to_chapter"],
      activatedPack: "chapter-draft", approvalRequiredToolNames: [], dispatchAllowed: false });
    expect(selected.relistRequired).toBe(true);
    expect(selected.dispatchAllowed).toBe(false);
    names.push("create_chapter");
    const observed = session.observe(current);
    expect(observed.selection).toEqual(selected.selection);
    expect(observed.relistRequired).toBe(false);
    expect(Object.isFrozen(observed.selection)).toBe(true);
    if (observed.selection.status !== "selected") throw new Error("Expected synthetic selection.");
    expect(Object.isFrozen(observed.selection.toolNames)).toBe(true);
    const late = session.activate(current, initial.generation, request("chapter-draft", ["create_chapter"]));
    expect(late.refusal).toBe("stale-generation");
    expect(late.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null, dispatchAllowed: false });
    // A stale caller cannot override or evict a newer explicit selection.
    expect(session.observe(current).selection).toEqual(selected.selection);
  });

  test("only observe commits context: a late broader A cannot retire B or receive A grants", () => {
    const session = createScopedToolPackPreviewSession();
    const a = context();
    const bScope = "b".repeat(64);
    const b = context({ owner: {}, scopeDigest: bScope, disabledToolNames: ["table_of_contents", "create_chapter"] });
    const bRead = READ_TOOL_NAMES.filter(name => name !== "table_of_contents");
    const empty = session.activate(a, 0, request());
    expect(empty.refusal).toBe("unobserved-context");
    expect(empty.selection).toMatchObject({ toolNames: [], activatedPack: null });
    const aObserved = session.observe(a);
    const aSelected = session.activate(a, aObserved.generation, request());
    const bObserved = session.observe(b);
    const bSelected = session.activate(b, bObserved.generation, request("chapter-draft", ["append_to_chapter"], bScope));
    expect(bSelected.selection).toMatchObject({ toolNames: [...bRead, "append_to_chapter"], activatedPack: "chapter-draft" });
    let staleReads = 0;
    const staleContext = { ...a, get catalog() { staleReads += 1; return a.catalog; } };
    const late = session.activate(staleContext, aSelected.generation, request());
    expect(late).toMatchObject({ generation: bSelected.generation, refusal: "stale-generation",
      relistRequired: false, selection: { toolNames: bRead, activatedPack: null, dispatchAllowed: false } });
    expect(staleReads).toBe(0);
    const mismatched = session.activate(a, bSelected.generation, request());
    expect(mismatched).toMatchObject({ generation: bSelected.generation, refusal: "unobserved-context",
      relistRequired: false, selection: { toolNames: bRead, activatedPack: null, dispatchAllowed: false } });
    expect(session.revoke(a)).toMatchObject({ generation: bSelected.generation, refusal: "unobserved-context", relistRequired: false });
    expect(session.observe(b)).toMatchObject({ generation: bSelected.generation, selection: bSelected.selection, relistRequired: false });
    session.close();
    const closed = session.activate(a, aSelected.generation, request());
    expect(closed).toMatchObject({ refusal: "stale-generation", selection: { toolNames: [], activatedPack: null } });
  });

  test("an owner/scope/mode/phase/grant/catalog round trip cannot revive a retired activation", () => {
    const ordinary = context();
    const variants: ScopedToolPreviewContext[] = [
      context({ owner: {} }),
      context({ scopeDigest: "b".repeat(64) }),
      context({ mode: "discuss" }),
      context({ phase: "plan-proposal" }),
      context({ phase: "plan-step" }),
      context({ disabledToolNames: ["append_to_chapter"] }),
      context({ disabledToolNames: ["table_of_contents"] }),
      context({ manifestSha256: "b".repeat(64) }),
      context({ catalog: chapterToolCatalog().slice(1) })
    ];
    for (const changed of variants) {
      const session = createScopedToolPackPreviewSession();
      const initial = session.observe(ordinary);
      const selected = session.activate(ordinary, initial.generation, request());
      expect(selected.selection).toMatchObject({ activatedPack: "chapter-draft" });
      const replaced = session.observe(changed);
      expect(replaced.generation).toBeGreaterThan(selected.generation);
      expect(replaced.relistRequired).toBe(true);
      expect(replaced.dispatchAllowed).toBe(false);
      if (replaced.selection.status === "selected") expect(replaced.selection.toolNames).not.toContain("append_to_chapter");
      const returned = session.observe(ordinary);
      expect(returned.generation).toBeGreaterThan(replaced.generation);
      expect(returned.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null });
      expect(session.activate(ordinary, selected.generation, request()).refusal).toBe("stale-generation");
      const explicitlyNew = session.activate(ordinary, returned.generation, request());
      expect(explicitlyNew.selection).toMatchObject({ activatedPack: "chapter-draft", dispatchAllowed: false });
    }
  });

  test("explicit revoke and close retire the generation even when the same owner and scope remain", () => {
    const session = createScopedToolPackPreviewSession();
    const current = context();
    const selected = session.activate(current, session.observe(current).generation, request());
    const revoked = session.revoke(current);
    expect(revoked.generation).toBeGreaterThan(selected.generation);
    expect(revoked.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null });
    expect(session.activate(current, selected.generation, request()).refusal).toBe("stale-generation");
    const second = session.activate(current, revoked.generation, request());
    session.close();
    const reopened = session.observe(current);
    expect(reopened.generation).toBeGreaterThan(second.generation);
    expect(reopened.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null });
    expect(session.activate(current, second.generation, request()).refusal).toBe("stale-generation");
  });

  test("malformed, foreign, oversized and disabled requests cannot alter the current read baseline", () => {
    const current = context({ disabledToolNames: ["table_of_contents", "create_chapter"] });
    const readNames = READ_TOOL_NAMES.filter(name => name !== "table_of_contents");
    let getterReads = 0;
    const accessor = { ...request(), get toolNames() { getterReads += 1; return ["append_to_chapter"]; } };
    const maxPackNames = Math.max(...WRITING_TOOL_PACK_MANIFEST.packs.map(pack => pack.toolNames.length));
    const malformed: unknown[] = [null, {}, accessor, { ...request(), extra: true }, { ...request(), toolNames: "append_to_chapter" },
      { ...request(), toolNames: Array<string>(1) }, request("chapter-draft", Array<string>(maxPackNames + 1).fill("append_to_chapter")),
      { ...request(), manifestSha256: "a".repeat(65) }, request("chapter-draft", ["append_to_chapter"], "a".repeat(63)),
      request("a".repeat(Math.max(...WRITING_TOOL_PACK_MANIFEST.packs.map(pack => pack.id.length)) + 1)),
      request("chapter-draft", ["a".repeat(Math.max(...WRITING_TOOL_PACK_MANIFEST.packs.flatMap(pack => pack.toolNames.map(name => name.length))) + 1)]),
      request("unknown", ["append_to_chapter"]), request("chapter-draft", ["create_chapter"]),
      request("chapter-draft", ["overwrite_chapter"]), request("chapter-draft", ["append_to_chapter"], "b".repeat(64)),
      { ...request(), manifestSha256: "b".repeat(64) }];
    for (const raw of malformed) {
      const session = createScopedToolPackPreviewSession();
      const selected = session.activate(current, session.observe(current).generation, request());
      expect(selected.selection).toMatchObject({ activatedPack: "chapter-draft" });
      const refused = session.activate(current, selected.generation, raw);
      expect(refused.refusal).not.toBeNull();
      expect(refused.selection).toMatchObject({ toolNames: readNames, activatedPack: null, dispatchAllowed: false });
      expect(session.observe(current).selection).toMatchObject({ toolNames: readNames, activatedPack: null });
    }
    expect(getterReads).toBe(0);
  });

  test("only local dense plain-array request data can select a preview; extra keys and custom prototypes never run", () => {
    const current = context();
    let getterReads = 0;
    let iteratorReads = 0;
    const indexedAccessor = ["append_to_chapter"];
    Object.defineProperty(indexedAccessor, "0", {
      get() { getterReads += 1; return "append_to_chapter"; }
    });
    const ownIterator = ["append_to_chapter"];
    Object.defineProperty(ownIterator, Symbol.iterator, {
      get() { iteratorReads += 1; return Array.prototype[Symbol.iterator]; }
    });
    const extraAccessor = ["append_to_chapter"];
    Object.defineProperty(extraAccessor, "extra", {
      get() { getterReads += 1; return true; }
    });
    const extraSymbol = ["append_to_chapter"];
    Object.defineProperty(extraSymbol, Symbol("unexpected"), { value: true });
    const customPrototype = ["append_to_chapter"];
    Object.setPrototypeOf(customPrototype, Object.create(Array.prototype, {
      [Symbol.iterator]: { get() { iteratorReads += 1; return Array.prototype[Symbol.iterator]; } }
    }));
    const nullPrototype = ["append_to_chapter"];
    Object.setPrototypeOf(nullPrototype, null);
    class CustomArray extends Array<string> {}
    const subclass = new CustomArray("append_to_chapter");
    const sparseWithExtra = Array<string>(1);
    Object.defineProperty(sparseWithExtra, "extra", { value: "append_to_chapter" });

    for (const toolNames of [indexedAccessor, ownIterator, extraAccessor, extraSymbol,
      customPrototype, nullPrototype, subclass, sparseWithExtra]) {
      const session = createScopedToolPackPreviewSession();
      const initial = session.observe(current);
      const selected = session.activate(current, initial.generation, request());
      expect(selected.selection).toMatchObject({ activatedPack: "chapter-draft", dispatchAllowed: false });
      const refused = session.activate(current, selected.generation, { ...request(), toolNames });
      expect(refused.refusal).toBe("malformed-request");
      expect(refused.generation).toBeGreaterThan(selected.generation);
      expect(refused.relistRequired).toBe(true);
      expect(refused.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null, dispatchAllowed: false });
      expect(refused.dispatchAllowed).toBe(false);
      expect(session.observe(current).selection).toEqual(refused.selection);
      expect(session.activate(current, selected.generation, request()).refusal).toBe("stale-generation");
    }
    expect(getterReads).toBe(0);
    expect(iteratorReads).toBe(0);

    const session = createScopedToolPackPreviewSession();
    const frozen = Object.freeze(["append_to_chapter"]);
    const selected = session.activate(current, session.observe(current).generation, { ...request(), toolNames: frozen });
    expect(selected.refusal).toBeNull();
    expect(selected.selection).toEqual({ status: "selected", toolNames: [...READ_TOOL_NAMES, "append_to_chapter"],
      activatedPack: "chapter-draft", approvalRequiredToolNames: [], dispatchAllowed: false });
    expect(selected.dispatchAllowed).toBe(false);
  });

  test("Discuss/proposal cannot activate and destructive preview keeps approval markers, never authority", () => {
    for (const current of [context({ mode: "discuss" }), context({ phase: "plan-proposal" })]) {
      const session = createScopedToolPackPreviewSession();
      const refused = session.activate(current, session.observe(current).generation, request());
      expect(refused.refusal).toBe("read-only-mode");
      expect(refused.selection).toMatchObject({ toolNames: READ_TOOL_NAMES, activatedPack: null, dispatchAllowed: false });
    }
    const current = context({ phase: "plan-step" });
    const session = createScopedToolPackPreviewSession();
    const selected = session.activate(current, session.observe(current).generation,
      request("chapter-structure", ["delete_chapter"]));
    expect(selected.selection).toMatchObject({ toolNames: [...READ_TOOL_NAMES, "delete_chapter"],
      approvalRequiredToolNames: ["delete_chapter"], dispatchAllowed: false });
    expect(selected.dispatchAllowed).toBe(false);
  });
});
