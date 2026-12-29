/// <reference types="bun" />
import { describe, expect, mock, test } from "bun:test";
import type { ReviewSourceSnapshot } from "@ai-book-studio/core/review";
import { buildEditorialMetrics, type EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import { analyzeEditorialMetricsInWorker } from "@ai-book-studio/app/lib/review-worker";
import type { ReviewWorkerReply, ReviewWorkerRequest } from "@ai-book-studio/app/lib/review-worker-protocol";

const request: EditorialMetricsRequest = { namedWord: "lamp", paragraphLengths: true };
function snapshot(body = "Lamp—lamp!\n\nA light."): ReviewSourceSnapshot {
  return { scope: { kind: "book", bookId: "book_editorial_worker" }, capturedAt: "2026-12-29T00:00:00Z",
    chapters: [{ status: "saved", chapterId: "ch_worker1", title: "Fixture", order: 1, body, version: 1, hash: "a".repeat(64) }] };
}
class ControlledWorker extends EventTarget {
  terminate = mock(() => {});
  postMessage = mock((_message: ReviewWorkerRequest) => {});
  message(reply: unknown) { this.dispatchEvent(new MessageEvent("message", { data: reply })); }
}
describe("owned editorial metric worker operation", () => {
  test("real local Bun worker returns exact opt-in metrics, refusal and omission without ordinary analysis fallback", async () => {
    const source = snapshot();
    for (const selected of [request, { namedWord: null, paragraphLengths: false }, { namedWord: "two words", paragraphLengths: true }]) {
      expect(await analyzeEditorialMetricsInWorker(source, selected, new AbortController().signal))
        .toEqual({ status: "complete", value: buildEditorialMetrics(source, selected) });
    }
    const partial: ReviewSourceSnapshot = { ...source, chapters: [...source.chapters,
      { status: "saved", chapterId: "ch_bad", title: "Malformed", order: 2, body: "lamp\ud800", version: 1, hash: "b".repeat(64) },
      { status: "skipped", fileName: "missing.md", order: 3, reason: "Synthetic missing" }] };
    expect(await analyzeEditorialMetricsInWorker(partial, request, new AbortController().signal))
      .toEqual({ status: "complete", value: buildEditorialMetrics(partial, request) });
    const refused: ReviewSourceSnapshot = { ...source, chapters: [...source.chapters, ...source.chapters] };
    expect(await analyzeEditorialMetricsInWorker(refused, request, new AbortController().signal))
      .toEqual({ status: "complete", value: buildEditorialMetrics(refused, request) });
  });

  test("strict result identity, coverage, arithmetic, raw evidence and operation mismatch fail closed", async () => {
    const source = snapshot();
    const bundle = buildEditorialMetrics(source, request);
    const frequency = bundle.namedWordFrequency, paragraph = bundle.paragraphLengths;
    if (frequency.status === "refused" || frequency.status === "not-requested" ||
        paragraph.status === "refused" || paragraph.status === "not-requested") throw new Error("Fixture unavailable");
    const invalid: unknown[] = [
      { ...bundle, version: "other" }, { ...bundle, scope: { ...bundle.scope, bookId: "foreign" } },
      { ...bundle, capturedAt: "stale" }, { ...bundle, body: "extra" },
      { ...bundle, metricDefinitions: [{ ...bundle.metricDefinitions[0], definition: "Changed" }, bundle.metricDefinitions[1]] },
      { ...bundle, namedWordFrequency: { status: "not-requested" } },
      { ...bundle, namedWordFrequency: { status: "refused", reason: "source-limit" } },
      { ...bundle, namedWordFrequency: { ...frequency, status: "partial" } },
      { ...bundle, namedWordFrequency: { ...frequency, normalizedWord: "foreign" } },
      { ...bundle, namedWordFrequency: { ...frequency, tokenCount: 99 } },
      { ...bundle, namedWordFrequency: { ...frequency, chapters: Array(1) } },
      { ...bundle, namedWordFrequency: { ...frequency, chapters: [{ ...frequency.chapters[0], source: { ...frequency.chapters[0]?.source, body: "extra" } }] } },
      { ...bundle, namedWordFrequency: { ...frequency, omittedEvidence: 1 } },
      { ...bundle, namedWordFrequency: { ...frequency, evidence: Array(65).fill(frequency.evidence[0]) } },
      { ...bundle, namedWordFrequency: { ...frequency, evidence: [{ ...frequency.evidence[0], sourceVersion: 2 }, frequency.evidence[1]] } },
      { ...bundle, namedWordFrequency: { ...frequency, evidence: [{ ...frequency.evidence[0], excerpt: "Fake" }, frequency.evidence[1]] } },
      { ...bundle, namedWordFrequency: { ...frequency, evidence: [frequency.evidence[0], frequency.evidence[0]] } },
      { ...bundle, paragraphLengths: { ...paragraph, distribution: { ...paragraph.distribution, lexicalWords: 0 } } },
      { ...bundle, paragraphLengths: { ...paragraph, evidence: [{ ...paragraph.evidence[0], paragraphEnd: 999 }, paragraph.evidence[1]] } },
      { ...bundle, paragraphLengths: { ...paragraph, evidence: [{ ...paragraph.evidence[0], bucket: "101+" }, paragraph.evidence[1]] } }
    ];
    for (const reply of [...invalid.map(value => ({ kind: "complete-editorial-metrics-v1", bundle: value })),
      { kind: "complete-editorial-metrics-v1", bundle, unexpected: true },
      { kind: "verified-evidence", matches: true }, { kind: "complete", analysis: {} }, { kind: "failed" }, null]) {
      const worker = new ControlledWorker();
      const result = analyzeEditorialMetricsInWorker(source, request, new AbortController().signal, { createWorker: () => worker });
      worker.message({ kind: "ready" });
      expect(worker.postMessage).toHaveBeenCalledWith({ kind: "analyze-editorial-metrics-v1", source, request });
      worker.message(reply);
      expect((await result).status).toBe("failed");
      expect(worker.terminate).toHaveBeenCalledTimes(1);
    }
  });

  test("refuses impossible attained paragraph extrema and occupied-bucket sums", async () => {
    for (const bodies of [["lamp light"], ["lamp", "lamp ".repeat(21)]]) {
      const source = snapshot(bodies.join("\n\n"));
      const bundle = buildEditorialMetrics(source, request);
      const metric = bundle.paragraphLengths;
      if (metric.status === "not-requested" || metric.status === "refused") throw new Error("Fixture unavailable");
      const distribution = bodies.length === 1
        ? { ...metric.distribution, minimum: 1 }
        : { ...metric.distribution, lexicalWords: 21 };
      const bad = { ...bundle, paragraphLengths: { ...metric, distribution,
        chapters: metric.chapters.map(entry => ({ ...entry, distribution })) } };
      const worker = new ControlledWorker();
      const result = analyzeEditorialMetricsInWorker(source, request, new AbortController().signal, { createWorker: () => worker });
      worker.message({ kind: "ready" });
      worker.message({ kind: "complete-editorial-metrics-v1", bundle: bad });
      expect((await result).status).toBe("failed");
      expect(worker.terminate).toHaveBeenCalledTimes(1);
    }
  });

  test("all retained paragraph examples must agree exactly with claimed extrema and sums", async () => {
    const source = snapshot("lamp light\n\nlamp light blue harbor");
    const bundle = buildEditorialMetrics(source, request);
    const metric = bundle.paragraphLengths;
    if (metric.status === "not-requested" || metric.status === "refused") throw new Error("Fixture unavailable");
    expect(metric.evidence.map(example => example.lexicalWords)).toEqual([2, 4]);
    const distribution = { ...metric.distribution, minimum: 1, maximum: 5 };
    // This total is arithmetically feasible with two lengths 1 and 5, but contradicts
    // the fully retained examples (2 and 4) at both chapter and aggregate levels.
    const bad = { ...bundle, paragraphLengths: { ...metric, distribution,
      chapters: metric.chapters.map(entry => ({ ...entry, distribution })) } };
    const worker = new ControlledWorker();
    const result = analyzeEditorialMetricsInWorker(source, request, new AbortController().signal, { createWorker: () => worker });
    worker.message({ kind: "ready" });
    worker.message({ kind: "complete-editorial-metrics-v1", bundle: bad });
    expect((await result).status).toBe("failed");
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  test("abort during bounded coverage validation and mismatched current-source reply both refuse", async () => {
    const first = snapshot();
    const source: ReviewSourceSnapshot = { ...first, chapters: Array.from({ length: 600 }, (_, i) => ({
      status: "saved", chapterId: "ch_many" + i, title: "Fixture", order: i, body: "lamp", version: 1, hash: "a".repeat(64)
    })) };
    const worker = new ControlledWorker(), controller = new AbortController();
    const pending = analyzeEditorialMetricsInWorker(source, request, controller.signal, { createWorker: () => worker });
    worker.message({ kind: "ready" });
    worker.message({ kind: "complete-editorial-metrics-v1", bundle: buildEditorialMetrics(source, request) });
    controller.abort();
    expect((await pending).status).toBe("cancelled");
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    const stale = new ControlledWorker();
    const result = analyzeEditorialMetricsInWorker(snapshot("Different body."), request, new AbortController().signal, { createWorker: () => stale });
    stale.message({ kind: "ready" });
    stale.message({ kind: "complete-editorial-metrics-v1", bundle: buildEditorialMetrics(first, request) });
    expect((await result).status).toBe("failed");
    expect(stale.terminate).toHaveBeenCalledTimes(1);
  });

  test("captures a bounded immutable saved projection before ready, rejects oversized source before starting", async () => {
    const original = snapshot();
    const mutableChapter = { status: "saved" as const, chapterId: "ch_worker1", title: "Fixture", order: 1,
      body: "Lamp—lamp!\n\nA light.", version: 1, hash: "a".repeat(64) };
    const live = { scope: { ...original.scope }, capturedAt: original.capturedAt, chapters: [mutableChapter] };
    const worker = new ControlledWorker();
    const selected = { ...request };
    const pending = analyzeEditorialMetricsInWorker(live, selected, new AbortController().signal, { createWorker: () => worker });
    live.scope.bookId = "foreign";
    live.capturedAt = "later";
    mutableChapter.body = "Changed."; mutableChapter.hash = "b".repeat(64); mutableChapter.version = 2;
    live.chapters.push({ ...mutableChapter, chapterId: "new_chapter" });
    selected.namedWord = "new"; selected.paragraphLengths = false;
    worker.message({ kind: "ready" });
    expect(worker.postMessage).toHaveBeenCalledWith({ kind: "analyze-editorial-metrics-v1", source: original, request });
    worker.message({ kind: "complete-editorial-metrics-v1", bundle: buildEditorialMetrics(original, request) });
    expect(await pending).toEqual({ status: "complete", value: buildEditorialMetrics(original, request) });

    const oversized = { ...original, chapters: Array(2049).fill(mutableChapter) };
    const factory = mock(() => new ControlledWorker());
    expect((await analyzeEditorialMetricsInWorker(oversized, request, new AbortController().signal,
      { createWorker: factory })).status).toBe("failed");
    expect(factory).not.toHaveBeenCalled();
  });

  test("abort and late old delivery cannot settle fresh run; missing worker has no main-thread fallback", async () => {
    const source = snapshot();
    const controller = new AbortController();
    const old = new ControlledWorker();
    let queued: EventListenerOrEventListenerObject | null = null;
    const add = old.addEventListener.bind(old);
    old.addEventListener = (type, listener, options) => { if (type === "message") queued = listener; add(type, listener, options); };
    const first = analyzeEditorialMetricsInWorker(source, request, controller.signal, { createWorker: () => old });
    old.message({ kind: "ready" });
    controller.abort();
    expect((await first).status).toBe("cancelled");
    const fresh = new ControlledWorker();
    const latest = { ...snapshot("New lamp."), capturedAt: "2026-12-29T00:01:00Z" };
    const second = analyzeEditorialMetricsInWorker(latest, request, new AbortController().signal, { createWorker: () => fresh });
    let settled = false;
    void second.then(() => { settled = true; });
    fresh.message({ kind: "ready" });
    const stale: ReviewWorkerReply = { kind: "complete-editorial-metrics-v1", bundle: buildEditorialMetrics(source, request) };
    const event = new MessageEvent("message", { data: stale });
    const deliver = queued as EventListenerOrEventListenerObject | null;
    if (typeof deliver === "function") deliver(event); else deliver?.handleEvent(event);
    await Promise.resolve();
    expect(settled).toBe(false);
    fresh.message({ kind: "complete-editorial-metrics-v1", bundle: buildEditorialMetrics(latest, request) });
    expect(await second).toEqual({ status: "complete", value: buildEditorialMetrics(latest, request) });
    expect(old.terminate).toHaveBeenCalledTimes(1);
    expect(fresh.terminate).toHaveBeenCalledTimes(1);

    // One string-reference read is necessary to capture input. Failure must never rerun a leaf on the host.
    const bodyRead = mock(() => "Lamp—lamp!");
    Object.defineProperty(source.chapters[0], "body", { get: bodyRead });
    const unavailable = await analyzeEditorialMetricsInWorker(source, request, new AbortController().signal, {
      createWorker: () => { throw new Error("Private startup error"); }
    });
    expect(unavailable.status).toBe("failed");
    expect(unavailable).not.toHaveProperty("value");
    expect(JSON.stringify(unavailable)).not.toContain("Private startup error");
    expect(bodyRead).toHaveBeenCalledTimes(1);
  });
});
