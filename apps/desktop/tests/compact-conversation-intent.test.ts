import { describe, expect, test } from "bun:test";
import {
  captureCompactConversationIntent,
  type CompactConversationChoiceObservation,
  type CompactConversationMode,
} from "../../../packages/app/src/lib/compact-conversation-intent";

function observation(): CompactConversationChoiceObservation {
  return {
    parentVisit: {}, ambientVisit: {}, bridge: {}, bridgeOwner: {}, sessionOwner: {}, sessionVisit: {},
    sessionIntent: {}, bookId: "synthetic-book", chapterId: null, parentSavedEmpty: true, sessionOpen: true,
    refusalVisit: {}, terminalNoFit: true, refusal: "protected-space", fallback: {}, invoker: {}, currentFallback: true,
    currentInvoker: true, canChangePresentation: true, shortLandscape: true,
  };
}

function intent(current: CompactConversationChoiceObservation, mode: CompactConversationMode = "two-region") {
  const value = captureCompactConversationIntent(mode, current);
  if (!value) throw new Error("Expected exact synthetic alternate-view intent");
  return value;
}

describe("explicit compact conversation presentation intent", () => {
  test("an explicit exact choice commits once, has no placement or dispatch authority, and returns once", () => {
    for (const mode of ["two-region", "dedicated"] as const) {
      const current = observation(), held = intent(current, mode);
      expect(held.mode).toBe(mode);
      expect(held.ownerCurrent(current)).toBe("pending");
      expect(held.close(current, true)).toBe(false);
      expect(held.dispatchAllowed).toBe(false);
      expect(held.placementQualified).toBe(false);
      if (mode === "dedicated") {
        expect(held.commit({ ...current })).toBe(false);
        expect(held.commitDedicated(current)).toBe(true);
        expect(held.commitDedicated(current)).toBe(false);
      } else expect(held.commit({ ...current })).toBe(true);
      expect(held.commit(current)).toBe(false);
      // The genuine fallback and invoker may leave DOM after the owned handoff.
      const presented = { ...current, fallback: null, invoker: null, currentFallback: false, currentInvoker: false };
      expect(held.ownerCurrent(presented)).toBe("presented");
      expect(held.close(presented, false)).toBe(false);
      expect(held.ownerCurrent(presented)).toBe("presented");
      expect(held.close(presented, true)).toBe(true);
      expect(held.close(presented, true)).toBe(false);
      expect(held.ownerCurrent(current)).toBe("retired");
      expect(held.commit(current)).toBe(false);
    }
  });

  test("no implicit fallback, unknown owner, nonempty book, or protected transition can mint a choice", () => {
    const current = observation();
    const refused: Partial<CompactConversationChoiceObservation>[] = [
      { parentVisit: null }, { ambientVisit: null }, { bridge: null }, { bridgeOwner: null },
      { sessionOwner: null }, { sessionVisit: null }, { sessionIntent: null }, { bookId: "" },
      { chapterId: "other" }, { parentSavedEmpty: false }, { sessionOpen: false },
      { refusalVisit: null }, { terminalNoFit: false }, { refusal: null }, { fallback: null }, { invoker: null },
      { currentFallback: false }, { currentInvoker: false }, { canChangePresentation: false },
      { shortLandscape: false },
    ];
    for (const patch of refused) expect(captureCompactConversationIntent("two-region", { ...current, ...patch })).toBeNull();
    expect(captureCompactConversationIntent("dedicated", { ...current, refusal: "insufficient-space" })).not.toBeNull();
  });

  test("malformed token, book, boolean and whole-record values fail closed at capture and handoff", () => {
    const current = observation();
    const opaqueFields = ["parentVisit", "ambientVisit", "bridge", "bridgeOwner", "sessionOwner", "sessionVisit",
      "sessionIntent", "refusalVisit", "fallback", "invoker"] as const;
    const invalidTokens = [undefined, null, false, 0, "token", Symbol("token"), () => ({})];
    const malformed: unknown[] = [];
    for (const field of opaqueFields) for (const value of invalidTokens) malformed.push({ ...current, [field]: value });
    for (const value of [undefined, null, false, 0, Symbol("book"), () => ({}), {}, "", " "]) {
      malformed.push({ ...current, bookId: value });
    }
    for (const field of ["parentSavedEmpty", "sessionOpen", "terminalNoFit", "currentFallback", "currentInvoker",
      "canChangePresentation", "shortLandscape"] as const) {
      for (const value of [undefined, null, false, 1, "true", {}]) malformed.push({ ...current, [field]: value });
    }
    malformed.push(...invalidTokens, {});
    for (const candidate of malformed) {
      const bad = candidate as CompactConversationChoiceObservation;
      expect(captureCompactConversationIntent("two-region", bad)).toBeNull();
      const held = intent(current);
      expect(held.commit(bad)).toBe(false);
      expect(held.ownerCurrent(current)).toBe("retired");
      expect(held.commit(current)).toBe(false);
    }
  });

  test("malformed current owner cannot survive an observed ABA or close; malformed close flag cannot hide live work", () => {
    const current = observation();
    const ownerFields = ["parentVisit", "ambientVisit", "bridge", "bridgeOwner", "sessionOwner", "sessionVisit",
      "sessionIntent"] as const;
    const malformed: unknown[] = [null, undefined, false, 0, "owner", {}, { ...current, bookId: undefined },
      { ...current, bookId: 4 }, { ...current, bookId: " " }];
    for (const field of ownerFields) for (const value of [undefined, 1, "token", () => ({})]) {
      malformed.push({ ...current, [field]: value });
    }
    for (const candidate of malformed) {
      const bad = candidate as CompactConversationChoiceObservation;
      const observed = intent(current);
      expect(observed.commit(current)).toBe(true);
      expect(observed.ownerCurrent(bad)).toBe("retired");
      expect(observed.ownerCurrent(current)).toBe("retired");
      const closing = intent(current);
      expect(closing.commit(current)).toBe(true);
      expect(closing.close(bad, true)).toBe(false);
      expect(closing.ownerCurrent(current)).toBe("retired");
    }
    const held = intent(current);
    expect(held.commit(current)).toBe(true);
    for (const flag of [undefined, null, 1, "true", {}]) {
      expect(held.close(current, flag as unknown as boolean)).toBe(false);
      expect(held.ownerCurrent(current)).toBe("presented");
    }
    expect(held.close(current, true)).toBe(true);
  });

  test("a changed refusal or physical invoker before handoff retires instead of rebinding", () => {
    const current = observation();
    const replacements: Partial<CompactConversationChoiceObservation>[] = [
      { refusalVisit: {} }, { terminalNoFit: false }, { refusal: "insufficient-space" }, { fallback: {} }, { invoker: {} },
      { currentFallback: false }, { currentInvoker: false }, { canChangePresentation: false }, { shortLandscape: false },
    ];
    for (const patch of replacements) {
      const held = intent(current);
      expect(held.commit({ ...current, ...patch })).toBe(false);
      expect(held.ownerCurrent(current)).toBe("retired");
      expect(held.commit(current)).toBe(false);
    }
  });

  test("each observed owner ABA permanently retires the pending or presented intent", () => {
    const current = observation();
    const replacements: Partial<CompactConversationChoiceObservation>[] = [
      { parentVisit: {} }, { ambientVisit: {} }, { bridge: {} }, { bridgeOwner: {} }, { sessionOwner: {} },
      { sessionVisit: {} }, { sessionIntent: {} }, { bookId: "other" }, { chapterId: "new" },
      { parentSavedEmpty: false }, { sessionOpen: false },
    ];
    for (const patch of replacements) {
      for (const committed of [false, true]) {
        const held = intent(current);
        if (committed) expect(held.commit(current)).toBe(true);
        expect(held.ownerCurrent({ ...current, ...patch })).toBe("retired");
        expect(held.ownerCurrent(current)).toBe("retired");
        expect(held.commit(current)).toBe(false);
        expect(held.close(current, true)).toBe(false);
      }
    }
    const next = { ...current, sessionIntent: {} };
    const fresh = intent(next);
    expect(fresh.ownerCurrent(next)).toBe("pending");
    fresh.retire();
    expect(fresh.ownerCurrent(next)).toBe("retired");
    expect(fresh.commit(next)).toBe(false);
  });
});
