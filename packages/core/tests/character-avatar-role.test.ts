import { describe, expect, spyOn, test } from "bun:test";
import { LibraryService } from "../src/library/service";
import { characterSchema } from "../src/schema";
import { ImageStore } from "../src/images/store";
import { AVATAR_MANIFEST_CONTRACT, AVATAR_MANIFEST_SCHEMA_VERSION, IMAGE_SCHEMA_VERSION } from "../src/images/schema";
import { bookFilePath, imageFilePath, imageManifestPath, imagesPath } from "../src/library/paths";
import { createLibraryArchive } from "../src/archive/export";
import { archiveSourceFromBytes, importLibraryArchive } from "../src/archive/import";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const characterId = "char_avatar0001";

function png(): Uint8Array {
  return Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
}

async function fixture() {
  const port = new InMemoryLibraryPort();
  const env = { storage: port, runtime: port };
  const library = await LibraryService.open(env);
  const book = await library.createBook({ title: "Synthetic avatar roles" });
  await library.updateBook(book.id, { characters: [characterSchema.parse({ id: characterId, name: "Synthetic character" })] });
  const host = library.writeHost;
  const store = new ImageStore(env, host);
  const path = imageManifestPath(book.id);
  const snapshot = async () => store.readCharacterAvatar(book.id, characterId);
  const raw = async () => {
    const file = await port.readFile(path);
    if (!file) throw new Error("Missing fixture manifest");
    return JSON.parse(decoder.decode(file.bytes));
  };
  const save = async (imageId: string | null, altText = "") => {
    const before = await snapshot();
    return store.saveCharacterAvatar({
      bookId: book.id, characterId,
      expected: { bookHash: before.bookHash, manifestHash: before.manifestHash },
      avatar: imageId === null ? null : { imageId, altText }
    });
  };
  return { port, env, library, book, host, store, path, snapshot, raw, save };
}

describe("explicit character avatar roles", () => {
  test("V1 stays readable and writable until explicit role assignment; gallery and raw records survive replace, clear and ordinary V2 writes", async () => {
    const f = await fixture();
    const first = await f.store.addLocalPortrait(f.book.id, png());
    const second = await f.store.addLocalPortrait(f.book.id, png());
    await f.store.attachCharacter(f.book.id, first.id, characterId);
    await f.store.attachCharacter(f.book.id, second.id, characterId);
    const original = await f.port.readFile(f.path);
    if (!original) throw new Error("Missing gallery");
    const raw = await f.raw();
    expect(raw.schemaVersion).toBe(IMAGE_SCHEMA_VERSION);
    raw.futureGallery = { retained: "yes" };
    raw.images[0].futureImage = { retained: true };
    expect((await f.port.commitFile(f.path, encoder.encode(JSON.stringify(raw)), { kind: "sha256", value: original.sha256 })).status).toBe("written");
    expect((await f.snapshot()).avatar).toEqual({ status: "none" });
    expect((await f.save(null)).status).toBe("unchanged");
    const third = await f.store.addLocalPortrait(f.book.id, png());
    expect((await f.raw()).schemaVersion).toBe(IMAGE_SCHEMA_VERSION);
    expect((await f.raw()).images[0].futureImage).toEqual({ retained: true });

    const assigned = await f.save(first.id, "Author-selected portrait");
    if (assigned.status !== "saved") throw new Error("Avatar assignment refused");
    expect(assigned.snapshot.avatar).toMatchObject({ status: "ready", role: { characterId, imageId: first.id, altText: "Author-selected portrait" } });
    const v2 = await f.raw();
    expect(v2.schemaVersion).toBe(AVATAR_MANIFEST_SCHEMA_VERSION);
    expect(v2.avatarContract).toBe(AVATAR_MANIFEST_CONTRACT);
    expect(v2.avatars).toEqual([{ characterId, imageId: first.id, altText: "Author-selected portrait" }]);
    expect(v2.futureGallery).toEqual(raw.futureGallery);
    expect(v2.images[0].futureImage).toEqual(raw.images[0].futureImage);
    expect(v2.images.slice(0, 2).map((image: { characterId: string }) => image.characterId)).toEqual([characterId, characterId]);
    await expect(f.store.remove(f.book.id, first.id)).rejects.toMatchObject({ code: "invalid" });
    const before = await f.port.readFile(f.path);
    expect((await f.save(first.id, "Author-selected portrait")).status).toBe("unchanged");
    expect(await f.port.readFile(f.path)).toEqual(before);

    const replaced = await f.save(second.id, "Replacement portrait");
    expect(replaced.status).toBe("saved");
    // Ordinary gallery writes in V2 preserve the explicit role and original record metadata.
    await f.store.attachCharacter(f.book.id, third.id, characterId);
    expect((await f.raw()).avatars).toEqual([{ characterId, imageId: second.id, altText: "Replacement portrait" }]);
    expect((await f.raw()).images[0].futureImage).toEqual({ retained: true });
    const cleared = await f.save(null);
    if (cleared.status !== "saved") throw new Error("Avatar clear refused");
    expect(cleared.snapshot.avatar).toEqual({ status: "none" });
    expect((await f.raw()).schemaVersion).toBe(AVATAR_MANIFEST_SCHEMA_VERSION);
    expect((await f.raw()).avatars).toEqual([]);
    for (const record of [first, second, third]) expect((await f.store.read(f.book.id, record.id))?.bytes).toEqual(png());
  });

  test("role mapping and missing asset fallback survive an actual independent archive restore", async () => {
    const f = await fixture();
    const portrait = await f.store.addLocalPortrait(f.book.id, png());
    const result = await f.save(portrait.id, "A local portrait");
    expect(result.status).toBe("saved");
    const manifestBefore = await f.port.readFile(f.path);
    const bookBefore = await f.port.readFile(bookFilePath(f.book.id));
    const archive = await createLibraryArchive(f.env, { appVersion: "0.1.0" });
    const chunks: Uint8Array[] = [];
    for await (const chunk of archive.chunks) chunks.push(chunk);
    const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const target = new InMemoryLibraryPort();
    const imported = await importLibraryArchive(archiveSourceFromBytes(bytes), target, target);
    expect(imported.entries).toEqual(archive.manifest.entries);
    const targetEnv = { storage: target, runtime: target };
    const library = await LibraryService.open(targetEnv);
    const store = new ImageStore(targetEnv, library.writeHost);
    expect(await store.readCharacterAvatar(f.book.id, characterId)).toEqual(await f.snapshot());
    expect((await target.readFile(f.path))?.bytes).toEqual(manifestBefore?.bytes);
    expect((await target.readFile(f.path))?.sha256).toBe(manifestBefore?.sha256);
    expect(await f.port.readFile(f.path)).toEqual(manifestBefore);
    expect(await f.port.readFile(bookFilePath(f.book.id))).toEqual(bookBefore);
    // An external deletion is not an implicit replacement or role removal.
    await target.removeFile(imageFilePath(f.book.id, portrait.fileName));
    expect((await store.readCharacterAvatar(f.book.id, characterId)).avatar).toEqual({
      status: "missing", role: { characterId, imageId: portrait.id, altText: "A local portrait" }
    });
    expect((await target.readFile(f.path))?.bytes).toEqual(manifestBefore?.bytes);
    expect((await target.readFile(f.path))?.sha256).toBe(manifestBefore?.sha256);
    expect((await f.store.read(f.book.id, portrait.id))?.bytes).toEqual(png());
  });

  test("unknown V1 avatar extension, unsafe raw JSON and newer manifest never mutate known gallery", async () => {
    for (const variant of ["unknown", "rounded", "future", "duplicate"] as const) {
      const f = await fixture();
      const portrait = await f.store.addLocalPortrait(f.book.id, png());
      const file = await f.port.readFile(f.path);
      if (!file) throw new Error("Missing fixture manifest");
      const raw = await f.raw();
      const text = variant === "rounded" ? JSON.stringify(raw).replace("{", '{"future":9007199254740993,')
        : variant === "duplicate" ? JSON.stringify({ ...raw, images: [raw.images[0], raw.images[0]] })
          : variant === "future" ? JSON.stringify({ ...raw, schemaVersion: AVATAR_MANIFEST_SCHEMA_VERSION + 1 })
            : JSON.stringify({ ...raw, avatars: { unrelated: true } });
      const committed = await f.port.commitFile(f.path, encoder.encode(text), { kind: "sha256", value: file.sha256 });
      expect(committed.status).toBe("written");
      const before = await f.port.readFile(f.path);
      const commit = spyOn(f.port, "commitFile");
      try {
        if (variant === "future") await expect(f.snapshot()).rejects.toMatchObject({ code: "newer-schema" });
        else {
          expect((await f.store.list(f.book.id)).manifest.images.length).toBeGreaterThan(0);
          expect((await f.save(portrait.id)).status).toBe("refused");
          if (variant !== "unknown") await expect(f.store.attachCharacter(f.book.id, portrait.id, characterId)).rejects.toMatchObject({ code: "format" });
        }
        expect(commit).not.toHaveBeenCalled();
        expect(await f.port.readFile(f.path)).toEqual(before);
        expect((await f.port.readFile(imageFilePath(f.book.id, portrait.fileName)))?.bytes).toEqual(png());
      } finally {
        commit.mockRestore();
      }
    }
  });

  test("duplicate and case-aliased V1/V2 image paths remain visible but cannot move a referenced bitmap", async () => {
    for (const alias of ["exact", "case", "trailing-dot"] as const) {
      const f = await fixture();
      const portrait = await f.store.addLocalPortrait(f.book.id, png());
      const initial = await f.port.readFile(f.path);
      if (!initial) throw new Error("Missing original gallery");
      const initialRaw = await f.raw();
      const aliasId = "img_alias0001";
      const fileName = alias === "exact" ? portrait.fileName : alias === "case" ? portrait.fileName.toUpperCase() : `${portrait.fileName}.`;
      const aliased = { ...initialRaw.images[0], id: aliasId, fileName };
      const seed = async (bytes: Uint8Array) => {
        const current = await f.port.readFile(f.path);
        if (!current) throw new Error("Missing fixture gallery");
        expect((await f.port.commitFile(f.path, bytes, { kind: "sha256", value: current.sha256 })).status).toBe("written");
      };
      await seed(encoder.encode(JSON.stringify({ ...initialRaw, images: [...initialRaw.images, aliased] })));
      const v1 = await f.port.readFile(f.path);
      expect((await f.store.list(f.book.id)).manifest.images).toHaveLength(2);
      const move = spyOn(f.port, "moveFile");
      const commit = spyOn(f.port, "commitFile");
      try {
        await expect(f.store.remove(f.book.id, aliasId)).rejects.toMatchObject({ code: "format" });
        expect((await f.save(portrait.id)).status).toBe("refused");
        expect(move).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
        expect(await f.port.readFile(f.path)).toEqual(v1);
      } finally {
        move.mockRestore();
        commit.mockRestore();
      }
      // Restore the valid gallery, explicitly set its avatar, then import the ambiguous record.
      await seed(initial.bytes);
      expect((await f.save(portrait.id)).status).toBe("saved");
      const v2 = await f.raw();
      await seed(encoder.encode(JSON.stringify({ ...v2, images: [...v2.images, aliased] })));
      const ambiguous = await f.port.readFile(f.path);
      expect((await f.store.list(f.book.id)).manifest.images).toHaveLength(2);
      expect((await f.snapshot()).avatar).toEqual({ status: "refused" });
      const moveAgain = spyOn(f.port, "moveFile");
      const commitAgain = spyOn(f.port, "commitFile");
      try {
        await expect(f.store.remove(f.book.id, aliasId)).rejects.toMatchObject({ code: "format" });
        expect(moveAgain).not.toHaveBeenCalled();
        expect(commitAgain).not.toHaveBeenCalled();
        expect(await f.port.readFile(f.path)).toEqual(ambiguous);
        expect((await f.port.readFile(imageFilePath(f.book.id, portrait.fileName)))?.bytes).toEqual(png());
      } finally {
        moveAgain.mockRestore();
        commitAgain.mockRestore();
      }
    }
  });

  test("ambiguous book identity and cast never authorize an avatar mutation", async () => {
    for (const kind of ["duplicate-keys", "duplicate-character"] as const) {
      const f = await fixture();
      const portrait = await f.store.addLocalPortrait(f.book.id, png());
      const before = await f.snapshot();
      const path = bookFilePath(f.book.id);
      const original = await f.port.readFile(path);
      if (!original) throw new Error("Missing fixture book");
      const raw = JSON.parse(decoder.decode(original.bytes));
      const text = kind === "duplicate-keys"
        ? JSON.stringify(raw).replace("{", '{"id":"book_wrong0001","characters":[],')
        : JSON.stringify({ ...raw, characters: [raw.characters[0], raw.characters[0]] });
      const malformed = await f.port.commitFile(path, encoder.encode(text), { kind: "sha256", value: original.sha256 });
      if (malformed.status !== "written") throw new Error("Fixture seed failed");
      const manifest = await f.port.readFile(f.path);
      const commit = spyOn(f.port, "commitFile");
      try {
        await expect(f.store.saveCharacterAvatar({
          bookId: f.book.id, characterId, expected: { bookHash: malformed.snapshot.sha256, manifestHash: before.manifestHash },
          avatar: { imageId: portrait.id, altText: "Chosen" }
        })).rejects.toMatchObject({ code: kind === "duplicate-keys" ? "format" : "not-found" });
        expect(commit).not.toHaveBeenCalled();
        expect(await f.port.readFile(f.path)).toEqual(manifest);
        expect(await f.port.readFile(path)).toEqual(malformed.snapshot);
      } finally {
        commit.mockRestore();
      }
    }
  });

  test("one shared book queue prevents a local image add passing a prior owner and refuses avatar mutation without it", async () => {
    const f = await fixture();
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const blocker = f.host.withBook(f.book.id, async () => {
      enter();
      await hold;
    });
    await entered;
    const joined = spyOn(f.host, "withBook");
    const adding = f.store.addLocalPortrait(f.book.id, png());
    try {
      expect(joined).toHaveBeenCalledTimes(1);
      expect(joined.mock.calls[0]?.[0]).toBe(f.book.id);
      await Promise.resolve();
      expect(await f.port.listDirectory(imagesPath(f.book.id))).toEqual([]);
      expect(await f.port.readFile(f.path)).toBeNull();
    } finally {
      release();
      try {
        await blocker;
        await adding;
      } finally {
        joined.mockRestore();
      }
    }
    const portrait = await adding;
    const before = await f.snapshot();
    const disconnected = new ImageStore(f.env);
    await expect(disconnected.saveCharacterAvatar({
      bookId: f.book.id, characterId, expected: { bookHash: before.bookHash, manifestHash: before.manifestHash },
      avatar: { imageId: portrait.id, altText: "" }
    })).rejects.toMatchObject({ code: "invalid" });
    expect((await f.snapshot()).avatar).toEqual({ status: "none" });
  });

  test("incorrect asset acknowledgement retains possible bytes but creates no manifest record", async () => {
    const f = await fixture();
    const realCommit = f.port.commitFile.bind(f.port);
    const imagePrefix = imagesPath(f.book.id).join("/") + "/";
    let attempts = 0;
    const commit = spyOn(f.port, "commitFile").mockImplementation(async (path, bytes, expected) => {
      const result = await realCommit(path, bytes, expected);
      if (!path.join("/").startsWith(imagePrefix) || result.status !== "written") return result;
      attempts++;
      return { status: "written", snapshot: { ...result.snapshot, bytes: encoder.encode("Wrong acknowledgement") } };
    });
    try {
      await expect(f.store.addLocalPortrait(f.book.id, png())).rejects.toMatchObject({ code: "io" });
      expect(attempts).toBe(1);
    } finally {
      commit.mockRestore();
    }
    expect(await f.port.readFile(f.path)).toBeNull();
    const files = await f.port.listDirectory(imagesPath(f.book.id));
    expect(files).toHaveLength(1);
    const file = files[0];
    if (!file) throw new Error("Missing retained image bytes");
    expect((await f.port.readFile(imageFilePath(f.book.id, file.name)))?.bytes).toEqual(png());
  });

  test("real manifest CAS winner stays intact, and a queued book deletion cannot recreate the source", async () => {
    const f = await fixture();
    const portrait = await f.store.addLocalPortrait(f.book.id, png());
    const before = await f.snapshot();
    const input = {
      bookId: f.book.id, characterId, expected: { bookHash: before.bookHash, manifestHash: before.manifestHash },
      avatar: { imageId: portrait.id, altText: "Chosen" }
    };
    const winner = encoder.encode(JSON.stringify({ ...await f.raw(), externalGalleryChange: true }));
    const realCommit = f.port.commitFile.bind(f.port);
    let attempts = 0;
    const commit = spyOn(f.port, "commitFile").mockImplementation(async (path, bytes, expected) => {
      if (path.join("/") === f.path.join("/")) {
        attempts++;
        expect((await realCommit(path, winner, { kind: "any" })).status).toBe("written");
      }
      return realCommit(path, bytes, expected);
    });
    try {
      expect(await f.store.saveCharacterAvatar(input)).toEqual({ status: "stale" });
      expect(attempts).toBe(1);
    } finally {
      commit.mockRestore();
    }
    expect((await f.port.readFile(f.path))?.bytes).toEqual(winner);
    expect((await f.snapshot()).avatar).toEqual({ status: "none" });
    const refreshed = await f.snapshot();
    // Both use the same book queue. The avatar write is admitted only after the earlier delete.
    const deletion = f.library.deleteBook(f.book.id);
    const saving = f.store.saveCharacterAvatar({
      ...input, expected: { bookHash: refreshed.bookHash, manifestHash: refreshed.manifestHash }
    });
    await expect(saving).rejects.toMatchObject({ code: "not-found" });
    await deletion;
    expect(await f.port.readFile(bookFilePath(f.book.id))).toBeNull();
    expect(await f.port.readFile(f.path)).toBeNull();
    expect(await f.port.listDirectory(imagesPath(f.book.id))).toEqual([]);
  });

  test("stale revisions, wrong character and uncertain publication never silently select or retry", async () => {
    const f = await fixture();
    const portrait = await f.store.addLocalPortrait(f.book.id, png());
    const before = await f.snapshot();
    const input = {
      bookId: f.book.id, characterId, expected: { bookHash: before.bookHash, manifestHash: before.manifestHash },
      avatar: { imageId: portrait.id, altText: "Chosen" }
    };
    await expect(f.store.saveCharacterAvatar({ ...input, characterId: "char_missing0001" })).rejects.toMatchObject({ code: "not-found" });
    expect(await f.store.saveCharacterAvatar({ ...input, expected: { ...input.expected, manifestHash: "0".repeat(64) } })).toEqual({ status: "stale" });
    expect((await f.snapshot()).avatar).toEqual({ status: "none" });
    const realCommit = f.port.commitFile.bind(f.port);
    let attempts = 0;
    const commit = spyOn(f.port, "commitFile").mockImplementation(async (path, bytes, expected) => {
      const result = await realCommit(path, bytes, expected);
      if (path.join("/") !== f.path.join("/")) return result;
      attempts++;
      expect(result.status).toBe("written");
      return { status: "changed", current: null, publication: "uncertain" };
    });
    try {
      expect(await f.store.saveCharacterAvatar(input)).toEqual({ status: "unresolved" });
      expect(attempts).toBe(1);
    } finally {
      commit.mockRestore();
    }
    expect((await f.snapshot()).avatar).toMatchObject({ status: "ready", role: { imageId: portrait.id } });
    expect((await f.store.read(f.book.id, portrait.id))?.bytes).toEqual(png());
    expect(await f.store.saveCharacterAvatar(input)).toEqual({ status: "stale" });
  });
});
