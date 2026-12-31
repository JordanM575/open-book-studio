#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { PNG } from "pngjs";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),out=join(root,"jmc242-library-first-run-output");
const git=(...a)=>execFileSync("git",a,{cwd:root,encoding:"utf8"}).trim(),sha=b=>createHash("sha256").update(b).digest("hex");
const need=x=>{if(!x)throw new Error("refused");};
const hex=(x,n)=>typeof x==="string"&&x.length===n&&/^[0-9a-f]+$/.test(x);
const keys=(x,k)=>x&&typeof x==="object"&&!Array.isArray(x)&&same(Object.keys(x).sort(),k.slice().sort());
const paths=["scripts/visual-check.mjs","scripts/jmc242-library-first-run-capture.mjs","scripts/jmc242-library-first-run-verify.mjs",".github/workflows/jmc242-library-first-run-capture.yml","apps/web/src/WebWelcome.tsx","apps/web/src/PreAppTheme.tsx","apps/web/src/runtime/browser-libraries.ts","apps/web/src/storage/capabilities.ts","packages/app/src/views/LibraryView.tsx","packages/app/src/components/NewBookDialog.tsx","packages/app/src/components/BookActionsDialog.tsx","packages/ui/src/components/dialog.tsx","packages/ui/src/components/button.tsx","packages/ui/src/components/brand.tsx","packages/ui/src/styles/base.css","bun.lock"];
const sizes=[{width:320,height:568},{width:393,height:852},{width:568,height:320}],themes=["light","dark"];
const cells=themes.flatMap(theme=>sizes.map(size=>({theme,size,cell:theme+"-"+size.width+"x"+size.height})));
const phases=["welcome","empty-library","empty-form","filled-form","created","populated","manage","confirmation","kept","closed"];
const ids=["browser-storage","header-new","disabled-create","cancel-create","empty-new","create-first","create-second-open","create-second","first-card","first-manage","second-card","second-manage","first-card-restored","first-manage-restored","manage","delete-intent","confirm-not-clicked","keep-focused","keep","delete-restored-focus","close-manage","manage-restored-focus"];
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
function libraryScrollGood(receipt,size,action,id){
  if(!keys(receipt,["before","after","delta","wheelEvents","samePhysicalOwner","samePhysicalCard"])||!Number.isSafeInteger(receipt.delta)||receipt.samePhysicalOwner!==true||receipt.samePhysicalCard!==true)return false;
  const {before,after,delta,wheelEvents}=receipt;
  const valid=s=>{
    if(!keys(s,["port","card","top","max"])||!keys(s.port,["x","y","width","height"])||!keys(s.card,["x","y","width","height"]))return false;
    const {port,card,top,max}=s;
    return [...Object.values(port),...Object.values(card),top,max].every(Number.isFinite)&&
      port.x>=0&&port.y>=0&&port.width>0&&port.height>0&&port.x+port.width<=size.width&&port.y+port.height<=size.height&&
      card.width>=44&&card.height>=44&&card.width<=port.width&&card.height<=port.height&&card.x>=port.x&&card.x+card.width<=port.x+port.width&&
      top>=0&&max>=0&&top<=max;
  };
  if(!valid(before)||!valid(after))return false;
  const below=before.card.y+before.card.height-before.port.y-before.port.height,above=before.port.y-before.card.y;
  const expected=below>0?Math.ceil(below):above>0?-Math.ceil(above):0;
  return delta===expected&&wheelEvents===(delta===0?0:1)&&before.top+delta>=0&&before.top+delta<=before.max&&
    same(before.port,after.port)&&before.max===after.max&&after.top===before.top+delta&&
    same(after.card,{...before.card,y:before.card.y-delta})&&after.card.y>=after.port.y&&after.card.y+after.card.height<=after.port.y+after.port.height&&
    action?.id===id&&same(after.card,{x:action.x,y:action.y,width:action.width,height:action.height});
}
async function main(){
  need(await realpath(out)===out);
  const r=JSON.parse((await bounded(join(out,"receipt.json"),1024*1024)).toString("utf8"));
  need(keys(r,["commit","tree","pins","lockSha256","buildDigest","version","cells","captures","scope"])&&hex(r.commit,40)&&hex(r.tree,40)&&
    r.commit===git("rev-parse","HEAD")&&r.tree===git("rev-parse","HEAD^{tree}")&&(!process.env.GITHUB_SHA||r.commit===process.env.GITHUB_SHA)&&
    git("status","--porcelain","--untracked-files=no")===""&&r.lockSha256===sha(await readFile(join(root,"bun.lock")))&&hex(r.buildDigest,64)&&r.buildDigest===await buildFingerprint()&&
    typeof r.version==="string"&&/^[0-9.]{1,40}$/.test(r.version)&&r.scope==="synthetic web Chromium; native folder, actual delete, provider, physical device, touch, keyboard, contrast and focus-ring pixel qualification NOT_RUN");
  need(Array.isArray(r.pins)&&same(r.pins.map(p=>p.path),paths));
  for(const p of r.pins)need(keys(p,["path","sha"])&&hex(p.sha,40)&&git("rev-parse","HEAD:"+p.path)===p.sha&&git("hash-object",p.path)===p.sha);
  need(Array.isArray(r.cells)&&r.cells.length===cells.length&&Array.isArray(r.captures)&&r.captures.length===cells.length*phases.length);
  const names=["receipt.json"],pixels=new Map();let total=0,index=0;
  for(let i=0;i<cells.length;i++){
    const expected=cells[i],c=r.cells[i];
    need(keys(c,["cell","theme","size","actions","emptyNewScroll","firstCardScroll","cold","actualCreate","cancelUnchanged","deleteCanceled","openerReturned"])&&c.cell===expected.cell&&c.theme===expected.theme&&same(c.size,expected.size)&&
      [c.cold,c.actualCreate,c.cancelUnchanged,c.deleteCanceled,c.openerReturned].every(v=>v===true)&&Array.isArray(c.actions)&&same(c.actions.map(a=>a.id),ids));
    for(const a of c.actions){
      need(keys(a,["id","x","y","width","height","disabled","hit","opacity","pointerEvents","clip","native","focus","visibleFocus","cue","outline"])&&
        [a.x,a.y,a.width,a.height].every(Number.isFinite)&&a.x>=0&&a.y>=0&&a.width>=44&&a.height>=44&&a.x+a.width<=c.size.width&&a.y+a.height<=c.size.height&&
        a.disabled===(a.id==="disabled-create")&&a.hit===!a.disabled&&a.opacity===(a.disabled?0.4:1)&&a.pointerEvents===(a.disabled?"none":"auto")&&a.clip===true&&a.native===true&&[a.focus,a.visibleFocus,a.cue,a.outline].every(v=>typeof v==="boolean")&&
        (!["keep-focused","delete-restored-focus","manage-restored-focus"].includes(a.id)||a.focus===true)&&(!a.visibleFocus||a.cue||a.outline));
    }
    need(libraryScrollGood(c.emptyNewScroll,c.size,c.actions.find(a=>a.id==="empty-new"),"empty-new"));
    need(libraryScrollGood(c.firstCardScroll,c.size,c.actions.find(a=>a.id==="first-card"),"first-card"));
    for(const phase of phases){
      const a=r.captures[index++],name=c.cell+"-"+phase+".png";
      need(keys(a,["name","cell","phase","bytes","sha256","rgbaSha256"])&&a.name===name&&a.cell===c.cell&&a.phase===phase&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=8*1024*1024&&hex(a.sha256,64)&&hex(a.rgbaSha256,64));
      const bytes=await bounded(join(out,name),a.bytes);total+=bytes.length;
      need(total<=256*1024*1024&&bytes.length===a.bytes&&sha(bytes)===a.sha256);
      // Bound dimensions before decoder allocation; PNG verifies all chunk CRCs.
      need(bytes.length>=33&&bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a"&&bytes.readUInt32BE(8)===13&&bytes.toString("ascii",12,16)==="IHDR"&&bytes.readUInt32BE(16)===c.size.width&&bytes.readUInt32BE(20)===c.size.height);
      const decoded=PNG.sync.read(bytes,{checkCRC:true});
      need(decoded.width===c.size.width&&decoded.height===c.size.height&&decoded.data.length===c.size.width*c.size.height*4&&sha(decoded.data)===a.rgbaSha256);
      names.push(name);pixels.set(name,a.rgbaSha256);
    }
    need(pixels.get(c.cell+"-filled-form.png")!==pixels.get(c.cell+"-created.png"));
  }
  for(const s of sizes)need(pixels.get("light-"+s.width+"x"+s.height+"-welcome.png")!==pixels.get("dark-"+s.width+"x"+s.height+"-welcome.png"));
  need(same((await readdir(out)).sort(),names.sort()));
  console.log("qualified library first-run: 6 cells, 60 original synthetic PNGs");
}
main().catch(()=>{console.error("library first-run receipt refused");process.exitCode=1;});
