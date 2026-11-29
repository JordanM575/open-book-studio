import { useEffect, useState } from "react";
import type { SyncSettings } from "@ai-book-studio/core/ipc";
import type { LocationHealth } from "@ai-book-studio/core/sync/health";
import { Button } from "@ai-book-studio/ui/button";
import { must } from "../lib/utils";

interface Props {
  deviceName?: string | null | undefined;
  /** Library identity. A change clears and reloads health so a freshly opened folder is described by its own state. */
  libraryRoot?: string | null | undefined;
  /** Null while loading. */
  settings: SyncSettings | null;
  /** The interval lives in the desktop app; this build only scans and reviews. */
  unsupported: boolean;
  busy: boolean;
  onSaveInterval: (minutes: number) => Promise<void>;
  onCheck: () => Promise<{ dirty: boolean }>;
  onCloseSettings: () => void;
  onNotice: (error: unknown) => void;
}

/** Parse the interval the author typed: empty or out of range never saves. */
function parseInterval(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const value = Number(text);
  return Number.isFinite(value) && value >= 1 && value <= 1440 ? value : undefined;
}

function lastScanLine(lastScanAt: string | null): string {
  if (!lastScanAt) return "Never checked.";
  const at = new Date(lastScanAt);
  if (Number.isNaN(at.getTime())) return "Never checked.";
  return `Last checked ${at.toLocaleString()}.`;
}

/**
 * The sync section of Settings. It shows where this library syncs, which device this is and when
 * the drift scan last ran, and offers a scan on demand. The interval editor is hidden where the
 * shell has no interval to configure.
 */
export function SyncSection({
  deviceName,
  libraryRoot,
  settings,
  unsupported,
  busy,
  onSaveInterval,
  onCheck,
  onCloseSettings,
  onNotice
}: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedNote, setCheckedNote] = useState<string | null>(null);
  // Bound to the library it was read for, so an answer from a folder that is no longer active
  // can never be shown beside the new folder's path.
  const [health, setHealth] = useState<{
    root: string | null | undefined;
    data: LocationHealth;
  } | null>(null);

  // The check is read-only and local to this section, so other Settings panels never ask for it.
  // A shell without the channel simply has no line; a failed check reports and leaves no stale copy.
  // Choosing a different library does not remount Settings, so the library identity is a dependency:
  // the old line is cleared immediately and an in-flight answer from the previous folder is ignored.
  useEffect(() => {
    const library = window.studio?.library;
    if (typeof library?.locationHealth !== "function") return;
    let live = true;
    setHealth(null);
    void (async () => {
      try {
        const next = await must(library.locationHealth());
        if (live) setHealth({ root: libraryRoot, data: next });
      } catch (error) {
        if (live) onNotice(error);
      }
    })();
    return () => {
      live = false;
    };
  }, [libraryRoot, onNotice]);

  const current = settings?.checkIntervalMinutes ?? null;
  const value = draft ?? (current === null ? "" : String(current));
  const parsed = parseInterval(value);
  const unchanged = parsed !== undefined && parsed === current;

  const saveInterval = async (): Promise<void> => {
    if (parsed === undefined || saving) return;
    setSaving(true);
    try {
      await onSaveInterval(parsed);
      setDraft(null);
    } catch (error) {
      onNotice(error);
    } finally {
      setSaving(false);
    }
  };

  const checkNow = async (): Promise<void> => {
    if (checking) return;
    setChecking(true);
    setCheckedNote(null);
    try {
      const { dirty } = await onCheck();
      if (dirty) {
        onCloseSettings();
        return;
      }
      setCheckedNote("Everything matches.");
    } catch (error) {
      onNotice(error);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="mt-4">
      <h4 className="text-(length:--text-callout-size) font-medium">Sync</h4>
      <p className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
        Sync is the folder you chose — iCloud Drive, Google Drive, or a local folder — not a studio
        account. The studio never uploads your books.
      </p>
      {health && health.root === libraryRoot ? (
        <p
          className="mt-2 flex min-w-0 items-center gap-1.5 text-(length:--text-caption-size) text-muted-foreground"
          data-testid="location-health"
        >
          <span
            className={
              health.data.severity === "danger" ? "font-medium text-destructive" : "font-medium"
            }
          >
            {health.data.label}
          </span>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <span className="min-w-0 truncate" title={health.data.message}>
            {health.data.message}
          </span>
        </p>
      ) : null}
      {deviceName ? (
        <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground" data-testid="sync-device">
          This device is {deviceName}.
        </p>
      ) : null}
      <p className="mt-1 text-(length:--text-subheadline-size) text-muted-foreground" data-testid="sync-last-scan">
        {settings ? lastScanLine(settings.lastScanAt) : "Reading…"}
      </p>
      {!unsupported ? (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div>
            <label
              className="block text-(length:--text-caption-size) text-muted-foreground"
              htmlFor="sync-interval"
            >
              Check for changes every
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                id="sync-interval"
                type="number"
                min="1"
                max="1440"
                inputMode="numeric"
                placeholder="Minutes, for example 15"
                value={value}
                onChange={(event) => setDraft(event.target.value)}
                disabled={busy || saving || !settings}
                className="w-32 rounded-[var(--corner-md)] border border-border px-3 py-2 text-(length:--text-body-size)"
                data-testid="sync-interval"
                aria-label="Check for changes every, in minutes"
              />
              <span className="text-(length:--text-subheadline-size) text-muted-foreground">minutes</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void saveInterval()}
                disabled={busy || saving || parsed === undefined || unchanged}
                data-testid="sync-interval-save"
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground">
          The scan interval lives in the desktop app. This build scans when it opens a folder.
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void checkNow()}
          disabled={busy || checking}
          data-testid="sync-check"
        >
          Check for changes
        </Button>
        {checkedNote ? (
          <span className="text-(length:--text-subheadline-size) text-muted-foreground" data-testid="sync-checked-note">
            {checkedNote}
          </span>
        ) : null}
      </div>
    </div>
  );
}
