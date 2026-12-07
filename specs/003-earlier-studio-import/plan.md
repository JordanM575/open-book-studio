# Plan: import an earlier studio's export

**Spec:** [spec.md](spec.md) · **Tasks:** [tasks.md](tasks.md)  
**Status:** Draft — planning completed 2026-11-29 against public `main` at `9a34210d`. The importer already has a first working slice; the gaps below are the retained work. No implementation or acceptance is claimed by this document.

## Shape

One author-chosen JSON export becomes ordinary books in the selected library. The desktop main process owns the native picker and the source read; shared, platform-neutral code recognises and maps the export; the library boundary writes the new-format files. Nothing is sent over the network. The source file is read-only throughout. The author sees what will be created before anything is written, and sees a durable report after the run.

This is deliberately distinct from [029](../029-manuscript-import/spec.md) (one manuscript file → one new book) and from spec 010's portable archive (studio format → studio format). Do not route this journey through either one.

### What is already on the current tree

These facts are the starting point for every task below; they are not proposed work.

- `packages/core/src/legacy.ts` — `parseLegacyExport` accepts a wrapped library, a bare library state, or a single book object, and refuses another app's marker or a newer schema version when those fields are present. It validates book fields with Zod and passes over a damaged book or chapter, recording the skip while the valid remainder still parses; only a backup where every recognised book is damaged is refused whole. `LegacyImportReport` carries `imported`, per-book counts, `recognised` and `warnings`.
- `apps/desktop/src/main/legacy-import.ts` — `importLegacyBackup` reads the migration record, fingerprints each book, skips recognised books whose id still exists, and otherwise calls the ordinary `createBook` / `updateBook` / `createChapter` / `updateChapterMeta` / `createChapter` path. It maps book fields, characters, memories, manuscript settings, front matter, scenes, scene metadata, a manuscript-only book, a verbatim `legacy/earlier-manuscript.md` archive when scenes also exist (an "Earlier manuscript" fallback chapter only when the archive write fails), and image bytes. It writes an atomic `.studio/migrations.json` fingerprint record. Each book is wrapped in `try/catch`; a failure adds a warning and the loop continues.
- `apps/desktop/src/main/ipc.ts` — `library:importLegacy` opens a native JSON picker, reads the file as UTF-8 in the main process and calls `importLegacyBackup`. There is no preflight, selection step, cancellation channel or progress event.
- `apps/desktop/tests/legacy-import.test.ts` exercises the working slice: book/chapter/cast/memory migration, manuscript-only backup, earlier manuscript with scenes, bare library state and another-app refusal, double-run recognition, added-book runs, an unreadable record, byte-identical pictures, missing/unreadable pictures, picture double-run recognition and planning-field carry-over.

The remaining work is **not** a rewrite. It fills specific FR gaps in that existing path and moves the write boundary where the format requires.

## Architecture

### 1. Preflight and explicit selection (before any write)

1. Keep `parseLegacyExport` as the single entry point for shape recognition. Validate the application marker and schema version on wrapped exports only: a wrapped export with a foreign or malformed marker is refused (FR-002), while the bare library state and single-book object shapes FR-001 requires stay accepted. `accepts a bare library state and rejects another app` in `apps/desktop/tests/legacy-import.test.ts` demonstrates both shapes. Structural recognition and marker validation are separate checks; strengthening the second must not remove the supported marker-less migration path.
2. Add a pure `preflightLegacyExport` in `packages/core/src/legacy.ts` that derives the counts the author must see — books, chapters, words, characters, memories, images, plus unsupported categories named in plain words — without touching a library. The preview is computed from the parsed export, not from files.
3. Return a per-book list from preflight; the renderer selects a subset before confirming (FR-004). A single-book export skips the choice without asking. Confirmation is the only event that starts a write.
4. Enforce a configurable byte limit before parsing, with a plain explanation for a file above it, and keep the read bounded (FR-035). Do not claim streaming unless an incremental parser is actually implemented and measured; an honest refusal for oversized files is preferable to a fake progress bar.

### 2. Mapping to the new format

Keep mapping in the main process behind `Library`, with pure helpers in `packages/core` where they can be tested without `node:fs`. Every mapped file must satisfy [FORMAT.md](../../docs/FORMAT.md) exactly: canonical bodies, safe file names, checked front matter.

- **Books and chapters:** preserve the fields in FR-005–FR-010 and FR-012–FR-019. Scene order is the old order; title collisions and path-significant characters go through the existing safe slugging rules, never through a hand-built path. Record the old book and chapter identifiers in the derived migration record, not in a new hidden database.
- **Text:** preserve the exact bytes after the documented newline normalisation; prove it with a round-trip fixture containing blank lines inside verse, leading spaces, CRLF and a `---` line. A legacy whole-book `manuscript` with no scenes becomes one "Manuscript" chapter with a warning. With scenes present, the manuscript string is **archived in the book folder**, not written as a competing chapter (FR-016); the current "Earlier manuscript" extra chapter is a partial behaviour to replace, not an accepted outcome.
- **Images:** decode each version through the image store with verified dimensions and MIME, and keep source/prompt/model/cost where the export carries them. Full page versions, anchors, cover flags and include-in-export need a home in the format before they can be claimed; [D-181](../../docs/DECISIONS.md#d-181--legacy-picture-pages-import-plain-image-records) is **Proposed**, so only the flat-record subset may land until it is accepted.
- **Conversations:** store an old conversation as a read-only archive file inside the book folder and never replay it as agent history (FR-025). Name every unsupported category — checkpoints, undo records, tour progress, storage relief markers, provider keys, old model id — in the report (FR-026/FR-027).

### 3. Staged publication, idempotency and recovery

1. Replace the sequence of public `createBook` / `createChapter` calls with one import operation that writes into a temporary folder inside the selected library and publishes it with one checked directory move. This is the same contract [029's plan](../029-manuscript-import/plan.md#safety-and-cancellation-model) uses; it is the only way to guarantee FR-029's "no half-book". The desktop adapter already provides a same-filesystem move; a target that cannot make that promise must refuse the import rather than copy-and-delete.
2. Keep the content-fingerprint record in `.studio/migrations.json`, written atomically. [D-180](../../docs/DECISIONS.md#d-180--legacy-import-idempotency-by-content-fingerprint) is **Proposed**: the current behaviour (recognise a fingerprint whose book id still exists, warn and re-import when the record is unreadable) may be retained, but the author acceptance it needs is not recorded. A re-import after deletion stays a deliberate second import, not a restore.
3. Make a damaged book or chapter a reportable skip while valid books still publish (FR-031). This requires preflight to validate per book rather than throwing on the first damaged entry.
4. Honour cancellation between books and during staging with a bounded check point; once the atomic publish starts, cancellation is disabled and the UI reports the real outcome. A cleanup failure is surfaced with its unpublished path and never turned into "cancelled" (FR-032).
5. Treat a full or read-only library as an explicit refusal that removes only this run's staging folder and leaves every existing book intact (FR-036).

### 4. Report and undo

1. Write both a machine-readable and a human-readable migration report into the library's studio folder; derive counts from the published files and assert they match preflight (FR-033, FR-037, SC-003).
2. Give every skipped item a book, a kind and author-words reasoning; a missing picture is "2 pictures were missing from the file", not an internal error code (FR-038).
3. Keep a short list of past reports so a migration can be found again from the library, and let the author move exactly that migration's books to trash with confirmation, warning when a book was edited after import (FR-034, FR-039, SC-008).

### 5. Interface and capability honesty

- Add the preflight/preview/selection/result surfaces to the shared app shell behind a desktop capability check, following [D-117's target pattern](../../docs/DECISIONS.md) only if a native target is added. The renderer never receives a path or a secret and never writes a file.
- IPC channels use Zod validation, the `Result` envelope and `must()` in the renderer; no channel accepts a renderer-supplied library path.
- Keep the action unavailable on web and mobile until those targets can provide the same picker, bounded read and atomic publication. A hidden smoke stage drives the desktop journey with a synthetic export; no real manuscript, key, provider or device is used.

## Decisions and dependencies

| Decision | Status | Effect on this plan |
| --- | --- | --- |
| [D-180](../../docs/DECISIONS.md#d-180--legacy-import-idempotency-by-content-fingerprint) | Proposed | Current fingerprint behaviour can be kept and tested; full FR-038 acceptance waits for author acceptance or a named alternative. |
| [D-181](../../docs/DECISIONS.md#d-181--legacy-picture-pages-import-plain-image-records) | Proposed | Flat image records and byte-preserving warnings can proceed; page versions, anchors, cover flags and image style stay open. |
| ADR 0009 / 0010 | Accepted | Shared mapping logic stays free of `node:fs`; the desktop main process owns the native picker and writes. |
| [FORMAT.md](../../docs/FORMAT.md) | Current | No new book format, no hidden database. The migration record is derived data; losing it can only cost a re-import. |
| Constitution §2, §5, §7 | Current | Atomic writes, honest copy, and a temporary-library test for every file-writing path are non-negotiable. |

No new decision is created by this planning document. If a task needs a choice that is not in the register — especially an image page model or a durable report schema — add it as open, research it and record the outcome before implementing that task.

## Candidate files

Candidates only; this document changes no code.

- `packages/core/src/legacy.ts` and `packages/core/tests/legacy.test.ts` — shape recognition, per-book validation, preflight summary and selection model.
- `apps/desktop/src/main/legacy-import.ts` — staged publication, per-book recovery, cancellation points, report writer and removal action, through `Library` only.
- `packages/core/src/ipc.ts`, `apps/desktop/src/main/ipc.ts`, `apps/desktop/src/preload/index.ts` — preview, progress, cancellation and report channels.
- `packages/app/src/` — shared preview/selection/result surfaces behind a desktop capability.
- `docs/FORMAT.md` only if a stored archive or report file needs a format reservation; no silent new file kinds.
- `apps/desktop/tests/legacy-import.test.ts`, `packages/core/tests/`, `apps/desktop/src/main/smoke.ts` — synthetic fixtures, fault injection and the hidden journey.

## Verification approach

- **Synthetic only.** Fixtures are small generated exports with damaged books, duplicate titles, missing pictures, CRLF and `---` bodies, and unsupported data. No real backup, manuscript, credential, provider or device is used.
- **Boundary tests:** preflight writes nothing; a second run creates zero books and zero chapter files; a failed or cancelled staging run leaves no published book; a full/read-only library leaves existing bytes and mtimes untouched; report counts are recomputed from files on disk.
- **Interface tests:** selection changes the write set, cancel reports "cancelled before publication" only when nothing was published, and the report is reachable after restart.
- **Journey:** extend the hidden smoke run with a synthetic export and prove the files, the report and the removal action from disk. Packaging, native OS matrix and live-provider checks stay separate and are not claimed by this spec.

## Deferred scope

- Browser, mobile and glasses import: no native picker/atomic publication contract yet.
- Rich image pages, image style, current-version marking and cover include-in-export: blocked on D-181 and on a format home for page records.
- Bounded-memory streaming for very large exports: FR-035 asks for it; until an incremental parser exists, the honest behaviour is a size refusal, not an unproven claim.
- Any provider call, model adoption or automatic enrichment of imported prose: explicitly out of scope.
