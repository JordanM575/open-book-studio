import { describe, expect, test } from "bun:test";
import {
  beginConversationRead,
  changeConversationDraft,
  closeConversationHistory,
  confirmConversationSwitch,
  confirmNewConversation,
  createConversationOwnership,
  openConversationHistory,
  requestNewConversation,
  setConversationRunning,
  settleConversationList,
  settleConversationRead,
  type ConversationOwnership
} from "@ai-book-studio/app/lib/conversation-ownership";

const empty = { input: "", guidance: "" };
const draft = { input: "Synthetic message", guidance: "Synthetic guidance" };
const make = (bookId = "book_a", threadId: string | null = "thread_a", text = empty) =>
  createConversationOwnership({}, bookId, threadId, text);

function opened(state: ConversationOwnership) {
  const next = openConversationHistory(state);
  if (!next) throw new Error("Fixture history did not open");
  return next;
}

function listed(state: ConversationOwnership, threadIds = ["thread_a", "thread_b"]) {
  const open = opened(state);
  return settleConversationList(open.state, open.ticket, { status: "loaded", threadIds });
}

function reading(state: ConversationOwnership, threadId: string) {
  const next = beginConversationRead(state, threadId);
  if (!next) throw new Error("Fixture conversation read was refused");
  return next;
}

function confirming(state: ConversationOwnership) {
  const request = requestNewConversation(state);
  if (request.status !== "confirm") throw new Error("Fixture requires explicit draft choice");
  return request;
}

describe("conversation dialog ownership", () => {
  test("real empty, unsupported and failed history are separate states; only accepted rows can read", () => {
    const state = make();
    const open = opened(state);
    expect(settleConversationList(open.state, open.ticket, { status: "unsupported" }).history).toEqual({ status: "unsupported" });
    expect(settleConversationList(open.state, open.ticket, { status: "failed" }).history).toEqual({ status: "failed" });
    const emptyList = settleConversationList(open.state, open.ticket, { status: "loaded", threadIds: [] });
    expect(emptyList.history).toEqual({ status: "loaded", threadIds: [], read: null, selection: null, readError: null });
    expect(beginConversationRead(emptyList, "thread_a")).toBeNull();
    for (const invalid of [["thread_a", "thread_a"], [" "], [""], [0], new Array(1), null, "thread_a"]) {
      const refused = settleConversationList(open.state, open.ticket, { status: "loaded", threadIds: invalid as string[] });
      expect(refused.history).toEqual({ status: "failed" });
      expect(beginConversationRead(refused, "thread_a")).toBeNull();
    }
    const ids = ["thread_a", "thread_b"];
    const loaded = listed(state, ids);
    ids.push("thread_c");
    expect(beginConversationRead(loaded, "thread_c")).toBeNull();
    expect(loaded.selectedThreadId).toBe("thread_a");
  });

  test("closing, reopening, and A to B to A visit changes retire an old list before it settles", () => {
    const oldA = opened(make());
    expect(Object.isFrozen(oldA.ticket)).toBe(true);
    const closed = closeConversationHistory(oldA.state);
    expect(settleConversationList(closed, oldA.ticket, { status: "loaded", threadIds: ["old"] })).toBe(closed);
    const reopened = opened(closed);
    expect(settleConversationList(reopened.state, oldA.ticket, { status: "loaded", threadIds: ["old"] })).toBe(reopened.state);
    const bookB = opened(make("book_b"));
    const newA = opened(make("book_a"));
    for (const current of [bookB.state, newA.state]) {
      expect(settleConversationList(current, oldA.ticket, { status: "loaded", threadIds: ["old"] })).toBe(current);
    }
    const current = settleConversationList(newA.state, newA.ticket, { status: "loaded", threadIds: ["thread_a"] });
    expect(current.history).toEqual({ status: "loaded", threadIds: ["thread_a"], read: null, selection: null, readError: null });
  });

  test("only the newest exact read can select; close and wrong identity cannot give a focus handoff", () => {
    const original = listed(make("book_a", "thread_a"));
    const first = reading(original, "thread_b");
    expect(Object.isFrozen(first.ticket)).toBe(true);
    expect(Reflect.set(first.ticket, "threadId", "thread_a")).toBe(false);
    const second = reading(first.state, "thread_a");
    expect(settleConversationRead(second.state, first.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" })).toEqual({
      state: second.state, selected: false
    });
    const wrongBook = settleConversationRead(second.state, second.ticket, { status: "loaded", bookId: "book_b", threadId: "thread_a" });
    expect(wrongBook.selected).toBe(false);
    expect(wrongBook.state.selectedThreadId).toBe("thread_a");
    const wrong = settleConversationRead(second.state, second.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" });
    expect(wrong.selected).toBe(false);
    expect(wrong.state.selectedThreadId).toBe("thread_a");
    if (wrong.state.history.status !== "loaded") throw new Error("Expected accepted list");
    expect(wrong.state.history.readError).toBe("failed");
    const third = reading(wrong.state, "thread_b");
    const closed = closeConversationHistory(third.state);
    expect(settleConversationRead(closed, third.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" })).toEqual({ state: closed, selected: false });
    const freshA = reading(listed(make("book_a", "thread_a")), "thread_b");
    expect(settleConversationRead(freshA.state, third.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" })).toEqual({
      state: freshA.state, selected: false
    });
    const selected = settleConversationRead(freshA.state, freshA.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" });
    expect(selected.selected).toBe(true);
    expect(selected.state.selectedThreadId).toBe("thread_b");
    expect(selected.state.history).toEqual({ status: "closed" });
    expect(selected.state.draft).toEqual(empty);
    expect(settleConversationRead(selected.state, freshA.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" })).toEqual({
      state: selected.state, selected: false
    });
  });

  test("switching to another conversation with unsent text asks for an explicit retain, discard or cancel", () => {
    for (const text of [draft, { input: " ", guidance: "" }, { input: "", guidance: "Guide" }]) {
      const original = listed(make("book_a", "thread_a", text));
      const pending = reading(original, "thread_b");
      const ready = settleConversationRead(pending.state, pending.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" });
      expect(ready.selected).toBe(false);
      expect(ready.needsDraftChoice).toBe(true);
      expect(ready.state.selectedThreadId).toBe("thread_a");
      expect(ready.state.draft).toEqual(text);
      expect(confirmConversationSwitch(ready.state, pending.ticket, "unknown")).toEqual({ status: "invalid-choice", state: ready.state });
      const cancelled = confirmConversationSwitch(ready.state, pending.ticket, "cancel");
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.state.selectedThreadId).toBe("thread_a");
      expect(cancelled.state.draft).toEqual(text);
      expect(confirmConversationSwitch(cancelled.state, pending.ticket, "discard")).toEqual({ status: "stale", state: cancelled.state });
      const newer = reading(cancelled.state, "thread_b");
      const again = settleConversationRead(newer.state, newer.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" });
      const changed = changeConversationDraft(again.state, { input: "Changed", guidance: "" });
      const back = changeConversationDraft(changed, text);
      const running = setConversationRunning(again.state, true);
      const stopped = setConversationRunning(running, false);
      for (const current of [closeConversationHistory(again.state), back, stopped, reading(again.state, "thread_a").state,
        make("book_a", "thread_a", text)]) {
        expect(confirmConversationSwitch(current, newer.ticket, "discard")).toEqual({ status: "stale", state: current });
      }
      const kept = confirmConversationSwitch(again.state, newer.ticket, "retain");
      expect(kept.status).toBe("selected");
      expect(kept.state.selectedThreadId).toBe("thread_b");
      expect(kept.state.draft).toEqual(text);
      const erased = confirmConversationSwitch(again.state, newer.ticket, "discard");
      expect(erased.status).toBe("selected");
      expect(erased.state.selectedThreadId).toBe("thread_b");
      expect(erased.state.draft).toEqual(empty);
      expect(original.draft).toEqual(text);
    }
  });

  test("failed reads retain prior selection and the accepted list; a running turn or draft edit retires the read", () => {
    const original = listed(make());
    for (const status of ["unsupported", "failed"] as const) {
      const pending = reading(original, "thread_b");
      const refused = settleConversationRead(pending.state, pending.ticket, { status });
      expect(refused.selected).toBe(false);
      expect(refused.state.selectedThreadId).toBe("thread_a");
      if (refused.state.history.status !== "loaded") throw new Error("Expected accepted list");
      expect(refused.state.history.readError).toBe(status);
      expect(refused.state.history.threadIds).toEqual(["thread_a", "thread_b"]);
    }
    const pending = reading(original, "thread_b");
    const running = setConversationRunning(pending.state, true);
    expect(openConversationHistory(running)).toBeNull();
    expect(requestNewConversation(running)).toEqual({ status: "blocked", state: running });
    const stopped = setConversationRunning(running, false);
    const changed = changeConversationDraft(pending.state, draft);
    for (const current of [running, stopped, changed]) {
      expect(settleConversationRead(current, pending.ticket, { status: "loaded", bookId: "book_a", threadId: "thread_b" })).toEqual({ state: current, selected: false });
    }
  });

  test("New conversation never silently clears nonempty input, guidance or whitespace", () => {
    for (const text of [draft, { input: "", guidance: "Guide" }, { input: " ", guidance: "" }]) {
      const original = make("book_a", "thread_a", text);
      const pending = confirming(original);
      expect(pending.state.selectedThreadId).toBe("thread_a");
      expect(pending.state.draft).toEqual(text);
      for (const invalid of [undefined, "", "default", true]) {
        expect(confirmNewConversation(pending.state, pending.ticket, invalid)).toEqual({ status: "invalid-choice", state: pending.state });
      }
      const cancelled = confirmNewConversation(pending.state, pending.ticket, "cancel");
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.state.selectedThreadId).toBe("thread_a");
      expect(cancelled.state.draft).toEqual(text);
      expect(confirmNewConversation(cancelled.state, pending.ticket, "discard")).toEqual({ status: "stale", state: cancelled.state });
      const keep = confirming(cancelled.state);
      const retained = confirmNewConversation(keep.state, keep.ticket, "retain");
      expect(retained.status).toBe("started");
      expect(retained.state.selectedThreadId).toBeNull();
      expect(retained.state.draft).toEqual(text);
      const discard = confirming(original);
      const discarded = confirmNewConversation(discard.state, discard.ticket, "discard");
      expect(discarded.status).toBe("started");
      expect(discarded.state.selectedThreadId).toBeNull();
      expect(discarded.state.draft).toEqual(empty);
      expect(original.draft).toEqual(text);
    }
    const started = requestNewConversation(make());
    expect(started.status).toBe("started");
    expect(started.state.selectedThreadId).toBeNull();
    expect(started.state.draft).toEqual(empty);
  });

  test("stale discard is retired by visits, superseding choices, and draft A to B to A", () => {
    const original = make("book_a", "thread_a", draft);
    const old = confirming(original);
    expect(Object.isFrozen(old.ticket)).toBe(true);
    const fresh = confirming(old.state);
    const changed = changeConversationDraft(old.state, { input: "Changed", guidance: "Changed" });
    const back = changeConversationDraft(changed, draft);
    const otherBook = make("book_b", "thread_a", draft);
    const returned = make("book_a", "thread_a", draft);
    const running = setConversationRunning(old.state, true);
    const stopped = setConversationRunning(running, false);
    for (const current of [fresh.state, changed, back, otherBook, returned, running, stopped, opened(old.state).state]) {
      expect(confirmNewConversation(current, old.ticket, "discard")).toEqual({ status: "stale", state: current });
      expect(current.selectedThreadId).toBe("thread_a");
    }
    expect(back.draft).toEqual(draft);
    expect(confirmNewConversation(fresh.state, fresh.ticket, "retain").status).toBe("started");
  });
});
