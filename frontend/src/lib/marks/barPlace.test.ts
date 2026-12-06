import { describe, expect, it } from "vitest";

import { barPlace } from "@/lib/marks/barPlace";

describe("barPlace", () => {
  const PX = { width: 3, gap: 7, step: 5, edge: 6 };
  const places = (left: number) => [0, 1, 2, 3].map((lane) => barPlace(left, lane, PX));

  it("is the usual place, then further out", () => {
    expect(places(40)).toEqual([30, 25, 20, 15]);
  });

  it("keeps off the panel's edge, which the resize handle covers, while there is room", () => {
    // The second goes just behind the text rather than under the handle.
    expect(places(12).slice(0, 2)).toEqual([6, 11]);
    expect(places(26)).toEqual([16, 11, 6, 21]);
  });

  it("gives every bar a place of its own, however narrow the margin", () => {
    for (const left of [0, 4, 8, 12, 17]) {
      const at = places(left).sort((a, b) => a - b);
      expect(at.every((x, i) => i === 0 || x - at[i - 1]! >= PX.width)).toBe(true);
      expect(at[0]).toBeGreaterThanOrEqual(0);
    }
  });
});
