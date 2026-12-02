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
 * a click (hit-tested) or Enter on it turns translation on to show it. Once
 * its words are gone, it is drawn on the lines of each block of the original
 * paragraph, beside a dashed 文, and a click on either opens its note. Marks
 * on one paragraph share it (`shareParagraph`). A click that opens a mark
 * goes no further (the note card would take it for a click outside). */
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { DraftBox } from "@/components/canvas/BoxTool";
import { ObjectMarkButton } from "@/components/canvas/ObjectMarkButton";
import { useBoxDrag } from "@/components/canvas/useBoxDrag";
import { useLeaving } from "@/components/canvas/useLeaving";
import { PdfMarksContext } from "@/components/canvas/usePdfMarks";
import { trManyLabel, trMarkerLabel } from "@/components/canvas/trMarkerLabel";
import { TrChangedList, type ListAnchor } from "@/components/canvas/TrChangedList";
import { verticalScroller } from "@/lib/scrollWithin";
import { forwardMark, useTrManyStore } from "@/store/trMany";
import { barBottoms, barRadius, barSegments, type BarSegment } from "@/lib/marks/barSpans";
import { linesIn, toPageFrac } from "@/lib/marks/pdfOriginal";
import { barPlace, shareParagraph, slice, type Share } from "@/lib/marks/shareParagraph";
import { colorHex, kindAndStyle } from "@/lib/marks/palette";
import { useMarksStore } from "@/store/marks";
import { EQUATION_TYPE, FIGURE_TYPES, findInPage, intersection, layerSpans, pageText, type Frac } from "@/lib/marks/pdfGeometry";
import { cn } from "@/lib/utils";
import { activateMarker, useMarkNavStore } from "@/store/markNav";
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
/** Marks sharing a paragraph (page fractions): the step from one line to the
 * next below it and how much of a line takes a click; the step from one bar
 * to the next. */
const LINE_STEP = 0.006;
const LINE_HIT = 0.0035;
const BAR_STEP = 0.007;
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
  /** On the original paragraph: its share of it (`boxes` is what it draws),
   * the parts of the words that take its clicks, and its own line or bar. */
  original?: { share: Share; words: Frac[]; own: Frac[] };
}

interface Placed {
  boxes: Frac[];
  boxPiece: number[];
}

/** A paragraph's lines on this page, by the mark drawn on them. */
type Lines = Readonly<Record<string, { paragraph: string; lines: Frac[] }>>;

const minLeft = (boxes: readonly Frac[]) => Math.min(...boxes.map((b) => b[0]));
const isLine = (style: MarkStyle | null) => style === "underline" || style === "wavy";

/** The marks drawn on their original paragraphs on this page (`there`: the
 * other marks on it). */
function drawOriginals(marks: readonly Mark[], lines: Lines, there: readonly Drawn[]): Drawn[] {
  const groups = new Map<string, Mark[]>();
  for (const m of marks) {
    const at = lines[m.id];
    if (at) groups.set(at.paragraph, [...(groups.get(at.paragraph) ?? []), m]);
  }
  return [...groups.values()].flatMap((group) => {
    const all = lines[group[0]!.id]!.lines;
    const near = there.filter((d) => d.boxes.some((a) => all.some((b) => intersection(a, b) > 0)));
    const taken = {
      line: near.some((d) => isLine(d.style)),
      bar: near.some((d) => d.style === "bar" && Math.abs(minLeft(d.boxes) - minLeft(all)) < BAR_STEP),
    };
    const shares = shareParagraph(group.map((m) => kindAndStyle(m).style), taken);
    return group.map((m, i): Drawn => {
      const share = shares[i]!;
      const look = kindAndStyle(m);
      const words = share.words ? all.map((b): Frac => [b[0], slice(b[1], b[3], share.words!)[0], b[2], slice(b[1], b[3], share.words!)[1]]) : [];
      const boxes = isLine(look.style)
        ? all.map((b): Frac => [b[0], b[1], b[2], b[3] + share.lane * LINE_STEP])
        : look.style === "bar"
          ? all
          : words;
      const left = look.style === "bar" ? originalBarLeft(all, share) : 0;
      const ends = look.style === "bar" ? barBottoms(all.map((b) => ({ top: b[1], bottom: b[3] }))) : [];
      const own = isLine(look.style)
        ? boxes.map((b): Frac => [b[0], b[3] - LINE_HIT, b[2], b[3]])
        : look.style === "bar"
          ? all.map((b, j): Frac => [left, b[1], left + BAR_WIDTH, ends[j]!])
          : [];
      return {
        id: `${m.id}|${look.style ?? ""}|${m.color ?? ""}|original`,
        mark: m.id,
        ...look,
        color: m.color,
        boxes,
        boxPiece: [],
        original: { share, words, own },
      };
    });
  });
}

/** Where a bar on an original paragraph goes. */
function originalBarLeft(boxes: readonly Frac[], share: Share): number {
  return barPlace(minLeft(boxes), share.lane, { width: BAR_WIDTH, gap: BAR_GAP, step: BAR_STEP, edge: 0 });
}

/** How a mark's box is drawn on the (always white) page, in its style. */
function markStyle(d: Pick<Drawn, "style" | "color" | "boxes" | "original">, box: Frac, colors: readonly MarkColorInfo[]): CSSProperties {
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
        left: pct(d.original ? originalBarLeft(d.boxes, d.original.share) : barLeft(d.boxes)),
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
  /** Its words are gone: the original is marked. */
  changed: boolean;
  /** The marks drawn on that original paragraph, sharing this one 文
   * (just this one's id for any other 文). */
  ids: string[];
}

const holds = (b: Frac, x: number, y: number) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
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
/** Several marks on one original paragraph: their list (pressed again, it
 * closes). True when it took the press. */
function openList(paperId: number, ids: string[] | undefined, keyboard: boolean): boolean {
  if (!ids || ids.length < 2) return false;
  const tm = useTrManyStore.getState();
  if (tm.list?.paperId === paperId && tm.list.ids.join() === ids.join()) {
    tm.closeList();
    return true;
  }
  useMarkNavStore.getState().closeCard();
  tm.openList(paperId, ids, keyboard);
  return true;
}

const listSubscribe = (onMove: () => void) => {
  window.addEventListener("scroll", onMove, { capture: true, passive: true });
  window.addEventListener("resize", onMove);
  return () => {
    window.removeEventListener("scroll", onMove, { capture: true });
    window.removeEventListener("resize", onMove);
  };
};

export function PdfMarksPage({
  pageNumber,
  hasTextLayer = true,
  textVersion = 1,
  pageSize,
}: {
  pageNumber: number;
  hasTextLayer?: boolean;
  /** Bumped each time react-pdf renders the page's text layer (0: not yet):
   * marks made in the HTML view are found in it again. */
  textVersion?: number;
  /** The page's size in PDF points (once it has loaded). */
  pageSize?: { width: number; height: number };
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

  // The original paragraphs' lines on this page, from its text layer (a
  // scan has none: each whole block).
  const originals = ctx?.originals;
  const [lines, setLines] = useState<Lines>({});
  const { width: pageWidth, height: pageHeight } = pageSize ?? { width: 0, height: 0 };
  useEffect(() => {
    const el = rootRef.current?.parentElement;
    const here = [...(originals ?? [])].filter(([, p]) => p.fragments.some((f) => f.page === page));
    if (!el || !pageWidth || !pageHeight || !(textVersion || !hasTextLayer)) return;
    // After the text layer has laid out.
    const frame = requestAnimationFrame(() => {
      const spans = here.length ? layerSpans(el) : [];
      setLines((was) =>
        here.length || Object.keys(was).length
          ? Object.fromEntries(
              here.map(([id, p]) => [
                id,
                {
                  paragraph: p.key,
                  lines: p.fragments
                    .filter((f) => f.page === page)
                    .flatMap((f) => linesIn(spans, toPageFrac(f.bbox, { width: pageWidth, height: pageHeight }))),
                },
              ]),
            )
          : was,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [originals, page, pageWidth, pageHeight, textVersion, hasTextLayer]);

  const own = useMemo<Drawn[]>(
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
  const drawn = useMemo<Drawn[]>(
    // Under the other marks: those are what the user marked.
    () => [...drawOriginals((ctx?.trMarks ?? NO_MARKS).filter((m) => originals?.has(m.id)), lines, own), ...own],
    [ctx?.trMarks, originals, lines, own],
  );
  const shown = useLeaving(drawn);
  // Marks drawn another way just now: both drawings take the short fade.
  const swapping = useMemo(() => {
    const now = new Set(drawn.map((d) => d.mark));
    return new Set(shown.filter((d) => d.leaving && now.has(d.mark)).map((d) => d.mark));
  }, [drawn, shown]);

  // Marks on a translation the card is not showing: a 文 marker on the
  // paragraph's (first) Marker block.
  // The marks on one original paragraph share one 文 (board item tr-many).
  const groups = useMemo(() => {
    const byParagraph = new Map<string, string[]>();
    for (const m of ctx?.trMarks ?? NO_MARKS) {
      const key = originals?.get(m.id)?.key;
      if (key !== undefined) byParagraph.set(key, [...(byParagraph.get(key) ?? []), m.id]);
    }
    return new Map([...byParagraph.values()].flatMap((ids) => ids.map((id) => [id, ids] as [string, string[]])));
  }, [ctx?.trMarks, originals]);
  const markers = useMemo<TrMarker[]>(() => {
    const out: TrMarker[] = [];
    const perBlock = new Map<string, number>();
    for (const m of ctx?.trMarks ?? NO_MARKS) {
      if (ctx?.cardShown.has(m.id)) continue;
      const original = originals?.get(m.id);
      const group = groups.get(m.id);
      if (group && group[0] !== m.id) continue;
      const p = m.pieces.find((x) => !x.erased && !x.removed && x.page === page);
      // With its paragraph renumbered, where that is now.
      const first = original?.key === m.source_ref ? undefined : original?.fragments[0];
      if (first ? first.page !== page || !pageWidth : !p) continue;
      const block = first ? original!.key.slice(2) : p?.block_id;
      const box = first
        ? toPageFrac(first.bbox, { width: pageWidth, height: pageHeight })
        : (blocks.find((b) => b.block_id === block)?.box ?? p?.box ?? null);
      if (!box) continue;
      const key = typeof block === "string" ? block : box.join(",");
      const slot = perBlock.get(key) ?? 0;
      perBlock.set(key, slot + 1);
      out.push({ id: m.id, color: m.color, lang: m.lang ?? "", box, slot, changed: original !== undefined, ids: group ?? [m.id] });
    }
    return out;
  }, [ctx?.trMarks, ctx?.cardShown, originals, groups, blocks, page, pageWidth, pageHeight]);
  const shownMarkers = useLeaving(markers);
  // The mark brought forward on its paragraph (a list row, one opened from
  // a note a moment ago, the one being moved, else the open card's).
  const paperOf = ctx?.paperId ?? null;
  const cardMark = useMarkNavStore((s) => (s.card && s.card.paperId === paperOf ? s.card.markId : null));
  const forward = useTrManyStore((s) => (paperOf === null ? null : forwardMark(s, paperOf, cardMark)));
  // The list of a paragraph's marks, on the page that holds its 文.
  const list = useTrManyStore((s) => (s.list && s.list.paperId === paperOf ? s.list : null));
  const listFirst = list && markers.some((m) => m.ids.length > 1 && m.ids[0] === list.ids[0]) ? list.ids[0]! : null;
  const drawnRef = useRef(drawn);
  useLayoutEffect(() => {
    drawnRef.current = drawn;
  }, [drawn]);
  const listAnchor = useCallback((): ListAnchor | null => {
    const root = rootRef.current;
    if (!root || listFirst === null) return null;
    const mk = root.querySelector<HTMLElement>(`[data-tr-marker="${CSS.escape(listFirst)}"]:not([data-leaving])`);
    if (!mk) return null;
    const pageBox = root.getBoundingClientRect();
    const boxes = drawnRef.current.filter((d) => d.mark === listFirst && d.original).flatMap((d) => d.boxes);
    const m = mk.getBoundingClientRect();
    const para = boxes.length
      ? {
          left: pageBox.left + Math.min(...boxes.map((b) => b[0])) * pageBox.width,
          right: pageBox.left + Math.max(...boxes.map((b) => b[2])) * pageBox.width,
          top: pageBox.top + Math.min(...boxes.map((b) => b[1])) * pageBox.height,
          bottom: pageBox.top + Math.max(...boxes.map((b) => b[3])) * pageBox.height,
        }
      : { left: m.left, right: m.right, top: m.top, bottom: m.bottom };
    const v = verticalScroller(root)?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    return {
      marker: { left: m.left, right: m.right, top: m.top, bottom: m.bottom },
      paragraph: para,
      viewport: { left: v.left, right: v.right, top: v.top, bottom: v.bottom },
    };
  }, [listFirst]);
  const listMarks = useMemo(
    () => (list && listFirst !== null ? list.ids.flatMap((id) => (ctx?.trMarks ?? NO_MARKS).filter((m) => m.id === id)) : NO_MARKS),
    [list, listFirst, ctx?.trMarks],
  );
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
  const latest = useRef({ drawn, objects, ctx, boxTool, groups });
  useLayoutEffect(() => {
    latest.current = { drawn, objects, ctx, boxTool, groups };
  }, [drawn, objects, ctx, boxTool, groups]);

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
    const markAt = (x: number, y: number): { id: string; piece: number | null; original?: boolean } | null => {
      const { drawn: list, ctx: c } = latest.current;
      if (!c?.visible) return null;
      let hit: { id: string; piece: number | null } | null = null;
      let onWords = false;
      for (const d of list) {
        if (d.original) continue;
        const i = boxAt(d, x, y);
        if (i < 0) continue;
        hit = { id: d.mark, piece: d.boxPiece[i] ?? null };
        onWords ||= d.boxes.some((b) => within(b, x, y));
      }
      // What is marked itself comes before a whole paragraph: that takes
      // the rest, its own line or bar first.
      if (onWords) return hit;
      const part = (which: "own" | "words") => {
        const d = list.find((o) => o.original?.[which].some((b) => holds(b, x, y)));
        return d ? { id: d.mark, piece: null, original: true } : null;
      };
      return part("own") ?? hit ?? part("words");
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
        if (openList(c.paperId, latest.current.groups.get(marker), false)) return;
        if (c.originals.has(marker)) c.openMark(marker);
        else activateMarker(c.paperId, marker);
        return;
      }
      const [x, y] = at(e);
      const hit = markAt(x, y);
      if (hit?.original && openList(c.paperId, latest.current.groups.get(hit.id), false)) {
        e.stopPropagation();
        return;
      }
      if (!c.pen) {
        if (hit) {
          e.stopPropagation();
          c.openMark(hit.id);
        }
        return;
      }
      // The highlighter: a mark's piece is erased; a figure or an equation
      // is marked whole. On an original paragraph there is nothing to erase
      // (the English is not the marked text): its note opens.
      if (hit && !hit.original) {
        if (hit.piece !== null) c.erasePiece(hit.id, hit.piece);
        return;
      }
      const obj = latest.current.objects.find((b) => within(b.box, x, y));
      if (obj) c.penObject(page, obj);
      else if (hit) {
        e.stopPropagation();
        c.openMark(hit.id);
      }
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
            // Another mark of its paragraph brought forward: it fades back.
            const back = !!d.original && forward !== null && forward !== d.mark && !!groups.get(d.mark)?.includes(forward);
            const hot = ctx.hot === d.mark;
            const ring = ctx.flashId === d.mark ? `0 0 0 3px ${RING}` : hot && (!ctx.pen || d.original) ? `0 0 0 1px ${RING}` : undefined;
            // With the pen on, a hovered mark is what a click erases: a
            // dashed ring fades in (and out) round it.
            const passage = d.kind === "text";
            const erasing = hot && ctx.pen !== null && !d.original;
            const erase = !ctx.pen || d.original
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
                data-place={d.original ? "original" : undefined}
                data-erase={erasing ? "true" : undefined}
                data-leaving={d.leaving ? "" : undefined}
                data-back={back ? "" : undefined}
                style={{ ...markStyle(d, b, colors), ...erase, boxShadow: ring, opacity: d.leaving ? 0 : dim ? 0.25 : back ? 0.3 : undefined }}
                className={cn(
                  "absolute rounded-[2px] transition-[opacity,box-shadow,outline-color] ease-out animate-in fade-in-0 motion-reduce:animate-none motion-reduce:transition-none",
                  swapping.has(d.mark) || d.original ? "duration-150" : "duration-200",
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
          const several = m.ids.length > 1;
          const c = several ? NEUTRAL : (colorHex(colors, m.color, false) ?? NEUTRAL);
          const label = several ? trManyLabel(t, m.ids.length) : trMarkerLabel(t, m.lang, m.changed);
          return (
            <button
              key={m.id}
              type="button"
              data-tr-marker={m.id}
              data-leaving={m.leaving ? "" : undefined}
              tabIndex={ctx.visible && !m.leaving ? 0 : -1}
              aria-label={label.name}
              title={label.title}
              data-count={several ? m.ids.length : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (openList(ctx.paperId, m.ids, e.detail === 0)) return;
                if (m.changed) ctx.openMark(m.id);
                else activateMarker(ctx.paperId, m.id);
              }}
              style={{
                left: pct(m.box[2]),
                top: `calc(${pct(m.box[1])} + ${m.slot * (MARKER_PX + MARKER_GAP_PX)}px)`,
                minWidth: MARKER_PX,
                paddingInline: several ? 4 : 0,
                gap: 2,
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
                m.changed && "border-dashed",
                several && "tabular-nums",
              )}
            >
              文{several && <span>{m.ids.length}</span>}
            </button>
          );
        })}
      </div>
      <TrChangedList
        open={listFirst !== null && listMarks.length > 0}
        marks={listMarks}
        keyboard={list?.keyboard ?? false}
        anchor={listAnchor}
        subscribe={listSubscribe}
        onOpen={(id) => {
          useTrManyStore.getState().closeList();
          ctx.openMark(id);
        }}
        onHover={(id) => useTrManyStore.getState().setHovered(id)}
        onClose={({ back }) => {
          useTrManyStore.getState().closeList();
          if (back && listFirst !== null) {
            rootRef.current?.querySelector<HTMLElement>(`[data-tr-marker="${CSS.escape(listFirst)}"]`)?.focus({ preventScroll: true });
          }
        }}
      />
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
