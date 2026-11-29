# Concurrent feature delivery

**Updated:** November 9, 2026. **Goal:** finish every retained planned feature, with continuous
independent verification. Current accepted source: public `main` at `c603095` (PR #63).
The original `55b55b8` baseline and [PR #30](https://github.com/JordanM575/open-book-studio/pull/30)
remain historical. The [dated forecast](DELIVERY-FORECAST.md) records the next dependency slices.

**Delegated authority, November 7:** the author authorized autonomous feature completion and approved
the coordinator's recommendations: make an evidenced recommendation, record the decision and proceed
without routine approval questions. This includes integrating and merging reviewed feature PRs after
their required checks. It does not turn unfinished research into evidence or override existing
data-protection, spending, credential or release-access restrictions.

**Decision progress:** D-163–D-168 / ADR 0017 now select the planning/organization contracts.
D-193 / ADR 0018 selects the initial scoped-review, exact-citation, reader-profile and overflow
contracts. D-194–D-200 / ADRs 0019–0021 now select bounded full-book workflows, checked conversations,
two explicit cost modes, inline editorial review, recoverable saved reviews and hands-free sessions.
Detailed workflow/review wire schemas precede writers. Broader media/platform decisions remain
individual work; the completed research packets are reused rather than commissioned again.

**Delivered foundations:** saved history/restore leaves, worldbuilding/goal integration, pure
workflow graph/admission, checked v1 threads, inline editor/evidence, voice transport, saved-review
records/controls, the campaign planner, synthetic hands-free Discuss controls, manual planning,
checked workflow storage and repetition findings are merged through PRs #32–#47. First-parent order
places #46/#47 before #42, then #44/#43/#45. The [foundation register](FOUNDATION-EVIDENCE.md)
records exact heads, merge IDs and public acceptance attribution: #43/#45 have final-head independent
acceptance receipts; #44's public final-head automated review is separate and no equivalent independent
receipt was located. This does not prove no review occurred. The Markdown folder chain (contract,
pure planner, host policy, publication service and mounted journey) is merged and usable on desktop
through PR #54. The campaign-continuation seams (codec, compatible replan, checked storage,
group/archive, fixed-history group move, pure check-in contract, host check-in channel, presenter
surface and journey measurement) are merged through PR #63. No real coordinator session exists yet,
so the check-in channel and presenter refuse truthfully until one does. History host mounting, built-adapter
planning, packaged/native review and connected workflow journeys remain. Checks stay at their named
heads and are never added together as a product total.

This execution plan builds on the 25-lane [product DAG](PRODUCT-COMPLETION.md) and
[spec ownership map](SPEC-DAG.md). Its machine-readable work packages are in
[concurrent-delivery.json](concurrent-delivery.json). Work-package arrows order contract delivery;
an open decision listed on a node still gates its dependent implementation even after predecessors
finish. Research can proceed while those decisions are open.

## Capacity and ownership

- **Up to five concurrent children**, plus the separate coordinator, per the author's direction.
  The original six-agent dispatch below is historical. Current packages cover workflow storage/host integration, manual planning,
  review/continuation, production voice qualification and independent documentation review, described in
  [Expanded authoring requirements](EXPANDED-AUTHORING-REQUIREMENTS.md). The JSON `currentWave`
  owns the current queue; `firstWave` preserves the initial dispatch.
  The coordinator owns the queue, integration and public completion records. Freed slots take the
  next ready package; five is a concurrency limit, not five permanent assignments.
- **Every new child requests provider `opencode`, model `openai/gpt-6.1-terra`, variant `max`.**
  These are requested settings, not a measurement of effective inference effort. The author's
  latest correction supersedes historical model choices.
  This includes fresh review. No silent model/effort substitution. The remaining monthly allowance is a
  capacity note, not a measured token balance or permission for paid application-provider calls.
- **Isolated checkouts for builders.** Each starts from an identified accepted commit and verifies
  ancestry. Prefer available Linux capacity for new independent work while preserving existing
  candidates and active owners. A failed provider launch supplies no review evidence. Research/review
  agents have read-only source ownership and return reports to the coordinator.
- **One integration gate at a time.** Focused tests can run concurrently in isolated trees; full
  application suites and shared fixture infrastructure have one named owner. Keep real profiles,
  credentials and manuscripts outside every test.
- **Shared seams are scheduled explicitly:** `ipc.ts`, preload/API contracts, `schema.ts`,
  `WorkspaceView.tsx`, the central Library service and `docs/FORMAT.md` need a named owner or a queued
  integration patch. No child edits another child's worktree or the coordinator's files.

## Execution DAG

```mermaid
flowchart TD
  W00[Public baseline and ownership] --> W01[Files and history core]
  W01 --> W02[History UI, restore and undo]
  W00 --> W03[Discuss, Edit and guidance]
  W03 --> W04[Plans and lifecycle]
  W00 --> W05[Export safety and visible failures]
  W05 --> W06[Folder export and publishing checks]
  W00 --> W07[Planning and organization decisions]
  W07 --> W08[Planning records, collections and notes]
  W01 --> W08
  W00 --> W09[Review, routing and media decisions]
  W09 --> W10[Reviews and task routing]
  W03 --> W10
  W09 --> W11[Covers and audiobooks]
  W05 --> W11
  W01 --> W11
  W00 --> W12[Platform and lifecycle decisions]
  W12 --> W13[Browser, mobile and companion]
  W01 --> W13
  W03 --> W14[Models, voice and toolkit parity]
  W00 --> W15[Independent audit and regressions]
  W12 --> W16[Desktop lifecycle and release evidence]
  W15 --> W16
  W05 --> W17[Guides, samples and film evidence]
  W03 --> W17
  W14 --> W17
  W05 --> W18[Desktop sign-off: L23]
  W14 --> W18
  W15 --> W18
  W16 --> W18
  W17 --> W18
  W02 --> W99[All retained roadmap work: L24]
  W04 --> W99
  W06 --> W99
  W08 --> W99
  W10 --> W99
  W11 --> W99
  W13 --> W99
  W18 --> W99
```

Independent auditing continues on completed candidates; W15 is its initial baseline pass, not a
one-time waiver for later commits. W18 covers the supported desktop matrix. New optional features
receive candidate-specific acceptance when delivered; Android, glasses and audiobook completion
belong to W99 rather than blocking the earlier desktop milestone.

## First wave — historical dispatch

| Slot / package | Bounded output | Owned surfaces and handoff |
| --- | --- | --- |
| Builder 1 · W01 | 032 detailed format/schema and saved-only history core under accepted D-175/D-176; capture/list/read/compare with identity/integrity and archive/trash tests | New core history modules/tests, minimal Library hooks and history-only format/ADR additions. No history UI/IPC yet; restore/undo is W02. Preserve every existing writer safeguard. |
| Builder 2 · W03 | 031 Discuss/Edit enforcement and composer together; wire existing book/one-turn guidance without changing authority | Agent runtime/tool-set, agent contracts, ChatPanel and focused tests. Reuse existing mode fields. No new plan engine, scheduler, live steering or duplicate model chooser. Delivery retains matching demo/runbook condition. |
| Builder 3 · W05 | Reproduce and close current 035 T016/T017 export failure/status gaps across existing formats | Export helpers, FormatDialog/export controls and dedicated tests. First verify whether old header-save/cleanup/image-warning gaps still reproduce. Do not assume T014's folder-packaging policy is accepted. |
| Research 1 · W07 | Decision-ready 030/033 packet: current premises, alternatives, recommendation and failure/acceptance matrix | Read-only source; report only. D-163–D-168 are not accepted by this assignment. Account for D-190 rather than relying on superseded schema assumptions. |
| Research 2 · W09 | Ordered 034/036/037/039/041/042 decision packet, beginning with foreground review scope/citations and media storage/authorization | Read-only source; report only. Identify minimum independent deliverables and precise blocking decisions; preserve U-039-04, unknown-cost semantics and no silent consent. |
| Auditor · W15 | Independently review the DAG/ownership and current file/agent/export contracts; report actionable gaps and candidate test requirements | Read-only source and isolated synthetic verification. Separate known historical findings from reproduced current ones; never claim a clean candidate not actually inspected. |

**W12 is delivered and read**, covering model/browser access, sync trust and placeholders,
Android storage/credentials, iOS/companion capability and D-115/D-172–D-174. Its remaining individual
decisions are coordinator work; no duplicate research assignment is needed.

## Current bounded implementation queue

| Package | Next acceptance slice | Exclusive ownership |
| --- | --- | --- |
| W04 | Host permission, durable admission and publisher seams over merged #43 storage | Explicit host/shared Library integration owner; preserve pending receipts, active baselines and legitimate predecessors |
| W08 | Built-adapter recovery and remaining manual planning over merged #44 corrections | Manual planning components/tests and explicit shared integration owner; built/native acceptance remains separate |
| W10 | Packaged/native and inline/retained repetition acceptance; separately, coordinator execution over the merged continuation seams | Non-overlapping review seams; continuation contract, codec, storage and check-in seams are merged. Coordinator execution remains. Pure authoring contracts for a check-in word target and versioned cadence now exist; the leaf emits no `targetWords` and host supply stays withheld until adoption is countable from recorded receipts/provenance. A campaign stage kind is refused as an authoring role and is not mapped onto one. |
| W14 | Qualify a production capture/IPC owner after merged synthetic controls and cancellable transport | Host permission, capture lifetime, actual dispatch and accounting; native/audio checks remain separately gated |
| W15 | Fresh-context documentation review, truthful requirement status and next-slice DAG | Read-only stage reviewers; coordinator owns document corrections and traceability |

The coordinator owns small review corrections, policy/docs, integration and the sole broad-gate slot.
Every shared Library/API/Workspace writer needs a fresh explicit assignment; old wave ownership is
not a standing grant. History mounting, remaining library features, exports, media and platform work
remain in the [forecast](DELIVERY-FORECAST.md) and may start when their exact prerequisites are ready.
Candidates receive fresh independent reviews before composition/exposure; leaf acceptance alone is
not a connected author journey. [Retained follow-through](RETAINED-DELIVERY.md) preserves the original
scope that smaller first slices leave open.

## Whole-roadmap coverage and next slices

| Stream | Completion lanes | Sequence after the initial work |
| --- | --- | --- |
| S0 · Coordinator | L00, L23, L24 | Reconcile packets and decisions, schedule shared contracts, integrate/review, exact-candidate acceptance. Every retained lane must reach L24. |
| S1 · Files/history | L02, L07 | Saved-only history → UI → safety-copy/prepared-intent restore → checked undo → interrupted recovery; adapter fault/concurrency and sync-safe behavior throughout. |
| S2 · Agent | L05 | Discuss/Edit/guidance → explicit plans → pause/new-turn continuation/cancel/restart → separately accepted 037 autonomy contracts and implementation. Existing one-turn background opt-in remains distinct. |
| S3 · Export/publication | L04, L11 | Existing export safety → merged Markdown folder export → remaining import/output conformance → templates/physical layout and named publishing rules only with accepted measurable contracts. |
| S4 · Planning/library | L04, L06, L07 | Accepted planning files/revisions/bounds → manual world/series records → accepted collections/goals/notes and exact stale anchors → scoped context/generation after authority is defined. |
| S5 · Review/routing/media | L05, L08, L09, L10, L13, L14 | Deterministic report completion → selected-source foreground review → structured readers/rereads/continuity; advisory routing → accepted selection/dispatch; front covers → measured wraps; stock narrator → durable chapters → recovery/package → reviewed character casting. Split independent accepted leaf modules across free slots. |
| S6 · Providers/platforms | L03, L12, L15, L16–L20 | Provider/auth/catalog/usage gaps, 038 acceptance and toolkit parity; browser storage/capability → native storage/editor → credentials/voice → device/companion conformance → lifecycle/release evidence. Each platform needs its own proof. |
| S7 · Verification/guides | L01, L21, L22 | Review each changed candidate, adversarial/failure regressions, accessibility/performance/security, guides/samples and exact-artifact film evidence. Keep implementation, automated, live, device and release status distinct. |

The canonical DAG now includes **L06 → L24** explicitly: the author's all-features goal includes
Story Bible/series extensions even if neither optional review nor casting consumes those records.
This repairs a completion-coverage omission; it accepts no storage or generation design. Other
claim-scoped edges retain the explanations in `SPEC-DAG.md`.

## Decision and integration protocol

1. A research report names the current source premise, alternatives, recommendation, exact affected
   tasks, and evidence that would validate or reject it. The coordinator keeps raw reports and
   contested findings before synthesis. Under delegated authority, the coordinator selects the
   supported recommendation, records its alternatives/rationale and accepted scope in the decision
   register, then starts dependent work. Do not mass-accept stale recommendations. Storage, retention,
   permissions and lifecycle choices still need their specific evidence and format/ADR changes.
2. For each builder, record work-package ID, base commit, branch/worktree, owned files, prerequisite
   decisions and one acceptance slice before dispatch. Complete leaf modules first; queue shared
   seam changes for integration rather than running competing writers.
3. A handoff includes commits/diff, behavior delivered, focused checks with actual results, remaining
   gaps, and public-safe documentation. No silent reset, rebase, force-push, baseline weakening or
   overwrite of another candidate. Keep changelog and normative format aligned with code.
4. Review on the exact candidate with a fresh agent using the same requested model/effort; fix small
   findings directly, then recheck affected behavior. Use source/contract tests plus hidden synthetic
   app checks appropriate to the change. Run required typecheck/verify/coverage and affected e2e on
   integrated candidates; add platform/live evidence only with its actual access and authorization.
5. Open/link reviewable PRs and preserve every layer of a stack. The November 7 delegated authority
   covers merging reviewed feature/documentation PRs after their required checks; record that basis
   and exact candidate evidence. Signing and release publication retain their separate restrictions. PR
   check/review waiting is event-driven, not a scheduled polling loop.

## Continuation loop

A single **30-minute** fallback continuation runs in the existing conversation while T3 is
available. Child-completion notifications remain the primary wake-up. The older cutoff-bound loops
stay disabled; their obsolete instructions and model choices do not govern this campaign.

At each execution, read the latest coordination records and current public branch, consume delivered
results once, preserve partial work, and advance or dispatch only unowned ready packages. Prioritize
reproduced data-loss bugs, completing in-flight slices, accepted-decision work, then new packets.
Maintain at most five active children and one integrated full-suite owner. A task awaiting external
access, provider quota or hardware availability parks only its dependent work. Routine design
decisions are researched and resolved under delegated authority rather than parked for questions.

Do not poll running children or use the schedule to poll PR checks. Disable the sole fallback
**immediately** on completion or author cancellation, or when only event- or author-gated work remains
and there is no independent authorized work. Active children alone do not justify an idle fallback.
Use the PR watch mechanism for check/review waits and report specific external blockers once.
Routine decision questions are not a no-progress condition: make an evidenced recommendation,
record it and proceed. There is no inherited
November 5/7 deadline; any new deadline must come from the author. Quota/rate-limit errors stop the
affected dispatch rather than triggering a retry storm or model switch.

The loop operates on synthetic books only. Existing restrictions on the root `json` entry, real
libraries, paid app-provider calls, film uploads, signing and distribution remain. This development
schedule is not authorization for the product itself to gain autonomous background authority.

## Validation

`python3 scripts/validate-completion-specs.py` checks both DAGs, Markdown/JSON edge agreement,
work-package/stream references, coverage of all 25 completion lanes, and unconditional coverage of
the all-roadmap milestone. `workLanes` ties each package to its stream's lane scope; every advertised
stream lane needs assigned work. These are scope references, not proof of disjoint file writes:
the coordinator's exact-file dispatch ledger still governs shared seams. These structural checks do not establish implementation or release
acceptance; the work-package gates and exact-candidate evidence remain required.
For the 039–042 family listed in `newSpecs`, the exact status token is Draft / Planned, In progress
or Implemented, optionally followed by ` — ` and a description. The owning spec must explicitly
move to In progress before checking implemented tasks. The validator rejects completed tasks in
a wholly planned new spec; older specs need task-aware review because decision tasks can be complete.
New-spec
ownership is permanent provenance, not a rule that these features must remain unbuilt forever.
