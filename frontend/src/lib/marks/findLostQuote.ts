/** Where the words a quote block stored are in the paper now, when its
 * reference is lost (its mark deleted, its translation changed, its anchor
 * gone): the one finder behind every such jump.
 *
 * The exact words first, blind to spacing and line-end hyphens, in any
 * paragraph given; of several places, the one whose words around match
 * the stored context, then the one nearest the old paragraph (`near`) and
 * the old offset (`at`). Else the closest run of clauses (`closestSpan`,
 * bigram Dice), when it is close enough to be the same passage. A whole
 * paper goes through `findLostQuoteAsync`, which never holds the page for
 * longer than `SLICE_MS`. A pure function over the paragraphs'
 * texts: the caller supplies the translation's (a translation mark) or the
 * paper's own (an original-language mark, or a translation mark's `orig`). */
import { closestSpan, dice, type Span } from "@/lib/marks/suggest";
import type { Mark } from "@/types/notes";

export interface LostQuote {
  quote: string;
  /** The paragraph key it was on (`h:<n>` / `p:<block>`), for ties. */
  near?: string | null;
  /** The words just before and after it where it was made: of several
   * places with its words, the one they match. */
  prefix?: string;
  suffix?: string;
  /** Where in its paragraph it was (a character offset), for ties. */
  at?: number | null;
}

export interface Paragraph {
  key: string;
  text: string;
}

export interface Found {
  key: string;
  span: Span;
  /** The words themselves (else the closest run). */
  exact: boolean;
  score: number;
}

/** Below this a closest run is not the same passage: a re-worded Chinese
 * clause (the approved tr-many guesses) scores about 0.3, unrelated words
 * near 0. Letters share common pairs ("th", "in") far more: unrelated
 * English scores about 0.3 against a paper's paragraph, a re-worded
 * sentence 0.5 and up. */
export const SAME_PASSAGE = 0.2;
export const SAME_PASSAGE_LATIN = 0.4;

/** The bar for a quote: Latin letters (the paper's own English) or not. */
const samePassage = (quote: string) => {
  const letters = quote.match(/\p{L}/gu) ?? [];
  const latin = letters.filter((c) => /[A-Za-z\u00c0-\u024f]/.test(c)).length;
  return letters.length && latin / letters.length > 0.5 ? SAME_PASSAGE_LATIN : SAME_PASSAGE;
};

const number = (key: string | null | undefined) => {
  const n = key ? Number(/(\d+)$/.exec(key)?.[1]) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** `text` as compared: spacing left out, a soft hyphen and a line-end
 * hyphen ("relation-\nship", a PDF's text layer) left out, and the other
 * hyphen characters read as "-" ("Long‐Term" is "Long-Term"); any other
 * "-" stays ("1-2 layers" is not "12 layers"). With where each kept
 * character was. */
const LETTER = /\p{L}/u;

function unspaced(text: string): { s: string; at: number[] } {
  let s = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text[i]!;
    if (/\s/.test(c) || c === "­") continue;
    if (c === "‐" || c === "‑") c = "-";
    // A line-end hyphen: before a line break, or between two letters (a
    // PDF's text layer joins its lines with no space: "relation-ship").
    // Between digits it stays: "1-2" is not "12".
    if (c === "-" && i + 1 < text.length && (/\s/.test(text[i + 1]!) || (LETTER.test(text[i - 1] ?? "") && LETTER.test(text[i + 1]!)))) continue;
    s += c;
    at.push(i);
  }
  return { s, at };
}

/** How many characters the stored context shares with the text around a
 * place (just before it, just after it), spacing aside. */
function contextScore(q: LostQuote, before: string, after: string): number {
  const p = unspaced(q.prefix ?? "").s;
  const x = unspaced(q.suffix ?? "").s;
  const b = unspaced(before).s;
  const a = unspaced(after).s;
  let n = 0;
  while (n < p.length && n < b.length && p[p.length - 1 - n] === b[b.length - 1 - n]) n++;
  let m = 0;
  while (m < x.length && m < a.length && x[m] === a[m]) m++;
  return n + m;
}

/** Every place of the exact words in one paragraph, the best first: the
 * stored context, then the old paragraph, then the old offset. */
function exactIn(q: LostQuote, want: string, p: Paragraph, rank: (f: Found) => number[]): Found | null {
  const { s, at } = unspaced(p.text);
  let best: Found | null = null;
  let bestRank: number[] | null = null;
  for (let i = s.indexOf(want); i >= 0; i = s.indexOf(want, i + 1)) {
    const span = { start: at[i]!, end: at[i + want.length - 1]! + 1 };
    const ctx = contextScore(q, p.text.slice(Math.max(0, span.start - 64), span.start), p.text.slice(span.end, span.end + 64));
    const found: Found = { key: p.key, span, exact: true, score: 1 + ctx };
    const r = rank(found);
    if (!bestRank || ahead(r, bestRank)) {
      best = found;
      bestRank = r;
    }
  }
  return best;
}

/** The ranking of a find: higher first, by score (context for exact
 * words, closeness for a run), then nearer the old paragraph, then nearer
 * the old offset. */
function ranker(q: LostQuote) {
  const near = number(q.near);
  return (f: Found): number[] => {
    const n = number(f.key);
    const dist = near === null || n === null ? 0 : Math.abs(n - near);
    const off = typeof q.at === "number" ? Math.abs(f.span.start - q.at) : 0;
    return [Math.round(f.score * 1e6), -dist, -off];
  };
}

const ahead = (a: number[], b: number[]) => {
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k]! > b[k]!;
  return false;
};

/** Where the stored words are now: the exact words (the place whose
 * context matches best, then the one nearest where it was), else the
 * closest run of clauses close enough to be the same passage; null:
 * nothing close. Synchronous: for one or a few paragraphs. */
export function findLostQuote(q: LostQuote, paragraphs: readonly Paragraph[]): Found | null {
  const want = unspaced(q.quote).s;
  if (!want) return null;
  const rank = ranker(q);
  let best: Found | null = null;
  for (const p of paragraphs) {
    const f = exactIn(q, want, p, rank);
    if (f && (!best || ahead(rank(f), rank(best)))) best = f;
  }
  if (best) return best;
  for (const p of paragraphs) {
    const f = closestIn(q, p);
    if (f && (!best || ahead(rank(f), rank(best)))) best = f;
  }
  return best;
}

function closestIn(q: LostQuote, p: Paragraph): Found | null {
  const span = closestSpan(q.quote, p.text);
  if (span.end <= span.start) return null;
  const score = dice(q.quote, p.text.slice(span.start, span.end));
  return score >= samePassage(q.quote) ? { key: p.key, span, exact: false, score } : null;
}

/** How long one turn of `findLostQuoteAsync` may hold the main thread. */
export const SLICE_MS = 12;

/** `findLostQuote` over many paragraphs (a whole paper) without freezing
 * the page: it gives the main thread back every `SLICE_MS`. The exact
 * words first over all, then the closest runs. `stop`: true once the
 * answer is no longer wanted (null then). */
export async function findLostQuoteAsync(
  q: LostQuote,
  paragraphs: readonly Paragraph[],
  stop: () => boolean = () => false,
): Promise<Found | null> {
  const want = unspaced(q.quote).s;
  if (!want) return null;
  const rank = ranker(q);
  let best: Found | null = null;
  let since = performance.now();
  const breathe = async () => {
    if (performance.now() - since < SLICE_MS) return;
    await new Promise((r) => setTimeout(r, 0));
    since = performance.now();
  };
  for (const p of paragraphs) {
    if (stop()) return null;
    const f = exactIn(q, want, p, rank);
    if (f && (!best || ahead(rank(f), rank(best)))) best = f;
    await breathe();
  }
  if (best) return best;
  for (const p of paragraphs) {
    if (stop()) return null;
    const f = closestIn(q, p);
    if (f && (!best || ahead(rank(f), rank(best)))) best = f;
    await breathe();
  }
  return stop() ? null : best;
}

/** Where to put a lost mark's words back in one paragraph's text: the
 * exact words (where `ctx` says it was, among several), else the closest
 * run of clauses close enough to be the same passage; null: nothing close
 * (the user drags the words). */
export function guessSpan(quote: string, text: string, ctx: Omit<LostQuote, "quote"> = {}): Span | null {
  return findLostQuote({ quote, ...ctx }, [{ key: "", text }])?.span ?? null;
}

/** The words the mark is on now, as its block shows them (board item
 * tr-replace): moved onto words of a translation, those; else every live
 * piece's words. */
export const markedQuote = (m: Pick<Mark, "pieces">) =>
  m.pieces.find((p) => !p.erased && !p.removed && !p.lost && p.tr_now)?.tr_now?.quote ??
  m.pieces
    .filter((p) => !p.erased && !p.removed)
    .map((p) => p.quote)
    .join("");

const live = (m: Pick<Mark, "pieces">) => m.pieces.filter((p) => !p.erased && !p.removed && !p.lost);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : null);

/** The words a moved mark is on now, where they still are in `text` (their
 * own place; moved by a re-translation, the place among several that
 * their context and offset say). */
export function nowSpan(m: Pick<Mark, "pieces">, text: string): Span | null {
  const now = live(m).find((p) => p.tr_now)?.tr_now;
  if (!now) return null;
  if (text.slice(now.tr_start, now.tr_end) === now.quote) return { start: now.tr_start, end: now.tr_end };
  const f = findLostQuote({ quote: now.quote, prefix: now.tr_prefix, suffix: now.tr_suffix, at: now.tr_start }, [{ key: "", text }]);
  return f?.exact ? f.span : null;
}

/** Where a lost mark's words go in `text` (a paragraph, its translation, a
 * page): where it is now when it was moved, else its marked words where
 * its stored context and offset say, else the closest run, else null. */
export function guessFor(m: Pick<Mark, "pieces">, text: string): Span | null {
  const first = live(m)[0];
  const tr = first && typeof first.tr_start === "number";
  return (
    nowSpan(m, text) ??
    guessSpan(markedQuote(m), text, {
      prefix: str(tr ? first.tr_prefix : first?.prefix),
      suffix: str(tr ? first.tr_suffix : first?.suffix),
      at: num(tr ? first.tr_start : first?.text_start),
    })
  );
}

/** Which words a lost reference says: its translation changed ("tr": the
 * approved tr-many words), or any other way it lost its place on the paper
 * (deleted, its anchor gone: "paper"). The cause itself is never shown. */
export function lostKind(m: Pick<Mark, "status">): "tr" | "paper" {
  return m.status === "translation_changed" ? "tr" : "paper";
}
