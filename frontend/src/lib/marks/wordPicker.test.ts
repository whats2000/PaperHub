import { describe, expect, it, onTestFinished, vi } from "vitest";

import { buildTextIndexIn } from "@/lib/marks/anchor";
import { attachPicker, buildStrip, keyTarget, moveEnd, stops, type StripLabels } from "./wordPicker";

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
  group: "重新標到新譯文",
  label: "方法 · 底線",
  cancel: "取消",
  confirm: "確認",
  was: "當時標的：",
  more: "展開",
  less: "收起",
  tip: "拖曳兩端的圓點調整範圍（鍵盤：Tab 到圓點，用方向鍵）",
  none: "論文裡找不到相近的句子，請在論文上拖曳選字",
  stale: "譯文剛又更新，已改到新版裡最接近的位置",
};

describe("the confirm strip", () => {
  it("says what was marked, with 取消 and 確認 (only once the words are there) and the handle tip", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const s = buildStrip(document, { labels: LABELS, quote: "舊的字", color: "red", onCancel, onConfirm });
    document.body.appendChild(s.el);
    expect(s.el.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("重新標到新譯文");
    expect(s.el.textContent).toContain("方法 · 底線");
    expect(s.el.querySelector(".ph-rt-was")?.textContent).toContain("當時標的：舊的字");
    expect(s.el.querySelector(".ph-rt-tip")?.textContent).toBe(LABELS.tip);
    expect(s.ok.disabled).toBe(true);
    s.setReady(true);
    s.ok.click();
    s.cancel.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("asks for a drag when nothing close was found, and says the handle tip again once there are words", () => {
    const strip = buildStrip(document, { labels: LABELS, quote: "x", color: "#000", onCancel: vi.fn(), onConfirm: vi.fn() });
    const tip = strip.el.querySelector(".ph-rt-tip")!;
    strip.setNone(true);
    expect([tip.textContent, tip.classList.contains("ph-rt-none")]).toEqual([LABELS.none, true]);
    strip.setNone(false);
    expect([tip.textContent, tip.classList.contains("ph-rt-none")]).toEqual([LABELS.tip, false]);
  });

  it("展開 / 收起 the words marked", () => {
    const s = buildStrip(document, { labels: LABELS, quote: "x", color: "red", onCancel: vi.fn(), onConfirm: vi.fn() });
    const more = s.el.querySelector<HTMLButtonElement>(".ph-rt-more")!;
    more.hidden = false;
    more.click();
    expect(more.textContent).toBe("收起");
    expect(s.el.querySelector(".ph-rt-was b")!.classList.contains("ph-rt-clamp")).toBe(false);
    more.click();
    expect(more.textContent).toBe("展開");
  });

  describe("展開 / 收起 glide (no jump)", () => {
    /** One line is 18 px, the whole quote 72 px (jsdom has no layout). */
    function strip(reduced = false) {
      const was = window.matchMedia;
      window.matchMedia = ((q: string) => ({ matches: reduced && q.includes("reduce"), media: q })) as unknown as typeof window.matchMedia;
      onTestFinished(() => {
        window.matchMedia = was;
      });
      const s = buildStrip(document, { labels: LABELS, quote: "很長的當時標的文字".repeat(20), color: "red", onCancel: vi.fn(), onConfirm: vi.fn() });
      document.body.appendChild(s.el);
      onTestFinished(() => s.el.remove());
      const words = s.el.querySelector<HTMLElement>(".ph-rt-was b")!;
      const full = () => !words.classList.contains("ph-rt-clamp");
      Object.defineProperty(words, "scrollHeight", { get: () => 72, configurable: true });
      Object.defineProperty(words, "offsetHeight", {
        get: () => (words.style.height ? parseFloat(words.style.height) : full() ? 72 : 18),
        configurable: true,
      });
      const more = s.el.querySelector<HTMLButtonElement>(".ph-rt-more")!;
      more.hidden = false;
      return { s, words, more };
    }

    it("展開 grows the line from one line to its full height, then lets go", () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { words, more } = strip();
      more.focus();
      more.click();
      // From one line, growing to all of it, with an eased height transition.
      expect(words.style.transition).toMatch(/height 200ms ease-out/);
      vi.advanceTimersByTime(20);
      expect(words.style.height).toBe("72px");
      expect(words.style.overflow).toBe("hidden");
      expect([more.textContent, more.getAttribute("aria-expanded")]).toEqual(["收起", "true"]);
      expect(document.activeElement).toBe(more);
      vi.advanceTimersByTime(300);
      // Done: no fixed height left behind, unclamped.
      expect([words.style.height, words.style.overflow, words.style.transition]).toEqual(["", "", ""]);
      expect(words.classList.contains("ph-rt-clamp")).toBe(false);
    });

    it("收起 shrinks it back to one line, and clamps it only once there", () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { words, more } = strip();
      more.click();
      vi.advanceTimersByTime(400);
      more.click();
      expect([more.textContent, more.getAttribute("aria-expanded")]).toEqual(["展開", "false"]);
      // Still the full text while it shrinks (no reflow at the start) ...
      expect(words.classList.contains("ph-rt-clamp")).toBe(false);
      vi.advanceTimersByTime(20);
      expect(words.style.height).toBe("18px");
      // ... and the ellipsis once it is one line.
      vi.advanceTimersByTime(300);
      expect(words.classList.contains("ph-rt-clamp")).toBe(true);
      expect(words.style.height).toBe("");
    });

    it("with reduced motion it switches at once", () => {
      const { words, more } = strip(true);
      more.click();
      expect([words.classList.contains("ph-rt-clamp"), words.style.height, words.style.transition]).toEqual([false, "", ""]);
      more.click();
      expect([words.classList.contains("ph-rt-clamp"), words.style.height]).toEqual([true, ""]);
    });
  });

  it("opens the yellow line when the translation changed while confirming", () => {
    const was = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q })) as unknown as typeof window.matchMedia;
    onTestFinished(() => {
      window.matchMedia = was;
    });
    const s = buildStrip(document, { labels: LABELS, quote: "x", color: "red", onCancel: vi.fn(), onConfirm: vi.fn() });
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
      handle: { color: "blue", ring: "#fff" },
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
      handle: { color: "blue", ring: "#fff" },
      labels: { start: "s", end: "e", startText: (w) => w, endText: (w) => w },
      onEnter: vi.fn(),
    });
    picker.set({ start: 3, end: 5 });
    const [hs] = picker.handles;
    expect(hs.style.top).toBe("100px");
    // The whole document is watched, not only the paragraph.
    expect(watched).toContain(document.documentElement);
    // Translations arrive above it: the words are 684 px lower now.
    y = 784;
    observers.forEach((cb) => cb());
    expect(hs.style.top).toBe("784px");
    // An image loading moves them too (on the next frame).
    y = 900;
    document.dispatchEvent(new Event("load"));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(hs.style.top).toBe("900px");
    picker.destroy();
  });
});
