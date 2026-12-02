/** Where a bar mark's line goes in the margin left of the text it covers
 * (both readers). */
/** Where a bar goes, left of text starting at `left`: the usual place
 * (`gap` away), then further out, then closer to the text and behind it.
 * Never in the reader's first `edge` px (while the text leaves room): the
 * panel's resize handle covers them, so a click doesn't get there. */
export function barPlace(
  left: number,
  lane: number,
  u: { width: number; gap: number; step: number; edge: number },
): number {
  const edge = Math.max(0, Math.min(u.edge, left - u.width));
  const usual = Math.max(edge, left - u.gap - u.width);
  const places: number[] = [];
  for (let x = usual; x >= edge; x -= u.step) places.push(x);
  for (let x = usual + u.step; places.length <= lane; x += u.step) places.push(x);
  return places[lane]!;
}
