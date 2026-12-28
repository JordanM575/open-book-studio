import { describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { LibraryService } from "../src/library/service";
import { characterSchema } from "../src/schema";
import { ImageStore } from "../src/images/store";
import { createAvatarAttemptOwner, type AvatarPublicationIntent } from "../src/images/avatar-picker-attempt";
import type { CommitFileResult, FileExpectation, LibraryPath } from "../src/library/port";
import { avatarPinDirectory, avatarPinPath, avatarPublicationPinSchema } from "../src/images/avatar-publication-intent";
import { AVATAR_PIN_MAX_BYTES, effectiveReadLimit, moveReadLimit } from "../src/library/read-limits";
import { imageManifestPath, imageFilePath, syncJournalPath } from "../src/library/paths";
import { toLibraryPath } from "../src/library/path";
import { readSyncJournal } from "../src/sync/journal";
import { createLibraryArchive } from "../src/archive/export";
import { InMemoryLibraryPort } from "./support/in-memory-port";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const characterId = "char_avatar0001";
const png = () => Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));

async function fixture() {
  const port = new InMemoryLibraryPort();
  const env = { storage: port, runtime: port };
  const library = await LibraryService.open(env);
  const book = await library.createBook({ title: "Synthetic checked avatar publication" });
  await library.updateBook(book.id, { characters: [characterSchema.parse({ id: characterId, name: "Synthetic character" })] });
  await library.establishBaseline();
  const host = library.writeHost;
  const store = new ImageStore(env, host);
  const pinPath = avatarPinPath(book.id);
  const manifestPath = imageManifestPath(book.id);
  let current = true;
  const intent = async (altText = "Synthetic portrait"): Promise<AvatarPublicationIntent> => {
    const before = await store.readCharacterAvatar(book.id, characterId);
    const bytes = png();
    return {
      visit: { ownerId: "window", libraryId: "library", bookId: book.id, characterId, visitId: "visit" },
      expected: { bookHash: before.bookHash, manifestHash: before.manifestHash },
      preview: { ticket: "1".repeat(32), width: 1, height: 1, byteLength: bytes.length, sha256: await port.sha256(bytes) },
      bytes, altText, isCurrent: () => current
    };
  };
  const pin = async () => {
    const file = await port.readFile(pinPath);
    if (!file) throw new Error("Missing synthetic avatar pin");
    return avatarPublicationPinSchema.parse(JSON.parse(decoder.decode(file.bytes)));
  };
  return { port, env, library, host, book, store, pinPath, manifestPath, intent, pin, retire: () => { current = false; } };
}

/** Observe both real port operations; an exclusive write is never simulated by mutable CAS. */
function interceptWrites(
  port: InMemoryLibraryPort,
  witness: (path: LibraryPath, bytes: Uint8Array, expected: FileExpectation,
    route: "exclusive" | "checked", write: () => Promise<CommitFileResult>) => Promise<CommitFileResult>
): () => void {
  const checked = port.commitFile.bind(port);
  const exclusive = port.createImmutableFile.bind(port);
  port.commitFile = (path, bytes, expected) =>
    witness(path, bytes, expected, "checked", () => checked(path, bytes, expected));
  port.createImmutableFile = (path, bytes) =>
    witness(path, bytes, { kind: "absent" }, "exclusive", () => exclusive(path, bytes));
  return () => {
    port.commitFile = checked;
    port.createImmutableFile = exclusive;
  };
}

describe("checked shared storage entry fence", () => {
  test.each(["hash", "journal"] as const)("owner retirement during %s is definitive non-publication", async (cut) => {
    const f = await fixture();
    const path = toLibraryPath(["books", f.book.id, "notes", "synthetic-fence.txt"]);
    const old = encoder.encode("Original synthetic note");
    const proposed = encoder.encode("Changed synthetic note");
    const first = await f.host.withBook(f.book.id, () => f.host.commitFile(path, old, { kind: "absent" }));
    if (first.status !== "written") throw new Error("Missing initial note");
    const name = path.join("/");
    const before = (await readSyncJournal(f.port, f.library.deviceId))?.files[name];
    expect(before?.sha256).toBe(first.snapshot.sha256);
    const targetHash = await f.port.sha256(proposed);
    const hash = f.port.sha256.bind(f.port);
    const commit = f.port.commitFile.bind(f.port);
    let active = true;
    let cuts = 0;
    let targetCalls = 0;
    f.port.sha256 = async (bytes) => {
      const digest = await hash(bytes);
      if (cut === "hash" && digest === targetHash) { active = false; cuts++; }
      return digest;
    };
    f.port.commitFile = async (target, bytes, expected) => {
      if (target.join("/") === name) targetCalls++;
      const result = await commit(target, bytes, expected);
      if (cut === "journal" && target.join("/") === syncJournalPath(f.library.deviceId).join("/") &&
          targetCalls === 0 && active && decoder.decode(bytes).includes(targetHash)) {
        active = false;
        cuts++;
      }
      return result;
    };
    try {
      await expect(f.host.withBook(f.book.id, () => f.host.commitFile(path, proposed,
        { kind: "sha256", value: first.snapshot.sha256 }, () => active))).rejects.toThrow("checked write owner");
      expect(cuts).toBe(1);
      expect(targetCalls).toBe(0);
      expect((await f.port.readFile(path))?.bytes).toEqual(old);
      expect((await readSyncJournal(f.port, f.library.deviceId))?.files[name]).toEqual(before);
    } finally {
      f.port.sha256 = hash;
      f.port.commitFile = commit;
    }
  });

  test.each(["hash", "journal-read", "journal-write"] as const)("exclusive writer retirement during %s never enters the create port", async (cut) => {
    const f = await fixture();
    const create = f.host.createImmutableFile;
    if (!create) throw new Error("Synthetic exclusive capability missing");
    const path = toLibraryPath(["books", f.book.id, "notes", "synthetic-exclusive-fence.txt"]);
    const bytes = encoder.encode("Exclusive synthetic note");
    const targetHash = await f.port.sha256(bytes);
    // A brand-new path has an in-memory planned owner but no observed baseline to rewrite.
    // An outside removal of a previously observed path creates the actual journal-write case:
    // the destination is absent, yet a prior observed record still needs exact restoration.
    if (cut === "journal-write") {
      const prior = encoder.encode("Previously observed synthetic note");
      const first = await f.host.withBook(f.book.id, () => create.call(f.host, path, prior));
      if (first.status !== "written") throw new Error("Missing prior exclusive note");
      await f.port.removeFile(path);
    }
    expect(await f.port.readFile(path)).toBeNull();
    const originalHash = f.port.sha256.bind(f.port);
    const originalCommit = f.port.commitFile.bind(f.port);
    const originalCreate = f.port.createImmutableFile.bind(f.port);
    const originalRead = f.port.readFile.bind(f.port);
    const journalName = syncJournalPath(f.library.deviceId).join("/");
    let active = true;
    let cuts = 0;
    let entries = 0;
    const before = (await readSyncJournal(f.port, f.library.deviceId))?.files[path.join("/")];
    if (cut === "journal-write") expect(before).toBeDefined();
    else expect(before).toBeUndefined();
    f.port.sha256 = async (value) => {
      const digest = await originalHash(value);
      if (cut === "hash" && digest === targetHash && active) { active = false; cuts++; }
      return digest;
    };
    f.port.readFile = async (target, options) => {
      const snapshot = await originalRead(target, options);
      if (cut === "journal-read" && target.join("/") === journalName && entries === 0 && active) {
        active = false;
        cuts++;
      }
      return snapshot;
    };
    f.port.commitFile = async (target, value, expected) => {
      const result = await originalCommit(target, value, expected);
      if (cut === "journal-write" && target.join("/") === journalName &&
          entries === 0 && active && decoder.decode(value).includes(targetHash)) {
        active = false;
        cuts++;
      }
      return result;
    };
    f.port.createImmutableFile = async (target, value) => {
      if (target.join("/") === path.join("/")) entries++;
      return originalCreate(target, value);
    };
    try {
      await expect(f.host.withBook(f.book.id, () => create.call(f.host, path, bytes, () => active))).rejects.toThrow("checked write owner");
      expect(cuts).toBe(1);
      expect(entries).toBe(0);
      expect(await f.port.readFile(path)).toBeNull();
      expect((await readSyncJournal(f.port, f.library.deviceId))?.files[path.join("/")]).toEqual(before);
    } finally {
      f.port.sha256 = originalHash;
      f.port.commitFile = originalCommit;
      f.port.createImmutableFile = originalCreate;
      f.port.readFile = originalRead;
    }
  });

  test("existing three-argument writer and a true guard retain exact checked writes", async () => {
    const f = await fixture();
    const path = toLibraryPath(["books", f.book.id, "notes", "synthetic-true.txt"]);
    const first = await f.host.withBook(f.book.id, () => f.host.commitFile(path, encoder.encode("First"), { kind: "absent" }));
    if (first.status !== "written") throw new Error("Missing first checked write");
    const next = await f.host.withBook(f.book.id, () => f.host.commitFile(path, encoder.encode("Second"),
      { kind: "sha256", value: first.snapshot.sha256 }, () => true));
    if (next.status !== "written") throw new Error("Missing guarded write");
    expect(decoder.decode((await f.port.readFile(path))?.bytes)).toBe("Second");
    expect((await readSyncJournal(f.port, f.library.deviceId))?.files[path.join("/")]?.sha256).toBe(next.snapshot.sha256);
  });
});

describe("one combined checked avatar publication", () => {
  test("pending pin precedes asset and single V2 manifest; checked terminal permits explicit replacement without deleting original", async () => {
    const f = await fixture();
    const existing = await f.store.addLocalPortrait(f.book.id, png());
    const prior = await f.port.readFile(f.manifestPath);
    if (!prior) throw new Error("Missing V1 synthetic gallery");
    const raw = JSON.parse(decoder.decode(prior.bytes));
    raw.futureGallery = { retained: true };
    raw.images[0].futureImage = { retained: true };
    expect((await f.port.commitFile(f.manifestPath, encoder.encode(JSON.stringify(raw)), { kind: "sha256", value: prior.sha256 })).status).toBe("written");
    const calls: string[] = [];
    const routes: string[] = [];
    const restore = interceptWrites(f.port, async (path, bytes, _expected, route, write) => {
      if (path.join("/") === f.pinPath.join("/")) {
        const pin = avatarPublicationPinSchema.parse(JSON.parse(decoder.decode(bytes)));
        calls.push(pin.state);
        routes.push(route);
      } else if (path.join("/") === f.manifestPath.join("/")) {
        calls.push("manifest");
        routes.push(route);
      } else if (path[0] === "books" && path[1] === f.book.id && path[2] === "images") {
        calls.push("asset");
        routes.push(route);
        expect((await f.pin()).state).toBe("pending");
      }
      return write();
    });
    try {
      const firstIntent = await f.intent();
      const first = await f.store.publishSelectedAvatar(firstIntent);
      if (first.status !== "saved" || first.snapshot.avatar.status !== "ready") throw new Error("Expected checked avatar");
      expect(calls).toEqual(["pending", "asset", "manifest", "saved"]);
      expect(routes).toEqual(["exclusive", "exclusive", "checked", "checked"]);
      const firstImage = first.snapshot.avatar.image.id;
      const initialPin = await f.pin();
      expect(initialPin.state).toBe("saved");
      expect(initialPin.manifestHash).toBe(first.snapshot.manifestHash);
      expect(initialPin.asset.sha256).toBe(firstIntent.preview.sha256);
      expect((await f.port.readFile(imageFilePath(f.book.id, firstImage + ".png")))?.bytes).toEqual(png());
      expect(await f.store.readCharacterAvatar(f.book.id, characterId)).toEqual(first.snapshot);
      expect((await f.store.list(f.book.id)).manifest.images).toHaveLength(2);
      const savedRaw = JSON.parse(decoder.decode((await f.port.readFile(f.manifestPath))?.bytes));
      expect(savedRaw.futureGallery).toEqual(raw.futureGallery);
      expect(savedRaw.images.find((image: { id: string }) => image.id === existing.id)).toEqual(raw.images[0]);

      const second = await f.store.publishSelectedAvatar(await f.intent("Replacement synthetic portrait"));
      if (second.status !== "saved" || second.snapshot.avatar.status !== "ready") throw new Error("Expected explicit replacement");
      expect(second.snapshot.avatar.image.id).not.toBe(firstImage);
      expect(second.snapshot.avatar.role.altText).toBe("Replacement synthetic portrait");
      expect(calls).toEqual(["pending", "asset", "manifest", "saved", "pending", "asset", "manifest", "saved"]);
      expect(routes).toEqual(["exclusive", "exclusive", "checked", "checked", "checked", "exclusive", "checked", "checked"]);
      expect((await f.store.list(f.book.id)).manifest.images).toHaveLength(3);
      expect((await f.port.readFile(imageFilePath(f.book.id, firstImage + ".png")))?.bytes).toEqual(png());
      expect((await f.port.readFile(imageFilePath(f.book.id, existing.id + ".png")))?.bytes).toEqual(png());
      const reopened = new ImageStore(f.env, f.host);
      expect(await reopened.readCharacterAvatar(f.book.id, characterId)).toEqual(second.snapshot);

      const archive = await createLibraryArchive(f.env, { appVersion: "synthetic" });
      const parts: Uint8Array[] = [];
      for await (const chunk of archive.chunks) parts.push(chunk);
      const zip = unzipSync(Buffer.concat(parts));
      expect(archive.manifest.entries.some((entry) => entry.path.startsWith(".studio/avatar-intents/"))).toBe(false);
      expect(Object.keys(zip).some((path) => path.startsWith(".studio/avatar-intents/"))).toBe(false);
      expect(Object.hasOwn(zip, f.manifestPath.join("/"))).toBe(true);
      expect(Object.hasOwn(zip, imageFilePath(f.book.id, firstImage + ".png").join("/"))).toBe(true);
    } finally { restore(); }
  });

  test("stale book revision or malformed digest cannot write an intent, asset or manifest", async () => {
    const f = await fixture();
    const old = await f.intent();
    await f.library.updateBook(f.book.id, { description: "Changed synthetic book" });
    expect(await f.store.publishSelectedAvatar(old)).toEqual({ status: "stale" });
    const fresh = await f.intent();
    expect(await f.store.publishSelectedAvatar({ ...fresh, preview: { ...fresh.preview, sha256: "0".repeat(64) } })).toEqual({ status: "refused" });
    expect(await f.port.readFile(f.pinPath)).toBeNull();
    expect(await f.port.readFile(f.manifestPath)).toBeNull();
  });

  test("unowned image store refuses combined publication before writing", async () => {
    const f = await fixture();
    const disconnected = new ImageStore(f.env);
    expect(await disconnected.publishSelectedAvatar(await f.intent())).toEqual({ status: "refused" });
    expect(await f.port.readFile(f.pinPath)).toBeNull();
    expect(await f.port.readFile(f.manifestPath)).toBeNull();
  });

  test("a shared writer without genuine exclusive capability refuses before any publication", async () => {
    const f = await fixture();
    const withoutExclusive = { withBook: f.host.withBook, commitFile: f.host.commitFile, moveFile: f.host.moveFile };
    const refused = new ImageStore(f.env, withoutExclusive);
    let writes = 0;
    const restore = interceptWrites(f.port, async (_path, _bytes, _expected, _route, write) => {
      writes++;
      return write();
    });
    try {
      expect(await refused.publishSelectedAvatar(await f.intent())).toEqual({ status: "refused" });
      expect(writes).toBe(0);
      expect(await f.port.readFile(f.pinPath)).toBeNull();
      expect(await f.port.readFile(f.manifestPath)).toBeNull();
      expect((await f.store.list(f.book.id)).manifest.images).toHaveLength(0);
    } finally { restore(); }
  });

  test.each(["pin", "asset", "manifest"] as const)("outside exclusive %s creation never gets overwritten", async (target) => {
    const f = await fixture();
    const intent = await f.intent();
    const outside = target === "manifest"
      ? encoder.encode(JSON.stringify({ schemaVersion: 1, images: [], future: "outside" }))
      : encoder.encode("Outside writer bytes");
    const create = f.port.createImmutableFile.bind(f.port);
    let competingPath: LibraryPath | null = null;
    let attempts = 0;
    const restore = interceptWrites(f.port, async (path, _bytes, _expected, route, write) => {
      const matches = target === "pin" ? path.join("/") === f.pinPath.join("/")
        : target === "asset" ? path[1] === f.book.id && path[2] === "images"
          : path.join("/") === f.manifestPath.join("/");
      if (matches) {
        expect(route).toBe("exclusive");
        if (target === "asset") expect((await f.pin()).state).toBe("pending");
        competingPath = path;
        attempts++;
        expect((await create(path, outside)).status).toBe("written");
      }
      return write();
    });
    try {
      expect(await f.store.publishSelectedAvatar(intent)).toEqual({ status: "unresolved" });
      if (!competingPath) throw new Error("No exclusive collision was exercised");
      expect((await f.port.readFile(competingPath))?.bytes).toEqual(outside);
      if (target !== "pin") {
        const pin = await f.pin();
        expect(pin.state).toBe("pending");
        const image = await f.port.readFile(imageFilePath(f.book.id, pin.asset.id + ".png"));
        expect(image?.bytes).toEqual(target === "asset" ? outside : png());
      }
      if (target !== "manifest") expect(await f.port.readFile(f.manifestPath)).toBeNull();
      expect((await f.store.readCharacterAvatar(f.book.id, characterId)).avatar.status).toBe("none");
      expect(await f.store.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
      expect(attempts).toBe(1);
      expect((await f.port.readFile(competingPath))?.bytes).toEqual(outside);
    } finally { restore(); }
  });

  test.each(["pin-ack", "asset-ack", "manifest-ack"] as const)("lost %s retains exact pending pin and possible bytes; no replay", async (mode) => {
    const f = await fixture();
    const intent = await f.intent();
    let targetCalls = 0;
    const restore = interceptWrites(f.port, async (path, _bytes, _expected, route, write) => {
      const result = await write();
      const target = mode === "pin-ack" ? path.join("/") === f.pinPath.join("/")
        : mode === "asset-ack" ? path[2] === "images" && path[1] === f.book.id
          : path.join("/") === f.manifestPath.join("/");
      if (target && result.status === "written") {
        expect(route).toBe("exclusive");
        targetCalls++;
        return { status: "changed", current: result.snapshot, publication: "uncertain" };
      }
      return result;
    });
    try {
      expect(await f.store.publishSelectedAvatar(intent)).toEqual({ status: "unresolved" });
      const pin = await f.pin();
      expect(pin.state).toBe("pending");
      const asset = await f.port.readFile(imageFilePath(f.book.id, pin.asset.id + ".png"));
      if (mode === "pin-ack") expect(asset).toBeNull();
      else expect(asset?.bytes).toEqual(png());
      const snapshot = await f.store.readCharacterAvatar(f.book.id, characterId);
      expect(snapshot.avatar.status).toBe(mode === "manifest-ack" ? "ready" : "none");
      const retained = await f.port.readFile(f.pinPath);
      const reopened = new ImageStore(f.env, f.host);
      expect(await reopened.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
      expect(targetCalls).toBe(1);
      expect((await f.port.readFile(f.pinPath))?.bytes).toEqual(retained?.bytes);
    } finally { restore(); }
  });

  test("a lost terminal acknowledgement does not claim success or replay a verified role", async () => {
    const f = await fixture();
    let terminalCalls = 0;
    let assetCalls = 0;
    const restore = interceptWrites(f.port, async (path, bytes, _expected, route, write) => {
      if (path[1] === f.book.id && path[2] === "images") {
        expect(route).toBe("exclusive");
        assetCalls++;
      }
      const result = await write();
      if (path.join("/") === f.pinPath.join("/") && result.status === "written" &&
          avatarPublicationPinSchema.parse(JSON.parse(decoder.decode(bytes))).state === "saved") {
        expect(route).toBe("checked");
        terminalCalls++;
        throw new Error("Synthetic lost terminal acknowledgement");
      }
      return result;
    });
    try {
      expect(await f.store.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
      const terminal = await f.pin();
      expect(terminal.state).toBe("saved");
      expect((await f.store.readCharacterAvatar(f.book.id, characterId)).avatar.status).toBe("ready");
      expect(terminalCalls).toBe(1);
      expect(assetCalls).toBe(1);
    } finally { restore(); }
  });

  test.each([false, true])("picker owner through real shared publisher retains exact results (lost terminal ACK=%s)", async (lostAck) => {
    const f = await fixture();
    const initial = await f.store.readCharacterAvatar(f.book.id, characterId);
    const visit = { ownerId: "window", libraryId: "library", bookId: f.book.id, characterId, visitId: "visit" };
    const ticket = "a".repeat(32);
    const altText = "Synthetic selected portrait";
    let reads = 0;
    let publications = 0;
    const writes: string[] = [];
    const restore = interceptWrites(f.port, async (path, bytes, _expected, route, write) => {
      const pin = path.join("/") === f.pinPath.join("/")
        ? avatarPublicationPinSchema.parse(JSON.parse(decoder.decode(bytes))) : null;
      if (pin) writes.push(pin.state + ":" + route);
      else if (path.join("/") === f.manifestPath.join("/")) writes.push("manifest:" + route);
      else if (path[1] === f.book.id && path[2] === "images") writes.push("asset:" + route);
      const result = await write();
      if (lostAck && pin?.state === "saved" && result.status === "written") {
        throw new Error("Synthetic lost terminal acknowledgement through owner");
      }
      return result;
    });
    try {
      const owner = createAvatarAttemptOwner({
        currentVisit: () => ({ ...visit }),
        readCurrent: async (requested) => {
          expect(requested).toEqual(visit);
          reads++;
          return f.store.readCharacterAvatar(requested.bookId, requested.characterId);
        },
        sha256: (bytes) => f.port.sha256(bytes),
        // Deterministic synthetic 128-bit ticket only; real host entropy remains unqualified.
        newTicket: () => ticket,
        publish: async (intent) => {
          publications++;
          expect(intent.visit).toEqual(visit);
          expect(intent.expected).toEqual({ bookHash: initial.bookHash, manifestHash: initial.manifestHash });
          expect(intent.isCurrent()).toBe(true);
          return f.store.publishSelectedAvatar(intent);
        }
      });
      const begun = await owner.owner.begin();
      if (begun.status !== "selecting") throw new Error("Synthetic picker did not begin");
      const selected = await begun.selection.accept(png());
      if (selected.status !== "preview") throw new Error("Synthetic picker did not preview");
      expect(selected.preview.ticket).toBe(ticket);
      expect(writes).toEqual([]);
      expect(publications).toBe(0);
      expect(owner.state()).toBe("preview");
      expect(reads).toBe(2);
      const decision = { ticket, altText };
      const result = await owner.decisions.confirm(decision);
      expect(writes).toEqual(["pending:exclusive", "asset:exclusive", "manifest:exclusive", "saved:checked"]);
      expect(publications).toBe(1);
      const terminal = await f.pin();
      expect(terminal.state).toBe("saved");
      const actual = await f.store.readCharacterAvatar(f.book.id, characterId);
      if (actual.avatar.status !== "ready") throw new Error("Missing independently read role");
      expect(actual.avatar.role.altText).toBe(altText);
      expect(actual.avatar.role.imageId).toBe(terminal.asset.id);
      expect(actual.manifestHash).toBe(terminal.manifestHash);
      expect((await f.port.readFile(imageFilePath(f.book.id, terminal.asset.id + ".png")))?.bytes).toEqual(png());
      if (lostAck) {
        expect(result).toEqual({ status: "unresolved" });
        expect(owner.state()).toBe("unresolved");
        expect(reads).toBe(3);
        expect(await owner.decisions.confirm(decision)).toEqual({ status: "unresolved" });
        expect(owner.decisions.cancel({ ticket })).toEqual({ status: "unresolved" });
        expect(await owner.owner.begin()).toEqual({ status: "unresolved" });
      } else {
        expect(result).toEqual({ status: "saved", image: {
          id: actual.avatar.image.id, width: 1, height: 1, byteLength: png().length,
          sha256: selected.preview.sha256
        } });
        expect(owner.state()).toBe("idle");
        expect(reads).toBe(4);
        expect(await owner.decisions.confirm(decision)).toEqual({ status: "refused" });
      }
      expect(publications).toBe(1);
      expect(writes).toHaveLength(4);
    } finally { restore(); }
  });

  test("an intervening gallery change leaves a prior terminal pin for explicit reconciliation", async () => {
    const f = await fixture();
    expect((await f.store.publishSelectedAvatar(await f.intent())).status).toBe("saved");
    const before = await f.port.readFile(f.pinPath);
    await f.store.addLocalPortrait(f.book.id, png());
    expect(await f.store.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
    expect((await f.port.readFile(f.pinPath))?.bytes).toEqual(before?.bytes);
    expect((await f.store.list(f.book.id)).manifest.images).toHaveLength(2);
  });

  test("retirement at actual asset hash await prevents asset port entry and retains pending pin", async () => {
    const f = await fixture();
    const intent = await f.intent();
    const hash = f.port.sha256.bind(f.port);
    let pinWritten = false;
    let assetCalls = 0;
    const restore = interceptWrites(f.port, async (path, _bytes, _expected, route, write) => {
      if (path[2] === "images" && path[1] === f.book.id) assetCalls++;
      const result = await write();
      if (path.join("/") === f.pinPath.join("/") && result.status === "written") {
        expect(route).toBe("exclusive");
        pinWritten = true;
      }
      return result;
    });
    f.port.sha256 = async (bytes) => {
      const digest = await hash(bytes);
      if (pinWritten && digest === intent.preview.sha256) f.retire();
      return digest;
    };
    try {
      expect(await f.store.publishSelectedAvatar(intent)).toEqual({ status: "unresolved" });
      const pin = await f.pin();
      expect(pin.state).toBe("pending");
      expect(assetCalls).toBe(0);
      expect(await f.port.readFile(imageFilePath(f.book.id, pin.asset.id + ".png"))).toBeNull();
      expect(await f.port.readFile(f.manifestPath)).toBeNull();
    } finally {
      restore();
      f.port.sha256 = hash;
    }
  });

  test.each(["pin", "asset"] as const)("an outside %s change after its first readback prevents manifest publication", async (kind) => {
    const f = await fixture();
    const intent = await f.intent();
    const read = f.port.readFile.bind(f.port);
    const commit = f.port.commitFile.bind(f.port);
    const external = kind === "pin" ? encoder.encode('{"outside":true}') : new Uint8Array(png().length);
    let changedPath: Parameters<typeof read>[0] | null = null;
    f.port.readFile = async (path, options) => {
      const snapshot = await read(path, options);
      const target = kind === "pin" ? path.join("/") === f.pinPath.join("/")
        : path[1] === f.book.id && path[2] === "images";
      if (target && snapshot && !changedPath) {
        changedPath = path;
        expect((await commit(path, external, { kind: "sha256", value: snapshot.sha256 })).status).toBe("written");
      }
      return snapshot;
    };
    try {
      expect(await f.store.publishSelectedAvatar(intent)).toEqual({ status: "unresolved" });
      if (!changedPath) throw new Error("Outside change did not occur");
      expect((await read(changedPath))?.bytes).toEqual(external);
      expect(await read(f.manifestPath)).toBeNull();
      expect((await f.store.readCharacterAvatar(f.book.id, characterId)).avatar.status).toBe("none");
      if (kind === "asset") expect((await f.pin()).state).toBe("pending");
    } finally { f.port.readFile = read; }
  });

  test("competing manifest CAS retains other writer and the exact new asset without publishing a role", async () => {
    const f = await fixture();
    // Existing manifest replacement still uses the checked seam; this is a synthetic
    // interleaving before the port check, not a cross-process atomic CAS claim.
    await f.store.addLocalPortrait(f.book.id, png());
    const before = await f.port.readFile(f.manifestPath);
    if (!before) throw new Error("Missing existing gallery");
    const external = encoder.encode(JSON.stringify({ ...JSON.parse(decoder.decode(before.bytes)), future: "outside" }));
    const commit = f.port.commitFile.bind(f.port);
    let competing = 0;
    const restore = interceptWrites(f.port, async (path, _bytes, _expected, route, write) => {
      if (path.join("/") === f.manifestPath.join("/")) {
        expect(route).toBe("checked");
        competing++;
        expect((await commit(path, external, { kind: "sha256", value: before.sha256 })).status).toBe("written");
      }
      return write();
    });
    try {
      expect(await f.store.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
      const pin = await f.pin();
      expect(pin.state).toBe("pending");
      expect((await f.port.readFile(f.manifestPath))?.bytes).toEqual(external);
      expect((await f.port.readFile(imageFilePath(f.book.id, pin.asset.id + ".png")))?.bytes).toEqual(png());
      expect((await f.store.readCharacterAvatar(f.book.id, characterId)).avatar.status).toBe("none");
      expect(await f.store.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
      expect(competing).toBe(1);
    } finally { restore(); }
  });

  test("malformed or oversized prior local pin is not overwritten or interpreted as absence", async () => {
    for (const bytes of [encoder.encode('{"state":"saved"}'), new Uint8Array(AVATAR_PIN_MAX_BYTES + 1)]) {
      const f = await fixture();
      await f.port.ensureDirectory(avatarPinDirectory());
      expect((await f.port.commitFile(f.pinPath, bytes, { kind: "absent" })).status).toBe("written");
      expect(await f.store.publishSelectedAvatar(await f.intent())).toEqual({ status: "unresolved" });
      expect((await f.port.readFile(f.pinPath))?.bytes).toEqual(bytes);
      expect(await f.port.readFile(f.manifestPath)).toBeNull();
    }
  });

  test("avatar pin mandatory read and move ceilings do not change ordinary gallery limits", async () => {
    const f = await fixture();
    const original = f.pinPath;
    const gallery = imageManifestPath(f.book.id);
    expect(effectiveReadLimit(original)).toBe(AVATAR_PIN_MAX_BYTES);
    expect(effectiveReadLimit(original, { maxBytes: 1 })).toBe(1);
    expect(effectiveReadLimit(original, { maxBytes: AVATAR_PIN_MAX_BYTES * 2 })).toBe(AVATAR_PIN_MAX_BYTES);
    expect(effectiveReadLimit(gallery)).toBeUndefined();
    expect(moveReadLimit(gallery, original)).toBe(AVATAR_PIN_MAX_BYTES);
    expect(moveReadLimit(original, gallery)).toBe(AVATAR_PIN_MAX_BYTES);
    const oversized = new Uint8Array(AVATAR_PIN_MAX_BYTES + 1);
    await f.port.ensureDirectory(avatarPinDirectory());
    expect((await f.port.commitFile(original, oversized, { kind: "absent" })).status).toBe("written");
    await expect(f.port.commitFile(original, encoder.encode("replacement"), { kind: "any" })).rejects.toThrow("allowed read size");
    expect((await f.port.readFile(original))?.bytes).toEqual(oversized);
  });
});
