/** Reduced motion turns off every opening and closing animation, whatever
 * class plays it. jsdom has no cascade: this compiles index.css with Tailwind
 * and reads the rules a browser would get. */
import typography from "@tailwindcss/typography";
import { compile } from "tailwindcss";
import tailwindCss from "tailwindcss/index.css?raw";
import { beforeAll, describe, expect, it } from "vitest";

import indexCss from "@/index.css?raw";

// Not exported by the package as a path.
import animateCss from "../../node_modules/tw-animate-css/dist/tw-animate.css?raw";

interface Rule {
  /** The at-rules it is in, outermost first (a nested rule's parent too). */
  within: string[];
  selector: string;
  decls: Map<string, string>;
}

/** The rules of a stylesheet (strings and comments are skipped over). */
function rulesOf(css: string): Rule[] {
  const rules: Rule[] = [];
  const stack: Rule[] = [];
  let text = "";
  const flush = () => {
    const top = stack[stack.length - 1];
    const at = text.indexOf(":");
    if (top && at > 0) top.decls.set(text.slice(0, at).trim(), text.slice(at + 1).replace(/\s+/g, " ").trim());
    text = "";
  };
  for (const [token] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\[\s\S]|[{};]|[^"'\\{};]+/g)) {
    if (token === "{") {
      const within = stack.map((r) => r.selector);
      const rule = { within, selector: text.replace(/\s+/g, " ").trim(), decls: new Map<string, string>() };
      rules.push(rule);
      stack.push(rule);
      text = "";
    } else if (token === "}") {
      flush();
      stack.pop();
    } else if (token === ";") flush();
    else text += token;
  }
  return rules;
}

/** As the app's components open and close: every way the state is marked. */
const OPEN = ["animate-in", "data-open:animate-in", "data-[state=open]:animate-in", "data-[state=delayed-open]:animate-in"];
const CLOSE = ["animate-out", "data-closed:animate-out", "data-[state=closed]:animate-out"];
const OTHER = ["duration-150", "animation-duration-200", "motion-reduce:animate-none", "animate-spin"];

let rules: Rule[] = [];
beforeAll(async () => {
  const sheets: Record<string, string> = { tailwindcss: tailwindCss, "tw-animate-css": animateCss };
  const built = await compile(indexCss, {
    loadStylesheet: (id) => Promise.resolve({ path: id, base: "", content: sheets[id] ?? "" }),
    loadModule: (id) => Promise.resolve({ path: id, base: "", module: typography }),
  });
  rules = rulesOf(built.build([...OPEN, ...CLOSE, ...OTHER]));
});

/** The animation a class plays, and the class its rule is for. */
const playing = (name: string) =>
  rules.filter((r) => new RegExp(`^${name} `).test(r.decls.get("animation") ?? ""));
const layered = (r: Rule) => r.within.some((w) => w.startsWith("@layer"));

describe("reduced motion", () => {
  it("every opening and closing class takes its time from the same two variables", () => {
    expect(playing("enter")).toHaveLength(OPEN.length);
    expect(playing("exit")).toHaveLength(CLOSE.length);
    for (const r of [...playing("enter"), ...playing("exit")]) {
      expect(r.decls.get("animation")).toMatch(/^(enter|exit) var\(--tw-animation-duration,.*var\(--tw-animation-delay,/);
    }
  });

  it("sets both to nothing for everything, over every class (an unlayered rule wins whatever its specificity)", () => {
    const off = rules.filter(
      (r) =>
        r.within.length === 1 &&
        /^@media \(prefers-reduced-motion: ?reduce\)$/.test(r.within[0]!) &&
        r.decls.get("--tw-animation-duration") === "0s" &&
        r.decls.get("--tw-animation-delay") === "0s",
    );
    expect(off).toHaveLength(1);
    expect(off[0]!.selector.split(/\s*,\s*/).sort()).toEqual(["*", "::after", "::before"]);
    // Nothing else that sets them can win over it.
    const others = rules.filter((r) => r !== off[0] && r.decls.has("--tw-animation-duration"));
    expect(others.length).toBeGreaterThan(0); // animation-duration-200
    for (const r of others) {
      expect(layered(r)).toBe(true);
      expect(r.decls.get("--tw-animation-duration")).not.toContain("!important");
    }
  });

  it("leaves spinners alone", () => {
    const spinner = rules.find((r) => r.selector === ".animate-spin");
    expect(spinner?.decls.get("animation")).toBe("var(--animate-spin)");
    const spin = rules.find((r) => r.decls.has("--animate-spin"))?.decls.get("--animate-spin");
    expect(spin).toMatch(/^spin 1s /);
    expect(spin).not.toContain("--tw-animation");
  });
});
