/** The reader and the server judge a mark's translated words by one list of
 * cases (`lib/__fixtures__/translated_words`; the server's test is
 * `backend/tests/notes/test_translated.py`). */
import { afterEach, describe, expect, it } from "vitest";

import casesJson from "@/lib/__fixtures__/translated_words/cases.json";
import { extractBlocks, removeTranslations, renderTranslation } from "@/lib/htmlTranslation";
import { translationHolds } from "@/lib/marks/pdfOriginal";
import { findInTranslation, translationIndex } from "@/lib/marks/translationMarks";
import type { Mark } from "@/types/notes";

interface Case {
  name: string;
  quote: string;
  text: string;
  copies: (string | null)[];
  found: boolean;
}
const cases = casesJson as { html: Case[]; pdf: Case[] };
const isFormula = (c: string | null): c is null | `$${string}$` => c === null || /^\$.*\$$/s.test(c);

/** A paragraph whose protected content reads as `copies`. A formula is as
 * MathJax leaves it: `raw` (not typeset yet) or typeset, its source known to
 * MathJax for the paper's own element only, never for a copy. */
function paragraph(copies: readonly (string | null)[], raw: boolean): HTMLElement {
  const p = document.createElement("p");
  p.append("Words ");
  const sources = new Map<Element, string>();
  for (const c of copies) {
    const el = document.createElement(isFormula(c) ? "span" : "a");
    if (!isFormula(c)) {
      el.setAttribute("href", "#r");
      el.textContent = c;
    } else if (raw && c !== null) {
      el.className = "math inline";
      el.textContent = `\\(${c.slice(1, -1)}\\)`;
    } else {
      el.className = "math inline";
      el.innerHTML = "<mjx-container><mjx-math></mjx-math></mjx-container>";
      if (c !== null) sources.set(el, c.slice(1, -1));
    }
    p.append(el, " ");
  }
  document.body.replaceChildren(p);
  (window as unknown as { MathJax?: unknown }).MathJax = {
    startup: { document: { getMathItemsWithin: (el: Element) => (sources.has(el) ? [{ math: sources.get(el) }] : []) } },
  };
  return p;
}

afterEach(() => {
  removeTranslations(document);
  delete (window as unknown as { MathJax?: unknown }).MathJax;
  document.body.replaceChildren();
});

function inHtml(c: Case, raw: boolean): Range | null {
  paragraph(c.copies, raw);
  const block = extractBlocks(document)[0]!;
  expect(block.protectedNodes).toHaveLength(c.copies.length);
  const box = renderTranslation(block, { key: block.key, status: "ok", text: c.text, model: null, stale_terminology: false });
  return findInTranslation(translationIndex(box), { quote: c.quote }, box);
}

describe("a mark's words under an HTML paragraph", () => {
  it.each(cases.html)("$name", (c) => {
    expect(inHtml(c, false) !== null, "typeset before it was translated").toBe(c.found);
    expect(inHtml(c, true) !== null, "translated before it was typeset").toBe(c.found);
  });

  it("are drawn with the formula they start or end with", () => {
    const c = cases.html.find((x) => x.name === "starts and ends with its formulas")!;
    const r = inHtml(c, false)!;
    const copies = Array.from(document.querySelectorAll(".ph-tr .math"));
    expect(copies.map((el) => r.intersectsNode(el))).toEqual([true, true]);
    expect(r.toString()).toContain("會影響");
    expect(r.toString()).not.toContain("已知");
  });

  it("read the same from a copy whether or not it was typeset first, and the copy adds no words", () => {
    for (const raw of [false, true]) {
      const c = cases.html.find((x) => x.name === "a formula in the middle")!;
      inHtml(c, raw);
      const box = document.querySelector(".ph-tr")!;
      // What a new mark stores is as before: an unreadable copy reads as nothing.
      expect(translationIndex(box).text).toBe(raw ? "速度 $v$ 會上升。" : "速度 會上升。");
    }
  });
});

describe("a mark's words on a PDF paragraph", () => {
  it.each(cases.pdf)("$name", (c) => {
    const m = { pieces: [{ quote: c.quote }] } as unknown as Mark;
    expect(translationHolds(m, c.text, c.copies.map((x) => x!.slice(1, -1)))).toBe(c.found);
  });
});
