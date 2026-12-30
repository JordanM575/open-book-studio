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
const SCRIPT = "scripts/jmc264-short-reading-route-capture.mjs";
const SOURCE_PATHS = [SCRIPT, "scripts/jmc251-header-geometry.mjs", "scripts/floating-agent-overlay-geometry.mjs", "scripts/fixtures/floating-agent-overlay-port.mjs"];
const dist = resolve(root, "apps", "web", "dist");
const OUTPUT = resolve(root, "jmc264-short-reading-route-output");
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

const MATRIX = [{width:568,height:320},{width:844,height:390},{width:480,height:320},
  {width:480,height:280},{width:568,height:260},{width:844,height:320}];
const THEMES=["light","dark"];
const ACTIONS=["route","cancel-drawer","cancel-more","resize-aba","retained","active"];
const HAMB='button[data-testid="mobile-workspace-menu"]';
const DRAWER='[data-testid="landscape-workspace-menu"]';
const MORE='[data-more-menu-epoch][data-state="open"]';
const READING='button[data-testid="more-reading-actions"]';
const LOCAL='button[data-testid="ambient-toggle"]';
const SLOT='[data-testid="workspace-ambient-avatar-slot"]';
const AVATAR='button[data-testid="floating-voice-avatar-open"]';
const PANEL='[data-testid="ambient-panel"]';
const CARD='[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]';
const FALLBACK='[data-testid="ambient-floating-conversation-fallback"]';
const INPUT='[data-testid="ambient-input"]';
const SEND='button[data-testid="ambient-send"]';
const STOP='button[data-testid="ambient-action-stop"]:not([data-voice-layer-target="retry-turn-stop"])';
const CLOSE='button[aria-label="Close"]';
const TOP_LINE_QUERY="(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)";
const abortReasons=new Set(["unknown","source-admission","output-admission","source-changed","build-changed",
  "browser-unsafe","original-refusal","fixture-source","fixture-port","current-owner","physical-header-owner",
  "physical-header-admission","header-occurrence-edit-or-owner","header-idle-port","tracked-script-path",
  "tracked-source-path","tracked-source-bytes","action-target","action-click","action-epoch","unexpected-state",
  "unstable-frame","cold-source","capture-custody","invalid-png","unexpected-png-chunk","invalid-png-end",
  "incomplete-png-chunks","invalid-png-decode","unexpected-manifest-name","manifest-temp-path","manifest-temp-bytes",
  "unexpected-output-before-publication","unexpected-output-after-publication"]);
let stage="admission",cell="none";
const finiteStage=new Set(["admission","build","launch","scan","route","cancel-drawer","cancel-more","resize-aba","retained","active","cold","custody","publication"]);
const key=(size,theme)=>theme+"-"+size.width+"x"+size.height;
const same=isDeepStrictEqual;
const isShort=async page=>page.evaluate(query=>matchMedia(query).matches&&visualViewport?.scale===1&&visualViewport.offsetLeft===0&&visualViewport.offsetTop===0,
  TOP_LINE_QUERY);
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
const stateFor=(phase,start,stop,events)=>({phase,start,stop,events,requests:start?[{exact:true}]:[]});
const phaseState=async (page,expected)=>refuse(same(await portState(page),expected),"fixture-port");
const idle=async page=>phaseState(page,stateFor("idle",0,0,[]));
const settle=async page=>{await page.evaluate(()=>document.fonts.ready);await stableFrame(page);};
async function visibleMode(page){
  const mode=await page.locator(PANEL).getAttribute("data-ambient-presentation");
  refuse(["floating-avatar","more-fallback","launcher","strip","floating-conversation","floating-conversation-fallback"].includes(mode),"unexpected-state");
  return mode;
}
const isFallback=mode=>mode==="launcher"||mode==="strip";
async function uniqueVisible(page,selector){
  const matches=page.locator(selector);
  // Do not silently choose one if multiple painted occurrences exist.
  const count=await matches.count();
  refuse(count<=32,"unexpected-state");
  const visible=[];
  for(let i=0;i<count;i++)if(await matches.nth(i).isVisible())visible.push(matches.nth(i));
  if(visible.length!==1)return null;
  return visible[0].elementHandle();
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
async function clickAvailable(page,selector,container=null){
  const button=await exactButton(page,selector,container);
  if(!button)return false;
  try{if(!await proof(page,button,selector,container))return false;await clickChecked(page,button,selector,container);return true;}
  finally{await button.dispose();}
}
async function position(page){
  return page.evaluate(()=>{
    const box=n=>{if(!n)return null;const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height].every(Number.isFinite)?{x:r.x,y:r.y,width:r.width,height:r.height}:null;};
    const ws=document.querySelector('[data-testid="workspace-view"]'),header=ws?.querySelector(':scope > [data-testid="workspace-header"]'),
      main=ws?.querySelector(':scope > main.workspace-main'),anchor=ws?.querySelector(':scope > [data-testid="ambient-panel"]');
    return {header:box(header),main:box(main),anchor:box(anchor),anchorHidden:!!anchor?.hidden,
      anchorZero:!!anchor?.hidden&&anchor.getClientRects().length===0&&anchor.getBoundingClientRect().width===0&&anchor.getBoundingClientRect().height===0};
  });
}
async function nofitWitness(page){
  return page.evaluate(({slotSelector,avatarSelector,panelSelector})=>{
    const painted=n=>n instanceof HTMLElement&&n.isConnected&&n.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&n.getClientRects().length>0;
    const root=document.getElementById("root"),ws=document.querySelector('[data-testid="workspace-view"]');
    const slot=ws?.querySelectorAll(slotSelector),owner=ws?.querySelector(panelSelector),vv=visualViewport;
    if(!root||!ws||slot?.length!==1||!slot[0]||owner?.hidden||
      !["launcher","strip"].includes(owner?.getAttribute("data-ambient-presentation"))||
      [...document.querySelectorAll(avatarSelector)].some(painted)||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0)return null;
    const n=slot[0],r=n.getBoundingClientRect();
    if(!painted(n)||r.width!==52||r.height!==52)return null;
    const box={x:r.x,y:r.y,width:r.width,height:r.height};
    const st=getComputedStyle(root),px=v=>/^\d+(?:\.\d+)?px$/.test(v.trim())?Number.parseFloat(v):NaN;
    let l=px(st.paddingLeft),top=px(st.paddingTop),right=Math.min(vv.width,innerWidth)-px(st.paddingRight),
      bottom=Math.min(vv.height,innerHeight)-px(st.paddingBottom);
    const clips=new Set(["auto","scroll","hidden","clip","overlay"]);
    for(let p=n;p;p=p.parentElement){
      const s=getComputedStyle(p);
      if([s.transform,s.scale,s.rotate,s.translate,s.clipPath,s.maskImage].some(v=>v&&v!=="none"))return null;
      if(p!==n){const a=p.getBoundingClientRect();
        if(clips.has(s.overflowX||s.overflow)){l=Math.max(l,a.left+p.clientLeft);right=Math.min(right,a.left+p.clientLeft+p.clientWidth);}
        if(clips.has(s.overflowY||s.overflow)){top=Math.max(top,a.top+p.clientTop);bottom=Math.min(bottom,a.top+p.clientTop+p.clientHeight);}
      }
    }
    if(![l,top,right,bottom,box.x,box.y].every(Number.isFinite)||right<=l||bottom<=top)return null;
    if(r.left<l||r.top<top||r.right>right||r.bottom>bottom)
      return {kind:"clipped-slot",slot:box,clip:{x:l,y:top,width:right-l,height:bottom-top},obstacle:null};
    const controls='button,input,textarea,select,a[href],[role="button"],[role="alert"],[role="status"],[role="alertdialog"],[data-testid="app-notice"]';
    const sx=r.left+4,sy=r.top+4,ex=r.right-4,ey=r.bottom-4;
    for(const [x,y] of [[(sx+ex)/2,(sy+ey)/2],[sx+2,(sy+ey)/2],[ex-2,(sy+ey)/2],[(sx+ex)/2,sy+2],[(sx+ex)/2,ey-2]]){
      const hit=document.elementFromPoint(x,y),obstacle=hit?.closest(controls);
      if(!obstacle||n.contains(obstacle)||!painted(obstacle))continue;
      const b=obstacle.getBoundingClientRect();
      if(![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0)continue;
      return {kind:"protected-slot-hit",slot:box,clip:{x:l,y:top,width:right-l,height:bottom-top},
        obstacle:{x:b.x,y:b.y,width:b.width,height:b.height}};
    }
    return null; // Unobstructed/unknown slot is NOT proof of no-fit.
  },{slotSelector:SLOT,avatarSelector:AVATAR,panelSelector:PANEL});
}
const TRACE_CODES=new Set("mint-linked mint-viewport mint-launcher mint-frame-null mint-frame-alternate read-missing read-retired read-workspace read-ticket read-scope read-launcher read-epoch read-action read-viewport read-menu read-frame-null read-frame-alternate attach-menu attach-replaced detach-menu read-own-closing reading-no-offer reading-no-receipt reading-link reading-first-return reading-no-short reading-accepted close-no-reading close-link return-scope return-link return-dialog return-launcher return-foreign-focus return-focus return-no-receipt return-receipt return-open-refused return-opened".split(" "));
const IDLE_FAILURES="ticket-owner-missing ticket-owner-changed ticket-chapter-changed reader-missing workspace-detached reader-identity reader-chapter detail-identity busy chat-open chat-rendered editor-missing dictation-not-idle editor-snapshot-missing editor-book editor-chapter editor-composing editor-held editor-conflict editor-error empty-book-unchecked unexpected-editor ambient-not-idle reader-error unknown".split(" ");
const AMBIENT_FAILURES="owner-dead bridge-replaced bridge-owner bridge-retired proof-missing bridge-read-missing bridge-read-scope bridge-read-owner bridge-read-stale proof-scope committed-scope proof-anchor anchor-replaced anchor-detached anchor-focused proof-bridge bridge-current proof-read attempted floating-open busy stopping start-unconfirmed turn floating-turn local-ops dictation draft caret reply".split(" ");
for(const p of ["read","return"])for(const f of [...IDLE_FAILURES,...AMBIENT_FAILURES.map(x=>"ambient-"+x)])TRACE_CODES.add(p+"-idle-"+f);
for(const p of ["read","mint"])for(const b of ["unchecked","capability","nonfinite","width","height","width-height","ready"])
  for(const f of ["unchecked","foreign-dialog","critical-count","critical-nonfinite","preferred-invalid","preferred-outside","preferred-obstacle","preferred-fit","new-frame"])
    for(const k of ["unchecked","same","alternate","none"])TRACE_CODES.add(p+"-frame-"+b+"-"+f+"-"+k);
async function trace(page){
  const raw=await page.getByTestId("workspace-view").getAttribute("data-short-reading-route-receipt");
  if(raw===null)return null;
  const match=/^([1-9][0-9]{0,14}):([a-z0-9,-]+)$/.exec(raw);
  refuse(match&&match[0]===raw,"action-epoch");
  const epoch=Number(match[1]),codes=match[2].split(",");
  refuse(Number.isSafeInteger(epoch)&&epoch>0&&codes.length<=20&&new Set(codes).size===codes.length&&codes.every(c=>TRACE_CODES.has(c)),"action-epoch");
  return {epoch,codes};
}
const ordered=(codes,expected)=>{let at=-1;return expected.every(c=>{at=codes.indexOf(c,at+1);return at>=0;});};
async function sameHandle(page,handle,selector){
  return !!handle&&await page.evaluate(({handle,selector})=>handle.isConnected&&document.querySelectorAll(selector).length===1&&document.querySelector(selector)===handle,{handle,selector});
}
async function editorProof(page,initial){
  const now=await occurrence(page);
  refuse(same(initial,now),"current-owner");return now;
}
async function installFocusObserver(page,launcher){
  const ok=await page.evaluate(launcher=>{
    if(window.jmc264FocusReceipt)return false;
    let focusCount=0;
    const onFocus=e=>{if(e.target===launcher&&launcher.isConnected)focusCount=Math.min(16,focusCount+1);};
    document.addEventListener("focusin",onFocus,true);
    Object.defineProperty(window,"jmc264FocusReceipt",{configurable:false,value:Object.freeze({
      read:()=>({focusCount,focused:document.activeElement===launcher,connected:launcher.isConnected})
    })});return true;
  },launcher);
  refuse(ok,"current-owner");
}
const focusReceipt=page=>page.evaluate(()=>window.jmc264FocusReceipt?.read()??null);
async function ordinaryUltraNavigation(page,size){
  if(!((size.width===480&&size.height===280)||(size.width===568&&size.height===260)))return null;
  const selector=':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]';
  const ws=await exactButton(page,'[data-testid="workspace-view"]');
  if(!ws)return null;
  let nav=null;const controls=[];
  try{
    nav=await exactButton(page,selector,ws);
    if(!nav)return null;
    const shape=await page.evaluate(({ws,nav})=>ws.isConnected&&nav.isConnected&&nav.parentElement===ws&&
      ws.querySelectorAll(':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]').length===1&&
      ws.querySelectorAll('button[data-testid="mobile-workspace-menu"]').length===0&&nav.children.length===4,{ws,nav});
    if(!shape)return null;
    const targets=[];
    for(const [id,label] of [["mobile-chapters","Chapters"],["mobile-search","Search"],["mobile-agent","Agent"],["mobile-more","More"]]){
      const targetSelector='button[data-testid="'+id+'"]';
      const button=await exactButton(page,targetSelector,nav);if(!button)return null;controls.push(button);
      const labelExact=await button.evaluate((b,label)=>b.textContent?.trim()===label,label);
      const box=await proof(page,button,targetSelector,nav);if(!labelExact||!box)return null;
      targets.push(box);
    }
    if(targets.some((a,i)=>targets.slice(i+1).some(b=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y))||
      !await page.evaluate(({ws,nav,controls})=>ws.isConnected&&nav.isConnected&&nav.parentElement===ws&&
        controls.length===4&&new Set(controls).size===4&&controls.every((button,index)=>button.isConnected&&nav.children[index]===button),{ws,nav,controls}))return null;
    return targets;
  }finally{for(const control of controls)await control.dispose();await nav?.dispose();await ws.dispose();}
}
async function scan(page,size,theme,commit){
  await settle(page);refuse(await isShort(page),"unexpected-state");
  const header=await measureJmc264ShortReadingHeader(page,expectedCase(size,theme,commit,"idle","absent",null));
  const mode=await visibleMode(page);
  const ordinaryNav=await ordinaryUltraNavigation(page,size);
  const avatar=mode==="floating-avatar"?await jointAvatar(page,size,theme,header,ordinaryNav!==null):null;
  const early=Object.keys(header).length===1&&Array.isArray(header.reasons)&&header.reasons.length===1&&
    ["capture-safe-area","missing-physical-manuscript-header","missing-real-scroll-client-clip"].includes(header.reasons[0]);
  refuse(early||header.commit===commit&&header.fixtureDigest===fixtureDigest&&Array.isArray(header.reasons),"unexpected-state");
  const local=await exactButton(page,LOCAL),hamb=await exactButton(page,HAMB);
  try{
    const localRect=await proof(page,local,LOCAL),hambRect=await proof(page,hamb,HAMB);
    const witness=isFallback(mode)&&localRect&&hambRect?await nofitWitness(page):null;
    const pos=await position(page);
    // Normal baseline: independent existing geometry/no-flow/first-two checks remain unchanged.
    const normal=!!(avatar?.qualified&&header.reasons.length===0&&pos.anchorZero&&hambRect);
    // A genuine physical no-fit is not a positive header qualification. Require
    // independent readable current title/count/prose and current native mic.
    const nofit=!!(witness&&isFallback(mode)&&!pos.anchorZero&&!pos.anchorHidden&&pos.anchor?.width>0&&pos.anchor?.height>0&&localRect&&hambRect&&
      header.micReachable===true&&header.micSemantics===true&&header.titleReachable===true&&header.chapterRects?.length>0&&
      header.wordRects?.length>0&&same(header.firstTwoReadable,[true,true])&&Array.isArray(header.reasons)&&
      header.reasons.every(r=>r==="workspace-voice-rail-unqualified"));
    const ultraCell=(size.width===480&&size.height===280)||(size.width===568&&size.height===260);
    const ordinary=header.ordinaryCount;
    const navBox=avatar?.closure?.children.find(child=>child.name==="nav");
    const ordinarySafe=!!(ordinaryNav&&ordinary&&avatar?.qualified&&avatar.closure.navigation==="bottom-nav"&&navBox&&
      ordinaryNav.every(r=>r.x>=navBox.x&&r.y>=navBox.y&&r.x+r.width<=navBox.x+navBox.width&&r.y+r.height<=navBox.y+navBox.height)&&
      header.reasons.length===0&&pos.anchorZero&&!hambRect&&header.micReachable&&header.micSemantics&&header.titleReachable&&
      same(header.firstTwoReadable,[true,true])&&header.chapterRects.length&&header.wordRects.length&&ordinary.owner&&ordinary.lineHidden);
    const ordinaryUltrashort=!ultraCell?null:{targets:ordinaryNav,
      outcome:ordinarySafe&&ordinary.fit==="qualified"&&ordinary.portalOwner&&!ordinary.inlineCount&&header.countPlacement.zeroRow&&
        header.voiceRail.header.height<=56&&header.title.y<=64&&header.firstProse?.y<=120?"qualified":
        ordinarySafe&&ordinary.fit==="refused"&&!ordinary.portalOwner&&ordinary.inlineCount&&ordinary.fallbackRects.length&&header.meta?.height>0?"refused":"unqualified"};
    return {mode,normal,nofit,witness,local:localRect,hamburger:hambRect,position:pos,header,avatar,ordinaryUltrashort};
  }finally{await local?.dispose();await hamb?.dispose();}
}
async function screen(page,read,shots,phase){
  await stableFrame(page);const before=await read();
  const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  await stableFrame(page);const after=await read();
  refuse(same(before,after),"unstable-frame");
  const positive=phase==="scan"||
    phase==="drawer"&&!!before.drawer||
    phase==="more"&&!!before.more||
    phase==="reading-open"&&!!before.presentation&&!!before.trace?.codes.includes("return-opened")||
    ["reading-close","cancelled","resize-retired"].includes(phase)&&!!before.local||
    phase==="retained"&&before.retained===true||
    ["active-before","active-protected"].includes(phase)&&!!before.stop||
    phase==="active-stopped"&&before.retained===true;
  refuse(positive,"unexpected-state");
  shots.push({phase,png,evidence:before});return before;
}
async function openDrawer(page,launcher){
  if(!await proof(page,launcher,HAMB))return null;
  await clickChecked(page,launcher,HAMB);
  // The actual product may truthfully decline an insufficient physical frame.
  try{await page.locator(DRAWER+'[data-landscape-menu-qualified="true"]').waitFor({state:"visible",timeout:5000});}catch{return null;}
  const drawer=await uniqueVisible(page,DRAWER);
  if(!drawer)return null;
  const epoch=await drawer.getAttribute("data-landscape-menu-epoch");
  if(!epoch||!(/^[1-9][0-9]{0,14}$/).test(epoch)||!Number.isSafeInteger(Number(epoch))||await drawer.getAttribute("data-landscape-menu-qualified")!=="true"){
    await drawer.dispose();return null;
  }
  const more=await exactButton(page,'button[data-testid="landscape-menu-more"]',drawer);
  if(!more){await drawer.dispose();return null;}
  return {drawer,more,epoch:Number(epoch)};
}
const disposeDrawer=async entry=>{await entry.more.dispose();await entry.drawer.dispose();};
const disposeMore=async entry=>{await entry.reading.dispose();await entry.modal.dispose();};
const D_ACTIONS=["landscape-menu-chapters","landscape-menu-search","landscape-menu-agent","landscape-menu-more"].map(x=>'button[data-testid="'+x+'"]');
async function drawerEvidence(page,launcher,entry){
  if(!entry||!await sameHandle(page,launcher,HAMB)||!await sameHandle(page,entry.drawer,DRAWER)||
    await entry.drawer.getAttribute("data-landscape-menu-qualified")!=="true"||
    await entry.drawer.getAttribute("data-landscape-menu-epoch")!==String(entry.epoch))return null;
  const targets=[];
  for(const selector of [...D_ACTIONS,CLOSE]){
    const retained=selector===D_ACTIONS[3],button=retained?entry.more:await exactButton(page,selector,entry.drawer);
    try{const box=await proof(page,button,selector,entry.drawer);if(!box)return null;targets.push(box);}
    finally{if(!retained)await button?.dispose();}
  }
  const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
  if(targets.some((a,i)=>targets.slice(i+1).some(b=>overlaps(a,b))))return null;
  const mic=await exactButton(page,'button[aria-label="Start dictation"]');
  const avatar=await exactButton(page,AVATAR),local=await exactButton(page,LOCAL);
  try{
    const micBox=await proof(page,mic,'button[aria-label="Start dictation"]');
    const avatarBox=await proof(page,avatar,AVATAR),localBox=await proof(page,local,LOCAL);
    const mode=await visibleMode(page);
    if(!micBox||!(mode==="floating-avatar"?avatarBox:isFallback(mode)&&localBox))return null;
    return {epoch:entry.epoch,targets,mic:micBox,mode,avatar:avatarBox,local:localBox};
  }finally{await mic?.dispose();await avatar?.dispose();await local?.dispose();}
}
async function openMore(page,launcher,entry){
  const before=await drawerEvidence(page,launcher,entry);
  if(!before)return null;
  if(!await sameHandle(page,entry.drawer,DRAWER)||await entry.drawer.getAttribute("data-landscape-menu-epoch")!==String(entry.epoch)||
    await entry.drawer.getAttribute("data-landscape-menu-qualified")!=="true"||!await proof(page,entry.more,D_ACTIONS[3],entry.drawer))return null;
  await clickChecked(page,entry.more,D_ACTIONS[3],entry.drawer);
  await page.waitForFunction(drawer=>!drawer.isConnected,entry.drawer);
  try{await page.locator(MORE).waitFor({state:"visible",timeout:5000});}catch{return null;}
  const modal=await uniqueVisible(page,MORE);
  if(!modal)return null;
  const epoch=await modal.getAttribute("data-more-menu-epoch");
  if(!epoch||!(/^[1-9][0-9]{0,14}$/).test(epoch)||!Number.isSafeInteger(Number(epoch))){await modal.dispose();return null;}
  let reading=null;
  try{
    // Wait for the actual currently mounted offer in this exact modal; retain
    // that physical button through evidence and the one ordinary click.
    await page.waitForFunction(({modal,selector})=>modal.isConnected&&[...modal.querySelectorAll(selector)].filter(n=>
      n instanceof HTMLButtonElement&&n.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})&&n.getClientRects().length>0).length===1,
      {modal,selector:READING},{timeout:3000});
    reading=await exactButton(page,READING,modal);
  }catch{/* no current exposed Reading offer */}
  if(!reading){await modal.dispose();return null;}
  return {modal,reading,epoch:Number(epoch)};
}
async function moreEvidence(page,launcher,entry){
  if(!entry||!await sameHandle(page,launcher,HAMB)||!await sameHandle(page,entry.modal,MORE)||
    await entry.modal.getAttribute("data-more-menu-epoch")!==String(entry.epoch))return null;
  const close=await exactButton(page,CLOSE,entry.modal);
  try{
    const item=await proof(page,entry.reading,READING,entry.modal),closeBox=await proof(page,close,CLOSE,entry.modal);
    const t=await trace(page),mode=await visibleMode(page),pos=await position(page);
    if(!item||!closeBox||t?.epoch!==entry.epoch||!ordered(t.codes,["mint-linked","attach-menu"])||
      mode!=="more-fallback"||!pos.anchorZero)return null;
    return {epoch:entry.epoch,item,close:closeBox,trace:t,position:pos,mode};
  }finally{await close?.dispose();}
}
async function presentation(page){
  const mode=await visibleMode(page),selector=mode==="floating-conversation"?CARD:mode==="floating-conversation-fallback"?FALLBACK:null;
  if(!selector)return null;
  const surface=await uniqueVisible(page,selector);
  if(!surface)return null;
  const closeSelector=mode==="floating-conversation"?CONTRACT.bubbleClose:'button[data-testid="ambient-floating-conversation-collapse"]';
  const closer=await exactButton(page,closeSelector,surface);
  const input=await uniqueVisible(page,INPUT);
  try{
    const close=await proof(page,closer,closeSelector,surface);
    const composer=!!input&&await page.evaluate(({surface,input})=>surface.isConnected&&input.isConnected&&surface.contains(input)&&
      (input instanceof HTMLInputElement||input instanceof HTMLTextAreaElement)&&!input.disabled&&!input.readOnly&&input.tabIndex>=0&&
      !input.closest('[hidden],[inert],[aria-hidden="true"]'),{surface,input});
    if(!close||!composer)return null;
    const mic=await exactButton(page,'button[aria-label="Start dictation"]');
    const hamburger=await exactButton(page,HAMB);
    try{
      const micBox=await proof(page,mic,'button[aria-label="Start dictation"]'),hambBox=await proof(page,hamburger,HAMB);
      if(!micBox||!hambBox)return null;
      let overlay=null;
      if(mode==="floating-conversation"){
        const marker=await surface.getAttribute("data-inactive-prose-overlap");
        if(marker!=="true"&&marker!=="false")return null;
        const owner=await page.evaluate(()=>window.floatingOverlayFixture?.snapshot()??null);
        if(owner?.exactAmbient!==true||typeof owner.ambientSay!=="string")return null;
        const size=page.viewportSize(),theme=await page.evaluate(()=>matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
        const g=await measureJmc264ShortReadingOverlay(page,CONTRACT,{...size,theme,state:"bubble-open",firstLine:LINES[0],secondLine:LINES[1],
          explicitBubbleOpen:true,editorComposing:false,collapseAllowed:true,collapseBlockedText:null,
          proseOverlapReceipt:marker==="true"?"strict-no-fit":"none",
          messages:{human:[],assistant:[],status:[owner.ambientSay]},menuToggleAvailable:true,menuExpanded:false,
          readingToggleLabel:null,composerAvailable:true,sendAvailable:false,eligibleStops:[]});
        if(!g||g.reasons.length!==0||await surface.getAttribute("data-inactive-prose-overlap")!==marker)return null;
        overlay={marker,qualified:true};
      }else{
        const flow=await surface.evaluate(n=>n.isConnected&&getComputedStyle(n).position!=="fixed"&&getComputedStyle(n).position!=="absolute"&&
          n.getBoundingClientRect().height>0&&n.closest('[data-testid="workspace-view"]')!==null);
        if(!flow)return null;
      }
      return {mode,close,composer:true,mic:micBox,hamburger:hambBox,position:await position(page),overlay};
    }finally{await mic?.dispose();await hamburger?.dispose();}
  }finally{await surface.dispose();await closer?.dispose();await input?.dispose();}
}
async function closePresentation(page){
  const mode=await visibleMode(page);
  const selector=mode==="floating-conversation"?CARD:mode==="floating-conversation-fallback"?FALLBACK:null;
  if(!selector)return false;
  const surface=await uniqueVisible(page,selector);
  if(!surface)return false;
  try{
    const closeSelector=mode==="floating-conversation"?CONTRACT.bubbleClose:'button[data-testid="ambient-floating-conversation-collapse"]';
    if(!await clickAvailable(page,closeSelector,surface))return false;
    await page.locator(selector).waitFor({state:"hidden"});
    return true;
  }finally{await surface.dispose();}
}
async function localReachable(page){
  const mode=await visibleMode(page);
  const selector=mode==="floating-avatar"?AVATAR:isFallback(mode)?LOCAL:null;
  if(!selector)return null;
  const button=await exactButton(page,selector);
  try{const target=await proof(page,button,selector);return target?{mode,target,position:await position(page)}:null;}
  finally{await button?.dispose();}
}
async function routeAttempt(page,launcher,entry,initial,shots,withScreens){
  const more=await openMore(page,launcher,entry);
  if(!more)return {outcome:"not-run",reason:"more-not-exposed"};
  try{
    const me=await moreEvidence(page,launcher,more);
    if(!me)return {outcome:"not-run",reason:"reading-not-exposed"};
    if(withScreens)await screen(page,async()=>({more:await moreEvidence(page,launcher,more),focus:await focusReceipt(page),
      current:await editorProof(page,initial),port:await portState(page)}),shots,"more");
    const f0=await focusReceipt(page);
    refuse(f0?.connected===true,"current-owner");
    if(!await sameHandle(page,more.modal,MORE)||await more.modal.getAttribute("data-more-menu-epoch")!==String(more.epoch)||
      !await moreEvidence(page,launcher,more)||!await proof(page,more.reading,READING,more.modal))
      return {outcome:"not-run",reason:"reading-not-exposed"};
    await clickChecked(page,more.reading,READING,more.modal);
    try{await page.waitForFunction(modal=>!modal.isConnected,more.modal,{timeout:5000});}catch{return {outcome:"not-run",reason:"reading-refused"};}
    await settle(page);
    const t=await trace(page),f1=await focusReceipt(page),p=await presentation(page);
    if(t?.epoch!==more.epoch||!ordered(t.codes,["mint-linked","attach-menu","reading-accepted","return-opened"])||
      !f1?.connected||f1.focusCount<=f0.focusCount||!await sameHandle(page,launcher,HAMB)||!p)
      return {outcome:"not-run",reason:"return-not-qualified"};
    await editorProof(page,initial);await idle(page);
    const read=async()=>({trace:await trace(page),focus:await focusReceipt(page),presentation:await presentation(page),
      current:await editorProof(page,initial),port:await portState(page)});
    if(withScreens)await screen(page,read,shots,"reading-open");
    return {outcome:"opened",epoch:more.epoch,admission:{epoch:more.epoch,trace:t,focusBefore:f0.focusCount,focus:f1,presentation:p}};
  }finally{await disposeMore(more);}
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
    refuse(idleState(finalPort)||same(finalPort,stateFor("stopped",1,1,["text","stopping","stopped"])),"fixture-port");
    safe();await page.reload();await page.getByTestId("library-view").waitFor();
    const cold=await readSyntheticBook(page,fixture);
    refuse(same(before,cold)&&await verifyBuild(page,commit)&&await genuineRefusal(page,fixture.bookId)&&
      await voiceRefusal(page)&&await noConnections(page)&&await page.evaluate(()=>window.jmc264SpeechGuard?.()===0&&!window.jmc251Occurrence&&!window.jmc264FocusReceipt),"cold-source");
    safe();result={...value,coldUnchanged:true,sourceUnchanged:true,originalRefusal:true,finalPort,
      chapterHash:before.chapterHash,version:before.version};
  }finally{await context.close();}
  safe();return result;
}
async function scanCell(browser,port,size,theme,commit){
  return setupContext(browser,port,size,theme,commit,async(page,initial)=>{
    const shots=[];
    const details=await screen(page,async()=>({scan:await scan(page,size,theme,commit),
      current:await editorProof(page,initial),port:await portState(page)}),shots,"scan");
    return {scan:details.scan,shots};
  });
}
async function cancelDrawer(page,launcher,entry,initial,shots){
  const before=await drawerEvidence(page,launcher,entry);
  if(!before)return {outcome:"not-run",reason:"drawer-not-exposed"};
  const f0=await focusReceipt(page);
  await page.keyboard.press("Escape");await page.locator(DRAWER).waitFor({state:"detached"});await settle(page);
  const f1=await focusReceipt(page),local=await localReachable(page);
  if(!f1?.connected||!f1.focused||f1.focusCount<=f0.focusCount||!await sameHandle(page,launcher,HAMB)||!local||
    await page.locator(MORE).count()!==0)return {outcome:"not-run",reason:"cancel-not-qualified"};
  await idle(page);await editorProof(page,initial);
  await screen(page,async()=>({drawerBefore:before,focusBefore:f0.focusCount,focus:await focusReceipt(page),local:await localReachable(page),
    current:await editorProof(page,initial),port:await portState(page)}),shots,"cancelled");
  return {outcome:"passed",reason:null};
}
async function cancelMore(page,launcher,entry,initial,shots,resize=false){
  const more=await openMore(page,launcher,entry);
  if(!more)return {outcome:"not-run",reason:"more-not-exposed"};
  try{
    const me=await moreEvidence(page,launcher,more);
    if(!me)return {outcome:"not-run",reason:"reading-not-exposed"};
    const f0=await focusReceipt(page);
    let staleAttempted=false;
    if(resize){
      const old=page.viewportSize();
      await page.setViewportSize({width:393,height:852});await settle(page);
      refuse(!await isShort(page),"unexpected-state");
      if(await page.locator(MORE).isVisible()){
        // A surviving action is only clicked if a genuinely current exposed native
        // target remains. No click is replayed onto the old detached occurrence.
        if(await sameHandle(page,more.modal,MORE)&&await more.modal.getAttribute("data-more-menu-epoch")===String(more.epoch)&&
          await proof(page,more.reading,READING,more.modal)){
          staleAttempted=true;await clickChecked(page,more.reading,READING,more.modal);await settle(page);
          if(["floating-conversation","floating-conversation-fallback"].includes(await visibleMode(page)))
            return {outcome:"not-run",reason:"stale-route-opened"};
        }
      }
      await page.setViewportSize(old);await settle(page);refuse(await isShort(page),"unexpected-state");
      if(!staleAttempted&&await page.locator(MORE).isVisible()){
        if(await sameHandle(page,more.modal,MORE)&&await more.modal.getAttribute("data-more-menu-epoch")===String(more.epoch)&&
          await proof(page,more.reading,READING,more.modal)){
          staleAttempted=true;await clickChecked(page,more.reading,READING,more.modal);await settle(page);
          if(["floating-conversation","floating-conversation-fallback"].includes(await visibleMode(page)))
            return {outcome:"not-run",reason:"stale-route-opened"};
        }
      }
    }
    if(await page.locator(MORE).isVisible()){await page.keyboard.press("Escape");await page.locator(MORE).waitFor({state:"detached"});}
    await settle(page);
    const local=await localReachable(page),f1=await focusReceipt(page),t=await trace(page);
    if(!local||["floating-conversation","floating-conversation-fallback"].includes(await visibleMode(page))||t?.codes.includes("return-opened")||(!resize&&(!f1?.connected||!f1.focused||f1.focusCount<=f0.focusCount||
      !await sameHandle(page,launcher,HAMB))))return {outcome:"not-run",reason:"cancel-not-qualified"};
    // Resize may replace the hamburger; never claim focus on a detached old handle.
    if(resize&&!staleAttempted)return {outcome:"not-run",reason:"stale-action-not-exposed"};
    await idle(page);await editorProof(page,initial);
    await screen(page,async()=>({moreBefore:me,local:await localReachable(page),focusBefore:f0.focusCount,focus:await focusReceipt(page),trace:await trace(page),staleAttempted,
      current:await editorProof(page,initial),port:await portState(page)}),shots,resize?"resize-retired":"cancelled");
    return {outcome:"passed",reason:null};
  }finally{await disposeMore(more);}
}
const PROTECTED_FAILURES=new Set(["ambient-not-idle","ambient-proof-missing","ambient-attempted","ambient-floating-open","ambient-anchor-focused","ambient-busy",
  "ambient-stopping","ambient-start-unconfirmed","ambient-turn","ambient-floating-turn","ambient-local-ops",
  "ambient-dictation","ambient-draft","ambient-caret","ambient-reply"]);
const CLOSE_CODES=new Set(["explicit-close","escape","outside-pointer","outside-focus","scope","initial-frame","initial-target",
  "refresh-frame","refresh-target","base-orientation","base-bounds","base-safety","action-safety","action-paint","accepted","generic","unknown"]);
async function checkedSafetyRefusal(page,epoch){
  const root=page.getByTestId("workspace-view"),prefix=String(epoch)+":";
  const action=await root.getAttribute("data-landscape-action-safety-receipt");
  const close=await root.getAttribute("data-landscape-close-receipt");
  if(!action?.startsWith(prefix)||!close?.startsWith(prefix))return null;
  const failure=action.slice(prefix.length),codes=close.slice(prefix.length).split(",");
  if(!PROTECTED_FAILURES.has(failure)||codes.length>3||new Set(codes).size!==codes.length||
    codes[0]!=="action-safety"||!codes.every(code=>CLOSE_CODES.has(code))||codes.includes("accepted"))return null;
  return {epoch,failure,closeCodes:codes};
}
async function attemptProtectedRoute(page,launcher,stop=null){
  const absent={attempted:false,blocked:false,safety:null};
  if(!await proof(page,launcher,HAMB))return absent;
  const entry=await openDrawer(page,launcher);
  // A genuine refusal to present the drawer is a separate untested More
  // action, never evidence of an action-safety refusal.
  if(!entry){
    if(await page.locator(DRAWER).isVisible()){await page.keyboard.press("Escape");await page.locator(DRAWER).waitFor({state:"detached"});}
    return absent;
  }
  try{
    if(!await sameHandle(page,launcher,HAMB)||!await sameHandle(page,entry.drawer,DRAWER)||
      await entry.drawer.getAttribute("data-landscape-menu-epoch")!==String(entry.epoch)||
      await entry.drawer.getAttribute("data-landscape-menu-qualified")!=="true")return absent;
    if(stop&&!await proof(page,stop,STOP))return absent;
    const target=await proof(page,entry.more,D_ACTIONS[3],entry.drawer);
    if(!target)return absent;
    const f0=await focusReceipt(page);
    const before=await page.getByTestId("workspace-view").getAttribute("data-landscape-action-safety-receipt");
    if(before!==String(entry.epoch)+":"||!f0?.connected)return absent;
    // Same retained native More target, actual exact drawer epoch, one click.
    if(!await sameHandle(page,entry.drawer,DRAWER)||await entry.drawer.getAttribute("data-landscape-menu-epoch")!==String(entry.epoch)||
      !await proof(page,entry.more,D_ACTIONS[3],entry.drawer))return absent;
    await clickChecked(page,entry.more,D_ACTIONS[3],entry.drawer);
    try{await page.waitForFunction(drawer=>!drawer.isConnected,entry.drawer,{timeout:5000});}catch{return {attempted:true,blocked:false,safety:null};}
    await settle(page);
    const failure=await checkedSafetyRefusal(page,entry.epoch),f1=await focusReceipt(page);
    const blocked=!!(failure&&f1?.connected&&f1.focused&&f1.focusCount>f0.focusCount&&await sameHandle(page,launcher,HAMB)&&
      !await page.locator(MORE).isVisible());
    return {attempted:true,blocked,safety:blocked?{...failure,target,focusBefore:f0.focusCount,focus:f1}:null};
  }finally{await disposeDrawer(entry);}
}
async function protectedAttempt(page,launcher,initial,shots,kind){
  const mode=await visibleMode(page),surface=await uniqueVisible(page,mode==="floating-conversation"?CARD:FALLBACK);
  if(!surface)return {outcome:"not-run",reason:"conversation-not-exposed"};
  const composer=await uniqueVisible(page,INPUT);
  try{
    if(!composer||!await page.evaluate(({surface,composer})=>surface.contains(composer)&&composer.isConnected&&
      (composer instanceof HTMLInputElement||composer instanceof HTMLTextAreaElement)&&!composer.disabled&&!composer.readOnly,{surface,composer}))
      return {outcome:"not-run",reason:"composer-not-exposed"};
    await composer.fill(SEED.prompt);
    await idle(page);
    if(kind==="retained"){
      // No implicit Submit. Retained unsent text and actual route refusal,
      // including a genuine physical hamburger action if reachable.
      const before=await composer.inputValue();
      if(before!==SEED.prompt)return {outcome:"not-run",reason:"draft-not-retained"};
      const attempt=await attemptProtectedRoute(page,launcher);
      if(!attempt.attempted||!attempt.blocked)return {outcome:"not-run",reason:"protected-launcher-not-exposed"};
      const visible=await uniqueVisible(page,INPUT);
      try{
        if(await page.locator(MORE).isVisible()||!visible||!await sameHandle(page,composer,INPUT)||await visible.inputValue()!==SEED.prompt)
          return {outcome:"not-run",reason:"draft-not-retained"};
        await idle(page);await editorProof(page,initial);
        await screen(page,async()=>({retained:await visible.inputValue()===SEED.prompt,mode:await visibleMode(page),
          attempted:attempt.attempted,blocked:attempt.blocked,safety:attempt.safety,
          current:await editorProof(page,initial),port:await portState(page)}),shots,"retained");
        return {outcome:"passed",reason:null};
      }finally{await visible?.dispose();}
    }
    // One real current native Send, then deterministic capture-only fixture stream
    // and ordinary real Stop. Never retry or retarget the Send after ambiguity.
    const send=await exactButton(page,SEND,surface);
    try{
      if(!send||!await proof(page,send,SEND,surface))return {outcome:"not-run",reason:"send-not-exposed"};
      await idle(page);await clickChecked(page,send,SEND,surface);
    }finally{await send?.dispose();}
    await page.waitForFunction(()=>window.floatingOverlayFixture?.snapshot().phase==="acknowledged");
    await page.evaluate(()=>window.floatingOverlayFixture.advance("stream"));
    await page.waitForFunction(()=>window.floatingOverlayFixture?.snapshot().phase==="streaming");
    await phaseState(page,stateFor("streaming",1,0,["text"]));
    const stop=await exactButton(page,STOP);
    refuse(stop&&await proof(page,stop,STOP),"action-target");
    try{
      const startStop=await proof(page,stop,STOP);
      const before=await screen(page,async()=>({stop:await proof(page,stop,STOP),mode:await visibleMode(page),
        current:await editorProof(page,initial),port:await portState(page)}),shots,"active-before");
      refuse(same(before.stop,startStop),"unstable-frame");
      const {attempted,blocked,safety}=await attemptProtectedRoute(page,launcher,stop);
      refuse(await proof(page,stop,STOP)&&same(await portState(page),stateFor("streaming",1,0,["text"])),"action-target");
      await screen(page,async()=>({stop:await proof(page,stop,STOP),attempted,blocked,safety,mode:await visibleMode(page),
        current:await editorProof(page,initial),port:await portState(page)}),shots,"active-protected");
      await clickChecked(page,stop,STOP);
      await page.waitForFunction(()=>window.floatingOverlayFixture?.snapshot().phase==="stop-requested");
      await page.evaluate(()=>window.floatingOverlayFixture.advance("terminal"));
      await phaseState(page,stateFor("stopped",1,1,["text","stopping","stopped"]));
      await settle(page);
      const assistant=await uniqueVisible(page,CONTRACT.assistantMessage);
      try{
        const retained=!!assistant&&await assistant.textContent()===SEED.answer;
        if(!attempted||!blocked||!retained)return {outcome:"not-run",reason:"active-route-not-qualified"};
        await screen(page,async()=>({retained:await assistant.textContent()===SEED.answer,mode:await visibleMode(page),
          current:await editorProof(page,initial),port:await portState(page)}),shots,"active-stopped");
        return {outcome:"passed",reason:null};
      }finally{await assistant?.dispose();}
    }finally{await stop.dispose();}
  }finally{await composer?.dispose();await surface.dispose();}
}
async function runAction(browser,port,size,theme,commit,kind){
  return setupContext(browser,port,size,theme,commit,async(page,initial)=>{
    const shots=[];
    const s=await scan(page,size,theme,commit);
    if(!s.nofit)return {outcome:"not-run",reason:"nofit-not-reproduced",initialScan:s,shots:[]};
    const launcher=await exactButton(page,HAMB);
    if(!launcher||!await proof(page,launcher,HAMB)){await launcher?.dispose();return {outcome:"not-run",reason:"hamburger-not-exposed",initialScan:s,shots:[]};}
    try{
      await installFocusObserver(page,launcher);
      const entry=await openDrawer(page,launcher);
      if(!entry)return {outcome:"not-run",reason:"drawer-not-exposed",initialScan:s,shots:[]};
      try{
        const d=await drawerEvidence(page,launcher,entry);
        if(!d)return {outcome:"not-run",reason:"drawer-not-exposed",initialScan:s,shots:[]};
        let result;
        if(kind==="cancel-drawer")result=await cancelDrawer(page,launcher,entry,initial,shots);
        else if(kind==="cancel-more"||kind==="resize-aba")result=await cancelMore(page,launcher,entry,initial,shots,kind==="resize-aba");
        else{
          if(kind==="route"){
            await screen(page,async()=>({drawer:await drawerEvidence(page,launcher,entry),current:await editorProof(page,initial),port:await portState(page)}),shots,"drawer");
          }
          result=await routeAttempt(page,launcher,entry,initial,shots,kind==="route");
          if(result.outcome==="opened"){
            if(kind==="route"){
              const closed=await closePresentation(page);await settle(page);const local=await localReachable(page);
              if(!closed||!local||!await sameHandle(page,launcher,HAMB))result={outcome:"not-run",reason:"close-not-qualified"};
              else{
                await idle(page);await editorProof(page,initial);
                await screen(page,async()=>({local:await localReachable(page),current:await editorProof(page,initial),port:await portState(page)}),shots,"reading-close");
                result={outcome:"passed",reason:null,epoch:result.epoch,admission:result.admission};
              }
            }else{
              const admission=result.admission;
              result=await protectedAttempt(page,launcher,initial,shots,kind);
              if(result.outcome==="passed")result={...result,admission};
            }
          }
        }
        if(result.outcome==="passed"&&kind==="route"){
          const m=shots.find(x=>x.phase==="more")?.evidence.more?.position;
          if(!m?.main||!s.position.main||!m.header||!s.position.header||m.main.height<s.position.main.height||
            m.header.height>s.position.header.height||!m.anchorZero)result={outcome:"not-run",reason:"menu-flow-not-qualified"};
        }
        // Only complete passed groups publish their frames. Known refusal groups
        // keep finite reasons and exact cold readback, never incomplete PNGs.
        return {...result,initialScan:s,shots:result.outcome==="passed"?shots:[]};
      }finally{await disposeDrawer(entry);}
    }finally{await launcher.dispose();}
  });
}
const OUTCOME_REASONS=new Set(["nofit-not-reproduced","hamburger-not-exposed","drawer-not-exposed","more-not-exposed",
  "reading-not-exposed","reading-refused","return-not-qualified","cancel-not-qualified","stale-route-opened",
  "conversation-not-exposed","composer-not-exposed","draft-not-retained","protected-launcher-not-exposed",
  "send-not-exposed","active-route-not-qualified","close-not-qualified","stale-action-not-exposed","menu-flow-not-qualified"]);
const ACTION_PHASES={route:["drawer","more","reading-open","reading-close"],"cancel-drawer":["cancelled"],
  "cancel-more":["cancelled"],"resize-aba":["resize-retired"],retained:["retained"],active:["active-before","active-protected","active-stopped"]};
async function main(){
  refuse(same(process.argv.slice(2),["--capture-only"]),"source-admission");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}"),clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean()&&process.env.GITHUB_SHA===commit&&
    process.env.EXPECTED_COMMIT===commit&&process.env.EXPECTED_TREE===tree&&process.env.GITHUB_REF==="refs/heads/main","source-admission");
  stage="build";const scripts=await scriptIdentity(),lockSha256=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild();
  await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"output-admission");
  const server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],scans=[],actions=[];let browser,browserVersion,total=0;
  const storeShots=async(size,theme,group,shots)=>{
    for(const {phase,png,evidence} of shots){
      const name=key(size,theme)+"-"+group+"-"+phase+".png";
      refuse(captures.length<40&&!captures.some(x=>x.name===name),"capture-custody");
      const pixelsSha256=verifyPng(png,size,total);total+=png.length;
      await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
      captures.push({name,cell:key(size,theme),group,phase,size,theme,bytes:png.length,sha256:sha256(png),pixelsSha256,evidence});
    }
  };
  try{
    stage="launch";browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const theme of THEMES)for(const size of MATRIX){
      cell=key(size,theme);stage="scan";const {shots,...result}=await scanCell(browser,server.address().port,size,theme,commit);
      refuse(shots.length===1&&shots[0].phase==="scan","capture-custody");
      scans.push({cell,size,theme,...result});await storeShots(size,theme,"scan",shots);
    }
    for(const theme of THEMES){
      const chosen=scans.find(s=>s.theme===theme&&s.scan.nofit);
      if(!chosen)continue;
      for(const kind of ACTIONS){
        cell=chosen.cell;stage=kind;const {shots,...result}=await runAction(browser,server.address().port,chosen.size,theme,commit,kind);
        refuse(result.outcome==="passed"?result.reason===null&&same(shots.map(x=>x.phase),ACTION_PHASES[kind]):
          result.outcome==="not-run"&&OUTCOME_REASONS.has(result.reason)&&shots.length===0,"capture-custody");
        actions.push({cell,theme,kind,...result});await storeShots(chosen.size,theme,kind,shots);
      }
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  stage="custody";cell="none";
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readFile(join(root,"bun.lock")))===lockSha256&&same(await scriptIdentity(),scripts),"source-changed");
  const names=captures.map(c=>c.name).sort();
  refuse(scans.length===12&&new Set(names).size===names.length&&same((await readdir(OUTPUT)).sort(),names),"capture-custody");
  for(const c of captures){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    refuse(info.isFile()&&!info.isSymbolicLink()&&info.size===BigInt(c.bytes)&&sha256(await readCaptureFile(file,info,c.bytes))===c.sha256,"capture-custody");}
  const baseline=scans.filter(s=>MATRIX.slice(0,2).some(v=>same(v,s.size))).every(s=>s.scan.normal&&
    s.scan.header.voiceRail.header.height<=56&&s.scan.header.title.y<=64&&s.scan.header.firstProse.y<=120);
  const witnessed=scans.some(s=>s.scan.witness!==null);
  const chosen=THEMES.map(theme=>scans.find(s=>s.theme===theme&&s.scan.nofit)?.cell??null);
  const qualified=baseline&&chosen.every(Boolean)&&actions.length===THEMES.length*ACTIONS.length&&actions.every(a=>a.outcome==="passed");
  const disposition=qualified?"qualified":!witnessed?"NO_REAL_NOFIT":chosen.some(c=>!c)?"NO_ELIGIBLE_NOFIT":"unqualified";
  const reference={commit:"aa84eda98b3b96ff29776e15763867dad0eff1d1",tree:"9a314e1f027d1916b212baed57e7c4375c529088",
    artifactSha256:"f63d6d55285dcc11e2b1fea6efbde730a1e56bd8e9ca2f7139a89117926a815d",headerHeight:56,titleY:64,firstProseY:120,gap:8};
  const manifest={commit,tree,scripts,lockSha256,artifact:{digest:build.digest,files:build.files},fixtureDigest,browserVersion,
    qualified,disposition,baseline,reference,chosen,scans,actions,captures,notRun:["Native/macOS/iOS","Real voice/provider/model","Direct future Reading shortcut","Initial closed no-fit zero-flow"]};
  stage="publication";await publishManifest(qualified?"receipt.json":"diagnostic.json",manifest,names);
  console.log("[jmc264-short-reading] "+disposition+" "+scans.length+" scans "+actions.length+" actions "+captures.length+" frames");
  if(!qualified)process.exitCode=1;
}
main().catch(error=>{
  const reason=error instanceof CaptureRefusal&&abortReasons.has(error.message)?error.message:"unknown";
  const cells=new Set(["none",...THEMES.flatMap(theme=>MATRIX.map(size=>key(size,theme)))]);
  console.error("[jmc264-short-reading-abort] "+(cells.has(cell)?cell:"none")+" "+(finiteStage.has(stage)?stage:"admission")+" "+reason);
  process.exitCode=1;
});
