#!/usr/bin/env node
/** Isolated synthetic preview of reviewed workspace layout candidate; no voice/model call. */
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
const SCRIPT = "scripts/workspace-layout-preview-capture.mjs";
const SOURCE_PATHS = [SCRIPT, "scripts/jmc251-header-geometry.mjs", "scripts/floating-agent-overlay-geometry.mjs", "scripts/fixtures/floating-agent-overlay-port.mjs"];
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "workspace-layout-preview-output");
const VIEWS = ["idle","selected","armed","armed-collapsed","focused-collapsed","restored-idle","refusal"];
const LANDSCAPE = "(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)";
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
        read() {
          const workspace = editor.closest('[data-testid="workspace-view"]');
          const matches = workspace ? [...workspace.querySelectorAll('.manuscript-meta button[aria-label="Start dictation"],.manuscript-meta button[aria-label="Stop dictation"],.manuscript-meta button[aria-label="Stop transcription"]')] : [];
          return {sameEditor:editor.isConnected && document.querySelector('[data-testid="manuscript-text"]')===editor,
            sameOwner:owner.isConnected && document.querySelector('[data-testid="ambient-panel"]')===owner,
            sameMic:mic.isConnected && matches.length===1 && matches[0]===mic,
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
async function jointAvatar(page,size,theme) {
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
  return {mode,qualified:mode==="floating-avatar"&&!!closure&&Array.isArray(geometry?.reasons)&&geometry.reasons.length===0,
    closure, avatarTarget:geometry?.avatarTarget??null, firstTwoReadable:geometry?.firstTwoReadable??null,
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
  const combined=joint?await jointAvatar(page,{width:e.width,height:e.height},e.theme):null;
  return {geometry,current,combined};
}
async function snap(page,e,joint,view,frame,shot) {
  await stableFrame(page);
  const before=await measureFrame(page,e,joint);
  const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  const after=await measureFrame(page,e,joint);
  refuse(isDeepStrictEqual(before,after),"header-unstable-frame");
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
        const controls=await snap(page,expectedCase(size,theme,commit,state,replace,notice,"controls",up.before),false,view,"controls",shot);
        const proseScroll=await wheel(page,Math.min(120,Math.max(44,Math.floor(size.height/3))));
        if(proseScroll.after!==proseScroll.before) {
          const prose=await snap(page,expectedCase(size,theme,commit,state,replace,notice,"prose",proseScroll.before),false,view,"prose",shot);
          return {view,paired:true,qualified:checkJmc251ScrollPair(controls.geometry,prose.geometry) &&
            (controls.geometry.titleReachable||prose.geometry.titleReachable)};
        }
        throw new CaptureRefusal("header-pair-prose-scroll");
      }
    }
    await returnTop(page);
  }
  const top=await snap(page,e,joint,view,"top",shot);
  return {view,paired:false,qualified:top.geometry.reasons.length===0&&(!joint||top.combined?.qualified===true)};
}
// Menu proof is independent of the manuscript/header geometry while the modal owns paint.
// No click-through, CSS alteration, focus fabrication, or use of a hidden fallback control.
async function capturePreviewMenu(page,size,shots) {
  await returnTop(page);
  const landscape = size.width >= 480 && size.width <= 999 && size.height <= 480 && size.width > size.height;
  refuse(await page.evaluate(query => matchMedia(query).matches, LANDSCAPE) === landscape,"preview-media-mismatch");
  const hamburger=page.getByTestId("mobile-workspace-menu");
  if(landscape) { try { await hamburger.waitFor({state:"visible",timeout:5000}); } catch {} }
  const landscapeRoute=landscape&&await hamburger.count()===1&&await hamburger.isVisible();
  const launcherId = landscapeRoute ? "mobile-workspace-menu" : size.width < 700 ? "mobile-more" : "open-book-tools";
  const launcher = page.getByTestId(launcherId);
  const menu = landscapeRoute ? page.getByTestId("landscape-workspace-menu") : page.getByRole("dialog",{name:"More",exact:true});
  await launcher.waitFor({state:"visible",timeout:5000});
  refuse(await launcher.count()===1,"preview-menu-launcher-ambiguous");
  const physical = await launcher.elementHandle();
  refuse(physical,"preview-menu-owner");
  const routeIds = landscapeRoute ? ["landscape-menu-chapters","landscape-menu-search","landscape-menu-agent","landscape-menu-more"] :
    ["more-settings","more-agent","more-reader-review"];
  try {
    const closedNav = await page.evaluate(() => {
      const nav = document.querySelector('.workspace-mobile-actions');
      return !!nav && nav.getClientRects().length > 0 && getComputedStyle(nav).display !== "none";
    });
    refuse(landscapeRoute ? !closedNav : closedNav === (size.width < 700),"preview-menu-navigation-state");
    const launcherBox = await physical.evaluate(node => {
      const r=node.getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height};
    });
    const clippedLauncher=await physical.evaluate(e=>{
      const b=e.getBoundingClientRect(),r={x:b.x,y:b.y,width:b.width,height:b.height};
    const fullClip = (e,r) => {
      for(let n=e;n;n=n.parentElement){
        const st=getComputedStyle(n);
        if(st.visibility!=="visible"||st.display==="none"||Number(st.opacity)<=0||st.clipPath!=="none"||
          (st.maskImage&&st.maskImage!=="none")||(st.clip&&st.clip!=="auto"))return false;
        const clipsX=st.overflowX!=="visible",clipsY=st.overflowY!=="visible";
        if(n!==e&&(clipsX||clipsY)){
          if(st.transform!=="none"||(st.scale&&st.scale!=="none"))return false;
          const p=n.getBoundingClientRect(),left=p.left+n.clientLeft,top=p.top+n.clientTop;
          if((clipsX&&(r.x<left||r.x+r.width>left+n.clientWidth))||
             (clipsY&&(r.y<top||r.y+r.height>top+n.clientHeight)))return false;
        }
      }
      return true;
    };
      return fullClip(e,r);
    });
    refuse(clippedLauncher,"preview-menu-launcher-clipped");
    await click44(launcher,"preview-menu-open");
    try {
      await menu.waitFor({state:"visible",timeout:5000});
      if (landscapeRoute) await page.waitForFunction(() => document.querySelector('[data-testid="landscape-workspace-menu"]')?.getAttribute("data-landscape-menu-qualified")==="true",null,{timeout:5000});
    } catch {
      // Only a current, finite actual product refusal can qualify a safe missing-menu diagnostic.
      const refusal=page.getByTestId("app-notice");
      const copy=["The workspace menu did not fit without covering current controls.","The workspace menu no longer fits without covering current controls.","The workspace menu cannot fit without covering current controls. Close or resolve the current window, then try again."];
      const measureRefusal=async()=>{
        if(!landscapeRoute||await menu.isVisible()||await launcher.getAttribute("aria-expanded")!=="false"||await refusal.count()!==1||!await refusal.isVisible())return null;
        const matches=[];
        for(let i=0;i<copy.length;i++)if(await refusal.getByText(copy[i],{exact:true}).count()===1&&await refusal.getByText(copy[i],{exact:true}).isVisible())matches.push(i);
        if(matches.length!==1)return null;
        return refusal.evaluate((node,reason)=>{
          const b=node.getBoundingClientRect(),rect={x:b.x,y:b.y,width:b.width,height:b.height};
          return rect.width>0&&rect.height>0&&rect.x>=0&&rect.y>=0&&rect.x+rect.width<=innerWidth&&rect.y+rect.height<=innerHeight?{reason,rect}:null;
        },matches[0]);
      };
      await stableFrame(page);
      const first=await measureRefusal();refuse(first,"preview-menu-open-missing");
      const current=await occurrence(page);await idlePort(page);
      const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
      refuse(isDeepStrictEqual(first,await measureRefusal())&&isDeepStrictEqual(current,await occurrence(page)),"preview-menu-refusal-unstable");
      await click44(refusal.getByRole("button",{name:"Dismiss",exact:true}),"preview-menu-refusal-dismiss");
      await refusal.waitFor({state:"hidden"});await idlePort(page);
      shots.push({view:"menu-refusal",frame:"top",png,current,refusalEvidence:first,launcherBox});
      return {kind:"unavailable",landscape,landscapeRoute,qualified:false};
    }
    refuse(await menu.count()===1,"preview-menu-ambiguous");
    const menuNode = await menu.elementHandle();
    refuse(menuNode,"preview-menu-physical");
    try {
      const measure = () => page.evaluate(({node,button,ids,landscape})=>{
        const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
        const inside=r=>r.width>0&&r.height>0&&r.x>=0&&r.y>=0&&r.x+r.width<=innerWidth&&r.y+r.height<=innerHeight;
    const fullClip = (e,r) => {
      for(let n=e;n;n=n.parentElement){
        const st=getComputedStyle(n);
        if(st.visibility!=="visible"||st.display==="none"||Number(st.opacity)<=0||st.clipPath!=="none"||
          (st.maskImage&&st.maskImage!=="none")||(st.clip&&st.clip!=="auto"))return false;
        const clipsX=st.overflowX!=="visible",clipsY=st.overflowY!=="visible";
        if(n!==e&&(clipsX||clipsY)){
          if(st.transform!=="none"||(st.scale&&st.scale!=="none"))return false;
          const p=n.getBoundingClientRect(),left=p.left+n.clientLeft,top=p.top+n.clientTop;
          if((clipsX&&(r.x<left||r.x+r.width>left+n.clientWidth))||
             (clipsY&&(r.y<top||r.y+r.height>top+n.clientHeight)))return false;
        }
      }
      return true;
    };
        const hit=(e,r)=>inside(r)&&fullClip(e,r)&&r.width>=44&&r.height>=44&&e instanceof HTMLButtonElement&&!e.matches(":disabled,[aria-disabled=true]")&&
          e.tabIndex>=0&&!e.closest("[aria-hidden=true],[inert]")&&[[r.x+r.width/2,r.y+r.height/2],[r.x+2,r.y+r.height/2],
          [r.x+r.width-2,r.y+r.height/2],[r.x+r.width/2,r.y+2],[r.x+r.width/2,r.y+r.height-2]].every(([x,y])=>e.contains(document.elementFromPoint(x,y)));
        if(!node.isConnected||!button.isConnected||node.getAttribute("role")!=="dialog"||
          document.querySelectorAll('[role="dialog"][data-state="open"]').length!==1||
          (landscape && node.getAttribute("data-landscape-menu-qualified")!=="true"))return null;
        const rect=box(node);
        if(!inside(rect)||!(node.contains(document.activeElement)||document.activeElement===node))return null;
        const targets=ids.map(id=>{
          const items=node.querySelectorAll('[data-testid="'+id+'"]');
          if(items.length!==1)return null;
          const element=items[0],b=box(element);
          return {id,rect:b,exposed:hit(element,b)};
        });
        const closes=node.querySelectorAll('button[aria-label="Close"]');
        if(targets.some(t=>!t)||closes.length!==1)return null;
        const closeRect=box(closes[0]),closeExposed=hit(closes[0],closeRect);
        const ambient=document.querySelectorAll('[data-testid="ambient-panel"]');
        const micro=document.querySelectorAll('.manuscript-meta button[aria-label="Start dictation"]');
        const avatars=[...document.querySelectorAll('[data-testid="floating-voice-avatar-open"]')].filter(e=>e.getClientRects().length>0);
        const fallback=[...document.querySelectorAll('[data-testid="ambient-panel"] [data-testid="ambient-toggle"]')].filter(e=>e.getClientRects().length>0);
        if(ambient.length!==1||micro.length!==1||avatars.length>1||fallback.length>1)return null;
        const mode=ambient[0].getAttribute("data-ambient-presentation");
        if(!["floating-avatar","more-fallback","launcher","strip"].includes(mode))return null;
        const micRect=box(micro[0]),micExposed=hit(micro[0],micRect);
        const avatarRect=avatars.length?box(avatars[0]):null,avatarExposed=avatars.length?hit(avatars[0],avatarRect):false;
        const fallbackRect=fallback.length?box(fallback[0]):null,fallbackExposed=fallback.length?hit(fallback[0],fallbackRect):false;
        // More-only is an observed route, not positive proof of its nested reading action in this frame.
        const readingExposed=mode==="floating-avatar"?avatarExposed&&fallbackRect===null:((mode==="launcher"||mode==="strip")&&avatarRect===null&&fallbackExposed);
        return {rect,targets,landscape,mode,micRect,micExposed,avatarRect,avatarExposed,fallbackRect,fallbackExposed,closeRect,closeExposed,
          qualified:closeExposed&&(landscape?targets.every(t=>t.exposed)&&micExposed&&readingExposed:targets.slice(0,2).every(t=>t.exposed))};
      },{node:menuNode,button:physical,ids:routeIds,landscape:landscapeRoute});
      await stableFrame(page);
      const before=await measure();
      refuse(before,"preview-menu-initial-proof");
      const current=await occurrence(page);await idlePort(page);
      const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
      await stableFrame(page);
      const after=await measure();
      refuse(isDeepStrictEqual(before,after)&&isDeepStrictEqual(current,await occurrence(page)),"preview-menu-unstable");
      await page.keyboard.press("Escape");
      await menu.waitFor({state:"hidden"});
      await page.waitForFunction(button=>button.isConnected&&document.activeElement===button,physical,{timeout:5000});
      refuse(await launcher.evaluate(node=>node===document.activeElement)&&
        await page.evaluate(button=>button===document.activeElement,physical),"preview-menu-return-owner");
      await idlePort(page);
      shots.push({view:"menu-open",frame:"top",png,current,menuEvidence:before,launcherBox,focusReturned:true});
      return {kind:"opened",landscape,landscapeRoute,qualified:before.qualified&&landscape===landscapeRoute};
    } finally { await menuNode.dispose(); }
  } finally { await physical.dispose(); }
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
    await grab("idle","idle","absent");
    const previewMenu=await capturePreviewMenu(page,size,shots);
    safe();
    await first.click();
    await editor.press("Control+Home");
    await editor.press("Shift+End");
    let selected=await occurrence(page);
    refuse(selected.start===0&&selected.end===LINES[0].length&&selected.counts.keydown>=2&&selected.counts.pointerdown>=1,"header-exact-real-selection");
    await grab("selected","selected","selection");
    await returnTop(page);
    await click44(replace,"header-arm");
    refuse(await replace.getAttribute("aria-pressed")==="true","header-arm-state");
    await grab("armed","armed","armed");
    await first.click();
    await editor.press("ArrowRight");
    let collapsed=await occurrence(page);
    refuse(collapsed.start===collapsed.end&&await replace.getAttribute("aria-pressed")==="true","header-arm-retained");
    await grab("armed-collapsed","armed","armed");
    await returnTop(page);
    await click44(replace,"header-disarm");
    refuse(await replace.getAttribute("aria-pressed")==="false"&&await replace.getAttribute("aria-disabled")==="true"&&
      await replace.evaluate(n=>n.ownerDocument.activeElement===n),"header-contextual-focused");
    await grab("focused-collapsed","focused-collapsed","focused-disabled");
    await first.click();
    await replace.waitFor({state:"detached"});
    await grab("restored-idle","idle","absent");
    refuse(await voiceRefusal(page),"header-before-real-refusal");
    await returnTop(page);
    await click44(mic,"header-refusal");
    await page.getByTestId("manuscript-editor").getByRole("alert").filter({hasText:VOICE_REFUSAL}).waitFor({state:"visible"});
    await mic.waitFor({state:"visible"});
    await grab("refusal","refusal","absent",VOICE_REFUSAL);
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
    const restoredFlow=!!idle&&!!restored&&["meta","title","mic","firstProse","outerScroll"].every(key=>
      isDeepStrictEqual(idle.geometry[key],restored.geometry[key]))&&
      isDeepStrictEqual(idle.combined?.closure,restored.combined?.closure);
    result={shots,views,buildIdentity,coldBuild,chapterHash:before.chapterHash,version:before.version,
      unchanged:true,coldUnchanged:true,coldRefusal:true,finalOccurrence,restoredFlow,previewMenu,qualified:restoredFlow&&previewMenu.qualified&&views.every(v=>v.qualified)};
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
  const scripts=await scriptIdentity(),lockSha256=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild();
  await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"header-output-path");
  const server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],scenarios=[];let browser,browserVersion,total=0;
  try{
    browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const size of SIZES)for(const theme of THEMES){
      const {shots,...scenario}=await walkHeader(browser,server.address().port,size,theme,commit);
      scenarios.push({size,theme,...scenario});
      for(const {view,frame,png,...evidence} of shots){
        refuse((VIEWS.includes(view)&&["top","controls","prose"].includes(frame))||(["menu-open","menu-refusal"].includes(view)&&frame==="top"),"header-shot-role");
        const name=theme+"-"+size.width+"x"+size.height+"-"+view+"-"+frame+".png";
        const pixelsSha256=verifyPng(png,size,total);total+=png.length;
        await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
        captures.push({name,view,frame,theme,viewport:size,bytes:png.length,sha256:sha256(png),pixelsSha256,...evidence});
      }
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readFile(join(root,"bun.lock")))===lockSha256&&isDeepStrictEqual(await scriptIdentity(),scripts),"header-source-build-changed");
  const names=captures.map(c=>c.name).sort();
  refuse(scenarios.length===12&&new Set(names).size===names.length&&isDeepStrictEqual((await readdir(OUTPUT)).sort(),names),"header-output-set");
  const expected=[];
  for(const s of scenarios){
    refuse(isDeepStrictEqual(s.views.map(v=>v.view),VIEWS)&&s.unchanged&&s.coldUnchanged&&s.coldRefusal,"header-scenario-set");
    for(const v of s.views)for(const frame of v.paired?["controls","prose"]:["top"])expected.push(s.theme+"-"+s.size.width+"x"+s.size.height+"-"+v.view+"-"+frame+".png");
    expected.push(s.theme+"-"+s.size.width+"x"+s.size.height+(s.previewMenu.kind==="opened"?"-menu-open-top.png":"-menu-refusal-top.png"));
  }
  refuse(isDeepStrictEqual(expected.sort(),names),"header-complete-frames");
  for(const c of captures){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    refuse(info.isFile()&&!info.isSymbolicLink()&&info.size===BigInt(c.bytes)&&sha256(await readCaptureFile(file,info,c.bytes))===c.sha256,"header-png-custody");}
  const qualified=scenarios.every(s=>s.qualified);
  const manifest={commit,tree,lockSha256,scripts,fixtureDigest,artifact:{digest:build.digest,files:build.files},browserVersion,
    status:qualified?"passed":"not-qualified-diagnostic",qualified,previewOnly:true,expectedCells:12,views:VIEWS,captures,scenarios,
    notRun:["JMC266 writing-focus integration","Native/macOS/iOS","Dynamic Type","Recording/transcription/cancellation/retained charge receipt","Real audio/provider/model","Measured old-source baseline"]};
  await publishManifest(qualified?"receipt.json":"diagnostic.json",manifest,names);
  console.log("[workspace-layout-preview] "+manifest.status+": "+scenarios.length+" cells; "+captures.length+" frames");
  if(!qualified)process.exitCode=1;
}
main().catch(()=>{console.error("[workspace-layout-preview] capture aborted without qualified manifest");process.exitCode=1;});
