/** The paragraph of a PDF a mark on its translation belongs to, and whether
 * that paragraph's translation still holds the mark's words (Plan H5b.1). */
import { normaliseText } from "@/lib/marks/anchor";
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
