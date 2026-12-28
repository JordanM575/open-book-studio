import { useEffect, useId, useRef, useState } from "react";
import type { BookDetail } from "@ai-book-studio/core/schema";
import { validateReviewEnvelope, type CurrentSource, type ReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import { readerCurrentSources } from "@ai-book-studio/core/review/findings";
import type { ReaderReviewApi, ReaderReviewStopResult } from "@ai-book-studio/core/review/reader-api";
import { Button } from "@ai-book-studio/ui/button";
import {
  acceptPreparation, type PreparationOutcome, type ReaderReviewProps, type ReaderSourceCheck, type StartOutcome
} from "./contracts";
import { ReaderReviewPanel } from "./ReaderReviewPanel";
import { reviewActionClass } from "./ReviewDisclosure";
import type { ReviewPersistence } from "./SaveReviewControl";

const LOAD_FAILED = "The saved chapters could not be read. Close and reopen the review to try again. No provider request started.";
const BINDING_FAILED = "Saving is unavailable because this review could not be bound to the open library.";
const unavailableNavigation: ReaderReviewProps["onNavigate"] = async () => "unavailable";

export interface ReaderReviewHostProps {
  bookId: string;
  /** Injected in focused tests; the workspace uses the preload `readerReview` surface. */
  api?: ReaderReviewApi;
  /** Injected in focused tests; the workspace reads through the existing book read channel. */
  loadBook?: (bookId: string) => Promise<BookDetail>;
  /** The workspace's existing editor selection seam; absent hosts cannot navigate. */
  onNavigate?: ReaderReviewProps["onNavigate"] | undefined;
  /** The enclosing dedicated window keeps a live reader session reachable. */
  onOpenChange?: (open: boolean) => void;
  /** Injected in focused tests; the workspace uses the preload `reviewRecords` surface. */
  reviewRecords?: ReviewPersistence["api"] | undefined;
}

type Surface = "closed" | "checking" | "ready" | "unsupported" | "error";

function newViewKey(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * The author-facing entry and picker. It opens no provider path on mount or on rerender: only
 * Prepare and the provider-named Start in the leaf call the host service.
 */
export function ReaderReviewHost(props: ReaderReviewHostProps) {
  const headingId = useId();
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [surface, setSurface] = useState<Surface>("closed");
  const [detail, setDetail] = useState<BookDetail | null>(null);
  const [lens, setLens] = useState<"reader-alpha" | "reader-beta">("reader-alpha");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [viewKey, setViewKey] = useState(newViewKey);
  const opener = useRef<HTMLButtonElement>(null);
  const pendingPrepare = useRef<string | null>(null);
  const hasOpened = useRef(false);
  const [persistence, setPersistence] = useState<ReviewPersistence | undefined>(undefined);
  const [bindingPending, setBindingPending] = useState(false);
  const [bindingFailed, setBindingFailed] = useState(false);
  const [bindingAttempt, setBindingAttempt] = useState(0);
  const bindingRef = useRef<{ viewKey: string; attempt: number; promise: ReturnType<ReviewPersistence["api"]["open"]> } | null>(null);

  const api = props.api ?? (typeof window !== "undefined" ? window.studio.readerReview : undefined);
  const reviewRecords = props.reviewRecords ?? (typeof window !== "undefined" ? window.studio?.reviewRecords : undefined);
  const loadBook = props.loadBook ?? (async (bookId: string) => {
    if (typeof window === "undefined") throw new Error("No book reader");
    const result = await window.studio.books.open(bookId);
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  });
  const apiRef = useRef(api);
  const loadRef = useRef(loadBook);
  const recordsRef = useRef(reviewRecords);
  apiRef.current = api;
  loadRef.current = loadBook;
  recordsRef.current = reviewRecords;

  useEffect(() => {
    if (!open) {
      bindingRef.current = null;
      setPersistence(undefined);
      setBindingPending(false);
      setBindingFailed(false);
      return;
    }
    const client = recordsRef.current;
    if (!client) {
      bindingRef.current = null;
      setPersistence(undefined);
      setBindingPending(false);
      setBindingFailed(false);
      return;
    }
    let live = true;
    const attempt = bindingAttempt;
    const capturedView = viewKey;
    const inFlight = bindingRef.current;
    const promise = inFlight && inFlight.viewKey === capturedView && inFlight.attempt === attempt
      ? inFlight.promise
      : client.open(props.bookId, capturedView);
    bindingRef.current = { viewKey: capturedView, attempt, promise };
    setPersistence(undefined);
    setBindingPending(true);
    void promise.then((opened) => {
      if (!live || bindingRef.current?.viewKey !== capturedView || bindingRef.current?.attempt !== attempt) return;
      if (!opened.ok || opened.data.bookId !== props.bookId || opened.data.viewId !== capturedView) {
        setPersistence(undefined);
        setBindingPending(false);
        setBindingFailed(true);
        return;
      }
      setPersistence({ api: client, scope: opened.data });
      setBindingPending(false);
      setBindingFailed(false);
    }, () => {
      if (!live || bindingRef.current?.viewKey !== capturedView || bindingRef.current?.attempt !== attempt) return;
      setPersistence(undefined);
      setBindingPending(false);
      setBindingFailed(true);
    });
    return () => { live = false; };
  }, [open, props.bookId, viewKey, bindingAttempt]);

  useEffect(() => {
    if (!open) {
      if (hasOpened.current) opener.current?.focus();
      return;
    }
    hasOpened.current = true;
    let live = true;
    setSurface("checking");
    setDetail(null);
    setSelected([]);
    setLens("reader-alpha");
    setPrompt("");
    const client = apiRef.current;
    if (!client) {
      setSurface("unsupported");
      return;
    }
    void (async () => {
      try {
        const support = await client.support();
        if (!live) return;
        if (!support.ok || !support.data.supported) {
          setSurface("unsupported");
          return;
        }
        const book = await loadRef.current(props.bookId);
        if (!live) return;
        setDetail(book);
        setSurface("ready");
      } catch {
        if (live) setSurface("error");
      }
    })();
    return () => { live = false; };
  }, [open, props.bookId]);

  useEffect(() => {
    if (!open) return;
    if (surface !== "ready" && surface !== "unsupported") return;
    document.querySelector<HTMLElement>("[data-reader-review-heading]")?.focus();
  }, [open, surface]);

  const disclosureRevision = JSON.stringify([props.bookId, lens, selected, prompt]);
  useEffect(() => {
    // This effect is the explicit revision-change boundary, not a read of the string itself.
    void disclosureRevision;
    const prepareId = pendingPrepare.current;
    pendingPrepare.current = null;
    if (prepareId) void apiRef.current?.cancelPrepare({ prepareId }).catch(() => undefined);
  }, [disclosureRevision]);

  function openReview() {
    setViewKey(newViewKey());
    setOpen(true);
    props.onOpenChange?.(true);
  }

  function closeReview() {
    const prepareId = pendingPrepare.current;
    pendingPrepare.current = null;
    if (prepareId) void apiRef.current?.cancelPrepare({ prepareId }).catch(() => undefined);
    setOpen(false);
    props.onOpenChange?.(false);
    setSurface("closed");
    setDetail(null);
  }

  function retryBinding() {
    if (bindingPending) return;
    setBindingAttempt((previous) => previous + 1);
  }

  const boundPersistence = persistence && persistence.scope.bookId === props.bookId && persistence.scope.viewId === viewKey
    ? persistence : undefined;

  function toggleChapter(chapterId: string) {
    setSelected((previous) => previous.includes(chapterId)
      ? previous.filter((id) => id !== chapterId)
      : [...previous, chapterId]);
  }

  async function prepare(): Promise<PreparationOutcome> {
    const client = apiRef.current;
    if (!client || !detail) throw new Error("Reader review is unavailable");
    if (pendingPrepare.current) {
      await client.cancelPrepare({ prepareId: pendingPrepare.current });
      pendingPrepare.current = null;
    }
    const prepareId = globalThis.crypto.randomUUID();
    const chapters = selected.map((chapterId) => {
      const chapter = detail.chapters.find((candidate) => candidate.id === chapterId);
      if (!chapter) throw new Error("The selected chapter is unavailable");
      return { chapterId, ranges: [{ start: 0, end: chapter.content.length }] };
    });
    const result = await client.prepare({ prepareId, bookId: props.bookId, profileId: lens, chapters, prompt });
    if (!result.ok) throw new Error(result.error.message);
    if (result.data.kind === "blocked") {
      return { kind: "blocked", reason: result.data.reason, ...(result.data.detail ? { detail: result.data.detail } : {}) };
    }
    pendingPrepare.current = result.data.prepareId;
    const envelope = await validateReviewEnvelope(result.data.envelope);
    const prepared = acceptPreparation({
      envelope, terms: result.data.terms, connection: result.data.connection, priceFacts: result.data.priceFacts
    }, props.bookId);
    return { kind: "ready", prepared };
  }

  async function startReview(envelope: ReviewEnvelope): Promise<StartOutcome> {
    const client = apiRef.current;
    if (!client) return { kind: "blocked", reason: "unavailable" };
    const result = await client.start({ requestId: envelope.requestId, scopeDigest: envelope.scopeDigest });
    pendingPrepare.current = null;
    if (!result.ok) throw new Error(result.error.message);
    if (result.data.kind === "completed") return { kind: "completed", run: result.data.run };
    if (result.data.kind === "blocked") {
      return { kind: "blocked", reason: result.data.reason, ...(result.data.detail ? { detail: result.data.detail } : {}) };
    }
    if (result.data.kind === "failed") return { kind: "failed", reason: result.data.reason };
    return { kind: "stopped" };
  }

  async function stopReview(requestId: string | null): Promise<ReaderReviewStopResult> {
    const client = apiRef.current;
    if (!client) return "unconfirmed";
    if (requestId) {
      const result = await client.stop({ requestId });
      return result.ok ? result.data : "unconfirmed";
    }
    const prepareId = pendingPrepare.current;
    pendingPrepare.current = null;
    if (!prepareId) return "not-started";
    const result = await client.cancelPrepare({ prepareId });
    // `cancelled` and `not-found` both mean no provider request started from this view.
    return result.ok ? "not-started" : "unconfirmed";
  }

  async function checkSources(input: { envelopes: readonly ReviewEnvelope[]; signal: AbortSignal }): Promise<ReaderSourceCheck> {
    // One explicit saved-source read for the whole check. No provider request and no durable write.
    let detail: BookDetail;
    try { detail = await loadRef.current(props.bookId); } catch { return { kind: "failed" }; }
    if (input.signal.aborted) return { kind: "failed" };
    const capturedAt = new Date().toISOString();
    const byScopeDigest = new Map<string, readonly CurrentSource[]>();
    for (const envelope of input.envelopes) {
      byScopeDigest.set(envelope.scopeDigest, readerCurrentSources(envelope, detail, capturedAt));
    }
    return { kind: "checked", byScopeDigest };
  }

  const navigate = props.onNavigate ?? unavailableNavigation;
  const busy = surface === "checking";
  return <section aria-labelledby={headingId} className="glass mb-4 rounded-[var(--corner-lg)] p-4 text-(length:--text-body-size)">
    <h2 id={headingId} className="text-(length:--text-title-3-size) font-semibold">Reader review</h2>
    {!open ? <>
      <p className="mt-1 text-muted-foreground">Suggestion-only feedback from a fictional reader lens, using only the saved chapters you select. Nothing starts automatically.</p>
      <Button ref={opener} className={`${reviewActionClass} mt-3`} aria-expanded={false} aria-controls={contentId} onClick={openReview}>Open reader review</Button>
    </> : <div id={contentId} className="mt-3 space-y-4">
      {bindingFailed ? <div role="status" className="space-y-2">
        <p>{BINDING_FAILED}</p>
        <Button variant="secondary" disabled={bindingPending} onClick={retryBinding}>Retry binding</Button>
      </div> : null}
      {surface === "unsupported" ? <ReaderReviewPanel open bookId={props.bookId} viewKey={viewKey} disclosureRevision={disclosureRevision}
        {...(boundPersistence ? { persistence: boundPersistence } : {})}
        supported={false} prepareDisabled onPrepare={prepare} onStart={(input) => startReview(input.envelope)}
        onStop={(input) => stopReview(input.requestId)} onNavigate={navigate} onCheckSources={checkSources} onClose={closeReview} /> : null}
      {surface === "error" ? <p role="status" className="text-muted-foreground">{LOAD_FAILED}</p> : null}
      {surface === "checking" ? <p className="text-muted-foreground">Reading the saved chapter list…</p> : null}
      {surface === "checking" || surface === "error" ? <Button variant="ghost" className={reviewActionClass} onClick={closeReview}>Close review</Button> : null}
      {surface === "ready" && detail ? <>
        <fieldset className="space-y-2">
          <legend className="font-semibold">Reader lens</legend>
          <label className="flex gap-2"><input type="radio" name="reader-lens" value="reader-alpha" checked={lens === "reader-alpha"} onChange={() => setLens("reader-alpha")} />
            <span>Alpha reader · structure, motivation and clarity</span></label>
          <label className="flex gap-2"><input type="radio" name="reader-lens" value="reader-beta" checked={lens === "reader-beta"} onChange={() => setLens("reader-beta")} />
            <span>Beta reader · reading experience, pacing and confusion</span></label>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="font-semibold">Saved chapters</legend>
          {detail.chapters.map((chapter) => <label key={chapter.id} className="flex gap-2">
            <input type="checkbox" checked={selected.includes(chapter.id)} onChange={() => toggleChapter(chapter.id)} />
            <span>Chapter {chapter.order}: {chapter.title} <span className="text-muted-foreground">Saved version {chapter.version} · {chapter.wordCount.toLocaleString("en-US")} words</span></span>
          </label>)}
          {detail.chapterReadIssues.map((issue) => <p key={issue.fileName} className="text-muted-foreground">Unavailable · {issue.fileName} · This file could not be read. It is not included.</p>)}
        </fieldset>
        <label className="block">
          <span className="font-semibold">Review request (optional)</span>
          <textarea className="field mt-1 w-full" rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
          <span className="block text-muted-foreground">This text is sent with the selected chapters. It cannot change the selected scope or tools.</span>
        </label>
        <ReaderReviewPanel open bookId={props.bookId} viewKey={viewKey} disclosureRevision={disclosureRevision}
          {...(boundPersistence ? { persistence: boundPersistence } : {})}
          supported={!busy} prepareDisabled={busy || selected.length === 0}
          onPrepare={prepare} onStart={(input) => startReview(input.envelope)} onStop={(input) => stopReview(input.requestId)}
          onNavigate={navigate} onCheckSources={checkSources} onClose={closeReview} />
      </> : null}
    </div>}
  </section>;
}
