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
import { keepInView } from "@/lib/keepInView";
import { prefersReducedMotion } from "@/lib/motion";
import { buildTextIndexIn, rangeAt, type TextIndex } from "@/lib/marks/anchor";
import { guessFor, markedQuote } from "@/lib/marks/findLostQuote";
import { closestSpan, type Span } from "@/lib/marks/suggest";
import { translationIndex } from "@/lib/marks/translationMarks";
import { attachPicker, buildStrip, ensurePickStyle, KNOB, OPEN_MS, type Picker, type PickerLabels, type StripLabels } from "@/lib/marks/wordPicker";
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
  /** Where its words go in the text (else `guessFor`): the caller found
   * them already (the paper's own words, by their stored place). */
  guess?: (text: string) => Span | null;
  /** Its words were lost: the strip shows the closest place beside the
   * words marked then (`wordsLost`). */
  compare: boolean;
  /** A mark just clicked (board item tr-replace): only faint knobs at its
   * ends, nothing scrolled, no strip, Esc left to the page; dragging a
   * knob wakes it (`onWake`), then it goes on as any edit. Hidden while the
   * user types in the note card (`setHidden`), shown again when the
   * pointer comes near either end. */
  quiet?: { onWake: () => void; hidden?: boolean };
}

export interface RetargetHandle {
  /** Ends it without a change. */
  cancel: () => void;
  /** Quiet: the knobs step aside (the user types in the note card). */
  setHidden: (hidden: boolean) => void;
  /** The words chosen now. */
  words: () => string;
}

/** What the user marked (`findLostQuote.ts`). */
export { markedQuote };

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
    compare: o.compare,
    color: o.color,
    onCancel: () => end("cancel"),
    onConfirm: () => void commit(),
  });
  ensurePickStyle(doc);
  const handles = layerIn(doc, 3);
  const under = layerIn(doc, -1);

  let quiet = !!o.quiet;
  let hidden = o.quiet?.hidden === true;
  /** Woken from quiet knobs: the strip floats just above the words (below
   * them when there is no room), over the lines above, so nothing under
   * the pointer moves while a knob is dragged. */
  let float: HTMLElement | null = null;
  const placeFloat = () => {
    if (!float) return;
    const s = picker?.get();
    const idx = index();
    const range = idx && s ? rangeAt(idx, s.start, s.end) : null;
    const rects = range ? Array.from(range.getClientRects()) : [];
    const host = inner()?.getBoundingClientRect();
    const win = doc.defaultView;
    if (!rects.length || !host) return;
    const sx = win?.scrollX ?? 0;
    const sy = win?.scrollY ?? 0;
    const first = rects[0]!;
    const last = rects[rects.length - 1]!;
    const h = float.offsetHeight || 90;
    const above = first.top - KNOB - 2 - h >= 0;
    float.style.left = `${host.left + sx}px`;
    float.style.width = `${host.width}px`;
    float.style.top = `${(above ? first.top - KNOB - 2 : last.bottom + KNOB + 2) + sy}px`;
    float.style.transform = above ? "translateY(-100%)" : "";
  };
  const redraw = () => {
    picker?.redraw();
    placeFloat();
  };
  const end = (how: "commit" | "cancel", back = true) => {
    if (ended) return;
    ended = true;
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("pointermove", onNear, true);
    if (app) app.removeEventListener("keydown", onAppKey);
    doc.defaultView?.removeEventListener("resize", redraw);
    ro?.disconnect();
    timers.forEach(clearTimeout);
    keep?.stop();
    picker?.destroy();
    strip.close();
    const gone = float;
    if (gone) setTimeout(() => gone.remove(), prefersReducedMotion() ? 0 : OPEN_MS + 40);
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
  if (!quiet) doc.addEventListener("keydown", onKey, true);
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
  if (app && !quiet) app.addEventListener("keydown", onAppKey);

  /** Quiet, hidden while the user types: the pointer near either end shows
   * the knobs again. */
  const NEAR = 16;
  function onNear(e: PointerEvent) {
    if (!hidden || !picker) return;
    for (const h of picker.handles) {
      const r = h.getBoundingClientRect();
      if (e.clientX >= r.left - NEAR && e.clientX <= r.right + NEAR && e.clientY >= r.top - NEAR && e.clientY <= r.bottom + NEAR) {
        hidden = false;
        picker.setHidden(false);
        return;
      }
    }
  }
  if (quiet) doc.addEventListener("pointermove", onNear, true);

  /** The strip in place (above the paragraph, or at the top of its
   * translation), opening. */
  const showStrip = (floating = false) => {
    const at = inner();
    if (!at) return;
    if (floating) {
      float = doc.createElement("div");
      float.setAttribute("data-ph-overlay", "");
      float.style.cssText = "position:absolute;z-index:5;pointer-events:auto;";
      float.appendChild(strip.el);
      (doc.body ?? doc.documentElement).appendChild(float);
      strip.open();
      placeFloat();
      // It grows: kept above the words while it does.
      for (const ms of [16, 60, 120, 200, OPEN_MS + 30]) timers.push(setTimeout(placeFloat, ms));
      return;
    }
    if (o.onPaper) at.parentNode?.insertBefore(strip.el, at);
    else at.insertBefore(strip.el, at.firstChild);
    strip.open();
  };
  /** A knob was dragged: the edit starts where the user is (nothing scrolled). */
  const wake = () => {
    if (!quiet || ended) return;
    quiet = false;
    hidden = false;
    picker?.setHidden(false);
    picker?.wake();
    doc.removeEventListener("pointermove", onNear, true);
    doc.addEventListener("keydown", onKey, true);
    if (app) app.addEventListener("keydown", onAppKey);
    showStrip(true);
    const s = picker?.get();
    if (s) strip.setNow((index()?.text ?? "").slice(s.start, s.end));
    strip.setNone(false);
    strip.setReady(!!s);
    o.quiet?.onWake();
  };

  // From the jump until the user scrolls, what is being confirmed stays in
  // view while the page above it is still loading (translations, images,
  // placeholders resolving): its paragraph first, then the strip and the
  // start of the guessed words (lib/keepInView).
  const keep = quiet ? null : keepInView({
    scroller: doc.scrollingElement ?? doc.documentElement,
    reduced: prefersReducedMotion(),
    target: () => {
      if (!box || !strip.el.isConnected) return o.source.isConnected ? o.source.getBoundingClientRect() : null;
      const s = strip.el.getBoundingClientRect();
      const first = handles.querySelector('.ph-rt-hd[data-end="start"][data-on]')?.getBoundingClientRect();
      return first ? { top: Math.min(s.top, first.top), bottom: Math.max(s.bottom, first.bottom) } : s;
    },
  });

  void o.open().then((got) => {
    if (ended) return;
    if (!got) {
      end("cancel");
      return;
    }
    box = got;
    // Above the paragraph (the paper's own words), or at the top of its
    // translation; quiet, once a knob is dragged.
    if (!quiet) showStrip();
    const text = index()?.text ?? "";
    picker = attachPicker({
      doc,
      text: inner,
      index,
      layer: handles,
      under,
      ignore: (n) => strip.el.contains(n),
      style: o.mark.style ?? "highlight",
      markId: o.mark.id,
      color: o.color,
      handle: o.handle,
      labels: o.labels.picker,
      onEnter: () => void commit(),
      quiet,
      onGrab: wake,
      onChange: (s) => {
        placeFloat();
        strip.setNow((index()?.text ?? "").slice(s.start, s.end));
        // Nothing was close: the words the user dragged.
        if (!none) return;
        none = false;
        strip.setNone(false);
        strip.setReady(true);
        strip.ok.focus({ preventScroll: true });
      },
    });
    const guess = o.guess ? o.guess(text) : guessFor(o.mark, text);
    let none = guess === null;
    // Quiet with nothing to hold: no knobs to show.
    if (quiet && none) {
      end("cancel");
      return;
    }
    picker.set(guess);
    if (hidden) picker.setHidden(true);
    strip.setNone(none);
    strip.setReady(!none);
    doc.defaultView?.addEventListener("resize", redraw);
    const RO = (doc.defaultView as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver ?? globalThis.ResizeObserver;
    if (RO) {
      ro = new RO(redraw);
      ro.observe(box);
    }
    // Once open: drawn where it settled (kept in view by `keep`), 確認
    // focused.
    timers.push(
      setTimeout(
        () => {
          if (ended || !box) return;
          redraw();
          // Quiet: the focus stays where the user is (the note card).
          if (!none && !quiet) strip.ok.focus({ preventScroll: true });
        },
        prefersReducedMotion() ? 0 : OPEN_MS + 20,
      ),
    );
    // The paper settles under the opening strip: follow it.
    for (const ms of [60, 120, 250, 400]) timers.push(setTimeout(redraw, ms));
  });

  return {
    cancel: () => end("cancel", false),
    setHidden: (h) => {
      if (!quiet) return;
      hidden = h;
      picker?.setHidden(h);
    },
    words: () => {
      const idx = index();
      const s = picker?.get();
      return idx && s ? idx.text.slice(s.start, s.end) : "";
    },
  };
}
