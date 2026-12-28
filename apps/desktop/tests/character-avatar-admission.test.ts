import { describe, expect, test } from "bun:test";
import {
  CharacterAvatarAdmission,
  type CharacterAvatarVisitInput,
  type CharacterAvatarVisit,
  type CharacterAvatarAttempt,
  type CharacterAvatarDecision,
  type CharacterAvatarConfirmationReceipt
} from "@ai-book-studio/app/lib/character-avatar-admission";
import { createAvatarAttemptOwner, type AvatarPreviewTicket } from "@ai-book-studio/core/images/avatar-picker-attempt";
import { ImageStore } from "@ai-book-studio/core/images/store";
import { characterSchema } from "@ai-book-studio/core/schema";
import { LibraryService } from "../../../packages/core/src/library/service";
import { bookFilePath } from "../../../packages/core/src/library/paths";
import { InMemoryLibraryPort } from "../../../packages/core/tests/support/in-memory-port";

const bookHash = "a".repeat(64);
const manifestHash = "b".repeat(64);
const sha256 = "c".repeat(64);
const preview: AvatarPreviewTicket = { ticket: "d".repeat(32), width: 20, height: 30, byteLength: 100, sha256 };
function profile(library: object = {}): CharacterAvatarVisitInput {
  return {
    library, bookId: "book_portrait01", characterId: "char_portrait01",
    expected: { bookHash, manifestHash: null }, persisted: true, dirty: false, available: true
  };
}

function enter(owner: CharacterAvatarAdmission, input = profile()): CharacterAvatarVisit {
  const visit = owner.enter(input);
  if (!visit) throw new Error("Synthetic avatar profile refused");
  return visit;
}
function begin(owner: CharacterAvatarAdmission, visit: CharacterAvatarVisit): CharacterAvatarAttempt {
  const attempt = owner.begin(visit);
  if (!attempt) throw new Error("Synthetic selection refused");
  return attempt;
}
function confirm(owner: CharacterAvatarAdmission, visit: CharacterAvatarVisit, attempt: CharacterAvatarAttempt): CharacterAvatarDecision {
  expect(owner.settleSelection(attempt, { kind: "preview", preview })).toBe(true);
  const decision = owner.beginConfirm(visit, attempt, "Synthetic portrait");
  if (!decision) throw new Error("Synthetic confirmation refused");
  return decision;
}

function saved(visit: CharacterAvatarVisit): Extract<CharacterAvatarConfirmationReceipt, { kind: "saved" }> {
  const image = { id: "img_portrait01", width: preview.width, height: preview.height,
    byteLength: preview.byteLength, sha256: preview.sha256 };
  return {
    kind: "saved", image,
    readback: {
      bookId: visit.bookId, characterId: visit.characterId, bookHash, manifestHash,
      avatar: { status: "ready", role: { characterId: visit.characterId, imageId: image.id, altText: "Synthetic portrait" },
        image: { id: image.id, mimeType: "image/png", width: image.width, height: image.height, bytes: image.byteLength, sha256 } }
    }
  };
}

describe("disconnected renderer avatar profile admission", () => {
  test("new cards, dirty Notebook drafts, unavailable capability and missing checked revision have no selection", () => {
    const owner = new CharacterAvatarAdmission();
    for (const [patch, state] of [
      [{ persisted: false, expected: null }, "save-character-first"],
      [{ dirty: true }, "save-draft-first"],
      [{ available: false }, "unavailable"],
      [{ expected: null }, "unverified"]
    ] as const) {
      const visit = enter(owner, { ...profile(), ...patch });
      expect(owner.view(visit)).toEqual({ state });
      expect(owner.begin(visit)).toBeNull();
    }
    const visit = enter(owner);
    expect(owner.begin({ ...visit })).toBeNull();
    expect(owner.view(visit)).toEqual({ state: "idle" });
  });

  test("preview is detached and private to the current profile; dirty transition retires and blocks stale confirmation", () => {
    const owner = new CharacterAvatarAdmission();
    const input = profile();
    const visit = enter(owner, input);
    const attempt = begin(owner, visit);
    const supplied = { ...preview, path: "/synthetic/never-expose.png" };
    expect(owner.settleSelection({ ...attempt }, { kind: "preview", preview: supplied })).toBe(false);
    expect(owner.settleSelection(attempt, { kind: "preview", preview: supplied })).toBe(true);
    supplied.width = 99;
    expect(owner.view(visit)).toEqual({ state: "preview", preview });
    const dirty = enter(owner, { ...input, dirty: true });
    expect(owner.view(visit)).toEqual({ state: "stale" });
    expect(owner.view(dirty)).toEqual({ state: "blocked" });
    expect(owner.beginConfirm(visit, attempt, "Synthetic portrait")).toBeNull();
    expect(owner.begin(dirty)).toBeNull();
    expect(owner.settleRetired({ ...attempt }, { kind: "not-published", proof: "cancelled" })).toBe(false);
    expect(owner.settleRetired(attempt, { kind: "not-published", proof: "cancelled" })).toBe(true);
    expect(owner.view(dirty)).toEqual({ state: "save-draft-first" });
  });

  test("an offscreen selection A to B to A cannot repaint or unlock another attempt until checked retirement", () => {
    const owner = new CharacterAvatarAdmission();
    const input = profile();
    const a = enter(owner, input);
    const pending = begin(owner, a);
    const b = enter(owner, { ...input, library: {} });
    expect(owner.view(b)).toEqual({ state: "blocked" });
    expect(owner.settleSelection(pending, { kind: "preview", preview })).toBe(false);
    const again = enter(owner, input);
    expect(again).not.toBe(a);
    expect(owner.view(again)).toEqual({ state: "blocked" });
    expect(owner.beginConfirm(again, pending, "Synthetic portrait")).toBeNull();
    expect(owner.begin(again)).toBeNull();
    expect(owner.settleRetired(pending, { kind: "not-published", proof: "stale" })).toBe(true);
    expect(owner.view(again)).toEqual({ state: "idle" });
  });

  test("one cancel or confirmation owns the preview; unknown cancellation cannot release by changing profile", () => {
    const owner = new CharacterAvatarAdmission();
    const input = profile();
    const visit = enter(owner, input);
    const attempt = begin(owner, visit);
    expect(owner.settleSelection(attempt, { kind: "preview", preview })).toBe(true);
    const cancel = owner.beginCancel(visit, attempt);
    if (!cancel) throw new Error("Synthetic cancellation refused");
    expect(owner.beginCancel(visit, attempt)).toBeNull();
    expect(owner.beginConfirm(visit, attempt, "Synthetic portrait")).toBeNull();
    expect(owner.settleCancel({ ...cancel }, { kind: "not-published", proof: "cancelled" })).toBe(false);
    expect(owner.settleCancel(cancel, { kind: "unknown" })).toBe(false);
    expect(owner.view(visit)).toEqual({ state: "unknown" });
    const again = enter(owner, input);
    expect(owner.begin(again)).toBeNull();
    expect(owner.settleCancel(cancel, { kind: "not-published", proof: "cancelled" })).toBe(true);
    expect(owner.view(again)).toEqual({ state: "idle" });
  });

  test("mismatched checked readback is unknown, and late genuine success needs a fresh exact saved observation", () => {
    const owner = new CharacterAvatarAdmission();
    const input = profile();
    const visit = enter(owner, input);
    const attempt = begin(owner, visit);
    const decision = confirm(owner, visit, attempt);
    expect(owner.beginConfirm(visit, attempt, "Synthetic portrait")).toBeNull();
    expect(owner.settleConfirmation({ ...decision }, saved(visit))).toBe(false);
    for (const invalid of [
      { ...saved(visit), image: { ...saved(visit).image, width: 21 } },
      { ...saved(visit), readback: { ...saved(visit).readback, bookHash: "e".repeat(64) } },
      { ...saved(visit), readback: { ...saved(visit).readback, manifestHash: null } },
      { ...saved(visit), readback: { ...saved(visit).readback, characterId: "char_other01" } }
    ]) {
      expect(owner.settleConfirmation(decision, invalid)).toBe(false);
      expect(owner.view(visit)).toEqual({ state: "unknown" });
      expect(owner.takeSaved(visit, attempt)).toBeNull();
      expect(owner.begin(visit)).toBeNull();
    }
    expect(owner.settleConfirmation(decision, saved(visit))).toBe(true);
    expect(owner.view(visit)).toEqual({ state: "reconcile-saved" });
    expect(owner.takeSaved(visit, attempt)).toBeNull();
    expect(owner.acknowledgeSaved(visit)).toBe(false);
    const foreign = enter(owner, { ...input, library: {}, expected: { bookHash, manifestHash } });
    expect(owner.acknowledgeSaved(foreign)).toBe(false);
    const fresh = enter(owner, { ...input, expected: { bookHash, manifestHash } });
    expect(owner.acknowledgeSaved(fresh)).toBe(true);
    expect(owner.view(fresh)).toEqual({ state: "idle" });
  });

  test("a checked offscreen saved result never paints a foreign same-ID profile or bypasses exact fresh observation", () => {
    const owner = new CharacterAvatarAdmission();
    const input = profile();
    const a = enter(owner, input);
    const attempt = begin(owner, a);
    const decision = confirm(owner, a, attempt);
    const b = enter(owner, { ...input, library: {} });
    expect(owner.settleConfirmation(decision, saved(a))).toBe(true);
    expect(owner.view(b)).toEqual({ state: "blocked" });
    expect(owner.takeSaved(b, attempt)).toBeNull();
    expect(owner.acknowledgeSaved(b)).toBe(false);
    const stale = enter(owner, input);
    expect(owner.takeSaved(stale, attempt)).toBeNull();
    expect(owner.acknowledgeSaved(stale)).toBe(false);
    const fresh = enter(owner, { ...input, expected: { bookHash, manifestHash } });
    expect(owner.acknowledgeSaved(fresh)).toBe(true);
    expect(owner.view(fresh)).toEqual({ state: "idle" });
  });

  test("malformed selection receipt remains unknown and a late preview never auto-presents", () => {
    const owner = new CharacterAvatarAdmission();
    const input = profile();
    const visit = enter(owner, input);
    const attempt = begin(owner, visit);
    expect(owner.settleSelection(attempt, { kind: "preview", preview: { ...preview, byteLength: 0 } })).toBe(false);
    expect(owner.view(visit)).toEqual({ state: "unknown" });
    expect(owner.begin(visit)).toBeNull();
    expect(owner.settleSelection(attempt, { kind: "preview", preview })).toBe(false);
    expect(owner.view(visit)).toEqual({ state: "retire-required" });
    expect(owner.settleRetired(attempt, { kind: "not-published", proof: "refused" })).toBe(true);
    expect(owner.view(visit)).toEqual({ state: "idle" });
  });

  test("synthetic chosen PNG passes actual merged host owner and checked publisher before renderer accepts exact receipt", async () => {
    // In-memory library only. No picker, desktop IPC, real path, native decode or provider.
    const port = new InMemoryLibraryPort();
    const environment = { storage: port, runtime: port };
    const service = await LibraryService.open(environment);
    const book = await service.createBook({ title: "Synthetic cast" });
    const characterId = "char_portrait01";
    await service.updateBook(book.id, { characters: [characterSchema.parse({ id: characterId, name: "Ada" })] });
    await service.establishBaseline();
    const rawBefore = await port.readFile(bookFilePath(book.id));
    const store = new ImageStore(environment, service.writeHost);
    const current = await store.readCharacterAvatar(book.id, characterId);
    const input: CharacterAvatarVisitInput = {
      library: {}, bookId: book.id, characterId,
      expected: { bookHash: current.bookHash, manifestHash: current.manifestHash },
      persisted: true, dirty: false, available: true
    };
    const renderer = new CharacterAvatarAdmission();
    const visit = enter(renderer, input);
    const attempt = begin(renderer, visit);
    const hostVisit = { ownerId: "window", libraryId: "library", bookId: book.id, characterId, visitId: "visit" };
    const host = createAvatarAttemptOwner({
      currentVisit: () => hostVisit,
      readCurrent: (requested) => store.readCharacterAvatar(requested.bookId, requested.characterId),
      sha256: (bytes) => port.sha256(bytes),
      newTicket: () => "1".repeat(32),
      publish: (intent) => store.publishSelectedAvatar(intent)
    });
    const selected = await host.owner.begin();
    if (selected.status !== "selecting") throw new Error("Synthetic host selection refused");
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    const observed = await selected.selection.accept(png);
    if (observed.status !== "preview") throw new Error("Synthetic host preview refused");
    expect(renderer.settleSelection(attempt, { kind: "preview", preview: observed.preview })).toBe(true);
    expect(renderer.beginConfirm(visit, attempt, "x".repeat(257))).toBeNull();
    const decision = renderer.beginConfirm(visit, attempt, "Synthetic portrait");
    if (!decision) throw new Error("Synthetic renderer confirmation refused");
    expect(decision.ticket).toBe(observed.preview.ticket);
    const result = await host.decisions.confirm({ ticket: decision.ticket, altText: decision.altText });
    if (result.status !== "saved") throw new Error("Synthetic host publication refused");
    const readback = await store.readCharacterAvatar(book.id, characterId);
    expect(renderer.settleConfirmation(decision, { kind: "saved", image: result.image, readback })).toBe(true);
    expect(renderer.takeSaved(visit, attempt)).toEqual(result.image);
    expect(renderer.takeSaved(visit, attempt)).toBeNull();
    expect(renderer.acknowledgeSaved(visit)).toBe(false);
    expect((await service.readBook(book.id)).book.characters[0]?.name).toBe("Ada");
    expect(readback.bookHash).toBe(current.bookHash);
    expect(await port.readFile(bookFilePath(book.id))).toEqual(rawBefore);
    const next = enter(renderer, { ...input, expected: { bookHash: readback.bookHash, manifestHash: readback.manifestHash } });
    expect(renderer.acknowledgeSaved(next)).toBe(true);
    expect(renderer.view(next)).toEqual({ state: "idle" });
  });
});
