#!/usr/bin/env node
/** Actual browser-only compact chat visual custody. Synthetic local port, no inference. */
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
const SCRIPT="scripts/jmc541-compact-chat-capture.mjs";
const SOURCE_PATHS=[SCRIPT,"scripts/fixtures/compact-chat-port.mjs","scripts/jmc542-dialog-close-proof.mjs","scripts/jmc541-compact-chat-verify.mjs"];
const dist=resolve(root,"apps","web","dist"),OUTPUT=resolve(root,"jmc541-compact-chat-output");
const TITLE=CHAT_FIXTURE.title,CHAPTER=CHAT_FIXTURE.chapter;
const BODY="The ferry crossed.\nThe lantern burned.\n"+Array.from({length:22},(_,i)=>"Synthetic passage "+(i+3)+". The quiet harbor waited.").join("\n")+"\n";
const BROWSER_REFUSAL="The writing agent is not available in the browser build yet. Use the desktop app.";
const VOICE_REFUSAL="Voice provider preferences are available in the desktop app only.";
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
const same=isDeepStrictEqual;
const MATRIX=[{width:480,height:280},{width:568,height:260}],THEMES=["light","dark"];
const key=(size,theme)=>size.width+"x"+size.height+"-"+theme;
const CHAT_ONLY=process.env.CAPTURE_SCOPE==="chat-only";
const PHASES=CHAT_ONLY?["empty-refusal","populated","draft","active-stop"]:["empty-refusal","populated","draft","dialog-close","active-stop"];
const FRAME_COUNT=4*PHASES.length;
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

async function publishManifest(name, manifest, names) {
  refuse(name === "receipt.json" || name === "diagnostic.json", "unexpected-manifest-name");
  const staging = await mkdtemp(join(root,".jmc541-manifest-"));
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
async function measureChat(page,size,theme,phase,paletteRequired=false){
  return page.evaluate(({size,theme,phase,refusal,fixture,paletteRequired})=>{
    const unique=(root,sel)=>{const n=root.querySelectorAll(sel);return n.length===1?n[0]:null;};
    const pane=unique(document,'[data-testid="chat-panel"]');
    const vv=window.visualViewport;
    if(!(pane instanceof HTMLElement)||!pane.isConnected||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||
      innerWidth!==size.width||innerHeight!==size.height||vv.width!==size.width||vv.height!==size.height||
      document.documentElement.dataset.theme!==theme||!pane.classList.contains("chat-sheet"))return null;
    const header=unique(pane,":scope > header"),viewport=unique(pane,'[data-slot="message-scroller-viewport"]'),
      content=unique(pane,".chat-sheet-transcript-content"),composer=unique(pane,".chat-sheet-composer"),
      group=unique(pane,".chat-sheet-input-group"),input=unique(pane,'textarea[data-testid="chat-input"]'),
      tools=unique(pane,".chat-sheet-input-tools");
    if(!header||!viewport||!content||!composer||!group||!(input instanceof HTMLTextAreaElement)||!tools||
      !viewport.contains(content)||!composer.contains(group)||!group.contains(input)||!group.contains(tools)||
      pane.querySelectorAll("textarea").length!==1||getComputedStyle(pane).position!=="fixed"||
      getComputedStyle(viewport).overflowY!=="auto"||pane.scrollHeight>pane.clientHeight+1)return null;
    const box=n=>{
      if(!(n instanceof HTMLElement)||!n.isConnected||!n.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))return null;
      const r=n.getBoundingClientRect();
      if(![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0)return null;
      return {x:r.x,y:r.y,width:r.width,height:r.height};
    };
    const inside=(a,b)=>a&&b&&a.x>=b.x-.01&&a.y>=b.y-.01&&a.x+a.width<=b.x+b.width+.01&&a.y+a.height<=b.y+b.height+.01;
    const overlap=(a,b)=>a.x<b.x+b.width-.01&&b.x<a.x+a.width-.01&&a.y<b.y+b.height-.01&&b.y<a.y+a.height-.01;
    const paneBox=box(pane),headerBox=box(header),viewBox=box(viewport),composerBox=box(composer),groupBox=box(group),inputBox=box(input),toolsBox=box(tools);
    if(!paneBox||!inside(paneBox,{x:0,y:0,width:size.width,height:size.height})||
      ![headerBox,viewBox,composerBox].every(n=>inside(n,paneBox))||
      !inside(groupBox,composerBox)||!inside(inputBox,groupBox)||!inside(toolsBox,groupBox)||
      overlap(headerBox,viewBox)||overlap(viewBox,composerBox)||overlap(inputBox,toolsBox)||
      viewport.clientHeight<100||inputBox.height<44||inputBox.height>66.01||inputBox.width<80||
      (phase!=="draft"&&input.value===""&&inputBox.height>44.01))return null;
    const clips=new Set(["auto","scroll","hidden","clip","overlay"]);
    const target=(node,owner)=>{
      const b=box(node);
      if(!b||!inside(b,owner)||b.width<44||b.height<44||
        node.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],fieldset[disabled]'))return null;
      for(let n=node;n;n=n.parentElement){
        const s=getComputedStyle(n),opacity=Number(s.opacity);
        if(!Number.isFinite(opacity)||opacity<=0||s.display==="none"||["hidden","collapse"].includes(s.visibility)||
          [s.clipPath,s.maskImage,s.scale,s.rotate,s.translate,s.transform].some(v=>v&&v!=="none"))return null;
        const ox=s.overflowX,oy=s.overflowY;
        if(![ox,oy].every(v=>v==="visible"||clips.has(v)))return null;
        if(n===node)continue;
        const r=n.getBoundingClientRect(),x=r.left+n.clientLeft,y=r.top+n.clientTop;
        if(clips.has(ox)&&(n.clientWidth<=0||b.x<x-.01||b.x+b.width>x+n.clientWidth+.01))return null;
        if(clips.has(oy)&&(n.clientHeight<=0||b.y<y-.01||b.y+b.height>y+n.clientHeight+.01))return null;
      }
      const disabled=node.matches(":disabled");
      if(!disabled){
        if(node.tabIndex<0)return null;
        const cx=b.x+b.width/2,cy=b.y+b.height/2;
        if(![[cx,cy],[b.x+2,cy],[b.x+b.width-2,cy],[cx,b.y+2],[cx,b.y+b.height-2]].every(([x,y])=>node.contains(document.elementFromPoint(x,y))))return null;
      }
      return {...b,disabled,hit:!disabled};
    };
    const specs={newThread:["[data-testid=agent-new-thread]",headerBox],history:["[data-testid=agent-history]",headerBox],
      close:['button[aria-label="Close the writing agent"]',headerBox],mode:["[data-testid=agent-mode]",toolsBox],
      options:["[data-testid=agent-turn-options]",toolsBox],submit:[phase==="active-stop"?"[data-testid=chat-stop]":"[data-testid=chat-send]",toolsBox]};
    const controls={};
    for(const [name,[sel,owner]] of Object.entries(specs)){
      const n=unique(pane,sel),measured=target(n,owner);if(!measured)return null;controls[name]=measured;
    }
    const vals=Object.values(controls);
    if(vals.some((a,i)=>vals.slice(i+1).some(b=>overlap(a,b))))return null;
    if(phase==="active-stop"?controls.submit.disabled||!controls.mode.disabled:controls.mode.disabled)return null;
    if(phase==="draft"&&controls.submit.disabled)return null;
    if((phase==="empty-refusal"||phase==="populated")&&!controls.submit.disabled)return null;
    const nativeInput=target(input,inputBox);
    if(!nativeInput||nativeInput.disabled||!nativeInput.hit)return null;
    const inputTarget={...nativeInput,native:"textarea",clip:true};
    const status=unique(pane,'[data-testid="agent-browser-unavailable"]');
    if(phase==="empty-refusal"){
      if(!status||status.getAttribute("role")!=="status"||status.textContent.trim()!==refusal||!inside(box(status),paneBox)||
        overlap(box(status),viewBox)||overlap(box(status),composerBox))return null;
    }else if(status)return null;
    const items=[...content.querySelectorAll('[data-slot="message-scroller-item"]')];
    const expected=phase==="empty-refusal"?[]:fixture.messages.map(m=>m.parts[0].text);
    if(phase==="active-stop")expected.push(fixture.prompt,fixture.answer);
    if(items.length!==expected.length||items.some((n,i)=>!n.textContent.includes(expected[i])))return null;
    if(phase!=="empty-refusal"&&viewport.scrollHeight<=viewport.clientHeight+20)return null;
    if(pane.querySelector('[data-testid="app-notice"]')||pane.querySelector('[data-testid="agent-guidance"]')||
       pane.querySelector('[data-testid="agent-background"]'))return null;
    if(phase==="draft"?input.value!==fixture.prompt:input.value!=="")return null;
    const geometry={pane:paneBox,header:headerBox,transcript:viewBox,composer:composerBox,group:groupBox,input:inputBox,tools:toolsBox,
      controls,inputTarget,warning:status?box(status):null,messages:items.length,scroll:{client:viewport.clientHeight,total:viewport.scrollHeight,top:viewport.scrollTop},
      draft:phase==="draft",selection:{start:input.selectionStart,end:input.selectionEnd},sameRow:Math.abs(inputBox.y+inputBox.height-(toolsBox.y+toolsBox.height))<=2};
    if(!paletteRequired)return geometry;
    // Palette evidence is closed to the exact existing Studio neutral tokens.
    // No text, arbitrary computed CSS, or private identifiers leave this synthetic renderer.
    const colors=theme==="light"?{canvas:"ffffff",body:"1d1d1f",author:"e8e8ed",muted:"5e5e63",disabled:"ececf0"}:
      {canvas:"1c1c1e",body:"f5f5f7",author:"2c2c2e",muted:"98989d",disabled:"1c1c1e"};
    const color=value=>{
      const m=/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(value);
      return m&&m.slice(1).every(x=>Number(x)<=255)?m.slice(1).map(x=>Number(x).toString(16).padStart(2,"0")).join(""):null;
    };
    // Preserve the existing paint checks and order; classify only the first refused field.
    // Computed CSS stays in the page. Only a closed token category may enter a refusal log.
    const colorKind=value=>{
      if(value===null)return "non-rgb";
      const token=Object.entries(colors).find(([,hex])=>hex===value);
      return token?token[0]:value===(theme==="light"?"0071e3":"0a84ff")?"primary":
        value===(theme==="light"?"ffffff":"070b1c")?"primary-foreground":value==="6e6e73"?"root-muted":"other-rgb";
    };
    const paintMismatch=(node,background,foreground)=>{
      const s=getComputedStyle(node);
      const bg=color(s.backgroundColor);
      if(bg!==background)return {field:"background",observed:colorKind(bg)};
      const fg=color(s.color);
      if(fg!==foreground)return {field:"foreground",observed:colorKind(fg)};
      const image=s.backgroundImage;
      if(image!=="none")return {field:"background-image",observed:image.startsWith("linear-gradient(")?"gradient":"other"};
      const opacity=s.opacity;
      if(opacity!=="1")return {field:"opacity",observed:opacity==="0"?"zero":Number.isFinite(Number(opacity))&&Number(opacity)>0&&Number(opacity)<1?"fractional":"other"};
      if(s.filter!=="none")return {field:"filter",observed:"other"};
      if(s.backdropFilter!=="none")return {field:"backdrop-filter",observed:"other"};
      return null;
    };
    const paint=(node,background,foreground)=>paintMismatch(node,background,foreground)===null;
    // On an already-refused control only, observe current hover/focus and bounded transition
    // identity. This never re-evaluates the paint predicate or admits a different frame.
    const controlRefusal=(node,owner,field,observed)=>{
      let hover=false,focus=false,transition="unknown";
      if(node){
        try{
          hover=node.matches(":hover");focus=node.matches(":focus-visible");
          const a=node.getAnimations();
          if(a.length<=16&&typeof CSSTransition==="function"){
            const properties=a.filter(x=>x instanceof CSSTransition&&(x.pending===true||x.playState==="running")).map(x=>x.transitionProperty);
            const bg=properties.includes("background-color"),fg=properties.includes("color");
            transition=bg&&fg?"both":bg?"background":fg?"foreground":properties.length?"other":"none";
          }
        }catch{/* Refusal remains sticky, diagnostic unknown. */}
      }
      return {...geometry,paletteFailure:"chat-palette-controls",paletteControlDiagnostic:{owner,field,observed,hover,focus,transition}};
    };
    const clearSurface=node=>{
      const s=getComputedStyle(node);
      return (s.backgroundColor==="rgba(0, 0, 0, 0)"||color(s.backgroundColor)===colors.canvas)&&
        s.backgroundImage==="none"&&s.opacity==="1"&&s.filter==="none"&&s.backdropFilter==="none";
    };
    if(!paint(pane,colors.canvas,colors.body)||pane.classList.contains("glass")||
       ![header,viewport,composer].every(clearSurface)||!paint(group,colors.canvas,colors.body))return {...geometry,paletteFailure:"chat-palette-canvas"};
    const points=[];
    for(const [name,node,b] of [["header",header,headerBox],["transcript",viewport,viewBox],["composer",composer,composerBox]]){
      for(const y of [Math.floor(b.y+3),Math.floor(b.y+b.height/2),Math.floor(b.y+b.height-4)]){
        const x=Math.floor(b.x+2),hit=document.elementFromPoint(x+.5,y+.5);
        if(!hit||!node.contains(hit)||!inside({x,y,width:1,height:1},b))return {...geometry,paletteFailure:"chat-palette-canvas"};
        points.push({owner:name,x,y});
      }
    }
    const rangeRows=(textNode,contentNode,exactMultilinePrompt=false)=>{
      const range=document.createRange();range.selectNodeContents(textNode);
      const rects=r=>[...r.getClientRects()].map(n=>({x:n.x,y:n.y,width:n.width,height:n.height}));
      let rows=rects(range),separator=null,promptSplit=null;
      // A preserved LF has no foreground ink. Admit it only if the actual
      // native Range proves the exact submitted synthetic prompt's separator
      // separately and every other rectangle is exactly the two text runs.
      // Never generically discard zero-width or unknown rectangles.
      if(exactMultilinePrompt){
        const child=textNode.firstChild,value=fixture.prompt,lf=value.indexOf("\n");
        const complete=child instanceof Text&&textNode.childNodes.length===1&&textNode.textContent===value&&
          textNode instanceof HTMLParagraphElement&&getComputedStyle(textNode).whiteSpace==="pre-wrap"&&
          lf>0&&lf<value.length-1&&lf===value.lastIndexOf("\n")&&!value.includes("\r");
        if(!complete||rows.length>8)return {rows:null,failure:{field:"range-dimension",where:"text",observed:"none"}};
        const part=(start,end)=>{
          const exact=document.createRange();exact.setStart(child,start);exact.setEnd(child,end);
          return rects(exact);
        };
        const first=part(0,lf),delimiter=part(lf,lf+1),second=part(lf+1,value.length);
        const finite=r=>[r.x,r.y,r.width,r.height].every(Number.isFinite);
        const positive=r=>finite(r)&&r.width>0&&r.height>0;
        const last=first.at(-1),next=second[0],lfRect=delimiter[0];
        if(!last||!next||delimiter.length!==1||!finite(lfRect)||lfRect.width!==0||lfRect.height<=0||
          ![...first,...second].every(positive)||lfRect.x!==last.x+last.width||lfRect.y!==last.y||
          lfRect.height!==last.height||next.y<=lfRect.y||
          JSON.stringify(rows)!==JSON.stringify([...first,lfRect,...second]))
          return {rows:null,failure:{field:"range-dimension",where:"text",observed:"none"}};
        separator=lfRect;rows=[...first,...second];
        promptSplit={ordinal:fixture.messages.length,firstRows:first.length};
      }
      if(rows.length===0||rows.length>8)return {rows:null,failure:{field:"range-count",where:"text",observed:rows.length===0?"empty":"oversize"}};
      let failure=null;
      const reject=(field,where,observed="none")=>{failure={field,where,observed};return false;};
      const where=node=>node===textNode?"text":node===contentNode?"bubble":node===viewport?"viewport":node===pane?"pane":"other";
      const visible=(separator?[...rows,separator]:rows).every(r=>{
        if(!(r.height>0&&(r===separator?r.width===0:r.width>0)))return reject("range-dimension","text");
        for(let node=textNode;node;node=node.parentElement){
          const s=getComputedStyle(node),opacity=Number(s.opacity);
          if(!Number.isFinite(opacity)||opacity!==1)return reject("ancestor-opacity",where(node));
          if(s.display==="none")return reject("ancestor-display",where(node));
          if(s.visibility!=="visible")return reject("ancestor-visibility",where(node));
          if([s.clipPath,s.maskImage,s.scale,s.rotate,s.translate,s.transform].some(v=>v&&v!=="none"))return reject("ancestor-transform",where(node));
          if(s.filter!=="none")return reject("ancestor-filter",where(node));
          if(s.backdropFilter!=="none")return reject("ancestor-backdrop",where(node));
          if(!["visible","hidden","auto","scroll","clip","overlay"].includes(s.overflowX))return reject("ancestor-overflow-x",where(node));
          if(!["visible","hidden","auto","scroll","clip","overlay"].includes(s.overflowY))return reject("ancestor-overflow-y",where(node));
          const b=node.getBoundingClientRect(),left=b.x+node.clientLeft,top=b.y+node.clientTop;
          if(s.overflowX!=="visible"&&(r.x<left||r.x+r.width>left+node.clientWidth))return reject("ancestor-clip-x",where(node));
          if(s.overflowY!=="visible"&&(r.y<top||r.y+r.height>top+node.clientHeight))return reject("ancestor-clip-y",where(node));
          if(node===pane)break;
        }
        if(!inside(r,viewBox))return reject("range-viewport","viewport");
        if(!inside(r,box(contentNode)))return reject("range-bubble","bubble");
        // The positively identified LF still has the same owner and clipping
        // checks, but has no glyph or nonzero area to sample for hit/ink.
        if(r===separator)return true;
        return [r.x+r.width*.25,r.x+r.width*.5,r.x+r.width*.75].every(x=>{
          const hit=document.elementFromPoint(x,r.y+r.height/2);
          if(textNode.contains(hit))return true;
          const occluder=!hit?"none":hit.closest('[data-slot="message-scroller-button"]')?"scroll-end":
            contentNode.contains(hit)?"same-bubble":viewport.contains(hit)?"other-message":pane.contains(hit)?"other-pane":"outside-pane";
          return reject("range-hit","text",occluder);
        });
      });
      return visible?{rows,failure:null,promptSplit}:{rows:null,failure};
    };
    const roles=[],roleFailures=[];
    // Store only finite synthetic ordinal and first failed gate for each expected role.
    // Existing candidate search and positive role qualification remain unchanged.
    if(phase!=="empty-refusal")for(const kind of ["author","agent"]){
      const bg=kind==="author"?colors.author:colors.canvas;
      for(let index=items.length-1;index>=0;index--){
        const expectedRole=index<fixture.messages.length?fixture.messages[index].role:index===fixture.messages.length?"user":"assistant";
        const expectedKind=expectedRole==="user"?"author":"agent";
        if(phase==="active-stop"&&kind==="author"&&index!==fixture.messages.length)continue;
        const item=items[index],bubble=unique(item,`[data-slot="bubble"][data-variant="${kind}"]`);
        const skip=(field,observed="none",where="role",part="none")=>{
          if(kind===expectedKind&&roleFailures.length<28)roleFailures.push({kind,index,field,observed,where,part});
        };
        if(!bubble){skip("bubble-owner");continue;}
        if(bubble.getAttribute("data-align")!==(kind==="author"?"end":"start")){skip("bubble-alignment");continue;}
        const bc=unique(bubble,':scope > [data-slot="bubble-content"]'),mode=bc&&unique(bc,':scope > [data-testid="agent-message-mode"]');
        const bodyNode=bc&&[...bc.querySelectorAll(":scope > p")].find(n=>n!==mode&&n.textContent===expected[index]);
        if(!bc){skip("content-owner");continue;}
        if(!mode){skip("mode-owner");continue;}
        if(!bodyNode){skip("body-owner");continue;}
        if(mode.textContent!=="Discuss"){skip("mode-value");continue;}
        const mismatch=paintMismatch(bc,bg,colors.body);
        if(mismatch){skip("paint-"+mismatch.field,mismatch.observed);continue;}
        const modeColor=color(getComputedStyle(mode).color);
        if(modeColor!==colors.muted){skip("mode-foreground",colorKind(modeColor));continue;}
        const bodyColor=color(getComputedStyle(bodyNode).color);
        if(bodyColor!==colors.body){skip("body-foreground",colorKind(bodyColor));continue;}
        const exactMultilinePrompt=phase==="active-stop"&&kind==="author"&&index===fixture.messages.length&&
          expected[index]===fixture.prompt&&bodyNode.textContent===fixture.prompt;
        const modeRange=rangeRows(mode,bc),bodyRange=rangeRows(bodyNode,bc,exactMultilinePrompt),bubbleBox=box(bc);
        if(!modeRange.rows||!bodyRange.rows||!bubbleBox){
          const part=!modeRange.rows?"mode":!bodyRange.rows?"body":"none",failure=part==="mode"?modeRange.failure:part==="body"?bodyRange.failure:null;
          if(failure)skip(failure.field,failure.observed,failure.where,part);
          else skip("bubble-box");
          continue;
        }
        roles.push({kind,bubble:bubbleBox,background:bg,mode:{foreground:colors.muted,rows:modeRange.rows},
          body:{foreground:colors.body,rows:bodyRange.rows,...(bodyRange.promptSplit?{promptSplit:bodyRange.promptSplit}:{})}});
        break;
      }
    }
    // The existing active-stop frame exposes both complete current messages. Never
    // infer a clipped agent label from another row or from a computed token alone.
    const roleRefusal=()=>{
      const required=phase==="active-stop"?["author","agent"]:["author"];
      const missing=required.filter(kind=>!roles.some(r=>r.kind===kind));
      return {...geometry,paletteFailure:"chat-palette-roles",paletteRoleDiagnostic:{missing,
        observations:roleFailures.filter(r=>missing.includes(r.kind))}};
    };
    if(phase==="active-stop"&&roles.map(r=>r.kind).join(",")!=="author,agent")return roleRefusal();
    if((phase==="populated"||phase==="draft")&&!roles.some(r=>r.kind==="author"))return roleRefusal();
    const submit=unique(pane,specs.submit[0]),submitBg=phase==="draft"?colors.body:phase==="active-stop"?colors.author:colors.disabled,
      submitFg=phase==="draft"?colors.canvas:phase==="active-stop"?colors.body:colors.muted;
    if(!submit)return controlRefusal(null,"submit","owner","missing");
    const submitMismatch=paintMismatch(submit,submitBg,submitFg);
    if(submitMismatch)return controlRefusal(submit,"submit",submitMismatch.field,submitMismatch.observed);
    const inputFg=phase==="draft"?getComputedStyle(input).color:getComputedStyle(input,"::placeholder").color;
    const actualInputColor=color(inputFg);
    if(actualInputColor!==(phase==="draft"?colors.body:colors.muted))
      return controlRefusal(input,"input",phase==="draft"?"body-foreground":"placeholder-foreground",colorKind(actualInputColor));
    // Native 44px actions keep their touch area; only the optical glyph and
    // redundant compact Send label change. Stop retains a real visible word.
    const option=unique(pane,specs.options[0]),modeNode=unique(pane,specs.mode[0]);
    if([input,...Object.values(specs).map(([selector])=>unique(pane,selector))].some(n=>!n||n.matches(":hover")))
      return {...geometry,paletteFailure:"chat-palette-pointer"};
    const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const glyph=(node,centered)=>{
      const svgs=node?.querySelectorAll("svg");
      if(!svgs||svgs.length!==1)return null;
      const svg=svgs[0],g=rect(svg),b=box(node),style=getComputedStyle(svg);
      if(!b||g.width!==18||g.height!==18||!inside(g,b)||svg.getAttribute("aria-hidden")!=="true"||
        style.display==="none"||style.visibility!=="visible"||style.opacity!=="1"||
        !(node.disabled?group:node).contains(document.elementFromPoint(g.x+9,g.y+9))||
        Math.abs(g.y+9-b.y-b.height/2)>.5||centered&&Math.abs(g.x+9-b.x-b.width/2)>.5)return null;
      return g;
    };
    const optionGlyph=glyph(option,true),submitGlyph=glyph(submit,phase!=="active-stop");
    const label=unique(submit,":scope > span"),stop=phase==="active-stop";
    let stopLabel=null;
    if(stop){
      if(!label||label.textContent!=="Stop"||!label.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))return {...geometry,paletteFailure:"chat-composer-proportion"};
      const range=document.createRange();range.selectNodeContents(label);
      const rows=[...range.getClientRects()].map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}));
      if(rows.length!==1||!inside(rows[0],box(submit))||!submit.contains(document.elementFromPoint(rows[0].x+rows[0].width/2,rows[0].y+rows[0].height/2)))return {...geometry,paletteFailure:"chat-composer-proportion"};
      stopLabel=rows[0];
    }else if(!label||label.textContent!=="Send"||getComputedStyle(label).display!=="none"||
      label.getClientRects().length!==0||submit.getAttribute("aria-label")!=="Send"||submit.getAttribute("title")!=="Send message"||
      controls.submit.width!==44||controls.submit.height!==44)return {...geometry,paletteFailure:"chat-composer-proportion"};
    const modeBox=box(modeNode),modeStyle=modeNode&&getComputedStyle(modeNode);
    if(!optionGlyph||!submitGlyph||!paint(option,colors.author,colors.body)||
      !(modeNode instanceof HTMLSelectElement)||modeNode.value!=="discuss"||modeNode.selectedOptions.length!==1||
      modeNode.selectedOptions[0].textContent!=="Discuss"||!modeBox||color(modeStyle.color)!==colors.body||
      color(modeStyle.backgroundColor)!==colors.canvas||modeStyle.opacity!=="1"||
      inputBox.width<(size.width===480?(stop?243:274):(stop?331:362))||
      composerBox.height>(phase==="draft"?63:55)+.01||
      (phase!=="empty-refusal"&&viewBox.height<(size.height-45-(phase==="draft"?63:55))-.01))return {...geometry,paletteFailure:"chat-composer-proportion"};
    const palette={canvas:colors.canvas,foreground:colors.body,points,roles,resting:true,
      submit:{background:submitBg,foreground:submitFg},input:{background:colors.canvas,foreground:phase==="draft"?colors.body:colors.muted},
      composer:{optionGlyph,submitGlyph,stopLabel,compactSend:!stop,mode:{foreground:colors.body,background:colors.canvas,selected:"discuss"}}};
    return {...geometry,palette};
  },{size,theme,phase,refusal:BROWSER_REFUSAL,fixture:CHAT_FIXTURE,paletteRequired});
}

function verifyPalettePixels(png,evidence){
  const image=PNG.sync.read(png,{checkCRC:true}),palette=evidence.palette;
  const pixel=(x,y)=>{const i=(y*image.width+x)*4;return image.data[i+3]===255?image.data.subarray(i,i+3).toString("hex"):null;};
  const luminosity=hex=>[0,2,4].map(i=>Number.parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
    .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(luminosity(a),luminosity(b))+.05)/(Math.min(luminosity(a),luminosity(b))+.05);
  const scan=(rows,fg,bg,minimum)=>{
    if(contrast(fg,bg)<4.5)return false;
    let foreground=0,background=0;
    for(const r of rows)for(let y=Math.ceil(r.y);y+1<=r.y+r.height;y++)for(let x=Math.ceil(r.x);x+1<=r.x+r.width;x++){
      if(x<0||x>=image.width||y<0||y>=image.height)return false;
      const p=pixel(x,y);if(p===fg)foreground++;if(p===bg)background++;
    }
    return foreground>=minimum&&background>=16;
  };
  return palette.points.every(p=>pixel(p.x,p.y)===palette.canvas)&&
    palette.roles.every(r=>scan(r.mode.rows,r.mode.foreground,r.background,3)&&scan(r.body.rows,r.body.foreground,r.background,6)&&
      (!r.body.promptSplit||(scan(r.body.rows.slice(0,r.body.promptSplit.firstRows),r.body.foreground,r.background,6)&&
        scan(r.body.rows.slice(r.body.promptSplit.firstRows),r.body.foreground,r.background,6))))&&
    scan([evidence.input],palette.input.foreground,palette.input.background,6)&&
    scan([evidence.controls.submit],palette.submit.foreground,palette.submit.background,6)&&
    scan([palette.composer.optionGlyph],palette.foreground,palette.canvas==="ffffff"?"e8e8ed":"2c2c2e",3)&&
    scan([palette.composer.submitGlyph],palette.submit.foreground,palette.submit.background,3)&&
    (!palette.composer.stopLabel||scan([palette.composer.stopLabel],palette.submit.foreground,palette.submit.background,3))&&
    scan([evidence.controls.mode],palette.composer.mode.foreground,palette.composer.mode.background,3);
}

function rejectPaletteObservation(value,phase,observation,prior=null){
  if(value?.paletteFailure==="chat-palette-controls"){
    const d=value.paletteControlDiagnostic;
    const phases=["empty-refusal","populated","draft","active-stop"],observations=["before-image","after-image"];
    const owners=["submit","input"],fields=["owner","background","foreground","background-image","opacity","filter","backdrop-filter","body-foreground","placeholder-foreground"];
    const observed=["missing","canvas","body","author","muted","disabled","primary","primary-foreground","root-muted","other-rgb","non-rgb","gradient","other","zero","fractional"];
    const transitions=["none","background","foreground","both","other","unknown"];
    const valid=d&&owners.includes(d.owner)&&fields.includes(d.field)&&observed.includes(d.observed)&&
      typeof d.hover==="boolean"&&typeof d.focus==="boolean"&&transitions.includes(d.transition);
    const tag=[phases.includes(phase)?phase:"unknown",observations.includes(observation)?observation:"unknown"];
    console.error("[compact-chat-control-refusal]",...tag,...(valid?[d.owner,d.field,d.observed,d.hover?"hover":"no-hover",d.focus?"focus":"no-focus",d.transition]:["unknown"]));
  }
  if(value?.paletteFailure==="chat-palette-roles"){
    const d=value.paletteRoleDiagnostic,phases=["populated","draft","active-stop"],observations=["before-image","after-image"];
    const kinds=["author","agent"],parts=["none","mode","body"],where=["role","text","bubble","viewport","pane","other"];
    const fields=["bubble-owner","bubble-alignment","content-owner","mode-owner","body-owner","mode-value","mode-foreground","body-foreground","bubble-box",
      ...["background","foreground","background-image","opacity","filter","backdrop-filter"].map(v=>"paint-"+v),
      "range-count","range-dimension","ancestor-opacity","ancestor-display","ancestor-visibility","ancestor-transform","ancestor-filter","ancestor-backdrop",
      "ancestor-overflow-x","ancestor-overflow-y","ancestor-clip-x","ancestor-clip-y","range-viewport","range-bubble","range-hit"];
    const seen=["none","empty","oversize","canvas","body","author","muted","disabled","primary","primary-foreground","root-muted","other-rgb","non-rgb",
      "gradient","other","zero","fractional","scroll-end","same-bubble","other-message","other-pane","outside-pane"];
    const valid=d&&Array.isArray(d.missing)&&d.missing.length>=1&&d.missing.length<=2&&
      d.missing.every(k=>kinds.includes(k))&&new Set(d.missing).size===d.missing.length&&
      Array.isArray(d.observations)&&d.observations.length<=14&&d.observations.every(x=>x&&d.missing.includes(x.kind)&&
        Number.isInteger(x.index)&&x.index>=0&&x.index<14&&fields.includes(x.field)&&seen.includes(x.observed)&&where.includes(x.where)&&parts.includes(x.part));
    const tag=[phases.includes(phase)?phase:"unknown",observations.includes(observation)?observation:"unknown"];
    const s=value.scroll,scroll=s&&[s.total,s.top,s.client].every(Number.isFinite)?
      s.total-s.top-s.client<=8?"tail":"older":"unknown";
    const scrollStable=prior?.scroll&&s?same(prior.scroll,s)?"same-scroll":"changed-scroll":"unknown-scroll";
    console.error("[compact-chat-role-refusal]",...tag,scroll,scrollStable,...(valid?d.missing:["unknown"]));
    if(valid)for(const x of d.observations)
      console.error("[compact-chat-role-candidate]",...tag,x.kind,x.index,x.field,x.where,x.part,x.observed);
  }
  throw new CaptureRefusal(value.paletteFailure);
}
// Wait for only the actual same native submit's already-running color transitions.
// The action is never repeated and the strict endpoint palette gate is unchanged.
async function settleOwnSubmit(page,seal,submit){
  return page.evaluate(async ({seal,submit})=>{
    if(!seal.same()||submit.matches(":hover")||typeof CSSTransition!=="function")return null;
    const related=()=>{
      const animations=submit.getAnimations();
      if(animations.length>16)return null;
      const list=animations.filter(a=>a instanceof CSSTransition&&
        ["background-color","color"].includes(a.transitionProperty)&&(a.pending===true||a.playState==="running"));
      if(list.length>2||new Set(list.map(a=>a.transitionProperty)).size!==list.length||
        list.some(a=>{
          const effect=a.effect,t=effect?.getTiming(),computed=effect?.getComputedTiming();
          // Current design token is 150ms. A different/unknown or non-native effect refuses.
          return effect?.target!==submit||!t||typeof t.duration!=="number"||!Number.isFinite(t.duration)||
            t.duration<0||t.duration>250||!Number.isFinite(t.delay)||t.delay<0||t.delay>100||
            !computed||!Number.isFinite(computed.endTime)||computed.endTime<0||computed.endTime>350;
        }))return null;
      return list;
    };
    const active=related();if(!active)return null;
    const mark=seal.admitTransitions(active);if(mark===null)return null;
    let timeout;
    try{
      if(active.length){
        const settled=await Promise.race([
          Promise.all(active.map(a=>a.finished.then(()=>true,()=>false))).then(values=>values.every(Boolean)),
          new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),500);})
        ]);
        if(!settled||active.some(a=>a.pending||a.playState!=="finished"))return null;
      }
      // Cancellation, replacement or newly scheduled related transitions are refusal,
      // even when a later color might happen to match the desired endpoint.
      const after=related();
      if(!after||after.length!==0||!seal.same()||submit.matches(":hover")||
        !seal.transitionAdmission(mark,active))return null;
      seal.freezeTransitions();
      return {count:active.length,settled:true};
    }finally{if(timeout!==undefined)clearTimeout(timeout);}
  },{seal,submit});
}
async function chatShot(page,size,theme,phase){
  await stableFrame(page);
  const prior=await measureChat(page,size,theme,phase);
  refuse(prior&&prior.sameRow,"chat-geometry");
  const selector=phase==="active-stop"?'button[data-testid="chat-stop"]':'button[data-testid="chat-send"]';
  let pane=null,input=null,submit=null,seal=null;
  try{
    pane=await single(page,'[data-testid="chat-panel"]');
    input=await single(page,'textarea[data-testid="chat-input"]',pane);
    submit=await single(page,selector,pane);
    // Keep opaque same-document physical identities, synthetic draft/caret, scroll,
    // focus and port snapshot in the browser; no raw content enters telemetry.
    seal=await page.evaluateHandle(({pane,input,submit,selector})=>{
      const read=()=>{
        const viewport=pane.querySelector('[data-slot="message-scroller-viewport"]');
        const exact=(root,sel,n)=>root.querySelectorAll(sel).length===1&&root.querySelector(sel)===n;
        if(!pane.isConnected||!input.isConnected||!submit.isConnected||!viewport?.isConnected||
          !exact(document,'[data-testid="chat-panel"]',pane)||!exact(pane,'textarea[data-testid="chat-input"]',input)||
          !exact(pane,selector,submit)||!exact(pane,'[data-slot="message-scroller-viewport"]',viewport)||
          !(input instanceof HTMLTextAreaElement)||!(submit instanceof HTMLButtonElement))return null;
        return {viewport,active:document.activeElement,value:input.value,start:input.selectionStart,end:input.selectionEnd,
          direction:input.selectionDirection,scrollTop:viewport.scrollTop,scrollLeft:viewport.scrollLeft,clientHeight:viewport.clientHeight,
          scrollHeight:viewport.scrollHeight,disabled:submit.disabled,port:JSON.stringify(window.compactChatFixture?.snapshot()??null)};
      };
      const baseline=read();
      let runs=[],cancelled=false,invalid=false,frozen=null,admitted=null;
      const onTransition=event=>{
        if(event.target!==submit||event.pseudoElement||!["background-color","color"].includes(event.propertyName))return;
        if(!event.isTrusted||runs.length>=8){invalid=true;return;}
        if(event.type==="transitioncancel"){cancelled=true;return;}
        // A property name alone is not animation identity. Resolve the actual still
        // running/pending own native CSSTransition when the trusted run event arrives.
        const animations=submit.getAnimations();
        if(animations.length>16||typeof CSSTransition!=="function"){invalid=true;return;}
        const candidates=animations.filter(a=>a instanceof CSSTransition&&a.transitionProperty===event.propertyName&&
          a.effect?.target===submit&&(a.pending===true||a.playState==="running"));
        if(candidates.length!==1||admitted&&!admitted.has(candidates[0])){invalid=true;return;}
        runs.push(candidates[0]);
      };
      submit.addEventListener("transitionrun",onTransition,true);
      submit.addEventListener("transitioncancel",onTransition,true);
      return {same:()=>{
        const now=read();return !!baseline&&!!now&&Object.keys(baseline).every(k=>baseline[k]===now[k]);
      },admitTransitions:active=>{
        if(invalid||cancelled||admitted!==null)return null;
        admitted=new Set(active);
        return runs.length;
      },
        transitionAdmission:(mark,active)=>!invalid&&!cancelled&&admitted?.size===active.length&&
          active.every(a=>admitted.has(a))&&runs.slice(mark).every(a=>admitted.has(a))&&
          new Set(runs.slice(mark)).size===runs.length-mark,freezeTransitions:()=>{frozen=runs.length;},
        transitionsUnchanged:()=>!invalid&&!cancelled&&frozen!==null&&frozen===runs.length,
        close:()=>{
          submit.removeEventListener("transitionrun",onTransition,true);
          submit.removeEventListener("transitioncancel",onTransition,true);
        }};
    },{pane,input,submit,selector});
    refuse(await seal.evaluate(x=>x.same()),"chat-palette-transition-settle");
    // Sample the resting palette, not the incidental hover left by the preceding
    // real action. Move the ordinary browser pointer once to exposed inert chrome;
    // no click, CSS override, or change to the retained draft/caret/scroll.
    const point=await page.evaluate(expected=>{
      const panels=document.querySelectorAll('[data-testid="chat-panel"]');
      const header=panels.length===1?panels[0].querySelector(":scope > header"):null;
      const b=header?.getBoundingClientRect();
      if(!b||b.x!==expected.x||b.y!==expected.y||b.width!==expected.width||b.height!==expected.height)return null;
      const x=b.x+2.5,y=b.y+3.5,hit=document.elementFromPoint(x,y);
      if(!hit||!header.contains(hit)||hit.closest('button,select,input,textarea,a[href],[role="button"],[tabindex],[contenteditable="true"]'))return null;
      return {x,y};
    },prior.header);
    refuse(point,"chat-palette-pointer");
    await page.mouse.move(point.x,point.y);
    await stableFrame(page);
    const settled=await settleOwnSubmit(page,seal,submit);
    refuse(settled?.settled===true&&Number.isInteger(settled.count)&&settled.count>=0&&settled.count<=2,"chat-palette-transition-settle");
    if(settled.count)console.log("[compact-chat-submit-settled]",phase,settled.count);
    const noNewTransition=()=>page.evaluate(({seal,submit})=>{
      if(!seal.same()||!seal.transitionsUnchanged()||submit.matches(":hover"))return false;
      const active=submit.getAnimations();
      return active.length<=16&&!active.some(a=>a instanceof CSSTransition&&
        ["background-color","color"].includes(a.transitionProperty)&&(a.pending===true||a.playState==="running"));
    },{seal,submit});
    refuse(await noNewTransition(),"chat-palette-transition-settle");
    const before=await measureChat(page,size,theme,phase,true);
    refuse(before&&before.sameRow,"chat-geometry");
    if(before.paletteFailure)rejectPaletteObservation(before,phase,"before-image",prior);
    const {palette:_,...geometry}=before;
    refuse(same(prior,geometry),"chat-palette-pointer");
    refuse(await noNewTransition(),"chat-palette-transition-settle");
    const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
    await stableFrame(page);const after=await measureChat(page,size,theme,phase,true);
    if(after?.paletteFailure)rejectPaletteObservation(after,phase,"after-image",before);
    refuse(same(before,after),"unstable-frame");
    refuse(await noNewTransition(),"chat-palette-transition-settle");
    refuse(verifyPalettePixels(png,before),"chat-palette-pixels");
    return {phase,png,evidence:before};
  }finally{
    try{if(seal)await seal.evaluate(x=>x.close());}
    finally{for(const handle of [seal,pane,input,submit])await handle?.dispose();}
  }
}
async function readPort(page){
  const receipt=await page.evaluate(()=>window.compactChatFixture?.snapshot()??null);
  refuse(receipt&&receipt.originalOtherPorts&&receipt.calls.refused===0&&receipt.listenerCount>=0&&receipt.listenerCount<=16,"fixture-port");
  return receipt;
}
async function runChat(page,size,theme,populated){
  let initialListeners=null;
  if(populated){
    // Ambient also subscribes to the local agent event port before ChatPanel mounts.
    await page.waitForFunction(()=>window.compactChatFixture?.snapshot().listenerCount>0);
    const initial=await readPort(page);
    refuse(initial.phase==="idle"&&initial.listenerCount<16&&initial.calls.list===0&&initial.calls.read===0&&initial.calls.start===0&&initial.calls.stop===0,"fixture-port");
    initialListeners=initial.listenerCount;
  }
  const agent=await single(page,'button[data-testid="mobile-agent"]');
  try{await clickChecked(page,agent,'button[data-testid="mobile-agent"]');}finally{await agent.dispose();}
  await page.getByTestId("chat-panel").waitFor({state:"visible"});
  if(!populated){
    await page.getByTestId("agent-browser-unavailable").waitFor({state:"visible"});
    const shot=await chatShot(page,size,theme,"empty-refusal");
    await checkedClick(page,'button[aria-label="Close the writing agent"]');
    await page.getByTestId("chat-panel").waitFor({state:"detached"});
    return {shots:[shot],scrollChanged:false,focusReturned:false,terminalConfirmed:false,composerRetained:false,initialListeners:null,finalPort:null,postClosePort:null,planIcon:null,...(CHAT_ONLY?{closeObservation:"not-opened"}:{})};
  }
  await page.getByText(CHAT_FIXTURE.messages.at(-1).parts[0].text,{exact:true}).waitFor();
  let receipt=await readPort(page);refuse(receipt.phase==="idle"&&receipt.calls.start===0&&receipt.calls.stop===0&&receipt.calls.read===1&&receipt.calls.list===1&&receipt.listenerCount===initialListeners+1,"fixture-port");
  const idle=await measureChat(page,size,theme,"populated");refuse(idle&&idle.sameRow,"chat-geometry");
  const v=idle.transcript;
  await page.mouse.move(v.x+v.width/2,v.y+v.height/2);
  await page.mouse.wheel(0,idle.scroll.top>40?-260:260);
  await page.waitForFunction(prior=>Math.abs(document.querySelector('[data-slot="message-scroller-viewport"]').scrollTop-prior)>20,idle.scroll.top);
  const shots=[await chatShot(page,size,theme,"populated")];

  const input=await single(page,'textarea[data-testid="chat-input"]'),options=await single(page,'button[data-testid="agent-turn-options"]'),
    group=await single(page,".chat-sheet-input-group");
  let dialog=null,close=null,closeObservation=null,planIcon=null;
  try{
    const mode=page.getByTestId("agent-mode");
    await mode.selectOption("edit");
    const plan=await single(page,'button[data-testid="open-plan-first"]');
    try{
      const target=await proof(page,plan,'button[data-testid="open-plan-first"]');
      refuse(target,"plan-target");
      const glyph=await plan.evaluate((node,expected)=>{
        const svgs=node.querySelectorAll("svg"),svg=svgs.length===1?svgs[0]:null;
        if(!svg||!node.isConnected||node.disabled||document.querySelector('button[data-testid="open-plan-first"]')!==node||
          svg.getAttribute("aria-hidden")!=="true")return null;
        const b=node.getBoundingClientRect(),g=svg.getBoundingClientRect(),s=getComputedStyle(svg);
        const current={x:b.x,y:b.y,width:b.width,height:b.height};
        if(!Object.keys(expected).every(k=>expected[k]===current[k])||g.width!==18||g.height!==18||
          s.display==="none"||s.visibility!=="visible"||s.opacity!=="1"||
          Math.abs(g.x+9-b.x-b.width/2)>.5||Math.abs(g.y+9-b.y-b.height/2)>.5||
          !node.contains(document.elementFromPoint(g.x+9,g.y+9)))return null;
        return {x:g.x,y:g.y,width:g.width,height:g.height};
      },target);
      refuse(glyph,"plan-target");planIcon={target,glyph};
    }finally{await plan.dispose();}
    await mode.selectOption("discuss");
    await input.click();
    await page.keyboard.insertText("Synthetic draft line one.");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.insertText("Second draft line.");
    refuse(await input.evaluate((n,p)=>n.value===p,CHAT_FIXTURE.prompt)&&(await readPort(page)).calls.start===0,"draft-keyboard");
    await page.keyboard.press("Home");await page.keyboard.press("Shift+ArrowRight");
    const selection=await input.evaluate(n=>({start:n.selectionStart,end:n.selectionEnd}));
    refuse(selection.end===selection.start+1,"draft-selection");
    shots.push(await chatShot(page,size,theme,"draft"));
    await clickChecked(page,options,'button[data-testid="agent-turn-options"]');
    const locator=page.getByRole("dialog",{name:"Turn options",exact:true});
    await locator.waitFor({state:"visible"});refuse(await locator.count()===1,"dialog-owner");
    dialog=await locator.elementHandle();refuse(dialog,"dialog-owner");close=await single(page,'button[aria-label="Close"]',dialog);
    if(CHAT_ONLY){
      // Distinct chat-only scope: no Close action or visual qualification.
      await stableFrame(page);
      closeObservation=await checkedDialogCloseObservation(page,dialog,close,"initial")?"initial-geometry-observed-not-qualified":"initial-geometry-refused";
      await page.keyboard.press("Escape");await locator.waitFor({state:"detached"});
    }else{
      await stableFrame(page);const closeProof=await checkedDialogCloseObservation(page,dialog,close,"initial");
      refuse(closeProof,"dialog-close-geometry");
      const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});
      await stableFrame(page);refuse(same(closeProof,await checkedDialogCloseObservation(page,dialog,close,"after-image")),"unstable-frame");
      shots.push({phase:"dialog-close",png,evidence:closeProof});
      refuse(same(closeProof,await checkedDialogCloseObservation(page,dialog,close,"before-click")),"dialog-close-geometry");
      await close.click({timeout:10000});await locator.waitFor({state:"detached"});
    }
    refuse(await dialog.evaluate(n=>!n.isConnected),"dialog-owner");
    await page.waitForFunction(n=>n.isConnected&&document.activeElement===n,options);
    refuse(await input.evaluate((n,{prompt,selection})=>n.isConnected&&document.querySelectorAll('textarea[data-testid="chat-input"]').length===1&&
      document.querySelector('textarea[data-testid="chat-input"]')===n&&n.value===prompt&&n.selectionStart===selection.start&&n.selectionEnd===selection.end,
      {prompt:CHAT_FIXTURE.prompt,selection})&&(await readPort(page)).calls.start===0,"draft-return");
    await input.focus();await page.keyboard.press("Enter");
    await page.waitForFunction(()=>window.compactChatFixture?.snapshot().phase==="acknowledged");
    await page.waitForFunction(()=>!document.querySelector('[data-testid="chat-panel"]')?.textContent.includes("Reading and thinking…"));
    await page.evaluate(()=>window.compactChatFixture.advance("stream"));
    await page.getByText(CHAT_FIXTURE.answer,{exact:true}).waitFor();
    shots.push(await chatShot(page,size,theme,"active-stop"));
    await checkedClick(page,'button[data-testid="chat-stop"]');
    await page.waitForFunction(()=>window.compactChatFixture?.snapshot().phase==="stop-requested");
    await page.evaluate(()=>window.compactChatFixture.advance("terminal"));
    await page.getByTestId("chat-send").waitFor({state:"visible"});
    await page.getByText("Stopped · 0 chapters changed",{exact:true}).waitFor({state:"visible"});
    // Terminal handling refreshes the stored plan list once, even without a plan.
    await page.waitForFunction(()=>window.compactChatFixture?.snapshot().calls.read===2);
    await stableFrame(page);
    refuse(await page.evaluate(({input,group})=>input.isConnected&&group.isConnected&&group.contains(input)&&
      document.querySelectorAll('textarea[data-testid="chat-input"]').length===1&&document.querySelector('textarea[data-testid="chat-input"]')===input&&
      document.querySelectorAll(".chat-sheet-input-group").length===1&&document.querySelector(".chat-sheet-input-group")===group&&
      input.value===""&&!document.querySelector('[data-testid="chat-stop"],[data-testid="app-notice"]'),{input,group}),"terminal-composer");
    receipt=await readPort(page);refuse(receipt.phase==="stopped"&&receipt.calls.start===1&&receipt.calls.stop===1&&
      receipt.calls.list===1&&receipt.calls.read===2&&receipt.listenerCount===initialListeners+1&&same(receipt.events,["text","stopped"]),"fixture-port");
  }finally{for(const handle of [input,options,group,dialog,close])await handle?.dispose();}
  await checkedClick(page,'button[aria-label="Close the writing agent"]');
  await page.getByTestId("chat-panel").waitFor({state:"detached"});
  await page.waitForFunction(count=>window.compactChatFixture?.snapshot().listenerCount===count,initialListeners);
  await stableFrame(page);const postClosePort=await readPort(page);
  refuse(same(postClosePort,{...receipt,listenerCount:initialListeners}),"fixture-port");
  return {shots,scrollChanged:true,focusReturned:true,terminalConfirmed:true,composerRetained:true,initialListeners,finalPort:receipt,postClosePort,planIcon,...(CHAT_ONLY?{closeObservation}:{})};
}

async function contextCase(browser,port,size,theme,commit,populated){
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
    context.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("download",d=>{unsafe=true;void d.cancel().catch(()=>{});});
    page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});
    page.on("pageerror",()=>{pageError=true;});
    page.setDefaultTimeout(8000);
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor();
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
    if(populated)await page.evaluate(installCompactChatPort,{...fixture,fixture:CHAT_FIXTURE});
    const card=page.getByTestId("book-card").filter({has:page.getByRole("heading",{name:TITLE,exact:true})});
    refuse(await page.getByTestId("book-card").count()===1&&await card.count()===1,"fixture-source");
    await card.click();await page.getByTestId("workspace-view").waitFor({state:"visible"});
    await page.getByTestId("manuscript-text").waitFor({state:"visible"});
    await page.waitForFunction(body=>{const e=document.querySelector('[data-testid="manuscript-text"]');return e&&Reflect.get(e,"value")===body;},BODY);
    // Actual stable provisional narrow native navigation, not a forced route.
    await page.getByTestId("mobile-agent").waitFor({state:"visible"});
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    const editor=await single(page,'[data-testid="manuscript-text"]');
    let value;
    try{
      const initial=await editor.evaluate(n=>({selectionStart:n.selectionStart,selectionEnd:n.selectionEnd,value:n.value}));
      safe();value=await runChat(page,size,theme,populated);
      const unchanged=await editor.evaluate((n,initial)=>n.isConnected&&document.querySelectorAll('[data-testid="manuscript-text"]').length===1&&
        document.querySelector('[data-testid="manuscript-text"]')===n&&n.value===initial.value&&
        n.selectionStart===initial.selectionStart&&n.selectionEnd===initial.selectionEnd,initial);
      refuse(unchanged,"editor-owner");
    }finally{await editor.dispose();}
    const after=await readSyntheticBook(page,fixture);
    refuse(same(before,after)&&await voiceRefusal(page)&&await noConnections(page)&&
      await page.evaluate(()=>window.jmc251MicrophoneGuard?.()===0&&window.jmc264SpeechGuard?.()===0),"fixture-source");
    if(populated){const final=await readPort(page);refuse(same(final,value.postClosePort),"fixture-port");}
    else refuse(await genuineRefusal(page,fixture.bookId),"original-refusal");
    safe();await page.reload();await page.getByTestId("library-view").waitFor();
    const cold=await readSyntheticBook(page,fixture);
    refuse(same(before,cold)&&await verifyBuild(page,commit)&&await genuineRefusal(page,fixture.bookId)&&
      await voiceRefusal(page)&&await noConnections(page)&&await page.evaluate(()=>window.jmc251MicrophoneGuard?.()===0&&window.jmc264SpeechGuard?.()===0&&!window.compactChatFixture),"cold-source");
    safe();result={...value,sourceUnchanged:true,coldUnchanged:true,originalRefusal:true,chapterHash:before.chapterHash,version:before.version};
  }finally{await context.close();}
  safe();return result;
}
async function main(){
  refuse(same(process.argv.slice(2),["--capture-only"])&&["full","chat-only"].includes(process.env.CAPTURE_SCOPE),"source-admission");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}"),clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean()&&process.env.GITHUB_SHA===commit&&
    process.env.EXPECTED_COMMIT===commit&&process.env.EXPECTED_TREE===tree&&process.env.GITHUB_REF==="refs/heads/main","source-admission");
  stage="build";const scripts=await scriptIdentity(),lockPath=join(root,"bun.lock"),lockInfo=await lstat(lockPath,{bigint:true}),
    lockSha256=sha256(await readCaptureFile(lockPath,lockInfo,512*1024)),build=await captureBuild();
  await mkdir(OUTPUT,{mode:0o700});refuse(await realpath(OUTPUT)===OUTPUT,"output-admission");
  const server=serveCapture(build.assets);await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const captures=[],cases=[];let browser,browserVersion,total=0;
  const pixels=new Set(),raw=new Set();
  try{
    stage="launch";browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const theme of THEMES)for(const size of MATRIX){
      cell=key(size,theme);
      for(const populated of [false,true]){
        stage=populated?"populated":"empty-refusal";
        const {shots,...result}=await contextCase(browser,server.address().port,size,theme,commit,populated);
        refuse(same(shots.map(x=>x.phase),populated?PHASES.slice(1):PHASES.slice(0,1)),"capture-custody");
        cases.push({cell,size,theme,populated,...result});
        for(const {phase,png,evidence} of shots){
          const name=cell+"-"+phase+".png",digest=sha256(png),pixel=verifyPng(png,size,total);
          refuse(captures.length<FRAME_COUNT&&!raw.has(digest)&&!pixels.has(pixel)&&!captures.some(c=>c.name===name),"capture-distinct");
          raw.add(digest);pixels.add(pixel);total+=png.length;
          await writeFile(join(OUTPUT,name),png,{flag:"wx",mode:0o600});
          captures.push({name,cell,phase,size,theme,bytes:png.length,sha256:digest,pixelsSha256:pixel,evidence});
        }
      }
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  stage="custody";cell="none";const names=captures.map(c=>c.name).sort();
  refuse((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean()&&
    sha256(await readCaptureFile(lockPath,await lstat(lockPath,{bigint:true}),512*1024))===lockSha256&&same(await scriptIdentity(),scripts),"source-changed");
  refuse(cases.length===8&&captures.length===FRAME_COUNT&&same((await readdir(OUTPUT)).sort(),names),"capture-custody");
  for(const c of captures){const file=join(OUTPUT,c.name),info=await lstat(file,{bigint:true});
    const bytes=await readCaptureFile(file,info,c.bytes);refuse(sha256(bytes)===c.sha256&&verifyPng(bytes,c.size,0)===c.pixelsSha256,"capture-custody");}
  const manifest={version:CHAT_ONLY?"compact-chat-only-browser-v3":"compact-chat-browser-v3",commit,tree,scripts,lockSha256,artifact:{digest:build.digest,files:build.files},browserVersion,
    fixtureDigest:sha256(JSON.stringify([CHAT_FIXTURE,BODY])),cases,captures,qualified:true,
    notRun:["Native/macOS/iOS","Live voice/provider/model","IME device","Focus-ring migration",...(CHAT_ONLY?["Shared Close action and visual qualification"]:[])]};
  stage="publication";await publishManifest("receipt.json",manifest,names);
  console.log(CHAT_ONLY?"[compact-chat] chat-only qualified 8 contexts 16 unique frames; shared Close NOT qualified":"[compact-chat] qualified 8 contexts 20 unique frames");
}
main().catch(error=>{
  const stages=new Set(["admission","build","launch","empty-refusal","populated","custody","publication"]);
  const cells=new Set(["none",...THEMES.flatMap(theme=>MATRIX.map(size=>key(size,theme)))]);
  const reasons=new Set(["source-admission","output-admission","source-changed","original-refusal","fixture-source","browser-unsafe","fixture-port",
    "cold-source","editor-owner","unique-owner","action-target","action-click","chat-geometry","chat-palette-canvas","chat-palette-roles","chat-palette-controls","chat-palette-pointer","chat-palette-transition-settle","chat-composer-proportion","chat-palette-pixels","unstable-frame","plan-target","draft-keyboard",
    "draft-selection","dialog-owner","dialog-close-geometry","draft-return","terminal-composer","capture-custody","capture-distinct","invalid-png","unexpected-png-chunk",
    "invalid-png-end","incomplete-png-chunks","invalid-png-decode","tracked-script-path","tracked-source-path","tracked-source-bytes",
    "unexpected-manifest-name","manifest-temp-path","manifest-temp-bytes","unexpected-output-before-publication","unexpected-output-after-publication"]);
  const reason=error instanceof CaptureRefusal&&reasons.has(error.message)?error.message:"unknown";
  console.error("[compact-chat-abort] "+(cells.has(cell)?cell:"none")+" "+(stages.has(stage)?stage:"admission")+" "+reason);
  process.exitCode=1;
});
