#!/usr/bin/env node
/** Supplemental Book tools action capture. Independent of the 112/136 baselines and editor capture.
 * Synthetic browser storage only. No actual provider, native export, signing, or release claim.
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
const OUTPUT = resolve(root, "book-tools-action-capture-output");
const SIZES = [{ width: 393, height: 852 }, { width: 1440, height: 900 }];
const TITLE = "Synthetic Book tools check";
const CHAPTER = "Synthetic ferry";
const BODY = "The synthetic ferry crossed the harbor.\n";
const DIRTY_LINE = "The lamps waited.";
const DIRTY_BODY = BODY + DIRTY_LINE + "\n";
const DIRTY_BACK_SIZES = [{ width: 393, height: 852 }, { width: 568, height: 320 },
  { width: 844, height: 390 }, { width: 1440, height: 900 }];
const DIRTY_BACK_ACTION = { key: "dirty-back", more: "more-back" };
const DIRTY_BACK_CANCEL_ACTION = { key: "dirty-back-cancel", more: "more-back" };
const ACTIONS = [
  { key: "agent", more: "more-agent", direct: "open-agent", title: "Agent", close: "Done" },
  { key: "history", more: "more-chapter-history", direct: "open-chapter-history", title: "Chapter history" },
  { key: "illustration", more: "more-illustration", direct: "open-illustration", title: "Illustration" },
  { key: "search", more: "more-search", direct: "open-search", compact: "mobile-search", title: "Search this book" },
  { key: "review", more: "more-review", direct: "review-manuscript", title: "Manuscript review" },
  { key: "word", more: "more-export", direct: "export-docx", refusal: "Word export is available in the desktop app. Export the library archive instead." },
  { key: "markdown", more: "more-export-markdown", direct: "export-markdown", refusal: "Markdown export is available in the desktop app. Export the library archive instead." },
  { key: "format", more: "more-format", direct: "format-book", title: "Format" },
  { key: "model", more: "more-model-picker", direct: "open-model-picker", title: "Model for this book", close: "Cancel" },
  { key: "theme" },
  { key: "back", more: "more-back", compact: true }
];
const MODEL_SETTINGS_ACTION = { key: "model-settings", more: "more-model-picker", direct: "open-model-picker", title: "Model for this book" };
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


class CaptureAssertion extends Error {}

function assert(check, reason) {
  if (!check) throw new CaptureAssertion(reason);
}


async function visibleControl(locator, requireHit = true) {
  await locator.waitFor({ state: "visible" });
  assert(await locator.count() === 1, "ambiguous action control");
  await locator.scrollIntoViewIfNeeded();
  assert(await locator.evaluate((node, requireHit) => {
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 &&
      r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && (!requireHit || !!hit && node.contains(hit));
  }, requireHit), "action control clipped or obstructed");
}

async function clickControl(locator) {
  await visibleControl(locator);
  await locator.click();
}

function classifySaveLabel(label) {
  if (label === "Unsaved changes") return "dirty";
  if (label === "Saving…") return "pending";
  if (label?.startsWith("Saved ")) return "confirmed";
  return "unconfirmed";
}

// Observe the genuine pointerdown before focus/blur and genuine click before the product action.
// The listener only reads DOM status; it does not change timing, save state, or dispatch input.
async function clickWithSaveObservation(page, locator) {
  await visibleControl(locator);
  const observation = await locator.evaluateHandle((node) => {
    const receipt = { pointerSeen: false, clickSeen: false, pointerTrusted: false, clickTrusted: false,
      pointerLabel: null, clickLabel: null };
    const label = () => document.querySelector('[data-testid="save-status"]')?.getAttribute("aria-label") ?? null;
    node.addEventListener("pointerdown", (event) => {
      receipt.pointerSeen = true;
      receipt.pointerTrusted = event.isTrusted;
      receipt.pointerLabel = label();
    }, { capture: true, once: true });
    node.addEventListener("click", (event) => {
      receipt.clickSeen = true;
      receipt.clickTrusted = event.isTrusted;
      receipt.clickLabel = label();
    }, { capture: true, once: true });
    return receipt;
  });
  try {
    await locator.click();
    await page.waitForFunction((receipt) => receipt.pointerSeen && receipt.clickSeen, observation);
    const receipt = await observation.jsonValue();
    assert(receipt.pointerTrusted && receipt.clickTrusted, "dirty Back action was not genuine browser input");
    const pointer = classifySaveLabel(receipt.pointerLabel);
    const click = classifySaveLabel(receipt.clickLabel);
    assert(pointer !== "unconfirmed" && click !== "unconfirmed", "dirty Back save refused at the actual action");
    return { pointer, click };
  } finally {
    await observation.dispose();
  }
}

async function focusInside(dialog) {
  await dialog.waitFor({ state: "visible" });
  assert(await dialog.count() === 1, "ambiguous dedicated window");
  await dialog.page().waitForFunction((title) => {
    const dialogs = [...document.querySelectorAll('[role="dialog"][data-state="open"]')];
    const expected = dialogs.find((node) => node.querySelector('[data-slot="dialog-title"]')?.textContent?.trim() === title);
    return dialogs.length === 1 && !!expected && expected.contains(document.activeElement);
  }, await dialog.locator('[data-slot="dialog-title"]').innerText());
  assert(await dialog.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 &&
      r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 &&
      document.documentElement.scrollWidth <= innerWidth + 1;
  }), "dedicated window outside viewport");
}

async function sameFocus(page, handle) {
  await page.waitForFunction((node) => {
    if (!node.isConnected || document.activeElement !== node) return false;
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 &&
      r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
  }, handle);
}

async function closeWindow(page, dialog, handle, close, observeSave = false) {
  const button = close
    ? dialog.getByRole("button", { name: close, exact: true })
    : dialog.locator('button[aria-label="Close"]');
  let actionSave;
  if (observeSave) actionSave = await clickWithSaveObservation(page, button);
  else await clickControl(button);
  await dialog.waitFor({ state: "hidden" });
  await page.locator('[role="dialog"][data-state="open"]').waitFor({ state: "hidden" });
  await sameFocus(page, handle);
  return actionSave;
}

async function readback(page, fixture, expectedBody = BODY) {
  return page.evaluate(async ({ bookId, chapterId, title, body }) => {
    const listing = await window.studio.books.listWithIssues();
    if (!listing.ok || listing.data.books.length !== 1 || listing.data.bookReadIssues.length !== 0 ||
        listing.data.books[0]?.id !== bookId || listing.data.books[0]?.title !== title ||
        listing.data.books[0]?.chapterCount !== 1) throw new Error("synthetic library readback differs");
    const opened = await window.studio.books.open(bookId);
    if (!opened.ok) throw new Error("synthetic saved book read refused");
    const chapter = opened.data.chapters.find((item) => item.id === chapterId);
    if (opened.data.chapterReadIssues.length || opened.data.chapters.length !== 1 || !chapter || chapter.content !== body ||
        !Number.isSafeInteger(chapter.version) || chapter.version < 0 ||
        typeof chapter.hash !== "string" || !/^[a-f0-9]{64}$/.test(chapter.hash)) {
      throw new Error("synthetic saved chapter differs");
    }
    return { projection: JSON.stringify(opened.data), version: chapter.version, chapterHash: chapter.hash, content: chapter.content };
  }, { ...fixture, title: TITLE, body: expectedBody });
}

async function confirmedDirtyBack(page, fixture, before) {
  // The ordinary blur/leave/autosave path must really publish the exact draft. No explicit bridge
  // save, keyboard Save shortcut, simulated failure, or artificial clock is used.
  await page.waitForFunction(async ({ bookId, chapterId, body, version, chapterHash }) => {
    const opened = await window.studio.books.open(bookId);
    if (!opened.ok || opened.data.book.id !== bookId || opened.data.chapterReadIssues.length) return false;
    const chapter = opened.data.chapters.find((item) => item.id === chapterId);
    return opened.data.chapters.length === 1 && chapter?.content === body &&
      chapter.version === version + 1 && chapter.hash !== chapterHash && /^[0-9a-f]{64}$/.test(chapter.hash);
  }, { ...fixture, body: DIRTY_BODY, version: before.version, chapterHash: before.chapterHash });
  const after = await readback(page, fixture, DIRTY_BODY);
  checkDirtyBackReadback(before, after);
  const noCopies = await page.evaluate(async (id) => {
    const result = await window.studio.conflicts.list(id);
    return result.ok && result.data.length === 0;
  }, fixture.bookId);
  assert(noCopies, "dirty Back unexpectedly kept a conflict copy");
  return after;
}

function checkDirtyBackReadback(before, after) {
  const old = JSON.parse(before.projection);
  const next = JSON.parse(after.projection);
  const editable = new Set(["content", "version", "hash", "wordCount", "updatedAt"]);
  const stable = (chapter) => Object.fromEntries(Object.entries(chapter).filter(([key]) => !editable.has(key)));
  assert(after.content === DIRTY_BODY && after.version === before.version + 1 && after.chapterHash !== before.chapterHash &&
    JSON.stringify(old.book) === JSON.stringify(next.book) &&
    JSON.stringify(stable(old.chapters[0])) === JSON.stringify(stable(next.chapters[0])) &&
    next.chapters[0].wordCount === old.chapters[0].wordCount + 3, "dirty Back saved unexpected bytes or metadata");
}

async function actualSaveClass(page) {
  return classifySaveLabel(await page.getByTestId("save-status").getAttribute("aria-label"));
}

async function waitDirtyBackText(page) {
  await page.waitForFunction(({ first, second }) => {
    const editor = document.querySelector('[data-testid="manuscript-text"]');
    const lines = [...(editor?.querySelectorAll(".cm-line") ?? [])].map((node) => node.textContent);
    return lines[0] === first && lines[1] === second && lines.slice(2).every((line) => line === "");
  }, { first: BODY.trimEnd(), second: DIRTY_LINE });
}

async function seed(page, origin, commit, theme) {
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.getByTestId("web-welcome").waitFor();
  const observedBuild = await page.evaluate(async (expected) => {
    if (window.studio?.platform !== "web") return null;
    const info = await window.studio.app.info();
    if (!info.ok || info.data.target !== "web" || info.data.platform !== "web" ||
        info.data.commit !== expected || !/^[a-f0-9]{40}$/.test(info.data.commit)) return null;
    return { target: "web", platform: "web", commit: info.data.commit };
  }, commit);
  assert(observedBuild, "embedded-web-build-identity-mismatch");
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
  await clickControl(page.getByTestId("use-browser-storage"));
  await page.getByTestId("library-view").waitFor();
  const fixture = await page.evaluate(async ({ title, chapterTitle, body }) => {
    const empty = await window.studio.books.listWithIssues();
    if (!empty.ok || empty.data.books.length !== 0 || empty.data.bookReadIssues.length !== 0) {
      throw new Error("synthetic library not empty before seeding");
    }
    const book = await window.studio.books.create({ title });
    if (!book.ok) throw new Error("synthetic book refused");
    const chapter = await window.studio.chapters.create(book.data.id, { title: chapterTitle, content: body });
    if (!chapter.ok || chapter.data.content !== body) throw new Error("synthetic chapter seed refused or changed");
    return { bookId: book.data.id, chapterId: chapter.data.id };
  }, { title: TITLE, chapterTitle: CHAPTER, body: BODY });
  await page.reload();
  await page.getByTestId("library-view").waitFor();
  await readback(page, fixture);
  const cards = page.getByTestId("book-card");
  const card = cards.filter({ has: page.getByRole("heading", { name: TITLE, exact: true }) });
  await card.waitFor({ state: "visible" });
  assert(await cards.count() === 1 && await card.count() === 1 &&
    await page.getByTestId("book-issue-card").count() === 0, "synthetic book card differs");
  await clickControl(card);
  await page.getByTestId("workspace-view").waitFor();
  const chapters = page.getByTestId("mobile-chapters");
  if (await chapters.isVisible()) await clickControl(chapters);
  const row = page.locator('[data-testid="chapter-row"]:visible').filter({ has: page.getByText(CHAPTER, { exact: true }) });
  await clickControl(row);
  const closer = page.getByRole("button", { name: "Close chapters", exact: true });
  if (await closer.isVisible()) await clickControl(closer);
  await page.getByTestId("manuscript-text").waitFor({ state: "visible" });
  return { ...fixture, observedBuild };
}

function directLauncher(page, action, size) {
  if (action.key === "theme") return page.getByRole("button", { name: /^Theme: (system|light|dark)$/ });
  if (action.key === "back" || action.key === "dirty-back") return page.getByRole("button", { name: "Back to library", exact: true });
  return page.getByTestId(size.width < 700 ? action.compact : action.direct);
}

async function walk(browser, port, scenario, commit) {
  const { size, action, route, theme = "light" } = scenario;
  const context = await browser.newContext({ viewport: size, colorScheme: theme,
    serviceWorkers: "block", deviceScaleFactor: 1, acceptDownloads: false });
  const origin = "http://127.0.0.1:" + port;
  let violation = false;
  let stage = "fixture";
  let outcome;
  let cleanupFailed = false;
  try {
    await context.route("**/*", async (request) => {
      if (new URL(request.request().url()).origin === origin) await request.continue();
      else { violation = true; await request.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { violation = true; socket.close(); });
    const page = await context.newPage();
    context.on("page", (popup) => { violation = true; void popup.close().catch(() => {}); });
    page.on("download", () => { violation = true; });
    page.setDefaultTimeout(8000);
    const fixture = await seed(page, origin, commit, theme);
    const before = await readback(page, fixture);
    assert(await page.locator('[role="dialog"][data-state="open"]').count() === 0, "unexpected fixture dialog");
    const dirtyBack = action.key === "dirty-back" || action.key === "dirty-back-cancel";
    let editorOwner;
    let initialSaveClass;
    if (dirtyBack) {
      stage = "type actual dirty Back draft";
      await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
      const editor = page.getByTestId("manuscript-text");
      editorOwner = await editor.elementHandle();
      assert(editorOwner, "dirty Back editor identity missing");
      await clickControl(editor.locator(".cm-line").first());
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(DIRTY_LINE);
      await page.waitForFunction(() => {
        const label = document.querySelector('[data-testid="save-status"]')?.getAttribute("aria-label");
        return label === "Unsaved changes" || label === "Saving…";
      });
      await waitDirtyBackText(page);
      initialSaveClass = await actualSaveClass(page);
      assert(initialSaveClass === "dirty" || initialSaveClass === "pending", "dirty Back did not begin from an unconfirmed save");
    }
    stage = "open launcher";
    const launcher = route === "more"
      ? page.getByTestId(size.width < 700 ? "mobile-more" : "open-book-tools")
      : directLauncher(page, action, size);
    await visibleControl(launcher);
    const handle = await launcher.elementHandle();
    assert(handle, "launcher identity missing");
    let entry = launcher;
    let menu = null;
    let openingSave;
    if (route === "more") {
      if (dirtyBack) {
        openingSave = await clickWithSaveObservation(page, launcher);
        assert(openingSave.pointer === "dirty" || openingSave.pointer === "pending",
          "More did not actually open from a dirty or pending manuscript");
      } else await clickControl(launcher);
      menu = page.getByRole("dialog", { name: "More", exact: true });
      await focusInside(menu);
      entry = action.key === "theme" ? menu.getByRole("button", { name: /^Theme: (system|light|dark)$/ }) : menu.getByTestId(action.more);
    }
    stage = "choose " + action.key;
    let actionSave;
    if (action.key === "dirty-back") {
      actionSave = await clickWithSaveObservation(page, entry);
      if (route === "direct") {
        openingSave = actionSave;
        assert(openingSave.pointer === "dirty" || openingSave.pointer === "pending",
          "direct Back did not actually begin from a dirty or pending manuscript");
      }
    } else if (action.key === "dirty-back-cancel") {
      await visibleControl(entry);
    } else await clickControl(entry);
    let evidence;
    let png;
    let actualTheme;
    const shot = async () => {
      assert(!violation, "outbound, popup or download attempted");
      actualTheme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
      assert(actualTheme === (action.key === "theme" ? "dark" : theme), "capture theme differs from the actual product");
      return page.screenshot({ animations: "disabled", caret: "initial" });
    };

    if (action.key === "dirty-back-cancel") {
      assert(menu && editorOwner, "dirty Back cancellation fixture missing");
      stage = "cancel actual More without navigating";
      actionSave = await closeWindow(page, menu, handle, undefined, true);
      await page.getByTestId("workspace-view").waitFor({ state: "visible" });
      assert(!(await page.getByTestId("library-view").isVisible()), "cancelling More navigated away");
      await waitDirtyBackText(page);
      assert(await page.evaluate((node) => node.isConnected && node === document.querySelector('[data-testid="manuscript-text"]'), editorOwner),
        "cancelling More remounted the editor");
      stage = "confirm cancelled draft stayed saved and focused";
      await confirmedDirtyBack(page, fixture, before);
      await sameFocus(page, handle);
      assert(await page.evaluate((node) => node.isConnected && node === document.querySelector('[data-testid="manuscript-text"]'), editorOwner),
        "settled cancellation replaced the editor");
      png = await shot();
      evidence = { cancelledMore: true, sameEditor: true, focusReturned: true, initialSaveClass, openingSave, actionSave,
        beforeVersion: before.version, beforeChapterHash: before.chapterHash };
    } else if (action.key === "dirty-back") {
      if (menu) await menu.waitFor({ state: "hidden" });
      stage = "actual dirty Back to Library";
      await page.getByTestId("workspace-view").waitFor({ state: "hidden" });
      await page.getByTestId("library-view").waitFor({ state: "visible" });
      const card = page.getByTestId("book-card").filter({ has: page.getByRole("heading", { name: TITLE, exact: true }) });
      await visibleControl(card);
      const confirmed = await confirmedDirtyBack(page, fixture, before);
      stage = "ordinary reopen after actual Back";
      await clickControl(card);
      await page.getByTestId("workspace-view").waitFor({ state: "visible" });
      await page.getByTestId("manuscript-text").waitFor({ state: "visible" });
      await waitDirtyBackText(page);
      const reopened = await readback(page, fixture, DIRTY_BODY);
      assert(reopened.projection === confirmed.projection && reopened.chapterHash === confirmed.chapterHash &&
        reopened.version === confirmed.version, "dirty Back reopen differs from saved receipt");
      assert(await actualSaveClass(page) === "confirmed", "reopened draft not shown as saved");
      png = await shot();
      evidence = { libraryOpened: true, ordinaryReopen: true, initialSaveClass, openingSave, actionSave,
        beforeVersion: before.version, beforeChapterHash: before.chapterHash, explicitDiscardInvoked: false };
    } else if (action.title) {
      if (menu) await menu.waitFor({ state: "hidden" });
      const dialog = page.getByRole("dialog", { name: action.title, exact: true });
      stage = "dedicated " + action.title;
      await focusInside(dialog);
      // Genuine supported browser operations only. No writes to book, no model selection.
      if (action.key === "agent") {
        await visibleControl(dialog.getByTestId("agent-tone"));
        await visibleControl(dialog.getByRole("button", { name: "Done", exact: true }));
      } else if (action.key === "history") {
        await dialog.getByText("History uses saved text only. Browsing and comparing do not save or flush the editor.", { exact: true }).waitFor();
        await dialog.getByText("Current saved source · version " + before.version + " · raw file hash " + before.chapterHash, { exact: true }).waitFor();
        await dialog.getByLabel("Snapshot label", { exact: true }).fill("Synthetic unsaved snapshot label");
        const keep = dialog.getByRole("button", { name: "Keep snapshot", exact: true });
        await visibleControl(keep);
        assert(await keep.isEnabled(), "saved snapshot action unavailable after valid label");
      } else if (action.key === "illustration") {
        await dialog.getByText("Connect Meta to generate images", { exact: true }).waitFor();
        const generate = dialog.getByTestId("generate-illustration");
        await visibleControl(generate, false);
        assert(await generate.isDisabled() && await dialog.getByTestId("attach-illustration").isDisabled(), "illustration unexpectedly enabled");
      } else if (action.key === "search") {
        await dialog.getByTestId("search-input").fill("synthetic ferry");
        await clickControl(dialog.getByTestId("search-submit"));
        const result = dialog.getByTestId("search-result");
        await visibleControl(result);
        assert(await result.count() === 1 && (await result.innerText()).includes(BODY.trim()), "actual search result differs");
      } else if (action.key === "review") {
        await dialog.getByTestId("review-coverage").waitFor();
        await dialog.getByTestId("review-run-meta").waitFor();
        await dialog.getByTestId("review-findings").waitFor();
        await visibleControl(dialog.getByTestId("review-close"));
      } else if (action.key === "format") {
        const exportButton = dialog.getByTestId("format-export");
        await visibleControl(exportButton, false);
        assert(await exportButton.isDisabled(), "browser Format export unexpectedly enabled");
        const note = dialog.getByTestId("format-export-note");
        await visibleControl(note);
        assert((await note.innerText()) === "Exporting is available in the desktop app.", "Format refusal differs");
        const status = note.locator("xpath=..");
        assert((await status.getAttribute("tabindex")) === (size.width < 1000 ? "0" : null), "Format status focus contract differs");
      } else if (action.key === "model" || action.key === "model-settings") {
        await dialog.getByText("No provider is connected yet. Add a key in Settings to choose a model.", { exact: true }).waitFor();
        await visibleControl(dialog.getByTestId("open-provider-settings"));
      }
      if (action.key === "model-settings") {
        stage = "open nested provider settings";
        const emptyConnections = () => page.evaluate(async () => {
          const result = await window.studio.connections.list();
          return result.ok && result.data.length === 0;
        });
        assert(await emptyConnections(), "synthetic connection list not empty");
        await clickControl(dialog.getByTestId("open-provider-settings"));
        await dialog.waitFor({ state: "hidden" });
        const settings = page.getByRole("dialog", { name: "Settings", exact: true });
        await focusInside(settings);
        const providerSection = settings.locator('section[aria-label="Provider connections"]');
        assert(await providerSection.count() === 1, "ambiguous provider section");
        stage = "nested provider section focus";
        await page.waitForFunction(() => {
          const dialogs = document.querySelectorAll('[role="dialog"][data-state="open"]');
          const focused = document.activeElement;
          return dialogs.length === 1 && !!focused && dialogs[0].contains(focused) &&
            focused.matches('section[aria-label="Provider connections"]');
        });
        const disclosure = providerSection.getByTestId("browser-credential-disclosure");
        await visibleControl(disclosure);
        assert((await disclosure.innerText()) ===
          "Provider credentials live in this browser's origin storage, not the operating system keychain. Same-origin scripts can read them, and clearing site data removes them. They are never written into the library, logs or archives.",
        "browser credential disclosure differs");
        assert(await providerSection.evaluate((node) => document.activeElement === node),
          "provider section lost focus");
        stage = "capture nested provider settings";
        png = await shot();
        stage = "nested Settings Done and exact launcher focus";
        await closeWindow(page, settings, handle, "Done");
        assert(await emptyConnections(), "nested Settings changed synthetic connections");
        evidence = { dedicatedWindow: "Settings", handoffFrom: action.title, providerSectionFocused: true,
          browserCredentialDisclosure: true, focusReturned: true, noConnections: true };
      } else {
        stage = "capture " + action.title;
        png = await shot();
        stage = "ordinary close and exact launcher focus";
        await closeWindow(page, dialog, handle, action.close);
        evidence = { dedicatedWindow: action.title, focusReturned: true };
      }
    } else if (action.refusal) {
      if (menu) await menu.waitFor({ state: "hidden" });
      stage = "actual browser refusal";
      const notice = page.getByTestId("app-notice").filter({ hasText: action.refusal });
      await visibleControl(notice);
      assert(!(await page.getByTestId("workspace-export-details").count()), "unexpected export success receipt");
      await page.getByTestId("workspace-export-cancel").waitFor({ state: "hidden" });
      // Direct export deliberately retains focus on the workspace header while its launcher
      // is disabled. More must restore its still-visible launcher, not the removed menu item.
      const expectedFocus = route === "more" ? handle : await page.getByTestId("workspace-header").elementHandle();
      assert(expectedFocus, "export focus owner missing");
      await sameFocus(page, expectedFocus);
      png = await shot();
      await clickControl(notice.getByRole("button", { name: "Dismiss", exact: true }));
      await notice.waitFor({ state: "hidden" });
      await visibleControl(launcher);
      evidence = { browserRefusal: action.refusal, successReceipt: false, focusOwner: route === "more" ? "more-launcher" : "workspace-header", launcherUsable: true };
    } else if (action.key === "theme") {
      stage = "theme choice transition";
      const scope = menu ?? page;
      const light = scope.getByRole("button", { name: "Theme: light", exact: true });
      await light.waitFor({ state: "visible" });
      await clickControl(light);
      const dark = scope.getByRole("button", { name: "Theme: dark", exact: true });
      await dark.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      if (menu) await focusInside(menu);
      png = await shot();
      await clickControl(dark);
      await scope.getByRole("button", { name: "Theme: system", exact: true }).waitFor({ state: "visible" });
      await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
      if (menu) await closeWindow(page, menu, handle);
      else await sameFocus(page, handle);
      evidence = { themeCycle: "system → light → dark → system", restored: true };
    } else {
      stage = "back to actual library";
      if (menu) await menu.waitFor({ state: "hidden" });
      await page.getByTestId("workspace-view").waitFor({ state: "hidden" });
      await page.getByTestId("library-view").waitFor({ state: "visible" });
      await visibleControl(page.getByTestId("book-card").filter({ has: page.getByRole("heading", { name: TITLE, exact: true }) }));
      png = await shot();
      evidence = { visibleLibrary: true, workspaceClosed: true };
    }
    stage = "independent saved projection readback";
    const after = dirtyBack ? await confirmedDirtyBack(page, fixture, before) : await readback(page, fixture);
    if (!dirtyBack) {
      assert(before.projection === after.projection && before.version === after.version &&
        before.chapterHash === after.chapterHash && before.content === after.content, "saved book projection changed");
    }
    assert(!violation, "outbound, popup or download attempted");
    outcome = { png, evidence, actualTheme, observedBuild: fixture.observedBuild, saved: { projectionSha256: sha256(after.projection), chapterHash: after.chapterHash,
      version: after.version, bodySha256: sha256(after.content) } };
  } catch (error) {
    // Never retain screenshots from a failed or unverified action. Only our fixed assertion
    // messages and finite stage are safe diagnostics; never serialize browser exception details.
    outcome = { failure: { stage, reason: error instanceof CaptureAssertion ? error.message : "browser-operation-failed" } };
  } finally {
    try { await context.close(); }
    catch { cleanupFailed = true; }
  }
  // Closing may report a late popup, download, or outbound request. Never publish an outcome
  // after such a violation or after an uncertain browser-context cleanup.
  if (violation) throw new CaptureAssertion("outbound, popup or download forbidden");
  if (cleanupFailed) throw new Error("capture failed before verified receipt");
  return outcome;
}

async function main() {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--capture-only"])) throw new Error("explicit --capture-only required");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  if (!/^[a-f0-9]{40}$/.test(commit) || !clean() || (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit)) {
    throw new Error("action capture requires exact clean selected commit");
  }
  const baselineScenarios = SIZES.flatMap((size) => ACTIONS.flatMap((action) =>
    [{ size, action, route: "more" }, ...(size.width >= 700 || action.compact ? [{ size, action, route: "direct" }] : [])]));
  assert(baselineScenarios.length === 35, "unexpected action capture matrix");
  const nestedScenarios = SIZES.flatMap((size) => [
    { size, action: MODEL_SETTINGS_ACTION, route: "more" },
    ...(size.width >= 700 ? [{ size, action: MODEL_SETTINGS_ACTION, route: "direct" }] : [])
  ]);
  assert(nestedScenarios.length === 3, "unexpected nested action capture matrix");
  const dirtyBackScenarios = DIRTY_BACK_SIZES.flatMap((size) => ["light", "dark"].flatMap((theme) => [
    { size, theme, action: DIRTY_BACK_ACTION, route: "more" },
    ...(size.width >= 700 ? [{ size, theme, action: DIRTY_BACK_ACTION, route: "direct" }] : []),
    { size, theme, action: DIRTY_BACK_CANCEL_ACTION, route: "more" }
  ]));
  assert(dirtyBackScenarios.length === 20, "unexpected dirty Back capture matrix");
  const scenarios = [...baselineScenarios, ...nestedScenarios, ...dirtyBackScenarios];
  const build = await captureBuild();
  await mkdir(OUTPUT, { mode: 0o700 });
  assert(await realpath(OUTPUT) === OUTPUT, "unexpected action capture output");
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let browser;
  let browserVersion;
  const captures = [];
  const failures = [];
  let total = 0;
  try {
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const scenario of scenarios) {
      const { size, action, route } = scenario;
      const name = (scenario.theme ? scenario.theme + "-" : "") + size.width + "x" + size.height + "-" + route + "-" + action.key;
      console.log("[book-tools-action] " + name);
      const result = await walk(browser, server.address().port, scenario, commit);
      if (result.failure) {
        failures.push({ name, ...result.failure });
        console.error("[book-tools-action] " + name + ": " + result.failure.stage + ": " + result.failure.reason);
        continue;
      }
      const { png, evidence, saved, actualTheme, observedBuild } = result;
      assert(actualTheme === (action.key === "theme" ? "dark" : scenario.theme ?? "light") &&
        observedBuild?.commit === commit && observedBuild.target === "web" && observedBuild.platform === "web", "capture identity differs");
      assert(png.length >= 33 && png.length <= 8 * 1024 * 1024 && png.length <= 256 * 1024 * 1024 - total &&
        png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
        png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR" &&
        png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, "invalid action capture PNG");
      total += png.length;
      await writeFile(join(OUTPUT, name + ".png"), png, { flag: "wx", mode: 0o600 });
      captures.push({ name: name + ".png", route, action: action.key, viewport: size,
        ...(scenario.theme ? { theme: scenario.theme } : {}), actualTheme, observedBuild,
        bytes: png.length, sha256: sha256(png), evidence, saved });
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  assert((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source/build changed during action capture");
  const names = captures.map((item) => item.name).sort();
  assert(captures.length + failures.length === scenarios.length && new Set(names).size === names.length &&
    JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify(names), "unexpected capture set");
  for (const item of captures) {
    const file = join(OUTPUT, item.name);
    const info = await lstat(file, { bigint: true });
    assert(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(item.bytes) &&
      sha256(await readCaptureFile(file, info, item.bytes)) === item.sha256, "action capture bytes changed");
  }
  const receipt = {
    commit, tree, lockSha256: sha256(await readFile(join(root, "bun.lock"))),
    artifact: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Synthetic web Chromium CSS viewports; no native Files, provider, physical device, keyboard or VoiceOver qualification",
    expected: scenarios.length, baselineExpected: baselineScenarios.length, nestedExpected: nestedScenarios.length,
    dirtyBackExpected: dirtyBackScenarios.length,
    dirtyBackScope: "Successful saved return/reopen and More dismissal only; failed-save leave and explicit discard remain unqualified.",
    status: failures.length ? "failed" : "passed", captures, failures,
    notRun: ["History writes/restore/delete", "Search navigation including dirty drafts or exact line jump",
      "Other Settings handoffs from Illustration or chat", "Failed-save Back or explicit manuscript discard (not offered by ordinary browser Back)",
      "Actual provider, paid tools, image generation or export publication",
      "Additional sizes, contrast, and physical accessibility"]
  };
  await writeFile(join(OUTPUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  assert(JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify([...names, "receipt.json"].sort()), "unexpected action capture output");
  console.log("[book-tools-action] " + captures.length + "/" + scenarios.length + " verified synthetic PNGs");
  assert(failures.length === 0, "one or more action scenarios failed");
}

main().catch((error) => {
  console.error("[book-tools-action]", error instanceof CaptureAssertion ? error.message : "capture failed before verified receipt");
  process.exitCode = 1;
});
