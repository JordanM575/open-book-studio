import { bookStudioMetadataSchema, type BookStudioMetadata } from "@ai-book-studio/core/portable-metadata";
import { idSchema } from "@ai-book-studio/core/schema";

/**
 * Renderer-only admission. The shell supplies one stable opaque identity for the actual selected
 * library, shared by all of its visits, and retains this owner above route/dialog remounts.
 * This is not a durable idempotency record or host authorization; a generic failed invoke cannot
 * prove publication did not occur (create may fail after the book file was committed).
 */
export interface NewBookVisit {
  readonly library: object;
}

export interface NewBookDraft {
  readonly title: string;
  readonly description: string;
  readonly studioMetadata?: unknown;
}

export interface NewBookInput {
  readonly title: string;
  readonly description: string;
  readonly studioMetadata?: BookStudioMetadata;
}

export interface NewBookAttempt {
  readonly visit: NewBookVisit;
  readonly input: NewBookInput;
}

export type NewBookReceipt =
  | { readonly state: "created"; readonly bookId: string }
  // Only an authoritative checked no-publication result may use this case. A transport error,
  // ordinary Result.error, catalogue read failure, or list-by-title comparison is not that proof.
  | { readonly state: "not-created"; readonly proof: "refused" | "not-kept" }
  | { readonly state: "uncertain" };

export type NewBookAdmissionView =
  | { readonly state: "stale" }
  | { readonly state: "idle" }
  | { readonly state: "pending" }
  | { readonly state: "uncertain" }
  | { readonly state: "created"; readonly bookId: string; readonly handoffAvailable: boolean }
  | { readonly state: "not-created"; readonly proof: "refused" | "not-kept" };

type Entry =
  | { readonly attempt: NewBookAttempt; readonly state: "pending" | "uncertain" }
  | { readonly attempt: NewBookAttempt; readonly state: "created"; readonly bookId: string; handoffAvailable: boolean }
  | { readonly attempt: NewBookAttempt; readonly state: "not-created"; readonly proof: "refused" | "not-kept" };

function captureDraft(draft: NewBookDraft): NewBookInput | null {
  const title = draft.title.trim();
  const description = draft.description.trim();
  if (!title || title.length > 300 || description.length > 20_000) return null;
  if (draft.studioMetadata === undefined) return Object.freeze({ title, description });
  const parsed = bookStudioMetadataSchema.safeParse(draft.studioMetadata);
  if (!parsed.success) return null;
  // Parse produces a detached copy. Freeze the small portable shape before admitting the invoke.
  const metadata = parsed.data;
  if (metadata.tags) Object.freeze(metadata.tags);
  if (metadata.narrator) Object.freeze(metadata.narrator);
  return Object.freeze({ title, description, studioMetadata: Object.freeze(metadata) });
}

export class NewBookAdmission {
  private current: NewBookVisit | null = null;
  private entries = new WeakMap<object, Entry>();

  /** Initial dialog visit or an actual external route/library replacement. Never releases a write. */
  enter(library: object): NewBookVisit {
    const visit = Object.freeze({ library });
    this.current = visit;
    return visit;
  }

  view(visit: NewBookVisit): NewBookAdmissionView {
    if (this.current !== visit) return { state: "stale" };
    const entry = this.entries.get(visit.library);
    if (!entry) return { state: "idle" };
    if (entry.state === "created") return {
      state: entry.state, bookId: entry.bookId,
      handoffAvailable: entry.attempt.visit === visit && entry.handoffAvailable
    };
    if (entry.state === "not-created") return { state: entry.state, proof: entry.proof };
    return { state: entry.state };
  }

  /** Every submit route (click, native form event, keyboard) uses this synchronous latch. */
  begin(visit: NewBookVisit, draft: NewBookDraft): NewBookAttempt | null {
    if (this.current !== visit || this.entries.has(visit.library)) return null;
    const input = captureDraft(draft);
    if (!input) return null;
    const attempt = Object.freeze({ visit, input });
    this.entries.set(visit.library, { attempt, state: "pending" });
    return attempt;
  }

  /** Ordinary Cancel/X/Escape/outside must all consult this before closing or resetting the form. */
  close(visit: NewBookVisit): boolean {
    if (this.current !== visit) return false;
    const entry = this.entries.get(visit.library);
    if (entry?.state === "pending" && entry.attempt.visit === visit) return false;
    this.current = null;
    return true;
  }

  /** Forced departure cannot cancel an admitted write, or turn its later result into new-route UI. */
  retire(visit: NewBookVisit): void {
    if (this.current === visit) this.current = null;
  }

  /**
   * Only the exact admitted invoke may report completion. Capture the selected library owner at
   * dispatch; never retarget a running request through whichever library is now selected.
   */
  settle(attempt: NewBookAttempt, receipt: NewBookReceipt): boolean {
    const library = attempt.visit.library;
    const entry = this.entries.get(library);
    if (!entry || entry.attempt !== attempt || (entry.state !== "pending" && entry.state !== "uncertain")) return false;
    if (receipt.state === "created") {
      if (!idSchema.safeParse(receipt.bookId).success || !receipt.bookId.startsWith("book_")) {
        this.entries.set(library, { attempt, state: "uncertain" });
        return false;
      }
      this.entries.set(library, { attempt, state: "created", bookId: receipt.bookId,
        handoffAvailable: entry.state === "pending" && this.current === attempt.visit });
    } else if (receipt.state === "not-created" && (receipt.proof === "refused" || receipt.proof === "not-kept")) {
      this.entries.set(library, { attempt, state: "not-created", proof: receipt.proof });
    } else {
      this.entries.set(library, { attempt, state: "uncertain" });
    }
    return true;
  }

  /**
   * Claim only after any asynchronous refresh, immediately before the synchronous real open-book
   * handoff. An old visit or previously uncertain result is never permission to navigate.
   */
  takeCreatedBook(visit: NewBookVisit, attempt: NewBookAttempt): string | null {
    if (this.current !== visit || attempt.visit !== visit) return null;
    const entry = this.entries.get(visit.library);
    if (entry?.attempt !== attempt || entry.state !== "created" || !entry.handoffAvailable) return null;
    entry.handoffAvailable = false;
    return entry.bookId;
  }

  /**
   * A deliberate acknowledgement can clear a proven no-publication receipt. A confirmed created
   * book may be acknowledged only from a later visit; the original visit cannot submit a second
   * book. An uncertain result remains blocked even after close/reopen.
   */
  acknowledge(visit: NewBookVisit): boolean {
    if (this.current !== visit) return false;
    const entry = this.entries.get(visit.library);
    if (!entry || (entry.state !== "not-created" &&
        (entry.state !== "created" || entry.attempt.visit === visit))) return false;
    return this.entries.delete(visit.library);
  }
}
