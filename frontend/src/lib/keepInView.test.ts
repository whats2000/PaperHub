/** Keeping what a jump showed in view while the page above it still loads
 * (translations and images arriving above the guessed words). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepInView, type KeepInView } from "@/lib/keepInView";

const H = 500;

/** A scroller over a fake page: the target sits at `at.y` in the page, so on
 * screen at `at.y - scrollTop`. Content inserted above moves `at.y`. */
function page() {
  const scroller = document.createElement("div");
  document.body.appendChild(scroller);
  let top = 0;
  Object.defineProperty(scroller, "scrollTop", {
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.round(v));
    },
    configurable: true,
  });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 400, H);
  const at = { y: 3000, h: 80 };
  const target = () => ({ top: at.y - top, bottom: at.y - top + at.h });
  const onScreen = () => {
    const r = target();
    return r.top >= 0 && r.bottom <= H;
  };
  return { scroller, at, target, onScreen, scrollTop: () => top };
}

let keep: KeepInView | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => setTimeout(() => cb(Date.now()), 16));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => clearTimeout(id));
});
afterEach(() => {
  keep?.stop();
  keep = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("keepInView", () => {
  it("glides the target into view", () => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target });
    expect(p.onScreen()).toBe(false);
    vi.advanceTimersByTime(1500);
    expect(p.onScreen()).toBe(true);
    // Centred.
    const r = p.target();
    expect(Math.abs((r.top + r.bottom) / 2 - H / 2)).toBeLessThanOrEqual(2);
  });

  it("scrolls again when content loads above it after the jump", () => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target });
    vi.advanceTimersByTime(1500);
    expect(p.onScreen()).toBe(true);
    // Translation boxes and images arrive above: the words move 2400 px down.
    p.at.y += 2400;
    vi.advanceTimersByTime(50);
    expect(p.onScreen()).toBe(false);
    vi.advanceTimersByTime(1500);
    expect(p.onScreen()).toBe(true);
    // A placeholder above turns out shorter: they move up past the top.
    p.at.y -= 1400;
    vi.advanceTimersByTime(1500);
    expect(p.onScreen()).toBe(true);
  });

  it("leaves a small shift that keeps it in view alone", () => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target });
    vi.advanceTimersByTime(1500);
    const before = p.scrollTop();
    p.at.y += 60;
    vi.advanceTimersByTime(500);
    expect(p.scrollTop()).toBe(before);
    expect(p.onScreen()).toBe(true);
  });

  it.each(["wheel", "pointerdown", "keydown", "touchstart"])("stops for good once the user acts (%s)", (type) => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target });
    vi.advanceTimersByTime(1500);
    p.scroller.dispatchEvent(new Event(type, { bubbles: true }));
    // The user's own scroll is never fought.
    p.scroller.scrollTop = 100;
    p.at.y += 2400;
    vi.advanceTimersByTime(3000);
    expect(p.scrollTop()).toBe(100);
    expect(keep.stopped).toBe(true);
  });

  it("an input inside the scroller stops it too (the event reaches it)", () => {
    const p = page();
    const inner = document.createElement("p");
    p.scroller.appendChild(inner);
    keep = keepInView({ scroller: p.scroller, target: p.target });
    vi.advanceTimersByTime(200);
    inner.dispatchEvent(new Event("wheel", { bubbles: true }));
    const now = p.scrollTop();
    vi.advanceTimersByTime(2000);
    expect(p.scrollTop()).toBe(now);
  });

  it("with reduced motion, jumps straight there", () => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target, reduced: true });
    vi.advanceTimersByTime(20);
    expect(p.onScreen()).toBe(true);
  });

  it("waits while there is nothing to show yet", () => {
    const p = page();
    let ready = false;
    keep = keepInView({ scroller: p.scroller, target: () => (ready ? p.target() : null) });
    vi.advanceTimersByTime(500);
    expect(p.scrollTop()).toBe(0);
    ready = true;
    vi.advanceTimersByTime(1500);
    expect(p.onScreen()).toBe(true);
  });

  it("a tall target shows its top first", () => {
    const p = page();
    p.at.h = 1200;
    keep = keepInView({ scroller: p.scroller, target: p.target, reduced: true });
    vi.advanceTimersByTime(100);
    const r = p.target();
    expect(r.top).toBeGreaterThanOrEqual(0);
    expect(r.top).toBeLessThan(H / 2);
  });

  it("ends by itself once nothing has needed a correction for a while", () => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target, quietMs: 2000 });
    vi.advanceTimersByTime(1500);
    expect(keep.stopped).toBe(false);
    vi.advanceTimersByTime(2500);
    expect(keep.stopped).toBe(true);
  });

  it("stop() ends it at once", () => {
    const p = page();
    keep = keepInView({ scroller: p.scroller, target: p.target });
    keep.stop();
    vi.advanceTimersByTime(1500);
    expect(p.scrollTop()).toBe(0);
  });
});

describe("keepInView, nearest", () => {
  it("scrolls only as far as needed to show the bottom, and leaves an in-view target alone", () => {
    const p = page();
    p.at.y = 450; // bottom at 530: 54 px past the view's bottom margin
    keep = keepInView({ scroller: p.scroller, target: p.target, block: "nearest" });
    vi.advanceTimersByTime(1000);
    const r = p.target();
    expect(r.bottom).toBeLessThanOrEqual(H - 24 + 1);
    expect(r.bottom).toBeGreaterThan(H - 24 - 3);
    const still = p.scrollTop();
    p.at.y -= 100;
    vi.advanceTimersByTime(500);
    expect(p.scrollTop()).toBe(still);
  });
});
