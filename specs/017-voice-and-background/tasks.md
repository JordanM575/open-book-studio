# Tasks: voice notes and background runs

**Spec:** [spec.md](spec.md) · **Plan:** [plan.md](plan.md)

Tasks are ordered. `[P]` means it can run in parallel with the other `[P]` tasks in the same phase.
A task blocked on an open decision must not start until it is accepted.

## Phase 1 — Speech contract

- [x] T001 Add `packages/core/src/providers/speech.ts`: Meta endpoint and model constants, WAV header
  and duration validation, multipart request construction, response parsing and typed transcript.
  Export it through `./providers/*`; cover valid, truncated, stereo, wrong-rate and non-WAV input.
  `speech.test.ts` has 12 cases; `speechForm` sends the documented `request` JSON and `audio` WAV parts.
- [x] T002 Add `VoiceService` in `apps/desktop/src/main/voice.ts`. Select the first Meta connection,
  read the secret only in main, post the form with a timeout, normalize provider errors and return the
  transcript plus duration. `voice-service.test.ts` covers the form, auth mapping, non-WAV refusal and
  connection selection with a memory vault and a mocked `fetch`.

## Phase 2 — Microphone and editor

- [x] T003 Add `packages/app/src/lib/audio.ts`: decode a recorded blob, mix to mono, resample to
  16 kHz, encode 16-bit PCM WAV. `audio.test.ts` covers the header, sample conversion and linear
  resampling without a browser.
- [x] T004 Add `useDictation` and `VoiceButton` with idle, requesting, recording, transcribing and
  error states, a 10-minute cap and a visible timer. The button is unavailable in the web build with
  the desktop-only reason.
- [x] T005 Insert the transcript at the textarea selection through the existing `applyText` path.
  The pure insertion logic is in `voice-text.ts` and tested for spacing, punctuation, selections and
  silence; the editor keeps the caret and marks the chapter dirty.

## Phase 3 — IPC and builds

- [x] T006 Add `IPC.voice.connections` and `IPC.voice.transcribe` to the core contract, preload,
  desktop handler and browser refusal. The desktop handler validates the connection id, audio size,
  language list and keyword list with Zod before the service.
- [x] T007 Add the macOS microphone usage string to `electron-builder.yml`, the audio-input
  entitlement and a main-process permission handler that allows only audio capture.

## Phase 4 — Background turns

- [x] T008 Add `background?: boolean` to `AgentTurnInput` and an outcome callback to `AgentRuntime`.
  The callback fires after `done`, `error`, `stopped` and an approval pause; the existing event stream
  is unchanged.
- [x] T009 Add `BackgroundNotifier`: notification copy, visibility decision, dock badge and
  focus-on-click. `background-copy.test.ts` covers the copy, preview, approval and stop rules.
- [x] T010 Wire the notifier in `index.ts` and add a per-turn "Background" control to `ChatPanel`.
  The control resets after each send and is not persisted on the book.

## Phase 5 — Evidence and docs

- [x] T011 Add the voice/background sections to `docs/ARCHITECTURE.md`, the audio decisions to
  `docs/DECISIONS.md` (D-125–D-127), the spec link to `specs/README.md` and the changelog entry.
- [x] T012a Dictation with a real recording: the check speaks a known phrase, converts it to the
  16 kHz mono WAV Meta accepts, and transcribes it. The transcript matched all nine words. Recorded in
  `docs/research/live-meta-2026-10-26.md`.
- [ ] T012b The rest of the manual pass: deny the microphone once, force a 401, close the window
  during a turn and confirm the notification and the stored thread. Pending: a notification pass
  needs a signed or locally permitted macOS app and a person at the machine.

## Dependencies

- T001–T011 are complete and need no live Meta key; the automated suite covers the contracts.
- T012 needs a Meta key and macOS notification permission.
- Realtime dictation, diarization UI and browser dictation wait for D-125–D-127.

## Hands-free follow-through — D-200 / ADR 0021

Existing checked rows describe their original slice. T012a used generated known audio, not a person
using a microphone. New work does not close 038 T022 or the remaining manual/device gates.

- [x] T013 Add pure explicit-session, bound-target, command/confirmation and interruption reducers.
  `packages/core/src/voice-session/` contains the unmounted immutable reducer, pinned route/scope
  generations, exact named readbacks, correction/stop/settlement gates and 037 answer-intent projection.
  Its local README specifies trusted host ownership and integration requirements; no runtime authority
  or actual track/transport stop is claimed by an effect description.
  Independent-review correction adds permission/stop ordering, bounded attributable failed receipts
  with exact explicit acknowledgement, and playback completion independent from display status.
 144 pure tests pass; fresh exact-head correction review remains required before integration.
- [x] T014 Add bounded injected PCM/VAD segmentation, preroll/end-silence and one-STT backpressure tests.
  Synthetic tests cover the 1.2s/250ms/60s defaults, bounded reads/PCM, explicit held state, exact
  unconsumed suffix, noise/silence, stale results and never-settling slots. The injected classifier
  is not a certified acoustic detector; actual host intake/echo/local-engine qualification remains.
- [x] T015 Add pure trusted-main-frame/audio-grant predicates; wire both permission handlers under one owner.
  Pure `permission.ts` and synthetic sender/frame/origin/audio-only/expiry tests are implemented.
  The desktop host now owns both Electron handlers in `apps/desktop/src/main/voice-permissions.ts`.
  It derives the renderer origin from the real packaged `file://` or dev-server load path, denies
  missing/ambiguous sender, frame, origin and media facts, and preserves trusted audio-only
  push-to-talk without creating a grant. An in-memory exact hands-free grant (injected clock,
  register/replace/revoke/clear, window-close/quit revocation) is checked through pure
  `permitsAudio`/`activeAudioGrant`; 37 synthetic host tests pass. Actual OS grants/microphone,
  mounted hands-free capture, owned-track stop and T022–T024 remain unclaimed.
- [x] T016 Add host-owned cancellable STT/TTS request IDs, per-chunk route checks and honest unknown-charge state.
  Partial: monotonic operation and chunk ids, one-slot backpressure, an exact session, route and
  permission recheck immediately before each dispatch, and honest success, refusal, failure,
  cancellation, unsent, reported and unknown charge remain in the pure ledger. The desktop host now
  keeps a main-process registry of those ids. Cancelling before a request is sent releases the slot
  and records it as unsent. Cancelling after it was sent aborts only the local request, keeps the
  slot until the local outcome is recorded, and leaves an unknown charge unknown. A second cancel
  and an unknown id change nothing. A late success or failure is recorded as a cancellation and
  does not release a newer request. Desktop IPC and the preload bridge expose that local cancel.
  The browser build refuses it. Existing dictation and speaking calls are not routed through the
  registry. Nothing here shows that a remote provider observed the cancel, and there is no live
  call or device evidence. This task stays open.
  Record (2026-11-20/21): delivered and merged. PR #122 merged as
  5799142c8437b725a43984f02f9636ff5631a5e8. Independent exact-head build review ACCEPTed at
  14e6ba7450ee0858e091fa03ac2fbfc74df88ecd (+4319/-603, 36 files); its re-run of the focused suites
  in a temporary sibling copy passed 413/413 (voice-session 171, voice-cancel-registry/-ipc/
  -request/-service/-transport 56, speech/dictation-hook/ambient-panel/voice-receipt/
  voice-cancel-journey 118, ipc-handlers + browser-api 68), `tsconfig.node.json` clean,
  `tsconfig.web.json` exit 1 with only the known pre-existing WorkspaceView TS2322
  (`BoundChapterHistoryApi | null` vs `ChapterHistoryApi`). Independent merge review ACCEPTed at
  3cf4e48 (read-only): 35 of 36 merged files blob-identical to the accepted build, `CHANGELOG.md`
  the sole difference (union of both parents, intact), no task box moved vs origin/main, the only
  checkbox delta vs the accepted head being 039 T005 `- [ ]` -> `- [x]` arrived byte-identical from
  origin/main. What landed: host-minted public operation ids (minted before any route resolution;
  the renderer never sees the internal ledger id), reservation-before-mint with a bounded
  reservation set, per-send/per-chunk route rechecks (saved selection, connection, provider/model/
  voice, endpoint identity `endpoint:<sha256[:16]>`, host revision bumped on every voice-settings
  write and connection removal, session token and permission) that refuse with zero provider calls,
  typed success/refusal/failure/cancellation outcomes, honest none/reported/unknown/mixed charge
  states (a reported zero renders as `Provider-reported cost: $0.00.`; unknown never renders as
  zero), an additive `voice.operation` IPC channel plus `voice:operation-event` and a browser-build
  refusal, renderer Stop controls and `role="status"` receipt lines (`voice-receipt` /
  `ambient-voice-receipt`). No persistence was added: receipts are memory-only and a restart
  honestly forgets them. Disclosed deviations, all judged benign by review: the `live-checks.ts`
  signature-only adaptation for the manual diagnostic; the `ipc-handlers.test.ts` migration to the
  scope contract; the one-line tsconfig include/exclude for the new DOM journey test; and the
  `stateOf` type-narrowing helper in `voice-request.ts`. Non-blocking notes carried forward: stale
  `refuse` doc comments in `transport.ts`/`voice-cancel-registry.ts`; `use-speech` has no
  pre-`starting` cancel-arm path (guarded by UI phase; the token guard still applies); the
  `voice.cancel` legacy fallback without an owner check when no request host is attached; and
  `VoiceCancelRegistry.view()` mints a fresh `viewRevision` per call. Evidence is synthetic-only:
  fake mic/recorder, in-memory vault, scripted fetch; no live provider, microphone, device,
  packaged app or real manuscript was exercised or claimed. 038 T022 stays unchecked and out of
  scope; T017-T024 remain open.
- [ ] T017 Mount session/transcript/correct/confirm/stop controls with actual Discuss/book/chapter/thread binding.
  Partial: the Discuss panel mounts an explicit hands-free bar and a host-neutral controller
  (`packages/app/src/lib/hands-free.ts`, `components/HandsFreeBar.tsx`,
  `hooks/use-hands-free-session.ts`). It composes the T013 session reducer, the T015 grant predicates
  and the T016 transport ledger; a session starts only from an active audio-only grant and the
  grant's own session identity, a transcript becomes an editable draft, confirm reuses the existing
  checked Discuss turn start exactly once, and Stop reports stopping until the host settles. A
  book/chapter/thread change ends the session, keeps the unsent words visible and cannot send them to
  the new target; a transcript after Stop is ignored. Synthetic controller and component tests pass.
  No capture adapter, OS prompt, live provider, playback arbitration or device evidence is mounted:
  without a host adapter the bar states that hands-free audio is not connected and records nothing.
  Lifetime correction: capture admission rechecks after every await; original-port ownership joins
  pending acquisition and closure across Stop/disposal, with exact shutdown-attempt receipts and
  visible failed cleanup. Committed scope/port epochs revoke A–B–A intents. Attributable transcript
  receipts release matching core requests even when revoked words are discarded. ChatPanel carries
  revocable admission through its existing draft flush to the actual agent-start boundary; Stop stays
  usable during send-start and dispatched outcomes remain attributable. Positive synthetic race
  tests cover these contracts, unique status descriptions, retained correction focus and StrictMode.
  The mounted seam now accepts only the documented single-realm `synthetic-in-process-v1` contract:
  monotonic host-fact revisions and prompt notifications, independent host closure on loss/expiry,
  and synchronous admission at the actual capture/STT/agent boundary. Per-port synthetic ownership
  retains outstanding STT and exact unknown-charge/late receipts across remounts; failed partial
  acquisition is compensated and failed cleanup remains unconfirmed. A marker or renderer revision
  cannot qualify a native IPC host: trusted-process atomic admission, independent lifecycle closure,
  provider and device evidence are still required. This is synthetic source/test evidence, not native
  capture, provider or connected-host acceptance.
  Later-request history correction: pending voice words are display-only until actual host dispatch.
  Mounted tests inspect subsequent typed and newly confirmed voice requests after Stop, host refusal
  and flush failure, preserving nonempty legitimate history and local words; already-dispatched
  success/failure/rejection remains eligible. This is request-boundary evidence, not provider
  disclosure/receipt or native-host qualification. Fresh exact-head review and broad gates remain.
  T018–T024 and 038 T022 remain unchecked.
- [ ] T018 Preserve selected manuscript text and intended verse breaks by default; explicit replacement
  uses checked editor mutation/undo and exact-source confirmation.
  Partial evidence: default dictation inserts at the selection start and keeps the selected characters.
  Replace selection is an explicit one-shot control that removes only that range when the editor
  revision and directed selection still match. Intended line breaks stay. The insert uses the
  existing compare-and-set path and one isolated Undo. The editor explains a changed snapshot and
  a matching busy refusal separately. The same microphone control stays reachable while permission
  is pending, announces that state, and requires a fresh keyboard gesture after a phase change.
  Each admitted retry can announce the same refusal again. Other T018 acceptance remains open.
- [ ] T019 Integrate qualified interruption/playback arbitration with real settlement; no premature Stopped
  or lost save/accounting warnings, including Result failures and never-settling effects.
- [ ] T020 Add source-bound paragraph reading/following, speed, selectable qualified local voices and
  positively local dictation capability with explicit cloud choice where local is unavailable.
  Partial evidence: the pure cursor covers frozen paragraph order, source id/revision mismatch, and
  the speed bound only. A renderer slice now exposes a bounded speed control and a browser voice
  choice in the agent strip: `useSpeech` passes speed to `voice.speak` while leaving provider
  playback at normal rate, sets `rate`/`voice` on the device utterance, and re-resolves the chosen voice from
  the browser's live list (`apps/desktop/tests/read-aloud-options.test.tsx`, 4 pass). The choices are
  screen-local and do not change the saved Settings voice or write to the library/profile. Source-bound
  paragraph following, positively local dictation, persistence of these options, qualified native
  voices and cloud opt-in remain open. This note does not close the task.
- [ ] T021 Bind check-in/approval/revision commands to 037 question/epoch and exact named action identities.
- [ ] T022 Pass synthetic host/UI race, backpressure, echo/noise, permission, lifecycle and accessibility matrix.
- [ ] T023 Separately qualify actual microphone/near-end/echo/latency/local-engine behavior on each claimed host.
- [ ] T024 Record native/companion/packaged lifecycle and device evidence separately from source tests.
