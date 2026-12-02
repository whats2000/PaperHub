/** Marks on a PDF page (Plan H5b.1): `PdfMarksPage`, one per react-pdf
 * `<Page>`, draws the page's marks on a layer that takes no pointer events
 * — clicks and hovers are hit-tested on the page, so the text under a mark
 * stays selectable — and holds the corner mark buttons of the page's
 * figures and equations and the Box tool's drag surface. The reader's side
 * (marks, blocks, popover, saving, Follow) is `usePdfMarks`. With the
 * highlighter on, a click on a mark erases the piece under it (a hovered
 * mark shows a dashed ring) and a click on a figure or equation marks it.
 *
 * A mark made on the translation card's text whose words the card is not
 * showing sits as a 文 marker in its colour at the paragraph's Marker block;
 * a click (hit-tested) or Enter on it turns translation on to show it (the
 * notes pane visible), else opens its note card. Once its words are gone it
 * has none (board item tr-many): its note block says so. A click that opens a mark
 * goes no further (the note card would take it for a click outside). */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { DraftBox } from "@/components/canvas/BoxTool";
import { ObjectMarkButton } from "@/components/canvas/ObjectMarkButton";
import { useBoxDrag } from "@/components/canvas/useBoxDrag";
import { useLeaving } from "@/components/canvas/useLeaving";
import { PdfMarksContext } from "@/components/canvas/usePdfMarks";
import { barBottoms, barRadius, barSegments, type BarSegment } from "@/lib/marks/barSpans";
import { colorHex, kindAndStyle } from "@/lib/marks/palette";
import { useMarksStore } from "@/store/marks";
import { EQUATION_TYPE, FIGURE_TYPES, findInPage, pageText, type Frac } from "@/lib/marks/pdfGeometry";
import { cn } from "@/lib/utils";
import { langShort } from "@/components/notes/blocks/markProps";
import { activateMarker } from "@/store/markNav";
import type { Mark, MarkColor, MarkColorInfo, MarkStyle, PaperPageBlock } from "@/types/notes";

const NO_MARKS: Mark[] = [];
const NO_BLOCKS: PaperPageBlock[] = [];
/** A press that travels this far is a drag (a selection), not a click. */
const CLICK_SLOP_PX = 4;
/** Slop around a mark's boxes for a click (page fractions). */
const HIT_SLOP = 0.004;
/** A mark with no colour and the hover / flash ring (the page is always white). */
const NEUTRAL = "#7b7b7b";
/** A bar sits this far left of the lines it covers (page fractions), this wide. */
const BAR_GAP = 0.008;
const BAR_WIDTH = 0.004;
const RING = "#8f8f8f";
/** The dashed "click to erase" ring with the highlighter on. */
const ERASE_RING = "#404040";

const pct = (v: number) => `${Math.round(v * 100000) / 1000}%`;

interface Drawn {
  /** The mark and its look: drawn another way it is another drawing, so
   * the old one fades out as the new one fades in. */
  id: string;
  mark: string;
  kind: Mark["kind"];
  style: MarkStyle | null;
  color: MarkColor | null;
  boxes: Frac[];
  /** The index in `mark.pieces` each box draws. */
  boxPiece: number[];
}

interface Placed {
  boxes: Frac[];
  boxPiece: number[];
}

/** How a mark's box is drawn on the (always white) page, in its style. */
function markStyle(d: Pick<Drawn, "style" | "color" | "boxes">, box: Frac, colors: readonly MarkColorInfo[]): CSSProperties {
  const c = colorHex(colors, d.color, false) ?? NEUTRAL;
  const base: CSSProperties = { left: pct(box[0]), top: pct(box[1]), width: pct(box[2] - box[0]), height: pct(box[3] - box[1]) };
  switch (d.style) {
    case "highlight":
      return { ...base, background: `color-mix(in srgb, ${c} 22%, transparent)` };
    case "underline":
      return { ...base, borderBottom: `2px solid ${c}`, borderRadius: 0 };
    case "wavy":
      return {
        ...base,
        borderRadius: 0,
        background: [
          `linear-gradient(135deg, transparent 40%, ${c} 40% 60%, transparent 60%) 0 100% / 6px 4px repeat-x`,
          `linear-gradient(45deg, transparent 40%, ${c} 40% 60%, transparent 60%) 3px 100% / 6px 4px repeat-x`,
        ].join(", "),
      };
    case "bar": {
      // A vertical line in the margin left of the lines the mark covers,
      // each line's segment reaching the next line so the bar is unbroken.
      const seg = barSegment(d.boxes, box);
      return {
        ...base,
        left: pct(barLeft(d.boxes)),
        height: pct(seg.bottom - box[1]),
        width: pct(BAR_WIDTH),
        background: c,
        borderRadius: barRadius(seg, "1.5px"),
      };
    }
    default:
      return { ...base, outline: `1.5px solid color-mix(in srgb, ${c} 70%, transparent)`, outlineOffset: 1 };
  }
}

function boxesOn(m: Mark, page: number): Placed {
  const out: Placed = { boxes: [], boxPiece: [] };
  m.pieces.forEach((p, i) => {
    if (p.erased || p.removed || p.lost || p.page !== page) return;
    const boxes = Array.isArray(p.rects) ? (p.rects as Frac[]) : p.box ? [p.box] : [];
    for (const b of boxes) {
      out.boxes.push(b);
      out.boxPiece.push(i);
    }
  });
  return out;
}

/** A 文 marker's side (px), and the gap between markers on one block. */
const MARKER_PX = 18;
const MARKER_GAP_PX = 4;

interface TrMarker {
  id: string;
  color: MarkColor | null;
  lang: string;
  /** Its block's box (page fractions). */
  box: Frac;
  /** Its place among the markers on that block. */
  slot: number;
}

const within = (b: Frac, x: number, y: number) =>
  x >= b[0] - HIT_SLOP && x <= b[2] + HIT_SLOP && y >= b[1] - HIT_SLOP && y <= b[3] + HIT_SLOP;

/** Where a bar mark's line sits: left of the lines it covers. */
function barLeft(boxes: readonly Frac[]): number {
  return Math.max(0, Math.min(...boxes.map((b) => b[0])) - BAR_GAP - BAR_WIDTH);
}

/** Joined bar segments overlap this much (page fraction, about 1px), so no
 * seam shows where they meet. */
const BAR_OVERLAP = 0.001;

/** A bar mark's segment beside `box`: it reaches into the next line when
 * the line spacing is less than a line (see `barSegments`). */
function barSegment(boxes: readonly Frac[], box: Frac): BarSegment {
  const i = boxes.indexOf(box);
  const segs = barSegments(boxes.map((b) => ({ top: b[1], bottom: b[3] })), BAR_OVERLAP);
  return i < 0 ? { bottom: box[3], joinUp: false, joinDown: false } : segs[i]!;
}

/** The box of a mark under the point: one of its lines, or for a bar mark
 * also the bar itself beside a line (the part the reader sees and clicks). */
function boxAt(d: Pick<Drawn, "style" | "boxes">, x: number, y: number): number {
  const i = d.boxes.findIndex((b) => within(b, x, y));
  if (i >= 0 || d.style !== "bar" || d.boxes.length === 0) return i;
  const left = barLeft(d.boxes);
  const ends = barBottoms(d.boxes.map((b) => ({ top: b[1], bottom: b[3] })));
  return d.boxes.findIndex((b, j) => within([left, b[1], left + BAR_WIDTH, ends[j]!], x, y));
}

/** One page's marks layer: the marks, the corner mark buttons, the Box
 * tool's drag surface. Rendered inside react-pdf's `<Page>`. */
export function PdfMarksPage({
  pageNumber,
  hasTextLayer = true,
  textVersion = 1,
}: {
  pageNumber: number;
  hasTextLayer?: boolean;
  /** Bumped each time react-pdf renders the page's text layer (0: not yet):
   * marks made in the HTML view are found in it again. */
  textVersion?: number;
}) {
  const ctx = useContext(PdfMarksContext);
  const colors = useMarksStore((s) => s.colors);
  const { t } = useTranslation("notes");
  const page = pageNumber - 1;
  const rootRef = useRef<HTMLDivElement>(null);
  const blocks = ctx?.blocks[page] ?? NO_BLOCKS;
  const scanned = !hasTextLayer;
  // A drag draws a box with the Box tool on, and always on a scan (there is
  // no text to select); the corner buttons and mark clicks give way only to
  // the Box tool.
  const boxActive = !!ctx && (ctx.boxOn || scanned);
  const boxTool = !!ctx?.boxOn;
  const loadBlocks = ctx?.loadBlocks;

  // The page's blocks load once it comes into view.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !loadBlocks) return;
    if (typeof IntersectionObserver === "undefined") {
      void loadBlocks(page).catch(() => undefined); // loaded again when needed
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        void loadBlocks(page).catch(() => undefined); // loaded again when needed
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [loadBlocks, page]);

  // Marks made in the HTML view of the paper show here wherever their
  // quote is in the page's text layer (not found: not drawn).
  const htmlMarks = useMemo(() => (ctx?.marks ?? NO_MARKS).filter((m) => m.view === "html"), [ctx?.marks]);
  const [found, setFound] = useState<Readonly<Record<string, Placed>>>({});
  useEffect(() => {
    const el = rootRef.current?.parentElement;
    if (!el || !htmlMarks.length || !textVersion) return;
    // After the text layer has laid out.
    const frame = requestAnimationFrame(() => {
      const text = pageText(el);
      const next: Record<string, Placed> = {};
      for (const m of htmlMarks) {
        const placed: Placed = { boxes: [], boxPiece: [] };
        m.pieces.forEach((p, i) => {
          if (p.erased || p.removed || p.lost) return;
          for (const b of findInPage(text, String(p.quote ?? "")) ?? []) {
            placed.boxes.push(b);
            placed.boxPiece.push(i);
          }
        });
        if (placed.boxes.length) next[m.id] = placed;
      }
      setFound(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [htmlMarks, textVersion]);

  const drawn = useMemo<Drawn[]>(
    () =>
      (ctx?.marks ?? NO_MARKS)
        .map((m) => ({
          id: `${m.id}|${kindAndStyle(m).style ?? ""}|${m.color ?? ""}`,
          mark: m.id,
          ...kindAndStyle(m),
          color: m.color,
          ...(m.view === "html" ? (found[m.id] ?? { boxes: [], boxPiece: [] }) : boxesOn(m, page)),
        }))
        .filter((d) => d.boxes.length > 0),
    [ctx?.marks, page, found],
  );
  const shown = useLeaving(drawn);
  // Marks drawn another way just now: both drawings take the short fade.
  const swapping = useMemo(() => {
    const now = new Set(drawn.map((d) => d.mark));
    return new Set(shown.filter((d) => d.leaving && now.has(d.mark)).map((d) => d.mark));
  }, [drawn, shown]);

  // Marks on a translation the card is not showing: a 文 marker on the
  // paragraph's (first) Marker block.
  const markers = useMemo<TrMarker[]>(() => {
    const out: TrMarker[] = [];
    const perBlock = new Map<string, number>();
    for (const m of ctx?.trMarks ?? NO_MARKS) {
      if (ctx?.cardShown.has(m.id) || ctx?.gone.has(m.id)) continue;
      const p = m.pieces.find((x) => !x.erased && !x.removed && x.page === page);
      if (!p) continue;
      const box = blocks.find((b) => b.block_id === p.block_id)?.box ?? p.box ?? null;
      if (!box) continue;
      const key = typeof p.block_id === "string" ? p.block_id : box.join(",");
      const slot = perBlock.get(key) ?? 0;
      perBlock.set(key, slot + 1);
      out.push({ id: m.id, color: m.color, lang: m.lang ?? "", box, slot });
    }
    return out;
  }, [ctx?.trMarks, ctx?.cardShown, ctx?.gone, blocks, page]);
  const shownMarkers = useLeaving(markers);
  const markersRef = useRef<HTMLDivElement>(null);
  const objects = useMemo(
    () => blocks.filter((b) => FIGURE_TYPES.has(b.type) || b.type === EQUATION_TYPE),
    [blocks],
  );

  const [hoverObject, setHoverObject] = useState<string | null>(null);
  const [overButton, setOverButton] = useState<string | null>(null);

  const { live, handlers } = useBoxDrag(boxActive, (box) => {
    const el = rootRef.current?.parentElement;
    if (el && ctx) ctx.openBox(page, box, el, scanned);
  });

  // Hit-testing on the page: the layer itself takes no pointer events. The
  // lists are current before the browser paints (a pointer move right
  // after a corner button appears is tested against them).
  const latest = useRef({ drawn, objects, ctx, boxTool });
  useLayoutEffect(() => {
    latest.current = { drawn, objects, ctx, boxTool };
  }, [drawn, objects, ctx, boxTool]);

  // The page drew its marks (again): a note card pointing at one follows.
  const marksMoved = ctx?.marksMoved;
  useLayoutEffect(() => {
    marksMoved?.();
  }, [marksMoved, shown, markers, textVersion]);
  useEffect(() => {
    const el = rootRef.current?.parentElement;
    if (!el || !ctx) return;
    let down: { x: number; y: number } | null = null;
    const at = (e: MouseEvent): [number, number] => {
      const r = el.getBoundingClientRect();
      return [(e.clientX - r.left) / (r.width || 1), (e.clientY - r.top) / (r.height || 1)];
    };
    const markAt = (x: number, y: number): { id: string; piece: number | null } | null => {
      const { drawn: list, ctx: c } = latest.current;
      if (!c?.visible) return null;
      let hit: { id: string; piece: number | null } | null = null;
      for (const d of list) {
        const i = boxAt(d, x, y);
        if (i >= 0) hit = { id: d.mark, piece: d.boxPiece[i] ?? null };
      }
      return hit;
    };
    /** The 文 marker under the pointer (hit-tested: it takes no pointer
     * events, like the marks). */
    const markerAt = (e: MouseEvent): string | null => {
      if (!latest.current.ctx?.visible) return null;
      for (const m of Array.from(markersRef.current?.querySelectorAll<HTMLElement>("[data-tr-marker]") ?? [])) {
        if (m.dataset.leaving !== undefined) continue;
        const r = m.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          return m.dataset.trMarker ?? null;
        }
      }
      return null;
    };
    const onMove = (e: PointerEvent) => {
      const { ctx: c, objects: objs, boxTool: drawing } = latest.current;
      if (!c || drawing) return;
      const [x, y] = at(e);
      const marker = markerAt(e);
      el.style.cursor = marker ? "pointer" : "";
      const id = marker ?? markAt(x, y)?.id ?? null;
      if (id !== c.hot) c.setHot(id);
      setHoverObject(objs.find((b) => within(b.box, x, y))?.block_id ?? null);
    };
    const onLeave = () => {
      el.style.cursor = "";
      latest.current.ctx?.setHot(null);
      setHoverObject(null);
    };
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onClick = (e: MouseEvent) => {
      const start = down;
      down = null;
      const { ctx: c, boxTool: drawing } = latest.current;
      if (!c || drawing) return;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) >= CLICK_SLOP_PX) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return; // the end of a drag that selected text
      // A marker pressed from the keyboard handles itself (its own click).
      if (e.target instanceof Element && e.target.closest("[data-tr-marker]")) return;
      const marker = markerAt(e);
      if (marker) {
        e.stopPropagation();
        activateMarker(c.paperId, marker);
        return;
      }
      const [x, y] = at(e);
      const hit = markAt(x, y);
      if (!c.pen) {
        if (hit) {
          e.stopPropagation();
          c.openMark(hit.id);
        }
        return;
      }
      // The highlighter: a mark's piece is erased; a figure or an equation
      // is marked whole.
      if (hit) {
        if (hit.piece !== null) c.erasePiece(hit.id, hit.piece);
        return;
      }
      const obj = latest.current.objects.find((b) => within(b.box, x, y));
      if (obj) c.penObject(page, obj);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("click", onClick);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("click", onClick);
      el.style.cursor = "";
    };
  }, [ctx !== null, page]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ctx) return null;
  const pending = ctx.pendingBox?.page === page ? ctx.pendingBox.frac : null;
  // With the pen on, the figure or equation under the pointer is what a
  // click marks: ringed in the pen colour.
  const penTarget = ctx.pen && !shown.some((d) => d.mark === ctx.hot) ? objects.find((b) => b.block_id === hoverObject) : undefined;
  return (
    <div
      ref={rootRef}
      data-pdf-marks
      data-hidden={!ctx.visible ? "true" : undefined}
      className={cn(
        "absolute inset-0 z-[6]",
        boxActive ? "pointer-events-auto cursor-crosshair touch-none select-none" : "pointer-events-none",
      )}
      {...handlers}
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-0 transition-opacity duration-200 ease-out motion-reduce:transition-none",
          !ctx.visible && "opacity-0",
        )}
      >
        {/* One flat list: a box keeps its element (and so its fade) when a
            drawing before it comes or goes. */}
        {shown.flatMap((d) =>
          d.boxes.map((b, i) => {
            const dim = ctx.focusIds !== null && !ctx.focusIds.has(d.mark);
            const hot = ctx.hot === d.mark;
            const ring = ctx.flashId === d.mark ? `0 0 0 3px ${RING}` : hot && !ctx.pen ? `0 0 0 1px ${RING}` : undefined;
            // With the pen on, a hovered mark is what a click erases: a
            // dashed ring fades in (and out) round it.
            const passage = d.kind === "text";
            const erasing = hot && ctx.pen !== null;
            const erase = !ctx.pen
              ? undefined
              : passage
                ? { outline: `1.5px dashed ${erasing ? ERASE_RING : "transparent"}`, outlineOffset: 1 }
                : erasing
                  ? { outlineStyle: "dashed" as const, outlineColor: ERASE_RING }
                  : undefined;
            return (
              <div
                key={`${d.id}:${i}`}
                data-mark={d.mark}
                data-kind={d.kind}
                data-style={d.style ?? undefined}
                data-erase={erasing ? "true" : undefined}
                data-leaving={d.leaving ? "" : undefined}
                style={{ ...markStyle(d, b, colors), ...erase, boxShadow: ring, opacity: d.leaving ? 0 : dim ? 0.25 : undefined }}
                className={cn(
                  "absolute rounded-[2px] transition-[opacity,box-shadow,outline-color] ease-out animate-in fade-in-0 motion-reduce:animate-none motion-reduce:transition-none",
                  swapping.has(d.mark) ? "duration-150" : "duration-200",
                )}
              />
            );
          }),
        )}
      </div>
      <div
        ref={markersRef}
        aria-hidden={!ctx.visible || undefined}
        className={cn(
          "pointer-events-none absolute inset-0 transition-opacity duration-200 ease-out motion-reduce:transition-none",
          !ctx.visible && "opacity-0",
        )}
      >
        {shownMarkers.map((m) => {
          const c = colorHex(colors, m.color, false) ?? NEUTRAL;
          const label = t("marks.trMarker", {
            defaultValue: "A mark on the {{lang}} translation. Show it",
            lang: langShort(m.lang),
          });
          return (
            <button
              key={m.id}
              type="button"
              data-tr-marker={m.id}
              data-leaving={m.leaving ? "" : undefined}
              tabIndex={ctx.visible && !m.leaving ? 0 : -1}
              aria-label={label}
              title={label}
              onClick={(e) => {
                e.stopPropagation();
                activateMarker(ctx.paperId, m.id);
              }}
              style={{
                left: pct(m.box[2]),
                top: `calc(${pct(m.box[1])} + ${m.slot * (MARKER_PX + MARKER_GAP_PX)}px)`,
                width: MARKER_PX,
                height: MARKER_PX,
                borderColor: c,
                background: `color-mix(in srgb, ${c} ${ctx.hot === m.id ? 34 : 18}%, #fff)`,
                boxShadow: ctx.flashId === m.id ? `0 0 0 3px ${RING}` : undefined,
                opacity: m.leaving ? 0 : ctx.focusIds !== null && !ctx.focusIds.has(m.id) ? 0.3 : undefined,
              }}
              className={cn(
                "pointer-events-none absolute ml-1 inline-flex items-center justify-center rounded-[5px] border-[1.5px] p-0 font-sans text-[11px] leading-none font-semibold text-neutral-800",
                "transition-[opacity,background-color,border-color,box-shadow] duration-200 ease-out animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none motion-reduce:transition-none",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500",
              )}
            >
              文
            </button>
          );
        })}
      </div>
      <PenObjectRing box={penTarget?.box ?? null} color={ctx.pen} />
      {objects.map((b) => (
        <ObjectMarkButton
          key={b.block_id}
          kind={FIGURE_TYPES.has(b.type) ? "figure" : "equation"}
          shown={hoverObject === b.block_id || overButton === b.block_id}
          // The highlighter marks an object with a click on it instead.
          disabled={boxTool || ctx.pen !== null}
          style={{
            left: pct(b.box[2]),
            top: pct(b.box[1]),
            transform: FIGURE_TYPES.has(b.type) ? "translate(calc(-100% - 6px), 6px)" : "translate(-100%, calc(-100% - 2px))",
          }}
          onHoverChange={(over) => setOverButton(over ? b.block_id : null)}
          onActivate={() => ctx.openObject(page, b)}
        />
      ))}
      <DraftBox box={live ?? pending} />
    </div>
  );
}

/** The ring round the figure or equation a pen click would mark; it fades
 * in and out where it is. */
function PenObjectRing({ box, color }: { box: Frac | null; color: MarkColor | null }) {
  const colors = useMarksStore((s) => s.colors);
  const [last, setLast] = useState<{ box: Frac; color: MarkColor } | null>(null);
  if (box && color && (last?.box !== box || last.color !== color)) setLast({ box, color });
  const on = box !== null && color !== null;
  if (!last) return null;
  const b = last.box;
  return (
    <div
      aria-hidden
      data-pen-target={on ? "true" : "false"}
      style={{
        left: pct(b[0]),
        top: pct(b[1]),
        width: pct(b[2] - b[0]),
        height: pct(b[3] - b[1]),
        boxShadow: `0 0 0 2px ${colorHex(colors, last.color, false) ?? NEUTRAL}`,
      }}
      className={cn(
        "pointer-events-none absolute rounded-[3px] transition-opacity duration-150 ease-out motion-reduce:transition-none",
        on ? "opacity-100" : "opacity-0",
      )}
    />
  );
}
