import { z } from "zod";
import { bookSchema, SCHEMA_VERSION, type BookDetail } from "./schema";
import { bookStudioMetadataSchema, characterStudioMetadataSchema } from "./portable-metadata";
import { isWellFormedScalarText } from "./unicode";

/** New Guided Setup only: no library, storage, renderer bridge, provider or publication authority. */
export const GUIDED_INITIAL_LIMITS = Object.freeze({
  title: 200, premise: 8_000, tone: 500, name: 200, role: 500, field: 4_000,
  cards: 24, arrayItems: 64, textUnits: 96_000, nodes: 2_000, depth: 8
});

function textField(max: number, required = false) {
  return z.string().max(max).refine((value) =>
    (!required || value.trim().length > 0) && isWellFormedScalarText(value) &&
    [...value].every((character) => {
      const unit = character.charCodeAt(0);
      return unit === 9 || unit === 10 || unit === 13 || (unit >= 32 && unit !== 127);
    })
  );
}

const guidedProfileSchema = z.strictObject({
  appearance: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  personality: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  backstory: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  goals: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  relationships: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  speech: textField(GUIDED_INITIAL_LIMITS.field).optional()
});

const draftIdSchema = z.string().max(70).regex(/^draft_[A-Za-z0-9-]{6,64}$/);

const guidedCharacterSchema = z.strictObject({
  draftId: draftIdSchema,
  name: textField(GUIDED_INITIAL_LIMITS.name, true),
  role: textField(GUIDED_INITIAL_LIMITS.role).optional(),
  description: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  motivations: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  notes: textField(GUIDED_INITIAL_LIMITS.field).optional(),
  profile: guidedProfileSchema.optional(),
  studioMetadata: characterStudioMetadataSchema.optional()
});

const guidedInitialInputSchema = z.strictObject({
  title: textField(GUIDED_INITIAL_LIMITS.title, true),
  premise: textField(GUIDED_INITIAL_LIMITS.premise, true),
  tone: textField(GUIDED_INITIAL_LIMITS.tone, true),
  studioMetadata: bookStudioMetadataSchema.optional(),
  cast: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("skip") }),
    z.strictObject({
      mode: z.literal("cards"),
      cards: z.array(guidedCharacterSchema).min(1).max(GUIDED_INITIAL_LIMITS.cards)
    })
  ])
});

const assignmentSchema = z.strictObject({
  bookId: z.string().max(133).regex(/^book_[A-Za-z0-9-]{6,128}$/),
  characters: z.array(z.strictObject({
    draftId: draftIdSchema,
    characterId: z.string().max(133).regex(/^char_[A-Za-z0-9-]{6,128}$/)
  })).max(GUIDED_INITIAL_LIMITS.cards),
  now: z.string().max(40)
});

/**
 * This boundary takes finite, decoded plain JSON data, not JS Proxies or a hostile wire decoder.
 * A future host must bound the wire bytes before decoding, allocate its own IDs and time, and
 * enforce selected-library/transaction authority. Draft IDs are authoring-session correlation
 * only; they never become persistent character IDs. Reject sparse arrays, getters, non-JSON data,
 * duplicate object references and oversized/deep data before nested schema validation.
 */
function boundedData(value: unknown): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  const seen = new Set<object>();
  let nodes = 0;
  let textUnits = 0;
  while (pending.length) {
    const next = pending.pop();
    if (!next || ++nodes > GUIDED_INITIAL_LIMITS.nodes || next.depth > GUIDED_INITIAL_LIMITS.depth) return false;
    const item = next.value;
    if (typeof item === "string") {
      textUnits += item.length;
    } else if (item !== null && typeof item === "object") {
      if (seen.has(item)) return false;
      seen.add(item);
      const array = Array.isArray(item);
      const prototype = Object.getPrototypeOf(item);
      if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
      const keys = Reflect.ownKeys(item);
      if (keys.length + nodes + pending.length > GUIDED_INITIAL_LIMITS.nodes) return false;
      if (array && (item.length > GUIDED_INITIAL_LIMITS.arrayItems || keys.length !== item.length + 1)) return false;
      for (const key of keys) {
        if (typeof key !== "string") return false;
        if (array && key === "length") continue;
        if (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)) return false;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) return false;
        textUnits += key.length;
        pending.push({ value: descriptor.value, depth: next.depth + 1 });
      }
    } else if (item !== null && typeof item !== "boolean" &&
      !(typeof item === "number" && Number.isFinite(item))) return false;
    if (textUnits > GUIDED_INITIAL_LIMITS.textUnits) return false;
  }
  return true;
}

export type GuidedInitialBookResult =
  | { status: "prepared"; detail: BookDetail }
  | { status: "refused"; reason: "invalid-draft" | "invalid-host-assignment" };

/**
 * Construct a new complete in-memory BookDetail only. Cards are author-entered or explicitly
 * skipped; no blank card is invented/dropped. New metadata uses the merged strict portable
 * schemas; provider/device references remain intent, not a route. Existing BookMeta loose
 * extensions and ordinary create/open/update code are unchanged. The host must validate and
 * persist the complete prepared value under a separate atomic creation/recovery contract.
 */
export function prepareGuidedInitialBook(draft: unknown, hostAssignment: unknown): GuidedInitialBookResult {
  if (!boundedData(draft)) return { status: "refused", reason: "invalid-draft" };
  const checked = guidedInitialInputSchema.safeParse(draft);
  if (!checked.success) return { status: "refused", reason: "invalid-draft" };
  if (!boundedData(hostAssignment)) return { status: "refused", reason: "invalid-host-assignment" };
  const assigned = assignmentSchema.safeParse(hostAssignment);
  if (!assigned.success) return { status: "refused", reason: "invalid-host-assignment" };
  const input = checked.data;
  const host = assigned.data;
  const cards = input.cast.mode === "cards" ? input.cast.cards : [];
  const cardIds = new Set(cards.map((card) => card.draftId));
  if (cardIds.size !== cards.length) return { status: "refused", reason: "invalid-draft" };
  const byDraftId = new Map(host.characters.map((entry) => [entry.draftId, entry.characterId]));
  if (cards.length !== host.characters.length || byDraftId.size !== host.characters.length ||
      new Set(host.characters.map((entry) => entry.characterId)).size !== host.characters.length ||
      host.characters.some((entry) => !cardIds.has(entry.draftId))) {
    return { status: "refused", reason: "invalid-host-assignment" };
  }
  const characters = cards.map((card) => ({
    id: byDraftId.get(card.draftId),
    name: card.name.trim(),
    role: card.role ?? "",
    description: card.description ?? "",
    motivations: card.motivations ?? "",
    notes: card.notes ?? "",
    ...(card.profile && Object.keys(card.profile).length ? { guidedProfile: { version: 1, ...card.profile } } : {}),
    ...(card.studioMetadata && (card.studioMetadata.tags?.length || card.studioMetadata.voice)
      ? { studioMetadata: card.studioMetadata } : {})
  }));
  const parsed = bookSchema.safeParse({
    schemaVersion: SCHEMA_VERSION,
    id: host.bookId,
    title: input.title.trim(),
    description: input.premise,
    guidedSetup: { version: 1, tone: input.tone, cast: input.cast.mode },
    characters,
    ...(input.studioMetadata && (input.studioMetadata.tags?.length || input.studioMetadata.narrator)
      ? { studioMetadata: input.studioMetadata } : {}),
    createdAt: host.now,
    updatedAt: host.now
  });
  if (!parsed.success) return { status: "refused", reason: "invalid-host-assignment" };
  return { status: "prepared", detail: { book: parsed.data, chapters: [], chapterReadIssues: [] } };
}
