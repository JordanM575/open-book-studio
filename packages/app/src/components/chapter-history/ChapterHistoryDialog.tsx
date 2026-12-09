import type {
  HistoryComparison,
  HistoryListing,
  HistoryReference,
  HistorySummary,
  StoredHistoryRecord
} from "@ai-book-studio/core/library/history";
import {
  historyReference,
  type HistoryMutationResult,
  type HistoryRecovery
} from "@ai-book-studio/core/library/history-restore";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent } from "@ai-book-studio/ui/dialog";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { HistoryComparisonText, HistoryRecordText } from "./HistoryText";
import type { ChapterHistoryDialogProps, ChapterHistoryState, ChapterHistoryTarget } from "./types";

export type { ChapterHistoryApi, ChapterHistoryDialogProps, ChapterHistoryState, ChapterHistoryTarget } from "./types";

interface Detail {
  mode: "open" | "compare";
  summary: HistorySummary;
  loading: boolean;
  record: StoredHistoryRecord | null;
  comparison: HistoryComparison | null;
  error: string | null;
}

/** The preflight binding: the confirmed compare identity a restore dispatch must still match. */
interface RestoreConfirmation {
  fileName: string;
  id: string;
  hash: string;
  label: string;
  capturedAt: string;
  sourceVersion: number;
  sourceHash: string;
}

interface RestoreOutcome {
  operation: "restore" | "undo";
  status: string | null;
  error: string | null;
}

interface UndoOffer {
  intent: HistoryReference;
  source: { version: number; hash: string };
}

interface RecoveryView {
  fileName: string;
  label: string;
  loading: boolean;
  result: HistoryRecovery | null;
  error: string | null;
}

interface MutationContext {
  label: string;
  intentIdsBefore: Set<string>;
  summaryFileName: string | null;
  current: () => boolean;
}

function labelError(value: string): string | null {
  if (!value.trim()) return "Enter a snapshot label.";
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return "Use a single-line label without control characters.";
  if (Array.from(value).length > 200) return "Use at most 200 Unicode characters. Your label has not been shortened.";
  return null;
}

function savedTokenValid(state: ChapterHistoryState): boolean {
  return state.saved !== null && Number.isSafeInteger(state.saved.version) && state.saved.version >= 0 && /^[a-f0-9]{64}$/.test(state.saved.hash);
}

function captureGate(state: ChapterHistoryState): string | null {
  if (state.conflict) return "Resolve the chapter conflict in the editor before keeping a snapshot.";
  if (state.pending) return "Wait for the pending save to finish before keeping a snapshot.";
  if (state.failed) return "Resolve the failed save in the editor before keeping a snapshot.";
  if (state.dirty) return "Save or discard the unsaved draft in the editor before keeping a snapshot.";
  if (!savedTokenValid(state)) return "A confirmed saved version and hash are required to keep a snapshot.";
  return null;
}

/**
 * The dialog's own concise restore wording. The host's `saved-source-required` message is a
 * separate, longer sentence shown only if the host gate fires despite this local one.
 */
function restoreGate(state: ChapterHistoryState): string | null {
  if (state.conflict) return "Resolve the chapter conflict in the editor before restoring a snapshot.";
  if (state.pending) return "Wait for the pending save to finish before restoring a snapshot.";
  if (state.failed) return "Resolve the failed save in the editor before restoring a snapshot.";
  if (state.dirty) return "Save or discard the unsaved draft in the editor before restoring a snapshot.";
  if (!savedTokenValid(state)) return "A confirmed saved version and hash are required to restore a snapshot.";
  return null;
}

/** Each reconcile status in its own plain words; an uncertain write is never called canceled. */
const RECOVERY_COPY: Record<HistoryRecovery["status"], string> = {
  "base-matches": "The chapter still holds the earlier text.",
  "restore-matches": "The restoration reached the chapter.",
  "undo-matches": "The undo was already applied.",
  "changed": "The chapter changed since the restoration.",
  "uncertain": "The restoration could not be confirmed.",
  "unavailable": "The restore record is unavailable."
};

/** The adapter preserves the host refusal code on the thrown error; transport rejections have none. */
function throwCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
}

function draftDisclosure(state: ChapterHistoryState): string {
  if (state.dirty) return "Your unsaved editor draft is excluded from history and comparisons.";
  if (state.pending) return "A save is pending. Its editor text is excluded from comparisons until confirmed saved.";
  if (state.conflict) return "A conflict is unresolved. Editor drafts and conflict copies are excluded from comparisons.";
  if (state.failed) return "The last save failed. Unsaved editor text is excluded from comparisons.";
  return "No unsaved editor draft is reported. Comparisons use only the confirmed saved text.";
}

function matchesScope(record: StoredHistoryRecord | HistorySummary, target: ChapterHistoryTarget): boolean {
  return record.meta.bookId === target.bookId && record.meta.chapterId === target.chapterId;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The history operation could not be completed. Check access to the library folder.";
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A closed dialog has no session. A changed identity gets a fresh session, including A → B → A. */
export function ChapterHistoryDialog(props: ChapterHistoryDialogProps) {
  if (!props.open) return null;
  const { libraryId, bookId, chapterId, viewId } = props.target;
  return <HistorySession key={JSON.stringify([libraryId, bookId, chapterId, viewId])} {...props} />;
}

function HistorySession({ target: suppliedTarget, chapterTitle, state, api, onClose, onRestored }: ChapterHistoryDialogProps) {
  const [target] = useState(() => ({ ...suppliedTarget }));
  const [closed, setClosed] = useState(false);
  const [listing, setListing] = useState<HistoryListing | null>(null);
  const [listLoad, setListLoad] = useState<"loading" | "focused-refresh" | null>(null);
  const listPending = listLoad !== null;
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [label, setLabel] = useState("");
  const [capturePending, setCapturePending] = useState(false);
  const [captureStatus, setCaptureStatus] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureSource, setCaptureSource] = useState<ChapterHistoryState["saved"]>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<HistorySummary | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteStatus, setDeleteStatus] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<RestoreConfirmation | null>(null);
  const [mutationPending, setMutationPending] = useState<"restore" | "undo" | null>(null);
  const [outcome, setOutcome] = useState<RestoreOutcome | null>(null);
  const [undoOffer, setUndoOffer] = useState<UndoOffer | null>(null);
  const [recovery, setRecovery] = useState<RecoveryView | null>(null);
  const [reconcilePending, setReconcilePending] = useState(false);
  const [outcomeEpoch, setOutcomeEpoch] = useState(0);
  const live = useRef(false);
  const closing = useRef(false);
  const generation = useRef(0);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const detailMode = useRef<Detail["mode"] | null>(null);
  const capturing = useRef(false);
  const deleting = useRef(false);
  const restoring = useRef(false);
  const mutationEpoch = useRef(0);
  const reconcileRequest = useRef(0);
  const latestListing = useRef<HistoryListing | null>(null);
  const compareExpected = useRef<{ version: number; hash: string } | null>(null);
  const suppressDetailFocus = useRef(false);
  const reviewRequired = useRef(false);
  const recoveryEpoch = useRef(0);
  const lastCapturedLabel = useRef<string | null>(null);
  const sourceRevision = useRef(0);
  const latestState = useRef(state);
  const latestOnRestored = useRef(onRestored);
  const sourceKey = JSON.stringify([state.revision, state.saved?.version, state.saved?.hash, state.dirty, state.pending, state.conflict, state.failed]);
  const previousSource = useRef(sourceKey);
  const labelId = useId();
  const hintId = useId();
  const gateId = useId();
  const deleteErrorId = useId();
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const cancelDeleteButton = useRef<HTMLButtonElement>(null);
  const deleteActions = useRef<HTMLDivElement>(null);
  const openRecordButtons = useRef(new Map<string, HTMLButtonElement>());
  const deleteFocus = useRef<{
    neighbors: HistoryReference[];
    outcome: "pending" | "moved" | "refused";
  } | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const restoreOutcome = useRef<HTMLElement>(null);
  const restoreHeading = useRef<HTMLHeadingElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      generation.current += 1;
    };
  }, []);

  useLayoutEffect(() => {
    latestState.current = state;
    latestOnRestored.current = onRestored;
    if (previousSource.current === sourceKey) return;
    previousSource.current = sourceKey;
    sourceRevision.current += 1;
    // The parent's saved token moves to the restored chapter right after a saved result. An
    // automatic re-compare bound to that exact token survives the propagation; anything else —
    // a manual compare, or a token that is not the expected one — is invalidated as before.
    const expected = compareExpected.current;
    const propagated = expected !== null && state.saved !== null &&
      state.saved.version === expected.version && state.saved.hash === expected.hash;
    if (detailMode.current === "compare" && !propagated) {
      detailRequest.current += 1;
      compareExpected.current = null;
      setDetail((current) => current?.mode === "compare" ? {
        ...current, loading: false, comparison: null,
        error: "The saved source or editor save state changed. Compare again to review the current saved text."
      } : current);
    }
    // Any save-state transition ends the preflight binding under review.
    setConfirmRestore(null);
  }, [sourceKey, state, onRestored]);

  const refresh = useCallback(async (reviewed: boolean, afterDelete = false) => {
    if (!live.current) return;
    const request = ++listRequest.current;
    const lifetime = generation.current;
    const reviewEpoch = reviewed && reviewRequired.current ? recoveryEpoch.current : null;
    const current = () => live.current && generation.current === lifetime && listRequest.current === request;
    detailRequest.current += 1;
    detailMode.current = null;
    compareExpected.current = null;
    setDetail(null);
    setDeleteTarget(null);
    setDeleteError(null);
    // Keep the author's current position if the delete starts a reload while they are on Refresh.
    const keepRefreshFocus = afterDelete && document.activeElement === refreshButton.current;
    setListLoad(keepRefreshFocus ? "focused-refresh" : "loading");
    setListError(null);
    try {
      const result = await api.list(target);
      if (!current()) return;
      // A bad adapter result must not display another chapter's records.
      const records = result.records.filter((record) => matchesScope(record, target));
      const issues = [...result.issues, ...result.records.filter((record) => !matchesScope(record, target)).map((record) => ({
        fileName: record.fileName, code: "identity" as const, message: "This record belongs to another book or chapter and cannot be opened here."
      }))];
      const next = { records: [...records].sort((a, b) => compareText(b.meta.capturedAt, a.meta.capturedAt) || compareText(a.fileName, b.fileName)), issues };
      latestListing.current = next;
      setListing(next);
      if (reviewEpoch !== null && reviewEpoch === recoveryEpoch.current) {
        reviewRequired.current = false;
        setNeedsReview(false);
      }
    } catch (error) {
      if (current()) setListError(`History could not be refreshed. ${errorText(error)} Use Refresh history to try again.`);
    } finally {
      if (current()) setListLoad(null);
    }
  }, [api.list, target]);

  useEffect(() => { void refresh(false); }, [refresh]);

  useLayoutEffect(() => {
    const handoff = deleteFocus.current;
    if (!handoff || handoff.outcome === "pending" || deletePending || listPending) return;
    if (!live.current || document.activeElement !== historyHeading.current) {
      deleteFocus.current = null;
      return;
    }
    let next = capturePending ? null : refreshButton.current;
    if (handoff.outcome === "refused") next = cancelDeleteButton.current ?? next;
    else if (listing && !listError) {
      const refreshed = new Map(listing.records.map((record) => [record.fileName, record]));
      for (const neighbor of handoff.neighbors) {
        const record = refreshed.get(neighbor.fileName);
        if (record?.meta.id !== neighbor.id || record.hash !== neighbor.hash) continue;
        const button = openRecordButtons.current.get(neighbor.fileName);
        if (button?.isConnected && !button.disabled) {
          next = button;
          break;
        }
      }
    }
    if (!next?.isConnected || next.disabled) return;
    deleteFocus.current = null;
    if (next === cancelDeleteButton.current && deleteActions.current) {
      next.focus({ preventScroll: true });
      deleteActions.current.scrollIntoView({ block: "nearest" });
    } else next.focus();
  }, [deletePending, listPending, listing, listError, capturePending]);

  useEffect(() => {
    if (detail && !detail.loading) {
      // An automatic post-result re-compare rebinds silently; focus stays on the restore outcome.
      if (suppressDetailFocus.current) suppressDetailFocus.current = false;
      else detailHeading.current?.focus();
    }
  }, [detail]);

  useEffect(() => {
    if (confirmRestore) confirmHeading.current?.focus();
  }, [confirmRestore]);

  useLayoutEffect(() => {
    // The confirmation is below the records. Reveal progress when it takes over,
    // before the checked operation returns and refreshes the pane.
    if (mutationPending === "restore") restoreOutcome.current?.scrollIntoView({ block: "nearest" });
  }, [mutationPending]);

  // After a terminal outcome, focus the actionable successor (Undo restore) or the outcome
  // heading. Clearing the offer — a dispatch consumed it — returns focus to the heading.
  useEffect(() => {
    if (outcomeEpoch === 0) return;
    const undo = undoButton.current;
    if (undoOffer && undo && !undo.disabled) {
      // Reveal the message as well as the action when handing focus to Undo.
      restoreOutcome.current?.scrollIntoView({ block: "nearest" });
      undo.focus({ preventScroll: true });
    } else {
      restoreHeading.current?.focus();
    }
  }, [outcomeEpoch, undoOffer]);

  async function openRecord(summary: HistorySummary, mode: Detail["mode"], expectedSource?: { version: number; hash: string }, auto = false) {
    if (!live.current) return;
    const request = ++detailRequest.current;
    const lifetime = generation.current;
    const revision = sourceRevision.current;
    const source = expectedSource ?? latestState.current.saved;
    const current = () => live.current && generation.current === lifetime && detailRequest.current === request;
    detailMode.current = mode;
    compareExpected.current = mode === "compare" ? expectedSource ?? null : null;
    suppressDetailFocus.current = auto;
    setConfirmRestore(null);
    setDetail({ mode, summary, loading: true, record: null, comparison: null, error: null });
    const input = { bookId: target.bookId, chapterId: target.chapterId, fileName: summary.fileName };
    try {
      const result = mode === "open" ? await api.read(target, input) : await api.compare(target, input);
      if (!current()) return;
      const comparison = mode === "compare" ? result as HistoryComparison : null;
      const record = comparison ? comparison.snapshot : result as StoredHistoryRecord;
      if (!matchesScope(record, target) || record.fileName !== summary.fileName || record.meta.id !== summary.meta.id || record.hash !== summary.hash) {
        throw new Error("The selected history record changed or has a different identity. Refresh history before opening it again.");
      }
      if (comparison) {
        const saved = latestState.current.saved;
        const matches = source !== null && comparison.basis === "saved" &&
          comparison.current.bookId === target.bookId && comparison.current.chapterId === target.chapterId &&
          comparison.current.version === source.version && comparison.current.hash === source.hash;
        // An expected rebind confirms against the terminal chapter, not the dispatch revision:
        // intermediate save-state transitions cannot invalidate identical confirmed bytes.
        const confirmed = expectedSource !== undefined
          ? matches && saved?.version === source?.version && saved?.hash === source?.hash
          : sourceRevision.current === revision && matches;
        if (!confirmed) {
          throw new Error("The saved source changed or could not be confirmed. Refresh the chapter's saved state in the editor, then compare again.");
        }
      }
      setDetail({ mode, summary, loading: false, record, comparison, error: null });
    } catch (error) {
      if (current()) setDetail({ mode, summary, loading: false, record: null, comparison: null, error: errorText(error) });
    }
  }

  async function capture() {
    const currentState = latestState.current;
    if (!live.current || capturing.current || reviewRequired.current || lastCapturedLabel.current === label || captureGate(currentState) || labelError(label) || !currentState.saved) return;
    const source = { status: "saved" as const, ...currentState.saved };
    const revision = sourceRevision.current;
    const lifetime = generation.current;
    const current = () => live.current && generation.current === lifetime;
    capturing.current = true;
    setCapturePending(true);
    setCaptureSource({ version: source.version, hash: source.hash });
    setCaptureError(null);
    setCaptureStatus(null);
    try {
      const record = await api.capture(target, { bookId: target.bookId, chapterId: target.chapterId, label, source });
      if (!current()) return;
      if (!matchesScope(record, target) || record.meta.kind !== "snapshot" || record.meta.sourceVersion !== source.version || record.meta.sourceHash !== source.hash) {
        throw new Error("The capture response did not confirm the requested saved source. A snapshot may already exist.");
      }
      lastCapturedLabel.current = label;
      setLabel("");
      setCaptureStatus(`Snapshot “${record.meta.label}” kept from saved version ${source.version}.${sourceRevision.current !== revision ? " The editor save state changed while capture was pending; this snapshot represents the requested earlier saved source." : ""}`);
      void refresh(false);
    } catch (error) {
      if (current()) {
        setCaptureError(`Capture could not be confirmed. ${errorText(error)} Review the records with Refresh history before trying again; a complete snapshot may already exist.`);
        recoveryEpoch.current += 1;
        reviewRequired.current = true;
        setNeedsReview(true);
      }
    } finally {
      if (current()) {
        capturing.current = false;
        setCapturePending(false);
      }
    }
  }

  async function confirmDelete(summary: HistorySummary, button: HTMLButtonElement) {
    const remove = api.delete;
    if (!live.current || deleting.current || !remove) return;
    const lifetime = generation.current;
    const current = () => live.current && generation.current === lifetime;
    deleting.current = true;
    if (button === document.activeElement && historyHeading.current) {
      const records = listing?.records ?? [];
      const position = records.indexOf(summary);
      const neighbors = records.map((record, index) => ({ record, index }))
        .filter(({ record }) => record.fileName !== summary.fileName)
        .sort((a, b) => Math.abs(a.index - position) - Math.abs(b.index - position) || b.index - a.index)
        .map(({ record }) => ({ fileName: record.fileName, id: record.meta.id, hash: record.hash }));
      // The list heading stays mounted while Confirm is disabled and the record list reloads.
      historyHeading.current.focus();
      deleteFocus.current = { neighbors, outcome: "pending" };
    }
    setDeletePending(true);
    setDeleteError(null);
    setDeleteStatus(null);
    try {
      const result = await remove(target, { fileName: summary.fileName, hash: summary.hash });
      if (!current()) return;
      if (typeof result.trashedAt !== "string" || !result.trashedAt.startsWith(`.studio/trash/${target.bookId}/`)) {
        throw new Error("The delete response did not confirm a record in this book's trash. Review history before trying again.");
      }
      if (deleteFocus.current) deleteFocus.current.outcome = "moved";
      setDeleteStatus(`Moved “${summary.meta.label}” to ${result.trashedAt}. It can be restored from the trash.`);
      setDeleteTarget(null);
      setDetail((active) => active?.summary.fileName === summary.fileName ? null : active);
      void refresh(false, true);
    } catch (error) {
      if (current()) {
        if (deleteFocus.current) deleteFocus.current.outcome = "refused";
        setDeleteError(`Delete was not confirmed. ${errorText(error)}`);
      }
    } finally {
      if (current()) {
        deleting.current = false;
        setDeletePending(false);
      }
    }
  }

  function openRestoreConfirm(): void {
    const comparison = detail?.mode === "compare" ? detail.comparison : null;
    const saved = latestState.current.saved;
    if (!live.current || !comparison || !saved || !api.restore || restoreGate(latestState.current) || mutationPending !== null) return;
    const snapshot = comparison.snapshot;
    setConfirmRestore({
      fileName: snapshot.fileName, id: snapshot.meta.id, hash: snapshot.hash,
      label: snapshot.meta.label, capturedAt: snapshot.meta.capturedAt,
      sourceVersion: saved.version, sourceHash: saved.hash
    });
  }

  function beginMutation(operation: "restore" | "undo"): MutationContext {
    const epoch = ++mutationEpoch.current;
    const lifetime = generation.current;
    // A newer mutation supersedes every follow-up of an older one: its reconcile, re-list and
    // re-compare apply nothing. Any in-flight recovery review is retired with the old outcome.
    reconcileRequest.current += 1;
    setReconcilePending(false);
    restoring.current = true;
    setConfirmRestore(null);
    setOutcome({ operation, status: null, error: null });
    setUndoOffer(null);
    setRecovery(null);
    setMutationPending(operation);
    return {
      label: "",
      intentIdsBefore: new Set((listing?.records ?? []).filter((record) => record.meta.kind === "intent").map((record) => record.meta.id)),
      summaryFileName: detail?.summary.fileName ?? null,
      current: () => live.current && generation.current === lifetime && mutationEpoch.current === epoch
    };
  }

  async function dispatchRestore(): Promise<void> {
    const operation = api.restore;
    const confirmation = confirmRestore;
    const comparison = detail?.mode === "compare" ? detail.comparison : null;
    const saved = latestState.current.saved;
    if (!live.current || restoring.current || !operation || !confirmation || !comparison || !saved || restoreGate(latestState.current)) return;
    const snapshot = comparison.snapshot;
    // The preflight binding is the compare identity: the selected reference plus the saved
    // source version and hash. A broken binding returns to compare without dispatching.
    if (snapshot.fileName !== confirmation.fileName || snapshot.meta.id !== confirmation.id ||
      snapshot.hash !== confirmation.hash ||
      comparison.current.version !== confirmation.sourceVersion ||
      comparison.current.hash !== confirmation.sourceHash ||
      saved.version !== confirmation.sourceVersion || saved.hash !== confirmation.sourceHash) {
      setConfirmRestore(null);
      return;
    }
    const context = beginMutation("restore");
    context.label = confirmation.label;
    try {
      const result = await operation(target, {
        bookId: target.bookId, chapterId: target.chapterId,
        source: { status: "saved", version: confirmation.sourceVersion, hash: confirmation.sourceHash },
        selected: historyReference(snapshot)
      });
      if (!context.current()) return;
      restoring.current = false;
      setMutationPending(null);
      await applyMutationResult("restore", result, context);
    } catch (error) {
      if (!context.current()) return;
      restoring.current = false;
      setMutationPending(null);
      await applyMutationThrow("restore", error, context);
    }
  }

  async function dispatchUndo(): Promise<void> {
    const operation = api.undo;
    const offer = undoOffer;
    if (!live.current || restoring.current || !operation || !offer || restoreGate(latestState.current)) return;
    const context = beginMutation("undo");
    try {
      const result = await operation(target, {
        bookId: target.bookId, chapterId: target.chapterId,
        intent: offer.intent,
        source: { status: "saved", version: offer.source.version, hash: offer.source.hash }
      });
      if (!context.current()) return;
      restoring.current = false;
      setMutationPending(null);
      await applyMutationResult("undo", result, context);
    } catch (error) {
      if (!context.current()) return;
      restoring.current = false;
      setMutationPending(null);
      await applyMutationThrow("undo", error, context);
    }
  }

  async function applyMutationResult(operation: "restore" | "undo", result: HistoryMutationResult, context: MutationContext): Promise<void> {
    switch (result.status) {
      case "saved": {
        const unsaved = latestState.current.dirty || latestState.current.pending || latestState.current.conflict || latestState.current.failed
          ? " Your unsaved text is still in the editor." : "";
        setOutcome({
          operation,
          status: operation === "restore"
            ? `Restored “${context.label}”. Your previous saved text is kept as “Before restoration”.${unsaved}`
            : `Undone. The chapter is back to the text from before the restoration.${unsaved}`,
          error: null
        });
        setOutcomeEpoch((epoch) => epoch + 1);
        latestOnRestored.current?.(result.chapter);
        if (!result.finalized) {
          await reconcileAfterUnfinalized(result, context);
          if (!context.current()) return;
        } else if (operation === "restore") {
          // A finalized undo spends its intent: Undo restore is never re-offered after it.
          setUndoOffer({
            intent: historyReference(result.intent),
            source: { version: result.chapter.version, hash: result.chapter.hash }
          });
        }
        await refreshAfterTerminal(context, { version: result.chapter.version, hash: result.chapter.hash });
        return;
      }
      case "conflict": {
        setOutcome({
          operation,
          status: operation === "restore"
            ? `The chapter changed while restoring, so nothing was overwritten. The snapshot text was kept as a conflict copy at ${result.conflict.savedAs}.`
            : `The chapter changed since the restoration, so the undo was not applied. The text from before the restoration was kept as a conflict copy at ${result.conflict.savedAs}.`,
          error: null
        });
        setOutcomeEpoch((epoch) => epoch + 1);
        await refreshAfterTerminal(context);
        return;
      }
      case "canceled": {
        setOutcome({
          operation,
          status: operation === "restore"
            ? "Restore canceled. The chapter was not changed."
            : "Undo canceled. The chapter was not changed.",
          error: null
        });
        setOutcomeEpoch((epoch) => epoch + 1);
        await refreshAfterTerminal(context);
        return;
      }
      case "failed": {
        setOutcome({ operation, status: null, error: result.message });
        setOutcomeEpoch((epoch) => epoch + 1);
        await refreshAfterTerminal(context);
        return;
      }
      case "uncertain": {
        setOutcome({ operation, status: null, error: result.message });
        if (result.intent) {
          setRecovery({ fileName: result.intent.fileName, label: result.intent.meta.label, loading: false, result: null, error: null });
        }
        setOutcomeEpoch((epoch) => epoch + 1);
        await refreshAfterTerminal(context);
        return;
      }
    }
  }

  async function applyMutationThrow(operation: "restore" | "undo", error: unknown, context: MutationContext): Promise<void> {
    // Throw routing is by code, never by message text. The gate refusal changes nothing and
    // re-lists nothing; any other throw is an uncertain outcome, never a cancellation.
    if (throwCode(error) === "saved-source-required") {
      setOutcome({ operation, status: null, error: errorText(error) });
      setOutcomeEpoch((epoch) => epoch + 1);
      return;
    }
    setOutcome({ operation, status: null, error: errorText(error) });
    await refresh(false);
    if (!context.current()) return;
    // Intent binding is by set difference, not "newest": exactly one new intent id binds the
    // offered review; zero or several direct the author to the intent record in the list.
    const fresh = latestListing.current?.records.filter((record) => record.meta.kind === "intent") ?? [];
    const added = fresh.filter((record) => !context.intentIdsBefore.has(record.meta.id));
    if (added.length === 1 && added[0]) {
      setRecovery({ fileName: added[0].fileName, label: added[0].meta.label, loading: false, result: null, error: null });
    } else {
      setOutcome((active) => active ? {
        ...active,
        status: "Find the restore intent in the history list and choose Review recovery to check what was kept."
      } : active);
    }
    setOutcomeEpoch((epoch) => epoch + 1);
  }

  /** An unfinalized save reconciles once, automatically, only to decide the Undo offer. */
  async function reconcileAfterUnfinalized(
    result: Extract<HistoryMutationResult, { status: "saved" }>,
    context: MutationContext
  ): Promise<void> {
    const reconcile = api.reconcile;
    if (!reconcile) return;
    try {
      const recovery = await reconcile(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: result.intent.fileName });
      if (!context.current()) return;
      // The saved result already resynced the editor: this reconcile never calls onRestored
      // again and never renders a recovery review. Undo is offered exactly when available.
      if (recovery.undoAvailable && recovery.current) {
        setUndoOffer({
          intent: historyReference(result.intent),
          source: { version: recovery.current.version, hash: recovery.current.hash }
        });
        setOutcomeEpoch((epoch) => epoch + 1);
      }
    } catch (error) {
      if (!context.current()) return;
      const message = errorText(error);
      setOutcome((active) => active ? { ...active, error: message } : active);
      setOutcomeEpoch((epoch) => epoch + 1);
    }
  }

  async function refreshAfterTerminal(context: MutationContext, expected?: { version: number; hash: string }): Promise<void> {
    await refresh(false);
    if (!context.current()) return;
    // Rebind the saved source identity for the record whose detail was open, when it is still
    // listed. Restore stays unavailable until both steps settle: the refresh clears the old
    // detail, and no control renders again until the re-compare confirms the current source.
    const summary = context.summaryFileName !== null
      ? latestListing.current?.records.find((record) => record.fileName === context.summaryFileName) ?? null
      : null;
    if (!summary) return;
    await openRecord(summary, "compare", expected, true);
  }

  async function dispatchReconcile(fileName: string, label: string): Promise<void> {
    const operation = api.reconcile;
    if (!live.current || !operation) return;
    const request = ++reconcileRequest.current;
    const lifetime = generation.current;
    const current = () => live.current && generation.current === lifetime && reconcileRequest.current === request;
    setReconcilePending(true);
    setRecovery({ fileName, label, loading: true, result: null, error: null });
    try {
      const result = await operation(target, { bookId: target.bookId, chapterId: target.chapterId, fileName });
      if (!current()) return;
      setRecovery({ fileName, label, loading: false, result, error: null });
      // A confirmed write resyncs a clean editor; a matching undo needs no further action.
      if ((result.status === "restore-matches" || result.status === "undo-matches") && result.current) {
        latestOnRestored.current?.(result.current);
      }
      if (result.undoAvailable && result.current) {
        setUndoOffer({
          intent: historyReference(result.intent),
          source: { version: result.current.version, hash: result.current.hash }
        });
      }
      setOutcomeEpoch((epoch) => epoch + 1);
    } catch (error) {
      if (!current()) return;
      setRecovery({ fileName, label, loading: false, result: null, error: errorText(error) });
    } finally {
      if (current()) setReconcilePending(false);
    }
  }

  function close() {
    if (!live.current || closing.current) return;
    closing.current = true;
    live.current = false;
    generation.current += 1;
    setClosed(true);
    // Closing the leaf is final for this lifetime even if its host notification fails.
    try { onClose(); } catch { /* Never duplicate close or revive a dispatched capture. */ }
  }

  const gate = captureGate(state);
  const restoreReason = restoreGate(state);
  const invalidLabel = labelError(label);
  const keepRefreshFocus = listLoad === "focused-refresh";
  const confirming = confirmRestore && detail?.mode === "compare" && detail.comparison && confirmRestore.fileName === detail.summary.fileName ? confirmRestore : null;
  const showRestoreOutcome = Boolean(outcome || mutationPending || recovery || undoOffer);
  const mutationStatus = mutationPending === "restore" ? "Restoring the snapshot…"
    : mutationPending === "undo" ? "Undoing the restoration…" : outcome?.status;
  return (
    <Dialog open={!closed} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent title="Chapter history" description={chapterTitle} className="w-[900px]">
        <div className="space-y-5 wrap-anywhere text-(length:--text-body-size)">
          <section ref={restoreOutcome} aria-label={showRestoreOutcome ? "Restore outcome" : undefined} className={showRestoreOutcome ? "space-y-2" : "sr-only"}>
            {showRestoreOutcome ? <h2 ref={restoreHeading} tabIndex={-1} className="font-medium">{outcome ? (outcome.operation === "undo" ? "Undo result" : "Restore result") : "Recovery review"}</h2> : null}
            {/* Keep the live region mounted so progress and completion are updates to the same status. */}
            <p role="status" className="empty:sr-only">{mutationStatus}</p>
            {outcome?.error ? <p role="alert">{outcome.error}</p> : null}
            {undoOffer && !mutationPending ? <div><Button ref={undoButton} variant="primary" disabled={restoreGate(state) !== null} onClick={() => { void dispatchUndo(); }}>Undo restore</Button></div> : null}
            {recovery ? (
              <div className="space-y-2">
                <p>Recovery review · {recovery.label}</p>
                {recovery.loading ? <p role="status">Reviewing the restore intent…</p> : null}
                {recovery.error ? <p role="alert">{recovery.error}</p> : null}
                {recovery.result ? <p role="status">{RECOVERY_COPY[recovery.result.status]}</p> : null}
                {!recovery.loading ? <Button variant="secondary" disabled={reconcilePending} onClick={() => { void dispatchReconcile(recovery.fileName, recovery.label); }}>Review recovery</Button> : null}
              </div>
            ) : null}
          </section>
          <p>History uses saved text only. Browsing and comparing do not save or flush the editor.</p>
          <p role="status">{draftDisclosure(state)}</p>
          {state.saved ? <p className="break-all text-(length:--text-caption-size) text-muted-foreground">Current saved source · version {state.saved.version} · raw file hash {state.saved.hash}</p> : <p>No confirmed current saved source is available. Existing records can still be opened.</p>}
          <form onSubmit={(event) => { event.preventDefault(); void capture(); }} className="space-y-2">
            <label htmlFor={labelId} className="block font-medium">Snapshot label</label>
            <textarea id={labelId} rows={1} value={label} disabled={capturePending} aria-describedby={`${hintId} ${gateId}`} aria-invalid={label.length > 0 && invalidLabel !== null}
              className="w-full rounded-[var(--corner-md)] border border-border bg-background p-2 text-foreground"
              onChange={(event) => { lastCapturedLabel.current = null; setLabel(event.target.value); }} />
            <p id={hintId} className="text-(length:--text-caption-size) text-muted-foreground">{Array.from(label).length} / 200 Unicode characters · Single line, no controls. Outer spaces are trimmed only when captured.</p>
            {label.length > 0 && invalidLabel ? <p role="alert">{invalidLabel}</p> : null}
            <p id={gateId}>{gate ?? "Ready to keep the exact current saved source shown above."}</p>
            <Button type="submit" variant="primary" disabled={capturePending || needsReview || gate !== null || invalidLabel !== null}>Keep snapshot</Button>
          </form>
          <p role="status" aria-live="polite">{capturePending ? "Keeping the requested saved snapshot. Closing this dialog does not cancel a dispatched capture." : captureStatus}</p>
          {captureSource ? <p className="break-all text-(length:--text-caption-size) text-muted-foreground">Capture request source · version {captureSource.version} · raw file hash {captureSource.hash}</p> : null}
          {captureError ? <p role="alert">{captureError}</p> : null}
          <section aria-label="History records" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 ref={historyHeading} tabIndex={-1} onBlur={() => { deleteFocus.current = null; }} className="font-medium">Saved history</h2>
              <Button ref={refreshButton} variant="secondary"
                disabled={!keepRefreshFocus && (listPending || capturePending)}
                aria-disabled={keepRefreshFocus || undefined}
                tabIndex={keepRefreshFocus ? -1 : undefined}
                className="aria-disabled:opacity-40"
                onBlur={() => setListLoad((load) => load === "focused-refresh" ? "loading" : load)}
                onClick={() => { if (!listPending && !capturePending) void refresh(true); }}>Refresh history</Button>
            </div>
            <p role="status">{listPending ? "Loading history…" : listing ? `${listing.records.length} records · ${listing.records.reduce((sum, item) => sum + item.size, 0)} bytes in available records · ${listing.issues.length} unavailable` : "History has not loaded."}</p>
            {api.delete ? null : <p>Deletion is not available in this host. No record can be moved to trash here.</p>}
            {deletePending || deleteStatus ? <p role="status">{deletePending ? "Moving the record to the trash…" : deleteStatus}</p> : null}
            {deleteError && !deleteTarget ? <p role="alert">{deleteError}</p> : null}
            {listError ? <p role="alert">{listError}</p> : null}
            {listing?.records.length === 0 && listing.issues.length === 0 ? <p>No saved history yet.</p> : null}
            <ul className="space-y-3">
            {listing?.records.map((summary) => {
              const confirmingDelete = deleteTarget?.fileName === summary.fileName;
              return (
                  <li key={summary.fileName} className="rounded-[var(--corner-md)] border border-border p-3">
                    <p className="whitespace-pre-wrap font-medium">{summary.meta.label}</p>
                    <p><time dateTime={summary.meta.capturedAt}>{summary.meta.capturedAt}</time> · version {summary.meta.sourceVersion} · {summary.size} bytes · {summary.meta.kind}{summary.meta.kind === "intent" ? ` · ${summary.meta.state}` : ""}</p>
                    <p className="break-all text-(length:--text-caption-size) text-muted-foreground">{summary.fileName}</p>
                    {summary.meta.kind === "intent" && api.delete ? <p>Restore intents are kept for recovery and cannot be deleted.</p> : null}
                    <div ref={confirmingDelete ? deleteActions : undefined} className="mt-2 flex scroll-my-1 flex-wrap gap-2">
                      {confirmingDelete && deleteError ? <p id={deleteErrorId} role="alert" className="w-full">{deleteError}</p> : null}
                      <Button ref={(button) => {
                        if (button) openRecordButtons.current.set(summary.fileName, button);
                        else openRecordButtons.current.delete(summary.fileName);
                      }} variant="secondary" aria-pressed={detail?.summary.fileName === summary.fileName && detail.mode === "open"} onClick={() => { void openRecord(summary, "open"); }}>Open record</Button>
                      {summary.meta.kind !== "intent" ? <Button variant="secondary" disabled={!savedTokenValid(state)} aria-pressed={detail?.summary.fileName === summary.fileName && detail.mode === "compare"} onClick={() => { void openRecord(summary, "compare"); }}>Compare saved text</Button> : null}
                      {summary.meta.kind === "intent" && api.reconcile ? <Button variant="secondary" disabled={reconcilePending} onClick={() => { void dispatchReconcile(summary.fileName, summary.meta.label); }}>Review recovery</Button> : null}
                      {summary.meta.kind !== "intent" && api.delete ? <>
                        <Button ref={confirmingDelete ? cancelDeleteButton : undefined} variant="secondary"
                          disabled={deletePending || (!confirmingDelete && listPending)}
                          aria-describedby={confirmingDelete && deleteError ? deleteErrorId : undefined}
                          onClick={() => {
                            if (confirmingDelete) setDeleteTarget(null);
                            else {
                              setDeleteError(null);
                              setDeleteTarget(summary);
                            }
                          }}>{confirmingDelete ? "Cancel delete" : "Delete record"}</Button>
                        {confirmingDelete ? <Button variant="primary" disabled={deletePending} onClick={(event) => { void confirmDelete(summary, event.currentTarget); }}>Confirm delete</Button> : null}
                      </> : null}
                    </div>
                  </li>
              );
            })}
              {listing?.issues.map((issue) => <li key={`issue:${issue.fileName}`} className="rounded-[var(--corner-md)] border border-border p-3"><p className="break-all">{issue.fileName} · Unavailable ({issue.code})</p><p>{issue.message}</p><p>The record is kept untouched for recovery.</p></li>)}
            </ul>
          </section>
          {detail ? <section aria-label="Selected history record" className="space-y-2">
            <h2 ref={detailHeading} tabIndex={-1} className="whitespace-pre-wrap font-medium">{detail.mode === "compare" ? "Saved-text comparison" : "Read-only history"} · {detail.summary.meta.label}</h2>
            <p className="break-all text-(length:--text-caption-size) text-muted-foreground">Source version {detail.summary.meta.sourceVersion} · raw file hash {detail.summary.meta.sourceHash}</p>
            {detail.loading ? <p role="status">{detail.mode === "compare" ? "Comparing saved text…" : "Opening record…"}</p> : null}
            {detail.error ? <p role="alert">{detail.error}</p> : null}
            {detail.comparison ? <HistoryComparisonText comparison={detail.comparison} /> : detail.record ? <HistoryRecordText record={detail.record} /> : null}
            {detail.mode === "compare" && detail.comparison && api.restore && !confirming ? (
              <div className="space-y-2">
                {restoreReason ? <p>{restoreReason}</p> : null}
                <Button variant="primary" disabled={restoreReason !== null || mutationPending !== null} onClick={() => openRestoreConfirm()}>Restore this snapshot</Button>
              </div>
            ) : null}
            {confirming ? (
              <section aria-label="Confirm restore" className="space-y-2">
                <h2 ref={confirmHeading} tabIndex={-1} className="font-medium">Confirm restore</h2>
                <p>“{confirming.label}” kept <time dateTime={confirming.capturedAt}>{confirming.capturedAt}</time> will replace the current saved text (version {confirming.sourceVersion}). The current saved text will be kept as a “Before restoration” snapshot.</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" disabled={mutationPending !== null} onClick={() => { void dispatchRestore(); }}>Restore snapshot</Button>
                  <Button variant="secondary" disabled={mutationPending !== null} onClick={() => setConfirmRestore(null)}>Cancel</Button>
                </div>
              </section>
            ) : null}
          </section> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
