import { expect, test } from "bun:test";
import { bookSchema } from "@ai-book-studio/core/schema";
import { projectSavedVoiceNotice, type LocalVoiceRecordSnapshot } from "../src/main/portable-voice-notice";

const now = "2026-12-29T00:00:00.000Z";
const narrator = { kind: "provider", provider: "openrouter", model: "heygen/heygen-voice-1-turbo", voice: "weston" };
const character = { kind: "provider", provider: "openai", model: "gpt-4o-mini-tts", voice: "nova" };
const book = bookSchema.parse({ id: "book_notice01", title: "Synthetic notice", createdAt: now, updatedAt: now,
  studioMetadata: { version: 1, narrator, future: { kept: true } },
  characters: [{ id: "char_notice01", name: "Same name", studioMetadata: { version: 1, voice: character } },
    { id: "char_notice02", name: "Same name", studioMetadata: { version: 1, voice: { kind: "device", voiceURI: "synthetic:local", localService: true } } }]
});
const narration = { kind: "narrator", bookId: book.id } as const;
const profile = { kind: "character", bookId: book.id, characterId: "char_notice01" } as const;
const listed = (...records: Extract<LocalVoiceRecordSnapshot, { state: "listed" }>["records"]): LocalVoiceRecordSnapshot =>
  ({ state: "listed", records });
const router = { id: "conn_router001", provider: "openrouter" } as const;
const openai = { id: "conn_openai001", provider: "openai" } as const;

test("saved subject and finite record listing are separate from credential usability", () => {
  const raw = JSON.stringify(book);
  expect(projectSavedVoiceNotice(book, narration, { state: "unverified" })).toBe("records-unverified");
  expect(projectSavedVoiceNotice(book, narration, listed())).toBe("provider-record-missing");
  expect(projectSavedVoiceNotice(book, narration, listed(openai))).toBe("provider-record-missing");
  expect(projectSavedVoiceNotice(book, narration, listed(router))).toBe("matching-record-and-app-voice-unverified");
  expect(projectSavedVoiceNotice(book, profile, listed(router))).toBe("provider-record-missing");
  expect(projectSavedVoiceNotice(book, profile, listed(openai))).toBe("matching-record-and-app-voice-unverified");
  expect(projectSavedVoiceNotice(book, { ...profile, characterId: "char_notice02" }, listed(router, openai)))
    .toBe("device-inventory-unverified");
  expect(projectSavedVoiceNotice(book, { ...narration, bookId: "book_notice02" }, listed(router))).toBe("subject-mismatch");
  expect(projectSavedVoiceNotice(book, { ...profile, characterId: "char_missing01" }, listed(openai))).toBe("subject-mismatch");
  expect(projectSavedVoiceNotice({ ...book, characters: [...book.characters, book.characters[0]!] }, profile, listed(openai)))
    .toBe("subject-mismatch");
  expect(JSON.stringify(book)).toBe(raw);
});

test("record contradictions are scoped to exact connection identity and unknown never becomes absent", () => {
  const conflict = { id: router.id, provider: "openai" } as const;
  expect(projectSavedVoiceNotice(book, narration, listed(router, conflict))).toBe("records-inconsistent");
  expect(projectSavedVoiceNotice(book, profile, listed(router, conflict, openai))).toBe("records-inconsistent");
  expect(projectSavedVoiceNotice(book, narration, listed(router, router))).toBe("matching-record-and-app-voice-unverified");
  expect(projectSavedVoiceNotice(book, narration, listed(router, openai, { id: openai.id, provider: "meta" })))
    .toBe("matching-record-and-app-voice-unverified");
  expect(projectSavedVoiceNotice(book, narration, listed({ id: "bad", provider: "openrouter" }))).toBe("records-unverified");
  expect(projectSavedVoiceNotice(book, narration, { state: "listed", records: Array(513).fill(router) })).toBe("records-unverified");
  const extras = { ...router, label: "Synthetic private label", extra: "synthetic-never-returned" };
  expect(projectSavedVoiceNotice(book, narration, listed(extras))).toBe("matching-record-and-app-voice-unverified");
});

test("static build inventory is not a live catalogue or a default voice", () => {
  const withNarrator = (value: unknown) => ({ ...book, studioMetadata: { version: 1, narrator: value } });
  expect(projectSavedVoiceNotice(withNarrator({ ...narrator, model: "heygen/heygen-voice-1-turbo:free" }), narration, listed(router)))
    .toBe("app-voice-unlisted");
  expect(projectSavedVoiceNotice(withNarrator({ ...narrator, voice: "unknown" }), narration, listed(router))).toBe("app-voice-unlisted");
  expect(projectSavedVoiceNotice(withNarrator({ ...character, model: "tts-1", voice: "ballad" }), narration, listed(openai)))
    .toBe("app-voice-unlisted");
  expect(projectSavedVoiceNotice({ ...book, studioMetadata: { version: 2 } }, narration, listed(router))).toBe("newer-details");
  expect(projectSavedVoiceNotice(withNarrator({ kind: "provider", provider: "openrouter" }), narration, listed(router)))
    .toBe("unreadable-details");
  expect(projectSavedVoiceNotice({ ...book, studioMetadata: undefined }, narration, listed(router))).toBe("no-saved-reference");
});

test("local record snapshots require bounded dense own data without getter or iterator execution", () => {
  let reads = 0;
  const getterRow = { ...router };
  Object.defineProperty(getterRow, "provider", { get: () => { reads++; return router.provider; } });
  const getterArray = [router];
  Object.defineProperty(getterArray, "0", { get: () => { reads++; return router; } });
  const customIterator = [router];
  Object.defineProperty(customIterator, Symbol.iterator, { value: () => { reads++; return [router].values(); } });
  const sparse = new Array<typeof router>(1);
  const inheritedRow = { ...router };
  Reflect.deleteProperty(inheritedRow, "id");
  Object.setPrototypeOf(inheritedRow, router);
  const customPrototype = [router];
  Object.setPrototypeOf(customPrototype, Object.create(Array.prototype));
  const snapshotGetter = { state: "listed" as const, records: [router] };
  Object.defineProperty(snapshotGetter, "records", { get: () => { reads++; return [router]; } });
  const stateGetter = { state: "listed" as const, records: [router] };
  Object.defineProperty(stateGetter, "state", { get: () => { reads++; return "listed"; } });
  for (const snapshot of [listed(getterRow), { state: "listed" as const, records: getterArray },
    { state: "listed" as const, records: customIterator }, { state: "listed" as const, records: sparse },
    listed(inheritedRow), { state: "listed" as const, records: customPrototype }, snapshotGetter, stateGetter]) {
    expect(projectSavedVoiceNotice(book, narration, snapshot)).toBe("records-unverified");
  }
  expect(reads).toBe(0);
});
