#!/usr/bin/env node
/** Capture-only populated synthetic conversation renderer audit; not live Agent or native proof. */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { chromium } from "playwright";

const root = resolve(new URL("..", import.meta.url).pathname);
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "populated-agent-capture-output");
import { SEED, installPopulatedAgentPort } from "./fixtures/populated-agent-port.mjs";
const SIZES = [{ width: 320, height: 568 }, { width: 393, height: 852 },
  { width: 744, height: 1133 }, { width: 1440, height: 900 },
  { width: 568, height: 320 }, { width: 1000, height: 400 }];
const THEMES = ["light", "dark"];
const VIEWS = ["saved-newest", "long-mixed", "streaming", "approval", "error-draft"];
const TITLE = "Synthetic Populated Agent Check";
const CHAPTER = "Synthetic lantern";
const FIRST = "The synthetic lantern shone in the harbor.";
const BODY = FIRST + "\n";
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


async function readNoConnections(page) {
  return page.evaluate(async () => {
    const result = await window.studio.connections.list();
    return result.ok && result.data.length === 0;
  });
}

async function proveRefusal(page, fixture) {
  return page.evaluate(async ({ bookId, refusal, threadId }) => {
    if (window.studio.platform !== "web" || window.populatedAgentProbe) return false;
    const list = await window.studio.agent.threads.list(bookId);
    const read = await window.studio.agent.threads.read(bookId, threadId);
    return [list, read].every((result) => !result.ok && result.error.code === "invalid" && result.error.message === refusal);
  }, { bookId: fixture.bookId, refusal: BROWSER_REFUSAL, threadId: SEED.thread });
}

async function openAgent(page, size) {
  const cards = page.getByTestId("book-card");
  const card = cards.filter({ has: page.getByRole("heading", { name: TITLE, exact: true }) });
  await card.waitFor({ state: "visible" });
  assert(await cards.count() === 1 && await card.count() === 1 &&
    await page.getByTestId("book-issue-card").count() === 0, "synthetic-book-card-differs");
  await card.click();
  await page.getByTestId("workspace-view").waitFor();
  await page.getByRole("heading", { name: TITLE, exact: true }).waitFor();
  const editor = page.getByTestId("manuscript-text");
  await editor.locator(".cm-line").filter({ hasText: FIRST }).first().waitFor({ state: "attached" });
  await page.evaluate(async () => { await document.fonts.ready; });
  await clickPinned(page.getByTestId(size.width >= 700 ? "toggle-chat" : "mobile-agent"), "agent-launcher");
  const panel = page.getByTestId("chat-panel");
  await panel.waitFor({ state: "visible" });
  return panel;
}

async function inspect(page, view, size, theme, targetRole = null) {
  return page.evaluate(({ view, size, theme, targetRole }) => {
    const panel = document.querySelector('[data-testid="chat-panel"]');
    const viewport = panel?.querySelector('[data-slot="message-scroller-viewport"]');
    const composer = panel?.querySelector(".chat-sheet-composer");
    const input = panel?.querySelector('[data-testid="chat-input"]');
    const header = panel?.querySelector("header");
    const reasons = [];
    const rect = (node) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height),
        scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
        scrollHeight: node.scrollHeight, clientHeight: node.clientHeight };
    };
    const p = rect(panel), v = rect(viewport), c = rect(composer), i = rect(input), h = rect(header);
    const visible = (node, boundary) => {
      if (!node || !boundary) return false;
      const a = node.getBoundingClientRect(), b = boundary.getBoundingClientRect();
      return a.width > 0 && a.height > 0 && a.right > b.left && a.left < b.right &&
        a.bottom > b.top && a.top < b.bottom;
    };
    const fullyVisible = (node, boundary) => {
      if (!node || !boundary) return false;
      const a = node.getBoundingClientRect(), b = boundary.getBoundingClientRect();
      return a.width > 0 && a.height > 0 && a.left >= Math.max(0, b.left) - 1 &&
        a.right <= Math.min(innerWidth, b.right) + 1 && a.top >= Math.max(0, b.top) - 1 &&
        a.bottom <= Math.min(innerHeight, b.bottom) + 1;
    };
    const hit = (node) => {
      const a = node?.getBoundingClientRect();
      if (!a) return false;
      const target = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
      return !!target && node.contains(target);
    };
    if (innerWidth !== size.width || innerHeight !== size.height) reasons.push("viewport-mismatch");
    if (document.documentElement.dataset.theme !== theme) reasons.push("theme-mismatch");
    if (!p || !v || !c || !i || !h) reasons.push("chat-structure-missing");
    if (p && v && c && h) {
      if (!fullyVisible(panel, document.documentElement) || !fullyVisible(composer, panel)) reasons.push("panel-or-composer-clipped");
      if (v.h <= 0 || v.y < h.y + h.h - 1 || v.y + v.h > c.y + 1) reasons.push("transcript-overlap");
      if (v.h < p.h * (size.height <= 400 ? 0.25 : 0.48)) reasons.push("transcript-share-low");
      if (v.scrollWidth > v.clientWidth + 1 || p.scrollWidth > p.clientWidth + 1) reasons.push("horizontal-overflow");
      if (document.documentElement.scrollWidth > innerWidth + 1) reasons.push("page-horizontal-overflow");
    }
    const measureBubble = (node) => {
        const b = rect(node);
        const content = node.querySelector('[data-slot="bubble-content"]');
        const x = rect(content);
        const row = node.closest('[data-slot="message"]');
        const r = rect(row);
        const paragraph = content?.querySelector("p.whitespace-pre-wrap");
        const textBox = rect(paragraph);
        const variant = node.getAttribute("data-variant");
        const aligned = r && b && (variant === "author" ? Math.abs(r.x + r.w - b.x - b.w) <= 2 : Math.abs(r.x - b.x) <= 2);
        if (!aligned) reasons.push("bubble-alignment");
        if (!x || x.scrollWidth > x.clientWidth + 1 || (textBox && textBox.scrollWidth > textBox.clientWidth + 1)) reasons.push("bubble-text-overflow");
        if (b && v && (b.x < v.x - 1 || b.x + b.w > v.x + v.w + 1)) reasons.push("bubble-horizontal-clip");
        return { role: variant === "author" ? "human" : "assistant", box: b, content: x, textBox,
          aligned: Boolean(aligned), widthShare: r && b && r.w ? Math.round(1000 * b.w / r.w) / 1000 : null };
      };
    const bubbles = [...(panel?.querySelectorAll('[data-slot="bubble"]') ?? [])]
      .filter((node) => visible(node, viewport)).map(measureBubble);
    if (!bubbles.length) reasons.push("no-visible-bubbles");
    let intended = null;
    if (targetRole !== null) {
      // Only the two fixed seeded identities qualify. Never substitute another visible message.
      const id = targetRole === "human" ? "msg_visualqa02" : targetRole === "assistant" ? "msg_visualqa03" : null;
      const items = id ? panel?.querySelectorAll('[data-slot="message-scroller-item"][data-message-id="' + id + '"]') : null;
      const intendedBubbles = items?.length === 1 ? items[0].querySelectorAll('[data-slot="bubble"]') : null;
      if (intendedBubbles?.length !== 1) throw new Error("fixed long fixture bubble missing");
      const node = intendedBubbles[0], measured = measureBubble(node);
      if (measured.role !== targetRole || !measured.textBox) throw new Error("fixed long fixture bubble identity differs");
      const intersects = visible(node, viewport) && visible(node.querySelector('[data-slot="bubble-content"]'), viewport);
      if (!intersects) reasons.push("intended-long-" + targetRole + ":not-in-transcript");
      intended = { state: "long-mixed", role: targetRole, intersects, ...measured };
    }
    const pointer = matchMedia("(pointer: fine)").matches ? "fine" : matchMedia("(pointer: coarse)").matches ? "coarse" : "unknown";
    // Both short landscapes, including 1000×400, are measured against the same touch target.
    // Only a large, non-short, measured fine-pointer desktop view may use denser controls.
    const touchRequired = size.width < 1000 || size.height <= 400 || pointer !== "fine";
    const actionIds = ["agent-mode", "agent-turn-options", view === "streaming" || view === "approval" ? "chat-stop" : "chat-send"];
    if (view === "approval") actionIds.push("agent-approve", "agent-deny");
    const actions = actionIds.map((id) => {
      const node = panel?.querySelector('[data-testid="' + id + '"]');
      const box = rect(node);
      const inTranscript = id === "agent-approve" || id === "agent-deny";
      const reachable = fullyVisible(node, inTranscript ? viewport : panel) && hit(node);
      if (!reachable) reasons.push(id + ":clipped-or-obstructed");
      if (!box || (touchRequired && (box.w < 43.5 || box.h < 43.5))) reasons.push(id + ":touch-target");
      return { id, box, reachable, disabled: node?.matches(":disabled") === true };
    });
    if (!fullyVisible(input, panel) || !hit(input)) reasons.push("input-clipped-or-obstructed");
    return { panel: p, transcript: v, header: h, composer: c, input: i, bubbles, actions, intended,
      inputPolicy: { pointer, touchRequired, minimumTarget: touchRequired ? 44 : null },
      transcriptShare: p && v && p.h ? Math.round(1000 * v.h / p.h) / 1000 : null,
      scrollTop: viewport?.scrollTop ?? null,
      reasons: [...new Set(reasons)] };
  }, { view, size, theme, targetRole });
}

async function walk(browser, origin, size, theme, commit) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme,
    serviceWorkers: "block", deviceScaleFactor: 1, reducedMotion: "reduce", acceptDownloads: false });
  let refusedOutbound = false, pageError = false;
  const shots = [], failures = [];
  let stage = "admission", fixture, before, saved = null, portReceipt = null, observedBuild = null;
  let genuineRefusal = false, coldFixtureReread = false;
  try {
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin === origin && ["GET", "HEAD"].includes(request.method())) await route.continue();
      else { refusedOutbound = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { refusedOutbound = true; socket.close(); });
    const page = await context.newPage();
    context.on("page", (popup) => { if (popup !== page) { refusedOutbound = true; void popup.close().catch(() => {}); } });
    page.on("download", (download) => { refusedOutbound = true; void download.cancel().catch(() => {}); });
    page.on("pageerror", () => { pageError = true; });
    page.setDefaultTimeout(10000);
    const guard = () => {
      if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
      if (pageError) throw new CaptureRefusal("browser-page-error");
    };
    const shot = async (view, targetRole = null) => {
      guard();
      const evidence = await inspect(page, view, size, theme, targetRole);
      const png = await page.screenshot({ animations: "disabled", caret: "hide" });
      guard();
      shots.push({ view, evidence, png });
      if (evidence.reasons.length) failures.push({ stage: view, reasons: evidence.reasons });
    };
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("web-welcome").waitFor();
    observedBuild = await page.evaluate(async (expected) => {
      if (window.studio?.platform !== "web") return null;
      const info = await window.studio.app.info();
      if (!info.ok || info.data.target !== "web" || info.data.platform !== "web" || info.data.commit !== expected) return null;
      return { target: "web", platform: "web", commit: info.data.commit };
    }, commit);
    assert(observedBuild, "embedded-web-build-identity-mismatch");
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();
    fixture = await page.evaluate(async ({ title, chapterTitle, body }) => {
      if (window.studio.platform !== "web") throw new Error("not disposable browser storage");
      const empty = await window.studio.books.listWithIssues();
      if (!empty.ok || empty.data.books.length || empty.data.bookReadIssues.length) throw new Error("not empty");
      const book = await window.studio.books.create({ title });
      if (!book.ok) throw new Error("book refusal");
      const chapter = await window.studio.chapters.create(book.data.id, { title: chapterTitle, content: body });
      if (!chapter.ok || chapter.data.content !== body) throw new Error("chapter refusal");
      return { bookId: book.data.id, chapterId: chapter.data.id };
    }, { title: TITLE, chapterTitle: CHAPTER, body: BODY });
    const reload = async () => {
      await page.reload();
      await page.getByTestId("library-view").waitFor();
      assert(await proveRefusal(page, fixture), "genuine-browser-refusal-missing");
      assert(await readNoConnections(page), "nonempty-connections");
      guard();
    };
    await reload();
    before = await readSyntheticBook(page, fixture);
    stage = "genuine-refusal";
    const unmodified = await openAgent(page, size);
    const warning = unmodified.getByTestId("agent-browser-unavailable");
    await warning.waitFor({ state: "visible" });
    assert((await warning.textContent())?.trim() === BROWSER_REFUSAL &&
      await warning.getAttribute("role") === "status" &&
      await unmodified.locator('[data-slot="message"]').count() === 0, "genuine-browser-refusal-ui-differs");
    genuineRefusal = true;
    // Discard the unmodified document; the fresh document is verified refusing before injection.
    await reload();
    const install = async () => {
      await page.evaluate(installPopulatedAgentPort, { ...fixture, seed: SEED });
      const probe = await page.evaluate(async ({ bookId, threadId }) => {
        const agent = window.studio.agent;
        const foreign = await agent.threads.list("book_foreign00");
        const wrongThread = await agent.threads.read(bookId, "thread_foreign00");
        const original = await agent.threads.read(bookId, threadId);
        const unowned = await agent.undoLast(bookId);
        return !foreign.ok && !wrongThread.ok && original.ok && original.data.thread.id === threadId &&
          !unowned.ok && unowned.error.message === window.populatedAgentProbe.snapshot().refusal;
      }, { bookId: fixture.bookId, threadId: SEED.thread });
      assert(probe, "fixture-authority-probe-failed");
      return openAgent(page, size);
    };
    const panel = await install();
    const viewport = panel.locator('[data-slot="message-scroller-viewport"]');
    const input = panel.getByTestId("chat-input");
    const send = panel.getByTestId("chat-send");
    const stop = panel.getByTestId("chat-stop");
    const counts = () => page.evaluate(() => window.populatedAgentProbe.snapshot());
    const advance = (action) => page.evaluate((name) => window.populatedAgentProbe.advance(name), action);
    const waitPhase = (phase) => page.waitForFunction((expected) => window.populatedAgentProbe.snapshot().phase === expected, phase);
    const focusText = async (text, role) => {
      const id = role === "human" ? "msg_visualqa02" : "msg_visualqa03";
      const owningItem = panel.locator('[data-slot="message-scroller-item"][data-message-id="' + id + '"]');
      const item = owningItem.getByText(text, { exact: true });
      await item.waitFor({ state: "attached" });
      assert(await owningItem.count() === 1 && await item.count() === 1, "fixed-long-item-identity-differs");
      await item.evaluate((node) => node.scrollIntoView({ block: "start" }));
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return item;
    };
    const goEnd = async () => {
      const button = panel.locator('[data-slot="message-scroller-button"]');
      if (await button.getAttribute("data-active") === "true") await button.click();
      await page.waitForFunction(() => {
        const v = document.querySelector('[data-testid="chat-panel"] [data-slot="message-scroller-viewport"]');
        return v && v.scrollHeight - v.clientHeight - v.scrollTop <= 8;
      });
    };
    stage = "saved-newest";
    await panel.getByText(SEED.newestAssistant, { exact: true }).waitFor();
    assert(await panel.locator('[data-slot="message"]').count() === 6 &&
      await panel.getByTestId("agent-browser-unavailable").count() === 0, "fixture-transcript-differs");
    await goEnd();
    await shot("saved-newest");
    stage = "long-mixed";
    await focusText(SEED.longUser, "human");
    assert(await panel.getByText(SEED.longAssistant, { exact: true }).count() === 1, "long-answer-missing");
    // Measure each exact long owning bubble independently, then capture the assistant state.
    const humanGeometry = await inspect(page, "long-mixed", size, theme, "human");
    await focusText(SEED.longAssistant, "assistant");
    await shot("long-mixed", "assistant");
    shots.at(-1).evidence.humanGeometry = humanGeometry;
    if (humanGeometry.reasons.length) failures.push({ stage: "long-author", reasons: humanGeometry.reasons });
    const up = await viewport.evaluate((node) => node.scrollTop);
    assert(up < await viewport.evaluate((node) => node.scrollHeight - node.clientHeight), "reread-did-not-scroll");
    await goEnd();
    stage = "streaming";
    await input.fill(SEED.streamPrompt);
    await clickPinned(send, "send-stream");
    await waitPhase("started-1");
    await stop.waitFor({ state: "visible" });
    // The start acknowledgement is handled before the synthetic event; no timing sleep or provider.
    await advance("stream");
    await panel.getByText(SEED.streamText, { exact: true }).waitFor({ state: "visible" });
    await goEnd();
    await shot("streaming");
    await clickPinned(stop, "stop-stream");
    await waitPhase("stop-requested");
    await advance("stopped");
    await panel.getByText("Stopped · 0 chapters changed", { exact: true }).waitFor();
    await send.waitFor();
    stage = "approval";
    await panel.getByTestId("agent-mode").selectOption("edit");
    await input.fill(SEED.approvalPrompt);
    await clickPinned(send, "send-edit");
    await waitPhase("started-2");
    await stop.waitFor();
    await advance("approval");
    const approval = panel.getByTestId("agent-approval");
    await approval.waitFor();
    const deny = panel.getByTestId("agent-deny");
    await deny.scrollIntoViewIfNeeded();
    assert(await approval.getByText("Replace a chapter's text?", { exact: true }).count() === 1 &&
      (await approval.textContent()).includes(CHAPTER) &&
      (await approval.textContent()).includes("The agent will wait for your answer before changing anything."), "approval-target-differs");
    await shot("approval");
    await deny.focus();
    await clickPinned(deny, "deny-approval");
    await waitPhase("denied");
    await approval.getByText("Denied", { exact: true }).waitFor();
    assert(await approval.evaluate((node) => document.activeElement === node), "approval-focus-lost");
    await advance("denied");
    await send.waitFor();
    stage = "error-draft";
    await input.fill(SEED.errorPrompt);
    await clickPinned(send, "send-error");
    await waitPhase("started-3");
    await stop.waitFor();
    await advance("error");
    await panel.getByText(SEED.errorText, { exact: true }).waitFor();
    await panel.getByTestId("agent-offline-note").waitFor();
    await input.fill(SEED.draft);
    await goEnd();
    await shot("error-draft");
    assert(await input.inputValue() === SEED.draft, "unsent-draft-changed");
    stage = "receipt";
    portReceipt = await counts();
    assert(portReceipt.phase === "error" && portReceipt.originalRetained && portReceipt.calls.start === 3 &&
      portReceipt.calls.stop === 1 && portReceipt.calls.approve === 1 && portReceipt.calls.refused === 2 &&
      portReceipt.calls.list >= 1 && portReceipt.calls.read >= 2 &&
      JSON.stringify(portReceipt.events) === JSON.stringify(["text", "stopping", "stopped", "approval", "stopped", "error"]),
      "fixture-call-receipt-differs");
    const after = await readSyntheticBook(page, fixture);
    assert(after.projection === before.projection && after.chapterHash === before.chapterHash && after.version === before.version,
      "synthetic-saved-book-changed");
    await reload();
    const cold = await readSyntheticBook(page, fixture);
    assert(cold.projection === before.projection && cold.chapterHash === before.chapterHash && cold.version === before.version,
      "cold-saved-book-changed");
    const coldPanel = await install();
    await coldPanel.getByText(SEED.newestAssistant, { exact: true }).waitFor();
    const coldPort = await counts();
    coldFixtureReread = coldPort.threadId === portReceipt.threadId && coldPort.bookId === portReceipt.bookId &&
      coldPort.storedFixtureMessages === 6 && coldPort.calls.start === 0 &&
      await coldPanel.locator('[data-slot="message"]').count() === 6;
    assert(coldFixtureReread, "cold-fixture-thread-differs");
    guard();
    saved = { unchanged: true, coldReadback: true, chapterHash: cold.chapterHash, version: cold.version,
      bookId: fixture.bookId, chapterId: fixture.chapterId };
  } catch (error) {
    if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
    if (pageError) throw new CaptureRefusal("browser-page-error");
    // No partial capture receipt on an interrupted action or missing authority. Only a
    // full, independently checked scenario may return geometry failures to the caller.
    throw new CaptureRefusal(stage + ":" + (error instanceof CaptureRefusal ? error.message : "browser-action-failed"));
  } finally {
    await context.close();
  }
  if (refusedOutbound) throw new CaptureRefusal("outbound-refused");
  if (pageError) throw new CaptureRefusal("browser-page-error");
  assert(shots.length === VIEWS.length && VIEWS.every((view) => shots.filter((shot) => shot.view === view).length === 1) &&
    saved?.unchanged && saved.coldReadback && genuineRefusal && coldFixtureReread && portReceipt &&
    observedBuild?.commit === commit && observedBuild.target === "web" && observedBuild.platform === "web", "incomplete-scenario-custody");
  return { shots, failures, saved, genuineRefusal, coldFixtureReread, portReceipt, observedBuild };
}

async function main() {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--capture-only"])) throw new Error("explicit --capture-only required");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  assert(/^[a-f0-9]{40}$/.test(commit) && clean() &&
    (!process.env.GITHUB_SHA || process.env.GITHUB_SHA === commit), "exact-clean-commit-required");
  const paths = ["scripts/populated-agent-capture.mjs", "scripts/fixtures/populated-agent-port.mjs"];
  const sourceIdentity = async () => Promise.all(paths.map(async (path) => {
    const file = join(root, path), info = await lstat(file, { bigint: true });
    assert(info.isFile() && !info.isSymbolicLink() && await realpath(file) === file, "unexpected-fixture-source");
    const bytes = await readCaptureFile(file, info, 128 * 1024);
    const blob = git("rev-parse", "HEAD:" + path);
    assert(createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex") === blob,
      "fixture-source-identity-mismatch");
    return { path, blob, bytes: bytes.length, sha256: sha256(bytes) };
  }));
  const sources = await sourceIdentity();
  const build = await captureBuild();
  await mkdir(OUTPUT, { mode: 0o700 });
  assert(await realpath(OUTPUT) === OUTPUT, "unexpected-output-path");
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const origin = "http://127.0.0.1:" + server.address().port;
  let browser, browserVersion;
  const captures = [], scenarios = [];
  const expected = SIZES.length * THEMES.length * VIEWS.length;
  let total = 0;
  try {
    browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const size of SIZES) {
      for (const theme of THEMES) {
        const result = await walk(browser, origin, size, theme, commit);
        scenarios.push({ size, theme, failures: result.failures, saved: result.saved,
          genuineRefusal: result.genuineRefusal, coldFixtureReread: result.coldFixtureReread,
          portReceipt: result.portReceipt, observedBuild: result.observedBuild,
          missing: VIEWS.filter((view) => !result.shots.some((shot) => shot.view === view)) });
        for (const { view, evidence, png } of result.shots) {
          const name = theme + "-" + size.width + "x" + size.height + "-" + view + ".png";
          assert(VIEWS.includes(view) && png.length >= 33 && png.length <= 8 * 1024 * 1024 &&
            png.length <= 256 * 1024 * 1024 - total &&
            png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
            png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR" &&
            png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, "invalid-populated-agent-png");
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
    git("rev-parse", "HEAD^{tree}") === tree && clean() &&
    JSON.stringify(await sourceIdentity()) === JSON.stringify(sources), "source-or-build-changed");
  const names = captures.map((item) => item.name).sort();
  const expectedNames = SIZES.flatMap((size) => THEMES.flatMap((theme) => VIEWS.map((view) =>
    theme + "-" + size.width + "x" + size.height + "-" + view + ".png"))).sort();
  assert(names.length === expected && JSON.stringify(names) === JSON.stringify(expectedNames) &&
    new Set(names).size === names.length && JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify(names),
    "incomplete-or-unexpected-capture-set");
  for (const item of captures) {
    const file = join(OUTPUT, item.name), info = await lstat(file, { bigint: true });
    assert(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(item.bytes) &&
      sha256(await readCaptureFile(file, info, item.bytes)) === item.sha256, "capture-bytes-changed");
  }
  assert(scenarios.length === SIZES.length * THEMES.length && SIZES.every((size) => THEMES.every((theme) =>
    scenarios.filter((scenario) => scenario.size.width === size.width && scenario.size.height === size.height &&
      scenario.theme === theme).length === 1)) &&
    scenarios.every((scenario) => !scenario.missing.length && scenario.saved?.unchanged && scenario.saved.coldReadback &&
      scenario.genuineRefusal && scenario.coldFixtureReread && scenario.portReceipt && scenario.observedBuild?.commit === commit &&
      scenario.observedBuild.target === "web" && scenario.observedBuild.platform === "web"), "incomplete-context-custody");
  const qualified = scenarios.every((scenario) => !scenario.failures.length);
  const receipt = {
    commit, tree, sources, lockSha256: sha256(await readFile(join(root, "bun.lock"))),
    artifact: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Actual shipping web renderer, disposable deterministic synthetic Agent port; CSS viewports",
    expected, actual: names.length, status: qualified ? "passed" : "failed",
    note: "Unmasked actual screenshots; geometry failures retained. Cold fixture reread is not durable conversation storage. No provider, keys, native shell, microphone or approved destructive action.",
    network: "Loopback immutable asset GET/HEAD only; foreign requests, sockets, popup and download abort without receipt; service workers blocked.",
    captures, scenarios,
    notRun: ["Actual desktop/mobile Agent execution or durable conversation persistence",
      "Physical keyboard, native safe-area, VoiceOver, enlarged text, live provider spend or real author content"]
  };
  await writeFile(join(OUTPUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  assert(JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify([...names, "receipt.json"].sort()), "unexpected-output");
  console.log("[populated-agent-visual] " + receipt.status + ": " + names.length + "/" + expected + " synthetic PNGs for " + commit);
  if (!qualified) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[populated-agent-visual]", error instanceof CaptureRefusal ? error.message : "capture aborted before a verified receipt");
  process.exitCode = 1;
});
