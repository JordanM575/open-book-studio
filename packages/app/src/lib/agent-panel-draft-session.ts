import type { AgentMode } from "@ai-book-studio/core/agent/messages";

/** A mounted Workspace owns this opaque route identity, never a provider or host permission. */
export interface AgentPanelScope {
  readonly route: object;
  readonly libraryId: string;
  readonly bookId: string;
  readonly chapterId: string | null;
  /** An explicit Open Conversation request gets a fresh route even for the same thread id. */
  readonly requestedThreadId: string | null;
}

/** Null selectedThreadId alone cannot distinguish an intentional new conversation from a failed read. */
export type AgentPanelSelection =
  | { readonly kind: "unresolved"; readonly intendedThreadId: string | null }
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "new" };

export interface AgentPanelDraft {
  readonly input: string;
  readonly guidance: string;
  readonly mode: AgentMode;
  readonly background: boolean;
  readonly selection: AgentPanelSelection;
}

export type AgentPanelRestore =
  | { readonly kind: "load-default" }
  | { readonly kind: "read-exact"; readonly threadId: string }
  | { readonly kind: "keep-new" }
  | { readonly kind: "choose-conversation" };

export interface AgentPanelTicket {
  readonly scope: AgentPanelScope;
}

interface StoredScope {
  readonly scope: AgentPanelScope;
  draft: AgentPanelDraft;
}

export type AgentPanelOpen =
  | { readonly status: "opened"; readonly ticket: AgentPanelTicket; readonly draft: AgentPanelDraft; readonly restore: AgentPanelRestore; readonly retained: boolean }
  | { readonly status: "capacity" | "unrecorded-draft" | "invalid-scope" };

export type AgentPanelRecord = "recorded" | "stale" | "invalid" | "capacity";

const DEFAULT_MODE: AgentMode = "discuss";
export const AGENT_PANEL_MAX_SCOPES = 256;
export const AGENT_PANEL_MAX_CODE_UNITS = 2_000_000;
/** Core Agent book, chapter and thread ids have a maximum of 200 characters. */
export const AGENT_PANEL_MAX_ID = 200;
/** An exact workspace-local library identity; preserve spaces, never truncate it. */
export const AGENT_PANEL_MAX_LIBRARY_ID = 4096;
const routeTokens = new WeakSet<object>();

/** The Workspace mints a payload-free route token, held stable across ordinary toggles. */
export function createAgentPanelRoute(): object {
  const route = Object.freeze({});
  routeTokens.add(route);
  return route;
}

/** Read only a known own enumerable data field; never invoke an accessor. */
function ownData(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) throw new Error("Invalid Agent panel snapshot.");
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
    throw new Error("Invalid Agent panel snapshot.");
  }
  return descriptor.value;
}

function isThreadId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= AGENT_PANEL_MAX_ID && value.trim() === value;
}

function snapshotScope(value: unknown): AgentPanelScope | null {
  const route = ownData(value, "route");
  const libraryId = ownData(value, "libraryId");
  const bookId = ownData(value, "bookId");
  const chapterId = ownData(value, "chapterId");
  const requestedThreadId = ownData(value, "requestedThreadId");
  if (typeof route !== "object" || route === null || !routeTokens.has(route) ||
      typeof libraryId !== "string" || libraryId.length === 0 || libraryId.length > AGENT_PANEL_MAX_LIBRARY_ID ||
      !isThreadId(bookId) || (chapterId !== null && !isThreadId(chapterId)) ||
      (requestedThreadId !== null && !isThreadId(requestedThreadId))) return null;
  return Object.freeze({ route, libraryId, bookId, chapterId, requestedThreadId });
}

function equalScope(a: AgentPanelScope, b: AgentPanelScope): boolean {
  return a.route === b.route && a.libraryId === b.libraryId && a.bookId === b.bookId &&
    a.chapterId === b.chapterId && a.requestedThreadId === b.requestedThreadId;
}

/** Detach and validate exactly the fields that will be measured and retained. */
function snapshotDraft(value: unknown): AgentPanelDraft | null {
  const input = ownData(value, "input");
  const guidance = ownData(value, "guidance");
  const mode = ownData(value, "mode");
  const background = ownData(value, "background");
  const rawSelection = ownData(value, "selection");
  const kind = ownData(rawSelection, "kind");
  if (typeof input !== "string" || typeof guidance !== "string" ||
      (mode !== "discuss" && mode !== "edit") || typeof background !== "boolean") return null;
  let selection: AgentPanelSelection;
  if (kind === "new") {
    selection = { kind };
  } else if (kind === "thread") {
    const threadId = ownData(rawSelection, "threadId");
    if (!isThreadId(threadId)) return null;
    selection = { kind, threadId };
  } else if (kind === "unresolved") {
    const intendedThreadId = ownData(rawSelection, "intendedThreadId");
    if (intendedThreadId !== null && !isThreadId(intendedThreadId)) return null;
    selection = { kind, intendedThreadId };
  } else return null;
  return Object.freeze({ input, guidance, mode, background, selection: Object.freeze(selection) });
}

function initialDraft(scope: AgentPanelScope): AgentPanelDraft {
  return Object.freeze({
    input: "", guidance: "", mode: DEFAULT_MODE, background: false,
    selection: Object.freeze({ kind: "unresolved" as const, intendedThreadId: scope.requestedThreadId })
  });
}

function textSize(draft: AgentPanelDraft): number {
  return draft.input.length + draft.guidance.length;
}

function pristine(draft: AgentPanelDraft): boolean {
  return textSize(draft) === 0 && draft.mode === DEFAULT_MODE && !draft.background &&
    draft.selection.kind === "unresolved" && draft.selection.intendedThreadId === null;
}

function restore(draft: AgentPanelDraft, retained: boolean): AgentPanelRestore {
  const selection = draft.selection;
  if (selection.kind === "new") return { kind: "keep-new" };
  if (selection.kind === "thread") return { kind: "read-exact", threadId: selection.threadId };
  if (selection.intendedThreadId !== null) return { kind: "read-exact", threadId: selection.intendedThreadId };
  // A retained author draft cannot acquire a different default thread behind the author's back.
  if (retained && (draft.input !== "" || draft.guidance !== "" || draft.mode !== DEFAULT_MODE || draft.background)) {
    return { kind: "choose-conversation" };
  }
  return { kind: "load-default" };
}

/**
 * Volatile session owner above the toggled Agent panel. It has no IPC, provider, persistence,
 * host admission or send capability. The Workspace supplies a stable route while toggling, a new
 * token from createAgentPanelRoute for an explicit external conversation request, and actual library/book/chapter
 * identity. Ordinary Back/unmount and durable draft recovery are separately owned.
 *
 * The mounted panel records the latest raw draft synchronously after its existing checked
 * conversation transitions, including an explicit #384 Keep/Discard/New or checked thread read.
 * A stored thread may only become sendable after the exact book/thread read is confirmed; a
 * failed/mismatched read keeps the draft unresolved, never falls back to the newest thread.
 * "choose-conversation" requires the existing explicit New/history choice before sending.
 * "keep-new" deliberately skips the default history lookup. This cache never authorizes a send,
 * adopts an unknown thread, stores a model/credential, or infers the state of a running turn.
 * A recorded explicit discard replaces the previous raw text; no historical copy is retained.
 * Capacity never truncates a draft or evicts non-pristine context. The mounted caller must retain
 * its current panel and explain a blocked close/scope change until the exact draft is recorded
 * or the author explicitly resolves it. Existing Back/exit ownership is not changed.
 */
export class AgentPanelDraftSession {
  private readonly entries = new Map<object, StoredScope[]>();
  private current: { ticket: AgentPanelTicket; entry: StoredScope; blocked: boolean } | null = null;
  private scopeCount = 0;
  private codeUnits = 0;
  private inspecting = false;
  private interrupted = false;

  constructor(private readonly maxScopes = AGENT_PANEL_MAX_SCOPES, private readonly maxCodeUnits = AGENT_PANEL_MAX_CODE_UNITS) {
    if (!Number.isSafeInteger(maxScopes) || maxScopes <= 0 || maxScopes > AGENT_PANEL_MAX_SCOPES ||
        !Number.isSafeInteger(maxCodeUnits) || maxCodeUnits <= 0 || maxCodeUnits > AGENT_PANEL_MAX_CODE_UNITS) {
      throw new Error("Invalid Agent panel session capacity.");
    }
  }

  /** Proxy descriptor traps can run code. Retire the inspection rather than permit reentrant writes. */
  private canMutate(): boolean {
    if (!this.inspecting) return true;
    this.interrupted = true;
    return false;
  }

  private inspect<T>(read: () => T | null): T | null {
    this.inspecting = true;
    this.interrupted = false;
    try {
      const detached = read();
      return this.interrupted ? null : detached;
    } catch {
      return null;
    } finally {
      this.inspecting = false;
      this.interrupted = false;
    }
  }

  private prunePristine(): void {
    for (const [route, group] of this.entries) {
      const kept = group.filter((entry) => entry === this.current?.entry || !pristine(entry.draft));
      this.scopeCount -= group.length - kept.length;
      if (kept.length === 0) this.entries.delete(route);
      else if (kept.length !== group.length) this.entries.set(route, kept);
    }
  }

  open(value: AgentPanelScope): AgentPanelOpen {
    if (!this.canMutate()) return { status: "invalid-scope" };
    if (this.current?.blocked) return { status: "unrecorded-draft" };
    const scope = this.inspect(() => snapshotScope(value));
    if (!scope) return { status: "invalid-scope" };
    let group = this.entries.get(scope.route);
    let entry = group?.find((item) => equalScope(item.scope, scope));
    const retained = entry !== undefined;
    if (!entry) {
      if (this.scopeCount >= this.maxScopes) this.prunePristine();
      if (this.scopeCount >= this.maxScopes) return { status: "capacity" };
      group = this.entries.get(scope.route);
      if (!group) {
        group = [];
        this.entries.set(scope.route, group);
      }
      entry = { scope, draft: initialDraft(scope) };
      group.push(entry);
      this.scopeCount += 1;
    }
    const ticket = Object.freeze({ scope: entry.scope });
    this.current = { ticket, entry, blocked: false };
    const draft = entry.draft;
    return { status: "opened", ticket, draft, restore: restore(draft, retained), retained };
  }

  /** A closed or superseded mount cannot publish even if the route returns A→B→A. */
  record(ticket: AgentPanelTicket, value: AgentPanelDraft): AgentPanelRecord {
    if (!this.canMutate()) return "invalid";
    const current = this.current;
    if (!current || current.ticket !== ticket) return "stale";
    const draft = this.inspect(() => snapshotDraft(value));
    if (!draft) {
      current.blocked = true;
      return "invalid";
    }
    const size = this.codeUnits - textSize(current.entry.draft) + textSize(draft);
    if (size > this.maxCodeUnits) {
      current.blocked = true;
      return "capacity";
    }
    current.entry.draft = draft;
    this.codeUnits = size;
    current.blocked = false;
    return "recorded";
  }

  /** A caller cannot close the sole mount while the cache has refused its latest raw draft. */
  close(ticket: AgentPanelTicket): boolean {
    if (!this.canMutate() || this.current?.ticket !== ticket || this.current.blocked) return false;
    this.current = null;
    return true;
  }

  /**
   * Separate explicit leave/discard choice from the ordinary Close path. The mounted owner must
   * first show what will be lost and obtain the author's affirmative choice; this method is not
   * a confirmation UI. It deliberately permits resolution when a latest draft exceeded capacity.
   */
  discardSession(ticket: AgentPanelTicket, choice: unknown): boolean {
    if (!this.canMutate()) return false;
    const current = this.current;
    if (!current || current.ticket !== ticket || choice !== "discard-panel-draft-and-context") return false;
    const group = this.entries.get(current.entry.scope.route);
    if (!group || !group.includes(current.entry)) return false;
    const remaining = group.filter((entry) => entry !== current.entry);
    if (remaining.length === 0) this.entries.delete(current.entry.scope.route);
    else this.entries.set(current.entry.scope.route, remaining);
    this.scopeCount -= 1;
    this.codeUnits -= textSize(current.entry.draft);
    this.current = null;
    return true;
  }

  /** Checks mount ownership only. It is not conversation, turn or provider authority. */
  isCurrent(ticket: AgentPanelTicket): boolean {
    return this.current?.ticket === ticket;
  }
}
