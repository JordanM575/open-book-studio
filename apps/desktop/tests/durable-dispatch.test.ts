import { expect, test } from "bun:test";
import {
  accountDispatchTotals, createAccountDispatchJournal, observeAccountCommit, openPersistedAccountJournal,
  prepareAccountMutation, type AccountGrant, type CommitReadback, type DispatchFence, type DurableDispatchState,
  type JournalCommand, type OperationBinding, type OperationReceipt, type ReservationRequest
} from "../../../packages/core/src/authoring/durable-dispatch";

const hash = (c: string) => c.repeat(64);
const grant: AccountGrant = {
  accountKey: "account-A", providerId: "synthetic-provider", grantId: "grant-A",
  policyDigest: hash("a"), reservationCeilingMicroUsd: 100
};
const firstFence: DispatchFence = { generation: 1, ownerId: "process-A" };
const secondFence: DispatchFence = { generation: 2, ownerId: "process-A" };
const thirdFence: DispatchFence = { generation: 3, ownerId: "process-B" };

function request(suffix = "a", maximumMicroUsd = 40, bookId = "book_A"): ReservationRequest {
  return {
    binding: {
      accountKey: grant.accountKey, providerId: grant.providerId, grantId: grant.grantId, policyDigest: grant.policyDigest,
      operationId: "operation-" + suffix, attemptId: "attempt-" + suffix, callIndex: 1, idempotencyKey: "idempotency-" + suffix,
      connectionId: "connection-A", modelId: "synthetic/model-A", endpointDigest: hash("b"), requestDigest: hash("c"),
      scope: { libraryId: "library-A", bookId, chapterId: "chapter-A", threadId: "thread-A",
        sourceVersion: 1, sourceHash: hash("d") }
    },
    maximumMicroUsd, maximumQualificationId: "synthetic-maximum-" + suffix
  };
}
function candidate(state: DurableDispatchState, mutationId: string, command: JournalCommand) {
  return prepareAccountMutation(state, { mutationId, expectedRevision: state.journal.revision,
    expectedFence: state.journal.fence, command });
}
function readback(state: DurableDispatchState): CommitReadback {
  if (!state.pending) throw new Error("Synthetic pending mutation missing");
  return { mutationId: state.pending.mutationId, priorRevision: state.journal.revision,
    priorFence: state.journal.fence, persisted: structuredClone(state.pending.proposal) };
}
function commit(state: DurableDispatchState) {
  return observeAccountCommit(state, readback(state));
}
function apply(state: DurableDispatchState, id: string, command: JournalCommand) {
  return commit(candidate(state, id, command));
}
function ready(): DurableDispatchState {
  const cold = openPersistedAccountJournal(createAccountDispatchJournal(grant, firstFence));
  return apply(cold, "fence-2", { kind: "advance-fence", next: secondFence }).state;
}
function reserve(state: DurableDispatchState, req: ReservationRequest) {
  return apply(state, "reserve-" + req.binding.operationId, { kind: "reserve", request: req }).state;
}
function dispatch(state: DurableDispatchState, binding: OperationBinding) {
  return apply(state, "dispatch-" + binding.operationId, { kind: "dispatch-intent", binding, currentScope: binding.scope });
}
function receipt(req: ReservationRequest, charge: OperationReceipt["charge"], receiptId = "receipt-A",
  dispatchFence = secondFence, outcome: OperationReceipt["outcome"] = "succeeded"): OperationReceipt {
  return { receiptId, binding: req.binding, dispatchFence, outcome, charge };
}

test("durable readback and fresh fence precede reservation, dispatch intent and any commit observation", () => {
  const req = request();
  const cold = openPersistedAccountJournal(createAccountDispatchJournal(grant, firstFence));
  expect(() => candidate(cold, "reserve-early", { kind: "reserve", request: req })).toThrow("fresh-fence-required");
  const claim = candidate(cold, "fence-2", { kind: "advance-fence", next: secondFence });
  expect(claim.journal).toBe(cold.journal);
  expect(claim.needsFence).toBe(true);
  const initial = commit(claim);
  expect(initial.observation).toBeNull();
  expect(initial.state.needsFence).toBe(false);
  const pending = candidate(initial.state, "reserve-A", { kind: "reserve", request: req });
  expect(pending.journal.operations).toHaveLength(0);
  expect(() => candidate(pending, "dispatch-early", { kind: "dispatch-intent", binding: req.binding, currentScope: req.binding.scope }))
    .toThrow("commit-unresolved");
  const wrong = { ...readback(pending), priorRevision: 0 };
  expect(observeAccountCommit(pending, wrong)).toEqual({ state: pending, observation: null });
  const altered = { ...readback(pending), persisted: { ...readback(pending).persisted, revision: 99 } };
  expect(observeAccountCommit(pending, altered)).toEqual({ state: pending, observation: null });
  const invalidReadbacks = [null, undefined, {}, { ...readback(pending), priorFence: null },
    { ...readback(pending), priorRevision: Number.NaN },
    { ...readback(pending), persisted: undefined },
    { ...readback(pending), extra: "not a commit field" }];
  for (const malformed of invalidReadbacks) {
    expect(observeAccountCommit(pending, malformed as unknown as CommitReadback)).toEqual({ state: pending, observation: null });
  }
  const getter = { ...readback(pending) };
  let getterCalls = 0;
  Object.defineProperty(getter, "persisted", { enumerable: true, get: () => { getterCalls++; throw new Error("Unexpected getter"); } });
  expect(observeAccountCommit(pending, getter)).toEqual({ state: pending, observation: null });
  expect(getterCalls).toBe(0);
  const reserved = commit(pending);
  expect(reserved.observation).toBeNull();
  expect(reserved.state.journal.operations[0]?.phase).toBe("reserved");
  expect(accountDispatchTotals(reserved.state.journal).retainedReservationMicroUsd).toBe(40);
  const intent = candidate(reserved.state, "dispatch-A", { kind: "dispatch-intent", binding: req.binding, currentScope: req.binding.scope });
  expect(intent.journal.operations[0]?.phase).toBe("reserved");
  expect(intent.pending?.proposal.operations[0]?.phase).toBe("dispatch-fenced");
  const committed = commit(intent);
  expect(committed.observation).toMatchObject({ kind: "dispatch-intent-persisted", binding: req.binding, dispatchFence: secondFence });
  expect(observeAccountCommit(committed.state, readback(intent))).toEqual({ state: committed.state, observation: null });
  expect(() => dispatch(committed.state, req.binding)).toThrow("dispatch-not-current-reservation");
  const reopened = openPersistedAccountJournal(committed.state.journal);
  expect(reopened.pending).toBeNull();
  expect(() => dispatch(reopened, req.binding)).toThrow("fresh-fence-required");
  const recovered = apply(reopened, "fence-3", { kind: "advance-fence", next: thirdFence });
  expect(recovered.observation).toBeNull();
  expect(recovered.state.journal.operations[0]?.phase).toBe("uncertain");
  expect(accountDispatchTotals(recovered.state.journal)).toEqual({
    reportedOrPartialMicroUsd: 0, retainedReservationMicroUsd: 40, unresolved: 1
  });
});

test("account-wide reserve across books holds conservative ceilings and never treats a grant as provider proof", () => {
  let state = reserve(ready(), request("a", 60, "book_A"));
  state = reserve(state, request("b", 40, "book_B"));
  expect(accountDispatchTotals(state.journal)).toMatchObject({ retainedReservationMicroUsd: 100, unresolved: 0 });
  expect(() => reserve(state, request("c", 1, "book_C"))).toThrow("reservation-ceiling");
  const foreign = request("foreign", 1);
  expect(() => reserve(state, { ...foreign, binding: { ...foreign.binding, accountKey: "other-account" } })).toThrow("foreign-grant");
  expect(() => reserve(state, { ...foreign, binding: { ...foreign.binding, grantId: "other-grant" } })).toThrow("foreign-grant");
  expect(() => reserve(state, { ...foreign, binding: { ...foreign.binding, policyDigest: hash("e") } })).toThrow("foreign-grant");
});

test("exact operation replay is no new reservation; changed request, attempt call, key and stale owner refuse", () => {
  const req = request();
  const state = reserve(ready(), req);
  expect(candidate(state, "exact-replay", { kind: "reserve", request: req })).toBe(state);
  expect(() => candidate(state, "changed-replay", { kind: "reserve", request: { ...req, maximumMicroUsd: 50 } })).toThrow("operation-replay-mismatch");
  const another = request("b");
  expect(() => reserve(state, { ...another, binding: { ...another.binding, idempotencyKey: req.binding.idempotencyKey } })).toThrow("duplicate-operation");
  expect(() => reserve(state, { ...another, binding: { ...another.binding, attemptId: req.binding.attemptId } })).toThrow("duplicate-operation");
  expect(() => prepareAccountMutation(state, { mutationId: "stale-rev", expectedRevision: 0, expectedFence: state.journal.fence, command: { kind: "reserve", request: another } })).toThrow("stale-journal-fence");
  expect(() => prepareAccountMutation(state, { mutationId: "stale-fence", expectedRevision: state.journal.revision, expectedFence: firstFence, command: { kind: "reserve", request: another } })).toThrow("stale-journal-fence");
});

test("wrong book, changed saved version/hash, model or request cannot dispatch or settle the exact reservation", () => {
  const req = request();
  const state = reserve(ready(), req);
  const scope = req.binding.scope;
  for (const currentScope of [
    { ...scope, bookId: "book_B" }, { ...scope, chapterId: "chapter_B" }, { ...scope, threadId: "thread_B" },
    { ...scope, sourceVersion: 2 }, { ...scope, sourceHash: hash("e") }
  ]) expect(() => candidate(state, "changed-source", { kind: "dispatch-intent", binding: req.binding, currentScope })).toThrow("stale-saved-scope");
  for (const binding of [{ ...req.binding, modelId: "synthetic/other" }, { ...req.binding, requestDigest: hash("f") }]) {
    expect(() => candidate(state, "changed-binding", { kind: "dispatch-intent", binding, currentScope: scope })).toThrow("operation-binding-mismatch");
  }
  const sent = dispatch(state, req.binding).state;
  const wrong = receipt(req, { kind: "reported", microUsd: 1 });
  expect(() => candidate(sent, "foreign-terminal", { kind: "terminal", receipt: { ...wrong, binding: {
    ...wrong.binding, scope: { ...scope, bookId: "book_B" }
  } } })).toThrow("operation-binding-mismatch");
});

test("cancel before dispatch releases only known-unsent reservation; post-dispatch cancel never releases charge", () => {
  const req = request();
  const reserved = reserve(ready(), req);
  const released = apply(reserved, "cancel-unsent", { kind: "cancel", binding: req.binding });
  expect(released.observation).toBeNull();
  expect(released.state.journal.operations[0]?.phase).toBe("released");
  expect(accountDispatchTotals(released.state.journal).retainedReservationMicroUsd).toBe(0);
  expect(candidate(released.state, "reserve-replay", { kind: "reserve", request: req })).toBe(released.state);
  expect(() => dispatch(released.state, req.binding)).toThrow("dispatch-not-current-reservation");
  const sent = dispatch(reserved, req.binding).state;
  const cancelIntent = candidate(sent, "cancel-sent", { kind: "cancel", binding: req.binding });
  expect(cancelIntent.journal.operations[0]?.cancelFence).toBeNull();
  const cancelled = commit(cancelIntent);
  expect(cancelled.observation).toMatchObject({ kind: "cancel-intent-persisted", binding: req.binding, cancelFence: secondFence });
  expect(accountDispatchTotals(cancelled.state.journal).retainedReservationMicroUsd).toBe(40);
  expect(candidate(cancelled.state, "cancel-replay", { kind: "cancel", binding: req.binding })).toBe(cancelled.state);
  const terminal = apply(cancelled.state, "stopped-receipt", { kind: "terminal", receipt: receipt(req, { kind: "reported", microUsd: 5 }, "receipt-stop", secondFence, "stopped") }).state;
  expect(accountDispatchTotals(terminal.journal)).toEqual({ reportedOrPartialMicroUsd: 5, retainedReservationMicroUsd: 0, unresolved: 0 });
});

test("after fence takeover a prior persisted RESERVED operation is never dispatchable; only known-unsent release is available", () => {
  const req = request();
  const reserved = reserve(ready(), req);
  const recovered = apply(openPersistedAccountJournal(reserved.journal), "fence-takeover-reserved", { kind: "advance-fence", next: thirdFence });
  expect(recovered.observation).toBeNull();
  expect(recovered.state.journal.operations[0]?.phase).toBe("reserved");
  expect(recovered.state.journal.operations[0]?.reservationFence).toEqual(secondFence);
  expect(candidate(recovered.state, "reserve-old-replay", { kind: "reserve", request: req })).toBe(recovered.state);
  expect(() => dispatch(recovered.state, req.binding)).toThrow("dispatch-not-current-reservation");
  const released = apply(recovered.state, "release-prior-known-unsent", { kind: "cancel", binding: req.binding });
  expect(released.observation).toBeNull();
  expect(released.state.journal.operations[0]?.phase).toBe("released");
  expect(accountDispatchTotals(released.state.journal).retainedReservationMicroUsd).toBe(0);
  expect(candidate(released.state, "reserve-released-replay", { kind: "reserve", request: req })).toBe(released.state);
  expect(() => dispatch(released.state, req.binding)).toThrow("dispatch-not-current-reservation");
});

test("unknown terminal charge blocks dispatch of a separately reserved current-fence operation until exact reconciliation", () => {
  const first = request("a"), second = request("b");
  let state = reserve(reserve(ready(), first), second);
  state = dispatch(state, first.binding).state;
  state = apply(state, "unknown-first", { kind: "terminal", receipt: receipt(first, { kind: "unknown" }) }).state;
  expect(state.journal.operations[1]?.phase).toBe("reserved");
  expect(accountDispatchTotals(state.journal)).toEqual({ reportedOrPartialMicroUsd: 0, retainedReservationMicroUsd: 80, unresolved: 1 });
  expect(() => dispatch(state, second.binding)).toThrow("unresolved-charge");
  expect(state.journal.operations[1]?.dispatchFence).toBeNull();
  state = apply(state, "reconciled-first", { kind: "reconcile", receipt: receipt(first, { kind: "reported", microUsd: 5 }, "receipt-reconciled") }).state;
  const sent = dispatch(state, second.binding);
  expect(sent.observation).toMatchObject({ kind: "dispatch-intent-persisted", binding: second.binding, dispatchFence: secondFence });
  expect(accountDispatchTotals(sent.state.journal)).toEqual({ reportedOrPartialMicroUsd: 5, retainedReservationMicroUsd: 40, unresolved: 0 });
});

test("old direct terminal fails after takeover; only exact reconciled receipt settles unknown charge", () => {
  const req = request();
  let state = dispatch(reserve(ready(), req), req.binding).state;
  state = apply(state, "cancel-on-old-worker", { kind: "cancel", binding: req.binding }).state;
  state = apply(openPersistedAccountJournal(state.journal), "takeover-3", { kind: "advance-fence", next: thirdFence }).state;
  expect(state.journal.operations[0]?.phase).toBe("uncertain");
  expect(candidate(state, "cancel-after-restart", { kind: "cancel", binding: req.binding })).toBe(state);
  const old = receipt(req, { kind: "reported", microUsd: 6 });
  expect(() => candidate(state, "old-terminal", { kind: "terminal", receipt: old })).toThrow("stale-terminal-fence");
  expect(() => reserve(state, request("b", 1))).toThrow("unresolved-charge");
  const unknown = receipt(req, { kind: "unknown" });
  state = apply(state, "reconciled-unknown", { kind: "reconcile", receipt: unknown }).state;
  expect(state.journal.operations[0]?.phase).toBe("terminal-unsettled");
  expect(accountDispatchTotals(state.journal)).toEqual({ reportedOrPartialMicroUsd: 0, retainedReservationMicroUsd: 40, unresolved: 1 });
  expect(candidate(state, "unknown-replay", { kind: "reconcile", receipt: unknown })).toBe(state);
  const final = receipt(req, { kind: "reported", microUsd: 6 }, "receipt-reconciled");
  state = apply(state, "reconciled-final", { kind: "reconcile", receipt: final }).state;
  expect(state.journal.operations[0]?.phase).toBe("settled");
  expect(state.journal.operations[0]?.dispatchFence).toEqual(secondFence);
  expect(state.journal.operations[0]?.terminalFence).toEqual(thirdFence);
  expect(state.journal.operations[0]?.reconciliationFence).toEqual(thirdFence);
  expect(accountDispatchTotals(state.journal)).toEqual({ reportedOrPartialMicroUsd: 6, retainedReservationMicroUsd: 0, unresolved: 0 });
  expect(candidate(state, "final-replay", { kind: "reconcile", receipt: final })).toBe(state);
  expect(() => candidate(state, "conflicting-final", { kind: "reconcile", receipt: { ...final, outcome: "failed" } })).toThrow("receipt-replay-mismatch");
});

test("partial charge retains full reservation; reconciliation cannot erase reported subtotal or reuse receipt IDs", () => {
  const req = request();
  let state = dispatch(reserve(ready(), req), req.binding).state;
  state = apply(state, "partial", { kind: "terminal", receipt: receipt(req, { kind: "partial", microUsd: 7 }) }).state;
  expect(accountDispatchTotals(state.journal)).toEqual({ reportedOrPartialMicroUsd: 7, retainedReservationMicroUsd: 40, unresolved: 1 });
  expect(() => candidate(state, "regressed", { kind: "reconcile", receipt: receipt(req, { kind: "reported", microUsd: 6 }, "receipt-new") })).toThrow("charge-regression");
  expect(() => candidate(state, "reused", { kind: "reconcile", receipt: receipt(req, { kind: "reported", microUsd: 9 }) })).toThrow("receipt-replay-mismatch");
  state = apply(state, "final", { kind: "reconcile", receipt: receipt(req, { kind: "reported", microUsd: 9 }, "receipt-new") }).state;
  const next = request("b");
  state = dispatch(reserve(state, next), next.binding).state;
  expect(() => candidate(state, "cross-receipt", { kind: "terminal", receipt: receipt(next, { kind: "reported", microUsd: 1 }) })).toThrow("receipt-replay-mismatch");
});

test("actual reported overrun is retained and latches a refusal instead of inventing a hard cap", () => {
  const req = request("over", 10);
  let state = dispatch(reserve(ready(), req), req.binding).state;
  state = apply(state, "overrun", { kind: "terminal", receipt: receipt(req, { kind: "reported", microUsd: 11 }) }).state;
  expect(state.journal.enforcementViolated).toBe(true);
  expect(accountDispatchTotals(state.journal).reportedOrPartialMicroUsd).toBe(11);
  expect(() => reserve(state, request("next", 1))).toThrow("enforcement-violation");
  state = apply(openPersistedAccountJournal(state.journal), "recover-overrun", { kind: "advance-fence", next: thirdFence }).state;
  expect(state.journal.enforcementViolated).toBe(true);
  expect(() => reserve(state, request("again", 1))).toThrow("enforcement-violation");
});

test("cold readback rejects a cancellation fenced after a settled terminal receipt", () => {
  const req = request();
  let state = dispatch(reserve(ready(), req), req.binding).state;
  const cancelled = apply(state, "cancel-current", { kind: "cancel", binding: req.binding });
  expect(cancelled.observation).toMatchObject({ kind: "cancel-intent-persisted", cancelFence: secondFence });
  state = apply(cancelled.state, "terminal-current", { kind: "terminal",
    receipt: receipt(req, { kind: "reported", microUsd: 5 }, "terminal-current", secondFence, "stopped") }).state;
  const recovered = apply(openPersistedAccountJournal(state.journal), "takeover-settled", { kind: "advance-fence", next: thirdFence });
  expect(recovered.observation).toBeNull();
  const record = recovered.state.journal.operations[0]!;
  expect(record.cancelFence).toEqual(secondFence);
  expect(record.terminalFence).toEqual(secondFence);
  const cold = openPersistedAccountJournal(recovered.state.journal);
  expect(cold.needsFence).toBe(true);
  expect(accountDispatchTotals(cold.journal)).toEqual({ reportedOrPartialMicroUsd: 5, retainedReservationMicroUsd: 0, unresolved: 0 });
  // Both individual fences can be otherwise valid and within the current journal,
  // but the newer cancellation could not have occurred before this terminal.
  const impossible = { ...cold.journal, operations: [{ ...record, cancelFence: thirdFence }] };
  expect(() => openPersistedAccountJournal(impossible)).toThrow("cancel-after-terminal-fence");
});

test("journal rejects malformed durable history, extra sensitive fields and uncommitted phase fabrication", () => {
  const req = request();
  const state = reserve(ready(), req);
  expect(() => openPersistedAccountJournal({ ...state.journal, revision: 0 })).toThrow("invalid-mutation-history");
  expect(() => openPersistedAccountJournal({ ...state.journal, revision: 0, mutationIds: [] })).toThrow("impossible-mutation-history");
  expect(() => openPersistedAccountJournal({ ...state.journal, revision: 1, mutationIds: ["reserve-only"] })).toThrow("impossible-mutation-history");
  const record = state.journal.operations[0]!;
  expect(() => openPersistedAccountJournal({ ...state.journal, operations: [{ ...record, phase: "dispatch-fenced" }] })).toThrow("missing-dispatch-fence");
  expect(() => openPersistedAccountJournal({ ...state.journal, operations: [record, record] })).toThrow("duplicate-operation");
  expect(() => reserve(state, { ...request("b"), binding: { ...request("b").binding, body: "Synthetic secret-like unused content" } } as ReservationRequest)).toThrow("invalid-fields");
  expect(Object.isFrozen(state.journal)).toBe(true);
  expect(Object.isFrozen(record.request.binding.scope)).toBe(true);
});
