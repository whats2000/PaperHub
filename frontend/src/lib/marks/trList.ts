/** Where the list of a paragraph's changed marks goes, and what it says
 * (board item tr-many; the list is `components/canvas/TrChangedList`). */
import type { Mark } from "@/types/notes";

export const WIDTH = 360;
const EDGE = 12;
const GAP = 8;

export interface ListRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ListAnchor {
  /** The paragraph's 文, the paragraph and the reader, in the window's
   * coordinates. */
  marker: ListRect;
  paragraph: ListRect;
  viewport: ListRect;
}

/** The list header: what happened, and that these marks are not where the
 * user put them. */
export const listHeader = (t: (k: string, d: string) => string) =>
  t(
    "notes:trMany.header",
    "The translation has changed and the words you marked can't be found, so these marks are shown on the whole original paragraph for now, not on the sentence you marked.",
  );

export interface Placed {
  left: number;
  top: number;
  width: number;
  origin: string;
}

/** Under the paragraph when it fits in the reader, else beside 文. Null:
 * 文 is out of view. */
export function placeList(a: ListAnchor, height: number): Placed | null {
  const { marker: m, paragraph: p, viewport: v } = a;
  if (m.bottom < v.top || m.top > v.bottom) return null;
  const width = Math.min(WIDTH, v.right - v.left - 2 * EDGE);
  const left = Math.max(v.left + EDGE, Math.min(m.right - width, v.right - width - EDGE));
  const ox = (m.left + m.right) / 2 - left;
  if (p.bottom >= v.top && p.bottom + GAP + height <= v.bottom - GAP) {
    return { left, top: p.bottom + GAP, width, origin: `${ox}px 0` };
  }
  const up = m.bottom + 6 + height > v.bottom - GAP && m.top - 6 - height > v.top + GAP;
  return up
    ? { left, top: m.top - 6 - height, width, origin: `${ox}px 100%` }
    : { left, top: Math.min(m.bottom + 6, v.bottom - height - GAP), width, origin: `${ox}px 0` };
}

/** The words a mark was made on, as the user marked them. */
export const markedWords = (m: Mark) =>
  m.pieces
    .filter((p) => !p.erased && !p.removed)
    .map((p) => p.quote)
    .join(" … ");

