import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/lib/i18n";

import { NoteEditorContext, type MarkProps } from "./markProps";
import { revealQuoteHit } from "./quoteReveal";
import { PaperQuoteView } from "./RefViews";

const LH = 21;
/** How many lines the quote wraps to at the current width (the tests'
 * stand-in for layout, which jsdom has none of). */
let lines = 20;
/** The pane's width at the quote. */
let width = 400;
/** Height of a folded box: 3 head lines, the bar, 2 tail lines. */
const FOLDED_H = 5 * LH + 24;

let observers: ResizeObserverCallback[] = [];
let extraRect: (el: HTMLElement) => DOMRect | null = () => null;

beforeEach(() => {
  lines = 20;
  width = 400;
  observers = [];
  /** Extra per-test geometry, consulted first. */
  extraRect = () => null;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const extra = extraRect(this);
    if (extra) return extra;
    if (this.matches("[data-quote-fold]")) return new DOMRect(0, 0, width, 100);
    if (this.matches("[data-quote-text]")) return new DOMRect(0, 0, 400, lines * LH);
    if (this.matches("[data-quote-box]")) {
      const folded = !!this.querySelector("[data-quote-gap]");
      return new DOMRect(0, 0, 400, folded ? FOLDED_H : lines * LH);
    }
    return new DOMRect();
  });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      observers.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const LONG = Array.from({ length: 12 }, (_, i) => `Sentence ${i} about empathy and care.`).join(" ") + " middleword " + "tail end.";

function props(over: Partial<MarkProps> = {}): MarkProps {
  return {
    markId: "mk_1",
    color: "pink",
    kind: "text",
    style: "",
    quote: LONG,
    pieces: "[]",
    source: "{}",
    lang: "",
    orig: "",
    sourceRef: "",
    translationChanged: false,
    anchorLost: false,
    piecesLost: 0,
    paperId: 0,
    ...over,
  };
}

function view(over: Partial<MarkProps> = {}, inCard = false) {
  const card = inCard ? { markId: "mk_x", onJump: () => undefined } : undefined;
  return render(
    <NoteEditorContext.Provider value={{ noteId: 1, paperContentId: 3, paperTitle: "Empathy", ...(card ? { card } : {}) }}>
      <PaperQuoteView id="b1" props={props(over)} />
    </NoteEditorContext.Provider>,
  );
}

const gap = () => screen.queryByRole("button", { name: /more lines/ });
const collapse = () => screen.queryByRole("button", { name: "Collapse quote" });

function reduceMotion(on: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: on && q.includes("reduce"),
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) satisfies MediaQueryList,
  );
}

describe("a long quote shows only its head and tail (H5b.1 long quote)", () => {
  it("folds only a quote taller than 8 lines", () => {
    lines = 8;
    const { unmount } = view();
    expect(gap()).toBeNull();
    expect(document.querySelector("[data-quote-tail]")).toBeNull();
    unmount();
    lines = 9;
    view();
    expect(gap()).not.toBeNull();
  });

  it("in the note card (narrower): folds above 5 lines, keeping 2 head lines and 1 tail line", () => {
    lines = 5;
    const { unmount } = view({}, true);
    expect(gap()).toBeNull();
    unmount();
    lines = 6;
    view({}, true);
    expect((document.querySelector("[data-quote-head]") as HTMLElement).style.maxHeight).toBe("2lh");
    expect((document.querySelector("[data-quote-tail]") as HTMLElement).style.height).toBe("1lh");
    // 6 lines - 2 head - 1 tail.
    expect(gap()!.textContent).toBe("⋯ 3 more lines · Show all");
  });

  it("shows the first 3 lines fading out, a dashed bar with the hidden count, and the last 2 lines fading in", () => {
    view();
    const head = document.querySelector("[data-quote-head]")!;
    const tail = document.querySelector("[data-quote-tail]")!;
    expect((head as HTMLElement).style.maxHeight).toBe("3lh");
    expect(head.className).toContain("mask-image");
    expect((tail as HTMLElement).style.height).toBe("2lh");
    expect(tail.className).toContain("mask-image");
    // 20 lines - 3 head - 2 tail.
    expect(gap()!.textContent).toBe("⋯ 15 more lines · Show all");
    expect(gap()!.getAttribute("aria-expanded")).toBe("false");
    // The tail repeats the text for the eye only: a screen reader reads the
    // whole quote once, from the head.
    expect(tail.getAttribute("aria-hidden")).toBe("true");
    expect(head.textContent).toContain("middleword");
  });

  it("words the count plural-safely in every language", async () => {
    expect(i18n.t("notes:ref.foldGap", { count: 1 })).toBe("⋯ 1 more line · Show all");
    expect(i18n.t("notes:ref.foldGap", { count: 4 })).toBe("⋯ 4 more lines · Show all");
    await i18n.changeLanguage("zh-TW");
    expect(i18n.t("notes:ref.foldGap", { count: 4 })).toBe("⋯ 中間還有 4 行 · 展開全文");
    expect(i18n.t("notes:ref.foldCollapse")).toBe("收合引用");
    await i18n.changeLanguage("en");
  });

  it("the bar expands the whole quote; Collapse quote under it folds it back, focus moving between them", () => {
    view();
    act(() => {
      fireEvent.click(gap()!);
    });
    expect(gap()).toBeNull();
    expect(document.querySelector("[data-quote-tail]")).toBeNull();
    expect(collapse()).not.toBeNull();
    expect(collapse()!.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(collapse());
    act(() => {
      fireEvent.click(collapse()!);
    });
    expect(collapse()).toBeNull();
    expect(document.activeElement).toBe(gap());
  });

  it("Enter or Space on the bar expands it, and never reaches the editor", () => {
    const outer = vi.fn();
    const { container } = view();
    container.addEventListener("keydown", outer);
    act(() => {
      fireEvent.keyDown(gap()!, { key: "Enter" });
    });
    expect(collapse()).not.toBeNull();
    expect(outer).not.toHaveBeenCalled();
    act(() => {
      fireEvent.keyDown(collapse()!, { key: " " });
    });
    expect(gap()).not.toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });

  it("animates the height over 200 ms ease-out, from the old height to the new", () => {
    reduceMotion(false);
    vi.useFakeTimers();
    view();
    act(() => {
      fireEvent.click(gap()!);
    });
    const box = document.querySelector<HTMLElement>("[data-quote-box]")!;
    expect(box.style.transition).toBe("height 200ms ease-out");
    expect(box.style.height).toBe(`${lines * LH}px`);
    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(box.style.height).toBe("");
    expect(box.style.transition).toBe("");
  });

  it("switches at once under reduced motion", () => {
    reduceMotion(true);
    view();
    act(() => {
      fireEvent.click(gap()!);
    });
    const box = document.querySelector<HTMLElement>("[data-quote-box]")!;
    expect(box.style.transition).toBe("");
    expect(box.style.height).toBe("");
  });

  it("scrolls the bar back into view on collapse when it has left the view", () => {
    reduceMotion(true);
    view();
    act(() => {
      fireEvent.click(gap()!);
    });
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    // The bar's place is above the top of the window.
    extraRect = (el) => (el.matches("[data-quote-gap]") ? new DOMRect(0, -300, 400, 24) : null);
    act(() => {
      fireEvent.click(collapse()!);
    });
    expect(spy).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
  });

  it("the expanded state lasts for this reading only: shown again, it is folded", () => {
    const { unmount } = view();
    act(() => {
      fireEvent.click(gap()!);
    });
    expect(collapse()).not.toBeNull();
    unmount();
    view();
    expect(gap()).not.toBeNull();
  });

  it("recounts the hidden lines when the pane's width changes", () => {
    view();
    expect(gap()!.textContent).toContain("15");
    lines = 30;
    width = 300;
    act(() => {
      for (const cb of observers) cb([], {} as ResizeObserver);
    });
    expect(gap()!.textContent).toContain("25");
    lines = 6;
    width = 700;
    act(() => {
      for (const cb of observers) cb([], {} as ResizeObserver);
    });
    expect(gap()).toBeNull();
  });

  it("folds a translation mark's quote too, its original staying behind Show original", () => {
    view({ lang: "zh-TW", orig: "The original words." });
    expect(gap()).not.toBeNull();
    expect(screen.getByRole("button", { name: /Show original/ })).toBeTruthy();
  });
});

describe("find in the note reaches the folded middle", () => {
  it("a hit in the hidden middle expands the quote", () => {
    view();
    const block = screen.getByTestId("paper-ref-b1");
    act(() => {
      revealQuoteHit(block, "middleword", 0);
    });
    expect(collapse()).not.toBeNull();
  });

  it("a hit in the first lines leaves it folded", () => {
    view();
    const block = screen.getByTestId("paper-ref-b1");
    // Each match sits on the head's first line.
    vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 2, 60, 18));
    act(() => {
        revealQuoteHit(block, "Sentence 0", 0);
    });
    expect(collapse()).toBeNull();
    expect(gap()).not.toBeNull();
  });

  it("a hit on the faded third line expands it", () => {
    view();
    const block = screen.getByTestId("paper-ref-b1");
    vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 2 * LH + 2, 60, 18));
    act(() => {
        revealQuoteHit(block, "Sentence 3", 0);
    });
    expect(collapse()).not.toBeNull();
  });
});
