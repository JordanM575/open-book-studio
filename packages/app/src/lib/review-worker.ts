import type { ReviewCoverageAnalysis, ReviewSourceSnapshot, ReviewWorkResult } from "@ai-book-studio/core/review";
import type { EditorialMetricsBundle, EditorialMetricsRequest } from "@ai-book-studio/core/review/editorial-metrics";
import { NAMED_WORD_FREQUENCY_LIMITS } from "@ai-book-studio/core/review/word-frequency";
import { PARAGRAPH_LENGTH_LIMITS } from "@ai-book-studio/core/review/paragraph-length";
import type { RepetitionEvidenceCheck } from "@ai-book-studio/core/review/repetition";
import type { ReviewWorkerReply, ReviewWorkerRequest } from "./review-worker-protocol";
import { asReviewAnalysis, validReviewAnalysis } from "./review-worker-validation";
import { validEditorialMetrics } from "./review-editorial-worker-validation";

export type ReviewWorker = Pick<Worker, "addEventListener" | "removeEventListener" | "terminate"> & {
  postMessage: (message: ReviewWorkerRequest) => void;
};

const WORKER_FAILURE = "The local review worker could not complete the review. Try running it again. Your saved manuscript was not changed.";

/** Vite requires a literal URL directly inside the constructor to bundle the same-origin worker. */
function createReviewWorker(): ReviewWorker {
  return new Worker(new URL("./review-analysis.worker.ts", import.meta.url), { type: "module" });
}

/**
 * Interactive analysis must run off-thread: even a short valid token can spend seconds in native
 * Unicode normalization. No heavy main-thread fallback. Own one worker until completion, failure
 * or abort; detach listeners and terminate it on every terminal path, ignoring already queued replies.
 */
export async function analyzeReviewInWorker(
  source: ReviewSourceSnapshot,
  signal: AbortSignal,
  options: ReviewWorkerOptions = {}
): Promise<ReviewWorkResult<ReviewCoverageAnalysis>> {
  const result = await runReviewWorker({ kind: "analyze", source }, signal, async (reply) =>
    reply?.kind === "complete" && await validReviewAnalysis(reply.analysis, source, signal)
      ? asReviewAnalysis(reply.analysis) : undefined, options);
  return result.status === "complete" ? result : { ...result, scope: source.scope, requestedAt: source.capturedAt };
}

/** Separate opt-in operation; no inline scanner or ordinary repetition fallback. */
export async function analyzeEditorialMetricsInWorker(
  source: ReviewSourceSnapshot,
  request: EditorialMetricsRequest,
  signal: AbortSignal,
  options: ReviewWorkerOptions = {}
): Promise<ReviewWorkResult<EditorialMetricsBundle>> {
  const scope = Object.freeze({ kind: source.scope.kind, bookId: source.scope.bookId });
  const requestedAt = source.capturedAt;
  if (signal.aborted) return { status: "cancelled", scope, requestedAt };
  // The sent and validated snapshot is the same immutable explicit projection, captured
  // before worker startup. Only string references are copied, never analyzed here.
  // Refuse oversized inputs at admission instead of allocating an unbounded clone.
  const failed = (): ReviewWorkResult<EditorialMetricsBundle> => ({ status: "failed", scope, requestedAt,
    message: "The local editorial review source could not be admitted. Your saved manuscript was not changed." });
  const chapterLimit = Math.min(NAMED_WORD_FREQUENCY_LIMITS.chapters, PARAGRAPH_LENGTH_LIMITS.chapters);
  const unitLimit = Math.min(NAMED_WORD_FREQUENCY_LIMITS.sourceUnits, PARAGRAPH_LENGTH_LIMITS.sourceUnits);
  let captured: ReviewSourceSnapshot;
  let checkedRequest: EditorialMetricsRequest;
  try {
    if (source.chapters.length > chapterLimit) return failed();
    const chapters: ReviewSourceSnapshot["chapters"][number][] = [];
    let units = 0;
    for (const chapter of source.chapters) {
      if (chapters.length >= chapterLimit) return failed();
      if (chapter.status === "saved") {
        const body = chapter.body;
        units += body.length;
        if (units > unitLimit) return failed();
        chapters.push(Object.freeze({ status: "saved", chapterId: chapter.chapterId, title: chapter.title, order: chapter.order,
          version: chapter.version, hash: chapter.hash, body }));
      } else {
        chapters.push(Object.freeze({ status: "skipped", fileName: chapter.fileName, order: chapter.order, reason: chapter.reason }));
      }
    }
    captured = Object.freeze({ scope, capturedAt: requestedAt, chapters: Object.freeze(chapters) });
    // An overlong query can never be valid. Normalize only its refusal representation,
    // not its tokens or source; avoid sending arbitrarily large invalid input.
    const namedWord = request.namedWord;
    checkedRequest = Object.freeze({ namedWord: namedWord !== null && namedWord.length > NAMED_WORD_FREQUENCY_LIMITS.queryUnits
      ? "" : namedWord, paragraphLengths: request.paragraphLengths });
  } catch { return failed(); }
  if (signal.aborted) return { status: "cancelled", scope, requestedAt };
  const result = await runReviewWorker({ kind: "analyze-editorial-metrics-v1", source: captured, request: checkedRequest }, signal, async (reply) =>
    reply?.kind === "complete-editorial-metrics-v1" && Object.keys(reply).length === 2 &&
      Object.hasOwn(reply, "kind") && Object.hasOwn(reply, "bundle") &&
      await validEditorialMetrics(reply.bundle, captured, checkedRequest, signal)
      ? reply.bundle : undefined, options);
  return result.status === "complete" ? result : { ...result, scope, requestedAt };
}

/** Verify only the selected claim off-thread; it grants no source freshness or editor authority. */
export function verifyRepetitionInWorker(evidence: RepetitionEvidenceCheck, signal: AbortSignal, options: ReviewWorkerOptions = {}): Promise<WorkerOutcome<boolean>> {
  return runReviewWorker({ kind: "verify-evidence", evidence }, signal, async (reply) =>
    reply?.kind === "verified-evidence" && typeof reply.matches === "boolean" ? reply.matches : undefined, options);
}

type ReviewWorkerOptions = { createWorker?: () => ReviewWorker; startupTimeoutMs?: number };
type WorkerOutcome<T> = { status: "complete"; value: T } | { status: "cancelled" } | { status: "failed"; message: string };

function runReviewWorker<T>(
  request: ReviewWorkerRequest,
  signal: AbortSignal,
  parseReply: (reply: ReviewWorkerReply) => Promise<T | undefined>,
  options: ReviewWorkerOptions
): Promise<WorkerOutcome<T>> {
  return new Promise((resolve) => {
    let worker: ReviewWorker | undefined;
    let settled = false;
    let started = false;
    let validating = false;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: WorkerOutcome<T>) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      signal.removeEventListener("abort", onAbort);
      if (worker) {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        worker.removeEventListener("messageerror", onError);
        worker.terminate();
      }
      resolve(result);
    };
    const onAbort = () => finish({ status: "cancelled" });
    const fail = () => finish({ status: "failed", message: WORKER_FAILURE });
    const onError = (event: Event) => { event.preventDefault(); fail(); };
    const onMessage = (event: MessageEvent<ReviewWorkerReply>) => {
      if (settled) return;
      if (signal.aborted) { onAbort(); return; }
      const reply = event.data;
      if (reply?.kind === "ready" && !started) {
        started = true;
        clearTimeout(startupTimer);
        try { worker?.postMessage(request); } catch { fail(); }
      } else if (started && !validating) {
        validating = true;
        // Traverse required metadata in bounded slices, never the potentially huge evidence arrays.
        void parseReply(reply).then((value) => {
          if (settled) return;
          if (signal.aborted) onAbort();
          else if (value !== undefined) finish({ status: "complete", value });
          else fail();
        }).catch(fail);
      } else {
        fail();
      }
    };
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      worker = (options.createWorker ?? createReviewWorker)();
      // Also cover an abort triggered while a host/test factory was starting the worker.
      if (settled) { worker.terminate(); return; }
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.addEventListener("messageerror", onError);
      // Missing/blocked scripts must not leave the UI claiming to analyze indefinitely. This only
      // limits startup, not valid text, findings, occurrences or the time allowed for analysis.
      startupTimer = setTimeout(fail, options.startupTimeoutMs ?? 10_000);
    } catch {
      fail();
    }
  });
}
