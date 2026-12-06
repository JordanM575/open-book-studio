/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let SyncSection!: typeof import("@ai-book-studio/app/components/SyncSection").SyncSection;

beforeAll(async () => {
  testing = await mountDom();
  ({ SyncSection } = await import("@ai-book-studio/app/components/SyncSection"));
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => {
  testing.cleanup();
  delete (globalThis as unknown as { window: { studio?: unknown } }).window.studio;
});

function renderSection(extra: Record<string, unknown> = {}) {
  const calls: { save: unknown[][]; check: unknown[][]; close: unknown[][]; notice: unknown[][] } = {
    save: [],
    check: [],
    close: [],
    notice: []
  };
  testing.render(
    React.createElement(SyncSection, {
      deviceName: "studio-mac",
      settings: { checkIntervalMinutes: 15, lastScanAt: "2026-11-03T12:00:00.000Z" },
      unsupported: false,
      busy: false,
      onSaveInterval: async (...args: unknown[]) => void calls.save.push(args),
      onCheck: async () => {
        calls.check.push([]);
        return { dirty: false };
      },
      onCloseSettings: () => void calls.close.push([]),
      onNotice: (...args: unknown[]) => void calls.notice.push(args),
      ...extra
    })
  );
  return { body: testing.within(document.body), calls };
}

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
  message: "This location is ready. The studio will use it when you work with this library.",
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

function stubLocationHealth(result: unknown) {
  const locationHealth = mock(() => Promise.resolve(result));
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
    library: { locationHealth }
  };
  return { locationHealth };
}

/**
 * Spec 016 T007: the sync settings section. The copy names the folder provider, never an
 * account, and the interval editor refuses anything outside the main-process range.
 */
describe("sync settings section", () => {
  test("shows the device, the last scan and the provider copy", async () => {
    const { body } = renderSection();
    await body.findByTestId("sync-device");
    expect(body.getByTestId("sync-device").textContent).toContain("studio-mac");
    expect(body.getByTestId("sync-last-scan").textContent).toContain("Last checked");
    expect(body.getByText(/not a studio account/i)).toBeDefined();
  });

  test("saving a new interval sends minutes", async () => {
    const { body, calls } = renderSection();
    const input = (await body.findByTestId("sync-interval")) as HTMLInputElement;
    expect(input.value).toBe("15");
    testing.fireEvent.change(input, { target: { value: "30" } });
    testing.fireEvent.click(body.getByTestId("sync-interval-save"));
    await testing.waitFor(() => expect(calls.save).toEqual([[30]]));
  });

  test("an out-of-range interval keeps the save disabled", async () => {
    const { body } = renderSection();
    const input = (await body.findByTestId("sync-interval")) as HTMLInputElement;
    testing.fireEvent.change(input, { target: { value: "0" } });
    expect((body.getByTestId("sync-interval-save") as HTMLButtonElement).disabled).toBe(true);
    testing.fireEvent.change(input, { target: { value: "5000" } });
    expect((body.getByTestId("sync-interval-save") as HTMLButtonElement).disabled).toBe(true);
  });

  test("a clean check says everything matches and stays open", async () => {
    const { body, calls } = renderSection();
    await body.findByTestId("sync-check");
    testing.fireEvent.click(body.getByTestId("sync-check"));
    await body.findByTestId("sync-checked-note");
    expect(body.getByTestId("sync-checked-note").textContent).toBe("Everything matches.");
    expect(calls.close).toEqual([]);
  });

  test("a dirty check closes settings for the review", async () => {
    const { body, calls } = renderSection({
      onCheck: async () => {
        calls.check.push([]);
        return { dirty: true };
      }
    });
    await body.findByTestId("sync-check");
    testing.fireEvent.click(body.getByTestId("sync-check"));
    await testing.waitFor(() => expect(calls.close).toHaveLength(1));
  });

  test("an unsupported shell hides the interval editor", async () => {
    const { body } = renderSection({ unsupported: true, settings: null });
    await body.findByText(/lives in the desktop app/i);
    expect(body.queryByTestId("sync-interval")).toBeNull();
  });
});

/**
 * Spec 028 T005: the settings half of the location health line. It uses the same derived health
 * and copy as the library list; a failed check reports through onNotice and leaves no stale line.
 */
describe("sync section location health", () => {
  test("a ready location shows the derived label and copy", async () => {
    stubLocationHealth({ ok: true, data: READY });
    const { body, calls } = renderSection();
    await body.findByTestId("location-health");
    const line = body.getByTestId("location-health");
    expect(line.textContent).toContain("Ready");
    expect(line.textContent).toContain("·");
    expect(line.textContent).toContain("This location is ready.");
    expect(calls.notice).toEqual([]);
  });

  test("a danger state marks the label destructive and names the count", async () => {
    stubLocationHealth({ ok: true, data: NOT_DOWNLOADED });
    const { body } = renderSection();
    await body.findByTestId("location-health");
    const line = body.getByTestId("location-health");
    expect(line.textContent).toContain("Not downloaded");
    expect(line.textContent).toContain("2 files are still online-only");
    const label = line.querySelector("span");
    expect(label?.className).toContain("text-destructive");
  });

  test("a failed check reports through onNotice and leaves no line", async () => {
    stubLocationHealth({ ok: false, error: { code: "io", message: "Scan failed." } });
    const { body, calls } = renderSection();
    await testing.waitFor(() => expect(calls.notice).toHaveLength(1));
    expect((calls.notice[0] as [Error])[0].message).toBe("Scan failed.");
    expect(body.queryByTestId("location-health")).toBeNull();
  });

  test("switching libraries clears the old health and reloads for the new folder", async () => {
    // Choosing a folder does not remount Settings: only the library identity changes. The old
    // line must disappear at once and an in-flight answer from the previous folder must be ignored.
    let calls = 0;
    let finishSecond!: (value: unknown) => void;
    const secondRead = new Promise<unknown>((resolve) => {
      finishSecond = resolve;
    });
    const locationHealth = mock(() => {
      calls += 1;
      return calls === 1 ? Promise.resolve({ ok: true, data: READY }) : secondRead;
    });
    (globalThis as unknown as { window: { studio: unknown } }).window.studio = {
      library: { locationHealth }
    };
    const props = {
      deviceName: "studio-mac",
      settings: { checkIntervalMinutes: 15, lastScanAt: "2026-11-03T12:00:00.000Z" },
      unsupported: false,
      busy: false,
      onSaveInterval: async () => {},
      onCheck: async () => ({ dirty: false }),
      onCloseSettings: () => {},
      onNotice: () => {},
      libraryRoot: "/books/first"
    };
    const result = testing.render(React.createElement(SyncSection, props));
    const body = testing.within(document.body);
    await body.findByTestId("location-health");
    expect(body.getByTestId("location-health").textContent).toContain("Ready");
    expect(calls).toBe(1);

    result.rerender(React.createElement(SyncSection, { ...props, libraryRoot: "/books/second" }));
    expect(body.queryByTestId("location-health")).toBeNull();
    expect(calls).toBe(2);

    finishSecond({ ok: true, data: NOT_DOWNLOADED });
    await body.findByTestId("location-health");
    expect(body.getByTestId("location-health").textContent).toContain("Not downloaded");
  });
});
