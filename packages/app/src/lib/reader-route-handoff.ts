/**
 * Pure, process-local Read manuscript window handoff. It does not read files, open a dialog,
 * focus the DOM, save text, speak, or infer whether it is safe to obscure active controls.
 *
 * The mounted Workspace supplies actual current facts. Tokens are physical owner/visit
 * identities, never reconstructed from a chapter title, path, id or stale render. An editor
 * snapshot token may be re-used by the host only after independently rechecking the exact
 * live title, body, revision, library, editor generation, composition/save facts and owner.
 */
export type ReaderRouteMode = "compact" | "wide";
export interface ReaderRouteMenu {
  readonly owner: object;
  readonly epoch: object;
  readonly item: object;
  /** The physical launcher that opened this visit, not the disappearing menu item. */
  readonly opener: object;
  readonly openerTestId: string;
  readonly mode: ReaderRouteMode;
}
export interface ReaderRouteLauncher {
  readonly owner: object;
  readonly element: object;
  readonly testId: string;
  readonly mode: ReaderRouteMode;
  /** Actual current host proof of painted, connected, reachable and keyboard-usable target. */
  readonly reachable: boolean;
}
export interface ReaderRouteFacts {
  readonly workspaceOwner: object;
  readonly workspaceVisit: object;
  readonly editorOwner: object;
  readonly editorVisit: object;
  readonly editorSnapshot: object | null;
  readonly libraryId: string;
  readonly bookId: string;
  readonly chapterId: string;
  /** Changes on a newer external focus/navigation intent, not normal focus inside this route. */
  readonly focusIntent: object;
  /** Positive actual mounted owner proof that opening a modal cannot obscure active/unknown Stop. */
  readonly safeToObscure: object | null;
  readonly menuEpoch: object;
  readonly menu: ReaderRouteMenu | null;
  readonly readerWindow: object | null;
  /** Any other open, opening or closing dialog owned by another route. */
  readonly competingWindow: boolean;
  /** Actual route's focus disposition, never a guessed document-wide fallback. */
  readonly focus: "route" | "opener" | "unowned";
  readonly launcher: ReaderRouteLauncher | null;
}
type Origin = Readonly<{
  workspaceOwner: object; workspaceVisit: object;
  editorOwner: object; editorVisit: object; editorSnapshot: object;
  libraryId: string; bookId: string; chapterId: string;
  focusIntent: object; safeToObscure: object;
  menuEpoch: object; menuOwner: object; opener: object; openerMode: ReaderRouteMode;
}>;
export type ReaderRouteChoice = Readonly<{ origin: Origin }>;
export type ReaderRouteRead = Readonly<{ choice: ReaderRouteChoice }>;
/** Structural minimum of the separately owned ReadManuscriptSnapshot. */
export interface ReaderRouteSnapshotIdentity {
  readonly owner: object;
  readonly revision: object;
  readonly bookId: string;
  readonly initialChapterId: string | null;
}
export interface ReaderRouteChecked<Snapshot extends ReaderRouteSnapshotIdentity> {
  readonly read: ReaderRouteRead;
  readonly editorSnapshot: object;
  /** Exact immutable snapshot checked by the read host, not an arbitrary saved-body fallback. */
  readonly snapshot: Snapshot;
  /** Exact independently checked current library/book-read receipt from that host. */
  readonly checkedBook: object;
  readonly readerWindow: object;
}
export type ReaderRouteOpen<Snapshot extends ReaderRouteSnapshotIdentity> = Readonly<{
  read: ReaderRouteRead; snapshot: Snapshot; checkedBook: object; readerWindow: object;
}>;
export type ReaderRouteClose<Snapshot extends ReaderRouteSnapshotIdentity> = Readonly<{ open: ReaderRouteOpen<Snapshot> }>;
export type ReaderRouteReturn = Readonly<{ launcher: object; workspaceOwner: object; workspaceVisit: object }>;

function launcherTestId(mode: ReaderRouteMode): string | null {
  return mode === "compact" ? "mobile-more" : mode === "wide" ? "open-book-tools" : null;
}

function sameOwner(facts: ReaderRouteFacts, origin: Origin): boolean {
  return facts.workspaceOwner === origin.workspaceOwner && facts.workspaceVisit === origin.workspaceVisit &&
    facts.editorOwner === origin.editorOwner && facts.editorVisit === origin.editorVisit &&
    facts.libraryId === origin.libraryId && facts.bookId === origin.bookId && facts.chapterId === origin.chapterId;
}
function currentIntent(facts: ReaderRouteFacts, origin: Origin): boolean {
  return sameOwner(facts, origin) && facts.focusIntent === origin.focusIntent &&
    facts.menuEpoch === origin.menuEpoch && !facts.competingWindow;
}
function currentSource(facts: ReaderRouteFacts, origin: Origin): boolean {
  return currentIntent(facts, origin) && facts.editorSnapshot === origin.editorSnapshot &&
    facts.safeToObscure === origin.safeToObscure;
}
function detached(facts: ReaderRouteFacts): boolean {
  return facts.menu === null && facts.readerWindow === null && facts.focus !== "unowned";
}

/** Only a bounded deeply immutable plain data graph, with no getter or mutable hidden instance. */
function immutableSnapshot(input: unknown, origin: Origin): input is ReaderRouteSnapshotIdentity {
  const seen = new Set<object>(), visiting = new Set<object>();
  let properties = 0;
  const visit = (value: unknown, depth: number): boolean => {
    if (value === null || typeof value === "string" || typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) || value === undefined) return true;
    if (typeof value !== "object" || depth > 8 || visiting.has(value)) return false;
    if (seen.has(value)) return true;
    if (seen.size >= 10000 || !Object.isFrozen(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    seen.add(value);
    visiting.add(value);
    const keys = Reflect.ownKeys(value);
    properties += keys.length;
    if (properties > 50000 || !keys.every(key => typeof key === "string")) return false;
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field || !("value" in field)) return false;
      // These two root fields are opaque identity-only host tokens, not manuscript data.
      if (depth === 0 && key === "owner") { if (field.value !== origin.workspaceOwner) return false; }
      else if (depth === 0 && key === "revision") { if (field.value !== origin.editorSnapshot) return false; }
      else if (!visit(field.value, depth + 1)) return false;
    }
    visiting.delete(value);
    return true;
  };
  try {
    if (input === null || typeof input !== "object" || Array.isArray(input) || !visit(input, 0)) return false;
    const ownValue = (key: string) => {
      const field = Object.getOwnPropertyDescriptor(input, key);
      return field && "value" in field ? field.value : undefined;
    };
    return ownValue("owner") === origin.workspaceOwner && ownValue("revision") === origin.editorSnapshot &&
      ownValue("bookId") === origin.bookId && ownValue("initialChapterId") === origin.chapterId;
  } catch { return false; }
}

function newWindowIdentity(checked: ReaderRouteChecked<ReaderRouteSnapshotIdentity>, origin: Origin): boolean {
  const window = checked.readerWindow;
  return window !== null && typeof window === "object" &&
    ![origin.workspaceOwner, origin.workspaceVisit, origin.editorOwner, origin.editorVisit,
      origin.editorSnapshot, origin.focusIntent, origin.safeToObscure, origin.menuEpoch,
      origin.menuOwner, origin.opener, checked.read, checked.read.choice, checked.snapshot, checked.checkedBook].includes(window);
}

type Stage<Snapshot extends ReaderRouteSnapshotIdentity> =
  | { kind: "choice"; value: ReaderRouteChoice }
  | { kind: "read"; value: ReaderRouteRead }
  | { kind: "open"; value: ReaderRouteOpen<Snapshot> }
  | { kind: "mounted"; value: ReaderRouteOpen<Snapshot> }
  | { kind: "close"; value: ReaderRouteClose<Snapshot> };

export function createReaderRouteHandoff<Snapshot extends ReaderRouteSnapshotIdentity>() {
  let stage: Stage<Snapshot> | null = null;
  return {
    /** A current physical menu item explicitly selected by the author. */
    choose(facts: ReaderRouteFacts, item: object): ReaderRouteChoice | null {
      if (stage !== null) return null;
      const menu = facts.menu;
      if (!menu || menu.epoch !== facts.menuEpoch || menu.item !== item ||
          menu.openerTestId !== launcherTestId(menu.mode) || launcherTestId(menu.mode) === null ||
          menu.opener === item || facts.readerWindow !== null || facts.competingWindow ||
          facts.focus !== "route" || facts.editorSnapshot === null || facts.safeToObscure === null) return null;
      const origin: Origin = Object.freeze({
        workspaceOwner: facts.workspaceOwner, workspaceVisit: facts.workspaceVisit,
        editorOwner: facts.editorOwner, editorVisit: facts.editorVisit, editorSnapshot: facts.editorSnapshot,
        libraryId: facts.libraryId, bookId: facts.bookId, chapterId: facts.chapterId,
        focusIntent: facts.focusIntent, safeToObscure: facts.safeToObscure,
        menuEpoch: menu.epoch, menuOwner: menu.owner, opener: menu.opener, openerMode: menu.mode
      });
      const value = Object.freeze({ origin });
      stage = { kind: "choice", value };
      return value;
    },
    /** Consumes the exact choice only after its ordinary menu close has detached. */
    beginRead(choice: ReaderRouteChoice, closedMenuOwner: object, facts: ReaderRouteFacts): ReaderRouteRead | null {
      if (stage?.kind !== "choice" || stage.value !== choice) return null;
      stage = null;
      if (closedMenuOwner !== choice.origin.menuOwner || !detached(facts) || !currentSource(facts, choice.origin)) return null;
      const value: ReaderRouteRead = Object.freeze({ choice });
      stage = { kind: "read", value };
      return value;
    },
    /** Consumes exactly one checked read, after the async host independently rechecks live source. */
    publish(read: ReaderRouteRead, checked: ReaderRouteChecked<Snapshot>, facts: ReaderRouteFacts): ReaderRouteOpen<Snapshot> | null {
      if (stage?.kind !== "read" || stage.value !== read) return null;
      stage = null;
      if (checked.read !== read || checked.editorSnapshot !== read.choice.origin.editorSnapshot ||
          !immutableSnapshot(checked.snapshot, read.choice.origin) || !newWindowIdentity(checked, read.choice.origin) || !detached(facts) || !currentSource(facts, read.choice.origin)) return null;
      const value = Object.freeze({ read, snapshot: checked.snapshot, checkedBook: checked.checkedBook, readerWindow: checked.readerWindow });
      stage = { kind: "open", value };
      return value;
    },
    /** The host must verify the actual newly mounted reader is the exact published window. */
    acknowledgeMounted(open: ReaderRouteOpen<Snapshot>, facts: ReaderRouteFacts): boolean {
      if (stage?.kind !== "open" || stage.value !== open) return false;
      stage = null;
      if (facts.readerWindow !== open.readerWindow || facts.menu !== null || facts.focus !== "route" ||
          !currentSource(facts, open.read.choice.origin)) return false;
      stage = { kind: "mounted", value: open };
      return true;
    },
    /** A displayed immutable snapshot may be stale, never silently replaced or called current. */
    sourceCurrent(open: ReaderRouteOpen<Snapshot>, facts: ReaderRouteFacts): boolean {
      return stage?.kind === "mounted" && stage.value === open &&
        facts.readerWindow === open.readerWindow && facts.menu === null &&
        currentSource(facts, open.read.choice.origin);
    },
    /** Ordinary close of this exact window. Stale manuscript content never prevents closing. */
    beginClose(open: ReaderRouteOpen<Snapshot>, closingWindow: object, facts: ReaderRouteFacts): ReaderRouteClose<Snapshot> | null {
      if (stage?.kind !== "mounted" || stage.value !== open) return null;
      if (closingWindow !== open.readerWindow || facts.readerWindow !== open.readerWindow) return null;
      stage = null;
      // The actual dialog is always allowed to close. A stale owner only withholds the return receipt.
      if (facts.menu !== null || !sameOwner(facts, open.read.choice.origin)) return null;
      const value = Object.freeze({ open });
      stage = { kind: "close", value };
      return value;
    },
    /** One exact eligible return target after ordinary detach; never focus here. */
    takeReturn(close: ReaderRouteClose<Snapshot>, closedWindow: object, facts: ReaderRouteFacts): ReaderRouteReturn | null {
      if (stage?.kind !== "close" || stage.value !== close) return null;
      stage = null;
      const origin = close.open.read.choice.origin;
      const target = facts.launcher;
      if (closedWindow !== close.open.readerWindow || !detached(facts) || !currentIntent(facts, origin) ||
          !target?.reachable || target.owner !== origin.workspaceOwner ||
          launcherTestId(target.mode) === null || target.testId !== launcherTestId(target.mode)) return null;
      // A different same-breakpoint button is not the original physical opener. A responsive
      // alternate is admissible only as the host-checked current More launcher at the other mode.
      if (target.element === origin.opener ? target.mode !== origin.openerMode : target.mode === origin.openerMode) return null;
      return Object.freeze({ launcher: target.element, workspaceOwner: origin.workspaceOwner, workspaceVisit: origin.workspaceVisit });
    },
    /** Retire synchronously on workspace/selection replacement or a competing command. */
    retire(): void { stage = null; }
  };
}
