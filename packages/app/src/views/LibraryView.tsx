import { type FocusEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArchiveRestore, Download, FileUp, FolderOpen, FolderSearch, Monitor, Moon, MoreHorizontal, Plus, Settings2, Sun, Upload } from "lucide-react";
import type { LibraryInfo } from "@ai-book-studio/core/ipc";
import {
  buildImportReport,
  type ImportPreview,
  type ImportResultReport
} from "@ai-book-studio/core/manuscript-import";
import type { BookReadIssue, BookReadIssueReason, BookSummary } from "@ai-book-studio/core/schema";
import type { LocationHealth } from "@ai-book-studio/core/sync/health";
import { Button } from "@ai-book-studio/ui/button";
import { Wordmark } from "@ai-book-studio/ui/brand";
import { NewBookDialog } from "../components/NewBookDialog";
import {
  ImportPreviewDialog,
  type ConfirmedImportMapping,
  type ImportPreviewInput
} from "../components/ImportPreviewDialog";
import { ImportResultDialog } from "../components/ImportResultDialog";
import { BookActionsDialog } from "../components/BookActionsDialog";
import { SettingsDialog } from "../components/SettingsDialog";
import { formatCount, formatWords, must } from "../lib/utils";
import type { ThemeChoice } from "../hooks/use-theme";
import type { LibraryArchiveAction, useLibraryArchive } from "../hooks/use-library-archive";

const newBookContrast =
  "hover:brightness-100 not-dark:hover:bg-[color-mix(in_srgb,var(--primary)_92%,var(--neutral-1000))] dark:hover:brightness-105 dark:text-(color:--night-950)";

interface Props {
  library: LibraryInfo;
  archive: ReturnType<typeof useLibraryArchive>;
  theme: { choice: ThemeChoice; set: (choice: ThemeChoice) => void; cycle: () => void };
  onOpenBook: (bookId: string) => void;
  onChooseLibrary: () => void | Promise<void>;
  onLibraryImported: (library: LibraryInfo) => void;
  onNotice: (error: unknown) => void;
}

/**
 * Why a book cannot open, in the studio's plain voice. Nothing was changed (QA D9).
 * Browser storage has no folder, so it is never named as one.
 */
function bookIssueCopy(reason: BookReadIssueReason, isBrowserStorage: boolean): { headline: string; detail: string } {
  const unchanged = isBrowserStorage ? "Nothing was changed." : "Nothing in its folder was changed.";
  switch (reason) {
    case "newer-schema":
      return { headline: "This book was saved by a newer version of the studio", detail: `Update the studio to open it. ${unchanged}` };
    case "syncing":
      return { headline: "This book is still syncing", detail: `It opens once its files finish downloading. ${unchanged}` };
    case "unreadable":
      return { headline: "This book's details could not be read", detail: `Its book.json may be damaged or incomplete. ${unchanged}` };
  }
}

/** Reveal a fitting, genuinely keyboard-focused book card in its own Library scrollport.
 * Native focus alone may leave only its leading edge visible. Never move focus or
 * scroll an outer/foreign owner, and do not repair a target that cannot fit.
 */
function revealLibraryCardFocus(main: HTMLElement, card: HTMLButtonElement, owner: HTMLElement): void {
  const view = main.ownerDocument.defaultView;
  if (!view || !main.isConnected || !card.isConnected || !owner.isConnected ||
    !owner.matches('[data-testid="library-view"]') || main.parentElement !== owner ||
    !main.matches("main.thin-scroll") || card.closest("main") !== main ||
    card.closest('[data-testid="library-view"]') !== owner || !card.matches('button[data-testid="book-card"]') ||
    main.ownerDocument.activeElement !== card || !card.matches(":focus-visible") || card.tabIndex < 0 ||
    card.matches(":disabled,[aria-disabled=true]") || card.closest('[hidden],[inert],[aria-hidden="true"]')) return;
  const style = view.getComputedStyle(main);
  if ((style.overflowY !== "auto" && style.overflowY !== "scroll") || style.scrollBehavior !== "auto" || main.scrollLeft !== 0) return;
  const m = main.getBoundingClientRect(), r = card.getBoundingClientRect();
  const left = m.left + main.clientLeft, top = m.top + main.clientTop;
  const right = left + main.clientWidth, bottom = top + main.clientHeight;
  const now = main.scrollTop, maximum = main.scrollHeight - main.clientHeight;
  if (![r.left, r.right, r.top, r.bottom, r.width, r.height, left, top, right, bottom, now, maximum].every(Number.isFinite) ||
    r.width < 44 || r.height < 44 || r.width > main.clientWidth || r.height > main.clientHeight ||
    r.left < left || r.right > right || left < 0 || top < 0 || right > view.innerWidth || bottom > view.innerHeight ||
    now < 0 || now > maximum) return;
  let outside = false;
  for (let node: HTMLElement | null = card; node; node = node.parentElement) {
    const css = view.getComputedStyle(node);
    if (css.visibility !== "visible" || css.display === "none" || Number(css.opacity) !== 1 ||
      [css.clipPath, css.maskImage, css.rotate, css.scale, css.transform, css.translate].some(value => value && value !== "none") ||
      !["visible", "hidden", "clip", "auto", "scroll"].includes(css.overflowX) ||
      !["visible", "hidden", "clip", "auto", "scroll"].includes(css.overflowY)) return;
    if (node !== card && node !== main) {
      const a = node.getBoundingClientRect(), x = a.left + node.clientLeft, y = a.top + node.clientTop;
      const checked = outside ? { left, top, right, bottom } : r;
      if (![x, y, node.clientWidth, node.clientHeight].every(Number.isFinite) ||
        (css.overflowX !== "visible" && (checked.left < x || checked.right > x + node.clientWidth)) ||
        (css.overflowY !== "visible" && (checked.top < y || checked.bottom > y + node.clientHeight))) return;
    }
    if (node === main) outside = true;
  }
  const delta = r.bottom > bottom ? Math.ceil(r.bottom - bottom) : r.top < top ? Math.floor(r.top - top) : 0;
  const next = now + delta;
  if (delta === 0 || next < 0 || next > maximum || r.top - delta < top || r.bottom - delta > bottom) return;
  main.scrollTop = next;
}

export function LibraryView({ library, archive, theme, onOpenBook, onChooseLibrary, onLibraryImported, onNotice }: Props) {
  const [books, setBooks] = useState<BookSummary[] | null>(null);
  const [issues, setIssues] = useState<BookReadIssue[]>([]);
  const [health, setHealth] = useState<LocationHealth | null>(null);
  const [creating, setCreating] = useState(false);
  const [managed, setManaged] = useState<BookSummary | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const archiving = archive.pending;
  const [archiveFocus, setArchiveFocus] = useState<LibraryArchiveAction | null>(null);
  const keepExportFocus = archiving === "export" && archiveFocus === "export";
  const keepImportFocus = archiving === "import" && archiveFocus === "import";
  const [importNote, setImportNote] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<Array<{ id: number; text: string }>>([]);
  const nextImportWarningId = useRef(0);
  const [importNoteOverflows, setImportNoteOverflows] = useState(false);
  const importNoteScroll = useRef<HTMLElement>(null);
  // The library root a settled legacy import result belongs to. Its own refresh keeps
  // the result; a change to any other root clears it before it can be read there.
  const importResultRoot = useRef<string | null>(null);
  const currentLibraryRoot = useRef(library.root);
  currentLibraryRoot.current = library.root;
  const [archiveNote, setArchiveNote] = useState<string | null>(null);
  const [archiveNoteSequence, setArchiveNoteSequence] = useState(0);
  const archiveStatus = useRef<HTMLParagraphElement | null>(null);
  const exportArchiveButton = useRef<HTMLButtonElement | null>(null);
  const importArchiveButton = useRef<HTMLButtonElement | null>(null);
  const firstBookCard = useRef<HTMLButtonElement | null>(null);
  const pendingCardReveal = useRef<{ view: Window; handle: number; root: string } | null>(null);
  const cancelCardReveal = () => {
    const pending = pendingCardReveal.current;
    pendingCardReveal.current = null;
    if (pending) pending.view.cancelAnimationFrame(pending.handle);
  };
  useLayoutEffect(() => {
    // Each committed Library root owns only its own focus visit, including A→B→A.
    const root = library.root;
    return () => {
      const pending = pendingCardReveal.current;
      if (!pending || pending.root !== root) return;
      pendingCardReveal.current = null;
      if (pending) pending.view.cancelAnimationFrame(pending.handle);
    };
  }, [library.root]);
  const queueCardReveal = (event: FocusEvent<HTMLElement>) => {
    cancelCardReveal();
    const main = event.currentTarget, card = event.target, owner = main.parentElement, view = main.ownerDocument.defaultView;
    if (!view || !owner || !(card instanceof HTMLButtonElement) ||
      !card.matches('button[data-testid="book-card"]') || !main.contains(card) || !card.matches(":focus-visible")) return;
    const receipt = { view, handle: 0, root: library.root };
    pendingCardReveal.current = receipt;
    receipt.handle = view.requestAnimationFrame(() => {
      if (pendingCardReveal.current !== receipt) return;
      pendingCardReveal.current = null;
      revealLibraryCardFocus(main, card, owner);
    });
  };
  // True while the archive initiator still owns focus. A later author focus choice
  // is kept; focus is only restored to the result or initiator when it was not moved.
  const archiveInitiatorFocused = useRef(false);
  const archiveFocusTarget = useRef<"status" | "book" | "export" | "import" | null>(null);
  // The library root produced by a confirmed import. Its own root change must keep
  // the result line and focus; a later change to any other library clears them.
  const archiveResultRoot = useRef<string | null>(null);
  const [manuscript, setManuscript] = useState<
    | { stage: "idle" }
    | { stage: "picking" }
    | { stage: "preview"; input: ImportPreviewInput }
    | { stage: "publishing"; mapping: ConfirmedImportMapping; preview: ImportPreview }
    | { stage: "result"; report: ImportResultReport }
  >({ stage: "idle" });
  const isMac = window.studio.platform === "darwin";
  const isWeb = window.studio.platform === "web";
  // As in Settings: the storage tier, not the target, says whether there is a folder.
  const isBrowserStorage = library.storage?.tier === "browser";
  const rootLabel = isBrowserStorage ? (library.storage?.label ?? "This browser") : library.root;
  const canChooseFolder = !isWeb || "showDirectoryPicker" in window;
  // Staged publication needs the desktop atomic rename on the macOS reference target (T004).
  const canImportManuscript = window.studio.platform === "darwin";
  const manuscriptBusy = manuscript.stage === "picking" || manuscript.stage === "publishing";

  const refresh = useCallback(async () => {
    try {
      const listing = await must(window.studio.books.listWithIssues());
      setBooks(listing.books);
      setIssues(listing.bookReadIssues);
    } catch (error) {
      onNotice(error);
      setBooks([]);
      setIssues([]);
    }
  }, [onNotice]);

  const refreshHealth = useCallback(async () => {
    setHealth(null);
    try {
      setHealth(await must(window.studio.library.locationHealth()));
    } catch (error) {
      onNotice(error);
    }
  }, [onNotice]);

  const noteArchive = (message: string): void => {
    setArchiveNote(message);
    // A replaced text node makes an identical repeat announce again.
    setArchiveNoteSequence((sequence) => sequence + 1);
  };

  const settleImport = (note: string, warnings: string[] = []): void => {
    setImportNote(note);
    setImportWarnings(
      warnings.map((text) => {
        nextImportWarningId.current += 1;
        return { id: nextImportWarningId.current, text };
      })
    );
  };

  const clearImportResult = (): void => {
    setImportNote(null);
    setImportWarnings([]);
    importResultRoot.current = null;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: archiveNote and books are commit triggers so the fresh status or list is mounted before focus moves; the handler stores the target in a ref
  useEffect(() => {
    if (archiving !== null) return;
    const target = archiveFocusTarget.current;
    if (!target) return;
    const element =
      target === "book"
        ? (firstBookCard.current ?? archiveStatus.current)
        : target === "status"
          ? archiveStatus.current
          : target === "export"
            ? exportArchiveButton.current
            : importArchiveButton.current;
    if (!element) return;
    archiveFocusTarget.current = null;
    element.focus();
  }, [archiving, archiveNote, books]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: library.root is the trigger, not a closure value — dropping it would leave a stale book list after a library switch
  useEffect(() => {
    // A result belongs to the library that produced it. The confirmed import's own
    // root change keeps the fresh result; any other library change clears it and
    // never restores focus from the previous visit.
    if (archiveResultRoot.current !== null && archiveResultRoot.current === library.root) {
      archiveResultRoot.current = null;
    } else {
      archiveResultRoot.current = null;
      setArchiveNote(null);
      archiveFocusTarget.current = null;
      archiveInitiatorFocused.current = false;
    }
    // A legacy import result belongs to the root that was open when it settled.
    // Its own refresh keeps the same root; any other library clears the result.
    if (importResultRoot.current !== null && importResultRoot.current !== library.root) {
      clearImportResult();
    }
    void refresh();
    void refreshHealth();
  }, [library.root, refresh, refreshHealth]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed warning list changes the measured height even when the summary repeats
  useLayoutEffect(() => {
    if (!importNote) return;
    const pane = importNoteScroll.current;
    const text = pane?.firstElementChild;
    if (!pane || !text) return;
    const measure = () => setImportNoteOverflows(pane.scrollHeight > pane.clientHeight);
    // A replacement result should start at its first line, even if the previous one was scrolled.
    pane.scrollTop = 0;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(text);
    return () => observer.disconnect();
  }, [importNote, importWarnings]);

  const importBackup = async (): Promise<void> => {
    if (importing) return;
    const destinationRoot = library.root;
    setImporting(true);
    // A new import never leaves the previous visit's result on screen.
    clearImportResult();
    try {
      const report = await must(window.studio.library.importLegacy());
      // The author moved to another library while the import resolved; its result
      // belongs to the visit that started it, so it is never shown here.
      if (!report || currentLibraryRoot.current !== destinationRoot) return;
      const chapters = report.books.reduce((sum, book) => sum + book.chapters, 0);
      let summary: string;
      if (report.imported === 0 && report.recognised.length > 0) {
        const known = report.recognised.length;
        summary = `Already imported ${known} ${known === 1 ? "book" : "books"}. Nothing was added.`;
      } else {
        const pictures = report.books.reduce((sum, book) => sum + book.images, 0);
        const picturePart = pictures > 0 ? ` with ${pictures} ${pictures === 1 ? "picture" : "pictures"}` : "";
        summary = `Imported ${report.imported} ${report.imported === 1 ? "book" : "books"} and ${chapters} ${chapters === 1 ? "chapter" : "chapters"}${picturePart}.`;
      }
      settleImport(summary, report.warnings);
      importResultRoot.current = destinationRoot;
      await refresh();
    } catch (error) {
      clearImportResult();
      onNotice(error);
    } finally {
      setImporting(false);
    }
  };

  /**
   * The manuscript import journey (spec 029 T011). Choosing and previewing never
   * write; confirming publishes one complete book; cancelling before the commit
   * adds nothing. Cancellation is unavailable while the publish resolves, so the
   * reported outcome is always the actual result.
   */
  const startManuscriptImport = async (): Promise<void> => {
    if (manuscriptBusy) return;
    setManuscript({ stage: "picking" });
    try {
      const pick = await must(window.studio.books.pickImportSource());
      if (pick.status === "cancelled") {
        setManuscript({ stage: "idle" });
        return;
      }
      if (pick.status === "refused") {
        setManuscript({ stage: "preview", input: { kind: "refusal", refusal: pick } });
        return;
      }
      setManuscript({ stage: "preview", input: { kind: "source", source: pick.source } });
    } catch (error) {
      onNotice(error);
      setManuscript({ stage: "idle" });
    }
  };

  const confirmManuscriptImport = async (
    mapping: ConfirmedImportMapping,
    preview: ImportPreview
  ): Promise<void> => {
    setManuscript({ stage: "publishing", mapping, preview });
    settleImport("Importing…");
    try {
      const detail = await must(window.studio.books.importManuscript(mapping));
      const report = buildImportReport({
        sourceName: preview.fileName,
        normalization: preview.normalization,
        splits: preview.chapters.map((chapter) => ({
          order: chapter.order,
          startLine: chapter.startLine,
          endLine: chapter.endLine
        })),
        published: {
          bookId: detail.book.id,
          bookTitle: detail.book.title,
          chapters: detail.chapters.map((chapter) => ({ title: chapter.title, body: chapter.content }))
        },
        format: preview.format,
        loss: preview.loss
      });
      setManuscript({ stage: "result", report });
      const chapters = report.chapters.length;
      settleImport(`Imported ${report.bookTitle} with ${chapters} ${chapters === 1 ? "chapter" : "chapters"}.`);
      await refresh();
    } catch (error) {
      clearImportResult();
      onNotice(error);
      setManuscript({ stage: "idle" });
    }
  };

  const dismissManuscriptPreview = (cancelled: boolean): void => {
    setManuscript({ stage: "idle" });
    if (cancelled) settleImport("Import cancelled. Nothing was added.");
  };

  const releaseArchiveFocus = (event: FocusEvent<HTMLButtonElement>): void => {
    // An unfocused window will restore its own control when it regains focus.
    if (event.relatedTarget || event.currentTarget.ownerDocument.hasFocus()) {
      archiveInitiatorFocused.current = false;
      setArchiveFocus(null);
    }
  };

  const exportArchive = async (button: HTMLButtonElement): Promise<void> => {
    const release = archive.begin("export");
    if (!release) return;
    archiveResultRoot.current = null;
    archiveFocusTarget.current = null;
    const startedFocused = button.ownerDocument.activeElement === button;
    archiveInitiatorFocused.current = startedFocused;
    setArchiveFocus(startedFocused ? "export" : null);
    try {
      const summary = await must(window.studio.library.exportArchive());
      if (!summary) {
        noteArchive("Export cancelled. Nothing was written.");
        if (archiveInitiatorFocused.current) archiveFocusTarget.current = "export";
        return;
      }
      noteArchive(
        `Exported ${formatCount(summary.entryCount)} ${summary.entryCount === 1 ? "file" : "files"} to ${summary.path.split("/").pop()}.`
      );
      if (archiveInitiatorFocused.current) archiveFocusTarget.current = "export";
    } catch (error) {
      onNotice(error);
      if (archiveInitiatorFocused.current) archiveFocusTarget.current = "export";
    } finally {
      release();
    }
  };

  const importArchive = async (button: HTMLButtonElement): Promise<void> => {
    const release = archive.begin("import");
    if (!release) return;
    archiveResultRoot.current = null;
    archiveFocusTarget.current = null;
    const startedFocused = button.ownerDocument.activeElement === button;
    archiveInitiatorFocused.current = startedFocused;
    setArchiveFocus(startedFocused ? "import" : null);
    try {
      const summary = await must(window.studio.library.importArchive());
      if (!summary) {
        noteArchive("Import cancelled. Nothing was added.");
        if (archiveInitiatorFocused.current) archiveFocusTarget.current = "import";
        return;
      }
      noteArchive(
        `Imported ${formatCount(summary.bookCount)} ${summary.bookCount === 1 ? "book" : "books"} into ${summary.library.storage?.tier === "browser" ? "this browser" : summary.library.root}.`
      );
      archiveResultRoot.current = summary.library.root;
      onLibraryImported(summary.library);
      await refresh();
      if (archiveInitiatorFocused.current) archiveFocusTarget.current = "book";
    } catch (error) {
      onNotice(error);
      if (archiveInitiatorFocused.current) archiveFocusTarget.current = "import";
    } finally {
      release();
    }
  };

  const reveal = async (): Promise<void> => {
    try {
      await must(window.studio.library.reveal());
    } catch (error) {
      onNotice(error);
    }
  };

  const revealBook = async (folder: string): Promise<void> => {
    try {
      await must(window.studio.books.reveal(folder));
    } catch (error) {
      onNotice(error);
    }
  };

  return (
    <div
      className="window-wash flex h-full flex-col"
      data-testid="library-view"
      onBlurCapture={cancelCardReveal}
      onPointerDownCapture={cancelCardReveal}
      onWheelCapture={cancelCardReveal}
      onKeyDownCapture={cancelCardReveal}
    >
      <header className={`titlebar-drag flex h-14 shrink-0 items-center justify-between pr-2 pl-3 min-[700px]:h-16 min-[700px]:pr-4 ${isMac ? "min-[700px]:pl-[92px]" : "min-[700px]:pl-5"}`}>
        <Wordmark subtitle="Library" />
        <div className="titlebar-no-drag flex items-center gap-1.5">
          {canImportManuscript ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void startManuscriptImport()}
              disabled={manuscriptBusy}
              data-testid="import-manuscript"
              aria-label="Import manuscript"
              title="Import a Word document, text or Markdown file as a new book"
            >
              <FileUp size={15} />
              <span className="hidden min-[520px]:inline">
                {manuscript.stage === "picking"
                  ? "Choosing…"
                  : manuscript.stage === "publishing"
                    ? "Importing…"
                    : "Import manuscript"}
              </span>
            </Button>
          ) : null}
          {isWeb ? null : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void importBackup()}
              disabled={importing}
              data-testid="import-backup"
              aria-label="Import backup"
              title="Import backup"
            >
              <Upload size={15} />
              <span className="hidden min-[520px]:inline">{importing ? "Importing…" : "Import backup"}</span>
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSettingsOpen(true)}
            aria-label="Settings"
            title="Settings"
            data-testid="open-settings"
          >
            <Settings2 size={16} />
          </Button>
          <Button variant="ghost" size="icon" onClick={theme.cycle} aria-label={`Theme: ${theme.choice}`} title={`Theme: ${theme.choice}`}>
            {theme.choice === "light" ? <Sun size={16} /> : theme.choice === "dark" ? <Moon size={16} /> : <Monitor size={16} />}
          </Button>
          <Button variant="primary" className={newBookContrast} onClick={() => setCreating(true)} aria-label="New book">
            <Plus size={15} />
            <span className="hidden min-[420px]:inline" aria-hidden="true">
              New book
            </span>
          </Button>
        </div>
      </header>

      {importing || importNote ? (
        <div className="hidden shrink-0 px-6 pb-2 min-[700px]:block">
          <section
            ref={importNoteScroll}
            aria-label="Library operation result"
            aria-live="polite"
            aria-atomic="true"
            // Keep the current focus when the result fits, while taking it out of the tab order.
            tabIndex={importNoteOverflows ? 0 : -1}
            className="thin-scroll mx-auto max-h-[25dvh] w-full max-w-[1080px] overflow-y-auto"
          >
            {importNote ? (
              <p className="py-1 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] wrap-anywhere text-muted-foreground">
                {importNote}
              </p>
            ) : null}
            {importNote && importWarnings.length > 0 ? (
              <ul
                aria-label="Import warnings"
                className="list-disc space-y-1 py-1 pl-5 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground"
              >
                {importWarnings.map((warning) => (
                  <li key={warning.id} className="wrap-anywhere">
                    {warning.text}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
      ) : null}

      <main className="thin-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-12 min-[700px]:px-6 min-[700px]:pb-14" onFocusCapture={queueCardReveal}>
        <div className="mx-auto w-full max-w-[1080px]">
          <p
            ref={archiveStatus}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            tabIndex={-1}
            data-testid="library-archive-status"
            className={
              archiveNote
                ? "mt-4 rounded-[var(--corner-md)] bg-secondary/70 px-3 py-2 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] break-words text-muted-foreground studio-focus-on-focus"
                : "sr-only"
            }
          >
            {archiveNote ? <span key={archiveNoteSequence}>{archiveNote}</span> : null}
          </p>
          <div className="flex flex-wrap items-end justify-between gap-3 pt-4 pb-4 min-[700px]:gap-4 min-[700px]:pt-6 min-[700px]:pb-6">
            <div className="min-w-0">
              <h1 className="text-[30px] leading-[36px] font-semibold tracking-[-0.4px] min-[700px]:text-(length:--text-large-title-size) min-[700px]:leading-[var(--text-large-title-leading)]">Library</h1>
              <p className="mt-1.5 flex min-w-0 items-center gap-1.5 text-(length:--text-subheadline-size) text-muted-foreground">
                <FolderOpen size={13} className="shrink-0" />
                <span
                  className="min-w-0 max-w-[62ch] truncate font-mono text-[12px]"
                  title={rootLabel}
                  data-testid="library-root"
                >
                  {rootLabel}
                </span>
              </p>
              {health ? (
                <p
                  className="mt-1.5 min-w-0 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground"
                  data-testid="location-health"
                >
                  <span className={health.severity === "danger" ? "font-medium text-destructive" : "font-medium"}>
                    {health.label}
                  </span>
                  {" "}<span aria-hidden="true" className="opacity-50">·</span>{" "}
                  <span title={health.message}>
                    {health.message}
                  </span>
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1 min-[520px]:gap-2">
              {isWeb ? null : (
                <Button variant="ghost" size="sm" onClick={() => void reveal()}>
                  <FolderSearch size={14} />
                  Show files
                </Button>
              )}
              {canChooseFolder ? (
                <Button variant="ghost" size="sm" className="max-[999px]:min-h-11 max-[999px]:min-w-11 max-[519px]:px-2" onClick={() => void onChooseLibrary()}>
                  Change folder…
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                className="max-[999px]:min-h-11 max-[999px]:min-w-11 max-[519px]:gap-1 max-[519px]:px-2 aria-disabled:[&>*]:opacity-40"
                ref={exportArchiveButton}
                onClick={(event) => void exportArchive(event.currentTarget)}
                onBlur={releaseArchiveFocus}
                disabled={archiving !== null && !keepExportFocus}
                aria-disabled={keepExportFocus || undefined}
                tabIndex={keepExportFocus ? -1 : undefined}
                data-testid="export-archive"
                aria-label={archiving === "export" ? "Exporting library archive" : "Export library archive"}
                title="Export library archive"
              >
                <Download size={14} />
                <span>{archiving === "export" ? "Exporting…" : <>Export<span className="hidden min-[520px]:inline"> archive…</span></>}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="max-[999px]:min-h-11 max-[999px]:min-w-11 max-[519px]:gap-1 max-[519px]:px-2 aria-disabled:[&>*]:opacity-40"
                ref={importArchiveButton}
                onClick={(event) => void importArchive(event.currentTarget)}
                onBlur={releaseArchiveFocus}
                disabled={archiving !== null && !keepImportFocus}
                aria-disabled={keepImportFocus || undefined}
                tabIndex={keepImportFocus ? -1 : undefined}
                data-testid="import-archive"
                aria-label={archiving === "import" ? "Importing library archive" : "Import library archive"}
                title="Import library archive"
              >
                <ArchiveRestore size={14} />
                <span>{archiving === "import" ? "Importing…" : <>Import<span className="hidden min-[520px]:inline"> archive…</span></>}</span>
              </Button>
            </div>
          </div>

          {books === null ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4" aria-hidden>
              {[0, 1, 2].map((n) => (
                <div key={n} className="glass h-[164px] animate-pulse rounded-[var(--corner-lg)] opacity-60" />
              ))}
            </div>
          ) : books.length === 0 && issues.length === 0 ? (
            <div data-testid="library-empty" className="glass mt-4 rounded-[var(--corner-xl)] px-4 py-8 text-center min-[700px]:mt-10 min-[700px]:px-8 min-[700px]:py-14">
              <h2 className="text-(length:--text-title-3-size) font-semibold">No books yet</h2>
              <p className="mx-auto mt-2 max-w-[38ch] text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
                Start with a title and a one-line idea. You can change both later, or replace them as the story takes shape.
              </p>
              <Button variant="primary" className={`mt-5 ${newBookContrast}`} onClick={() => setCreating(true)}>
                <Plus size={15} />
                New book
              </Button>
            </div>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
              {books.map((book, index) => (
                <li key={book.id} className="relative">
                  <button
                    type="button"
                    ref={index === 0 ? firstBookCard : undefined}
                    data-testid="book-card"
                    onClick={() => onOpenBook(book.id)}
                    className="glass group h-full w-full rounded-[var(--corner-lg)] p-5 pr-12 text-left transition-[box-shadow,background-color,transform] duration-[var(--duration-fast)] hover:brightness-[1.02]"
                  >
                    <h2 className="line-clamp-2 text-(length:--text-title-3-size) leading-[var(--text-title-3-leading)] font-semibold tracking-[-0.2px]">
                      {book.title || "Untitled book"}
                    </h2>
                    <p className="mt-1.5 line-clamp-2 min-h-[2.9em] text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
                      {book.description || "No description yet."}
                    </p>
                    <p className="tabular mt-4 text-(length:--text-caption-size) text-muted-foreground">
                      {formatCount(book.chapterCount)} {book.chapterCount === 1 ? "chapter" : "chapters"}
                      <span className="mx-1.5 opacity-50">·</span>
                      {formatWords(book.wordCount)}
                      <span className="mx-1.5 opacity-50">·</span>
                      <span className="hidden min-[420px]:inline">{book.stage === "drafting" ? "Drafting" : "Setting up"}</span>
                    </p>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-2.5 right-2.5 text-muted-foreground"
                    aria-label={`Manage ${book.title || "this book"}`}
                    title="Manage book"
                    data-testid="book-actions"
                    onClick={() => setManaged(book)}
                  >
                    <MoreHorizontal size={16} />
                  </Button>
                </li>
              ))}
              {issues.map((issue) => (
                <li key={`folder:${issue.folder}`}>
                  <div data-testid="book-issue-card" className="glass h-full rounded-[var(--corner-lg)] p-5">
                    <h2 className="text-(length:--text-headline-size) leading-[var(--text-headline-leading)] font-semibold">
                      {bookIssueCopy(issue.reason, isBrowserStorage).headline}
                    </h2>
                    {issue.title ? (
                      <p className="mt-1 line-clamp-2 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] font-medium">
                        {issue.title}
                      </p>
                    ) : null}
                    <p className="mt-1.5 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
                      {bookIssueCopy(issue.reason, isBrowserStorage).detail}
                    </p>
                    <p className="mt-3 truncate font-mono text-(length:--text-caption-size) text-muted-foreground" title={`books/${issue.folder}`}>
                      books/{issue.folder}
                    </p>
                    {isWeb ? null : (
                      <Button variant="secondary" size="sm" className="mt-3" onClick={() => void revealBook(issue.folder)}>
                        <FolderSearch size={14} />
                        {isMac ? "Show in Finder" : "Show in folder"}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <p className="mt-6 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground min-[700px]:mt-10">
            {isBrowserStorage ? (
              <>
                Each book is kept in this browser's storage: <span className="font-mono">book.json</span> for the idea and
                cast, <span className="font-mono">chapters/*.md</span> for the prose. Export an archive to open them in
                another editor.
              </>
            ) : (
              <>
                Each book is a folder: <span className="font-mono">book.json</span> for the idea and cast,{" "}
                <span className="font-mono">chapters/*.md</span> for the prose. Open them in any editor; the studio will pick
                up the change.
              </>
            )}
          </p>
        </div>
      </main>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onNotice={onNotice}
        theme={theme}
        libraryRoot={library.root}
        storage={library.storage}
      />

      <BookActionsDialog
        book={managed}
        onOpenChange={(open) => {
          if (!open) setManaged(null);
        }}
        onSaved={(updated) => {
          setBooks((current) =>
            current
              ? current.map((item) =>
                  item.id === updated.id ? { ...item, title: updated.title, description: updated.description } : item
                )
              : current
          );
        }}
        onDeleted={(bookId) => {
          setBooks((current) => (current ? current.filter((item) => item.id !== bookId) : current));
        }}
        onNotice={onNotice}
      />

      <NewBookDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={async (bookId) => {
          // Keep the existing dialog visit and its pending create guard alive
          // through this handoff. Close immediately before the existing route.
          await refresh();
          setCreating(false);
          onOpenBook(bookId);
        }}
        onNotice={onNotice}
      />

      {manuscript.stage === "preview" ? (
        <ImportPreviewDialog
          open
          input={manuscript.input}
          onConfirm={(mapping, preview) => void confirmManuscriptImport(mapping, preview)}
          onCancel={() => dismissManuscriptPreview(manuscript.input.kind === "source")}
          onOpenChange={(open) => {
            if (!open) dismissManuscriptPreview(manuscript.input.kind === "source");
          }}
        />
      ) : null}

      {manuscript.stage === "result" ? (
        <ImportResultDialog
          open
          report={manuscript.report}
          onClose={() => setManuscript({ stage: "idle" })}
          onOpenChange={(open) => {
            if (!open) setManuscript({ stage: "idle" });
          }}
        />
      ) : null}
    </div>
  );
}
