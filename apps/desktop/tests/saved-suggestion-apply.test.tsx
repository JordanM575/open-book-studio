/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { ReviewRecordResult } from "@ai-book-studio/core/library/review-record-api";
import { citationKeyOf } from "@ai-book-studio/core/review/citation-key";
import type { BrowserLibraries } from "../../web/src/runtime/browser-libraries";
import { makeBook, savedChapterReviewRun } from "../../../packages/core/tests/review/record-fixtures";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceView!: typeof import("@ai-book-studio/app/views/WorkspaceView").WorkspaceView;
let createBrowserStudioApi!: typeof import("../../web/src/runtime/browser-api").createBrowserStudioApi;
beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceView } = await import("@ai-book-studio/app/views/WorkspaceView"));
  ({ createBrowserStudioApi } = await import("../../web/src/runtime/browser-api"));
});
afterEach(() => {
  testing.cleanup();
  Reflect.deleteProperty(window, "studio");
});
afterAll(unmountDom);

const page = () => testing.within(document.body);
function value<T>(result: ReviewRecordResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}
function required<T>(item: T | null | undefined): T {
  if (item == null) throw new Error("Missing synthetic fixture value");
  return item;
}
function click(name: string) {
  testing.fireEvent.click(page().getByRole("button", { name }));
}
function renderWorkspace(bookId: string) {
  const errors: unknown[] = [];
  testing.render(<WorkspaceView bookId={bookId} libraryRoot="synthetic-suggestion"
    theme={{ choice: "light", set: () => {}, cycle: () => {} }}
    onBack={() => {}} onNotice={(error) => errors.push(error)} onSchemaRefusal={() => {}} />);
  return errors;
}
async function openSavedReview(id: string) {
  const opener = await page().findByRole("button", { name: "Saved reviews" });
  testing.fireEvent.click(opener);
  await testing.waitFor(() => { if (opener.getAttribute("aria-expanded") !== "true") throw new Error("not open: " + opener.getAttribute("aria-expanded")); }, { timeout: 3000 });
  testing.fireEvent.click(await page().findByRole("button", { name: `Inspect review ${id}` }));
  await page().findByText(/Review opened · Quotations/);
}

async function fixture(replacement = "Selected 😀 replacement.") {
  const result = await makeBook();
  const studio = createBrowserStudioApi({ require: () => result.library } as BrowserLibraries);
  const api = required(studio.reviewRecords);
  const scope = value(await api.open(result.book.id, crypto.randomUUID()));
  const { run, chapter, citation } = await savedChapterReviewRun(result.library, result.book.id);
  const withSuggestion = {
    ...run,
    findings: run.findings.map((finding) => ({
      ...finding,
      suggestion: { citationKey: citationKeyOf(required(finding.evidence[0]).citation), replacement }
    }))
  };
  const saved = value(await api.save(scope, withSuggestion));
  Object.assign(window, { studio });
  return { ...result, studio, api, scope, run: withSuggestion, saved, chapter, citation, replacement };
}

describe("mounted suggestion preview and apply", () => {
  test("previews exact text and applies one replacement through the ordinary checked save", async () => {
    const f = await fixture();
    const errors = renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const before = f.chapter.content;
    const quote = f.citation.quote;
    const expected = before.slice(0, f.citation.start) + f.replacement + before.slice(f.citation.end);

    click("Preview suggested replacement for finding-1");
    await page().findByRole("dialog", { name: /Preview suggested replacement/ });
    expect(page().getAllByText(quote).length).toBeGreaterThan(0);
    expect(page().getAllByText(f.replacement).length).toBeGreaterThan(0);

    click("Apply replacement");
    await page().findByText(new RegExp(`Replacement saved · Chapter 1 · version ${f.chapter.version + 1} · review report is unchanged`));

    const after = await f.studio.books.open(f.book.id);
    if (!after.ok) throw new Error(JSON.stringify(after.error));
    const chapter = required(after.data.chapters.find((item) => item.id === f.chapter.id));
    expect(chapter.content).toBe(expected);
    expect(chapter.version).toBe(f.chapter.version + 1);
    expect(chapter.hash).not.toBe(f.chapter.hash);

    // The report is historical and unchanged; no applied marker is written.
    const reloaded = value(await f.api.read(f.scope, f.run.runId, f.saved.report.hash));
    expect(reloaded.hash).toBe(f.saved.report.hash);
    expect(reloaded.rawJson).toBe(f.saved.report.rawJson);
    expect(errors).toEqual([]);
  });

  test("a dirty editor refuses before any chapter read and opens no dialog", async () => {
    const f = await fixture();
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
    testing.fireEvent.change(textarea, { target: { value: "Dirty words stay unsaved.\n" } });
    let opens = 0;
    const open = f.studio.books.open.bind(f.studio);
    f.studio.books.open = async (...args) => { opens++; return open(...args); };
    click("Preview suggested replacement for finding-1");
    await page().findByText(/The chapter has unsaved edits or is still settling/);
    expect(page().queryByRole("dialog")).toBeNull();
    expect(opens).toBe(0);
    expect(textarea.value).toBe("Dirty words stay unsaved.\n");
  });

  test("a changed on-disk report refuses preview without a dialog", async () => {
    const f = await fixture();
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const originalRead = f.api.read.bind(f.api);
    f.studio.reviewRecords.read = async (scope, id, hash) => {
      const actual = await originalRead(scope, id, hash);
      if (!actual.ok) return actual;
      return { ok: true, data: { ...actual.data, rawJson: `${actual.data.rawJson} ` } };
    };
    click("Preview suggested replacement for finding-1");
    await page().findByText(/The saved review changed. Inspect the report again/);
    expect(page().queryByRole("dialog")).toBeNull();
  });

  test("a second Apply in one view cannot start a second save", async () => {
    const f = await fixture();
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    let saves = 0;
    const save = f.studio.chapters.save.bind(f.studio.chapters);
    f.studio.chapters.save = async (...args) => { saves++; return save(...args); };
    click("Preview suggested replacement for finding-1");
    await page().findByRole("dialog", { name: /Preview suggested replacement/ });
    const apply = page().getByRole("button", { name: "Apply replacement" });
    testing.fireEvent.click(apply);
    testing.fireEvent.click(apply);
    await page().findByText(/Replacement saved · Chapter 1/);
    expect(saves).toBe(1);
  });
});
