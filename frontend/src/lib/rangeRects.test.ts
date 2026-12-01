import { afterEach, describe, expect, it, vi } from "vitest";

import { rangeBox, rangeRects } from "@/lib/rangeRects";

/** jsdom has no layout: each element with `data-r="l,t,w,h;…"` paints those
 * boxes, and a range reports those of every element wholly inside it, as a
 * browser does (a hidden copy's included). */
function layOut() {
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
    const root = this.commonAncestorContainer as Element;
    const inside = Array.from(root.querySelectorAll("[data-r]")).filter((el) => {
      const own = document.createRange();
      own.selectNode(el);
      return (
        this.compareBoundaryPoints(Range.START_TO_START, own) <= 0 && this.compareBoundaryPoints(Range.END_TO_END, own) >= 0
      );
    });
    return inside.flatMap((el) =>
      el
        .getAttribute("data-r")!
        .split(";")
        .map((b) => new DOMRect(...(b.split(",").map(Number) as [number, number, number, number]))),
    ) as unknown as DOMRectList;
  });
}

function rangeOver(html: string): Range {
  document.body.innerHTML = `<p>${html}</p>`;
  const range = document.createRange();
  range.selectNodeContents(document.querySelector("p")!);
  return range;
}

const nums = (r: DOMRect) => [r.left, r.top, r.width, r.height];

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("rangeRects", () => {
  // The numbers Chromium gave for RoboTTT's first display equation: 21px
  // tall, measured as 107px with MathJax's hidden copy.
  const EQUATION =
    '<span class="math display" data-r="67,-35,0,19;12,0,455,21;12,37,0,19">' +
    '<mjx-container display="true" data-r="12,0,455,21">' +
    '<mjx-assistive-mml><math data-r="12,0,15,17"><mi data-r="12,90,13,17"></mi></math></mjx-assistive-mml>' +
    "</mjx-container></span>";

  it("leaves out MathJax's hidden copy of an equation", () => {
    layOut();
    const range = rangeOver(EQUATION);
    expect(rangeRects(range).map(nums)).toEqual([
      [12, 0, 455, 21],
      [12, 0, 455, 21],
    ]);
    expect(nums(rangeBox(range))).toEqual([12, 0, 455, 21]);
  });

  it("leaves out KaTeX's hidden copy, and keeps the words around it", () => {
    layOut();
    const range = rangeOver(
      '<b data-r="0,0,50,16"></b>' +
        '<span class="katex"><span class="katex-mathml"><math data-r="50,30,80,16"></math></span>' +
        '<span class="katex-html" data-r="50,0,20,16"></span></span>' +
        '<b data-r="70,0,40,16"></b>',
    );
    expect(rangeRects(range).map(nums)).toEqual([
      [0, 0, 50, 16],
      [50, 0, 20, 16],
      [70, 0, 40, 16],
    ]);
  });

  it("keeps a visible box in the same place as a hidden one", () => {
    layOut();
    const range = rangeOver('<b data-r="0,0,50,16"></b><mjx-assistive-mml><mi data-r="0,0,50,16"></mi></mjx-assistive-mml>');
    expect(rangeRects(range).map(nums)).toEqual([[0, 0, 50, 16]]);
  });

  it("ignores a hidden copy outside the range", () => {
    layOut();
    const range = rangeOver('<b data-r="0,0,50,16"></b><mjx-assistive-mml><mi data-r="0,0,50,16"></mi></mjx-assistive-mml>');
    range.setEnd(range.startContainer, 1);
    expect(rangeRects(range).map(nums)).toEqual([[0, 0, 50, 16]]);
  });

  it("falls back to the browser's box when nothing is painted", () => {
    vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
    const range = rangeOver("words");
    range.getBoundingClientRect = () => new DOMRect(5, 6, 0, 16);
    expect(nums(rangeBox(range))).toEqual([5, 6, 0, 16]);
  });
});
