import type { VoiceOperationView } from "@ai-book-studio/core/ipc";

type VoiceKind = VoiceOperationView["kind"];
type VoiceStatus = Exclude<VoiceOperationView["status"], null>;

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function positiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function sameCharge(left: VoiceOperationView["charge"], right: VoiceOperationView["charge"]): boolean {
  if (left.state !== right.state) return false;
  if (left.state === "reported" && right.state === "reported") return left.usd === right.usd;
  if (left.state === "mixed" && right.state === "mixed") {
    return left.reportedUsd === right.reportedUsd && left.unknownChunks === right.unknownChunks;
  }
  return true;
}

/** A newer revision may repeat terminal facts, but may not contradict them. */
function sameTerminalFacts(left: VoiceOperationView, right: VoiceOperationView): boolean {
  return left.operationId === right.operationId && left.rendererRequestId === right.rendererRequestId &&
    left.kind === right.kind && left.phase === right.phase && left.status === right.status &&
    left.cancelled === right.cancelled && left.connectionLabel === right.connectionLabel &&
    left.model === right.model && left.voice === right.voice && left.plannedChunks === right.plannedChunks &&
    left.dispatchedChunks === right.dispatchedChunks && left.settledChunks === right.settledChunks &&
    left.unsentChunks === right.unsentChunks && sameCharge(left.charge, right.charge) &&
    left.message === right.message && left.finalChunkOutcome === right.finalChunkOutcome;
}

/**
 * One renderer's local correlation, not host authorization. The host still mints the operation
 * id and authenticates its owning window. Unknown completion is never permission to retry.
 */
export class VoiceAttempt {
  private id: number | null = null;
  private revision = 0;
  private settled: VoiceOperationView | null = null;
  private invokeFinished = false;
  private matchedInvoke = false;
  private premintRefused = false;
  private stopRequested = false;
  private stopSent = false;

  constructor(readonly kind: VoiceKind, readonly rendererRequestId: string) {
    if (rendererRequestId.length !== 36 || !REQUEST_ID.test(rendererRequestId)) {
      throw new Error("A fresh voice request identity could not be created.");
    }
  }

  get operationId(): number | null {
    return this.id;
  }

  get receipt(): VoiceOperationView | null {
    return this.settled;
  }

  get cancelled(): boolean {
    return this.stopRequested;
  }

  /** An exact successful invoke is necessary but not sufficient after local or host cancellation. */
  get mayDeliver(): boolean {
    return this.matchedInvoke && this.settled?.status === "success" &&
      !this.stopRequested && !this.settled.cancelled;
  }

  /** Terminal notice alone must not release the owning invoke or admit another request. */
  get pending(): boolean {
    return !this.invokeFinished || (!this.settled && !this.premintRefused);
  }

  private matches(view: VoiceOperationView): boolean {
    return view.rendererRequestId === this.rendererRequestId && view.kind === this.kind &&
      positiveSafeInteger(view.operationId) && positiveSafeInteger(view.viewRevision) &&
      (this.id === null || view.operationId === this.id);
  }

  /** Accept only this attempt's monotonic views. Once settled, no event can reopen it. */
  accept(view: VoiceOperationView): boolean {
    if (!this.pending || this.settled || !this.matches(view) || view.viewRevision <= this.revision) return false;
    if (view.phase === "settled") {
      if (view.status !== "success" && view.status !== "refusal" &&
          view.status !== "failure" && view.status !== "cancellation") return false;
    } else if ((view.phase !== "starting" && view.phase !== "in-flight" && view.phase !== "cancelling") ||
               view.status !== null) return false;
    this.id = view.operationId;
    this.revision = view.viewRevision;
    if (view.phase === "settled") this.settled = view;
    return true;
  }

  /**
   * The invoke result itself must contain the same host-minted id, correlation and terminal
   * status before the renderer may use its text/audio. A pre-mint refusal with no bound id
   * is the one known no-dispatch outcome that carries no receipt.
   */
  finish(status: VoiceStatus, receipt: VoiceOperationView | null): boolean {
    if (this.invokeFinished) return false;
    if (receipt === null) {
      this.premintRefused = status === "refusal" && this.id === null;
      this.invokeFinished = true;
      return this.premintRefused;
    }
    const matched = this.matches(receipt) && receipt.phase === "settled" &&
      receipt.status === status && receipt.viewRevision >= this.revision &&
      (this.settled ? sameTerminalFacts(this.settled, receipt) : this.accept(receipt));
    if (matched) {
      this.settled = receipt;
      this.revision = receipt.viewRevision;
      this.matchedInvoke = true;
    }
    this.invokeFinished = true;
    return matched;
  }

  /** The invoke was lost or malformed. Preserve a known terminal receipt; otherwise stay pending. */
  loseInvoke(): void {
    this.invokeFinished = true;
  }

  requestCancel(): void {
    this.stopRequested = true;
  }

  /** The caller sends at most one cancellation, and only after binding its own host id. */
  takeCancelId(): number | null {
    if (!this.stopRequested || this.stopSent || this.settled || !this.pending || this.id === null) return null;
    this.stopSent = true;
    return this.id;
  }
}

/** No UUID fallback: without a fresh opaque identity the renderer must not invoke the service. */
export function newVoiceAttempt(kind: VoiceKind): VoiceAttempt | null {
  try {
    return typeof globalThis.crypto?.randomUUID === "function"
      ? new VoiceAttempt(kind, globalThis.crypto.randomUUID())
      : null;
  } catch {
    return null;
  }
}
