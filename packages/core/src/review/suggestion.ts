import { z } from "zod";
import { normalizeBody } from "../markdown";
import {
  REVIEW_LIMITS, bookIdSchema, chapterIdSchema, freeze, hashSchema, idSchema,
  integerSchema, isReviewData, scalarCount, textSchema, utf8Bytes, validSpan,
  versionSchema, type Immutable
} from "./contract";
import { inlineSpanKey } from "./inline/overlap";

/**
 * ADR 0020 / D-198, spec 039 T016 and 002 FR-012 — the pure one-suggestion contract.
 *
 * This module never reads a Library, filesystem, clock, provider or thread and writes nothing.
 * The caller supplies the saved source facts it already proved, and the host applies the returned
 * edit through the ordinary checked writer. A suggestion is bound to one exact verified inline
 * span: no quote search, paste normalisation or fuzzy relocation is possible here. Settlement
 * reports only what the caller proves; a conflict, failure or uncertain write never claims the
 * text was applied, and a failed review-state write is reported as a separate, bounded outcome.
 *
 * Host mounting, one in-editor undo unit, durable history and independent review stay separate.
 */
const sourceStateSchema = z.enum(["clean", "pending", "composing", "held"]);
export type SuggestionSourceState = z.infer<typeof sourceStateSchema>;

const sourceSchema = z.strictObject({
  bookId: bookIdSchema,
  chapterId: chapterIdSchema,
  version: versionSchema,
  hash: hashSchema,
  body: textSchema,
  state: sourceStateSchema,
  viewGeneration: integerSchema,
  sourceEpoch: integerSchema,
  draftPresent: z.boolean()
});

const spanSchema = z.strictObject({
  runId: idSchema,
  findingId: idSchema,
  evidenceId: idSchema,
  spanId: idSchema,
  category: textSchema,
  from: integerSchema,
  to: integerSchema,
  quote: textSchema
});

const expectationSchema = z.strictObject({
  version: versionSchema,
  hash: hashSchema,
  viewGeneration: integerSchema,
  sourceEpoch: integerSchema,
  evidenceKey: textSchema,
  reportHash: textSchema
});

const prepareSchema = z.strictObject({
  source: sourceSchema,
  span: spanSchema,
  replacement: textSchema,
  expectation: expectationSchema,
  useKey: idSchema
});

export type SuggestionEdit = Immutable<{
  bookId: string;
  chapterId: string;
  baseVersion: number;
  baseHash: string;
  from: number;
  to: number;
  replacement: string;
  useKey: string;
}>;

export type SuggestionPreview = Immutable<{
  schema: "review-suggestion-1";
  useKey: string;
  evidenceKey: string;
  reportHash: string;
  before: string;
  after: string;
  originalBody: string;
  resultingBody: string;
  edit: SuggestionEdit;
}>;

export type SuggestionRefusalCode =
  | "invalid-request" | "stale-source" | "target-pending"
  | "target-composing" | "target-held" | "source-limit" | "invalid-span"
  | "quote-mismatch" | "ambiguous-match" | "identity-mismatch" | "report-mismatch"
  | "replacement-limit" | "noncanonical-body" | "no-change" | "duplicate-apply" | "invalid-outcome"
  | "saved-body-mismatch" | "version-mismatch" | "hash-mismatch";

/**
 * Host-only refusals. `chapter-not-open` and `target-unmounted` are normal chapter-scope refusals;
 * `report-foreign` and `citation-unavailable` are the defensive pair for a tampered or foreign
 * report. A legal owner-scoped report cannot produce the defensive pair on the normal path.
 */
export type SuggestionHostRefusal =
  | "report-foreign"
  | "chapter-not-open"
  | "target-unmounted"
  | "citation-unavailable";

export type SuggestionRefusal = SuggestionRefusalCode | SuggestionHostRefusal;

export type SuggestionResult =
  | { readonly status: "prepared"; readonly preview: SuggestionPreview }
  | { readonly status: "refused"; readonly code: SuggestionRefusalCode; readonly contractCode?: string };

function refused(code: SuggestionRefusalCode, contractCode?: string): SuggestionResult {
  return freeze({ status: "refused" as const, code, ...(contractCode ? { contractCode } : {}) });
}

/**
 * Check one exact replacement against the saved source again. The quote must be the literal
 * bytes at the supplied offsets, and it must be unique in the body; a second identical passage
 * refuses rather than letting a host relocate the edit by search.
 */
export function prepareSuggestion(input: unknown): SuggestionResult {
  if (!isReviewData(input)) return refused("invalid-request", "non-json-value");
  const parsed = prepareSchema.safeParse(input);
  if (!parsed.success) return refused("invalid-request", "invalid-prepare-fields");
  const { source, span, replacement, expectation, useKey } = parsed.data;

  if (source.state === "composing") return refused("target-composing");
  if (source.state === "held") return refused("target-held");
  if (source.state === "pending" || source.draftPresent) return refused("target-pending");
  if (source.version !== expectation.version || source.hash !== expectation.hash ||
      source.viewGeneration !== expectation.viewGeneration || source.sourceEpoch !== expectation.sourceEpoch) {
    return refused("stale-source");
  }
  if (inlineSpanKey(span) !== expectation.evidenceKey) return refused("identity-mismatch");

  const before = source.body.slice(span.from, span.to);
  if (!validSpan(source.body, { start: span.from, end: span.to })) return refused("invalid-span");
  if (before !== span.quote) return refused("quote-mismatch");
  if (source.body.indexOf(span.quote) !== source.body.lastIndexOf(span.quote)) return refused("ambiguous-match");
  if (utf8Bytes(source.body) > REVIEW_LIMITS.contentBytes) return refused("source-limit");
  try { if (scalarCount(replacement) > REVIEW_LIMITS.interpretationScalars) return refused("replacement-limit"); }
  catch { return refused("replacement-limit", "invalid-unicode"); }
  if (utf8Bytes(replacement) > REVIEW_LIMITS.contentBytes) return refused("replacement-limit");

  // The owning report hash is a guard only. It is never read from the span or inferred from text.
  if (!/^[a-f0-9]{64}$/.test(expectation.reportHash)) return refused("report-mismatch");

  const resultingBody = source.body.slice(0, span.from) + replacement + source.body.slice(span.to);
  if (utf8Bytes(resultingBody) > REVIEW_LIMITS.contentBytes) return refused("replacement-limit");
  // The ordinary checked writer canonicalises the body it saves. A preview of bytes it would
  // necessarily rewrite can never be settled as an exact match, so refuse before offering an
  // edit intent rather than promising text that cannot be applied through the required path.
  if (normalizeBody(resultingBody) !== resultingBody) return refused("noncanonical-body");
  if (resultingBody === source.body) return refused("no-change");
  const preview = freeze({
    schema: "review-suggestion-1" as const,
    useKey,
    evidenceKey: expectation.evidenceKey,
    reportHash: expectation.reportHash,
    before,
    after: replacement,
    originalBody: source.body,
    resultingBody,
    edit: freeze({
      bookId: source.bookId,
      chapterId: source.chapterId,
      baseVersion: source.version,
      baseHash: source.hash,
      from: span.from,
      to: span.to,
      replacement,
      useKey
    })
  });
  return freeze({ status: "prepared" as const, preview });
}

const outcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("saved"), version: versionSchema, hash: hashSchema, body: textSchema }),
  z.strictObject({ kind: z.literal("review-state-failed"), version: versionSchema, hash: hashSchema, body: textSchema }),
  z.strictObject({ kind: z.literal("conflict"), version: versionSchema.optional(), hash: hashSchema.optional() }),
  z.strictObject({ kind: z.literal("uncertain") }),
  z.strictObject({ kind: z.literal("failed") })
]);

export type SettlementReceipt = Immutable<{
  status: "saved" | "saved-review-state-not-saved" | "conflict" | "uncertain" | "failed" | "refused";
  code?: SuggestionRefusalCode;
  contractCode?: string;
  useKey: string;
  claim: "text-saved" | "none";
  draftRetained: boolean;
  version?: number;
  hash?: string;
}>;

function receipt(value: SettlementReceipt): SettlementReceipt { return freeze(value); }

/**
 * Turn a caller-supplied save outcome into a truthful receipt. `priorUseKeys` is the host's
 * append-only ledger of already settled use keys; the contract itself holds no mutable state.
 */
export function settleSuggestion(
  previewInput: unknown,
  outcomeInput: unknown,
  priorUseKeys: readonly string[] = []
): SettlementReceipt {
  if (!isReviewData(previewInput) || !isReviewData(outcomeInput) || !isReviewData(priorUseKeys)) {
    return receipt({ status: "refused", code: "invalid-outcome", useKey: "", claim: "none", draftRetained: true });
  }
  const previewParse = z.strictObject({
    schema: z.literal("review-suggestion-1"),
    useKey: idSchema,
    evidenceKey: textSchema,
    reportHash: hashSchema,
    before: textSchema,
    after: textSchema,
    originalBody: textSchema,
    resultingBody: textSchema,
    edit: z.strictObject({
      bookId: bookIdSchema, chapterId: chapterIdSchema, baseVersion: versionSchema,
      baseHash: hashSchema, from: integerSchema, to: integerSchema,
      replacement: textSchema, useKey: idSchema
    })
  }).safeParse(previewInput);
  if (!previewParse.success) {
    return receipt({ status: "refused", code: "invalid-outcome", contractCode: "invalid-preview", useKey: "", claim: "none", draftRetained: true });
  }
  const preview = previewParse.data;
  if (preview.useKey !== preview.edit.useKey || preview.after !== preview.edit.replacement ||
      preview.before !== preview.originalBody.slice(preview.edit.from, preview.edit.to) ||
      preview.resultingBody !== preview.originalBody.slice(0, preview.edit.from) +
        preview.after + preview.originalBody.slice(preview.edit.to)) {
    return receipt({ status: "refused", code: "invalid-outcome", contractCode: "preview-mismatch", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  if (priorUseKeys.includes(preview.useKey)) {
    return receipt({ status: "refused", code: "duplicate-apply", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  const outcomeParse = outcomeSchema.safeParse(outcomeInput);
  if (!outcomeParse.success) {
    return receipt({ status: "refused", code: "invalid-outcome", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  const outcome = outcomeParse.data;
  if (outcome.kind === "conflict" || outcome.kind === "uncertain" || outcome.kind === "failed") {
    return receipt({
      status: outcome.kind === "failed" ? "failed" : outcome.kind,
      useKey: preview.useKey, claim: "none", draftRetained: true,
      ...(outcome.kind === "conflict" ? {
        ...(outcome.version === undefined ? {} : { version: outcome.version }),
        ...(outcome.hash === undefined ? {} : { hash: outcome.hash })
      } : {})
    });
  }

  // An idempotent writer can return a newer revision that already contains the original body.
  if (preview.originalBody === preview.resultingBody) {
    return receipt({ status: "refused", code: "no-change", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  if (outcome.body !== preview.resultingBody) {
    return receipt({ status: "refused", code: "saved-body-mismatch", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  if (outcome.version <= preview.edit.baseVersion) {
    return receipt({ status: "refused", code: "version-mismatch", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  if (outcome.hash === preview.edit.baseHash) {
    return receipt({ status: "refused", code: "hash-mismatch", useKey: preview.useKey, claim: "none", draftRetained: true });
  }
  return receipt({
    status: outcome.kind === "saved" ? "saved" : "saved-review-state-not-saved",
    useKey: preview.useKey,
    claim: "text-saved",
    draftRetained: false,
    version: outcome.version,
    hash: outcome.hash
  });
}
