import { z } from "zod";
import {
  chapterStudioMetadataSchema, readChapterStudioMetadata, type ChapterStudioMetadata
} from "./portable-metadata";

const draftSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("replace-tags"), tags: chapterStudioMetadataSchema.shape.tags.unwrap() }),
  z.strictObject({ kind: z.literal("replace-narration"), narration: chapterStudioMetadataSchema.shape.narration.unwrap() })
]);

export type ChapterStudioMetadataDraft = z.infer<typeof draftSchema>;
export type ChapterStudioMetadataPreparation =
  | { readonly state: "unchanged" }
  | { readonly state: "refused"; readonly reason: "invalid-draft" | "invalid-source" | "unsupported-source" }
  | { readonly state: "changed"; readonly metadata: ChapterStudioMetadata };

/**
 * Prepare the chapter inspector's explicit data edit against a decoded saved metadata envelope.
 * No I/O, save authority, speaker membership validation, audio or implicit selection. The host
 * must bind the actual current book/chapter/version/hash, verify character membership and
 * preserve the unsaved draft on refusal before it can offer an ordinary checked write.
 */
export function prepareChapterStudioMetadataDraft(
  raw: unknown, input: unknown
): ChapterStudioMetadataPreparation {
  const draft = draftSchema.safeParse(input);
  if (!draft.success) return { state: "refused", reason: "invalid-draft" };
  const stored = readChapterStudioMetadata(raw);
  if (stored.status === "unsupported") return { state: "refused", reason: "unsupported-source" };
  if (stored.status === "invalid") return { state: "refused", reason: "invalid-source" };
  const base: ChapterStudioMetadata = stored.status === "supported" ? stored.metadata : { version: 1 };
  if (draft.data.kind === "replace-tags") {
    const tags = draft.data.tags;
    if (JSON.stringify(base.tags ?? []) === JSON.stringify(tags)) return { state: "unchanged" };
    return { state: "changed", metadata: { ...base, tags } };
  }

  const narration = draft.data.narration;
  const previous = base.narration ?? [];
  // Compare the recognized fields only: retaining an existing unknown cue extension
  // does not turn an unchanged author draft into a write.
  const known = previous.map(cue => ({ id: cue.id, speaker: cue.speaker, text: cue.text }));
  if (JSON.stringify(known) === JSON.stringify(narration)) return { state: "unchanged" };
  const byId = new Map(previous.map(cue => [cue.id, cue]));
  // Preserve unknown fields on a retained cue. The explicit replacement controls
  // the order and membership; removed cue IDs are not silently recreated.
  return { state: "changed", metadata: {
    ...base, narration: narration.map(cue => ({ ...byId.get(cue.id), ...cue }))
  } };
}
