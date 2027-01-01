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
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),out=join(root,"jmc107-popup-output"),dist=join(root,"apps/web/dist");
const git=(...a)=>execFileSync("git",a,{cwd:root,encoding:"utf8"}).trim(),sha256=b=>createHash("sha256").update(b).digest("hex");
const blob=b=>createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex");
const need=x=>{if(!x)throw new Error("refused");},refuse=need;
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max,hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&same(Object.keys(o).sort(),k.slice().sort());
const phases=["baseline","open","scrolled","closed"],themes=["light","dark"],sizes=[{width:480,height:280},{width:568,height:260}],modes=["normal","reduced-transparency","contrast-more","forced-colors"];
const cells=themes.flatMap(theme=>sizes.flatMap(size=>modes.map(mode=>({theme,size,mode,cell:size.width+"x"+size.height+"-"+theme+"-"+mode}))));
const scripts=["scripts/jmc107-popup-capture.mjs","scripts/fixtures/compact-chat-port.mjs","scripts/jmc542-dialog-close-proof.mjs","scripts/jmc107-popup-verify.mjs"];
const body="The ferry crossed.\nThe lantern burned.\n"+Array.from({length:22},(_,i)=>"Synthetic passage "+(i+3)+". The quiet harbor waited.").join("\n")+"\n";
const number=v=>typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=100000;
const box=b=>keys(b,["x","y","width","height"])&&[b.x,b.y,b.width,b.height].every(number)&&b.width>0&&b.height>0;
const exactInside=(a,b)=>box(a)&&box(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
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

function centered(a,b,d){
  return keys(d,["x","y"])&&number(d.x)&&number(d.y)&&d.x>=0&&d.y>=0&&d.x<=.5&&d.y<=.5&&
    Math.abs(d.x-Math.abs(a.x+a.width/2-b.x-b.width/2))<=1e-6&&Math.abs(d.y-Math.abs(a.y+a.height/2-b.y-b.height/2))<=1e-6;
}
function closeProof(e,frame){
  return keys(e,["target","glyph","ink","centerDelta","inkCenterDelta","targetShape","targetHits","hit","clip"])&&
    ["uniform-full-round","other-or-unknown"].includes(e.targetShape)&&typeof e.targetHits==="string"&&/^[123]{9}$/.test(e.targetHits)&&
    e.hit===true&&e.clip===true&&exactInside(e.target,frame)&&e.target.width===44&&e.target.height===44&&
    exactInside(e.glyph,e.target)&&exactInside(e.ink,e.glyph)&&centered(e.target,e.glyph,e.centerDelta)&&centered(e.target,e.ink,e.inkCenterDelta);
}
function rgba(v){return Array.isArray(v)&&v.length===4&&v.every(x=>integer(x,0,255));}
function scroll(n){return keys(n,["top","client","extent"])&&number(n.top)&&n.top>=0&&integer(n.client,0,8192)&&integer(n.extent,n.client,100000)&&n.top<=n.extent-n.client+1;}
function actualContrast(bytes,substrate,t,size){
  const png=PNG.sync.read(bytes,{checkCRC:true}),ground=PNG.sync.read(substrate,{checkCRC:true});
  need(png.width===size.width&&png.height===size.height&&ground.width===size.width&&ground.height===size.height&&png.data.length===ground.data.length);
  const srgb=v=>{const x=v/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;};
  const value=rgb=>srgb(rgb[0])*.2126+srgb(rgb[1])*.7152+srgb(rgb[2])*.0722;
  const stats=t.regions.map(()=>({inkPixels:0,minimum:Infinity}));
  // Independent position-by-position oracle: never walk past an intervening
  // background pixel, and never count a changed diagnostic as an original.
  for(let p=0;p<png.data.length;p+=4){
    const index=p/4,x=index%size.width,y=Math.floor(index/size.width),ink=[...png.data.subarray(p,p+4)],background=[...ground.data.subarray(p,p+4)];
    const i=t.regions.findIndex(r=>x>=r.x&&x<r.x+r.width&&y>=r.y&&y<r.y+r.height);
    if(i<0){need(same(ink,background));continue;}
    need(ink[3]===255&&background[3]===255);
    if(!same(ink,t.fg))continue;
    const r=t.regions[i];need(r.hits[(y-r.y)*r.width+x-r.x]==="1");
    const fg=value(ink),bg=value(background),ratio=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
    need(Number.isFinite(ratio)&&ratio>=4.5);
    stats[i].inkPixels++;stats[i].minimum=Math.min(stats[i].minimum,ratio);
  }
  need(stats.every(x=>x.inkPixels>0&&Number.isFinite(x.minimum)));
  return stats;
}
// In-memory negative sentinels for the independent decoder; never artifact images.
function contrastRegression(){
  const size={width:12,height:3},regions=[{x:0,y:0,width:5,height:3,hits:"1".repeat(15)},{x:7,y:0,width:5,height:3,hits:"1".repeat(15)}];
  const black=[0,0,0,255],white=[255,255,255,255],near=[10,10,10,255];
  const build=(variant,diagnostic)=>{
    const png=new PNG(size);for(let i=0;i<png.data.length;i+=4)png.data.set(white,i);
    const set=(x,y,color)=>png.data.set(color,4*(y*size.width+x));
    if(variant==="interior"){
      set(1,1,near);set(3,1,near);set(2,1,diagnostic?near:black);
    }else if(!diagnostic)set(2,1,black);
    if(!diagnostic&&variant!=="missing")set(9,1,black);
    if(diagnostic&&variant==="outside")set(6,1,near);
    return PNG.sync.write(png);
  };
  const t={fg:black,regions};
  need(same(actualContrast(build("ok",false),build("ok",true),t,size),[{inkPixels:1,minimum:21},{inkPixels:1,minimum:21}]));
  for(const variant of ["missing","interior","outside"]){
    let refused=false;try{actualContrast(build(variant,false),build(variant,true),t,size);}catch{refused=true;}need(refused);
  }
  const wrong={...t,regions:[{...regions[0],hits:"0".repeat(15)},regions[1]]};
  let refused=false;try{actualContrast(build("ok",false),build("ok",true),wrong,size);}catch{refused=true;}need(refused);
}
function sameSubstrateEvidence(original,observed,kind){
  if(!original||!observed||!["diagnostic-substrate","restored-original"].includes(kind))return false;
  const expected=kind==="diagnostic-substrate"?{...original,text:{...original.text,fg:[0,0,0,0]}}:original;
  return same(observed,expected);
}
// Independent receipt consistency sentinels: actual saved selection and
// nonforeground paint digest cannot change in the substrate or restoration.
function occurrenceRegression(){
  const before={paintDigest:"1".repeat(64),fieldSelection:{start:19,end:19,direction:"none"},text:{fg:[0,0,0,255]}};
  const suppressed={...before,text:{fg:[0,0,0,0]}};
  need(sameSubstrateEvidence(before,suppressed,"diagnostic-substrate")&&sameSubstrateEvidence(before,before,"restored-original"));
  for(const altered of [{...suppressed,paintDigest:"2".repeat(64)},{...suppressed,fieldSelection:{start:18,end:19,direction:"forward"}},{...suppressed,fieldSelection:{start:19,end:19,direction:"backward"}}])need(!sameSubstrateEvidence(before,altered,"diagnostic-substrate"));
  need(!sameSubstrateEvidence(before,{...before,paintDigest:"2".repeat(64)},"restored-original"));
}
function evidence(e,c,bytes,substrate){
  if(c.phase==="baseline"||c.phase==="closed")return e===null;
  const open=c.phase==="open",frame={x:0,y:0,...c.size};
  if(!keys(e,["dialog","frame","heading","body","footer","scroll","material","density","firstModelVisible","text","fieldSelection","paintDigest","focused","contrast",...(open?["close"]:[])])||
    !exactInside(e.frame,frame)||!exactInside(e.dialog,e.frame)||![e.heading,e.body,e.footer].every(box)||typeof e.firstModelVisible!=="boolean"||
    !keys(e.scroll,["dialog","body"])||!scroll(e.scroll.dialog)||!scroll(e.scroll.body)||e.focused!==!open||!hex(e.paintDigest,64)||!keys(e.fieldSelection,["start","end","direction"])||e.fieldSelection.start!==(open?0:19)||e.fieldSelection.end!==(open?0:19)||!["none","forward","backward"].includes(e.fieldSelection.direction))return false;
  const m=e.material,normal=c.mode==="normal";
  if(!keys(m,["supported","dialogRGBA","scrimRGBA","filter","forcedSystem"])||typeof m.supported!=="boolean"||!rgba(m.dialogRGBA)||!rgba(m.scrimRGBA))return false;
  if(normal&&!m.supported)return false;
  if(normal&&m.supported?m.dialogRGBA[3]<238||m.dialogRGBA[3]>242||m.scrimRGBA[3]<139||m.scrimRGBA[3]>142||m.filter!=="light-blur":m.dialogRGBA[3]!==255||m.scrimRGBA[3]!==255||m.filter!=="none")return false;
  if(c.mode==="forced-colors"){
    const f=m.forcedSystem;if(!keys(f,["canvas","canvasText","foreground","border","shadowNone"])||![f.canvas,f.canvasText,f.foreground,f.border].every(rgba)||f.shadowNone!==true||!same(f.canvas,m.dialogRGBA)||!same(f.canvas,m.scrimRGBA)||!same(f.canvasText,f.foreground)||!same(f.canvasText,f.border))return false;
  }else if(m.forcedSystem!==null)return false;
  if(!same(e.density,{titleSize:"17px",titleLeading:"22px",titleGap:"4px",paddingTop:"8px",paddingBottom:"8px",paddingLeft:"12px",paddingRight:"12px",footerGap:"8px",footerPadding:"4px",innerFooterGap:"0px"}))return false;
  if(open&&!closeProof(e.close,e.dialog))return false;
  const t=e.text;
  if(!keys(t,["role","box","owner","fg","regions"])||t.role!==(open?"title":"guidance")||!exactInside(t.box,e.dialog)||!exactInside(t.owner,e.dialog)||!rgba(t.fg)||t.fg[3]!==255||
    !Array.isArray(t.regions)||t.regions.length!==2||!t.regions.every(r=>keys(r,["x","y","width","height","hits"])&&typeof r.hits==="string"&&/^[01]+$/.test(r.hits)&&r.hits.length===r.width*r.height&&integer(r.x,0,c.size.width-1)&&integer(r.y,0,c.size.height-1)&&integer(r.width,3,256)&&integer(r.height,2,64)&&exactInside(r,t.owner)&&exactInside(r,e.dialog))||
    t.regions[0].x>=t.regions[1].x||t.regions[0].x+t.regions[0].width>t.regions[1].x)return false;
  if(!substrate)return false;
  const observed=actualContrast(bytes,substrate,t,c.size);
  return Array.isArray(e.contrast)&&e.contrast.length===2&&e.contrast.every((x,i)=>keys(x,["inkPixels","minimum"])&&integer(x.inkPixels,1,16384)&&x.inkPixels===observed[i].inkPixels&&number(x.minimum)&&x.minimum>=4.5&&x.minimum===observed[i].minimum);
}
async function main(){
  contrastRegression();occurrenceRegression();
  const failureMode=same(process.argv.slice(2),["--verify-failure-only"]);
  need((failureMode||same(process.argv.slice(2),["--verify-only"]))&&process.env.GITHUB_REF==="refs/heads/main");
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  need(hex(commit,40)&&hex(tree,40)&&commit===process.env.GITHUB_SHA&&commit===process.env.EXPECTED_COMMIT&&tree===process.env.EXPECTED_TREE&&git("status","--porcelain","--untracked-files=no")==="");
  const pins=JSON.parse(process.env.CAPTURE_PINS??"null");
  need(Array.isArray(pins)&&pins.length===49);
  const pinMap=new Map();
  for(const [path,sha,size] of pins){
    need(typeof path==="string"&&/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(path)&&!path.split("/").some(p=>p==="."||p==="..")&&
      hex(sha,40)&&integer(size,1,512*1024)&&!pinMap.has(path));
    const bytes=await read(join(root,path),size);need(bytes.length===size&&blob(bytes)===sha&&git("rev-parse","HEAD:"+path)===sha);
    pinMap.set(path,{sha,size});
  }
  need(scripts.every(path=>pinMap.has(path))&&["packages/app/src/lib/compact-conversation-registry.ts","packages/app/src/lib/compact-conversation-intent.ts","packages/app/src/lib/compact-dedicated-pane-receipt.ts","packages/app/src/lib/compact-conversation-native-choice.ts","packages/ui/src/components/native-select.tsx"].every(path=>pinMap.has(path)));
  const currentOut=failureMode?join(root,"jmc107-popup-failure"):out;
  need(await realpath(currentOut)===currentOut&&(await lstat(currentOut)).isDirectory());
  const r=JSON.parse((await read(join(currentOut,failureMode?"diagnostic.json":"receipt.json"),1024*1024)).toString("utf8"));
  if(failureMode){
    need(keys(r,["version","commit","tree","pins","scripts","lockSha256","artifact","browserVersion","fixtureDigest","qualified","cell","phase","reason","size","modelBox","changedPixels","media","port","syntheticSourceUnchanged","editorUnchanged","draftUnchanged","portUnchanged","browserSafe","cold","remainingControls","pair"])&&
      r.version==="popup-model-restoration-refusal-v1"&&same(r.pins,pins)&&r.commit===commit&&r.tree===tree&&r.qualified===false&&
      typeof r.browserVersion==="string"&&/^\d+(?:\.\d+){2,3}$/.test(r.browserVersion)&&r.fixtureDigest===sha256(JSON.stringify([CHAT_FIXTURE,body]))&&
      r.cell==="480x280-light-reduced-transparency"&&r.phase==="open"&&r.reason==="restored-image-pixels"&&same(r.size,{width:480,height:280})&&
      exactInside(r.modelBox,{x:0,y:0,width:480,height:280})&&integer(r.changedPixels,1,480*280)&&
      same(r.media,{dark:false,reduced:true,contrast:false,forced:false})&&integer(r.port?.listenerCount,2,16)&&
      same(r.port,{phase:"idle",calls:{list:1,read:1,start:0,stop:0,refused:0},events:[],listenerCount:r.port.listenerCount,originalOtherPorts:true})&&
      [r.syntheticSourceUnchanged,r.editorUnchanged,r.draftUnchanged,r.portUnchanged,r.browserSafe].every(flag=>flag===true)&&
      r.cold==="NOT_RUN"&&r.remainingControls==="NOT_RUN");
    // No completed qualified receipt may coexist with this failed route.
    const qualified=await lstat(join(out,"receipt.json")).catch(error=>{if(error?.code==="ENOENT")return null;throw error;});
    need(qualified===null);
  }else need(keys(r,["version","commit","tree","pins","scripts","lockSha256","artifact","browserVersion","fixtureDigest","cases","captures","diagnostics","qualified","notRun"])&&
    r.version==="popup-material-browser-v4"&&same(r.pins,pins)&&r.commit===commit&&r.tree===tree&&r.qualified===true&&
    typeof r.browserVersion==="string"&&/^\d+(?:\.\d+){2,3}$/.test(r.browserVersion)&&
    r.fixtureDigest===sha256(JSON.stringify([CHAT_FIXTURE,body]))&&
    same(r.notRun,["Native/macOS/iOS","Live voice/provider/model","IME device","Whole-popup contrast beyond sampled title and guidance","Controlled prior-build comparison"]));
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

  if(failureMode){
    const names=["original.png","restored.png"],decoded=[];
    need(Array.isArray(r.pair)&&r.pair.length===2);
    for(let i=0;i<2;i++){
      const p=r.pair[i],name=names[i];
      need(keys(p,["name","bytes","sha256","pixelsSha256"])&&p.name===name&&integer(p.bytes,57,8*1024*1024)&&hex(p.sha256,64)&&hex(p.pixelsSha256,64));
      const bytes=await read(join(currentOut,name),p.bytes);
      need(bytes.length===p.bytes&&sha256(bytes)===p.sha256&&verifyPng(bytes,r.size,0)===p.pixelsSha256);
      decoded.push(PNG.sync.read(bytes,{checkCRC:true}).data);
    }
    need(r.pair[0].sha256!==r.pair[1].sha256&&r.pair[0].pixelsSha256!==r.pair[1].pixelsSha256);
    let changed=0;const [before,after]=decoded,b=r.modelBox;
    for(let y=0;y<280;y++)for(let x=0;x<480;x++){
      const i=4*(y*480+x),rgb=before[i]!==after[i]||before[i+1]!==after[i+1]||before[i+2]!==after[i+2];
      need(before[i+3]===after[i+3]);
      if(rgb){need(x+.5>=b.x&&x+.5<b.x+b.width&&y+.5>=b.y&&y+.5<b.y+b.height);changed++;}
    }
    need(changed===r.changedPixels&&same((await readdir(currentOut)).sort(),["diagnostic.json",...names].sort())&&
      git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
    console.log("[popup-verifier] diagnostic-only original/restored pair; qualification RED; cold and remaining controls NOT_RUN");
    return;
  }
  need(Array.isArray(r.cases)&&r.cases.length===cells.length&&Array.isArray(r.captures)&&r.captures.length===cells.length*phases.length&&Array.isArray(r.diagnostics)&&r.diagnostics.length===cells.length*phases.length);
  const expectedControls=["model","preview","hands-free","guidance","background","done","close","clear-guidance"].sort();
  for(let i=0;i<cells.length;i++){
    const c=r.cases[i],expect=cells[i],frame={x:0,y:0,...expect.size};
    need(keys(c,["cell","size","theme","mode","controls","closeAtEnd","closeAction","ownerNegative","focusReturned","draftRetained","initialListeners","postClosePort","media","sourceUnchanged","coldUnchanged","originalRefusal","chapterHash","version"])&&
      c.cell===expect.cell&&same(c.size,expect.size)&&c.theme===expect.theme&&c.mode===expect.mode&&c.ownerNegative===true&&c.focusReturned===true&&c.draftRetained===true&&c.sourceUnchanged===true&&c.coldUnchanged===true&&c.originalRefusal===true&&
      hex(c.chapterHash,64)&&integer(c.version,1,Number.MAX_SAFE_INTEGER)&&same(c.media,{dark:c.theme==="dark",reduced:c.mode==="reduced-transparency",contrast:c.mode==="contrast-more",forced:c.mode==="forced-colors"})&&
      Array.isArray(c.controls)&&c.controls.length===8&&same(c.controls.map(x=>x.name).sort(),expectedControls)&&c.controls.every(x=>keys(x,["name","box","kind","focusVisible"])&&exactInside(x.box,frame)&&x.box.width>=44&&x.box.height>=44&&x.focusVisible===true&&x.kind===(x.name==="background"?"implicit-label":"native"))&&
      closeProof(c.closeAtEnd,frame)&&c.closeAction===(c.mode==="normal"||c.mode==="contrast-more"?"pointer":"keyboard")&&integer(c.initialListeners,1,15)&&
      same(c.postClosePort,{phase:"idle",calls:{list:1,read:1,start:0,stop:0,refused:0},events:[],listenerCount:c.initialListeners,originalOtherPorts:true}));
    const opened=r.captures[i*4+1].evidence,scrolled=r.captures[i*4+2].evidence;
    need(opened&&scrolled&&(scrolled.scroll.body.top>opened.scroll.body.top||scrolled.scroll.dialog.top>opened.scroll.dialog.top));
  }
  total=0;const names=[];
  for(let i=0;i<cells.length;i++){
    const expected=cells[i];
    for(let j=0;j<phases.length;j++){
      const c=r.captures[i*phases.length+j],phase=phases[j],name=expected.cell+"-"+phase+".png";
      need(keys(c,["name","cell","phase","size","theme","mode","bytes","sha256","pixelsSha256","evidence"])&&c.name===name&&c.cell===expected.cell&&
        c.phase===phase&&same(c.size,expected.size)&&c.theme===expected.theme&&c.mode===expected.mode&&integer(c.bytes,57,8*1024*1024)&&hex(c.sha256,64)&&hex(c.pixelsSha256,64));
      const bytes=await read(join(out,name),c.bytes);
      need(bytes.length===c.bytes&&sha256(bytes)===c.sha256&&verifyPng(bytes,c.size,total)===c.pixelsSha256);
      total+=bytes.length;names.push(name);
      let substrate=null;
      if(phase==="open"||phase==="scrolled"){
        const base=i*4+(phase==="open"?0:2),o=c.evidence;
        need(o&&typeof o==="object");
        const {contrast:discardContrast,close:discardClose,...originalEvidence}=o;
        need(Array.isArray(discardContrast)&&(phase==="open"?discardClose!==undefined:discardClose===undefined));
        for(let k=0;k<2;k++){
          const d=r.diagnostics[base+k],kind=k===0?"diagnostic-substrate":"restored-original",diagnosticName=expected.cell+"-"+phase+"-"+kind+".png";
          need(keys(d,["name","cell","phase","kind","size","theme","mode","bytes","sha256","pixelsSha256","evidence"])&&d.name===diagnosticName&&d.cell===expected.cell&&d.phase===phase&&d.kind===kind&&same(d.size,expected.size)&&d.theme===expected.theme&&d.mode===expected.mode&&integer(d.bytes,57,8*1024*1024)&&hex(d.sha256,64)&&hex(d.pixelsSha256,64));
          const pixels=await read(join(out,diagnosticName),d.bytes);need(pixels.length===d.bytes&&sha256(pixels)===d.sha256&&verifyPng(pixels,d.size,total)===d.pixelsSha256);
          total+=pixels.length;names.push(diagnosticName);
          if(k===0){
            need(sameSubstrateEvidence(originalEvidence,d.evidence,kind));
            substrate=pixels;
          }else{
            need(sameSubstrateEvidence(originalEvidence,d.evidence,kind)&&d.sha256===c.sha256&&d.pixelsSha256===c.pixelsSha256&&pixels.equals(bytes));
          }
        }
      }
      need(evidence(c.evidence,c,bytes,substrate));
    }
  }
  need(same((await readdir(out)).sort(),[...names,"receipt.json"].sort())&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
  console.log("[popup-verifier] qualified 16 contexts, 64 originals, 32 separate substrate diagnostics and 32 identical restored originals; source/build/receipt custody");
}
main().catch(()=>{console.error("[popup-verifier] refused");process.exitCode=1;});
