import { useLayoutEffect, useRef, useState } from "react";
import { MoreHorizontal, Plus, X } from "lucide-react";
import type { Chapter } from "@ai-book-studio/core/schema";
import { cn, formatCount } from "../lib/utils";
import { Button } from "@ai-book-studio/ui/button";

interface Props {
  chapters: Chapter[];
  selectedId: string | null;
  busy?: boolean;
  navigationNotice?: string | undefined;
  onSelect: (chapterId: string) => void | Promise<void>;
  onAdd: () => void | Promise<void>;
  onMoveTo: (chapter: Chapter, targetIndex: number) => void | Promise<void>;
  onActions: (chapterId: string, launcher: HTMLButtonElement) => void;
  className?: string;
  onClose?: () => void;
}

// Match the spoken title, including blank/Untitled names and whitespace/case variants.
function actionTitle(chapter: Chapter): string {
  return chapter.title.trim() || "Untitled chapter";
}

function actionTitleKey(title: string): string {
  return title.normalize("NFC").replace(/\s+/g, " ").toLowerCase();
}

const CHAPTER_DRAG_TYPE = "application/x-open-book-chapter-rail";
let chapterDragSequence = 0;

export function ChapterRail({
  chapters,
  selectedId,
  busy = false,
  navigationNotice,
  onSelect,
  onAdd,
  onMoveTo,
  onActions,
  className,
  onClose
}: Props) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const committedDragOwner = useRef<{ chapters: Chapter[]; busy: boolean } | null>(null);
  const pointerOrigin = useRef<{ chapter: Chapter; row: HTMLLIElement } | null>(null);
  const activeDrag = useRef<{ chapter: Chapter; row: HTMLLIElement; token: string } | null>(null);
  const clearDrag = () => {
    pointerOrigin.current = null;
    activeDrag.current = null;
    setDraggingId(null);
    setDropIndex(null);
  };
  // A different chapter list or busy visit retires the exact local gesture,
  // even if the same chapter ID later returns.
  useLayoutEffect(() => {
    committedDragOwner.current = { chapters, busy };
    pointerOrigin.current = null;
    activeDrag.current = null;
    setDraggingId(null);
    setDropIndex(null);
    const cancelPointer = () => { pointerOrigin.current = null; };
    const cancelAll = () => {
      pointerOrigin.current = null;
      activeDrag.current = null;
      setDraggingId(null);
      setDropIndex(null);
    };
    document.addEventListener("pointerdown", cancelAll, true);
    document.addEventListener("pointerup", cancelPointer, true);
    document.addEventListener("pointercancel", cancelPointer, true);
    document.addEventListener("dragend", cancelAll, true);
    window.addEventListener("blur", cancelAll);
    return () => {
      document.removeEventListener("pointerdown", cancelAll, true);
      document.removeEventListener("pointerup", cancelPointer, true);
      document.removeEventListener("pointercancel", cancelPointer, true);
      document.removeEventListener("dragend", cancelAll, true);
      window.removeEventListener("blur", cancelAll);
      committedDragOwner.current = null;
      pointerOrigin.current = null;
      activeDrag.current = null;
    };
  }, [chapters, busy]);
  const isCurrentDragOwner = () => {
    const owner = committedDragOwner.current;
    return owner !== null && owner.chapters === chapters && owner.busy === busy;
  };
  const currentDrag = (target: HTMLLIElement) => {
    const active = activeDrag.current;
    return isCurrentDragOwner() && !busy && chapters.length > 1 && active && active.row.isConnected &&
      target.isConnected && active.row.parentElement === target.parentElement &&
      chapters.includes(active.chapter) ? active : null;
  };
  const titleCounts = new Map<string, number>();
  for (const chapter of chapters) {
    const key = actionTitleKey(actionTitle(chapter));
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }

  return (
    <aside className={cn("glass flex min-h-0 w-[clamp(224px,30vw,248px)] shrink-0 flex-col rounded-[var(--corner-xl)]", className)} data-testid="chapter-rail">
      <div className="flex min-h-11 shrink-0 items-center justify-between gap-1 px-2">
        <h2 className="min-w-0 text-(length:--text-callout-size) font-semibold text-foreground">Chapters</h2>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon-sm" className="min-h-11 min-w-11" onClick={() => void onAdd()} aria-label="Add chapter" title="Add chapter">
            <Plus size={15} />
          </Button>
          {onClose ? (
            <Button variant="ghost" size="icon-sm" className="min-h-11 min-w-11" onClick={onClose} aria-label="Close chapters" title="Close chapters">
              <X size={15} />
            </Button>
          ) : null}
        </div>
      </div>

      {navigationNotice ? (
        <p role="alert" data-testid="chapter-navigation-notice"
          className="px-3 pb-2 wrap-anywhere text-(length:--text-caption-size) text-destructive-text">
          {navigationNotice}
        </p>
      ) : null}
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2" data-testid="chapter-list-scroll">
        {chapters.length === 0 ? (
          <p className="px-2 py-3 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
            No chapters yet. Add the first one to begin.
          </p>
        ) : (
          <ul className="space-y-0.5">
            {chapters.map((chapter, index) => {
              const selected = chapter.id === selectedId;
              const title = actionTitle(chapter);
              const repeated = (titleCounts.get(actionTitleKey(title)) ?? 0) > 1;
              // Keep normal names familiar. A distinct ordinal prefix cannot collide with
              // a normal title's "Actions for …" label, even if an author names it that way.
              const actionLabel = repeated
                ? `${chapter.isPrologue ? `Prologue (position ${index + 1})` : `Chapter ${index + 1}`}: actions for ${title}`
                : `Actions for ${title}`;
              return (
                <li
                  key={chapter.id}
                  draggable={!busy && chapters.length > 1}
                  data-testid="chapter-item"
                  onPointerDown={(event) => {
                    clearDrag();
                    const target = event.target;
                    if (isCurrentDragOwner() && !busy && chapters.length > 1 && event.isPrimary && event.button === 0 &&
                        target instanceof Element && target.closest('[data-testid="chapter-row"]')?.parentElement === event.currentTarget)
                      pointerOrigin.current = { chapter, row: event.currentTarget };
                  }}
                  onPointerUp={() => { pointerOrigin.current = null; }}
                  onPointerCancel={() => { pointerOrigin.current = null; }}
                  onDragStart={(event) => {
                    const origin = pointerOrigin.current;
                    clearDrag();
                    if (!isCurrentDragOwner() || busy || chapters.length < 2 || origin?.chapter !== chapter ||
                        origin.row !== event.currentTarget || event.target !== event.currentTarget) {
                      event.preventDefault();
                      return;
                    }
                    const token = String(++chapterDragSequence);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(CHAPTER_DRAG_TYPE, token);
                    activeDrag.current = { chapter, row: event.currentTarget, token };
                    setDraggingId(chapter.id);
                  }}
                  onDragOver={(event) => {
                    const active = currentDrag(event.currentTarget);
                    if (!active || active.chapter === chapter || !event.dataTransfer.types.includes(CHAPTER_DRAG_TYPE)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropIndex(index);
                  }}
                  onDragLeave={() => setDropIndex((current) => (current === index ? null : current))}
                  onDrop={(event) => {
                    const active = currentDrag(event.currentTarget);
                    clearDrag();
                    if (!active || active.chapter === chapter ||
                        event.dataTransfer.getData(CHAPTER_DRAG_TYPE) !== active.token) return;
                    event.preventDefault();
                    void onMoveTo(active.chapter, index);
                  }}
                  onDragEnd={clearDrag}
                  className={cn(
                    "chapter-rail-item group relative",
                    draggingId === chapter.id && "opacity-50",
                    dropIndex === index && "ring-2 ring-[var(--accent)]"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void onSelect(chapter.id)}
                    aria-current={selected ? "page" : undefined}
                    aria-keyshortcuts={selected ? "Meta+Alt+ArrowUp Control+Alt+ArrowUp Meta+Alt+ArrowDown Control+Alt+ArrowDown" : undefined}
                    data-testid="chapter-row"
                    data-chapter-id={chapter.id}
                    className={cn(
                      "chapter-rail-row flex min-h-11 w-full items-start gap-2 rounded-[var(--corner-md)] px-1.5 py-1 text-left transition-colors duration-[var(--duration-fast)]",
                      selected ? "bg-[var(--rail-item-selected)]" : "hover:bg-[var(--accent)]"
                    )}
                  >
                    <span className="tabular min-w-5 shrink-0 text-end text-(length:--text-caption-size) leading-[var(--text-callout-leading)] text-muted-foreground">
                      {chapter.isPrologue ? "P" : index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        data-testid="chapter-title"
                        className="line-clamp-2 wrap-anywhere text-(length:--text-callout-size) leading-[var(--text-callout-leading)] font-medium"
                        title={chapter.title || "Untitled chapter"}
                      >
                        {chapter.title || "Untitled chapter"}
                      </span>
                      <span className="tabular block text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
                        {formatCount(chapter.wordCount)} {chapter.wordCount === 1 ? "word" : "words"}
                      </span>
                    </span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="min-h-11 min-w-11 shrink-0 self-center"
                    aria-label={actionLabel}
                    aria-haspopup="dialog"
                    title="Chapter actions"
                    data-testid="chapter-actions-launcher"
                    data-chapter-id={chapter.id}
                    disabled={busy}
                    onClick={(event) => onActions(chapter.id, event.currentTarget)}
                  >
                    <MoreHorizontal size={16} aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
