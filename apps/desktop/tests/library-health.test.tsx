/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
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

describe("Library archive controls", () => {
  for (const action of ["export", "import"] as const) {
    test(`keeps ${action} focusable while dispatching only one held archive request`, async () => {
      const view = renderLibrary(stubStudio(async () => ({ ok: true, data: READY })));
      await view.findByTestId("location-health");
      const active = view.getByTestId<HTMLButtonElement>(`${action}-archive`);
      const peer = view.getByTestId<HTMLButtonElement>(action === "export" ? "import-archive" : "export-archive");
      const next = view.getByRole("button", { name: "Settings" });
      const reply = Promise.withResolvers<{ ok: true; data: null }>();
      const dispatch = mock(() => {
        // A competing action can fire before React commits its disabled state.
        if (dispatch.mock.calls.length === 1) {
          active.click();
          peer.click();
        }
        return reply.promise;
      });
      const competing = mock(async () => ({ ok: true as const, data: null }));
      window.studio.library.exportArchive = action === "export" ? dispatch : competing;
      window.studio.library.importArchive = action === "import" ? dispatch : competing;

      active.focus();
      testing.act(() => active.click());
      expect(document.activeElement).toBe(active);
      expect(active.disabled).toBe(false);
      expect(active.getAttribute("aria-disabled")).toBe("true");
      expect(peer.disabled).toBe(true);
      testing.act(() => {
        active.click();
        peer.click();
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(competing).not.toHaveBeenCalled();

      next.focus();
      await testing.act(async () => reply.resolve({ ok: true, data: null }));
      expect(document.activeElement).toBe(next);
      expect(active.hasAttribute("aria-disabled")).toBe(false);
      expect(peer.disabled).toBe(false);
      await testing.act(async () => peer.click());
      expect(competing).toHaveBeenCalledTimes(1);
    });
  }
});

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
