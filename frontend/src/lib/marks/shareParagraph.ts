/** Marks drawn whole on one original paragraph (their translated words are
 * gone) all cover the same lines. Each gets a part of its own, so every one
 * shows and a click finds the one that shows there:
 *
 * - highlights share each line's height, in equal bands;
 * - underlines and wavy underlines go one under the other, bars one beside
 *   the other (`lane`, 0 the usual place; a place another mark already has
 *   there is left to it).
 *
 * A click on the words goes to what covers them: the highlights, else the
 * lines, else the bars, by the same bands (`words`; null: only its own line
 * or bar takes a click). */
import type { MarkStyle } from "@/types/notes";

/** A band of a line's height: its index and how many there are. */
export type Band = [index: number, count: number];

export interface Share {
  words: Band | null;
  lane: number;
}

const isLine = (s: MarkStyle | null) => s === "underline" || s === "wavy";

/** Each mark's share of the paragraph, in order. `taken`: an underline or a
 * bar of another mark is already in the usual place there. */
export function shareParagraph(
  styles: readonly (MarkStyle | null)[],
  taken: { line: boolean; bar: boolean },
): Share[] {
  const kind = (s: MarkStyle | null) => (s === "bar" ? "bar" : isLine(s) ? "line" : "highlight");
  const kinds = styles.map(kind);
  const owner = (["highlight", "line", "bar"] as const).find((k) => kinds.includes(k));
  const count = kinds.filter((k) => k === owner).length;
  const seen = { highlight: 0, line: taken.line ? 1 : 0, bar: taken.bar ? 1 : 0 };
  let band = 0;
  return kinds.map((k) => ({
    words: k === owner ? [band++, count] : null,
    lane: k === "highlight" ? 0 : seen[k]++,
  }));
}

/** The top and bottom of a band of a line. */
export function slice(top: number, bottom: number, [i, n]: Band): [number, number] {
  const h = (bottom - top) / n;
  return [top + i * h, top + (i + 1) * h];
}

/** Where a bar goes, left of text starting at `left`: the usual place
 * (`gap` away), then further out, then closer to the text, then at the
 * reader's very edge (`edge`: the panel's resize handle covers this much of
 * it, so a click doesn't get there), and last behind the text. */
export function barPlace(
  left: number,
  lane: number,
  u: { width: number; gap: number; step: number; edge: number },
): number {
  const edge = Math.max(0, Math.min(u.edge, left - u.width));
  const usual = Math.max(edge, left - u.gap - u.width);
  const places: number[] = [];
  let x = usual;
  for (; x >= edge; x -= u.step) places.push(x);
  const atEdge = x >= 0 ? [x] : [];
  for (x = usual + u.step; x + u.width <= left; x += u.step) places.push(x);
  places.push(...atEdge);
  for (; places.length <= lane; x += u.step) places.push(x);
  return places[lane]!;
}
