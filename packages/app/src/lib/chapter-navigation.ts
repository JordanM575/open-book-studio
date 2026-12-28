/** Ordinary chapter selection only. The mounted owner performs the save, readback and commit. */
export interface ChapterNavigationScope {
  readonly libraryId: string;
  readonly bookId: string;
  readonly chapterId: string;
  readonly viewGeneration: string;
  readonly reloadEpoch: number;
}

export interface ChapterNavigationVisit extends ChapterNavigationScope {
  readonly owner: object;
}

type SaveKind = "saved" | "dirty" | "saving" | "conflict" | "error";

export interface ChapterNavigationSnapshot {
  readonly scope: ChapterNavigationScope;
  readonly owner: object;
  readonly editGeneration: number;
  readonly version: number;
  readonly hash: string;
  readonly body: string;
  readonly status: SaveKind;
  readonly clean: boolean;
  readonly pending: boolean;
  readonly composing: boolean;
  readonly held: boolean;
  readonly draftPresent: boolean;
}

export interface ChapterNavigationReadback {
  readonly libraryId: string;
  readonly bookId: string;
  readonly chapterId: string;
  readonly version: number;
  readonly hash: string;
  readonly body: string;
}

export interface ChapterNavigationTicket {
  readonly visit: ChapterNavigationVisit;
  readonly target: string;
  readonly editGeneration: number;
}

export type ChapterNavigationRefusal =
  | "stale" | "busy" | "origin-unavailable" | "target-unavailable"
  | "editor-busy" | "save-not-confirmed" | "readback-mismatch";

type Refused = { readonly state: ChapterNavigationRefusal };
export type ChapterNavigationBegin =
  | { readonly state: "flush"; readonly ticket: ChapterNavigationTicket }
  | { readonly state: "already-current" } | Refused;
export type ChapterNavigationStep =
  | { readonly state: "read" | "ready" } | Refused;
export type ChapterNavigationCommit =
  | { readonly state: "commit"; readonly target: string } | Refused;

interface Pending {
  readonly ticket: ChapterNavigationTicket;
  phase: "flushing" | "reading" | "ready";
  saved: ChapterNavigationReadback | null;
}

function safeCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validScope(scope: ChapterNavigationScope): boolean {
  return !!scope && [scope.libraryId, scope.bookId, scope.chapterId, scope.viewGeneration]
    .every((value) => typeof value === "string" && value.length > 0) && safeCount(scope.reloadEpoch);
}

function sameScope(a: ChapterNavigationScope, b: ChapterNavigationScope): boolean {
  return a.libraryId === b.libraryId && a.bookId === b.bookId && a.chapterId === b.chapterId &&
    a.viewGeneration === b.viewGeneration && a.reloadEpoch === b.reloadEpoch;
}

function sameReadback(a: ChapterNavigationReadback, b: ChapterNavigationReadback): boolean {
  return a.libraryId === b.libraryId && a.bookId === b.bookId && a.chapterId === b.chapterId &&
    a.version === b.version && a.hash === b.hash && a.body === b.body;
}

function validReadback(value: ChapterNavigationReadback): boolean {
  return safeCount(value.version) && typeof value.hash === "string" && value.hash.length === 64 &&
    /^[a-f0-9]{64}$/.test(value.hash) && typeof value.body === "string";
}

function readbackOf(snapshot: ChapterNavigationSnapshot): ChapterNavigationReadback {
  return {
    libraryId: snapshot.scope.libraryId, bookId: snapshot.scope.bookId, chapterId: snapshot.scope.chapterId,
    version: snapshot.version, hash: snapshot.hash, body: snapshot.body
  };
}

function sameOwner(visit: ChapterNavigationVisit, snapshot: ChapterNavigationSnapshot | null): snapshot is ChapterNavigationSnapshot {
  return !!snapshot && snapshot.owner === visit.owner && validScope(snapshot.scope) && sameScope(snapshot.scope, visit) &&
    safeCount(snapshot.editGeneration) && validReadback(readbackOf(snapshot));
}

function saved(snapshot: ChapterNavigationSnapshot): boolean {
  return snapshot.status === "saved" && snapshot.clean === true && snapshot.pending === false &&
    snapshot.composing === false && snapshot.held === false && snapshot.draftPresent === false;
}

function presentOnce(target: string, chapterIds: readonly string[]): boolean {
  return typeof target === "string" && target.length > 0 && chapterIds.filter((id) => id === target).length === 1;
}

/**
 * Pure, single-flight local view owner. Scope changes (including A→B→A, reload, or an editor
 * remount) must enter a fresh visit, and a dismissed chooser retires its exact ticket. The
 * caller uses real EditorHandle facts, actual checked flush outcome, and an authoritative read
 * of the saved chapter. This does not write, load data, resolve a conflict or authorize discard.
 * Commit must be checked in the existing layout-effect handoff immediately before selection.
 */
export class ChapterNavigationGate {
  private current: ChapterNavigationVisit | null = null;
  private pending: Pending | null = null;

  enter(scope: ChapterNavigationScope, owner: object): ChapterNavigationVisit | null {
    if (!owner || typeof owner !== "object" || !validScope(scope)) return null;
    const visit = Object.freeze({ ...scope, owner });
    this.current = visit;
    this.pending = null;
    return visit;
  }

  leave(visit: ChapterNavigationVisit): boolean {
    if (this.current !== visit) return false;
    this.current = null;
    this.pending = null;
    return true;
  }

  cancel(ticket: ChapterNavigationTicket): boolean {
    if (this.pending?.ticket !== ticket || this.current !== ticket.visit) return false;
    // The caller may still receive a save result. It cannot commit this retired selection.
    this.pending = null;
    return true;
  }

  begin(
    visit: ChapterNavigationVisit, target: string, origin: ChapterNavigationSnapshot | null,
    chapterIds: readonly string[]
  ): ChapterNavigationBegin {
    if (this.current !== visit) return { state: "stale" };
    if (this.pending) return { state: "busy" };
    if (!sameOwner(visit, origin)) return { state: "origin-unavailable" };
    if (!presentOnce(target, chapterIds)) return { state: "target-unavailable" };
    if (target === visit.chapterId) return { state: "already-current" };
    if (origin.composing !== false || origin.held !== false) return { state: "editor-busy" };
    const ticket = Object.freeze({ visit, target, editGeneration: origin.editGeneration });
    this.pending = { ticket, phase: "flushing", saved: null };
    return { state: "flush", ticket };
  }

  private owned(ticket: ChapterNavigationTicket, phase: Pending["phase"]): Pending | null {
    const pending = this.pending;
    return this.current === ticket.visit && pending?.ticket === ticket && pending.phase === phase ? pending : null;
  }

  private refuse(state: ChapterNavigationRefusal): Refused {
    this.pending = null;
    return { state };
  }

  private usable(ticket: ChapterNavigationTicket, origin: ChapterNavigationSnapshot | null): origin is ChapterNavigationSnapshot {
    return sameOwner(ticket.visit, origin) && origin.editGeneration === ticket.editGeneration && saved(origin);
  }

  afterFlush(ticket: ChapterNavigationTicket, outcome: { kind: SaveKind } | null,
    origin: ChapterNavigationSnapshot | null): ChapterNavigationStep {
    const pending = this.owned(ticket, "flushing");
    if (!pending) return { state: "stale" };
    if (!sameOwner(ticket.visit, origin) || origin.editGeneration !== ticket.editGeneration) return this.refuse("stale");
    if (outcome?.kind !== "saved" || !saved(origin)) return this.refuse("save-not-confirmed");
    pending.saved = readbackOf(origin);
    pending.phase = "reading";
    return { state: "read" };
  }

  afterReadback(ticket: ChapterNavigationTicket, readback: ChapterNavigationReadback | null,
    origin: ChapterNavigationSnapshot | null): ChapterNavigationStep {
    const pending = this.owned(ticket, "reading");
    if (!pending) return { state: "stale" };
    if (!this.usable(ticket, origin) || !pending.saved || !sameReadback(pending.saved, readbackOf(origin))) {
      return this.refuse("stale");
    }
    if (!readback || !validReadback(readback) || !sameReadback(pending.saved, readback)) {
      return this.refuse("readback-mismatch");
    }
    pending.phase = "ready";
    return { state: "ready" };
  }

  commit(ticket: ChapterNavigationTicket, origin: ChapterNavigationSnapshot | null,
    chapterIds: readonly string[]): ChapterNavigationCommit {
    const pending = this.owned(ticket, "ready");
    if (!pending) return { state: "stale" };
    if (!this.usable(ticket, origin) || !pending.saved || !sameReadback(pending.saved, readbackOf(origin))) {
      return this.refuse("stale");
    }
    if (!presentOnce(ticket.target, chapterIds)) return this.refuse("target-unavailable");
    this.pending = null;
    return { state: "commit", target: ticket.target };
  }
}
