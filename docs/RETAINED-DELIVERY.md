# Retained feature follow-through

**Reconciled November 9, 2026.** The expanded requirements audit covered 19 named requirements,
35 retained specifications and 718 FR declarations at `320defb`. Those are audit coverage counts,
not passed product tests. The original specs and dated audits remain available; this record assigns
the omissions their next concrete work. The 25-lane/20-package DAG remains unchanged.

Small first slices do not remove broader original capabilities. L24 closes only with acceptance
evidence or an explicit author-approved scope change. Delegated engineering decisions do not permit
quiet deferral. All tasks below remain open; linked task lists provide detailed implementation order.
The [delivery forecast](DELIVERY-FORECAST.md) supersedes the original next-slice ordering and
distinguishes merged foundations from candidates and connected acceptance. The Markdown folder
export and the campaign-continuation seams described there are merged; their retained acceptance
below stays open until its gate owners close it.

## Current accepted-contract implementation

| Scope | Accepted policy and next tasks | Evidence boundary |
| --- | --- | --- |
| Short brief → full book, asynchronous specialists and character direction | D-194–D-196 / ADR 0019; [037 T018–T042](../specs/037-guided-autonomous-authoring/tasks.md) | Pure graph/admission first, detailed formats before writers, one real Library publisher, then actual ~70k synthetic pipeline and separate literary evaluation |
| Inline editorial critique and retained feedback | D-197–D-199 / ADR 0020; [039 T010–T019](../specs/039-reader-continuity-review/tasks.md), [034 T008/T018–T019](../specs/034-manuscript-review/tasks.md) | Correct scoped candidate, exact-current editor adapter, accessible overlap handling, recoverable explicit save/application/campaign; continuation storage and check-in seams are merged, coordinator execution remains; no seeded-finding completion claim |
| Hands-free and original local reading/input | D-200 / ADR 0021; [017 T013–T024](../specs/017-voice-and-background/tasks.md) | Pure session/permission/PCM first; real STT/TTS/host integration, then separately authorized acoustic/device qualification; 038 T022 stays unchecked |
| Planning and goals | D-163–D-168 / ADR 0017; [030](../specs/030-story-bible-extensions/tasks.md), [033](../specs/033-library-organization/tasks.md) | Worldbuilding/goal integration is merged; PR #44 broader manual recovery needs exact line-ending preservation and stable order identities before acceptance |
| History | D-175/D-176 / ADR 0016; [032](../specs/032-chapter-history/tasks.md) | Core merged in PR #33. Restore/UI `56c7b7d` accepted and merged in PR #34; mounting and host controls remain |

## Original capabilities that remain owned

- [ ] **RF-01 · Full Bible fields and returnable onboarding — 002/030/037, L06, W08.** Specify one
  canonical mapping for idea/brief, genre, audience, narrative tone, influences and target length;
  retain authorship/unknown values and use the existing 033 goal instead of a competing word counter.
  Answer verbosity is not narrative voice. Test old/new book roundtrip and onboarding→Bible edits.
- [ ] **RF-02 · Series, relationships, templates and generated planning — 030, L06, W08.** Complete
  manual timeline/story notes/beats/archive first. Then explicitly decide series membership/shared
  record ownership and cross-book checked conflicts; add relationships, reusable beat templates,
  scoped retrieval and reviewed generated proposals. Manual 030 non-goals scope its first slice,
  not L06. D-194 grants only its named book/sources, never blanket series mutation.
- [ ] **RF-03 · Collections, recents and exact notes — 033, L07, W08.** Finish authored collections,
  registration-scoped recents, goal persistence and current-source bookmarks/notes. Reuse D-168/D-197
  exact anchors; preserve stale explanations rather than relocating notes by quote search.
- [ ] **RF-04 · Illustration fidelity and paid-result recovery — 002/019, L10, W11.** Preserve a
  successfully received image when manifest publication fails; validate complete images, retain
  supported unknown provenance and distinguish actual provider cost from catalog estimates. Complete
  style, frontispiece/poem placement, explicit import/replace, batches/cancel and D-116 admission.
  Decide D-110 and detailed recovery before new writers. Synthetic failures precede any paid proof.
- [ ] **RF-05 · Local dictation and complete read-aloud — 002/017/038, L12, W14.** Preserve selected
  text and verse breaks by default, source-bound paragraph following, speed and qualified selectable
  system voices. Positive local-engine qualification is required; browser-default recognition does
  not prove local processing. D-109 engine/platform choice remains separately open.
- [ ] **RF-06 · Complete earlier-studio migration — 003, L04, W08.** The missing plan/task triplet
  now exists at `specs/003-earlier-studio-import/plan.md` and `tasks.md` (2026-11-29, `9a34210d`),
  mapping all 39 FRs to current evidence and remaining work; selection, archived content, mappings and
  import identity stay owned there. Implement bounded parse, staged per-book publication, cancel,
  durable outcome report and migration-set trash undo. Resolve D-180/D-181 individually using
  existing research. Reimport/delete/archive behavior needs explicit tests. A backup button or
  ordinary manuscript importer is partial.
- [ ] **RF-07 · Additional manuscript formats and hosts — 029, L04, W08.** Reuse completed DOC/RTF/
  ODT research; enabling tasks must prove parser fidelity, unsupported content reporting, staging,
  cancellation and actual host publication. Research/refusal tasks do not make formats available.
- [ ] **RF-08 · Ordinary folder output and publishing — 002/035, L11, W06.** The ordered Markdown
  folder export with matter/assets and safe destination recovery is merged and usable on desktop;
  T014 stays open pending T016/T017/T019. Complete own-page
  illustrations/companion image assets, named versioned physical profiles, trim/pagination/font/
  accessibility measurements and independent print/eReader conformance. Existing copyright/disclaimer
  templates remain; specify further template families explicitly. The file exporters and the folder
  export remain partial until those checks pass.
- [ ] **RF-09 · Native iOS and Android ownership — 014/040, L17/L18, W13.** Native iOS storage,
  protected credentials and lifecycle belong to 014, Android to 040; 010/013 own shared ports and
  operation-level capabilities. This resolves the old 014→010→014 ownership loop. Device, Simulator,
  browser and release evidence remain separate. Use completed W12 research, not another survey.
- [ ] **RF-10 · Browser, sync and companion truth — 010/011/013/016/026/028, L16–L19, W13.** Compose
  capability per operation/host/adapter; reconcile About with the existing browser vault/drift UI.
  Implement selected host-local identity, actual placeholder availability and approved companion
  transport after individual decisions. Responsive footage and read-failure refusal are insufficient.
- [ ] **RF-11 · Conversation, stop and plugin boundaries — 002/025/031/037, L05, W04.** Finish
  D-113 all-caller checked threads/migration/trash; correct Ambient stop/usage/conversation warning
  consumers and exercise never-settling effects. Keep trusted local plugins separately disclosed;
  arbitrary main-process imports do not establish a sandbox and never enter workflow capabilities.
- [ ] **RF-12 · Routing, provider and cost truth — 011/022/036/037, L03/L14, W14/W10.** Mount the
  neutral preview, explicit selected routes and actual model attribution. D-196/D-116 select finite
  operation mode versus qualified strict money; no adapter is certified by the decision. Preserve
  unknown/partial charges, zero automatic retries and no fallback. Catalog freshness is not capability.
- [ ] **RF-13 · Covers, audiobooks, lifecycle and completion evidence — 041/042/009/012/013/021/023,
  W11/W16/W17/W18/W99.** Individually decide the remaining media/lifecycle packet recommendations;
  implement recoverable assets/jobs and measured outputs. Preserve Open Book Studio branding,
  Weston narration, synchronized visible actions and moving-device presentation. Keep original
  submission/current demo provenance and exact-upload review distinct. Retain every native/release
  target; external access limits remain visible evidence gaps, not silently completed features.

## Review and records

Requirements remain attached to their owning specs and acceptance records. ADRs link current official
references and distinguish policy choices from measured evidence. New writer
formats must satisfy [FORMAT reservations](FORMAT.md#accepted-reservations-awaiting-detailed-schemas).
Every connected implementation gets a fresh independent candidate review, appropriate exact-head
checks and truthful task states. Counts from separate candidates overlap and must never be summed.
