/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { ReviewRecordApi, ReviewRecordResult, SavedReviewList } from "@ai-book-studio/core/library/review-record-api";
import { toLibraryFilePath } from "@ai-book-studio/core/library/path";
import { citationKeyOf } from "@ai-book-studio/core/review/citation-key";
import { buildReviewEnvelope } from "@ai-book-studio/core/review/envelope";
import { buildReaderRun } from "@ai-book-studio/core/review/findings";
import { captureBibleSource } from "@ai-book-studio/core/review/sources";
import type { BrowserLibraries } from "../../web/src/runtime/browser-libraries";
import { makeBook, readerRun, savedChapterReviewRun } from "../../../packages/core/tests/review/record-fixtures";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let SavedReviewsPanel!: typeof import("@ai-book-studio/app/components/saved-review/SavedReviewsPanel").SavedReviewsPanel;
let ReaderReviewResults!: typeof import("@ai-book-studio/app/components/reader-review/ReaderReviewResults").ReaderReviewResults;
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;
let createBrowserStudioApi!: typeof import("../../web/src/runtime/browser-api").createBrowserStudioApi;
beforeAll(async () => {
  testing = await mountDom();
  ({ SavedReviewsPanel } = await import("@ai-book-studio/app/components/saved-review/SavedReviewsPanel"));
  ({ ReaderReviewResults } = await import("@ai-book-studio/app/components/reader-review/ReaderReviewResults"));
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
  ({ createBrowserStudioApi } = await import("../../web/src/runtime/browser-api"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);
const page = () => testing.within(document.body);
const click = (name: string) => testing.fireEvent.click(page().getByRole("button", { name }));
function value<T>(result: ReviewRecordResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}
function required<T>(item: T | null | undefined): T {
  if (item == null) throw new Error("Missing synthetic fixture value");
  return item;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
async function fixture() {
  const result = await makeBook();
  const studio = createBrowserStudioApi({ require: () => result.library } as BrowserLibraries);
  const api = required(studio.reviewRecords);
  const scope = value(await api.open(result.book.id, crypto.randomUUID()));
  const run = await readerRun(result.book.id);
  return { ...result, studio, api, scope, run };
}
async function openSavedWindow() {
  testing.fireEvent.click(await page().findByRole("button", { name: "Book tools" }));
  const more = await page().findByRole("dialog", { name: "More" });
  testing.fireEvent.click(testing.within(more).getByRole("button", { name: "Saved reviews" }));
  return page().findByRole("dialog", { name: "Saved reviews" });
}

async function openReview(id: string) {
  click("Saved reviews");
  testing.fireEvent.click(await page().findByRole("button", { name: `Inspect review ${id}` }));
  await page().findByText(/Review opened · Quotations/);
}
async function reopenSavedReviews() {
  click("Saved reviews");
  click("Saved reviews");
  await page().findByText(/Saved review list loaded/);
}

describe("saved reviews mounted over the real browser adapter and Library", () => {
  test("explicit result save/repeat/reopen, persisted disposition, confirmed recovery and unchanged manuscript", async () => {
    const { api, scope, run, book, library, port } = await fixture();
    const chapter = await library.createChapter(book.id, { title: "Synthetic manuscript", content: "Keep these synthetic words." });
    const path = toLibraryFilePath(["books", book.id, "chapters", chapter.path]);
    const before = required(await port.readFile(path)).sha256;
    const result = testing.render(<ReaderReviewResults runs={[run]} currentSources={[]} editor={undefined}
      navigationBusy={false} navigationRefusals={new Map()} onNavigate={() => { throw new Error("No navigation"); }} persistence={{ api, scope }} />);
    expect(value(await api.list(scope)).total).toBe(0);
    click("Save review");
    await page().findByText(/Review saved · Historical quotations/);
    click("Save review");
    await page().findByText(/Review already saved · Exact existing report confirmed/);
    result.unmount();
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-browser" api={api} />);
    await openReview(run.runId);
    expect(page().getByText("Saved reader review · Synthetic provider · synthetic/model")).toBeTruthy();
    expect(page().getByText(/Not currently verified/)).toBeTruthy();
    expect(page().getByText("Selected 😀 exact.")).toBeTruthy();
    const note = page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement;
    const disposition = page().getByRole("combobox", { name: "Local disposition for finding-1" }) as HTMLSelectElement;
    testing.fireEvent.change(note, { target: { value: "Exact local note  \n" } });
    testing.fireEvent.change(disposition, { target: { value: "ignored" } });
    click("Save disposition");
    await page().findByText(/Disposition saved · Exact history/);
    expect(disposition.value).toBe("ignored");
    const saved = required(value(await api.readDispositions(scope, run.runId, required(value(await api.list(scope)).reports[0]).hash)));
    expect(saved.record.dispositions[0]?.events[0]?.note).toBe("Exact local note  \n");
    testing.fireEvent.change(note, { target: { value: "Unsaved draft survives recovery  \n" } });
    await reopenSavedReviews();
    expect((page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement).value).toBe("Unsaved draft survives recovery  \n");
    click("Move review to trash");
    await page().findByText(/Exact recovery contents inspected/);
    expect(value(await api.list(scope)).total).toBe(1);
    testing.fireEvent.click(page().getByRole("checkbox"));
    click("Confirm move to trash");
    await page().findByText(/Review moved to recoverable trash/);
    expect(value(await api.list(scope)).total).toBe(0);
    click("Inspect review trash");
    const groups = value(await api.listTrash(scope));
    testing.fireEvent.click(await page().findByRole("button", { name: `Inspect trash group ${required(groups.groups[0]).groupId}` }));
    await page().findByText(/Exact recovery contents inspected/);
    testing.fireEvent.click(page().getByRole("checkbox"));
    click("Confirm restore review");
    await page().findByText(/Review restored · Exact inspected/);
    expect(value(await api.readDispositions(scope, run.runId, saved.record.report.hash))?.rawJson).toBe(saved.rawJson);
    expect((page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement).value).toBe("Unsaved draft survives recovery  \n");
    expect((await port.readFile(path))?.sha256).toBe(before);
  });

  test("reopening after a new save reloads the visible page without a Refresh or write", async () => {
    const { api, scope, run, book } = await fixture();
    value(await api.save(scope, run));
    let writes = 0;
    const observed: ReviewRecordApi = { ...api,
      save: async (...args) => { writes++; return api.save(...args); },
      saveDisposition: async (input) => { writes++; return api.saveDisposition(input); },
      moveGroup: async (...args) => { writes++; return api.moveGroup(...args); }
    };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={observed} />);
    await openReview(run.runId);
    expect(page().getByText(/1 saved reviews/)).toBeTruthy();
    click("Saved reviews");
    const second = await readerRun(book.id, "run_00000002");
    value(await api.save(scope, second));
    click("Saved reviews");
    await page().findByText(/Saved review list loaded/);
    expect(page().getByText(/2 saved reviews/)).toBeTruthy();
    expect(page().getByRole("button", { name: `Inspect review ${second.runId}` })).toBeTruthy();
    expect(writes).toBe(0);
  });

  test("real Workspace exposes Saved reviews and inspection through browser storage", async () => {
    const { api, scope, run, book, studio } = await fixture();
    value(await api.save(scope, run));
    Object.assign(window, { studio });
    const errors: unknown[] = [];
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={(error) => errors.push(error)} onSchemaRefusal={() => {}} />);
    await openSavedWindow();
    await page().findByRole("button", { name: "Saved reviews" });
    await openReview(run.runId);
    expect(page().getByRole("article", { name: `Saved review ${run.runId}` })).toBeTruthy();
    expect(page().getByText(/Structured reader generation is not connected/)).toBeTruthy();
    expect(errors).toEqual([]);
  });

  test("a pending or failed reader session cannot vanish with its dedicated window", async () => {
    const { book, library, studio } = await fixture();
    await library.createChapter(book.id, { title: "Synthetic writing", content: "Keep these words." });
    const reader = required(studio.readerReview);
    const pending = deferred<Awaited<ReturnType<typeof reader.support>>>();
    const unsupported = { ok: true as const, data: { supported: false, reason: "unsupported-host" as const } };
    let supportCalls = 0;
    let prepareCalls = 0;
    let startCalls = 0;
    const observed: typeof reader = {
      ...reader,
      support: async () => {
        supportCalls++;
        if (supportCalls === 1) return pending.promise;
        throw new Error("Synthetic support refusal");
      },
      prepare: async (...args) => { prepareCalls++; return reader.prepare(...args); },
      start: async (...args) => { startCalls++; return reader.start(...args); }
    };
    Object.assign(window, { studio: { ...studio, readerReview: observed } });
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={() => {}} onSchemaRefusal={() => {}} />);
    await page().findByTestId("manuscript-text");
    const launcher = page().getByRole("button", { name: "Book tools" });
    const openReaderWindow = async () => {
      launcher.focus();
      testing.fireEvent.click(launcher);
      const more = await page().findByRole("dialog", { name: "More" });
      testing.fireEvent.click(testing.within(more).getByRole("button", { name: "Reader review" }));
      return page().findByRole("dialog", { name: "Reader review" });
    };
    const closeReaderWindow = async (window: HTMLElement) => {
      const actions = testing.within(window);
      testing.fireEvent.click(await actions.findByRole("button", { name: "Close review" }));
      await testing.waitFor(() => expect(document.activeElement === actions.getByRole("button", { name: "Open reader review" })).toBe(true));
      const close = actions.getByRole("button", { name: "Close" });
      expect(close.hasAttribute("disabled")).toBe(false);
      testing.fireEvent.click(close);
      await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Reader review" })).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
    };
    try {
      const first = await openReaderWindow();
      const actions = testing.within(first);
      testing.fireEvent.click(actions.getByRole("button", { name: "Open reader review" }));
      await actions.findByText("Reading the saved chapter list…");
      expect(actions.getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
      testing.fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape", code: "Escape" });
      expect(page().getByRole("dialog", { name: "Reader review" }) === first).toBe(true);
      await closeReaderWindow(first);
      await testing.act(async () => { pending.resolve(unsupported); await pending.promise; });
      expect(page().queryByRole("dialog", { name: "Reader review" })).toBeNull();
      expect(document.activeElement === launcher).toBe(true);

      const second = await openReaderWindow();
      testing.fireEvent.click(testing.within(second).getByRole("button", { name: "Open reader review" }));
      await testing.within(second).findByText(/The saved chapters could not be read/);
      expect(testing.within(second).getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
      await closeReaderWindow(second);
      expect(supportCalls).toBe(2);
      expect(prepareCalls).toBe(0);
      expect(startCalls).toBe(0);
    } finally {
      await testing.act(async () => { pending.resolve(unsupported); await pending.promise; });
    }
  });

  test("a pending saved-review list can close and its late result cannot reopen the window or steal focus", async () => {
    const { api, scope, run, book, studio } = await fixture();
    value(await api.save(scope, run));
    const pending = deferred<void>();
    let listCalls = 0;
    const operations: Promise<unknown>[] = [];
    const observed: ReviewRecordApi = { ...api, list: (...args) => {
      const operation = (async () => {
        listCalls++;
        const result = await api.list(...args);
        if (listCalls === 1) await pending.promise;
        return result;
      })();
      operations.push(operation);
      return operation;
    } };
    Object.assign(window, { studio: { ...studio, reviewRecords: observed } });
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={() => {}} onSchemaRefusal={() => {}} />);
    const launcher = await page().findByRole("button", { name: "Book tools" });
    try {
      const first = await openSavedWindow();
      testing.fireEvent.click(testing.within(first).getByRole("button", { name: "Saved reviews" }));
      await testing.waitFor(() => expect(listCalls).toBe(1));
      const close = testing.within(first).getByRole("button", { name: "Close" });
      expect(close.hasAttribute("disabled")).toBe(false);
      testing.fireEvent.click(close);
      await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
      await testing.act(async () => { pending.resolve(undefined); await Promise.allSettled(operations); });
      expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull();
      expect(document.activeElement === launcher).toBe(true);
      expect(page().queryByRole("button", { name: `Inspect review ${run.runId}` })).toBeNull();

      const second = await openSavedWindow();
      expect(testing.within(second).getByText(/A pending review read was retired/)).toBeTruthy();
      expect(testing.within(second).queryByRole("button", { name: `Inspect review ${run.runId}` })).toBeNull();
      expect(listCalls).toBe(1);
      testing.fireEvent.click(testing.within(second).getByRole("button", { name: "Refresh saved reviews" }));
      await testing.within(second).findByRole("button", { name: `Inspect review ${run.runId}` });
      expect(listCalls).toBe(2);
    } finally {
      await testing.act(async () => { pending.resolve(undefined); await Promise.allSettled(operations); });
    }
  });

  test("closing the Saved reviews window preserves an already-submitted disposition receipt", async () => {
    const { api, scope, run, book, studio } = await fixture();
    const report = value(await api.save(scope, run));
    const pending = deferred<void>();
    let writes = 0;
    let written = false;
    const operations: Promise<unknown>[] = [];
    const observed: ReviewRecordApi = { ...api, saveDisposition: (input) => {
      const operation = (async () => {
        writes++;
        const result = await api.saveDisposition(input);
        written = result.ok;
        await pending.promise;
        return result;
      })();
      operations.push(operation);
      return operation;
    } };
    Object.assign(window, { studio: { ...studio, reviewRecords: observed } });
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={() => {}} onSchemaRefusal={() => {}} />);
    const launcher = await page().findByRole("button", { name: "Book tools" });
    try {
      const first = await openSavedWindow();
      await openReview(run.runId);
      const note = testing.within(first).getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement;
      testing.fireEvent.change(note, { target: { value: "Retained disposition note." } });
      testing.fireEvent.change(testing.within(first).getByRole("combobox", { name: "Local disposition for finding-1" }), { target: { value: "ignored" } });
      testing.fireEvent.click(testing.within(first).getByRole("button", { name: "Save disposition" }));
      await testing.waitFor(() => expect(written).toBe(true));
      const close = testing.within(first).getByRole("button", { name: "Close" });
      expect(close.hasAttribute("disabled")).toBe(false);
      testing.fireEvent.click(close);
      await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
      await testing.act(async () => { pending.resolve(undefined); await Promise.allSettled(operations); });
      expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull();
      expect(document.activeElement === launcher).toBe(true);

      const second = await openSavedWindow();
      await testing.within(second).findByText(/Disposition saved · Exact history/);
      expect((testing.within(second).getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement).value).toBe("");
      const saved = required(value(await api.readDispositions(scope, run.runId, report.report.hash)));
      expect(saved.record.dispositions[0]?.events[0]?.note).toBe("Retained disposition note.");
      expect(writes).toBe(1);
    } finally {
      await testing.act(async () => { pending.resolve(undefined); await Promise.allSettled(operations); });
    }
  });

  test("saved evidence reasons and empty findings remain visible without granting citation authority or writing", async () => {
    const { api, scope, book, library, port } = await fixture();
    const { run, chapter, citation } = await savedChapterReviewRun(library, book.id);
    const attribution = { readerId: run.envelope.profile?.id, readerVersion: run.envelope.profile?.version, runId: run.runId };
    const mixed = await buildReaderRun({ envelope: run.envelope, runId: run.runId, startedAt: run.startedAt, completedAt: run.completedAt,
      output: JSON.stringify({ ...attribution, findings: [
        { ...attribution, findingId: "complete", category: "clarity", claim: "observation",
          interpretation: "Synthetic complete evidence.", evidence: [citation] },
        { ...attribution, findingId: "incomplete", category: "clarity", claim: "observation",
          interpretation: "Synthetic mixed evidence.", evidence: [citation,
            { unknown: "REJECTED_RAW_CITATION_SENTINEL" },
            { ...citation, sourceId: "unselected-source" },
            { ...citation, identity: { ...citation.identity, version: citation.identity.version + 1 } },
            { ...citation, start: 0, end: 1, quote: "A" },
            { ...citation, quote: "REJECTED_RAW_CITATION_SENTINEL" }] },
        { ...attribution, findingId: "insufficient", category: "continuity", claim: "contradiction",
          interpretation: "Synthetic contradiction needs another passage.", evidence: [citation] }
      ] }) });
    expect(mixed.findings.map(finding => finding.evidenceState)).toEqual(["complete", "incomplete-evidence", "insufficient-evidence"]);
    expect(required(mixed.findings[1]).invalidEvidence.map(item => item.reason)).toEqual(["shape", "source", "revision", "range", "quote"]);
    const saved = value(await api.save(scope, mixed));
    const emptyBase = await readerRun(book.id, "run_00000002");
    const empty = await buildReaderRun({ envelope: emptyBase.envelope, runId: emptyBase.runId, startedAt: emptyBase.startedAt, completedAt: emptyBase.completedAt,
      output: JSON.stringify({ runId: emptyBase.runId, readerId: emptyBase.envelope.profile?.id, readerVersion: emptyBase.envelope.profile?.version, findings: [] }) });
    const emptySaved = value(await api.save(scope, empty));
    const originalReport = value(await api.read(scope, mixed.runId, saved.report.hash));
    const originalEmpty = value(await api.read(scope, empty.runId, emptySaved.report.hash));
    const path = toLibraryFilePath(["books", book.id, "chapters", chapter.path]);
    const before = required(await port.readFile(path)).sha256;
    let writes = 0, navigation = 0;
    const observed: ReviewRecordApi = { ...api,
      save: async (...args) => { writes++; return api.save(...args); },
      saveDisposition: async (input) => { writes++; return api.saveDisposition(input); },
      moveGroup: async (...args) => { writes++; return api.moveGroup(...args); }
    };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-evidence-summary" api={observed}
      onNavigate={async () => { navigation++; return "stale"; }} />);
    await openReview(mixed.runId);
    const article = page().getByRole("article", { name: `Saved review ${mixed.runId}` });
    const within = testing.within(article);
    expect(within.getByText("Captured evidence: 1 complete · 1 incomplete · 1 insufficient findings · 3 retained citations · 5 withheld citations")).toBeTruthy();
    expect(within.getByText(/not a measure of manuscript quality or exhaustive review coverage/)).toBeTruthy();
    const mixedCard = testing.within(within.getByRole("region", { name: "Saved finding incomplete" }));
    const disclosure = mixedCard.getByText("Why quotations were withheld").closest("details");
    expect(disclosure).toBeTruthy();
    expect(disclosure?.hasAttribute("open")).toBe(false);
    for (const reason of ["Citation format could not be verified", "Citation source did not match the captured selection",
      "Citation revision did not match the captured source", "Citation span was outside the captured range or invalid",
      "Quotation did not match the captured text"]) expect(mixedCard.getByText(reason + " · 1")).toBeTruthy();
    expect(article.textContent).not.toContain("REJECTED_RAW_CITATION_SENTINEL");
    expect(originalReport.rawJson).not.toContain("REJECTED_RAW_CITATION_SENTINEL");
    expect(within.getAllByRole("button", { name: /^Show exact passage for / })).toHaveLength(3);
    expect(within.getByRole("region", { name: "Saved finding insufficient" }).textContent).toContain("Subjective question");
    expect(navigation).toBe(0);
    testing.fireEvent.click(page().getByRole("button", { name: `Inspect review ${empty.runId}` }));
    await testing.waitFor(() => expect(page().getByRole("article", { name: `Saved review ${empty.runId}` })).toBeTruthy());
    expect(page().getByText("No findings saved. This does not establish that the manuscript has no issues.")).toBeTruthy();
    expect(page().queryByRole("button", { name: /^Show exact passage for / })).toBeNull();
    expect(writes).toBe(0);
    expect(navigation).toBe(0);
    expect(value(await api.read(scope, mixed.runId, saved.report.hash)).rawJson).toBe(originalReport.rawJson);
    expect(value(await api.read(scope, empty.runId, emptySaved.report.hash)).rawJson).toBe(originalEmpty.rawJson);
    expect((await port.readFile(path))?.sha256).toBe(before);
  });

  test("saved review offers one exact-passage control, coverage and a session refusal", async () => {
    const { api, scope, book, library } = await fixture();
    const { run } = await savedChapterReviewRun(library, book.id);
    value(await api.save(scope, run));
    const calls: { findingId: string; evidenceIndex: number }[] = [];
    let writes = 0;
    const observed: ReviewRecordApi = { ...api,
      save: async (...args) => { writes++; return api.save(...args); },
      saveDisposition: async (input) => { writes++; return api.saveDisposition(input); }
    };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-navigation" api={observed}
      onNavigate={async ({ report, findingId, evidenceIndex }) => {
        calls.push({ findingId, evidenceIndex });
        expect(report.record.owner.bookId).toBe(book.id);
        return "stale";
      }} />);
    await openReview(run.runId);
    expect(page().getByText(/Coverage: 1 book · 1 source · 1 selected range/)).toBeTruthy();
    testing.fireEvent.click(page().getByRole("button", { name: /Show exact passage for finding-1/ }));
    await page().findByText(/The passage is stale or the editor is not ready/);
    expect((page().getByRole("button", { name: /Show exact passage for finding-1/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(page().getByText("Selected 😀 exact.")).toBeTruthy();
    testing.fireEvent.click(page().getByRole("button", { name: /Show exact passage for finding-1/ }));
    expect(calls).toEqual([{ findingId: "finding-1", evidenceIndex: 0 }]);
    expect(writes).toBe(0);
  });

  test("collapse retires an in-flight saved-review navigation", async () => {
    const { api, scope, book, library } = await fixture();
    const { run } = await savedChapterReviewRun(library, book.id);
    value(await api.save(scope, run));
    const pending = deferred<"selected" | "stale" | "unavailable">();
    let calls = 0;
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-navigation-abort" api={api}
      onNavigate={async () => { calls++; return pending.promise; }} />);
    await openReview(run.runId);
    testing.fireEvent.click(page().getByRole("button", { name: /Show exact passage for finding-1/ }));
    await testing.waitFor(() => expect(calls).toBe(1));
    click("Saved reviews");
    await testing.act(async () => pending.resolve("selected"));
    expect(page().queryByText(/Exact passage selected · This one quotation/)).toBeNull();
    expect(calls).toBe(1);
  });

  test("real Workspace selects the exact retained saved-review span without writing", async () => {
    const { api, scope, book, library, studio } = await fixture();
    const { run, citation } = await savedChapterReviewRun(library, book.id);
    value(await api.save(scope, run));
    let opens = 0;
    const openBook = studio.books.open.bind(studio);
    studio.books.open = async (...args) => { opens++; return openBook(...args); };
    Object.assign(window, { studio });
    const errors: unknown[] = [];
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={(error) => errors.push(error)} onSchemaRefusal={() => {}} />);
    await openSavedWindow();
    await page().findByRole("button", { name: "Saved reviews" });
    await openReview(run.runId);
    expect(page().getByText(/Coverage: 1 book · 1 source · 1 selected range/)).toBeTruthy();
    const before = await studio.books.open(book.id);
    if (!before.ok) throw new Error(JSON.stringify(before.error));
    const opensAtClick = opens;
    testing.fireEvent.click(page().getByRole("button", { name: /Show exact passage for finding-1/ }));
    await testing.waitFor(() => {
      const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
      expect(textarea.selectionStart).toBe(citation.start);
      expect(textarea.selectionEnd).toBe(citation.end);
    }, { timeout: 3000 });
    await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Saved reviews" }) === null).toBe(true));
    await testing.waitFor(() => expect(document.activeElement === page().getByTestId("manuscript-text")).toBe(true));
    expect(opens - opensAtClick).toBe(1);
    await openSavedWindow();
    await page().findByText(/Exact passage selected · This one quotation was rechecked/);
    const after = await studio.books.open(book.id);
    if (!after.ok) throw new Error(JSON.stringify(after.error));
    expect(after.data.chapters.find((chapter) => chapter.id === citation.identity.chapterId)?.hash)
      .toBe(citation.identity.hash);
    expect(value(await api.list(scope)).total).toBe(1);
    expect(errors).toEqual([]);
  });

  test("a later inspection disables the previous report's exact-passage control while it reads", async () => {
    const { api, scope, book, library } = await fixture();
    const first = await savedChapterReviewRun(library, book.id);
    const second = await savedChapterReviewRun(library, book.id, "run_00000002");
    value(await api.save(scope, first.run));
    const secondSaved = value(await api.save(scope, second.run));
    const pendingRead = deferred<Awaited<ReturnType<ReviewRecordApi["read"]>>>();
    let reads = 0;
    let navigations = 0;
    const observed: ReviewRecordApi = { ...api, read: async (...args) => {
      reads++;
      return reads === 1 ? api.read(...args) : pendingRead.promise;
    } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-inspection-busy" api={observed}
      onNavigate={async () => { navigations++; return "selected"; }} />);
    await openReview(first.run.runId);
    testing.fireEvent.click(page().getByRole("button", { name: `Inspect review ${second.run.runId}` }));
    await testing.waitFor(() => expect(reads).toBe(2));
    const previousControl = page().getByRole("button", { name: /Show exact passage for finding-1/ }) as HTMLButtonElement;
    expect(previousControl.disabled).toBe(true);
    testing.fireEvent.click(previousControl);
    expect(navigations).toBe(0);
    await testing.act(async () => pendingRead.resolve(await api.read(scope, second.run.runId, secondSaved.report.hash)));
    await page().findByText(/Review opened · Quotations/);
    expect(navigations).toBe(0);
  });

  test("real Workspace refuses a dirty editor as stale with no read, selection or chapter change", async () => {
    const { api, scope, book, library, studio } = await fixture();
    const { run, citation } = await savedChapterReviewRun(library, book.id);
    value(await api.save(scope, run));
    let opens = 0;
    const openBook = studio.books.open.bind(studio);
    studio.books.open = async (...args) => { opens++; return openBook(...args); };
    Object.assign(window, { studio });
    const errors: unknown[] = [];
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={(error) => errors.push(error)} onSchemaRefusal={() => {}} />);
    await openSavedWindow();
    await page().findByRole("button", { name: "Saved reviews" });
    await openReview(run.runId);
    const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
    // Synthetic adversarial editor change, not ordinary interaction through a modal backdrop.
    testing.fireEvent.change(textarea, { target: { value: "Dirty words before the passage read.\n" } });
    textarea.selectionStart = 3;
    textarea.selectionEnd = 7;
    const selectionBefore = [textarea.selectionStart, textarea.selectionEnd];
    const opensAtClick = opens;
    testing.fireEvent.click(page().getByRole("button", { name: /Show exact passage for finding-1/ }));
    await page().findByText(/The passage is stale or the editor is not ready/);
    expect(opens - opensAtClick).toBe(0);
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual(selectionBefore);
    expect(textarea.value).toBe("Dirty words before the passage read.\n");
    const after = await openBook(book.id);
    if (!after.ok) throw new Error(JSON.stringify(after.error));
    expect(after.data.chapters.find((chapter) => chapter.id === citation.identity.chapterId)?.hash)
      .toBe(citation.identity.hash);
    expect(errors).toEqual([]);
  });

  test("typing during the real Workspace saved-review read settles stale, not unavailable", async () => {
    const { api, scope, book, library, studio } = await fixture();
    const { run, citation } = await savedChapterReviewRun(library, book.id);
    value(await api.save(scope, run));
    Object.assign(window, { studio });
    const errors: unknown[] = [];
    testing.render(<WorkspaceView bookId={book.id} libraryRoot="synthetic-browser" theme={{ choice: "light", set: () => {}, cycle: () => {} }}
      onBack={() => {}} onNotice={(error) => errors.push(error)} onSchemaRefusal={() => {}} />);
    await openSavedWindow();
    await page().findByRole("button", { name: "Saved reviews" });
    await openReview(run.runId);
    const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
    const openBook = studio.books.open.bind(studio);
    const seeded = await openBook(book.id);
    if (!seeded.ok) throw new Error(JSON.stringify(seeded.error));
    const reading = deferred<typeof seeded>();
    let deferNext = false;
    studio.books.open = async (...args) => {
      if (deferNext) { deferNext = false; return reading.promise; }
      return openBook(...args);
    };
    deferNext = true;
    testing.fireEvent.click(page().getByRole("button", { name: /Show exact passage for finding-1/ }));
    await testing.waitFor(() => expect(deferNext).toBe(false));
    // Synthetic adversarial editor change while the checked read is in flight.
    testing.fireEvent.change(textarea, { target: { value: "Edited while the passage read was in flight.\n" } });
    await testing.act(async () => reading.resolve(seeded));
    await page().findByText(/The passage is stale or the editor is not ready/);
    expect(page().queryByText(/The passage is unavailable/)).toBeNull();
    expect(textarea.value).toBe("Edited while the passage read was in flight.\n");
    const after = await openBook(book.id);
    if (!after.ok) throw new Error(JSON.stringify(after.error));
    expect(after.data.chapters.find((chapter) => chapter.id === citation.identity.chapterId)?.hash)
      .toBe(citation.identity.hash);
    expect(errors).toEqual([]);
  });

  test("canonical legacy Notebook evidence remains validated and byte-identical while the visible label changes", async () => {
    const { api, scope, run, book, library, port } = await fixture();
    const exactOutline = "The author's Story Bible phrase remains exactly as written.";
    const changed = await library.editBook(book.id, { outline: { from: book.outline, to: exactOutline } });
    expect(changed.book.outline).toBe(exactOutline);
    const bookFile = required(await port.readFile(toLibraryFilePath(["books", book.id, "book.json"])));
    const source = await captureBibleSource({
      sourceId: "notebook-source", bookId: book.id, bookTitle: book.title,
      field: { section: "outline" }, label: "Selected outline", containingFileHash: bookFile.sha256,
      capturedAt: run.envelope.capturedAt, text: changed.book.outline
    });
    const { scopeDigest: _oldScope, ...content } = run.envelope;
    const envelope = await buildReviewEnvelope({
      ...content, books: content.books.map((item) => ({ ...item, title: book.title })), sources: [source]
    });
    const profile = required(envelope.profile);
    const citation = { kind: "story-bible" as const, sourceId: source.sourceId, bookId: source.bookId,
      field: source.field, valueDigest: source.valueDigest, containingFileHash: source.containingFileHash,
      start: 0, end: source.text.length, quote: source.text };
    const historicalRun = await buildReaderRun({
      runId: run.runId, startedAt: run.startedAt, completedAt: run.completedAt, envelope,
      output: JSON.stringify({ runId: run.runId, readerId: profile.id, readerVersion: profile.version,
        findings: [{ findingId: "finding-1", category: "clarity", readerId: profile.id, readerVersion: profile.version,
          runId: run.runId, interpretation: "Synthetic observation.", claim: "observation", evidence: [citation] }] })
    });
    const canonical = `${book.title} · Story Bible · Selected outline · captured ${source.capturedAt}`;
    const visible = `${book.title} · Notebook · Selected outline · captured ${source.capturedAt}`;
    expect(required(required(historicalRun.findings[0]).evidence[0]).label).toBe(canonical);
    const saved = value(await api.save(scope, historicalRun));
    const loaded = value(await api.read(scope, historicalRun.runId, saved.report.hash));
    expect(required(required(loaded.record.findings[0]).evidence[0]).label).toBe(canonical);
    expect(loaded.rawJson).toContain(canonical);

    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-notebook-alias" api={api} />);
    await openReview(historicalRun.runId);
    expect(page().getByText(exactOutline)).toBeTruthy();
    expect(page().getByRole("button", { name: `Show exact passage for finding-1, ${visible}` })).toHaveProperty("disabled", true);
    expect(page().queryByRole("button", { name: `Show exact passage for finding-1, ${canonical}` })).toBeNull();
    const reopened = value(await api.read(scope, historicalRun.runId, saved.report.hash));
    expect(reopened.rawJson).toBe(loaded.rawJson);
    expect(reopened.record.findings).toEqual(loaded.record.findings);
    expect((await port.readFile(toLibraryFilePath(["books", book.id, "book.json"])))?.sha256).toBe(bookFile.sha256);
  });

  test("a stubbed report keeps Story Bible and cross-book quotations readable and non-navigable", async () => {
    const { api, scope, run, book } = await fixture();
    const saved = value(await api.save(scope, run));
    const loaded = value(await api.read(scope, run.runId, saved.report.hash));
    const finding = required(loaded.record.findings[0]);
    const base = required(finding.evidence[0]).citation;
    const evidence = [
      { label: "Repeated quotation label", citation: { kind: "story-bible" as const, sourceId: base.sourceId,
        bookId: book.id, field: { section: "outline" as const }, valueDigest: "b".repeat(64),
        containingFileHash: "c".repeat(64), start: 0, end: 5, quote: "Quote" } },
      { label: "Repeated quotation label", citation: { kind: "chapter" as const, sourceId: base.sourceId,
        identity: { bookId: "book_other001", chapterId: "ch_other00001", version: 1, hash: "d".repeat(64) },
        start: 0, end: 5, quote: "Quote" } }
    ];
    const report = { ...loaded, record: { ...loaded.record, findings: [{ ...finding, evidence }] } };
    let navigations = 0;
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-disabled-copy"
      api={{ ...api, read: async () => ({ ok: true, data: report }) }}
      onNavigate={async () => { navigations++; return "selected"; }} />);
    await openReview(run.runId);
    expect(page().getByText(/Notebook quotation · No editor navigation in this view/)).toBeTruthy();
    expect(page().getByText(/Quotation in another book of this review · No cross-book navigation in this view/)).toBeTruthy();
    expect(page().getAllByText("Quote")).toHaveLength(2);
    const bibleControl = page().getByRole("button", { name: "Show exact passage for finding-1, Repeated quotation label, evidence 1" }) as HTMLButtonElement;
    const crossBookControl = page().getByRole("button", { name: "Show exact passage for finding-1, Repeated quotation label, evidence 2" }) as HTMLButtonElement;
    expect(bibleControl.disabled).toBe(true);
    expect(crossBookControl.disabled).toBe(true);
    testing.fireEvent.click(bibleControl);
    testing.fireEvent.click(crossBookControl);
    expect(navigations).toBe(0);
  });

  test("uncertain publication keeps the volatile result and prevents an automatic or repeated save", async () => {
    const { api, scope, run } = await fixture();
    let calls = 0;
    const lost: ReviewRecordApi = { ...api, save: async (...args) => { calls++; await api.save(...args); throw new Error("Synthetic lost receipt"); } };
    testing.render(<ReaderReviewResults runs={[run]} currentSources={[]} editor={undefined}
      navigationBusy={false} navigationRefusals={new Map()} onNavigate={() => {}} persistence={{ api: lost, scope }} />);
    click("Save review");
    await page().findByText(/Save outcome uncertain · Keep this review/);
    expect(page().getByText(required(run.findings[0]).interpretation)).toBeTruthy();
    expect((page().getByRole("button", { name: "Save review" }) as HTMLButtonElement).disabled).toBe(true);
    click("Save review");
    expect(calls).toBe(1);
    expect(value(await api.list(scope)).total).toBe(1);
  });

  test("equivalent run and API wrappers retain the in-flight latch and its actual reply", async () => {
    const { api, scope, run } = await fixture();
    const wait = deferred<void>();
    let calls = 0;
    const slow: ReviewRecordApi = { ...api, save: async (...args) => { calls++; await wait.promise; return api.save(...args); } };
    const render = (currentRun: typeof run, currentApi: ReviewRecordApi) => <ReaderReviewResults runs={[currentRun]} currentSources={[]} editor={undefined}
      navigationBusy={false} navigationRefusals={new Map()} onNavigate={() => {}} persistence={{ api: currentApi, scope: { ...scope } }} />;
    const mounted = testing.render(render(run, slow));
    click("Save review");
    mounted.rerender(render({ ...run }, { ...slow }));
    expect((page().getByRole("button", { name: "Save review" }) as HTMLButtonElement).disabled).toBe(true);
    click("Save review");
    expect(calls).toBe(1);
    await testing.act(async () => wait.resolve());
    await page().findByText(/Review saved · Historical quotations/);
  });

  test("uncertain save survives equivalent props and needs same-view read plus explicit author action", async () => {
    const { api, scope, run } = await fixture();
    let saves = 0, reads = 0;
    const lost: ReviewRecordApi = { ...api,
      save: async (...args) => { saves++; if (saves === 1) { await api.save(...args); throw new Error("Lost reply"); } return api.save(...args); },
      read: async (...args) => { reads++; expect(args[0]).toEqual(scope); return api.read(...args); }
    };
    const render = (currentRun: typeof run, currentApi: ReviewRecordApi) => <ReaderReviewResults runs={[currentRun]} currentSources={[]} editor={undefined}
      navigationBusy={false} navigationRefusals={new Map()} onNavigate={() => {}} persistence={{ api: currentApi, scope: { ...scope } }} />;
    const mounted = testing.render(render(run, lost));
    click("Save review");
    await page().findByText(/Save outcome uncertain · Keep this review/);
    mounted.rerender(render({ ...run }, { ...lost }));
    click("Save review");
    expect(saves).toBe(1);
    click("Inspect saved review for this run");
    await page().findByText(/Saved review inspected · Compare/);
    expect(reads).toBe(1);
    expect((page().getByRole("button", { name: "Save review" }) as HTMLButtonElement).disabled).toBe(true);
    expect(page().getByText(/Historical quotations verified-at-capture, not currently verified/)).toBeTruthy();
    click("I inspected the saved state · Allow another save");
    click("Save review");
    await page().findByText(/Review already saved · Exact existing report confirmed/);
    expect(saves).toBe(2);
  });

  test("failed same-view inspection leaves an uncertain report locked", async () => {
    const { api, scope, run } = await fixture();
    let calls = 0;
    const lost: ReviewRecordApi = { ...api, save: async () => { calls++; throw new Error("Lost reply"); }, list: async () => { throw new Error("No inspection"); } };
    testing.render(<ReaderReviewResults runs={[run]} currentSources={[]} editor={undefined} navigationBusy={false}
      navigationRefusals={new Map()} onNavigate={() => {}} persistence={{ api: lost, scope }} />);
    click("Save review");
    await page().findByText(/Save outcome uncertain · Keep this review/);
    click("Inspect saved review for this run");
    await page().findByText(/Inspection could not be confirmed/);
    expect(page().queryByRole("button", { name: "I inspected the saved state · Allow another save" })).toBeNull();
    expect((page().getByRole("button", { name: "Save review" }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls).toBe(1);
  });

  test("empty same-view inspection warns that absence is not proof and requires confirmation", async () => {
    const { api, scope, run } = await fixture();
    let calls = 0;
    const lost: ReviewRecordApi = { ...api, save: async (...args) => { calls++; if (calls === 1) throw new Error("Lost reply"); return api.save(...args); } };
    testing.render(<ReaderReviewResults runs={[run]} currentSources={[]} editor={undefined} navigationBusy={false}
      navigationRefusals={new Map()} onNavigate={() => {}} persistence={{ api: lost, scope }} />);
    click("Save review");
    await page().findByText(/Save outcome uncertain · Keep this review/);
    click("Inspect saved review for this run");
    await page().findByText(/No readable matching report was listed; this does not prove/);
    expect((page().getByRole("button", { name: "Save review" }) as HTMLButtonElement).disabled).toBe(true);
    click("I inspected the saved state · Allow another save");
    click("Save review");
    await page().findByText(/Review saved · Historical quotations/);
    expect(calls).toBe(2);
  });

  test("late save completion cannot relabel a new view, including A → B → A", async () => {
    const { api, scope, run, book } = await fixture();
    const delayed = deferred<Awaited<ReturnType<ReviewRecordApi["save"]>>>();
    const slow = { ...api, save: () => delayed.promise };
    const render = (viewId: string) => <ReaderReviewResults runs={[run]} currentSources={[]} editor={undefined}
      navigationBusy={false} navigationRefusals={new Map()} onNavigate={() => {}} persistence={{ api: slow, scope: { ...scope, viewId } }} />;
    const mounted = testing.render(render(scope.viewId));
    click("Save review");
    mounted.rerender(render(crypto.randomUUID()));
    mounted.rerender(render(scope.viewId));
    await testing.act(async () => delayed.resolve(await api.save(scope, run)));
    expect(page().queryByText(/Review saved ·/)).toBeNull();
    expect(page().getByText(/Volatile review · Save explicitly/)).toBeTruthy();
    expect(value(await api.list(scope)).bookId).toBe(book.id);
  });

  test("late list completion cannot enter a returned book; missing API is explicit", async () => {
    const { api, scope, run, book } = await fixture();
    value(await api.save(scope, run));
    const delayed = deferred<ReviewRecordResult<SavedReviewList>>();
    let calls = 0;
    const slow: ReviewRecordApi = { ...api, list: async (...args) => { calls++; return calls === 1 ? delayed.promise : api.list(...args); } };
    const mounted = testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-A" api={slow} />);
    click("Saved reviews");
    await testing.waitFor(() => expect(calls).toBe(1));
    mounted.rerender(<SavedReviewsPanel bookId="book_other001" libraryKey="synthetic-A" api={undefined} />);
    click("Saved reviews");
    expect(page().getByText(/Saved reviews are unavailable on this host/)).toBeTruthy();
    mounted.rerender(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-A" api={slow} />);
    await testing.act(async () => delayed.resolve(await api.list(scope)));
    expect(page().getByRole("button", { name: "Saved reviews" }).getAttribute("aria-expanded")).toBe("false");
    expect(page().queryByRole("button", { name: `Inspect review ${run.runId}` })).toBeNull();
    await openReview(run.runId);
  });

  test("failed refresh/read retains inspected feedback, saved disposition history and exact local drafts", async () => {
    const { api, scope, run, book, library } = await fixture();
    value(await api.save(scope, run));
    await library.reviewRecords.recordDisposition(book.id, run.runId, { findingId: "finding-1", state: "ignored", note: "Previously saved author note" });
    const mutable = { ...api };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={mutable} />);
    await openReview(run.runId);
    const note = page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement;
    testing.fireEvent.change(note, { target: { value: "Retain draft through failure" } });
    mutable.list = async () => { throw new Error("Synthetic list failure"); };
    click("Refresh saved reviews");
    await page().findByText(/Saved reviews could not be loaded/);
    expect(note.value).toBe("Retain draft through failure");
    mutable.readDispositions = async () => ({ ok: false, error: { code: "corrupt", outcome: "refused", message: "Synthetic corrupt dispositions" } });
    click(`Inspect review ${run.runId}`);
    await page().findByText(/Saved dispositions unavailable · Request refused/);
    expect(page().getByText(/Previously saved author note/)).toBeTruthy();
    expect((page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement).value).toBe("Retain draft through failure");
    expect(page().getByText(required(run.findings[0]).interpretation)).toBeTruthy();
    expect((page().getByRole("button", { name: "Move review to trash" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("local filtering and keyboard-labelled inspection controls never write", async () => {
    const { api, scope, run, book, port } = await fixture();
    value(await api.save(scope, run));
    let writes = 0;
    port.commitFile = async () => { writes++; throw new Error("No writes during inspection"); };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={api} />);
    const opener = page().getByRole("button", { name: "Saved reviews" });
    opener.focus();
    expect(document.activeElement).toBe(opener);
    await openReview(run.runId);
    const filter = page().getByRole("textbox", { name: "Filter this page" });
    testing.fireEvent.change(filter, { target: { value: "no matching report" } });
    expect(page().queryByRole("button", { name: `Inspect review ${run.runId}` })).toBeNull();
    expect(page().getByRole("article", { name: `Saved review ${run.runId}` })).toBeTruthy();
    expect(writes).toBe(0);
  });

  test("uncertain disposition receipt preserves exact draft, locks replay and requires fresh inspection", async () => {
    const { api, scope, run, book } = await fixture();
    const report = value(await api.save(scope, run)).report;
    let calls = 0;
    const lost: ReviewRecordApi = { ...api, saveDisposition: async (input) => {
      calls++;
      const result = await api.saveDisposition(input);
      if (calls === 1) throw new Error("Lost disposition receipt");
      return result;
    } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={lost} />);
    await openReview(run.runId);
    const note = page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement;
    testing.fireEvent.change(note, { target: { value: "Exact uncertain note  \n" } });
    click("Save disposition");
    await page().findByText(/disposition save could not be confirmed/);
    expect(note.value).toBe("Exact uncertain note  \n");
    expect((page().getByRole("button", { name: "Save disposition" }) as HTMLButtonElement).disabled).toBe(true);
    expect((page().getByRole("button", { name: "Use inspected history for this draft" }) as HTMLButtonElement).disabled).toBe(true);
    await reopenSavedReviews();
    click("Save disposition");
    expect(calls).toBe(1);
    click(`Inspect review ${run.runId}`);
    await page().findByText(/Review opened · Quotations/);
    expect((page().getByRole("button", { name: "Save disposition" }) as HTMLButtonElement).disabled).toBe(true);
    expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.dispositions[0]?.events).toHaveLength(1);
    expect(note.value).toBe("Exact uncertain note  \n");
    testing.fireEvent.change(note, { target: { value: "Explicitly revised after inspection  \n" } });
    click("Save disposition");
    expect(calls).toBe(1);
    click("Use inspected history for this draft");
    click("Save disposition");
    await page().findByText(/Disposition saved · Exact history/);
    expect(calls).toBe(2);
    expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.dispositions[0]?.events.map((event) => event.note))
      .toEqual(["Exact uncertain note  \n", "Explicitly revised after inspection  \n"]);
  });

  test("refresh does not silently rebase a draft; stale save preserves a conflict and the note", async () => {
    const { api, scope, run, book, library } = await fixture();
    value(await api.save(scope, run));
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={api} />);
    await openReview(run.runId);
    const note = page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement;
    testing.fireEvent.change(note, { target: { value: "My stale note" } });
    await library.reviewRecords.recordDisposition(book.id, run.runId, { findingId: "finding-1", state: "ignored", note: "Competing author" });
    click(`Inspect review ${run.runId}`);
    await page().findByText(/Competing author/);
    click("Save disposition");
    await page().findByText(/Conflict copy kept/);
    expect(note.value).toBe("My stale note");
    expect((await library.reviewRecords.readDispositions(book.id, run.runId))?.record.dispositions[0]?.events).toHaveLength(1);
  });

  test.each(["disposition", "recovery"])("late %s completion cannot revive a collapsed or ABA view", async (kind) => {
    const { api, scope, run, book } = await fixture();
    value(await api.save(scope, run));
    const wait = deferred<void>();
    let calls = 0;
    const slow: ReviewRecordApi = { ...api,
      saveDisposition: async (input) => { calls++; await wait.promise; return api.saveDisposition(input); },
      moveGroup: async (...args) => { calls++; await wait.promise; return api.moveGroup(...args); }
    };
    const mounted = testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="A" api={slow} />);
    await openReview(run.runId);
    if (kind === "disposition") {
      testing.fireEvent.change(page().getByRole("textbox", { name: "Local note for finding-1" }), { target: { value: "Late exact draft" } });
      click("Save disposition");
    } else {
      click("Move review to trash");
      await page().findByText(/Exact recovery contents inspected/);
      testing.fireEvent.click(page().getByRole("checkbox"));
      click("Confirm move to trash");
    }
    await testing.waitFor(() => expect(calls).toBe(1));
    click("Saved reviews"); click("Saved reviews");
    mounted.rerender(<SavedReviewsPanel bookId={book.id} libraryKey="B" api={slow} />);
    mounted.rerender(<SavedReviewsPanel bookId={book.id} libraryKey="A" api={slow} />);
    await testing.act(async () => wait.resolve());
    expect(page().queryByText(/Disposition saved ·|Review moved to recoverable trash ·/)).toBeNull();
    expect(calls).toBe(1);
  });

  test("uncertain recovery preserves inspected contents and cannot replay confirmation", async () => {
    const { api, scope, run, book } = await fixture();
    value(await api.save(scope, run));
    let calls = 0;
    const lost: ReviewRecordApi = { ...api, moveGroup: async (...args) => { calls++; await api.moveGroup(...args); throw new Error("Lost move receipt"); } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={lost} />);
    await openReview(run.runId);
    click("Move review to trash");
    await page().findByText(/Exact recovery contents inspected/);
    testing.fireEvent.click(page().getByRole("checkbox"));
    click("Confirm move to trash");
    await page().findByText(/Recovery outcome could not be confirmed/);
    expect(page().getByRole("region", { name: "Inspected recovery contents" })).toBeTruthy();
    expect((page().getByRole("button", { name: "Confirm move to trash" }) as HTMLButtonElement).disabled).toBe(true);
    click("Confirm move to trash");
    expect(calls).toBe(1);
    expect(value(await api.listTrash(scope)).total).toBe(1);
  });

  test("an exact disposition success never discards newer typing during the await", async () => {
    const { api, scope, run, book } = await fixture();
    const report = value(await api.save(scope, run)).report;
    const wait = deferred<void>();
    const slow: ReviewRecordApi = { ...api, saveDisposition: async (input) => { await wait.promise; return api.saveDisposition(input); } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={slow} />);
    await openReview(run.runId);
    const note = page().getByRole("textbox", { name: "Local note for finding-1" }) as HTMLTextAreaElement;
    testing.fireEvent.change(note, { target: { value: "Submitted exact note" } });
    click("Save disposition");
    testing.fireEvent.change(note, { target: { value: "Newer typing stays  \n" } });
    await testing.act(async () => wait.resolve());
    await page().findByText(/Disposition saved · Exact history/);
    expect(note.value).toBe("Newer typing stays  \n");
    expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.dispositions[0]?.events[0]?.note).toBe("Submitted exact note");
    expect((page().getByRole("button", { name: "Save disposition" }) as HTMLButtonElement).disabled).toBe(true);
    click("Use inspected history for this draft");
    click("Save disposition");
    await testing.waitFor(async () => expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.revision).toBe(2));
    const saved = required(value(await api.readDispositions(scope, run.runId, report.hash)));
    expect(saved.record.dispositions[0]?.events.map((event) => event.note)).toEqual(["Submitted exact note", "Newer typing stays  \n"]);
  });

  test("a confirmed disposition blocks a different retained draft until its inspected baseline is adopted", async () => {
    const { api, scope, run, book } = await fixture();
    const first = required(run.findings[0]);
    const twoFindings = { ...run, findings: [first, { ...first, findingId: "finding-2", interpretation: "Another synthetic finding." }] };
    const report = value(await api.save(scope, twoFindings)).report;
    const wait = deferred<void>();
    let calls = 0;
    const slow: ReviewRecordApi = { ...api, saveDisposition: async (input) => {
      calls++;
      if (calls === 1) await wait.promise;
      return api.saveDisposition(input);
    } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={slow} />);
    await openReview(run.runId);
    const firstPanel = () => testing.within(page().getByRole("region", { name: "Saved finding finding-1" }));
    const secondPanel = () => testing.within(page().getByRole("region", { name: "Saved finding finding-2" }));
    testing.fireEvent.change(firstPanel().getByRole("textbox", { name: "Local note for finding-1" }), { target: { value: "First finding note" } });
    testing.fireEvent.click(firstPanel().getByRole("button", { name: "Save disposition" }));
    testing.fireEvent.change(secondPanel().getByRole("textbox", { name: "Local note for finding-2" }), { target: { value: "Retained second note  \n" } });
    await testing.act(async () => wait.resolve());
    await page().findByText(/Disposition saved · Exact history/);
    expect((secondPanel().getByRole("button", { name: "Save disposition" }) as HTMLButtonElement).disabled).toBe(true);
    expect((secondPanel().getByRole("textbox", { name: "Local note for finding-2" }) as HTMLTextAreaElement).value).toBe("Retained second note  \n");
    testing.fireEvent.click(secondPanel().getByRole("button", { name: "Use inspected history for this draft" }));
    testing.fireEvent.click(secondPanel().getByRole("button", { name: "Save disposition" }));
    await testing.waitFor(async () => expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.revision).toBe(2));
    const saved = required(value(await api.readDispositions(scope, run.runId, report.hash)));
    expect(saved.record.dispositions.map((entry) => entry.events[0]?.note)).toEqual(["First finding note", "Retained second note  \n"]);
    expect(calls).toBe(2);
  });

  test.each(["before", "during", "after"] as const)("an uncertain disposition blocks another draft edited %s its lost reply", async (when) => {
    const { api, scope, run, book } = await fixture();
    const first = required(run.findings[0]);
    const twoFindings = { ...run, findings: [first, { ...first, findingId: "finding-2", interpretation: "Another synthetic finding." }] };
    const report = value(await api.save(scope, twoFindings)).report;
    const wait = deferred<void>();
    let calls = 0;
    const lost: ReviewRecordApi = { ...api, saveDisposition: async (input) => {
      calls++;
      const result = await api.saveDisposition(input);
      if (calls === 1) { if (when === "during") await wait.promise; throw new Error("Lost disposition receipt"); }
      return result;
    } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={lost} />);
    await openReview(run.runId);
    const firstPanel = () => testing.within(page().getByRole("region", { name: "Saved finding finding-1" }));
    const secondPanel = () => testing.within(page().getByRole("region", { name: "Saved finding finding-2" }));
    const editSecond = () => testing.fireEvent.change(secondPanel().getByRole("textbox", { name: "Local note for finding-2" }), { target: { value: "Other retained draft  \n" } });
    if (when === "before") editSecond();
    testing.fireEvent.change(firstPanel().getByRole("textbox", { name: "Local note for finding-1" }), { target: { value: "First saved without receipt" } });
    testing.fireEvent.click(firstPanel().getByRole("button", { name: "Save disposition" }));
    if (when === "during") { editSecond(); await testing.act(async () => wait.resolve()); }
    await page().findByText(/disposition save could not be confirmed/);
    if (when === "after") editSecond();
    testing.fireEvent.click(page().getByRole("button", { name: `Inspect review ${run.runId}` }));
    await page().findByText(/Review opened · Quotations/);
    expect((secondPanel().getByRole("button", { name: "Save disposition" }) as HTMLButtonElement).disabled).toBe(true);
    expect((secondPanel().getByRole("textbox", { name: "Local note for finding-2" }) as HTMLTextAreaElement).value).toBe("Other retained draft  \n");
    testing.fireEvent.click(secondPanel().getByRole("button", { name: "Use inspected history for this draft" }));
    testing.fireEvent.click(secondPanel().getByRole("button", { name: "Save disposition" }));
    await testing.waitFor(async () => expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.revision).toBe(2));
    expect(required(value(await api.readDispositions(scope, run.runId, report.hash))).record.dispositions.map((entry) => entry.events[0]?.note))
      .toEqual(["First saved without receipt", "Other retained draft  \n"]);
    expect(calls).toBe(2);
  });

  test("untouched blank note with edit/revert is a zero-write repeat; explicitly entered whitespace stays exact", async () => {
    const { api, scope, run, book, library, port } = await fixture();
    const report = value(await api.save(scope, run)).report;
    const seeded = await library.reviewRecords.recordDisposition(book.id, run.runId, { findingId: "finding-1", state: "ignored" });
    let writes = 0;
    const commit = port.commitFile.bind(port);
    port.commitFile = async (...args) => { if (args[0].includes("dispositions")) writes++; return commit(...args); };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic" api={api} />);
    await openReview(run.runId);
    const choice = page().getByRole("combobox", { name: "Local disposition for finding-1" });
    testing.fireEvent.change(choice, { target: { value: "author-resolved" } });
    testing.fireEvent.change(choice, { target: { value: "ignored" } });
    click("Save disposition");
    await page().findByText(/Disposition saved · Exact history/);
    const repeated = required(value(await api.readDispositions(scope, run.runId, report.hash)));
    expect(repeated.hash).toBe(seeded.record.hash);
    expect(repeated.record.dispositions[0]?.events).toHaveLength(1);
    expect(writes).toBe(0);
    testing.fireEvent.change(page().getByRole("textbox", { name: "Local note for finding-1" }), { target: { value: "  \n" } });
    click("Save disposition");
    await testing.waitFor(async () => expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.revision).toBe(2));
    const after = required(value(await api.readDispositions(scope, run.runId, report.hash)));
    expect(after.record.dispositions[0]?.events.at(-1)?.note).toBe("  \n");
    expect(writes).toBe(1);
    // The storage write can be visible before its receipt settles the panel.
    await testing.waitFor(() => expect(page().getByText(/Saved disposition: ignored · No local changes/)).toBeTruthy());
    const note = page().getByRole("textbox", { name: "Local note for finding-1" });
    testing.fireEvent.change(note, { target: { value: "temporarily entered" } });
    testing.fireEvent.change(note, { target: { value: "" } });
    click("Save disposition");
    await testing.waitFor(async () => expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.revision).toBe(3));
    expect(value(await api.readDispositions(scope, run.runId, report.hash))?.record.dispositions[0]?.events.at(-1)?.note).toBe("");
    expect(writes).toBe(2);
  });

  test("Copy Markdown exports the saved report and inspected feedback without adjacent prose", async () => {
    const { api, scope, run, library, book } = await fixture();
    value(await api.save(scope, run));
    await library.reviewRecords.recordDisposition(book.id, run.runId, {
      findingId: "finding-1", state: "ignored", note: "Author note stays exact."
    });
    const copied: { text: string | null } = { text: null };
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { copied.text = text; } }
    });
    try {
      testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-copy" api={api} />);
      await openReview(run.runId);
      click("Copy Markdown");
      await page().findByText(/Markdown copied · Quotations were verified at capture/);
      expect(copied.text).toContain("# Saved review");
      expect(copied.text).toContain("Reader: Alpha reader");
      expect(copied.text).toContain("Selected 😀 exact.");
      expect(copied.text).toContain("Author state: ignored");
      expect(copied.text).toContain("Latest note: Author note stays exact.");
      expect(copied.text).not.toContain("ADJACENT_BEFORE");
      expect(copied.text).not.toContain("endpoint-revision-1");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
  test("a chapter suggestion previews through one host call, is single-flight and retires on collapse", async () => {
    const { api, scope, run, book } = await fixture();
    const finding = required(run.findings[0]);
    const citation = required(finding.evidence[0]).citation;
    const withSuggestion = {
      ...run,
      findings: [{ ...finding, suggestion: { citationKey: citationKeyOf(citation), replacement: "Exact suggested replacement" } }]
    };
    value(await api.save(scope, withSuggestion));
    const pending = deferred<{ status: "opened" } | { status: "refused"; code: "target-pending" }>();
    let calls = 0;
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-suggestion" api={api}
      onPreviewSuggestion={async () => { calls++; return pending.promise; }} />);
    await openReview(run.runId);
    const control = () => page().getByRole("button", { name: "Preview suggested replacement for finding-1" }) as HTMLButtonElement;
    expect(control().disabled).toBe(false);
    testing.fireEvent.click(control());
    await testing.waitFor(() => expect(calls).toBe(1));
    // The opener stays enabled while the preview is in flight so disabling it cannot drop focus
    // before the dialog mounts; the panel's preview controller is the single-flight guard.
    expect(control().disabled).toBe(false);
    testing.fireEvent.click(control());
    expect(calls).toBe(1);
    click("Saved reviews");
    await testing.act(async () => pending.resolve({ status: "refused", code: "target-pending" }));
    expect(page().queryByText(/The chapter has unsaved edits or is still settling/)).toBeNull();
    expect(calls).toBe(1);
  });

  test("a refused preview shows the total mapped sentence and writes nothing", async () => {
    const { api, scope, run, book } = await fixture();
    const finding = required(run.findings[0]);
    const citation = required(finding.evidence[0]).citation;
    value(await api.save(scope, { ...run,
      findings: [{ ...finding, suggestion: { citationKey: citationKeyOf(citation), replacement: "Exact replacement" } }] }));
    let writes = 0;
    const observed: ReviewRecordApi = { ...api,
      save: async (...args) => { writes++; return api.save(...args); },
      saveDisposition: async (input) => { writes++; return api.saveDisposition(input); }
    };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-suggestion-refusal" api={observed}
      onPreviewSuggestion={async () => ({ status: "refused", code: "quote-mismatch" })} />);
    await openReview(run.runId);
    testing.fireEvent.click(page().getByRole("button", { name: "Preview suggested replacement for finding-1" }));
    await page().findByText(/The saved quotation no longer matches the chapter text at that exact range/);
    expect(page().queryByRole("dialog")).toBeNull();
    expect(writes).toBe(0);
  });

  test("Story Bible, other-book and withheld suggestions are read-only with truthful reasons", async () => {
    const { api, scope, run, book } = await fixture();
    const saved = value(await api.save(scope, run));
    const loaded = value(await api.read(scope, run.runId, saved.report.hash));
    const finding = required(loaded.record.findings[0]);
    const base = required(finding.evidence[0]).citation;
    const storyCitation = {
      kind: "story-bible" as const, sourceId: base.sourceId, bookId: book.id,
      field: { section: "outline" as const }, valueDigest: "b".repeat(64), containingFileHash: "c".repeat(64),
      start: 0, end: 5, quote: "Quote"
    };
    const otherCitation = {
      kind: "chapter" as const, sourceId: base.sourceId,
      identity: { bookId: "book_other001", chapterId: "ch_other00001", version: 1, hash: "d".repeat(64) },
      start: 0, end: 5, quote: "Quote"
    };
    const findings = [
      { ...finding, findingId: "finding-story", evidence: [{ label: "Story", citation: storyCitation }],
        suggestion: { citationKey: citationKeyOf(storyCitation), replacement: "Story replacement\nline two" } },
      { ...finding, findingId: "finding-other", evidence: [{ label: "Other", citation: otherCitation }],
        suggestion: { citationKey: citationKeyOf(otherCitation), replacement: "Other replacement" } },
      { ...finding, findingId: "finding-withheld", evidence: [finding.evidence[0]], suggestion: undefined,
        suggestionWithheld: "malformed" }
    ];
    const report = { ...loaded, record: { ...loaded.record, findings } };
    testing.render(<SavedReviewsPanel bookId={book.id} libraryKey="synthetic-readonly-suggestion"
      api={{ ...api, read: async () => ({ ok: true as const, data: report as never }) }}
      onPreviewSuggestion={async () => ({ status: "opened" })} />);
    await openReview(run.runId);
    expect(page().getAllByText("Suggested replacement · not applicable to this editor")).toHaveLength(2);
    expect(page().getByText(/This quotation is in the Notebook/)).toBeTruthy();
    expect(page().getByText(/This quotation is in another reviewed book/)).toBeTruthy();
    // The exact replacement preserves line breaks in a labelled pre-wrap block.
    expect(page().getByText(/Story replacement/)).toBeTruthy();
    expect(page().getByText(/The model's suggested replacement was malformed/)).toBeTruthy();
    expect(page().queryByRole("button", { name: "Preview suggested replacement for finding-story" })).toBeNull();
    expect(page().queryByRole("button", { name: "Preview suggested replacement for finding-other" })).toBeNull();
    expect(page().queryByRole("button", { name: "Preview suggested replacement for finding-withheld" })).toBeNull();
  });

  test("a volatile run with a suggestion shows only the save-first line", async () => {
    const { run } = await fixture();
    const finding = required(run.findings[0]);
    const citation = required(finding.evidence[0]).citation;
    const withSuggestion = {
      ...run,
      findings: [{ ...finding, suggestion: { citationKey: citationKeyOf(citation), replacement: "Suggested" } }]
    };
    testing.render(<ReaderReviewResults runs={[withSuggestion]} currentSources={[]} editor={undefined}
      navigationBusy={false} navigationRefusals={new Map()} onNavigate={() => {}} />);
    expect(page().getByText("This run suggested replacement · Save the review to preview it.")).toBeTruthy();
    expect(page().queryByRole("button", { name: /Preview suggested replacement/ })).toBeNull();
    expect(page().queryByRole("button", { name: "Apply replacement" })).toBeNull();
  });

});
