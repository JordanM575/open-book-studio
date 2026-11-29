# Live catalogue miss for the documented free TTS model

**Date:** 2026-11-29 UTC (2026-11-28 local) · **Platform:** Linux
**Public `main` at run time:** `cba153f7` · **Candidate fix checked:** `fdbf4b9c` (open PR #175)
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T024, T026; FR-019/020/021
**Decision:** [D-116](../../DECISIONS.md#d-116--cost-and-usage-cap-enforcement) (bounded operations, not a strict-money claim)

This note records one fresh, independent opt-in run. It complements, and does not replace, the
[coordinator pass](live-openrouter-free-2026-11-29-coordinator.md) and the
[earlier evidence note](live-openrouter-free-2026-11-28.md). Every request below was a read-only
`GET`. No inference, paid fallback, browser sign-in, device or release action was performed.

## What ran, and under what bounds

Commands ran from a clean checkout of public `main`. A top-level `.env` was loaded into the shell
environment only; no key value was printed, copied, logged or committed. The failure-artifact
directories were throwaway paths outside the repository (`/tmp/opencode/r3-artifacts` and
`/tmp/opencode/r3-artifacts-pr178`). Artifact permissions differed by commit and are recorded below;
this note does not attribute the candidate's private mode to public `main`. `LIVE_SPEND_CAP_CENTS=1`
was the hard cap for the whole run; each admitted call is a single read-only GET with a 0c
provider-enforceable bound. Under D-116 a request with unknown or unbounded cost is refused before
it is sent.

```sh
LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/r3-artifacts bun run live:providers

LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/r3-artifacts bun run live:free

LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/r3-artifacts bun run live:free
```

## Observed results on public main

| Command | Result |
| --- | --- |
| `bun run live:providers` | Exit 1. Meta accepted in 718 ms; OpenRouter rejected the keyed catalogue/key read (`auth/auth`, redacted T026 artifact written); OpenAI, Anthropic and Gemini skipped for absent keys. Summary: `1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c`. |
| `bun run live:free` (no named id) | Exit 0. `models=476 free=13`, `limit=unknown remaining=unknown`; selected `baidu/ernie-5.5-flash-preview:free`; `spend 0c / cap 1c`. |
| `bun run live:free` (`LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free`) | Exit 0. Same catalogue; the probe printed `selected baidu/ernie-5.5-flash-preview:free` and `available: baidu/ernie-5.5-flash-preview:free`. The named id was **absent**, so this is a false availability claim for the named model on `cba153f7`. |

A separate raw read of `GET /api/v1/models` (same key, response body not printed) returned 476 ids:
**zero** contained `fish-audio`, and only `openai/gpt-audio` and `openai/gpt-audio-mini` matched an
audio/TTS/speech name filter. The miss is in the provider catalogue itself, not an artefact of
`parseOpenRouterModels`.

## T026 artifact permissions differ by commit

The `live:providers` run on public `main` wrote its redacted failure artifact with mode `0664`
(`stat` on `/tmp/opencode/r3-artifacts/openrouter-2026-11-29T01-42-47-414Z.json`); the writer there
calls `writeFile` without a mode. Repeating the same opt-in command with cap 1c on `7c57f72e`
(open PR #178) produced the same redacted diagnostic with mode `0600` in a separate throwaway
directory: `scripts/live-artifact.ts` writes with `LIVE_ARTIFACT_MODE = 0o600` (shared writer).
Both runs had the same outcome line (`1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c`)
and neither printed a key. The private-mode fix is therefore verified on its candidate head, but is
**not** attributable to `main` at `cba153f7`.

## Product implication, not a product change

The absent id and the configured default are two different models, and this evidence must not mix
them:

- The id named in [`ARCHITECTURE.md`](../ARCHITECTURE.md#the-voice-pipeline) is
  `fish-audio/s2.1-pro-free:free`, described there as the free OpenRouter model that makes an
  every-change check cost nothing. That id was **absent** from the catalogue read in this run, so
  the documented claim is stale. This run does **not** establish that this documented route works
  today.
- The current configured OpenRouter speaking default is
  `OPENROUTER_TTS_MODEL = OPENROUTER_TTS_MODELS[0].id = "heygen/heygen-voice-1"` in
  `packages/core/src/providers/tts.ts`. This was verified directly on the cited baseline `cba153f7`:
  commit `b8d4df04` had already replaced the old `fish-audio/...` constant with a curated list whose
  first choice is `heygen/heygen-voice-1`. `fish-audio/s2.1-pro-free:free` is **not** the configured
  default. The `LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free` probe above asks the opt-in
  free-model check about a catalogue id; it does not name a default the studio uses.

Follow-up should correct the stale `ARCHITECTURE.md` claim, not replace a TTS default that already
changed. Choosing a free default or changing the voice catalogue remains a product decision left to
its owner. No default, voice catalogue, key or decision record was changed by this evidence run.

## The candidate fix, checked independently

On `fdbf4b9c` (PR #175, not merged at the time of this note):

- `bun test packages/core/tests/live-check.test.ts`: 26 pass, 0 fail.
- The named-id run above reports
  `blocked: requested model fish-audio/s2.1-pro-free:free is absent from the catalogue; first free model is baidu/ernie-5.5-flash-preview:free. Another model is not a substitute. No model call was made.`
  Exit 0, still 0c, no inference.
- A key-shaped `LIVE_FREE_MODEL_ID` printed `sk-or-[redacted]`, never the supplied value.
- A full `bun run verify` on this host: all eight gates **ok**, **5,588 pass, 0 fail, 1 skip**, but
  `[verify] budget: FAIL (total 5m18s > 5m00s fast budget)` (`test` took 303s). Overall result
  **FAIL (over budget)**, exit 1. A separate `bun run coverage` exceeded a 10-minute cap and was
  terminated, so this note makes **no coverage claim**. These are timing/host results, not test
  failures; open PRs #174/#180 (full-suite waits) and #170/#171 (scan duration) address them. No gate
  was masked or retried until green.
- The same full `bun run verify` on this evidence branch likewise passed all eight gates
  (**5,586 pass, 0 fail, 1 skip**) but failed the same budget gate (**5m10s > 5m00s**), confirming
  the timing result is host-wide rather than caused by the candidate. `bun run coverage` on this
  branch **passed**: 94.96% functions / 96.92% lines over 374 in-repository files (floors 85/92).

## What this does and does not establish

- It establishes implementation-level evidence for T024/T026 and FR-020 on the two named commits,
  with Linux, read-only calls and redacted artifacts. It does not make any live check all-green: the
  OpenRouter keyed read was auth-rejected and `live:providers` exited 1.
- `available` never means successful inference, output quality, a working TTS route or an actual
  charge. Runtime rate-limit headers were unknown, not unlimited; no quota conclusion is drawn.
- Catalogue membership can change, so any named model must be re-checked at runtime. Absence from
  this catalogue is not a claim about other endpoints or accounts.
- T021 (Gitea runner registration) and the manual ChatGPT-plan half of T025 stay open; no browser
  session or account identifier was involved. No device, keychain, packaged-build, real-manuscript
  or release evidence is claimed.
- Hosted PR tools reported no recognised remote in this run, so this evidence was pushed as a branch
  and opened as a pull request; nothing was merged.
