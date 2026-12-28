import { describe, expect, test } from "bun:test";
import {
  createVoiceRouteIntent, evaluateVoiceRouteIntent, VOICE_ROUTE_OWNER_ROLES,
  type VoiceRouteFacts, type VoiceRouteIntent, type VoiceRouteIntentKind,
  type VoiceRouteOwnerFact, type VoiceRouteOwnerRole, type VoiceRouteScope, type VoiceRouteTarget, type VoiceRouteVisibility
} from "@ai-book-studio/app/lib/voice-route-gate";

function scope(): VoiceRouteScope {
  return { libraryId: "synthetic-library", bookId: "synthetic-book", chapterId: "chapter-a", threadId: "thread-a", visit: {} };
}

function intent(s: VoiceRouteScope, kind: VoiceRouteIntentKind): VoiceRouteIntent {
  const result = createVoiceRouteIntent(s, kind);
  if (!result) throw new Error("Synthetic route intent unavailable");
  return result;
}

function idleFacts(s: VoiceRouteScope): VoiceRouteFacts {
  const absent = (): VoiceRouteOwnerFact => ({
    scope: s, owner: {}, revision: {}, phase: "absent", retained: false, targets: []
  });
  return {
    scope: s, latestIntent: null,
    owners: { handsFreeSession: absent(), discussTurn: absent(), ambientTurn: absent(), ambientSpeech: absent(),
      ambientDictation: absent(), editorDictation: absent() },
    afterHide: []
  };
}

function withOwner(facts: VoiceRouteFacts, role: VoiceRouteOwnerRole, changes: Partial<VoiceRouteOwnerFact>): VoiceRouteFacts {
  return { ...facts, owners: { ...facts.owners, [role]: { ...facts.owners[role], ...changes } } };
}

function visible(captured: VoiceRouteIntent, facts: VoiceRouteFacts, role: VoiceRouteOwnerRole,
  presentation: VoiceRouteVisibility["presentation"] = "floating"): VoiceRouteVisibility {
  const fact = facts.owners[role];
  return {
    intent: captured, role, owner: fact.owner, revision: fact.revision, presentation,
    controllerRetained: true, checkedVisible: true, visibleTargets: [...fact.targets]
  };
}

// Each matrix row is a new explicit synthetic intent, never a retry of a consumed one.
function check(template: VoiceRouteIntent, facts: VoiceRouteFacts) {
  const captured = intent(template.scope, template.kind);
  return evaluateVoiceRouteIntent(captured, { ...facts, latestIntent: captured,
    afterHide: facts.afterHide.map((receipt) => receipt.intent === template ? { ...receipt, intent: captured } : receipt) });
}

describe("voice presentation transition shape (synthetic, never navigation authority)", () => {
  test("positive absent/settled owners permit a presentation check only, never dispatch", () => {
    const s = scope();
    const facts = withOwner(idleFacts(s), "ambientSpeech", { phase: "settled" });
    for (const kind of ["hide-chat", "change-mode", "change-scope"] as const) {
      const captured = intent(s, kind);
      expect(evaluateVoiceRouteIntent(captured, { ...facts, latestIntent: captured })).toEqual({
        kind: "presentation-safe", dispatchAllowed: false, intent: captured
      });
      expect(Object.isFrozen(captured.scope)).toBe(true);
      expect(Object.isFrozen(captured)).toBe(true);
      expect(evaluateVoiceRouteIntent({ ...captured }, { ...facts, latestIntent: captured })).toEqual({ kind: "refused", dispatchAllowed: false, reason: "stale-scope" });
    }
    for (const role of VOICE_ROUTE_OWNER_ROLES) {
      const missing: Partial<Record<VoiceRouteOwnerRole, VoiceRouteOwnerFact>> = { ...facts.owners };
      delete missing[role];
      expect(check(intent(s, "hide-chat"), { ...facts, owners: missing as VoiceRouteFacts["owners"] })).toEqual({
        kind: "refused", dispatchAllowed: false, reason: "owner-unknown", role
      });
    }
  });

  test("active, unconfirmed and retained evidence block mode or scope changes even with an otherwise checked surface", () => {
    const s = scope();
    const active = withOwner(idleFacts(s), "handsFreeSession", { phase: "active", targets: ["status", "stop"] });
    const unknownStop = withOwner(idleFacts(s), "discussTurn", { phase: "start-unconfirmed", targets: ["status"] });
    const retained = withOwner(idleFacts(s), "ambientTurn", { phase: "settled", retained: true, targets: ["status", "retained-details"] });
    for (const kind of ["change-mode", "change-scope"] as const) {
      const captured = intent(s, kind);
      for (const [facts, role, reason] of [
        [active, "handsFreeSession", "owner-active"],
        [unknownStop, "discussTurn", "owner-unconfirmed"],
        [retained, "ambientTurn", "retained-evidence"]
      ] as const) {
        expect(check(captured, { ...facts, afterHide: [visible(captured, facts, role)] })).toEqual({
          kind: "refused", dispatchAllowed: false, reason, role
        });
      }
    }
  });

  test("visual hide requires current exact independent retained controls from every active owner", () => {
    const s = scope();
    const captured = intent(s, "hide-chat");
    let facts = withOwner(idleFacts(s), "handsFreeSession", { phase: "active", targets: ["status", "stop"] });
    facts = withOwner(facts, "discussTurn", { phase: "stop-unconfirmed", targets: ["status", "retry-stop"] });
    const listening = visible(captured, facts, "handsFreeSession");
    const turn = visible(captured, facts, "discussTurn", "checked-dedicated");
    expect(check(captured, facts)).toMatchObject({ kind: "refused", reason: "presentation-unconfirmed", role: "handsFreeSession" });
    expect(check(captured, { ...facts, afterHide: [listening] })).toMatchObject({
      kind: "refused", reason: "presentation-unconfirmed", role: "discussTurn"
    });
    expect(check(captured, { ...facts, afterHide: [turn, listening] })).toMatchObject({ kind: "presentation-safe", dispatchAllowed: false });
    for (const invalid of [
      { ...turn, intent: intent(s, "hide-chat") }, { ...turn, owner: {} }, { ...turn, revision: {} },
      { ...turn, controllerRetained: false }, { ...turn, checkedVisible: false }, { ...turn, presentation: "in-flow" },
      { ...turn, visibleTargets: ["status"] }, { ...turn, visibleTargets: ["status", "stop"] }
    ]) {
      expect(check(captured, { ...facts, afterHide: [listening, invalid as VoiceRouteVisibility] })).toMatchObject({
        kind: "refused", reason: "presentation-unconfirmed", role: "discussTurn"
      });
    }
    expect(check(captured, { ...facts, afterHide: [listening, turn, turn] })).toMatchObject({
      kind: "refused", reason: "presentation-unconfirmed", role: "discussTurn"
    });
  });

  test("after a checked layout/phase transition stale receipt cannot hide a changed owner, no fake Stop before acknowledged identity", () => {
    const s = scope();
    const captured = intent(s, "hide-chat");
    const waiting = withOwner(idleFacts(s), "discussTurn", { phase: "awaiting-ack", targets: ["status"] });
    const checked = visible(captured, waiting, "discussTurn", "checked-dedicated");
    expect(check(captured, { ...waiting, afterHide: [checked] })).toMatchObject({ kind: "presentation-safe", dispatchAllowed: false });
    expect(check(captured, { ...waiting, afterHide: [{ ...checked, visibleTargets: ["status", "stop"] }] })).toMatchObject({
      kind: "refused", reason: "presentation-unconfirmed"
    });
    const acknowledged = withOwner(waiting, "discussTurn", { revision: {}, phase: "active", targets: ["status", "stop"] });
    expect(check(captured, { ...acknowledged, afterHide: [checked] })).toMatchObject({
      kind: "refused", reason: "presentation-unconfirmed"
    });
    const exact = visible(captured, acknowledged, "discussTurn");
    expect(check(captured, { ...acknowledged, afterHide: [exact] })).toMatchObject({ kind: "presentation-safe" });
    const pending = withOwner(acknowledged, "discussTurn", { revision: {}, phase: "stop-pending", targets: ["status", "pending-stop"] });
    expect(check(captured, { ...pending, afterHide: [exact] })).toMatchObject({ kind: "refused" });
  });

  test("retained correction requires its actual status/details even if one Stop is already visible", () => {
    const s = scope();
    const captured = intent(s, "hide-chat");
    const facts = withOwner(idleFacts(s), "handsFreeSession", { phase: "active", retained: true, targets: ["status", "stop", "retained-details"] });
    const checked = visible(captured, facts, "handsFreeSession", "checked-dedicated");
    expect(check(captured, { ...facts, afterHide: [{ ...checked, visibleTargets: ["status", "stop"] }] })).toMatchObject({
      kind: "refused", reason: "presentation-unconfirmed"
    });
    expect(check(captured, { ...facts, afterHide: [checked] })).toMatchObject({ kind: "presentation-safe" });
    expect(check(captured, withOwner(facts, "handsFreeSession", { targets: ["status"] }))).toMatchObject({
      kind: "refused", reason: "owner-unknown"
    });
  });

  test("sparse or accessor target arrays never substitute for actual required status and Stop", () => {
    const s = scope();
    const captured = intent(s, "hide-chat");
    for (const phase of ["awaiting-ack", "active"] as const) {
      const targets: VoiceRouteTarget[] = phase === "active" ? ["status", "stop"] : ["status"];
      const sparse: VoiceRouteTarget[] = [];
      sparse.length = targets.length;
      const missingFact = withOwner(idleFacts(s), "discussTurn", { phase, targets: sparse });
      expect(check(captured, missingFact)).toMatchObject({ kind: "refused", reason: "owner-unknown", role: "discussTurn" });
      const facts = withOwner(idleFacts(s), "discussTurn", { phase, targets });
      const checked = visible(captured, facts, "discussTurn");
      expect(check(captured, { ...facts, afterHide: [{ ...checked, visibleTargets: sparse }] })).toMatchObject({
        kind: "refused", reason: "presentation-unconfirmed", role: "discussTurn"
      });
      let reads = 0;
      const accessor = [...targets];
      Object.defineProperty(accessor, "0", { enumerable: true, get() { reads++; return "status"; } });
      expect(check(captured, withOwner(facts, "discussTurn", { targets: accessor }))).toMatchObject({
        kind: "refused", reason: "owner-unknown"
      });
      expect(check(captured, { ...facts, afterHide: [{ ...checked, visibleTargets: accessor }] })).toMatchObject({
        kind: "refused", reason: "presentation-unconfirmed"
      });
      expect(reads).toBe(0);
      expect(check(captured, { ...facts, afterHide: [checked] })).toMatchObject({ kind: "presentation-safe" });
    }
  });

  test("a refused or accepted intent is consumed; later terminal or visibility cannot auto-route", () => {
    const s = scope();
    const captured = intent(s, "hide-chat");
    const blocking = withOwner(idleFacts(s), "handsFreeSession", { phase: "active", targets: ["status", "stop"] });
    expect(evaluateVoiceRouteIntent(captured, { ...blocking, latestIntent: captured })).toMatchObject({ kind: "refused" });
    const settled = idleFacts(s);
    expect(evaluateVoiceRouteIntent(captured, { ...settled, latestIntent: captured })).toMatchObject({
      kind: "refused", reason: "stale-scope"
    });
    const fresh = intent(s, "hide-chat");
    expect(evaluateVoiceRouteIntent(fresh, { ...settled, latestIntent: fresh })).toMatchObject({ kind: "presentation-safe" });
    expect(evaluateVoiceRouteIntent(fresh, { ...settled, latestIntent: fresh })).toMatchObject({
      kind: "refused", reason: "stale-scope"
    });
  });

  test("ABA book/route changes, missing or malformed authority and unknown owner fail closed", () => {
    const s = scope();
    const captured = intent(s, "hide-chat");
    const facts = idleFacts(s);
    expect(check(captured, { ...facts, scope: { ...s, visit: {} } })).toMatchObject({ kind: "refused", reason: "stale-scope" });
    const superseding = intent(s, "hide-chat");
    expect(evaluateVoiceRouteIntent(captured, { ...facts, latestIntent: superseding })).toMatchObject({ kind: "refused", reason: "stale-scope" });
    expect(evaluateVoiceRouteIntent(captured, { ...facts, latestIntent: captured })).toMatchObject({ kind: "refused", reason: "stale-scope" });
    const missingLatest = intent(s, "hide-chat");
    expect(evaluateVoiceRouteIntent(missingLatest, facts)).toMatchObject({ kind: "refused", reason: "stale-scope" });
    expect(evaluateVoiceRouteIntent(missingLatest, { ...facts, latestIntent: missingLatest })).toMatchObject({ kind: "refused", reason: "stale-scope" });
    const missingFacts = intent(s, "hide-chat");
    expect(evaluateVoiceRouteIntent(missingFacts, null)).toMatchObject({ kind: "refused", reason: "stale-scope" });
    expect(evaluateVoiceRouteIntent(missingFacts, { ...facts, latestIntent: missingFacts })).toMatchObject({ kind: "refused", reason: "stale-scope" });
    expect(createVoiceRouteIntent({ ...s, visit: null } as unknown as VoiceRouteScope, "hide-chat")).toBeNull();
    expect(createVoiceRouteIntent({ ...s, bookId: "" }, "hide-chat")).toBeNull();
    for (const changes of [
      { phase: "unknown" }, { retained: undefined }, { revision: null }, { targets: undefined },
      { phase: "active", targets: ["status", "stop", "retry-stop"] },
      { phase: "active", targets: ["status"] }, { phase: "awaiting-ack", targets: ["status", "stop"] },
      { phase: "stop-unconfirmed", targets: ["status"] }, { phase: "absent", retained: true },
      { scope: { ...s, threadId: "other" } }
    ]) {
      expect(check(captured, withOwner(facts, "editorDictation", changes as Partial<VoiceRouteOwnerFact>))).toMatchObject({
        kind: "refused", reason: "owner-unknown", role: "editorDictation"
      });
    }
  });
});
