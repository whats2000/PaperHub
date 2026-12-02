/** The paragraph of a PDF a mark on its translation belongs to, and where it
 * is on the pages (Plan H5b.1): once the mark's words are gone, it is drawn
 * there, on each block of it (a paragraph can go on in the next column or
 * page). */
import { normaliseText } from "@/lib/marks/anchor";
import { lineBoxes, type Frac, type LayerSpan } from "@/lib/marks/pdfGeometry";
import { cardIndex, findInTranslation, nowPiece, paragraphText } from "@/lib/marks/translationMarks";
import { isLivePiece } from "@/lib/marks/trWords";
import { mathToKatexHtml } from "@/lib/pdfTranslation";
import type { Mark } from "@/types/notes";
import type { PdfParagraph } from "@/types/translation";

/** The paragraph a mark was made on, by that paragraph's own text: under
 * its own key, else wherever that text is now (a paper processed again can
 * renumber its blocks). Null when it isn't in the paper. */
export function markParagraph(m: Mark, paragraphs: readonly PdfParagraph[]): PdfParagraph | null {
  const orig = m.pieces.find((p) => isLivePiece(p) && typeof p.orig === "string" && p.orig !== "")?.orig;
  if (typeof orig !== "string") return null;
  const text = normaliseText(orig);
  const same = (p: PdfParagraph) => paragraphText(p.text, p.math) === text;
  const own = paragraphs.find((p) => p.key === m.source_ref);
  return own && same(own) ? own : (paragraphs.find(same) ?? null);
}

/** Whether a PDF paragraph's translation holds all of a mark's words, read
 * as the translation card shows them. */
export function translationHolds(m: Mark, text: string, math: readonly string[]): boolean {
  const el = document.createElement("div");
  el.innerHTML = mathToKatexHtml(text, math);
  const index = cardIndex(el);
  return m.pieces.filter(isLivePiece).every((p) => {
    const now = nowPiece(p);
    return now === null || findInTranslation(index, now) !== null;
  });
}

/** A block's box (PDF points, top-left origin) as page fractions. */
export function toPageFrac(bbox: readonly number[], page: { width: number; height: number }): Frac {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = bbox;
  return [x0 / page.width, y0 / page.height, x1 / page.width, y1 / page.height];
}

/** The text layer and Marker's blocks differ by this much (page fraction). */
const SLOP = 0.004;

/** A block's lines, from the page's text layer, so every style is drawn as
 * on any marked text; the whole block where there is no text (a scan). */
export function linesIn(spans: readonly LayerSpan[], block: Frac): Frac[] {
  const inside = spans.filter(({ box: b }) => {
    const x = (b[0] + b[2]) / 2;
    const y = (b[1] + b[3]) / 2;
    return x >= block[0] - SLOP && x <= block[2] + SLOP && y >= block[1] - SLOP && y <= block[3] + SLOP;
  });
  const lines = lineBoxes(inside.map((s) => s.box));
  return lines.length ? lines : [block];
}
