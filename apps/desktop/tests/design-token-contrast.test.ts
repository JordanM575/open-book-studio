import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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

const uiComponents = join(root, "packages/ui/src/components");
const buttonSource = readFileSync(join(uiComponents, "button.tsx"), "utf8");
const noticeSource = readFileSync(join(uiComponents, "notice.tsx"), "utf8");

/**
 * The reviewed Library header hover: light darkens the mix instead of brightening the whole
 * control (brightness(1.05) on white-over-primary drops to 4.309:1), and dark keeps the brightness
 * lift only after the wave169 night-950 text token. The weight is captured so the ratio below is
 * computed from the class that actually ships, not a copy of the number.
 */
const themeAwareHover = /not-dark:hover:bg-\[color-mix\(in_srgb,var\(--primary\)_(\d+)%,var\(--neutral-1000\)\)\]/;

/** The first class string carrying `bg-primary`: the shared primary action in each file. */
function primaryClass(source: string, file: string): string {
  const match = /"([^"]*bg-primary[^"]*)"/.exec(source);
  if (!match?.[1]) throw new Error(`${file} has no primary class string`);
  return match[1];
}

function mix(foreground: string, background: string, weight: number): string {
  const front = parseHex(foreground);
  const back = parseHex(background);
  const channels = front.map((channel, index) =>
    Math.round(channel * weight + (back[index] ?? 0) * (1 - weight))
  );
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function brighten(hex: string, factor: number): string {
  return `#${parseHex(hex)
    .map((channel) => Math.min(255, Math.round(channel * factor)).toString(16).padStart(2, "0"))
    .join("")}`;
}

describe("primary action hover contrast", () => {
  for (const [file, source] of [["button.tsx", buttonSource], ["notice.tsx", noticeSource]] as const) {
    test(`${file} primary hover is theme-aware, not an unconditional filter`, () => {
      const classes = primaryClass(source, file);
      expect(classes).toContain("bg-primary");
      expect(classes).toContain("text-primary-foreground");
      expect(classes).toContain("hover:brightness-100");
      expect(classes).toContain("dark:hover:brightness-105");
      expect(themeAwareHover.test(classes)).toBe(true);
      expect(/(?<!dark:)hover:brightness-105/.test(classes)).toBe(false);
    });
  }

  test("light primary hover darkening keeps white above AA", () => {
    const classes = primaryClass(buttonSource, "button.tsx");
    const weightText = themeAwareHover.exec(classes)?.[1];
    if (!weightText) throw new Error("button primary hover lost the color-mix");
    const hover = mix(
      resolveThemeToken("light", "primary"),
      resolveThemeToken("light", "neutral-1000"),
      Number(weightText) / 100
    );
    expect(hover).toBe("#0068d1");
    expect(hover).not.toBe(resolveThemeToken("light", "primary"));
    expect(contrast("#ffffff", hover)).toBeCloseTo(5.383, 2);
    expect(contrast("#ffffff", hover)).toBeGreaterThanOrEqual(4.5);
  });

  test("dark primary hover brightening keeps night-950 above AA", () => {
    const classes = primaryClass(buttonSource, "button.tsx");
    expect(classes).toContain("dark:hover:brightness-105");
    const hoverForeground = brighten(resolveThemeToken("dark", "primary-foreground"), 1.05);
    const hoverBackground = brighten(resolveThemeToken("dark", "primary"), 1.05);
    expect(contrast(hoverForeground, hoverBackground)).toBeCloseTo(5.699, 2);
    expect(contrast(hoverForeground, hoverBackground)).toBeGreaterThanOrEqual(4.5);
  });

  test("danger keeps its unconditional hover filter", () => {
    const danger = /const danger = "([^"]+)"/.exec(buttonSource)?.[1];
    if (!danger) throw new Error("button.tsx has no danger variant");
    expect(danger).toContain("hover:brightness-105");
    expect(danger).not.toContain("dark:hover:brightness-105");
  });
});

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

describe("non-ring keyboard location", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const surface of ["background", "card", "secondary", "input", "primary", "destructive", "muted"]) {
      test(`${theme} focus mark contrasts with ${surface}`, () => {
        expect(contrast(resolveThemeToken(theme, "focus-indicator"), resolveThemeToken(theme, surface)))
          .toBeGreaterThanOrEqual(3);
      });
    }
  }

  test("the normal mark remains visible on actual shared primary and danger hover surfaces", () => {
    const lightMark = resolveThemeToken("light", "focus-indicator");
    const darkMark = resolveThemeToken("dark", "focus-indicator");
    const hoverWeight = themeAwareHover.exec(primaryClass(buttonSource, "button.tsx"))?.[1];
    if (!hoverWeight) throw new Error("Missing actual primary hover source.");
    expect(contrast(lightMark, mix(resolveThemeToken("light", "primary"),
      resolveThemeToken("light", "neutral-1000"), Number(hoverWeight) / 100))).toBeGreaterThanOrEqual(3);
    expect(contrast(brighten(darkMark, 1.05), brighten(resolveThemeToken("dark", "primary"), 1.05)))
      .toBeGreaterThanOrEqual(3);
    for (const theme of ["light", "dark"] as const) {
      expect(contrast(brighten(resolveThemeToken(theme, "focus-indicator"), 1.05),
        brighten(resolveThemeToken(theme, "destructive"), 1.05))).toBeGreaterThanOrEqual(3);
    }
  });

  test("shared renderer source keeps its visible non-ring cue and distinct invalid styling", () => {
    const base = readFileSync(join(root, "packages/ui/src/styles/base.css"), "utf8");
    expect(base).not.toContain("outline: 2px solid var(--ring)");
    expect(base).toContain("background-image: linear-gradient(var(--focus-indicator), var(--focus-indicator));");
    expect(base).toContain("background-size: min(24px, 60%) 3px;");
    expect(base).toContain('label:not([data-focus-proxy="native-choice"]):has(> :is(input[type="checkbox"], input[type="radio"], input[type="range"]):focus-visible)');
    const proxy = 'label[data-focus-proxy="native-choice"]:has(> input[type="checkbox"].sr-only:focus-visible)::after';
    expect(base.split(proxy)).toHaveLength(3);
    expect(base).toContain(proxy + ' {\n  content: "";\n  position: absolute;');
    expect(base).toContain(proxy + ' {\n    background-color: Highlight;\n    forced-color-adjust: none;');
    expect(base).toContain('[data-slot="switch"]:focus-visible::before');
    expect(base).toContain("@media (forced-colors: active)");
    expect(base).toContain("background-color: Highlight;");
    expect(base).toContain("color: HighlightText;");
    expect(readFileSync(join(uiComponents, "switch.tsx"), "utf8")).toContain("aria-invalid:ring-destructive/20");
    expect(readFileSync(join(uiComponents, "textarea.tsx"), "utf8")).toContain("aria-invalid:ring-destructive/20");
  });

  test("no explicit positive focus ring, outline, or inset focus shadow remains on shared JSX controls", () => {
    const focusUtility = /\bfocus(?:-visible|-within)?\]?(?:\/field-label)?:-?(?:ring-(?!0\b)|outline-(?!none\b)|shadow-\[inset|border-ring|border-\[var\(--ring\)\])/u;
    const inspect = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) inspect(path);
        else if (entry.isFile() && path.endsWith(".tsx"))
          expect(focusUtility.test(readFileSync(path, "utf8"))).toBe(false);
      }
    };
    inspect(join(root, "packages/app/src"));
    inspect(join(root, "packages/ui/src"));
  });
});
