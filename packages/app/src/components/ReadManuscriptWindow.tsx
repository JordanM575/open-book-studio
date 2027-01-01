import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Dialog, DialogContent } from "@ai-book-studio/ui/dialog";

type ChapterIdentity = Readonly<{ id: string; label: string; title: string }>;
export type ReadManuscriptChapter =
  | (ChapterIdentity & Readonly<{ source: "saved" | "draft"; content: string }>)
  | (ChapterIdentity & Readonly<{ source: "unavailable"; reason: "not-downloaded" | "unavailable" }>);

/** A presentation snapshot minted by the existing Workspace owner. No permission to save,
 * select a source, navigate, start speech, use an Agent or restore editor focus is conveyed. */
export interface ReadManuscriptSnapshot {
  readonly owner: object;
  readonly revision: object;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly initialChapterId: string | null;
  readonly chapters: readonly ReadManuscriptChapter[];
}

interface Props {
  readonly open: boolean;
  readonly snapshot: ReadManuscriptSnapshot | null;
  /** Actual current-visit check belongs to the Workspace, not a local inference. */
  readonly sourceCurrent: boolean;
  readonly onRequestClose: () => void;
  /** The existing guarded window-focus broker owns every focus return. */
  readonly onCloseAutoFocus: (event: Event) => void;
}

const SURFACE = [
  "h-full w-full max-h-full max-w-full overflow-hidden! rounded-[var(--corner-xl)] p-0!",
  "[&>[data-slot=dialog-heading-row]]:min-h-11 [&>[data-slot=dialog-heading-row]]:shrink-0",
  "[&>[data-slot=dialog-heading-row]]:items-center [&>[data-slot=dialog-heading-row]]:gap-2",
  "[&>[data-slot=dialog-heading-row]]:border-b [&>[data-slot=dialog-heading-row]]:border-border",
  "[&>[data-slot=dialog-heading-row]]:px-3 [&>[data-slot=dialog-heading-row]]:py-0",
  "[&_[data-slot=dialog-header]]:min-w-0 [&_[data-slot=dialog-description]]:sr-only",
  "[&>[data-slot=dialog-heading-row]>button]:min-h-11 [&>[data-slot=dialog-heading-row]>button]:min-w-11",
  "[&>[data-slot=dialog-heading-row]>button]:shrink-0",
  "[&>[data-slot=dialog-scroll-body]]:mt-0! [&>[data-slot=dialog-scroll-body]]:min-h-0!",
  "[&>[data-slot=dialog-scroll-body]]:flex [&>[data-slot=dialog-scroll-body]]:flex-col",
  "[&>[data-slot=dialog-scroll-body]]:overflow-hidden!"
].join(" ");

const identifier = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const object = (value: unknown): value is object => typeof value === "object" && value !== null;

function frozenFields(input: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!object(input) || !Object.isFrozen(input) || Array.isArray(input)) return null;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (Reflect.ownKeys(input).length !== keys.length) return null;
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!field || !("value" in field) || !field.enumerable) return null;
    result[key] = field.value;
  }
  return result;
}

/** Keep the actual immutable object, never repair absent prose or accept a partially mutable
 * chapter collection. The caller, not this shape check, supplies source authority. */
function immutableSnapshot(value: ReadManuscriptSnapshot | null): ReadManuscriptSnapshot | null {
  try {
    const snapshot = frozenFields(value, ["owner", "revision", "bookId", "bookTitle", "initialChapterId", "chapters"]);
    if (!snapshot || !object(snapshot.owner) || !object(snapshot.revision) ||
        !identifier(snapshot.bookId) || typeof snapshot.bookTitle !== "string" ||
        (snapshot.initialChapterId !== null && !identifier(snapshot.initialChapterId)) ||
        !Array.isArray(snapshot.chapters) || Object.getPrototypeOf(snapshot.chapters) !== Array.prototype ||
        !Object.isFrozen(snapshot.chapters)) return null;
    const chapters = snapshot.chapters;
    const size = Object.getOwnPropertyDescriptor(chapters, "length")?.value;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 ||
        Reflect.ownKeys(chapters).length !== size + 1) return null;
    const ids = new Set<string>();
    for (let index = 0; index < size; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(chapters, String(index));
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable || !object(descriptor.value)) return null;
      const chapter = descriptor.value;
      const source = Object.getOwnPropertyDescriptor(chapter, "source")?.value;
      const fields = frozenFields(chapter, source === "unavailable"
        ? ["id", "label", "title", "source", "reason"] : ["id", "label", "title", "source", "content"]);
      if (!fields || !identifier(fields.id) || ids.has(fields.id) ||
          !identifier(fields.label) || typeof fields.title !== "string") return null;
      ids.add(fields.id);
      if (fields.source === "saved" || fields.source === "draft") {
        if (typeof fields.content !== "string") return null;
      } else if (fields.source !== "unavailable" ||
          (fields.reason !== "not-downloaded" && fields.reason !== "unavailable")) return null;
    }
    if (snapshot.initialChapterId !== null && !ids.has(snapshot.initialChapterId)) return null;
    return value;
  } catch {
    return null;
  }
}

interface SessionProps {
  readonly incoming: ReadManuscriptSnapshot | null;
  readonly sourceCurrent: boolean;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}

/** This body is mounted by the real Studio Dialog only on its open visit. It keeps that exact
 * initial snapshot even if a newer source arrives. Closing and a new explicit open, not a
 * passive prop change, is the way to choose another presentation. */
function ReadingSession({ incoming, sourceCurrent, scrollRef }: SessionProps) {
  // An unqualified first open is not a historical reading receipt. Require a new explicit
  // open with a positive current source rather than passively recovering an initially refused view.
  const [snapshot] = useState(() => sourceCurrent === true ? immutableSnapshot(incoming) : null);
  const [retired, setRetired] = useState(false);
  const sourceMoved = !!snapshot && (sourceCurrent !== true || incoming !== snapshot);
  const stale = !!snapshot && (retired || sourceMoved);
  useLayoutEffect(() => {
    if (sourceMoved) setRetired(true);
  }, [sourceMoved]);
  useLayoutEffect(() => {
    const region = scrollRef.current;
    if (!snapshot || !region || snapshot.initialChapterId === null) return;
    const section = Array.from(region.querySelectorAll<HTMLElement>('[data-testid="read-manuscript-chapter"]'))
      .find(node => node.getAttribute("data-chapter-id") === snapshot.initialChapterId);
    if (!section || section === region.querySelector('[data-testid="read-manuscript-chapter"]')) return;
    // Only the reader's own scrollport changes. Never scroll/focus/select the mounted editor.
    const target = section.getBoundingClientRect().top - region.getBoundingClientRect().top + region.scrollTop;
    if (Number.isFinite(target)) region.scrollTop = Math.max(0, target);
  }, [snapshot, scrollRef]);

  return <>
    {stale ? <p role="status" data-testid="read-manuscript-stale"
      className="shrink-0 border-b border-border bg-card px-3 py-2 text-(length:--text-subheadline-size) text-muted-foreground">
      This reading snapshot is no longer confirmed current. These are the original reading words. Close and reopen to read the current version.
    </p> : null}
    <div ref={scrollRef} tabIndex={0} role="region" aria-label="Manuscript reading" data-testid="read-manuscript-scroll"
      className="thin-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-[var(--manuscript-bg)] text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2">
      {!snapshot ? <p role="status" data-testid="read-manuscript-unavailable"
        className="mx-auto max-w-[70ch] px-4 py-6 text-(length:--text-body-size) leading-relaxed">
        This manuscript snapshot is not available. Close this window and reopen it from the book.
      </p> : (
        <article aria-label={snapshot.bookTitle || "Untitled book"} className="manuscript mx-auto max-w-[70ch] px-4 py-4 min-[700px]:px-6 min-[700px]:py-6 [@media(max-height:480px)]:py-2"
          data-testid="read-manuscript-book">
          <h1 className="mb-3 break-words text-(length:--text-title-1-size) leading-[var(--text-title-1-leading)] font-semibold">
            {snapshot.bookTitle || "Untitled book"}
          </h1>
          {snapshot.chapters.length === 0 ? <p className="text-(length:--text-body-size) leading-relaxed text-muted-foreground">
            No chapters are available in this snapshot.
          </p> : snapshot.chapters.map((chapter) => (
            <section key={chapter.id} data-testid="read-manuscript-chapter" data-chapter-id={chapter.id}
              className="mb-8 min-w-0 last:mb-0" aria-label={chapter.label + ": " + (chapter.title || "Untitled chapter")}>
              <h2 className="mb-2 break-words text-(length:--text-title-2-size) leading-[var(--text-title-2-leading)] font-semibold">
                <span className="mb-1 block text-(length:--text-caption-size) leading-[var(--text-caption-leading)] font-medium text-muted-foreground">
                  {chapter.label}
                </span>
                {chapter.title || "Untitled chapter"}
              </h2>
              {chapter.source === "draft" ? <p data-testid="read-manuscript-draft"
                className="mb-3 text-(length:--text-subheadline-size) font-medium text-muted-foreground">Unsaved draft at opening</p> : null}
              {chapter.source === "unavailable" ? <p data-testid="read-manuscript-chapter-unavailable"
                className="text-(length:--text-body-size) leading-relaxed text-muted-foreground">
                {chapter.reason === "not-downloaded" ? "This chapter has not been downloaded." : "This chapter is not available in this snapshot."}
              </p> : <div data-testid="read-manuscript-prose"
                className="whitespace-pre-wrap leading-[1.65] [overflow-wrap:anywhere]">
                {chapter.content}
              </div>}
            </section>
          ))}
        </article>
      )}
    </div>
  </>;
}

/** Full available safe-frame reading window within Studio's existing dialog system. No
 * editor remount, selection, save, provider, speech, navigation or focus-return ownership. */
export function ReadManuscriptWindow({ open, snapshot, sourceCurrent, onRequestClose, onCloseAutoFocus }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onRequestClose(); }}>
    <DialogContent title="Read manuscript" description="Read-only manuscript snapshot. No text or audio changes."
      data-testid="read-manuscript-window" className={SURFACE}
      onPointerDownOutside={(event) => event.preventDefault()}
      onOpenAutoFocus={(event) => {
        const region = scrollRef.current;
        if (!region?.isConnected) return;
        event.preventDefault();
        region.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={(event) => {
        // Never let the generic dialog guess a stale editor or More opener. Delegate first
        // to the actual Focus broker, then suppress the generic fallback.
        try { onCloseAutoFocus(event); }
        finally { event.preventDefault(); }
      }}>
      <ReadingSession incoming={snapshot} sourceCurrent={sourceCurrent} scrollRef={scrollRef} />
    </DialogContent>
  </Dialog>;
}
