#!/usr/bin/env node
/** Isolated synthetic JMC-251 header and actual idle avatar capture; no voice/model call. */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PNG } from "pngjs";

import { isDeepStrictEqual } from "node:util";
import { OVERLAY_SIZES as SIZES, OVERLAY_THEMES as THEMES, measureFloatingAgentOverlay } from "./floating-agent-overlay-geometry.mjs";
import { FLOATING_SEED as SEED, installFloatingOverlayPort } from "./fixtures/floating-agent-overlay-port.mjs";

import { measureJmc251Header, checkJmc251ScrollPair, JMC251_SIZES } from "./jmc251-header-geometry.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCRIPT = "scripts/jmc251-header-capture.mjs";
const SOURCE_PATHS = [SCRIPT, "scripts/jmc251-header-geometry.mjs", "scripts/floating-agent-overlay-geometry.mjs", "scripts/fixtures/floating-agent-overlay-port.mjs"];
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "jmc251-header-capture-output");
const VIEWS = ["idle","selected","armed","armed-collapsed","focused-collapsed","restored-idle","refusal"];
// Fixed refusal telemetry only; never log source, browser errors, or partial evidence.
const ABORT_CELLS=["none","light-320x568","dark-320x568","light-393x852","dark-393x852","light-568x320","dark-568x320","light-844x390","dark-844x390","light-744x1133","dark-744x1133","light-1440x900","dark-1440x900"];
const ABORT_STAGES=["admission","build","launch","setup","idle","selected","armed","armed-collapsed","focused-collapsed","restored-idle","refusal","cold-readback","capture-custody","source-custody","publication"];
const ABORT_REASONS=["unknown","tracked-script-path","tracked-source-path","tracked-source-bytes","header-arm-ambiguous","header-arm-target","header-disarm-ambiguous","header-disarm-target","header-refusal-ambiguous","header-refusal-target","invalid-png","unexpected-png-chunk","invalid-png-end","incomplete-png-chunks","invalid-png-decode","unexpected-manifest-name","manifest-temp-path","manifest-temp-bytes","unexpected-output-before-publication","unexpected-output-after-publication","physical-header-owner","physical-header-admission","header-occurrence-edit-or-owner","header-idle-port","header-outer-scroll-hit","header-scroll-observation","header-ordinary-return-top","header-joint-disposition","header-geometry-shape","header-unstable-frame","header-pre-capture-not-converged","header-unstable-geometry-viewport","header-unstable-geometry-theme","header-unstable-geometry-state","header-unstable-geometry-fixture-digest","header-unstable-geometry-commit","header-unstable-geometry-layout","header-unstable-geometry-frame","header-unstable-geometry-scroll-from","header-unstable-geometry-safe","header-unstable-geometry-outer-scroll-top","header-unstable-geometry-outer-scroll","header-unstable-geometry-meta","header-unstable-geometry-count-placement","header-unstable-geometry-chapter-rects","header-unstable-geometry-word-rects","header-unstable-geometry-line-count-visually-hidden","header-unstable-geometry-line-rects","header-unstable-geometry-title","header-unstable-geometry-mic","header-unstable-geometry-replace","header-unstable-geometry-first-prose","header-unstable-geometry-first-two-readable","header-unstable-geometry-one-row","header-unstable-geometry-title-reachable","header-unstable-geometry-mic-reachable","header-unstable-geometry-mic-semantics","header-unstable-geometry-notice-exposed","header-unstable-geometry-status-exposed","header-unstable-geometry-receipt-exposed","header-unstable-geometry-voice-rail","header-unstable-geometry-reasons","header-unstable-current-same-editor","header-unstable-current-same-owner","header-unstable-current-same-mic","header-unstable-current-same-title","header-unstable-current-same-body","header-unstable-current-same-title-value","header-unstable-current-same-voice","header-unstable-current-start","header-unstable-current-end","header-unstable-combined-mode","header-unstable-combined-qualified","header-unstable-combined-closure","header-unstable-combined-rail-grouped","header-unstable-combined-avatar-target","header-unstable-combined-first-two-readable","header-unstable-combined-title-visible-rect","header-unstable-combined-geometry-red","header-unstable-current-count-beforeinput","header-unstable-current-count-input","header-unstable-current-count-change","header-unstable-current-count-compositionstart","header-unstable-current-count-compositionupdate","header-unstable-current-count-compositionend","header-unstable-current-count-keydown","header-unstable-current-count-pointerdown","header-pair-prose-scroll","unsafe-header-browser","header-original-build","header-no-real-connections-or-voice","header-original-refusals","header-book-card","header-exact-real-selection","header-arm-state","header-arm-retained","header-contextual-focused","header-before-real-refusal","header-source-after-actions","header-cold-source","unsafe-header-browser-close","explicit-header-capture-only","header-source-admission","header-output-path","header-shot-role","header-source-build-changed","header-output-set","header-scenario-set","header-complete-frames","header-png-custody"];
let producerCell="none",producerStage="admission";
const finite=(value,allowed,fallback)=>allowed.includes(value)?value:fallback;
const VOICE_REFUSAL = "Voice provider preferences are available in the desktop app only.";
const TITLE = "Synthetic Floating Conversation";
const CHAPTER = "The Ferry";
const LINES = ["The ferry crossed.", "The lantern burned.", ...Array.from({ length: 22 }, (_, i) =>
  "Synthetic passage " + (i + 3) + ". The quiet harbor waited as the keeper watched the lantern.")];
const BODY = LINES.join("\n") + "\n";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const BROWSER_REFUSAL = "The writing agent is not available in the browser build yet. Use the desktop app.";
const fixtureDigest = sha256(JSON.stringify([TITLE,CHAPTER,BODY]));
const CONTRACT = Object.freeze({
  avatarPortal: '[data-testid="ambient-idle-avatar-portal"]',
  avatarSurface: '[data-testid="floating-voice-avatar"]',
  avatarButton: '[data-testid="floating-voice-avatar-open"]',
  bubblePortal: '[data-testid="floating-voice-conversation-portal"]',
  bubbleSurface: '[data-testid="floating-voice-conversation-card"]',
  humanMessage: '[data-testid="floating-voice-human-message"] [data-slot="bubble-content"]',
  assistantMessage: '[data-testid="floating-voice-assistant-message"] [data-slot="bubble-content"]',
  statusMessage: '[data-testid="floating-voice-conversation-card"] :is([data-testid="ambient-line"],[data-testid="ambient-note"],[data-voice-layer-target="pending-turn-stop"])',
  bubbleClose: '[data-testid="floating-voice-conversation-close"]',
  bubbleMove: '[data-testid="floating-voice-conversation-move"]',
  collapseBlocked: '[data-testid="floating-voice-conversation-collapse-blocked"]',
  legacyFlow: '[data-testid="ambient-panel"],[data-testid="ambient-floating-conversation-fallback"]',
  listeningStop: '[data-testid="ambient-mic"]:is([aria-label="Stop and keep draft"],[aria-label="Stop transcription"])',
  turnStop: '[data-testid="ambient-action-stop"]:not([data-voice-layer-target="retry-turn-stop"])',
  readingStop: '[data-testid="ambient-stop-speaking"]',
  retryListeningStop: '[data-voice-layer-target="retry-listening-stop"]',
  retryTurnStop: '[data-testid="ambient-action-stop"][data-voice-layer-target="retry-turn-stop"]',
  menuToggle: '[data-voice-layer-target="menu-toggle"]',
  readingToggle: '[data-voice-layer-target="reading-toggle"]',
  composer: '[data-testid="ambient-input"]',
  send: '[data-testid="ambient-send"]'
});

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


class CaptureRefusal extends Error {}
const refuse = (condition, reason) => { if (!condition) throw new CaptureRefusal(reason); };

async function scriptIdentity() {
  refuse(fileURLToPath(import.meta.url) === join(root, SCRIPT), "tracked-script-path");
  const identities = [];
  for (const path of SOURCE_PATHS) {
    const file = join(root, path);
    refuse(await realpath(file) === file, "tracked-source-path");
    const info = await lstat(file, { bigint: true });
    const bytes = await readCaptureFile(file, info, 256 * 1024);
    const blob = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    refuse(git("rev-parse", "HEAD:" + path) === blob, "tracked-source-bytes");
    identities.push({ path, bytes: bytes.length, sha256: sha256(bytes), gitBlob: blob });
  }
  return identities;
}

async function verifyBuild(page, commit) {
  return page.evaluate(async expected => {
    const info = await window.studio.app.info();
    return window.studio.platform === "web" && info.ok && info.data.target === "web" &&
      info.data.platform === "web" && info.data.commit === expected && /^[a-f0-9]{40}$/.test(info.data.commit)
      ? { target: "web", platform: "web", commit: info.data.commit } : null;
  }, commit);
}

async function noConnections(page) {
  return page.evaluate(async () => {
    const listing = await window.studio.connections.list();
    return listing.ok && Array.isArray(listing.data) && listing.data.length === 0;
  });
}
async function genuineRefusal(page, bookId) {
  return page.evaluate(async ({ bookId, refusal }) => {
    if (window.studio.platform !== "web" || window.floatingOverlayFixture) return false;
    const list = await window.studio.agent.threads.list(bookId);
    const read = await window.studio.agent.threads.read(bookId, "thread_floatqa0001");
    return [list, read].every(result => !result.ok && result.error.code === "invalid" && result.error.message === refusal);
  }, { bookId, refusal: BROWSER_REFUSAL });
}

async function stableFrame(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function click44(locator, reason) {
  await locator.waitFor({ state: "visible" });
  refuse(await locator.count() === 1, reason + "-ambiguous");
  const checked = await locator.evaluate(element => {
    const r = element.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return element.tagName === "BUTTON" && !element.matches(":disabled,[aria-disabled=true]") &&
      !element.closest("[inert],[aria-hidden=true]") && element.tabIndex >= 0 &&
      r.width >= 44 && r.height >= 44 && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
      [[x,y],[r.x+2,y],[r.right-2,y],[x,r.y+2],[x,r.bottom-2]].every(([px,py]) => {
        const hit = document.elementFromPoint(px,py);
        return !!hit && element.contains(hit);
      });
  });
  refuse(checked, reason + "-target");
  await locator.click();
}

async function flowClosure(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="workspace-view"]');
    const header = root?.querySelector(':scope > [data-testid="workspace-header"]');
    const main = root?.querySelector(":scope > main.workspace-main");
    const navs = root?.querySelectorAll(":scope > .workspace-mobile-actions");
    const nav = navs?.[0] ?? null;
    const anchor = root?.querySelector(':scope > [data-testid="ambient-panel"]');
    if (!root || !header || !main || !navs || !anchor) return null;
    // The shipped short-landscape branch intentionally does not mount bottom navigation.
    // Only qualify absence when its exact responsive route has a real exposed hamburger.
    const short = innerWidth >= 480 && innerWidth <= 999 && innerWidth > innerHeight &&
      matchMedia("(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)").matches;
    if (short ? navs.length !== 0 : navs.length !== 1) return null;
    let hamburger = null;
    if (short) {
      const controls = root.querySelectorAll('button[data-testid="mobile-workspace-menu"]');
      const button = controls[0], vv = window.visualViewport;
      if (controls.length !== 1 || !(button instanceof HTMLButtonElement) || !header.contains(button) ||
          !button.isConnected || button.disabled || button.matches(":disabled") || button.tabIndex < 0 ||
          button.getAttribute("aria-label") !== "Open workspace menu" || button.getAttribute("aria-haspopup") !== "dialog" ||
          button.getAttribute("aria-expanded") !== "false" ||
          button.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],fieldset[disabled]') ||
          !button.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) || !button.getClientRects().length ||
          !vv || vv.scale !== 1 || vv.offsetLeft !== 0 || vv.offsetTop !== 0 ||
          ![vv.width,vv.height].every(Number.isFinite)) return null;
      const appRoot=document.getElementById("root");
      if (!appRoot) return null;
      const rootStyle=getComputedStyle(appRoot);
      const px=value=>/^\d+(?:\.\d+)?px$/.test(value.trim())?Number.parseFloat(value):NaN;
      const safeLeft=px(rootStyle.paddingLeft),safeTop=px(rootStyle.paddingTop),
        safeRight=px(rootStyle.paddingRight),safeBottom=px(rootStyle.paddingBottom);
      const rect = button.getBoundingClientRect(), hr = header.getBoundingClientRect();
      if (![safeLeft,safeTop,safeRight,safeBottom,rect.x,rect.y,rect.width,rect.height,hr.left,hr.top,hr.right,hr.bottom].every(Number.isFinite) ||
          rect.width < 44 || rect.height < 44 || rect.left < Math.max(safeLeft,hr.left) || rect.top < Math.max(safeTop,hr.top) ||
          rect.right > Math.min(Math.min(innerWidth,vv.width)-safeRight,hr.right) ||
          rect.bottom > Math.min(Math.min(innerHeight,vv.height)-safeBottom,hr.bottom)) return null;
      const clipping = new Set(["auto","scroll","hidden","clip","overlay"]);
      for (let ancestor=button;ancestor;ancestor=ancestor.parentElement) {
        const a=getComputedStyle(ancestor), opacity=Number(a.opacity);
        if (!Number.isFinite(opacity)||opacity<=0||a.display==="none"||a.visibility==="hidden"||a.visibility==="collapse"||
            (a.clipPath&&a.clipPath!=="none")||(a.maskImage&&a.maskImage!=="none")) return null;
        if (ancestor===button) continue;
        const clipX=clipping.has(a.overflowX||a.overflow),clipY=clipping.has(a.overflowY||a.overflow);
        if (!clipX&&!clipY) continue;
        if ((a.transform&&a.transform!=="none")||(a.scale&&a.scale!=="none")||(a.rotate&&a.rotate!=="none")) return null;
        const ar=ancestor.getBoundingClientRect(),x=ar.left+ancestor.clientLeft,y=ar.top+ancestor.clientTop;
        if (clipX&&(!Number.isFinite(x)||ancestor.clientWidth<=0||rect.left<x||rect.right>x+ancestor.clientWidth)) return null;
        if (clipY&&(!Number.isFinite(y)||ancestor.clientHeight<=0||rect.top<y||rect.bottom>y+ancestor.clientHeight)) return null;
      }
      const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      if (![[x,y],[rect.left+2,y],[rect.right-2,y],[x,rect.top+2],[x,rect.bottom-2]].every(([px,py])=>{
        const hit=document.elementFromPoint(px,py);
        return !!hit&&button.contains(hit);
      })) return null;
      if ([...root.querySelectorAll('[data-testid="workspace-tool-strip"],nav[aria-label="Workspace actions"]')].some(node=>
        node.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&node.getBoundingClientRect().height>0)) return null;
      hamburger={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
    }
    const style = getComputedStyle(root);
    if (style.display !== "flex" || style.flexDirection !== "column" || Number(getComputedStyle(main).flexGrow) <= 0 ||
        !anchor.hidden || anchor.getClientRects().length || anchor.getBoundingClientRect().width ||
        anchor.getBoundingClientRect().height || document.querySelector('[data-testid="ambient-floating-conversation-fallback"]')) return null;
    const css = value => /^(?:-?\d+(?:\.\d+)?px|normal)$/.test(value) ? (value === "normal" ? 0 : Number.parseFloat(value)) : NaN;
    const rb = root.getBoundingClientRect();
    const top = rb.top + css(style.borderTopWidth) + css(style.paddingTop);
    const bottom = rb.bottom - css(style.borderBottomWidth) - css(style.paddingBottom);
    const gap = css(style.rowGap);
    if (![top,bottom,gap].every(Number.isFinite)) return null;
    const children = [...root.children].filter(element => {
      const s = getComputedStyle(element);
      const r = element.getBoundingClientRect();
      return s.display !== "none" && s.position !== "fixed" && s.position !== "absolute" &&
        r.width > 0 && r.height > 0;
    });
    const navVisible = !!nav && nav.getBoundingClientRect().height > 0 && getComputedStyle(nav).display !== "none";
    const expected = navVisible ? [header,main,nav] : [header,main];
    if (children.length !== expected.length || children.some((child,index) => child !== expected[index])) return null;
    let cursor = top;
    const measured = [];
    for (const [index, child] of children.entries()) {
      const s = getComputedStyle(child), r = child.getBoundingClientRect();
      const before = css(s.marginTop), after = css(s.marginBottom);
      if (![before,after].every(Number.isFinite) || Math.abs(r.top - (cursor + before)) > 1) return null;
      measured.push({ name: child === header ? "header" : child === main ? "main" : "nav",
        x: r.x, y: r.y, width: r.width, height: r.height, before, after });
      cursor = r.bottom + after + (index + 1 < children.length ? gap : 0);
    }
    if (Math.abs(cursor - bottom) > 1) return null;
    return { root: { x: rb.x, y: rb.y, width: rb.width, height: rb.height }, top, bottom, gap,
      closureError: Math.abs(cursor-bottom), children: measured, anchorZero: true, flowFallback: false,
      navigation:short?"landscape-hamburger":navVisible?"bottom-nav":"hidden-nav",hamburger };
  });
}

function verifyPng(png, size, total) {
  refuse(png.length >= 57 && png.length <= 8 * 1024 * 1024 && png.length <= 256 * 1024 * 1024 - total &&
    png.subarray(0,8).toString("hex") === "89504e470d0a1a0a" &&
    png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, "invalid-png");
  // No text/metadata/foreign bytes; all real pixel bytes remain unmasked.
  let offset = 8, chunks = 0, dataChunks = 0, ended = false;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset), type = png.toString("ascii",offset+4,offset+8);
    refuse(++chunks <= 1024 && length <= png.length - offset - 12 &&
      ["IHDR","IDAT","IEND"].includes(type) && (chunks === 1 ? type === "IHDR" && length === 13 : type !== "IHDR"),
      "unexpected-png-chunk");
    offset += 12 + length;
    if (type === "IDAT") dataChunks++;
    if (type === "IEND") { refuse(length === 0, "invalid-png-end"); ended = true; break; }
  }
  refuse(ended && dataChunks > 0 && offset === png.length, "incomplete-png-chunks");
  const decoded = PNG.sync.read(png,{ checkCRC: true });
  refuse(decoded.width === size.width && decoded.height === size.height &&
    decoded.data.length === size.width * size.height * 4, "invalid-png-decode");
  return sha256(decoded.data);
}

async function publishManifest(name, manifest, names) {
  refuse(name === "receipt.json" || name === "diagnostic.json", "unexpected-manifest-name");
  const staging = await mkdtemp(join(root,".jmc251-manifest-"));
  const temporary = join(staging,"manifest.tmp"), destination = join(OUTPUT,name);
  const bytes = Buffer.from(JSON.stringify(manifest,null,2) + "\n");
  let identity = null, linked = false;
  try {
    refuse(await realpath(staging) === staging, "manifest-temp-path");
    await writeFile(temporary,bytes,{ flag:"wx",mode:0o600 });
    identity = await lstat(temporary,{ bigint:true });
    refuse(identity.isFile() && !identity.isSymbolicLink() && identity.size === BigInt(bytes.length) &&
      sha256(await readCaptureFile(temporary,identity,bytes.length)) === sha256(bytes), "manifest-temp-bytes");
    refuse(isDeepStrictEqual((await readdir(OUTPUT)).sort(),names), "unexpected-output-before-publication");
    await link(temporary,destination);
    linked = true;
    const published = await lstat(destination,{ bigint:true });
    refuse(published.isFile() && published.dev === identity.dev && published.ino === identity.ino &&
      published.size === BigInt(bytes.length) &&
      sha256(await readCaptureFile(destination,published,bytes.length)) === sha256(bytes) &&
      isDeepStrictEqual((await readdir(OUTPUT)).sort(),[...names,name].sort()), "unexpected-output-after-publication");
    await unlink(temporary);
    await rmdir(staging);
  } catch (error) {
    if (linked && identity) {
      const current = await lstat(destination,{ bigint:true }).catch(() => null);
      if (current && current.dev === identity.dev && current.ino === identity.ino) await unlink(destination).catch(() => {});
    }
    await unlink(temporary).catch(() => {});
    await rmdir(staging).catch(() => {});
    throw error;
  }
}


async function voiceRefusal(page) {
  return page.evaluate(async expected => {
    const result = await window.studio.voice.settings();
    return window.studio.platform === "web" && !result.ok &&
      result.error.code === "unsupported" && result.error.message === expected &&
      window.jmc251MicrophoneGuard?.() === 0;
  }, VOICE_REFUSAL);
}
async function installOccurrence(page) {
  const editor = await page.getByTestId("manuscript-text").elementHandle();
  const owner = await page.getByTestId("ambient-panel").elementHandle();
  const mic = await page.locator('[data-testid="workspace-voice-rail"] > [data-testid="workspace-dictation-target"] > button[aria-label="Start dictation"]').elementHandle();
  const title = await page.getByRole("textbox", { name: "Chapter title" }).elementHandle();
  refuse(editor && owner && mic && title, "physical-header-owner");
  try {
    const admitted = await page.evaluate(({ editor,owner,mic,title,body,chapter }) => {
      if (window.jmc251Occurrence || Reflect.get(editor,"value") !== body || title.value !== chapter) return false;
      const voice = window.studio.voice, settings = voice.settings;
      const counts = { beforeinput:0,input:0,change:0,compositionstart:0,compositionupdate:0,compositionend:0,keydown:0,pointerdown:0 };
      for (const type of Object.keys(counts)) editor.addEventListener(type, () => { counts[type]++; }, true);
      Object.defineProperty(window,"jmc251Occurrence",{configurable:false,value:Object.freeze({
        read() {
          const workspace = editor.closest('[data-testid="workspace-view"]');
          const matches = workspace ? [...workspace.querySelectorAll('button[aria-label="Start dictation"],button[aria-label="Stop dictation"],button[aria-label="Stop transcription"]')] : [];
          const header = workspace?.querySelector(':scope > [data-testid="workspace-header"]');
          const rails = header?.querySelectorAll('[data-testid="workspace-voice-rail"]');
          const rail = rails?.length===1?rails[0]:null;
          const targets = rail?.querySelectorAll(':scope > [data-testid="workspace-dictation-target"]');
          const target = targets?.length===1?targets[0]:null;
          return {sameEditor:editor.isConnected && document.querySelector('[data-testid="manuscript-text"]')===editor,
            sameOwner:owner.isConnected && document.querySelector('[data-testid="ambient-panel"]')===owner,
            sameMic:mic.isConnected && matches.length===1 && matches[0]===mic && !!target && mic.parentElement===target,
            sameTitle:title.isConnected && document.querySelector('input[aria-label="Chapter title"]')===title,
            sameBody:Reflect.get(editor,"value")===body,sameTitleValue:title.value===chapter,
            sameVoice:window.studio.voice===voice && voice.settings===settings,
            start:Reflect.get(editor,"selectionStart"),end:Reflect.get(editor,"selectionEnd"),counts:{...counts}};
        }
      })});
      return true;
    }, {editor,owner,mic,title,body:BODY,chapter:CHAPTER});
    refuse(admitted,"physical-header-admission");
  } finally { for (const handle of [editor,owner,mic,title]) await handle.dispose(); }
}
async function occurrence(page) {
  const x = await page.evaluate(() => window.jmc251Occurrence?.read() ?? null);
  refuse(x && x.sameEditor && x.sameOwner && x.sameMic && x.sameTitle && x.sameBody && x.sameTitleValue && x.sameVoice &&
    Number.isSafeInteger(x.start) && Number.isSafeInteger(x.end) && x.start>=0 && x.end>=x.start && x.end<=BODY.length &&
    ["beforeinput","input","change","compositionstart","compositionupdate","compositionend"].every(key=>x.counts[key]===0) &&
    ["keydown","pointerdown"].every(key=>Number.isSafeInteger(x.counts[key]) && x.counts[key]>=0 && x.counts[key]<=100),
    "header-occurrence-edit-or-owner");
  return x;
}
async function idlePort(page) {
  const x = await page.evaluate(() => window.floatingOverlayFixture?.snapshot() ?? null);
  refuse(x && x.originalRefusalsRetained && x.exactAmbient && x.phase==="idle" && x.calls.start===0 && x.calls.stop===0 &&
    x.calls.refused===0 && x.requests.length===0 && x.events.length===0,"header-idle-port");
  return true;
}
const outerSelector='main.workspace-main > section.thin-scroll';
async function scrollTop(page) {
  return await page.locator(outerSelector).evaluate(n=>n.scrollTop);
}
async function wheel(page,dy) {
  const point = await page.locator(outerSelector).evaluate(n=>{
    const r=n.getBoundingClientRect(),inner=n.querySelector(".cm-scroller");
    const y=Math.min(innerHeight-2,Math.max(2,r.y+r.height/2));
    for(const x of [r.x+2,r.right-2]){
      if(x<2||x>innerWidth-2)continue;
      const hit=document.elementFromPoint(x,y);
      if(hit&&n.contains(hit)&&!inner?.contains(hit))return {x,y};
    }
    return null;
  });
  refuse(point,"header-outer-scroll-hit");
  const before=await scrollTop(page);
  await page.mouse.move(point.x,point.y);
  await page.mouse.wheel(0,dy);
  try { await page.waitForFunction(({selector,before})=>document.querySelector(selector)?.scrollTop!==before,
    {selector:outerSelector,before},{timeout:1000}); } catch {}
  await stableFrame(page);
  const after=await scrollTop(page);
  refuse(Number.isFinite(before)&&Number.isFinite(after)&&after>=0,"header-scroll-observation");
  return {before,after};
}
async function returnTop(page) {
  for(let i=0;i<4 && await scrollTop(page)!==0;i++) await wheel(page,-1000);
  refuse(await scrollTop(page)===0,"header-ordinary-return-top");
}
async function jointAvatar(page,size,theme,headerGeometry) {
  let mode=await page.getByTestId("ambient-panel").getAttribute("data-ambient-presentation");
  try { await page.waitForFunction(()=>document.querySelector('[data-testid="ambient-panel"]')?.getAttribute("data-ambient-presentation")==="floating-avatar",null,{timeout:5000}); }
  catch {}
  mode=await page.getByTestId("ambient-panel").getAttribute("data-ambient-presentation");
  refuse(["floating-avatar","more-fallback","launcher","strip"].includes(mode),"header-joint-disposition");
  const closure=mode==="floating-avatar"?await flowClosure(page):null;
  const geometry=mode==="floating-avatar"?await measureFloatingAgentOverlay(page,CONTRACT,{
    ...size,theme,state:"idle-avatar",firstLine:LINES[0],secondLine:LINES[1],
    explicitBubbleOpen:false,editorComposing:false,collapseAllowed:false,collapseBlockedText:null,
    proseOverlapReceipt:"none",messages:{human:[],assistant:[],status:[]},
    menuToggleAvailable:false,menuExpanded:false,readingToggleLabel:null,
    composerAvailable:false,sendAvailable:false,eligibleStops:[]
  }):null;
  const avatar=geometry?.avatarTarget,mic=headerGeometry.mic,rail=headerGeometry.voiceRail,slot=rail?.slot;
  const railGrouped=!!(rail?.valid&&avatar&&mic&&slot&&avatar.width===44&&avatar.height===44&&
    avatar.x>=slot.x&&avatar.y>=slot.y&&avatar.x+avatar.width<=slot.x+slot.width&&avatar.y+avatar.height<=slot.y+slot.height&&
    avatar.x-(mic.x+mic.width)>=8&&avatar.x-(mic.x+mic.width)<=9&&
    Math.abs(avatar.y+avatar.height/2-(mic.y+mic.height/2))<=0.5);
  return {mode,qualified:mode==="floating-avatar"&&!!closure&&railGrouped&&Array.isArray(geometry?.reasons)&&geometry.reasons.length===0,
    closure, railGrouped, avatarTarget:geometry?.avatarTarget??null, firstTwoReadable:geometry?.firstTwoReadable??null,
    titleVisibleRect:geometry?.manuscriptChrome?.titleVisibleRect??null,
    geometryRed:geometry===null||!Array.isArray(geometry.reasons)||geometry.reasons.length!==0};
}
function expectedCase(size,theme,commit,state,replace,notice,frame="top",scrollFrom=null) {
  return {...size,theme,commit,fixtureDigest,state,replace,micLabel:"Start dictation",chapterLabel:"Chapter 1",
    wordLabel:"292 words",lineLabel:"24 lines",title:CHAPTER,firstLine:LINES[0],secondLine:LINES[1],
    notice,status:null,receipt:null,layout:"candidate",requireTop:frame==="top",frame,scrollFrom};
}
async function measureFrame(page,e,joint) {
  await stableFrame(page);
  const geometry=await measureJmc251Header(page,e);
  refuse(Array.isArray(geometry.reasons) && geometry.commit===e.commit && geometry.fixtureDigest===fixtureDigest,"header-geometry-shape");
  const current=await occurrence(page);
  await idlePort(page);
  const combined=joint?await jointAvatar(page,{width:e.width,height:e.height},e.theme,geometry):null;
  return {geometry,current,combined};
}
// Diagnose only an already rejected exact frame. Never print measured values or
// use this categorization to admit a different screenshot.
const HEADER_STABILITY_FIELDS=[["geometry",[["viewport","header-unstable-geometry-viewport"],["theme","header-unstable-geometry-theme"],["state","header-unstable-geometry-state"],["fixtureDigest","header-unstable-geometry-fixture-digest"],["commit","header-unstable-geometry-commit"],["layout","header-unstable-geometry-layout"],["frame","header-unstable-geometry-frame"],["scrollFrom","header-unstable-geometry-scroll-from"],["safe","header-unstable-geometry-safe"],["outerScrollTop","header-unstable-geometry-outer-scroll-top"],["outerScroll","header-unstable-geometry-outer-scroll"],["meta","header-unstable-geometry-meta"],["countPlacement","header-unstable-geometry-count-placement"],["chapterRects","header-unstable-geometry-chapter-rects"],["wordRects","header-unstable-geometry-word-rects"],["lineCountVisuallyHidden","header-unstable-geometry-line-count-visually-hidden"],["lineRects","header-unstable-geometry-line-rects"],["title","header-unstable-geometry-title"],["mic","header-unstable-geometry-mic"],["replace","header-unstable-geometry-replace"],["firstProse","header-unstable-geometry-first-prose"],["firstTwoReadable","header-unstable-geometry-first-two-readable"],["oneRow","header-unstable-geometry-one-row"],["titleReachable","header-unstable-geometry-title-reachable"],["micReachable","header-unstable-geometry-mic-reachable"],["micSemantics","header-unstable-geometry-mic-semantics"],["noticeExposed","header-unstable-geometry-notice-exposed"],["statusExposed","header-unstable-geometry-status-exposed"],["receiptExposed","header-unstable-geometry-receipt-exposed"],["voiceRail","header-unstable-geometry-voice-rail"],["reasons","header-unstable-geometry-reasons"]]],["current",[["sameEditor","header-unstable-current-same-editor"],["sameOwner","header-unstable-current-same-owner"],["sameMic","header-unstable-current-same-mic"],["sameTitle","header-unstable-current-same-title"],["sameBody","header-unstable-current-same-body"],["sameTitleValue","header-unstable-current-same-title-value"],["sameVoice","header-unstable-current-same-voice"],["start","header-unstable-current-start"],["end","header-unstable-current-end"]]],["combined",[["mode","header-unstable-combined-mode"],["qualified","header-unstable-combined-qualified"],["closure","header-unstable-combined-closure"],["railGrouped","header-unstable-combined-rail-grouped"],["avatarTarget","header-unstable-combined-avatar-target"],["firstTwoReadable","header-unstable-combined-first-two-readable"],["titleVisibleRect","header-unstable-combined-title-visible-rect"],["geometryRed","header-unstable-combined-geometry-red"]]]];
const HEADER_STABILITY_COUNTS=[["beforeinput","header-unstable-current-count-beforeinput"],["input","header-unstable-current-count-input"],["change","header-unstable-current-count-change"],["compositionstart","header-unstable-current-count-compositionstart"],["compositionupdate","header-unstable-current-count-compositionupdate"],["compositionend","header-unstable-current-count-compositionend"],["keydown","header-unstable-current-count-keydown"],["pointerdown","header-unstable-current-count-pointerdown"]];
function unstableHeaderField(before,after) {
  for(const [part,fields] of HEADER_STABILITY_FIELDS) {
    const a=before?.[part],b=after?.[part];
    if(!a||!b||typeof a!=="object"||typeof b!=="object")continue;
    for(const [key,reason] of fields)if(!isDeepStrictEqual(a[key],b[key]))return reason;
    if(part==="current"&&a.counts&&b.counts){
      for(const [key,reason] of HEADER_STABILITY_COUNTS)if(!isDeepStrictEqual(a.counts[key],b.counts[key]))return reason;
    }
  }
  return "header-unstable-frame";
}
// Observe only; no author action, screenshot, save, or focus occurs while settling.
// The selected state has no joint avatar receipt. Never turn an owner/event drift
// into a new baseline, and never take a second screenshot for a failed equality.
async function convergeSelectedHeader(page,e,initialOccurrence,initialReasons) {
  const deadline=performance.now()+1000;
  let prior=null,consecutive=0,reasons=initialReasons;
  for(let sample=0;sample<8;sample++){
    const remaining=deadline-performance.now();
    if(remaining<=0)break;
    let timer;
    const current=await Promise.race([
      measureFrame(page,e,false),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new CaptureRefusal("header-pre-capture-not-converged")),remaining);})
    ]).finally(()=>clearTimeout(timer));
    if(performance.now()>deadline)break;
    if(!isDeepStrictEqual(initialOccurrence,current.current)||current.combined!==null)
      throw new CaptureRefusal(unstableHeaderField({current:initialOccurrence,combined:null},{current:current.current,combined:current.combined}));
    // Top keeps its actual initial reasons; independently prescribed pair frames own
    // their first pre-sample. No observed reason may disappear or be reclassified.
    if(reasons===null)reasons=current.geometry.reasons;
    if(!isDeepStrictEqual(reasons,current.geometry.reasons))throw new CaptureRefusal("header-unstable-geometry-reasons");
    consecutive=prior&&isDeepStrictEqual(prior,current)?consecutive+1:1;
    if(consecutive===3)return current;
    prior=current;
  }
  throw new CaptureRefusal("header-pre-capture-not-converged");
}
async function snap(page,e,joint,view,frame,shot,initialOccurrence,initialReasons=null) {
  await stableFrame(page);
  const before=view==="selected"&&!joint?await convergeSelectedHeader(page,e,initialOccurrence,initialReasons):await measureFrame(page,e,joint);
  const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  const after=await measureFrame(page,e,joint);
  if(!isDeepStrictEqual(before,after))throw new CaptureRefusal(unstableHeaderField(before,after));
  shot.push({view,frame,png,...before});
  return before;
}
async function captureView(page,size,theme,commit,view,state,replace,notice,shot) {
  await returnTop(page);
  const joint=state==="idle";
  const e=expectedCase(size,theme,commit,state,replace,notice);
  const initial=await measureFrame(page,e,joint);
  // A short non-idle frame whose controls truly fit but prose is below them may use
  // two actual changed outer-scroll positions; never substitute a pair for semantic red.
  const mayPair=!joint && size.height<=480 &&
    initial.geometry.reasons.length===1 && initial.geometry.reasons[0]==="first-two-prose-lines-not-fully-readable" &&
    initial.geometry.micReachable===true && initial.geometry.noticeExposed===true &&
    initial.geometry.statusExposed===true && initial.geometry.receiptExposed===true;
  if (mayPair) {
    const down=await wheel(page,80);
    if(down.after!==down.before) {
      const up=await wheel(page,-1000);
      if(up.after===0&&up.before!==up.after) {
        const controls=await snap(page,expectedCase(size,theme,commit,state,replace,notice,"controls",up.before),false,view,"controls",shot,initial.current);
        const proseScroll=await wheel(page,Math.min(120,Math.max(44,Math.floor(size.height/3))));
        if(proseScroll.after!==proseScroll.before) {
          const prose=await snap(page,expectedCase(size,theme,commit,state,replace,notice,"prose",proseScroll.before),false,view,"prose",shot,initial.current);
          return {view,paired:true,qualified:checkJmc251ScrollPair(controls.geometry,prose.geometry) &&
            (controls.geometry.titleReachable||prose.geometry.titleReachable)};
        }
        throw new CaptureRefusal("header-pair-prose-scroll");
      }
    }
    await returnTop(page);
  }
  const top=await snap(page,e,joint,view,"top",shot,initial.current,initial.geometry.reasons);
  return {view,paired:false,qualified:top.geometry.reasons.length===0&&(!joint||top.combined?.qualified===true)};
}
async function walkHeader(browser,port,size,theme,commit) {
  const origin="http://127.0.0.1:"+port;
  const context=await browser.newContext({viewport:size,colorScheme:theme,serviceWorkers:"block",deviceScaleFactor:1,acceptDownloads:false});
  let unsafe=false,pageError=false,page,result;
  const shots=[],views=[];
  try {
    // Safety guard only: genuine browser refusal must occur before this forbidden call.
    // An unexpected attempt is counted/refused, never delegated to a microphone.
    await context.addInitScript(()=>{
      let attempted=0;
      const devices=navigator.mediaDevices;
      if(devices && typeof devices.getUserMedia==="function") Object.defineProperty(devices,"getUserMedia",{
        value:()=>{attempted++;return Promise.reject(new DOMException("Capture microphone unavailable","NotAllowedError"));},
        configurable:false,writable:false
      });
      Object.defineProperty(window,"jmc251MicrophoneGuard",{configurable:false,value:()=>attempted});
    });
    await context.route("**/*",async route=>{
      const request=route.request();
      if(new URL(request.url()).origin===origin&&["GET","HEAD"].includes(request.method()))await route.continue();
      else {unsafe=true;await route.abort();}
    });
    await context.routeWebSocket("**/*",socket=>{unsafe=true;socket.close();});
    page=await context.newPage();
    context.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("download",d=>{unsafe=true;void d.cancel().catch(()=>{});});
    page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});
    page.on("pageerror",()=>{pageError=true;});
    page.setDefaultTimeout(10000);
    const safe=()=>refuse(!unsafe&&!pageError,"unsafe-header-browser");
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor();
    refuse(await verifyBuild(page,commit),"header-original-build");
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();
    refuse(await noConnections(page)&&await voiceRefusal(page),"header-no-real-connections-or-voice");
    const fixture=await page.evaluate(async ({title,chapterTitle,body})=>{
      if(window.studio.platform!=="web")throw new Error("not disposable");
      const empty=await window.studio.books.listWithIssues();
      if(!empty.ok||empty.data.books.length||empty.data.bookReadIssues.length)throw new Error("not empty");
      const book=await window.studio.books.create({title});
      if(!book.ok)throw new Error("book refused");
      const chapter=await window.studio.chapters.create(book.data.id,{title:chapterTitle,content:body});
      if(!chapter.ok||chapter.data.content!==body)throw new Error("chapter refused");
      return {bookId:book.data.id,chapterId:chapter.data.id};
    },{title:TITLE,chapterTitle:CHAPTER,body:BODY});
    await page.reload();
    await page.getByTestId("library-view").waitFor();
    const buildIdentity=await verifyBuild(page,commit);
    refuse(buildIdentity&&await genuineRefusal(page,fixture.bookId)&&await voiceRefusal(page)&&await noConnections(page),"header-original-refusals");
    const before=await readSyntheticBook(page,fixture);
    await page.evaluate(installFloatingOverlayPort,{...fixture,seed:SEED});
    const card=page.getByTestId("book-card").filter({has:page.getByRole("heading",{name:TITLE,exact:true})});
    refuse(await page.getByTestId("book-card").count()===1&&await card.count()===1,"header-book-card");
    await card.click();
    await page.getByTestId("workspace-view").waitFor({state:"visible"});
    const editor=page.getByTestId("manuscript-text"), first=editor.locator(".cm-line").first();
    await editor.waitFor({state:"visible"});
    await page.waitForFunction(body=>{const e=document.querySelector('[data-testid="manuscript-text"]');return e&&Reflect.get(e,"value")===body;},BODY);
    await page.evaluate(async()=>{await document.fonts.ready;});
    await page.waitForFunction(()=>window.floatingOverlayFixture?.snapshot().exactAmbient===true);
    await installOccurrence(page);
    const grab=async(view,state,replace,notice=null)=>{
      safe();
      const result=await captureView(page,size,theme,commit,view,state,replace,notice,shots);
      views.push(result);
      safe();
    };
    const replace=page.getByTestId("replace-selection");
    const mic=page.getByRole("button",{name:"Start dictation",exact:true});
    producerStage="idle";
    await grab("idle","idle","absent");
    producerStage="selected";
    await first.click();
    await editor.press("Control+Home");
    await editor.press("Shift+End");
    let selected=await occurrence(page);
    refuse(selected.start===0&&selected.end===LINES[0].length&&selected.counts.keydown>=2&&selected.counts.pointerdown>=1,"header-exact-real-selection");
    await grab("selected","selected","selection");
    producerStage="armed";
    await returnTop(page);
    await click44(replace,"header-arm");
    refuse(await replace.getAttribute("aria-pressed")==="true","header-arm-state");
    await grab("armed","armed","armed");
    producerStage="armed-collapsed";
    await first.click();
    await editor.press("ArrowRight");
    let collapsed=await occurrence(page);
    refuse(collapsed.start===collapsed.end&&await replace.getAttribute("aria-pressed")==="true","header-arm-retained");
    await grab("armed-collapsed","armed","armed");
    producerStage="focused-collapsed";
    await returnTop(page);
    await click44(replace,"header-disarm");
    refuse(await replace.getAttribute("aria-pressed")==="false"&&await replace.getAttribute("aria-disabled")==="true"&&
      await replace.evaluate(n=>n.ownerDocument.activeElement===n),"header-contextual-focused");
    await grab("focused-collapsed","focused-collapsed","focused-disabled");
    producerStage="restored-idle";
    await first.click();
    await replace.waitFor({state:"detached"});
    await grab("restored-idle","idle","absent");
    producerStage="refusal";
    refuse(await voiceRefusal(page),"header-before-real-refusal");
    await returnTop(page);
    await click44(mic,"header-refusal");
    await page.getByTestId("manuscript-editor").getByRole("alert").filter({hasText:VOICE_REFUSAL}).waitFor({state:"visible"});
    await mic.waitFor({state:"visible"});
    await grab("refusal","refusal","absent",VOICE_REFUSAL);
    producerStage="cold-readback";
    const after=await readSyntheticBook(page,fixture);
    const finalOccurrence=await occurrence(page);
    refuse(await voiceRefusal(page)&&await noConnections(page)&&await idlePort(page)&&isDeepStrictEqual(before,after),"header-source-after-actions");
    await page.reload();
    await page.getByTestId("library-view").waitFor();
    const coldBuild=await verifyBuild(page,commit),cold=await readSyntheticBook(page,fixture);
    refuse(coldBuild&&isDeepStrictEqual(before,cold)&&await genuineRefusal(page,fixture.bookId)&&
      await voiceRefusal(page)&&await noConnections(page)&&await page.evaluate(()=>!window.jmc251Occurrence),"header-cold-source");
    safe();
    const idle=shots.find(x=>x.view==="idle"&&x.frame==="top");
    const restored=shots.find(x=>x.view==="restored-idle"&&x.frame==="top");
    const restoredFlow=!!idle&&!!restored&&["meta","countPlacement","title","mic","firstProse","outerScroll","voiceRail"].every(key=>
      isDeepStrictEqual(idle.geometry[key],restored.geometry[key]))&&
      isDeepStrictEqual(idle.combined?.closure,restored.combined?.closure);
    result={shots,views,buildIdentity,coldBuild,chapterHash:before.chapterHash,version:before.version,
      unchanged:true,coldUnchanged:true,coldRefusal:true,finalOccurrence,restoredFlow,qualified:restoredFlow&&views.every(v=>v.qualified)};
  } finally { await context.close(); }
  refuse(!unsafe&&!pageError,"unsafe-header-browser-close");
  return result;
}
async function main(){
  refuse(isDeepStrictEqual(process.argv.slice(2),["--capture-only"]),"explicit-header-capture-only");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  const clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean()&&
    (!process.env.GITHUB_SHA||process.env.GITHUB_SHA===commit)&&isDeepStrictEqual(SIZES,JMC251_SIZES),"header-source-admission");
  producerStage="build";
  const scripts=await scriptIdentity(),lockSha256=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild();
  await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"header-output-path");
  const server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],scenarios=[];let browser,browserVersion,total=0;
  try{
    producerStage="launch";
    browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const size of SIZES)for(const theme of THEMES){
      producerCell=theme+"-"+size.width+"x"+size.height;
      producerStage="setup";
      const {shots,...scenario}=await walkHeader(browser,server.address().port,size,theme,commit);
      producerStage="capture-custody";
      scenarios.push({size,theme,...scenario});
      for(const {view,frame,png,...evidence} of shots){
        refuse(VIEWS.includes(view)&&["top","controls","prose"].includes(frame),"header-shot-role");
        const name=theme+"-"+size.width+"x"+size.height+"-"+view+"-"+frame+".png";
        const pixelsSha256=verifyPng(png,size,total);total+=png.length;
        await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
        captures.push({name,view,frame,theme,viewport:size,bytes:png.length,sha256:sha256(png),pixelsSha256,...evidence});
      }
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  producerCell="none";
  producerStage="source-custody";
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readFile(join(root,"bun.lock")))===lockSha256&&isDeepStrictEqual(await scriptIdentity(),scripts),"header-source-build-changed");
  producerStage="capture-custody";
  const names=captures.map(c=>c.name).sort();
  refuse(scenarios.length===12&&new Set(names).size===names.length&&isDeepStrictEqual((await readdir(OUTPUT)).sort(),names),"header-output-set");
  const expected=[];
  for(const s of scenarios){
    refuse(isDeepStrictEqual(s.views.map(v=>v.view),VIEWS)&&s.unchanged&&s.coldUnchanged&&s.coldRefusal,"header-scenario-set");
    for(const v of s.views)for(const frame of v.paired?["controls","prose"]:["top"])expected.push(s.theme+"-"+s.size.width+"x"+s.size.height+"-"+v.view+"-"+frame+".png");
  }
  refuse(isDeepStrictEqual(expected.sort(),names),"header-complete-frames");
  for(const c of captures){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    refuse(info.isFile()&&!info.isSymbolicLink()&&info.size===BigInt(c.bytes)&&sha256(await readCaptureFile(file,info,c.bytes))===c.sha256,"header-png-custody");}
  const qualified=scenarios.every(s=>s.qualified);
  const manifest={commit,tree,lockSha256,scripts,fixtureDigest,artifact:{digest:build.digest,files:build.files},browserVersion,
    status:qualified?"passed":"not-qualified-diagnostic",qualified,expectedCells:12,views:VIEWS,captures,scenarios,
    notRun:["Native/macOS/iOS","Dynamic Type","Recording/transcription/cancellation/retained charge receipt","Real audio/provider/model","Measured old-source baseline"]};
  producerStage="publication";
  await publishManifest(qualified?"receipt.json":"diagnostic.json",manifest,names);
  console.log("[jmc251-header] "+manifest.status+": "+scenarios.length+" cells; "+captures.length+" frames");
  if(!qualified)process.exitCode=1;
}
main().catch(error=>{
  const reason=error instanceof CaptureRefusal?finite(error.message,ABORT_REASONS,"unknown"):"unknown";
  console.error("[jmc251-header-abort] "+finite(producerCell,ABORT_CELLS,"none")+" "+finite(producerStage,ABORT_STAGES,"admission")+" "+reason);
  process.exitCode=1;
});
