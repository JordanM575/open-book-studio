#!/usr/bin/env node
/** Real browser UI archive download/import of an independent synthetic 70k manuscript.
 * Uses the actual built application and real browser storage. No provider, audio, native picker,
 * user book, or direct mutable storage seam. The download-only capability profile is explicit.
 */
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";

const root=resolve(fileURLToPath(new URL("..",import.meta.url)));
const dist=resolve(root,"apps/web/dist");
const SCRIPT="scripts/browser-archive-action-check.mjs";
const require=createRequire(import.meta.url);
const { unzipSync,zipSync }=require(require.resolve("fflate",{paths:[join(root,"packages/core")]}));
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
const TITLE="Synthetic Archive Journey";
const DESCRIPTION="Disposable browser archive fixture.";
const OUTLINE="A synthetic harbor journey across twenty-two chapters.";
const LATE="Late archive edit.";
const WORDS=70000;
const NEW_WORDS=70003;
const VIEWPORT={width:1440,height:900};
const LIMIT=8*1024*1024;
const TYPES={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8"};
const stages=["admission","source-open","seed","late-edit","source-cold","export","archive-check","target-open","malformed-import","valid-import","target-cold","source-final","custody","cleanup"];
let stage="admission";
let failureStage=null;
class Assertion extends Error {}
const need=(value,code)=>{if(!value)throw new Assertion(code);};
const hex=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const id=(s,p)=>typeof s==="string"&&new RegExp("^"+p+"_[A-Za-z0-9-]{6,200}$").test(s);
const countWords=s=>s.trim()?s.trim().split(/\s+/u).length:0;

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

function fixtureChapters(){
  const vocabulary=["harbor","lantern","water","ferry","keeper","quiet","signal","paper","wind","crossing","shore","morning","rope","stone"];
  return Array.from({length:22},(_,i)=>{
    const total=i===21?3178:3182,words=Array.from({length:total},(_,j)=>vocabulary[(j+i*3)%vocabulary.length]);
    // Mixed-language sentinel keeps exact whitespace-token counts while exercising Unicode bytes.
    words[0]="Synthetic";words[1]="chapter";words[2]=String(i+1);words[3]="ليلى";words[4]="航海";words[5]="cafe\u0301";words[6]="🌙";
    words[total-2]="End";words[total-1]="chapter-"+String(i+1);
    const lines=[];for(let j=0;j<words.length;j+=24)lines.push(words.slice(j,j+24).join(" "));
    const content=lines.join("\n")+"\n";
    need(countWords(content)===total,"fixture-words");
    return {title:"Synthetic chapter "+String(i+1).padStart(2,"0"),content,wordCount:total};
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

async function openBrowser(browser,origin,commit){
  const ctx=await browser.newContext({viewport:VIEWPORT,locale:"en-US",serviceWorkers:"block",acceptDownloads:true});
  let unsafe=false,pageError=false,audioAttempts=0,downloadPhase=false,downloadCount=0,page;
  const safe=()=>need(!unsafe&&!pageError&&audioAttempts===0,"browser-violation");
  try{
    // Explicit capability profile: remove only the optional native save picker, before the
    // application loads, to exercise its actual Blob download fallback. Never replace it with
    // a fake picker/result. Browser storage and actual file input remain untouched.
    // A call is a test violation, not a simulated audio success. The binding records
    // attempts across document reloads; both browser audio entry points refuse locally.
    await ctx.exposeBinding("archiveActionAudioAttempt",()=>{audioAttempts++;unsafe=true;});
    await ctx.addInitScript(expected=>{
      if(location.origin!==expected)return;
      const original=typeof window.showSaveFilePicker==="function";
      if(original){
        if(!Reflect.deleteProperty(window,"showSaveFilePicker")||typeof window.showSaveFilePicker==="function"){
          const desc=Object.getOwnPropertyDescriptor(window,"showSaveFilePicker");
          if(!desc||desc.configurable)Object.defineProperty(window,"showSaveFilePicker",{value:undefined,configurable:false,writable:false});
          else if("writable" in desc&&desc.writable)Reflect.set(window,"showSaveFilePicker",undefined);
        }
      }
      const report=()=>{void window.archiveActionAudioAttempt().catch(()=>{});};
      const media=navigator.mediaDevices,speech=window.speechSynthesis;
      const denyMedia=()=>{report();return Promise.reject(new DOMException("Synthetic archive audio denied","NotAllowedError"));};
      const denySpeech=()=>{report();throw new DOMException("Synthetic archive audio denied","NotAllowedError");};
      if(media)Object.defineProperty(media,"getUserMedia",{value:denyMedia,configurable:false,writable:false});
      if(speech)Object.defineProperty(speech,"speak",{value:denySpeech,configurable:false,writable:false});
      Object.defineProperty(window,"archiveActionCapability",{value:Object.freeze({original,
        audioDenied:(!media||media.getUserMedia===denyMedia)&&(!speech||speech.speak===denySpeech),
        downloadFallback:typeof window.showSaveFilePicker!=="function",secure:isSecureContext,
        opfs:typeof navigator.storage?.getDirectory==="function"}),configurable:false});
    },origin);
    await ctx.route("**/*",async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===origin&&["GET","HEAD"].includes(req.method())&&(url.protocol==="http:"||(url.protocol==="blob:"&&downloadPhase)))await route.continue();
      else {unsafe=true;await route.abort();}
    });
    await ctx.routeWebSocket("**/*",socket=>{unsafe=true;socket.close();});
    page=await ctx.newPage();
    ctx.on("page",p=>{if(p!==page){unsafe=true;void p.close().catch(()=>{});}});
    page.on("dialog",d=>{unsafe=true;void d.dismiss().catch(()=>{});});
    page.on("pageerror",()=>{pageError=true;});
    page.on("download",d=>{downloadCount++;if(!downloadPhase||downloadCount!==1){unsafe=true;void d.cancel().catch(()=>{});}});
    page.setDefaultTimeout(15000);
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await page.getByTestId("web-welcome").waitFor({state:"visible"});
    const capability=await page.evaluate(()=>window.archiveActionCapability);
    need(capability&&typeof capability.original==="boolean"&&capability.downloadFallback===true&&capability.secure===true&&capability.opfs===true&&capability.audioDenied===true,"browser-capability");
    const build=await buildIdentity(page,commit);need(build,"build-identity");
    await activate(page.getByTestId("use-browser-storage"));
    await page.getByTestId("library-view").waitFor({state:"visible"});
    need(await noConnections(page),"fresh-connections");safe();
    return {ctx,page,capability,build,safe,
      beginDownload(){need(!downloadPhase&&downloadCount===0,"download-state");downloadPhase=true;},
      endDownload(){downloadPhase=false;need(downloadCount===1,"download-count");safe();},
      noDownload(){need(!downloadPhase&&downloadCount===0,"unexpected-download");safe();},
      async close(){await ctx.close();safe();}
    };
  }catch(error){await ctx.close().catch(()=>{});throw error;}
}

async function noConnections(page){return page.evaluate(async()=>{const listing=await window.studio.connections.list();return listing.ok&&Array.isArray(listing.data)&&listing.data.length===0;});}

async function activate(locator){
  await locator.waitFor({state:"visible"});need(await locator.count()===1&&await locator.isEnabled(),"control");
  // The ordinary Playwright click scrolls a long rail row into view when needed; no force.
  await locator.click();
}

async function libraryProjection(page,bookId=null){
  return page.evaluate(async selected=>{
    const current=await window.studio.library.current(),listing=await window.studio.books.listWithIssues();
    if(window.studio.platform!=="web"||!current.ok||!current.data||!listing.ok||listing.data.bookReadIssues.length||
      current.data.storage?.tier!=="browser"||current.data.storage.permission!=="granted"||
      !["granted","not-granted","not-supported"].includes(current.data.storage.persistence)||typeof current.data.root!=="string"||!current.data.root.startsWith("browser://")||
      typeof current.data.deviceId!=="string"||!current.data.deviceId)throw new Error("library proof absent");
    const library={root:current.data.root,deviceId:current.data.deviceId,tier:current.data.storage.tier,permission:current.data.storage.permission,persistence:current.data.storage.persistence};
    if(selected===null)return {library,books:listing.data.books};
    const opened=await window.studio.books.open(selected),conflicts=await window.studio.conflicts.list(selected);
    if(!opened.ok||opened.data.book.id!==selected||opened.data.chapterReadIssues.length||!conflicts.ok||conflicts.data.length||
      listing.data.books.length!==1||listing.data.books[0].id!==selected)throw new Error("book proof absent");
    return {library,books:listing.data.books,detail:opened.data,conflicts:conflicts.data};
  },bookId);
}

function verifyProjection(p,bookId,chapters,expectedWords){
  need(p.books.length===1&&p.books[0].id===bookId,"book-summary-identity");
  need(p.books[0].title===TITLE,"book-summary-title");
  need(p.books[0].chapterCount===22,"book-summary-chapters");
  need(p.books[0].wordCount===expectedWords,"book-summary-words");
  need(p.detail.book.id===bookId,"book-detail-identity");
  need(p.detail.book.title===TITLE,"book-detail-title");
  need(p.detail.book.description===DESCRIPTION,"book-detail-description");
  need(p.detail.book.outline===OUTLINE,"book-detail-outline");
  need(p.detail.chapters.length===chapters.length,"book-detail-chapters");
  need(p.detail.chapterReadIssues.length===0,"book-detail-read-issues");
  need(p.conflicts.length===0,"book-detail-conflicts");
  const ids=new Set();let words=0;
  for(let i=0;i<chapters.length;i++){
    const expected=chapters[i],c=p.detail.chapters[i];
    need(c.id===expected.id&&id(c.id,"ch")&&!ids.has(c.id)&&c.order===i+1&&c.title===expected.title&&c.content===expected.content&&
      c.wordCount===expected.wordCount&&countWords(c.content)===c.wordCount&&Number.isSafeInteger(c.version)&&c.version>=1&&
      hex(c.hash)&&typeof c.path==="string"&&/^[A-Za-z0-9._-]+\.md$/.test(c.path),"chapter-shape");
    ids.add(c.id);words+=c.wordCount;
  }
  need(words===expectedWords,"book-word-count");
  return p;
}

async function seed(page,chapters){
  return page.evaluate(async ({title,description,outline,chapters})=>{
    const created=await window.studio.books.create({title,description,outline});
    if(!created.ok)throw new Error("book seed refused");
    const ids=[];
    for(const chapter of chapters){
      const c=await window.studio.chapters.create(created.data.id,{title:chapter.title,content:chapter.content});
      if(!c.ok||c.data.title!==chapter.title||c.data.content!==chapter.content||c.data.wordCount!==chapter.wordCount)throw new Error("chapter seed refused");
      ids.push(c.data.id);
    }
    return {bookId:created.data.id,ids};
  },{title:TITLE,description:DESCRIPTION,outline:OUTLINE,chapters});
}

async function openBook(page,bookId){
  await page.getByTestId("library-view").waitFor({state:"visible"});
  const cards=page.getByTestId("book-card"),card=cards.filter({has:page.getByRole("heading",{name:TITLE,exact:true})});
  need(await cards.count()===1&&await card.count()===1,"book-card");
  await activate(card);await page.getByTestId("workspace-view").waitFor({state:"visible"});
  const current=await page.evaluate(async bookId=>{
    const listing=await window.studio.books.listWithIssues();return listing.ok&&listing.data.books.length===1&&listing.data.books[0].id===bookId;
  },bookId);need(current,"book-id");
}

async function openChapter(page,chapter){
  const rail=page.locator('[data-testid="chapter-rail"]:visible'),row=rail.locator('[data-testid="chapter-row"][data-chapter-id="'+chapter.id+'"]');
  need(await rail.count()===1,"chapter-rail");
  await activate(row);
  await page.waitForFunction(expected=>{
    const rows=[...document.querySelectorAll('[data-testid="chapter-row"][aria-current="page"]')].filter(n=>n.getClientRects().length>0);
    const editors=document.querySelectorAll('[data-testid="manuscript-text"]'),titles=document.querySelectorAll('input[aria-label="Chapter title"]');
    return rows.length===1&&rows[0].getAttribute("data-chapter-id")===expected.id&&editors.length===1&&
      Reflect.get(editors[0],"value")===expected.content&&titles.length===1&&titles[0].value===expected.title;
  },{id:chapter.id,content:chapter.content,title:chapter.title});
}

async function back(page){
  await activate(page.getByRole("button",{name:"Back to library",exact:true}));
  await page.getByTestId("library-view").waitFor({state:"visible"});
}

async function cold(page,commit,bookId,chapters,words){
  await page.reload();await page.getByTestId("library-view").waitFor({state:"visible"});
  need(await buildIdentity(page,commit),"cold-build");
  const p=verifyProjection(await libraryProjection(page,bookId),bookId,chapters,words);
  need(await noConnections(page),"cold-connections");
  await openBook(page,bookId);await openChapter(page,chapters[0]);await openChapter(page,chapters.at(-1));await back(page);
  return p;
}

function canonical(value){return JSON.stringify(value,(_key,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);}
function portable(p){return {books:p.books,detail:p.detail,conflicts:p.conflicts};}
function stableChapter(c){return Object.fromEntries(Object.entries(c).filter(([k])=>!["content","wordCount","version","hash","updatedAt"].includes(k)));}
function stableBook(b){return Object.fromEntries(Object.entries(b).filter(([k])=>k!=="updatedAt"));}
function unchanged(a,b){return isDeepStrictEqual(a,b);}
function assertLate(before,after,index){
  need(before.library.root===after.library.root&&before.library.deviceId===after.library.deviceId&&
    unchanged(stableBook(before.detail.book),stableBook(after.detail.book))&&before.detail.chapters.length===after.detail.chapters.length,"late-book");
  for(let i=0;i<before.detail.chapters.length;i++){
    const a=before.detail.chapters[i],b=after.detail.chapters[i];
    if(i===index)need(b.content===a.content+LATE+"\n"&&b.wordCount===a.wordCount+3&&b.version===a.version+1&&b.hash!==a.hash&&
      unchanged(stableChapter(a),stableChapter(b)),"late-chapter");
    else need(unchanged(a,b),"other-chapter-changed");
  }
}

function crc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)!==0?0xedb88320:0);}
  return (crc^0xffffffff)>>>0;
}
function archiveProof(bytes,bookId,chapters){
  need(Buffer.isBuffer(bytes)&&bytes.length>=22&&bytes.length<=LIMIT,"zip-size");
  const end=bytes.length-22;
  need(bytes.readUInt32LE(end)===0x06054b50&&bytes.readUInt16LE(end+4)===0&&bytes.readUInt16LE(end+6)===0&&
    bytes.readUInt16LE(end+20)===0,"zip-end");
  const count=bytes.readUInt16LE(end+10),centralBytes=bytes.readUInt32LE(end+12),start=bytes.readUInt32LE(end+16);
  need(count>=24&&count<=256&&bytes.readUInt16LE(end+8)===count&&start+centralBytes===end,"zip-central");
  const entries=new Map();let at=start,expanded=0;
  for(let i=0;i<count;i++){
    need(at+46<=end&&bytes.readUInt32LE(at)===0x02014b50,"zip-entry");
    const flags=bytes.readUInt16LE(at+8),method=bytes.readUInt16LE(at+10),crc=bytes.readUInt32LE(at+16),
      compressed=bytes.readUInt32LE(at+20),size=bytes.readUInt32LE(at+24),
      nameLen=bytes.readUInt16LE(at+28),extra=bytes.readUInt16LE(at+30),comment=bytes.readUInt16LE(at+32),
      disk=bytes.readUInt16LE(at+34),mode=bytes.readUInt32LE(at+38)>>>16,local=bytes.readUInt32LE(at+42);
    const next=at+46+nameLen+extra+comment;
    need(nameLen>0&&nameLen<=512&&next<=end&&disk===0&&(flags&~0x0808)===0&&(flags&8)!==0&&[0,8].includes(method)&&
      (mode&0xf000)!==0xa000&&size<=LIMIT&&compressed<=LIMIT&&expanded+size<=LIMIT,"zip-entry-bounds");
    const nameBytes=bytes.subarray(at+46,at+46+nameLen),name=nameBytes.toString("utf8");
    need(Buffer.from(name,"utf8").equals(nameBytes)&&/^[A-Za-z0-9._/-]+$/.test(name)&&
      !name.split("/").some(x=>x===""||x==="."||x==="..")&&
      (name==="manifest.json"||name.startsWith("books/"+bookId+"/"))&&!entries.has(name),"zip-path");
    need(local+30<=start&&bytes.readUInt32LE(local)===0x04034b50&&bytes.readUInt16LE(local+6)===flags&&
      bytes.readUInt16LE(local+8)===method,"zip-local");
    const localName=bytes.readUInt16LE(local+26),localExtra=bytes.readUInt16LE(local+28),data=local+30+localName+localExtra;
    const descriptor=data+compressed;
    need(localName===nameLen&&descriptor+16<=start&&bytes.subarray(local+30,local+30+localName).equals(nameBytes)&&
      bytes.readUInt32LE(local+14)===0&&bytes.readUInt32LE(local+18)===0&&bytes.readUInt32LE(local+22)===0,"zip-local-path");
    // Pinned core fflate Zip streams every entry with an explicit signed data descriptor.
    need(bytes.readUInt32LE(descriptor)===0x08074b50&&bytes.readUInt32LE(descriptor+4)===crc&&
      bytes.readUInt32LE(descriptor+8)===compressed&&bytes.readUInt32LE(descriptor+12)===size,"zip-descriptor");
    entries.set(name,{size,crc,start:local,end:descriptor+16});expanded+=size;at=next;
  }
  need(at===end&&entries.has("manifest.json"),"zip-entries");
  const spans=[...entries.values()].sort((a,b)=>a.start-b.start);
  need(spans[0].start===0&&spans.at(-1).end===start&&spans.every((s,i)=>i===0||spans[i-1].end===s.start),"zip-overlap");
  // Inflate only this own generated archive, after bounded central-directory size/path proof.
  const inflated=unzipSync(bytes);
  need(unchanged(Object.keys(inflated).sort(),[...entries.keys()].sort()),"zip-inventory");
  for(const [name,proof] of entries){
    const raw=inflated[name];need(raw instanceof Uint8Array&&raw.length===proof.size&&crc32(raw)===proof.crc,"zip-crc");
  }
  const rawManifest=inflated["manifest.json"];
  need(rawManifest.length<=256*1024,"manifest-size");
  const manifest=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(rawManifest));
  need(manifest.formatVersion===1&&manifest.appVersion==="web"&&typeof manifest.createdAt==="string"&&
    Array.isArray(manifest.entries)&&manifest.entryCount===count-1&&manifest.entries.length===count-1&&
    Number.isSafeInteger(manifest.expandedBytes)&&manifest.expandedBytes===expanded-rawManifest.length,"manifest-shape");
  const files=new Map();
  for(const entry of manifest.entries){
    need(entry&&typeof entry.path==="string"&&entry.path!=="manifest.json"&&!files.has(entry.path)&&entries.has(entry.path)&&
      Number.isSafeInteger(entry.size)&&entry.size===entries.get(entry.path).size&&hex(entry.sha256)&&
      sha256(inflated[entry.path])===entry.sha256,"manifest-file");
    files.set(entry.path,entry.sha256);
  }
  need(files.size===entries.size-1&&files.has("books/"+bookId+"/book.json"),"manifest-book");
  for(const c of chapters)need(files.get("books/"+bookId+"/chapters/"+c.path)===c.hash,"manifest-chapter-hash");
  return {sha256:sha256(bytes),bytes:bytes.length,entries:manifest.entryCount,expandedBytes:manifest.expandedBytes};
}

async function importFile(surface,path){
  const {page}=surface,button=page.getByTestId("import-archive");
  const [chooser]=await Promise.all([page.waitForEvent("filechooser",{timeout:15000}),activate(button)]);
  need(!chooser.isMultiple(),"filechooser-multiple");
  const input=chooser.element();
  need(await input.evaluate(n=>n instanceof HTMLInputElement&&n.type==="file"&&n.accept===".zip,application/zip"),"filechooser-type");
  await chooser.setFiles(path);
  await input.dispose();
  surface.noDownload();
}

async function main(){
  need(process.argv.length===2,"arguments");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}"),clean=()=>git("status","--porcelain","--untracked-files=no")==="";
  need(/^[a-f0-9]{40}$/.test(commit)&&/^[a-f0-9]{40}$/.test(tree)&&clean(),"source");
  const code=await readFile(join(root,SCRIPT)),blob=createHash("sha1").update("blob "+code.length+"\0").update(code).digest("hex");
  need(blob===git("rev-parse","HEAD:"+SCRIPT),"script");
  const lock=sha256(await readFile(join(root,"bun.lock"))),build=await captureBuild();
  const temp=await mkdtemp(join(await realpath(tmpdir()),"studio-browser-archive-action-"));
  const server=serveCapture(build.assets);
  let browser,source,target,serverListening=false,receipt,lateSaveStatus=null,deadline,timedOut=false;
  try{
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});serverListening=true;
    const origin="http://127.0.0.1:"+server.address().port;
    browser=await chromium.launch({args:["--disable-background-networking"],timeout:30000});
    // A real browser action deadline also bounds storage calls that have no locator timeout.
    deadline=setTimeout(()=>{timedOut=true;void browser.close().catch(()=>{});},180000);deadline.unref();
    stage="source-open";source=await openBrowser(browser,origin,commit);
    const empty=await libraryProjection(source.page);need(empty.books.length===0,"source-not-empty");
    stage="seed";const seeds=fixtureChapters();need(seeds.reduce((n,c)=>n+c.wordCount,0)===WORDS,"fixture-total");
    const fixture=await seed(source.page,seeds);
    need(id(fixture.bookId,"book")&&fixture.ids.length===22&&fixture.ids.every(x=>id(x,"ch")),"fixture-ids");
    const chapters=seeds.map((c,i)=>({...c,id:fixture.ids[i]})),bookId=fixture.bookId;
    await source.page.reload();await source.page.getByTestId("library-view").waitFor({state:"visible"});
    const initial=verifyProjection(await libraryProjection(source.page,bookId),bookId,chapters,WORDS);
    need(initial.library.root===empty.library.root&&initial.library.deviceId===empty.library.deviceId,"seed-library");
    stage="late-edit";await openBook(source.page,bookId);await openChapter(source.page,chapters[0]);await openChapter(source.page,chapters.at(-1));
    const editor=source.page.getByTestId("manuscript-text"),physical=await editor.elementHandle();
    need(physical,"editor-owner");
    try{
      await activate(editor.locator(".cm-line").first());
      await source.page.keyboard.press("Control+End");await source.page.keyboard.insertText(LATE+"\n");
      const changed={...chapters.at(-1),content:chapters.at(-1).content+LATE+"\n",wordCount:chapters.at(-1).wordCount+3};
      await source.page.waitForFunction(({node,expected})=>{
        const status=document.querySelectorAll('[data-testid="save-status"]');
        return node.isConnected&&document.querySelector('[data-testid="manuscript-text"]')===node&&Reflect.get(node,"value")===expected&&
          status.length===1&&status[0].getClientRects().length>0&&status[0].getAttribute("aria-label")==="Unsaved changes";
      },{node:physical,expected:changed.content});
      lateSaveStatus="dirty";
      await back(source.page);chapters[chapters.length-1]=changed;
    }finally{await physical.dispose();}
    // Back commits the ordinary navigation immediately; editor unmount schedules the checked
    // save asynchronously. Library visibility alone is not a persisted-revision receipt.
    const prior=initial.detail.chapters[21],expected=chapters[21];
    // Playwright 1.64.1 polls synchronous truthiness, not the resolved value of an async
    // predicate. Await each real read here; a Promise object itself cannot certify a save.
    const readbackDeadline=performance.now()+10000;
    let readbackConfirmed=false;
    while(performance.now()<readbackDeadline){
      const remaining=readbackDeadline-performance.now();
      if(remaining<=0)break;
      let readbackTimer;
      const result=await Promise.race([
        source.page.evaluate(async ({bookId,prior,expected,words})=>{
          const listing=await window.studio.books.listWithIssues();
          if(!listing.ok||listing.data.bookReadIssues.length||listing.data.books.length!==1||
            listing.data.books[0].id!==bookId||listing.data.books[0].wordCount!==words)return false;
          const opened=await window.studio.books.open(bookId);
          if(!opened.ok||opened.data.book.id!==bookId||opened.data.chapterReadIssues.length||
            opened.data.chapters.length!==22)return false;
          const c=opened.data.chapters[21];
          return c.id===prior.id&&c.id===expected.id&&c.content===expected.content&&
            c.wordCount===expected.wordCount&&c.version===prior.version+1&&c.hash!==prior.hash;
        },{bookId,prior:{id:prior.id,version:prior.version,hash:prior.hash},expected,words:NEW_WORDS}),
        new Promise(resolve=>{readbackTimer=setTimeout(()=>resolve(null),remaining);})
      ]).finally(()=>clearTimeout(readbackTimer));
      if(result===null)break;
      if(result===true&&performance.now()<=readbackDeadline){readbackConfirmed=true;break;}
      const delay=Math.min(100,readbackDeadline-performance.now());
      if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
    }
    need(readbackConfirmed,"late-save-readback-timeout");
    const edited=verifyProjection(await libraryProjection(source.page,bookId),bookId,chapters,NEW_WORDS);
    assertLate(initial,edited,21);
    stage="source-cold";const before=await cold(source.page,commit,bookId,chapters,NEW_WORDS);
    need(unchanged(edited,before),"source-cold-changed");source.safe();
    stage="export";source.beginDownload();
    const [download]=await Promise.all([source.page.waitForEvent("download",{timeout:30000}),activate(source.page.getByTestId("export-archive"))]);
    const fileName=download.suggestedFilename();
    need(/^ai-book-studio-\d{4}-\d{2}-\d{2}\.zip$/.test(fileName),"download-name");
    const archivePath=join(temp,"actual-library.zip");await download.saveAs(archivePath);
    need(await download.failure()===null,"download-failed");source.endDownload();
    stage="archive-check";
    const info=await lstat(archivePath,{bigint:true}),bytes=await readCaptureFile(archivePath,info,LIMIT),archive=archiveProof(bytes,bookId,before.detail.chapters);
    const status=source.page.getByTestId("library-archive-status");
    await status.getByText("Exported "+archive.entries.toLocaleString("en-US")+(archive.entries===1?" file":" files")+" to "+fileName+".",{exact:true}).waitFor({state:"visible"});
    need(unchanged(before,await libraryProjection(source.page,bookId)),"export-changed-source");
    stage="target-open";target=await openBrowser(browser,origin,commit);
    const emptyTarget=await libraryProjection(target.page);
    need(emptyTarget.books.length===0&&emptyTarget.library.root!==before.library.root&&emptyTarget.library.deviceId!==before.library.deviceId,"independent-profile");
    stage="malformed-import";
    const malformedPath=join(temp,"malformed-library.zip");
    await writeFile(malformedPath,zipSync({"manifest.json":new TextEncoder().encode('{"formatVersion":1}')}),{flag:"wx",mode:0o600});
    await importFile(target,malformedPath);
    const notice=target.page.getByTestId("app-notice");
    await notice.waitFor({state:"visible"});
    need(await notice.count()===1&&(await notice.innerText()).includes("The archive manifest is not valid"),"malformed-refusal");
    need(unchanged(emptyTarget,await libraryProjection(target.page))&&await target.page.getByTestId("book-card").count()===0,"malformed-mutated");
    await activate(notice.getByRole("button",{name:"Dismiss",exact:true}));await notice.waitFor({state:"hidden"});
    stage="valid-import";
    need(sha256(await readCaptureFile(archivePath,await lstat(archivePath,{bigint:true}),LIMIT))===archive.sha256,"upload-bytes-changed");
    await importFile(target,archivePath);
    await target.page.getByTestId("library-archive-status").getByText("Imported 1 book into this browser.",{exact:true}).waitFor({state:"visible",timeout:30000});
    const imported=verifyProjection(await libraryProjection(target.page,bookId),bookId,chapters,NEW_WORDS);
    need(imported.library.root!==before.library.root&&imported.library.root!==emptyTarget.library.root&&
      imported.library.deviceId!==before.library.deviceId&&imported.library.deviceId!==emptyTarget.library.deviceId&&unchanged(portable(before),portable(imported)),"imported-projection");
    stage="target-cold";const restored=await cold(target.page,commit,bookId,chapters,NEW_WORDS);
    need(unchanged(restored,imported),"target-cold-changed");target.noDownload();
    stage="source-final";const finalSource=await cold(source.page,commit,bookId,chapters,NEW_WORDS);
    need(unchanged(finalSource,before),"source-after-import");source.safe();
    stage="custody";
    need(!timedOut&&clean()&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&
      sha256(await readFile(join(root,"bun.lock")))===lock&&
      sha256(await readFile(join(root,SCRIPT)))===sha256(code)&&(await captureBuild()).digest===build.digest,"source-changed");
    receipt={status:"passed",commit,tree,lockSha256:lock,buildSha256:build.digest,browserVersion:browser.version(),
      sourceBuild:source.build,targetBuild:target.build,downloadCapability:source.capability,targetCapability:target.capability,
      archive,chapterCount:22,initialWords:WORDS,finalWords:NEW_WORDS,orderedChapterIdsSha256:sha256(JSON.stringify(chapters.map(c=>c.id))),
      beforeVersion:initial.detail.chapters[21].version,afterVersion:before.detail.chapters[21].version,beforeHash:initial.detail.chapters[21].hash,
      afterHash:before.detail.chapters[21].hash,sourceProjectionSha256:sha256(canonical(portable(before))),
      targetProjectionSha256:sha256(canonical(portable(restored))),sourceCold:true,targetCold:true,malformedRefused:true,
      lateSaveStatus,sourceStorage:{tier:before.library.tier,permission:before.library.permission,persistence:before.library.persistence},
      targetStorage:{tier:restored.library.tier,permission:restored.library.permission,persistence:restored.library.persistence},
      independentProfile:true,oneBrowserDownload:true,realFileChooser:true,notRun:["Native save picker or Files","Live provider or audio","70k generation"]};
  }catch(error){failureStage=stage;throw error;}
  finally{
    stage="cleanup";
    if(deadline)clearTimeout(deadline);
    try{await target?.close();}finally{try{await source?.close();}finally{try{await browser?.close();}finally{
      try{if(serverListening)await new Promise(resolve=>server.close(resolve));}finally{await rm(temp,{recursive:true,force:true});}
    }}}
  }
  need(receipt&&!timedOut,"receipt");console.log("[browser-archive-action] "+JSON.stringify(receipt));
}
main().catch(error=>{
  // No arbitrary host/browser errors, private text or partial receipt.
  const where=stages.includes(failureStage)?failureStage:stages.includes(stage)?stage:"admission";
  const reason=error instanceof Assertion&&/^[a-z0-9-]{1,64}$/.test(error.message)?error.message:"unknown";
  console.error("[browser-archive-action] failed stage="+where+" reason="+reason);
  process.exitCode=1;
});
