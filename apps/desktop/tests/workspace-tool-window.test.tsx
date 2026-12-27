/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let WorkspaceToolWindow!: typeof import("@ai-book-studio/app/components/WorkspaceToolWindow").WorkspaceToolWindow;
beforeAll(async () => {
  testing = await mountDom();
  ({ WorkspaceToolWindow } = await import("@ai-book-studio/app/components/WorkspaceToolWindow"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);

test("a closed tool owner stays mounted but detached, without an inactive modal or focus trap", async () => {
  let mounts = 0;
  let unmounts = 0;
  const inputRef = { current: null as HTMLInputElement | null };
  function Owner() {
    const [draft, setDraft] = React.useState("");
    React.useEffect(() => {
      mounts++;
      return () => { unmounts++; };
    }, []);
    return <label>Local draft<input ref={(node) => { inputRef.current = node; }} value={draft} onChange={(event) => setDraft(event.target.value)} /></label>;
  }
  function Harness() {
    const [open, setOpen] = React.useState(false);
    const launcher = React.useRef<HTMLButtonElement>(null);
    return <>
      <button ref={launcher} type="button" onClick={() => setOpen(true)}>Open tool</button>
      <WorkspaceToolWindow open={open} title="Synthetic tool" description="Synthetic draft only." testId="synthetic-tool-window"
        onRequestClose={() => setOpen(false)} onCloseAutoFocus={(event) => {
          event.preventDefault();
          launcher.current?.focus();
        }}>
        <Owner />
      </WorkspaceToolWindow>
    </>;
  }
  const view = testing.render(<Harness />);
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
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Close", exact: true }));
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
