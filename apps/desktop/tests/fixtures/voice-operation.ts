import type {
  VoiceChargeView,
  VoiceOperationView,
  VoiceSpokenOutcome,
  VoiceTranscriptionOutcome
} from "@ai-book-studio/core/ipc";

type VoiceKind = VoiceOperationView["kind"];
type VoiceStatus = Exclude<VoiceOperationView["status"], null>;
type TerminalCharge = Exclude<VoiceChargeView, { state: "pending" }>;
type RouteLabels = Pick<VoiceOperationView, "connectionLabel" | "model" | "voice">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface SyntheticVoiceHandle {
  readonly kind: VoiceKind;
  readonly operationId: number;
  readonly rendererRequestId: string;
}

interface Progress {
  readonly phase: "in-flight" | "cancelling";
  readonly dispatchedChunks: number;
  readonly settledChunks: number;
  readonly route: RouteLabels;
}

interface Settlement {
  readonly status: VoiceStatus;
  readonly cancelled: boolean;
  readonly settledChunks: number;
  readonly route: RouteLabels;
  readonly charge: TerminalCharge;
  readonly message: string | null;
  readonly finalChunkOutcome: VoiceStatus | null;
}

type TerminalRefusal = Extract<VoiceSpokenOutcome, { status: "refusal" | "failure" | "cancellation" }>;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function copy(view: VoiceOperationView): VoiceOperationView {
  return { ...view, charge: { ...view.charge } };
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function checkPinnedRoute(prior: VoiceOperationView, route: RouteLabels): void {
  if (prior.dispatchedChunks > 0 || prior.connectionLabel !== "" || prior.model !== "" || prior.voice !== null) {
    check(prior.connectionLabel === route.connectionLabel && prior.model === route.model && prior.voice === route.voice,
      "Synthetic pinned voice route cannot change.");
  }
}

/**
 * Test-only synthetic host views. Each fixture is local to one test. Normal receipts derive
 * correlation from the captured invoke, not a static token or a fabricated legacy success.
 * This is not a host ledger or authorization simulator; integration tests retain their real
 * injected host where already present. The caller controls event/ACK order and transport loss.
 */
export class SyntheticVoiceOperations {
  private nextId = 0;
  private nextRevision = 0;
  private seen = new Set<string>();
  private views = new Map<SyntheticVoiceHandle, VoiceOperationView>();

  begin(kind: VoiceKind, input: unknown, plannedChunks = 1): SyntheticVoiceHandle {
    const rendererRequestId = input !== null && typeof input === "object"
      ? (input as { rendererRequestId?: unknown }).rendererRequestId : undefined;
    check(typeof rendererRequestId === "string" && rendererRequestId.length === 36 && UUID.test(rendererRequestId),
      "Synthetic voice invoke is missing its fresh canonical renderer request id.");
    check(!this.seen.has(rendererRequestId), "Synthetic voice invoke reused a renderer request id.");
    check(kind === "stt" || kind === "tts", "Synthetic voice invoke kind is invalid.");
    check(count(plannedChunks) && plannedChunks > 0, "Synthetic voice planned chunks are invalid.");
    this.seen.add(rendererRequestId);
    const handle = Object.freeze({ kind, rendererRequestId, operationId: ++this.nextId });
    this.views.set(handle, {
      ...handle, viewRevision: ++this.nextRevision, phase: "starting", status: null, cancelled: false,
      connectionLabel: "", model: "", voice: null,
      plannedChunks, dispatchedChunks: 0, settledChunks: 0, unsentChunks: 0,
      charge: { state: "pending" }, message: null, finalChunkOutcome: null
    });
    return handle;
  }

  private current(handle: SyntheticVoiceHandle): VoiceOperationView {
    const view = this.views.get(handle);
    check(view, "Unknown synthetic voice handle.");
    return view;
  }

  view(handle: SyntheticVoiceHandle): VoiceOperationView {
    return copy(this.current(handle));
  }

  advance(handle: SyntheticVoiceHandle, progress: Progress): VoiceOperationView {
    const prior = this.current(handle);
    check(prior.phase !== "settled", "Synthetic terminal view cannot reopen.");
    check(progress.phase === "in-flight" || progress.phase === "cancelling", "Synthetic voice phase is invalid.");
    check(!prior.cancelled || progress.phase === "cancelling", "Synthetic cancellation cannot reverse.");
    check(count(progress.dispatchedChunks) && count(progress.settledChunks) &&
      progress.dispatchedChunks >= prior.dispatchedChunks && progress.settledChunks >= prior.settledChunks &&
      progress.settledChunks <= progress.dispatchedChunks && progress.dispatchedChunks <= prior.plannedChunks &&
      (progress.phase !== "in-flight" || progress.dispatchedChunks > 0), "Synthetic voice progress is invalid.");
    check(!prior.cancelled || progress.dispatchedChunks === prior.dispatchedChunks,
      "Synthetic cancellation cannot dispatch another chunk.");
    checkPinnedRoute(prior, progress.route);
    const next: VoiceOperationView = {
      ...prior, viewRevision: ++this.nextRevision, phase: progress.phase, cancelled: progress.phase === "cancelling",
      connectionLabel: progress.route.connectionLabel, model: progress.route.model, voice: progress.route.voice,
      dispatchedChunks: progress.dispatchedChunks, settledChunks: progress.settledChunks,
      unsentChunks: prior.plannedChunks - progress.settledChunks
    };
    this.views.set(handle, next);
    return copy(next);
  }

  settle(handle: SyntheticVoiceHandle, settlement: Settlement): VoiceOperationView {
    const prior = this.current(handle);
    check(prior.phase !== "settled", "Synthetic terminal view cannot be replaced.");
    check(settlement.status === "success" || settlement.status === "refusal" ||
      settlement.status === "failure" || settlement.status === "cancellation", "Synthetic terminal status is invalid.");
    check(count(settlement.settledChunks) && settlement.settledChunks >= prior.dispatchedChunks &&
      settlement.settledChunks <= prior.plannedChunks, "Synthetic terminal chunk counts are invalid.");
    check(!prior.cancelled || settlement.settledChunks === prior.dispatchedChunks,
      "Synthetic cancellation cannot dispatch another chunk.");
    checkPinnedRoute(prior, settlement.route);
    check((settlement.status !== "success" || settlement.settledChunks === prior.plannedChunks) &&
      (settlement.status === "success" ? settlement.message === null : typeof settlement.message === "string"),
      "Synthetic terminal status is inconsistent.");
    check((!prior.cancelled && settlement.status !== "cancellation") || settlement.cancelled,
      "Synthetic cancellation cannot disappear.");
    const charge = settlement.charge;
    check(charge.state === "none" || charge.state === "reported" || charge.state === "unknown" || charge.state === "mixed",
      "Synthetic terminal charge is not settled.");
    check((settlement.settledChunks === 0) === (charge.state === "none"), "Synthetic terminal charge does not match dispatch.");
    if (charge.state === "reported") check(Number.isFinite(charge.usd) && charge.usd >= 0, "Synthetic reported charge is invalid.");
    // The real host selects mixed before rounding the positive raw subtotal to six decimals.
    if (charge.state === "mixed") check(Number.isFinite(charge.reportedUsd) && charge.reportedUsd >= 0 &&
      count(charge.unknownChunks) && charge.unknownChunks > 0 && charge.unknownChunks < settlement.settledChunks,
      "Synthetic mixed charge is invalid.");
    check(settlement.settledChunks === 0 ? settlement.finalChunkOutcome === null :
      settlement.finalChunkOutcome === "success" || settlement.finalChunkOutcome === "refusal" ||
      settlement.finalChunkOutcome === "failure" || settlement.finalChunkOutcome === "cancellation",
      "Synthetic final chunk outcome is inconsistent.");
    const next: VoiceOperationView = {
      ...prior, viewRevision: ++this.nextRevision, phase: "settled", status: settlement.status, cancelled: settlement.cancelled,
      connectionLabel: settlement.route.connectionLabel, model: settlement.route.model, voice: settlement.route.voice,
      dispatchedChunks: settlement.settledChunks, settledChunks: settlement.settledChunks,
      unsentChunks: prior.plannedChunks - settlement.settledChunks,
      charge: { ...charge }, message: settlement.message, finalChunkOutcome: settlement.finalChunkOutcome
    };
    this.views.set(handle, next);
    return copy(next);
  }

  /** Read back the exact terminal facts; optionally model the host minting a newer view revision. */
  receipt(handle: SyntheticVoiceHandle, refresh = false): VoiceOperationView {
    const prior = this.current(handle);
    check(prior.phase === "settled", "Synthetic invoke cannot acknowledge before settlement.");
    const view = refresh ? { ...prior, viewRevision: ++this.nextRevision } : prior;
    this.views.set(handle, view);
    return copy(view);
  }

  transcription(handle: SyntheticVoiceHandle, transcript: Extract<VoiceTranscriptionOutcome, { status: "success" }>["transcript"]): VoiceTranscriptionOutcome {
    const receipt = this.receipt(handle);
    check(receipt.kind === "stt" && receipt.status === "success", "Synthetic transcription requires an exact successful STT receipt.");
    check(transcript.connectionLabel === receipt.connectionLabel && transcript.model === receipt.model,
      "Synthetic transcription payload does not match its receipt route.");
    check(receipt.charge.state === "reported" ? typeof transcript.costUsd === "number" &&
      Number.isFinite(transcript.costUsd) && transcript.costUsd >= 0 &&
      Math.round(transcript.costUsd * 1e6) / 1e6 === receipt.charge.usd : transcript.costUsd === null,
      "Synthetic transcription payload does not match its reported charge.");
    return { status: "success", transcript, receipt };
  }

  speech(handle: SyntheticVoiceHandle, reply: Extract<VoiceSpokenOutcome, { status: "success" }>["reply"]): VoiceSpokenOutcome {
    const receipt = this.receipt(handle);
    check(receipt.kind === "tts" && receipt.status === "success", "Synthetic speech requires an exact successful TTS receipt.");
    check(reply.connectionLabel === receipt.connectionLabel && reply.model === receipt.model &&
      (reply.voice ?? null) === receipt.voice && reply.chunks === receipt.settledChunks,
      "Synthetic speech payload does not match its receipt route or chunks.");
    return { status: "success", reply, receipt };
  }

  refusal(handle: SyntheticVoiceHandle): TerminalRefusal {
    const receipt = this.receipt(handle);
    check(receipt.status === "refusal" || receipt.status === "failure" || receipt.status === "cancellation",
      "Synthetic refusal requires a non-success terminal receipt.");
    check(receipt.message !== null, "Synthetic refusal requires an explicit message.");
    return { status: receipt.status, message: receipt.message, receipt };
  }
}

/** The one explicit no-dispatch fixture is an actual pre-mint refusal; never a null success. */
export function syntheticPremintRefusal(message: string): TerminalRefusal {
  return { status: "refusal", message, receipt: null };
}
