/** Where a mark whose translated words are gone might go in the new
 * translation (board item tr-many): a guess the user confirms or adjusts —
 * nothing is marked until they do. The candidates are every run of
 * clauses (a clause ends at ，。；？！：、), from one clause up to the whole
 * paragraph; the closest to the marked words by character-pair (bigram)
 * Dice, punctuation and spaces left out. So a mark on a whole paragraph
 * gets the whole new paragraph, and a short mark a short run. */

/** A clause ends at ，。；？！：、, or (the paper's own words) at , . ; : ? !
 * before a space or the end ("0.001" and "e.g" do not end one). */
const CLAUSE = /[^，。；？！：、]+?(?:[，。；？！：、]|[,.;:?!](?=\s|$)|$)/g;
const DROP = /[，。；？！：、,.;:?!\s]/g;
/** One character `DROP` leaves out. */
const DROPPED = /[，。；？！：、,.;:?!\s]/;
/** Only a pause is trimmed from a run's end; a full stop or a question mark
 * belongs to its sentence. */
const PAUSE = /[，、；：,;:\s]/;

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

/** Every run of clauses in `text`, in text order (by start, then length),
 * a trailing pause trimmed and leading space skipped. */
export function spans(text: string): Span[] {
  const clauses: Span[] = [];
  CLAUSE.lastIndex = 0;
  for (let m = CLAUSE.exec(text); m && m[0]; m = CLAUSE.exec(text)) clauses.push({ start: m.index, end: m.index + m[0].length });
  const out: Span[] = [];
  clauses.forEach((c, i) => {
    for (let j = i; j < clauses.length; j++) {
      let start = c.start;
      let end = clauses[j]!.end;
      while (end > start && PAUSE.test(text[end - 1]!)) end--;
      while (start < end && /\s/.test(text[start]!)) start++;
      if (end > start) out.push({ start, end });
    }
  });
  return out;
}

/** The run of clauses closest to the marked words (the first of equals);
 * the whole text when it has none. Each run's score is the bigram Dice of
 * `dice`, counted as the run grows clause by clause (one pass per first
 * clause, not one per run), and runs over three times the quote's length
 * (plus a few characters) are not tried: they cannot be close. So a long
 * page costs clauses × the quote's length, not clauses² × the page. */
export function closestSpan(quote: string, text: string): Span {
  const clauses: Span[] = [];
  CLAUSE.lastIndex = 0;
  for (let m = CLAUSE.exec(text); m && m[0]; m = CLAUSE.exec(text)) clauses.push({ start: m.index, end: m.index + m[0].length });
  const q = quote.replace(DROP, "");
  const want = new Map<string, number>();
  for (let i = 0; i < q.length - 1; i++) {
    const b = q.slice(i, i + 2);
    want.set(b, (want.get(b) ?? 0) + 1);
  }
  const nA = Math.max(0, q.length - 1);
  const limit = q.length * 3 + 16;
  const keep = (c: string) => !DROPPED.test(c);
  let best: Span = { start: 0, end: text.length };
  let score = -1;
  for (let i = 0; i < clauses.length; i++) {
    const used = new Map<string, number>();
    let k = 0;
    let nB = 0;
    let kept = "";
    let prev: string | null = null;
    for (let j = i; j < clauses.length; j++) {
      const c = clauses[j]!;
      for (let x = c.start; x < c.end; x++) {
        const ch = text[x]!;
        if (!keep(ch)) continue;
        if (prev !== null) {
          const b = prev + ch;
          nB++;
          const u = used.get(b) ?? 0;
          if (u < (want.get(b) ?? 0)) {
            k++;
            used.set(b, u + 1);
          }
        }
        prev = ch;
        if (kept.length <= limit) kept += ch;
      }
      if (kept.length > limit) break;
      let start = clauses[i]!.start;
      let end = c.end;
      while (end > start && PAUSE.test(text[end - 1]!)) end--;
      while (start < end && /\s/.test(text[start]!)) start++;
      if (end <= start) continue;
      const v = !nA || !nB ? (q !== "" && q === kept ? 1 : 0) : (2 * k) / (nA + nB);
      if (v > score + 1e-9) {
        score = v;
        best = { start, end };
      }
    }
  }
  return best;
}
