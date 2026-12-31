#!/usr/bin/env node
// Separate synthetic input qualification. The strict first-run pack is not invoked or changed.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { chromium } from "playwright";
import { PNG } from "pngjs";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),dist=join(root,"apps/web/dist");
const sha256=b=>createHash("sha256").update(b).digest("hex");
const git=(...a)=>execFileSync("git",a,{cwd:root,encoding:"utf8"}).trim();
const TYPES={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8"};
const sizes=[{width:320,height:568},{width:393,height:852},{width:568,height:320}],themes=["light","dark"];
const phases=["touch-initial","touch-exposed","touch-opened","keyboard-initial","keyboard-focused","keyboard-opened"];
const paths=["scripts/jmc242-library-input-capture.mjs","scripts/jmc242-library-input-verify.mjs",".github/workflows/jmc242-library-input-capture.yml","scripts/visual-check.mjs","scripts/jmc242-library-first-run-capture.mjs","scripts/jmc242-library-first-run-verify.mjs",".github/workflows/jmc242-library-first-run-capture.yml","apps/web/src/main.tsx","apps/web/src/WebWelcome.tsx","apps/web/src/PreAppTheme.tsx","apps/web/src/runtime/browser-api.ts","apps/web/src/runtime/browser-libraries.ts","apps/web/src/storage/capabilities.ts","apps/web/src/storage/indexeddb.ts","apps/web/src/storage/opfs.ts","packages/app/src/App.tsx","packages/app/src/views/LibraryView.tsx","packages/app/src/views/WorkspaceView.tsx","packages/app/src/components/ManuscriptEditor.tsx","packages/app/src/components/inline-editor/InlineTextSurface.tsx","packages/app/src/components/inline-editor/editor.ts","packages/core/src/library/service.ts","packages/core/src/schema.ts","packages/core/src/markdown.ts","packages/ui/src/components/button.tsx","packages/ui/src/styles/base.css","bun.lock"];
const COUNT=6, MAX_PANS=8, MOVES=8, MAX_TABS=48;
const title=i=>`Synthetic input book ${i+1}`,chapterTitle=i=>`Synthetic chapter ${i+1}`,sentinel=i=>`Synthetic input passage ${i+1} remains unchanged.`;
const scope="synthetic web Chromium trusted CDP touch pan/tap and native browser keyboard; physical device, native, contrast-general, provider, real author data and destructive actions NOT_RUN";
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

const targetReasons=new Set(["target-count","target-handle","target-owner","target-identity","first-scroll-owner","first-scroll-fit","first-scroll-height","first-scroll-width","first-scroll-horizontal","first-scroll-capacity","first-scroll-projection","first-scroll-point","first-scroll-changed","first-scroll-wheel","target-box-no-view","target-box-width","target-box-height","target-box-left","target-box-top","target-box-right","target-box-bottom","ancestor-style","ancestor-overflow","ancestor-clip","target-hit","pan-span","pan-initial-lane","pan-path-lane","pan-initial-state","pan-prestate","pan-event-limit","pan-event-trust","pan-event-click","pan-event-touch","pan-event-owner","pan-event-start","pan-event-move","pan-event-end","pan-event-position","pan-event-hit","pan-events-shape","pan-no-advance","pan-frame-limit","pan-detached","pan-timeout","pan-translation","pan-not-below","pan-budget"]);
class LibraryRefusal extends Error {}
const need = (value) => { if (!value) throw new LibraryRefusal("check"); };

async function target(locator, disabled = false, card = false, retained = null) {
  if(await locator.count()!==1)throw new LibraryRefusal("target-count");
  const handle = await locator.elementHandle();
  if(!handle)throw new LibraryRefusal("target-handle");
  if(retained&&!await handle.evaluate((node,expected)=>node===expected,retained)){await handle.dispose();throw new LibraryRefusal("target-identity");}
  const proof = await handle.evaluate((node, {disabled,card}) => {
    if (!(node instanceof HTMLButtonElement) || !node.isConnected || node.disabled !== disabled || node.closest('[inert],[aria-hidden="true"]')) return "target-owner";
    const r = node.getBoundingClientRect(), v = node.ownerDocument.defaultView;
    const b = {x:r.x,y:r.y,width:r.width,height:r.height};
    if(!v)return "target-box-no-view";
    if(r.width<44)return "target-box-width";
    if(r.height<44)return "target-box-height";
    if(r.left<0)return "target-box-left";
    if(r.top<0)return "target-box-top";
    if(r.right>v.innerWidth)return "target-box-right";
    if(r.bottom>v.innerHeight)return "target-box-bottom";
    let left=0,top=0,right=v.innerWidth,bottom=v.innerHeight;
    for (let a = node; a; a = a.parentElement) {
      const css = v.getComputedStyle(a);
      if (css.display === "none" || css.visibility !== "visible" || Number(css.opacity) !== (a === node && disabled ? 0.4 : 1) ||
          css.transform !== "none" || css.translate !== "none" || css.rotate !== "none" || css.scale !== "none" || css.clipPath !== "none" || css.maskImage !== "none") return "ancestor-style";
      if (a === node) continue;
      const ar = a.getBoundingClientRect();
      for (const [direction, axis, low, high, start, extent] of [["x",css.overflowX,r.left,r.right,ar.left+a.clientLeft,a.clientWidth],["y",css.overflowY,r.top,r.bottom,ar.top+a.clientTop,a.clientHeight]]) {
        if (!["visible","hidden","clip","auto","scroll"].includes(axis)) return "ancestor-overflow";
        if(axis!=="visible"){
          if(low<start||high>start+extent)return "ancestor-clip";
          if(direction==="x"){left=Math.max(left,start);right=Math.min(right,start+extent);}
          else{top=Math.max(top,start);bottom=Math.min(bottom,start+extent);}
        }
      }
    }
    // Interior quarter points avoid rejecting legitimate rounded native corners.
    // Cards have a distinct sibling Manage overlay; keep its protected lane separate.
    const points = card ? [[.25,.25],[.5,.5],[.25,.75],[.75,.75],[.2,.5]] :
      [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]];
    const css = v.getComputedStyle(node);
    const hits = points.map(([x,y]) => node.contains(node.ownerDocument.elementFromPoint(r.left+r.width*x,r.top+r.height*y)));
    if (disabled ? (css.pointerEvents !== "none" || hits.some(Boolean)) : (css.pointerEvents !== "auto" || !hits.every(Boolean))) return "target-hit";
    return { ...b, disabled, hit: hits.every(Boolean), hits, opacity:Number(css.opacity), pointerEvents:css.pointerEvents, clip:true,
      clipRect:{x:left,y:top,width:right-left,height:bottom-top},native:true, focus:node.ownerDocument.activeElement===node,
      visibleFocus:node.matches(":focus-visible"), cue:css.backgroundImage!=="none", outline:css.outlineStyle!=="none" && css.outlineWidth!=="0px" };
  }, {disabled,card});
  if (typeof proof==="string"||!proof) { await handle.dispose(); throw new LibraryRefusal(targetReasons.has(proof)?proof:"check"); }
  return {handle,proof};
}
async function firstCardSample(main,card,owner){
  const result=await main.evaluate((main,{card,owner})=>{
    if(!(main instanceof HTMLElement)||!(card instanceof HTMLButtonElement)||!main.isConnected||!card.isConnected||
      !main.matches("main.thin-scroll")||card.closest("main")!==main||card.disabled||
      !(owner instanceof HTMLElement)||!owner.isConnected||main.closest('[data-testid="library-view"]')!==owner||
      document.querySelector('[data-testid="library-view"]')!==owner||document.querySelectorAll('[data-testid="library-view"]').length!==1||
      owner.querySelectorAll("main.thin-scroll").length!==1||owner.querySelector("main.thin-scroll")!==main||
      main.closest('[inert],[aria-hidden="true"]')||card.closest('[inert],[aria-hidden="true"]'))return "first-scroll-owner";
    const style=getComputedStyle(main),m=main.getBoundingClientRect(),r=card.getBoundingClientRect();
    const port={x:m.x+main.clientLeft,y:m.y+main.clientTop,width:main.clientWidth,height:main.clientHeight};
    const box={x:r.x,y:r.y,width:r.width,height:r.height};
    const top=main.scrollTop,max=main.scrollHeight-main.clientHeight;
    if(!["auto","scroll"].includes(style.overflowY)||style.scrollBehavior!=="auto"||main.scrollLeft!==0||
      ![...Object.values(port),...Object.values(box),top,max].every(Number.isFinite)||
      port.x<0||port.y<0||port.width<=0||port.height<=0||port.x+port.width>innerWidth||port.y+port.height>innerHeight||
      box.width<44||box.height<44||top<0||max<0||top>max)return "first-scroll-fit";
    if(box.height>port.height)return "first-scroll-height";
    if(box.width>port.width)return "first-scroll-width";
    if(box.x<port.x||box.x+box.width>port.x+port.width)return "first-scroll-horizontal";
    return {port,card:box,top,max};
  },{card,owner});
  if(typeof result==="string")throw new LibraryRefusal(targetReasons.has(result)?result:"first-scroll-fit");
  return result;
}

// Setup alone uses the real browser storage bridge. Measured navigation never calls an
// app action or writes a scroll/focus property from evaluate.
async function seed(page){
  const ids=await page.evaluate(async ({count})=>{
    if(window.studio?.platform!=="web")return null;
    const initial=await window.studio.books.listWithIssues();
    if(!initial.ok||initial.data.books.length||initial.data.bookReadIssues.length)return null;
    const ids=[];
    for(let i=0;i<count;i++){
      const book=await window.studio.books.create({title:`Synthetic input book ${i+1}`,description:`Synthetic input fixture ${i+1}.`});
      if(!book.ok)return null;
      const chapter=await window.studio.chapters.create(book.data.id,{title:`Synthetic chapter ${i+1}`});
      if(!chapter.ok)return null;
      const saved=await window.studio.chapters.save({bookId:book.data.id,chapterId:chapter.data.id,
        baseVersion:chapter.data.version,baseHash:chapter.data.hash,content:`Synthetic input passage ${i+1} remains unchanged.\n`});
      if(!saved.ok||saved.data.status!=="saved")return null;
      ids.push({bookId:book.data.id,chapterId:chapter.data.id});
    }
    return ids;
  },{count:COUNT});
  need(Array.isArray(ids)&&ids.length===COUNT&&new Set(ids.map(x=>x.bookId)).size===COUNT&&new Set(ids.map(x=>x.chapterId)).size===COUNT);
  return ids;
}
async function books(page,ids){
  const records=await page.evaluate(async ids=>{
    if(window.studio?.platform!=="web")return null;
    const list=await window.studio.books.listWithIssues();
    if(!list.ok||list.data.bookReadIssues.length||list.data.books.length!==ids.length)return null;
    const results=[];
    for(const id of ids){
      if(list.data.books.filter(b=>b.id===id.bookId).length!==1)return null;
      const opened=await window.studio.books.open(id.bookId);
      if(!opened.ok||opened.data.chapterReadIssues.length||opened.data.chapters.length!==1)return null;
      const chapter=opened.data.chapters[0],book=opened.data.book;
      if(book.id!==id.bookId||chapter.id!==id.chapterId)return null;
      results.push({book,chapter});
    }
    return results;
  },ids);
  need(Array.isArray(records)&&records.length===COUNT);
  return records.map(({book,chapter},i)=>{
    need(book.id===ids[i].bookId&&chapter.id===ids[i].chapterId&&book.title===title(i)&&book.description===`Synthetic input fixture ${i+1}.`&&
      chapter.title===chapterTitle(i)&&chapter.content===sentinel(i)+"\n"&&Number.isSafeInteger(chapter.version)&&chapter.version>=1&&
      /^[0-9a-f]{64}$/.test(chapter.hash)&&Number.isFinite(Date.parse(book.createdAt))&&Number.isFinite(Date.parse(book.updatedAt)));
    return {bookId:book.id,chapterId:chapter.id,createdAt:book.createdAt,updatedAt:book.updatedAt,
      version:chapter.version,hash:chapter.hash,bookDigest:sha256(JSON.stringify(book)),chapterDigest:sha256(JSON.stringify(chapter)),bodyDigest:sha256(chapter.content)};
  });
}
async function waitUnique(locator){
  await locator.waitFor({state:"visible",timeout:10000});need(await locator.count()===1);
}
const inside=s=>s.card.y>=s.port.y&&s.card.y+s.card.height<=s.port.y+s.port.height;
function cuePixel(png,cue){
  const {x,y,width,height}=cue.box,px=Math.floor(x+width/2),py=Math.floor(y+height/2);
  const rgb=(x,y)=>{need(x>=0&&y>=0&&x<png.width&&y<png.height);return [...png.data.subarray((y*png.width+x)*4,(y*png.width+x)*4+4)];};
  const expected=[...cue.color,255];
  need([-4,0,4].every(dx=>same(rgb(px+dx,py),expected))&&!same(rgb(px,Math.floor(y)-2),expected));
}
async function focusCue(handle){
  return handle.evaluate(node=>{
    const s=getComputedStyle(node),r=node.getBoundingClientRect(),v=visualViewport;
    if(!(node instanceof HTMLButtonElement)||document.activeElement!==node||!node.matches(":focus-visible")||
      !v||v.scale!==1||v.offsetLeft!==0||v.offsetTop!==0||s.outlineStyle!=="none"||
      s.backgroundOrigin!=="padding-box"||s.backgroundRepeat!=="no-repeat"||s.backgroundPositionX!=="50%"||
      s.backgroundPositionY!=="calc(100% - 2px)"||!["min(24px, 60%) 3px","min(60%, 24px) 3px"].includes(s.backgroundSize))return null;
    const match=/^linear-gradient\(rgb\((\d+), (\d+), (\d+)\), rgb\((\d+), (\d+), (\d+)\)\)$/.exec(s.backgroundImage);
    if(!match)return null;
    const color=match.slice(1,4).map(Number);
    if(color.some((n,i)=>n<0||n>255||n!==Number(match[i+4])))return null;
    const box={x:r.x+node.clientLeft+(node.clientWidth-24)/2,y:r.y+node.clientTop+node.clientHeight-5,width:24,height:3};
    if(node.clientWidth<40||box.x<r.left||box.y-2<r.top||box.x+24>r.right||box.y+3>r.bottom||
      !node.contains(document.elementFromPoint(box.x+12,box.y+1.5)))return null;
    return {box,color,focusVisible:true,outline:false};
  });
}
async function shot(page,size,theme,name,cue=null){
  need(await page.evaluate(({size,theme})=>document.documentElement.dataset.theme===theme&&innerWidth===size.width&&innerHeight===size.height&&
    visualViewport?.scale===1&&visualViewport.offsetLeft===0&&visualViewport.offsetTop===0,{size,theme}));
  const bytes=await page.screenshot({animations:"disabled",caret:"hide"});
  need(bytes.length<=8*1024*1024&&bytes.length>=33&&bytes.readUInt32BE(16)===size.width&&bytes.readUInt32BE(20)===size.height);
  const png=PNG.sync.read(bytes,{checkCRC:true});need(png.width===size.width&&png.height===size.height);
  if(cue)cuePixel(png,cue);
  return {name,bytes,pixels:sha256(png.data)};
}
async function stablePan(main,before){
  const settled=await main.evaluate((main,before)=>new Promise(resolve=>{
    let last=main.scrollTop,stable=0,frame=0,raf=0;
    const finish=ok=>{clearTimeout(deadline);cancelAnimationFrame(raf);resolve(ok);};
    const deadline=setTimeout(()=>finish("pan-timeout"),5000);
    const sample=()=>{
      if(!main.isConnected){finish("pan-detached");return;}
      if(++frame>120){finish(main.scrollTop>before?"pan-frame-limit":"pan-no-advance");return;}
      const top=main.scrollTop;
      stable=top===last&&top>before?stable+1:0;
      if(stable>=4){finish(true);return;}
      last=top;raf=requestAnimationFrame(sample);
    };
    raf=requestAnimationFrame(sample);
  }),before);
  if(settled!==true)throw new LibraryRefusal(targetReasons.has(settled)?settled:"pan-timeout");
}
// Each real gesture is planned from the current physical card and scrollport.
// Keep the original full-length stroke while the target is still far below.
// Near visibility, aim at the middle of the fitting movement interval rather
// than sweeping the fitting card past the top. No reverse/recovery gesture.
function panPoint(before){
  const x=Math.ceil(before.port.x+4),start=Math.floor(before.port.y+before.port.height-24);
  const maximum=start-Math.ceil(before.port.y+24);
  const low=before.card.y+before.card.height-before.port.y-before.port.height;
  const high=before.card.y-before.port.y;
  if(![maximum,low,high].every(Number.isFinite)||maximum<48||low<=0||high<low||high<48)return null;
  const distance=Math.min(maximum,Math.max(48,Math.floor(low+(high-low)/2)));
  if(distance>high)return null;
  return {x,start,end:start-distance};
}
async function touchPan(session,owner,main,card,before){
  const point=panPoint(before);
  if(!point)throw new LibraryRefusal("pan-span");
  const {x,start,end}=point;
  const ys=Array.from({length:MOVES+1},(_,i)=>Math.round(start+(end-start)*i/MOVES));
  const witness=await main.evaluateHandle((main,{owner,card,x,ys})=>{
    const state={events:[],valid:true,reason:null,cleanup:()=>{}};
    const fail=reason=>{state.valid=false;if(state.reason===null)state.reason=reason;};
    const safe=(node)=>{
      if(!(node instanceof HTMLElement)||!node.isConnected||!main.contains(node)||!main.isConnected||
        !owner.isConnected||main.closest('[data-testid="library-view"]')!==owner||!card.isConnected||card.closest("main")!==main)return false;
      for(let n=node;n&&n!==main;n=n.parentElement){
        if(n.matches("button,input,textarea,select,a,[contenteditable],[role=button]")||
          ["auto","scroll"].includes(getComputedStyle(n).overflowY))return false;
      }
      return true;
    };
    const initial=document.elementFromPoint(x,ys[0]);
    if(!safe(initial)){fail("pan-initial-lane");return state;}
    if(!ys.every(y=>safe(document.elementFromPoint(x,y)))){fail("pan-path-lane");return state;}
    let identifier=null,lastIndex=0,moved=false;
    const onEvent=e=>{
      if(state.events.length>20){fail("pan-event-limit");return;}
      if(!e.isTrusted){fail("pan-event-trust");return;}
      if(e.type==="click"){fail("pan-event-click");return;}
      const touch=e.changedTouches?.[0];
      if(!touch||e.changedTouches.length!==1){fail("pan-event-touch");return;}
      if(e.target!==initial||!safe(initial)){fail("pan-event-owner");return;}
      const index=ys.indexOf(touch.clientY);
      if(e.type==="touchstart"){
        if(state.events.length!==0||index!==0)fail("pan-event-start");
        identifier=touch.identifier;
      }else if(e.type==="touchmove"){
        if(index<=lastIndex)fail("pan-event-move");
        else moved=true;
      }else if(!moved||index<lastIndex||(e.type==="touchend"&&index!==ys.length-1))fail("pan-event-end");
      if(touch.identifier!==identifier||touch.clientX!==x||index<0)fail("pan-event-position");
      else if(!safe(document.elementFromPoint(touch.clientX,touch.clientY)))fail("pan-event-hit");
      lastIndex=index;state.events.push({type:e.type,x:touch.clientX,y:touch.clientY});
    };
    const names=["touchstart","touchmove","touchend","touchcancel","click"];
    for(const name of names)main.addEventListener(name,onEvent,{capture:true,passive:true});
    state.cleanup=()=>{for(const name of names)main.removeEventListener(name,onEvent,true);};
    return state;
  },{owner,card,x,ys});
  try{
    const admission=await witness.evaluate(s=>s.valid&&s.events.length===0?null:s.reason??"pan-initial-state");
    if(admission!==null)throw new LibraryRefusal(targetReasons.has(admission)?admission:"pan-initial-state");
    if(!same(before,await firstCardSample(main,card,owner)))throw new LibraryRefusal("pan-prestate");
    await session.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y:ys[0],id:1}]});
    try{
      for(const y of ys.slice(1)){
        await new Promise(resolve=>setTimeout(resolve,35));
        await session.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y,id:1}]});
      }
    }finally{await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});}
    await stablePan(main,before.top);
    const observed=await witness.evaluate(s=>({events:s.valid?s.events:null,reason:s.reason}));
    const events=observed.events;
    if(!(Array.isArray(events)&&events[0]?.type==="touchstart"&&["touchend","touchcancel"].includes(events.at(-1)?.type)&&
      events.length>=3&&events.length<=MOVES+2&&events.slice(1,-1).every(e=>e.type==="touchmove")))throw new LibraryRefusal(targetReasons.has(observed.reason)?observed.reason:"pan-events-shape");
    const after=await firstCardSample(main,card,owner);
    if(!(after.top>before.top&&same(before.port,after.port)&&after.max===before.max&&same(after.card,{...before.card,y:before.card.y-(after.top-before.top)})))throw new LibraryRefusal("pan-translation");
    return {before,after,events,point:{x,start,end},trusted:true,stable:true};
  }finally{await witness.evaluate(s=>s.cleanup());await witness.dispose();}
}
async function tapCard(session,page,handle,proof){
  const point={x:Math.floor(proof.x+proof.width/2),y:Math.floor(proof.y+proof.height/2)};
  const witness=await handle.evaluateHandle((node,point)=>{
    const state={events:[],valid:true,cleanup:()=>{}};
    if(!node.isConnected||!node.contains(document.elementFromPoint(point.x,point.y))){state.valid=false;return state;}
    const observe=e=>{
      if(state.events.length>=4||!e.isTrusted||!node.contains(e.target)||e.type==="contextmenu"||e.type==="pointercancel"||
        e.clientX!==point.x||e.clientY!==point.y||(e.type!=="click"&&(e.pointerType!=="touch"||!e.isPrimary))){state.valid=false;return;}
      state.events.push(e.type);
    };
    const names=["pointerdown","pointerup","pointercancel","click","contextmenu"];
    for(const name of names)node.addEventListener(name,observe,{capture:true,passive:true});
    state.cleanup=()=>{for(const name of names)node.removeEventListener(name,observe,true);};return state;
  },point);
  try{
    need(await witness.evaluate(s=>s.valid));
    await session.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{...point,id:1}]});
    await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await page.waitForFunction(s=>!s.valid||s.events.includes("click"),witness,{timeout:5000});
    const events=await witness.evaluate(s=>s.valid?s.events:null);
    need(same(events,["pointerdown","pointerup","click"]));
    return {point,events,trusted:true};
  }finally{await witness.evaluate(s=>s.cleanup());await witness.dispose();}
}
async function keyWitness(page){
  return page.evaluateHandle(()=>{
    const state={events:[],valid:true,cleanup:()=>{}};
    const observe=e=>{
      if(!e.isTrusted||e.repeat||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||!["Tab","Enter"].includes(e.key)||
        e.target!==document.activeElement||state.events.length>=2*49){state.valid=false;return;}
      state.events.push([e.type,e.key]);
    };
    for(const name of ["keydown","keyup"])document.addEventListener(name,observe,{capture:true,passive:true});
    state.cleanup=()=>{for(const name of ["keydown","keyup"])document.removeEventListener(name,observe,true);};return state;
  });
}
async function tabToCard(page,card){
  need(await page.evaluate(()=>document.activeElement===document.body));
  const order=await page.evaluateHandle(card=>{
    const nodes=[...document.querySelectorAll("button,input,textarea,select,a[href],[tabindex]")].filter(n=>
      n instanceof HTMLElement&&n.tabIndex>=0&&!n.matches(":disabled")&&!n.closest('[hidden],[inert],[aria-hidden="true"]')&&
      n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible");
    return {nodes,index:nodes.indexOf(card),ordinary:nodes.every(n=>n.tabIndex===0)};
  },card);
  try{
    const count=await order.evaluate(o=>o.ordinary?o.index+1:0);
    need(Number.isSafeInteger(count)&&count>0&&count<=MAX_TABS);
    for(let i=0;i<count;i++){
      await page.keyboard.press("Tab");
      need(await order.evaluate((o,i)=>o.nodes[i]?.isConnected&&document.activeElement===o.nodes[i],i));
    }
    return count;
  }finally{await order.dispose();}
}
// The Library may reveal the actual already-focused card on its next native
// animation frame. Observe that endpoint once, unconditionally before the
// first strict target admission. This never scrolls, focuses, retries or
// accepts a clipped target, and the existing action/cold gates still follow.
async function observeCardFocusFrame(main,card,owner){
  const result=await main.evaluate((main,{card,owner})=>new Promise(resolve=>{
    const doc=main.ownerDocument,view=doc.defaultView;
    if(!view){resolve(false);return;}
    let raf=0,timer=0,done=false,invalid=false,observer=null;
    const inputs=["focusin","focusout","keydown","pointerdown","wheel"];
    const invalidate=()=>{invalid=true;};
    const current=()=>main instanceof HTMLElement&&card instanceof HTMLButtonElement&&owner instanceof HTMLElement&&
      main.isConnected&&card.isConnected&&owner.isConnected&&main.parentElement===owner&&main.matches("main.thin-scroll")&&
      card.matches('button[data-testid="book-card"]')&&card.closest("main")===main&&
      owner.matches('[data-testid="library-view"]')&&document.querySelectorAll('[data-testid="library-view"]').length===1&&
      document.querySelector('[data-testid="library-view"]')===owner&&owner.querySelectorAll("main.thin-scroll").length===1&&
      doc.activeElement===card&&card.matches(":focus-visible")&&!card.disabled&&card.tabIndex>=0&&
      !card.closest('[hidden],[inert],[aria-hidden="true"]');
    const removal=records=>records.some(record=>[...record.removedNodes].some(node=>node===card||node===main||node===owner||node.contains(card)||node.contains(main)||node.contains(owner)));
    const finish=ok=>{
      if(done)return;done=true;view.clearTimeout(timer);view.cancelAnimationFrame(raf);
      for(const input of inputs)doc.removeEventListener(input,invalidate,true);
      observer?.disconnect();resolve(ok);
    };
    try{
      if(!current()){finish(false);return;}
      for(const input of inputs)doc.addEventListener(input,invalidate,{capture:true,passive:true});
      observer=new MutationObserver(records=>{if(removal(records))invalid=true;});
      observer.observe(doc,{subtree:true,childList:true});
      timer=view.setTimeout(()=>finish(false),1000);
      raf=view.requestAnimationFrame(()=>{
        try{finish(!invalid&&!removal(observer.takeRecords())&&current());}catch{finish(false);}
      });
    }catch{finish(false);}
  }),{card,owner});
  need(result===true);
}

// Failure-only witness of the retained physical focus and Library scrollport.
// No second target admission or action. The original refusal remains final.
async function reportKeyboardFocusRefusal(main,card,owner){
  const witness=await main.evaluate((main,{card,owner})=>new Promise(resolve=>{
    let raf=0,timer=0,done=false;
    const finish=value=>{if(done)return;done=true;clearTimeout(timer);cancelAnimationFrame(raf);resolve(value);};
    const read=()=>{
      if(!(main instanceof HTMLElement)||!(card instanceof HTMLButtonElement)||!(owner instanceof HTMLElement)||
        !main.isConnected||!card.isConnected||!owner.isConnected||card.closest("main")!==main||
        main.closest('[data-testid="library-view"]')!==owner||document.activeElement!==card||!card.matches(":focus-visible")||
        main.closest('[inert],[aria-hidden="true"]')||card.closest('[inert],[aria-hidden="true"]'))return null;
      const m=main.getBoundingClientRect(),r=card.getBoundingClientRect(),top=main.scrollTop,max=main.scrollHeight-main.clientHeight;
      const low=m.top+main.clientTop,high=low+main.clientHeight;
      if(![r.top,r.bottom,r.height,low,high,top,max,innerHeight].every(Number.isFinite)||
        r.height<44||main.clientHeight<=0||low<0||high>innerHeight||top<0||max<top)return null;
      return {top,cardTop:r.top,cardBottom:r.bottom,cardHeight:r.height,low,high,max,view:innerHeight};
    };
    try{
      const a=read();if(!a){finish("owner-unknown");return;}
      timer=setTimeout(()=>finish("frame-timeout"),1000);
      raf=requestAnimationFrame(()=>{
        try{
          const b=read();if(!b){finish("owner-changed");return;}
          if(a.low!==b.low||a.high!==b.high||a.max!==b.max||a.view!==b.view||a.cardHeight!==b.cardHeight||
            a.cardTop-(b.top-a.top)!==b.cardTop||a.cardBottom-(b.top-a.top)!==b.cardBottom){finish("geometry-changed");return;}
          const state=x=>x.cardHeight>x.high-x.low?"too-tall":x.cardTop<x.low?"above":x.cardBottom>x.high?"below":"inside";
          const capacity=b.cardBottom>b.high?(b.max-b.top>=b.cardBottom-b.high?"more-room":"insufficient-room"):
            b.cardTop<b.low?(b.top>=b.low-b.cardTop?"more-room":"insufficient-room"):"not-needed";
          finish([state(a),state(b),b.top===a.top?"unchanged":b.top>a.top?"advanced":"reversed",capacity].join(" "));
        }catch{finish("frame-unknown");}
      });
    }catch{finish("frame-unknown");}
  }),{card,owner});
  if(typeof witness==="string"&&/^(?:owner-unknown|owner-changed|frame-timeout|frame-unknown|geometry-changed|(?:too-tall|above|below|inside) (?:too-tall|above|below|inside) (?:unchanged|advanced|reversed) (?:more-room|insufficient-room|not-needed))$/.test(witness)){
    console.error("[library-input-focus-refusal] "+witness);
  }
}

async function observeBookOpen(page,expected){
  return page.evaluateHandle(expected=>{
    const books=window.studio?.books,descriptor=books&&Object.getOwnPropertyDescriptor(books,"open");
    const state={calls:[],chapterIds:[],settled:0,valid:true,cleanup:()=>false};
    if(window.studio?.platform!=="web"||!books||!descriptor||!("value" in descriptor)||typeof descriptor.value!=="function"||!descriptor.writable||!descriptor.configurable){
      state.valid=false;return state;
    }
    const original=descriptor.value;
    const observed=function(id){
      if(state.calls.length>=4||id!==expected.bookId)state.valid=false;
      else state.calls.push(id);
      const result=Reflect.apply(original,this,[id]);
      // Observe the actual returned promise; never replace its result or change the
      // caller's scheduling. No fixture or independent read occurs in this window.
      if(!result||typeof result.then!=="function"){state.valid=false;return result;}
      void result.then(value=>{
        try{
          const book=value.ok?value.data.book:null,chapter=value.ok&&value.data.chapters.length===1?value.data.chapters[0]:null;
          if(!book||book.id!==expected.bookId||!chapter||chapter.id!==expected.chapterId||
            chapter.version!==expected.version||chapter.hash!==expected.hash||chapter.content!==expected.content||
            value.data.chapterReadIssues.length)state.valid=false;
          else state.chapterIds.push(chapter.id);
        }catch{state.valid=false;}finally{state.settled++;}
      },()=>{state.valid=false;state.settled++;});
      return result;
    };
    Object.defineProperty(books,"open",{...descriptor,value:observed});
    state.cleanup=()=>{
      if(window.studio?.books!==books||books.open!==observed)return false;
      Object.defineProperty(books,"open",descriptor);return books.open===original;
    };
    return state;
  },{...expected,content:sentinel(0)+"\n"});
}
async function opened(page,baseline,witness){
  await page.waitForFunction(({title,chapter,sentinel})=>{
    const roots=document.querySelectorAll('[data-testid="workspace-view"]'),root=roots[0];
    if(roots.length!==1||document.querySelector('[data-testid="library-view"]'))return false;
    const editor=root.querySelectorAll('[data-testid="manuscript-text"]'),heading=root.querySelectorAll("header h1"),field=root.querySelector('input[aria-label="Chapter title"]');
    return editor.length===1&&heading.length===1&&heading[0].textContent===title&&field?.value===chapter&&
      editor[0].querySelector(".cm-line")?.textContent===sentinel&&
      [...editor[0].querySelectorAll(".cm-line")].map(n=>n.textContent).join("\n").trim()===sentinel;
  },{title:title(0),chapter:chapterTitle(0),sentinel:sentinel(0)},{timeout:10000});
  await page.waitForFunction(s=>!s.valid||(s.calls.length>0&&s.settled===s.calls.length),witness,{timeout:5000});
  const observed=await witness.evaluate(s=>s.valid?{calls:s.calls,chapterIds:s.chapterIds,settled:s.settled}:null);
  need(observed&&observed.calls.length>0&&observed.calls.length<=4&&observed.settled===observed.calls.length&&
    observed.calls.every(id=>id===baseline.bookId)&&observed.chapterIds.length===observed.calls.length&&observed.chapterIds.every(id=>id===baseline.chapterId));
  return {bookId:observed.calls[0],chapterId:observed.chapterIds[0],openCalls:observed.calls,chapterIds:observed.chapterIds,settled:observed.settled,
    titleDigest:sha256(title(0)),bodyDigest:sha256(sentinel(0)+"\n"),exactWorkspace:true};
}
async function one(browser,origin,size,theme,mode){
  const context=await browser.newContext({viewport:size,colorScheme:theme,deviceScaleFactor:1,serviceWorkers:"block",
    acceptDownloads:false,hasTouch:mode==="touch"});
  const shots=[];let violation=false,stage="admission",session,routeWitness;
  try{
    await context.route("**/*",async r=>{if(new URL(r.request().url()).origin===origin)await r.continue();else{violation=true;await r.abort();}});
    await context.routeWebSocket("**/*",s=>{violation=true;s.close();});
    const page=await context.newPage();page.on("popup",()=>{violation=true;});page.on("download",()=>{violation=true;});
    stage="fixture";await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    const maxTouchPoints=await page.evaluate(()=>navigator.maxTouchPoints);
    need(Number.isSafeInteger(maxTouchPoints)&&(mode==="touch"?maxTouchPoints>0:maxTouchPoints===0));
    await waitUnique(page.getByTestId("web-welcome"));
    const welcome=await target(page.getByTestId("use-browser-storage"));
    await welcome.handle.click({timeout:5000});await welcome.handle.dispose();
    const library=page.getByTestId("library-view");await waitUnique(library);
    const ids=await seed(page);const baseline=await books(page,ids);
    need(baseline.slice(1).every(b=>Date.parse(b.createdAt)>Date.parse(baseline[0].createdAt)&&Date.parse(b.updatedAt)>Date.parse(baseline[0].updatedAt)));
    await page.reload();await waitUnique(library);
    await page.waitForFunction(n=>document.querySelectorAll('[data-testid="book-card"]').length===n,COUNT,{timeout:10000});
    need(same(await books(page,ids),baseline));
    const locator=library.getByTestId("book-card").filter({has:page.getByRole("heading",{name:title(0),exact:true})});
    need(await locator.count()===1&&await library.locator("main.thin-scroll").count()===1);
    const owner=await library.elementHandle(),main=await library.locator("main.thin-scroll").elementHandle(),card=await locator.elementHandle();
    need(owner&&main&&card);
    const before=await firstCardSample(main,card,owner);
    need(before.top===0&&before.max>0&&before.card.y+before.card.height>before.port.y+before.port.height);
    stage="initial";shots.push(await shot(page,size,theme,mode+"-initial"));
    routeWitness=await observeBookOpen(page,baseline[0]);need(await routeWitness.evaluate(s=>s.valid&&s.calls.length===0));
    let touch=[],tap=null,tabs=0,keys=null,cue=null,final,after;
    if(mode==="touch"){
      session=await context.newCDPSession(page);stage="pan";
      // Each bounded gesture must advance a new, actual scroll position. A failed or
      // nonadvancing gesture refuses; no replay, no synthetic scrolling or wheel.
      let current=before;
      for(let budget=0;budget<MAX_PANS&&!inside(current);budget++){
        if(!(current.card.y+current.card.height>current.port.y+current.port.height))throw new LibraryRefusal("pan-not-below");
        const pan=await touchPan(session,owner,main,card,current);touch.push(pan);current=pan.after;
      }
      if(!(touch.length>0&&inside(current)))throw new LibraryRefusal("pan-budget");
      stage="target";const p=await target(locator,false,true,card);final=p.proof;await p.handle.dispose();
      shots.push(await shot(page,size,theme,"touch-exposed"));
      const fresh=await target(locator,false,true,card);need(same(fresh.proof,final));await fresh.handle.dispose();
      after=await firstCardSample(main,card,owner);need(same(after,current));
      need(await routeWitness.evaluate(s=>s.valid&&s.calls.length===0));
      stage="tap";tap=await tapCard(session,page,card,final);
    }else{
      stage="tab";const witness=await keyWitness(page);
      try{
        tabs=await tabToCard(page,card);
        stage="focus-frame";await observeCardFocusFrame(main,card,owner);
        const endpoint=await firstCardSample(main,card,owner);
        stage="focus";
        try{
          const p=await target(locator,false,true,card);final=p.proof;await p.handle.dispose();
        }catch(error){
          if(error instanceof LibraryRefusal&&["target-box-top","target-box-bottom","ancestor-clip"].includes(error.message)){
            try{await reportKeyboardFocusRefusal(main,card,owner);}catch{console.error("[library-input-focus-refusal] frame-unknown");}
          }
          throw error;
        }
        cue=await focusCue(card);need(cue&&final.focus&&final.visibleFocus&&!final.outline);
        shots.push(await shot(page,size,theme,"keyboard-focused",cue));
        const fresh=await target(locator,false,true,card);need(same(fresh.proof,final)&&same(await focusCue(card),cue));await fresh.handle.dispose();
        after=await firstCardSample(main,card,owner);
        need(same(after,endpoint));
        need(after.top>before.top&&inside(after)&&same(before.port,after.port)&&after.max===before.max&&same(after.card,{...before.card,y:before.card.y-(after.top-before.top)}));
        need(await routeWitness.evaluate(s=>s.valid&&s.calls.length===0));
        stage="enter";await page.keyboard.press("Enter");
        keys=await witness.evaluate(s=>s.valid?s.events:null);
        need(same(keys,[...Array.from({length:tabs},()=>[["keydown","Tab"],["keyup","Tab"]]).flat(),["keydown","Enter"],["keyup","Enter"]]));
      }finally{await witness.evaluate(s=>s.cleanup());await witness.dispose();}
    }
    stage="route";const route=await opened(page,baseline[0],routeWitness);
    need(await routeWitness.evaluate(s=>s.cleanup()));await routeWitness.dispose();routeWitness=null;
    need(same(await books(page,ids),baseline));shots.push(await shot(page,size,theme,mode+"-opened"));
    await card.dispose();await main.dispose();await owner.dispose();
    stage="cold";await page.reload();await waitUnique(library);const cold=await books(page,ids);
    need(same(cold,baseline)&&!violation&&await page.evaluate(()=>navigator.maxTouchPoints)===maxTouchPoints);
    return {proof:{baseline,before,after,touch,tap,tabs,keys,cue,final,route,cold,unchanged:true,maxTouchPoints},shots};
  }catch(error){
    const reason=error instanceof LibraryRefusal&&targetReasons.has(error.message)?error.message:
      error instanceof Error&&error.name==="TimeoutError"?"timeout":"refused";
    console.error("[library-input] "+theme+"-"+size.width+"x"+size.height+" "+mode+" "+stage+" "+reason);
    throw new Error("library-input-cell-refused");
  }finally{try{
    if(routeWitness){try{await routeWitness.evaluate(s=>s.cleanup());}finally{await routeWitness.dispose();}}
    await session?.detach();
  }finally{await context.close();}}
}
async function main(){
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  need(/^[0-9a-f]{40}$/.test(commit)&&(!process.env.GITHUB_SHA||process.env.GITHUB_SHA===commit)&&git("status","--porcelain","--untracked-files=no")==="");
  const pins=paths.map(path=>({path,sha:git("rev-parse","HEAD:"+path)}));
  for(const p of pins)need(git("hash-object",p.path)===p.sha);
  const build=await captureBuild(),server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const results=[];let browser,version,total=0;
  try{
    browser=await chromium.launch({args:["--disable-background-networking"]});version=browser.version();
    for(const theme of themes)for(const size of sizes){
      const origin="http://127.0.0.1:"+server.address().port;
      const touch=await one(browser,origin,size,theme,"touch"),keyboard=await one(browser,origin,size,theme,"keyboard");
      const shots=[...touch.shots,...keyboard.shots];need(same(shots.map(s=>s.name),phases));
      for(const shot of shots){total+=shot.bytes.length;need(total<=256*1024*1024);}
      results.push({theme,size,touch:touch.proof,keyboard:keyboard.proof,shots});
    }
  }finally{try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  need((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
  for(const p of pins)need(git("hash-object",p.path)===p.sha);
  const out=join(root,"jmc242-library-input-output");await mkdir(out,{mode:0o700});need(await realpath(out)===out);
  const cells=[],captures=[];
  for(const {theme,size,shots,...proof} of results){
    const cell=theme+"-"+size.width+"x"+size.height;cells.push({cell,theme,size,...proof});
    for(const shot of shots){
      const name=cell+"-"+shot.name+".png",file=join(out,name);
      await writeFile(file,shot.bytes,{mode:0o600,flag:"wx"});
      need(sha256(await readCaptureFile(file,await lstat(file,{bigint:true}),shot.bytes.length))===sha256(shot.bytes));
      captures.push({name,cell,phase:shot.name,bytes:shot.bytes.length,sha256:sha256(shot.bytes),rgbaSha256:shot.pixels});
    }
  }
  await writeFile(join(out,"receipt.json"),JSON.stringify({commit,tree,pins,lockSha256:sha256(await readFile(join(root,"bun.lock"))),
    buildDigest:build.digest,version,cells,captures,scope},null,2)+"\n",{mode:0o600,flag:"wx"});
  need((await readdir(out)).length===37);
}
main().catch(()=>{console.error("library input capture refused");process.exitCode=1;});
