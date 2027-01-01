#!/usr/bin/env node
/** Independent byte/custody and geometry receipt check for expanded checked-empty Workspace only. */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {constants} from "node:fs";
import {lstat,open,readdir,realpath} from "node:fs/promises";
import {join,relative,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {PNG} from "pngjs";
import {isDeepStrictEqual as same} from "node:util";
const root=resolve(fileURLToPath(new URL("..",import.meta.url))),dist=join(root,"apps/web/dist"),out=join(root,"jmc250-empty-expanded-output");
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim(),sha256=b=>createHash("sha256").update(b).digest("hex");
const refuse=x=>{if(!x)throw Error("refused");};
const keys=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&same(Object.keys(o).sort(),k.slice().sort()),hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
const PIN_COUNT=37;
const partitions={short:{width:568,height:320},wide:{width:844,height:390}},themes=["light","dark"];
const partition=process.env.CAPTURE_PARTITION??"",fallbackOnly=partition.startsWith("fallback-"),dedicatedOnly=partition==="dedicated-short",size=partitions[dedicatedOnly?"short":fallbackOnly?partition.slice(9):partition],fallbackSize={width:480,height:280};
const expected=size?themes.map(theme=>({theme,size,cell:theme+"-"+size.width+"x"+size.height})):[];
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

const NOT_RUN=["Native/macOS/iOS","Touch or long-press","Active Stop or retained work acknowledgement","Live provider or microphone","Actual Send / writing turn","Whole-screen contrast","All other sizes"];
const phases=dedicatedOnly?["idle","dedicated-offer","dedicated-opened","dedicated-options","dedicated-draft","dedicated-returned"]:["idle","opened","options","draft","reopened",...(fallbackOnly?["fallback-before","fallback-restored"]:[])];
const positiveSelection={start:5,end:9,focused:true};
const optionsAllowed=["where","where_am_i","read_aloud","next_chapter","undo","keep_going","reading-speed","reading-voice"];
function expandedProof(p,base,phase){
  if(!keys(p,["layout","panel","transcript","client","footer","roles","options","scrollTop","scrollHeight","selection","zeroFlow","sameOwner","protectedClear","paintQualified","foreignRects","draft","send"])||
    !same(p.layout,base.rects)||![p.zeroFlow,p.sameOwner,p.protectedClear,p.paintQualified].every(x=>x===true)||
    !inside(p.panel,base.safe)||!inside(p.transcript,p.panel)||!inside(p.client,p.transcript)||!inside(p.footer,p.panel)||overlap(p.transcript,p.footer)||p.client.height<48||!Array.isArray(p.foreignRects)||p.foreignRects.length>160||p.foreignRects.some(b=>!box(b)||overlap(b,p.panel))||
    !finite(p.scrollTop)||p.scrollTop<0||!finite(p.scrollHeight)||p.scrollHeight<p.client.height||p.scrollTop>p.scrollHeight-p.client.height||
    [base.rects.header,base.rects.add,...base.cardHeading,...base.cardHelp,...base.addInk,...(base.nav?[base.nav]:[])].some(b=>overlap(b,p.panel)))return false;
  const drafted=phase==="draft"||phase==="reopened",expectedRoles=["status","move","close","composer","menu-toggle","listening-start",...(drafted?["send"]:[])].sort();
  if(!Array.isArray(p.roles)||p.roles.length!==expectedRoles.length||!same(p.roles.map(r=>r.name).sort(),expectedRoles)||
    !p.roles.every(r=>keys(r,["name","box","kind","native","hit","clip"])&&inside(r.box,p.panel)&&r.hit===true&&r.clip===true&&
      (r.name==="status"?r.native===false&&r.kind==="status":r.native===true&&r.kind===(r.name==="composer"?"text":"button")&&target(r.box))))return false;
  if(!Array.isArray(p.options)||p.options.length>32||new Set(p.options.map(o=>o.name)).size!==p.options.length||
    (phase==="options"?(!p.options.some(o=>o.name==="reading-speed"&&o.onScreen===true&&o.hit===true&&!o.disabled)):p.options.length!==0))return false;
  if(!p.options.every(o=>keys(o,["name","box","kind","disabled","onScreen","hit","top","bottom"])&&optionsAllowed.includes(o.name)&&o.kind===(o.name==="reading-speed"?"range":o.name==="reading-voice"?"select":"button")&&
    target(o.box)&&o.box.x>=p.client.x&&o.box.x+o.box.width<=p.client.x+p.client.width&&typeof o.disabled==="boolean"&&
    o.onScreen===inside(o.box,p.client)&&o.hit===(o.onScreen&&!o.disabled)&&finite(o.top)&&finite(o.bottom)&&
    o.top===o.box.y-p.client.y+p.scrollTop&&o.bottom===o.top+o.box.height&&o.top>=0&&o.bottom<=p.scrollHeight&&
    Math.max(0,o.bottom-p.client.height)<=Math.min(o.top,p.scrollHeight-p.client.height)))return false;
  if(!keys(p.send,["box","disabled"])||!target(p.send.box)||!inside(p.send.box,p.panel)||p.send.disabled!==!drafted||
    (drafted&&!same(p.send.box,p.roles.find(r=>r.name==="send").box)))return false;
  return p.draft===(drafted?21:0)&&keys(p.selection,["start","end","focused"])&&
    (drafted?same(p.selection,positiveSelection):p.selection.start===0&&p.selection.end===0&&typeof p.selection.focused==="boolean");
}
function fallbackProof(p){
  return keys(p,["box","outer","selection","draft","localFallback","clip","hit"])&&target(p.box)&&inside(p.box,p.outer)&&
    inside(p.box,{x:0,y:0,...fallbackSize})&&same(p.selection,positiveSelection)&&p.draft===21&&p.localFallback===true&&p.clip===true&&p.hit===true;
}
// Event-time receipt independently binds each existing action to its exact slot.
const actionOrder=["avatar-open","options-open","options-close","collapse","avatar-reopen",...(fallbackOnly?["fallback-collapse","fallback-reopen"]:[])];
function nativeEventProof(value,action,size,expected=null){
  if(!keys(value,["action","events","press"])||value.action!==action||!same(value.events,{down:1,click:1,valid:true})||
    !keys(value.press,["before","down","click"])||!keys(value.press.before,["box","current"]))return false;
  const p=value.press,idle=p.before.box,baseline=p.before.current;
  const current=o=>keys(o,["owner","frame","viewport","scroll"])&&box(o.owner)&&box(o.frame)&&
    same(o.viewport,{x:0,y:0,width:size.width,height:size.height})&&Array.isArray(o.scroll)&&o.scroll.length===4&&o.scroll.every(finite);
  const actual=e=>e&&target(e.box)&&current(e.current)&&same(e.current,baseline)&&
    inside(e.box,e.current.frame)&&inside(e.box,e.current.viewport);
  if(!target(idle)||!current(baseline)||!inside(idle,baseline.frame)||!inside(idle,baseline.viewport))return false;
  if(action==="avatar-open"||action==="avatar-reopen"){
    if(!same(idle,baseline.owner)||!inside(baseline.owner,baseline.frame))return false;
  }else if(!same(baseline.owner,baseline.frame))return false;
  if(expected&&((expected.box&&!same(idle,expected.box))||
    (expected.owner&&!same(baseline.owner,expected.owner))||(expected.frame&&!same(baseline.frame,expected.frame))))return false;
  if(!keys(p.click,["kind","box","current"])||p.click.kind!=="idle"||!actual(p.click)||!same(p.click.box,idle)||!actual(p.down))return false;
  const d=p.down;
  if(d.kind==="idle")return keys(d,["kind","box","current"])&&same(d.box,idle);
  return d.kind==="native-y-one"&&keys(d,["kind","box","current","active","transform","translate","native","clip","hit","sharedButton","primaryMouse"])&&
    d.active===true&&d.transform==="none"&&d.translate==="y-one"&&d.native===true&&d.clip===true&&d.hit===true&&d.sharedButton===true&&d.primaryMouse===true&&
    d.box.x===idle.x&&d.box.y===idle.y+1&&d.box.width===idle.width&&d.box.height===idle.height;
}
function pressContractRegression(){
  const viewport={x:0,y:0,width:100,height:100},frame={x:10,y:10,width:52,height:52},targetBox={x:14,y:14,width:44,height:44};
  const current={owner:targetBox,frame,viewport,scroll:[0,0,0,0]},idle={kind:"idle",box:targetBox,current};
  const active={kind:"native-y-one",box:{...targetBox,y:15},current,active:true,transform:"none",translate:"y-one",native:true,clip:true,hit:true,sharedButton:true,primaryMouse:true};
  const base={action:"avatar-open",events:{down:1,click:1,valid:true},press:{before:{box:targetBox,current},down:idle,click:idle}};
  const withDown=down=>({...base,press:{...base.press,down}});
  const expected={box:targetBox,owner:targetBox,frame};
  refuse(nativeEventProof(base,"avatar-open",viewport,expected)&&nativeEventProof(withDown(active),"avatar-open",viewport,expected));
  for(const down of [
    {...active,box:{...active.box,x:15}},{...active,box:{...active.box,y:14.5}},{...active,box:{...active.box,y:16}},
    {...active,box:{...active.box,width:45}},{...active,box:{...active.box,height:43}},
    {...active,active:false},{...active,transform:"other"},{...active,translate:"other"},{...active,native:false},
    {...active,clip:false},{...active,hit:false},{...active,sharedButton:false},{...active,primaryMouse:false},{...active,current:{...current,owner:{...targetBox,y:15}}},
    {...active,current:{...current,frame:{...frame,y:11}}},{...active,current:{...current,scroll:[1,0,0,0]}},
    {...active,kind:"idle"},{...idle,box:active.box}
  ])refuse(!nativeEventProof(withDown(down),"avatar-open",viewport,expected));
  refuse(!nativeEventProof({...base,action:"avatar-reopen"},"avatar-open",viewport,expected)&&
    !nativeEventProof({...base,events:{down:2,click:1,valid:true}},"avatar-open",viewport,expected)&&
    !nativeEventProof({...base,press:{...base.press,click:active}},"avatar-open",viewport,expected)&&
    !nativeEventProof({...base,press:{...base.press,click:{...idle,box:active.box}}},"avatar-open",viewport,expected)&&
    !nativeEventProof(base,"avatar-open",viewport,{...expected,frame:{...frame,y:11}}));
  const tight={...current,frame:targetBox};
  refuse(!nativeEventProof({...base,press:{before:{box:targetBox,current:tight},down:{...active,current:tight},click:{...idle,current:tight}}},
    "avatar-open",viewport));
}
function actionsProof(c,size){
  if(!Array.isArray(c.events)||!same(c.events.map(e=>e.action),actionOrder)||new Set(c.events.map(e=>e.action)).size!==actionOrder.length)return false;
  const proof=phase=>c.proofs.find(p=>p.phase===phase)?.proof;
  const idle=proof("idle"),opened=proof("opened"),options=proof("options"),draft=proof("draft");
  if(!idle||!opened||!options||!draft)return false;
  const role=(p,name)=>p.roles.find(r=>r.name===name)?.box;
  const avatar={box:idle.rects.avatar,owner:idle.rects.aside,frame:idle.rects.slot};
  const expected=[avatar,{box:role(opened,"menu-toggle"),owner:opened.panel,frame:opened.panel},
    {box:role(options,"menu-toggle"),owner:options.panel,frame:options.panel},
    {box:role(draft,"close"),owner:draft.panel,frame:draft.panel},avatar];
  if(expected.some(v=>!box(v.box)||!box(v.owner)||!box(v.frame)))return false;
  if(fallbackOnly){
    const fallback=proof("fallback-before");
    if(!fallback||!box(fallback.outer))return false;
    expected.push({owner:fallback.outer,frame:fallback.outer},null);
  }
  return c.events.every((e,i)=>nativeEventProof(e,actionOrder[i],i>=5?fallbackSize:size,expected[i]));
}
const DEDICATED_DRAFT="  "+("Keep this exact synthetic draft. ".repeat(5))+"  ";
const DEDICATED_ACTIONS=["avatar-open","dedicated-open","dedicated-options-open","dedicated-options-close","dedicated-close"];
const dedicatedResult={offered:true,opened:true,optionsOpenedAndClosed:true,closed:true,sameFallback:true,rawDraftReturned:true,focusReturned:true,protectedWork:"not-run",draftEvents:{input:DEDICATED_DRAFT.length,end:1,left:4,trusted:true}};
function dedicatedSelection(value,drafted){
  return keys(value,["start","end","direction","scrollLeft","focused"])&&
    Number.isSafeInteger(value.start)&&Number.isSafeInteger(value.end)&&["none","forward","backward"].includes(value.direction)&&
    finite(value.scrollLeft)&&value.scrollLeft>=0&&typeof value.focused==="boolean"&&
    (drafted?value.start===DEDICATED_DRAFT.length-4&&value.end===DEDICATED_DRAFT.length&&value.direction==="backward"&&value.scrollLeft>0&&value.focused:
      value.start===0&&value.end===0&&value.scrollLeft===0);
}
function dedicatedBackdropCount(panel){
  if(!box(panel))return 0;
  let count=0;
  for(const x of [.02,.25,.5,.75,.98])for(const y of [.02,.25,.5,.75,.98]){
    const px=568*x,py=320*y;
    if(px<panel.x||px>=panel.x+panel.width||py<panel.y||py>=panel.y+panel.height)count++;
  }
  return count;
}
function dedicatedProof(p,base,phase){
  if(phase==="dedicated-offer")return keys(p,["outer","choice","currentRefusal","historical","avatarDetached","ownerCurrent","oneComposer","choiceHit"])&&
    box(p.outer)&&target(p.choice)&&inside(p.choice,p.outer)&&inside(p.choice,base.safe)&&p.currentRefusal==="avatar-unavailable"&&
    keys(p.historical,["reason","stage","probe","count"])&&
    (p.historical.reason==="protected-space"&&p.historical.stage==="overlap-refused"||
      p.historical.reason==="insufficient-space"&&p.historical.stage==="card-size")&&p.historical.probe==="narrow"&&p.historical.count===3&&
    [p.avatarDetached,p.ownerCurrent,p.oneComposer,p.choiceHit].every(v=>v===true);
  if(!["dedicated-opened","dedicated-options","dedicated-draft","dedicated-returned"].includes(phase))return false;
  const drafted=phase==="dedicated-draft"||phase==="dedicated-returned";
  if(phase==="dedicated-returned")return keys(p,["outer","box","selection","draft","draftText","ownerCurrent","oneComposer","nativeClosed","returnedExposed","protectedWork"])&&
    box(p.outer)&&target(p.box)&&inside(p.box,p.outer)&&inside(p.box,base.safe)&&dedicatedSelection(p.selection,true)&&
    p.draft===DEDICATED_DRAFT.length&&p.draftText===DEDICATED_DRAFT&&
    [p.ownerCurrent,p.oneComposer,p.nativeClosed,p.returnedExposed].every(v=>v===true)&&p.protectedWork==="not-observed";
  if(!keys(p,["panel","transcript","client","roles","options","scrollTop","scrollHeight","selection","draft","draftText","send","nativeModal","focusInside","backgroundInert","focusProbeBlocked","backdropSamples","ownerCurrent","oneComposer","protectedWork"])||
    ![p.nativeModal,p.focusInside,p.backgroundInert,p.focusProbeBlocked,p.ownerCurrent,p.oneComposer].every(v=>v===true)||
    !Number.isSafeInteger(p.backdropSamples)||p.backdropSamples<1||p.backdropSamples!==dedicatedBackdropCount(p.panel)||p.protectedWork!=="not-observed"||
    !inside(p.panel,base.safe)||!inside(p.transcript,p.panel)||!inside(p.client,p.transcript)||p.client.height<48||
    !finite(p.scrollTop)||p.scrollTop<0||!finite(p.scrollHeight)||p.scrollHeight<p.client.height||p.scrollTop>p.scrollHeight-p.client.height||
    !dedicatedSelection(p.selection,drafted)||p.draft!==(drafted?DEDICATED_DRAFT.length:0)||p.draftText!==(drafted?DEDICATED_DRAFT:""))return false;
  const expectedRoles=["status","close","composer","menu-toggle","listening-start",...(drafted?["send"]:[])].sort(),showOptions=phase==="dedicated-options";
  if(!Array.isArray(p.roles)||p.roles.length!==expectedRoles.length||!same(p.roles.map(r=>r.name).sort(),expectedRoles)||
    !p.roles.every((r,i)=>keys(r,["name","box","kind","hit","clip"])&&inside(r.box,p.panel)&&!overlap(r.box,p.transcript)&&
      !p.roles.slice(0,i).some(o=>overlap(o.box,r.box))&&r.hit===true&&r.clip===true&&
      (r.name==="status"?r.kind==="status":target(r.box)&&r.kind===(r.name==="composer"?"text":"button"))))return false;
  if(!Array.isArray(p.options)||p.options.length>8||new Set(p.options.map(o=>o.name)).size!==p.options.length||
    (showOptions?!p.options.some(o=>o.name==="reading-speed"):p.options.length!==0)||
    !p.options.every((o,i)=>keys(o,["name","box","kind","top","bottom","exposed","hit"])&&optionsAllowed.includes(o.name)&&
      o.kind===(o.name==="reading-speed"?"range":o.name==="reading-voice"?"select":"button")&&target(o.box)&&
      !p.options.slice(0,i).some(other=>overlap(other.box,o.box))&&o.box.x>=p.client.x&&o.box.x+o.box.width<=p.client.x+p.client.width&&
      o.exposed===inside(o.box,p.client)&&o.hit===o.exposed&&finite(o.top)&&finite(o.bottom)&&
      o.top===o.box.y-p.client.y+p.scrollTop&&o.bottom===o.top+o.box.height&&o.top>=0&&o.bottom<=p.scrollHeight&&
      Math.max(0,o.bottom-p.client.height)<=Math.min(o.top,p.scrollHeight-p.client.height)))return false;
  return keys(p.send,["box","disabled","nativeDisabled","opacity","pointerEvents","hits"])&&target(p.send.box)&&inside(p.send.box,p.panel)&&
    p.send.disabled===!drafted&&p.send.nativeDisabled===!drafted&&p.send.opacity===(drafted?1:.4)&&
    p.send.pointerEvents===(drafted?"auto":"none")&&p.send.hits===(drafted?13:0)&&
    (!drafted||same(p.send.box,p.roles.find(r=>r.name==="send").box));
}
function dedicatedActions(c,size){
  if(!same(c.dedicated,dedicatedResult)||!Array.isArray(c.events)||!same(c.events.map(e=>e.action),DEDICATED_ACTIONS))return false;
  const proof=phase=>c.proofs.find(p=>p.phase===phase)?.proof;
  const idle=proof("idle"),offer=proof("dedicated-offer"),opened=proof("dedicated-opened"),opts=proof("dedicated-options"),draft=proof("dedicated-draft"),returned=proof("dedicated-returned");
  if(!idle||!offer||!opened||!opts||!draft||!returned||!same(draft.selection,returned.selection)||draft.draftText!==returned.draftText)return false;
  const role=(p,name)=>p.roles.find(r=>r.name===name)?.box;
  const expected=[{box:idle.rects.avatar,owner:idle.rects.aside,frame:idle.rects.slot},{box:offer.choice,owner:offer.outer,frame:offer.outer},
    {box:role(opened,"menu-toggle"),owner:opened.panel,frame:opened.panel},{box:role(opts,"menu-toggle"),owner:opts.panel,frame:opts.panel},
    {box:role(draft,"close"),owner:draft.panel,frame:draft.panel}];
  return expected.every(e=>box(e.box)&&box(e.owner)&&box(e.frame))&&c.events.every((e,i)=>nativeEventProof(e,DEDICATED_ACTIONS[i],size,expected[i]));
}
function dedicatedContractRegression(){
  const base={safe:{x:0,y:0,width:568,height:320}},outer={x:12,y:40,width:544,height:280},choice={x:24,y:48,width:220,height:44};
  const offer={outer,choice,currentRefusal:"avatar-unavailable",historical:{reason:"protected-space",stage:"overlap-refused",probe:"narrow",count:3},
    avatarDetached:true,ownerCurrent:true,oneComposer:true,choiceHit:true};
  refuse(dedicatedProof(offer,base,"dedicated-offer"));
  for(const invalid of [{...offer,choiceHit:false},{...offer,avatarDetached:false},{...offer,currentRefusal:"protected-space"},
    {...offer,historical:{...offer.historical,count:2}},{...offer,historical:{...offer.historical,stage:"card-size"}},
    {...offer,choice:{...choice,width:43}},{...offer,choice:{...choice,y:300}}])refuse(!dedicatedProof(invalid,base,"dedicated-offer"));
  const panel={x:16,y:16,width:536,height:288},tr={x:24,y:76,width:520,height:112};
  const role=(name,x,y,width,height,kind="button")=>({name,box:{x,y,width,height},kind,hit:true,clip:true});
  const roles=[role("status",24,24,400,20,"status"),role("close",488,24,48,44),
    role("menu-toggle",24,194,84,44),role("listening-start",24,246,44,44),role("composer",76,246,400,44,"text")];
  const emptySelection={start:0,end:0,direction:"none",scrollLeft:0,focused:false};
  const opened={panel,transcript:tr,client:tr,roles,options:[],scrollTop:0,scrollHeight:192,selection:emptySelection,draft:0,draftText:"",
    send:{box:{x:488,y:246,width:48,height:44},disabled:true,nativeDisabled:true,opacity:.4,pointerEvents:"none",hits:0},nativeModal:true,focusInside:true,backgroundInert:true,focusProbeBlocked:true,backdropSamples:16,ownerCurrent:true,oneComposer:true,protectedWork:"not-observed"};
  refuse(dedicatedProof(opened,base,"dedicated-opened"));
  for(const invalid of [{opacity:1},{opacity:.39},{opacity:.41},{pointerEvents:"auto"},{nativeDisabled:false},{disabled:false},{hits:1}])
    refuse(!dedicatedProof({...opened,send:{...opened.send,...invalid}},base,"dedicated-opened"));
  const range={name:"reading-speed",box:{x:30,y:80,width:100,height:44},kind:"range",top:4,bottom:48,exposed:true,hit:true};
  const opts={...opened,options:[range]};
  refuse(dedicatedProof(opts,base,"dedicated-options"));
  for(const invalid of [{...opened,nativeModal:false},{...opened,focusInside:false},{...opened,backgroundInert:false},{...opened,focusProbeBlocked:false},{...opened,backdropSamples:0},{...opened,backdropSamples:15},{...opened,backdropSamples:26},{...opened,oneComposer:false},{...opened,protectedWork:"qualified"},
    {...opened,client:{...tr,height:47}},{...opened,roles:[...roles,role("turn-stop",240,194,44,44)]},
    {...opened,roles:roles.map(r=>r.name==="composer"?{...r,box:{...r.box,height:43}}:r)}])
    refuse(!dedicatedProof(invalid,base,"dedicated-opened"));
  refuse(!dedicatedProof({...opts,options:[{...range,hit:false}]},base,"dedicated-options")&&
    !dedicatedProof({...opts,options:[{...range,box:{...range.box,height:43},bottom:47}]},base,"dedicated-options"));
  const selection={start:DEDICATED_DRAFT.length-4,end:DEDICATED_DRAFT.length,direction:"backward",scrollLeft:70,focused:true};
  const draft={...opened,roles:[...roles,role("send",488,246,48,44)],selection,draft:DEDICATED_DRAFT.length,draftText:DEDICATED_DRAFT,send:{...opened.send,disabled:false,nativeDisabled:false,opacity:1,pointerEvents:"auto",hits:13}};
  const returned={outer,box:{x:76,y:246,width:400,height:44},selection,draft:DEDICATED_DRAFT.length,draftText:DEDICATED_DRAFT,
    ownerCurrent:true,oneComposer:true,nativeClosed:true,returnedExposed:true,protectedWork:"not-observed"};
  refuse(dedicatedProof(draft,base,"dedicated-draft")&&dedicatedProof(returned,base,"dedicated-returned"));
  for(const invalid of [{opacity:.4},{pointerEvents:"none"},{hits:12},{nativeDisabled:true}])
    refuse(!dedicatedProof({...draft,send:{...draft.send,...invalid}},base,"dedicated-draft"));
  for(const invalid of [{...returned,draftText:DEDICATED_DRAFT.trim()},{...returned,selection:{...selection,focused:false}},
    {...returned,selection:{...selection,direction:"forward"}},{...returned,nativeClosed:false},{...returned,ownerCurrent:false},
    {...returned,returnedExposed:false}])refuse(!dedicatedProof(invalid,base,"dedicated-returned"));
}
async function main(){
  refuse(same(process.argv.slice(2),["--verify-only"])&&process.env.GITHUB_REF==="refs/heads/main"&&size&&["short","wide","fallback-short","fallback-wide","dedicated-short"].includes(partition));
  pressContractRegression();
  if(dedicatedOnly)dedicatedContractRegression();
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  refuse(hex(commit,40)&&hex(tree,40)&&commit===process.env.GITHUB_SHA&&commit===process.env.EXPECTED_COMMIT&&tree===process.env.EXPECTED_TREE&&git("status","--porcelain","--untracked-files=no")==="");
  const pins=JSON.parse(process.env.CAPTURE_PINS??"null");refuse(Array.isArray(pins)&&pins.length===PIN_COUNT&&new Set(pins.map(x=>x[0])).size===PIN_COUNT&&["packages/app/src/lib/compact-conversation-registry.ts","packages/app/src/lib/compact-conversation-intent.ts","packages/app/src/lib/compact-dedicated-pane-receipt.ts","packages/app/src/lib/compact-conversation-native-choice.ts","packages/ui/src/components/native-select.tsx"].every(path=>pins.some(pin=>pin[0]===path)));
  for(const p of pins){
    refuse(Array.isArray(p)&&p.length===3&&/^(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+$/.test(p[0])&&!p[0].split("/").some(x=>x==="."||x==="..")&&hex(p[1],40)&&Number.isSafeInteger(p[2])&&p[2]>0&&p[2]<=512*1024);
    const b=await read(join(root,p[0]),p[2]);refuse(b.length===p[2]&&createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex")===p[1]&&git("rev-parse","HEAD:"+p[0])===p[1]);
  }
  refuse(await realpath(out)===out&&(await lstat(out)).isDirectory());

  const r=JSON.parse((await read(join(out,"receipt.json"),1024*1024)).toString("utf8"));
  refuse(keys(r,["version","partition","commit","tree","pins","lockSha256","build","browserVersion","cells","captures","qualified","notRun"])&&
    r.version===(dedicatedOnly?"checked-empty-dedicated-conversation-v1":"checked-empty-expanded-avatar-v2")&&r.partition===partition&&r.qualified===true&&r.commit===commit&&r.tree===tree&&same(r.pins,pins)&&
    r.lockSha256===sha256(await read(join(root,"bun.lock"),512*1024))&&typeof r.browserVersion==="string"&&/^\d+(?:\.\d+){2,3}$/.test(r.browserVersion)&&
    same(r.notRun,[...NOT_RUN,...(dedicatedOnly?["Floating placement","Responsive fallback caret","Reading voice/provider playback"]:fallbackOnly?[]:["Responsive fallback caret"])]));
  const build=await captureBuild();refuse(same(r.build,{digest:build.digest,files:build.files}));
  refuse(Array.isArray(r.cells)&&r.cells.length===2&&Array.isArray(r.captures)&&r.captures.length===2*phases.length);
  const names=[],pixelKeys=[];let total=0;
  for(const [i,e]of expected.entries()){
    const c=r.cells[i];
    if(dedicatedOnly)refuse(keys(c,["cell","theme","size","proofs","events","dedicated","emptyBefore","emptyAfter","emptyCold","ambient","sourceSafe"])&&
      c.cell===e.cell&&c.theme===e.theme&&same(c.size,e.size)&&Array.isArray(c.proofs)&&same(c.proofs.map(p=>p.phase),phases)&&
      same(c.dedicated,dedicatedResult)&&Array.isArray(c.events)&&c.events.length===DEDICATED_ACTIONS.length&&
      hex(c.emptyBefore,64)&&c.emptyBefore===c.emptyAfter&&c.emptyBefore===c.emptyCold&&
      same(c.ambient,{chapterNull:true,chapters:0,words:0,lastOrder:0,working:false})&&c.sourceSafe===true);
    else refuse(keys(c,["cell","theme","size","proofs","events","range","fallback","emptyBefore","emptyAfter","emptyCold","ambient","sourceSafe"])&&
      c.cell===e.cell&&c.theme===e.theme&&same(c.size,e.size)&&Array.isArray(c.proofs)&&same(c.proofs.map(p=>p.phase),phases)&&
      Array.isArray(c.events)&&c.events.length===(fallbackOnly?7:5)&&
      hex(c.emptyBefore,64)&&c.emptyBefore===c.emptyAfter&&c.emptyBefore===c.emptyCold&&
      same(c.ambient,{chapterNull:true,chapters:0,words:0,lastOrder:0,working:false})&&c.sourceSafe===true&&
      keys(c.range,["before","changed","after","native","restored","events"])&&[c.range.before,c.range.changed,c.range.after].every(x=>finite(x)&&x>=.25&&x<=4&&Number.isInteger(x*4))&&
      Math.abs(c.range.before-c.range.changed)===.25&&c.range.before===c.range.after&&c.range.native===true&&c.range.restored===true&&same(c.range.events,{keys:2,inputs:2,changes:2,valid:true})&&
      (fallbackOnly?same(c.fallback,{restored:true,retired:true,selection:positiveSelection,draft:21}):c.fallback===null));
    const idle=c.proofs[0];refuse(keys(idle,["phase","proof","size"])&&same(idle.size,e.size)&&geometry(idle.proof,e.size));
    for(const [j,phase]of phases.entries()){
      const p=c.proofs[j],a=r.captures[i*phases.length+j],name=e.cell+"-"+phase+".png",psize=phase.startsWith("fallback-")?fallbackSize:e.size;
      refuse(keys(p,["phase","proof","size"])&&p.phase===phase&&same(p.size,psize)&&
        (phase==="idle"|| (dedicatedOnly?dedicatedProof(p.proof,idle.proof,phase):phase.startsWith("fallback-")?fallbackProof(p.proof):expandedProof(p.proof,idle.proof,phase)))&&
        keys(a,["name","cell","phase","size","bytes","sha256","rgbaSha256"])&&a.name===name&&a.cell===e.cell&&a.phase===phase&&same(a.size,psize)&&
        Number.isSafeInteger(a.bytes)&&a.bytes>=57&&a.bytes<=8*1024*1024&&hex(a.sha256,64)&&hex(a.rgbaSha256,64));
      const b=await read(join(out,name),a.bytes);refuse(b.length===a.bytes&&sha256(b)===a.sha256&&verifyPng(b,psize,total)===a.rgbaSha256);
      total+=b.length;names.push(name);pixelKeys.push(a.rgbaSha256);
    }
    refuse(dedicatedOnly?dedicatedActions(c,e.size):actionsProof(c,e.size));
  }
  refuse(total<=128*1024*1024&&new Set(names).size===2*phases.length&&same((await readdir(out)).sort(),[...names,"receipt.json"].sort())&&
    git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
  for(let i=0;i<phases.length;i++)refuse(pixelKeys[i]!==pixelKeys[i+phases.length]);
  console.log(dedicatedOnly?"[empty-dedicated-verifier] exact synthetic dedicated originals, native dialog, unsent draft and same-owner return; floating, active Stop and live voice NOT_RUN":"[empty-expanded-verifier] exact synthetic landscape originals, local options/range and draft caret; no native or live voice qualification");
}
main().catch(()=>{console.error("[empty-expanded-verifier] refused");process.exitCode=1;});
