/**
 * Pure renderer ownership for conversation dialogs. No IPC, persistence, provider or authority
 * is granted here. The mounted owner must apply actions to its latest state, not a captured
 * snapshot, and replace its identity on every library/book/visit change (including A→B→A).
 */
export interface ConversationDraft {
  readonly input: string;
  readonly guidance: string;
}

interface RequestTicket {
  readonly owner: object;
  readonly bookId: string;
  readonly selectedThreadId: string | null;
}

export interface HistoryListTicket extends RequestTicket {
  readonly kind: "list";
}

export interface HistoryReadTicket extends RequestTicket {
  readonly kind: "read";
  readonly threadId: string;
}

export interface NewConversationTicket extends RequestTicket {
  readonly kind: "new";
}

type ListOutcome =
  | { readonly status: "loaded"; readonly threadIds: readonly string[] }
  | { readonly status: "unsupported" | "failed" };

type ReadOutcome =
  | { readonly status: "loaded"; readonly bookId: string; readonly threadId: string }
  | { readonly status: "unsupported" | "failed" };

export type ConversationHistory =
  | { readonly status: "closed" }
  | { readonly status: "loading"; readonly ticket: HistoryListTicket }
  | { readonly status: "unsupported" | "failed" }
  | {
      readonly status: "loaded";
      readonly threadIds: readonly string[];
      readonly read: HistoryReadTicket | null;
      readonly selection: HistoryReadTicket | null;
      readonly readError: "unsupported" | "failed" | null;
    };

export interface ConversationOwnership {
  readonly owner: object;
  readonly bookId: string;
  readonly selectedThreadId: string | null;
  readonly draft: ConversationDraft;
  readonly running: boolean;
  readonly history: ConversationHistory;
  readonly pendingNew: NewConversationTicket | null;
}

const closed = (): ConversationHistory => ({ status: "closed" });
const matches = (state: ConversationOwnership, ticket: RequestTicket): boolean =>
  state.owner === ticket.owner && state.bookId === ticket.bookId &&
  state.selectedThreadId === ticket.selectedThreadId;
const scope = (state: ConversationOwnership): RequestTicket => ({
  owner: state.owner,
  bookId: state.bookId,
  selectedThreadId: state.selectedThreadId
});

export function createConversationOwnership(owner: object, bookId: string,
  selectedThreadId: string | null, draft: ConversationDraft): ConversationOwnership {
  return { owner, bookId, selectedThreadId, draft: { ...draft }, running: false, history: closed(), pendingNew: null };
}

/** Any raw edit invalidates an outstanding destructive choice; whitespace is author input too. */
export function changeConversationDraft(state: ConversationOwnership, draft: ConversationDraft): ConversationOwnership {
  if (state.draft.input === draft.input && state.draft.guidance === draft.guidance) return state;
  return { ...state, draft: { ...draft }, pendingNew: null, history: closed() };
}

export function setConversationRunning(state: ConversationOwnership, running: boolean): ConversationOwnership {
  if (state.running === running) return state;
  return { ...state, running, history: closed(), pendingNew: null };
}

export function closeConversationHistory(state: ConversationOwnership): ConversationOwnership {
  return { ...state, history: closed() };
}

export function openConversationHistory(state: ConversationOwnership):
  { state: ConversationOwnership; ticket: HistoryListTicket } | null {
  if (state.running) return null;
  const ticket: HistoryListTicket = Object.freeze({ ...scope(state), kind: "list" });
  return { state: { ...state, pendingNew: null, history: { status: "loading", ticket } }, ticket };
}

/** The host adapter must distinguish an explicit unavailable/refused list from a real empty list. */
export function settleConversationList(state: ConversationOwnership, ticket: HistoryListTicket,
  outcome: ListOutcome): ConversationOwnership {
  if (state.running || state.history.status !== "loading" || state.history.ticket !== ticket || !matches(state, ticket)) return state;
  if (outcome.status !== "loaded") return { ...state, history: { status: outcome.status } };
  if (!Array.isArray(outcome.threadIds) || Array.from(outcome.threadIds).some((id) => typeof id !== "string" || !id.trim()) ||
      new Set(outcome.threadIds).size !== outcome.threadIds.length) {
    return { ...state, history: { status: "failed" } };
  }
  return { ...state, history: { status: "loaded", threadIds: [...outcome.threadIds], read: null, selection: null, readError: null } };
}

/** Only a row from the accepted list can start a read; each new read supersedes the previous one. */
export function beginConversationRead(state: ConversationOwnership, threadId: string):
  { state: ConversationOwnership; ticket: HistoryReadTicket } | null {
  if (state.running || state.history.status !== "loaded" || !state.history.threadIds.includes(threadId)) return null;
  const ticket: HistoryReadTicket = Object.freeze({ ...scope(state), kind: "read", threadId });
  return { state: { ...state, history: { ...state.history, read: ticket, selection: null, readError: null } }, ticket };
}

/**
 * A selected receipt admits only the exact current read. Apply the corresponding loaded payload
 * and focus handoff only on this receipt; a cancelled or stale response may never do either.
 * Switching to another conversation with unsent text requires a second explicit author choice.
 */
export function settleConversationRead(state: ConversationOwnership, ticket: HistoryReadTicket,
  outcome: ReadOutcome): { state: ConversationOwnership; selected: boolean; needsDraftChoice?: true } {
  if (state.running || state.history.status !== "loaded" || state.history.read !== ticket || !matches(state, ticket)) {
    return { state, selected: false };
  }
  if (outcome.status !== "loaded" || outcome.bookId !== ticket.bookId || outcome.threadId !== ticket.threadId) {
    const readError = outcome.status === "unsupported" ? "unsupported" : "failed";
    return { state: { ...state, history: { ...state.history, read: null, readError } }, selected: false };
  }
  if (state.selectedThreadId !== ticket.threadId && (state.draft.input !== "" || state.draft.guidance !== "")) {
    return { state: { ...state, history: { ...state.history, read: null, selection: ticket } }, selected: false, needsDraftChoice: true };
  }
  return { state: { ...state, selectedThreadId: ticket.threadId, history: closed(), pendingNew: null }, selected: true };
}

/** The mounted owner retains the exact checked read payload only until this choice settles. */
export function confirmConversationSwitch(state: ConversationOwnership, ticket: HistoryReadTicket,
  choice: unknown): { status: "stale" | "cancelled" | "selected" | "invalid-choice"; state: ConversationOwnership } {
  if (state.running || state.history.status !== "loaded" || state.history.selection !== ticket || !matches(state, ticket)) {
    return { status: "stale", state };
  }
  if (choice === "cancel") return { status: "cancelled", state: { ...state, history: { ...state.history, selection: null } } };
  if (choice !== "retain" && choice !== "discard") return { status: "invalid-choice", state };
  return { status: "selected", state: { ...state, selectedThreadId: ticket.threadId, history: closed(), pendingNew: null,
    draft: choice === "retain" ? { ...state.draft } : emptyDraft() } };
}

export type NewConversationRequest =
  | { status: "blocked" | "started"; state: ConversationOwnership }
  | { status: "confirm"; state: ConversationOwnership; ticket: NewConversationTicket };

const emptyDraft = (): ConversationDraft => ({ input: "", guidance: "" });
const startNew = (state: ConversationOwnership, draft: ConversationDraft): ConversationOwnership =>
  ({ ...state, selectedThreadId: null, draft, history: closed(), pendingNew: null });

/** An ordinary New conversation click may start immediately only when no unsent text exists. */
export function requestNewConversation(state: ConversationOwnership): NewConversationRequest {
  if (state.running) return { status: "blocked", state };
  if (state.draft.input === "" && state.draft.guidance === "") {
    return { status: "started", state: startNew(state, emptyDraft()) };
  }
  const ticket: NewConversationTicket = Object.freeze({ ...scope(state), kind: "new" });
  return { status: "confirm", state: { ...state, history: closed(), pendingNew: ticket }, ticket };
}

/** Explicitly keep the unsent draft in the new conversation, discard it, or cancel. */
export function confirmNewConversation(state: ConversationOwnership, ticket: NewConversationTicket,
  choice: unknown): { status: "stale" | "cancelled" | "started" | "invalid-choice"; state: ConversationOwnership } {
  if (state.running || state.pendingNew !== ticket || !matches(state, ticket)) return { status: "stale", state };
  if (choice === "cancel") return { status: "cancelled", state: { ...state, pendingNew: null } };
  if (choice !== "retain" && choice !== "discard") return { status: "invalid-choice", state };
  return { status: "started", state: startNew(state, choice === "retain" ? { ...state.draft } : emptyDraft()) };
}
