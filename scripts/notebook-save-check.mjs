#!/usr/bin/env node
/**
 * Supplemental JMC-158 real Notebook Save and cold-page reopen acceptance.
 * After an exact clean web build: node scripts/notebook-save-check.mjs --synthetic-only
 * New disposable Chromium storage in each case. No baselines, native/device or provider proof.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";

const root = resolve(new URL("..", import.meta.url).pathname);
const dist = resolve(root, "apps", "web", "dist");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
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

class Refusal extends Error {}
function check(condition, reason) { if (!condition) throw new Refusal(reason); }
const SIZE = [{ width: 393, height: 852 }, { width: 1440, height: 900 }];
const THEMES = ["light", "dark"];
const ORIGINAL = "Synthetic Notebook before save";
const TITLE = "Synthetic Notebook after save";
const DESCRIPTION = "A fictional crossing, with exact saved notes.";
const GENRES = ["Journal", "Literary fiction"];
const INFLUENCES = ["Synthetic archive", "Reference map"];
const OUTLINE = "The ferry leaves. The map is found. The ferry returns.";
const ARC = { overview: "The ferry departs.", keyMoments: "A first letter.", openQuestions: "Who sent it?" };
const CHARACTER = { name: "Ada Vale", role: "Pilot", description: "Keeps the crossing safe.", motivations: "Find the letter.", notes: "Carries a worn map." };
const NOTE = "Fictional reference: departure is at dawn.";
const CHAPTER = "Synthetic chapter";
const BODY = "Synthetic manuscript text stays unchanged.\n";

async function identity(page, commit) {
  const ok = await page.evaluate(async (expected) => {
    if (window.studio?.platform !== "web") return false;
    const info = await window.studio.app.info();
    return info.ok && info.data.target === "web" && info.data.platform === "web" && info.data.commit === expected;
  }, commit);
  check(ok, "embedded-build");
}

async function read(page, bookId) {
  return page.evaluate(async (id) => {
    if (window.studio.platform !== "web") throw new Error("not synthetic browser");
    const listing = await window.studio.books.listWithIssues();
    const opened = await window.studio.books.open(id);
    const conflicts = await window.studio.conflicts.list(id);
    const connections = await window.studio.connections.list();
    if (!listing.ok || listing.data.bookReadIssues.length || listing.data.books.length !== 1 ||
        listing.data.books[0]?.id !== id || listing.data.books[0]?.chapterCount !== 1 ||
        !opened.ok || opened.data.chapterReadIssues.length || opened.data.book.id !== id ||
        opened.data.chapters.length !== 1 || listing.data.books[0]?.title !== opened.data.book.title ||
        !conflicts.ok || conflicts.data.length || !connections.ok || connections.data.length) {
      throw new Error("synthetic library read refused");
    }
    return opened.data;
  }, bookId);
}

const nameButton = (dialog, name) => dialog.getByRole("button", { name, exact: true });
const namedText = (dialog, name) => dialog.getByRole("textbox", { name, exact: true });

async function openNotebook(page) {
  const direct = page.getByTestId("open-story-bible");
  if (await direct.count() === 1 && await direct.isVisible()) await direct.click();
  else {
    const launchers = ["open-book-tools", "mobile-more"];
    let found = false;
    for (const name of launchers) {
      const button = page.getByTestId(name);
      if (await button.count() === 1 && await button.isVisible()) {
        await button.click();
        found = true;
        break;
      }
    }
    check(found, "notebook-launcher");
    const more = page.getByRole("dialog", { name: "More", exact: true });
    await more.waitFor({ state: "visible" });
    await more.getByTestId("more-story-bible").click();
    await more.waitFor({ state: "hidden" });
  }
  const dialog = page.getByRole("dialog", { name: "Notebook", exact: true });
  await dialog.waitFor({ state: "visible" });
  check(await page.locator('[role="dialog"]:visible').count() === 1, "notebook-single-window");
  return dialog;
}

async function field(locator, value, fill) {
  if (fill) await locator.fill(value);
  check(await locator.inputValue() === value, "notebook-field");
}

async function visitFields(page, notebook, fill) {
  await nameButton(notebook, "Overview").click();
  await field(notebook.getByLabel("Title", { exact: true }), TITLE, fill);
  await field(namedText(notebook, "What it is about"), DESCRIPTION, fill);
  await field(notebook.getByLabel("Genres", { exact: true }), GENRES.join(", "), fill);
  await field(notebook.getByLabel("Influences", { exact: true }), INFLUENCES.join(", "), fill);
  await nameButton(notebook, "Structure").click();
  await field(notebook.getByPlaceholder("A crossing at low tide. Two sisters, one letter, and the town that remembers."), OUTLINE, fill);
  await nameButton(notebook, "beginning").click();
  await field(namedText(notebook, "Overview"), ARC.overview, fill);
  await field(namedText(notebook, "Key moments"), ARC.keyMoments, fill);
  await field(namedText(notebook, "Open questions"), ARC.openQuestions, fill);

  await nameButton(notebook, "People").click();
  if (fill) await nameButton(notebook, "Add character").click();
  else await nameButton(notebook, "Edit character " + CHARACTER.name).click();
  const profile = page.getByRole("dialog", { name: "Character profile", exact: true });
  await profile.waitFor({ state: "visible" });
  check(await page.locator('[role="dialog"]:visible').count() === 1, "profile-single-window");
  await field(profile.getByPlaceholder("Name", { exact: true }), CHARACTER.name, fill);
  await field(profile.getByPlaceholder("Role", { exact: true }), CHARACTER.role, fill);
  await field(profile.getByPlaceholder("Who they are, what they want, what they hide"), CHARACTER.description, fill);
  await nameButton(profile, "Motivation & notes").click();
  await field(namedText(profile, "Motivations of character 1"), CHARACTER.motivations, fill);
  await field(namedText(profile, "Notes of character 1"), CHARACTER.notes, fill);
  await nameButton(profile, "Done editing").click();
  await profile.waitFor({ state: "hidden" });
  await notebook.waitFor({ state: "visible" });
  const roster = nameButton(notebook, "Edit character " + CHARACTER.name);
  await roster.waitFor({ state: "visible" });
  const characterId = await roster.getAttribute("data-character-id");
  check(/^char_[A-Za-z0-9-]{6,128}$/.test(characterId ?? ""), "character-id");

  await nameButton(notebook, "Notes").click();
  if (fill) await nameButton(notebook, "Add note").click();
  await field(namedText(notebook, "Note 1"), NOTE, fill);
  const importance = notebook.getByRole("combobox", { name: "Importance of note 1", exact: true });
  if (fill) await importance.selectOption("high");
  check(await importance.inputValue() === "high", "note-importance");
  await nameButton(notebook, "Overview").click();
  await field(namedText(notebook, "What it is about"), DESCRIPTION, false);
  return characterId;
}

function assertSaved(before, after, characterId) {
  const book = after.book;
  check(book.title === TITLE && book.description === DESCRIPTION && isDeepStrictEqual(book.genres, GENRES) &&
    isDeepStrictEqual(book.influences, INFLUENCES) && book.outline === OUTLINE, "overview-structure-readback");
  check(isDeepStrictEqual(book.storyArc, { ...before.book.storyArc, beginning: ARC }), "story-arc-readback");
  check(isDeepStrictEqual(book.characters, [{ id: characterId, ...CHARACTER }]), "character-readback");
  const note = book.memories[0];
  check(book.memories.length === 1 && /^mem_[A-Za-z0-9-]{6,128}$/.test(note?.id ?? "") &&
    note.text === NOTE && note.importance === "high" && Number.isFinite(Date.parse(note.createdAt)) &&
    Number.isFinite(Date.parse(note.updatedAt)), "note-readback");
  const edited = new Set(["title", "description", "genres", "influences", "outline", "storyArc", "characters", "memories", "updatedAt"]);
  const unedited = (value) => Object.fromEntries(Object.entries(value).filter(([key]) => !edited.has(key)));
  check(isDeepStrictEqual(unedited(before.book), unedited(book)) && isDeepStrictEqual(before.chapters, after.chapters) &&
    Number.isFinite(Date.parse(book.updatedAt)), "unrelated-book-and-chapters");
}

async function walk(browser, origin, size, theme, commit) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme, serviceWorkers: "block", deviceScaleFactor: 1 });
  let refusedOutbound = false;
  let page;
  let creatingPage = false;
  try {
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === origin) await route.continue();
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
    await newPage();
    await page.getByTestId("web-welcome").waitFor();
    await identity(page, commit);
    await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();
    const fixture = await page.evaluate(async ({ title, chapter, body }) => {
      const empty = await window.studio.books.listWithIssues();
      if (!empty.ok || empty.data.books.length || empty.data.bookReadIssues.length) throw new Error("not empty");
      const made = await window.studio.books.create({ title });
      if (!made.ok) throw new Error("seed refused");
      const added = await window.studio.chapters.create(made.data.id, { title: chapter, content: body });
      if (!added.ok) throw new Error("chapter refused");
      return { bookId: made.data.id, chapterId: added.data.id };
    }, { title: ORIGINAL, chapter: CHAPTER, body: BODY });
    // Re-render the actual library after the synthetic seed; no UI action is mocked.
    await page.reload();
    await page.getByTestId("library-view").waitFor();
    const seed = await read(page, fixture.bookId);
    const chapter = seed.chapters[0];
    check(seed.book.title === ORIGINAL && !seed.book.characters.length && !seed.book.memories.length &&
      chapter.id === fixture.chapterId && chapter.title === CHAPTER && chapter.content === BODY &&
      Number.isSafeInteger(chapter.version) && chapter.version > 0 && /^[a-f0-9]{64}$/.test(chapter.hash), "seed-readback");
    const card = page.getByTestId("book-card");
    check(await card.count() === 1, "one-book-card");
    await card.getByRole("heading", { name: ORIGINAL, exact: true }).waitFor();
    await card.click();
    await page.getByTestId("workspace-view").waitFor();
    const before = await read(page, fixture.bookId);
    check(isDeepStrictEqual(before.chapters, seed.chapters) && before.book.id === seed.book.id &&
      before.book.title === ORIGINAL && !before.book.characters.length && !before.book.memories.length, "workspace-seed-owner");
    let notebook = await openNotebook(page);
    const characterId = await visitFields(page, notebook, true);
    check(isDeepStrictEqual(await read(page, fixture.bookId), before), "draft-before-save");
    await nameButton(notebook, "Save changes").click();
    await notebook.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: TITLE, exact: true }).waitFor();
    const saved = await read(page, fixture.bookId);
    assertSaved(before, saved, characterId);
    check(!refusedOutbound, "outbound");

    // Destroy the old page/React/bridge owner; only the disposable browser's actual storage is retained.
    await page.close();
    page = undefined;
    await newPage();
    await page.getByTestId("library-view").waitFor();
    await identity(page, commit);
    await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
    check(isDeepStrictEqual(await read(page, fixture.bookId), saved), "cold-saved-book");
    const reopened = page.getByTestId("book-card");
    check(await reopened.count() === 1, "cold-one-book-card");
    await reopened.getByRole("heading", { name: TITLE, exact: true }).waitFor();
    await reopened.click();
    await page.getByTestId("workspace-view").waitFor();
    await page.getByRole("heading", { name: TITLE, exact: true }).waitFor();
    notebook = await openNotebook(page);
    check(await visitFields(page, notebook, false) === characterId, "cold-character-id");
    await nameButton(notebook, "Cancel").click();
    await notebook.waitFor({ state: "hidden" });
    check(isDeepStrictEqual(await read(page, fixture.bookId), saved), "cold-dialog-no-write");
    check(!refusedOutbound, "outbound");
  } finally { await context.close(); }
  check(!refusedOutbound, "outbound");
}

async function main() {
  check(JSON.stringify(process.argv.slice(2)) === JSON.stringify(["--synthetic-only"]), "explicit-synthetic-only");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  check(/^[a-f0-9]{40}$/.test(commit) && /^[a-f0-9]{40}$/.test(tree) && clean(), "clean-source");
  const build = await captureBuild();
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let browser;
  let complete = 0;
  try {
    browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"] });
    for (const size of SIZE) for (const theme of THEMES) {
      await walk(browser, "http://127.0.0.1:" + server.address().port, size, theme, commit);
      complete++;
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  check(complete === 4 && (await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source-build-complete");
  console.log(JSON.stringify({ status: "passed", commit, tree, buildDigest: build.digest, cases: complete, native: "NOT_RUN" }));
}
main().catch((error) => {
  console.error("[notebook-save-check]", error instanceof Refusal ? error.message : "synthetic acceptance failed");
  process.exitCode = 1;
});
