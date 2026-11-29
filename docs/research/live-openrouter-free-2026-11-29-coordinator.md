# Coordinator live pass: provider checks and a named free-model miss

**Date:** 2026-11-29 (UTC; 2026-11-28 local) · **Platform:** Linux
**Run commit:** `7c57f72e` (`fix/live-artifact-private-mode`, an unmerged candidate branch, not
public `main`) · **Public `main` at documentation time:** `cba153f7`
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T024, T026; FR-019/FR-020/FR-021
**Decision:** [D-116](../DECISIONS.md#d-116--cost-and-usage-cap-enforcement) (bounded operations,
not a strict-money claim)

This note records a **fresh real-integration run performed by the coordinator on 2026-11-29**.
It is distinct from the earlier `live-openrouter-free-2026-11-28.md` note (open PR #173) and from
the status reconciliation in the repository docs. Every number below describes that one run on
that one commit; it is not a claim about every checkout, every platform or every later catalogue.
All calls were read-only `GET` requests. No inference, no paid fallback, no browser sign-in, no
device and no release action was performed.

## Commands and bounds

All commands ran from the repository root so Bun loaded the repository-level environment. Keys
were read from that environment and were not printed, copied, logged or committed; this note
contains no key value, authorization header or token. The failure-artifact directory was a
throwaway path **outside the repository**.

```sh
LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/obs-live-20261128/artifacts \
  bun run live:providers

LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/obs-live-20261128/artifacts \
  bun run live:free

LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 \
  LIVE_FREE_MODEL_ID=fish-audio/s2.1-pro-free:free \
  LIVE_FAILURE_ARTIFACT_DIR=/tmp/opencode/obs-live-20261128/artifacts \
  bun run live:free
```

`LIVE_SPEND_CAP_CENTS=1` is the hard cap for the whole run. Each admitted call is a single
read-only GET with a provider-enforceable bound of 0c. Under D-116 a request with unknown or
unbounded cost is refused before it is sent; "0c spent" means the requests admitted by these
scripts carried a known 0c bound, not that an adapter is certified for strict-money claims.

## Observed results

### `bun run live:providers` — exit 1, not an all-green run

| Provider | Observed outcome |
| --- | --- |
| Meta | Accepted: read-only catalogue/key `GET`, about 514 ms. |
| OpenRouter | Auth-rejected on the key endpoint, error class `auth/auth`. Exit 1; a redacted failure artifact was written. |
| OpenAI | Skipped: no key configured. |
| Anthropic | Skipped: no key configured. |
| Google Gemini | Skipped: no key configured. |

The summary line reported `1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c`.
Because of the OpenRouter auth rejection, **this run failed overall**. Meta's acceptance proves
only that its read-only endpoint answered on this host; it does not prove key generation or
inference. The three skips are missing-key states, not provider failures or successes.

### T026 failure artifact policy

The OpenRouter rejection produced one `LiveFailureArtifact` in the throwaway directory outside
the repository. On the run commit its file mode was `0600`. It recorded the provider, error
class/status class, latency and request shape with the `authorization` header replaced by a
redaction marker; a byte-level check found no key-shaped token. Nothing from the artifact was
committed, and no artifact content is reproduced here. This statement is scoped to `7c57f72e`:
the private-mode change is on that candidate branch and must not be attributed to public `main`
without checking that branch's state.

### `bun run live:free` — exit 0

`GET /api/v1/models` succeeded in about 295 ms and returned 476 models, 13 of them free.
The runtime rate-limit headers were **unknown** (`limit=unknown remaining=unknown`), not
unlimited: OpenRouter did not report a quota on this response, so no quota conclusion is drawn.
The probe selected the first free model, `baidu/ernie-5.5-flash-preview:free`, and printed it as
available. No model was called, no output was generated, no provider was charged, and spend
remained `0c / cap 1c`.

"Available" here means *listed as free in the catalogue with no reported blocking quota*. It is
not evidence of successful inference, output quality, a working TTS route or an actual charge.

### Named-model request — a real honesty defect

The repository's architecture note names `fish-audio/s2.1-pro-free:free` as a free TTS route.
With exactly that id supplied as `LIVE_FREE_MODEL_ID`, the catalogue again returned 476 models
and 13 free models, but the requested id was **absent** from the catalogue. The probe silently
selected a different free model (`baidu/ernie-5.5-flash-preview:free`) and printed it with the
`available:` line, making the output read as if the named model had been verified.

That substitution is a real honesty defect. On public `main` at `cba153f7`,
`preferFreeModel()` falls back to the first free model when the requested id is absent, and
`scripts/live-free-model.ts` suppresses its `(first free model)` marker whenever a preferred id
was supplied. The run did **not** verify the named model, and this note does not present it as
verified. Open PR #175 (`fix/live-free-model-honesty-consolidated`) contains a **candidate fix**;
it was **not merged** as of this note. No fix or task box is claimed complete here.

## What this run does and does not establish

- It establishes implementation-level evidence for spec 012 T024 (opt-in checks and spend cap)
  and T026 (redacted failure artifacts) on the stated run commit, with Linux and read-only calls
  only.
- It does not establish that all live checks pass: OpenRouter's key endpoint rejected the
  connection and the command exited 1. It does not show that a key can generate text or audio.
- T021 (Gitea runner registration) and T025 (manual ChatGPT plan pass plus release-day
  provider checklist) remain open. The manual ChatGPT plan sign-in was not attempted.
- Live/hardware/release acceptance, keychain or browser sign-in, packaged builds, devices and
  real author manuscripts were not exercised. Catalogue membership can change; a future run
  must re-check any named model at runtime.
