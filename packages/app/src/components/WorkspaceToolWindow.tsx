import { useCallback, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogPortal } from "@ai-book-studio/ui/dialog";

interface Props {
  open: boolean;
  title: string;
  description: string;
  testId: string;
  closeBlocked?: string | undefined;
  onRequestClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  children: ReactNode;
}

/**
 * The tool owner lives in a stable portal target for this book visit. Only an open window attaches
 * that target to the real dialog body. Closing removes the target from the document without
 * unmounting its React children. Only the plain detached owner portal is force-mounted; a closed
 * modal Content or Overlay is never force-mounted and cannot trap focus.
 */
export function WorkspaceToolWindow({ open, title, description, testId, closeBlocked,
  onRequestClose, onCloseAutoFocus, children }: Props) {
  const [owner] = useState(() => document.createElement("div"));
  const attachOwner = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(owner);
    else owner.remove();
  }, [owner]);
  // A portal event follows its logical React ancestry, even after its owner is physically inside this dialog.
  const belongsToOwner = (target: EventTarget | null) => target instanceof Node && owner.contains(target);

  return <Dialog open={open} onOpenChange={(next) => { if (!next && !closeBlocked) onRequestClose(); }}>
    <DialogPortal forceMount container={owner}><div>{children}</div></DialogPortal>
    <DialogContent
      title={title}
      description={description}
      data-testid={testId}
      className="w-[760px]"
      closeDisabled={Boolean(closeBlocked)}
      onEscapeKeyDown={(event) => { if (closeBlocked) event.preventDefault(); }}
      onPointerDownOutside={(event) => { if (closeBlocked || belongsToOwner(event.detail.originalEvent.target)) event.preventDefault(); }}
      onFocusOutside={(event) => { if (belongsToOwner(event.detail.originalEvent.target)) event.preventDefault(); }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {closeBlocked && <p role="status" className="mb-3 text-(length:--text-subheadline-size) text-muted-foreground">{closeBlocked}</p>}
      <div ref={attachOwner} />
    </DialogContent>
  </Dialog>;
}
