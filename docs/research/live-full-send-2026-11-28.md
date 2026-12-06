# Full-send live pass: honest provider checks, free-model probe and T026 artifact

**Date:** 2026-11-28 local (2026-11-29 04:17 UTC)
**Base:** `main` at `a68f58f7`
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T024, T026, FR-019/FR-020/FR-021
**Decisions:** [D-116](../../docs/DECISIONS.md#d-116--cost-and-usage-cap-enforcement) (bounded operations, not strict-money claims)

## What this run adds

An earlier note (`live-run-2026-11-29.md`, base `cba153f7`) recorded a real run that found an OpenRouter
401 and a free-model substitution defect. The fixes are in this base: `51f6cc40` (#183) integrated the
named-model honesty change. This note records a **fresh** run on the later base plus three checks that
note did not make on green code:

1. a clean provider check with the harness's own proxy variables removed, so the result is the
   provider's answer rather than the agent transport's;
2. a re-check that a named free model absent from the live catalogue is now reported as **blocked**
   rather than silently replaced — the honesty fix is exercised, not merely cited;
3. a deliberately forced network fault against a throwaway loopback endpoint, producing a real T026
   artifact whose private mode and redaction are verified byte-for-byte.

No key value was printed, copied, logged or committed. The throwaway values below are either absent
keys or an unreachable local port; none is a credential.

## Commands

All commands ran from the repository root so Bun loads the top-level `.env`. Harness proxy variables
were removed from the child environment so a `200` is the provider's response, not a cached proxy
answer. The cap was set explicitly and never raised to make a check pass.

```
env -u HEADROOM_ACTIVE -u HEADROOM_PROXY_URL -u HEADROOM_OPENCODE_TRANSPORT_PROXY_URL \
    -u HEADROOM_OPENCODE_EXCLUDE_HOSTS -u HEADROOM_PROJECT \
    -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY \
    LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
    LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/live-7692-artifacts \
    bun run live:providers

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 bun run live:free

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
    LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free bun run live:free

env -u ... LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=-1 bun run live:providers   # negative control

env -u ... META_API_BASE_URL=http://127.0.0.1:9 \
    LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 bun run live:providers           # fault injection
```

The top-level `.env` names `ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`, `GEMINI_API_KEY`, `META_API_KEY`,
`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `LIVE_PROVIDER_TESTS` and `LIVE_SPEND_CAP_CENTS`. Only names
were listed; values were never read into output.

## Results

`bun run live:providers` (exit 0):

```
[live] ok    OpenRouter   catalogue reachable in 212ms
[live] skip  OpenAI       OPENAI_API_KEY is not set
[live] skip  Anthropic    ANTHROPIC_API_KEY is not set
[live] skip  Google Gemini GEMINI_API_KEY is not set
[live] ok    Meta         catalogue reachable in 528ms

[live] 2 passed, 3 skipped, 0 blocked, 0 failed · spend 0c / cap 1c · keys are read from the environment and were not printed
```

Every admitted call is one read-only catalogue GET with a provider-enforceable bound of 0c. FR-020's
`admitRequest` refuses a call before it is sent if its bound could exceed the cap. On this base the
OpenRouter catalogue read succeeded; the earlier 401 was against `/api/v1/key` on a different base,
so neither result is treated as proof that a key can pay for a turn (D-208).

`bun run live:free` (exit 0):

```
[free] catalogue ok in 112ms · models=475 free=13 limit=unknown remaining=unknown
[free] selected baidu/ernie-5.5-flash-preview:free (first free model)
[free] available: baidu/ernie-5.5-flash-preview:free · spend 0c / cap 1c · no key printed
```

OpenRouter returned no `x-ratelimit-*` or `retry-after` headers on the catalogue endpoint. Quota is
reported as **unknown**, never as unlimited. No inference was made and there is no paid fallback.

### Named free-model request: the honesty fix holds

The architecture note names `fish-audio/s2.1-pro-free:free` as a free TTS route. With that exact id:

```
[free] catalogue ok in 175ms · models=475 free=13 limit=unknown remaining=unknown
[free] blocked: requested model fish-audio/s2.1-pro-free:free is absent from the catalogue; first free model is baidu/ernie-5.5-flash-preview:free. Another model is not a substitute. No model call was made.
```

The named model is absent from the 475-model catalogue and the probe now says so. It does **not**
select and report a different model as available. This is the behaviour change `51f6cc40` integrated;
this run exercises it rather than relying on the commit message. The TTS route is still absent from
the live catalogue on this date — catalogues change, so a future run must re-check at runtime.

### Spend-cap negative control

`LIVE_SPEND_CAP_CENTS=-1` exited 2 before any request:

```
[live] FAIL LIVE_SPEND_CAP_CENTS must be a non-negative integer number of cents, got "-1"
```

### T026 failure artifact (forced fault)

Pointing the Meta base URL at `http://127.0.0.1:9` (connection refused, no credential involved)
produced exactly one failure and one artifact:

```
[live] FAIL  Meta  ECONNREFUSED: Unable to connect. Is the computer able to access the url? [network/offline] → /tmp/opencode/live-7692-fail/meta-2026-11-29T04-17-12-736Z.json
[live] 1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c · keys are read from the environment and were not printed
```

The artifact was inspected in a throwaway directory outside the repository. It is 502 bytes, mode
`0600`, its `requestShape.headers.authorization` is `[redacted]`, and a byte-level comparison against
the `.env` secret values found **no** key material and no key-shaped token. It stayed out of the
repository. The clean run produced no artifact at all.

## Verification of the code under test

`bun run verify` on base `a68f58f7` (no concurrent suite in this checkout):

```
[verify]   ok   build:info (2.4s)
[verify]   ok   lint (6.0s)
[verify]   ok   typecheck (19s)
[verify]   ok   quarantine:check (0.1s)
[verify]   ok   waiver:check (0.2s)
[verify]   ok   test (265s)
[verify]   ok   build (28s)
[verify]   ok   build:web (9.8s)
[verify] tests: 5625 pass, 0 fail, 1 skip · quarantined: 0
[verify] budget: FAIL (total 5m30s > 5m00s fast budget)
[verify] result: FAIL (over budget)
```

All eight gates and all 5,625 tests passed. The command still exits 1 because the measured total
exceeds the 5-minute fast budget (spec 012 T029, FR-024/FR-025). The budget was **not** widened and no
check was marked passing to hide the breach: it is a real timing result on this shared box, left
honest. Because `verify` did not pass, `bun run coverage` was not reported as a passing gate and no
coverage number is claimed here.

## What is still not proven

- A catalogue read is unauthenticated and calls no model. It does not prove a key can generate, that a
  free model completes inference, that output quality is acceptable, or that any charge occurred.
- A `blocked` result for an absent or quota-limited free model is not a passing check and not a code
  defect; it is a truthful refusal to substitute.
- The named TTS route is absent from the live catalogue on this date. Real TTS output, audio quality
  and packaging were not tested.
- No browser sign-in, desktop keychain, packaged app, device, microphone or author manuscript was
  involved. ChatGPT-plan access remains a manual pass (012 T025).
- The Gitea runner (012 T021) is external infrastructure and stays unregistered here. The verify
  budget breach above is a local result, not a hosted-CI claim.
- No release, deploy or provider/model switch was performed.
