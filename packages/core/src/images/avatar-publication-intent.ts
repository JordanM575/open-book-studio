import { z } from "zod";
import { characterAvatarEditSchema, imageIdSchema } from "./schema";
import { toLibraryPath } from "../library/path";

/**
 * One device-local publication slot per book. It is excluded from a portable archive as
 * .studio metadata, not manuscript content. A pending or unverified slot cannot be reused.
 * No native source location, user-selected filename, preview ticket or secret is persisted.
 */
export { AVATAR_PIN_MAX_BYTES } from "../library/read-limits";
export const AVATAR_MANIFEST_WRITE_MAX_BYTES = 8 * 1024 * 1024;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const avatarPublicationPinSchema = z.strictObject({
  version: z.literal(1),
  state: z.enum(["pending", "saved"]),
  bookId: characterAvatarEditSchema.shape.bookId,
  characterId: characterAvatarEditSchema.shape.characterId,
  expected: characterAvatarEditSchema.shape.expected,
  asset: z.strictObject({
    id: imageIdSchema,
    sha256: hash,
    width: z.number().int().positive().max(2048),
    height: z.number().int().positive().max(2048),
    bytes: z.number().int().positive().max(2 * 1024 * 1024)
  }),
  manifestHash: hash
});
export type AvatarPublicationPin = z.infer<typeof avatarPublicationPinSchema>;

export const avatarPinDirectory = () => toLibraryPath([".studio", "avatar-intents"]);
export const avatarPinPath = (bookId: string) => toLibraryPath([...avatarPinDirectory(), bookId + ".json"]);
