/** A PDF reader's marks (Plan H5b.1): the paper's marks and Marker blocks,
 * the popover (a text selection, a figure or equation taken whole, a box),
 * saving, and Follow — the section of the Marker block at the top of the
 * view. Each react-pdf page draws its share with `PdfMarksPage`, which
 * reads this through `PdfMarksProvider`.
 *
 * A text mark keeps its line boxes as page fractions, taken from the
 * rendered text layer, and the Marker block that holds the selection's
 * centre (its `section` is where the mark files). The PDF is never changed.
 *
 * With the highlighter on, a drag on the text layer marks at once in the
 * pen colour (joining the pen session's mark in the same Marker block), a
 * click on a figure or an equation marks it whole, a box drawn on a scanned
 * page marks at once, and a click on a mark erases the piece under it.
 *
 * A selection in the translation card (`openCard`) marks the translated
 * words of the card's paragraph the same way (at once with the
 * highlighter); such marks show in the card while it shows their
 * paragraph in their language, and as a 文 marker on the paragraph's
 * Marker block otherwise. Once a mark's words are gone (`trWords`) it is
 * not drawn at all (`gone`): its note block says so (board item tr-many).
 */
import { scrollWithin, verticalScroller } from "@/lib/scrollWithin";
import { glidingTo, scrollIntoViewStable, stopGlide } from "@/lib/findAndHighlight";
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { armMarkDrag, type DropPlace } from "@/components/canvas/markDrag/controller";
import { MarkPopover, type SelectionBox } from "@/components/canvas/MarkPopover";
import type { MarkableObject } from "@/components/canvas/ObjectMarkButton";
import { useMarkSave, usePenSave, type MarkGroup } from "@/components/canvas/useMarkSave";
import { usePdfBlocks } from "@/components/canvas/usePdfBlocks";
import { usePdfFollow } from "@/components/canvas/usePdfFollow";
import {
  locateBox,
  objectPiece,
  storedPiece,
  usePdfPen,
  type Located,
  type PlaceText,
} from "@/components/canvas/usePdfPen";
import { locateText } from "@/lib/api";
import { MAX_MARK_PARAGRAPHS } from "@/lib/marks/limits";
import {
  boxMark,
  captionFor,
  FIGURE_TYPES,
  layerSpans,
  PAGE,
  piecesFromFragments,
  TEXT_LAYER,
  selectionFragments,
  type BoxResult,
  type Frac,
  type PdfFragment,
  type PdfPiece,
} from "@/lib/marks/pdfGeometry";
import { clearIfStill, translationPlace } from "@/lib/marks/pieces";
import type { TranslationPiece } from "@/lib/marks/translationMarks";
import { useTrWordsStore, wordsGone } from "@/lib/marks/trWords";
import { prefersReducedMotion } from "@/lib/motion";
import { useCanvasStore } from "@/store/canvas";
import { activateMark, hoverMark, registerMarkAnchors, useMarkNavStore } from "@/store/markNav";
import { useMarkFocusIds, useMarksStore } from "@/store/marks";
import { REVEAL_EVERY_MS, REVEAL_WAIT_MS, useTranslationStore } from "@/store/translation";
import { focusBack, useTrManyStore } from "@/store/trMany";
import { pickLabels, stripLabels, wordsLost } from "@/components/canvas/trManyLabels";
import { findLostQuoteAsync } from "@/lib/marks/findLostQuote";
import { startPdfPutBack } from "@/lib/marks/pdfPutBack";
import { markedQuote } from "@/lib/marks/retarget";
import type { Mark, MarkColor, MarkColorInfo, MarkStyle, PaperPageBlock } from "@/types/notes";
import { isTextMark } from "@/lib/marks/palette";

const NO_MARKS: Mark[] = [];
const NO_BLOCKS: PaperPageBlock[] = [];
const NO_BOX: SelectionBox = { top: 0, bottom: 0, left: 0, right: 0 };
const FLASH_MS = 1600;
/** How long the reader looks for a mark it was asked to show, once its page
 * has rendered, before it tries the HTML view (or says it can't). */
const NOT_HERE_MS = 1500;

/** Pieces as stored, grouped by section: a mark files under one. */
function groupPieces(pieces: readonly { piece: PdfPiece; at?: Located }[]): MarkGroup[] {
  const groups: MarkGroup[] = [];
  for (const { piece: p, at } of pieces) {
    const section = at ? at.section : p.section;
    const piece = storedPiece(p, at);
    const last = groups[groups.length - 1];
    if (last && last.section === section) last.pieces.push(piece);
    else groups.push({ section, pieces: [piece] });
  }
  return groups;
}

type Target =
  | {
      type: "text";
      range: Range;
      /** What was selected, read when it was: saved even if the text layer
       * re-renders (a resize) before the choice. */
      fragments: PdfFragment[];
      keyboard: boolean;
      box: SelectionBox;
    }
  | { type: "object"; kind: MarkableObject; page: number; block: PaperPageBlock; box: SelectionBox }
  | { type: "box"; page: number; frac: Frac; scanned: boolean; result: BoxResult | null; box: SelectionBox }
  | { type: "translation"; piece: TranslationPiece; keyboard: boolean; box: SelectionBox };

/** A selection in the translation card: its piece, where it is on screen,
 * and whether it was made from the keyboard. */
export interface CardSelection {
  piece: TranslationPiece;
  rect: { top: number; bottom: number; left: number; right: number };
  keyboard: boolean;
}

const NO_IDS: ReadonlySet<string> = new Set();

export interface PdfMarksApi {
  paperId: number;
  marks: Mark[];
  colors: readonly MarkColorInfo[];
  visible: boolean;
  focusIds: ReadonlySet<string> | null;
  boxOn: boolean;
  blocks: Readonly<Record<number, PaperPageBlock[]>>;
  loadBlocks: (page: number) => Promise<PaperPageBlock[]>;
  hot: string | null;
  setHot: (id: string | null) => void;
  flashId: string | null;
  /** The highlighter's colour while it is on (null: off). */
  pen: MarkColor | null;
  /** A click on a mark. */
  openMark: (markId: string) => void;
  /** A page drew its marks (again): a card pointing at one re-places. */
  marksMoved: () => void;
  /** A pen click on a mark: erases the piece under it. */
  erasePiece: (markId: string, piece: number) => void;
  /** A pen click on a figure or equation: marks it whole at once. */
  penObject: (page: number, block: PaperPageBlock) => void;
  openObject: (page: number, block: PaperPageBlock) => void;
  openBox: (page: number, box: Frac, pageEl: Element, scanned: boolean) => void;
  /** The box waiting for its popover choice (drawn on its page). */
  pendingBox: { page: number; frac: Frac } | null;
  /** Marks made on the translation card's text (shown in the card, or as
   * a 文 marker on their paragraph). */
  trMarks: Mark[];
  /** Of those, the ones whose words are gone: not drawn, no 文. */
  gone: ReadonlySet<string>;
  /** Rings a mark for a moment. */
  flash: (markId: string) => void;
  /** The marks the open card shows in their words (no 文 marker then). */
  cardShown: ReadonlySet<string>;
  setCardShown: (ids: ReadonlySet<string>) => void;
  /** A selection in the translation card: the popover (or, with the
   * highlighter, a mark at once). */
  openCard: (sel: CardSelection) => void;
}

export const PdfMarksContext = createContext<PdfMarksApi | null>(null);
export const PdfMarksProvider = PdfMarksContext.Provider;

function boxOf(r: { top: number; bottom: number; left: number; right: number }, origin: DOMRect): SelectionBox {
  return { top: r.top - origin.top, bottom: r.bottom - origin.top, left: r.left - origin.left, right: r.right - origin.left };
}

/** A figure as drawn on its page's canvas, for the drag's ghost (null
 * when the page has no canvas yet or it can't be read). */
function figureImage(pageNode: Element, box: Frac): string | null {
  const canvas = pageNode.querySelector("canvas");
  if (!canvas?.width || !canvas.height) return null;
  try {
    const sx = box[0] * canvas.width;
    const sy = box[1] * canvas.height;
    const sw = (box[2] - box[0]) * canvas.width;
    const sh = (box[3] - box[1]) * canvas.height;
    if (sw <= 0 || sh <= 0) return null;
    const out = document.createElement("canvas");
    out.width = Math.round(Math.min(256, sw));
    out.height = Math.max(1, Math.round((sh * out.width) / sw));
    const g = out.getContext("2d");
    if (!g) return null;
    g.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** A page fraction box in client coordinates. */
function fracToClient(f: Frac, page: DOMRect) {
  return {
    left: page.left + f[0] * page.width,
    right: page.left + f[2] * page.width,
    top: page.top + f[1] * page.height,
    bottom: page.top + f[3] * page.height,
  };
}

export function usePdfMarks({
  paperId,
  readerRef,
  onReadingHeading,
}: {
  /** Null turns marks off (the standalone reader). */
  paperId: number | null;
  /** The reader's scroll container; the popover is placed in its box. */
  readerRef: RefObject<HTMLElement | null>;
  /** Follow: the section of the block at the top of the view. */
  onReadingHeading?: (heading: string | null, within: string[]) => void;
}): { ctx: PdfMarksApi | null; popover: ReactNode } {
  const { t } = useTranslation("notes");
  const allMarks = useMarksStore((s) => (paperId === null ? NO_MARKS : (s.marksByPaper[paperId] ?? NO_MARKS)));
  const colors = useMarksStore((s) => s.colors);
  const visible = useMarksStore((s) => s.showMarks);
  const boxOn = useMarksStore((s) => s.boxOn);
  const penOn = useMarksStore((s) => s.penOn);
  const penColor = useMarksStore((s) => s.penColor);
  const pen = paperId !== null && penOn ? penColor : null;
  const loadPaper = useMarksStore((s) => s.loadPaper);
  const loadColors = useMarksStore((s) => s.loadColors);
  const focusIds = useMarkFocusIds(paperId);

  useEffect(() => {
    if (paperId === null) return;
    void loadPaper(paperId).catch(() => undefined);
    void loadColors();
  }, [paperId, loadPaper, loadColors]);

  const marks = useMemo(() => {
    const hidden = new Set(colors.filter((c) => !c.visible).map((c) => c.color));
    return allMarks.filter(
      (m) =>
        // Marks made in the HTML view of the paper show on its PDF too
        // (passages only; the page finds them by their quote).
        (m.view === "pdf" || isTextMark(m)) &&
        m.deleted_at === null &&
        !m.lang &&
        !(m.color !== null && hidden.has(m.color)),
    );
  }, [allMarks, colors]);

  // Marks on the translation card's text (PDF paragraphs).
  const trMarks = useMemo(() => {
    const hidden = new Set(colors.filter((c) => !c.visible).map((c) => c.color));
    return allMarks.filter(
      (m) => !!m.lang && m.view === "pdf" && m.deleted_at === null && !(m.color !== null && hidden.has(m.color)),
    );
  }, [allMarks, colors]);
  const trWords = useTrWordsStore((s) => s.seen);
  const gone = useMemo(() => new Set(trMarks.filter((m) => wordsGone(m, trWords)).map((m) => m.id)), [trMarks, trWords]);
  const [cardShownIn, setCardShownIn] = useState<ReadonlySet<string>>(NO_IDS);
  const setCardShown = useCallback(
    (ids: ReadonlySet<string>) =>
      setCardShownIn((cur) => (cur.size === ids.size && [...ids].every((i) => cur.has(i)) ? cur : ids)),
    [],
  );
  const cardShown = cardShownIn;

  // The Marker blocks of each page, loaded as pages come into view.
  const { blocks, blocksRef, loadBlocks } = usePdfBlocks(paperId);

  const [target, setTarget] = useState<Target | null>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const measure = useCallback(() => {
    const root = readerRef.current;
    if (root) setBounds({ width: root.clientWidth, height: root.clientHeight });
    return root?.getBoundingClientRect() ?? null;
  }, [readerRef]);

  const pageEl = useCallback(
    (page: number) => readerRef.current?.querySelector(`${PAGE.slice(0, -1)}="${page + 1}"]`) ?? null,
    [readerRef],
  );

  // A selection on the text layer opens the popover under it.
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const boxOnRef = useRef(boxOn);
  const penRef = useRef(pen);
  useEffect(() => {
    boxOnRef.current = boxOn;
    penRef.current = pen;
  }, [boxOn, pen]);
  // Turning Box on drops a text selection's popover; turning the pen on
  // drops any (strokes need none).
  const [seenBoxOn, setSeenBoxOn] = useState(boxOn);
  if (seenBoxOn !== boxOn) {
    setSeenBoxOn(boxOn);
    if (boxOn && target?.type === "text") setTarget(null);
  }
  const [seenPen, setSeenPen] = useState(pen);
  if (seenPen !== pen) {
    setSeenPen(pen);
    if (pen && target) setTarget(null);
  }
  const strokeRef = useRef<(range: Range, fragments: PdfFragment[]) => void>(() => undefined);
  useEffect(() => {
    const root = readerRef.current;
    if (paperId === null || !root) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let capped = "";
    const read = (keyboard: boolean) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (boxOnRef.current) return;
        // The highlighter marks what the pointer drags; a keyboard
        // selection waits for the pen to go off.
        if (penRef.current && keyboard) return;
        const sel = window.getSelection();
        const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
        const fragments = range && root.contains(range.commonAncestorContainer) ? selectionFragments(range, root) : [];
        const pieces = piecesFromFragments(fragments, blocksRef.current);
        if (!range || !pieces.length) {
          setTarget((cur) => (cur?.type === "text" ? null : cur));
          return;
        }
        if (pieces.length > MAX_MARK_PARAGRAPHS) {
          setTarget(null);
          const key = `${pieces.length}:${pieces[0]!.quote}`;
          // Only an attempt to mark (the highlighter) hears why; a select-all
          // to copy opens nothing and says nothing [user, 2026-11-19].
          if (penRef.current && key !== capped) {
            capped = key;
            toast.message(
              tRef.current("marks.tooLong", {
                defaultValue: "A mark holds up to {{count}} paragraphs. Select less to mark it.",
                count: MAX_MARK_PARAGRAPHS,
              }),
            );
          }
          return;
        }
        capped = "";
        if (penRef.current) {
          strokeRef.current(range.cloneRange(), fragments);
          return;
        }
        const origin = measure();
        if (!origin) return;
        setTarget({
          type: "text",
          range: range.cloneRange(),
          fragments,
          keyboard,
          box: boxOf(range.getBoundingClientRect(), origin),
        });
      }, 0);
    };
    const onMouseUp = () => read(false);
    const onDown = () => setTarget((cur) => (cur?.type === "text" ? null : cur));
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Escape") read(true);
    };
    root.addEventListener("mouseup", onMouseUp);
    root.addEventListener("mousedown", onDown);
    root.addEventListener("keyup", onKeyUp);
    return () => {
      clearTimeout(timer);
      root.removeEventListener("mouseup", onMouseUp);
      root.removeEventListener("mousedown", onDown);
      root.removeEventListener("keyup", onKeyUp);
    };
  }, [paperId, readerRef, measure, blocksRef]);

  // The popover follows what it marks while the reader scrolls; out of
  // view, it closes.
  useEffect(() => {
    const root = readerRef.current;
    if (!root || !target) return;
    const onScroll = () =>
      setTarget((cur) => {
        // The card stays where it is while the reader scrolls.
        if (!cur || cur.type === "translation") return cur;
        const origin = root.getBoundingClientRect();
        let client: { top: number; bottom: number; left: number; right: number } | null = null;
        if (cur.type === "text") client = cur.range.getBoundingClientRect();
        else {
          const el = pageEl(cur.page);
          if (el) client = fracToClient(cur.type === "box" ? cur.frac : cur.block.box, el.getBoundingClientRect());
        }
        if (!client) return null;
        const box = boxOf(client, origin);
        return box.bottom < 0 || box.top > origin.height ? null : { ...cur, box };
      });
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [readerRef, target, pageEl]);

  const openObject = useCallback(
    (page: number, block: PaperPageBlock) => {
      const origin = measure();
      const el = pageEl(page);
      if (!origin || !el) return;
      window.getSelection()?.removeAllRanges();
      setTarget({
        type: "object",
        kind: FIGURE_TYPES.has(block.type) ? "figure" : "equation",
        page,
        block,
        box: boxOf(fracToClient(block.box, el.getBoundingClientRect()), origin),
      });
    },
    [measure, pageEl],
  );

  /** The blocks of these pages, or null when a page's could not be loaded
   * (said in a toast; the popover stays to try again). A failed load is
   * never taken for a page without blocks. */
  const loadPages = useCallback(
    async (pages: number[]): Promise<PaperPageBlock[][] | null> => {
      try {
        return await Promise.all(pages.map((p) => loadBlocks(p)));
      } catch {
        toast.error(t("marks.layoutFailed", "Couldn't load this page's layout, so the mark can't be filed yet. Try again."));
        return null;
      }
    },
    [loadBlocks, t],
  );
  /** A text selection's pieces, each placed: by its Marker block, or on a
   * page without blocks (the LaTeX-compiled PDF of an HTML paper) by
   * finding its text in the paper's reading text (`missed`: not found).
   * Null when a page's layout can't be loaded (said in a toast). */
  const placeText = useCallback<PlaceText>(
    async (fragments) => {
      const pages = [...new Set(fragments.map((f) => f.page))];
      const loaded = await loadPages(pages);
      if (!loaded) return null;
      const byPage = Object.fromEntries(pages.map((p, i) => [p, loaded[i]!]));
      const pieces = piecesFromFragments(fragments, byPage);
      if (!pieces.length || paperId === null) return null;
      let missed = false;
      const placed = await Promise.all(
        pieces.map(async (piece) => {
          if (piece.block_id !== null || (byPage[piece.page]?.length ?? 0) > 0) return { piece };
          const context = piece.before || piece.after ? { before: piece.before ?? "", after: piece.after ?? "" } : undefined;
          const at = (await (context ? locateText(paperId, piece.raw, context) : locateText(paperId, piece.raw)).catch(() => null))?.match ?? undefined;
          if (!at) missed = true;
          return { piece, at };
        }),
      );
      return { placed, missed };
    },
    [loadPages, paperId],
  );
  // ---- a mark on the PDF's own words put back from its quote block
  // (board item ref-lost); a translation mark is PdfTranslationLayer's.
  const putBackN = useTrManyStore((s) => (s.move && s.move.paperId === paperId ? s.move.n : null));
  const pdfShown = useCanvasStore((s) => paperId !== null && s.readerView?.paperId === paperId && s.readerView.kind === "pdf");
  useEffect(() => {
    const putBack = useTrManyStore.getState().move;
    if (!putBack || putBack.n !== putBackN || !pdfShown || paperId === null) return;
    const mark = useMarksStore.getState().marksByPaper[paperId]?.find((m) => m.id === putBack.markId) ?? putBack.lost ?? undefined;
    if (!mark || mark.lang) return;
    const root = readerRef.current;
    if (!root) return;
    const finish = () => useTrManyStore.getState().endMove(putBack.n);
    const quote = markedQuote(mark);
    const wanted = mark.pieces.find((p) => !p.erased && !p.removed && typeof p.page === "number")?.page;
    let ctl: { cancel: () => void; setHidden: (h: boolean) => void } | null = null;
    let tries = 0;
    let stopped = false;
    const n = putBack.n;
    // Board item tr-replace: a clicked mark's quiet knobs, until one is
    // dragged; from its open note card, the card steps aside meanwhile.
    const quiet = putBack.quiet
      ? {
          hidden: putBack.hidden,
          onWake: () => {
            const card = useMarkNavStore.getState().card;
            useTrManyStore.getState().wakeMove(n, card?.paperId === paperId && card.markId === mark.id);
          },
        }
      : undefined;
    const fromCard = () => {
      const m = useTrManyStore.getState().move;
      return m?.n === n && m.fromCard;
    };
    const offs: (() => void)[] = [];
    if (putBack.quiet) {
      const hadCard = useMarkNavStore.getState().card?.markId === mark.id;
      const stillQuiet = () => useTrManyStore.getState().move?.n === n && useTrManyStore.getState().move?.quiet === true;
      const stop = () => {
        if (!stillQuiet()) return;
        ctl?.cancel();
        finish();
      };
      offs.push(
        useMarkNavStore.subscribe((s) => {
          if (hadCard && s.card?.markId !== mark.id) stop();
        }),
        useTrManyStore.subscribe((s, prev) => {
          if (s.typing !== prev.typing && stillQuiet()) ctl?.setHidden(true);
        }),
      );
      const onDown = (e: PointerEvent) => {
        const el = e.target as Element | null;
        if (!el?.closest?.(".ph-rt-hd") && root.contains(el)) stop();
      };
      document.addEventListener("pointerdown", onDown, true);
      offs.push(() => document.removeEventListener("pointerdown", onDown, true));
    }
    /** Its stored page, once its text is drawn. With none stored, the drawn
     * page holding its words: searched once (not on every tick), without
     * holding the page; `searching` while it runs, `searched` once done. */
    let searching = false;
    let searched: HTMLElement | null | undefined;
    const pageNow = (): HTMLElement | null => {
      const pages = [...root.querySelectorAll<HTMLElement>(PAGE)];
      const drawn = (el: HTMLElement) => !!el.querySelector(TEXT_LAYER)?.textContent?.trim();
      if (typeof wanted === "number") {
        const own = pages.find((el) => Number(el.getAttribute("data-page-number")) - 1 === wanted);
        return own && drawn(own) ? own : null;
      }
      if (searched !== undefined || searching) return searched ?? null;
      const shown = pages.filter(drawn);
      if (!shown.length) return null;
      searching = true;
      void findLostQuoteAsync(
        { quote },
        shown.map((el, i) => ({ key: `p:${i}`, text: el.querySelector(TEXT_LAYER)!.textContent ?? "" })),
        () => stopped,
      ).then((found) => {
        searching = false;
        searched = found ? shown[Number(found.key.slice(2))]! : null;
      });
      return null;
    };
    const own = typeof wanted === "number" ? root.querySelector<HTMLElement>(`[data-page-number="${wanted + 1}"]`) : null;
    // Quiet: the mark was just clicked, it is on screen.
    if (own && !putBack.quiet) scrollWithin(own, { block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    const dark = document.documentElement.classList.contains("dark");
    const timer = setInterval(() => {
      const page = pageNow();
      if (!page && (searching || tries++ < REVEAL_WAIT_MS / REVEAL_EVERY_MS) && searched !== null) return;
      clearInterval(timer);
      if (!page) {
        finish();
        if (!putBack.quiet) focusBack(putBack);
        return;
      }
      ctl = startPdfPutBack({
        page,
        mark,
        color: mark.color ? `var(--hl-${mark.color})` : "var(--muted-foreground)",
        handle: { color: dark ? "oklch(0.72 0.14 255)" : "oklch(0.55 0.19 255)", ring: "var(--secondary)" },
        labels: { strip: stripLabels(t, mark, useMarksStore.getState().colors), picker: pickLabels(t) },
        compare: wordsLost(mark, putBack.lost),
        quiet,
        onCommit: async (range) => {
          const placed = await placeText(selectionFragments(range, root));
          if (!placed || placed.missed) return "failed";
          const pieces = placed.placed.map(({ piece, at }) => storedPiece(piece, at));
          return useMarksStore.getState().putBackWords(mark.id, pieces, {
            ...(putBack.lost ? { lost: putBack.lost } : {}),
          });
        },
        onEnd: (how) => {
          // From the note card: it comes back as it was (NoteCard). Quiet
          // knobs that showed nothing: nothing to give back.
          const card = fromCard();
          const quietNow = useTrManyStore.getState().move?.n === n && useTrManyStore.getState().move?.quiet === true;
          finish();
          if (quietNow) return;
          if (how === "commit") {
            if (!card) useMarkNavStore.getState().closeCard();
            useTrManyStore.getState().markDone(mark.id);
          } else if (!card) focusBack(putBack);
          // Back on the card: its knobs, out of sight until the pointer nears an end.
          if (card) useTrManyStore.getState().requestMove(paperId, mark.id, null, null, null, { quiet: true, hidden: true });
        },
      });
    }, REVEAL_EVERY_MS);
    return () => {
      stopped = true;
      offs.forEach((f) => f());
      clearInterval(timer);
      ctl?.cancel();
      finish();
    };
  }, [putBackN, pdfShown, paperId, readerRef, placeText, t]);
  const penTools = usePdfPen({ paperId, placeText, loadPages, blocksRef });
  useEffect(() => {
    strokeRef.current = penTools.stroke;
  }, [penTools.stroke]);
  const openBox = useCallback(
    (page: number, frac: Frac, el: Element, scanned: boolean) => {
      const spans = scanned ? [] : layerSpans(el);
      if (penRef.current) {
        // The highlighter: the box marks at once in the pen colour.
        penTools.box(page, frac, spans, scanned);
        return;
      }
      const origin = measure();
      if (!origin) return;
      const next: Target = {
        type: "box",
        page,
        frac,
        scanned,
        result: null,
        box: boxOf(fracToClient(frac, el.getBoundingClientRect()), origin),
      };
      setTarget(next);
      void loadBlocks(page).then(
        (list) => {
          const result = boxMark({ page, box: frac, blocks: list, spans, scanned });
          setTarget((cur) => (cur === next ? { ...next, result } : cur));
        },
        () => undefined, // worked out (and the failure said) when it is saved
      );
    },
    [measure, loadBlocks, penTools],
  );

  /** A card piece's section: its paragraph's Marker block's (null when its
   * page's layout can't be had: said in a toast). */
  const cardSection = useCallback(
    async (piece: TranslationPiece): Promise<{ section: string | null } | null> => {
      const loaded = await loadPages([typeof piece.page === "number" ? piece.page : 0]);
      if (!loaded) return null;
      return { section: loaded[0]!.find((b) => b.block_id === piece.block_id)?.section ?? null };
    },
    [loadPages],
  );
  const penSave = usePenSave(paperId);
  const openCard = useCallback(
    (sel: CardSelection) => {
      const lang = sel.piece.lang;
      if (penRef.current) {
        // The highlighter: marked at once; it joins only marks on the same
        // translated paragraph.
        penSave({
          view: "pdf",
          pieces: async () => {
            const at = await cardSection(sel.piece);
            if (!at) return null;
            return [{ piece: sel.piece, section: at.section, place: translationPlace(lang, sel.piece.source_ref) }];
          },
          done: (ok) => {
            if (ok) window.getSelection()?.removeAllRanges();
          },
        });
        return;
      }
      // In the card, outside the reader: placed under it in the window.
      // Copied field by field: a DOMRect's sides are prototype getters, which
      // a spread drops.
      const { top, bottom, left, right } = sel.rect;
      setTarget({ type: "translation", piece: sel.piece, keyboard: sel.keyboard, box: { top, bottom, left, right } });
    },
    [penSave, cardSection],
  );

  // Follow: the section of the Marker block at the top of the view.
  usePdfFollow({ paperId, readerRef, blocks, blocksRef, onReadingHeading });

  const [hot, setHotIn] = useState<string | null>(null);
  // The notes pane tints the hovered mark's block.
  const setHot = useCallback((id: string | null) => {
    setHotIn(id);
    hoverMark(id);
  }, []);
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  const flash = useCallback((markId: string) => {
    setFlashId(markId);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashId(null), FLASH_MS);
  }, []);
  const openMark = useCallback(
    (markId: string) => {
      if (paperId === null) return;
      flash(markId);
      // Its block in the visible notes pane, else its note card.
      activateMark(paperId, markId);
      // Board item tr-replace: a clicked text mark on the PDF's own words
      // shows faint knobs at its ends.
      const m = useMarksStore.getState().marksByPaper[paperId]?.find((x) => x.id === markId);
      const cur = useTrManyStore.getState().move;
      const busy = !!cur && cur.paperId === paperId && !cur.quiet;
      if (m && m.kind === "text" && !m.lang && !wordsLost(m) && !busy) {
        useTrManyStore.getState().requestMove(paperId, markId, null, null, null, { quiet: true });
      }
    },
    [paperId, flash],
  );

  /** What draws a mark now: its boxes, else its 文 marker. */
  const drawnEls = useCallback(
    (markId: string): HTMLElement[] => {
      const id = CSS.escape(markId);
      const find = (sel: string) =>
        Array.from(readerRef.current?.querySelectorAll<HTMLElement>(`${sel}:not([data-leaving])`) ?? []);
      const boxes = find(`[data-pdf-marks] [data-mark="${id}"]`);
      return boxes.length ? boxes : find(`[data-tr-marker="${id}"]`);
    },
    [readerRef],
  );
  /** Whether a page has drawn what it draws (its marks and its text). */
  const pageRendered = (host: Element | null | undefined) =>
    !!host?.querySelector("[data-pdf-marks]") && !!host.querySelector(".textLayer");

  // A mark asked for quietly (`scrollTo`), while its page is on the way.
  const cardShownRef = useRef(cardShown);
  useEffect(() => {
    cardShownRef.current = cardShown;
  }, [cardShown]);
  const quiet = useRef<{ markId: string; gliding: () => boolean | null; stop: () => void } | null>(null);
  const scrollTo = useCallback(
    (markId: string, until = Date.now() + REVEAL_WAIT_MS) => {
      // On its way: waiting for its page, or gliding there.
      if (quiet.current?.markId === markId && quiet.current.gliding() !== false) return;
      quiet.current?.stop();
      const root = readerRef.current;
      const mark = paperId === null ? undefined : useMarksStore.getState().marksByPaper[paperId]?.find((m) => m.id === markId);
      if (!root || !mark) return;
      // The page it will surely be on once that has loaded: made here, with
      // its place (a mark made in the HTML is found on a loaded page only).
      const place =
        mark.view !== "pdf" || (mark.lang && cardShownRef.current.has(markId))
          ? undefined
          : mark.pieces.find(
              (p) =>
                !p.erased &&
                !p.removed &&
                !p.lost &&
                typeof p.page === "number" &&
                (p.box || (!mark.lang && Array.isArray(p.rects) && p.rects.length > 0)),
            );
      const asked = useTranslationStore.getState().reveal?.n;
      let toPage = false;
      let renderedAt: number | null = null;
      let timer: ReturnType<typeof setInterval> | undefined;
      // What scrolls, once the mark is there to glide to.
      let glider: Element | null = null;
      const hands = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
      const request = {
        markId,
        gliding: () => glider && glidingTo(glider, markId),
        stop: () => {
          if (glider) stopGlide(glider, markId);
          clearInterval(timer);
          clearTimeout(first);
          for (const type of hands) root.removeEventListener(type, request.stop);
          if (quiet.current === request) quiet.current = null;
        },
      };
      const tick = () => {
        const view = useCanvasStore.getState().readerView;
        const elsewhere = view !== null && (view.paperId !== paperId || view.kind !== "pdf");
        const reveal = useTranslationStore.getState().reveal;
        if (elsewhere || (reveal && reveal.n !== asked) || Date.now() >= until) return request.stop();
        const el = drawnEls(markId)[0];
        if (el) {
          // Kept while it glides, so what ends it stops the glide too.
          clearInterval(timer);
          const scroller = verticalScroller(el);
          glider = scroller;
          if (!scroller) request.stop();
          if (glidingTo(scroller, markId)) return;
          scrollIntoViewStable(el, "smooth", {
            scroller,
            reduced: prefersReducedMotion(),
            key: markId,
            // A restyle on the way draws it again.
            live: () => drawnEls(markId)[0] ?? null,
          });
          return;
        }
        if (!place) return request.stop();
        const page = pageEl(place.page!);
        if (page && !toPage) {
          toPage = true;
          scrollWithin(page, { block: "start", behavior: "auto" });
        }
        if (renderedAt === null && pageRendered(page)) renderedAt = Date.now();
        if (renderedAt !== null && Date.now() - renderedAt >= NOT_HERE_MS) request.stop();
      };
      quiet.current = request;
      // The user's own scroll (or anything else done here) comes first.
      for (const type of hands) root.addEventListener(type, request.stop, { passive: true });
      // Once its new drawing is there.
      const first = setTimeout(() => {
        timer = setInterval(tick, 150);
        tick();
      }, 0);
    },
    [paperId, readerRef, pageEl, drawnEls],
  );
  useEffect(() => () => quiet.current?.stop(), [paperId]);

  // Where each mark is on screen, for the note card's arrow.
  const movedListeners = useRef(new Set<() => void>());
  const marksMoved = useCallback(() => movedListeners.current.forEach((f) => f()), []);
  useEffect(() => {
    if (paperId === null) return;
    return registerMarkAnchors(paperId, {
      kind: "pdf",
      viewport: () => readerRef.current?.getBoundingClientRect() ?? null,
      scrollTo,
      stopScrollTo: (markId) => {
        if (quiet.current?.markId === markId) quiet.current.stop();
      },
      find: (markId) => {
        const root = readerRef.current;
        if (!root) return null;
        return {
          rects: drawnEls(markId).map((el) => el.getBoundingClientRect()),
          viewport: root.getBoundingClientRect(),
        };
      },
      subscribe: (onMove) => {
        // Scrolling, the reader's box resizing, and a page drawing its marks
        // again (a re-render on zoom or width change).
        const root = readerRef.current;
        root?.addEventListener("scroll", onMove, { passive: true });
        const ro = root && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onMove) : null;
        if (root) ro?.observe(root);
        movedListeners.current.add(onMove);
        return () => {
          root?.removeEventListener("scroll", onMove);
          ro?.disconnect();
          movedListeners.current.delete(onMove);
        };
      },
    });
  }, [paperId, readerRef, scrollTo, drawnEls]);

  // Asked to show a mark (a source chip, My marks, a jumper): scroll to it
  // and flash it. A mark on a translation is the translation layer's; one
  // this view doesn't draw (made in the HTML, its text not found here) is
  // tried in the HTML view.
  const reveal = useTranslationStore((s) => s.reveal);
  const onScreen = useCanvasStore(
    (s) => s.readerView === null || (s.readerView.paperId === paperId && s.readerView.kind === "pdf"),
  );
  useEffect(() => {
    if (!reveal || paperId === null || reveal.paperId !== paperId || !onScreen) return;
    const known = useMarksStore.getState().marksByPaper[paperId]?.find((m) => m.id === reveal.markId);
    if (known?.lang) return;
    useTranslationStore.getState().claimReveal(reveal.n);
    const started = Date.now();
    // When the page that should draw it has rendered (its text layer and
    // marks layer are there): only then does "not drawn" mean anything.
    let renderedAt: number | null = null;
    let toPage = false;
    const done = (): true => {
      useTranslationStore.getState().revealed(reveal.n);
      return true;
    };
    const tick = (): boolean => {
      const root = readerRef.current;
      const mark = useMarksStore.getState().marksByPaper[paperId]?.find((m) => m.id === reveal.markId);
      const el = root?.querySelector<HTMLElement>(
        `[data-pdf-marks] [data-mark="${CSS.escape(reveal.markId)}"]:not([data-leaving])`,
      );
      if (el) {
        // Never scrollIntoView here: it would also slide the reader's
        // overflow-hidden HTML/PDF track sideways (lib/scrollWithin).
        // Glide, re-measured each frame: page heights still estimated when
        // the jump started resolve mid-scroll (lib/findAndHighlight).
        scrollIntoViewStable(el, "smooth", { scroller: verticalScroller(el), reduced: prefersReducedMotion() });
        flash(reveal.markId);
        return done();
      }
      // Its page first: the page draws it once its text has laid out.
      const page = mark?.pieces.find((p) => typeof p.page === "number" && !p.erased && !p.removed)?.page;
      if (!toPage && mark?.view === "pdf" && typeof page === "number") {
        const pageNode = pageEl(page);
        if (pageNode) {
          scrollWithin(pageNode, { block: "start", behavior: "auto" });
          toPage = true;
        }
      }
      const host = mark?.view === "pdf" && typeof page === "number" ? pageEl(page) : root;
      if (renderedAt === null && mark && pageRendered(host)) {
        renderedAt = Date.now();
      }
      if (renderedAt === null) {
        // Still rendering (or its marks still loading): within reason.
        if (Date.now() - started < REVEAL_WAIT_MS) return false;
        if (mark) toast.message(tRef.current("marks.notFound", "This mark isn't drawn in the paper here."));
        return done();
      }
      if (Date.now() - renderedAt < NOT_HERE_MS) return false;
      // Drawn here it isn't. A passage may be found in the HTML; a box,
      // figure or equation made on a page is drawn on the page only.
      if (mark && reveal.fallback && isTextMark(mark)) {
        useCanvasStore.getState().requestReaderTab(paperId, "html");
        useTranslationStore.getState().requestReveal(paperId, reveal.markId);
        return done();
      }
      if (mark) toast.message(tRef.current("marks.notFound", "This mark isn't drawn in the paper here."));
      return done();
    };
    if (tick()) return;
    const timer = setInterval(() => {
      if (tick()) clearInterval(timer);
    }, 150);
    return () => clearInterval(timer);
  }, [reveal, paperId, onScreen, readerRef, pageEl, flash]);

  const { busy, save: saveMarks } = useMarkSave(paperId);
  /** Saves what a target marks: from the popover, or dropped from a drag
   * (`drop`: its place; null: the chat's destination, nothing opened). */
  const saveTarget = useCallback(
    async (cur: Target, style: MarkStyle | null, color: MarkColor | null, drop?: DropPlace | null): Promise<boolean> => {
      // A drop may come after the reader has left (another paper sprang
      // in): what it marks was read when the drag started.
      const where = drop ? { place: drop } : drop === null ? { openCard: false } : {};
      let ok: boolean;
      if (cur.type === "text") {
        ok = await saveMarks({
          kind: "text",
          style: style ?? "highlight",
          color,
          view: "pdf",
          ...where,
          groups: async () => {
            const r = await placeText(cur.fragments);
            if (!r) return null;
            return groupPieces(r.placed);
          },
        });
      } else if (cur.type === "translation") {
        const piece = cur.piece;
        ok = await saveMarks({
          kind: "text",
          style: style ?? "highlight",
          color,
          view: "pdf",
          ...where,
          groups: async () => {
            const at = await cardSection(piece);
            if (!at) return null;
            return [{ section: at.section, pieces: [piece], lang: piece.lang, source_ref: piece.source_ref }];
          },
        });
      } else if (cur.type === "object") {
        const b = cur.block;
        const piece = objectPiece(cur.kind, cur.page, b, blocksRef.current[cur.page] ?? NO_BLOCKS);
        ok = await saveMarks({
          kind: cur.kind,
          color,
          view: "pdf",
          ...where,
          groups: () => [{ section: b.section, pieces: [piece] }],
        });
      } else {
        // A box over most of an equation is that equation; else a region.
        // A result already in hand needs no fetch: a failed one must not
        // stop the colour click (the blocks cached with it are used).
        const blocks = cur.result
          ? [blocksRef.current[cur.page] ?? NO_BLOCKS]
          : await loadPages([cur.page]);
        const root = readerRef.current;
        if (!blocks || paperId === null || !root) return false;
        const pageBlocks = blocks[0]!;
        const base =
          cur.result ??
          boxMark({
            page: cur.page,
            box: cur.frac,
            blocks: pageBlocks,
            spans: cur.scanned ? [] : layerSpans(pageEl(cur.page) ?? root),
            scanned: cur.scanned,
          });
        ok = await saveMarks({
          kind: base.kind,
          openCard: false, // Box is a rapid tool
          color,
          view: "pdf",
          groups: async () => {
            // On a page without Marker blocks the box's words find its section.
            const placed = await locateBox(paperId, base, pageBlocks);
            return [{ section: placed.result.section, pieces: [placed.result.piece] }];
          },
        });
      }
      return ok;
    },
    [readerRef, saveMarks, loadPages, pageEl, blocksRef, placeText, cardSection, paperId],
  );
  const save = useCallback(
    async (style: MarkStyle | null, color: MarkColor | null) => {
      const cur = target;
      if (!cur || !(await saveTarget(cur, style, color))) return;
      if (cur.type === "text" || cur.type === "translation") window.getSelection()?.removeAllRanges();
      setTarget(null);
    },
    [target, saveTarget],
  );

  // H5b.1 drag to note: a press on the selected words, or on a figure,
  // that moves drags it into a note (`markDrag/controller`), as in the
  // HTML reader. The mark is drawn in the remembered style and the pen's
  // colour. The pages are in this document: no frame.
  const saveTargetRef = useRef(saveTarget);
  useEffect(() => {
    saveTargetRef.current = saveTarget;
  }, [saveTarget]);
  useEffect(() => {
    const root = readerRef.current;
    if (paperId === null || !root) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary || penRef.current || boxOnRef.current) return;
      const el = e.target instanceof Element ? e.target : null;
      // A corner button, a 文 marker: their own.
      if (!el || !root.contains(el) || el.closest("button, a, input, textarea, [contenteditable=true]")) return;
      const sel = window.getSelection();
      const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      const inSel =
        range !== null &&
        root.contains(range.commonAncestorContainer) &&
        Array.from(range.getClientRects()).some(
          (r) => e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2,
        );
      let grabbed: Target;
      let quote: string;
      let image: string | null = null;
      let rect: () => DOMRect | null;
      if (range && inSel) {
        const fragments = selectionFragments(range, root);
        const pieces = piecesFromFragments(fragments, blocksRef.current);
        // As the mark will read: the text layer's line breaks are no
        // characters, so the pieces' words, not the range's text.
        quote = pieces
          .map((p) => p.quote)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (!pieces.length || pieces.length > MAX_MARK_PARAGRAPHS || !quote) return;
        const captured = range.cloneRange();
        grabbed = { type: "text", range: captured, fragments, keyboard: false, box: NO_BOX };
        rect = () => {
          const r = captured.getBoundingClientRect();
          return new DOMRect(r.left, r.top, r.width, Math.min(r.height, 60));
        };
      } else {
        const pageNode = el.closest<HTMLElement>(PAGE);
        if (!pageNode) return;
        const page = Number(pageNode.dataset.pageNumber) - 1;
        const list = blocksRef.current[page] ?? NO_BLOCKS;
        const pr = pageNode.getBoundingClientRect();
        const x = (e.clientX - pr.left) / (pr.width || 1);
        const y = (e.clientY - pr.top) / (pr.height || 1);
        const fig = list.find(
          (b) => FIGURE_TYPES.has(b.type) && x >= b.box[0] && x <= b.box[2] && y >= b.box[1] && y <= b.box[3],
        );
        if (!fig) return;
        quote = captionFor(list, fig).slice(0, 60);
        image = figureImage(pageNode, fig.box);
        grabbed = { type: "object", kind: "figure", page, block: fig, box: NO_BOX };
        rect = () => {
          const node = pageEl(page);
          if (!node) return null;
          const c = fracToClient(fig.box, node.getBoundingClientRect());
          return new DOMRect(c.left, c.top, c.right - c.left, Math.min(c.bottom - c.top, 60));
        };
      }
      // Keep the selection (no new one starts) and no native drag.
      e.preventDefault();
      setTarget(null);
      const marks = useMarksStore.getState();
      const style = grabbed.type === "text" ? marks.markStyle : null;
      const color = marks.penColor;
      armMarkDrag(
        {
          kind: grabbed.type === "text" ? "text" : "figure",
          paperId,
          quote,
          image,
          color,
          sourceRect: rect,
          drop: async (place) => {
            const ok = await saveTargetRef.current(grabbed, style, color, place);
            if (ok && grabbed.type === "text") clearIfStill(document, grabbed.range);
            return ok;
          },
          done: ({ clicked }) => {
            // A click on the selection (no drag) lets it go, as a click does.
            if (clicked && grabbed.type === "text") window.getSelection()?.removeAllRanges();
          },
        },
        e,
        null,
      );
    };
    root.addEventListener("pointerdown", onPointerDown, true);
    return () => root.removeEventListener("pointerdown", onPointerDown, true);
  }, [paperId, readerRef, blocksRef, pageEl]);

  const ctx = useMemo<PdfMarksApi | null>(
    () =>
      paperId === null
        ? null
        : {
            paperId,
            marks,
            colors,
            visible,
            focusIds,
            boxOn,
            blocks,
            loadBlocks,
            hot,
            setHot,
            flashId,
            pen,
            openMark,
            marksMoved,
            erasePiece: penTools.erase,
            penObject: penTools.object,
            openObject,
            openBox,
            pendingBox: target?.type === "box" ? { page: target.page, frac: target.frac } : null,
            trMarks,
            gone,
            flash,
            cardShown,
            setCardShown,
            openCard,
          },
    [
      paperId,
      marks,
      colors,
      visible,
      focusIds,
      boxOn,
      blocks,
      loadBlocks,
      hot,
      setHot,
      flashId,
      pen,
      openMark,
      marksMoved,
      penTools.erase,
      penTools.object,
      openObject,
      openBox,
      target,
      trMarks,
      gone,
      flash,
      cardShown,
      setCardShown,
      openCard,
    ],
  );

  const popoverTarget =
    target?.type === "object"
      ? target.kind
      : target?.type === "box"
        ? target.result?.kind === "equation"
          ? "equation"
          : "box"
        : "selection";
  const popover =
    paperId === null ? null : (
      <MarkPopover
        open={target !== null}
        anchor={target?.box ?? null}
        bounds={target?.type === "translation" ? { width: window.innerWidth, height: window.innerHeight } : bounds}
        fixed={target?.type === "translation"}
        colors={colors}
        busy={busy}
        target={popoverTarget}
        autoFocus={target?.type === "text" || target?.type === "translation" ? target.keyboard : false}
        destinationPaperId={paperId}
        onMark={(style, c) => void save(style, c)}
        onClose={(opts) => {
          setTarget(null);
          if (opts?.returnFocus) readerRef.current?.focus();
        }}
      />
    );

  return { ctx, popover };
}

