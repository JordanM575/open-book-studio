/** Actual Chromium DOM regression for the header checker, not app or provider QA. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { measureJmc251Header, measureJmc264ShortReadingHeader } from "./jmc251-header-geometry.mjs";

const commit="a".repeat(40),fixtureDigest="b".repeat(64);
const expected={width:1440,height:900,theme:"light",state:"idle",replace:"absent",
  micLabel:"Start dictation",chapterLabel:"Chapter 1",wordLabel:"292 words",lineLabel:"24 lines",
  title:"The Ferry",firstLine:"The ferry crossed.",secondLine:"The lantern burned.",
  notice:null,status:null,receipt:null,layout:"candidate",frame:"top",requireTop:true,scrollFrom:null,commit,fixtureDigest};
const html=`<!doctype html><html data-theme="light"><head><style>
  * { box-sizing:border-box; } body { margin:0; font:16px Arial,sans-serif; }
  #root { width:1440px;height:900px;padding:0; }
  [data-testid="workspace-view"] { position:relative;width:100%;height:100%; }
  header { position:relative;width:1440px;height:64px; }
  header button { margin:0; border:0; width:44px;height:44px; }
  #back { position:absolute;left:20px;top:10px; }
  #heading-wrap { position:absolute;left:72px;top:10.375px;width:308.453125px;height:21.25px; }
  h1 { margin:0;width:100%;height:21.25px;font:16px/21.25px Arial,sans-serif;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  #rail { position:absolute;display:flex;align-items:center;gap:4px;left:579.203125px;top:6px;width:100px;height:52px; }
  #target { display:flex;width:44px;height:44px; }
  #slot { display:block;width:52px;height:52px; }
  #save { position:absolute;display:flex;align-items:center;left:690px;top:10px;width:80px;height:44px; }
  main { position:absolute;top:64px;left:0;width:1440px;height:836px; }
  section.thin-scroll { position:absolute;left:200px;top:0;width:1000px;height:800px;overflow:auto; }
  .manuscript-page { position:relative;width:760px;height:600px;padding:16px; }
  .manuscript-meta { display:flex;width:100%;height:24px;align-items:center; }
  [data-testid="manuscript-chapter-counts"] { display:flex;gap:8px;align-items:center; }
  .chapter-title { width:100%;height:44px; }
  .cm-scroller { width:100%;height:400px;overflow:auto; }
  .cm-line { line-height:24px; }
  #glyph-cover { position:absolute;z-index:10;background:white;pointer-events:auto; }
</style></head><body><div id="root"><div data-testid="workspace-view">
  <header data-testid="workspace-header"><button id="back" aria-label="Back to library">Back</button>
    <div id="heading-wrap"><h1>Synthetic title that can be truncated safely at the native border</h1></div>
    <span id="rail" data-testid="workspace-voice-rail">
      <span id="target" data-testid="workspace-dictation-target"><button aria-label="Start dictation" aria-pressed="false">Mic</button></span>
      <span id="slot" data-testid="workspace-ambient-avatar-slot" aria-hidden="true"></span>
    </span>
    <span id="save" data-testid="save-status" role="status" aria-label="Saved"><span>Saved</span></span>
  </header>
  <main class="workspace-main"><section class="thin-scroll"><div class="manuscript-page">
    <div class="manuscript-meta"><span data-testid="manuscript-chapter-counts"><span>Chapter 1</span><span>292 words</span><span data-testid="manuscript-line-count">24 lines</span></span></div>
    <input class="chapter-title" aria-label="Chapter title" value="The Ferry">
    <div class="cm-scroller"><div data-testid="manuscript-text"><div class="cm-line">The ferry crossed.</div><div class="cm-line">The lantern burned.</div></div></div>
  </div></section></main>
</div></div></body></html>`;

const browser=await chromium.launch({headless:true});
try {
  const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1});
  await context.route("**/*",route=>route.abort());
  const page=await context.newPage();
  await page.setContent(html);
  // The geometry helper requires this explicit synthetic build identity; no real app,
  // credentials, providers or external connection are present in this DOM regression.
  await page.evaluate(sha=>{window.studio={platform:"web",app:{info:async()=>({ok:true,data:{target:"web",platform:"web",commit:sha}})}};},commit);
  const actual=await page.evaluate(()=>{
    const h=document.querySelector("h1"),r=h.getBoundingClientRect();
    return {width:r.width,height:r.height,clientWidth:h.clientWidth,clientHeight:h.clientHeight,overflow:getComputedStyle(h).overflowX};
  });
  assert.equal(actual.overflow,"hidden");
  assert.ok(actual.width>actual.clientWidth||actual.height>actual.clientHeight,"actual fractional border must exceed its own integer client clip");
  const positive=await measureJmc251Header(page,expected);
  assert.equal(positive.voiceRail?.valid,true);
  assert.equal(positive.voiceRail?.failure,null);
  assert.equal(positive.micReachable,true);
  assert.deepEqual(positive.firstTwoReadable,[true,true]);
  assert.ok(!positive.reasons.includes("workspace-voice-rail-unqualified"));

  await page.evaluate(()=>{
    const parent=document.getElementById("heading-wrap");
    parent.style.overflow="hidden";
    parent.style.height="8px";
  });
  const clipped=await measureJmc251Header(page,expected);
  assert.equal(clipped.voiceRail?.valid,false);
  assert.equal(clipped.voiceRail?.failure,"heading-border");
  assert.ok(clipped.reasons.includes("workspace-voice-rail-unqualified"));
  await page.evaluate(()=>{
    const parent=document.getElementById("heading-wrap");
    parent.style.removeProperty("overflow");
    parent.style.removeProperty("height");
    const h=document.querySelector("h1"),range=document.createRange();
    range.setStart(h.firstChild,0);range.setEnd(h.firstChild,1);
    const box=range.getBoundingClientRect(),cover=document.createElement("span");
    cover.id="glyph-cover";
    cover.style.left=box.x+"px";cover.style.top=box.y+"px";
    cover.style.width=box.width+"px";cover.style.height=box.height+"px";
    document.querySelector("header").append(cover);
  });
  const covered=await measureJmc251Header(page,expected);
  assert.equal(covered.voiceRail?.valid,false);
  assert.equal(covered.voiceRail?.failure,"heading-glyph");
  assert.ok(covered.reasons.includes("workspace-voice-rail-unqualified"));
  // A second real DOM models only the admitted short-landscape count route.
  // Keep the same actual title and mic controls; the count moves to a single
  // native P and the empty metadata line independently collapses.
  await page.setViewportSize({width:568,height:320});
  await page.setContent(html);
  await page.evaluate(sha=>{
    window.studio={platform:"web",app:{info:async()=>({ok:true,data:{target:"web",platform:"web",commit:sha}})}};
    const set=(selector,style)=>Object.assign(document.querySelector(selector).style,style);
    set("#root",{width:"568px",height:"320px"});
    set("header",{width:"568px",height:"56px"});
    set("#back",{left:"12px",top:"6px"});
    set("#heading-wrap",{left:"64px",top:"6.375px",width:"276px",height:"40px"});
    set("#rail",{left:"404px",top:"2px"});
    set("#save",{left:"512px",top:"17px",width:"48px",height:"22px"});
    set("main",{width:"568px",height:"264px",top:"56px"});
    set("section.thin-scroll",{left:"12px",width:"544px",height:"264px"});
    set(".manuscript-page",{width:"544px",height:"600px"});
    const group=document.createElement("section");group.dataset.testid="workspace-chapter-summary";
    group.setAttribute("aria-label","Saved book total: 1 chapter · 292 words");
    const counts=document.createElement("p");counts.dataset.testid="workspace-chapter-counts-target";
    Object.assign(counts.style,{margin:"0",height:"14px",lineHeight:"14px",fontSize:"11px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"});
    counts.append("Chapter 1 · 292 words");group.append(counts);document.querySelector("#heading-wrap").append(group);
    const menu=document.createElement("button");menu.dataset.testid="mobile-workspace-menu";menu.setAttribute("aria-label","Open workspace menu");
    Object.assign(menu.style,{position:"absolute",left:"352px",top:"6px"});document.querySelector("header").append(menu);
    const meta=document.querySelector(".manuscript-meta"),line=meta.querySelector('[data-testid="manuscript-line-count"]');
    meta.replaceChildren(line);meta.classList.add("manuscript-meta--counts-portaled");
    const controls=document.createElement("span"),voice=document.createElement("span"),permission=document.createElement("span");
    controls.className="ml-auto inline-flex max-w-full flex-wrap items-center gap-2";
    voice.className="inline-flex min-w-0 items-center gap-2";
    permission.id="permission-regression";permission.className="sr-only";permission.setAttribute("role","status");permission.setAttribute("aria-live","polite");
    Object.assign(permission.style,{position:"absolute",width:"1px",height:"1px",overflow:"hidden",clipPath:"inset(50%)",whiteSpace:"nowrap"});
    voice.append(permission);controls.append(voice);meta.append(controls);
    Object.assign(meta.style,{height:"0",minHeight:"0",margin:"0"});
    Object.assign(line.style,{position:"absolute",width:"1px",height:"1px",overflow:"hidden",clipPath:"inset(50%)",whiteSpace:"nowrap"});
  },commit);
  const shortExpected={...expected,width:568,height:320};
  const short=await measureJmc251Header(page,shortExpected);
  assert.deepEqual(short.reasons,[]);
  assert.deepEqual(short.countPlacement,{location:"header",aggregateExact:true,inlineRequired:false,inlinePresent:false,zeroRow:true});
  assert.equal(short.lineCountVisuallyHidden,true);
  assert.deepEqual(short.firstTwoReadable,[true,true]);
  const permissionRect=await page.locator("#permission-regression").evaluate(el=>{const r=el.getBoundingClientRect();return [r.width,r.height];});
  assert.deepEqual(permissionRect,[1,1]);
  await page.locator("#permission-regression").evaluate(el=>{el.textContent="Unexpected permission status";});
  const nonemptyPermission=await measureJmc251Header(page,shortExpected);
  assert.ok(nonemptyPermission.reasons.includes("short-chapter-count-row"));
  await page.locator("#permission-regression").evaluate(el=>{el.textContent="";el.style.clip="auto";el.style.clipPath="none";});
  const uncertainPermission=await measureJmc251Header(page,shortExpected);
  assert.ok(uncertainPermission.reasons.includes("short-chapter-count-row"));
  await page.locator("#permission-regression").evaluate(el=>{el.style.clipPath="inset(50%)";el.tabIndex=0;});
  const interactivePermission=await measureJmc251Header(page,shortExpected);
  assert.ok(interactivePermission.reasons.includes("short-chapter-count-row"));
  await page.locator("#permission-regression").evaluate(el=>el.removeAttribute("tabindex"));
  const restoredPermission=await measureJmc251Header(page,shortExpected);
  assert.deepEqual(restoredPermission.reasons,[]);
  await page.evaluate(()=>{
    const duplicate=document.createElement("span");duplicate.dataset.testid="manuscript-chapter-counts";
    duplicate.textContent="Chapter 1 · 292 words";document.querySelector(".manuscript-meta").append(duplicate);
  });
  const duplicate=await measureJmc251Header(page,shortExpected);
  assert.ok(duplicate.reasons.includes("exact-chapter-count-owner"));
  await page.evaluate(()=>{
    document.querySelector('[data-testid="manuscript-chapter-counts"]').remove();
    document.querySelector('[data-testid="workspace-chapter-counts-target"]').style.width="24px";
  });
  const clippedCount=await measureJmc251Header(page,shortExpected);
  assert.ok(clippedCount.reasons.includes("chapter-or-word-label-not-fully-visible"));
  await page.evaluate(()=>{
    document.querySelector('[data-testid="workspace-chapter-counts-target"]').style.removeProperty("width");
    const replace=document.createElement("button");replace.className="manuscript-replace-control";replace.dataset.testid="replace-selection";
    replace.textContent="Replace";replace.setAttribute("aria-pressed","false");document.querySelector(".manuscript-meta").append(replace);
  });
  const collapsedControl=await measureJmc251Header(page,{...shortExpected,state:"selected",replace:"selection"});
  assert.ok(collapsedControl.reasons.includes("short-chapter-count-row"));
  assert.ok(collapsedControl.reasons.includes("contextual-replace-state"));
  await page.evaluate(()=>{
    document.querySelector('[data-testid="replace-selection"]').remove();
    const mic=document.querySelector('#target button');
    const hint=document.createElement("span");hint.id="replacement-hint";hint.className="sr-only";
    Object.assign(hint.style,{position:"absolute",width:"1px",height:"1px",overflow:"hidden",clipPath:"inset(50%)"});
    hint.textContent="Hold the microphone or open its context menu for selection options.";
    document.querySelector(".manuscript-meta").append(hint);mic.setAttribute("aria-describedby",hint.id);
  });
  const selectedNoRow=await measureJmc251Header(page,{...shortExpected,state:"selected",replace:"selection"});
  assert.deepEqual(selectedNoRow.replacement,{noPill:true,menuClosed:true,armed:false,hint:true,focusedMic:null});
  assert.equal(selectedNoRow.countPlacement.zeroRow,true);
  assert.ok(!selectedNoRow.reasons.includes("contextual-replace-state"));
  await page.evaluate(()=>{
    const mic=document.querySelector('#target button'),hint=document.getElementById("replacement-hint");
    mic.setAttribute("data-dictation-replace-armed","true");
    hint.textContent="Next dictation is set to replace the selected words. Hold or open the context menu to cancel.";
  });
  const armedNoRow=await measureJmc251Header(page,{...shortExpected,state:"armed",replace:"armed"});
  assert.deepEqual(armedNoRow.replacement,{noPill:true,menuClosed:true,armed:true,hint:true,focusedMic:null});
  assert.equal(armedNoRow.countPlacement.zeroRow,true);
  await page.evaluate(()=>{document.getElementById("replacement-hint").style.clipPath="none";});
  assert.ok((await measureJmc251Header(page,{...shortExpected,state:"armed",replace:"armed"})).reasons.includes("contextual-replace-state"));
  await page.evaluate(()=>{
    const mic=document.querySelector('#target button');
    mic.removeAttribute("data-dictation-replace-armed");mic.removeAttribute("aria-describedby");
    document.getElementById("replacement-hint").remove();mic.focus();
  });
  const focused=await measureJmc251Header(page,{...shortExpected,state:"focused-collapsed",replace:"focused-mic"});
  assert.deepEqual(focused.replacement,{noPill:true,menuClosed:true,armed:false,hint:true,focusedMic:true});
  // Separate ultrashort actual-DOM checker regression; no product or route qualification.
  await page.setViewportSize({width:568,height:260});
  await page.evaluate(()=>{
    const set=(selector,style)=>Object.assign(document.querySelector(selector).style,style);
    set("#root",{height:"260px"});set("main",{height:"141px"});set("section.thin-scroll",{height:"141px"});
    document.querySelector('[data-testid="mobile-workspace-menu"]').remove();
    const group=document.querySelector('[data-testid="workspace-chapter-summary"]');group.classList.add("workspace-ultrashort-counts-probe");
    const fallback=document.createElement("p");fallback.dataset.testid="workspace-chapter-summary-fallback";fallback.textContent="1 chapter · 292 words";
    Object.assign(fallback.style,{margin:"0",height:"14px",lineHeight:"14px",fontSize:"11px",display:"none"});group.append(fallback);
    const meta=document.querySelector(".manuscript-meta");meta.dataset.ultrashortCountFit="qualified";
    const nav=document.createElement("nav");nav.className="workspace-mobile-actions";nav.setAttribute("aria-label","Workspace actions");
    Object.assign(nav.style,{position:"absolute",top:"197px",width:"568px",height:"63px",display:"flex"});
    for(const label of ["Chapters","Search","Agent","More"]){const button=document.createElement("button");button.textContent=label;button.style.flex="1";nav.append(button);}
    document.querySelector('[data-testid="workspace-view"]').append(nav);
  });
  const ultraExpected={...expected,width:568,height:260};
  await assert.rejects(()=>measureJmc251Header(page,ultraExpected),/invalid JMC251 capture case/);
  const ultra=await measureJmc264ShortReadingHeader(page,ultraExpected);
  assert.deepEqual(ultra.reasons,[]);
  assert.equal(ultra.ordinaryCount.fit,"qualified");assert.equal(ultra.ordinaryCount.portalOwner,true);
  assert.equal(ultra.countPlacement.zeroRow,true);
  await page.locator('[data-testid="workspace-chapter-summary-fallback"]').evaluate(el=>{el.style.display="block";});
  assert.ok((await measureJmc264ShortReadingHeader(page,ultraExpected)).reasons.includes("ultrashort-count-fit-unqualified"));
  await page.evaluate(()=>{
    const count=document.querySelector('[data-testid="workspace-chapter-counts-target"]');count.textContent="";count.style.display="none";
    const meta=document.querySelector(".manuscript-meta"),line=meta.querySelector('[data-testid="manuscript-line-count"]');
    meta.classList.remove("manuscript-meta--counts-portaled");meta.dataset.ultrashortCountFit="refused";meta.style.height="24px";
    const inline=document.createElement("span");inline.dataset.testid="manuscript-chapter-counts";Object.assign(inline.style,{display:"flex",gap:"8px"});
    for(const label of ["Chapter 1","292 words"]){const span=document.createElement("span");span.textContent=label;inline.append(span);}
    inline.append(line);meta.prepend(inline);
  });
  const refused=await measureJmc264ShortReadingHeader(page,ultraExpected);
  assert.deepEqual(refused.reasons,[]);assert.equal(refused.ordinaryCount.fit,"refused");
  assert.equal(refused.ordinaryCount.inlineCount,true);assert.ok(refused.ordinaryCount.fallbackRects.length>0);
  await page.locator('[data-testid="workspace-chapter-summary-fallback"]').evaluate(el=>{el.style.width="24px";el.style.overflow="hidden";});
  assert.ok((await measureJmc264ShortReadingHeader(page,ultraExpected)).reasons.includes("ultrashort-count-fit-unqualified"));
  await context.close();
} finally { await browser.close(); }
console.log("Header geometry regression: original 11 plus ultrashort shape/clip cases passed (synthetic actual DOM only).");
