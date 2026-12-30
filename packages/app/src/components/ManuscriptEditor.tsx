import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Chapter, ChapterConflict } from "@ai-book-studio/core/schema";
import type { ImageRecord } from "@ai-book-studio/core/images/schema";
import { INCOMPLETE_CHAPTER_CHARACTER, plainSaveReason } from "@ai-book-studio/core/library/errors";
import { normalizeBody } from "@ai-book-studio/core/markdown";
import { createSharedEvidencePort } from "@ai-book-studio/core/review/shared-verifier";
import { type InlineSpan, inlineSpanKey } from "@ai-book-studio/core/review/inline/overlap";
import { isWellFormedScalarText } from "@ai-book-studio/core/unicode";
import { pushHistory, redoHistory, undoHistory } from "../lib/editor-history";
import { countWords, formatCount, formatWords, pluralize, savedTime } from "../lib/utils";
import { checkedUltrashortCountText } from "../lib/chapter-counts-header-fit";
import { VoiceButton, type DictationSelectionOption, type LocalDictationIdleRegistration } from "./VoiceButton";
import { InlineReviewControls, InlineTextSurface } from "./inline-editor/InlineTextSurface";
import type { InlineEditor } from "./inline-editor/editor";
import { isExactCurrent } from "./inline-editor/contracts";
import type {
  InlineChange,
  InlineEditorOptions,
  InlineInspection,
  InlineSnapshot,
  InlineSource,
  ReviewApplyExpectation,
  ReviewLiveSnapshot,
  TextSelection,
  ValidatedEvidencePort,
  ValidatedInlineLayer
} from "./inline-editor/contracts";

export type SaveStatus =
  /** `afterRetry` marks the save that ended a run of failed ones, so the status can say so. */
  | { kind: "saved"; at: number; afterRetry?: true }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "conflict"; conflict: ChapterConflict }
  | { kind: "error"; message: string };

/**
 * When a failed save tries again by itself: after 2 s, 5 s and 10 s, then every 30 s while the text
 * is unsaved. Typing still saves on its own; a conflict never retries, because the author resolves it.
 */
export const SAVE_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 10_000, 30_000];

export interface EditorHandle {
  /** Flush pending chapter text and report whether the saved source is confirmed. */
  flush: () => Promise<SaveStatus>;
  /** The live buffer status, without waiting for the mirrored React state to land. */
  getStatus: () => SaveStatus;
  /** Positive current local native microphone idle only; absence is not an idle receipt. */
  readLocalDictationIdle?: () => boolean;
  /** Non-authorizing current native registration lifecycle, not a Start or exposure receipt. */
  readLocalDictationLifecycleIdle?: () => boolean;
  /** Monotonic text-only transitions for this mounted editor visit. */
  getTextEditGeneration: () => number;
  /** The hash of the chapter file this editor last loaded or saved. */
  getBaseHash: () => string;
  /** A live visit token for a later exact evidence-selection check. */
  getEvidenceSnapshot: () => InlineSnapshot | null;
  /**
   * Raw live facts for suggestion readiness, including dirty, composing, held, draft and epoch
   * facts. Unlike `getEvidenceSnapshot` this is never clean-gated; the caller decides.
   */
  getReviewSnapshot: () => ReviewLiveSnapshot | null;
  /**
   * One exact compare-and-set replacement as a single isolated `review-suggestion` undo unit.
   * False (and no write) when the live text, revision, saved identity or visit epoch moved.
   */
  applyExactReplacement: (expected: ReviewApplyExpectation, resultingBody: string, selection?: TextSelection) => boolean;
  /** Refuse even an ABA edit, composition or hold since the captured visit. */
  isEvidenceCurrent: (snapshot: InlineSnapshot) => boolean;
  /** Focus an already selected, still-exact passage after a tool window closes. Never reselect or edit. */
  focusEvidence: (snapshot: InlineSnapshot) => boolean;
  /**
   * Run `write`, such as a move, with this editor's saves held until it ends: saves already on their
   * way finish first, and one asked for meanwhile is checked against the base `write` leaves.
   */
  hold: <T>(write: () => Promise<T>) => Promise<T>;
  /**
   * Take this chapter's file in `chapters` as the base when only its front matter moved on, as a move
   * leaves it: the words and title are the ones this editor last loaded or saved. Unsaved words stay
   * in the editor and save against it. False when the file's words or title changed, or it is gone.
   */
  rebase: (chapters: readonly Chapter[]) => boolean;
}

export interface EditorSelection {
  start: number;
  end: number;
  source: Pick<InlineSource, "libraryId" | "bookId" | "chapterId" | "version" | "rawHash" | "savedBody">;
  /** Captured before the read when selecting in an already mounted editor. */
  visit?: InlineSnapshot;
  /** The owning report/navigation must still be current at the actual application boundary. */
  isCurrent: () => boolean;
  onResult: (applied: boolean) => void;
}

interface Props {
  bookId: string;
  chapter: Chapter;
  ordinal: number;
  onSaved: (chapter: Chapter) => void;
  /** A checked text save, not a metadata acknowledgement. */
  onTextSaved?: (chapter: Chapter, submission: { submitted: string; viewGeneration: string; editGeneration: number }) => void;
  onStatus: (status: SaveStatus) => void;
  /** Visit-bound provenance of actual status transitions, separate from the ordinary status callback. */
  onStatusProvenance?: (status: SaveStatus, provenance: { viewGeneration: string; editGeneration: number }) => void;
  /** The chapter illustration, served from the book folder. */
  illustration?: ImageRecord | null;
  illustrationData?: string | null;
  /** An evidence span to highlight, for example from a manuscript review finding. */
  selection?: EditorSelection | null;
  /** The retry schedule after a failed save. Tests shorten it; the studio uses the default. */
  retryDelaysMs?: readonly number[];
  /** Changes when a voice selection or connection is saved in Settings. */
  voiceStatusRevision?: number;
  onLocalDictationIdleChange?: (() => void) | undefined;
  /** Actual current Workspace header target, stable for the mounted editor visit. */
  dictationHeaderTarget?: HTMLElement | null;
  /** Current short-landscape Workspace subtitle; only noninteractive live chapter counts move. */
  chapterCountsHeaderTarget?: HTMLElement | null;
  /** Ordinary ultrashort layout must positively paint count text before removing inline counts. */
  requireChapterCountsHeaderFit?: boolean;
  /** Current Workspace-owned compact rail/chat covers the optional ultrashort projection. */
  suspendChapterCountsHeaderFit?: boolean;
  /** Opaque library identity for the review source facts; one studio library unless a host says otherwise. */
  libraryId?: string;
  /** The mounted plain-text leaf, for the editor mount's parity tests. */
  onEditorReady?: (editor: InlineEditor | null) => void;
  /**
   * A host-supplied, untrusted review request. This slice wires no provider and saves no report:
   * production passes nothing, so no request, mark or finding exists until a later host owns one.
   */
  reviewRequest?: unknown;
  /** Heading for the minimal findings list when a request is supplied. */
  reviewLabel?: string;
  /** Trusted validation port; the shared exact-source verifier unless a test supplies one. */
  evidencePort?: ValidatedEvidencePort;
}

interface Base {
  version: number;
  hash: string;
  content: string;
  title: string;
}

interface ReviewPresentation {
  editor: InlineEditor;
  request: unknown;
  scope: string;
  layer: ValidatedInlineLayer;
  historical: boolean;
  label: string | undefined;
}

/** The shared verifier is host-neutral; one frozen port serves every mounted visit. */
const sharedEvidencePort = createSharedEvidencePort();

/** Distinct for every mounted visit, including a return to the same chapter (A → B → A). */
let visitCounter = 0;

export const ManuscriptEditor = forwardRef<EditorHandle, Props>(function ManuscriptEditor(
  {
    bookId,
    chapter,
    ordinal,
    onSaved,
    onTextSaved,
    onStatus,
    onStatusProvenance,
    illustration,
    illustrationData,
    selection,
    retryDelaysMs = SAVE_RETRY_DELAYS_MS,
    voiceStatusRevision = 0,
    onLocalDictationIdleChange,
    dictationHeaderTarget,
    chapterCountsHeaderTarget,
    requireChapterCountsHeaderFit = false,
    suspendChapterCountsHeaderFit = false,
    libraryId = "studio-local",
    onEditorReady,
    reviewRequest,
    reviewLabel,
    evidencePort
  },
  ref
) {
  const [content, setContent] = useState(chapter.content);
  const [title, setTitle] = useState(chapter.title);
  const [status, setStatus] = useState<SaveStatus>({ kind: "saved", at: Date.now() });
  const [voiceError, setVoiceError] = useState<{ message: string; occurrence: number } | null>(null);
  const voiceErrorOccurrence = useRef(0);
  const showVoiceError = (message: string): void => {
    setVoiceError({ message, occurrence: ++voiceErrorOccurrence.current });
  };
  const [selectionEmpty, setSelectionEmpty] = useState(true);
  const [replaceArmed, setReplaceArmed] = useState(false);
  const [editor, setEditor] = useState<InlineEditor | null>(null);
  const [review, setReview] = useState<ReviewPresentation | null>(null);
  const reviewLabelRef = useRef(reviewLabel);
  reviewLabelRef.current = reviewLabel;
  const [active, setActive] = useState<InlineSpan | null>(null);
  const clearActive = useCallback(() => setActive(null), []);
  const [announcement, setAnnouncement] = useState("");
  const statusRef = useRef(status);

  const base = useRef<Base>({ version: chapter.version, hash: chapter.hash, content: chapter.content, title: chapter.title });
  const latest = useRef(content);
  const textEditGeneration = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<InlineEditor | null>(null);
  const pendingSavedNewline = useRef<{ editor: InlineEditor; submitted: string; savedBase: Base } | null>(null);
  /** The armed replace is read at transcript time. useDictation keeps the onText it saw at start. */
  const replaceArmRef = useRef<{ editor: InlineEditor; viewGeneration: string; sourceEpoch: number; revision: number; anchor: number; head: number } | null>(null);
  const surface = useRef<HTMLDivElement | null>(null);
  const localDictationIdle = useRef<LocalDictationIdleRegistration | null>(null);
  // Each committed physical target transition owns a distinct visit, including A→B→A.
  const dictationTargetVisit = useMemo(() => Object.freeze({ target: dictationHeaderTarget }), [dictationHeaderTarget]);
  const committedDictationVisit = useRef<typeof dictationTargetVisit | null>(null);
  useLayoutEffect(() => {
    committedDictationVisit.current = dictationTargetVisit;
    return () => {
      if (committedDictationVisit.current === dictationTargetVisit) committedDictationVisit.current = null;
    };
  }, [dictationTargetVisit]);
  const readCurrentLocalDictationRegistration = useCallback((expectedButton?: HTMLButtonElement, lifecycleOnly = false): boolean => {
    // Old handles and physical events cannot retire a newer visit or registration.
    if (committedDictationVisit.current !== dictationTargetVisit) return false;
    const registration = localDictationIdle.current;
    if (!registration || (expectedButton && registration.button !== expectedButton)) return false;
    const root = surface.current?.closest<HTMLElement>('[data-testid="manuscript-editor"]');
    const workspace = root?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const headers = workspace?.querySelectorAll<HTMLElement>(':scope > [data-testid="workspace-header"]');
    const header = headers?.length === 1 ? headers[0] : null;
    const rails = header?.querySelectorAll<HTMLElement>('[data-testid="workspace-voice-rail"]');
    const rail = rails?.length === 1 ? rails[0] : null;
    const target = dictationTargetVisit.target;
    const local = !!root && registration.button.closest('[data-testid="manuscript-editor"]') === root &&
      !!registration.button.closest(".manuscript-meta");
    const portaled = !!target && !!workspace && !!header && !!rail && target.isConnected &&
      rail.closest('[data-testid="workspace-view"]') === workspace &&
      target.parentElement === rail && target.matches('[data-testid="workspace-dictation-target"]') &&
      header.querySelectorAll('[data-testid="workspace-dictation-target"]').length === 1 &&
      registration.button.parentElement === target;
    if (!root?.isConnected || !registration.button.isConnected || !(target ? portaled : local)) {
      // Observed physical owner loss cannot become current again by restoring the old DOM.
      if (localDictationIdle.current === registration) localDictationIdle.current = null;
      return false;
    }
    if (!editorRef.current) return false;
    try {
      if ((lifecycleOnly ? registration.readLifecycle?.() : registration.read()) !== true) return false;
      const controls = (target ? workspace! : root).querySelectorAll<HTMLButtonElement>('button[aria-label="Start dictation"]');
      if (controls.length !== 1 || controls[0] !== registration.button) {
        if (localDictationIdle.current === registration) localDictationIdle.current = null;
        return false;
      }
      return localDictationIdle.current === registration;
    } catch { return false; }
  }, [dictationTargetVisit]);
  const readCurrentLocalDictationIdle = useCallback((expectedButton?: HTMLButtonElement) =>
    readCurrentLocalDictationRegistration(expectedButton), [readCurrentLocalDictationRegistration]);
  const readCurrentLocalDictationLifecycleIdle = useCallback(() =>
    readCurrentLocalDictationRegistration(undefined, true), [readCurrentLocalDictationRegistration]);
  const registerLocalDictationIdle = useCallback((registration: LocalDictationIdleRegistration) => {
    localDictationIdle.current = registration;
    return () => { if (localDictationIdle.current === registration) localDictationIdle.current = null; };
  }, []);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  /** The words the last conflicted save kept as a copy, the base it was checked against, and its status. */
  const kept = useRef<{ text: string; hash: string; status: SaveStatus } | null>(null);
  const [viewGeneration] = useState(() => `${chapter.id}:${++visitCounter}`);
  const reviewScope = JSON.stringify([libraryId, bookId, chapter.id, viewGeneration]);
  const sourceEpoch = useRef(1);
  /** Failed text saves since the last one that landed; it picks the next retry delay. */
  const failures = useRef(0);
  /** Saves on their way; a source is only clean when none is, and the buffer matches the base. */
  const savesInFlight = useRef(0);
  /** A draft/conflict copy is retained for unsaved words, or a draft write is pending. */
  const draftPresent = useRef(false);

  /** Every save-state or saved-base change is a source transition, including A → B → A. */
  const touchSource = useCallback(() => {
    sourceEpoch.current += 1;
  }, []);

  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onStatusProvenanceRef = useRef(onStatusProvenance);
  onStatusProvenanceRef.current = onStatusProvenance;

  const updateStatus = useCallback((next: SaveStatus): SaveStatus => {
    statusRef.current = next;
    setStatus(next);
    touchSource();
    // Report now, not from an effect on the rendered status. A later effect sees only the
    // last status of a batch, so an intermediate saved, dirty, or failed state would be lost.
    const provenance = { viewGeneration, editGeneration: textEditGeneration.current };
    onStatusRef.current(next);
    onStatusProvenanceRef.current?.(next, provenance);
    return next;
  }, [touchSource, viewGeneration]);

  // The first paint is already saved, before any transition has called updateStatus.
  useLayoutEffect(() => {
    onStatusRef.current(statusRef.current);
  }, []);

  const readSource = useCallback(
    (): InlineSource => ({
      libraryId,
      bookId,
      chapterId: chapter.id,
      viewGeneration,
      sourceEpoch: sourceEpoch.current,
      version: base.current.version,
      rawHash: base.current.hash,
      savedBody: base.current.content,
      clean: latest.current === base.current.content && savesInFlight.current === 0,
      pending: savesInFlight.current > 0,
      available: true
    }),
    [bookId, chapter.id, libraryId, viewGeneration]
  );
  const readSourceRef = useRef(readSource);
  readSourceRef.current = readSource;

  const evidenceSnapshot = useCallback((): InlineSnapshot | null => {
    const snapshot = editorRef.current?.getSnapshot();
    return snapshot && statusRef.current.kind === "saved" && isExactCurrent(snapshot, snapshot) ? snapshot : null;
  }, []);
  const evidenceCurrent = useCallback((expected: InlineSnapshot): boolean => {
    const current = evidenceSnapshot();
    return current !== null && current.revision === expected.revision && isExactCurrent(current, expected);
  }, [evidenceSnapshot]);

  const settleSavedNewline = useCallback(() => {
    const pending = pendingSavedNewline.current;
    if (!pending) return;
    if (editorRef.current !== pending.editor || base.current !== pending.savedBase || latest.current !== pending.submitted) {
      pendingSavedNewline.current = null;
      return;
    }
    const snapshot = pending.editor.getSnapshot();
    if (snapshot.held || snapshot.composing) return;
    pendingSavedNewline.current = null;
    if (snapshot.body === pending.submitted) {
      pending.editor.replaceText(pending.savedBase.content, snapshot.revision, "save-normalization", snapshot.selection);
    }
  }, []);

  useLayoutEffect(() => {
    if (!editor || !selection?.isCurrent()) return;
    // For a new chapter, capture its mounted visit only after it exists. For the already-open
    // chapter, retain the token captured before the saved-source read, including its revision.
    const expected = selection.visit ?? evidenceSnapshot();
    const source = selection.source;
    const applied = expected !== null && editorRef.current === editor && selection.isCurrent() &&
      expected.libraryId === source.libraryId && expected.bookId === source.bookId &&
      expected.chapterId === source.chapterId && expected.version === source.version &&
      expected.rawHash === source.rawHash && expected.savedBody === source.savedBody &&
      evidenceCurrent(expected) && editor.setSelection({ anchor: selection.start, head: selection.end }, true);
    selection.onResult(applied);
  }, [editor, selection, evidenceCurrent, evidenceSnapshot]);

  /** Nothing is left to write: drop the pending draft copy, here and in the main process. */
  const dropDraft = useCallback(() => {
    draftPresent.current = false;
    if (draftTimer.current) {
      clearTimeout(draftTimer.current);
      draftTimer.current = null;
    }
    void window.studio.drafts.clear(bookId, chapter.id);
  }, [bookId, chapter.id]);

  const saveNow = useCallback(
    async (text: string, editGeneration: number): Promise<SaveStatus> => {
      // A superseded malformed draft cannot be published. Leave the current buffer's status alone.
      if (text !== latest.current && !isWellFormedScalarText(text)) return statusRef.current;

      if (text === base.current.content) {
        if (latest.current !== text || statusRef.current.kind !== "dirty") return statusRef.current;
        // Typing and then undoing back to the saved text leaves nothing to write. The chapter on
        // disk already matches, so end where a save would: no pending draft, and saved.
        dropDraft();
        failures.current = 0;
        return updateStatus({ kind: "saved", at: Date.now() });
      }

      // These words are already in a conflict copy, checked against this same base. Saving them again,
      // from a flush, a remount or a quit, would only write the same copy twice (QA C4).
      const copy = kept.current;
      if (copy && copy.text === text && copy.hash === base.current.hash) {
        if (latest.current !== text || statusRef.current.kind !== "dirty") return statusRef.current;
        dropDraft();
        return updateStatus(copy.status);
      }

      updateStatus({ kind: "saving" });
      savesInFlight.current += 1;
      touchSource();
      const submittedEpoch = sourceEpoch.current;
      const submittedEditor = editorRef.current;
      try {
        const result = await window.studio.chapters.save({
          bookId,
          chapterId: chapter.id,
          content: text,
          baseVersion: base.current.version,
          baseHash: base.current.hash
        });

        if (!result.ok) {
          // The Unicode refusal guarantees no write. It applies only to the text submitted.
          if (latest.current !== text && result.error.code === "invalid" &&
              result.error.message === INCOMPLETE_CHAPTER_CHARACTER) return statusRef.current;
          failures.current += 1;
          return updateStatus({ kind: "error", message: result.error.message });
        }
        if (result.data.status === "conflict") {
          failures.current = 0;
          const conflictStatus = updateStatus({ kind: "conflict", conflict: result.data.conflict });
          kept.current = { text, hash: base.current.hash, status: conflictStatus };
          // The copy holds these words, so no draft of them may be saved again at quit. Words typed
          // while the copy was written keep their draft until they are saved too. The conflict copy
          // itself is a retained reason to refuse review apply until the author settles it.
          if (latest.current === text) dropDraft();
          draftPresent.current = true;
          return conflictStatus;
        }

        const saved = result.data.chapter;
        const savedBase = { version: saved.version, hash: saved.hash, content: saved.content, title: saved.title };
        base.current = savedBase;
        pendingSavedNewline.current = null;
        // Reflect only a final LF the writer added. Removing empty lines while the author
        // pauses can join paragraphs when they type on. An added LF keeps the caret in place.
        if (submittedEditor && editorRef.current === submittedEditor && sourceEpoch.current === submittedEpoch &&
            latest.current === text && saved.content === `${text}\n` && normalizeBody(text) === saved.content) {
          pendingSavedNewline.current = { editor: submittedEditor, submitted: text, savedBase };
          settleSavedNewline();
        }
        onSaved(saved);
        onTextSaved?.(saved, { submitted: text, viewGeneration, editGeneration });
        const afterRetry = failures.current > 0;
        failures.current = 0;
        if (latest.current !== text && latest.current !== saved.content) return updateStatus({ kind: "dirty" });
        dropDraft();
        return updateStatus(afterRetry ? { kind: "saved", at: Date.now(), afterRetry } : { kind: "saved", at: Date.now() });
      } catch (error) {
        failures.current += 1;
        return updateStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      } finally {
        savesInFlight.current = Math.max(0, savesInFlight.current - 1);
        touchSource();
        // A save response never certifies a newer draft: the leaf re-reads live source facts and
        // drops any marks painted against the previous saved token.
        const current = editorRef.current;
        if (current) void Promise.resolve().then(() => current.syncSource());
      }
    },
    [bookId, chapter.id, dropDraft, onSaved, onTextSaved, settleSavedNewline, touchSource, updateStatus, viewGeneration]
  );

  // One save at a time. A save that started while another was on its way would carry the old base
  // and land as a conflict copy; queued, it compares against the base the first save left.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback(
    (text: string): Promise<SaveStatus> => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      const editGeneration = textEditGeneration.current;
      const run = queue.current.then(() => saveNow(text, editGeneration));
      queue.current = run.catch(() => {});
      return run;
    },
    [saveNow]
  );

  const saveRef = useRef(save);
  saveRef.current = save;

  const applyTextRef = useRef<(next: string) => void>(() => {});

  // The editor remounts for another chapter, so its id is fixed for the life of these handles.
  const chapterId = chapter.id;
  useImperativeHandle(
    ref,
    () => ({
      flush: () => saveRef.current(latest.current),
      getStatus: () => statusRef.current,
      readLocalDictationIdle: readCurrentLocalDictationIdle,
      readLocalDictationLifecycleIdle: readCurrentLocalDictationLifecycleIdle,
      getTextEditGeneration: () => textEditGeneration.current,
      getBaseHash: () => base.current.hash,
      getEvidenceSnapshot: evidenceSnapshot,
      getReviewSnapshot: (): ReviewLiveSnapshot | null => {
        const snapshot = editorRef.current?.getSnapshot();
        if (!snapshot) return null;
        return {
          identity: {
            bookId: snapshot.bookId,
            chapterId: snapshot.chapterId,
            version: snapshot.version,
            hash: snapshot.rawHash
          },
          clean: snapshot.clean,
          pending: snapshot.pending,
          composing: snapshot.composing,
          held: snapshot.held,
          draftPresent: draftPresent.current,
          sourceEpoch: snapshot.sourceEpoch,
          viewGeneration: snapshot.viewGeneration,
          body: snapshot.body,
          revision: snapshot.revision
        };
      },
      applyExactReplacement: (expected: ReviewApplyExpectation, resultingBody: string, selection?: TextSelection) =>
        editorRef.current?.applyExactReplacement(expected, resultingBody, selection) ?? false,
      isEvidenceCurrent: evidenceCurrent,
      focusEvidence: (expected) => {
        const current = evidenceSnapshot();
        const leaf = editorRef.current;
        if (!leaf || !current || !evidenceCurrent(expected) ||
            current.selection.anchor !== expected.selection.anchor || current.selection.head !== expected.selection.head) return false;
        leaf.focus();
        return true;
      },
      hold: <T,>(write: () => Promise<T>): Promise<T> => {
        const release = editorRef.current?.hold();
        const run = queue.current.then(write);
        queue.current = run.catch(() => {});
        return release ? run.finally(() => {
          release();
          settleSavedNewline();
        }) : run;
      },
      rebase: (chapters: readonly Chapter[]) => {
        const file = chapters.find((item) => item.id === chapterId);
        if (!file) return false;
        const currentBase = base.current;
        if (file.hash === currentBase.hash) return true;
        if (file.content !== currentBase.content || file.title !== currentBase.title) return false;
        const previous = readSourceRef.current();
        const rebased = { ...currentBase, version: file.version, hash: file.hash };
        base.current = rebased;
        // The verified metadata update kept the saved body; carry its pending LF acknowledgement.
        const pending = pendingSavedNewline.current;
        if (pending?.savedBase === currentBase && pending.editor === editorRef.current && pending.submitted === latest.current) {
          pendingSavedNewline.current = { ...pending, savedBase: rebased };
        }
        touchSource();
        // Metadata-only acknowledgement: the leaf keeps a dirty buffer and only drops stale marks.
        editorRef.current?.rebase(previous);
        return true;
      }
    }),
    [chapterId, evidenceCurrent, evidenceSnapshot, readCurrentLocalDictationIdle, readCurrentLocalDictationLifecycleIdle, settleSavedNewline, touchSource]
  );
  // A child can report its physical registration before this parent commits the
  // visit and publishes the new imperative handle. Recheck only after both exist.
  useLayoutEffect(() => {
    if (committedDictationVisit.current === dictationTargetVisit) onLocalDictationIdleChange?.();
  }, [dictationTargetVisit, onLocalDictationIdleChange]);

  // A close or quit asks for the newest text before the main process saves its drafts: the draft
  // copy below trails typing by 300 ms, so on its own it would lose the last keystrokes. When that
  // save fails, the newest text goes to the main process instead, which keeps it for recovery.
  useEffect(
    () =>
      window.studio.drafts.onFlushRequest(async () => {
        const outcome = await saveRef.current(latest.current);
        if (outcome.kind !== "error") return outcome;
        await window.studio.drafts.set({
          bookId,
          chapterId: chapter.id,
          content: latest.current,
          baseVersion: base.current.version,
          baseHash: base.current.hash
        });
        return outcome;
      }),
    [bookId, chapter.id]
  );

  // A failed save tries again by itself while the text is unsaved, instead of waiting for the next
  // keystroke. Any new status, a keystroke's included, cancels the wait; the next failure sets a longer one.
  useEffect(() => {
    // A failed title rename is not a text save; it shows its error and waits for the author.
    if (status.kind !== "error" || failures.current === 0) return;
    const delay = retryDelaysMs[Math.min(failures.current, retryDelaysMs.length) - 1];
    if (delay === undefined) return;
    const retry = setTimeout(() => {
      if (latest.current !== base.current.content) void saveRef.current(latest.current);
    }, delay);
    return () => clearTimeout(retry);
  }, [status, retryDelaysMs]);

  // Last line of defence: leaving the chapter must not drop the last keystrokes. The main process
  // also holds a draft copy and flushes it before the window closes.
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      // A draft write after unmount would hit a torn-down bridge in checks and serves no author:
      // dirty text is saved above and the main process holds its own draft copy.
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (latest.current !== base.current.content) void saveRef.current(latest.current);
    };
  }, []);

  const applyText = (next: string): void => {
    if (next !== latest.current) textEditGeneration.current += 1;
    setContent(next);
    latest.current = next;
    draftPresent.current = next !== base.current.content;
    updateStatus({ kind: "dirty" });

    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void saveRef.current(latest.current);
    }, 700);

    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      draftTimer.current = null;
      void window.studio.drafts.set({
        bookId,
        chapterId: chapter.id,
        content: latest.current,
        baseVersion: base.current.version,
        baseHash: base.current.hash
      });
    }, 300);
  };
  applyTextRef.current = applyText;

  const onEditorChange = useCallback(
    (change: InlineChange) => {
      if (change.origin === "save-normalization") {
        latest.current = change.text;
        setContent(change.text);
        return;
      }
      pendingSavedNewline.current = null;
      // The leaf reports the pre-edit text without mapping marks through it; history is ours alone.
      if (change.recordHistory) pushHistory(chapter.id, change.previous, Date.now(), change.isolated);
      applyTextRef.current(change.text);
    },
    [chapter.id]
  );
  const onEditorChangeRef = useRef(onEditorChange);
  onEditorChangeRef.current = onEditorChange;

  const runCommand = (command: "undo" | "redo" | "save"): void => {
    if (command === "save") {
      void saveRef.current(latest.current);
      return;
    }
    const current = editorRef.current;
    if (!current) return;
    const snapshot = current.getSnapshot();
    // A refused replacement must not consume the undo snapshot: compose and move holds refuse it.
    if (snapshot.composing || snapshot.held) return;
    const next = command === "undo" ? undoHistory(chapter.id, latest.current) : redoHistory(chapter.id, latest.current);
    if (next === null) return;
    // Keep the caret off a surrogate pair split: undo after a one-character emoji edit otherwise
    // proposes offset 1 in the restored text and the whole replacement is refused.
    const selection = {
      anchor: safeTextOffset(next, snapshot.selection.anchor),
      head: safeTextOffset(next, snapshot.selection.head)
    };
    if (!current.replaceText(next, snapshot.revision, command, selection)) {
      // The replacement was refused, so put the history transition back where it was.
      if (command === "undo") redoHistory(chapter.id, next);
      else undoHistory(chapter.id, next);
    }
  };
  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;

  const handleInspection = useCallback((inspection: InlineInspection) => {
    const current = editorRef.current;
    const inspectedLayer = current?.getLayer();
    if (!current || !inspectedLayer) return;
    setActive(inspection.active);
    const { spans } = inspectedLayer;
    const index = spans.findIndex((span) => inlineSpanKey(span) === inlineSpanKey(inspection.active));
    setAnnouncement(describeInspection(inspection, index, spans.length));
    if (inspection.action === "return") {
      const key = findingKey(inspection.active);
      requestAnimationFrame(() => {
        if (editorRef.current === current && current.getLayer() === inspectedLayer) {
          rowRefs.current.get(key)?.focus();
        }
      });
    }
  }, []);
  const handleInspectionRef = useRef(handleInspection);
  handleInspectionRef.current = handleInspection;

  const handleReviewStatus = useCallback((next: "hidden" | "filtered" | "stale" | "ready") => {
    if (next === "stale") {
      const label = reviewLabelRef.current;
      setReview((previous) =>
        previous && !previous.historical ? { ...previous, historical: true, label } : previous
      );
      setActive(null);
      return;
    }
    if (next === "filtered") {
      // The row must not stay current once the filter hides the finding it names.
      setActive(null);
      setAnnouncement("The active finding is hidden by the filter.");
    }
  }, []);
  const handleReviewStatusRef = useRef(handleReviewStatus);
  handleReviewStatusRef.current = handleReviewStatus;

  const onSelectionRef = useRef<(selection: TextSelection) => void>(() => {});
  onSelectionRef.current = (selection) => {
    setSelectionEmpty(selection.anchor === selection.head);
  };

  const optionsRef = useRef<InlineEditorOptions | null>(null);
  if (!optionsRef.current) {
    optionsRef.current = {
      initialText: latest.current,
      readSource: () => readSourceRef.current(),
      evidence: evidencePort ?? (sharedEvidencePort as ValidatedEvidencePort),
      onChange: (change) => onEditorChangeRef.current(change),
      onCommand: (command) => runCommandRef.current(command),
      onInspect: (inspection) => handleInspectionRef.current(inspection),
      onReviewStatus: (next) => handleReviewStatusRef.current(next),
      onSelection: (selection) => onSelectionRef.current(selection),
      onComposition: (composing) => { if (!composing) settleSavedNewline(); },
      onBlur: () => void saveRef.current(latest.current),
      label: "Chapter text",
      testId: "manuscript-text",
      placeholder: "Begin wherever you like. Nothing here is read by anyone else."
    };
  }
  const options = optionsRef.current;

  // Stable for the visit: a rerender must never recreate the view or its undo-adjacent state.
  const onEditorReadyRef = useRef(onEditorReady);
  onEditorReadyRef.current = onEditorReady;
  const onReady = useCallback((next: InlineEditor | null) => {
    editorRef.current = next;
    setEditor(next);
    onEditorReadyRef.current?.(next);
  }, []);

  useEffect(() => {
    if (!editor) return;
    const element = surface.current?.querySelector<HTMLElement>('[data-testid="manuscript-text"]');
    if (!element) return;
    return installTextareaContract(element, editor);
  }, [editor]);

  // Host-supplied synthetic request: the trusted port verifies it; nothing is sent or saved here.
  useLayoutEffect(() => {
    setReview(null);
    setActive(null);
    setAnnouncement("");
    if (!editor) return;
    if (reviewRequest === undefined || reviewRequest === null) {
      editor.discardEvidence();
      return;
    }
    let live = true;
    void editor.showEvidence(reviewRequest).then((result) => {
      if (!live) return;
      if (result !== "applied") {
        setAnnouncement(
          result === "unavailable"
            ? "The review layer could not be verified for this saved text."
            : "The review layer was replaced or is no longer current."
        );
        return;
      }
      const next = editor.getLayer();
      if (next) {
        setReview({ editor, request: reviewRequest, scope: reviewScope, layer: next, historical: false, label: undefined });
      }
      setAnnouncement(
        next ? `${formatCount(next.spans.length)} ${pluralize(next.spans.length, "finding")} verified for this saved text.` : ""
      );
    });
    return () => {
      live = false;
      editor.discardEvidence();
    };
  }, [editor, reviewRequest, reviewScope]);

  const disarmReplace = (): void => {
    replaceArmRef.current = null;
    setReplaceArmed(false);
  };

  /** An explicit option owns this exact selection; opening it does not arm or dictate. */
  const readSelectionOption = (): DictationSelectionOption | null => {
    const current = editorRef.current;
    if (!current) return null;
    const existing = replaceArmRef.current;
    if (existing) return { kind: "disarm", apply: () => {
      if (editorRef.current !== current || replaceArmRef.current !== existing) return false;
      disarmReplace();
      return true;
    } };
    const snapshot = current.getSnapshot();
    if (snapshot.destroyed || snapshot.composing || snapshot.held || !snapshot.available || snapshot.selection.anchor === snapshot.selection.head) return null;
    return { kind: "arm", apply: () => {
      if (editorRef.current !== current || replaceArmRef.current) return false;
      const now = current.getSnapshot();
      if (now.destroyed || now.composing || now.held || !now.available || now.viewGeneration !== snapshot.viewGeneration ||
          now.sourceEpoch !== snapshot.sourceEpoch || now.revision !== snapshot.revision ||
          now.selection.anchor !== snapshot.selection.anchor || now.selection.head !== snapshot.selection.head) return false;
      replaceArmRef.current = { editor: current, viewGeneration: now.viewGeneration, sourceEpoch: now.sourceEpoch,
        revision: now.revision, anchor: now.selection.anchor, head: now.selection.head };
      setReplaceArmed(true);
      return true;
    } };
  };

  /**
   * Insert a transcript where the author left the caret and keep any selected text. Spacing is added
   * only when the surrounding prose needs it, and a line break in the transcript stays a line break.
   * Replace selection, while still armed for this revision and these offsets, removes only that range.
   * Either path takes the normal applyText -> draft -> save path. A busy editor refuses and leaves
   * the transcript with the host for retry.
   */
  const insertTranscript = (text: string): void => {
    const current = editorRef.current;
    if (!current) {
      showVoiceError("The editor is not ready yet. Dictate again in a moment.");
      return;
    }
    const snapshot = current.getSnapshot();
    const arm = replaceArmRef.current;
    if (arm) {
      disarmReplace();
      const selection = snapshot.selection;
      const sameSelection = current === arm.editor && !snapshot.destroyed && snapshot.available &&
        snapshot.viewGeneration === arm.viewGeneration && snapshot.sourceEpoch === arm.sourceEpoch &&
        selection.anchor === arm.anchor && selection.head === arm.head;
      // The real hold explicitly invalidates the editor revision even for an
      // unchanged source and selection. Report that busy state without writing;
      // all stale owner/source/range and writable revision checks still refuse.
      if (sameSelection && snapshot.held) {
        showVoiceError("The transcript could not be inserted while the editor is busy. Dictate again when it is ready.");
        return;
      }
      if (!sameSelection || snapshot.revision !== arm.revision) {
        showVoiceError("The manuscript or selection changed. Select the passage and dictate again.");
        return;
      }
    }
    const applied = arm
      ? current.replaceDictation(text, snapshot.revision)
      : current.insertDictation(text, snapshot.revision);
    if (!applied) {
      showVoiceError("The transcript could not be inserted while the editor is busy. Dictate again when it is ready.");
      return;
    }
    setVoiceError(null);
    current.focus();
  };

  const commitTitle = async (): Promise<void> => {
    const next = title.trim();
    if (!next || next === base.current.title) {
      setTitle(base.current.title);
      return;
    }
    const submittedBase = base.current;
    const submittedEditGeneration = textEditGeneration.current;
    try {
      const result = await window.studio.chapters.updateMeta(
        bookId,
        chapter.id,
        { title: next },
        { baseVersion: submittedBase.version, baseHash: submittedBase.hash }
      );
      if (!result.ok) {
        updateStatus({ kind: "error", message: result.error.message });
        return;
      }
      if (result.data.status === "conflict") {
        updateStatus({ kind: "conflict", conflict: result.data.conflict });
        return;
      }
      const saved = result.data.chapter;
      // A title reply can arrive after a later body acknowledgement. Never regress that base.
      if (base.current !== submittedBase) return;
      const previous = readSourceRef.current();
      const savedBase = { version: saved.version, hash: saved.hash, content: saved.content, title: saved.title };
      base.current = savedBase;
      const pending = pendingSavedNewline.current;
      if (pending?.savedBase === submittedBase && pending.editor === editorRef.current && pending.submitted === latest.current &&
          saved.content === submittedBase.content) {
        pendingSavedNewline.current = { ...pending, savedBase };
      }
      // The old-base body save already kept these words separately against this very title
      // revision. Retire only its old hash, not the retained conflict or the author's text.
      const copy = kept.current;
      if (copy?.hash === submittedBase.hash && copy.status.kind === "conflict" &&
          copy.status.conflict.reason === "newer-version" && copy.status.conflict.bookId === bookId &&
          copy.status.conflict.chapterId === chapter.id && copy.status.conflict.diskVersion === saved.version &&
          copy.status.conflict.localVersion === submittedBase.version + 1 &&
          saved.version === submittedBase.version + 1 && saved.content === submittedBase.content) {
        kept.current = { ...copy, hash: saved.hash };
      }
      touchSource();
      editorRef.current?.rebase(previous);
      onSaved(saved);
      // A metadata acknowledgement proves only its saved body. A later edit, in-flight save,
      // or retained conflict still owns the manuscript's status; never announce Saved for it.
      if (textEditGeneration.current === submittedEditGeneration && latest.current === saved.content &&
          savesInFlight.current === 0 && !draftPresent.current) updateStatus({ kind: "saved", at: Date.now() });
    } catch (error) {
      updateStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };

  const words = countWords(content);
  const lines = content.split("\n").filter((line) => line.trim().length > 0).length;
  const [admittedCountsTarget, setAdmittedCountsTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const actualSurface = surface.current;
    const workspace = actualSurface?.closest<HTMLElement>('[data-testid="workspace-view"]');
    const view = actualSurface?.ownerDocument.defaultView;
    if (!editor || !actualSurface?.isConnected || !workspace?.isConnected || !view?.MutationObserver ||
        !chapterCountsHeaderTarget || !dictationHeaderTarget) {
      setAdmittedCountsTarget(null);
      return;
    }
    // A portal modal may aria-hide an exact ancestor of this Workspace rather
    // than a descendant. Observe only the bounded current physical owner chain,
    // not an unrelated document-wide subtree or newly adopted parent.
    const ownerAncestors: HTMLElement[] = [];
    for (let ancestor = workspace.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ownerAncestors.length >= 32) { setAdmittedCountsTarget(null); return; }
      ownerAncestors.push(ancestor);
    }
    if (ownerAncestors.at(-1) !== workspace.ownerDocument.documentElement) { setAdmittedCountsTarget(null); return; }
    const check = () => {
      const headers = workspace.querySelectorAll<HTMLElement>(':scope > [data-testid="workspace-header"]');
      const header = headers.length === 1 ? headers[0] : null;
      const group = chapterCountsHeaderTarget.parentElement;
      const qualified = surface.current === actualSurface && actualSurface.isConnected &&
        actualSurface.closest('[data-testid="workspace-view"]') === workspace && workspace.isConnected &&
        workspace.parentElement === ownerAncestors[0] && ownerAncestors.every((ancestor, index) =>
          ancestor.isConnected && ancestor.parentElement === (ownerAncestors[index + 1] ?? null)) &&
        header?.isConnected && header.parentElement === workspace &&
        chapterCountsHeaderTarget.isConnected && chapterCountsHeaderTarget.tagName === "P" &&
        chapterCountsHeaderTarget.getAttribute("data-testid") === "workspace-chapter-counts-target" &&
        group?.getAttribute("data-testid") === "workspace-chapter-summary" && group.tagName === "SECTION" &&
        !group.hasAttribute("role") && !!group.getAttribute("aria-label")?.trim() &&
        (!requireChapterCountsHeaderFit || group.classList.contains("workspace-ultrashort-counts-probe") &&
          group.children.length === 2 && group.firstElementChild === chapterCountsHeaderTarget &&
          chapterCountsHeaderTarget.nextElementSibling?.matches('p[data-testid="workspace-chapter-summary-fallback"]') === true) &&
        group.closest('[data-testid="workspace-header"]') === header &&
        dictationHeaderTarget.isConnected && dictationHeaderTarget.getAttribute("data-testid") === "workspace-dictation-target" &&
        dictationHeaderTarget.closest('[data-testid="workspace-header"]') === header &&
        !chapterCountsHeaderTarget.closest('[hidden],[inert],[aria-hidden="true"]');
      setAdmittedCountsTarget(qualified ? chapterCountsHeaderTarget : null);
    };
    check();
    const observer = new view.MutationObserver(check);
    observer.observe(workspace, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["data-testid", "role", "aria-label", "hidden", "inert", "aria-hidden"] });
    for (const ancestor of ownerAncestors) observer.observe(ancestor, { childList: true, attributes: true,
      attributeFilter: ["hidden", "inert", "aria-hidden"] });
    return () => observer.disconnect();
  }, [editor, chapterCountsHeaderTarget, dictationHeaderTarget, requireChapterCountsHeaderFit]);
  const structuralCountsTarget = admittedCountsTarget === chapterCountsHeaderTarget && admittedCountsTarget?.isConnected
    ? admittedCountsTarget : null;
  const chapterLabel = chapter.isPrologue ? "Prologue" : `Chapter ${ordinal}`;
  const wordLabel = formatWords(words);
  const countText = `${chapterLabel} · ${wordLabel}`;
  const [countProbeRevision, setCountProbeRevision] = useState(0);
  const [countFit, setCountFit] = useState<{ target: HTMLElement; text: string; revision: number; fits: boolean } | null>(null);
  // Only the current owned compact panel lifecycle permits a new probe after
  // a covered header. Unknown or foreign obstruction still requires a fresh
  // positive full physical check; closing a panel alone proves no geometry.
  const countFitSuspended = requireChapterCountsHeaderFit && suspendChapterCountsHeaderFit;
  const fitCurrent = !countFitSuspended && !!countFit && countFit.target === structuralCountsTarget && countFit.text === countText && countFit.revision === countProbeRevision;
  const countProbeTarget = requireChapterCountsHeaderFit && !countFitSuspended && structuralCountsTarget && (!fitCurrent || countFit.fits)
    ? structuralCountsTarget : null;
  const countsPortal = structuralCountsTarget && (!requireChapterCountsHeaderFit || fitCurrent && countFit.fits)
    ? structuralCountsTarget : null;
  const liveCountPortal = countProbeTarget ?? countsPortal;
  // Unknown/failed geometry retains inline counts and the original aggregate.
  // A new actual text, viewport or physical owner can propose a fresh probe.
  useLayoutEffect(() => {
    if (!requireChapterCountsHeaderFit || countFitSuspended || !structuralCountsTarget) { setCountFit(null); return; }
    const view = structuralCountsTarget.ownerDocument.defaultView;
    if (!view) return;
    const reprobe = () => setCountProbeRevision(revision => revision + 1);
    view.addEventListener("resize", reprobe);
    view.visualViewport?.addEventListener("resize", reprobe);
    structuralCountsTarget.ownerDocument.fonts?.addEventListener("loadingdone", reprobe);
    return () => {
      view.removeEventListener("resize", reprobe);
      view.visualViewport?.removeEventListener("resize", reprobe);
      structuralCountsTarget.ownerDocument.fonts?.removeEventListener("loadingdone", reprobe);
    };
  }, [requireChapterCountsHeaderFit, countFitSuspended, structuralCountsTarget]);
  useLayoutEffect(() => {
    if (!countProbeTarget) return;
    const header = countProbeTarget.closest<HTMLElement>('[data-testid="workspace-header"]');
    const view = countProbeTarget.ownerDocument.defaultView;
    let active = true, frame = 0, previousResult: boolean | undefined;
    const check = () => {
      if (!active || previousResult === false) return;
      const fits = !!header && !!view?.ResizeObserver && !!view.MutationObserver && !!view.requestAnimationFrame &&
        !!view.cancelAnimationFrame && checkedUltrashortCountText(countProbeTarget, countText);
      if (fits === previousResult) return;
      previousResult = fits;
      setCountFit(previous => previous?.target === countProbeTarget && previous.text === countText &&
        previous.revision === countProbeRevision && previous.fits === fits ? previous :
        { target: countProbeTarget, text: countText, revision: countProbeRevision, fits });
    };
    check();
    if (!header || !view?.ResizeObserver || !view.MutationObserver || !view.requestAnimationFrame || !view.cancelAnimationFrame) return;
    const resize = new view.ResizeObserver(check);
    resize.observe(header);
    resize.observe(countProbeTarget);
    const mutation = new view.MutationObserver(check);
    mutation.observe(header, { childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "inert", "aria-hidden"] });
    // A foreign portaled control can move or clip this text without resizing the
    // header or mutating its subtree. While this candidate is projected, recheck
    // the exact current live fit once per frame; unchanged results never set state.
    const tick = () => {
      if (!active) return;
      check();
      if (previousResult === true) frame = view.requestAnimationFrame(tick);
    };
    if (previousResult === true) frame = view.requestAnimationFrame(tick);
    return () => {
      active = false;
      if (frame) view.cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
    };
  }, [countProbeTarget, countText, countProbeRevision]);
  const lineLabel = `${formatCount(lines)} ${pluralize(lines, "line")}`;
  const visibleReview =
    review?.editor === editor && review.request === reviewRequest && review.scope === reviewScope ? review : null;

  const sheet = (
    <div
      className={visibleReview ? "min-w-0 flex-1" : "w-full"}
      data-testid="manuscript-editor"
    >
      <div className="manuscript-page rounded-[var(--corner-xl)] bg-[var(--manuscript-bg)] px-4 pt-3 pb-16 shadow-[var(--elevation-2)] min-[700px]:pt-6 min-[700px]:pb-24 lg:pt-8" style={{ paddingInline: "clamp(var(--space-4), calc(8% - var(--space-2)), 56px)" }}>
        <div data-ultrashort-count-fit={requireChapterCountsHeaderFit ? fitCurrent ? countFit.fits ? "qualified" : "refused" : "pending" : undefined}
          className={`manuscript-meta tabular mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-(length:--text-caption-size) text-muted-foreground min-[700px]:mb-2 min-[700px]:gap-x-3 ${countsPortal ? "manuscript-meta--counts-portaled" : ""}`}>
          {liveCountPortal && createPortal(countText, liveCountPortal)}
          {countsPortal ? <span className="sr-only" data-testid="manuscript-line-count">{lineLabel}</span> : (
            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 min-[700px]:gap-x-2" data-testid="manuscript-chapter-counts">
              <span className="whitespace-nowrap">{chapterLabel}</span>
              <span className="opacity-50" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">{wordLabel}</span>
              <span className="hidden opacity-50 min-[700px]:inline" aria-hidden="true">·</span>
              <span className="sr-only min-[700px]:not-sr-only min-[700px]:whitespace-nowrap" data-testid="manuscript-line-count">
                {lineLabel}
              </span>
            </span>
          )}
          <span className="ml-auto inline-flex max-w-full flex-wrap items-center gap-2">
            <VoiceButton
              selectionOptionAvailable={!selectionEmpty || replaceArmed}
              selectionReplaceArmed={replaceArmed}
              readSelectionOption={readSelectionOption}
              onText={insertTranscript}
              onError={(error) => showVoiceError(error.message)}
              onAttempt={() => setVoiceError(null)}
              voiceStatusRevision={voiceStatusRevision}
              registerLocalDictationIdle={registerLocalDictationIdle}
              onLocalDictationIdleChange={onLocalDictationIdleChange}
              buttonPortalTarget={dictationHeaderTarget ?? null}
              canStartPortaled={readCurrentLocalDictationIdle}
            />
          </span>
        </div>
        <p role="alert" className="mb-3 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-destructive empty:mb-0">
          {voiceError && <span key={voiceError.occurrence}>{voiceError.message}</span>}
        </p>

        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => void commitTitle()}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          maxLength={400}
          spellCheck={false}
          aria-label="Chapter title"
          placeholder="Untitled chapter"
          className="chapter-title w-full bg-transparent px-0 tracking-[-0.2px] placeholder:text-muted-foreground/60"
        />

        <div ref={surface} className="manuscript-body manuscript thin-scroll mt-3 min-[700px]:mt-5">
          <InlineTextSurface options={options} onReady={onReady} />
        </div>

        {illustration && illustrationData ? (
          <figure className="mt-10 border-t border-[var(--border)] pt-6" data-testid="chapter-illustration">
            <img
              src={illustrationData}
              alt={illustration.prompt || `Illustration for ${chapter.title}`}
              className="w-full rounded-[var(--corner-lg)] bg-[var(--secondary)] object-contain"
            />
            <figcaption className="mt-2 text-(length:--text-caption-size) text-muted-foreground">
              {illustration.prompt || "Chapter illustration"} · {illustration.model}
            </figcaption>
          </figure>
        ) : null}
      </div>
    </div>
  );

  if (!visibleReview) {
    return <div className="mx-auto w-full max-w-[760px]">{sheet}</div>;
  }

  // The outer element type never changes with the layer, so painting findings never remounts the
  // editor: one view, one undo owner, one save path for the whole visit.
  return (
    <div className="mx-auto flex w-full max-w-[1120px] items-start gap-6">
      {sheet}
      <ReviewFindingsAside
        editor={visibleReview.historical ? null : visibleReview.editor}
        layer={visibleReview.layer}
        label={visibleReview.historical ? visibleReview.label : reviewLabel}
        active={active}
        onClearActive={clearActive}
        announcement={announcement}
        onRow={(key, element) => {
          if (element) rowRefs.current.set(key, element);
          else rowRefs.current.delete(key);
        }}
      />
    </div>
  );
});

/** The heading the findings list uses when a host gives none. */
const DEFAULT_REVIEW_LABEL = "Review findings";

/** Current findings offer text navigation. Historical findings keep the verified quote readable. */
function ReviewFindingsAside({
  editor,
  layer,
  label,
  active,
  announcement,
  onRow,
  onClearActive
}: {
  editor: InlineEditor | null;
  layer: ValidatedInlineLayer;
  label: string | undefined;
  active: InlineSpan | null;
  announcement: string;
  onRow: (key: string, element: HTMLElement | null) => void;
  onClearActive: () => void;
}) {
  const [category, setCategory] = useState("all");
  const lastCategory = useRef(category);
  const categories = [...new Set(layer.spans.map((span) => span.category))].sort();
  const visible = !editor || category === "all" ? layer.spans : layer.spans.filter((span) => span.category === category);
  const rows = groupFindings(visible);
  const totalFindings = visible === layer.spans ? rows.length : groupFindings(layer.spans).length;

  useEffect(() => {
    if (!editor) return;
    // Filtering only changes what is painted; no request, write or finding is removed. A real
    // filter change clears the transient "current" finding, so a row cannot stay current while its
    // mark is hidden; re-renders for other reasons keep it.
    if (lastCategory.current !== category) {
      lastCategory.current = category;
      onClearActive();
    }
    editor.setVisibility(
      category === "all" ? null : new Set(layer.spans.filter((span) => span.category === category).map(inlineSpanKey)),
      false
    );
  }, [category, editor, layer, onClearActive]);

  const activeKey = active ? findingKey(active) : null;
  const rowClass = "w-full rounded-[var(--corner-sm)] border border-[var(--border)] px-2 py-1 text-left";

  return (
    <aside
      aria-label="Review findings"
      className="glass mt-8 w-[300px] shrink-0 rounded-[var(--corner-lg)] p-4 text-(length:--text-caption-size) min-[1000px]:sticky min-[1000px]:top-4"
    >
      <h2 className="text-(length:--text-subheadline-size) font-semibold">{label || DEFAULT_REVIEW_LABEL}</h2>
      <p className="mt-1 text-muted-foreground" data-testid="review-count">
        {formatCount(rows.length)} of {formatCount(totalFindings)}{" "}
        {pluralize(totalFindings, "finding")} shown
      </p>

      {editor && categories.length > 1 ? (
        <label className="mt-3 block">
          <span className="text-muted-foreground">Show</span>
          <select
            aria-label="Filter findings by category"
            className="mt-1 w-full rounded-[var(--corner-sm)] border border-[var(--border)] bg-transparent px-2 py-1"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
          >
            <option value="all">All categories</option>
            {categories.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {editor ? (
        <div className="mt-3">
          <InlineReviewControls editor={editor} />
        </div>
      ) : null}

      <ol className="mt-3 space-y-2">
        {rows.map((row, index) => {
          const [first] = row.spans;
          const quotations = editor ? [first] : row.spans;
          const details = (
            <>
              <span className="font-medium">{first.category}</span>
              {row.spans.length > 1 ? <span className="text-muted-foreground"> · {row.spans.length} passages</span> : null}
              {quotations.map((span) => (
                <span
                  key={inlineSpanKey(span)}
                  className={editor ? "mt-1 block line-clamp-3 text-muted-foreground" : "mt-1 block whitespace-pre-wrap break-words text-muted-foreground"}
                >
                  “{editor ? span.quote.replace(/\s+/g, " ").trim().slice(0, 120) : span.quote}”
                </span>
              ))}
            </>
          );
          return (
            <li key={row.key}>
              {editor ? (
                <button
                  type="button"
                  ref={(element) => onRow(row.key, element)}
                  {...(row.key === activeKey ? { "aria-current": true as const } : {})}
                  aria-label={`Show ${first.category} finding ${index + 1} in the text`}
                  onClick={() => {
                    if (editor.getLayer() !== layer) return;
                    if (!editor.inspectSpan(first)) editor.inspectAt(first.from);
                  }}
                  className={`${rowClass} aria-[current=true]:border-[var(--primary)]`}
                >
                  {details}
                </button>
              ) : <div className={rowClass}>{details}</div>}
            </li>
          );
        })}
      </ol>

      <p role="status" aria-live="polite" className="mt-3 min-h-4 text-muted-foreground">
        {editor ? announcement : `Historical findings from saved revision ${layer.source.version}. Review marks are hidden.`}
      </p>
    </aside>
  );
}

interface FindingRow {
  key: string;
  spans: [InlineSpan, ...InlineSpan[]];
}

function findingKey(span: InlineSpan): string {
  return JSON.stringify([span.runId, span.findingId]);
}

/** Clamp a text offset, moving left one unit when it would split a surrogate pair. */
function safeTextOffset(text: string, offset: number): number {
  let at = Math.max(0, Math.min(offset, text.length));
  if (at > 0 && at < text.length) {
    const before = text.charCodeAt(at - 1);
    const after = text.charCodeAt(at);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) at -= 1;
  }
  return at;
}

function groupFindings(spans: readonly InlineSpan[]): FindingRow[] {
  const rows = new Map<string, FindingRow>();
  for (const span of spans) {
    const key = findingKey(span);
    const existing = rows.get(key);
    if (existing) existing.spans.push(span);
    else rows.set(key, { key, spans: [span] });
  }
  return [...rows.values()];
}

function describeInspection(inspection: InlineInspection, index: number, total: number): string {
  const overlap = inspection.choices.length > 1 ? ` ${inspection.choices.length} findings overlap this passage.` : "";
  const where = index >= 0 ? `Finding ${index + 1} of ${total}: ${inspection.active.category}.` : inspection.active.category;
  return `${inspection.action === "return" ? "Returned to the finding. " : ""}${where}${overlap}`;
}

/**
 * The mount keeps the automation contract the old textarea had: reading `value` returns the exact
 * editor text, and assigning it applies that text through the editor's ordinary compare-and-set
 * change path (never through a second save, undo or persistence owner). Native typing never touches
 * this shim; the hidden smoke and the existing DOM tests drive the same mounted surface through it.
 */
function installTextareaContract(element: HTMLElement, editor: InlineEditor): () => void {
  let pending: string | null = null;

  const apply = (): void => {
    if (pending === null) return;
    const text = pending;
    pending = null;
    const snapshot = editor.getSnapshot();
    if (!snapshot.destroyed && !snapshot.composing) editor.typeText(text, snapshot.revision);
  };

  Object.defineProperty(element, "value", {
    configurable: true,
    get: () => editor.getSnapshot().body,
    set: (next: string) => {
      pending = String(next);
    }
  });
  Object.defineProperty(element, "selectionStart", {
    configurable: true,
    get: () => editor.getSnapshot().selection.anchor,
    set: (offset: number) => {
      const snapshot = editor.getSnapshot();
      editor.setSelection({ anchor: offset, head: snapshot.selection.head });
    }
  });
  Object.defineProperty(element, "selectionEnd", {
    configurable: true,
    get: () => editor.getSnapshot().selection.head,
    set: (offset: number) => {
      const snapshot = editor.getSnapshot();
      editor.setSelection({ anchor: snapshot.selection.anchor, head: offset });
    }
  });

  element.addEventListener("change", apply);
  element.addEventListener("input", apply);
  return () => {
    element.removeEventListener("change", apply);
    element.removeEventListener("input", apply);
    for (const key of ["value", "selectionStart", "selectionEnd"]) delete (element as unknown as Record<string, unknown>)[key];
  };
}

/** The save status as one plain sentence, with the reason when a save failed. */
export function statusLabel(status: SaveStatus): string {
  switch (status.kind) {
    case "saved":
      return status.afterRetry ? `Saved ${savedTime(status.at)} after retrying` : `Saved ${savedTime(status.at)}`;
    case "dirty":
      return "Unsaved changes";
    case "saving":
      return "Saving…";
    case "conflict":
      return "Not saved";
    case "error":
      return `Not saved. ${saveProblem(status.message)} Your words are still here, and the studio keeps trying to save them.`;
  }
}

/** Why a save failed, as the save status shows it: the main process's sentence in plain words, never blank. */
export function saveProblem(message: string): string {
  const reason = plainSaveReason(message).trim();
  if (!reason) return "The library did not say why.";
  return /[.!?]$/.test(reason) ? reason : `${reason}.`;
}
