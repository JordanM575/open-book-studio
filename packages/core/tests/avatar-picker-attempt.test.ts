import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  createAvatarAttemptOwner,
  type AvatarAttemptDependencies,
  type AvatarOwnerVisit,
  type AvatarPublicationIntent,
  type NativeAvatarSelection
} from "../src/images/avatar-picker-attempt";
import { MAX_LOCAL_PORTRAIT_BYTES, type CharacterAvatarSnapshot, type CharacterAvatarSaveResult } from "../src/images/store";

const bookId = "book_synthetic01";
const characterId = "char_synthetic01";
const imageId = "img_synthetic01";
const initialHash = "a".repeat(64);
const savedHash = "b".repeat(64);
const originalVisit: AvatarOwnerVisit = {
  ownerId: "synthetic-window", libraryId: "synthetic-library",
  bookId, characterId, visitId: "visit-1"
};

function png(): Uint8Array {
  return Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  let visit: AvatarOwnerVisit | null = { ...originalVisit };
  let disk: CharacterAvatarSnapshot = { bookId, characterId, bookHash: initialHash, manifestHash: null, avatar: { status: "none" } };
  let reads = 0;
  let writes = 0;
  let tickets = 0;
  let lastIntent: AvatarPublicationIntent | undefined;
  const deps: AvatarAttemptDependencies = {
    currentVisit: () => visit,
    readCurrent: async () => { reads++; return structuredClone(disk); },
    sha256: async (bytes) => sha256(bytes),
    newTicket: () => (++tickets).toString(16).padStart(32, "0"),
    publish: async (intent) => {
      writes++;
      lastIntent = intent;
      expect(intent.isCurrent()).toBe(true);
      expect(sha256(intent.bytes)).toBe(intent.preview.sha256);
      const snap: CharacterAvatarSnapshot = {
        bookId: intent.visit.bookId, characterId: intent.visit.characterId,
        bookHash: intent.expected.bookHash, manifestHash: savedHash,
        avatar: {
          status: "ready", role: { characterId: intent.visit.characterId, imageId, altText: intent.altText },
          image: { id: imageId, mimeType: "image/png", width: intent.preview.width,
            height: intent.preview.height, bytes: intent.preview.byteLength, sha256: intent.preview.sha256 }
        }
      };
      disk = snap;
      return { status: "saved", snapshot: structuredClone(snap) };
    }
  };
  const owner = createAvatarAttemptOwner(deps);
  const begin = async (): Promise<NativeAvatarSelection> => {
    const start = await owner.owner.begin();
    if (start.status !== "selecting") throw new Error("Synthetic begin refused");
    return start.selection;
  };
  const select = async (selection: NativeAvatarSelection, bytes = png()) => {
    const result = await selection.accept(bytes);
    if (result.status !== "preview") throw new Error("Synthetic preview refused");
    return result.preview;
  };
  return { owner, deps, begin, select, visits: (next: AvatarOwnerVisit | null) => { visit = next; },
    disk: () => structuredClone(disk), setDisk: (next: CharacterAvatarSnapshot) => { disk = structuredClone(next); },
    counts: () => ({ reads, writes }), intent: () => lastIntent };
}

describe("disconnected avatar picker attempt ownership", () => {
  test("native cancel and preview cancellation never write or disclose a path or bytes", async () => {
    const f = fixture();
    const original = f.disk();
    const first = await f.begin();
    expect(first.cancel()).toEqual({ status: "cancelled" });
    expect(await first.accept(png())).toEqual({ status: "refused" });
    const second = await f.begin();
    const preview = await f.select(second);
    expect(preview).toEqual({ ticket: "0".repeat(31) + "1", width: 1, height: 1,
      byteLength: png().length, sha256: sha256(png()) });
    expect(f.owner.decisions.cancel({ ticket: preview.ticket, path: "/synthetic/forged.png" })).toEqual({ status: "refused" });
    expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "cancelled" });
    expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "refused" });
    expect(f.owner.state()).toBe("idle");
    expect(f.counts().writes).toBe(0);
    expect(f.disk()).toEqual(original);
  });

  test("truncated, invalid CRC and oversized selections refuse before preview or publication", async () => {
    const broken = png();
    broken[40] = broken[40]! ^ 1;
    for (const bytes of [png().slice(0, -4), broken, new Uint8Array(MAX_LOCAL_PORTRAIT_BYTES + 1)]) {
      const f = fixture();
      const selection = await f.begin();
      expect(await selection.accept(bytes)).toEqual({ status: "refused" });
      expect(f.counts()).toEqual({ reads: 1, writes: 0 });
      expect(f.owner.state()).toBe("idle");
    }
  });

  test("a malformed digest returned by the injected seam cannot become a preview", async () => {
    const f = fixture();
    f.deps.sha256 = async () => ({ toString: () => sha256(png()) } as unknown as string);
    const selection = await f.begin();
    expect(await selection.accept(png())).toEqual({ status: "refused" });
    expect(f.counts().writes).toBe(0);
    expect(f.owner.state()).toBe("idle");
  });

  test("owned bytes survive caller mutation; one confirmed exact readback releases only known projection", async () => {
    const f = fixture();
    const digestGate = deferred<string>();
    const digestEntered = deferred<void>();
    f.deps.sha256 = async (bytes) => { digestEntered.resolve(); await digestGate.promise; return sha256(bytes); };
    const selection = await f.begin();
    const supplied = png();
    const pending = selection.accept(supplied);
    await digestEntered.promise;
    supplied.fill(0);
    expect(await selection.accept(png())).toEqual({ status: "refused" });
    digestGate.resolve(sha256(png()));
    const selected = await pending;
    if (selected.status !== "preview") throw new Error("Expected owned preview");
    const ticket = selected.preview.ticket;
    expect(selected.preview.sha256).toBe(sha256(png()));
    // Caller mutates the returned projection, not the owner's captured intent.
    Object.assign(selected.preview, { width: 999 });
    const read = f.deps.readCurrent;
    const checkEntered = deferred<void>();
    const checkGate = deferred<void>();
    f.deps.readCurrent = async (visit) => { checkEntered.resolve(); await checkGate.promise; return read(visit); };
    const confirmation = f.owner.decisions.confirm({ ticket, altText: "Synthetic portrait" });
    await checkEntered.promise;
    expect(await f.owner.decisions.confirm({ ticket, altText: "Different" })).toEqual({ status: "busy" });
    expect(f.counts().writes).toBe(0);
    checkGate.resolve();
    expect(await confirmation).toEqual({ status: "saved", image: {
      id: imageId, width: 1, height: 1, byteLength: png().length, sha256: sha256(png())
    } });
    expect(f.counts()).toEqual({ reads: 4, writes: 1 });
    expect(f.intent()?.bytes).toEqual(png());
    expect(f.intent()?.isCurrent()).toBe(false);
    expect(f.disk().avatar).toMatchObject({ status: "ready", role: { characterId, imageId, altText: "Synthetic portrait" } });
    expect(await f.owner.decisions.confirm({ ticket, altText: "" })).toEqual({ status: "refused" });
  });

  test("strict renderer decision rejects forged ticket, path, provider or invalid alternative text", async () => {
    const f = fixture();
    const preview = await f.select(await f.begin());
    for (const command of [
      { ticket: "f".repeat(32), altText: "" },
      { ticket: preview.ticket, altText: "", path: "/synthetic/forged.png" },
      { ticket: preview.ticket, altText: "", provider: "synthetic-provider" },
      { ticket: preview.ticket, altText: "x".repeat(257) },
      { ticket: preview.ticket, altText: "line\nbreak" }
    ]) {
      expect(await f.owner.decisions.confirm(command)).toEqual({ status: "refused" });
    }
    expect(f.owner.state()).toBe("preview");
    expect(f.counts().writes).toBe(0);
    expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toMatchObject({ status: "saved" });
    expect(f.counts().writes).toBe(1);
  });

  test.each(["bookHash", "manifestHash"] as const)("changed %s refuses at preview and confirm without writing", async (field) => {
    const previewCase = fixture();
    const selection = await previewCase.begin();
    previewCase.setDisk({ ...previewCase.disk(), [field]: "c".repeat(64) });
    expect(await selection.accept(png())).toEqual({ status: "stale" });
    expect(previewCase.counts().writes).toBe(0);
    const confirmCase = fixture();
    const preview = await confirmCase.select(await confirmCase.begin());
    confirmCase.setDisk({ ...confirmCase.disk(), [field]: "d".repeat(64) });
    expect(await confirmCase.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "stale" });
    expect(confirmCase.counts().writes).toBe(0);
    expect(confirmCase.owner.state()).toBe("idle");
  });

  test.each(["ownerId", "libraryId", "bookId", "characterId", "visitId"] as const)(
    "a changed current %s cannot confirm another owner's selection", async (field) => {
      const f = fixture();
      const preview = await f.select(await f.begin());
      f.visits({ ...originalVisit, [field]: "new-identity" });
      expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "stale" });
      expect(f.counts().writes).toBe(0);
    }
  );

  test("retired A -> B -> A native callback and retire cannot consume the new visit", async () => {
    const f = fixture();
    const old = await f.begin();
    const initialDigest = f.deps.sha256;
    const digest = deferred<string>();
    const entered = deferred<void>();
    f.deps.sha256 = async () => { entered.resolve(); return digest.promise; };
    const late = old.accept(png());
    await entered.promise;
    f.owner.owner.retire(originalVisit);
    f.visits({ ...originalVisit, visitId: "visit-2", characterId: "char_other001" });
    f.visits({ ...originalVisit, visitId: "visit-3" });
    f.deps.sha256 = initialDigest;
    const fresh = await f.select(await f.begin());
    f.owner.owner.retire(originalVisit);
    expect(old.cancel()).toEqual({ status: "refused" });
    digest.resolve(sha256(png()));
    expect(await late).toEqual({ status: "cancelled" });
    expect(f.owner.state()).toBe("preview");
    expect(await f.owner.decisions.confirm({ ticket: fresh.ticket, altText: "" })).toMatchObject({ status: "saved" });
    expect(f.counts().writes).toBe(1);
  });

  test("cancel during confirmation preflight consumes no publication and cannot cancel a new ticket", async () => {
    const f = fixture();
    const preview = await f.select(await f.begin());
    const initialRead = f.deps.readCurrent;
    const readGate = deferred<CharacterAvatarSnapshot>();
    const entered = deferred<void>();
    f.deps.readCurrent = async () => { entered.resolve(); return readGate.promise; };
    const pending = f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" });
    await entered.promise;
    expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "cancelled" });
    f.deps.readCurrent = initialRead;
    const fresh = await f.select(await f.begin());
    expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "refused" });
    readGate.resolve(f.disk());
    expect(await pending).toEqual({ status: "cancelled" });
    expect(f.counts().writes).toBe(0);
    expect(await f.owner.decisions.confirm({ ticket: fresh.ticket, altText: "" })).toMatchObject({ status: "saved" });
    expect(f.counts().writes).toBe(1);
  });

  test("lost acknowledgement, changed owner during dispatch, and late cancellation never claim no write", async () => {
    const f = fixture();
    const preview = await f.select(await f.begin());
    const realPublish = f.deps.publish;
    const entered = deferred<AvatarPublicationIntent>();
    const gate = deferred<void>();
    f.deps.publish = async (intent) => {
      await realPublish(intent); // Synthetic publication did happen, but acknowledgement is lost.
      entered.resolve(intent);
      await gate.promise;
      throw new Error("Synthetic lost acknowledgement");
    };
    const pending = f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" });
    const intent = await entered.promise;
    expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "busy" });
    expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "busy" });
    f.owner.owner.retire(originalVisit);
    f.visits({ ...originalVisit, visitId: "visit-2" });
    expect(intent.isCurrent()).toBe(false);
    gate.resolve();
    expect(await pending).toEqual({ status: "unresolved" });
    expect(f.disk().avatar.status).toBe("ready");
    expect(await f.owner.owner.begin()).toEqual({ status: "unresolved" });
    expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "unresolved" });
    expect(f.counts().writes).toBe(1);
  });

  test("a completed publisher loses its fence immediately while exact readback is pending", async () => {
    const f = fixture();
    const preview = await f.select(await f.begin());
    const publish = f.deps.publish;
    const read = f.deps.readCurrent;
    const readbackEntered = deferred<void>();
    const readbackGate = deferred<void>();
    f.deps.publish = async (intent) => {
      const result = await publish(intent);
      f.deps.readCurrent = async (visit) => {
        readbackEntered.resolve();
        await readbackGate.promise;
        return read(visit);
      };
      return result;
    };
    const pending = f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" });
    try {
      const entered = await Promise.race([readbackEntered.promise.then(() => true), pending.then(() => false)]);
      expect(entered).toBe(true);
      expect(f.owner.state()).toBe("readback");
      expect(f.intent()?.isCurrent()).toBe(false);
      expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "busy" });
      expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "busy" });
      expect(await f.owner.owner.begin()).toEqual({ status: "busy" });
      expect(f.counts().writes).toBe(1);
    } finally {
      readbackGate.resolve();
      await pending;
    }
    expect(await pending).toMatchObject({ status: "saved" });
    expect(f.counts().writes).toBe(1);
  });

  test.each(["stale-ack", "wrong-ack", "changed-reread", "reread-error"] as const)(
    "dispatched %s cannot settle or retry", async (mode) => {
      const f = fixture();
      const preview = await f.select(await f.begin());
      const publish = f.deps.publish;
      f.deps.publish = async (intent): Promise<CharacterAvatarSaveResult> => {
        const result = await publish(intent);
        if (result.status !== "saved") throw new Error("Expected synthetic save");
        if (mode === "stale-ack") return { status: "stale" };
        if (mode === "wrong-ack") return { status: "saved", snapshot: { ...result.snapshot, manifestHash: initialHash, avatar: { status: "none" } } };
        if (mode === "changed-reread") f.setDisk({ ...f.disk(), manifestHash: "e".repeat(64) });
        else if (mode === "reread-error") f.deps.readCurrent = async () => { throw new Error("Synthetic unavailable read"); };
        return result;
      };
      expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "unresolved" });
      expect(f.owner.state()).toBe("unresolved");
      expect(await f.owner.owner.begin()).toEqual({ status: "unresolved" });
      expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "unresolved" });
      expect(f.counts().writes).toBe(1);
    }
  );

  test("duplicate native ticket generator never authorizes a second selection", async () => {
    const f = fixture();
    f.deps.newTicket = () => "1".repeat(32);
    const preview = await f.select(await f.begin());
    expect(f.owner.decisions.cancel({ ticket: preview.ticket })).toEqual({ status: "cancelled" });
    const second = await f.begin();
    expect(await second.accept(png())).toEqual({ status: "refused" });
    expect(await f.owner.decisions.confirm({ ticket: preview.ticket, altText: "" })).toEqual({ status: "refused" });
    expect(f.counts().writes).toBe(0);
  });
});
