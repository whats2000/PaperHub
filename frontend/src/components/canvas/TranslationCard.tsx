import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { kindAndStyle, textMarkCss } from "@/lib/marks/palette";
import { createPortal } from "react-dom";
import { Info, Loader2, Pin, PinOff, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import "katex/dist/katex.min.css";

import { useLeaving } from "@/components/canvas/useLeaving";
import { CardMoveBar, type MoveLabels } from "@/components/canvas/CardMoveBar";
import { rangeAt, rangeSpan } from "@/lib/marks/anchor";
import { bestSuggestion, suggestions, type Span } from "@/lib/marks/suggest";
import { usePresence } from "@/hooks/usePresence";
import { contentScrollTop, type CardPlacement } from "@/lib/cardPlacement";
import { cardIndex, findInTranslation, nowPiece } from "@/lib/marks/translationMarks";
import { prefersReducedMotion } from "@/lib/motion";
import { rangeRects } from "@/lib/rangeRects";
import { cn } from "@/lib/utils";
import { registerMarkAnchors } from "@/store/markNav";
import type { Mark, MarkStyle, TrNow } from "@/types/notes";

/** A mark whose words are gone, being moved onto words of this paragraph's
 * new translation (board item tr-many). */
export interface CardMove {
  markId: string;
  /** The words marked. */
  quote: string;
  color: Mark["color"];
  labels: MoveLabels;
  onCommit: (now: TrNow) => Promise<boolean>;
  onCancel: () => void;
}

/** Words of the translation the move chose, one box per line. */
interface MoveBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CONTEXT = 16;

export type TranslationCardStatus = "loading" | "ok" | "unavailable";

/** Where the content should be scrolled for the reader's progress. */
export interface CardScroll {
  /** 0–1 progress through the active fragment (or the whole paragraph). */
  fraction: number;
  activeFragment: number;
  /** The `⟦BR⟧` dividers line up with the fragments: scroll within spans. */
  perFragment: boolean;
}

/** One line of a mark drawn in the card, in the content's coordinates. */
interface CardMarkBox {
  id: string;
  mark: string;
  style: MarkStyle | null;
  color: Mark["color"];
  left: number;
  top: number;
  width: number;
  height: number;
}

const NO_BOXES: CardMarkBox[] = [];

/** Progress change that resumes the sync after the user scrolled the card. */
const RESUME_SYNC_DELTA = 0.02;

interface Props {
  /** The paper whose translation it shows: its marks drawn here are a
   * place the note card can point at. */
  paperId?: number;
  open: boolean;
  /** Identifies the paragraph shown, so switching paragraphs cross-fades. */
  contentKey: string | null;
  language: string;
  status: TranslationCardStatus;
  /** Rendered translation (from `mathToKatexHtml`) when status is `ok`. */
  html: string | null;
  /** The translation holds formulas machine-transcribed from the PDF: say so,
   *  so a reader checks them against the page instead of trusting them. */
  mathNote?: boolean;
  pinned: boolean;
  /** Last placement; kept while closed so the exit plays where the card was. */
  placement: CardPlacement | null;
  /** Scroll sync target; `null` leaves the content where it is. */
  scroll?: CardScroll | null;
  /** Glide to the new position (a change of paragraph / fragment / side). */
  glide?: boolean;
  /** The card element, measured by the layer for placement. */
  cardRef?: RefObject<HTMLDivElement | null>;
  /** The card resized (content arrived, viewport changed): re-place it. */
  onResize?: () => void;
  onTogglePin: () => void;
  onClose: () => void;
  onRetry: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  /** Marks made on this paragraph's translation in this language: drawn
   * over their words (those whose words are gone are not). */
  marks?: readonly Mark[];
  /** A mark to ring for a moment (asked to be shown). */
  flashId?: string | null;
  /** The marks drawn in the card now (the rest show as a 文 marker). */
  onMarksShown?: (ids: ReadonlySet<string>) => void;
  /** Text selected in the card (by pointer or keyboard). */
  onSelectText?: (range: Range, keyboard: boolean, content: HTMLElement) => void;
  /** A mark being moved onto words of this translation: a selection picks
   * them (no new mark), with the bar above the words. */
  move?: CardMove | null;
}

/**
 * The PDF paragraph translation card: a Popover-surface panel portalled to the
 * body, beside the reading area (or under the paragraph when the gutter is
 * narrow) with an arrow pointing at the paragraph. Enter/leave fade + zoom
 * from the arrow side (`usePresence`). A long translation scrolls inside the
 * card in step with the reader's progress through the paragraph.
 */
export function TranslationCard({
  paperId,
  open,
  contentKey,
  language,
  status,
  html,
  mathNote = false,
  pinned,
  placement,
  scroll = null,
  glide = false,
  cardRef,
  onResize,
  onTogglePin,
  onClose,
  onRetry,
  onMouseEnter,
  onMouseLeave,
  marks,
  flashId = null,
  onMarksShown,
  onSelectText,
  move = null,
}: Props) {
  const { t } = useTranslation("canvas");
  const { mounted, state } = usePresence(open && placement !== null);
  const contentRef = useRef<HTMLDivElement>(null);
  const side = placement?.side;
  // Under or over the paragraph (inside the reader): the arrow is horizontal.
  const inReader = side === "below" || side === "above";

  // Follow the reader: scroll the content to the active fragment's span, at
  // the share of that fragment already scrolled past the viewport top. Only
  // when the target really changed (not on every re-placement), and paused
  // after the user scrolls the card until reading progress moves on.
  const lastSync = useRef<string | null>(null);
  const paused = useRef<{ key: string | null; fragment: number; fraction: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !scroll) return;
    const sig = [
      contentKey,
      scroll.activeFragment,
      Math.round(scroll.fraction * 100),
      html,
    ].join("|");
    if (sig === lastSync.current) return;
    const p = paused.current;
    if (p) {
      const same = p.key === contentKey && p.fragment === scroll.activeFragment;
      if (same && Math.abs(scroll.fraction - p.fraction) <= RESUME_SYNC_DELTA) return;
      paused.current = null;
    }
    const range = content.scrollHeight - content.clientHeight;
    if (range <= 0) return;
    lastSync.current = sig;
    // `offsetTop` within the (positioned) content: unaffected by the card's
    // zoom transform or the current scroll position.
    const breaks = scroll.perFragment
      ? Array.from(content.querySelectorAll<HTMLElement>("[data-break]")).map((b) => b.offsetTop)
      : [];
    content.scrollTop = contentScrollTop({
      fraction: scroll.fraction,
      activeFragment: scroll.perFragment ? scroll.activeFragment : 0,
      breaks,
      range,
    });
  }, [scroll, html, contentKey]);
  const pauseSync = () => {
    if (scroll) {
      paused.current = {
        key: contentKey,
        fragment: scroll.activeFragment,
        fraction: scroll.fraction,
      };
    }
  };

  const onResizeRef = useRef(onResize);
  useLayoutEffect(() => {
    onResizeRef.current = onResize;
  }, [onResize]);
  useEffect(() => {
    const el = cardRef?.current;
    if (!mounted || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => onResizeRef.current?.());
    ro.observe(el);
    return () => ro.disconnect();
  }, [mounted, cardRef]);

  // Marks on the card's words: one box per line, behind the text.
  const textRef = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<CardMarkBox[]>(NO_BOXES);
  const onShownRef = useRef(onMarksShown);
  useLayoutEffect(() => {
    onShownRef.current = onMarksShown;
  }, [onMarksShown]);
  const width = placement?.width;
  useLayoutEffect(() => {
    const content = contentRef.current;
    const text = textRef.current;
    if (!mounted || !content || !text || !marks?.length || status !== "ok") {
      setBoxes(NO_BOXES);
      onShownRef.current?.(new Set());
      return;
    }
    const index = cardIndex(text);
    const at = content.getBoundingClientRect();
    const next: CardMarkBox[] = [];
    const shown = new Set<string>();
    for (const m of marks) {
      // Moved onto new words: those (a folded piece is not looked for).
      const live = m.pieces
        .filter((p) => !p.erased && !p.removed && !p.lost)
        .map(nowPiece)
        .filter((p) => p !== null);
      const ranges = live.map((p) => findInTranslation(index, p));
      // Every piece's words, or the 文 marker on the page instead.
      if (!live.length || ranges.some((r) => r === null)) continue;
      shown.add(m.id);
      ranges.forEach((r, ri) =>
        rangeRects(r!).forEach((rect, li) => {
          next.push({
            // Drawn another way: another drawing, cross-faded.
            id: `${m.id}:${ri}:${li}|${kindAndStyle(m).style ?? ""}|${m.color ?? ""}`,
            mark: m.id,
            style: kindAndStyle(m).style,
            color: m.color,
            left: rect.left - at.left,
            top: rect.top - at.top + content.scrollTop,
            width: rect.width,
            height: rect.height,
          });
        }),
      );
    }
    setBoxes(next);
    onShownRef.current?.(shown);
  }, [mounted, marks, html, status, width, contentKey]);
  useEffect(() => () => onShownRef.current?.(new Set()), []);
  const drawn = useLeaving(boxes);
  const drawnNow = new Set(boxes.map((b) => b.mark));
  const swapping = new Set(drawn.filter((b) => b.leaving && drawnNow.has(b.mark)).map((b) => b.mark));

  // The marks drawn here are where the note card points (the 文 marker on
  // the page is hidden while the card shows a mark): a mark source for it.
  const moved = useRef(new Set<() => void>());
  useEffect(() => {
    moved.current.forEach((f) => f());
  }, [boxes]);
  useEffect(() => {
    if (paperId === undefined || !mounted) return;
    return registerMarkAnchors(paperId, {
      kind: "pdf",
      viewport: () => contentRef.current?.getBoundingClientRect() ?? null,
      find: (markId) => {
        const content = contentRef.current;
        if (!content) return null;
        const els = content.querySelectorAll(`[data-card-mark="${CSS.escape(markId)}"]:not([data-leaving])`);
        return { rects: Array.from(els, (el) => el.getBoundingClientRect()), viewport: content.getBoundingClientRect() };
      },
      subscribe: (onMove) => {
        const content = contentRef.current;
        content?.addEventListener("scroll", onMove, { passive: true });
        const ro = content && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onMove) : null;
        if (content) ro?.observe(content);
        moved.current.add(onMove);
        return () => {
          content?.removeEventListener("scroll", onMove);
          ro?.disconnect();
          moved.current.delete(onMove);
        };
      },
    });
  }, [paperId, mounted]);

  // ---- moving a mark onto these words ------------------------------------
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [sug, setSug] = useState<{ all: Span[]; at: number } | null>(null);
  const [pick, setPick] = useState<Span | null>(null);
  const moveKey = move ? `${move.markId}|${contentKey ?? ""}|${html ?? ""}` : null;
  if (moveKey !== moveFor) {
    setMoveFor(moveKey);
    setSug(null);
    setPick(null);
  }
  const [moveBoxes, setMoveBoxes] = useState<MoveBox[]>([]);
  const chosen = pick ?? (sug ? (sug.all[sug.at] ?? null) : null);
  useLayoutEffect(() => {
    const content = contentRef.current;
    const text = textRef.current;
    if (!move || !content || !text || status !== "ok") {
      setMoveBoxes((b) => (b.length ? [] : b));
      return;
    }
    const index = cardIndex(text);
    if (!sug) {
      const all = suggestions(index.text);
      setSug({ all, at: all.length ? bestSuggestion(move.quote, index.text, all) : 0 });
      return;
    }
    const range = chosen ? rangeAt(index, chosen.start, chosen.end) : null;
    const at = content.getBoundingClientRect();
    setMoveBoxes(
      range
        ? Array.from(rangeRects(range))
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => ({ left: r.left - at.left, top: r.top - at.top + content.scrollTop, width: r.width, height: r.height }))
        : [],
    );
  }, [move, status, html, sug, chosen, width]);
  const stepMove = (d: number) => {
    if (!sug?.all.length) return;
    setPick(null);
    setSug({ ...sug, at: Math.max(0, Math.min(sug.all.length - 1, sug.at + d)) });
  };
  const commitMove = () => {
    const text = textRef.current;
    if (!move || !text || !chosen) return;
    const index = cardIndex(text);
    const { start, end } = chosen;
    void move.onCommit({
      quote: index.text.slice(start, end),
      tr_start: start,
      tr_end: end,
      tr_prefix: index.text.slice(Math.max(0, start - CONTEXT), start),
      tr_suffix: index.text.slice(end, end + CONTEXT),
    });
  };
  /** A selection in the card while moving: those words (not a new mark). */
  const pickSelection = (): boolean => {
    const text = textRef.current;
    const sel = window.getSelection();
    if (!move || !text || !sel || sel.isCollapsed || !sel.rangeCount) return !!move;
    const range = sel.getRangeAt(0);
    if (!text.contains(range.commonAncestorContainer)) return true;
    const index = cardIndex(text);
    let [s0, e0] = rangeSpan(index, range);
    while (s0 < e0 && /\s/.test(index.text[s0]!)) s0++;
    while (e0 > s0 && /\s/.test(index.text[e0 - 1]!)) e0--;
    sel.removeAllRanges();
    if (e0 > s0) setPick({ start: s0, end: e0 });
    return true;
  };

  // A selection in the card: after the browser has settled it.
  const readSelection = (keyboard: boolean) => {
    if (move) {
      setTimeout(pickSelection, 0);
      return;
    }
    if (!onSelectText) return;
    setTimeout(() => {
      const content = contentRef.current;
      const sel = window.getSelection();
      if (!content || !sel || sel.isCollapsed || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!content.contains(range.commonAncestorContainer)) return;
      onSelectText(range.cloneRange(), keyboard, textRef.current ?? content);
    }, 0);
  };

  if (!mounted || !placement) return null;
  const showMathNote = mathNote && status === "ok" && html !== null;

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={t("translationCard.label", "Translation")}
      data-state={state}
      data-side={placement.side}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        left: placement.left,
        top: placement.top,
        width: placement.width,
        maxHeight: placement.maxHeight,
        transition:
          glide && !prefersReducedMotion() ? "top 200ms ease-out, left 200ms ease-out" : undefined,
      }}
      className={cn(
        // Its own grey surface + stronger border: the shared popover surface is
        // near-identical to the chat column behind it in dark mode.
        "fixed z-50 flex max-w-[460px] flex-col rounded-md border border-foreground/15 bg-secondary px-3 pt-2.5 pb-2 text-secondary-foreground shadow-md outline-none dark:border-foreground/20",
        side === "below" ? "origin-top-left" : side === "above" ? "origin-bottom-left" : "origin-top-right",
        "duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
        "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
        "motion-reduce:animate-none",
      )}
    >
      <span
        aria-hidden="true"
        data-stacked={placement.stacked ? "true" : undefined}
        className={cn(
          "absolute size-2.5 rotate-45 border border-foreground/15 bg-secondary dark:border-foreground/20",
          // Stacked under the note card, which points at the paragraph.
          "transition-opacity duration-150 ease-out motion-reduce:transition-none",
          placement.stacked && "opacity-0",
          side === "below"
            ? "-top-[6px] border-r-0 border-b-0"
            : side === "above"
              ? "-bottom-[6px] border-t-0 border-l-0"
              : "-right-[6px] border-b-0 border-l-0",
        )}
        style={inReader ? { left: placement.arrowX } : { top: placement.arrowY }}
      />
      <div className="-mt-0.5 -mr-1 mb-1 flex shrink-0 items-center justify-between gap-2 text-xs text-foreground/65">
        <span className="truncate">{language}</span>
        <div className="flex items-center">
          <button
            type="button"
            onClick={onTogglePin}
            aria-pressed={pinned}
            aria-label={
              pinned
                ? t("translationCard.unpin", "Unpin translation")
                : t("translationCard.pin", "Pin translation")
            }
            className="inline-flex size-6 items-center justify-center rounded-md hover:bg-foreground/10 hover:text-foreground"
          >
            {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("translationCard.close", "Close translation")}
            className="inline-flex size-6 items-center justify-center rounded-md hover:bg-foreground/10 hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
      {move && (
        <CardMoveBar
          open={status === "ok"}
          labels={move.labels}
          quote={move.quote}
          own={pick !== null}
          canStep={(sug?.all.length ?? 0) > 1}
          onStep={stepMove}
          onCancel={move.onCancel}
          onCommit={commitMove}
        />
      )}
      <div
        key={contentKey ?? ""}
        ref={contentRef}
        data-card-content=""
        tabIndex={0}
        onWheel={pauseSync}
        onTouchMove={pauseSync}
        onKeyDown={pauseSync}
        onMouseUp={() => readSelection(false)}
        onKeyUp={(e) => {
          if (e.shiftKey || e.key === "Shift") readSelection(true);
        }}
        className="relative min-h-0 flex-1 animate-in rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring overflow-y-auto text-[13.5px] leading-[1.75] duration-150 fade-in-0 motion-reduce:animate-none"
      >
        {drawn.map((b) => {
          // A bar: beside the mark's lines, left of the leftmost.
          const barLeft = b.style === "bar" ? Math.min(...drawn.filter((o) => o.mark === b.mark && o.style === b.style).map((o) => o.left)) - 10 : 0;
          return (
          <div
            key={b.id}
            aria-hidden="true"
            data-card-mark={b.mark}
            data-leaving={b.leaving ? "" : undefined}
            className={cn(
              "pointer-events-none absolute rounded-[2px] transition-[opacity,box-shadow] ease-out animate-in fade-in-0 motion-reduce:animate-none motion-reduce:transition-none",
              swapping.has(b.mark) ? "duration-150" : "duration-200",
              b.leaving && "opacity-0",
            )}
            style={{
              left: b.style === "bar" ? Math.max(0, barLeft) : b.left,
              top: b.top,
              width: b.style === "bar" ? 3 : b.width,
              height: b.height,
              ...textMarkCss(b.style, b.color),
              boxShadow: flashId === b.mark ? "0 0 0 3px var(--ring)" : undefined,
            }}
          />
          );
        })}
        {move &&
          moveBoxes.map((b, i) => (
            <div
              key={`move:${i}`}
              aria-hidden="true"
              data-card-move=""
              className="pointer-events-none absolute box-border rounded-[3px] border-[1.5px] border-dashed"
              style={{
                left: b.left - 3,
                top: b.top - 1,
                width: b.width + 6,
                height: b.height + 2,
                borderColor: move.color ? `var(--hl-${move.color})` : "var(--muted-foreground)",
                background: move.color ? `color-mix(in srgb, var(--hl-${move.color}) 18%, transparent)` : undefined,
              }}
            />
          ))}
        {status === "ok" && html !== null ? (
          // Positioned, so the words paint over the marks behind them.
          <div ref={textRef} className="relative" dangerouslySetInnerHTML={{ __html: html }} />
        ) : status === "unavailable" ? (
          <div className="flex items-center justify-between gap-2 text-foreground/65">
            <span>{t("translation.unavailable", "Translation unavailable")}</span>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs hover:bg-foreground/10 hover:text-foreground"
            >
              <RotateCcw className="size-3" />
              {t("translationCard.retry", "Retry")}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-foreground/65">
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
            {t("translation.pending", "Translating…")}
          </div>
        )}
      </div>
      {/* Collapses/expands its height when moving between paragraphs with
          and without formulas, so the hint below glides instead of jumping. */}
      <div
        className={cn(
          "grid shrink-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
          showMathNote ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        aria-hidden={!showMathNote}
      >
        <div className="overflow-hidden">
          {/* Kept mounted so the collapse has content to animate away. */}
          <p
            data-math-note={showMathNote ? "" : undefined}
            className="mt-1.5 flex items-start gap-1 text-[11.5px] leading-snug text-foreground/65"
          >
            <Info className="mt-px size-3 shrink-0" aria-hidden="true" />
            {t(
              "translationCard.mathNote",
              "Formulas are machine-transcribed from the PDF and may contain errors. Check them against the page.",
            )}
          </p>
        </div>
      </div>
      <div className="mt-1.5 shrink-0 text-[11.5px] text-foreground/65">
        {pinned
          ? t("translationCard.hintPinned", "Pinned · Esc or ✕ to close")
          : t("translationCard.hintHover", "Click the paragraph to pin")}
      </div>
    </div>,
    document.body,
  );
}
