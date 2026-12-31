# Verification evidence

A design leaf for exactly what a pull request or a release day may claim about verification, and
what it may not. It defines one evidence record schema and one release-day manifest, and it plans
the move from the current hand-run workflow to normal pull-request enforcement without changing any
workflow, budget or protection today. Run records themselves stay where they already live: the
[recorded baseline](TESTING.md#recorded-baseline) and the tables of
[TESTING.md](TESTING.md). Status: **design only — nothing here is enforced, and no workflow file,
setting or budget was changed by this document.**

## Current state versus normal pull-request enforcement

Two verify workflow declarations are tracked. Only GitHub hosted verification evidence is
verified in this design leaf, and that workflow runs on explicit dispatch. Current Gitea execution
and enforcement are unverified. A third declaration — the desired normal enforcement — is
proposed below as design and is not in the tree.

| Declaration | Triggers | Jobs | Status |
| --- | --- | --- | --- |
| `.gitea/workflows/verify.yml` (tracked, the original) | `pull_request` plus `push` to `015-web-target` and `main` | verify (build-info, lint, typecheck, tests, quarantine, waiver, coverage, both bundles, security), browser, hidden desktop smoke — every gate through `scripts/ci-failure-traces.mjs gate` | Declared; the repo's docs record it as configuration readiness with runner registration open (spec 012 T021). Current execution and enforcement are unverified; **no physical Gitea runner is verified from source today**, and this leaf claims nothing either way about current registration. Readiness wording is a historical record, not a current fact. |
| `.github/workflows/verify.yml` (tracked, current) | `workflow_dispatch` only | verify (`bun run verify` + coverage floor) and e2e (`bun run e2e` under a virtual display, Chromium only) | Real but manual. Linux runs have been watched passing (see the recorded baseline); a failing e2e job fails the workflow. |
| Proposed future — **not tracked, not applied** | `pull_request` (GitHub) | the same two jobs | **Design only, absent from the tree.** The file's own comment keeps it manual until a Linux run has been watched passing; branch protection would then mark **both** jobs required. |

What separates the current state from the desired one, in order:

1. **Watched-green history at the current shape.** Dispatch runs exist and passed at earlier commits
   (recorded baseline rows). A normal PR trigger should be declared only after the same two jobs
   have passed on dispatch runs against a current `main` and a real PR ref.
2. **The trigger line.** Adding `pull_request:` to `.github/workflows/verify.yml`'s `on:` block.
   This is a one-file source change; the planned exact diff is below.
3. **Required checks.** Marking **both** the `verify` and the `e2e` job as required status checks —
   each already fails the workflow when it fails — is a repository-settings change owned by the
   maintainer, approved separately. It is not source work and is deliberately out of scope for any
   source-only leaf.
4. **The Gitea side stays recorded as readiness-only.** No runner registration is claimed or
   verified here, and a passing GitHub run does not stand in for it.

## The evidence record

Every claim that a change is verified — in a pull request description, a release sign-off or a doc
table — is backed by one record of this shape, recorded at the exact commit that was tested. Two
kinds stay apart: the **template** (the expected shape, every observed field deliberately `null`,
recording nothing) and the **receipt** (the same shape filled only from an actual run at the named
commit). A template is never presented as a receipt; an unfilled field in a receipt is a refusal to
claim, not a claim.

| Field | Content | Refusal rule |
| --- | --- | --- |
| `schemaVersion` | `1` | Unknown versions are read as unknown, not guessed. |
| `claim` | One sentence: what is claimed verified (for example, "the PR's merge-base changes pass the fast gates on Linux"). | A claim outside the recorded commands is not made. |
| `commit` / `tree` | Full head SHA and committed tree from `git rev-parse HEAD^{tree}`, with a clean `git status --porcelain` for the tested checkout. | A short SHA, dirty checkout or stale tree (changed files after the run) voids the record. |
| `ref` / `pullRequest` | Branch, or the PR number and URL the head belongs to. | A run recorded against another ref does not transfer. |
| `host` | OS, architecture, Bun version (and Node where the runner used it). | Missing versions make reproduction statements uncheckable. |
| `commands` | Each named gate or command run locally: the real gate name (`build:info`, `lint`, `typecheck`, `quarantine:check`, `waiver:check`, `test`, `build`, `build:web`, `coverage`), the command line, exit code, count or percentage summary, duration and any note (scratch `TMPDIR`, skip reason). | Retain a failure such as `EDQUOT` as an observed failed attempt, with the environment cause distinguished from an assertion failure. A justified same-commit run with roomy scratch space is a separate receipt; the earlier attempt is neither a pass nor a waived test. |
| `hostedRuns` | Each Actions run that backs the claim: workflow path, run id, run URL, job name, **job conclusion**, head SHA. | Job conclusions, not the overall conclusion — the advisory-era lesson recorded in the baseline. A run for another SHA does not back this record. |
| `coverage` | Functions and lines percentages from the exact run's report, against the floors in `scripts/coverage-check.mjs`. | An aggregate pass never stands for a per-file claim. |
| `notProved` | The explicit list of what the record does not claim: live providers, devices, platform completeness, the film, and whatever else applies. | Absence of this field is a defect in the record, not a broader claim. |
| `artifacts` | Redacted failure-trace or live-check artifact paths, or the reason none exist. | A collection warning never masks a gate failure; a withheld artifact is named. |
| `providerRecord` | Opt-in live checks only: the separately approved route actually used and its hard cap, the **observed** spend, the requested model and effort, and the observed served-model source — or `unknown` where what served the call was not verified. Funding or approval state and any tool-call state appear only when verified. | No funding claim, no served-model claim, no paid fallback; a route without a recorded approval is not evidence, and an unverified served model is written `unknown`, not named. |

Placement: the record is pasted into the pull request description it backs. When a merged result is
cited later as a baseline, its one-line summary joins the [recorded baseline](TESTING.md#recorded-baseline)
table with links to the run ids — the table stays the single home for dated run records, and this
document does not keep its own ledger.

The template a PR description would carry, every observed field deliberately null:

```json
{
  "schemaVersion": 1,
  "claim": null,
  "commit": null,
  "tree": null,
  "ref": null,
  "pullRequest": null,
  "host": null,
  "commands": [
    {
      "name": "verify",
      "command": "bun run verify",
      "exit": null,
      "summary": null,
      "durationMs": null,
      "notes": "template entry; filled only from an observed run at the named commit"
    }
  ],
  "hostedRuns": [],
  "coverage": { "functionsPct": null, "linesPct": null },
  "providerRecord": null,
  "notProved": null,
  "artifacts": null
}
```

This is the expected template, not a receipt, and this document records no run of its own: no claim,
head, tree, ref, host, exit code, gate result, hosted run, coverage figure or artifact exists behind
it, and `hostedRuns: []` and the null `notProved` assert nothing. A receipt is the same shape filled
only after running, and anything left null in it is a refusal to claim that fact.

## Release-day manifest

Release day is the recorded baseline applied to one artifact. The mechanical part already exists:
`bun run release` (`scripts/release.ts`, spec 012 T023) runs the full suite, smokes and packaged
checks against the exact artifacts, writes archives with checksums, scans the artifacts and produces
a waiver-aware verdict and a release record. The manifest is what a person confirms around it. The
[release-day provider checklist](TESTING.md#release-day-provider-checklist) is the provider half and
is referenced, not repeated here.

1. **Pin and disclose the candidate.** One commit, its tree hash, a clean working tree, the Bun
   version and a roomy owned scratch `TMPDIR`. Every later step records this commit; nothing
   re-points mid-day.
2. **Fast gates at the candidate.** `bun run verify` — build:info, lint, typecheck,
   quarantine:check, waiver:check, test, build, build:web — within the enforced budgets: the total
   fast-command wall time is **temporarily allowed 7 minutes** (`FAST_BUDGET_MS` in
   `scripts/verify-summary.mjs`, owner-approved), distinct from the historical 5-minute target that
   spec 012 FR-024 retains and that the same file's comment says to restore after performance
   qualification; the suite gate stays at 20 minutes. Then `bun run coverage` at the unchanged
   85%/92% floors, its inner test run keeping the 60-second per-test timeout
   (`TEST_TIMEOUT_MS`, `scripts/verify-gates.mjs`).
3. **The end-to-end layer at the candidate.** `bun run e2e` in full, with the macOS-only `offline`
   check skipped and named as skipped on non-macOS hosts.
4. **Hosted confirmation at the same SHA.** A manual dispatch of `.github/workflows/verify.yml` on
   the release commit; both jobs green; run id and job conclusions into the record. Until the pull
   request trigger exists, dispatch is the only GitHub-hosted verification route in the tracked
   GitHub declaration. This does not establish current Gitea execution.
5. **The release gate.** `bun run release` from the clean tree. It re-proves the suite against its
   own artifacts rather than trusting step 2, and writes the release record. The record labels every
   build unsigned — signing, notarisation and auto-update stay out (D-115, deferred).
6. **The provider checklist.** The six steps in
   [TESTING.md](TESTING.md#release-day-provider-checklist), at the same commit and cap, results and
   any redacted artifacts kept. Record a `blocked` or auth-rejected result as observed; diagnose the cause separately before
   release. It is neither a passing check nor proof of an account or product defect. Its provider record (schema above) names only the
   separately approved route actually used, a real observed cap and **observed** spend — zero spend
   only as observed, never claimed — and never claims current funding or which model served a call:
   the requested model and effort are recorded, the served-model source only when verified and
   `unknown` otherwise, and funding/approval or tool-call state only when verified.
7. **Assemble the evidence set.** One evidence record per step above (schema above), the release
   record, artifact checksums, and the manifest's own sign-off: candidate identity, gate results,
   failures, waiver ids if any, and the `notProved` list — Windows and Linux installers, real-device
   evidence and everything D-115 defers stay on it until separately proven.

A step that cannot be run is recorded as not run with the reason. A missing step never becomes a
silent pass, and no historical result substitutes for a candidate-specific one (the L21→L20 and
L21→L23 acceptance gates in `docs/product-acceptance-gates.json` say exactly this).

## Planned move to normal pull-request enforcement (not applied)

The diff below is the whole source change, shown and not applied. It adds the trigger only; jobs,
budgets, timeouts, gates and thresholds are untouched, and the concurrency group already keys on the
ref so PR runs cancel superseded ones.

```diff
--- a/.github/workflows/verify.yml
+++ b/.github/workflows/verify.yml
@@
 on:
   workflow_dispatch:
+  pull_request:
```

Rollout, in order, each step dependent on the last:

1. Dispatch both jobs on current `main` and on a real PR branch until a Linux run has been watched
   passing at the current workflow shape, matching the file's own comment. Record each run id.
2. Apply the two-line diff in its own commit with its own evidence record (a dispatch run at the new
   head, then a pull request whose triggered run passes both jobs).
3. The maintainer marks **both** `verify` and `e2e` as required status checks in branch protection,
   by separate owner approval. Settings work, by the repo owner, with the watched-green records in
   hand; neither job is optional in the enforced state.
4. After a few enforced PRs, the recorded baseline table gains the first enforced-gate row, and the
   README's "manual-dispatch only, not an enforced pull-request merge gate" paragraph changes to
   match reality. No badge is claimed before a green enforced run exists.

Rollback at any step is deliberate and owner-approved, never automatic and never a silent widening of
what merges unreviewed. Reverting the trigger commit returns the workflow to the exact
manual-dispatch gate, which stays in force throughout and remains the operative check between a
rollback and re-enforcement. Removing required-check entries is a separate owner-approved settings
decision, not a side effect of any source change, and is never taken to let a failing or unrun gate
merge. Nothing else depends on the trigger.

Guards that hold throughout: the budgets keep their current values — the temporary 7-minute
fast-command allowance and the 20-minute suite gate in `scripts/verify-summary.mjs`, the 60-second
per-test timeout in `scripts/verify-gates.mjs` — as do the e2e job limit, the 85%/92% coverage
floors, the quarantine and waiver ledgers, the visual baseline rule and the live-provider opt-in
switches. Moving to enforcement is a trigger and a settings change, not a rebalancing. No live
provider check ever enters the PR gate, and the Gitea declarations remain recorded as
readiness-only, with no runner registration claimed here.

## What this leaf does not claim

No workflow, runner, budget, threshold, branch protection or repository setting was changed. No test
was added. No install, build, broad test run or live provider call was made while writing it; the
base was read at `c6a796a1f95e82d79511b481cfed10957493f78e` (tree
`cf20c99a4b18b3d5b950764d945f62e4047088e6`) in an isolated worktree. No physical Gitea runner is
verified from source today; runner registration (T021), the ChatGPT-plan manual pass (the open half
of T025), signing and notarisation (D-115) and release-day execution itself all remain open items
owned elsewhere.
