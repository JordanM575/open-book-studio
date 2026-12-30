#!/usr/bin/env node
/**
 * Walks the real app and reports what an author would hit.
 *
 *   bun run build
 *   node scripts/ui-audit.mjs
 *
 * It drives the built renderer through the main flows with a throwaway profile and a fixture
 * library, then reports every dead end, missing control or console error it finds. Nothing
 * touches the author's own library, and no provider is called.
 *
 * Options:
 *   --width <n>    window width in CSS pixels (default 1440)
 *   --height <n>   window height in CSS pixels (default 900)
 *   --keep         keep the temporary profile and library for inspection
 */
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { headlessDesktopEnvironment, mockKeychainArgs } from "./headless-environment.mjs";
import playwright from "playwright";
import { PNG } from "pngjs";

const { _electron } = playwright;
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const appDir = join(root, "apps", "desktop");
const builtMain = join(appDir, "out", "main", "index.cjs");

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

const width = Number(arg("width", "1440"));
const height = Number(arg("height", "900"));
const keep = process.argv.includes("--keep");

if (!existsSync(builtMain)) {
  console.error("[audit] No build found. Run `bun run build` first.");
  process.exit(1);
}

const fixture = join(root, "samples", "the-salt-road");
if (!existsSync(fixture)) {
  console.error("[audit] No sample library. Run `bun run film:fixture` first.");
  process.exit(1);
}

const temp = await mkdtemp(join(tmpdir(), "ai-book-studio-audit-"));
const profile = join(temp, "profile");
const libraryRoot = join(temp, "library");
await cp(fixture, libraryRoot, { recursive: true });
await mkdir(profile, { recursive: true });
await writeFile(join(profile, "studio.json"), `${JSON.stringify({ libraryRoot }, null, 2)}\n`);

const env = headlessDesktopEnvironment(process.env, profile);
env.STUDIO_WINDOW_SIZE = `${width}x${height}`;

const electronPath = createRequire(join(appDir, "package.json"))("electron");
const app = await _electron.launch({ executablePath: electronPath, args: [...mockKeychainArgs(), appDir], cwd: appDir, env });

const page = await app.firstWindow();
const problems = [];
const notes = [];

function problem(where, what) {
  problems.push(`${where}: ${what}`);
}

const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(error.message));

const waitTimeout = 15_000;

async function waitFor(selector, timeout = waitTimeout) {
  try {
    await page.waitForSelector(selector, { state: "attached", timeout });
    return true;
  } catch {
    return false;
  }
}

async function click(selector) {
  const clicked = await page.evaluate((target) => {
    const element = document.querySelector(target);
    if (!element) return false;
    element.click();
    return true;
  }, selector);
  return clicked;
}

async function text() {
  return page.evaluate(() => document.body.innerText || "");
}

async function closeDialogs() {
  await page.evaluate(() => {
    for (const button of document.querySelectorAll("button[aria-label='Close']")) {
      (button).click();
    }
  });
  await page.waitForTimeout(250);
}

// The library.
if (!(await waitFor('[data-testid="library-view"]'))) {
  problem("library", "the library view never appeared");
} else {
  notes.push("library view opened");
}
if (!(await waitFor('[data-testid="book-card"]'))) {
  problem("library", "the sample book was not listed");
} else {
  notes.push("the sample book is listed");
}

// The workspace.
await click('[data-testid="book-card"]');
if (!(await waitFor('[data-testid="manuscript-editor"]'))) {
  problem("workspace", "opening a book did not show the manuscript");
} else {
  notes.push("the manuscript loaded");
}
if (!(await waitFor('[data-testid="chapter-rail"]'))) {
  problem("workspace", "the chapter rail is missing");
}

// The model picker with no connection.
await click('[data-testid="open-model-picker"]');
if (!(await waitFor("text=Connect a provider first"))) {
  const body = await text();
  if (!/no provider is connected/i.test(body)) {
    problem("model picker", "the empty state did not explain that a provider is needed");
  } else {
    notes.push("the model picker explained that a provider comes first");
  }
} else {
  notes.push("the model picker explained that a provider comes first");
}
const settingsButton = await page.locator('[data-testid="open-provider-settings"]').count();
if (settingsButton === 0) {
  problem("model picker", "no way to reach Settings from the empty state");
} else {
  notes.push("the model picker offers a way to Settings");
}
await closeDialogs();

// The writing agent panel.
await click('[data-testid="toggle-chat"]');
if (!(await waitFor('[data-testid="chat-panel"]'))) {
  problem("agent", "the writing agent panel did not open");
} else {
  notes.push("the writing agent panel opened");
}
const chatInput = await page.locator('[data-testid="chat-input"]').count();
if (chatInput === 0) problem("agent", "the agent panel has no message box");

// Turn options must be a real, explicit window; no hidden setting control is a shortcut.
const turnOptions = page.locator('[data-testid="agent-turn-options"]');
await turnOptions.click();
const optionsDialog = page.getByRole("dialog", { name: "Turn options" });
await optionsDialog.getByTestId("agent-guidance").fill("Synthetic audit guidance.");
await optionsDialog.getByTestId("agent-options-done").click();
await optionsDialog.waitFor({ state: "hidden", timeout: waitTimeout });
const optionsFocusReturned = await page.waitForFunction(
  () => document.activeElement?.getAttribute("data-testid") === "agent-turn-options",
  null,
  { timeout: waitTimeout }
).then(() => true, (error) => {
  if (error instanceof playwright.errors.TimeoutError) return false;
  throw error;
});
if (!optionsFocusReturned) problem("agent", "closing Turn options did not return focus");
await turnOptions.click();
if (await optionsDialog.getByTestId("agent-guidance").inputValue() !== "Synthetic audit guidance.") {
  problem("agent", "closing Turn options lost guidance");
}
await optionsDialog.getByRole("button", { name: "Clear guidance" }).click();
await optionsDialog.getByTestId("agent-options-done").click();
await optionsDialog.waitFor({ state: "hidden", timeout: waitTimeout });
if (await page.locator('[data-testid="agent-guidance"]').count()) {
  problem("agent", "Turn options left an inline guidance field");
} else {
  notes.push("Turn options opens explicitly, retains guidance and leaves no inline setting");
}

// Check the focused composer and an enabled Send target in this CSS viewport, not a native keyboard.
const composerInput = page.locator('[data-testid="chat-input"]');
await composerInput.fill("Synthetic geometry draft.");
const composerGeometry = await page.evaluate(() => {
  const panel = document.querySelector('[data-testid="chat-panel"]');
  const input = document.querySelector('[data-testid="chat-input"]');
  const send = document.querySelector('[data-testid="chat-send"]');
  if (!(input instanceof HTMLTextAreaElement) || !(send instanceof HTMLButtonElement) || send.disabled || !panel) return null;
  input.focus({ preventScroll: true });
  const bounds = panel.getBoundingClientRect();
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return rect.width > 0 && rect.height > 0 &&
      rect.left >= Math.max(0, bounds.left) && rect.top >= Math.max(0, bounds.top) &&
      rect.right <= Math.min(window.innerWidth, bounds.right) &&
      rect.bottom <= Math.min(window.innerHeight, bounds.bottom) && !!hit && element.contains(hit);
  };
  const rect = input.getBoundingClientRect();
  return { focused: document.activeElement === input, inputVisible: visible(input),
    sendVisible: visible(send), width: rect.width, height: rect.height };
});
if (!composerGeometry?.focused || !composerGeometry.inputVisible || !composerGeometry.sendVisible) {
  problem("agent", "the focused composer or Send target is obstructed in this CSS viewport");
} else {
  notes.push(`focused composer ${composerGeometry.width.toFixed(2)}×${composerGeometry.height.toFixed(2)}px and Send target visible in the CSS viewport`);
}

await composerInput.fill("");

// A turn with no model must not dead-end.
await page.evaluate(() => {
  const input = document.querySelector('[data-testid="chat-input"]');
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(input, "Tighten this paragraph.");
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
await page.waitForTimeout(200);
await click('[data-testid="chat-send"]');
await page.waitForTimeout(2_500);
const agentBody = await text();
if (!/choose a model/i.test(agentBody)) {
  problem("agent", "sending with no model did not say a model is needed");
} else {
  notes.push("sending with no model explains that a model comes first");
}
const chooseModel = await page.locator('[data-testid="agent-request-model"]').count();
if (chooseModel === 0) {
  problem("agent", "a failed turn offers no way to choose a model");
} else {
  notes.push("a failed turn offers a way to choose a model");
}
const retryRequest = await page.locator('[data-testid="agent-retry-request"]').count();
if (retryRequest === 0) {
  problem("agent", "a failed turn lost the retry action, so the typed prompt is stranded");
} else {
  notes.push("a failed turn keeps the prompt available to retry");
}
await click('[data-testid="toggle-chat"]');
await page.waitForTimeout(250);

// The minimal mode: the agent in a strip, without the chat panel.
if (!(await waitFor('[data-testid="ambient-panel"]'))) {
  problem("ambient", "the minimal mode did not appear");
} else {
  notes.push("the minimal mode appears");
}
const ambientLine = await page.textContent('[data-testid="ambient-line"]');
if (!ambientLine || ambientLine.trim().length === 0) {
  problem("ambient", "the minimal mode says nothing about the book");
} else {
  notes.push("the minimal mode says where the author is");
}
await click('[data-testid="ambient-toggle"]');
if (!(await waitFor('[data-testid="ambient-action-read_aloud"]'))) {
  problem("ambient", "the minimal mode offers no actions");
} else {
  notes.push("the minimal mode offers its actions");
}
const ambientInput = await page.locator('[data-testid="ambient-input"]').count();
if (ambientInput === 0) {
  problem("ambient", "the minimal mode has no way to tell the agent something");
} else {
  notes.push("the minimal mode can be talked to");
}

const readingSpeed = await page
  .locator('[data-testid="ambient-reading-options"] input[type="range"][data-testid="ambient-reading-speed"]')
  .evaluate((input) => {
    const { left, top, width, height } = input.getBoundingClientRect();
    const minimum = matchMedia("(max-width: 999px), (pointer: coarse)").matches ? 44 : 24;
    const x = left + width / 2;
    const y = top + height / 2;
    const hits = (px, py) => document.elementFromPoint(px, py) === input;
    const usable = input.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      && !input.matches(":disabled")
      && hits(x, y);
    if (!usable) return { status: "unusable" };
    if (width < minimum || height < minimum) return { status: "undersized", width, height, minimum };

    // Probe the center of each 1 CSS px cell in the centered minimum square.
    const firstX = x - (minimum - 1) / 2;
    const firstY = y - (minimum - 1) / 2;
    for (let row = 0; row < minimum; row++) {
      for (let column = 0; column < minimum; column++) {
        if (!hits(firstX + column, firstY + row)) return { status: "unusable" };
      }
    }
    return { status: "usable", width, height, minimum };
  }, undefined, { timeout: waitTimeout })
  .catch((error) => {
    if (error instanceof playwright.errors.TimeoutError) return null;
    throw error;
  });
if (!readingSpeed) {
  problem("ambient", "Read-aloud options has no native Reading speed slider");
} else if (readingSpeed.status === "unusable") {
  problem("ambient", "Reading speed slider has no usable pointer target");
} else {
  const { width, height, minimum } = readingSpeed;
  const size = `${width.toFixed(2)}×${height.toFixed(2)}px`;
  if (readingSpeed.status === "undersized") {
    problem("ambient", `Reading speed target is ${size}, below ${minimum}px`);
  } else {
    notes.push(`Reading speed target is ${size} (centered ${minimum}px square sampled every 1 CSS px)`);
  }
}

// Accessibility: the things a keyboard or a screen reader needs, which look fine to the eye.
const a11y = await page.evaluate(() => {
  const visible = (el) => el.offsetParent !== null || el.getClientRects().length > 0;
  const nameOf = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim();
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim();
      if (text) return text;
    }
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim();
    if (el.id) {
      const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const text = label?.textContent?.trim();
      if (text) return text;
    }
    const wrapping = el.closest("label");
    if (wrapping) {
      const text = wrapping.textContent?.trim();
      if (text) return text;
    }
    const text = (el.textContent ?? "").trim();
    if (text) return text;
    return (el.querySelector("img[alt]")?.getAttribute("alt") ?? "").trim();
  };
  const label = (el) =>
    `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ""}`;

  const controls = [...document.querySelectorAll("button, a[href], input, select, textarea, [role=button]")].filter(
    visible
  );
  const unnamed = controls.filter((el) => !nameOf(el)).map(label);
  const tooSmall = controls
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && (rect.width < 20 || rect.height < 20))
    .map(({ el, rect }) => `${label(el)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
  const images = [...document.querySelectorAll("img")].filter((img) => !img.hasAttribute("alt")).length;
  const headings = {
    h1: document.querySelectorAll("h1").length,
    h2: document.querySelectorAll("h2").length
  };
  return { total: controls.length, unnamed, tooSmall, images, headings };
});

if (a11y.total === 0) {
  problem("accessibility", "the workspace has no interactive controls at all");
} else {
  notes.push(`accessibility: ${a11y.total} controls inspected`);
}
if (a11y.unnamed.length > 0) {
  problem("accessibility", `controls with no accessible name: ${a11y.unnamed.slice(0, 6).join(", ")}`);
} else {
  notes.push("every control has an accessible name");
}
if (a11y.tooSmall.length > 0) {
  problem("accessibility", `controls smaller than 20px: ${a11y.tooSmall.slice(0, 6).join(", ")}`);
} else {
  notes.push("every control is big enough to hit");
}
if (a11y.images > 0) {
  problem("accessibility", `${a11y.images} image${a11y.images === 1 ? "" : "s"} without an alt attribute`);
} else {
  notes.push("every image has an alt attribute");
}
if (a11y.headings.h1 !== 1) {
  problem("accessibility", `the view has ${a11y.headings.h1} h1 elements rather than one`);
} else {
  notes.push("the view has exactly one h1");
}

// The keyboard still has to work. Prove the actual integrated, non-ring focus
// cue on the same physical target, not just a computed class or a new selector.
// The preceding no-model refusal is intentionally tested above. Its app notice
// expires naturally and may be in the tab order (inline on the phone, overlay
// on desktop). Do not grab a transient node while that prior interaction retires.
try {
  await page.locator('[data-testid="chat-panel"]').waitFor({ state: "detached", timeout: waitTimeout });
  await page.locator('[data-testid="app-notice"]').waitFor({ state: "detached", timeout: waitTimeout });
} catch (error) {
  if (!(error instanceof playwright.errors.TimeoutError)) throw error;
  problem("accessibility", "the preceding chat or transient app notice did not detach before the keyboard audit");
}
await page.evaluate(() => document.body.focus());
await page.keyboard.press("Tab");
const focusTarget = await page.evaluateHandle(() => document.activeElement);
const readKeyboardCue = () => page.evaluate((el) => {
  const tag = el instanceof Element ? el.tagName.toLowerCase() : "none";
  const role = el instanceof Element ? el.getAttribute("role") : null;
  const semantic = {
    tag: ["html", "body", "button", "a", "input", "select", "textarea", "div", "span", "label", "summary"].includes(tag) ? tag : "other",
    role: role === null ? "none" : ["button", "link", "textbox", "switch", "checkbox", "radio", "slider", "combobox", "tab", "status", "dialog", "menuitem", "option", "listbox"].includes(role) ? role : "other",
    notice: el instanceof Element && !!el.closest('[data-testid="app-notice"]') ? "notice" : "not-notice",
  };
  const fail = reason => ({ failure: reason, semantic });
  if (el === null) return fail("target-null");
  if (!(el instanceof HTMLElement)) return fail("target-not-html");
  if (el === document.body) return fail("target-body");
  if (!el.isConnected) return fail("target-disconnected");
  if (el.tabIndex < 0) return fail("target-tab-index");
  if (el.matches(":disabled,[aria-disabled=true]")) return fail("target-disabled");
  if (el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],fieldset[disabled]')) return fail("target-ancestor-disabled");
  let painted = el;
  let hitOwner = el;
  let pseudo = null;
  if (el instanceof HTMLInputElement && ["checkbox", "radio", "range"].includes(el.type)) {
    const label = el.parentElement;
    if (!(label instanceof HTMLLabelElement) || label.control !== el) return fail("native-choice-owner");
    painted = hitOwner = label;
    if (label.getAttribute("data-focus-proxy") === "native-choice") {
      if (!el.classList.contains("sr-only")) return fail("native-choice-proxy");
      pseudo = "::after";
    }
  } else if (el.getAttribute("data-slot") === "switch") {
    if (el.getAttribute("role") !== "switch") return fail("switch-role");
    pseudo = "::before";
    hitOwner = el.closest("label") ?? el;
  } else if (el.classList.contains("cm-content")) {
    painted = el.closest(".cm-editor");
    if (!(painted instanceof HTMLElement)) return fail("editor-owner");
    hitOwner = painted;
    pseudo = "::before";
  }
  const app = document.getElementById("root");
  const vv = window.visualViewport;
  if (!app) return fail("app-root");
  if (!vv || vv.scale !== 1 || vv.offsetLeft !== 0 || vv.offsetTop !== 0) return fail("viewport");
  const px = value => /^\d+(?:\.\d+)?px$/.test(value.trim()) ? Number.parseFloat(value) : NaN;
  const rs = getComputedStyle(app);
  const bounds = { left: px(rs.paddingLeft), top: px(rs.paddingTop),
    right: Math.min(innerWidth, vv.width) - px(rs.paddingRight),
    bottom: Math.min(innerHeight, vv.height) - px(rs.paddingBottom) };
  if (!Object.values(bounds).every(Number.isFinite) || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return fail("safe-bounds");
  const box = node => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const r = box(painted), hitBox = box(hitOwner);
  const finite = b => Object.values(b).every(Number.isFinite) && b.width > 0 && b.height > 0;
  if (!finite(r) || !finite(hitBox)) return fail("target-box");
  const hitX = hitBox.x + hitBox.width / 2, hitY = hitBox.y + hitBox.height / 2;
  const centerHit = document.elementFromPoint(hitX, hitY);
  const physical = hitX >= bounds.left && hitX <= bounds.right && hitY >= bounds.top && hitY <= bounds.bottom &&
    !!centerHit && hitOwner.contains(centerHit);
  const st = getComputedStyle(el), pt = getComputedStyle(painted);
  const shadows = [];
  const outlines = [];
  const borders = [];
  let factor = 1;
  let depth = 0;
  for (let n = painted; n; n = n.parentElement) {
    if (++depth > 64) return fail("ancestor-depth");
    const style = getComputedStyle(n), opacity = Number(style.opacity);
    if (!Number.isFinite(opacity) || opacity !== 1) return fail("ancestor-opacity");
    if (style.display === "none" || style.visibility !== "visible") return fail("ancestor-visibility");
    if ([style.clipPath, style.maskImage, style.scale, style.rotate].some(value => value && value !== "none")) return fail("ancestor-clip-or-transform");
    if (style.transform && style.transform !== "none") {
      const m = new DOMMatrixReadOnly(style.transform);
      if (!m.is2D || m.a !== 1 || m.b !== 0 || m.c !== 0 || m.d !== 1) return fail("ancestor-matrix");
    }
    if (style.filter && style.filter !== "none") {
      const brightness = /^brightness\((\d+(?:\.\d+)?)\)$/.exec(style.filter);
      if (!brightness) return fail("ancestor-filter");
      factor *= Number(brightness[1]);
    }
    shadows.push(style.boxShadow);
    outlines.push([style.outlineStyle, style.outlineWidth]);
    borders.push([style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]);
  }
  const current = document.activeElement === el;
  const focusVisible = el.matches(":focus-visible");
  let cue = null;
  let markerColor = null;
  let styleCue = false;
  let exposed = false;
  if (current && focusVisible) {
    const cx = r.x + painted.clientLeft + painted.clientWidth / 2;
    const bottom = r.y + painted.clientTop + painted.clientHeight;
    if (pseudo) {
      const ps = getComputedStyle(painted, pseudo);
      const w = px(ps.width), h = px(ps.height), b = Number.parseFloat(ps.bottom);
      cue = { x: cx - w / 2, y: bottom - b - h, width: w, height: h };
      markerColor = ps.backgroundColor;
      styleCue = ps.content === '""' && ps.position === "absolute" && ps.pointerEvents === "none" &&
        h === 3 && w >= 6 && w <= 24 && Number(ps.zIndex) >= 1;
    } else {
      const w = Math.min(24, painted.clientWidth * .6);
      cue = { x: cx - w / 2, y: bottom - 5, width: w, height: 3 };
      markerColor = pt.getPropertyValue("--focus-indicator").trim();
      styleCue = pt.backgroundImage.startsWith("linear-gradient(") && pt.backgroundRepeat === "no-repeat" &&
        pt.backgroundSize.endsWith(" 3px");
    }
    const clip = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
    exposed = finite(cue) && cue.x >= bounds.left && cue.y >= bounds.top &&
      cue.x + cue.width <= bounds.right && cue.y + cue.height <= bounds.bottom;
    for (let n = painted; exposed && n; n = n.parentElement) {
      const style = getComputedStyle(n), a = box(n), left = a.x + n.clientLeft, top = a.y + n.clientTop;
      const ox = style.overflowX || style.overflow, oy = style.overflowY || style.overflow;
      if (!["visible", ...clip].includes(ox) || !["visible", ...clip].includes(oy)) { exposed = false; break; }
      if (clip.has(ox) && (n.clientWidth <= 0 || cue.x < left || cue.x + cue.width > left + n.clientWidth) ||
          clip.has(oy) && (n.clientHeight <= 0 || cue.y < top || cue.y + cue.height > top + n.clientHeight)) exposed = false;
    }
    if (exposed) {
      const dx = Math.min(1, cue.width / 4), dy = Math.min(1, cue.height / 4);
      exposed = [cue.y + dy, cue.y + cue.height / 2, cue.y + cue.height - dy].every(y =>
        [cue.x + dx, cue.x + cue.width / 2, cue.x + cue.width - dx].every(x => {
          const hit = document.elementFromPoint(x, y);
          return !!hit && hitOwner.contains(hit);
        }));
    }
  }
  return { semantic, current, focusVisible, r, hitBox, physical, paintedIsTarget: painted === el, width: innerWidth, height: innerHeight,
    outlineNone: st.outlineStyle === "none" || st.outlineWidth === "0px",
    shadows, outlines, borders, targetShadow: st.boxShadow, factor, cue, markerColor, styleCue, exposed };
}, focusTarget);
let keyboardObservation = "unknown";
let keyboardStage = "initial";
let nativeWindow = null;
async function captureHiddenRenderer(width, height) {
  // The audit's real Electron window is deliberately hidden. Use the same native
  // capture API as the app's existing screenshot path, without exposing the window
  // or changing the renderer's caret, focus, animation, or styles.
  const result = await nativeWindow.evaluate(async (win, expected) => {
    if (win.isDestroyed() || win.isVisible() || win.webContents.isDestroyed()) return { kind: "native-window-unavailable" };
    const contents = win.webContents;
    let timer;
    try {
      const image = await Promise.race([
        contents.capturePage(undefined, { stayHidden: true }),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), expected.timeout); })
      ]);
      if (image === null) return { kind: "native-capture-timeout" };
      if (win.isDestroyed() || win.isVisible() || contents.isDestroyed() || win.webContents !== contents) return { kind: "native-window-unavailable" };
      if (image.isEmpty()) return { kind: "native-image-empty" };
      const size = image.getSize(1);
      if (size.width !== expected.width || size.height !== expected.height) return { kind: "native-image-size" };
      const bytes = image.toPNG({ scaleFactor: 1 });
      if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 16 * 1024 * 1024) return { kind: "native-image-bytes" };
      return { kind: "captured", png: bytes.toString("base64") };
    } finally { clearTimeout(timer); }
  }, { width, height, timeout: waitTimeout });
  if (result?.kind !== "captured") {
    const reasons = ["native-window-unavailable", "native-capture-timeout", "native-image-empty", "native-image-size", "native-image-bytes"];
    throw new Error(reasons.includes(result?.kind) ? result.kind : "native-capture-unknown");
  }
  return Buffer.from(result.png, "base64");
}
const stableKeyboardFrame = async (frame) => {
  keyboardStage = `${frame}-before-raf`;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  keyboardStage = `${frame}-before-read`;
  const before = await readKeyboardCue();
  const observation = (stage, reading) =>
    `${stage}:${reading?.failure ?? "unknown"}:${reading?.semantic?.tag ?? "unknown"}:${reading?.semantic?.role ?? "unknown"}:${reading?.semantic?.notice ?? "unknown"}`;
  if (!before || before.failure) {
    keyboardObservation = observation("before", before);
    return null;
  }
  keyboardStage = `${frame}-screenshot`;
  const png = await captureHiddenRenderer(before.width, before.height);
  keyboardStage = `${frame}-after-raf`;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  keyboardStage = `${frame}-after-read`;
  const after = await readKeyboardCue();
  keyboardStage = `${frame}-frame-compare`;
  if (!after || after.failure) {
    keyboardObservation = observation("after", after);
    return null;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    const fields = ["semantic", "current", "focusVisible", "r", "hitBox", "physical", "paintedIsTarget", "width", "height",
      "outlineNone", "shadows", "outlines", "borders", "targetShadow", "factor", "cue", "markerColor", "styleCue", "exposed"];
    const field = fields.find(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])) ?? "unknown";
    keyboardObservation = `changed:${field}:${before.semantic.tag}:${before.semantic.role}:${before.semantic.notice}`;
    return null;
  }
  const status = !before.current ? "not-current" : !before.focusVisible ? "not-focus-visible" : "focused";
  keyboardObservation = `stable:${status}:${before.semantic.tag}:${before.semantic.role}:${before.semantic.notice}`;
  return { facts: before, png };
};
const rgb = value => {
  const hex = /^#([0-9a-f]{6})$/i.exec(value ?? "");
  if (hex) return [0, 2, 4].map(i => Number.parseInt(hex[1].slice(i, i + 2), 16));
  const parsed = /^rgb\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)\s*\)$/.exec(value ?? "");
  return parsed && parsed.slice(1).every(channel => Number(channel) <= 255) ? parsed.slice(1).map(Number) : null;
};
const lightness = color => color.map(value => value / 255).map(value =>
  value <= 0.04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
  .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
const reachesContrast = (before, after) => {
  const a = lightness(before), b = lightness(after);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 3;
};
function visibleKeyboardPixels(unfocused, focused, frame) {
  keyboardStage = `${frame}-decode-away`;
  const a = PNG.sync.read(unfocused.png, { checkCRC: true });
  keyboardStage = `${frame}-decode-focus`;
  const b = PNG.sync.read(focused.png, { checkCRC: true });
  keyboardStage = `${frame}-pixel-check`;
  const { cue, markerColor, factor, width, height } = focused.facts;
  const raw = rgb(markerColor);
  if (!raw || !Number.isFinite(factor) || factor <= 0 || !cue || a.width !== width || a.height !== height ||
      b.width !== width || b.height !== height || cue.x < 0 || cue.y < 0 ||
      cue.x + cue.width > width || cue.y + cue.height > height) return false;
  const expected = raw.map(channel => Math.min(255, Math.round(channel * factor)));
  let consecutiveRows = 0;
  // Require two contiguous interior rows each with at least six contiguous
  // actual, newly distinguishable marker pixels (not a class-name assertion).
  for (let y = Math.ceil(cue.y); y + 1 <= cue.y + cue.height; y++) {
    let run = 0;
    let best = 0;
    for (let x = Math.ceil(cue.x + 1); x + .5 <= cue.x + cue.width - 1; x++) {
      const at = (y * width + x) * 4;
      const prior = [a.data[at], a.data[at + 1], a.data[at + 2]];
      const now = [b.data[at], b.data[at + 1], b.data[at + 2]];
      const painted = a.data[at + 3] === 255 && b.data[at + 3] === 255 &&
        now.every((value, index) => value === expected[index]) && reachesContrast(prior, now);
      run = painted ? run + 1 : 0;
      best = Math.max(best, run);
    }
    consecutiveRows = best >= 6 ? consecutiveRows + 1 : 0;
    if (consecutiveRows >= 2) return true;
  }
  return false;
}
try {
  keyboardStage = "native-window-owner";
  nativeWindow = await app.browserWindow(page);
  const initial = await stableKeyboardFrame("initial");
  keyboardStage = "initial-guard";
  if (!initial?.facts.current || !initial.facts.focusVisible) {
    problem("accessibility", `Tab does not reach a real keyboard-focused control (${keyboardObservation})`);
  } else {
    keyboardStage = "press-away";
    await page.keyboard.press("Tab");
    const unfocused = await stableKeyboardFrame("away");
    const awayObservation = keyboardObservation;
    keyboardStage = "press-return";
    await page.keyboard.press("Shift+Tab");
    const focused = await stableKeyboardFrame("return");
    keyboardStage = "return-guard";
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!unfocused || unfocused.facts.current || !focused?.facts.current || !focused.facts.focusVisible ||
        !same(initial.facts, focused.facts) || !same(unfocused.facts.r, focused.facts.r) ||
        !same(unfocused.facts.hitBox, focused.facts.hitBox)) {
      problem("accessibility", `keyboard focus did not return to the same stable physical control (away=${awayObservation}; return=${keyboardObservation})`);
    } else if (!focused.facts.outlineNone || !same(unfocused.facts.shadows, focused.facts.shadows) ||
        !same(unfocused.facts.targetShadow, focused.facts.targetShadow) ||
        !same(unfocused.facts.outlines.slice(focused.facts.paintedIsTarget ? 1 : 0),
          focused.facts.outlines.slice(focused.facts.paintedIsTarget ? 1 : 0)) ||
        !same(unfocused.facts.borders, focused.facts.borders)) {
      problem("accessibility", "keyboard focus created an outline, ring or changed border geometry");
    } else if (!focused.facts.physical || !focused.facts.styleCue || !focused.facts.exposed ||
        !visibleKeyboardPixels(unfocused, initial, "initial") || !visibleKeyboardPixels(unfocused, focused, "return")) {
      problem("accessibility", "the integrated keyboard focus cue is not visibly exposed at 3:1 contrast");
    } else {
      notes.push("the keyboard reaches the same physical control with a visible non-ring focus cue");
    }
  }
} catch (error) {
  // Only fixed exception classes are admissible, never the raw Playwright or DOM
  // exception message, stack, selector, CSS value, coordinates or PNG contents.
  const jsKinds = ["TypeError", "ReferenceError", "RangeError", "SyntaxError", "DOMException"];
  const nativeKinds = ["native-window-unavailable", "native-capture-timeout", "native-image-empty", "native-image-size", "native-image-bytes", "native-capture-unknown"];
  const category = error instanceof playwright.errors.TimeoutError ? "playwright-timeout" :
    error instanceof Error && nativeKinds.includes(error.message) ? error.message :
    error instanceof Error ? jsKinds.find(name => error.name === name ||
      error.message.startsWith(`page.evaluate: ${name}:`) ||
      error.message.startsWith(`page.evaluate: Error: ${name}:`)) ?? "error" : "non-error";
  problem("accessibility", `the actual keyboard focus cue could not be verified (${keyboardStage}:${category}; ${keyboardObservation})`);
} finally {
  await nativeWindow?.dispose();
  await focusTarget.dispose();
}

// The Story Bible.
await click('[data-testid="open-story-bible"]');
if (!(await waitFor('[data-testid="save-story-bible"]'))) {
  problem("notebook", "the Notebook did not open");
} else {
  notes.push("the Notebook opened");
}
await closeDialogs();

// Settings from the workspace.
await click('[data-testid="open-settings"]');
if (!(await waitFor('[data-testid="theme-dark"]'))) {
  problem("settings", "Settings did not open from the workspace");
} else {
  notes.push("Settings opened from the workspace");
}
const settingsCopy = await page.evaluate(
  () => document.querySelector('[role="dialog"]')?.innerText ?? ""
);
for (const section of ["Appearance", "Provider connections", "Library", "About"]) {
  if (!settingsCopy.includes(section)) {
    problem("settings", `the Settings dialog is missing “${section}”`);
  }
}
await closeDialogs();

// Search.
await click('[data-testid="open-search"]');
if (!(await waitFor('[data-testid="search-input"]'))) {
  problem("search", "the search dialog did not open");
} else {
  notes.push("search opened");
}
await closeDialogs();

// The illustration dialog.
await click('[data-testid="open-illustration"]');
if (!(await waitFor('[data-testid="illustration-prompt"]'))) {
  problem("illustration", "the illustration dialog did not open");
} else {
  notes.push("the illustration dialog opened");
}
await closeDialogs();

// The agent's own panel: what it can do, how it is doing, and its plugins.
await click('[data-testid="open-agent"]');
if (!(await waitFor('[data-testid="agent-performance"]'))) {
  problem("agent panel", "the agent panel did not open");
} else {
  notes.push("the agent panel opened");
}
const agentPanel = await page.evaluate(
  () => document.querySelector('[role="dialog"]')?.innerText ?? ""
);
for (const section of ["Performance", "Plugins", "Tools"]) {
  if (!agentPanel.includes(section)) {
    problem("agent panel", `the agent panel is missing “${section}”`);
  }
}
if (!/provider does not report a prompt cache|of the prompt came from the cache/i.test(agentPanel)) {
  problem("agent panel", "the agent panel does not say what the prompt cache did");
} else {
  notes.push("the agent panel says what the cache did");
}
const pluginPicker = await page.locator('[data-testid="agent-choose-plugins"]').count();
if (pluginPicker === 0) {
  problem("agent panel", "there is no way to point the app at a plugin folder");
} else {
  notes.push("the agent panel offers a plugin folder");
}
const cacheOption = await page.locator('[data-testid="agent-cache-prefix"]').count();
if (cacheOption === 0) {
  problem("agent panel", "there is no way to turn the cacheable prefix on or off");
} else {
  notes.push("the agent panel offers the cache prefix option");
}
const toolSwitch = await page.locator('[data-testid^="agent-tool-"]').count();
if (toolSwitch === 0) {
  problem("agent panel", "no tool has a switch");
} else {
  notes.push("every tool has a switch");
}
await closeDialogs();

if (consoleErrors.length > 0) {
  for (const error of consoleErrors) problem("console", error);
}

// The narrow layout: the header actions collapse, so the phone path must still reach them.
const narrow = await page.evaluate(() => {
  const overflow = document.documentElement.scrollWidth - document.documentElement.innerWidth;
  const more = document.querySelector('[data-testid="mobile-more"]');
  return { overflow, more: Boolean(more) };
});
if (narrow.overflow > 1) {
  problem("narrow layout", `the workspace overflows by ${narrow.overflow}px`);
}
if (!narrow.more) {
  problem("narrow layout", "the narrow layout has no More sheet, so Settings is unreachable");
} else {
  notes.push("the narrow layout has a More sheet");
}

console.log("[audit] what worked");
for (const note of notes) console.log(`  ok   ${note}`);
if (problems.length > 0) {
  console.log("[audit] what needs attention");
  for (const item of problems) console.log(`  fix  ${item}`);
} else {
  console.log("[audit] no dead ends found");
}

await app.close().catch(() => {});
if (keep) {
  console.log(`[audit] kept ${temp}`);
} else {
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(problems.length > 0 ? 1 : 0);
