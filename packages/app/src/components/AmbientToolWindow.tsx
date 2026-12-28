import type { ReactNode, Ref } from "react";
import { Headphones } from "lucide-react";
import { Button } from "@ai-book-studio/ui/button";
import { WorkspaceToolWindow } from "./WorkspaceToolWindow";

export interface AmbientActivity {
  /** Stable presentation identity supplied by the actual operation owner. */
  readonly id: string;
  readonly label: string;
  readonly stop?: {
    readonly label: string;
    readonly disabled: boolean;
    /** The existing owner's exact Stop or Cancel action, not a new dispatch authority. */
    readonly request: () => void;
  };
}

interface Props {
  open: boolean;
  /** False includes a missing or unqualified ownership/readback result. */
  activityKnown: boolean;
  activities: readonly AmbientActivity[];
  launcherRef?: Ref<HTMLButtonElement>;
  onOpen: () => void;
  /** Close presentation only. The caller must own outstanding operations above any remount. */
  onRequestClose: () => void;
  /** The workspace arbiter restores the actual current launcher, not a retired modal target. */
  onCloseAutoFocus: (event: Event) => void;
  children?: ReactNode;
}

/**
 * Detached visual affordance for the existing reading and quick-action owner. The caller supplies
 * actual activity and admission state; this surface neither starts work nor infers idle from a
 * closed dialog. Do not mount it in place of the legacy strip until the host/receiver owner and
 * workspace safety arbitration are qualified.
 */
export function AmbientToolWindow({
  open, activityKnown, activities, launcherRef, onOpen, onRequestClose, onCloseAutoFocus, children
}: Props) {
  const activityPanel = !activityKnown || activities.length > 0 ? (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid={open ? "ambient-window-activity" : "ambient-detached-activity"}>
      {!activityKnown ? (
        <p role="status" className="min-w-0 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">
          {open ? "Activity is not confirmed. Check the current request before starting anything else."
            : "Activity is not confirmed. Open Reading & quick actions for details."}
        </p>
      ) : null}
      {activities.map((activity) => (
        <div key={activity.id} className="flex min-w-0 flex-wrap items-center gap-2">
          <p role="status" className="min-w-0 wrap-anywhere text-(length:--text-caption-size) text-muted-foreground">
            {activity.label}
          </p>
          {activity.stop ? (
            <Button
              variant="danger"
              size="sm"
              className="min-h-11 h-auto whitespace-normal"
              disabled={activity.stop.disabled}
              onClick={activity.stop.request}
            >
              {activity.stop.label}
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  ) : null;

  return <>
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="ambient-toolbar">
      <Button
        ref={launcherRef}
        variant="ghost"
        size="sm"
        className="min-h-11 h-auto px-3 py-1.5 whitespace-normal"
        data-testid="open-ambient-window"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
      >
        <Headphones size={16} aria-hidden />
        Reading &amp; quick actions
      </Button>
      {!open ? activityPanel : null}
    </div>
    <WorkspaceToolWindow
      open={open}
      title="Reading & quick actions"
      description="Read the current chapter, check your place, or use the writing agent's quick actions."
      testId="ambient-tool-window"
      onRequestClose={onRequestClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {open ? activityPanel : null}
      {children}
    </WorkspaceToolWindow>
  </>;
}
