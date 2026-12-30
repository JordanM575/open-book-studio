import { readBookStudioMetadata, readCharacterStudioMetadata } from "@ai-book-studio/core/portable-metadata";
import type { BookMeta } from "@ai-book-studio/core/schema";
import { connectionIdSchema, providerIdSchema, type ConnectionSummary, type ProviderId } from "@ai-book-studio/core/providers/types";
import { isTtsChoice } from "@ai-book-studio/core/providers/tts";

export type SavedVoiceNoticeSubject =
  | { readonly kind: "narrator"; readonly bookId: string }
  | { readonly kind: "character"; readonly bookId: string; readonly characterId: string };

export type LocalVoiceRecordSnapshot =
  | { readonly state: "unverified" }
  | { readonly state: "listed"; readonly records: readonly Pick<ConnectionSummary, "id" | "provider">[] };

export type SavedVoiceNotice =
  | "subject-mismatch" | "no-saved-reference" | "newer-details" | "unreadable-details"
  | "device-inventory-unverified" | "records-unverified" | "records-inconsistent"
  | "provider-record-missing" | "app-voice-unlisted" | "matching-record-and-app-voice-unverified";

/** A data descriptor contains its value without invoking an accessor. */
function ownData(object: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function isPlainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Reject non-data shapes rather than execute a getter or custom iterator. */
function readLocalRecordRows(snapshot: LocalVoiceRecordSnapshot): Map<string, Set<ProviderId>> | null {
  try {
    if (!isPlainRecord(snapshot) || ownData(snapshot, "state") !== "listed") return null;
    const records = ownData(snapshot, "records");
    if (!Array.isArray(records) || Object.getPrototypeOf(records) !== Array.prototype ||
        Object.getOwnPropertyDescriptor(records, Symbol.iterator)) return null;
    const length = ownData(records, "length");
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > 512) return null;

    const byId = new Map<string, Set<ProviderId>>();
    for (let index = 0; index < length; index++) {
      const record = ownData(records, String(index));
      if (!isPlainRecord(record) || Object.getOwnPropertyDescriptor(record, Symbol.iterator)) return null;
      const id = connectionIdSchema.safeParse(ownData(record, "id"));
      const provider = providerIdSchema.safeParse(ownData(record, "provider"));
      if (!id.success || !provider.success) return null;
      let providers = byId.get(id.data);
      if (!providers) {
        providers = new Set();
        byId.set(id.data, providers);
      }
      providers.add(provider.data);
    }
    return byId;
  } catch {
    return null;
  }
}

/**
 * Pure main-process projection of an ordinary saved-book read and redacted local records.
 * No storage read, selection, credential usability check, provider call, or playback.
 * The owning host must separately establish the current library/book/visit and recheck the
 * same saved intent after async reads. A positive result lists records and static app choices only.
 */
export function projectSavedVoiceNotice(
  book: BookMeta, subject: SavedVoiceNoticeSubject, snapshot: LocalVoiceRecordSnapshot
): SavedVoiceNotice {
  if (book.id !== subject.bookId) return "subject-mismatch";
  const character = subject.kind === "character"
    ? book.characters.filter((item) => item.id === subject.characterId) : null;
  if (character !== null && character.length !== 1) return "subject-mismatch";
  const bookRead = subject.kind === "narrator" ? readBookStudioMetadata(book.studioMetadata) : null;
  const characterRead = character?.length === 1 ? readCharacterStudioMetadata(character[0]?.studioMetadata) : null;
  const read = bookRead ?? characterRead;
  if (!read) return "subject-mismatch";
  if (read.status === "unsupported") return "newer-details";
  if (read.status === "invalid") return "unreadable-details";
  const voice = bookRead?.status === "supported" ? bookRead.metadata.narrator
    : characterRead?.status === "supported" ? characterRead.metadata.voice : undefined;
  if (!voice) return "no-saved-reference";
  if (voice.kind === "device") return "device-inventory-unverified";
  // Match a provider only against valid local record identities. Contradiction in an unrelated
  // connection must not poison the saved subject's provider. Never infer a usable credential.
  const byId = readLocalRecordRows(snapshot);
  if (!byId) return "records-unverified";
  const provider = providerIdSchema.safeParse(voice.provider);
  if (!provider.success) return "app-voice-unlisted";
  let matching = false;
  for (const providers of byId.values()) {
    if (!providers.has(provider.data)) continue;
    if (providers.size !== 1) return "records-inconsistent";
    matching = true;
  }
  if (!matching) return "provider-record-missing";
  if (!isTtsChoice(provider.data, voice.model, voice.voice)) return "app-voice-unlisted";
  return "matching-record-and-app-voice-unverified";
}
