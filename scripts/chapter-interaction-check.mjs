#!/usr/bin/env node
/**
 * Manual supplemental synthetic chapter/editor action gate. No credentials, user files,
 * provider, mic, screenshots, baseline updates, or native claims. Requires an already
 * built, exact clean selected checkout; run with node scripts/chapter-interaction-check.mjs.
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
const SIZES = [{ width: 320, height: 568 }, { width: 393, height: 852 }, { width: 1440, height: 900 }];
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

function check(condition, label) {
  if (!condition) throw new Error("Chapter interaction gate: " + label);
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

async function walk(browser, origin, size, colorScheme) {
  const context = await browser.newContext({
    viewport: size, colorScheme, reducedMotion: "reduce", deviceScaleFactor: 1,
    serviceWorkers: "block", hasTouch: size.width < 700
  });
  let blocked = false;
  const steps = [];
  let receipt;
  try {
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === origin) await route.continue();
      else { blocked = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { blocked = true; socket.close(); });
    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT);
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.getByTestId("web-welcome").waitFor();
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();

    // Only preparation uses API writes. All later chapter mutations are ordinary UI actions.
    const seed = await page.evaluate(async () => {
      if (!window.studio) throw new Error("No isolated Studio library");
      const existing = await window.studio.books.list();
      if (!existing.ok || existing.data.length !== 0) throw new Error("Isolated synthetic library is not empty");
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
          (rows.length < 2 || rows[0].parentElement?.querySelector('[data-testid="move-chapter-down"]')?.disabled === false);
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
      const target = item(id).getByTestId("move-chapter-" + direction);
      // Hover is an ordinary desktop reveal; touch controls are normally visible.
      if (!small) await row(id).hover();
      check(await target.isEnabled(), "move control disabled unexpectedly");
      await target.click();
    };
    const settled = async (expected) => {
      await railOrder(expected.map((chapter) => chapter.id));
      return waitRead(page, seed.bookId, expected);
    };
    await openBook();
    await railOrder([a, b, c]);
    check(await item(a).getByTestId("move-chapter-up").isDisabled(), "top boundary enabled");
    check(await item(c).getByTestId("move-chapter-down").isDisabled(), "bottom boundary enabled");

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
        rows[1]?.parentElement?.querySelector('[data-testid="move-chapter-up"]')?.disabled === false;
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
    const del = item(added.id).getByTestId("delete-chapter");
    if (!small) await row(added.id).hover();
    await del.click();
    const dialog = page.getByRole("dialog", { name: "Delete this chapter?", exact: true });
    await dialog.waitFor();
    check((await dialog.textContent()).includes("Chapter 4"), "delete targeted wrong chapter");
    await page.keyboard.press("Control+Alt+ArrowDown");
    await dialog.getByRole("button", { name: "Keep chapter", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    equal(await readBook(page, seed.bookId), stored, "cancel/blocked shortcut mutated storage");
    await page.waitForFunction((id) => document.activeElement?.getAttribute("data-testid") === "delete-chapter" &&
      document.activeElement.closest('[data-testid="chapter-item"]')?.querySelector('[data-testid="chapter-row"]')?.getAttribute("data-chapter-id") === id,
    added.id, { timeout: TIMEOUT });
    steps.push("delete-cancel");

    // Explicitly delete only this newly created synthetic chapter.
    if (!small) await row(added.id).hover();
    await del.click();
    await dialog.waitFor();
    check((await dialog.textContent()).includes("Chapter 4"), "delete target changed");
    await dialog.getByRole("button", { name: "Delete chapter", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const survivors = stored.filter((chapter) => chapter.id !== added.id);
    next = await waitRead(page, seed.bookId, survivors);
    equal(next, survivors, "intentional delete altered survivors");
    if (small) {
      await rail.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "mobile-chapters",
        null, { timeout: TIMEOUT });
    }
    steps.push("delete-confirm");

    await openBook();
    await railOrder(survivors.map((chapter) => chapter.id));
    equal(await readBook(page, seed.bookId), survivors, "cold page readback differs");
    await closeRail();
    await select(a, "Alpha renamed");
    equal(await editor.locator(".cm-line").first().textContent(), "Alpha harbor.", "reopened rendered manuscript");
    steps.push("cold-read");
    receipt = { size, colorScheme, steps, survivors: survivors.map(({ order, version, hash }) => ({ order, version, hash })) };
  } finally {
    await context.close();
  }
  check(!blocked, "refused non-loopback request");
  return receipt;
}

async function main() {
  check(process.argv.length === 2, "unexpected arguments");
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
  const results = [];
  try {
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    const origin = "http://127.0.0.1:" + server.address().port;
    for (const size of SIZES) {
      for (const scheme of ["light", "dark"]) results.push(await walk(browser, origin, size, scheme));
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  check((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source/build changed while testing");
  check(results.length === 6, "incomplete matrix");
  console.log(JSON.stringify({
    commit, tree, buildDigest: build.digest,
    buildProvenance: "Caller-supplied already-built checkout; exact digest retained, no independent binary-to-commit attestation",
    surface: "Synthetic web Chromium on Linux; touch drag, native iOS and Electron not qualified",
    results
  }, null, 2));
}

await main();
