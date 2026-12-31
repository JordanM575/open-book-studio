import { describe, expect, test } from "bun:test";
import {
  enterWorkspaceFocus, exitWorkspaceFocus, FOCUS_OWNER_KEYS, normalWorkspaceFocus, observeWorkspaceFocus,
  type FocusEditorScope, type FocusFacts, type FocusOwnerState, type FocusSaveState
} from "@ai-book-studio/app/lib/workspace-focus";

const owner = {};
const scope: FocusEditorScope = {
  libraryId: "synthetic-library", bookId: "synthetic-book", chapterId: "synthetic-chapter",
  viewGeneration: "visit-one", editorOwner: owner
};
const idleOwners = {
  chat: "idle-retained", ambient: "idle-retained", handsFree: "absent",
  editorVoice: "absent", structure: "absent", modal: "absent"
} as const;

function facts(save: FocusSaveState = "saved"): FocusFacts {
  return {
    editor: { scope, mounted: true, composing: false, held: false, save },
    safety: "clear", owners: idleOwners
  };
}

describe("workspace Focus presentation gate (pure, no editor or host)", () => {
  test("an explicit current visit can focus the same saved, dirty or saving editor while preserving safety", () => {
    for (const save of ["saved", "dirty", "saving"] as const) {
      const result = enterWorkspaceFocus(scope, facts(save));
      expect(result).toMatchObject({
        refusal: null, hideOptionalChrome: true, showExit: true, keepEditorMounted: true,
        keepSaveAndSafetyVisible: true, neverHideActiveStop: true
      });
      if (result.state.kind !== "focused") throw new Error("missing focus visit");
      expect(result.state.scope.editorOwner).toBe(owner);
      expect(result.state.scope).not.toBe(scope);
      expect(observeWorkspaceFocus(result.state, facts(save)).state).toBe(result.state);
    }
  });

  test("an active, unconfirmed or unknown owner never grants hidden optional chrome", () => {
    for (const key of FOCUS_OWNER_KEYS) {
      for (const state of ["active", "unconfirmed", "unknown"] as FocusOwnerState[]) {
        const current = facts();
        const denied = enterWorkspaceFocus(scope, { ...current, owners: { ...current.owners, [key]: state } });
        expect(denied.state).toBe(normalWorkspaceFocus());
        expect(denied.hideOptionalChrome).toBe(false);
        expect(denied.neverHideActiveStop).toBe(true);
        expect(denied.refusal).toBe(state === "active" ? "owner-active" : state === "unconfirmed" ? "owner-unconfirmed" : "owner-unknown");
      }
    }
  });

  test("composition, structural hold and required or unknown safety stay in the ordinary presentation", () => {
    const current = facts();
    if (!current.editor) throw new Error("fixture editor absent");
    expect(enterWorkspaceFocus(scope, { ...current, editor: null }).refusal).toBe("editor-unavailable");
    expect(enterWorkspaceFocus(scope, { ...current, editor: { ...current.editor, mounted: false } }).refusal).toBe("editor-unavailable");
    expect(enterWorkspaceFocus(scope, { ...current, editor: { ...current.editor, composing: true } }).refusal).toBe("editor-busy");
    expect(enterWorkspaceFocus(scope, { ...current, editor: { ...current.editor, held: true } }).refusal).toBe("editor-busy");
    for (const save of ["conflict", "error", "unknown"] as const) {
      expect(enterWorkspaceFocus(scope, facts(save)).refusal).toBe("safety-required");
    }
    for (const safety of ["required", "unknown"] as const) {
      expect(enterWorkspaceFocus(scope, { ...facts("dirty"), safety }).refusal).toBe("safety-required");
    }
  });

  test("a changed scope, owner or view generation refuses an old entry, including A-to-B-to-A", () => {
    const current = facts();
    if (!current.editor) throw new Error("fixture editor absent");
    const changed = [
      { ...scope, libraryId: "other-library" }, { ...scope, bookId: "other-book" },
      { ...scope, chapterId: "other-chapter" }, { ...scope, viewGeneration: "visit-two" },
      { ...scope, editorOwner: {} }
    ];
    for (const next of changed) {
      const result = enterWorkspaceFocus(scope, { ...current, editor: { ...current.editor, scope: next } });
      expect(result.refusal).toBe("editor-changed");
      expect(result.hideOptionalChrome).toBe(false);
    }
  });

  test("unsafe or changed facts synchronously restore ordinary presentation and do not auto-reenter", () => {
    const entered = enterWorkspaceFocus(scope, facts()).state;
    const current = facts();
    if (!current.editor) throw new Error("fixture editor absent");
    const blocked = [
      { ...current, safety: "required" as const },
      { ...current, owners: { ...current.owners, handsFree: "unconfirmed" as const } },
      { ...current, editor: { ...current.editor, scope: { ...scope, editorOwner: {} } } }
    ];
    for (const next of blocked) {
      const result = observeWorkspaceFocus(entered, next);
      expect(result).toMatchObject({ hideOptionalChrome: false, showExit: false, keepSaveAndSafetyVisible: true, neverHideActiveStop: true });
      expect(result.state).toBe(normalWorkspaceFocus());
      expect(observeWorkspaceFocus(result.state, facts()).state).toBe(normalWorkspaceFocus());
    }
  });

  test("malformed or missing adapter facts never qualify hidden chrome", () => {
    const current = facts();
    if (!current.editor) throw new Error("fixture editor absent");
    const malformed = [
      { ...current, editor: { ...current.editor, mounted: undefined } },
      { ...current, editor: { ...current.editor, composing: undefined } },
      { ...current, editor: { ...current.editor, held: null } },
      { ...current, editor: { ...current.editor, scope: undefined } },
      { ...current, safety: undefined },
      { ...current, owners: undefined },
      { ...current, owners: null },
      { ...current, owners: { ...current.owners, editorVoice: undefined } }
    ];
    const entered = enterWorkspaceFocus(scope, current).state;
    for (const candidate of malformed) {
      const observed = candidate as unknown as FocusFacts;
      expect(enterWorkspaceFocus(scope, observed).hideOptionalChrome).toBe(false);
      expect(observeWorkspaceFocus(entered, observed).state).toBe(normalWorkspaceFocus());
    }
    const invalidScopes = [
      { ...scope, libraryId: "" }, { ...scope, bookId: " " }, { ...scope, chapterId: "" },
      { ...scope, viewGeneration: "" }, { ...scope, editorOwner: null }
    ];
    for (const candidate of invalidScopes) {
      const badScope = candidate as unknown as FocusEditorScope;
      const observed = { ...current, editor: { ...current.editor, scope: badScope } };
      expect(enterWorkspaceFocus(badScope, observed).hideOptionalChrome).toBe(false);
      expect(enterWorkspaceFocus(badScope, current).hideOptionalChrome).toBe(false);
    }
    const extra = { ...scope, body: "Synthetic private draft content must not enter the presentation state." };
    const result = enterWorkspaceFocus(extra, current);
    if (result.state.kind !== "focused") throw new Error("valid scope was refused");
    expect(Object.prototype.hasOwnProperty.call(result.state.scope, "body")).toBe(false);
  });

  test("a stale Exit cannot close a later explicit visit; captured scope is not mutable", () => {
    const captured = { ...scope };
    const first = enterWorkspaceFocus(captured, facts()).state;
    if (first.kind !== "focused") throw new Error("first focus absent");
    captured.chapterId = "mutated";
    expect(first.scope.chapterId).toBe(scope.chapterId);
    expect(exitWorkspaceFocus(first, first.visit)).toBe(normalWorkspaceFocus());
    const second = enterWorkspaceFocus(scope, facts()).state;
    if (second.kind !== "focused") throw new Error("second focus absent");
    expect(second.visit).not.toBe(first.visit);
    expect(exitWorkspaceFocus(second, first.visit)).toBe(second);
    expect(exitWorkspaceFocus(second, second.visit)).toBe(normalWorkspaceFocus());
  });
});
