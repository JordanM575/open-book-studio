import { describe, expect, test } from "bun:test";
import { NewBookAdmission } from "@ai-book-studio/app/lib/new-book-admission";

const draft = { title: "  Synthetic journal  ", description: "  Optional notes  " };

describe("new book create admission", () => {
  test("first ordinary submit latches an exact detached draft and every repeat is refused", () => {
    const owner = new NewBookAdmission();
    const visit = owner.enter({});
    expect(owner.view(visit)).toEqual({ state: "idle" });
    const metadata = { version: 1, tags: [" Field notes "], narrator: {
      kind: "provider", provider: "openai", model: "gpt-4o-mini-tts", voice: "nova"
    } };
    const attempt = owner.begin(visit, { ...draft, studioMetadata: metadata });
    if (!attempt) throw new Error("Expected a synthetic admission");
    expect(owner.view(visit)).toEqual({ state: "pending" });
    expect(attempt.input).toEqual({
      title: "Synthetic journal", description: "Optional notes", studioMetadata: metadata
    });
    metadata.tags[0] = "A changed form";
    metadata.narrator.voice = "different";
    expect(attempt.input.studioMetadata).toEqual({
      version: 1, tags: [" Field notes "], narrator: {
        kind: "provider", provider: "openai", model: "gpt-4o-mini-tts", voice: "nova"
      }
    });
    expect(Object.isFrozen(attempt.input.studioMetadata?.tags)).toBe(true);
    expect(Object.isFrozen(attempt.input.studioMetadata?.narrator)).toBe(true);
    expect(owner.begin(visit, draft)).toBeNull();
    expect(owner.begin({ ...visit }, draft)).toBeNull();
    expect(owner.close(visit)).toBe(false);
    expect(owner.settle({ ...attempt }, { state: "created", bookId: "book_fixture01" })).toBe(false);
    expect(owner.view(visit)).toEqual({ state: "pending" });
  });

  test("ordinary blank or invalid input refuses without acquiring the latch; optional metadata can be omitted", () => {
    const owner = new NewBookAdmission();
    const visit = owner.enter({});
    expect(owner.begin(visit, { ...draft, title: "  " })).toBeNull();
    expect(owner.begin(visit, { ...draft, title: "x".repeat(301) })).toBeNull();
    expect(owner.begin(visit, { ...draft, description: "x".repeat(20_001) })).toBeNull();
    expect(owner.begin(visit, { ...draft, studioMetadata: { version: 1, tags: ["x".repeat(81)] } })).toBeNull();
    expect(owner.begin(visit, { ...draft, studioMetadata: { version: 1, narrator: {
      kind: "device", voiceURI: "synthetic", localService: false
    } } })).toBeNull();
    expect(owner.view(visit)).toEqual({ state: "idle" });
    const attempt = owner.begin(visit, draft);
    expect(attempt?.input).toEqual({ title: "Synthetic journal", description: "Optional notes" });
  });

  test("confirmed create stays latched through asynchronous refresh and opens exactly once", () => {
    const owner = new NewBookAdmission();
    const scope = {};
    const visit = owner.enter(scope);
    const attempt = owner.begin(visit, draft);
    if (!attempt) throw new Error("Expected a synthetic admission");
    expect(owner.takeCreatedBook(visit, attempt)).toBeNull();
    expect(owner.settle(attempt, { state: "created", bookId: "book_fixture01" })).toBe(true);
    expect(owner.view(visit)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: true });
    expect(owner.begin(visit, draft)).toBeNull();
    expect(owner.acknowledge(visit)).toBe(false);
    expect(owner.takeCreatedBook(visit, attempt)).toBe("book_fixture01");
    expect(owner.takeCreatedBook(visit, attempt)).toBeNull();
    expect(owner.view(visit)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: false });
    expect(owner.settle(attempt, { state: "uncertain" })).toBe(false);
    expect(owner.close(visit)).toBe(true);
    const later = owner.enter(scope);
    expect(owner.view(later)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: false });
    expect(owner.begin(later, draft)).toBeNull();
    expect(owner.acknowledge(later)).toBe(true);
    expect(owner.begin(later, draft)).not.toBeNull();
  });

  test("forced A to B to A departure retains pending ownership and never opens an old created book", () => {
    const owner = new NewBookAdmission();
    const a = {}, b = {};
    const first = owner.enter(a);
    const attemptA = owner.begin(first, draft);
    if (!attemptA) throw new Error("Expected first synthetic admission");
    owner.retire(first);
    const other = owner.enter(b);
    const attemptB = owner.begin(other, { ...draft, title: "Other book" });
    if (!attemptB) throw new Error("Expected another library admission");
    expect(owner.settle(attemptB, { state: "created", bookId: "book_fixture02" })).toBe(true);
    expect(owner.takeCreatedBook(other, attemptB)).toBe("book_fixture02");
    owner.retire(other);
    const again = owner.enter(a);
    expect(owner.view(first)).toEqual({ state: "stale" });
    expect(owner.view(again)).toEqual({ state: "pending" });
    expect(owner.begin(again, draft)).toBeNull();
    expect(owner.close(again)).toBe(true); // Dismiss a later visit, not the admitted write.
    const reopened = owner.enter(a);
    expect(owner.settle(attemptA, { state: "created", bookId: "book_fixture01" })).toBe(true);
    expect(owner.view(reopened)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: false });
    expect(owner.takeCreatedBook(first, attemptA)).toBeNull();
    expect(owner.takeCreatedBook(reopened, attemptA)).toBeNull();
    expect(owner.acknowledge(reopened)).toBe(true);
    expect(owner.begin(reopened, draft)).not.toBeNull();
  });

  test("an uncertain result survives ordinary close/reopen and only exact definitive completion can resolve it", () => {
    const owner = new NewBookAdmission();
    const scope = {};
    const visit = owner.enter(scope);
    const attempt = owner.begin(visit, draft);
    if (!attempt) throw new Error("Expected a synthetic admission");
    expect(owner.settle(attempt, { state: "uncertain" })).toBe(true);
    expect(owner.view(visit)).toEqual({ state: "uncertain" });
    expect(owner.acknowledge(visit)).toBe(false);
    expect(owner.close(visit)).toBe(true);
    const later = owner.enter(scope);
    expect(owner.view(later)).toEqual({ state: "uncertain" });
    expect(owner.begin(later, draft)).toBeNull();
    expect(owner.settle({ ...attempt }, { state: "not-created", proof: "refused" })).toBe(false);
    expect(owner.settle(attempt, { state: "created", bookId: "ch_fixture01" })).toBe(false);
    expect(owner.view(later)).toEqual({ state: "uncertain" });
    expect(owner.settle(attempt, { state: "created", bookId: "book_fixture01" })).toBe(true);
    expect(owner.view(later)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: false });
    expect(owner.takeCreatedBook(later, attempt)).toBeNull();
    expect(owner.acknowledge(later)).toBe(true);
    expect(owner.begin(later, draft)).not.toBeNull();
  });

  test("refresh cannot hand off a known created book after the originating visit has gone", () => {
    const owner = new NewBookAdmission();
    const scope = {};
    const origin = owner.enter(scope);
    const attempt = owner.begin(origin, draft);
    if (!attempt) throw new Error("Expected a synthetic admission");
    expect(owner.settle(attempt, { state: "created", bookId: "book_fixture01" })).toBe(true);
    owner.retire(origin);
    const later = owner.enter(scope);
    expect(owner.takeCreatedBook(origin, attempt)).toBeNull();
    expect(owner.takeCreatedBook(later, attempt)).toBeNull();
    expect(owner.view(later)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: false });
  });

  test("late definitive success after uncertainty never automatically opens even in the original visit", () => {
    const owner = new NewBookAdmission();
    const visit = owner.enter({});
    const attempt = owner.begin(visit, draft);
    if (!attempt) throw new Error("Expected a synthetic admission");
    expect(owner.settle(attempt, { state: "uncertain" })).toBe(true);
    expect(owner.settle(attempt, { state: "created", bookId: "book_fixture01" })).toBe(true);
    expect(owner.view(visit)).toEqual({ state: "created", bookId: "book_fixture01", handoffAvailable: false });
    expect(owner.takeCreatedBook(visit, attempt)).toBeNull();
    expect(owner.begin(visit, draft)).toBeNull();
    expect(owner.close(visit)).toBe(true);
  });

  test("an explicit no-publication receipt enables deliberate retry, not an implicit resubmit", () => {
    const owner = new NewBookAdmission();
    const visit = owner.enter({});
    const attempt = owner.begin(visit, draft);
    if (!attempt) throw new Error("Expected a synthetic admission");
    expect(owner.settle(attempt, { state: "not-created", proof: "not-kept" })).toBe(true);
    expect(owner.view(visit)).toEqual({ state: "not-created", proof: "not-kept" });
    expect(owner.begin(visit, draft)).toBeNull();
    expect(owner.acknowledge(visit)).toBe(true);
    const next = owner.begin(visit, draft);
    if (!next) throw new Error("Expected a new intentional admission");
    expect(next === attempt).toBe(false);
    expect(owner.settle(attempt, { state: "created", bookId: "book_fixture01" })).toBe(false);
    expect(owner.view(visit)).toEqual({ state: "pending" });
  });
});
