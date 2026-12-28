/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceToolWindow!: typeof import("@ai-book-studio/app/components/WorkspaceToolWindow").WorkspaceToolWindow;
let RetainedConflictSummary!: typeof import("@ai-book-studio/app/components/RetainedConflictSummary").RetainedConflictSummary;
beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceToolWindow } = await import("@ai-book-studio/app/components/WorkspaceToolWindow"));
  ({ RetainedConflictSummary } = await import("@ai-book-studio/app/components/RetainedConflictSummary"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);

interface OwnerProps {
  inputRef: { current: HTMLInputElement | null };
  onMount: () => void;
  onUnmount: () => void;
}

function Owner({ inputRef, onMount, onUnmount }: OwnerProps) {
  const [draft, setDraft] = React.useState("");
  React.useEffect(() => {
    onMount();
    return onUnmount;
  }, [onMount, onUnmount]);
  return <label>Local draft<input ref={(node) => { inputRef.current = node; }} value={draft} onChange={(event) => setDraft(event.target.value)} /></label>;
}

function Harness({ inputRef, onMount, onUnmount }: OwnerProps) {
  const [open, setOpen] = React.useState(false);
  const launcher = React.useRef<HTMLButtonElement>(null);
  return <>
    <button ref={launcher} type="button" onClick={() => setOpen(true)}>Open tool</button>
    <WorkspaceToolWindow open={open} title="Synthetic tool" description="Synthetic draft only." testId="synthetic-tool-window"
      onRequestClose={() => setOpen(false)} onCloseAutoFocus={(event) => {
        event.preventDefault();
        launcher.current?.focus();
      }}>
      <Owner inputRef={inputRef} onMount={onMount} onUnmount={onUnmount} />
    </WorkspaceToolWindow>
  </>;
}

test("a closed tool owner stays mounted but detached, without an inactive modal or focus trap", async () => {
  let mounts = 0;
  let unmounts = 0;
  const inputRef = { current: null as HTMLInputElement | null };
  const view = testing.render(<Harness inputRef={inputRef} onMount={() => { mounts++; }} onUnmount={() => { unmounts++; }} />);
  const launcher = view.getByRole("button", { name: "Open tool" });
  const original = inputRef.current;
  if (!original) throw new Error("The persistent tool did not mount");
  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
  expect(original.isConnected).toBe(false);
  expect(view.queryByRole("textbox", { name: "Local draft" })).toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
  expect(launcher.closest('[aria-hidden="true"]')).toBeNull();

  launcher.focus();
  testing.fireEvent.click(launcher);
  let dialog = await testing.within(document.body).findByRole("dialog", { name: "Synthetic tool" });
  expect(testing.within(dialog).getByRole("textbox", { name: "Local draft" }) === original).toBe(true);
  await testing.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  // Radix installs its outside-pointer listener on the next task after opening.
  await testing.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  original.focus();
  testing.fireEvent.pointerDown(original, { button: 0, pointerType: "mouse" });
  testing.fireEvent.pointerUp(original, { button: 0, pointerType: "mouse" });
  testing.fireEvent.click(original);
  testing.fireEvent.change(original, { target: { value: "Keep this draft" } });
  expect(dialog.isConnected).toBe(true);
  expect(document.activeElement === original).toBe(true);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Close" }));
  await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
  await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
  expect(original.isConnected).toBe(false);
  expect(testing.within(document.body).queryByRole("textbox", { name: "Local draft" })).toBeNull();
  expect(testing.within(document.body).queryByRole("dialog")).toBeNull();
  expect(launcher.closest('[aria-hidden="true"]')).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe("none");
  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);

  testing.fireEvent.click(launcher);
  dialog = await testing.within(document.body).findByRole("dialog", { name: "Synthetic tool" });
  expect(testing.within(dialog).getByRole("textbox", { name: "Local draft" }) === original).toBe(true);
  expect(original.value).toBe("Keep this draft");
  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
  view.unmount();
  expect(unmounts).toBe(1);
});

/** Only the actual breakpoint signal is mocked; this does not measure CSS or native geometry. */
function retainedCopyMedia(initialWide: boolean) {
  const original = window.matchMedia;
  let wide = initialWide;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => {
    if (query !== "(min-width: 700px)") return original.call(window, query);
    return {
      get matches() { return wide; },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); },
      removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); },
      addListener: (listener: () => void) => { listeners.add(listener); },
      removeListener: (listener: () => void) => { listeners.delete(listener); },
      dispatchEvent: () => true
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  return {
    resize(next: boolean) {
      wide = next;
      for (const listener of [...listeners]) listener();
    },
    restore() { window.matchMedia = original; }
  };
}

test("compact retained-copy notice opens details explicitly, keeps the manuscript mounted and restores focus", async () => {
  const media = retainedCopyMedia(false);
  let revealed = 0;
  try {
    const view = testing.render(<>
      <RetainedConflictSummary count={2} onReveal={() => { revealed++; }} />
      <textarea aria-label="Synthetic manuscript" defaultValue="Keep this prose." />
    </>);
    const launcher = view.getByTestId("retained-conflict-details");
    const manuscript = view.getByRole("textbox", { name: "Synthetic manuscript" }) as HTMLTextAreaElement;
    const body = testing.within(document.body);
    const summary = view.getByTestId("retained-conflict-summary");
    expect(summary.firstElementChild === launcher).toBe(true);
    // Compact history is one quiet 44px-minimum row, not a separate padded glass panel.
    expect(summary.className).toBe("min-w-0");
    expect(launcher.textContent).toContain("2 saved sync copies");
    expect(launcher.textContent).toContain("Details");
    expect(launcher.className).toContain("min-h-11");
    expect(launcher.getAttribute("aria-haspopup")).toBe("dialog");
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByRole("button", { name: "Show in folder" })).toBeNull();
    expect(body.queryByRole("dialog")).toBeNull();
    expect(revealed).toBe(0);

    launcher.focus();
    testing.fireEvent.click(launcher);
    let dialog = await body.findByRole("dialog", { name: "Saved sync copies" });
    await testing.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(testing.within(dialog).getByText("2 saved copies from earlier sync conflicts.")).toBeDefined();
    expect(revealed).toBe(0);
    testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Done" }));
    await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
    await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
    expect(revealed).toBe(0);
    expect(view.getByRole("textbox", { name: "Synthetic manuscript" }) === manuscript).toBe(true);
    expect(manuscript.value).toBe("Keep this prose.");

    testing.fireEvent.click(launcher);
    dialog = await body.findByRole("dialog", { name: "Saved sync copies" });
    testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Show in folder" }));
    expect(revealed).toBe(1);
    expect(dialog.isConnected).toBe(true);
    await testing.act(async () => { testing.fireEvent.keyDown(dialog, { key: "Escape" }); });
    await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
    await testing.waitFor(() => expect(document.activeElement === launcher).toBe(true));
    expect(revealed).toBe(1);
    expect(view.getByRole("textbox", { name: "Synthetic manuscript" }) === manuscript).toBe(true);
    expect(manuscript.value).toBe("Keep this prose.");
  } finally {
    testing.cleanup();
    media.restore();
  }
});

test("retained-copy details dismiss on desktop resize without revealing or reopening on compact return", async () => {
  const media = retainedCopyMedia(false);
  let revealed = 0;
  try {
    const view = testing.render(<RetainedConflictSummary count={1} onReveal={() => { revealed++; }} />);
    const launcher = view.getByTestId("retained-conflict-details");
    launcher.focus();
    testing.fireEvent.click(launcher);
    const dialog = await testing.within(document.body).findByRole("dialog", { name: "Saved sync copies" });
    await testing.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await testing.act(async () => { media.resize(true); });
    await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
    const desktop = view.getByRole("button", { name: "Show in folder" });
    expect(view.getByTestId("retained-conflict-summary").className).toContain("glass mb-4");
    await testing.waitFor(() => expect(document.activeElement === desktop).toBe(true));
    expect(view.getByText("1 saved copy from earlier sync conflicts.")).toBeDefined();
    expect(view.queryByTestId("retained-conflict-details")).toBeNull();
    expect(revealed).toBe(0);

    testing.fireEvent.click(desktop);
    expect(revealed).toBe(1);
    await testing.act(async () => { media.resize(false); });
    expect(view.getByTestId("retained-conflict-details").textContent).toContain("1 saved sync copy");
    expect(testing.within(document.body).queryByRole("dialog")).toBeNull();
    expect(revealed).toBe(1);
  } finally {
    testing.cleanup();
    media.restore();
  }
});

test("a later modal keeps keyboard ownership while retained-copy details finish closing", async () => {
  const media = retainedCopyMedia(false);
  let revealed = 0;
  try {
    const surface = (later: boolean) => <>
      <RetainedConflictSummary count={1} onReveal={() => { revealed++; }} />
      {later ? <div role="dialog" aria-modal="true" aria-label="Chapters" tabIndex={-1}>
        <button type="button">Later action</button>
      </div> : null}
    </>;
    const view = testing.render(surface(false));
    const launcher = view.getByTestId("retained-conflict-details");
    launcher.focus();
    testing.fireEvent.click(launcher);
    const dialog = await testing.within(document.body).findByRole("dialog", { name: "Saved sync copies" });
    await testing.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const done = testing.within(dialog).getByRole("button", { name: "Done" });
    let restored = 0;
    const originalFocus = launcher.focus.bind(launcher);
    launcher.focus = (options) => { restored++; originalFocus(options); };
    await testing.act(async () => {
      testing.fireEvent.click(done);
      view.rerender(surface(true));
    });
    await testing.waitFor(() => expect(dialog.isConnected).toBe(false));
    // Reproduce the temporary body focus between the later modal's mount and focus placement.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    expect(document.activeElement === document.body).toBe(true);
    await testing.act(async () => {
      // Radix releases focus on the next task; our own restoration is one further task.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement === document.body).toBe(true);
    expect(view.getByRole("dialog", { name: "Chapters" })).toBeDefined();
    expect(restored).toBe(0);
    expect(revealed).toBe(0);
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
  } finally {
    testing.cleanup();
    media.restore();
  }
});

test("keyed retained-copy scope replacement retires the old modal and reveals only the new scope explicitly", async () => {
  const media = retainedCopyMedia(false);
  let oldRevealed = 0;
  let newRevealed = 0;
  try {
    const surface = (current: "A" | "B") => <>
      <RetainedConflictSummary key={current} count={current === "A" ? 1 : 2}
        onReveal={current === "A" ? () => { oldRevealed++; } : () => { newRevealed++; }} />
      <button type="button">Current workspace action</button>
    </>;
    const view = testing.render(surface("A"));
    const first = view.getByTestId("retained-conflict-details");
    first.focus();
    testing.fireEvent.click(first);
    const body = testing.within(document.body);
    const oldDialog = await body.findByRole("dialog", { name: "Saved sync copies" });
    await testing.waitFor(() => expect(oldDialog.contains(document.activeElement)).toBe(true));
    const retiredReveal = testing.within(oldDialog).getByRole("button", { name: "Show in folder" });
    await testing.act(async () => { view.rerender(surface("B")); });
    await testing.waitFor(() => expect(oldDialog.isConnected).toBe(false));
    expect(first.isConnected).toBe(false);
    expect(retiredReveal.isConnected).toBe(false);
    const current = view.getByTestId("retained-conflict-details");
    expect(current.textContent).toContain("2 saved sync copies");
    expect(current.getAttribute("aria-expanded")).toBe("false");
    const currentAction = view.getByRole("button", { name: "Current workspace action" });
    currentAction.focus();
    await testing.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement === currentAction).toBe(true);
    expect(body.queryByRole("dialog")).toBeNull();
    expect(oldRevealed).toBe(0);
    expect(newRevealed).toBe(0);

    current.focus();
    testing.fireEvent.click(current);
    const newDialog = await body.findByRole("dialog", { name: "Saved sync copies" });
    expect(testing.within(newDialog).getByText("2 saved copies from earlier sync conflicts.")).toBeDefined();
    testing.fireEvent.click(testing.within(newDialog).getByRole("button", { name: "Show in folder" }));
    expect(oldRevealed).toBe(0);
    expect(newRevealed).toBe(1);
  } finally {
    testing.cleanup();
    media.restore();
  }
});
