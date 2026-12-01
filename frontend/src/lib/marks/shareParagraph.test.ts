import { describe, expect, it } from "vitest";

import { barPlace, shareParagraph, slice } from "@/lib/marks/shareParagraph";

const FREE = { line: false, bar: false };

describe("shareParagraph", () => {
  it("gives one mark the whole paragraph, in its own place", () => {
    for (const style of ["highlight", "underline", "wavy", "bar"] as const) {
      expect(shareParagraph([style], FREE)).toEqual([{ words: [0, 1], lane: 0 }]);
    }
  });

  it("gives each highlight its own band of every line", () => {
    expect(shareParagraph(["highlight", "highlight", "highlight"], FREE).map((s) => s.words)).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
  });

  it("keeps lines apart from lines, and bars from bars", () => {
    expect(shareParagraph(["underline", "bar", "wavy", "bar"], FREE).map((s) => s.lane)).toEqual([0, 0, 1, 1]);
  });

  it("gives the words to what covers them: highlights, else lines, else bars", () => {
    expect(shareParagraph(["bar", "highlight", "underline"], FREE).map((s) => s.words)).toEqual([null, [0, 1], null]);
    expect(shareParagraph(["bar", "underline", "wavy"], FREE).map((s) => s.words)).toEqual([null, [0, 2], [1, 2]]);
    expect(shareParagraph(["bar", "bar"], FREE).map((s) => s.words)).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  it("starts beside a line or bar another mark already has there", () => {
    expect(shareParagraph(["bar", "underline"], { line: false, bar: true }).map((s) => s.lane)).toEqual([1, 0]);
    expect(shareParagraph(["bar", "underline"], { line: true, bar: false }).map((s) => s.lane)).toEqual([0, 1]);
  });
});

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

describe("slice", () => {
  it("cuts a line into equal bands from its top", () => {
    expect(slice(10, 30, [0, 1])).toEqual([10, 30]);
    expect(slice(10, 30, [1, 2])).toEqual([20, 30]);
  });
});
