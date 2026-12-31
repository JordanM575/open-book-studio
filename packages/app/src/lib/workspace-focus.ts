/**
 * JMC-243: a pure presentation gate, not a reader, editor, host or navigation owner.
 * The future workspace adapter must supply fresh facts from the actual mounted owners.
 * Absence is positive evidence, never a default for an unqualified owner.
 */
export type FocusOwnerState = "absent" | "idle-retained" | "active" | "unconfirmed" | "unknown";
export type FocusSaveState = "saved" | "dirty" | "saving" | "conflict" | "error" | "unknown";
export type FocusSafety = "clear" | "required" | "unknown";

export const FOCUS_OWNER_KEYS = Object.freeze(["chat", "ambient", "handsFree", "editorVoice", "structure", "modal"] as const);
export type FocusOwnerKey = typeof FOCUS_OWNER_KEYS[number];

export interface FocusEditorScope {
  readonly libraryId: string;
  readonly bookId: string;
  readonly chapterId: string;
  readonly viewGeneration: string;
  /** The exact mounted editor owner, not a reusable renderer ID. */
  readonly editorOwner: object;
}

export interface FocusEditorFacts {
  readonly scope: FocusEditorScope;
  readonly mounted: boolean;
  readonly composing: boolean;
  readonly held: boolean;
  readonly save: FocusSaveState;
}

export interface FocusFacts {
  readonly editor: FocusEditorFacts | null;
  /** Existing conflict, recovery, retained draft, refusal or other safety presentation. */
  readonly safety: FocusSafety;
  /** idle-retained means the owning controller/draft remains available while chrome is hidden. */
  readonly owners: Readonly<Record<FocusOwnerKey, FocusOwnerState>>;
}

export type FocusRefusal = "editor-unavailable" | "editor-changed" | "editor-busy" |
  "safety-required" | "owner-active" | "owner-unconfirmed" | "owner-unknown";

export type WorkspaceFocus = Readonly<{ kind: "normal" }> |
  Readonly<{ kind: "focused"; scope: Readonly<FocusEditorScope>; visit: object }>;

export interface FocusPresentation {
  /** Commit this returned state on each real observation, before any later observation can reenter. */
  readonly state: WorkspaceFocus;
  readonly refusal: FocusRefusal | null;
  /** Presentation only. This must not unmount or replace the owning editor or agent/controller. */
  readonly hideOptionalChrome: boolean;
  readonly showExit: boolean;
  readonly keepEditorMounted: true;
  readonly keepSaveAndSafetyVisible: true;
  readonly neverHideActiveStop: true;
}

const NORMAL: WorkspaceFocus = Object.freeze({ kind: "normal" });

function validScope(scope: FocusEditorScope | null | undefined): scope is FocusEditorScope {
  return !!scope && typeof scope === "object" && typeof scope.editorOwner === "object" && scope.editorOwner !== null &&
    [scope.libraryId, scope.bookId, scope.chapterId, scope.viewGeneration].every((value) =>
      typeof value === "string" && value.trim().length > 0
    );
}

function sameScope(a: FocusEditorScope, b: FocusEditorScope): boolean {
  return a.editorOwner === b.editorOwner && a.libraryId === b.libraryId && a.bookId === b.bookId &&
    a.chapterId === b.chapterId && a.viewGeneration === b.viewGeneration;
}

function refusalFor(expected: FocusEditorScope, facts: FocusFacts): FocusRefusal | null {
  const editor = facts?.editor;
  if (!editor || editor.mounted !== true || !validScope(editor.scope)) return "editor-unavailable";
  if (!validScope(expected) || !sameScope(expected, editor.scope)) return "editor-changed";
  if (editor.composing !== false || editor.held !== false) return "editor-busy";
  // Normal dirty/saving are permitted only with the same mounted buffer and its truthful status.
  // Conflict, error, unknown or any existing safety demand must remain in the ordinary layout.
  if (facts.safety !== "clear" || !["saved", "dirty", "saving"].includes(editor.save)) return "safety-required";
  for (const name of FOCUS_OWNER_KEYS) {
    const owner = facts.owners?.[name];
    if (owner === "active") return "owner-active";
    if (owner === "unconfirmed") return "owner-unconfirmed";
    if (owner !== "absent" && owner !== "idle-retained") return "owner-unknown";
  }
  return null;
}

function presentation(state: WorkspaceFocus, refusal: FocusRefusal | null): FocusPresentation {
  const focused = state.kind === "focused";
  return Object.freeze({
    state, refusal, hideOptionalChrome: focused, showExit: focused,
    keepEditorMounted: true, keepSaveAndSafetyVisible: true, neverHideActiveStop: true
  });
}

export function normalWorkspaceFocus(): WorkspaceFocus {
  return NORMAL;
}

/** Only an explicit toolbar/More intent bound to the currently displayed editor may enter. */
export function enterWorkspaceFocus(captured: FocusEditorScope, facts: FocusFacts): FocusPresentation {
  const reason = refusalFor(captured, facts);
  if (reason) return presentation(NORMAL, reason);
  // Copy the scope, not the text or any editor state. The visit identity stays exact.
  const scope = Object.freeze({
    libraryId: captured.libraryId, bookId: captured.bookId, chapterId: captured.chapterId,
    viewGeneration: captured.viewGeneration, editorOwner: captured.editorOwner
  });
  return presentation(Object.freeze({ kind: "focused", scope, visit: Object.freeze({}) }), null);
}

/** Any unsafe or uncertain current observation immediately restores the ordinary presentation. */
export function observeWorkspaceFocus(state: WorkspaceFocus, facts: FocusFacts): FocusPresentation {
  if (state.kind === "normal") return presentation(NORMAL, null);
  const reason = refusalFor(state.scope, facts);
  return reason ? presentation(NORMAL, reason) : presentation(state, null);
}

/** Exit belongs to its exact focus visit; an old delayed callback cannot close a later visit. */
export function exitWorkspaceFocus(state: WorkspaceFocus, visit: object): WorkspaceFocus {
  return state.kind === "focused" && state.visit === visit ? NORMAL : state;
}
