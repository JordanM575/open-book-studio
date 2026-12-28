import { describe, expect, test } from "bun:test";
import {
  createReviewRecordApi,
  reviewRecordHandler,
  type ReviewRecordResult
} from "../../src/library/review-record-api";
import { ReviewRecordError } from "../../src/review/record-error";
import {
  REVIEW_MARKDOWN_LIMIT_BYTES,
  redactUrlCredentials,
  renderSavedReviewMarkdown,
  type ReviewMarkdownFreshness
} from "../../src/review/report-markdown";
import { makeBook, readerRun, savedChapterReviewRun } from "./record-fixtures";
import { citationKeyOf } from "../../src/review/citation-key";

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

/**
 * ASCII pad of exactly `length` bytes. Spaces keep every alphanumeric run to one char, so the pad
 * renders in milliseconds and survives redaction and Markdown escaping byte-identical. (The
 * URL-credential scan is a linear single pass, so even one multi-megabyte token no longer hangs;
 * the redaction perf pins below prove it.)
 */
function spacedPad(length: number): string {
  return `${"x ".repeat(Math.floor(length / 2))}${length % 2 === 1 ? "x" : ""}`;
}

describe("safe Markdown export of a saved review report", () => {
  test("does not print a stored suggestion's replacement or citation key", async () => {
    const { library, book } = await makeBook();
    const handler = reviewRecordHandler(() => library);
    const api = createReviewRecordApi(async (payload) => structuredClone(await handler(structuredClone(payload))));
    const scope = value(await api.open(book.id, crypto.randomUUID()));
    const { run, citation } = await savedChapterReviewRun(library, book.id);
    const finding = run.findings[0];
    if (!finding) throw new Error("missing synthetic finding");
    const replacement = "SECRET_SUGGESTION_REPLACEMENT";
    const key = citationKeyOf(citation);
    const withSuggestion = {
      ...run,
      findings: run.findings.map((item) => item === finding ? { ...item, suggestion: { citationKey: key, replacement } } : item)
    };
    const saved = value(await api.save(scope, withSuggestion)).report;
    expect(saved.record.findings[0]?.suggestion?.replacement).toBe(replacement);
    const markdown = renderSavedReviewMarkdown({
      report: saved.record, reportHash: saved.hash, dispositions: null, exportedAt, freshness: unavailable
    });
    expect(markdown).not.toContain(replacement);
    expect(markdown).not.toContain(key);
  });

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

  test("P1 accepts an export of exactly 2,000,000 UTF-8 bytes", async () => {
    expect(REVIEW_MARKDOWN_LIMIT_BYTES).toBe(2_000_000);
    const { saved } = await savedFixture();
    const encoder = new TextEncoder();
    const baseInput = {
      report: saved.record,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt,
      freshness: { status: "stale", changes: [] } as ReviewMarkdownFreshness
    };
    const base = renderSavedReviewMarkdown(baseInput);
    const baseBytes = encoder.encode(base).byteLength;
    // The fixture quotation carries an emoji, so bytes and UTF-16 length already differ here:
    // the calibration below must count bytes, never string length.
    expect(baseBytes).toBeGreaterThan(base.length);
    // With one change entry the renderer appends " (" + entry + ")" to the empty-changes line,
    // 3 ASCII bytes of framing plus the entry itself. The pad is ASCII (1 byte per char).
    const padLength = REVIEW_MARKDOWN_LIMIT_BYTES - baseBytes - 3;
    expect(padLength).toBeGreaterThan(0);
    const pad = spacedPad(padLength);
    expect(encoder.encode(pad).byteLength).toBe(padLength);
    const markdown = renderSavedReviewMarkdown({
      ...baseInput,
      freshness: { status: "stale", changes: [pad] }
    });
    expect(markdown).toContain(pad);
    expect(encoder.encode(markdown).byteLength).toBe(2_000_000);
  });

  test("N1 refuses an export one byte over the safe size limit with nothing exported", async () => {
    const { saved } = await savedFixture();
    const encoder = new TextEncoder();
    const empty = renderSavedReviewMarkdown({
      report: saved.record,
      reportHash: saved.hash,
      dispositions: null,
      exportedAt,
      freshness: { status: "stale", changes: [] }
    });
    // Same calibration as P1, plus exactly one byte: the refusal is over the limit, not at it.
    const emptyBytes = encoder.encode(empty).byteLength;
    const pad = spacedPad(REVIEW_MARKDOWN_LIMIT_BYTES - emptyBytes - 3 + 1);
    expect(emptyBytes + 3 + encoder.encode(pad).byteLength).toBe(2_000_001);
    let caught: unknown;
    try {
      renderSavedReviewMarkdown({
        report: saved.record,
        reportHash: saved.hash,
        dispositions: null,
        exportedAt,
        freshness: { status: "stale", changes: [pad] }
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReviewRecordError);
    expect((caught as ReviewRecordError).code).toBe("invalid");
    expect((caught as ReviewRecordError).message).toMatch(/safe size limit/);
    expect((caught as ReviewRecordError).message).toContain("Nothing was exported");
  });

  test("N2 refuses a report identity that is not a file hash", async () => {
    const { saved } = await savedFixture();
    let caught: unknown;
    try {
      renderSavedReviewMarkdown({
        report: saved.record,
        reportHash: "not-a-hash",
        dispositions: null,
        exportedAt,
        freshness: unavailable
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReviewRecordError);
    expect((caught as ReviewRecordError).code).toBe("invalid");
    expect((caught as ReviewRecordError).message).toMatch(/not a file hash/);
    expect((caught as ReviewRecordError).message).toContain("Nothing was exported");
  });
});

describe("URL credential redaction pins the base corpus byte-for-byte (039 T015)", () => {
  /**
   * 27 cases generated by running the base regex implementation
   * (`url-redaction-corpus-gen.mjs`, re-run confirmed byte-identical output) over the maximal-run,
   * credential, unicode, overlap-with-redaction and malformed shapes. The corpus pins base behavior
   * byte-for-byte, including inputs the base leaves verbatim — no output here is "improved".
   */
  const corpus: ReadonlyArray<readonly [string, string]> = [
    ["see https://user:pass@example.com/path end", "see https://[redacted]@example.com/path end"],
    ["no creds https://example.com/a?b=c#d done", "no creds https://example.com/a?b=c#d done"],
    ["9a://u:p@h/", "9a://[redacted]@h/"],
    ["1abc://u:p@h x", "1abc://[redacted]@h x"],
    ["+a://u:p@h", "+a://[redacted]@h"],
    [".5x://u:p@h", ".5x://[redacted]@h"],
    ["9://u:p@h", "9://u:p@h"],
    ["://u:p@h", "://u:p@h"],
    ["a://h/p?q://u:p@z", "a://h/p?q://u:p@z"],
    ["a://b://c@h", "a://b://c@h"],
    ["a://u@h/p?q://x", "a://[redacted]@h/p?q://x"],
    ["9://a://u:p@h", "9://a://[redacted]@h"],
    ["https://u:p@ssword@h/", "https://[redacted]@h/"],
    ["ftp://u@h", "ftp://[redacted]@h"],
    ["pre a:// post", "pre a:// post"],
    ["end a://", "end a://"],
    [`${"a".repeat(100)}://u:p@h`, `${"a".repeat(100)}://[redacted]@h`],
    ["café https://u:p@h/é tail", "café https://[redacted]@h/é tail"],
    ["two https://a:b@h1/ and https://c@h2/", "two https://[redacted]@h1/ and https://[redacted]@h2/"],
    ["malformed a://[::1x/p keep", "malformed a://[::1x/p keep"],
    ["gggg no scheme token at all", "gggg no scheme token at all"],
    ["HTTP://U:P@H/PATH", "HTTP://[redacted]@H/PATH"],
    ["a+b-c.d://u:p@h", "a+b-c.d://[redacted]@h"],
    ["paren (https://u:p@h) end", "paren (https://[redacted]@h) end"],
    ["quote 'https://u:p@h' end", "quote 'https://[redacted]@h' end"],
    ["angle <https://u:p@h> end", "angle <https://[redacted]@h> end"],
    ["tab\thttps://u:p@h\ttail", "tab\thttps://[redacted]@h\ttail"]
  ];

  test("redacts exactly the pinned corpus outputs", () => {
    expect(corpus).toHaveLength(27);
    for (const [input, output] of corpus) {
      expect(redactUrlCredentials(input)).toBe(output);
    }
  });
});

describe("URL credential redaction matches the old regex on seeded fuzz (039 T015)", () => {
  /**
   * Test-only oracle: the base global-regex implementation, verbatim from
   * `git show 303dff3:packages/core/src/review/report-markdown.ts` except the name.
   */
  function redactUrlCredentialsOracle(value: string): string {
    return value.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>()"']+/g, (match) => {
      let parsed: URL;
      try {
        parsed = new URL(match);
      } catch {
        return match;
      }
      if (parsed.username === "" && parsed.password === "") return match;
      const authorityStart = match.indexOf("://") + 3;
      const authorityEnd = match.slice(authorityStart).search(/[/?#]/);
      const authority = authorityEnd === -1
        ? match.slice(authorityStart)
        : match.slice(authorityStart, authorityStart + authorityEnd);
      const separator = authority.lastIndexOf("@");
      if (separator === -1) return match;
      return `${match.slice(0, authorityStart)}[redacted]@${match.slice(authorityStart + separator + 1)}`;
    });
  }

  /** Deterministic mulberry32 PRNG: the differential below replays exactly. */
  function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  test("agrees with the oracle on 2500 seeded cases and reaches a redaction", () => {
    const seed = 39015;
    const alphabet = ["a", "Z", "9", "+", "-", ".", ":", "/", "@", "?", "#", "(", ")", "<", ">", "\"", "'", " ", "\t", "é"];
    const terminators = [" ", "\t", "<", ">", "(", ")", "\"", "'"];
    const schemeRunChars = ["a", "Z", "9", "+", "-", "."];
    const rand = mulberry32(seed);
    const pick = (items: ReadonlyArray<string>): string => items[Math.floor(rand() * items.length)] as string;
    const schemeRun = (): string => {
      let run = "";
      const length = 1 + Math.floor(rand() * 6);
      for (let k = 0; k < length; k++) run += pick(schemeRunChars);
      return run;
    };
    const token = (): string => {
      const roll = rand();
      if (roll < 0.3) return "://";
      if (roll < 0.5) return "@";
      if (roll < 0.75) return schemeRun();
      return pick(terminators);
    };
    let redacted = 0;
    let maxLength = 0;
    for (let c = 0; c < 2500; c++) {
      const target = Math.floor(rand() * 201);
      let input = "";
      while (input.length < target) input += rand() < 0.5 ? token() : pick(alphabet);
      input = input.slice(0, target);
      if (input.length > maxLength) maxLength = input.length;
      const expected = redactUrlCredentialsOracle(input);
      if (expected.includes("[redacted]")) redacted++;
      expect(redactUrlCredentials(input)).toBe(expected);
    }
    expect(maxLength).toBeLessThanOrEqual(200);
    expect(redacted).toBeGreaterThan(0);
  });
});

describe("URL credential redaction stays linear on hostile shapes (039 T015)", () => {
  /** Median of 3 runs on a prebuilt input, timed with performance.now. */
  function medianMs(input: string): number {
    const samples: number[] = [];
    for (let k = 0; k < 3; k++) {
      const start = performance.now();
      redactUrlCredentials(input);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return samples[1] as number;
  }

  test("a 200k scheme-charset token returns unchanged in under 5s", () => {
    const input = "g".repeat(200_000);
    expect(redactUrlCredentials(input)).toBe(input);
    expect(medianMs(input)).toBeLessThan(5000);
  });

  test("anchor-heavy shapes complete in under 5s with every userinfo redacted", () => {
    const rejected = ("9://" + "g".repeat(100)).repeat(2000);
    expect(medianMs(rejected)).toBeLessThan(5000);
    const crowded = "a://u:p@h ".repeat(20000);
    const redacted = redactUrlCredentials(crowded);
    expect(redacted.match(/\[redacted\]@/g)).toHaveLength(20000);
    expect(redacted).not.toContain("u:p@h");
    expect(medianMs(crowded)).toBeLessThan(5000);
  });

  test("doubling a token less than triples the scan time", () => {
    const small = "g".repeat(200_000);
    const large = "g".repeat(400_000);
    const deadline = performance.now() + 5000;
    function checkDeadline(): void {
      if (performance.now() >= deadline) throw new Error("URL credential redaction timing exceeded 5s total");
    }

    expect(redactUrlCredentials(small)).toBe(small);
    expect(redactUrlCredentials(large)).toBe(large);

    // Fixed work on both sizes makes each timing much longer than a single scan.
    // Equal warmup and alternating pair order reduce JIT and ordering bias.
    const calls = 512;
    const pairs = 8;
    checkDeadline();
    for (let k = 0; k < 16; k++) {
      redactUrlCredentials(small);
      checkDeadline();
      redactUrlCredentials(large);
      checkDeadline();
    }

    function batchMs(input: string): number {
      let outputLength = 0;
      checkDeadline();
      const start = performance.now();
      for (let k = 0; k < calls; k++) {
        outputLength += redactUrlCredentials(input).length;
        // Stop a slow batch rather than multiplying a serious regression by all pairs.
        if ((k + 1) % 16 === 0) {
          if (performance.now() - start >= 5000) throw new Error("URL credential redaction timing batch exceeded 5s");
          checkDeadline();
        }
      }
      const elapsed = performance.now() - start;
      expect(outputLength).toBe(input.length * calls);
      expect(Number.isFinite(elapsed) && elapsed > 0).toBe(true);
      expect(elapsed).toBeLessThan(5000);
      return elapsed;
    }

    const samples: Array<{ smallMs: number; largeMs: number; ratio: number }> = [];
    for (let k = 0; k < pairs; k++) {
      const first = batchMs(k % 2 === 0 ? small : large);
      const second = batchMs(k % 2 === 0 ? large : small);
      const [smallMs, largeMs] = k % 2 === 0 ? [first, second] : [second, first];
      const ratio = largeMs / smallMs;
      expect(Number.isFinite(ratio) && ratio > 0).toBe(true);
      samples.push({ smallMs, largeMs, ratio });
    }
    checkDeadline();
    const ratios = samples.map(({ ratio }) => ratio).sort((a, b) => a - b);
    const medianRatio = ((ratios[3] as number) + (ratios[4] as number)) / 2;
    if (medianRatio >= 3) console.error("URL credential redaction timing pairs:", samples);
    expect(medianRatio).toBeLessThan(3);
  });

  test("a 1MB scheme-charset token completes in under 5s", () => {
    const input = "g".repeat(1_000_000);
    expect(redactUrlCredentials(input)).toBe(input);
    expect(medianMs(input)).toBeLessThan(5000);
  });
});
