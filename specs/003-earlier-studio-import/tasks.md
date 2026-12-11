# Tasks: import an earlier studio's export

**Plan**: [plan.md](plan.md) · **Spec**: [spec.md](spec.md)

Status is reconciled against public `main` at `9a34210d` on 2026-11-29. A box is checked only when the behaviour exists **and** a named committed test exercises it; "partly present" stays unchecked and says what is missing. Evidence names in this file refer to tests in `apps/desktop/tests/legacy-import.test.ts` unless another path is given. This list owns the remaining implementation work; it does not assert product acceptance.

## Phase 1 — Recognise and preflight before writing

- [x] T001 Accept the three shapes the old app produced — wrapped library, bare library state and single book object — through one shared parser. **Evidence:** `packages/core/src/legacy.ts` `parseLegacyExport`; test "accepts a bare library state and rejects another app" and `packages/core/tests/` legacy shape tests.
- [ ] T002 Validate the application marker and schema version on wrapped exports before any library call, while preserving the required marker-less bare library and single-book shapes [FR-001, FR-002]. Current code requires valid identity fields for every shape. The marker/schema requirement and compatibility with marker-less shapes still need reconciliation. Refusal text names the reason per [FR-002]. Keep the "accepts a bare library state and rejects another app" case as a regression guard. After identity and shape recognition, a damaged entry can be skipped under T030. If every recognised book is skipped, the whole backup is refused.
- [ ] T003 Add a pure preflight that returns books, chapters, words, characters, memories, images and unsupported categories, computed from the parsed export with no library write. Show it before confirmation [FR-003, SC-007].
- [ ] T004 Return a per-book list from preflight and let the author choose a subset; a single-book export skips the choice [FR-004].
- [ ] T005 Refuse an export above a configured byte limit with a plain explanation before parsing. Do not claim streaming until an incremental parser exists [FR-035]. **Note:** the refusal half landed (256 MiB `LEGACY_EXPORT_MAX_BYTES`, bounded IPC read, pre-parse refusal; D-212) with acceptance tests in `apps/desktop/tests/legacy-import.test.ts` and `apps/desktop/tests/ipc-handlers.test.ts`; T005 stays unchecked until FR-035's streaming clause is separately addressed, and streaming is claimed nowhere.
- [ ] T006 Prove the selected file is never modified, moved or deleted: compare path, bytes, size and mtime before and after success, failure and cancellation [FR-028].

## Phase 2 — Map books and chapters

- [x] T007 Map title, description, genres, explicit flag, chapter range, outline, story arc and stage into the new book [FR-006]. **Evidence:** tests "imports a book with its chapters, cast and memories" and "carries outline, story arc, front matter and scene notes across".
- [x] T008 Map characters and memories with their text and importance, defaulting a missing importance to medium [FR-007, FR-008]. **Evidence:** test "imports a book with its chapters, cast and memories". Verify the default-importance case with a fixture when T008 is revisited.
- [x] T009 Map manuscript settings exactly, field by field; an unknown value must be reported rather than silently replaced by defaults [FR-009]. **Evidence:** per-field mapping in `mapLegacyManuscriptSettings` (`apps/desktop/src/main/legacy-import.ts`, governing `manuscriptSettingsSchema` in `packages/core/src/schema.ts`); the manuscript-settings tests in `apps/desktop/tests/legacy-import.test.ts` run the real importer and prove all seven fields map exactly with zero warnings, five same-type unknown values default alone with field-named warnings while the other fields stay exact, and extra keys are reported and not adopted, with the absent/non-object/wrong-typed branches pinned on the mapper directly (test-only). Two consecutive independent evidence reviews at c15f0b7a confirmed the closure; non-object (including null) and wrong-typed settings fail the legacy loose pre-parse before the mapper runs, so the book is skipped with a damage warning under FR-031 (or the all-damaged file refused) rather than salvaged per field — that outcome rests on inspection plus the generic salvage tests, with no settings-specific end-to-end test; absent settings default silently (mapper-pinned); the two on/off settings have no same-type unknown value; the renderer warnings display stays with the T016/T025 follow-up.
- [x] T010 Carry front matter fields into editable new-book front matter [FR-010]. **Evidence:** test "carries outline, story arc, front matter and scene notes across".
- [ ] T011 Carry the image style once [D-181](../../docs/DECISIONS.md#d-181--legacy-picture-pages-import-plain-image-records) names a home for it; do not guess an anchor format [FR-011].
- [ ] T012 Preserve parseable creation/update timestamps and never invent a newer update time that reorders the library [FR-012].
- [x] T013 Write one chapter per scene in old order with title and scene metadata [FR-013]. **Evidence:** tests "imports a book with its chapters, cast and memories" and "carries outline, story arc, front matter and scene notes across".
- [x] T014 Prove chapter text survives exactly after the documented newline normalisation, with verse blanks, leading spaces, CRLF and a `---` line [FR-014, SC-001]. **Evidence:** the verse, leading-spaces, CRLF/CR, `---`-line and combined tests in `apps/desktop/tests/legacy-import.test.ts` run the real importer over synthetic scenes and compare hand-written literal expectations against the chapter files read back from disk (test-only). Two consecutive independent evidence reviews at 2c3f99d5 confirmed the closure; trailing spaces and tabs stay unpinned outside the letter, and SC-001's integrated journey stays with T041.
- [x] T015 Turn a manuscript-only backup into one "Manuscript" chapter with a warning [FR-015]. **Evidence:** test "keeps a manuscript-only backup as one chapter".
- [ ] T016 When scenes and a manuscript string coexist, archive the string in the book folder instead of adding an "Earlier manuscript" chapter, and say so in the report [FR-016]. **Note:** path helper in `packages/core/src/library/paths.ts`, verbatim archive write with extra-chapter fallback plus report lines in `apps/desktop/src/main/legacy-import.ts`, covered in `apps/desktop/tests/legacy-import.test.ts` and `apps/desktop/tests/legacy-import-archive-fault.test.ts`. The trigger is created chapters, so a book whose scenes were all damaged takes the FR-015 single-chapter path; a book whose archive write failed keeps its fallback chapter and the archive is not retried on re-run (FR-030's no-rewrite rule takes precedence). The renderer warnings display remains the named follow-up; T016 stays unchecked pending integrated acceptance.
- [x] T017 Create an empty chapter with its planning fields when `draftContent` is missing [FR-017]. **Evidence:** the "creates an empty chapter with its planning fields when draftContent is missing" test in `apps/desktop/tests/legacy-import.test.ts` runs the real importer over a synthetic scene with no `draftContent` key and asserts an exactly empty on-disk body with arc, purpose, synopsis and notes carried, plus an unaffected neighbouring scene (test-only). Two consecutive independent evidence reviews at 01ed57bd confirmed the closure; explicit `null` or wrong-typed `draftContent` is damaged-scene salvage under FR-031, outside FR-017's "missing" letter.
- [x] T018 Make chapter file names unique and safe for hostile titles, with a path-traversal negative control [FR-018]. **Evidence:** the "keeps hostile titles as titles while writing safe unique chapter file names" test in `apps/desktop/tests/legacy-import.test.ts` imports synthetic scenes titled `../../escape`, `/etc/manifest`, `!!! ??? ...` and a duplicate hostile title, and asserts a four-entry chapters-directory listing of distinct `NNNN-slug.md` names equal to the chapter paths, nothing at the traversal targets outside it, and read-back titles exactly as authored (test-only). Two consecutive independent evidence reviews at 2c3f99d5 confirmed the closure; slug contents and per-file bodies stay unpinned outside the letter.
- [ ] T019 Record a per-chapter old identifier in derived data so a re-run can recognise what it wrote [FR-019].

## Phase 3 — Images and unsupported data

- [x] T020 Decode exported image bytes into the book's image store with verified dimensions and MIME, keeping source, prompt, model and cost where present [FR-020]. **Evidence:** test "imports pictures byte-identical with their data and counts them" (SC-004).
- [ ] T021 Preserve multiple versions of an image page and mark the old current one — blocked on [D-181](../../docs/DECISIONS.md#d-181--legacy-picture-pages-import-plain-image-records) [FR-021].
- [ ] T022 Map image page anchors, captions and alt text with chapter ids rebound — blocked on D-181 [FR-022].
- [ ] T023 Mark the old cover page as the book cover including include-in-export — blocked on D-181 [FR-023].
- [ ] T024 Report a referenced-but-absent or unreadable picture and keep the book without dropping it [FR-024]. **Partial:** the test "missing and unreadable pictures warn and keep the book" proves only that the book survives zero pictures; it does not keep the page. Preserving a page with no picture is deferred work under [D-181], which needs a page model, so FR-024 stays Partial/Blocked. The flat-record subset in T020 is complete.
- [ ] T024a Preserve the page that referenced a missing or unreadable picture as an explicit no-image page, without dropping the book — blocked on [D-181] [FR-024].
- [x] T025 Store an old conversation as a read-only archive in the book folder; never replay it as agent history [FR-025]. **Note:** discovery in `parseLegacyExport` (`packages/core/src/legacy.ts`), archive write with export-conversation fingerprint and pre-T025 fallback recognition plus report lines in `apps/desktop/src/main/legacy-import.ts`, covered in `packages/core/tests/legacy.test.ts`, `apps/desktop/tests/legacy-import.test.ts` and `apps/desktop/tests/legacy-import-archive-fault.test.ts`. Cohort gap: books imported before this change are recognised on re-run by the export-conversation fingerprint or its pre-T025 fallback and gain no archive (FR-030's no-rewrite rule takes precedence); an export whose conversation was removed or changed re-imports as a new book.

  The 2026-12-07 unpackaged Linux Electron baseline used a synthetic backup and a private profile.
  It tested `f279fe9cd3b902ea52883bbc55f44d3ed2f5e431`, which differs from the pinned base
  `c15f0b7a53e1bbb362d40bd04babd80137ef5e5e` only in `CHANGELOG.md` and this task file. The
  **Import backup** handler received a scripted picker reply and wrote the exact parsed conversation
  to the provenance envelope at `books/<bookId>/legacy/conversation.json`. A follow-up on the
  unchanged runtime inputs captured the Writing agent transcript before opening the **Conversation
  history** dialog by keyboard, both before quit and after restart. The archive marker was absent
  from both surfaces on each visit and the dialog listed zero conversations. Recognised re-import
  preserved the archive, manuscript and `.studio/migrations.json` bytes.

  The accessible Library success result now shows every warning the Legacy backup import handler
  returns, including the archive warning, in a named **Import warnings** list inside the
  **Library operation result** region. The result is scoped to the initiating destination library
  visit: it survives that library's own refresh, clears when another library opens, and stays clear
  after cancellation or failure. T025 is complete: two consecutive independent implementation reviews
  qualified 0 Blocker / 0 Major at `ee7171a4` (R1 3 Minor / 5 Nit; R2 3 Minor / 6 Nit), the built
  retest at the same head passed, and PR #324 merged at `48a893e` with the exact tested tree
  `1d71163f`. The remaining minors (root-string library scoping accepted as the recorded safety
  property, an in-flight suppression test gap, and manuscript-path wording) are recorded. General
  report persistence, itemised reporting and report history remain under T032, T036 and T037.
- [x] T026 Refuse to import checkpoints, undo records, tour progress, storage relief markers and provider keys, and name each category in the report as not imported [FR-026]. **Evidence:** `packages/core/src/legacy.ts` `unsupportedLegacyData` and `packages/core/tests/legacy-unsupported.test.ts`; test "names unsupported old data and never adopts the old model" in `apps/desktop/tests/legacy-import.test.ts`. Categories present in the source are named in plain words in `LegacyImportReport.notImported`; none is written to the book.
- [x] T027 Report the old model id without adopting it or calling it [FR-027]. **Evidence:** `LegacyImportReport.oldModelId`; the same desktop test asserts the imported book's `defaultModelId`, `defaultProvider` and `defaultConnectionId` stay null and the serialized book holds neither the old model id nor a provider-key value.

## Phase 4 — Staged publication, cancellation and undo

- [ ] T028 Replace incremental `createBook` / `createChapter` calls with one staged publication: temporary folder inside the selected library, read back and validate, then one checked directory move; targets lacking that promise refuse [FR-029, SC-006].
- [x] T029 Keep the content-fingerprint record in `.studio/migrations.json`, atomically written; a second run creates zero books and zero chapter files and names recognised books [FR-030, SC-002]. **Evidence:** tests "a second run over the same export creates nothing and names what it recognised", "an export with an added book imports only the new one", "a second run over pictures recognises the book and adds nothing". Acceptance caveat in [D-180](../../docs/DECISIONS.md#d-180--legacy-import-idempotency-by-content-fingerprint) remains.
- [x] T030 Continue past a damaged book or chapter, importing the valid remainder and reporting the skip [FR-031]. **Evidence:** the "legacy damaged-book salvage" tests in `packages/core/tests/legacy.test.ts` check per-book and per-scene salvage, structured `LegacySkippedItem` records on `LegacyExport.skipped`, the decisive book-skip field when the scenes-removed parse also fails, and the existing identity, recognition and empty-input refusals. The damaged-second-book and damaged-scene tests in `apps/desktop/tests/legacy-import.test.ts` check the surviving chapters on disk and the returned skip warnings. The all-damaged backup test checks the refusal message and an empty `listBooks()` result. The all-scenes-damaged test checks that the surviving manuscript imports as one chapter with a skip warning. Skip warnings come first in `LegacyImportReport.warnings`, which the existing IPC handler and preload pass through by inspection. Two consecutive independent evidence reviews at `c15f0b7a` confirmed the closure. Non-object or wrong-typed manuscript settings follow the book-damage path by inspection (T009). Re-importing a repaired backup can create a new book because the content fingerprint changes (T029). Byte-level refusal evidence stays with T039. Report persistence (T032), the itemized list (T036), later access (T037) and rendering the warnings remain follow-ups.
- [ ] T031 Honour cancellation between books and during staging; disable it at the publish point and never call a published import "cancelled" [FR-032].
- [ ] T032 Write machine-readable and human-readable reports into the library studio folder with source, time, per-book counts, skipped items and warnings [FR-033].
- [ ] T033 Let the author remove exactly one migration's books to trash with confirmation, warning when an imported book was edited [FR-034, SC-008].
- [ ] T034 Abort cleanly on a full or read-only library, remove only this run's staging folder and leave existing books and their bytes untouched [FR-036, SC-006].

## Phase 5 — Reporting

- [ ] T035 Derive report counts from the files actually written and assert they match preflight [FR-037, SC-003]. Current counts come from source arrays and an image count.
- [ ] T036 List every skipped item with book, kind and author-words reason, including missing pictures and unsupported data [FR-038, SC-007]. Current `warnings` is an unstructured string list.
- [ ] T037 Keep past reports reachable from the library after restart, not only in the moment [FR-039].
- [ ] T038 Keep the whole journey offline; no provider, account, key or network call at any preflight, import or report step [SC-009].

## Phase 6 — Verification and acceptance

- [ ] T039 Add synthetic fixtures for a hostile title, a `---` chapter line, duplicate ids, a damaged book, a missing picture and an oversized file; assert no library write on refusal.
  **Partial evidence (duplicate scene IDs).** The test "keeps interleaved duplicate scene ids in source order and recognises an exact repeat" uses marked JSON text and a temporary library. It checks all three chapter directory entries, generated IDs and order in YAML, literal bodies through the final LF, and matching IDs in library reading order (FR-013, FR-014). Re-importing the same text recognises the exact destination book with zero imports. All non-directory paths, file bytes and symlink targets under the library root, including `.studio`, match before and after the repeat (SC-002).
  The sealed Linux replays in wave 156 (`legacy-chapter-id.sha256` and `t039-interleaved-built/evidence.sha256`) used synthetic backups, the unpackaged Electron build and scripted picker replies through the production IPC handler. The interleaved replay checked literal bodies with their final LF, visible order, and repeat recognition. The destination inventory matched through normal quit. Replay source `34adfe27` and base `c15f0b7a` have identical production files. Native picker, packaged platform, connected provider and author qualification remain pending. T039 and T019 remain open, and D-180 remains Proposed.
- [ ] T040 Add fault-injection tests at the staging and publish boundaries: cancellation, full library, read-only library and a mid-run kill; assert zero partial books visible and no leftover staging folder.
- [ ] T041 Extend the hidden desktop smoke run with a synthetic export: picker → preflight → selection → confirmed import → report → removal, reading the result from disk. No real backup or author library.
- [ ] T042 Record exact-head results for `bun run verify` and `bun run coverage`, naming pass/fail/skip and any budget failure honestly. Do not mark a gate green from a partial run or an earlier head.
- [ ] T043 Record separate native platform evidence before exposing the action there. macOS is the reference; Windows, Linux, web and mobile remain unavailable until their picker and atomic publication contracts are checked.

## Requirement coverage

Statuses: **Done** = behaviour and named test on current main; **Partial** = some FR behaviour exists but the stated criterion is not fully met; **Open** = no implementation; **Blocked** = needs an accepted decision or a format home first.

| FR | Task | Status | Boundary on current main |
| --- | --- | --- | --- |
| FR-001 | T001 | Done | Three shapes recognised by one parser. |
| FR-002 | T002 | Partial | Identity checks require the marker and schema version for every shape. The required marker-less compatibility remains open. Recognised backups with damaged entries follow T030. |
| FR-003 | T003 | Open | No preflight summary before confirm. |
| FR-004 | T004 | Open | No per-book selection. |
| FR-005 | T007 | Partial | New folder and book created; no old-id field carried in book data. |
| FR-006 | T007 | Done | Field mapping exercised for outline, arc, front matter and scenes. |
| FR-007 | T008 | Done | Characters with role/description/motivations/notes. |
| FR-008 | T008 | Partial | Memory text and importance mapped; default case untested. |
| FR-009 | T009 | Done | Seven settings mapped per field exactly with warnings; corrupt settings skip under FR-031. |
| FR-010 | T010 | Done | Front matter carried and editable. |
| FR-011 | T011 | Blocked | Image style needs D-181 accepted. |
| FR-012 | T012 | Open | Timestamps not preserved. |
| FR-013 | T013 | Done | One chapter per scene with title and metadata. |
| FR-014 | T014 | Done | Chapter text pinned byte-exact on disk after the documented newline normalisation. |
| FR-015 | T015 | Done | Manuscript-only backup becomes one chapter. |
| FR-016 | T016 | Partial | Manuscript with scenes archived verbatim in the book folder with fallback and report lines; T016 unchecked pending integrated acceptance. |
| FR-017 | T017 | Done | Missing `draftContent` becomes an empty chapter with title and planning fields, pinned on disk. |
| FR-018 | T018 | Done | Hostile titles become distinct safe chapter file names from the common writer, pinned with a traversal negative control. |
| FR-019 | T019 | Open | No per-chapter old id. |
| FR-020 | T020 | Done | Byte-identical images with metadata. |
| FR-021 | T021 | Blocked | Version/current needs D-181. |
| FR-022 | T022 | Blocked | Anchors need D-181 and chapter id rebinding. |
| FR-023 | T023 | Blocked | Cover flag and include-in-export need D-181. |
| FR-024 | T020/T024/T024a | Partial — blocked on D-181 | Flat image records and warnings land; book kept, page preservation open. |
| FR-025 | T025 | Done | Source tests cover the archive write, fingerprint fallback and report lines. The synthetic Linux run used a scripted picker reply and verified the exact archive, empty Conversation history before quit and after restart, and byte preservation on recognised re-import. The Library result now shows every handler warning in a named list scoped to the initiating destination library visit. Two consecutive independent reviews qualified 0 Blocker / 0 Major at `ee7171a4`; PR #324 merged at `48a893e` with the exact tested tree `1d71163f`. Root-string scoping, the in-flight test gap and manuscript-path wording are recorded minors. |
| FR-026 | T026 | Done | Unsupported categories present in the source named as not imported. `notImported` also carries T025's unmatched-conversation line. |
| FR-027 | T027 | Done | Old model id reported, never adopted or called. |
| FR-028 | T006 | Partial | Source is read-only in code; no before/after assertion. |
| FR-029 | T028 | Open | Incremental writes, no staging folder. |
| FR-030 | T029 | Done | Fingerprint record and double-run recognition exercised. |
| FR-031 | T030 | Done | Valid books and scenes survive damaged entries. Skip warnings appear first in the returned importer report. An all-damaged backup is refused, with an empty book list in the desktop test. |
| FR-032 | T031 | Open | No cancellation path. |
| FR-033 | T032 | Open | No report persisted in the library. |
| FR-034 | T033 | Open | No migration-specific removal action. |
| FR-035 | T005 | Partial | Oversized-export refusal has landed; bounded incremental/streaming parsing remains open, T005 unchecked pending that clause. |
| FR-036 | T034 | Partial | Book-level catch reports errors; no disk-full staging contract. |
| FR-037 | T035 | Partial | Counts come from source arrays, not written files. |
| FR-038 | T036 | Partial | Unstructured warning strings; no item/kind/reason list. |
| FR-039 | T037 | Open | Report not reachable after the moment. |

## Completion condition

All 39 FRs have a checked task or an explicit author-approved scope change recorded in [DECISIONS.md](../../docs/DECISIONS.md) and [RETAINED-DELIVERY.md](../../docs/RETAINED-DELIVERY.md). Every file-writing task has a temporary-library test, the hidden smoke journey passes against a synthetic export, and the exact-head verification results are recorded without weakening a gate. D-180 and D-181 stay Proposed until accepted; no task blocked on them is checked by implication.
