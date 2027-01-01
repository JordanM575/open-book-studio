#!/usr/bin/env node
/** Checked-empty Workspace collapsed avatar plus actual local Add chapter only. */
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
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),dist=join(root,"apps/web/dist"),out=join(root,"jmc250-empty-avatar-output");
const title="Synthetic empty book",sizes=[{width:320,height:568},{width:393,height:852},{width:568,height:320},{width:844,height:390},{width:744,height:1133},{width:1440,height:900}],themes=["light","dark"];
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
const PIN_COUNT=32;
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
async function measure(page,handles,size,theme){
  const proof=await page.evaluate(({h,selectors,size,theme,title})=>{
    const one=(r,s)=>{const a=r.querySelectorAll(s);return a.length===1?a[0]:null;};
    for(const [k,s]of Object.entries(selectors))if(!(h[k] instanceof HTMLElement)||!h[k].isConnected||one(document,s)!==h[k])return null;
    const {root,workspace,header,rail,blank,slot,anchor,portal,aside,avatar,main,section,card,add}=h;
    if(!root.contains(workspace)||header.parentElement!==workspace||main.parentElement!==workspace||section.parentElement!==main||
      card.parentElement!==section||!card.contains(add)||rail.closest("header")!==header||blank.parentElement!==rail||slot.parentElement!==rail||
      blank.childNodes.length!==0||anchor.parentElement!==workspace||portal.parentElement!==document.body||aside.parentElement!==portal||avatar.parentElement!==aside||
      workspace.querySelector('[data-testid="manuscript-text"],.manuscript-page,.cm-editor')||document.querySelector('[data-testid="ambient-floating-conversation-fallback"],[data-testid="floating-voice-conversation-card"]')||
      aside.dataset.voiceMode!=="legacy-reading-actions"||aside.dataset.voicePresentation!=="idle"||avatar.getAttribute("aria-expanded")!=="false"||
      avatar.getAttribute("aria-label")!=="Open Reading & quick actions"||avatar.getAttribute("title")!=="Open Reading & quick actions"||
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
  },{h:handles,selectors:SELECTORS,size,theme,title});
  refuse(proof,"idle-geometry");return proof;
}
async function addClick(page,handles,proof){
  const add=handles.add,watch=await page.evaluateHandle(({h,expected})=>{
    const n=h.add,doc=n.ownerDocument,state={down:0,click:0,valid:true};
    const witness={down:null,click:null},press={down:null,click:null};
    const delta=d=>d===0?"same":d===1?"plus-one":d===-1?"minus-one":!Number.isFinite(d)?"nonfinite":d>0?"plus-other":"minus-other";
    const rectFailure=(r,b,code)=>{
      if(r.x===b.x&&r.y===b.y&&r.width===b.width&&r.height===b.height)return null;
      return {code,delta:[delta(r.x-b.x),delta(r.y-b.y),delta(r.width-b.width),delta(r.height-b.height)]};
    };
    const why=code=>({code,delta:[]});
    const boxOf=r=>({x:r.x,y:r.y,width:r.width,height:r.height});
    const good=b=>Object.values(b).every(Number.isFinite)&&b.width>0&&b.height>0;
    const inside=(b,c)=>good(b)&&good(c)&&b.x>=c.x&&b.y>=c.y&&b.x+b.width<=c.x+c.width&&b.y+b.height<=c.y+c.height;
    const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
    const sameBox=(a,b)=>good(a)&&good(b)&&a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
    // The exact active CSS translation was observed on the trusted mouse down.
    // This is not a tolerance for arbitrary movement, later click, or another owner.
    const checkedNativePress=box=>{
      const view=doc.defaultView,unique=(scope,selector,node)=>{const matches=scope.querySelectorAll(selector);return matches.length===1&&matches[0]===node;};
      if(!view||!unique(doc,'button[data-testid="workspace-empty-add-chapter"]',n)||
        !unique(doc,'[data-testid="workspace-view"]',h.workspace)||!unique(h.workspace,':scope > main.workspace-main',h.main)||
        !unique(h.main,':scope > section.thin-scroll',h.section)||!unique(h.section,':scope > .workspace-empty-book',h.card)||
        h.card.parentElement!==h.section||h.section.parentElement!==h.main||h.main.parentElement!==h.workspace||!h.card.contains(n)||
        !unique(doc,'button[data-testid="floating-voice-avatar-open"]',h.avatar)||
        !unique(doc,'[data-testid="floating-voice-avatar"]',h.aside)||!unique(doc,'[data-testid="ambient-idle-avatar-portal"]',h.portal)||
        !(h.avatar instanceof HTMLButtonElement)||h.avatar.parentElement!==h.aside||h.aside.parentElement!==h.portal||
        h.portal.parentElement!==doc.body||[n,h.workspace,h.main,h.section,h.card,h.avatar,h.aside,h.portal].some(node=>!node.isConnected||node.ownerDocument!==doc))
        return why("press-owner");
      const card=boxOf(h.card.getBoundingClientRect()),main=boxOf(h.main.getBoundingClientRect()),section=boxOf(h.section.getBoundingClientRect()),
        avatar=boxOf(h.avatar.getBoundingClientRect());
      const client={x:section.x+h.section.clientLeft,y:section.y+h.section.clientTop,width:h.section.clientWidth,height:h.section.clientHeight};
      const current={card,main,section,avatar,client,scrollLeft:h.section.scrollLeft,scrollTop:h.section.scrollTop};
      if(!sameBox(card,expected.rects.card)||!sameBox(main,expected.rects.main)||!sameBox(section,expected.rects.section)||
        !sameBox(avatar,expected.rects.avatar)||!sameBox(client,expected.client)||current.scrollLeft!==0||current.scrollTop!==expected.scrollTop)
        return why("press-owner-frame");
      if(!(n instanceof HTMLButtonElement)||n.type!=="button"||n.disabled||n.tabIndex<0||n.closest('[hidden],[inert],[aria-hidden="true"]')||
        box.width<44||box.height<44)return why("press-native");
      const style=view.getComputedStyle(n),vv=view.visualViewport;
      if(!n.matches(":active")||style.transform!=="none"||!/^0px 1px(?: 0px)?$/.test(style.translate)||
        style.pointerEvents!=="auto"||[style.rotate,style.scale].some(v=>v&&v!=="none"))return why("press-style");
      if(!vv||vv.scale!==1||vv.offsetLeft!==0||vv.offsetTop!==0||vv.width!==view.innerWidth||vv.height!==view.innerHeight||
        !inside(box,{x:0,y:0,width:vv.width,height:vv.height})||!inside(box,expected.safe)||
        !inside(box,current.card)||!inside(box,current.section)||!inside(box,current.client)||overlap(box,current.avatar))return why("press-clip");
      for(let a=n;a;a=a.parentElement){
        const css=a===n?style:view.getComputedStyle(a),r=a.getBoundingClientRect(),x=r.left+a.clientLeft,y=r.top+a.clientTop;
        if((a===n&&(r.x!==box.x||r.y!==box.y||r.width!==box.width||r.height!==box.height))||
          css.display==="none"||css.visibility!=="visible"||Number(css.opacity)!==1||
          [css.transform,css.rotate,css.scale,css.clipPath,css.maskImage].some(v=>v&&v!=="none")||(a!==n&&css.translate&&css.translate!=="none")||
          !["visible","auto","scroll","hidden","clip","overlay"].includes(css.overflowX)||!["visible","auto","scroll","hidden","clip","overlay"].includes(css.overflowY)||
          (a!==n&&css.overflowX!=="visible"&&(box.x<x||box.x+box.width>x+a.clientWidth))||
          (a!==n&&css.overflowY!=="visible"&&(box.y<y||box.y+box.height>y+a.clientHeight)))return why("press-clip");
      }
      if(![[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]]
        .every(([x,y])=>n.contains(doc.elementFromPoint(box.x+box.width*x,box.y+box.height*y))))return why("press-hit");
      return {current};
    };
    const check=(e,type)=>{
      const hit=doc.elementFromPoint(e.clientX,e.clientY);
      if(!e.isTrusted)return why("trust");
      if(e.button!==0)return why("button");
      if(!(e.target instanceof Node))return why("target-node");
      if(!n.contains(e.target))return why("target-owner");
      if(!n.contains(hit))return why("hit");
      if(!n.isConnected)return why("add-detached");
      if(!h.card.isConnected)return why("card-detached");
      if(!h.section.isConnected)return why("section-detached");
      if(!h.workspace.isConnected)return why("workspace-detached");
      const box=boxOf(n.getBoundingClientRect()),idle=expected.rects.add;
      const addBox=rectFailure(box,idle,"add-box");
      let receipt={kind:"idle",box};
      if(addBox){
        if(type!=="down"||state.down!==1||e.pointerType!=="mouse"||box.x!==idle.x||box.y!==idle.y+1||
          box.width!==idle.width||box.height!==idle.height)return addBox;
        let admitted;
        try{admitted=checkedNativePress(box);}catch{return {...why("press-check"),delta:addBox.delta};}
        if("code" in admitted)return {...admitted,delta:addBox.delta};
        receipt={kind:"native-y-one",box,active:true,transform:"none",translate:"y-one",native:true,clip:true,hit:true,current:admitted.current};
      }
      const section=boxOf(h.section.getBoundingClientRect()),sectionBox=rectFailure(section,expected.rects.section,"section-box");if(sectionBox)return sectionBox;
      if(h.section.scrollTop!==expected.scrollTop)return why("scroll");
      const sectionClient={x:section.x+h.section.clientLeft,y:section.y+h.section.clientTop,width:h.section.clientWidth,height:h.section.clientHeight};
      if(!sameBox(sectionClient,expected.client))return why("section-client");
      const scrollLeft=h.section.scrollLeft;if(scrollLeft!==0)return why("scroll-left");
      press[type]={...receipt,sectionClient,scrollLeft};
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
      state.valid=false;
      if(witness[type]!==null)return;
      let active="unknown",transform="unknown",translate="unknown";
      // Failure-only diagnostic. The separate exact translated-press gate reads its own required styles.
      try{active=n.matches(":active")?"yes":"no";const s=doc.defaultView?.getComputedStyle(n);
        if(s){transform=styleCategory(s.transform,false);translate=styleCategory(s.translate,true);}
      }catch{/* keep finite unknown */}
      witness[type]={...failure,active,transform,translate};
    };
    const down=e=>{state.down++;const failure=check(e,"down");if(failure)record("down",failure);else if(e.pointerType!=="mouse")record("down",why("pointer-type"));};
    const click=e=>{state.click++;const failure=check(e,"click");if(failure)record("click",failure);};
    doc.addEventListener("pointerdown",down,true);doc.addEventListener("click",click,true);
    return {state,witness,press,dispose(){doc.removeEventListener("pointerdown",down,true);doc.removeEventListener("click",click,true);}};
  },{h:handles,expected:proof});
  try{
    await add.click({timeout:5000});const events=await watch.evaluate(w=>w.state);
    if(!same(events,{down:1,click:1,valid:true})){
      try{
        const witness=await watch.evaluate(w=>w.witness);
        const codes=["trust","button","target-node","target-owner","hit","add-detached","card-detached","section-detached","workspace-detached","add-box","section-box","scroll","section-client","scroll-left","pointer-type","press-owner","press-owner-frame","press-native","press-style","press-clip","press-hit","press-check"];
        const deltas=["same","plus-one","minus-one","plus-other","minus-other","nonfinite"];
        const styles=["none","y-one","other","unknown"];
        const finite=w=>w===null||(w&&codes.includes(w.code)&&Array.isArray(w.delta)&&
          (["add-box","section-box","press-owner","press-owner-frame","press-native","press-style","press-clip","press-hit","press-check"].includes(w.code)?w.delta.length===4&&w.delta.every(d=>deltas.includes(d)):w.delta.length===0)&&
          ["yes","no","unknown"].includes(w.active)&&styles.includes(w.transform)&&styles.includes(w.translate));
        const count=v=>v===0?"0":v===1?"1":Number.isSafeInteger(v)&&v>=2?"2+":"unknown";
        const compact=w=>w===null?"none":[w.code,w.delta.join(".")||"none",w.active,w.transform,w.translate].join(",");
        if(witness&&finite(witness.down)&&finite(witness.click))
          console.error("[empty-avatar-add-event] down="+count(events.down)+" click="+count(events.click)+" first-down="+compact(witness.down)+" first-click="+compact(witness.click));
        else console.error("[empty-avatar-add-event] unavailable");
      }catch{
        // An unavailable diagnostic cannot replace the original strict event refusal.
        try{console.error("[empty-avatar-add-event] unavailable");}catch{/* diagnostic only */}
      }
    }
    refuse(same(events,{down:1,click:1,valid:true}),"add-event");
    const press=await watch.evaluate(w=>w.press);
    refuse(press?.down&&press.click,"add-event");
    return {events,press};
  }finally{await watch.evaluate(w=>w.dispose());await watch.dispose();}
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
    const handles={};try{
      for(const [key,selector]of Object.entries(SELECTORS))handles[key]=await unique(page,selector);
      await stable(page);const proof=await measure(page,handles,size,theme);safe();
      stage="image";const png=await page.screenshot({animations:"disabled",caret:"hide",scale:"css"});await stable(page);
      refuse(same(proof,await measure(page,handles,size,theme)),"unstable-frame");
      const after=await source(page,commit,bookId,0);refuse(same(before,after),"source-read");
      safe();stage="add";
      refuse(same(proof,await measure(page,handles,size,theme)),"unstable-frame");const {events,press}=await addClick(page,handles,proof);
      await page.getByTestId("manuscript-text").waitFor({state:"visible"});
      refuse(await handles.card.evaluate(n=>!n.isConnected)&&await handles.add.evaluate(n=>!n.isConnected)&&
        await page.locator(SELECTORS.card).count()===0&&await page.locator(SELECTORS.add).count()===0&&await page.getByTestId("manuscript-text").count()===1,"empty-retired");
      const added=await source(page,commit,bookId,1);safe();
      stage="cold";await page.reload();await page.getByTestId("library-view").waitFor();
      const cold=await source(page,commit,bookId,1);refuse(same(added,cold),"cold-added");safe();
      result={png,proof,events,press,emptyBefore:before.digest,emptyAfter:after.digest,emptyCold:created.digest,
        ambient:before.ambient,added:added.digest,addedCold:cold.digest,chapter:added.chapter,emptyRetired:true,sourceSafe:true};
    }finally{for(const h of Object.values(handles))await h.dispose();}
  }finally{await context.close();}
  safe();return result;
}
async function main(){
  refuse(same(process.argv.slice(2),["--capture-only"])&&process.env.GITHUB_REF==="refs/heads/main","source");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  refuse(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&commit===process.env.GITHUB_SHA&&commit===process.env.EXPECTED_COMMIT&&tree===process.env.EXPECTED_TREE&&clean(),"source");
  const sourcePins=await pins(),build=await captureBuild(),lock=join(root,"bun.lock"),lockSha256=sha256(await readCaptureFile(lock,await lstat(lock,{bigint:true}),512*1024));
  const server=serveCapture(build.assets);await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  let browser,browserVersion;const all=[];let bytes=0;
  try{
    browser=await chromium.launch({args:["--disable-background-networking"]});browserVersion=browser.version();
    for(const theme of themes)for(const size of sizes){
      cell=theme+"-"+size.width+"x"+size.height;const value=await one(browser,"http://127.0.0.1:"+server.address().port,size,theme,commit);
      const rgbaSha256=verifyPng(value.png,size,bytes);bytes+=value.png.length;refuse(bytes<=128*1024*1024,"custody");
      all.push({cell,theme,size,rgbaSha256,...value});
    }
  }finally{try{await browser?.close();}finally{await new Promise(r=>server.close(r));}}
  stage="custody";cell="none";
  refuse(all.length===12&&same(await pins(),sourcePins)&&(await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&clean(),"custody");
  for(const size of sizes)refuse(all.find(x=>x.theme==="light"&&same(x.size,size)).rgbaSha256!==all.find(x=>x.theme==="dark"&&same(x.size,size)).rgbaSha256,"custody");
  await mkdir(out,{mode:0o700});refuse(await realpath(out)===out,"custody");
  const captures=[],cells=[];
  for(const {png,rgbaSha256,...record}of all){
    const name=record.cell+"-empty-idle.png",path=join(out,name),digest=sha256(png);
    await writeFile(path,png,{flag:"wx",mode:0o600});refuse((await readCaptureFile(path,await lstat(path,{bigint:true}),png.length)).equals(png),"custody");
    captures.push({name,cell:record.cell,bytes:png.length,sha256:digest,rgbaSha256});cells.push(record);
  }
  const receipt={version:"checked-empty-collapsed-avatar-v2",commit,tree,pins:sourcePins,lockSha256,build:{digest:build.digest,files:build.files},browserVersion,cells,captures,qualified:true,
    notRun:["Avatar activation and expanded overlay","Retained draft and active Stop","Touch and keyboard","Native/macOS/iOS","Live provider/voice","Whole-screen contrast or full header title","Controlled same-build A/B"]};
  const manifest=Buffer.from(JSON.stringify(receipt,null,2)+"\n");await writeFile(join(out,"receipt.json"),manifest,{flag:"wx",mode:0o600});
  refuse((await readCaptureFile(join(out,"receipt.json"),await lstat(join(out,"receipt.json"),{bigint:true}),manifest.length)).equals(manifest)&&
    same((await readdir(out)).sort(),[...captures.map(c=>c.name),"receipt.json"].sort()),"custody");
  console.log("[empty-avatar] qualified 12 actual collapsed synthetic Workspace originals and 12 real local Add chapter/cold outcomes; expanded and modalities NOT_RUN");
}
main().catch(error=>{const reasons=new Set(["source","source-read","fixture","cold-empty","physical-owner","idle-geometry","unstable-frame","add-event","empty-retired","cold-added","unsafe","custody","invalid-png","unexpected-png-chunk","invalid-png-end","incomplete-png-chunks","invalid-png-decode"]),stages=new Set(["admission","fixture","open","idle","image","add","cold","custody"]);const cells=new Set(["none",...themes.flatMap(t=>sizes.map(s=>t+"-"+s.width+"x"+s.height))]);
  console.error("[empty-avatar-abort] "+(cells.has(cell)?cell:"none")+" "+(stages.has(stage)?stage:"admission")+" "+(error instanceof Refusal&&reasons.has(error.message)?error.message:error?.name==="TimeoutError"?"timeout":"unknown"));process.exitCode=1;});
