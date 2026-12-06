#!/usr/bin/env bun
/**
 * Spec 012 / D-116 — opt-in, read-only validation that a free OpenRouter model is available.
 *
 *   LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 bun run live:free
 *   LIVE_PROVIDER_TESTS=1 LIVE_FREE_MODEL_ID=vendor/model:free bun run live:free
 *
 * Without the opt-in switch this prints a skip and exits 0. With it, it makes exactly ONE call:
 * `GET /api/v1/models`. That catalogue is parsed by `parseOpenRouterModels`; a model counts as free
 * only when its id ends in `:free` or both published prices are zero. `LIVE_FREE_MODEL_ID` can name
 * a preferred free model. Published `x-ratelimit-*` and `retry-after` headers are read at runtime.
 * There is deliberately NO inference call: D-116 forbids treating inference as zero-cost, and this
 * tool reports availability and quota, not generation. No paid fallback exists. No key is printed.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseOpenRouterModels } from "../packages/core/src/providers/catalogue";
import { parseRetryAfter } from "../packages/core/src/providers/errors";
import {
  DEFAULT_LIVE_FAILURE_ARTIFACT_DIR,
  LIVE_FAILURE_ARTIFACT_DIR_ENV,
  LIVE_PROVIDER_TESTS_ENV,
  LIVE_SPEND_CAP_CENTS_ENV,
  admitRequest,
  buildFailureArtifact,
  chooseFreeModel,
  classifyHttpResponse,
  classifyLiveError,
  commitWithinCap,
  displayModelId,
  isFreeModel,
  liveTestsEnabled,
  newSpendCap,
  parseSpendCapCents,
  rateLimitBlocksCall,
  readRateLimitHeaders,
  redactedRequestShape,
  type RedactedRequestShape,
  type SpendCap
} from "../packages/core/src/providers/live-check";
import { OPENROUTER_MODELS_URL } from "../packages/core/src/providers/openrouter";
import type { ModelInfo } from "../packages/core/src/providers/types";

const REQUEST_TIMEOUT_MS = 15_000;
/** A catalogue read is free; an unknown or paid cost still has to pass the cap's admission rule. */
const MAX_COST_CENTS = 0;
const env = process.env;
const root = resolve(process.cwd());

function say(line: string): void {
  console.log(line);
}

function safeName(value: string): string {
  return value.replace(/[^a-z0-9._-]+/gi, "-").slice(0, 80);
}

function headersFor(secret: string): Record<string, string> {
  return {
    authorization: `Bearer ${secret}`,
    "http-referer": "https://open-book-studio.local",
    "x-title": "Open Book Studio live validation"
  };
}

async function writeArtifact(
  dir: string,
  input: Parameters<typeof buildFailureArtifact>[0]
): Promise<string> {
  const artifact = buildFailureArtifact(input);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `openrouter-free-${safeName(new Date().toISOString())}.json`);
  await writeFile(file, `${JSON.stringify(artifact, null, 2)}\n`, { mode: 0o600 });
  return file;
}

async function main(): Promise<number> {
  if (!liveTestsEnabled(env)) {
    say(`[free] skipped: ${LIVE_PROVIDER_TESTS_ENV} is not "1". Live model validation is opt-in.`);
    return 0;
  }
  const secret = (env.OPENROUTER_API_KEY ?? "").trim();
  if (!secret) {
    say("[free] skipped: OPENROUTER_API_KEY is not set. No key was read or printed.");
    return 0;
  }

  let cap: SpendCap;
  try {
    cap = newSpendCap(parseSpendCapCents(env[LIVE_SPEND_CAP_CENTS_ENV]));
  } catch (error) {
    say(`[free] FAIL ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const admitted = admitRequest(cap, MAX_COST_CENTS);
  if (!admitted.admitted) {
    say(`[free] blocked by spend cap: ${admitted.reason}; no request was sent.`);
    return 0;
  }

  const artifactDir = (env[LIVE_FAILURE_ARTIFACT_DIR_ENV]?.trim() || DEFAULT_LIVE_FAILURE_ARTIFACT_DIR).toString();
  const artifactRoot = resolve(root, artifactDir);
  const preferredId = env.LIVE_FREE_MODEL_ID?.trim() || undefined;
  const requestHeaders = headersFor(secret);
  const requestShape: RedactedRequestShape = redactedRequestShape(
    { url: OPENROUTER_MODELS_URL, headers: requestHeaders },
    "GET"
  );

  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(OPENROUTER_MODELS_URL, {
      method: "GET",
      headers: requestHeaders,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    const cls = classifyLiveError(error, "openrouter");
    const artifact = await writeArtifact(artifactRoot, {
      provider: "openrouter",
      providerName: "OpenRouter",
      model: null,
      errorClass: cls.errorClass,
      providerCode: cls.providerCode,
      latencyMs: Date.now() - started,
      requestShape,
      message: cls.message,
      httpStatus: null,
      createdAt: new Date().toISOString()
    });
    say(`[free] FAIL catalogue read: ${cls.message} → ${artifact}`);
    return 1;
  }
  // A read-only catalogue read costs nothing, but FR-020 checks the reported charge after the
  // call too. Never silently clamp an overrun into a "within cap" result.
  const posted = commitWithinCap(cap, 0);
  if (posted.status === "blocked") {
    const artifact = await writeArtifact(artifactRoot, {
      provider: "openrouter",
      providerName: "OpenRouter",
      model: null,
      errorClass: "provider",
      providerCode: null,
      latencyMs: Date.now() - started,
      requestShape,
      message: posted.reason,
      httpStatus: response.status,
      createdAt: new Date().toISOString()
    });
    say(`[free] FAIL spend cap: ${posted.reason} → ${artifact}`);
    return 1;
  }
  cap = posted.cap;

  if (!response.ok) {
    const body = (await response.text().catch(() => "")).slice(0, 500);
    const cls = classifyHttpResponse(
      "openrouter",
      response.status,
      body,
      parseRetryAfter(response.headers.get("retry-after"))
    );
    const artifact = await writeArtifact(artifactRoot, {
      provider: "openrouter",
      providerName: "OpenRouter",
      model: null,
      errorClass: cls.errorClass,
      providerCode: cls.providerCode,
      latencyMs: Date.now() - started,
      requestShape,
      message: cls.message,
      httpStatus: response.status,
      createdAt: new Date().toISOString()
    });
    say(`[free] FAIL catalogue read (${response.status}): ${cls.message} → ${artifact}`);
    return 1;
  }

  let models: ModelInfo[];
  try {
    models = parseOpenRouterModels(await response.json());
  } catch (error) {
    const cls = classifyLiveError(error, "openrouter");
    const artifact = await writeArtifact(artifactRoot, {
      provider: "openrouter",
      providerName: "OpenRouter",
      model: null,
      errorClass: cls.errorClass,
      providerCode: cls.providerCode,
      latencyMs: Date.now() - started,
      requestShape,
      message: cls.message,
      httpStatus: response.status,
      createdAt: new Date().toISOString()
    });
    say(`[free] FAIL catalogue parse (${response.status}): ${cls.message} → ${artifact}`);
    return 1;
  }
  const choice = chooseFreeModel(models, preferredId);
  const chosen = choice.model;
  const limits = readRateLimitHeaders(response.headers);
  const freeCount = models.filter(isFreeModel).length;
  say(
    `[free] catalogue ok in ${Date.now() - started}ms · models=${models.length} free=${freeCount} ` +
      `limit=${limits.limit ?? "unknown"} remaining=${limits.remaining ?? "unknown"}`
  );

  if (!chosen) {
    say(`[free] blocked: no free model in the catalogue${choice.requestedId ? ` named ${choice.requestedId}` : ""}.`);
    return 0;
  }
  // Naming a model asks whether that model is available. Answering with a different free model
  // would be hidden substitution, so report the miss and never claim the named one was verified.
  if (choice.requestedProblem) {
    const why = choice.requestedProblem === "paid" ? "is present but not free" : "is absent from the catalogue";
    say(
      `[free] blocked: requested model ${choice.requestedId} ${why}; ` +
        `first free model is ${displayModelId(chosen.id)}. ` +
        "Another model is not a substitute. No model call was made."
    );
    return 0;
  }
  say(`[free] selected ${displayModelId(chosen.id)}${choice.requestedId ? "" : " (first free model)"}`);
  if (rateLimitBlocksCall(limits)) {
    const wait = limits.retryAfterSeconds !== undefined ? `retry after ${limits.retryAfterSeconds}s` : "no quota remaining";
    say(`[free] blocked: ${wait}; free is not unlimited. No model call was made.`);
    return 0;
  }
  say(`[free] available: ${displayModelId(chosen.id)} · spend 0c / cap ${cap.capCents}c · no key printed`);
  return 0;
}

process.exit(await main());
