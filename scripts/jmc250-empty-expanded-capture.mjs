#!/usr/bin/env node
/** Checked-empty Workspace expanded conversation actual Chromium proof; no provider or mic. */
import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {constants} from "node:fs";
import {lstat,mkdir,open,readdir,realpath,writeFile} from "node:fs/promises";
import {extname,join,relative,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {PNG} from "pngjs";
import {isDeepStrictEqual as same} from "node:util";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),dist=join(root,"apps/web/dist"),out=join(root,"jmc250-empty-expanded-output");
const title="Synthetic empty book",partitions={short:{width:568,height:320},wide:{width:844,height:390}},themes=["light","dark"];
const partition=process.env.CAPTURE_PARTITION??"",fallbackOnly=partition.startsWith("fallback-"),dedicatedOnly=partition==="dedicated-short",size=partitions[dedicatedOnly?"short":fallbackOnly?partition.slice(9):partition];
const fallbackSize={width:480,height:280};
const sha256=b=>createHash("sha256").update(b).digest("hex"),git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
class Refusal extends Error {}
const refuse=(ok,reason)=>{if(!ok)throw new Refusal(reason);};
const TYPES={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8"};
let cell="none",stage="admission";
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


async function pins(){
  const p=JSON.parse(process.env.CAPTURE_PINS??"null");
  refuse(Array.isArray(p)&&p.length===PIN_COUNT&&new Set(p.map(x=>x[0])).size===PIN_COUNT&&["packages/app/src/lib/compact-conversation-registry.ts","packages/app/src/lib/compact-conversation-intent.ts","packages/app/src/lib/compact-dedicated-pane-receipt.ts","packages/app/src/lib/compact-conversation-native-choice.ts","packages/ui/src/components/native-select.tsx"].every(path=>p.some(pin=>pin[0]===path)),"source");
  for(const entry of p){
    refuse(Array.isArray(entry)&&entry.length===3&&/^(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+$/.test(entry[0])&&!entry[0].split("/").some(x=>x==="."||x==="..")&&/^[a-f0-9]{40}$/.test(entry[1])&&Number.isSafeInteger(entry[2])&&entry[2]>0&&entry[2]<=512*1024,"source");
    const file=join(root,entry[0]);refuse(await realpath(file)===file,"source");
    const bytes=await readCaptureFile(file,await lstat(file,{bigint:true}),entry[2]);
    refuse(bytes.length===entry[2]&&git("rev-parse","HEAD:"+entry[0])===entry[1]&&createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex")===entry[1],"source");
  }
  return p;
}
const PIN_COUNT=37;
const clean=()=>git("status","--porcelain","--untracked-files=no")==="";
async function source(page,commit,bookId,count){
  const value=await page.evaluate(async({commit,bookId,count,title})=>{
    const studio=window.studio;
    if(studio?.platform!=="web"||window.compactChatFixture||window.floatingOverlayFixture)return null;
    const info=await studio.app.info(),list=await studio.books.listWithIssues(),opened=await studio.books.open(bookId),conflicts=await studio.conflicts.list(bookId);
    const connections=await studio.connections.list(),voice=await studio.voice.settings(),threads=await studio.agent.threads.list(bookId);
    if(!info.ok||info.data.commit!==commit||info.data.platform!=="web"||info.data.target!=="web"||
      !list.ok||list.data.bookReadIssues.length||list.data.books.length!==1||list.data.books[0]?.id!==bookId||list.data.books[0]?.title!==title||list.data.books[0]?.chapterCount!==count||
      !opened.ok||opened.data.chapterReadIssues.length||opened.data.book.id!==bookId||opened.data.book.title!==title||opened.data.chapters.length!==count||
      !conflicts.ok||conflicts.data.length||!connections.ok||connections.data.length||
      voice.ok||voice.error.code!=="unsupported"||voice.error.message!=="Voice provider preferences are available in the desktop app only."||
      threads.ok||threads.error.code!=="invalid"||threads.error.message!=="The writing agent is not available in the browser build yet. Use the desktop app."||
      window.jmc250EmptyGuards?.()!==0)return null;
    const chap=opened.data.chapters[0];
    if(count===1&&(!chap||typeof chap.id!=="string"||typeof chap.content!=="string"||!Number.isSafeInteger(chap.version)||chap.version<1||!/^[0-9a-f]{64}$/.test(chap.hash)))return null;
    let ambient=null;
    if(count===0){
      const a=await studio.agent.ambient(bookId,null);
      if(!a.ok||a.data.book?.id!==bookId||a.data.chapter!==null||a.data.working!==false||
        a.data.progress?.chapters!==0||a.data.progress?.words!==0||a.data.progress?.lastOrder!==0||
        typeof a.data.say!=="string"||!a.data.say.trim()||a.data.say.length>4096)return null;
      ambient={chapterNull:true,chapters:0,words:0,lastOrder:0,working:false};
    }
    return {projection:JSON.stringify(opened.data),ambient,chapter:chap?{hash:chap.hash,version:chap.version}:null};
  },{commit,bookId,count,title});
  refuse(value&&value.projection.length<=64*1024,"source-read");
  return {digest:sha256(value.projection),ambient:value.ambient,chapter:value.chapter};
}
async function stable(page){await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));}
async function unique(page,selector){
  const loc=page.locator(selector);refuse(await loc.count()===1,"physical-owner");const h=await loc.elementHandle();refuse(h,"physical-owner");return h;
}
const SELECTORS={root:"#root",workspace:'[data-testid="workspace-view"]',header:'[data-testid="workspace-header"]',rail:'[data-testid="workspace-voice-rail"]',
  blank:'[data-testid="workspace-dictation-target"]',slot:'[data-testid="workspace-ambient-avatar-slot"]',anchor:'[data-testid="ambient-panel"]',
  portal:'[data-testid="ambient-idle-avatar-portal"]',aside:'[data-testid="floating-voice-avatar"]',avatar:'button[data-testid="floating-voice-avatar-open"]',
  main:'[data-testid="workspace-view"] > main.workspace-main',section:'[data-testid="workspace-view"] > main.workspace-main > section.thin-scroll',
  card:'.workspace-empty-book',add:'button[data-testid="workspace-empty-add-chapter"]'};
async function measure(page,handles,size,theme,draft=false){
  const proof=await page.evaluate(({h,selectors,size,theme,title,draft})=>{
    const one=(r,s)=>{const a=r.querySelectorAll(s);return a.length===1?a[0]:null;};
    for(const [k,s]of Object.entries(selectors))if(!(h[k] instanceof HTMLElement)||!h[k].isConnected||one(document,s)!==h[k])return null;
    const {root,workspace,header,rail,blank,slot,anchor,portal,aside,avatar,main,section,card,add}=h;
    if(!root.contains(workspace)||header.parentElement!==workspace||main.parentElement!==workspace||section.parentElement!==main||
      card.parentElement!==section||!card.contains(add)||rail.closest("header")!==header||blank.parentElement!==rail||slot.parentElement!==rail||
      blank.childNodes.length!==0||anchor.parentElement!==workspace||portal.parentElement!==document.body||aside.parentElement!==portal||avatar.parentElement!==aside||
      workspace.querySelector('[data-testid="manuscript-text"],.manuscript-page,.cm-editor')||document.querySelector('[data-testid="ambient-floating-conversation-fallback"],[data-testid="floating-voice-conversation-card"]')||
      aside.dataset.voiceMode!=="legacy-reading-actions"||aside.dataset.voicePresentation!=="idle"||avatar.getAttribute("aria-expanded")!=="false"||
      avatar.getAttribute("aria-label")!==(draft?"Open conversation, draft retained":"Open Reading & quick actions")||avatar.getAttribute("title")!==(draft?"Open conversation, draft retained":"Open Reading & quick actions")||
      add.textContent.trim()!=="Add chapter"||anchor.dataset.ambientPresentation!=="floating-avatar")return null;
    const r=n=>{const q=n.getBoundingClientRect();return {x:q.x,y:q.y,width:q.width,height:q.height};};
    const good=b=>b&&Object.values(b).every(Number.isFinite)&&b.width>0&&b.height>0;
    const inside=(b,c)=>good(b)&&good(c)&&b.x>=c.x&&b.y>=c.y&&b.x+b.width<=c.x+c.width&&b.y+b.height<=c.y+c.height;
    const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
    const px=v=>/^\d+(?:\.\d+)?px$/.test(v)?Number.parseFloat(v):null;
    const vv=visualViewport,rs=getComputedStyle(root);
    const insets=[rs.paddingLeft,rs.paddingTop,rs.paddingRight,rs.paddingBottom].map(px);
    if(innerWidth!==size.width||innerHeight!==size.height||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||vv.width!==size.width||vv.height!==size.height||
      document.documentElement.dataset.theme!==theme||insets.some(v=>v===null))return null;
    const [left,top,right,bottom]=insets,safe={x:left,y:top,width:size.width-left-right,height:size.height-top-bottom};
    const visible=n=>{const s=getComputedStyle(n),b=r(n);return good(b)&&s.display!=="none"&&s.visibility==="visible"&&Number(s.opacity)>0;};
    const clip=(n,b,self=false)=>{
      if(!inside(b,safe))return false;
      for(let a=n;a;a=a.parentElement){
        const s=getComputedStyle(a),ar=a.getBoundingClientRect(),x=ar.left+a.clientLeft,y=ar.top+a.clientTop;
        if(s.display==="none"||s.visibility!=="visible"||Number(s.opacity)!==1||[s.transform,s.translate,s.rotate,s.scale,s.clipPath,s.maskImage].some(v=>v&&v!=="none"))return false;
        if(!["visible","auto","scroll","hidden","clip","overlay"].includes(s.overflowX)||!["visible","auto","scroll","hidden","clip","overlay"].includes(s.overflowY))return false;
        if((self||a!==n)&&s.overflowX!=="visible"&&(b.x<x||b.x+b.width>x+a.clientWidth))return false;
        if((self||a!==n)&&s.overflowY!=="visible"&&(b.y<y||b.y+b.height>y+a.clientHeight))return false;
      }
      return true;
    };
    const native=(n,b,exact=false)=>{
      if(!(n instanceof HTMLButtonElement)||n.type!=="button"||n.disabled||n.tabIndex<0||
        n.closest('[hidden],[inert],[aria-hidden="true"]')||getComputedStyle(n).pointerEvents!=="auto"||!clip(n,b)||
        b.width<44||b.height<44||(exact&&(b.width!==44||b.height!==44)))return false;
      return [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]]
        .every(([x,y])=>n.contains(document.elementFromPoint(b.x+b.width*x,b.y+b.height*y)));
    };
    const rects={workspace:r(workspace),header:r(header),rail:r(rail),blank:r(blank),slot:r(slot),avatar:r(avatar),aside:r(aside),main:r(main),section:r(section),card:r(card),add:r(add)};
    const b=rects,eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
    if(!inside(b.workspace,safe)||!inside(b.header,b.workspace)||!inside(b.main,b.workspace)||!inside(b.section,b.main)||
      !inside(b.rail,b.header)||!inside(b.blank,b.rail)||!inside(b.slot,b.rail)||!inside(b.avatar,b.slot)||!eq(b.avatar,b.aside)||
      !clip(blank,b.blank)||!clip(slot,b.slot)||b.blank.width!==44||b.blank.height!==44||b.slot.width!==52||b.slot.height!==52||
      b.avatar.x-(b.blank.x+b.blank.width)<8||b.avatar.x-(b.blank.x+b.blank.width)>9||
      Math.abs(b.avatar.y+b.avatar.height/2-b.blank.y-b.blank.height/2)>.5||
      getComputedStyle(aside).position!=="fixed"||!native(avatar,b.avatar,true)||!native(add,b.add)||
      !inside(b.add,b.section)||overlap(b.avatar,b.add))return null;
    const ar=r(anchor),pr=r(portal);
    const zero=(n,z)=>z.width===0&&z.height===0&&n.clientWidth===0&&n.clientHeight===0&&n.offsetWidth===0&&n.offsetHeight===0&&n.getClientRects().length===0;
    if(!anchor.hidden||getComputedStyle(anchor).display!=="none"||!zero(anchor,ar)||getComputedStyle(portal).display!=="contents"||!zero(portal,pr))return null;
    const navs=[...workspace.querySelectorAll('nav[aria-label="Workspace actions"]')].filter(visible);
    if(navs.length>1)return null;
    const nav=navs[0]??null,nb=nav?r(nav):null,ms=getComputedStyle(main),pb=px(ms.paddingBottom),nm=nav?px(getComputedStyle(nav).marginBottom):0;
    if(pb===null||nm===null||b.section.y+b.section.height!==b.main.y+b.main.height-pb||
      (nb?(!inside(nb,b.workspace)||b.main.y+b.main.height!==nb.y||nb.y+nb.height+nm!==b.workspace.y+b.workspace.height):b.main.y+b.main.height!==b.workspace.y+b.workspace.height))return null;
    const client={x:b.section.x+section.clientLeft,y:b.section.y+section.clientTop,width:section.clientWidth,height:section.clientHeight};
    if(!good(client)||!inside(b.add,client)||section.scrollTop!==0||section.scrollLeft!==0||section.scrollHeight<section.clientHeight)return null;
    const back=one(header,'button[aria-label="Back to library"]'),save=one(header,'[data-testid="save-status"]'),heading=one(header,"h1"),summary=one(header,'[data-testid="workspace-chapter-summary"]');
    const ct=one(card,"h2"),cp=one(card,"p");
    if(!back||!save||!heading||!summary||!ct||!cp||heading.textContent!==title||summary.textContent.trim()!=="0 chapters · 0 words"||
      ct.textContent.trim()!=="An empty book"||cp.textContent.trim()!=="Add the first chapter and start writing. Each chapter is its own file in your library."||
      save.textContent.trim()!=="Saved"||!/^Saved /.test(save.getAttribute("aria-label")??"")||!native(back,r(back))||!clip(save,r(save)))return null;
    // Full actual explanatory text and CTA ink exposure; intentionally truncated
    // book title has only a visible first-glyph gate, not a full-title claim.
    const runs=(n,first=false)=>{
      const textNodes=[...n.childNodes].filter(x=>x.nodeType===Node.TEXT_NODE&&x.nodeValue.trim());
      if(textNodes.length!==1)return null;
      const range=document.createRange();if(first){const node=textNodes[0],i=node.nodeValue.search(/\S/);range.setStart(node,i);range.setEnd(node,i+1);}else range.selectNodeContents(textNodes[0]);
      const boxes=[...range.getClientRects()].map(q=>({x:q.x,y:q.y,width:q.width,height:q.height}));
      if(!boxes.length||boxes.length>16||!boxes.every(b=>clip(n,b,true)&&!overlap(b,rects.avatar)&&n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))))return null;
      return boxes;
    };
    const titleInk=runs(heading,true),cardHeading=runs(ct),cardHelp=runs(cp);
    if(!titleInk||!cardHeading||!cardHelp)return null;
    const addLabel=[...add.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.nodeValue.trim()==="Add chapter");
    if(!addLabel)return null;const rr=document.createRange();rr.selectNodeContents(addLabel);
    const addInk=[...rr.getClientRects()].map(q=>({x:q.x,y:q.y,width:q.width,height:q.height}));
    if(!addInk.length||addInk.length>4||!addInk.every(q=>inside(q,b.add)&&clip(add,q,true)&&add.contains(document.elementFromPoint(q.x+q.width/2,q.y+q.height/2))))return null;
    // Every actual painted foreign control/notice that intersects the avatar
    // is an obstruction, even between hit samples. No blanket header exemption.
    const protectedNodes=[...document.querySelectorAll('button,input,textarea,select,a,[role="button"],[role="alert"],[role="status"],[role="dialog"],[role="alertdialog"],[contenteditable=true]')].filter(n=>visible(n)&&!aside.contains(n));
    if(protectedNodes.length>160||protectedNodes.some(n=>overlap(r(n),b.avatar))||
      [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].some(visible)||overlap(r(save),b.avatar))return null;
    return {safe,rects:b,nav:nb,navMargin:nm,mainPaddingBottom:pb,client,scrollTop:section.scrollTop,scrollHeight:section.scrollHeight,
      headerBack:r(back),save:r(save),titleInk,cardHeading,cardHelp,addInk,anchorZero:true,portalZero:true,blankEmpty:true,fullNativeTargets:true,protectedClear:true};
  },{h:handles,selectors:SELECTORS,size,theme,title,draft});
  refuse(proof,"idle-geometry");return proof;
}

const DRAFT="Keep this exact draft",CARD='[data-testid="floating-voice-conversation-card"]',LAYER='[data-testid="floating-voice-conversation-portal"]';
// A genuine no-fit is still terminal. Read only the current product's bounded
// refusal/probe attributes and its already-coarsened geometry; never promote fallback.
async function reportExpandedNoFit(page,handles){
  try{
    const witness=await page.evaluate(({heldAvatar,heldPortal})=>{
      const counts=n=>n===0?"0":n===1?"1":Number.isSafeInteger(n)&&n>=2?"2+":"unknown";
      const found=document.querySelectorAll('[data-testid="ambient-floating-conversation-fallback"]');
      const avatars=document.querySelectorAll('button[data-testid="floating-voice-avatar-open"]');
      const portals=document.querySelectorAll('[data-testid="ambient-idle-avatar-portal"]');
      const retained=(node,current)=>!(node instanceof HTMLElement)?"unknown":!node.isConnected?"detached":
        current.length===1&&current[0]===node?"same":"other";
      const held={avatar:retained(heldAvatar,avatars),portal:retained(heldPortal,portals)};
      const inventory={
        avatar:counts(avatars.length),portal:counts(portals.length),
        fallback:counts(found.length),painted:counts(document.querySelectorAll('[data-testid="floating-voice-conversation-card"][data-paint-qualified="true"]').length),
        workspace:counts(document.querySelectorAll('[data-testid="workspace-view"]').length),
        outer:counts(document.querySelectorAll('[data-testid="workspace-view"] > main.workspace-main > section.thin-scroll').length),
        empty:counts(document.querySelectorAll('[data-testid="workspace-view"] .workspace-empty-book').length),
        add:counts(document.querySelectorAll('[data-testid="workspace-view"] button[data-testid="workspace-empty-add-chapter"]').length),
        editor:counts(document.querySelectorAll('[data-testid="workspace-view"] [data-testid="manuscript-text"],[data-testid="workspace-view"] .manuscript-page,[data-testid="workspace-view"] .cm-editor').length)
      };
      if(found.length!==1||!(found[0] instanceof HTMLElement)||!found[0].isConnected)
        return {inventory,held,retirement:"unknown",reason:"unknown",stage:"unknown",emptySurface:"unknown",probe:"unknown",diagnostic:"unknown"};
      const node=found[0],reasons=["unqualified","invalid-geometry","blocking-modal","protected-space","insufficient-space","avatar-unavailable","owner-protected","paint-unqualified","targets-unavailable"];
      const roles=["status","alert","close","move","composer","send","listening-start","listening-stop","turn-stop","reading-stop","retry-listening-stop","retry-turn-stop",
        "pending-listening-stop","pending-turn-stop","details","collapse-blocked","menu-toggle","reading-toggle"];
      const stages=["input","owner-dom","viewport","safe-geometry","card-size","editor-surfaces","target-array","target-record","target-identity","target-shape",
        ...roles.map(r=>"target-bounds-"+r),"collapse-controls","blocking-dialog","protected-bound","text-bound","selection-bound","strict-search-bound","overlap-refused",
        "protected-space","measure-exception","paint-receipt","paint-remeasure","paint-owner","paint-targets","paint-signature","paint-card-bounds","paint-card-exposure",
        "paint-card-hit",...roles.map(r=>"paint-target-exposure-"+r),"paint-exception"];
      const reason=node.getAttribute("data-voice-layer-refusal"),stage=node.getAttribute("data-voice-layer-refusal-stage");
      const emptySurfaceCodes=["continuation-start","manuscript-present","empty-shell","empty-child","ancestor-style","ancestor-client","outer-available","add-exposure","label-exposure","label-fragments-heading-count","label-fragments-heading-shape","label-fragments-heading-outside-label","label-fragments-heading-outside-clip","label-fragments-guidance-count","label-fragments-guidance-shape","label-fragments-guidance-outside-label","label-fragments-guidance-outside-clip","transcript-shape","transcript-minimum","continuation-end","options-wrapper","options-client","options-controls","option-identity","option-kind","option-bounds","option-reach","option-paint"];
      const emptySurfaceRaw=node.getAttribute("data-voice-layer-empty-surface-refusal");
      const emptySurface=emptySurfaceRaw===null?"none":emptySurfaceCodes.includes(emptySurfaceRaw)?emptySurfaceRaw:"unknown";
      const ownerRefusal=node.getAttribute("data-voice-layer-empty-owner-refusal");
      const retirementCodes=["parent-visit","bridge","bridge-owner","ambient-scope","session","anchor","source-detached","portal","source-portal","source-document","retained-owner","retained-measurement","retained-anchor","retained-portal","retained-source","retained-document","retained-receipt","retained-measure","retained-geometry-identity","retained-slot","retained-paint","retained-exception","retained-unknown","source-detached-at-render"];
      const retirement=ownerRefusal===null?"none":retirementCodes.includes(ownerRefusal)?ownerRefusal:"unknown";
      const probeName=node.getAttribute("data-voice-layer-probe"),probeCount=node.getAttribute("data-voice-layer-probe-count");
      const probe=probeName===null&&probeCount===null?"none":
        (probeName==="standard"&&probeCount==="1")||(probeName==="compact"&&probeCount==="2")||(probeName==="narrow"&&probeCount==="3")
          ?probeName+":"+probeCount:"unknown";
      const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
      const coarse=n=>Number.isSafeInteger(n)&&n>=-16384&&n<=16384&&n%8===0;
      const dim=n=>coarse(n)&&n>=0;
      const dimensions=a=>Array.isArray(a)&&a.length===2&&a.every(n=>dim(n)&&n>=8);
      const rect=a=>Array.isArray(a)&&a.length===4&&coarse(a[0])&&coarse(a[1])&&dim(a[2])&&dim(a[3]);
      const kinds=["avatar","surface","control","prose","selection","focus"];
      let diagnostic="none";
      const raw=node.getAttribute("data-voice-layer-diagnostic");
      if(raw!==null){
        diagnostic="unknown";
        if(raw.length<=4096)try{
          const d=JSON.parse(raw);
          if(keys(d,["card","safe","target","obstacles"])&&dimensions(d.card)&&dimensions(d.safe)&&(d.target===null||rect(d.target))&&
            Array.isArray(d.obstacles)&&d.obstacles.length<=kinds.length&&new Set(d.obstacles.map(o=>o?.kind)).size===d.obstacles.length&&
            d.obstacles.every(o=>keys(o,["kind","count","largest"])&&kinds.includes(o.kind)&&Number.isSafeInteger(o.count)&&o.count>=1&&o.count<=128&&rect(o.largest)))
            diagnostic={card:d.card,safe:d.safe,target:d.target,obstacles:d.obstacles};
        }catch{/* malformed data never enters the diagnostic output */}
      }
      return {inventory,held,retirement,reason:reasons.includes(reason)?reason:"unknown",stage:stage===null?"none":stages.includes(stage)?stage:"unknown",emptySurface,probe,diagnostic};
    },{heldAvatar:handles.avatar,heldPortal:handles.portal});
    // Independently constrain the serialized output again. Inventory is the
    // current post-refusal DOM only; the product diagnostic is pre-refusal coarse geometry.
    const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
    const roles=["status","alert","close","move","composer","send","listening-start","listening-stop","turn-stop","reading-stop","retry-listening-stop","retry-turn-stop",
      "pending-listening-stop","pending-turn-stop","details","collapse-blocked","menu-toggle","reading-toggle"];
    const reasons=["unknown","unqualified","invalid-geometry","blocking-modal","protected-space","insufficient-space","avatar-unavailable","owner-protected","paint-unqualified","targets-unavailable"];
    const stages=["none","unknown","input","owner-dom","viewport","safe-geometry","card-size","editor-surfaces","target-array","target-record","target-identity","target-shape",
      ...roles.map(r=>"target-bounds-"+r),"collapse-controls","blocking-dialog","protected-bound","text-bound","selection-bound","strict-search-bound","overlap-refused",
      "protected-space","measure-exception","paint-receipt","paint-remeasure","paint-owner","paint-targets","paint-signature","paint-card-bounds","paint-card-exposure",
      "paint-card-hit",...roles.map(r=>"paint-target-exposure-"+r),"paint-exception"];
    const coarse=n=>Number.isSafeInteger(n)&&n>=-16384&&n<=16384&&n%8===0;
    const dim=n=>coarse(n)&&n>=0;
    const dimensions=a=>Array.isArray(a)&&a.length===2&&a.every(n=>dim(n)&&n>=8);
    const rect=a=>Array.isArray(a)&&a.length===4&&coarse(a[0])&&coarse(a[1])&&dim(a[2])&&dim(a[3]);
    const kinds=["avatar","surface","control","prose","selection","focus"];
    const d=witness?.diagnostic;
    const safeDiagnostic=d==="none"||d==="unknown"||(keys(d,["card","safe","target","obstacles"])&&dimensions(d.card)&&dimensions(d.safe)&&
      (d.target===null||rect(d.target))&&Array.isArray(d.obstacles)&&d.obstacles.length<=kinds.length&&
      new Set(d.obstacles.map(o=>o?.kind)).size===d.obstacles.length&&
      d.obstacles.every(o=>keys(o,["kind","count","largest"])&&kinds.includes(o.kind)&&Number.isSafeInteger(o.count)&&o.count>=1&&o.count<=128&&rect(o.largest)));
    const retirementCodes=["none","unknown","parent-visit","bridge","bridge-owner","ambient-scope","session","anchor","source-detached","portal","source-portal","source-document","retained-owner","retained-measurement","retained-anchor","retained-portal","retained-source","retained-document","retained-receipt","retained-measure","retained-geometry-identity","retained-slot","retained-paint","retained-exception","retained-unknown","source-detached-at-render"];
    const emptySurfaceCodes=["continuation-start","manuscript-present","empty-shell","empty-child","ancestor-style","ancestor-client","outer-available","add-exposure","label-exposure","label-fragments-heading-count","label-fragments-heading-shape","label-fragments-heading-outside-label","label-fragments-heading-outside-clip","label-fragments-guidance-count","label-fragments-guidance-shape","label-fragments-guidance-outside-label","label-fragments-guidance-outside-clip","transcript-shape","transcript-minimum","continuation-end","options-wrapper","options-client","options-controls","option-identity","option-kind","option-bounds","option-reach","option-paint"];
    if(keys(witness,["inventory","held","retirement","reason","stage","emptySurface","probe","diagnostic"])&&
      keys(witness.inventory,["avatar","portal","fallback","painted","workspace","outer","empty","add","editor"])&&Object.values(witness.inventory).every(v=>["0","1","2+","unknown"].includes(v))&&
      keys(witness.held,["avatar","portal"])&&Object.values(witness.held).every(v=>["same","detached","other","unknown"].includes(v))&&retirementCodes.includes(witness.retirement)&&
      reasons.includes(witness.reason)&&stages.includes(witness.stage)&&["none","unknown",...emptySurfaceCodes].includes(witness.emptySurface)&&
      ["none","unknown","standard:1","compact:2","narrow:3"].includes(witness.probe)&&safeDiagnostic)
      console.error("[empty-expanded-no-fit] "+JSON.stringify(witness));
    else console.error("[empty-expanded-no-fit] unavailable");
  }catch{
    try{console.error("[empty-expanded-no-fit] unavailable");}catch{/* diagnostic only */}
  }
}
// Observe first delivered Layer/fallback occurrences, not a new placement gate.
async function watchExpansion(page,handles){
  try{return await page.evaluateHandle(({avatar,portal})=>{
    const probeSelector='[data-testid="floating-voice-conversation-card"]',fallbackSelector='[data-testid="ambient-floating-conversation-fallback"]';
    const selector=probeSelector+","+fallbackSelector;
    if(!avatar.isConnected||!portal.isConnected||!portal.contains(avatar)||document.querySelector(selector)||!window.MutationObserver)return null;
    const attrs=["data-voice-layer-probe","data-voice-layer-probe-count","data-voice-layer-refusal","data-voice-layer-refusal-stage","data-paint-qualified","data-voice-layer-empty-surface-refusal"];
    const emptySurfaceCodes=["continuation-start","manuscript-present","empty-shell","empty-child","ancestor-style","ancestor-client","outer-available","add-exposure","label-exposure","label-fragments-heading-count","label-fragments-heading-shape","label-fragments-heading-outside-label","label-fragments-heading-outside-clip","label-fragments-guidance-count","label-fragments-guidance-shape","label-fragments-guidance-outside-label","label-fragments-guidance-outside-clip","transcript-shape","transcript-minimum","continuation-end","options-wrapper","options-client","options-controls","option-identity","option-kind","option-bounds","option-reach","option-paint"];
    const reasons=["unqualified","invalid-geometry","blocking-modal","protected-space","insufficient-space","avatar-unavailable","owner-protected","paint-unqualified","targets-unavailable"];
    const roles=["status","alert","close","move","composer","send","listening-start","listening-stop","turn-stop","reading-stop","retry-listening-stop","retry-turn-stop",
      "pending-listening-stop","pending-turn-stop","details","collapse-blocked","menu-toggle","reading-toggle"];
    const stages=["input","owner-dom","viewport","safe-geometry","card-size","editor-surfaces","target-array","target-record","target-identity","target-shape",
      ...roles.map(r=>"target-bounds-"+r),"collapse-controls","blocking-dialog","protected-bound","text-bound","selection-bound","strict-search-bound","overlap-refused",
      "protected-space","measure-exception","paint-receipt","paint-remeasure","paint-owner","paint-targets","paint-signature","paint-card-bounds","paint-card-exposure",
      "paint-card-hit",...roles.map(r=>"paint-target-exposure-"+r),"paint-exception"];
    const receipt={firstDelivery:"none",probe:null,fallback:null,bounded:true};
    let total=0;
    const consume=records=>{
      if(!receipt.bounded||!records.length)return;
      try{
        total+=records.length;
        if(total>512){receipt.bounded=false;observer.disconnect();return;}
        const found=new Map();
        for(const record of records){
          if(record.type==="attributes"){
            if(record.target instanceof HTMLElement&&record.target.matches(selector)&&!found.has(record.target))found.set(record.target,"attribute");
          }else for(const added of record.addedNodes){
            if(!(added instanceof Element))continue;
            const candidates=[...(added.matches(selector)?[added]:[]),...added.querySelectorAll(selector)];
            if(candidates.length>4){receipt.bounded=false;observer.disconnect();return;}
            for(const node of candidates)if(node instanceof HTMLElement&&!found.has(node))found.set(node,"added");
          }
          if(found.size>8){receipt.bounded=false;observer.disconnect();return;}
        }
        const capture=(nodes,kind)=>{
          if(!nodes.length||receipt[kind]!==null)return;
          if(nodes.length!==1){receipt[kind]={occurrence:"ambiguous"};return;}
          const [node,occurrence]=nodes[0];
          // A mutation batch has no historical layout; if an attribute changed in this
          // delivery, its current value cannot prove the first observed occurrence.
          const value=(name,allowed)=>records.some(r=>r.type==="attributes"&&r.target===node&&r.attributeName===name)?"changed-in-delivery":
            ((v)=>v===null?"none":allowed.includes(v)?v:"unknown")(node.getAttribute(name));
          receipt[kind]={occurrence,probe:value(attrs[0],["standard","compact","narrow"]),count:value(attrs[1],["1","2","3"]),
            reason:value(attrs[2],reasons),stage:value(attrs[3],stages),paint:value(attrs[4],["true","false"]),
            emptySurface:value(attrs[5],emptySurfaceCodes),
            avatar:avatar.isConnected?"connected":"detached",portal:portal.isConnected?"connected":"detached"};
        };
        const probes=[...found].filter(([node])=>node.matches(probeSelector)),fallbacks=[...found].filter(([node])=>node.matches(fallbackSelector));
        if(receipt.firstDelivery==="none"&&(probes.length||fallbacks.length))receipt.firstDelivery=probes.length&&fallbacks.length?"both":probes.length?"probe":"fallback";
        capture(probes,"probe");capture(fallbacks,"fallback");
      }catch{receipt.bounded=false;observer.disconnect();}
    };
    const observer=new MutationObserver(consume);
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:attrs});
    return {read:()=>{consume(observer.takeRecords());return receipt;},stop:()=>observer.disconnect()};
  },{avatar:handles.avatar,portal:handles.portal});}catch{return null;}
}
async function reportExpansionOccurrences(watch){
  try{
    const witness=await watch?.evaluate(n=>n?.read());
    const finite=(v,allowed)=>["none","unknown","changed-in-delivery",...allowed].includes(v);
    const roles=["status","alert","close","move","composer","send","listening-start","listening-stop","turn-stop","reading-stop","retry-listening-stop","retry-turn-stop",
      "pending-listening-stop","pending-turn-stop","details","collapse-blocked","menu-toggle","reading-toggle"];
    const stages=["input","owner-dom","viewport","safe-geometry","card-size","editor-surfaces","target-array","target-record","target-identity","target-shape",
      ...roles.map(r=>"target-bounds-"+r),"collapse-controls","blocking-dialog","protected-bound","text-bound","selection-bound","strict-search-bound","overlap-refused",
      "protected-space","measure-exception","paint-receipt","paint-remeasure","paint-owner","paint-targets","paint-signature","paint-card-bounds","paint-card-exposure",
      "paint-card-hit",...roles.map(r=>"paint-target-exposure-"+r),"paint-exception"];
    const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
    const emptySurfaceCodes=["continuation-start","manuscript-present","empty-shell","empty-child","ancestor-style","ancestor-client","outer-available","add-exposure","label-exposure","label-fragments-heading-count","label-fragments-heading-shape","label-fragments-heading-outside-label","label-fragments-heading-outside-clip","label-fragments-guidance-count","label-fragments-guidance-shape","label-fragments-guidance-outside-label","label-fragments-guidance-outside-clip","transcript-shape","transcript-minimum","continuation-end","options-wrapper","options-client","options-controls","option-identity","option-kind","option-bounds","option-reach","option-paint"];
    const occurrence=o=>o===null||(keys(o,["occurrence"])&&o.occurrence==="ambiguous")||
      (keys(o,["occurrence","probe","count","reason","stage","paint","emptySurface","avatar","portal"])&&["added","attribute"].includes(o.occurrence)&&
        finite(o.probe,["standard","compact","narrow"])&&finite(o.count,["1","2","3"])&&finite(o.paint,["true","false"])&&
        finite(o.reason,["unqualified","invalid-geometry","blocking-modal","protected-space","insufficient-space","avatar-unavailable","owner-protected","paint-unqualified","targets-unavailable"])&&
        finite(o.stage,stages)&&finite(o.emptySurface,emptySurfaceCodes)&&["connected","detached"].includes(o.avatar)&&["connected","detached"].includes(o.portal));
    if(keys(witness,["firstDelivery","probe","fallback","bounded"])&&["none","probe","fallback","both"].includes(witness.firstDelivery)&&
      typeof witness.bounded==="boolean"&&occurrence(witness.probe)&&occurrence(witness.fallback))
      console.error("[empty-expanded-first-delivery] "+JSON.stringify(witness));
    else console.error("[empty-expanded-first-delivery] unavailable");
  }catch{try{console.error("[empty-expanded-first-delivery] unavailable");}catch{/* preserve original refusal */}}
}
async function stopExpansionWatch(watch){
  try{await watch?.evaluate(n=>n?.stop());}catch{/* diagnostic only */}
  try{await watch?.dispose();}catch{/* diagnostic only */}
}
async function expandReady(page,handles,watch){
  await page.waitForFunction(({card})=>document.querySelector(card)?.getAttribute("data-paint-qualified")==="true"||
    !!document.querySelector('[data-testid="ambient-floating-conversation-fallback"]'),{card:CARD});
  const fallbackCount=await page.locator('[data-testid="ambient-floating-conversation-fallback"]').count();
  if(fallbackCount!==0){await reportExpandedNoFit(page,handles);await reportExpansionOccurrences(watch);}
  refuse(fallbackCount===0,"honest-no-fit");
  return unique(page,CARD);
}
async function expanded(page,h,layer,baseline,theme,phase){
  const result=await page.evaluate(({h,layer,baseline,theme,phase,DRAFT,CARD,LAYER})=>{
    const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const good=b=>b&&Object.values(b).every(Number.isFinite)&&b.width>0&&b.height>0;
    const inside=(a,b)=>good(a)&&good(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
    const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const one=(n,s)=>{const v=n.querySelectorAll(s);return v.length===1?v[0]:null;};
    const visible=n=>{const s=getComputedStyle(n);return good(rect(n))&&s.display!=="none"&&s.visibility==="visible"&&Number(s.opacity)>0&&!n.closest('[hidden],[inert],[aria-hidden="true"]');};
    const clip=(n,b,skipY=null)=>{
      if((skipY?(!good(b)||b.x<baseline.safe.x||b.x+b.width>baseline.safe.x+baseline.safe.width):!inside(b,baseline.safe)))return false;
      for(let a=n;a;a=a.parentElement){
        const s=getComputedStyle(a),r=rect(a),x=r.x+a.clientLeft,y=r.y+a.clientTop;
        if(s.display==="none"||s.visibility!=="visible"||Number(s.opacity)!==1||[s.transform,s.translate,s.rotate,s.scale,s.clipPath,s.maskImage].some(v=>v&&v!=="none"))return false;
        if(!["visible","auto","scroll","hidden","clip","overlay"].includes(s.overflowX)||!["visible","auto","scroll","hidden","clip","overlay"].includes(s.overflowY))return false;
        if(a!==n&&s.overflowX!=="visible"&&(b.x<x||b.x+b.width>x+a.clientWidth))return false;
        if(a!==n&&s.overflowY!=="visible"&&!skipY&&(b.y<y||b.y+b.height>y+a.clientHeight))return false;
        if(skipY&&a!==n&&skipY.contains(a)&&a!==skipY&&s.overflowY!=="visible")return false;
      }
      return true;
    };
    const hit=(n,b)=>[[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]]
      .every(([x,y])=>n.contains(document.elementFromPoint(b.x+b.width*x,b.y+b.height*y)));
    const kind=n=>n instanceof HTMLButtonElement&&n.type==="button"?"button":n instanceof HTMLInputElement&&["text","range"].includes(n.type)?n.type:n instanceof HTMLSelectElement&&n.type==="select-one"?"select":null;
    const native=n=>kind(n)!==null;
    const target=(n,b)=>native(n)&&!n.disabled&&n.tabIndex>=0&&visible(n)&&getComputedStyle(n).pointerEvents==="auto"&&b.width>=44&&b.height>=44&&clip(n,b)&&hit(n,b);
    const zero=n=>{const b=rect(n);return b.width===0&&b.height===0&&n.clientWidth===0&&n.clientHeight===0&&n.offsetWidth===0&&n.offsetHeight===0&&n.getClientRects().length===0;};
    const {workspace,header,rail,blank,slot,anchor,portal,aside,avatar,main,section,card,add}=h;
    const vv=window.visualViewport;
    if(document.documentElement.dataset.theme!==theme||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||
      vv.width!==window.innerWidth||vv.height!==window.innerHeight||Object.values(h).some(n=>!n.isConnected)||
      !layer.isConnected||one(document,CARD)!==layer||layer.parentElement!==one(document,LAYER)||layer.parentElement.parentElement!==document.body||
      !zero(layer.parentElement)||getComputedStyle(layer.parentElement).display!=="contents"||!zero(anchor)||!anchor.hidden||
      !zero(portal)||blank.childNodes.length||workspace.querySelector('[data-testid="manuscript-text"],.manuscript-page,.cm-editor')||
      document.querySelector('[data-testid="ambient-floating-conversation-fallback"]')||layer.getAttribute("data-paint-qualified")!=="true"||
      layer.getAttribute("data-inactive-prose-overlap")!=="false"||layer.dataset.voiceMode!=="legacy-reading-actions"||
      getComputedStyle(layer).position!=="fixed"||avatar.getAttribute("aria-expanded")!=="true")return null;
    const layout={workspace:rect(workspace),header:rect(header),rail:rect(rail),blank:rect(blank),slot:rect(slot),avatar:rect(avatar),
      aside:rect(aside),main:rect(main),section:rect(section),card:rect(card),add:rect(add)};
    if(!eq(layout,baseline.rects)||section.scrollTop!==baseline.scrollTop||section.scrollHeight!==baseline.scrollHeight||
      !target(add,layout.add)||!target(avatar,layout.avatar))return null;
    const panel=rect(layer),transcript=one(layer,'[data-testid="floating-voice-conversation-transcript"]'),footer=one(layer,'[data-testid="floating-voice-conversation-footer"]');
    const details=one(layer,'[data-testid="floating-voice-conversation-details"]'),input=one(layer,'[data-testid="ambient-input"]');
    if(!transcript||!footer||!details||!(input instanceof HTMLInputElement)||!inside(panel,baseline.safe)||!clip(layer,panel))return null;
    const tr=rect(transcript),ft=rect(footer),client={x:tr.x+transcript.clientLeft,y:tr.y+transcript.clientTop,width:transcript.clientWidth,height:transcript.clientHeight};
    if(!inside(tr,panel)||!inside(ft,panel)||overlap(tr,ft)||!inside(client,tr)||client.height<48||!["auto","scroll"].includes(getComputedStyle(transcript).overflowY)||
      transcript.scrollLeft!==0||!Number.isFinite(transcript.scrollTop)||transcript.scrollTop<0||transcript.scrollHeight<client.height||transcript.scrollTop>transcript.scrollHeight-client.height)return null;
    const protectedRects=[layout.header,layout.add,...baseline.cardHeading,...baseline.cardHelp,...baseline.addInk,...(baseline.nav?[baseline.nav]:[])];
    const foreign=[...document.querySelectorAll('button,input,textarea,select,a,[role="button"],[role="alert"],[role="status"],[role="dialog"],[role="alertdialog"],[contenteditable=true]')]
      .filter(n=>visible(n)&&!layer.contains(n));
    if(foreign.length>160||foreign.some(n=>overlap(rect(n),panel))||protectedRects.some(b=>overlap(b,panel)))return null;
    const required=["status","move","close","composer","menu-toggle","listening-start",...(phase==="draft"||phase==="reopened"?["send"]:[])].sort();
    const tagged=[...layer.querySelectorAll("[data-voice-layer-target]")].filter(visible);
    if(tagged.length!==required.length||!eq(tagged.map(n=>n.getAttribute("data-voice-layer-target")).sort(),required))return null;
    const roles=[];
    for(const n of tagged){
      const name=n.getAttribute("data-voice-layer-target"),b=rect(n);
      if(!inside(b,panel)||(name==="status"?(!clip(n,b)||!hit(n,b)):!target(n,b)||kind(n)!==(name==="composer"?"text":"button")))return null;
      roles.push({name,box:b,kind:name==="status"?"status":kind(n),native:name!=="status",hit:true,clip:true});
    }
    const wantOptions=phase==="options";
    if(details.hidden===wantOptions||one(layer,'[data-testid="floating-voice-conversation-options"]')?.getAttribute("aria-expanded")!==String(wantOptions))return null;
    const options=[];
    for(const n of [...details.querySelectorAll("button,input,textarea,select,a,[role=button]")]){
      if(!visible(n))continue;
      const name=n.getAttribute("data-voice-layer-option"),b=rect(n),disabled=n.disabled===true;
      if(!wantOptions||!["where","where_am_i","read_aloud","next_chapter","undo","keep_going","reading-speed","reading-voice"].includes(name)||!native(n)||!good(b)||b.width<44||b.height<44||
        b.x<client.x||b.x+b.width>client.x+client.width||!clip(n,b,transcript))return null;
      const top=b.y-client.y+transcript.scrollTop,bottom=top+b.height;
      if(top<0||bottom>transcript.scrollHeight||Math.max(0,bottom-client.height)>Math.min(top,transcript.scrollHeight-client.height))return null;
      const onScreen=inside(b,client);
      if(onScreen&&!disabled&&!target(n,b))return null;
      if(kind(n)!==(name==="reading-speed"?"range":name==="reading-voice"?"select":"button"))return null;
      options.push({name,box:b,kind:kind(n),disabled,onScreen,hit:onScreen&&!disabled,top,bottom});
    }
    if(options.length>32||new Set(options.map(o=>o.name)).size!==options.length||wantOptions!==options.some(o=>o.name==="reading-speed"))return null;
    if(input.value!==(phase==="draft"||phase==="reopened"?DRAFT:"")||input.disabled||input.readOnly)return null;
    const send=one(layer,'[data-testid="ambient-send"]'),sendEnabled=phase==="draft"||phase==="reopened";
    if(!(send instanceof HTMLButtonElement)||send.disabled===sendEnabled||send.textContent.trim()!=="Send"||!inside(rect(send),panel)||rect(send).width<44||rect(send).height<44||!clip(send,rect(send)))return null;
    const selection={start:input.selectionStart,end:input.selectionEnd,focused:document.activeElement===input};
    if((phase==="draft"||phase==="reopened")&&(!selection.focused||selection.start!==5||selection.end!==9))return null;
    return {layout,panel,transcript:tr,client,footer:ft,roles,options,scrollTop:transcript.scrollTop,scrollHeight:transcript.scrollHeight,selection,
      zeroFlow:true,sameOwner:true,protectedClear:true,paintQualified:true,foreignRects:foreign.map(rect),draft:input.value.length,send:{box:rect(send),disabled:send.disabled}};
  },{h,layer,baseline,theme,phase,DRAFT,CARD,LAYER});
  refuse(result,"expanded-geometry");return result;
}
async function trustedClick(page,handle,action,owner,frame){
  const watch=await handle.evaluateHandle((n,{action,owner,frame})=>{
    const doc=n.ownerDocument,s={down:0,click:0,valid:true},box=n.getBoundingClientRect();
    const css=getComputedStyle(n),witness={before:null,down:null,click:null},press={before:null,down:null,click:null};
    const boxOf=r=>({x:r.x,y:r.y,width:r.width,height:r.height});
    const good=b=>b&&Object.values(b).every(Number.isFinite)&&b.width>0&&b.height>0;
    const sameBox=(a,b)=>good(a)&&good(b)&&a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
    const inside=(a,b)=>good(a)&&good(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const specs={
      "avatar-open":["floating-voice-avatar-open","floating-voice-avatar","workspace-ambient-avatar-slot"],
      "options-open":["floating-voice-conversation-options","floating-voice-conversation-card","floating-voice-conversation-card"],
      "options-close":["floating-voice-conversation-options","floating-voice-conversation-card","floating-voice-conversation-card"],
      "collapse":["floating-voice-conversation-close","floating-voice-conversation-card","floating-voice-conversation-card"],
      "avatar-reopen":["floating-voice-avatar-open","floating-voice-avatar","workspace-ambient-avatar-slot"],
      "fallback-collapse":["ambient-floating-conversation-collapse","ambient-floating-conversation-fallback","ambient-floating-conversation-fallback"],
      "fallback-reopen":["ambient-toggle","ambient-panel","ambient-panel"],
      "dedicated-open":["compact-conversation-native-choice","ambient-floating-conversation-fallback","ambient-floating-conversation-fallback"],
      "dedicated-options-open":["dedicated-menu","compact-conversation-pane","compact-conversation-pane"],
      "dedicated-options-close":["dedicated-menu","compact-conversation-pane","compact-conversation-pane"],
      "dedicated-close":["compact-conversation-close","compact-conversation-pane","compact-conversation-pane"]
    };
    const unique=(id,node)=>{const matches=doc.querySelectorAll(id==="dedicated-menu"?'[data-compact-conversation-target="menu-toggle"]':'[data-testid="'+id+'"]');return matches.length===1&&matches[0]===node;};
    const readCurrent=()=>{
      const spec=specs[action],view=doc.defaultView,vv=view?.visualViewport;
      if(!spec||!view||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||vv.width!==view.innerWidth||vv.height!==view.innerHeight||
        !(n instanceof HTMLButtonElement)||n.type!=="button"||n.disabled||n.tabIndex<0||
        n.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true]')||
        ![n,owner,frame].every(node=>node instanceof HTMLElement&&node.isConnected&&node.ownerDocument===doc)||
        !unique(spec[0],n)||!unique(spec[1],owner)||!unique(spec[2],frame)||!owner.contains(n))return null;
      if(action==="avatar-open"||action==="avatar-reopen"){
        const portal=owner.parentElement,workspace=frame.closest('[data-testid="workspace-view"]');
        if(n.parentElement!==owner||!portal||!unique("ambient-idle-avatar-portal",portal)||portal.parentElement!==doc.body||
          !workspace||!unique("workspace-view",workspace)||frame.closest('[data-testid="workspace-header"]')?.parentElement!==workspace||
          n.getAttribute("aria-expanded")!=="false")return null;
      }else if(["options-open","options-close","collapse"].includes(action)){
        const portal=owner.parentElement;
        if(owner!==frame||!portal||!unique("floating-voice-conversation-portal",portal)||portal.parentElement!==doc.body||
          owner.getAttribute("data-paint-qualified")!=="true"||
          (action==="options-open"&&n.getAttribute("aria-expanded")!=="false")||
          (action==="options-close"&&n.getAttribute("aria-expanded")!=="true"))return null;
      }else if(["dedicated-options-open","dedicated-options-close","dedicated-close"].includes(action)){
        if(owner!==frame||!(owner instanceof HTMLDialogElement)||!owner.open||!owner.matches(":modal")||owner.parentElement!==doc.body||
          (action==="dedicated-options-open"&&n.getAttribute("aria-expanded")!=="false")||
          (action==="dedicated-options-close"&&n.getAttribute("aria-expanded")!=="true"))return null;
      }else{
        const workspace=owner.closest('[data-testid="workspace-view"]');
        if(owner!==frame||!workspace||!unique("workspace-view",workspace))return null;
        if(action==="dedicated-open"){
          const reason=owner.getAttribute("data-compact-conversation-offer-reason"),stage=owner.getAttribute("data-compact-conversation-offer-stage");
          if(!(reason==="protected-space"&&stage==="overlap-refused"||reason==="insufficient-space"&&stage==="card-size")||
            owner.getAttribute("data-compact-conversation-offer-probe")!=="narrow"||owner.getAttribute("data-compact-conversation-offer-count")!=="3"||
            owner.getAttribute("data-voice-layer-refusal")!=="avatar-unavailable")return null;
        }
      }
      const current={owner:boxOf(owner.getBoundingClientRect()),frame:boxOf(frame.getBoundingClientRect()),
        viewport:{x:0,y:0,width:vv.width,height:vv.height},scroll:[owner.scrollTop,owner.scrollLeft,frame.scrollTop,frame.scrollLeft]};
      return [current.owner,current.frame,current.viewport].every(good)&&current.scroll.every(Number.isFinite)?current:null;
    };
    const sameCurrent=(a,b)=>a&&b&&sameBox(a.owner,b.owner)&&sameBox(a.frame,b.frame)&&sameBox(a.viewport,b.viewport)&&
      a.scroll.length===b.scroll.length&&a.scroll.every((v,i)=>v===b.scroll[i]);
    const beforeFailure=()=>{
      if(!(n instanceof HTMLButtonElement))return "native";
      if(n.disabled)return "disabled";
      if(!(n.tabIndex>=0))return "tab-index";
      if(n.closest('[hidden],[inert],[aria-hidden=true]'))return "hidden";
      if(css.visibility!=="visible")return "visibility";
      if(css.pointerEvents!=="auto")return "pointer-events";
      if(!(box.width>=44&&box.height>=44))return "minimum-size";
      if(!(box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight))return "viewport";
      if(![[.25,.25],[.75,.25],[.5,.5],[.25,.75],[.75,.75]].every(([x,y])=>n.contains(doc.elementFromPoint(box.x+box.width*x,box.y+box.height*y))))return "before-hit";
      return null;
    };
    witness.before=beforeFailure();
    const initialCurrent=witness.before===null?readCurrent():null,initialBox=boxOf(box);
    if(witness.before===null&&(!initialCurrent||!inside(initialBox,initialCurrent.frame)||!inside(initialBox,initialCurrent.viewport)))
      witness.before="action-owner";
    const before=witness.before===null;
    s.valid=before;
    if(before)press.before={box:initialBox,current:initialCurrent};
    const why=code=>({code,delta:[]});
    const delta=d=>d===0?"same":d===1?"plus-one":d===-1?"minus-one":!Number.isFinite(d)?"nonfinite":d>0?"plus-other":"minus-other";
    // The shared native Button has the observed active:translate-y-px rule.
    // Only the exact first trusted mouse down may use that own 1px translation.
    // Its entire current native target must still be within the same retained frame.
    const checkedNativePress=(r,current)=>{
      const view=doc.defaultView,style=view?.getComputedStyle(n);
      if(!view||!style||n.dataset.slot!=="button"||!n.classList.contains("active:translate-y-px")||
        !n.matches(":active")||style.transform!=="none"||!/^0px 1px(?: 0px)?$/.test(style.translate)||
        style.pointerEvents!=="auto"||[style.rotate,style.scale].some(v=>v&&v!=="none"))return why("press-style");
      if(r.width<44||r.height<44||!inside(r,current.frame)||!inside(r,current.viewport))return why("press-clip");
      for(let a=n;a;a=a.parentElement){
        const cs=a===n?style:view.getComputedStyle(a),ar=a.getBoundingClientRect(),x=ar.left+a.clientLeft,y=ar.top+a.clientTop;
        if((a===n&&!sameBox(boxOf(ar),r))||cs.display==="none"||cs.visibility!=="visible"||Number(cs.opacity)!==1||
          [cs.transform,cs.rotate,cs.scale,cs.clipPath,cs.maskImage].some(v=>v&&v!=="none")||(a!==n&&cs.translate&&cs.translate!=="none")||
          !["visible","auto","scroll","hidden","clip","overlay"].includes(cs.overflowX)||!["visible","auto","scroll","hidden","clip","overlay"].includes(cs.overflowY)||
          (a!==n&&cs.overflowX!=="visible"&&(r.x<x||r.x+r.width>x+a.clientWidth))||
          (a!==n&&cs.overflowY!=="visible"&&(r.y<y||r.y+r.height>y+a.clientHeight)))return why("press-clip");
      }
      if(![[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]]
        .every(([x,y])=>n.contains(doc.elementFromPoint(r.x+r.width*x,r.y+r.height*y))))return why("press-hit");
      return null;
    };
    const check=(e,type)=>{
      const r=boxOf(n.getBoundingClientRect());
      if(!before)return why("before");
      if(!e.isTrusted)return why("trust");
      if(e.button!==0)return why("button");
      if(!n.isConnected)return why("detached");
      const changed=!sameBox(r,initialBox);
      const rectFailure={code:"event-box",delta:[delta(r.x-box.x),delta(r.y-box.y),delta(r.width-box.width),delta(r.height-box.height)]};
      if(changed&&(type!=="down"||s.down!==1||e.pointerType!=="mouse"||e.isPrimary!==true||
        r.x!==box.x||r.y!==box.y+1||r.width!==box.width||r.height!==box.height))return rectFailure;
      const current=readCurrent();
      if(!sameCurrent(current,initialCurrent)||!inside(r,current.frame)||!inside(r,current.viewport))return why("action-owner");
      let receipt={kind:"idle",box:r,current};
      if(changed){
        let failure;
        try{failure=checkedNativePress(r,current);}catch{return {...why("press-check"),delta:rectFailure.delta};}
        if(failure)return {...failure,delta:rectFailure.delta};
        receipt={kind:"native-y-one",box:r,current,active:true,transform:"none",translate:"y-one",native:true,clip:true,hit:true,sharedButton:true,primaryMouse:true};
      }
      if(!n.contains(e.target))return why("target");
      if(!n.contains(doc.elementFromPoint(e.clientX,e.clientY)))return why("event-hit");
      press[type]=receipt;
      return null;
    };
    const styleCategory=(value,individual)=>{
      if(typeof value!=="string"||!value)return "unknown";
      if(value==="none")return "none";
      if(individual&&/^0px 1px(?: 0px)?$/.test(value))return "y-one";
      if(!individual&&/^matrix\(1,\s*0,\s*0,\s*1,\s*0,\s*1\)$/.test(value))return "y-one";
      return "other";
    };
    const record=(type,failure)=>{
      s.valid=false;
      if(witness[type]!==null)return;
      let active="unknown",transform="unknown",translate="unknown";
      // Read event-time styles only for the first failed existing predicate.
      try{
        active=n.matches(":active")?"yes":"no";
        const style=doc.defaultView?.getComputedStyle(n);
        if(style){transform=styleCategory(style.transform,false);translate=styleCategory(style.translate,true);}
      }catch{/* diagnostic only */}
      witness[type]={...failure,active,transform,translate};
    };
    const down=e=>{s.down++;const failure=check(e,"down");if(failure)record("down",failure);else if(e.pointerType!=="mouse")record("down",why("pointer-type"));};
    const click=e=>{s.click++;const failure=check(e,"click");if(failure)record("click",failure);};
    n.addEventListener("pointerdown",down,true);n.addEventListener("click",click,true);
    return {s,witness,press,dispose(){n.removeEventListener("pointerdown",down,true);n.removeEventListener("click",click,true);}};
  },{action,owner,frame});
  const report=async value=>{
    try{
      const witness=await watch.evaluate(w=>w.witness);
      const beforeCodes=["native","disabled","tab-index","hidden","visibility","pointer-events","minimum-size","viewport","before-hit","action-owner"];
      const codes=["before","trust","button","detached","event-box","target","event-hit","pointer-type","action-owner","press-style","press-clip","press-hit","press-check"];
      const deltas=["same","plus-one","minus-one","plus-other","minus-other","nonfinite"];
      const styles=["none","y-one","other","unknown"];
      const finite=w=>w===null||(w&&codes.includes(w.code)&&Array.isArray(w.delta)&&
        (["event-box","press-style","press-clip","press-hit","press-check"].includes(w.code)?w.delta.length===4&&w.delta.every(d=>deltas.includes(d)):w.delta.length===0)&&
        ["yes","no","unknown"].includes(w.active)&&styles.includes(w.transform)&&styles.includes(w.translate));
      const count=v=>v===0?"0":v===1?"1":Number.isSafeInteger(v)&&v>=2?"2+":"unknown";
      const compact=w=>w===null?"none":[w.code,w.delta.join(".")||"none",w.active,w.transform,w.translate].join(",");
      if(witness&&(witness.before===null||beforeCodes.includes(witness.before))&&finite(witness.down)&&finite(witness.click))
        console.error("[empty-expanded-event] before="+(witness.before??"none")+" down="+count(value.down)+" click="+count(value.click)+
          " first-down="+compact(witness.down)+" first-click="+compact(witness.click));
      else console.error("[empty-expanded-event] unavailable");
    }catch{
      // Diagnostic failure must not replace the original strict event refusal.
      try{console.error("[empty-expanded-event] unavailable");}catch{/* diagnostic only */}
    }
  };
  try{
    const initial=await watch.evaluate(w=>w.s);
    if(!initial.valid)await report(initial);
    refuse(initial.valid,"event");
    await handle.click({timeout:5000});
    const value=await watch.evaluate(w=>w.s);
    if(!same(value,{down:1,click:1,valid:true}))await report(value);
    refuse(same(value,{down:1,click:1,valid:true}),"event");
    const press=await watch.evaluate(w=>w.press);refuse(press?.before&&press.down&&press.click,"event");
    return {action,events:value,press};
  }finally{await watch.evaluate(w=>w.dispose());await watch.dispose();}
}
const DEDICATED_DRAFT="  "+("Keep this exact synthetic draft. ".repeat(5))+"  ";
const DEDICATED_PHASES=["idle","dedicated-offer","dedicated-opened","dedicated-options","dedicated-draft","dedicated-returned"];
const FALLBACK='[data-testid="ambient-floating-conversation-fallback"]',CHOICE='[data-testid="compact-conversation-native-choice"]',PANE='[data-testid="compact-conversation-pane"]';
async function dedicatedRead(page,h,size,theme,baseline,owner,invoker,pane,phase){
  const result=await page.evaluate(({h,size,theme,baseline,owner,invoker,pane,phase,DRAFT,FALLBACK,CHOICE,PANE,CARD})=>{
    // Fixed labels only: no draft, DOM text, CSS values or screenshots on refusal.
    let predicate="none",detail="none";
    const check=(label,value)=>{if(value)predicate=label;return value;};
    const deny=label=>{detail=label;return false;};
    const roleNames=["status","close","composer","menu-toggle","listening-start","send","where","where_am_i","read_aloud","keep_going","next_chapter","undo","reading-speed","reading-voice"];
    const fail=(group,role)=>({dedicatedDiagnostic:true,group,predicate,detail,role:roleNames.includes(role)?role:"none"});
    const one=(base,s)=>{const nodes=base.querySelectorAll(s);return nodes.length===1?nodes[0]:null;};
    const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const good=b=>b&&Object.values(b).every(Number.isFinite)&&b.width>0&&b.height>0;
    const inside=(a,b)=>good(a)&&good(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
    const vv=visualViewport,frame={x:0,y:0,...size},safe=baseline.safe,clipValues=["auto","scroll","hidden","clip","overlay"];
    const styleClear=(n,opacity=1)=>{const s=getComputedStyle(n);return (s.display!=="none"||deny("display"))&&(s.visibility==="visible"||deny("visibility"))&&
      (Number(s.opacity)===opacity||deny("opacity"))&&
      (![s.transform,s.translate,s.rotate,s.scale,s.clipPath,s.maskImage].some(v=>v&&v!=="none")||deny("transformed-or-masked"));};
    const client=(n,b)=>({x:b.x+n.clientLeft,y:b.y+n.clientTop,width:n.clientWidth,height:n.clientHeight});
    const clipped=(n,b,selfOpacity=1)=>{
      if(!inside(b,safe))return deny("safe-containment");
      if(!n.isConnected)return deny("detached");
      if(!n.getClientRects().length)return deny("no-client-rect");
      if(n.closest('[hidden],[inert],[aria-hidden="true"]'))return deny("hidden-or-inert");
      for(let a=n;a;a=a.parentElement){
        const s=getComputedStyle(a);
        if(!styleClear(a,a===n?selfOpacity:1))return false;
        if(![...clipValues,"visible"].includes(s.overflowX)||![...clipValues,"visible"].includes(s.overflowY))return deny("unknown-overflow");
        if(a===n)continue;
        const c=client(a,rect(a));
        if((clipValues.includes(s.overflowX)&&(!good(c)||b.x<c.x||b.x+b.width>c.x+c.width))||
          (clipValues.includes(s.overflowY)&&(!good(c)||b.y<c.y||b.y+b.height>c.y+c.height)))return deny("ancestor-clip");
      }
      return true;
    };
    const samples=(n,b,edges=true)=>{
      const at=(x,y)=>{const hit=document.elementFromPoint(x,y);return !!hit&&n.contains(hit);};
      if(![.25,.5,.75].every(x=>[.25,.5,.75].every(y=>at(b.x+b.width*x,b.y+b.height*y))))return deny("grid-hit");
      if(!edges)return true;
      const dx=Math.min(2,b.width/4),dy=Math.min(2,b.height/4),cx=b.x+b.width/2,cy=b.y+b.height/2;
      return [[b.x+dx,cy],[b.x+b.width-dx,cy],[cx,b.y+dy],[cx,b.y+b.height-dy]].every(([x,y])=>at(x,y))||deny("edge-hit");
    };
    const kind=n=>n instanceof HTMLButtonElement&&n.type==="button"?"button":n instanceof HTMLInputElement&&["text","range"].includes(n.type)?n.type:n instanceof HTMLSelectElement?"select":null;
    const active=n=>!n.matches(":disabled")&&n.tabIndex>=0&&!n.closest('[aria-disabled="true"],fieldset[disabled]')&&getComputedStyle(n).pointerEvents==="auto";
    const interactive=(n,b)=>(kind(n)||deny("target-kind"))&&(b.width>=44||deny("target-width"))&&
      (b.height>=44||deny("target-height"))&&(active(n)||deny("target-inactive"))&&clipped(n,b)&&samples(n,b);
    const safetyNames=["listening-stop","turn-stop","reading-stop","retry-listening-stop","retry-turn-stop","pending-listening-stop","pending-turn-stop","collapse-blocked","alert"];
    const anySafety=()=>[...document.querySelectorAll('button[data-testid="ambient-action-stop"],button[data-testid="ambient-stop-speaking"]')].some(n=>!n.disabled)||
      !!document.querySelector('[data-testid="ambient-start-pending"],[data-testid="ambient-start-unconfirmed"],[data-testid="ambient-return-protected-status"],[data-compact-recovery-control],'+safetyNames.map(x=>'[data-compact-conversation-target="'+x+'"]').join(","));
    if(check("viewport-present",(!vv))||
      check("scale",(vv.scale!==1))||
      check("offset-left",(vv.offsetLeft!==0))||
      check("offset-top",(vv.offsetTop!==0))||
      check("viewport-width",(vv.width!==size.width))||
      check("viewport-height",(vv.height!==size.height))||
      check("window-width",(innerWidth!==size.width))||
      check("window-height",(innerHeight!==size.height))||
      check("theme",(document.documentElement.dataset.theme!==theme))||
      check("safe-frame",(!inside(safe,frame)))||
      check("workspace-connected",(!h.workspace.isConnected))||
      check("workspace-unique",(one(document,'[data-testid="workspace-view"]')!==h.workspace))||
      check("anchor-connected",(!h.anchor.isConnected))||
      check("anchor-unique",(one(h.workspace,'[data-testid="ambient-panel"]')!==h.anchor))||
      check("anchor-hidden",(!h.anchor.hidden))||
      check("card-connected",(!h.card.isConnected))||
      check("add-connected",(!h.add.isConnected))||
      check("add-owned",(!h.card.contains(h.add)))||
      check("avatar-detached",(h.avatar.isConnected))||
      check("portal-detached",(h.portal.isConnected))||
      check("manuscript-absent",(h.workspace.querySelector('[data-testid="manuscript-text"],.manuscript-page,.cm-editor')))||
      check("floating-absent",(document.querySelector(CARD+'[data-paint-qualified="true"]')))||
      check("owner-connected",(!owner?.isConnected))||
      check("owner-unique",(one(document,FALLBACK)!==owner))||
      check("owner-contained",(!h.workspace.contains(owner)))||
      check("invoker-connected",(!invoker?.isConnected))||
      check("invoker-unique",(one(document,CHOICE)!==invoker))||
      check("invoker-contained",(!owner.contains(invoker)))||
      check("safety-absent",(anySafety())))return fail("common");
    const field=one(document,'[data-testid="ambient-input"]');
    if(check("native-text-field",(!(field instanceof HTMLInputElement)))||
      check("field-type",(field.type!=="text"))||
      check("field-disabled",(field.disabled))||
      check("field-readonly",(field.readOnly)))return fail("field");
    const selection={start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection,scrollLeft:field.scrollLeft,focused:field===document.activeElement};
    if(check("start-integer",(!Number.isSafeInteger(selection.start)))||
      check("end-integer",(!Number.isSafeInteger(selection.end)))||
      check("direction-valid",(!["none","forward","backward"].includes(selection.direction)))||
      check("scroll-finite",(!Number.isFinite(selection.scrollLeft)))||
      check("scroll-nonnegative",(selection.scrollLeft<0)))return fail("selection");
    const outer=rect(owner),choice=rect(invoker);
    const dialogs=[...document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"]')].filter(n=>n.getClientRects().length>0&&!n.closest('[hidden],[inert],[aria-hidden="true"]'));
    if(phase==="dedicated-offer"){
      const reason=owner.getAttribute("data-compact-conversation-offer-reason"),stage=owner.getAttribute("data-compact-conversation-offer-stage");
      if(check("current-refusal",(owner.getAttribute("data-voice-layer-refusal")!=="avatar-unavailable"))||
      check("current-stage",(owner.getAttribute("data-voice-layer-refusal-stage")!==null))||
      check("historical-terminal",(!((reason==="protected-space"&&stage==="overlap-refused")||(reason==="insufficient-space"&&stage==="card-size"))))||
      check("historical-probe",(owner.getAttribute("data-compact-conversation-offer-probe")!=="narrow"))||
      check("historical-count",(owner.getAttribute("data-compact-conversation-offer-count")!=="3"))||
      check("modal-absent",(dialogs.length))||
      check("pane-absent",(document.querySelector(PANE)))||
      check("empty-draft",(field.value!==""))||
      check("field-owned",(!owner.contains(field)))||
      check("native-choice",(!(invoker instanceof HTMLButtonElement)))||
      check("choice-label",(invoker.textContent.trim()!=="Open dedicated conversation"))||
      check("choice-containment",(!inside(choice,outer)))||
      check("choice-interactive",(!interactive(invoker,choice))))return fail("offer");
      return {outer,choice,currentRefusal:"avatar-unavailable",historical:{reason,stage,probe:"narrow",count:3},avatarDetached:true,ownerCurrent:true,oneComposer:true,choiceHit:true};
    }
    if(check("known-phase",(!["dedicated-opened","dedicated-options","dedicated-draft","dedicated-returned"].includes(phase))))return fail("phase");
    const drafted=phase==="dedicated-draft"||phase==="dedicated-returned";
    if(check("exact-draft",(field.value!==(drafted?DRAFT:"")))||
      (drafted&&(check("caret-focus",!selection.focused)||check("caret-start",selection.start!==DRAFT.length-4)||
        check("caret-end",selection.end!==DRAFT.length)||check("caret-direction",selection.direction!=="backward")||
        check("caret-scroll",selection.scrollLeft<=0)))){
      const refusal=fail("draft");
      if(phase==="dedicated-returned"){
        // Failure-only observations from this exact read; never focus, scroll or
        // simulate a returned control. Only fixed identities and booleans leave it.
        const focus=document.activeElement,b=rect(field);
        const focusKind=!focus?"none":focus===field?"field":focus===invoker?"invoker":
          focus===document.body?"body":focus===document.documentElement?"document-element":
          focus===owner?"fallback":focus===pane?"pane":
          owner.contains(focus)?"other-fallback":pane?.contains(focus)?"other-pane":
          h.workspace.contains(focus)?"other-workspace":"other";
        return {...refusal,returnFocus:{focusKind,documentFocused:document.hasFocus(),
          paneDetached:!pane?.isConnected,paneAbsent:!document.querySelector(PANE),noDialog:dialogs.length===0,
          anchorReturned:h.anchor.dataset.ambientPresentation==="floating-conversation-fallback",
          sameOwner:owner.contains(field),fieldInOwner:inside(b,outer),fieldInSafe:inside(b,safe),
          field44:good(b)&&b.width>=44&&b.height>=44,fieldActive:active(field),
          fieldClip:clipped(field,b),fieldHits:good(b)&&samples(field,b),
          noRecovery:!owner.querySelector('[data-testid="ambient-check-returned-controls"]'),
          collapsePresent:!!owner.querySelector('[data-testid="ambient-floating-conversation-collapse"]'),
          exactRaw:field.value===DRAFT,caretFocus:selection.focused,
          caretStart:selection.start===DRAFT.length-4,caretEnd:selection.end===DRAFT.length,
          caretBackward:selection.direction==="backward",caretScrolled:selection.scrollLeft>0}};
      }
      return refusal;
    }
    if(phase==="dedicated-returned"){
      const b=rect(field);
      if(check("pane-detached",(pane?.isConnected))||
      check("pane-absent",(document.querySelector(PANE)))||
      check("modal-absent",(dialogs.length))||
      check("field-owned",(!owner.contains(field)))||
      check("field-contained",(!inside(b,outer)))||
      check("field-interactive",(!interactive(field,b)))||
      check("anchor-presentation",(h.anchor.dataset.ambientPresentation!=="floating-conversation-fallback"))||
      check("no-return-check",(owner.querySelector('[data-testid="ambient-check-returned-controls"]')))||
      check("collapse-present",(!owner.querySelector('[data-testid="ambient-floating-conversation-collapse"]'))))return fail("returned");
      return {outer,box:b,selection,draft:field.value.length,draftText:field.value,ownerCurrent:true,oneComposer:true,nativeClosed:true,returnedExposed:true,protectedWork:"not-observed"};
    }
    if(check("native-dialog",(!(pane instanceof HTMLDialogElement)))||
      check("connected",(!pane.isConnected))||
      check("unique",(one(document,PANE)!==pane))||
      check("open",(!pane.open))||
      check("top-layer",(!pane.matches(":modal")))||
      check("body-parent",(pane.parentElement!==document.body))||
      check("aria-modal",(pane.getAttribute("aria-modal")!=="true"))||
      check("modal-count",(dialogs.length!==1))||
      check("modal-identity",(dialogs[0]!==pane))||
      check("field-in-dialog",(!pane.contains(field)))||
      check("field-not-in-owner",(owner.contains(field)))||
      check("invoker-disabled",(!invoker.disabled))||
      check("anchor-presentation",(h.anchor.dataset.ambientPresentation!=="dedicated-conversation"))||
      check("no-return-check",(owner.querySelector('[data-testid="ambient-check-returned-controls"]'))))return fail("native");
    const panel=rect(pane);
    // The real native top layer must retain focus and take every sampled backdrop hit.
    const focusInside=pane.contains(document.activeElement),backdropPoints=[];
    for(const x of [.02,.25,.5,.75,.98])for(const y of [.02,.25,.5,.75,.98]){
      const px=frame.width*x,py=frame.height*y;
      if(px<panel.x||px>=panel.x+panel.width||py<panel.y||py>=panel.y+panel.height)backdropPoints.push([px,py]);
    }
    const backgroundInert=backdropPoints.length>0&&backdropPoints.every(([x,y])=>{
      const hit=document.elementFromPoint(x,y);return !!hit&&pane.contains(hit)&&!h.workspace.contains(hit)&&!owner.contains(hit);
    });
    if(check("inside",(!focusInside))||
      check("background-inert",(!backgroundInert))||
      check("add-native",(!(h.add instanceof HTMLButtonElement)))||
      check("add-enabled",(h.add.disabled))||
      check("add-focusable",(h.add.tabIndex<0)))return fail("focus");
    // Test the known previously reachable underlying chapter button, never trigger its click.
    const capturedFocus=document.activeElement;
    h.add.focus({preventScroll:true});
    const focusProbeBlocked=document.activeElement===capturedFocus&&pane.contains(document.activeElement);
    if(check("retained",(!focusProbeBlocked)))return fail("focus-probe");
    const transcript=one(pane,'[data-testid="compact-conversation-transcript"]'),log=transcript&&one(transcript,'[data-testid="floating-voice-conversation-messages"][role="log"]');
    if(check("transcript-present",(!transcript))||
      check("log-present",(!log))||
      check("transcript-parent",(transcript.parentElement!==pane))||
      check("log-parent",(log.parentElement!==transcript))||
      check("pane-clip",(!clipped(pane,panel)))||
      check("pane-hit",(!samples(pane,panel,false))))return fail("transcript-structure");
    const tr=rect(transcript),cl=client(transcript,tr),ts=getComputedStyle(transcript);
    if(check("panel-containment",(!inside(tr,panel)))||
      check("client-containment",(!inside(cl,tr)))||
      check("clip",(!clipped(transcript,tr)))||
      check("minimum-height",(cl.height<48))||
      check("hit",(!samples(transcript,cl)))||
      check("horizontal-scroll",(transcript.scrollLeft!==0))||
      check("scroll-top-finite",(!Number.isFinite(transcript.scrollTop)))||
      check("scroll-height-finite",(!Number.isFinite(transcript.scrollHeight)))||
      check("scroll-height-minimum",(transcript.scrollHeight<cl.height))||
      check("scroll-top-minimum",(transcript.scrollTop<0))||
      check("scroll-top-maximum",(transcript.scrollTop>transcript.scrollHeight-cl.height))||
      check("overflow-y",(!["auto","scroll"].includes(ts.overflowY)))||
      check("overflow-x",(!["hidden","clip"].includes(ts.overflowX)))||
      check("empty-messages",(transcript.querySelector('[data-testid="floating-voice-human-message"],[data-testid="floating-voice-assistant-message"]'))))return fail("transcript");
    const expected=["status","close","composer","menu-toggle","listening-start",...(drafted?["send"]:[])].sort(),roles=[];
    for(const n of pane.querySelectorAll('[data-compact-conversation-target]')){
      const name=n.getAttribute("data-compact-conversation-target"),b=rect(n),k=kind(n);
      if(check("panel-containment",(!inside(b,panel)))||
      check("transcript-overlap",(overlap(b,tr)))||
      check("sibling-overlap",(roles.some(o=>overlap(o.box,b))))||
      check("clip",(!clipped(n,b)))||
      check("kind-interactive",((name==="status"?(k!==null||!n.textContent.trim()||!samples(n,b,false)):
          (k!==(name==="composer"?"text":"button")||!interactive(n,b))))))return fail("role",name);
      roles.push({name,box:b,kind:k??"status",hit:true,clip:true});
    }
    if(check("exact-cardinality",(JSON.stringify(roles.map(r=>r.name).sort())!==JSON.stringify(expected))))return fail("roles");
    const menu=one(pane,'[data-compact-conversation-target="menu-toggle"]'),details=one(transcript,'[data-testid="compact-conversation-details"]'),wantOptions=phase==="dedicated-options";
    if(check("menu-present",(!menu))||
      check("details-present",(!details))||
      check("details-parent",(details.parentElement!==transcript))||
      check("details-hidden",(details.hidden===wantOptions))||
      check("expanded",(menu.getAttribute("aria-expanded")!==String(wantOptions)))||
      check("controls-id",(!details.id))||
      check("controls-match",(menu.getAttribute("aria-controls")!==details.id)))return fail("options-menu");
    const options=[],allowed=["where","where_am_i","read_aloud","keep_going","next_chapter","undo","reading-speed","reading-voice"];
    if(wantOptions)for(const n of details.querySelectorAll("[data-compact-conversation-option]")){
      const name=n.getAttribute("data-compact-conversation-option"),b=rect(n),k=kind(n);
      const top=b.y-cl.y+transcript.scrollTop,bottom=top+b.height,exposed=inside(b,cl);
      if(check("allowed",(!allowed.includes(name)))||
      check("collision",(options.some(o=>o.name===name||overlap(o.box,b))))||
      check("rect-valid",(!good(b)))||
      check("minimum-width",(b.width<44))||
      check("minimum-height",(b.height<44))||
      check("active",(!active(n)))||
      check("kind",(k!==(name==="reading-speed"?"range":name==="reading-voice"?"select":"button")))||
      check("left-contained",(b.x<cl.x))||
      check("right-contained",(b.x+b.width>cl.x+cl.width))||
      check("top-contained",(top<0))||
      check("bottom-contained",(bottom>transcript.scrollHeight))||
      check("reachable",(Math.max(0,bottom-cl.height)>Math.min(top,transcript.scrollHeight-cl.height)))||
      check("exposed-interactive",((exposed&&!interactive(n,b)))))return fail("option",name);
      for(let a=n;a&&a!==transcript;a=a.parentElement){const cs=getComputedStyle(a);if(check("clear",(!styleClear(a)))||
      check("position",(!["static","relative"].includes(cs.position)))||
      check("overflow",((a!==n&&(cs.overflowX!=="visible"||cs.overflowY!=="visible")))))return fail("option-ancestor",name);}
      options.push({name,box:b,kind:k,top,bottom,exposed,hit:exposed});
    }
    if(check("maximum",(options.length>8))||
      check("speed-present",((wantOptions&&!options.some(o=>o.name==="reading-speed")))))return fail("options-count");
    const send=one(pane,'[data-testid="ambient-send"]'),sb=send&&rect(send);
    if(check("native-button",(!(send instanceof HTMLButtonElement)))||
      check("type",(send.type!=="button"))||
      check("panel-contained",(!inside(sb,panel)))||
      check("minimum-width",(sb.width<44))||
      check("minimum-height",(sb.height<44))||
      check("disabled-state",(send.disabled===drafted)))return fail("send-geometry");
    // Only this actual disabled native Send receives the shared Button's exact intentional dim state.
    // Its ancestors, clipping and geometry remain strict; disabled Send must have no hits.
    const sendStyle=getComputedStyle(send),opacity=Number(sendStyle.opacity),pointerEvents=sendStyle.pointerEvents,nativeDisabled=send.matches(":disabled");
    if(check("native-disabled",(nativeDisabled!==send.disabled))||
      check("opacity",(opacity!==(drafted?1:.4)))||
      check("pointer-events",(pointerEvents!==(drafted?"auto":"none")))||
      check("clip",(!clipped(send,sb,drafted?1:.4))))return fail("send-style");
    const sendPoints=[];
    for(const x of [.25,.5,.75])for(const y of [.25,.5,.75])sendPoints.push([sb.x+sb.width*x,sb.y+sb.height*y]);
    const dx=Math.min(2,sb.width/4),dy=Math.min(2,sb.height/4),cx=sb.x+sb.width/2,cy=sb.y+sb.height/2;
    sendPoints.push([sb.x+dx,cy],[sb.x+sb.width-dx,cy],[cx,sb.y+dy],[cx,sb.y+sb.height-dy]);
    let hits=0;
    for(const [x,y] of sendPoints){const hit=document.elementFromPoint(x,y);if(check("hit-present",(!hit))||
      check("hit-in-pane",(!pane.contains(hit))))return fail("send-hit-owner");if(send.contains(hit))hits++;}
    if(check("exact-count",(hits!==(drafted?13:0))))return fail("send-hit-count");
    return {panel,transcript:tr,client:cl,roles,options,scrollTop:transcript.scrollTop,scrollHeight:transcript.scrollHeight,
      selection,draft:field.value.length,draftText:field.value,send:{box:sb,disabled:send.disabled,nativeDisabled,opacity,pointerEvents,hits},nativeModal:true,focusInside,backgroundInert,focusProbeBlocked,backdropSamples:backdropPoints.length,ownerCurrent:true,oneComposer:true,protectedWork:"not-observed"};
  },{h,size,theme,baseline,owner,invoker,pane,phase,DRAFT:DEDICATED_DRAFT,FALLBACK,CHOICE,PANE,CARD});
  if(result?.dedicatedDiagnostic){
    // The original caller still receives null and refuses: this is failure-only console evidence.
    console.error("[empty-dedicated-refusal]",JSON.stringify({phase,group:result.group,predicate:result.predicate,detail:result.detail,role:result.role,
      ...(result.returnFocus?{returnFocus:result.returnFocus}:{})}));
    return null;
  }
  return result;
}
async function dedicatedJourney(page,h,size,theme,idle,held,events,snapshot){
  const watch=await watchExpansion(page,h);let owner,invoker,pane;
  const hold=async selector=>{const v=await unique(page,selector);held.push(v);return v;};
  const read=async phase=>{
    const result=await dedicatedRead(page,h,size,theme,idle,owner,invoker,pane,phase);
    refuse(result,phase==="dedicated-offer"?"dedicated-offer-unavailable":"dedicated-geometry");return result;
  };
  try{
    events.push(await trustedClick(page,h.avatar,"avatar-open",h.aside,h.slot));
    await page.waitForFunction(({card,fallback})=>document.querySelector(card)?.getAttribute("data-paint-qualified")==="true"||
      !!document.querySelector(fallback),{card:CARD,fallback:FALLBACK});
    await stable(page);
    // This distinct route does not award floating placement or synthesize a receipt.
    if(await page.locator(FALLBACK).count()!==1||await page.locator(CHOICE).count()!==1){
      await reportExpandedNoFit(page,h);await reportExpansionOccurrences(watch);
      console.error("[empty-dedicated-offer] unoffered-or-ambiguous");throw new Refusal("dedicated-offer-unavailable");
    }
    owner=await hold(FALLBACK);invoker=await hold(CHOICE);
    const offer=await dedicatedRead(page,h,size,theme,idle,owner,invoker,null,"dedicated-offer");
    if(!offer){await reportExpandedNoFit(page,h);await reportExpansionOccurrences(watch);
      console.error("[empty-dedicated-offer] current-offer-not-reachable");throw new Refusal("dedicated-offer-unavailable");}
    await snapshot("dedicated-offer",()=>read("dedicated-offer"));
  }finally{await stopExpansionWatch(watch);}
  events.push(await trustedClick(page,invoker,"dedicated-open",owner,owner));
  await page.locator(PANE+'[open]').waitFor({state:"visible"});pane=await hold(PANE);
  await snapshot("dedicated-opened",()=>read("dedicated-opened"));
  const menu=await hold(PANE+' [data-compact-conversation-target="menu-toggle"]');
  events.push(await trustedClick(page,menu,"dedicated-options-open",pane,pane));
  await page.waitForFunction(({menu})=>menu.isConnected&&menu.getAttribute("aria-expanded")==="true",{menu});
  await snapshot("dedicated-options",()=>read("dedicated-options"));
  events.push(await trustedClick(page,menu,"dedicated-options-close",pane,pane));
  await page.waitForFunction(({menu})=>menu.isConnected&&menu.getAttribute("aria-expanded")==="false",{menu});
  const field=await hold(PANE+' [data-testid="ambient-input"]');
  await field.click();const focused=await field.evaluate(n=>n===n.ownerDocument.activeElement);
  if(!focused)console.error("[empty-dedicated-refusal]",JSON.stringify({phase:"dedicated-draft",group:"field-focus",predicate:"active",detail:"none",role:"composer"}));
  refuse(focused,"dedicated-geometry");
  const draftWatch=await field.evaluateHandle(n=>{
    const receipt={input:0,end:0,left:0,trusted:true};
    const input=e=>{receipt.input++;if(!e.isTrusted||e.target!==n)receipt.trusted=false;};
    const key=e=>{if(!e.isTrusted||e.target!==n)receipt.trusted=false;
      if(e.key==="End"){receipt.end++;if(e.shiftKey)receipt.trusted=false;}
      if(e.key==="ArrowLeft"){receipt.left++;if(!e.shiftKey)receipt.trusted=false;}};
    n.addEventListener("input",input,true);n.addEventListener("keydown",key,true);
    return {receipt,dispose(){n.removeEventListener("input",input,true);n.removeEventListener("keydown",key,true);}};
  });
  let draftEvents;
  try{
    await field.type(DEDICATED_DRAFT);
    await field.press("End");for(let i=0;i<4;i++)await field.press("Shift+ArrowLeft");
    draftEvents=await draftWatch.evaluate(w=>w.receipt);
    refuse(same(draftEvents,{input:DEDICATED_DRAFT.length,end:1,left:4,trusted:true}),"event");
  }finally{await draftWatch.evaluate(w=>w.dispose());await draftWatch.dispose();}
  await stable(page);
  const before=await read("dedicated-draft");
  await snapshot("dedicated-draft",()=>read("dedicated-draft"));
  const close=await hold(PANE+' [data-testid="compact-conversation-close"]');
  events.push(await trustedClick(page,close,"dedicated-close",pane,pane));
  await page.locator(PANE).waitFor({state:"detached"});
  refuse(await field.evaluate(n=>!n.isConnected)&&await owner.evaluate(n=>n.isConnected),"physical-owner");
  await stable(page);
  const returned=await read("dedicated-returned"),sameSelection=same(returned.selection,before.selection);
  if(!sameSelection)console.error("[empty-dedicated-refusal]",JSON.stringify({phase:"dedicated-returned",group:"selection",predicate:"exact-return",detail:"none",role:"composer"}));
  refuse(sameSelection,"dedicated-geometry");
  await snapshot("dedicated-returned",()=>read("dedicated-returned"));
  return {offered:true,opened:true,optionsOpenedAndClosed:true,closed:true,sameFallback:true,rawDraftReturned:true,focusReturned:true,protectedWork:"not-run",draftEvents};
}
async function one(browser,origin,size,theme,commit){
  const context=await browser.newContext({viewport:size,colorScheme:theme,serviceWorkers:"block",deviceScaleFactor:1,acceptDownloads:false});
  let unsafe=false,pageError=false,result;const safe=()=>refuse(!unsafe&&!pageError,"unsafe");
  try{
    await context.addInitScript(()=>{
      let count=0;const devices=navigator.mediaDevices;
      if(devices)for(const name of ["getUserMedia","getDisplayMedia"])if(typeof devices[name]==="function")Object.defineProperty(devices,name,{configurable:false,writable:false,value:()=>{count++;return Promise.reject(new DOMException("Synthetic media refused","NotAllowedError"));}});
      if(window.speechSynthesis&&typeof window.speechSynthesis.speak==="function")Object.defineProperty(window.speechSynthesis,"speak",{configurable:false,writable:false,value:()=>{count++;throw Error("Synthetic speech refused");}});
      Object.defineProperty(window,"jmc250EmptyGuards",{configurable:false,value:()=>count});
    });
    await context.route("**/*",async route=>{const req=route.request();if(new URL(req.url()).origin===origin&&["GET","HEAD"].includes(req.method()))await route.continue();else{unsafe=true;await route.abort();}});
    await context.routeWebSocket("**/*",socket=>{unsafe=true;socket.close();});
    const page=await context.newPage();context.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("download",d=>{unsafe=true;void d.cancel().catch(()=>{});});page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});page.on("pageerror",()=>{pageError=true;});
    page.setDefaultTimeout(8000);
    stage="fixture";await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor();await page.getByTestId("use-browser-storage").click();await page.getByTestId("library-view").waitFor();
    const bookId=await page.evaluate(async title=>{
      const studio=window.studio;if(studio?.platform!=="web")return null;
      const list=await studio.books.listWithIssues();if(!list.ok||list.data.bookReadIssues.length||list.data.books.length)return null;
      const book=await studio.books.create({title});return book.ok&&book.data.title===title?book.data.id:null;
    },title);
    refuse(typeof bookId==="string"&&/^book_[A-Za-z0-9-]{6,}$/.test(bookId),"fixture");
    const created=await source(page,commit,bookId,0);await page.reload();await page.getByTestId("library-view").waitFor();
    const before=await source(page,commit,bookId,0);refuse(same(created,before),"cold-empty");safe();
    stage="open";const card=page.getByTestId("book-card").filter({has:page.getByRole("heading",{name:title,exact:true})});
    await card.waitFor({state:"visible"});refuse(await card.count()===1&&await page.getByTestId("book-card").count()===1,"fixture");
    await card.click(); // Library opening is setup, not this capture's qualified action.
    await page.getByTestId("workspace-view").waitFor();await page.locator(SELECTORS.card).waitFor();
    stage="idle";await page.locator(SELECTORS.avatar).waitFor({state:"visible"});
    await page.waitForFunction(()=>document.querySelector('[data-testid="ambient-panel"]')?.hidden===true);

    const handles={};const held=[];try{
      const keep=async selector=>{const h=await unique(page,selector);held.push(h);return h;};
      for(const [key,selector]of Object.entries(SELECTORS))handles[key]=await keep(selector);
      await stable(page);const idle=await measure(page,handles,size,theme),frames=[],events=[];
      const snapshot=async(phase,read)=>{
        safe();await stable(page);const proof=await read();
        const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});await stable(page);
        refuse(same(proof,await read()),"unstable-frame");safe();frames.push({phase,png,proof,size:fallbackOnly&&phase.startsWith("fallback-")?fallbackSize:size});
      };
      await snapshot("idle",()=>measure(page,handles,size,theme));
      if(dedicatedOnly){
        stage="dedicated";
        const dedicated=await dedicatedJourney(page,handles,size,theme,idle,held,events,snapshot);
        stage="cold";const after=await source(page,commit,bookId,0);refuse(same(before,after),"source-read");
        await page.reload();await page.getByTestId("library-view").waitFor();
        const cold=await source(page,commit,bookId,0);refuse(same(before,cold),"cold-empty");safe();
        result={frames,events,dedicated,emptyBefore:before.digest,emptyAfter:after.digest,emptyCold:cold.digest,
          ambient:before.ambient,sourceSafe:true};
      }else{
      stage="expand";let layer;
      const openWatch=await watchExpansion(page,handles);
      try{
        events.push(await trustedClick(page,handles.avatar,"avatar-open",handles.aside,handles.slot));
        layer=await expandReady(page,handles,openWatch);held.push(layer);
      }finally{await stopExpansionWatch(openWatch);}
      const read=phase=>expanded(page,handles,layer,idle,theme,phase);
      await snapshot("opened",()=>read("opened"));
      stage="options";const options=await keep('[data-testid="floating-voice-conversation-options"]');
      events.push(await trustedClick(page,options,"options-open",layer,layer));
      await page.waitForFunction(()=>document.querySelector('[data-testid="floating-voice-conversation-options"]')?.getAttribute("aria-expanded")==="true");
      await stable(page);let opt=await read("options");
      const speed=await keep('[data-testid="ambient-reading-speed"]'),tr=await keep('[data-testid="floating-voice-conversation-transcript"]');
      const beforeSpeed=await speed.evaluate(n=>({value:n.value,min:n.min,max:n.max,step:n.step}));
      refuse(beforeSpeed.min==="0.25"&&beforeSpeed.max==="4"&&beforeSpeed.step==="0.25"&&Number.isFinite(Number(beforeSpeed.value))&&
        Number(beforeSpeed.value)>=.25&&Number(beforeSpeed.value)<=4,"range");
      const range=opt.options.find(o=>o.name==="reading-speed");refuse(range&&!range.disabled,"range");
      if(!range.onScreen){
        const dest=Math.max(0,Math.min(range.top,opt.scrollHeight-opt.client.height)),delta=dest-opt.scrollTop;
        refuse(Number.isFinite(delta)&&delta!==0,"scroll");
        await page.mouse.move(opt.client.x+opt.client.width/2,opt.client.y+opt.client.height/2);
        await page.mouse.wheel(0,delta);
        await page.waitForFunction(({tr,old})=>tr.isConnected&&tr.scrollTop!==old,{tr,old:opt.scrollTop});
        await stable(page);opt=await read("options");
      }
      refuse(opt.options.some(o=>o.name==="reading-speed"&&o.onScreen&&o.hit),"range");
      const direction=Number(beforeSpeed.value)<4?"ArrowRight":"ArrowLeft",expectedValue=Number(beforeSpeed.value)+(direction==="ArrowRight"?.25:-.25);
      const rangeWatch=await speed.evaluateHandle(n=>{
        const state={keys:0,inputs:0,changes:0,valid:true};
        const key=e=>{if(!["ArrowRight","ArrowLeft"].includes(e.key)||!e.isTrusted||e.target!==n)state.valid=false;state.keys++;};
        const input=e=>{if(!e.isTrusted||e.target!==n)state.valid=false;state.inputs++;};
        const change=e=>{if(!e.isTrusted||e.target!==n)state.valid=false;state.changes++;};
        n.addEventListener("keydown",key,true);n.addEventListener("input",input,true);n.addEventListener("change",change,true);
        return {state,dispose(){n.removeEventListener("keydown",key,true);n.removeEventListener("input",input,true);n.removeEventListener("change",change,true);}};
      });
      let rangeEvents;
      try{
        await speed.press(direction);await page.waitForFunction(({speed,v})=>speed.isConnected&&Number(speed.value)===v,{speed,v:expectedValue});
        await speed.press(direction==="ArrowRight"?"ArrowLeft":"ArrowRight");
        await page.waitForFunction(({speed,v})=>speed.isConnected&&speed.value===v,{speed,v:beforeSpeed.value});
        rangeEvents=await rangeWatch.evaluate(w=>w.state);
        refuse(same(rangeEvents,{keys:2,inputs:2,changes:2,valid:true}),"range");
      }finally{await rangeWatch.evaluate(w=>w.dispose());await rangeWatch.dispose();}
      await snapshot("options",()=>read("options"));
      const rangeReceipt={before:Number(beforeSpeed.value),changed:expectedValue,after:Number(await speed.evaluate(n=>n.value)),native:true,restored:true,events:rangeEvents};
      events.push(await trustedClick(page,options,"options-close",layer,layer));
      await page.waitForFunction(()=>document.querySelector('[data-testid="floating-voice-conversation-options"]')?.getAttribute("aria-expanded")==="false");
      stage="draft";const field=await keep('[data-testid="ambient-input"]');
      await field.click();refuse(await field.evaluate(n=>n.isConnected&&n===n.ownerDocument.activeElement),"physical-owner");await field.type(DRAFT);
      await field.press("Home");for(let i=0;i<5;i++)await field.press("ArrowRight");for(let i=0;i<4;i++)await field.press("Shift+ArrowRight");
      await snapshot("draft",()=>read("draft"));
      const close=await keep('[data-testid="floating-voice-conversation-close"]');
      events.push(await trustedClick(page,close,"collapse",layer,layer));await page.locator(CARD).waitFor({state:"detached"});
      refuse(await layer.evaluate(n=>!n.isConnected),"physical-owner");
      await page.getByRole("button",{name:"Open conversation, draft retained",exact:true}).waitFor();
      for(const key of ["portal","aside","avatar"]) {
        const next=await keep(SELECTORS[key]);handles[key]=next;
      }
      await stable(page);
      const collapsed=await measure(page,handles,size,theme,true);refuse(same(collapsed,idle),"unstable-frame");
      const reopenWatch=await watchExpansion(page,handles);
      try{
        events.push(await trustedClick(page,handles.avatar,"avatar-reopen",handles.aside,handles.slot));layer=await expandReady(page,handles,reopenWatch);held.push(layer);
      }finally{await stopExpansionWatch(reopenWatch);}
      await page.waitForFunction(()=>{const n=document.querySelector('[data-testid="ambient-input"]');return n instanceof HTMLInputElement&&n===document.activeElement&&n.selectionStart===5&&n.selectionEnd===9;});
      await snapshot("reopened",()=>read("reopened"));
      let fallbackReceipt=null;
      if(fallbackOnly){
        stage="fallback";await page.setViewportSize(fallbackSize);
        const fallbackSelector='[data-testid="ambient-floating-conversation-fallback"]';
        await page.locator(fallbackSelector).waitFor({state:"visible"});
        refuse(await page.locator(CARD+'[data-paint-qualified="true"]').count()===0,"fallback");
        const first=await keep(fallbackSelector);
        const input=await keep(fallbackSelector+' [data-testid="ambient-input"]');
        refuse(await input.evaluate(n=>n.value)===DRAFT,"fallback");
        await input.click();await input.press("Home");for(let i=0;i<5;i++)await input.press("ArrowRight");for(let i=0;i<4;i++)await input.press("Shift+ArrowRight");
        const fallbackRead=async(owner=first,field=input)=>{const proof=await page.evaluate(({first,input,fallbackSelector,DRAFT})=>{
          const r=n=>{const b=n.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height};};
          const box=r(input),outer=r(first),vv=visualViewport;
          const contained=(a,b)=>a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
          if(!first.isConnected||document.querySelectorAll(fallbackSelector).length!==1||document.querySelector(fallbackSelector)!==first||
            !input.isConnected||!first.contains(input)||input.value!==DRAFT||input.disabled||input.readOnly||input!==document.activeElement||
            input.selectionStart!==5||input.selectionEnd!==9||input.closest('[hidden],[inert],[aria-hidden=true]')||!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||
            ![outer,box].every(b=>Object.values(b).every(Number.isFinite)&&b.width>0&&b.height>0)||box.width<44||box.height<44||
            !contained(box,outer)||!contained(box,{x:0,y:0,width:vv.width,height:vv.height})||
            ![[.25,.25],[.75,.25],[.5,.5],[.25,.75],[.75,.75]].every(([x,y])=>input.contains(document.elementFromPoint(box.x+x*box.width,box.y+y*box.height))))return null;
          for(let node=input;node;node=node.parentElement){
            const css=getComputedStyle(node),b=r(node),x=b.x+node.clientLeft,y=b.y+node.clientTop;
            if(css.display==="none"||css.visibility!=="visible"||Number(css.opacity)!==1||
              [css.transform,css.translate,css.rotate,css.scale,css.clipPath,css.maskImage].some(v=>v&&v!=="none")||
              !["visible","auto","scroll","hidden","clip","overlay"].includes(css.overflowX)||!["visible","auto","scroll","hidden","clip","overlay"].includes(css.overflowY)||
              (node!==input&&css.overflowX!=="visible"&&(box.x<x||box.x+box.width>x+node.clientWidth))||
              (node!==input&&css.overflowY!=="visible"&&(box.y<y||box.y+box.height>y+node.clientHeight)))return null;
          }
          return {box,outer,selection:{start:5,end:9,focused:true},draft:DRAFT.length,localFallback:true,clip:true,hit:true};
        },{first:owner,input:field,fallbackSelector,DRAFT});refuse(proof,"fallback");return proof;};
        await snapshot("fallback-before",fallbackRead);
        const collapse=await keep(fallbackSelector+' [data-testid="ambient-floating-conversation-collapse"]');events.push(await trustedClick(page,collapse,"fallback-collapse",first,first));
        await page.locator(fallbackSelector).waitFor({state:"detached"});
        const local=await keep('[data-testid="ambient-toggle"]');
        events.push(await trustedClick(page,local,"fallback-reopen",handles.anchor,handles.anchor));await page.locator(fallbackSelector).waitFor({state:"visible"});
        const restoredOwner=await keep(fallbackSelector),restored=await keep(fallbackSelector+' [data-testid="ambient-input"]');
        await page.waitForFunction(({n,DRAFT})=>n.isConnected&&n===document.activeElement&&n.value===DRAFT&&n.selectionStart===5&&n.selectionEnd===9,{n:restored,DRAFT});
        // Independent exact current local fallback owner; the previously removed node cannot be reused.
        refuse(await first.evaluate(n=>!n.isConnected)&&await restored.evaluate(n=>n.value===DRAFT),"fallback");
        await snapshot("fallback-restored",()=>fallbackRead(restoredOwner,restored));
        fallbackReceipt={restored:true,retired:true,selection:{start:5,end:9,focused:true},draft:DRAFT.length};
      }
      stage="cold";const after=await source(page,commit,bookId,0);refuse(same(before,after),"source-read");
      await page.reload();await page.getByTestId("library-view").waitFor();
      const cold=await source(page,commit,bookId,0);refuse(same(before,cold),"cold-empty");safe();
      result={frames,events,range:rangeReceipt,fallback:fallbackReceipt,emptyBefore:before.digest,emptyAfter:after.digest,emptyCold:cold.digest,
        ambient:before.ambient,sourceSafe:true};
      }
    }finally{for(const h of held)await h.dispose();}
  }finally{await context.close();}
  safe();return result;
}

const NOT_RUN=["Native/macOS/iOS","Touch or long-press","Active Stop or retained work acknowledgement","Live provider or microphone","Actual Send / writing turn","Whole-screen contrast","All other sizes"];
async function main(){
  refuse(same(process.argv.slice(2),["--capture-only"])&&process.env.GITHUB_REF==="refs/heads/main"&&size&&
    ["short","wide","fallback-short","fallback-wide","dedicated-short"].includes(partition),"source");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&commit===process.env.GITHUB_SHA&&commit===process.env.EXPECTED_COMMIT&&tree===process.env.EXPECTED_TREE&&clean(),"source");
  const sourcePins=await pins(),build=await captureBuild(),lock=join(root,"bun.lock"),lockSha256=sha256(await readCaptureFile(lock,await lstat(lock,{bigint:true}),512*1024));
  const server=serveCapture(build.assets);await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  let browser,browserVersion;const all=[];let bytes=0;
  try{
    browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const theme of themes){
      cell=theme+"-"+size.width+"x"+size.height;const value=await one(browser,"http://127.0.0.1:"+server.address().port,size,theme,commit);
      for(const frame of value.frames){frame.rgbaSha256=verifyPng(frame.png,frame.size,bytes);bytes+=frame.png.length;refuse(bytes<=128*1024*1024,"custody");}
      all.push({cell,theme,size,...value});
    }
  }finally{try{await browser?.close();}finally{await new Promise(r=>server.close(r));}}
  stage="custody";cell="none";
  const phases=dedicatedOnly?DEDICATED_PHASES:["idle","opened","options","draft","reopened",...(fallbackOnly?["fallback-before","fallback-restored"]:[])];
  refuse(all.length===2&&all.every(x=>same(x.frames.map(f=>f.phase),phases))&&same(await pins(),sourcePins)&&(await captureBuild()).digest===build.digest&&
    git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean(),"custody");
  for(const [i]of phases.entries())refuse(all[0].frames[i].rgbaSha256!==all[1].frames[i].rgbaSha256,"custody");
  await mkdir(out,{mode:0o700});refuse(await realpath(out)===out,"custody");
  const captures=[],cells=[];
  for(const {frames,...record}of all){
    const proofs=[];
    for(const {png,rgbaSha256,phase,proof,size}of frames){
      const name=record.cell+"-"+phase+".png",path=join(out,name),digest=sha256(png);
      await writeFile(path,png,{flag:"wx",mode:0o600});refuse((await readCaptureFile(path,await lstat(path,{bigint:true}),png.length)).equals(png),"custody");
      captures.push({name,cell:record.cell,phase,size,bytes:png.length,sha256:digest,rgbaSha256});proofs.push({phase,proof,size});
    }
    cells.push({...record,proofs});
  }
  const receipt={version:dedicatedOnly?"checked-empty-dedicated-conversation-v1":"checked-empty-expanded-avatar-v2",partition,commit,tree,pins:sourcePins,lockSha256,build:{digest:build.digest,files:build.files},
    browserVersion,cells,captures,qualified:true,notRun:[...NOT_RUN,...(dedicatedOnly?["Floating placement","Responsive fallback caret","Reading voice/provider playback"]:fallbackOnly?[]:["Responsive fallback caret"])]};
  const manifest=Buffer.from(JSON.stringify(receipt,null,2)+"\n");await writeFile(join(out,"receipt.json"),manifest,{flag:"wx",mode:0o600});
  refuse((await readCaptureFile(join(out,"receipt.json"),await lstat(join(out,"receipt.json"),{bigint:true}),manifest.length)).equals(manifest)&&
    same((await readdir(out)).sort(),[...captures.map(c=>c.name),"receipt.json"].sort()),"custody");
  console.log(dedicatedOnly?"[empty-dedicated] qualified two actual synthetic dedicated landscape cells; no floating placement, active Stop, live voice or device claim":"[empty-expanded] qualified two actual synthetic landscape cells; local overlay, options/range and draft caret; native and live voice NOT_RUN");
}
main().catch(error=>{const reasons=new Set(["source","source-read","fixture","cold-empty","physical-owner","idle-geometry","unstable-frame","honest-no-fit","expanded-geometry","dedicated-offer-unavailable","dedicated-geometry","event","range","scroll","fallback","unsafe","custody","invalid-png","unexpected-png-chunk","invalid-png-end","incomplete-png-chunks","invalid-png-decode"]),stages=new Set(["admission","fixture","open","idle","expand","options","draft","fallback","dedicated","cold","custody"]);const cells=new Set(["none",...(size?themes.map(t=>t+"-"+size.width+"x"+size.height):[])]);
  console.error("[empty-expanded-abort] "+(cells.has(cell)?cell:"none")+" "+(stages.has(stage)?stage:"admission")+" "+(error instanceof Refusal&&reasons.has(error.message)?error.message:error?.name==="TimeoutError"?"timeout":"unknown"));process.exitCode=1;});
