# Architecture

AI Book Studio is one Electron application with a hard split between an untrusted interface and a
trusted file owner. The split is the architecture; everything else is detail.

```
┌──────────────────────────── renderer (sandboxed) ────────────────────────────┐
│  React 19 · Tailwind 4 · Liquid Glass tokens                                 │
│  Views: Welcome → Library → Workspace                                        │
│  Knows only window.studio.* (typed, promise-based)                           │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │ IPC (contextBridge)
┌───────────────────────────────────┴──────────────────────────────────────────┐
│  preload: the entire surface, ~40 lines, no logic                            │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │ ipcRenderer.invoke / webContents.send
┌───────────────────────────────────┴──────────────────────────────────────────┐
│  main process                                                                │
│   ipc.ts        Zod validation, Result envelope, error mapping               │
│   studio.ts     session: settings, current library, draft buffer             │
│   library/      format (markdown), atomic writes, paths, Library store       │
│   settings.ts   userData/studio.json (library root, window bounds)           │
│   drafts.ts     in-memory keystroke buffer, flushed on close and quit        │
│   recovery.ts   words a close or quit could not save, kept in userData       │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │ fs (atomic)
                          the author's chosen folder
```

## Why the renderer owns no files

Electron's renderer is a browser. Giving it `fs` would mean every XSS or compromised dependency can
rewrite the manuscript, and every typo in a path can land outside the library. Instead:

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- A strict CSP in `index.html`; no remote scripts, no inline handlers.
- Every mutation is a named IPC channel with a Zod schema. Path segments are joined by `safeJoin`,
  which rejects escapes from the library root.

The renderer says _what_ the author did ("save this chapter with this base version"). The main
process decides _whether_ that is allowed and _how_ it is written.

## The save protocol

The only interesting piece of concurrency in the app. Each chapter carries `version` (integer in
front matter) and the renderer holds the SHA-256 of the exact bytes it loaded.

1. **No-op.** Normalized text equals what is on disk → return the disk chapter unchanged. This makes
   autosave idempotent and stops version inflation from a stray keystroke.
2. **Someone wrote first.** Disk `version > baseVersion` → keep the author's text as a conflict copy
   and report `newer-version`. Never overwrite.
3. **Someone wrote elsewhere.** Disk bytes hash differently from the base hash → same treatment,
   reason `external-edit`. This catches sync providers, a second device, or a text editor.
4. **Clean.** Write the new file atomically, `version + 1`, `updatedAt` now, return the fresh chapter
   and hash. The renderer adopts both as its new base.

Writes are serialized per book (`serializeWrite`) so two rapid IPC calls cannot interleave a
read-modify-write. `writeFileAtomic` writes a sibling temp file, `fsync`s it, renames over the target,
retries once on Windows sharing violations, and best-effort fsyncs the directory.

A conflict is a feature, not an error: the UI keeps the author typing, shows what happened, and
offers "Show the saved copy" and "Load the version on disk".

`book.json` has no version, and many writers share it: the Story Bible, the settings, the agent's
book tools, the toolkit and other devices. So its editors send `books.edit`: only the fields they
changed, each with the value they started from. `LibraryService.editBook` reads the file again under
the same per-book lock and merges three ways (`library/book-merge.ts`): objects per key, `characters`
and `memories` per record id. It rewrites only the parts that changed, commits only while the file
is still the read (a sha256 expectation, retried on a fresh read), and where another writer changed
the same part keeps their value and writes the editor's whole version to `conflicts/` as a `.json`
copy. `updateBook` replaces whole fields and is left to callers with no earlier read, such as the
legacy import; it too leaves untouched parts as written.

## Catalog versus truth

`library.json` is a cache of book summaries so the library screen can paint before parsing every
file. It is written best-effort after mutations and never read as a source of truth: `listBooks()`
scans `books/*/book.json` and reads the headers it needs. If the file is deleted, nothing is lost and
the next write recreates it. The same rule will govern the planned SQLite index (search, chat
history, usage): derived, rebuildable, disposable.

Chapters are read fully on demand. A 100k-word book is a few megabytes of Markdown; this is fast
enough, and it keeps the format explainable. The index exists for queries, not for editing.

## Failure behavior

- Every IPC result is `{ ok: true, data }` or `{ ok: false, error: { code, message } }`. Codes:
  `not-found`, `invalid`, `format`, `newer-schema`, `io`, `internal`. The renderer surfaces
  `message` in a notice; it never sees stack traces.
- A damaged, half-synced or newer `book.json` does not crash the library and does not hide the book:
  `listBooksWithIssues()` returns it as a `BookReadIssue` (`newer-schema`, `syncing` or `unreadable`,
  with no parser text), and the grid shows a card that says why it cannot open and offers to show its
  folder. The reason is worked out only after the read fails, so healthy books cost nothing more.
- A chapter with no front matter is read using a deterministic fallback identity derived from its
  filename, then healed on the next save. Prose is never rejected for lacking metadata.
- `schemaVersion` newer than the app → refuse with "This library was written by a newer version of
  Open Book Studio. Update the app to open it." Refusing loudly beats corrupting silently. Every write
  into a book checks first (`library/schema-guard.ts`, inside `serializeWrite`, the image store's and
  the thread store's writes), so a book another device upgrades while it is open is never written.
- Closing the window or quitting first asks the window for its newest text, which the open editor
  saves through the normal path, then flushes the draft buffer through the normal save path (and
  therefore through the conflict protocol), once, before the window closes. The editor sends its
  draft copy only after a 300 ms pause, so without the ask the last keystrokes would be lost; a window
  that does not answer within 1.5 s leaves the drafts already held as the fallback.
- When that flush cannot write a chapter (a full disk, a read-only or locked folder, a missing file, a
  renamed library), nothing is dropped. The editor whose own save failed hands its newest text to the
  draft buffer; each draft the library refuses is written atomically to `recovery/` in the profile,
  never the library (`docs/FORMAT.md`, "Words kept after a failed close or quit"); then the author
  chooses in a native message box: keep the studio (or window) open, which keeps retrying, or leave
  with the words kept. When even the profile refuses them, the leave button says the words will be
  lost. A hidden run logs the counts and the reason instead of asking. The next time the book opens,
  the workspace offers each kept copy: restoring goes through the checked save, and discarding asks.
- A failed save shows the main process's reason in the save status, keeps the text in the editor, and
  tries again after 2 s, 5 s and 10 s, then every 30 s while the text is unsaved; the status says when a
  retry lands. A conflict is never retried, because the author resolves it. The one library message
  that names a chapter by its id (its file is not where the book expects it) reaches the author through
  `plainSaveReason` (`packages/core/src/library/errors.ts`) instead; agents and logs keep the original.

## Sync without a server

The library is designed to live inside a folder the author already syncs: iCloud Drive, Google Drive,
Dropbox, a NAS, or a USB stick. The app never talks to a provider and never holds OAuth tokens.

- Writes are atomic renames, so a sync client sees either the old file or the new one.
- `version` and the content hash detect concurrent edits that the provider merged badly.
- A sync tool's copy of a chapter (iCloud ` 2`, Google Drive ` (1)`, Dropbox "conflicted copy",
  Syncthing `.sync-conflict-`) is detected by name, and any other second file with a chapter's `id`
  by ranking the names; either way it is listed as a conflict copy and never read, written or trashed
  as the chapter (FORMAT.md, "Copies of a chapter"). The ranking is names only, so every device picks
  the same file and a save never moves the chapter to its copy.
- `.studio/device.json` gives each machine an id, so a conflict copy says where it came from.

This is the weakest link by nature — file sync is not a transaction log. The design goal is not to
prevent divergence but to make it visible and non-destructive.

## Processes and lifecycle

`apps/desktop/src/main/index.ts`:

1. Read test flags (`STUDIO_TEST`, `STUDIO_HEADLESS`, `STUDIO_SMOKE`).
2. Request the single-instance lock. A hidden test run requests it only when it has its own
   `STUDIO_USER_DATA` profile, where the lock lives. A refused copy quits before step 3; the copy
   that holds the lock brings its window forward, creating it again if it was closed, and tells the
   author (002 FR-069).
3. `whenReady` → load settings → `Studio.restore()` (reopen last library, remembering failure rather
   than crashing) → register IPC → build the menu → create the window.
4. Window: 1440×900, min 1024×700, `hiddenInset` title bar on macOS with insets for the glass header,
   restored bounds, denied window opens, external links to the system browser.
5. `close` / `before-quit` send `drafts:flush-request` to the window, wait for the preload bridge's
   answer on `drafts:flushed` (at most 1.5 s; always sent, even with no editor open), flush drafts once,
   keep what could not be saved in `recovery/`, and ask before going when anything was kept
   (`exit-guard.ts`). A quit decides before it stops the control plane, so an author who keeps the
   studio open keeps it too; a second quit or close while the question is open waits for it; and the
   window a quit then closes is not flushed a second time.
6. `StudioWindows` (`windows.ts`) brings the one window back or makes it again, for the notification's
   click, a second copy and the dock's `activate`. When a background turn's window closes, its
   conversation and the chapter that was open are remembered, and the next window made opens on them
   once, through `app:open-conversation` (017 FR-012) — whether the turn is still running or has since
   finished, failed or paused for approval. A window made with nothing remembered opens on the
   library.

The menu is deliberately small: File → Open library…, Close window, Quit; standard Edit, View and
Window menus. Features arrive as interface, not as menu items, unless they are genuinely global.

## The writing agent

The writing agent runs in the main process. The boundary is:

- Provider calls happen in the main process (no CORS, no exposed key, streamed to the renderer over
  IPC events). The renderer never sees the key, only connection summaries.
- The key lives in the OS keychain via `safeStorage`, not in `localStorage` (the earlier studio's mistake).
  On macOS the ciphertext is `<userData>/credentials.json` (`0600`) and the master key is the
  `<app name> Safe Storage` login-keychain item. Settings shows a non-secret status and a **Check
  keychain** probe. The unlock and test runbook is [`KEYCHAIN.md`](KEYCHAIN.md); it is the legacy
  keychain, not the Data Protection Keychain or Touch ID.
  The browser build uses an origin-scoped IndexedDB vault with an explicit disclosure; it makes no
  keychain or encryption claim. Browser OpenRouter sign-in uses a same-origin popup with PKCE, checked
  state and a single-use code exchange; the verifier stays in the tab's sessionStorage.
  `ProviderService` is the only desktop reader; `transport.ts` is the only module that constructs
  provider SDKs.
  Provider names and connection ids use shared Zod schemas at the IPC boundary. The credential file is
  `0600`, checked and repaired at startup, and a test scans settings and the library for the plaintext secret.
- Each turn records its provider, connection label, model id and provider-reported token/cost totals in
  `.studio/usage/<bookId>.jsonl`. The conversation shows the connection and model when it changes
  between turns.
- Tool calls map onto the same `Library` methods the UI uses, so an agent edit obeys version checks,
  atomic writes, limits and conflict handling exactly like a human edit.
- Every agent turn that changes chapters records one checkpoint under `books/<id>/.studio/checkpoints/`,
  rewritten after each change it makes, so one undo reverts the whole turn (see `docs/FORMAT.md`).

## Multi-target: core, ports and adapters (in progress)

ADR 0009 turns Electron from the owner of the library into one storage adapter so the same product
can run in a browser. The shared service, the desktop adapter, the browser adapters and the portable
archive have landed; the real-browser folder-picker matrix and the shared UI extraction remain.

- `packages/core/` — schemas, Markdown format, library rules, conflict policy and agent tools. It imports
  no `node:` or DOM APIs. `LibraryService` owns checked saves, conflict copies, trash, search and the
  derived catalog, and is tested against an in-memory port.
- `packages/core/src/agent/` — canonical `AgentMessage`/`AgentPart` schemas and the port-backed
  `ThreadStore`. Conversations live under `books/<bookId>/threads/`; AI SDK `ModelMessage` and
  `UIMessage` conversions stay at the runtime edge (ADR 0013).
- `packages/ui/` — shared primitives, class utilities and the design system stylesheet: `Button`,
  `Dialog`, `Brand`, `Notice`, `cn`, `styles/base.css` and the generated tokens.
  `apps/web/check/gallery.html` is the light/dark visual check.
- `packages/app/` — the shared studio shell: `App`, views, product components, hooks and renderer
  utilities. The desktop renderer keeps a one-line `App` re-export; the web imports the package
  directly, and the `@renderer` alias is gone from both build and typecheck configs.
- `packages/core/src/library/port.ts` defines the target-neutral storage contract; `packages/core/tests/library-service.test.ts`
  is the conformance suite for compare-before-write, byte isolation, safe paths, conflicts, trash and injected failures.
- `apps/desktop/src/main/library/fs-port.ts` — Node filesystem adapter: atomic rename, directory `fsync`,
  device identity, and a recursive watch on `books/` and `.studio/trash/`. `ChangeBatcher`
  (`library/changes.ts`) debounces watch events into one `library:event` and keeps only another
  writer's changes: it never reports the studio's own atomic temp files, matched by the exact name
  `writeFileAtomic` gives them, and drops a path whose bytes are still what the studio last wrote there.
  `library/own-writes.ts` holds that record, noted by `writeFileAtomic`, the port's moves and removals
  and the checkpoint store, so a save, a Story Bible, settings or image change and an agent turn are
  all recognised by their bytes rather than by a time window. What remains is announced however soon
  it follows a local save, and the workspace offers a refresh that flushes unsaved text before
  remounting the editor. The studio's own changes reach the open editor from the surface that made
  them: the workspace reloads after a turn or an undo from the chat or the ambient strip, and after a
  turn that failed once it had changed a chapter, and remounts the editor only when the open chapter's
  words or title are no longer what the editor last loaded or saved. A file whose front matter alone
  moved on, as a move leaves it, becomes the editor's base instead (`EditorHandle.rebase`), so unsaved
  words stay and save normally. A move from the rail, the keyboard or a drag runs with the editor's
  saves held (`EditorHandle.hold`) and rebases the same way. In the library, a move rewrites only the
  chapter files it shifts (`library/order.ts`), with one catalog rebuild. Writes the studio makes for the toolkit's control plane or the phone bridge
  run outside that record, so the window hears about them too. The save-time hash check remains the
  final guard. The main process keeps the draft buffer, keychain and single-instance lock.
- `apps/desktop/src/main/library/store.ts` is now a thin desktop facade over the shared service; the
  renderer contract and IPC envelope are unchanged.
- `apps/desktop/src/renderer/` — interface through the isolated preload bridge; no Node/filesystem access.
- `apps/web/src/storage/` — the directory-handle port shared by a picked folder and OPFS, folder access,
  IndexedDB handle storage, capability detection and cross-tab Web Locks (spec 010). The adapter writes
  through a swap file, re-checks the target hash before the commit point and verifies the read-back.
  Archive download/upload is in `archive-io.ts`; `apps/web/tests/storage/` covers save failures, picker
  cancellation, permission mapping and draft buffering. The real-browser folder-picker matrix remains.
- `apps/web/` is the static browser shell: Vite builds the real renderer (currently through an `@renderer`
  alias to the desktop app) over the browser storage adapters. The hidden web smoke covers origin storage,
  create/save/reopen, build metadata, a stale-save conflict and a portable archive export. Shared UI
  extraction into `packages/ui` remains.
- `apps/mobile/` is the Capacitor 8 iOS shell. `webDir` is `../web/dist`, so `cap sync` ships exactly the web build; `scripts/run-sim.sh` builds and launches on a simulator. Safe-area padding lives in the shared `base.css` `#root`, not in the shell.

The practical consequence today is to keep new logic independent of `node:fs` and to add any required
filesystem primitive to the port rather than calling Node from a new module.

## Sync journal and drift detection

The sync baseline is device-local at `.studio/sync/<deviceId>.json`; it is excluded from archives and
safe to delete.

- `packages/core/src/sync/scan.ts` enumerates `books/**` and `.studio/trash/**`, probes provider
  placeholders before reading, and reads book schema and chapter identity from the bytes it hashes.
- `packages/core/src/sync/detector.ts` is read-only. It classifies remote changes, both-changed, renames,
  deletions, conflict copies, placeholders, unreadable files and newer schemas. Trash is not a rename
  destination: a chapter moved there is a deletion.
- `packages/core/src/sync/journal.ts` writes atomically and turns a missing file into a tombstone. A
  copied, corrupt or foreign-device journal is treated as no baseline and produces a warning.
- `apps/desktop/tests/sync/` is a two-system harness. Ten scenarios cover clean and concurrent edits,
  offline delivery, deletion, placeholders, torn copies, corrupt journals, repeated scans, provider
  conflict copies and renames. Every one asserts the report and that author bytes survive.
- Own writes note themselves into the journal at save time (`commitText`, trash moves, the thread
  and image stores, and the agent's checkpoint store through `Library.noteOwnFiles`), so the next scan
  reads them as local. Notes, the first baseline and an accepted review update the journal one at a
  time per library (`updateSyncJournal`), so two at once cannot drop each other's paths. The first
  scan on a fresh library records the baseline; a corrupt or newer journal is never overwritten by a
  scan.
- The drift report dialog (`DriftReportDialog`) opens from the main-process scan on library open
  and on throttled window focus, plus an on-demand check and a Settings section with the scan
  interval. Review is required before the baseline advances; every resolution reuses the existing
  save, conflict-copy, archive and draft paths.

The app lock is not built. `.studio/device.json` inside a synced folder is the open D-124 question:
a provider can copy the identity, and two devices sharing one copied file now share a journal too,
so the authoritative device id should move to the host profile.

## Testing seams

- The current `Library` implementation still uses `node:fs` and is tested directly in
  `apps/desktop/tests/library.test.ts` with temporary directories.
- `packages/core/tests/library-port.test.ts` tests the new port contract and in-memory implementation.
- `smoke.ts` drives the built app in a hidden window: preload surface, fixture library, opening a
  book, typing and autosave to disk, the close-and-quit flush of words typed a moment earlier, the
  same flush with the book folder made read-only (the words kept in the run's profile with the chapter
  file unchanged, the reason in the save status, offered when the book reopens and restored as the next
  version), own writes staying quiet and an outside edit right after a save being announced, chapter
  reorder and build metadata. `scripts/smoke.mjs` builds a throwaway profile so it never touches the
  author's library.
- `apps/desktop/tests/recovery.test.ts` and `failed-save.test.tsx` cover the recovery store, the exit
  question and the failed-save status: a read-only folder and a stubbed full disk at the library, the
  author staying or leaving, a hidden run, a close and a quit at once, the retry schedule, and the
  workspace's offer, restore, conflict copy and confirmed discard.
- `apps/desktop/tests/editor-sync.test.tsx` mounts the real workspace, editor, chat and ambient strip
  over a real library in a temporary folder: turns and undo from either reach the open editor, an
  outside edit right after a save is announced, and a quit 50 ms after the last key saves it. `apps/desktop/tests/own-writes.test.ts`
  runs the real recursive watch over a temporary folder.
- `apps/desktop/tests/move-open-chapter.test.tsx` does the same for moves: the rail's button, ⌘⌥↓ and
  a drag, words typed while a move is on its way, and agent turns that move or merge the open chapter
  all end in ordinary saves. `apps/desktop/tests/chapter-move.test.ts` counts what a move in a
  300-chapter book writes and reads, and cuts moves short after every file to show the order that is
  read back and repaired.
- `apps/desktop/tests/manuscript-editor.test.ts` renders the real editor under happy-dom and Testing
  Library for the debounce and conflict states. `apps/desktop/tsconfig.json` declares the `@renderer`
  path so Bun resolves the renderer modules outside Vite.
- `apps/web/tests/storage/` covers the directory-handle port, save failures, folder picker/permission
  mapping and draft buffering with fake handles. `scripts/web-smoke.mjs` drives the built web shell in a
  hidden Chromium window through origin storage, save, reopen, build metadata, a stale-save conflict and
  an archive export.
- `data-testid` hooks exist on the structural nodes the smoke test needs; they are not a general
  invitation to test implementation details.

## Known debts

- No SQLite index yet (spec 002); `listBooks` re-reads every book.
- The real-browser folder-picker/permission matrix and the full Playwright run are not done (spec 010
  T013/T027); the shared shell and stylesheet now live in `packages/app`/`packages/ui`.
- No component tests; UI is covered by the smoke run only.
- Single window, no tabs, no multi-library switching without reopening.
- Autosave debounce is 700 ms with a draft buffer behind it, and one save runs at a time. The editor
  keeps a per-chapter in-memory undo/redo history; it is not persisted across relaunch.

## Voice dictation

Dictation is a desktop capability with one provider path:

- `packages/core/src/providers/speech.ts` owns the Meta contract: `POST /v1/asr/transcribe`, the
  `muse-voice-transcribe-1.0` model, the `request` JSON part plus the `audio` WAV part, the 32 MB and
  ten-minute caps, and the WAV header/duration checks. It is pure and has no key.
- `apps/desktop/src/main/voice.ts` selects a Meta connection, reads the secret in main, posts the form
  and normalizes provider errors. The renderer sends an `ArrayBuffer` over IPC; it never receives the
  secret or the raw provider response.
- `packages/app/src/lib/audio.ts` decodes the `MediaRecorder` blob, mixes to mono, resamples to 16 kHz
  and writes 16-bit PCM WAV in memory. `useDictation` owns the microphone lifecycle and the ten-minute
  cap. `VoiceButton` shows the recording timer and the transcription state.
- The transcript enters `ManuscriptEditor` through the same `applyText` path as typing, so the draft
  buffer, debounce, version check and conflict copy are unchanged. A failed request changes nothing.
- The web build returns a desktop-only refusal until Meta browser access is verified (D-127).

## Background turns and notifications

The Electron main process already owned the turn; `AgentTurnInput.background` makes the author's
intent explicit. `AgentRuntime` calls an outcome callback after `done`, `error`, `stopped` or an
approval pause. `BackgroundNotifier` decides whether the author can see the window, shows a native
notification with the book title and a short preview, sets the dock badge and focuses the existing
window on click. A paused destructive tool is reported but never approved automatically. A hidden run
(`STUDIO_TEST=1` without `STUDIO_VISIBLE=1`, or `STUDIO_HEADLESS=1`; `launch-mode.ts`) never posts
to the desktop: it logs the title and body as `[notification] would post {…}` instead.

A background turn uses the same thread, checkpoint and usage stores as an interactive one. Closing the
window on macOS leaves the process alive; quitting the app stops all work. The web build does not
promise background execution.

## Local backend and agent toolkit

`apps/desktop/src/main/backend.ts` is the studio's local control plane for the standalone toolkit. It
starts after `Studio.restore()` in a normal launch and stops in the `before-quit` chain. It binds
`127.0.0.1:0`, generates a 256-bit token, writes `~/.ai-book-studio/backend.json` with mode `0600`, and
refuses browser origins, non-loopback hosts and requests without the bearer token. It reads and writes
only through `Studio.requireLibrary()`, so the library service remains the single writer.

`apps/toolkit/` is a workspace package with a `bookwriter` bin. `backend-client.ts` resolves the
locator (flags, environment, then the owner-only file) and issues bearer requests. `cli.ts` exposes
`info`, `books`, `read`, `search`, `conflicts`, `create-chapter`, `save` and `mcp`. `mcp.ts` is a
newline-delimited JSON-RPC 2.0 server over stdio with read tools by default; `--allow-writes` adds
`create_chapter` and `save_chapter`, and a save always carries the version and hash from the read.
Writes therefore reach the normal conflict path instead of bypassing it.

The toolkit has no Electron dependency, no provider key and no model calls. Closing the app closes the
backend. Remote access is deferred by D-129.

## Illustrations

`packages/core/src/images/` owns the image format and the only image writer:

- `schema.ts` defines the versioned `images.json`, the image record and real byte inspection for
  PNG, WebP and JPEG. The manifest, not a client MIME header, decides the extension and dimensions.
- `store.ts` writes the image file first and the manifest second through `LibraryPort`, serializes
  writes per book and removes a new file when the manifest commit fails. Attaching a chapter clears the
  previous attachment in the same commit; removing moves the file to the library trash.
- `apps/desktop/src/main/images.ts` calls Meta's OpenAI-compatible
  `POST /v1/images/generations` with `muse-image-1.0`, `b64_json` and PNG output. It returns bytes and
  provenance; the IPC handler writes through `ImageStore`. The flat cost is `$0.01` per successful
  image and is shown before the request.
- `IllustrationDialog` owns the prompt, shape, estimate, preview and saved-image list. The attached
  image is rendered below the chapter and embedded in DOCX with its prompt as the caption.
- The browser build returns a desktop-only refusal until Meta browser access is verified.

The image folder and manifest are ordinary author files, included in the portable archive by the
normal recursive walk. No image is stored in `book.json`, the catalog or the app profile.

## SAM 3.1 cutouts (removed, D-158)

**Removed from the build on 2026-11-04.** A live request reached Meta and was accepted — `200`,
`status: completed` — and came back with no records and no usage, on real and synthetic images alike,
in the shape Meta's own segmenting guide documents. The studio cannot fix that from its side, so the
cutout was retired and then removed: the Illustration dialog offers no cutout, there is no
segmentation channel or service, the live check has no SAM step, and the desktop no longer ships
`@meta-sam/parser`. Spec 020 and [`research/live-meta-2026-10-26.md`](research/live-meta-2026-10-26.md)
record what was tried.

A book saved by an earlier build may still hold a `cutout` image record with `cutoutOf`. It reads,
shows and exports like any other character image, and the image store never writes a new one
(`docs/FORMAT.md`).

## Provider compatibility and the Contributor model

`packages/core/src/providers/compatibility.ts` holds the provider-neutral model facts and the
Contributor policy. `apps/desktop/src/main/agent/transport.ts` is the single translation seam:
`modelFor(credential, modelId)` maps every `ProviderId` to an AI SDK `LanguageModel` through a
`Record<ProviderId, Adapter>`. The runtime, tools and tests never import a provider SDK or branch on a
provider.

`ProviderService.models` applies known presets after parsing a provider catalogue. For Meta this fills
the Muse Spark 1.3 Contributor facts the model list omits: 1,048,576 context, tools/images, $0.10 input,
$0.002 cached input, $0.20 output, `minimal`–`xhigh` reasoning and `trainingOnData: true`. Standard
1.3 has its own non-training preset.

Contributor consent is per book. `BookMeta.allowContributorTraining` defaults to `false`; the model
picker shows the training warning and requires a checkbox, and `AgentRuntime.start` refuses a
contributor model before it reads a credential or sends a request. Contributor is for the synthetic
fixture and public-domain testing only; the author’s manuscript must stay on Standard.

## The ambient agent

The chat panel is for talking to the agent. The rest of the time the studio should know where the
author is without being asked, and be able to say it.

`packages/core/src/agent/ambient.ts` is that contract, and it is **pure**: plain facts in, one small
object out. It holds the book, the chapter, the progress, what the agent last changed, whether it is
working, the actions the studio offers, and one line written to be *heard* rather than read.

Three surfaces render the same object, which is what stops them drifting apart:

| Surface | Renders it as |
| --- | --- |
| The desktop's minimal mode | A strip at the bottom of the workspace, spoken through the voice pipeline |
| The glasses page | A 600×600 display, with the line, the passage and four buttons |
| The browser build | The same strip, computed in the renderer from the library it already has |

`apps/desktop/src/main/agent/ambient.ts` assembles it from the library, the undo checkpoints and the
newest conversation. It asks the runtime whether the agent is working, so `working` is true while a
turn runs and Stop is offered only when there is something to stop.

The verbs the status offers are the studio's own: `read_aloud`, `keep_going`, `stop`,
`next_chapter`, `undo`, `where_am_i`. Every surface that draws one must be able to perform it. That
rule is why two routes exist that would otherwise not: an action a wearer can see and press has to
do something.

- `GET /v1/books/:bookId/ambient` — the status, on the control plane and on the bridge.
- `POST /v1/books/:bookId/turn` — run a turn and wait for the answer.
- `POST /v1/books/:bookId/undo` — undo the agent's last turn, or, with `{ "turnId" }`, that turn only
  while it is the newest (`409` otherwise).
- `POST /v1/books/:bookId/stop` — stop it if it is working.

The MCP server exposes the same four as `studio_status`, `studio_ask`, `studio_undo` and
`studio_stop`. The status is readable on a read-only server; the three that change the book need
`--allow-writes`.

## The voice pipeline

Listening and speaking are different providers with different contracts, so they are different
modules: `packages/core/src/providers/speech.ts` listens, `tts.ts` speaks. The pipeline is the two
either side of the agent.

Both supported voice services use OpenAI's `audio/speech` shape — OpenAI directly, and OpenRouter.
A free model can make a check that runs on every change cost nothing, but neither a model's `:free`
suffix nor an old catalogue entry proves it is currently offered: verify availability at runtime
with `LIVE_PROVIDER_TESTS=1 bun run live:free`, which reads the model catalogue once. A named
`LIVE_FREE_MODEL_ID` is only available if the probe's selected id matches the request; on the current
`main` probe the code can still select a different free model when the named one is absent (PR #163
proposes refusing that substitution), so read the selected id rather than assuming a name is honoured.
A real opt-in run on 2026-11-28 against an integrated candidate that already refuses substitution
read 476 models with 13 free; `fish-audio/s2.1-pro-free:free` was not in the catalogue and that probe
blocked instead of reporting another model as available. No inference was made and 0c was spent under
a 1c cap. One request carries a few thousand characters
and a chapter is longer, so the text is split at sentence boundaries, sent in order, and the audio
joined back into one sound. `SpeechService` wraps a provider that answers with raw `audio/pcm` in a
WAV header so the renderer still plays one thing. [`VOICE.md`](VOICE.md) has the detail.

## The bridge to the phone

The control plane listens on the loopback, which is right for the command line and wrong for a
phone. `apps/desktop/src/main/bridge.ts` is a second, much smaller listener: it binds one named
local address rather than every interface, needs the same per-run token, refuses browser origins,
and serves five things and nothing else — the ambient status, a turn, a tool call, an undo and a
stop.

It is off until the author turns it on, in the Agent panel. That panel shows the address and the
token to put in the phone app.

`scripts/bridge-probe.mjs` proves it the only way that counts: the app runs headless with the
bridge on, and **a separate process** speaks to it over the local network.

## The glasses page

`apps/desktop/src/main/glasses/index.html` is one file, served by the studio itself at `/glasses`,
so it is the same origin as the API — no cross-origin request, no CORS, no public host, no
certificate. The page holds no prose and no token; the token travels in the URL fragment, which a
browser never sends to a server.

It is written to the hardware's rules rather than a browser's: 600×600 with no scrolling, a dark
background because the display adds light rather than blocking it, the D-pad moving focus in a ring,
and every word also visible because someone who cannot hear still needs it. The studio's own read
tools are registered with the browser's model context, so an assistant on the glasses can call them
by voice — and every one is also reachable by hand.

What a Web App cannot do is reach a private network: it must be loaded from a public HTTPS URL, and
an HTTPS page cannot fetch `http://`. So the page is proven in a browser at 600×600 by
`scripts/glasses-check.mjs`, and the author's own book reaches the glasses through the phone, in the
Device Access Toolkit slice.
