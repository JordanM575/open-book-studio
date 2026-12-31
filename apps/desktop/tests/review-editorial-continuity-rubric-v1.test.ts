import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { buildReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import { buildReaderRun } from "@ai-book-studio/core/review/findings";
import { builtinReaderProfile } from "@ai-book-studio/core/review/profiles";
import { captureChapterSource } from "@ai-book-studio/core/review/sources";
import { input, saved, stamp } from "../../../packages/core/tests/review/scoped-fixtures";

type Revision = "original" | "planted" | "corrected";
type ReferenceName = "lock" | "punch" | "spare" | "nested";
type FixtureCase = {
  id: string;
  variant: "planted" | "corrected";
  selected: Revision[];
  evidence: ReferenceName[] | null;
  repair: string | null;
  actionability: 0 | 1 | 2 | null;
  expected: {
    state: "complete" | "insufficient-evidence" | null;
    accepted: number; rejected: number; tp: number | null; fp: number | null; fn: number | null;
  };
};

const fixture = JSON.parse(readFileSync(new URL("../../../packages/core/tests/review/editorial-continuity-rubric-v1.json", import.meta.url), "utf8")) as {
  id: string;
  evidence: string;
  category: string;
  limits: { providerObservation: null };
  chapters: Record<Revision, { chapter: string; id: string; title: string; position: number; version: number; text: string }>;
  references: Record<ReferenceName, { chapter: string; revision: Revision; start: number; end: number; quote: string }>;
  gold: Record<"planted" | "corrected", { contradictions: ReferenceName[][]; reason: string }>;
  cases: FixtureCase[];
};

function identity(revision: Revision) {
  const chapter = fixture.chapters[revision];
  return { bookId: saved.bookId, chapterId: chapter.id, version: chapter.version,
    hash: createHash("sha256").update(chapter.text, "utf8").digest("hex") };
}
function citation(name: ReferenceName) {
  const reference = fixture.references[name];
  return { kind: "chapter" as const, sourceId: "source-" + reference.chapter,
    identity: identity(reference.revision), start: reference.start, end: reference.end, quote: reference.quote };
}
type ChapterCitation = ReturnType<typeof citation>;
function same(a: ChapterCitation, b: ChapterCitation) {
  return a.sourceId === b.sourceId && a.identity.bookId === b.identity.bookId &&
    a.identity.chapterId === b.identity.chapterId && a.identity.version === b.identity.version &&
    a.identity.hash === b.identity.hash && a.start === b.start && a.end === b.end && a.quote === b.quote;
}
function nonoverlap(a: ChapterCitation, b: ChapterCitation) {
  return a.identity.bookId !== b.identity.bookId || a.identity.chapterId !== b.identity.chapterId ||
    a.end <= b.start || b.end <= a.start;
}

describe("frozen scripted editorial rubric v1, not model quality", () => {
  test("current exact literal gold spans and explicit limits are frozen", () => {
    expect(fixture.id).toBe("editorial-continuity-rubric.synthetic.v1");
    expect(fixture.evidence).toBe("scripted-fixture-only");
    expect(fixture.limits.providerObservation).toBeNull();
    for (const reference of Object.values(fixture.references)) {
      const chapter = fixture.chapters[reference.revision];
      expect(reference.chapter).toBe(chapter.chapter);
      expect(chapter.text.slice(reference.start, reference.end)).toBe(reference.quote);
    }
    expect(fixture.gold.planted.contradictions).toEqual([["lock", "punch"]]);
    expect(fixture.gold.corrected.contradictions).toEqual([]);
    expect(Object.fromEntries(fixture.cases.map(({ id, actionability }) => [id, actionability]))).toEqual({
      "planted-correct": 2,
      "planted-vague-repair": 1,
      "planted-overlap": 0,
      "planted-missed": null,
      "clean-no-alert": null,
      "clean-false-alert": 0,
      "corrected-stale-citation": 0,
      "planted-unselected-citation": 0
    });
    expect(nonoverlap(citation("lock"), citation("punch"))).toBe(true);
    expect(nonoverlap(citation("lock"), citation("nested"))).toBe(false);
    // The repaired story has the same chapter identity but a new body/revision.
    expect(identity("planted").chapterId).toBe(identity("corrected").chapterId);
    expect(identity("planted").hash).not.toBe(identity("corrected").hash);
    expect(identity("planted").version).not.toBe(identity("corrected").version);
  });

  for (const item of fixture.cases) test(item.id, async () => {
    const profile = await builtinReaderProfile("alpha");
    const sources = item.selected.map((revision) => {
      const chapter = fixture.chapters[revision];
      return captureChapterSource({ sourceId: "source-" + chapter.chapter,
        saved: { ...identity(revision), body: chapter.text }, bookTitle: "Synthetic book",
        title: chapter.title, position: chapter.position, capturedAt: stamp,
        ranges: [{ start: 0, end: chapter.text.length }] });
    });
    const envelope = await buildReviewEnvelope({ ...input(), kind: "reader-review", profile, sources });
    const findings = item.evidence === null ? [] : [{
      findingId: "scripted-continuity", category: fixture.category, readerId: profile.id, readerVersion: profile.version,
      runId: envelope.requestId, interpretation: item.repair, claim: "contradiction", evidence: item.evidence.map(citation)
    }];
    const run = await buildReaderRun({ runId: envelope.requestId, startedAt: stamp, completedAt: stamp, envelope,
      output: JSON.stringify({ runId: envelope.requestId, readerId: profile.id, readerVersion: profile.version, findings }) });
    const finding = run.findings[0];
    const accepted = (finding?.evidence ?? []).flatMap((entry) =>
      entry.citation.kind === "chapter" ? [entry.citation] : []);
    const rejected = finding?.invalidEvidence.length ?? 0;

    // This is a deliberately separate, tiny fixture scorer. The product's
    // evidence state establishes attribution, not an editorial truth verdict.
    const gold = fixture.gold[item.variant].contradictions;
    const fullScope = item.selected.includes("original") && item.selected.includes(item.variant);
    const first = accepted[0], second = accepted[1];
    const match = Boolean(first && second && accepted.length === 2 && rejected === 0 &&
      nonoverlap(first, second) && gold.some((pair) => pair.length === 2 &&
        pair.every((name) => accepted.some((part) => same(part, citation(name))))));
    const tp = fullScope ? Number(match) : null;
    const fp = fullScope ? Number(Boolean(finding) && !match) : null;
    const fn = fullScope ? gold.length - Number(match) : null;
    expect({ state: finding?.evidenceState ?? null, accepted: accepted.length, rejected, tp, fp, fn }).toEqual(item.expected);

    // Independently preregistered human actionability example, not derived
    // from evidence completeness or claimed to be a semantic evaluator.
    if (item.repair === null) expect(item.actionability).toBeNull();
    else expect(item.actionability === 0 || item.actionability === 1 || item.actionability === 2).toBe(true);
  });
});
