import { z } from "zod";
import { characterAvatarEditSchema, inspectPngContainer } from "./schema";
import {
  MAX_LOCAL_PORTRAIT_BYTES,
  MAX_LOCAL_PORTRAIT_DIMENSION,
  type CharacterAvatarSaveResult,
  type CharacterAvatarSnapshot
} from "./store";

/**
 * Disconnected picker ownership contract. The trusted host supplies actual selected bytes and
 * an authoritative visit; the renderer may receive only a preview ticket and submit a decision.
 * No native picker, IPC route, storage port, network or image decoder is registered here.
 */
export interface AvatarOwnerVisit {
  readonly ownerId: string;
  readonly libraryId: string;
  readonly bookId: string;
  readonly characterId: string;
  /** Fresh on every open, including A -> B -> A. Never a renderer-provided identity. */
  readonly visitId: string;
}

type Expected = { readonly bookHash: string; readonly manifestHash: string | null };

export interface AvatarPreviewTicket {
  readonly ticket: string;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface AvatarPublicationIntent {
  readonly visit: AvatarOwnerVisit;
  readonly expected: Expected;
  readonly bytes: Uint8Array;
  readonly preview: AvatarPreviewTicket;
  readonly altText: string;
  /** Future writer must verify this at its checked publication boundary, not just on entry. */
  readonly isCurrent: () => boolean;
}

export interface AvatarAttemptDependencies {
  currentVisit(): AvatarOwnerVisit | null;
  /** Trusted host read scoped to the currently owned library, never a renderer path. */
  readCurrent(visit: AvatarOwnerVisit): Promise<CharacterAvatarSnapshot>;
  sha256(bytes: Uint8Array): Promise<string>;
  /** Trusted host must use a cryptographically unpredictable 128-bit ticket. */
  newTicket(): string;
  /**
   * This injected seam does not establish a writer. A real adapter must acquire the shared
   * book writer, persist its intent and fence at the port; it must not blindly combine a later
   * addLocalPortrait call with stale role assignment. A lost acknowledgement is unresolved.
   */
  publish(intent: AvatarPublicationIntent): Promise<CharacterAvatarSaveResult>;
}

export type AvatarAttemptFailure = { status: "refused" | "stale" | "cancelled" | "busy" | "unresolved" };

type AvatarPreviewResult = AvatarAttemptFailure | { status: "preview"; preview: AvatarPreviewTicket };

export type AvatarConfirmResult = AvatarAttemptFailure | {
  status: "saved";
  image: { id: string; width: number; height: number; byteLength: number; sha256: string };
};

export interface NativeAvatarSelection {
  /** Invoke once, only after the host's bounded local file selection, never via renderer IPC. */
  accept(bytes: Uint8Array): Promise<AvatarPreviewResult>;
  cancel(): AvatarAttemptFailure;
}

type BeginResult = AvatarAttemptFailure | { status: "selecting"; selection: NativeAvatarSelection };
type Stage = "opening" | "selecting" | "validating" | "preview" | "checking" | "publishing" | "readback" | "unresolved";
interface Attempt {
  readonly visit: AvatarOwnerVisit;
  stage: Stage;
  expected?: Expected;
  bytes?: Uint8Array;
  preview?: AvatarPreviewTicket;
  retired: boolean;
}

const ticketSchema = z.string().regex(/^[a-f0-9]{32}$/);
const decisionSchema = z.strictObject({
  ticket: ticketSchema,
  altText: characterAvatarEditSchema.shape.avatar.unwrap().shape.altText
});
const cancelSchema = z.strictObject({ ticket: ticketSchema });
const MAX_TICKETS_PER_OWNER = 64;

function validIdentity(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\p{Cc}]/u.test(value);
}

function validVisit(visit: AvatarOwnerVisit | null): visit is AvatarOwnerVisit {
  return !!visit && validIdentity(visit.ownerId) && validIdentity(visit.libraryId) && validIdentity(visit.visitId) &&
    characterAvatarEditSchema.shape.bookId.safeParse(visit.bookId).success &&
    characterAvatarEditSchema.shape.characterId.safeParse(visit.characterId).success;
}

function sameVisit(a: AvatarOwnerVisit, b: AvatarOwnerVisit | null): boolean {
  return !!b && a.ownerId === b.ownerId && a.libraryId === b.libraryId &&
    a.bookId === b.bookId && a.characterId === b.characterId && a.visitId === b.visitId;
}

function expectedOf(snapshot: CharacterAvatarSnapshot, visit: AvatarOwnerVisit): Expected | null {
  if (snapshot.bookId !== visit.bookId || snapshot.characterId !== visit.characterId ||
      !["none", "missing", "ready"].includes(snapshot.avatar.status)) return null;
  const expected = characterAvatarEditSchema.shape.expected.safeParse({
    bookHash: snapshot.bookHash, manifestHash: snapshot.manifestHash
  });
  return expected.success ? expected.data : null;
}

function sameExpected(a: Expected, b: Expected | null): boolean {
  return !!b && a.bookHash === b.bookHash && a.manifestHash === b.manifestHash;
}

function exactSaved(snapshot: CharacterAvatarSnapshot, visit: AvatarOwnerVisit, expected: Expected,
  preview: AvatarPreviewTicket, altText: string) {
  const hashes = expectedOf(snapshot, visit);
  const avatar = snapshot.avatar;
  if (!hashes || hashes.bookHash !== expected.bookHash || !hashes.manifestHash ||
      hashes.manifestHash === expected.manifestHash || avatar.status !== "ready") return null;
  const role = avatar.role;
  const image = avatar.image;
  if (!characterAvatarEditSchema.safeParse({
    bookId: visit.bookId, characterId: visit.characterId, expected: hashes,
    avatar: { imageId: role.imageId, altText: role.altText }
  }).success || role.characterId !== visit.characterId || role.imageId !== image.id ||
      role.altText !== altText || image.mimeType !== "image/png" || image.sha256 !== preview.sha256 ||
      image.width !== preview.width || image.height !== preview.height || image.bytes !== preview.byteLength) return null;
  return {
    manifestHash: hashes.manifestHash,
    image: { id: image.id, width: image.width, height: image.height, byteLength: image.bytes, sha256: image.sha256 }
  };
}

/**
 * One bounded owner slot. Do not expose owner methods to the renderer. Terminal unknown state
 * stays blocked in memory; this is not crash-safe reconciliation and cannot authorize a retry.
 */
export function createAvatarAttemptOwner(deps: AvatarAttemptDependencies) {
  let active: Attempt | null = null;
  const issued = new Set<string>();
  const failure = (status: AvatarAttemptFailure["status"]): AvatarAttemptFailure => ({ status });
  const current = (attempt: Attempt): boolean => {
    try { return active === attempt && !attempt.retired && sameVisit(attempt.visit, deps.currentVisit()); }
    catch { return false; }
  };
  const release = (attempt: Attempt, status: AvatarAttemptFailure["status"]): AvatarAttemptFailure => {
    attempt.retired = true;
    delete attempt.bytes;
    if (active === attempt) active = null;
    return failure(status);
  };
  const unknown = (attempt: Attempt): AvatarAttemptFailure => {
    attempt.stage = "unresolved";
    return failure("unresolved");
  };
  const cancelAttempt = (attempt: Attempt): AvatarAttemptFailure => {
    if (active !== attempt) return failure("refused");
    if (attempt.stage === "publishing" || attempt.stage === "readback") return failure("busy");
    if (attempt.stage === "unresolved") return failure("unresolved");
    return release(attempt, "cancelled");
  };

  async function accept(attempt: Attempt, bytes: Uint8Array): Promise<AvatarPreviewResult> {
    if (active !== attempt || attempt.stage !== "selecting") return failure("refused");
    if (!current(attempt)) return release(attempt, "stale");
    attempt.stage = "validating";
    try {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_LOCAL_PORTRAIT_BYTES) {
        return release(attempt, "refused");
      }
      // Copy before the first await, so later caller mutations cannot change this selection.
      const owned = new Uint8Array(bytes);
      const inspection = inspectPngContainer(owned);
      if (!inspection || inspection.width > MAX_LOCAL_PORTRAIT_DIMENSION ||
          inspection.height > MAX_LOCAL_PORTRAIT_DIMENSION) return release(attempt, "refused");
      const digest = await deps.sha256(new Uint8Array(owned));
      if (!current(attempt)) return active === attempt ? release(attempt, "stale") : failure("cancelled");
      const fresh = expectedOf(await deps.readCurrent({ ...attempt.visit }), attempt.visit);
      if (!current(attempt)) return active === attempt ? release(attempt, "stale") : failure("cancelled");
      if (!attempt.expected || !sameExpected(attempt.expected, fresh)) return release(attempt, "stale");
      const ticket = deps.newTicket();
      if (!current(attempt)) return active === attempt ? release(attempt, "stale") : failure("cancelled");
      if (!ticketSchema.safeParse(ticket).success || issued.has(ticket) || issued.size >= MAX_TICKETS_PER_OWNER ||
          typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return release(attempt, "refused");
      issued.add(ticket);
      const preview = { ticket, width: inspection.width, height: inspection.height, byteLength: owned.byteLength, sha256: digest };
      attempt.preview = preview;
      attempt.bytes = owned;
      attempt.stage = "preview";
      return { status: "preview", preview: { ...preview } };
    } catch {
      return active === attempt ? release(attempt, "refused") : failure("cancelled");
    }
  }

  async function begin(): Promise<BeginResult> {
    if (active) return failure(active.stage === "unresolved" ? "unresolved" : "busy");
    if (issued.size >= MAX_TICKETS_PER_OWNER) return failure("refused");
    let visit: AvatarOwnerVisit | null;
    try { visit = deps.currentVisit(); } catch { return failure("refused"); }
    if (!validVisit(visit)) return failure("refused");
    const attempt: Attempt = { visit: { ...visit }, stage: "opening", retired: false };
    active = attempt;
    try {
      const expected = expectedOf(await deps.readCurrent({ ...attempt.visit }), attempt.visit);
      if (!current(attempt)) return active === attempt ? release(attempt, "stale") : failure("cancelled");
      if (!expected) return release(attempt, "refused");
      attempt.expected = expected;
      attempt.stage = "selecting";
      return { status: "selecting", selection: {
        accept: (bytes) => accept(attempt, bytes),
        cancel: () => cancelAttempt(attempt)
      } };
    } catch {
      return active === attempt ? release(attempt, "refused") : failure("cancelled");
    }
  }

  async function confirm(input: unknown): Promise<AvatarConfirmResult> {
    const checked = decisionSchema.safeParse(input);
    const attempt = active;
    if (!checked.success || !attempt?.preview || checked.data.ticket !== attempt.preview.ticket) return failure("refused");
    if (attempt.stage === "unresolved") return failure("unresolved");
    if (attempt.stage !== "preview") return failure("busy");
    if (!current(attempt) || !attempt.expected || !attempt.bytes) return release(attempt, "stale");
    // Claim once before any await. A racing confirm cannot dispatch another publication.
    attempt.stage = "checking";
    const { expected, preview, bytes } = attempt;
    const altText = checked.data.altText;
    try {
      const fresh = expectedOf(await deps.readCurrent({ ...attempt.visit }), attempt.visit);
      if (!current(attempt)) return active === attempt ? release(attempt, "stale") : failure("cancelled");
      if (!sameExpected(expected, fresh)) return release(attempt, "stale");
    } catch {
      return active === attempt ? release(attempt, "refused") : failure("cancelled");
    }
    if (!current(attempt)) return active === attempt ? release(attempt, "stale") : failure("cancelled");
    attempt.stage = "publishing";
    try {
      const result = await deps.publish({
        visit: { ...attempt.visit }, expected: { ...expected }, preview: { ...preview },
        bytes: new Uint8Array(bytes), altText,
        isCurrent: () => current(attempt) && attempt.stage === "publishing"
      });
      // The publication fence is valid only while the publisher owns its call, not readback.
      attempt.stage = "readback";
      // Once dispatched any unconfirmed result may have published an asset or manifest. Retain
      // the exact selection and block all new attempts, even for an apparently stale role result.
      if (!current(attempt) || result.status !== "saved") return unknown(attempt);
      const ack = exactSaved(result.snapshot, attempt.visit, expected, preview, altText);
      if (!ack) return unknown(attempt);
      const reread = exactSaved(await deps.readCurrent({ ...attempt.visit }), attempt.visit, expected, preview, altText);
      if (!current(attempt) || !reread || reread.manifestHash !== ack.manifestHash ||
          reread.image.id !== ack.image.id) return unknown(attempt);
      delete attempt.bytes;
      attempt.retired = true;
      active = null;
      return { status: "saved", image: reread.image };
    } catch {
      return unknown(attempt);
    }
  }

  function cancel(input: unknown): AvatarAttemptFailure {
    const checked = cancelSchema.safeParse(input);
    if (!checked.success || !active || checked.data.ticket !== active.preview?.ticket) return failure("refused");
    return cancelAttempt(active);
  }

  function retire(visit: AvatarOwnerVisit): void {
    const attempt = active;
    if (!attempt || !sameVisit(attempt.visit, visit)) return;
    attempt.retired = true;
    if (attempt.stage !== "publishing" && attempt.stage !== "readback" && attempt.stage !== "unresolved") release(attempt, "cancelled");
  }

  return {
    // Host-only methods. A real adapter must never serialize the selection or accept bytes from renderer.
    owner: { begin, retire },
    // Only these pure decision methods may be wired to checked renderer IPC after qualification.
    decisions: { confirm, cancel },
    state: (): Stage | "idle" => active?.stage ?? "idle"
  };
}
