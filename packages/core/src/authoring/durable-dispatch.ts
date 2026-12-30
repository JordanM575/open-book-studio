import { add, copyValue, digest, freeze, id, integer, requireValue, sameValue, type Immutable } from "./value";

/**
 * JMC-58 account-scoped persistence protocol, complementary to authoring/admission.ts.
 * No file, database, network, credential, provider, clock, or actual cap authority here.
 * An external single durable owner must fence every write and transport, prove CAS/commit
 * readback and consume a fresh in-process commit observation once. The local ceiling is
 * bookkeeping only; it is NOT an all-charge provider guarantee or permission to send.
 */
export interface AccountGrant {
  accountKey: string;
  providerId: string;
  grantId: string;
  policyDigest: string;
  reservationCeilingMicroUsd: number;
}
export interface DispatchFence { generation: number; ownerId: string }
export interface SavedOperationScope {
  libraryId: string;
  bookId: string;
  chapterId: string;
  threadId: string;
  sourceVersion: number;
  sourceHash: string;
}
export interface OperationBinding {
  accountKey: string;
  providerId: string;
  grantId: string;
  policyDigest: string;
  operationId: string;
  attemptId: string;
  callIndex: number;
  idempotencyKey: string;
  connectionId: string;
  modelId: string;
  endpointDigest: string;
  requestDigest: string;
  scope: SavedOperationScope;
}
export interface ReservationRequest {
  binding: OperationBinding;
  /** An externally qualified maximum; this contract cannot verify its enforcement. */
  maximumMicroUsd: number;
  maximumQualificationId: string;
}
export type ChargeFact = { kind: "reported" | "partial"; microUsd: number } | { kind: "unknown" };
export type TerminalOutcome = "succeeded" | "failed" | "stopped";
export interface OperationReceipt {
  receiptId: string;
  binding: OperationBinding;
  dispatchFence: DispatchFence;
  outcome: TerminalOutcome;
  charge: ChargeFact;
}
type Phase = "reserved" | "dispatch-fenced" | "uncertain" | "terminal-unsettled" | "settled" | "released";
interface OperationRecord {
  request: ReservationRequest;
  reservationFence: DispatchFence;
  dispatchFence: DispatchFence | null;
  cancelFence: DispatchFence | null;
  phase: Phase;
  terminal: OperationReceipt | null;
  terminalFence: DispatchFence | null;
  reconciliation: OperationReceipt | null;
  reconciliationFence: DispatchFence | null;
}
interface JournalData {
  schema: 1;
  grant: AccountGrant;
  fence: DispatchFence;
  revision: number;
  mutationIds: string[];
  operations: OperationRecord[];
  enforcementViolated: boolean;
}
export type AccountDispatchJournal = Immutable<JournalData>;
type CommitObservation =
  | { kind: "dispatch-intent-persisted"; binding: OperationBinding; dispatchFence: DispatchFence }
  | { kind: "cancel-intent-persisted"; binding: OperationBinding; cancelFence: DispatchFence };
interface PendingMutation {
  mutationId: string;
  proposal: AccountDispatchJournal;
  observation: Immutable<CommitObservation> | null;
}
export interface DurableDispatchState {
  readonly journal: AccountDispatchJournal;
  /** A cold reader must acquire a strictly newer persisted fence before any operation. */
  readonly needsFence: boolean;
  readonly pending: Immutable<PendingMutation> | null;
}
export type JournalCommand =
  | { kind: "advance-fence"; next: DispatchFence }
  | { kind: "reserve"; request: ReservationRequest }
  | { kind: "dispatch-intent"; binding: OperationBinding; currentScope: SavedOperationScope }
  | { kind: "mark-uncertain"; binding: OperationBinding }
  | { kind: "cancel"; binding: OperationBinding }
  | { kind: "terminal"; receipt: OperationReceipt }
  | { kind: "reconcile"; receipt: OperationReceipt };
export interface MutationRequest {
  mutationId: string;
  expectedRevision: number;
  expectedFence: DispatchFence;
  command: JournalCommand;
}
export interface CommitReadback {
  mutationId: string;
  priorRevision: number;
  priorFence: DispatchFence;
  /** Full authoritative readback from the durable owner, not an untrusted caller claim. */
  persisted: AccountDispatchJournal;
}

const MAX_RECORDS = 256;
const MAX_MUTATIONS = 2048;
function exact(value: object, keys: readonly string[]): void {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key)), "invalid-fields");
}
function validateFence(fence: DispatchFence): void {
  exact(fence, ["generation", "ownerId"]); integer(fence.generation, 1); id(fence.ownerId);
}
function fenceAtMost(older: DispatchFence, newer: DispatchFence): boolean {
  return older.generation < newer.generation || sameValue(older, newer);
}
function validateGrant(grant: AccountGrant): void {
  exact(grant, ["accountKey", "providerId", "grantId", "policyDigest", "reservationCeilingMicroUsd"]);
  id(grant.accountKey); id(grant.providerId); id(grant.grantId); digest(grant.policyDigest); integer(grant.reservationCeilingMicroUsd);
}
function validateScope(scope: SavedOperationScope): void {
  exact(scope, ["libraryId", "bookId", "chapterId", "threadId", "sourceVersion", "sourceHash"]);
  id(scope.libraryId); id(scope.bookId); id(scope.chapterId); id(scope.threadId); integer(scope.sourceVersion, 1); digest(scope.sourceHash);
}
function validateBinding(binding: OperationBinding, grant: AccountGrant): void {
  exact(binding, ["accountKey", "providerId", "grantId", "policyDigest", "operationId", "attemptId", "callIndex",
    "idempotencyKey", "connectionId", "modelId", "endpointDigest", "requestDigest", "scope"]);
  requireValue(binding.accountKey === grant.accountKey && binding.providerId === grant.providerId &&
    binding.grantId === grant.grantId && binding.policyDigest === grant.policyDigest, "foreign-grant");
  id(binding.operationId); id(binding.attemptId); id(binding.idempotencyKey); id(binding.connectionId);
  requireValue(typeof binding.modelId === "string" && binding.modelId.trim().length > 0 && binding.modelId.length <= 512, "invalid-model");
  integer(binding.callIndex, 1); digest(binding.endpointDigest); digest(binding.requestDigest); validateScope(binding.scope);
}
function validateRequest(request: ReservationRequest, grant: AccountGrant): void {
  exact(request, ["binding", "maximumMicroUsd", "maximumQualificationId"]);
  validateBinding(request.binding, grant); integer(request.maximumMicroUsd); id(request.maximumQualificationId);
}
function validateReceipt(receipt: OperationReceipt, grant: AccountGrant): void {
  exact(receipt, ["receiptId", "binding", "dispatchFence", "outcome", "charge"]);
  id(receipt.receiptId); validateBinding(receipt.binding, grant); validateFence(receipt.dispatchFence);
  requireValue(["succeeded", "failed", "stopped"].includes(receipt.outcome), "invalid-terminal");
  requireValue(receipt.charge && ["reported", "partial", "unknown"].includes(receipt.charge.kind), "invalid-charge");
  if (receipt.charge.kind === "unknown") exact(receipt.charge, ["kind"]);
  else { exact(receipt.charge, ["kind", "microUsd"]); integer(receipt.charge.microUsd); }
}
const receiptCharge = (record: Immutable<OperationRecord>): Immutable<ChargeFact> | null =>
  record.reconciliation?.charge ?? record.terminal?.charge ?? null;

export function accountDispatchTotals(journal: AccountDispatchJournal): Readonly<{
  reportedOrPartialMicroUsd: number;
  retainedReservationMicroUsd: number;
  unresolved: number;
}> {
  let known = 0, reserved = 0, unresolved = 0;
  for (const record of journal.operations) {
    if (record.phase === "released") continue;
    const charge = receiptCharge(record);
    if (charge && charge.kind !== "unknown") known = add(known, charge.microUsd);
    if (record.phase !== "settled") reserved = add(reserved, record.request.maximumMicroUsd);
    if (record.phase === "uncertain" || record.phase === "terminal-unsettled") unresolved = add(unresolved, 1);
  }
  add(known, reserved);
  return Object.freeze({ reportedOrPartialMicroUsd: known, retainedReservationMicroUsd: reserved, unresolved });
}

/** New genesis candidate only; persist it first. Opening a cold journal always needs a newer fence. */
export function createAccountDispatchJournal(inputGrant: AccountGrant, inputFence: DispatchFence): AccountDispatchJournal {
  const grant = copyValue(inputGrant), fence = copyValue(inputFence);
  validateGrant(grant); validateFence(fence);
  return freeze({ schema: 1 as const, grant, fence, revision: 0, mutationIds: [], operations: [], enforcementViolated: false });
}
function receiptMatches(record: OperationRecord, receipt: OperationReceipt): boolean {
  return record.dispatchFence !== null && sameValue(record.dispatchFence, receipt.dispatchFence) &&
    sameValue(record.request.binding, receipt.binding);
}
function uniqueOperations(records: readonly OperationRecord[]): void {
  const op = new Set<string>(), idem = new Set<string>(), attempt = new Set<string>(), receipts = new Set<string>();
  for (const record of records) {
    const b = record.request.binding;
    const call = b.attemptId + ":" + b.callIndex;
    requireValue(!op.has(b.operationId) && !idem.has(b.idempotencyKey) && !attempt.has(call), "duplicate-operation");
    op.add(b.operationId); idem.add(b.idempotencyKey); attempt.add(call);
    for (const r of [record.terminal, record.reconciliation]) {
      if (!r) continue;
      requireValue(!receipts.has(r.receiptId), "duplicate-receipt"); receipts.add(r.receiptId);
    }
  }
}
function validateSnapshot(value: JournalData): void {
  exact(value, ["schema", "grant", "fence", "revision", "mutationIds", "operations", "enforcementViolated"]);
  requireValue(value.schema === 1 && typeof value.enforcementViolated === "boolean", "invalid-journal");
  validateGrant(value.grant); validateFence(value.fence); integer(value.revision, 0, MAX_MUTATIONS);
  requireValue(Array.isArray(value.mutationIds) && value.mutationIds.length === value.revision &&
    new Set(value.mutationIds).size === value.mutationIds.length, "invalid-mutation-history");
  value.mutationIds.forEach(id);
  requireValue(Array.isArray(value.operations) && value.operations.length <= MAX_RECORDS, "invalid-operation-history");
  let exceeded = false;
  // Necessary history floor: a nonempty journal first acquires a fence, and each
  // operation must have consumed a reserve mutation plus each persisted local transition.
  // A takeover may mark many operations uncertain in one mutation, so do not count it per record.
  let minimumMutations = value.operations.length ? 1 : 0;
  for (const r of value.operations) {
    minimumMutations = add(minimumMutations, 1);
    exact(r, ["request", "reservationFence", "dispatchFence", "cancelFence", "phase", "terminal", "terminalFence", "reconciliation", "reconciliationFence"]);
    validateRequest(r.request, value.grant); validateFence(r.reservationFence);
    requireValue(fenceAtMost(r.reservationFence, value.fence), "future-reservation-fence");
    requireValue(["reserved", "dispatch-fenced", "uncertain", "terminal-unsettled", "settled", "released"].includes(r.phase), "invalid-phase");
    const unsent = r.phase === "reserved" || r.phase === "released";
    if (r.phase === "released") minimumMutations = add(minimumMutations, 1);
    if (unsent) {
      requireValue(r.dispatchFence === null && r.cancelFence === null && r.terminal === null && r.terminalFence === null &&
        r.reconciliation === null && r.reconciliationFence === null, "unsent-receipt");
    } else {
      minimumMutations = add(minimumMutations, 1);
      requireValue(r.dispatchFence !== null, "missing-dispatch-fence");
      validateFence(r.dispatchFence);
      requireValue(sameValue(r.dispatchFence, r.reservationFence), "dispatch-fence-mismatch");
      if (r.cancelFence !== null) {
        minimumMutations = add(minimumMutations, 1);
        validateFence(r.cancelFence);
        requireValue(fenceAtMost(r.dispatchFence, r.cancelFence) && fenceAtMost(r.cancelFence, value.fence), "invalid-cancel-fence");
      }
      requireValue(r.phase !== "dispatch-fenced" || sameValue(r.dispatchFence, value.fence), "unretired-dispatch-fence");
      const terminal = r.phase === "terminal-unsettled" || r.phase === "settled";
      requireValue(terminal === (r.terminal !== null) && terminal === (r.terminalFence !== null), "terminal-phase-mismatch");
      if (r.terminal) {
        minimumMutations = add(minimumMutations, 1);
        validateReceipt(r.terminal, value.grant); requireValue(receiptMatches(r, r.terminal), "foreign-terminal");
        requireValue(r.terminalFence !== null, "missing-terminal-fence"); validateFence(r.terminalFence);
        requireValue(fenceAtMost(r.dispatchFence, r.terminalFence) && fenceAtMost(r.terminalFence, value.fence), "invalid-terminal-fence");
        // Cancel is only prepared before a terminal record exists. A later fence cannot
        // retrospectively authorize a cancellation of an already-terminal operation.
        requireValue(r.cancelFence === null || fenceAtMost(r.cancelFence, r.terminalFence), "cancel-after-terminal-fence");
      }
      requireValue((r.reconciliation !== null) === (r.reconciliationFence !== null), "reconciliation-fence-mismatch");
      if (r.reconciliation) {
        minimumMutations = add(minimumMutations, 1);
        requireValue(r.terminal && r.terminal.charge.kind !== "reported" && r.reconciliation.outcome === r.terminal.outcome &&
          r.reconciliation.charge.kind === "reported", "invalid-reconciliation");
        validateReceipt(r.reconciliation, value.grant); requireValue(receiptMatches(r, r.reconciliation), "foreign-reconciliation");
        requireValue(r.terminalFence !== null && r.reconciliationFence !== null, "missing-reconciliation-fence"); validateFence(r.reconciliationFence);
        requireValue(fenceAtMost(r.terminalFence, r.reconciliationFence) && fenceAtMost(r.reconciliationFence, value.fence), "invalid-reconciliation-fence");
        if (r.terminal.charge.kind === "partial") requireValue(r.reconciliation.charge.microUsd >= r.terminal.charge.microUsd, "charge-regression");
      }
      const charge = receiptCharge(r);
      requireValue((r.phase === "settled") === (charge?.kind === "reported"), "settlement-phase-mismatch");
      for (const receipt of [r.terminal, r.reconciliation]) {
        if (receipt && receipt.charge.kind !== "unknown" && receipt.charge.microUsd > r.request.maximumMicroUsd) exceeded = true;
      }
    }
  }
  uniqueOperations(value.operations);
  requireValue(value.revision >= minimumMutations, "impossible-mutation-history");
  requireValue(!exceeded || value.enforcementViolated, "missing-violation-latch");
  accountDispatchTotals(value);
}

/** The caller supplies authoritative durable readback, never an untrusted wire record. */
export function openPersistedAccountJournal(input: AccountDispatchJournal): DurableDispatchState {
  const journal = copyValue(input) as JournalData;
  validateSnapshot(journal);
  return Object.freeze({ journal: freeze(journal), needsFence: true, pending: null });
}
function boundRecord(data: JournalData, binding: OperationBinding): OperationRecord {
  validateBinding(binding, data.grant);
  const record = data.operations.find((r) => r.request.binding.operationId === binding.operationId);
  requireValue(record && sameValue(record.request.binding, binding), "operation-binding-mismatch");
  return record;
}
function checkCapacity(data: JournalData, additional = 0): void {
  const totals = accountDispatchTotals(data);
  requireValue(!data.enforcementViolated, "enforcement-violation");
  requireValue(totals.unresolved === 0, "unresolved-charge");
  requireValue(add(add(totals.reportedOrPartialMicroUsd, totals.retainedReservationMicroUsd), additional) <=
    data.grant.reservationCeilingMicroUsd, "reservation-ceiling");
}
function applyReceipt(data: JournalData, receipt: OperationReceipt, reconcile: boolean): boolean {
  validateReceipt(receipt, data.grant);
  const record = boundRecord(data, receipt.binding);
  requireValue(receiptMatches(record, receipt), "receipt-without-matching-dispatch");
  if (sameValue(record.terminal, receipt) || sameValue(record.reconciliation, receipt)) return false;
  requireValue(!data.operations.some((r) => r.terminal?.receiptId === receipt.receiptId ||
    r.reconciliation?.receiptId === receipt.receiptId), "receipt-replay-mismatch");
  if (!reconcile) requireValue(sameValue(record.dispatchFence, data.fence), "stale-terminal-fence");
  if (record.terminal === null) {
    requireValue(record.phase === "dispatch-fenced" || record.phase === "uncertain", "receipt-without-dispatch");
    record.terminal = receipt;
    record.terminalFence = data.fence;
  } else {
    requireValue(reconcile && record.phase === "terminal-unsettled" && record.reconciliation === null &&
      record.terminal.outcome === receipt.outcome && receipt.charge.kind === "reported", "terminal-conflict");
    if (record.terminal.charge.kind === "partial") requireValue(receipt.charge.microUsd >= record.terminal.charge.microUsd, "charge-regression");
    record.reconciliation = receipt;
    record.reconciliationFence = data.fence;
  }
  if (receipt.charge.kind !== "unknown" && receipt.charge.microUsd > record.request.maximumMicroUsd) data.enforcementViolated = true;
  record.phase = receipt.charge.kind === "reported" ? "settled" : "terminal-unsettled";
  return true;
}

/**
 * Prepare a CAS candidate, never an executable dispatch. Keep pending until authoritative
 * commit readback. The external owner must serially compare revision, fence and mutation ID
 * inside its single durable account transaction.
 */
export function prepareAccountMutation(state: DurableDispatchState, input: MutationRequest): DurableDispatchState {
  requireValue(state.pending === null, "commit-unresolved");
  const mutation = copyValue(input);
  exact(mutation, ["mutationId", "expectedRevision", "expectedFence", "command"]);
  id(mutation.mutationId); integer(mutation.expectedRevision); validateFence(mutation.expectedFence);
  requireValue(mutation.expectedRevision === state.journal.revision &&
    sameValue(mutation.expectedFence, state.journal.fence), "stale-journal-fence");
  requireValue(!state.journal.mutationIds.includes(mutation.mutationId) && state.journal.mutationIds.length < MAX_MUTATIONS,
    "mutation-id-reused-or-full");
  const cmd = mutation.command;
  requireValue(cmd && (cmd.kind === "advance-fence" || !state.needsFence), "fresh-fence-required");
  const data = copyValue(state.journal) as JournalData;
  let observation: CommitObservation | null = null;
  switch (cmd.kind) {
    case "advance-fence":
      exact(cmd, ["kind", "next"]); validateFence(cmd.next);
      requireValue(cmd.next.generation > data.fence.generation, "stale-fence-generation");
      data.fence = cmd.next;
      // Persisted dispatch intent might have crossed transport before a crash. Never replay it.
      for (const record of data.operations) if (record.phase === "dispatch-fenced") record.phase = "uncertain";
      break;
    case "reserve": {
      exact(cmd, ["kind", "request"]); validateRequest(cmd.request, data.grant);
      const previous = data.operations.find((r) => r.request.binding.operationId === cmd.request.binding.operationId);
      if (previous) {
        requireValue(sameValue(previous.request, cmd.request), "operation-replay-mismatch");
        return state;
      }
      requireValue(data.operations.length < MAX_RECORDS, "operation-history-full");
      checkCapacity(data, cmd.request.maximumMicroUsd);
      data.operations.push({ request: cmd.request, reservationFence: data.fence, dispatchFence: null,
        cancelFence: null, phase: "reserved", terminal: null, terminalFence: null, reconciliation: null, reconciliationFence: null });
      break;
    }
    case "dispatch-intent": {
      exact(cmd, ["kind", "binding", "currentScope"]);
      const record = boundRecord(data, cmd.binding);
      validateScope(cmd.currentScope);
      requireValue(sameValue(record.request.binding.scope, cmd.currentScope), "stale-saved-scope");
      requireValue(record.phase === "reserved" && sameValue(record.reservationFence, data.fence), "dispatch-not-current-reservation");
      checkCapacity(data);
      record.dispatchFence = data.fence;
      record.phase = "dispatch-fenced";
      observation = { kind: "dispatch-intent-persisted", binding: record.request.binding, dispatchFence: data.fence };
      break;
    }
    case "mark-uncertain": {
      exact(cmd, ["kind", "binding"]);
      const record = boundRecord(data, cmd.binding);
      if (record.phase === "uncertain") return state;
      requireValue(record.phase === "dispatch-fenced" && sameValue(record.dispatchFence, data.fence), "uncertainty-without-current-dispatch");
      record.phase = "uncertain"; break;
    }
    case "cancel": {
      exact(cmd, ["kind", "binding"]);
      const record = boundRecord(data, cmd.binding);
      if (record.phase === "released" || record.cancelFence !== null) return state;
      if (record.phase === "reserved") {
        // Only a persisted reservation with no dispatch intent can be known unsent.
        record.phase = "released";
        break;
      }
      requireValue(record.phase === "dispatch-fenced" || record.phase === "uncertain", "cancel-after-terminal");
      record.cancelFence = data.fence;
      observation = { kind: "cancel-intent-persisted", binding: record.request.binding, cancelFence: data.fence };
      break;
    }
    case "terminal":
    case "reconcile":
      exact(cmd, ["kind", "receipt"]);
      if (!applyReceipt(data, cmd.receipt, cmd.kind === "reconcile")) return state;
      break;
    default:
      requireValue(false, "unknown-journal-command");
  }
  data.revision = add(data.revision, 1);
  data.mutationIds.push(mutation.mutationId);
  validateSnapshot(data);
  // The proposed snapshot and planned effect are not authority; only exact committed readback
  // can return a commit observation. Keep the authoritative journal unchanged until that point.
  const pending = freeze({ mutationId: mutation.mutationId, proposal: data, observation });
  return Object.freeze({ journal: state.journal, needsFence: state.needsFence, pending });
}

/**
 * A receipt matching every field of the persisted CAS candidate is necessary, not sufficient,
 * for transport. This result is only a fresh process-local observation, never a capability.
 * The external owner must consume it at most once under the actual fence, then dispatch.
 * Replaying a committed/cold reducer state returns no observation. An ambiguous/mismatched
 * readback stays pending; caller must not send or fabricate an old journal.
 */
export function observeAccountCommit(state: DurableDispatchState, input: CommitReadback): Readonly<{
  state: DurableDispatchState;
  observation: Immutable<CommitObservation> | null;
}> {
  if (!state.pending) return Object.freeze({ state, observation: null });
  let receipt: CommitReadback;
  try {
    receipt = copyValue(input);
    exact(receipt, ["mutationId", "priorRevision", "priorFence", "persisted"]);
    id(receipt.mutationId); integer(receipt.priorRevision); validateFence(receipt.priorFence);
    if (receipt.mutationId !== state.pending.mutationId || receipt.priorRevision !== state.journal.revision ||
        !sameValue(receipt.priorFence, state.journal.fence) ||
        !sameValue(receipt.persisted, state.pending.proposal)) return Object.freeze({ state, observation: null });
  } catch {
    // Unreadable/malformed readback is not proof of non-commit or an authorized dispatch.
    return Object.freeze({ state, observation: null });
  }
  const next = Object.freeze({ journal: state.pending.proposal, needsFence: false, pending: null });
  return Object.freeze({ state: next, observation: state.pending.observation });
}
