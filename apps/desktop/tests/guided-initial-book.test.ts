/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { GUIDED_INITIAL_LIMITS, prepareGuidedInitialBook } from "../../../packages/core/src/guided-initial-book";
import { bookSchema, SCHEMA_VERSION } from "@ai-book-studio/core/schema";
import { readBookStudioMetadata, readCharacterStudioMetadata } from "@ai-book-studio/core/portable-metadata";

function draft() {
  return {
    title: "  Field journal  ",
    premise: "A winter crossing.\nNotes from the archive.",
    tone: " Quiet, reflective — 日本語 ",
    cast: { mode: "skip" as const }
  };
}
function assignment(count = 0) {
  return {
    bookId: "book_guided0001",
    characters: Array.from({ length: count }, (_, index) => ({ draftId: "draft_card-" + index, characterId: "char_guided-" + index })),
    now: "2026-12-12T00:00:00.000Z"
  };
}

describe("Guided initial book composition (no publication)", () => {
  test("explicit skip builds the complete ordinary defaults and zero chapters, without choosing a provider", () => {
    const result = prepareGuidedInitialBook(draft(), assignment());
    expect(result.status).toBe("prepared");
    if (result.status !== "prepared") throw new Error("expected prepared fixture");
    const { book, chapters, chapterReadIssues } = result.detail;
    expect(book).toEqual(bookSchema.parse({
      schemaVersion: SCHEMA_VERSION, id: "book_guided0001", title: "Field journal",
      description: draft().premise, guidedSetup: { version: 1, tone: draft().tone, cast: "skip" },
      createdAt: assignment().now, updatedAt: assignment().now
    }));
    expect(book.stage).toBe("onboarding");
    expect(book.characters).toEqual([]);
    expect(book.defaultProvider).toBeNull();
    expect(book.defaultConnectionId).toBeNull();
    expect(book.defaultModelId).toBeNull();
    expect(book.allowContributorTraining).toBe(false);
    expect("studioMetadata" in book).toBe(false);
    expect(chapters).toEqual([]);
    expect(chapterReadIssues).toEqual([]);
  });

  test("ordered host-assigned cards retain all author fields and portable narrator/cast intent through JSON reopen", () => {
    const narrator = { kind: "provider", provider: "openai", model: "gpt-4o-mini-tts", voice: "nova" };
    const voice = { kind: "device", voiceURI: "synthetic:voice", localService: true };
    const profile = {
      appearance: "Silver hair", personality: "Patient", backstory: "Crossed in winter",
      goals: "Find the letter", relationships: "Sister of Ana", speech: "Soft and precise"
    };
    const input = {
      ...draft(), studioMetadata: { version: 1, tags: ["Journal", "  Archive  "], narrator },
      cast: { mode: "cards", cards: [
        {
          draftId: "draft_card-0", name: "  Mara  ", role: "Keeper", description: "Keeps the light.",
          motivations: "Find the map", notes: "Exact note\n",
          profile, studioMetadata: { version: 1, tags: ["Cast"], voice }
        },
        { draftId: "draft_card-1", name: "Ana", role: "Pilot" }
      ] }
    };
    const result = prepareGuidedInitialBook(input, assignment(2));
    expect(result.status).toBe("prepared");
    if (result.status !== "prepared") throw new Error("expected prepared fixture");
    const saved = bookSchema.parse(JSON.parse(JSON.stringify(result.detail.book)));
    expect(saved.guidedSetup).toEqual({ version: 1, tone: draft().tone, cast: "cards" });
    expect(saved.characters).toEqual([
      {
        id: "char_guided-0", name: "Mara", role: "Keeper", description: "Keeps the light.",
        motivations: "Find the map", notes: "Exact note\n",
        guidedProfile: { version: 1, ...profile }, studioMetadata: { version: 1, tags: ["Cast"], voice }
      },
      { id: "char_guided-1", name: "Ana", role: "Pilot", description: "", motivations: "", notes: "" }
    ]);
    expect(readBookStudioMetadata(saved.studioMetadata)).toEqual({
      status: "supported", metadata: { version: 1, tags: ["Journal", "  Archive  "], narrator }
    });
    expect(readCharacterStudioMetadata(saved.characters[0]?.studioMetadata)).toEqual({
      status: "supported", metadata: { version: 1, tags: ["Cast"], voice }
    });
    expect(result.detail.chapters).toEqual([]);
    expect(result.detail.chapterReadIssues).toEqual([]);
    expect(input.cast.cards[0]?.name).toBe("  Mara  ");
    expect(saved.defaultProvider).toBeNull();
  });

  test("empty optional metadata is omitted like ordinary New Book; 64 valid tags remain supported", () => {
    const empty = prepareGuidedInitialBook({
      ...draft(), studioMetadata: { version: 1, tags: [] },
      cast: { mode: "cards", cards: [{ draftId: "draft_card-0", name: "Mara", studioMetadata: { version: 1 }, profile: {} }] }
    }, assignment(1));
    if (empty.status !== "prepared") throw new Error("expected prepared fixture");
    expect("studioMetadata" in empty.detail.book).toBe(false);
    expect("studioMetadata" in empty.detail.book.characters[0]!).toBe(false);
    expect("guidedProfile" in empty.detail.book.characters[0]!).toBe(false);
    const full = prepareGuidedInitialBook({
      ...draft(), studioMetadata: { version: 1, tags: Array.from({ length: 64 }, (_, i) => "Tag " + i) }
    }, assignment());
    expect(full.status).toBe("prepared");
  });

  test("blank title, premise or tone, missing cast decision and unnamed/empty cards refuse", () => {
    for (const input of [
      { ...draft(), title: "  " }, { ...draft(), premise: "\n" }, { ...draft(), tone: "" },
      { title: "Book", premise: "Premise", tone: "Tone" },
      { ...draft(), cast: { mode: "cards", cards: [] } },
      { ...draft(), cast: { mode: "cards", cards: [{ draftId: "draft_card-0", name: "  ", notes: "Keep me" }] } },
      { ...draft(), cast: { mode: "skip", cards: [{ draftId: "draft_card-0", name: "Mara" }] } },
      { ...draft(), cast: { mode: "cards", cards: [{ draftId: "draft_card-0", name: "Mara", id: "char_forged0" }] } }
    ]) {
      expect(prepareGuidedInitialBook(input, assignment())).toEqual({ status: "refused", reason: "invalid-draft" });
    }
  });

  test("strict new metadata refuses credentials, routing extras and unverified device refs without echo", () => {
    const provider = { kind: "provider", provider: "openai", model: "fixture-model", voice: "fixture-voice", apiKey: "synthetic-secret" };
    for (const input of [
      { ...draft(), studioMetadata: { version: 1, narrator: provider } },
      { ...draft(), studioMetadata: { version: 2, unknown: "synthetic-extra" } },
      { ...draft(), cast: { mode: "cards", cards: [{ draftId: "draft_card-0", name: "Mara", studioMetadata: {
        version: 1, voice: { kind: "device", voiceURI: "fixture", localService: false }
      } }] } },
      { ...draft(), defaultConnectionId: "synthetic-connection" },
      { ...draft(), chapters: ["synthetic chapter"] }
    ]) {
      expect(prepareGuidedInitialBook(input, assignment())).toEqual({ status: "refused", reason: "invalid-draft" });
    }
  });

  test("host assignment count, uniqueness, identity kind, timestamp and unknown fields are independently checked", () => {
    const two = { ...draft(), cast: { mode: "cards", cards: [{ draftId: "draft_card-0", name: "Mara" }, { draftId: "draft_card-1", name: "Ana" }] } };
    for (const host of [
      assignment(1),
      { ...assignment(2), characters: assignment(2).characters.map((entry) => ({ ...entry, characterId: "char_duplicate" })) },
      { ...assignment(2), characters: [{ draftId: "draft_card-0", characterId: "book_guided0001" }, assignment(2).characters[1]!] },
      { ...assignment(2), characters: assignment(2).characters.map((entry) => ({ ...entry, draftId: "draft_duplicate" })) },
      { ...assignment(2), characters: [{ draftId: "draft_foreign", characterId: "char_guided-0" }, assignment(2).characters[1]!] },
      { ...assignment(2), bookId: "char_guided-0" },
      { ...assignment(2), now: "not-a-date" },
      { ...assignment(2), libraryPath: "/synthetic" }
    ]) {
      expect(prepareGuidedInitialBook(two, host)).toEqual({ status: "refused", reason: "invalid-host-assignment" });
    }
    expect(prepareGuidedInitialBook(draft(), assignment(1))).toEqual({ status: "refused", reason: "invalid-host-assignment" });
  });

  test("reordering cards cannot swap assigned identities; missing and duplicate draft IDs refuse", () => {
    const cards = [{ draftId: "draft_card-0", name: "Mara" }, { draftId: "draft_card-1", name: "Ana" }];
    const result = prepareGuidedInitialBook({ ...draft(), cast: { mode: "cards", cards: [...cards].reverse() } }, assignment(2));
    if (result.status !== "prepared") throw new Error("expected prepared fixture");
    expect(result.detail.book.characters.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "char_guided-1", name: "Ana" }, { id: "char_guided-0", name: "Mara" }
    ]);
    for (const invalid of [
      [{ name: "Mara" }],
      [{ draftId: "draft_card-0", name: "Mara" }, { draftId: "draft_card-0", name: "Ana" }]
    ]) {
      expect(prepareGuidedInitialBook({ ...draft(), cast: { mode: "cards", cards: invalid } }, assignment(invalid.length)))
        .toEqual({ status: "refused", reason: "invalid-draft" });
    }
  });

  test("text, Unicode and card caps fail closed; aggregate text is bounded even when each field fits", () => {
    const limits = GUIDED_INITIAL_LIMITS;
    for (const input of [
      { ...draft(), title: "x".repeat(limits.title + 1) },
      { ...draft(), premise: "x".repeat(limits.premise + 1) },
      { ...draft(), tone: "x".repeat(limits.tone + 1) },
      { ...draft(), tone: "broken " + String.fromCharCode(0xd800) },
      { ...draft(), title: "control " + String.fromCharCode(0) },
      { ...draft(), cast: { mode: "cards", cards: Array.from({ length: limits.cards + 1 }, (_, index) => ({ draftId: "draft_card-" + index, name: "Mara" })) } },
      { ...draft(), cast: { mode: "cards", cards: Array.from({ length: limits.cards }, (_, index) => ({
        draftId: "draft_card-" + index, name: "Mara", profile: { appearance: "x".repeat(limits.field), speech: "y".repeat(limits.field) }
      })) } }
    ]) {
      expect(prepareGuidedInitialBook(input, assignment())).toEqual({ status: "refused", reason: "invalid-draft" });
    }
  });

  test("decoded plain data checks reject getters without invocation, cycles and sparse arrays", () => {
    let read = 0;
    const getter = Object.defineProperty(draft(), "title", { enumerable: true, get() { read += 1; return "Book"; } });
    class NonPlainCards extends Array<unknown> {}
    const cycle: Record<string, unknown> = { ...draft() };
    cycle.self = cycle;
    for (const input of [
      getter, cycle,
      { ...draft(), cast: { mode: "cards", cards: new Array(2) } },
      { ...draft(), cast: { mode: "cards", cards: new NonPlainCards({ draftId: "draft_card-0", name: "Mara" }) } },
      { ...draft(), cast: { mode: "cards", cards: [{ draftId: "draft_card-0", name: "Mara", profile: undefined }] } },
      { ...draft(), studioMetadata: new Date() }
    ]) {
      expect(prepareGuidedInitialBook(input, assignment())).toEqual({ status: "refused", reason: "invalid-draft" });
    }
    expect(read).toBe(0);
  });
});
