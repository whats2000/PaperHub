/** Putting a mark made on a PDF's own words back from its quote block, its
 * reference lost (board item ref-lost): the same confirm strip, guess and
 * two handles as on a translation (`retarget.ts`), over the page's text
 * layer. The words its block keeps are chosen when they are on the page,
 * else the closest run of clauses, else nothing and the strip asks for a
 * drag. Only 確認 changes anything (`onCommit`, with the chosen range);
 * 取消 or Esc change nothing. */
import { buildTextIndexIn, rangeAt, type TextIndex } from "@/lib/marks/anchor";
import { guessFor } from "@/lib/marks/findLostQuote";
import { TEXT_LAYER } from "@/lib/marks/pdfGeometry";
import { markedQuote } from "@/lib/marks/retarget";
import { attachPicker, buildStrip, ensurePickStyle, OPEN_MS, type Picker, type PickerLabels, type StripLabels } from "@/lib/marks/wordPicker";
import { keepInView, type KeepInView } from "@/lib/keepInView";
import { prefersReducedMotion } from "@/lib/motion";
import { verticalScroller } from "@/lib/scrollWithin";
import type { MoveResult } from "@/store/marks";
import type { Mark } from "@/types/notes";

/** The knobs on a PDF page: the page stays white paper in either theme,
 * so they keep the light reader's blue with a white ring. */
const PAPER_HANDLE = { color: "#2f6be0", ring: "#ffffff" };

export interface PdfPutBackOptions {
  /** The page holding (or closest to) its words, its text layer drawn. */
  page: HTMLElement;
  mark: Mark;
  color: string;
  labels: { strip: StripLabels; picker: PickerLabels };
  /** 確認: the chosen words as a range of the page's text layer. */
  /** `gone`: the mark or its block changed elsewhere: it ends as if
   * cancelled. */
  onCommit: (range: Range) => Promise<MoveResult>;
  onEnd: (how: "commit" | "cancel") => void;
  /** Its words were lost: the strip compares (`wordsLost`). */
  compare: boolean;
  /** A mark just clicked (board item tr-replace): faint knobs only, no
   * strip, nothing scrolled, Esc left to the page, until a knob is dragged
   * (`onWake`); hidden while the user types (`setHidden`), back near
   * either end. As `retarget.ts`. */
  quiet?: { onWake: () => void; hidden?: boolean };
}

export interface PdfPutBackHandle {
  cancel: () => void;
  setHidden: (hidden: boolean) => void;
  /** The words chosen now. */
  words: () => string;
}

function layerIn(page: HTMLElement, z: number, cls: string): HTMLElement {
  const el = page.ownerDocument.createElement("div");
  el.className = cls;
  el.setAttribute("data-ph-overlay", "");
  el.style.zIndex = String(z);
  page.appendChild(el);
  return el;
}

export function startPdfPutBack(o: PdfPutBackOptions): PdfPutBackHandle {
  const doc = o.page.ownerDocument;
  const text = o.page.querySelector<HTMLElement>(TEXT_LAYER);
  let ended = false;
  let busy = false;
  let picker: Picker | null = null;
  let keep: KeepInView | null = null;
  const idx: TextIndex | null = text ? buildTextIndexIn(text) : null;
  ensurePickStyle(doc);
  // The strip floats above the words on the page; the preview sits under
  // the text layer, the handles over it.
  const holder = layerIn(o.page, 5, "ph-rt-pdf");
  holder.style.position = "absolute";
  holder.style.left = "12px";
  holder.style.right = "12px";
  const strip = buildStrip(doc, {
    labels: o.labels.strip,
    quote: markedQuote(o.mark),
    compare: o.compare,
    color: o.color,
    app: true,
    onCancel: () => end("cancel"),
    onConfirm: () => void commit(),
  });
  holder.appendChild(strip.el);
  const under = layerIn(o.page, 1, "ph-rt-layer");
  const handles = layerIn(o.page, 4, "ph-rt-layer");

  let quiet = !!o.quiet;
  let hidden = o.quiet?.hidden === true;
  const end = (how: "commit" | "cancel", back = true) => {
    if (ended) return;
    ended = true;
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("pointermove", onNear, true);
    keep?.stop();
    picker?.destroy();
    strip.close();
    setTimeout(
      () => {
        holder.remove();
        under.remove();
        handles.remove();
      },
      prefersReducedMotion() ? 0 : OPEN_MS + 40,
    );
    if (back) o.onEnd(how);
  };

  const commit = async () => {
    const chosen = picker?.get();
    const range = idx && chosen ? rangeAt(idx, chosen.start, chosen.end) : null;
    if (!range || ended || busy) return;
    busy = true;
    strip.setReady(false);
    const got = await o.onCommit(range);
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
    strip.setReady(true);
  };

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || ended) return;
    const el = e.target;
    if (el instanceof HTMLElement && !holder.contains(el) && (el.isContentEditable || el.closest("input, textarea, select"))) return;
    e.preventDefault();
    e.stopPropagation();
    end("cancel");
  }
  if (!quiet) doc.addEventListener("keydown", onKey, true);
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
  /** A knob was dragged: the edit starts where the user is. */
  const wake = () => {
    if (!quiet || ended) return;
    quiet = false;
    hidden = false;
    picker?.setHidden(false);
    picker?.wake();
    doc.removeEventListener("pointermove", onNear, true);
    doc.addEventListener("keydown", onKey, true);
    placeStrip();
    strip.open();
    const s = picker?.get();
    if (s && idx) strip.setNow(idx.text.slice(s.start, s.end));
    strip.setNone(false);
    strip.setReady(!!s);
    o.quiet?.onWake();
  };

  /** The strip just above the first line of the words (the page's top
   * with none chosen). */
  const placeStrip = () => {
    const span = picker?.get();
    const r = idx && span ? rangeAt(idx, span.start, span.end)?.getClientRects()[0] : undefined;
    const top = r ? r.top - o.page.getBoundingClientRect().top : 8;
    holder.style.top = `${Math.max(0, top)}px`;
    holder.style.transform = r ? "translateY(calc(-100% - 6px))" : "";
  };

  if (!text || !idx) {
    end("cancel");
    return { cancel: () => undefined, setHidden: () => undefined, words: () => "" };
  }
  let none = false;
  picker = attachPicker({
    doc,
    text: () => text,
    index: () => idx,
    layer: handles,
    under,
    ignore: (n) => holder.contains(n),
    style: o.mark.style ?? "highlight",
    markId: o.mark.id,
    color: o.color,
    handle: PAPER_HANDLE,
    labels: o.labels.picker,
    onEnter: () => void commit(),
    quiet,
    onGrab: wake,
    onChange: (s) => {
      strip.setNow(idx.text.slice(s.start, s.end));
      if (!none) return;
      none = false;
      strip.setNone(false);
      strip.setReady(true);
      strip.ok.focus({ preventScroll: true });
    },
  });
  const guess = guessFor(o.mark, idx.text);
  none = guess === null;
  if (quiet && none) {
    end("cancel", false);
    return { cancel: () => undefined, setHidden: () => undefined, words: () => "" };
  }
  picker.set(guess);
  if (hidden) picker.setHidden(true);
  strip.setNone(none);
  strip.setReady(!none);
  placeStrip();
  if (!quiet) strip.open();
  const reduced = prefersReducedMotion();
  // From here until the user scrolls, the strip and the start of the
  // guessed words stay in view while pages above them still settle
  // (lib/keepInView).
  const scroller = quiet ? null : verticalScroller(o.page);
  if (scroller) {
    keep = keepInView({
      scroller,
      reduced,
      target: () => {
        const s = strip.el.getBoundingClientRect();
        const first = handles.querySelector('.ph-rt-hd[data-end="start"][data-on]')?.getBoundingClientRect();
        return first ? { top: Math.min(s.top, first.top), bottom: Math.max(s.bottom, first.bottom) } : s;
      },
    });
  }
  setTimeout(
    () => {
      if (ended) return;
      picker?.redraw();
      placeStrip();
      if (!none && !quiet) strip.ok.focus({ preventScroll: true });
    },
    reduced ? 0 : OPEN_MS + 20,
  );

  return {
    cancel: () => end("cancel", false),
    setHidden: (h) => {
      if (!quiet) return;
      hidden = h;
      picker?.setHidden(h);
    },
    words: () => {
      const s = picker?.get();
      return s ? idx.text.slice(s.start, s.end) : "";
    },
  };
}
