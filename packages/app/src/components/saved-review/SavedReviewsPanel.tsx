import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  reviewRecordFailureText, type ReviewRecordApi, type ReviewRecordScope,
  type SavedDispositions, type SavedReview, type SavedReviewList
} from "@ai-book-studio/core/library/review-record-api";
import { dispositionStateSchema, type DispositionState, type ReviewReport, type ReviewDispositions } from "@ai-book-studio/core/review/record-format";
import { renderSavedReviewMarkdown } from "@ai-book-studio/core/review/report-markdown";
import { citationKeyOf } from "@ai-book-studio/core/review/citation-key";
import type { SuggestionRefusal } from "@ai-book-studio/core/review/suggestion";
import type { ReviewInspection, ReviewTrashList } from "@ai-book-studio/core/review/record-recovery";
import { sameSavedIdentity, type SavedIdentity } from "@ai-book-studio/core/review/sources";
import { Button } from "@ai-book-studio/ui/button";
import { notebookEvidenceLabel, ProfileAttribution, reviewActionClass, reviewTextClass } from "../reader-review/ReviewDisclosure";
import { suggestionRefusalMessage, suggestionWithheldMessage } from "./suggestion-copy";

type NavigationResult = "selected" | "stale" | "unavailable";
type EvidenceCitation = ReviewReport["findings"][number]["evidence"][number]["citation"];
interface Props {
  bookId: string;
  libraryKey: string;
  api: ReviewRecordApi | undefined;
  /** Optional host navigation; a host that omits it keeps the panel readable but cannot navigate. */
  onNavigate?: (input: {
    report: SavedReview; findingId: string; evidenceIndex: number; signal: AbortSignal;
  }) => Promise<NavigationResult>;
  /** Optional pre-click editor fact; the Workspace omits it and refuses at click time instead. */
  editor?: { clean: boolean; identity: SavedIdentity };
  /**
   * Optional host preview. It re-reads the report and chapter and opens the labelled dialog; a
   * refusal never opens a dialog and never writes. The panel itself only displays stored data.
   */
  /** A dedicated window can dismiss read-only work without unmounting its owner. */
  windowOpen?: boolean;
  /** An already checked selection closes its window without retiring that successful result. */
  windowClosingForEvidence?: boolean;
  onPreviewSuggestion?: (input: {
    report: SavedReview;
    scope: ReviewRecordScope;
    api: ReviewRecordApi;
    findingId: string;
    citationKey: string;
    replacement: string;
    signal: AbortSignal;
  }) => Promise<{ status: "opened" } | { status: "refused"; code: SuggestionRefusal }>;
}
type Draft = { state: DispositionState; note?: string; baseline: SavedDispositions | null };
type Inspection = { report: SavedReview; dispositions: SavedDispositions | null; dispositionError: string | null };

/** Disable one control only for facts the retained record (or an explicit host fact) already shows. */
function evidenceNavigationState(
  report: ReviewReport,
  citation: EvidenceCitation,
  refusal: "stale" | "unavailable" | undefined,
  hasNavigate: boolean,
  editor: { clean: boolean; identity: SavedIdentity } | undefined
): { disabled: boolean; copy: string } {
  if (citation.kind !== "chapter") {
    return { disabled: true, copy: "Notebook quotation · No editor navigation in this view." };
  }
  if (citation.identity.bookId !== report.owner.bookId) {
    return { disabled: true, copy: "Quotation in another book of this review · No cross-book navigation in this view." };
  }
  if (!hasNavigate) return { disabled: true, copy: "Exact passage navigation is unavailable on this host." };
  if (refusal) {
    return { disabled: true, copy: refusal === "stale"
      ? "Stale — navigation disabled for this session. Inspect the review again to retry."
      : "Unavailable — navigation disabled for this session. Inspect the review again to recheck." };
  }
  if (editor && (!editor.clean || !sameSavedIdentity(editor.identity, citation.identity))) {
    return { disabled: true, copy: "The editor has unsaved changes or is busy · Save or finish editing, then try again." };
  }
  return { disabled: false, copy: "Historical quotation · Verified-at-capture" };
}

function coverageCopy(coverage: ReviewReport["coverage"]): string {
  const books = `${coverage.books} ${coverage.books === 1 ? "book" : "books"}`;
  const sources = `${coverage.sources} ${coverage.sources === 1 ? "source" : "sources"}`;
  const items = `${coverage.items} selected ${coverage.items === 1 ? "range" : "ranges"}`;
  const bytes = `${coverage.sourceBytes} source ${coverage.sourceBytes === 1 ? "byte" : "bytes"}`;
  return `Coverage: ${books} · ${sources} · ${items} · ${bytes}`;
}

type WithheldReason = ReviewReport["findings"][number]["invalidEvidence"][number]["reason"];
const withheldReasonCopy: Record<WithheldReason, string> = {
  shape: "Citation format could not be verified",
  source: "Citation source did not match the captured selection",
  revision: "Citation revision did not match the captured source",
  range: "Citation span was outside the captured range or invalid",
  quote: "Quotation did not match the captured text"
};

function captureEvidenceSummary(findings: ReviewReport["findings"]): string {
  let complete = 0, incomplete = 0, insufficient = 0, retained = 0, withheld = 0;
  for (const finding of findings) {
    if (finding.evidenceState === "complete") complete++;
    else if (finding.evidenceState === "incomplete-evidence") incomplete++;
    else insufficient++;
    retained += finding.evidence.length;
    withheld += finding.invalidEvidence.length;
  }
  return `Captured evidence: ${complete} complete · ${incomplete} incomplete · ${insufficient} insufficient findings · ${retained} retained citations · ${withheld} withheld citations`;
}

function withheldReasons(evidence: ReviewReport["findings"][number]["invalidEvidence"]) {
  const counts = new Map<WithheldReason, number>();
  for (const { reason } of evidence) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return (Object.keys(withheldReasonCopy) as WithheldReason[]).flatMap(reason =>
    counts.has(reason) ? [{ reason, text: withheldReasonCopy[reason], count: counts.get(reason) ?? 0 }] : []);
}

/** A new library/book visit owns a fresh lifetime; collapsed content and local drafts stay mounted. */
export function SavedReviewsPanel(props: Props) {
  return <SavedReviewsSession key={JSON.stringify([props.libraryKey, props.bookId])} {...props} />;
}

function SavedReviewsSession({ bookId, api, onNavigate, editor, onPreviewSuggestion, windowOpen, windowClosingForEvidence }: Props) {
  const heading = useId();
  const content = useId();
  const [viewId] = useState(() => globalThis.crypto.randomUUID());
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<ReviewRecordScope | null>(null);
  const [list, setList] = useState<SavedReviewList | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [filter, setFilter] = useState("");
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const [message, setMessage] = useState("Opening and filtering saved reviews never writes files.");
  const [busy, setBusy] = useState(false);
  const [blockedDrafts, setBlockedDrafts] = useState<ReadonlySet<string>>(new Set());
  const [trash, setTrash] = useState<ReviewTrashList | null>(null);
  const [trashIssues, setTrashIssues] = useState<ReadonlyMap<string, string>>(new Map());
  const [recovery, setRecovery] = useState<ReviewInspection | null>(null);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [navigationBusy, setNavigationBusy] = useState(false);
  const [navigationRefusals, setNavigationRefusals] = useState<ReadonlyMap<string, "stale" | "unavailable">>(new Map());
  const navigationController = useRef<AbortController | null>(null);
  const previewController = useRef<AbortController | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const alive = useRef(false);
  const generation = useRef(0);
  const pending = useRef(false);
  const pendingKind = useRef<"read" | "write" | "clipboard" | null>(null);
  const wasWindowOpen = useRef(windowOpen);
  useLayoutEffect(() => {
    const wasOpen = wasWindowOpen.current;
    wasWindowOpen.current = windowOpen;
    if (wasOpen !== true || windowOpen !== false) return;
    // Retire only abandoned reads. A dispatched filesystem change or clipboard request still
    // belongs to this mounted session, so its eventual receipt remains available on reopening.
    const retiredRead = pending.current && pendingKind.current === "read";
    const retiredNavigation = !windowClosingForEvidence && navigationController.current !== null;
    const retiredPreview = previewController.current !== null;
    if (!windowClosingForEvidence) {
      navigationController.current?.abort();
      navigationController.current = null;
      setNavigationBusy(false);
    }
    previewController.current?.abort();
    previewController.current = null;
    setPreviewBusy(false);
    if (retiredRead) {
      generation.current++;
      pending.current = false;
      pendingKind.current = null;
      setBusy(false);
      setInspection((previous) => previous?.dispositionError === "Loading saved dispositions…"
        ? { ...previous, dispositionError: "Inspect the report again to finish reading saved dispositions." } : previous);
    }
    setRecoveryReady(false);
    setConfirmed(false);
    if (!pending.current && (retiredRead || retiredNavigation || retiredPreview)) {
      setMessage("A pending review read was retired when this window closed. Reopen and refresh or inspect to continue.");
    }
  }, [windowOpen, windowClosingForEvidence]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an API replacement retires its callbacks and bound Library scope
  useLayoutEffect(() => {
    alive.current = true;
    pending.current = false;
    pendingKind.current = null;
    navigationController.current?.abort();
    navigationController.current = null;
    previewController.current?.abort();
    previewController.current = null;
    setBusy(false);
    setNavigationBusy(false);
    setPreviewBusy(false);
    setNavigationRefusals(new Map());
    setScope(null);
    setRecoveryReady(false);
    setConfirmed(false);
    setInspection((previous) => previous ? { ...previous, dispositionError: "Inspect this report again on the current host before saving." } : null);
    return () => {
      alive.current = false;
      generation.current++;
      navigationController.current?.abort();
      navigationController.current = null;
      previewController.current?.abort();
      previewController.current = null;
    };
  }, [api]);
  const current = (ticket: number) => alive.current && generation.current === ticket;

  async function load(offset = 0, issueOffset = 0) {
    if (pending.current || !api) return;
    // A list reload retires an in-flight preview; its reply must not open a dialog over new rows.
    previewController.current?.abort();
    previewController.current = null;
    setPreviewBusy(false);
    const ticket = ++generation.current;
    pending.current = true;
    pendingKind.current = "read";
    setBusy(true);
    setMessage("Loading saved reviews…");
    try {
      let bound = scope;
      if (!bound) {
        const opened = await api.open(bookId, viewId);
        if (!current(ticket)) return;
        if (!opened.ok) { setMessage(reviewRecordFailureText(opened.error)); return; }
        bound = opened.data;
        setScope(bound);
      }
      const result = await api.list(bound, offset, issueOffset);
      if (!current(ticket)) return;
      if (result.ok) { setList(result.data); setMessage("Saved review list loaded · Your inspected feedback and local choices are retained."); }
      else setMessage(reviewRecordFailureText(result.error));
    } catch { if (current(ticket)) setMessage("Saved reviews could not be loaded. Your inspected feedback and local choices are retained. Refresh the list when ready."); }
    finally { if (current(ticket)) { pending.current = false; pendingKind.current = null; setBusy(false); } }
  }

  async function inspect(id: string, hash: string) {
    if (!api || !scope || pending.current) return;
    // A new inspection owns a fresh session; any in-flight navigation must not land in it.
    navigationController.current?.abort();
    navigationController.current = null;
    previewController.current?.abort();
    previewController.current = null;
    setNavigationBusy(false);
    setPreviewBusy(false);
    setNavigationRefusals(new Map());
    const ticket = ++generation.current;
    pending.current = true;
    pendingKind.current = "read";
    setBusy(true);
    setRecoveryReady(false);
    setConfirmed(false);
    setMessage("Checking the selected saved review…");
    try {
      const result = await api.read(scope, id, hash);
      if (!current(ticket)) return;
      if (!result.ok) { setMessage(reviewRecordFailureText(result.error)); return; }
      // Keep readable feedback even when its separate author-state file is unavailable.
      const report = result.data;
      setInspection((previous) => ({ report, dispositions: previous?.report.hash === hash ? previous.dispositions : null,
        dispositionError: "Loading saved dispositions…" }));
      const dispositions = await api.readDispositions(scope, id, hash);
      if (!current(ticket)) return;
      setInspection((previous) => ({ report, dispositions: dispositions.ok ? dispositions.data : previous?.report.hash === hash ? previous.dispositions : null,
        dispositionError: dispositions.ok ? null : reviewRecordFailureText(dispositions.error) }));
      setMessage("Review opened · Quotations were verified at capture; use Show exact passage to recheck one quotation against the current saved chapter. The rest of the report stays historical.");
    } catch { if (current(ticket)) setMessage("The selected review could not be verified. Your inspected feedback and local choices are retained."); }
    finally { if (current(ticket)) { pending.current = false; pendingKind.current = null; setBusy(false); } }
  }

  async function copyMarkdown() {
    if (!inspection || pending.current) return;
    const ticket = ++generation.current;
    pending.current = true;
    pendingKind.current = "clipboard";
    setBusy(true);
    setMessage("Preparing Markdown from the saved report…");
    try {
      const markdown = renderSavedReviewMarkdown({
        report: inspection.report.record,
        reportHash: inspection.report.hash,
        dispositions: inspection.dispositions?.record ?? null,
        exportedAt: new Date().toISOString(),
        freshness: { status: "unavailable" }
      });
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard?.writeText) {
        if (current(ticket)) setMessage("Markdown was prepared but this host has no clipboard. Nothing was copied.");
        return;
      }
      await clipboard.writeText(markdown);
      if (current(ticket)) setMessage("Markdown copied · Quotations were verified at capture; current-source verification is not part of this export.");
    } catch {
      if (current(ticket)) setMessage("Markdown could not be copied. The saved report was not changed.");
    } finally {
      if (current(ticket)) { pending.current = false; pendingKind.current = null; setBusy(false); }
    }
  }

  async function navigate(findingId: string, evidenceIndex: number) {
    // A loading inspection owns the status line; the previous report must not start a navigation.
    if (!inspection || !onNavigate || busy || navigationController.current) return;
    const key = JSON.stringify([inspection.report.hash, findingId, evidenceIndex]);
    if (navigationRefusals.has(key)) return;
    const controller = new AbortController();
    navigationController.current = controller;
    setNavigationBusy(true);
    setMessage("Checking the current saved source and editor before showing the exact passage…");
    try {
      const result = await onNavigate({ report: inspection.report, findingId, evidenceIndex, signal: controller.signal });
      // A new inspection, API replacement or collapse retires this reply.
      if (!alive.current || navigationController.current !== controller || controller.signal.aborted) return;
      if (result !== "selected") {
        setNavigationRefusals((previous) => new Map(previous).set(key, result === "stale" ? "stale" : "unavailable"));
        setMessage(result === "stale"
          ? "The passage is stale or the editor is not ready · Its historical quotation remains here; no replacement passage was selected. Inspect the review again after saving or finishing edits to retry."
          : "The passage is unavailable · Its historical quotation remains here; no replacement passage was selected. Inspect the review again to recheck.");
        if (status.current?.isConnected) status.current.focus();
        return;
      }
      setMessage("Exact passage selected · This one quotation was rechecked and selected. Other quotations in this report remain historical.");
    } catch {
      if (alive.current && navigationController.current === controller && !controller.signal.aborted) {
        setMessage("The passage could not be opened · Its historical quotation remains here. Try again after checking the source.");
        if (status.current?.isConnected) status.current.focus();
      }
    } finally {
      if (navigationController.current === controller) {
        navigationController.current = null;
        setNavigationBusy(false);
      }
    }
  }

  async function preview(findingId: string, citationKey: string, replacement: string) {
    if (!inspection || !onPreviewSuggestion || !api || !scope || busy || previewController.current) return;
    const controller = new AbortController();
    previewController.current = controller;
    setPreviewBusy(true);
    try {
      const result = await onPreviewSuggestion({
        report: inspection.report, scope, api, findingId, citationKey, replacement, signal: controller.signal
      });
      // A new inspection, load, collapse or API replacement retires this reply.
      if (!alive.current || previewController.current !== controller || controller.signal.aborted) return;
      if (result.status === "opened") {
        setMessage("Preview opened · Review the exact before and after text before applying. Nothing is replaced until you choose Apply replacement.");
      } else {
        setMessage(suggestionRefusalMessage(result.code));
        if (status.current?.isConnected) status.current.focus();
      }
    } catch {
      if (alive.current && previewController.current === controller && !controller.signal.aborted) {
        setMessage(suggestionRefusalMessage(undefined));
        if (status.current?.isConnected) status.current.focus();
      }
    } finally {
      if (previewController.current === controller) {
        previewController.current = null;
        setPreviewBusy(false);
      }
    }
  }

  async function saveDisposition(findingId: string, draft: Draft) {
    if (!api || !scope || !inspection || inspection.dispositionError || pending.current) return;
    const key = JSON.stringify([inspection.report.hash, findingId]);
    if (blockedDrafts.has(key)) return;
    const ticket = ++generation.current;
    pending.current = true;
    pendingKind.current = "write";
    setBusy(true);
    const { report } = inspection;
    const dispositions = draft.baseline;
    const submittedDrafts = draftsRef.current;
    setBlockedDrafts((previous) => {
      const next = new Set(previous).add(key);
      for (const finding of report.record.findings) {
        const otherKey = JSON.stringify([report.hash, finding.findingId]);
        if (submittedDrafts.has(otherKey)) next.add(otherKey);
      }
      return next;
    });
    setInspection({ ...inspection, dispositionError: "A save was submitted. Inspect saved history again before confirming another baseline." });
    setRecoveryReady(false);
    try {
      const result = await api.saveDisposition({ scope, id: report.record.id, hash: report.hash, findingId,
        report: { hash: report.hash, rawJson: report.rawJson },
        state: draft.state, ...(draft.note === undefined ? {} : { note: draft.note }), base: dispositions
          ? { kind: "sha256", value: dispositions.hash, revision: dispositions.record.revision, rawJson: dispositions.rawJson } : { kind: "absent" } });
      if (!current(ticket)) return;
      if (result.ok) {
        setInspection({ report, dispositions: result.data.record, dispositionError: null });
        // A confirmed write supersedes the baseline of every other local draft on this report.
        // Newer typing is kept, but requires an explicit adoption of the now-visible history.
        const currentDrafts = draftsRef.current;
        setBlockedDrafts((previous) => {
          const next = new Set(previous);
          if (currentDrafts.get(key) === draft) next.delete(key);
          for (const finding of report.record.findings) {
            const otherKey = JSON.stringify([report.hash, finding.findingId]);
            if (otherKey !== key && currentDrafts.has(otherKey)) next.add(otherKey);
          }
          return next;
        });
        setDrafts((previous) => { const next = new Map(previous); if (next.get(key) === draft) next.delete(key); return next; });
        setMessage("Disposition saved · Exact history and note confirmed. Any newer local edits are retained.");
      } else setMessage(reviewRecordFailureText(result.error));
    } catch { if (current(ticket)) setMessage("The disposition save could not be confirmed. Your local choice and note are retained."); }
    finally { if (current(ticket)) { pending.current = false; pendingKind.current = null; setBusy(false); } }
  }

  async function recover(action: "list" | "active" | "inspect" | "move", groupId?: string, offset = 0) {
    if (!api || !scope || pending.current) return;
    if (action === "move" && (!recovery || !recoveryReady || !confirmed)) return;
    const ticket = ++generation.current;
    pending.current = true;
    pendingKind.current = action === "move" ? "write" : "read";
    setBusy(true);
    setRecoveryReady(false);
    setConfirmed(false);
    try {
      if (action === "list") {
        const result = await api.listTrash(scope, offset);
        if (!current(ticket)) return;
        if (result.ok) { setTrash(result.data); setMessage("Review trash listed · Inspect a group before restoring it."); }
        else setMessage(reviewRecordFailureText(result.error));
      } else if (action === "move" && recovery) {
        const { id, hash, token, groupId: inspectedGroup } = recovery;
        const result = await api.moveGroup(scope, { id, hash, token, groupId: inspectedGroup });
        if (!current(ticket)) return;
        if (result.ok) {
          setMessage(result.data.status === "trashed" ? "Review moved to recoverable trash · Refresh saved reviews or inspect review trash." : "Review restored · Exact inspected files confirmed. Refresh saved reviews to reopen.");
          setInspection((previous) => previous ? { ...previous, dispositionError: "Inspect the active report again before saving dispositions." } : null);
        } else setMessage(reviewRecordFailureText(result.error));
      } else {
        const result = action === "inspect" && groupId ? await api.inspectTrash(scope, groupId)
          : inspection ? await api.inspectGroup(scope, inspection.report.record.id, inspection.report.hash) : null;
        if (!current(ticket) || !result) return;
        if (result.ok) {
          setRecovery(result.data); setRecoveryReady(true); setMessage("Exact recovery contents inspected · Confirm these files before moving them.");
          if (groupId) setTrashIssues((previous) => { const next = new Map(previous); next.delete(groupId); return next; });
        } else {
          const text = reviewRecordFailureText(result.error);
          setMessage(text);
          if (groupId) setTrashIssues((previous) => new Map(previous).set(groupId, text));
        }
      }
    } catch { if (current(ticket)) setMessage("Recovery outcome could not be confirmed. Inspect active reviews and review trash before another action. Your drafts and inspected contents are retained."); }
    finally { if (current(ticket)) { pending.current = false; pendingKind.current = null; setBusy(false); } }
  }

  function toggle() {
    if (open) {
      generation.current++;
      pending.current = false;
      pendingKind.current = null;
      navigationController.current?.abort();
      navigationController.current = null;
      previewController.current?.abort();
      previewController.current = null;
      setBusy(false);
      setNavigationBusy(false);
      setPreviewBusy(false);
      setRecoveryReady(false);
      setConfirmed(false);
      setOpen(false);
      return;
    }
    setOpen(true);
    // Every open reloads the current page, so a save made while the panel was closed appears
    // there when it sorts onto that page. Another page needs paging. Closing reads nothing.
    void load(list?.offset ?? 0, list?.issueOffset ?? 0);
  }
  const report = inspection?.report.record;
  const filtered = list?.reports.filter((entry) => `${entry.id} ${entry.profileId} ${entry.completedAt}`.toLowerCase().includes(filter.toLowerCase())) ?? [];
  return <section aria-labelledby={heading} className="glass mb-4 rounded-[var(--corner-lg)] p-4 text-(length:--text-body-size)">
    <h2 id={heading}><Button variant="ghost" onClick={toggle} aria-expanded={open} aria-controls={content} className={reviewActionClass}>Saved reviews</Button></h2>
    <div id={content} hidden={!open} className="space-y-4">
      <p>Explicitly saved reader feedback · Historical quotations · Local author choices.</p>
      <p className="text-muted-foreground">Structured reader generation is not connected in this workspace yet. Deterministic manuscript indicators are a separate report.</p>
      {!api ? <p role="status">Saved reviews are unavailable on this host. No request was submitted.</p> : <>
        <p ref={status} role="status" aria-live="polite" tabIndex={-1} className="rounded-[var(--corner-md)]">{message}</p>
        <Button disabled={busy || previewBusy} onClick={() => void load(list?.offset ?? 0, list?.issueOffset ?? 0)}>Refresh saved reviews</Button>
        <label className="block">Filter this page
          <input className="field mt-1 w-full" value={filter} onChange={(event) => setFilter(event.target.value)} />
        </label>
        {list ? <>
          <p>{list.total} saved reviews · {list.issueTotal} unavailable files</p>
          {list.total === 0 ? <p>No readable saved reviews in this book.</p> : null}
          {filtered.map((entry) => <div key={entry.id} className="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={() => void inspect(entry.id, entry.hash)} aria-label={`Inspect review ${entry.id}`}>Inspect review</Button>
            <span className={reviewTextClass}>{entry.profileId} · Version {entry.profileVersion} · {entry.completedAt} · {entry.findings} findings</span>
          </div>)}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || list.offset === 0} onClick={() => void load(Math.max(0, list.offset - 50), list.issueOffset)}>Previous reviews</Button>
            <Button disabled={busy || list.offset + 50 >= list.total} onClick={() => void load(list.offset + 50, list.issueOffset)}>Next reviews</Button>
          </div>
          {list.issues.length ? <section aria-label="Unavailable review files">
            <h3 className="font-semibold">Unavailable review files</h3>
            <ul className="space-y-2">{list.issues.map((issue) => <li key={issue.fileName} className={reviewTextClass}>{issue.fileName} · {issue.code} · {issue.message}</li>)}</ul>
          </section> : null}
          {list.issueTotal > 50 ? <div className="flex flex-wrap gap-2">
            <Button disabled={busy || list.issueOffset === 0} onClick={() => void load(list.offset, Math.max(0, list.issueOffset - 50))}>Previous unavailable files</Button>
            <Button disabled={busy || list.issueOffset + 50 >= list.issueTotal} onClick={() => void load(list.offset, list.issueOffset + 50)}>Next unavailable files</Button>
          </div> : null}
        </> : null}
      </>}
      {report && inspection ? <article aria-label={`Saved review ${report.id}`} className="space-y-4 border-t border-[var(--border)] pt-4">
        <h3 className="font-semibold">Saved reader review · {report.analyzer.provider} · {report.analyzer.model}</h3>
        <p>Completed {report.run.completedAt} · Saved {report.savedAt} · Report revision {report.revision}</p>
        <ProfileAttribution profile={report.profile} />
        <p>{coverageCopy(report.coverage)}</p>
        <p>Subjective feedback · Historical quotations verified-at-capture · Not currently verified.</p>
        <p>{captureEvidenceSummary(report.findings)}</p>
        <p className="text-muted-foreground">These are saved citation checks, not a measure of manuscript quality or exhaustive review coverage.</p>
        {report.findings.length === 0 ? <p>No findings saved. This does not establish that the manuscript has no issues.</p> : null}
        <Button disabled={busy || !inspection} onClick={() => void copyMarkdown()}>Copy Markdown</Button>
        <details><summary className={reviewActionClass}>Inspect captured source revisions</summary>
          <ul>{report.sources.map((source) => <li key={source.sourceId} className={reviewTextClass}>
            {source.bookTitle} · {source.kind === "chapter" ? `Chapter ${source.position}: ${source.title} · Saved version ${source.version}` : `Notebook · ${source.label}`} · Captured {source.capturedAt}
          </li>)}</ul>
        </details>
        {inspection.dispositionError ? <p role="status">Saved dispositions unavailable · {inspection.dispositionError}</p> : null}
        <p className="text-muted-foreground">Local choices are unsaved until confirmed. Failed saves retain the exact draft and its inspected baseline. Inspect saved history before explicitly adopting a new baseline.</p>
        {report.findings.map((finding) => {
          const key = JSON.stringify([inspection.report.hash, finding.findingId]);
          const saved = inspection.dispositions?.record.dispositions.find((entry) => entry.findingId === finding.findingId);
          const draft: Draft = drafts.get(key) ?? { state: saved?.state ?? "open", baseline: inspection.dispositions };
          const edit = (next: Draft) => {
            setDrafts((previous) => new Map(previous).set(key, next));
            // A draft started during an unconfirmed write has no inspected current baseline.
            if (inspection.dispositionError) setBlockedDrafts((previous) => new Set(previous).add(key));
          };
          const labelCounts = new Map<string, number>();
          for (const item of finding.evidence) {
            const label = notebookEvidenceLabel(item, report.sources);
            labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
          }
          const suggestion = finding.suggestion;
          const suggestionMatches = suggestion
            ? finding.evidence
                .map((item, itemIndex) => ({ item, itemIndex }))
                .filter(({ item }) => citationKeyOf(item.citation) === suggestion.citationKey)
            : [];
          const suggestionPrimary = suggestionMatches[0];
          const suggestionCitation = suggestionPrimary?.item.citation;
          const suggestionApplies = suggestionCitation?.kind === "chapter" && suggestionCitation.identity.bookId === bookId;
          const suggestionReadOnlyReason = !suggestionPrimary
            ? suggestionRefusalMessage("citation-unavailable")
            : suggestionCitation?.kind !== "chapter"
              ? "This quotation is in the Notebook, not a chapter editor."
              : suggestionCitation.identity.bookId !== bookId
                ? "This quotation is in another reviewed book; this report is only readable in its owner book."
                : null;
          return <section key={finding.findingId} aria-label={`Saved finding ${finding.findingId}`} className="space-y-2 border-t border-[var(--border)] pt-3">
            <h4 className="font-semibold">{finding.category.replaceAll("-", " ")} · Subjective {finding.claim === "contradiction" && finding.evidenceState !== "complete" ? "question" : finding.claim}</h4>
            <p className={reviewTextClass}>{finding.interpretation}</p>
            <p>{finding.evidenceState.replaceAll("-", " ")} · {finding.invalidEvidence.length} unverified quotations withheld</p>
            {finding.invalidEvidence.length > 0 ? <details>
              <summary className={reviewActionClass}>Why quotations were withheld</summary>
              <ul className="space-y-1">{withheldReasons(finding.invalidEvidence).map(({ reason, text, count }) =>
                <li key={reason} className={reviewTextClass}>{text} · {count}</li>)}</ul>
              <p className={reviewTextClass}>Only the saved refusal reasons are shown; rejected quotation text is not retained here.</p>
            </details> : null}
            {finding.evidence.map((evidence, index) => {
              const refusalKey = JSON.stringify([inspection.report.hash, finding.findingId, index]);
              const navigationState = evidenceNavigationState(report, evidence.citation, navigationRefusals.get(refusalKey), Boolean(onNavigate), editor);
              const displayLabel = notebookEvidenceLabel(evidence, report.sources);
              const duplicateLabel = (labelCounts.get(displayLabel) ?? 0) > 1;
              const accessibleName = `Show exact passage for ${finding.findingId}, ${displayLabel}${duplicateLabel ? `, evidence ${index + 1}` : ""}`;
              const previewControl = suggestion && suggestionPrimary?.itemIndex === index && suggestionApplies;
              // biome-ignore lint/suspicious/noArrayIndexKey: The report is immutable and preserves repeated citations in captured order.
              return <div key={`${finding.findingId}-${evidence.citation.sourceId}-${index}`}>
                <blockquote className={reviewTextClass}>{evidence.citation.quote}</blockquote>
                <p className={reviewTextClass}>{displayLabel} · {navigationState.copy}</p>
                <Button
                  className={reviewActionClass}
                  aria-label={accessibleName}
                  disabled={busy || navigationBusy || navigationState.disabled}
                  onClick={() => void navigate(finding.findingId, index)}
                >Show exact passage</Button>
                {previewControl ? <div className="mt-1 space-y-1">
                  <Button
                    className={reviewActionClass}
                    aria-label={`Preview suggested replacement for ${finding.findingId}`}
                    disabled={busy || !onPreviewSuggestion}
                    onClick={() => void preview(finding.findingId, suggestion.citationKey, suggestion.replacement)}
                  >Preview suggested replacement</Button>
                  {!onPreviewSuggestion ? <p className={reviewTextClass}>Preview is unavailable on this host. Nothing was replaced.</p> : null}
                </div> : null}
              </div>;
            })}
            {finding.suggestionWithheld ? <p role="status" className={reviewTextClass}>
              Suggestion withheld · {suggestionWithheldMessage(finding.suggestionWithheld)}
            </p> : null}
            {suggestion && suggestionReadOnlyReason ? <div className="space-y-1">
              <p className="font-medium">Suggested replacement · not applicable to this editor</p>
              <pre className="whitespace-pre-wrap break-words">{suggestion.replacement}</pre>
              <p className={reviewTextClass}>{suggestionReadOnlyReason}</p>
            </div> : null}
            <p>Saved disposition: {inspection.dispositionError ? "Unavailable" : saved?.state.replaceAll("-", " ") ?? "No saved choice"} · {drafts.has(key) ? "Local draft retained" : "No local changes"}</p>
            <label className="block">Local disposition for {finding.findingId}
              <select className="field ml-2" value={draft.state} onChange={(event) => edit({ ...draft, state: dispositionStateSchema.parse(event.target.value) })}>
                {dispositionStateSchema.options.map((state) => <option key={state} value={state}>{state.replaceAll("-", " ")}</option>)}
              </select>
            </label>
            <label className="block">Local note for {finding.findingId}
              <textarea className="field mt-1 w-full" value={draft.note ?? ""} onChange={(event) => edit({ ...draft, note: event.target.value })} />
            </label>
            <Button disabled={busy || !scope || !drafts.has(key) || blockedDrafts.has(key) || !!inspection.dispositionError} onClick={() => void saveDisposition(finding.findingId, draft)}>Save disposition</Button>
            {drafts.has(key) && blockedDrafts.has(key) ? <>
              <p>Another save needs explicit baseline confirmation. Inspect the saved history below first; after an unconfirmed save, reopen this review. A previously saved note must not be submitted again unintentionally.</p>
              <Button disabled={busy || !!inspection.dispositionError} onClick={() => {
                edit({ ...draft, baseline: inspection.dispositions });
                setBlockedDrafts((previous) => { const next = new Set(previous); next.delete(key); return next; });
              }}>Use inspected history for this draft</Button>
            </> : null}
            {saved ? <details><summary className={reviewActionClass}>Inspect saved disposition history</summary>
              <ol>{saved.events.map((event) => <li key={event.sequence} className={reviewTextClass}>{event.at} · {event.to.replaceAll("-", " ")}{event.note === undefined ? "" : ` · ${event.note}`}</li>)}</ol>
            </details> : null}
          </section>;
        })}
      </article> : null}
      <section aria-label="Review recovery" className="space-y-2">
        <h3 className="font-semibold">Review recovery</h3>
        <p>Inspect exact report and disposition contents before confirming a recoverable move. Local unsaved drafts stay in this workspace.</p>
        <Button disabled={busy || !scope || !inspection || !!inspection.dispositionError} onClick={() => void recover("active")}>Move review to trash</Button>{" "}
        <Button disabled={busy || !scope} onClick={() => void recover("list")}>Inspect review trash</Button>
        {trash ? <div>
          <p>{trash.total} review trash groups</p>
          {trash.groups.map((group) => <div key={group.groupId} className={reviewTextClass}>
            <span>{group.groupId} · {group.available ? "Inspection required" : "Unavailable · Kept untouched"}</span>{" "}
            {trashIssues.has(group.groupId) ? <p>Unavailable · {trashIssues.get(group.groupId)}</p> : null}
            <Button disabled={busy || !group.available} onClick={() => void recover("inspect", group.groupId)} aria-label={`Inspect trash group ${group.groupId}`}>Inspect trash group</Button>
          </div>)}
          <Button disabled={busy || trash.offset === 0} onClick={() => void recover("list", undefined, Math.max(0, trash.offset - 50))}>Previous trash groups</Button>{" "}
          <Button disabled={busy || trash.offset + 50 >= trash.total} onClick={() => void recover("list", undefined, trash.offset + 50)}>Next trash groups</Button>
        </div> : null}
        {recovery ? <section aria-label="Inspected recovery contents" className="space-y-2">
          <h4>Review {recovery.id} · {recovery.groupId === null ? "Active files" : `Trash group ${recovery.groupId}`}</h4>
          <p>{recovery.report ? "Report included" : "Report stays active as an exact checked dependency"} · {recovery.dispositions ? "Disposition history included" : "No disposition file"}</p>
          <p>Historical quotations are verified-at-capture, not currently verified.</p>
          <RecoveryContents inspection={recovery} />
          {(["report", "dispositions", "dependencyReport"] as const).map((kind) => recovery[kind] ? <details key={kind}>
            <summary className={reviewActionClass}>Inspect exact {kind === "dependencyReport" ? "active report dependency" : kind} content</summary>
            <pre className="whitespace-pre-wrap break-words">{recovery[kind]?.rawJson}</pre>
          </details> : null)}
          <label className="block"><input type="checkbox" checked={confirmed} disabled={busy || !recoveryReady} onChange={(event) => setConfirmed(event.target.checked)} /> I inspected these exact files and confirm this {recovery.groupId === null ? "move to recoverable trash" : "free-path restore"}.</label>
          <Button disabled={busy || !scope || !confirmed || !recoveryReady} onClick={() => void recover("move")}>{recovery.groupId === null ? "Confirm move to trash" : "Confirm restore review"}</Button>
        </section> : null}
      </section>
    </div>
  </section>;
}

function RecoveryContents({ inspection }: { inspection: ReviewInspection }) {
  const report = JSON.parse((inspection.report ?? inspection.dependencyReport)?.rawJson ?? "null") as ReviewReport | null;
  const dispositions = JSON.parse(inspection.dispositions?.rawJson ?? "null") as ReviewDispositions | null;
  return <div className="space-y-2">
    {report ? <>
      <p>{report.analyzer.provider} · {report.analyzer.model} · Completed {report.run.completedAt}</p>
      <ProfileAttribution profile={report.profile} />
      {report.findings.map((finding) => <div key={finding.findingId} className={reviewTextClass}>
        <p>{finding.findingId} · Subjective {finding.category} · {finding.interpretation}</p>
        {finding.evidence.map((evidence, index) =>
          // biome-ignore lint/suspicious/noArrayIndexKey: immutable captured citation order includes duplicates
          <blockquote key={index}>{notebookEvidenceLabel(evidence, report.sources)} · {evidence.citation.quote}</blockquote>)}
      </div>)}
    </> : null}
    {dispositions ? <div>
      <p>Disposition revision {dispositions.revision} · Updated {dispositions.updatedAt}</p>
      {dispositions.dispositions.map((entry) => <section key={entry.findingId} aria-label={`Recovery history ${entry.findingId}`}>
        <h5>{entry.findingId} · {entry.state}</h5>
        <ol>{entry.events.map((event) => <li key={event.sequence} className={reviewTextClass}>{event.at} · {event.to}{event.note === undefined ? "" : ` · ${event.note}`}</li>)}</ol>
      </section>)}
    </div> : null}
  </div>;
}
