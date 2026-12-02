/** Where the words a quote block stored are in the paper now, when its
 * reference is lost (its mark deleted, its translation changed, its anchor
 * gone): the one finder behind every such jump.
 *
 * The exact words first, blind to spacing, in any paragraph given (of
 * equal finds, the one nearest the old number `near`); else the closest run
 * of clauses (`closestSpan`, bigram Dice) over all of them, when it is close
 * enough to be the same passage. A pure function over the paragraphs'
 * texts: the caller supplies the translation's (a translation mark) or the
 * paper's own (an original-language mark, or a translation mark's `orig`). */
import { closestSpan, dice, type Span } from "@/lib/marks/suggest";
import type { Mark } from "@/types/notes";

export interface LostQuote {
  quote: string;
  /** The paragraph key it was on (`h:<n>` / `p:<block>`), for ties. */
  near?: string | null;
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

/** Below this a closest run is not the same passage: a re-worded clause
 * (the approved tr-many guesses) scores about 0.3, unrelated words near 0. */
export const SAME_PASSAGE = 0.2;

const number = (key: string | null | undefined) => {
  const n = key ? Number(/(\d+)$/.exec(key)?.[1]) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Left out when comparing words: spacing, and hyphens (a PDF's text
 * layer breaks "relation-
ship" across lines; "Long‐Term" and
 * "Long-Term" are the same words). */
const IGNORED = /[\s\-\u2010\u2011\u00ad]/;

/** `text` without what is left out, with where each kept character was. */
function unspaced(text: string): { s: string; at: number[] } {
  let s = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (IGNORED.test(text[i]!)) continue;
    s += text[i];
    at.push(i);
  }
  return { s, at };
}

export function findLostQuote(q: LostQuote, paragraphs: readonly Paragraph[]): Found | null {
  const want = unspaced(q.quote).s;
  if (!want) return null;
  const near = number(q.near);
  const distance = (key: string) => {
    const n = number(key);
    return near === null || n === null ? 0 : Math.abs(n - near);
  };
  const better = (a: Found, b: Found | null) =>
    !b || a.score > b.score + 1e-9 || (Math.abs(a.score - b.score) <= 1e-9 && distance(a.key) < distance(b.key));
  let best: Found | null = null;
  for (const p of paragraphs) {
    const { s, at } = unspaced(p.text);
    const i = s.indexOf(want);
    if (i < 0) continue;
    const found: Found = { key: p.key, span: { start: at[i]!, end: at[i + want.length - 1]! + 1 }, exact: true, score: 1 };
    if (better(found, best)) best = found;
  }
  if (best) return best;
  for (const p of paragraphs) {
    const span = closestSpan(q.quote, p.text);
    if (span.end <= span.start) continue;
    const score = dice(q.quote, p.text.slice(span.start, span.end));
    const found: Found = { key: p.key, span, exact: false, score };
    if (score >= SAME_PASSAGE && better(found, best)) best = found;
  }
  return best;
}

/** Where to put a lost mark's words back in one paragraph's text: the
 * exact words, else the closest run of clauses close enough to be the same
 * passage; null: nothing close (the user drags the words). */
export function guessSpan(quote: string, text: string): Span | null {
  return findLostQuote({ quote }, [{ key: "", text }])?.span ?? null;
}

/** Which words a lost reference says: its translation changed ("tr": the
 * approved tr-many words), or any other way it lost its place on the paper
 * (deleted, its anchor gone: "paper"). The cause itself is never shown. */
export function lostKind(m: Pick<Mark, "status">): "tr" | "paper" {
  return m.status === "translation_changed" ? "tr" : "paper";
}
