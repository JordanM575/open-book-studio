/** Read-only physical proof for the optional ultrashort count projection.
 * The candidate text is already mounted, and inline counts remain until this
 * exact current native header occurrence is genuinely exposed. */
export function checkedUltrashortCountText(target: HTMLElement, text: string): boolean {
  try {
    const doc = target.ownerDocument, view = doc.defaultView;
    const header = target.closest<HTMLElement>('[data-testid="workspace-header"]');
    const workspace = header?.parentElement;
    if (!view || !header?.isConnected || !workspace?.matches('[data-testid="workspace-view"]') ||
        !target.isConnected || target.tagName !== "P" || target.childNodes.length !== 1 ||
        target.firstChild?.nodeType !== 3 || target.textContent !== text ||
        !text || typeof doc.elementFromPoint !== "function") return false;
    const viewport = view.visualViewport, root = doc.getElementById("root");
    if (!root || !root.contains(workspace) || !viewport || viewport.scale !== 1 ||
        viewport.offsetLeft !== 0 || viewport.offsetTop !== 0) return false;
    const style = view.getComputedStyle(root), px = (value: string) =>
      /^\d+(?:\.\d+)?px$/.test(value.trim()) ? Number.parseFloat(value) : NaN;
    let left = px(style.paddingLeft), top = px(style.paddingTop);
    let right = Math.min(view.innerWidth, viewport.width) - px(style.paddingRight);
    let bottom = Math.min(view.innerHeight, viewport.height) - px(style.paddingBottom);
    if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return false;

    const range = doc.createRange();
    range.selectNodeContents(target);
    const boxes = range.getClientRects();
    if (boxes.length !== 1) return false;
    const glyph = boxes[0];
    if (!glyph || ![glyph.left, glyph.top, glyph.right, glyph.bottom].every(Number.isFinite) ||
        glyph.right <= glyph.left || glyph.bottom <= glyph.top) return false;
    const clips = new Set(["auto", "scroll", "hidden", "clip", "overlay"]);
    let seenHeader = false, depth = 0;
    for (let node: HTMLElement | null = target; node; node = node.parentElement) {
      if (++depth > 32 || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
      if (node === header) seenHeader = true;
      const s = view.getComputedStyle(node), opacity = Number(s.opacity);
      if (!Number.isFinite(opacity) || opacity <= 0 || s.display === "none" || s.visibility !== "visible" ||
          [s.transform, s.scale, s.rotate, s.translate, s.clipPath, s.maskImage].some(v => v && v !== "none")) return false;
      const box = node.getBoundingClientRect();
      if (![box.left, box.top, box.right, box.bottom].every(Number.isFinite)) return false;
      if (node === target || node === header || clips.has(s.overflowX || s.overflow)) {
        if (node.clientWidth <= 0) return false;
        left = Math.max(left, box.left + node.clientLeft);
        right = Math.min(right, box.left + node.clientLeft + node.clientWidth);
      }
      if (node === target || node === header || clips.has(s.overflowY || s.overflow)) {
        if (node.clientHeight <= 0) return false;
        top = Math.max(top, box.top + node.clientTop);
        bottom = Math.min(bottom, box.top + node.clientTop + node.clientHeight);
      }
    }
    if (!seenHeader || glyph.left < left || glyph.right > right || glyph.top < top || glyph.bottom > bottom) return false;
    // Include bounded actual document-level portal/foreign obstacles, not just
    // descendants of the header. Inert or aria-hidden content can still paint.
    const protectedNodes = doc.querySelectorAll<HTMLElement>(
      'button,input,select,textarea,a[href],[role="button"],[role="status"],[role="alert"],[aria-live="assertive"],h1,' +
      '[role="dialog"],[role="alertdialog"],[data-testid="app-notice"],[data-testid="floating-voice-avatar"],' +
      '[data-testid="floating-voice-conversation-card"],[data-testid="ambient-floating-conversation-fallback"]');
    if (protectedNodes.length > 256) return false;
    for (const node of protectedNodes) {
      if (node.closest("[hidden]")) continue;
      const box = node.getBoundingClientRect();
      if (![box.left, box.top, box.right, box.bottom].every(Number.isFinite)) return false;
      if (box.width <= 0 || box.height <= 0 || glyph.left >= box.right || box.left >= glyph.right ||
          glyph.top >= box.bottom || box.top >= glyph.bottom) continue;
      const s = view.getComputedStyle(node);
      if (s.display !== "none" && s.visibility !== "hidden" && s.visibility !== "collapse" &&
          node.getClientRects().length > 0) return false;
    }
    const x = (glyph.left + glyph.right) / 2, y = (glyph.top + glyph.bottom) / 2;
    const insetX = Math.min(1, (glyph.right - glyph.left) / 4);
    const insetY = Math.min(1, (glyph.bottom - glyph.top) / 4);
    return [glyph.top + insetY, y, glyph.bottom - insetY].every(row =>
      [glyph.left + insetX, x, glyph.right - insetX].every(column => {
        const hit = doc.elementFromPoint(column, row);
        return !!hit && target.contains(hit);
      }));
  } catch {
    return false;
  }
}
