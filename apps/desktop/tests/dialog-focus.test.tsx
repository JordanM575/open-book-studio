/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import React, { useState } from "react";
import { readFileSync } from "node:fs";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let ui!: typeof import("@ai-book-studio/ui/dialog");

beforeAll(async () => {
  testing = await mountDom();
  ui = await import("@ai-book-studio/ui/dialog");
});
afterAll(async () => {
  await unmountDom();
});

afterEach(() => testing.cleanup());

/*
 * The studio opens its dialogs from plain buttons, not from a DialogTrigger, so Radix has nothing to
 * hand focus back to. Closing a dialog must put the keyboard back on the control that opened it,
 * rather than dropping it on the page where the next Tab starts from the top.
 */
function Opener() {
  const [open, setOpen] = useState(false);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("button", { type: "button", onClick: () => setOpen(true) }, "Open the Story Bible"),
    React.createElement(
      ui.Dialog,
      { open, onOpenChange: setOpen },
      open ? React.createElement(ui.DialogContent, { title: "Story Bible" }, React.createElement("p", null, "Cast and memories.")) : null
    )
  );
}

/** The workspace's shape: the dialog stays mounted while closed, and only `open` changes. */
function MountedOpener() {
  const [open, setOpen] = useState(false);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("button", { type: "button" }, "Somewhere else"),
    React.createElement("button", { type: "button", onClick: () => setOpen(true) }, "Open Settings"),
    React.createElement(
      ui.Dialog,
      { open, onOpenChange: setOpen },
      React.createElement(ui.DialogContent, { title: "Settings" }, React.createElement("p", null, "Appearance."))
    )
  );
}

/** A dialog with its own DialogTrigger, as the licenses view has, opened by a click that does not move focus. */
function TriggerOpener() {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("button", { type: "button" }, "Somewhere else"),
    React.createElement(
      ui.Dialog,
      null,
      React.createElement(ui.DialogTrigger, null, "Open the licenses"),
      React.createElement(ui.DialogContent, { title: "Licenses" }, React.createElement("p", null, "MIT."))
    )
  );
}

/** A dialog whose first field takes focus as it mounts, as New book and Search do. */
function AutoFocusOpener() {
  const [open, setOpen] = useState(false);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("button", { type: "button", onClick: () => setOpen(true) }, "New book"),
    React.createElement(
      ui.Dialog,
      { open, onOpenChange: setOpen },
      React.createElement(
        ui.DialogContent,
        { title: "New book" },
        React.createElement("input", { "aria-label": "Title", autoFocus: true })
      )
    )
  );
}

describe("dialog focus", () => {
  test("a dialog whose field takes focus as it opens still returns focus to its opener (QA E3)", async () => {
    const view = testing.within(document.body);
    testing.render(React.createElement(AutoFocusOpener));
    const opener = view.getByRole("button", { name: "New book" });
    opener.focus();
    testing.fireEvent.click(opener);
    await testing.waitFor(() => expect(document.activeElement).toBe(view.getByLabelText("Title")));

    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await testing.waitFor(() => expect(document.activeElement).toBe(opener));
  });

  test("a dialog with its own trigger returns focus to the trigger, even when the click did not focus it", async () => {
    const view = testing.within(document.body);
    testing.render(React.createElement(TriggerOpener));
    view.getByRole("button", { name: "Somewhere else" }).focus();
    const trigger = view.getByRole("button", { name: "Open the licenses" });
    testing.fireEvent.click(trigger);
    await testing.waitFor(() => expect(view.getByRole("dialog")).toBeDefined());

    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await testing.waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test("a dialog that stays mounted while closed still returns focus to the button that opened it", async () => {
    const view = testing.within(document.body);
    testing.render(React.createElement(MountedOpener));
    // Focus was elsewhere when the dialog first rendered, so the opener must be read on opening.
    view.getByRole("button", { name: "Somewhere else" }).focus();
    const opener = view.getByRole("button", { name: "Open Settings" });
    opener.focus();
    testing.fireEvent.click(opener);
    await testing.waitFor(() => expect(view.getByRole("dialog")).toBeDefined());

    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await testing.waitFor(() => expect(document.activeElement).toBe(opener));
  });

  test("closing a dialog returns focus to the button that opened it", async () => {
    const view = testing.within(document.body);
    testing.render(React.createElement(Opener));
    const opener = view.getByRole("button", { name: "Open the Story Bible" });
    opener.focus();
    testing.fireEvent.click(opener);
    await testing.waitFor(() => expect(view.getByRole("dialog")).toBeDefined());

    testing.fireEvent.click(view.getByRole("button", { name: "Close" }));
    await testing.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await testing.waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

// A DOM fixture verifies the portal boundary and scroll ownership; physical safe-area
// geometry still needs a browser/device with actual insets.
describe("dialog safe-area frame", () => {
  test("keeps wide dialogs inside a portaled safe frame with a separate scroll body and footer", async () => {
    const view = testing.within(document.body);
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
    try {
      testing.render(React.createElement(ui.Dialog, { open: true },
        React.createElement(ui.DialogContent, {
          title: "Story Bible", className: "w-[720px] max-w-[680px]",
          footer: React.createElement("button", { type: "button" }, "Save changes")
        }, React.createElement("p", null, "Long text"))), { container: root });
      const dialog = view.getByRole("dialog");
      const frame = dialog.parentElement;
      expect(root.contains(dialog)).toBe(false);
      expect(frame?.dataset.slot).toBe("dialog-safe-frame");
      expect(frame?.className).toContain("pointer-events-none");
      expect(dialog.className).toContain("pointer-events-auto");
      expect(dialog.className).toContain("min-w-0");
      expect(dialog.className).toContain("max-h-full");
      expect(dialog.className).toContain("max-w-[680px]");
      const body = view.getByText("Long text").parentElement;
      expect(body?.className).toContain("overflow-y-auto");
      expect(body?.contains(view.getByRole("button", { name: "Save changes" }))).toBe(false);
    } finally {
      testing.cleanup();
      root.remove();
    }
  });

  test("keeps an autofocus field and all footer choices in distinct mounted modal slots", async () => {
    const view = testing.within(document.body);
    let saved = 0;
    testing.render(React.createElement(ui.Dialog, { open: true },
      React.createElement(ui.DialogContent, {
        title: "Plan first",
        description: "Prepare a proposal for review.",
        footer: React.createElement(ui.DialogFooter, null,
          React.createElement("button", { type: "button" }, "Cancel"),
          React.createElement("button", { type: "button", onClick: () => { saved += 1; } }, "Done"))
      },
      React.createElement("textarea", { "aria-label": "Guidance", autoFocus: true, defaultValue: "Synthetic guidance" }),
      React.createElement("button", { type: "button" }, "Add step"))));
    const dialog = view.getByRole("dialog");
    const body = dialog.querySelector(':scope > [data-slot="dialog-scroll-body"]');
    const heading = dialog.querySelector(':scope > [data-slot="dialog-heading-row"]');
    const footer = dialog.querySelector(':scope > [data-slot="dialog-footer-frame"]');
    const guidance = view.getByRole("textbox", { name: "Guidance" });
    const close = view.getByRole("button", { name: "Close" });
    expect(heading?.contains(close)).toBe(true);
    expect(close.tagName).toBe("BUTTON");
    expect(close.querySelector(":scope > svg")).not.toBeNull();
    for (const token of ["inline-flex", "shrink-0", "items-center", "justify-center", "rounded-full"])
      expect(close.classList.contains(token)).toBe(true);
    expect(body?.contains(guidance)).toBe(true);
    expect(body?.contains(view.getByRole("button", { name: "Add step" }))).toBe(true);
    expect(body?.className).toContain("overflow-y-auto");
    expect(footer?.contains(view.getByRole("button", { name: "Cancel" }))).toBe(true);
    const done = view.getByRole("button", { name: "Done" });
    expect(footer?.contains(done)).toBe(true);
    expect(body?.contains(done)).toBe(false);
    await testing.waitFor(() => expect(document.activeElement).toBe(guidance));
    done.focus();
    testing.fireEvent.click(done);
    expect(saved).toBe(1);
  });

  test("scopes compact recovery to dialog slots while preserving a scrollable body and touch targets", () => {
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    const compact = css.split("@media (max-height: 480px), (max-width: 360px) {")[1]?.split("@media (max-width: 360px) {")[0] ?? "";
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(compact).toContain(`${edge}: max(var(--space-2), env(safe-area-inset-${edge}, 0px));`);
    }
    expect(compact).toContain('> [data-slot="dialog-content"] {\n    padding: var(--space-3);\n    overflow-y: auto;');
    expect(compact).toContain('> [data-slot="dialog-scroll-body"] {\n    margin-top: var(--space-2);\n    min-inline-size: 0;\n    min-block-size: min(4.5rem, 28dvh);');
    expect(compact).toContain("padding-block: var(--space-2);");
    expect(compact).toContain("font-size: var(--text-headline-size);");
    expect(compact).toContain("line-height: var(--text-headline-leading);");
    expect(compact).toContain("gap: var(--space-1);");
    expect(compact).toContain('> [data-slot="dialog-footer-frame"] {\n    margin-top: var(--space-2);\n    padding-top: var(--space-1);');
    expect(compact).toContain('> [data-slot="dialog-footer"] {\n    margin-top: 0;\n    flex-wrap: wrap;');
    expect(compact).toContain('[data-slot="dialog-footer-frame"] button {\n    min-block-size: var(--touch-target);');
    expect(compact).toContain('[data-slot="dialog-heading-row"] > button[aria-label="Close"] {\n    flex-shrink: 0;\n    min-inline-size: var(--touch-target);\n    min-block-size: var(--touch-target);');
    expect(compact).toContain('max-block-size: 3.25rem;');
  });

  test("uses one supported near-opaque modal material and a solid accessible fallback", () => {
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    const base = css.match(/\.glass-dialog\s*\{\s*\/\* Opaque fallback[^}]+\}/)?.[0] ?? "";
    expect(base).toContain("background: var(--card);");
    expect(base).toContain("backdrop-filter: none;");
    const supported = css.split("@supports (background: color-mix(in srgb, white 94%, transparent))")[1]?.split("/* Footer framing")[0] ?? "";
    expect(supported).toContain("background: color-mix(in srgb, var(--card) 94%, transparent);");
    expect(supported).toContain("backdrop-filter: blur(12px) saturate(115%);");
    expect(supported).toContain('.scrim[data-slot="dialog-overlay"]');
    const overlay = css.match(/\.scrim\[data-slot="dialog-overlay"\]\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(overlay).toContain("backdrop-filter: none;");
    const reduced = css.split("@media (prefers-reduced-transparency: reduce)")[1]?.split("@media (prefers-reduced-motion: reduce)")[0] ?? "";
    expect(reduced).toContain("background: var(--card);");
    expect(reduced).toContain('.scrim[data-slot="dialog-overlay"]');
    expect(reduced).toContain("background: var(--ambient-base);");
    const contrast = css.split("@media (prefers-contrast: more)")[1]?.split("@media (forced-colors: active)")[0] ?? "";
    expect(contrast).toContain("background: var(--card);");
    expect(contrast).toContain("backdrop-filter: none;");
    expect(contrast).toContain("--muted-foreground: var(--foreground);");
    const forced = css.split("@media (forced-colors: active)")[1]?.split("/* Keyboard location")[0] ?? "";
    expect(forced).toContain("background: Canvas;");
    expect(forced).toContain("color: CanvasText;");
    expect(forced).toContain("--muted-foreground: CanvasText;");
    expect(forced).toContain("backdrop-filter: none;");
    expect(forced).toContain("border: 1px solid CanvasText;");
    expect(forced).not.toContain("forced-color-adjust: none");
  });

  test("removes only the nested framed footer's duplicate margin", () => {
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    expect(css).toContain('.dialog-safe-frame > [data-slot="dialog-content"] > [data-slot="dialog-footer-frame"] > [data-slot="dialog-footer"] {\n  margin-top: 0;\n}');
  });

  test("reserves at least the standard token gutter or the safe-area inset on all four edges", () => {
    const css = readFileSync(new URL("../../../packages/ui/src/styles/base.css", import.meta.url), "utf8");
    const frameRule = css.match(/\.dialog-safe-frame\s*\{([^}]+)\}/)?.[1] ?? "";
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(frameRule).toContain(`${edge}: max(var(--space-6), env(safe-area-inset-${edge}, 0px));`);
    }
  });
});
