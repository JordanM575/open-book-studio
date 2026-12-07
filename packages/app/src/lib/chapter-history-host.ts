import type { Result } from "@ai-book-studio/core/ipc";
import type { HistoryReadInput, HistoryRestoreInput, HistoryUndoInput } from "@ai-book-studio/core/library/history";
import type { ChapterHistoryApi, ChapterHistoryTarget } from "../components/chapter-history/types";
import { must } from "./utils";

/**
 * The history methods this writing screen may call. Restore, undo and reconcile join the client
 * shape only where the host gates drafts at its boundary. An explicit delete is available only
 * where the host exposes a recoverable-trash channel. Absent when the host does not expose saved
 * chapter history.
 */
export type ChapterHistoryClient = NonNullable<Window["studio"]["history"]>;

/**
 * Unwrap the restore-family envelope with the host refusal code preserved on the thrown error,
 * so the dialog can route by code and never by message text. A rejected client promise has no
 * code and propagates as it arrived.
 */
async function unwrapWithCode<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise;
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
  return result.data;
}

export interface ChapterHistoryVisit {
  /** Changes for a new library, book, selected chapter, or reload, including a return to the same chapter. */
  readonly viewId: string;
  /** True only while this visit is still the one on screen. */
  current: () => boolean;
}

/**
 * Bind list, read, compare, capture, and (where exposed) delete, restore, undo and reconcile to
 * one library visit. A call that arrives after the author has moved on is refused before any
 * history request. Each call forwards only the book, chapter, and the operation's own input. It
 * does not save, flush, or export. A host with no delete channel leaves that method absent; the
 * dialog says so. A host without a gated channel leaves that restore-family method absent and
 * the dialog offers no corresponding control.
 */
export interface BoundChapterHistoryApi extends ChapterHistoryApi {
  /** The visit this adapter serves. Not sent with any history request. */
  readonly viewId: string;
}

export function createChapterHistoryApi(client: ChapterHistoryClient, visit: ChapterHistoryVisit): BoundChapterHistoryApi {
  const accept = (target: ChapterHistoryTarget): void => {
    if (target.viewId !== visit.viewId || !visit.current()) {
      throw new Error("This chapter history belongs to another visit.");
    }
  };
  const remove = client.delete;
  const restore = client.restore;
  const undo = client.undo;
  const reconcile = client.reconcile;

  return {
    viewId: visit.viewId,
    async list(target) {
      accept(target);
      return must(client.list({ bookId: target.bookId, chapterId: target.chapterId }));
    },
    async read(target, input) {
      accept(target);
      return must(client.read({ bookId: target.bookId, chapterId: target.chapterId, fileName: input.fileName }));
    },
    async compare(target, input) {
      accept(target);
      return must(client.compare({ bookId: target.bookId, chapterId: target.chapterId, fileName: input.fileName }));
    },
    async capture(target, input) {
      accept(target);
      return must(client.capture({
        bookId: target.bookId,
        chapterId: target.chapterId,
        label: input.label,
        source: input.source
      }));
    },
    ...(remove ? {
      async delete(target: ChapterHistoryTarget, input: { fileName: string; hash: string }) {
        accept(target);
        return must(remove({
          bookId: target.bookId,
          chapterId: target.chapterId,
          fileName: input.fileName,
          hash: input.hash
        }));
      }
    } : {}),
    ...(restore ? {
      async restore(target: ChapterHistoryTarget, input: HistoryRestoreInput) {
        accept(target);
        return unwrapWithCode(restore({
          bookId: target.bookId,
          chapterId: target.chapterId,
          selected: input.selected,
          source: input.source
        }));
      }
    } : {}),
    ...(undo ? {
      async undo(target: ChapterHistoryTarget, input: HistoryUndoInput) {
        accept(target);
        return unwrapWithCode(undo({
          bookId: target.bookId,
          chapterId: target.chapterId,
          intent: input.intent,
          source: input.source
        }));
      }
    } : {}),
    ...(reconcile ? {
      async reconcile(target: ChapterHistoryTarget, input: HistoryReadInput) {
        accept(target);
        return unwrapWithCode(reconcile({
          bookId: target.bookId,
          chapterId: target.chapterId,
          fileName: input.fileName
        }));
      }
    } : {})
  };
}
