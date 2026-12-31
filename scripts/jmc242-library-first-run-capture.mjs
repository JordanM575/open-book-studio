import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { PNG } from "pngjs";

const sizes = [{width:320,height:568},{width:393,height:852},{width:568,height:320}];
const themes = ["light","dark"];
const phases = ["welcome","empty-library","empty-form","filled-form","created","populated","manage","confirmation","kept","closed"];
const title = "Synthetic first book", description = "A fictional ferry crossing.";
const otherTitle = "Synthetic second book", otherDescription = "A second fictional crossing.";
const paths = ["scripts/visual-check.mjs","scripts/jmc242-library-first-run-capture.mjs","scripts/jmc242-library-first-run-verify.mjs",".github/workflows/jmc242-library-first-run-capture.yml","apps/web/src/WebWelcome.tsx","apps/web/src/PreAppTheme.tsx","apps/web/src/runtime/browser-libraries.ts","apps/web/src/storage/capabilities.ts","packages/app/src/views/LibraryView.tsx","packages/app/src/components/NewBookDialog.tsx","packages/app/src/components/BookActionsDialog.tsx","packages/ui/src/components/dialog.tsx","packages/ui/src/components/button.tsx","packages/ui/src/components/brand.tsx","packages/ui/src/styles/base.css","bun.lock"];
const targetReasons=new Set(["target-count","target-handle","target-owner","target-identity","first-scroll-owner","first-scroll-fit","first-scroll-height","first-scroll-width","first-scroll-horizontal","first-scroll-capacity","first-scroll-projection","first-scroll-point","first-scroll-changed","first-scroll-wheel","target-box-no-view","target-box-width","target-box-height","target-box-left","target-box-top","target-box-right","target-box-bottom","ancestor-style","ancestor-overflow","ancestor-clip","target-hit"]);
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
    for (let a = node; a; a = a.parentElement) {
      const css = v.getComputedStyle(a);
      if (css.display === "none" || css.visibility !== "visible" || Number(css.opacity) !== (a === node && disabled ? 0.4 : 1) ||
          css.transform !== "none" || css.translate !== "none" || css.rotate !== "none" || css.scale !== "none" || css.clipPath !== "none" || css.maskImage !== "none") return "ancestor-style";
      if (a === node) continue;
      const ar = a.getBoundingClientRect();
      for (const [axis, low, high, start, extent] of [[css.overflowX,r.left,r.right,ar.left+a.clientLeft,a.clientWidth],[css.overflowY,r.top,r.bottom,ar.top+a.clientTop,a.clientHeight]]) {
        if (!["visible","hidden","clip","auto","scroll"].includes(axis)) return "ancestor-overflow";
        if (axis !== "visible" && (low < start || high > start + extent)) return "ancestor-clip";
      }
    }
    // Interior quarter points avoid rejecting legitimate rounded native corners.
    // Cards have a distinct sibling Manage overlay; keep its protected lane separate.
    const points = card ? [[.25,.25],[.5,.5],[.25,.75],[.75,.75],[.2,.5]] :
      [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]];
    const css = v.getComputedStyle(node);
    const hits = points.map(([x,y]) => node.contains(node.ownerDocument.elementFromPoint(r.left+r.width*x,r.top+r.height*y)));
    if (disabled ? (css.pointerEvents !== "none" || hits.some(Boolean)) : (css.pointerEvents !== "auto" || !hits.every(Boolean))) return "target-hit";
    return { ...b, disabled, hit: hits.every(Boolean), opacity:Number(css.opacity), pointerEvents:css.pointerEvents, clip:true, native:true, focus:node.ownerDocument.activeElement===node,
      visibleFocus:node.matches(":focus-visible"), cue:css.backgroundImage!=="none", outline:css.outlineStyle!=="none" && css.outlineWidth!=="0px" };
  }, {disabled,card});
  if (typeof proof==="string"||!proof) { await handle.dispose(); throw new LibraryRefusal(targetReasons.has(proof)?proof:"check"); }
  return {handle,proof};
}
async function click(locator, card = false, beforeClick = () => {}, retained = null) {
  const p = await target(locator,false,card,retained);
  // Reuse the exact validated physical handle; not a new locator resolution.
  beforeClick();await p.handle.click({timeout:5000});
  return p;
}
async function focused(page, handle) {
  await page.waitForFunction(node => node.isConnected && document.activeElement === node,handle,{timeout:5000});
}
async function readBooks(page) {
  const value = await page.evaluate(async () => {
    if (window.studio?.platform !== "web") return null;
    const r = await window.studio.books.listWithIssues();
    if (!r.ok || r.data.bookReadIssues.length || r.data.books.length > 2) return null;
    const all=[];
    for (const b of r.data.books) {
      const opened=await window.studio.books.open(b.id);
      if (!opened.ok || opened.data.chapterReadIssues.length) return null;
      all.push({id:opened.data.book.id,title:opened.data.book.title,description:opened.data.book.description,chapters:opened.data.chapters.length});
    }
    return all;
  });
  need(Array.isArray(value) && new Set(value.map(x=>x.id)).size===value.length);
  return value.sort((a,b)=>a.title.localeCompare(b.title));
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
function firstCardDelta(sample){
  const {port,card,top,max}=sample;
  const below=card.y+card.height-port.y-port.height,above=port.y-card.y;
  const delta=below>0?Math.ceil(below):above>0?-Math.ceil(above):0;
  // Both projected edges must fit; integer wheel movement cannot turn an
  // impossible short viewport into a qualified target.
  if(top+delta<0||top+delta>max)throw new LibraryRefusal("first-scroll-capacity");
  if(card.y-delta<port.y||card.y+card.height-delta>port.y+port.height)throw new LibraryRefusal("first-scroll-projection");
  return delta;
}
async function revealLibraryTarget(page,library,locator,mark){
  mark("first-card-scroll-admission");
  const mains=library.locator("main.thin-scroll");
  if(await library.count()!==1||await mains.count()!==1||await locator.count()!==1)throw new LibraryRefusal("first-scroll-owner");
  const owner=await library.elementHandle(),main=await mains.elementHandle(),card=await locator.elementHandle();
  if(!owner||!main||!card)throw new LibraryRefusal("first-scroll-owner");
  try{
    const before=await firstCardSample(main,card,owner);
    if(!before)throw new LibraryRefusal("first-scroll-fit");
    const delta=firstCardDelta(before);
    let wheelEvents=0;
    if(delta!==0){
      mark("first-card-wheel-target");
      // Main has actual horizontal padding. Use a same-owner noninteractive
      // physical point, excluding any inner scroller, before the single wheel.
      const point={x:Math.ceil(before.port.x+4),y:Math.floor(before.port.y+before.port.height/2)};
      const safe=await main.evaluate((main,p)=>{
        const hit=document.elementFromPoint(p.x,p.y);
        if(!(hit instanceof HTMLElement)||!main.contains(hit))return false;
        for(let n=hit;n&&n!==main;n=n.parentElement){
          if(n.matches("button,input,textarea,select,a,[contenteditable],[role=button]")||
            ["auto","scroll"].includes(getComputedStyle(n).overflowY))return false;
        }
        return true;
      },point);
      if(!safe)throw new LibraryRefusal("first-scroll-point");
      await page.mouse.move(point.x,point.y);
      if(!same(before,await firstCardSample(main,card,owner)))throw new LibraryRefusal("first-scroll-changed");
      const witness=await main.evaluateHandle((main,p)=>{
        const state={count:0,valid:true,cleanup:()=>{}};
        const hit=document.elementFromPoint(p.x,p.y);
        const safe=node=>{
          if(!(node instanceof HTMLElement)||!node.isConnected||!main.isConnected||!main.contains(node)||
            main.closest('[data-testid="library-view"]')!==p.owner||
            p.card.closest("main")!==main||!p.card.isConnected||!p.owner.isConnected)return false;
          for(let n=node;n&&n!==main;n=n.parentElement){
            if(n.matches("button,input,textarea,select,a,[contenteditable],[role=button]")||
              ["auto","scroll"].includes(getComputedStyle(n).overflowY))return false;
          }
          return true;
        };
        if(!safe(hit)){state.valid=false;return state;}
        const onWheel=event=>{
          state.count++;
          if(!event.isTrusted||event.deltaMode!==0||event.deltaX!==0||event.deltaY!==p.delta||event.ctrlKey||
            event.target!==hit||event.clientX!==p.x||event.clientY!==p.y||
            document.elementFromPoint(event.clientX,event.clientY)!==hit||!safe(hit))state.valid=false;
        };
        main.addEventListener("wheel",onWheel,true);
        state.cleanup=()=>main.removeEventListener("wheel",onWheel,true);
        return state;
      },{...point,delta,owner,card});
      try{
        if(!await witness.evaluate(s=>s.valid&&s.count===0))throw new LibraryRefusal("first-scroll-point");
        mark("first-card-wheel");await page.mouse.wheel(0,delta);
        mark("first-card-scroll-settled");
        await page.waitForFunction(({main,card,top})=>main.isConnected&&card.isConnected&&card.closest("main")===main&&main.scrollTop===top,{main,card,top:before.top+delta},{timeout:5000});
        wheelEvents=await witness.evaluate(s=>s.valid?s.count:-1);
        if(wheelEvents!==1)throw new LibraryRefusal("first-scroll-wheel");
      }finally{await witness.evaluate(s=>s.cleanup());await witness.dispose();}
    }
    mark("first-card-scroll-readback");
    const after=await firstCardSample(main,card,owner);
    if(!after||!same(after.port,before.port)||after.max!==before.max||after.top!==before.top+delta||
      !same(after.card,{...before.card,y:before.card.y-delta})||firstCardDelta(after)!==0)throw new LibraryRefusal("first-scroll-changed");
    await main.dispose();await owner.dispose();
    return {card,receipt:{before,after,delta,wheelEvents,samePhysicalOwner:true,samePhysicalCard:true}};
  }catch(error){await main.dispose();await owner.dispose();await card.dispose();throw error;}
}
async function one(browser, origin, size, theme, sha256) {
  const context=await browser.newContext({viewport:size,colorScheme:theme,deviceScaleFactor:1,serviceWorkers:"block",acceptDownloads:false});
  let violation=false;
  const shots=[],actions=[];
  let phase="welcome",operation="admission";
  try {
    await context.route("**/*",async r=>{if(new URL(r.request().url()).origin===origin) await r.continue();else{violation=true;await r.abort();}});
    await context.routeWebSocket("**/*",s=>{violation=true;s.close();});
    const page=await context.newPage();
    page.on("popup",()=>{violation=true;});
    page.on("download",()=>{violation=true;});
    const shot=async(name)=>{
      phase=name;operation="shot-"+name+"-theme";
      need(await page.evaluate(t=>document.documentElement.dataset.theme===t,theme));
      operation="shot-"+name+"-image";const png=await page.screenshot({animations:"disabled",caret:"hide"});
      operation="shot-"+name+"-decode";
      need(png.length<=8*1024*1024);
      const decoded=PNG.sync.read(png,{checkCRC:true});
      need(decoded.width===size.width&&decoded.height===size.height);
      shots.push({name,png,pixels:sha256(decoded.data)});
    };
    const action=async(id, locator, card=false,retained=null)=>{
      operation=id+"-target";const p=await click(locator,card,()=>{operation=id+"-click";},retained); actions.push({id,...p.proof});return p.handle;
    };
    const probe=async(id,locator,disabled=false,card=false,retained=null)=>{
      operation=id+"-probe";const p=await target(locator,disabled,card,retained);actions.push({id,...p.proof});await p.handle.dispose();
    };
    const dialog=label=>page.getByRole("dialog",{name:label,exact:true});
    const library=page.getByTestId("library-view");
    const form=dialog("New book");
    const create=form.getByRole("button",{name:"Create book",exact:true});
    const name=form.getByLabel("Title",{exact:true});
    const about=form.getByRole("textbox",{name:"What is it about? Optional",exact:true});
    const wait=async loc=>{await loc.waitFor({state:"visible",timeout:10000});need(await loc.count()===1);};
    const fill=async(t,d)=>{
      need(await name.inputValue()==="" && await about.inputValue()==="" && await create.isDisabled());
      await name.fill(t);await about.fill(d);need(await create.isEnabled());
    };
    operation="welcome-goto";await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    operation="welcome-visible";await wait(page.getByTestId("web-welcome"));
    operation="welcome-theme";await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme,{timeout:10000});
    await shot("welcome");
    await action("browser-storage",page.getByTestId("use-browser-storage"));
    operation="empty-library-visible";await wait(library);operation="empty-library-readback";need((await readBooks(page)).length===0);
    await shot("empty-library");
    const headerOpen=library.locator("header").getByRole("button",{name:"New book",exact:true});
    const emptyOpen=library.getByTestId("library-empty").getByRole("button",{name:"New book",exact:true});
    const header=await action("header-new",headerOpen);
    operation="empty-form-visible";await wait(form);await probe("disabled-create",create,true);
    await shot("empty-form");
    operation="first-fill-cancel";await fill(title,description);await shot("filled-form");
    await action("cancel-create",form.getByRole("button",{name:"Cancel",exact:true}));
    operation="cancel-form-close";await form.waitFor({state:"detached",timeout:5000});operation="cancel-focus-return";await focused(page,header);
    operation="cancel-readback";need((await readBooks(page)).length===0);
    // The empty CTA is inside the same real scrollable Library as cards.
    // Preserve the original empty-library screenshot, then deliberately reveal
    // only the exact current native target if it fits the actual scrollport.
    const emptyRevealed=await revealLibraryTarget(page,library,emptyOpen,label=>{operation=label.replace("first-card","empty-new");});
    try{await action("empty-new",emptyOpen,false,emptyRevealed.card);}finally{await emptyRevealed.card.dispose();}
    operation="first-form-visible";await wait(form);operation="first-fill";await fill(title,description);
    await action("create-first",create);
    operation="first-form-close";await form.waitFor({state:"detached",timeout:10000});
    operation="first-workspace";await wait(page.getByTestId("workspace-view"));operation="first-heading";await wait(page.getByRole("heading",{name:title,exact:true}));
    operation="first-readback";const first=(await readBooks(page))[0];
    need(first&&first.title===title&&first.description===description&&first.chapters===0&&(await readBooks(page)).length===1);
    await shot("created");
    operation="first-cold-reload";await page.reload();operation="first-cold-library";await wait(library);operation="first-cold-readback";need(same(await readBooks(page),[first]));
    await action("create-second-open",headerOpen);operation="second-form";await wait(form);operation="second-fill";await fill(otherTitle,otherDescription);
    await action("create-second",create);operation="second-form-close";await form.waitFor({state:"detached",timeout:10000});
    operation="second-heading";await wait(page.getByRole("heading",{name:otherTitle,exact:true}));
    operation="second-readback";const baseline=await readBooks(page);
    need(baseline.length===2&&baseline.some(x=>same(x,first))&&baseline.some(x=>x.id!==first.id&&x.title===otherTitle&&x.description===otherDescription&&x.chapters===0));
    operation="second-cold-reload";await page.reload();operation="second-cold-library";await wait(library);operation="second-cold-readback";need(same(await readBooks(page),baseline));
    const card=library.getByTestId("book-card").filter({has:page.getByRole("heading",{name:title,exact:true})});
    const manage=library.getByRole("button",{name:"Manage "+title,exact:true});
    operation="first-card-visible";await wait(card);
    const revealed=await revealLibraryTarget(page,library,card,label=>{operation=label;});
    try{await probe("first-card",card,false,true,revealed.card);}finally{await revealed.card.dispose();}
    await probe("first-manage",manage);
    const otherCard=library.getByTestId("book-card").filter({has:page.getByRole("heading",{name:otherTitle,exact:true})});
    const otherManage=library.getByRole("button",{name:"Manage "+otherTitle,exact:true});
    operation="second-card-scroll";await otherCard.scrollIntoViewIfNeeded();await probe("second-card",otherCard,false,true);await probe("second-manage",otherManage);
    operation="first-card-restore-scroll";await card.scrollIntoViewIfNeeded();await probe("first-card-restored",card,false,true);await probe("first-manage-restored",manage);
    await shot("populated");
    const opener=await action("manage",manage);
    operation="manage-visible";const m=dialog("Manage book");await wait(m);
    operation="manage-fields";need(await m.getByTestId("book-title").inputValue()===title&&await m.getByTestId("book-description").inputValue()===description);
    await shot("manage");
    const del=m.getByTestId("delete-book");
    operation="delete-scroll";await del.scrollIntoViewIfNeeded();await action("delete-intent",del);
    const keep=m.getByRole("button",{name:"Keep it",exact:true}),confirm=m.getByTestId("confirm-delete-book");
    operation="keep-visible";await wait(keep);operation="keep-scroll";await keep.scrollIntoViewIfNeeded();await probe("confirm-not-clicked",confirm);
    operation="keep-target";const k=await target(keep);operation="keep-focus";await focused(page,k.handle);await k.handle.dispose();await probe("keep-focused",keep);
    await shot("confirmation");
    await action("keep",keep);operation="delete-restored-visible";await wait(del);
    operation="delete-restored-target";const d=await target(del);operation="delete-restored-focus";await focused(page,d.handle);await d.handle.dispose();await probe("delete-restored-focus",del);
    operation="keep-readback";need(await confirm.count()===0&&same(await readBooks(page),baseline));
    await shot("kept");
    const close=m.getByRole("button",{name:"Close",exact:true});
    await action("close-manage",close);operation="manage-close";await m.waitFor({state:"detached",timeout:5000});
    operation="manage-focus-return";await focused(page,opener);await probe("manage-restored-focus",manage);operation="manage-readback";need(same(await readBooks(page),baseline));
    await shot("closed");
    operation="final-cold-reload";await page.reload();operation="final-cold-library";await wait(library);operation="final-cold-readback";need(same(await readBooks(page),baseline));
    operation="final-custody";need(!violation&&same(shots.map(x=>x.name),phases));
    return {shots,actions,emptyNewScroll:emptyRevealed.receipt,firstCardScroll:revealed.receipt,cold:true,actualCreate:true,cancelUnchanged:true,deleteCanceled:true,openerReturned:true};
  } catch(error) {
    const ids=["browser-storage","header-new","disabled-create","cancel-create","empty-new","create-first","create-second-open","create-second","first-card","first-manage","second-card","second-manage","first-card-restored","first-manage-restored","manage","delete-intent","confirm-not-clicked","keep-focused","keep","delete-restored-focus","close-manage","manage-restored-focus"];
    const finite=new Set(["admission","welcome-goto","welcome-visible","welcome-theme","empty-library-visible","empty-library-readback","empty-form-visible","first-fill-cancel","cancel-form-close","cancel-focus-return","cancel-readback","first-form-visible","first-fill","first-form-close","first-workspace","first-heading","first-readback","manage-visible","manage-fields","delete-scroll","keep-visible","keep-scroll","keep-target","keep-focus","delete-restored-visible","delete-restored-target","delete-restored-focus","keep-readback","manage-close","manage-focus-return","manage-readback","final-cold-reload","final-cold-library","final-cold-readback","final-custody","first-cold-reload","first-cold-library","first-cold-readback","second-form","second-fill","second-form-close","second-heading","second-readback","second-cold-reload","second-cold-library","second-cold-readback","empty-new-scroll-admission","empty-new-wheel-target","empty-new-wheel","empty-new-scroll-settled","empty-new-scroll-readback","first-card-visible","first-card-scroll-admission","first-card-wheel-target","first-card-wheel","first-card-scroll-settled","first-card-scroll-readback","second-card-scroll","first-card-restore-scroll",...phases.flatMap(p=>["theme","image","decode"].map(k=>"shot-"+p+"-"+k)),...ids.flatMap(id=>["target","click","probe"].map(k=>id+"-"+k))]);
    const reason=error instanceof LibraryRefusal&&(targetReasons.has(error.message)||error.message==="check")?error.message:
      error instanceof Error&&error.name==="TimeoutError"?"timeout":error instanceof TypeError?"type-error":error instanceof RangeError?"range-error":error instanceof Error?"error":"unknown";
    console.error("[library-first-run] refused "+theme+" "+size.width+"x"+size.height+" "+phase+" operation="+(finite.has(operation)?operation:"unknown")+" reason="+reason);
    throw new Error("library-cell-refused");
  }
  finally { await context.close(); }
}
export async function captureLibraryFirstRun({root,chromium,captureBuild,serveCapture,readCaptureFile,git,sha256}) {
  const commit=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  need(/^[0-9a-f]{40}$/.test(commit)&&(!process.env.GITHUB_SHA||commit===process.env.GITHUB_SHA)&&git("status","--porcelain","--untracked-files=no")==="");
  const pins=paths.map(path=>({path,sha:git("rev-parse","HEAD:"+path)}));
  for(const p of pins)need(git("hash-object",p.path)===p.sha);
  const build=await captureBuild(),server=serveCapture(build.assets);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  let browser;const results=[];let total=0,version;
  try {
    browser=await chromium.launch({args:["--disable-background-networking"]});version=browser.version();
    for(const theme of themes)for(const size of sizes){
      const result=await one(browser,"http://127.0.0.1:"+server.address().port,size,theme,sha256);
      for(const shot of result.shots){total+=shot.png.length;need(total<=256*1024*1024);}
      results.push({theme,size,...result});
    }
  } finally {try{await browser?.close();}finally{await new Promise(resolve=>server.close(resolve));}}
  need((await captureBuild()).digest===build.digest&&git("rev-parse","HEAD")===commit&&git("rev-parse","HEAD^{tree}")===tree&&git("status","--porcelain","--untracked-files=no")==="");
  for(const size of sizes){
    const a=results.find(x=>x.theme==="light"&&same(x.size,size)),b=results.find(x=>x.theme==="dark"&&same(x.size,size));
    need(a.shots[0].pixels!==b.shots[0].pixels);
  }
  // Only after every cell and custody check succeeds, materialize the finite set.
  const out=join(root,"jmc242-library-first-run-output");
  await mkdir(out,{mode:0o700});need(await realpath(out)===out);
  const captures=[],cells=[];
  for(const {theme,size,shots,...proof} of results){
    const cell=theme+"-"+size.width+"x"+size.height;
    cells.push({cell,theme,size,...proof});
    for(const shot of shots){
      const name=cell+"-"+shot.name+".png",file=join(out,name);
      await writeFile(file,shot.png,{mode:0o600,flag:"wx"});
      const info=await lstat(file,{bigint:true});need(sha256(await readCaptureFile(file,info,shot.png.length))===sha256(shot.png));
      captures.push({name,cell,phase:shot.name,bytes:shot.png.length,sha256:sha256(shot.png),rgbaSha256:shot.pixels});
    }
  }
  await writeFile(join(out,"receipt.json"),JSON.stringify({commit,tree,pins,lockSha256:sha256(await readFile(join(root,"bun.lock"))),buildDigest:build.digest,version,cells,captures,scope:"synthetic web Chromium; native folder, actual delete, provider, physical device, touch, keyboard, contrast and focus-ring pixel qualification NOT_RUN"},null,2)+"\n",{mode:0o600,flag:"wx"});
  need((await readdir(out)).length===61);
}
