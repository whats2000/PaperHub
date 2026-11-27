import { describe, expect, it } from "vitest";

import { dropGap } from "./dropLine";

const blocks = [
  { id: "a", top: 100, bottom: 120 },
  { id: "b", top: 130, bottom: 170 },
  { id: "c", top: 180, bottom: 200 },
];

describe("dropGap", () => {
  it("above the first block's middle: above it", () => {
    expect(dropGap(blocks, 105)).toEqual({ after: null, atStart: true, y: 98 });
  });

  it("between two blocks: after the upper one, the line in the gap", () => {
    expect(dropGap(blocks, 140)).toEqual({ after: "a", atStart: false, y: 125 });
    expect(dropGap(blocks, 160)).toEqual({ after: "b", atStart: false, y: 175 });
  });

  it("past the last block's middle: after it", () => {
    expect(dropGap(blocks, 400)).toEqual({ after: "c", atStart: false, y: 202 });
  });

  it("an empty note: its end", () => {
    expect(dropGap([], 300, 80)).toEqual({ after: null, atStart: false, y: 80 });
  });
});
