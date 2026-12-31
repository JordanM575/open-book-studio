import { expect, test } from "bun:test";
import { assessCampaignStageEvidence } from "@ai-book-studio/core/review/campaign-evidence-reread";
import { REVIEW_LIMITS } from "@ai-book-studio/core/review/contract";
import { REVIEW_RECORD_LIMITS } from "@ai-book-studio/core/review/record-format";
import { campaignInput, first, planned, withSynthesis } from "../../../packages/core/tests/review/campaign-fixtures";

async function fixture() {
  const input = await campaignInput("abcdef🌊ghijkl\n");
  input.policy.maxPrimaryScalars = 6;
  input.policy.boundaryScalars = 3;
  const plan = await planned(input);
  const source = first(input.sources);
  const stage = first(plan.stages);
  const citation = {
    kind: "chapter" as const, sourceId: source.sourceId, identity: {
      bookId: source.saved.bookId, chapterId: source.saved.chapterId, version: source.saved.version, hash: source.saved.hash
    }, start: 1, end: 4, quote: "bcd"
  };
  const evidence = [{ evidenceId: "e-1", citation }];
  const batch = { planDigest: plan.digest, stageId: stage.stageId, completion: {
    status: "completed", completedCategories: [...plan.categories]
  }, category: "clarity", evidence, reread: { status: "saved", saved: source.saved } };
  return { plan, source, stage, citation, batch };
}

test("stage evidence reread keeps exact references and never retains the independent body", async () => {
  const { plan, batch } = await fixture();
  const before = structuredClone(batch);
  const result = assessCampaignStageEvidence(plan, batch);
  expect(result).toEqual({
    planDigest: plan.digest, stageId: batch.stageId, category: "clarity",
    observations: [{ ...first(batch.evidence), status: "verified-reread" }],
    allReferencesVerified: true, qualification: "caller-supplied-reread"
  });
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(first(result.observations).citation)).toBe(true);
  expect(batch).toEqual(before);
  expect(JSON.stringify(result)).not.toContain(batch.reread.saved.body);
  expect(batch.reread.saved.body).toContain("🌊");
});

test("missing, unchecked, error, stale and changed reread text are never clean", async () => {
  const { plan, batch, source } = await fixture();
  for (const status of ["not-checked", "missing", "error"] as const) {
    const result = assessCampaignStageEvidence(plan, { ...batch, reread: { status } });
    expect(first(result.observations).status).toEqual(status);
    expect(result.allReferencesVerified).toBe(false);
  }
  for (const saved of [{ ...source.saved, version: source.saved.version + 1 },
    { ...source.saved, hash: "b".repeat(64) }]) {
    const result = assessCampaignStageEvidence(plan, { ...batch, reread: { status: "saved", saved } });
    expect(first(result.observations).status).toBe("stale");
    expect(result.allReferencesVerified).toBe(false);
  }
  const invalid = assessCampaignStageEvidence(plan, { ...batch,
    reread: { status: "saved", saved: { ...source.saved, body: "axcdef🌊ghijkl\n" } } });
  expect(first(invalid.observations)).toEqual({ ...first(batch.evidence), status: "invalid-reread", reason: "quote" });
  expect(invalid.allReferencesVerified).toBe(false);
});

test("captured boundary is not primary evidence, and invalid scalar or quote cannot pass", async () => {
  const { plan, batch, citation } = await fixture();
  const observations = assessCampaignStageEvidence(plan, { ...batch, evidence: [
    first(batch.evidence),
    { evidenceId: "boundary", citation: { ...citation, start: 6, end: 8, quote: "🌊" } },
    { evidenceId: "scalar", citation: { ...citation, start: 7, end: 9, quote: "xg" } },
    { evidenceId: "quote", citation: { ...citation, quote: "xxx" } }
  ] });
  expect(observations.observations.map((entry) => entry.status)).toEqual([
    "verified-reread", "outside-primary", "invalid-captured", "invalid-captured"
  ]);
  expect(observations.allReferencesVerified).toBe(false);
});

test("foreign plan/stage, completion, duplicate IDs, wrong reread and over-limit batches refuse", async () => {
  const { plan, batch, source } = await fixture();
  const evidence = Array.from({ length: REVIEW_LIMITS.evidence }, (_, i) => ({
    ...first(batch.evidence), evidenceId: `ref-${i}`
  }));
  expect(assessCampaignStageEvidence(plan, { ...batch, evidence }).observations).toHaveLength(REVIEW_LIMITS.evidence);
  for (const malformed of [
    { ...batch, planDigest: "b".repeat(64) },
    { ...batch, stageId: "foreign" },
    { ...batch, completion: { status: "failed", completedCategories: [] } },
    { ...batch, completion: { status: "completed", completedCategories: ["character-motivation"] } },
    { ...batch, evidence: [first(batch.evidence), first(batch.evidence)] },
    { ...batch, evidence: [] },
    { ...batch, evidence: [...evidence, { ...first(evidence), evidenceId: "overflow" }] },
    { ...batch, reread: { status: "saved", saved: { ...source.saved, chapterId: "ch_foreign" } } },
    { ...batch, reread: { status: "saved", saved: { ...source.saved, body: "x".repeat(REVIEW_RECORD_LIMITS.bytes + 1) } } }
  ]) expect(() => assessCampaignStageEvidence(plan, malformed)).toThrow();
  expect(() => assessCampaignStageEvidence(structuredClone(plan), batch)).toThrow("unvalidated-campaign-plan");
  let reads = 0;
  const accessor = { ...batch, get reread() { reads++; return batch.reread; } };
  expect(() => assessCampaignStageEvidence(plan, accessor)).toThrow();
  expect(reads).toBe(0);
});

test("synthesis reservation cannot impersonate completed primary evidence", async () => {
  const input = await campaignInput();
  const plan = await planned(withSynthesis(input));
  const source = first(input.sources);
  const stage = plan.stages.find((item) => item.kind === "synthesis");
  if (!stage) throw new Error("Missing synthetic synthesis stage");
  const citation = { kind: "chapter", sourceId: source.sourceId, identity: {
    bookId: source.saved.bookId, chapterId: source.saved.chapterId, version: source.saved.version, hash: source.saved.hash
  }, start: 0, end: 1, quote: source.saved.body.slice(0, 1) };
  expect(() => assessCampaignStageEvidence(plan, {
    planDigest: plan.digest, stageId: stage.stageId, completion: { status: "completed", completedCategories: [...plan.categories] },
    category: "clarity", evidence: [{ evidenceId: "e-1", citation }], reread: { status: "saved", saved: source.saved }
  })).toThrow("evidence-range-stage-required");
});

test("position-balanced evidence references retain original stage identity without scoring the story", async () => {
  const input = await campaignInput();
  const original = first(input.sources);
  const positions = [2, 5, 9, 12, 17, 20];
  input.sources = Array.from({ length: 22 }, (_, index) => {
    const position = index + 1;
    const body = positions.includes(position) ? "Synthetic transit card evidence.\n" : "Synthetic neutral context.\n";
    return { ...original, position, sourceId: `source-${position}`,
      saved: { ...original.saved, chapterId: `ch_fixture-${position}`, body },
      ranges: [{ start: 0, end: body.length }] };
  });
  const plan = await planned(input);
  expect(plan.stages).toHaveLength(22);
  const observations = positions.map((position) => {
    const source = input.sources[position - 1];
    const stage = plan.stages.find((item) => item.origins.some((origin) => origin.sourceId === source?.sourceId));
    if (!source || !stage) throw new Error("Missing exact synthetic stage");
    const { bookId, chapterId, version, hash, body } = source.saved;
    const citation = { kind: "chapter", sourceId: source.sourceId, identity: { bookId, chapterId, version, hash },
      start: 0, end: body.length - 1, quote: body.slice(0, -1) };
    const saved = position === 12 ? { ...source.saved, version: version + 1 } : source.saved;
    const outcome = assessCampaignStageEvidence(plan, {
      planDigest: plan.digest, stageId: stage.stageId, completion: { status: "completed", completedCategories: [...plan.categories] },
      category: "clarity", evidence: [{ evidenceId: `ref-${position}`, citation }], reread: { status: "saved", saved }
    });
    return { stageId: outcome.stageId, sourceId: first(outcome.observations).citation.sourceId,
      status: first(outcome.observations).status };
  });
  expect(new Set(observations.map((item) => item.stageId)).size).toBe(6);
  expect(observations.map(({ sourceId, status }) => [sourceId, status])).toEqual([
    ["source-2", "verified-reread"], ["source-5", "verified-reread"],
    ["source-9", "verified-reread"], ["source-12", "stale"],
    ["source-17", "verified-reread"], ["source-20", "verified-reread"]
  ]);
});
