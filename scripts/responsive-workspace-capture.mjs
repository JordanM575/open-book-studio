#!/usr/bin/env node
/**
 * Supplemental responsive Workspace, More and Agent captures; never reads/writes visual baselines.
 * Run after an exact clean web build: node scripts/responsive-workspace-capture.mjs --capture-only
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
const OUTPUT = resolve(root, "responsive-workspace-capture-output");
const SIZES = [
  { width: 568, height: 320 },
  { width: 844, height: 390 },
  { width: 999, height: 400 },
  { width: 1000, height: 400 }
];
const THEMES = ["light", "dark"];
const VIEWS = ["workspace", "more-initial", "more-keyboard-last", "agent-empty", "agent-draft", "agent-turn-options"];
const TITLE = "Synthetic Responsive Check";
const CHAPTER = "Synthetic ferry";
const FIRST = "The synthetic ferry crossed the harbor.";
const BODY = FIRST + "\n";
const DRAFT = "Synthetic unsent responsive draft.";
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
  if (!check) throw new Error(reason);
}


// Finite geometry records from the actual rendered UI. No author text or arbitrary DOM attributes.
async function measure(page, view, size, theme) {
  return page.evaluate(({ view, size, theme, first, refusal }) => {
    const reasons = [];
    const rectangles = [];
    const vv = window.visualViewport;
    const viewport = {
      left: Math.max(0, vv?.offsetLeft ?? 0), top: Math.max(0, vv?.offsetTop ?? 0),
      right: Math.min(innerWidth, (vv?.offsetLeft ?? 0) + (vv?.width ?? innerWidth)),
      bottom: Math.min(innerHeight, (vv?.offsetTop ?? 0) + (vv?.height ?? innerHeight))
    };
    const compact = size.width < 1000;
    const visible = (node) => node instanceof HTMLElement && node.checkVisibility({ checkVisibilityCSS: true });
    const contains = (bounds, box) => box.width > 0 && box.height > 0 &&
      box.left >= bounds.left && box.top >= bounds.top && box.right <= bounds.right && box.bottom <= bounds.bottom;
    const hit = (node, box) => {
      const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !!target && node.contains(target);
    };
    const client = (node) => {
      const box = node.getBoundingClientRect();
      return { left: box.left + node.clientLeft, top: box.top + node.clientTop,
        right: box.left + node.clientLeft + node.clientWidth, bottom: box.top + node.clientTop + node.clientHeight };
    };
    const intersect = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
      right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    const record = (name, node, { control = false, bounds = viewport, required = true } = {}) => {
      if (!visible(node)) {
        if (required) reasons.push(name + ":missing-or-hidden");
        return null;
      }
      const box = node.getBoundingClientRect();
      const disabled = node.matches(":disabled");
      const full = contains(bounds, box);
      const hitCenter = full && hit(node, box);
      rectangles.push({ name, x: box.x, y: box.y, width: box.width, height: box.height, full, hitCenter, disabled });
      if (!full) reasons.push(name + ":clipped");
      if (control && compact && (box.width < 44 || box.height < 44)) reasons.push(name + ":below-44");
      if (control && !disabled && !hitCenter) reasons.push(name + ":obstructed");
      return box;
    };
    const probe = document.createElement("div");
    Object.assign(probe.style, { position: "fixed", visibility: "hidden", pointerEvents: "none", top: "0", left: "0",
      paddingTop: "env(safe-area-inset-top, 0px)", paddingRight: "env(safe-area-inset-right, 0px)",
      paddingBottom: "env(safe-area-inset-bottom, 0px)", paddingLeft: "env(safe-area-inset-left, 0px)" });
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const safeArea = { top: style.paddingTop, right: style.paddingRight, bottom: style.paddingBottom, left: style.paddingLeft };
    probe.remove();
    const actualTheme = document.documentElement.dataset.theme ?? null;
    const documentGeometry = { clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
      clientHeight: document.documentElement.clientHeight, scrollHeight: document.documentElement.scrollHeight };
    if (innerWidth !== size.width || innerHeight !== size.height) reasons.push("viewport:mismatch");
    if (actualTheme !== theme) reasons.push("theme:mismatch");
    if (documentGeometry.scrollWidth > innerWidth) reasons.push("document:horizontal-overflow");
    const workspace = document.querySelector('[data-testid="workspace-view"]');
    if (!workspace) reasons.push("workspace:missing");
    const editor = workspace?.querySelector('[data-testid="manuscript-text"]');
    const outer = editor?.closest("main > section.thin-scroll");
    const inner = editor?.closest(".cm-scroller");
    let prose = null;
    const checkProse = () => {
      const line = editor?.querySelector(".cm-line");
      const scroll = { outer: outer?.scrollTop ?? null, inner: inner?.scrollTop ?? null, windowY: scrollY };
      if (!line || !outer || !inner || line.textContent !== first) {
        reasons.push("prose:first-line-missing");
        prose = { scroll, fragments: [], initial: false };
        return;
      }
      const clip = intersect(intersect(viewport, client(outer)), client(inner));
      const fragments = [];
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.length) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const box of range.getClientRects()) {
          fragments.push({ x: box.x, y: box.y, width: box.width, height: box.height,
            full: contains(clip, box), hitCenter: hit(line, box) });
        }
      }
      const initial = scroll.outer === 0 && scroll.inner === 0 && scroll.windowY === 0;
      if (!initial) reasons.push("prose:initial-scroll");
      if (!fragments.length || fragments.some((box) => !box.full || !box.hitCenter)) reasons.push("prose:clipped-or-obstructed");
      prose = { scroll, fragments, initial };
    };
    let modal = null;
    let chat = null;
    const dialogs = [...document.querySelectorAll('[role="dialog"][data-state="open"], [role="dialog"][aria-modal="true"]:not([data-slot="dialog-content"])')].filter(visible);
    if (view === "workspace") {
      if (dialogs.length !== 0) reasons.push("workspace:modal-open");
      const header = workspace?.querySelector(":scope > header");
      record("workspace-header", header);
      const controls = [...(header?.querySelectorAll("button") ?? [])].filter(visible);
      if (!controls.length || controls.length > 32) reasons.push("workspace:toolbar-count");
      controls.slice(0, 32).forEach((node, index) => { record("toolbar-" + index, node, { control: true }); });
      const wide = size.width >= 700;
      record("back", header?.querySelector('[aria-label="Back to library"]'), { control: true });
      record("more-launcher", workspace?.querySelector(wide ? '[data-testid="open-book-tools"]' : '[data-testid="mobile-more"]'), { control: true });
      record("agent-launcher", workspace?.querySelector(wide ? '[data-testid="toggle-chat"]' : '[data-testid="mobile-agent"]'), { control: true });
      if (!wide) {
        record("chapters-launcher", workspace?.querySelector('[data-testid="mobile-chapters"]'), { control: true });
        record("search-launcher", workspace?.querySelector('[data-testid="mobile-search"]'), { control: true });
      } else {
        const rail = record("chapter-rail", workspace?.querySelector('main > div [data-testid="chapter-rail"]'));
        const writing = record("manuscript-scrollport", outer);
        if (rail && writing && rail.right > writing.left) reasons.push("workspace:rail-editor-overlap");
      }
      checkProse();
    }
    if (view.startsWith("more-") || view === "agent-turn-options") {
      const title = view === "agent-turn-options" ? "Turn options" : "More";
      const dialog = dialogs.find((node) => node.querySelector('[data-slot="dialog-title"]')?.textContent?.trim() === title);
      if (dialogs.length !== 1 || !dialog) reasons.push("modal:wrong-or-duplicate");
      if (dialog) {
        record("modal", dialog);
        const bounds = intersect(viewport, client(dialog));
        const body = dialog.querySelector(":scope > .thin-scroll");
        record("modal-body", body, { bounds });
        record("modal-close", dialog.querySelector('button[aria-label="Close"]'), { control: true, bounds });
        const focused = dialog.contains(document.activeElement);
        if (!focused) reasons.push("modal:focus-outside");
        modal = { title, focused, bodyClientHeight: body?.clientHeight ?? 0, bodyScrollHeight: body?.scrollHeight ?? 0,
          bodyScrollTop: body?.scrollTop ?? null };
        if (modal.bodyClientHeight <= 0 || (body && body.scrollWidth > body.clientWidth + 1)) reasons.push("modal:body-space");
        if (view === "agent-turn-options") {
          record("turn-options-done", dialog.querySelector('[data-testid="agent-options-done"]'), { control: true, bounds });
          const notice = dialog.querySelector('[data-testid="app-notice"]');
          if (notice) reasons.push("modal:unexpected-notice");
          const status = [...document.querySelectorAll('[data-testid="agent-browser-unavailable"]')];
          if (status.length !== 1 || !status[0]?.closest('[data-testid="chat-panel"]') ||
              status[0]?.closest('[role="dialog"]') || status[0]?.getAttribute("role") !== "status" ||
              status[0]?.textContent?.trim() !== refusal) reasons.push("modal:browser-capability-scope");
          if ([...document.querySelectorAll('[data-testid="app-notice"]')].some((node) =>
              node.textContent?.includes(refusal))) reasons.push("modal:duplicate-browser-notice");
        } else {
          const back = dialog.querySelector('[data-testid="more-back"]');
          if (!back) reasons.push("more:back-missing");
          if (view === "more-keyboard-last") {
            const backBox = record("more-back", back, { control: true, bounds: body ? intersect(bounds, client(body)) : bounds });
            if (!backBox || document.activeElement !== back) reasons.push("more:keyboard-target-not-focused");
          }
        }
      }
    }
    if (view === "agent-empty" || view === "agent-draft") {
      const panel = workspace?.querySelector('[data-testid="chat-panel"]');
      const panelBox = record("agent-panel", panel);
      if (dialogs.length !== 0) reasons.push("agent:unexpected-modal");
      if (panel && panelBox) {
        const bounds = intersect(viewport, client(panel));
        const input = panel.querySelector('[data-testid="chat-input"]');
        const send = panel.querySelector('[data-testid="chat-send"]');
        const notice = panel.querySelector('[data-testid="agent-browser-unavailable"]');
        const composer = panel.querySelector(".chat-sheet-composer");
        const transcript = panel.querySelector(".chat-sheet-conversation");
        record("agent-input", input, { control: true, bounds });
        record("agent-send", send, { control: true, bounds });
        record("agent-mode", panel.querySelector('[data-testid="agent-mode"]'), { control: true, bounds });
        record("agent-options", panel.querySelector('[data-testid="agent-turn-options"]'), { control: true, bounds });
        record("agent-close", panel.querySelector('[aria-label="Close the writing agent"]'), { control: true, bounds });
        const cb = record("agent-composer", composer, { bounds });
        const tb = record("agent-transcript", transcript, { bounds });
        const nb = record("agent-warning", notice, { bounds, required: true });
        const warningTruthful = notice?.textContent?.trim() === refusal && notice?.getAttribute("role") === "status";
        if (!warningTruthful || document.querySelectorAll('[data-testid="agent-browser-unavailable"]').length !== 1) reasons.push("agent:browser-refusal-differs");
        if ([...document.querySelectorAll('[data-testid="app-notice"]')].some((node) =>
            node.textContent?.includes(refusal))) reasons.push("agent:duplicate-browser-notice");
        if (!tb || tb.height <= 0 || !cb || tb.bottom > cb.top || (nb && nb.bottom > tb.top)) reasons.push("agent:conversation-space");
        if (panel.scrollWidth > panel.clientWidth + 1) reasons.push("agent:horizontal-overflow");
        const sendDisabled = send?.matches(":disabled") ?? null;
        if (view === "agent-empty" ? sendDisabled !== true || input?.value !== "" : sendDisabled !== false || !input?.value) {
          reasons.push("agent:send-state");
        }
        const messageCount = panel.querySelectorAll('[data-slot="message"]').length;
        const mode = panel.querySelector('[data-testid="agent-mode"]')?.value;
        if (messageCount !== 0 || mode !== "discuss") reasons.push("agent:unexpected-message-or-mode");
        if (panel.querySelector('[data-slot="conversation-empty-state"], [data-testid="agent-suggestion"]')) reasons.push("agent:persistent-empty-state");
        chat = { warningTruthful, sendDisabled, draftLength: input?.value?.length ?? null, messageCount,
          discussMode: mode === "discuss", transcriptClientHeight: transcript?.clientHeight ?? 0,
          transcriptScrollHeight: transcript?.scrollHeight ?? 0 };
        if (!compact) {
          const rail = record("agent-wide-rail", workspace?.querySelector('main > div [data-testid="chapter-rail"]'));
          const writing = record("agent-wide-editor", outer);
          if (!rail || !writing || rail.right > writing.left || writing.right > panelBox.left) reasons.push("agent:wide-panes-overlap");
          checkProse();
        }
      }
    }
    return { viewport: { width: innerWidth, height: innerHeight }, visualViewport: viewport,
      theme: actualTheme, safeArea, document: documentGeometry, rectangles, prose, modal, chat, reasons };
  }, { view, size, theme, first: FIRST, refusal: BROWSER_REFUSAL });
}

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

async function walk(browser, port, size, theme, commit) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme,
    serviceWorkers: "block", deviceScaleFactor: 1, reducedMotion: "no-preference" });
  const origin = `http://127.0.0.1:${port}`;
  let refusedOutbound = false;
  const shots = [];
  const resizeEvidence = [];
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
      const evidence = await measure(page, view, size, theme);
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

      stage = "workspace";
      await shot("workspace");
      const wideRail = size.width >= 700;
      const moreLauncher = page.getByTestId(wideRail ? "open-book-tools" : "mobile-more");
      const moreHandle = await moreLauncher.elementHandle();
      if (!moreHandle) throw new CaptureRefusal("more-launcher:missing");
      try {
        stage = "more-initial";
        await clickPinned(moreLauncher, "more-launcher");
        const more = page.getByRole("dialog", { name: "More", exact: true });
        await more.waitFor({ state: "visible" });
        try { await focusInside(page, more); } catch { failures.push({ stage, reasons: ["modal:focus-timeout"] }); }
        await shot("more-initial");
        stage = "more-keyboard-last";
        const back = more.getByTestId("more-back");
        if (await back.count() !== 1) throw new CaptureRefusal("more:back-missing");
        let reached = false;
        for (let step = 0; step < 60; step++) {
          if (!(await more.evaluate((node) => node.contains(document.activeElement)))) throw new CaptureRefusal("more:focus-escaped");
          if (await back.evaluate((node) => document.activeElement === node)) { reached = true; break; }
          await page.keyboard.press("Tab");
        }
        if (!reached) failures.push({ stage, reasons: ["more:back-unreachable-by-tab"] });
        await shot("more-keyboard-last");
        stage = "more-close";
        await clickPinned(more.getByRole("button", { name: "Close", exact: true }), "more-close");
        await more.waitFor({ state: "hidden" });
        await sameFocus(page, moreHandle);
        assert(await page.locator('[role="dialog"][data-state="open"]').count() === 0 &&
          await page.evaluate(() => document.body.style.pointerEvents !== "none"), "More left modal interaction trap");
      } finally {
        await moreHandle.dispose();
      }

      stage = "agent-empty";
      const agentLauncher = page.getByTestId(wideRail ? "toggle-chat" : "mobile-agent");
      const agentHandle = await agentLauncher.elementHandle();
      if (!agentHandle) throw new CaptureRefusal("agent-launcher:missing");
      try {
        await clickPinned(agentLauncher, "agent-launcher");
        const panel = page.getByTestId("chat-panel");
        const input = panel.getByTestId("chat-input");
        await panel.waitFor({ state: "visible" });
        try {
          await panel.getByTestId("agent-browser-unavailable").filter({ hasText: BROWSER_REFUSAL }).waitFor({ state: "visible" });
        } catch { failures.push({ stage, reasons: ["agent:browser-refusal-timeout"] }); }
        await shot("agent-empty");

        stage = "agent-draft";
        const panelHandle = await panel.elementHandle();
        const inputHandle = await input.elementHandle();
        if (!panelHandle || !inputHandle) throw new CaptureRefusal("agent:identity-missing");
        try {
          await clickPinned(input, "agent-input");
          await sameFocus(page, inputHandle);
          await page.keyboard.insertText(DRAFT);
          if (await input.inputValue() !== DRAFT) throw new CaptureRefusal("agent:typed-draft-differs");
          await shot("agent-draft");

          stage = "agent-resize";
          const alternate = size.width === 568 ? { width: 320, height: 568 }
            : size.width === 844 ? { width: 390, height: 844 }
              : size.width === 999 ? SIZES[3] : SIZES[2];
          try {
            for (const next of [alternate, size]) {
              await page.setViewportSize(next);
              await waitExactViewport(page, next);
              const panelSame = await panelHandle.evaluate((node) => node.isConnected && node === document.querySelector('[data-testid="chat-panel"]'));
              const inputSame = await inputHandle.evaluate((node) => node.isConnected && node === document.querySelector('[data-testid="chat-input"]'));
              const draftSame = await input.inputValue() === DRAFT;
              const focused = await inputHandle.evaluate((node) => document.activeElement === node);
              const geometry = await measure(page, "agent-draft", next, theme);
              resizeEvidence.push({ viewport: next, panelSame, inputSame, draftSame, focused, geometry });
              if (!panelSame || !inputSame || !draftSame || !focused || geometry.reasons.length) {
                failures.push({ stage, viewport: next, reasons: [
                  ...(!panelSame ? ["agent:panel-replaced"] : []), ...(!inputSame ? ["agent:input-replaced"] : []),
                  ...(!draftSame ? ["agent:draft-changed"] : []), ...(!focused ? ["agent:focus-lost"] : []), ...geometry.reasons
                ] });
              }
            }
          } finally {
            await page.setViewportSize(size);
            await waitExactViewport(page, size);
          }

          stage = "agent-turn-options";
          const optionsLauncher = panel.getByTestId("agent-turn-options");
          const optionsHandle = await optionsLauncher.elementHandle();
          if (!optionsHandle) throw new CaptureRefusal("turn-options:launcher-missing");
          try {
            await clickPinned(optionsLauncher, "turn-options-launcher");
            const options = page.getByRole("dialog", { name: "Turn options", exact: true });
            await options.waitFor({ state: "visible" });
            try { await focusInside(page, options); } catch { failures.push({ stage, reasons: ["modal:focus-timeout"] }); }
            await shot("agent-turn-options");
            stage = "turn-options-close";
            await clickPinned(options.getByTestId("agent-options-done"), "turn-options-done");
            await options.waitFor({ state: "hidden" });
            await sameFocus(page, optionsHandle);
            if (await input.inputValue() !== DRAFT) throw new CaptureRefusal("agent:options-discarded-draft");
          } finally {
            await optionsHandle.dispose();
          }

          stage = "clear-unsent-draft";
          await clickPinned(input, "agent-input");
          await sameFocus(page, inputHandle);
          await page.keyboard.press("Control+A");
          await page.keyboard.press("Backspace");
          if (await input.inputValue() !== "" || !(await panel.getByTestId("chat-send").isDisabled()) ||
              await panel.locator('[data-slot="message"]').count() !== 0) {
            throw new CaptureRefusal("agent:draft-not-cleared");
          }
        } finally {
          await panelHandle.dispose();
          await inputHandle.dispose();
        }
        stage = "agent-close";
        await clickPinned(panel.getByRole("button", { name: "Close the writing agent", exact: true }), "agent-close");
        await panel.waitFor({ state: "hidden" });
        await sameFocus(page, agentHandle);
        assert(await page.locator('[role="dialog"][data-state="open"]').count() === 0 &&
          await page.evaluate(() => document.body.style.pointerEvents !== "none"), "Agent left modal interaction trap");
      } finally {
        await agentHandle.dispose();
      }

      stage = "saved-readback";
      const after = await readSyntheticBook(page, fixture);
      if (after.projection !== before.projection || after.chapterHash !== before.chapterHash || after.version !== before.version) {
        throw new CaptureRefusal("synthetic-saved-book-changed");
      }
      saved = { unchanged: true, chapterHash: after.chapterHash, version: after.version };
    } catch (error) {
      if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
      failures.push({ stage, reasons: [error instanceof CaptureRefusal ? error.message : "browser-action-failed"] });
    }
  } finally {
    await context.close();
  }
  if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
  const missing = VIEWS.filter((view) => !shots.some((item) => item.view === view));
  return { shots, resizeEvidence, failures, missing, saved, observedBuild };
}

async function main() {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--capture-only"])) throw new Error("explicit --capture-only required");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  if (!/^[a-f0-9]{40}$/.test(commit) || !clean() || (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit)) {
    throw new Error("responsive capture requires exact clean selected commit");
  }
  const build = await captureBuild();
  await mkdir(OUTPUT, { mode: 0o700 });
  if (await realpath(OUTPUT) !== OUTPUT) throw new Error("unexpected responsive capture output");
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
        const result = await walk(browser, server.address().port, size, theme, commit);
        scenarios.push({ size, theme, missing: result.missing, failures: result.failures,
          resizeEvidence: result.resizeEvidence, saved: result.saved, observedBuild: result.observedBuild });
        for (const { view, evidence, png } of result.shots) {
          const name = `${theme}-${size.width}x${size.height}-${view}.png`;
          assert(VIEWS.includes(view) && png.length >= 33 && png.length <= 8 * 1024 * 1024 &&
            png.length <= 256 * 1024 * 1024 - total &&
            png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
            png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR" &&
            png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, "invalid responsive capture PNG");
          total += png.length;
          await writeFile(join(OUTPUT, name), png, { flag: "wx", mode: 0o600 });
          captures.push({ name, view, theme, viewport: size, bytes: png.length, sha256: sha256(png), evidence });
        }
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  assert((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source/build changed during responsive capture");
  const names = captures.map((item) => item.name).sort();
  assert(names.length <= expected && new Set(names).size === names.length &&
    JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify(names), "unexpected responsive capture set");
  for (const item of captures) {
    const file = join(OUTPUT, item.name);
    const info = await lstat(file, { bigint: true });
    assert(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(item.bytes) &&
      sha256(await readCaptureFile(file, info, item.bytes)) === item.sha256, "responsive capture bytes changed");
  }
  const qualified = names.length === expected && scenarios.length === SIZES.length * THEMES.length &&
    scenarios.every((scenario) => !scenario.missing.length && !scenario.failures.length && scenario.saved?.unchanged === true &&
      scenario.resizeEvidence.length === 2 && scenario.observedBuild?.commit === commit &&
      scenario.observedBuild.target === "web" && scenario.observedBuild.platform === "web");
  const receipt = {
    commit, tree, lockSha256: sha256(await readFile(join(root, "bun.lock"))),
    artifact: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Synthetic web Chromium CSS viewports; measured default safe-area environment only; not native",
    expected, actual: names.length, status: qualified ? "passed" : "failed",
    note: "Unmasked images include genuine geometry failures where safe. Missing dependent views are not passed. The unsent synthetic draft is never sent.",
    captures, scenarios,
    notRun: ["Physical keyboard, native safe-area/VoiceOver and enlarged text", "Nonempty stored Agent transcript (browser threads unavailable)", "Actual provider, paid agent turn, microphone or voice",
      "Dirty Back, chapter actions, export publication, nested Settings and actual New book (separate lanes)"]
  };
  await writeFile(join(OUTPUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  assert(JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify([...names, "receipt.json"].sort()), "unexpected responsive capture output");
  console.log(`[responsive-visual] ${receipt.status}: ${names.length}/${expected} verified synthetic PNGs for ${commit}`);
  if (!qualified) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[responsive-visual]", error instanceof CaptureRefusal ? error.message : "capture aborted before a verified receipt");
  process.exitCode = 1;
});
