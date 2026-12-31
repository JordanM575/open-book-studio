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

function controlledNoticeClock() {
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  const originalNow = Object.getOwnPropertyDescriptor(performance, "now");
  let now = 0;
  let id = 1000;
  const scheduled = new Map<number, { at: number; fire: () => void }>();
  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  globalThis.setTimeout = ((...args: Parameters<typeof globalThis.setTimeout>) => {
    const [callback, delay, ...rest] = args;
    if (typeof callback !== "function") throw new Error("Unexpected notice timer");
    const ticket = ++id;
    scheduled.set(ticket, { at: now + Number(delay ?? 0), fire: () => callback(...rest) });
    return ticket as unknown as ReturnType<typeof globalThis.setTimeout>;
  }) as typeof globalThis.setTimeout;
  globalThis.clearTimeout = ((ticket: Parameters<typeof globalThis.clearTimeout>[0]) => {
    scheduled.delete(Number(ticket));
  }) as typeof globalThis.clearTimeout;
  return {
    pendingCallback() { return [...scheduled.values()].at(-1)?.fire; },
    advance(ms: number) {
      const stop = now + ms;
      for (let n = 0; n < 32; n += 1) {
        const next = [...scheduled.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > stop) { now = stop; return; }
        scheduled.delete(next[0]);
        now = next[1].at;
        testing.act(() => next[1].fire());
      }
      throw new Error("Unexpected notice timer loop");
    },
    restore() {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
      if (originalNow) Object.defineProperty(performance, "now", originalNow);
      else Reflect.deleteProperty(performance, "now");
    }
  };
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

function OutsideFocusNoticeFixture({ targetVersion = 1, message = "Synthetic warning." }: { targetVersion?: number; message?: string }) {
  const [dismissed, setDismissed] = React.useState(false);
  return <NoticePresentationProvider message={dismissed ? null : message} onDismiss={() => setDismissed(true)}>
    <div data-testid="workspace-view">
      <button type="button">Other workspace action</button>
      <div data-testid="chat-panel">
        <textarea key={targetVersion} aria-label="Composer" defaultValue="Kept draft." />
        <button type="button">Chat option</button>
        <NoticeOutsideDialog placement="inline" />
      </div>
    </div>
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

  test("outside-dialog dismiss restores only the exact prior focused control in the same live owner", () => {
    const mount = () => testing.render(<OutsideFocusNoticeFixture />);
    const dismiss = (view: ReturnType<typeof mount>) => view.getByRole("button", { name: "Dismiss" });
    const composer = (view: ReturnType<typeof mount>) => view.getByRole("textbox", { name: "Composer" }) as HTMLTextAreaElement;
    const enter = (from: HTMLElement, to: HTMLElement) => {
      from.focus();
      expect(document.activeElement).toBe(from);
      to.focus();
      expect(document.activeElement).toBe(to);
    };

    let view = mount();
    const original = composer(view);
    original.setSelectionRange(2, 5);
    const close = dismiss(view);
    const messageRegion = view.getByRole("alert").querySelector("section");
    if (!(messageRegion instanceof HTMLElement)) throw new Error("Missing actual notice message region");
    enter(original, messageRegion);
    close.focus();
    expect(document.activeElement).toBe(close);
    testing.fireEvent.click(close);
    expect(view.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(original);
    expect(composer(view)).toBe(original);
    expect(original.value).toBe("Kept draft.");
    expect([original.selectionStart, original.selectionEnd]).toEqual([2, 5]);
    view.unmount();

    view = mount();
    const option = view.getByRole("button", { name: "Chat option" });
    enter(composer(view), dismiss(view));
    option.focus();
    testing.fireEvent.click(dismiss(view));
    expect(view.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(option);
    view.unmount();

    view = mount();
    const stale = composer(view);
    const sameDismiss = dismiss(view);
    enter(stale, sameDismiss);
    view.rerender(<OutsideFocusNoticeFixture targetVersion={2} />);
    expect(stale.isConnected).toBe(false);
    expect(dismiss(view)).toBe(sameDismiss);
    expect(document.activeElement).toBe(sameDismiss);
    const replacement = composer(view);
    expect(replacement).not.toBe(stale);
    testing.fireEvent.click(sameDismiss);
    expect(view.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(replacement);
    view.unmount();

    view = mount();
    const foreign = view.getByRole("button", { name: "Other workspace action" });
    enter(foreign, dismiss(view));
    testing.fireEvent.click(dismiss(view));
    expect(view.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(foreign);
    view.unmount();

    view = mount();
    const prior = composer(view);
    const priorDismiss = dismiss(view);
    enter(prior, priorDismiss);
    view.rerender(<OutsideFocusNoticeFixture message="Replacement warning." />);
    expect(dismiss(view)).toBe(priorDismiss);
    expect(document.activeElement).toBe(priorDismiss);
    testing.fireEvent.click(priorDismiss);
    expect(view.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(prior);
    view.unmount();
  });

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

  for (const placement of ["overlay", "inline"] as const) {
    test(`pauses only the remaining ${placement} notice lifetime while its actual native control owns focus`, async () => {
      const clock = controlledNoticeClock();
      let dismissed = 0;
      const onDismiss = () => { dismissed += 1; };
      let view: ReturnType<typeof testing.render> | undefined;
      try {
        view = testing.render(<>
          <button type="button">Outside</button>
          <Notice message="Synthetic warning." onDismiss={onDismiss} placement={placement}
            actions={[{ label: "Action", onClick: () => {} }]} />
        </>);
        const card = view.getByRole("alert");
        const target = placement === "inline" ? card.querySelector("section")! : view.getByRole("button", { name: "Dismiss" });
        const outside = view.getByRole("button", { name: "Outside" });
        clock.advance(3000);
        target.focus();
        expect(document.activeElement).toBe(target);
        clock.advance(12000);
        expect(dismissed).toBe(0);
        expect(view.getByRole("alert")).toBe(card);
        const action = view.getByRole("button", { name: "Action" });
        action.focus();
        await Promise.resolve();
        clock.advance(12000);
        expect(document.activeElement).toBe(action);
        expect(dismissed).toBe(0);
        outside.focus();
        await Promise.resolve();
        clock.advance(5999);
        expect(dismissed).toBe(0);
        clock.advance(1);
        expect(dismissed).toBe(1);
        expect(document.activeElement).toBe(outside);
        // A stable no-op callback must not let later focus changes rearm an expired version.
        target.focus();
        outside.focus();
        await Promise.resolve();
        clock.advance(9000);
        expect(dismissed).toBe(1);
      } finally { try { view?.unmount(); } finally { clock.restore(); } }
    });
  }

  test("removing or replacing the focused action in the same notice resumes only its remaining lifetime", () => {
    for (const replacement of [null, "Replacement action"] as const) {
      const clock = controlledNoticeClock();
      let dismissed = 0;
      const onDismiss = () => { dismissed += 1; };
      const fixture = (label: string | null) => <Notice message="Same synthetic warning." onDismiss={onDismiss}
        placement="inline" actions={label === null ? [] : [{ label, onClick: () => {} }]} />;
      let view: ReturnType<typeof testing.render> | undefined;
      try {
        view = testing.render(fixture("Original action"));
        const card = view.getByRole("alert");
        const action = view.getByRole("button", { name: "Original action" });
        clock.advance(3000);
        action.focus();
        expect(document.activeElement).toBe(action);
        clock.advance(12000);
        expect(dismissed).toBe(0);
        view.rerender(fixture(replacement));
        expect(view.getByRole("alert")).toBe(card);
        expect(action.isConnected).toBe(false);
        expect(card.contains(document.activeElement)).toBe(false);
        if (replacement !== null) expect(view.getByRole("button", { name: replacement }).isConnected).toBe(true);
        // No microtask drain: a browser may omit focusout when removing the
        // focused node, and even a queued focusout resync has not run here.
        clock.advance(5999);
        expect(dismissed).toBe(0);
        clock.advance(1);
        expect(dismissed).toBe(1);
        clock.advance(9000);
        expect(dismissed).toBe(1);
      } finally { try { view?.unmount(); } finally { clock.restore(); } }
    }
  });

  test("ordinary pointer movement and an in-flow placement change do not extend the timer", () => {
    const clock = controlledNoticeClock();
    let dismissed = 0;
    const onDismiss = () => { dismissed += 1; };
    let view: ReturnType<typeof testing.render> | undefined;
    try {
      view = testing.render(<Notice message="Synthetic warning." onDismiss={onDismiss} />);
      const card = view.getByRole("alert");
      clock.advance(3000);
      testing.fireEvent.pointerMove(card);
      view.rerender(<Notice message="Synthetic warning." onDismiss={onDismiss} placement="inline" />);
      expect(view.getByRole("alert")).toBe(card);
      clock.advance(5999);
      expect(dismissed).toBe(0);
      clock.advance(1);
      expect(dismissed).toBe(1);
    } finally { try { view?.unmount(); } finally { clock.restore(); } }
  });

  test("a replacement or unmounted notice cannot resume an old focused version", async () => {
    const clock = controlledNoticeClock();
    let first = 0, second = 0;
    const a = () => { first += 1; };
    const b = () => { second += 1; };
    const fixture = (message: string, onDismiss: () => void) => <><button type="button">Outside</button>
      <Notice message={message} onDismiss={onDismiss} placement="inline" /></>;
    let view: ReturnType<typeof testing.render> | undefined;
    try {
      view = testing.render(fixture("First synthetic warning.", a));
      clock.advance(3000);
      const staleCallback = clock.pendingCallback();
      expect(staleCallback).toBeDefined();
      const target = view.getByRole("button", { name: "Dismiss" });
      target.focus();
      expect(document.activeElement).toBe(target);
      view.rerender(fixture("Second synthetic warning.", b));
      expect(view.getByRole("button", { name: "Dismiss" })).toBe(target);
      // A callback already queued before cancellation cannot dismiss the replacement.
      testing.act(() => staleCallback?.());
      clock.advance(12000);
      expect([first, second]).toEqual([0, 0]);
      view.getByRole("button", { name: "Outside" }).focus();
      await Promise.resolve();
      clock.advance(8999);
      expect([first, second]).toEqual([0, 0]);
      clock.advance(1);
      expect([first, second]).toEqual([0, 1]);
      view.rerender(fixture("Third synthetic warning.", a));
      target.focus();
      view.unmount();
      await Promise.resolve();
      clock.advance(12000);
      expect([first, second]).toEqual([0, 1]);
    } finally { try { view?.unmount(); } finally { clock.restore(); } }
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
