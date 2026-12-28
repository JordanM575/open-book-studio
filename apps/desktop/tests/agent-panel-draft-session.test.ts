import { describe, expect, test } from "bun:test";
import {
  AgentPanelDraftSession, createAgentPanelRoute, AGENT_PANEL_MAX_SCOPES, AGENT_PANEL_MAX_CODE_UNITS,
  AGENT_PANEL_MAX_ID, AGENT_PANEL_MAX_LIBRARY_ID,
  type AgentPanelDraft, type AgentPanelScope
} from "@ai-book-studio/app/lib/agent-panel-draft-session";

const routeA = createAgentPanelRoute();
const routeB = createAgentPanelRoute();
const scope: AgentPanelScope = {
  route: routeA, libraryId: "synthetic-library-a", bookId: "book_a",
  chapterId: "chapter_a", requestedThreadId: null
};
const empty: AgentPanelDraft = {
  input: "", guidance: "", mode: "discuss", background: false,
  selection: { kind: "unresolved", intendedThreadId: null }
};
const typed: AgentPanelDraft = {
  input: "  Synthetic words.\nSecond line.  ", guidance: " \nExact guidance. ",
  mode: "edit", background: true, selection: { kind: "thread", threadId: "thread_a" }
};

function opened(owner: AgentPanelDraftSession, next: AgentPanelScope = scope) {
  const result = owner.open(next);
  if (result.status !== "opened") throw new Error("Expected an accepted synthetic panel mount.");
  return result;
}

describe("volatile Agent panel draft session", () => {
  test("ordinary close and reopen keeps exact raw input, guidance, mode and background and rereads only the selected thread", () => {
    const owner = new AgentPanelDraftSession();
    const first = opened(owner);
    expect(first.retained).toBe(false);
    expect(first.restore).toEqual({ kind: "load-default" });
    expect(owner.record(first.ticket, typed)).toBe("recorded");
    expect(owner.close(first.ticket)).toBe(true);
    expect(owner.isCurrent(first.ticket)).toBe(false);

    const next = opened(owner);
    expect(next.retained).toBe(true);
    expect(next.ticket).not.toBe(first.ticket);
    expect(next.draft).toEqual(typed);
    expect(next.restore).toEqual({ kind: "read-exact", threadId: "thread_a" });
    expect(owner.record(first.ticket, empty)).toBe("stale");
    expect(owner.close(first.ticket)).toBe(false);
    expect(owner.isCurrent(next.ticket)).toBe(true);
  });

  test("an intentional new conversation never reloads the newest saved thread, even with no remaining words", () => {
    const owner = new AgentPanelDraftSession();
    const first = opened(owner);
    const fresh = { ...typed, selection: { kind: "new" as const } };
    expect(owner.record(first.ticket, fresh)).toBe("recorded");
    expect(owner.close(first.ticket)).toBe(true);
    const second = opened(owner);
    expect(second.restore).toEqual({ kind: "keep-new" });
    expect(second.draft).toEqual(fresh);

    // The mounted #384 owner has already received an explicit discard choice. Record the exact
    // post-choice state rather than retaining an old draft or silently selecting another thread.
    const discarded = { ...empty, selection: { kind: "new" as const } };
    expect(owner.record(second.ticket, discarded)).toBe("recorded");
    expect(owner.close(second.ticket)).toBe(true);
    const third = opened(owner);
    expect(third.draft).toEqual(discarded);
    expect(third.restore).toEqual({ kind: "keep-new" });
    expect(owner.record(first.ticket, fresh)).toBe("stale");
  });

  test("an unresolved author draft never inherits a different default conversation", () => {
    for (const change of [{ input: " " }, { guidance: "\n" }, { mode: "edit" as const }, { background: true }]) {
      const owner = new AgentPanelDraftSession();
      const first = opened(owner);
      expect(owner.record(first.ticket, { ...empty, ...change })).toBe("recorded");
      expect(owner.close(first.ticket)).toBe(true);
      const next = opened(owner);
      expect(next.restore).toEqual({ kind: "choose-conversation" });
      expect(next.draft).toEqual({ ...empty, ...change });
    }
    const owner = new AgentPanelDraftSession();
    const first = opened(owner);
    const refused = { ...typed, selection: { kind: "unresolved" as const, intendedThreadId: "thread_a" } };
    expect(owner.record(first.ticket, refused)).toBe("recorded");
    expect(owner.close(first.ticket)).toBe(true);
    const retry = opened(owner);
    expect(retry.restore).toEqual({ kind: "read-exact", threadId: "thread_a" });
    expect(retry.draft).toEqual(refused);
    // The caller must still obtain a fresh matching checked read. The cache does not settle it.
    expect(retry.draft.selection.kind).toBe("unresolved");
  });

  test("a real explicit requested thread is distinct from a fresh ordinary mount and from another request for the same id", () => {
    const owner = new AgentPanelDraftSession();
    const ordinary = opened(owner);
    expect(owner.record(ordinary.ticket, typed)).toBe("recorded");
    const request = { ...scope, route: routeB, requestedThreadId: "thread_a" };
    const explicit = opened(owner, request);
    expect(explicit.restore).toEqual({ kind: "read-exact", threadId: "thread_a" });
    expect(explicit.draft.input).toBe("");
    expect(owner.record(explicit.ticket, { ...typed, input: "Explicit visit words" })).toBe("recorded");
    expect(owner.close(explicit.ticket)).toBe(true);
    const sameRequest = opened(owner, request);
    expect(sameRequest.draft.input).toBe("Explicit visit words");
    const newerRequest = opened(owner, { ...request, route: createAgentPanelRoute() });
    expect(newerRequest.restore).toEqual({ kind: "read-exact", threadId: "thread_a" });
    expect(newerRequest.draft.input).toBe("");
    expect(owner.record(sameRequest.ticket, typed)).toBe("stale");
    const returned = opened(owner);
    expect(returned.draft).toEqual(typed);
  });

  test("book, library and chapter are exact; an A to B to A return restores only A's saved state", () => {
    const owner = new AgentPanelDraftSession();
    const a = opened(owner);
    expect(owner.record(a.ticket, typed)).toBe("recorded");
    for (const nextScope of [
      { ...scope, bookId: "book_b" },
      { ...scope, libraryId: "synthetic-library-b" },
      { ...scope, chapterId: "chapter_b" },
      { ...scope, chapterId: null }
    ]) {
      const other = opened(owner, nextScope);
      expect(other.draft).toEqual(empty);
      expect(other.restore).toEqual({ kind: "load-default" });
      expect(owner.record(other.ticket, { ...empty, input: nextScope.bookId + nextScope.libraryId + nextScope.chapterId })).toBe("recorded");
      expect(owner.record(a.ticket, empty)).toBe("stale");
      const returned = opened(owner);
      expect(returned.draft).toEqual(typed);
      expect(returned.restore).toEqual({ kind: "read-exact", threadId: "thread_a" });
      expect(owner.close(a.ticket)).toBe(false);
    }
  });

  test("returned snapshots are immutable, and foreign or forged tickets cannot write", () => {
    const owner = new AgentPanelDraftSession();
    const first = opened(owner);
    expect(owner.record(first.ticket, typed)).toBe("recorded");
    const second = opened(owner);
    expect(Object.isFrozen(second.ticket)).toBe(true);
    expect(Object.isFrozen(second.ticket.scope)).toBe(true);
    expect(Object.isFrozen(second.draft)).toBe(true);
    expect(Object.isFrozen(second.draft.selection)).toBe(true);
    expect(Reflect.set(second.draft, "input", "wrong")).toBe(false);
    expect(Reflect.set(second.draft.selection, "threadId", "wrong")).toBe(false);
    expect(owner.record({ ...second.ticket }, empty)).toBe("stale");
    const another = new AgentPanelDraftSession();
    const foreign = opened(another);
    expect(owner.record(foreign.ticket, empty)).toBe("stale");
    expect(owner.close(foreign.ticket)).toBe(false);
    expect(opened(owner).draft).toEqual(typed);
  });

  test("capacity does not truncate or evict retained author context, and rejected latest words block close", () => {
    const owner = new AgentPanelDraftSession(2, 12);
    const a = opened(owner);
    const firstDraft = { ...empty, input: "12345", selection: { kind: "new" as const } };
    expect(owner.record(a.ticket, firstDraft)).toBe("recorded");
    const bScope = { ...scope, chapterId: "chapter_b" };
    const b = opened(owner, bScope);
    expect(owner.record(b.ticket, { ...empty, input: "1234567" })).toBe("recorded");
    expect(owner.record(b.ticket, { ...empty, input: "12345678" })).toBe("capacity");
    expect(owner.close(b.ticket)).toBe(false);
    expect(owner.open(scope)).toEqual({ status: "unrecorded-draft" });
    expect(owner.isCurrent(b.ticket)).toBe(true);
    expect(owner.record(a.ticket, empty)).toBe("stale");

    // Only a new exact snapshot from the still-mounted author can resolve the refusal.
    expect(owner.record(b.ticket, { ...empty, input: "1234567" })).toBe("recorded");
    expect(owner.close(b.ticket)).toBe(true);
    expect(owner.open({ ...scope, chapterId: "chapter_c" })).toEqual({ status: "capacity" });
    expect(opened(owner).draft).toEqual(firstDraft);
    expect(opened(owner, bScope).draft.input).toBe("1234567");
  });

  test("only pristine empty unresolved context is pruned; explicit discard releases raw text but preserves intended selection", () => {
    const owner = new AgentPanelDraftSession(2, 10);
    const one = opened(owner);
    expect(owner.close(one.ticket)).toBe(true);
    const two = opened(owner, { ...scope, chapterId: "chapter_b" });
    expect(owner.record(two.ticket, { ...empty, input: "0123456789", selection: { kind: "new" } })).toBe("recorded");
    expect(owner.close(two.ticket)).toBe(true);
    const three = opened(owner, { ...scope, chapterId: "chapter_c" });
    expect(three.retained).toBe(false);
    expect(owner.close(three.ticket)).toBe(true);
    const second = opened(owner, { ...scope, chapterId: "chapter_b" });
    expect(second.draft.input).toBe("0123456789");
    const discarded = { ...empty, selection: { kind: "new" as const } };
    expect(owner.record(second.ticket, discarded)).toBe("recorded");
    expect(owner.close(second.ticket)).toBe(true);
    const reopened = opened(owner, { ...scope, chapterId: "chapter_b" });
    expect(reopened.draft).toEqual(discarded);
    expect(reopened.restore).toEqual({ kind: "keep-new" });
  });

  test("an explicit author discard can leave a refused mount and release a full session without adopting a stale choice", () => {
    const owner = new AgentPanelDraftSession(1, 3);
    const first = opened(owner);
    expect(owner.record(first.ticket, { ...empty, input: "abc", selection: { kind: "new" } })).toBe("recorded");
    const current = opened(owner);
    expect(owner.record(current.ticket, { ...empty, input: "abcd", selection: { kind: "new" } })).toBe("capacity");
    expect(owner.close(current.ticket)).toBe(false);
    expect(owner.discardSession(first.ticket, "discard-panel-draft-and-context")).toBe(false);
    expect(owner.discardSession(current.ticket, "cancel")).toBe(false);
    expect(owner.discardSession(current.ticket, undefined)).toBe(false);
    expect(owner.isCurrent(current.ticket)).toBe(true);
    expect(owner.discardSession(current.ticket, "discard-panel-draft-and-context")).toBe(true);
    expect(owner.isCurrent(current.ticket)).toBe(false);
    const other = opened(owner, { ...scope, chapterId: "chapter_b" });
    expect(other.retained).toBe(false);
    expect(other.draft).toEqual(empty);
    expect(other.restore).toEqual({ kind: "load-default" });
    expect(owner.record(current.ticket, typed)).toBe("stale");
  });

  test("scope and selected identities are bounded without normalizing an exact library identity", () => {
    const owner = new AgentPanelDraftSession();
    const mount = opened(owner);
    expect(owner.record(mount.ticket, typed)).toBe("recorded");
    for (const malformed of [
      { ...scope, bookId: "b".repeat(AGENT_PANEL_MAX_ID + 1) },
      { ...scope, chapterId: "c".repeat(AGENT_PANEL_MAX_ID + 1) },
      { ...scope, requestedThreadId: "t".repeat(AGENT_PANEL_MAX_ID + 1) },
      { ...scope, libraryId: "l".repeat(AGENT_PANEL_MAX_LIBRARY_ID + 1) },
      { ...scope, route: {} }
    ]) {
      expect(owner.open(malformed)).toEqual({ status: "invalid-scope" });
      expect(owner.isCurrent(mount.ticket)).toBe(true);
    }
    expect(owner.record(mount.ticket, { ...typed, selection: {
      kind: "thread", threadId: "t".repeat(AGENT_PANEL_MAX_ID + 1)
    } })).toBe("invalid");
    expect(owner.close(mount.ticket)).toBe(false);
    expect(owner.record(mount.ticket, { ...typed, selection: {
      kind: "unresolved", intendedThreadId: "t".repeat(AGENT_PANEL_MAX_ID + 1)
    } })).toBe("invalid");
    expect(owner.record(mount.ticket, typed)).toBe("recorded");
    expect(owner.close(mount.ticket)).toBe(true);
    const libraryId = " " + "l".repeat(AGENT_PANEL_MAX_LIBRARY_ID - 2) + " ";
    const exact = opened(owner, { ...scope, libraryId, bookId: "b".repeat(AGENT_PANEL_MAX_ID) });
    expect(exact.ticket.scope.libraryId).toBe(libraryId);
    expect(exact.ticket.scope.bookId).toBe("b".repeat(AGENT_PANEL_MAX_ID));
    expect(Object.isFrozen(exact.ticket.scope.route)).toBe(true);
  });

  test("getters are never invoked and a detached data descriptor is captured and measured once", () => {
    const owner = new AgentPanelDraftSession(2, 4);
    const mount = opened(owner);
    const original = { ...empty, input: "abc" };
    expect(owner.record(mount.ticket, original)).toBe("recorded");
    let getterCalls = 0;
    const accessor = Object.defineProperty({ ...original }, "input", {
      enumerable: true, get() { getterCalls += 1; return "oversize"; }
    });
    expect(owner.record(mount.ticket, accessor)).toBe("invalid");
    expect(getterCalls).toBe(0);
    expect(owner.close(mount.ticket)).toBe(false);
    expect(owner.record(mount.ticket, original)).toBe("recorded");
    const scopeAccessor = Object.defineProperty({ ...scope }, "chapterId", {
      enumerable: true, get() { getterCalls += 1; return "chapter_b"; }
    });
    expect(owner.open(scopeAccessor)).toEqual({ status: "invalid-scope" });
    expect(getterCalls).toBe(0);
    expect(owner.isCurrent(mount.ticket)).toBe(true);
    let inputReads = 0;
    const changing = new Proxy({ ...original }, {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (key !== "input" || !descriptor) return descriptor;
        inputReads += 1;
        return { ...descriptor, value: inputReads === 1 ? "abcd" : "x".repeat(100) };
      }
    });
    expect(owner.record(mount.ticket, changing)).toBe("recorded");
    expect(inputReads).toBe(1);
    expect(owner.close(mount.ticket)).toBe(true);
    expect(opened(owner).draft.input).toBe("abcd");
  });

  test("throwing or reentrant descriptors cannot mutate ownership or leave a latest rejected draft closable", () => {
    const owner = new AgentPanelDraftSession(2, 12);
    const mount = opened(owner);
    const original = { ...empty, input: "abc" };
    expect(owner.record(mount.ticket, original)).toBe("recorded");
    const thrown = new Proxy({ ...original }, {
      getOwnPropertyDescriptor(target, key) {
        if (key === "guidance") throw new Error("Synthetic descriptor refusal");
        return Reflect.getOwnPropertyDescriptor(target, key);
      }
    });
    expect(owner.record(mount.ticket, thrown)).toBe("invalid");
    expect(owner.close(mount.ticket)).toBe(false);
    expect(owner.record(mount.ticket, original)).toBe("recorded");
    const reentrant = new Proxy({ ...original }, {
      getOwnPropertyDescriptor(target, key) {
        if (key === "input") {
          expect(owner.record(mount.ticket, { ...empty, input: "other" })).toBe("invalid");
          expect(owner.close(mount.ticket)).toBe(false);
          expect(owner.discardSession(mount.ticket, "discard-panel-draft-and-context")).toBe(false);
          expect(owner.open({ ...scope, chapterId: "chapter_b" })).toEqual({ status: "invalid-scope" });
        }
        return Reflect.getOwnPropertyDescriptor(target, key);
      }
    });
    expect(owner.record(mount.ticket, reentrant)).toBe("invalid");
    expect(owner.isCurrent(mount.ticket)).toBe(true);
    expect(owner.close(mount.ticket)).toBe(false);
    expect(owner.open(scope)).toEqual({ status: "unrecorded-draft" });
    expect(owner.record(mount.ticket, original)).toBe("recorded");
    const reentrantScope = new Proxy({ ...scope }, {
      getOwnPropertyDescriptor(target, key) {
        if (key === "bookId") expect(owner.close(mount.ticket)).toBe(false);
        return Reflect.getOwnPropertyDescriptor(target, key);
      }
    });
    expect(owner.open(reentrantScope)).toEqual({ status: "invalid-scope" });
    expect(owner.isCurrent(mount.ticket)).toBe(true);
    expect(owner.close(mount.ticket)).toBe(true);
    expect(opened(owner).draft.input).toBe("abc");
  });

  test("malformed snapshots cannot silently release ownership, and hard limits cannot be raised", () => {
    const owner = new AgentPanelDraftSession();
    const mount = opened(owner);
    expect(owner.record(mount.ticket, { ...empty, selection: { kind: "thread", threadId: "" } })).toBe("invalid");
    expect(owner.close(mount.ticket)).toBe(false);
    expect(owner.open(scope)).toEqual({ status: "unrecorded-draft" });
    expect(owner.record(mount.ticket, typed)).toBe("recorded");
    expect(owner.close(mount.ticket)).toBe(true);
    expect(() => new AgentPanelDraftSession(AGENT_PANEL_MAX_SCOPES + 1)).toThrow();
    expect(() => new AgentPanelDraftSession(1, AGENT_PANEL_MAX_CODE_UNITS + 1)).toThrow();
  });
});
