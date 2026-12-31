#!/usr/bin/env node
/**
 * Supplemental editor-only synthetic capture. Never reads or writes visual baselines.
 * Run only after a clean, exact web build: node scripts/editor-visual-capture.mjs --capture-only
 * No native keyboard/VoiceOver, provider, real author data, or production release claim.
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
const OUTPUT = resolve(root, "editor-visual-capture-output");
const SIZES = [
  { width: 1440, height: 900 },
  { width: 393, height: 852 },
  { width: 320, height: 568 },
  { width: 852, height: 393 }
];
const VIEWS = ["initial", "focused-selection", "typed-undo-redo", "resized-draft", "middle-scroll", "end-scroll"];
const FIRST = "EDITOR FIRST ANCHOR";
const MID = "EDITOR MIDDLE ANCHOR";
const END = "EDITOR END ANCHOR";
const MARKER = " EDITED W03";
const filler = Array.from({ length: 80 }, (_, i) =>
  `Synthetic paragraph ${String(i + 1).padStart(2, "0")}: The imagined ferry crossed the quiet inlet. The keeper counted the lanterns and wrote a note for the morning.`
);
const BODY = [FIRST, ...filler.slice(0, 40), MID, ...filler.slice(40), END, ""].join("\n\n").replace(/\n\n$/, "\n");
const EDITED = BODY.replace(FIRST, FIRST + MARKER);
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

async function anchorEvidence(page, text) {
  return page.evaluate((text) => {
    const editor = document.querySelector('[data-testid="manuscript-text"]');
    const outer = editor?.closest("main > section.thin-scroll");
    const inner = editor?.closest(".cm-scroller");
    const line = editor && [...editor.querySelectorAll(".cm-line")].find((node) => node.textContent === text);
    const scroll = { outer: outer?.scrollTop ?? null, inner: inner?.scrollTop ?? null, windowY: scrollY };
    const evidence = { visible: false, fragments: 0, scroll, focused: document.activeElement === editor,
      selection: getSelection()?.toString() ?? "", collapsed: getSelection()?.isCollapsed ?? false,
      caretPrefix: null };
    if (!editor || !outer || !inner || !line) return { ...evidence, diagnostic: {
      reason: "missing editor, scrollport or realized line",
      editor: Boolean(editor), outer: Boolean(outer), inner: Boolean(inner), line: Boolean(line),
      realizedLines: editor?.querySelectorAll(".cm-line").length ?? 0
    } };
    const clip = [outer, inner].reduce((bounds, port) => {
      const rect = port.getBoundingClientRect();
      return { left: Math.max(bounds.left, rect.left + port.clientLeft),
        top: Math.max(bounds.top, rect.top + port.clientTop),
        right: Math.min(bounds.right, rect.left + port.clientLeft + port.clientWidth),
        bottom: Math.min(bounds.bottom, rect.top + port.clientTop + port.clientHeight) };
    }, { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    const selection = getSelection();
    if (selection?.isCollapsed && selection.anchorNode && line.contains(selection.anchorNode)) {
      const caret = document.createRange();
      caret.setStart(line, 0);
      caret.setEnd(selection.anchorNode, selection.anchorOffset);
      evidence.caretPrefix = caret.toString();
    }
    const fragments = [];
    const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      if (!node.nodeValue?.length) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const positive = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
      if (positive.length === 0) return { ...evidence, diagnostic: {
        reason: "text node has no positive layout fragment", clip
      } };
      fragments.push(...positive);
    }
    evidence.fragments = fragments.length;
    let blocked = null;
    evidence.visible = fragments.length > 0 && fragments.every((rect) => {
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const inside = rect.left >= clip.left && rect.top >= clip.top && rect.right <= clip.right && rect.bottom <= clip.bottom;
      const reachable = !!hit && line.contains(hit);
      if (!inside || !reachable) blocked = {
        inside, reachable, fragment: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        hitPresent: Boolean(hit)
      };
      return inside && reachable;
    });
    return evidence.visible ? evidence : { ...evidence, diagnostic: {
      reason: fragments.length === 0 ? "no positive layout fragments" : "fragment clipped or obstructed",
      clip, blocked
    } };
  }, text);
}

async function waitAnchor(page, text, stage, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let evidence;
  do {
    evidence = await anchorEvidence(page, text);
    if (evidence.visible) return evidence;
    // Bounded condition polling; no DOM scroll or hidden locator fallback.
    await page.waitForTimeout(16);
  } while (Date.now() < deadline);
  const metadata = {
    visible: evidence.visible, fragments: evidence.fragments, scroll: evidence.scroll,
    focused: evidence.focused, collapsed: evidence.collapsed,
    selectionLength: evidence.selection.length, caretPrefixLength: evidence.caretPrefix?.length ?? null,
    diagnostic: evidence.diagnostic
  };
  throw new Error(`editor anchor not visible: ${JSON.stringify({ stage, viewport: page.viewportSize(), evidence: metadata })}`);
}

async function savedBody(page, fixture) {
  return page.evaluate(async ({ bookId, chapterId }) => {
    const opened = await window.studio.books.open(bookId);
    if (!opened.ok) throw new Error("synthetic saved book read refused");
    const chapter = opened.data.chapters.find((item) => item.id === chapterId);
    if (!chapter) throw new Error("synthetic saved chapter missing");
    if (!Number.isSafeInteger(chapter.version) || chapter.version < 0 ||
        typeof chapter.hash !== "string" || !/^[a-f0-9]{64}$/.test(chapter.hash)) {
      throw new Error("synthetic saved chapter version/hash missing");
    }
    return { content: chapter.content, version: chapter.version, hash: chapter.hash };
  }, fixture);
}

async function wheelToAnchor(page, text) {
  const port = page.locator("main > section.thin-scroll");
  const rect = await port.boundingBox();
  assert(rect && rect.width > 0 && rect.height > 0, "editor scrollport missing");
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  for (let step = 0; step < 180; step++) {
    const evidence = await anchorEvidence(page, text);
    if (evidence.visible) return evidence;
    await page.mouse.wheel(0, Math.max(64, Math.floor(rect.height * 0.55)));
    await page.waitForTimeout(32);
  }
  throw new Error("editor anchor not reached by ordinary wheel scrolling");
}

async function walk(browser, port, size) {
  const context = await browser.newContext({ viewport: size, colorScheme: "light",
    serviceWorkers: "block", deviceScaleFactor: 1 });
  const origin = `http://127.0.0.1:${port}`;
  let refusedOutbound = false;
  const shots = [];
  let saved;
  try {
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === origin) await route.continue();
      else { refusedOutbound = true; await route.abort(); }
    });
    await context.routeWebSocket("**/*", (socket) => { refusedOutbound = true; socket.close(); });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.getByTestId("web-welcome").waitFor();
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();
    // Existing capture-only fixture pattern: a fresh browser-storage book and synthetic chapter.
    const fixture = await page.evaluate(async (body) => {
      const empty = await window.studio.books.listWithIssues();
      if (!empty.ok || empty.data.books.length !== 0 || empty.data.bookReadIssues.length !== 0) {
        throw new Error("synthetic editor library was not empty before seeding");
      }
      const book = await window.studio.books.create({ title: "Synthetic Editor Visual Check" });
      if (!book.ok) throw new Error("synthetic book refused");
      const chapter = await window.studio.chapters.create(book.data.id, { title: "Editor anchors", content: body });
      if (!chapter.ok || chapter.data.content !== body) throw new Error("synthetic chapter seed refused or changed");
      return { bookId: book.data.id, chapterId: chapter.data.id };
    }, BODY);
    await page.reload();
    await page.getByTestId("library-view").waitFor();
    // The Library view mounts with a loading skeleton before its asynchronous list returns.
    // Prove the restored one-book fixture through the same listing API, then await its rendered card.
    const restored = await page.evaluate(async ({ bookId }) => {
      const listing = await window.studio.books.listWithIssues();
      if (!listing.ok) return false;
      return listing.data.books.length === 1 && listing.data.bookReadIssues.length === 0 &&
        listing.data.books[0]?.id === bookId && listing.data.books[0]?.title === "Synthetic Editor Visual Check" &&
        listing.data.books[0]?.chapterCount === 1;
    }, fixture);
    assert(restored, "restored synthetic editor book listing differs");
    const bookCards = page.getByTestId("book-card");
    const bookCard = bookCards.filter({ has: page.getByRole("heading", { name: "Synthetic Editor Visual Check", exact: true }) });
    await bookCard.waitFor({ state: "visible" });
    assert(await bookCards.count() === 1 && await bookCard.count() === 1 &&
      await page.getByTestId("book-issue-card").count() === 0, "unexpected book fixture count");
    await bookCard.click();
    await page.getByTestId("workspace-view").waitFor();
    await page.getByRole("heading", { name: "Synthetic Editor Visual Check", exact: true }).waitFor({ state: "visible" });
    const toggle = page.getByTestId("mobile-chapters");
    if (await toggle.isVisible()) await toggle.click();
    const row = page.locator('[data-testid="chapter-row"]:visible').filter({ has: page.getByText("Editor anchors", { exact: true }) });
    await row.waitFor({ state: "visible" });
    assert(await row.count() === 1, "synthetic chapter selector ambiguous");
    await row.click();
    const closeChapters = page.getByRole("button", { name: "Close chapters", exact: true });
    if (await closeChapters.isVisible()) await closeChapters.click();
    const editor = page.getByTestId("manuscript-text");
    await editor.waitFor({ state: "visible" });
    const handle = await editor.elementHandle();
    assert(handle, "editor handle missing");
    const sameEditor = () => page.evaluate((node) => node === document.querySelector('[data-testid="manuscript-text"]'), handle);
    const shot = async (view, evidence) => {
      assert(!refusedOutbound, "editor capture attempted outbound connection");
      const viewport = page.viewportSize();
      shots.push({ view, viewport, evidence, png: await page.screenshot({ animations: "disabled", caret: "initial" }) });
    };

    const initial = await waitAnchor(page, FIRST, "initial");
    assert(initial.scroll.outer === 0 && initial.scroll.inner === 0 && initial.scroll.windowY === 0, "initial editor scrolled");
    const initialSaved = await savedBody(page, fixture);
    assert(initialSaved.content === BODY, "initial saved text differs");
    await shot("initial", initial);
    const firstLine = editor.locator(".cm-line").filter({ hasText: /^EDITOR FIRST ANCHOR$/ });
    assert(await firstLine.count() === 1, "first editor line is ambiguous");
    await firstLine.click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Shift+End");
    const selection = await waitAnchor(page, FIRST, "focused-selection");
    assert(selection.focused && selection.selection === FIRST, "ordinary editor selection not exact");
    await shot("focused-selection", selection);

    await page.keyboard.press("End");
    await page.keyboard.insertText(MARKER);
    await waitAnchor(page, FIRST + MARKER, "typed");
    await page.keyboard.press("Control+z");
    await waitAnchor(page, FIRST, "undo");
    await page.keyboard.press("Control+Shift+z");
    const edited = await waitAnchor(page, FIRST + MARKER, "redo");
    assert(edited.focused && edited.collapsed && edited.caretPrefix === FIRST + MARKER &&
      await sameEditor(), "editor identity or actual caret lost during typing");
    await shot("typed-undo-redo", edited);

    const resizedTo = size.width >= 700 ? { width: 393, height: 852 } : { width: 1440, height: 900 };
    await page.setViewportSize(resizedTo);
    const resized = await waitAnchor(page, FIRST + MARKER, "resized-draft");
    assert(resized.focused && resized.collapsed && resized.caretPrefix === FIRST + MARKER &&
      await sameEditor(), "resize remounted editor or lost caret/draft");
    await shot("resized-draft", resized);
    await page.setViewportSize(size);
    await waitAnchor(page, FIRST + MARKER, "returned-viewport");
    assert(await sameEditor(), "return resize remounted editor");
    await page.keyboard.press("Control+s");
    const deadline = Date.now() + 10000;
    while ((await savedBody(page, fixture)).content !== EDITED) {
      if (Date.now() >= deadline) throw new Error("checked editor saved readback differs");
      await page.waitForTimeout(25);
    }
    const middle = await wheelToAnchor(page, MID);
    assert((middle.scroll.outer > 0 || middle.scroll.inner > 0) && middle.scroll.windowY === 0 &&
      await sameEditor(), "middle scroll or editor identity differs");
    await shot("middle-scroll", middle);
    await page.keyboard.press("Control+End");
    const end = await waitAnchor(page, END, "end-scroll");
    assert(end.focused && (end.scroll.outer > 0 || end.scroll.inner > 0) && end.scroll.windowY === 0 &&
      await sameEditor(), "end caret/scroll or editor identity differs");
    const finalSaved = await savedBody(page, fixture);
    assert(finalSaved.content === EDITED && finalSaved.version > initialSaved.version &&
      finalSaved.hash !== initialSaved.hash, "final checked saved body/version/hash differs");
    saved = {
      initial: { version: initialSaved.version, chapterHash: initialSaved.hash, bodySha256: sha256(initialSaved.content) },
      final: { version: finalSaved.version, chapterHash: finalSaved.hash, bodySha256: sha256(finalSaved.content) }
    };
    await shot("end-scroll", end);
    assert(JSON.stringify(shots.map((item) => item.view)) === JSON.stringify(VIEWS), "editor capture count differs");
  } finally {
    await context.close();
  }
  assert(!refusedOutbound, "editor capture attempted outbound connection");
  assert(saved, "saved readback receipt missing");
  return { shots, saved };
}

async function main() {
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--capture-only"])) throw new Error("explicit --capture-only required");
  const commit = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const clean = () => git("status", "--porcelain", "--untracked-files=no") === "";
  if (!/^[a-f0-9]{40}$/.test(commit) || !clean() || (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit)) {
    throw new Error("editor capture requires exact clean selected commit");
  }
  const build = await captureBuild();
  await mkdir(OUTPUT, { mode: 0o700 });
  if (await realpath(OUTPUT) !== OUTPUT) throw new Error("unexpected editor capture output");
  const server = serveCapture(build.assets);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let browser;
  let browserVersion;
  const captures = [];
  const saved = [];
  let total = 0;
  try {
    browser = await chromium.launch({ args: ["--disable-background-networking"] });
    browserVersion = browser.version();
    for (const size of SIZES) {
      const result = await walk(browser, server.address().port, size);
      saved.push({ size, ...result.saved });
      for (const { view, viewport, evidence, png } of result.shots) {
        const name = `${size.width}x${size.height}-${view}.png`;
        assert(viewport && png.length >= 33 && png.length <= 8 * 1024 * 1024 &&
          png.length <= 192 * 1024 * 1024 - total &&
          png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
          png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR" &&
          png.readUInt32BE(16) === viewport.width && png.readUInt32BE(20) === viewport.height, "invalid editor capture PNG");
        total += png.length;
        await writeFile(join(OUTPUT, name), png, { flag: "wx", mode: 0o600 });
        captures.push({ name, view, scenario: size, viewport, bytes: png.length, sha256: sha256(png), evidence });
      }
    }
  } finally {
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  }
  assert((await captureBuild()).digest === build.digest && git("rev-parse", "HEAD") === commit &&
    git("rev-parse", "HEAD^{tree}") === tree && clean(), "source/build changed during editor capture");
  const names = captures.map((item) => item.name).sort();
  assert(names.length === SIZES.length * VIEWS.length && new Set(names).size === names.length &&
    JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify(names), "incomplete editor capture set");
  for (const item of captures) {
    const file = join(OUTPUT, item.name);
    const info = await lstat(file, { bigint: true });
    assert(info.isFile() && !info.isSymbolicLink() && info.size === BigInt(item.bytes) &&
      sha256(await readCaptureFile(file, info, item.bytes)) === item.sha256, "editor capture bytes changed");
  }
  const receipt = {
    commit, tree, lockSha256: sha256(await readFile(join(root, "bun.lock"))),
    artifact: { digest: build.digest, files: build.files }, browserVersion,
    surface: "Synthetic web Chromium CSS viewports, not physical iOS/native keyboard/VoiceOver",
    syntheticSavedBody: saved, captures,
    notRun: ["Search exact line jump (current SearchDialog passes chapterId only)", "History/recovery/conflict", "native keyboard and accessibility", "rich text formatting", "provider or voice"]
  };
  await writeFile(join(OUTPUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  assert(JSON.stringify((await readdir(OUTPUT)).sort()) === JSON.stringify([...names, "receipt.json"].sort()), "unexpected editor capture output");
  console.log(`[editor-visual] captured ${captures.length} synthetic PNGs for ${commit}`);
}

main().catch((error) => { console.error("[editor-visual]", error.message); process.exitCode = 1; });
