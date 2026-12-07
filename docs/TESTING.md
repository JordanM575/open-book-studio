# Testing

Four layers, and each one catches what the others cannot.

| Layer | What it proves | Command | Cost |
| --- | --- | --- | --- |
| **Unit** | The library, the providers, the tools, the schema — in process, no app | `bun test` | seconds |
| **Coverage** | That the unit layer has not quietly thinned out | `bun run coverage` | seconds |
| **End to end** | The built app, a real browser, a separate process | `bun run e2e` | under a minute |
| **Live** | A real provider, a real key, a real cost | `bun run live:check` | a few cents |

A change is not done because the tests pass. It is done when `bun run verify` and `bun run e2e`
both pass, and — if it touches a provider — `bun run live:check` still does.

`bun run verify` is the fast command and it has teeth: the whole command must finish within
5 minutes and the suite gate within 20 minutes on the reference machine (spec 012 T029,
FR-024/FR-025), or the run fails even when every gate passed. The summary prints the budget
line every run, so a slowing suite shows up before it breaches.

Synthetic fixtures write through the process temporary directory. The verify runner gives the
test gate its own scratch directory under `~/.open-book-studio/verify-tmp` and removes it when
the run ends, so a quota-limited system `/tmp` cannot turn a sound many-file fixture into an
`EDQUOT`. This changes only where fixtures live: no assertion, timeout, quarantine entry or
runtime budget is widened, and a host that cannot create the scratch keeps its inherited
`TMPDIR` and reports the gate's real result.

The coverage gate runs the same unit suite underneath, so its synthetic fixtures need the same
care: `bun run coverage` gives the inner test run its own scratch directory under
`~/.open-book-studio/coverage-tmp` and removes it when the run ends. A host that cannot create
that directory keeps its inherited `TMPDIR` and reports the gate's real result. This changes where
fixtures are written only — no threshold, assertion or budget is widened.

The slow checks stay out of the fast command on purpose. Each is marked here with the
command that runs it: `bun run smoke` (hidden desktop smoke), `bun run smoke:web` (web
journey), `node scripts/browser-matrix.mjs` (multi-engine findings), `bun run a11y`
(accessibility scans), `bun run visual` (visual baselines), `node scripts/e2e.mjs` (the
all-up run), `bun run smoke:packaged` (packaged app), and `bun run release` (the release
gate). `bun run live:check` is further out still: opt-in, cheapest call, real cost.

### Temporary space for fixtures

Synthetic fixtures use `os.tmpdir()`, and some are large: the Markdown-folder capture policy
fixture serves its oversized chapter through the storage seam instead of writing ~25 MB to disk,
but the suite still creates thousands of small files and several multi-megabyte libraries per run.
On a host with a small `/tmp` quota those writes fail with `EDQUOT` and a gate reports a test
failure even though the product is unchanged. Point `TMPDIR` at an owned scratch directory with
room for the run, for example `TMPDIR=/path/to/owned-scratch bun run verify`, and use the same
setting for `bun run coverage`. An `EDQUOT` failure is an environment limit, not a passing gate
and not a waived test: re-run the unchanged command with a roomy `TMPDIR` and record the result
at the exact commit.

## Recorded baseline

Status reconciled November 7, 2026 against public `main` at
`55b55b8beae73e4a8f2d1f566c3ad33fccdc6b34`. These are recorded implementation runs, not tests
rerun by the documentation update. Counts describe their tested commits, not every later checkout.

| Commit / target | Recorded result | Evidence and limits |
| --- | --- | --- |
| `98571e5`, macOS, November 7 | `verify`: 2,280 pass, 0 fail; coverage passes; hidden smoke: 47/47 | Integrated main after PR #26 and the safety/smoke fixes; synthetic libraries and fake providers. |
| `98571e5`, Linux | Both `verify` and `e2e` succeeded in three consecutive runs | [42390238521](https://github.com/JordanM575/open-book-studio/actions/runs/42390238521), [42390615705](https://github.com/JordanM575/open-book-studio/actions/runs/42390615705), [42390940623](https://github.com/JordanM575/open-book-studio/actions/runs/42390940623); job conclusions, not the then-advisory overall result. |
| `55b55b8`, Linux | Both jobs succeeded after advisory e2e was removed in PR #29 | [42391731698](https://github.com/JordanM575/open-book-studio/actions/runs/42391731698); a failing e2e job now fails the workflow. macOS-only import/offline checks remain platform-specific. |

The workflow is manual-dispatch only, not an enforced PR merge gate. Passing runs do not prove every
flake is eliminated: the earlier welcome-screen failure was not reproduced; later card-loading races
were reproduced and fixed. Failure output now records the observed page state.

### Failure traces when a workflow gate fails

The Gitea workflows run each named gate through `scripts/ci-failure-traces.mjs gate <name> -- <command>`.
The wrapper keeps the command and its exit code, streams output through the shared redaction helper,
and writes a bounded log and exit marker. When any gate fails, an `if: failure()` step calls
`collect`, which copies the logs and the T027 screenshots, traces, console logs and fixtures into
`out/ci-failure-trace` with flat secret-free filenames, redacted text, per-file and total caps,
secret-shaped binaries withheld and a manifest of counts only; raw inputs are removed afterwards.
A second `if: failure()` step uploads that folder. A collection warning cannot mask the gate failure.
Verified locally at the T021 commit: `bun run verify` exit 0 with 5,592 pass / 0 fail / 1 skip,
`bun run coverage` exit 0 at 94.96% functions and 96.84% lines, 15 focused tests pass, and a rigged
failing gate returned its own exit code with the token redacted. **No Gitea runner is registered**,
so the hosted upload path has not been exercised and no passing badge is claimed; runner
registration remains external and T021 stays unchecked.

Spec 038's final automated-verification task T022 remains unchecked by author direction. Its
implementation is merged; live-provider, audible-playback, device and release acceptance are separate
evidence. The [submission packet](../hackathon/SUBMISSION.md#verification-evidence) keeps the older
event results without relabelling them as checks of this baseline.

## The unit layer

`bun test` runs unit and component tests across the workspaces (2,280 in the recorded baseline).
They cover the things that have a contract: the library service, the Markdown format, the conflict copies, the tool schemas,
the chunking rules, the schema migrations.

Two of them are worth knowing about because they guard decisions rather than functions:

- a book written **before** a setting existed still opens, so a new setting can never lock an author
  out of their own library;
- the committed sample library opens with the current schema, which is the same promise made with
  real data.

## The coverage ratchet

`bun run coverage` measures the unit layer and fails below a floor: **85% of functions, 92% of
lines**, as configured in `scripts/coverage-check.mjs`. The recorded baseline passes this gate;
read an exact run's report for measured percentages. The floor only moves up — a
change that raises coverage is expected to raise the floor in the same commit — and a change that
drops it below the floor has to say why.

Bun does not fail a run on coverage by itself, so the script reads the summary it prints. Coverage
is not a goal in itself; it is a way of noticing that a change removed more test than it added.

## The end-to-end layer

`bun run e2e` builds the desktop app, the web build and the toolkit, then runs twelve checks in
order:

| Check | What it drives |
| --- | --- |
| `smoke` | The built app through its own renderer: the preload bridge, the library, editing, autosave, undo, chapter moves, **a Word export with its illustration**, a Markdown export, a damaged chapter file (named in a notice, the rest still readable, both manuscript exports refused and earlier exports untouched), a rename and a delete. |
| `web` | The browser build over its own storage: create, save, reopen, conflict copies, a portable archive, reduced motion. |
| `audit` | The real window at 1440×900 for dead ends, missing controls, console errors, and the accessibility basics: every control named, big enough to hit, every image with an `alt`, one `h1`, and a keyboard that reaches something with a visible focus ring. |
| `phone` | The same walk at 390×844, because the phone layout is a surface people use and it has its own ways to strand someone. |
| `glasses` | The 600×600 page for Meta Ray-Ban Display, in a browser at that size: the book, the passage, no scrolling, the D-pad, a write that asks first, and — with a stub model context — the tools the page hands an assistant, and one of them called through the assistant's own path. |
| `ambient` | The ambient agent over the control plane, and the toolkit saying the same thing. |
| `toolkit` | The compiled `bookwriter` CLI and `bookwriter mcp` over stdio against the hidden app, checked on disk: a tool switched off in the Agent dialog is refused by `bookwriter call` and by MCP `tools/call`; a checked save changes the bytes, a stale one leaves a conflict copy and the newer text untouched; nothing writes without `--allow-writes`. It reports, without failing, that MCP `tools/list` and `bookwriter tools` still list a withdrawn tool, because neither names a book. |
| `agent` | One real agent turn through the built app, against a fake OpenAI-compatible server on loopback (`scripts/agent-check.mjs`, D-184). A Meta connection points at the fake; the turn reads the chapter, appends a sentence through a checked save and replies. The check reads the chapter, its version, the stored conversation with its tool parts and the usage line from disk, undoes the turn, and pauses an overwrite until it is approved. A background turn's model answer is then held until the window has closed; the turn finishes with no window open, and the window the dock's `activate` makes again opens on the book's workspace with the agent on that conversation, with a clean drift review and no review dialog (017 FR-012). It proves every provider request, the background turn's included, went to the fake, and that an observer inside the app saw no other outbound request from either window. The key is in no file of the run's profile or library and in no log line. |
| `plugins` | A folder of TypeScript tools, loaded by the built app, called, and a broken plugin that must not take the others with it. |
| `bridge` | The phone's half: a **separate process** speaking to the running app over the local network with the per-run token. |
| `offline` | The built app inside a macOS `sandbox-exec` profile that **denies every outbound connection, loopback included**: a new book and chapter, autosaved typing, a Story Bible edit, a TXT import, and Word, Markdown and archive exports, each read back from disk. The app's own processes must get a permission error when they try to connect out, before and after the journey, or the check fails. macOS only; elsewhere `e2e` reports it skipped. |
| `instance` | **A second copy of the built app on the same throwaway profile** as a hidden first copy, with the same environment. It must exit by itself within ten seconds and change nothing in the library, the profile or the control plane's locator. The first copy must show a notice that can be dismissed, keep its window hidden and keep saving, and, once its window is closed, create it again with the notice for the next refused copy. A copy on a different profile must still open. |

Run one, or a few:

```bash
bun run e2e smoke bridge
bun run e2e --no-build        # trust the current build
```

### A real turn without the keychain

The `agent` check starts the app with `STUDIO_TEST=1 STUDIO_TEST_MEMORY_VAULT=1`. An unpackaged run
with both flags keeps connections in memory only (D-184): nothing calls safeStorage and nothing is
written to disk. A packaged build, or a run without `STUDIO_TEST`, refuses the flag and logs one line.
A computer without protected storage still refuses to save a key. `apps/desktop/tests/memory-vault.test.ts`
proves each case with the shared Electron mock.

### Hidden checks without the keychain

The `smoke` run starts the app with `STUDIO_TEST=1 STUDIO_NO_KEYCHAIN=1` and an allowlisted
environment. An unpackaged run with both flags refuses protected storage without asking the
operating system (D-191), so the check never reaches the author's keychain; Settings shows storage
as unavailable and a save is refused, with nothing written. Either flag alone, or a packaged build,
keeps protected storage. `apps/desktop/tests/credential-isolation.test.ts` proves each case with the
shared Electron mock, and `apps/desktop/tests/headless-environment.test.ts` covers the allowlist.

The default desktop checks use the same allowlisted fixture launcher. The `agent` check
explicitly selects the in-memory vault for its loopback fixture. Other unpackaged desktop
checks select the test cipher that refuses protected storage. macOS Electron launches also
use Chromium's mock keychain. The web harness uses its own temporary browser profile.

A hidden window is never visible, so the studio treats every finished turn as one to notify about.
A hidden run now logs those notifications instead of posting them
(`apps/desktop/src/main/launch-mode.ts`). The check still turns desktop notifications off inside the
app before the first turn, and stops if it cannot.

### A forced legacy-import file for the hidden checks

The `smoke` run answers the legacy-import picker with `STUDIO_LEGACY_IMPORT_PATH` (D-213):
`scripts/smoke.mjs` writes a sparse oversized backup and a small valid one beside the throwaway
profile and points the child environment at the oversized file first; the hidden run refuses it
through the real Import control with the library tree unchanged, then reassigns to the small one
mid-run and imports it. The seam is test-only and unpackaged-only: an unpackaged run with
`STUDIO_TEST=1` opens the named file through the unchanged bounded read and importer with no
dialog, while a packaged build or a run without `STUDIO_TEST` opens the dialog and warns once,
naming the variable and never the path. Capture runs (`scripts/capture.mjs`) inherit the shell
environment with `STUDIO_TEST=1` on an unpackaged build, and `STUDIO_VISIBLE=1` manual test runs
do the same, so a set variable is honored there under the same gate; profiles there are throwaway
and the bounded read still applies.

### Why these are separate from the unit tests

They all need something a unit test cannot have: a real Electron window, a real Chromium at
600×600, a real second process on another address, or a real docx on disk. The export check
unzips the file it produced and looks for `word/media/`, because the thing that goes wrong is
never the writer's opinion of what it wrote.

## The live layer

### Opt-in live provider checks (spec 012, `LIVE_PROVIDER_TESTS=1`)

`bun run live:providers` (`scripts/live-provider-check.ts`) is a separate opt-in command: it runs
**only** when `LIVE_PROVIDER_TESTS=1`, and otherwise skips cleanly. Per configured model provider it
makes **one cheapest read-only call** (a keyed `GET` on the provider's catalogue/key endpoint; no
model is called, nothing is written to any provider, no paid fallback). A missing key is **skipped**,
not failed; `bun run keys:check` remains the separate no-spend status command. Keys are read from the
environment (a top-level `.env`, loaded by Bun, when present) and are never printed, logged, copied or
persisted. `LIVE_SPEND_CAP_CENTS` (default `5`, strict non-negative integer, fail-closed on malformed)
is a **hard stop**: a request that could exceed the cap, or whose cost cannot be bounded, is refused
before it is sent; spend stops before exceeding. Errors are classified **auth / quota / network /
provider**. On failure a redacted **T026 artifact** (provider, model, error class, latency, request
shape with `authorization` redacted, no secrets) is written to `LIVE_FAILURE_ARTIFACT_DIR`
(default `out/live-provider-check`). ChatGPT-plan access is a documented manual check (T025), not
automated. No live check runs in `bun run verify`; no `.env` ⇒ live checks skipped.

### Opt-in free-model validation (`bun run live:free`)

`scripts/live-free-model.ts` is a separate opt-in probe for the "prefer free models" rule. It runs
**only** with `LIVE_PROVIDER_TESTS=1` and a non-empty `OPENROUTER_API_KEY`, and makes exactly one
read-only call: `GET /api/v1/models`. The catalogue is parsed by `parseOpenRouterModels`; a model is
free only when its id ends in `:free` or both published prices are zero. An optional
`LIVE_FREE_MODEL_ID` names a preferred free model; unknown prices never qualify. Published
`x-ratelimit-*` and `retry-after` headers are read at runtime — a zero remaining budget or a
retry-after reports `blocked`, because free is not unlimited. No paid fallback exists.

There is deliberately **no inference call**: D-116 forbids treating inference as zero-cost, and this
tool proves availability and quota, not generation. The catalogue read uses `admitRequest(cap, 0)`
against `LIVE_SPEND_CAP_CENTS` before it starts. Only status, timing, model id, prices and quota are
reported; response bodies and the key are never printed. On failure it writes the same redacted T026
artifact under `LIVE_FAILURE_ARTIFACT_DIR`. The probe stays out of `bun run verify`.

### Release-day provider checklist

Run these by hand on release day, from the product checkout that has the top-level `.env`. Set the
opt-in switch and the hard cap explicitly; do not raise the cap to make a failed check pass.

1. `bun run keys:check` — status only, no spend, no key material printed.
2. `LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=5 bun run live:providers` — one read-only catalogue/key
   GET per configured provider. Confirm every line is `ok`, `blocked` or `skip` with a reason; a
   missing key is a skip, not a failure. The summary must show spend at or under the cap.
3. `LIVE_PROVIDER_TESTS=1 LIVE_SPEND_CAP_CENTS=5 bun run live:free` — one read-only catalogue GET,
   with `LIVE_FREE_MODEL_ID=vendor/model:free` when a specific free model is required. Free is not
   unlimited: a zero remaining quota or a `retry-after` reports `blocked`.
4. Inspect any redacted artifact under `LIVE_FAILURE_ARTIFACT_DIR` (default `out/live-provider-check`).
   It must name the provider, error class and request shape with authorization redacted, and contain
   no key, no prose and no manuscript text. Keep it as evidence, or record the reason it cannot be
   produced.
5. Record the results with the tested commit, target and cap. An auth rejection is an account fact:
   reconnect that provider and re-run, never switch to another provider automatically. A `blocked`
   quota result is not a code defect and is not a passing check.
6. `bun run live:check` is the separate in-app Meta/agent journey; it needs the OS keychain and a
   throwaway profile, and is not a substitute for steps 2–3.

ChatGPT-plan access (011's manual pass) is **not** part of this checklist and stays blocked on
D-102. Do not automate a browser sign-in or store a real account identifier. The checklist half of
T025 is recorded here; the ChatGPT half stays unchecked until a person performs it.

Dated run record, 2026-11-28 at `cba153f7` (Linux, top-level `.env` in the product checkout, keys
never printed): `live:providers` reported Meta accepted, OpenRouter auth-rejected, three providers
skipped for absent keys, 0c spent against a 5c cap, and wrote a redacted artifact with no
token pattern in it. Because OpenRouter was rejected, the provider matrix was **not** green; that
is an account fact to fix before release. `live:free` read 476 models / 13 free, reported the
catalogue quota headers as unknown, and selected `baidu/ernie-5.5-flash-preview:free` because the
requested `fish-audio/s2.1-pro-free:free` was not present in the live catalogue; no inference was
made and no key was printed.

Dated run record, 2026-11-29 at `f7112e89` (Linux, top-level `.env` in the product checkout, keys
never printed; opt-in `LIVE_PROVIDER_TESTS=1`, hard cap `LIVE_SPEND_CAP_CENTS=1`, throwaway artifact
directory outside the repository): `live:providers` reported the OpenRouter and Meta catalogues
reachable, three providers skipped for absent keys, 0c spent against the 1c cap and no failure
artifacts. The OpenRouter result is a public `/api/v1/models` read, so it proves connectivity,
**not** key validity; the key-info route is the separate save/re-test path. `live:free` read 475
models / 13 free, reported no rate-limit headers, selected the first free model, made no inference
and spent 0c. A second read-only probe naming `fish-audio/s2.1-pro-free:free` reported that model
absent from the catalogue, disclosed the first free model but refused to substitute it, and made no
model call. Neither run proves generation, browser, keychain, packaged or device acceptance, or a
green provider matrix.

`bun run live:check` runs **inside the app**, so it uses the key from the operating system's
keychain through the app's own vault. It copies the committed sample into a temporary folder, works
there, and deletes it, so the author's own book is never opened.

| Check | What it proves |
| --- | --- |
| The catalogue | Nine models, including the Contributor and Muse Image |
| A writing turn | The agent replied **and the file on disk changed** |
| Dictation | The check speaks a known phrase and scores the transcript against it — nine of nine words |
| Speaking | Real audio, measured, not just bytes |
| Muse Image | A real PNG at 1024×1024 |

A `blocked` result is an account fact, not a defect. The distinction is deliberate: only one of the
two is the studio's problem.

**The trap.** A coding agent's shell can install a `fetch` shim through `NODE_OPTIONS`, routing
outbound requests through a proxy that authorises only the agent. Every check script spawns the app
with `{ ...process.env }`, so the app inherits it, and every provider request comes back as
`{"error":"unauthorized"}` — an error indistinguishable from a bad key. The scripts clear
`NODE_OPTIONS` and the `HEADROOM_*` variables first. A check must measure the product, not the
agent's proxy.

## Focus and performance baselines

Recorded 2026-11-28 at `cba153f7`, Linux, after `bun run build:web`:

- `bun run a11y` passes all 32 axe scans and reports `editor reached in 27, composer reached in 27, trap none`. The editor's tab budget is 30 (previously 20, set in the initial gate commit); all 27 preceding stops are named controls in the chapter rail, toolbar, planning panel and title field. The composer budget is unchanged at 40. `reachFrom` and `focusTrapped` in `scripts/accessibility-gate.mjs` are pure and unit-tested; a repeated tail of ten stops still fails as a trap, and an unreachable editor still fails.
- `bun run perf` passes within SC-009: bundle 1,954,398 bytes (gzip 560,867), open 47.64 ms, switch 0.62 ms, save 26.50 ms, welcome 184.13 ms on a 120-chapter, 249,960-word synthetic book. The baseline in `scripts/perf-baseline.json` had not moved since the initial gate commit while the shipped feature set grew; it was rewritten with the explicit `--update-baseline` command and the diff reviewed here. The gate still fails bundle above 1.20× and open at 2× the recorded reference; a later regression is measured against this reference, not against the older one.

These are gate repairs, not new product acceptance: neither run proves live provider, device or release readiness, and 039 T019 stays unchecked for its connected-journey and semantic-usefulness parts.

## Coverage limits

The floor is a ratchet, not a ceiling. An aggregate pass does not prove every interface path. Use
the exact run's coverage report for per-file percentages; the earlier 86.0/93.0 totals and list of
files below 70% are historical, not a measurement of the November 7 tree. Important boundary checks
include:

- `packages/app/src/components/ManuscriptEditor.tsx` — the editor's formatting and paste paths.
  History, debounce and save are covered; the rest needs a real contenteditable.
- `packages/app/src/components/VoiceButton.tsx` — it records through the microphone, which the test
  DOM does not provide.

The real-app smoke complements component coverage; neither proves microphone or speaker hardware.

## What is not covered

- **The film.** Capturing it is a person at a screen, and no test makes that true.
- **A real phone.** The bridge's Mac half is proven from another process; the app on the phone is
  not written.
- **The glasses themselves.** The page is proven at 600×600 in a browser and cannot be proven on
  the hardware from here.
- **The microphone permission prompt, the 401 path, a notification with the window closed.** These
  need a person and a signed build; the task ledgers record them as outstanding rather than
  pretending otherwise.
- **Audio output through a speaker.** The pipeline is proven to produce real audio; whether a
  speaker plays it is not something a check can hear.
- **A second copy of the studio, seen on screen (002 FR-069).** `bun run e2e instance` proves the
  refusal, the untouched files and the notice in hidden runs, including a window created again after
  it was closed. It cannot show that a visible window comes to the front and takes focus, or that
  macOS itself keeps the studio running with no window, because a visible run would take over the
  screen. `tests/requirement-map.md` lists what stays unproven.
- **Platform completeness.** Linux has the passing job evidence above, with macOS-only journeys
  skipped explicitly. This is not Windows installer, Linux installer or real-device release evidence.
