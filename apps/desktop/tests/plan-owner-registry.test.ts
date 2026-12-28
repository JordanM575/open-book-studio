import { describe, expect, test } from "bun:test";
import {
  PlanOwnerRegistry,
  type PlanAuthority,
  type PlanOperation,
  type PlanVisit,
  type ScopedPlanKey
} from "../src/main/agent/plan-owner-registry";

const KEY: ScopedPlanKey = { bookId: "book_planowner01", threadId: "thread_planowner01", planId: "plan_owner01" };
const OTHER: ScopedPlanKey = { ...KEY, planId: "plan_owner02" };
const TURN = "turn_planowner01";
const SECOND_TURN = "turn_planowner02";

function authority(registry: PlanOwnerRegistry, evidence: object): PlanAuthority {
  const found = registry.issueVerifiedAuthority(evidence);
  if (!found) throw new Error("Synthetic verified authority missing");
  return found;
}
function enter(registry: PlanOwnerRegistry, owner: PlanAuthority): PlanVisit {
  const visit = registry.select(owner);
  if (!visit) throw new Error("Synthetic selected authority missing");
  return visit;
}
function propose(registry: PlanOwnerRegistry, visit: PlanVisit, key = KEY): PlanOperation {
  const proposal = registry.beginAdmission(visit, key, "proposal");
  if (!proposal) throw new Error("Synthetic proposal not admitted");
  expect(registry.settleAdmission(proposal, { kind: "confirmed-owned" })).toBe(true);
  return proposal;
}
function start(registry: PlanOwnerRegistry, visit: PlanVisit, key = KEY, turnId = TURN): PlanOperation {
  const run = registry.beginAdmission(visit, key, "start");
  if (!run) throw new Error("Synthetic start not admitted");
  expect(registry.settleAdmission(run, { kind: "confirmed-running", turnId })).toBe(true);
  return run;
}

describe("disconnected host-issued Plan authority registry", () => {
  test("same book/thread/plan and turn IDs in A and B never share live or stop ownership", () => {
    const registry = new PlanOwnerRegistry();
    const evidenceA = {};
    const ownerA = authority(registry, evidenceA);
    const ownerB = authority(registry, {});
    expect(authority(registry, evidenceA)).toBe(ownerA);
    expect(ownerB).not.toBe(ownerA);
    const a = enter(registry, ownerA);
    propose(registry, a);
    const runA = start(registry, a);
    const b = enter(registry, ownerB);
    expect(registry.view(a, KEY)).toBeNull();
    expect(registry.view(b, KEY)).toEqual({ phase: "untracked", turnId: null });
    expect(registry.beginStop(b, KEY)).toBeNull();
    expect(registry.beginStop(a, KEY)).toBeNull();
    propose(registry, b);
    const runB = start(registry, b);
    const stopB = registry.beginStop(b, KEY);
    if (!stopB) throw new Error("Missing synthetic B Stop");
    expect(stopB.operation).toBe(runB);
    expect(stopB.turnId).toBe(TURN);
    expect(registry.confirmTurnSettlement(runA, TURN, "verified-paused")).toBe(true);
    expect(registry.view(b, KEY)).toEqual({ phase: "stop-requested", turnId: TURN });
    expect(registry.settleStop({ ...stopB }, "acknowledged")).toBe(false);
    expect(registry.settleStop(stopB, "acknowledged")).toBe(true);
    const again = enter(registry, ownerA);
    expect(registry.view(again, KEY)).toEqual({ phase: "owned", turnId: null });
    expect(registry.beginStop(again, KEY)).toBeNull();
    expect(registry.mayPresent(again, runA)).toBe(false);
    expect(registry.confirmTurnSettlement(runB, TURN, "verified-terminal")).toBe(true);
    expect(registry.view(again, KEY)).toEqual({ phase: "owned", turnId: null });
    expect(registry.view(enter(registry, ownerB), KEY)).toEqual({ phase: "terminal", turnId: null });
  });

  test("unverified reopen or counterfeit authority retires selection without losing pending owner", () => {
    const registry = new PlanOwnerRegistry();
    const proof = {};
    const owner = authority(registry, proof);
    const original = enter(registry, owner);
    propose(registry, original);
    const admission = registry.beginAdmission(original, KEY, "start");
    if (!admission) throw new Error("Missing synthetic Start");
    expect(registry.settleAdmission(admission, { kind: "unknown" })).toBe(false);
    expect(registry.select(null)).toBeNull();
    expect(registry.view(original, KEY)).toBeNull();
    expect(registry.beginExpiryOfVerifiedNonterminal(original, KEY)).toBeNull();
    expect(registry.select({ ...owner })).toBeNull();
    expect(registry.settleAdmission({ ...admission }, { kind: "confirmed-running", turnId: TURN })).toBe(false);
    const again = enter(registry, authority(registry, proof));
    expect(again).not.toBe(original);
    expect(registry.view(again, KEY)).toEqual({ phase: "admission-unknown", turnId: null });
    expect(registry.beginAdmission(again, KEY, "start")).toBeNull();
    expect(registry.beginExpiryOfVerifiedNonterminal(again, KEY)).toBeNull();
    expect(registry.beginStop(again, KEY)).toBeNull();
    expect(registry.mayPresent(again, admission)).toBe(false);
    expect(registry.settleAdmission(admission, { kind: "confirmed-running", turnId: TURN })).toBe(true);
    expect(registry.view(again, KEY)).toEqual({ phase: "running", turnId: TURN });
    expect(registry.beginStop(again, KEY)?.operation).toBe(admission);
  });

  test("the exact visit and latest issued operation own presentation, not an equal key or structural ticket", () => {
    const registry = new PlanOwnerRegistry();
    const owner = authority(registry, {});
    const a = enter(registry, owner);
    const proposal = propose(registry, a);
    expect(registry.mayPresent(a, proposal)).toBe(true);
    expect(registry.mayPresent(a, { ...proposal })).toBe(false);
    const run = start(registry, a);
    expect(registry.mayPresent(a, proposal)).toBe(false);
    expect(registry.mayPresent(a, run)).toBe(true);
    const again = enter(registry, owner);
    expect(registry.leave(a)).toBe(false);
    expect(registry.mayPresent(a, run)).toBe(false);
    expect(registry.mayPresent(again, run)).toBe(false);
    expect(registry.view(again, KEY)).toEqual({ phase: "running", turnId: TURN });
    expect(registry.leave(again)).toBe(true);
    expect(registry.beginStop(again, KEY)).toBeNull();
    expect(registry.confirmTurnSettlement(run, TURN, "verified-terminal")).toBe(true);
  });

  test("pending, failed and unknown expiry never retry or leak across the verified roots", () => {
    const registry = new PlanOwnerRegistry();
    const ownerA = authority(registry, {});
    const ownerB = authority(registry, {});
    const a = enter(registry, ownerA);
    const first = registry.beginExpiryOfVerifiedNonterminal(a, KEY);
    if (!first) throw new Error("Missing expiry");
    expect(registry.beginExpiryOfVerifiedNonterminal(a, KEY)).toBeNull();
    const b = enter(registry, ownerB);
    expect(registry.view(b, KEY)).toEqual({ phase: "untracked", turnId: null });
    const second = registry.beginExpiryOfVerifiedNonterminal(b, KEY);
    if (!second) throw new Error("Missing foreign expiry");
    expect(registry.settleExpiry(first, "unknown")).toBe(true);
    expect(registry.view(b, KEY)).toEqual({ phase: "expiry-pending", turnId: null });
    expect(registry.settleExpiry({ ...second }, "verified-terminal")).toBe(false);
    expect(registry.settleExpiry(second, "failed")).toBe(true);
    expect(registry.beginExpiryOfVerifiedNonterminal(b, KEY)).toBeNull();
    const again = enter(registry, ownerA);
    expect(registry.view(again, KEY)).toEqual({ phase: "expiry-unknown", turnId: null });
    expect(registry.beginExpiryOfVerifiedNonterminal(again, KEY)).toBeNull();
    expect(registry.beginAdmission(again, KEY, "start")).toBeNull();
    expect(registry.beginStop(again, KEY)).toBeNull();
    expect(registry.settleExpiry(first, "verified-terminal")).toBe(true);
    expect(registry.view(again, KEY)).toEqual({ phase: "terminal", turnId: null });
    expect(registry.view(enter(registry, ownerB), KEY)).toEqual({ phase: "expiry-failed", turnId: null });
  });

  test("qualified refusal alone releases attempted admission, preserving previous owned Plan", () => {
    const registry = new PlanOwnerRegistry();
    const visit = enter(registry, authority(registry, {}));
    const proposal = registry.beginAdmission(visit, KEY, "proposal");
    if (!proposal) throw new Error("Missing proposal");
    expect(registry.settleAdmission(proposal, { kind: "unknown" })).toBe(false);
    expect(registry.beginAdmission(visit, KEY, "proposal")).toBeNull();
    expect(registry.beginExpiryOfVerifiedNonterminal(visit, KEY)).toBeNull();
    expect(registry.settleAdmission(proposal, { kind: "confirmed-pre-admission-refusal" })).toBe(true);
    expect(registry.view(visit, KEY)).toEqual({ phase: "untracked", turnId: null });
    propose(registry, visit);
    const start = registry.beginAdmission(visit, KEY, "start");
    if (!start) throw new Error("Missing Start");
    expect(registry.settleAdmission(start, { kind: "confirmed-pre-admission-refusal" })).toBe(true);
    expect(registry.view(visit, KEY)).toEqual({ phase: "owned", turnId: null });
    expect(registry.beginExpiryOfVerifiedNonterminal(visit, KEY)).toBeNull();
    expect(registry.beginAdmission(visit, KEY, "start")).not.toBeNull();
  });

  test("a reused host turn ID within one authority cannot bind a different Plan", () => {
    const registry = new PlanOwnerRegistry();
    const visit = enter(registry, authority(registry, {}));
    propose(registry, visit);
    const first = start(registry, visit);
    expect(registry.confirmTurnSettlement(first, TURN, "verified-terminal")).toBe(true);
    propose(registry, visit, OTHER);
    const second = registry.beginAdmission(visit, OTHER, "start");
    if (!second) throw new Error("Missing second Start");
    expect(registry.settleAdmission(second, { kind: "confirmed-running", turnId: TURN })).toBe(false);
    expect(registry.view(visit, OTHER)).toEqual({ phase: "admission-unknown", turnId: null });
    expect(registry.beginStop(visit, OTHER)).toBeNull();
    expect(registry.confirmTurnSettlement(second, TURN, "verified-terminal")).toBe(false);
    expect(registry.settleAdmission(second, { kind: "confirmed-running", turnId: SECOND_TURN })).toBe(true);
    expect(registry.beginStop(visit, OTHER)?.turnId).toBe(SECOND_TURN);
  });

  test("unknown Stop stays retained once across selection loss; only checked exact terminal releases", () => {
    const registry = new PlanOwnerRegistry();
    const owner = authority(registry, {});
    const original = enter(registry, owner);
    propose(registry, original);
    const run = start(registry, original);
    const stop = registry.beginStop(original, KEY);
    if (!stop) throw new Error("Missing Stop");
    expect(registry.settleStop(stop, "unknown")).toBe(true);
    expect(registry.view(original, KEY)).toEqual({ phase: "stop-unconfirmed", turnId: TURN });
    expect(registry.beginStop(original, KEY)).toBeNull();
    expect(registry.select(null)).toBeNull();
    const again = enter(registry, owner);
    expect(registry.beginStop(again, KEY)).toBeNull();
    expect(registry.beginExpiryOfVerifiedNonterminal(again, KEY)).toBeNull();
    expect(registry.beginAdmission(again, KEY, "resume")).toBeNull();
    expect(registry.confirmTurnSettlement({ ...run }, TURN, "verified-paused")).toBe(false);
    expect(registry.confirmTurnSettlement(run, SECOND_TURN, "verified-paused")).toBe(false);
    expect(registry.settleStop(stop, "acknowledged")).toBe(true);
    expect(registry.view(again, KEY)).toEqual({ phase: "stopping", turnId: TURN });
    expect(registry.settleStop(stop, "unknown")).toBe(true);
    expect(registry.view(again, KEY)).toEqual({ phase: "stopping", turnId: TURN });
    expect(registry.confirmTurnSettlement(run, TURN, "verified-paused")).toBe(true);
    const resume = registry.beginAdmission(again, KEY, "resume");
    if (!resume) throw new Error("Missing Resume");
    expect(registry.settleAdmission(resume, { kind: "confirmed-running", turnId: SECOND_TURN })).toBe(true);
    expect(registry.settleStop(stop, "acknowledged")).toBe(false);
    expect(registry.confirmTurnSettlement(run, TURN, "verified-terminal")).toBe(false);
    expect(registry.view(again, KEY)).toEqual({ phase: "running", turnId: SECOND_TURN });
  });
});
