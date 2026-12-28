#!/usr/bin/env node
/**
 * Supplemental nested Agent windows; never reads/writes visual baselines.
 * Run after an exact clean web build: node scripts/nested-agent-capture.mjs --capture-only
 * Fresh synthetic browser storage only. No native keyboard, provider, mic, real author data or release claim.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { chromium } from "playwright";

const root = resolve(new URL("..", import.meta.url).pathname);
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "nested-agent-capture-output");
const SIZES = [
  { width: 320, height: 568 },
  { width: 568, height: 320 },
  { width: 1440, height: 900 }
];
const THEMES = ["light", "dark"];
const VIEWS = ["history-unavailable", "new-unsent-choice", "edit-options-invalid", "turn-model-unavailable", "turn-model-settings", "preview-no-catalogue", "hands-free-unavailable", "plan-initial", "plan-invalid"];
const TITLE = "Synthetic Nested Agent Check";
const CHAPTER = "Synthetic ferry";
const FIRST = "The synthetic ferry crossed the harbor.";
const BODY = FIRST + "\n";
const DRAFT = "Synthetic unsent agent draft.";
const GUIDANCE = "Synthetic turn guidance.";
const BROWSER_REFUSAL = "The writing agent is not available in the browser build yet. Use the desktop app.";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};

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


function assert(check, reason) {
  if (!check) throw new CaptureRefusal(reason);
}


// Finite geometry records from the actual rendered UI. No author text or arbitrary DOM attributes.
class CaptureRefusal extends Error {}

async function clickPinned(locator, reason) {
  if (await locator.count() !== 1 || !(await locator.isVisible())) throw new CaptureRefusal(reason + ":missing-or-hidden");
  const reachable = await locator.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const vv = window.visualViewport;
    const left = Math.max(0, vv?.offsetLeft ?? 0);
    const top = Math.max(0, vv?.offsetTop ?? 0);
    const right = Math.min(innerWidth, (vv?.offsetLeft ?? 0) + (vv?.width ?? innerWidth));
    const bottom = Math.min(innerHeight, (vv?.offsetTop ?? 0) + (vv?.height ?? innerHeight));
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return box.width > 0 && box.height > 0 && box.left >= left && box.top >= top &&
      box.right <= right && box.bottom <= bottom && !node.matches(":disabled") && !!hit && node.contains(hit);
  });
  if (!reachable) throw new CaptureRefusal(reason + ":clipped-or-obstructed");
  await locator.click();
}

async function readSyntheticBook(page, fixture) {
  return page.evaluate(async ({ bookId, chapterId, title, chapterTitle, body }) => {
    if (window.studio.platform !== "web") throw new Error("not disposable browser storage");
    const listing = await window.studio.books.listWithIssues();
    const opened = await window.studio.books.open(bookId);
    const conflicts = await window.studio.conflicts.list(bookId);
    if (!listing.ok || listing.data.bookReadIssues.length || listing.data.books.length !== 1 ||
        listing.data.books[0]?.id !== bookId || listing.data.books[0]?.title !== title ||
        listing.data.books[0]?.chapterCount !== 1 || !opened.ok || opened.data.chapterReadIssues.length ||
        opened.data.book.id !== bookId || opened.data.book.title !== title || opened.data.chapters.length !== 1 ||
        !conflicts.ok || conflicts.data.length !== 0) throw new Error("synthetic fixture differs");
    const chapter = opened.data.chapters[0];
    if (chapter.id !== chapterId || chapter.title !== chapterTitle || chapter.content !== body ||
        !Number.isSafeInteger(chapter.version) || chapter.version <= 0 ||
        !/^[0-9a-f]{64}$/.test(chapter.hash)) throw new Error("synthetic chapter differs");
    return { projection: JSON.stringify(opened.data), chapterHash: chapter.hash, version: chapter.version };
  }, { ...fixture, title: TITLE, chapterTitle: CHAPTER, body: BODY });
}

async function waitExactViewport(page, size) {
  await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, size);
}

async function sameFocus(page, handle) {
  await page.waitForFunction((node) => node.isConnected && document.activeElement === node, handle);
}

async function focusInside(page, dialog) {
  const node = await dialog.elementHandle();
  if (!node) throw new CaptureRefusal("dialog:missing");
  try {
    await page.waitForFunction((element) => element.isConnected && element.contains(document.activeElement), node);
  } finally {
    await node.dispose();
  }
}


const TITLES = {
  "history-unavailable": "Conversations", "new-unsent-choice": "Keep your unsent draft?",
  "edit-options-invalid": "Turn options", "turn-model-unavailable": "Model for this turn",
  "turn-model-settings": "Settings", "preview-no-catalogue": "Preview models",
  "hands-free-unavailable": "Hands-free Discuss", "plan-initial": "Plan first", "plan-invalid": "Plan first"
};
const LONG_TEXT = "x".repeat(2001);

async function openDialog(page, launcher, title) {
  await clickPinned(launcher, "dialog-launcher");
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await dialog.waitFor({ state: "visible" });
  await focusInside(page, dialog);
  return dialog;
}

async function tabTo(page, dialog, target, key = "Tab") {
  if (await target.count() !== 1 || !(await target.isVisible())) throw new CaptureRefusal("keyboard-target-missing");
  for (let i = 0; i < 80; i++) {
    if (!(await dialog.evaluate((node) => node.contains(document.activeElement)))) throw new CaptureRefusal("dialog-focus-escaped");
    if (await target.evaluate((node) => document.activeElement === node)) return;
    await page.keyboard.press(key);
  }
  throw new CaptureRefusal("keyboard-target-unreachable");
}

async function closeDialog(page, dialog, button, target) {
  await clickPinned(button, "dialog-close");
  await dialog.waitFor({ state: "hidden" });
  await sameFocus(page, target);
  assert(await page.locator('[role="dialog"][data-state="open"]').count() === 0 &&
    await page.evaluate(() => document.body.style.pointerEvents !== "none"), "dialog-left-interaction-trap");
}

async function inspectDialog(page, title, view, size, theme) {
  return page.evaluate(({ title, view, size, theme, browserRefusal }) => {
    const reasons = [];
    const rectangles = [];
    const visible = (node) => node instanceof HTMLElement && node.checkVisibility({ checkVisibilityCSS: true });
    const vv = window.visualViewport;
    const viewport = { left: Math.max(0, vv?.offsetLeft ?? 0), top: Math.max(0, vv?.offsetTop ?? 0),
      right: Math.min(innerWidth, (vv?.offsetLeft ?? 0) + (vv?.width ?? innerWidth)),
      bottom: Math.min(innerHeight, (vv?.offsetTop ?? 0) + (vv?.height ?? innerHeight)) };
    const clip = (node) => {
      const bounds = { ...viewport };
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const rect = parent.getBoundingClientRect();
        if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) {
          bounds.left = Math.max(bounds.left, rect.left + parent.clientLeft);
          bounds.right = Math.min(bounds.right, rect.left + parent.clientLeft + parent.clientWidth);
        }
        if (["auto", "scroll", "hidden", "clip"].includes(style.overflowY)) {
          bounds.top = Math.max(bounds.top, rect.top + parent.clientTop);
          bounds.bottom = Math.min(bounds.bottom, rect.top + parent.clientTop + parent.clientHeight);
        }
      }
      return bounds;
    };
    const record = (name, node, control = false) => {
      if (!visible(node)) { reasons.push(name + ":missing-or-hidden"); return; }
      const r = node.getBoundingClientRect();
      const c = clip(node);
      const full = r.width > 0 && r.height > 0 && r.left >= c.left && r.top >= c.top && r.right <= c.right && r.bottom <= c.bottom;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const hitCenter = full && !!hit && node.contains(hit);
      const disabled = node.matches(":disabled");
      rectangles.push({ name, x: r.x, y: r.y, width: r.width, height: r.height, full, hitCenter, disabled });
      if (!full) reasons.push(name + ":clipped");
      if (control && size.width < 1000 && (r.width < 44 || r.height < 44)) reasons.push(name + ":below-44");
      if (control && !disabled && !hitCenter) reasons.push(name + ":obstructed");
    };
    if (innerWidth !== size.width || innerHeight !== size.height) reasons.push("viewport:mismatch");
    if (document.documentElement.dataset.theme !== theme) reasons.push("theme:mismatch");
    if (document.documentElement.scrollWidth > innerWidth) reasons.push("document:horizontal-overflow");
    const dialogs = [...document.querySelectorAll('[role="dialog"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])')].filter(visible);
    const dialog = dialogs.find((node) => node.querySelector('[data-slot="dialog-title"]')?.textContent?.trim() === title);
    if (!dialog || dialogs.length !== 1) reasons.push("modal:wrong-or-duplicate");
    const capability = [...document.querySelectorAll('[data-testid="agent-browser-unavailable"]')];
    if (capability.length !== 1 || capability[0]?.textContent?.trim() !== browserRefusal ||
        capability[0]?.getAttribute("role") !== "status" || !capability[0]?.closest('[data-testid="chat-panel"]') ||
        capability[0]?.closest('[role="dialog"]')) reasons.push("agent:browser-capability-scope");
    if ([...document.querySelectorAll('[data-testid="app-notice"]')].some((node) =>
        node.textContent?.includes(browserRefusal))) reasons.push("agent:duplicate-browser-notice");
    let body = null;
    let focused = false;
    if (dialog) {
      record("modal", dialog);
      record("modal-close", dialog.querySelector('button[aria-label="Close"]'), true);
      const scroll = dialog.querySelector(":scope > .thin-scroll");
      record("modal-body", scroll);
      focused = dialog.contains(document.activeElement);
      if (!focused) reasons.push("modal:focus-outside");
      if (scroll) {
        body = { clientHeight: scroll.clientHeight, scrollHeight: scroll.scrollHeight,
          scrollTop: scroll.scrollTop, clientWidth: scroll.clientWidth, scrollWidth: scroll.scrollWidth };
        if (body.clientHeight <= 0 || body.scrollWidth > body.clientWidth + 1) reasons.push("modal:body-space");
      }
      const footer = dialog.querySelector('[data-slot="dialog-footer"]');
      if (footer) {
        const buttons = [...footer.querySelectorAll("button")].filter(visible);
        if (!buttons.length || buttons.length > 5) reasons.push("footer:count");
        buttons.slice(0, 5).forEach((node, index) => { record("footer-" + index, node, true); });
      }
      const focus = document.activeElement;
      if (view === "turn-model-settings" && !focus?.matches('section[aria-label="Provider connections"]')) {
        reasons.push("settings:provider-section-focus-lost");
      }
      if (focus instanceof HTMLElement && focus !== dialog && dialog.contains(focus)) {
        // Settings deliberately focuses the long provider section, not an interactive control.
        // Measure its visible heading anchor instead of requiring an entire scrollable section to fit.
        if (view === "turn-model-settings" && focus.matches('section[aria-label="Provider connections"]')) {
          record("keyboard-focus-provider-heading", focus.querySelector("h3"));
        } else {
          record("keyboard-focus", focus, focus.matches("button,input,textarea,select"));
        }
      }
      const selectors = {
        "history-unavailable": '[data-testid="agent-history-unavailable"]',
        "new-unsent-choice": '[data-testid="agent-draft-cancel"]',
        "edit-options-invalid": '[data-testid="agent-guidance"]',
        "turn-model-unavailable": '[data-testid="open-provider-settings"]',
        "turn-model-settings": '[data-testid="browser-credential-disclosure"]',
        "preview-no-catalogue": '[data-testid="task-preview-no-catalogues"]',
        "hands-free-unavailable": '[data-testid="hands-free-start"]',
        "plan-initial": '[data-testid="plan-purpose"]',
        "plan-invalid": '[data-testid="plan-refusal"]'
      };
      const primary = dialog.querySelector(selectors[view]);
      record("primary-evidence", primary, !!primary?.matches("button,input,textarea,select"));
    }
    return { reasons, rectangles, body, focused, viewport };
  }, { title, view, size, theme, browserRefusal: BROWSER_REFUSAL });
}

async function closeDialogAgent(page, panel, launcher) {
  await clickPinned(panel.getByRole("button", { name: "Close the writing agent", exact: true }), "agent-close");
  await panel.waitFor({ state: "hidden" });
  await sameFocus(page, launcher);
  assert(await page.locator('[role="dialog"][data-state="open"]').count() === 0 &&
    await page.evaluate(() => document.body.style.pointerEvents !== "none"), "agent-left-interaction-trap");
}

async function assertDraft(page, input, guidance) {
  if (await page.getByTestId("chat-input").inputValue() !== input) throw new CaptureRefusal("draft-changed");
  const options = page.getByTestId("agent-turn-options");
  const opener = await options.elementHandle();
  if (!opener) throw new CaptureRefusal("options-launcher-missing");
  try {
    const dialog = await openDialog(page, options, "Turn options");
    if (await dialog.getByTestId("agent-guidance").inputValue() !== guidance) throw new CaptureRefusal("guidance-changed");
    await closeDialog(page, dialog, dialog.getByTestId("agent-options-done"), opener);
  } finally { await opener.dispose(); }
}

async function readNoConnections(page) {
  return page.evaluate(async () => {
    const connections = await window.studio.connections.list();
    return connections.ok && connections.data.length === 0;
  });
}
async function walk(browser, port, size, theme, view, commit) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme,
    serviceWorkers: "block", deviceScaleFactor: 1, reducedMotion: "no-preference" });
  const origin = `http://127.0.0.1:${port}`;
  let refusedOutbound = false;
  const shots = [];
  const actions = [];
  const failures = [];
  let saved = null;
  let observedBuild = null;
  let stage = "synthetic-library";
  try {
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === origin) await route.continue();
      else { refusedOutbound = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { refusedOutbound = true; socket.close(); });
    const page = await context.newPage();
    context.on("page", (popup) => { if (popup !== page) { refusedOutbound = true; void popup.close().catch(() => {}); } });
    page.on("download", (download) => { refusedOutbound = true; void download.cancel().catch(() => {}); });
    page.setDefaultTimeout(10000);
    const shot = async (view) => {
      if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
      const png = await page.screenshot({ animations: "disabled", caret: "hide" });
      const evidence = await inspectDialog(page, TITLES[view], view, size, theme);
      if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
      shots.push({ view, evidence, png });
      if (evidence.reasons.length) failures.push({ stage: view, reasons: evidence.reasons });
    };

    // The served bytes must identify themselves as the selected full web commit before any
    // synthetic library is opened. A clean checkout alone does not authenticate a stale dist.
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("web-welcome").waitFor();
    observedBuild = await page.evaluate(async (expected) => {
      if (window.studio?.platform !== "web") return null;
      const info = await window.studio.app.info();
      if (!info.ok || info.data.target !== "web" || info.data.platform !== "web" ||
          info.data.commit !== expected || !/^[a-f0-9]{40}$/.test(info.data.commit)) return null;
      return { target: "web", platform: "web", commit: info.data.commit };
    }, commit);
    if (!observedBuild) throw new CaptureRefusal("embedded-web-build-identity-mismatch");

    try {
      await page.getByTestId("use-browser-storage").click();
      await page.getByTestId("library-view").waitFor();
      const fixture = await page.evaluate(async ({ title, chapterTitle, body }) => {
        if (window.studio.platform !== "web") throw new Error("not disposable browser storage");
        const empty = await window.studio.books.listWithIssues();
        if (!empty.ok || empty.data.books.length !== 0 || empty.data.bookReadIssues.length !== 0) throw new Error("synthetic Library not empty");
        const book = await window.studio.books.create({ title });
        if (!book.ok) throw new Error("synthetic book refused");
        const chapter = await window.studio.chapters.create(book.data.id, { title: chapterTitle, content: body });
        if (!chapter.ok || chapter.data.content !== body) throw new Error("synthetic chapter seed refused");
        return { bookId: book.data.id, chapterId: chapter.data.id };
      }, { title: TITLE, chapterTitle: CHAPTER, body: BODY });
      await page.reload();
      await page.getByTestId("library-view").waitFor();
      const before = await readSyntheticBook(page, fixture);
      const cards = page.getByTestId("book-card");
      const card = cards.filter({ has: page.getByRole("heading", { name: TITLE, exact: true }) });
      await card.waitFor({ state: "visible" });
      assert(await cards.count() === 1 && await card.count() === 1 &&
        await page.getByTestId("book-issue-card").count() === 0, "synthetic book card differs");
      await card.click();
      await page.getByTestId("workspace-view").waitFor();
      await page.getByRole("heading", { name: TITLE, exact: true }).waitFor();
      const editor = page.getByTestId("manuscript-text");
      await editor.waitFor({ state: "attached" });
      await editor.locator(".cm-line").filter({ hasText: FIRST }).first().waitFor({ state: "attached" });
      await page.evaluate(async () => { await document.fonts.ready; });


      const expectedNoConnections = await readNoConnections(page);
      assert(expectedNoConnections, "synthetic-connections-not-empty");
      const launcher = page.getByTestId(size.width >= 700 ? "toggle-chat" : "mobile-agent");
      const agentLauncher = await launcher.elementHandle();
      if (!agentLauncher) throw new CaptureRefusal("agent-launcher-missing");
      await clickPinned(launcher, "agent-launcher");
      const panel = page.getByTestId("chat-panel");
      await panel.waitFor({ state: "visible" });
      const input = panel.getByTestId("chat-input");
      await input.waitFor({ state: "visible" });
      const capability = panel.getByTestId("agent-browser-unavailable");
      await capability.waitFor({ state: "visible" });
      assert(await capability.count() === 1 && await capability.getAttribute("role") === "status" &&
        (await capability.textContent())?.trim() === BROWSER_REFUSAL &&
        await page.getByTestId("app-notice").filter({ hasText: BROWSER_REFUSAL }).count() === 0,
        "initial-browser-capability-not-truthful");
      const options = panel.getByTestId("agent-turn-options");
      const optionsHandle = await options.elementHandle();
      if (!optionsHandle) throw new CaptureRefusal("options-launcher-missing");
      const mode = panel.getByTestId("agent-mode");
      const send = panel.getByTestId("chat-send");
      assert(await mode.inputValue() === "discuss" && await input.inputValue() === "" &&
        await send.isDisabled(), "agent-not-initial-idle");

      const draftOptions = async (guidance) => {
        await input.fill(DRAFT);
        const d = await openDialog(page, options, "Turn options");
        const field = d.getByTestId("agent-guidance");
        await tabTo(page, d, field);
        await field.fill(guidance);
        await closeDialog(page, d, d.getByTestId("agent-options-done"), optionsHandle);
      };
      const enterEdit = async () => {
        await mode.selectOption("edit");
        assert(await mode.inputValue() === "edit", "edit-mode-not-selected");
      };
      const optionsHandoff = async (id, title) => {
        const d = await openDialog(page, options, "Turn options");
        const child = d.getByTestId(id);
        await tabTo(page, d, child);
        await clickPinned(child, "nested-agent-launcher");
        await d.waitFor({ state: "hidden" });
        const next = page.getByRole("dialog", { name: title, exact: true });
        await next.waitFor({ state: "visible" });
        await focusInside(page, next);
        actions.push("handoff-opened");
        return next;
      };

      stage = view;
      if (view === "history-unavailable") {
        const history = panel.getByTestId("agent-history");
        const origin = await history.elementHandle();
        if (!origin) throw new CaptureRefusal("history-launcher-missing");
        const d = await openDialog(page, history, "Conversations");
        await d.getByTestId("agent-history-unavailable").waitFor({ state: "visible" });
        assert(await d.getByText("Conversation history is unavailable in this build.", { exact: true }).count() === 1 &&
          await d.getByTestId("thread-option").count() === 0 &&
          await d.getByText("No earlier conversations yet. Send a message to start one.", { exact: true }).count() === 0,
          "history-refusal-not-truthful");
        await shot(view);
        await closeDialog(page, d, d.getByRole("button", { name: "Close", exact: true }), origin);
        await origin.dispose();
      } else if (view === "new-unsent-choice") {
        await draftOptions(GUIDANCE);
        const start = panel.getByTestId("agent-new-thread");
        const origin = await start.elementHandle();
        if (!origin) throw new CaptureRefusal("new-launcher-missing");
        let d = await openDialog(page, start, TITLES[view]);
        const cancelHandle = await d.getByTestId("agent-draft-cancel").elementHandle();
        if (!cancelHandle) throw new CaptureRefusal("draft-cancel-missing");
        try { await sameFocus(page, cancelHandle); } finally { await cancelHandle.dispose(); }
        await shot(view);
        await closeDialog(page, d, d.getByTestId("agent-draft-cancel"), origin);
        await assertDraft(page, DRAFT, GUIDANCE);
        actions.push("cancel-preserved");
        d = await openDialog(page, start, TITLES[view]);
        await closeDialog(page, d, d.getByTestId("agent-draft-retain"), origin);
        await assertDraft(page, DRAFT, GUIDANCE);
        actions.push("keep-preserved");
        d = await openDialog(page, start, TITLES[view]);
        await closeDialog(page, d, d.getByTestId("agent-draft-discard"), origin);
        await assertDraft(page, "", "");
        actions.push("explicit-discard-cleared");
        await origin.dispose();
      } else if (view === "edit-options-invalid") {
        await enterEdit();
        await input.fill(DRAFT);
        const d = await openDialog(page, options, TITLES[view]);
        assert(await d.getByText("Changes use checked saves and turn undo. Destructive actions still ask for approval.", { exact: true }).count() === 1,
          "edit-permission-not-disclosed");
        const field = d.getByTestId("agent-guidance");
        await tabTo(page, d, field);
        await field.fill(LONG_TEXT);
        assert(await field.getAttribute("aria-invalid") === "true" &&
          await d.getByRole("alert").filter({ hasText: "Shorten guidance to 2,000 characters before sending. Your text is kept." }).count() === 1, "guidance-limit-not-reported");
        await shot(view);
        await closeDialog(page, d, d.getByTestId("agent-options-done"), optionsHandle);
        assert(await send.isDisabled() && await input.inputValue() === DRAFT, "overlong-guidance-did-not-block");
        await assertDraft(page, DRAFT, LONG_TEXT);
        actions.push("overlimit-preserved-send-disabled");
      } else if (view === "turn-model-unavailable" || view === "turn-model-settings") {
        const summary = await panel.getByTestId("agent-turn-model-summary").textContent();
        const d = await optionsHandoff("agent-turn-model", "Model for this turn");
        await d.getByText("No provider is connected yet. Add a key in Settings to choose a model.", { exact: true }).waitFor();
        assert(await d.getByRole("button", { name: "Use for this turn", exact: true }).isDisabled(), "model-can-save-without-provider");
        const settings = d.getByTestId("open-provider-settings");
        await tabTo(page, d, settings);
        if (view === "turn-model-unavailable") {
          await shot(view);
          await closeDialog(page, d, d.getByRole("button", { name: "Cancel", exact: true }), optionsHandle);
        } else {
          await clickPinned(settings, "provider-settings-launcher");
          await d.waitFor({ state: "hidden" });
          const nested = page.getByRole("dialog", { name: "Settings", exact: true });
          await nested.waitFor({ state: "visible" });
          await focusInside(page, nested);
          const providers = nested.locator('section[aria-label="Provider connections"]');
          assert(await providers.count() === 1, "provider-section-missing");
          await page.waitForFunction(() => document.activeElement?.matches('section[aria-label="Provider connections"]'));
          await providers.getByTestId("browser-credential-disclosure").waitFor({ state: "visible" });
          assert(await providers.getByTestId("browser-credential-disclosure").textContent() ===
            "Provider credentials live in this browser's origin storage, not the operating system keychain. Same-origin scripts can read them, and clearing site data removes them. They are never written into the library, logs or archives.", "credential-disclosure-differs");
          await shot(view);
          await closeDialog(page, nested, nested.getByRole("button", { name: "Done", exact: true }), optionsHandle);
        }
        assert(await panel.getByTestId("agent-turn-model-summary").textContent() === summary, "turn-model-changed");
        actions.push("model-unchanged");
      } else if (view === "preview-no-catalogue") {
        const d = await optionsHandoff("open-task-preview", TITLES[view]);
        await d.getByTestId("task-preview-no-catalogues").waitFor({ state: "visible" });
        assert(await d.getByText("No model list is loaded yet.", { exact: true }).count() === 1 &&
          await d.getByTestId("task-preview-use-next").count() === 0, "preview-not-truthful");
        // The footer is pinned. Reverse keyboard traversal reaches it without scrolling past
        // the first no-catalogue explanation to visit optional task controls.
        await tabTo(page, d, d.getByTestId("task-preview-open-picker"), "Shift+Tab");
        actions.push("reverse-keyboard-preview-footer");
        await shot(view);
        const footerClose = d.locator('[data-slot="dialog-footer"]').getByRole("button", { name: "Close", exact: true });
        await closeDialog(page, d, footerClose, optionsHandle);
      } else if (view === "hands-free-unavailable") {
        const d = await optionsHandoff("open-hands-free", TITLES[view]);
        await d.getByText("Hands-free audio is not connected in this build, so nothing is recorded or sent.", { exact: true }).waitFor();
        assert(await d.getByTestId("hands-free-start").isDisabled() &&
          await d.getByTestId("hands-free-confirm").count() === 0 && await d.getByTestId("hands-free-stop").count() === 0,
          "hands-free-unavailable-actions-incorrect");
        await shot(view);
        await closeDialog(page, d, d.getByTestId("hands-free-window-done"), optionsHandle);
      } else {
        await enterEdit();
        const plan = panel.getByTestId("open-plan-first");
        const origin = await plan.elementHandle();
        if (!origin) throw new CaptureRefusal("plan-launcher-missing");
        const d = await openDialog(page, plan, "Plan first");
        const purpose = d.getByTestId("plan-purpose");
        const ask = d.getByTestId("plan-propose");
        assert(await ask.isDisabled() && await purpose.inputValue() === "", "empty-plan-can-propose");
        if (view === "plan-invalid") {
          await tabTo(page, d, purpose);
          await purpose.fill(LONG_TEXT);
          const add = d.getByRole("button", { name: "Add step", exact: true });
          await tabTo(page, d, add);
          await clickPinned(add, "plan-add-step");
          const steps = d.getByTestId("plan-step");
          assert(await steps.count() === 2, "plan-step-not-added");
          await steps.nth(0).fill("Review the synthetic chapter");
          await steps.nth(1).fill("Check the synthetic outline");
          const guidance = d.getByTestId("plan-guidance");
          await tabTo(page, d, guidance);
          await guidance.fill(GUIDANCE);
          assert(await purpose.getAttribute("aria-invalid") === "true" && await ask.isDisabled() &&
            await d.getByText("Shorten the request to 2,000 characters. Your text is kept.", { exact: true }).count() === 1,
            "plan-limit-not-reported");
          actions.push("ordinary-step-added-no-proposal");
          // The refusal belongs beside the invalid purpose. Return by ordinary reverse keyboard
          // navigation after checking the optional fields, and measure that same focused field/status.
          await tabTo(page, d, purpose, "Shift+Tab");
          const refusal = d.getByTestId("plan-refusal");
          assert(await purpose.inputValue() === LONG_TEXT && await guidance.inputValue() === GUIDANCE &&
            await purpose.getAttribute("aria-invalid") === "true" && await ask.isDisabled() &&
            (await purpose.getAttribute("aria-describedby"))?.split(" ").includes(await refusal.getAttribute("id")),
            "plan-invalid-purpose-return-differs");
          actions.push("ordinary-keyboard-invalid-purpose-return");
        }
        await shot(view);
        await closeDialog(page, d, d.getByTestId("plan-window-done"), origin);
        if (view === "plan-invalid") {
          const reopened = await openDialog(page, plan, "Plan first");
          assert(await reopened.getByTestId("plan-purpose").inputValue() === LONG_TEXT &&
            await reopened.getByTestId("plan-guidance").inputValue() === GUIDANCE &&
            await reopened.getByTestId("plan-step").count() === 2 &&
            await reopened.getByTestId("plan-step").nth(0).inputValue() === "Review the synthetic chapter" &&
            await reopened.getByTestId("plan-step").nth(1).inputValue() === "Check the synthetic outline" &&
            await reopened.getByTestId("plan-propose").isDisabled(), "plan-draft-not-preserved");
          await closeDialog(page, reopened, reopened.getByTestId("plan-window-done"), origin);
          actions.push("plan-draft-preserved");
        }
        await origin.dispose();
      }

      stage = "saved-readback";
      await capability.waitFor({ state: "visible" });
      assert(await capability.count() === 1 && (await capability.textContent())?.trim() === BROWSER_REFUSAL &&
        await page.getByTestId("app-notice").filter({ hasText: BROWSER_REFUSAL }).count() === 0,
        "browser-capability-not-preserved");
      assert(await readNoConnections(page), "synthetic-connections-changed");
      assert(await panel.locator('[data-slot="message"]').count() === 0 &&
        await panel.getByTestId("plan-region").count() === 0, "unexpected-agent-message-or-plan");
      const after = await readSyntheticBook(page, fixture);
      if (after.projection !== before.projection || after.chapterHash !== before.chapterHash || after.version !== before.version) {
        throw new CaptureRefusal("synthetic-saved-book-changed");
      }
      saved = { unchanged: true, chapterHash: after.chapterHash, version: after.version };
      await optionsHandle.dispose();
      await closeDialogAgent(page, panel, agentLauncher);
      await agentLauncher.dispose();
    } catch (error) {
      if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
      failures.push({ stage, reasons: [error instanceof CaptureRefusal ? error.message : "browser-action-failed"] });
    }
  } finally {
    await context.close();
  }
  if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
  const missing = shots.length !== 1;
  return { shots, actions, failures, missing, saved, observedBuild };
}

async function main() {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--capture-only"])) throw new Error("explicit --capture-only required");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  if (!/^[a-f0-9]{40}$/.test(commit) || !clean() || (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit)) {
    throw new Error("nested Agent capture requires exact clean selected commit");
  }
  const build = await captureBuild();
  await mkdir(OUTPUT, { mode: 0o700 });
  if (await realpath(OUTPUT) !== OUTPUT) throw new Error("unexpected nested Agent capture output");
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let browser;
  let browserVersion;
  const captures = [];
  const scenarios = [];
  const expected = SIZES.length * THEMES.length * VIEWS.length;
  let total = 0;
  try {
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const size of SIZES) {
      for (const theme of THEMES) {
        for (const view of VIEWS) {
        const result = await walk(browser, server.address().port, size, theme, view, commit);
        scenarios.push({ size, theme, view, missing: result.missing, failures: result.failures,
          actions: result.actions, saved: result.saved, observedBuild: result.observedBuild });
        for (const { view, evidence, png } of result.shots) {
          const name = `${theme}-${size.width}x${size.height}-${view}.png`;
          assert(VIEWS.includes(view) && png.length >= 33 && png.length <= 8 * 1024 * 1024 &&
            png.length <= 256 * 1024 * 1024 - total &&
            png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
            png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR" &&
            png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, "invalid nested Agent capture PNG");
          total += png.length;
          await writeFile(join(OUTPUT, name), png, { flag: "wx", mode: 0o600 });
          captures.push({ name, view, theme, viewport: size, bytes: png.length, sha256: sha256(png), evidence });
        }
        }
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  assert((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source/build changed during nested Agent capture");
  const names = captures.map((item) => item.name).sort();
  assert(names.length <= expected && new Set(names).size === names.length &&
    JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify(names), "unexpected nested Agent capture set");
  for (const item of captures) {
    const file = join(OUTPUT, item.name);
    const info = await lstat(file, { bigint: true });
    assert(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(item.bytes) &&
      sha256(await readCaptureFile(file, info, item.bytes)) === item.sha256, "nested Agent capture bytes changed");
  }
  const qualified = names.length === expected && scenarios.length === expected &&
    scenarios.every((scenario) => !scenario.missing && !scenario.failures.length && scenario.saved?.unchanged === true &&
      scenario.observedBuild?.commit === commit &&
      scenario.observedBuild.target === "web" && scenario.observedBuild.platform === "web");
  const receipt = {
    commit, tree, lockSha256: sha256(await readFile(join(root, "bun.lock"))),
    artifact: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Synthetic web Chromium nested Agent windows; CSS viewports, not native",
    expected, actual: names.length, status: qualified ? "passed" : "failed",
    note: "Unmasked images retain actual geometry failures. Every scenario is independent; missing controls or readback never pass. No send or proposal is invoked.",
    captures, scenarios,
    notRun: ["Physical keyboard, native safe-area/VoiceOver and enlarged text", "Loaded desktop Conversations, rename/delete, stored transcript; actual browser history unavailable", "Stored/running Plan and approval, actual provider, paid agent turn, microphone or voice",
      "Strict136, responsive48, book-tool/dirty Back action matrices (separate lanes)"]
  };
  await writeFile(join(OUTPUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  assert(JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify([...names, "receipt.json"].sort()), "unexpected nested Agent capture output");
  console.log(`[nested-agent-visual] ${receipt.status}: ${names.length}/${expected} verified synthetic PNGs for ${commit}`);
  if (!qualified) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[nested-agent-visual]", error instanceof CaptureRefusal ? error.message : "capture aborted before a verified receipt");
  process.exitCode = 1;
});
