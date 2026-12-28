/**
 * Process-local Plan ownership, deliberately disconnected from AgentRuntime and IPC.
 *
 * The host alone may supply an opaque identity after qualifying the actual ordinary library
 * authority. That evidence must distinguish aliases/replaced roots and preserve the same
 * identity across a genuinely verified reopen. A path, device ID, renderer ID or a newly
 * allocated Library object is not that evidence. Unverifiable selection must select null.
 * The registry neither proves physical library custody nor persists across process loss.
 */
export type PlanAuthority = Readonly<{ kind: "plan-authority" }>;
export type PlanVisit = Readonly<{ authority: PlanAuthority }>;
export type ScopedPlanKey = Readonly<{ bookId: string; threadId: string; planId: string }>;
type Admission = "proposal" | "start" | "resume";
export type PlanOperation = Readonly<{
  visit: PlanVisit;
  key: ScopedPlanKey;
  action: Admission | "expiry";
}>;
export type PlanStop = Readonly<{
  visit: PlanVisit;
  operation: PlanOperation;
  turnId: string;
}>;

export type PlanAdmissionReceipt =
  | { kind: "confirmed-owned" }
  | { kind: "confirmed-running"; turnId: string }
  | { kind: "confirmed-pre-admission-refusal" }
  | { kind: "unknown" };

type LivePhase = "running" | "stop-requested" | "stop-unconfirmed" | "stopping";
type Slot =
  | { phase: "owned" | "terminal" | "expiry-failed" }
  | { phase: "admitting" | "admission-unknown"; ticket: PlanOperation; priorOwned: boolean }
  | { phase: "expiry-pending" | "expiry-unknown"; ticket: PlanOperation }
  | { phase: LivePhase; ticket: PlanOperation; turnId: string; stop: PlanStop | null };
type Scope = { plans: Map<string, Slot>; latest: Map<string, PlanOperation>; seenTurns: Set<string> };

export type ScopedPlanView = Readonly<{
  phase: Slot["phase"] | "untracked";
  turnId: string | null;
}>;

function identity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\p{Cc}]/u.test(value);
}

function planKey(key: ScopedPlanKey): string | null {
  return !!key && identity(key.bookId) && identity(key.threadId) && identity(key.planId)
    ? JSON.stringify([key.bookId, key.threadId, key.planId]) : null;
}

/**
 * No capability to read, write, expire, stop or dispatch. A future host must independently
 * qualify the current library, stored plan/action/revision, exact checked receipt and scope.
 * For every unknown outcome, retain ownership; neither visit change nor missing UI can
 * authorize retry or claim settlement. The authority issuer and all methods are host-only.
 */
export class PlanOwnerRegistry {
  private readonly issued = new Map<object, PlanAuthority>();
  private readonly scopes = new Map<PlanAuthority, Scope>();
  private current: PlanVisit | null = null;

  /** Call only with verified stable host evidence, never merely to clear a blocked visit. */
  issueVerifiedAuthority(evidence: object): PlanAuthority | null {
    if (!evidence || typeof evidence !== "object") return null;
    const known = this.issued.get(evidence);
    if (known) return known;
    const token: PlanAuthority = Object.freeze({ kind: "plan-authority" });
    this.issued.set(evidence, token);
    this.scopes.set(token, { plans: new Map(), latest: new Map(), seenTurns: new Set() });
    return token;
  }

  /** Every selection, even of the same verified authority, retires the old presentation. */
  select(authority: PlanAuthority | null): PlanVisit | null {
    this.current = null;
    if (!authority || !this.scopes.has(authority)) return null;
    const visit = Object.freeze({ authority });
    this.current = visit;
    return visit;
  }

  leave(visit: PlanVisit): boolean {
    if (this.current !== visit) return false;
    this.current = null;
    return true;
  }

  view(visit: PlanVisit, key: ScopedPlanKey): ScopedPlanView | null {
    const scope = this.selected(visit);
    const id = planKey(key);
    if (!scope || !id) return null;
    const slot = scope.plans.get(id);
    return { phase: slot?.phase ?? "untracked", turnId: slot && "turnId" in slot ? slot.turnId : null };
  }

  /** Proposed/paused ownership is not liveness; the checked host still verifies the action. */
  beginAdmission(visit: PlanVisit, key: ScopedPlanKey, action: Admission): PlanOperation | null {
    const scope = this.selected(visit);
    const id = planKey(key);
    if (!scope || !id || (action !== "proposal" && action !== "start" && action !== "resume")) return null;
    const prior = scope.plans.get(id);
    if (action === "proposal" ? prior !== undefined : prior?.phase !== "owned") return null;
    const ticket = Object.freeze({ visit, key: Object.freeze({ ...key }), action });
    scope.latest.set(id, ticket);
    scope.plans.set(id, { phase: "admitting", ticket, priorOwned: prior?.phase === "owned" });
    return ticket;
  }

  /** Only the exact original operation can receive a qualified admission receipt. */
  settleAdmission(ticket: PlanOperation, receipt: PlanAdmissionReceipt): boolean {
    const found = this.operation(ticket);
    if (!found) return false;
    const { scope, id, slot } = found;
    if (slot.phase !== "admitting" && slot.phase !== "admission-unknown") return false;
    if (receipt?.kind === "confirmed-pre-admission-refusal") {
      if (slot.priorOwned) scope.plans.set(id, { phase: "owned" });
      else scope.plans.delete(id);
      return true;
    }
    if (ticket.action === "proposal" && receipt?.kind === "confirmed-owned") {
      scope.plans.set(id, { phase: "owned" });
      return true;
    }
    if ((ticket.action === "start" || ticket.action === "resume") &&
        receipt?.kind === "confirmed-running" && identity(receipt.turnId) && !scope.seenTurns.has(receipt.turnId)) {
      scope.seenTurns.add(receipt.turnId);
      scope.plans.set(id, { phase: "running", ticket, turnId: receipt.turnId, stop: null });
      return true;
    }
    // A malformed/lost response is not evidence of refusal, even after coming back to the library.
    scope.plans.set(id, { ...slot, phase: "admission-unknown" });
    return false;
  }

  /**
   * Caller has independently checked a stored nonterminal plan. The registry permits at most
   * one expiry attempt per unowned key in the verified authority; it never expires an owned
   * plan, a live turn, an unresolved admission, a failed expiry or a retired selection.
   */
  beginExpiryOfVerifiedNonterminal(visit: PlanVisit, key: ScopedPlanKey): PlanOperation | null {
    const scope = this.selected(visit);
    const id = planKey(key);
    if (!scope || !id || scope.plans.has(id)) return null;
    const ticket = Object.freeze({ visit, key: Object.freeze({ ...key }), action: "expiry" as const });
    scope.latest.set(id, ticket);
    scope.plans.set(id, { phase: "expiry-pending", ticket });
    return ticket;
  }

  settleExpiry(ticket: PlanOperation, outcome: "verified-terminal" | "failed" | "unknown"): boolean {
    const found = this.operation(ticket);
    if (!found) return false;
    const { scope, id, slot } = found;
    if (slot.phase !== "expiry-pending" && slot.phase !== "expiry-unknown") return false;
    if (outcome === "verified-terminal") scope.plans.set(id, { phase: "terminal" });
    else if (outcome === "failed") scope.plans.set(id, { phase: "expiry-failed" });
    else if (outcome === "unknown") scope.plans.set(id, { ...slot, phase: "expiry-unknown" });
    else return false;
    return true;
  }

  /** One explicit Stop against the exact retained acknowledged turn in the selected authority. */
  beginStop(visit: PlanVisit, key: ScopedPlanKey): PlanStop | null {
    const scope = this.selected(visit);
    const id = planKey(key);
    const slot = scope && id ? scope.plans.get(id) : undefined;
    if (!scope || !id || slot?.phase !== "running" || slot.stop) return null;
    const stop = Object.freeze({ visit, operation: slot.ticket, turnId: slot.turnId });
    scope.plans.set(id, { ...slot, phase: "stop-requested", stop });
    return stop;
  }

  /** Stop acknowledgement is not a terminal plan or turn receipt. No implicit retry. */
  settleStop(stop: PlanStop, outcome: "acknowledged" | "unknown"): boolean {
    if (!stop || (outcome !== "acknowledged" && outcome !== "unknown")) return false;
    const found = this.operation(stop.operation);
    if (!found) return false;
    const { scope, id, slot } = found;
    if (!("turnId" in slot) || slot.stop !== stop || slot.turnId !== stop.turnId ||
        (slot.phase !== "stop-requested" && slot.phase !== "stop-unconfirmed" && slot.phase !== "stopping")) return false;
    if (slot.phase !== "stopping") scope.plans.set(id, { ...slot, phase: outcome === "acknowledged" ? "stopping" : "stop-unconfirmed" });
    return true;
  }

  /** Requires an independently checked terminal turn plus matching persisted Plan outcome. */
  confirmTurnSettlement(ticket: PlanOperation, turnId: string, outcome: "verified-paused" | "verified-terminal"): boolean {
    if (outcome !== "verified-paused" && outcome !== "verified-terminal") return false;
    const found = this.operation(ticket);
    if (!found) return false;
    const { scope, id, slot } = found;
    if (!("turnId" in slot) || slot.turnId !== turnId) return false;
    scope.plans.set(id, { phase: outcome === "verified-paused" ? "owned" : "terminal" });
    return true;
  }

  /** Original offscreen receipts may settle their owner but never present into a later visit. */
  mayPresent(visit: PlanVisit, ticket: PlanOperation): boolean {
    const scope = this.selected(visit);
    const id = ticket ? planKey(ticket.key) : null;
    return !!scope && !!id && ticket.visit === visit && scope.latest.get(id) === ticket;
  }

  private selected(visit: PlanVisit): Scope | undefined {
    return visit && this.current === visit ? this.scopes.get(visit.authority) : undefined;
  }

  private operation(ticket: PlanOperation): { scope: Scope; id: string; slot: Slot } | null {
    if (!ticket || !ticket.visit) return null;
    const scope = this.scopes.get(ticket.visit.authority);
    const id = planKey(ticket.key);
    const slot = scope && id ? scope.plans.get(id) : undefined;
    return scope && id && slot && "ticket" in slot && slot.ticket === ticket ? { scope, id, slot } : null;
  }
}
