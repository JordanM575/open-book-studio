/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { Result } from "@ai-book-studio/core/ipc";
import type { HistoryComparison, HistoryListing, HistoryReference, StoredHistoryRecord } from "@ai-book-studio/core/library/history";
import type { HistoryMutationResult, HistoryRecovery } from "@ai-book-studio/core/library/history-restore";
import { chapterMetaSchema, type Chapter } from "@ai-book-studio/core/schema";
import type { ChapterHistoryDialogProps, ChapterHistoryState } from "../../../packages/app/src/components/chapter-history/types";
import { mountDom, unmountDom } from "./support/dom";

let testing: Awaited<ReturnType<typeof mountDom>>;
let ChapterHistoryDialog: typeof import("../../../packages/app/src/components/chapter-history/ChapterHistoryDialog").ChapterHistoryDialog;
let createChapterHistoryApi: typeof import("../../../packages/app/src/lib/chapter-history-host").createChapterHistoryApi;
beforeAll(async () => {
  testing = await mountDom();
  ({ ChapterHistoryDialog } = await import("../../../packages/app/src/components/chapter-history/ChapterHistoryDialog"));
  ({ createChapterHistoryApi } = await import("../../../packages/app/src/lib/chapter-history-host"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);

const target = { libraryId: "synthetic-library", bookId: "book_synthetic", chapterId: "ch_synthetic", viewId: "visit-1" };
const clean = (): ChapterHistoryState => ({ revision: 1, saved: { version: 8, hash: "b".repeat(64) }, dirty: false, pending: false, conflict: false, failed: false });
function record(name = "first", content = "# Saved <img src='https://invalid.test/image'>\n  Literal **text**.\n"): StoredHistoryRecord {
  return {
    fileName: `${name}.md`, hash: "c".repeat(64), content,
    meta: { schemaVersion: 1, id: `hist_${name}000`, kind: "snapshot", bookId: target.bookId, chapterId: target.chapterId,
      label: name, sourceVersion: 2, sourceHash: "a".repeat(64), bodyHash: "d".repeat(64), capturedAt: "2026-11-07T10:00:00.000Z" }
  };
}
function listing(...records: StoredHistoryRecord[]): HistoryListing {
  return { records: records.map(({ content: _content, ...item }) => ({ ...item, size: 912 })), issues: [] };
}
function comparison(snapshot = record(), content = "# Current\n  Literal **text**.\n"): HistoryComparison {
  return { basis: "saved", snapshot, current: { bookId: target.bookId, chapterId: target.chapterId, version: 8, hash: "b".repeat(64), content }, equal: snapshot.content === content };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle(action: () => void) { await testing.act(async () => { action(); }); }

function setup(overrides: Partial<ChapterHistoryDialogProps> = {}) {
  const api = {
    list: mock(async () => listing(record(), record("second"))),
    read: mock(async (_target, input) => record(input.fileName.replace(".md", ""))),
    compare: mock(async () => comparison()),
    capture: mock(async (_target, input) => ({ ...record("kept"), meta: { ...record("kept").meta, label: input.label.trim(), sourceVersion: input.source.version, sourceHash: input.source.hash } }))
  } satisfies ChapterHistoryDialogProps["api"];
  let props: ChapterHistoryDialogProps = { open: true, target: { ...target }, chapterTitle: "Synthetic chapter", state: clean(), api, onClose: mock(() => {}), ...overrides };
  const rendered = testing.render(<ChapterHistoryDialog {...props} />);
  const view = testing.within(document.body);
  return {
    api, view, rendered,
    update(next: Partial<ChapterHistoryDialogProps>) { props = { ...props, ...next }; rendered.rerender(<ChapterHistoryDialog {...props} />); },
    loaded: async () => { await testing.waitFor(() => expect(view.getAllByRole("button", { name: "Open record" }).length).toBeGreaterThan(0)); },
    label(value: string) { testing.fireEvent.change(view.getByLabelText("Snapshot label"), { target: { value } }); },
    focus(name: string, index = 0) { required(view.getAllByRole("button", { name })[index]).focus(); },
    click(name: string, index = 0) { testing.fireEvent.click(required(view.getAllByRole("button", { name })[index])); }
  };
}

describe("isolated saved chapter history UI", () => {
  test("lists stat sizes, provenance and each unavailable record alongside good records", async () => {
    const data = listing(record());
    data.issues = [
      { fileName: "future.md", code: "newer-schema", message: "A newer app is required." },
      { fileName: "broken.md", code: "corrupt", message: "Body integrity failed." }
    ];
    const host = setup({ api: { ...setupApi(), list: async () => data } });
    await host.loaded();
    expect(host.view.getByText(/912 bytes · snapshot/)).toBeDefined();
    expect(host.view.getByText(/future.md · Unavailable/)).toBeDefined();
    expect(host.view.getByText(/broken.md · Unavailable/)).toBeDefined();
    expect(host.view.getByText("A newer app is required.")).toBeDefined();
    expect(host.view.queryByText("No saved history yet.")).toBeNull();
    expect(host.view.queryByRole("button", { name: /restore|undo|delete/i })).toBeNull();
  });

  test("opens full literal text, selects the record and focuses the result without writing", async () => {
    const host = setup();
    await host.loaded();
    host.click("Open record");
    await testing.waitFor(() => {
      expect(host.view.getByLabelText("Snapshot body").textContent).toBe(record().content);
      expect(document.activeElement?.textContent).toBe("Read-only history · first");
    });
    expect(document.querySelector("img")).toBeNull();
    expect(host.view.getAllByRole("button", { name: "Open record" })[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(host.api.capture).not.toHaveBeenCalled();
    expect(host.api.read).toHaveBeenCalledWith(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: "first.md" });
  });

  test("dirty browsing and comparison exclude the draft, make no save/flush calls and keep text faithful", async () => {
    const previous = Object.getOwnPropertyDescriptor(window, "studio");
    const globalAccess = mock(() => { throw new Error("History must not access global save/draft APIs."); });
    Object.defineProperty(window, "studio", { configurable: true, get: globalAccess });
    try {
      const state = { ...clean(), dirty: true };
      const host = setup({ state });
      await host.loaded();
      host.label("Draft is not a source");
      expect((host.view.getByRole("button", { name: "Keep snapshot" }) as HTMLButtonElement).disabled).toBe(true);
      host.click("Open record");
      await testing.waitFor(() => expect(host.view.getByLabelText("Snapshot body")).toBeDefined());
      host.click("Compare saved text");
      await testing.waitFor(() => expect(host.view.getByLabelText("Current saved body").textContent).toBe(comparison().current.content));
      expect(host.view.getByLabelText("Snapshot body").textContent).toBe(record().content);
      expect(host.view.getByText("Your unsaved editor draft is excluded from history and comparisons.")).toBeDefined();
      expect(host.view.getByText(/first through last difference/)).toBeDefined();
      expect(host.view.getByText(/Raw file hash: b{64}/)).toBeDefined();
      expect(host.api.capture).not.toHaveBeenCalled();
      expect(globalAccess).not.toHaveBeenCalled();
      expect(state).toEqual({ ...clean(), dirty: true });
    } finally {
      if (previous) Object.defineProperty(window, "studio", previous);
      else Reflect.deleteProperty(window, "studio");
    }
  });

  for (const flag of ["dirty", "pending", "conflict", "failed"] as const) {
    test(`capture refuses ${flag} state even on direct form submit`, async () => {
      const host = setup({ state: { ...clean(), [flag]: true } });
      await host.loaded();
      host.label("Keep saved text");
      testing.fireEvent.submit(required(host.view.getByLabelText("Snapshot label").closest("form")));
      expect(host.api.capture).not.toHaveBeenCalled();
    });
  }

  test("missing saved source allows open but disables capture and compare", async () => {
    const host = setup({ state: { ...clean(), saved: null } });
    await host.loaded();
    host.label("Named");
    expect((host.view.getByRole("button", { name: "Keep snapshot" }) as HTMLButtonElement).disabled).toBe(true);
    expect((host.view.getAllByRole("button", { name: "Compare saved text" })[0] as HTMLButtonElement).disabled).toBe(true);
    host.click("Open record");
    await testing.waitFor(() => expect(host.view.getByLabelText("Snapshot body")).toBeDefined());
  });

  test("validates Unicode code points and controls without truncation; sends only exact saved token", async () => {
    const host = setup();
    await host.loaded();
    for (const invalid of ["   ", "bad\nlabel", "bad\tlabel", "bad\u0085label", "bad\u2028label", "😀".repeat(201)]) {
      host.label(invalid);
      expect((host.view.getByLabelText("Snapshot label") as HTMLTextAreaElement).value).toBe(invalid);
      testing.fireEvent.submit(required(host.view.getByLabelText("Snapshot label").closest("form")));
      expect(host.api.capture).not.toHaveBeenCalled();
    }
    const valid = "😀".repeat(200);
    host.label(valid);
    host.click("Keep snapshot");
    await testing.waitFor(() => expect(host.view.getByText(/kept from saved version 8/)).toBeDefined());
    expect(host.api.capture).toHaveBeenCalledTimes(1);
    expect(host.api.capture).toHaveBeenCalledWith(target, { bookId: target.bookId, chapterId: target.chapterId, label: valid, source: { status: "saved", version: 8, hash: "b".repeat(64) } });
  });

  test("repeated submit dispatches once and a source change cannot relabel a kept capture cancelled", async () => {
    const pending = deferred<StoredHistoryRecord>();
    const capture = mock<ChapterHistoryDialogProps["api"]["capture"]>(() => pending.promise);
    const host = setup({ api: { ...setupApi(), capture } });
    await host.loaded();
    host.label("Milestone");
    const form = required(host.view.getByLabelText("Snapshot label").closest("form"));
    testing.fireEvent.submit(form);
    testing.fireEvent.submit(form);
    expect(capture).toHaveBeenCalledTimes(1);
    host.update({ state: { ...clean(), saved: { version: 9, hash: "e".repeat(64) }, dirty: true } });
    expect(host.view.getByText(/Capture request source · version 8 · raw file hash b{64}/)).toBeDefined();
    expect(host.view.getByText(/Current saved source · version 9 · raw file hash e{64}/)).toBeDefined();
    const kept = record("Milestone");
    kept.meta.sourceVersion = 8;
    kept.meta.sourceHash = "b".repeat(64);
    await settle(() => pending.resolve(kept));
    expect(host.view.getByText(/kept from saved version 8.*earlier saved source/)).toBeDefined();
    expect(host.view.queryByText(/cancelled|canceled/i)).toBeNull();
    expect(capture.mock.calls[0]?.[1].source).toEqual({ status: "saved", version: 8, hash: "b".repeat(64) });
  });

  test("capture failure retains the label and blocks retry until explicit successful history review", async () => {
    const capture = mock(async () => { throw new Error("Storage is full; publication could not be confirmed."); });
    const list = mock(async () => listing(record()));
    const host = setup({ api: { ...setupApi(), capture, list } });
    await host.loaded();
    host.label("Recovery point");
    host.click("Keep snapshot");
    await testing.waitFor(() => expect(host.view.getByText(/Capture could not be confirmed/)).toBeDefined());
    expect((host.view.getByLabelText("Snapshot label") as HTMLTextAreaElement).value).toBe("Recovery point");
    expect((host.view.getByRole("button", { name: "Keep snapshot" }) as HTMLButtonElement).disabled).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    list.mockImplementationOnce(async () => { throw new Error("Read permission denied."); });
    host.click("Refresh history");
    await testing.waitFor(() => expect(host.view.getByText(/Read permission denied/)).toBeDefined());
    expect((host.view.getByRole("button", { name: "Keep snapshot" }) as HTMLButtonElement).disabled).toBe(true);
    host.click("Refresh history");
    await testing.waitFor(() => expect((host.view.getByRole("button", { name: "Keep snapshot" }) as HTMLButtonElement).disabled).toBe(false));
    expect(capture).toHaveBeenCalledTimes(1);
  });

  test.each(["success", "failure"] as const)("pre-capture refresh %s cannot unlock an uncertain capture", async (outcome) => {
    const oldList = deferred<HistoryListing>();
    const pendingCapture = deferred<StoredHistoryRecord>();
    const capture = mock<ChapterHistoryDialogProps["api"]["capture"]>(() => pendingCapture.promise);
    const list = mock<ChapterHistoryDialogProps["api"]["list"]>()
      .mockImplementationOnce(async () => listing(record()))
      .mockImplementationOnce(() => oldList.promise)
      .mockImplementationOnce(async () => { throw new Error("New review failed"); })
      .mockImplementation(async () => listing(record(), record("possibly-kept")));
    const host = setup({ api: { ...setupApi(), capture, list } });
    await host.loaded();
    host.label("Uncertain snapshot");
    host.click("Refresh history");
    host.click("Keep snapshot");
    expect(list).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenCalledTimes(1);
    await settle(() => pendingCapture.reject(new Error("Lost capture acknowledgment")));
    const button = () => host.view.getByRole("button", { name: "Keep snapshot" }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    await settle(() => {
      if (outcome === "success") oldList.resolve(listing(record()));
      else oldList.reject(new Error("Older review failed"));
    });
    expect(button().disabled).toBe(true);
    expect(host.view.getByText(/Lost capture acknowledgment/)).toBeDefined();
    const label = host.view.getByLabelText("Snapshot label") as HTMLTextAreaElement;
    expect(label.value).toBe("Uncertain snapshot");
    testing.fireEvent.submit(required(label.closest("form")));
    expect(capture).toHaveBeenCalledTimes(1);
    host.click("Refresh history");
    await testing.waitFor(() => expect(host.view.getByText(/New review failed/)).toBeDefined());
    expect(button().disabled).toBe(true);
    host.click("Refresh history");
    await testing.waitFor(() => expect(button().disabled).toBe(false));
    expect(host.view.getByText("possibly-kept")).toBeDefined();
    expect(list).toHaveBeenCalledTimes(4);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])("same-batch close is idempotent with a pending capture (callback throws %s)", async (throws) => {
    const pending = deferred<StoredHistoryRecord>();
    const api = { ...setupApi(), capture: mock<ChapterHistoryDialogProps["api"]["capture"]>(() => pending.promise) };
    const onClose = mock(() => { if (throws) throw new Error("Synthetic close notification failure"); });
    const host = setup({ api, onClose });
    await host.loaded();
    host.label("Closing snapshot");
    host.click("Keep snapshot");
    const close = host.view.getByRole("button", { name: "Close" });
    testing.act(() => { testing.fireEvent.click(close); testing.fireEvent.click(close); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(host.view.queryByRole("dialog")).toBeNull();
    const kept = record("Closing snapshot");
    kept.meta.sourceVersion = 8;
    kept.meta.sourceHash = "b".repeat(64);
    await settle(() => pending.resolve(kept));
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(api.capture).toHaveBeenCalledTimes(1);
    host.update({ open: false });
    host.update({ open: true });
    await host.loaded();
    expect(host.view.queryByText(/kept from saved version/)).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("list failure is distinct from an empty history and is explicitly retryable", async () => {
    const list = mock<ChapterHistoryDialogProps["api"]["list"]>(async () => { throw new Error("Cannot read history."); });
    const host = setup({ api: { ...setupApi(), list } });
    await testing.waitFor(() => expect(host.view.getByText(/History could not be refreshed/)).toBeDefined());
    expect(host.view.queryByText("No saved history yet.")).toBeNull();
    list.mockImplementationOnce(async () => ({ records: [], issues: [] }));
    host.click("Refresh history");
    await testing.waitFor(() => expect(host.view.getByText("No saved history yet.")).toBeDefined());
  });

  for (const mode of ["read", "compare"] as const) {
    test(`${mode} failure clears old bodies and allows explicit retry`, async () => {
      const api = setupApi();
      api[mode] = mock(async () => { throw new Error("Selected record is unavailable. Refresh history."); });
      const host = setup({ api });
      await host.loaded();
      host.click(mode === "read" ? "Open record" : "Compare saved text");
      await testing.waitFor(() => expect(host.view.getByText(/Selected record is unavailable/)).toBeDefined());
      expect(host.view.queryByLabelText("Snapshot body")).toBeNull();
    });

    test(`late ${mode} errors cannot replace a newer selection`, async () => {
      const old = deferred<never>();
      const api = setupApi();
      if (mode === "read") api.read = mock().mockImplementationOnce(() => old.promise).mockImplementation(async () => record("second"));
      else api.compare = mock().mockImplementationOnce(() => old.promise).mockImplementation(async () => comparison(record("second")));
      const host = setup({ api });
      await host.loaded();
      const action = mode === "read" ? "Open record" : "Compare saved text";
      host.click(action, 0);
      host.click(action, 1);
      await testing.waitFor(() => expect(host.view.getByRole("heading", { name: /· second/ })).toBeDefined());
      await settle(() => old.reject(new Error("Obsolete failure")));
      expect(host.view.queryByText(/Obsolete failure/)).toBeNull();
      expect(host.view.getByLabelText("Snapshot body").textContent).toBe(record("second").content);
    });
  }

  test("compare source ABA invalidates delayed success and loaded comparisons", async () => {
    const delayed = deferred<HistoryComparison>();
    const compare = mock().mockImplementationOnce(() => delayed.promise).mockImplementation(async () => comparison());
    const host = setup({ api: { ...setupApi(), compare } });
    await host.loaded();
    host.click("Compare saved text");
    host.update({ state: { ...clean(), dirty: true } });
    host.update({ state: clean() });
    await settle(() => delayed.resolve(comparison()));
    expect(host.view.queryByLabelText("Current saved body")).toBeNull();
    expect(host.view.getByText(/editor save state changed/)).toBeDefined();
    host.click("Compare saved text");
    await testing.waitFor(() => expect(host.view.getByLabelText("Current saved body")).toBeDefined());
    host.update({ state: { ...clean(), saved: { version: 9, hash: "e".repeat(64) } } });
    expect(host.view.queryByLabelText("Current saved body")).toBeNull();
  });

  test("the host source generation catches batched ABA with identical final values", async () => {
    const delayed = deferred<HistoryComparison>();
    const host = setup({ api: { ...setupApi(), compare: () => delayed.promise } });
    await host.loaded();
    host.click("Compare saved text");
    // The host observed two transitions, but React committed only the final state.
    host.update({ state: { ...clean(), revision: 3 } });
    await settle(() => delayed.resolve(comparison()));
    expect(host.view.queryByLabelText("Current saved body")).toBeNull();
    expect(host.view.getByText(/editor save state changed/)).toBeDefined();
  });

  test("refuses comparison returned for a different saved hash", async () => {
    const result = comparison();
    result.current.hash = "e".repeat(64);
    const host = setup({ api: { ...setupApi(), compare: async () => result } });
    await host.loaded();
    host.click("Compare saved text");
    await testing.waitFor(() => expect(host.view.getByText(/saved source changed or could not be confirmed/)).toBeDefined());
    expect(host.view.queryByLabelText("Current saved body")).toBeNull();
  });

  test("a mismatched history identity or changed raw record hash is never displayed", async () => {
    const wrong = record("foreign", "Foreign body must not appear");
    wrong.meta.bookId = "book_foreign";
    const changed = record();
    changed.hash = "f".repeat(64);
    const host = setup({ api: { ...setupApi(), list: async () => listing(record(), wrong), read: async () => changed } });
    await host.loaded();
    expect(host.view.getByText(/foreign.md · Unavailable \(identity\)/)).toBeDefined();
    expect(host.view.getAllByRole("button", { name: "Open record" })).toHaveLength(1);
    host.click("Open record");
    await testing.waitFor(() => expect(host.view.getByText(/selected history record changed/)).toBeDefined());
    expect(host.view.queryByLabelText("Snapshot body")).toBeNull();
    expect(host.view.queryByText("Foreign body must not appear")).toBeNull();
  });

  test("list replies superseded by a confirmed capture cannot hide the new snapshot", async () => {
    const old = deferred<HistoryListing>();
    const api = setupApi();
    api.list = mock().mockImplementationOnce(() => old.promise).mockImplementation(async () => listing(record("kept")));
    const host = setup({ api });
    host.label("Kept now");
    host.click("Keep snapshot");
    await host.loaded();
    await settle(() => old.resolve(listing(record("old-list"))));
    expect(host.view.getByText("kept")).toBeDefined();
    expect(host.view.queryByText("old-list")).toBeNull();
    expect(host.view.getByText(/kept from saved version 8/)).toBeDefined();
  });

  test("list rejection after closing does not replace a reopened session", async () => {
    const old = deferred<HistoryListing>();
    const api = setupApi();
    api.list = mock().mockImplementationOnce(() => old.promise).mockImplementation(async () => listing(record()));
    const host = setup({ api });
    host.update({ open: false });
    host.update({ open: true });
    await host.loaded();
    await settle(() => old.reject(new Error("Old list error")));
    expect(host.view.queryByText(/Old list error/)).toBeNull();
    expect(host.view.getByText("first")).toBeDefined();
  });

  for (const mode of ["read", "compare"] as const) {
    test(`late ${mode} success cannot cross a close/reopen or replace a newer selected body`, async () => {
      const oldRead = deferred<StoredHistoryRecord>();
      const oldCompare = deferred<HistoryComparison>();
      const api = setupApi();
      if (mode === "read") api.read = mock().mockImplementationOnce(() => oldRead.promise).mockImplementation(async () => record("second"));
      else api.compare = mock().mockImplementationOnce(() => oldCompare.promise).mockImplementation(async () => comparison(record("second")));
      const host = setup({ api });
      await host.loaded();
      const action = mode === "read" ? "Open record" : "Compare saved text";
      host.click(action);
      host.update({ open: false });
      host.update({ open: true });
      await host.loaded();
      host.click(action, 1);
      await testing.waitFor(() => expect(host.view.getByLabelText("Snapshot body")).toBeDefined());
      await settle(() => {
        if (mode === "read") oldRead.resolve(record("first", "Obsolete read body"));
        else oldCompare.resolve(comparison(record("first", "Obsolete compared body")));
      });
      expect(host.view.getByLabelText("Snapshot body").textContent).toBe(record("second").content);
      expect(host.view.queryByText(/Obsolete/)).toBeNull();
    });
  }

  test("delayed compare failure is stale after a source change, and a pending capture error keeps its original source", async () => {
    const oldCompare = deferred<HistoryComparison>();
    const oldCapture = deferred<StoredHistoryRecord>();
    const api = { ...setupApi(), compare: () => oldCompare.promise, capture: () => oldCapture.promise };
    const host = setup({ api });
    await host.loaded();
    host.label("Old source");
    host.click("Keep snapshot");
    host.click("Compare saved text");
    host.update({ state: { ...clean(), saved: { version: 9, hash: "e".repeat(64) } } });
    await settle(() => {
      oldCompare.reject(new Error("Obsolete compare error"));
      oldCapture.reject(new Error("Capture outcome unknown"));
    });
    expect(host.view.queryByText(/Obsolete compare error/)).toBeNull();
    expect(host.view.getByText(/Capture outcome unknown/)).toBeDefined();
    expect(host.view.getByText(/Capture request source · version 8/)).toBeDefined();
    expect(host.view.getByText(/Current saved source · version 9/)).toBeDefined();
  });

  for (const content of ["", "😀 Same\n", "😀 New\n"]) {
    test(`comparison preserves literal empty/Unicode bodies: ${JSON.stringify(content)}`, async () => {
      const snapshot = record("first", "😀 Same\n");
      const host = setup({ api: { ...setupApi(), list: async () => listing(snapshot), compare: async () => comparison(snapshot, content) } });
      await host.loaded();
      host.click("Compare saved text");
      await testing.waitFor(() => expect(host.view.getByLabelText("Current saved body").textContent).toBe(content));
      expect(host.view.getByLabelText("Snapshot body").textContent).toBe(snapshot.content);
      if (content === snapshot.content) expect(host.view.getByText("The saved bodies are identical.")).toBeDefined();
    });
  }

  for (const field of ["libraryId", "bookId", "chapterId", "viewId"] as const) {
    test(`${field} navigation ABA discards old list success and capture errors`, async () => {
      const oldList = deferred<HistoryListing>();
      const oldCapture = deferred<StoredHistoryRecord>();
      const api = setupApi();
      api.list = mock().mockImplementationOnce(() => oldList.promise).mockImplementation(async () => listing(record("second")));
      api.capture = mock(() => oldCapture.promise);
      const host = setup({ api });
      host.label("Old capture");
      host.click("Keep snapshot");
      host.update({ target: { ...target, [field]: `${target[field]}-other` } });
      host.update({ target: { ...target } });
      await host.loaded();
      await settle(() => { oldList.resolve(listing(record("obsolete"))); oldCapture.reject(new Error("Old capture failure")); });
      expect(host.view.queryByText("obsolete")).toBeNull();
      expect(host.view.queryByText(/Old capture failure/)).toBeNull();
      expect(host.view.getByText("second")).toBeDefined();
      expect((host.view.getByLabelText("Snapshot label") as HTMLTextAreaElement).value).toBe("");
    });
  }

  test("close invalidates a pending capture immediately, even before the parent updates open", async () => {
    const pending = deferred<StoredHistoryRecord>();
    const api = setupApi();
    api.capture = mock(() => pending.promise);
    const onClose = mock(() => {});
    const host = setup({ api, onClose });
    await host.loaded();
    host.label("Closing capture");
    host.click("Keep snapshot");
    host.click("Close");
    const kept = record("Closing capture");
    kept.meta.sourceVersion = 8;
    kept.meta.sourceHash = "b".repeat(64);
    await settle(() => pending.resolve(kept));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(host.view.queryByRole("dialog")).toBeNull();
    host.update({ open: false });
    host.update({ open: true });
    await host.loaded();
    expect(host.view.queryByText(/kept from saved version/)).toBeNull();
  });

  test("unmount consumes delayed read rejection without dispatching another operation", async () => {
    const pending = deferred<StoredHistoryRecord>();
    const api = setupApi();
    api.read = mock(() => pending.promise);
    const host = setup({ api });
    await host.loaded();
    host.click("Open record");
    host.rendered.unmount();
    await settle(() => pending.reject(new Error("Late unmounted read")));
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(host.view.queryByRole("dialog")).toBeNull();
  });

  test("intent remains visible as status without a compare or restoration action", async () => {
    const intent = record("intent", "");
    intent.meta = { ...intent.meta, kind: "intent", state: "prepared", selected: { fileName: "chosen.md", id: "hist_chosen0", hash: "a".repeat(64) }, safety: { fileName: "safety.md", id: "hist_safety0", hash: "b".repeat(64) }, intendedBodyHash: "d".repeat(64) };
    const host = setup({ api: { ...setupApi(), list: async () => listing(intent), read: async () => intent } });
    await host.loaded();
    host.click("Open record");
    await testing.waitFor(() => expect(host.view.getByText(/Restore intent · prepared/)).toBeDefined());
    expect(host.view.queryByRole("button", { name: "Compare saved text" })).toBeNull();
    expect(host.view.queryByLabelText("Snapshot body")).toBeNull();
  });

  test("a host without a delete channel says so instead of offering a control", async () => {
    const host = setup();
    await host.loaded();
    expect(host.view.getByText("Deletion is not available in this host. No record can be moved to trash here.")).toBeDefined();
    expect(host.view.queryByRole("button", { name: /delete/i })).toBeNull();
  });

  test("delete is two-step and forwards only the listed record's name and raw hash", async () => {
    const remove = mock(async () => ({ trashedAt: `.studio/trash/${target.bookId}/stamp-first.md` }));
    const list = mock(async () => listing(record(), record("second")));
    const host = setup({ api: { ...setupApi(), list, delete: remove } });
    await host.loaded();
    host.click("Delete record");
    expect(remove).not.toHaveBeenCalled();
    host.click("Confirm delete");
    await testing.waitFor(() => expect(host.view.getByText(/Moved “first” to \.studio\/trash\/book_synthetic\/stamp-first\.md/)).toBeDefined());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(target, { fileName: "first.md", hash: "c".repeat(64) });
    expect(list.mock.calls.length).toBeGreaterThan(1);
  });

  test("delete opens with focus on Cancel and cancelling returns focus to the same row without dispatching", async () => {
    const remove = mock(async () => ({ trashedAt: `.studio/trash/${target.bookId}/stamp.md` }));
    const host = setup({ api: { ...setupApi(), delete: remove } });
    await host.loaded();
    const origin = required(host.view.getAllByRole("button", { name: "Delete record" })[1]);
    host.focus("Delete record", 1);
    host.click("Delete record", 1);
    expect(document.activeElement).toBe(host.view.getByRole("button", { name: "Cancel delete" }));
    expect(host.view.getByRole("button", { name: "Confirm delete" })).toBeDefined();
    expect(remove).not.toHaveBeenCalled();
    host.click("Cancel delete");
    expect(document.activeElement).toBe(origin);
    expect(host.view.queryByRole("button", { name: "Confirm delete" })).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  test.each(["nearest row", "reused filename", "changed hash", "no unchanged neighbor", "empty list", "later focus", "reopened visit"] as const)("hands off confirmed delete focus with %s", async (scenario) => {
    const pending = deferred<{ trashedAt: string }>();
    const refreshed = deferred<HistoryListing>();
    const remove = mock(() => pending.promise);
    const first = record("first");
    const second = record("second");
    const third = record("third");
    const empty = scenario === "empty list";
    const initial = empty ? listing(second) : listing(first, second, third);
    const list = mock(async (): Promise<HistoryListing> =>
      list.mock.calls.length === 1 || scenario === "reopened visit" ? initial : refreshed.promise);
    const host = setup({ api: { ...setupApi(), list, delete: remove } });
    await host.loaded();
    host.click("Delete record", empty ? 0 : 1);
    host.focus("Confirm delete");
    host.click("Confirm delete");
    expect(document.activeElement).toBe(host.view.getByRole("heading", { name: "Saved history" }));
    expect(remove).toHaveBeenCalledTimes(1);
    const snapshotLabel = host.view.getByLabelText("Snapshot label");
    if (scenario === "reopened visit") {
      host.click("Close");
      host.update({ open: false });
      host.update({ open: true });
      await host.loaded();
      const later = host.view.getByLabelText("Snapshot label");
      later.focus();
      await settle(() => pending.resolve({ trashedAt: `.studio/trash/${target.bookId}/stamp-second.md` }));
      expect(document.activeElement).toBe(later);
      expect(host.view.queryByText(/Moved “second”/)).toBeNull();
      expect(list).toHaveBeenCalledTimes(2);
      return;
    }
    await settle(() => pending.resolve({ trashedAt: `.studio/trash/${target.bookId}/stamp-second.md` }));
    expect(host.view.getByText("Loading history…")).toBeDefined();
    expect(document.activeElement).toBe(host.view.getByRole("heading", { name: "Saved history" }));
    if (scenario === "later focus") snapshotLabel.focus();
    const newId = { ...third, meta: { ...third.meta, id: "hist_replacement" } };
    const changedHash = { ...third, hash: "e".repeat(64) };
    const renamed = { ...third, fileName: "renamed.md" };
    const records = {
      "nearest row": [first, third],
      "reused filename": [first, newId],
      "changed hash": [first, changedHash],
      "no unchanged neighbor": [renamed],
      "empty list": [],
      "later focus": [first, third]
    }[scenario];
    await settle(() => refreshed.resolve(listing(...records)));
    expect(host.view.queryByText("second")).toBeNull();
    const openButtons = host.view.queryAllByRole("button", { name: "Open record" });
    const next = {
      "nearest row": openButtons[1],
      "reused filename": openButtons[0],
      "changed hash": openButtons[0],
      "no unchanged neighbor": host.view.getByRole("button", { name: "Refresh history" }),
      "empty list": host.view.getByRole("button", { name: "Refresh history" }),
      "later focus": snapshotLabel
    }[scenario];
    expect(document.activeElement).toBe(required(next));
    expect(host.view.getByText(/Moved “second”.*restored from the trash/)).toBeDefined();
  });

  test.each(["keep Refresh focus", "move to Snapshot label"] as const)("can %s while the delete reload is held", async (choice) => {
    const pending = deferred<{ trashedAt: string }>();
    const refreshed = deferred<HistoryListing>();
    const remove = mock(() => pending.promise);
    const list = mock(() => list.mock.calls.length === 1 ? Promise.resolve(listing(record())) : refreshed.promise);
    const host = setup({ api: { ...setupApi(), list, delete: remove } });
    await host.loaded();
    host.click("Delete record");
    host.focus("Confirm delete");
    host.click("Confirm delete");
    const refresh = host.view.getByRole("button", { name: "Refresh history" }) as HTMLButtonElement;
    refresh.focus();
    const onBlur = mock(() => {});
    refresh.addEventListener("blur", onBlur);
    expect(refresh.getAttribute("aria-disabled")).toBeNull();
    await settle(() => pending.resolve({ trashedAt: `.studio/trash/${target.bookId}/stamp-first.md` }));
    expect(host.view.getByText("Loading history…")).toBeDefined();
    expect(document.activeElement).toBe(refresh);
    expect(refresh.disabled).toBe(false);
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect(refresh.tabIndex).toBe(-1);
    host.click("Refresh history");
    expect(list).toHaveBeenCalledTimes(2);
    const later = choice === "keep Refresh focus" ? refresh : host.view.getByLabelText("Snapshot label");
    await settle(() => later.focus());
    expect(document.activeElement).toBe(later);
    expect(host.view.getByText("Loading history…")).toBeDefined();
    if (later !== refresh) {
      expect(refresh.disabled).toBe(true);
      expect(refresh.getAttribute("aria-disabled")).toBeNull();
      host.click("Refresh history");
      expect(list).toHaveBeenCalledTimes(2);
    }
    await settle(() => refreshed.resolve(listing()));
    expect(document.activeElement).toBe(later);
    expect(onBlur).toHaveBeenCalledTimes(choice === "keep Refresh focus" ? 0 : 1);
    expect(refresh.disabled).toBe(false);
    expect(refresh.getAttribute("aria-disabled")).toBeNull();
    expect(refresh.tabIndex).toBe(0);
    expect(list).toHaveBeenCalledTimes(2);
    await settle(() => host.click("Refresh history"));
    expect(list).toHaveBeenCalledTimes(3);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test("an intent offers no delete control", async () => {
    const remove = mock(async () => ({ trashedAt: `.studio/trash/${target.bookId}/stamp.md` }));
    const intent = record("intent", "");
    intent.meta = { ...intent.meta, kind: "intent", state: "prepared", selected: { fileName: "chosen.md", id: "hist_chosen0", hash: "a".repeat(64) }, safety: { fileName: "safety.md", id: "hist_safety0", hash: "b".repeat(64) }, intendedBodyHash: "d".repeat(64) };
    const host = setup({ api: { ...setupApi(), list: async () => listing(intent), delete: remove } });
    await host.loaded();
    expect(host.view.queryByRole("button", { name: "Delete record" })).toBeNull();
    expect(host.view.getByText("Restore intents are kept for recovery and cannot be deleted.")).toBeDefined();
  });

  test.each(["Cancel delete", "Snapshot label"] as const)("a refused delete stays beside confirmation while focus is on %s", async (destination) => {
    const pending = deferred<{ trashedAt: string }>();
    const remove = mock(() => pending.promise);
    const list = mock(async () => listing(record(), record("second")));
    const host = setup({ api: { ...setupApi(), list, delete: remove } });
    await host.loaded();
    const listed = list.mock.calls.length;
    host.click("Delete record");
    host.focus("Confirm delete");
    host.click("Confirm delete");
    const label = host.view.getByLabelText("Snapshot label");
    if (destination === "Snapshot label") label.focus();
    await settle(() => pending.reject(new Error("A restore intent uses this record. It is kept for recovery; nothing was moved.")));
    const alert = await host.view.findByRole("alert");
    expect(alert.textContent).toMatch(/A restore intent uses this record/);
    const cancel = host.view.getByRole("button", { name: "Cancel delete" });
    expect(document.activeElement).toBe(destination === "Cancel delete" ? cancel : label);
    expect(cancel.closest("li")?.contains(alert)).toBe(true);
    expect(cancel.getAttribute("aria-describedby")).toBe(alert.id);
    expect(cancel.closest("li")?.contains(host.view.getByRole("button", { name: "Confirm delete" }))).toBe(true);
    expect(host.view.queryByText(/Moved “first”/)).toBeNull();
    expect(host.view.getAllByRole("button", { name: "Delete record" }).length).toBeGreaterThan(0);
    expect(list.mock.calls.length).toBe(listed);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test("a trash address outside this book is not reported as a moved record", async () => {
    const remove = mock(async () => ({ trashedAt: "/tmp/outside.md" }));
    const host = setup({ api: { ...setupApi(), delete: remove } });
    await host.loaded();
    host.click("Delete record");
    host.click("Confirm delete");
    await testing.waitFor(() => expect(host.view.getByText(/Delete was not confirmed.*did not confirm a record/)).toBeDefined());
    expect(host.view.queryByText(/Moved “first”/)).toBeNull();
  });

  test("Escape returns keyboard focus to the opener", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Show history";
    document.body.append(opener);
    opener.focus();
    const host = setup();
    await host.loaded();
    const label = host.view.getByLabelText("Snapshot label");
    label.focus();
    testing.fireEvent.keyDown(label, { key: "Escape", code: "Escape" });
    await testing.waitFor(() => expect(host.view.queryByRole("dialog")).toBeNull());
    await testing.waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });
});

describe("chapter history delete host adapter", () => {
  const visit = { viewId: target.viewId, current: () => true };
  type DeleteChannel = (input: { bookId: string; chapterId: string; fileName: string; hash: string }) => Promise<Result<{ trashedAt: string }>>;
  function client(remove?: DeleteChannel) {
    return {
      list: mock(async () => ({ ok: true as const, data: listing(record()) })),
      read: mock(async () => ({ ok: true as const, data: record() })),
      compare: mock(async () => ({ ok: true as const, data: comparison() })),
      capture: mock(async () => ({ ok: true as const, data: record() })),
      ...(remove ? { delete: remove } : {})
    };
  }

  test("a host without a delete channel exposes no delete method", () => {
    const api = createChapterHistoryApi(client(), visit);
    expect(api.delete).toBeUndefined();
  });

  test("delete forwards only the listed address and raw hash and unwraps the trash address", async () => {
    const remove = mock(async () => ({ ok: true as const, data: { trashedAt: `.studio/trash/${target.bookId}/stamp-first.md` } }));
    const api = createChapterHistoryApi(client(remove), visit);
    if (!api.delete) throw new Error("Expected the adapter to expose delete");
    const result = await api.delete(target, { fileName: "first.md", hash: "c".repeat(64) });
    expect(remove).toHaveBeenCalledWith({ bookId: target.bookId, chapterId: target.chapterId, fileName: "first.md", hash: "c".repeat(64) });
    expect(result).toEqual({ trashedAt: `.studio/trash/${target.bookId}/stamp-first.md` });
  });

  test("a refusal keeps its author-facing message and a stale visit never dispatches", async () => {
    const remove = mock(async () => ({ ok: false as const, error: { code: "preserved", message: "A restore intent uses this record. It is kept for recovery; nothing was moved." } }));
    const api = createChapterHistoryApi(client(remove), visit);
    if (!api.delete) throw new Error("Expected the adapter to expose delete");
    await expect(api.delete(target, { fileName: "first.md", hash: "c".repeat(64) })).rejects.toThrow("nothing was moved");
    expect(remove).toHaveBeenCalledTimes(1);
    await expect(api.delete({ ...target, viewId: "another-visit" }, { fileName: "first.md", hash: "c".repeat(64) })).rejects.toThrow("another visit");
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe("chapter history restore host adapter", () => {
  const visit = { viewId: target.viewId, current: () => true };
  const chapter: Chapter = {
    ...chapterMetaSchema.parse({
      id: target.chapterId, title: "Synthetic chapter", order: 1,
      createdAt: "2026-11-07T10:00:00.000Z", updatedAt: "2026-11-07T11:00:00.000Z"
    }),
    version: 9, content: "Restored body.\n", path: "0001-synthetic-chapter.md", wordCount: 2, hash: "e".repeat(64)
  };
  const safety = record("safety");
  safety.meta = { ...safety.meta, kind: "safety", label: "Before restoration" };
  const intent = record("intent", "");
  intent.meta = {
    ...intent.meta, kind: "intent", state: "applied",
    selected: { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) },
    safety: { fileName: safety.fileName, id: safety.meta.id, hash: safety.hash },
    intendedBodyHash: "d".repeat(64)
  };
  const saved: HistoryMutationResult = { status: "saved", chapter, intent, safety, finalized: true };
  const recovered: HistoryRecovery = { status: "restore-matches", undoAvailable: true, intent, current: chapter };
  type RestoreChannel = (input: { bookId: string; chapterId: string; selected: HistoryReference; source: { status: "saved"; version: number; hash: string } }) => Promise<Result<HistoryMutationResult>>;
  type UndoChannel = (input: { bookId: string; chapterId: string; intent: HistoryReference; source: { status: "saved"; version: number; hash: string } }) => Promise<Result<HistoryMutationResult>>;
  type ReconcileChannel = (input: { bookId: string; chapterId: string; fileName: string }) => Promise<Result<HistoryRecovery>>;
  function client(restore?: RestoreChannel, undo?: UndoChannel, reconcile?: ReconcileChannel) {
    return {
      list: mock(async () => ({ ok: true as const, data: listing(record()) })),
      read: mock(async () => ({ ok: true as const, data: record() })),
      compare: mock(async () => ({ ok: true as const, data: comparison() })),
      capture: mock(async () => ({ ok: true as const, data: record() })),
      ...(restore ? { restore } : {}),
      ...(undo ? { undo } : {}),
      ...(reconcile ? { reconcile } : {})
    };
  }

  test("a host without restore channels exposes no restore-family methods", () => {
    const api = createChapterHistoryApi(client(), visit);
    expect(api.restore).toBeUndefined();
    expect(api.undo).toBeUndefined();
    expect(api.reconcile).toBeUndefined();
  });

  test("each present channel stays present independently", () => {
    const restore = mock(async () => ({ ok: true as const, data: saved }));
    const api = createChapterHistoryApi(client(restore), visit);
    expect(api.restore).toBeDefined();
    expect(api.undo).toBeUndefined();
    expect(api.reconcile).toBeUndefined();
  });

  test("restore forwards only the scope plus the selected reference and saved source", async () => {
    const restore = mock(async () => ({ ok: true as const, data: saved }));
    const api = createChapterHistoryApi(client(restore), visit);
    if (!api.restore) throw new Error("Expected the adapter to expose restore");
    const selected = { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) };
    const source = { status: "saved" as const, version: 8, hash: "b".repeat(64) };
    const result = await api.restore(target, { bookId: target.bookId, chapterId: target.chapterId, selected, source });
    expect(restore).toHaveBeenCalledWith({ bookId: target.bookId, chapterId: target.chapterId, selected, source });
    expect(result).toBe(saved);
  });

  test("undo forwards only the scope plus the intent reference and saved source", async () => {
    const undo = mock(async () => ({ ok: true as const, data: saved }));
    const api = createChapterHistoryApi(client(undefined, undo), visit);
    if (!api.undo) throw new Error("Expected the adapter to expose undo");
    const reference = { fileName: intent.fileName, id: intent.meta.id, hash: intent.hash };
    const source = { status: "saved" as const, version: 9, hash: "e".repeat(64) };
    const result = await api.undo(target, { bookId: target.bookId, chapterId: target.chapterId, intent: reference, source });
    expect(undo).toHaveBeenCalledWith({ bookId: target.bookId, chapterId: target.chapterId, intent: reference, source });
    expect(result).toBe(saved);
  });

  test("reconcile forwards only the scope plus the intent file name", async () => {
    const reconcile = mock(async () => ({ ok: true as const, data: recovered }));
    const api = createChapterHistoryApi(client(undefined, undefined, reconcile), visit);
    if (!api.reconcile) throw new Error("Expected the adapter to expose reconcile");
    const result = await api.reconcile(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: intent.fileName });
    expect(reconcile).toHaveBeenCalledWith({ bookId: target.bookId, chapterId: target.chapterId, fileName: intent.fileName });
    expect(result).toBe(recovered);
  });

  test("an ok:false refusal throws with its host code preserved on every restore-family method", async () => {
    const refusal = { ok: false as const, error: { code: "saved-source-required", message: "Save this chapter before restoring history. Unsaved text or a failed save is still held." } };
    const restore = mock(async () => refusal);
    const undo = mock(async () => refusal);
    const reconcile = mock(async () => refusal);
    const api = createChapterHistoryApi(client(restore, undo, reconcile), visit);
    if (!api.restore || !api.undo || !api.reconcile) throw new Error("Expected the adapter to expose the restore family");
    const reference = { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) };
    const source = { status: "saved" as const, version: 8, hash: "b".repeat(64) };
    for (const call of [
      () => api.restore!(target, { bookId: target.bookId, chapterId: target.chapterId, selected: reference, source }),
      () => api.undo!(target, { bookId: target.bookId, chapterId: target.chapterId, intent: reference, source }),
      () => api.reconcile!(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: "intent.md" })
    ]) {
      const error = await call().then(() => { throw new Error("Expected the refusal to throw."); }, (thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(refusal.error.message);
      expect((error as { code?: unknown }).code).toBe("saved-source-required");
    }
    expect(restore).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  test("a rejected client promise propagates code-less on every restore-family method", async () => {
    const failure = new Error("The host did not answer.");
    const restore = mock(async () => { throw failure; });
    const undo = mock(async () => { throw failure; });
    const reconcile = mock(async () => { throw failure; });
    const api = createChapterHistoryApi(client(restore, undo, reconcile), visit);
    if (!api.restore || !api.undo || !api.reconcile) throw new Error("Expected the adapter to expose the restore family");
    const reference = { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) };
    const source = { status: "saved" as const, version: 8, hash: "b".repeat(64) };
    for (const call of [
      () => api.restore!(target, { bookId: target.bookId, chapterId: target.chapterId, selected: reference, source }),
      () => api.undo!(target, { bookId: target.bookId, chapterId: target.chapterId, intent: reference, source }),
      () => api.reconcile!(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: "intent.md" })
    ]) {
      const error = await call().then(() => { throw new Error("Expected the rejection to propagate."); }, (thrown: unknown) => thrown);
      expect(error).toBe(failure);
      expect("code" in (error as object)).toBe(false);
    }
  });

  test("a stale visit never dispatches the restore family", async () => {
    const restore = mock(async () => ({ ok: true as const, data: saved }));
    const undo = mock(async () => ({ ok: true as const, data: saved }));
    const reconcile = mock(async () => ({ ok: true as const, data: recovered }));
    const api = createChapterHistoryApi(client(restore, undo, reconcile), visit);
    if (!api.restore || !api.undo || !api.reconcile) throw new Error("Expected the adapter to expose the restore family");
    const stale = { ...target, viewId: "another-visit" };
    const reference = { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) };
    const source = { status: "saved" as const, version: 8, hash: "b".repeat(64) };
    await expect(api.restore(stale, { bookId: target.bookId, chapterId: target.chapterId, selected: reference, source })).rejects.toThrow("another visit");
    await expect(api.undo(stale, { bookId: target.bookId, chapterId: target.chapterId, intent: reference, source })).rejects.toThrow("another visit");
    await expect(api.reconcile(stale, { bookId: target.bookId, chapterId: target.chapterId, fileName: "intent.md" })).rejects.toThrow("another visit");
    expect(restore).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });
});

function setupApi(): ChapterHistoryDialogProps["api"] {
  return {
    list: mock(async () => listing(record(), record("second"))),
    read: mock(async (_target, input) => record(input.fileName.replace(".md", ""))),
    compare: mock(async (_target, input) => comparison(record(input.fileName.replace(".md", "")))),
    capture: mock(async (_target, input) => ({ ...record("kept"), meta: { ...record("kept").meta, label: input.label.trim(), sourceVersion: input.source.version, sourceHash: input.source.hash } }))
  };
}

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected synthetic test element.");
  return value;
}

const RESTORED_CONTENT = record().content;

function restoredChapter(version: number, hash: string, content = RESTORED_CONTENT): Chapter {
  return {
    ...chapterMetaSchema.parse({
      id: target.chapterId, title: "Synthetic chapter", order: 1,
      createdAt: "2026-11-07T10:00:00.000Z", updatedAt: "2026-11-07T11:00:00.000Z"
    }),
    version, content, path: "0001-synthetic-chapter.md", wordCount: 2, hash
  };
}

function safetyRecord(): StoredHistoryRecord {
  const safety = record("safety", "Current saved body.\n");
  safety.meta = { ...safety.meta, kind: "safety", label: "Before restoration" };
  return safety;
}

function intentRecord(name = "intent", state: "prepared" | "applied" | "undone" = "applied"): StoredHistoryRecord {
  const intent = record(name, "");
  intent.meta = {
    ...intent.meta, kind: "intent", state,
    selected: { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) },
    safety: { fileName: "safety.md", id: "hist_safety000", hash: "c".repeat(64) },
    intendedBodyHash: "d".repeat(64),
    ...(state === "applied" ? { result: { version: 9, hash: "e".repeat(64) } } : {}),
    ...(state === "undone" ? { result: { version: 9, hash: "e".repeat(64) }, undoResult: { version: 10, hash: "f".repeat(64) } } : {})
  };
  return intent;
}

function savedMutation(chapter: Chapter, finalized: boolean): HistoryMutationResult {
  return { status: "saved", chapter, intent: intentRecord(), safety: safetyRecord(), finalized };
}

function conflictMutation(savedAs: string): HistoryMutationResult {
  return {
    status: "conflict",
    conflict: {
      bookId: target.bookId, chapterId: target.chapterId, chapterTitle: "Synthetic chapter",
      savedAs, reason: "newer-version", diskVersion: 10, localVersion: 9
    }
  };
}

function canceledMutation(): HistoryMutationResult {
  return { status: "canceled" };
}

function failedMutation(message: string): HistoryMutationResult {
  return { status: "failed", stage: "safety", code: "io", message };
}

function uncertainMutation(message: string, withIntent = true): HistoryMutationResult {
  return {
    status: "uncertain", stage: "chapter", code: "io", message,
    ...(withIntent ? { intent: intentRecord(), safety: safetyRecord() } : {})
  };
}

function recoveryFor(status: HistoryRecovery["status"], undoAvailable: boolean, current?: Chapter): HistoryRecovery {
  return { status, undoAvailable, intent: intentRecord(), ...(current ? { current } : {}) };
}

function comparisonAs(snapshot: StoredHistoryRecord, version: number, hash: string, content: string): HistoryComparison {
  return {
    basis: "saved",
    snapshot,
    current: { bookId: target.bookId, chapterId: target.chapterId, version, hash, content },
    equal: snapshot.content === content
  };
}

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

async function compareFirst(host: ReturnType<typeof setup>): Promise<void> {
  host.click("Compare saved text");
  await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Restore this snapshot" })).toBeDefined());
}

async function confirmRestore(host: ReturnType<typeof setup>): Promise<void> {
  host.click("Restore this snapshot");
  await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Restore snapshot" })).toBeDefined());
  await testing.waitFor(() => expect(document.activeElement?.textContent).toBe("Confirm restore"));
}

describe("chapter history restore dialog happy path", () => {
  test("confirmation binds the compare identity and dispatches the exact restore input", async () => {
    const chapter = restoredChapter(9, "e".repeat(64));
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => savedMutation(chapter, true));
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, restore }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    // The confirmation names the snapshot label, its capture time, the saved version, and the
    // safety copy the current saved text becomes.
    const section = required(host.view.getByRole("button", { name: "Restore snapshot" }).closest("section"));
    const confirmation = testing.within(section);
    expect(confirmation.getByText(/“first” kept/)).toBeDefined();
    expect(confirmation.getByText("2026-11-07T10:00:00.000Z")).toBeDefined();
    expect(confirmation.getByText(/will replace the current saved text \(version 8\)/)).toBeDefined();
    expect(confirmation.getByText(/kept as a “Before restoration” snapshot/)).toBeDefined();

    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText(/Restored “first”/)).toBeDefined());
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith(target, {
      bookId: target.bookId,
      chapterId: target.chapterId,
      source: { status: "saved", version: 8, hash: "b".repeat(64) },
      selected: { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) }
    });
    expect(host.view.getByText("Restored “first”. Your previous saved text is kept as “Before restoration”.")).toBeDefined();
    await testing.waitFor(() => expect(document.activeElement?.textContent).toBe("Undo restore"));
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledWith(chapter);
    // The terminal refresh ran, and the restore status survived it.
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(host.view.getByText(/Restored “first”/)).toBeDefined();
    expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined();
  });

  test("an unfinalized save reconciles once automatically and offers Undo only when available", async () => {
    for (const undoAvailable of [true, false]) {
      const chapter = restoredChapter(9, "e".repeat(64));
      const list = mock(async () => listing(record(), record("second")));
      const restore = mock(async () => savedMutation(chapter, false));
      const reconcile = mock(async () => recoveryFor("restore-matches", undoAvailable, chapter));
      const onRestored = mock(() => {});
      const host = setup({ api: { ...setupApi(), list, restore, reconcile }, onRestored });
      await host.loaded();
      await compareFirst(host);
      await confirmRestore(host);
      host.click("Restore snapshot");
      await testing.waitFor(() => expect(host.view.getByText(/Restored “first”/)).toBeDefined());
      await testing.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
      expect(reconcile).toHaveBeenCalledWith(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: "intent.md" });
      // The automatic reconcile never resyncs the editor again: the saved result already did.
      expect(onRestored).toHaveBeenCalledTimes(1);
      expect(onRestored).toHaveBeenCalledWith(chapter);
      await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      expect(reconcile).toHaveBeenCalledTimes(1);
      if (undoAvailable) {
        expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined();
      } else {
        expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
      }
      testing.cleanup();
    }
  });

  test("a finalized undo shows the undo copy and never re-offers Undo restore", async () => {
    const restored = restoredChapter(9, "e".repeat(64));
    const undone = restoredChapter(10, "f".repeat(64), "Current saved body.\n");
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => savedMutation(restored, true));
    const undo = mock(async () => savedMutation(undone, true));
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, restore, undo }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
    host.click("Undo restore");
    await testing.waitFor(() => expect(host.view.getByText(/^Undone\./)).toBeDefined());
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith(target, {
      bookId: target.bookId,
      chapterId: target.chapterId,
      intent: { fileName: "intent.md", id: "hist_intent000", hash: "c".repeat(64) },
      source: { status: "saved", version: 9, hash: "e".repeat(64) }
    });
    expect(host.view.getByText("Undone. The chapter is back to the text from before the restoration.")).toBeDefined();
    expect(host.view.queryByText(/Restored “first”/)).toBeNull();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    expect(onRestored).toHaveBeenCalledTimes(2);
    expect(onRestored).toHaveBeenNthCalledWith(1, restored);
    expect(onRestored).toHaveBeenNthCalledWith(2, undone);
    // The undo's own terminal refresh ran, and the spent intent stays spent.
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    await testing.waitFor(() => expect(document.activeElement?.textContent).toBe("Undo result"));
  });

  test("an unfinalized undo follows the same reconcile rule for Undo restore", async () => {
    for (const undoAvailable of [true, false]) {
      const restored = restoredChapter(9, "e".repeat(64));
      const undone = restoredChapter(10, "f".repeat(64), "Current saved body.\n");
      const list = mock(async () => listing(record(), record("second")));
      const restore = mock(async () => savedMutation(restored, true));
      const undo = mock(async () => savedMutation(undone, false));
      const reconcile = mock(async () => recoveryFor("restore-matches", undoAvailable, undone));
      const onRestored = mock(() => {});
      const host = setup({ api: { ...setupApi(), list, restore, undo, reconcile }, onRestored });
      await host.loaded();
      await compareFirst(host);
      await confirmRestore(host);
      host.click("Restore snapshot");
      await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
      expect(reconcile).not.toHaveBeenCalled();
      host.click("Undo restore");
      await testing.waitFor(() => expect(host.view.getByText(/^Undone\./)).toBeDefined());
      await testing.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
      expect(reconcile).toHaveBeenCalledWith(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: "intent.md" });
      expect(onRestored).toHaveBeenCalledTimes(2);
      await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
      expect(reconcile).toHaveBeenCalledTimes(1);
      if (undoAvailable) {
        expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined();
      } else {
        expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
      }
      testing.cleanup();
    }
  });

  test("a source change clears the compare and withdraws the restore offer", async () => {
    const restore = mock(async () => savedMutation(restoredChapter(9, "e".repeat(64)), true));
    const host = setup({ api: { ...setupApi(), restore } });
    await host.loaded();
    await compareFirst(host);
    host.update({ state: { ...clean(), dirty: true } });
    await testing.waitFor(() => expect(host.view.getByText(/Compare again to review the current saved text/)).toBeDefined());
    expect(host.view.queryByRole("button", { name: "Restore this snapshot" })).toBeNull();

    // An open confirmation closes instead of dispatching against a moved source.
    host.update({ state: { ...clean(), revision: 2 } });
    host.click("Compare saved text");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Restore this snapshot" })).toBeDefined());
    await confirmRestore(host);
    host.update({ state: { ...clean(), revision: 3, dirty: true } });
    await testing.waitFor(() => expect(host.view.queryByRole("button", { name: "Restore snapshot" })).toBeNull());
    expect(restore).not.toHaveBeenCalled();
  });
});

describe("chapter history restore dialog result states", () => {
  test("a stale restore names the kept conflict copy and offers no further action", async () => {
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => conflictMutation("conflicts/first.md"));
    const host = setup({ api: { ...setupApi(), list, restore } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText(/nothing was overwritten/)).toBeDefined());
    expect(host.view.getByText("The chapter changed while restoring, so nothing was overwritten. The snapshot text was kept as a conflict copy at conflicts/first.md.")).toBeDefined();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    expect(host.view.queryByRole("button", { name: "Review recovery" })).toBeNull();
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  test("a stale undo uses the undo wording for its kept conflict copy", async () => {
    const restored = restoredChapter(9, "e".repeat(64));
    const restore = mock(async () => savedMutation(restored, true));
    const undo = mock(async () => conflictMutation("conflicts/first.md"));
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), restore, undo }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
    host.click("Undo restore");
    await testing.waitFor(() => expect(host.view.getByText(/the undo was not applied/)).toBeDefined());
    expect(host.view.getByText("The chapter changed since the restoration, so the undo was not applied. The text from before the restoration was kept as a conflict copy at conflicts/first.md.")).toBeDefined();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  test("cancel before dispatch calls nothing and returns to compare", async () => {
    const restore = mock(async () => savedMutation(restoredChapter(9, "e".repeat(64)), true));
    const host = setup({ api: { ...setupApi(), restore } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Cancel");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Restore this snapshot" })).toBeDefined());
    expect(restore).not.toHaveBeenCalled();
    expect(host.view.getByText("Saved-text comparison · first")).toBeDefined();
    expect(host.view.queryByText("Restore result")).toBeNull();
  });

  test("a canceled result reports without changing anything", async () => {
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => canceledMutation());
    const host = setup({ api: { ...setupApi(), list, restore } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText("Restore canceled. The chapter was not changed.")).toBeDefined());
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  test("a canceled undo reports in the undo words", async () => {
    const restored = restoredChapter(9, "e".repeat(64));
    const restore = mock(async () => savedMutation(restored, true));
    const undo = mock(async () => canceledMutation());
    const host = setup({ api: { ...setupApi(), restore, undo } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
    host.click("Undo restore");
    await testing.waitFor(() => expect(host.view.getByText("Undo canceled. The chapter was not changed.")).toBeDefined());
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
  });

  test("a failed result shows the core message", async () => {
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => failedMutation("The safety snapshot could not be written. The chapter was not changed."));
    const host = setup({ api: { ...setupApi(), list, restore } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText(/The safety snapshot could not be written/)).toBeDefined());
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  test("a permission-required restore failure shows the core message without Undo or Review recovery", async () => {
    const message = "The restore intent could not be written because the library folder is not writable. The chapter was not changed.";
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async (): Promise<HistoryMutationResult> => ({
      status: "failed", stage: "intent", code: "permission-required", message
    }));
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, restore }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText(message)).toBeDefined());
    const result = testing.within(host.view.getByRole("region", { name: "Restore outcome" }));
    expect(result.getByRole("heading", { name: "Restore result" })).toBeDefined();
    expect(result.getByText(message)).toBeDefined();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    expect(host.view.queryByRole("button", { name: "Review recovery" })).toBeNull();
    expect(host.view.queryByText(/canceled/i)).toBeNull();
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith(target, {
      bookId: target.bookId,
      chapterId: target.chapterId,
      source: { status: "saved", version: 8, hash: "b".repeat(64) },
      selected: { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) }
    });
    expect(onRestored).not.toHaveBeenCalled();
  });

  test("a storage-full undo failure shows the core message in the undo result and does not re-offer Undo restore", async () => {
    const restored = restoredChapter(9, "e".repeat(64));
    const message = "The chapter file could not be written because the library is out of space. The undo was not applied.";
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => savedMutation(restored, true));
    const undo = mock(async (): Promise<HistoryMutationResult> => ({
      status: "failed", stage: "chapter", code: "io", message
    }));
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, restore, undo }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
    expect(list).toHaveBeenCalledTimes(2);
    host.click("Undo restore");
    await testing.waitFor(() => expect(host.view.getByText(message)).toBeDefined());
    const result = testing.within(host.view.getByRole("region", { name: "Restore outcome" }));
    expect(result.getByRole("heading", { name: "Undo result" })).toBeDefined();
    expect(result.getByText(message)).toBeDefined();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    expect(result.queryByRole("button", { name: "Review recovery" })).toBeNull();
    expect(host.view.queryByText(/canceled/i)).toBeNull();
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith(target, {
      bookId: target.bookId,
      chapterId: target.chapterId,
      intent: { fileName: "intent.md", id: "hist_intent000", hash: "c".repeat(64) },
      source: { status: "saved", version: 9, hash: "e".repeat(64) }
    });
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledWith(restored);
  });

  test("uncertain offers Review recovery and renders each reconcile status distinctly", async () => {
    const copies: Array<[HistoryRecovery["status"], string]> = [
      ["base-matches", "The chapter still holds the earlier text."],
      ["restore-matches", "The restoration reached the chapter."],
      ["undo-matches", "The undo was already applied."],
      ["changed", "The chapter changed since the restoration."],
      ["uncertain", "The restoration could not be confirmed."],
      ["unavailable", "The restore record is unavailable."]
    ];
    for (const [status, copy] of copies) {
      const chapter = restoredChapter(9, "e".repeat(64));
      const restore = mock(async () => uncertainMutation("The chapter write could not be confirmed. Review recovery before any further action."));
      const reconcile = mock(async () => recoveryFor(status, status === "restore-matches", status === "unavailable" ? undefined : chapter));
      const onRestored = mock(() => {});
      const host = setup({ api: { ...setupApi(), restore, reconcile }, onRestored });
      await host.loaded();
      await compareFirst(host);
      await confirmRestore(host);
      host.click("Restore snapshot");
      await testing.waitFor(() => expect(host.view.getByText(/could not be confirmed/)).toBeDefined());
      expect(host.view.getAllByRole("button", { name: "Review recovery" })).toHaveLength(1);
      host.click("Review recovery");
      await testing.waitFor(() => expect(host.view.getByText(copy)).toBeDefined());
      expect(reconcile).toHaveBeenCalledWith(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: "intent.md" });
      if (status === "restore-matches" || status === "undo-matches") {
        expect(onRestored).toHaveBeenCalledWith(chapter);
      } else {
        expect(onRestored).not.toHaveBeenCalled();
      }
      if (status === "restore-matches") {
        expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined();
      } else {
        expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
      }
      expect(host.view.queryByText(/canceled/i)).toBeNull();
      testing.cleanup();
    }
  });

  test("a reconcile throw lands in the error region and changes nothing", async () => {
    let lists = 0;
    const list = mock(async () => {
      lists += 1;
      return listing(record(), record("second"));
    });
    const restore = mock(async () => uncertainMutation("The chapter write could not be confirmed. Review recovery before any further action."));
    const reconcile = mock(async () => { throw new Error("The intent could not be read."); });
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, restore, reconcile }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText(/could not be confirmed/)).toBeDefined());
    await testing.waitFor(() => expect(lists).toBe(2));
    host.click("Review recovery");
    await testing.waitFor(() => expect(host.view.getByText("The intent could not be read.")).toBeDefined());
    expect(lists).toBe(2);
    expect(onRestored).not.toHaveBeenCalled();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
  });

  test("a saved-source-required throw takes the gate path without re-listing", async () => {
    const message = "Save this chapter before restoring history. Unsaved text or a failed save is still held.";
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => { throw codedError("saved-source-required", message); });
    const host = setup({ api: { ...setupApi(), list, restore } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText(message)).toBeDefined());
    expect(list).toHaveBeenCalledTimes(1);
    // The compare the author confirmed is untouched: no refresh ran.
    expect(host.view.getByRole("button", { name: "Restore this snapshot" })).toBeDefined();
    expect(host.view.getByText("Saved-text comparison · first")).toBeDefined();
  });

  test("a code-less throw takes the uncertain path and binds the single new intent", async () => {
    const fresh = intentRecord("recovered");
    const list = mock(async () => listing(record(), record("second"), fresh));
    list.mockImplementationOnce(async () => listing(record(), record("second")));
    const restore = mock(async () => { throw new Error("The host did not answer."); });
    const reconcile = mock(async () => recoveryFor("restore-matches", false, restoredChapter(9, "e".repeat(64))));
    const host = setup({ api: { ...setupApi(), list, restore, reconcile } });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByText("The host did not answer.")).toBeDefined());
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith(target, {
      bookId: target.bookId,
      chapterId: target.chapterId,
      source: { status: "saved", version: 8, hash: "b".repeat(64) },
      selected: { fileName: "first.md", id: "hist_first000", hash: "c".repeat(64) }
    });
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    // Bound automatically: the outcome offers Review recovery for the one new intent, and the
    // intent row offers its own. The last one in the page is the outcome's.
    await testing.waitFor(() => expect(host.view.getAllByRole("button", { name: "Review recovery" })).toHaveLength(2));
    const outcome = testing.within(host.view.getByRole("region", { name: "Restore outcome" }));
    expect(outcome.getAllByRole("button", { name: "Review recovery" })).toHaveLength(1);
    const reviews = host.view.getAllByRole("button", { name: "Review recovery" });
    testing.fireEvent.click(required(reviews.at(-1)));
    await testing.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    expect(reconcile).toHaveBeenCalledWith(target, { bookId: target.bookId, chapterId: target.chapterId, fileName: fresh.fileName });
    expect(host.view.queryByText(/canceled/i)).toBeNull();
  });

  test("a code-less undo throw reports in the undo region, re-lists once and never re-offers Undo restore", async () => {
    const restored = restoredChapter(9, "e".repeat(64));
    const message = "The undo response was lost before it reached the app.";
    const list = mock(async () => listing(record(), record("second")));
    const restore = mock(async () => savedMutation(restored, true));
    const undo = mock(async () => { throw new Error(message); });
    // A recovery that would offer Undo is never consulted on this throw path.
    const reconcile = mock(async () => recoveryFor("restore-matches", true, restored));
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, restore, undo, reconcile }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
    expect(list).toHaveBeenCalledTimes(2);
    host.click("Undo restore");
    await testing.waitFor(() => expect(host.view.getByText(message)).toBeDefined());
    const result = testing.within(host.view.getByRole("region", { name: "Restore outcome" }));
    expect(result.getByRole("heading", { name: "Undo result" })).toBeDefined();
    expect(result.getByText(message)).toBeDefined();
    expect(result.getByRole("status").textContent).toBe("Find the restore intent in the history list and choose Review recovery to check what was kept.");
    expect(host.view.queryByText(/canceled/i)).toBeNull();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith(target, {
      bookId: target.bookId,
      chapterId: target.chapterId,
      intent: { fileName: "intent.md", id: "hist_intent000", hash: "c".repeat(64) },
      source: { status: "saved", version: 9, hash: "e".repeat(64) }
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledWith(restored);
  });

  test("zero or several new intents direct the author to the intent record in the list", async () => {
    // Zero new intents: the same listing comes back.
    {
      const list = mock(async () => listing(record(), record("second")));
      const restore = mock(async () => { throw new Error("The host did not answer."); });
      const host = setup({ api: { ...setupApi(), list, restore, reconcile: mock(async () => recoveryFor("changed", false)) } });
      await host.loaded();
      await compareFirst(host);
      await confirmRestore(host);
      host.click("Restore snapshot");
      await testing.waitFor(() => expect(host.view.getByText(/Find the restore intent in the history list/)).toBeDefined());
      expect(host.view.queryByRole("button", { name: "Review recovery" })).toBeNull();
      testing.cleanup();
    }
    // Several new intents: no automatic binding either, and the per-record controls are the way back in.
    {
      const first = intentRecord("recovered-a");
      const second = intentRecord("recovered-b");
      const list = mock(async () => listing(record(), first, second));
      list.mockImplementationOnce(async () => listing(record(), record("second")));
      const restore = mock(async () => { throw new Error("The host did not answer."); });
      const reconcile = mock(async () => recoveryFor("changed", false));
      const host = setup({ api: { ...setupApi(), list, restore, reconcile } });
      await host.loaded();
      await compareFirst(host);
      await confirmRestore(host);
      host.click("Restore snapshot");
      await testing.waitFor(() => expect(host.view.getByText(/Find the restore intent in the history list/)).toBeDefined());
      expect(host.view.getAllByRole("button", { name: "Review recovery" })).toHaveLength(2);
      testing.cleanup();
    }
  });

  test.each(["Undo restore", "Close"])("keeps the Restore result in place and focus on %s through automatic re-compare", async (focusTarget) => {
    const chapter = restoredChapter(9, "e".repeat(64));
    const snapshot = record();
    snapshot.meta.label = "W".repeat(200);
    const savedListing = listing(snapshot, record("second"));
    const restoreGate = deferred<HistoryMutationResult>();
    const listGate = deferred<HistoryListing>();
    let lists = 0;
    const list = mock(async () => {
      lists += 1;
      return lists === 1 ? savedListing : listGate.promise;
    });
    const compareGate = deferred<HistoryComparison>();
    let compares = 0;
    const compare = mock(async () => {
      compares += 1;
      return compares === 1 ? comparison(snapshot) : compareGate.promise;
    });
    const restore = mock(() => restoreGate.promise);
    const onRestored = mock(() => {});
    const host = setup({ api: { ...setupApi(), list, compare, restore }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    const dialog = host.view.getByRole("dialog", { name: "Chapter history" });
    host.click("Restore snapshot");
    const result = await host.view.findByRole("region", { name: "Restore outcome" });
    const status = testing.within(result).getByRole("status");
    expect(host.view.getAllByText("Restoring the snapshot…")).toEqual([status]);
    expect(host.view.getByRole("dialog", { name: "Chapter history" })).toBe(dialog);
    expect(host.view.queryAllByRole("region", { name: "Confirm restore" })).toHaveLength(0);
    expect(testing.within(result).queryAllByRole("button", { name: "Undo restore" })).toHaveLength(0);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();
    await settle(() => restoreGate.resolve(savedMutation(chapter, true)));
    const undo = await testing.within(result).findByRole("button", { name: "Undo restore" }) as HTMLButtonElement;
    await testing.waitFor(() => expect(document.activeElement).toBe(undo));
    expect(undo.disabled).toBe(false);
    expect(result.compareDocumentPosition(host.view.getByRole("region", { name: "History records" })))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The re-list runs without author input; Restore is gone with the cleared detail until the
    // re-compare settles.
    await testing.waitFor(() => expect(lists).toBe(2));
    expect(host.view.queryByRole("button", { name: "Restore this snapshot" })).toBeNull();
    await settle(() => listGate.resolve(savedListing));
    await testing.waitFor(() => expect(compares).toBe(2));
    expect(host.view.queryByRole("button", { name: "Restore this snapshot" })).toBeNull();
    expect(host.view.getByText("Comparing saved text…")).toBeDefined();
    const focused = host.view.getByRole("button", { name: focusTarget });
    if (focused !== undo) focused.focus();
    // The parent propagates the restored saved token; the expected rebind survives it.
    host.update({ state: { ...clean(), revision: 2, saved: { version: 9, hash: "e".repeat(64) } } });
    await settle(() => compareGate.resolve(comparisonAs(snapshot, 9, "e".repeat(64), snapshot.content)));
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Restore this snapshot" })).toBeDefined());
    expect(host.view.getByRole("region", { name: "Restore outcome" })).toBe(result);
    expect(testing.within(result).getByRole("button", { name: "Undo restore" })).toBe(undo);
    expect(result.compareDocumentPosition(host.view.getByRole("region", { name: "Selected history record" })))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(document.activeElement).toBe(focused);
    expect(testing.within(result).getByRole("status")).toBe(status);
    expect(status.textContent).toBe(`Restored “${snapshot.meta.label}”. Your previous saved text is kept as “Before restoration”.`);
    expect(onRestored).toHaveBeenCalledTimes(1);
  });
});

describe("chapter history restore dialog availability", () => {
  test("no restore control without the restore-family api", async () => {
    const list = mock(async () => listing(record(), intentRecord()));
    const host = setup({ api: { ...setupApi(), list } });
    await host.loaded();
    host.click("Compare saved text");
    await testing.waitFor(() => expect(host.view.getByText("Saved-text comparison · first")).toBeDefined());
    expect(host.view.queryByRole("button", { name: "Restore this snapshot" })).toBeNull();
    expect(host.view.queryByRole("button", { name: "Review recovery" })).toBeNull();
    expect(host.view.queryByRole("button", { name: "Undo restore" })).toBeNull();
  });

  for (const [flag, reason] of [
    ["dirty", "Save or discard the unsaved draft in the editor before restoring a snapshot."],
    ["pending", "Wait for the pending save to finish before restoring a snapshot."],
    ["conflict", "Resolve the chapter conflict in the editor before restoring a snapshot."],
    ["failed", "Resolve the failed save in the editor before restoring a snapshot."]
  ] as const) {
    test(`restore is disabled with its own reason while ${flag}`, async () => {
      const restore = mock(async () => savedMutation(restoredChapter(9, "e".repeat(64)), true));
      const host = setup({ state: { ...clean(), [flag]: true }, api: { ...setupApi(), restore } });
      await host.loaded();
      host.click("Compare saved text");
      await testing.waitFor(() => expect(host.view.getByText("Saved-text comparison · first")).toBeDefined());
      const button = host.view.getByRole("button", { name: "Restore this snapshot" }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(host.view.getByText(reason)).toBeDefined();
      expect(restore).not.toHaveBeenCalled();
    });
  }
});

describe("chapter history restore dialog late results", () => {
  test("a restore resolving after close changes nothing and never calls onRestored", async () => {
    const pending = deferred<HistoryMutationResult>();
    const restore = mock(() => pending.promise);
    const onRestored = mock(() => {});
    const onClose = mock(() => {});
    const host = setup({ api: { ...setupApi(), restore }, onRestored, onClose });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    host.click("Close");
    expect(onClose).toHaveBeenCalledTimes(1);
    await settle(() => pending.resolve(savedMutation(restoredChapter(9, "e".repeat(64)), true)));
    expect(onRestored).not.toHaveBeenCalled();
    expect(host.view.queryByRole("dialog")).toBeNull();
  });

  test("a restore resolving after the visit retired changes nothing", async () => {
    const pending = deferred<HistoryMutationResult>();
    const restore = mock(() => pending.promise);
    const onRestored = mock(() => {});
    const list = mock(async () => listing(record(), record("second")));
    const host = setup({ api: { ...setupApi(), list, restore }, onRestored });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    // A navigation ABA retires the visit: the session remounts and lists afresh.
    host.update({ target: { ...target, viewId: "visit-2" } });
    await testing.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await settle(() => pending.resolve(savedMutation(restoredChapter(9, "e".repeat(64)), true)));
    expect(onRestored).not.toHaveBeenCalled();
    expect(host.view.queryByText("Restore result")).toBeNull();
    expect(host.view.queryByText(/Restored “first”/)).toBeNull();
  });

  test("an undo resolving after close never calls onRestored", async () => {
    const pending = deferred<HistoryMutationResult>();
    const restore = mock(async () => savedMutation(restoredChapter(9, "e".repeat(64)), true));
    const undo = mock(() => pending.promise);
    const onRestored = mock(() => {});
    const onClose = mock(() => {});
    const host = setup({ api: { ...setupApi(), restore, undo }, onRestored, onClose });
    await host.loaded();
    await compareFirst(host);
    await confirmRestore(host);
    host.click("Restore snapshot");
    await testing.waitFor(() => expect(host.view.getByRole("button", { name: "Undo restore" })).toBeDefined());
    expect(onRestored).toHaveBeenCalledTimes(1);
    host.click("Undo restore");
    await testing.waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
    host.click("Close");
    expect(onClose).toHaveBeenCalledTimes(1);
    await settle(() => pending.resolve(savedMutation(restoredChapter(10, "f".repeat(64), "Current saved body.\n"), true)));
    expect(onRestored).toHaveBeenCalledTimes(1);
  });
});
