import { describe, expect, test } from "bun:test";
import {
  createReviewRecordApi,
  reviewRecordHandler,
  type ReviewRecordResult
} from "../../src/library/review-record-api";
import {
  renderSavedReviewMarkdown,
  type ReviewMarkdownFreshness
} from "../../src/review/report-markdown";
import { makeBook, readerRun } from "./record-fixtures";

function value<T>(result: ReviewRecordResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

const exportedAt = "2026-11-28T23:00:00.000Z";
const unavailable: ReviewMarkdownFreshness = { status: "unavailable" };

async function savedFixture() {
  const result = await makeBook();
  const handler = reviewRecordHandler(() => result.library);
  const api = createReviewRecordApi(async (payload) => structuredClone(await handler(structuredClone(payload))));
  const scope = value(await api.open(result.book.id, crypto.randomUUID()));
  const run = await readerRun(result.book.id);
  const saved = value(await api.save(scope, run)).report;
  return { ...result, api, scope, run, saved };
}

describe("safe Markdown export of a saved review report", () => {
  test("carries attribution, exact quotations, captured revision, freshness and author feedback", async () => {
    const { library, api, scope, saved, book } = await savedFixture();
    await library.reviewRecords.recordDisposition(book.id, saved.record.id, {
      findingId: "finding-1", state: "ignored", note: "I will revise this line."
    });
    const feedback = value(await api.readDispositions(scope, saved.record.id, saved.hash));
    expect(feedback).not.toBeNull();
    const markdown = renderSavedReviewMarkdown({
      report: saved.record,
      reportHash: saved.hash,
      dispositions: feedback?.record ?? null,
      exportedAt,
      freshness: unavailable
    });
    expect(markdown).toContain("Author state: ignored · updated 2026-11-07T12:10:00.000Z");
    expect(markdown).toContain("Latest note: I will revise this line.");
  });

  test("renders the verified saved shape without adjacent manuscript text or analyzer endpoint", async () => {
    const { saved } = await savedFixture();
    const markdown = renderSavedReviewMarkdown({
      report: saved.record,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt,
      freshness: unavailable
    });
    expect(markdown).toContain("# Saved review");
    expect(markdown).toContain("Exported 2026-11-28T23:00:00.000Z");
    expect(markdown).toContain("Freshness at export: unavailable here; quotations were verified at capture");
    expect(markdown).toContain("Provider: Synthetic provider · Model: synthetic/model");
    expect(markdown).toContain("Reader: Alpha reader (reader-alpha, version 1)");
    expect(markdown).toContain("Selected 😀 exact.");
    expect(markdown).toContain("saved version 3 · hash aaaaaaaaaaaa");
    expect(markdown).not.toContain("ADJACENT_BEFORE");
    expect(markdown).not.toContain("ADJACENT_AFTER");
    expect(markdown).not.toContain("https://synthetic.example/v1");
    expect(markdown).not.toContain("a".repeat(64));
  });

  test("redacts secret shapes and neutralizes Markdown injection in author text", async () => {
    const { saved } = await savedFixture();
    const hostile = {
      ...saved.record,
      findings: saved.record.findings.map((finding) => ({
        ...finding,
        interpretation: "Key sk-or-abcdefgh12345678 at https://user:pass@example.test/v1?api_key=leak [link](https://example.test) # heading <script>"
      }))
    };
    const markdown = renderSavedReviewMarkdown({
      report: hostile,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt,
      freshness: { status: "stale", changes: ["chapter-1 changed"] }
    });
    expect(markdown).toContain("sk-or-");
    expect(markdown).toContain("redacted");
    expect(markdown).not.toContain("abcdefgh12345678");
    expect(markdown).not.toContain("user:pass");
    expect(markdown).not.toContain("leak");
    expect(markdown).not.toContain("[link](");
    expect(markdown).not.toMatch(/(^|\n)# heading/);
    expect(markdown).not.toMatch(/(^|\n)<script>/);
    expect(markdown).toContain("Freshness at export: stale; the saved source changed (chapter-1 changed)");
  });

  test("redacts the whole URL userinfo when a password contains an unescaped @", async () => {
    const { saved } = await savedFixture();
    const hostile = {
      ...saved.record,
      findings: saved.record.findings.map((finding) => ({
        ...finding,
        interpretation: "Proxy https://alice:p@ssword@example.test/v1?api_key=leak was observed"
      }))
    };
    const markdown = renderSavedReviewMarkdown({
      report: hostile,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt,
      freshness: unavailable
    });
    expect(markdown).toContain("redacted");
    expect(markdown).toContain("example.test/v1");
    expect(markdown).not.toContain("alice");
    expect(markdown).not.toContain("ssword");
    expect(markdown).not.toContain("leak");
  });

  test("preserves line and paragraph boundaries in exported evidence quotations", async () => {
    const { saved } = await savedFixture();
    const quote = "First line of the passage.\r\nSecond line of the passage.\n\nA second paragraph # not a heading.\nWith *emphasis* and <script>.";
    const hostile = {
      ...saved.record,
      sources: saved.record.sources.map((source) => source.kind === "chapter"
        ? { ...source, bodyLength: quote.length, segments: [{ start: 0, end: quote.length }] }
        : source),
      findings: saved.record.findings.map((finding) => ({
        ...finding,
        evidence: finding.evidence.map((entry) => ({
          ...entry,
          citation: { ...entry.citation, start: 0, end: quote.length, quote }
        }))
      }))
    };
    const markdown = renderSavedReviewMarkdown({
      report: hostile,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt,
      freshness: unavailable
    });
    expect(markdown).toContain(
      "  > First line of the passage.\n" +
      "  > Second line of the passage.\n" +
      "  >\n" +
      "  > A second paragraph \\# not a heading.\n" +
      "  > With \\*emphasis\\* and \\<script\\>.\n"
    );
    expect(markdown).not.toContain("\r");
  });

  test("refuses feedback bound to another report and an unparsable export time", async () => {
    const { library, saved, run, book } = await savedFixture();
    await library.reviewRecords.recordDisposition(book.id, saved.record.id, {
      findingId: "finding-1", state: "ignored"
    });
    const dispositions = await library.reviewRecords.readDispositions(book.id, saved.record.id);
    expect(dispositions).not.toBeNull();
    expect(() => renderSavedReviewMarkdown({
      report: saved.record,
      reportHash: "b".repeat(64),
      dispositions: dispositions?.record ?? null,
      exportedAt,
      freshness: unavailable
    })).toThrow(/another report/);
    expect(() => renderSavedReviewMarkdown({
      report: saved.record,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt: "yesterday",
      freshness: unavailable
    })).toThrow(/UTC timestamp/);
    expect(run.runId).toBe(saved.record.id);
  });

  test("is deterministic for the same verified inputs", async () => {
    const { saved } = await savedFixture();
    const input = { report: saved.record, reportHash: saved.hash, dispositions: null, exportedAt, freshness: unavailable };
    expect(renderSavedReviewMarkdown(input)).toBe(renderSavedReviewMarkdown(input));
    expect(renderSavedReviewMarkdown({ ...input, freshness: { status: "current" } as ReviewMarkdownFreshness }))
      .toContain("Freshness at export: current at export");
  });
});
