#!/usr/bin/env node
/** Actual browser-only popup material/density proof. Exact local synthetic port, no inference. */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { link, lstat, mkdir, mkdtemp, open, readdir, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { isDeepStrictEqual } from "node:util";
import { CHAT_FIXTURE, installCompactChatPort } from "./fixtures/compact-chat-port.mjs";
import { observeSharedDialogClose } from "./jmc542-dialog-close-proof.mjs";

// Finite diagnostics are evidence of refusal only. Never serialize DOM text,
// raw errors, source, arbitrary CSS or unbounded geometry from the renderer.
async function checkedDialogCloseObservation(page,dialog,close,phase) {
  const { proof,diagnostic } = await observeSharedDialogClose(page,dialog,close);
  if (proof === null) {
    const codes = new Set(["admission","heading-owner","visible-owner","svg-visible","svg-shapes","safe-area","native-size",
      "glyph-box","glyph-containment","heading-containment","dialog-containment","frame-containment","safe-containment","ink-matrix","ink-containment","center",
      "target-hit","glyph-hit","ink-hit","final-occurrence","observation-error",
      ...["target","glyph","ink"].flatMap(prefix=>["unknown","owner","visible","transform","overflow","box","clip-x","clip-y"].map(reason=>`${prefix}-ancestor-${reason}`))]);
    const code = diagnostic && codes.has(diagnostic.code) ? diagnostic.code : "unknown";
    const numbers = diagnostic && Array.isArray(diagnostic.numbers) && diagnostic.numbers.length <= 4 &&
      diagnostic.numbers.every(n=>Number.isFinite(n)&&n>=0&&n<=8192) ? diagnostic.numbers.map(n=>Math.round(n*1000)/1000) : [];
    const observedPhase = ["initial","after-image","before-click"].includes(phase) ? phase : "unknown";
    const hits = diagnostic?.hits;
    const hitPattern = ["target-hit","glyph-hit","ink-hit"].includes(code) && hits &&
      typeof hits.pattern === "string" && /^[0-5]{9}$/.test(hits.pattern) &&
      ["uniform-full-round","other-or-unknown"].includes(hits.round) ? ` ${hits.pattern} ${hits.round}` : "";
    console.error(`[compact-chat-close-refusal] ${observedPhase} ${code} ${JSON.stringify(numbers)}${hitPattern}`);
  }
  return proof;
}

const root=resolve(fileURLToPath(new URL("..",import.meta.url)));
const SCRIPT="scripts/jmc107-popup-capture.mjs";
const SOURCE_PATHS=[SCRIPT,"scripts/fixtures/compact-chat-port.mjs","scripts/jmc542-dialog-close-proof.mjs","scripts/jmc107-popup-verify.mjs"];
const dist=resolve(root,"apps","web","dist"),OUTPUT=resolve(root,"jmc107-popup-output"),FAILURE_OUTPUT=resolve(root,"jmc107-popup-failure");
const TITLE=CHAT_FIXTURE.title,CHAPTER=CHAT_FIXTURE.chapter;
const BODY="The ferry crossed.\nThe lantern burned.\n"+Array.from({length:22},(_,i)=>"Synthetic passage "+(i+3)+". The quiet harbor waited.").join("\n")+"\n";
const BROWSER_REFUSAL="The writing agent is not available in the browser build yet. Use the desktop app.";
const VOICE_REFUSAL="Voice provider preferences are available in the desktop app only.";
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
const same=isDeepStrictEqual;
const MATRIX=[{width:480,height:280},{width:568,height:260}],THEMES=["light","dark"];
const MODES=["normal","reduced-transparency","contrast-more","forced-colors"];
const key=(size,theme,mode)=>size.width+"x"+size.height+"-"+theme+"-"+mode;
const PHASES=["baseline","open","scrolled","closed"];
const FRAME_COUNT=16*PHASES.length;
let stage="admission",cell="none";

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
class PopupPixelRefusal extends CaptureRefusal {
  constructor(original,restored,witness){super("popup-substrate");this.original=original;this.restored=restored;this.witness=witness;}
}
// Explicit diagnostic-only result, never a qualification or a failed-pair artifact.
class PopupAaObservation extends CaptureRefusal {
  constructor(witness){super("unsuppressed-aa");this.witness=witness;}
}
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
    if (window.studio.platform !== "web" || window.compactChatFixture) return false;
    const list = await window.studio.agent.threads.list(bookId);
    const read = await window.studio.agent.threads.read(bookId, "thread_chatqa0001");
    return [list, read].every(result => !result.ok && result.error.code === "invalid" && result.error.message === refusal);
  }, { bookId, refusal: BROWSER_REFUSAL });
}

async function stableFrame(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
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

async function publishManifest(name, manifest, names, output=OUTPUT) {
  refuse(name === "receipt.json" || name === "diagnostic.json", "unexpected-manifest-name");
  const staging = await mkdtemp(join(root,".jmc107-manifest-"));
  const temporary = join(staging,"manifest.tmp"), destination = join(output,name);
  const bytes = Buffer.from(JSON.stringify(manifest,null,2) + "\n");
  let identity = null, linked = false;
  try {
    refuse(await realpath(staging) === staging, "manifest-temp-path");
    await writeFile(temporary,bytes,{ flag:"wx",mode:0o600 });
    identity = await lstat(temporary,{ bigint:true });
    refuse(identity.isFile() && !identity.isSymbolicLink() && identity.size === BigInt(bytes.length) &&
      sha256(await readCaptureFile(temporary,identity,bytes.length)) === sha256(bytes), "manifest-temp-bytes");
    refuse(isDeepStrictEqual((await readdir(output)).sort(),names), "unexpected-output-before-publication");
    await link(temporary,destination);
    linked = true;
    const published = await lstat(destination,{ bigint:true });
    refuse(published.isFile() && published.dev === identity.dev && published.ino === identity.ino &&
      published.size === BigInt(bytes.length) &&
      sha256(await readCaptureFile(destination,published,bytes.length)) === sha256(bytes) &&
      isDeepStrictEqual((await readdir(output)).sort(),[...names,name].sort()), "unexpected-output-after-publication");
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

async function single(page,selector,within=null){
  const nodes=within?await within.$$(selector):await page.$$(selector);
  if(nodes.length!==1){for(const n of nodes)await n.dispose();throw new CaptureRefusal("unique-owner");}
  return nodes[0];
}
async function checkedClick(page,selector,within=null){
  const handle=await single(page,selector,within);
  try{await clickChecked(page,handle,selector,within);}finally{await handle.dispose();}
}

async function readPort(page){
  const receipt=await page.evaluate(()=>window.compactChatFixture?.snapshot()??null);
  refuse(receipt&&receipt.originalOtherPorts&&receipt.calls.refused===0&&receipt.listenerCount>=0&&receipt.listenerCount<=16,"fixture-port");
  return receipt;
}
async function mediaReceipt(page,theme,mode){
  const value=await page.evaluate(()=>({
    dark:matchMedia("(prefers-color-scheme: dark)").matches,
    reduced:matchMedia("(prefers-reduced-transparency: reduce)").matches,
    contrast:matchMedia("(prefers-contrast: more)").matches,
    forced:matchMedia("(forced-colors: active)").matches
  }));
  refuse(same(value,{dark:theme==="dark",reduced:mode==="reduced-transparency",contrast:mode==="contrast-more",forced:mode==="forced-colors"}),"media-preference");
  return value;
}
async function popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,phase,substrate=false,trace=null,diagnosticStage=null,modelStage=diagnosticStage){
  const edgeStage=phase==="open"&&cell==="480x280-light-reduced-transparency"?modelStage:null;
  const result=await page.evaluate(({dialog,close,field,retainedTitle,owners,mode,phase,substrate,diagnosticStage,edgeStage})=>{
    const one=(root,selector)=>{const a=root.querySelectorAll(selector);return a.length===1?a[0]:null;};
    const frame=dialog.parentElement,heading=one(dialog,':scope > [data-slot="dialog-heading-row"]'),body=one(dialog,':scope > [data-slot="dialog-scroll-body"]'),footer=one(dialog,':scope > [data-slot="dialog-footer-frame"]');
    const title=heading&&one(heading,'[data-slot="dialog-title"]'),desc=heading&&one(heading,'[data-slot="dialog-description"]'),overlay=one(document,'[data-slot="dialog-overlay"]');
    if(!dialog.isConnected||one(document,'[role="dialog"]')!==dialog||!frame||frame.dataset.slot!=="dialog-safe-frame"||!body||!heading||!footer||!title||!desc||!overlay||
      title!==retainedTitle||!heading.contains(close)||!body.contains(field)||document.querySelectorAll('[data-testid="agent-guidance"]').length!==1||document.querySelector('[data-testid="agent-guidance"]')!==field)return null;
    const chain=n=>{const out=[];for(let a=n;a;a=a.parentElement){if(out.length>=16)return null;out.push(a);}return out;};
    const exactChain=(n,prior)=>{const now=chain(n);return !!now&&Array.isArray(prior)&&now.length===prior.length&&now.every((a,i)=>a===prior[i]);};
    if(!retainedTitle.isConnected||!field.isConnected||!exactChain(retainedTitle,owners.title)||!exactChain(field,owners.field)||!(field instanceof HTMLTextAreaElement))return null;
    const fieldSelection={start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection};
    const expectedLength=phase==="open"?0:19;
    if(field.value!==(phase==="open"?"":"Synthetic guidance.")||fieldSelection.start!==expectedLength||fieldSelection.end!==expectedLength||!["none","forward","backward"].includes(fieldSelection.direction))return null;
    const rect=n=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
    const good=b=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;
    const inside=(a,b)=>good(a)&&good(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const viewport={x:0,y:0,width:innerWidth,height:innerHeight};
    const clip=(n,b,self=false)=>{
      if(!inside(b,viewport))return false;
      for(let a=n;a;a=a.parentElement){
        const s=getComputedStyle(a),r=a.getBoundingClientRect(),x=r.left+a.clientLeft,y=r.top+a.clientTop;
        if(s.visibility!=="visible"||s.display==="none"||Number(s.opacity)!==1||[s.clipPath,s.maskImage,s.rotate,s.scale,s.transform,s.translate].some(v=>v&&v!=="none"))return false;
        if(!["visible","auto","scroll","hidden","clip","overlay"].includes(s.overflowX)||!["visible","auto","scroll","hidden","clip","overlay"].includes(s.overflowY))return false;
        if((a!==n||self)&&s.overflowX!=="visible"&&(b.x<x||b.x+b.width>x+a.clientWidth))return false;
        if((a!==n||self)&&s.overflowY!=="visible"&&(b.y<y||b.y+b.height>y+a.clientHeight))return false;
      }
      return true;
    };
    const rgba=v=>{
      const canvas=document.createElement("canvas");canvas.width=canvas.height=1;
      const c=canvas.getContext("2d",{willReadFrequently:true});if(!c||!CSS.supports("color",v))return null;
      c.clearRect(0,0,1,1);c.fillStyle=v;c.fillRect(0,0,1,1);return [...c.getImageData(0,0,1,1).data];
    };
    const surface=getComputedStyle(dialog),scrim=getComputedStyle(overlay);
    const dialogRGBA=rgba(surface.backgroundColor),scrimRGBA=rgba(scrim.backgroundColor);
    const normal=mode==="normal",supported=CSS.supports("background: color-mix(in srgb, white 94%, transparent)")&&(CSS.supports("backdrop-filter: blur(12px)")||CSS.supports("-webkit-backdrop-filter: blur(12px)"));
    if(normal&&!supported)return null;
    if(!dialogRGBA||!scrimRGBA||scrim.backdropFilter!=="none"||scrim.webkitBackdropFilter&&scrim.webkitBackdropFilter!=="none")return null;
    const filter=surface.backdropFilter||surface.webkitBackdropFilter||"none";
    if(normal&&supported?(dialogRGBA[3]<238||dialogRGBA[3]>242||scrimRGBA[3]<139||scrimRGBA[3]>142||filter!=="blur(12px) saturate(1.15)"):
      (dialogRGBA[3]!==255||scrimRGBA[3]!==255||filter!=="none"))return null;
    let forcedSystem=null;
    if(mode==="forced-colors"){
      const canvas=rgba("Canvas"),canvasText=rgba("CanvasText"),foreground=rgba(surface.color),border=rgba(surface.borderTopColor);
      const equal=(a,b)=>!!a&&!!b&&a.length===b.length&&a.every((x,i)=>x===b[i]);
      if(surface.forcedColorAdjust!=="auto"||surface.borderTopWidth!=="1px"||surface.borderTopStyle!=="solid"||surface.boxShadow!=="none"||!equal(dialogRGBA,canvas)||!equal(scrimRGBA,canvas)||!equal(foreground,canvasText)||!equal(border,canvasText)||!equal(rgba(getComputedStyle(desc).color),canvasText))return null;
      forcedSystem={canvas,canvasText,foreground,border,shadowNone:true};
    }
    const titleStyle=getComputedStyle(title),headStyle=getComputedStyle(title.parentElement),footerStyle=getComputedStyle(footer);
    const nestedFooter=one(footer,':scope > [data-slot="dialog-footer"]');if(!nestedFooter)return null;
    const density={titleSize:titleStyle.fontSize,titleLeading:titleStyle.lineHeight,titleGap:headStyle.rowGap,paddingTop:surface.paddingTop,paddingBottom:surface.paddingBottom,paddingLeft:surface.paddingLeft,paddingRight:surface.paddingRight,footerGap:footerStyle.marginTop,footerPadding:footerStyle.paddingTop,innerFooterGap:getComputedStyle(nestedFooter).marginTop};
    const expectedDensity={titleSize:"17px",titleLeading:"22px",titleGap:"4px",paddingTop:"8px",paddingBottom:"8px",paddingLeft:"12px",paddingRight:"12px",footerGap:"8px",footerPadding:"4px",innerFooterGap:"0px"};
    if(!Object.keys(expectedDensity).every(k=>density[k]===expectedDensity[k]))return null;
    const d=rect(dialog),f=rect(frame),h=rect(heading),b=rect(body),ft=rect(footer);
    if(!inside(d,f)||!inside(f,viewport)||!good(h)||!good(b)||!good(ft)||!clip(dialog,d))return null;
    const sw=n=>({top:n.scrollTop,client:n.clientHeight,extent:n.scrollHeight});
    const control=phase==="open"?title:field,cr=rect(control),owner=phase==="open"?dialog:field,ob=rect(owner);
    if(!clip(control,cr)||!inside(cr,d))return null;
    const st=getComputedStyle(control),fg=rgba(st.color);if(!fg||fg[3]!== (substrate?0:255))return null;
    const sameRGBA=(a,b)=>!!a&&!!b&&a.length===b.length&&a.every((x,i)=>x===b[i]);
    // A separate actual text-fill or decorative/stroked ink is not the
    // foreground-only suppression this experiment is intended to measure.
    if(st.textTransform!=="none"||st.textIndent!=="0px"||!sameRGBA(rgba(st.getPropertyValue("-webkit-text-fill-color")),fg)||st.getPropertyValue("-webkit-text-stroke-width")!=="0px"||st.textShadow!=="none"||st.textDecorationLine!=="none"||st.textEmphasisStyle!=="none")return null;
    const paintProps=["background-color","background-image","background-attachment","background-blend-mode","background-clip","background-origin","background-position","background-repeat","background-size","border-image-source","border-top-left-radius","border-top-right-radius","border-bottom-left-radius","border-bottom-right-radius",
      "box-shadow","filter","backdrop-filter","opacity","mix-blend-mode","isolation","clip-path","mask-image","transform","translate","rotate","scale","visibility","display","overflow-x","overflow-y","appearance","color-scheme","forced-color-adjust","scrollbar-color",
      "font-family","font-size","font-style","font-weight","font-stretch","font-variant","font-kerning","font-feature-settings","font-variation-settings","line-height","letter-spacing","word-spacing","white-space","direction","writing-mode","text-align","text-indent","text-transform","text-shadow","text-decoration-line","text-emphasis-style","-webkit-text-stroke-width"];
    // Only active border/outline color belongs to nonforeground paint. The
    // inactive default outline and hidden caret may inherit foreground but
    // cannot paint; every screenshot hides the caret, and selection is exact.
    const paint=[];
    for(const [index,node] of chain(control).entries()){
      const cs=getComputedStyle(node);
      if(cs.textShadow!=="none"||cs.textDecorationLine!=="none"||cs.textEmphasisStyle!=="none"||cs.getPropertyValue("-webkit-text-stroke-width")!=="0px"||cs.getPropertyValue("border-image-source")!=="none"||cs.backgroundImage!=="none"&&!/^(?:linear|radial|conic)-gradient\(/.test(cs.backgroundImage))return null;
      const entries=paintProps.map(k=>[k,cs.getPropertyValue(k)]);
      if(index!==0)entries.push(["color",cs.color]);
      for(const side of ["top","right","bottom","left"]){
        const width=cs.getPropertyValue("border-"+side+"-width"),style=cs.getPropertyValue("border-"+side+"-style");
        entries.push(["border-"+side+"-width",width],["border-"+side+"-style",style]);
        if(width!=="0px"&&style!=="none"&&style!=="hidden")entries.push(["border-"+side+"-color",cs.getPropertyValue("border-"+side+"-color")]);
      }
      entries.push(["outline-width",cs.outlineWidth],["outline-style",cs.outlineStyle],["outline-offset",cs.outlineOffset]);
      if(cs.outlineWidth!=="0px"&&cs.outlineStyle!=="none"&&cs.outlineStyle!=="hidden")entries.push(["outline-color",cs.outlineColor]);
      // Only bounded resolved values. An unresolved currentColor, external
      // image/paint worklet, unknown declaration, or missing CSS property
      // cannot establish a clean foreground-only experiment.
      if(entries.some(([,v])=>typeof v!=="string"||v.length===0||v.length>1024||/currentcolor|url\s*\(|paint\s*\(|var\s*\(/i.test(v)))return null;
      paint.push(entries);
    }
    const paintSignature=JSON.stringify(paint);
    if(paintSignature.length>64*1024||!exactChain(retainedTitle,owners.title)||!exactChain(field,owners.field))return null;
    const regions=[];
    const addRegion=(range,hitOwner)=>{
      // Integer CSS-pixel boxes with one ground column on either side of the
      // actual word. All rows and all ink in these boxes are decoded, not sampled
      // from a favourable remote blank part of the modal.
      const x=Math.floor(range.left)-1,y=Math.floor(range.top),right=Math.ceil(range.right)+1,bottom=Math.ceil(range.bottom);
      const word={x,y,width:right-x,height:bottom-y};
      if(!good(word)||word.width<3||word.height<2||word.width>256||word.height>64||!inside(word,ob)||!inside(word,d)||!clip(hitOwner,word,true))return false;
      let hits="";
      for(let py=y;py<bottom;py++)for(let px=x;px<right;px++){
        const hit=document.elementFromPoint(px+.5,py+.5);
        if(!hitOwner.contains(hit)||close.contains(hit)||(phase==="open"&&hit!==dialog&&!heading.contains(hit)))return false;
        hits+=control.contains(hit)?"1":"0";
      }
      regions.push({...word,hits});return true;
    };
    if(phase==="open"){
      const n=title.firstChild;
      if(title.childNodes.length!==1||n?.nodeType!==Node.TEXT_NODE||n.nodeValue!=="Turn options")return null;
      for(const [from,to] of [[0,4],[5,12]]){
        const range=document.createRange();range.setStart(n,from);range.setEnd(n,to);
        const runs=[...range.getClientRects()];if(runs.length!==1||!clip(title,{x:runs[0].left,y:runs[0].top,width:runs[0].width,height:runs[0].height},true)||!addRegion(runs[0],dialog))return null;
      }
    }else{
      // A textarea has no rendered DOM Range for its value. Admit only the
      // actual known one-line input with exact native content box/font metrics.
      if(!(field instanceof HTMLTextAreaElement)||field.value!=="Synthetic guidance."||field.scrollLeft!==0||field.scrollTop!==0||
        st.direction!=="ltr"||st.writingMode!=="horizontal-tb"||!["left","start"].includes(st.textAlign)||!["normal","0px"].includes(st.letterSpacing)||
        !["normal","0px"].includes(st.wordSpacing)||!CSS.supports("font",st.font))return null;
      const px=v=>/^\d+(?:\.\d+)?px$/.test(v)?Number.parseFloat(v):NaN;
      const [pl,pt,pr,pb,line]=[st.paddingLeft,st.paddingTop,st.paddingRight,st.paddingBottom,st.lineHeight].map(px);
      if(![pl,pt,pr,pb,line].every(Number.isFinite)||line<=0||field.clientWidth<=pl+pr||field.clientHeight<pt+line+pb)return null;
      const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");if(!ctx)return null;
      ctx.font=st.font;ctx.direction="ltr";if(ctx.font==="10px sans-serif"&&st.fontSize!=="10px")return null;
      const width=ctx.measureText(field.value).width,content={x:cr.x+field.clientLeft+pl,y:cr.y+field.clientTop+pt,width:field.clientWidth-pl-pr,height:field.clientHeight-pt-pb};
      if(!Number.isFinite(width)||width<=0||width+2>content.width||!inside(content,cr)||!clip(field,content,true))return null;
      for(const [from,to] of [[0,9],[10,19]]){
        const left=content.x+ctx.measureText(field.value.slice(0,from)).width,right=content.x+ctx.measureText(field.value.slice(0,to)).width;
        const word={left,top:content.y,right,bottom:content.y+line};
        // The first word's adjacent left ground column may lie in its own
        // native padding, but never outside the current textarea client box.
        const client={x:cr.x+field.clientLeft,y:cr.y+field.clientTop,width:field.clientWidth,height:field.clientHeight};
        if(!inside({x:Math.floor(left)-1,y:Math.floor(content.y),width:Math.ceil(right)-Math.floor(left)+2,height:Math.ceil(content.y+line)-Math.floor(content.y)},client)||!addRegion(word,field))return null;
      }
    }
    if(regions.length!==2||regions[0].x+regions[0].width>regions[1].x)return null;
    const model=one(body,'[data-testid="agent-turn-model"]');
    if(!model||!desc.textContent.includes("Nothing is sent from this window.")||!body.textContent.includes("Discuss reads your book without changing it.")||!body.textContent.includes("They do not change permissions or the model."))return null;
    const modelRect=rect(model),firstModelVisible=inside(modelRect,d)&&clip(model,modelRect);
    // Optional failure-localization witness. It is not part of the accepted
    // receipt, and cannot make a failed restoration pass. Capture at the
    // existing open original/restored image boundaries only.
    let bodyDiagnostic=null;
    if(phase==="open"&&["before-original","after-original","before-restored","after-restored"].includes(diagnosticStage)){
      try{
        const stages=["before-original","after-original","before-restored","after-restored"];
        const wrapper=one(body,":scope > div"),bs=getComputedStyle(body);
        const client={x:b.x+body.clientLeft,y:b.y+body.clientTop,width:body.clientWidth,height:body.clientHeight};
        const refs=[dialog,body,wrapper],signature=[],regions=[];
        const crop=(r,bounds=client)=>{
          const x=Math.max(r.x,bounds.x,0),y=Math.max(r.y,bounds.y,0),right=Math.min(r.x+r.width,bounds.x+bounds.width,innerWidth),bottom=Math.min(r.y+r.height,bounds.y+bounds.height,innerHeight);
          if(![x,y,right,bottom].every(Number.isFinite))throw Error("geometry");
          return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;
        };
        const paint=n=>{
          const cs=getComputedStyle(n),properties=["visibility","display","opacity","color","background-color","background-image","border-top-color","border-right-color","border-bottom-color","border-left-color","border-top-width","border-right-width","border-bottom-width","border-left-width","box-shadow","filter","transform","translate","rotate","scale","clip-path","mask-image","font-family","font-size","font-weight","line-height","letter-spacing","overflow-x","overflow-y","scrollbar-color","scrollbar-width","direction","writing-mode"];
          const values=properties.map(k=>cs.getPropertyValue(k));
          if(values.some(v=>typeof v!=="string"||v.length>512))throw Error("paint");
          return values;
        };
        const observe=(kind,node,runs)=>{
          if(!(node instanceof Element)||!node.isConnected||!body.contains(node)||runs.length>16)throw Error("owner");
          refs.push(node);
          const boxes=[];
          for(const r of runs){
            if(!good(r))throw Error("box");
            const box=crop(r);
            if(box){
              if(!clip(node,box,kind.endsWith("-text")||kind==="guidance-label"))throw Error("clip");
              boxes.push(box);
            }
          }
          signature.push([kind,rect(node),paint(node),boxes]);
          for(const box of boxes)regions.push({kind,box});
        };
        const control=(kind,selector,tag)=>{
          const n=one(wrapper,selector);
          if(n?.tagName!==tag)throw Error("control");
          observe(kind,n,[rect(n)]);
        };
        const directText=(kind,element,value)=>{
          if(!element||element.parentElement!==wrapper)throw Error("direct-owner");
          // React may retain separate native Text occurrences for the numeric
          // count and following literal. Bind the ordered direct nodes, never
          // a descendant reconstruction or a replacement node with equal text.
          const nodes=[...element.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE);
          if(nodes.length<1||nodes.length>4||nodes.map(n=>n.nodeValue).join("").trim()!==value)throw Error("known-text");
          refs.push(...nodes);
          const runs=[];
          for(const n of nodes){
            if(n.nodeValue.trim()==="")continue;
            const range=document.createRange();range.selectNodeContents(n);
            const own=[...range.getClientRects()].map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}));
            if(!own.length||own.some(r=>!good(r))||runs.length+own.length>16)throw Error("range");
            runs.push(...own);
          }
          if(!runs.length)throw Error("range");
          observe(kind,element,runs);
        };
        if(!wrapper||wrapper.parentElement!==body||!good(client)||bs.direction!=="ltr"||bs.writingMode!=="horizontal-tb")throw Error("body");
        signature.push(["body",b,client,sw(body),paint(body),rect(wrapper),paint(wrapper)]);
        control("model",'button[data-testid="agent-turn-model"]',"BUTTON");
        control("preview",'button[data-testid="open-task-preview"]',"BUTTON");
        control("hands-free",'button[data-testid="open-hands-free"]',"BUTTON");
        if(one(wrapper,'textarea[data-testid="agent-guidance"]')!==field)throw Error("field");
        observe("guidance",field,[rect(field)]);
        const clear=[...wrapper.querySelectorAll("button")].filter(n=>n.textContent.trim()==="Clear guidance");
        if(clear.length!==1)throw Error("clear");
        observe("clear",clear[0],[rect(clear[0])]);
        const background=one(wrapper,'input[data-testid="agent-background"]'),label=background?.parentElement;
        if(!(background instanceof HTMLInputElement)||background.type!=="checkbox"||label?.tagName!=="LABEL"||!label.contains(background))throw Error("background");
        refs.push(background);observe("background",label,[rect(label)]);
        const directP=[...wrapper.children].filter(n=>n.tagName==="P");
        const policy=directP.filter(n=>n.textContent==="Book tone, answer length and this guidance go to the selected provider when you send. They do not change permissions or the model.");
        const intro=directP.filter(n=>n.textContent==="Discuss reads your book without changing it. Choose Edit to request changes.");
        if(intro.length!==1||policy.length!==1)throw Error("text");
        directText("intro-text",intro[0],"Discuss reads your book without changing it. Choose Edit to request changes.");
        directText("guidance-label",field.parentElement,"Guidance for next turn");
        directText("limit-text",one(wrapper,'p[id="agent-guidance-limit"]'),"0 / 2,000 characters · This turn only");
        directText("policy-text",policy[0],"Book tone, answer length and this guidance go to the selected provider when you send. They do not change permissions or the model.");
        // A positive physical classic scrollbar strip only. Overlay/unknown
        // scrollbar paint is not attributed to this category.
        const border=Number.parseFloat(bs.borderRightWidth),edge=b.x+b.width-border,clientEdge=client.x+client.width;
        if(!Number.isFinite(border)||border<0||!Number.isFinite(edge)||clientEdge>edge)throw Error("scrollbar");
        const track={x:clientEdge,y:client.y,width:edge-clientEdge,height:client.height};
        if(track.width>0&&body.scrollHeight>body.clientHeight&&["auto","scroll","overlay"].includes(bs.overflowY)){
          const box=crop(track,b);
          if(box)regions.push({kind:"scrollbar",box});
        }
        signature.push(["scrollbar",track,body.scrollHeight,body.clientHeight]);
        const scalar=JSON.stringify([signature,regions]);
        if(refs.length>32||regions.length>128||scalar.length>65536)throw Error("limit");
        const old=owners.bodyPixelTrace;
        if(diagnosticStage==="before-original"){
          if(old)throw Error("duplicate");
          owners.bodyPixelTrace={refs,scalar,next:1,stable:true};
        }else if(!old||old.next!==stages.indexOf(diagnosticStage)||!old.stable||old.refs.length!==refs.length||!old.refs.every((n,i)=>n===refs[i])||old.scalar!==scalar){
          owners.bodyPixelTrace={stable:false,next:-1};
        }else{
          old.next++;
          if(diagnosticStage==="after-restored")bodyDiagnostic={status:"stable",regions};
        }
      }catch{
        owners.bodyPixelTrace={stable:false,next:-1};
      }
      if(diagnosticStage==="after-restored"&&!bodyDiagnostic)bodyDiagnostic={status:"unknown",regions:[]};
    }
    // Additional synchronous reads inside the existing evidence evaluations may
    // perturb paint timing. This optional witness never participates in acceptance.
    let modelEdgeDiagnostic=null;
    if(edgeStage){
      const stages=["before-original","after-original","before-hidden","after-hidden","before-restored","after-restored"];
      const groups=["corner","border","outline","clip","elevation","state","transition"];
      try{
        const model=one(body,'button[data-testid="agent-turn-model"]'),refs=model&&chain(model);
        if(!(model instanceof HTMLButtonElement)||!refs||!refs.includes(body)||!refs.includes(dialog)||
          refs.some(n=>!n.isConnected||n.ownerDocument!==dialog.ownerDocument)||typeof CSSTransition!=="function")throw Error("edge owner");
        const values=groups.map(()=>[]);
        for(const n of refs){
          const cs=getComputedStyle(n),read=names=>names.map(name=>{
            const value=cs.getPropertyValue(name);
            if(typeof value!=="string"||!value.length||value.length>512)throw Error("edge style");
            return value;
          });
          values[0].push(read(["border-top-left-radius","border-top-right-radius","border-bottom-right-radius","border-bottom-left-radius"]));
          values[1].push(read(["border-top-style","border-right-style","border-bottom-style","border-left-style","border-top-width","border-right-width","border-bottom-width","border-left-width","border-top-color","border-right-color","border-bottom-color","border-left-color"]));
          values[2].push(read(["outline-style","outline-width","outline-color","outline-offset"]));
          values[3].push(read(["background-clip","background-origin","overflow-x","overflow-y","clip-path","mask-image"]));
          values[4].push(read(["background-color","box-shadow","filter","backdrop-filter","mix-blend-mode","isolation","will-change","contain"]));
          values[5].push([n.matches(":focus"),n.matches(":focus-visible"),n.matches(":hover"),n.matches(":active")]);
          const animations=n.getAnimations();
          if(animations.length>32)throw Error("edge animations");
          const transitions=animations.filter(a=>a instanceof CSSTransition);
          values[6].push([transitions.some(a=>a.playState==="running"),transitions.some(a=>a.pending)]);
        }
        const scalar=values.map(x=>JSON.stringify(x));
        if(scalar.reduce((sum,x)=>sum+x.length,0)>65536)throw Error("edge limit");
        const old=owners.modelEdgeTrace,index=stages.indexOf(edgeStage);
        if(index===0&&!old){
          owners.modelEdgeTrace={refs,first:scalar,last:scalar,next:1,rows:[]};
        }else if(index>0&&old&&!old.invalid&&old.next===index&&refs.length===old.refs.length&&refs.every((n,i)=>n===old.refs[i])){
          old.rows.push({stage:edgeStage,baseline:scalar.map((x,i)=>x===old.first[i]),previous:scalar.map((x,i)=>x===old.last[i])});
          old.last=scalar;old.next++;
          if(index===stages.length-1)modelEdgeDiagnostic={status:"observed",rows:old.rows};
        }else throw Error("edge stage");
      }catch{
        owners.modelEdgeTrace={invalid:true};
      }
      if(edgeStage==="after-restored"&&!modelEdgeDiagnostic)modelEdgeDiagnostic={status:"unknown"};
    }
    return {modelEdgeDiagnostic,bodyDiagnostic,dialog:d,frame:f,heading:h,body:b,footer:ft,scroll:{dialog:sw(dialog),body:sw(body)},material:{supported,dialogRGBA,scrimRGBA,filter:filter==="none"?"none":"light-blur",forcedSystem},density,firstModelVisible,
      text:{role:phase==="open"?"title":"guidance",box:cr,owner:ob,fg,regions},fieldSelection,paintSignature,focused:phase==="scrolled"&&document.activeElement===field&&field.matches(":focus-visible")};
  },{dialog,close,field,retainedTitle,owners,mode,phase,substrate,diagnosticStage,edgeStage});
  if(!result)return null;
  const {paintSignature,bodyDiagnostic,modelEdgeDiagnostic,...evidence}=result;
  if(trace&&diagnosticStage==="after-restored")trace.bodyDiagnostic=bodyDiagnostic;
  if(trace&&edgeStage==="after-restored")trace.modelEdgeDiagnostic=modelEdgeDiagnostic;
  // Bounded resolved CSS stays in this process solely to hash; the receipt
  // never serializes raw selectors/styles or arbitrary source text.
  const boundedPaint=typeof paintSignature==="string"&&Buffer.byteLength(paintSignature)<=64*1024;
  if(!boundedPaint)reportSubstrateRefusal(phase,"paint-signature");
  refuse(boundedPaint,"popup-substrate");
  return {...evidence,paintDigest:sha256(Buffer.from(paintSignature))};
}
// Diagnostic fields are fixed names, never computed style, pixel values, DOM or raw errors.
function reportSubstrateRefusal(phase,step,expected=null,observed=null){
  const phases=new Set(["open","scrolled"]),steps=new Set(["before-evidence","inline-color","hidden-evidence","hidden-after-image","restore","restored-evidence","restored-after-image","restored-image-bytes","restored-image-pixels","restored-image-decode","paint-signature","outside-word-pixel"]);
  const keys=["dialog","frame","heading","body","footer","scroll","material","density","firstModelVisible","text","fieldSelection","paintDigest","focused"];
  const mismatch=expected===null?"none":observed===null?"missing":keys.filter(k=>!same(expected[k],observed[k])).join(",")||"none";
  console.error("[popup-substrate-refusal] phase="+(phases.has(phase)?phase:"unknown")+" step="+(steps.has(step)?step:"unknown")+" mismatch="+mismatch);
}
// Failure-only aggregate localization over exact decoded frame coordinates.
// Never publish image data, coordinates, colors or arbitrary labels.
function reportRestoredPixelDifference(before,after,evidence,phase,bodyDiagnostic){
  const {width,height}=before;
  if(width!==after.width||height!==after.height||!MATRIX.some(size=>size.width===width&&size.height===height)||
    before.data.length!==4*width*height||after.data.length!==before.data.length){
    console.error("[popup-restored-pixels] phase="+(phase==="open"||phase==="scrolled"?phase:"unknown")+" geometry=invalid");
    return;
  }
  const counts={word:0,target:0,heading:0,body:0,footer:0,dialog:0,frame:0,outside:0};
  const bodyKinds=["model","preview","hands-free","guidance","clear","background","intro-text","guidance-label","limit-text","policy-text","scrollbar","unknown"];
  const bodyCounts=Object.fromEntries(bodyKinds.map(k=>[k,0]));
  const subregions=bodyDiagnostic?.status==="stable"&&Array.isArray(bodyDiagnostic.regions)&&bodyDiagnostic.regions.length<=128&&
    bodyDiagnostic.regions.every(r=>bodyKinds.slice(0,-1).includes(r.kind)&&r.box&&[r.box.x,r.box.y,r.box.width,r.box.height].every(Number.isFinite)&&r.box.width>0&&r.box.height>0)?bodyDiagnostic.regions:null;
  let rgbOnly=0,alphaOnly=0,both=0;
  const inside=(x,y,r)=>x>=r.x&&y>=r.y&&x<r.x+r.width&&y<r.y+r.height;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p=4*(y*width+x),a=before.data,b=after.data;
    const rgb=a[p]!==b[p]||a[p+1]!==b[p+1]||a[p+2]!==b[p+2],alpha=a[p+3]!==b[p+3];
    if(!rgb&&!alpha)continue;
    if(rgb&&alpha)both++;else if(rgb)rgbOnly++;else alphaOnly++;
    // Use pixel centers against the same already-checked original geometry.
    const px=x+.5,py=y+.5;
    const region=evidence.text.regions.some(r=>inside(px,py,r))?"word":
      inside(px,py,evidence.text.box)?"target":
      inside(px,py,evidence.heading)?"heading":
      inside(px,py,evidence.body)?"body":
      inside(px,py,evidence.footer)?"footer":
      inside(px,py,evidence.dialog)?"dialog":
      inside(px,py,evidence.frame)?"frame":"outside";
    counts[region]++;
    if(region==="body"){
      const categories=bodyKinds.slice(0,-1).filter(k=>subregions?.some(r=>r.kind===k&&inside(px,py,r.box)));
      bodyCounts[categories.length===1?categories[0]:"unknown"]++;
    }
  }
  console.error("[popup-restored-pixels] phase="+(phase==="open"||phase==="scrolled"?phase:"unknown")+
    " "+Object.entries(counts).map(([region,count])=>region+"="+count).join(" ")+
    " rgb="+rgbOnly+" alpha="+alphaOnly+" both="+both);
  if(counts.body>0)console.error("[popup-body-pixels] phase="+(phase==="open"||phase==="scrolled"?phase:"unknown")+" witness="+(subregions?"stable":"unknown")+" "+
    bodyKinds.map(kind=>kind+"="+bodyCounts[kind]).join(" "));
  // Retain only the already-observed exact synthetic failure family, never
  // all partial cases or an arbitrary image. The model region is physical
  // four-boundary evidence, not a crop selected after seeing the pixels.
  const model=subregions?.filter(r=>r.kind==="model");
  if(phase==="open"&&cell==="480x280-light-reduced-transparency"&&model?.length===1&&
    rgbOnly>0&&alphaOnly===0&&both===0&&counts.body===rgbOnly&&bodyCounts.model===rgbOnly){
    return {modelBox:model[0].box,changedPixels:rgbOnly};
  }
  return null;
}
function requireSubstrateEvidence(expected,observed,phase,step){
  const accepted=same(expected,observed);
  if(!accepted)reportSubstrateRefusal(phase,step,expected,observed);
  refuse(accepted,"popup-substrate");
}
function minimumContrast(png,substrate,text,phase){
  const actual=PNG.sync.read(png,{checkCRC:true}),ground=PNG.sync.read(substrate,{checkCRC:true});
  refuse(actual.width===ground.width&&actual.height===ground.height&&actual.data.length===ground.data.length,"popup-contrast");
  const linear=v=>{const c=v/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;},lum=rgb=>.2126*linear(rgb[0])+.7152*linear(rgb[1])+.0722*linear(rgb[2]);
  const equal=(a,b)=>a.every((x,i)=>x===b[i]),counts=text.regions.map(()=>({inkPixels:0,minimum:Infinity}));
  // Compare all frame pixels. A diagnostic foreground suppression may not
  // change any pixel beyond the exact two hit-checked word regions.
  for(let y=0;y<actual.height;y++)for(let x=0;x<actual.width;x++){
    const p=4*(y*actual.width+x),ink=actual.data.subarray(p,p+4),bg=ground.data.subarray(p,p+4);
    const i=text.regions.findIndex(r=>x>=r.x&&x<r.x+r.width&&y>=r.y&&y<r.y+r.height);
    if(i<0){const accepted=equal(ink,bg);if(!accepted)reportSubstrateRefusal(phase,"outside-word-pixel");refuse(accepted,"popup-substrate");continue;}
    refuse(ink[3]===255&&bg[3]===255,"popup-contrast");
    if(!equal(ink,text.fg))continue;
    const r=text.regions[i];
    refuse(r.hits[(y-r.y)*r.width+x-r.x]==="1","popup-contrast");
    const foreground=lum(ink),background=lum(bg),ratio=(Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05);
    // A same-position substrate that equals the exact foreground is a ratio
    // of 1, not an excuse to drop the pixel from the actual ink evidence.
    refuse(Number.isFinite(ratio)&&ratio>=4.5,"popup-contrast");
    counts[i].inkPixels++;counts[i].minimum=Math.min(counts[i].minimum,ratio);
  }
  refuse(counts.every(x=>x.inkPixels>0&&Number.isFinite(x.minimum)),"popup-contrast");
  return counts;
}
async function captureSubstrate(page,dialog,close,field,retainedTitle,owners,mode,phase,original,evidence,trace=null){
  const target=phase==="open"?retainedTitle:field;
  let style=null,restored=false,diagnostic=null,hiddenEvidence=null;
  try{
    // This is a separate named diagnostic, not a user-facing original. Only
    // the exact current native text target's color declaration changes.
    requireSubstrateEvidence(evidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,phase),phase,"before-evidence");
    style=await page.evaluate(({n,dialog,field,title,owners,phase})=>{
      const current=(el,prior)=>{let a=el;for(const p of prior){if(a!==p)return false;a=a.parentElement;}return a===null;};
      if(!n.isConnected||!(n instanceof HTMLElement)||n!==(phase==="open"?title:field)||!dialog.contains(n)||dialog.querySelectorAll('[data-slot="dialog-title"]').length!==1||dialog.querySelector('[data-slot="dialog-title"]')!==title||dialog.querySelector('[data-testid="agent-guidance"]')!==field||!current(title,owners.title)||!current(field,owners.field))return null;
      const before=n.getAttribute("style");
      const other=()=>Array.from(n.style).filter(k=>k!=="color").sort().map(k=>[k,n.style.getPropertyValue(k),n.style.getPropertyPriority(k)]);
      const first=JSON.stringify(other());n.style.setProperty("color","transparent","important");
      const suppressed=n.getAttribute("style");
      if(first!==JSON.stringify(other())||n.style.getPropertyValue("color")!=="transparent"||n.style.getPropertyPriority("color")!=="important"){
        if(before===null)n.removeAttribute("style");else n.setAttribute("style",before);return null;
      }
      return {before,suppressed};
    },{n:target,dialog,field,title:retainedTitle,owners,phase});
    if(style===null)reportSubstrateRefusal(phase,"inline-color");
    refuse(style!==null,"popup-substrate");
    await stableFrame(page);
    hiddenEvidence=await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,phase,true,trace,null,"before-hidden");
    const hiddenExpected={...evidence,text:{...evidence.text,fg:[0,0,0,0]}};
    requireSubstrateEvidence(hiddenExpected,hiddenEvidence,phase,"hidden-evidence");
    diagnostic=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
    await stableFrame(page);
    requireSubstrateEvidence(hiddenEvidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,phase,true,trace,null,"after-hidden"),phase,"hidden-after-image");
  }finally{
    if(style!==null)restored=await page.evaluate(({n,receipt,dialog,field,title,owners,phase})=>{
        const current=(el,prior)=>{let a=el;for(const p of prior){if(a!==p)return false;a=a.parentElement;}return a===null;};
        if(!n.isConnected||n!==(phase==="open"?title:field)||!dialog.contains(n)||dialog.querySelector('[data-slot="dialog-title"]')!==title||dialog.querySelector('[data-testid="agent-guidance"]')!==field||!current(title,owners.title)||!current(field,owners.field)||n.getAttribute("style")!==receipt.suppressed)return false;
        if(receipt.before===null)n.removeAttribute("style");else n.setAttribute("style",receipt.before);
        return n.getAttribute("style")===receipt.before;
      },{n:target,receipt:style,dialog,field,title:retainedTitle,owners,phase});
  }
  if(!(restored&&diagnostic&&hiddenEvidence))reportSubstrateRefusal(phase,"restore");
  refuse(restored&&diagnostic&&hiddenEvidence,"popup-substrate");
  await stableFrame(page);
  requireSubstrateEvidence(evidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,phase,false,trace,"before-restored"),phase,"restored-evidence");
  const after=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  await stableFrame(page);
  requireSubstrateEvidence(evidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,phase,false,trace,"after-restored"),phase,"restored-after-image");
  const sameImage=sha256(after)===sha256(original);
  if(!sameImage){
    let imageStep="restored-image-decode",failureWitness=null;
    try{
      const beforePixels=PNG.sync.read(original,{checkCRC:true}),afterPixels=PNG.sync.read(after,{checkCRC:true});
      imageStep=beforePixels.width===afterPixels.width&&beforePixels.height===afterPixels.height&&Buffer.from(beforePixels.data).equals(Buffer.from(afterPixels.data))?"restored-image-bytes":"restored-image-pixels";
      if(imageStep==="restored-image-pixels")failureWitness=reportRestoredPixelDifference(beforePixels,afterPixels,evidence,phase,trace?.bodyDiagnostic);
    }catch{/* diagnostic only; still refuse the original byte mismatch */}
    reportSubstrateRefusal(phase,imageStep);
    if(failureWitness){
      // Compare the already captured title-suppressed diagnostic only for this
      // exact admitted failure family. No additional screenshot or acceptance.
      try{
        const a=PNG.sync.read(original,{checkCRC:true}),b=PNG.sync.read(after,{checkCRC:true}),h=PNG.sync.read(diagnostic,{checkCRC:true});
        const r=failureWitness.modelBox,counts={hiddenOriginal:0,hiddenRestored:0,hiddenNeither:0,hiddenOnly:0};
        if(a.width!==b.width||a.width!==h.width||a.height!==b.height||a.height!==h.height||
          a.data.length!==4*a.width*a.height||b.data.length!==a.data.length||h.data.length!==a.data.length)throw Error("diagnostic shape");
        const eq=(x,y,p)=>x[p]===y[p]&&x[p+1]===y[p+1]&&x[p+2]===y[p+2]&&x[p+3]===y[p+3];
        for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
          if(x+.5<r.x||x+.5>=r.x+r.width||y+.5<r.y||y+.5>=r.y+r.height)continue;
          const p=4*(y*a.width+x),sameAB=eq(a.data,b.data,p),sameAH=eq(a.data,h.data,p),sameBH=eq(b.data,h.data,p);
          if(sameAB){if(!sameAH)counts.hiddenOnly++;}
          else if(sameAH)counts.hiddenOriginal++;
          else if(sameBH)counts.hiddenRestored++;
          else counts.hiddenNeither++;
        }
        if(counts.hiddenOriginal+counts.hiddenRestored+counts.hiddenNeither!==failureWitness.changedPixels)throw Error("diagnostic family");
        if(trace?.pairedControl===true)trace.pairedHidden=counts;
        console.error("[popup-model-hidden-stage] "+Object.entries(counts).map(([k,n])=>k+"="+n).join(" "));
      }catch{try{console.error("[popup-model-hidden-stage] unavailable");}catch{/* reporting cannot replace the original refusal */}}
      try{
        const groups=["corner","border","outline","clip","elevation","state","transition"];
        const stages=["after-original","before-hidden","after-hidden","before-restored","after-restored"];
        const witness=trace?.modelEdgeDiagnostic;
        if(witness?.status!=="observed"||!Array.isArray(witness.rows)||witness.rows.length!==stages.length||
          !witness.rows.every((row,i)=>row?.stage===stages[i]&&[row.baseline,row.previous].every(a=>Array.isArray(a)&&a.length===groups.length&&a.every(v=>typeof v==="boolean"))))throw Error("edge witness");
        const labels=a=>groups.map((g,i)=>g+"="+(a[i]?"same":"changed")).join(",");
        for(const row of witness.rows)console.error("[popup-model-edge-stage] stage="+row.stage+" baseline="+labels(row.baseline)+" previous="+labels(row.previous));
      }catch{try{console.error("[popup-model-edge-stage] unavailable");}catch{/* reporting cannot replace the original refusal */}}
      throw new PopupPixelRefusal(original,after,failureWitness);
    }
  }
  refuse(sameImage,"popup-substrate");
  return {contrast:minimumContrast(original,diagnostic,evidence.text,phase),aux:[{phase,kind:"diagnostic-substrate",png:diagnostic,evidence:hiddenEvidence},{phase,kind:"restored-original",png:after,evidence}]};
}
async function focusedControl(page,dialog,n){
  return page.evaluate(({dialog,n})=>{
    const fail=(code,ancestor=null,point=null,hit=null,body=null)=>({proof:null,fault:{code,ancestor,point,hit,body}});
    if(!n.isConnected)return fail("detached");
    if(!dialog.contains(n))return fail("foreign-owner");
    if(document.activeElement!==n)return fail("not-active");
    if(!n.matches(":focus-visible"))return fail("not-focus-visible");
    if(n.tabIndex<0)return fail("negative-tab");
    if(n.matches(":disabled,[aria-disabled=true]"))return fail("disabled");
    if(n.closest('[hidden],[inert],[aria-hidden="true"]'))return fail("hidden-owner");
    const proxy=n.matches('[data-testid="agent-background"]');
    const target=proxy?n.closest('label[data-focus-proxy="native-choice"]'):n;
    if(proxy&&(!(target instanceof HTMLLabelElement)||target.control!==n||!(n instanceof HTMLInputElement)||n.type!=="checkbox"))return fail("invalid-proxy");
    if(!target||!target.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))return fail("target-invisible");
    const r=target.getBoundingClientRect(),d=dialog.getBoundingClientRect();
    if(r.width<44)return fail("width-below-44");
    if(r.height<44)return fail("height-below-44");
    if(r.left<d.left)return fail("outside-dialog-left");
    if(r.right>d.right)return fail("outside-dialog-right");
    if(r.top<d.top)return fail("outside-dialog-top");
    if(r.bottom>d.bottom)return fail("outside-dialog-bottom");
    let depth=0;
    for(let a=target;a;a=a.parentElement){
      const s=getComputedStyle(a),b=a.getBoundingClientRect(),x=b.left+a.clientLeft,y=b.top+a.clientTop,ancestor=depth<=16?depth:"many";
      if(s.visibility!=="visible")return fail("ancestor-visibility",ancestor);
      if(s.display==="none")return fail("ancestor-display",ancestor);
      if(Number(s.opacity)!==1)return fail("ancestor-opacity",ancestor);
      const effects=[s.clipPath,s.maskImage,s.rotate,s.scale,s.transform,s.translate],effect=effects.findIndex(v=>v&&v!=="none");
      if(effect!==-1)return fail(["ancestor-clip-path","ancestor-mask","ancestor-rotate","ancestor-scale","ancestor-transform","ancestor-translate"][effect],ancestor);
      if(a!==target){
        if(s.overflowX!=="visible"&&(r.left<x||r.right>x+a.clientWidth))return fail(r.left<x?"ancestor-clip-left":"ancestor-clip-right",ancestor);
        if(s.overflowY!=="visible"&&(r.top<y||r.bottom>y+a.clientHeight)){
          const above=r.top<y;
          const body=a.parentElement===dialog&&a.matches('[data-slot="dialog-scroll-body"]')?{
            targetHeight:r.height,clientHeight:a.clientHeight,excess:above?y-r.top:r.bottom-y-a.clientHeight,
            available:above?a.scrollTop:a.scrollHeight-a.clientHeight-a.scrollTop
          }:null;
          return fail(above?"ancestor-clip-top":"ancestor-clip-bottom",ancestor,null,null,body);
        }
      }
      depth++;
    }
    const points=[[r.left+r.width/2,r.top+r.height/2],[r.left+2,r.top+r.height/2],[r.right-2,r.top+r.height/2],[r.left+r.width/2,r.top+2],[r.left+r.width/2,r.bottom-2]];
    for(let i=0;i<points.length;i++){
      const [x,y]=points[i],hit=document.elementFromPoint(x,y);
      if(!target.contains(hit))return fail("point-hit",null,["center","left","right","top","bottom"][i],hit===null?"null":dialog.contains(hit)?"same-dialog":"foreign");
    }
    return {proof:{box:{x:r.x,y:r.y,width:r.width,height:r.height},kind:proxy?"implicit-label":"native",focusVisible:true},fault:null};
  },{dialog,n});
}
function reportPopupFocus(fault,name,step,filled,revisited){
  const controls=["model","preview","hands-free","guidance","background","done","close","clear-guidance"];
  const codes=["detached","foreign-owner","not-active","not-focus-visible","negative-tab","disabled","hidden-owner","invalid-proxy","target-invisible",
    "width-below-44","height-below-44","outside-dialog-left","outside-dialog-right","outside-dialog-top","outside-dialog-bottom","ancestor-visibility","ancestor-display","ancestor-opacity",
    "ancestor-clip-path","ancestor-mask","ancestor-rotate","ancestor-scale","ancestor-transform","ancestor-translate",
    "ancestor-clip-left","ancestor-clip-right","ancestor-clip-top","ancestor-clip-bottom","point-hit"];
  const control=controls.includes(name)?name:"unknown",code=codes.includes(fault?.code)?fault.code:"unknown";
  const ancestor=fault?.ancestor==="many"?"many":Number.isInteger(fault?.ancestor)&&fault.ancestor>=0&&fault.ancestor<=16?String(fault.ancestor):"none";
  const point=["center","left","right","top","bottom"].includes(fault?.point)?fault.point:"none",hit=["null","same-dialog","foreign"].includes(fault?.hit)?fault.hit:"none";
  const body=fault?.body,metricKeys=["targetHeight","clientHeight","excess","available"];
  const metrics=body&&metricKeys.every(k=>typeof body[k]==="number"&&Number.isFinite(body[k])&&body[k]>=0&&body[k]<=8192)?metricKeys.map(k=>Math.round(body[k]*1000)/1000):null;
  const fit=metrics?(body.targetHeight<=body.clientHeight?"fit":"no-fit"):"unknown";
  console.error("[popup-focus-refusal] "+control+" "+code+" step="+(Number.isInteger(step)&&step>=0&&step<24?step:"unknown")+" filled="+(filled===true?1:0)+" revisit="+(revisited===true?1:0)+" ancestor="+ancestor+" point="+point+" hit="+hit+" body="+fit+(metrics?" targetH/clientH/excess/available="+metrics.join(","):""));
}
// Only the separately selected control invokes this no-style observation.
async function unsuppressedAa(page,dialog,close,field,retainedTitle,owners,mode,original,evidence,closeProof,trace,paired=false){
  refuse(cell==="480x280-light-reduced-transparency"&&mode==="reduced-transparency","source-admission");
  refuse(same(evidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"open")),"unstable-frame");
  await stableFrame(page);
  // Reuse the original four-boundary body identity witness's slot names
  // internally; no title suppression or restoration occurs in this control.
  refuse(same(evidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"open",false,trace,"before-restored","before-hidden")),"unstable-frame");
  const second=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
  await stableFrame(page);
  refuse(same(evidence,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"open",false,trace,"after-restored","after-hidden")),"unstable-frame");
  refuse(same(closeProof,await checkedDialogCloseObservation(page,dialog,close,"after-image")),"unstable-frame");
  const size={width:480,height:280};
  verifyPng(original,size,0);verifyPng(second,size,0);
  const a=PNG.sync.read(original,{checkCRC:true}),b=PNG.sync.read(second,{checkCRC:true});
  refuse(a.width===size.width&&a.height===size.height&&b.width===a.width&&b.height===a.height&&a.data.length===4*a.width*a.height&&b.data.length===a.data.length,"invalid-png-decode");
  const models=trace.bodyDiagnostic?.status==="stable"?trace.bodyDiagnostic.regions.filter(r=>r.kind==="model"):null;
  const box=models?.length===1?models[0].box:null;
  const known=box&&[box.x,box.y,box.width,box.height].every(Number.isFinite)&&box.width>0&&box.height>0;
  const counts={rgb:0,alpha:0,both:0,model:0,outside:0,unknown:0};
  for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
    const p=4*(y*a.width+x),rgb=a.data[p]!==b.data[p]||a.data[p+1]!==b.data[p+1]||a.data[p+2]!==b.data[p+2],alpha=a.data[p+3]!==b.data[p+3];
    if(!rgb&&!alpha)continue;
    if(rgb&&alpha)counts.both++;else if(rgb)counts.rgb++;else counts.alpha++;
    if(!known)counts.unknown++;
    else if(x+.5>=box.x&&x+.5<box.x+box.width&&y+.5>=box.y&&y+.5<box.y+box.height)counts.model++;else counts.outside++;
  }
  const rawEqual=original.equals(second),decodedEqual=Buffer.from(a.data).equals(Buffer.from(b.data));
  refuse(decodedEqual===(counts.rgb+counts.alpha+counts.both===0)&&(!rawEqual||decodedEqual),"capture-custody");
  const category=rawEqual?"exact-byte-equal":decodedEqual?"decoded-equal-byte-different":
    known&&counts.model===counts.rgb&&counts.rgb>0&&counts.alpha===0&&counts.both===0&&counts.outside===0?"model-only-rgb-different":known?"other-pixels-different":"unlocalized-pixels-different";
  const witness={category,modelWitness:known?"stable":"unknown",counts};
  if(paired)return witness;
  throw new PopupAaObservation(witness);
}
// Paired diagnostic only. Copy the private observation state, not DOM; both
// arms retain the same actual native chains, and the original trace remains
// at after-original until the existing title-only suppression procedure.
async function pairedAa(page,dialog,close,field,retainedTitle,owners,mode,original,evidence,closeProof,trace){
  const separate=await owners.evaluateHandle(o=>{
    const b=o.bodyPixelTrace,m=o.modelEdgeTrace;
    if(!b?.stable||b.next!==2||!Array.isArray(b.refs)||m?.invalid||m?.next!==2||!Array.isArray(m.refs)||
      !Array.isArray(m.rows)||!Array.isArray(o.title)||!Array.isArray(o.field)||m.refs.length<1||
      !b.refs.includes(m.refs[0])||![...b.refs,...m.refs,...o.title,...o.field].every(n=>n.isConnected))return null;
    return {title:o.title,field:o.field,bodyPixelTrace:{...b,refs:[...b.refs]},
      modelEdgeTrace:{...m,refs:[...m.refs],rows:[...m.rows]}};
  });
  let witness;
  try{
    refuse(await separate.evaluate(o=>o!==null),"unstable-frame");
    witness=await unsuppressedAa(page,dialog,close,field,retainedTitle,separate,mode,original,evidence,closeProof,{},true);
  }finally{await separate.dispose();}
  if(witness.category!=="exact-byte-equal")throw new PopupAaObservation({...witness,paired:{outcome:"aa-unstable",changedPixels:0,hidden:null}});
  if(witness.modelWitness!=="stable")throw new PopupAaObservation({...witness,paired:{outcome:"aa-witness-unavailable",changedPixels:0,hidden:null}});
  // A=A2 exactly. One actual existing suppression/restoration path follows,
  // without modifying its proof, retrying, or permitting diagnostic output.
  trace.pairedControl=true;
  try{
    await captureSubstrate(page,dialog,close,field,retainedTitle,owners,mode,"open",original,evidence,trace);
    refuse(same(closeProof,await checkedDialogCloseObservation(page,dialog,close,"after-image")),"unstable-frame");
  }catch(error){
    if(!(error instanceof PopupPixelRefusal))throw error;
    throw new PopupAaObservation({...witness,paired:{outcome:"model-restoration-refused",
      changedPixels:error.witness.changedPixels,hidden:trace.pairedHidden??null}});
  }
  throw new PopupAaObservation({...witness,paired:{outcome:"strict-pair-equal",changedPixels:0,hidden:null}});
}
async function runPopup(page,mode,aa=false,paired=false){
  await page.waitForFunction(()=>window.compactChatFixture?.snapshot().listenerCount>0);
  const initial=await readPort(page);refuse(initial.phase==="idle"&&initial.listenerCount<16&&initial.calls.list===0&&initial.calls.read===0&&initial.calls.start===0&&initial.calls.stop===0,"fixture-port");
  await checkedClick(page,'button[data-testid="mobile-agent"]');
  await page.getByTestId("chat-panel").waitFor({state:"visible"});
  await page.getByText(CHAT_FIXTURE.messages.at(-1).parts[0].text,{exact:true}).waitFor();
  const loaded=await readPort(page);refuse(loaded.phase==="idle"&&loaded.calls.start===0&&loaded.calls.stop===0&&loaded.calls.read===1&&loaded.calls.list===1&&loaded.listenerCount===initial.listenerCount+1,"fixture-port");
  const input=await single(page,'textarea[data-testid="chat-input"]'),options=await single(page,'button[data-testid="agent-turn-options"]');
  const handles=[input,options],shots=[],aux=[];let dialog,close,field,retainedTitle,owners,failureDraft;
  const shot=async(phase,evidence=null)=>{await stableFrame(page);const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});return {phase,png,evidence};};
  try{
    await page.getByTestId("agent-mode").selectOption("discuss");
    await input.click();await page.keyboard.insertText("Synthetic popup draft.");
    const draft=await input.evaluate(n=>({value:n.value,start:n.selectionStart,end:n.selectionEnd}));
    refuse(draft.value==="Synthetic popup draft."&&draft.start===draft.end,"draft-keyboard");failureDraft=draft;
    shots.push(await shot("baseline"));
    await clickChecked(page,options,'button[data-testid="agent-turn-options"]');
    const locator=page.getByRole("dialog",{name:"Turn options",exact:true});await locator.waitFor({state:"visible"});refuse(await locator.count()===1,"dialog-owner");
    dialog=await locator.elementHandle();refuse(dialog,"dialog-owner");handles.push(dialog);
    close=await single(page,'button[aria-label="Close"]',dialog);field=await single(page,'textarea[data-testid="agent-guidance"]',dialog);retainedTitle=await single(page,'[data-slot="dialog-title"]',dialog);handles.push(close,field,retainedTitle);
    owners=await page.evaluateHandle(({title,field})=>{const chain=n=>{const result=[];for(let a=n;a;a=a.parentElement){if(result.length>=16)throw Error("owner chain");result.push(a);}return result;};return {title:chain(title),field:chain(field)};},{title:retainedTitle,field});handles.push(owners);
    await stableFrame(page);
    // A visually identical detached clone cannot stand in for the retained
    // actual physical title. This does not modify the live modal or capture it.
    const clone=await retainedTitle.evaluateHandle(n=>n.cloneNode(true));
    try{refuse((await popupEvidence(page,dialog,close,field,clone,owners,mode,"open"))===null,"popup-owner-negative");}finally{await clone.dispose();}
    const trace={};
    const opened=await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"open",false,trace,"before-original"),closeProof=await checkedDialogCloseObservation(page,dialog,close,"initial");
    refuse(opened&&closeProof,"popup-open");
    const openShot=await shot("open",{...opened,close:closeProof});
    refuse(same(opened,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"open",false,trace,"after-original"))&&same(closeProof,await checkedDialogCloseObservation(page,dialog,close,"after-image")),"unstable-frame");
    if(aa){
      if(paired)await pairedAa(page,dialog,close,field,retainedTitle,owners,mode,openShot.png,opened,closeProof,trace);
      else await unsuppressedAa(page,dialog,close,field,retainedTitle,owners,mode,openShot.png,opened,closeProof,trace);
      throw new CaptureRefusal("unsuppressed-aa");
    }
    const openContrast=await captureSubstrate(page,dialog,close,field,retainedTitle,owners,mode,"open",openShot.png,opened,trace);
    refuse(same(closeProof,await checkedDialogCloseObservation(page,dialog,close,"after-image")),"unstable-frame");
    openShot.evidence.contrast=openContrast.contrast;aux.push(...openContrast.aux);shots.push(openShot);
    const selectors=['button[data-testid="agent-turn-model"]','button[data-testid="open-task-preview"]','button[data-testid="open-hands-free"]','textarea[data-testid="agent-guidance"]','input[data-testid="agent-background"]','button[data-testid="agent-options-done"]','button[aria-label="Close"]'];
    const names=["model","preview","hands-free","guidance","background","done","close"],targets=[];
    for(const selector of selectors){const n=await single(page,selector,dialog);handles.push(n);targets.push(n);}
    const clearLocator=locator.getByRole("button",{name:"Clear guidance",exact:true});refuse(await clearLocator.count()===1,"popup-controls");
    const clear=await clearLocator.elementHandle();refuse(clear,"popup-controls");handles.push(clear);targets.push(clear);names.push("clear-guidance");
    const visited=new Map();let filled=false;
    await page.keyboard.press("Tab");
    for(let i=0;i<24&&visited.size!==names.length;i++){
      // Observe the committed native frame once after ordinary Tab and the
      // current body's bounded focus reveal. No re-attempt or test scrolling.
      await stableFrame(page);
      const index=await page.evaluate(({dialog,targets})=>dialog.contains(document.activeElement)?targets.indexOf(document.activeElement):-1,{dialog,targets});
      if(index>=0){
        const observation=await focusedControl(page,dialog,targets[index]);
        const exposed=observation?.proof;
        if(!exposed)reportPopupFocus(observation?.fault,names[index],i,filled,visited.has(names[index]));
        refuse(exposed,"popup-focus");
        if(!visited.has(names[index]))visited.set(names[index],exposed);
        if(names[index]==="guidance"&&!filled){
          await page.keyboard.insertText("Synthetic guidance.");
          refuse(await field.evaluate(n=>n.value==="Synthetic guidance.")&&await locator.getByText("19 / 2,000 characters · This turn only",{exact:true}).count()===1,"popup-fill");
          filled=true;await stableFrame(page);
          const scrolled=await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"scrolled");refuse(scrolled&&scrolled.focused&&(scrolled.scroll.body.top>opened.scroll.body.top||scrolled.scroll.dialog.top>opened.scroll.dialog.top),"popup-scroll");
          const scrollShot=await shot("scrolled",{...scrolled});refuse(same(scrolled,await popupEvidence(page,dialog,close,field,retainedTitle,owners,mode,"scrolled")),"unstable-frame");
          const scrollContrast=await captureSubstrate(page,dialog,close,field,retainedTitle,owners,mode,"scrolled",scrollShot.png,scrolled);
          scrollShot.evidence.contrast=scrollContrast.contrast;aux.push(...scrollContrast.aux);shots.push(scrollShot);
        }
      }
      if(visited.size!==names.length)await page.keyboard.press("Tab");
    }
    refuse(filled&&visited.size===names.length,"popup-controls");
    // Return to exact original Close through the real keyboard scroll/focus route.
    for(let i=0;i<16&&!await close.evaluate(n=>document.activeElement===n);i++)await page.keyboard.press("Tab");
    const closeAtEnd=await checkedDialogCloseObservation(page,dialog,close,"before-click");
    refuse(await close.evaluate(n=>document.activeElement===n)&&closeAtEnd,"dialog-close-geometry");
    const closeAction=mode==="normal"||mode==="contrast-more"?"pointer":"keyboard";
    if(closeAction==="pointer")await close.click({timeout:10000});else await page.keyboard.press("Enter");
    await locator.waitFor({state:"detached"});refuse(await dialog.evaluate(n=>!n.isConnected),"dialog-owner");
    await page.waitForFunction(n=>n.isConnected&&document.activeElement===n,options);
    refuse(await input.evaluate((n,d)=>n.isConnected&&document.querySelectorAll('textarea[data-testid="chat-input"]').length===1&&document.querySelector('textarea[data-testid="chat-input"]')===n&&n.value===d.value&&n.selectionStart===d.start&&n.selectionEnd===d.end,draft),"draft-return");
    refuse(same(loaded,await readPort(page)),"fixture-port");
    shots.push(await shot("closed"));
    await checkedClick(page,'button[aria-label="Close the writing agent"]');
    await page.getByTestId("chat-panel").waitFor({state:"detached"});
    await page.waitForFunction(count=>window.compactChatFixture?.snapshot().listenerCount===count,initial.listenerCount);
    const postClosePort=await readPort(page);
    refuse(same(postClosePort,{...loaded,listenerCount:initial.listenerCount}),"fixture-port");
    return {shots,aux,controls:[...visited].map(([name,proof])=>({name,...proof})),closeAtEnd,closeAction,ownerNegative:true,focusReturned:true,draftRetained:true,initialListeners:initial.listenerCount,postClosePort};
  }catch(error){
    if(error instanceof PopupPixelRefusal||(aa&&error instanceof PopupAaObservation)){
      refuse(failureDraft&&await input.evaluate((n,d)=>n.isConnected&&document.querySelectorAll('textarea[data-testid="chat-input"]').length===1&&
        document.querySelector('textarea[data-testid="chat-input"]')===n&&n.value===d.value&&n.selectionStart===d.start&&n.selectionEnd===d.end,failureDraft),"draft-return");
      refuse(same(loaded,await readPort(page)),"fixture-port");
      error.port=loaded;
    }
    throw error;
  }finally{for(const n of handles)await n?.dispose();}
}

async function capturePins(){
  const entries=JSON.parse(process.env.CAPTURE_PINS??"null");
  refuse(Array.isArray(entries)&&entries.length===49&&new Set(entries.map(x=>x[0])).size===49&&["packages/app/src/lib/compact-conversation-registry.ts","packages/app/src/lib/compact-conversation-intent.ts","packages/app/src/lib/compact-dedicated-pane-receipt.ts","packages/app/src/lib/compact-conversation-native-choice.ts","packages/ui/src/components/native-select.tsx"].every(path=>entries.some(pin=>pin[0]===path)),"source-admission");
  for(const entry of entries){
    refuse(Array.isArray(entry)&&entry.length===3&&/^(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+$/.test(entry[0])&&!entry[0].split("/").some(x=>x==="."||x==="..")&&/^[a-f0-9]{40}$/.test(entry[1])&&Number.isSafeInteger(entry[2])&&entry[2]>0&&entry[2]<=512*1024,"source-admission");
    const path=join(root,entry[0]);refuse(await realpath(path)===path,"tracked-source-path");const bytes=await readCaptureFile(path,await lstat(path,{bigint:true}),entry[2]);
    refuse(bytes.length===entry[2]&&git("rev-parse","HEAD:"+entry[0])===entry[1]&&createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex")===entry[1],"tracked-source-bytes");
  }
  return entries;
}
async function contextCase(browser,port,size,theme,commit,mode,aa=false,paired=false){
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
      if(devices&&typeof devices.getDisplayMedia==="function")Object.defineProperty(devices,"getDisplayMedia",{
        configurable:false,writable:false,value:()=>{mic++;return Promise.reject(new DOMException("Capture media unavailable","NotAllowedError"));}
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
    const cdp=await context.newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia",{media:"screen",features:[{name:"prefers-color-scheme",value:theme},{name:"prefers-reduced-transparency",value:mode==="reduced-transparency"?"reduce":"no-preference"},{name:"prefers-contrast",value:mode==="contrast-more"?"more":"no-preference"},{name:"forced-colors",value:mode==="forced-colors"?"active":"none"}]});
    context.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("download",d=>{unsafe=true;void d.cancel().catch(()=>{});});
    page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});
    page.on("pageerror",()=>{pageError=true;});
    page.setDefaultTimeout(8000);
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor();
    const media=await mediaReceipt(page,theme,mode);
    refuse(await verifyBuild(page,commit),"source-admission");
    await page.getByTestId("use-browser-storage").click();await page.getByTestId("library-view").waitFor();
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
    await page.evaluate(installCompactChatPort,{...fixture,fixture:CHAT_FIXTURE});
    const card=page.getByTestId("book-card").filter({has:page.getByRole("heading",{name:TITLE,exact:true})});
    refuse(await page.getByTestId("book-card").count()===1&&await card.count()===1,"fixture-source");
    await card.click();await page.getByTestId("workspace-view").waitFor({state:"visible"});
    await page.getByTestId("manuscript-text").waitFor({state:"visible"});
    await page.waitForFunction(body=>{const e=document.querySelector('[data-testid="manuscript-text"]');return e&&Reflect.get(e,"value")===body;},BODY);
    // Actual stable provisional narrow native navigation, not a forced route.
    await page.getByTestId("mobile-agent").waitFor({state:"visible"});
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    const editor=await single(page,'[data-testid="manuscript-text"]');
    let value,failurePair=null;
    try{
      const initial=await editor.evaluate(n=>({selectionStart:n.selectionStart,selectionEnd:n.selectionEnd,value:n.value}));
      safe();try{value=await runPopup(page,mode,aa,paired);}catch(error){if(!(aa?error instanceof PopupAaObservation:error instanceof PopupPixelRefusal)||!error.port)throw error;failurePair=error;}
      const unchanged=await editor.evaluate((n,initial)=>n.isConnected&&document.querySelectorAll('[data-testid="manuscript-text"]').length===1&&
        document.querySelector('[data-testid="manuscript-text"]')===n&&n.value===initial.value&&
        n.selectionStart===initial.selectionStart&&n.selectionEnd===initial.selectionEnd,initial);
      refuse(unchanged,"editor-owner");
    }finally{await editor.dispose();}
    const after=await readSyntheticBook(page,fixture);
    refuse(same(before,after)&&await voiceRefusal(page)&&await noConnections(page)&&
      await page.evaluate(()=>window.jmc251MicrophoneGuard?.()===0&&window.jmc264SpeechGuard?.()===0),"fixture-source");
    const final=await readPort(page);refuse(same(final,failurePair?failurePair.port:value.postClosePort),"fixture-port");
    if(failurePair){
      refuse(await verifyBuild(page,commit)&&same(media,await mediaReceipt(page,theme,mode)),"fixture-source");
      safe();failurePair.admitted=true;failurePair.media=media;throw failurePair;
    }
    safe();await page.reload();await page.getByTestId("library-view").waitFor();
    const cold=await readSyntheticBook(page,fixture);
    refuse(same(before,cold)&&await verifyBuild(page,commit)&&await genuineRefusal(page,fixture.bookId)&&
      await voiceRefusal(page)&&await noConnections(page)&&await page.evaluate(()=>window.jmc251MicrophoneGuard?.()===0&&window.jmc264SpeechGuard?.()===0&&!window.compactChatFixture),"cold-source");
    refuse(same(media,await mediaReceipt(page,theme,mode)),"media-preference");
    safe();result={...value,media,sourceUnchanged:true,coldUnchanged:true,originalRefusal:true,chapterHash:before.chapterHash,version:before.version};
  }catch(error){
    if(!(aa?error instanceof PopupAaObservation:error instanceof PopupPixelRefusal)||error.admitted!==true)throw error;
    result=error;
  }finally{await context.close();}
  safe();if(result instanceof PopupPixelRefusal||(aa&&result instanceof PopupAaObservation))throw result;return result;
}
async function main(){
  const paired=same(process.argv.slice(2),["--diagnose-paired-aa"]);
  const aa=paired||same(process.argv.slice(2),["--diagnose-unsuppressed-aa"]);
  refuse(aa||same(process.argv.slice(2),["--capture-only"]),"source-admission");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}"),clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean()&&process.env.GITHUB_SHA===commit&&
    process.env.EXPECTED_COMMIT===commit&&process.env.EXPECTED_TREE===tree&&process.env.GITHUB_REF==="refs/heads/main","source-admission");
  stage="build";const pins=await capturePins(),scripts=await scriptIdentity(),lockPath=join(root,"bun.lock"),lockInfo=await lstat(lockPath,{bigint:true}),
    lockSha256=sha256(await readCaptureFile(lockPath,lockInfo,512*1024)),build=await captureBuild();
  if(!aa){await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"output-admission");}
  const server=serveCapture(build.assets);await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],diagnostics=[],cases=[];let browser,browserVersion,total=0,failurePair=null,aaObservation=null;
  try{
    stage="launch";browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    if(aa){
      const size={width:480,height:280},theme="light",mode="reduced-transparency";
      cell=key(size,theme,mode);stage="popup";
      await contextCase(browser,server.address().port,size,theme,commit,mode,true,paired);
      throw new CaptureRefusal("unsuppressed-aa");
    }else for(const theme of THEMES)for(const size of MATRIX)for(const mode of MODES){
      cell=key(size,theme,mode);
      stage="popup";
      const {shots,aux,...result}=await contextCase(browser,server.address().port,size,theme,commit,mode);
      refuse(same(shots.map(x=>x.phase),PHASES),"capture-custody");
      cases.push({cell,size,theme,mode,...result});
      refuse(same(aux.map(x=>[x.phase,x.kind]),[["open","diagnostic-substrate"],["open","restored-original"],["scrolled","diagnostic-substrate"],["scrolled","restored-original"]]),"capture-custody");
        for(const {phase,png,evidence} of shots){
          const name=cell+"-"+phase+".png",digest=sha256(png),pixel=verifyPng(png,size,total);
          refuse(captures.length<FRAME_COUNT&&!captures.some(c=>c.name===name),"capture-distinct");
          total+=png.length;
          await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
          captures.push({name,cell,phase,size,theme,mode,bytes:png.length,sha256:digest,pixelsSha256:pixel,evidence});
        }
        for(const {phase,kind,png,evidence} of aux){
          const name=cell+"-"+phase+"-"+kind+".png",digest=sha256(png),pixel=verifyPng(png,size,total);
          refuse(diagnostics.length<FRAME_COUNT&&!diagnostics.some(c=>c.name===name),"capture-distinct");total+=png.length;
          await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
          diagnostics.push({name,cell,phase,kind,size,theme,mode,bytes:png.length,sha256:digest,pixelsSha256:pixel,evidence});
        }
    }
  }catch(error){
    if(aa&&error instanceof PopupAaObservation&&error.admitted===true)aaObservation=error;
    else{if(aa||!(error instanceof PopupPixelRefusal)||error.admitted!==true)throw error;failurePair=error;}
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  if(aa){
    refuse(aaObservation&&cell==="480x280-light-reduced-transparency"&&stage==="popup"&&
      (await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
      sha256(await readCaptureFile(lockPath,await lstat(lockPath,{bigint:true}),512*1024))===lockSha256&&same(await scriptIdentity(),scripts)&&same(await capturePins(),pins),"source-changed");
    const {category,modelWitness,counts}=aaObservation.witness;
    const labels=["rgb","alpha","both","model","outside","unknown"],total=counts.rgb+counts.alpha+counts.both;
    refuse(["exact-byte-equal","decoded-equal-byte-different","model-only-rgb-different","other-pixels-different","unlocalized-pixels-different"].includes(category)&&
      ["stable","unknown"].includes(modelWitness)&&labels.every(k=>Number.isSafeInteger(counts[k])&&counts[k]>=0&&counts[k]<=480*280)&&
      total<=480*280&&total===counts.model+counts.outside+counts.unknown&&
      (modelWitness==="stable"?counts.unknown===0:counts.model===0&&counts.outside===0),"capture-custody");
    if(paired){
      const observation=aaObservation.witness.paired,hiddenLabels=["hiddenOriginal","hiddenRestored","hiddenNeither","hiddenOnly"];
      refuse(observation&&["aa-unstable","aa-witness-unavailable","model-restoration-refused","strict-pair-equal"].includes(observation.outcome)&&
        Number.isSafeInteger(observation.changedPixels)&&observation.changedPixels>=0&&observation.changedPixels<=480*280,"capture-custody");
      const {outcome,changedPixels,hidden}=observation;
      refuse((outcome==="aa-unstable") === (category!=="exact-byte-equal")&&
        (outcome==="aa-witness-unavailable") === (category==="exact-byte-equal"&&modelWitness!=="stable")&&
        (outcome==="model-restoration-refused"?changedPixels>0:changedPixels===0&&hidden===null),"capture-custody");
      refuse(hidden===null||(outcome==="model-restoration-refused"&&Object.keys(hidden).length===hiddenLabels.length&&
        hiddenLabels.every(k=>Number.isSafeInteger(hidden[k])&&hidden[k]>=0&&hidden[k]<=480*280)&&
        hidden.hiddenOriginal+hidden.hiddenRestored+hidden.hiddenNeither===changedPixels),"capture-custody");
      console.log("[popup-paired-aa] "+category+" model-witness="+modelWitness+" "+labels.map(k=>k+"="+counts[k]).join(" ")+
        " paired="+outcome+" restoration-changed="+(outcome.startsWith("aa-")?"NOT_RUN":changedPixels)+
        " hidden="+(outcome.startsWith("aa-")?"NOT_RUN":outcome==="strict-pair-equal"?"not-applicable":hidden===null?"unavailable":hiddenLabels.map(k=>k+":"+hidden[k]).join(","))+
        " qualified=false cold=NOT_RUN remaining-controls=NOT_RUN");
    }else console.log("[popup-unsuppressed-aa] "+category+" model-witness="+modelWitness+" "+labels.map(k=>k+"="+counts[k]).join(" ")+" qualified=false cold=NOT_RUN remaining-controls=NOT_RUN");
    throw new CaptureRefusal("unsuppressed-aa"); // No path to original publication.
  }
  if(failurePair){
    refuse(cell==="480x280-light-reduced-transparency"&&stage==="popup"&&
      (await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
      sha256(await readCaptureFile(lockPath,await lstat(lockPath,{bigint:true}),512*1024))===lockSha256&&same(await scriptIdentity(),scripts)&&same(await capturePins(),pins),"source-changed");
    const size={width:480,height:280},pair=[],names=["original.png","restored.png"];
    await mkdir(FAILURE_OUTPUT,{mode:0o700});refuse(await realpath(FAILURE_OUTPUT)===FAILURE_OUTPUT,"output-admission");
    for(const [i,png] of [failurePair.original,failurePair.restored].entries()){
      const name=names[i],pixelsSha256=verifyPng(png,size,0),digest=sha256(png),file=join(FAILURE_OUTPUT,name);
      await writeFile(file,png,{flag:"wx",mode:0o600});
      const info=await lstat(file,{bigint:true}),bytes=await readCaptureFile(file,info,png.length);
      refuse(bytes.equals(png)&&verifyPng(bytes,size,0)===pixelsSha256,"capture-custody");
      pair.push({name,bytes:png.length,sha256:digest,pixelsSha256});
    }
    refuse(pair[0].sha256!==pair[1].sha256&&pair[0].pixelsSha256!==pair[1].pixelsSha256,"capture-custody");
    const failure={version:"popup-model-restoration-refusal-v1",commit,tree,pins,scripts,lockSha256,artifact:{digest:build.digest,files:build.files},browserVersion,
      fixtureDigest:sha256(JSON.stringify([CHAT_FIXTURE,BODY])),qualified:false,cell,phase:"open",reason:"restored-image-pixels",size,
      modelBox:failurePair.witness.modelBox,changedPixels:failurePair.witness.changedPixels,media:failurePair.media,port:failurePair.port,
      syntheticSourceUnchanged:true,editorUnchanged:true,draftUnchanged:true,portUnchanged:true,browserSafe:true,cold:"NOT_RUN",
      remainingControls:"NOT_RUN",pair};
    await publishManifest("diagnostic.json",failure,names,FAILURE_OUTPUT);
    throw failurePair; // Keep the original qualification step RED.
  }
  stage="custody";cell="none";const names=[...captures,...diagnostics].map(c=>c.name).sort();
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readCaptureFile(lockPath,await lstat(lockPath,{bigint:true}),512*1024))===lockSha256&&same(await scriptIdentity(),scripts)&&same(await capturePins(),pins),"source-changed");
  refuse(cases.length===16&&captures.length===FRAME_COUNT&&diagnostics.length===FRAME_COUNT&&same((await readdir(OUTPUT)).sort(),names),"capture-custody");
  for(const c of [...captures,...diagnostics]){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    const bytes=await readCaptureFile(file,info,c.bytes);refuse(sha256(bytes)===c.sha256&&verifyPng(bytes,c.size,0)===c.pixelsSha256,"capture-custody");}
  const manifest={version:"popup-material-browser-v4",commit,tree,pins,scripts,lockSha256,artifact:{digest:build.digest,files:build.files},browserVersion,
    fixtureDigest:sha256(JSON.stringify([CHAT_FIXTURE,BODY])),cases,captures,diagnostics,qualified:true,
    notRun:["Native/macOS/iOS","Live voice/provider/model","IME device","Whole-popup contrast beyond sampled title and guidance","Controlled prior-build comparison"]};
  stage="publication";await publishManifest("receipt.json",manifest,names);
  console.log("[popup] qualified 16 contexts, 64 original phases plus 32 separate substrate diagnostics and 32 restored-original occurrences");
}
main().catch(error=>{
  const stages=new Set(["admission","build","launch","popup","custody","publication"]);
  const cells=new Set(["none",...THEMES.flatMap(theme=>MATRIX.flatMap(size=>MODES.map(mode=>key(size,theme,mode))))]);
  const reasons=new Set(["source-admission","output-admission","source-changed","original-refusal","fixture-source","browser-unsafe","fixture-port",
    "cold-source","editor-owner","unique-owner","action-target","action-click","chat-geometry","chat-palette-canvas","chat-palette-roles","chat-palette-controls","chat-palette-pointer","chat-palette-transition-settle","chat-composer-proportion","chat-palette-pixels","unstable-frame","plan-target","draft-keyboard",
    "draft-selection","dialog-owner","dialog-close-geometry","draft-return","terminal-composer","capture-custody","capture-distinct","invalid-png","unexpected-png-chunk",
    "invalid-png-end","incomplete-png-chunks","invalid-png-decode","tracked-script-path","tracked-source-path","tracked-source-bytes",
    "popup-open","popup-contrast","popup-substrate","popup-owner-negative","popup-focus","popup-fill","popup-scroll","popup-controls","media-preference","unsuppressed-aa","unexpected-manifest-name","manifest-temp-path","manifest-temp-bytes","unexpected-output-before-publication","unexpected-output-after-publication"]);
  const reason=error instanceof CaptureRefusal&&reasons.has(error.message)?error.message:"unknown";
  console.error("[popup-abort] "+(cells.has(cell)?cell:"none")+" "+(stages.has(stage)?stage:"admission")+" "+reason);
  process.exitCode=1;
});
