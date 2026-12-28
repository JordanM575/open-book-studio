/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let Notice!: typeof import("@ai-book-studio/ui/notice").Notice;
let NoticeOutsideDialog!: typeof import("@ai-book-studio/ui/notice").NoticeOutsideDialog;
let NoticePresentationProvider!: typeof import("@ai-book-studio/ui/notice").NoticePresentationProvider;

beforeAll(async () => {
  testing = await mountDom();
  ({ Notice, NoticeOutsideDialog, NoticePresentationProvider } = await import("@ai-book-studio/ui/notice"));
});

afterAll(async () => {
  await unmountDom();
});

afterEach(() => {
  testing.cleanup();
});

function renderNotice(props: Parameters<typeof Notice>[0]) {
  return testing.render(React.createElement(Notice, props));
}

function renderWithCapturedTimers(props: Parameters<typeof Notice>[0]) {
  const delays: number[] = [];
  const originalSetTimeout = globalThis.setTimeout;
  const captureTimeout = (...args: Parameters<typeof globalThis.setTimeout>) => {
    delays.push(Number(args[1] ?? 0));
    return 1 as unknown as ReturnType<typeof globalThis.setTimeout>;
  };

  globalThis.setTimeout = captureTimeout as typeof globalThis.setTimeout;
  try {
    return { view: renderNotice(props), delays };
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
}

const severities = [
  { severity: "info", icon: "Information", role: "status" },
  { severity: "warning", icon: "Warning", role: "alert" },
  { severity: "danger", icon: "Danger", role: "alert" }
] as const;

function WorkspaceNoticeFixture({ message }: { message: string }) {
  const [notice, setNotice] = React.useState<string | null>(message);
  return <NoticePresentationProvider message={notice} onDismiss={() => setNotice(null)}>
    <main data-testid="workspace-fixture">
      <textarea aria-label="Manuscript" defaultValue="Keep these words." />
      <NoticeOutsideDialog placement="workspace" />
      <nav aria-label="Workspace actions"><button type="button">More</button></nav>
    </main>
  </NoticePresentationProvider>;
}

describe("Notice", () => {
  test("positions the card itself and inherits the surrounding pointer policy", () => {
    const view = renderNotice({ message: "Choose a model first.", onDismiss: () => {} });
    const card = view.getByRole("alert");

    expect(card.parentElement).toBe(view.container);
    expect(card.classList.contains("fixed!")).toBe(true);
    expect(card.classList.contains("max-w-[560px]")).toBe(true);
    expect(card.className).not.toContain("pointer-events-");
  });

  test("compact workspace refusal stays in flow without moving focus or changing other notice owners", async () => {
    const original = window.matchMedia;
    let wide = false;
    const listeners = new Set<() => void>();
    window.matchMedia = ((query: string) => {
      if (query !== "(min-width: 700px)") return original.call(window, query);
      return {
        get matches() { return wide; },
        media: query,
        addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); },
        removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); }
      } as unknown as MediaQueryList;
    }) as typeof window.matchMedia;
    const message = "Markdown export is available in the desktop app. Export the library archive instead.";
    try {
      const view = testing.render(<WorkspaceNoticeFixture message={message} />);
      const card = view.getByRole("alert");
      const manuscript = view.getByRole("textbox", { name: "Manuscript" }) as HTMLTextAreaElement;
      const more = view.getByRole("button", { name: "More" });
      const dismiss = view.getByRole("button", { name: "Dismiss" });
      const body = card.querySelector("section");
      expect(card.parentElement === view.getByTestId("workspace-fixture")).toBe(true);
      expect(card.nextElementSibling?.tagName).toBe("NAV");
      expect(card.textContent).toContain(message);
      expect(card.classList.contains("fixed!")).toBe(false);
      expect(card.classList.contains("shrink-0")).toBe(true);
      expect(dismiss.classList.contains("size-11")).toBe(true);
      expect(body?.tabIndex).toBe(0);
      expect(body?.classList.contains("overflow-y-auto")).toBe(true);
      more.focus();
      await testing.act(async () => { wide = true; for (const listener of listeners) listener(); });
      expect(view.getByRole("alert") === card).toBe(true);
      expect(card.classList.contains("fixed!")).toBe(true);
      expect(document.activeElement === more).toBe(true);
      await testing.act(async () => { wide = false; for (const listener of listeners) listener(); });
      expect(view.getByRole("alert") === card).toBe(true);
      expect(card.classList.contains("fixed!")).toBe(false);
      expect(document.activeElement === more).toBe(true);
      testing.fireEvent.click(dismiss);
      expect(view.queryByRole("alert")).toBeNull();
      expect(view.getByRole("textbox", { name: "Manuscript" }) === manuscript).toBe(true);
      expect(manuscript.value).toBe("Keep these words.");
      expect(view.getByRole("button", { name: "More" }) === more).toBe(true);
      view.unmount();
      expect(listeners.size).toBe(0);

      const library = testing.render(<NoticePresentationProvider message={message} onDismiss={() => {}}>
        <NoticeOutsideDialog />
      </NoticePresentationProvider>);
      expect(library.getByRole("alert").classList.contains("fixed!")).toBe(true);
      expect(listeners.size).toBe(0);
      library.unmount();
      const chat = testing.render(<NoticePresentationProvider message={message} onDismiss={() => {}}>
        <NoticeOutsideDialog placement="inline" />
      </NoticePresentationProvider>);
      expect(chat.getByRole("alert").classList.contains("fixed!")).toBe(false);
      expect(listeners.size).toBe(0);
    } finally {
      testing.cleanup();
      window.matchMedia = original;
    }
  });

  for (const { severity, icon, role } of severities) {
    test(`shows the ${severity} notice with its clear icon`, () => {
      const view = renderNotice({
        message: "The connection needs attention.",
        severity,
        onDismiss: () => {}
      });

      expect(view.getByRole(role).textContent).toContain("The connection needs attention.");
      expect(view.getByRole("img", { name: icon })).toBeDefined();
    });
  }

  test("keeps existing callers on the transient warning default", () => {
    const { view, delays } = renderWithCapturedTimers({
      message: "The operation could not be completed.",
      onDismiss: () => {}
    });

    expect(view.getByRole("alert").textContent).toContain("The operation could not be completed.");
    expect(view.getByRole("img", { name: "Warning" })).toBeDefined();
    expect(delays).toContain(9000);
  });

  test("does not schedule an auto-dismiss timer for danger notices", () => {
    const { view, delays } = renderWithCapturedTimers({
      message: "Your unsaved changes may be lost.",
      severity: "danger",
      onDismiss: () => {}
    });

    expect(view.getByRole("alert").textContent).toContain("Your unsaved changes may be lost.");
    expect(delays).not.toContain(9000);
  });

  test("renders at most two actions in the supplied safe-first order", () => {
    const clicked: string[] = [];
    const view = renderNotice({
      message: "A chapter has changed on disk.",
      severity: "danger",
      onDismiss: () => {},
      actions: [
        { label: "Keep disk", onClick: () => clicked.push("keep disk") },
        { label: "Open both", onClick: () => clicked.push("open both") },
        { label: "Extra action", onClick: () => clicked.push("extra") }
      ]
    });

    const withinNotice = testing.within(view.getByRole("alert"));
    expect(withinNotice.getByRole("button", { name: "Keep disk" })).toBeDefined();
    expect(withinNotice.getByRole("button", { name: "Open both" })).toBeDefined();
    expect(withinNotice.queryByRole("button", { name: "Extra action" })).toBeNull();
    testing.fireEvent.click(withinNotice.getByRole("button", { name: "Keep disk" }));
    testing.fireEvent.click(withinNotice.getByRole("button", { name: "Open both" }));
    expect(clicked).toEqual(["keep disk", "open both"]);
  });
});
