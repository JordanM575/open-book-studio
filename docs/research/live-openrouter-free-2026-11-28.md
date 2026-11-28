# Live pass: read-only provider checks and a free OpenRouter model

**Date:** 2026-11-28
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T024, T026, FR-019/FR-020/FR-021
**Decisions:** [D-116](../../docs/DECISIONS.md) (bounded operations, not strict-money claims)

## What this run adds

Spec 012 T024 already recorded a real `live:providers` pass (Meta accepted, OpenRouter
auth-rejected, three providers skipped, 0c spent). It did **not** record a real run of the
free-model probe. This note records both commands as run on 2026-11-28 against the repository's
top-level `.env`, with a hard spend cap and no secrets printed, copied or committed.

## Commands

Both commands are opt-in and read-only. They were run from the repository root so Bun loads the
top-level `.env`. A private artifact directory was used so the run could not mix with another
lane's evidence.

```
LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/obs-live-7692/artifacts \
  bun run live:providers

LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/obs-live-7692/artifacts \
  bun run live:free
```

`LIVE_SPEND_CAP_CENTS=1` was parsed as a strict non-negative integer. Both calls cost 0c: each is
a single keyed GET, with FR-020's admission check refusing a request before it is sent if its
bound could exceed the cap.

## Results

`bun run live:providers` (exit 1 — one provider rejected the connection):

```
[live] FAIL  OpenRouter   The provider rejected this connection. Reconnect or check the key. [auth/auth] → .../openrouter-2026-11-28T21-39-15-657Z.json
[live] skip  OpenAI       OPENAI_API_KEY is not set
[live] skip  Anthropic    ANTHROPIC_API_KEY is not set
[live] skip  Google Gemini GEMINI_API_KEY is not set
[live] ok    Meta         accepted in 476ms

[live] 1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c · keys are read from the environment and were not printed
```

The three skips are honest: those variables are present in `.env` but empty, so
`readProviderConfig` skips them rather than reporting a failure. OpenRouter's check is a keyed
`GET https://openrouter.ai/api/v1/key`; it returned 401. Meta's configured base URL accepted the
keyed catalogue read.

`bun run live:free` (exit 0):

```
[free] catalogue ok in 282ms · models=476 free=13 limit=unknown remaining=unknown
[free] selected baidu/ernie-5.5-flash-preview:free (first free model)
[free] available: baidu/ernie-5.5-flash-preview:free · spend 0c / cap 1c · no key printed
```

The catalogue read returned 476 models, 13 of which `isFreeModel` counts as free (`:free` id or
zero published input and output prices). The probe selected the first free model because no
`LIVE_FREE_MODEL_ID` was supplied. OpenRouter sent no `x-ratelimit-*` or `retry-after` headers on
this endpoint, so quota is reported as **unknown**, not as unlimited; `rateLimitBlocksCall` did not
block because there was no evidence of exhaustion. No inference call was made, and there was no
paid fallback (D-116).

## T026 artifact

The only failed check wrote a redacted artifact. Its request shape shows the method, URL and the
single secret header replaced with `[redacted]`; no key, authorization value or manuscript text is
present:

```json
{
  "kind": "live-provider-check",
  "provider": "openrouter",
  "providerName": "OpenRouter",
  "model": null,
  "errorClass": "auth",
  "providerCode": "auth",
  "statusClass": "auth",
  "latencyMs": 148,
  "requestShape": {
    "method": "GET",
    "url": "https://openrouter.ai/api/v1/key",
    "headers": { "authorization": "[redacted]" }
  },
  "message": "The provider rejected this connection. Reconnect or check the key.",
  "httpStatus": 401,
  "createdAt": "2026-11-28T21:39:15.657Z"
}
```

## Verification of the code under test

On clean `main` (`cba153f7`), before any edit:

- `bun test` — 5,586 pass, 1 skip, 0 fail (5,587 tests over 395 files).
- `bun run typecheck` — clean for desktop, web and toolkit.
- `bun run verify` — PASS: build:info, lint, typecheck, quarantine:check, waiver:check, test,
  build, build:web all ok (2m58s, within budget).
- `bun run coverage` — 94.96% functions / 96.92% lines over 374 in-repository files (floors 85% /
  92%). One earlier attempt failed transiently under load; an immediate re-run passed. The failure
  is reported here rather than hidden.

## What is still not proven

- The OpenRouter key in this environment is rejected by `/api/v1/key`. The public catalogue read
  is unauthenticated, so its 200 does **not** prove the key is usable for generation.
- No model was called. "Available" means a free model was listed and no quota header blocked a
  call; it is not evidence of a successful inference, of output quality, or of a real cost.
- No browser sign-in, desktop keychain, packaged app, device or author manuscript was involved.
- ChatGPT plan sign-in remains a manual pass (T025); it was not attempted.
- The transient coverage failure above was not reproduced a second time; no claim is made about
  its root cause beyond the observed timing.
