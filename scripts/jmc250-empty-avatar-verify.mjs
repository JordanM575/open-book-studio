#!/usr/bin/env node
/** Independent byte/custody and geometry receipt check for collapsed empty Workspace only. */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {constants} from "node:fs";
import {lstat,open,readdir,realpath} from "node:fs/promises";
import {join,relative,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {PNG} from "pngjs";
import {isDeepStrictEqual as same} from "node:util";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),dist=join(root,"apps/web/dist"),out=join(root,"jmc250-empty-avatar-output");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim(),sha256=b=>createHash("sha256").update(b).digest("hex");
const refuse=x=>{if(!x)throw Error("refused");};
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&same(Object.keys(o).sort(),k.slice().sort()),hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
const PIN_COUNT=32;
const sizes=[{width:320,height:568},{width:393,height:852},{width:568,height:320},{width:844,height:390},{width:744,height:1133},{width:1440,height:900}],themes=["light","dark"];
const expected=themes.flatMap(theme=>sizes.map(size=>({theme,size,cell:theme+"-"+size.width+"x"+size.height})));
const finite=v=>typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=8192;
const box=b=>keys(b,["x","y","width","height"])&&Object.values(b).every(finite)&&b.width>0&&b.height>0;
const inside=(a,b)=>box(a)&&box(b)&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const target=b=>box(b)&&b.width>=44&&b.height>=44;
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


async function read(file,max){
  refuse(await realpath(file)===file);const info=await lstat(file,{bigint:true}),bytes=await readCaptureFile(file,info,max);
  const after=await lstat(file,{bigint:true});refuse(after.isFile()&&after.dev===info.dev&&after.ino===info.ino&&after.size===info.size&&after.mtimeNs===info.mtimeNs&&after.ctimeNs===info.ctimeNs);return bytes;
}
function geometry(p,size){
  if(!keys(p,["safe","rects","nav","navMargin","mainPaddingBottom","client","scrollTop","scrollHeight","headerBack","save","titleInk","cardHeading","cardHelp","addInk","anchorZero","portalZero","blankEmpty","fullNativeTargets","protectedClear"])||
    ![p.anchorZero,p.portalZero,p.blankEmpty,p.fullNativeTargets,p.protectedClear].every(v=>v===true)||
    !keys(p.rects,["workspace","header","rail","blank","slot","avatar","aside","main","section","card","add"]))return false;
  const b=p.rects,frame={x:0,y:0,width:size.width,height:size.height};
  if(!inside(p.safe,frame)||!Object.values(b).every(box)||!inside(b.workspace,p.safe)||!inside(b.header,b.workspace)||!inside(b.main,b.workspace)||!inside(b.section,b.main)||
    !inside(b.rail,b.header)||!inside(b.blank,b.rail)||!inside(b.slot,b.rail)||!inside(b.avatar,b.slot)||!same(b.avatar,b.aside)||
    b.blank.width!==44||b.blank.height!==44||b.slot.width!==52||b.slot.height!==52||b.avatar.width!==44||b.avatar.height!==44||
    b.avatar.x-b.blank.x-b.blank.width<8||b.avatar.x-b.blank.x-b.blank.width>9||Math.abs(b.avatar.y+b.avatar.height/2-b.blank.y-b.blank.height/2)>.5||
    !target(b.add)||!inside(b.add,b.section)||!inside(b.add,p.client)||!inside(b.add,b.card)||overlap(b.avatar,b.add)||
    !target(p.headerBack)||!inside(p.headerBack,b.header)||!inside(p.save,b.header)||overlap(p.headerBack,b.avatar)||overlap(p.save,b.avatar)||
    !finite(p.mainPaddingBottom)||p.mainPaddingBottom<0||!finite(p.navMargin)||p.navMargin<0||
    b.section.y+b.section.height!==b.main.y+b.main.height-p.mainPaddingBottom||p.scrollTop!==0||!finite(p.scrollHeight)||p.scrollHeight<p.client.height)return false;
  if(p.nav===null){if(p.navMargin!==0||b.main.y+b.main.height!==b.workspace.y+b.workspace.height)return false;}
  else if(!inside(p.nav,b.workspace)||b.main.y+b.main.height!==p.nav.y||p.nav.y+p.nav.height+p.navMargin!==b.workspace.y+b.workspace.height||overlap(p.nav,b.avatar))return false;
  const runs=(v,max,parent,clip)=>Array.isArray(v)&&v.length>0&&v.length<=max&&v.every(q=>inside(q,parent)&&inside(q,clip)&&!overlap(q,b.avatar));
  return runs(p.titleInk,16,b.header,p.safe)&&runs(p.cardHeading,16,b.card,p.client)&&runs(p.cardHelp,16,b.card,p.client)&&runs(p.addInk,4,b.add,p.client);
}
// Independent finite event-time receipt; no pixel/geometry tolerance.
function pressProof(p,baseline){
  const sectionCurrent=e=>e&&box(e.sectionClient)&&same(e.sectionClient,baseline.client)&&e.scrollLeft===0;
  if(!keys(p,["down","click"])||!keys(p.click,["kind","box","sectionClient","scrollLeft"])||p.click.kind!=="idle"||
    !target(p.click.box)||!same(p.click.box,baseline.rects.add)||!sectionCurrent(p.click))return false;
  const d=p.down,idle=baseline.rects.add;
  if(!d||!target(d.box)||!sectionCurrent(d))return false;
  if(d.kind==="idle")return keys(d,["kind","box","sectionClient","scrollLeft"])&&same(d.box,idle);
  const current=d.current;
  return d.kind==="native-y-one"&&keys(d,["kind","box","active","transform","translate","native","clip","hit","current","sectionClient","scrollLeft"])&&
    d.active===true&&d.transform==="none"&&d.translate==="y-one"&&d.native===true&&d.clip===true&&d.hit===true&&
    keys(current,["card","main","section","avatar","client","scrollLeft","scrollTop"])&&
    ["card","main","section","avatar"].every(k=>box(current[k])&&same(current[k],baseline.rects[k]))&&
    box(current.client)&&same(current.client,baseline.client)&&current.scrollLeft===0&&current.scrollTop===baseline.scrollTop&&
    d.box.x===idle.x&&d.box.y===idle.y+1&&d.box.width===idle.width&&d.box.height===idle.height&&
    inside(d.box,baseline.safe)&&inside(d.box,current.card)&&inside(d.box,current.section)&&
    inside(d.box,current.client)&&!overlap(d.box,current.avatar);
}
function pressContractRegression(){
  const add={x:24,y:24,width:44,height:44},frame={x:0,y:0,width:130,height:100},avatar={x:76,y:0,width:44,height:44};
  const baseline={safe:frame,client:frame,scrollTop:0,rects:{add,card:frame,main:frame,section:frame,avatar}};
  const current={card:frame,main:frame,section:frame,avatar,client:frame,scrollLeft:0,scrollTop:0};
  const idle={kind:"idle",box:add,sectionClient:frame,scrollLeft:0};
  const active={kind:"native-y-one",box:{...add,y:25},active:true,transform:"none",translate:"y-one",native:true,clip:true,hit:true,current,sectionClient:frame,scrollLeft:0};
  refuse(pressProof({down:idle,click:idle},baseline)&&pressProof({down:active,click:idle},baseline));
  for(const down of [
    {...active,box:{...active.box,x:25}},{...active,box:{...active.box,y:24.5}},
    {...active,box:{...active.box,y:26}},{...active,box:{...active.box,width:45}},
    {...active,box:{...active.box,height:43}},{...active,active:false},{...active,transform:"other"},
    {...active,translate:"other"},{...active,native:false},{...active,clip:false},{...active,hit:false},
    {...active,kind:"idle"},{...idle,box:active.box},{...active,scrollLeft:1},{...active,sectionClient:{...frame,width:129}},
    {...active,current:{...current,card:{...frame,y:1}}},{...active,current:{...current,main:{...frame,y:1}}},
    {...active,current:{...current,section:{...frame,y:1}}},{...active,current:{...current,avatar:{...avatar,x:75}}},
    {...active,current:{...current,client:{...frame,width:129}}},{...active,current:{...current,scrollLeft:1}},
    {...active,current:{...current,scrollTop:1}}
  ])refuse(!pressProof({down,click:idle},baseline));
  refuse(!pressProof({down:active,click:active},baseline)&&
    !pressProof({down:active,click:{...idle,box:active.box}},baseline)&&
    !pressProof({down:active,click:{...idle,scrollLeft:1}},baseline)&&
    !pressProof({down:active,click:{...idle,sectionClient:{...frame,width:129}}},baseline));
  const tightClient={x:24,y:24,width:44,height:44};
  refuse(!pressProof({down:{...active,current:{...current,client:tightClient},sectionClient:tightClient},
    click:{...idle,sectionClient:tightClient}},{...baseline,client:tightClient}));
}
async function main(){
  refuse(same(process.argv.slice(2),["--verify-only"])&&process.env.GITHUB_REF==="refs/heads/main");
  pressContractRegression();
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  refuse(hex(commit,40)&&hex(tree,40)&&commit===process.env.GITHUB_SHA&&commit===process.env.EXPECTED_COMMIT&&tree===process.env.EXPECTED_TREE&&git("status","--porcelain","--untracked-files=no")==="");
  const pins=JSON.parse(process.env.CAPTURE_PINS??"null");refuse(Array.isArray(pins)&&pins.length===PIN_COUNT&&new Set(pins.map(x=>x[0])).size===PIN_COUNT&&["packages/app/src/lib/compact-conversation-registry.ts","packages/app/src/lib/compact-conversation-intent.ts","packages/app/src/lib/compact-dedicated-pane-receipt.ts","packages/app/src/lib/compact-conversation-native-choice.ts","packages/ui/src/components/native-select.tsx"].every(path=>pins.some(pin=>pin[0]===path)));
  for(const p of pins){
    refuse(Array.isArray(p)&&p.length===3&&/^(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+$/.test(p[0])&&!p[0].split("/").some(x=>x==="."||x==="..")&&hex(p[1],40)&&Number.isSafeInteger(p[2])&&p[2]>0&&p[2]<=512*1024);
    const b=await read(join(root,p[0]),p[2]);refuse(b.length===p[2]&&createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex")===p[1]&&git("rev-parse","HEAD:"+p[0])===p[1]);
  }
  refuse(await realpath(out)===out&&(await lstat(out)).isDirectory());
  const r=JSON.parse((await read(join(out,"receipt.json"),1024*1024)).toString("utf8"));
  refuse(keys(r,["version","commit","tree","pins","lockSha256","build","browserVersion","cells","captures","qualified","notRun"])&&
    r.version==="checked-empty-collapsed-avatar-v2"&&r.qualified===true&&r.commit===commit&&r.tree===tree&&same(r.pins,pins)&&
    r.lockSha256===sha256(await read(join(root,"bun.lock"),512*1024))&&typeof r.browserVersion==="string"&&/^\d+(?:\.\d+){2,3}$/.test(r.browserVersion)&&
    same(r.notRun,["Avatar activation and expanded overlay","Retained draft and active Stop","Touch and keyboard","Native/macOS/iOS","Live provider/voice","Whole-screen contrast or full header title","Controlled same-build A/B"]));
  const build=await captureBuild();refuse(same(r.build,{digest:build.digest,files:build.files}));
  refuse(Array.isArray(r.cells)&&r.cells.length===12&&Array.isArray(r.captures)&&r.captures.length===12);
  const names=[],pixelKeys=[];let total=0;
  for(const [i,e]of expected.entries()){
    const c=r.cells[i],a=r.captures[i],name=e.cell+"-empty-idle.png";
    refuse(keys(c,["cell","theme","size","proof","events","press","emptyBefore","emptyAfter","emptyCold","ambient","added","addedCold","chapter","emptyRetired","sourceSafe"])&&
      c.cell===e.cell&&c.theme===e.theme&&same(c.size,e.size)&&geometry(c.proof,e.size)&&same(c.events,{down:1,click:1,valid:true})&&pressProof(c.press,c.proof)&&
      hex(c.emptyBefore,64)&&c.emptyBefore===c.emptyAfter&&c.emptyBefore===c.emptyCold&&hex(c.added,64)&&c.added!==c.emptyBefore&&c.added===c.addedCold&&
      same(c.ambient,{chapterNull:true,chapters:0,words:0,lastOrder:0,working:false})&&keys(c.chapter,["hash","version"])&&hex(c.chapter.hash,64)&&Number.isSafeInteger(c.chapter.version)&&c.chapter.version>=1&&
      c.emptyRetired===true&&c.sourceSafe===true);
    refuse(keys(a,["name","cell","bytes","sha256","rgbaSha256"])&&a.name===name&&a.cell===e.cell&&Number.isSafeInteger(a.bytes)&&a.bytes>=57&&a.bytes<=8*1024*1024&&hex(a.sha256,64)&&hex(a.rgbaSha256,64));
    const b=await read(join(out,name),a.bytes);refuse(b.length===a.bytes&&sha256(b)===a.sha256&&verifyPng(b,e.size,total)===a.rgbaSha256);
    total+=b.length;names.push(name);pixelKeys.push(a.rgbaSha256);
  }
  refuse(total<=128*1024*1024&&new Set(names).size===12&&same((await readdir(out)).sort(),[...names,"receipt.json"].sort())&&
    git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
  for(let i=0;i<sizes.length;i++)refuse(pixelKeys[i]!==pixelKeys[i+sizes.length]);
  console.log("[empty-avatar-verifier] 12 original collapsed synthetic captures and actual local Add chapter/cold outcomes; exact source/geometry/custody; expanded and modalities NOT_RUN");
}
main().catch(()=>{console.error("[empty-avatar-verifier] refused");process.exitCode=1;});
