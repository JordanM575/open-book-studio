#!/usr/bin/env node
/** Independent strict custody/geometry receipt verifier; no browser or provider. */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { PNG } from "pngjs";
import { CHAT_FIXTURE } from "./fixtures/compact-chat-port.mjs";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),out=join(root,"jmc541-compact-chat-output"),dist=join(root,"apps/web/dist");
const git=(...a)=>execFileSync("git",a,{cwd:root,encoding:"utf8"}).trim(),sha256=b=>createHash("sha256").update(b).digest("hex");
const blob=b=>createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex");
const need=x=>{if(!x)throw new Error("refused");},refuse=need;
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max,hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&same(Object.keys(o).sort(),k.slice().sort());
const chatOnly=process.env.CAPTURE_SCOPE==="chat-only";
const phases=chatOnly?["empty-refusal","populated","draft","active-stop"]:["empty-refusal","populated","draft","dialog-close","active-stop"],themes=["light","dark"],sizes=[{width:480,height:280},{width:568,height:260}];
const cells=themes.flatMap(theme=>sizes.map(size=>({theme,size,cell:size.width+"x"+size.height+"-"+theme})));
const scripts=["scripts/jmc541-compact-chat-capture.mjs","scripts/fixtures/compact-chat-port.mjs","scripts/jmc542-dialog-close-proof.mjs","scripts/jmc541-compact-chat-verify.mjs"];
const body="The ferry crossed.\nThe lantern burned.\n"+Array.from({length:22},(_,i)=>"Synthetic passage "+(i+3)+". The quiet harbor waited.").join("\n")+"\n";
const number=v=>typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=100000;
const box=b=>keys(b,["x","y","width","height"])&&[b.x,b.y,b.width,b.height].every(number)&&b.width>0&&b.height>0;
const inside=(a,b)=>box(a)&&box(b)&&a.x>=b.x-.01&&a.y>=b.y-.01&&a.x+a.width<=b.x+b.width+.01&&a.y+a.height<=b.y+b.height+.01;
const exactInside=(a,b)=>box(a)&&box(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
const overlap=(a,b)=>a.x<b.x+b.width-.01&&b.x<a.x+a.width-.01&&a.y<b.y+b.height-.01&&b.y<a.y+a.height-.01;
const target=(a,b)=>keys(a,["x","y","width","height","disabled","hit"])&&typeof a.disabled==="boolean"&&a.hit===!a.disabled&&
  a.width>=44&&a.height>=44&&inside({x:a.x,y:a.y,width:a.width,height:a.height},b);
const center=(a,b,d)=>keys(d,["x","y"])&&[d.x,d.y].every(x=>number(x)&&x>=0&&x<=.5)&&
  Math.abs(d.x-Math.abs(a.x+a.width/2-b.x-b.width/2))<=1e-6&&Math.abs(d.y-Math.abs(a.y+a.height/2-b.y-b.height/2))<=1e-6;
function geometry(e,c){
  const frame={x:0,y:0,...c.size};
  if(c.phase==="dialog-close")return keys(e,["target","glyph","ink","centerDelta","inkCenterDelta","hit","clip"])&&
    e.hit===true&&e.clip===true&&exactInside(e.target,frame)&&e.target.width===44&&e.target.height===44&&
    exactInside(e.glyph,e.target)&&exactInside(e.ink,e.glyph)&&center(e.target,e.glyph,e.centerDelta)&&center(e.target,e.ink,e.inkCenterDelta);
  if(!keys(e,["pane","header","transcript","composer","group","input","tools","controls","inputTarget","warning","messages","scroll","draft","selection","sameRow"])||
    !inside(e.pane,frame)||![e.header,e.transcript,e.composer].every(b=>inside(b,e.pane))||
    !inside(e.group,e.composer)||!inside(e.input,e.group)||!inside(e.tools,e.group)||overlap(e.header,e.transcript)||
    overlap(e.transcript,e.composer)||overlap(e.input,e.tools)||e.sameRow!==true||Math.abs(e.input.y+e.input.height-e.tools.y-e.tools.height)>2||
    e.input.width<80||e.input.height<44||e.input.height>66.01||(c.phase!=="draft"&&e.input.height>44.01)||e.transcript.height<100||
    !keys(e.controls,["newThread","history","close","mode","options","submit"])||
    !keys(e.scroll,["client","total","top"])||!integer(e.scroll.client,100,c.size.height)||Math.abs(e.scroll.client-e.transcript.height)>1.01||!integer(e.scroll.total,e.scroll.client,100000)||
    !number(e.scroll.top)||e.scroll.top<0||e.scroll.top>e.scroll.total-e.scroll.client+1||
    !keys(e.selection,["start","end"])||!integer(e.selection.start,0,CHAT_FIXTURE.prompt.length)||
    !integer(e.selection.end,e.selection.start,CHAT_FIXTURE.prompt.length)||e.draft!==(c.phase==="draft"))return false;
  if(!keys(e.inputTarget,["x","y","width","height","disabled","hit","native","clip"])||
    e.inputTarget.native!=="textarea"||e.inputTarget.clip!==true||e.inputTarget.disabled!==false||e.inputTarget.hit!==true||
    !target({x:e.inputTarget.x,y:e.inputTarget.y,width:e.inputTarget.width,height:e.inputTarget.height,disabled:e.inputTarget.disabled,hit:e.inputTarget.hit},e.group)||
    !same({x:e.inputTarget.x,y:e.inputTarget.y,width:e.inputTarget.width,height:e.inputTarget.height},e.input))return false;
  for(const [name,a] of Object.entries(e.controls))if(!target(a,["newThread","history","close"].includes(name)?e.header:e.tools))return false;
  const vals=Object.values(e.controls);if(vals.some((a,i)=>vals.slice(i+1).some(b=>overlap(a,b))))return false;
  if(e.controls.close.disabled||e.controls.options.disabled||
     (c.phase==="active-stop"?e.controls.submit.disabled||!e.controls.mode.disabled:e.controls.mode.disabled)||
     e.controls.submit.disabled!==["empty-refusal","populated"].includes(c.phase))return false;
  if(c.phase==="empty-refusal")return e.messages===0&&inside(e.warning,e.pane)&&!overlap(e.warning,e.transcript)&&!overlap(e.warning,e.composer);
  return e.warning===null&&e.messages===(c.phase==="active-stop"?14:12)&&e.scroll.total>e.scroll.client+20;
}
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


async function read(path,max){
  need(await realpath(path)===path);const info=await lstat(path,{bigint:true});
  const bytes=await readCaptureFile(path,info,max),last=await lstat(path,{bigint:true});
  need(last.isFile()&&last.dev===info.dev&&last.ino===info.ino&&last.size===info.size&&last.mtimeNs===info.mtimeNs&&last.ctimeNs===info.ctimeNs);
  return bytes;
}
async function main(){
  need(same(process.argv.slice(2),["--verify-only"])&&process.env.GITHUB_REF==="refs/heads/main"&&["full","chat-only"].includes(process.env.CAPTURE_SCOPE));
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  need(hex(commit,40)&&hex(tree,40)&&commit===process.env.GITHUB_SHA&&commit===process.env.EXPECTED_COMMIT&&tree===process.env.EXPECTED_TREE&&git("status","--porcelain","--untracked-files=no")==="");
  const pins=JSON.parse(process.env.CAPTURE_PINS??"null");
  need(Array.isArray(pins)&&pins.length>=27&&pins.length<=40);
  const pinMap=new Map();
  for(const [path,sha,size] of pins){
    need(typeof path==="string"&&/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(path)&&!path.split("/").some(p=>p==="."||p==="..")&&
      hex(sha,40)&&integer(size,1,512*1024)&&!pinMap.has(path));
    const bytes=await read(join(root,path),size);need(bytes.length===size&&blob(bytes)===sha&&git("rev-parse","HEAD:"+path)===sha);
    pinMap.set(path,{sha,size});
  }
  need(scripts.every(path=>pinMap.has(path)));
  need(await realpath(out)===out&&(await lstat(out)).isDirectory());
  const r=JSON.parse((await read(join(out,"receipt.json"),1024*1024)).toString("utf8"));
  need(keys(r,["version","commit","tree","scripts","lockSha256","artifact","browserVersion","fixtureDigest","cases","captures","qualified","notRun"])&&
    r.version===(chatOnly?"compact-chat-only-browser-v1":"compact-chat-browser-v1")&&r.commit===commit&&r.tree===tree&&r.qualified===true&&
    typeof r.browserVersion==="string"&&/^\d+(?:\.\d+){2,3}$/.test(r.browserVersion)&&
    r.fixtureDigest===sha256(JSON.stringify([CHAT_FIXTURE,body]))&&
    same(r.notRun,["Native/macOS/iOS","Live voice/provider/model","IME device","Focus-ring migration",...(chatOnly?["Shared Close action and visual qualification"]:[])]));
  need(r.lockSha256===sha256(await read(join(root,"bun.lock"),512*1024)));
  need(Array.isArray(r.scripts)&&r.scripts.length===scripts.length);
  for(let i=0;i<scripts.length;i++){
    const path=scripts[i],pin=pinMap.get(path),bytes=await read(join(root,path),pin.size);
    need(same(r.scripts[i],{path,bytes:bytes.length,sha256:sha256(bytes),gitBlob:pin.sha}));
  }
  need(await realpath(dist)===dist&&(await lstat(dist)).isDirectory()&&keys(r.artifact,["digest","files"])&&Array.isArray(r.artifact.files)&&r.artifact.files.length<=512);
  let total=0,visited=0;const actual=[];
  async function walk(dir){
    for(const name of (await readdir(dir)).sort()){
      need(++visited<=1024);const path=join(dir,name),info=await lstat(path,{bigint:true});need(path.startsWith(dist+sep)&&!info.isSymbolicLink()&&await realpath(path)===path);
      if(info.isDirectory()){await walk(path);continue;}
      need(actual.length<512&&info.isFile()&&info.size<=32n*1024n*1024n&&info.size<=BigInt(64*1024*1024-total));
      const bytes=await read(path,Number(info.size));total+=bytes.length;actual.push({path:relative(dist,path).split(sep).join("/"),bytes:bytes.length,sha256:sha256(bytes)});
    }
  }
  await walk(dist);actual.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  need(actual.some(f=>f.path==="index.html")&&same(actual,r.artifact.files)&&r.artifact.digest===sha256(JSON.stringify(actual)));
  need(Array.isArray(r.cases)&&r.cases.length===8&&Array.isArray(r.captures)&&r.captures.length===cells.length*phases.length);
  for(let i=0;i<cells.length;i++)for(let j=0;j<2;j++){
    const c=r.cases[i*2+j],expected=cells[i],populated=j===1;
    need(keys(c,["cell","size","theme","populated","scrollChanged","focusReturned","terminalConfirmed","composerRetained","initialListeners","finalPort","postClosePort","sourceUnchanged","coldUnchanged","originalRefusal","chapterHash","version",...(chatOnly?["closeObservation"]:[])])&&
      c.cell===expected.cell&&same(c.size,expected.size)&&c.theme===expected.theme&&c.populated===populated&&
      c.scrollChanged===populated&&c.focusReturned===populated&&c.terminalConfirmed===populated&&c.composerRetained===populated&&c.sourceUnchanged===true&&c.coldUnchanged===true&&c.originalRefusal===true&&
      hex(c.chapterHash,64)&&integer(c.version,1,Number.MAX_SAFE_INTEGER));
    if(chatOnly)need(populated?["initial-geometry-refused","initial-geometry-observed-not-qualified"].includes(c.closeObservation):c.closeObservation==="not-opened");
    if(populated){const p=c.finalPort;need(integer(c.initialListeners,1,15)&&keys(p,["phase","calls","events","listenerCount","originalOtherPorts"])&&p.phase==="stopped"&&
      same(p.calls,{list:1,read:2,start:1,stop:1,refused:0})&&same(p.events,["text","stopped"])&&p.listenerCount===c.initialListeners+1&&p.originalOtherPorts===true&&
      same(c.postClosePort,{...p,listenerCount:c.initialListeners}));}
    else need(c.finalPort===null&&c.postClosePort===null&&c.initialListeners===null);
  }
  total=0;const names=[],hashes=new Set(),pixels=new Set();
  for(let i=0;i<cells.length;i++)for(let j=0;j<phases.length;j++){
    const c=r.captures[i*phases.length+j],expected=cells[i],phase=phases[j],name=expected.cell+"-"+phase+".png";
    need(keys(c,["name","cell","phase","size","theme","bytes","sha256","pixelsSha256","evidence"])&&c.name===name&&c.cell===expected.cell&&
      c.phase===phase&&same(c.size,expected.size)&&c.theme===expected.theme&&integer(c.bytes,57,8*1024*1024)&&
      hex(c.sha256,64)&&hex(c.pixelsSha256,64)&&!hashes.has(c.sha256)&&!pixels.has(c.pixelsSha256)&&geometry(c.evidence,c));
    const bytes=await read(join(out,name),c.bytes);need(bytes.length===c.bytes&&sha256(bytes)===c.sha256&&verifyPng(bytes,c.size,total)===c.pixelsSha256);
    total+=bytes.length;hashes.add(c.sha256);pixels.add(c.pixelsSha256);names.push(name);
  }
  need(same((await readdir(out)).sort(),[...names,"receipt.json"].sort())&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
  console.log(chatOnly?"[compact-chat-verifier] chat-only qualified 16 distinct original PNGs; shared Close NOT qualified":"[compact-chat-verifier] qualified 20 distinct original PNGs; exact source/build/receipt custody");
}
main().catch(()=>{console.error("[compact-chat-verifier] refused");process.exitCode=1;});
