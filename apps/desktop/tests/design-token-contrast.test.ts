import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Shared primary actions (Library → New book → Create book, PlanProgress, …) paint
 * `text-primary-foreground` on `bg-primary`. Normal-text WCAG 2.2 AA needs 4.5:1.
 *
 * Dark `primary` is `blue-500` `#0a84ff`. White on it was 3.647:1, so dark
 * `primary-foreground` is `night-950` `#070b1c` at 5.362:1. Light stays white on
 * `#0071e3` at 4.697:1. This test reads the generated CSS, so reverting either token
 * fails the ratio assertion instead of relying on a component-local override.
 */
const root = resolve(import.meta.dir, "../../..");
const css = readFileSync(join(root, "packages/ui/src/styles/tokens.generated.css"), "utf8");

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`tokens.generated.css has no ${selector} block`);
  const end = css.indexOf("}", start);
  if (end === -1) throw new Error(`tokens.generated.css ${selector} block is not closed`);
  return css.slice(start, end);
}

function declaration(blockText: string, name: string): string | undefined {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(blockText);
  return match?.[1]?.trim();
}

const rootBlock = block(":root");
const darkBlock = block('[data-theme="dark"]');

/** Cascade: a theme block value wins over the `:root` value when it is declared. */
function resolveThemeToken(theme: string, name: string): string {
  const themed = declaration(theme === "dark" ? darkBlock : rootBlock, name);
  const value = themed ?? declaration(rootBlock, name);
  if (!value) throw new Error(`tokens.generated.css does not define --${name} for ${theme}`);
  return value;
}

function parseHex(value: string): [number, number, number] {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  const raw = match?.[1];
  if (!raw) throw new Error(`unsupported colour value: ${value}`);
  const hex = raw.length === 3 ? [...raw].map((digit) => digit + digit).join("") : raw;
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16)
  ];
}

function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [red, green, blue] = parseHex(hex);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

function contrast(foreground: string, background: string): number {
  const first = luminance(foreground);
  const second = luminance(background);
  const [lighter, darker] = first >= second ? [first, second] : [second, first];
  return (lighter + 0.05) / (darker + 0.05);
}

function ratio(theme: string): number {
  return contrast(
    resolveThemeToken(theme, "primary-foreground"),
    resolveThemeToken(theme, "primary")
  );
}

describe("primary action text contrast", () => {
  test("light primary keeps white on #0071e3 at 4.697:1", () => {
    expect(resolveThemeToken("light", "primary")).toBe("#0071e3");
    expect(resolveThemeToken("light", "primary-foreground")).toBe("#ffffff");
    expect(ratio("light")).toBeCloseTo(4.697, 2);
    expect(ratio("light")).toBeGreaterThanOrEqual(4.5);
  });

  test("dark primary uses night-950 on #0a84ff at 5.362:1", () => {
    expect(resolveThemeToken("dark", "primary")).toBe("#0a84ff");
    expect(resolveThemeToken("dark", "primary-foreground")).toBe("#070b1c");
    expect(ratio("dark")).toBeCloseTo(5.362, 2);
    expect(ratio("dark")).toBeGreaterThanOrEqual(4.5);
  });
});
