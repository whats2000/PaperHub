/** Putting a mark whose translated words are gone onto words of the new
 * translation, in the HTML reader (board item tr-many). OVERLAY ONLY, like
 * the translation overlay it sits in.
 *
 * The paragraph's translation is the paper's own, under it (`open` waits
 * for it: the jump turned translation on, as any jump to a translation
 * mark does). The confirm strip
 * (`buildStrip`) opens above its words, and the words it marked — else the
 * run of clauses closest to them (`guessSpan`), or, moving it again, the
 * words it is on now — are drawn in the mark's style with a handle at each
 * end (`attachPicker`). With nothing close, nothing is drawn: the strip
 * asks for a drag across the words, and 確認 waits for it. Only 確認 changes anything (`onCommit`, with the words,
 * their place and context, as a mark made there would have them). If the
 * paragraph was translated again meanwhile (`stale`), nothing is saved: the
 * newest text is shown (`refresh`), the words closest to the ones chosen
 * are chosen, and the strip says so in a yellow line. 取消 or Esc change
 * nothing. Whichever way it ends, the translation stays on. */
import { prefersReducedMotion } from "@/lib/motion";
import { buildTextIndexIn, type TextIndex } from "@/lib/marks/anchor";
import { guessSpan } from "@/lib/marks/findLostQuote";
import { closestSpan, type Span } from "@/lib/marks/suggest";
import { translationIndex } from "@/lib/marks/translationMarks";
import { attachPicker, buildStrip, ensurePickStyle, OPEN_MS, type Picker, type PickerLabels, type StripLabels } from "@/lib/marks/wordPicker";
import type { MoveResult } from "@/store/marks";
import type { Mark, TrNow } from "@/types/notes";

const CONTEXT = 16;
const INNER = ".ph-tr-inner";

export interface RetargetOptions {
  /** The original paragraph. */
  source: Element;
  mark: Mark;
  /** The mark's colour, as the paper draws it. */
  color: string;
  handle: { color: string; ring: string };
  labels: { strip: StripLabels; picker: PickerLabels };
  /** The paragraph's translation in the mark's language, on screen once it
   * has loaded. Null: there is none to put it on. */
  open: () => Promise<HTMLElement | null>;
  /** Shows the paragraph's newest translation in `box`; false: none. */
  refresh: (box: HTMLElement) => Promise<boolean>;
  /** `gone`: the mark or its block changed elsewhere (looked at again
   * quietly): the move ends as if cancelled. */
  onCommit: (now: TrNow) => Promise<MoveResult>;
  onEnd: (how: "commit" | "cancel") => void;
  /** On the paper's own words (a mark made there whose reference was
   * lost): `open` gives the paragraph itself, the strip goes above it, and
   * the words are its own text (`now` then holds their place in it). */
  onPaper?: boolean;
}

export interface RetargetHandle {
  /** Ends it without a change. */
  cancel: () => void;
  /** The words chosen now. */
  words: () => string;
}

/** The words a mark is on now, where they still are in `text`. */
function nowSpan(m: Mark, text: string): Span | null {
  const now = m.pieces.find((p) => !p.erased && !p.removed && !p.lost && p.tr_now)?.tr_now;
  if (!now) return null;
  if (text.slice(now.tr_start, now.tr_end) === now.quote) return { start: now.tr_start, end: now.tr_end };
  const at = text.indexOf(now.quote);
  return at >= 0 ? { start: at, end: at + now.quote.length } : null;
}

/** What the user marked: every live piece's words (put back on other
 * words before: the words its block keeps). */
export const markedQuote = (m: Mark) =>
  m.pieces.find((p) => !p.erased && !p.removed && typeof p.marked === "string")?.marked ??
  m.pieces
    .filter((p) => !p.erased && !p.removed)
    .map((p) => p.quote)
    .join("");

function layerIn(doc: Document, z: number): HTMLElement {
  const layer = doc.createElement("div");
  layer.className = "ph-rt-layer";
  layer.setAttribute("data-ph-overlay", "");
  layer.style.zIndex = String(z);
  (doc.body ?? doc.documentElement).appendChild(layer);
  return layer;
}

export function startRetarget(doc: Document, o: RetargetOptions): RetargetHandle {
  let ended = false;
  let box: HTMLElement | null = null;
  let picker: Picker | null = null;
  let busy = false;
  let ro: ResizeObserver | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  // The paper's own paragraph keeps its text: indexed once.
  let own: TextIndex | null = null;
  const index = (): TextIndex | null => {
    if (!box) return null;
    if (!o.onPaper) return translationIndex(box);
    own ??= buildTextIndexIn(box);
    return own;
  };
  const inner = () => (box ? (o.onPaper ? box : (box.querySelector<HTMLElement>(INNER) ?? box)) : null);
  const strip = buildStrip(doc, {
    labels: o.labels.strip,
    quote: markedQuote(o.mark),
    color: o.color,
    onCancel: () => end("cancel"),
    onConfirm: () => void commit(),
  });
  ensurePickStyle(doc);
  const handles = layerIn(doc, 3);
  const under = layerIn(doc, -1);

  const redraw = () => picker?.redraw();
  const end = (how: "commit" | "cancel", back = true) => {
    if (ended) return;
    ended = true;
    doc.removeEventListener("keydown", onKey, true);
    if (app) app.removeEventListener("keydown", onAppKey);
    doc.defaultView?.removeEventListener("resize", redraw);
    ro?.disconnect();
    timers.forEach(clearTimeout);
    picker?.destroy();
    strip.close();
    setTimeout(() => {
      handles.remove();
      under.remove();
    }, prefersReducedMotion() ? 0 : OPEN_MS + 40);
    if (back) o.onEnd(how);
  };

  const commit = async () => {
    const idx = index();
    const chosen = picker?.get();
    if (!idx || !chosen || ended || busy) return;
    const { start, end: stop } = chosen;
    const words = idx.text.slice(start, stop);
    busy = true;
    strip.setReady(false);
    const got = await o.onCommit({
      quote: words,
      tr_start: start,
      tr_end: stop,
      tr_prefix: idx.text.slice(Math.max(0, start - CONTEXT), start),
      tr_suffix: idx.text.slice(stop, stop + CONTEXT),
    });
    busy = false;
    if (ended) return;
    if (got === "moved") {
      end("commit");
      return;
    }
    if (got === "gone") {
      end("cancel");
      return;
    }
    if (got === "stale" && box && !o.onPaper && (await o.refresh(box)) && !ended) {
      // The newest text: the strip back above it, the words closest to the
      // ones chosen.
      const at = inner();
      if (at && strip.el.parentNode !== at) at.insertBefore(strip.el, at.firstChild);
      const text = index()?.text ?? "";
      picker?.set(closestSpan(words, text));
      strip.setStale(true);
    }
    strip.setReady(true);
    strip.ok.focus({ preventScroll: true });
  };

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || ended) return;
    e.preventDefault();
    e.stopPropagation();
    end("cancel");
  }
  doc.addEventListener("keydown", onKey, true);
  // Focus still in the app (on the button it started from, while nothing
  // is chosen yet): Esc there ends it too, unless something there took it
  // or it is typing.
  const app = typeof document !== "undefined" && document !== doc ? document : null;
  function onAppKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || ended) return;
    const el = e.target;
    if (el instanceof HTMLElement && (el.isContentEditable || el.closest("input, textarea, select, [contenteditable]"))) return;
    e.preventDefault();
    end("cancel");
  }
  if (app) app.addEventListener("keydown", onAppKey);

  void o.open().then((got) => {
    if (ended) return;
    if (!got) {
      end("cancel");
      return;
    }
    box = got;
    const at = inner()!;
    // Above the paragraph (the paper's own words), or at the top of its
    // translation.
    if (o.onPaper) at.parentNode?.insertBefore(strip.el, at);
    else at.insertBefore(strip.el, at.firstChild);
    strip.open();
    const text = index()?.text ?? "";
    picker = attachPicker({
      doc,
      text: inner,
      index,
      layer: handles,
      under,
      ignore: (n) => strip.el.contains(n),
      style: o.mark.style ?? "highlight",
      color: o.color,
      handle: o.handle,
      labels: o.labels.picker,
      onEnter: () => void commit(),
      onChange: () => {
        // Nothing was close: the words the user dragged.
        if (!none) return;
        none = false;
        strip.setNone(false);
        strip.setReady(true);
        strip.ok.focus({ preventScroll: true });
      },
    });
    const guess = nowSpan(o.mark, text) ?? guessSpan(markedQuote(o.mark), text);
    let none = guess === null;
    picker.set(guess);
    strip.setNone(none);
    strip.setReady(!none);
    doc.defaultView?.addEventListener("resize", redraw);
    const RO = (doc.defaultView as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver ?? globalThis.ResizeObserver;
    if (RO) {
      ro = new RO(redraw);
      ro.observe(box);
    }
    // Once open: drawn where it settled, scrolled into view, 確認 focused.
    const reduced = prefersReducedMotion();
    timers.push(
      setTimeout(
        () => {
          if (ended || !box) return;
          redraw();
          const r = box.getBoundingClientRect();
          const h = doc.defaultView?.innerHeight ?? 0;
          // On the paper's own words the strip sits above the paragraph:
          // it is what must show first.
          const top = o.onPaper ? Math.min(strip.el.getBoundingClientRect().top, r.top) : r.top;
          const first: HTMLElement = o.onPaper ? strip.el : box;
          if ((top < 0 || r.bottom > h) && typeof first.scrollIntoView === "function") {
            first.scrollIntoView({ block: o.onPaper ? "start" : "nearest", behavior: reduced ? "auto" : "smooth" });
          }
          if (!none) strip.ok.focus({ preventScroll: true });
        },
        reduced ? 0 : OPEN_MS + 20,
      ),
    );
    // The paper settles under the opening strip: follow it.
    for (const ms of [60, 120, 250, 400]) timers.push(setTimeout(redraw, ms));
  });

  return {
    cancel: () => end("cancel", false),
    words: () => {
      const idx = index();
      const s = picker?.get();
      return idx && s ? idx.text.slice(s.start, s.end) : "";
    },
  };
}
