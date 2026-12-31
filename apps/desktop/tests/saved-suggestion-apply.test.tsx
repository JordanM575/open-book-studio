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
async function openSavedWindow(launcher?: HTMLElement) {
  testing.fireEvent.click(launcher ?? await page().findByRole("button", { name: "Book tools" }));
  const more = await page().findByRole("dialog", { name: "More" });
  testing.fireEvent.click(testing.within(more).getByRole("button", { name: "Saved reviews" }));
  return page().findByRole("dialog", { name: "Saved reviews" });
}
async function openSavedReview(id: string, launcher?: HTMLElement) {
  const savedWindow = await openSavedWindow(launcher);
  const opener = await testing.within(savedWindow).findByRole("button", { name: "Saved reviews" });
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
    let phase = "fixture";
    try {
      const f = await fixture();
      phase = "editor-ready";
      const errors = renderWorkspace(f.book.id);
      const launcher = await testing.waitFor(() => {
        const row = page().getByTestId("chapter-row");
        expect(row.getAttribute("data-chapter-id")).toBe(f.chapter.id);
        expect(row.getAttribute("aria-current")).toBe("page");
        const editor = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
        expect(editor.isConnected).toBe(true);
        expect(editor.value).toBe(f.chapter.content);
        expect(page().getByTestId("save-status").getAttribute("aria-label")).toMatch(/^Saved /);
        return page().getByRole("button", { name: "Book tools" });
      });
      phase = "open-review";
      await openSavedReview(f.run.runId, launcher);
      const before = f.chapter.content;
      const quote = f.citation.quote;
      const expected = before.slice(0, f.citation.start) + f.replacement + before.slice(f.citation.end);

      phase = "preview";
      click("Preview suggested replacement for finding-1");
      const dialog = await page().findByRole("dialog", { name: /Preview suggested replacement/ });
      expect(testing.within(dialog).getByText(quote)).toBeTruthy();
      expect(testing.within(dialog).getByText(f.replacement)).toBeTruthy();

      phase = "apply";
      click("Apply replacement");
      await page().findByText(new RegExp(`Replacement saved · Chapter 1 · version ${f.chapter.version + 1} · review report is unchanged`));

      phase = "chapter-readback";
      const after = await f.studio.books.open(f.book.id);
      if (!after.ok) throw new Error(JSON.stringify(after.error));
      const chapter = required(after.data.chapters.find((item) => item.id === f.chapter.id));
      expect(chapter.content).toBe(expected);
      expect(chapter.title).toBe(f.chapter.title);
      expect(chapter.version).toBe(f.chapter.version + 1);
      expect(chapter.hash).not.toBe(f.chapter.hash);

      // The report is historical and unchanged; no applied marker is written.
      phase = "report-readback";
      const reloaded = value(await f.api.read(f.scope, f.run.runId, f.saved.report.hash));
      expect(reloaded.hash).toBe(f.saved.report.hash);
      expect(reloaded.rawJson).toBe(f.saved.report.rawJson);
      phase = "receipt-close";
      const receipt = page().getByRole("dialog", { name: "Preview suggested replacement" });
      testing.fireEvent.click(testing.within(receipt).getByText("Close", { exact: true }));
      await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Preview suggested replacement" })).toBeNull());
      phase = "review-close";
      await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull());
      phase = "editor-focus";
      await testing.waitFor(() => expect(document.activeElement === page().getByTestId("manuscript-text")).toBe(true));
      phase = "caret";
      const manuscript = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
      expect(manuscript.selectionStart).toBe(f.citation.start + f.replacement.length);
      expect(manuscript.selectionEnd).toBe(f.citation.start + f.replacement.length);
      phase = "notices";
      expect(errors).toEqual([]);
    } catch (error) {
      console.error("studio-saved-suggestion-phase:" + phase);
      throw error;
    }
  });

  test("an empty replacement deletes the exact quotation and saves", async () => {
    const f = await fixture("");
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const before = f.chapter.content;
    const expected = before.slice(0, f.citation.start) + before.slice(f.citation.end);
    click("Preview suggested replacement for finding-1");
    const dialog = await page().findByRole("dialog", { name: /Preview suggested replacement/ });
    expect(testing.within(dialog).getByText("(delete the quotation)")).toBeTruthy();
    click("Apply replacement");
    await page().findByText(/Replacement saved · Chapter 1/);
    const after = await f.studio.books.open(f.book.id);
    if (!after.ok) throw new Error(JSON.stringify(after.error));
    const chapter = required(after.data.chapters.find((item) => item.id === f.chapter.id));
    expect(chapter.content).toBe(expected);
  });

  test("a dirty editor refuses before any chapter read and opens no dialog", async () => {
    const f = await fixture();
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
    // Deliberately inject an adversarial edit while the review window is open; this is not a backdrop interaction.
    testing.fireEvent.change(textarea, { target: { value: "Dirty words stay unsaved.\n" } });
    let opens = 0;
    const open = f.studio.books.open.bind(f.studio);
    f.studio.books.open = async (...args) => { opens++; return open(...args); };
    click("Preview suggested replacement for finding-1");
    await page().findByText(/The chapter has unsaved edits or is still settling/);
    expect(page().queryByRole("dialog", { name: "Preview suggested replacement" })).toBeNull();
    expect(page().getByRole("dialog", { name: "Saved reviews" })).toBeTruthy();
    expect(opens).toBe(0);
    expect(textarea.value).toBe("Dirty words stay unsaved.\n");
  });

  test("a changed on-disk report refuses preview without a dialog", async () => {
    const f = await fixture();
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const originalRead = f.api.read.bind(f.api);
    required(f.studio.reviewRecords).read = async (scope, id, hash) => {
      const actual = await originalRead(scope, id, hash);
      if (!actual.ok) return actual;
      return { ok: true, data: { ...actual.data, rawJson: `${actual.data.rawJson} ` } };
    };
    click("Preview suggested replacement for finding-1");
    await page().findByText(/The saved review changed. Inspect the report again/);
    expect(page().queryByRole("dialog", { name: "Preview suggested replacement" })).toBeNull();
    expect(page().getByRole("dialog", { name: "Saved reviews" })).toBeTruthy();
  });

  test("closing the Saved reviews window retires a pending preview before an ordinary chapter switch", async () => {
    const f = await fixture();
    await f.library.createChapter(f.book.id, { title: "Second chapter", content: "Second chapter body.\n" });
    const errors = renderWorkspace(f.book.id);
    const launcher = await page().findByRole("button", { name: "Book tools" });
    await openSavedReview(f.run.runId);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const originalRead = f.api.read.bind(f.api);
    const operations: Promise<unknown>[] = [];
    let delayed = false;
    required(f.studio.reviewRecords).read = (scope, id, hash) => {
      const operation = (async () => {
        delayed = true;
        await gate;
        return originalRead(scope, id, hash);
      })();
      operations.push(operation);
      return operation;
    };

    try {
      click("Preview suggested replacement for finding-1");
      await testing.waitFor(() => expect(delayed).toBe(true));
      const savedWindow = page().getByRole("dialog", { name: "Saved reviews" });
      const close = testing.within(savedWindow).getByRole("button", { name: "Close" });
      expect(close.hasAttribute("disabled")).toBe(false);
      testing.fireEvent.click(close);
      await testing.waitFor(() => expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull());
      await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));

      const rows = page().getAllByTestId("chapter-row");
      expect(rows.length).toBe(2);
      required(rows[1]).focus();
      testing.fireEvent.click(required(rows[1]));
      await testing.waitFor(() => {
        const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
        expect(textarea.value).toContain("Second chapter body");
      });
      const focusedAfterSwitch = document.activeElement;
      await testing.act(async () => { release(); await Promise.allSettled(operations); });
      expect(page().queryByRole("dialog", { name: "Saved reviews" })).toBeNull();
      expect(page().queryByRole("dialog", { name: "Preview suggested replacement" })).toBeNull();
      expect(document.activeElement === focusedAfterSwitch).toBe(true);
      expect((page().getByTestId("manuscript-text") as HTMLTextAreaElement).value).toContain("Second chapter body");

      const reopened = await openSavedWindow();
      expect(testing.within(reopened).getByText(/A pending review read was retired/)).toBeTruthy();
      expect(page().queryByRole("dialog", { name: "Preview suggested replacement" })).toBeNull();
      const after = await f.studio.books.open(f.book.id);
      if (!after.ok) throw new Error(JSON.stringify(after.error));
      expect(required(after.data.chapters.find((chapter) => chapter.id === f.chapter.id)).hash).toBe(f.chapter.hash);
      expect(value(await originalRead(f.scope, f.run.runId, f.saved.report.hash)).rawJson).toBe(f.saved.report.rawJson);
      expect(errors).toEqual([]);
    } finally {
      release();
      await testing.act(async () => { await Promise.allSettled(operations); });
    }
  });

  test("a preview that resolves after a chapter switch opens no stale dialog", async () => {
    const f = await fixture();
    await f.library.createChapter(f.book.id, { title: "Second chapter", content: "Second chapter body.\n" });
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    const rows = page().getAllByTestId("chapter-row");
    expect(rows.length).toBe(2);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const originalRead = f.api.read.bind(f.api);
    let delayed = false;
    required(f.studio.reviewRecords).read = async (scope, id, hash) => {
      if (!delayed) { delayed = true; await gate; }
      return originalRead(scope, id, hash);
    };

    click("Preview suggested replacement for finding-1");
    await testing.waitFor(() => { if (!delayed) throw new Error("preview did not start its report read"); });
    expect((page().getByRole("button", { name: "Refresh saved reviews" }) as HTMLButtonElement).disabled).toBe(true);

    // Deliberately inject an adversarial chapter switch while the review window is open.
    testing.fireEvent.click(rows[1]!);
    await testing.waitFor(() => {
      const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
      if (!textarea.value.includes("Second chapter body")) throw new Error("second chapter did not open");
    });
    release();
    await page().findByText(/The chapter changed/);
    expect(page().queryByRole("dialog", { name: "Preview suggested replacement" })).toBeNull();
    expect(page().getByRole("dialog", { name: "Saved reviews" })).toBeTruthy();
  });

  test("a delayed ordinary save shows saving and keeps the dialog open", async () => {
    const f = await fixture();
    renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    click("Preview suggested replacement for finding-1");
    await page().findByRole("dialog", { name: /Preview suggested replacement/ });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const save = f.studio.chapters.save.bind(f.studio.chapters);
    f.studio.chapters.save = async (...args) => {
      await gate;
      return save(...args);
    };

    click("Apply replacement");
    await page().findByText(/Saving the replacement through the ordinary chapter save/);
    const dialog = page().getByRole("dialog", { name: /Preview suggested replacement/ });
    const close = testing.within(dialog).getByText("Close");
    expect((close as HTMLButtonElement).disabled).toBe(true);
    testing.fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape", code: "Escape" });
    expect(page().getByRole("dialog", { name: /Preview suggested replacement/ })).toBeTruthy();

    release();
    await page().findByText(/Replacement saved · Chapter 1/);
  });

  test("a metadata acknowledgement cannot settle a failed suggestion text receipt", async () => {
    const f = await fixture();
    const errors = renderWorkspace(f.book.id);
    await openSavedReview(f.run.runId);
    click("Preview suggested replacement for finding-1");
    const dialog = await page().findByRole("dialog", { name: /Preview suggested replacement/ });
    const expected = f.chapter.content.slice(0, f.citation.start) + f.replacement + f.chapter.content.slice(f.citation.end);
    const open = f.studio.books.open.bind(f.studio.books);
    const save = f.studio.chapters.save.bind(f.studio.chapters);
    const updateMeta = f.studio.chapters.updateMeta.bind(f.studio.chapters);
    let releaseLater!: () => void;
    const later = new Promise<void>((resolve) => { releaseLater = resolve; });
    const operations: Promise<unknown>[] = [];
    let writes = 0;
    let committed: typeof f.chapter | undefined;
    let metaCalls = 0;
    let metaReadbacks = 0;
    let metaOperation: ReturnType<typeof updateMeta> | undefined;
    f.studio.chapters.save = (...args) => {
      const call = ++writes;
      const operation = (async () => {
        if (call !== 1) {
          await later;
          throw new Error("synthetic parked retry refusal");
        }
        const result = await save(...args);
        if (!result.ok || result.data.status !== "saved") throw new Error("first synthetic save did not commit");
        committed = result.data.chapter;
        throw new Error("synthetic lost acknowledgement");
      })();
      operations.push(operation);
      return operation;
    };
    f.studio.chapters.updateMeta = (bookId, chapterId, patch, _expected) => {
      metaCalls += 1;
      // Simulate a metadata port that has independently reconciled the lost text ack.
      // The real metadata writer is still checked against the exact current token.
      const token = required(committed);
      const operation = updateMeta(bookId, chapterId, patch, { baseVersion: token.version, baseHash: token.hash });
      metaOperation = operation;
      operations.push(operation);
      return operation;
    };
    f.studio.books.open = (...args) => {
      if (metaCalls > 0 && args[0] === f.book.id) metaReadbacks += 1;
      const operation = open(...args);
      operations.push(operation);
      return operation;
    };
    try {
      click("Apply replacement");
      await testing.within(dialog).findByText(/ordinary editor may retry while text remains unsaved/);
      expect(required(committed).content).toBe(expected);
      const title = page().getByLabelText("Chapter title");
      testing.fireEvent.change(title, { target: { value: "Synthetic renamed chapter" } });
      testing.fireEvent.blur(title);
      await testing.waitFor(() => expect(metaCalls).toBe(1));
      await testing.act(async () => {
        const ack = await required(metaOperation);
        if (!ack.ok || ack.data.status !== "saved") throw new Error("synthetic metadata save did not commit");
        expect(ack.data.chapter.title).toBe("Synthetic renamed chapter");
        expect(ack.data.chapter.content).toBe(expected);
      });
      // A checked title acknowledgement is not the missing ordinary body receipt.
      const status = page().getByTestId("save-status").textContent;
      expect(status).toContain("Not saved");
      expect(status).toContain("synthetic lost acknowledgement.");
      expect(metaReadbacks).toBe(0);
      expect(testing.within(dialog).queryByText(/Replacement saved · Chapter/)).toBeNull();
      expect(testing.within(dialog).queryByText(/Checking the ordinary save/)).toBeNull();
      const after = await open(f.book.id);
      if (!after.ok) throw new Error(JSON.stringify(after.error));
      const chapter = required(after.data.chapters.find((item) => item.id === f.chapter.id));
      expect(chapter.content).toBe(expected);
      expect(chapter.title).toBe("Synthetic renamed chapter");
      expect(chapter.version).toBe(f.chapter.version + 2);
      expect(chapter.hash).not.toBe(required(committed).hash);
      const reloaded = value(await f.api.read(f.scope, f.run.runId, f.saved.report.hash));
      expect(reloaded.hash).toBe(f.saved.report.hash);
      expect(reloaded.rawJson).toBe(f.saved.report.rawJson);
      expect(errors).toEqual([]);
    } finally {
      releaseLater();
      const drain = async () => {
        for (let index = 0; index < operations.length; index++) {
          await Promise.allSettled([required(operations[index])]);
        }
      };
      await testing.act(drain);
      testing.cleanup();
      await Promise.resolve();
      await drain();
    }
  }, 20000);

  for (const variant of ["exact", "version", "hash", "aba"] as const) {
    test(`ordinary retry settles only an unchanged exact suggestion receipt: ${variant}`, async () => {
      const f = await fixture();
      const errors = renderWorkspace(f.book.id);
      await openSavedReview(f.run.runId);
      click("Preview suggested replacement for finding-1");
      const dialog = await page().findByRole("dialog", { name: /Preview suggested replacement/ });
      const expected = f.chapter.content.slice(0, f.citation.start) + f.replacement + f.chapter.content.slice(f.citation.end);
      const open = f.studio.books.open.bind(f.studio.books);
      const save = f.studio.chapters.save.bind(f.studio.chapters);
      let releaseSave!: () => void;
      let releaseRead!: () => void;
      const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });
      const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
      let saves = 0;
      let retryCommitted = false;
      let readbacks = 0;
      const operations: Promise<unknown>[] = [];
      // The exact positive variant keeps the ordinary real-time retry. The three
      // negative ownership variants test the same actual scheduled closure at a
      // controlled due boundary, not elapsed wall time. Keep all other timers real.
      const controlledRetry = variant !== "exact";
      type TimerHandle = number | ReturnType<typeof globalThis.setTimeout>;
      type HeldRetry = { handle: TimerHandle; delay: number; callback: () => void; due: boolean; fired: boolean; cancelled: boolean };
      const heldRetries: HeldRetry[] = [];
      let captureRetry = false;
      const scheduleDescriptor = Object.getOwnPropertyDescriptor(globalThis, "setTimeout");
      const cancelDescriptor = Object.getOwnPropertyDescriptor(globalThis, "clearTimeout");
      const schedule = globalThis.setTimeout.bind(globalThis), cancel = globalThis.clearTimeout.bind(globalThis);
      const submitted: Parameters<typeof save>[] = [];
      f.studio.chapters.save = (...args) => {
        const call = ++saves;
        submitted.push(args);
        const operation = (async () => {
          if (call === 1) {
            captureRetry = controlledRetry;
            throw new Error("synthetic failure before write");
          }
          if (call === 2) await saveGate;
          const result = await save(...args);
          if (call === 2) retryCommitted = true;
          return result;
        })();
        operations.push(operation);
        return operation;
      };
      f.studio.books.open = (...args) => {
        const operation = (async () => {
          const result = await open(...args);
          if (!retryCommitted || args[0] !== f.book.id) return result;
          readbacks += 1;
          await readGate;
          if (!result.ok || variant === "exact" || variant === "aba") return result;
          return {
            ...result,
            data: {
              ...result.data,
              chapters: result.data.chapters.map((chapter) =>
                chapter.id !== f.chapter.id ? chapter : {
                  ...chapter,
                  ...(variant === "version" ? { version: chapter.version + 1 } : { hash: required(["0", "1", "2"].map((digit) => digit.repeat(64)).find((candidate) => candidate !== chapter.hash && candidate !== f.chapter.hash)) })
                })
            }
          };
        })();
        operations.push(operation);
        return operation;
      };

      try {
        if (controlledRetry) {
          Object.defineProperty(globalThis, "setTimeout", { configurable: true, writable: true, value:
            (handler: Parameters<typeof globalThis.setTimeout>[0], delay?: number, ...args: unknown[]) => {
              if (!captureRetry || delay !== 2_000) return schedule(handler, delay, ...args);
              if (saves !== 1 || typeof handler !== "function" || args.length !== 0 || heldRetries.length !== 0) {
                throw new Error("Expected one actual default text-save retry after the first rejection");
              }
              // Allocate the actual native handle at the asserted production delay;
              // its due notification cannot replay the held original callback.
              const handle = schedule(() => {
                if (!entry.cancelled && !entry.fired) entry.due = true;
              }, delay);
              const entry: HeldRetry = { handle, delay, callback: () => handler(...args), due: false, fired: false, cancelled: false };
              heldRetries.push(entry);
              return handle;
            }
          });
          Object.defineProperty(globalThis, "clearTimeout", { configurable: true, writable: true, value:
            (handle: TimerHandle) => {
              const entry = heldRetries.find(item => item.handle === handle);
              if (entry) entry.cancelled = true;
              cancel(handle);
            }
          });
        }
        click("Apply replacement");
        await testing.within(dialog).findByText(/ordinary editor may retry while text remains unsaved/);
        if (controlledRetry) {
          // Only the actual current failed-save effect may supply a retry here.
          // Wait for committed error and one native scheduled callback, not a
          // shorter real delay, then advance that single fixture due boundary.
          await testing.act(async () => { await Promise.resolve(); });
          expect(heldRetries).toHaveLength(1);
          const retry = required(heldRetries[0]);
          expect(retry.delay).toBe(2_000);
          expect(retry.cancelled).toBe(false);
          expect(retry.fired).toBe(false);
          expect(saves).toBe(1);
          expect(submitted[0]).toEqual([{
            bookId: f.book.id, chapterId: f.chapter.id, content: expected,
            baseVersion: f.chapter.version, baseHash: f.chapter.hash
          }]);
          captureRetry = false;
          await testing.act(async () => {
            // Cancel only the native due notification, not a product-cancelled
            // callback. The real original closure enters the ordinary save queue
            // once; there is no independent fake save or second retry.
            if (retry.cancelled || retry.fired) throw new Error("Retired or replayed retry callback");
            cancel(retry.handle);
            retry.fired = true;
            retry.callback();
            await Promise.resolve();
          });
          expect(retry.fired).toBe(true);
          expect(saves).toBe(2);
          expect(submitted).toHaveLength(2);
          expect(submitted[1]).toEqual(submitted[0]);
        }
        await testing.waitFor(() => { expect(saves).toBe(2); }, { timeout: 7000 });
        const before = await open(f.book.id);
        if (!before.ok) throw new Error(JSON.stringify(before.error));
        const unchanged = required(before.data.chapters.find((item) => item.id === f.chapter.id));
        expect(unchanged.content).toBe(f.chapter.content);
        expect(unchanged.version).toBe(f.chapter.version);
        expect(unchanged.hash).toBe(f.chapter.hash);

        if (variant === "aba") {
          // Inject a real leaf change while the retry is in flight, even though the modal is open.
          const textarea = page().getByTestId("manuscript-text") as HTMLTextAreaElement;
          const changed = expected + "Intervening synthetic edit.\n";
          testing.fireEvent.change(textarea, { target: { value: changed } });
          expect(textarea.value).toBe(changed);
          testing.fireEvent.change(textarea, { target: { value: expected } });
          expect(textarea.value).toBe(expected);
          await testing.within(dialog).findByText(/outcome remains unconfirmed/);
        }

        releaseSave();
        if (variant !== "aba") {
          await testing.within(dialog).findByText(/Checking the ordinary save against the saved chapter/);
          await testing.waitFor(() => { expect(readbacks).toBe(1); });
          expect(testing.within(dialog).queryByText(/Replacement saved · Chapter/)).toBeNull();
          releaseRead();
          if (variant === "exact") {
            await testing.within(dialog).findByText(new RegExp(`Replacement saved · Chapter 1 · version ${f.chapter.version + 1}`));
          } else {
            await testing.within(dialog).findByText(/outcome remains unconfirmed/);
          }
        }
        await testing.waitFor(() => {
          expect(page().getByTestId("save-status").textContent).toMatch(/Saved/);
        });
        if (variant !== "exact") {
          expect(testing.within(dialog).queryByText(/Replacement saved · Chapter/)).toBeNull();
        }
        if (variant === "aba") expect(readbacks).toBe(0);
        else expect(saves).toBe(2);
        const after = await open(f.book.id);
        if (!after.ok) throw new Error(JSON.stringify(after.error));
        const chapter = required(after.data.chapters.find((item) => item.id === f.chapter.id));
        expect(chapter.content).toBe(expected);
        expect(chapter.version).toBe(f.chapter.version + 1);
        expect(chapter.hash).not.toBe(f.chapter.hash);
        const reloaded = value(await f.api.read(f.scope, f.run.runId, f.saved.report.hash));
        expect(reloaded.hash).toBe(f.saved.report.hash);
        expect(reloaded.rawJson).toBe(f.saved.report.rawJson);
        expect(errors).toEqual([]);
      } finally {
        captureRetry = false;
        try {
          try {
            for (const entry of heldRetries) {
              if (!entry.cancelled && !entry.fired) {
                entry.cancelled = true;
                cancel(entry.handle);
              }
            }
          } finally {
            releaseSave();
            releaseRead();
            const drain = async () => {
              for (let index = 0; index < operations.length; index++) {
                await Promise.allSettled([required(operations[index])]);
              }
            };
            try {
              await testing.act(drain);
            } finally {
              try { testing.cleanup(); }
              finally {
                // Unmount cancels debounce/retry timers and may enqueue a final ordinary save.
                // Give that queue a microtask and join any newly tracked port operation too.
                await Promise.resolve();
                await drain();
              }
            }
          }
        } finally {
          if (controlledRetry) {
            try {
              if (scheduleDescriptor) Object.defineProperty(globalThis, "setTimeout", scheduleDescriptor);
              else Reflect.deleteProperty(globalThis, "setTimeout");
            } finally {
              if (cancelDescriptor) Object.defineProperty(globalThis, "clearTimeout", cancelDescriptor);
              else Reflect.deleteProperty(globalThis, "clearTimeout");
            }
          }
        }
      }
    }, 20000);
  }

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
