/** Where a mark whose translated words are gone might go in the new
 * translation (board item tr-many): a suggestion only — nothing is marked
 * until the user says so. The candidates are the translation's clauses
 * (ending at ，。；？！：、) and each two clauses next to each other, in
 * text order; the closest to the marked words by character-pair (bigram)
 * Dice, punctuation and spaces left out. */

const PUNCT = /[，。；？！：、]/;
const DROP = /[，。；？！：、\s]/g;

export interface Span {
  start: number;
  end: number;
}

function bigrams(text: string): string[] {
  const t = text.replace(DROP, "");
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Bigram Dice similarity of two texts (0..1). */
export function dice(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.length || !B.length) {
    const x = a.replace(DROP, "");
    return x !== "" && x === b.replace(DROP, "") ? 1 : 0;
  }
  const left = new Map<string, number>();
  for (const x of A) left.set(x, (left.get(x) ?? 0) + 1);
  let k = 0;
  for (const x of B) {
    const c = left.get(x);
    if (c) {
      k++;
      left.set(x, c - 1);
    }
  }
  return (2 * k) / (A.length + B.length);
}

/** The spans a mark could be put on: each clause and each two adjacent
 * clauses, in text order, without their end punctuation. */
export function suggestions(text: string): Span[] {
  const clauses: Span[] = [];
  const re = /[^，。；？！：、]+[，。；？！：、]?/g;
  for (let m = re.exec(text); m; m = re.exec(text)) clauses.push({ start: m.index, end: m.index + m[0].length });
  const trim = ({ start, end }: Span): Span => {
    while (end > start && (PUNCT.test(text[end - 1]!) || /\s/.test(text[end - 1]!))) end--;
    while (start < end && /\s/.test(text[start]!)) start++;
    return { start, end };
  };
  const out: Span[] = [];
  clauses.forEach((c, i) => {
    out.push(trim(c));
    const next = clauses[i + 1];
    if (next) out.push(trim({ start: c.start, end: next.end }));
  });
  return out.filter((s) => s.end > s.start);
}

/** The index in `all` of the span closest to the marked words (the first
 * of equals). */
export function bestSuggestion(quote: string, text: string, all: readonly Span[]): number {
  let best = 0;
  let score = -1;
  all.forEach((s, i) => {
    const v = dice(quote, text.slice(s.start, s.end));
    if (v > score + 1e-9) {
      score = v;
      best = i;
    }
  });
  return best;
}
