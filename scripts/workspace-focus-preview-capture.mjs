#!/usr/bin/env node
/** Isolated reviewed writing-focus preview, independent actual synthetic cells; no voice/model call. */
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
const SCRIPT = "scripts/workspace-focus-preview-capture.mjs";
const SOURCE_PATHS = [SCRIPT, "scripts/jmc251-header-geometry.mjs", "scripts/floating-agent-overlay-geometry.mjs", "scripts/fixtures/floating-agent-overlay-port.mjs"];
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "workspace-focus-preview-output");
const NORMAL_VIEWS=["normal"];
const VIEWS = ["focus","restored-normal"];
const SELECTION_VIEWS=["focus-selected"];
const TITLE_VIEWS=["title-draft","title-acknowledged"];
const TITLE_AFTER="The Ferry — acknowledged";
let previewCell="none",previewStage="admission";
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


 
async function readSyntheticBook(page, fixture, expectedTitle=CHAPTER) {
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
  }, { ...fixture, title: TITLE, chapterTitle: expectedTitle, body: BODY });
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
    const nav = root?.querySelector(":scope > .workspace-mobile-actions");
    const anchor = root?.querySelector(':scope > [data-testid="ambient-panel"]');
    const hamburger = root?.querySelector('[data-testid="mobile-workspace-menu"]');
    if (!root || !header || !main || !anchor || (!nav && (!hamburger || !matchMedia("(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)").matches || !hamburger.getClientRects().length))) return null;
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
      closureError: Math.abs(cursor-bottom), children: measured, anchorZero: true, flowFallback: false };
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
  const mic = await page.locator('.manuscript-meta button[aria-label="Start dictation"]').elementHandle();
  const title = await page.getByRole("textbox", { name: "Chapter title" }).elementHandle();
  refuse(editor && owner && mic && title, "physical-header-owner");
  try {
    const admitted = await page.evaluate(({ editor,owner,mic,title,body,chapter }) => {
      if (window.jmc251Occurrence || Reflect.get(editor,"value") !== body || title.value !== chapter) return false;
      const voice = window.studio.voice, settings = voice.settings;
      const counts = { beforeinput:0,input:0,change:0,compositionstart:0,compositionupdate:0,compositionend:0,keydown:0,pointerdown:0 };
      for (const type of Object.keys(counts)) editor.addEventListener(type, () => { counts[type]++; }, true);
      Object.defineProperty(window,"jmc251Occurrence",{configurable:false,value:Object.freeze({
        read(expectedTitle) {
          const workspace = editor.closest('[data-testid="workspace-view"]');
          const matches = workspace ? [...workspace.querySelectorAll('.manuscript-meta button[aria-label="Start dictation"],.manuscript-meta button[aria-label="Stop dictation"],.manuscript-meta button[aria-label="Stop transcription"]')] : [];
          return {sameEditor:editor.isConnected && document.querySelector('[data-testid="manuscript-text"]')===editor,
            sameOwner:owner.isConnected && document.querySelector('[data-testid="ambient-panel"]')===owner,
            sameMic:mic.isConnected && matches.length===1 && matches[0]===mic,
            sameTitle:title.isConnected && document.querySelector('input[aria-label="Chapter title"]')===title,
            sameBody:Reflect.get(editor,"value")===body,sameTitleValue:title.value===expectedTitle,
            sameVoice:window.studio.voice===voice && voice.settings===settings,
            start:Reflect.get(editor,"selectionStart"),end:Reflect.get(editor,"selectionEnd"),counts:{...counts}};
        }
      })});
      return true;
    }, {editor,owner,mic,title,body:BODY,chapter:CHAPTER});
    refuse(admitted,"physical-header-admission");
  } finally { for (const handle of [editor,owner,mic,title]) await handle.dispose(); }
}
async function occurrence(page,expectedTitle=CHAPTER) {
  refuse(expectedTitle===CHAPTER||expectedTitle===TITLE_AFTER,"focus-title-scope");
  const x = await page.evaluate(title => window.jmc251Occurrence?.read(title) ?? null,expectedTitle);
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
// Exact current product focus measurement; expected state is not written into the page.
async function measureFocus(page,size,theme,expectedState,expectedTitle,selected) {
  const focus=expectedState==="focus";
  const evidence=await page.evaluate(({size,theme,focus,expectedTitle,selected,lines})=>{
    const reasons=[],rect=e=>{const r=e?.getBoundingClientRect();return r&&r.width>0&&r.height>0?{x:r.x,y:r.y,width:r.width,height:r.height}:null;};
    const inside=(a,b)=>!!a&&!!b&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const intersect=(a,b)=>{if(!a||!b)return null;const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y),right=Math.min(a.x+a.width,b.x+b.width),bottom=Math.min(a.y+a.height,b.y+b.height);return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;};
    const shown=e=>!!e&&e.isConnected&&!!rect(e)&&[...function*(){for(let p=e;p;p=p.parentElement)yield p;}()].every(p=>{
      const s=getComputedStyle(p);return s.display!=="none"&&s.visibility==="visible"&&Number(s.opacity)>0;
    });
    const one=(scope,selector)=>{const a=scope?.querySelectorAll(selector);return a?.length===1?a[0]:null;};
    const client=e=>{const r=e?.getBoundingClientRect();return r&&e.clientWidth>0&&e.clientHeight>0?{x:r.x+e.clientLeft,y:r.y+e.clientTop,width:e.clientWidth,height:e.clientHeight}:null;};
    const viewport=visualViewport,root=document.getElementById("root"),workspace=one(document,'[data-testid="workspace-view"]');
    if(!root||!workspace||!viewport||viewport.scale!==1||viewport.offsetLeft!==0||viewport.offsetTop!==0||
      innerWidth!==size.width||innerHeight!==size.height||document.documentElement.dataset.theme!==theme)return null;
    const pad=getComputedStyle(root),px=v=>/^\d+(?:\.\d+)?px$/.test(v)?Number.parseFloat(v):NaN;
    const [top,right,bottom,left]=[pad.paddingTop,pad.paddingRight,pad.paddingBottom,pad.paddingLeft].map(px);
    const safe={x:left,y:top,width:viewport.width-left-right,height:viewport.height-top-bottom};
    if(!Object.values(safe).every(Number.isFinite)||safe.width<=0||safe.height<=0)return null;
    const clipFor=(e,base)=>{let c=base;for(let p=e;p;p=p.parentElement){
      const s=getComputedStyle(p);if((s.clipPath&&s.clipPath!=="none")||(s.maskImage&&s.maskImage!=="none"))return null;
      const x=["hidden","clip","auto","scroll","overlay"].includes(s.overflowX),y=["hidden","clip","auto","scroll","overlay"].includes(s.overflowY);
      if((x||y)&&p!==e){const v=client(p);if(!v||s.transform!=="none"||!c)return null;c=intersect(c,{x:x?v.x:c.x,y:y?v.y:c.y,width:x?v.width:c.width,height:y?v.height:c.height});}
    }return c;};
    const sample=(e,r)=>!!e&&!!r&&[[r.x+r.width/2,r.y+r.height/2],[r.x+2,r.y+r.height/2],[r.x+r.width-2,r.y+r.height/2],
      [r.x+r.width/2,r.y+2],[r.x+r.width/2,r.y+r.height-2]].every(([x,y])=>e.contains(document.elementFromPoint(x,y)));
    const target=(e,clip)=>{const r=rect(e);return shown(e)&&e instanceof HTMLButtonElement&&e.tabIndex>=0&&!e.matches(":disabled,[aria-disabled=true]")&&!e.closest("[inert],[aria-hidden=true]")&&r.width>=44&&r.height>=44&&inside(r,clipFor(e,clip))&&sample(e,r);};
    const editor=one(workspace,'[data-testid="manuscript-text"]'),manuscript=editor?.closest(".manuscript-page"),outer=editor?.closest("main.workspace-main > section.thin-scroll"),inner=editor?.closest(".cm-scroller");
    const header=one(workspace,'[data-testid="workspace-header"]'),save=one(header,'[data-testid="save-status"]');
    const title=one(manuscript,'input.chapter-title[aria-label="Chapter title"]'),counts=one(manuscript,'[data-testid="manuscript-chapter-counts"]');
    const mic=one(manuscript,'button[aria-label="Start dictation"]'),exit=one(header,'button[data-testid="exit-writing-focus"]');
    const replace=one(manuscript,'button[data-testid="replace-selection"]');
    if(!editor||!manuscript||!outer||!inner||!outer.contains(inner)||!header||!save||!title||!counts||!mic)return null;
    const chrome=intersect(intersect(safe,client(outer)),rect(manuscript)),clip=intersect(intersect(safe,client(outer)),client(inner));
    if(!chrome||!clip)return null;
    const textRects=node=>{const r=document.createRange();r.selectNodeContents(node);return [...r.getClientRects()].map(v=>({x:v.x,y:v.y,width:v.width,height:v.height})).filter(v=>v.width>0&&v.height>0);};
    const first=[...editor.querySelectorAll(".cm-line")].slice(0,2),firstRects=first.map((node,i)=>node.textContent===lines[i]?textRects(node):[]);
    const readable=firstRects.map((rr,i)=>rr.length>0&&rr.every(r=>inside(r,clipFor(first[i],clip))&&first[i].contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))));
    const hiddenCounts=()=>{const s=getComputedStyle(counts),r=counts.getBoundingClientRect();return s.position==="absolute"&&r.width<=1&&r.height<=1&&
      (/^inset\(50%(?: 50%){0,3}\)$/.test(s.clipPath)||/^rect\(0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?\)$/.test(s.clip))&&
      ["hidden","clip"].includes(s.overflowX)&&["hidden","clip"].includes(s.overflowY)&&s.transform==="none"&&(!s.maskImage||s.maskImage==="none")&&
      !counts.querySelector("button,input,select,textarea,a[href],[tabindex],[contenteditable=true]")&&!counts.closest("[inert],[aria-hidden=true]");};
    const titleHidden=title.hidden&&title.getClientRects().length===0,countsHidden=hiddenCounts();
    const normalChrome=[...workspace.querySelectorAll('[data-testid="workspace-tool-strip"],[data-testid="mobile-workspace-menu"],[data-testid="open-book-tools"],[data-testid="chapter-rail"],[data-testid="chat-panel"],nav[aria-label="Workspace actions"],button[aria-label="Back to library"]')].some(shown);
    const micRect=rect(mic),micReachable=target(mic,chrome)&&mic.getAttribute("aria-pressed")==="false"&&mic.getAttribute("aria-disabled")===null;
    const exitRect=rect(exit),exitReachable=target(exit,safe),replaceRect=rect(replace),replaceReachable=target(replace,chrome)&&replace?.getAttribute("aria-pressed")==="false";
    const titleRect=rect(title),titleReachable=shown(title)&&inside(titleRect,clipFor(title,chrome))&&sample(title,titleRect);
    const currentFocus=workspace.getAttribute("data-writing-focus")==="true",editorFocused=editor.contains(document.activeElement);
    const saveRect=rect(save),saveVisible=shown(save)&&inside(saveRect,clipFor(save,safe));
    const ambient=one(workspace,'[data-testid="ambient-panel"]'),avatars=[...document.querySelectorAll('[data-testid="floating-voice-avatar-open"]')].filter(shown),local=one(ambient,'[data-testid="ambient-toggle"]');
    const mode=ambient?.getAttribute("data-ambient-presentation")??null;
    if(!["floating-avatar","more-fallback","launcher","strip"].includes(mode)||avatars.length>1)return null;
    const avatarRect=avatars.length?rect(avatars[0]):null,avatarExposed=avatars.length===1&&target(avatars[0],safe);
    const localRect=shown(local)?rect(local):null,localExposed=target(local,safe);
    const readingExposed=mode==="floating-avatar"?avatarExposed&&localRect===null:mode==="launcher"||mode==="strip"?localExposed&&avatarRect===null:false;
    if(currentFocus!==focus)reasons.push("focus-state");
    if(title.value!==expectedTitle||(focus?(!titleHidden||!countsHidden):(!titleReachable||countsHidden)))reasons.push("title-counts-state");
    if(focus?normalChrome||!exitReachable||!editorFocused:!normalChrome||!!exitRect)reasons.push("chrome-owner");
    if(!micReachable)reasons.push("mic-target");if(!saveVisible)reasons.push("save-status");
    if(selected?!replaceReachable:!!replaceRect)reasons.push("replace-state");
    if(readable.length!==2||!readable.every(Boolean))reasons.push("first-two-prose");
    if(!readingExposed)reasons.push("reading-target");
    if(outer.scrollTop!==0)reasons.push("not-top");
    return {safe,header:rect(header),main:rect(outer),titleRect,titleHidden,titleReachable,countsHidden,normalChrome,exitRect,exitReachable,
      micRect,micReachable,replaceRect,replaceReachable,saveVisible,saveRect,currentFocus,editorFocused,firstProse:firstRects[0]?.[0]??null,firstTwoReadable:readable,
      mode,avatarRect,avatarExposed,localRect,localExposed,readingExposed,reasons:[...new Set(reasons)].sort()};
  },{size,theme,focus,expectedTitle,selected,lines:LINES.slice(0,2)});
  refuse(evidence,"focus-measure-owner");
  return evidence;
}

async function focusShot(page,size,theme,view,expectedState,expectedTitle,selected,shots) {
  await returnTop(page);
  await stableFrame(page);
  const before=await measureFocus(page,size,theme,expectedState,expectedTitle,selected),current=await occurrence(page,expectedTitle);
  await idlePort(page);
  const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  await stableFrame(page);
  const after=await measureFocus(page,size,theme,expectedState,expectedTitle,selected);
  refuse(isDeepStrictEqual(before,after)&&isDeepStrictEqual(current,await occurrence(page,expectedTitle)),"focus-unstable-frame");
  shots.push({view,frame:"top",png,evidence:before,current,qualified:before.reasons.length===0});
  return before.reasons.length===0;
}

async function walkFocus(browser,port,size,theme,commit,group) {
  const origin="http://127.0.0.1:"+port;
  const context=await browser.newContext({viewport:size,colorScheme:theme,serviceWorkers:"block",deviceScaleFactor:1,acceptDownloads:false});
  let unsafe=false,pageError=false,page,result;
  const shots=[],views=[];
  previewStage="boot";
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
    previewStage="fixture";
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
    previewStage="idle";
    const grab=async(view,state,title,selected=false)=>{
      previewStage=view;safe();
      const qualified=await focusShot(page,size,theme,view,state,title,selected,shots);
      views.push({view,qualified});safe();
    };
    let expectedTitle=CHAPTER, titleReceipt=null, titleDraftReceipt=null;
    if(group==="normal"){
      await grab("normal","normal",CHAPTER);
    }else if(group==="focus"){
      previewStage="focus";await first.click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="workspace-view"]')?.getAttribute("data-writing-focus")==="true",null,{timeout:5000});
      await grab("focus","focus",CHAPTER);
      previewStage="restored-normal";const exit=page.getByTestId("exit-writing-focus");
      await click44(exit,"focus-exit");
      await page.waitForFunction(()=>document.querySelector('[data-testid="workspace-view"]')?.getAttribute("data-writing-focus")==="false",null,{timeout:5000});
      await grab("restored-normal","normal",CHAPTER);
    }else if(group==="selection"){
      previewStage="focus-selected";await first.click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="workspace-view"]')?.getAttribute("data-writing-focus")==="true",null,{timeout:5000});
      await editor.press("Control+Home");await editor.press("Shift+End");
      const selected=await occurrence(page);
      refuse(selected.start===0&&selected.end===LINES[0].length&&selected.counts.keydown>=2&&selected.counts.pointerdown>=1,"focus-selection");
      await grab("focus-selected","focus",CHAPTER,true);
    }else{
      previewStage="title-draft";
      const title=page.getByRole("textbox",{name:"Chapter title",exact:true});
      refuse(await title.count()===1,"focus-title-owner");
      // Transparent one-operation observation: actual browser storage remains the only author of the result.
      await page.evaluate(({fixture,before,newTitle,body})=>{
        const chapters=window.studio.chapters,real=chapters.updateMeta;
        if(typeof real!=="function"||window.focusTitleReceipt)throw new Error("title observation refused");
        let calls=0,ack=false;
        chapters.updateMeta=async (bookId,chapterId,patch,base)=>{
          if(calls!==0||bookId!==fixture.bookId||chapterId!==fixture.chapterId||Object.keys(patch).join(",")!=="title"||patch.title!==newTitle||
            base?.baseVersion!==before.version||base?.baseHash!==before.chapterHash)throw new Error("title operation refused");
          calls++;
          const result=await Reflect.apply(real,chapters,[bookId,chapterId,patch,base]);
          const c=result?.data?.chapter;
          ack=result?.ok===true&&result.data.status==="saved"&&c?.id===chapterId&&c?.title===newTitle&&
            c?.content===body&&c?.version===before.version+1&&typeof c.hash==="string"&&/^[a-f0-9]{64}$/.test(c.hash)&&c.hash!==before.chapterHash;
          return result;
        };
        Object.defineProperty(window,"focusTitleReceipt",{value:()=>({calls,ack}),configurable:false});
      },{fixture,before:{version:before.version,chapterHash:before.chapterHash},newTitle:TITLE_AFTER,body:BODY});
      await title.fill(TITLE_AFTER);
      const readDraft=()=>page.evaluate(()=>{
        const receipt=window.focusTitleReceipt?.(),input=document.querySelector('input.chapter-title[aria-label="Chapter title"]');
        return {calls:receipt?.calls,ack:receipt?.ack,titleFocused:!!input&&document.activeElement===input};
      });
      refuse(isDeepStrictEqual(await readDraft(),{calls:0,ack:false,titleFocused:true}),"focus-title-before-operation");
      await grab("title-draft","normal",TITLE_AFTER);
      titleDraftReceipt=await readDraft();
      refuse(isDeepStrictEqual(titleDraftReceipt,{calls:0,ack:false,titleFocused:true}),"focus-title-draft-retained");
      previewStage="title-acknowledged";
      await first.click();
      await page.waitForFunction(()=>window.focusTitleReceipt?.().ack===true,null,{timeout:10000});
      titleReceipt=await page.evaluate(()=>window.focusTitleReceipt());
      refuse(titleReceipt.calls===1&&titleReceipt.ack===true,"focus-title-ack");
      expectedTitle=TITLE_AFTER;
      // Wait for actual focus; if the acknowledged title did not enter focus, retain this truthful diagnostic.
      try{await page.waitForFunction(()=>document.querySelector('[data-testid="workspace-view"]')?.getAttribute("data-writing-focus")==="true",null,{timeout:3000});}catch{}
      await grab("title-acknowledged","focus",TITLE_AFTER);
    }
    previewStage="cold";
    const after=await readSyntheticBook(page,fixture,expectedTitle),finalOccurrence=await occurrence(page,expectedTitle);
    const normalizedTitleProjection=source=>{
      const o=JSON.parse(source.projection),c=o.chapters[0];
      delete c.title;delete c.version;delete c.hash;delete c.updatedAt;delete o.book.updatedAt;
      return o;
    };
    const savedCorrect=group!=="title"?isDeepStrictEqual(before,after):
      after.version===before.version+1&&after.chapterHash!==before.chapterHash&&titleReceipt?.calls===1&&titleReceipt.ack===true&&
      isDeepStrictEqual(normalizedTitleProjection(before),normalizedTitleProjection(after));
    refuse(savedCorrect&&await voiceRefusal(page)&&await noConnections(page)&&await idlePort(page),"focus-source-after");
    await page.reload();await page.getByTestId("library-view").waitFor();
    const coldBuild=await verifyBuild(page,commit),cold=await readSyntheticBook(page,fixture,expectedTitle);
    refuse(coldBuild&&isDeepStrictEqual(after,cold)&&await genuineRefusal(page,fixture.bookId)&&await voiceRefusal(page)&&await noConnections(page)&&
      await page.evaluate(()=>!window.jmc251Occurrence&&!window.focusTitleReceipt),"focus-cold-source");
    safe();
    result={shots,views,group,buildIdentity,coldBuild,beforeHash:before.chapterHash,beforeVersion:before.version,chapterHash:after.chapterHash,version:after.version,
      coldUnchanged:true,coldRefusal:true,finalOccurrence,titleReceipt,titleDraftReceipt,qualified:views.every(v=>v.qualified)};
  } finally { await context.close(); }
  refuse(!unsafe&&!pageError,"unsafe-header-browser-close");
  return result;
}
async function main(){
  refuse(isDeepStrictEqual(process.argv.slice(2),["--capture-only"]),"explicit-focus-capture-only");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  const clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean()&&
    (!process.env.GITHUB_SHA||process.env.GITHUB_SHA===commit)&&isDeepStrictEqual(SIZES,JMC251_SIZES),"header-source-admission");
  const scripts=await scriptIdentity(),lockSha256=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild();
  await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"header-output-path");
  const server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],scenarios=[],failedCells=[];let browser,browserVersion,total=0;
  try{
    browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const size of SIZES)for(const theme of THEMES)for(const group of ["normal","focus","selection","title"]){
      previewCell=theme+"-"+size.width+"x"+size.height+"-"+group;previewStage="boot";
      let result;
      try { result=await walkFocus(browser,server.address().port,size,theme,commit,group); }
      catch {
        // This independent context produced no admitted cell. Its in-memory frames are discarded.
        failedCells.push({size,theme,group,stage:previewStage});
        console.log("[workspace-focus-preview] cell-red "+previewCell+" "+previewStage);
        continue;
      }
      const {shots,...scenario}=result;
      scenarios.push({size,theme,...scenario});
      for(const {view,frame,png,...evidence} of shots){
        refuse((group==="normal"?NORMAL_VIEWS:group==="focus"?VIEWS:group==="selection"?SELECTION_VIEWS:TITLE_VIEWS).includes(view)&&frame==="top","focus-shot-role");
        const name=theme+"-"+size.width+"x"+size.height+"-"+group+"-"+view+"-"+frame+".png";
        const pixelsSha256=verifyPng(png,size,total);total+=png.length;
        await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
        captures.push({name,view,frame,theme,group,viewport:size,bytes:png.length,sha256:sha256(png),pixelsSha256,...evidence});
      }
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  previewCell="none";previewStage="custody";
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readFile(join(root,"bun.lock")))===lockSha256&&isDeepStrictEqual(await scriptIdentity(),scripts),"header-source-build-changed");
  const names=captures.map(c=>c.name).sort();
  refuse(scenarios.length>0&&scenarios.length+failedCells.length===48&&new Set(names).size===names.length&&isDeepStrictEqual((await readdir(OUTPUT)).sort(),names),"header-output-set");
  const expected=[];
  for(const s of scenarios){
    refuse(isDeepStrictEqual(s.views.map(v=>v.view),s.group==="normal"?NORMAL_VIEWS:s.group==="focus"?VIEWS:s.group==="selection"?SELECTION_VIEWS:TITLE_VIEWS)&&s.coldUnchanged&&s.coldRefusal,"focus-scenario-set");
    for(const v of s.views)expected.push(s.theme+"-"+s.size.width+"x"+s.size.height+"-"+s.group+"-"+v.view+"-top.png");
  }
  refuse(isDeepStrictEqual(expected.sort(),names),"header-complete-frames");
  for(const c of captures){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    refuse(info.isFile()&&!info.isSymbolicLink()&&info.size===BigInt(c.bytes)&&sha256(await readCaptureFile(file,info,c.bytes))===c.sha256,"header-png-custody");}
  const qualified=failedCells.length===0&&scenarios.every(s=>s.qualified);
  const manifest={commit,tree,lockSha256,scripts,fixtureDigest,artifact:{digest:build.digest,files:build.files},browserVersion,
    status:qualified?"passed":"not-qualified-diagnostic",qualified,previewOnly:true,expectedCells:48,normalViews:NORMAL_VIEWS,views:VIEWS,selectionViews:SELECTION_VIEWS,titleViews:TITLE_VIEWS,captures,scenarios,failedCells,
    notRun:["Workspace menu open/close","Keyboard-like resize and actual pending title frame","Native/macOS/iOS","Dynamic Type","Recording/transcription/cancellation/retained charge receipt","Real audio/provider/model","Measured old-source baseline"]};
  await publishManifest(qualified?"receipt.json":"diagnostic.json",manifest,names);
  console.log("[workspace-focus-preview] "+manifest.status+": "+scenarios.length+" cells; "+captures.length+" frames; "+failedCells.length+" failed cells");
  if(!qualified)process.exitCode=1;
}
main().catch(()=>{console.error("[workspace-focus-preview] producer-abort "+previewCell+" "+previewStage);process.exitCode=1;});
