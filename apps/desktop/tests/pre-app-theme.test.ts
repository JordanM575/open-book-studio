/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import React from "react";
import { mountDom, unmountDom } from "./support/dom";

let testing!: typeof import("@testing-library/react/pure");
let PreAppTheme!: typeof import("../../web/src/PreAppTheme").PreAppTheme;
let useTheme!: typeof import("@ai-book-studio/app/hooks/use-theme").useTheme;

beforeAll(async () => {
  testing = await mountDom();
  ({ PreAppTheme } = await import("../../web/src/PreAppTheme"));
  ({ useTheme } = await import("@ai-book-studio/app/hooks/use-theme"));
});
afterEach(() => testing.cleanup());
afterAll(unmountDom);

const key = "ai-book-studio.theme";

function AppThemeProbe() {
  const theme = useTheme();
  return React.createElement("button", { type: "button", onClick: () => theme.set("light") }, "Choose light");
}

function themeFixture(initialDark: boolean, stored: "light" | "dark" | null) {
  const previous = localStorage.getItem(key);
  const previousTheme = document.documentElement.getAttribute("data-theme");
  const descriptor = Object.getOwnPropertyDescriptor(window, "matchMedia");
  let dark = initialDark;
  const listeners = new Set<() => void>();
  const query = {
    get matches() { return dark; },
    addEventListener: (event: string, listener: () => void) => {
      if (event === "change") listeners.add(listener);
    },
    removeEventListener: (event: string, listener: () => void) => {
      if (event === "change") listeners.delete(listener);
    }
  };
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => query });
  if (stored === null) localStorage.removeItem(key);
  else localStorage.setItem(key, stored);
  document.documentElement.removeAttribute("data-theme");
  return {
    listeners,
    changeSystem(next: boolean) {
      dark = next;
      testing.act(() => { for (const listener of [...listeners]) listener(); });
    },
    restore() {
      testing.cleanup();
      if (descriptor) Object.defineProperty(window, "matchMedia", descriptor);
      else Reflect.deleteProperty(window, "matchMedia");
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
      if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", previousTheme);
    }
  };
}

const beforeApp = (text: string) => React.createElement(PreAppTheme, null, React.createElement("p", null, text));

describe("pre-App web theme ownership", () => {
  test("system dark restores and welcomes before App, then leaves only the real App theme listener", () => {
    const fixture = themeFixture(true, null);
    try {
      const view = testing.render(beforeApp("Opening your library"));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(view.getByText("Opening your library")).toBeTruthy();
      expect(fixture.listeners.size).toBe(1);
      view.rerender(beforeApp("Choose a library"));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(fixture.listeners.size).toBe(1);
      fixture.changeSystem(false);
      expect(document.documentElement.dataset.theme).toBe("light");
      fixture.changeSystem(true);
      expect(document.documentElement.dataset.theme).toBe("dark");

      const previousOwner = [...fixture.listeners][0];
      view.rerender(React.createElement(AppThemeProbe));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(fixture.listeners.size).toBe(1);
      if (!previousOwner) throw new Error("Missing pre-App listener");
      expect(fixture.listeners.has(previousOwner)).toBe(false);
      testing.fireEvent.click(view.getByRole("button", { name: "Choose light" }));
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(localStorage.getItem(key)).toBe("light");
      expect(fixture.listeners.size).toBe(0);
      fixture.changeSystem(true);
      expect(document.documentElement.dataset.theme).toBe("light");
      view.unmount();
      expect(fixture.listeners.size).toBe(0);
    } finally {
      fixture.restore();
    }
  });

  test("persisted dark wins over system light before and after the handoff", () => {
    const fixture = themeFixture(false, "dark");
    try {
      const view = testing.render(beforeApp("Choose a library"));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(fixture.listeners.size).toBe(0);
      view.rerender(React.createElement(AppThemeProbe));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(fixture.listeners.size).toBe(0);
      expect(localStorage.getItem(key)).toBe("dark");
    } finally {
      fixture.restore();
    }
  });

  test("unavailable preference storage still allows the pre-App welcome and follows system", () => {
    const fixture = themeFixture(true, null);
    const failedRead = spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("Synthetic unavailable storage");
    });
    try {
      const view = testing.render(beforeApp("Choose a library"));
      expect(view.getByText("Choose a library")).toBeTruthy();
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(fixture.listeners.size).toBe(1);
      view.unmount();
      expect(fixture.listeners.size).toBe(0);
    } finally {
      failedRead.mockRestore();
      fixture.restore();
    }
  });
});
