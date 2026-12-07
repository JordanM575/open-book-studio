import type {
  HistoryCaptureInput,
  HistoryComparison,
  HistoryListing,
  HistoryReadInput,
  HistoryRestoreInput,
  HistoryScope,
  HistoryUndoInput,
  StoredHistoryRecord
} from "@ai-book-studio/core/library/history";
import type { HistoryMutationResult, HistoryRecovery } from "@ai-book-studio/core/library/history-restore";
import type { Chapter } from "@ai-book-studio/core/schema";

export interface ChapterHistoryTarget extends HistoryScope {
  /** Stable identity of the current backing library instance, never a display title. */
  libraryId: string;
  /** Unique host navigation lifetime; returning to the same chapter gets a new value. */
  viewId: string;
}

export interface ChapterHistoryState {
  /** Host generation for every saved/draft/save-state transition, including batched A → B → A. */
  revision: number;
  saved: { version: number; hash: string } | null;
  dirty: boolean;
  pending: boolean;
  conflict: boolean;
  failed: boolean;
}

/** Host adapters validate scope/results and recheck the real save gate. No flush capability. */
export interface ChapterHistoryApi {
  list: (target: ChapterHistoryTarget) => Promise<HistoryListing>;
  read: (target: ChapterHistoryTarget, input: HistoryReadInput) => Promise<StoredHistoryRecord>;
  compare: (target: ChapterHistoryTarget, input: HistoryReadInput) => Promise<HistoryComparison>;
  capture: (target: ChapterHistoryTarget, input: HistoryCaptureInput) => Promise<StoredHistoryRecord>;
  /** Absent when the host has no recoverable-trash channel; the dialog then offers no control. */
  delete?: (target: ChapterHistoryTarget, input: { fileName: string; hash: string }) => Promise<{ trashedAt: string }>;
  /**
   * Absent when the host has no draft-gated restore channel; the dialog then offers no control.
   * A refusal throws with its host `code` preserved, so the dialog routes by code, never by text.
   */
  restore?: (target: ChapterHistoryTarget, input: HistoryRestoreInput) => Promise<HistoryMutationResult>;
  /** Absent without the gated undo channel. Refusals carry their host `code`, as restore does. */
  undo?: (target: ChapterHistoryTarget, input: HistoryUndoInput) => Promise<HistoryMutationResult>;
  /** Absent without the reconcile channel. Read-only; refusals carry their host `code`. */
  reconcile?: (target: ChapterHistoryTarget, input: HistoryReadInput) => Promise<HistoryRecovery>;
}

export interface ChapterHistoryDialogProps {
  open: boolean;
  target: ChapterHistoryTarget;
  chapterTitle: string;
  state: ChapterHistoryState;
  api: ChapterHistoryApi;
  onClose: () => void;
  /**
   * Called once with the confirmed chapter for a saved restore/undo result, and for a reconcile
   * that confirms the restored or undone bytes — only while the response is still live for the
   * current target. The parent owns the editor handoff; the dialog never touches the editor.
   */
  onRestored?: (chapter: Chapter) => void;
}
