import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@ai-book-studio/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@ai-book-studio/ui/dialog";
import { formatCount, pluralize } from "../lib/utils";

interface Props {
  count: number;
  onReveal: () => void;
}

const WIDE_QUERY = "(min-width: 700px)";

/** Retained historical copies are not the current editor's active conflict. */
export function RetainedConflictSummary({ count, onReveal }: Props) {
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE_QUERY).matches ?? true);
  const [open, setOpen] = useState(false);
  const compactLauncher = useRef<HTMLButtonElement>(null);
  const desktopReveal = useRef<HTMLButtonElement>(null);
  const focusEpoch = useRef(0);
  const countText = formatCount(count);
  const copies = pluralize(count, "copy", "copies");
  const fullSummary = countText + " saved " + copies + " from earlier sync conflicts.";

  useLayoutEffect(() => {
    const media = window.matchMedia?.(WIDE_QUERY);
    if (!media) return;
    const update = () => {
      setWide(media.matches);
      if (media.matches) setOpen(false);
    };
    update();
    media.addEventListener?.("change", update);
    return () => {
      focusEpoch.current++;
      media.removeEventListener?.("change", update);
    };
  }, []);

  return <>
    {wide ? (
      <div data-testid="retained-conflict-summary" className="glass mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--corner-lg)] px-4 py-3">
        <p className="text-(length:--text-subheadline-size) text-muted-foreground">{fullSummary}</p>
        <Button ref={desktopReveal} variant="ghost" size="sm" onClick={onReveal}>
          Show in folder
        </Button>
      </div>
    ) : (
      <div data-testid="retained-conflict-summary" className="glass mb-2 rounded-[var(--corner-lg)]">
        <Button
          ref={compactLauncher}
          variant="ghost"
          size="sm"
          className="h-auto min-h-11 w-full min-w-0 justify-between gap-2 px-3 py-1.5 text-left whitespace-normal"
          data-testid="retained-conflict-details"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            focusEpoch.current++;
            setOpen(true);
          }}
        >
          <span className="min-w-0 wrap-anywhere text-(length:--text-subheadline-size) text-muted-foreground">
            {countText} saved sync {copies}
          </span>
          <span className="shrink-0">Details</span>
        </Button>
      </div>
    )}
    <Dialog open={!wide && open} onOpenChange={(next) => setOpen(next && !wide)}>
      <DialogContent
        title="Saved sync copies"
        description="These are copies kept during earlier sync conflicts, not a new conflict in the open manuscript."
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const epoch = focusEpoch.current;
          const closing = event.currentTarget;
          // Wait for the shared dialog focus scope to detach. A newer modal (including the
          // custom Chapters drawer) or a later focus choice always owns the keyboard.
          window.setTimeout(() => {
            if (focusEpoch.current !== epoch ||
                document.querySelector('[data-slot="dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])')) return;
            const active = document.activeElement;
            const insideClosing = closing instanceof Node && active !== null && closing.contains(active);
            if (active && active !== document.body && active.isConnected && !insideClosing) return;
            // Only the current breakpoint's control can survive. A scope retirement
            // disconnects both refs, so never restore an old book's opener.
            const target = compactLauncher.current ?? desktopReveal.current;
            if (target?.isConnected) target.focus({ preventScroll: true });
          }, 0);
        }}
        footer={(
          <DialogFooter className="mt-0 flex-wrap">
            <Button variant="secondary" className="h-auto min-h-11 whitespace-normal" onClick={onReveal}>
              Show in folder
            </Button>
            <Button variant="primary" className="min-h-11" onClick={() => setOpen(false)}>Done</Button>
          </DialogFooter>
        )}
      >
        <p className="text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
          {fullSummary}
        </p>
      </DialogContent>
    </Dialog>
  </>;
}
