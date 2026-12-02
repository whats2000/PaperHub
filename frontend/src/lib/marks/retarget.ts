/** Moving a mark whose translated words are gone onto words of the new
 * translation, in the paper (board item tr-many). OVERLAY ONLY, like the
 * translation overlay it sits in.
 *
 * The paragraph's translation is opened (`open`: the one on screen, or one
 * opened for that paragraph alone) and a bar above its words says what was
 * marked. A dashed box pre-selects the closest sentence, or two clauses
 * next to each other (`suggest.ts`), with the mark drawn there in its style
 * as a preview — a suggestion only; 上一句 / 下一句 step through the others,
 * and words selected in the translation are taken instead. Only 標在這裡
 * changes anything (`onCommit`, with the words, their place and context, as
 * a mark made there would have them). 取消 or Esc change nothing and close
 * a translation that was opened for this (`close`). The bar opens and
 * closes with its height. */
import { prefersReducedMotion } from "@/lib/motion";
import { rangeAt, rangeSpan, type TextIndex } from "@/lib/marks/anchor";
import { bestSuggestion, suggestions, type Span } from "@/lib/marks/suggest";
import { translationIndex } from "@/lib/marks/translationMarks";
import { rangeRects } from "@/lib/rangeRects";
import type { Mark, TrNow } from "@/types/notes";

const STYLE_ID = "ph-rt-style";
const CONTEXT = 16;
const OPEN_MS = 200;
const BAR_GAP = 7;

export interface RetargetLabels {
  /** "What you marked (label · style):" */
  was: string;
  hintSuggest: string;
  hintOwn: string;
  prev: string;
  next: string;
  cancel: string;
  here: string;
  /** The bar's accessible name. */
  group: string;
  loading: string;
  unavailable: string;
}

export interface RetargetOptions {
  /** The original paragraph. */
  source: Element;
  mark: Mark;
  labels: RetargetLabels;
  /** The paragraph's translation in the mark's language, on screen; and
   * whether it was opened for this. Null: there is none to move it onto. */
  open: () => Promise<{ box: HTMLElement; opened: boolean } | null>;
  /** Closes a translation opened for this. */
  close: (box: HTMLElement) => void;
  /** Moves the mark onto those words; false: it didn't (said elsewhere). */
  onCommit: (now: TrNow) => Promise<boolean>;
  onEnd: (how: "commit" | "cancel") => void;
}

export interface RetargetHandle {
  /** Ends it without a change (Cancel). */
  cancel: () => void;
  /** The words chosen now (a suggestion, or selected). */
  words: () => string;
}

const STYLE = `
.ph-rt { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows ${OPEN_MS}ms ease-out, opacity ${OPEN_MS}ms ease-out; }
.ph-rt[data-state="open"] { grid-template-rows: 1fr; opacity: 1; }
.ph-rt > div { min-height: 0; overflow: hidden; }
.ph-rt-bar {
  margin: 2px 0 8px; border: 1px solid #d4d4d4; border-radius: 8px; background: #fff; padding: 8px 10px;
  display: flex; flex-direction: column; gap: 6px; color: #525252; font: 12.5px/1.5 system-ui, -apple-system, "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", sans-serif;
}
.ph-rt-bar b { color: #171717; font-weight: 600; }
.ph-rt-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ph-rt-row .ph-rt-sp { flex: 1; }
.ph-rt-bar button {
  display: inline-flex; align-items: center; gap: 4px; border: 1px solid #e5e5e5; border-radius: 6px; padding: 2px 8px;
  font: inherit; font-size: 12px; background: #fff; color: #171717; cursor: pointer; transition: background-color 150ms ease-out;
}
.ph-rt-bar button:hover { background: #f5f5f5; }
.ph-rt-bar button.ph-rt-ok { background: #171717; border-color: #171717; color: #fff; }
.ph-rt-bar button.ph-rt-ok:hover { background: #404040; }
.ph-rt-bar button:focus-visible { outline: 2px solid #8f8f8f; outline-offset: 1px; }
.ph-rt-pick { cursor: text; }
.ph-rt-layer { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: -1; pointer-events: none; content-visibility: visible; contain-intrinsic-size: none; }
.ph-rt-sug { position: absolute; box-sizing: border-box; border: 1.5px dashed var(--rt-c); border-radius: 3px; transition: opacity 150ms ease-out; }
.ph-rt-pre { position: absolute; opacity: .75; }
@media (prefers-reduced-motion: reduce) { .ph-rt, .ph-rt-sug, .ph-rt-bar button { transition: none; } }
`;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The mark's colour as the reader draws it (the marks layer holds it). */
function markColor(doc: Document, color: string | null): string {
  const layer = doc.querySelector<HTMLElement>(".ph-mk-layer");
  const v = color ? layer?.style.getPropertyValue(`--mk-${color}`) : "";
  return v || layer?.style.getPropertyValue("--mk-neutral") || "#7b7b7b";
}

export function startRetarget(doc: Document, o: RetargetOptions): RetargetHandle {
  if (!doc.getElementById(STYLE_ID)) {
    const style = el(doc, "style");
    style.id = STYLE_ID;
    style.textContent = STYLE;
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  let ended = false;
  let box: HTMLElement | null = null;
  let opened = false;
  let wrap: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  let all: Span[] = [];
  let at = 0;
  let chosen: Span | null = null;
  let own = false;
  let hint: HTMLElement | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const color = markColor(doc, o.mark.color);
  const index = (): TextIndex | null => (box ? translationIndex(box) : null);

  /** The chosen words drawn in the mark's style, in a dashed box. */
  const draw = () => {
    if (!layer || !box) return;
    layer.replaceChildren();
    const idx = index();
    const range = idx && chosen ? rangeAt(idx, chosen.start, chosen.end) : null;
    if (!range) return;
    const origin = layer.getBoundingClientRect();
    const lines = Array.from(rangeRects(range)).filter((r) => r.width > 0 && r.height > 0);
    const style = o.mark.style ?? "highlight";
    if (style === "bar" && lines.length) {
      const left = Math.min(...lines.map((r) => r.left));
      const top = Math.min(...lines.map((r) => r.top));
      const bottom = Math.max(...lines.map((r) => r.bottom));
      const b = el(doc, "div", "ph-rt-pre");
      Object.assign(b.style, {
        left: `${left - origin.left - BAR_GAP - 3}px`,
        top: `${top - origin.top}px`,
        width: "3px",
        height: `${bottom - top}px`,
        background: color,
        borderRadius: "1.5px",
      });
      layer.appendChild(b);
    }
    for (const r of lines) {
      const left = r.left - origin.left;
      const top = r.top - origin.top;
      if (style !== "bar") {
        const p = el(doc, "div", "ph-rt-pre");
        Object.assign(p.style, { left: `${left}px`, top: `${top}px`, width: `${r.width}px`, height: `${r.height}px` });
        if (style === "highlight") p.style.background = `color-mix(in srgb, ${color} 26%, transparent)`;
        else if (style === "underline") p.style.borderBottom = `2px solid ${color}`;
        else p.style.borderBottom = `2px dotted ${color}`;
        p.style.boxSizing = "border-box";
        layer.appendChild(p);
      }
      const s = el(doc, "div", "ph-rt-sug");
      s.style.setProperty("--rt-c", color);
      Object.assign(s.style, { left: `${left - 3}px`, top: `${top - 1}px`, width: `${r.width + 6}px`, height: `${r.height + 2}px` });
      layer.appendChild(s);
    }
  };

  const setHint = () => {
    if (hint) hint.textContent = own ? o.labels.hintOwn : o.labels.hintSuggest;
  };

  const step = (d: number) => {
    if (!all.length) return;
    at = Math.max(0, Math.min(all.length - 1, at + d));
    chosen = all[at]!;
    own = false;
    setHint();
    draw();
  };

  const end = (how: "commit" | "cancel", back = true) => {
    if (ended) return;
    ended = true;
    doc.removeEventListener("mouseup", onUp, true);
    doc.removeEventListener("keydown", onKey, true);
    doc.defaultView?.removeEventListener("resize", draw);
    doc.defaultView?.removeEventListener("scroll", draw);
    timers.forEach(clearTimeout);
    box?.classList.remove("ph-rt-pick");
    layer?.remove();
    const w = wrap;
    if (w) {
      w.setAttribute("data-state", "closed");
      if (prefersReducedMotion()) w.remove();
      else setTimeout(() => w.remove(), OPEN_MS + 20);
    }
    if (how === "cancel" && opened && box) o.close(box);
    if (back) o.onEnd(how);
  };

  const commit = async () => {
    const idx = index();
    if (!idx || !chosen || ended) return;
    const { start, end: stop } = chosen;
    const now: TrNow = {
      quote: idx.text.slice(start, stop),
      tr_start: start,
      tr_end: stop,
      tr_prefix: idx.text.slice(Math.max(0, start - CONTEXT), start),
      tr_suffix: idx.text.slice(stop, stop + CONTEXT),
    };
    if (await o.onCommit(now)) end("commit");
  };

  /** Words selected in the translation (not in the bar) are taken. */
  function onUp() {
    if (ended || !box) return;
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const inner = box.querySelector(".ph-tr-inner") ?? box;
    const inBar = (n: Node) => !!wrap?.contains(n);
    if (!inner.contains(range.startContainer) || !inner.contains(range.endContainer)) return;
    if (inBar(range.startContainer) || inBar(range.endContainer)) return;
    const idx = index();
    if (!idx) return;
    let [s, e] = rangeSpan(idx, range);
    while (s < e && /\s/.test(idx.text[s]!)) s++;
    while (e > s && /\s/.test(idx.text[e - 1]!)) e--;
    sel.removeAllRanges();
    if (e <= s) return;
    chosen = { start: s, end: e };
    own = true;
    setHint();
    draw();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || ended) return;
    e.preventDefault();
    e.stopPropagation();
    end("cancel");
  }

  doc.addEventListener("mouseup", onUp, true);
  doc.addEventListener("keydown", onKey, true);

  void o.open().then((got) => {
    if (ended) return;
    if (!got) {
      end("cancel");
      return;
    }
    box = got.box;
    opened = got.opened;
    const idx = index();
    all = idx ? suggestions(idx.text) : [];
    const quote = o.mark.pieces.filter((p) => !p.erased && !p.removed).map((p) => p.quote).join("");
    at = all.length ? bestSuggestion(quote, idx!.text, all) : 0;
    chosen = all[at] ?? null;

    // The bar, above the translation's words (in its box, so the reader
    // still finds the translation right under its paragraph).
    wrap = el(doc, "div", "ph-rt");
    wrap.setAttribute("data-ph-overlay", "");
    const holder = el(doc, "div");
    const bar = el(doc, "div", "ph-rt-bar");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", o.labels.group);
    const was = el(doc, "div", undefined, `${o.labels.was} `);
    was.appendChild(el(doc, "b", undefined, quote));
    hint = el(doc, "div");
    const row = el(doc, "div", "ph-rt-row");
    const btn = (label: string, cls: string, fn: () => void) => {
      const b = el(doc, "button", cls, label);
      b.type = "button";
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      });
      return b;
    };
    const ok = btn(o.labels.here, "ph-rt-ok", () => void commit());
    row.append(
      btn(o.labels.prev, "ph-rt-prev", () => step(-1)),
      btn(o.labels.next, "ph-rt-next", () => step(1)),
      el(doc, "span", "ph-rt-sp"),
      btn(o.labels.cancel, "ph-rt-cancel", () => end("cancel")),
      ok,
    );
    bar.append(was, hint, row);
    holder.appendChild(bar);
    wrap.appendChild(holder);
    const inner = box.querySelector(".ph-tr-inner") ?? box;
    inner.insertBefore(wrap, inner.firstChild);
    setHint();
    box.classList.add("ph-rt-pick");

    layer = el(doc, "div", "ph-rt-layer");
    layer.setAttribute("data-ph-overlay", "");
    layer.setAttribute("aria-hidden", "true");
    (doc.body ?? doc.documentElement).appendChild(layer);

    const reduced = prefersReducedMotion();
    if (reduced) wrap.setAttribute("data-state", "open");
    else {
      void wrap.offsetHeight;
      requestAnimationFrame(() => {
        if (!ended) wrap?.setAttribute("data-state", "open");
      });
    }
    draw();
    doc.defaultView?.addEventListener("resize", draw);
    doc.defaultView?.addEventListener("scroll", draw, { passive: true });
    // Once open: drawn where it settled, scrolled into view, 標在這裡 focused.
    timers.push(
      setTimeout(
        () => {
          if (ended) return;
          draw();
          const target = box;
          if (target && typeof target.scrollIntoView === "function") {
            const r = target.getBoundingClientRect();
            const h = doc.defaultView?.innerHeight ?? 0;
            if (r.top < 0 || r.bottom > h) target.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
          }
          ok.focus({ preventScroll: true });
        },
        reduced ? 0 : OPEN_MS + 20,
      ),
    );
  });

  return {
    cancel: () => end("cancel", false),
    words: () => {
      const idx = index();
      return idx && chosen ? idx.text.slice(chosen.start, chosen.end) : "";
    },
  };
}
