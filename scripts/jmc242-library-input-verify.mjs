#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { PNG } from "pngjs";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),out=join(root,"jmc242-library-input-output");
const git=(...a)=>execFileSync("git",a,{cwd:root,encoding:"utf8"}).trim(),sha=b=>createHash("sha256").update(b).digest("hex");
let diagnostic="admission",diagnosticCell="none",diagnosticMode="none";
const need=x=>{if(!x)throw new Error("refused");};
const witness=(x,code)=>{if(!x)diagnostic=code;return x;};
const hex=(x,n)=>typeof x==="string"&&x.length===n&&/^[0-9a-f]+$/.test(x);
const keys=(x,k)=>x&&typeof x==="object"&&!Array.isArray(x)&&same(Object.keys(x).sort(),k.slice().sort());
const paths=["scripts/jmc242-library-input-capture.mjs","scripts/jmc242-library-input-verify.mjs",".github/workflows/jmc242-library-input-capture.yml","scripts/visual-check.mjs","scripts/jmc242-library-first-run-capture.mjs","scripts/jmc242-library-first-run-verify.mjs",".github/workflows/jmc242-library-first-run-capture.yml","apps/web/src/main.tsx","apps/web/src/WebWelcome.tsx","apps/web/src/PreAppTheme.tsx","apps/web/src/runtime/browser-api.ts","apps/web/src/runtime/browser-libraries.ts","apps/web/src/storage/capabilities.ts","apps/web/src/storage/indexeddb.ts","apps/web/src/storage/opfs.ts","packages/app/src/App.tsx","packages/app/src/views/LibraryView.tsx","packages/app/src/views/WorkspaceView.tsx","packages/app/src/components/ManuscriptEditor.tsx","packages/app/src/components/inline-editor/InlineTextSurface.tsx","packages/app/src/components/inline-editor/editor.ts","packages/core/src/library/service.ts","packages/core/src/schema.ts","packages/core/src/markdown.ts","packages/ui/src/components/button.tsx","packages/ui/src/styles/base.css","bun.lock"];
const sizes=[{width:320,height:568},{width:393,height:852},{width:568,height:320}],themes=["light","dark"];
const cells=themes.flatMap(theme=>sizes.map(size=>({theme,size,cell:theme+"-"+size.width+"x"+size.height})));
const phases=["touch-initial","touch-exposed","touch-opened","keyboard-initial","keyboard-focused","keyboard-opened"];
const COUNT=6,MAX_PANS=8,MOVES=8,MAX_TABS=48;
const scope="synthetic web Chromium trusted CDP touch pan/tap and native browser keyboard; physical device, native, contrast-general, provider, real author data and destructive actions NOT_RUN";
const title=i=>`Synthetic input book ${i+1}`,sentinel=i=>`Synthetic input passage ${i+1} remains unchanged.`;
async function bounded(file,max){
  need(await realpath(file)===file);const old=await lstat(file,{bigint:true});
  need(old.isFile()&&!old.isSymbolicLink()&&old.size>0n&&old.size<=BigInt(max));
  const h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const eq=s=>s.isFile()&&s.dev===old.dev&&s.ino===old.ino&&s.size===old.size&&s.mtimeNs===old.mtimeNs&&s.ctimeNs===old.ctimeNs;
    need(eq(await h.stat({bigint:true})));const b=await h.readFile();need(b.length===Number(old.size)&&eq(await h.stat({bigint:true})));return b;
  }finally{await h.close();}
}
async function buildFingerprint(){
  const base=join(root,"apps/web/dist");need(await realpath(base)===base);const files=[];let total=0,visited=0;
  async function walk(dir,prefix){
    for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      need(++visited<=1024);const file=join(dir,entry.name),path=prefix+entry.name;const info=await lstat(file,{bigint:true});
      need(!info.isSymbolicLink()&&await realpath(file)===file);
      if(info.isDirectory()){await walk(file,path+"/");continue;}
      need(info.isFile()&&files.length<512&&info.size<=BigInt(Math.min(32*1024*1024,64*1024*1024-total)));
      const bytes=await bounded(file,Math.max(1,Number(info.size)));total+=bytes.length;
      files.push({path,bytes:bytes.length,sha256:sha(bytes)});
    }
  }
  await walk(base,"");files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);need(files.some(x=>x.path==="index.html"));return sha(JSON.stringify(files));
}

function rect(r){return keys(r,["x","y","width","height"])&&Object.values(r).every(Number.isFinite)&&r.width>0&&r.height>0;}
function contains(outer,inner){return inner.x>=outer.x&&inner.y>=outer.y&&inner.x+inner.width<=outer.x+outer.width&&inner.y+inner.height<=outer.y+outer.height;}
function sample(s,size){
  return keys(s,["port","card","top","max"])&&rect(s.port)&&rect(s.card)&&contains({x:0,y:0,...size},s.port)&&
    s.card.width>=44&&s.card.height>=44&&s.card.width<=s.port.width&&s.card.height<=s.port.height&&
    s.card.x>=s.port.x&&s.card.x+s.card.width<=s.port.x+s.port.width&&
    [s.top,s.max].every(Number.isFinite)&&s.top>=0&&s.top<=s.max;
}
function movement(before,after,size){
  return sample(before,size)&&sample(after,size)&&after.top>before.top&&before.max===after.max&&same(before.port,after.port)&&
    same(after.card,{...before.card,y:before.card.y-(after.top-before.top)});
}
function target(p,size,after,keyboard){
  if(!keys(p,["x","y","width","height","disabled","hit","hits","opacity","pointerEvents","clip","clipRect","native","focus","visibleFocus","cue","outline"]))return false;
  const box={x:p.x,y:p.y,width:p.width,height:p.height};
  return rect(box)&&same(box,after.card)&&box.width>=44&&box.height>=44&&rect(p.clipRect)&&contains({x:0,y:0,...size},p.clipRect)&&
    contains(p.clipRect,box)&&p.disabled===false&&p.hit===true&&Array.isArray(p.hits)&&p.hits.length===5&&p.hits.every(x=>x===true)&&
    p.opacity===1&&p.pointerEvents==="auto"&&p.clip===true&&p.native===true&&[p.focus,p.visibleFocus,p.cue,p.outline].every(x=>typeof x==="boolean")&&
    (!keyboard||(p.focus===true&&p.visibleFocus===true&&p.cue===true&&p.outline===false));
}
function fixture(records,allIds){
  if(!Array.isArray(records)||records.length!==COUNT)return false;
  for(let i=0;i<records.length;i++){
    const a=records[i];
    if(!keys(a,["bookId","chapterId","createdAt","updatedAt","version","hash","bookDigest","chapterDigest","bodyDigest"])||
      typeof a.bookId!=="string"||!/^book_[A-Za-z0-9-]{6,64}$/.test(a.bookId)||
      typeof a.chapterId!=="string"||!/^ch_[A-Za-z0-9-]{6,64}$/.test(a.chapterId)||
      allIds.has(a.bookId)||allIds.has(a.chapterId)||!Number.isFinite(Date.parse(a.createdAt))||!Number.isFinite(Date.parse(a.updatedAt))||
      !Number.isSafeInteger(a.version)||a.version<1||![a.hash,a.bookDigest,a.chapterDigest,a.bodyDigest].every(x=>hex(x,64))||
      a.bodyDigest!==sha(sentinel(i)+"\n")||(i>0&&!(Date.parse(a.createdAt)>Date.parse(records[0].createdAt)&&Date.parse(a.updatedAt)>Date.parse(records[0].updatedAt))))return false;
    allIds.add(a.bookId);allIds.add(a.chapterId);
  }
  return true;
}
function panPoint(before){
  const start=Math.floor(before.port.y+before.port.height-24),maximum=start-Math.ceil(before.port.y+24);
  const low=before.card.y+before.card.height-before.port.y-before.port.height,high=before.card.y-before.port.y;
  if(![maximum,low,high].every(Number.isFinite)||maximum<48||low<=0||high<low||high<48)return null;
  const distance=Math.min(maximum,Math.max(48,Math.floor(low+(high-low)/2)));
  return distance<=high?{x:Math.ceil(before.port.x+4),start,end:start-distance}:null;
}
function modeProof(p,size,mode,allIds){
  if(!keys(p,["baseline","before","after","touch","tap","tabs","keys","cue","final","route","cold","unchanged","maxTouchPoints"])||
    !Number.isSafeInteger(p.maxTouchPoints)||(mode==="touch"?p.maxTouchPoints<=0:p.maxTouchPoints!==0)||
    !witness(fixture(p.baseline,allIds),"fixture")||!witness(same(p.baseline,p.cold)&&p.unchanged===true,"cold")||!witness(sample(p.before,size)&&p.before.top===0,"initial-sample")||
    !witness(p.before.max>0&&p.before.card.y+p.before.card.height>p.before.port.y+p.before.port.height,"initial-below")||
    !witness(movement(p.before,p.after,size),"movement")||!witness(contains(p.after.port,p.after.card),"final-containment")||!witness(target(p.final,size,p.after,mode==="keyboard"),"final-target")||
    !keys(p.route,["bookId","chapterId","openCalls","chapterIds","settled","titleDigest","bodyDigest","exactWorkspace"])||p.route.bookId!==p.baseline[0].bookId||
    p.route.chapterId!==p.baseline[0].chapterId||!Array.isArray(p.route.openCalls)||p.route.openCalls.length<1||p.route.openCalls.length>4||
    p.route.settled!==p.route.openCalls.length||!p.route.openCalls.every(id=>id===p.baseline[0].bookId)||
    !Array.isArray(p.route.chapterIds)||p.route.chapterIds.length!==p.route.openCalls.length||!p.route.chapterIds.every(id=>id===p.baseline[0].chapterId)||
    p.route.titleDigest!==sha(title(0))||p.route.bodyDigest!==p.baseline[0].bodyDigest||
    p.route.exactWorkspace!==true)return false;
  if(mode==="touch"){
    diagnostic="touch-shape";
    if(!Array.isArray(p.touch)||p.touch.length<1||p.touch.length>MAX_PANS||p.tabs!==0||p.keys!==null||p.cue!==null)return false;
    let current=p.before;
    for(const pan of p.touch){
      diagnostic="pan-proof";
      if(!keys(pan,["before","after","events","point","trusted","stable"])||!same(pan.before,current)||
        current.card.y+current.card.height<=current.port.y+current.port.height||!movement(current,pan.after,size)||
        pan.trusted!==true||pan.stable!==true||!keys(pan.point,["x","start","end"])||
        !witness(same(pan.point,panPoint(current))&&pan.point.start-pan.point.end>=48,"pan-plan")||
        !Array.isArray(pan.events)||pan.events.length<3||pan.events.length>MOVES+2||pan.events[0]?.type!=="touchstart"||
        pan.events[0].y!==pan.point.start||!["touchend","touchcancel"].includes(pan.events.at(-1)?.type)||
        !pan.events.slice(1,-1).every(x=>x.type==="touchmove")||
        !pan.events.every(e=>keys(e,["type","x","y"])&&e.x===pan.point.x&&Number.isSafeInteger(e.y)))return false;
      const planned=Array.from({length:MOVES+1},(_,i)=>Math.round(pan.point.start+(pan.point.end-pan.point.start)*i/MOVES));
      diagnostic="pan-event-order";
      let last=0;
      for(const event of pan.events.slice(1,-1)){
        const index=planned.indexOf(event.y);
        if(index<=last)return false;
        last=index;
      }
      const terminal=pan.events.at(-1),index=planned.indexOf(terminal.y);
      if(last===0||index<last||(terminal.type==="touchend"&&index!==MOVES))return false;
      current=pan.after;
    }
    diagnostic="tap-proof";
    return same(current,p.after)&&keys(p.tap,["point","events","trusted"])&&p.tap.trusted===true&&
      same(p.tap.point,{x:Math.floor(p.final.x+p.final.width/2),y:Math.floor(p.final.y+p.final.height/2)})&&same(p.tap.events,["pointerdown","pointerup","click"]);
  }
  diagnostic="keyboard-sequence";
  return same(p.touch,[])&&p.tap===null&&Number.isSafeInteger(p.tabs)&&p.tabs>0&&p.tabs<=MAX_TABS&&
    same(p.keys,[...Array.from({length:p.tabs},()=>[["keydown","Tab"],["keyup","Tab"]]).flat(),["keydown","Enter"],["keyup","Enter"]])&&
    witness(keys(p.cue,["box","color","focusVisible","outline"])&&rect(p.cue.box)&&p.cue.box.width===24&&p.cue.box.height===3&&contains(p.after.card,p.cue.box)&&
    p.cue.box.y-2>=p.after.card.y,"cue-box")&&witness(p.cue.box.x+12===p.final.x+p.final.width/2,"cue-center")&&
    witness(p.cue.focusVisible===true&&p.cue.outline===false&&Array.isArray(p.cue.color)&&p.cue.color.length===3&&
    p.cue.color.every(n=>Number.isInteger(n)&&n>=0&&n<=255),"cue-style");
}
function cueImage(decoded,cue){
  const x=Math.floor(cue.box.x+12),y=Math.floor(cue.box.y+1.5),expected=[...cue.color,255];
  const pixel=(x,y)=>{need(x>=0&&y>=0&&x<decoded.width&&y<decoded.height);return [...decoded.data.subarray((y*decoded.width+x)*4,(y*decoded.width+x)*4+4)];};
  need([-4,0,4].every(offset=>same(pixel(x+offset,y),expected))&&!same(pixel(x,Math.floor(cue.box.y)-2),expected));
}
async function main(){
  need(await realpath(out)===out);
  const r=JSON.parse((await bounded(join(out,"receipt.json"),1024*1024)).toString("utf8"));
  need(keys(r,["commit","tree","pins","lockSha256","buildDigest","version","cells","captures","scope"])&&hex(r.commit,40)&&hex(r.tree,40)&&
    r.commit===git("rev-parse","HEAD")&&r.tree===git("rev-parse","HEAD^{tree}")&&(!process.env.GITHUB_SHA||r.commit===process.env.GITHUB_SHA)&&
    git("status","--porcelain","--untracked-files=no")===""&&r.lockSha256===sha(await readFile(join(root,"bun.lock")))&&
    hex(r.buildDigest,64)&&r.buildDigest===await buildFingerprint()&&typeof r.version==="string"&&/^[0-9.]{1,40}$/.test(r.version)&&r.scope===scope);
  diagnostic="pins";need(Array.isArray(r.pins)&&same(r.pins.map(p=>p.path),paths));
  for(const p of r.pins)need(keys(p,["path","sha"])&&hex(p.sha,40)&&git("rev-parse","HEAD:"+p.path)===p.sha&&git("hash-object",p.path)===p.sha);
  diagnostic="inventory";need(Array.isArray(r.cells)&&r.cells.length===cells.length&&Array.isArray(r.captures)&&r.captures.length===cells.length*phases.length);
  const names=["receipt.json"],pixels=new Map(),allIds=new Set();let total=0,index=0;
  for(let i=0;i<cells.length;i++){
    const expected=cells[i],c=r.cells[i];
    diagnosticCell=expected.cell;diagnosticMode="none";diagnostic="cell-shape";
    need(keys(c,["cell","theme","size","touch","keyboard"])&&c.cell===expected.cell&&c.theme===expected.theme&&same(c.size,expected.size));
    diagnosticMode="touch";diagnostic="mode-proof";need(modeProof(c.touch,c.size,"touch",allIds));
    diagnosticMode="keyboard";diagnostic="mode-proof";need(modeProof(c.keyboard,c.size,"keyboard",allIds));
    diagnosticMode="none";
    for(const phase of phases){
      diagnosticMode=phase;diagnostic="capture-shape";
      const a=r.captures[index++],name=c.cell+"-"+phase+".png";
      need(keys(a,["name","cell","phase","bytes","sha256","rgbaSha256"])&&a.name===name&&a.cell===c.cell&&a.phase===phase&&
        Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=8*1024*1024&&hex(a.sha256,64)&&hex(a.rgbaSha256,64));
      diagnostic="capture-bytes";const bytes=await bounded(join(out,name),a.bytes);total+=bytes.length;
      need(total<=256*1024*1024&&bytes.length===a.bytes&&sha(bytes)===a.sha256&&bytes.length>=33&&
        bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a"&&bytes.readUInt32BE(8)===13&&
        bytes.toString("ascii",12,16)==="IHDR"&&bytes.readUInt32BE(16)===c.size.width&&bytes.readUInt32BE(20)===c.size.height);
      diagnostic="capture-rgba";const decoded=PNG.sync.read(bytes,{checkCRC:true});
      need(decoded.width===c.size.width&&decoded.height===c.size.height&&decoded.data.length===c.size.width*c.size.height*4&&sha(decoded.data)===a.rgbaSha256);
      if(phase==="keyboard-focused"){diagnostic="cue-pixels";cueImage(decoded,c.keyboard.cue);}
      names.push(name);pixels.set(name,a.rgbaSha256);
    }
    for(const mode of ["touch","keyboard"]){
      diagnosticMode=mode;diagnostic="distinct-route-pixels";
      const visible=mode==="touch"?"touch-exposed":"keyboard-focused";
      const initialDigest=pixels.get(c.cell+"-"+mode+"-initial.png"),visibleDigest=pixels.get(c.cell+"-"+visible+".png"),
        openedDigest=pixels.get(c.cell+"-"+mode+"-opened.png");
      need([initialDigest,visibleDigest,openedDigest].every(digest=>hex(digest,64))&&
        initialDigest!==visibleDigest&&visibleDigest!==openedDigest);
    }
  }
  diagnosticCell="none";diagnosticMode="none";diagnostic="distinct-theme-pixels";
  for(const s of sizes)need(pixels.get("light-"+s.width+"x"+s.height+"-touch-initial.png")!==pixels.get("dark-"+s.width+"x"+s.height+"-touch-initial.png"));
  diagnostic="directory-inventory";need(same((await readdir(out)).sort(),names.sort()));
  console.log("qualified library input: 6 cells, 36 original synthetic PNGs");
}
main().catch(()=>{console.error("library input receipt refused "+diagnosticCell+" "+diagnosticMode+" "+diagnostic);process.exitCode=1;});
