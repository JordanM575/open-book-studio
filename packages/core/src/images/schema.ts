import { z } from "zod";
import { isWellFormedScalarText } from "../unicode";

export const IMAGE_SCHEMA_VERSION = 1;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_PROMPT = 4_000;
export const IMAGE_KINDS = ["chapter", "character", "cover", "other"] as const;
export const IMAGE_SOURCES = ["generated", "imported", "cutout"] as const;
export const IMAGE_FORMATS = ["png", "webp", "jpeg"] as const;

export type ImageKind = (typeof IMAGE_KINDS)[number];
export type ImageSource = (typeof IMAGE_SOURCES)[number];
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

export const imageIdSchema = z.string().regex(/^img_[A-Za-z0-9-]{6,}$/, "invalid image id");
const chapterId = z.string().regex(/^ch_[A-Za-z0-9-]{6,}$/, "invalid chapter id").nullable().default(null);
const characterId = z.string().regex(/^char_[A-Za-z0-9-]{6,}$/, "invalid character id").nullable().default(null);
const isoDate = z.string().datetime({ offset: true }).or(z.string().datetime());

export const imageRecordSchema = z.object({
  id: imageIdSchema,
  kind: z.enum(IMAGE_KINDS),
  chapterId,
  characterId,
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "invalid image file name").max(200),
  mimeType: z.enum(["image/png", "image/webp", "image/jpeg"]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().positive().max(MAX_IMAGE_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  prompt: z.string().max(MAX_IMAGE_PROMPT).default(""),
  provider: z.string().min(1).max(40),
  model: z.string().min(1).max(200),
  size: z.string().max(40).default(""),
  source: z.enum(IMAGE_SOURCES),
  createdAt: isoDate,
  cutoutOf: imageIdSchema.nullable().default(null),
  costUsd: z.number().nonnegative().nullable().default(null),
  revisedPrompt: z.string().max(MAX_IMAGE_PROMPT).nullable().default(null),
  confidence: z.number().min(0).max(1).nullable().default(null)
});

export type ImageRecord = z.infer<typeof imageRecordSchema>;

export const imageManifestSchema = z.object({
  schemaVersion: z.number().int().positive(),
  images: z.array(imageRecordSchema).default([])
});

export type ImageManifest = z.infer<typeof imageManifestSchema>;

/** Version 1 remains the ordinary gallery format. Only explicit avatar assignment upgrades it. */
export const AVATAR_MANIFEST_SCHEMA_VERSION = 2;
export const AVATAR_MANIFEST_CONTRACT = "character-avatar-v1";
const avatarCharacterId = z.string().regex(/^char_[A-Za-z0-9-]{6,}$/);
const avatarBookId = z.string().regex(/^book_[A-Za-z0-9-]{6,}$/);
const avatarHash = z.string().regex(/^[a-f0-9]{64}$/);
const avatarAltText = z.string().max(256).refine((value) =>
  isWellFormedScalarText(value) && [...value].every((character) => {
    const unit = character.charCodeAt(0);
    return unit >= 32 && unit !== 127;
  })
);

export const characterAvatarRoleSchema = z.object({
  characterId: avatarCharacterId,
  imageId: imageIdSchema,
  altText: avatarAltText
});
export type CharacterAvatarRole = z.infer<typeof characterAvatarRoleSchema>;

/** A role is unique per character; gallery associations remain independent, including legacy ones. */
export const avatarManifestSchema = imageManifestSchema.extend({
  schemaVersion: z.literal(AVATAR_MANIFEST_SCHEMA_VERSION),
  avatarContract: z.literal(AVATAR_MANIFEST_CONTRACT),
  avatars: z.array(characterAvatarRoleSchema).max(256).refine((roles) =>
    new Set(roles.map((role) => role.characterId)).size === roles.length
  )
});

export const characterAvatarEditSchema = z.strictObject({
  bookId: avatarBookId,
  characterId: avatarCharacterId,
  expected: z.strictObject({ bookHash: avatarHash, manifestHash: avatarHash.nullable() }),
  avatar: z.strictObject({ imageId: imageIdSchema, altText: avatarAltText }).nullable()
});
export type CharacterAvatarEdit = z.infer<typeof characterAvatarEditSchema>;

export interface ImageInspection {
  format: ImageFormat;
  mimeType: "image/png" | "image/webp" | "image/jpeg";
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Detect the real format and dimensions from bytes. The manifest and the UI use this rather than
 * a client-supplied MIME type, because a wrong extension is a permanent library mistake.
 */
export function inspectImage(bytes: Uint8Array): ImageInspection | null {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_IMAGE_BYTES) return null;
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    if (bytes.byteLength < 24) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      format: "png",
      mimeType: "image/png",
      width: view.getUint32(16, false),
      height: view.getUint32(20, false)
    };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return jpegSize(bytes);
  }
  if (
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 4) === "WEBP" &&
    bytes.byteLength >= 30
  ) {
    return webpSize(bytes);
  }
  return null;
}

export function imageExtension(format: ImageFormat): string {
  return format === "jpeg" ? "jpg" : format;
}

export function imageMimeType(format: ImageFormat): ImageInspection["mimeType"] {
  switch (format) {
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "jpeg":
      return "image/jpeg";
  }
}

/**
 * Strict PNG container integrity for new bounded local intake; not a pixel-decode guarantee.
 * The legacy multimodal inspector remains header-compatible until its callers migrate.
 */
export function inspectPngContainer(bytes: Uint8Array): ImageInspection | null {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_IMAGE_BYTES ||
    !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return null;
  return pngContainer(bytes);
}

// Fixed-size table; each byte is visited once, bounded by MAX_IMAGE_BYTES. No pixel decode.
const PNG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function pngContainer(bytes: Uint8Array): ImageInspection | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0, bitDepth = 0, colorType = -1;
  let palette = false, idat = false, idatEnded = false, idatBytes = 0;
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    if (length > bytes.length - offset - 12) return null;
    const typeOffset = offset + 4;
    const data = offset + 8;
    const end = data + length;
    for (let i = typeOffset; i < data; i += 1) {
      const c = bytes[i]!;
      if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) return null;
    }
    if ((bytes[typeOffset + 2]! & 32) !== 0) return null;
    const type = ascii(bytes, typeOffset, 4);
    let crc = 0xffffffff;
    for (let i = typeOffset; i < end; i += 1) crc = PNG_CRC_TABLE[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8);
    if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(end, false)) return null;
    if (offset === PNG_SIGNATURE.length) {
      if (type !== "IHDR" || length !== 13) return null;
      width = view.getUint32(data, false);
      height = view.getUint32(data + 4, false);
      bitDepth = bytes[data + 8]!;
      colorType = bytes[data + 9]!;
      const depths = colorType === 0 ? [1, 2, 4, 8, 16] : colorType === 3 ? [1, 2, 4, 8] :
        colorType === 2 || colorType === 4 || colorType === 6 ? [8, 16] : [];
      if (!width || !height || width > 0x7fffffff || height > 0x7fffffff || !depths.includes(bitDepth) ||
        bytes[data + 10] !== 0 || bytes[data + 11] !== 0 || bytes[data + 12]! > 1) return null;
    } else if (type === "IHDR") return null;
    else if (type === "PLTE") {
      if (palette || idat || !length || length % 3 !== 0 || length > 768 || colorType === 0 || colorType === 4 ||
        (colorType === 3 && length / 3 > 2 ** bitDepth)) return null;
      palette = true;
    } else if (type === "IDAT") {
      if (idatEnded || (colorType === 3 && !palette)) return null;
      idat = true;
      idatBytes += length;
    } else if (type === "IEND") {
      if (length !== 0 || !idatBytes || end + 4 !== bytes.length) return null;
      return { format: "png", mimeType: "image/png", width, height };
    } else {
      // An unknown critical chunk prevents interpreting the image. Ancillary chunks may be skipped.
      if ((bytes[typeOffset]! & 32) === 0) return null;
      if (idat) idatEnded = true;
    }
    offset = end + 4;
  }
  return null;
}

function jpegSize(bytes: Uint8Array): ImageInspection | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = bytes[offset + 1] ?? 0;
    while (marker === 0xff && offset + 2 < bytes.byteLength) {
      offset += 1;
      marker = bytes[offset + 1] ?? 0;
    }
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.byteLength) return null;
    const length = view.getUint16(offset, false);
    if (length < 2 || offset + length > bytes.byteLength) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (offset + 7 > bytes.byteLength) return null;
      return {
        format: "jpeg",
        mimeType: "image/jpeg",
        height: view.getUint16(offset + 3, false),
        width: view.getUint16(offset + 5, false)
      };
    }
    offset += length;
  }
  return null;
}

function webpSize(bytes: Uint8Array): ImageInspection | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunk = ascii(bytes, 12, 4);
  if (chunk === "VP8X") {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { format: "webp", mimeType: "image/webp", width, height };
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f && bytes.byteLength >= 25) {
    const bits = view.getUint32(21, true);
    return {
      format: "webp",
      mimeType: "image/webp",
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1
    };
  }
  if (chunk === "VP8 " && bytes.byteLength >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return {
      format: "webp",
      mimeType: "image/webp",
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff
    };
  }
  return null;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let value = "";
  for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index] ?? 0);
  return value;
}
