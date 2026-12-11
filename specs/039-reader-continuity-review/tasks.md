# Tasks: structured reader and continuity review

D-193 and D-197–D-199 are accepted. T003's disclosed volatile selected-source prepare/start,
T004's schema, quotation and citation-navigation work, T005's volatile profile attribution and
explicit rerun comparison and T008's read-only enforcement proof are delivered at the source/test
level. T009 records the unpackaged macOS desktop and built-web verification. T006 and T010–T019
remain open. T010 retains the independent correction gate. The policy amendment completed T007.
T001 was reconciled and recorded 2026-11-20.

- [x] T001 Reconcile 034/037 contracts, existing evidence and exact owned modules; record acceptance scope.
  Completed 2026-11-20 on `feat-routing-handoff-docs` (HEAD `f4c8caa`; 034/037/039 content verified
  identical to `origin/main` before editing). Reconciliation audit:
  `/mnt/projects/evidence/ai-book-studio-product-completion/full-delivery-2026-11-07/reader-review-t001-reconciliation.md`
  (2026-11-20, read-only; not re-verified by this task). Acceptance scope adopted from its §4:
  (4.1) reconciliation delivered documentation-only — the 034/039 shared-`review/` ownership record
  lives in `packages/core/src/review/SCOPED-CONTRACTS.md` (034 owns `index.ts`/`repetition.ts`; 039
  owns the scoped-contract leaves; 037 owns no module there); the 037 plan "Shape" section carries a
  dated pointer to the merged standalone transport (`apps/desktop/src/main/review/transport.ts`,
  `tools: {}`) instead of a foreground turn in `agent/runtime.ts`; 034 spec M-4 lines corrected
  (repetition-v1 shipped, T008); 039 spec U-039-01/02 rows, the Open-decisions preface and the plan's
  Verification section and delivery checkpoints corrected to the merged reality. (4.2) The evidence
  ledger is recorded as reported, not re-run: builder/coordinator-reported counts; no live-provider,
  built-app, packaged-app, device or semantic-quality evidence for any task; 034 smoke 29/29 with
  T016 open; 037 Phase 1 unbuilt and Phases 3–12 open (T018/T019/T021/T022/T023/T025/T032/T033
  partials); 039 T002–T005/T007/T008 done, mounted journey not independently accepted (T009 target).
  (4.3) Exclusions honoured: no product or test source changed; no edits to
  `packages/core/src/library/service.ts` or `packages/core/src/workflow/record-store.ts`; no new
  claims, evidence, smoke runs, provider calls or task boxes flipped; 038 T022 untouched; 034 and
  037 task files untouched; T006/T009–T019 remain unchecked. Residuals recorded, not resolved:
  M-2 (dead `guided-review` kind), M-6 (continuation-checkin ownership assumption: 039-owned
  channel/panel, 037-owned cadence primitives), M-7 (consent-wording gaps), M-8 (schema-version
  families, schema-1 vs schema-2 `review-campaign` path collision risk), M-9 (IPC inventory drift),
  M-10 (duplicated record-store patterns). Audit open questions 1–8 are recorded as written; where the
  audit named a smallest-safe default (M-6 ownership assumption; SCOPED-CONTRACTS.md as the ownership
  home per open question 5; the 037 Shape annotation per open question 6), that default was applied
  and is labelled as such; nothing else was resolved. T001 closes on documentation alone; no product
  or test file changed.
- [x] T002 Apply accepted D-193 / ADR 0018 for U-039-01/02; define and test finding, profile/version and run contracts. W10: new `review/profiles.ts`, `wire-schema.ts`, `findings.ts` and `scoped-readers.test.ts`; pure, volatile contracts only.
- [x] T003 Apply accepted U-039-04 / D-193 bounds; build disclosed selected-source snapshots, pre-start known/unknown price and data-use/training terms, mandatory 011/022 consent gates, and provider-named start with zero-send cancel/missing-consent tests.
  Completed 2026-11-20: one bounded `readerReview:request` surface (support, prepare, start, stop, cancelPrepare), exact saved version/SHA-256/UTF-16 snapshots, the 4-book/64-item/65,536-source/131,072-combined/262,144-request/262,144-output bounds, known or unknown price with no dollar-cap claim, provider-published data-use/training terms, the 011 plan/connection gate, 022 default-off book consent, provider-named single-use Start, zero-send cancel and one transport call with no retry. Focused nine-file suite 149 pass, core review 383 pass, saved-review 26 pass; node typecheck clean, web only the pre-existing `WorkspaceView` union diagnostic. Independent exact-head review ACCEPT and merge `03622b6`. Remaining non-blocking follow-ups: the AI SDK transport drops `responseContract` and the empty tools list, there is no standalone cancel-preparation control, and staleness is enforced at Start. Opening focus and AI SDK error normalization are now fixed. T004–T006, T008–T009 and T010–T019 remain open.
- [x] T004 Add schema and quotation validation, citation navigation and stale/unavailable states.
  Completed 2026-11-20: the reader-review request now carries the requested findings schema and sends
  `tools: []` on the wire and `tools: {}` at one `generateText` call with no retry, repair or second
  completion; provider output is parsed once and validated against the strict schemas at the 262,144
  UTF-8 byte bound; citations keep exact UTF-16 spans, literal quote equality, saved version and
  raw-file SHA-256, with invalid citations withheld and counted. An explicit Check current sources
  action performs one read-only comparison, Show exact passage re-reads and selects the exact current
  span through the existing editor seam, and stale/unavailable sources keep the historical quote while
  losing navigation. Focused seven-file 179 pass, core review 396 pass, review-ipc 5 pass, saved-review
  22 pass; node typecheck clean, web only the known pre-existing `WorkspaceView` diagnostic.
  Independent exact-head review ACCEPT and merge `7ef30b5`. Non-blocking residuals: the mounted
  `WorkspaceView` keyboard journey remains T009, provider-failure/overflow hash assertions are partial,
  source-check map completeness, and task-note wording. T001, T005–T006, T008–T009 and T010–T019
  remain open.
- [x] T005 Add volatile profile attribution and explicit rerun comparison without replacing prior results.
  Completed 2026-11-20: merged in PR #119 at `9f78a10b22fd8908e21178677fa2b2223b9154d7`; the build was
  ACCEPTed at `2ab19d3783c69b83ed9640d60ab1586045676dca` and the merge `c1b1582` (`c1b1582666f59f6a1b5bd5d44d0ee76efbae5b7e`)
  was ACCEPTed. Volatile per-run profile/provider/model/connection attribution, an append-only
  volatile attempt history capped at 8 with no eviction, and an explicit rerun comparison of the
  latest two completed runs (classified source/profile/destination/request/multiple-changes/
  identical/not-comparable, exact returned-finding counts, model-variation labeling; no score, rank
  or improvement claim). After the merge conflict resolution the merged reader-review suites were
  re-run green: 15/15 journey, 131/131 reader-review+host+ipc+saved-review, 48/48 scoped-readers and
  486/486 core review; the journey sentinel expectation is now `["synthetic-sentinel.json"]`.
  Reviewer re-verification was static (no install permitted); the counts above are builder/
  coordinator-reported, not re-run by the reviewers. Non-blocking notes: (1) §7.4 "no focusable
  elements" vs the §7.2-mandated native `<details>` disclosure — the comparison region keeps exactly
  one focusable element (the "Counts by category" summary); the design memo wording should be
  reconciled there, no code change required; (2) the per-attempt "Exact attribution" disclosure adds
  further focus stops beyond that summary; (3) the legacy saved-review path gains the same
  "Exact attribution" disclosure (additive only; saved-review tests unaffected; "renders exactly as
  before" is not literally true); (4) the CHANGELOG rerun-comparison line wording ("T008–T009
  remain open") was stale and is corrected in this record; (5) the builder-reported scoped-readers
  double-run anomaly was judged consistent with a runner artifact, could not be reproduced and is
  not a defect in the commit. No live-provider, built-app, packaged-app or device evidence is
  claimed; those stay with T009. T001, T006, T009 and T010–T019 remain open.
- [ ] T006 Add explicit multi-book manuscript scope and, only after 030 contracts, optional planning sources.
  Partial evidence (pure core slice): `packages/core/src/review/selection.ts` now exports
  `multiBookReaderSelectionRequestSchema` and `captureMultiBookReaderSelection`, which resolve
  explicitly named saved chapters across 1–4 already-read `BookDetail`s with namespaced
  `chapter:<bookId>:<chapterId>` sourceIds, whole-request refusals (`duplicate-selected-book`,
  `missing-selected-book` and `ambiguous-selected-book`, the existing per-chapter codes, and
  `source-item-limit` on the cross-book merged-segment total, first violation in that order),
  and unrequested supplied details ignored; the single-book capture and its
  `chapter:<chapterId>` sourceIds are unchanged. `packages/core/tests/review/
  multi-book-selection.test.ts` pins same-chapter-id composition, single-book segment parity,
  envelope admission, every refusal, precedence, the ignore rule and request order. Reader-api,
  desktop, IPC and UI wiring plus the 030-gated planning sources remain open, so this task
  stays unchecked.
  Partial evidence (seam slice, no UI): `packages/core/src/review/reader-api.ts` adds the
  `prepareMultiBook` operation (strict schema reusing the pure multi-book selection shape and the
  single-book scalar bounds, service/API/handler/client/unsupported entries) on the existing
  `readerReview:request` channel with no call-site mounted; `apps/desktop/src/main/review/
  service.ts` prepares one review spanning 1–4 explicitly named books (single shared destination
  with `no-model`/`invalid-selection` refusals, per-book conjunctive consent with Start only when
  every book consent-satisfies, shared-fact equality, one provider list/catalogue fetch, the
  unchanged pending-registration re-check) and re-checks every book at start (destination
  re-enforcement, re-capture, missing-connection short-circuit, rule-4 host mapping, the unchanged
  start gate and consume-once transport). `reader-api.test.ts` pins handler/client/unsupported
  behavior, `review-service-multibook.test.ts` pins the acceptance cases, and the IPC, host,
  journey and boundary suites gain the sixth operation mechanically. UI wiring plus the 030-gated
  planning sources remain open, so this task stays unchecked.
- [x] T007 Resolve U-039-03 / D-171 applicability; accepted November 7 as D-199 / ADR 0020, with
  explicit-save/recovery plan below. No storage implementation is claimed by this task.
- [x] T008 Prove read-only enforcement, injection resistance, overflow, stop, failure and no automatic retries with mocked transports and file hashes.
  Completed 2026-11-20: test-only proof of read-only enforcement merged in PR #116 at `8d71814`
  (review ACCEPT at exact head `9c526879c5ffa1321e958789952163023a609720`). Three new files
  (`packages/core/tests/review/injection.test.ts`,
  `apps/desktop/tests/review-readonly-boundary.test.ts`,
  `apps/desktop/tests/support/tree-fingerprint.ts`), eight extended suites and the one merge-time
  CHANGELOG entry; no product source, spec, task or dependency change. Reviewer re-run: 320/320
  across the nine memo files, 465/465 core review sweep, 46/46 boundary suite; node/web typecheck
  only the known pre-existing `WorkspaceView` diagnostic. Whole-tree SHA-256 fingerprints back
  prepare/start/stop/cancel and every failure row; the injection corpus pins the trusted system
  message byte-for-byte and the boundary scan enumerates the review data-plane files explicitly
  rather than globbing them, so a future reader-path module could escape the scan until the list is
  updated. One journey assertion was re-scoped (re-anchored to a fingerprint taken after the
  deliberate write-and-restore, with whole-tree assertions added earlier in the same test); no
  pre-existing assertion was weakened. T004's provider-failure/overflow hash-assertion residual is
  partially covered by the whole-tree service-level assertions here. The post-validation stop
  window is covered by the transport-injected deterministic test rather than a product hook. No
  live-provider, built-app, packaged-app or device evidence is claimed; those stay with T009.
  T001, T005–T006, T009 and T010–T019 remain open.
- [x] T009 Verify built-app keyboard/theme/reduced-motion/reduced-transparency/unsupported-host journeys; run exact-head tests/typecheck/smoke and record limitations in the index/changelog.
  Completed 2026-11-25 on `e796143`, whose tree merged in
  [PR #127](https://github.com/JordanM575/open-book-studio/pull/127).
  Linux passed all eight verification stages, including typechecks and both builds, with 5,489
  tests passing and one skipped. Coverage passed at 94.90% functions and 96.88% lines.
  The unpackaged macOS arm64 build passed default E2E 12/12, official smoke 52/52 and
  six opt-in Reader Review scenarios on matching artifacts. The desktop cases checked keyboard
  focus and exact saved passage selection, light and dark appearance, reduced motion and
  reduced transparency independently, both zero-send Start refusals, Stop with a late response,
  and attributed revisions with stale navigation refused. The built-web fixture in Electron
  verified unsupported-host refusal at welcome and in the workspace without reader side effects.
  Each reader case used synthetic fixtures and verified library custody. The default web harness
  left an empty diagnostics directory. A separate cleanup removed it, and a follow-up census
  confirmed clean state before the targeted run. Final teardown passed.
  This evidence covers the named unpackaged Mac desktop and built-web fixture. Packaged, other
  native host and live-provider claims require their own receipts.

## Inline, retained and whole-book follow-through — ADR 0020

- [x] T010 Correct and independently re-review the existing scoped core/UI boundary findings before integration.
  - Coordinator correction covers registered-envelope evidence, plain/lossless input and canonical
    data, strict current facts, malformed-Unicode overflow, sparse terms, malformed callback reasons
    and same-view cancellation ownership. Focused regression files accompany the change; fresh
    independent exact-head review and mounted/runtime gates remain required.
  Completed 2026-12-07: two consecutive independent clean reviews of the scoped core/UI boundary at
  `3e40485cfd6d06908a042d22f5c286aa93f9690c` accepted the correction (308 focused tests green);
  full verify+coverage ran on the identical tree. Close-out slice: a nullish or otherwise
  non-literal `onStop` outcome in `ReaderReviewPanel` no longer maps to the success copy via a
  request-based fallback; it fails closed to the existing unconfirmed copy, consistent with
  unknown strings. Regression tests cover unknown-string and null/undefined outcomes; the
  stopped/not-started tests pass unchanged. No built-app, live-provider, packaged-app or device
  claim is made here; those stay with T009/T019.
- [ ] T011 Add shared exact-source/evidence identity, complete overlap index, disposition and rerun relations.
  - Partial evidence: `packages/core/src/review/shared-verifier.ts` with
    `packages/core/tests/review/shared-verifier.test.ts` verifies one saved-chapter
    snapshot from raw bytes/text, reuses the accepted envelope/citation/overlap
    contracts and returns a frozen inline layer or a bounded refusal. A further pure slice added
    `packages/core/src/review/disposition.ts`: exact evidence identity and an owning report hash bind
    an explicitly authored disposition (`open`/`ignored`/`author-resolved`/`reopened`) with event history,
    and `relateRerun` requires the exact prior citation and a new run id while starting the new finding
    `open` with no inherited disposition; same-source variation cannot claim improvement and a changed
    source cannot relocate a disposition by quote search. State names are reconciled with the saved
    `review-dispositions` format (D-210); the transition rules stay split as recorded in FORMAT.
    The checked FORMAT schemas/writers of T014/T015,
    host mounting/export and independent review remain open, so this task stays unchecked.
    038 T022 remains unchecked.
- [ ] T012 Implement a minimal CodeMirror plain-text surface/current-source handle with the existing one
  undo owner; prove canonical roundtrip, no writes on navigation, IME/paste/voice and save fidelity.
  - November 8: the accepted surface is now mounted inside `ManuscriptEditor` with the wrapper's one
    undo/save/draft owner, an automation contract that preserves the `manuscript-text` smoke hooks,
    and focused parity tests (typing, Enter, paste, dictation, selection, save/undo/redo commands,
    composition and hold guards, conflict retention, flush). The full mounted accessibility,
    native-IME, provider and performance acceptance is still open, so this task stays unchecked.
- [ ] T013 Mount accessible findings/sidebar/underlines/filters; hide current marks on edit, preserve
  historical explanations, handle overlaps/repeated passages and asynchronous navigation ABA.
- [ ] T014 Specify field-level report/profile/disposition/campaign and continuation formats/recovery first.
  - 2026-12-11: the T016 suggestion change updates only the prompt schema flow. A response-policy or
    schema-only change is not independently attributed in this slice; T014 stays open for the
    remaining field-level format and recovery work.
- [ ] T015 Implement explicit save, recoverable related-file trash/restore, archive and safe Markdown export;
  stale no-op, collision, readback/disk-full/partial-save tests, no eviction or silent truncation.
  Source/test-level slice 2026-11-28: `review/report-markdown.ts` renders one verified saved report
  and its inspected dispositions as bounded, redacted Markdown with attribution, exact quotations,
  captured revision and caller-supplied export-time freshness; the Saved reviews panel copies it
  through the clipboard without writing a file. No archive acceptance or fresh independent exact-head
  review is claimed, and T015 stays unchecked for the remaining work.
  Test-only pins: `report-markdown.test.ts` now pins exact-limit acceptance (P1), over-limit refusal (N1) and non-hash identity refusal (N2); T015 stays unchecked.
  Test-only pins: `record-store.test.ts` now pins profile/campaign trash→restore round-trips (P1/P2) and exists/not-found/invalid/missing/invalid/corrupt refusals with byte-level unchanged state (N1–N6); T015 stays unchecked.
  Test-only pins: `record-store.test.ts` now pins identical re-save `unchanged` (C1), digest/built-in/id/version-advance save refusals (C2–C5), non-portable campaign id refusal (C6) and campaign lens-reference refusals (C7–C9) with byte-level unchanged state; the missing-report refusal stays pinned by the combined stale/foreign-reference test. T015 stays unchecked.
  Source/test-level slice: `review/report-markdown.ts` now redacts URL credentials with a linear single-pass anchor scan that matches byte-identically to the old global regex (whose quadratic backtracking froze the renderer on long scheme-charset tokens); `redactUrlCredentials` is a named test-facing export, and `report-markdown.test.ts` pins a 27-case base-behavior corpus, a seeded differential against the old regex oracle and linear-time perf gates. T015 stays unchecked.
- [ ] T016 Add one exact suggestion preview/apply, isolated undo, checked save and truthful receipt;
  composition/dirty/source-change/conflict/duplicate application cannot bypass the writer.
  Source/test-level slice: `packages/core/src/review/suggestion.ts` prepares one exact verified
  span as a literal before/after preview plus a checked edit intent, refuses stale or dirty source
  facts and ambiguous quotes, and guards reuse of a settled key. An identical resulting body
  refuses with `no-change` before an edit intent is issued. A previously supplied equal-body
  preview also refuses a success-like settlement without claiming a save. This task stays unchecked
  for mounted Preview/Apply, the clean-source recheck, checked publication evidence, one in-editor
  undo unit, persistence, durable undo, author-facing refusal copy and independent mounted review.
  Mounted slice implemented at the candidate head: a stored-report **Preview suggested replacement**
  action re-reads the report and chapter, resolves the synchronous `citationKey` to one verified
  citation, maps every pure/host refusal through total author copy, and applies through one isolated
  `review-suggestion` editor unit and the ordinary checked save, settling only on exact body,
  forward version and changed hash. Durable applied state, durable undo, a live provider run,
  packaged/device/author acceptance and independent exact-head review remain open, so T016 stays
  unchecked.
- [ ] T017 Add a pure all-range campaign planner, versioned source/category union coverage, boundary and
  attributed synthesis stages; test 70k/250k/oversized chapters under all per-request bounds.
  - November 8, W10 v19: new pure `review/campaign-planner.ts` and `campaign-coverage.ts` implement
    explicit scalar-safe all-range planning, existing-envelope admission, bounded attributed synthesis
    reservations/actual-input admission, and exact revision/category/profile union coverage. Dedicated
    synthetic tests include 70k/250k single chapters and a 120-chapter/250k selection. Oversized durable
    plans remain whole and explicitly non-persistable under existing 64-source/64-stage limits.
    `review/CAMPAIGN-README.md` names continuation-format, lossless persistence mapping and execution
    prerequisites. T017 stays unchecked pending fresh independent exact-head review; these checks
    provide no host/provider-quality/device/release evidence and do not complete T018/T019.
  - November 8, v21 correction: the immutable plan/digest now retains the chosen owning book, with
    equal-length cross-owner receipt/summary refusal tests. Shared plain-data validation memoizes
    completed objects per call to avoid exponential malformed DAG traversal while preserving active
    cycle, accessor and lossy-value rejection. Fresh independent review remains required.
  - November 8, synthesis follow-through: individually validated evidence windows now sort/union
    inside their selected segments, preserving scalar boundaries, exact original text/line numbers
    and all genuine gaps. Generated summary-feedback IDs avoid selected-history collisions with
    deterministic bounded suffixes; actual admission retains every history field and dependency.
    Positive interval/citation/ID-collision regressions accompany both review corrections. T017 and
    connected host/continuation/provider acceptance remain open pending fresh exact-head review.
- [ ] T018 Integrate campaign/check-in artifacts into the separately authorized 037 coordinator.
  - Partial evidence (seam 6a, pure contract only): `packages/core/src/review/campaign-continuation-checkin.ts`
    maps one checked campaign (store inspection, cross-book report resolution and group
    inspection results, plus a host-supplied 037 owner/direction) into counted 037 check-in
    inputs copied verbatim from the codec manifest counters, refusing stale, partial,
    cross-book, future/compatible-label and over-037-limit shapes without coercion; unknown
    fields survive because stored bytes are never re-encoded. Focused synthetic tests cover
    counted mapping, stale/partial/cross-book/future-label refusals, unknown-field survival
    and inexpressible-shape refusal. No host wiring, coordinator execution or task box is
    completed by this slice; T018 stays unchecked.
  - Partial evidence (seam 6a cadence emission, pure adapter only): the same leaf now accepts an
    optional cadence input (caller-counted `callerCountedProgress` with the authoring contract's
    exact field names, plus an optional policy) and, when supplied, emits the authoring
    evaluator's `{ due, reasons }` verbatim plus the validated policy snapshot and validated
    caller-counted progress as `checkin.cadence`. An omitted policy uses the ADR 0019 default as
    the documented adapter-level choice; supplied malformed policy/progress refuses with the
    authoring vocabulary preserved, campaign refusals win and suppress the section, and omitted
    cadence input emits no cadence key. The adapter counts nothing itself, so
    `savedWordsSinceCheckin` is never a prose-derived word count. Focused synthetic tests cover
    default and edited policies, all-reasons emission, malformed refusals, suppression, omission
    and deep-frozen inputs. No Brief, graph, host channel, preload or UI change; the host does not
    yet supply cadence inputs, the other two gaps (`Brief.targetWords`, stage-kind task mapping)
    stay open, and T018 stays unchecked.
  - Partial evidence (seam 6b, host integration only): the desktop host wires that contract
    through one read-only `continuation:checkin` channel (core `IPC`/`StudioApi`, Zod-validated
    book/campaign ids before any Library access, preload bridge, unmounted `must(...)` client
    helper; no presenter screen). The main process loads the checked campaign through the
    existing `campaignContinuations` store readers and returns the counted inputs through the
    `Result` envelope, with the 6a refusal codes preserved as typed failures. The 037 run
    owner and direction are host-supplied through a coordinator-identity seam; this build
    registers no 037 coordinator session in the main process, so the channel refuses
    truthfully (`unsupported`) instead of inventing an owner. Focused synthetic tests cover
    the Library-level happy path and stale/partial/cross-book/future/not-found refusals plus
    IPC validation and bridge delivery. No coordinator execution, presenter surface or task
    box is completed by this slice; T018 stays unchecked.
  - Partial evidence (seam 6c, presenter surface only): the workspace mounts a continuation
    check-in panel (`packages/app/src/components/continuation-checkin/`) beside the saved
    reviews and planning panels. The author names a campaign and presses Load check-in or
    Enter in the named field, which submits the same read; the
    panel shows only the counted inputs from the checked campaign record through the seam 6b
    client (identity, revision, segment/stage tallies, checkpoint receipt tallies, report
    tallies), counts nothing itself, and implies no live generation. Each typed refusal keeps
    its own plain state, a partly present campaign never renders as a counted result, and the
    production no-coordinator refusal reads as an understandable state with no invented data.
    Focused synthetic component tests cover verbatim counts, every refusal state, and the
    absence of any invented measure; the hidden smoke run covers the mounted panel and its
    no-coordinator state. No coordinator execution or task box is completed by this slice;
    T018 stays unchecked.
  - Partial evidence (cadence host supply, desktop host only): host cadence supply through
    the `continuation:checkin` channel is withheld until adoption is countable. The host
    would count saved words only with the canonical `countWords` over chapter bodies loaded
    through the existing `Library.readBook` reader, but no adoption receipts or provenance
    are recorded that distinguish a coordinator-adopted chapter from any other saved chapter,
    so chapters present cannot be named adopted chapters and `0` is also unverified. Cadence
    is therefore withheld (no `cadence` key) in all cases until adoption is countable from
    recorded receipts/provenance; the saved-word counting code is retained as the honest
    subset that resumes then but is not emitted today. The 037 question store primitive
    exists (`WorkflowRecordStore.readQuestion`/`saveQuestion`), but there is no durable
    question inbox, no irreversible classification, and no host-readable pending-irreversible
    source, so when adoption becomes countable `irreversibleChoicePending` must also be read
    from recorded question state or supply stays withheld — supply must not resume on
    adoption receipts alone. Supply remains scoped to the pre-checkpoint window; a checkpoint
    record or an unreadable chapter also withholds cadence while counted inputs still succeed,
    distinguishable from an evaluated `due: false`. The channel still validates policy input
    and refuses renderer-supplied progress: the renderer may only choose the versioned policy
    (Zod-validated before Library access); renderer-supplied progress refuses as `invalid`,
    and the production no-coordinator `unsupported` refusal is unchanged. No UI change, no
    coordinator session is fabricated, and T018 stays unchecked.
  - Partial evidence (check-in word target, pure contract only): `readCheckinWordTarget` in
    `packages/core/src/authoring/contracts.ts` copies an existing goal id and a positive saved
    `targetWords` for a later check-in brief. A null target refuses as `absent-word-target`, any
    schema other than 1 as `unsupported-version`, and a different or missing book as
    `foreign-goal`. A supplied value carrying `selectedUtf16` or `selectedUtf8` at any depth
    refuses as `campaign-count-not-words` before the target is read. The reader does not invent
    a goal id from the book id, does not import a word counter, and is not called by
    `prepareBrief` or the continuation leaf. That leaf still emits no `targetWords`. Focused
    synthetic tests cover the copy, those refusals, nested campaign totals, and a prose field
    that does not change the saved target. No host wiring, coordinator execution, or cadence
    resume is completed by this slice. That slice leaves stage kinds unmapped, and T018 stays
    unchecked.
  - Partial evidence (campaign stage role refusal, pure contract only): `refuseCampaignStageRole`
    in `packages/core/src/authoring/contracts.ts` records the only supported relationship between
    a campaign stage kind and an authoring role. `range` and `synthesis` refuse as
    `campaign-stage-not-a-role` and never become a `Role` or `TaskDefinition`. Any other value,
    including an authoring role name or a stage object, refuses as `unknown-stage-kind` first.
    `ROLES` and `validateGraph` are unchanged. The continuation leaf names the refusal and does
    not call it, and it still builds no task graph. No host wiring, coordinator session, or
    cadence resume is completed by this slice. T018 stays unchecked.
- [ ] T019 Measure the connected journey's accessibility, fidelity and existing performance/bundle gates;
  separately evaluate semantic usefulness before any model-quality claim.
  - Partial evidence (seam 6d, measurement only): `apps/desktop/tests/continuation-checkin-measurement.test.tsx`
    measures the mounted presenter at DOM level (structural axe rules per the repo's happy-dom
    pattern, roles/labels/focus order/aria associations, token usage) across idle, counted,
    no-checkpoint/no-reports, typed-refusal and the production no-coordinator states, and
    renders a synthetic fidelity matrix (zero/large counts, unknown-bearing segments,
    independent checkpoint/report absence, no-recount) byte-faithfully; counted states are
    reachable only through the injectable reader in tests and are labelled as such. The
    existing browser axe gate passes all 32 scans (workspace includes the idle panel) and
    fails its editor focus check identically at pre-6c `f02fffd`, so that failure predates
    the presenter. The existing perf gate's bundle check fails ×2.30 against its committed
    baseline at this head and ×2.29 at pre-6c, so it also predates the presenter; the
    presenter-attributable web bundle delta is +7,884 bytes (+0.45%), and the baseline was
    left for its gate owner. Semantic usefulness is evaluated separately as human
    judgement in the evidence report, with no model-quality or live-generation claim.
    Full numbers: `W10-continuation-checkin-measurement.md` in the campaign evidence.
    Gate repair, 2026-11-28 at `cba153f7`: the editor focus budget was stale at 20 stops (the tab
    order reaches `manuscript-text` at 27 with no trap), now a finite 30 with the verdict in tested
    pure logic; the performance baseline was rewritten with `--update-baseline` after review to
    bundle 1,954,398 bytes and open 47.64 ms, leaving the 1.20×/2× thresholds unchanged. `bun run
    a11y` passes 32 scans and `bun run perf` passes within SC-009. Neither repairs the connected
    journey or evaluates semantic usefulness; T019 stays unchecked.
    No task box is completed by this slice; T019 stays unchecked.

### November 8 — pure D-201 continuation candidate (T014/T017 partial)

`packages/core/src/review/campaign-continuation-*` now supplies pure in-memory manifest, segment,
checkpoint and publication-intent candidate/inspection primitives. Encoding requires a locally
provenanced plan; hole reconstruction remains untrusted, and complete comparison with a separately
supplied local plan does not register the decoded object. Focused synthetic tests cover large real
planner fixtures, exact content/union, token and byte boundaries, unknown data and tampering. The
standalone resolver does not independently establish all plan semantics, source-file identity or
verified reports. Compatible replanning, storage publication/recovery, adapter qualification,
cross-book report resolution, host integration and independent exact-head review remain open.
T014/T017/T018 stay unchecked; 038 T022 is unchanged.

### November 9 — pure compatible-replan and source-validation seam (T014/T017 partial)

`packages/core/src/review/campaign-continuation-replan.ts` now supplies the pure seam the codec
handoff ordered second: compatibility dispatch on recorded schema/`plannerSemantics`, bounded
validation of explicitly chosen current or historical raw sources, and compatible replan through
the real planner requiring the codec's complete canonical match (`matched-local-plan-only` or a
bounded refusal). Only the freshly provenanced plan is usable afterwards; hash agreement never
registers a deserialized object. Focused synthetic tests cover serving, replan, historical and
multi-source sources, checkpoint return, incompatible/forged/substituted/oversized refusals and
provenance non-transfer. Storage publication/recovery, version-dispatching storage reads,
cross-book report resolution, host integration and independent exact-head review remain open.
T014/T017/T018 stay unchecked; 038 T022 is unchanged.

### November 9 — continuation fixed-history group trash/restore (T014/T015 partial)

`packages/core/src/review/campaign-continuation-fixed-history.ts` with new
`CampaignContinuationStore` fixed-history methods now supplies the seam ordered fifth: a
version-dispatching trash/restore moves the preserved history sidecar set for a campaign —
the owner book's entire 032 `history/` tree plus the campaign's segment directory,
publication-intent directory and manifest — between the active locations and
`.studio/trash/<owner>/reviews/campaign-<groupId>/` under an immutable fixed-history intent
retained in `reviews/fixed-history-moves/`, after manifest dispatch (compatibly differing
labels only through a local normalized comparison copy, stored bytes never altered), full
wire verification, per-record 032 dispatch and bounded inventory preflight, moving history
first with the manifest last; a move that cannot preserve every checked reference refuses
before the first move with source bytes preserved, a later failure is uncertain with both
locations retained, and fixed-history inspection classifies `active`/`archived`/`partial`/
`absent` without ever reading partial as complete. Focused synthetic tests cover move
chain/readback, archive/restore classification, divergent/occupied/future-label/wrong-owner
refusals, compatible-label byte-identical moves, unknown-field survival and post-first-move
uncertainty, in memory and on the real desktop filesystem. Host integration, portable
archive/export, cross-book mutation and independent exact-head review remain open.
T014/T015/T017/T018 stay unchecked; 038 T022 is unchanged.

### November 9 — continuation group trash/restore and cross-book report resolution (T014/T015 partial)

`packages/core/src/review/campaign-continuation-group.ts` with new `CampaignContinuationStore`
group/report methods now supplies the storage seam the codec handoff ordered fourth: a
version-dispatching trash/restore moves exactly the manifest file and the whole segment and
publication-intent directories between the active reviews folder and
`.studio/trash/<owner>/reviews/campaign-<groupId>/` under an immutable group intent retained in
`reviews/campaign-moves/`, after full wire verification at the source and bounded
inventory/destination preflight, moving segments and intents before the manifest last; a move
that cannot preserve every checked reference refuses before the first move with source bytes
preserved, a later failure is uncertain with both locations retained, and group inspection
classifies `active`/`archived`/`partial`/`absent`. Checkpoint reports resolve only from their
recorded owner's ordinary report path: the recorded owner wins, a verified foreign report is a
bounded foreign reference never adopted, merged or dropped, and a missing or changed report
stays unavailable. Focused synthetic tests cover group move chain/readback, archive/restore
classification, preflight refusal, post-move partial uncertainty, mixed-ownership resolution,
wrong-owner refusal and unknown-field survival, in memory and on the real desktop filesystem.
Host integration, portable archive/export, cross-book mutation and independent exact-head
review remain open. T014/T015/T017/T018 stay unchecked; 038 T022 is unchanged.

### November 9 — checked continuation storage publication and recovery (T014/T015 partial)

`packages/core/src/review/campaign-continuation-store.ts` now supplies the storage seam the codec
handoff ordered third, as `LibraryService.campaignContinuations`: a version-dispatching storage
reader loads a retained continuation only through the codec wire readers plus the replan
compatibility dispatch (current semantics served only through a locally provenanced plan,
compatible labels returned as `replan-required`, otherwise refused, with no deserialized plan
blessed by hash); intent-first publication writes the exact candidate intent, then immutable
segments in manifest order, then the checked manifest last, verifying every reference by length,
raw hash and semantic ID on fresh readback before reporting `published`; and per-intent recovery
classifies interrupted publication as `already-published` (a byte observation),
`prepared`, `incomplete-draft`, `conflict` or `uncertain` with missing and divergent segments
named. Segments and intents are created only through a genuine no-replace seam
(`LibraryPort.createImmutableFile`; the desktop filesystem adapter uses exclusive creation), and
an adapter without it refuses before any write rather than using check-then-rename. Reads are
owner-explicit and inventories are bounded and paged. Focused synthetic tests cover the happy
path with readback, fault injection at each publication phase boundary, divergent and identical
pre-existing segments, tampered manifest/segment refusal, wrong-owner reads, unknown-field
survival and dispatch across current, compatible and future semantics, on both the in-memory
port and the real desktop Library. Cross-book report resolution, group move/archive, host
integration and independent exact-head review remain open. T014/T015/T017/T018 stay unchecked;
038 T022 is unchanged.

### November 8 — D-201 conditional continuation specification (T014 partial)

D-201 and the ADR 0020 amendment accept the conditional schema-2 campaign format; `docs/FORMAT.md`
links its field-level schema, bounds, external holes, provenance and recovery rules in
`docs/formats/campaign-continuation.md`. This is a documentation/decision slice only: no continuation
codec, compatible-replan seam, writer, adapter capability, group move or 037 host integration was
implemented or validated here. The focused planner baseline could not load `zod` because prepared
workspace dependencies were absent. Independent implementation/review and the remaining format,
execution and integration gates stay open. T014/T017/T018 remain unchecked; 038 T022 is unchanged.

### November 8 — saved review records, schema 1 (T014/T015 partial)

`packages/core/src/review/record-json.ts` and `record-format.ts` define the field-level schema-1
report, disposition, author-lens and campaign records; `record-store.ts` is the only writer and is
constructed as `LibraryService.reviewRecords`. Reports are immutable and absent-only; the other
records carry the exact previous raw hash and revision, keep conflict copies, verify readback, join
the Library queue/journal, restore from grouped `.studio/trash` only into free paths, and never
prune. Unknown plain fields survive read-modify-write; newer or unknown semantics stay read-only.
`docs/FORMAT.md` records the fields and bounds.

Candidate-local evidence: `packages/core/tests/review/record-format.test.ts` and
`record-store.test.ts` (synthetic). Still open: segmented continuation, IPC/preload/UI mounting,
Markdown/archive export, campaign scheduling/execution, cross-book campaign aggregation and fresh
independent exact-head review. T014 and T015 stay unchecked. 038 T022 is unchanged.

### November 7 — bounded T011/T012 editor candidate

The new `packages/app/src/components/inline-editor/` leaf and
`packages/core/src/review/inline/overlap.ts` provide a minimal unmounted plain-text
adapter, exact-current snapshot/final post-await gate, trusted evidence-port seam,
complete overlap membership and keyboard/pointer inspection callbacks. Existing
ManuscriptEditor and its save/draft/custom-history owner remain unchanged.

Candidate-local evidence: 20 new focused tests; 64 tests / 801 assertions including
the existing editor/history/failed-save/move-rebase regressions; nine hidden native
Chromium fidelity probes, strict desktop/web/toolkit typechecks and focused lint.
The local README records APIs, migration steps, MIT dependency notices, bundle
measurement procedure and native partial-grapheme selection/clipboard differences.
This is **partial T011/T012**, not a checked task: the corrected shared verifier,
disposition/rerun relations, mounted save fidelity, accessible full sidebar and
whole-product performance/license/bundle gates still need their named owners and
independent exact-candidate review. No mounted T013 or saved/application completion
is inferred from the isolated controls or synthetic proof port.

### November 8 — W10 v19 saved-record API and Workspace inspection (T015 partial)

`library/review-record-api.ts` adds bounded request/reply validation, per-request nonce/digest and
Library/book/view binding, explicit immutable reader saves, exact-hash report reads, bounded report
and unavailable-file pages, and report-bound disposition inspection. The browser adapter uses the
current Library service. Workspace mounts Saved reviews; the structured result leaf has an explicit
Save review control with no provider dispatch. Local choices/notes and inspected feedback survive
failed reads/refused saves; historical quotes are labelled verified-at-capture, never current.

Focused synthetic tests exercise the actual browser adapter and mounted Workspace, registered
desktop IPC/preload with an injected filesystem LibraryService, same-ID no-op, conflict `savedAs`,
refusal/not-kept/uncertain results, malformed/foreign/late/ABA replies, missing API, draft retention
and unchanged original chapter hashes. Desktop's actual `Library` wrapper lacks the forwarding
getter and is tested to refuse. Its addition remains coordinator-owned. The store also lacks
caller-base-checked disposition mutation and exact-inspection trash/recovery APIs; those controls
remain explicitly unavailable rather than using a racy read-before-write substitute. No complete
mounted recovery or persisted disposition-save journey is claimed. Production reader execution,
Markdown/export/archive acceptance, native accessibility and fresh exact-head review remain open.
T014/T015 and all other task checkboxes stay unchanged; 038 T022 stays unchecked.

### November 8 — W10 v20 checked disposition and recovery continuation (T015 partial)

The explicitly expanded store/desktop ownership closes v19's three seam prerequisites: desktop
forwards the current Library service, `recordDispositionChecked` consumes inspected raw report and
disposition bases in the existing queue, and one-use inspected group confirmation drives bounded
trash inspection and free-path restore. Complete stale histories/unknown own fields survive as
checked conflict copies; transport edges validate complete success/conflict outputs. The mounted
Workspace journey retains exact drafts on failure/uncertainty, prevents replay until inspection,
and retires late/foreign/ABA replies. Partial moves are uncertain and remain recoverable, including
disposition-only groups bound to an exact active report. FORMAT and the reader README describe the
contract before exposure; no second writer or provider dispatch was introduced.

Candidate-local automated evidence covers actual desktop wrapper/IPC/preload, browser Library/API
and mounted save/reopen/trash/restore, competing/missing/replaced bases, future/unavailable records,
occupied targets, partial/concurrent moves, uncertain receipts, unknown fields and unchanged
synthetic manuscript hashes. Production selected-source execution, safe Markdown export, archive
acceptance, segmented continuation, campaign execution, native accessibility, broad integrated
gates and fresh independent exact-head review remain open. T014/T015 stay unchecked; 038 T022 is
untouched. Final focused evidence: 147 tests / 898 assertions across six dedicated/relevant files,
workspace typechecks, strict core-test typecheck, ten-file lint and diff checks passed. Detailed
executed commands and limits are in the separate v20 finish report.

### November 8 — W10 v21 saved-review recovery corrections (T014/T015 partial)

Report conflicts now require full reconstructed intended content, verified conflict metadata and
independent reads of the named copy at the handler and receiver; an unverifiable copy or publication
stays uncertain. Pending and uncertain report saves survive equivalent prop wrappers and require
same-view inspection and explicit acknowledgement before another save. Disposition drafts retain
newer typing but cannot use a known or possibly superseded baseline without inspection and explicit
history adoption, including other drafts around an unconfirmed save; untouched blank notes are absent,
while explicit empty and whitespace notes remain exact. Caller-owned
disposition inputs are admitted before property reads. Desktop tests use the shared complete Electron
mock and portable, individually owned temporary roots.

Focused synthetic store/transport, mounted browser and mocked desktop wrapper/IPC/preload regressions
exercise these corrections and their uncertainty paths. They do not establish built Electron or native
device behavior, nor close production reader execution, export/archive, segmented continuation,
campaign, accessibility, broad integration or fresh independent exact-head review. T014/T015 stay
unchecked and 038 T022 is unchanged. Exact commands, results and limits belong to the separate v21
recovery finish report.
