/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";
import { buildMetadata } from "@ai-book-studio/core/build";
import type { BuildMetadata } from "@ai-book-studio/core/build";
import type { Result } from "@ai-book-studio/core/ipc";
import type { ConnectionSummary, CredentialStatus } from "@ai-book-studio/core/providers/types";
import type { StorageSummary } from "@ai-book-studio/core/library/storage";

let testing!: typeof import("@testing-library/react/pure");
let SettingsDialog!: typeof import("@ai-book-studio/app/components/SettingsDialog").SettingsDialog;

beforeAll(async () => {
  testing = await mountDom();
  ({ SettingsDialog } = await import("@ai-book-studio/app/components/SettingsDialog"));
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/**
 * Spec 009 T002: the unsigned path identifies itself in About. The dialog reads
 * the real build metadata shape, so the row the tester sees is the status the
 * app reports — not a hard-coded label.
 */
function mockStudio(info: Result<BuildMetadata>, connectionStorageAvailable = false) {
  const platform = info.ok ? info.data.platform : "web";
  const studio = {
    platform,
    providers: { list: mock(async () => ({ ok: true, data: [] })) },
    connections: {
      list: mock(async (): Promise<Result<ConnectionSummary[]>> => ({ ok: true, data: [] })),
      status: mock(async (): Promise<Result<CredentialStatus>> => ({
        ok: true,
        data: {
          available: connectionStorageAvailable,
          backend: platform === "web" ? "Browser origin storage" : "Protected storage",
          detail: "",
          connections: 0
        }
      })),
      startOpenRouter: mock(async () => ({ ok: true, data: null })),
      test: mock(async () => ({ ok: true, data: { message: "Synthetic." } }))
    },
    library: { current: mock(async () => ({ ok: true, data: null })) },
    app: { info: mock(async () => info) },
    voice: {
      connections: mock(async () => ({ ok: true, data: [] })),
      speakers: mock(async () => ({
        ok: true,
        data: { available: false, connectionLabel: null, endpoint: null, model: null, voices: [] }
      }))
    }
  };
  (globalThis as unknown as { window: { studio: unknown } }).window.studio = studio;
  return studio;
}

function renderSettings(libraryRoot?: string, storage?: StorageSummary) {
  testing.render(
    React.createElement(SettingsDialog, {
      open: true,
      onOpenChange: () => {},
      onNotice: () => {},
      theme: { choice: "light" as const, set: () => {} },
      ...(libraryRoot ? { libraryRoot } : {}),
      storage
    })
  );
}

describe("Settings destination focus", () => {
  test("all explicit destinations focus within one Settings visit without repeating its configured reads", async () => {
    const studio = mockStudio({ ok: true, data: buildMetadata("desktop", { platform: "darwin", arch: "arm64" }) });
    const onNotice = mock((_error: unknown) => {});
    const setTheme = mock(() => {});
    const props = {
      onOpenChange: () => {}, onNotice,
      theme: { choice: "light" as const, set: setTheme }
    };
    const mounted = testing.render(React.createElement(SettingsDialog, { open: true, ...props }));
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(studio.voice.speakers).toHaveBeenCalledTimes(1));
    await testing.act(async () => {});
    const dialog = view.getByRole("dialog", { name: "Settings" });
    const targets = [
      ["appearance", "Appearance"], ["library", "Library"], ["providers", "Provider connections"]
    ] as const;
    const regions = targets.map(([, label]) => testing.within(dialog).getByRole("region", { name: label }));
    expect(regions.every((region) => region.getAttribute("tabindex") === "-1")).toBe(true);
    expect(regions.every((region) => region !== document.activeElement)).toBe(true);
    const initialReads = [
      studio.app.info, studio.library.current, studio.providers.list, studio.connections.list,
      studio.connections.status, studio.voice.speakers
    ].map((read) => read.mock.calls.length);
    const scrolls = regions.map((region) => spyOn(region, "scrollIntoView"));
    try {
      for (const [index, [section, label]] of targets.entries()) {
        mounted.rerender(React.createElement(SettingsDialog, { open: true, section, ...props }));
        const destination = testing.within(dialog).getByRole("region", { name: label });
        expect(destination === regions[index]).toBe(true);
        await testing.waitFor(() => expect(document.activeElement === destination).toBe(true));
        const scroll = scrolls[index];
        if (!scroll) throw new Error("Missing destination scroll spy");
        expect(scroll).toHaveBeenCalledTimes(1);
        expect(scroll).toHaveBeenCalledWith({ block: "start" });
      }
      expect([
        studio.app.info, studio.library.current, studio.providers.list, studio.connections.list,
        studio.connections.status, studio.voice.speakers
      ].map((read) => read.mock.calls.length)).toEqual(initialReads);
      expect(studio.connections.startOpenRouter).not.toHaveBeenCalled();
      expect(studio.connections.test).not.toHaveBeenCalled();
      expect(setTheme).not.toHaveBeenCalled();
      expect(onNotice).not.toHaveBeenCalled();

      // Own only the existing destination's 80ms timer. All other timers remain real.
      const focusTimers: Pick<Window, "setTimeout" | "clearTimeout"> = window;
      const schedule = focusTimers.setTimeout.bind(focusTimers);
      const clear = focusTimers.clearTimeout.bind(focusTimers);
      const pendingFocus = new Map<number, () => void>();
      let nextFocusTimer = -1;
      const scheduleFocus = spyOn(focusTimers, "setTimeout").mockImplementation((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (delay !== 80 || typeof handler !== "function") return schedule(handler, delay, ...args);
        const id = nextFocusTimer--;
        pendingFocus.set(id, () => { handler(...args); });
        return id;
      });
      const clearFocus = spyOn(focusTimers, "clearTimeout").mockImplementation((id?: number) => {
        if (typeof id === "number" && pendingFocus.delete(id)) return;
        clear(id);
      });
      try {
        mounted.rerender(React.createElement(SettingsDialog, { open: true, section: "appearance", ...props }));
        expect(pendingFocus.size).toBe(1);
        mounted.rerender(React.createElement(SettingsDialog, { open: false, section: "appearance", ...props }));
        expect(pendingFocus.size).toBe(0);
        mounted.rerender(React.createElement(SettingsDialog, { open: true, ...props }));
        const reopened = view.getByRole("dialog", { name: "Settings" });
        // Advance the controlled timers synchronously. Testing Library async queries
        // mistake a setTimeout spy for an active fake clock; no asynchronous wait is needed here.
        testing.act(() => {
          for (const [id, callback] of pendingFocus) {
            pendingFocus.delete(id);
            callback();
          }
        });
        expect(pendingFocus.size).toBe(0);
        expect(targets.every(([, label]) =>
          testing.within(reopened).getByRole("region", { name: label }) !== document.activeElement)).toBe(true);

        // A newer navigator choice in this same physical visit owns focus,
        // even if a canceled contextual callback was already queued.
        const inside = testing.within(reopened);
        const select = inside.getByRole("combobox", { name: "Jump to Settings section" });
        const go = inside.getByRole("button", { name: "Go to selected Settings section" });
        const appearance = inside.getByRole("region", { name: "Appearance" });
        const providers = inside.getByRole("region", { name: "Provider connections" });
        const about = inside.getByRole("region", { name: "About" });
        const appearanceScroll = spyOn(appearance, "scrollIntoView");
        const providerScroll = spyOn(providers, "scrollIntoView");
        const aboutScroll = spyOn(about, "scrollIntoView");
        try {
          mounted.rerender(React.createElement(SettingsDialog, { open: true, section: "appearance", ...props }));
          expect(pendingFocus.size).toBe(1);
          const stale = [...pendingFocus.values()][0];
          if (!stale) throw new Error("Missing exact contextual timer");
          select.focus();
          testing.fireEvent.change(select, { target: { value: "about" } });
          expect(pendingFocus.size).toBe(0);
          testing.fireEvent.click(go);
          expect(document.activeElement).toBe(about);
          expect(aboutScroll).toHaveBeenCalledTimes(1);
          testing.act(() => stale());
          expect(appearanceScroll).not.toHaveBeenCalled();
          expect(document.activeElement).toBe(about);

          mounted.rerender(React.createElement(SettingsDialog, { open: true, section: "providers", ...props }));
          expect(pendingFocus.size).toBe(1);
          const staleKey = [...pendingFocus.values()][0];
          if (!staleKey) throw new Error("Missing exact contextual keyboard timer");
          go.focus();
          testing.fireEvent.keyDown(go, { key: "Tab" });
          expect(pendingFocus.size).toBe(0);
          testing.act(() => staleKey());
          expect(providerScroll).not.toHaveBeenCalled();
          expect(document.activeElement).toBe(go);
          expect(studio.connections.startOpenRouter).not.toHaveBeenCalled();
          expect(studio.connections.test).not.toHaveBeenCalled();
          expect(setTheme).not.toHaveBeenCalled();
          expect(onNotice).not.toHaveBeenCalled();
        } finally {
          appearanceScroll.mockRestore();
          providerScroll.mockRestore();
          aboutScroll.mockRestore();
        }
      } finally {
        pendingFocus.clear();
        clearFocus.mockRestore();
        scheduleFocus.mockRestore();
      }
    } finally {
      for (const scroll of scrolls) scroll.mockRestore();
      testing.cleanup();
    }
  });
});

describe("Settings section navigator", () => {
  test("jumps to every named section without remounting the unsaved key or repeating reads", async () => {
    const studio = mockStudio({ ok: true, data: buildMetadata("web", { platform: "web", arch: "unknown", webCapabilities: { folderAccess: true, browserStorage: true, connectionStorage: true } }) }, true);
    renderSettings();
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(studio.voice.speakers).toHaveBeenCalledTimes(1));
    await testing.act(async () => {});
    const dialog = view.getByRole("dialog", { name: "Settings" });
    const inside = testing.within(dialog);
    const select = inside.getByRole("combobox", { name: "Jump to Settings section" }) as HTMLSelectElement;
    const go = inside.getByRole("button", { name: "Go to selected Settings section" });
    const done = inside.getByRole("button", { name: "Done" });
    const footer = done.closest('[data-slot="dialog-footer-frame"]');
    expect(footer?.contains(select)).toBe(true);
    expect(footer?.contains(go)).toBe(true);
    expect(go.className).toContain("min-h-11");
    expect(done.className).toContain("min-h-11");
    const categories = [
      ["appearance", "Appearance"], ["providers", "Provider connections"],
      ["connections", "Your connections"], ["voice", "Voice"],
      ["otherProviders", "Other providers"], ["addKey", "Add a key"],
      ["library", "Library"], ["about", "About"]
    ] as const;
    const regions = categories.map(([, label]) => inside.getByRole("region", { name: label }));
    expect(Array.from(select.options).map((option) => option.value)).toEqual(categories.map(([id]) => id));
    const key = inside.getByLabelText("API key") as HTMLInputElement;
    const label = inside.getByLabelText("Connection label") as HTMLInputElement;
    testing.fireEvent.input(key, { target: { value: "synthetic-not-a-real-key" } });
    testing.fireEvent.input(label, { target: { value: "Synthetic label" } });
    const initialReads = [
      studio.app.info, studio.library.current, studio.providers.list, studio.connections.list,
      studio.connections.status, studio.voice.speakers
    ].map((read) => read.mock.calls.length);
    const scrolls = regions.map((region) => spyOn(region, "scrollIntoView"));
    try {
      for (const [index, [id, name]] of categories.entries()) {
        select.focus();
        testing.fireEvent.change(select, { target: { value: id } });
        expect(document.activeElement === select).toBe(true);
        expect(scrolls[index]?.mock.calls.length).toBe(0);
        testing.fireEvent.click(go);
        const destination = inside.getByRole("region", { name });
        expect(destination === regions[index]).toBe(true);
        expect(document.activeElement === destination).toBe(true);
        expect(scrolls[index]).toHaveBeenCalledWith({ block: "start" });
        expect(inside.getByLabelText("API key") === key).toBe(true);
        expect(inside.getByLabelText("Connection label") === label).toBe(true);
        expect(key.value === "synthetic-not-a-real-key").toBe(true);
        expect(label.value).toBe("Synthetic label");
        expect(inside.getByTestId("browser-credential-disclosure").isConnected).toBe(true);
      }
      expect([
        studio.app.info, studio.library.current, studio.providers.list, studio.connections.list,
        studio.connections.status, studio.voice.speakers
      ].map((read) => read.mock.calls.length)).toEqual(initialReads);
      expect(studio.connections.startOpenRouter).not.toHaveBeenCalled();
      expect(studio.connections.test).not.toHaveBeenCalled();
    } finally {
      for (const scroll of scrolls) scroll.mockRestore();
    }
  });

  test("the navigator cannot leave an in-flight OAuth operation and its existing disclosure", async () => {
    const studio = mockStudio({ ok: true, data: buildMetadata("web", {
      platform: "web", arch: "unknown", webCapabilities: { folderAccess: true, browserStorage: true, connectionStorage: true }
    }) }, true);
    const pending = Promise.withResolvers<{ ok: boolean; data: null }>();
    studio.connections.startOpenRouter.mockImplementation(() => pending.promise);
    renderSettings();
    const view = testing.within(document.body);
    const connect = view.getByRole("button", { name: /^Connect$/ }) as HTMLButtonElement;
    const select = view.getByRole("combobox", { name: "Jump to Settings section" }) as HTMLSelectElement;
    const go = view.getByRole("button", { name: "Go to selected Settings section" }) as HTMLButtonElement;
    const done = view.getByRole("button", { name: "Done" }) as HTMLButtonElement;
    const disclosure = view.getByTestId("browser-credential-disclosure");
    await testing.waitFor(() => expect(connect.disabled).toBe(false));
    testing.fireEvent.change(select, { target: { value: "about" } });
    testing.fireEvent.click(connect);
    try {
      expect(select.disabled).toBe(true);
      expect(go.disabled).toBe(true);
      expect(done.disabled).toBe(true);
      expect(disclosure.isConnected).toBe(true);
      expect(view.getByText("Finish signing in in your browser. This window will update on its own.").isConnected).toBe(true);
    } finally {
      await testing.act(async () => { pending.resolve({ ok: true, data: null }); await pending.promise; });
    }
    await testing.waitFor(() => expect(go.disabled).toBe(false));
    expect(select.disabled).toBe(false);
    expect(done.disabled).toBe(false);
    expect(view.getByText("Connected. Your key is in this browser's origin storage.").isConnected).toBe(true);
    expect(studio.connections.startOpenRouter).toHaveBeenCalledTimes(1);
    expect(studio.connections.test).not.toHaveBeenCalled();
  });
});

describe("About signing status", () => {
  test("an unsigned build says Unsigned in About", async () => {
    mockStudio({ ok: true, data: buildMetadata("desktop", { platform: "darwin", arch: "arm64" }) });
    renderSettings();
    const view = testing.within(document.body);
    await testing.waitFor(
      () => {
        expect(view.getByTestId("about")).toBeTruthy();
      },
      { timeout: 2000 }
    );
    const about = view.getByTestId("about");
    expect(about.textContent).toContain("Studio is local-first.");
    expect(about.textContent).toContain("Storage depends on the library you open.");
    expect(about.textContent).toContain("When you use AI features with a provider you select, requests may include manuscript context.");
    expect(about.textContent).not.toContain("never uploads");
    expect(about.textContent).toContain("Signing");
    expect(about.textContent).toContain("Unsigned");
    expect(about.textContent).toContain("0.0.0-dev");
    expect(about.textContent).toContain("Architecture");
    expect(about.textContent).toContain("arm64");
  });

  test("About keeps a full forty-character build commit in a wrapping value", async () => {
    const commit = "0123456789abcdef".repeat(2) + "01234567";
    mockStudio({ ok: true, data: { ...buildMetadata("web", { platform: "web", arch: "unknown" }), commit } });
    renderSettings();
    const view = testing.within(document.body);
    const about = testing.within(view.getByTestId("about"));
    const value = await about.findByText(commit, { exact: true });
    expect(value.tagName).toBe("DD");
    expect(value.textContent).toBe(commit);
    for (const token of ["font-mono", "min-w-0", "max-w-full", "wrap-anywhere"]) {
      expect(value.classList.contains(token)).toBe(true);
    }
  });

  test("with a library open but no storage summary yet, About does not say no library is open", async () => {
    mockStudio({ ok: true, data: buildMetadata("desktop", { platform: "darwin", arch: "arm64" }) });
    renderSettings("/tmp/studio-library");
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(view.getByTestId("about").textContent).toContain("Storage"), { timeout: 2000 });
    expect(view.getByTestId("about").textContent).toContain("A folder on this computer");
    expect(view.getByTestId("about").textContent).not.toContain("No library open");
  });

  test("an undetectable architecture is labelled Unknown, never verified", async () => {
    mockStudio({ ok: true, data: buildMetadata("web", { platform: "web", arch: "unknown" }) });
    renderSettings();
    const view = testing.within(document.body);
    await testing.waitFor(
      () => {
        expect(view.getByTestId("about").textContent ?? "").toContain("Architecture");
      },
      { timeout: 2000 }
    );
    const about = view.getByTestId("about");
    expect(about.textContent).toContain("Unknown");
    expect(about.textContent).toContain("App package signing not reported");
    expect(about.textContent).not.toContain("Unsigned");
    expect(about.textContent).not.toContain("arm64");
  });

  test("web runtime metadata does not attest a native application's signing or version", async () => {
    const web = buildMetadata("web", { platform: "web", arch: "unknown" });
    mockStudio({ ok: true, data: { ...web, signing: { status: "signed", identity: "Synthetic build identity" } } });
    renderSettings("browser://library_synthetic");
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(view.getByTestId("about").textContent).toContain("App package signing not reported"));
    const about = testing.within(view.getByTestId("about"));
    expect(about.getByText("Web runtime", { exact: true })).toBeTruthy();
    expect(about.getByText("Web build version", { exact: true })).toBeTruthy();
    expect(about.getByText(web.version, { exact: true })).toBeTruthy();
    expect(about.getByText("Library open; storage details unavailable", { exact: true })).toBeTruthy();
    expect(about.queryByText("A folder on this computer", { exact: true })).toBeNull();
    expect(about.queryByText("Unsigned", { exact: true })).toBeNull();
    expect(about.queryByText(/Signed — Synthetic build identity/)).toBeNull();
  });

  test("shows the active browser tier and distinguishes browser capabilities from the desktop check interval", async () => {
    mockStudio({ ok: true, data: buildMetadata("web", {
      platform: "web",
      arch: "unknown",
      webCapabilities: { folderAccess: false, browserStorage: true, connectionStorage: true }
    }) }, true);
    renderSettings("browser://library_synthetic", {
      tier: "browser", label: "This browser", permission: "granted", persistence: "not-granted",
      warning: null, lastCommittedAt: null
    });
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(view.getByTestId("about")).toBeTruthy());
    const about = testing.within(view.getByTestId("about"));
    const capabilityList = testing.within(about.getByRole("list", { name: "Capabilities" }));
    const row = (label: string) => capabilityList.getByText(label, { exact: true }).closest("li")?.textContent;
    expect(row("Folder library")).toContain("Not available");
    expect(row("Folder library")).toContain("browser folder picker");
    expect(row("Provider connection storage")).toContain("Available");
    expect(row("Manual sync drift review")).toContain("Available");
    expect(row("Drift check interval")).toContain("Not available");
    expect(about.getAllByText("Browser storage", { exact: true })).toHaveLength(2);
    expect(view.getByRole("button", { name: "Check browser storage" })).toBeTruthy();
    expect(view.queryByText(/encrypted before they reach/)).toBeNull();
  });

  test("disables the browser connection action when the host lacks connection storage", async () => {
    mockStudio({ ok: true, data: buildMetadata("web", { platform: "web", arch: "unknown" }) });
    renderSettings();
    const view = testing.within(document.body);
    await testing.waitFor(() => expect(view.getByTestId("about")).toBeTruthy());
    const connect = view.getByRole("button", { name: /^Connect$/ }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    expect(view.getAllByText(/Allow site storage or use the desktop app/)).toHaveLength(2);
  });

  test("dark primary Connect keeps an AA night label", async () => {
    mockStudio({ ok: true, data: buildMetadata("web", {
      platform: "web", arch: "unknown", webCapabilities: { folderAccess: true, browserStorage: true, connectionStorage: true }
    }) });
    renderSettings();
    const view = testing.within(document.body);
    const connect = view.getByRole("button", { name: /^Connect$/ }) as HTMLButtonElement;
    expect(connect.className).toContain("dark:text-(color:--night-950)");
  });

  test("dark primary Add connection keeps an AA night label", async () => {
    mockStudio({ ok: true, data: buildMetadata("web", {
      platform: "web", arch: "unknown", webCapabilities: { folderAccess: true, browserStorage: true, connectionStorage: true }
    }) });
    renderSettings();
    const view = testing.within(document.body);
    const key = view.getByPlaceholderText("Paste the API key") as HTMLInputElement;
    testing.fireEvent.input(key, { target: { value: "sk-test-1234" } });
    const add = view.getByRole("button", { name: /^Add connection$/ }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    expect(add.className).toContain("dark:text-(color:--night-950)");
  });

  test("keeps browser sign-in disabled while live storage is pending or refused", async () => {
    const studio = mockStudio({ ok: true, data: buildMetadata("web", {
      platform: "web", arch: "unknown", webCapabilities: { folderAccess: true, browserStorage: true, connectionStorage: true }
    }) });
    const status = Promise.withResolvers<Result<CredentialStatus>>();
    studio.connections.status.mockImplementation(() => status.promise);
    studio.connections.list.mockImplementation(async () => ({ ok: false, error: { code: "io", message: "Denied" } }));
    renderSettings();
    const view = testing.within(document.body);
    const connect = view.getByRole("button", { name: /^Connect$/ }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    testing.fireEvent.click(connect);
    status.resolve({ ok: true, data: { available: false, backend: "Browser origin storage", detail: "Allow site data and reload.", connections: 0 } });
    await testing.waitFor(() => expect(view.getByText("Allow site data and reload.")).toBeTruthy());
    expect(connect.disabled).toBe(true);
    testing.fireEvent.click(connect);
    expect(studio.connections.startOpenRouter).not.toHaveBeenCalled();
  });

  test("uses the browser storage confirmation when About metadata cannot load", async () => {
    const studio = mockStudio({ ok: false, error: { code: "io", message: "Unavailable metadata" } }, true);
    renderSettings();
    const view = testing.within(document.body);
    const connect = view.getByRole("button", { name: /^Connect$/ }) as HTMLButtonElement;
    await testing.waitFor(() => expect(connect.disabled).toBe(false));
    expect(view.getByTestId("browser-credential-disclosure").textContent).toContain("Same-origin");
    expect(view.getByTestId("browser-credential-disclosure").textContent).toContain("keychain");
    testing.fireEvent.click(connect);
    await testing.waitFor(() => expect(view.getByText("Connected. Your key is in this browser's origin storage.")).toBeTruthy());
    expect(studio.connections.startOpenRouter).toHaveBeenCalledTimes(1);
  });

  test("keeps Connect disabled for a new visit while its own storage read is pending", async () => {
    const studio = mockStudio({ ok: false, error: { code: "io", message: "Unavailable metadata" } });
    const oldRead = Promise.withResolvers<Result<CredentialStatus>>();
    const currentRead = Promise.withResolvers<Result<CredentialStatus>>();
    studio.connections.status.mockImplementationOnce(() => oldRead.promise).mockImplementationOnce(() => currentRead.promise);
    const props = { onOpenChange: () => {}, onNotice: () => {}, theme: { choice: "light" as const, set: () => {} } };
    const dialog = testing.render(React.createElement(SettingsDialog, { open: true, ...props }));
    await testing.waitFor(() => expect(studio.connections.status).toHaveBeenCalledTimes(1));
    dialog.rerender(React.createElement(SettingsDialog, { open: false, ...props }));
    oldRead.resolve({ ok: true, data: { available: true, backend: "Browser origin storage", detail: "", connections: 0 } });
    await oldRead.promise;
    dialog.rerender(React.createElement(SettingsDialog, { open: true, ...props }));
    await testing.waitFor(() => expect(studio.connections.status).toHaveBeenCalledTimes(2));
    const view = testing.within(document.body);
    const connect = view.getByRole("button", { name: /^Connect$/ }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    currentRead.resolve({ ok: true, data: { available: false, backend: "Browser origin storage", detail: "Write refused", connections: 0 } });
    await testing.waitFor(() => expect(view.getByText("Write refused")).toBeTruthy());
    expect(connect.disabled).toBe(true);
    expect(studio.connections.startOpenRouter).not.toHaveBeenCalled();
  });

  test("a signed build would name its identity instead", async () => {
    const signed: BuildMetadata = { ...buildMetadata("desktop"), signing: { status: "signed", identity: "Developer ID Application: Example" } };
    mockStudio({ ok: true, data: signed });
    renderSettings();
    const view = testing.within(document.body);
    await testing.waitFor(
      () => {
        expect(view.getByTestId("about").textContent ?? "").toContain("Signing");
      },
      { timeout: 2000 }
    );
    expect(view.getByTestId("about").textContent).toContain("Signed — Developer ID Application: Example");
  });
});
