import { describe, expect, test } from "bun:test";
import { analyzeReviewCoverage, buildReviewReport, type ReviewReportResult, type ReviewSourceSnapshot } from "@ai-book-studio/core/review";
import { buildEditorialMetrics } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_LIMITS } from "@ai-book-studio/core/review/word-frequency";
import type { SaveStatus } from "@ai-book-studio/app/lib/editor-save-status";
import {
  beginEditorialMetricsRun, captureEditorialMetricsRequest, checkEditorialMetricsFreshness, finishEditorialMetricsRun,
  retainsEditorialMetricsOutcome, transitionEditorialMetricsSource, EditorialPreparationGate,
  type EditorialPreparationPorts, type EditorialMetricsOutcome, type EditorialMetricsRun
} from "@ai-book-studio/app/lib/review-editorial-run";

const CAPTURED = "2026-12-29T12:00:00.000Z";
const FRESH = "2026-12-29T12:01:00.000Z";
const source: ReviewSourceSnapshot = {
  scope: { kind: "book", bookId: "book_metric0001" },
  capturedAt: CAPTURED,
  chapters: [
    { status: "saved", chapterId: "ch_metric0001", title: "Synthetic saved chapter", order: 1,
      version: 2, hash: "a".repeat(64), body: "Synthetic body alpha beta." },
    { status: "skipped", fileName: "same-fixture.md", order: 2, reason: "First synthetic read refusal" },
    { status: "skipped", fileName: "same-fixture.md", order: 2, reason: "Second synthetic read refusal" }
  ]
};

function reportOf(snapshot: ReviewSourceSnapshot): ReviewReportResult {
  const analysis = analyzeReviewCoverage(snapshot);
  if (analysis.status === "failed") throw new Error("Synthetic ordinary report needs readable source");
  return buildReviewReport(snapshot, analysis, { requestedAt: CAPTURED, completedAt: FRESH });
}

function requested(run: EditorialMetricsRun) {
  if (run.kind !== "requested") throw new Error("Expected an explicit synthetic metric request");
  return run;
}

function unavailable(outcome: EditorialMetricsOutcome, reason: Extract<EditorialMetricsOutcome, { kind: "unavailable" }>["reason"]) {
  expect(outcome.kind).toBe("unavailable");
  if (outcome.kind !== "unavailable") throw new Error("Expected unavailable metric outcome");
  expect(outcome.reason).toBe(reason);
  expect(Object.isFrozen(outcome)).toBe(true);
  expect("bundle" in outcome).toBe(false);
}


describe("unactivated explicit editorial preparation owner seam", () => {
  const ownerFor = (report = reportOf(source)) => Object.freeze({
    visit: {}, bridge: {}, report, generation: 1, bookId: source.scope.bookId, libraryRoot: "synthetic"
  });
  const saved = { kind: "saved" as const, at: 1 } satisfies SaveStatus;
  const dirty = { kind: "dirty" as const } satisfies SaveStatus;
  const defer = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  };
  function portsFor(snapshot = structuredClone(source)) {
    const counts = { flush: 0, read: 0, ordinary: 0, optional: 0 };
    const ports: EditorialPreparationPorts = {
      flush: async () => { counts.flush++; return saved; },
      readSaved: async () => { counts.read++; return snapshot; },
      ordinary: async (same, signal) => {
        counts.ordinary++;
        expect(same).toBe(snapshot);
        expect(signal.aborted).toBe(false);
        expect(Object.isFrozen(same) && Object.isFrozen(same.scope) && Object.isFrozen(same.chapters) &&
          same.chapters.every(Object.isFrozen)).toBe(true);
        return { status: "complete", value: reportOf(same) };
      },
      optional: async (same, request, signal) => {
        counts.optional++;
        expect(same).toBe(snapshot);
        expect(signal.aborted).toBe(false);
        expect(Object.isFrozen(request)).toBe(true);
        return { status: "complete", value: buildEditorialMetrics(same, request) };
      }
    };
    return { ports, counts, snapshot };
  }

  test("dirty choice and explicit Cancel never flush or read, and a fresh explicit saved run shares one frozen snapshot", async () => {
    const owner = ownerFor(), gate = new EditorialPreparationGate(() => owner);
    const request = { namedWord: "alpha", paragraphLengths: true };
    const first = gate.begin(owner, request);
    if (!first) throw new Error("Expected synthetic owner ticket");
    const { ports, counts } = portsFor();
    expect(await gate.confirm(first, dirty, undefined, ports)).toEqual({ status: "choice-required" });
    expect(counts).toEqual({ flush: 0, read: 0, ordinary: 0, optional: 0 });
    expect(await gate.confirm(first, dirty, "cancel", ports)).toEqual({ status: "cancelled" });
    expect(await gate.confirm(first, dirty, "save", ports)).toEqual({ status: "retired" });
    expect(counts).toEqual({ flush: 0, read: 0, ordinary: 0, optional: 0 });
    const second = gate.begin(owner, request);
    if (!second) throw new Error("Expected fresh ticket");
    request.namedWord = "beta";
    const result = await gate.confirm(second, saved, undefined, ports);
    if (result.status !== "report") throw new Error("Expected synthetic prepared report");
    expect(result.editorialMetrics.kind).toBe("complete");
    expect(second.intent.request.namedWord).toBe("alpha");
    expect(counts).toEqual({ flush: 0, read: 1, ordinary: 1, optional: 1 });
    expect(await gate.confirm(second, saved, undefined, ports)).toEqual({ status: "retired" });
  });

  for (const readAt of [1, 2]) {
    test(`a reentrant owner read at begin ${readAt} preserves the newer same-owner ticket`, async () => {
      const owner = ownerFor();
      const nested: { ticket: ReturnType<EditorialPreparationGate["begin"]> } = { ticket: null };
      let reads = 0;
      const gate: EditorialPreparationGate = new EditorialPreparationGate(() => {
        reads++;
        if (reads === readAt) nested.ticket = gate.begin(owner, { namedWord: "beta", paragraphLengths: true });
        return owner;
      });
      const outer = gate.begin(owner, { namedWord: "alpha", paragraphLengths: false });
      expect(outer).toBeNull();
      if (!nested.ticket) throw new Error("Expected reentrant newer ticket");
      expect(nested.ticket.intent.request.namedWord).toBe("beta");
      const work = portsFor();
      const result = await gate.confirm(nested.ticket, saved, undefined, work.ports);
      expect(result.status).toBe("report");
      expect(work.counts).toEqual({ flush: 0, read: 1, ordinary: 1, optional: 1 });
    });
  }

  test("dirty approved Save is checked once; blocked or retired owner never reads or starts work", async () => {
    let owner = ownerFor();
    const gate = new EditorialPreparationGate(() => owner);
    const request = { namedWord: null, paragraphLengths: true };
    const first = gate.begin(owner, request);
    if (!first) throw new Error("Expected first ticket");
    const blocked = portsFor();
    blocked.ports.flush = async () => { blocked.counts.flush++; return { kind: "error", message: "Synthetic refusal" }; };
    expect(await gate.confirm(first, dirty, "save", blocked.ports)).toEqual({
      status: "blocked", saveStatus: { kind: "error", message: "Synthetic refusal" }
    });
    expect(blocked.counts).toEqual({ flush: 1, read: 0, ordinary: 0, optional: 0 });

    const oldOwner = owner;
    const old = gate.begin(oldOwner, request);
    if (!old) throw new Error("Expected old owner ticket");
    const slow = portsFor(), entered = defer<void>(), release = defer<typeof saved>();
    slow.ports.flush = async () => { slow.counts.flush++; entered.resolve(); return release.promise; };
    const pending = gate.confirm(old, dirty, "save", slow.ports);
    await entered.promise;
    owner = Object.freeze({ ...oldOwner }); // Equal-looking, distinct committed owner.
    const fresh = gate.begin(owner, request);
    if (!fresh) throw new Error("Expected new owner ticket");
    // An obsolete author callback cannot retire the newer operation.
    gate.retire(old);
    release.resolve(saved);
    expect(await pending).toEqual({ status: "retired" });
    expect(slow.counts).toEqual({ flush: 1, read: 0, ordinary: 0, optional: 0 });
    const accepted = portsFor();
    expect((await gate.confirm(fresh, dirty, "save", accepted.ports)).status).toBe("report");
    expect(accepted.counts).toEqual({ flush: 1, read: 1, ordinary: 1, optional: 1 });
  });

  test("ordinary source mismatch never opens optional work; optional failure preserves only the valid ordinary report", async () => {
    const owner = ownerFor(), gate = new EditorialPreparationGate(() => owner);
    const request = { namedWord: "alpha", paragraphLengths: false };
    const first = gate.begin(owner, request);
    if (!first) throw new Error("Expected ticket");
    const mismatch = portsFor();
    mismatch.ports.ordinary = async same => {
      mismatch.counts.ordinary++;
      return { status: "complete", value: reportOf({ ...same, chapters: same.chapters.slice(0, 2) }) };
    };
    expect(await gate.confirm(first, saved, undefined, mismatch.ports)).toEqual({ status: "ordinary-mismatch" });
    expect(mismatch.counts.optional).toBe(0);
    const second = gate.begin(owner, request);
    if (!second) throw new Error("Expected ticket");
    const failing = portsFor();
    failing.ports.optional = async () => { failing.counts.optional++; throw new Error("Synthetic private worker error"); };
    const result = await gate.confirm(second, saved, undefined, failing.ports);
    if (result.status !== "report") throw new Error("Expected preserved ordinary report");
    unavailable(result.editorialMetrics, "worker-failed");
    expect(JSON.stringify(result)).not.toContain("Synthetic private worker error");
    expect(failing.counts).toEqual({ flush: 0, read: 1, ordinary: 1, optional: 1 });
  });

  test("author Cancel while optional work is pending aborts its exact owner and discards the late result", async () => {
    const owner = ownerFor(), gate = new EditorialPreparationGate(() => owner);
    const ticket = gate.begin(owner, { namedWord: "alpha", paragraphLengths: true });
    if (!ticket) throw new Error("Expected synthetic ticket");
    const held = portsFor(), started = defer<AbortSignal>(), completion = defer<ReturnType<typeof buildEditorialMetrics>>();
    held.ports.optional = async (same, request, signal) => {
      held.counts.optional++;
      expect(same).toBe(held.snapshot);
      expect(request).toBe(ticket.intent.request);
      started.resolve(signal);
      return { status: "complete", value: await completion.promise };
    };
    const pending = gate.confirm(ticket, saved, undefined, held.ports);
    const signal = await started.promise;
    expect(await gate.confirm(ticket, saved, "cancel", held.ports)).toEqual({ status: "cancelled" });
    expect(signal.aborted).toBe(true);
    completion.resolve(buildEditorialMetrics(held.snapshot, ticket.intent.request));
    expect(await pending).toEqual({ status: "retired" });
    expect(held.counts).toEqual({ flush: 0, read: 1, ordinary: 1, optional: 1 });
  });
});


describe("run-local editorial metric receipts", () => {
  test("omission retains no worker request or source identity; explicit intent freezes raw options before a saved read", () => {
    const report = reportOf(source);
    for (const options of [null, { namedWord: null, paragraphLengths: false }]) {
      const intent = captureEditorialMetricsRequest(options);
      const run = beginEditorialMetricsRun(intent, source);
      expect(intent.kind).toBe("not-requested");
      expect(run.kind).toBe("not-requested");
      expect(Object.keys(run)).toEqual(["kind"]);
      const outcome = finishEditorialMetricsRun(run, report, null);
      expect(outcome.kind).toBe("not-requested");
      expect(Object.isFrozen(outcome)).toBe(true);
    }
    const options = { namedWord: " ALPHA ", paragraphLengths: true };
    const intent = captureEditorialMetricsRequest(options);
    options.namedWord = "later";
    options.paragraphLengths = false;
    if (intent.kind !== "requested") throw new Error("Expected captured explicit intent");
    expect(intent.request.namedWord).toBe(" ALPHA ");
    expect(intent.request.paragraphLengths).toBe(true);
    expect(Object.isFrozen(intent)).toBe(true);
    expect(Object.isFrozen(intent.request)).toBe(true);

    const extraSource = {
      ...source, scope: { ...source.scope, extra: "Synthetic scope extension" },
      chapters: source.chapters.map(chapter => ({ ...chapter, extra: "Synthetic source extension" }))
    };
    const run = requested(beginEditorialMetricsRun(intent, extraSource));
    expect(run.request).toBe(intent.request);
    if (!run.source) throw new Error("Expected bounded source projection");
    expect(Object.isFrozen(run)).toBe(true);
    expect(Object.isFrozen(run.source)).toBe(true);
    expect(Object.isFrozen(run.source.chapters)).toBe(true);
    expect(run.source.chapters.every(Object.isFrozen)).toBe(true);
    expect(run.source.chapters).toHaveLength(3);
    expect(run.source.chapters[1]).toEqual(source.chapters[1]!);
    expect(run.source.chapters[2]).toEqual(source.chapters[2]!);
    expect(JSON.stringify(run)).not.toContain("Synthetic body alpha beta.");
    expect(JSON.stringify(run)).not.toContain("Synthetic source extension");
    expect(JSON.stringify(run)).not.toContain("Synthetic scope extension");
  });

  test("only the exact run-bound validated bundle completes, including a measured zero and separate omission", () => {
    const intent = captureEditorialMetricsRequest({ namedWord: "absent", paragraphLengths: false });
    const run = requested(beginEditorialMetricsRun(intent, source));
    const report = reportOf(source);
    const before = JSON.stringify(report);
    // The future controller owns the validated bundle for the report visit and
    // does not mutate it. The pure helper freezes only its own outcome wrapper.
    const bundle = Object.freeze(buildEditorialMetrics(source, run.request));
    const outcome = finishEditorialMetricsRun(run, report, { run, result: { status: "complete", value: bundle } });
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") throw new Error("Expected completed synthetic bundle");
    expect(outcome.request).toBe(run.request);
    expect(Object.isFrozen(outcome)).toBe(true);
    expect(outcome.bundle).toBe(bundle);
    const named = outcome.bundle.namedWordFrequency;
    expect(named.status).toBe("partial");
    if (named.status !== "partial") throw new Error("Expected partial positive lexical denominator");
    expect(named.occurrences).toBe(0);
    expect(named.tokenCount).toBe(4);
    expect(outcome.bundle.paragraphLengths.status).toBe("not-requested");
    expect(JSON.stringify(report)).toBe(before);
    expect("editorialMetrics" in report).toBe(false);

    const sameIntentDifferentRun = requested(beginEditorialMetricsRun(intent, source));
    unavailable(finishEditorialMetricsRun(run, report, { run: sameIntentDifferentRun, result: { status: "complete", value: bundle } }), "completion-mismatch");
    expect(finishEditorialMetricsRun(beginEditorialMetricsRun(captureEditorialMetricsRequest(null), source),
      report, { run, result: { status: "complete", value: bundle } }).kind).toBe("not-requested");
  });

  test("worker refusal remains a completed bundle, while missing, failed, cancelled, or mismatched outcomes have no counts", () => {
    const run = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: "two words", paragraphLengths: false }), source));
    const report = reportOf(source);
    const bundle = buildEditorialMetrics(source, run.request);
    const refused = finishEditorialMetricsRun(run, report, { run, result: { status: "complete", value: bundle } });
    if (refused.kind !== "complete") throw new Error("Expected metric refusal within completed worker bundle");
    expect(refused.bundle.namedWordFrequency.status).toBe("refused");
    expect(refused.bundle.paragraphLengths.status).toBe("not-requested");
    expect("occurrences" in refused.bundle.namedWordFrequency).toBe(false);

    unavailable(finishEditorialMetricsRun(run, report, null), "not-completed");
    const failed = finishEditorialMetricsRun(run, report, { run, result: {
      status: "failed", scope: source.scope, requestedAt: CAPTURED, message: "Synthetic private failure detail"
    } });
    unavailable(failed, "worker-failed");
    expect(JSON.stringify(failed)).not.toContain("Synthetic private failure detail");
    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "cancelled", scope: source.scope, requestedAt: CAPTURED
    } }), "cancelled");
    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "cancelled", scope: source.scope, requestedAt: FRESH
    } }), "completion-mismatch");
    unavailable(finishEditorialMetricsRun(run, reportOf({ ...source, capturedAt: FRESH }), {
      run, result: { status: "complete", value: bundle }
    }), "source-mismatch");
    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "complete", value: buildEditorialMetrics(source, { namedWord: null, paragraphLengths: false })
    } }), "completion-mismatch");
    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "complete", value: { ...bundle, capturedAt: FRESH }
    } }), "completion-mismatch");
  });

  test("the exact leaf-normalized named token or its specific invalid-word refusal must match the same source request", () => {
    const run = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({
      namedWord: "CAFE\u0301’S", paragraphLengths: false
    }), source));
    const report = reportOf(source);
    const equivalent = buildEditorialMetrics(source, { namedWord: "café's", paragraphLengths: false });
    const accepted = finishEditorialMetricsRun(run, report, { run, result: { status: "complete", value: equivalent } });
    if (accepted.kind !== "complete" || accepted.bundle.namedWordFrequency.status !== "partial") {
      throw new Error("Expected exact NFC/lowercase/apostrophe-folded token binding");
    }
    expect(accepted.bundle.namedWordFrequency.normalizedWord).toBe("café's");
    expect(accepted.request.namedWord).toBe("CAFE\u0301’S");
    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "complete", value: buildEditorialMetrics(source, { namedWord: "beta", paragraphLengths: false })
    } }), "completion-mismatch");
    const invalid = buildEditorialMetrics(source, { namedWord: "two words", paragraphLengths: false });
    unavailable(finishEditorialMetricsRun(run, report, { run, result: { status: "complete", value: invalid } }), "completion-mismatch");

    const invalidRun = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({
      namedWord: "two words", paragraphLengths: false
    }), source));
    unavailable(finishEditorialMetricsRun(invalidRun, report, { run: invalidRun, result: { status: "complete", value: equivalent } }),
      "completion-mismatch");
    const invalidAccepted = finishEditorialMetricsRun(invalidRun, report, { run: invalidRun, result: { status: "complete", value: invalid } });
    if (invalidAccepted.kind !== "complete" || invalidAccepted.bundle.namedWordFrequency.status !== "refused") {
      throw new Error("Expected exact invalid-word refusal");
    }
    expect(invalidAccepted.bundle.namedWordFrequency.reason).toBe("invalid-word");

    // The real worker may represent an overlong invalid request by an empty invalid token.
    // Both follow the same existing leaf refusal; the original captured intent stays exact.
    const overlongWord = "x".repeat(NAMED_WORD_FREQUENCY_LIMITS.queryUnits + 1);
    const overlong = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: overlongWord, paragraphLengths: false }), source));
    const overlongAccepted = finishEditorialMetricsRun(overlong, report, { run: overlong, result: {
      status: "complete", value: buildEditorialMetrics(source, { namedWord: "", paragraphLengths: false })
    } });
    if (overlongAccepted.kind !== "complete" || overlongAccepted.bundle.namedWordFrequency.status !== "refused") {
      throw new Error("Expected bounded invalid-token refusal");
    }
    expect(overlongAccepted.bundle.namedWordFrequency.reason).toBe("invalid-word");
    expect(overlongAccepted.request.namedWord).toBe(overlongWord);
  });

  test("metric leaf source references must be in the exact same order and multiplicity as the ordinary report", () => {
    const run = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: "alpha", paragraphLengths: true }), source));
    const report = reportOf(source);
    const bundle = buildEditorialMetrics(source, run.request);
    const named = bundle.namedWordFrequency, paragraphs = bundle.paragraphLengths;
    if (named.status !== "partial" || paragraphs.status !== "partial") throw new Error("Expected both synthetic partial metrics");

    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "complete", value: { ...bundle, namedWordFrequency: { ...named, chapters: named.chapters.slice(0, 2) } }
    } }), "completion-mismatch");
    unavailable(finishEditorialMetricsRun(run, report, { run, result: {
      status: "complete", value: { ...bundle, paragraphLengths: {
        ...paragraphs, chapters: [paragraphs.chapters[0]!, paragraphs.chapters[2]!, paragraphs.chapters[1]!]
      } }
    } }), "completion-mismatch");
    unavailable(finishEditorialMetricsRun(run, reportOf({ ...source, chapters: source.chapters.slice(0, 2) }), {
      run, result: { status: "complete", value: bundle }
    }), "source-mismatch");
  });

  test("a new checked capture must preserve exact ordered source references and duplicate skipped multiplicity", () => {
    const report = reportOf(source);
    expect(checkEditorialMetricsFreshness(report, { ...source, capturedAt: FRESH })).toEqual({ status: "current" });
    expect(checkEditorialMetricsFreshness(report, { ...source, capturedAt: FRESH, chapters: source.chapters.slice(0, 2) }))
      .toEqual({ status: "stale", reason: "source-references" });
    expect(checkEditorialMetricsFreshness(report, { ...source, capturedAt: FRESH,
      chapters: [source.chapters[0]!, source.chapters[2]!, source.chapters[1]!] }))
      .toEqual({ status: "stale", reason: "source-references" });
    expect(checkEditorialMetricsFreshness(report, { ...source, capturedAt: FRESH,
      chapters: [...source.chapters, source.chapters[2]!] }))
      .toEqual({ status: "stale", reason: "source-references" });
    // Even two identical skipped records must retain their multiplicity; no keyed
    // freshness comparison is allowed to collapse them into one matching record.
    const repeated = { ...source, chapters: [source.chapters[0]!, source.chapters[1]!, source.chapters[1]!] };
    expect(checkEditorialMetricsFreshness(reportOf(repeated), { ...repeated, capturedAt: FRESH,
      chapters: repeated.chapters.slice(0, 2) })).toEqual({ status: "stale", reason: "source-references" });
    const saved = source.chapters[0]!;
    if (saved.status !== "saved") throw new Error("Expected saved synthetic chapter");
    for (const changed of [
      { ...saved, title: "Changed title" }, { ...saved, order: 4 },
      { ...saved, version: 3 }, { ...saved, hash: "b".repeat(64) },
      { ...saved, chapterId: "another-chapter" }
    ]) {
      expect(checkEditorialMetricsFreshness(report, { ...source, capturedAt: FRESH, chapters: [changed, ...source.chapters.slice(1)] }))
        .toEqual({ status: "stale", reason: "source-references" });
    }
    expect(checkEditorialMetricsFreshness(report, { ...source, capturedAt: FRESH, scope: { kind: "book", bookId: "another-book" } }))
      .toEqual({ status: "stale", reason: "scope" });
  });

  test("retained metric outcome survives ordinary display transitions without acquiring new authority", () => {
    const report = reportOf(source);
    const run = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: "alpha", paragraphLengths: true }), source));
    const outcome = finishEditorialMetricsRun(run, report, { run, result: { status: "complete", value: buildEditorialMetrics(source, run.request) } });
    if (outcome.kind !== "complete") throw new Error("Expected exact run-bound synthetic outcome");
    const retained = { outcome, freshness: { status: "current" as const } };
    const checking = transitionEditorialMetricsSource(report, retained, { kind: "checking" });
    if (!checking) throw new Error("Expected retained checking state");
    expect(checking.outcome === outcome).toBe(true);
    expect(checking.freshness.status).toBe("checking");
    const withheld = transitionEditorialMetricsSource(report, checking, { kind: "unavailable", reason: "evidence" });
    if (!withheld) throw new Error("Expected retained unavailable state");
    expect(withheld.outcome === outcome).toBe(true);
    expect(withheld.freshness).toEqual({ status: "unavailable", reason: "evidence" });
    const current = transitionEditorialMetricsSource(report, withheld, { kind: "checked", expectedOutcome: outcome, source: { ...source, capturedAt: FRESH } });
    if (!current) throw new Error("Expected retained current state after checked read");
    expect(current.outcome === outcome).toBe(true);
    expect(current.freshness.status).toBe("current");
    expect(Object.isFrozen(current) && Object.isFrozen(current.freshness)).toBe(true);
    expect(retained.freshness.status).toBe("current");
    const changed = source.chapters[0];
    if (changed?.status !== "saved") throw new Error("Expected saved synthetic source");
    const stale = transitionEditorialMetricsSource(report, current, { kind: "checked", expectedOutcome: outcome, source: {
      ...source, capturedAt: FRESH, chapters: [{ ...changed, hash: "b".repeat(64) }, ...source.chapters.slice(1)]
    } });
    if (!stale) throw new Error("Expected retained stale state");
    expect(stale.outcome === outcome).toBe(true);
    expect(stale.freshness).toEqual({ status: "stale", reason: "source-references" });
    const skipped = transitionEditorialMetricsSource(report, current, { kind: "checked", expectedOutcome: outcome, source: {
      ...source, capturedAt: FRESH, chapters: source.chapters.slice(0, 2)
    } });
    if (!skipped) throw new Error("Expected retained stale multiplicity state");
    expect(skipped.freshness).toEqual({ status: "stale", reason: "source-references" });
    expect(transitionEditorialMetricsSource(report, undefined, { kind: "checking" }) === undefined).toBe(true);
    expect(transitionEditorialMetricsSource(report, undefined, { kind: "checked", expectedOutcome: undefined, source }) === undefined).toBe(true);
  });

  test("an old source read cannot promote a replacement or newly present outcome on the same ordinary report", () => {
    const report = reportOf(source);
    const firstRun = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: "alpha", paragraphLengths: false }), source));
    const first = finishEditorialMetricsRun(firstRun, report, { run: firstRun, result: { status: "complete", value: buildEditorialMetrics(source, firstRun.request) } });
    const secondRun = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: "alpha", paragraphLengths: false }), source));
    const second = finishEditorialMetricsRun(secondRun, report, { run: secondRun, result: { status: "complete", value: buildEditorialMetrics(source, secondRun.request) } });
    if (first.kind !== "complete" || second.kind !== "complete") throw new Error("Expected separate exact run-bound outcomes");
    expect(first === second).toBe(false);
    const replacement = { outcome: second, freshness: { status: "checking" as const } };
    expect(retainsEditorialMetricsOutcome(replacement, first)).toBe(false);
    expect(retainsEditorialMetricsOutcome(replacement, undefined)).toBe(false);
    expect(retainsEditorialMetricsOutcome(undefined, undefined)).toBe(true);
    expect(retainsEditorialMetricsOutcome(undefined, first)).toBe(false);
    for (const expectedOutcome of [first, undefined]) {
      const late = transitionEditorialMetricsSource(report, replacement, { kind: "checked", expectedOutcome, source });
      expect(late === replacement).toBe(true);
      expect(late?.freshness.status).toBe("checking");
    }
    expect(transitionEditorialMetricsSource(report, undefined, { kind: "checked", expectedOutcome: first, source }) === undefined).toBe(true);
    const fresh = transitionEditorialMetricsSource(report, replacement, { kind: "checked", expectedOutcome: second, source });
    expect(fresh?.outcome === second && fresh.freshness.status === "current").toBe(true);
  });

  test("oversized chapter identity input is not projected and cannot produce a complete/current metric outcome", () => {
    const oversized: ReviewSourceSnapshot = {
      ...source, chapters: Array.from({ length: NAMED_WORD_FREQUENCY_LIMITS.chapters + 1 }, () => source.chapters[0]!)
    };
    const run = requested(beginEditorialMetricsRun(captureEditorialMetricsRequest({ namedWord: null, paragraphLengths: true }), oversized));
    expect(run.source).toBeNull();
    unavailable(finishEditorialMetricsRun(run, reportOf(source), null), "source-limit");
    expect(checkEditorialMetricsFreshness(reportOf(source), oversized)).toEqual({ status: "stale", reason: "source-references" });
  });
});
