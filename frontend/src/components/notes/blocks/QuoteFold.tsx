/** A long quote in a note shows only its head and tail (H5b.1 long quote).
 *
 * A quote taller than 8 lines at the pane's width shows its first 3 lines
 * (the last one fading out) and its last 2 (the first one fading in), with a
 * dashed bar between them: "⋯ N more lines · Show all". The bar, clicked or
 * pressed with Enter / Space, expands the whole quote; "Collapse quote" under
 * it folds it back. The height changes over 200 ms ease-out (at once under
 * reduced motion); on collapse a bar scrolled out of view is brought back.
 *
 * Display only: the block's quote is untouched, so save, export, copy, the
 * `[[` preview and the agent all read the whole quote. The expanded state
 * lives in this view: reopening the note shows it folded again (as Gmail's
 * quoted text does). A find hit in the hidden middle expands it
 * (`revealQuoteHit`, called by the find bar). */
import { ChevronUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { prefersReducedMotion } from "@/lib/motion";

import {
  QUOTE_FOLD,
  type QuoteFoldPlace,
  QUOTE_REVEAL_EVENT,
  type QuoteRevealDetail,
} from "./quoteReveal";

const MOTION_MS = 200;

function lineHeightOf(el: Element): number {
  const cs = getComputedStyle(el);
  return parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.5;
}

/** The lines the quote takes at its current width (0: not laid out). */
function countLines(text: HTMLElement): number {
  return Math.round(text.getBoundingClientRect().height / lineHeightOf(text));
}

/** The line (from 0) the `nth` occurrence of `query` sits on in `text`, or
 * null when it cannot be told (not found as drawn, e.g. across rendered
 * math, or no layout). */
function hitLine(text: HTMLElement, query: string, nth: number): number | null {
  const q = query.toLowerCase();
  if (!q) return null;
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const all = nodes.map((n) => n.data).join("").toLowerCase();
  let at = -1;
  for (let i = 0, from = 0; i <= nth; i++, from = at + q.length) {
    at = all.indexOf(q, from);
    if (at < 0) return null;
  }
  // The text node and offset holding the hit's first character.
  let offset = at;
  for (const node of nodes) {
    if (offset < node.data.length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, Math.min(node.data.length, offset + q.length));
      const r = range.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      const top = text.getBoundingClientRect().top;
      return Math.floor((r.top + r.height / 2 - top) / lineHeightOf(text));
    }
    offset -= node.data.length;
  }
  return null;
}

export function QuoteFold({
  html,
  className,
  place = "pane",
}: {
  html: string;
  className?: string;
  /** Where it shows: the note card folds sooner and keeps less. */
  place?: QuoteFoldPlace;
}) {
  const { max, head, tail } = QUOTE_FOLD[place];
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLQuoteElement>(null);
  const [lines, setLines] = useState(0);
  const [open, setOpen] = useState(false);
  const foldable = lines > max;
  const folded = foldable && !open;
  // A toggle's starting height and where focus goes after it.
  const pending = useRef<{ from: number; focus: "gap" | "collapse" | null } | null>(null);
  const settle = useRef<number | null>(null);

  const measure = useCallback(() => {
    if (text.current) setLines(countLines(text.current));
  }, []);

  // The line count at this width, again whenever the width changes (the
  // pane resized), and when the quote changes.
  useLayoutEffect(measure, [measure, html]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let width = el.getBoundingClientRect().width;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      if (w === width) return;
      width = w;
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const toggle = useCallback((next: boolean, focus: "gap" | "collapse" | null) => {
    if (!box.current) return;
    pending.current = { from: box.current.getBoundingClientRect().height, focus };
    setOpen(next);
  }, []);

  // The height moves from where it was to where it is now.
  useLayoutEffect(() => {
    const p = pending.current;
    const el = box.current;
    if (!p || !el) return;
    pending.current = null;
    if (settle.current !== null) window.clearTimeout(settle.current);
    el.style.transition = "";
    el.style.height = "";
    const to = el.getBoundingClientRect().height;
    if (!prefersReducedMotion() && to !== p.from) {
      el.style.height = `${p.from}px`;
      void el.offsetHeight;
      el.style.transition = `height ${MOTION_MS}ms ease-out`;
      el.style.height = `${to}px`;
      settle.current = window.setTimeout(() => {
        settle.current = null;
        el.style.transition = "";
        el.style.height = "";
      }, MOTION_MS + 20);
    }
    const r = root.current;
    if (p.focus && r) {
      const target = r.querySelector<HTMLElement>(p.focus === "gap" ? "[data-quote-gap]" : "[data-quote-collapse]");
      target?.focus({ preventScroll: true });
      // Folded back: the bar is where the reader's eye should land.
      if (p.focus === "gap" && target) {
        const g = target.getBoundingClientRect();
        if (g.top < 0 || g.bottom > window.innerHeight) {
          target.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
        }
      }
    }
  }, [open]);

  useEffect(
    () => () => {
      if (settle.current !== null) window.clearTimeout(settle.current);
    },
    [],
  );

  // The bar and the collapse button are the editor's no-go: their keys and
  // presses never reach ProseMirror (which listens above this node).
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const control = (e: Event) => (e.target as Element | null)?.closest?.("[data-quote-gap],[data-quote-collapse]");
    const onKey = (e: KeyboardEvent) => {
      const c = control(e);
      if (!c || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      e.stopPropagation();
      const expand = c.hasAttribute("data-quote-gap");
      toggle(expand, expand ? "collapse" : "gap");
    };
    const onDown = (e: MouseEvent) => {
      if (control(e)) e.stopPropagation();
    };
    el.addEventListener("keydown", onKey);
    el.addEventListener("mousedown", onDown);
    return () => {
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("mousedown", onDown);
    };
  }, [toggle]);

  // Find's current match: a hit not plainly shown (in the hidden middle or
  // on a fading line) expands the quote.
  const live = useRef({ folded, lines, head, tail });
  useEffect(() => {
    live.current = { folded, lines, head, tail };
  });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onReveal = (e: Event) => {
      const { folded: isFolded, lines: n, head: h, tail: tl } = live.current;
      if (!isFolded || !text.current) return;
      const { query, nth } = (e as CustomEvent<QuoteRevealDetail>).detail;
      const line = hitLine(text.current, query, nth);
      const shown = line !== null && (line < h - 1 || line >= n - tl + 1);
      if (!shown) toggle(true, null);
    };
    el.addEventListener(QUOTE_REVEAL_EVENT, onReveal);
    return () => el.removeEventListener(QUOTE_REVEAL_EVENT, onReveal);
  }, [toggle]);

  // Shown but hidden behind another pane tab (inert): this reading is over.
  useEffect(() => {
    if (!open) return;
    const mo = new MutationObserver(() => {
      if (root.current?.closest("[inert]")) setOpen(false);
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
    return () => mo.disconnect();
  }, [open]);

  const quote = (
    <blockquote
      ref={text}
      data-quote-text
      className="m-0 whitespace-pre-line [&_.katex-display]:my-1"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );

  return (
    <div ref={root} data-quote-fold data-state={folded ? "folded" : foldable ? "open" : undefined} className={className}>
      <div ref={box} data-quote-box className="overflow-hidden">
        {folded ? (
          <>
            <div
              data-quote-head
              className="overflow-hidden [mask-image:linear-gradient(to_bottom,#000_calc(100%-1lh),transparent)]"
              style={{ maxHeight: `${head}lh` }}
            >
              {quote}
            </div>
            <button
              type="button"
              data-quote-gap
              aria-expanded="false"
              className="group/gap my-px flex w-full cursor-pointer items-center gap-2 py-0.5 text-left font-sans text-xs leading-[1.4] text-muted-foreground outline-none before:shrink-0 before:basis-3.5 before:border-t before:border-dashed before:border-foreground/20 before:content-[''] after:flex-1 after:border-t after:border-dashed after:border-foreground/20 after:content-['']"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                toggle(true, "collapse");
              }}
            >
              <span className="inline-flex items-center rounded-full bg-muted px-2 py-px whitespace-nowrap transition-colors duration-150 group-hover/gap:bg-accent group-hover/gap:text-foreground group-focus-visible/gap:bg-accent group-focus-visible/gap:text-foreground group-focus-visible/gap:ring-2 group-focus-visible/gap:ring-ring motion-reduce:transition-none">
                {t("notes:ref.foldGap", {
                  defaultValue: "⋯ {{count}} more lines · Show all",
                  count: lines - head - tail,
                })}
              </span>
            </button>
            <div
              data-quote-tail
              aria-hidden="true"
              className="flex flex-col justify-end overflow-hidden [mask-image:linear-gradient(to_top,#000_calc(100%-0.8lh),transparent)]"
              style={{ height: `${tail}lh` }}
            >
              <div
                className="m-0 whitespace-pre-line [&_.katex-display]:my-1"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            </div>
          </>
        ) : (
          quote
        )}
        {/* Inside the box: its height moves with the quote's. */}
        {foldable && open && (
          <button
            type="button"
            data-quote-collapse
            aria-expanded="true"
            className="mt-0.5 inline-flex items-center gap-1 rounded-md py-px pr-1.5 pl-0.5 font-sans text-xs leading-[1.4] text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggle(false, "gap");
            }}
          >
            <ChevronUp className="size-3.5" aria-hidden />
            {t("notes:ref.foldCollapse", "Collapse quote")}
          </button>
        )}
      </div>
    </div>
  );
}
