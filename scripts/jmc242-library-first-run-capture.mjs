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
const need = (value) => { if (!value) throw new Error("refused"); };

async function target(locator, disabled = false, card = false) {
  need(await locator.count() === 1);
  const handle = await locator.elementHandle();
  need(handle);
  const proof = await handle.evaluate((node, {disabled,card}) => {
    if (!(node instanceof HTMLButtonElement) || !node.isConnected || node.disabled !== disabled || node.closest('[inert],[aria-hidden="true"]')) return null;
    const r = node.getBoundingClientRect(), v = node.ownerDocument.defaultView;
    const b = {x:r.x,y:r.y,width:r.width,height:r.height};
    if (!v || r.width < 44 || r.height < 44 || r.left < 0 || r.top < 0 || r.right > v.innerWidth || r.bottom > v.innerHeight) return null;
    for (let a = node; a; a = a.parentElement) {
      const css = v.getComputedStyle(a);
      if (css.display === "none" || css.visibility !== "visible" || Number(css.opacity) !== (a === node && disabled ? 0.4 : 1) ||
          css.transform !== "none" || css.translate !== "none" || css.rotate !== "none" || css.scale !== "none" || css.clipPath !== "none" || css.maskImage !== "none") return null;
      if (a === node) continue;
      const ar = a.getBoundingClientRect();
      for (const [axis, low, high, start, extent] of [[css.overflowX,r.left,r.right,ar.left+a.clientLeft,a.clientWidth],[css.overflowY,r.top,r.bottom,ar.top+a.clientTop,a.clientHeight]]) {
        if (!["visible","hidden","clip","auto","scroll"].includes(axis)) return null;
        if (axis !== "visible" && (low < start || high > start + extent)) return null;
      }
    }
    // Interior quarter points avoid rejecting legitimate rounded native corners.
    // Cards have a distinct sibling Manage overlay; keep its protected lane separate.
    const points = card ? [[.25,.25],[.5,.5],[.25,.75],[.75,.75],[.2,.5]] :
      [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.25],[.25,.75],[.75,.75]];
    const css = v.getComputedStyle(node);
    const hits = points.map(([x,y]) => node.contains(node.ownerDocument.elementFromPoint(r.left+r.width*x,r.top+r.height*y)));
    if (disabled ? (css.pointerEvents !== "none" || hits.some(Boolean)) : (css.pointerEvents !== "auto" || !hits.every(Boolean))) return null;
    return { ...b, disabled, hit: hits.every(Boolean), opacity:Number(css.opacity), pointerEvents:css.pointerEvents, clip:true, native:true, focus:node.ownerDocument.activeElement===node,
      visibleFocus:node.matches(":focus-visible"), cue:css.backgroundImage!=="none", outline:css.outlineStyle!=="none" && css.outlineWidth!=="0px" };
  }, {disabled,card});
  if (!proof) { await handle.dispose(); throw new Error("refused"); }
  return {handle,proof};
}
async function click(locator, card = false) {
  const p = await target(locator,false,card);
  // Reuse the exact validated physical handle; not a new locator resolution.
  await p.handle.click({timeout:5000});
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
async function one(browser, origin, size, theme, sha256) {
  const context=await browser.newContext({viewport:size,colorScheme:theme,deviceScaleFactor:1,serviceWorkers:"block",acceptDownloads:false});
  let violation=false;
  const shots=[],actions=[];
  let phase="welcome";
  try {
    await context.route("**/*",async r=>{if(new URL(r.request().url()).origin===origin) await r.continue();else{violation=true;await r.abort();}});
    await context.routeWebSocket("**/*",s=>{violation=true;s.close();});
    const page=await context.newPage();
    page.on("popup",()=>{violation=true;});
    page.on("download",()=>{violation=true;});
    const shot=async(name)=>{
      phase=name;
      need(await page.evaluate(t=>document.documentElement.dataset.theme===t,theme));
      const png=await page.screenshot({animations:"disabled",caret:"hide"});
      need(png.length<=8*1024*1024);
      const decoded=PNG.sync.read(png,{checkCRC:true});
      need(decoded.width===size.width&&decoded.height===size.height);
      shots.push({name,png,pixels:sha256(decoded.data)});
    };
    const action=async(id, locator, card=false)=>{
      const p=await click(locator,card); actions.push({id,...p.proof});return p.handle;
    };
    const probe=async(id,locator,disabled=false,card=false)=>{
      const p=await target(locator,disabled,card);actions.push({id,...p.proof});await p.handle.dispose();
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
    await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await wait(page.getByTestId("web-welcome"));
    await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme,{timeout:10000});
    await shot("welcome");
    await action("browser-storage",page.getByTestId("use-browser-storage"));
    await wait(library);need((await readBooks(page)).length===0);
    await shot("empty-library");
    const headerOpen=library.locator("header").getByRole("button",{name:"New book",exact:true});
    const emptyOpen=library.getByTestId("library-empty").getByRole("button",{name:"New book",exact:true});
    const header=await action("header-new",headerOpen);
    await wait(form);await probe("disabled-create",create,true);
    await shot("empty-form");
    await fill(title,description);await shot("filled-form");
    await action("cancel-create",form.getByRole("button",{name:"Cancel",exact:true}));
    await form.waitFor({state:"detached",timeout:5000});await focused(page,header);
    need((await readBooks(page)).length===0);
    await action("empty-new",emptyOpen);
    await wait(form);await fill(title,description);
    await action("create-first",create);
    await form.waitFor({state:"detached",timeout:10000});
    await wait(page.getByTestId("workspace-view"));await wait(page.getByRole("heading",{name:title,exact:true}));
    const first=(await readBooks(page))[0];
    need(first&&first.title===title&&first.description===description&&first.chapters===0&&(await readBooks(page)).length===1);
    await shot("created");
    await page.reload();await wait(library);need(same(await readBooks(page),[first]));
    await action("create-second-open",headerOpen);await wait(form);await fill(otherTitle,otherDescription);
    await action("create-second",create);await form.waitFor({state:"detached",timeout:10000});
    await wait(page.getByRole("heading",{name:otherTitle,exact:true}));
    const baseline=await readBooks(page);
    need(baseline.length===2&&baseline.some(x=>same(x,first))&&baseline.some(x=>x.id!==first.id&&x.title===otherTitle&&x.description===otherDescription&&x.chapters===0));
    await page.reload();await wait(library);need(same(await readBooks(page),baseline));
    const card=library.getByTestId("book-card").filter({has:page.getByRole("heading",{name:title,exact:true})});
    const manage=library.getByRole("button",{name:"Manage "+title,exact:true});
    await wait(card);await probe("first-card",card,false,true);await probe("first-manage",manage);
    const otherCard=library.getByTestId("book-card").filter({has:page.getByRole("heading",{name:otherTitle,exact:true})});
    const otherManage=library.getByRole("button",{name:"Manage "+otherTitle,exact:true});
    await otherCard.scrollIntoViewIfNeeded();await probe("second-card",otherCard,false,true);await probe("second-manage",otherManage);
    await card.scrollIntoViewIfNeeded();await probe("first-card-restored",card,false,true);await probe("first-manage-restored",manage);
    await shot("populated");
    const opener=await action("manage",manage);
    const m=dialog("Manage book");await wait(m);
    need(await m.getByTestId("book-title").inputValue()===title&&await m.getByTestId("book-description").inputValue()===description);
    await shot("manage");
    const del=m.getByTestId("delete-book");
    await del.scrollIntoViewIfNeeded();await action("delete-intent",del);
    const keep=m.getByRole("button",{name:"Keep it",exact:true}),confirm=m.getByTestId("confirm-delete-book");
    await wait(keep);await keep.scrollIntoViewIfNeeded();await probe("confirm-not-clicked",confirm);
    const k=await target(keep);await focused(page,k.handle);await k.handle.dispose();await probe("keep-focused",keep);
    await shot("confirmation");
    await action("keep",keep);await wait(del);
    const d=await target(del);await focused(page,d.handle);await d.handle.dispose();await probe("delete-restored-focus",del);
    need(await confirm.count()===0&&same(await readBooks(page),baseline));
    await shot("kept");
    const close=m.getByRole("button",{name:"Close",exact:true});
    await action("close-manage",close);await m.waitFor({state:"detached",timeout:5000});
    await focused(page,opener);await probe("manage-restored-focus",manage);need(same(await readBooks(page),baseline));
    await shot("closed");
    await page.reload();await wait(library);need(same(await readBooks(page),baseline));
    need(!violation&&same(shots.map(x=>x.name),phases));
    return {shots,actions,cold:true,actualCreate:true,cancelUnchanged:true,deleteCanceled:true,openerReturned:true};
  } catch { console.error("[library-first-run] refused "+theme+" "+size.width+"x"+size.height+" "+phase); throw new Error("library-cell-refused"); }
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
