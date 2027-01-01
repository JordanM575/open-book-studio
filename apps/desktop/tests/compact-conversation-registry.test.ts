import { describe, expect, test } from "bun:test";
import { createCompactConversationRegistry, type CompactConversationRegistryChoice } from "../../../packages/app/src/lib/compact-conversation-registry";

function current(): CompactConversationRegistryChoice {
  return {
    parentVisit: {}, ambientVisit: {}, bridge: {}, bridgeOwner: {}, sessionOwner: {}, sessionVisit: {},
    sessionIntent: {}, bookId: "synthetic-book", chapterId: null, parentSavedEmpty: true, sessionOpen: true,
    refusalVisit: {}, terminalNoFit: true, refusal: "protected-space", fallback: {}, invoker: {},
    currentFallback: true, currentInvoker: true, canChangePresentation: true, shortLandscape: true, viewportVisit: {},
  };
}
function retained(c: CompactConversationRegistryChoice) {
  const registry = createCompactConversationRegistry();
  if (!c.refusalVisit || !c.refusal) throw new Error("Missing exact synthetic terminal observation");
  expect(registry.retain(c.refusalVisit, c, c.viewportVisit, c.refusal)).toBe(true);
  return registry;
}
function claim(registry: ReturnType<typeof retained>, c: CompactConversationRegistryChoice) {
  const intent = registry.begin("two-region", c);
  if (!intent) throw new Error("Missing exact synthetic intent");
  return intent;
}

describe("sole compact conversation occurrence registry", () => {
  test("one claim and one commit, no duplicate owner or dispatch, protected close retains", () => {
    const c = current(), registry = retained(c), intent = claim(registry, c);
    expect(registry.historical()).toBe(c.refusalVisit);
    expect(registry.dispatchAllowed).toBe(false);
    expect(registry.placementQualified).toBe(false);
    expect(registry.begin("dedicated", c)).toBeNull();
    expect(registry.commit(intent, c)).toBe(true);
    expect(registry.commit(intent, c)).toBe(false);
    expect(registry.begin("dedicated", c)).toBeNull();
    expect(registry.observeOwner(c)).toBe(true);
    expect(registry.close(intent, c, false)).toBe(false);
    expect(registry.observeOwner(c)).toBe(true);
    expect(registry.close(intent, c, true)).toBe(true);
    expect(registry.historical()).toBeNull();
    expect(registry.begin("two-region", c)).toBeNull();
    if (!c.refusalVisit || !c.refusal) throw new Error("Missing prior occurrence");
    expect(registry.retain(c.refusalVisit, c, c.viewportVisit, c.refusal)).toBe(false);
    const fresh = { ...c, refusalVisit: {} };
    expect(registry.retain(fresh.refusalVisit, fresh, fresh.viewportVisit, c.refusal)).toBe(true);
    expect(registry.begin("two-region", fresh)?.mode).toBe("two-region");
  });

  test("observed viewport, fallback, invoker, refusal or parent ABA retires pending permanently", () => {
    const patches: Partial<CompactConversationRegistryChoice>[] = [
      { viewportVisit: {} }, { fallback: {} }, { invoker: {} }, { refusalVisit: {} }, { refusal: null },
      { terminalNoFit: false }, { currentFallback: false }, { currentInvoker: false }, { canChangePresentation: false },
      { shortLandscape: false }, { parentVisit: {} }, { sessionIntent: {} }, { bridge: {} },
    ];
    for (const patch of patches) {
      const c = current(), registry = retained(c), intent = claim(registry, c);
      expect(registry.observePending({ ...c, ...patch })).toBe(false);
      expect(registry.commit(intent, c)).toBe(false);
      expect(registry.begin("dedicated", c)).toBeNull();
      expect(registry.historical()).toBeNull();
      expect(registry.observeOwner(c)).toBe(false);
    }
  });

  test("foreign intent cannot commit or close the current registry", () => {
    const c = current(), registry = retained(c), intent = claim(registry, c);
    const other = current(), foreign = claim(retained(other), other);
    expect(registry.commit(foreign, c)).toBe(false);
    expect(registry.commit(intent, c)).toBe(true);
    expect(registry.close(foreign, c, true)).toBe(false);
    expect(registry.observeOwner({ ...c, bridgeOwner: {} })).toBe(false);
    expect(registry.observeOwner(c)).toBe(false);
    expect(registry.historical()).toBeNull();
  });

  test("a mismatched current action cannot claim a historical occurrence", () => {
    const c = current(), registry = retained(c);
    expect(registry.begin("two-region", { ...c, invoker: c.fallback })).toBeNull();
    expect(registry.historical()).toBeNull();
    expect(registry.begin("two-region", c)).toBeNull();
  });
});
