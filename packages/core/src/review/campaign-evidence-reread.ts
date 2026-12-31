import { z } from "zod";
import { requireCampaignPlan, type CampaignPlan } from "./campaign-planner";
import { assertReviewData, checkBytes, freeze, hashSchema, idSchema, requireContract, REVIEW_LIMITS } from "./contract";
import { verifyReviewCitation } from "./findings";
import { categorySchema } from "./profiles";
import { REVIEW_RECORD_LIMITS } from "./record-format";
import { sameSavedIdentity, savedBodySchema, verifySavedBodyQuote } from "./sources";
import { citationSchema } from "./wire-schema";

/** One stage / one finding's evidence batch. The existing review evidence and record byte
 * ceilings bound this local check; they are not aggregate campaign or provider budgets.
 * The caller supplies independently resolved saved data and stage completion facts.
 * This leaf neither reads nor authenticates files, executes a stage, nor verifies interpretation.
 */
const completionSchema = z.strictObject({
  status: z.literal("completed"), completedCategories: z.array(categorySchema).min(1).max(categorySchema.options.length)
});
const inputSchema = z.strictObject({
  planDigest: hashSchema,
  stageId: idSchema,
  completion: completionSchema,
  category: categorySchema,
  evidence: z.array(z.strictObject({ evidenceId: idSchema, citation: citationSchema })).min(1).max(REVIEW_LIMITS.evidence),
  reread: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("not-checked") }),
    z.strictObject({ status: z.literal("missing") }),
    z.strictObject({ status: z.literal("error") }),
    z.strictObject({ status: z.literal("saved"), saved: savedBodySchema })
  ])
});

export function assessCampaignStageEvidence(plan: CampaignPlan, value: unknown) {
  requireCampaignPlan(plan);
  assertReviewData(value);
  const input = inputSchema.parse(value);
  requireContract(input.planDigest === plan.digest, "evidence-plan-mismatch");
  const stage = plan.stages.find((item) => item.stageId === input.stageId);
  requireContract(stage?.kind === "range" && stage.admission === "exact" && stage.origins.length === 1, "evidence-range-stage-required");
  const origin = stage.origins[0];
  requireContract(origin, "evidence-origin-required");
  requireContract(new Set(input.completion.completedCategories).size === input.completion.completedCategories.length &&
    input.completion.completedCategories.every((category) => plan.categories.includes(category)) &&
    input.completion.completedCategories.includes(input.category), "evidence-category-not-completed");
  requireContract(new Set(input.evidence.map((item) => item.evidenceId)).size === input.evidence.length, "duplicate-evidence-id");

  const reread = input.reread;
  if (reread.status === "saved") {
    requireContract(reread.saved.body.length <= REVIEW_RECORD_LIMITS.bytes, "evidence-reread-byte-limit");
    checkBytes(reread.saved.body, REVIEW_RECORD_LIMITS.bytes, "evidence-reread-byte-limit");
    requireContract(reread.saved.bookId === origin.identity.bookId && reread.saved.chapterId === origin.identity.chapterId,
      "foreign-evidence-reread");
  }

  const observations = input.evidence.map(({ evidenceId, citation }) => {
    const entry = { evidenceId, citation };
    const captured = verifyReviewCitation(stage.envelope, citation);
    if (captured.status !== "verified-captured") {
      return { ...entry, status: "invalid-captured" as const, reason: captured.reason };
    }
    if (citation.kind !== "chapter" || citation.sourceId !== origin.sourceId ||
      !sameSavedIdentity(citation.identity, origin.identity) ||
      !origin.primary.some((range) => citation.start >= range.start && citation.end <= range.end)) {
      return { ...entry, status: "outside-primary" as const };
    }
    if (reread.status !== "saved") return { ...entry, status: reread.status };
    if (!sameSavedIdentity(reread.saved, citation.identity)) return { ...entry, status: "stale" as const };
    const checked = verifySavedBodyQuote(reread.saved, {
      ...citation.identity, start: citation.start, end: citation.end, quote: citation.quote
    }, origin.primary);
    return checked.status === "verified"
      ? { ...entry, status: "verified-reread" as const }
      : { ...entry, status: "invalid-reread" as const, reason: checked.reason };
  });

  // Retain the supplied original references, never the reread body or a semantic/coverage verdict.
  return freeze({
    planDigest: plan.digest, stageId: stage.stageId, category: input.category,
    observations, allReferencesVerified: observations.every((item) => item.status === "verified-reread"),
    qualification: "caller-supplied-reread" as const
  });
}

const stageLedgerSchema = z.strictObject({
  planDigest: hashSchema, stageId: idSchema, category: categorySchema, completion: completionSchema,
  // An explicit unavailable report is not an empty reported inventory.
  inventory: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("reported"), findingIds: z.array(idSchema).max(REVIEW_LIMITS.findings) }),
    z.strictObject({ status: z.literal("not-checked") }),
    z.strictObject({ status: z.literal("missing") }),
    z.strictObject({ status: z.literal("error") })
  ]),
  checkedBatches: z.array(z.unknown()).max(REVIEW_LIMITS.findings)
});

const findingAssessmentSchema = z.strictObject({ findingId: idSchema, batch: z.unknown() });
// Local validation provenance only: a copied/serialized outcome is not a new
// independently checked batch. This grants no file, execution or host authority.
const checkedOutcomes = new WeakMap<object, CampaignPlan>();

/** Bind the caller's reported finding ID at assessment time, not during the
 * later manifest join. Existing one-batch callers keep their original API.
 */
export function assessCampaignFindingEvidence(plan: CampaignPlan, value: unknown) {
  requireCampaignPlan(plan);
  assertReviewData(value);
  const { findingId, batch } = findingAssessmentSchema.parse(value);
  const outcome = freeze({ findingId, ...assessCampaignStageEvidence(plan, batch) });
  checkedOutcomes.set(outcome, plan);
  return outcome;
}

type CheckedOutcome = ReturnType<typeof assessCampaignFindingEvidence>;

/** Join one completed primary stage/category's caller-supplied finding inventory
 * to its locally assessed original references. Missing, stale and unchecked
 * evidence is never clean; an empty inventory means no findings were reported,
 * not that the stage found every issue. No file reads, provider calls, synthesis
 * execution, semantic verdict or persisted receipt. Repeated read-only calls
 * have no effect; a batch may occur only once in this manifest.
 */
export function summarizeCampaignStageEvidence(plan: CampaignPlan, value: unknown) {
  requireCampaignPlan(plan);
  assertReviewData(value);
  const input = stageLedgerSchema.parse(value);
  requireContract(input.planDigest === plan.digest, "evidence-plan-mismatch");
  const stage = plan.stages.find((item) => item.stageId === input.stageId);
  requireContract(stage?.kind === "range" && stage.admission === "exact" && stage.origins.length === 1,
    "evidence-range-stage-required");
  requireContract(new Set(input.completion.completedCategories).size === input.completion.completedCategories.length &&
    input.completion.completedCategories.every((category) => plan.categories.includes(category)) &&
    input.completion.completedCategories.includes(input.category), "evidence-category-not-completed");

  const findingIds = input.inventory.status === "reported" ? input.inventory.findingIds : [];
  requireContract(input.inventory.status === "reported" || input.checkedBatches.length === 0, "evidence-without-reported-inventory");
  const reported = new Set(findingIds);
  requireContract(reported.size === findingIds.length, "duplicate-reported-finding");
  const byFinding = new Map<string, CheckedOutcome>();
  const used = new Set<object>();
  for (const batch of input.checkedBatches) {
    requireContract(batch !== null && typeof batch === "object" && checkedOutcomes.get(batch) === plan,
      "unvalidated-evidence-batch");
    requireContract(!used.has(batch), "reused-evidence-batch");
    // The private local provenance map establishes the exact frozen return shape.
    const outcome = batch as CheckedOutcome;
    requireContract(reported.has(outcome.findingId) && !byFinding.has(outcome.findingId), "unknown-or-duplicate-evidence-finding");
    requireContract(outcome.planDigest === plan.digest && outcome.stageId === stage.stageId &&
      outcome.category === input.category, "foreign-evidence-batch");
    used.add(batch);
    byFinding.set(outcome.findingId, outcome);
  }

  const findings = findingIds.map((findingId) => {
    const outcome = byFinding.get(findingId);
    if (!outcome) return { findingId, status: "missing-reread" as const, observations: [] };
    return { findingId, status: outcome.allReferencesVerified ? "references-verified" as const : "references-unverified" as const,
      observations: outcome.observations };
  });
  const allReportedReferencesVerified = findings.length > 0 && findings.every((finding) => finding.status === "references-verified");
  return freeze({
    planDigest: plan.digest, stageId: stage.stageId, category: input.category,
    completion: input.completion, inventory: input.inventory, findings,
    status: input.inventory.status !== "reported" ? `inventory-${input.inventory.status}` as const :
      findings.length === 0 ? "no-findings-reported" as const :
        allReportedReferencesVerified ? "all-reported-references-verified" as const : "incomplete-evidence" as const,
    allReportedReferencesVerified, semanticCoverage: "not-assessed" as const,
    qualification: "caller-supplied-inventory-and-reread" as const
  });
}
