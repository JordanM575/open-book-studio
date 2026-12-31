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
const inputSchema = z.strictObject({
  planDigest: hashSchema,
  stageId: idSchema,
  completion: z.strictObject({
    status: z.literal("completed"), completedCategories: z.array(categorySchema).min(1).max(categorySchema.options.length)
  }),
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
