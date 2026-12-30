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

  test("reveals only a fitting current compact focus target inside its own scroll body", async () => {
    const globalStyles = [document.documentElement, document.body].map(node => [node, node.getAttribute("style")] as const);
    const view = testing.render(React.createElement(ui.Dialog, { open: true },
      React.createElement(ui.DialogContent, {
        title: "Compact focus",
        footer: React.createElement(ui.DialogFooter, null, React.createElement("button", { type: "button" }, "Done"))
      }, React.createElement("textarea", { "aria-label": "Guidance" }))));
    const dialog = view.getByRole("dialog");
    const body = dialog.querySelector<HTMLElement>(':scope > [data-slot="dialog-scroll-body"]');
    const field = view.getByRole("textbox", { name: "Guidance" });
    const done = view.getByRole("button", { name: "Done" });
    if (!(body instanceof HTMLDivElement) || !(field instanceof HTMLTextAreaElement)) throw new Error("missing native fixture");
    await testing.waitFor(() => expect(dialog.isConnected).toBe(true));
    done.focus();

    // Mounted structural geometry/timer model, not a native layout/keyboard product receipt.
    const descriptors = new Map<string, PropertyDescriptor | undefined>(["matchMedia", "requestAnimationFrame", "cancelAnimationFrame"].map(key => [key, Object.getOwnPropertyDescriptor(window, key)] as const));
    const callbacks = new Map<number, FrameRequestCallback>();
    const cancelled = new Set<number>();
    let sequence = 0, compact = true, top = 20, extent = 300, targetTop = 160, height = 60, writes = 0, outerWrites = 0;
    const nativeMatches = field.matches.bind(field);
    try {
      Object.defineProperty(window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: compact && query === "(max-height: 480px), (max-width: 360px)" }) });
      Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: (callback: FrameRequestCallback) => { callbacks.set(++sequence, callback); return sequence; } });
      Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: (handle: number) => { cancelled.add(handle); } });
      Object.defineProperty(field, "matches", { configurable: true, value: (selector: string) => selector === ":focus-visible" || nativeMatches(selector) });
      for (let node: HTMLElement | null = field; node; node = node.parentElement) Object.assign(node.style, { visibility: "visible", opacity: "1", display: "block", overflowX: "visible", overflowY: "visible" });
      for (const node of [body, dialog, field]) Object.assign(node.style, { overflowX: "hidden", overflowY: "auto", scrollBehavior: "auto" });
      Object.defineProperties(body, {
        clientLeft: { configurable: true, value: 0 }, clientTop: { configurable: true, value: 0 },
        clientWidth: { configurable: true, value: 200 }, clientHeight: { configurable: true, value: 100 },
        scrollHeight: { configurable: true, get: () => extent },
        scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = value; writes++; } }
      });
      Object.defineProperty(dialog, "scrollTop", { configurable: true, get: () => 7, set: () => { outerWrites++; } });
      Object.defineProperty(dialog, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(0, 0, 240, 260) });
      Object.defineProperty(body, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(10, 100, 200, 100) });
      Object.defineProperty(field, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(20, targetTop - (top - 20), 120, height) });

      const beforeFirst = sequence;
      field.focus();
      expect(document.activeElement === field).toBe(true);
      expect(sequence).toBe(beforeFirst + 1);
      const first = sequence;
      expect(callbacks.has(first)).toBe(true);
      callbacks.get(first)?.(0);
      expect(top).toBe(40);
      expect(writes).toBe(1);
      expect(field.getBoundingClientRect().bottom).toBe(200);
      expect(document.activeElement === field).toBe(true);
      expect(dialog.scrollTop).toBe(7);
      expect(outerWrites).toBe(0);

      // Already exposed, oversized, insufficient scroll range, and fractional
      // exact fit with no safe integer correction all stay untouched.
      for (const geometry of [{ y: 120, h: 60, extent: 300 }, { y: 160, h: 120, extent: 300 }, { y: 160, h: 60, extent: 125 }, { y: 100.4, h: 100, extent: 300 }]) {
        done.focus();
        top = 20; targetTop = geometry.y; height = geometry.h; extent = geometry.extent;
        field.focus();
        callbacks.get(sequence)?.(0);
        expect(top).toBe(20);
        expect(writes).toBe(1);
        expect(document.activeElement === field).toBe(true);
      }

      // A captured old callback, even if delivered after cancellation, cannot
      // move a later focus visit or fight an intervening ordinary wheel action.
      done.focus(); top = 20; targetTop = 160; height = 60; extent = 300;
      field.focus();
      const stale = sequence;
      done.focus();
      expect(cancelled.has(stale)).toBe(true);
      callbacks.get(stale)?.(0);
      expect(document.activeElement === done).toBe(true);
      expect(writes).toBe(1);

      field.focus();
      const wheel = sequence;
      testing.fireEvent.wheel(body);
      expect(cancelled.has(wheel)).toBe(true);
      callbacks.get(wheel)?.(0);
      expect(document.activeElement === field).toBe(true);
      expect(writes).toBe(1);

      done.focus(); compact = false;
      const beforeDesktop = sequence;
      field.focus();
      expect(sequence).toBe(beforeDesktop);
      expect(top).toBe(20);
      expect(outerWrites).toBe(0);

      // A fractional bottom clip can be corrected when both projected edges fit.
      done.focus(); compact = true;
      top = 20; targetTop = 140.4; height = 60; extent = 300;
      field.focus();
      callbacks.get(sequence)?.(0);
      expect(top).toBe(21);
      expect(writes).toBe(2);
      expect(field.getBoundingClientRect().top >= 100).toBe(true);
      expect(field.getBoundingClientRect().bottom <= 200).toBe(true);
      expect(document.activeElement === field).toBe(true);
      expect(outerWrites).toBe(0);
    } finally {
      try { view.unmount(); } finally {
        for (const [node, style] of globalStyles) {
          if (style === null) node.removeAttribute("style");
          else node.setAttribute("style", style);
        }
        for (const [key, descriptor] of descriptors) {
          if (descriptor) Object.defineProperty(window, key, descriptor);
          else Reflect.deleteProperty(window, key);
        }
      }
    }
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
