import { describe, expect, it } from "vitest";

import { barBottoms, barRadius, barSegments } from "@/lib/marks/barSpans";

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

  it("squares the corners where segments join and overlaps them, so no notch or seam shows", () => {
    const segs = barSegments([{ top: 20, bottom: 36 }, { top: 46, bottom: 62 }, { top: 72, bottom: 88 }], 1);
    expect(segs.map((s) => s.bottom)).toEqual([47, 73, 88]);
    expect(segs.map((s) => [s.joinUp, s.joinDown])).toEqual([[false, true], [true, true], [true, false]]);
    expect(segs.map((s) => barRadius(s, "1.5px"))).toEqual([
      "1.5px 1.5px 0 0",
      "0 0 0 0",
      "0 0 1.5px 1.5px",
    ]);
    // A lone line keeps all four rounded corners.
    expect(barRadius(barSegments([{ top: 0, bottom: 16 }])[0]!, "1.5px")).toBe("1.5px 1.5px 1.5px 1.5px");
  });

  it("keeps a single line as it is", () => {
    expect(barBottoms([{ top: 0.05, bottom: 0.07 }])).toEqual([0.07]);
    expect(barBottoms([])).toEqual([]);
  });
});
