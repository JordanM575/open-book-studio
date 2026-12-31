/** Process-local ownership only. No storage, IPC, focus or navigation side effects. */
export interface RecoveryScope {
  readonly library: object;
  readonly bookId: string;
}

export interface RecoveryVisit extends RecoveryScope {
  readonly owner: object;
}

/** A future qualified host must bind an exact kept record revision, not just its list summary. */
export interface RecoveryRow {
  readonly id: string;
  readonly bookId: string;
  readonly chapterId: string;
  readonly recordHash: string;
}

interface ListTicket {
  readonly visit: RecoveryVisit;
}

interface Confirmation {
  readonly visit: RecoveryVisit;
  readonly row: RecoveryRow;
}

export interface RecoveryEditorFacts {
  readonly visit: RecoveryVisit;
  readonly owner: object;
  readonly chapterId: string;
  readonly editGeneration: number;
  readonly version: number;
  readonly hash: string;
  readonly clean: boolean;
  readonly pending: boolean;
  readonly draftPresent: boolean;
  readonly held: boolean;
  readonly composing: boolean;
  readonly status: "dirty" | "saving" | "saved" | "conflict" | "error";
}

export type RecoveryEditor =
  | { readonly kind: "no-editor"; readonly visit: RecoveryVisit }
  | { readonly kind: "editor"; readonly facts: RecoveryEditorFacts };

export interface RecoveryEditorReadback {
  readonly visit: RecoveryVisit;
  readonly chapterId: string;
  readonly version: number;
  readonly hash: string;
}

/** The actual UI owner must compute this at admission; neither flag is host authorization. */
export interface RecoverySafety {
  readonly essentialControlsReachable: boolean;
  readonly safetyDialogOpen: boolean;
}

export interface RecoveryAttempt {
  readonly visit: RecoveryVisit;
  readonly row: RecoveryRow;
  readonly action: "restore" | "discard";
}

export type RecoveryPublication =
  | { readonly kind: "restored"; readonly chapterId: string; readonly version: number; readonly hash: string }
  | { readonly kind: "conflict-copy"; readonly chapterId: string; readonly copyId: string; readonly hash: string }
  | { readonly kind: "discarded" };

/** These receipts are only constructed by a qualified host adapter, never inferred from UI. */
interface RecoveryBoundProof {
  readonly attempt: RecoveryAttempt;
  readonly library: object;
  readonly row: RecoveryRow;
}

export interface RecoveryPreAdmissionRefusal extends RecoveryBoundProof {
  readonly kind: "confirmed-pre-admission-refusal";
}

export interface RecoveryPublicationAck extends RecoveryBoundProof {
  readonly kind: "checked-publication-ack";
  readonly publication: RecoveryPublication;
}

export interface RecoveryPublicationReadback extends RecoveryBoundProof {
  readonly kind: "independent-publication-readback";
  readonly record: "verified-absent";
  readonly publication: RecoveryPublication;
}

interface Operation {
  readonly ticket: RecoveryAttempt;
  readonly editor: RecoveryEditor | null;
  phase: "preparing" | "admitted" | "checking" | "unresolved";
  receipt: RecoveryPublication | null;
}

interface BookState {
  rows: RecoveryRow[];
  pending: Operation | null;
  receipt: { readonly row: RecoveryRow; readonly publication: RecoveryPublication } | null;
}

export interface RecoveryFocusIntent {
  readonly visit: RecoveryVisit;
  readonly kind: "launcher-or-safe-header";
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validHash(hash: string): boolean {
  return typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
}

function validId(id: string): boolean {
  return typeof id === "string" && id.length > 0;
}

function validRow(row: RecoveryRow, bookId: string): boolean {
  return !!row && !Array.isArray(row) && typeof row.id === "string" && /^rec_[a-f0-9]{16}$/.test(row.id) && row.bookId === bookId &&
    validId(row.chapterId) && validHash(row.recordHash);
}

function sameRow(a: RecoveryRow, b: RecoveryRow): boolean {
  return a.id === b.id && a.bookId === b.bookId && a.chapterId === b.chapterId && a.recordHash === b.recordHash;
}

function available(safety: RecoverySafety): boolean {
  return safety.essentialControlsReachable === true && safety.safetyDialogOpen === false;
}

function validEditor(editor: RecoveryEditor, visit: RecoveryVisit): boolean {
  if (!editor) return false;
  if (editor.kind === "no-editor") return editor.visit === visit;
  if (editor.kind !== "editor" || !editor.facts) return false;
  const facts = editor.facts;
  return facts.visit === visit && !!facts.owner && typeof facts.owner === "object" && validId(facts.chapterId) &&
    validCount(facts.editGeneration) && validCount(facts.version) && validHash(facts.hash);
}

function checkedFlush(before: RecoveryEditor, current: RecoveryEditor, outcome: "saved" | null,
  readback: RecoveryEditorReadback | null): boolean {
  if (before.kind === "no-editor") return current.kind === "no-editor" &&
    current.visit === before.visit && outcome === null && readback === null;
  if (current.kind !== "editor" || outcome !== "saved" || !readback) return false;
  const a = before.facts;
  const b = current.facts;
  return b.visit === a.visit && b.owner === a.owner && b.chapterId === a.chapterId &&
    b.editGeneration === a.editGeneration && b.status === "saved" && b.clean === true &&
    b.version >= a.version && (b.version === a.version ? b.hash === a.hash : b.hash !== a.hash) &&
    b.pending === false && b.draftPresent === false && b.held === false && b.composing === false &&
    readback.visit === b.visit && readback.chapterId === b.chapterId && readback.version === b.version &&
    readback.hash === b.hash;
}

function bound(ticket: RecoveryAttempt, proof: RecoveryBoundProof): boolean {
  return !!proof && !Array.isArray(proof) && proof.attempt === ticket && proof.library === ticket.visit.library &&
    validRow(proof.row, ticket.visit.bookId) && sameRow(ticket.row, proof.row);
}

function validPublication(attempt: RecoveryAttempt, value: RecoveryPublication): boolean {
  if (!value || Array.isArray(value)) return false;
  if (attempt.action === "discard") return value.kind === "discarded";
  if (value.kind === "discarded" || value.chapterId !== attempt.row.chapterId) return false;
  if (value.kind === "restored") return validCount(value.version) && validHash(value.hash);
  return value.kind === "conflict-copy" && typeof value.copyId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(value.copyId) && validHash(value.hash);
}

function samePublication(a: RecoveryPublication, b: RecoveryPublication): boolean {
  if (a.kind === "discarded") return b.kind === "discarded";
  if (a.kind === "restored") return b.kind === "restored" && a.chapterId === b.chapterId &&
    a.version === b.version && a.hash === b.hash;
  return b.kind === "conflict-copy" && a.chapterId === b.chapterId && a.copyId === b.copyId && a.hash === b.hash;
}

/**
 * A mounted app owner must retain this gate above book remounts and use the stable selected
 * library authority object. List reads, editor facts, explicit consent, host acknowledgements
 * and independent readback come from separate real adapters. A matching list or generic error
 * is never terminal proof. This gate cannot prove native storage, cancellation or restart.
 */
export class RecoveryWindowGate {
  private readonly books = new WeakMap<object, Map<string, BookState>>();
  private current: RecoveryVisit | null = null;
  private list: ListTicket | null = null;
  private fresh = false;
  private opened = false;
  private confirmation: Confirmation | null = null;
  private focus: RecoveryFocusIntent | null = null;

  private state(visit: RecoveryVisit): BookState {
    let byBook = this.books.get(visit.library);
    if (!byBook) {
      byBook = new Map();
      this.books.set(visit.library, byBook);
    }
    let state = byBook.get(visit.bookId);
    if (!state) {
      state = { rows: [], pending: null, receipt: null };
      byBook.set(visit.bookId, state);
    }
    return state;
  }

  enter(scope: RecoveryScope, owner: object): RecoveryVisit | null {
    if (!scope.library || typeof scope.library !== "object" || !owner || typeof owner !== "object" ||
        !validId(scope.bookId)) return null;
    if (this.current) this.leave(this.current);
    const visit = Object.freeze({ library: scope.library, bookId: scope.bookId, owner });
    this.current = visit;
    this.list = null;
    this.fresh = false;
    this.opened = false;
    this.confirmation = null;
    this.focus = null;
    return visit;
  }

  leave(visit: RecoveryVisit): boolean {
    if (this.current !== visit) return false;
    const state = this.state(visit);
    // Preparing has not admitted the port; an admitted or uncertain operation remains owned.
    if (state.pending?.phase === "preparing" && state.pending.ticket.visit === visit) state.pending = null;
    this.current = null;
    this.list = null;
    this.fresh = false;
    this.opened = false;
    this.confirmation = null;
    this.focus = null;
    return true;
  }

  beginList(visit: RecoveryVisit): ListTicket | null {
    if (this.current !== visit) return null;
    this.fresh = false;
    this.confirmation = null;
    this.list = Object.freeze({ visit });
    return this.list;
  }

  /** Complete means a qualified host read, not a legacy list that silently skipped unreadable records. */
  receiveList(ticket: ListTicket, rows: readonly RecoveryRow[], complete: boolean): boolean {
    if (this.current !== ticket.visit || this.list !== ticket) return false;
    this.list = null;
    if (complete !== true || !Array.isArray(rows) || ![...rows].every((row) => validRow(row, ticket.visit.bookId)) ||
        new Set(rows.map((row) => row.id)).size !== rows.length) return false;
    this.state(ticket.visit).rows = rows.map(({ id, bookId, chapterId, recordHash }) =>
      Object.freeze({ id, bookId, chapterId, recordHash }));
    this.fresh = true;
    return true;
  }

  open(visit: RecoveryVisit, safety: RecoverySafety): boolean {
    if (this.current !== visit || !available(safety)) return false;
    this.opened = true;
    this.focus = null;
    return true;
  }

  view(visit: RecoveryVisit) {
    if (this.current !== visit) return null;
    const state = this.state(visit);
    return {
      open: this.opened,
      fresh: this.fresh,
      confirmedEmpty: this.fresh && state.rows.length === 0 && state.pending === null,
      showPendingBadge: !this.opened && state.pending !== null,
      rows: [...state.rows],
      pending: state.pending ? { action: state.pending.ticket.action, row: state.pending.ticket.row, phase: state.pending.phase } : null,
      confirmation: this.confirmation?.row ?? null,
      receipt: state.receipt
    };
  }

  close(visit: RecoveryVisit): RecoveryFocusIntent | null {
    if (this.current !== visit || !this.opened || this.confirmation) return null;
    const state = this.state(visit);
    // Close only retires a preparation that has not admitted the port. Once admitted, closing
    // detaches presentation, not ownership. The persistent badge/reopen keeps its state visible
    // while existing manuscript, conflict and Stop controls are reachable.
    if (state.pending?.phase === "preparing" && state.pending.ticket.visit === visit) state.pending = null;
    this.opened = false;
    this.focus = Object.freeze({ visit, kind: "launcher-or-safe-header" });
    return this.focus;
  }

  /** The UI must verify no newer modal or explicit focus choice, and a visible enabled target. */
  takeFocus(intent: RecoveryFocusIntent, safety: RecoverySafety, focusStillOwned: boolean): boolean {
    if (this.current !== intent.visit || this.opened || this.focus !== intent) return false;
    this.focus = null;
    return available(safety) && focusStillOwned === true;
  }

  private select(visit: RecoveryVisit, row: RecoveryRow, safety: RecoverySafety): RecoveryRow | null {
    if (this.current !== visit || !this.opened || !this.fresh || !available(safety) ||
        this.state(visit).pending || this.confirmation) return null;
    if (!validRow(row, visit.bookId)) return null;
    return this.state(visit).rows.find((entry) => sameRow(entry, row)) ?? null;
  }

  private prepare(visit: RecoveryVisit, row: RecoveryRow, action: RecoveryAttempt["action"],
    editor: RecoveryEditor | null, phase: Operation["phase"]): RecoveryAttempt {
    const ticket = Object.freeze({ visit, row, action });
    this.state(visit).pending = { ticket, editor, phase, receipt: null };
    this.state(visit).receipt = null;
    return ticket;
  }

  beginRestore(visit: RecoveryVisit, row: RecoveryRow, editor: RecoveryEditor, safety: RecoverySafety): RecoveryAttempt | null {
    const selected = this.select(visit, row, safety);
    if (!selected || !validEditor(editor, visit)) return null;
    if (editor.kind === "editor" && (editor.facts.held !== false || editor.facts.composing !== false)) return null;
    const captured = editor.kind === "editor"
      ? Object.freeze({ kind: "editor" as const, facts: Object.freeze({ ...editor.facts }) })
      : Object.freeze({ kind: "no-editor" as const, visit });
    return this.prepare(visit, selected, "restore", captured, "preparing");
  }

  admitRestore(ticket: RecoveryAttempt, editor: RecoveryEditor, outcome: "saved" | null,
    readback: RecoveryEditorReadback | null, safety: RecoverySafety): boolean {
    const state = this.state(ticket.visit);
    const pending = state.pending;
    if (this.current !== ticket.visit || pending?.ticket !== ticket || pending.phase !== "preparing") return false;
    if (!this.opened || !this.fresh || !available(safety) || !pending.editor || !validEditor(editor, ticket.visit) ||
        !checkedFlush(pending.editor, editor, outcome, readback) ||
        !state.rows.some((row) => sameRow(row, ticket.row))) {
      state.pending = null;
      return false;
    }
    pending.phase = "admitted";
    return true;
  }

  askDiscard(visit: RecoveryVisit, row: RecoveryRow, safety: RecoverySafety): Confirmation | null {
    const selected = this.select(visit, row, safety);
    if (!selected) return null;
    this.confirmation = Object.freeze({ visit, row: selected });
    return this.confirmation;
  }

  keepWords(confirmation: Confirmation): boolean {
    if (this.current !== confirmation.visit || this.confirmation !== confirmation) return false;
    this.confirmation = null;
    return true;
  }

  confirmDiscard(confirmation: Confirmation, safety: RecoverySafety): RecoveryAttempt | null {
    if (this.current !== confirmation.visit || this.confirmation !== confirmation) return null;
    this.confirmation = null;
    const row = this.select(confirmation.visit, confirmation.row, safety);
    return row ? this.prepare(confirmation.visit, row, "discard", null, "admitted") : null;
  }

  /** A qualified pre-admission refusal can release an exact port ticket; generic error cannot. */
  preAdmissionRefused(ticket: RecoveryAttempt, proof: RecoveryPreAdmissionRefusal): boolean {
    const pending = this.state(ticket.visit).pending;
    if (pending?.ticket !== ticket || (pending.phase !== "admitted" && pending.phase !== "unresolved") ||
        pending.receipt || !bound(ticket, proof) || proof.kind !== "confirmed-pre-admission-refusal") return false;
    this.state(ticket.visit).pending = null;
    if (this.current?.library === ticket.visit.library && this.current.bookId === ticket.visit.bookId) {
      this.fresh = false;
      this.list = null;
    }
    return true;
  }

  /** No unknown, malformed, or lost reply can imply successful restoration or deletion. */
  unresolved(ticket: RecoveryAttempt): boolean {
    const pending = this.state(ticket.visit).pending;
    if (pending?.ticket !== ticket || pending.phase === "preparing") return false;
    pending.phase = "unresolved";
    return true;
  }

  acknowledge(ticket: RecoveryAttempt, proof: RecoveryPublicationAck): boolean {
    const pending = this.state(ticket.visit).pending;
    if (pending?.ticket !== ticket || (pending.phase !== "admitted" && pending.phase !== "unresolved")) return false;
    if (!bound(ticket, proof) || proof.kind !== "checked-publication-ack") return false;
    if (!validPublication(ticket, proof.publication) || (pending.receipt && !samePublication(pending.receipt, proof.publication))) {
      pending.phase = "unresolved";
      return false;
    }
    const publication = proof.publication;
    pending.receipt = publication.kind === "discarded" ? Object.freeze({ kind: "discarded" })
      : publication.kind === "restored" ? Object.freeze({ kind: "restored", chapterId: publication.chapterId,
        version: publication.version, hash: publication.hash })
        : Object.freeze({ kind: "conflict-copy", chapterId: publication.chapterId, copyId: publication.copyId, hash: publication.hash });
    pending.phase = "checking";
    return true;
  }

  /** Must be an independently checked publication AND exact kept-record absence, not list omission. */
  confirmReadback(ticket: RecoveryAttempt, proof: RecoveryPublicationReadback): boolean {
    const state = this.state(ticket.visit);
    const pending = state.pending;
    if (pending?.ticket !== ticket || (pending.phase !== "checking" && pending.phase !== "unresolved")) return false;
    if (!bound(ticket, proof) || proof.kind !== "independent-publication-readback") return false;
    if (proof.record !== "verified-absent" || !pending.receipt || !validPublication(ticket, proof.publication) || !samePublication(pending.receipt, proof.publication)) {
      pending.phase = "unresolved";
      return false;
    }
    state.rows = state.rows.filter((row) => !sameRow(row, ticket.row));
    state.receipt = Object.freeze({ row: ticket.row, publication: pending.receipt });
    state.pending = null;
    // No old completion can move or close a newer visit. Refresh the current list before another action.
    if (this.current?.library === ticket.visit.library && this.current.bookId === ticket.visit.bookId) {
      this.fresh = false;
      this.list = null;
      this.confirmation = null;
    }
    return true;
  }
}
