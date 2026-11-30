/** A bar mark is one vertical line beside the lines it covers. It is drawn
 * as one segment per line box, and a line box is only as tall as its text,
 * so line spacing would cut the bar at every line. Each segment reaches
 * down to the next line instead, when the gap is smaller than a line (a
 * paragraph break or a skipped passage stays open). Units are the caller's
 * (px in the HTML reader, page fractions in the PDF view). */
export interface BarSegment {
  /** Where the segment ends (past the next line's top by `overlap` when it joins it). */
  bottom: number;
  /** A segment above runs into this one: its top corners stay square. */
  joinUp: boolean;
  /** This segment runs into the next line's: its bottom corners stay square. */
  joinDown: boolean;
}

export function barSegments(lines: readonly { top: number; bottom: number }[], overlap = 0): BarSegment[] {
  const next = lines.map((b) => {
    const height = b.bottom - b.top;
    // The next line: the nearest box starting below the middle of this one.
    let n = Infinity;
    for (const o of lines) {
      if (o.top > b.top + height / 2 && o.top < n) n = o.top;
    }
    return n > b.bottom - height / 2 && n - b.bottom <= height ? n : null;
  });
  return lines.map((b, i) => {
    const to = next[i];
    return {
      bottom: to === null || to === undefined ? b.bottom : Math.max(b.bottom, to + overlap),
      joinUp: next.some((n, j) => j !== i && n !== null && Math.abs(n - b.top) < 1e-9),
      joinDown: to !== null && to !== undefined,
    };
  });
}

/** Each segment's bottom (no overlap). */
export function barBottoms(lines: readonly { top: number; bottom: number }[]): number[] {
  return barSegments(lines).map((s) => s.bottom);
}

/** The corners of a segment: rounded only at the bar's own ends. */
export function barRadius(s: Pick<BarSegment, "joinUp" | "joinDown">, r: string): string {
  const top = s.joinUp ? "0" : r;
  const bottom = s.joinDown ? "0" : r;
  return `${top} ${top} ${bottom} ${bottom}`;
}
