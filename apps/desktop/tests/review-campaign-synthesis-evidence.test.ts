import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { normalizeBody } from "@ai-book-studio/core/markdown";
import { assessCampaignSynthesisFindings } from "@ai-book-studio/core/review/campaign-synthesis-evidence";
import { admitCampaignSynthesis } from "@ai-book-studio/core/review/campaign-planner";
import { editReaderProfile, profileSchema } from "@ai-book-studio/core/review/profiles";
import type { Citation } from "@ai-book-studio/core/review/findings";
import { campaignInput, completed, first, planned } from "../../../packages/core/tests/review/campaign-fixtures";

const cases = [
  { first: 2, last: 8, locked: "Mara locked her only transit card in the safe until dawn.",
    used: "Before dawn, Mara punched her only transit card at the gate.",
    corrected: "Before dawn, Mara borrowed a spare transit card and punched it at the gate." },
  { first: 9, last: 14, locked: "Ivo left his only brass key sealed in the vault until dusk.",
    used: "Before dusk, Ivo unlocked the shed with his only brass key.",
    corrected: "Before dusk, Ivo borrowed a spare key and unlocked the shed." },
  { first: 15, last: 21, locked: "Lina left her only compass locked in the chest until noon.",
    used: "Before noon, Lina navigated the ridge with her only compass.",
    corrected: "Before noon, Lina borrowed a spare compass and navigated the ridge." }
] as const;
const stamp = "2026-12-29T00:00:00Z";

function savedBody(body: string) {
  const text = normalizeBody(body);
  return { body: text, hash: createHash("sha256").update(text).digest("hex") };
}

async function fixture(corrected = false) {
  const input = await campaignInput();
  const source = first(input.sources);
  input.categories = ["continuity"];
  input.profile = profileSchema.parse(await editReaderProfile(input.profile, {
    name: "Synthetic continuity reviewer", purpose: "Scripted test-only editorial lens",
    focus: ["continuity"], guidance: "Describe uncertainty and retain exact evidence."
  }, "fixture-continuity"));
  input.sources = Array.from({ length: 22 }, (_, i) => {
    const position = i + 1;
    const lock = cases.find((item) => item.first === position), use = cases.find((item) => item.last === position);
    const body = savedBody(lock?.locked ?? (use ? corrected ? use.corrected : use.used : `Unrelated synthetic chapter ${position}.`));
    return { ...source, sourceId: `source-${position}`, position, title: `Synthetic chapter ${position}`,
      saved: { ...source.saved, ...body, chapterId: `ch_fixture-${position}`, version: corrected && use ? 2 : 1 },
      ranges: [{ start: 0, end: body.body.length }] };
  });
  const chosen = new Set<number>(cases.flatMap((item) => [item.first, item.last]));
  input.policy.synthesis = { fanIn: 32, summaryBytes: 256,
    evidence: input.sources.filter((row) => chosen.has(row.position)).map((row) => ({ sourceId: row.sourceId, ranges: row.ranges })) };
  const plan = await planned(input);
  const stage = plan.stages.find((row) => row.kind === "synthesis");
  if (!stage) throw new Error("Missing synthesis fixture");
  const envelope = await admitCampaignSynthesis(plan, stage.stageId, stage.dependencies.map((stageId) => ({
    stageId, planDigest: plan.digest, status: "completed", text: "Scripted fixture dependency, not source evidence."
  })));
  const quote = (position: number, text: string): Citation => {
    const original = input.sources.find((row) => row.position === position);
    if (!original) throw new Error("Missing fixture chapter");
    const start = original.saved.body.indexOf(text);
    if (start < 0) throw new Error("Missing fixture quote");
    return { kind: "chapter", sourceId: original.sourceId, identity: {
      bookId: original.saved.bookId, chapterId: original.saved.chapterId, version: original.saved.version, hash: original.saved.hash
    }, start, end: start + text.length, quote: text };
  };
  const rows = input.sources.filter((row) => chosen.has(row.position)).map((row) => ({
    sourceId: row.sourceId, reread: { status: "saved" as const, saved: row.saved }
  }));
  const runOutput = (findings: unknown[]) => JSON.stringify({ runId: envelope.requestId, readerId: input.profile.id,
    readerVersion: input.profile.version, findings });
  const finding = (id: string, evidence: Citation[], replacement: string) => ({
    findingId: id, category: "continuity", readerId: input.profile.id, readerVersion: input.profile.version,
    runId: envelope.requestId, interpretation: "Scripted continuity candidate; check the time and the object.", claim: "contradiction",
    evidence, suggestion: { evidenceIndex: 1, replacement }
  });
  const planted = cases.map((item, index) => finding(`finding-${index + 1}`,
    [quote(item.first, item.locked), quote(item.last, corrected ? item.corrected : item.used)], item.corrected));
  const request = (findings = planted) => ({ planDigest: plan.digest, stageId: stage.stageId, receipts: completed(plan),
    rereads: rows, report: { status: "reported", startedAt: stamp, completedAt: stamp, output: runOutput(findings) } });
  return { plan, envelope, stage, rows, quote, finding, planted, request };
}

test("22-chapter staged synthesis retains current decisive early, middle and late repair locations, not a quality verdict", async () => {
  const { plan, envelope, request, planted } = await fixture();
  const original = request();
  const before = structuredClone(original);
  const result = await assessCampaignSynthesisFindings(plan, envelope, original);
  expect(plan.sources).toHaveLength(22);
  expect(result.status).toBe("current-reported-references");
  expect(result.stageComplete).toBe(true);
  expect(result.semanticCoverage).toBe("not-assessed");
  expect(result.findings).toHaveLength(3);
  expect(result.findings.map((row) => row.referenceState)).toEqual(Array(3).fill("current-references"));
  for (const [index, row] of result.findings.entries()) {
    const expected = planted[index];
    if (!expected) throw new Error("Missing planted finding");
    const target = expected.evidence[1];
    if (!target || target.kind !== "chapter") throw new Error("Missing planted chapter repair target");
    expect(row.advisory).toEqual({ status: "read-only-proposal", target,
      originalQuote: target.quote, replacement: expected.suggestion.replacement, kind: "replacement-proposal" });
    expect(row.subjective).toBe(true);
    expect(Object.isFrozen(row.advisory)).toBe(true);
  }
  expect(original).toEqual(before);
  expect(JSON.stringify(result)).not.toContain("Unrelated synthetic chapter");
  expect(JSON.stringify(result)).not.toContain("Scripted fixture dependency");
});

test("changed saved revision, unavailable reread, missing dependency and unreported inventory withhold repair", async () => {
  const { plan, envelope, request } = await fixture();
  const base = request();
  const stale = base.rereads.map((row) => row.sourceId === "source-8" ? {
    ...row, reread: { status: "saved", saved: { ...row.reread.saved, version: row.reread.saved.version + 1 } }
  } : row);
  const result = await assessCampaignSynthesisFindings(plan, envelope, { ...base, rereads: stale });
  expect(result.status).toBe("incomplete-evidence");
  expect(first(result.findings).evidence.map((row) => row.status)).toEqual(["verified-reread", "stale"]);
  expect(first(result.findings).advisory).toBeNull();
  for (const status of ["missing", "error", "not-checked"] as const) {
    const unavailable = await assessCampaignSynthesisFindings(plan, envelope, { ...base,
      rereads: base.rereads.map((row) => row.sourceId === "source-8" ? { sourceId: row.sourceId, reread: { status } } : row) });
    expect(first(unavailable.findings).evidence[1]?.status).toBe(status);
    expect(first(unavailable.findings).advisory).toBeNull();
  }
  const missing = await assessCampaignSynthesisFindings(plan, envelope, { ...base, receipts: base.receipts.slice(1) });
  expect(missing.status).toBe("stage-incomplete");
  expect(missing.findings).toEqual([]);
  const report = await assessCampaignSynthesisFindings(plan, envelope, { ...base, report: { status: "missing" } });
  expect(report.status).toBe("report-missing");
  expect(report.semanticCoverage).toBe("not-assessed");
});

test("overlap and undisclosed unrelated source never authorize a proposal; corrected empty report is not clean", async () => {
  const { plan, envelope, request, quote, finding } = await fixture();
  const base = request([finding("overlap", [quote(2, cases[0].locked), quote(2, "only transit card")], "Delete the scene."),
    finding("outside", [quote(2, cases[0].locked), quote(3, "Unrelated synthetic chapter 3.")], "Rewrite an undisclosed passage.")]);
  const result = await assessCampaignSynthesisFindings(plan, envelope, base);
  expect(result.status).toBe("incomplete-evidence");
  expect(first(result.findings).referenceState).toBe("incomplete-references");
  expect(first(result.findings).advisory).toBeNull();
  expect(result.findings[1]?.invalidCapturedEvidence).toHaveLength(1);
  expect(result.findings[1]?.advisory).toBeNull();
  const corrected = await fixture(true);
  const noFinding = await assessCampaignSynthesisFindings(corrected.plan, corrected.envelope, corrected.request([]));
  expect(noFinding.status).toBe("no-findings-reported");
  expect(noFinding.semanticCoverage).toBe("not-assessed");
  // A semantic false alert can still have exact current references. This is not semantic verification.
  const falseAlert = await assessCampaignSynthesisFindings(corrected.plan, corrected.envelope, corrected.request());
  expect(falseAlert.status).toBe("current-reported-references");
  expect(falseAlert.semanticCoverage).toBe("not-assessed");
  expect(falseAlert.findings.every((row) => row.advisory === null && row.proposalState === "withheld")).toBe(true);
});

test("reservation, copied admission, wrong source/plan and malformed report refuse", async () => {
  const { plan, envelope, stage, request, rows } = await fixture();
  const base = request();
  for (const invalid of [stage.envelope, structuredClone(envelope)])
    await expect(assessCampaignSynthesisFindings(plan, invalid, base)).rejects.toThrow("unadmitted-synthesis-envelope");
  await expect(assessCampaignSynthesisFindings(plan, envelope, { ...base, planDigest: "f".repeat(64) })).rejects.toThrow("synthesis-evidence-plan-mismatch");
  await expect(assessCampaignSynthesisFindings(plan, envelope, { ...base, rereads: [...rows, first(rows)] })).rejects.toThrow("ambiguous-synthesis-reread");
  await expect(assessCampaignSynthesisFindings(plan, envelope, { ...base,
    rereads: [{ ...first(rows), sourceId: "foreign" }] })).rejects.toThrow("foreign-synthesis-reread");
  await expect(assessCampaignSynthesisFindings(plan, envelope, { ...base, report: { ...base.report, output: "{}" } })).rejects.toThrow("output-malformed");
});
