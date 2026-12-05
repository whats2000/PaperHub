import { describe, expect, it, onTestFinished, vi } from "vitest";

import { buildTextIndexIn } from "@/lib/marks/anchor";
import { attachPicker, buildStrip, keyTarget, moveEnd, stops, wordDiff, type StripLabels } from "./wordPicker";

const TEXT = "甲乙，丙丁。戊己";

describe("moving one end of the chosen words", () => {
  it("moves that end", () => {
    expect(moveEnd({ start: 2, end: 5 }, "end", 7, 8)).toEqual({ span: { start: 2, end: 7 }, which: "end" });
    expect(moveEnd({ start: 2, end: 5 }, "start", 0, 8)).toEqual({ span: { start: 0, end: 5 }, which: "start" });
  });
  it("swaps the ends when dragged past the other one", () => {
    expect(moveEnd({ start: 2, end: 5 }, "start", 7, 8)).toEqual({ span: { start: 5, end: 7 }, which: "end" });
  });
  it("keeps at least one character, inside the text", () => {
    expect(moveEnd({ start: 2, end: 5 }, "end", 2, 8).span).toEqual({ start: 2, end: 3 });
    expect(moveEnd({ start: 2, end: 5 }, "end", 99, 8).span).toEqual({ start: 2, end: 8 });
  });
});

describe("keys on a handle", () => {
  it("← → one character, Ctrl to the next punctuation, Home / End to the ends", () => {
    expect(stops(TEXT)).toEqual([0, 3, 6, 8]);
    expect(keyTarget("ArrowLeft", false, 4, TEXT)).toBe(3);
    expect(keyTarget("ArrowRight", false, 4, TEXT)).toBe(5);
    expect(keyTarget("ArrowRight", true, 4, TEXT)).toBe(6);
    expect(keyTarget("ArrowLeft", true, 4, TEXT)).toBe(3);
    expect(keyTarget("ArrowLeft", true, 3, TEXT)).toBe(0);
    expect(keyTarget("Home", false, 4, TEXT)).toBe(0);
    expect(keyTarget("End", false, 4, TEXT)).toBe(8);
    expect(keyTarget("a", false, 4, TEXT)).toBeNull();
  });
});

const LABELS: StripLabels = {
  group: "編輯標記範圍",
  label: "方法 · 底線",
  cancel: "取消",
  confirm: "確認",
  found: "系統找到的最接近位置，請對照後確認",
  then: "當時標的字",
  now: "現在選到的字",
  tip: "拖曳兩端的圓點調整範圍（鍵盤：Tab 到圓點，用方向鍵）",
  none: "論文裡找不到相近的句子，請在論文上拖曳選字",
  stale: "譯文剛又更新，已改到新版裡最接近的位置",
};

describe("the words marked then and the words chosen now, compared", () => {
  it("marks what was dropped and what was added (CJK per character, words whole)", () => {
    expect(wordDiff("甲乙丙", "乙丙丁")).toEqual([
      [{ text: "甲", kind: "del" }, { text: "乙丙", kind: "same" }],
      [{ text: "乙丙", kind: "same" }, { text: "丁", kind: "ins" }],
    ]);
    expect(wordDiff("the cat sat", "the cat")).toEqual([
      [{ text: "the cat", kind: "same" }, { text: " sat", kind: "del" }],
      [{ text: "the cat", kind: "same" }],
    ]);
  });
});

describe("the confirm strip", () => {
  it("one strip for every re-range: the mark, 取消 and 確認 (only once the words are there) and the handle tip", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const s = buildStrip(document, { labels: LABELS, quote: "舊的字", compare: false, color: "red", onCancel, onConfirm });
    document.body.appendChild(s.el);
    expect(s.el.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("編輯標記範圍");
    expect(s.el.textContent).toContain("方法 · 底線");
    // A mark whose words are all there: no comparison, only the tip.
    expect(s.el.querySelector(".ph-rt-cmp")).toBeNull();
    expect(s.el.textContent).not.toContain("舊的字");
    expect(s.el.querySelector(".ph-rt-tip")?.textContent).toBe(LABELS.tip);
    expect(s.ok.disabled).toBe(true);
    s.setReady(true);
    s.ok.click();
    s.cancel.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    s.el.remove();
  });

  it("its words lost: says it is the closest place and shows 當時標的字 beside 現在選到的字, the differences marked", () => {
    const s = buildStrip(document, { labels: LABELS, quote: "甲乙丙", compare: true, color: "red", onCancel: vi.fn(), onConfirm: vi.fn() });
    expect(s.el.textContent).toContain(LABELS.found);
    const cmp = s.el.querySelector(".ph-rt-cmp")!;
    expect(cmp.textContent).toContain("當時標的字");
    expect(cmp.textContent).toContain("現在選到的字");
    s.setNow("乙丙丁");
    expect([...cmp.querySelectorAll("del")].map((e) => e.textContent)).toEqual(["甲"]);
    expect([...cmp.querySelectorAll("ins")].map((e) => e.textContent)).toEqual(["丁"]);
    s.setNow("甲乙丙");
    expect(cmp.querySelectorAll("del, ins").length).toBe(0);
  });

  it("asks for a drag when nothing close was found, and says the handle tip again once there are words", () => {
    const strip = buildStrip(document, { labels: LABELS, quote: "x", compare: true, color: "#000", onCancel: vi.fn(), onConfirm: vi.fn() });
    const tip = strip.el.querySelector(".ph-rt-tip")!;
    strip.setNone(true);
    expect([tip.textContent, tip.classList.contains("ph-rt-none")]).toEqual([LABELS.none, true]);
    strip.setNone(false);
    expect([tip.textContent, tip.classList.contains("ph-rt-none")]).toEqual([LABELS.tip, false]);
  });

  it("opens the yellow line when the translation changed while confirming", () => {
    const was = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q })) as unknown as typeof window.matchMedia;
    onTestFinished(() => {
      window.matchMedia = was;
    });
    const s = buildStrip(document, { labels: LABELS, quote: "x", compare: true, color: "red", onCancel: vi.fn(), onConfirm: vi.fn() });
    s.setStale(true);
    expect(s.el.querySelector(".ph-rt-stw")?.getAttribute("data-state")).toBe("open");
    expect(s.el.querySelector('[role="status"]')?.textContent).toBe(LABELS.stale);
  });
});

describe("the handles", () => {
  it("are sliders named for each end, saying where it is; Enter confirms; keys move the end", () => {
    const p = document.createElement("p");
    p.textContent = TEXT;
    const layer = document.createElement("div");
    document.body.append(p, layer);
    // jsdom has no layout: give every range a box.
    const rects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects")!;
    Range.prototype.getClientRects = function () {
      return [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    };
    onTestFinished(() => {
      Object.defineProperty(Range.prototype, "getClientRects", rects);
    });
    const onEnter = vi.fn();
    const picker = attachPicker({
      doc: document,
      text: () => p,
      index: () => buildTextIndexIn(p),
      layer,
      style: "underline",
      color: "blue",
      handle: { color: "blue" },
      labels: {
        start: "標記起點",
        end: "標記終點",
        startText: (w) => `從「${w}…」開始`,
        endText: (w, n) => `到「…${w}」結束，共 ${n} 字`,
      },
      onEnter,
    });
    picker.set({ start: 3, end: 5 });
    const [hs, he] = picker.handles;
    expect(hs.getAttribute("role")).toBe("slider");
    expect(hs.getAttribute("aria-label")).toBe("標記起點");
    expect(he.getAttribute("aria-label")).toBe("標記終點");
    expect(hs.getAttribute("aria-valuenow")).toBe("3");
    expect(he.getAttribute("aria-valuetext")).toBe("到「…甲乙，丙丁」結束，共 2 字");
    expect(hs.tabIndex).toBe(0);
    he.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(picker.get()).toEqual({ start: 3, end: 6 });
    hs.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(picker.get()).toEqual({ start: 0, end: 6 });
    he.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onEnter).toHaveBeenCalledTimes(1);
    picker.destroy();
    expect(hs.tabIndex).toBe(-1);
  });
});

describe("the handles follow the words when the page moves (user bug: they stayed over a figure)", () => {
  it("content inserted above (translations, images) re-places them on the words", async () => {
    const p = document.createElement("p");
    p.textContent = TEXT;
    const layer = document.createElement("div");
    document.body.append(p, layer);
    let y = 100;
    const rects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects")!;
    Range.prototype.getClientRects = function () {
      return [new DOMRect(0, y, 10, 10)] as unknown as DOMRectList;
    };
    // jsdom has no ResizeObserver: one that says when the page resized.
    const observers: (() => void)[] = [];
    const watched: Element[] = [];
    const RO = class {
      constructor(cb: () => void) {
        observers.push(cb);
      }
      observe(el: Element) {
        watched.push(el);
      }
      disconnect() {}
    };
    const had = globalThis.ResizeObserver;
    globalThis.ResizeObserver = RO as unknown as typeof ResizeObserver;
    onTestFinished(() => {
      Object.defineProperty(Range.prototype, "getClientRects", rects);
      globalThis.ResizeObserver = had;
    });
    const picker = attachPicker({
      doc: document,
      text: () => p,
      index: () => buildTextIndexIn(p),
      layer,
      style: "highlight",
      color: "blue",
      handle: { color: "blue" },
      labels: { start: "s", end: "e", startText: (w) => w, endText: (w) => w },
      onEnter: vi.fn(),
    });
    picker.set({ start: 3, end: 5 });
    const [hs] = picker.handles;
    // The start knob sits above the first line (24px tall, off the text).
    expect(hs.style.top).toBe("76px");
    // The whole document is watched, not only the paragraph.
    expect(watched).toContain(document.documentElement);
    // Translations arrive above it: the words are 684 px lower now.
    y = 784;
    observers.forEach((cb) => cb());
    expect(hs.style.top).toBe("760px");
    // An image loading moves them too (on the next frame).
    y = 900;
    document.dispatchEvent(new Event("load"));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(hs.style.top).toBe("876px");
    picker.destroy();
  });
});

describe("only the knob takes the pointer (board item tr-replace: no accidental drags)", () => {
  function setup(o: { quiet?: boolean; onGrab?: () => void; markId?: string } = {}) {
    const p = document.createElement("p");
    p.textContent = TEXT;
    const layer = document.createElement("div");
    document.body.append(p, layer);
    // Each character 10px wide on one 20px line at y=100.
    const rects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects")!;
    const bounding = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
    Range.prototype.getClientRects = function (this: Range) {
      return [new DOMRect(this.startOffset * 10, 100, (this.endOffset - this.startOffset) * 10, 20)] as unknown as DOMRectList;
    };
    onTestFinished(() => {
      Object.defineProperty(Range.prototype, "getClientRects", rects);
      if (bounding) Object.defineProperty(Range.prototype, "getBoundingClientRect", bounding);
      p.remove();
      layer.remove();
    });
    const picker = attachPicker({
      doc: document,
      text: () => p,
      index: () => buildTextIndexIn(p),
      layer,
      style: "highlight",
      color: "blue",
      handle: { color: "blue" },
      labels: { start: "s", end: "e", startText: (w) => w, endText: (w) => w },
      onEnter: vi.fn(),
      ...o,
    });
    picker.set({ start: 3, end: 5 });
    return { p, layer, picker };
  }

  it("the start knob is a 24px box above the first line, the end knob one below the last; the bars don't take the pointer", () => {
    const { layer, picker } = setup();
    const [hs, he] = picker.handles;
    expect([hs.style.left, hs.style.top, hs.style.width, hs.style.height]).toEqual(["18px", "76px", "24px", "24px"]);
    expect([he.style.left, he.style.top]).toEqual(["38px", "120px"]);
    const bars = layer.querySelectorAll<HTMLElement>(".ph-rt-hb");
    expect(bars.length).toBe(2);
    expect([bars[0]!.style.top, bars[0]!.style.height]).toEqual(["100px", "20px"]);
    picker.destroy();
  });

  it("moving a knob less than 4px is not a drag", () => {
    const { picker } = setup();
    const [, he] = picker.handles;
    he.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 50, clientY: 130, bubbles: true }));
    he.dispatchEvent(new PointerEvent("pointermove", { clientX: 52, clientY: 131, bubbles: true }));
    he.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect(picker.get()).toEqual({ start: 3, end: 5 });
    picker.destroy();
  });

  it("quiet (a mark just clicked): no preview, words selectable as usual; a real drag of a knob calls onGrab and moves the end", () => {
    const onGrab = vi.fn();
    const { p, layer, picker } = setup({ quiet: true, onGrab });
    const [hs, he] = picker.handles;
    expect(hs.hasAttribute("data-quiet")).toBe(true);
    expect(layer.querySelector(".ph-rt-pre")).toBeNull();
    // A press on the words is the page's own (a selection), not the picker's.
    const down = new PointerEvent("pointerdown", { button: 0, clientX: 45, clientY: 110, bubbles: true, cancelable: true });
    p.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    he.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 50, clientY: 130, bubbles: true }));
    he.dispatchEvent(new PointerEvent("pointermove", { clientX: 72, clientY: 130, bubbles: true }));
    expect(onGrab).toHaveBeenCalledTimes(1);
    expect(picker.get()).toEqual({ start: 3, end: 7 });
    picker.wake();
    expect(hs.hasAttribute("data-quiet")).toBe(false);
    expect(layer.querySelector(".ph-rt-pre")).not.toBeNull();
    picker.destroy();
  });

  it("while its range is edited the mark as drawn is hidden (one look: only the chosen words); quiet it stays", () => {
    const drawn = document.createElement("div");
    drawn.dataset.mark = "mk_x";
    document.body.appendChild(drawn);
    onTestFinished(() => drawn.remove());
    const { picker } = setup({ quiet: true, markId: "mk_x" });
    expect(getComputedStyle(drawn).visibility).not.toBe("hidden");
    picker.wake();
    expect(getComputedStyle(drawn).visibility).toBe("hidden");
    picker.destroy();
    expect(getComputedStyle(drawn).visibility).not.toBe("hidden");
  });

  it("a light tint over the chosen words while the knobs show, fainter when quiet; fades when hidden (board item tr-replace v5)", () => {
    const { layer, picker } = setup({ quiet: true });
    const tint = () => [...layer.querySelectorAll<HTMLElement>(".ph-rt-tint")];
    const shown = () => layer.querySelector(".ph-rt-tints")!.hasAttribute("data-on");
    expect(tint().map((t) => [t.style.left, t.style.top, t.style.width, t.style.height])).toEqual([["30px", "100px", "20px", "20px"]]);
    expect(tint()[0]!.hasAttribute("data-quiet")).toBe(true);
    expect(shown()).toBe(true);
    // Hidden while typing: it fades with the knobs.
    picker.setHidden(true);
    expect(shown()).toBe(false);
    picker.setHidden(false);
    picker.wake();
    expect(shown()).toBe(true);
    expect(tint().length).toBe(1);
    expect(tint()[0]!.hasAttribute("data-quiet")).toBe(false);
    picker.destroy();
    expect(shown()).toBe(false);
  });

  it("while its knobs show, the mark drops its hover ring (the tint says which words); back when hidden or gone", () => {
    const drawn = document.createElement("div");
    drawn.dataset.mark = "mk_r";
    drawn.style.boxShadow = "0 0 0 1px #888";
    document.body.appendChild(drawn);
    onTestFinished(() => drawn.remove());
    const { picker } = setup({ quiet: true, markId: "mk_r" });
    expect(getComputedStyle(drawn).boxShadow).toBe("none");
    picker.setHidden(true);
    expect(getComputedStyle(drawn).boxShadow).not.toBe("none");
    picker.setHidden(false);
    picker.wake();
    expect(getComputedStyle(drawn).boxShadow).toBe("none");
    picker.destroy();
    expect(getComputedStyle(drawn).boxShadow).not.toBe("none");
  });

  it("a knob focused by the pointer shows no keyboard ring; a key on it brings the ring back", () => {
    const { picker } = setup();
    const [hs, he] = picker.handles;
    he.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 50, clientY: 130, bubbles: true }));
    he.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect([hs.hasAttribute("data-pointer"), he.hasAttribute("data-pointer")]).toEqual([true, true]);
    he.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect([hs.hasAttribute("data-pointer"), he.hasAttribute("data-pointer")]).toEqual([false, false]);
    const css = document.getElementById("ph-rt-style")!.textContent;
    expect(css).not.toMatch(/\.ph-rt-hd:focus-visible::after/);
    expect(css).toMatch(/\.ph-rt-hd:focus-visible:not\(\[data-pointer\]\)::after \{ box-shadow/);
    picker.destroy();
  });

  it("the knobs are teardrops whose point meets the line, with no ring", () => {
    setup().picker.destroy();
    const css = document.getElementById("ph-rt-style")!.textContent;
    expect(css).toMatch(/\.ph-rt-hd::after \{(?=[^}]*transform: rotate\(45deg\))(?=[^}]*border-radius: 50% 50% 0 50%)/);
    expect(css).toMatch(/\.ph-rt-hd\[data-end="end"\]::after \{[^}]*border-radius: 0 50% 50% 50%/);
    expect(css).not.toMatch(/--rt-hd-ring/);
  });

  it("hidden while the user types (setHidden), back on (setHidden(false))", () => {
    const { picker } = setup({ quiet: true });
    const [hs] = picker.handles;
    picker.setHidden(true);
    expect(hs.hasAttribute("data-on")).toBe(false);
    expect(hs.tabIndex).toBe(-1);
    picker.setHidden(false);
    expect(hs.hasAttribute("data-on")).toBe(true);
    picker.destroy();
  });
});
