import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PlanningApi } from "@ai-book-studio/core/library/planning-api";
import { planningValue } from "@ai-book-studio/core/library/planning-api";
import type { Planning } from "@ai-book-studio/core/planning/schema";
import type { Result } from "@ai-book-studio/core/ipc";
import type { SidecarSave } from "@ai-book-studio/core/planning/checked-sidecar";
import { Button } from "@ai-book-studio/ui/button";
import { GoalDialog } from "./GoalDialog";
import { WorldbuildingDialog } from "./WorldbuildingDialog";
import { ManualPlanningDialog, type ManualEditor } from "./ManualPlanningDialog";
import { SavedGoalProgress, type ManuscriptSaveState } from "./SavedGoalProgress";
import type { PlanningNavigation } from "./navigation";
import { PlanningCopies } from "./PlanningCopies";
import type { DraftSaveResult, PlanningView } from "./contracts";

let nextLifetime = 0;
type Editor = { kind: "goal" | "world"; recordId?: string } | ManualEditor;
async function saveValue<T>(promise: Promise<Result<SidecarSave<T>>>): Promise<DraftSaveResult<T>> {
  const result = await promise;
  if (!result.ok && result.error.outcome === "refused") return { status: "refused", message: result.error.message };
  return planningValue(Promise.resolve(result));
}

export function PlanningPanel({ bookId, bookTitle, api, navigation, sourceGeneration, manuscriptState }: {
  bookId: string; bookTitle: string; api: PlanningApi | undefined; navigation: PlanningNavigation;
  sourceGeneration: string; manuscriptState: ManuscriptSaveState;
}) {
  const [lifetime] = useState(() => ++nextLifetime);
  const identityPrefix = useId();
  const serial = useRef(0);
  const focusOwner = useRef<{ viewGeneration: PlanningView["viewGeneration"]; opener: HTMLButtonElement; parent: Element } | null>(null);
  const goalButton = useRef<HTMLButtonElement>(null);
  const [session, setSession] = useState<(PlanningView & Editor) | null>(null);
  const [planning, setPlanning] = useState<Planning | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // Search is a local presentation filter; it never changes planning.json or the active draft.
  const [referenceSearch, setReferenceSearch] = useState({ bookId, query: "" });
  const referenceQuery = referenceSearch.bookId === bookId ? referenceSearch.query : "";
  const searchNeedle = referenceQuery.trim().toLocaleLowerCase();
  const matchesReference = (record: { name: string; category: string; description: string; notes: string }) =>
    !searchNeedle || [record.name, record.category, record.description, record.notes]
      .some((value) => value.toLocaleLowerCase().includes(searchNeedle));
  const matchingReferences = planning?.worldbuilding.filter(matchesReference).length ?? 0;
  // API identity is part of the mounted workspace lifetime. The shell resolves navigation first.
  const readProgress = useCallback((id: string) => {
    if (!api) throw new Error("Planning is unavailable on this host.");
    return planningValue(api.progress(id));
  }, [api]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: saved-source and explicit-refresh revisions invalidate this read, independently of the API identity.
  useEffect(() => {
    if (!api) return;
    let current = true;
    setError(null);
    setPlanning(null);
    setLoaded(false);
    void planningValue(api.read(bookId)).then((read) => {
      if (current) { setPlanning(read.data); setLoaded(true); }
    }, () => { if (current) setError("Planning could not be read. Refresh to inspect storage again."); });
    return () => { current = false; };
  }, [api, bookId, revision, sourceGeneration]);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const open = (editor: Editor, opener: HTMLButtonElement) => {
    if (!api) return;
    const view = { bookId, viewGeneration: `${lifetime}:${++serial.current}` };
    if (!navigation.begin(view)) return;
    const parent = opener.closest('[data-testid="planning-window"]');
    focusOwner.current = parent ? { viewGeneration: view.viewGeneration, opener, parent } : null;
    setSession({ ...view, ...editor });
  };
  const close = (view: PlanningView) => {
    if (!navigation.close(view)) throw new Error("The planning session changed.");
    setSession(null);
    setRevision((value) => value + 1);
  };
  const restoreEditorFocus = (view: PlanningView, event: Event) => {
    const owner = focusOwner.current;
    if (!owner || owner.viewGeneration !== view.viewGeneration || !owner.parent.isConnected) return;
    event.preventDefault();
    // Radix dispatches close autofocus before the nested scope has fully unwound.
    queueMicrotask(() => {
      if (focusOwner.current !== owner) return;
      focusOwner.current = null;
      if (!owner.parent.isConnected || owner.parent.closest('[aria-hidden="true"]')) return;
      const button = [owner.opener, goalButton.current].find((candidate) =>
        candidate?.isConnected && !candidate.disabled && owner.parent.contains(candidate));
      button?.focus({ preventScroll: true });
    });
  };
  const label = (record: { name?: unknown; title?: unknown; kind: string; when?: unknown }, index: number, action: "Edit" | "Archive" | "Restore") => {
    const title = String(record.kind === "worldbuilding" ? record.name : record.title);
    const kind = record.kind === "worldbuilding" ? "World detail" : record.kind === "timeline" ? "Timeline event" : "Outline beat";
    // A unique structural prefix precedes ALL author text; titles may imitate any action or suffix.
    return `${kind} ${index + 1} · ${action} ${title}${record.kind === "timeline" && record.when ? ` · ${String(record.when)}` : ""}`;
  };
  return <section aria-label="Book planning" className="glass mb-4 rounded-[var(--corner-lg)] p-3 space-y-3 [&_button]:min-h-11 [&_button]:min-w-11">
    <div className="flex flex-wrap gap-2">
      <Button ref={goalButton} variant="secondary" disabled={!api} onClick={(event) => open({ kind: "goal" }, event.currentTarget)}>Set saved-word goal</Button>
      <Button variant="secondary" disabled={!api} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>World details</Button>
      <Button variant="secondary" disabled={!api} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>Story planning</Button>
      <Button variant="ghost" disabled={!api} onClick={() => setRevision((value) => value + 1)}>Refresh planning</Button>
    </div>
    {!api ? <p>Planning is unavailable on this host.</p> : <SavedGoalProgress bookId={bookId} viewGeneration={lifetime}
      sourceGeneration={`${sourceGeneration}:${revision}`} manuscriptState={manuscriptState} readProgress={readProgress} showMilestone />}
    {expanded && <div className="space-y-2">
      <h2 className="font-semibold">Story planning · {bookTitle}</h2>
      {error ? <p role="alert">{error}</p> : !loaded ? <p>Reading saved planning…</p> : <>
        <section aria-label="Reference and journal entries" className="space-y-2">
        <h3 className="font-medium">World details</h3>
        <p className="text-muted-foreground">Keep long-form references, research, journal entries, places and other project notes here. People and fiction are optional. These are separate from the short context hints in Notebook.</p>
        <div>
          <label htmlFor={`${identityPrefix}-reference-search`} className="block">Find references and journal entries</label>
          <input id={`${identityPrefix}-reference-search`} type="search" value={referenceQuery}
            onChange={(event) => setReferenceSearch({ bookId, query: event.target.value })}
            className="min-h-11 w-full min-w-0 rounded-[var(--corner-md)] border border-[var(--input)] bg-[var(--card)] px-3 text-(length:--text-body-size)" />
        </div>
        {searchNeedle && <p role="status" className="text-muted-foreground">{matchingReferences} matching {matchingReferences === 1 ? "entry" : "entries"}, including archived.</p>}
        {!planning?.worldbuilding.some((record) => !record.archived) && <p>No active references or journal entries yet. Add a detail for any writing project.</p>}
        <ul>{planning?.worldbuilding.map((record, index) => record.archived || !matchesReference(record) ? null : <li key={record.id} className="min-w-0 break-words">
          <p id={`${identityPrefix}-${record.id}`} className="break-all text-muted-foreground">Identity: <code>{record.id}</code></p>
          <Button variant="ghost" aria-label={label(record, index, "Edit")} aria-describedby={`${identityPrefix}-${record.id}`} onClick={(event) => open({ kind: "world", recordId: record.id }, event.currentTarget)}>{record.name}</Button>
          <Button variant="ghost" aria-label={label(record, index, "Archive")} aria-describedby={`${identityPrefix}-${record.id}`} onClick={(event) => open({ kind: "archive-worldbuilding", recordId: record.id, archived: true }, event.currentTarget)}>Archive {record.name}</Button>
        </li>)}</ul>
        <Button variant="secondary" onClick={(event) => open({ kind: "world" }, event.currentTarget)}>New world detail</Button>
        <p className="text-muted-foreground">Archive removes an entry from the active list but keeps all its text. Archived entries can be restored.</p>
        {planning?.worldbuilding.map((record, index) => !record.archived || !matchesReference(record) ? null : <div key={record.id} className="min-w-0 break-words">
          <span>{record.name} · archived</span>
          <p id={`${identityPrefix}-${record.id}`} className="break-all text-muted-foreground">Identity: <code>{record.id}</code></p>
          <Button variant="ghost" aria-label={label(record, index, "Restore")} aria-describedby={`${identityPrefix}-${record.id}`} onClick={(event) => open({ kind: "archive-worldbuilding", recordId: record.id, archived: false }, event.currentTarget)}>Restore {record.name}</Button>
        </div>)}
        </section>
        {(["timeline", "beat"] as const).map((kind) => {
          const order = (kind === "timeline" ? planning?.timelineOrder : planning?.beatOrder) ?? [];
          const records = (kind === "timeline" ? planning?.timeline : planning?.beats) ?? [];
          return <section key={kind} aria-label={kind === "timeline" ? "Timeline" : "Outline beats"} className="space-y-2">
            <h3 className="font-medium">{kind === "timeline" ? "Timeline" : "Outline beats"}</h3>
            {!records.some((record) => !record.archived) && <p>{kind === "timeline" ? "No active timeline events yet. Add an event with a literal story-time label." : "No active beats yet. Add optional beats alongside your free-text outline."}</p>}
            <ol>{order.map((id, index) => {
              const record = records.find((entry) => entry.id === id);
              if (!record) return null;
              return <li key={id} className="flex flex-wrap items-center gap-2 break-words">
                {record.archived ? <span>{record.title} · archived</span> : <Button variant="ghost" aria-label={label(record, index, "Edit")} onClick={(event) => open({ kind, recordId: id }, event.currentTarget)}>{record.title}</Button>}
                {kind === "timeline" && <span className="whitespace-pre-wrap">{String(record.when ?? "")}</span>}
                <Button variant="ghost" aria-label={label(record, index, record.archived ? "Restore" : "Archive")} onClick={(event) => open({ kind: kind === "timeline" ? "archive-timeline" : "archive-beat", recordId: id, archived: !record.archived }, event.currentTarget)}>
                  {record.archived ? "Restore" : "Archive"} {record.title}
                </Button>
              </li>;
            })}</ol>
            <Button variant="secondary" onClick={(event) => open({ kind }, event.currentTarget)}>{kind === "timeline" ? "New timeline event" : "New outline beat"}</Button>
            <Button variant="secondary" disabled={!order.length} onClick={(event) => open({ kind: kind === "timeline" ? "order-timeline" : "order-beats" }, event.currentTarget)}>{kind === "timeline" ? "Order timeline" : "Order beats"}</Button>
          </section>;
        })}
        <section aria-label="Story notes" className="space-y-2">
          <h3 className="font-medium">Story notes</h3>
          {!planning?.storyNotes && <p>Optional working notes, style notes and synopsis. Opening the editor creates nothing.</p>}
          <Button variant="secondary" onClick={(event) => open({ kind: "notes" }, event.currentTarget)}>Edit story notes</Button>
        </section>
      </>}
    </div>}
    {api && <PlanningCopies api={api} bookId={bookId} revision={revision} />}
    {session && api && (session.kind === "goal" ? <GoalDialog open {...session} bookTitle={bookTitle}
      read={(id) => planningValue(api.readGoal(id))} save={(request) => saveValue(api.saveGoal(request)).finally(() => setRevision((value) => value + 1))}
      readProgress={readProgress} sourceGeneration={`${sourceGeneration}:${revision}`} manuscriptState={manuscriptState}
      onClose={close} onCloseAutoFocus={(event) => restoreEditorFocus(session, event)} onSessionState={(view, state) => navigation.register(view, state)} onResult={() => setRevision((value) => value + 1)} />
      : session.kind === "world" ? <WorldbuildingDialog open {...session} bookTitle={bookTitle}
        read={(id) => planningValue(api.read(id))} save={(request) => saveValue(api.save(request)).finally(() => setRevision((value) => value + 1))}
        onClose={close} onCloseAutoFocus={(event) => restoreEditorFocus(session, event)} onSessionState={(view, state) => navigation.register(view, state)} onResult={() => setRevision((value) => value + 1)} />
      : <ManualPlanningDialog open {...session} editor={session as ManualEditor} bookTitle={bookTitle}
        read={(id) => planningValue(api.read(id))} save={(request) => saveValue(api.save(request)).finally(() => setRevision((value) => value + 1))}
        onClose={close} onCloseAutoFocus={(event) => restoreEditorFocus(session, event)} onSessionState={(view, state) => navigation.register(view, state)} onResult={() => setRevision((value) => value + 1)} />)}
  </section>;
}
