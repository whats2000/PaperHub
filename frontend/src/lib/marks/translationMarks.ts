/** Marks on a translation (Plan H5b.1, H1 bilingual reading).
 *
 * A piece marked on a translation keeps the translated words (`quote`),
 * the language (`lang`), the translation block it was read from
 * (`source_ref`: `h:<n>` under an HTML paragraph, `p:<block>` for a PDF
 * paragraph) and the paragraph that block translates (`orig`). It carries
 * that paragraph's own anchor too — chunk ids, context and span in the
 * reading text (HTML), or its page and Marker block (PDF) — so it files
 * under the paragraph's section and is re-anchored by the paragraph, never
 * by the translated words (there is no reliable word alignment). `tr_start`
 * / `tr_end` and `tr_prefix` / `tr_suffix` place the words in the
 * translation.
 *
 * Where the mark's language is on screen its words are highlighted in the
 * translation; otherwise the paragraph shows a 文 marker. */
import {
  buildTextIndexIn,
  cutsFormula,
  findPiece,
  rangeAt,
  rangeSpan,
  readingOf,
  selectionToPieces,
  type ChunkMap,
  type HtmlPiece,
  type TextIndex,
} from "@/lib/marks/anchor";
import { PROTECTED_SELECTOR, protectedIn, TR_CLASS, TR_COPY_ATTR, TR_LANG_ATTR } from "@/lib/htmlTranslation";
import { sameLanguage } from "@/lib/language";
import type { Mark, MarkPiece } from "@/types/notes";

/** A translation under an HTML paragraph (`lib/htmlTranslation.ts`). */
export const TR_BOX = `.${TR_CLASS}`;
const TR_INNER = ".ph-tr-inner";
const TR_CONTEXT = 16;
/** Not the translation's words: the spinner, Retry, overlays. */
const BOX_SKIP = "script, style, noscript, template, [data-ph-overlay], .ph-tr-spin, .ph-tr-retry";
/** The PDF translation card: KaTeX formulas read as their TeX, the "continued
 * on page N" dividers left out. */
const CARD_SKIP = "script, style, noscript, template, [data-ph-overlay], [data-break]";
const CARD_MATH = ".math, mjx-container, math, .katex";
/** The paragraph elements the HTML overlay translates. */
const PARAGRAPH = "p, li, figcaption, h1, h2, h3, h4, h5, h6";

/** A piece marked on a translation (see the module comment). */
export interface TranslationPiece extends MarkPiece {
  quote: string;
  orig: string;
  lang: string;
  source_ref: string;
  tr_start: number;
  tr_end: number;
  tr_prefix: string;
  tr_suffix: string;
}

/** A piece as its words are found now: on the words it was moved onto
 * (`tr_now`) when it was moved, else as marked; null when it was folded
 * into another piece by that move. */
export function nowPiece(p: MarkPiece): MarkPiece | null {
  if (p.tr_folded) return null;
  const now = p.tr_now;
  return now && typeof now.quote === "string" ? { ...p, ...now } : p;
}

/** The words a moved mark is on now (null: not moved). */
export function movedWords(m: Pick<Mark, "pieces">): string | null {
  for (const p of m.pieces) {
    if (!p.erased && !p.removed && !p.lost && p.tr_now) return p.tr_now.quote;
  }
  return null;
}

/** Whether a mark was made on a translation. */
export const isTranslationMark = (m: Pick<Mark, "lang">) => typeof m.lang === "string" && m.lang !== "";

/** The translated words of a selection in an index: its span (blank ends
 * trimmed) and context. Null when it holds none. */
function wordsIn(index: TextIndex, range: Range) {
  let [s, e] = rangeSpan(index, range);
  while (s < e && index.text[s] === " ") s++;
  while (e > s && index.text[e - 1] === " ") e--;
  if (e <= s) return null;
  return {
    quote: index.text.slice(s, e),
    tr_start: s,
    tr_end: e,
    tr_prefix: index.text.slice(Math.max(0, s - TR_CONTEXT), s),
    tr_suffix: index.text.slice(e, e + TR_CONTEXT),
  };
}

// ---- HTML: the translation under each paragraph ------------------------

/** Whether a node is inside a translation box (in any state). */
export function inTranslation(node: Node | null): boolean {
  const el = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
  return !!el?.closest(TR_BOX);
}

/** The live, filled translation box a node sits in (null: none, or one
 * still loading or leaving). */
export function translationBoxOf(node: Node | null): HTMLElement | null {
  const el = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
  const box = el?.closest(TR_BOX) ?? null;
  return box && isLiveBox(box) ? (box as HTMLElement) : null;
}

function isLiveBox(box: Element): boolean {
  return !box.hasAttribute("data-ph-tr-leaving") && box.getAttribute("data-ph-tr-state") === "ok";
}

/** The paragraph a translation box translates: just before it (a box still
 * collapsing away may sit between them). */
export function sourceOf(box: Element): Element | null {
  let el = box.previousElementSibling;
  while (el?.matches(TR_BOX)) el = el.previousElementSibling;
  return el;
}

/** The live, filled translation under a paragraph, in `lang` (null: none on
 * screen in that language). */
export function translationUnder(block: Element, lang: string): HTMLElement | null {
  const next = block.nextElementSibling;
  if (!next?.matches(TR_BOX) || !isLiveBox(next)) return null;
  return sameLanguage(next.getAttribute(TR_LANG_ATTR), lang) ? (next as HTMLElement) : null;
}

/** A translation box's words, as one text (the same rule as the paper's). */
export function translationIndex(box: Element): TextIndex {
  return buildTextIndexIn(box.querySelector(TR_INNER) ?? box, { skip: BOX_SKIP });
}

/** A marked translation's piece, with the paragraph it translates. */
export interface PlacedTranslationPiece {
  piece: TranslationPiece & HtmlPiece;
  /** The paragraph translated (the highlighter's place). */
  block: Element;
  section: string | null;
}

/** The translated words a selection holds: one piece per translated
 * paragraph it touches (the paper's own text it holds is the paper's
 * pieces, `selectionToPieces`). Empty when it holds none. */
export function translationSelection(doc: Document, range: Range, chunks: ChunkMap | null): PlacedTranslationPiece[] {
  const out: PlacedTranslationPiece[] = [];
  for (const box of Array.from(doc.querySelectorAll(TR_BOX))) {
    if (!isLiveBox(box) || !range.intersectsNode(box)) continue;
    const lang = box.getAttribute(TR_LANG_ATTR);
    const key = box.getAttribute("data-ph-tr-key");
    const source = sourceOf(box);
    const words = wordsIn(translationIndex(box), range);
    if (!lang || !key || !source || !words) continue;
    const whole = doc.createRange();
    whole.selectNodeContents(source);
    const orig = selectionToPieces(doc, whole, chunks);
    const first = orig[0];
    const last = orig[orig.length - 1];
    if (!first || !last) continue;
    const piece: TranslationPiece & HtmlPiece = {
      ...words,
      orig: orig.map((p) => p.quote).join(" "),
      lang,
      source_ref: key,
      chunk_start: first.chunk_start,
      chunk_end: last.chunk_end,
      prefix: first.prefix,
      suffix: last.suffix,
      text_start: first.text_start,
      text_end: last.text_end,
    };
    const section = (first.chunk_start !== null && chunks?.byId.get(first.chunk_start)?.section) || null;
    out.push({ piece, block: source, section });
  }
  return out;
}

/** The paragraph a mark's piece translates, found by that paragraph's own
 * text (`orig`) in the paper's reading text: the block its translation sits
 * under (a list item, not the paragraph inside it). */
export function sourceParagraph(index: TextIndex, piece: MarkPiece, chunks: ChunkMap | null): Element | null {
  const orig = typeof piece.orig === "string" ? piece.orig : "";
  if (!orig) return null;
  const range = findPiece(index, { ...piece, quote: orig }, chunks);
  const start = range?.startContainer;
  const el = start ? (start.nodeType === 1 ? (start as Element) : start.parentElement) : null;
  let block = el?.closest(PARAGRAPH) ?? null;
  for (let up = block; up; up = up.parentElement?.closest(PARAGRAPH) ?? null) block = up;
  return block;
}

/** Where a piece's words are in a translation (null: not there — the
 * paragraph was translated again since). The server judges by the same rule
 * (`notes/translated.py`, which explains it), and both are tested with
 * `lib/__fixtures__/translated_words`: blind to spacing, a formula whole or
 * not at all. Under an HTML paragraph (`box`, its translation), each copied
 * formula, reference or code holds what it copies: a copied formula itself
 * reads as its TeX or as nothing, depending on whether MathJax had typeset
 * it. */
export function findInTranslation(index: TextIndex, piece: MarkPiece, box?: Element): Range | null {
  const exact = findPiece(
    index,
    {
      quote: piece.quote,
      prefix: typeof piece.tr_prefix === "string" ? piece.tr_prefix : "",
      suffix: typeof piece.tr_suffix === "string" ? piece.tr_suffix : "",
    },
    null,
    { whole: true },
  );
  const quote = unspaced(piece.quote ?? "");
  if (exact || !quote) return exact;
  const near = typeof piece.tr_start === "number" ? piece.tr_start : 0;
  return findUnspaced(index, quote, near) ?? (box ? findWithCopies(box, quote, near) : null);
}

const unspaced = (text: string) => text.replace(/\s+/g, "");

/** The words (`quote`, unspaced) in an index, blind to its spaces: the place
 * nearest `near`. */
function findUnspaced(index: TextIndex, quote: string, near: number): Range | null {
  const at: number[] = [];
  let text = "";
  for (let i = 0; i < index.text.length; i++) {
    if (/\s/.test(index.text[i]!)) continue;
    at.push(i);
    text += index.text[i]!;
  }
  const end = (s: number) => at[s + quote.length - 1]! + 1;
  let best = -1;
  for (let s = text.indexOf(quote); s >= 0; s = text.indexOf(quote, s + 1)) {
    if (cutsFormula(index, at[s]!, end(s))) continue;
    if (best < 0 || Math.abs(at[s]! - near) < Math.abs(at[best]! - near)) best = s;
  }
  return best < 0 ? null : rangeAt(index, at[best]!, end(best));
}

/** One translated character, or a copy and what it holds (null: can't be
 * read). */
type Item = { node: Text; at: number; c: string } | { copy: Element; holds: string | null };

/** A translation's characters and copies, in order, spaces left out. */
function itemsOf(box: Element): Item[] {
  const source = sourceOf(box);
  const copied = source ? protectedIn(source) : [];
  const reading = (el: Element): string | null => {
    const n = el.getAttribute(TR_COPY_ATTR);
    const from = n === null ? undefined : copied[Number(n)];
    const text = (from?.nodeType === 1 && readingOf(from as Element)) || readingOf(el);
    return unspaced(text) || null;
  };
  const items: Item[] = [];
  const visit = (el: Element) => {
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 3) {
        const node = n as Text;
        for (let at = 0; at < node.data.length; at++) {
          if (!/\s/.test(node.data[at]!)) items.push({ node, at, c: node.data[at]! });
        }
      } else if (n.nodeType === 1 && !(n as Element).matches(BOX_SKIP)) {
        const child = n as Element;
        if (child.matches(`${PROTECTED_SELECTOR}, mjx-container, math`)) items.push({ copy: child, holds: reading(child) });
        else visit(child);
      }
    }
  };
  visit(box.querySelector(TR_INNER) ?? box);
  return items;
}

const isFormula = (text: string) => text.length > 2 && text.startsWith("$") && text.endsWith("$");

/** Where the quote may go on after a copy at `i` that can't be read: nothing,
 * one formula, or other text (never both). */
function afterUnread(q: string, i: number): number[] {
  if (q[i] === "$") {
    const end = q.indexOf("$", i + 1);
    return end < 0 ? [i] : [i, end + 1];
  }
  const end = q.indexOf("$", i);
  return Array.from({ length: (end < 0 ? q.length : end) - i + 1 }, (_, k) => i + k);
}

/** The words (`q`, unspaced) in a translation with copies, each holding its
 * own content (see `findInTranslation`): the place nearest `near`. */
function findWithCopies(box: Element, q: string, near: number): Range | null {
  const items = itemsOf(box);
  if (!items.some((x) => "copy" in x)) return null;
  // Where a match of the quote's first `i` characters that ends here starts.
  let now = new Map<number, number>();
  let best: [number, number] | null = null;
  items.forEach((item, at) => {
    const next = new Map<number, number>();
    const add = (i: number, start: number) => {
      if (i < q.length) next.set(i, Math.max(next.get(i) ?? -1, start));
      else if (!best || Math.abs(start - near) < Math.abs(best[0] - near)) best = [start, at];
    };
    if (!("copy" in item)) {
      for (const [i, start] of now) if (q[i] === item.c) add(i + 1, start);
      if (q[0] === item.c) add(1, at);
    } else if (item.holds === null) {
      // It can't end a quote.
      for (const [i, start] of now) for (const j of afterUnread(q, i)) if (j < q.length) add(j, start);
    } else if (isFormula(item.holds)) {
      for (const [i, start] of now) {
        add(i, start); // left out of the quote: it couldn't be read then
        if (q.startsWith(item.holds, i)) add(i + item.holds.length, start);
      }
      if (q.startsWith(item.holds)) add(item.holds.length, at);
    } else {
      // Text: it may start or end the quote, in whole or in part, and
      // between its words be numbered differently.
      const { holds } = item;
      const number = new RegExp(holds.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[0-9]+/g, "[0-9]+"), "y");
      for (const [i, start] of now) {
        if (q.startsWith(holds, i)) add(i + holds.length, start);
        else if (holds.startsWith(q.slice(i))) add(q.length, start);
        number.lastIndex = i;
        if (number.test(q) && number.lastIndex < q.length) add(number.lastIndex, start);
      }
      if (holds.includes(q)) add(q.length, at);
      for (let k = 0; k < holds.length; k++) if (q.startsWith(holds.slice(k))) add(holds.length - k, at);
    }
    now = next;
  });
  if (!best) return null;
  const first = items[best[0]]!;
  const last = items[best[1]]!;
  const range = box.ownerDocument.createRange();
  if ("copy" in first) range.setStartBefore(first.copy);
  else range.setStart(first.node, first.at);
  if ("copy" in last) range.setEndAfter(last.copy);
  else range.setEnd(last.node, last.at + 1);
  return range;
}

// ---- PDF: the hover / pin translation card ------------------------------

/** A PDF paragraph's own text, as the agent and the note read it: its
 * formulas as `$TeX$`, page breaks as a space. */
export function paragraphText(text: string, math: readonly string[]): string {
  return text
    .replace(/⟦(\w+)⟧/g, (all, token: string) => {
      if (token === "BR") return " ";
      const tex = math[Number(token)];
      return tex === undefined ? all : `$${tex}$`;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** The translation card's words, as one text. */
export function cardIndex(content: Element): TextIndex {
  return buildTextIndexIn(content, { skip: CARD_SKIP, math: CARD_MATH });
}

/** The first Marker block of a PDF paragraph (its key is `p:<block>`). */
export function paragraphBlock(key: string): string | null {
  return key.startsWith("p:") && key.length > 2 ? key.slice(2) : null;
}

/** A selection in the translation card of a PDF paragraph: one piece, or
 * null when it holds no translated words. `page` is the paragraph's first
 * page (0-based) and `box` its first Marker block's box, when known. */
export function cardSelection(
  content: Element,
  range: Range,
  para: { key: string; text: string; math: readonly string[]; page: number },
  lang: string,
  box: [number, number, number, number] | null,
): TranslationPiece | null {
  const words = wordsIn(cardIndex(content), range);
  if (!words) return null;
  const piece: TranslationPiece = {
    ...words,
    orig: paragraphText(para.text, para.math),
    lang,
    source_ref: para.key,
    page: para.page,
  };
  const block = paragraphBlock(para.key);
  if (block) piece.block_id = block;
  if (box) piece.box = box;
  return piece;
}
