/**
 * Source-only visual-evidence seam for the final floating Agent avatar and bubble.
 * The actual synthetic capture runner must supply exact product selectors and independently
 * checked current owner/message receipts. This module never creates an owner, generates a
 * message, opens a dialog, sends an Agent turn or publishes a screenshot.
 */
import { isDeepStrictEqual } from "node:util";

export const OVERLAY_SIZES = Object.freeze([
  Object.freeze({ width: 320, height: 568 }), Object.freeze({ width: 393, height: 852 }),
  Object.freeze({ width: 568, height: 320 }), Object.freeze({ width: 844, height: 390 }),
  Object.freeze({ width: 744, height: 1133 }), Object.freeze({ width: 1440, height: 900 })
]);
export const OVERLAY_THEMES = Object.freeze(["light", "dark"]);
export const OVERLAY_STATES = Object.freeze(["owner-absent", "idle-avatar", "bubble-open", "bubble-closed"]);
export const ACTIVE_OVERLAY_STATES = Object.freeze(["active-bubble", "unconfirmed-bubble"]);

// Separate, fixed JMC-264 short-reading capture admission. Existing callers
// retain the original viewport whitelist and all subsequent geometry checks.
const SHORT_READING_SIZES = Object.freeze([
  [568,320],[844,390],[480,320],[480,280],[568,260],[844,320]
].map(([width,height])=>Object.freeze({width,height})));

/**
 * Contract fields are exact, reviewed selectors in the actual mounted product, not guessed
 * selectors, injected DOM, CSS overrides or host authority. The harness separately verifies
 * the actual current synthetic owner and exact available text/status/eligible Stop roles.
 */
export async function measureFloatingAgentOverlay(page, contract, expected) {
  return measureFloatingAgentOverlayForSizes(page, contract, expected, OVERLAY_SIZES);
}

export async function measureJmc264ShortReadingOverlay(page, contract, expected) {
  return measureFloatingAgentOverlayForSizes(page, contract, expected, SHORT_READING_SIZES, true);
}

async function measureFloatingAgentOverlayForSizes(page, contract, expected, sizes, shortReading = false) {
  if (!sizes.some(s => s.width === expected.width && s.height === expected.height) ||
      !OVERLAY_THEMES.includes(expected.theme) || ![...OVERLAY_STATES, ...ACTIVE_OVERLAY_STATES].includes(expected.state) ||
      typeof expected.firstLine !== "string" || typeof expected.secondLine !== "string" ||
      typeof expected.explicitBubbleOpen !== "boolean" || typeof expected.editorComposing !== "boolean" ||
      typeof expected.collapseAllowed !== "boolean" ||
      (expected.collapseBlockedText !== null && (typeof expected.collapseBlockedText !== "string" ||
        expected.collapseBlockedText.length === 0 || expected.collapseBlockedText.length > 4096)) ||
      !["none", "strict-no-fit"].includes(expected.proseOverlapReceipt) ||
      (expected.proseOverlapReceipt === "strict-no-fit" &&
        (!expected.explicitBubbleOpen || expected.editorComposing || !expected.collapseAllowed)) ||
      (expected.state === "bubble-open" && !expected.explicitBubbleOpen) ||
      (["owner-absent", "idle-avatar", "bubble-closed"].includes(expected.state) && expected.explicitBubbleOpen) ||
      !expected.messages || !["human", "assistant", "status"].every(role =>
        Array.isArray(expected.messages[role]) && expected.messages[role].length <= 8 &&
        expected.messages[role].every(text => typeof text === "string" && text.length > 0 && text.length <= 4096)) ||
      typeof expected.menuToggleAvailable !== "boolean" || typeof expected.menuExpanded !== "boolean" ||
      (expected.menuExpanded && !expected.menuToggleAvailable) ||
      (expected.readingToggleLabel !== null && !["Pause reading","Resume reading"].includes(expected.readingToggleLabel)) ||
      typeof expected.composerAvailable !== "boolean" || typeof expected.sendAvailable !== "boolean" ||
      !Array.isArray(expected.eligibleStops) ||
      expected.eligibleStops.length > 3 || new Set(expected.eligibleStops).size !== expected.eligibleStops.length ||
      expected.eligibleStops.some(role => !["listening", "turn", "reading", "retry-listening", "retry-turn"].includes(role)) ||
      (expected.eligibleStops.includes("listening") && expected.eligibleStops.includes("retry-listening")) ||
      (expected.eligibleStops.includes("turn") && expected.eligibleStops.includes("retry-turn"))) throw new Error("invalid overlay capture case");
  for (const name of ["avatarPortal", "bubblePortal", "avatarSurface", "avatarButton", "bubbleSurface", "humanMessage",
    "assistantMessage", "statusMessage", "bubbleClose", "bubbleMove", "collapseBlocked",
    "legacyFlow", "listeningStop", "turnStop", "readingStop", "retryListeningStop", "retryTurnStop",
    "menuToggle", "readingToggle", "composer", "send"]) {
    if (typeof contract[name] !== "string" || contract[name].length === 0 || contract[name].length > 200)
      throw new Error("missing exact overlay selector");
  }
  return page.evaluate(({ contract, expected }) => {
    const reasons = [];
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      const values = [box.x, box.y, box.width, box.height];
      return values.every(Number.isFinite) ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    };
    const visible = (element) => {
      if (!element?.isConnected || !element.getClientRects().length) return false;
      const box = rect(element);
      if (!box || box.width <= 0 || box.height <= 0) return false;
      for (let n = element; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.display === "none" || s.visibility !== "visible" || Number(s.opacity) === 0) return false;
      }
      return true;
    };
    const exact = (selector, root = document) => {
      const nodes = [...root.querySelectorAll(selector)].filter(visible);
      return nodes.length === 1 ? nodes[0] : null;
    };
    const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);
    // An unavailable role is not proved absent by an invalid/undersized/offscreen target.
    // Any visible control without an actual semantic disabled/inert state remains a control.
    const semanticallyEnabled = element => !!element && visible(element) &&
      !element.matches(":disabled,[aria-disabled=true]") &&
      !element.closest("[inert],[aria-disabled=true],fieldset[disabled]");
    const inside = (a, b) => a.x >= b.x && a.y >= b.y &&
      a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
    const overlap = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x &&
      a.y < b.y + b.height && a.y + a.height > b.y;
    const intersect = (a, b) => {
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
      return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
    };
    const hit = (element, x, y) => {
      const target = document.elementFromPoint(x, y);
      return !!target && (target === element || element.contains(target));
    };
    const target = (element, safe, field = false) => {
      if (!element || !visible(element) || (field ? !["INPUT", "TEXTAREA"].includes(element.tagName) : element.tagName !== "BUTTON") ||
          element.matches(":disabled,[aria-disabled=true]") || !Number.isFinite(element.tabIndex) || element.tabIndex < 0 ||
          element.closest("[inert],[aria-hidden=true],[aria-disabled=true]")) return null;
      const box = rect(element);
      if (!box || !inside(box, safe) || box.width < 44 || box.height < 44) return null;
      for (let p = element; p; p = p.parentElement) {
        const style = getComputedStyle(p);
        if ((style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none")) return null;
        if (p === element) continue;
        const clipping = ["hidden", "clip", "auto", "scroll", "overlay"];
        const bx = clipping.includes(style.overflowX), by = clipping.includes(style.overflowY);
        if (!bx && !by) continue;
        if (style.transform !== "none") return null;
        const clip = p.getBoundingClientRect();
        const x = clip.x + p.clientLeft, y = clip.y + p.clientTop;
        if ((bx && (box.x < x || box.x + box.width > x + p.clientWidth)) ||
            (by && (box.y < y || box.y + box.height > y + p.clientHeight))) return null;
      }
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const samples = [[x, y], [box.x + 2, y], [box.x + box.width - 2, y],
        [x, box.y + 2], [x, box.y + box.height - 2]];
      return samples.every(([px, py]) => hit(element, px, py)) ? box : null;
    };
    const viewport = visualViewport;
    const root = document.getElementById("root");
    const workspace = exact('[data-testid="workspace-view"]');
    if (!viewport || !root || !workspace || workspace.closest("[inert],[aria-hidden=true]") ||
        getComputedStyle(workspace).pointerEvents === "none" || innerWidth !== expected.width || innerHeight !== expected.height ||
        document.documentElement.dataset.theme !== expected.theme ||
        viewport.scale !== 1 || document.documentElement.scrollWidth !== document.documentElement.clientWidth)
      return { state: expected.state, reasons: ["viewport-theme-owner"] };
    const inset = getComputedStyle(root);
    const px = (v) => /^\d+(?:\.\d+)?px$/.test(v.trim()) ? Number.parseFloat(v) : NaN;
    const [top, right, bottom, left] = [inset.paddingTop, inset.paddingRight, inset.paddingBottom, inset.paddingLeft].map(px);
    const safe = { x: viewport.offsetLeft + left, y: viewport.offsetTop + top,
      width: viewport.width - left - right, height: viewport.height - top - bottom };
    if (![safe.x, safe.y, safe.width, safe.height].every(Number.isFinite) || safe.width <= 0 || safe.height <= 0)
      return { state: expected.state, reasons: ["safe-viewport"] };

    // CodeMirror's manuscript-text is the editable content node, not its scrolling ancestor.
    // Require the single actual scroller belonging to that exact manuscript body and workspace.
    const editor = exact('[data-testid="manuscript-text"]');
    const manuscript = exact(".manuscript-body");
    const candidateScroller = editor?.closest(".cm-scroller");
    const scrollers = manuscript ? all(".cm-scroller", manuscript) : [];
    const scroller = candidateScroller && manuscript && workspace.contains(manuscript) &&
      manuscript.contains(candidateScroller) && scrollers.length === 1 && scrollers[0] === candidateScroller
      ? candidateScroller : null;
    if (!scroller) reasons.push("missing-exact-manuscript-scroller");
    const outerCandidate = editor?.closest("main.workspace-main > section.thin-scroll");
    const outerMatches = all("main.workspace-main > section.thin-scroll", workspace);
    const outerScroller = outerCandidate && scroller && manuscript && workspace.contains(outerCandidate) &&
      outerCandidate.contains(scroller) && outerCandidate.contains(manuscript) &&
      outerMatches.length === 1 && outerMatches[0] === outerCandidate ? outerCandidate : null;
    if (!outerScroller) reasons.push("missing-exact-outer-manuscript-scroller");
    const exactPortal = selector => {
      const nodes = [...document.querySelectorAll(selector)];
      return nodes.length === 1 ? nodes[0] : null;
    };
    const avatarPortal = exactPortal(contract.avatarPortal), bubblePortal = exactPortal(contract.bubblePortal);

    // Record real writing/reading geometry and scroll extents, not an inferred flex percentage.
    // The runner independently proves the physical editor node/source snapshot stays identical.
    const measureFlow = el => el ? { rect: rect(el), clientWidth: el.clientWidth, clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop } : null;
    const flow = {};
    for (const [name, selector] of [
      ["workspace", '[data-testid="workspace-view"]'],
      ["header", '[data-testid="workspace-header"]'], ["main", "main.workspace-main"],
      ["editorScroll", "main.workspace-main > section.thin-scroll"],
      ["manuscriptPage", ".manuscript-page"], ["manuscriptBody", ".manuscript-body"],
      ["editor", '[data-testid="manuscript-text"]'],
      ["rail", '[data-testid="chapter-rail"]'], ["chat", '[data-testid="chat-panel"]'],
      ["chatComposer", ".chat-sheet-composer"], ["chatConversation", ".chat-sheet-conversation"],
      ["nav", ".workspace-mobile-actions"]
    ]) {
      const matches = all(selector);
      if (matches.length > 1) reasons.push("ambiguous-flow-" + name);
      const el = matches[0];
      flow[name] = measureFlow(el);
    }
    flow.cmScroll = measureFlow(scroller);
    for (const required of ["workspace", "header", "main", "editorScroll", "manuscriptPage", "manuscriptBody", "editor", "cmScroll"]) {
      if (!flow[required]?.rect) reasons.push("missing-flow-" + required);
    }
    const documentFlow = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight,
      scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
      x: scrollX, y: scrollY };
    const legacy = [...document.querySelectorAll(contract.legacyFlow)];
    if (legacy.some(el => el.getClientRects().length > 0 || el.getBoundingClientRect().height !== 0 ||
        el.getBoundingClientRect().width !== 0)) reasons.push("legacy-flow-footprint");

    // The caller separately proves an actual explicit open/move and the current owner's strict
    // no-fit placement receipt, including no active IME composition. Only then may a transient
    // bubble cover inactive prose at any viewport. The independent geometric scan below must
    // agree that no strict placement fits. Collapse always restores every prose hit.
    const editorFocused = !!editor && (document.activeElement === editor ||
      editor.contains(document.activeElement));
    const intentionallyCoverInactiveProse = expected.explicitBubbleOpen &&
      expected.proseOverlapReceipt === "strict-no-fit" && expected.collapseAllowed &&
      !editorFocused && !expected.editorComposing;
    const explicitBubble = intentionallyCoverInactiveProse ? exact(contract.bubbleSurface) : null;
    const coveredByBubble = (x, y) => {
      const target = document.elementFromPoint(x, y);
      return !!explicitBubble && !!target && (target === explicitBubble || explicitBubble.contains(target));
    };
    const main = exact("main.workspace-main");
    const lines = editor ? [...editor.querySelectorAll(".cm-line")] : [];
    let prose = [], firstTwo = [], firstTwoReadable = [], intentionallyCoveredFragments = 0;
    // A line's Range can extend below a real scrolling client area even when it is
    // inside the main panel's border box. Use the exact physical outer and inner
    // scrollports, and every actual clipping ancestor, before sampling visible prose.
    const clientRect = element => {
      const style = getComputedStyle(element);
      if (style.transform !== "none" || (style.clipPath && style.clipPath !== "none") ||
          (style.maskImage && style.maskImage !== "none")) return null;
      const box = rect(element);
      const width = element.clientWidth, height = element.clientHeight;
      const x = box && box.x + element.clientLeft, y = box && box.y + element.clientTop;
      return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0
        ? { x, y, width, height } : null;
    };
    const clippedLine = (line, base) => {
      let clip = base;
      const clipping = ["hidden", "clip", "auto", "scroll", "overlay"];
      for (let ancestor = line; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if ((style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none"))
          return { known: false, clip: null };
        const bx = clipping.includes(style.overflowX), by = clipping.includes(style.overflowY);
        if (!bx && !by) continue;
        if (style.transform !== "none") return { known: false, clip: null };
        const box = rect(ancestor);
        const x = box && box.x + ancestor.clientLeft, y = box && box.y + ancestor.clientTop;
        if (!box || (bx && (!Number.isFinite(x) || !Number.isFinite(ancestor.clientWidth) || ancestor.clientWidth < 0)) ||
            (by && (!Number.isFinite(y) || !Number.isFinite(ancestor.clientHeight) || ancestor.clientHeight < 0)))
          return { known: false, clip: null };
        if (clip) {
          clip = intersect(clip, {
            x: bx ? x : clip.x, y: by ? y : clip.y,
            width: bx ? ancestor.clientWidth : clip.width,
            height: by ? ancestor.clientHeight : clip.height
          });
        }
      }
      return { known: true, clip };
    };
    if (!editor || !scroller || !outerScroller || !manuscript || !main) reasons.push("missing-prose-owner");
    else {
      let clip = safe;
      const boxes = [clientRect(outerScroller), clientRect(scroller), rect(manuscript), rect(main)];
      for (const box of boxes) clip = clip && box && intersect(clip, box);
      if (!clip) reasons.push("missing-prose-clip");
      else for (const [index, line] of lines.entries()) {
        const clipped = clippedLine(line, clip);
        if (!clipped.known) { reasons.push("unqualified-prose-ancestor-clip"); break; }
        const range = document.createRange();
        range.selectNodeContents(line);
        const fragments = [...range.getClientRects()].map(r => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
          .filter(r => r.width > 0 && r.height > 0);
        const visibleFragments = clipped.clip ? fragments.map(r => intersect(r, clipped.clip)).filter(Boolean) : [];
        if (prose.length + visibleFragments.length > 512) { reasons.push("prose-fragment-limit"); break; }
        prose.push(...visibleFragments);
        for (const r of visibleFragments) {
          const x = r.x + r.width / 2, y = r.y + r.height / 2;
          if (hit(line, x, y)) continue;
          if (coveredByBubble(x, y)) intentionallyCoveredFragments++;
          else reasons.push("visible-prose-pointer-obstructed");
        }
        if (index < 2) {
          const expectedLine = index === 0 ? expected.firstLine : expected.secondLine;
          const full = !!clipped.clip && line.textContent === expectedLine && fragments.length > 0 &&
            fragments.every(r => inside(r, clipped.clip));
          firstTwo.push(full);
          firstTwoReadable.push(full && fragments.every(r => hit(line, r.x + r.width / 2, r.y + r.height / 2)));
        }
      }
    }
    if (firstTwo.length !== 2 || !firstTwo.every(Boolean)) reasons.push("first-two-prose-lines-not-fully-in-view");
    if (!intentionallyCoverInactiveProse && (firstTwoReadable.length !== 2 || !firstTwoReadable.every(Boolean)))
      reasons.push("first-two-prose-lines-not-fully-readable");
    // Include live viewport-visible caret/selection, all header/nav/action controls, chat composer,
    // explicit approvals, notices and Stop targets. Do not expand an entire paragraph's block box.
    const protectedRects = [], bubblePlacementRects = [];
    // The compact avatar may use a measured vacant manuscript-meta gutter, never
    // the actual chapter/word/line text or the native title field just below it.
    // Chrome scrolls with the exact outer manuscript scrollport, not the inner
    // CodeMirror body. Protect only actually visible fragments/field bounds.
    const pageOwner = editor?.closest(".manuscript-page");
    const pageMatches = all(".manuscript-page", workspace);
    const shortMedia=matchMedia("(min-width: 480px) and (max-width: 999px) and (max-height: 480px) and (orientation: landscape)").matches;
    const ordinaryNavs=[...workspace.querySelectorAll(':scope > nav.workspace-mobile-actions[aria-label="Workspace actions"]')];
    const ordinaryUltra=!!(expected.ordinaryUltra&&((expected.width===480&&expected.height===280)||(expected.width===568&&expected.height===260))&&shortMedia&&ordinaryNavs.length===1&&visible(ordinaryNavs[0])&&
      workspace.querySelectorAll('button[data-testid="mobile-workspace-menu"]').length===0);
    const structuralMeta=pageOwner?[...pageOwner.querySelectorAll(".manuscript-meta")]:[];
    const fit=ordinaryUltra&&structuralMeta.length===1?structuralMeta[0].getAttribute("data-ultrashort-count-fit"):null;
    const shortCounts=shortMedia&&(!ordinaryUltra||fit==="qualified");
    const metaMatches = pageOwner ? (shortCounts?[...pageOwner.querySelectorAll(".manuscript-meta")]:all(".manuscript-meta", pageOwner)) : [];
    const titleMatches = pageOwner ? all('input.chapter-title[aria-label="Chapter title"]', pageOwner) : [];
    const meta = metaMatches.length === 1 ? metaMatches[0] : null;
    const chapterTitle = titleMatches.length === 1 ? titleMatches[0] : null;
    let metadataFragments = 0, titleVisibleRect = null;
    if (!outerScroller || !main || !pageOwner || pageMatches.length !== 1 || pageMatches[0] !== pageOwner ||
        !outerScroller.contains(pageOwner) || !meta || !chapterTitle || chapterTitle.tagName !== "INPUT")
      reasons.push("missing-exact-manuscript-chrome-owner");
    else {
      const boxes = [clientRect(outerScroller), rect(pageOwner), rect(main)];
      let chromeClip = safe;
      for (const box of boxes) chromeClip = chromeClip && box && intersect(chromeClip, box);
      const top = outerScroller.scrollTop === 0;
      if (!Number.isFinite(outerScroller.scrollTop) || outerScroller.scrollTop < 0 ||
          ((expected.state === "idle-avatar" || expected.state === "owner-absent") && !top))
        reasons.push("initial-manuscript-chrome-not-at-top");
      if (!chromeClip) reasons.push("missing-manuscript-chrome-clip");
      else {
        // A truly screen-reader-only, noninteractive node is accessible content,
        // not painted metadata. Do not infer that from a CSS class or aria-hidden.
        const screenReaderOnly = parent => {
          for (let el = parent; el && el !== meta; el = el.parentElement) {
            const style = getComputedStyle(el), box = rect(el);
            // Pinned Tailwind 4.3.3 sr-only uses clip-path: inset(50%), not legacy clip:rect.
            // Admit only a zero-area clip, never an arbitrary clipped or masked control.
            const legacyZeroClip = /^rect\(0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?\)$/.test(style.clip ?? "");
            const zeroInset = /^inset\(50%(?: 50%){0,3}\)$/.test(style.clipPath ?? "");
            const zeroClip = (legacyZeroClip && (!style.clipPath || style.clipPath === "none")) ||
              (zeroInset && (style.clip === "auto" || legacyZeroClip));
            if (style.position === "absolute" && zeroClip && style.transform === "none" &&
                (!style.maskImage || style.maskImage === "none") && box && box.width >= 0 && box.height >= 0 &&
                box.width <= 1 && box.height <= 1 && ["hidden","clip"].includes(style.overflowX) &&
                ["hidden","clip"].includes(style.overflowY) &&
                !el.matches('button,input,select,textarea,a[href],[role="button"],[tabindex],[contenteditable="true"]') &&
                !el.querySelector('button,input,select,textarea,a[href],[role="button"],[tabindex],[contenteditable="true"]'))
              return true;
          }
          return false;
        };
        let headerCountText = false;
        if (shortCounts) {
          const headers=[...workspace.querySelectorAll(':scope > [data-testid="workspace-header"]')];
          const counts=[...workspace.querySelectorAll('[data-testid="workspace-chapter-counts-target"]')];
          const groups=[...workspace.querySelectorAll('[data-testid="workspace-chapter-summary"]')];
          const header=headers.length===1?headers[0]:null, count=counts.length===1?counts[0]:null;
          const group=groups.length===1?groups[0]:null;
          const headerClip=header&&rect(header)&&intersect(safe,rect(header));
          const nativeMenu=header&&exact('button[data-testid="mobile-workspace-menu"]',header);
          const fallback=ordinaryUltra&&group?.children.length===2&&group.firstElementChild===count&&
            group.lastElementChild?.matches('p[data-testid="workspace-chapter-summary-fallback"]')?group.lastElementChild:null;
          const branch=ordinaryUltra?!!(fallback&&group.classList.contains("workspace-ultrashort-counts-probe")&&
            fallback.childNodes.length===1&&fallback.firstChild?.nodeType===Node.TEXT_NODE&&fallback.textContent==="1 chapter · 292 words"&&
            getComputedStyle(fallback).display==="none"&&fallback.getClientRects().length===0):!!(nativeMenu&&group?.children.length===1);
          const owner=!!(header&&branch&&count&&visible(count)&&count.tagName==="P"&&group?.tagName==="SECTION"&&
            group.getAttribute("role")===null&&group.getAttribute("aria-label")==="Saved book total: 1 chapter · 292 words"&&
            count.parentElement===group&&group.closest('[data-testid="workspace-header"]')===header&&
            count.childNodes.length===1&&count.firstChild?.nodeType===Node.TEXT_NODE&&count.textContent==="Chapter 1 · 292 words"&&
            !count.closest('[inert],[aria-hidden="true"]')&&
            workspace.querySelectorAll('[data-testid="manuscript-chapter-counts"]').length===0&&
            workspace.querySelectorAll('[data-testid="manuscript-line-count"]').length===1&&
            meta.querySelectorAll(':scope > [data-testid="manuscript-line-count"]').length===1&&
            meta.classList.contains("manuscript-meta--counts-portaled"));
          if (owner&&headerClip) {
            const line=meta.querySelector(':scope > [data-testid="manuscript-line-count"]');
            const clipped=clippedLine(count,headerClip),range=document.createRange();
            range.selectNodeContents(count);
            const fragments=[...range.getClientRects()].map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}));
            if (line?.textContent==="24 lines"&&screenReaderOnly(line)&&clipped.known&&clipped.clip&&fragments.length&&fragments.length<=128&&
                fragments.every(r=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0&&inside(r,clipped.clip)&&
                  (ordinaryUltra?[r.y+Math.min(1,r.height/4),r.y+r.height/2,r.y+r.height-Math.min(1,r.height/4)].every(y=>
                    [r.x+Math.min(1,r.width/4),r.x+r.width/2,r.x+r.width-Math.min(1,r.width/4)].every(x=>hit(count,x,y))):
                    hit(count,r.x+r.width/2,r.y+r.height/2)))) {
              headerCountText=true;
              metadataFragments+=fragments.length;
              protectedRects.push(...fragments);
            }
          }
          if(!headerCountText)reasons.push("missing-qualified-header-chapter-count");
          const marker=[...meta.querySelectorAll(".manuscript-replace-control,.manuscript-voice-inline-visible")];
          const mb=rect(meta),ms=getComputedStyle(meta);
          // The one empty actual VoiceButton permission announcer is semantically
          // screen-reader-only at idle. All other visible status/control nodes count.
          const permissionNodes=[...meta.querySelectorAll(':scope > span.ml-auto.inline-flex.max-w-full.flex-wrap.items-center.gap-2 > span.inline-flex.min-w-0.items-center.gap-2 > span[role="status"][aria-live="polite"][id]')];
          const permission=permissionNodes.length===1?permissionNodes[0]:null;
          const emptyPermission=permission&&permission.childNodes.length===0&&permission.textContent===""&&
            permission.id.length>0&&document.querySelectorAll("#"+CSS.escape(permission.id)).length===1&&
            permission.classList.contains("sr-only")&&!permission.closest('[hidden],[inert],[aria-hidden="true"]')&&screenReaderOnly(permission)?permission:null;
          const inlineControls=all('button,input,select,textarea,[role="button"],[role="status"],[data-testid="voice-receipt"]',meta).filter(node=>node!==emptyPermission);
          const zero=mb&&mb.height===0&&ms.marginBottom==="0px"&&ms.marginTop==="0px"&&inlineControls.length===0;
          if(marker.length?(!visible(meta)||!marker.every(visible)):!zero)reasons.push("unqualified-short-manuscript-count-row");
        }
        const walker = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode(), visited = 0, textNodes = headerCountText ? 1 : 0;
        while (node) {
          if (++visited > 128) { reasons.push("metadata-text-bound"); break; }
          const parent = node.parentElement;
          // Actual controls in this row are already protected separately below.
          if (parent && visible(parent) && node.textContent?.trim() && !screenReaderOnly(parent) &&
              !parent.closest('button,input,textarea,select,[role="button"]')) {
            textNodes++;
            const clipped = clippedLine(parent, chromeClip);
            if (!clipped.known) { reasons.push("unqualified-metadata-ancestor-clip"); break; }
            const range = document.createRange();
            range.selectNodeContents(node);
            const fragments = [...range.getClientRects()].map(r => ({ x:r.x,y:r.y,width:r.width,height:r.height }));
            if (!fragments.some(r => r.width > 0 && r.height > 0) || fragments.length > 128 ||
                fragments.some(r => ![r.x,r.y,r.width,r.height].every(Number.isFinite))) {
              reasons.push("unqualified-metadata-text-range"); break;
            }
            if (clipped.clip) for (const fragment of fragments) {
              if (fragment.width <= 0 || fragment.height <= 0) continue;
              const part = intersect(fragment, clipped.clip);
              if (!part) continue;
              if (++metadataFragments > 128) { reasons.push("metadata-fragment-bound"); break; }
              protectedRects.push(part);
              if (!hit(parent, part.x + part.width / 2, part.y + part.height / 2))
                reasons.push("metadata-text-pointer-obstructed");
            }
          }
          node = walker.nextNode();
        }
        if (!textNodes) reasons.push("missing-metadata-text");
        if (top && metadataFragments === 0) reasons.push("top-manuscript-metadata-not-visible");
        // Title is an interactive element, so protect its full visible border box,
        // not only its own inner client/text clipping area.
        const titleClip = clippedLine(chapterTitle.parentElement, chromeClip), titleBox = rect(chapterTitle);
        if (!titleClip.known || !titleBox || titleBox.width <= 0 || titleBox.height <= 0)
          reasons.push("unqualified-manuscript-title-clip");
        else {
          if (top && (!titleClip.clip || !inside(titleBox,titleClip.clip)))
            reasons.push("top-manuscript-title-not-fully-visible");
          if (titleClip.clip) titleVisibleRect = intersect(titleBox, titleClip.clip);
          if (titleVisibleRect) {
            protectedRects.push(titleVisibleRect);
            const r = titleVisibleRect, x = r.x + r.width / 2, y = r.y + r.height / 2;
            const dx = Math.min(2,r.width/2), dy = Math.min(2,r.height/2);
            if (![[x,y],[r.x+dx,y],[r.x+r.width-dx,y],[x,r.y+dy],[x,r.y+r.height-dy]]
                .every(([px,py])=>hit(chapterTitle,px,py))) reasons.push("manuscript-title-pointer-obstructed");
          }
        }
      }
    }
    const pushProtected = (el) => {
      const box = rect(el);
      const clipped = box && intersect(box, safe);
      if (clipped) {
        protectedRects.push(clipped);
        if (el.matches("button,input,textarea,select") && !hit(el, clipped.x + clipped.width / 2, clipped.y + clipped.height / 2))
          reasons.push("workspace-control-pointer-obstructed");
      }
    };
    for (const el of all('[data-testid="workspace-header"] button, [data-testid="workspace-header"] input, ' +
      '[data-testid="workspace-header"] h1, [data-testid="workspace-header"] p, [data-testid="save-status"], ' +
      '.workspace-mobile-actions button, [data-testid="chapter-rail"] button, ' +
      '[data-testid="chat-panel"] textarea, [data-testid="chat-panel"] button, [data-testid="chat-panel"] select, ' +
      '.cm-cursor, .cm-selectionBackground, .manuscript-meta button', workspace)) pushProtected(el);
    // Critical dialogs, approvals, notices and Stop targets can be portaled directly under
    // document.body. Never omit them merely because they are outside the workspace subtree.
    // Exclude only actual descendants of the exact own avatar/bubble portal; those controls
    // are separately validated below and a duplicate/ambiguous portal earns no exclusion.
    const isOwnOverlay = el => (avatarPortal?.contains(el) || bubblePortal?.contains(el)) === true;
    const criticalSelector = '[data-testid="app-notice"], [role="alert"], [role="alertdialog"], [role="dialog"], [aria-modal="true"], ' +
      '[data-testid="agent-approval"], [data-testid="chat-stop"], [data-testid="plan-window-stop"], ' +
      '[data-testid="agent-options-stop"], [data-testid="ambient-stop-speaking"], .chat-sheet-composer, ' +
      [contract.listeningStop, contract.turnStop, contract.readingStop, contract.retryListeningStop, contract.retryTurnStop].join(", ");
    for (const el of all(criticalSelector)) {
      if (!isOwnOverlay(el)) pushProtected(el);
    }
    // The avatar may use a genuine vacant titlebar gutter. A conversation card instead
    // protects the complete surrounding navigation/rail/chat surfaces as placement obstacles.
    for (const el of all('[data-testid="workspace-header"], [data-testid="chapter-rail"], ' +
      '[data-testid="chat-panel"], nav[aria-label="Workspace actions"]')) {
      if (!isOwnOverlay(el)) {
        const box = rect(el);
        const clipped = box && intersect(box, safe);
        if (clipped) bubblePlacementRects.push(clipped);
      }
    }
    const selection = document.getSelection();
    if (selection?.rangeCount && editor?.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
      for (let i = 0; i < selection.rangeCount; i++) {
        for (const r of selection.getRangeAt(i).getClientRects()) {
          const selected = { x: r.x - 1, y: r.y, width: Math.max(2, r.width + 2), height: r.height };
          const clipped = intersect(selected, safe);
          if (clipped) protectedRects.push(clipped);
        }
      }
    }
    if (protectedRects.length + prose.length > 1024) reasons.push("protected-rect-limit");

    // Count each actual visible role independently of expected presence and target validity.
    // Never turn two visible unexpected controls into null/absence through exact().
    const overlayRoles = ["avatarSurface", "avatarButton", "bubbleSurface", "bubbleClose", "bubbleMove",
      "collapseBlocked", "listeningStop", "turnStop", "readingStop", "retryListeningStop",
      "retryTurnStop", "menuToggle", "readingToggle", "composer", "send"];
    const roleNodes = {};
    for (const role of overlayRoles) {
      const nodes = all(contract[role]);
      if (nodes.length > 1) reasons.push("ambiguous-visible-overlay-" + role);
      roleNodes[role] = nodes[0] ?? null;
    }
    const physicalControls = new Set();
    for (const role of ["avatarButton", "bubbleClose", "bubbleMove", "listeningStop", "turnStop", "readingStop",
      "retryListeningStop", "retryTurnStop", "menuToggle", "readingToggle", "composer", "send"]) {
      const node = roleNodes[role];
      if (!node) continue;
      if (physicalControls.has(node)) reasons.push("aliased-physical-overlay-control");
      physicalControls.add(node);
    }
    const avatar = roleNodes.avatarSurface, avatarButton = roleNodes.avatarButton;
    const bubble = roleNodes.bubbleSurface, bubbleClose = roleNodes.bubbleClose,
      bubbleMove = roleNodes.bubbleMove, collapseBlocked = roleNodes.collapseBlocked;
    const wantedAvatar = expected.state !== "owner-absent";
    const wantedBubble = ["bubble-open", "active-bubble", "unconfirmed-bubble"].includes(expected.state);
    const wantedClose = wantedBubble && expected.collapseAllowed;
    const wantedBlocked = wantedBubble && !expected.collapseAllowed;
    if (wantedAvatar !== !!avatar || wantedAvatar !== !!avatarButton || wantedBubble !== !!bubble ||
        wantedClose !== !!bubbleClose || wantedBubble !== !!bubbleMove || wantedBlocked !== !!collapseBlocked ||
        wantedBlocked !== (expected.collapseBlockedText !== null)) reasons.push("overlay-state-mismatch");

    // Actual distinct body-level portals. With a non-stacking display-contents wrapper, the two
    // fixed surfaces share the body stacking context. A fixed portal may itself own the layer,
    // but then must be measured as the actual complete surface, not an intervening fake wrapper.
    const layer = (el, portal) => {
      if (!el || !portal || portal.parentElement !== document.body || workspace.contains(portal)) return null;
      const wrapper = getComputedStyle(portal);
      if (el !== portal && (el.parentElement !== portal || wrapper.display !== "contents" ||
          wrapper.opacity !== "1" || wrapper.transform !== "none" || wrapper.isolation !== "auto" ||
          wrapper.filter !== "none" || wrapper.zIndex !== "auto")) return null;
      const style = getComputedStyle(el);
      const z = Number(style.zIndex);
      if (style.position !== "fixed" || style.zIndex === "auto" || !Number.isSafeInteger(z) || z <= 0) return null;
      const box = rect(el);
      if (!box || !inside(box, safe)) return null;
      return { box, z };
    };
    const avatarLayer = layer(avatar, avatarPortal), bubbleLayer = layer(bubble, bubblePortal);
    const avatarTarget = avatarButton && target(avatarButton, safe);
    const bubbleTarget = bubbleClose && target(bubbleClose, safe);
    const moveTarget = bubbleMove && target(bubbleMove, safe);
    if (wantedAvatar && (!avatarLayer || !avatarTarget || !avatar.contains(avatarButton) ||
        avatarTarget.width !== 44 || avatarTarget.height !== 44 || !inside(avatarTarget, avatarLayer.box)))
      reasons.push("avatar-safe-exact44-layer-target");
    if (wantedBubble && (!bubbleLayer || !avatarLayer || avatarPortal === bubblePortal || bubbleLayer.z <= avatarLayer.z ||
        !moveTarget || !bubble.contains(bubbleMove) || !inside(moveTarget, bubbleLayer.box) ||
        (wantedClose && (!bubbleTarget || bubbleClose === bubbleMove || !bubble.contains(bubbleClose) ||
          !inside(bubbleTarget, bubbleLayer.box) || overlap(bubbleTarget, moveTarget))) ||
        (wantedBlocked && (!collapseBlocked || !bubble.contains(collapseBlocked) ||
          collapseBlocked.tabIndex >= 0 || collapseBlocked.matches('button,a[href],input,textarea,select,[role="button"]'))) ||
        overlap(bubbleLayer.box, avatarLayer.box)))
      reasons.push("bubble-safe-higher-layer-target");
    if (avatarLayer && [...protectedRects, ...prose].some(box => overlap(box, avatarLayer.box)))
      reasons.push("avatar-blocks-prose-or-control");
    const bubbleProtected = [...protectedRects, ...bubblePlacementRects];
    if (bubbleLayer && bubbleProtected.some(box => overlap(box, bubbleLayer.box))) reasons.push("bubble-blocks-active-control");
    if (bubbleLayer && !intentionallyCoverInactiveProse && prose.some(box => overlap(box, bubbleLayer.box)))
      reasons.push("unsolicited-bubble-blocks-prose");

    // Independently prove strict no-overlap unavailable via a finite rectangle-edge search.
    // This deliberately refuses if the complete actual measured obstacle set exceeds the bound;
    // uncertainty or dropped prose may never be translated into permission to cover it.
    let strictFitExists = null;
    if (wantedBubble && bubbleLayer && intentionallyCoverInactiveProse) {
      const clearance = px(inset.getPropertyValue("--space-1"));
      const workspaceBox = rect(workspace);
      const candidateArea = Number.isFinite(clearance) && clearance >= 0 && workspaceBox
        ? intersect({ x: safe.x + clearance, y: safe.y + clearance,
          width: safe.width - 2 * clearance, height: safe.height - 2 * clearance }, workspaceBox) : null;
      const unique = [...new Map([...bubbleProtected, ...prose, ...(avatarLayer ? [avatarLayer.box] : [])]
        .map(box => [JSON.stringify(box), box])).values()];
      if (!candidateArea || unique.length > 128 || !inside(bubbleLayer.box, candidateArea)) {
        reasons.push("strict-fit-evidence-unqualified");
      } else {
        const width = bubbleLayer.box.width, height = bubbleLayer.box.height;
        const minX = candidateArea.x, minY = candidateArea.y,
          maxX = candidateArea.x + candidateArea.width - width, maxY = candidateArea.y + candidateArea.height - height;
        const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
        const obstacles = unique.map(r => ({ x: r.x - clearance, y: r.y - clearance,
          width: r.width + 2 * clearance, height: r.height + 2 * clearance })).filter(r => overlap(r, candidateArea));
        const xs = new Set([minX, maxX]), ys = new Set([minY, maxY]);
        for (const obstacle of obstacles) {
          xs.add(clamp(obstacle.x - width, minX, maxX));
          xs.add(clamp(obstacle.x + obstacle.width, minX, maxX));
          ys.add(clamp(obstacle.y - height, minY, maxY));
          ys.add(clamp(obstacle.y + obstacle.height, minY, maxY));
        }
        strictFitExists = false;
        search: for (const y of ys) for (const x of xs) {
          const card = { x, y, width, height };
          if (!obstacles.some(obstacle => overlap(card, obstacle))) { strictFitExists = true; break search; }
        }
        if (strictFitExists) reasons.push("strict-no-overlap-placement-available");
      }
    } else if (expected.proseOverlapReceipt === "strict-no-fit") reasons.push("inactive-overlap-owner-not-qualified");
    const stops = {};
    for (const [role, field] of [["listening", "listeningStop"], ["turn", "turnStop"],
      ["reading", "readingStop"], ["retry-listening", "retryListeningStop"], ["retry-turn", "retryTurnStop"]]) {
      const control = roleNodes[field];
      const eligible = expected.eligibleStops.includes(role);
      const measured = control && target(control, safe);
      if (eligible && (!wantedBubble || !measured || !bubble || !bubble.contains(control) ||
          !bubbleLayer || !inside(measured, bubbleLayer.box))) reasons.push("eligible-stop-not-exposed-" + role);
      if (!eligible && semanticallyEnabled(control)) reasons.push("unexpected-actionable-stop-" + role);
      stops[role] = measured ?? null;
    }
    const ownMenu = roleNodes.menuToggle, ownReading = roleNodes.readingToggle;
    const menuToggleTarget = ownMenu && target(ownMenu, safe);
    const readingToggleTarget = ownReading && target(ownReading, safe);
    let menuExpanded = false;
    if (expected.menuToggleAvailable) {
      const regions = bubble ? [...bubble.querySelectorAll('[data-testid="floating-voice-conversation-details"]')] : [];
      const region = regions.length === 1 ? regions[0] : null;
      menuExpanded = !!region && visible(region);
      if (!wantedBubble || !ownMenu || !menuToggleTarget || !bubble || !bubble.contains(ownMenu) ||
          !bubbleLayer || !inside(menuToggleTarget,bubbleLayer.box) ||
          ownMenu.getAttribute("data-testid") !== "floating-voice-conversation-options" ||
          ownMenu.textContent?.trim() !== "Reading actions & options" || !region?.id ||
          ownMenu.getAttribute("aria-controls") !== region.id ||
          ownMenu.getAttribute("aria-expanded") !== String(expected.menuExpanded) ||
          region.hidden === expected.menuExpanded || menuExpanded !== expected.menuExpanded)
        reasons.push("actual-reading-actions-menu-not-exposed");
    } else if (ownMenu) reasons.push("unexpected-reading-actions-menu");
    if (expected.readingToggleLabel !== null) {
      if (!wantedBubble || !ownReading || !readingToggleTarget || !bubble || !bubble.contains(ownReading) ||
          !bubbleLayer || !inside(readingToggleTarget,bubbleLayer.box) ||
          ownReading.getAttribute("aria-label") !== expected.readingToggleLabel)
        reasons.push("actual-reading-toggle-not-exposed");
    } else if (ownReading) reasons.push("unexpected-reading-toggle");
    const ownComposer = roleNodes.composer, ownSend = roleNodes.send;
    const composerTarget = ownComposer && target(ownComposer, safe, true);
    const sendTarget = ownSend && target(ownSend, safe);
    for (const [role, node, measured, available] of [
      ["composer", ownComposer, composerTarget, expected.composerAvailable],
      ["send", ownSend, sendTarget, expected.sendAvailable]
    ]) {
      if (available && (!wantedBubble || !node || !measured || !bubble || !bubble.contains(node) ||
          !bubbleLayer || !inside(measured, bubbleLayer.box))) reasons.push("bubble-" + role + "-not-exposed");
      if (!available && semanticallyEnabled(node)) reasons.push("unexpected-actionable-bubble-" + role);
    }
    // A text fragment's full geometry must fit all actual inner scroll/clipping ancestors;
    // a center hit inside a partly clipped range is not evidence of fully legible text.
    const textFitsAncestorClips = (node, fragment) => {
      const clipping = ["hidden", "clip", "auto", "scroll", "overlay"];
      for (let parent = node; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if ((style.clipPath && style.clipPath !== "none") || (style.maskImage && style.maskImage !== "none")) return false;
        const bx = clipping.includes(style.overflowX), by = clipping.includes(style.overflowY);
        if (!bx && !by) continue;
        if (style.transform !== "none") return false;
        const outer = parent.getBoundingClientRect();
        const x = outer.x + parent.clientLeft, y = outer.y + parent.clientTop;
        if ((bx && (!Number.isFinite(x) || parent.clientWidth <= 0 || fragment.x < x ||
            fragment.x + fragment.width > x + parent.clientWidth)) ||
            (by && (!Number.isFinite(y) || parent.clientHeight <= 0 || fragment.y < y ||
            fragment.y + fragment.height > y + parent.clientHeight))) return false;
      }
      return true;
    };
    let collapseBlockedVisible = false;
    if (wantedBlocked && collapseBlocked && bubbleLayer) {
      const range = document.createRange();
      range.selectNodeContents(collapseBlocked);
      const fragments = [...range.getClientRects()].map(r => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
        .filter(r => r.width > 0 && r.height > 0);
      collapseBlockedVisible = collapseBlocked.textContent === expected.collapseBlockedText && fragments.length > 0 &&
        fragments.every(r => inside(r, bubbleLayer.box) && inside(r, safe) && textFitsAncestorClips(collapseBlocked, r) &&
          hit(collapseBlocked, r.x + r.width / 2, r.y + r.height / 2));
      if (!collapseBlockedVisible) reasons.push("blocked-collapse-text-not-exposed");
    }
    const messages = {};
    for (const [role, selector] of [["human", contract.humanMessage], ["assistant", contract.assistantMessage],
      ["status", contract.statusMessage]]) {
      const nodes = all(selector);
      const texts = expected.messages[role];
      if (nodes.length !== texts.length) reasons.push("bubble-message-count-" + role);
      messages[role] = nodes.map((node, index) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const fragments = [...range.getClientRects()].map(r => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
          .filter(r => r.width > 0 && r.height > 0);
        const textVisible = wantedBubble && bubble && bubbleLayer && bubble.contains(node) &&
          node.textContent === texts[index] && fragments.length > 0 &&
          fragments.every(r => inside(r, bubbleLayer.box) && inside(r, safe) && textFitsAncestorClips(node, r) &&
            hit(node, r.x + r.width / 2, r.y + r.height / 2));
        if (!textVisible || node.scrollWidth > node.clientWidth) reasons.push("bubble-exact-message-wrap-" + role);
        return { fragments: fragments.length, visible: !!textVisible };
      });
    }
    if (wantedBubble && Object.values(messages).flat().length === 0) reasons.push("missing-actual-bubble-text");
    if (!wantedBubble && Object.values(messages).flat().length !== 0) reasons.push("closed-bubble-retained-painted-text");
    return { state: expected.state, theme: expected.theme, viewport: { width: innerWidth, height: innerHeight },
      safe, documentFlow, flow, firstTwo, firstTwoReadable, intentionallyCoveredFragments,
      proseFragments: prose.length, manuscriptChrome: { metadataFragments, titleVisibleRect },
      protectedCount: protectedRects.length,
      avatar: avatarLayer, avatarTarget, bubble: bubbleLayer, bubbleTarget, moveTarget, strictFitExists,
      collapseBlockedVisible, messages, stops, menuToggleTarget, readingToggleTarget, menuExpanded, composerTarget, sendTarget,
      reasons: [...new Set(reasons)].sort() };
  }, {contract,expected:shortReading&&expected.state==="idle-avatar"&&
    (expected.width===480&&expected.height===280||expected.width===568&&expected.height===260)?{...expected,ordinaryUltra:true}:expected});
}

/** Fail closed when a same-owner matched state changes flow or measured evidence. The outer
 * runner still checks immutable actual source state, physical owner and ordinary keyboard
 * focus actions before calling this; a result does not authorize a provider or UI owner. */
export function checkOverlayCaptureSequence(samples) {
  if (!Array.isArray(samples) || samples.length !== OVERLAY_STATES.length) return false;
  const reference = samples[0];
  return !!reference && samples.every((sample, index) => !!sample &&
    sample.state === OVERLAY_STATES[index] && sample.reasons?.length === 0 &&
    sample.theme === reference.theme && isDeepStrictEqual(sample.viewport, reference.viewport) &&
    isDeepStrictEqual(sample.safe, reference.safe) && isDeepStrictEqual(sample.documentFlow, reference.documentFlow) &&
    isDeepStrictEqual(sample.flow, reference.flow) && isDeepStrictEqual(sample.firstTwo, reference.firstTwo));
}

/** Independently checked active/unconfirmed owner presentation is measured against the same
 * exact no-flow baseline, without attributing operation authority to the geometry evidence. */
export function checkOverlayActiveFrame(reference, sample) {
  return !!reference && !!sample && reference.state === "owner-absent" &&
    ACTIVE_OVERLAY_STATES.includes(sample.state) && reference.reasons?.length === 0 && sample.reasons?.length === 0 &&
    sample.theme === reference.theme && isDeepStrictEqual(sample.viewport, reference.viewport) &&
    isDeepStrictEqual(sample.safe, reference.safe) && isDeepStrictEqual(sample.documentFlow, reference.documentFlow) &&
    isDeepStrictEqual(sample.flow, reference.flow) && isDeepStrictEqual(sample.firstTwo, reference.firstTwo);
}

/** A single synthetic PNG is accepted only when the entire measured pre/post evidence agrees.
 * No screenshot masks, retry, hidden test styling or partial-success receipt. */
export async function captureOverlayFrame(page, contract, expected) {
  const before = await measureFloatingAgentOverlay(page, contract, expected);
  if (before.reasons.length) throw new Error("overlay capture geometry refused");
  const png = await page.screenshot({ animations: "disabled", caret: "hide" });
  const after = await measureFloatingAgentOverlay(page, contract, expected);
  if (!isDeepStrictEqual(before, after)) throw new Error("overlay capture geometry changed");
  return { png, evidence: before };
}
