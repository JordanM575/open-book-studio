#!/usr/bin/env node
/**
 * JMC-242 supplemental populated Library card capture + checked ordinary navigation.
 * After an exact clean web build: node scripts/library-populated-capture.mjs --synthetic-only
 * Uses the strict visual-check.mjs synthetic title/description/prose fixture family.
 * No existing baseline, real library, provider, or native/device qualification.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const HARNESS_PATH = "scripts/library-populated-capture.mjs";
const HARNESS = resolve(root, HARNESS_PATH);
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "library-populated-capture-output");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const SIZES = [{ width: 320, height: 568 }, { width: 393, height: 852 }, { width: 744, height: 1133 }, { width: 1440, height: 900 }];
const THEMES = ["light", "dark"];
const DESCRIPTION = "A fictional crossing, two sisters, one letter.";
const FIRST = { title: "One", content: "Visual check prose.\n" };
const SECOND = { title: "Two", content: "Synthetic chapter prose.\n" };
const THIRD = { title: "Three", content: "Synthetic chapter prose.\n" };
const FIXTURES = [
  { title: "Visual Check — The Last Ferry — A fictional crossing, two sisters, one letter", description: DESCRIPTION, chapters: [FIRST, SECOND, THIRD] },
  { title: "Visual Check — Two — A fictional crossing, two sisters, one letter at the ferry", description: DESCRIPTION, chapters: [SECOND, THIRD] },
  { title: "Visual Check — Three — A fictional crossing, two sisters, one letter at the ferry", description: DESCRIPTION, chapters: [THIRD] }
];
const VIEWS = ["library-empty", "new-book-form", "new-book-action", "library-populated",
  "card-1", "workspace-1", "card-2", "workspace-2", "card-3", "workspace-3", "library-cold"];

class Refusal extends Error {}
function check(value, reason) { if (!value) throw new Refusal(reason); }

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

// The invoked program must be the tracked harness at the selected HEAD, not a loose copy.
async function captureHarnessIdentity() {
  check(fileURLToPath(import.meta.url) === HARNESS && await realpath(HARNESS) === HARNESS, "tracked-harness-path");
  const info = await lstat(HARNESS, { bigint: true });
  const bytes = await readCaptureFile(HARNESS, info, 256 * 1024);
  const gitBlob = git("rev-parse", "HEAD:" + HARNESS_PATH);
  const actualBlob = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  check(/^[a-f0-9]{40}$/.test(gitBlob) && gitBlob === actualBlob, "tracked-harness-bytes");
  return { path: HARNESS_PATH, bytes: bytes.length, sha256: sha256(bytes), gitBlob };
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

async function buildIdentity(page, commit, theme) {
  const result = await page.evaluate(async (expected) => {
    if (window.studio?.platform !== "web") return false;
    const info = await window.studio.app.info();
    return info.ok && info.data.target === "web" && info.data.platform === "web" && info.data.commit === expected;
  }, commit);
  check(result, "embedded-build");
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
}

async function listBooks(page) {
  return page.evaluate(async () => {
    if (window.studio?.platform !== "web") throw new Error("not synthetic browser");
    const result = await window.studio.books.listWithIssues();
    if (!result.ok || result.data.bookReadIssues.length) throw new Error("library read refused");
    return result.data.books;
  });
}

async function authoritative(page) {
  return page.evaluate(async () => {
    if (window.studio?.platform !== "web") throw new Error("not synthetic browser");
    const listing = await window.studio.books.listWithIssues();
    const connections = await window.studio.connections.list();
    if (!listing.ok || listing.data.bookReadIssues.length || !connections.ok || connections.data.length) {
      throw new Error("synthetic library read refused");
    }
    const records = [];
    for (const summary of [...listing.data.books].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
      const detail = await window.studio.books.open(summary.id);
      const conflicts = await window.studio.conflicts.list(summary.id);
      if (!detail.ok || detail.data.chapterReadIssues.length || !conflicts.ok || conflicts.data.length ||
          detail.data.book.id !== summary.id || detail.data.book.title !== summary.title ||
          detail.data.chapters.length !== summary.chapterCount) throw new Error("synthetic book read refused");
      records.push({ summary, detail: detail.data });
    }
    return records;
  });
}

function matchRecord(records, id) {
  const record = records.find((entry) => entry.summary.id === id);
  check(record, "book-record-not-found");
  return record;
}

const namedButton = (scope, name) => scope.getByRole("button", { name, exact: true });
const cardFor = (page, title) => page.getByTestId("book-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

async function keyboardTarget(page, locator) {
  await locator.waitFor({ state: "visible" });
  for (let attempt = 0; attempt < 48; attempt++) {
    if (await locator.evaluate((element) => document.activeElement === element)) return;
    await page.keyboard.press("Tab");
  }
  check(await locator.evaluate((element) => document.activeElement === element), "keyboard-target");
}

async function keyActivate(page, locator) {
  await keyboardTarget(page, locator);
  await page.keyboard.press("Enter");
}

async function openForm(page, fixture) {
  const launcher = page.locator('button[aria-label="New book"]');
  check(await launcher.count() === 1, "new-book-launcher");
  await keyActivate(page, launcher);
  const dialog = page.getByRole("dialog", { name: "New book", exact: true });
  await dialog.waitFor({ state: "visible" });
  const name = dialog.getByLabel("Title", { exact: true });
  const about = dialog.getByRole("textbox", { name: "What is it about? Optional", exact: true });
  const create = namedButton(dialog, "Create book");
  check(await name.inputValue() === "" && await about.inputValue() === "" && await create.isDisabled(), "fresh-new-book-form");
  await name.fill(fixture.title);
  await about.fill(fixture.description);
  check(await name.inputValue() === fixture.title && await about.inputValue() === fixture.description && await create.isEnabled(), "complete-new-book-form");
  return { launcher, dialog, create };
}

async function seedChapters(page, id, chapters) {
  return page.evaluate(async ({ bookId, chapters }) => {
    const ids = [];
    if (window.studio?.platform !== "web") throw new Error("not synthetic browser");
    for (const chapter of chapters) {
      const result = await window.studio.chapters.create(bookId, chapter);
      if (!result.ok) throw new Error("synthetic chapter seed refused");
      ids.push(result.data.id);
    }
    return ids;
  }, { bookId: id, chapters });
}

async function backToLibrary(page) {
  const back = namedButton(page.getByTestId("workspace-view"), "Back to library");
  await keyActivate(page, back);
  await page.getByTestId("library-view").waitFor({ state: "visible" });
  await page.getByTestId("workspace-view").waitFor({ state: "hidden" });
}

async function verifyEmptyAction(page) {
  const action = page.locator("main > section.thin-scroll").getByRole("button", { name: "Add chapter", exact: true });
  await action.waitFor({ state: "visible" });
  const reachable = await action.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
      box.right <= innerWidth && box.bottom <= innerHeight && !!hit && node.contains(hit);
  });
  check(reachable, "empty-workspace-action");
}

async function cardEvidence(card, expected) {
  return card.evaluate((element, expected) => {
    const main = element.closest("main");
    const title = element.querySelector("h2");
    const metadata = element.querySelectorAll("p")[1];
    const manage = element.parentElement?.querySelector('[data-testid="book-actions"]');
    const viewport = { width: innerWidth, height: innerHeight };
    if (!main || !title || !metadata || !manage) return { shape: false, viewport };
    const rect = (node) => {
      const r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const bounds = main.getBoundingClientRect();
    const inside = (r) => r.width > 0 && r.height > 0 &&
      r.left >= Math.max(bounds.left, 0) - 1 && r.top >= Math.max(bounds.top, 0) - 1 &&
      r.right <= Math.min(bounds.right, innerWidth) + 1 && r.bottom <= Math.min(bounds.bottom, innerHeight) + 1;
    const centerHit = (node, r = node.getBoundingClientRect()) =>
      node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    const contentGeometry = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = node.getBoundingClientRect();
      const fragments = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      const visible = fragments.filter((r) => inside(r) && r.left >= box.left - 1 && r.top >= box.top - 1 &&
        r.right <= box.right + 1 && r.bottom <= box.bottom + 1 && centerHit(node, r)).length;
      const clipped = node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1;
      return { fragments: fragments.length, visible, clipped, fullyVisible: fragments.length > 0 && visible === fragments.length && !clipped };
    };
    const titleGeometry = contentGeometry(title);
    const metadataGeometry = contentGeometry(metadata);
    const stage = metadata.lastElementChild;
    const metaText = (metadata.textContent ?? "").replace(/\s+/g, " ").trim();
    const expectedText = expected.chapterCount + (expected.chapterCount === 1 ? " chapter" : " chapters");
    const numbersMatch = metaText.includes(expectedText) && metaText.includes(expected.words);
    const stageVisible = !!stage && stage.getClientRects().length > 0 && getComputedStyle(stage).display !== "none";
    const trailing = stage?.previousElementSibling;
    const target = manage.getBoundingClientRect();
    const cardRect = element.getBoundingClientRect();
    return {
      shape: true, viewport, card: rect(element), title: rect(title), metadata: rect(metadata), manage: rect(manage),
      titleExact: title.textContent === expected.title, numbersMatch,
      stageVisible, stageExpected: viewport.width >= 420,
      stageLabelExact: stage?.textContent === expected.stage,
      compactTrailingSeparator: !stageVisible && trailing?.textContent === "·" && trailing.getClientRects().length > 0,
      titleGeometry, metadataGeometry, focused: document.activeElement === element,
      cardReachable: inside(cardRect) && centerHit(element) && cardRect.width >= 44 && cardRect.height >= 44,
      manageReachable: inside(target) && centerHit(manage) && target.width >= (viewport.width <= 999 ? 44 : 28) &&
        target.height >= (viewport.width <= 999 ? 44 : 28),
      noHorizontalOverflow: main.scrollWidth <= main.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1
    };
  }, expected);
}

function geometryPassed(evidence) {
  return evidence.shape && evidence.titleExact && evidence.numbersMatch && evidence.stageLabelExact &&
    evidence.titleGeometry.fullyVisible && evidence.metadataGeometry.fullyVisible &&
    evidence.focused && evidence.cardReachable && evidence.manageReachable && evidence.noHorizontalOverflow &&
    evidence.stageVisible === evidence.stageExpected && !evidence.compactTrailingSeparator;
}

async function exactChapter(page, record) {
  const id = record.detail.chapters[0]?.id;
  check(typeof id === "string" && /^ch_[A-Za-z0-9-]{6,128}$/.test(id), "chapter-id");
  const workspace = page.getByTestId("workspace-view");
  await workspace.waitFor({ state: "visible" });
  await page.getByRole("heading", { name: record.summary.title, exact: true }).waitFor({ state: "visible" });
  const toggle = page.getByTestId("mobile-chapters");
  const compact = await toggle.count() === 1 && await toggle.isVisible();
  const drawer = workspace.getByRole("dialog", { name: "Chapters", exact: true });
  if (compact && !(await drawer.isVisible())) await keyActivate(page, toggle);
  if (compact) await drawer.waitFor({ state: "visible" });
  const row = page.locator('[data-testid="chapter-row"][data-chapter-id="' + id + '"]:visible');
  await row.waitFor({ state: "visible" });
  check(await row.count() === 1 && await row.getAttribute("data-chapter-id") === id, "exact-chapter-row");
  await keyActivate(page, row);
  if (compact) {
    // Checked ordinary selection closes the chooser. Reopen to inspect the exact selected row.
    await drawer.waitFor({ state: "hidden" });
    await keyActivate(page, toggle);
    await drawer.waitFor({ state: "visible" });
    await row.waitFor({ state: "visible" });
  }
  await page.waitForFunction((id) => [...document.querySelectorAll('[data-testid="chapter-row"][aria-current="page"]')]
    .some((element) => element.getClientRects().length > 0 && element.getAttribute("data-chapter-id") === id), id);
  check(await row.count() === 1 && await row.getAttribute("aria-current") === "page", "exact-selected-chapter");
  if (compact) {
    // The dialog also contains a non-tab-stop backdrop labelled Close chapters.
    // Activate only its visible rail header button, never the backdrop.
    const close = namedButton(drawer.getByTestId("chapter-rail"), "Close chapters");
    check(await close.count() === 1 && await close.isVisible(), "exact-drawer-close");
    await keyActivate(page, close);
    await drawer.waitFor({ state: "hidden" });
  }
  const manuscript = workspace.getByTestId("manuscript-text");
  await manuscript.waitFor({ state: "visible" });
  const chapter = record.detail.chapters[0];
  const title = workspace.getByRole("textbox", { name: "Chapter title", exact: true });
  await title.waitFor({ state: "visible" });
  // The writing surface is an editable CodeMirror DIV with the app's read-only
  // textarea-compatible value getter. Playwright inputValue only accepts native inputs.
  await page.waitForFunction((expected) => {
    const nodes = document.querySelectorAll('[data-testid="workspace-view"] [data-testid="manuscript-text"]');
    return nodes.length === 1 && Reflect.get(nodes[0], "value") === expected;
  }, chapter.content, { timeout: 10000 });
  check(await title.inputValue() === chapter.title &&
    await manuscript.evaluate((node) => Reflect.get(node, "value")) === chapter.content, "exact-visible-manuscript");
  const firstLine = manuscript.locator(".cm-line").first();
  await firstLine.waitFor({ state: "visible" });
  const firstLineVisible = await firstLine.evaluate((node, expected) => {
    const body = node.closest(".manuscript-body");
    if (!body || node.textContent !== expected) return false;
    const clip = body.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).some((rect) => {
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      return rect.width > 0 && rect.height > 0 && x >= Math.max(0, clip.left) &&
        x <= Math.min(innerWidth, clip.right) && y >= Math.max(0, clip.top) &&
        y <= Math.min(innerHeight, clip.bottom) && node.contains(document.elementFromPoint(x, y));
    });
  }, chapter.content.split("\n")[0]);
  check(firstLineVisible, "exact-visible-first-line");
  return { bookId: record.summary.id, chapterId: id, chapterHash: record.detail.chapters[0].hash,
    manuscriptSha256: sha256(record.detail.chapters[0].content) };
}

async function walk(browser, origin, size, theme, commit) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme, serviceWorkers: "block", deviceScaleFactor: 1, acceptDownloads: false });
  let page;
  let creatingPage = false;
  let refusedOutbound = false;
  const shots = [];
  const actions = [];
  const fixtureIds = [];
  let saved;
  try {
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin === origin && ["GET", "HEAD"].includes(request.method())) await route.continue();
      else { refusedOutbound = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { refusedOutbound = true; socket.close(); });
    context.on("page", (candidate) => {
      if (!creatingPage || page) { refusedOutbound = true; void candidate.close().catch(() => {}); }
    });
    const newPage = async () => {
      creatingPage = true;
      try { page = await context.newPage(); }
      finally { creatingPage = false; }
      page.on("download", (download) => { refusedOutbound = true; void download.cancel().catch(() => {}); });
      page.setDefaultTimeout(10000);
      await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    };
    const shot = async (view, evidence = null) => {
      check(!refusedOutbound, "outbound");
      const actual = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.theme
      }));
      check(actual.width === size.width && actual.height === size.height && actual.theme === theme, "capture-viewport-theme");
      shots.push({ view, png: await page.screenshot({ animations: "disabled", caret: "hide" }), evidence });
      check(!refusedOutbound, "outbound");
    };

    await newPage();
    await page.getByTestId("web-welcome").waitFor({ state: "visible" });
    await buildIdentity(page, commit, theme);
    await keyActivate(page, page.getByTestId("use-browser-storage"));
    await page.getByTestId("library-view").waitFor({ state: "visible" });
    check((await authoritative(page)).length === 0, "fresh-empty-library");
    await page.getByText("No books yet", { exact: true }).waitFor({ state: "visible" });
    await shot("library-empty");

    const cancelled = await openForm(page, FIXTURES[0]);
    await shot("new-book-form");
    await keyActivate(page, namedButton(cancelled.dialog, "Cancel"));
    await cancelled.dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement === document.querySelector('button[aria-label="New book"]'));
    check((await listBooks(page)).length === 0 && (await authoritative(page)).length === 0, "cancel-no-publication");

    let preceding = [];
    for (let i = 0; i < FIXTURES.length; i++) {
      const fixture = FIXTURES[i];
      const entry = await openForm(page, fixture);
      await keyActivate(page, entry.create);
      await entry.dialog.waitFor({ state: "hidden" });
      await page.getByTestId("workspace-view").waitFor({ state: "visible" });
      await page.getByRole("heading", { name: fixture.title, exact: true }).waitFor({ state: "visible" });
      const created = await authoritative(page);
      const record = created.find((item) => item.summary.title === fixture.title);
      check(created.length === i + 1 && record && /^book_[A-Za-z0-9-]{6,128}$/.test(record.summary.id) &&
        !fixtureIds.includes(record.summary.id) && record.detail.book.description === fixture.description &&
        record.detail.chapters.length === 0 &&
        isDeepStrictEqual(created.filter((item) => item.summary.id !== record.summary.id), preceding), "create-exact-empty-book");
      const bookId = record.summary.id;
      fixtureIds.push(bookId);
      await verifyEmptyAction(page);
      if (i === 0) await shot("new-book-action");
      const chapterIds = await seedChapters(page, bookId, fixture.chapters);
      check(chapterIds.length === fixture.chapters.length && new Set(chapterIds).size === chapterIds.length, "seed-distinct-chapters");
      const seeded = await authoritative(page);
      const exact = matchRecord(seeded, bookId);
      check(exact.summary.chapterCount === fixture.chapters.length && exact.summary.wordCount > 0 &&
        isDeepStrictEqual(exact.detail.chapters.map((chapter) => ({ title: chapter.title, content: chapter.content })), fixture.chapters) &&
        exact.detail.chapters.every((chapter, index) => chapter.id === chapterIds[index] &&
          /^ch_[A-Za-z0-9-]{6,128}$/.test(chapter.id) && Number.isSafeInteger(chapter.version) && chapter.version > 0 &&
          /^[a-f0-9]{64}$/.test(chapter.hash)) &&
        isDeepStrictEqual(seeded.filter((item) => item.summary.id !== bookId), preceding), "seed-exact-chapters");
      await backToLibrary(page);
      await cardFor(page, fixture.title).waitFor({ state: "visible" });
      check(isDeepStrictEqual(await authoritative(page), seeded), "back-no-mutation");
      preceding = seeded;
    }
    saved = preceding;
    check(saved.length === 3 && fixtureIds.every((id) => saved.some((entry) => entry.summary.id === id)), "three-exact-books");
    check(await page.getByTestId("book-card").count() === FIXTURES.length, "three-library-cards");
    await page.getByTestId("library-view").locator("main").evaluate((element) => { element.scrollTop = 0; });
    await shot("library-populated");

    for (let i = 0; i < FIXTURES.length; i++) {
      const record = matchRecord(saved, fixtureIds[i]);
      const ordinal = i + 1;
      const card = cardFor(page, record.summary.title);
      await keyboardTarget(page, card);
      check(await card.count() === 1, "unique-focused-card");
      const evidence = await cardEvidence(card, {
        title: record.summary.title, chapterCount: record.summary.chapterCount,
        words: record.summary.wordCount + (record.summary.wordCount === 1 ? " word" : " words"),
        stage: record.summary.stage === "drafting" ? "Drafting" : "Setting up"
      });
      check(evidence.shape && evidence.titleExact && evidence.numbersMatch && evidence.stageLabelExact && evidence.focused, "card-semantic-identity");
      evidence.passed = geometryPassed(evidence);
      await shot("card-" + ordinal, evidence);
      await page.keyboard.press("Enter");
      const opened = await exactChapter(page, record);
      await shot("workspace-" + ordinal, opened);
      check(isDeepStrictEqual(await authoritative(page), saved), "ordinary-open-no-mutation");
      await backToLibrary(page);
      await card.waitFor({ state: "visible" });
      check(isDeepStrictEqual(await authoritative(page), saved), "ordinary-back-no-mutation");
      actions.push({ ordinal, ...opened, bodyAndLibraryUnchanged: true });
    }

    // Destroy the React/bridge page and verify the same disposable persistent storage cold.
    await page.close();
    page = undefined;
    await newPage();
    await page.getByTestId("library-view").waitFor({ state: "visible" });
    await buildIdentity(page, commit, theme);
    check(isDeepStrictEqual(await authoritative(page), saved), "cold-exact-library");
    check(await page.getByTestId("book-card").count() === 3, "cold-three-cards");
    await shot("library-cold");
    const last = matchRecord(saved, fixtureIds[2]);
    await keyActivate(page, cardFor(page, last.summary.title));
    const coldOpened = await exactChapter(page, last);
    check(coldOpened.bookId === actions[2].bookId && coldOpened.chapterId === actions[2].chapterId &&
      coldOpened.chapterHash === actions[2].chapterHash && coldOpened.manuscriptSha256 === actions[2].manuscriptSha256 &&
      isDeepStrictEqual(await authoritative(page), saved), "cold-ordinary-open");
    await backToLibrary(page);
    check(isDeepStrictEqual(await authoritative(page), saved), "cold-back-no-mutation");
    check(JSON.stringify(shots.map((entry) => entry.view)) === JSON.stringify(VIEWS), "complete-context-views");
  } finally {
    await context.close();
  }
  check(!refusedOutbound, "outbound");
  return { shots, actions, librarySha256: sha256(JSON.stringify(saved)), cancellationVerified: true, coldVerified: true };
}

async function main() {
  check(JSON.stringify(process.argv.slice(2)) === JSON.stringify(["--synthetic-only"]), "explicit-synthetic-only");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  check(/^[a-f0-9]{40}$/.test(commit) && /^[a-f0-9]{40}$/.test(tree) && clean() &&
    (!process.env.GITHUB_SHA || process.env.GITHUB_SHA === commit), "clean-source");
  const harness = await captureHarnessIdentity();
  const lockSha256 = sha256(await readFile(join(root, "bun.lock")));
  const build = await captureBuild();
  await mkdir(OUTPUT, { mode: 0o700 });
  check(await realpath(OUTPUT) === OUTPUT, "capture-output");
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let browser;
  let browserVersion;
  let pngBytes = 0;
  const captures = [];
  const cases = [];
  try {
    browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const theme of THEMES) for (const size of SIZES) {
      const result = await walk(browser, "http://127.0.0.1:" + server.address().port, size, theme, commit);
      check(result.actions.length === 3 && result.cancellationVerified && result.coldVerified, "context-actions");
      cases.push({ theme, ...size, actions: result.actions, librarySha256: result.librarySha256,
        cancellationVerified: result.cancellationVerified, coldVerified: result.coldVerified });
      for (const { view, png, evidence } of result.shots) {
        const name = theme + "-" + view + "@" + size.width + ".png";
        check(png.length >= 33 && png.length <= 8 * 1024 * 1024 && png.length <= 256 * 1024 * 1024 - pngBytes &&
          png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && png.readUInt32BE(8) === 13 &&
          png.toString("ascii", 12, 16) === "IHDR" && png.readUInt32BE(16) === size.width &&
          png.readUInt32BE(20) === size.height, "capture-png");
        pngBytes += png.length;
        await writeFile(join(OUTPUT, name), png, { flag: "wx", mode: 0o600 });
        captures.push({ name, view, theme, ...size, bytes: png.length, sha256: sha256(png), evidence });
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  check((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean() &&
    sha256(await readFile(join(root, "bun.lock"))) === lockSha256 &&
    isDeepStrictEqual(await captureHarnessIdentity(), harness), "source-build-complete");
  const names = captures.map((entry) => entry.name).sort();
  const expected = SIZES.length * THEMES.length * VIEWS.length;
  check(cases.length === SIZES.length * THEMES.length && names.length === expected &&
    new Set(names).size === names.length && JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify(names),
    "complete-capture-set");
  for (const entry of captures) {
    const file = join(OUTPUT, entry.name);
    const info = await lstat(file, { bigint: true });
    check(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(entry.bytes) &&
      sha256(await readCaptureFile(file, info, entry.bytes)) === entry.sha256, "capture-integrity");
  }
  for (const theme of THEMES) for (const size of SIZES) {
    const lookup = (view) => captures.find((entry) => entry.theme === theme && entry.width === size.width && entry.view === view);
    check(lookup("library-empty").sha256 !== lookup("library-populated").sha256 &&
      lookup("new-book-form").sha256 !== lookup("new-book-action").sha256, "actual-distinct-creation-population");
  }
  const cardCaptures = captures.filter((entry) => /^card-[123]$/.test(entry.view));
  check(cardCaptures.length === 24, "complete-card-evidence");
  const geometryFailures = cardCaptures.filter((entry) => entry.evidence?.passed !== true).map((entry) => entry.name);
  const receipt = {
    status: geometryFailures.length ? "geometry-failed" : "passed", commit, tree, lockSha256, harness,
    build: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Synthetic web Chromium default text, unmasked pixels; not native or provider qualification",
    native: "NOT_RUN", enlargedText: "NOT_RUN", geometryFailures, cases, captures
  };
  await writeFile(join(OUTPUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  check(JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify([...names, "receipt.json"].sort()), "receipt-output");
  console.log("[library-populated] " + receipt.status + ": " + names.length + "/" + expected + " verified synthetic PNGs");
  if (geometryFailures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[library-populated]", error instanceof Refusal ? error.message : "synthetic capture aborted before a verified receipt");
  process.exitCode = 1;
});
