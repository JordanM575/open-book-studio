/** Read-only observation of one exact actual shared Dialog Close control.
 * The caller must independently retain/open/close the real dialog and verify
 * focus restoration, editor ownership, source/cold custody and zero port work.
 * Do not use this receipt as action authority or as a claim about focus styling. */
export async function observeSharedDialogClose(page, dialog, close) {
  try {
    return await page.evaluate(({ dialog, close }) => {
      const doc = document, view = window, viewport = view.visualViewport;
      const root = doc.getElementById("root");
      const fail = (code, numbers = [], hits = null) => ({ proof:null, diagnostic:{ code, numbers, ...(hits ? { hits } : {}) } });
      if (!root || !viewport || viewport.scale !== 1 || viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 ||
          ![view.innerWidth, view.innerHeight, viewport.width, viewport.height].every(Number.isFinite) ||
          !(dialog instanceof HTMLElement) || !(close instanceof HTMLButtonElement) || !dialog.isConnected || !close.isConnected ||
          dialog.getAttribute("data-slot") !== "dialog-content" || dialog.getAttribute("data-state") !== "open" ||
          dialog.getAttribute("role") !== "dialog" || close.getAttribute("aria-label") !== "Close" ||
          close.disabled || close.matches(":disabled") || !Number.isFinite(close.tabIndex) || close.tabIndex < 0) return fail("admission");
      const headings = dialog.querySelectorAll(':scope > [data-slot="dialog-heading-row"]');
      const closes = dialog.querySelectorAll('button[aria-label="Close"]');
      const frame = dialog.closest('[data-slot="dialog-safe-frame"]');
      if (headings.length !== 1 || closes.length !== 1 || closes[0] !== close || close.parentElement !== headings[0] ||
          !frame || !frame.isConnected || !frame.contains(dialog) || close.children.length !== 1 ||
          !(close.firstElementChild instanceof SVGSVGElement) ||
          !Array.from(close.childNodes).every(n => n === close.firstElementChild || n.nodeType === Node.COMMENT_NODE ||
            n.nodeType === Node.TEXT_NODE && n.textContent === "")) return fail("heading-owner");
      const svg = close.firstElementChild;
      const visible = node => {
        if (!node.isConnected || !node.getClientRects().length || node.closest("[hidden],[inert],[aria-hidden=true]")) return false;
        for (let current = node; current; current = current.parentElement) {
          const s = getComputedStyle(current), opacity = Number(s.opacity);
          if (s.display === "none" || s.visibility !== "visible" || !Number.isFinite(opacity) || opacity <= 0) return false;
        }
        return true;
      };
      const dialogs = Array.from(doc.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(visible);
      if (dialogs.length !== 1 || dialogs[0] !== dialog ||
          close.closest('[aria-disabled=true],fieldset[disabled]') || !visible(close)) return fail("visible-owner",[dialogs.length]);
      // The icon itself can correctly be aria-hidden while its named native
      // owner stays exposed. Check its actual rendered geometry instead.
      const svgStyle = getComputedStyle(svg);
      if (!svg.isConnected || !svg.getClientRects().length || svgStyle.display === "none" ||
          svgStyle.visibility !== "visible" || !Number.isFinite(Number(svgStyle.opacity)) || Number(svgStyle.opacity) <= 0) return fail("svg-visible");
      const shapes = Array.from(svg.children);
      if (!shapes.length || shapes.length > 8 || shapes.some(node => {
        if (!(node instanceof SVGGraphicsElement)) return true;
        const style = getComputedStyle(node), b = node.getBBox();
        const stroke = style.stroke !== "none" && Number.parseFloat(style.strokeWidth) > 0 && Number(style.strokeOpacity) > 0;
        const fill = style.fill !== "none" && Number(style.fillOpacity) > 0;
        return style.display === "none" || style.visibility !== "visible" || !Number.isFinite(Number(style.opacity)) || Number(style.opacity) <= 0 ||
          !(stroke || fill) || ![b.x,b.y,b.width,b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0;
      })) return fail("svg-shapes",[shapes.length]);
      const rect = node => {
        const b = node.getBoundingClientRect();
        return [b.x,b.y,b.width,b.height].every(n => Number.isFinite(n) && Math.abs(n) <= 4096) && b.width > 0 && b.height > 0 ?
          { x:b.x, y:b.y, width:b.width, height:b.height } : null;
      };
      const inside = (a,b) => !!a && !!b && a.x >= b.x && a.y >= b.y &&
        a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
      const target = rect(close), glyph = rect(svg), heading = rect(headings[0]), dialogBox = rect(dialog), frameBox = rect(frame);
      const rootStyle = getComputedStyle(root);
      const px = s => /^\d+(?:\.\d+)?px$/.test(s.trim()) ? Number.parseFloat(s) : NaN;
      const left = px(rootStyle.paddingLeft), top = px(rootStyle.paddingTop);
      const right = Math.min(view.innerWidth, viewport.width) - px(rootStyle.paddingRight);
      const bottom = Math.min(view.innerHeight, viewport.height) - px(rootStyle.paddingBottom);
      const safe = { x:left, y:top, width:right-left, height:bottom-top };
      if (![left,top,right,bottom].every(Number.isFinite) || right <= left || bottom <= top) return fail("safe-area");
      if (!target || target.width !== 44 || target.height !== 44) return fail("native-size",target ? [target.width,target.height] : []);
      if (!glyph) return fail("glyph-box");
      if (!inside(glyph,target)) return fail("glyph-containment");
      if (!inside(target,heading)) return fail("heading-containment");
      if (!inside(target,dialogBox)) return fail("dialog-containment");
      if (!inside(target,frameBox)) return fail("frame-containment");
      if (!inside(target,safe)) return fail("safe-containment");
      const clipping = new Set(["auto","scroll","hidden","clip","overlay"]);
      let clipDetail = { code:"ancestor-unknown", numbers:[] };
      const clipFail = (code, depth) => { clipDetail = { code, numbers:[depth] }; return false; };
      const clipped = (node, box, skipOwnBorder) => {
        let depth = 0;
        for (let current = node; current; current = current.parentElement) {
          if (++depth > 64 || !current.isConnected || current.matches("[hidden],[inert]")) return clipFail("ancestor-owner",depth);
          const s = getComputedStyle(current), opacity = Number(s.opacity);
          if (s.display === "none" || s.visibility !== "visible" || !Number.isFinite(opacity) || opacity <= 0) return clipFail("ancestor-visible",depth);
          if ([s.transform,s.scale,s.rotate,s.translate,s.clipPath,s.maskImage].some(v => !!v && v !== "none")) return clipFail("ancestor-transform",depth);
          const ox = s.overflowX || s.overflow, oy = s.overflowY || s.overflow;
          if (![ox,oy].every(v => v === "visible" || clipping.has(v))) return clipFail("ancestor-overflow",depth);
          if (skipOwnBorder && current === node) continue;
          const r = current.getBoundingClientRect(), x = r.left + current.clientLeft, y = r.top + current.clientTop;
          const width = current.clientWidth, height = current.clientHeight;
          if (![x,y,width,height].every(Number.isFinite)) return clipFail("ancestor-box",depth);
          if (clipping.has(ox) && (width <= 0 || box.x < x || box.x + box.width > x + width)) return clipFail("ancestor-clip-x",depth);
          if (clipping.has(oy) && (height <= 0 || box.y < y || box.y + box.height > y + height)) return clipFail("ancestor-clip-y",depth);
        }
        return true;
      };
      if (!clipped(close,target,true)) return fail(`target-${clipDetail.code}`,clipDetail.numbers);
      if (!clipped(svg,glyph,true)) return fail(`glyph-${clipDetail.code}`,clipDetail.numbers);
      // A centered SVG viewport alone is insufficient if its actual geometry is
      // offset. getBBox and the real screen matrix corroborate the icon center.
      const shape = svg.getBBox(), matrix = svg.getScreenCTM();
      if (!matrix || ![shape.x,shape.y,shape.width,shape.height,matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f].every(Number.isFinite) ||
          shape.width <= 0 || shape.height <= 0 || matrix.a <= 0 || matrix.d <= 0 || matrix.b !== 0 || matrix.c !== 0) return fail("ink-matrix");
      const ink = { x:shape.x*matrix.a+matrix.e, y:shape.y*matrix.d+matrix.f, width:shape.width*matrix.a, height:shape.height*matrix.d };
      if (!Object.values(ink).every(n => Number.isFinite(n) && Math.abs(n) <= 4096) ||
          ink.width <= 0 || ink.height <= 0 || !inside(ink,glyph)) return fail("ink-containment");
      if (!clipped(svg,ink,false)) return fail(`ink-${clipDetail.code}`,clipDetail.numbers);
      const centerDelta = {
        x:Math.abs(target.x+target.width/2-glyph.x-glyph.width/2),
        y:Math.abs(target.y+target.height/2-glyph.y-glyph.height/2)
      };
      const inkCenterDelta = {
        x:Math.abs(target.x+target.width/2-ink.x-ink.width/2),
        y:Math.abs(target.y+target.height/2-ink.y-ink.height/2)
      };
      if ([centerDelta.x,centerDelta.y,inkCenterDelta.x,inkCenterDelta.y].some(n => !Number.isFinite(n) || n > 0.5)) return fail("center",[centerDelta.x,centerDelta.y,inkCenterDelta.x,inkCenterDelta.y]);
      const targetShape = () => {
        const style = getComputedStyle(close);
        const radii = [style.borderTopLeftRadius,style.borderTopRightRadius,style.borderBottomRightRadius,style.borderBottomLeftRadius];
        // The 44px square border box has already passed exact full clip. Only
        // a positively verified uniform computed full radius permits the
        // circle's actual inside points instead of the enclosing box corners.
        const radius = /^(\d+(?:\.\d+)?(?:e[+-]?\d+)?)(px|%)$/i.exec(radii[0]);
        return radius && radii.every(item => item === radii[0]) && Number.isFinite(Number(radius[1])) &&
          Number(radius[1]) >= (radius[2] === "%" ? 50 : 22) ? "uniform-full-round" : "other-or-unknown";
      };
      const round = targetShape();
      const hitBox = (box, circle = false) => {
        const dx = Math.min(1,box.width/4),dy = Math.min(1,box.height/4);
        const xs = [box.x+dx,box.x+box.width/2,box.x+box.width-dx];
        const ys = [box.y+dy,box.y+box.height/2,box.y+box.height-dy];
        let accepted = true;
        let pattern = "";
        for (let row = 0; row < 3; row++) {
          for (let col = 0; col < 3; col++) {
            // Keep the exact outer cardinal and center points. Only the four
            // circular corners become strict interior quarter points; each is
            // sqrt(11²+11²) < radius 22 in the admitted 44px square.
            const corner = circle && row !== 1 && col !== 1;
            const x = corner ? box.x+box.width*(col===0 ? .25 : .75) : xs[col];
            const y = corner ? box.y+box.height*(row===0 ? .25 : .75) : ys[row];
            const hit = doc.elementFromPoint(x,y);
            if (!hit || !close.contains(hit)) accepted = false;
            pattern += !hit ? "0" : hit === close ? "1" : svg.contains(hit) ? "2" : close.contains(hit) ? "3" : dialog.contains(hit) ? "4" : "5";
          }
        }
        return { accepted, pattern };
      };
      const hitRefusal = (code, hit) => fail(code,[],{ pattern:hit.pattern, round });
      const targetHit = hitBox(target, round === "uniform-full-round");
      if (!targetHit.accepted) return hitRefusal("target-hit",targetHit);
      const glyphHit = hitBox(glyph);
      if (!glyphHit.accepted) return hitRefusal("glyph-hit",glyphHit);
      const inkHit = hitBox(ink);
      if (!inkHit.accepted) return hitRefusal("ink-hit",inkHit);
      if (!close.isConnected || !dialog.isConnected ||
          doc.getElementById("root") !== root || close.parentElement !== headings[0] || close.firstElementChild !== svg || dialog.getAttribute("data-state") !== "open" ||
          dialog.querySelectorAll('button[aria-label="Close"]').length !== 1 || dialog.querySelector('button[aria-label="Close"]') !== close ||
          Array.from(doc.querySelectorAll('[role="dialog"],[role="alertdialog"]')).filter(visible).some(node => node !== dialog) ||
          !inside(rect(close),target) || !inside(target,rect(close)) || !inside(rect(svg),glyph) || !inside(glyph,rect(svg)) ||
          targetShape() !== round) return fail("final-occurrence");
      return { proof:{ target,glyph,ink,centerDelta,inkCenterDelta,targetShape:round,targetHits:targetHit.pattern,hit:true,clip:true }, diagnostic:null };
    }, { dialog, close });
  } catch {
    return { proof:null, diagnostic:{ code:"observation-error", numbers:[] } };
  }
}

export async function measureSharedDialogClose(page, dialog, close) {
  return (await observeSharedDialogClose(page, dialog, close)).proof;
}
