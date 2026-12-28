import { characterAvatarEditSchema, imageIdSchema } from "@ai-book-studio/core/images/schema";
import { MAX_LOCAL_PORTRAIT_BYTES, MAX_LOCAL_PORTRAIT_DIMENSION, type CharacterAvatarSnapshot } from "@ai-book-studio/core/images/store";
import type { AvatarPreviewTicket, AvatarConfirmResult } from "@ai-book-studio/core/images/avatar-picker-attempt";

/**
 * Renderer-side profile admission only. The shell must supply the actual selected library
 * identity and checked persisted-character snapshot, and retire the visit on draft change,
 * route change, removal, profile closure or library replacement. These flags are UX guards,
 * never host authority. Receipts are ordinary typed host observations, not a hostile wire decoder.
 * No chooser, IPC, image bytes, provider, path or removal route here.
 */
export interface CharacterAvatarVisitInput {
  readonly library: object;
  readonly bookId: string;
  readonly characterId: string;
  readonly expected: { readonly bookHash: string; readonly manifestHash: string | null } | null;
  readonly persisted: boolean;
  readonly dirty: boolean;
  readonly available: boolean;
}

export type CharacterAvatarVisit = Readonly<CharacterAvatarVisitInput>;
export type CharacterAvatarAttempt = Readonly<{ visit: CharacterAvatarVisit }>;
export type CharacterAvatarDecision = Readonly<{
  attempt: CharacterAvatarAttempt;
  ticket: string;
  altText: string;
}>;
export type CharacterAvatarCancel = Readonly<{ attempt: CharacterAvatarAttempt; ticket: string }>;
type SavedImage = Extract<AvatarConfirmResult, { status: "saved" }>["image"];

/** These observations are supplied by a future checked host, never inferred from a generic IPC error. */
export type CharacterAvatarSelectionReceipt =
  | { readonly kind: "preview"; readonly preview: AvatarPreviewTicket }
  | { readonly kind: "not-published"; readonly proof: "cancelled" | "refused" | "stale" }
  | { readonly kind: "unknown" };
export type CharacterAvatarConfirmationReceipt =
  | { readonly kind: "saved"; readonly image: SavedImage; readonly readback: CharacterAvatarSnapshot }
  | { readonly kind: "not-published"; readonly proof: "cancelled" | "refused" | "stale" }
  | { readonly kind: "unknown" };
type NoPublicationReceipt = Extract<CharacterAvatarConfirmationReceipt, { kind: "not-published" }>;

type Entry =
  | { attempt: CharacterAvatarAttempt; phase: "selecting" | "selection-unknown" | "retire-required" }
  | { attempt: CharacterAvatarAttempt; phase: "preview"; preview: AvatarPreviewTicket }
  | { attempt: CharacterAvatarAttempt; phase: "cancelling" | "cancel-unknown"; cancel: CharacterAvatarCancel }
  | { attempt: CharacterAvatarAttempt; phase: "confirming" | "confirmation-unknown"; decision: CharacterAvatarDecision; preview: AvatarPreviewTicket }
  | { attempt: CharacterAvatarAttempt; phase: "saved"; image: SavedImage; bookHash: string; manifestHash: string; present: boolean };

export type CharacterAvatarAdmissionView =
  | { readonly state: "stale" | "unavailable" | "save-character-first" | "save-draft-first" | "unverified" | "idle" | "blocked" }
  | { readonly state: "selecting" | "cancelling" | "confirming" | "retire-required" | "unknown" | "reconcile-saved" }
  | { readonly state: "preview"; readonly preview: AvatarPreviewTicket }
  | { readonly state: "saved"; readonly image: SavedImage; readonly handoffAvailable: true };

function validPreview(value: AvatarPreviewTicket): boolean {
  return !!value && typeof value.ticket === "string" && typeof value.sha256 === "string" &&
    /^[a-f0-9]{32}$/.test(value.ticket) && /^[a-f0-9]{64}$/.test(value.sha256) &&
    Number.isInteger(value.width) && value.width > 0 && value.width <= MAX_LOCAL_PORTRAIT_DIMENSION &&
    Number.isInteger(value.height) && value.height > 0 && value.height <= MAX_LOCAL_PORTRAIT_DIMENSION &&
    Number.isInteger(value.byteLength) && value.byteLength > 0 && value.byteLength <= MAX_LOCAL_PORTRAIT_BYTES;
}

function noPublication(receipt: NoPublicationReceipt): boolean {
  return !!receipt && receipt.kind === "not-published" &&
    (receipt.proof === "cancelled" || receipt.proof === "refused" || receipt.proof === "stale");
}

function eligible(visit: CharacterAvatarVisit): boolean {
  return visit.available && visit.persisted && !visit.dirty && visit.expected !== null;
}

function matchesSaved(
  visit: CharacterAvatarVisit, decision: CharacterAvatarDecision, preview: AvatarPreviewTicket,
  receipt: Extract<CharacterAvatarConfirmationReceipt, { kind: "saved" }>
): boolean {
  const { image, readback } = receipt;
  if (!visit.expected || !image || !readback || readback.bookId !== visit.bookId ||
      readback.characterId !== visit.characterId || readback.bookHash !== visit.expected.bookHash ||
      !readback.manifestHash || readback.manifestHash === visit.expected.manifestHash ||
      readback.avatar?.status !== "ready") return false;
  const { role, image: observed } = readback.avatar;
  if (!role || !observed || !characterAvatarEditSchema.safeParse({
    bookId: visit.bookId, characterId: visit.characterId,
    expected: { bookHash: readback.bookHash, manifestHash: readback.manifestHash },
    avatar: { imageId: role.imageId, altText: role.altText }
  }).success) return false;
  return imageIdSchema.safeParse(image.id).success && role.characterId === visit.characterId &&
    role.imageId === image.id && role.altText === decision.altText &&
    observed.id === image.id && observed.mimeType === "image/png" &&
    observed.width === image.width && observed.height === image.height && observed.bytes === image.byteLength &&
    observed.sha256 === image.sha256 && image.width === preview.width && image.height === preview.height &&
    image.byteLength === preview.byteLength && image.sha256 === preview.sha256;
}

/**
 * One retained local slot across visits. A lost or ambiguous acknowledgement blocks new
 * intake, including across a profile or library switch. The main-process owner must also
 * enforce this independently and supply real checked receipts; this is not crash recovery.
 */
export class CharacterAvatarAdmission {
  private current: CharacterAvatarVisit | null = null;
  private entry: Entry | null = null;

  enter(input: CharacterAvatarVisitInput): CharacterAvatarVisit | null {
    this.retireCurrent();
    if (!input.library || typeof input.library !== "object" ||
        !characterAvatarEditSchema.shape.bookId.safeParse(input.bookId).success ||
        !characterAvatarEditSchema.shape.characterId.safeParse(input.characterId).success ||
        (input.expected !== null && !characterAvatarEditSchema.shape.expected.safeParse(input.expected).success) ||
        typeof input.available !== "boolean" || typeof input.persisted !== "boolean" || typeof input.dirty !== "boolean") return null;
    const visit = Object.freeze({ library: input.library, bookId: input.bookId, characterId: input.characterId,
      expected: input.expected === null ? null : Object.freeze({ ...input.expected }),
      persisted: input.persisted, dirty: input.dirty, available: input.available });
    this.current = visit;
    return visit;
  }

  retire(visit: CharacterAvatarVisit): void {
    if (this.current === visit) this.retireCurrent();
  }

  private retireCurrent(): void {
    if (this.entry?.phase === "preview") this.entry = { attempt: this.entry.attempt, phase: "retire-required" };
    if (this.entry?.phase === "saved") this.entry = { ...this.entry, present: false };
    this.current = null;
  }

  view(visit: CharacterAvatarVisit): CharacterAvatarAdmissionView {
    if (this.current !== visit) return { state: "stale" };
    const entry = this.entry;
    if (entry && entry.attempt.visit !== visit) return { state: "blocked" };
    if (entry?.phase === "preview") return { state: "preview", preview: entry.preview };
    if (entry?.phase === "saved") return entry.present
      ? { state: "saved", image: entry.image, handoffAvailable: true } : { state: "reconcile-saved" };
    if (entry?.phase === "selection-unknown" || entry?.phase === "cancel-unknown" || entry?.phase === "confirmation-unknown") return { state: "unknown" };
    if (entry) return { state: entry.phase };
    if (!visit.available) return { state: "unavailable" };
    if (!visit.persisted) return { state: "save-character-first" };
    if (visit.dirty) return { state: "save-draft-first" };
    return { state: visit.expected ? "idle" : "unverified" };
  }

  begin(visit: CharacterAvatarVisit): CharacterAvatarAttempt | null {
    if (this.current !== visit || this.entry || !eligible(visit)) return null;
    const attempt = Object.freeze({ visit });
    this.entry = { attempt, phase: "selecting" };
    return attempt;
  }

  settleSelection(attempt: CharacterAvatarAttempt, receipt: CharacterAvatarSelectionReceipt): boolean {
    const entry = this.entry;
    if (!entry || entry.attempt !== attempt || (entry.phase !== "selecting" && entry.phase !== "selection-unknown")) return false;
    if (receipt?.kind === "not-published" && noPublication(receipt)) {
      this.entry = null;
      return true;
    }
    if (receipt?.kind === "preview" && validPreview(receipt.preview)) {
      if (this.current !== attempt.visit || entry.phase !== "selecting") {
        this.entry = { attempt, phase: "retire-required" };
        return false;
      }
      const { ticket, width, height, byteLength, sha256 } = receipt.preview;
      this.entry = { attempt, phase: "preview", preview: Object.freeze({ ticket, width, height, byteLength, sha256 }) };
      return true;
    }
    this.entry = { attempt, phase: "selection-unknown" };
    return false;
  }

  beginCancel(visit: CharacterAvatarVisit, attempt: CharacterAvatarAttempt): CharacterAvatarCancel | null {
    const entry = this.entry;
    if (this.current !== visit || entry?.attempt !== attempt || attempt.visit !== visit || entry.phase !== "preview") return null;
    const cancel = Object.freeze({ attempt, ticket: entry.preview.ticket });
    this.entry = { attempt, phase: "cancelling", cancel };
    return cancel;
  }

  settleCancel(cancel: CharacterAvatarCancel, receipt: NoPublicationReceipt | { kind: "unknown" }): boolean {
    const entry = this.entry;
    if (!entry || (entry.phase !== "cancelling" && entry.phase !== "cancel-unknown") || entry.cancel !== cancel) return false;
    if (receipt?.kind === "not-published" && noPublication(receipt)) {
      this.entry = null;
      return true;
    }
    this.entry = { ...entry, phase: "cancel-unknown" };
    return false;
  }

  /** A retired or never-confirmed preview may clear only after authoritative host retirement. */
  settleRetired(attempt: CharacterAvatarAttempt, receipt: NoPublicationReceipt): boolean {
    const entry = this.entry;
    if (!entry || entry.attempt !== attempt || entry.phase !== "retire-required" || !noPublication(receipt)) return false;
    this.entry = null;
    return true;
  }

  beginConfirm(visit: CharacterAvatarVisit, attempt: CharacterAvatarAttempt, altText: string): CharacterAvatarDecision | null {
    const entry = this.entry;
    if (this.current !== visit || !eligible(visit) || attempt.visit !== visit || entry?.attempt !== attempt ||
        entry.phase !== "preview" || !characterAvatarEditSchema.shape.avatar.unwrap().shape.altText.safeParse(altText).success) return null;
    const decision = Object.freeze({ attempt, ticket: entry.preview.ticket, altText });
    this.entry = { attempt, phase: "confirming", decision, preview: entry.preview };
    return decision;
  }

  settleConfirmation(decision: CharacterAvatarDecision, receipt: CharacterAvatarConfirmationReceipt): boolean {
    const entry = this.entry;
    if (!entry || (entry.phase !== "confirming" && entry.phase !== "confirmation-unknown") || entry.decision !== decision) return false;
    if (receipt?.kind === "not-published" && noPublication(receipt)) {
      this.entry = null;
      return true;
    }
    if (receipt?.kind === "saved" && matchesSaved(entry.attempt.visit, decision, entry.preview, receipt)) {
      const { id, width, height, byteLength, sha256 } = receipt.image;
      this.entry = { attempt: entry.attempt, phase: "saved", image: Object.freeze({ id, width, height, byteLength, sha256 }),
        bookHash: receipt.readback.bookHash, manifestHash: receipt.readback.manifestHash!,
        present: entry.phase === "confirming" && this.current === entry.attempt.visit };
      return true;
    }
    this.entry = { ...entry, phase: "confirmation-unknown" };
    return false;
  }

  /** No late result may repaint a new profile, or auto-present after an uncertain acknowledgement. */
  takeSaved(visit: CharacterAvatarVisit, attempt: CharacterAvatarAttempt): SavedImage | null {
    const entry = this.entry;
    if (this.current !== visit || entry?.attempt !== attempt || attempt.visit !== visit || entry.phase !== "saved" || !entry.present) return null;
    this.entry = { ...entry, present: false };
    return entry.image;
  }

  /** Explicit acknowledgement after a fresh checked host read. No unresolved slot can be cleared. */
  acknowledgeSaved(visit: CharacterAvatarVisit): boolean {
    const entry = this.entry;
    if (this.current !== visit || entry?.phase !== "saved" || entry.present ||
        visit.library !== entry.attempt.visit.library || visit.bookId !== entry.attempt.visit.bookId ||
        visit.characterId !== entry.attempt.visit.characterId || !visit.persisted || !visit.available ||
        !visit.expected || visit.expected.bookHash !== entry.bookHash || visit.expected.manifestHash !== entry.manifestHash) return false;
    this.entry = null;
    return true;
  }
}
