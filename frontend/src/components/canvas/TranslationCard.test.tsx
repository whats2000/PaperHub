import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TranslationCard, type CardScroll } from "@/components/canvas/TranslationCard";
import type { CardPlacement } from "@/lib/cardPlacement";
import type { Mark } from "@/types/notes";

const PLACEMENT: CardPlacement = {
  side: "left",
  top: 100,
  left: 100,
  width: 400,
  maxHeight: 300,
  arrowY: 20,
  arrowX: 0,
  activeFragment: 0,
  scrollFraction: 0.5,
};

const noop = () => undefined;

function Card({
  placement,
  scroll,
  marks,
  html = "<p>long translation</p>",
}: {
  placement: CardPlacement;
  scroll: CardScroll;
  marks?: Mark[];
  html?: string;
}) {
  return (
    <TranslationCard
      open
      contentKey="p:1"
      language="繁體中文"
      status="ok"
      html={html}
      pinned
      placement={placement}
      scroll={scroll}
      marks={marks}
      onTogglePin={noop}
      onClose={noop}
      onRetry={noop}
      onMouseEnter={noop}
      onMouseLeave={noop}
    />
  );
}

/** jsdom has no layout: a 1000px-tall content in a 200px viewport, real scrollTop. */
const scrollTops = new WeakMap<Element, number>();
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: Element, v: number) {
      scrollTops.set(this, v);
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
});

const content = () =>
  screen.getByRole("dialog").querySelector<HTMLElement>("[data-card-content]")!;
const at = (fraction: number): CardScroll => ({ fraction, activeFragment: 0, perFragment: true });

describe("TranslationCard scroll sync", () => {
  it("scrolls the content to the reader's progress", () => {
    render(<Card placement={PLACEMENT} scroll={at(0.5)} />);
    expect(content().scrollTop).toBe(400); // half of the 800px range
  });

  it("a same-fraction re-placement doesn't reset a manual scroll", () => {
    const { rerender } = render(<Card placement={PLACEMENT} scroll={at(0.5)} />);
    // The user scrolls the card by hand.
    fireEvent.wheel(content());
    content().scrollTop = 120;
    // The reader scrolls a hair / resizes: new placement objects, same progress.
    rerender(<Card placement={{ ...PLACEMENT, top: 101 }} scroll={at(0.505)} />);
    rerender(<Card placement={{ ...PLACEMENT, top: 102 }} scroll={at(0.51)} />);
    expect(content().scrollTop).toBe(120);
    // Real reading progress (> 2 %) resumes the sync.
    rerender(<Card placement={{ ...PLACEMENT, top: 103 }} scroll={at(0.6)} />);
    expect(content().scrollTop).toBe(480);
  });

  it("doesn't re-apply an unchanged sync over a manual scroll even without a wheel", () => {
    const { rerender } = render(<Card placement={PLACEMENT} scroll={at(0.5)} />);
    content().scrollTop = 50; // e.g. a scrollbar drag
    rerender(<Card placement={{ ...PLACEMENT, top: 104 }} scroll={at(0.5)} />);
    expect(content().scrollTop).toBe(50);
  });
});

describe("a restyled mark on the card's words", () => {
  it("keeps its old drawing, leaving, under the new one in the same place", async () => {
    Range.prototype.getClientRects = () => [new DOMRect(20, 30, 80, 18)] as unknown as DOMRectList;
    const mark = {
      id: "mk_1", paper_content_id: 3, block_id: "b", kind: "text", style: "highlight", color: "green", view: "pdf",
      pieces: [{ quote: "translation" }], lang: "zh-TW", source_ref: "p:1", section_key: null, status: "ok",
      created_at: "", deleted_at: null,
    } as Mark;
    const { rerender } = render(<Card placement={PLACEMENT} scroll={at(0)} marks={[mark]} />);
    const drawings = () => Array.from(document.querySelectorAll<HTMLElement>('[data-card-mark="mk_1"]'));
    const [first] = drawings();
    expect(drawings()).toHaveLength(1);
    const place = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width, el.style.height];
    rerender(<Card placement={PLACEMENT} scroll={at(0)} marks={[{ ...mark, style: "underline", color: "pink" }]} />);
    const old = drawings().filter((el) => el.dataset.leaving !== undefined);
    const now = drawings().filter((el) => el.dataset.leaving === undefined);
    expect(old).toHaveLength(1);
    expect(old[0]).toBe(first);
    expect(old[0]!.className).toContain("opacity-0");
    expect(old[0]!.style.background).toContain("--hl-green");
    expect(now).toHaveLength(1);
    expect(now[0]!.style.borderBottom).toContain("--hl-pink");
    expect(place(now[0]!)).toEqual(place(old[0]!));
    for (const el of [...old, ...now]) expect(el.className).toContain("duration-150");
    await waitFor(() => expect(drawings()).toEqual(now));
  });
});

describe("a mark over a formula on the card", () => {
  it("draws no box over the formula's hidden copy", () => {
    Range.prototype.getClientRects = function (this: Range) {
      const copy = [new DOMRect(40, 60, 15, 17)];
      const only = this.startContainer.childNodes[this.startOffset];
      const hidden = only instanceof Element && only.matches(".katex-mathml");
      return (hidden ? copy : [new DOMRect(20, 30, 80, 18), ...copy]) as unknown as DOMRectList;
    };
    const mark = {
      id: "mk_f", paper_content_id: 3, block_id: "b", kind: "text", style: "highlight", color: "green", view: "pdf",
      pieces: [{ quote: "a $d$ word" }], lang: "zh-TW", source_ref: "p:1", section_key: null, status: "ok",
      created_at: "", deleted_at: null,
    } as Mark;
    const html =
      '<p>a <span class="katex"><span class="katex-mathml"><math><semantics><mi>d</mi>' +
      '<annotation encoding="application/x-tex">d</annotation></semantics></math></span>' +
      '<span class="katex-html">d</span></span> word</p>';
    render(<Card placement={PLACEMENT} scroll={at(0)} marks={[mark]} html={html} />);
    const boxes = Array.from(document.querySelectorAll<HTMLElement>('[data-card-mark="mk_f"]'));
    expect(boxes.map((el) => [el.style.top, el.style.width])).toEqual([["30px", "80px"]]);
  });
});

describe("TranslationCard arrow side", () => {
  const arrow = () => screen.getByRole("dialog").querySelector<HTMLElement>("span[aria-hidden=\"true\"]")!;

  it("points down from its bottom edge, and grows from there, when it sits above the paragraph", () => {
    render(<Card placement={{ ...PLACEMENT, side: "above", arrowY: 0, arrowX: 30 }} scroll={at(0)} />);
    expect(screen.getByRole("dialog")).toHaveAttribute("data-side", "above");
    expect(screen.getByRole("dialog").className).toContain("origin-bottom-left");
    expect(arrow().className).toContain("-bottom-[6px]");
    expect(arrow().style.left).toBe("30px");
  });

  it("points up from its top edge under the paragraph", () => {
    render(<Card placement={{ ...PLACEMENT, side: "below", arrowY: 0, arrowX: 30 }} scroll={at(0)} />);
    expect(screen.getByRole("dialog").className).toContain("origin-top-left");
    expect(arrow().className).toContain("-top-[6px]");
  });
});

describe("TranslationCard surface", () => {
  // The card floats over the chat column and the page; the shared popover
  // surface is near-identical to both in dark mode, so it uses its own grey.
  it("uses the grey card surface, not the shared popover one, for the card and its arrow", () => {
    render(<Card placement={PLACEMENT} scroll={at(0)} />);
    const card = screen.getByRole("dialog");
    const arrow = card.querySelector<HTMLElement>("span[aria-hidden=\"true\"]")!;
    for (const el of [card, arrow]) {
      expect(el.className).toContain("bg-secondary");
      expect(el.className).not.toContain("bg-popover");
      expect(el.className).toContain("border-foreground/15");
    }
  });

  it("gives its buttons a hover shade that differs from the grey surface", () => {
    render(<Card placement={PLACEMENT} scroll={at(0)} />);
    for (const name of [/pin translation/i, /close translation/i]) {
      const btn = screen.getByRole("button", { name });
      expect(btn.className).toContain("hover:bg-foreground/10");
      expect(btn.className).not.toContain("hover:bg-muted");
    }
  });
});
