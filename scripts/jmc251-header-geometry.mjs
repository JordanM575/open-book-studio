/**
 * JMC-251 capture-only per-element acceptance. The caller must use the actual admitted
 * synthetic Workspace at the exact tracked source/build, ordinary author actions and
 * separately checked immutable editor/voice owner receipts. This module never mutates DOM,
 * dispatches voice/Agent work, opens a real book, saves, or captures a screenshot.
 */
import { isDeepStrictEqual } from "node:util";

export const JMC251_SIZES = Object.freeze([
  [320,568],[393,852],[568,320],[844,390],[744,1133],[1440,900]
].map(([width,height])=>Object.freeze({width,height})));
export const JMC251_STATES=Object.freeze(["idle","selected","armed","focused-collapsed","refusal","requesting","recording","transcribing","cancelling","retained-receipt"]);

// Separate, fixed JMC-264 short-reading capture admission. Existing callers
// retain the original viewport whitelist and all subsequent geometry checks.
const SHORT_READING_SIZES = Object.freeze([
  [568,320],[844,390],[480,320],[480,280],[568,260],[844,320]
].map(([width,height])=>Object.freeze({width,height})));

export async function measureJmc251Header(page, expected) {
  return measureJmc251HeaderForSizes(page, expected, JMC251_SIZES);
}

export async function measureJmc264ShortReadingHeader(page, expected) {
  return measureJmc251HeaderForSizes(page, expected, SHORT_READING_SIZES, true);
}

async function measureJmc251HeaderForSizes(page, expected, sizes, shortReading = false) {
  if (!sizes.some(s=>s.width===expected.width && s.height===expected.height) ||
      !["light","dark"].includes(expected.theme) || !JMC251_STATES.includes(expected.state) ||
      !["absent","selection","armed","focused-mic"].includes(expected.replace) ||
      expected.micLabel!==(expected.state==="recording"?"Stop dictation":
        expected.state==="transcribing"||expected.state==="cancelling"?"Stop transcription":"Start dictation") ||
      ![expected.chapterLabel,expected.wordLabel,expected.lineLabel,expected.title,expected.firstLine,expected.secondLine]
        .every(v=>typeof v==="string" && v.length>0 && v.length<=4096) ||
      ![expected.notice,expected.status,expected.receipt].every(v=>v===null || (typeof v==="string" && v.length>0 && v.length<=4096)) ||
      !/^[a-f0-9]{64}$/.test(expected.fixtureDigest) || !/^[a-f0-9]{40}$/.test(expected.commit) ||
      !["baseline","candidate"].includes(expected.layout) || !["top","controls","prose"].includes(expected.frame) ||
      expected.requireTop!==(expected.frame==="top") ||
      (expected.frame==="top"?expected.scrollFrom!==null:!Number.isFinite(expected.scrollFrom)||expected.scrollFrom<0) ||
      (expected.state==="idle"&&expected.frame!=="top"))
    throw new Error("invalid JMC251 capture case");
  return await page.evaluate(async e => {
    const reasons=[];
    const info=await window.studio?.app?.info?.();
    if(window.studio?.platform!=="web"||!info?.ok||info.data?.target!=="web"||info.data?.platform!=="web"||info.data?.commit!==e.commit)
      return {reasons:["capture-build-identity"]};
    const rect=n=>{
      const r=n?.getBoundingClientRect();
      return r && [r.x,r.y,r.width,r.height].every(Number.isFinite) && r.width>0 && r.height>0
        ? {x:r.x,y:r.y,width:r.width,height:r.height}:null;
    };
    const inside=(a,b)=>!!a&&!!b&&a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
    const overlap=(a,b)=>!!a&&!!b&&a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
    const intersection=(a,b)=>{
      if(!a||!b)return null;
      const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y),right=Math.min(a.x+a.width,b.x+b.width),bottom=Math.min(a.y+a.height,b.y+b.height);
      return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;
    };
    const visible=n=>{
      if(!n?.isConnected||!n.getClientRects().length||!rect(n))return false;
      for(let p=n;p;p=p.parentElement){const s=getComputedStyle(p);if(s.display==="none"||s.visibility!=="visible"||Number(s.opacity)===0)return false;}
      return true;
    };
    const exact=(root,selector)=>{
      const nodes=[...root.querySelectorAll(selector)].filter(visible);
      return nodes.length===1?nodes[0]:null;
    };
    const hit=(n,x,y)=>{const landed=document.elementFromPoint(x,y);return !!landed&&(landed===n||n.contains(landed));};
    const sample=(n,r)=>{
      if(!n||!r)return false;
      const x=r.x+r.width/2,y=r.y+r.height/2,dx=Math.min(2,r.width/2),dy=Math.min(2,r.height/2);
      return [[x,y],[r.x+dx,y],[r.x+r.width-dx,y],[x,r.y+dy],[x,r.y+r.height-dy]].every(([a,b])=>hit(n,a,b));
    };
    const client=n=>{
      const r=rect(n),x=r&&r.x+n.clientLeft,y=r&&r.y+n.clientTop,width=n?.clientWidth,height=n?.clientHeight;
      return [x,y,width,height].every(Number.isFinite)&&width>0&&height>0?{x,y,width,height}:null;
    };
    const clipping=["hidden","clip","auto","scroll","overlay"];
    const clipFor=(node,base)=>{
      let clip=base;
      for(let p=node;p;p=p.parentElement){
        const s=getComputedStyle(p);
        if((s.clipPath&&s.clipPath!=="none")||(s.maskImage&&s.maskImage!=="none"))return null;
        const bx=clipping.includes(s.overflowX),by=clipping.includes(s.overflowY);
        if(!bx&&!by)continue;
        const c=client(p);
        if(!c||s.transform!=="none")return null;
        if(clip)clip=intersection(clip,{x:bx?c.x:clip.x,y:by?c.y:clip.y,width:bx?c.width:clip.width,height:by?c.height:clip.height});
      }
      return clip;
    };
    const textRects=node=>{
      const range=document.createRange();range.selectNodeContents(node);
      return [...range.getClientRects()].map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}))
        .filter(r=>r.width>0&&r.height>0&&[r.x,r.y,r.width,r.height].every(Number.isFinite));
    };
    const fullText=(node,base)=>{
      if(!node||!visible(node))return [];
      const clip=clipFor(node,base),rs=textRects(node);
      return clip&&rs.length&&rs.every(r=>inside(r,clip)&&hit(node,r.x+r.width/2,r.y+r.height/2))?rs:[];
    };
    const semanticallyHidden=n=>{
      const s=getComputedStyle(n),r=n.getBoundingClientRect();
      // Pinned Tailwind 4.3.3 sr-only uses clip-path: inset(50%), not legacy clip:rect.
      const legacyZeroClip=/^rect\(0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?\)$/.test(s.clip??"");
      const zeroInset=/^inset\(50%(?: 50%){0,3}\)$/.test(s.clipPath??"");
      const zeroClip=(legacyZeroClip&&(!s.clipPath||s.clipPath==="none"))||
        (zeroInset&&(s.clip==="auto"||legacyZeroClip));
      return s.position==="absolute"&&zeroClip&&s.transform==="none"&&(!s.maskImage||s.maskImage==="none")&&
        [r.width,r.height].every(v=>Number.isFinite(v)&&v>=0&&v<=1)&&
        ["hidden","clip"].includes(s.overflowX)&&["hidden","clip"].includes(s.overflowY)&&
        !n.matches('button,input,textarea,select,a[href],[role="button"],[tabindex],[contenteditable="true"]')&&
        !n.querySelector('button,input,textarea,select,a[href],[role="button"],[tabindex],[contenteditable="true"]')&&
        !n.closest('[aria-hidden="true"],[inert]')&&s.display!=="none"&&s.visibility==="visible";
    };
    const root=document.getElementById("root"),workspace=exact(document,'[data-testid="workspace-view"]');
    const viewport=visualViewport;
    if(!root||!workspace||!viewport||viewport.scale!==1||viewport.offsetLeft!==0||viewport.offsetTop!==0||
      innerWidth!==e.width||innerHeight!==e.height||document.documentElement.dataset.theme!==e.theme)
      return {reasons:["capture-owner-viewport-theme"]};
    const style=getComputedStyle(root),px=v=>/^\d+(?:\.\d+)?px$/.test(v)?Number.parseFloat(v):NaN;
    const [top,right,bottom,left]=[style.paddingTop,style.paddingRight,style.paddingBottom,style.paddingLeft].map(px);
    const safe={x:left,y:top,width:viewport.width-left-right,height:viewport.height-top-bottom};
    if(![safe.x,safe.y,safe.width,safe.height].every(Number.isFinite)||safe.width<=0||safe.height<=0)
      return {reasons:["capture-safe-area"]};
    const editor=exact(workspace,'[data-testid="manuscript-text"]'),page=editor?.closest(".manuscript-page");
    const outer=editor?.closest("main.workspace-main > section.thin-scroll"),inner=editor?.closest(".cm-scroller");
    const shortMedia=e.layout==="candidate"&&matchMedia("(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)").matches;
    const ordinaryNavs=[...workspace.querySelectorAll(':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]')];
    const ordinaryUltra=!!(e.ordinaryUltra&&((e.width===480&&e.height===280)||(e.width===568&&e.height===260))&&shortMedia&&ordinaryNavs.length===1&&visible(ordinaryNavs[0])&&
      workspace.querySelectorAll('button[data-testid="mobile-workspace-menu"]').length===0);
    const structuralMeta=page?[...page.querySelectorAll(".manuscript-meta")]:[];
    const fit=ordinaryUltra&&structuralMeta.length===1?structuralMeta[0].getAttribute("data-ultrashort-count-fit"):null;
    const shortCounts=shortMedia&&(!ordinaryUltra||fit==="qualified");
    const meta=shortCounts?(structuralMeta.length===1?structuralMeta[0]:null):page&&exact(page,".manuscript-meta");
    const countHeaders=[...workspace.querySelectorAll(':scope > [data-testid="workspace-header"]')];
    const countHeader=countHeaders.length===1?countHeaders[0]:null;
    const portalNodes=[...workspace.querySelectorAll('[data-testid="workspace-chapter-counts-target"]')];
    const inlineNodes=[...workspace.querySelectorAll('[data-testid="manuscript-chapter-counts"]')];
    const portal=portalNodes.length===1?portalNodes[0]:null,group=portal?.parentElement;
    const hamburger=countHeader&&exact(countHeader,'button[data-testid="mobile-workspace-menu"]');
    const fallback=ordinaryUltra&&group?.children.length===2&&group.firstElementChild===portal&&
      group.lastElementChild?.matches('p[data-testid="workspace-chapter-summary-fallback"]')?group.lastElementChild:null;
    const ordinaryShape=!!(ordinaryUltra&&fallback&&group?.classList.contains("workspace-ultrashort-counts-probe")&&
      portal?.tagName==="P"&&group.tagName==="SECTION"&&group.getAttribute("data-testid")==="workspace-chapter-summary"&&
      group.getAttribute("role")===null&&group.parentElement?.closest('[data-testid="workspace-header"]')===countHeader&&
      group.getAttribute("aria-label")==="Saved book total: 1 chapter · "+e.wordLabel&&
      fallback.childNodes.length===1&&fallback.firstChild?.nodeType===Node.TEXT_NODE&&fallback.textContent==="1 chapter · "+e.wordLabel);
    const portalOwner=!!(shortCounts&&countHeader&&(ordinaryUltra?ordinaryShape&&getComputedStyle(fallback).display==="none"&&fallback.getClientRects().length===0:hamburger&&group?.children.length===1)&&portal&&visible(portal)&&portal.tagName==="P"&&
      group?.tagName==="SECTION"&&group.getAttribute("data-testid")==="workspace-chapter-summary"&&group.getAttribute("role")===null&&
      group.parentElement?.closest('[data-testid="workspace-header"]')===countHeader&&
      portal.childNodes.length===1&&portal.firstChild?.nodeType===Node.TEXT_NODE&&!portal.closest('[inert],[aria-hidden="true"]')&&
      inlineNodes.length===0&&meta?.classList.contains("manuscript-meta--counts-portaled"));
    // Ordinary portrait/wide or historical baseline retains its original count owner.
    const counts=shortCounts?portal:meta&&exact(meta,e.layout==="candidate"?'[data-testid="manuscript-chapter-counts"]':":scope > span:first-child");
    const title=page&&exact(page,'input.chapter-title[aria-label="Chapter title"]');
    const lineNodes=shortCounts?(meta?[...meta.querySelectorAll(':scope > [data-testid="manuscript-line-count"]')]:[]):
      counts?(e.layout==="candidate"?[...counts.querySelectorAll('[data-testid="manuscript-line-count"]')]:
      [...counts.children].filter(n=>n.textContent?.trim()===e.lineLabel)):[];
    const line=lineNodes.length===1?lineNodes[0]:null;
    if(!editor||!page||!outer||!inner||!outer.contains(inner)||!outer.contains(page)||!meta||!counts||!title||!line)
      return {reasons:["missing-physical-manuscript-header"]};
    const fallbackTextRects=ordinaryShape&&fit==="refused"&&portal.childNodes.length===0&&getComputedStyle(portal).display==="none"&&portal.getClientRects().length===0
      ?fullText(fallback,intersection(safe,rect(countHeader))):[];
    const fallbackRects=fallbackTextRects.every(r=>[r.y+Math.min(1,r.height/4),r.y+r.height/2,r.y+r.height-Math.min(1,r.height/4)].every(y=>
      [r.x+Math.min(1,r.width/4),r.x+r.width/2,r.x+r.width-Math.min(1,r.width/4)].every(x=>hit(fallback,x,y))))?fallbackTextRects:[];
    const restoredOrdinary=ordinaryUltra&&fit==="refused"&&fallbackRects.length>0;
    if(ordinaryUltra&&!(fit==="qualified"?portalOwner:restoredOrdinary))reasons.push("ultrashort-count-fit-unqualified");
    if(e.layout==="candidate"&&!shortCounts&&((portalNodes.length!==0&&!restoredOrdinary)||inlineNodes.length!==1||meta.classList.contains("manuscript-meta--counts-portaled")))
      reasons.push("exact-chapter-count-owner");
    if(shortCounts&&(!portalOwner||workspace.querySelectorAll('[data-testid="workspace-chapter-summary"]').length!==1||
      workspace.querySelectorAll('[data-testid="manuscript-line-count"]').length!==1))reasons.push("exact-chapter-count-owner");
    if(e.requireTop&&outer.scrollTop!==0)reasons.push("initial-outer-scroll-not-top");
    if(e.frame!=="top"&&(!Number.isFinite(outer.scrollTop)||outer.scrollTop<0||outer.scrollTop===e.scrollFrom))
      reasons.push("ordinary-scroll-change-not-observed");
    const wantControls=e.frame!=="prose",wantProse=e.frame!=="controls";
    const outerClip=intersection(safe,client(outer)),chromeClip=intersection(outerClip,rect(page)),
      proseClip=intersection(outerClip,client(inner));
    if(!chromeClip||!proseClip)return {reasons:["missing-real-scroll-client-clip"]};
    const labels=[e.chapterLabel,e.wordLabel].map(label=>{
      const matches=[...counts.children].filter(n=>n.textContent?.trim()===label);
      return matches.length===1?matches[0]:null;
    });
    const expectedCountText=e.chapterLabel+" · "+e.wordLabel;
    const exactPortalText=!!(portalOwner&&portal.textContent===expectedCountText&&group.getAttribute("aria-label")==="Saved book total: 1 chapter · "+e.wordLabel);
    const substringRects=(start,length)=>{
      if(!exactPortalText)return [];
      const range=document.createRange();
      range.setStart(portal.firstChild,start);range.setEnd(portal.firstChild,start+length);
      const clip=clipFor(portal,intersection(safe,rect(countHeader)));
      const rs=[...range.getClientRects()].map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}));
      return clip&&rs.length&&rs.every(r=>r.width>0&&r.height>0&&inside(r,clip)&&(ordinaryUltra?
        [r.y+Math.min(1,r.height/4),r.y+r.height/2,r.y+r.height-Math.min(1,r.height/4)].every(y=>
          [r.x+Math.min(1,r.width/4),r.x+r.width/2,r.x+r.width-Math.min(1,r.width/4)].every(x=>hit(portal,x,y))):hit(portal,r.x+r.width/2,r.y+r.height/2)))?rs:[];
    };
    const chapterRects=shortCounts?substringRects(0,e.chapterLabel.length):fullText(labels[0],chromeClip);
    const wordRects=shortCounts?substringRects(e.chapterLabel.length+3,e.wordLabel.length):fullText(labels[1],chromeClip);
    if((shortCounts||e.frame==="top")&&(!chapterRects.length||!wordRects.length))reasons.push("chapter-or-word-label-not-fully-visible");
    if(shortCounts?!exactPortalText:!labels[0]||!labels[1])reasons.push("exact-chapter-or-word-label");
    if(line.textContent?.trim()!==e.lineLabel)reasons.push("exact-accessible-line-count");
    const compact=e.width<700,hideLine=(compact||shortCounts)&&e.layout==="candidate";
    const lineRects=hideLine?[]:fullText(line,chromeClip);
    if(hideLine?!semanticallyHidden(line):e.frame==="top"&&!lineRects.length)reasons.push("line-count-responsive-semantics");
    const titleRect=rect(title),titleClip=clipFor(title.parentElement,chromeClip);
    const titleReachable=inside(titleRect,titleClip)&&sample(title,titleRect);
    const titleVisible=intersection(titleRect,titleClip);
    if(title.value!==e.title||(e.frame==="top"&&!titleReachable)||
      (e.frame!=="top"&&titleVisible&&!sample(title,titleVisible)))reasons.push("full-native-title-unreachable");
    const micNodes=[...workspace.querySelectorAll('button[aria-label="Start dictation"],button[aria-label="Stop dictation"],button[aria-label="Stop transcription"]')].filter(visible);
    const header=exact(workspace,':scope > [data-testid="workspace-header"]');
    const rail=header&&exact(header,'[data-testid="workspace-voice-rail"]');
    const target=rail&&exact(rail,':scope > [data-testid="workspace-dictation-target"]');
    const slot=rail&&exact(rail,':scope > [data-testid="workspace-ambient-avatar-slot"]');
    const inRail=e.layout==="candidate";
    const mic=micNodes.length===1&&(inRail?micNodes[0].parentElement===target:meta.contains(micNodes[0]))?micNodes[0]:null;
    const headerRect=rect(header),railRect=rect(rail),targetRect=rect(target),slotRect=rect(slot);
    const back=header&&exact(header,'button[aria-label="Back to library"]');
    const heading=header&&exact(header,"h1"),save=header&&exact(header,'[data-testid="save-status"]');
    const backRect=rect(back),headingRect=rect(heading),saveRect=rect(save);
    const headerClip=intersection(safe,headerRect);
    const saveTextNodes=save?[...save.children].filter(n=>n.textContent?.trim()):[];
    const saveTextGroups=saveTextNodes.map(n=>n.closest('[aria-hidden="true"],[inert]')?[]:fullText(n,headerClip));
    const saveTextRects=saveTextGroups.flat();
    const saveTextExposed=!!(save&&save.getAttribute("role")==="status"&&save.getAttribute("aria-label")?.trim()&&
      save.textContent?.trim()&&saveTextNodes.length>0&&
      saveTextNodes.map(n=>n.textContent).join("").trim()===save.textContent.trim()&&
      saveTextGroups.every(rs=>rs.length>0)&&saveTextRects.every(r=>inside(r,saveRect)));
    const headerControls=[backRect,headingRect,saveRect];
    const headerDistinct=headerControls.every(r=>!!r)&&headerControls.every((r,i)=>headerControls.slice(i+1).every(other=>!overlap(r,other)));
    const micRect=rect(mic),micClip=mic&&clipFor(mic.parentElement,inRail?headerClip:chromeClip);
    const centerY=r=>r.y+r.height/2;
    const maxHeader=e.width===744?108:e.width===1440?64:56;
    const headingStyle=heading&&getComputedStyle(heading);
    const untransformed=node=>{
      for(let p=node;p;p=p.parentElement){
        const s=getComputedStyle(p);
        if([s.transform,s.scale,s.rotate,s.translate,s.clipPath,s.maskImage].some(v=>v&&v!=="none"))return false;
      }
      return !!node;
    };
    const headingText=heading?.firstChild;
    let firstGlyph=null;
    if(headingText?.nodeType===Node.TEXT_NODE&&headingText.textContent?.length){
      const range=document.createRange();range.setStart(headingText,0);range.setEnd(headingText,1);
      const r=range.getBoundingClientRect();
      firstGlyph={x:r.x,y:r.y,width:r.width,height:r.height};
    }
    // A truncated heading has an intentional self-clip. Its border box must
    // fit the parent clip; its actual first glyph must fit the heading's own
    // client clip and hit. Integer client dimensions can be smaller than the
    // fractional border rect even when the whole heading is exposed.
    const railFailure=(()=>{
      if(!(header&&rail&&target&&slot&&mic&&back&&heading&&save&&
          headerRect&&railRect&&targetRect&&slotRect&&micRect&&backRect&&headingRect&&saveRect))return "missing-elements";
      if(!(rail.closest('[data-testid="workspace-view"]')===workspace&&target.parentElement===rail&&slot.parentElement===rail))
        return "owner";
      if(![rail,target,slot,mic,back,heading,save].every(untransformed))return "transform";
      if(rail.closest('[inert],[aria-hidden="true"]')||back.closest('[inert],[aria-hidden="true"]'))return "hidden";
      if(!(target.nextElementSibling===slot&&target.children.length===1&&slot.children.length===0&&slot.getAttribute("aria-hidden")==="true"))
        return "child-order";
      if(!(inside(railRect,clipFor(rail,headerClip))&&inside(targetRect,railRect)&&inside(slotRect,railRect)&&
          inside(slotRect,clipFor(slot,headerClip))&&inside(micRect,targetRect)))return "rail-clip";
      if(!(targetRect.width===44&&targetRect.height===44&&slotRect.width===52&&slotRect.height===52))return "target-size";
      if(!(Math.abs(slotRect.x-(targetRect.x+targetRect.width)-4)<=0.5))return "rail-gap";
      if(!(Math.abs(centerY(targetRect)-centerY(slotRect))<=0.5&&Math.abs(centerY(railRect)-centerY(backRect))<=0.5))
        return "rail-baseline";
      if(!(headerRect.height<=maxHeader&&header.scrollWidth<=header.clientWidth+1))return "header-bounds";
      if(!(backRect.width>=44&&backRect.height>=44&&inside(backRect,clipFor(back,headerClip))&&sample(back,backRect)))
        return "back";
      if(!inside(headingRect,clipFor(heading.parentElement,headerClip)))return "heading-border";
      if(!(headingStyle.textOverflow==="ellipsis"&&headingStyle.overflowX==="hidden"&&
          firstGlyph&&firstGlyph.width>0&&firstGlyph.height>0&&inside(firstGlyph,clipFor(heading,headerClip))&&
          hit(heading,firstGlyph.x+firstGlyph.width/2,centerY(firstGlyph))))return "heading-glyph";
      if(!(inside(saveRect,clipFor(save,headerClip))&&saveTextExposed&&headerDistinct))return "save";
      if(!(headerControls.every(r=>!overlap(r,railRect))&&
          [...header.querySelectorAll("button")].filter(n=>n!==mic&&visible(n)).every(n=>!overlap(rect(n),railRect))))
        return "overlap";
      return null;
    })();
    const validRail=railFailure===null;
    if(inRail&&!validRail)reasons.push("workspace-voice-rail-unqualified");
    if(inRail&&!saveTextExposed)reasons.push("workspace-save-text-unreachable");
    if(inRail&&!headerDistinct)reasons.push("workspace-header-controls-overlap");
    const voiceRail=inRail?{header:headerRect,rail:railRect,target:targetRect,slot:slotRect,back:backRect,
      heading:headingRect,save:saveRect,saveTextRects,saveTextExposed,headerDistinct,valid:validRail,failure:railFailure}:null;
    const micReachable=!!mic&&inside(micRect,micClip)&&micRect.width>=44&&micRect.height>=44&&sample(mic,micRect);
    const micSemantics=!!mic&&mic.getAttribute("aria-label")===e.micLabel&&mic.disabled===false&&
      !mic.matches(":disabled")&&mic.tabIndex>=0&&mic.getAttribute("aria-pressed")===(e.state==="recording"?"true":"false")&&
      mic.getAttribute("aria-disabled")===(e.state==="requesting"?"true":null)&&
      !mic.closest('[inert],[aria-hidden="true"]');
    if(!micSemantics||(wantControls&&!micReachable))reasons.push("persistent-dictation-control-unreachable");
    const metaRect=rect(meta),labelRects=[...chapterRects,...wordRects,...lineRects];
    if(micRect&&labelRects.some(r=>overlap(r,micRect)))reasons.push("metadata-mic-overlap");
    const idle=e.state==="idle";
    const oneRow=!!micRect&&labelRects.length>1&&(inRail||labelRects.every(r=>r.y<micRect.y+micRect.height&&r.y+r.height>micRect.y))&&
      labelRects.every(r=>Math.abs((r.y+r.height/2)-(labelRects[0].y+labelRects[0].height/2))<=1);
    if(compact&&!shortCounts&&idle&&e.layout==="candidate"&&(!oneRow||!metaRect||metaRect.height>micRect.height+2))reasons.push("compact-idle-metadata-wrapped");
    const metaBox=meta.getBoundingClientRect(),metaStyle=getComputedStyle(meta);
    const inlineMarker=[...meta.querySelectorAll(".manuscript-voice-inline-visible")];
    const inlineRequired=e.status!==null||e.receipt!==null||
      ["requesting","recording","transcribing","cancelling","retained-receipt"].includes(e.state);
    const actualInline=inlineMarker.length>0;
    // VoiceButton retains exactly one empty permission announcement when idle.
    // Its real sr-only clip is not a painted inline row; no other status is exempt.
    const permissionNodes=[...meta.querySelectorAll(':scope > span.ml-auto.inline-flex.max-w-full.flex-wrap.items-center.gap-2 > span.inline-flex.min-w-0.items-center.gap-2 > span[role="status"][aria-live="polite"][id]')];
    const permission=permissionNodes.length===1?permissionNodes[0]:null;
    const emptyPermission=permission&&permission.childNodes.length===0&&permission.textContent===""&&
      permission.id.length>0&&document.querySelectorAll("#"+CSS.escape(permission.id)).length===1&&
      permission.classList.contains("sr-only")&&semanticallyHidden(permission)?permission:null;
    const zeroRow=metaBox.height===0&&metaStyle.marginBottom==="0px"&&metaStyle.marginTop==="0px"&&
      ![...meta.querySelectorAll('button,input,select,textarea,[role="button"],[role="status"],[data-testid="voice-receipt"]')].some(node=>node!==emptyPermission&&visible(node));
    const countPlacement={location:shortCounts?"header":"manuscript",aggregateExact:shortCounts&&exactPortalText,
      inlineRequired:shortCounts&&inlineRequired,inlinePresent:shortCounts&&actualInline,zeroRow:shortCounts&&zeroRow};
    if(shortCounts&&(!oneRow||actualInline!==inlineRequired||(actualInline?!metaRect||!inlineMarker.every(visible):!zeroRow)))
      reasons.push("short-chapter-count-row");
    const ordinaryCount=ordinaryUltra?{fit:["qualified","refused","pending"].includes(fit)?fit:"unknown",owner:ordinaryShape,
      fallbackRects,portalOwner,inlineCount:inlineNodes.length===1,lineHidden:hideLine&&semanticallyHidden(line)}:null;
    if([page,meta,counts,outer].some(n=>n.scrollWidth>n.clientWidth+1))reasons.push("manuscript-header-horizontal-overflow");
    const oldControls=[...document.querySelectorAll('[data-testid="replace-selection"],.manuscript-replace-control')];
    const menus=[...document.querySelectorAll('[data-testid="dictation-selection-menu"],[data-testid="dictation-selection-action"]')];
    const desc=mic?.getAttribute("aria-describedby")??null;
    const hint=desc&&document.querySelectorAll("#"+CSS.escape(desc)).length===1?document.getElementById(desc):null;
    const expectedHint=e.replace==="armed"?"Next dictation is set to replace the selected words. Hold or open the context menu to cancel.":
      e.replace==="selection"?"Hold the microphone or open its context menu for selection options.":null;
    const active=["requesting","recording","transcribing","cancelling","retained-receipt"].includes(e.state);
    const armed=mic?.getAttribute("data-dictation-replace-armed")??null;
    const replacement={noPill:oldControls.length===0,menuClosed:menus.length===0,armed:armed==="true",
      hint:expectedHint?!!(hint&&hint.tagName==="SPAN"&&meta.contains(hint)&&hint.classList.contains("sr-only")&&semanticallyHidden(hint)&&hint.textContent===expectedHint):
        active?null:desc===null,
      focusedMic:e.replace==="focused-mic"?document.activeElement===mic:null};
    if(!replacement.noPill||!replacement.menuClosed||armed!==(e.replace==="armed"?"true":null)||
      (!active&&replacement.hint!==true)||(e.replace==="focused-mic"&&replacement.focusedMic!==true))
      reasons.push("contextual-replace-state");
    const replaceRect=null;
    const alerts=[...page.querySelectorAll('[role="alert"]')].filter(n=>visible(n)&&!!n.textContent?.trim());
    const noticeMatches=e.notice===null?alerts.length===0:alerts.length===1&&alerts[0].textContent===e.notice;
    const noticeExposed=noticeMatches&&(e.notice===null||fullText(alerts[0],chromeClip).length>0);
    if(!noticeMatches||(wantControls&&!noticeExposed))reasons.push("exact-dictation-notice-not-visible");
    const statuses=[...meta.querySelectorAll('[role="status"]')].filter(n=>visible(n)&&!!n.textContent?.trim()&&!n.matches('[data-testid="voice-receipt"]'));
    const receipts=[...meta.querySelectorAll('[data-testid="voice-receipt"]')].filter(visible);
    const statusMatches=e.status===null?statuses.length===0:statuses.length===1&&statuses[0].textContent===e.status;
    const receiptMatches=e.receipt===null?receipts.length===0:receipts.length===1&&receipts[0].textContent===e.receipt;
    const statusExposed=statusMatches&&(e.status===null||fullText(statuses[0],chromeClip).length>0);
    const receiptExposed=receiptMatches&&(e.receipt===null||fullText(receipts[0],chromeClip).length>0);
    if(!statusMatches||!receiptMatches||(wantControls&&(!statusExposed||!receiptExposed)))
      reasons.push("exact-dictation-status-or-receipt-not-visible");
    const first=[...editor.querySelectorAll(".cm-line")].slice(0,2);
    const firstBounds=first.map((n,i)=>n.textContent===[e.firstLine,e.secondLine][i]?fullText(n,proseClip):[]);
    if(first.length!==2||first.some((n,i)=>n.textContent!==[e.firstLine,e.secondLine][i])||
      (wantProse&&firstBounds.some(r=>!r.length)))reasons.push("first-two-prose-lines-not-fully-readable");
    return {viewport:{width:innerWidth,height:innerHeight},theme:e.theme,state:e.state,fixtureDigest:e.fixtureDigest,
      commit:e.commit,layout:e.layout,frame:e.frame,scrollFrom:e.scrollFrom,
      safe,outerScrollTop:outer.scrollTop,outerScroll:client(outer),meta:metaRect,countPlacement,...(ordinaryUltra?{ordinaryCount}:{}),chapterRects,wordRects,
      lineCountVisuallyHidden:hideLine&&semanticallyHidden(line),lineRects,title:titleRect,mic:micRect,replace:replaceRect,replacement,
      firstProse:firstBounds[0]?.[0]??null,firstTwoReadable:firstBounds.map(r=>r.length>0),oneRow,
      titleReachable,micReachable,micSemantics,noticeExposed,statusExposed,receiptExposed,voiceRail,
      reasons:[...new Set(reasons)].sort()};
  },shortReading&&expected.state==="idle"&&expected.frame==="top"&&
    (expected.width===480&&expected.height===280||expected.width===568&&expected.height===260)?{...expected,ordinaryUltra:true}:expected);
}

/** Compare only separate exact-source receipts for the same semantic synthetic fixture.
 * A diagnostic PNG without measured DOM geometry is not a baseline receipt. */
export function compareJmc251IdleBaseline(reference,current) {
  if(!reference||!current||reference.state!=="idle"||current.state!=="idle"||
      reference.layout!=="baseline"||current.layout!=="candidate"||reference.commit===current.commit||
      reference.frame!=="top"||current.frame!=="top"||
      !Array.isArray(reference.reasons)||reference.reasons.length||!Array.isArray(current.reasons)||
      reference.fixtureDigest!==current.fixtureDigest||reference.theme!==current.theme||
      !isDeepStrictEqual(reference.viewport,current.viewport)||!reference.meta||!current.meta||
      !reference.title||!current.title||!reference.firstProse||!current.firstProse||current.reasons.length)return null;
  const delta={metadataHeight:reference.meta.height-current.meta.height,titleY:reference.title.y-current.title.y,
    firstProseY:reference.firstProse.y-current.firstProse.y};
  if(!Object.values(delta).every(Number.isFinite))return null;
  const compact=current.viewport.width<700;
  return {delta,qualified:compact?
    current.oneRow&&Object.values(delta).every(n=>n>=-1)&&(current.viewport.width!==320||reference.oneRow||delta.firstProseY>0):
    Object.values(delta).every(n=>n>=-1)};
}

/** A long active/status/receipt scenario may use two ordinary-scroll evidence frames.
 * The driver separately proves exact physical owner/selection/voice occurrence and that
 * each scroll was an actual deliberate author action. No single offscreen frame qualifies. */
export function checkJmc251ScrollPair(controls,prose) {
  return !!controls&&!!prose&&controls.frame==="controls"&&prose.frame==="prose"&&
    controls.state===prose.state&&controls.state!=="idle"&&controls.layout==="candidate"&&prose.layout==="candidate"&&
    controls.commit===prose.commit&&controls.theme===prose.theme&&controls.fixtureDigest===prose.fixtureDigest&&
    isDeepStrictEqual(controls.viewport,prose.viewport)&&Array.isArray(controls.reasons)&&controls.reasons.length===0&&
    Array.isArray(prose.reasons)&&prose.reasons.length===0&&controls.micSemantics===true&&prose.micSemantics===true&&
    controls.micReachable===true&&controls.noticeExposed===true&&controls.statusExposed===true&&controls.receiptExposed===true&&
    Array.isArray(prose.firstTwoReadable)&&isDeepStrictEqual(prose.firstTwoReadable,[true,true])&&
    Number.isFinite(controls.outerScrollTop)&&Number.isFinite(prose.outerScrollTop)&&
    controls.outerScrollTop!==prose.outerScrollTop&&prose.scrollFrom===controls.outerScrollTop;
}
