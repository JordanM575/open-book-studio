import { createHash } from "node:crypto";
import { describe, expect, spyOn, test } from "bun:test";
import { createLibraryArchive } from "../src/archive/export";
import { archiveSourceFromBytes, importLibraryArchive } from "../src/archive/import";
import { inspectPngContainer, type ImageManifest } from "../src/images/schema";
import { ImageStore, MAX_LOCAL_PORTRAIT_BYTES, MAX_LOCAL_PORTRAIT_DIMENSION } from "../src/images/store";
import { LibraryService } from "../src/library/service";
import { bookFilePath, imageFilePath, imageManifestPath, imagesPath } from "../src/library/paths";
import { SCHEMA_VERSION } from "../src/schema";
import { InMemoryLibraryPort } from "./support/in-memory-port";

function png(): Uint8Array {
  return Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
}

function corruptPng(): Uint8Array {
  return Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==", "base64"));
}

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function reservedChunkContainer(): Uint8Array {
  const valid = png();
  // Ancillary type "texT" with its reserved third bit set and otherwise correct CRC.
  const chunk = Uint8Array.from([0, 0, 0, 0, 0x74, 0x65, 0x78, 0x54, 0, 0, 0, 0]);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, 8)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  new DataView(chunk.buffer).setUint32(8, (crc ^ 0xffffffff) >>> 0, false);
  const bytes = new Uint8Array(valid.length + chunk.length);
  bytes.set(valid.subarray(0, 33));
  bytes.set(chunk, 33);
  bytes.set(valid.subarray(33), 33 + chunk.length);
  return bytes;
}

function wideContainer(): Uint8Array {
  const bytes = png();
  const view = new DataView(bytes.buffer);
  view.setUint32(16, MAX_LOCAL_PORTRAIT_DIMENSION + 1, false);
  // Repair IHDR CRC independently. This is only a container fixture, not a decoded image.
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(12, 29)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  view.setUint32(29, (crc ^ 0xffffffff) >>> 0, false);
  return bytes;
}

async function fixture() {
  const port = new InMemoryLibraryPort();
  const env = { storage: port, runtime: port };
  const library = await LibraryService.open(env);
  const book = await library.createBook({ title: "Synthetic portrait gallery", description: "" });
  const store = new ImageStore(env);
  return { port, book, store };
}

async function existingGallery(store: ImageStore, bookId: string) {
  const first = await store.add(bookId, {
    bytes: png(), kind: "character", source: "imported", prompt: "", provider: "local", model: "local-file"
  });
  const second = await store.add(bookId, {
    bytes: png(), kind: "character", source: "imported", prompt: "", provider: "local", model: "local-file"
  });
  // Legacy gallery allows more than one associated image. New imports must not choose or detach one.
  return [
    await store.attachCharacter(bookId, first.id, "char_gallery0001"),
    await store.attachCharacter(bookId, second.id, "char_gallery0001")
  ];
}

describe("bounded local portrait intake", () => {
  test("rejects invalid containers, oversized dimensions and missing book before any write", async () => {
    const { port, book, store } = await fixture();
    const oversizedChunk = png();
    new DataView(oversizedChunk.buffer).setUint32(33, 0xffffffff, false);
    const missingIdat = new Uint8Array(45);
    missingIdat.set(png().subarray(0, 33));
    missingIdat.set(png().subarray(-12), 33);
    const trailing = new Uint8Array(png().length + 1);
    trailing.set(png());
    const commit = spyOn(port, "commitFile");
    const mkdir = spyOn(port, "ensureDirectory");
    try {
      expect(inspectPngContainer(png())).toEqual({ format: "png", mimeType: "image/png", width: 1, height: 1 });
      for (const invalid of [corruptPng(), png().subarray(0, -12), png().subarray(0, 20), oversizedChunk, missingIdat, trailing, reservedChunkContainer()]) {
        expect(inspectPngContainer(invalid)).toBeNull();
        await expect(store.addLocalPortrait(book.id, invalid)).rejects.toMatchObject({ code: "format" });
      }
      expect(inspectPngContainer(wideContainer())?.width).toBe(MAX_LOCAL_PORTRAIT_DIMENSION + 1);
      await expect(store.addLocalPortrait(book.id, wideContainer())).rejects.toMatchObject({ code: "invalid" });
      await expect(store.addLocalPortrait(book.id, new Uint8Array(MAX_LOCAL_PORTRAIT_BYTES + 1))).rejects.toMatchObject({ code: "invalid" });
      await expect(store.addLocalPortrait("book_missing0001", png())).rejects.toMatchObject({ code: "not-found" });
      expect(commit).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
    } finally {
      commit.mockRestore();
      mkdir.mockRestore();
    }
  });

  test("refuses malformed, mismatched or future book metadata before any portrait write", async () => {
    for (const kind of ["malformed", "mismatch", "future"] as const) {
      const { port, book, store } = await fixture();
      const path = bookFilePath(book.id);
      const before = await port.readFile(path);
      if (!before) throw new Error("Missing fixture book");
      const raw = JSON.parse(new TextDecoder().decode(before.bytes));
      const text = kind === "malformed" ? "{bad" : JSON.stringify(kind === "mismatch"
        ? { ...raw, id: "book_wrong0001" }
        : { ...raw, schemaVersion: SCHEMA_VERSION + 1 });
      const invalid = new TextEncoder().encode(text);
      expect((await port.commitFile(path, invalid, { kind: "sha256", value: before.sha256 })).status).toBe("written");
      const commit = spyOn(port, "commitFile");
      const mkdir = spyOn(port, "ensureDirectory");
      try {
        await expect(store.addLocalPortrait(book.id, png())).rejects.toMatchObject({
          code: kind === "future" ? "newer-schema" : "format"
        });
        expect(commit).not.toHaveBeenCalled();
        expect(mkdir).not.toHaveBeenCalled();
        expect((await port.readFile(path))?.bytes).toEqual(invalid);
        expect(await port.readFile(imageManifestPath(book.id))).toBeNull();
        expect(await port.listDirectory(imagesPath(book.id))).toEqual([]);
      } finally {
        commit.mockRestore();
        mkdir.mockRestore();
      }
    }
  });

  test("preserves existing gallery on a genuine manifest CAS conflict", async () => {
    const { port, book, store } = await fixture();
    const gallery = await existingGallery(store, book.id);
    const path = imageManifestPath(book.id);
    const before = await port.readFile(path);
    if (!before) throw new Error("Missing fixture manifest");
    const winning = JSON.parse(new TextDecoder().decode(before.bytes)) as ImageManifest;
    winning.images = winning.images.map((image) => image.id === gallery[0]?.id ? { ...image, prompt: "Concurrent author update" } : image);
    const winningBytes = new TextEncoder().encode(JSON.stringify(winning));
    const realCommit = port.commitFile.bind(port);
    let injected = false;
    const commit = spyOn(port, "commitFile").mockImplementation(async (target, bytes, expectation) => {
      if (!injected && target.join("/") === path.join("/")) {
        injected = true;
        expect((await realCommit(path, winningBytes, { kind: "sha256", value: before.sha256 })).status).toBe("written");
      }
      return realCommit(target, bytes, expectation);
    });
    try {
      await expect(store.addLocalPortrait(book.id, png())).rejects.toMatchObject({ code: "io" });
      expect(injected).toBe(true);
    } finally {
      commit.mockRestore();
    }
    expect((await port.readFile(path))?.bytes).toEqual(winningBytes);
    expect((await store.list(book.id)).manifest).toEqual(winning);
    const files = await port.listDirectory(imagesPath(book.id));
    const originalNames = gallery.map((image) => image.fileName);
    const orphans = files.filter((file) => !originalNames.includes(file.name));
    expect(orphans).toHaveLength(1);
    const orphan = orphans[0];
    if (!orphan) throw new Error("Missing retained portrait");
    expect((await port.readFile(imageFilePath(book.id, orphan.name)))?.bytes).toEqual(png());
    for (const record of gallery) expect((await store.read(book.id, record.id))?.bytes).toEqual(png());
  });

  test("retains a published manifest's portrait when its acknowledgement becomes uncertain", async () => {
    const { port, book, store } = await fixture();
    const path = imageManifestPath(book.id);
    const realCommit = port.commitFile.bind(port);
    let manifestAttempts = 0;
    const commit = spyOn(port, "commitFile").mockImplementation(async (target, bytes, expectation) => {
      const result = await realCommit(target, bytes, expectation);
      if (target.join("/") !== path.join("/")) return result;
      manifestAttempts += 1;
      expect(result.status).toBe("written");
      // The local manifest write happened, but the caller cannot confirm its readback.
      return { status: "changed", current: null, publication: "uncertain" };
    });
    try {
      await expect(store.addLocalPortrait(book.id, png())).rejects.toMatchObject({
        code: "io", message: "The portrait manifest could not be confirmed. Image bytes were retained; inspect the library before another import."
      });
      expect(manifestAttempts).toBe(1);
    } finally {
      commit.mockRestore();
    }
    const images = (await store.list(book.id)).manifest.images;
    expect(images).toHaveLength(1);
    const retained = images[0];
    if (!retained) throw new Error("Missing published portrait");
    expect(retained).toMatchObject({ characterId: null, sha256: hash(png()) });
    expect((await store.read(book.id, retained.id))?.bytes).toEqual(png());
  });

  test("copies input before awaiting and round-trips unassigned imported portrait through actual archive into independent storage", async () => {
    const { port, book, store } = await fixture();
    const gallery = await existingGallery(store, book.id);
    const input = png();
    const adding = store.addLocalPortrait(book.id, input);
    input.fill(0);
    const portrait = await adding;
    expect(portrait).toMatchObject({
      kind: "character", source: "imported", chapterId: null, characterId: null,
      provider: "local", model: "local-file", prompt: "", costUsd: null,
      mimeType: "image/png", width: 1, height: 1, bytes: png().byteLength, sha256: hash(png())
    });
    const before = await port.readFile(imageManifestPath(book.id));
    expect((await store.list(book.id)).manifest.images).toEqual([...gallery, portrait]);
    expect((await store.read(book.id, portrait.id))?.bytes).toEqual(png());

    const archive = await createLibraryArchive({ storage: port, runtime: port }, { appVersion: "0.1.0" });
    const chunks: Uint8Array[] = [];
    for await (const chunk of archive.chunks) chunks.push(chunk);
    const zip = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
    let offset = 0;
    for (const chunk of chunks) {
      zip.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(archive.manifest.entries.find((entry) => entry.path === imageFilePath(book.id, portrait.fileName).join("/"))).toMatchObject({
      sha256: portrait.sha256, size: portrait.bytes
    });
    const destination = new InMemoryLibraryPort();
    const imported = await importLibraryArchive(archiveSourceFromBytes(zip), destination, destination);
    expect(imported.entries).toEqual(archive.manifest.entries);
    const reopened = new ImageStore({ storage: destination, runtime: destination });
    expect((await reopened.list(book.id)).manifest.images).toEqual([...gallery, portrait]);
    expect((await reopened.read(book.id, portrait.id))?.bytes).toEqual(png());
    for (const record of gallery) {
      expect((await reopened.read(book.id, record.id))?.bytes).toEqual(png());
    }
    expect(await port.readFile(imageManifestPath(book.id))).toEqual(before);
    expect((await store.read(book.id, portrait.id))?.bytes).toEqual(png());
  });
});
