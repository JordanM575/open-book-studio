import { z } from "zod";
import { copyValue, freeze, sameValue, type Immutable } from "./authoring/value";

/**
 * Internal, disconnected acceptance contract for the first native Markdown Files slice (JMC-65).
 * The native host must own the selected library, saved capture, renderer, consent, directory
 * descriptor, real atomic no-replace writer, cancellation gate and readback. This disconnected
 * in-memory reducer verifies the shape and ordering of supplied observations only; it performs none of those actions.
 * No package/renderer export, native registration, arbitrary path, Share activity or provider.
 */
export const NATIVE_MARKDOWN_MAX_BYTES = 64 * 1024 * 1024;
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const bookId = z.string().regex(/^book_[A-Za-z0-9-]{6,128}$/);
const chapterId = z.string().regex(/^ch_[A-Za-z0-9-]{6,128}$/);
const outputSchema = z.strictObject({ sha256: hash, bytes: z.number().int().min(1).max(NATIVE_MARKDOWN_MAX_BYTES) });
const bindingSchema = z.strictObject({
  attemptId: id,
  sceneId: id,
  libraryRegistration: id,
  visitId: id,
  bookId,
  captureId: id
});
const intentSchema = z.strictObject({
  format: z.literal("markdown"),
  mode: z.literal("files"),
  binding: bindingSchema,
  bookSha256: hash,
  /** Raw saved chapter hashes in the capture's reading order; fallback IDs are not authority. */
  chapters: z.array(z.strictObject({ id: chapterId, sha256: hash })).max(2_000)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  output: outputSchema
});
const directorySchema = z.strictObject({
  /** Fresh native picker result binding, not a path or renderer-provided ID. */
  selectionId: id,
  directoryId: id,
  fingerprint: hash,
  fileName: z.literal("manuscript.md"),
  qualification: z.literal("local-exclusive-no-replace"),
  outsideSelectedLibrary: z.literal(true)
});
const stageSchema = z.strictObject({
  stageId: id,
  selectionId: id,
  directoryId: id,
  fingerprint: hash,
  regularFile: z.literal(true),
  output: outputSchema
});
const cleanupSchema = z.enum(["none-created", "removed", "leftover", "unknown"]);
const refusalSchema = z.enum([
  "capture-invalid", "destination-unqualified", "owner-revoked", "selection-changed", "consent-declined",
  "stage-verification", "name-conflict", "unsupported", "write-refused"
]);
const uncertainSchema = z.enum(["commit-unknown", "readback-unavailable", "readback-mismatch", "interrupted"]);

export type NativeMarkdownFilesIntent = z.infer<typeof intentSchema>;
type Directory = z.infer<typeof directorySchema>;
type Stage = z.infer<typeof stageSchema>;
type Cleanup = z.infer<typeof cleanupSchema>;
type Refusal = z.infer<typeof refusalSchema>;
type Uncertain = z.infer<typeof uncertainSchema>;

type ReceiptBase = { mode: "files"; attemptId: string };
export type NativeMarkdownFilesReceipt =
  | (ReceiptBase & { status: "cancelled-before-publication"; cleanup: Cleanup })
  | (ReceiptBase & { status: "refused-before-publication"; reason: Refusal; cleanup: Cleanup })
  | (ReceiptBase & { status: "publication-uncertain"; reason: Uncertain; expected: NativeMarkdownFilesIntent["output"] })
  | (ReceiptBase & {
      status: "saved-verified";
      output: NativeMarkdownFilesIntent["output"];
      bookSha256: string;
      chapterCount: number;
      destination: Directory;
    });

type Phase = "prepared" | "directory-selected" | "confirmed" | "staging" | "staged" |
  "cancelling" | "committing" | "readback-required" | "settled";

/** Only an issued, current state in this in-memory lineage is admissible, never persisted/renderer
 * state. The actual host must enforce unique attempt IDs and one active attempt across lineages. */
export type NativeMarkdownFilesState = Immutable<{
  intent: NativeMarkdownFilesIntent;
  phase: Phase;
  directory: Directory | null;
  stage: Stage | null;
  receipt: NativeMarkdownFilesReceipt | null;
}>;

const envelope = { binding: bindingSchema };
/** Host supplies a fresh observed live binding for every prepublication advance. */
const live = { ...envelope, live: bindingSchema };
const eventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("select-directory"), ...live, directory: directorySchema }),
  z.strictObject({ kind: z.literal("confirm-directory"), ...live, directory: directorySchema, decision: z.enum(["approve", "deny"]) }),
  z.strictObject({ kind: z.literal("begin-stage"), ...live, directory: directorySchema }),
  z.strictObject({ kind: z.literal("stage-verified"), ...live, stage: stageSchema }),
  z.strictObject({ kind: z.literal("begin-commit"), ...live, directory: directorySchema, stage: stageSchema }),
  z.strictObject({ kind: z.literal("cancel"), ...envelope }),
  z.strictObject({ kind: z.literal("cancel-settlement"), ...envelope, cleanup: cleanupSchema }),
  z.strictObject({ kind: z.literal("refuse"), ...envelope, reason: refusalSchema, cleanup: cleanupSchema }),
  z.strictObject({ kind: z.literal("commit-not-published"), ...envelope, reason: z.enum(["name-conflict", "unsupported", "write-refused"]), cleanup: cleanupSchema }),
  z.strictObject({ kind: z.literal("commit-published"), ...envelope }),
  z.strictObject({ kind: z.literal("readback"), ...envelope, directory: directorySchema, regularFile: z.literal(true), output: outputSchema }),
  z.strictObject({ kind: z.literal("uncertain"), ...envelope, reason: uncertainSchema })
]);
type Event = z.infer<typeof eventSchema>;

type Invalid = "invalid-event" | "foreign-attempt" | "stale-owner" | "wrong-phase" |
  "destination-changed" | "stage-mismatch" | "invalid-cleanup";
type StateDecision =
  | Readonly<{ status: "advanced" | "cancel-accepted" | "cancel-too-late" | "already-settled"; state: NativeMarkdownFilesState }>
  | Readonly<{ status: "refused"; reason: Invalid; state: NativeMarkdownFilesState }>;
type StateRefusal = Readonly<{ status: "refused"; reason: "invalid-state" | "superseded-state"; state: null }>;
export type NativeMarkdownFilesDecision = StateDecision | StateRefusal;

// Object identity, not a serialized flag, recognizes an issued state. Only one state in each
// lineage stays current after a transition. Weak storage never extends the lifetime of a state.
const issued = new WeakSet<object>();
const current = new WeakSet<object>();

function issue(state: NativeMarkdownFilesState): NativeMarkdownFilesState {
  issued.add(state);
  current.add(state);
  return state;
}

function stateRefusal(reason: StateRefusal["reason"]): StateRefusal {
  return Object.freeze({ status: "refused", reason, state: null });
}

function parsed<T>(schema: z.ZodType<T>, input: unknown, maxBytes: number): T | null {
  try {
    const value = schema.safeParse(copyValue(input, maxBytes));
    return value.success ? value.data : null;
  } catch {
    return null;
  }
}

export function prepareNativeMarkdownFiles(input: unknown):
  Readonly<{ status: "prepared"; state: NativeMarkdownFilesState }> |
  Readonly<{ status: "refused"; reason: "invalid-intent" }> {
  const intent = parsed(intentSchema, input, 1_048_576);
  if (!intent) return Object.freeze({ status: "refused", reason: "invalid-intent" });
  return Object.freeze({ status: "prepared", state: issue(freeze({ intent, phase: "prepared" as const,
    directory: null, stage: null, receipt: null })) });
}

function advanced(state: NativeMarkdownFilesState): StateDecision {
  return Object.freeze({ status: "advanced", state });
}

function refused(state: NativeMarkdownFilesState, reason: Invalid): StateDecision {
  return Object.freeze({ status: "refused", state, reason });
}

function next(state: NativeMarkdownFilesState, phase: Phase, directory = state.directory, stage = state.stage): NativeMarkdownFilesState {
  return freeze({ intent: state.intent, phase, directory, stage, receipt: null });
}

function settle(state: NativeMarkdownFilesState, receipt: NativeMarkdownFilesReceipt): StateDecision {
  return advanced(freeze({ ...state, phase: "settled" as const, receipt }));
}

function base(state: NativeMarkdownFilesState): ReceiptBase {
  return { mode: "files", attemptId: state.intent.binding.attemptId };
}

function stageMatches(state: NativeMarkdownFilesState, stage: Stage): boolean {
  const directory = state.directory;
  return directory !== null && stage.selectionId === directory.selectionId && stage.directoryId === directory.directoryId &&
    stage.fingerprint === directory.fingerprint && sameValue(stage.output, state.intent.output);
}

function cleanupValid(state: NativeMarkdownFilesState, cleanup: Cleanup): boolean {
  if (state.stage) return cleanup !== "none-created";
  if (state.phase === "staging" || state.phase === "cancelling") return true;
  return cleanup === "none-created";
}

function afterCommit(phase: Phase): boolean {
  return phase === "committing" || phase === "readback-required";
}

function observed(state: NativeMarkdownFilesState, event: Event): StateDecision {
  if (!sameValue(event.binding, state.intent.binding)) return refused(state, "foreign-attempt");
  if (state.phase === "settled") return Object.freeze({ status: "already-settled", state });
  if ("live" in event && !sameValue(event.live, state.intent.binding)) return refused(state, "stale-owner");

  switch (event.kind) {
    case "select-directory":
      if (state.phase !== "prepared") return refused(state, "wrong-phase");
      return advanced(next(state, "directory-selected", event.directory));

    case "confirm-directory":
      if (state.phase !== "directory-selected") return refused(state, "wrong-phase");
      if (!sameValue(event.directory, state.directory)) return refused(state, "destination-changed");
      if (event.decision === "deny") return settle(state, { ...base(state), status: "refused-before-publication",
        reason: "consent-declined", cleanup: "none-created" });
      return advanced(next(state, "confirmed"));

    case "begin-stage":
      if (state.phase !== "confirmed") return refused(state, "wrong-phase");
      if (!sameValue(event.directory, state.directory)) return refused(state, "destination-changed");
      return advanced(next(state, "staging"));

    case "stage-verified":
      if (state.phase !== "staging") return refused(state, "wrong-phase");
      if (!stageMatches(state, event.stage)) return refused(state, "stage-mismatch");
      return advanced(next(state, "staged", state.directory, event.stage));

    case "begin-commit":
      if (state.phase !== "staged") return refused(state, "wrong-phase");
      if (!sameValue(event.directory, state.directory)) return refused(state, "destination-changed");
      if (!sameValue(event.stage, state.stage)) return refused(state, "stage-mismatch");
      // Actual host must execute the final cancel/owner/directory check and no-replace syscall
      // under its own single commit gate, not treat this state as an execution grant.
      return advanced(next(state, "committing"));

    case "cancel":
      if (afterCommit(state.phase)) return Object.freeze({ status: "cancel-too-late", state });
      if (state.phase === "cancelling") return Object.freeze({ status: "cancel-accepted", state });
      if (state.phase === "staging" || state.phase === "staged") {
        // A staged or in-flight temporary is not proof of cleanup. Wait for host settlement.
        return Object.freeze({ status: "cancel-accepted", state: next(state, "cancelling") });
      }
      return Object.freeze({ status: "cancel-accepted", state: settle(state, { ...base(state),
        status: "cancelled-before-publication", cleanup: "none-created" }).state });

    case "cancel-settlement":
      if (state.phase !== "cancelling") return refused(state, "wrong-phase");
      if (!cleanupValid(state, event.cleanup)) return refused(state, "invalid-cleanup");
      return settle(state, { ...base(state), status: "cancelled-before-publication", cleanup: event.cleanup });

    case "refuse":
      if (afterCommit(state.phase) || state.phase === "cancelling") return refused(state, "wrong-phase");
      if (!cleanupValid(state, event.cleanup)) return refused(state, "invalid-cleanup");
      return settle(state, { ...base(state), status: "refused-before-publication", reason: event.reason, cleanup: event.cleanup });

    case "commit-not-published":
      if (state.phase !== "committing") return refused(state, "wrong-phase");
      if (!cleanupValid(state, event.cleanup)) return refused(state, "invalid-cleanup");
      // This needs affirmative native evidence of no publication, e.g. qualified EEXIST.
      return settle(state, { ...base(state), status: "refused-before-publication", reason: event.reason, cleanup: event.cleanup });

    case "commit-published":
      if (state.phase !== "committing") return refused(state, "wrong-phase");
      // A successful rename or picker callback alone is not a verified Files receipt.
      return advanced(next(state, "readback-required"));

    case "readback":
      if (state.phase !== "readback-required") return refused(state, "wrong-phase");
      if (!sameValue(event.directory, state.directory) || !sameValue(event.output, state.intent.output)) {
        return settle(state, { ...base(state), status: "publication-uncertain", reason: "readback-mismatch", expected: state.intent.output });
      }
      return settle(state, { ...base(state), status: "saved-verified", output: state.intent.output,
        bookSha256: state.intent.bookSha256, chapterCount: state.intent.chapters.length, destination: event.directory });

    case "uncertain":
      if (!afterCommit(state.phase)) return refused(state, "wrong-phase");
      return settle(state, { ...base(state), status: "publication-uncertain", reason: event.reason, expected: state.intent.output });
  }
}

/** Only module-issued current state and supplied observations are reduced. No native proof. */
export function advanceNativeMarkdownFiles(inputState: unknown, input: unknown): NativeMarkdownFilesDecision {
  if (!inputState || typeof inputState !== "object" || !issued.has(inputState)) return stateRefusal("invalid-state");
  if (!current.has(inputState)) return stateRefusal("superseded-state");
  const state = inputState as NativeMarkdownFilesState;
  const event = parsed(eventSchema, input, 16_384);
  // Even a malformed/reentrant synthetic observation cannot resurrect an already advanced state.
  if (!current.has(state)) return stateRefusal("superseded-state");
  const result = event ? observed(state, event) : refused(state, "invalid-event");
  if (result.state !== state) {
    current.delete(state);
    issue(result.state);
  }
  return result;
}
