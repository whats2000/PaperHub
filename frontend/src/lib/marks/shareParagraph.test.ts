import { describe, expect, it } from "vitest";

import { shareParagraph, slice } from "@/lib/marks/shareParagraph";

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

describe("slice", () => {
  it("cuts a line into equal bands from its top", () => {
    expect(slice(10, 30, [0, 1])).toEqual([10, 30]);
    expect(slice(10, 30, [1, 2])).toEqual([20, 30]);
  });
});
