# Scheduled full-send verification — 2026-11-29 (run 7692 r2)

**Base:** public `main` at `a68f58f70cd4699b3568cbe38885b58a42a37c7d`.
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T024, T026, FR-019/020/021, T004/T029.
**Method:** isolated throwaway worktree at `/tmp/opencode/sched-7692-verify` created from `main`;
workspace dependencies resolved through read-only links so no second install changed the tree. The
top-level `.env` was inspected for **key names only**: `OPENROUTER_API_KEY`, `OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `META_API_KEY`, `META_API_BASE_URL`, `ELEVENLABS_API_KEY`,
`LIVE_PROVIDER_TESTS`, `LIVE_SPEND_CAP_CENTS`. No key value, full authorization header or provider
response body was printed, copied, committed or logged. Failure artifacts were written to a
throwaway directory outside the repository with mode `0700`.

## Build gaps checked first

Spec 012 **T024** (opt-in checks behind `LIVE_PROVIDER_TESTS`), **T026** (redacted failure artifact)
and **FR-020** (`LIVE_SPEND_CAP_CENTS` hard stop through `admitRequest`) are already checked and
implemented on `main`; there was no missing seam to build before running real integration. No
new spend policy, provider, model or service tier was introduced.

## Verification gates: honest failures, not green

Two full `bun run verify` + `bun run coverage` attempts were made on unmodified `main`.

| Attempt | Scratch location | Result |
| --- | --- | --- |
| 1 | default `/tmp` | `verify` exit 1: 5,624 pass, **1 fail**, 1 skip. The failure was `EDQUOT` writing the 25 MB `markdown-folder-capture.test.ts` Q0 fixture in `makeFixture`; all assertions after it were never reached. Budget was within 5m00s (total 3m39s, suite 3m23s). `coverage` exit 1 with “the test suite failed, which matters more than the number”. |
| 2 | scratch dir with quota headroom, same tests | `verify` exit 1: 5,623 pass, **2 fail**, 1 skip. Both failures were 2-second `waitFor` timeouts in `review-report.test.tsx` (“adversarial NFC while Workspace Cancel stays usable and Run again completes”; “clean buffer … switching books discards it”) while other full suites shared the box. Total 5m11s breached the 5m00s fast budget too. `coverage` exit 1 for the same reason as attempt 1. |

The first failure is a documented environment limit: `/tmp` is a tmpfs with `usrquota`, and a
3 MB scratch write succeeds while a 27 MB write returns `EDQUOT`. With `TMPDIR` pointed at a
filesystem that has quota headroom, the same `markdown-folder-capture.test.ts` file passes 64/64.
The second attempt's two failures and the budget breach were not reproduced outside the loaded
suite: they are timing-sensitive UI waits under shared-box load, not changed assertions. **Neither
attempt passed; no gate was marked green, no budget was widened and no test was quarantined or
waived to make the command succeed.** A quiet-box integrated re-run remains open.

## Real opt-in live validation

Harness proxy variables were removed from the child environment so the response came from the
provider, not the agent's transport. Every admitted call was one keyed, read-only catalogue GET
with a provider-enforceable upper bound of 0c; `admitRequest(cap, 0)` refuses a request before it is
sent. No inference, paid fallback, provider/model switch or browser sign-in was performed.

```text
[live] ok    OpenRouter   catalogue reachable in 253ms
[live] skip  OpenAI       OPENAI_API_KEY is not set
[live] skip  Anthropic    ANTHROPIC_API_KEY is not set
[live] skip  Google Gemini GEMINI_API_KEY is not set
[live] ok    Meta         catalogue reachable in 811ms
[live] 2 passed, 3 skipped, 0 blocked, 0 failed · spend 0c / cap 1c

[free] catalogue ok in 150ms · models=475 free=13 limit=unknown remaining=unknown
[free] selected baidu/ernie-5.5-flash-preview:free (first free model)
[free] available: … · spend 0c / cap 1c · no key printed

[free] blocked: requested model fish-audio/s2.1-pro-free:free is absent from the catalogue;
       first free model is baidu/ernie-5.5-flash-preview:free. Another model is not a substitute.
       No model call was made.

[live] FAIL LIVE_SPEND_CAP_CENTS must be a non-negative integer number of cents, got "-1"
```

The negative-cap control exited 2 before any request, so FR-020 fails closed on a malformed value.
The named TTS model named in the architecture docs is absent from the live 475-model catalogue; the
probe reports the miss and substitutes nothing. OpenRouter returned no quota headers on the
catalogue endpoint, so quota is **unknown**, not unlimited (D-116).

A forced Meta fault (`META_API_BASE_URL=http://127.0.0.1:9`, no credential involved) produced one
redacted T026 artifact outside the repository. Inspection reported: mode `600`,
`requestShape.headers.authorization` = `[redacted]`, `errorClass` = `network`, no value from any
`*_KEY`/`*_TOKEN`/`*_SECRET` entry in `.env` present in the bytes, and no key-shaped token. The clean
run produced no artifact.

These results prove catalogue reachability and honest refusal only. They do **not** prove that a key
would be accepted for a writing turn (D-208), that any free model completes inference, that audio or
packaged output works, or that any charge occurred. No browser, keychain, device, microphone,
author manuscript, release or deploy was involved.

## Open PR readiness on `main`

All five open Open Book Studio PRs have `base.sha == a68f58f7` and only the GitGuardian check
(pass); `main` has no branch-protection rule. Review decision is `null` for all five.

| PR | Head | Unresolved threads | Merge preview |
| --- | --- | --- | --- |
| [#186](https://github.com/JordanM575/open-book-studio/pull/186) docs(live) | `fcc11319` | 0 | `MERGEABLE` / `CLEAN` |
| [#187](https://github.com/JordanM575/open-book-studio/pull/187) docs(live rerun) | `9b9bc54b` | 0 | `MERGEABLE` / `CLEAN` |
| [#188](https://github.com/JordanM575/open-book-studio/pull/188) history deletion | `7230a3ec` | 0 | `MERGEABLE` / `CLEAN` |
| [#189](https://github.com/JordanM575/open-book-studio/pull/189) history deletion + deps | `d1fe06f5` | **2** (`isOutdated: true`) | `MERGEABLE` / `CLEAN` |
| [#190](https://github.com/JordanM575/open-book-studio/pull/190) gate baselines | `6b8a287e` | 0 | `MERGEABLE` / `CLEAN` |

An independent read-only review of #189 found both Codex findings substantively addressed at
`d1fe06f5`: the selected raw hash is revalidated immediately before `moveFile` inside the retry
loop, and unreadable intents are checked through decoded YAML envelope references with conservative
`preserved` refusals. Both threads remain unresolved and outdated, anchored to `abce63ec`; no thread
was resolved by this run. Residual risks are narrow (check-then-move is not compare-and-swap; an
external intent written after the scan is not covered; a damaged `kind` with reference-shaped fields
exits early).

**Merge blocker:** the T3 pull-request tools reject this thread with “This thread's project has no
recognised remote. Pass host or url”, and `pull_request_read` accepts neither an explicit `host` nor
a URL. No PR was merged or closed. Hosted review readiness cannot be verified through those tools,
so the required merge conditions were not claimed. PRs #188 and #189 are also overlapping
implementations of the same history feature and should not both be merged without a reconciliation
decision.

## What remains

- A quiet-box `bun run verify` and `bun run coverage` on an integrated candidate, recorded with an
  exact head and real timings; the two loaded-box gate failures stay honest until then.
- Hosted merge readiness through a PR tool that recognises the GitHub remote, resolution or explicit
  closure of #189's two outdated threads, and a decision between the overlapping #188/#189.
- The separately scoped Settings location-health slice (spec 028 T005 remainder) is implemented in
  branch `feat/settings-location-health-7692b`; it is not part of this evidence PR.
- External acceptance items (Gitea runner registration, ChatGPT-plan manual pass, real microphone/
  device/packaged journeys, release approval) remain owned by their specs and are not claimed here.
