import { describe, expect, it } from "vitest";

import indexCss from "@/index.css?raw";

describe("colours stored before the palette dropped yellow", () => {
  it("still draw: a dark tint for a stored yellow background", () => {
    expect(indexCss).toMatch(/--bn-colors-highlights-yellow-background:\s*#564328/);
  });

  it("keep a word's own text colour when it also holds a background", () => {
    expect(indexCss).toMatch(/\[data-style-type="textColor"\] \[data-style-type="backgroundColor"\] \{\s*color: inherit;/);
  });
});
