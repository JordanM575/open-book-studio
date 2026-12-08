/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { ArchiveExportSummary, Result } from "@ai-book-studio/core/ipc";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let LibraryView!: typeof import("@ai-book-studio/app/views/LibraryView").LibraryView;

beforeAll(async () => {
  testing = await mountDom();
  ({ LibraryView } = await import("@ai-book-studio/app/views/LibraryView"));
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/**
 * Spec 028 T005: the library list shows the location health line. The line
 * carries the derived state label and author copy; a failed check reports
 * through onNotice and leaves no stale line behind.
 */

interface HealthData {
  state: string;
  label: string;
  count: number;
  severity: "info" | "warning" | "danger";
  message: string;
  action: { id: string; label: string; safe: true };
}

const READY: HealthData = {
  state: "ready",
  label: "Ready",
  count: 0,
  severity: "info",
  message: "This location is ready.",
  action: { id: "continue", label: "Continue working", safe: true }
};

const NOT_DOWNLOADED: HealthData = {
  state: "not-downloaded",
  label: "Not downloaded",
  count: 2,
  severity: "danger",
  message: "2 files are still online-only. The studio cannot read them; open them to download before editing.",
  action: { id: "download-files", label: "Open files to download", safe: true }
};

function stubStudio(locationHealth: () => Promise<unknown>) {
  const onNotice = mock((_error: unknown) => {});
  const onOpenBook = mock((_bookId: string) => {});
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    platform: "darwin",
    books: { listWithIssues: mock(() => Promise.resolve({ ok: true, data: { books: [], bookReadIssues: [] } })) },
    library: {
      importLegacy: mock(() => Promise.resolve({ ok: true, data: null })),
      exportArchive: mock(() => Promise.resolve({ ok: true, data: null })),
      importArchive: mock(() => Promise.resolve({ ok: true, data: null })),
      locationHealth,
      reveal: mock(() => Promise.resolve({ ok: true, data: null }))
    }
  };
  return { onNotice, onOpenBook };
}

function renderLibrary(
  mocks: { onNotice: ReturnType<typeof mock>; onOpenBook: ReturnType<typeof mock> },
  root = "/tmp/studio-library"
) {
  testing.render(
    React.createElement(LibraryView, {
      library: { root, deviceId: "device_test000001", deviceName: "Test device" },
      theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
      onOpenBook: mocks.onOpenBook,
      onChooseLibrary: () => {},
      onLibraryImported: () => {},
      onNotice: mocks.onNotice
    })
  );
  return testing.within(document.body);
}

describe("library location health line", () => {
  test("a ready location shows the state label and copy", async () => {
    const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
    renderLibrary(mocks);

    await testing.waitFor(() => {
      expect(testing.within(document.body).getByTestId("location-health")).toBeTruthy();
    });
    const line = testing.within(document.body).getByTestId("location-health");
    expect(line.textContent).toContain("Ready");
    expect(line.textContent).toContain("This location is ready.");
    expect(mocks.onNotice).not.toHaveBeenCalled();
  });

  test("a danger state marks the label destructive and names the count", async () => {
    const mocks = stubStudio(() => Promise.resolve({ ok: true, data: NOT_DOWNLOADED }));
    renderLibrary(mocks);

    await testing.waitFor(() => {
      expect(testing.within(document.body).getByTestId("location-health")).toBeTruthy();
    });
    const line = testing.within(document.body).getByTestId("location-health");
    expect(line.textContent).toContain("Not downloaded");
    expect(line.textContent).toContain("2 files are still online-only");
    const label = line.querySelector("span");
    expect(label?.className).toContain("text-destructive");
  });

  test("a failed check reports through onNotice and leaves no line", async () => {
    const mocks = stubStudio(() =>
      Promise.resolve({ ok: false, error: { code: "io", message: "Scan failed." } })
    );
    const view = renderLibrary(mocks);

    await testing.waitFor(() => expect(mocks.onNotice).toHaveBeenCalled());
    expect(view.queryByTestId("location-health")).toBeNull();
  });

  test("switching libraries refreshes the line instead of keeping the old state", async () => {
    const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
    const rendered = testing.render(
      React.createElement(LibraryView, {
        library: { root: "/tmp/first", deviceId: "device_test000001", deviceName: "Test device" },
        theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
        onOpenBook: mocks.onOpenBook,
        onChooseLibrary: () => {},
        onLibraryImported: () => {},
        onNotice: mocks.onNotice
      })
    );
    await testing.waitFor(() => {
      expect(testing.within(document.body).getByTestId("location-health")).toBeTruthy();
    });

    (globalThis as unknown as { window: { studio: { library: { locationHealth: unknown } } } }).window.studio.library.locationHealth =
      () => Promise.resolve({ ok: true, data: NOT_DOWNLOADED });
    rendered.rerender(
      React.createElement(LibraryView, {
        library: { root: "/tmp/second", deviceId: "device_test000001", deviceName: "Test device" },
        theme: { choice: "light" as const, set: () => {}, cycle: () => {} },
        onOpenBook: mocks.onOpenBook,
        onChooseLibrary: () => {},
        onLibraryImported: () => {},
        onNotice: mocks.onNotice
      })
    );

    await testing.waitFor(() => {
      const line = testing.within(document.body).queryByTestId("location-health");
      if (!line?.textContent?.includes("Not downloaded")) throw new Error("health line has not refreshed yet");
    });
  });
});

test("a settled Library result keeps its keyboard visit when it stops scrolling", async () => {
  const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
  window.studio.platform = "linux";
  const longName = `${"archive".repeat(30)}.zip`;
  const archive = (path: string): Result<ArchiveExportSummary> => ({
    ok: true,
    data: { path, entryCount: 1, expandedBytes: 10 }
  });
  let completeExport!: (reply: Result<ArchiveExportSummary>) => void;
  const exportArchive = mock(() => new Promise<Result<ArchiveExportSummary>>(resolve => {
    completeExport = resolve;
  }));
  window.studio.library.exportArchive = exportArchive;
  const view = renderLibrary(mocks);
  const exportButton = view.getByRole("button", { name: "Export archive…" });
  const newBook = view.getAllByRole("button", { name: "New book" })[0]!;
  const settle = (name: string) => testing.act(async () => completeExport(archive(name)));

  testing.fireEvent.click(exportButton);
  await settle("first.zip");
  const result = view.getByRole("region", { name: "Library operation result" });
  // Supply only the two sizes happy-dom cannot measure for the rendered result.
  Object.defineProperties(result, {
    clientHeight: { value: 80 },
    scrollHeight: { get: () => result.textContent?.includes(longName) ? 200 : 80 }
  });

  testing.fireEvent.click(exportButton);
  await settle(longName);
  expect(result.tabIndex).toBe(0);
  result.focus();
  expect(document.activeElement).toBe(result);
  result.scrollTop = 120;

  testing.fireEvent.click(exportButton);
  await settle("short.zip");
  expect(result.textContent).toBe("Exported 1 file to short.zip.");
  expect(document.activeElement).toBe(result);
  expect(result.getAttribute("tabindex")).toBe("-1");
  expect(result.scrollTop).toBe(0);

  newBook.focus();
  testing.fireEvent.click(exportButton);
  await settle(longName);
  expect(result.tabIndex).toBe(0);
  expect(document.activeElement).toBe(newBook);
  testing.fireEvent.click(exportButton);
  await settle("final.zip");
  expect(result.textContent).toBe("Exported 1 file to final.zip.");
  expect(document.activeElement).toBe(newBook);
  expect(result.getAttribute("tabindex")).toBe("-1");
  expect(mocks.onNotice).not.toHaveBeenCalled();
});

test("a new identical Library result resets its scroll only when an export completes", async () => {
  const mocks = stubStudio(() => Promise.resolve({ ok: true, data: READY }));
  window.studio.platform = "linux";
  let completeExport!: (reply: Result<ArchiveExportSummary | null>) => void;
  window.studio.library.exportArchive = () => new Promise(resolve => {
    completeExport = resolve;
  });
  const view = renderLibrary(mocks);
  const exportButton = view.getByTestId("export-archive");
  const basename = `${"archive".repeat(30)}.zip`;
  const message = `Exported 48 files to ${basename}.`;
  const region = { name: "Library operation result" };
  const settle = (folder?: string) => testing.act(async () => completeExport({
    ok: true,
    data: folder ? { path: `${folder}/${basename}`, entryCount: 48, expandedBytes: 480 } : null
  }));

  testing.fireEvent.click(exportButton);
  await settle("/tmp/first");
  const result = view.getByRole("region", region);
  expect(result.textContent).toBe(message);
  result.focus();
  result.scrollTop = 26;

  testing.fireEvent.click(exportButton);
  expect(result.scrollTop).toBe(26);
  await settle();
  expect(result.textContent).toBe(message);
  expect(result.scrollTop).toBe(26);
  expect(document.activeElement).toBe(result);

  testing.fireEvent.click(exportButton);
  expect(result.scrollTop).toBe(26);
  await settle("/tmp/second");
  expect(view.getByRole("region", region)).toBe(result);
  expect(result.textContent).toBe(message);
  expect(document.activeElement).toBe(result);
  expect(result.scrollTop).toBe(0);
  expect(mocks.onNotice).not.toHaveBeenCalled();
});
