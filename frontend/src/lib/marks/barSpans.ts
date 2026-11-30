/** A bar mark is one vertical line beside the lines it covers. It is drawn
 * as one segment per line box, and a line box is only as tall as its text,
 * so line spacing would cut the bar at every line. Each segment reaches
 * down to the next line instead, when the gap is smaller than a line (a
 * paragraph break or a skipped passage stays open). Units are the caller's
 * (px in the HTML reader, page fractions in the PDF view). */
export function barBottoms(lines: readonly { top: number; bottom: number }[]): number[] {
  return lines.map((b) => {
    const height = b.bottom - b.top;
    // The next line: the nearest box starting below the middle of this one.
    let next = Infinity;
    for (const o of lines) {
      if (o.top > b.top + height / 2 && o.top < next) next = o.top;
    }
    return next > b.bottom && next - b.bottom <= height ? next : b.bottom;
  });
}
