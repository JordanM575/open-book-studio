import {
  portableVoiceReferenceSchema,
  readCharacterStudioMetadata,
  type PortableVoiceReference
} from "@ai-book-studio/core/portable-metadata";
import { sameValue } from "@ai-book-studio/core/library/book-merge";
import type { Character } from "@ai-book-studio/core/schema";

/**
 * Synchronous draft action only. The mounted Notebook must replace this identity on close,
 * profile/scope change, chooser refresh or supersession, and after each accepted voice change.
 * Delayed catalog or picker work must be checked by that owner before invoking this helper.
 */
export interface CharacterVoiceVisit {
  readonly owner: object;
  readonly characterId: string;
  readonly original: PortableVoiceReference | undefined;
}

export type CharacterVoiceIntent =
  | { readonly action: "set"; readonly reference: unknown }
  | { readonly action: "clear" };

export interface LocalDeviceVoiceMetadata {
  readonly voiceURI: string;
  readonly localService: boolean;
}

export type CharacterVoiceDraftResult =
  | { readonly state: "changed"; readonly patch: Pick<Character, "studioMetadata"> }
  | { readonly state: "unchanged" | "stale-visit" | "metadata-uneditable" | "invalid-reference" | "device-unavailable" };

/** Capture only the known voice leaf, never the raw metadata envelope or local credentials. */
export function beginCharacterVoiceVisit(owner: object, character: Character): CharacterVoiceVisit | null {
  const read = readCharacterStudioMetadata(character.studioMetadata);
  if (read.status !== "supported" && read.status !== "absent") return null;
  return {
    owner,
    characterId: character.id,
    original: read.status === "supported" && read.metadata.voice ? { ...read.metadata.voice } : undefined
  };
}

/**
 * Prepare an explicit portable author change. The Notebook owns the current visit, draft state
 * and checked save. This helper does not persist, remap, enumerate a device or invoke speech.
 * A new device choice must be validated against a fresh local inventory supplied by that owner.
 * A provider reference is intent only: its local connection is chosen separately on each device.
 */
export function draftCharacterVoice(
  visit: CharacterVoiceVisit,
  owner: object,
  character: Character,
  intent: CharacterVoiceIntent,
  localVoices: readonly LocalDeviceVoiceMetadata[] = []
): CharacterVoiceDraftResult {
  if (visit.owner !== owner || visit.characterId !== character.id) return { state: "stale-visit" };
  const read = readCharacterStudioMetadata(character.studioMetadata);
  if (read.status !== "supported" && read.status !== "absent") return { state: "metadata-uneditable" };
  const original = read.status === "supported" ? read.metadata.voice : undefined;
  if (!sameValue(original, visit.original)) return { state: "stale-visit" };
  if (intent.action === "clear") {
    if (!original) return { state: "unchanged" };
    // Removing one known leaf must not rewrite or erase tags or future envelope fields.
    const metadata = { ...(character.studioMetadata as Record<string, unknown>) };
    delete metadata.voice;
    return { state: "changed", patch: { studioMetadata: metadata } };
  }
  const selected = portableVoiceReferenceSchema.safeParse(intent.reference);
  if (!selected.success) return { state: "invalid-reference" };
  if (sameValue(selected.data, original)) return { state: "unchanged" };
  if (selected.data.kind === "device") {
    const uri = selected.data.voiceURI;
    const matches = localVoices.filter((choice) => choice.voiceURI === uri);
    if (matches.length !== 1 || matches[0]?.localService !== true) return { state: "device-unavailable" };
  }
  const metadata = read.status === "absent" ? { version: 1 } : { ...(character.studioMetadata as Record<string, unknown>) };
  return { state: "changed", patch: { studioMetadata: { ...metadata, voice: selected.data } } };
}
