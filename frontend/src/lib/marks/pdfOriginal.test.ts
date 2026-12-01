import { describe, expect, it } from "vitest";

import { linesIn, markParagraph, toPageFrac, translationHolds } from "@/lib/marks/pdfOriginal";
import type { LayerSpan } from "@/lib/marks/pdfGeometry";
import type { Mark } from "@/types/notes";
import type { PdfParagraph } from "@/types/translation";

const para = (key: string, text: string, math: string[] = []): PdfParagraph => ({ key, text, math, fragments: [] });
const mark = (orig: string, quote = "損失", source_ref = "p:1") =>
  ({ source_ref, pieces: [{ quote, orig }] }) as unknown as Mark;

describe("markParagraph", () => {
  const A = para("p:1", "The loss ⟦0⟧ falls⟦BR⟧ over time.", ["L_t"]);
  const orig = "The loss $L_t$ falls over time.";

  it("is the paragraph with the marked one's text, wherever it is numbered now", () => {
    expect(markParagraph(mark(orig), [A])).toBe(A);
    const moved = { ...A, key: "p:7" };
    expect(markParagraph(mark(orig), [para("p:1", "Another one."), moved])).toBe(moved);
    // Its own key first, when the text is there twice.
    expect(markParagraph(mark(orig), [moved, A])).toBe(A);
  });

  it("is null when no paragraph has that text", () => {
    expect(markParagraph(mark(orig), [para("p:1", "The loss rises.")])).toBeNull();
    expect(markParagraph(mark(""), [A])).toBeNull();
  });
});

describe("translationHolds", () => {
  it("reads the translation as the card shows it: formulas as TeX, the break left out", () => {
    const text = "損失 ⟦0⟧ 隨時間⟦BR⟧下降。";
    expect(translationHolds(mark("x", "損失 $L_t$ 隨時間下降"), text, ["L_t"])).toBe(true);
    expect(translationHolds(mark("x", "損失 $L_x$ 隨時間下降"), text, ["L_t"])).toBe(false);
    expect(translationHolds(mark("x", "上升"), text, ["L_t"])).toBe(false);
  });

  it("needs every piece the mark still shows", () => {
    const m = mark("x", "損失");
    m.pieces = [...m.pieces, { quote: "不見了" }];
    expect(translationHolds(m, "損失下降。", [])).toBe(false);
    m.pieces[1] = { quote: "不見了", erased: true };
    expect(translationHolds(m, "損失下降。", [])).toBe(true);
  });
});

describe("linesIn", () => {
  const span = (box: LayerSpan["box"]) => ({ text: "x", box }) as LayerSpan;

  it("is the block's own lines, one box each", () => {
    const block = toPageFrac([50, 100, 300, 140], { width: 600, height: 800 });
    const lines = linesIn(
      [
        span([0.084, 0.126, 0.3, 0.145]),
        span([0.301, 0.126, 0.5, 0.145]),
        span([0.084, 0.15, 0.4, 0.17]),
        span([0.6, 0.126, 0.9, 0.145]), // the other column
        span([0.084, 0.3, 0.4, 0.32]), // below
      ],
      block,
    );
    expect(lines).toEqual([
      [0.084, 0.126, 0.5, 0.145],
      [0.084, 0.15, 0.4, 0.17],
    ]);
  });

  it("is the whole block where the page has no text", () => {
    expect(linesIn([], [0.1, 0.2, 0.5, 0.3])).toEqual([[0.1, 0.2, 0.5, 0.3]]);
  });
});
