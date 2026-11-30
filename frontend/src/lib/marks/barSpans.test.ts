import { describe, expect, it } from "vitest";

import { barBottoms } from "@/lib/marks/barSpans";

describe("barBottoms", () => {
  it("stretches each line's bar down to the next line, so the bar is one line", () => {
    // Lines 16 tall every 26 (line spacing leaves a 10 gap).
    expect(barBottoms([{ top: 20, bottom: 36 }, { top: 46, bottom: 62 }, { top: 72, bottom: 88 }])).toEqual([46, 72, 88]);
  });

  it("leaves a gap taller than a line (a paragraph break) open", () => {
    expect(barBottoms([{ top: 20, bottom: 36 }, { top: 80, bottom: 96 }])).toEqual([36, 96]);
  });

  it("joins lines given in any order, and boxes on one line reach the next line", () => {
    // Two boxes on the first line (e.g. text around an inline equation).
    expect(
      barBottoms([
        { top: 46, bottom: 62 },
        { top: 20, bottom: 36 },
        { top: 21, bottom: 35 },
      ]),
    ).toEqual([62, 46, 46]);
  });

  it("keeps a single line as it is", () => {
    expect(barBottoms([{ top: 0.05, bottom: 0.07 }])).toEqual([0.07]);
    expect(barBottoms([])).toEqual([]);
  });
});
