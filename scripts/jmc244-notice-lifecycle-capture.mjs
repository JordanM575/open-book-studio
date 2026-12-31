#!/usr/bin/env node
/** Synthetic actual browser Notice lifecycle only; no fixture agent replacement. */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { isDeepStrictEqual as same } from "node:util";
const root=resolve(fileURLToPath(new URL("..",import.meta.url)));
const dist=resolve(root,"apps","web","dist");
const TITLE="Synthetic Notice book",CHAPTER="Synthetic chapter",BODY="A fictional ferry crossing.\nThe lantern stays lit.\n";
const BROWSER_REFUSAL="The writing agent is not available in the browser build yet. Use the desktop app.";
const sha256=b=>createHash("sha256").update(b).digest("hex");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
const sizes=[{width:393,height:852},{width:480,height:280},{width:568,height:260}];
const themes=["light","dark"];
const paths=["scripts/jmc244-notice-lifecycle-capture.mjs",".github/workflows/jmc244-notice-lifecycle-capture.yml","packages/ui/src/components/notice.tsx","packages/app/src/components/ChatPanel.tsx","packages/app/src/views/WorkspaceView.tsx","packages/ui/src/styles/base.css","apps/web/src/runtime/browser-libraries.ts","bun.lock"];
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


async function exposed(handle){
  return handle.evaluate(n=>{
    if(!(n instanceof HTMLElement)||!n.isConnected||n.closest('[inert],[aria-hidden="true"]'))return false;
    const r=n.getBoundingClientRect(),v=n.ownerDocument.defaultView;
    if(!v||![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<44||r.height<44||r.left<0||r.top<0||r.right>v.innerWidth||r.bottom>v.innerHeight)return false;
    for(let a=n;a;a=a.parentElement){
      const c=v.getComputedStyle(a),b=a.getBoundingClientRect(),x=b.left+a.clientLeft,y=b.top+a.clientTop;
      if(c.display==="none"||c.visibility!=="visible"||Number(c.opacity)!==1||[c.transform,c.translate,c.rotate,c.scale,c.clipPath,c.maskImage].some(z=>z!=="none"))return false;
      if(a!==n){
        if(!["visible","hidden","clip","auto","scroll"].includes(c.overflowX)||!["visible","hidden","clip","auto","scroll"].includes(c.overflowY))return false;
        if(c.overflowX!=="visible"&&(r.left<x||r.right>x+a.clientWidth)||c.overflowY!=="visible"&&(r.top<y||r.bottom>y+a.clientHeight))return false;
      }
    }
    return [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]].every(([x,y])=>n.contains(document.elementFromPoint(r.left+r.width*x,r.top+r.height*y)));
  });
}
async function oneHandle(loc){
  await loc.waitFor({state:"visible",timeout:10000});
  refuse(await loc.count()===1,"unique-control");
  const handle=await loc.elementHandle();refuse(handle,"unique-control");return handle;
}
async function tabTo(page,node){
  for(let i=0;i<24;i++){
    if(await node.evaluate(n=>n.isConnected&&document.activeElement===n&&n.matches(":focus-visible")))return true;
    await page.keyboard.press("Tab");
  }
  return false;
}
async function occurrence(page,notice,dismiss,input,send){
  refuse(await page.evaluate(({notice,dismiss,input,send,refusal})=>{
    const exact=(n,selector)=>document.querySelectorAll(selector).length===1&&document.querySelector(selector)===n&&n.isConnected;
    return exact(notice,'[data-testid="app-notice"]')&&notice.getAttribute("role")==="alert"&&notice.getAttribute("aria-live")==="assertive"&&notice.querySelector("p")?.textContent===refusal&&
      dismiss instanceof HTMLButtonElement&&dismiss.isConnected&&notice.contains(dismiss)&&!dismiss.disabled&&exact(input,'[data-testid="chat-input"]')&&exact(send,'[data-testid="chat-send"]')&&
      !notice.contains(input)&&!notice.contains(send)&&[input,send].every(n=>{const a=n.getBoundingClientRect(),b=notice.getBoundingClientRect();return a.width>=44&&a.height>=44&&a.left>=0&&a.top>=0&&a.right<=innerWidth&&a.bottom<=innerHeight&&(a.right<=b.left||a.left>=b.right||a.bottom<=b.top||a.top>=b.bottom);});
  },{notice,dismiss,input,send,refusal:BROWSER_REFUSAL}),"notice-owner");
  refuse(await exposed(dismiss)&&await exposed(input),"notice-geometry");
}
async function cell(browser,origin,size,theme,commit){
  const context=await browser.newContext({viewport:size,colorScheme:theme,deviceScaleFactor:1,serviceWorkers:"block",acceptDownloads:false});
  let unsafe=false,stage="admission";
  try{
    await context.route("**/*",async route=>{
      const r=route.request();
      if(new URL(r.url()).origin===origin&&["GET","HEAD"].includes(r.method()))await route.continue();
      else{unsafe=true;await route.abort();}
    });
    await context.routeWebSocket("**/*",socket=>{unsafe=true;socket.close();});
    await context.addInitScript(()=>{
      let attempts=0;const devices=navigator.mediaDevices,speech=window.speechSynthesis;
      for(const key of ["getUserMedia","getDisplayMedia"])if(devices&&typeof devices[key]==="function")Object.defineProperty(devices,key,{configurable:false,value:()=>{attempts++;return Promise.reject(new DOMException("Media refused","NotAllowedError"));}});
      if(speech&&typeof speech.speak==="function")Object.defineProperty(speech,"speak",{configurable:false,value:()=>{attempts++;throw Error("Speech refused");}});
      Object.defineProperty(window,"noticeMediaAttempts",{configurable:false,value:()=>attempts});
    });
    const page=await context.newPage();page.setDefaultTimeout(10000);
    page.on("pageerror",()=>{unsafe=true;});page.on("popup",()=>{unsafe=true;});page.on("download",()=>{unsafe=true;});
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor();await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);refuse(await verifyBuild(page,commit),"build");
    await page.getByTestId("use-browser-storage").click();await page.getByTestId("library-view").waitFor();
    refuse(await noConnections(page),"connections");
    const ids=await page.evaluate(async ({title,chapterTitle,body})=>{
      if(window.studio.platform!=="web")return null;
      const empty=await window.studio.books.listWithIssues();
      if(!empty.ok||empty.data.books.length||empty.data.bookReadIssues.length)return null;
      const book=await window.studio.books.create({title});if(!book.ok)return null;
      const chapter=await window.studio.chapters.create(book.data.id,{title:chapterTitle,content:body});
      return chapter.ok&&chapter.data.content===body?{bookId:book.data.id,chapterId:chapter.data.id}:null;
    },{title:TITLE,chapterTitle:CHAPTER,body:BODY});
    refuse(ids,"fixture");await page.reload();await page.getByTestId("library-view").waitFor();
    refuse(await verifyBuild(page,commit)&&await genuineRefusal(page,ids.bookId)&&await noConnections(page),"boundary");
    const before=await readSyntheticBook(page,ids);
    await page.getByTestId("book-card").filter({has:page.getByRole("heading",{name:TITLE,exact:true})}).click();
    await page.getByTestId("workspace-view").waitFor();
    const editor=await oneHandle(page.getByTestId("manuscript-text"));
    const editorBefore=await editor.evaluate(n=>({value:n.value,start:n.selectionStart,end:n.selectionEnd}));
    refuse(editorBefore.value===BODY,"editor");
    await page.getByTestId("mobile-agent").click();
    const panel=page.getByTestId("chat-panel");await panel.waitFor();
    const input=await oneHandle(panel.getByTestId("chat-input")),send=await oneHandle(panel.getByTestId("chat-send"));
    const notices=page.getByTestId("app-notice");
    await notices.waitFor({state:"detached",timeout:15000});
    const trigger=async()=>{
      refuse(await notices.count()===0,"pre-notice");
      await input.click();await page.keyboard.insertText("Synthetic notice refusal.");
      refuse(await exposed(input)&&await exposed(send)&&await send.evaluate(n=>n instanceof HTMLButtonElement&&!n.disabled),"send");
      const startedAt=await page.evaluate(()=>performance.now());
      await send.click();const notice=await oneHandle(notices);
      const dismiss=await oneHandle(notices.getByRole("button",{name:"Dismiss",exact:true}));
      await occurrence(page,notice,dismiss,input,send);return {notice,dismiss,startedAt};
    };
    stage="first-refusal";let {notice,dismiss,startedAt}=await trigger();
    stage="focus";refuse(await tabTo(page,dismiss),"keyboard-focus");
    await occurrence(page,notice,dismiss,input,send);
    // The native timer cannot have started before the actual Send action.
    // This later observed focus time conservatively overestimates consumption.
    const focusedAt=await page.evaluate(()=>performance.now());
    const remainingLower=9000-(focusedAt-startedAt);
    refuse(Number.isFinite(remainingLower)&&focusedAt>=startedAt&&remainingLower>=1000&&remainingLower<=9000,"positive-remaining-lifetime");
    stage="hold";
    const hold=await page.evaluate(({notice,dismiss})=>new Promise(resolve=>{
      const start=performance.now();let valid=true;
      const observer=new MutationObserver(records=>{if(records.some(r=>[...r.removedNodes].some(n=>n===notice||n.contains?.(notice)||n===dismiss||n.contains?.(dismiss))))valid=false;});
      const onOut=()=>{valid=false;};
      observer.observe(document.body,{subtree:true,childList:true});dismiss.addEventListener("focusout",onOut);
      const timer=setTimeout(()=>{
        observer.disconnect();dismiss.removeEventListener("focusout",onOut);
        resolve(valid&&notice.isConnected&&dismiss.isConnected&&document.activeElement===dismiss&&performance.now()-start>=9400);
      },9450);
      void timer;
    }),{notice,dismiss});
    refuse(hold,"focused-lifetime");await occurrence(page,notice,dismiss,input,send);
    stage="blur";
    // Observe the genuine native blur and last attached frame of this exact
    // occurrence, not a delayed removal notification or a replacement notice.
    const expiryWitness=await page.evaluateHandle(({notice,dismiss})=>{
      const state={notice,blurAt:null,lastAttachedAt:null,retired:false,invalid:false,cleanup:()=>{}};
      let frame=0;
      const out=event=>{
        if(!event.isTrusted||!(event.relatedTarget instanceof HTMLElement)||notice.contains(event.relatedTarget)||state.blurAt!==null){
          state.invalid=true;return;
        }
        state.blurAt=performance.now();
      };
      const back=()=>{if(state.blurAt!==null)state.invalid=true;};
      const observer=new MutationObserver(records=>{
        if(records.some(r=>[...r.removedNodes].some(n=>n===notice||n.contains?.(notice))))state.retired=true;
      });
      observer.observe(document.body,{subtree:true,childList:true});
      dismiss.addEventListener("focusout",out);
      notice.addEventListener("focusin",back);
      const sample=()=>{
        if(state.retired||!notice.isConnected||state.invalid)return;
        if(state.blurAt!==null)state.lastAttachedAt=performance.now();
        frame=requestAnimationFrame(sample);
      };
      frame=requestAnimationFrame(sample);
      state.cleanup=()=>{
        cancelAnimationFrame(frame);observer.disconnect();
        dismiss.removeEventListener("focusout",out);notice.removeEventListener("focusin",back);
      };
      return state;
    },{notice,dismiss});
    try{
      await page.keyboard.press("Tab");
      refuse(await expiryWitness.evaluate(s=>s.blurAt!==null&&!s.retired&&!s.invalid&&s.notice.isConnected&&
        document.activeElement instanceof HTMLElement&&document.activeElement!==document.body&&!s.notice.contains(document.activeElement)),"actual-blur");
      await notices.waitFor({state:"detached",timeout:10500});
      refuse(await expiryWitness.evaluate((s,lower)=>s.retired&&!s.invalid&&!s.notice.isConnected&&
        Number.isFinite(s.lastAttachedAt)&&s.blurAt!==null&&s.lastAttachedAt-s.blurAt>=lower,remainingLower),"natural-expiry");
    }finally{await expiryWitness.evaluate(s=>s.cleanup());await expiryWitness.dispose();}
    await notice.dispose();await dismiss.dispose();
    stage="second-refusal";({notice,dismiss}=await trigger());
    // Observe an ordinary trusted focus entry into this exact current physical
    // notice. Retain the prior target itself, never an equivalent selector.
    const witness=await page.evaluateHandle(({notice,dismiss})=>{
      const owner=notice.closest('[data-testid="chat-panel"]');
      if(!(owner instanceof HTMLElement)||!owner.isConnected||notice.contains(document.activeElement))return null;
      const state={owner,notice,dismiss,prior:null,entered:false,clicked:false,invalid:false,cleanup:()=>{}};
      const eligible=n=>n instanceof HTMLElement&&n.isConnected&&n.ownerDocument===notice.ownerDocument&&
        n.closest('[data-testid="chat-panel"]')===owner&&!notice.contains(n)&&n.tabIndex>=0&&
        !n.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],:disabled');
      const enter=event=>{
        if(event.relatedTarget instanceof Node&&notice.contains(event.relatedTarget))return;
        state.prior=null;state.entered=false;
        if(!state.clicked&&event.isTrusted&&notice.isConnected&&notice.closest('[data-testid="chat-panel"]')===owner&&
          notice.contains(document.activeElement)&&eligible(event.relatedTarget)){
          state.prior=event.relatedTarget;state.entered=true;
        }
      };
      const leave=event=>{
        if(!state.clicked&&(!(event.relatedTarget instanceof Node)||!notice.contains(event.relatedTarget))){
          state.prior=null;state.entered=false;
        }
      };
      const click=event=>{
        if(event.target!==dismiss&&!dismiss.contains(event.target))return;
        if(state.clicked||!event.isTrusted||document.activeElement!==dismiss||!state.entered||!eligible(state.prior))state.invalid=true;
        else state.clicked=true;
      };
      notice.addEventListener("focusin",enter);notice.addEventListener("focusout",leave);notice.addEventListener("click",click,true);
      state.cleanup=()=>{
        notice.removeEventListener("focusin",enter);notice.removeEventListener("focusout",leave);notice.removeEventListener("click",click,true);
      };
      return state;
    },{notice,dismiss});
    try{
      refuse(await tabTo(page,dismiss),"keyboard-focus");await occurrence(page,notice,dismiss,input,send);
      refuse(await witness.evaluate(s=>!!s&&s.entered&&!s.clicked&&!s.invalid&&s.owner.isConnected&&s.notice.isConnected&&
        s.dismiss.isConnected&&document.activeElement===s.dismiss&&s.prior instanceof HTMLElement&&s.prior.isConnected&&
        s.prior.closest('[data-testid="chat-panel"]')===s.owner),"dismiss-prior-focus");
      stage="explicit-dismiss";await page.keyboard.press("Enter");await notices.waitFor({state:"detached",timeout:5000});
      refuse(await witness.evaluate(s=>!!s&&s.clicked&&!s.invalid&&s.entered&&!s.notice.isConnected&&!s.dismiss.isConnected&&
        s.owner.isConnected&&document.querySelectorAll('[data-testid="chat-panel"]').length===1&&
        document.querySelector('[data-testid="chat-panel"]')===s.owner&&s.prior instanceof HTMLElement&&s.prior.isConnected&&
        s.prior.ownerDocument===document&&s.prior.closest('[data-testid="chat-panel"]')===s.owner&&document.activeElement===s.prior),"dismiss-focus-return");
      refuse(await page.evaluate(({input,send})=>input.isConnected&&send.isConnected,{input,send}),"composer-owner");
    }finally{await witness.evaluate(s=>s?.cleanup());await witness.dispose();}
    refuse(await exposed(input),"dismiss-geometry");
    stage="cold";refuse(await editor.evaluate((n,b)=>n.isConnected&&n.value===b.value&&n.selectionStart===b.start&&n.selectionEnd===b.end,editorBefore),"editor-current");
    refuse(same(before,await readSyntheticBook(page,ids))&&await genuineRefusal(page,ids.bookId)&&await noConnections(page),"source-current");
    refuse(await page.evaluate(()=>window.noticeMediaAttempts()===0)&&!unsafe,"media-boundary");
    await page.reload();await page.getByTestId("library-view").waitFor();
    refuse(same(before,await readSyntheticBook(page,ids))&&await genuineRefusal(page,ids.bookId)&&await noConnections(page)&&await verifyBuild(page,commit)&&await page.evaluate(()=>window.noticeMediaAttempts()===0)&&!unsafe,"cold-boundary");
    return {width:size.width,height:size.height,theme,focusedLifetime:true,naturalBlurExpiry:true,explicitDismissFocus:true,cold:true};
  }catch{console.error("[notice-lifecycle-refusal]",size.width,size.height,theme,stage);throw new Error("notice-cell-refused");}
  finally{await context.close();}
}
async function main(){
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  refuse(commit===process.env.GITHUB_SHA&&/^[0-9a-f]{40}$/.test(commit)&&git("status","--porcelain","--untracked-files=no")==="","source");
  const pins=paths.map(path=>[path,git("rev-parse","HEAD:"+path)]);
  for(const [path,pin] of pins)refuse(git("hash-object",path)===pin,"pin");
  const build=await captureBuild(),server=serveCapture(build.assets);let browser;
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const cells=[];
  try{
    browser=await chromium.launch({args:["--disable-background-networking"]});
    for(const theme of themes)for(const size of sizes)cells.push(await cell(browser,"http://127.0.0.1:"+server.address().port,size,theme,commit));
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  refuse(cells.length===6&&(await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="","custody");
  console.log(JSON.stringify({scope:"actual synthetic browser warning lifecycle; pixel contrast, screenshots, touch, native device, danger, modal notice, live provider NOT_RUN",commit,tree,build:build.digest,pins,cells}));
}
main().catch(()=>{process.exitCode=1;});
