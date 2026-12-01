/** What a range paints, without the hidden copies of its formulas.
 *
 * MathJax and KaTeX keep a MathML copy of each formula for screen readers. It
 * is clipped out of sight but still laid out, so `range.getClientRects()` and
 * `getBoundingClientRect()` count it: a 21px equation measures 107px or more.
 * Measure a range that can hold a formula with these instead. */
const HIDDEN_MATH = "mjx-assistive-mml, .katex-mathml";

const key = (r: DOMRect) => `${r.left},${r.top},${r.width},${r.height}`;

/** The range's boxes a reader sees, in order (`getClientRects` without empty
 * boxes and the hidden copies'). */
export function rangeRects(range: Range): DOMRect[] {
  const at = range.commonAncestorContainer;
  const root = at.nodeType === 1 ? (at as Element) : at.parentElement;
  // Counted, not just listed: a visible box may share a hidden one's place.
  const hidden = new Map<string, number>();
  for (const el of Array.from(root?.querySelectorAll(HIDDEN_MATH) ?? [])) {
    if (!range.intersectsNode(el)) continue;
    const copy = el.ownerDocument.createRange();
    copy.selectNode(el);
    for (const r of Array.from(copy.getClientRects())) hidden.set(key(r), (hidden.get(key(r)) ?? 0) + 1);
  }
  return Array.from(range.getClientRects()).filter((r) => {
    const n = hidden.get(key(r)) ?? 0;
    if (n > 0) hidden.set(key(r), n - 1);
    return n === 0 && r.width > 0 && r.height > 0;
  });
}

/** One box round all the range paints (the browser's own when it paints
 * nothing). */
export function rangeBox(range: Range): DOMRect {
  const rects = rangeRects(range);
  if (!rects.length) return range.getBoundingClientRect();
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}
