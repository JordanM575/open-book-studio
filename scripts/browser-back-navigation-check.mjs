#!/usr/bin/env node
/** Standalone actual browser Back qualification: hold a real checked save ACK, never fake it.
 * Synthetic isolated profiles; not registered in E2E. No provider, mic, native or user data.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";

const root=resolve(fileURLToPath(new URL("..",import.meta.url)));
const dist=resolve(root,"apps/web/dist");
const SCRIPT="scripts/browser-back-navigation-check.mjs";
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
const TYPES={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8"};
const TITLE="Synthetic Back Journey", CHAPTER="Synthetic first chapter";
const BEFORE="A fictional lantern stood beside the harbor.\n";
const AFTER=BEFORE+"A new fictional ferry arrived.\n";
const sizes=[{name:"direct",width:1440,height:900},{name:"compact",width:568,height:320}];
const stages=["admission","open","seed","held-ack","back","rapid-reopen","release","cold","custody","cleanup"];
let stage="admission",failureStage=null,cell=null;
class Assertion extends Error {}
const need=(value,code)=>{if(!value)throw new Assertion(code);};
const hex=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const same=isDeepStrictEqual;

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

async function buildIdentity(page,commit){
  return page.evaluate(async expected=>{
    const result=await window.studio?.app?.info?.();
    return window.studio?.platform==="web"&&result?.ok===true&&result.data.target==="web"&&result.data.platform==="web"&&
      (result.data.commit===expected||result.data.commit===expected.slice(0,12))?
      {target:"web",platform:"web",commit:result.data.commit}:null;
  },commit);
}


async function waitRead(page,read,args,code){
  const end=performance.now()+10000;
  while(performance.now()<end){
    const remaining=end-performance.now();if(remaining<=0)break;
    let timer;
    const value=await Promise.race([
      page.evaluate(read,args),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),remaining);})
    ]).finally(()=>clearTimeout(timer));
    if(value===null)break;
    if(value===true&&performance.now()<=end)return;
    const pause=Math.min(100,end-performance.now());
    if(pause>0)await new Promise(resolve=>setTimeout(resolve,pause));
  }
  need(false,code);
}
async function activate(locator){
  await locator.waitFor({state:"visible"});
  need(await locator.count()===1&&await locator.isEnabled(),"control");
  await locator.click();
}
async function openSurface(browser,origin,commit,viewport){
  const ctx=await browser.newContext({viewport,locale:"en-US",serviceWorkers:"block",acceptDownloads:false});
  let page,unsafe=false,pageError=false,audioAttempts=0;
  const safe=()=>need(!unsafe&&!pageError&&audioAttempts===0,"browser-violation");
  try{
    await ctx.exposeBinding("backTrialAudioAttempt",()=>{unsafe=true;audioAttempts++;});
    await ctx.addInitScript(expected=>{
      if(location.origin!==expected)return;
      const report=()=>{void window.backTrialAudioAttempt().catch(()=>{});};
      const media=navigator.mediaDevices,speech=window.speechSynthesis;
      const denyMedia=()=>{report();return Promise.reject(new DOMException("Synthetic audio denied","NotAllowedError"));};
      const denySpeech=()=>{report();throw new DOMException("Synthetic audio denied","NotAllowedError");};
      if(media)Object.defineProperty(media,"getUserMedia",{value:denyMedia,configurable:false,writable:false});
      if(speech)Object.defineProperty(speech,"speak",{value:denySpeech,configurable:false,writable:false});
      Object.defineProperty(window,"backTrialAudioDenied",{value:(!media||media.getUserMedia===denyMedia)&&(!speech||speech.speak===denySpeech),configurable:false,writable:false});
    },origin);
    await ctx.route("**/*",async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin===origin&&u.protocol==="http:"&&["GET","HEAD"].includes(req.method()))await route.continue();
      else{unsafe=true;await route.abort();}
    });
    await ctx.routeWebSocket("**/*",socket=>{unsafe=true;socket.close();});
    page=await ctx.newPage();page.setDefaultTimeout(15000);
    ctx.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});
    page.on("download",d=>{unsafe=true;void d.cancel().catch(()=>{});});
    page.on("pageerror",()=>{pageError=true;});
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor({state:"visible"});
    need(await page.evaluate(()=>window.backTrialAudioDenied===true),"audio-denial");
    need(await buildIdentity(page,commit),"build-identity");
    await activate(page.getByTestId("use-browser-storage"));
    await page.getByTestId("library-view").waitFor({state:"visible"});
    safe();return {ctx,page,safe};
  }catch(error){await ctx.close().catch(()=>{});throw error;}
}
async function authority(page,id=null){
  return page.evaluate(async selected=>{
    const a=await window.studio.library.current(),b=await window.studio.books.listWithIssues(),z=await window.studio.connections.list();
    if(window.studio.platform!=="web"||!a.ok||!a.data||a.data.storage?.tier!=="browser"||
      a.data.storage.permission!=="granted"||typeof a.data.root!=="string"||!a.data.root.startsWith("browser://")||
      typeof a.data.deviceId!=="string"||!a.data.deviceId||!b.ok||b.data.bookReadIssues.length||!z.ok||z.data.length)throw Error("authority");
    const library={root:a.data.root,deviceId:a.data.deviceId};
    if(selected===null)return {library,books:b.data.books};
    const c=await window.studio.books.open(selected),d=await window.studio.conflicts.list(selected);
    if(!c.ok||!d.ok||d.data.length||c.data.chapterReadIssues.length||c.data.book.id!==selected||b.data.books.length!==1||
      b.data.books[0].id!==selected||c.data.chapters.length!==1)throw Error("book authority");
    return {library,books:b.data.books,detail:c.data,conflicts:d.data};
  },id);
}
async function seed(page){
  return page.evaluate(async ({title,chapter,body})=>{
    const a=await window.studio.books.create({title});if(!a.ok)throw Error("seed book");
    const b=await window.studio.chapters.create(a.data.id,{title:chapter,content:body});
    if(!b.ok||b.data.content!==body||b.data.title!==chapter)throw Error("seed chapter");
    return {bookId:a.data.id,chapterId:b.data.id};
  },{title:TITLE,chapter:CHAPTER,body:BEFORE});
}
async function openCard(page){
  const cards=page.getByTestId("book-card");
  const card=cards.filter({has:page.getByRole("heading",{name:TITLE,exact:true})});
  await card.waitFor({state:"visible"});need(await cards.count()===1&&await card.count()===1,"library-card");
  need(await page.getByRole("dialog").count()===0,"library-dialog-trap");
  await activate(card);await page.getByTestId("workspace-view").waitFor({state:"visible"});
}
async function exactEditor(page,expected,chapter,title,code){
  await waitRead(page,({expected,chapter,title})=>{
    const editors=document.querySelectorAll('[data-testid="manuscript-text"]');
    const owners=document.querySelectorAll('[data-testid="workspace-view"]');
    const titles=document.querySelectorAll('input[aria-label="Chapter title"]');
    const selected=Array.from(document.querySelectorAll('[data-testid="chapter-row"][aria-current="page"]'));
    // The closed compact rail need not be mounted; if mounted, selection cannot disagree.
    return owners.length===1&&editors.length===1&&editors[0].getClientRects().length>0&&
      Reflect.get(editors[0],"value")===expected&&titles.length===1&&titles[0].value===title&&
      selected.every(n=>n.getAttribute("data-chapter-id")===chapter);
  },{expected,chapter,title},code);
}
async function installHeldAck(page,bookId,prior,body){
  const installed=await page.evaluate(({bookId,prior,body})=>{
    const port=window.studio.chapters,original=port.save,desc=Object.getOwnPropertyDescriptor(port,"save");
    if(typeof original!=="function"||!desc||!("value" in desc)||desc.value!==original||!desc.configurable||!desc.writable||
      Object.hasOwn(window,"backTrialAck"))return false;
    let calls=0,ready=false,released=false,delivered=0,violation=false,receipt=null,resolveGate;
    const hold=new Promise(resolve=>{resolveGate=resolve;});
    const wrapper=async function(input){
      calls++;
      if(calls!==1||input.bookId!==bookId||input.chapterId!==prior.id||input.baseVersion!==prior.version||
        input.baseHash!==prior.hash||input.content!==body){
        violation=true;throw Error("unexpected synthetic save");
      }
      const actual=await Reflect.apply(original,port,[input]);
      if(!actual.ok||actual.data.status!=="saved"||actual.data.chapter.id!==prior.id||
        actual.data.chapter.content!==body||actual.data.chapter.version!==prior.version+1||
        actual.data.chapter.hash===prior.hash||!/^[a-f0-9]{64}$/.test(actual.data.chapter.hash)){
        violation=true;throw Error("checked save not exact");
      }
      receipt={id:actual.data.chapter.id,version:actual.data.chapter.version,hash:actual.data.chapter.hash};
      ready=true;
      await hold;
      delivered++;return actual;
    };
    const state=Object.freeze({
      read:()=>({calls,ready,released,delivered,violation,receipt,integrity:port.save===wrapper}),
      release:()=>{if(!ready||released||violation||port.save!==wrapper)return false;released=true;resolveGate();return true;}
    });
    Object.defineProperty(port,"save",{...desc,value:wrapper});
    Object.defineProperty(window,"backTrialAck",{value:state,configurable:false,writable:false});
    return port.save===wrapper&&window.backTrialAck===state;
  },{bookId,prior:{id:prior.id,version:prior.version,hash:prior.hash},body});
  need(installed,"held-ack-admission");
}
// Preserve all action/wait gates while reporting only a fixed failing action name.
async function checkedBackStep(code,action){
  try{return await action();}
  catch(error){if(error instanceof Assertion)throw error;throw new Assertion(code);}
}
// Read-only diagnostic; do not use these observations to admit an action or override paint proof.
// Each character is finite: count=0/1/2 (2 means many), bool=0/1, exposure=0/1/2
// (none/partial/full), x=unavailable. Order: open menu, qualified menu, target count,
// native button, connected, disabled, inert, positive rect, viewport exposure,
// scroll-body exposure, center hit, remaining downward scroll, app notice present.
async function landscapeMoreObservation(page){
  try{
    const value=await page.evaluate(()=>{
      const count=n=>String(Math.min(2,n));
      const bit=v=>v?"1":"0";
      const menus=[...document.querySelectorAll('[data-testid="landscape-workspace-menu"][data-state="open"]')];
      const qualified=menus.filter(n=>n.getAttribute("data-landscape-menu-qualified")==="true");
      const fields=[count(menus.length),count(qualified.length),...Array(10).fill("x"),
        bit(!!document.querySelector('[data-testid="app-notice"]'))];
      if(menus.length!==1)return fields.join("");
      const menu=menus[0],targets=menu.querySelectorAll('[data-testid="landscape-menu-more"]');
      fields[2]=count(targets.length);
      const bodies=menu.querySelectorAll('[data-slot="dialog-scroll-body"]');
      const body=bodies.length===1&&bodies[0] instanceof HTMLElement?bodies[0]:null;
      if(body)fields[11]=bit(body.scrollHeight-body.clientHeight-body.scrollTop>0.5);
      if(targets.length!==1)return fields.join("");
      const n=targets[0];
      fields[3]=bit(n instanceof HTMLButtonElement);
      fields[4]=bit(n.isConnected);
      fields[5]=bit((n instanceof HTMLButtonElement&&n.disabled)||n.getAttribute("aria-disabled")==="true");
      fields[6]=bit(!!n.closest("[inert]"));
      const r=n.getBoundingClientRect();
      if(![r.left,r.top,r.right,r.bottom,r.width,r.height].every(Number.isFinite))return fields.join("");
      fields[7]=bit(r.width>0&&r.height>0&&n.getClientRects().length>0);
      if(fields[7]!=="1")return fields.join("");
      const exposure=(left,top,right,bottom)=>{
        if(![left,top,right,bottom].every(Number.isFinite))return "x";
        if(right<=left||bottom<=top||Math.min(r.right,right)<=Math.max(r.left,left)||
          Math.min(r.bottom,bottom)<=Math.max(r.top,top))return "0";
        return r.left>=left&&r.top>=top&&r.right<=right&&r.bottom<=bottom?"2":"1";
      };
      const v=window.visualViewport;
      fields[8]=exposure(Math.max(0,v?.offsetLeft??0),Math.max(0,v?.offsetTop??0),
        Math.min(window.innerWidth,(v?.offsetLeft??0)+(v?.width??window.innerWidth)),
        Math.min(window.innerHeight,(v?.offsetTop??0)+(v?.height??window.innerHeight)));
      if(body&&body.contains(n)){
        const box=body.getBoundingClientRect(),left=box.left+body.clientLeft,top=box.top+body.clientTop;
        fields[9]=exposure(left,top,left+body.clientWidth,top+body.clientHeight);
      }
      const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
      fields[10]=bit(!!hit&&n.contains(hit));
      return fields.join("");
    });
    return typeof value==="string"&&/^[012x]{13}$/.test(value)?value:"xxxxxxxxxxxxx";
  }catch{return "xxxxxxxxxxxxx";}
}
// Diagnostic only. Retain the exact physical menu, More button and launcher in
// an ephemeral page handle; never retarget, intercept, cancel or replay input.
// A bounded finite event trace cannot establish that React accepted a destination.
async function beginLandscapeMoreTrace(page){
  try{
    return await page.evaluateHandle(()=>{
      const menus=document.querySelectorAll('[data-testid="landscape-workspace-menu"][data-state="open"]');
      const launchers=document.querySelectorAll('[data-testid="mobile-workspace-menu"]');
      const menu=menus.length===1?menus[0]:null;
      const targets=menu?.querySelectorAll('[data-testid="landscape-menu-more"]');
      const more=targets?.length===1?targets[0]:null;
      const launcher=launchers.length===1?launchers[0]:null;
      if(!(menu instanceof HTMLElement)||!(more instanceof HTMLButtonElement)||
          !(launcher instanceof HTMLButtonElement)||!menu.isConnected||!more.isConnected||!launcher.isConnected){
        return {finish:()=>({events:"unavailable",closeReason:"unavailable"})};
      }
      const root=launcher.closest('[data-testid="workspace-view"]');
      const serial=menu.getAttribute("data-landscape-menu-epoch");
      const reasons=["scope","initial-frame","initial-target","refresh-frame","refresh-target",
        "base-orientation","base-bounds","base-safety","action-safety","action-paint","accepted","generic",
        "explicit-close","escape","outside-pointer","outside-focus","unknown"];
      const readCloseReason=()=>{
        if(!root||typeof serial!=="string"||!/^[1-9][0-9]{0,15}$/.test(serial)||
            !Number.isSafeInteger(Number(serial)))return "unavailable";
        const value=root.getAttribute("data-landscape-close-receipt");
        const prefix=serial+":";
        if(typeof value!=="string"||value.length>80||!value.startsWith(prefix))return "unavailable";
        const receipt=value.slice(prefix.length);
        if(receipt==="open")return receipt;
        const overflow=receipt.endsWith("!");
        const ordered=(overflow?receipt.slice(0,-1):receipt).split(",");
        return ordered.length>=1&&ordered.length<=3&&(!overflow||ordered.length===3)&&
          new Set(ordered).size===ordered.length&&ordered.every(reason=>reasons.includes(reason))?receipt:"unavailable";
      };
      // Only the original captured ticket's reset marker can admit its later
      // diagnostic receipt. A replacement ticket or a missing root stays unknown.
      const initialReceipt=readCloseReason();
      const readFrameReceipt=()=>{
        if(!root?.isConnected||typeof serial!=="string"||!/^[1-9][0-9]{0,15}$/.test(serial)||!Number.isSafeInteger(Number(serial)))return "unavailable";
        const roots=document.querySelectorAll('[data-testid="workspace-view"]');
        if(roots.length!==1||roots[0]!==root)return "unavailable";
        const value=root.getAttribute("data-landscape-frame-receipt"),prefix=serial+":";
        return typeof value==="string"&&value.length<=300&&value.startsWith(prefix)?value.slice(prefix.length):"unavailable";
      };
      const initialFrameReceipt=readFrameReceipt();
      const bit=v=>v?"1":"0";
      // Exact retained physical menu: q=open/qualified, o=open/unqualified,
      // c=closed/connected, d=detached, r=replaced, x=other/ambiguous.
      // Remaining state digits: open More destination count (2 means many),
      // original button connected, original launcher connected.
      const state=()=>{
        const current=document.querySelectorAll('[data-testid="landscape-workspace-menu"]');
        let phase="x";
        if(current.length===1&&current[0]!==menu)phase="r";
        else if(!menu.isConnected&&current.length===0)phase="d";
        else if(menu.isConnected&&current.length===1&&current[0]===menu){
          const open=menu.getAttribute("data-state");
          if(open==="open")phase=menu.getAttribute("data-landscape-menu-qualified")==="true"?"q":"o";
          else if(open==="closed")phase="c";
        }
        const destination=Math.min(2,document.querySelectorAll('[data-slot="dialog-content"][data-state="open"][data-more-menu-epoch]').length);
        return phase+destination+bit(more.isConnected)+bit(launcher.isConnected);
      };
      const initial=state(),records=[];
      let last=initial,overflow=false,stopped=false,observer=null,observations=0;
      const kinds={pointerdown:"d",pointerup:"u",click:"c",focusin:"f"};
      const classify=target=>{
        if(!(target instanceof Node))return ["x","x"];
        const connected=bit(target.isConnected);
        if(more.contains(target))return ["m",connected];
        if(launcher.contains(target))return ["l",connected];
        if(menu.contains(target))return ["i",connected];
        return [target.isConnected?"f":"d",connected];
      };
      const add=record=>{
        if(stopped)return;
        if(records.length>=24){overflow=true;detach();return;}
        records.push(record);
      };
      const available=()=>{
        if(stopped)return false;
        if(++observations<=128)return true;
        overflow=true;detach();return false;
      };
      const observe=(event,phase)=>{
        if(!available())return;
        const kind=kinds[event.type];
        if(!kind)return;
        const [target,connected]=classify(event.target);
        add(kind+phase+target+connected+state()+bit(event.isTrusted)+bit(event.defaultPrevented));
      };
      const capture=event=>observe(event,"c"),bubble=event=>observe(event,"b");
      const detach=()=>{
        if(stopped)return;
        stopped=true;
        for(const type of Object.keys(kinds)){
          document.removeEventListener(type,capture,true);
          document.removeEventListener(type,bubble,false);
        }
        observer?.disconnect();
      };
      try{
        for(const type of Object.keys(kinds)){
          document.addEventListener(type,capture,{capture:true,passive:true});
          document.addEventListener(type,bubble,{passive:true});
        }
        observer=new MutationObserver(()=>{
          if(!available())return;
          const next=state();
          if(next!==last){last=next;add("sxxx"+next+"xx");}
        });
        observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,
          attributeFilter:["data-state","data-landscape-menu-qualified","data-testid","data-more-menu-epoch"]});
      }catch{detach();return {finish:()=>({events:"unavailable",closeReason:"unavailable"})};}
      return {finish:()=>{
        detach();
        return {events:initial+state()+bit(overflow)+"-"+records.join(""),
          closeReason:initialReceipt==="open"?readCloseReason():"unavailable",
          frameReceipt:initialReceipt==="open"&&initialFrameReceipt===""?readFrameReceipt():"unavailable"};
      }};
    });
  }catch{return null;}
}
async function finishLandscapeMoreTrace(handle){
  const unavailable={events:"unavailable",closeReason:"unavailable",frameReceipt:"unavailable"};
  if(!handle)return unavailable;
  try{
    const value=await handle.evaluate(trace=>trace.finish());
    // Fixed grammar, at most 24 records of ten characters and 128 observations; no raw text, DOM
    // attributes, paths, timings, coordinates or actionability error strings.
    const events=typeof value?.events==="string"&&/^[qocdrx][012][01]{2}[qocdrx][012][01]{2}[01]-(?:[ducf][cb][mlifdx][01x][qocdrx][012][01]{2}[01]{2}|sxxx[qocdrx][012][01]{2}xx){0,24}$/.test(value.events)
      ?value.events:"unavailable";
    // Independently validate the bounded ordered vocabulary and overflow marker.
    // Never emit the ticket serial or an unchecked root attribute.
    const validateCloseReceipt=receipt=>{
      if(typeof receipt!=="string"||receipt.length>60)return false;
      if(receipt==="open")return true;
      const overflow=receipt.endsWith("!");
      const ordered=(overflow?receipt.slice(0,-1):receipt).split(",");
      return ordered.length>=1&&ordered.length<=3&&(!overflow||ordered.length===3)&&
        new Set(ordered).size===ordered.length&&ordered.every(reason=>
          /^(?:scope|initial-frame|initial-target|refresh-frame|refresh-target|base-orientation|base-bounds|base-safety|action-safety|action-paint|accepted|generic|explicit-close|escape|outside-pointer|outside-focus|unknown)$/.test(reason));
    };
    const closeReason=validateCloseReceipt(value?.closeReason)?value.closeReason:"unavailable";
    const validateFrameReceipt=receipt=>{
      if(typeof receipt!=="string"||receipt.length>280||!receipt)return false;
      const records=receipt.split(";");
      if(records.length>2)return false;
      const seen=new Set();
      for(const record of records){
        const parts=record.split(",");
        if(parts.length!==9)return false;
        const [phase,bounds,frame,fit,collisions,presentation,hidden,portals,avatars]=parts;
        if(!/^(refresh|base)$/.test(phase)||seen.has(phase)||
            !/^(capability|nonfinite|width|height|width-height|ready)$/.test(bounds)||
            !/^(unchecked|foreign-dialog|critical-count|critical-nonfinite|preferred-invalid|preferred-outside|preferred-obstacle)$/.test(frame)||
            !/^(unchecked|alternate|none)$/.test(fit)||!/^(0|[1-9]|[1-5][0-9]|6[0-3])$/.test(collisions)||
            !/^(launcher|strip|floating-avatar|more-fallback|floating-conversation|floating-conversation-fallback|unknown)$/.test(presentation)||
            !/^(hidden|visible|unknown)$/.test(hidden)||!/^[012]$/.test(portals)||!/^[012]$/.test(avatars)||
            (portals!=="1"&&avatars!=="0"))return false;
        if(bounds!=="ready"){
          if(frame!=="unchecked"||fit!=="unchecked"||collisions!=="0")return false;
        }else{
          if(phase==="base"||frame==="unchecked")return false;
          const preferred=frame.startsWith("preferred-");
          if(preferred?(fit!=="alternate"&&fit!=="none"):fit!=="unchecked")return false;
        }
        if(phase==="base"&&!closeReason.split(/[!,]/).includes("base-bounds"))return false;
        if(phase==="refresh"&&!closeReason.split(/[!,]/).includes("refresh-frame"))return false;
        seen.add(phase);
      }
      return true;
    };
    const frameReceipt=validateFrameReceipt(value?.frameReceipt)?value.frameReceipt:"unavailable";
    return {events,closeReason,frameReceipt};
  }catch{return unavailable;}
  finally{try{await handle.dispose();}catch{}}
}
async function checkedLandscapeMore(page,more){
  const trace=await beginLandscapeMoreTrace(page);
  const before=await landscapeMoreObservation(page);
  let failed=false;
  try{await checkedBackStep("back-menu-more-action",()=>activate(more));}
  catch(error){
    failed=true;
    const after=await landscapeMoreObservation(page);
    const code=error instanceof Assertion&&error.message==="control"?"control":"action";
    throw new Assertion("back-menu-more-"+code+"-b"+before+"-a"+after);
  }finally{
    const diagnostic=await finishLandscapeMoreTrace(trace);
    if(failed){
      console.error("[browser-back-navigation] more-event-trace="+diagnostic.events);
      console.error("[browser-back-navigation] more-close-receipt="+diagnostic.closeReason);
      console.error("[browser-back-navigation] more-frame-receipt="+diagnostic.frameReceipt);
    }
  }
}
async function checkedMoreBack(page){
  try{
    await activate(page.getByRole("dialog",{name:"More",exact:true}).getByTestId("more-back"));
  }catch(error){
    if(error instanceof Assertion)throw error;
    // One terminal read only, no new wait or click. Never retain text, geometry or errors.
    let reason="back-more-destination-action";
    try{
      reason=await page.evaluate(()=>{
        const open=document.querySelectorAll('[data-slot="dialog-content"][data-state="open"]');
        const more=document.querySelectorAll('[data-slot="dialog-content"][data-state="open"][data-more-menu-epoch]');
        if(more.length===1){
          const targets=more[0].querySelectorAll('[data-testid="more-back"]');
          return targets.length===1?"back-more-present-action-failed":"back-more-target-not-unique";
        }
        if(more.length>1)return "back-more-dialog-not-unique";
        if(document.querySelector('[data-testid="landscape-workspace-menu"][data-state="open"]'))return "back-landscape-menu-still-open";
        if(open.length)return "back-other-dialog-open";
        if(!document.querySelector('[data-testid="workspace-view"]'))return "back-workspace-no-longer-present";
        return document.querySelector('[data-testid="app-notice"]')?"back-more-absent-notice-present":"back-more-absent";
      });
    }catch{}
    throw new Assertion(reason);
  }
}
async function goBack(page,name){
  if(name==="direct"){
    await checkedBackStep("back-direct-action",()=>activate(page.getByTestId("workspace-header").getByRole("button",{name:"Back to library",exact:true})));
  }else{
    await checkedBackStep("back-menu-launcher-action",()=>activate(page.getByTestId("mobile-workspace-menu")));
    const menu=page.locator('[data-testid="landscape-workspace-menu"][data-landscape-menu-qualified="true"]');
    const more=menu.getByTestId("landscape-menu-more");
    // Only observe the actual current menu while its paint receipt matures.
    // No repeated launch or destination clicks, including on failure.
    let ready=false;
    for(let attempt=0;attempt<40;attempt++){
      ready=await checkedBackStep("back-menu-read",()=>page.evaluate(()=>{
        const menus=document.querySelectorAll('[data-testid="landscape-workspace-menu"][data-landscape-menu-qualified="true"]');
        if(menus.length!==1)return false;
        const targets=menus[0].querySelectorAll('[data-testid="landscape-menu-more"]');
        if(targets.length!==1)return false;
        const n=targets[0];
        return n instanceof HTMLButtonElement&&n.isConnected&&!n.disabled&&n.getAttribute("aria-disabled")!=="true"&&
          !n.closest("[inert]")&&menus[0].getClientRects().length>0&&n.getClientRects().length>0;
      }));
      if(ready===true)break;
      if(attempt<39)await new Promise(resolve=>setTimeout(resolve,25));
    }
    need(ready===true,"landscape-menu-not-qualified");
    await checkedLandscapeMore(page,more);
    await checkedMoreBack(page);
  }
  await checkedBackStep("back-library-visibility",()=>page.getByTestId("library-view").waitFor({state:"visible"}));
  need(await checkedBackStep("back-workspace-count",()=>page.getByTestId("workspace-view").count())===0,"workspace-retained");
  need(await checkedBackStep("back-dialog-count",()=>page.getByRole("dialog").count())===0,"back-modal-trap");
  await checkedBackStep("back-tab-action",()=>page.keyboard.press("Tab"));
  need(await checkedBackStep("back-focus-read",()=>page.evaluate(()=>{const n=document.activeElement;return n instanceof HTMLElement&&!!n.closest('[data-testid="library-view"]')&&n.getClientRects().length>0&&!n.closest('[inert]');})),"back-keyboard-focus");
}
async function runCell(browser,origin,commit,size){
  cell=size.name;stage="open";
  const {ctx,page,safe}=await openSurface(browser,origin,commit,{width:size.width,height:size.height});
  let physical=null;
  try{
    const empty=await authority(page);need(empty.books.length===0,"nonempty-profile");
    stage="seed";const ids=await seed(page);
    await page.reload();await page.getByTestId("library-view").waitFor({state:"visible"});
    const initial=await authority(page,ids.bookId),prior=initial.detail.chapters[0];
    need(same(initial.library,empty.library)&&initial.detail.book.title===TITLE&&prior.id===ids.chapterId&&prior.title===CHAPTER&&
      prior.content===BEFORE&&Number.isSafeInteger(prior.version)&&prior.version>=1&&hex(prior.hash),"seed-shape");
    await openCard(page);await exactEditor(page,BEFORE,ids.chapterId,CHAPTER,"initial-editor");
    const editor=page.getByTestId("manuscript-text");physical=await editor.elementHandle();need(physical,"editor-owner");
    stage="held-ack";await installHeldAck(page,ids.bookId,prior,AFTER);
    await activate(editor.locator(".cm-line").first());await page.keyboard.press("Control+End");
    await page.keyboard.insertText(AFTER.slice(BEFORE.length));
    await page.waitForFunction(({node,body})=>node.isConnected&&document.querySelector('[data-testid="manuscript-text"]')===node&&
      Reflect.get(node,"value")===body&&document.querySelector('[data-testid="save-status"]')?.getAttribute("aria-label")==="Unsaved changes",
      {node:physical,body:AFTER});
    await page.keyboard.press("Control+s");
    await waitRead(page,()=>{const a=window.backTrialAck?.read();return a?.integrity===true&&!a.violation&&a.calls===1&&a.ready===true&&
      !a.released&&a.delivered===0&&document.querySelector('[data-testid="save-status"]')?.getAttribute("aria-label")==="Saving…";},null,"held-real-ack");
    const held=await page.evaluate(()=>window.backTrialAck.read());
    const persisted=await authority(page,ids.bookId),saved=persisted.detail.chapters[0];
    const stableChapter=c=>Object.fromEntries(Object.entries(c).filter(([k])=>!["content","version","hash","wordCount","updatedAt"].includes(k)));
    need(saved.id===prior.id&&saved.content===AFTER&&saved.version===prior.version+1&&saved.hash===held.receipt.hash&&hex(saved.hash)&&
      saved.hash!==prior.hash&&same(stableChapter(saved),stableChapter(prior))&&same(persisted.library,initial.library)&&
      same(persisted.detail.book,initial.detail.book)&&saved.wordCount===AFTER.trim().split(/\s+/u).length&&
      same(persisted.books,[{...initial.books[0],wordCount:saved.wordCount}]),"held-real-persisted");
    stage="back";await goBack(page,size.name);
    need(await physical.evaluate(n=>!n.isConnected),"old-editor-connected");
    stage="rapid-reopen";await openCard(page);await exactEditor(page,AFTER,ids.chapterId,CHAPTER,"rapid-reopen-editor");
    need(await page.evaluate(()=>{const a=window.backTrialAck.read();return a.calls===1&&a.ready&&!a.released&&a.delivered===0&&!a.violation&&a.integrity;}),"rapid-reopen-before-release");
    stage="release";need(await page.evaluate(()=>window.backTrialAck.release()===true),"release");
    await waitRead(page,()=>{const a=window.backTrialAck?.read();return a?.integrity===true&&a.calls===1&&a.ready&&a.released&&a.delivered===1&&!a.violation;},null,"delivered-real-ack");
    await exactEditor(page,AFTER,ids.chapterId,CHAPTER,"reopened-editor-after-ack");
    need(same(await authority(page,ids.bookId),persisted),"after-ack-persistence");
    await goBack(page,size.name);
    need(await page.evaluate(()=>{const a=window.backTrialAck.read();return a.calls===1&&a.delivered===1&&!a.violation&&a.integrity;}),"duplicate-save");
    stage="cold";await page.reload();await page.getByTestId("library-view").waitFor({state:"visible"});
    need(await buildIdentity(page,commit)&&await page.evaluate(()=>window.backTrialAudioDenied===true),"cold-admission");
    need(same(await authority(page,ids.bookId),persisted),"cold-persistence");
    await openCard(page);await exactEditor(page,AFTER,ids.chapterId,CHAPTER,"cold-editor");
    safe();
    return {cell:size.name,width:size.width,height:size.height,route:size.name,heldRealCheckedAck:true,rapidReopen:true,cold:true,
      beforeVersion:prior.version,afterVersion:saved.version,beforeHash:prior.hash,afterHash:saved.hash,chapterIdDigest:sha256(saved.id)};
  }finally{
    // No fake release upon failure; closing the isolated context retires its held promise.
    if(physical)await physical.dispose().catch(()=>{});
    await ctx.close();safe();
  }
}
async function main(){
  need(process.argv.length===2,"arguments");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}"),clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  need(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean(),"source");
  const code=await readFile(join(root,SCRIPT)),blob=createHash("sha1").update("blob "+code.length+"\0").update(code).digest("hex");
  need(blob===git("rev-parse","HEAD:"+SCRIPT),"script");
  const lock=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild(),server=serveCapture(build.assets);
  let browser,deadline,timedOut=false,receipt;
  try{
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    const origin="http://127.0.0.1:"+server.address().port;
    browser=await chromium.launch({args:["--disable-background-networking"],timeout:30000});
    deadline=setTimeout(()=>{timedOut=true;void browser.close().catch(()=>{});},180000);deadline.unref();
    const cells=[];
    for(const size of sizes)cells.push(await runCell(browser,origin,commit,size));
    stage="custody";need(cells.length===2&&!timedOut&&clean()&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&
      sha256(await readFile(join(root,"bun.lock")))===lock&&sha256(await readFile(join(root,SCRIPT)))===sha256(code)&&
      (await captureBuild()).digest===build.digest,"source-changed");
    receipt={status:"passed",commit,tree,lockSha256:lock,buildSha256:build.digest,browserVersion:browser.version(),cells,
      notRun:["Real storage refusal or loss before host commit","Native device","Provider or audio","Actual geometry screenshots"]};
  }catch(error){failureStage=stage;throw error;}
  finally{stage="cleanup";if(deadline)clearTimeout(deadline);try{await browser?.close();}finally{if(server.listening)await new Promise(resolve=>server.close(resolve));}}
  need(receipt&&!timedOut,"receipt");console.log("[browser-back-navigation] "+JSON.stringify(receipt));
}
main().catch(error=>{
  const where=stages.includes(failureStage)?failureStage:stages.includes(stage)?stage:"admission";
  const reason=error instanceof Assertion&&/^[a-z0-9-]{1,64}$/.test(error.message)?error.message:"unknown";
  console.error("[browser-back-navigation] failed cell="+(["direct","compact"].includes(cell)?cell:"none")+" stage="+where+" reason="+reason);
  process.exitCode=1;
});
