import { z } from "zod";
import { isWellFormedScalarText } from "./unicode";

const noIdentifierControls = (value: string): boolean =>
  isWellFormedScalarText(value) && [...value].every((character) => {
    const unit = character.charCodeAt(0);
    return unit >= 32 && unit !== 127;
  });

/** Portable author intent only. Credentials, endpoints and device-local connection ids are never part of this reference. */
const identifier = (max: number) => z.string().min(1).max(max).refine(
  (value) => value.trim().length > 0 && noIdentifierControls(value)
);

export const portableVoiceReferenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("provider"),
    provider: identifier(80),
    model: identifier(200),
    voice: identifier(200)
  }),
  z.strictObject({
    kind: z.literal("device"),
    voiceURI: identifier(512),
    localService: z.literal(true)
  })
]);

export type PortableVoiceReference = z.infer<typeof portableVoiceReferenceSchema>;

/** Plain author tags, not Markdown syntax. Do not trim, normalize case, or infer tags from prose. */
export const studioTagsSchema = z.array(identifier(80)).max(64);
const common = { version: z.literal(1), tags: studioTagsSchema.optional() };

export const bookStudioMetadataSchema = z.strictObject({
  ...common,
  narrator: portableVoiceReferenceSchema.optional()
});

export const characterStudioMetadataSchema = z.strictObject({
  ...common,
  voice: portableVoiceReferenceSchema.optional()
});

/** A hidden, untimed chapter cue. No body offset, playback or speaker selection is implicit. */
export const narrationCueSchema = z.strictObject({
  id: z.string().regex(/^cue_[A-Za-z0-9-]{6,128}$/).refine(noIdentifierControls),
  speaker: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("narrator") }),
    z.strictObject({
      kind: z.literal("character"),
      characterId: z.string().regex(/^char_[A-Za-z0-9-]{6,200}$/).refine(noIdentifierControls)
    })
  ]),
  text: z.string().min(1).max(4096).refine(
    (value) => value.trim().length > 0 && isWellFormedScalarText(value) && [...value].every((character) => {
      const unit = character.charCodeAt(0);
      return unit === 9 || unit === 10 || unit === 13 || (unit >= 32 && unit !== 127);
    })
  )
});

const uniqueCueIds = (cues: readonly { id: string }[]): boolean =>
  new Set(cues.map((cue) => cue.id)).size === cues.length;

export const chapterStudioMetadataSchema = z.strictObject({
  ...common,
  narration: z.array(narrationCueSchema).max(128).refine(uniqueCueIds).optional()
});

export type BookStudioMetadata = z.infer<typeof bookStudioMetadataSchema>;
export type CharacterStudioMetadata = z.infer<typeof characterStudioMetadataSchema>;
export type NarrationCue = z.infer<typeof narrationCueSchema>;
export type ChapterStudioMetadata = z.infer<typeof chapterStudioMetadataSchema>;

export type PortableMetadataRead<T> =
  | { status: "absent" }
  | { status: "supported"; metadata: T }
  | { status: "unsupported"; version: number }
  | { status: "invalid" };

/**
 * Stored metadata is an optional raw extension of the existing book/chapter schema. A damaged or
 * future extension never prevents an old manuscript opening; readers report it, never rewrite it.
 * The strict schemas above validate new author inputs. Known V1 reads retain unknown envelope/cue
 * fields, but an unrecognized voice/speaker shape is not an actionable reference.
 */
function readVersioned<T>(raw: unknown, schema: z.ZodType<T>): PortableMetadataRead<T> {
  if (raw === undefined) return { status: "absent" };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { status: "invalid" };
  const version = (raw as Record<string, unknown>).version;
  if (typeof version === "number" && Number.isSafeInteger(version) && version > 1) {
    return { status: "unsupported", version };
  }
  const checked = schema.safeParse(raw);
  return checked.success ? { status: "supported", metadata: checked.data } : { status: "invalid" };
}

const storedBookMetadataSchema = z.looseObject(bookStudioMetadataSchema.shape);
const storedCharacterMetadataSchema = z.looseObject(characterStudioMetadataSchema.shape);
const storedChapterMetadataSchema = z.looseObject({
  ...chapterStudioMetadataSchema.shape,
  narration: z.array(z.looseObject(narrationCueSchema.shape)).max(128).refine(uniqueCueIds).optional()
});

export function readBookStudioMetadata(raw: unknown): PortableMetadataRead<BookStudioMetadata> {
  return readVersioned(raw, storedBookMetadataSchema);
}

export function readCharacterStudioMetadata(raw: unknown): PortableMetadataRead<CharacterStudioMetadata> {
  return readVersioned(raw, storedCharacterMetadataSchema);
}

export function readChapterStudioMetadata(raw: unknown): PortableMetadataRead<ChapterStudioMetadata> {
  return readVersioned(raw, storedChapterMetadataSchema);
}

/** Explicit author edits; omitted fields are unchanged, an empty list clears the selected field. */
const bookId = z.string().regex(/^book_[A-Za-z0-9-]{6,}$/);
const chapterId = z.string().regex(/^ch_[A-Za-z0-9-]{6,}$/);
const rawHash = z.string().regex(/^[0-9a-f]{64}$/);
const checkedVersion = z.number().int().nonnegative().refine(Number.isSafeInteger);

export const bookTagsEditSchema = z.strictObject({
  bookId,
  expected: z.strictObject({ bookHash: rawHash }),
  tags: studioTagsSchema
});

export const chapterPortableEditSchema = z.strictObject({
  bookId,
  chapterId,
  expected: z.strictObject({ bookHash: rawHash, baseVersion: checkedVersion, baseHash: rawHash }),
  tags: studioTagsSchema.optional(),
  narration: z.array(narrationCueSchema).max(128).refine(uniqueCueIds).optional()
}).refine((value) => value.tags !== undefined || value.narration !== undefined);

export type BookTagsEdit = z.infer<typeof bookTagsEditSchema>;
export type ChapterPortableEdit = z.infer<typeof chapterPortableEditSchema>;

export interface BookPortableMetadataSnapshot {
  bookId: string;
  bookHash: string;
  metadata: PortableMetadataRead<BookStudioMetadata>;
}

export interface ChapterPortableMetadataSnapshot {
  bookId: string;
  chapterId: string;
  bookHash: string;
  baseVersion: number;
  baseHash: string;
  metadata: PortableMetadataRead<ChapterStudioMetadata>;
}

/** No conflict copy is implied. The caller owns its unsaved form on stale or unresolved outcomes. */
export type PortableMetadataWriteResult<T> =
  | { status: "saved" | "unchanged"; snapshot: T }
  | { status: "stale" | "unresolved" }
  | { status: "refused"; reason: "invalid" | "unsupported" | "speaker-unavailable" };
