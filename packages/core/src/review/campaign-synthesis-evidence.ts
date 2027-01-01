import { z } from "zod";
import { aggregateCampaignCoverage } from "./campaign-coverage";
import { requireAdmittedCampaignSynthesis, type CampaignPlan } from "./campaign-planner";
import { citationKeyOf } from "./citation-key";
import { assertReviewData, canonicalJson, checkBytes, freeze, hashSchema, idSchema, requireContract,
  REVIEW_LIMITS, timestampSchema, utf8Bytes, validSpan } from "./contract";
import type { ReviewEnvelope } from "./envelope";
import { buildReaderRun, type Citation } from "./findings";
import { REVIEW_RECORD_LIMITS } from "./record-format";
import { sameSavedIdentity, savedBodySchema, type SavedBody } from "./sources";

const inputSchema = z.strictObject({
  planDigest: hashSchema,
  stageId: idSchema,
  receipts: z.array(z.unknown()).max(REVIEW_RECORD_LIMITS.campaignStages),
  report: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("reported"), startedAt: timestampSchema, completedAt: timestampSchema,
      output: z.string().max(REVIEW_LIMITS.outputBytes) }),
    z.strictObject({ status: z.literal("not-checked") }),
    z.strictObject({ status: z.literal("missing") }),
    z.strictObject({ status: z.literal("error") })
  ]),
  rereads: z.array(z.strictObject({
    sourceId: idSchema,
    reread: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("not-checked") }),
      z.strictObject({ status: z.literal("missing") }),
      z.strictObject({ status: z.literal("error") }),
      z.strictObject({ status: z.literal("saved"), saved: z.unknown() })
    ])
  })).max(REVIEW_LIMITS.items)
});
type ChapterCitation = Extract<Citation, { kind: "chapter" }>;
type Reread = { status: "not-checked" | "missing" | "error" } | { status: "saved"; saved: SavedBody };
type Observation = { citation: Citation; status: "verified-reread" | "not-checked" | "missing" | "error" |
  "stale" | "invalid-reread" | "outside-original-window" };
type CurrentObservation = Observation & { citation: ChapterCitation; status: "verified-reread" };

function distinctPassages(a: ChapterCitation, b: ChapterCitation): boolean {
  // Different source aliases of the same saved chapter do not invent another passage.
  if (a.identity.bookId !== b.identity.bookId || a.identity.chapterId !== b.identity.chapterId) return true;
  return sameSavedIdentity(a.identity, b.identity) && (a.end <= b.start || b.end <= a.start);
}

/** Grounded, read-only synthesis report from one exact admitted local request.
 * All completion/reread/report facts remain caller-supplied; evidence matching never proves
 * the interpretation, quality, completeness, or correctness of a proposed replacement.
 * No provider invocation, host read, publication, persistence, or suggestion application.
 * This bounded slice refuses a campaign receipt set larger than the existing record limit.
 */
export async function assessCampaignSynthesisFindings(plan: CampaignPlan, envelope: ReviewEnvelope, value: unknown) {
  assertReviewData(value);
  const input = inputSchema.parse(value);
  requireAdmittedCampaignSynthesis(plan, input.stageId, envelope);
  requireContract(input.planDigest === plan.digest, "synthesis-evidence-plan-mismatch");
  const coverage = aggregateCampaignCoverage(plan, input.receipts);
  const execution = coverage.execution.find((row) => row.stageId === input.stageId);
  requireContract(execution?.kind === "synthesis", "synthesis-evidence-stage-required");
  const sources = new Map(envelope.sources.filter((source) => source.kind === "chapter").map((source) => [source.sourceId, source]));
  requireContract(sources.size === envelope.sources.length && sources.size <= REVIEW_LIMITS.items &&
    new Set(input.rereads.map((row) => row.sourceId)).size === input.rereads.length, "ambiguous-synthesis-reread");
  const rereads = new Map<string, Reread>();
  let totalBytes = 0;
  for (const row of input.rereads) {
    const source = sources.get(row.sourceId);
    requireContract(source, "foreign-synthesis-reread");
    if (row.reread.status !== "saved") { rereads.set(row.sourceId, { status: row.reread.status }); continue; }
    const raw = row.reread.saved;
    requireContract(raw !== null && typeof raw === "object" && !Array.isArray(raw), "invalid-synthesis-reread");
    const body = (raw as Record<string, unknown>).body;
    requireContract(typeof body === "string" && body.length <= REVIEW_RECORD_LIMITS.bytes - totalBytes, "synthesis-reread-byte-limit");
    totalBytes += utf8Bytes(body);
    requireContract(totalBytes <= REVIEW_RECORD_LIMITS.bytes, "synthesis-reread-byte-limit");
    const saved = savedBodySchema.parse(raw);
    requireContract(saved.bookId === source.identity.bookId && saved.chapterId === source.identity.chapterId, "foreign-synthesis-reread");
    rereads.set(row.sourceId, { status: "saved", saved });
  }
  const base = { planDigest: plan.digest, stageId: input.stageId, requestId: envelope.requestId,
    sourceCoverageComplete: coverage.sourceCoverageComplete, stageComplete: execution.complete,
    semanticCoverage: "not-assessed" as const, qualification: "caller-supplied-completion-output-and-reread" as const };
  if (!execution.complete)
    return freeze({ ...base, status: "stage-incomplete" as const, findings: [] });
  if (input.report.status !== "reported")
    return freeze({ ...base, status: `report-${input.report.status}` as const, findings: [] });
  const run = await buildReaderRun({ runId: envelope.requestId, startedAt: input.report.startedAt,
    completedAt: input.report.completedAt, envelope, output: input.report.output });
  requireContract(run.findings.every((finding) => plan.categories.includes(finding.category)), "synthesis-finding-category");
  const observe = (citation: Citation): Observation => {
    const source = sources.get(citation.sourceId);
    if (citation.kind !== "chapter" || !source || !sameSavedIdentity(citation.identity, source.identity) ||
        !source.segments.some((range) => citation.start >= range.start && citation.end <= range.end))
      return { citation, status: "outside-original-window" };
    const reread = rereads.get(citation.sourceId);
    if (!reread) return { citation, status: "not-checked" };
    if (reread.status !== "saved") return { citation, status: reread.status };
    if (!sameSavedIdentity(reread.saved, citation.identity)) return { citation, status: "stale" };
    const { body } = reread.saved;
    return { citation, status: validSpan(body, citation) && body.slice(citation.start, citation.end) === citation.quote
      ? "verified-reread" : "invalid-reread" };
  };
  const findings = run.findings.map((finding) => {
    const evidence = finding.evidence.map((entry) => observe(entry.citation));
    const current = evidence.filter((entry): entry is CurrentObservation => entry.status === "verified-reread" && entry.citation.kind === "chapter");
    const currentPair = finding.claim !== "contradiction" ||
      current.some((left, index) => current.slice(index + 1).some((right) => distinctPassages(left.citation, right.citation)));
    const referencesReady = finding.evidenceState === "complete" && evidence.length > 0 &&
      current.length === evidence.length && currentPair;
    const matches = finding.suggestion ? current.filter((entry) => citationKeyOf(entry.citation) === finding.suggestion?.citationKey) : [];
    const target = matches.length === 1 ? matches[0] : undefined;
    const advisory = referencesReady && target && finding.suggestion && finding.suggestion.replacement !== target.citation.quote ? {
      status: "read-only-proposal" as const, target: target.citation, originalQuote: target.citation.quote,
      replacement: finding.suggestion.replacement, kind: finding.suggestion.replacement.length === 0 ? "deletion-proposal" as const : "replacement-proposal" as const
    } : null;
    return {
      findingId: finding.findingId, category: finding.category, claim: finding.claim, interpretation: finding.interpretation,
      subjective: true as const, evidence, invalidCapturedEvidence: finding.invalidEvidence,
      referenceState: referencesReady ? "current-references" as const : "incomplete-references" as const,
      proposalState: advisory ? "advisory" as const : (finding.suggestion || finding.suggestionWithheld) ? "withheld" as const : "not-reported" as const,
      advisory
    };
  });
  const result = { ...base, status: findings.length === 0 ? "no-findings-reported" as const :
    findings.every((finding) => finding.referenceState === "current-references") ? "current-reported-references" as const : "incomplete-evidence" as const,
    findings };
  checkBytes(canonicalJson(result), REVIEW_LIMITS.outputBytes, "synthesis-evidence-report-byte-limit");
  return freeze(result);
}
