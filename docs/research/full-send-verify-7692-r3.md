# Scheduled full-send verification — 2026-11-29 (run 7692 r3)

**Base:** public `main` at `a68f58f70cd4699b3568cbe38885b58a42a37c7d` (exact head, verified with
`git rev-parse HEAD` before and after every gate).
**Branch / worktree:** `docs/full-send-verify-7692-r3` at
`/home/jordan/wt/full-send-verify-7692-r3`, created clean with
`git worktree add -b docs/full-send-verify-7692-r3 <path> main`. Workspace dependencies were resolved
through **read-only symlinks** to the existing `node_modules` of `/mnt/projects/ai-book-studio`
(no second install, no change to shared dependency state). The worktree was clean before the gates;
only this document and `CHANGELOG.md` were added afterwards.
**Specs:** [012](../../specs/012-automated-verification/tasks.md) T004/T024/T026/T029,
FR-019/020/021, D-116/D-208.
**Method:** follow the honest-limits framing of
[`full-send-verify-7692-r2.md`](full-send-verify-7692-r2.md): run the real gates and real opt-in
checks once, report exact counts and names, and do not turn a failure into a pass.

## Secret handling and environment hygiene

The top-level `.env` was copied into the worktree (it is gitignored at `.gitignore:7`) and inspected
for **key names only**: `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GEMINI_API_KEY`, `META_API_KEY`, `META_API_BASE_URL`, `ELEVENLABS_API_KEY`,
`LIVE_PROVIDER_TESTS`, `LIVE_SPEND_CAP_CENTS`. Of these, `OPENROUTER_API_KEY`, `META_API_KEY`,
`META_API_BASE_URL` and `LIVE_SPEND_CAP_CENTS` are non-empty; the rest are empty. No key value,
full authorization header, provider response body or artifact byte containing a secret was
printed, copied into this document, committed or logged.

Every live command was wrapped with
`env -u HEADROOM_OPENCODE_TRANSPORT_PROXY_URL -u HEADROOM_PROXY_URL -u no_proxy -u NO_PROXY
-u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy
LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1` so the harness proxy variables were absent from the
child environment and the response came from the provider, not the agent transport. Only
`no_proxy`, `NO_PROXY`, `HEADROOM_PROXY_URL` and `HEADROOM_OPENCODE_TRANSPORT_PROXY_URL` were
actually present; the standard names were unset defensively.

No inference, paid fallback, provider or model switch, service-tier change, browser sign-in,
keychain access, device/microphone use, author manuscript, deploy or schedule was involved.

## Verification gates: honest failures, not green

Both full gates were run **once** from the clean worktree under current shared-box load. Load
average (`/proc/loadavg`) at the start of `verify` was `4.48 6.27 8.75` and at its end
`6.83 7.25 8.70`; at the start of `coverage` it was `5.68 6.97 8.59` and at its end
`8.55 8.19 8.78`. No budget was widened, no test quarantined, no failure waived.

| Gate | Command | Start–end (UTC) | Exit | Result |
| --- | --- | --- | --- | --- |
| Fast verify | `bun run verify` | `2026-11-29T06:44:37Z` → `2026-11-29T06:47:51Z` | 1 | **FAIL** — 5,623 pass, **2 fail**, 1 skip; 1 snapshot, 55,326 `expect()` calls; 5,626 tests across 401 files in 187.77s. Budget within 5m00s fast / 20m00s suite (total 3m15s, suite 3m08s). Gate detail: `build:info` ok (0.1s), `lint` ok (0.9s), `typecheck` ok (5.4s), `quarantine:check` ok (0.0s), `waiver:check` ok (0.0s), `test` FAIL (188s, exit 1), `build` not run, `build:web` not run. |
| Coverage | `bun run coverage` | `2026-11-29T06:48:06Z` → `2026-11-29T06:51:26Z` | 1 | **FAIL** — `[coverage] the test suite failed, which matters more than the number`. No coverage percentage was produced. |

The two `verify` failures, by exact name:

1. `apps/desktop/tests/manual-planning.test.tsx` —
   `mounted manual planning through real filesystem Library and handler > beat stale recovery
   re-enters decoded inspected fields through the correct fresh editor` [1168.19ms].
   `TestingLibraryElementError: Unable to find an element with the text: Saved..` raised from the
   `waitFor` helper (`saved`, `manual-planning.test.tsx:32`). A timing-sensitive UI wait under
   shared-box load; the assertion was not changed or removed.
2. `apps/desktop/tests/markdown-folder-capture.test.ts` —
   `Q0 production policy v1 planning boundaries > host planning returns a structured refusal at
   plus one through the capture path` [26.86ms]. `EDQUOT` (`errno: -122`, `code: "EDQUOT"`) while
   the `makeFixture` helper wrote the ~25 MB Q0 fixture at line 138. Every assertion after that
   write was never reached.

`bun run verify` and `bun run coverage` both exited non-zero. **Neither gate passed.** No gate was
marked green.

### Separate diagnostic — `EDQUOT` is a `/tmp` quota limit, not a code change

`/tmp` is a tmpfs with a user quota: a direct 30 MB single-file write to `/tmp/opencode` failed with
`OSError 122 Disk quota exceeded` after writing ~10 MB, while the same write to `/home/jordan`
ext4 succeeded. As a **separate diagnostic only** (not a passed gate), the failing test file was
re-run by itself with `TMPDIR` pointed at ext4:

`TMPDIR=/home/jordan/r3-tmp bun test --timeout 60000 apps/desktop/tests/markdown-folder-capture.test.ts`
— `2026-11-29T06:51:36Z` → `2026-11-29T06:51:46Z`, exit 0, **64 pass, 0 fail**, 4,272
`expect()` calls, 64 tests across 1 file in 10.65s.

This isolates the second failure to the `/tmp` quota. It does not change the recorded `verify`
result: the integrated gate still failed, and no budget or test was altered to make it pass. The
first failure (`manual-planning.test.tsx`) was not reproduced outside the loaded suite and remains
an honest loaded-box failure.

## Real opt-in live validation

| Check | Command | Start–end (UTC) | Exit | Result |
| --- | --- | --- | --- | --- |
| Providers | `bun run live:providers` | `2026-11-29T06:51:54Z` → `2026-11-29T06:51:56Z` | 0 | `[live] 2 passed, 3 skipped, 0 blocked, 0 failed · spend 0c / cap 1c`. OpenRouter catalogue reachable in 267ms; Meta in 1788ms; OpenAI, Anthropic and Gemini skipped because their keys are empty. |
| Free model | `bun run live:free` | `2026-11-29T06:51:57Z` → `2026-11-29T06:51:57Z` | 0 | `[free] catalogue ok in 216ms · models=475 free=13 limit=unknown remaining=unknown`; selected `baidu/ernie-5.5-flash-preview:free` (first free model); `available … · spend 0c / cap 1c · no key printed`. |

Every admitted call was one keyed, read-only catalogue GET with a provider-enforceable upper bound
of 0c. `admitRequest(cap, 0)` refuses a request before it is sent; actual spend stayed 0c under the
1c hard cap. OpenRouter returned no quota headers on the catalogue endpoint, so quota is
**unknown**, not unlimited (D-116); the reported `limit=unknown remaining=unknown` was left as-is.

No `LIVE_FREE_MODEL_ID` override was supplied, so the probe selected the first free OpenRouter
model and made **no inference call**. No paid fallback and no provider/model switch occurred.

### FR-020 negative control (malformed cap fails closed)

With the same cleaned environment but `LIVE_SPEND_CAP_CENTS=-1`:

- `bun run live:providers` → exit **2**, `[live] FAIL LIVE_SPEND_CAP_CENTS must be a non-negative
  integer number of cents, got "-1"`.
- `bun run live:free` → exit **2**, `[free] FAIL LIVE_SPEND_CAP_CENTS must be a non-negative integer
  number of cents, got "-1"`.

Both controls exited before any request was formed or sent. FR-020 fails closed on a malformed
value; the malformed cap did not silently lift the ceiling.

### Forced-fault T026 artifact (redaction)

A deliberate network fault was injected with `META_API_BASE_URL=http://127.0.0.1:9` (a closed port;
no credential involved and no provider/model switch) and
`LIVE_FAILURE_ARTIFACT_DIR=/home/jordan/r3-artifacts/t026-forced-fault`, a throwaway directory
**outside the repository** created with `mkdir -p -m 0700` (verified mode `700`). The clean run had
produced **no** artifact.

`env … LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=1 LIVE_FAILURE_ARTIFACT_DIR=… META_API_BASE_URL=http://127.0.0.1:9 bun run live:providers`
→ exit 1: OpenRouter ok in 73ms, OpenAI/Anthropic/Gemini skipped, Meta
`FAIL … [network/offline]`, `1 passed, 3 skipped, 0 blocked, 1 failed · spend 0c / cap 1c`.

The single artifact was inspected programmatically so no value was ever printed:

- artifact count: **1**; file mode: **`600`** (author-only, matching `LIVE_ARTIFACT_MODE`);
- `provider: meta`, `errorClass: network`, `httpStatus: null`, `method: GET`;
- `requestShape.headers.authorization` equals the literal marker **`[redacted]`**;
- the two non-empty secret values from `.env` were scanned against the raw bytes:
  **0 found** (names withheld);
- opaque key-shaped token heuristic (`[A-Za-z0-9_-]{24,}`): **0 matches**;
- JSON keys: `createdAt`, `errorClass`, `httpStatus`, `kind`, `latencyMs`, `message`, `model`,
  `provider`, `providerCode`, `providerName`, `requestShape`, `statusClass`.

## What this run proves

- The exact public head `a68f58f7` was checked out clean and both full gates were run once with no
  widening, quarantine or waiver. Their failures are recorded with exact names and counts.
- Two of the pinned provider sources were reachable for a read-only catalogue GET, three empty-key
  sources skipped cleanly, and all calls stayed at 0c under a 1c hard cap.
- A free OpenRouter model was selected from a live 475-model catalogue (13 free) with no inference.
- FR-020 rejects a malformed negative cap before any request (exit 2, both scripts).
- A forced fault produced one T026 artifact at mode `600`, in a `0700` throwaway directory outside
  the repo, with `authorization` redacted and no secret material in its bytes.

## What this run does **not** prove

- It does **not** show `bun run verify` or `bun run coverage` passing. Both failed; the `EDQUOT`
  single-file retry is a diagnostic, not a green gate. The `manual-planning.test.tsx` wait failure
  stayed unreproduced outside the loaded suite and is reported, not waived.
- It does **not** prove a key would be accepted for a writing turn (D-208). Catalogue reachability
  is not authenticated key validation.
- It does **not** prove any free model completes inference, that audio/TTS works (no model was
  called), that quota is unlimited (it is unknown), or that any charge occurred.
- It does **not** prove browser, keychain, packaged, device, microphone, author-manuscript, release
  or deploy behaviour.
- It does **not** claim any hosted merge readiness. The hosted T3 `pull_request_*` tools reject this
  thread with “This thread's project has no recognised remote”, so no PR was merged or closed; the
  change is opened with `gh pr create` (base `main`) and reported as a blocker.

All logs and the throwaway artifact live outside the repository under `/home/jordan/r3-logs` and
`/home/jordan/r3-artifacts`; none are committed.
