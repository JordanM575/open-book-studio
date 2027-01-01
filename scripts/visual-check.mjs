#!/usr/bin/env node
/**
 * Spec 012 T017 visual baselines. Synthetic, isolated and credentials-free: it serves the
 * built web app over loopback, captures the welcome, library, workspace, chat, settings,
 * Story Bible and conflict views at four widths in four variants (light, dark, reduced
 * motion, reduced transparency) in headless Chromium, and fails when any capture differs
 * from its committed baseline beyond a hair of pixels. No retries: a mismatch fails
 * immediately (FR-026). Baselines update only through the explicit command, and the new
 * files appear in the diff for review (FR-027).
 *
 *   node scripts/visual-check.mjs                    compare against scripts/visual-baseline/
 *   node scripts/visual-check.mjs --update-baseline   recapture every baseline; review the diff
 *
 * Baselines are machine-rendered (fonts, anti-aliasing); a new machine or Electron upgrade
 * re-accepts them with the update command.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants, createReadStream, existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { capturePage, createRunDir } from "./failure-artifacts.mjs";
import { diffPixels, exceedsThreshold } from "./visual-compare.mjs";

const root = resolve(new URL("..", import.meta.url).pathname);
const dist = resolve(root, "apps", "web", "dist");
const BASELINE_DIR = resolve(root, "scripts", "visual-baseline");
if (!existsSync(resolve(dist, "index.html"))) {
  console.error("[visual] No web build found. Run `bun run build:web` first.");
  process.exit(2);
}

const SIZES = [
  { width: 393, height: 852 },
  { width: 744, height: 1133 },
  { width: 1024, height: 700 },
  { width: 1440, height: 900 }
];

const VARIANTS = [
  { name: "light", colorScheme: "light", reducedMotion: "no-preference", transparency: false },
  { name: "dark", colorScheme: "dark", reducedMotion: "no-preference", transparency: false },
  { name: "motion", colorScheme: "light", reducedMotion: "reduce", transparency: false },
  { name: "transparency", colorScheme: "light", reducedMotion: "no-preference", transparency: true }
];

// A separate manual screenshot job; never read or write the visual baselines.
const CAPTURE_SIZES = [{ width: 320, height: 568 }, SIZES[0], SIZES[1], SIZES[3]];
const CAPTURE_VARIANTS = VARIANTS.slice(0, 2);
const CAPTURE_VIEWS = ["welcome", "library", "new-book-form", "new-book-action", "chapters",
  "workspace", "chat", "turn-options", "book-tools", "reader-review", "saved-reviews", "planning", "continuation",
  "settings", "story-bible", "story-bible-characters", "conflict"];
const CAPTURE_DIR = resolve(root, "visual-capture-output");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};

function serve() {
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const file = resolve(dist, relative);
    if (!file.startsWith(dist) || !existsSync(file)) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  return server;
}

// A bounded descriptor read: no symlink or FIFO follow, exact inode/size/time before and after.
async function readCaptureFile(file, info, maximum) {
  if (typeof constants.O_NOFOLLOW !== "number" || typeof constants.O_NONBLOCK !== "number" ||
      !info.isFile() || info.size < 0n || info.size > BigInt(maximum)) {
    throw new Error("unexpected capture file");
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same = (s) => s.isFile() && s.dev === info.dev && s.ino === info.ino &&
      s.size === info.size && s.mtimeNs === info.mtimeNs && s.ctimeNs === info.ctimeNs;
    if (!same(await handle.stat({ bigint: true }))) throw new Error("capture file changed");
    const bytes = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("capture file changed");
      offset += bytesRead;
    }
    if (!same(await handle.stat({ bigint: true }))) throw new Error("capture file changed");
    return bytes;
  } finally {
    await handle.close();
  }
}

// Snapshot a bounded, regular-file-only build. Serve this exact byte image from memory.
async function captureBuild() {
  const base = await realpath(dist);
  if (base !== dist || !(await lstat(base)).isDirectory()) throw new Error("unexpected web build path");
  const assets = new Map();
  let total = 0;
  let visited = 0;
  async function walk(dir) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++visited > 1024) throw new Error("web artifact entry limit");
      const file = join(dir, entry.name);
      const info = await lstat(file, { bigint: true });
      if (info.isSymbolicLink() || !file.startsWith(base + sep) || await realpath(file) !== file) {
        throw new Error("unexpected web artifact path");
      }
      if (info.isDirectory()) { await walk(file); continue; }
      if (!info.isFile() || assets.size >= 512 || info.size > BigInt(32 * 1024 * 1024) || info.size > BigInt(64 * 1024 * 1024 - total)) {
        throw new Error("web artifact byte limit");
      }
      const bytes = await readCaptureFile(file, info, Math.min(32 * 1024 * 1024, 64 * 1024 * 1024 - total));
      total += bytes.length;
      assets.set(relative(base, file).split(sep).join("/"), bytes);
    }
  }
  await walk(base);
  if (!assets.has("index.html")) throw new Error("missing web build");
  const files = [...assets].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: sha256(bytes) }));
  return { assets, files, digest: sha256(JSON.stringify(files)) };
}

function serveCapture(assets) {
  return createServer((request, response) => {
    let path;
    try { path = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname); }
    catch { response.writeHead(400).end(); return; }
    const key = path === "/" ? "index.html" : path.slice(1);
    if (!["GET", "HEAD"].includes(request.method) || !assets.has(key)) {
      response.writeHead(404).end();
      return;
    }
    const bytes = assets.get(key);
    response.writeHead(200, {
      "content-type": TYPES[extname(key)] ?? "application/octet-stream",
      "content-length": bytes.length
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  });
}

// Measure the real CSS environment, not an emulated notch or native iPhone geometry.
async function captureGeometry(page) {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    Object.assign(probe.style, {
      position: "fixed", visibility: "hidden", pointerEvents: "none", top: "0", left: "0",
      paddingTop: "env(safe-area-inset-top, 0px)", paddingRight: "env(safe-area-inset-right, 0px)",
      paddingBottom: "env(safe-area-inset-bottom, 0px)", paddingLeft: "env(safe-area-inset-left, 0px)"
    });
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const safeArea = { top: style.paddingTop, right: style.paddingRight, bottom: style.paddingBottom, left: style.paddingLeft };
    probe.remove();
    const rectangles = [];
    for (const selector of ['[role="dialog"]', '[data-testid="manuscript-text"]',
      '[data-testid="chapter-rail"]', '[data-testid="chat-panel"]', '[data-testid="save-story-bible"]',
      'form button[type="submit"]']) {
      for (const element of document.querySelectorAll(selector)) {
        if (!element.checkVisibility()) continue;
        const rect = element.getBoundingClientRect();
        rectangles.push({ selector, x: rect.x, y: rect.y, width: rect.width, height: rect.height });
      }
    }
    return {
      viewport: { width: innerWidth, height: innerHeight },
      document: { clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        clientHeight: document.documentElement.clientHeight, scrollHeight: document.documentElement.scrollHeight },
      safeArea, theme: document.documentElement.dataset.theme ?? null, rectangles
    };
  });
}

/** Click the first visible control; narrow screens move actions into menus. */
async function clickFirstVisible(page, testids) {
  for (const testid of testids) {
    const locator = page.locator(`[data-testid="${testid}"]`);
    if ((await locator.count()) > 0 && (await locator.first().isVisible())) {
      await locator.first().click();
      return testid;
    }
  }
  return null;
}

async function openChapter(page) {
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="chapter-item"]').length > 0,
    null,
    { timeout: 10_000 }
  );
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const items = page.locator('[data-testid="chapter-item"]');
    for (let i = 0, count = await items.count(); i < count; i += 1) {
      if (await items.nth(i).isVisible()) {
        await items.nth(i).click();
        const closer = page.locator('[aria-label="Close chapters"]');
        if ((await closer.count()) > 0) {
          await page.mouse.click((page.viewportSize()?.width ?? 1024) - 30, 300);
        }
        return;
      }
    }
    const toggle = page.locator('[data-testid="mobile-chapters"]');
    if ((await toggle.count()) === 0 || !(await toggle.first().isVisible())) {
      throw new Error("no visible chapter row and no usable rail toggle");
    }
    await toggle.first().click();
    await page.waitForTimeout(400);
  }
  throw new Error("no visible chapter row");
}

async function openChat(page) {
  if ((await page.locator('[data-testid="chat-panel"]').count()) > 0) return null;
  const launcher = await clickFirstVisible(page, ["toggle-chat", "mobile-agent"]);
  if (!launcher) throw new Error("no chat control");
  await page.waitForSelector('[data-testid="chat-panel"]');
  return launcher;
}

async function closeChat(page) {
  if ((await page.locator('[data-testid="chat-panel"]').count()) === 0) return;
  const closer = page.locator('[aria-label="Close the writing agent"]');
  if ((await closer.count()) > 0) {
    await closer.first().click();
  } else if (!(await clickFirstVisible(page, ["toggle-chat", "mobile-agent"]))) {
    throw new Error("no chat toggle");
  }
  await page.waitForFunction(() => !document.querySelector('[data-testid="chat-panel"]'), null, {
    timeout: 10_000
  });
}

async function openSettings(page) {
  if (!(await clickFirstVisible(page, ["open-settings"]))) {
    await page.click('[data-testid="mobile-more"]');
    if (!(await clickFirstVisible(page, ["more-settings"]))) throw new Error("no settings control");
  }
  await page.waitForSelector('[data-testid="theme-dark"]');
}

async function openStoryBible(page) {
  if (!(await clickFirstVisible(page, ["open-story-bible"]))) {
    await page.click('[data-testid="mobile-more"]');
    if (!(await clickFirstVisible(page, ["more-story-bible"]))) throw new Error("no story bible control");
  }
  await page.waitForSelector('[role="dialog"]');
}

async function closeDialog(page) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const done = await page.evaluate(() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"]')];
      if (dialogs.length !== 1) return false;
      const button = [...dialogs[0].querySelectorAll("button")].find((entry) =>
        /^(done|close|cancel)$/i.test((entry.textContent ?? "").trim())
      );
      if (!button) return "stuck";
      button.click();
      return true;
    });
    if (done === true) break;
    if (done === "stuck") throw new Error("the dialog offered no Done, Close or Cancel");
    await page.waitForTimeout(250);
  }
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10_000 });
}

async function masks(page) {
  // Save times and the random library identity never gate a visual baseline.
  const masked = [];
  for (const testid of ["save-status", "library-root"]) {
    const locator = page.locator(`[data-testid="${testid}"]`);
    if ((await locator.count()) > 0) masked.push(locator.first());
  }
  return masked;
}

// Check actual seeded text in the visible writing surface, without moving the viewport.
async function assertFirstManuscriptLine(page, size, variant) {
  const result = await page.evaluate(() => {
    const manuscript = document.querySelector('[data-testid="manuscript-text"]');
    const line = manuscript?.querySelector(".cm-line");
    const scrollport = manuscript?.closest("main > section.thin-scroll");
    const scrollTop = scrollport?.scrollTop ?? null;
    const windowY = window.scrollY;
    const evidence = (ok, reason, fragments = 0) => ({ ok, reason, fragments, scrollTop, windowY });
    if (!line || !scrollport || line.textContent !== "Visual check prose.") return evidence(false, "seeded first line or scrollport missing");
    if (scrollTop !== 0 || windowY !== 0) return evidence(false, "initial writing surface already scrolled");
    const box = scrollport.getBoundingClientRect();
    const left = Math.max(0, box.left + scrollport.clientLeft);
    const top = Math.max(0, box.top + scrollport.clientTop);
    const right = Math.min(window.innerWidth, box.left + scrollport.clientLeft + scrollport.clientWidth);
    const bottom = Math.min(window.innerHeight, box.top + scrollport.clientTop + scrollport.clientHeight);
    if (right <= left || bottom <= top) return evidence(false, "scrollport is not visible");
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const rects = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.length) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const fragments = [...range.getClientRects()];
      if (!fragments.length) return evidence(false, "first line text has no layout fragments");
      rects.push(...fragments);
    }
    if (!rects.length) return evidence(false, "first line text has no layout fragments");
    for (const rect of rects) {
      if (!(rect.width > 0 && rect.height > 0 && rect.left >= left && rect.top >= top &&
          rect.right <= right && rect.bottom <= bottom)) {
        return evidence(false, "first line text is clipped", rects.length);
      }
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!hit || !line.contains(hit) || !manuscript.contains(hit)) {
        return evidence(false, "first line text is obstructed", rects.length);
      }
    }
    return evidence(true, "first line text visible", rects.length);
  });
  const location = `${variant.name} ${size.width}x${size.height}, scrollTop=${result.scrollTop}, windowY=${result.windowY}`;
  console.log(`[visual] initial workspace ${location}, fragments=${result.fragments}: ${result.reason}`);
  if (!result.ok) throw new Error(`initial workspace first-line gate failed at ${location}: ${result.reason}`);
}

async function assertCaptureChat(page, size, variant, requireEnabled = false) {
  const result = await page.evaluate(({ wide, requireEnabled }) => {
    const panel = document.querySelector('[data-testid="chat-panel"]');
    const input = panel?.querySelector('[data-testid="chat-input"]');
    const send = panel?.querySelector('[data-testid="chat-send"]');
    const close = panel?.querySelector('[aria-label="Close the writing agent"]');
    if (!panel || !input || !send || !close) return "required writing agent controls missing";
    const p = panel.getBoundingClientRect();
    const style = getComputedStyle(panel);
    const padding = (name) => Number.parseFloat(style[name]) || 0;
    const vv = window.visualViewport;
    const viewport = { left: Math.max(0, vv?.offsetLeft ?? 0), top: Math.max(0, vv?.offsetTop ?? 0),
      right: Math.min(innerWidth, (vv?.offsetLeft ?? 0) + (vv?.width ?? innerWidth)),
      bottom: Math.min(innerHeight, (vv?.offsetTop ?? 0) + (vv?.height ?? innerHeight)) };
    const client = { left: p.left + panel.clientLeft + padding("paddingLeft"), top: p.top + panel.clientTop + padding("paddingTop"),
      right: p.left + panel.clientLeft + panel.clientWidth - padding("paddingRight"),
      bottom: p.top + panel.clientTop + panel.clientHeight - padding("paddingBottom") };
    const containsRect = (outer, inner) => inner.width > 0 && inner.height > 0 &&
      inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom;
    if (requireEnabled && send.matches(":disabled")) return "unsent draft does not enable Send";
    for (const [name, node] of [["input", input], ["send", send], ["close", close]]) {
      const rect = node.getBoundingClientRect();
      if (!containsRect(client, rect) || !containsRect(viewport, rect)) return name + " clipped";
      if (!wide && (rect.width < 44 || rect.height < 44)) return name + " below compact touch minimum";
      if (!node.matches(":disabled")) {
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (!hit || !node.contains(hit)) return name + " obstructed";
      }
    }
    if (panel.scrollWidth > panel.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth) return "horizontal overflow";
    if (!wide) return containsRect(viewport, p) ? null : "compact panel clipped";
    const rail = document.querySelector('main > div [data-testid="chapter-rail"]');
    const editor = document.querySelector("main > section.thin-scroll");
    if (!rail || !editor) return "wide core panels missing";
    const r = rail.getBoundingClientRect();
    const e = editor.getBoundingClientRect();
    return containsRect(viewport, r) && containsRect(viewport, e) && containsRect(viewport, p) &&
      r.right <= e.left && e.right <= p.left ? null : "wide core panels overlap or clip";
  }, { wide: size.width >= 1000, requireEnabled });
  if (result) throw new Error(`writing agent gate failed at ${variant.name} ${size.width}x${size.height}: ${result}`);
  if (size.width >= 1000) await assertFirstManuscriptLine(page, size, variant);
}

// One fixed synthetic context exercises an unsent draft through portrait, landscape, and desktop.
async function assertCaptureChatResize(page, size, variant) {
  const panel = page.getByTestId("chat-panel");
  const input = panel.getByTestId("chat-input");
  const panelNode = await panel.elementHandle();
  const inputNode = await input.elementHandle();
  if (!panelNode || !inputNode) throw new Error("writing agent resize identity missing");
  const draft = "Synthetic unsent resize draft.";
  try {
    await assertCaptureChat(page, size, variant);
    await input.fill(draft);
    await assertCaptureChat(page, size, variant, true);
    for (const next of [{ width: 568, height: 320 }, { width: 844, height: 390 }, { width: 1024, height: 768 }, size]) {
      await page.setViewportSize(next);
      await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, next);
      if (!(await panelNode.evaluate((node) => node === document.querySelector('[data-testid="chat-panel"]'))) ||
          !(await inputNode.evaluate((node) => node === document.querySelector('[data-testid="chat-input"]'))) ||
          await input.inputValue() !== draft) throw new Error("writing agent draft or DOM identity changed during resize");
      await assertCaptureChat(page, next, variant, true);
    }
    await input.fill("");
    if (await input.inputValue() !== "") throw new Error("synthetic draft did not clear");
    console.log("[visual] unsent Agent draft and panel identity retained through 320 portrait, 568/844 landscape, 1024 desktop and restore");
  } finally {
    await page.setViewportSize(size);
    await panelNode.dispose();
    await inputNode.dispose();
  }
}

// A capture-only window is opened and closed through visible controls, not DOM click simulation.
async function openCaptureBookTools(page) {
  const launcher = await clickFirstVisible(page, ["open-book-tools", "mobile-more"]);
  if (!launcher) throw new Error("no visible Book tools launcher");
  const dialog = page.getByRole("dialog", { name: "More", exact: true });
  await dialog.waitFor({ state: "visible" });
  await assertCaptureWindowFocus(page, "More");
  return { dialog, launcher };
}

async function assertCaptureWindowFocus(page, title) {
  await page.waitForFunction((name) => {
    const heading = [...document.querySelectorAll('[data-slot="dialog-title"]')].find((node) => node.textContent?.trim() === name);
    const dialog = heading?.closest('[role="dialog"]');
    return !!dialog && dialog.contains(document.activeElement);
  }, title, { timeout: 10_000 });
}

async function closeCaptureWindow(page, dialog, launcher, name = "Close") {
  await dialog.getByRole("button", { name, exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction((id) => document.activeElement?.getAttribute("data-testid") === id, launcher, { timeout: 10_000 });
}

async function openCaptureWindow(page, title, entry, windowTestid, direct) {
  let launcher = direct ? await clickFirstVisible(page, [direct]) : null;
  if (!launcher) {
    const menu = await openCaptureBookTools(page);
    launcher = menu.launcher;
    await menu.dialog.getByTestId(entry).click();
    await menu.dialog.waitFor({ state: "hidden" });
  }
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await dialog.waitFor({ state: "visible" });
  if (windowTestid && await dialog.getAttribute("data-testid") !== windowTestid) throw new Error("dedicated tool window marker missing");
  await assertCaptureWindowFocus(page, title);
  return { dialog, launcher };
}

// Exercise nested planning focus and responsive dismissal after the initial manuscript image.
async function assertCapturePlanningResize(page, size, variant) {
  const planning = await openCaptureWindow(page, "Planning", "more-planning", "planning-window");
  const goal = planning.dialog.getByRole("button", { name: "Set saved-word goal", exact: true });
  await goal.click();
  const leaf = page.getByRole("dialog", { name: "Saved-word goal", exact: true });
  await leaf.waitFor({ state: "visible" });
  const target = leaf.getByLabel("Total saved-word target", { exact: true });
  await target.waitFor({ state: "visible" });
  if (await target.inputValue() !== "") throw new Error("synthetic goal unexpectedly set");
  await leaf.getByRole("button", { name: "Close editor", exact: true }).click();
  await leaf.waitFor({ state: "detached" });
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return !!active && active.textContent?.trim() === "Set saved-word goal" &&
      !!active.closest('[data-testid="planning-window"]');
  }, null, { timeout: 10_000 });
  if (!(await planning.dialog.isVisible())) throw new Error("Planning parent closed with goal");
  try {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForFunction(() => innerWidth === 393 && innerHeight === 852);
    await closeCaptureWindow(page, planning.dialog, "mobile-more");
    if (!(await page.getByTestId("mobile-more").isVisible()) ||
        await page.locator('[role="dialog"]').count() !== 0 ||
        await page.evaluate(() => document.body.style.pointerEvents === "none")) throw new Error("closing Planning left a hidden focus or modal trap");
    await assertFirstManuscriptLine(page, { width: 393, height: 852 }, variant);
    const line = page.locator('[data-testid="manuscript-text"] .cm-line').first();
    await line.click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "manuscript-text", null, { timeout: 10_000 });
    console.log(`[visual] nested Planning goal focus and 1440→393 compact close manuscript reachability ${variant.name}`);
  } finally {
    await page.setViewportSize(size);
  }
}

async function capture(page, name, beforeCapture, captureOnly = false) {
  await page.waitForTimeout(500);
  const mask = captureOnly ? [] : await masks(page);
  if (beforeCapture) await beforeCapture();
  // Strict captures must bind measured CSS geometry to the screenshot transaction.
  // A delayed status/layout change can otherwise leave a receipt describing a
  // different frame from the PNG. Keep baseline behavior and masks unchanged.
  const geometry = captureOnly ? await captureGeometry(page) : undefined;
  const png = await page.screenshot({ animations: "disabled", caret: "hide", mask });
  if (captureOnly) {
    const after = await captureGeometry(page);
    if (JSON.stringify(geometry) !== JSON.stringify(after)) {
      throw new Error(`capture geometry changed across screenshot: ${name}`);
    }
  }
  return { png, geometry };
}

async function walkSize(browser, port, size, variant, shots, runDir, captureOnly = false) {
  const context = await browser.newContext({
    viewport: size,
    colorScheme: variant.colorScheme,
    reducedMotion: variant.reducedMotion,
    ...(captureOnly ? { serviceWorkers: "block", deviceScaleFactor: 1 } : {})
  });
  let captureState = null;
  let refusedOutbound = false;
  try {
    if (captureOnly) {
      const origin = `http://127.0.0.1:${port}`;
      await context.route("**/*", async (route) => {
        if (new URL(route.request().url()).origin === origin) await route.continue();
        else { refusedOutbound = true; await route.abort(); }
      });
      await context.routeWebSocket("**/*", (socket) => {
        refusedOutbound = true;
        socket.close();
      });
    }
    const page = await context.newPage();
    captureState = captureOnly ? null : await capturePage(page);
    const shot = async (view) => {
      const beforeCapture = !captureOnly ? undefined : view === "workspace" ? () => assertFirstManuscriptLine(page, size, variant) : view === "chat" ? () => assertCaptureChat(page, size, variant) : view === "conflict" && size.width < 700 ? () => assertFirstManuscriptLine(page, size, variant) : undefined;
      const { png, geometry } = await capture(page, view, beforeCapture, captureOnly);
      shots.push({ view, png, ...(captureOnly ? { geometry } : {}) });
    };
    if (variant.transparency) {
      const session = await context.newCDPSession(page);
      await session.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-transparency", value: "reduce" }]
      });
    }
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="web-welcome"]');
    if (captureOnly) await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, variant.colorScheme);
    await shot("welcome");

    await page.click('[data-testid="use-browser-storage"]');
    await page.waitForSelector('[data-testid="library-view"]');
    await shot("library");
    let created;
    let verifyCreatedAfterReload;
    if (captureOnly) {
      const title = "Visual Check — The Last Ferry";
      const description = "A fictional crossing, two sisters, one letter.";
      const listBooks = () => page.evaluate(async () => {
        if (window.studio.platform !== "web") throw new Error("capture requires disposable browser storage");
        const result = await window.studio.books.listWithIssues();
        if (!result.ok || result.data.bookReadIssues.length) throw new Error("synthetic Library read failed");
        return result.data.books.map((book) => ({ id: book.id, title: book.title }));
      });
      if ((await listBooks()).length !== 0) throw new Error("fresh synthetic Library is not empty");
      const launcher = page.locator('button[aria-label="New book"]');
      const openForm = async () => {
        await launcher.click();
        const form = page.getByRole("dialog", { name: "New book", exact: true });
        await form.waitFor({ state: "visible" });
        const name = form.getByLabel("Title", { exact: true });
        const about = form.getByRole("textbox", { name: "What is it about? Optional", exact: true });
        const create = form.getByRole("button", { name: "Create book", exact: true });
        if (await name.inputValue() !== "" || await about.inputValue() !== "" || !(await create.isDisabled())) {
          throw new Error("New book did not open with an empty, disabled form");
        }
        await name.fill(title);
        await about.fill(description);
        if (!(await create.isEnabled())) throw new Error("valid New book form did not enable Create");
        return { form, create };
      };
      let entry = await openForm();
      await shot("new-book-form");
      const launcherNode = await launcher.elementHandle();
      if (!launcherNode) throw new Error("New book launcher missing");
      try {
        await entry.form.getByRole("button", { name: "Cancel", exact: true }).click();
        await entry.form.waitFor({ state: "detached" });
        await page.waitForFunction((node) => document.activeElement === node, launcherNode, { timeout: 10_000 });
      } finally {
        await launcherNode.dispose();
      }
      if ((await listBooks()).length !== 0) throw new Error("Cancel changed the synthetic Library");
      entry = await openForm();
      await entry.create.click();
      await entry.form.waitFor({ state: "detached" });
      await page.getByTestId("workspace-view").waitFor();
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      const books = await listBooks();
      if (books.length !== 1 || books[0].title !== title) throw new Error("ordinary Create did not publish exactly one book");
      const bookId = books[0].id;
      const readBook = () => page.evaluate(async (id) => {
        const opened = await window.studio.books.open(id);
        if (!opened.ok || opened.data.chapterReadIssues.length) throw new Error("synthetic book readback failed");
        return { id: opened.data.book.id, title: opened.data.book.title, description: opened.data.book.description,
          chapters: opened.data.chapters.map((chapter) => ({ id: chapter.id, title: chapter.title, content: chapter.content,
            version: chapter.version, hash: chapter.hash })) };
      }, bookId);
      const book = await readBook();
      if (book.id !== bookId || book.title !== title || book.description !== description || book.chapters.length !== 0) {
        throw new Error("ordinary Create readback is not the exact empty synthetic book");
      }
      const emptyAction = page.locator("main > section.thin-scroll").getByRole("button", { name: "Add chapter", exact: true });
      await emptyAction.waitFor({ state: "visible" });
      const reachable = await emptyAction.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
          box.right <= innerWidth && box.bottom <= innerHeight && !!hit && node.contains(hit);
      });
      if (!reachable) throw new Error("new empty workspace Add chapter is not fully reachable");
      await shot("new-book-action");
      created = await page.evaluate(async (id) => {
        const chapter = await window.studio.chapters.create(id, { title: "One", content: "Visual check prose.\n" });
        if (!chapter.ok) throw new Error(chapter.error.message);
        for (const title of ["Two", "Three"]) {
          const extra = await window.studio.chapters.create(id, { title, content: "Synthetic chapter prose.\n" });
          if (!extra.ok) throw new Error(extra.error.message);
        }
        return { bookId: id, chapterId: chapter.data.id };
      }, bookId);
      const seeded = await readBook();
      if (JSON.stringify(seeded.chapters.map((chapter) => chapter.title)) !== JSON.stringify(["One", "Two", "Three"]) ||
          JSON.stringify(seeded.chapters.map((chapter) => chapter.content)) !== JSON.stringify(["Visual check prose.\n", "Synthetic chapter prose.\n", "Synthetic chapter prose.\n"]) ||
          seeded.chapters.some((chapter) => !Number.isSafeInteger(chapter.version) || chapter.version <= 0 || !/^[0-9a-f]{64}$/.test(chapter.hash)) ||
          seeded.chapters[0]?.id !== created.chapterId) throw new Error("synthetic chapter seed differs");
      verifyCreatedAfterReload = async () => {
        if (JSON.stringify(await listBooks()) !== JSON.stringify(books) ||
            JSON.stringify(await readBook()) !== JSON.stringify(seeded)) throw new Error("actual Create and synthetic chapters did not survive reload");
      };
    } else {
      created = await page.evaluate(async (more) => {
        const book = await window.studio.books.create({ title: "Visual Check" });
        if (!book.ok) throw new Error(book.error.message);
        const chapter = await window.studio.chapters.create(book.data.id, {
          title: "One",
          content: "Visual check prose.\n"
        });
        if (!chapter.ok) throw new Error(chapter.error.message);
        if (more) {
          for (const title of ["Two", "Three"]) {
            const extra = await window.studio.chapters.create(book.data.id, { title, content: "Synthetic chapter prose.\n" });
            if (!extra.ok) throw new Error(extra.error.message);
          }
        }
        return { bookId: book.data.id, chapterId: chapter.data.id };
      }, captureOnly);
    }
    await page.reload();
    await page.waitForSelector('[data-testid="library-view"]');
    if (verifyCreatedAfterReload) await verifyCreatedAfterReload();
    await page.click('[data-testid="book-card"]');
    await page.waitForSelector('[data-testid="workspace-view"]');
    if (captureOnly) {
      await page.locator('[data-testid="manuscript-text"]').waitFor({ state: "visible" });
      const toggle = page.getByTestId("mobile-chapters");
      const compact = await toggle.count() === 1 && await toggle.isVisible();
      const drawer = page.getByRole("dialog", { name: "Chapters", exact: true });
      if (compact) await toggle.click();
      if (compact) await drawer.waitFor({ state: "visible" });
      const rail = page.locator('[data-testid="chapter-rail"]:visible');
      await rail.waitFor({ state: "visible" });
      const row = rail.locator('[data-testid="chapter-row"][data-chapter-id="' + created.chapterId + '"]');
      await row.waitFor({ state: "visible" });
      const hitAreas = await row.evaluate((button) => {
        const item = button.closest('[data-testid="chapter-item"]');
        const actions = item?.querySelectorAll('[data-testid="chapter-actions-launcher"]');
        const rail = button.closest('[data-testid="chapter-rail"]');
        const scroll = button.closest('[data-testid="chapter-list-scroll"]');
        const titles = button.querySelectorAll('[data-testid="chapter-title"]');
        if (!item || !actions || actions.length !== 1 || !rail || !scroll || titles.length !== 1) return false;
        const action = actions[0];
        const title = titles[0];
        if (!(action instanceof HTMLButtonElement) || action.disabled || button.contains(action) ||
            action.getAttribute("data-chapter-id") !== button.getAttribute("data-chapter-id") ||
            action.getAttribute("aria-label") !== "Actions for One" || action.getAttribute("aria-haspopup") !== "dialog" ||
            title.textContent !== "One" || title.getAttribute("title") !== "One" ||
            item.querySelectorAll(".chapter-actions").length !== 0) return false;
        const selection = button.getBoundingClientRect();
        const controls = action.getBoundingClientRect();
        const railRect = rail.getBoundingClientRect();
        const scrollRect = scroll.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const center = document.elementFromPoint(selection.x + selection.width / 2, selection.y + selection.height / 2);
        const actionCenter = document.elementFromPoint(controls.x + controls.width / 2, controls.y + controls.height / 2);
        const range = document.createRange();
        range.selectNodeContents(title);
        const fragments = [...range.getClientRects()];
        const insideRail = (rect) => rect.left >= Math.max(railRect.left, scrollRect.left, 0) &&
          rect.top >= Math.max(railRect.top, scrollRect.top, 0) &&
          rect.right <= Math.min(railRect.right, scrollRect.right, innerWidth) &&
          rect.bottom <= Math.min(railRect.bottom, scrollRect.bottom, innerHeight);
        return selection.width >= 44 && selection.height >= 44 && controls.width >= 44 &&
          controls.height >= 44 && selection.right <= controls.left && insideRail(selection) && insideRail(controls) &&
          !!center && button.contains(center) && !!actionCenter && action.contains(actionCenter) &&
          titleRect.width > 0 && titleRect.height > 0 && title.scrollWidth <= title.clientWidth &&
          title.scrollHeight <= title.clientHeight && fragments.length > 0 &&
          fragments.every((rect) => rect.width > 0 && rect.height > 0 && insideRail(rect) &&
            rect.left >= selection.left && rect.top >= selection.top &&
            rect.right <= selection.right && rect.bottom <= selection.bottom &&
            title.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)));
      });
      if (!hitAreas) throw new Error(`chapter selection or title blocked at ${variant.name} ${size.width}x${size.height}`);
      await shot("chapters");
      await row.click();
      // A checked selection (including the already-current chapter) closes the compact chooser.
      // Do not dismiss the backdrop as a fallback for a refused selection.
      if (compact) await drawer.waitFor({ state: "hidden" });
      else if (await row.getAttribute("aria-current") !== "page") throw new Error("chapter selection did not commit");
      if (await page.getByRole("textbox", { name: "Chapter title", exact: true }).inputValue() !== "One") {
        throw new Error("chapter selection did not retain the exact synthetic chapter");
      }
    } else await openChapter(page);
    await page.waitForSelector('[data-testid="manuscript-text"]');
    await shot("workspace");

    const chatLauncher = await openChat(page);
    await shot("chat");
    if (captureOnly) {
      // Every captured width/theme verifies enabled Send on an unsent synthetic draft.
      const composer = page.getByTestId("chat-panel").getByTestId("chat-input");
      await composer.fill("Synthetic unsent capture draft.");
      await assertCaptureChat(page, size, variant, true);
      await composer.fill("");
      if (await composer.inputValue() !== "") throw new Error("synthetic capture draft did not clear");
      const options = page.getByTestId("agent-turn-options");
      await options.click();
      const dialog = page.getByRole("dialog", { name: "Turn options", exact: true });
      await dialog.waitFor({ state: "visible" });
      await assertCaptureWindowFocus(page, "Turn options");
      await dialog.getByTestId("agent-turn-model").waitFor({ state: "visible" });
      await dialog.getByTestId("agent-guidance").waitFor({ state: "visible" });
      await dialog.getByTestId("agent-background").waitFor({ state: "attached" });
      await shot("turn-options");
      await dialog.getByTestId("agent-options-done").click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "agent-turn-options", null, { timeout: 10_000 });

      // Observe the dedicated Plan first window without proposing, starting or sending anything.
      const mode = page.getByTestId("agent-mode");
      if (await mode.inputValue() !== "discuss") throw new Error("synthetic Agent should start in Discuss");
      await mode.selectOption("edit");
      const planLauncher = page.getByTestId("open-plan-first");
      if (await page.getByTestId("plan-first").count()) throw new Error("Plan first occupies the idle composer");
      await planLauncher.click();
      const planDialog = page.getByRole("dialog", { name: "Plan first", exact: true });
      await planDialog.waitFor({ state: "visible" });
      await assertCaptureWindowFocus(page, "Plan first");
      await planDialog.getByTestId("plan-purpose").waitFor({ state: "visible" });
      await planDialog.getByTestId("plan-propose").waitFor({ state: "visible" });
      await planDialog.getByTestId("plan-window-done").click();
      await planDialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "open-plan-first", null, { timeout: 10_000 });
      if (await page.getByTestId("plan-first").count()) throw new Error("closing Plan first left the form in the composer");
      await mode.selectOption("discuss");
      await planLauncher.waitFor({ state: "detached" });
      if (await mode.inputValue() !== "discuss") throw new Error("Discuss did not restore the idle Agent surface");
      if (size.width === 320 && variant.name === "light") await assertCaptureChatResize(page, size, variant);
    }
    await closeChat(page);
    if (captureOnly && chatLauncher) {
      await page.waitForFunction((id) => document.activeElement?.getAttribute("data-testid") === id, chatLauncher, { timeout: 10_000 });
    }

    if (captureOnly) {
      const menu = await openCaptureBookTools(page);
      await shot("book-tools");
      await closeCaptureWindow(page, menu.dialog, menu.launcher);
      for (const [title, entry, testid, view] of [
        ["Reader review", "more-reader-review", "reader-review-window", "reader-review"],
        ["Saved reviews", "more-saved-reviews", "saved-reviews-window", "saved-reviews"],
        ["Planning", "more-planning", "planning-window", "planning"],
        ["Continuation check-in", "more-continuation", "continuation-window", "continuation"]
      ]) {
        const toolWindow = await openCaptureWindow(page, title, entry, testid);
        if (view === "reader-review") await toolWindow.dialog.getByRole("button", { name: "Open reader review", exact: true }).waitFor({ state: "visible" });
        if (view === "saved-reviews") await toolWindow.dialog.getByRole("button", { name: "Saved reviews", exact: true }).waitFor({ state: "visible" });
        if (view === "planning") await toolWindow.dialog.getByRole("button", { name: "Set saved-word goal", exact: true }).waitFor({ state: "visible" });
        if (view === "continuation") await toolWindow.dialog.getByRole("textbox", { name: "Campaign identity", exact: true }).waitFor({ state: "visible" });
        await shot(view);
        await closeCaptureWindow(page, toolWindow.dialog, toolWindow.launcher);
      }
      if (size.width === 1440) await assertCapturePlanningResize(page, size, variant);
      const settings = await openCaptureWindow(page, "Settings", "more-settings", null, "open-settings");
      await page.waitForSelector('[data-testid="theme-dark"]');
      await shot("settings");
      await closeCaptureWindow(page, settings.dialog, settings.launcher, "Done");
    } else {
      await openSettings(page);
      await shot("settings");
      await closeDialog(page);
      await openStoryBible(page);
    }
    if (captureOnly) {
      const readSavedBook = () => page.evaluate(async (bookId) => {
        const opened = await window.studio.books.open(bookId);
        if (!opened.ok) throw new Error("could not read the synthetic book");
        return JSON.stringify({
          book: opened.data.book,
          chapters: opened.data.chapters.map(({ id, version, hash }) => ({ id, version, hash }))
        });
      }, created.bookId);
      const beforeBible = await readSavedBook();
      const bibleWindow = await openCaptureWindow(page, "Notebook", "more-story-bible", null, "open-story-bible");
      const bible = bibleWindow.dialog;
      // Use the accessible textbox name, not the wrapping label's raw text (which can include the saved textarea value).
      const notebookDescription = bible.getByRole("textbox", { name: "What it is about", exact: true });
      if (await notebookDescription.inputValue() !== JSON.parse(beforeBible).book.description) {
        throw new Error("Notebook description did not match the saved book");
      }
      await notebookDescription.fill("A fictional river crossing and a missing letter.");
      await bible.getByLabel("Genres", { exact: true }).fill("Literary fiction");
      await bible.getByRole("button", { name: "Structure", exact: true }).click();
      await bible.getByPlaceholder("A crossing at low tide. Two sisters, one letter, and the town that remembers.").fill("Beginning: the ferry departs. Middle: a letter is found. End: the sisters reunite.");
      await bible.getByRole("button", { name: "Overview", exact: true }).click();
      if (await notebookDescription.inputValue() !== "A fictional river crossing and a missing letter.") {
        throw new Error("Notebook description draft was lost");
      }
      await bible.getByLabel("Title", { exact: true }).scrollIntoViewIfNeeded();
      await shot("story-bible");
      await bible.getByRole("button", { name: "People", exact: true }).click();
      await bible.getByRole("button", { name: "Add character", exact: true }).click();
      // The same modal changes title and content; the Notebook locator no longer names it.
      const profile = page.getByRole("dialog", { name: "Character profile", exact: true });
      await profile.waitFor({ state: "visible" });
      await assertCaptureWindowFocus(page, "Character profile");
      if (await page.locator('[role="dialog"]:visible').count() !== 1) throw new Error("character profile stacked an extra dialog");
      const name = profile.getByPlaceholder("Name", { exact: true });
      const role = profile.getByPlaceholder("Role", { exact: true });
      const description = profile.getByPlaceholder("Who they are, what they want, what they hide");
      await name.fill("Ada Vale");
      await role.fill("Pilot");
      await description.fill("Wants to finish the crossing and find the letter.");
      await profile.getByRole("button", { name: "Motivation & notes", exact: true }).click();
      await profile.getByRole("textbox", { name: "Motivations of character 1", exact: true }).fill("Find the missing letter.");
      await profile.getByRole("textbox", { name: "Notes of character 1", exact: true }).fill("Keeps a worn map.");
      await profile.getByRole("button", { name: "Identity", exact: true }).click();
      if (await name.inputValue() !== "Ada Vale" || await role.inputValue() !== "Pilot" ||
          await description.inputValue() !== "Wants to finish the crossing and find the letter.") throw new Error("character draft identity was lost");
      await name.scrollIntoViewIfNeeded();
      await shot("story-bible-characters");
      await profile.getByRole("button", { name: "Done editing", exact: true }).click();
      await profile.waitFor({ state: "hidden" });
      await bible.waitFor({ state: "visible" });
      const roster = bible.getByRole("button", { name: "Edit character Ada Vale", exact: true });
      await roster.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Edit character Ada Vale", null, { timeout: 10_000 });
      if (await readSavedBook() !== beforeBible) throw new Error("Done editing persisted an unconfirmed Notebook draft");
      // Reopen the same draft to verify the other section survived, then exit without Save.
      await roster.click();
      await profile.waitFor({ state: "visible" });
      await profile.getByRole("button", { name: "Motivation & notes", exact: true }).click();
      if (await profile.getByRole("textbox", { name: "Motivations of character 1", exact: true }).inputValue() !== "Find the missing letter." ||
          await profile.getByRole("textbox", { name: "Notes of character 1", exact: true }).inputValue() !== "Keeps a worn map.") throw new Error("character draft motivation or notes were lost");
      await profile.getByRole("button", { name: "Done editing", exact: true }).click();
      await profile.waitFor({ state: "hidden" });
      await bible.waitFor({ state: "visible" });
      await closeCaptureWindow(page, bible, bibleWindow.launcher, "Cancel");
      if (await readSavedBook() !== beforeBible) throw new Error("Cancelled Notebook draft changed the saved book");
    } else {
      await shot("story-bible");
      await closeDialog(page);
    }

    const historical = await page.evaluate(async (ids) => {
      const opened = await window.studio.books.open(ids.bookId);
      if (!opened.ok) throw new Error(opened.error.message);
      const chapter = opened.data.chapters.find((entry) => entry.id === ids.chapterId);
      if (!chapter) throw new Error("synthetic conflict chapter missing");
      const prior = await window.studio.conflicts.list(ids.bookId);
      if (!prior.ok || prior.data.length !== 0) throw new Error("synthetic conflict baseline is not empty");
      const intendedWinner = `${chapter.content}Other writer line.\n`;
      const first = await window.studio.chapters.save({
        bookId: ids.bookId,
        chapterId: ids.chapterId,
        content: intendedWinner,
        baseVersion: chapter.version,
        baseHash: chapter.hash
      });
      if (!first.ok || first.data.status !== "saved" || first.data.chapter.id !== ids.chapterId ||
          first.data.chapter.content !== intendedWinner || first.data.chapter.version !== chapter.version + 1 ||
          !/^[a-f0-9]{64}$/.test(first.data.chapter.hash) || first.data.chapter.hash === chapter.hash) {
        throw new Error("the other writer could not save the expected chapter");
      }
      const second = await window.studio.chapters.save({
        bookId: ids.bookId,
        chapterId: ids.chapterId,
        content: `${chapter.content}Stale writer line.\n`,
        baseVersion: chapter.version,
        baseHash: chapter.hash
      });
      if (!second.ok || second.data.status !== "conflict") throw new Error("the stale save did not conflict");
      const savedAs = second.data.conflict.savedAs;
      const prefix = `books/${ids.bookId}/conflicts/`;
      if (typeof savedAs !== "string" || !savedAs.startsWith(prefix) ||
          !/^[^/\\]+\.md$/.test(savedAs.slice(prefix.length))) {
        throw new Error("the stale save did not name a conflict copy in the synthetic book");
      }
      return {
        savedAs,
        version: first.data.chapter.version,
        hash: first.data.chapter.hash,
        content: first.data.chapter.content
      };
    }, created);
    await page.reload();
    await page.waitForSelector('[data-testid="library-view"]');
    // Opening the library reports the new conflict copy (016 acceptance scenario 2); close the
    // report before opening the book.
    await page.click('[data-testid="drift-done"]');
    await page.waitForSelector('[data-testid="drift-done"]', { state: "detached" });
    await page.click('[data-testid="book-card"]');
    await page.waitForSelector('[data-testid="workspace-view"]');
    const summary = page.getByTestId("retained-conflict-summary");
    await summary.waitFor({ state: "visible" });
    if (size.width < 700) {
      const detail = summary.getByTestId("retained-conflict-details");
      const assertCompactSummary = async () => {
        await detail.waitFor({ state: "visible" });
        await page.getByTestId("manuscript-text").locator(".cm-line").first().waitFor({ state: "visible" });
        if (!(await detail.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          const count = [...button.querySelectorAll("span")].find((node) => node.textContent?.trim() === "1 saved sync copy");
          const label = [...button.querySelectorAll("span")].find((node) => node.textContent?.trim() === "Details");
          const visible = (node) => {
            if (!node) return false;
            const range = document.createRange();
            range.selectNodeContents(node);
            const fragments = [...range.getClientRects()];
            return fragments.length > 0 && fragments.every((part) =>
              part.width > 0 && part.height > 0 && part.left >= Math.max(0, rect.left) &&
              part.top >= Math.max(0, rect.top) && part.right <= Math.min(innerWidth, rect.right) &&
              part.bottom <= Math.min(innerHeight, rect.bottom) &&
              button.contains(document.elementFromPoint(part.left + part.width / 2, part.top + part.height / 2)));
          };
          return rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.top >= 0 &&
            rect.right <= innerWidth && rect.bottom <= innerHeight && !!hit && button.contains(hit) &&
            visible(count) && visible(label);
        }))) throw new Error("compact historical conflict summary is clipped or obstructed");
        await assertFirstManuscriptLine(page, size, variant);
      };
      await assertCompactSummary();
      if (captureOnly) {
        const launcher = await detail.elementHandle();
        if (!launcher) throw new Error("historical conflict launcher missing");
        try {
          await detail.click();
          const dialog = page.getByRole("dialog", { name: "Saved sync copies", exact: true });
          await dialog.waitFor({ state: "visible" });
          await assertCaptureWindowFocus(page, "Saved sync copies");
          await dialog.getByText("1 saved copy from earlier sync conflicts.", { exact: true }).waitFor({ state: "visible" });
          await dialog.getByRole("button", { name: "Show in folder", exact: true }).waitFor({ state: "visible" });
          await closeCaptureWindow(page, dialog, "retained-conflict-details", "Done");
          await page.waitForFunction((node) => node.isConnected && document.activeElement === node, launcher, { timeout: 10_000 });
          await assertCompactSummary();
        } finally {
          await launcher.dispose();
        }
      }
    } else {
      // Preserve the original wide historical-conflict sentence and action.
      await summary.getByText("1 saved copy from earlier sync conflicts.", { exact: true }).waitFor({ state: "visible" });
      await summary.getByRole("button", { name: "Show in folder", exact: true }).waitFor({ state: "visible" });
    }
    const retained = await page.evaluate(async ({ ids, historical }) => {
      const opened = await window.studio.books.open(ids.bookId);
      const listed = await window.studio.conflicts.list(ids.bookId);
      if (!opened.ok || !listed.ok) return false;
      const chapter = opened.data.chapters.find((entry) => entry.id === ids.chapterId);
      return chapter?.version === historical.version && chapter.hash === historical.hash &&
        chapter.content === historical.content && listed.data.length === 1 &&
        listed.data[0]?.bookId === ids.bookId && listed.data[0]?.savedAs === historical.savedAs;
    }, { ids: created, historical });
    if (!retained) throw new Error("historical conflict winner or retained copy readback differs");
    await shot("conflict");
    await captureState?.discard();
  } catch (error) {
    if (captureState) {
      const artifacts = await captureState.save(runDir, `visual-${variant.name}-${size.width}`);
      console.error(
        `[visual] artifacts: ${artifacts.screenshot}${artifacts.trace ? ` ${artifacts.trace}` : ""} ${artifacts.consoleLog}`
      );
    }
    throw error;
  } finally {
    await context.close();
  }
  if (refusedOutbound) throw new Error("capture attempted an external connection");
}

async function captureOnlyMain() {
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  if (!/^[a-f0-9]{40}$/.test(commit) || !clean() || (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit)) {
    throw new Error("capture requires the exact clean selected commit");
  }
  const build = await captureBuild();
  await mkdir(CAPTURE_DIR, { mode: 0o700 });
  if (await realpath(CAPTURE_DIR) !== CAPTURE_DIR) throw new Error("unexpected capture output path");
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  let browser;
  const captures = [];
  let pngBytes = 0;
  let browserVersion;
  try {
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const variant of CAPTURE_VARIANTS) {
      for (const size of CAPTURE_SIZES) {
        console.log(`[visual] capturing ${variant.name} ${size.width}x${size.height}`);
        const shots = [];
        await walkSize(browser, port, size, variant, shots, null, true);
        if (JSON.stringify(shots.map((item) => item.view)) !== JSON.stringify(CAPTURE_VIEWS)) {
          throw new Error("capture view set differs");
        }
        for (const { view, png, geometry } of shots) {
          const name = `${variant.name}-${view}@${size.width}.png`;
          if (png.length < 33 || png.length > 8 * 1024 * 1024 || png.length > 256 * 1024 * 1024 - pngBytes ||
              png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
              png.readUInt32BE(8) !== 13 || png.toString("ascii", 12, 16) !== "IHDR" ||
              png.readUInt32BE(16) !== size.width || png.readUInt32BE(20) !== size.height) {
            throw new Error("invalid or oversized capture PNG");
          }
          pngBytes += png.length;
          await writeFile(join(CAPTURE_DIR, name), png, { flag: "wx", mode: 0o600 });
          captures.push({ name, view, theme: variant.name, width: size.width, height: size.height,
            bytes: png.length, sha256: sha256(png), geometry });
        }
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  if ((await captureBuild()).digest !== build.digest || git("rev-parse", "HEAD") !== commit ||
      git("rev-parse", "HEAD^{tree}") !== tree || !clean()) throw new Error("source/build changed during capture");
  const names = captures.map((entry) => entry.name).sort();
  if (names.length !== CAPTURE_SIZES.length * CAPTURE_VARIANTS.length * CAPTURE_VIEWS.length ||
      new Set(names).size !== names.length ||
      JSON.stringify((await readdir(CAPTURE_DIR)).sort()) !== JSON.stringify(names)) {
    throw new Error("incomplete capture set");
  }
  if (captures.some((entry) => entry.geometry.theme !== entry.theme)) throw new Error("capture theme differs from actual document theme");
  for (const size of CAPTURE_SIZES) {
    const matching = (theme, view) => captures.find((entry) => entry.theme === theme && entry.view === view && entry.width === size.width);
    const lightWelcome = matching("light", "welcome");
    const darkWelcome = matching("dark", "welcome");
    if (lightWelcome?.geometry.theme !== "light" || darkWelcome?.geometry.theme !== "dark" ||
        lightWelcome.sha256 === darkWelcome.sha256) throw new Error("welcome did not capture both actual themes");
    for (const variant of CAPTURE_VARIANTS) {
      const form = matching(variant.name, "new-book-form");
      const action = matching(variant.name, "new-book-action");
      if (!form || !action || form.sha256 === action.sha256) throw new Error("New book form and actual result must be distinct");
    }
  }
  for (const capture of captures) {
    const path = join(CAPTURE_DIR, capture.name);
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink() || info.size !== BigInt(capture.bytes) ||
        sha256(await readCaptureFile(path, info, capture.bytes)) !== capture.sha256) throw new Error("capture bytes changed");
  }
  const receipt = {
    commit, tree, lockSha256: sha256(await readFile(join(root, "bun.lock"))),
    artifact: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Synthetic web Chromium CSS viewports, default safe-area environment; not native iOS or Electron",
    firstBook: "Actual UI Cancel left empty synthetic browser storage; actual UI Create published one exact empty synthetic book; then three synthetic chapters seeded into that same book and checked after reload.",
    screenshots: "Unmasked synthetic UI pixels; welcome uses actual persisted/system theme owner",
    captures
  };
  await writeFile(join(CAPTURE_DIR, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  if (JSON.stringify((await readdir(CAPTURE_DIR)).sort()) !== JSON.stringify([...names, "receipt.json"].sort())) {
    throw new Error("unexpected capture output");
  }
  console.log(`[visual] captured ${captures.length} synthetic PNGs for ${commit}`);
}

async function main() {
  if (process.argv.includes("--library-first-run-capture-only")) {
    if (process.argv.slice(2).length !== 1) throw new Error("library capture cannot be combined with other flags");
    const { captureLibraryFirstRun } = await import("./jmc242-library-first-run-capture.mjs");
    return captureLibraryFirstRun({ root, chromium, captureBuild, serveCapture, readCaptureFile, git, sha256 });
  }
  if (process.argv.includes("--capture-only")) {
    if (process.argv.slice(2).length !== 1) throw new Error("capture-only cannot be combined with other flags");
    return captureOnlyMain();
  }
  const update = process.argv.includes("--update-baseline");
  const server = serve();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await chromium.launch();
  const runDir = await createRunDir("visual");
  const temp = await mkdtemp(join(tmpdir(), "ai-book-studio-visual-"));
  let failed = false;
  try {
    for (const variant of VARIANTS) {
      for (const size of SIZES) {
        const shots = [];
        await walkSize(browser, port, size, variant, shots, runDir);
        for (const { view, png } of shots) {
          const name = `${view}@${size.width}.png`;
          const baselinePath = join(BASELINE_DIR, variant.name, name);
          if (update) {
            await mkdir(join(BASELINE_DIR, variant.name), { recursive: true });
            await writeFile(baselinePath, png);
            console.log(`[visual] baseline ${variant.name}/${name}`);
            continue;
          }
          let expected;
          try {
            expected = await readFile(baselinePath);
          } catch {
            console.error(`[visual] FAIL ${variant.name}/${name}: no baseline (run with --update-baseline)`);
            failed = true;
            continue;
          }
          const { width, height, different } = diffPixels(expected, png);
          if (exceedsThreshold(different, width, height)) {
            const actualPath = join(temp, `${variant.name}-${name}`);
            await writeFile(actualPath, png);
            console.error(
              `[visual] FAIL ${variant.name}/${name}: ${different} of ${width * height} pixels differ (actual: ${actualPath})`
            );
            failed = true;
          } else {
            console.log(`[visual] ok   ${variant.name}/${name} (${different} pixels)`);
          }
        }
      }
    }
  } finally {
    await browser.close();
    server.close();
    if (!failed) await rm(temp, { recursive: true, force: true });
    else console.error(`[visual] failing captures kept under ${temp}`);
  }
  if (failed) {
    console.error("[visual] visual gate failed");
    process.exit(1);
  }
  console.log("[visual] within the T017 gate: every capture matches its baseline");
}

await main();
