import assert from "node:assert/strict";
import { chromium } from "playwright";
import { observeSharedDialogClose } from "./jmc542-dialog-close-proof.mjs";

// Isolated synthetic Chromium geometry fixture only. No provider, app state,
// real manuscript, screenshot publication, or product DOM mutation.
const browser = await chromium.launch({ headless:true });
try {
  const page = await browser.newPage({ viewport:{ width:480,height:280 },deviceScaleFactor:1 });
  await page.setContent(`<!doctype html><style>
    *{box-sizing:border-box}html,body{margin:0;padding:0}
    #root{padding:0}.frame{position:absolute;left:30px;top:30px;width:360px;height:220px}
    .dialog{position:relative;width:360px;height:220px;padding:12px;overflow:hidden}
    .heading{display:flex;justify-content:space-between;height:44px}
    button{display:flex;align-items:center;justify-content:center;width:44px;height:44px;
      border:0;padding:0;border-radius:9999px;background:#eee;flex:none}
    svg{display:block;width:16px;height:16px;pointer-events:none;overflow:visible}
    .obstruction{position:fixed;width:4px;height:4px;z-index:100;background:#111;pointer-events:auto}
    </style><div id="root"></div><div class="frame" data-slot="dialog-safe-frame">
    <div class="dialog" data-slot="dialog-content" data-state="open" role="dialog" aria-label="Synthetic fixture">
    <div class="heading" data-slot="dialog-heading-row"><span>Synthetic fixture</span><button aria-label="Close"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="M6 6 18 18"/></svg></button></div></div></div>`);
  const dialog = await page.getByRole("dialog").elementHandle();
  const close = await page.getByRole("button",{name:"Close",exact:true}).elementHandle();
  assert(dialog && close);
  try {
    const observe = () => observeSharedDialogClose(page,dialog,close);
    const round = await observe();
    assert.equal(round.diagnostic,null);
    assert.equal(round.proof.targetShape,"uniform-full-round");
    assert.match(round.proof.targetHits,/^[123]{9}$/);
    // The negative points are exactly the new quarter sample and the unchanged
    // top cardinal; a real element on either must still refuse the full proof.
    const obstruct = async (x,y,index) => {
      await page.evaluate(({close,dialog,x,y})=>{
        const b=close.getBoundingClientRect(),n=document.createElement("div");
        n.className="obstruction";
        n.style.left=`${b.x+x-2}px`;n.style.top=`${b.y+y-2}px`;
        dialog.append(n);
      },{close,dialog,x,y});
      try {
        const refused = await observe();
        assert.equal(refused.proof,null);
        assert.equal(refused.diagnostic.code,"target-hit");
        assert.equal(refused.diagnostic.hits.pattern[index],"4");
      } finally { await page.locator(".obstruction").evaluate(n=>n.remove()); }
    };
    await obstruct(22,1,1);
    await obstruct(11,11,0);
    assert.equal((await observe()).proof.targetShape,"uniform-full-round");
    // Unproved/non-circular shapes keep the original enclosing grid: a
    // rectangular corner cannot be silently moved inward.
    await close.evaluate(n=>{n.style.borderRadius="0px";});
    const rectangle=await observe();
    assert.equal(rectangle.diagnostic,null);
    assert.equal(rectangle.proof.targetShape,"other-or-unknown");
    assert.match(rectangle.proof.targetHits,/^[123]{9}$/);
    await obstruct(1,1,0);
    assert.equal((await observe()).proof.targetShape,"other-or-unknown");
  } finally { await close.dispose();await dialog.dispose(); }
  await page.close();
  console.log("[dialog-close-regression] circle, cardinal refusal, quarter refusal, rectangle, rectangle-corner refusal");
} finally { await browser.close(); }
