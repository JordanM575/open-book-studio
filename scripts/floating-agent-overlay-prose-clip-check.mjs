/** Isolated browser geometry regression only. No app/provider/owner/screenshot authority.
 * Run explicitly after installing the repository's pinned Chromium: node --test scripts/floating-agent-overlay-prose-clip-check.mjs */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { measureFloatingAgentOverlay } from "./floating-agent-overlay-geometry.mjs";

const contract = Object.fromEntries([
  "avatarPortal","bubblePortal","avatarSurface","avatarButton","bubbleSurface","humanMessage",
  "assistantMessage","statusMessage","bubbleClose","bubbleMove","collapseBlocked","legacyFlow",
  "listeningStop","turnStop","readingStop","retryListeningStop","retryTurnStop","menuToggle","readingToggle","composer","send"
].map(role => [role, '[data-regression-role="' + role + '"]']));
const expected = {
  width: 320, height: 568, theme: "light", state: "owner-absent",
  firstLine: "First readable line.", secondLine: "Second readable line.",
  explicitBubbleOpen: false, editorComposing: false, collapseAllowed: false,
  collapseBlockedText: null, proseOverlapReceipt: "none", messages: { human: [], assistant: [], status: [] },
  menuToggleAvailable:false, menuExpanded:false, readingToggleLabel:null,
  composerAvailable: false, sendAvailable: false, eligibleStops: []
};

test("actual outer client clipping excludes only unseen prose; visible blocked prose still fails", async () => {
  const browser = await chromium.launch({ args: ["--disable-background-networking"] });
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 }, deviceScaleFactor: 1,
      serviceWorkers: "block", acceptDownloads: false });
    try {
      await context.route("**/*", route => route.abort());
      const page = await context.newPage();
      await page.setContent(`<!doctype html><html data-theme="light"><head><style>
        html, body { margin:0; width:100%; height:100%; overflow:hidden; }
        #root { width:320px; height:568px; padding:0px; --space-1:4px; }
        [data-testid="workspace-view"] { width:320px; height:568px; }
        [data-testid="workspace-header"] { height:56px; width:320px; }
        .workspace-main { width:320px; height:200px; }
        .workspace-main > section.thin-scroll { box-sizing:content-box; width:280px; height:96px; border:2px solid black; overflow:hidden; }
        .manuscript-page, .manuscript-body, .cm-scroller, .cm-content { width:280px; }
        .cm-scroller { overflow:auto; }
        .manuscript-meta { height:24px; font:16px/24px sans-serif; }
        .sr-only { position:absolute; width:1px; height:1px; margin:-1px; padding:0; overflow:hidden;
          clip:rect(0,0,0,0); white-space:nowrap; border:0; }
        .sr-only-tailwind-4 { position:absolute; width:1px; height:1px; padding:0; margin:-1px;
          overflow:hidden; clip-path:inset(50%); white-space:nowrap; border-width:0; }
        .chapter-title { box-sizing:border-box; display:block; width:280px; height:24px; font:16px sans-serif; }
        .cm-line { height:24px; font:16px/24px sans-serif; white-space:nowrap; }
        #block { position:fixed; z-index:30; background:white; pointer-events:auto; }
      </style></head><body><div id="root"><div data-testid="workspace-view">
        <header data-testid="workspace-header"></header>
        <main class="workspace-main"><section class="thin-scroll">
          <div class="manuscript-page"><div class="manuscript-meta"><span>Chapter 1 · 4 lines</span><span class="sr-only">Accessible unpainted metadata</span><span class="sr-only-tailwind-4">Accessible Tailwind metadata</span></div>
            <input class="chapter-title" aria-label="Chapter title" value="Synthetic chapter">
            <div class="manuscript-body"><div class="cm-scroller"><div class="cm-content" data-testid="manuscript-text">
            <div class="cm-line">First readable line.</div><div class="cm-line">Second readable line.</div>
            <div class="cm-line">Third clipped line.</div><div class="cm-line">Fourth clipped line.</div>
          </div></div></div></div>
        </section></main>
      </div></div></body></html>`);
      const geometry = await page.evaluate(() => {
        const outer = document.querySelector("main.workspace-main > section.thin-scroll");
        const lines = [...document.querySelectorAll(".cm-line")];
        const boxes = lines.map(line => {
          const range = document.createRange(); range.selectNodeContents(line);
          const r = range.getBoundingClientRect();
          return { x:r.x,y:r.y,width:r.width,height:r.height };
        });
        const top = outer.getBoundingClientRect().top + outer.clientTop;
        const bottom = top + outer.clientHeight;
        const third = boxes[2];
        const metadata = document.querySelector(".manuscript-meta span");
        const range = document.createRange(); range.selectNodeContents(metadata);
        const m = range.getBoundingClientRect(), t = document.querySelector(".chapter-title").getBoundingClientRect();
        const simple = r => ({ x:r.x,y:r.y,width:r.width,height:r.height });
        return { boxes, metadata:simple(m), title:simple(t), top, bottom,
          hiddenThirdNotHit: !lines[2].contains(document.elementFromPoint(third.x+third.width/2,third.y+third.height/2)) };
      });
      assert.ok(geometry.boxes[1].y+geometry.boxes[1].height <= geometry.bottom);
      assert.ok(geometry.boxes[2].y >= geometry.bottom);
      assert.equal(geometry.hiddenThirdNotHit,true);
      const clean = await measureFloatingAgentOverlay(page,contract,expected);
      assert.deepEqual(clean.reasons,[]);
      assert.equal(clean.proseFragments,2);
      assert.deepEqual(clean.firstTwoReadable,[true,true]);
      assert.equal(clean.manuscriptChrome.metadataFragments,1);
      assert.deepEqual(clean.manuscriptChrome.titleVisibleRect,geometry.title);
      // The actual pinned Tailwind rule is a zero-area inset. Verify the real
      // Chromium computed form, then refuse partial clipping and focusable content.
      const actualClip = await page.locator(".sr-only-tailwind-4").evaluate(el => getComputedStyle(el).clipPath);
      assert.match(actualClip,/^inset\(50%(?: 50%){0,3}\)$/);
      await page.locator(".sr-only-tailwind-4").evaluate(el => { el.style.clipPath = "inset(25%)"; });
      const partiallyClipped = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(partiallyClipped.reasons.includes("unqualified-metadata-ancestor-clip"));
      await page.locator(".sr-only-tailwind-4").evaluate(el => { el.style.clipPath = ""; el.tabIndex = 0; });
      const focusableClipped = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(focusableClipped.reasons.includes("unqualified-metadata-ancestor-clip"));
      await page.locator(".sr-only-tailwind-4").evaluate(el => { el.removeAttribute("tabindex"); });
      const restoredTailwind = await measureFloatingAgentOverlay(page,contract,expected);
      assert.deepEqual(restoredTailwind.reasons,[]);
      assert.equal(restoredTailwind.manuscriptChrome.metadataFragments,1);

      // A blocker over text which is outside the actual outer scrollport cannot
      // masquerade as a visible prose obstruction.
      const putBlock = async rect => page.evaluate(r => {
        const existing = document.getElementById("block");
        const block = existing ?? document.createElement("div");
        block.id="block"; Object.assign(block.style,{left:r.x+"px",top:r.y+"px",width:r.width+"px",height:r.height+"px"});
        if (!existing) document.body.append(block);
        return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===block;
      },rect);
      assert.equal(await putBlock(geometry.boxes[2]),true);
      const outside = await measureFloatingAgentOverlay(page,contract,expected);
      assert.deepEqual(outside.reasons,[]);
      assert.equal(outside.proseFragments,2);

      // The same physical blocking element over a fully visible line must fail.
      assert.equal(await putBlock(geometry.boxes[1]),true);
      const blocked = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(blocked.reasons.includes("visible-prose-pointer-obstructed"));
      assert.ok(blocked.reasons.includes("first-two-prose-lines-not-fully-readable"));
      assert.equal(blocked.proseFragments,2);
      assert.deepEqual(blocked.firstTwoReadable,[true,false]);

      // The same actual blocker on visible chrome must also fail even while both
      // first prose lines and the overall workspace dimensions are unchanged.
      assert.equal(await putBlock(geometry.metadata),true);
      const metadataBlocked = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(metadataBlocked.reasons.includes("metadata-text-pointer-obstructed"));
      assert.deepEqual(metadataBlocked.firstTwoReadable,[true,true]);
      assert.equal(await putBlock(geometry.title),true);
      const titleBlocked = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(titleBlocked.reasons.includes("manuscript-title-pointer-obstructed"));
      assert.deepEqual(titleBlocked.firstTwoReadable,[true,true]);

      await page.evaluate(() => { document.getElementById("block").remove(); });
      // Initial top writing evidence cannot silently accept absent painted metadata or
      // a title whose full actual field extends outside the scroll client.
      await page.evaluate(() => {
        const meta = document.querySelector(".manuscript-meta");
        Object.assign(meta.style,{position:"relative",top:"-100px"});
      });
      const missingMeta = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(missingMeta.reasons.includes("top-manuscript-metadata-not-visible"));
      assert.equal(missingMeta.manuscriptChrome.metadataFragments,0);
      await page.evaluate(() => {
        const meta = document.querySelector(".manuscript-meta");
        Object.assign(meta.style,{position:"",top:""});
        const title = document.querySelector(".chapter-title");
        Object.assign(title.style,{position:"relative",top:"-36px"});
      });
      const clippedTitle = await measureFloatingAgentOverlay(page,contract,expected);
      assert.ok(clippedTitle.reasons.includes("top-manuscript-title-not-fully-visible"));
      await page.evaluate(() => {
        const title = document.querySelector(".chapter-title");
        Object.assign(title.style,{position:"",top:""});
      });
      const restored = await measureFloatingAgentOverlay(page,contract,expected);
      assert.deepEqual(restored.reasons,[]);
      assert.equal(restored.proseFragments,2);
      assert.deepEqual(restored.firstTwoReadable,[true,true]);

      // Independent real DOM: short-only count relocation preserves all painted
      // title/prose while the actual empty metadata row loses its geometry.
      await page.setViewportSize({width:568,height:320});
      await page.evaluate(()=>{
        const style=(selector,values)=>Object.assign(document.querySelector(selector).style,values);
        style("#root",{width:"568px",height:"320px"});
        style('[data-testid="workspace-view"]',{width:"568px",height:"320px"});
        style('[data-testid="workspace-header"]',{width:"568px",height:"56px",position:"relative"});
        style(".workspace-main",{width:"568px",height:"264px"});
        const header=document.querySelector('[data-testid="workspace-header"]');
        const group=document.createElement("div");group.dataset.testid="workspace-chapter-summary";group.setAttribute("role","group");
        group.setAttribute("aria-label","Saved book total: 1 chapter · 292 words");
        const count=document.createElement("p");count.dataset.testid="workspace-chapter-counts-target";
        Object.assign(count.style,{margin:"0",fontSize:"14px",width:"240px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"});
        count.append("Chapter 1 · 292 words");group.append(count);header.append(group);
        const menu=document.createElement("button");menu.dataset.testid="mobile-workspace-menu";menu.setAttribute("aria-label","Open workspace menu");
        Object.assign(menu.style,{position:"absolute",left:"350px",top:"6px",width:"44px",height:"44px"});header.append(menu);
        const meta=document.querySelector(".manuscript-meta"),line=document.createElement("span");
        line.className="sr-only-tailwind-4";line.dataset.testid="manuscript-line-count";line.textContent="24 lines";
        meta.replaceChildren(line);meta.classList.add("manuscript-meta--counts-portaled");
        const controls=document.createElement("span"),voice=document.createElement("span"),permission=document.createElement("span");
        controls.className="ml-auto inline-flex max-w-full flex-wrap items-center gap-2";
        voice.className="inline-flex min-w-0 items-center gap-2";
        permission.id="permission-regression";permission.className="sr-only";permission.setAttribute("role","status");permission.setAttribute("aria-live","polite");
        Object.assign(permission.style,{position:"absolute",width:"1px",height:"1px",overflow:"hidden",clipPath:"inset(50%)",whiteSpace:"nowrap"});
        voice.append(permission);controls.append(voice);meta.append(controls);
        Object.assign(meta.style,{height:"0",minHeight:"0",margin:"0"});
      });
      const shortExpected={...expected,width:568,height:320};
      const short=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.deepEqual(short.reasons,[]);
      assert.equal(short.manuscriptChrome.metadataFragments,1);
      assert.deepEqual(short.firstTwoReadable,[true,true]);
      const permissionRect=await page.locator("#permission-regression").evaluate(el=>{const r=el.getBoundingClientRect();return [r.width,r.height];});
      assert.deepEqual(permissionRect,[1,1]);
      await page.locator("#permission-regression").evaluate(el=>{el.textContent="Unexpected permission status";});
      const nonemptyPermission=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.ok(nonemptyPermission.reasons.includes("unqualified-short-manuscript-count-row"));
      await page.locator("#permission-regression").evaluate(el=>{el.textContent="";el.style.clip="auto";el.style.clipPath="none";});
      const uncertainPermission=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.ok(uncertainPermission.reasons.includes("unqualified-short-manuscript-count-row"));
      await page.locator("#permission-regression").evaluate(el=>{el.style.clipPath="inset(50%)";el.tabIndex=0;});
      const interactivePermission=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.ok(interactivePermission.reasons.includes("unqualified-short-manuscript-count-row"));
      await page.locator("#permission-regression").evaluate(el=>el.removeAttribute("tabindex"));
      const restoredPermission=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.deepEqual(restoredPermission.reasons,[]);
      await page.evaluate(()=>{
        const duplicate=document.createElement("span");duplicate.dataset.testid="manuscript-chapter-counts";
        duplicate.textContent="Chapter 1 · 292 words";document.querySelector(".manuscript-meta").append(duplicate);
      });
      const duplicate=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.ok(duplicate.reasons.includes("missing-qualified-header-chapter-count"));
      await page.evaluate(()=>{
        document.querySelector('[data-testid="manuscript-chapter-counts"]').remove();
        document.querySelector('[data-testid="workspace-chapter-counts-target"]').style.width="24px";
      });
      const clippedCount=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.ok(clippedCount.reasons.includes("missing-qualified-header-chapter-count"));
      await page.evaluate(()=>{
        document.querySelector('[data-testid="workspace-chapter-counts-target"]').style.width="240px";
        const marker=document.createElement("button");marker.className="manuscript-replace-control";marker.textContent="Replace";
        document.querySelector(".manuscript-meta").append(marker);
      });
      const hiddenControl=await measureFloatingAgentOverlay(page,contract,shortExpected);
      assert.ok(hiddenControl.reasons.includes("unqualified-short-manuscript-count-row"));
    } finally { await context.close(); }
  } finally { await browser.close(); }
});
