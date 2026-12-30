#!/usr/bin/env node
/** Isolated synthetic short Reading route capture; no live voice/model call. */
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
import { measureJmc264ShortReadingOverlay } from "./floating-agent-overlay-geometry.mjs";
import { FLOATING_SEED as SEED, installFloatingOverlayPort } from "./fixtures/floating-agent-overlay-port.mjs";

import { measureJmc264ShortReadingHeader } from "./jmc251-header-geometry.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCRIPT = "scripts/jmc264-provisional-navigation-capture.mjs";
const SOURCE_PATHS = [SCRIPT, "scripts/jmc251-header-geometry.mjs", "scripts/floating-agent-overlay-geometry.mjs", "scripts/fixtures/floating-agent-overlay-port.mjs"];
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "jmc264-provisional-navigation-output");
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

async function flowClosure(page, ordinaryUltra=false) {
  return page.evaluate(ordinaryUltra => {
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
    const ordinary=!!(ordinaryUltra&&short&&((innerWidth===480&&innerHeight===280)||(innerWidth===568&&innerHeight===260))&&
      navs.length===1&&nav?.matches('nav[aria-label="Workspace actions"]')&&root.querySelectorAll('button[data-testid="mobile-workspace-menu"]').length===0);
    if (short&&!ordinary ? navs.length !== 0 : navs.length !== 1) return null;
    let hamburger = null;
    if (short&&!ordinary) {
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
        anchor.getBoundingClientRect().height || anchor.clientWidth || anchor.clientHeight || document.querySelector('[data-testid="ambient-floating-conversation-fallback"]')) return null;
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
    if(ordinary&&!navVisible)return null;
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
      navigation:short&&!ordinary?"landscape-hamburger":navVisible?"bottom-nav":"hidden-nav",hamburger };
  },ordinaryUltra);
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
  const staging = await mkdtemp(join(root,".jmc264-manifest-"));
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
async function jointAvatar(page,size,theme,headerGeometry,ordinaryUltra=false) {
  let mode=await page.getByTestId("ambient-panel").getAttribute("data-ambient-presentation");
  try { await page.waitForFunction(()=>document.querySelector('[data-testid="ambient-panel"]')?.getAttribute("data-ambient-presentation")==="floating-avatar",null,{timeout:5000}); }
  catch {}
  mode=await page.getByTestId("ambient-panel").getAttribute("data-ambient-presentation");
  refuse(["floating-avatar","more-fallback","launcher","strip"].includes(mode),"header-joint-disposition");
  const closure=mode==="floating-avatar"?await flowClosure(page,ordinaryUltra):null;
  const geometry=mode==="floating-avatar"?await measureJmc264ShortReadingOverlay(page,CONTRACT,{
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


const MATRIX=[{width:480,height:280},{width:568,height:260}];
const THEMES=["light","dark"];
const ACTIONS=["close","escape","chapters","search","agent","more","resize"];
const DRAWER='[data-testid="landscape-workspace-menu"]', MORE='[data-more-menu-epoch][data-state="open"]', PANEL='[data-testid="ambient-panel"]', AVATAR='button[data-testid="floating-voice-avatar-open"]';
const NAV=':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]';
const NAV_IDS=["mobile-chapters","mobile-search","mobile-agent","mobile-more"];
const ACTION_IDS=["landscape-menu-chapters","landscape-menu-search","landscape-menu-agent","landscape-menu-more"];
const LABELS=["Chapters","Search","Agent","More"];
const PREVIEW='button[data-testid="more-provisional-navigation"]';
const CLOSE='button[aria-label="Close"]';
const key=(size,theme)=>theme+"-"+size.width+"x"+size.height;
const same=isDeepStrictEqual;
let stage="admission",cell="none";
const finiteStage=new Set(["admission","build","launch","close","escape","chapters","search","agent","more","resize","custody","publication"]);
const abortReasons=new Set(["unknown","source-admission","output-admission","source-changed","build-changed","capture-custody","invalid-png","original-refusal","fixture-source","fixture-port","cold-source","browser-unsafe","physical-header-owner","physical-header-admission","header-occurrence-edit-or-owner","header-occurrence-missing","header-joint-disposition","unexpected-state","current-owner","action-target","action-click","unstable-frame"]);
const portState=async page=>{
  const x=await page.evaluate(()=>window.floatingOverlayFixture?.snapshot()??null);
  refuse(x?.exactAmbient===true&&x.originalRefusalsRetained===true&&Number.isSafeInteger(x.listenerCount)&&x.listenerCount>0&&
    x.listenerCount<=16&&x.calls.refused===0&&Number.isSafeInteger(x.calls.ambient)&&x.calls.ambient>0,"fixture-port");
  refuse(["idle","acknowledged","streaming","stop-requested","stopped"].includes(x.phase)&&
    [0,1].includes(x.calls.start)&&[0,1].includes(x.calls.stop)&&Array.isArray(x.events)&&x.events.length<=3&&
    x.events.every(e=>["text","stopping","stopped"].includes(e))&&Array.isArray(x.requests)&&x.requests.length<=1,"fixture-port");
  return {phase:x.phase,start:x.calls.start,stop:x.calls.stop,events:x.events,requests:x.requests.map(r=>({
    exact:r.bookId===x.bookId&&r.mode==="edit"&&r.prompt===SEED.prompt&&r.turnId===SEED.turnId
  }))};
};
const idleState=x=>same(x,{phase:"idle",start:0,stop:0,events:[],requests:[]});

const idle=async page=>refuse(idleState(await portState(page)),"fixture-port");
const settle=async page=>{await page.evaluate(()=>document.fonts.ready);await stableFrame(page);};
async function visibleMode(page){
  const mode=await page.locator(PANEL).getAttribute("data-ambient-presentation");
  refuse(["floating-avatar","more-fallback","launcher","strip","floating-conversation","floating-conversation-fallback"].includes(mode),"unexpected-state");
  return mode;
}

async function exactButton(page,selector,within=null){
  const root=within?await within.$$(selector):await page.$$(selector);
  const visible=[];let retained=null;
  try{
    if(root.length>32)return null;
    for(const item of root)if(await item.isVisible())visible.push(item);
    if(visible.length!==1)return null;
    retained=visible[0];return retained;
  }finally{for(const item of root)if(item!==retained)await item.dispose();}
}
// Independent physical proof; no browser geometry or app state is replaced.
async function proof(page,button,selector,container=null){
  if(!button)return null;
  return page.evaluate(({button,selector,container})=>{
    const unique=(root,sel)=>[...root.querySelectorAll(sel)].filter(n=>n instanceof HTMLElement&&n.isConnected&&
      n.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&n.getClientRects().length>0);
    const nodes=unique(container??document,selector);
    if(!button.isConnected||!(button instanceof HTMLButtonElement)||nodes.length!==1||nodes[0]!==button||
      (container&&!container.isConnected)||button.disabled||button.matches(":disabled,[aria-disabled=true]")||button.tabIndex<0||
      button.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],fieldset[disabled]'))return null;
    const app=document.getElementById("root"),vv=window.visualViewport;
    if(!app||!vv||vv.scale!==1||vv.offsetTop!==0||vv.offsetLeft!==0||vv.width!==innerWidth||vv.height!==innerHeight)return null;
    const st=getComputedStyle(app),px=s=>/^\d+(?:\.\d+)?px$/.test(s.trim())?Number.parseFloat(s):NaN;
    const safe={left:px(st.paddingLeft),top:px(st.paddingTop),right:innerWidth-px(st.paddingRight),bottom:innerHeight-px(st.paddingBottom)};
    const r=button.getBoundingClientRect();
    if(![safe.left,safe.top,safe.right,safe.bottom,r.x,r.y,r.width,r.height].every(Number.isFinite)||
      r.width<44||r.height<44||r.left<safe.left||r.top<safe.top||r.right>safe.right||r.bottom>safe.bottom)return null;
    const clips=new Set(["auto","scroll","hidden","clip","overlay"]);
    for(let node=button;node;node=node.parentElement){
      const s=getComputedStyle(node),opacity=Number(s.opacity);
      if(!Number.isFinite(opacity)||opacity<=0||s.display==="none"||["hidden","collapse"].includes(s.visibility)||
        [s.clipPath,s.maskImage,s.scale,s.rotate].some(v=>v&&v!=="none"))return null;
      // A real centered modal may use visual translation, which preserves
      // client-box dimensions. Refuse every transform except a pure translation.
      if(s.transform&&s.transform!=="none"){
        let m;try{m=new DOMMatrixReadOnly(s.transform);}catch{return null;}
        if(!m.is2D||m.a!==1||m.b!==0||m.c!==0||m.d!==1)return null;
      }
      if(node===button)continue;
      const a=node.getBoundingClientRect(),x=a.left+node.clientLeft,y=a.top+node.clientTop;
      if(clips.has(s.overflowX||s.overflow)&&(node.clientWidth<=0||r.left<x||r.right>x+node.clientWidth))return null;
      if(clips.has(s.overflowY||s.overflow)&&(node.clientHeight<=0||r.top<y||r.bottom>y+node.clientHeight))return null;
    }
    const cx=r.left+r.width/2,cy=r.top+r.height/2;
    if(![[cx,cy],[r.left+2,cy],[r.right-2,cy],[cx,r.top+2],[cx,r.bottom-2]].every(([x,y])=>{
      const hit=document.elementFromPoint(x,y);return !!hit&&button.contains(hit);
    }))return null;
    return {x:r.x,y:r.y,width:r.width,height:r.height};
  },{button,selector,container});
}
async function clickChecked(page,button,selector,container=null){
  refuse(await proof(page,button,selector,container),"action-target");
  try{await button.click({timeout:10000});}catch{throw new CaptureRefusal("action-click");}
}
async function position(page){
  return page.evaluate(()=>{
    const box=n=>{if(!n)return null;const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height].every(Number.isFinite)?{x:r.x,y:r.y,width:r.width,height:r.height}:null;};
    const ws=document.querySelector('[data-testid="workspace-view"]'),header=ws?.querySelector(':scope > [data-testid="workspace-header"]'),
      main=ws?.querySelector(':scope > main.workspace-main'),anchor=ws?.querySelector(':scope > [data-testid="ambient-panel"]');
    return {header:box(header),main:box(main),anchor:box(anchor),anchorHidden:!!anchor?.hidden,
      anchorZero:!!anchor?.hidden&&anchor.getClientRects().length===0&&anchor.getBoundingClientRect().width===0&&anchor.getBoundingClientRect().height===0&&anchor.clientWidth===0&&anchor.clientHeight===0};
  });
}
async function sameHandle(page,handle,selector){
  return !!handle&&await page.evaluate(({handle,selector})=>handle.isConnected&&document.querySelectorAll(selector).length===1&&document.querySelector(selector)===handle,{handle,selector});
}
async function editorProof(page,initial){
  const now=await occurrence(page);
  refuse(same(initial,now),"current-owner");return now;
}
async function setupContext(browser,port,size,theme,commit,work){
  const origin="http://127.0.0.1:"+port;
  const context=await browser.newContext({viewport:size,colorScheme:theme,serviceWorkers:"block",deviceScaleFactor:1,acceptDownloads:false});
  let unsafe=false,pageError=false,page,result;
  const safe=()=>refuse(!unsafe&&!pageError,"browser-unsafe");
  try{
    await context.addInitScript(()=>{
      let mic=0,speech=0;
      const devices=navigator.mediaDevices,synthesis=window.speechSynthesis;
      if(devices&&typeof devices.getUserMedia==="function")Object.defineProperty(devices,"getUserMedia",{
        configurable:false,writable:false,value:()=>{mic++;return Promise.reject(new DOMException("Capture microphone unavailable","NotAllowedError"));}
      });
      if(synthesis&&typeof synthesis.speak==="function")Object.defineProperty(synthesis,"speak",{
        configurable:false,writable:false,value:()=>{speech++;throw new Error("Capture speech refused");}
      });
      Object.defineProperty(window,"jmc251MicrophoneGuard",{configurable:false,value:()=>mic});
      Object.defineProperty(window,"jmc264SpeechGuard",{configurable:false,value:()=>speech});
    });
    await context.route("**/*",async route=>{
      const request=route.request();
      if(new URL(request.url()).origin===origin&&["GET","HEAD"].includes(request.method()))await route.continue();
      else{unsafe=true;await route.abort();}
    });
    await context.routeWebSocket("**/*",socket=>{unsafe=true;socket.close();});
    page=await context.newPage();
    context.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("download",d=>{unsafe=true;void d.cancel().catch(()=>{});});
    page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});
    page.on("pageerror",()=>{pageError=true;});
    page.setDefaultTimeout(8000);
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor();
    refuse(await verifyBuild(page,commit),"source-admission");
    await page.getByTestId("use-browser-storage").click();
    await page.getByTestId("library-view").waitFor();
    refuse(await noConnections(page)&&await voiceRefusal(page),"original-refusal");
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
    await page.reload();await page.getByTestId("library-view").waitFor();
    refuse(await verifyBuild(page,commit)&&await genuineRefusal(page,fixture.bookId)&&await voiceRefusal(page)&&await noConnections(page),"original-refusal");
    const before=await readSyntheticBook(page,fixture);
    await page.evaluate(installFloatingOverlayPort,{...fixture,seed:SEED});
    const card=page.getByTestId("book-card").filter({has:page.getByRole("heading",{name:TITLE,exact:true})});
    refuse(await page.getByTestId("book-card").count()===1&&await card.count()===1,"fixture-source");
    await card.click();await page.getByTestId("workspace-view").waitFor({state:"visible"});
    await page.getByTestId("manuscript-text").waitFor({state:"visible"});
    await page.waitForFunction(body=>{const e=document.querySelector('[data-testid="manuscript-text"]');return e&&Reflect.get(e,"value")===body;},BODY);
    await page.waitForFunction(()=>window.floatingOverlayFixture?.snapshot().exactAmbient===true);
    // Wait only for the original product to show one idle mode, not for a desired no-fit.
    await settle(page);
    await installOccurrence(page);const initial=await occurrence(page);await idle(page);
    safe();const value=await work(page,initial);
    const after=await readSyntheticBook(page,fixture),afterOccurrence=await occurrence(page);
    const finalPort=await portState(page);
    refuse(same(initial,afterOccurrence)&&same(before,after)&&await voiceRefusal(page)&&await noConnections(page)&&
      await page.evaluate(()=>window.jmc264SpeechGuard?.()===0),"fixture-source");
    // A partial active state is never silently cold-reset into a qualified receipt.
    refuse(idleState(finalPort),"fixture-port");
    safe();await page.reload();await page.getByTestId("library-view").waitFor();
    const cold=await readSyntheticBook(page,fixture);
    refuse(same(before,cold)&&await verifyBuild(page,commit)&&await genuineRefusal(page,fixture.bookId)&&
      await voiceRefusal(page)&&await noConnections(page)&&await page.evaluate(()=>window.jmc264SpeechGuard?.()===0&&!window.jmc251Occurrence&&!window.jmc264FocusReceipt),"cold-source");
    safe();result={...value,coldUnchanged:true,sourceUnchanged:true,originalRefusal:true,finalPort,
      chapterHash:before.chapterHash,version:before.version};
  }finally{await context.close();}
  safe();return result;
}

const STAGE1_REASONS=new Set(["initial-idle-unqualified","more-unavailable","preview-unavailable","preview-not-qualified","preview-target-unqualified","keyboard-traversal-unqualified","destination-unavailable","return-unqualified","resize-not-retired"]);
const boxInside=(a,b)=>!!a&&!!b&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
const boxOverlap=(a,b)=>!!a&&!!b&&a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;

// Read the actual four ordinary navigation nodes once. Do not let a later
// selector resolve a replacement after the accepted opt-in click.
async function retainOrdinary(page){
  const ws=await exactButton(page,'[data-testid="workspace-view"]');
  let nav=null,retained=false;const buttons=[];
  try{
    if(!ws)return null;
    nav=await exactButton(page,NAV,ws);if(!nav)return null;
    for(const id of NAV_IDS){const target=await exactButton(page,'button[data-testid="'+id+'"]',nav);if(!target)return null;buttons.push(target);}
    const ready=await page.evaluate(({ws,nav,buttons})=>ws.isConnected&&nav.isConnected&&nav.parentElement===ws&&
      nav.children.length===4&&buttons.every((b,i)=>b instanceof HTMLButtonElement&&nav.children[i]===b),{ws,nav,buttons});
    if(!ready)return null;
    retained=true;return {ws,nav,buttons};
  }finally{
    if(!retained){for(const button of buttons)await button.dispose();await nav?.dispose();await ws?.dispose();}
  }
}
async function disposeOrdinary(owner){for(const button of owner.buttons)await button.dispose();await owner.nav.dispose();await owner.ws.dispose();}
async function ordinaryIdentity(page,owner){
  return page.evaluate(({ws,nav,buttons,ids})=>ws.isConnected&&document.querySelectorAll('[data-testid="workspace-view"]').length===1&&
    document.querySelector('[data-testid="workspace-view"]')===ws&&nav.isConnected&&nav.parentElement===ws&&
    ws.querySelectorAll(':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]').length===1&&
    ws.querySelectorAll('button[data-testid="mobile-workspace-menu"]').length===0&&nav.children.length===4&&
    buttons.every((b,i)=>b.isConnected&&nav.children[i]===b&&b.getAttribute("data-testid")===ids[i]),{...owner,ids:NAV_IDS});
}
async function ordinaryTargets(page,owner){
  if(!await ordinaryIdentity(page,owner))return null;
  const result=[];
  for(let i=0;i<4;i++){
    const box=await proof(page,owner.buttons[i],'button[data-testid="'+NAV_IDS[i]+'"]',owner.nav);
    const label=await owner.buttons[i].evaluate(b=>b.textContent?.trim());
    if(!box||label!==LABELS[i])return null;
    result.push(box);
  }
  return result.every((a,i)=>result.slice(i+1).every(b=>!boxOverlap(a,b)))&&await ordinaryIdentity(page,owner)?result:null;
}
async function idleGeometry(page,owner,size,theme,commit,initial){
  await settle(page);const targets=await ordinaryTargets(page,owner);
  const header=await measureJmc264ShortReadingHeader(page,expectedCase(size,theme,commit,"idle","absent",null));
  const avatar=await visibleMode(page)==="floating-avatar"?await jointAvatar(page,size,theme,header,targets!==null):null;
  const current=await editorProof(page,initial),port=await portState(page),pos=await position(page);
  const qualified=!!(targets&&header.reasons.length===0&&header.ordinaryCount?.fit==="qualified"&&
    header.ordinaryCount.owner&&header.ordinaryCount.portalOwner&&!header.ordinaryCount.inlineCount&&header.ordinaryCount.lineHidden&&
    header.countPlacement?.zeroRow&&header.titleReachable&&header.micReachable&&header.micSemantics&&
    same(header.firstTwoReadable,[true,true])&&header.title.y<=64&&header.firstProse?.y<=120&&
    avatar?.qualified&&avatar.closure.navigation==="bottom-nav"&&pos.anchorZero&&idleState(port));
  return {qualified,targets,header,avatar,position:pos,current,port};
}
async function readAvatarNow(page,owner,avatar){
  if(!avatar||!await sameHandle(page,avatar,AVATAR)||!await ordinaryIdentity(page,owner))return null;
  const mic=await exactButton(page,'button[aria-label="Start dictation"]',owner.ws);
  try{
    const a=await proof(page,avatar,AVATAR),m=await proof(page,mic,'button[aria-label="Start dictation"]',owner.ws);
    const geometry=await page.evaluate(({ws})=>{
      const header=ws.querySelector(':scope > [data-testid="workspace-header"]');
      const slots=header?.querySelectorAll('[data-testid="workspace-ambient-avatar-slot"]');
      const panels=ws.querySelectorAll('[data-testid="ambient-panel"]');
      if(slots?.length!==1||panels.length!==1)return null;
      const r=slots[0].getBoundingClientRect(),p=panels[0],pr=p.getBoundingClientRect();
      return {slot:{x:r.x,y:r.y,width:r.width,height:r.height},anchorZero:p.hidden&&p.getAttribute("data-ambient-presentation")==="floating-avatar"&&
        p.getClientRects().length===0&&pr.width===0&&pr.height===0&&p.clientWidth===0&&p.clientHeight===0};
    },{ws:owner.ws});
    return a&&m&&geometry?.anchorZero&&a.width===44&&a.height===44&&m.width===44&&m.height===44&&
      boxInside(a,geometry.slot)&&a.x-m.x-m.width>=8&&a.x-m.x-m.width<=9&&Math.abs(a.y-m.y)<=0.5?
      {avatar:a,mic:m,slot:geometry.slot,anchorZero:true}:null;
  }finally{await mic?.dispose();}
}

// Independent exact physical title/label Range and all five controls.
// Only the actual retained menu and target handles may be read.
async function menuTextAndFrame(page,owner,menu,controls,avatar,initial){
  return page.evaluate(({ws,nav,buttons,menu,controls,avatar,initial,labels,ids})=>{
    const rect=n=>{const r=n?.getBoundingClientRect();return r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0?
      {x:r.x,y:r.y,width:r.width,height:r.height}:null;};
    const inside=(a,b)=>!!a&&!!b&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const overlap=(a,b)=>!!a&&!!b&&a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
    const native=menu?.querySelectorAll("button"),epoch=menu?.getAttribute("data-landscape-menu-epoch");
    if(!menu?.isConnected||document.querySelectorAll('[data-testid="landscape-workspace-menu"]').length!==1||
      document.querySelector('[data-testid="landscape-workspace-menu"]')!==menu||
      menu.getAttribute("data-state")!=="open"||menu.getAttribute("data-landscape-provisional")!=="true"||
      menu.getAttribute("data-landscape-menu-qualified")!=="true"||menu.getAttribute("role")!=="dialog"||
      (menu.hasAttribute("aria-modal")&&menu.getAttribute("aria-modal")!=="false")||!/^[1-9][0-9]{0,14}$/.test(epoch??"")||
      native?.length!==5||new Set(controls).size!==5||controls.some(b=>!(b instanceof HTMLButtonElement)||!b.isConnected||!menu.contains(b))||
      controls[0].getAttribute("aria-label")!=="Close"||controls.slice(1).some((b,i)=>b.getAttribute("data-testid")!==ids[i])||
      !ws.isConnected||document.querySelectorAll('[data-testid="workspace-view"]').length!==1||document.querySelector('[data-testid="workspace-view"]')!==ws||
      nav.parentElement!==ws||!nav.isConnected||ws.querySelectorAll(':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]').length!==1||
      ws.querySelectorAll('button[data-testid="mobile-workspace-menu"]').length!==0||nav.children.length!==4||
      !buttons.every((b,i)=>b.isConnected&&nav.children[i]===b&&b.getAttribute("data-testid")===["mobile-chapters","mobile-search","mobile-agent","mobile-more"][i]&&b.textContent?.trim()===labels[i]))return null;
    const painted=node=>{
      if(!node.isConnected||node.closest("[hidden]")||!node.getClientRects().length)return false;
      for(let a=node;a;a=a.parentElement){const s=getComputedStyle(a);if(s.display==="none"||s.visibility==="hidden"||s.visibility==="collapse"||Number(s.opacity)===0)return false;}
      return true;
    };
    if([...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].some(n=>n!==menu&&painted(n)))return null;
    const main=ws.querySelector(':scope > main.workspace-main'),header=ws.querySelector(':scope > [data-testid="workspace-header"]');
    const frame=rect(menu),mainRect=rect(main),headerRect=rect(header),navRect=rect(nav);
    if(!frame||frame.width!==280||frame.height<120||!inside(frame,mainRect)||overlap(frame,headerRect)||overlap(frame,navRect))return null;
    const critical=[...document.querySelectorAll('[role="alert"],[role="status"],[aria-live="assertive"],[data-testid="app-notice"],[data-testid="agent-approval"],[data-testid="workspace-export-cancel"],button[aria-label^="Stop"],button[aria-label="Start dictation"],[data-testid="ambient-action-stop"],[data-testid="ambient-pause"],[data-testid="ambient-stop-speaking"],[data-testid="chat-stop"],[data-testid="hands-free-stop"],[data-testid="hands-free-stop-turn"],[data-voice-layer-target$="stop"],[data-testid="floating-voice-avatar"],[data-testid="floating-voice-conversation-card"],[data-testid="ambient-floating-conversation-fallback"],[data-testid="ambient-panel"],[data-testid="chat-panel"],[data-voice-layer-target="status"],[data-voice-layer-target="composer"],[data-voice-layer-target="move"],[data-voice-layer-target="close"],[data-voice-layer-target="collapse-blocked"]')];
    if(critical.length>256)return null;
    for(const node of critical){if(menu.contains(node)||node.closest("[hidden],[inert]"))continue;const cs=getComputedStyle(node);
      if(cs.display==="none"||cs.visibility==="hidden"||cs.visibility==="collapse"||!node.getClientRects().length)continue;
      const measured=node.getBoundingClientRect();if(![measured.x,measured.y,measured.width,measured.height].every(Number.isFinite))return null;
      const b=rect(node);if(b&&overlap(b,mainRect)&&!(b.x+b.width+4<=frame.x||b.x-4>=frame.x+frame.width||b.y+b.height+4<=frame.y||b.y-4>=frame.y+frame.height))return null;
    }
    const boxes=controls.map(rect);if(boxes.some(b=>!b||b.width<44||b.height<44||!inside(b,frame))||
      boxes.some((a,i)=>boxes.slice(i+1).some(b=>overlap(a,b))))return null;
    const clipped=new Set(["auto","scroll","hidden","clip","overlay"]);
    const app=document.getElementById("root"),vv=visualViewport;
    if(!app||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||vv.width!==innerWidth||vv.height!==innerHeight)return null;
    const rootStyle=getComputedStyle(app),px=v=>/^\d+(?:\.\d+)?px$/.test(v.trim())?Number.parseFloat(v):NaN;
    const l=px(rootStyle.paddingLeft),t=px(rootStyle.paddingTop),r=innerWidth-px(rootStyle.paddingRight),b=innerHeight-px(rootStyle.paddingBottom);
    const safe={x:l,y:t,width:r-l,height:b-t};if(![l,t,r,b].every(Number.isFinite)||r<=l||b<=t||!inside(frame,safe))return null;
    const physical=(node,box)=>{
      if(!(node instanceof HTMLButtonElement)||!node.isConnected||node.disabled||node.tabIndex<0||node.matches(":disabled,[aria-disabled=true]")||
        node.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],fieldset[disabled]')||!painted(node)||!box||box.width<44||box.height<44||!inside(box,safe))return false;
      let depth=0;
      for(let a=node;a;a=a.parentElement){
        const s=getComputedStyle(a),opacity=Number(s.opacity),x=s.overflowX||s.overflow,y=s.overflowY||s.overflow;
        if(++depth>64||!Number.isFinite(opacity)||opacity<=0||s.display==="none"||s.visibility!=="visible"||
          [s.transform,s.scale,s.rotate,s.translate,s.clipPath,s.maskImage].some(v=>v&&v!=="none")||![x,y].every(v=>v==="visible"||clipped.has(v)))return false;
        if(a===node||!clipped.has(x)&&!clipped.has(y))continue;
        const ab=a.getBoundingClientRect(),left=ab.left+a.clientLeft,top=ab.top+a.clientTop;
        if(![left,top,a.clientWidth,a.clientHeight].every(Number.isFinite)||
          clipped.has(x)&&(a.clientWidth<=0||box.x<left||box.x+box.width>left+a.clientWidth)||
          clipped.has(y)&&(a.clientHeight<=0||box.y<top||box.y+box.height>top+a.clientHeight))return false;
      }
      const cx=box.x+box.width/2,cy=box.y+box.height/2;
      return [[cx,cy],[box.x+2,cy],[box.x+box.width-2,cy],[cx,box.y+2],[cx,box.y+box.height-2]].every(([x,y])=>{const hit=document.elementFromPoint(x,y);return !!hit&&node.contains(hit);});
    };
    const mics=header?.querySelectorAll('[data-testid="workspace-dictation-target"] > button[aria-label="Start dictation"]'),slots=header?.querySelectorAll('[data-testid="workspace-ambient-avatar-slot"]');
    const portals=document.querySelectorAll('button[data-testid="floating-voice-avatar-open"]'),anchors=ws.querySelectorAll('[data-testid="ambient-panel"]');
    const mic=mics?.length===1?mics[0]:null,slot=slots?.length===1?rect(slots[0]):null,anchor=anchors.length===1?anchors[0]:null;
    const ar=rect(avatar),mr=rect(mic),ab=anchor?.getBoundingClientRect();
    if(portals.length!==1||portals[0]!==avatar||!anchor?.hidden||anchor.getAttribute("data-ambient-presentation")!=="floating-avatar"||
      anchor.getClientRects().length||ab?.width!==0||ab?.height!==0||anchor.clientWidth!==0||anchor.clientHeight!==0||
      !physical(avatar,ar)||!physical(mic,mr)||ar.width!==44||ar.height!==44||mr.width!==44||mr.height!==44||!inside(ar,slot)||
      ar.x-mr.x-mr.width<8||ar.x-mr.x-mr.width>9||Math.abs(ar.y-mr.y)>0.5||
      !controls.every((n,i)=>physical(n,boxes[i]))||!buttons.every(n=>physical(n,rect(n))))return null;
    const textRange=(node,target,expected)=>{
      if(!node||node.childNodes.length!==1||node.firstChild?.nodeType!==Node.TEXT_NODE||node.textContent!==expected)return null;
      const range=document.createRange();range.selectNodeContents(node);const rs=[...range.getClientRects()];
      if(rs.length!==1)return null;const r=rs[0],text={x:r.x,y:r.y,width:r.width,height:r.height};
      if(![text.x,text.y,text.width,text.height].every(Number.isFinite)||text.width<=2||text.height<=2||
        !inside(text,rect(node))||!inside(text,rect(target)))return null;
      let depth=0;
      for(let a=node;a;a=a.parentElement){
        if(++depth>64||!a.isConnected||a.matches('[hidden],[inert],[aria-hidden="true"]'))return null;
        const s=getComputedStyle(a),opacity=Number(s.opacity),x=s.overflowX||s.overflow,y=s.overflowY||s.overflow;
        if(!Number.isFinite(opacity)||opacity<=0||s.display==="none"||s.visibility!=="visible"||
          [s.transform,s.scale,s.rotate,s.translate,s.clipPath,s.maskImage].some(v=>v&&v!=="none")||
          ![x,y].every(v=>v==="visible"||clipped.has(v)))return null;
        if(clipped.has(x)||clipped.has(y)){
          const b=a.getBoundingClientRect(),left=b.left+a.clientLeft,top=b.top+a.clientTop;
          if(![left,top,a.clientWidth,a.clientHeight].every(Number.isFinite)||
            clipped.has(x)&&(a.clientWidth<=0||text.x<left||text.x+text.width>left+a.clientWidth)||
            clipped.has(y)&&(a.clientHeight<=0||text.y<top||text.y+text.height>top+a.clientHeight))return null;
        }
      }
      return [text.x+1,text.x+text.width/2,text.x+text.width-1].every(x=>
        [text.y+1,text.y+text.height/2,text.y+text.height-1].every(y=>{const hit=document.elementFromPoint(x,y);return !!hit&&target.contains(hit);}))?text:null;
    };
    const row=menu.querySelectorAll('[data-slot="dialog-heading-row"]'),title=menu.querySelectorAll('[data-slot="dialog-title"]');
    if(row.length!==1||title.length!==1||!row[0].contains(title[0])||!row[0].contains(controls[0]))return null;
    const rowRect=rect(row[0]),titleRect=rect(title[0]),titleRange=textRange(title[0],title[0],"Workspace menu");
    if(!rowRect||!titleRect||!titleRange||!inside(rowRect,frame)||!inside(titleRect,rowRect)||!inside(boxes[0],rowRect)||
      titleRect.x+titleRect.width>boxes[0].x)return null;
    const labelRects=controls.slice(1).map((b,i)=>{const nodes=b.querySelectorAll(":scope > [data-provisional-label]");return nodes.length===1?textRange(nodes[0],b,labels[i]):null;});
    if(labelRects.some(r=>!r)||boxes.slice(1).some((b,i)=>b.y<rowRect.y+rowRect.height||b.y!==boxes[1].y||
      b.height!==boxes[1].height||(i>0&&b.x<boxes[i].x+boxes[i].width)))return null;
    // Current editor/mic/source/owner identity is read in this final actual
    // browser evaluation, after all geometry checks and before the click.
    const occurrence=window.jmc251Occurrence?.read();
    if(!occurrence||JSON.stringify(occurrence)!==JSON.stringify(initial)||
      !menu.isConnected||menu.getAttribute("data-landscape-menu-epoch")!==epoch||
      menu.getAttribute("data-landscape-menu-qualified")!=="true"||
      !avatar.isConnected||document.querySelectorAll('button[data-testid="floating-voice-avatar-open"]').length!==1||
      document.querySelector('button[data-testid="floating-voice-avatar-open"]')!==avatar||
      !nav.isConnected||nav.parentElement!==ws||!buttons.every((button,index)=>button.isConnected&&nav.children[index]===button)||
      !controls.every(control=>control.isConnected&&menu.contains(control)))return null;
    return {epoch,frame,main:mainRect,header:headerRect,nav:navRect,targets:boxes,title:titleRange,labels:labelRects};
  },{...owner,menu,controls,avatar,initial,labels:LABELS,ids:ACTION_IDS});
}
async function menuEvidence(page,owner,entry,initial){
  if(!await ordinaryIdentity(page,owner))return null;
  const shape=await menuTextAndFrame(page,owner,entry.menu,entry.controls,entry.avatar,initial);
  if(!shape)return null;
  const nav=await ordinaryTargets(page,owner),avatar=await readAvatarNow(page,owner,entry.avatar);
  if(!nav||!avatar||!nav.every(b=>boxInside(b,shape.nav)&&!boxOverlap(b,shape.frame))||
    boxOverlap(avatar.avatar,shape.frame)||boxOverlap(avatar.mic,shape.frame))return null;
  for(let i=0;i<5;i++){
    const selector=i===0?CLOSE:'button[data-testid="'+ACTION_IDS[i-1]+'"]';
    const box=await proof(page,entry.controls[i],selector,entry.menu);
    if(!same(box,shape.targets[i]))return null;
  }
  const current=await editorProof(page,initial),port=await portState(page);
  if(!idleState(port))return null;
  const reread=await menuTextAndFrame(page,owner,entry.menu,entry.controls,entry.avatar,initial);
  if(!same(reread,shape))return null;
  return {shape,nav,avatar,current,port};
}
async function disposeEntry(entry){for(const control of entry.controls)await control.dispose();await entry.avatar.dispose();await entry.menu.dispose();}
async function waitDetached(page,handle){
  try{await page.waitForFunction(n=>!n.isConnected,handle,{timeout:3000});}catch{return false;}
  return true;
}
async function waitFocus(page,handle){
  try{await page.waitForFunction(n=>n.isConnected&&document.activeElement===n,handle,{timeout:3000});}catch{return false;}
  return true;
}
async function noDestination(page){
  return page.evaluate(()=>![...document.querySelectorAll('[data-testid="chat-panel"],[data-testid="landscape-workspace-menu"],[data-more-menu-epoch][data-state="open"],[role="dialog"],[role="alertdialog"]')].some(n=>{
    if(!n.isConnected||n.closest("[hidden]")||!n.getClientRects().length)return false;
    for(let a=n;a;a=a.parentElement){const s=getComputedStyle(a);if(s.display==="none"||s.visibility==="hidden"||s.visibility==="collapse"||Number(s.opacity)===0)return false;}
    return true;
  }));
}
async function tabTo(page,handle,selector,container){
  // Ordinary Tab only, no locator.focus/scroll injection. A native modal may
  // start with the already focused preview action; never tab an unrelated body.
  for(let i=0;i<16;i++){
    if(!await page.evaluate(n=>n.isConnected&&n.getAttribute("data-state")==="open"&&n.contains(document.activeElement),container))return false;
    if(await page.evaluate(n=>n.isConnected&&document.activeElement===n,handle))return !!await proof(page,handle,selector,container);
    await page.keyboard.press("Tab");
  }
  return false;
}
async function closeRefusal(page,owner,handle){
  if(handle&&await handle.evaluate(n=>n.isConnected)){
    if(!await page.evaluate(n=>n.contains(document.activeElement),handle))return false;
    await page.keyboard.press("Escape");
    if(!await waitDetached(page,handle))return false;
  }
  return await waitFocus(page,owner.buttons[3])&&await noDestination(page);
}
// Read-only finite diagnostics. An observed notice or close receipt is not
// admission, and the absence of a marker never proves why a request failed.
async function readPreviewCloseTrace(page,owner){
  return page.evaluate(ws=>{
    const allowed=new Set(["explicit-close","escape","outside-pointer","outside-focus","scope","initial-frame","initial-target",
      "refresh-frame","refresh-target","base-orientation","base-bounds","base-safety","action-safety","action-paint","accepted","generic","unknown"]);
    if(!ws.isConnected||document.querySelector('[data-testid="workspace-view"]')!==ws)return {state:"invalid",epoch:null,first:null};
    const raw=ws.getAttribute("data-landscape-close-receipt");
    if(raw===null)return {state:"absent",epoch:null,first:null};
    const match=/^([1-9][0-9]{0,14}):(open|[a-z-]+(?:,[a-z-]+){0,2}!?)$/.exec(raw);
    if(!match||match[0]!==raw)return {state:"invalid",epoch:null,first:null};
    const epoch=Number(match[1]);
    if(!Number.isSafeInteger(epoch)||epoch<1)return {state:"invalid",epoch:null,first:null};
    if(match[2]==="open")return {state:"open",epoch,first:null};
    const parts=match[2].replace(/!$/,"").split(",");
    if(parts.some(x=>!allowed.has(x))||new Set(parts).size!==parts.length)return {state:"invalid",epoch:null,first:null};
    return {state:"closed",epoch,first:parts[0]};
  },owner.ws);
}
async function previewRefusalTrace(page,owner,prior){
  const marker=await readPreviewCloseTrace(page,owner);
  const receipt=marker.state==="invalid"||prior.state==="invalid"?"unknown":marker.state==="absent"?
    (prior.state==="absent"?"absent":"unknown"):marker.epoch===prior.epoch?"unchanged":
    (prior.epoch===null||marker.epoch>prior.epoch)?(marker.state==="open"?"new-open":"new-close"):"unknown";
  const menu=await page.evaluate(()=>{
    const nodes=document.querySelectorAll('[data-testid="landscape-workspace-menu"]');
    if(nodes.length!==1)return nodes.length===0?"absent":"ambiguous";
    const node=nodes[0];
    return node.isConnected&&node.getAttribute("data-landscape-provisional")==="true"&&node.getAttribute("data-landscape-menu-qualified")!=="true"?
      "provisional-unqualified":"ambiguous";
  });
  return {receipt,first:receipt==="new-close"?marker.first:null,menu};
}
async function previewRefusalNotice(page,owner){
  return page.evaluate(ws=>{
    const nodes=document.querySelectorAll('[data-testid="app-notice"]');
    if(nodes.length!==1)return {kind:nodes.length===0?"none":"ambiguous",owned:false,painted:false,box:null};
    const n=nodes[0],owned=ws.isConnected&&document.querySelector('[data-testid="workspace-view"]')===ws&&n.parentElement===ws;
    const p=n.querySelectorAll(":scope > section > p");
    const message=p.length===1?p[0].textContent:null;
    const kind=message==="Compact navigation could not be opened. Use the ordinary workspace actions."?"before-mint-notice":
      message==="The workspace menu did not fit without covering current controls."?"initial-paint-notice":
      message==="The workspace menu no longer fits without covering current controls."?"refresh-paint-notice":"other";
    const r=n.getBoundingClientRect();
    const box=[r.x,r.y,r.width,r.height].every(x=>Number.isFinite(x)&&Math.abs(x)<=4096)&&r.width>0&&r.height>0?
      {x:r.x,y:r.y,width:r.width,height:r.height}:null;
    let painted=!!box&&n.isConnected&&n.getClientRects().length>0;
    for(let a=n;a&&painted;a=a.parentElement){
      const style=getComputedStyle(a);
      if(a.hidden||style.display==="none"||style.visibility!=="visible"||!Number.isFinite(Number(style.opacity))||Number(style.opacity)<=0)painted=false;
    }
    return {kind,owned,painted,box};
  },owner.ws);
}
// Current owner-scoped warning only. Keep the epoch and the exact accessible
// message inside the browser comparison; never publish either raw value.
async function previewRefusalWarning(page,owner,epoch){
  return page.evaluate(({ws,more,epoch})=>{
    const allowed=new Set(["return-current","return-focus","return-nav","return-idle","return-avatar-timeout",
      "return-frame","return-nav-overlap","return-avatar-changed","return-frame-changed","return-expired","menu-owner",
      "menu-viewport","menu-nav","menu-nav-overlap","menu-avatar","menu-idle","initial-frame","paint-owner","paint-box",
      "paint-native","paint-targets","paint-overlap","paint-title","paint-heading","paint-row","paint-label","refresh-frame",
      "refresh-target","action-safety","action-paint","destination-safety","destination-return"]);
    const status=document.querySelectorAll('[data-testid="provisional-navigation-status"]');
    const icons=document.querySelectorAll('[data-testid="provisional-navigation-warning"]');
    const n=status.length===1?status[0]:null,icon=icons.length===1?icons[0]:null;
    const raw=n?.getAttribute("data-provisional-refusal"),code=allowed.has(raw)?raw:null;
    const sameEpoch=!!code&&n?.getAttribute("data-provisional-more-epoch")===epoch;
    const targets=new Set(["title","close","chapters","search","agent","more"]);
    const details=new Set(["native-count","native-hit","target-identity","target-overlap","text-structure","range-count","range-bounds",
      "text-box","ancestor-unsafe","ancestor-clip","text-hit","text-error","heading-identity","heading-nonfinite","title-outside-heading",
      "close-outside-heading","heading-outside-menu","row-bounds"]);
    const rawTarget=n?.getAttribute("data-provisional-target"),rawDetail=n?.getAttribute("data-provisional-detail");
    const fine=rawTarget==null&&rawDetail==null?{kind:"absent",target:null,detail:null}:
      code&&sameEpoch&&(code.startsWith("paint-")||code==="action-paint")&&details.has(rawDetail)&&(rawTarget===null||targets.has(rawTarget))?
        {kind:"observed",target:rawTarget,detail:rawDetail}:{kind:"unknown",target:null,detail:null};
    const invalid={kind:"unqualified",code,sameEpoch,owned:false,hidden:false,accessible:false,icon:null,
      fine:fine.kind==="absent"?fine:{kind:"unknown",target:null,detail:null}};
    if(!n||!ws.isConnected||document.querySelectorAll('[data-testid="workspace-view"]').length!==1||
      document.querySelector('[data-testid="workspace-view"]')!==ws||n.parentElement!==ws||
      !more.isConnected||more.getAttribute("data-testid")!=="mobile-more"||!ws.contains(more))return invalid;
    if(raw===null&&n.getAttribute("data-provisional-more-epoch")===null&&n.textContent===""&&icons.length===0&&
      !more.hasAttribute("aria-describedby")&&!more.hasAttribute("title")&&fine.kind==="absent")return {...invalid,kind:"absent",owned:true};
    const text=code==="return-idle"||code==="menu-idle"||code==="action-safety"||code==="destination-safety"?
      "Finish or resolve current hands-free controls and microphone activity before opening another workspace window.":
      code?.startsWith("paint-")||["initial-frame","refresh-frame","refresh-target","action-paint"].includes(code)?
        "Compact navigation could not fit without covering current controls. Use the ordinary workspace actions.":
        "Compact navigation could not be opened. Use the ordinary workspace actions.";
    const b=n.getBoundingClientRect(),style=getComputedStyle(n);
    const zeroClip=style.clip==="rect(0px, 0px, 0px, 0px)"||style.clipPath==="inset(50%)";
    const noMask=!style.maskImage||style.maskImage==="none";
    const noTransform=[style.transform,style.rotate,style.scale,style.translate].every(x=>!x||x==="none");
    const hidden=style.position==="absolute"&&b.width>0&&b.width<=1&&b.height>0&&b.height<=1&&
      style.overflowX==="hidden"&&style.overflowY==="hidden"&&zeroClip&&noMask&&noTransform&&
      !n.querySelector('button,input,textarea,a[href],select,[tabindex],[contenteditable]')&&n.tabIndex<0&&n.childNodes.length===1&&
      n.firstChild?.nodeType===Node.TEXT_NODE&&!n.closest('[hidden],[inert],[aria-hidden="true"]')&&
      n.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&style.visibility==="visible"&&Number(style.opacity)>0;
    const accessible=!!code&&sameEpoch&&n.getAttribute("role")==="status"&&n.getAttribute("aria-live")==="polite"&&
      n.getAttribute("aria-atomic")==="true"&&n.textContent===text&&!!n.id&&
      [...document.querySelectorAll("[id]")].filter(e=>e.id===n.id).length===1&&more.getAttribute("aria-describedby")===n.id&&more.getAttribute("title")===text;
    let iconBox=null;
    if(icon instanceof SVGElement&&icon.parentElement===more&&icon.getAttribute("aria-hidden")==="true"&&
      icon.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&icon.getClientRects().length>0){
      const r=icon.getBoundingClientRect(),m=more.getBoundingClientRect(),st=getComputedStyle(icon);
      if([r.x,r.y,r.width,r.height,m.left,m.top,m.right,m.bottom].every(Number.isFinite)&&r.width===19&&r.height===19&&
        r.left>=m.left&&r.right<=m.right&&r.top>=m.top&&r.bottom<=m.bottom&&st.visibility==="visible"&&Number(st.opacity)>0&&
        [st.clipPath,st.maskImage,st.transform,st.rotate,st.scale,st.translate].every(x=>!x||x==="none")&&
        [[r.left+2,r.top+r.height/2],[r.right-2,r.top+r.height/2],[r.left+r.width/2,r.top+2],[r.left+r.width/2,r.bottom-2],[r.left+r.width/2,r.top+r.height/2]]
          .every(([x,y])=>{const hit=document.elementFromPoint(x,y);return !!hit&&more.contains(hit);}))iconBox={x:r.x,y:r.y,width:r.width,height:r.height};
    }
    const verified=!!code&&sameEpoch&&hidden&&accessible&&!!iconBox&&fine.kind!=="unknown";
    return {kind:verified?"verified":"unqualified",code,sameEpoch,owned:true,hidden,accessible,icon:iconBox,fine};
  },{ws:owner.ws,more:owner.buttons[3],epoch});
}
async function openPreview(page,owner,initial){
  const moreButton=await proof(page,owner.buttons[3],'button[data-testid="mobile-more"]',owner.nav);
  if(!moreButton)return {reason:"more-unavailable"};
  refuse((await ordinaryTargets(page,owner))!==null,"action-target");
  try{await owner.buttons[3].click({timeout:10000});}catch{throw new CaptureRefusal("action-click");}
  try{await page.locator(MORE).waitFor({state:"visible",timeout:3000});}catch{return {reason:"more-unavailable"};}
  const more=await exactButton(page,MORE);
  if(!more)return {reason:"more-unavailable"};
  let preview=null,menu=null,avatar=null;const controls=[];
  try{
    if(!await ordinaryIdentity(page,owner))return {reason:"preview-unavailable"};
    preview=await exactButton(page,PREVIEW,more);
    if(!preview||!await tabTo(page,preview,PREVIEW,more)){
      if(!await closeRefusal(page,owner,more))throw new CaptureRefusal("current-owner");
      return {reason:"preview-unavailable"};
    }
    const previewBox=await proof(page,preview,PREVIEW,more);
    const moreEpoch=await more.getAttribute("data-more-menu-epoch");
    const previewFocused=await page.evaluate(n=>n.isConnected&&document.activeElement===n,preview);
    if(!previewBox||!previewFocused||!/^[1-9][0-9]{0,14}$/.test(moreEpoch??"")){if(!await closeRefusal(page,owner,more))throw new CaptureRefusal("current-owner");return {reason:"preview-target-unqualified"};}
    const priorTrace=await readPreviewCloseTrace(page,owner);
    refuse(await page.evaluate(({ws,nav,buttons,more,preview,epoch})=>ws.isConnected&&nav.parentElement===ws&&
      buttons.every((n,i)=>n.isConnected&&nav.children[i]===n)&&more.isConnected&&more.getAttribute("data-state")==="open"&&
      more.getAttribute("data-more-menu-epoch")===epoch&&more.querySelectorAll('button[data-testid="more-provisional-navigation"]').length===1&&
      more.querySelector('button[data-testid="more-provisional-navigation"]')===preview&&document.activeElement===preview,
      {...owner,more,preview,epoch:moreEpoch})&&same(await proof(page,preview,PREVIEW,more),previewBox),"action-target");
    try{await preview.click({timeout:10000});}catch{throw new CaptureRefusal("action-click");}
    if(!await waitDetached(page,more))throw new CaptureRefusal("unexpected-state");
    // One accepted ordinary click. Await actual current positive menu, not a retry.
    try{await page.locator(DRAWER+'[data-landscape-provisional="true"][data-landscape-menu-qualified="true"]').waitFor({state:"visible",timeout:3000});}catch{}
    menu=await exactButton(page,DRAWER);
    if(!menu||await menu.getAttribute("data-landscape-menu-qualified")!=="true"){
      const trace=await previewRefusalTrace(page,owner,priorTrace);
      if(!await closeRefusal(page,owner,menu))throw new CaptureRefusal("current-owner");
      return {reason:"preview-not-qualified",trace,moreEpoch};
    }
    for(const selector of [CLOSE,...ACTION_IDS.map(id=>'button[data-testid="'+id+'"]')]){
      const button=await exactButton(page,selector,menu);
      if(!button)break;controls.push(button);
    }
    avatar=await exactButton(page,AVATAR);
    const entry=controls.length===5&&avatar?{menu,controls,avatar}:null;
    if(!entry||!await menuEvidence(page,owner,entry,initial)){
      if(!await closeRefusal(page,owner,menu))throw new CaptureRefusal("current-owner");
      return {reason:"preview-target-unqualified"};
    }
    // Initial native close focus is actual menu admission, not injected focus.
    if(!await waitFocus(page,controls[0])){
      if(!await closeRefusal(page,owner,menu))throw new CaptureRefusal("current-owner");
      return {reason:"preview-target-unqualified"};
    }
    const accepted={menu:entry.menu,controls:[...entry.controls],avatar:entry.avatar};menu=null;avatar=null;controls.length=0;
    return {entry:accepted,origin:{moreButton,previewButton:previewBox,moreEpoch,previewFocused:true,moreDetached:true}};
  }finally{
    await more.dispose();await preview?.dispose();await menu?.dispose();await avatar?.dispose();
    for(const control of controls)await control.dispose();
  }
}

const DEST={
  chapters:{role:"dialog",name:"Chapters",close:'[data-testid="chapter-rail"] button[aria-label="Close chapters"]'},
  search:{role:"dialog",name:"Search this book",close:CLOSE},
  agent:{testid:"chat-panel",close:'button[aria-label="Close the writing agent"]'},
  more:{role:"dialog",name:"More",close:CLOSE}
};
async function destinationHandle(page,kind){
  const d=DEST[kind],locator=d.testid?page.getByTestId(d.testid):page.getByRole(d.role,{name:d.name,exact:true});
  try{await locator.waitFor({state:"visible",timeout:3000});}catch{return null;}
  return await locator.count()===1?locator.elementHandle():null;
}
async function destinationEvidence(page,owner,dest,close,kind,initial){
  if(!await ordinaryIdentity(page,owner)||!dest||!close)return null;
  const box=await proof(page,close,DEST[kind].close,dest);
  const actual=await page.evaluate(({dest,close,kind,expected})=>{
    if(!dest.isConnected||document.querySelector('[data-testid="landscape-workspace-menu"]'))return null;
    let identity;
    if(kind==="chapters"){
      const rails=dest.querySelectorAll('[data-testid="chapter-rail"]');
      const drawers=document.querySelectorAll('[role="dialog"][aria-modal="true"][aria-label="Chapters"][data-compact-rail="true"]');
      if(drawers.length!==1||drawers[0]!==dest||rails.length!==1||!rails[0].contains(close)||
        rails[0].querySelectorAll('button[aria-label="Close chapters"]').length!==1||
        rails[0].querySelector('button[aria-label="Close chapters"]')!==close)return null;
      identity="compact-chapter-rail";
    }else if(kind==="agent"){
      if(dest.getAttribute("data-testid")!=="chat-panel"||document.querySelectorAll('[data-testid="chat-panel"]').length!==1)return null;
      identity="chat-panel";
    }else{
      const titles=dest.querySelectorAll('[data-slot="dialog-title"]');
      if(dest.getAttribute("role")!=="dialog"||dest.getAttribute("data-state")!=="open"||titles.length!==1||titles[0].textContent!==expected)return null;
      identity="radix-dialog";
    }
    const r=dest.getBoundingClientRect();
    return [r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0?{destination:{x:r.x,y:r.y,width:r.width,height:r.height},identity}:null;
  },{dest,close,kind,expected:DEST[kind].name??null});
  if(!box||!actual||!boxInside(box,actual.destination))return null;
  const current=await editorProof(page,initial),port=await portState(page);
  return idleState(port)?{kind,...actual,close:box,current,port}:null;
}
async function shot(page,read,phase){
  await stableFrame(page);const before=await read();refuse(before,"unexpected-state");
  const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  await stableFrame(page);const after=await read();refuse(same(before,after),"unstable-frame");
  return {phase,png,evidence:before};
}
async function routeCase(page,initial,size,theme,commit,kind){
  const owner=await retainOrdinary(page);
  if(!owner)throw new CaptureRefusal("current-owner");
  let entry=null,dest=null,close=null;
  try{
    const before=await idleGeometry(page,owner,size,theme,commit,initial);
    if(!before.qualified)return {outcome:"not-run",reason:"initial-idle-unqualified",before,origin:null,preview:null,destination:null,after:before,returnedFocus:null,resize:null,keyboard:null,shots:[]};
    const opened=await openPreview(page,owner,initial);
    if(!opened.entry){
      // Honest known ordinary refusal only. Never publish a diagnostic if
      // an unknown modal, physical owner, or action is still outstanding.
      refuse(await noDestination(page)&&await ordinaryIdentity(page,owner),"current-owner");
      const after=await idleGeometry(page,owner,size,theme,commit,initial);
      const refusalDiagnostic=opened.reason==="preview-not-qualified"?
        {...opened.trace,notice:await previewRefusalNotice(page,owner),warning:await previewRefusalWarning(page,owner,opened.moreEpoch),diagnosticImage:false}:null;
      const returnedFocus=await waitFocus(page,owner.buttons[3]),shots=[];
      // This one optional image is only a genuine refused Preview with the
      // entire original idle geometry restored and an actual current warning.
      // Never substitute it for a successful route image, or retry a frame.
      if(kind==="close"&&returnedFocus&&refusalDiagnostic?.warning.kind==="verified"&&refusalDiagnostic.notice.kind==="none"){
        const read=async()=>{
          if(!await noDestination(page)||!await page.evaluate(n=>n.isConnected&&document.activeElement===n,owner.buttons[3]))return null;
          const idle=await idleGeometry(page,owner,size,theme,commit,initial);
          const warning=await previewRefusalWarning(page,owner,opened.moreEpoch),notice=await previewRefusalNotice(page,owner);
          const restored=idle.qualified&&same(idle.position,before.position)&&same(idle.targets,before.targets)&&
            same(idle.header.mic,before.header.mic)&&same(idle.header.title,before.header.title)&&same(idle.header.firstProse,before.header.firstProse)&&
            same(idle.avatar.avatarTarget,before.avatar.avatarTarget);
          if(!restored||!same(idle,after)||!same(warning,refusalDiagnostic.warning)||!same(notice,refusalDiagnostic.notice)||
            !await noDestination(page)||!await page.evaluate(n=>n.isConnected&&document.activeElement===n,owner.buttons[3]))return null;
          return {idle,warning,notice};
        };
        await stableFrame(page);const first=await read();
        if(first){
          const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
          await stableFrame(page);const last=await read();
          if(same(first,last)){refusalDiagnostic.diagnosticImage=true;shots.push({phase:"diagnostic-refusal",png,evidence:first});}
        }
      }
      return {outcome:"not-run",reason:opened.reason,before,origin:null,preview:null,destination:null,after,refusalDiagnostic,
        returnedFocus,resize:null,keyboard:null,shots};
    }
    entry=opened.entry;
    const preview=await menuEvidence(page,owner,entry,initial);refuse(preview&&opened.origin,"unexpected-state");
    const origin=opened.origin;
    const oldNav=before.avatar.closure.children[2],oldNavBox={x:oldNav.x,y:oldNav.y,width:oldNav.width,height:oldNav.height};
    if(!same(preview.shape.header,before.position.header)||!same(preview.shape.main,before.position.main)||!same(preview.shape.nav,oldNavBox)||
      !same(preview.nav,before.targets)||!same(preview.avatar.avatar,before.avatar.avatarTarget)||!same(preview.avatar.mic,before.header.mic)){
      refuse(await closeRefusal(page,owner,entry.menu),"current-owner");
      const after=await idleGeometry(page,owner,size,theme,commit,initial);
      return {outcome:"not-run",reason:"preview-target-unqualified",before,origin:null,preview:null,destination:null,after,
        returnedFocus:await waitFocus(page,owner.buttons[3]),resize:null,keyboard:null,shots:[]};
    }
    const shots=[];if(kind==="close"){const frame=await shot(page,()=>menuEvidence(page,owner,entry,initial),"preview");refuse(same(frame.evidence,preview),"unstable-frame");shots.push(frame);}
    let destination=null,resize=null,keyboard=null;
    if(kind==="escape"){
      keyboard=[];
      for(let i=0;i<5;i++){
        if(i>0)await page.keyboard.press("Tab");
        if(!await waitFocus(page,entry.controls[i])||!same(await menuEvidence(page,owner,entry,initial),preview))break;
        keyboard.push(i===0?"Close":LABELS[i-1]);
      }
      if(keyboard.length!==5){
        refuse(await closeRefusal(page,owner,entry.menu),"current-owner");
        const after=await idleGeometry(page,owner,size,theme,commit,initial);
        return {outcome:"not-run",reason:"keyboard-traversal-unqualified",before,origin,preview,destination:null,after,
          returnedFocus:await waitFocus(page,owner.buttons[3]),resize:null,keyboard,shots:[]};
      }
      await page.keyboard.press("Escape");
    }else if(kind==="resize"){
      // Genuine browser viewport change; no CSS, BCR, or fabricated menu state.
      const changed={width:size.width,height:size.height-1};
      await page.setViewportSize(changed);
      const observed=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      refuse(same(changed,observed),"unexpected-state");
      const retired=await waitDetached(page,entry.menu);
      const noAction=retired&&await noDestination(page);
      await page.setViewportSize(size);
      const restored=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      resize={changed,observed,restored,retired,noAction};
      if(!retired||!noAction||!same(restored,size))throw new CaptureRefusal("unexpected-state");
    }else{
      const index=kind==="close"?0:LABELS.map(x=>x.toLowerCase()).indexOf(kind)+1;
      const control=entry.controls[index];
      // Final full actual epoch/owner/nav/frame/all five native hit proof on
      // the same retained handles, then exactly one ordinary pointer action.
      refuse(control&&same(await menuEvidence(page,owner,entry,initial),preview),"action-target");
      try{await control.click({timeout:10000});}catch{throw new CaptureRefusal("action-click");}
    }
    refuse(await waitDetached(page,entry.menu),"unexpected-state");
    if(DEST[kind]){
      dest=await destinationHandle(page,kind);
      if(!dest){
        refuse(await noDestination(page),"unexpected-state");
        const after=await idleGeometry(page,owner,size,theme,commit,initial);
        return {outcome:"not-run",reason:"destination-unavailable",before,origin,preview,destination:null,after,
          returnedFocus:await waitFocus(page,owner.buttons[3]),resize:null,keyboard:null,shots:[]};
      }
      close=await exactButton(page,DEST[kind].close,dest);
      destination=await destinationEvidence(page,owner,dest,close,kind,initial);
      // Do not click an unqualified destination Close. The original provider
      // and source remain protected, but this action has no honest receipt.
      refuse(destination,"action-target");
      const frame=await shot(page,()=>destinationEvidence(page,owner,dest,close,kind,initial),kind);refuse(same(frame.evidence,destination),"unstable-frame");shots.push(frame);
      await clickChecked(page,close,DEST[kind].close,dest);
      refuse(await waitDetached(page,dest),"unexpected-state");
    }
    const returnButton=owner.buttons[kind==="agent"?2:3];
    const returnedFocus=await waitFocus(page,returnButton);
    const after=await idleGeometry(page,owner,size,theme,commit,initial);
    refuse(await noDestination(page),"unexpected-state");
    const restoredGeometry=after.qualified&&same(after.position,before.position)&&same(after.targets,before.targets)&&
      same(after.header.mic,before.header.mic)&&same(after.header.title,before.header.title)&&same(after.header.firstProse,before.header.firstProse)&&
      same(after.avatar.avatarTarget,before.avatar.avatarTarget);
    if(!returnedFocus||!restoredGeometry)return {outcome:"not-run",reason:"return-unqualified",before,origin,preview,destination,after,returnedFocus,resize,keyboard,shots:[]};
    return {outcome:"passed",reason:null,before,origin,preview,destination,after,returnedFocus,resize,keyboard,shots};
  }finally{await close?.dispose();await dest?.dispose();if(entry)await disposeEntry(entry);await disposeOrdinary(owner);}
}
async function main(){
  refuse(same(process.argv.slice(2),["--capture-only"]),"source-admission");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}"),clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean()&&process.env.GITHUB_SHA===commit&&
    process.env.EXPECTED_COMMIT===commit&&process.env.EXPECTED_TREE===tree&&process.env.GITHUB_REF==="refs/heads/main","source-admission");
  stage="build";const scripts=await scriptIdentity(),lockSha256=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild();
  await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"output-admission");
  const server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],actions=[];let browser,browserVersion,total=0;
  try{
    stage="launch";browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const theme of THEMES)for(const size of MATRIX)for(const kind of ACTIONS){
      stage=kind;cell=key(size,theme);
      const {shots,...result}=await setupContext(browser,server.address().port,size,theme,commit,(page,initial)=>routeCase(page,initial,size,theme,commit,kind));
      const expected=kind==="close"?["preview"]:DEST[kind]?[kind]:[];
      refuse(result.outcome==="passed"?result.reason===null&&same(shots.map(x=>x.phase),expected):
        result.outcome==="not-run"&&STAGE1_REASONS.has(result.reason)&&
          (result.refusalDiagnostic?.diagnosticImage===true?kind==="close"&&result.reason==="preview-not-qualified"&&
            same(shots.map(x=>x.phase),["diagnostic-refusal"]):shots.length===0),"capture-custody");
      actions.push({cell,size,theme,kind,refusalDiagnostic:null,...result});
      for(const {phase,png,evidence} of shots){
        const name=cell+"-"+kind+"-"+phase+".png";
        refuse(captures.length<20&&!captures.some(c=>c.name===name),"capture-custody");
        const pixelsSha256=verifyPng(png,size,total);total+=png.length;
        await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
        captures.push({name,cell,kind,phase,size,theme,bytes:png.length,sha256:sha256(png),pixelsSha256,evidence});
      }
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  stage="custody";cell="none";
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readFile(join(root,"bun.lock")))===lockSha256&&same(await scriptIdentity(),scripts),"source-changed");
  const names=captures.map(c=>c.name).sort();
  refuse(actions.length===28&&new Set(names).size===names.length&&same((await readdir(OUTPUT)).sort(),names),"capture-custody");
  for(const c of captures){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    refuse(info.isFile()&&!info.isSymbolicLink()&&info.size===BigInt(c.bytes)&&sha256(await readCaptureFile(file,info,c.bytes))===c.sha256,"capture-custody");}
  const qualified=actions.every(a=>a.outcome==="passed");
  const disposition=qualified?"qualified":"unqualified";
  const manifest={commit,tree,scripts,lockSha256,artifact:{digest:build.digest,files:build.files},fixtureDigest,browserVersion,
    qualified,disposition,actions,captures,notRun:["Native/macOS/iOS","Real voice/provider/model","Initial closed manuscript-space reclaim","Short Reading/no-fit route","Provisional navigation adoption"]};
  stage="publication";await publishManifest(qualified?"receipt.json":"diagnostic.json",manifest,names);
  console.log("[jmc264-provisional-navigation] "+disposition+" "+actions.length+" actions "+captures.length+" frames");
  if(!qualified)process.exitCode=1;
}
main().catch(error=>{
  const reason=error instanceof CaptureRefusal&&abortReasons.has(error.message)?error.message:"unknown";
  const cells=new Set(["none",...THEMES.flatMap(theme=>MATRIX.map(size=>key(size,theme)))]);
  console.error("[jmc264-provisional-navigation-abort] "+(cells.has(cell)?cell:"none")+" "+(finiteStage.has(stage)?stage:"admission")+" "+reason);
  process.exitCode=1;
});
