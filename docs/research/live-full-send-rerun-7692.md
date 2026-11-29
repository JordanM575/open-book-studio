# Live pass: fresh read-only validation on current `main`

**Date:** 2026-11-29 UTC (2026-11-28 local)
**Base:** public `main` at `a68f58f70cd4699b3568cbe38885b58a42a37c7d`
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T024, T026, FR-019/020/021
**Decisions:** [D-116](../../DECISIONS.md) (bounded operations, not strict-money claims), [D-208](../../DECISIONS.md) (a public catalogue read is not key validation)

## Setup

This is a fresh, opt-in run on current `main`, not a reuse of the earlier notes
`live-openrouter-free-2026-11-28.md` or `live-run-2026-11-29.md`. It runs in a throwaway git
worktree at `/tmp/opencode/lane-b-live-full-send-7692` created from `a68f58f7`. Bun loads the
repository-level `.env` from the worktree root; the file is gitignored and was never committed. Only
key **names** were inspected (no values): `OPENROUTER_API_KEY`, `OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `META_API_KEY`, `META_API_BASE_URL`, `ELEVENLABS_API_KEY`,
`LIVE_PROVIDER_TESTS`, `LIVE_SPEND_CAP_CENTS`, `LIVE_FAILURE_ARTIFACT_DIR`. No key value, full
authorization header or provider response body was printed, copied or logged.

Harness proxy variables were removed from each child environment so a `200` is the provider's own
answer, not the agent's transport. Every admitted call is a single keyed read-only catalogue GET with
a provider-enforceable upper bound of 0c; FR-020's `admitRequest` refuses a call before it is sent if
its bound could exceed the cap. There was no inference, no paid fallback, no model or provider switch
and no browser sign-in. The failure-artifact directory
`/tmp/opencode/live-7692-rerun-artifacts` is outside the repository (mode `0700`) and is not committed.

## Commands

Run from the worktree root. Secrets are omitted — none appear in the commands or output.

```
env -u HEADROOM_ACTIVE -u HEADROOM_PROXY_URL -u HEADROOM_OPENCODE_TRANSPORT_PROXY_URL \
    -u HEADROOM_OPENCODE_EXCLUDE_HOSTS -u HEADROOM_PROJECT \
    -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY \
    LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
    LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/live-7692-rerun-artifacts \
    bun run live:providers

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
    LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/live-7692-rerun-artifacts \
    bun run live:free

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
    LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free \
    LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/live-7692-rerun-artifacts \
    bun run live:free

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=-1 \
    LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/live-7692-rerun-artifacts \
    bun run live:providers                      # negative control

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
    LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/live-7692-rerun-artifacts \
    META_API_BASE_URL=http://127.0.0.1:9 \
    bun run live:providers                      # forced fault for a real T026 artifact
```

`LIVE_SPEND_CAP_CENTS=1` parses as a strict non-negative integer. `LIVE_SPEND_CAP_CENTS=-1` is a
malformed cap and must fail closed before any request.

## Results

### `bun run live:providers` — exit 0

```
[live] ok    OpenRouter   catalogue reachable in 149ms
[live] skip  OpenAI       OPENAI_API_KEY is not set
[live] skip  Anthropic    ANTHROPIC_API_KEY is not set
[live] skip  Google Gemini GEMINI_API_KEY is not set
[live] ok    Meta         catalogue reachable in 878ms

[live] 2 passed, 3 skipped, 0 blocked, 0 failed · spend 0c / cap 1c · keys are read from the environment and were not printed
```

OpenRouter's `ok` is a `200` on `GET /api/v1/models`. On this base the cheapest read-only call is the
public catalogue, not the authenticated `/api/v1/key` endpoint used by the earlier note; per D-208 a
catalogue `200` does **not** prove that the key would be accepted for a turn. `bun run keys:check` was
not part of this lane and no key-validation claim is made here.

### `bun run live:free` — exit 0

```
[free] catalogue ok in 115ms · models=475 free=13 limit=unknown remaining=unknown
[free] selected baidu/ernie-5.5-flash-preview:free (first free model)
[free] available: baidu/ernie-5.5-flash-preview:free · spend 0c / cap 1c · no key printed
```

OpenRouter returned no `x-ratelimit-*` or `retry-after` headers on the catalogue endpoint, so quota
is reported as **unknown**, not unlimited: free is not unlimited (D-116). No inference was made.

### Named free-model honesty check — exit 0

With `LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free` (the id named in `docs/ARCHITECTURE.md`):

```
[free] catalogue ok in 206ms · models=475 free=13 limit=unknown remaining=unknown
[free] blocked: requested model fish-audio/s2.1-pro-free:free is absent from the catalogue; first free model is baidu/ernie-5.5-flash-preview:free. Another model is not a substitute. No model call was made.
```

The named model is absent from the live 475-model catalogue. On this base the probe reports the miss,
discloses a free model that does exist and makes **no substitution** — the honesty fix is present in
`main`. This differs from the silent substitution reproduced at `cba153f7` in
`live-run-2026-11-29.md`; that older result is not claimed for this base.

### Spend-cap negative control — exit 2

```
[live] FAIL LIVE_SPEND_CAP_CENTS must be a non-negative integer number of cents, got "-1"
```

The malformed cap failed closed before any request was sent (FR-020).

### Forced fault (real T026 artifact) — exit 1

With `META_API_BASE_URL=http://127.0.0.1:9` against a key-bearing Meta source:

```
[live] ok    OpenRouter   catalogue reachable in 85ms
[live] skip  OpenAI       OPENAI_API_KEY is not set
[live] skip  Anthropic    ANTHROPIC_API_KEY is not set
[live] skip  Google Gemini GEMINI_API_KEY is not set
[live] FAIL  Meta         ECONNREFUSED: Unable to connect. Is the computer able to access the url? [network/offline] → /tmp/opencode/live-7692-rerun-artifacts/meta-2026-11-29T04-39-48-603Z.json

[live] 1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c · keys are read from the environment and were not printed
```

The failure was classified `network/offline` (FR-021), not a provider rejection.

## T026 artifact

The single failed check wrote one artifact to the throwaway directory. It was inspected with `stat`,
a JSON shape script and `grep` counts only — **no value was read out or printed**. Observed:

- mode `600` (`0600`);
- `requestShape.headers.authorization === "[redacted]"`;
- header keys: `["authorization"]` only;
- `0` matches for five key-shaped token patterns (OpenRouter-style, generic secret, bearer-style,
  Google-style and Slack-style) — the regexes live in the throwaway checker, not in this note;
- `0` literal bearer-header or OpenRouter-key-prefix occurrences in the raw bytes;
- 502 bytes, kept outside the repository and not committed.

On this base the artifact is `0600`; the older `0664` observation in `live-run-2026-11-29.md` is not
claimed for `a68f58f7`.

## Verification of the code under test

- `bun test packages/core/tests/live-check.test.ts`: **26 pass, 0 fail** (122 assertions).
- `bun run typecheck`: **exit 0** (desktop, web and toolkit all pass).
- `bun run lint`: **exit 0**. Biome reported 395 warnings and 86 infos in pre-existing files, no
  errors; nothing in this documentation-only lane's touched files. No warning was suppressed.
- `bun run verify`: **exit 1, reported as failed**. 4,756 pass, 1 skip, **816 fail** across 401 files
  in 127s. The failures are `LibraryPortError: EDQUOT: unknown error, write` while creating test
  library fixtures (e.g. `agent-capabilities.test.ts`, `agent-capabilities-runtime.test.ts`, the
  two-system sync suite), not assertions about live checks. The host was under disk pressure:
  `/tmp` is a 62G tmpfs at 80% use and `/mnt/projects` an NFS mount at 92% use. Gates `build:info`,
  `lint`, `typecheck`, `quarantine:check` and `waiver:check` were ok; `build` and `build:web` were not
  run after the test gate failed. Total 2m11s / suite 2m08s stayed inside the 5m fast / 20m suite
  budgets, but the suite itself is **not green**. No failing check was marked passing and no gate,
  budget or threshold was loosened.
- `bun run coverage`: **exit 0** — functions 95.03% (floor 85%), lines 96.88% (floor 92%) over 379
  files in the repository. Eight files outside the repository were left out; Bun's summary with them
  is 93.58% functions / 96.79% lines. The coverage number is reported even though `verify` failed;
  it is not presented as evidence that the suite passed.

## What this run does NOT prove

- OpenRouter's `/api/v1/models` answers `200` unauthenticated. A catalogue read proves reachability,
  not that the configured key is accepted, has quota, or can generate (D-208).
- No model was called. "Available" means listed as free with no quota header blocking a call. It is
  not evidence of a successful inference, output quality, a real charge, or a working TTS route.
- The named free TTS route `fish-audio/s2.1-pro-free:free` is absent from the live catalogue on this
  date. Catalogues change; a future run must re-check at runtime and compare the exact id.
- Quota was **unknown**, not unlimited. Absence of a quota header is not a grant of free inference.
- `bun run verify` did not pass; this lane does not claim green required checks or a merge-ready gate.
- No browser sign-in, desktop keychain, packaged app, device or author manuscript was involved. The
  ChatGPT plan pass (012 T025) remains a manual check and was not attempted.
- No production deploy, release, force push or shared-history rewrite was performed.
