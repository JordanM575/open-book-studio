/** Actual Chromium DOM regression for the header checker, not app or provider QA. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { measureJmc251Header } from "./jmc251-header-geometry.mjs";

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
  await context.close();
} finally { await browser.close(); }
console.log("Header geometry regression: 3/3 passed (synthetic actual DOM only).");
