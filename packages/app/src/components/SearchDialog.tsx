import { FormEvent, useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { SearchHit } from "@ai-book-studio/core/schema";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent } from "@ai-book-studio/ui/dialog";
import { must } from "../lib/utils";

interface Props {
  open: boolean;
  bookId: string;
  onClose: () => void;
  /** The workspace owns checked navigation, and closes only after it commits. */
  onOpenChapter: (chapterId: string) => void;
  navigationNotice?: string | undefined;
  onRetireNavigation?: (() => void) | undefined;
}

export function SearchDialog({ open, bookId, onClose, onOpenChapter, navigationNotice, onRetireNavigation }: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [ran, setRan] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchScopeKey = JSON.stringify([bookId, open]);
  const searchScope = useRef({ key: searchScopeKey, revision: 0 });
  if (searchScope.current.key !== searchScopeKey) searchScope.current = { key: searchScopeKey, revision: 0 };
  useEffect(() => () => { searchScope.current.revision++; }, []);

  // Results and pending choices belong to this exact opened book/search visit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: bookId deliberately resets an open search.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHits([]);
    setRan(false);
    setError(null);
    setSearching(false);
  }, [open, bookId]);

  const submit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    const needle = query.trim();
    if (!needle || searching) return;
    onRetireNavigation?.();
    const scope = searchScope.current;
    const revision = ++scope.revision;
    const current = () => open && searchScope.current === scope && scope.revision === revision;
    setSearching(true);
    setError(null);
    try {
      const found = await must(window.studio.books.search(bookId, needle));
      if (!current()) return;
      setHits(found);
      setRan(true);
    } catch (caught) {
      if (current()) setError(caught instanceof Error ? caught.message : "The search could not run.");
    } finally {
      if (current()) setSearching(false);
    }
  };

  const resultsStatus = searching
    ? "Searching…"
    : !error && ran
      ? hits.length === 0
        ? `No matches for “${query.trim()}”.`
        : `${hits.length} ${hits.length === 1 ? "match" : "matches"}`
      : "";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title="Search this book"
        description="Search matches individual lines. Choose a result to open its chapter."
        className="w-[640px] [&>[data-slot=dialog-scroll-body]]:mt-[var(--space-3)] [&_[data-slot=dialog-heading-row]>button]:size-[var(--touch-target)] [&_[data-slot=dialog-heading-row]>button]:shrink-0"
      >
        <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-center gap-[var(--space-2)]">
          <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-[var(--space-2)] rounded-[var(--corner-md)] border border-[var(--input)] bg-[var(--card)] px-[var(--space-3)] focus-within:border-[var(--input-focus)] focus-within:shadow-[0_0_0_1px_var(--input-focus)]">
            <Search size={15} className="shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(event) => {
                onRetireNavigation?.();
                searchScope.current.revision++;
                setQuery(event.target.value);
                setHits([]);
                setRan(false);
                setError(null);
                setSearching(false);
              }}
              placeholder="A word or phrase"
              aria-label="Search this book"
              data-testid="search-input"
              className="h-[var(--touch-target)] min-w-0 w-full bg-transparent text-(length:--text-body-size) outline-none placeholder:text-muted-foreground"
            />
          </div>
          <Button type="submit" variant="secondary" className="min-h-[var(--touch-target)] shrink-0" disabled={!query.trim() || searching} data-testid="search-submit">
            {searching ? "Searching…" : "Search"}
          </Button>
        </form>

        {navigationNotice ? (
          <p role="alert" data-testid="chapter-navigation-notice"
            className="mt-2 wrap-anywhere text-(length:--text-caption-size) text-destructive-text">
            {navigationNotice}
          </p>
        ) : null}
        {/* DialogContent owns the single scroll body. The full bounded search snippets should
            use its remaining height instead of a second, 48vh-capped scrollport. */}
        <div data-testid="search-results" className={searching || error || ran ? "mt-[var(--space-3)] space-y-[var(--space-2)]" : undefined}>
          {error ? <p role="alert" className="wrap-anywhere text-(length:--text-subheadline-size) text-[var(--destructive-text)]">{error}</p> : null}
          <p role="status" className={resultsStatus ? "wrap-anywhere text-(length:--text-subheadline-size) text-muted-foreground" : "sr-only"}>
            {resultsStatus}
          </p>
          {/* A retry has a new request receipt. Never offer previous hits as the current
              result while that request is pending or has failed. */}
          {!searching && !error && ran && hits.length > 0 ? (
            <ul className="space-y-[var(--space-1)]">
              {hits.map((hit) => (
                <li key={`${hit.chapterId}-${hit.line}`}>
                  <button
                    type="button"
                    onClick={() => onOpenChapter(hit.chapterId)}
                    data-testid="search-result"
                    className="min-h-[var(--touch-target)] w-full rounded-[var(--corner-md)] px-[var(--space-3)] py-[var(--space-2)] text-left hover:bg-[var(--accent)] focus-visible:-outline-offset-2"
                  >
                    <span className="block wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">
                      Chapter {hit.order} · <bdi>{hit.chapterTitle}</bdi> · line {hit.line}
                    </span>
                    <span dir="auto" data-testid="search-result-context" className="mt-[var(--space-1)] block wrap-anywhere whitespace-pre-wrap text-start text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)]">{hit.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
