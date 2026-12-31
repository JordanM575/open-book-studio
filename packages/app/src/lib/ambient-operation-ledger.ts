import type { AgentEvent, AgentTurnStarted, AgentUndoResult } from "@ai-book-studio/core/agent";
import type { Result } from "@ai-book-studio/core/ipc";

/**
 * Disconnected, process-local presentation ownership for legacy Ambient. It does not
 * authorize agent work, a library, a provider, or a host reconciliation. A host-qualified
 * owner must keep this instance across workspace remounts and reuse the same opaque
 * library identity for the same ordinary root. Do not construct a fresh ledger to clear
 * uncertainty after a visit, library switch, or restart.
 */
export interface AmbientBookVisit {
  readonly libraryIdentity: object;
  readonly bookId: string;
}

export interface AmbientOperationTicket {
  readonly visit: AmbientBookVisit;
  readonly kind: "start" | "undo";
}

export interface AmbientStopTicket {
  readonly operation: AmbientOperationTicket;
  readonly turnId: string;
}

export type AmbientBookReceipt =
  | { kind: "start-refused" | "undo-refused"; reason: "refused" | "not-kept" }
  | { kind: "start-terminal"; turnId: string; terminal: "done" | "stopped" | "error";
      changed: number | null; undoAvailable: boolean | null; persistenceWarning: boolean }
  | { kind: "undo-completed"; restored: number; skipped: number; kept: number; notes: readonly string[] };

export type AmbientPendingView =
  | { kind: "start"; phase: StartPhase; turnId: string | null }
  | { kind: "undo"; phase: "pending" | "unresolved" };

export interface AmbientBookView {
  readonly bookId: string;
  readonly pending: AmbientPendingView | null;
  readonly receipt: AmbientBookReceipt | null;
}

type StartPhase = "awaiting-ack" | "possible-admission" | "working" | "stop-requested" | "stop-unconfirmed" | "stopping";
type StartOwner = {
  kind: "start";
  ticket: AmbientOperationTicket;
  phase: StartPhase;
  turnId: string | null;
  stop: AmbientStopTicket | null;
};
type UndoOwner = { kind: "undo"; ticket: AmbientOperationTicket; phase: "pending" | "unresolved" };
type BookState = { pending: StartOwner | UndoOwner | null; receipt: AmbientBookReceipt | null };

/** An adapter may construct this only from a qualified positive pre-admission host receipt. */
export interface AmbientPreAdmissionRefusal {
  readonly kind: "confirmed-pre-admission-refusal";
  readonly operation: AmbientOperationTicket;
  readonly reason: "refused" | "not-kept";
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTurnAck(value: unknown): value is AgentTurnStarted {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ack = value as Partial<AgentTurnStarted>;
  // Ambient has the ordinary Edit route only. A plan or foreign mode cannot bind this owner.
  return ack.mode === "edit" && ack.plan === undefined &&
    typeof ack.turnId === "string" && /^turn_[A-Za-z0-9-]{6,75}$/.test(ack.turnId) &&
    typeof ack.threadId === "string" && /^thread_[A-Za-z0-9-]{6,200}$/.test(ack.threadId);
}

function validUndo(value: unknown): value is AgentUndoResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Partial<AgentUndoResult>;
  if (typeof result.restored !== "number" || !validCount(result.restored) ||
      typeof result.skipped !== "number" || !validCount(result.skipped)) return false;
  // Array iteration visits holes as undefined, unlike every(). A sparse receipt is incomplete.
  if (result.kept !== undefined) {
    if (!Array.isArray(result.kept)) return false;
    for (const kept of result.kept) {
      if (!kept || typeof kept !== "object" || Array.isArray(kept) || typeof kept.chapterId !== "string" ||
          typeof kept.title !== "string" || typeof kept.savedAs !== "string") return false;
    }
  }
  if (result.notes !== undefined) {
    if (!Array.isArray(result.notes)) return false;
    for (const note of result.notes) if (typeof note !== "string") return false;
  }
  return true;
}

/**
 * Exactly one local owner per book in an authoritative selected library. A different book may
 * request its own admission, but this class cannot establish that the host permits concurrency.
 * Old invoke replies can update only the exact outstanding original ticket, even when off screen.
 */
export class AmbientOperationLedger {
  private readonly libraries = new Map<object, Map<string, BookState>>();
  // Keep bound ids for the lifetime of the process. Do not rebind an id after its terminal.
  private readonly seenTurns = new Set<string>();
  private current: AmbientBookVisit | null = null;

  enter(libraryIdentity: object, bookId: string): AmbientBookVisit | null {
    if (!libraryIdentity || typeof libraryIdentity !== "object" || !/^book_[A-Za-z0-9-]{6,}$/.test(bookId)) return null;
    let books = this.libraries.get(libraryIdentity);
    if (!books) {
      books = new Map();
      this.libraries.set(libraryIdentity, books);
    }
    if (!books.has(bookId)) books.set(bookId, { pending: null, receipt: null });
    const visit = Object.freeze({ libraryIdentity, bookId });
    this.current = visit;
    return visit;
  }

  leave(visit: AmbientBookVisit): boolean {
    if (this.current !== visit) return false;
    this.current = null;
    // The view retired, not the operation. In particular, an unknown Start or Undo stays held.
    return true;
  }

  view(visit: AmbientBookVisit): AmbientBookView | null {
    if (this.current !== visit) return null;
    const book = this.book(visit);
    if (!book) return null;
    const owner = book.pending;
    const pending: AmbientPendingView | null = owner?.kind === "start"
      ? { kind: "start", phase: owner.phase, turnId: owner.turnId }
      : owner?.kind === "undo" ? { kind: "undo", phase: owner.phase } : null;
    return { bookId: visit.bookId, pending, receipt: book.receipt };
  }

  begin(visit: AmbientBookVisit, kind: AmbientOperationTicket["kind"]): AmbientOperationTicket | null {
    if (this.current !== visit || (kind !== "start" && kind !== "undo")) return null;
    const book = this.book(visit);
    if (!book || book.pending) return null;
    const ticket = Object.freeze({ visit, kind });
    book.pending = kind === "start"
      ? { kind, ticket, phase: "awaiting-ack", turnId: null, stop: null }
      : { kind, ticket, phase: "pending" };
    return ticket;
  }

  /**
   * The direct invocation response belongs to this ticket, not whichever book is now visible.
   * A generic error, absent response or malformed ACK is not proof of no admission. A foreign
   * global event arriving before the ACK is not a substitute for the missing host correlation.
   */
  startReply(ticket: AmbientOperationTicket, reply: Result<AgentTurnStarted> | null): boolean {
    const book = this.owned(ticket);
    const owner = book?.pending;
    if (!owner || owner.kind !== "start" ||
        (owner.phase !== "awaiting-ack" && owner.phase !== "possible-admission")) return false;
    if (reply?.ok !== true || Array.isArray(reply) || !validTurnAck(reply.data) || this.seenTurns.has(reply.data.turnId)) {
      owner.phase = "possible-admission";
      return false;
    }
    this.seenTurns.add(reply.data.turnId);
    owner.turnId = reply.data.turnId;
    owner.phase = "working";
    return true;
  }

  /** The current ordinary IPC error envelope is not this proof; a future qualified adapter supplies it. */
  confirmPreAdmissionRefusal(receipt: AmbientPreAdmissionRefusal): boolean {
    if (receipt.kind !== "confirmed-pre-admission-refusal" ||
        (receipt.reason !== "refused" && receipt.reason !== "not-kept")) return false;
    const book = this.owned(receipt.operation);
    const owner = book?.pending;
    if (!book || !owner || (owner.kind === "start" && owner.turnId !== null)) return false;
    book.receipt = Object.freeze({ kind: owner.kind === "start" ? "start-refused" : "undo-refused", reason: receipt.reason });
    book.pending = null;
    return true;
  }

  /**
   * A qualified direct Undo completion is the only ordinary reply that releases the owner.
   * Errors can follow partial writes and checkpoint removal; even a generic outcome flag is
   * not treated as a pre-admission proof here.
   */
  undoReply(ticket: AmbientOperationTicket, reply: Result<AgentUndoResult> | null): boolean {
    const book = this.owned(ticket);
    const owner = book?.pending;
    if (!book || !owner || owner.kind !== "undo") return false;
    if (reply?.ok !== true || Array.isArray(reply) || !validUndo(reply.data)) {
      owner.phase = "unresolved";
      return false;
    }
    const result = reply.data;
    book.receipt = Object.freeze({
      kind: "undo-completed", restored: result.restored, skipped: result.skipped,
      kept: result.kept?.length ?? 0, notes: Object.freeze([...(result.notes ?? [])])
    });
    book.pending = null;
    return true;
  }

  /** A Stop is an explicit request against only the acknowledged local turn, not settlement. */
  beginStop(visit: AmbientBookVisit): AmbientStopTicket | null {
    if (this.current !== visit) return null;
    const owner = this.book(visit)?.pending;
    if (!owner || owner.kind !== "start" || owner.phase !== "working" || !owner.turnId || owner.stop) return null;
    const stop = Object.freeze({ operation: owner.ticket, turnId: owner.turnId });
    owner.stop = stop;
    owner.phase = "stop-requested";
    return stop;
  }

  /** Neither a successful Stop invoke nor a lost Stop acknowledgement releases the turn. */
  stopReply(stop: AmbientStopTicket, acknowledged: boolean): boolean {
    const owner = this.owned(stop.operation)?.pending;
    if (!owner || owner.kind !== "start" || owner.stop !== stop || owner.turnId !== stop.turnId ||
        (owner.phase !== "stop-requested" && owner.phase !== "stop-unconfirmed" && owner.phase !== "stopping")) return false;
    if (owner.phase !== "stopping") owner.phase = acknowledged ? "stopping" : "stop-unconfirmed";
    return true;
  }

  /** A host-confirmed stopping event is not terminal. Ignore all unbound and unrelated events. */
  confirmStopping(ticket: AmbientOperationTicket, event: AgentEvent): boolean {
    const owner = this.owned(ticket)?.pending;
    if (!owner || owner.kind !== "start" || !owner.turnId || event.type !== "stopping" || event.turnId !== owner.turnId) return false;
    owner.phase = "stopping";
    return true;
  }

  /**
   * The adapter must deliver a trusted event/receipt for the acknowledged host turn. The
   * original ticket remains required after a book switch; a late event cannot adopt a new owner.
   */
  terminal(ticket: AmbientOperationTicket, event: AgentEvent): boolean {
    const book = this.owned(ticket);
    const owner = book?.pending;
    if (!book || !owner || owner.kind !== "start" || !owner.turnId || event.turnId !== owner.turnId ||
        (event.type !== "done" && event.type !== "stopped" && event.type !== "error")) return false;
    if ((event.changed !== undefined && !validCount(event.changed)) ||
        (event.undoAvailable !== undefined && typeof event.undoAvailable !== "boolean") ||
        (event.persistenceError !== undefined && typeof event.persistenceError !== "string")) return false;
    book.receipt = Object.freeze({
      kind: "start-terminal", turnId: owner.turnId, terminal: event.type,
      changed: event.changed ?? null, undoAvailable: event.undoAvailable ?? null,
      persistenceWarning: event.persistenceError !== undefined
    });
    book.pending = null;
    return true;
  }

  private book(visit: AmbientBookVisit): BookState | undefined {
    return this.libraries.get(visit.libraryIdentity)?.get(visit.bookId);
  }

  private owned(ticket: AmbientOperationTicket): BookState | undefined {
    const book = this.book(ticket.visit);
    return book?.pending?.ticket === ticket ? book : undefined;
  }
}
