#!/usr/bin/env node
/**
 * Manual supplemental synthetic chapter/editor action and density gate. No credentials,
 * user files, provider, mic, screenshots or native claims. Requires an already built,
 * exact clean selected checkout. Default is post-actions-window action gate; explicit
 * --legacy-baseline measures the inline rail only; --post-density adds measured density gates.
 * The only writes after seeding are ordinary UI actions in disposable browser OPFS.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const dist = resolve(root, "apps", "web", "dist");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};
const SIZES = [{ width: 320, height: 568 }, { width: 393, height: 852 }, { width: 744, height: 1133 },
  { width: 844, height: 390 }, { width: 1440, height: 900 }];
const THEMES = ["light", "dark"];
const TIMEOUT = 10_000;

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
function check(condition, label) {
  if (!condition) throw new CaptureAssertion("Chapter interaction gate: " + label);
}

async function isolate(browser, origin, size, theme) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme,
    reducedMotion: "reduce", deviceScaleFactor: 1, serviceWorkers: "block",
    acceptDownloads: false, hasTouch: size.width < 700 });
  const violation = { blocked: false, pageError: false };
  try {
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin === origin && ["GET", "HEAD"].includes(request.method())) await route.continue();
      else { violation.blocked = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { violation.blocked = true; socket.close(); });
    const page = await context.newPage();
    context.on("page", (popup) => { violation.blocked = true; void popup.close().catch(() => {}); });
    page.on("download", () => { violation.blocked = true; });
    page.on("pageerror", () => { violation.pageError = true; });
    page.setDefaultTimeout(TIMEOUT);
    return { context, page, violation };
  } catch (error) { await context.close(); throw error; }
}

async function openSyntheticLibrary(page, origin, commit, theme, size) {
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.getByTestId("web-welcome").waitFor();
  const observed = await page.evaluate(async (expected) => {
    if (window.studio?.platform !== "web") return null;
    const info = await window.studio.app.info();
    if (!info.ok || info.data.platform !== "web" || info.data.target !== "web" ||
        info.data.commit !== expected || !/^[a-f0-9]{40}$/.test(info.data.commit)) return null;
    return { commit: info.data.commit, target: info.data.target, platform: info.data.platform };
  }, commit);
  check(observed, "embedded web build identity");
  await page.waitForFunction(({ theme, size }) => document.documentElement.dataset.theme === theme &&
    window.innerWidth === size.width && window.innerHeight === size.height, { theme, size }, { timeout: TIMEOUT });
  await page.getByTestId("use-browser-storage").click();
  await page.getByTestId("library-view").waitFor();
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme, { timeout: TIMEOUT });
  return observed;
}

async function exactFocus(page, owner) {
  check(owner, "missing exact focus owner");
  await page.waitForFunction((node) => node.isConnected && document.activeElement === node, owner, { timeout: TIMEOUT });
}

async function actionWindow(page, rail, id, expectedTitle) {
  const launch = rail.locator('[data-testid="chapter-actions-launcher"][data-chapter-id="' + id + '"]');
  check(await launch.count() === 1 && await launch.isEnabled(), "action launcher not singular/enabled");
  const owner = await launch.elementHandle();
  check(owner, "missing launch owner");
  await launch.click();
  const dialog = page.getByTestId("chapter-actions-window");
  await dialog.waitFor({ state: "visible" });
  check(await dialog.getByText(expectedTitle, { exact: true }).count() === 1, "action owner title differs");
  return { dialog, owner };
}

async function dismissActions(page, dialog, owner) {
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await exactFocus(page, owner);
}

function equal(actual, expected, label) {
  check(JSON.stringify(actual) === JSON.stringify(expected), label);
}

async function readBook(page, bookId) {
  const value = await page.evaluate(async (id) => {
    const result = await window.studio.books.open(id);
    if (!result.ok || result.data.book.id !== id) return null;
    return result.data.chapters.map(({ id, title, order, version, hash, content }) => ({
      id, title, order, version, hash, content
    }));
  }, bookId);
  check(Array.isArray(value), "authoritative fixture read failed");
  check(value.every((row) => /^[a-f0-9]{64}$/.test(row.hash) && Number.isSafeInteger(row.version)), "invalid readback receipt");
  return value;
}

async function waitRead(page, bookId, expected) {
  await page.waitForFunction(async ({ id, rows }) => {
    const result = await window.studio.books.open(id);
    if (!result.ok || result.data.book.id !== id) return false;
    const chapters = result.data.chapters;
    return chapters.length === rows.length && rows.every((wanted, index) => {
      const actual = chapters[index];
      return actual.id === wanted.id &&
        (wanted.title === undefined || actual.title === wanted.title) &&
        (wanted.content === undefined || actual.content === wanted.content) &&
        (wanted.order === undefined || actual.order === wanted.order);
    });
  }, { id: bookId, rows: expected }, { timeout: TIMEOUT });
  const actual = await readBook(page, bookId);
  check(actual.length === expected.length && expected.every((row, index) => {
    const current = actual[index];
    return current.id === row.id && (row.title === undefined || current.title === row.title) &&
      (row.content === undefined || current.content === row.content) &&
      (row.order === undefined || current.order === row.order);
  }), "final readback changed after observation");
  return actual;
}

function unchangedExcept(before, after, changedIds) {
  for (const old of before) {
    const current = after.find((row) => row.id === old.id);
    check(current, "unexpected missing chapter");
    if (changedIds.includes(old.id)) {
      check(current.version > old.version && current.hash !== old.hash, "changed chapter lacks new revision");
    } else equal(current, old, "unrelated chapter changed");
  }
}

function checkedMove(before, after, order) {
  equal(after.map((row) => row.id), order, "stored order");
  check(after.every((row, index) => !index || row.order > after[index - 1].order), "non-increasing stored order");
  const shifted = [];
  for (const row of after) {
    const old = before.find((entry) => entry.id === row.id);
    check(old && row.content === old.content && row.title === old.title, "move changed words or title");
    if (old.order !== row.order) shifted.push(row.id);
  }
  check(shifted.length >= 2, "move did not revise shifted files");
  unchangedExcept(before, after, shifted);
}

async function waitSaved(page) {
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.trim() === "Saved",
    null, { timeout: TIMEOUT });
}

async function waitTitle(page, value) {
  await page.waitForFunction((title) => document.querySelector('input[aria-label="Chapter title"]')?.value === title,
    value, { timeout: TIMEOUT });
}

async function walk(browser, origin, size, colorScheme, commit) {
  const { context, page, violation } = await isolate(browser, origin, size, colorScheme);
  const steps = [];
  let receipt;
  try {
    const observedBuild = await openSyntheticLibrary(page, origin, commit, colorScheme, size);

    // Only preparation uses API writes. All later chapter mutations are ordinary UI actions.
    const seed = await page.evaluate(async () => {
      if (!window.studio) throw new Error("No isolated Studio library");
      const existing = await window.studio.books.listWithIssues();
      if (!existing.ok || existing.data.books.length !== 0 || existing.data.bookReadIssues.length !== 0) throw new Error("Isolated synthetic library is not empty");
      const created = await window.studio.books.create({ title: "Synthetic chapter interaction fixture" });
      if (!created.ok) throw new Error("Fixture book not created");
      const ids = [];
      for (const [title, content] of [
        ["Alpha", "Alpha harbor.\n"], ["Beta", "Beta forest.\n"], ["Gamma", "Gamma hill.\n"]
      ]) {
        const chapter = await window.studio.chapters.create(created.data.id, { title, content });
        if (!chapter.ok) throw new Error("Fixture chapter not created");
        ids.push(chapter.data.id);
      }
      return { bookId: created.data.id, ids };
    });
    const [a, b, c] = seed.ids;
    let stored = await readBook(page, seed.bookId);
    equal(stored.map(({ id, title, content }) => ({ id, title, content })), [
      { id: a, title: "Alpha", content: "Alpha harbor.\n" },
      { id: b, title: "Beta", content: "Beta forest.\n" },
      { id: c, title: "Gamma", content: "Gamma hill.\n" }
    ], "fixture seed");
    const original = stored;
    const small = size.width < 700;
    const launcher = page.getByTestId("mobile-chapters");
    const rail = page.locator('[data-testid="chapter-rail"]:visible');
    const row = (id) => rail.locator('[data-testid="chapter-row"][data-chapter-id="' + id + '"]');
    const item = (id) => rail.getByTestId("chapter-item").filter({
      has: page.locator('[data-testid="chapter-row"][data-chapter-id="' + id + '"]')
    });
    const title = page.getByRole("textbox", { name: "Chapter title", exact: true });
    const editor = page.getByTestId("manuscript-text");
    const openBook = async () => {
      await page.reload();
      await page.getByTestId("library-view").waitFor();
      await page.getByTestId("book-card").click();
      await page.getByTestId("workspace-view").waitFor();
    };
    const openRail = async () => {
      if (small && !(await rail.isVisible())) await launcher.click();
      await rail.waitFor();
      check(await rail.count() === 1, "ambiguous chapter rail");
    };
    const closeRail = async () => {
      if (small && await rail.isVisible()) {
        await rail.getByRole("button", { name: "Close chapters", exact: true }).click();
        await rail.waitFor({ state: "hidden" });
      }
    };
    const railOrder = async (ids) => {
      await openRail();
      await page.waitForFunction((expected) => {
        const visible = [...document.querySelectorAll('[data-testid="chapter-rail"]')].filter((element) =>
          element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0);
        if (visible.length !== 1) return false;
        const rows = [...visible[0].querySelectorAll('[data-testid="chapter-row"]')];
        const actual = rows.map((element) => element.getAttribute("data-chapter-id"));
        return JSON.stringify(actual) === JSON.stringify(expected) &&
          rows.every((row) => row.parentElement?.querySelector('[data-testid="chapter-actions-launcher"]')?.disabled === false);
      }, ids, { timeout: TIMEOUT });
    };
    const select = async (id, expectedTitle) => {
      await openRail();
      await row(id).click();
      if (small) await rail.waitFor({ state: "hidden" });
      await waitTitle(page, expectedTitle);
    };
    const moveControl = async (id, direction) => {
      await openRail();
      const requested = stored.find((chapter) => chapter.id === id);
      check(requested, "missing move target");
      const { dialog, owner } = await actionWindow(page, rail, id, requested.title);
      try {
        const target = dialog.getByTestId("move-chapter-" + direction);
        check(await target.isEnabled(), "move control disabled unexpectedly");
        await target.click();
        await dialog.waitFor({ state: "hidden" });
      } finally { await owner.dispose(); }
    };
    const settled = async (expected) => {
      await railOrder(expected.map((chapter) => chapter.id));
      return waitRead(page, seed.bookId, expected);
    };
    await openBook();
    await railOrder([a, b, c]);
    for (const [id, name, direction] of [[a, "Alpha", "up"], [c, "Gamma", "down"]]) {
      const { dialog, owner } = await actionWindow(page, rail, id, name);
      try {
        check(await dialog.getByTestId("move-chapter-" + direction).isDisabled(), "boundary enabled");
        await dismissActions(page, dialog, owner);
      } finally { await owner.dispose(); }
    }
    equal(await readBook(page, seed.bookId), original, "boundary visits mutated storage");

    await rail.getByRole("button", { name: "Add chapter", exact: true }).click();
    await page.waitForFunction(async (id) => {
      const result = await window.studio.books.open(id);
      return result.ok && result.data.chapters.length === 4;
    }, seed.bookId, { timeout: TIMEOUT });
    stored = await readBook(page, seed.bookId);
    equal(stored.slice(0, 3), original, "Add altered original chapters");
    const added = stored[3];
    check(added.id !== a && added.id !== b && added.id !== c && added.title === "Chapter 4" &&
      added.content.trim() === "" && added.version === 1, "Add receipt");
    await railOrder([a, b, c, added.id]);
    check(await row(added.id).getAttribute("aria-current") === "page", "added chapter not selected");
    steps.push("add");

    // Button up, then the real shortcut for the selected chapter.
    await moveControl(added.id, "up");
    let next = await settled([{ id: a }, { id: b }, { id: added.id }, { id: c }]);
    checkedMove(stored, next, [a, b, added.id, c]);
    stored = next;
    steps.push("move-up");
    check(await row(added.id).getAttribute("aria-current") === "page", "move did not select moved chapter");
    await row(added.id).focus();
    await page.keyboard.press("Control+Alt+ArrowDown");
    next = await settled([{ id: a }, { id: b }, { id: c }, { id: added.id }]);
    checkedMove(stored, next, [a, b, c, added.id]);
    stored = next;
    steps.push("shortcut-down");
    await moveControl(b, "down");
    next = await settled([{ id: a }, { id: c }, { id: b }, { id: added.id }]);
    checkedMove(stored, next, [a, c, b, added.id]);
    stored = next;
    steps.push("move-down");
    // The implemented rail uses HTML drag/drop; no touch gesture claim.
    if (!small) {
      check(await item(b).getAttribute("draggable") === "true", "desktop drag unavailable");
      await item(b).dragTo(item(c));
      next = await settled([{ id: a }, { id: b }, { id: c }, { id: added.id }]);
      checkedMove(stored, next, [a, b, c, added.id]);
      stored = next;
      steps.push("desktop-drag");
    }

    // Rename and keyboard replacement on the actual rendered manuscript.
    await select(a, "Alpha");
    await title.fill("Alpha renamed");
    await title.press("Enter");
    next = await waitRead(page, seed.bookId, stored.map((chapter) => chapter.id === a
      ? { ...chapter, title: "Alpha renamed" } : chapter));
    unchangedExcept(stored, next, [a]);
    check(next.find((chapter) => chapter.id === a).content === "Alpha harbor.\n", "rename altered prose");
    stored = next;
    await waitSaved(page);
    steps.push("rename");

    await editor.click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Shift+End");
    const selected = await page.evaluate(() => window.getSelection()?.toString());
    equal(selected, "Alpha harbor.", "ordinary text selection");
    // Replace selection toolbar specifically arms dictation; never activate mic here.
    const arm = page.getByTestId("replace-selection");
    check(await arm.isEnabled(), "dictation-selection arm unavailable for nonempty selection");
    await page.keyboard.insertText("Alpha restored tide.");
    await page.keyboard.press("Control+s");
    next = await waitRead(page, seed.bookId, stored.map((chapter) => chapter.id === a
      ? { ...chapter, content: "Alpha restored tide.\n" } : chapter));
    unchangedExcept(stored, next, [a]);
    stored = next;
    await waitSaved(page);
    check(await editor.evaluate((node) => node.contains(document.activeElement)), "editor lost focus while saving");
    steps.push("keyboard-replace");

    // The selected chapter's metadata changes, but the live editor and undo owner must survive.
    const sameEditor = await editor.elementHandle();
    check(sameEditor, "missing mounted editor owner");
    const reorderedIds = stored.map((chapter) => chapter.id);
    [reorderedIds[0], reorderedIds[1]] = [reorderedIds[1], reorderedIds[0]];
    await page.keyboard.press("Control+Alt+ArrowDown");
    await page.waitForFunction((expected) => {
      const rail = document.querySelector('[data-testid="chapter-rail"]');
      const rows = [...(rail?.querySelectorAll('[data-testid="chapter-row"]') ?? [])];
      return JSON.stringify(rows.map((row) => row.getAttribute("data-chapter-id"))) === JSON.stringify(expected) &&
        rows[1]?.getAttribute("aria-current") === "page" &&
        rows[1]?.parentElement?.querySelector('[data-testid="chapter-actions-launcher"]')?.disabled === false;
    }, reorderedIds, { timeout: TIMEOUT });
    next = await waitRead(page, seed.bookId, reorderedIds.map((id) => ({ id })));
    checkedMove(stored, next, reorderedIds);
    stored = next;
    await page.waitForFunction((node) => node.isConnected &&
      node === document.querySelector('[data-testid="manuscript-text"]') && node.contains(document.activeElement),
    sameEditor, { timeout: TIMEOUT });
    await sameEditor.dispose();
    steps.push("selected-editor-reorder");

    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+s");
    next = await waitRead(page, seed.bookId, stored.map((chapter) => chapter.id === a
      ? { ...chapter, content: "Alpha harbor.\n" } : chapter));
    unchangedExcept(stored, next, [a]);
    stored = next;
    await waitSaved(page);
    steps.push("undo");

    // Cancel first, including blocked keyboard shortcut while the dialog is active.
    await openRail();
    const cancelledVisit = await actionWindow(page, rail, added.id, "Chapter 4");
    await cancelledVisit.dialog.getByTestId("delete-chapter").click();
    await cancelledVisit.dialog.waitFor({ state: "hidden" });
    const dialog = page.getByRole("dialog", { name: "Delete this chapter?", exact: true });
    await dialog.waitFor();
    check((await dialog.textContent()).includes("Chapter 4"), "delete targeted wrong chapter");
    await page.keyboard.press("Control+Alt+ArrowDown");
    await dialog.getByRole("button", { name: "Keep chapter", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    equal(await readBook(page, seed.bookId), stored, "cancel/blocked shortcut mutated storage");
    await exactFocus(page, cancelledVisit.owner);
    await cancelledVisit.owner.dispose();
    steps.push("delete-cancel");

    // Explicitly delete only this newly created synthetic chapter.
    const deleteVisit = await actionWindow(page, rail, added.id, "Chapter 4");
    await deleteVisit.dialog.getByTestId("delete-chapter").click();
    await deleteVisit.dialog.waitFor({ state: "hidden" });
    await dialog.waitFor();
    check((await dialog.textContent()).includes("Chapter 4"), "delete target changed");
    await dialog.getByRole("button", { name: "Delete chapter", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const survivors = stored.filter((chapter) => chapter.id !== added.id);
    next = await waitRead(page, seed.bookId, survivors);
    equal(next, survivors, "intentional delete altered survivors");
    check(!await deleteVisit.owner.evaluate((node) => node.isConnected), "deleted launcher still mounted");
    await deleteVisit.owner.dispose();
    if (small) {
      await rail.waitFor({ state: "hidden" });
      const fallback = await launcher.elementHandle();
      try { await exactFocus(page, fallback); } finally { await fallback?.dispose(); }
    } else {
      const selected = rail.locator('[data-testid="chapter-row"][aria-current="page"]');
      check(await selected.count() === 1, "missing selected fallback");
      const fallback = await selected.elementHandle();
      try { await exactFocus(page, fallback); } finally { await fallback?.dispose(); }
    }
    steps.push("delete-confirm");

    await openBook();
    await railOrder(survivors.map((chapter) => chapter.id));
    equal(await readBook(page, seed.bookId), survivors, "cold page readback differs");
    await closeRail();
    await select(a, "Alpha renamed");
    equal(await editor.locator(".cm-line").first().textContent(), "Alpha harbor.", "reopened rendered manuscript");
    steps.push("cold-read");
    receipt = { size, colorScheme, observedBuild, steps, survivors: survivors.map(({ order, version, hash }) => ({ order, version, hash })) };
  } finally {
    await context.close();
  }
  check(!violation.blocked, "refused outbound, popup or download");
  check(!violation.pageError, "unhandled synthetic page error");
  return receipt;
}


// A separate, fixed manuscript permits before/after geometry receipts with identical text/order.
// No user content, provider, edits or image generation. Legacy captures are measurement-only.
const DENSITY_TITLES = [
  "A quiet harbor", "The harbor bells: East", "The harbor bells: West",
  "The lantern beside the harbor that nobody could see", "The road to the old observatory",
  "An unfamiliar visitor at the courtyard", "TheUnbrokenSyntheticChapterTitleAcrossTheHarbor",
  "A narrow bridge", "A letter from the distant coast", "The midnight crossing",
  "Under the old lighthouse", "The last train to the valley", "A long morning on the broken pier",
  "Clouds over the distant hills", "The return", "A storm beyond the harbor",
  "The garden behind the locked gate", "The shape of an old promise", "Before the dawn",
  "The final departure", "The lantern in the window", "A late arrival"
];
const DENSITY_BODY = "The synthetic ferry crossed the harbor.\n";

async function measureRail(rail, idx, titles, layout) {
  const measured = await rail.evaluate((node, { idx, titles, layout }) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const bounds = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left + el.clientLeft, top: r.top + el.clientTop,
        right: r.left + el.clientLeft + el.clientWidth, bottom: r.top + el.clientTop + el.clientHeight };
    };
    const clip = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
      right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const within = (r, b) => r.width > 0 && r.height > 0 && r.left >= b.left - 1 &&
      r.top >= b.top - 1 && r.right <= b.right + 1 && r.bottom <= b.bottom + 1;
    const scroll = layout === "legacy"
      ? node.querySelector("div.overflow-y-auto") : node.querySelector('[data-testid="chapter-list-scroll"]');
    const rows = [...node.querySelectorAll('[data-testid="chapter-row"]')];
    const target = rows[idx];
    if (!scroll || !target) return null;
    const port = clip(clip(bounds(scroll), bounds(node)), viewport);
    const hit = (el) => {
      const r = el.getBoundingClientRect();
      return within(r, port) && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    };
    const visible = rows.filter((row) => {
      const r = row.getBoundingClientRect();
      return Math.min(r.bottom, port.bottom) > Math.max(r.top, port.top) &&
        Math.min(r.right, port.right) > Math.max(r.left, port.left);
    });
    const full = rows.filter((row) => within(row.getBoundingClientRect(), port));
    const inspect = (row, index) => {
      const title = row.querySelector('[data-testid="chapter-title"]');
      const launcher = row.parentElement?.querySelector('[data-testid="chapter-actions-launcher"]');
      if (!title || title.textContent !== titles[index] || title.getAttribute("title") !== titles[index]) return null;
      const rowStyle = getComputedStyle(row);
      const titleStyle = getComputedStyle(title);
      const titleBox = title.getBoundingClientRect();
      const allowed = clip(port, { left: titleBox.left, right: titleBox.right,
        top: titleBox.top, bottom: titleBox.bottom });
      const suffix = index === 1 ? "East" : index === 2 ? "West" : "";
      let suffixVisible = null;
      const glyphs = [];
      if (title.childNodes.length === 1 && title.firstChild?.nodeType === Node.TEXT_NODE) {
        const range = document.createRange();
        range.selectNodeContents(title);
        for (const r of range.getClientRects()) {
          glyphs.push({ x: r.x, y: r.y, width: r.width, height: r.height,
            fullyVisible: within(r, allowed) });
        }
        if (suffix && title.textContent.endsWith(suffix)) {
          range.setStart(title.firstChild, title.textContent.length - suffix.length);
          const rects = [...range.getClientRects()];
          suffixVisible = rects.length > 0 && rects.every((r) => within(r, allowed));
        }
      }
      return { index, row: box(row), title: box(title), rowHit: hit(row),
        rowPadding: { top: parseFloat(rowStyle.paddingTop), bottom: parseFloat(rowStyle.paddingBottom),
          inlineStart: parseFloat(rowStyle.paddingInlineStart), inlineEnd: parseFloat(rowStyle.paddingInlineEnd) },
        titleLineHeight: parseFloat(titleStyle.lineHeight),
        titleFraction: titleBox.width / row.getBoundingClientRect().width,
        completeText: title.textContent === titles[index], suffixVisible, glyphs,
        launcher: launcher ? { ...box(launcher), hit: hit(launcher),
          distinct: !row.contains(launcher) && launcher.getBoundingClientRect().left >= row.getBoundingClientRect().right - 1,
          labelExact: launcher.getAttribute("aria-label") === "Actions for " + titles[index] } : null };
    };
    const add = node.querySelector('button[aria-label="Add chapter"]');
    const close = node.querySelector('button[aria-label="Close chapters"]');
    const header = add?.parentElement?.parentElement;
    const measureHeader = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { ...box(el), hit: within(r, viewport) &&
        el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
    };
    return { rail: box(node), header: header ? box(header) : null,
      add: measureHeader(add), close: measureHeader(close), rowCount: rows.length,
      actionCount: node.querySelectorAll('[data-testid="chapter-actions-launcher"]').length,
      inlineActionCount: node.querySelectorAll('[data-testid="move-chapter-up"]').length,
      scroll: { ...box(scroll), clientWidth: scroll.clientWidth, scrollWidth: scroll.scrollWidth,
        clientHeight: scroll.clientHeight, scrollHeight: scroll.scrollHeight, top: scroll.scrollTop },
      viewportWidth: innerWidth, viewportHeight: innerHeight, documentWidth: document.documentElement.scrollWidth,
      compactDrawer: !!node.closest('[data-compact-rail="true"]'),
      visibleCount: visible.length, fullyVisibleCount: full.length,
      target: inspect(target, idx),
      fullyVisibleRows: full.map((row) => inspect(row, rows.indexOf(row))) };
  }, { idx, titles, layout });
  check(measured && measured.target && measured.rowCount === titles.length &&
    measured.fullyVisibleRows.every(Boolean), "density fixture geometry unavailable");
  check(measured.target.completeText, "density title lost full text");
  if (layout === "legacy") {
    check(measured.actionCount === 0 && measured.inlineActionCount === titles.length,
      "legacy baseline layout differs");
  } else {
    check(measured.actionCount === titles.length && measured.inlineActionCount === 0, "density menu owner differs");
    check(measured.header?.height >= 44 && measured.add?.width >= 44 && measured.add?.height >= 44 && measured.add.hit,
      "density header target clipped");
    if (measured.close) check(measured.close.width >= 44 && measured.close.height >= 44 && measured.close.hit,
      "density close target clipped");
    check(measured.scroll.clientWidth >= measured.scroll.scrollWidth - 1 &&
      measured.documentWidth <= measured.viewportWidth + 1 && measured.fullyVisibleCount > 0,
      "density horizontal or empty scroll body");
    for (const row of [...measured.fullyVisibleRows, measured.target]) {
      check(row.row.width >= 44 && row.row.height >= 44 && row.rowHit && row.launcher?.width >= 44 &&
        row.launcher.height >= 44 && row.launcher.hit && row.launcher.distinct && row.launcher.labelExact &&
        row.title.width > 0 && row.rowPadding.top === 4 && row.rowPadding.bottom === 4 &&
        row.title.height <= row.titleLineHeight * 2 + 1, "density target or title overlap");
    }
    if (idx === 0) check(measured.target.row.height <= 48, "density short row too tall");
    if (idx === 1 || idx === 2) check(measured.target.suffixVisible === true, "density shared-prefix suffix clipped");
    check(measured.compactDrawer === (measured.viewportWidth < 700), "density drawer mode differs");
  }
  return measured;
}

async function walkDensity(browser, origin, size, theme, commit, layout) {
  const { context, page, violation } = await isolate(browser, origin, size, theme);
  let result;
  try {
    const observedBuild = await openSyntheticLibrary(page, origin, commit, theme, size);
    const seed = await page.evaluate(async ({ titles, body }) => {
      const empty = await window.studio.books.listWithIssues();
      if (!empty.ok || empty.data.books.length || empty.data.bookReadIssues.length) return null;
      const book = await window.studio.books.create({ title: "Synthetic chapter density fixture" });
      if (!book.ok) return null;
      const ids = [];
      for (const title of titles) {
        const created = await window.studio.chapters.create(book.data.id, { title, content: body });
        if (!created.ok || created.data.title !== title || created.data.content !== body) return null;
        ids.push(created.data.id);
      }
      return { bookId: book.data.id, ids };
    }, { titles: DENSITY_TITLES, body: DENSITY_BODY });
    check(seed && seed.ids.length === DENSITY_TITLES.length, "density fixture refused");
    const before = await readBook(page, seed.bookId);
    equal(before.map(({ title, id, content }) => ({ title, id, content })),
      DENSITY_TITLES.map((title, index) => ({ title, id: seed.ids[index], content: DENSITY_BODY })), "density fixture changed");
    await page.reload();
    await page.getByTestId("library-view").waitFor();
    const card = page.getByTestId("book-card").filter({ has: page.getByRole("heading", {
      name: "Synthetic chapter density fixture", exact: true }) });
    check(await page.getByTestId("book-card").count() === 1 && await card.count() === 1, "density book scope");
    await card.click();
    await page.getByTestId("workspace-view").waitFor();
    const rail = page.locator('[data-testid="chapter-rail"]:visible');
    const small = size.width < 700;
    const openRail = async () => {
      if (small && !(await rail.isVisible())) await page.getByTestId("mobile-chapters").click();
      await rail.waitFor();
      check(await rail.count() === 1, "density ambiguous rail");
    };
    const row = (idx) => rail.locator('[data-testid="chapter-row"][data-chapter-id="' + seed.ids[idx] + '"]');
    await openRail();
    const probes = [];
    for (const idx of [0, 1, 2, 10, 21]) {
      const target = row(idx);
      await target.scrollIntoViewIfNeeded();
      const measured = await measureRail(rail, idx, DENSITY_TITLES, layout);
      if (layout !== "legacy") {
        await target.focus();
        const launch = rail.locator('[data-testid="chapter-actions-launcher"][data-chapter-id="' + seed.ids[idx] + '"]');
        const handle = await launch.elementHandle();
        try {
          await page.keyboard.press("Tab");
          await exactFocus(page, handle);
          const visit = await actionWindow(page, rail, seed.ids[idx], DENSITY_TITLES[idx]);
          try { await dismissActions(page, visit.dialog, visit.owner); } finally { await visit.owner.dispose(); }
        } finally { await handle?.dispose(); }
      }
      probes.push(measured);
    }
    check(probes[0].scroll.top <= 1 && probes[4].scroll.top > probes[0].scroll.top &&
      probes[4].scroll.scrollHeight - probes[4].scroll.clientHeight - probes[4].scroll.top <= 16,
      "density no complete scroll traversal");
    // Jump from a late chapter to the exact two earlier adjacent accessible names.
    for (const [idx, key] of [[21, "pointer"], [1, "keyboard"], [2, "pointer"]]) {
      await openRail();
      const target = row(idx);
      const expected = DENSITY_TITLES[idx];
      const named = rail.getByRole("button", { name: (idx + 1) + " " + expected + " 6 words", exact: true });
      check(await named.count() === 1 && await named.evaluate((node, id) => node.getAttribute("data-chapter-id") === id,
        seed.ids[idx]), "density accessible chapter name differs");
      await target.scrollIntoViewIfNeeded();
      if (key === "keyboard") {
        await named.focus();
        await page.keyboard.press("Enter");
      } else await named.click();
      if (small) await rail.waitFor({ state: "hidden" });
      await waitTitle(page, expected);
      await openRail();
      check(await row(idx).getAttribute("aria-current") === "page", "density wrong selected chapter");
      if (small) await rail.getByRole("button", { name: "Close chapters", exact: true }).click();
    }
    equal(await readBook(page, seed.bookId), before, "density navigation changed storage");
    result = { size, theme, layout, observedBuild, probes, exactNavigation: true };
  } finally { await context.close(); }
  check(!violation.blocked, "refused outbound, popup or download");
  check(!violation.pageError, "unhandled synthetic page error");
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.length === 0 ? "actions-only" : args.length === 1 && args[0] === "--legacy-baseline"
    ? "legacy-baseline" : args.length === 1 && args[0] === "--post-density" ? "post-density" : null;
  check(mode, "invalid gate arguments");
  check(process.platform === "linux", "this gate targets hosted Linux Chromium, not native");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  check(/^[a-f0-9]{40}$/.test(commit) && clean() && (!process.env.GITHUB_SHA || process.env.GITHUB_SHA === commit),
    "exact clean source required");
  const build = await captureBuild();
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let browser;
  let browserVersion;
  const actions = [];
  const density = [];
  try {
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    const origin = "http://127.0.0.1:" + server.address().port;
    for (const size of SIZES) {
      for (const theme of THEMES) {
        if (mode !== "legacy-baseline") actions.push(await walk(browser, origin, size, theme, commit));
        if (mode !== "actions-only") density.push(await walkDensity(browser, origin, size, theme, commit,
          mode === "legacy-baseline" ? "legacy" : "density"));
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  check((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source/build changed while testing");
  check(actions.length === (mode === "legacy-baseline" ? 0 : 10) &&
    density.length === (mode === "actions-only" ? 0 : 10), "incomplete matrix");
  console.log(JSON.stringify({
    commit, tree, buildDigest: build.digest, browserVersion, mode,
    buildProvenance: "Caller-supplied already-built checkout, exact digest and embedded full web commit checked; no independent binary-to-commit attestation",
    surface: "Synthetic web Chromium on Linux; touch drag, native iOS and Electron not qualified",
    densityFixtureDigest: sha256(JSON.stringify({ titles: DENSITY_TITLES, content: DENSITY_BODY })),
    viewportThemes: SIZES.flatMap((size) => THEMES.map((theme) => ({ size, theme }))),
    actions, density
  }, null, 2));
}

try { await main(); }
catch (error) {
  // Only this script's fixed assertion labels are exposed. Host/browser errors can contain paths,
  // response URLs or unexpected text; emit a finite generic failure and never a partial receipt.
  console.error(error instanceof CaptureAssertion ? error.message : "Chapter interaction gate: host or browser operation refused");
  process.exitCode = 1;
}

