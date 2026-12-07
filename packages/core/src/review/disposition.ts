import { z } from "zod";
import {
  canonicalJson, freeze, hashSchema, idSchema, integerSchema, isReviewData, ReviewContractError,
  scalarCount, textSchema, timestampSchema, versionSchema, type Immutable
} from "./contract";
import { savedIdentitySchema, sameSavedIdentity, type SavedIdentity } from "./sources";

/**
 * ADR 0020 / D-199, spec 039 T011 — the pure disposition and rerun-relation contract.
 *
 * Disposition is independent of freshness and is never inferred: this module does not read a
 * Library, filesystem, clock, provider or thread, and it never resolves a finding because a
 * source disappeared. Every state change is an explicit author event with a host-supplied time.
 * A rerun gets a new run identity, an exact evidence reference and a fresh open disposition;
 * prior state is recorded as history, never inherited and never relocated by quote search.
 * Detailed FORMAT schemas and the checked writers remain owned by 039 T014/T015.
 */
export const DISPOSITION_SCHEMA = "review-disposition-1" as const;
export const RERUN_RELATION_SCHEMA = "review-rerun-relation-1" as const;
const MAX_NOTE_SCALARS = 500;
const MAX_HISTORY = 64;

const dispositionStates = ["open", "ignored", "author-resolved", "reopened"] as const;
export type DispositionState = (typeof dispositionStates)[number];
const dispositionStateSchema = z.enum(dispositionStates);

/** Only author intent may change a disposition; a model boolean is never accepted. */
const actorSchema = z.literal("author");
const noteSchema = textSchema.refine((value) => {
  try { return scalarCount(value) <= MAX_NOTE_SCALARS; } catch { return false; }
}, "note-scalar-limit");

/** Exact evidence identity: no quote-only or fuzzy relocation is possible from these fields. */
export const evidenceRefSchema = z.strictObject({
  runId: idSchema,
  findingId: idSchema,
  evidenceId: idSchema,
  source: savedIdentitySchema,
  start: integerSchema,
  end: integerSchema,
  quote: textSchema
}).refine((ref) => ref.end > ref.start, "evidence-range");
export type EvidenceRef = Immutable<z.infer<typeof evidenceRefSchema>>;

export const dispositionEventSchema = z.strictObject({
  eventId: idSchema,
  at: timestampSchema,
  actor: actorSchema,
  state: dispositionStateSchema,
  note: noteSchema.optional()
});
export type DispositionEvent = Immutable<z.infer<typeof dispositionEventSchema>>;

export const dispositionRecordSchema = z.strictObject({
  schema: z.literal(DISPOSITION_SCHEMA),
  ref: evidenceRefSchema,
  /** Hash of the immutable owning report; binds this record to one saved review. */
  reportHash: hashSchema,
  state: dispositionStateSchema,
  history: z.array(dispositionEventSchema).max(MAX_HISTORY)
});
export type DispositionRecord = Immutable<z.infer<typeof dispositionRecordSchema>>;

const actionSchema = z.strictObject({
  eventId: idSchema,
  at: timestampSchema,
  next: dispositionStateSchema,
  note: noteSchema.optional(),
  /** Optional guards: a stale host view must not silently retarget an author action. */
  ref: evidenceRefSchema.optional(),
  reportHash: hashSchema.optional()
});

const rerunInputSchema = z.strictObject({
  runId: idSchema,
  startedAt: timestampSchema,
  source: savedIdentitySchema,
  profileId: idSchema,
  profileVersion: versionSchema,
  priorRef: evidenceRefSchema,
  /** A same-input variation is not measured improvement (ADR 0020). */
  improvementClaimed: z.boolean()
});

export type DispositionRefusalCode =
  | "invalid-record" | "invalid-history" | "invalid-action" | "invalid-ref" | "ref-mismatch" | "report-mismatch"
  | "invalid-transition" | "event-order" | "duplicate-event" | "note-limit" | "history-limit";
export type RerunRefusalCode =
  | "invalid-record" | "invalid-history" | "invalid-relation" | "ref-mismatch" | "run-identity"
  | "time-order" | "improvement-unauthorized" | "profile-mismatch";

export type DispositionResult =
  | { readonly status: "applied"; readonly record: DispositionRecord }
  | { readonly status: "refused"; readonly code: DispositionRefusalCode; readonly contractCode?: string };

export type RerunRelation = Immutable<{
  schema: typeof RERUN_RELATION_SCHEMA;
  relationKey: string;
  priorRef: EvidenceRef;
  /** Historical fact only. It is never copied into `currentState`. */
  priorState: DispositionState;
  priorEvents: number;
  currentRunId: string;
  currentSource: SavedIdentity;
  profileId: string;
  profileVersion: number;
  startedAt: string;
  kind: "same-source" | "changed-source";
  currentState: "open";
  inherited: false;
  improvementClaimed: boolean;
}>;

export type RerunResult =
  | { readonly status: "related"; readonly relation: RerunRelation }
  | { readonly status: "refused"; readonly code: RerunRefusalCode; readonly contractCode?: string };

const transitions: Record<DispositionState, readonly DispositionState[]> = {
  open: ["ignored", "author-resolved"],
  ignored: ["reopened", "author-resolved"],
  "author-resolved": ["reopened", "ignored"],
  reopened: ["ignored", "author-resolved"]
};

/**
 * A caller may hand us a previously stored record. Replay its whole history from `open` before
 * trusting either `state` or `history`: an unacted record must be open, event ids must be unique,
 * times must never run backward, every step must be an allowed author transition and the final
 * event must be the declared state. Otherwise a fabricated `author-resolved` with no events (or
 * with an inconsistent history) could be reported as historical fact by `relateRerun`.
 */
function historyIsConsistent(record: DispositionRecord): boolean {
  if (record.history.length === 0) return record.state === "open";
  const seen = new Set<string>();
  let state: DispositionState = "open";
  let previousTime = Number.NEGATIVE_INFINITY;
  for (const event of record.history) {
    if (seen.has(event.eventId)) return false;
    seen.add(event.eventId);
    const at = Date.parse(event.at);
    if (at < previousTime) return false;
    if (!transitions[state].includes(event.state)) return false;
    previousTime = at;
    state = event.state;
  }
  return state === record.state;
}

function refused<T extends string>(code: T, contractCode?: string) {
  return freeze({ status: "refused" as const, code, ...(contractCode ? { contractCode } : {}) }) as
    { status: "refused"; code: T; contractCode?: string };
}

function parseRecord(input: unknown): DispositionRecord | null {
  if (!isReviewData(input)) return null;
  const parsed = dispositionRecordSchema.safeParse(input);
  if (!parsed.success) return null;
  return freeze(parsed.data);
}

/** Canonical, order-independent identity for one exact citation. No lowercase or whitespace folding. */
export function evidenceRefKey(input: unknown): string {
  if (!isReviewData(input)) throw new ReviewContractError("invalid-evidence-ref");
  const parsed = evidenceRefSchema.safeParse(input);
  if (!parsed.success) throw new ReviewContractError("invalid-evidence-ref");
  return canonicalJson(parsed.data);
}

/** A new, independently owned disposition. An unacted finding is open with no author event. */
export function createDisposition(input: unknown): DispositionResult {
  if (!isReviewData(input)) return refused("invalid-ref");
  const candidate = z.strictObject({ ref: evidenceRefSchema, reportHash: hashSchema }).safeParse(input);
  if (!candidate.success) return refused("invalid-ref");
  const record = freeze({
    schema: DISPOSITION_SCHEMA,
    ref: freeze(candidate.data.ref),
    reportHash: candidate.data.reportHash,
    state: "open" as const,
    history: [] as DispositionEvent[]
  });
  return freeze({ status: "applied" as const, record });
}

/** Append one explicit author event. Never derives a state from source presence or model output. */
export function applyDisposition(recordInput: unknown, actionInput: unknown): DispositionResult {
  const record = parseRecord(recordInput);
  if (!record) return refused("invalid-record");
  if (!historyIsConsistent(record)) return refused("invalid-history");
  if (!isReviewData(actionInput)) return refused("invalid-action");
  const actionParse = actionSchema.safeParse(actionInput);
  if (!actionParse.success) return refused("invalid-action");
  const action = actionParse.data;

  if (action.ref && evidenceRefKey(action.ref) !== evidenceRefKey(record.ref)) return refused("ref-mismatch");
  if (action.reportHash && action.reportHash !== record.reportHash) return refused("report-mismatch");
  if (!transitions[record.state].includes(action.next)) return refused("invalid-transition");
  if (record.history.some((event) => event.eventId === action.eventId)) return refused("duplicate-event");
  const previous = record.history[record.history.length - 1];
  if (previous && Date.parse(action.at) < Date.parse(previous.at)) return refused("event-order");
  if (record.history.length >= MAX_HISTORY) return refused("history-limit");
  if (action.note !== undefined) {
    try { scalarCount(action.note); } catch { return refused("note-limit", "note-scalar-limit"); }
  }

  const event = freeze({
    eventId: action.eventId,
    at: action.at,
    actor: "author" as const,
    state: action.next,
    ...(action.note === undefined ? {} : { note: action.note })
  });
  const next = freeze({
    ...record,
    state: action.next,
    history: [...record.history, event] as DispositionEvent[]
  });
  return freeze({ status: "applied" as const, record: next });
}

/**
 * Relate a later run to one exact prior citation. The relation carries the prior state as evidence,
 * but the new finding starts open with `inherited: false`. A changed source cannot carry a prior
 * disposition forward by quote search, and a same-source variation cannot claim improvement.
 */
export function relateRerun(recordInput: unknown, currentInput: unknown): RerunResult {
  const record = parseRecord(recordInput);
  if (!record) return refused("invalid-record");
  if (!historyIsConsistent(record)) return refused("invalid-history");
  if (!isReviewData(currentInput)) return refused("invalid-relation");
  const parsed = rerunInputSchema.safeParse(currentInput);
  if (!parsed.success) return refused("invalid-relation");
  const current = parsed.data;

  if (evidenceRefKey(current.priorRef) !== evidenceRefKey(record.ref)) return refused("ref-mismatch");
  if (current.runId === record.ref.runId) return refused("run-identity");
  if (current.profileVersion < 1) return refused("profile-mismatch");
  const previous = record.history[record.history.length - 1];
  if (previous && Date.parse(current.startedAt) < Date.parse(previous.at)) return refused("time-order");
  const sameSource = sameSavedIdentity(record.ref.source, current.source);
  if (sameSource && current.improvementClaimed) return refused("improvement-unauthorized");

  const relation = freeze({
    schema: RERUN_RELATION_SCHEMA,
    relationKey: canonicalJson({
      priorRef: record.ref, currentRunId: current.runId, currentSource: current.source,
      profileId: current.profileId, profileVersion: current.profileVersion, startedAt: current.startedAt
    }),
    priorRef: record.ref,
    priorState: record.state,
    priorEvents: record.history.length,
    currentRunId: current.runId,
    currentSource: freeze(current.source),
    profileId: current.profileId,
    profileVersion: current.profileVersion,
    startedAt: current.startedAt,
    kind: sameSource ? "same-source" as const : "changed-source" as const,
    currentState: "open" as const,
    inherited: false as const,
    improvementClaimed: sameSource ? false : current.improvementClaimed
  });
  return freeze({ status: "related" as const, relation });
}
