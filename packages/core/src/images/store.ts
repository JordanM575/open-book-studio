import { LibraryError } from "../library/errors";
import type { AvatarPublicationIntent } from "./avatar-picker-attempt";
import {
  AVATAR_PIN_MAX_BYTES, AVATAR_MANIFEST_WRITE_MAX_BYTES, avatarPublicationPinSchema,
  avatarPinDirectory, avatarPinPath, type AvatarPublicationPin
} from "./avatar-publication-intent";
import { libraryPathToArchivePath, toLibraryPath } from "../library/path";
import type { CommitFileResult, FileExpectation, LibraryEnvironment, LibraryFileSnapshot, LibraryPath, LibraryWriteHost } from "../library/port";
import { readHistoryEnvelope } from "../library/history";
import { rewrite, sameValue } from "../library/book-merge";
import { bookFilePath, imageFilePath, imagesPath, imageManifestPath, trashPath } from "../library/paths";
import { assertBookWritable, assertSchemaVersion } from "../library/schema-guard";
import { bookSchema } from "../schema";
import { noteMovedPrefix, noteRemovedFiles, noteWrittenFiles } from "../sync/journal";
import {
  IMAGE_SCHEMA_VERSION,
  AVATAR_MANIFEST_SCHEMA_VERSION,
  AVATAR_MANIFEST_CONTRACT,
  avatarManifestSchema,
  characterAvatarEditSchema,
  type CharacterAvatarEdit,
  type CharacterAvatarRole,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_PROMPT,
  imageExtension,
  imageManifestSchema,
  inspectImage,
  inspectPngContainer,
  type ImageKind,
  type ImageManifest,
  type ImageRecord,
  type ImageSource
} from "./schema";

export const MAX_LOCAL_PORTRAIT_BYTES = 2 * 1024 * 1024;
export const MAX_LOCAL_PORTRAIT_DIMENSION = 2048;

export interface ImageList {
  manifest: ImageManifest;
  warning: string | null;
}

export interface AddImageInput {
  bytes: Uint8Array;
  kind: ImageKind;
  prompt: string;
  provider: string;
  model: string;
  size?: string;
  /** `cutout` is legacy: an older manifest may hold one and it still reads, but nothing writes it (D-158). */
  source?: Exclude<ImageSource, "cutout">;
  costUsd?: number | null;
  revisedPrompt?: string | null;
  confidence?: number | null;
  characterId?: string | null;
}

export interface StoredImage {
  record: ImageRecord;
  bytes: Uint8Array;
}

interface ManifestState {
  manifest: ImageManifest;
  hash: string | null;
  warning: string | null;
  raw: Record<string, unknown> | null;
  avatars: CharacterAvatarRole[];
}

/** Read projection only: no file path, raw manifest fields, or decoded pixel claim. */
export type CharacterAvatarView =
  | { status: "none" | "refused" }
  | { status: "missing"; role: CharacterAvatarRole }
  | { status: "ready"; role: CharacterAvatarRole; image: Pick<ImageRecord, "id" | "mimeType" | "width" | "height" | "bytes" | "sha256"> };

export interface CharacterAvatarSnapshot {
  bookId: string;
  characterId: string;
  bookHash: string;
  manifestHash: string | null;
  avatar: CharacterAvatarView;
}

export type CharacterAvatarSaveResult =
  | { status: "saved" | "unchanged"; snapshot: CharacterAvatarSnapshot }
  | { status: "stale" | "unresolved" | "refused" };

type ManifestPublication =
  | { status: "saved"; hash: string }
  | { status: "stale" | "unresolved" };

/**
 * The author-owned image store. The manifest is source, the files are source, and the library port
 * is the only writer. Desktop operations join the shared book writer; the disconnected legacy
 * fixture path remains available. Unconfirmed new asset publication retains bytes for recovery.
 */
export class ImageStore {
  private readonly writes = new Map<string, Promise<unknown>>();
  private notedDeviceId: string | null = null;

  constructor(private readonly env: LibraryEnvironment, private readonly host?: LibraryWriteHost) {}

  /**
   * Fold this store's writes into the sync baseline so the next drift scan reads them as local.
   * Best-effort: the device id resolves lazily and a note failure never fails the write.
   */
  private async noteFiles(input: { written: string[]; removed: string[] }): Promise<void> {
    if (this.host) return; // The shared checked writer owns the journal for commits.
    try {
      this.notedDeviceId ??= (await this.env.storage.deviceInfo()).id;
      const now = this.env.runtime.now();
      await noteWrittenFiles({ storage: this.env.storage, deviceId: this.notedDeviceId, paths: input.written, now });
      await noteRemovedFiles({ storage: this.env.storage, deviceId: this.notedDeviceId, paths: input.removed, now });
    } catch {
      // Detection degrades to a reviewable report.
    }
  }

  async list(bookId: string): Promise<ImageList> {
    const state = await this.readManifest(bookId);
    return { manifest: state.manifest, warning: state.warning };
  }

  async read(bookId: string, imageId: string): Promise<StoredImage | null> {
    const state = await this.readManifest(bookId);
    const record = state.manifest.images.find((image) => image.id === imageId);
    if (!record) return null;
    const snapshot = await this.env.storage.readFile(imageFilePath(bookId, record.fileName));
    if (!snapshot) {
      throw new LibraryError("not-found", `The image file ${record.fileName} is missing from this book.`);
    }
    if (snapshot.bytes.byteLength !== record.bytes || snapshot.sha256 !== record.sha256) {
      throw new LibraryError("format", `The image file ${record.fileName} changed outside the studio.`);
    }
    return { record, bytes: snapshot.bytes };
  }

  async add(bookId: string, input: AddImageInput): Promise<ImageRecord> {
    return this.addImage(bookId, input, false);
  }

  /** Import a bounded, author-selected local PNG into the character gallery, without attaching it.
   * This checks container integrity, not decoded pixels. No filename, URL or provider is accepted.
   */
  async addLocalPortrait(bookId: string, bytes: Uint8Array): Promise<ImageRecord> {
    if (!bytes.byteLength || bytes.byteLength > MAX_LOCAL_PORTRAIT_BYTES) {
      throw new LibraryError("invalid", "A local portrait PNG must be between 1 byte and 2 MiB.");
    }
    // Own the validated bytes before any await, including a shared or later-mutated input view.
    const owned = new Uint8Array(bytes);
    const inspection = inspectPngContainer(owned);
    if (!inspection) throw new LibraryError("format", "That portrait is not a complete PNG container.");
    if (inspection.width > MAX_LOCAL_PORTRAIT_DIMENSION || inspection.height > MAX_LOCAL_PORTRAIT_DIMENSION) {
      throw new LibraryError("invalid", "A local portrait PNG must be at most 2048 by 2048 pixels.");
    }
    return this.addImage(bookId, {
      bytes: owned,
      kind: "character",
      source: "imported",
      prompt: "",
      provider: "local",
      model: "local-file",
      characterId: null,
      costUsd: null
    }, true);
  }

  private async addImage(bookId: string, input: AddImageInput, requireExistingBook: boolean): Promise<ImageRecord> {
    return this.serialize(bookId, async () => {
      if (requireExistingBook) await this.assertExistingBook(bookId);
      if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new LibraryError("invalid", "The image must be between 1 byte and 20 MB.");
      }
      if (input.prompt.length > MAX_IMAGE_PROMPT) {
        throw new LibraryError("invalid", `The prompt must be at most ${MAX_IMAGE_PROMPT.toLocaleString()} characters.`);
      }
      const inspection = inspectImage(input.bytes);
      if (!inspection) {
        throw new LibraryError("format", "That file is not a complete PNG, WebP or JPEG image.");
      }

      const state = await this.readManifest(bookId);
      if (state.warning) {
        throw new LibraryError(
          "format",
          "The image manifest is unreadable. Repair or remove images.json before adding an image."
        );
      }
      const id = this.env.runtime.newId("img");
      const fileName = `${id}.${imageExtension(inspection.format)}`;
      await this.env.storage.ensureDirectory(imagesPath(bookId));
      const imagePath = imageFilePath(bookId, fileName);
      const intendedHash = await this.env.runtime.sha256(input.bytes);
      const written = await this.commitFile(imagePath, input.bytes, { kind: "absent" });
      if (written.status !== "written") {
        if ((requireExistingBook || this.host) && written.publication === "uncertain") {
          throw new LibraryError("io", requireExistingBook
            ? "The portrait file could not be confirmed. Possible bytes were retained; inspect the library before another import."
            : "The image file could not be confirmed. Possible bytes were retained; inspect the library before another image operation.");
        }
        throw new LibraryError("io", "The image file could not be written. Nothing was added.");
      }
      // A written acknowledgement alone does not establish exact bytes. Retain possible
      // bytes, but never publish a manifest record for an unverified asset.
      const matches = (snapshot: LibraryFileSnapshot | null) => snapshot !== null &&
        snapshot.sha256 === intendedHash && snapshot.bytes.length === input.bytes.length &&
        snapshot.bytes.every((byte, index) => byte === input.bytes[index]);
      if (!matches(written.snapshot) || !matches(await this.env.storage.readFile(imagePath))) {
        throw new LibraryError("io", "The image file could not be confirmed. Possible bytes were retained; inspect the library before another image operation.");
      }
      await this.noteFiles({
        written: [libraryPathToArchivePath(imagePath)],
        removed: []
      });

      const record: ImageRecord = {
        id,
        kind: input.kind,
        chapterId: null,
        characterId: input.characterId ?? null,
        fileName,
        mimeType: inspection.mimeType,
        width: inspection.width,
        height: inspection.height,
        bytes: input.bytes.byteLength,
        sha256: written.snapshot.sha256,
        prompt: input.prompt,
        provider: input.provider,
        model: input.model,
        size: input.size ?? "",
        source: input.source ?? "generated",
        createdAt: this.env.runtime.now(),
        cutoutOf: null,
        costUsd: input.costUsd ?? null,
        revisedPrompt: input.revisedPrompt ?? null,
        confidence: input.confidence ?? null
      };
      const next: ImageManifest = {
        ...state.manifest,
        images: [...state.manifest.images, record]
      };
      try {
        await this.commitManifest(bookId, next, state);
      } catch (error) {
        if (requireExistingBook || this.host) {
          // A changed or thrown manifest result can follow publication. Even a known CAS loser
          // may have been observed by another writer. Never delete this local portrait on failure.
          throw new LibraryError("io", requireExistingBook
            ? "The portrait manifest could not be confirmed. Image bytes were retained; inspect the library before another import."
            : "The image manifest could not be confirmed. Image bytes were retained; inspect the library before another image operation.");
        }
        await this.env.storage.removeFile(imageFilePath(bookId, fileName)).catch(() => {});
        throw error;
      }
      return record;
    });
  }

  /** Attach one image to a chapter and detach any earlier image on that chapter. */
  async attach(bookId: string, imageId: string, chapterId: string): Promise<ImageRecord> {
    return this.serialize(bookId, async () => {
      const state = await this.readManifest(bookId);
      this.assertManifestWritable(state);
      const target = state.manifest.images.find((image) => image.id === imageId);
      if (!target) throw new LibraryError("not-found", "That image is not in this book.");
      const images = state.manifest.images.map((image) => {
        if (image.id === imageId) return { ...image, chapterId };
        if (image.chapterId === chapterId) return { ...image, chapterId: null };
        return image;
      });
      await this.commitManifest(bookId, { ...state.manifest, images }, state);
      return images.find((image) => image.id === imageId)!;
    });
  }

  /** Attach a character image, including an older library's cutout, to a cast member. */
  async attachCharacter(bookId: string, imageId: string, characterId: string): Promise<ImageRecord> {
    return this.serialize(bookId, async () => {
      const state = await this.readManifest(bookId);
      this.assertManifestWritable(state);
      const target = state.manifest.images.find((image) => image.id === imageId);
      if (!target) throw new LibraryError("not-found", "That image is not in this book.");
      if (target.kind !== "character") {
        throw new LibraryError("invalid", "Only a character image can be attached to a cast member.");
      }
      const images = state.manifest.images.map((image) =>
        image.id === imageId ? { ...image, characterId } : image
      );
      await this.commitManifest(bookId, { ...state.manifest, images }, state);
      return images.find((image) => image.id === imageId)!;
    });
  }

  /** Move an image file to the library trash and remove its record. */
  async remove(bookId: string, imageId: string): Promise<void> {
    await this.serialize(bookId, async () => {
      const state = await this.readManifest(bookId);
      this.assertManifestWritable(state);
      const target = state.manifest.images.find((image) => image.id === imageId);
      if (!target) throw new LibraryError("not-found", "That image is not in this book.");
      if (state.avatars.some((avatar) => avatar.imageId === imageId)) {
        throw new LibraryError("invalid", "Clear this character avatar before removing its image.");
      }
      const destination = `${this.env.runtime.now().replace(/[:.]/g, "-")}-${target.fileName}`;
      const folder = trashPath(bookId);
      const trashImages = toLibraryPath([...folder, "images"]);
      await this.env.storage.ensureDirectory(trashImages);
      const from = imageFilePath(bookId, target.fileName);
      const to = toLibraryPath([...trashImages, destination]);
      await this.moveFile(from, to);
      try {
        this.notedDeviceId ??= (await this.env.storage.deviceInfo()).id;
        await noteMovedPrefix({
          storage: this.env.storage,
          deviceId: this.notedDeviceId,
          from: libraryPathToArchivePath(from),
          to: libraryPathToArchivePath(to),
          now: this.env.runtime.now()
        });
      } catch {
        // Detection degrades to a reviewable report.
      }
      try {
        await this.commitManifest(
          bookId,
          { ...state.manifest, images: state.manifest.images.filter((image) => image.id !== imageId) },
          state
        );
      } catch (error) {
        await this.moveFile(to, from).catch(() => {});
        throw error;
      }
    });
  }

  /** Scoped read; no implicit latest-gallery image or file bytes leave this view. */
  async readCharacterAvatar(bookId: string, characterId: string): Promise<CharacterAvatarSnapshot> {
    const bookHash = await this.avatarBookScope(bookId, characterId);
    const state = await this.readManifest(bookId);
    return {
      bookId, characterId, bookHash, manifestHash: state.hash,
      avatar: await this.projectAvatar(bookId, characterId, state)
    };
  }

  /**
   * One checked local portrait + role publication. Disconnected until a trusted native owner
   * supplies the #avatar-picker intent and an actual shared writer. Never chain add/assign:
   * both target files are prepared from one manifest revision inside one book queue.
   */
  async publishSelectedAvatar(intent: AvatarPublicationIntent): Promise<CharacterAvatarSaveResult> {
    const host = this.host;
    const create = host?.createImmutableFile;
    // A new pin, bitmap or manifest must never overwrite a file created by another
    // process after preflight. Adapters without actual exclusive creation refuse up front.
    if (!host || typeof create !== "function" || typeof intent.isCurrent !== "function") return { status: "refused" };
    const check = intent.isCurrent;
    const current = () => { try { return check() === true; } catch { return false; } };
    const { bookId, characterId } = intent.visit;
    const expected = characterAvatarEditSchema.shape.expected.safeParse(intent.expected);
    const preview = { ...intent.preview };
    const altText = intent.altText;
    if (!expected.success || !current() ||
        !characterAvatarEditSchema.shape.bookId.safeParse(bookId).success ||
        !characterAvatarEditSchema.shape.characterId.safeParse(characterId).success ||
        !characterAvatarEditSchema.shape.avatar.unwrap().shape.altText.safeParse(altText).success ||
        !(intent.bytes instanceof Uint8Array) || intent.bytes.byteLength === 0 ||
        intent.bytes.byteLength > MAX_LOCAL_PORTRAIT_BYTES) return { status: "refused" };
    const owned = new Uint8Array(intent.bytes);
    const inspection = inspectPngContainer(owned);
    if (!inspection || inspection.width > MAX_LOCAL_PORTRAIT_DIMENSION ||
        inspection.height > MAX_LOCAL_PORTRAIT_DIMENSION || preview.width !== inspection.width ||
        preview.height !== inspection.height || preview.byteLength !== owned.length ||
        typeof preview.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(preview.sha256)) return { status: "refused" };
    let pinEntered = false;
    try {
      return await this.serialize(bookId, async (): Promise<CharacterAvatarSaveResult> => {
        if (!current()) return { status: "stale" };
        const bookHash = await this.avatarBookScope(bookId, characterId);
        const state = await this.readManifest(bookId, AVATAR_MANIFEST_WRITE_MAX_BYTES);
        if (!current() || bookHash !== expected.data.bookHash || state.hash !== expected.data.manifestHash) return { status: "stale" };
        if (state.warning || (state.manifest.schemaVersion === IMAGE_SCHEMA_VERSION && state.raw &&
            (Object.hasOwn(state.raw, "avatars") || Object.hasOwn(state.raw, "avatarContract")))) return { status: "refused" };
        if (await this.env.runtime.sha256(owned) !== preview.sha256 || !current()) return { status: "refused" };

        // A saved receipt may be replaced only if its current manifest and exact role/asset
        // remain independently verifiable. Unknown, changed, malformed or pending pins block.
        const pinPath = avatarPinPath(bookId);
        let previous: LibraryFileSnapshot | null;
        try { previous = await this.env.storage.readFile(pinPath, { maxBytes: AVATAR_PIN_MAX_BYTES }); }
        catch { return { status: "unresolved" }; }
        if (previous) {
          let prior: AvatarPublicationPin;
          try {
            const source = new TextDecoder("utf-8", { fatal: true }).decode(previous.bytes);
            const raw = JSON.parse(source);
            if (await this.env.runtime.sha256(previous.bytes) !== previous.sha256 ||
                !sameValue(readHistoryEnvelope(`---\n${source}\n---\n`).metadata, raw)) return { status: "unresolved" };
            prior = avatarPublicationPinSchema.parse(raw);
          } catch { return { status: "unresolved" }; }
          if (prior.state !== "saved" || prior.bookId !== bookId || prior.manifestHash !== state.hash) return { status: "unresolved" };
          const priorRole = state.avatars.find((role) => role.characterId === prior.characterId && role.imageId === prior.asset.id);
          const priorAsset = priorRole ? await this.verifiedAvatarImage(bookId, state, prior.asset.id) : null;
          if (!priorAsset || priorAsset.sha256 !== prior.asset.sha256 || priorAsset.bytes !== prior.asset.bytes ||
              priorAsset.width !== prior.asset.width || priorAsset.height !== prior.asset.height) return { status: "unresolved" };
          try { await this.avatarBookScope(bookId, prior.characterId); }
          catch { return { status: "unresolved" }; }
        }

        const id = this.env.runtime.newId("img");
        const edit = characterAvatarEditSchema.safeParse({ bookId, characterId, expected: expected.data, avatar: { imageId: id, altText } });
        const fileName = id + ".png";
        if (!edit.success || state.manifest.images.some((image) => image.id === id ||
            image.fileName.toLowerCase() === fileName.toLowerCase())) return { status: "refused" };
        const record: ImageRecord = {
          id, kind: "character", chapterId: null, characterId: null, fileName,
          mimeType: "image/png", width: inspection.width, height: inspection.height,
          bytes: owned.length, sha256: preview.sha256, prompt: "", provider: "local",
          model: "local-file", size: "", source: "imported", createdAt: this.env.runtime.now(),
          cutoutOf: null, costUsd: null, revisedPrompt: null, confidence: null
        };
        const role: CharacterAvatarRole = { characterId, imageId: id, altText };
        const avatars = state.avatars.some((entry) => entry.characterId === characterId)
          ? state.avatars.map((entry) => entry.characterId === characterId ? role : entry)
          : [...state.avatars, role];
        const manifest: ImageManifest = { ...state.manifest, schemaVersion: AVATAR_MANIFEST_SCHEMA_VERSION,
          images: [...state.manifest.images, record] };
        if (!avatarManifestSchema.safeParse({ ...manifest, avatarContract: AVATAR_MANIFEST_CONTRACT, avatars }).success) return { status: "refused" };
        const manifestBytes = this.manifestBytes(manifest, state, avatars);
        if (manifestBytes.length > AVATAR_MANIFEST_WRITE_MAX_BYTES) return { status: "refused" };
        const manifestHash = await this.env.runtime.sha256(manifestBytes);
        const pin = avatarPublicationPinSchema.parse({ version: 1, state: "pending", bookId, characterId,
          expected: expected.data, asset: { id, sha256: preview.sha256, width: record.width, height: record.height, bytes: record.bytes },
          manifestHash });
        const pinBytes = new TextEncoder().encode(JSON.stringify(pin) + "\n");
        const pinHash = await this.env.runtime.sha256(pinBytes);
        const exact = (snapshot: LibraryFileSnapshot | null, bytes: Uint8Array, hash: string) =>
          snapshot !== null && snapshot.sha256 === hash && snapshot.bytes.length === bytes.length &&
          snapshot.bytes.every((byte, index) => byte === bytes[index]);
        const commit = async (path: LibraryPath, bytes: Uint8Array, hash: string, expectation: FileExpectation) => {
          if (!current()) return false;
          const result = expectation.kind === "absent"
            ? await create.call(host, path, bytes, current)
            : await host.commitFile(path, bytes, expectation, current);
          return result.status === "written" && exact(result.snapshot, bytes, hash) &&
            exact(await this.env.storage.readFile(path, { maxBytes: bytes.length }), bytes, hash);
        };
        const stillBase = async () => {
          const liveBook = await this.avatarBookScope(bookId, characterId);
          const liveManifest = await this.readManifest(bookId, AVATAR_MANIFEST_WRITE_MAX_BYTES);
          return current() && liveBook === bookHash && !liveManifest.warning && liveManifest.hash === state.hash;
        };
        if (!(await stillBase())) return { status: "stale" };
        await this.env.storage.ensureDirectory(avatarPinDirectory());
        if (!current()) return { status: "stale" };
        // From this point any unknown publication retains the pin/asset. No deletion, replay
        // or retry, even if the next target check definitely refuses. Existing pin/manifest
        // replacement uses the adapter's expected-hash check, not a cross-process transaction.
        pinEntered = true;
        if (!(await commit(pinPath, pinBytes, pinHash, previous ? { kind: "sha256", value: previous.sha256 } : { kind: "absent" }))) {
          return { status: "unresolved" };
        }
        const stillPinnedBase = async () => await stillBase() &&
          exact(await this.env.storage.readFile(pinPath, { maxBytes: AVATAR_PIN_MAX_BYTES }), pinBytes, pinHash) && current();
        if (!(await stillPinnedBase())) return { status: "unresolved" };
        await this.env.storage.ensureDirectory(imagesPath(bookId));
        if (!(await stillPinnedBase())) return { status: "unresolved" };
        const imagePath = imageFilePath(bookId, fileName);
        if (!(await commit(imagePath, owned, preview.sha256, { kind: "absent" }))) return { status: "unresolved" };
        if (!(await stillPinnedBase()) ||
            !exact(await this.env.storage.readFile(imagePath, { maxBytes: MAX_LOCAL_PORTRAIT_BYTES }), owned, preview.sha256) ||
            !current()) return { status: "unresolved" };
        if (!(await commit(imageManifestPath(bookId), manifestBytes, manifestHash,
          state.hash ? { kind: "sha256", value: state.hash } : { kind: "absent" }))) return { status: "unresolved" };

        const verified = async (): Promise<CharacterAvatarSnapshot | null> => {
          const liveBook = await this.avatarBookScope(bookId, characterId);
          const liveManifest = await this.readManifest(bookId, AVATAR_MANIFEST_WRITE_MAX_BYTES);
          const avatar = await this.projectAvatar(bookId, characterId, liveManifest);
          if (!current() || liveBook !== bookHash || liveManifest.hash !== manifestHash ||
              avatar.status !== "ready" || avatar.role.imageId !== id || avatar.role.altText !== altText ||
              avatar.image.sha256 !== preview.sha256 || avatar.image.width !== record.width ||
              avatar.image.height !== record.height || avatar.image.bytes !== record.bytes) return null;
          return { bookId, characterId, bookHash: liveBook, manifestHash, avatar };
        };
        if (!(await verified())) return { status: "unresolved" };
        const terminalBytes = new TextEncoder().encode(JSON.stringify({ ...pin, state: "saved" }) + "\n");
        const terminalHash = await this.env.runtime.sha256(terminalBytes);
        if (!(await commit(pinPath, terminalBytes, terminalHash, { kind: "sha256", value: pinHash }))) return { status: "unresolved" };
        const snapshot = await verified();
        return snapshot ? { status: "saved", snapshot } : { status: "unresolved" };
      });
    } catch {
      return { status: pinEntered ? "unresolved" : "refused" };
    }
  }

  /** Only an explicit, expected-revision role assignment can upgrade a legacy gallery. */
  async saveCharacterAvatar(input: CharacterAvatarEdit): Promise<CharacterAvatarSaveResult> {
    const parsed = characterAvatarEditSchema.safeParse(input);
    if (!parsed.success) throw new LibraryError("invalid", "The character avatar edit is invalid.");
    if (!this.host) throw new LibraryError("invalid", "Character avatars require the shared book writer.");
    const edit = parsed.data;
    return this.serialize(edit.bookId, async () => {
      const bookHash = await this.avatarBookScope(edit.bookId, edit.characterId);
      const state = await this.readManifest(edit.bookId);
      if (bookHash !== edit.expected.bookHash || state.hash !== edit.expected.manifestHash) return { status: "stale" };
      if (state.warning) return { status: "refused" };
      // Never reinterpret a pre-existing unknown V1 field as our new role map.
      if (state.manifest.schemaVersion === IMAGE_SCHEMA_VERSION && state.raw &&
          (Object.hasOwn(state.raw, "avatars") || Object.hasOwn(state.raw, "avatarContract"))) return { status: "refused" };
      const old = state.avatars.find((role) => role.characterId === edit.characterId);
      const role = edit.avatar === null ? null : { characterId: edit.characterId, ...edit.avatar };
      if (role && !(await this.verifiedAvatarImage(edit.bookId, state, role.imageId))) return { status: "refused" };
      if (sameValue(old ?? null, role)) {
        return { status: "unchanged", snapshot: {
          bookId: edit.bookId, characterId: edit.characterId, bookHash, manifestHash: state.hash,
          avatar: await this.projectAvatar(edit.bookId, edit.characterId, state)
        } };
      }
      const avatars = role === null
        ? state.avatars.filter((entry) => entry.characterId !== edit.characterId)
        : old ? state.avatars.map((entry) => entry.characterId === edit.characterId ? role : entry)
          : [...state.avatars, role];
      const manifest = { ...state.manifest, schemaVersion: AVATAR_MANIFEST_SCHEMA_VERSION };
      if (!avatarManifestSchema.safeParse({ ...manifest, avatarContract: AVATAR_MANIFEST_CONTRACT, avatars }).success) {
        return { status: "refused" };
      }
      // This recheck narrows the preflight window; external sync is not a cross-file transaction.
      if (await this.avatarBookScope(edit.bookId, edit.characterId) !== bookHash) return { status: "stale" };
      const result = await this.publishManifest(edit.bookId, manifest, state, avatars);
      if (result.status !== "saved") return result;
      const saved = { ...state, manifest, avatars, hash: result.hash };
      return { status: "saved", snapshot: {
        bookId: edit.bookId, characterId: edit.characterId, bookHash, manifestHash: result.hash,
        avatar: await this.projectAvatar(edit.bookId, edit.characterId, saved)
      } };
    });
  }

  private async avatarBookScope(bookId: string, characterId: string): Promise<string> {
    if (!characterAvatarEditSchema.shape.bookId.safeParse(bookId).success ||
        !characterAvatarEditSchema.shape.characterId.safeParse(characterId).success) {
      throw new LibraryError("invalid", "The character avatar identity is invalid.");
    }
    const path = bookFilePath(bookId);
    const snapshot = await this.env.storage.readFile(path);
    if (!snapshot) throw new LibraryError("not-found", "The avatar's book is not in this library.");
    let raw: unknown;
    try {
      const source = new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes);
      raw = JSON.parse(source);
      if (!sameValue(readHistoryEnvelope(`---\n${source}\n---\n`).metadata, raw)) throw new Error("Ambiguous book");
    } catch {
      throw new LibraryError("format", "The avatar's saved book metadata cannot be verified safely.");
    }
    assertSchemaVersion((raw as { schemaVersion?: unknown } | null)?.schemaVersion, libraryPathToArchivePath(path));
    const parsed = bookSchema.safeParse(raw);
    if (!parsed.success || parsed.data.id !== bookId || await this.env.runtime.sha256(snapshot.bytes) !== snapshot.sha256) {
      throw new LibraryError("format", "The avatar's saved book identity or revision could not be verified.");
    }
    if (parsed.data.characters.filter((character) => character.id === characterId).length !== 1) {
      throw new LibraryError("not-found", "The avatar needs a unique saved character in this book.");
    }
    return snapshot.sha256;
  }

  private async verifiedAvatarImage(bookId: string, state: ManifestState, imageId: string): Promise<ImageRecord | null> {
    const records = state.manifest.images.filter((record) => record.id === imageId);
    const record = records.length === 1 ? records[0] : undefined;
    if (!record || record.kind !== "character" || record.source !== "imported" || record.mimeType !== "image/png" ||
        record.provider !== "local" || record.model !== "local-file" || record.bytes > MAX_LOCAL_PORTRAIT_BYTES) return null;
    try {
      const snapshot = await this.env.storage.readFile(imageFilePath(bookId, record.fileName), { maxBytes: MAX_LOCAL_PORTRAIT_BYTES });
      if (!snapshot || snapshot.bytes.length !== record.bytes || snapshot.sha256 !== record.sha256 ||
          await this.env.runtime.sha256(snapshot.bytes) !== record.sha256) return null;
      const inspection = inspectPngContainer(snapshot.bytes);
      if (!inspection || inspection.width !== record.width || inspection.height !== record.height ||
          inspection.width > MAX_LOCAL_PORTRAIT_DIMENSION || inspection.height > MAX_LOCAL_PORTRAIT_DIMENSION) return null;
      return record;
    } catch {
      return null;
    }
  }

  private async projectAvatar(bookId: string, characterId: string, state: ManifestState): Promise<CharacterAvatarView> {
    if (state.warning) return { status: "refused" };
    const role = state.avatars.find((entry) => entry.characterId === characterId);
    if (!role) return { status: "none" };
    const record = await this.verifiedAvatarImage(bookId, state, role.imageId);
    if (!record) return { status: "missing", role };
    const { id, mimeType, width, height, bytes, sha256 } = record;
    return { status: "ready", role, image: { id, mimeType, width, height, bytes, sha256 } };
  }

  private async assertExistingBook(bookId: string): Promise<void> {
    const path = bookFilePath(bookId);
    const snapshot = await this.env.storage.readFile(path);
    if (!snapshot) throw new LibraryError("not-found", "The portrait's book is not in this library.");
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(snapshot.bytes));
    } catch {
      throw new LibraryError("format", "The portrait's book metadata is not readable.");
    }
    assertSchemaVersion((raw as { schemaVersion?: unknown } | null)?.schemaVersion, libraryPathToArchivePath(path));
    const parsed = bookSchema.safeParse(raw);
    if (!parsed.success || parsed.data.id !== bookId) {
      throw new LibraryError("format", "The portrait's book metadata does not match this book.");
    }
  }

  private async readManifest(bookId: string, maxBytes?: number): Promise<ManifestState> {
    const snapshot = maxBytes === undefined
      ? await this.env.storage.readFile(imageManifestPath(bookId))
      : await this.env.storage.readFile(imageManifestPath(bookId), { maxBytes });
    const empty = { manifest: { schemaVersion: IMAGE_SCHEMA_VERSION, images: [] }, avatars: [], raw: null };
    if (!snapshot) return { ...empty, hash: null, warning: null };
    let parsed: unknown;
    const source = new TextDecoder().decode(snapshot.bytes);
    try {
      parsed = JSON.parse(source);
    } catch {
      return { ...empty, hash: snapshot.sha256, warning: "images.json is not valid JSON. The image files are still on disk." };
    }
    const version = (parsed as { schemaVersion?: unknown } | null)?.schemaVersion;
    const contract = (parsed as { avatarContract?: unknown } | null)?.avatarContract;
    if (typeof version === "number" && version > IMAGE_SCHEMA_VERSION &&
        (version !== AVATAR_MANIFEST_SCHEMA_VERSION || contract !== AVATAR_MANIFEST_CONTRACT)) {
      throw new LibraryError("newer-schema", "This book's image manifest was written by a newer version of Open Book Studio.");
    }
    const result = imageManifestSchema.safeParse(parsed);
    if (!result.success) {
      return { ...empty, hash: snapshot.sha256, warning: "images.json has an unexpected shape. The image files are still on disk." };
    }
    const raw = parsed as Record<string, unknown>;
    const roles = version === AVATAR_MANIFEST_SCHEMA_VERSION ? avatarManifestSchema.safeParse(parsed) : null;
    let warning: string | null = null;
    if (roles && !roles.success) warning = "images.json has an unexpected avatar role shape. The image files are still on disk.";
    if (new Set(result.data.images.map((image) => image.id)).size !== result.data.images.length) {
      warning = "images.json has duplicate image identities. Resolve them before editing.";
    }
    // File names are ASCII by schema. Case-insensitive volumes and Win32 trailing-dot names
    // can alias different records to one bitmap. Keep readable projections but refuse edits.
    const names = result.data.images.map((image) => image.fileName.toLowerCase());
    if (new Set(names).size !== names.length || names.some((name) =>
      name.endsWith(".") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(name))) {
      warning = "images.json has ambiguous or non-portable image file identities. Resolve them before editing.";
    }
    // Read the familiar gallery projection even if raw extension values cannot safely be rewritten.
    // A write requires a verified UTF-8, lossless JSON value with no duplicate mapping keys.
    try {
      const exact = new TextDecoder("utf-8", { fatal: true }).decode(snapshot.bytes);
      if (!sameValue(readHistoryEnvelope(`---\n${exact}\n---\n`).metadata, raw) ||
          await this.env.runtime.sha256(snapshot.bytes) !== snapshot.sha256) throw new Error("Unverified manifest");
    } catch {
      warning = "images.json contains values that cannot be round-tripped safely. The image files are still on disk.";
    }
    return {
      manifest: result.data, hash: snapshot.sha256, raw, warning,
      avatars: roles?.success ? roles.data.avatars : []
    };
  }

  private assertManifestWritable(state: ManifestState): void {
    if (state.warning) throw new LibraryError("format", "The image manifest cannot be rewritten safely.");
  }

  private manifestBytes(manifest: ImageManifest, state: ManifestState, avatars?: CharacterAvatarRole[]): Uint8Array {
    const oldImages = Array.isArray(state.raw?.images) ? state.raw.images as Array<Record<string, unknown>> : [];
    const rawById = new Map(oldImages.map((image) => [image.id, image]));
    const knownById = new Map(state.manifest.images.map((image) => [image.id, image]));
    const output: Record<string, unknown> = {
      ...state.raw,
      schemaVersion: manifest.schemaVersion,
      images: manifest.images.map((image) => rewrite(rawById.get(image.id), knownById.get(image.id), image))
    };
    if (avatars !== undefined) {
      const oldRoles = Array.isArray(state.raw?.avatars) ? state.raw.avatars as Array<Record<string, unknown>> : [];
      const rawRoles = new Map(oldRoles.map((role) => [role.characterId, role]));
      const knownRoles = new Map(state.avatars.map((role) => [role.characterId, role]));
      output.avatarContract = AVATAR_MANIFEST_CONTRACT;
      output.avatars = avatars.map((role) => rewrite(rawRoles.get(role.characterId), knownRoles.get(role.characterId), role));
    }
    return new TextEncoder().encode(`${JSON.stringify(output, null, 2)}\n`);
  }

  private async publishManifest(bookId: string, manifest: ImageManifest, state: ManifestState, avatars?: CharacterAvatarRole[]): Promise<ManifestPublication> {
    this.assertManifestWritable(state);
    const bytes = this.manifestBytes(manifest, state, avatars);
    const path = imageManifestPath(bookId);
    const hash = await this.env.runtime.sha256(bytes);
    const matches = (snapshot: LibraryFileSnapshot | null) => snapshot !== null && snapshot.sha256 === hash &&
      snapshot.bytes.length === bytes.length && snapshot.bytes.every((byte, index) => byte === bytes[index]);
    try {
      const result = await this.commitFile(path, bytes, state.hash ? { kind: "sha256", value: state.hash } : { kind: "absent" });
      if (result.status === "changed") return { status: result.publication === "uncertain" ? "unresolved" : "stale" };
      if (!matches(result.snapshot) || !matches(await this.env.storage.readFile(path))) return { status: "unresolved" };
      await this.noteFiles({ written: [libraryPathToArchivePath(path)], removed: [] });
      return { status: "saved", hash };
    } catch {
      return { status: "unresolved" };
    }
  }

  private async commitManifest(bookId: string, manifest: ImageManifest, state: ManifestState): Promise<void> {
    const result = await this.publishManifest(bookId, manifest, state);
    if (result.status !== "saved") {
      throw new LibraryError("io", result.status === "stale"
        ? "The image manifest changed before it was saved. Refresh the library."
        : "The image manifest publication could not be confirmed. Inspect the library before another write.");
    }
  }

  private commitFile(path: LibraryPath, bytes: Uint8Array, expected: FileExpectation): Promise<CommitFileResult> {
    return this.host ? this.host.commitFile(path, bytes, expected) : this.env.storage.commitFile(path, bytes, expected);
  }

  private moveFile(from: LibraryPath, to: LibraryPath): Promise<void> {
    return this.host ? this.host.moveFile(from, to) : this.env.storage.moveFile(from, to);
  }

  /** Production joins the existing book queue. Disconnected legacy fixtures use their own queue. */
  private serialize<T>(bookId: string, work: () => Promise<T>): Promise<T> {
    if (this.host) return this.host.withBook(bookId, work);
    const checked = async () => {
      await assertBookWritable(this.env.storage, bookId);
      return work();
    };
    const previous = this.writes.get(bookId) ?? Promise.resolve();
    const next = previous.then(checked, checked);
    this.writes.set(bookId, next);
    void next.finally(() => {
      if (this.writes.get(bookId) === next) this.writes.delete(bookId);
    }).catch(() => {});
    return next;
  }
}
