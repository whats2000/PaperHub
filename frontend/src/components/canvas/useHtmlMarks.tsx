/** Marks in the HTML reader (Plan H5b.1): draws the paper's marks over the
 * loaded document and turns a selection into a mark through the popover
 * under it; a figure or a display equation is marked whole from the button
 * at its corner. With the highlighter on, a drag marks at once in the pen
 * colour (joining the pen session's mark in the same paragraph), a click on
 * a figure or display equation marks it whole, and a click on a mark erases
 * the piece under it. A selection (or stroke) on the translation under a
 * paragraph marks the translated words (`lib/marks/translationMarks.ts`);
 * a click on a mark opens its block in the visible notes pane, else its note
 * card (a 文 marker: translation turns on to show it, or its card), and a
 * request to show a mark (`reveal`) scrolls to it and flashes it — in the
 * PDF view instead when it isn't drawn here. Returns the popover and the
 * corner buttons to render over the iframe. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { MarkPopover, type SelectionBox } from "@/components/canvas/MarkPopover";
import { ObjectMarkButton } from "@/components/canvas/ObjectMarkButton";
import { armMarkDrag, type DropPlace } from "@/components/canvas/markDrag/controller";
import { useMarkSave, usePenSave, type MarkGroup } from "@/components/canvas/useMarkSave";
import {
  groupBySection,
  selectionToPieces,
  selectionToPlacedPieces,
  type ChunkMap,
  type HtmlPiece,
} from "@/lib/marks/anchor";
import { MAX_MARK_PARAGRAPHS } from "@/lib/marks/limits";
import { attachHtmlMarks, figureImage, markableObjects, type HtmlMarksHandle, type HtmlObject } from "@/lib/marks/htmlMarks";
import { clearIfStill, htmlPlace, translationPlace } from "@/lib/marks/pieces";
import {
  inTranslation,
  TR_BOX,
  translationSelection,
  translationUnder,
  type PlacedTranslationPiece,
} from "@/lib/marks/translationMarks";
import { startRetarget } from "@/lib/marks/retarget";
import { colorLabel } from "@/components/notes/blocks/markProps";
import { STYLE_NAME } from "@/lib/marks/palette";
import { collapseTranslation, extractBlocks, renderTranslation, TR_LANG_ATTR } from "@/lib/htmlTranslation";
import { translateBlocks } from "@/lib/api";
import { alignFirst, alignTranslations } from "@/lib/translationAlign";
import { sameLanguage } from "@/lib/language";
import { useTrWordsStore, wordsGone } from "@/lib/marks/trWords";
import { trManyLabel, trMarkerLabel } from "@/components/canvas/trMarkerLabel";
import { TrChangedList, type ListAnchor } from "@/components/canvas/TrChangedList";
import { forwardMark, useTrManyStore } from "@/store/trMany";
import {
  explainUnshown,
  REVEAL_EVERY_MS,
  REVEAL_SETTLE_MS,
  REVEAL_WAIT_MS,
  useTranslationStore,
} from "@/store/translation";
import { hasOpenLayer } from "@/lib/openLayer";
import { rangeBox, rangeRects } from "@/lib/rangeRects";
import { useCanvasStore } from "@/store/canvas";
import { activateMark, activateMarker, hoverMark, registerMarkAnchors, useMarkNavStore } from "@/store/markNav";
import { marksChanged, undoKey, useMarkFocusIds, useMarksStore } from "@/store/marks";
import type { Mark, MarkColor, MarkStyle, TrNow } from "@/types/notes";

const NO_MARKS: Mark[] = [];
/** The one "moved onto the new translation · Undo" toast. */
const MOVED_TOAST = "tr-many-moved";
let movedToastShown = false;

interface Selected {
  /** The document it was made in (a new document drops it). */
  doc: Document;
  range: Range;
  box: SelectionBox;
  pieces: HtmlPiece[];
  /** Made from the keyboard: the popover takes focus. */
  keyboard: boolean;
  /** A figure or equation taken whole (its corner button). */
  object?: HtmlObject;
}


/** A translation selection as marks: one per translated paragraph. */
function translationGroups(placed: PlacedTranslationPiece[]): MarkGroup[] {
  return placed.map(({ piece, section }) => ({ section, pieces: [piece], lang: piece.lang, source_ref: piece.source_ref }));
}

/** A selection holding no translated words, or a paragraph not tied to
 * the paper's text (no chunk): it can't be marked. */
const untied = (placed: readonly PlacedTranslationPiece[]) => placed.some((p) => p.piece.chunk_start === null);

/** What a selection marks: the paper's own text it holds and the translated
 * words it holds (a selection from a paragraph into its translation is
 * both; no words are dropped). */
function selectionParts(doc: Document, range: Range, chunks: ChunkMap | null) {
  return { original: selectionToPieces(doc, range, chunks), translated: translationSelection(doc, range, chunks) };
}

/** How long a reader looks for a mark it was asked to show before it tries
 * the paper's other view. */
const NOT_HERE_MS = 1500;
/** ... and before it says it can't (no other view to try). */
const GIVE_UP_MS = 6000;

/** How long a corner button stays after the pointer leaves its object. */
const OBJECT_HIDE_MS = 120;

interface PlacedObject {
  obj: HtmlObject;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface MathJaxStartup {
  MathJax?: { startup?: { promise?: Promise<unknown> } };
}

/** The paper's figures and display equations in view, placed in the
 * iframe's coordinates, and which one the pointer is over. */
function useHtmlObjects(doc: Document | null, enabled: boolean) {
  // Placed for one document: another document starts with none.
  const [placed, setPlaced] = useState<{ doc: Document; list: PlacedObject[] } | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !doc?.body) return;
    const win = doc.defaultView;
    let list = markableObjects(doc);
    const place = () => {
      const height = win?.innerHeight || Infinity;
      setPlaced({
        doc,
        list: list
          .map((obj) => {
            const r = obj.el.getBoundingClientRect();
            return { obj, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          })
          .filter((p) => p.right > p.left && p.bottom > p.top && p.bottom > 0 && p.top < height),
      });
    };
    let frame = 0;
    const schedule = () => {
      if (frame || !win) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const onMove = (e: MouseEvent) => {
      // The document's own Node (an iframe has its own globals).
      const target = e.target as Node | null;
      const hit = target ? list.find((o) => o.el.contains(target)) : undefined;
      clearTimeout(hideTimer);
      if (hit) setHovered(hit.key);
      else hideTimer = setTimeout(() => setHovered(null), OBJECT_HIDE_MS);
    };
    const onLeave = () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setHovered(null), OBJECT_HIDE_MS);
    };
    place();
    // MathJax typesets display math after load: find the objects again.
    void (win as (Window & MathJaxStartup) | null)?.MathJax?.startup?.promise
      ?.then(() => {
        list = markableObjects(doc);
        schedule();
      })
      .catch(() => undefined);
    win?.addEventListener("scroll", schedule, { passive: true });
    win?.addEventListener("resize", schedule);
    // A figure placed before its image loaded had no box and got no button:
    // place again when anything in the paper loads (load does not bubble,
    // so capture) or the page's layout changes size (fonts, MathJax).
    doc.addEventListener("load", schedule, true);
    const layout = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    layout?.observe(doc.body);
    doc.addEventListener("mousemove", onMove);
    doc.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      clearTimeout(hideTimer);
      if (frame && win) win.cancelAnimationFrame(frame);
      layout?.disconnect();
      doc.removeEventListener("load", schedule, true);
      win?.removeEventListener("scroll", schedule);
      win?.removeEventListener("resize", schedule);
      doc.removeEventListener("mousemove", onMove);
      doc.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, [doc, enabled]);
  return { placed: enabled && placed?.doc === doc ? placed.list : [], hovered };
}

/** The chunk of the last `phchunk` span before an element. */
function chunkBefore(el: Element, map: ChunkMap): number | null {
  let found: number | null = null;
  for (const span of Array.from(el.ownerDocument.querySelectorAll('span[id^="phchunk-"]'))) {
    if (!(span.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    found = map.byDom.get(span.id)?.id ?? found;
  }
  return found;
}

/** The one piece of a figure or equation taken whole: its caption or TeX
 * as the quote (anchored like a passage), and its figure id or LaTeX (the
 * paper's own source, not a model's transcription). */
function objectPiece(doc: Document, obj: HtmlObject, map: ChunkMap): HtmlPiece | null {
  const range = doc.createRange();
  range.selectNode(obj.el);
  const pieces = selectionToPieces(doc, range, map);
  if (obj.kind === "equation") {
    const p = pieces[0];
    if (!p || p.chunk_start === null) return null;
    return { ...p, latex: p.quote.replace(/^\$|\$$/g, ""), latex_from: "source" };
  }
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  const chunk = first?.chunk_start ?? chunkBefore(obj.el, map);
  if (chunk === null) return null;
  return {
    quote: pieces.map((p) => p.quote).join(" "),
    chunk_start: chunk,
    chunk_end: last?.chunk_end ?? chunk,
    prefix: first?.prefix ?? "",
    suffix: last?.suffix ?? "",
    figure_id: obj.figureId,
  };
}

/** A figure or equation taken whole, as the one group it files under
 * (null: not tied to the paper's text). */
function objectGroup(doc: Document, obj: HtmlObject, map: ChunkMap): MarkGroup | null {
  const piece = objectPiece(doc, obj, map);
  if (!piece) return null;
  const section = (piece.chunk_start !== null && map.byId.get(piece.chunk_start)?.section) || null;
  return { section, pieces: [piece] };
}

function boxOf(range: Range): SelectionBox {
  const r = rangeBox(range);
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
}

export function useHtmlMarks({
  paperId,
  doc,
  isDark,
}: {
  /** Null turns marks off (the standalone reader). */
  paperId: number | null;
  /** The loaded paper document (null until it has loaded). */
  doc: Document | null;
  isDark: boolean;
}): ReactNode {
  const { t } = useTranslation("notes");
  const marks = useMarksStore((s) => (paperId === null ? NO_MARKS : (s.marksByPaper[paperId] ?? NO_MARKS)));
  const chunks = useMarksStore((s) => (paperId === null ? null : (s.chunksByPaper[paperId] ?? null)));
  const colors = useMarksStore((s) => s.colors);
  const visible = useMarksStore((s) => s.showMarks);
  const loadPaper = useMarksStore((s) => s.loadPaper);
  const loadColors = useMarksStore((s) => s.loadColors);
  const ensureChunks = useMarksStore((s) => s.ensureChunks);
  const penOn = useMarksStore((s) => s.penOn);
  const penColor = useMarksStore((s) => s.penColor);
  const pen = paperId !== null && penOn ? penColor : null;
  const focusIds = useMarkFocusIds(paperId);
  // The language of the translations under the paragraphs (null: off).
  const translation = useTranslationStore((s) => (paperId !== null && s.enabledByPaper[paperId] ? s.language : null));
  // Whether translated words are gone (it can be judged elsewhere).
  const trWords = useTrWordsStore((s) => s.seen);
  // The mark brought forward on its paragraph: a list row, one opened from
  // a note a moment ago, the one being moved, else the open card's.
  const cardMark = useMarkNavStore((s) => (s.card && s.card.paperId === paperId ? s.card.markId : null));
  const forward = useTrManyStore((s) => (paperId === null ? null : forwardMark(s, paperId, cardMark)));
  const list = useTrManyStore((s) => (s.list && s.list.paperId === paperId ? s.list : null));

  useEffect(() => {
    if (paperId === null) return;
    void loadPaper(paperId).catch(() => undefined);
    void loadColors();
  }, [paperId, loadPaper, loadColors]);

  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const latest = useRef({ marks, chunks, paperId, pen });
  useEffect(() => {
    latest.current = { marks, chunks, paperId, pen };
  }, [marks, chunks, paperId, pen]);

  // The overlay, one per loaded document.
  const handleRef = useRef<HtmlMarksHandle | null>(null);
  useEffect(() => {
    if (paperId === null || !doc?.body) return;
    const handle = attachHtmlMarks(doc, {
      marks: [],
      colors: [],
      chunks: null,
      visible: true,
      focusIds: null,
      dark: false,
      // A click opens the mark's block in the visible notes pane, else its
      // note card. With the highlighter on, it erases the piece under it.
      onClick: (markId, piece) => {
        const { paperId: pid, pen: penNow } = latest.current;
        if (penNow && piece !== null) {
          void useMarksStore.getState().erase(markId, piece);
          return;
        }
        handleRef.current?.flash(markId, false);
        if (pid !== null) activateMark(pid, markId);
      },
      // A mark on a translation not on screen: translation turns on to show
      // it. On the original it is there: as a click on it.
      onMarker: (markId) => {
        const { paperId: pid, marks: list } = latest.current;
        const mark = list.find((m) => m.id === markId);
        if (mark && wordsGone(mark)) handleRef.current?.flash(markId, false);
        if (pid !== null) activateMarker(pid, markId);
      },
      onHover: (markId) => hoverMark(markId),
      // The 文 of several marks on a paragraph (or those marks): their list;
      // pressed again, it closes.
      onMarkers: (ids, { keyboard }) => {
        const { paperId: pid } = latest.current;
        if (pid === null) return;
        const tm = useTrManyStore.getState();
        if (tm.list?.paperId === pid && tm.list.ids.join() === ids.join()) {
          tm.closeList();
          return;
        }
        useMarkNavStore.getState().closeCard();
        tm.openList(pid, ids, keyboard);
      },
      markersLabel: (n) => trManyLabel(tRef.current, n),
      markerLabel: (m, changed) => trMarkerLabel(tRef.current, m.lang, changed).name,
      markerTitle: (m, changed) => trMarkerLabel(tRef.current, m.lang, changed).title,
    });
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
      handle.detach();
    };
  }, [doc, paperId]);
  useEffect(() => {
    handleRef.current?.update({ marks, colors, chunks, visible, focusIds, dark: isDark, pen, translation, forward });
  }, [doc, marks, colors, chunks, visible, focusIds, isDark, pen, translation, trWords, forward]);

  // Where each mark is on screen (the note card points at it), in the
  // window's coordinates; and the card closes on a click elsewhere in the
  // paper (a click on a mark is the overlay's) or on Escape.
  useEffect(() => {
    if (paperId === null || !doc?.body) return;
    const win = doc.defaultView;
    const frame = win?.frameElement ?? null;
    const off = registerMarkAnchors(paperId, {
      kind: "html",
      viewport: () => frame?.getBoundingClientRect() ?? null,
      scrollTo: (markId) => handleRef.current?.scrollTo(markId),
      find: (markId) => {
        const handle = handleRef.current;
        if (!handle || !frame) return null;
        const at = frame.getBoundingClientRect();
        const rects = handle.rects(markId).map((r) => ({
          top: r.top + at.top,
          bottom: r.bottom + at.top,
          left: r.left + at.left,
          right: r.right + at.left,
          width: r.width,
          height: r.height,
        }));
        return { rects, viewport: at };
      },
      subscribe: (onMove) => {
        // Scrolling the paper, and the reader's box resizing (a divider
        // drag, the notes pane opening).
        win?.addEventListener("scroll", onMove, { passive: true });
        const ro = frame && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onMove) : null;
        if (frame) ro?.observe(frame);
        return () => {
          win?.removeEventListener("scroll", onMove);
          ro?.disconnect();
        };
      },
    });
    const ours = () => useMarkNavStore.getState().card?.paperId === paperId;
    const onPress = (e: PointerEvent) => {
      const open = useTrManyStore.getState().list;
      if (open?.paperId !== paperId) return;
      // 文 takes no pointer events (it is hit-tested): by where it is.
      const inside = (r: DOMRect | null | undefined) =>
        !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      const handle = handleRef.current;
      if (inside(handle?.markerRect(open.ids[0]!)) || inside(handle?.paragraphRect(open.ids[0]!))) return;
      useTrManyStore.getState().closeList();
    };
    doc.addEventListener("pointerdown", onPress, true);
    const onClick = (e: MouseEvent) => {
      if (!e.defaultPrevented && ours()) useMarkNavStore.getState().closeCard();
    };
    const onKey = (e: KeyboardEvent) => {
      // The list of a paragraph's marks: Esc in the paper goes back to its 文.
      const list = useTrManyStore.getState().list;
      if (e.key === "Escape" && !e.defaultPrevented && list?.paperId === paperId) {
        e.preventDefault();
        useTrManyStore.getState().closeList();
        handleRef.current?.focusMarker(list.ids[0]!);
        return;
      }
      if (e.key === "Escape" && !e.defaultPrevented && ours()) {
        e.preventDefault();
        useMarkNavStore.getState().closeCard();
      }
    };
    doc.addEventListener("click", onClick);
    // Before the reader's own Escape (the pen), on the way down.
    doc.addEventListener("keydown", onKey, true);
    // The paper is its own document: its keys never reach the app's window,
    // so Ctrl+Z after a click on the paper is heard here.
    doc.addEventListener("keydown", undoKey);
    return () => {
      off();
      doc.removeEventListener("pointerdown", onPress, true);
      doc.removeEventListener("click", onClick);
      doc.removeEventListener("keydown", undoKey);
      doc.removeEventListener("keydown", onKey, true);
    };
  }, [doc, paperId]);

  // Asked to show a mark (its 文 marker, a note's source chip): scroll to
  // it and flash it — its words once their translation has loaded.
  const reveal = useTranslationStore((s) => s.reveal);
  // Only the view on screen shows it (the HTML stays mounted behind the
  // PDF tab).
  const onScreen = useCanvasStore(
    (s) => s.readerView === null || (s.readerView.paperId === paperId && s.readerView.kind === "html"),
  );
  useEffect(() => {
    if (!reveal || reveal.paperId !== paperId || !doc || !onScreen) return;
    // This reader shows it: the request is not dropped as unclaimed.
    useTranslationStore.getState().claimReveal(reveal.n);
    const started = Date.now();
    let scrolled = false;
    const done = (): true => {
      useTranslationStore.getState().revealed(reveal.n);
      return true;
    };
    const tick = (): boolean => {
      const handle = handleRef.current;
      const as = handle?.shownAs(reveal.markId) ?? null;
      if (as === "text" && handle!.flash(reveal.markId)) return done();
      const reason = handle?.markerReason(reveal.markId) ?? null;
      // Its words are gone: the original, once no translation on its way
      // can still bring them back.
      if (as === "original") {
        if (reason === "loading" && Date.now() - started < REVEAL_SETTLE_MS) {
          if (!scrolled) handle!.scrollTo(reveal.markId);
          scrolled = true;
          return false;
        }
        handle!.flash(reveal.markId);
        useTrManyStore.getState().flashForward(reveal.markId);
        explainUnshown(reveal.markId, "original");
        return done();
      }
      // The marker's paragraph first: its translation loads once in view.
      if (as === "marker" && !scrolled) scrolled = handle!.flash(reveal.markId);
      const mark = latest.current.marks.find((m) => m.id === reveal.markId);
      // Not drawn here (made in the PDF view, its text not found in the
      // HTML): the PDF view, once.
      if (as === null && mark && !mark.lang && reveal.fallback && Date.now() - started >= NOT_HERE_MS) {
        useCanvasStore.getState().requestReaderTab(reveal.paperId, "pdf");
        useTranslationStore.getState().requestReveal(reveal.paperId, reveal.markId);
        return done();
      }
      if (as === null && mark && !mark.lang && !reveal.fallback && Date.now() - started >= GIVE_UP_MS) {
        toast.message(tRef.current("marks.notFound", "This mark isn't drawn in the paper here."));
        return done();
      }
      // It can't be shown in the translation: say why.
      if (mark && reason === "unavailable") {
        explainUnshown(mark.id, reason);
        return done();
      }
      // Still on the way: wait for it, within reason.
      if (Date.now() - started >= REVEAL_WAIT_MS) {
        if (mark && as === "marker") explainUnshown(mark.id, "timeout");
        return done();
      }
      return false;
    };
    if (tick()) return;
    const timer = setInterval(() => {
      if (tick()) clearInterval(timer);
    }, REVEAL_EVERY_MS);
    return () => clearInterval(timer);
  }, [reveal, paperId, doc, onScreen]);

  // A selection opens the popover under it.
  const [selectedIn, setSelected] = useState<Selected | null>(null);
  const selected = selectedIn && selectedIn.doc === doc && paperId !== null ? selectedIn : null;
  // Turning the highlighter on closes the popover (strokes need none).
  const [seenPen, setSeenPen] = useState(pen);
  if (seenPen !== pen) {
    setSeenPen(pen);
    if (pen && selectedIn) setSelected(null);
  }
  // A selection left in the paper would show in the pen colour as if it
  // were marked: the pen starts with none.
  useEffect(() => {
    if (pen) doc?.getSelection()?.removeAllRanges();
  }, [pen, doc]);
  const penSave = usePenSave(paperId);
  const penSaveRef = useRef(penSave);
  useEffect(() => {
    penSaveRef.current = penSave;
  }, [penSave]);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (paperId === null || !doc?.body) return;
    const win = doc.defaultView;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let capped = "";
    /** A highlighter stroke: marked at once, no popover. */
    const stroke = (range: Range) => {
      const pid = paperId;
      const captured = range.cloneRange();
      penSaveRef.current({
        view: "html",
        pieces: async () => {
          let map;
          try {
            map = await useMarksStore.getState().ensureChunks(pid);
          } catch {
            toast.error(tRef.current("marks.anchorsFailed", "Couldn't load where this passage sits in the paper. Try again."));
            return null;
          }
          // Translated words file under the paragraph they translate and
          // never join a mark on the original.
          const tr = translationSelection(doc, captured, map);
          const placed = selectionToPlacedPieces(doc, captured, map);
          if (!placed.length && !tr.length) {
            toast.message(tRef.current("marks.noWords", "There are no words in this selection to mark."));
            return null;
          }
          if (untied(tr) || placed.some((p) => p.piece.chunk_start === null)) {
            toast.error(tRef.current("marks.noAnchor", "This passage isn't tied to the paper's text, so it can't be marked."));
            return null;
          }
          // A stroke never crosses a paragraph: one piece per paragraph,
          // each filed under its own section.
          return [
            ...placed.map(({ piece, block }) => ({
              piece,
              place: htmlPlace(block),
              section: (piece.chunk_start !== null && map.byId.get(piece.chunk_start)?.section) || null,
            })),
            ...tr.map(({ piece, block, section }) => ({
              piece,
              section,
              place: translationPlace(piece.lang, htmlPlace(block)),
            })),
          ];
        },
        done: (ok) => {
          if (ok) clearIfStill(doc, captured);
        },
      });
    };
    const read = (keyboard: boolean) => {
      clearTimeout(timer);
      // After the browser has settled the selection for this mouseup / key.
      timer = setTimeout(() => {
        const sel = doc.getSelection();
        const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
        const penNow = latest.current.pen;
        // Moving a mark onto the new translation: a selection picks words.
        if (useTrManyStore.getState().move?.paperId === paperId) return;
        // The highlighter marks what the pointer drags; a keyboard
        // selection waits for the pen to go off.
        if (penNow && keyboard) return;
        // The paper's own text and the translated words it holds.
        const parts = range ? selectionParts(doc, range, latest.current.chunks) : null;
        const pieces = parts ? [...parts.original, ...parts.translated.map((p) => p.piece)] : [];
        if (!range || !pieces.length) {
          setSelected(null);
          // A drag inside a translation still loading (or failed): say why
          // nothing can be marked, once per selection.
          if (range && !keyboard && inTranslation(range.commonAncestorContainer)) {
            toast.message(tRef.current("marks.noWords", "There are no words in this selection to mark."));
          }
          return;
        }
        if (pieces.length > MAX_MARK_PARAGRAPHS) {
          setSelected(null);
          const key = `${pieces.length}:${pieces[0]!.quote}`;
          // Only an attempt to mark (the highlighter) hears why; a select-all
          // to copy opens nothing and says nothing [user, 2026-11-19].
          if (penNow && key !== capped) {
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
        if (penNow) {
          stroke(range);
          return;
        }
        setBounds({ width: win?.innerWidth ?? 0, height: win?.innerHeight ?? 0 });
        setSelected({ doc, range: range.cloneRange(), box: boxOf(range), pieces, keyboard });
      }, 0);
    };
    const onMouseUp = () => read(false);
    const onDown = () => setSelected(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setSelected(null);
      // The reader's own Escape (focus in the paper) turns the pen off;
      // one a popover took, or one while a menu or dialog is open, is not
      // for the pen.
      if (latest.current.pen && !e.defaultPrevented && !hasOpenLayer()) useMarksStore.getState().setPen(false);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Escape") read(true);
    };
    // The popover follows its selection; scrolled out of view, it closes.
    const onScroll = () =>
      setSelected((cur) => {
        if (!cur) return cur;
        const box = boxOf(cur.range);
        const height = win?.innerHeight ?? 0;
        return box.bottom < 0 || box.top > height ? null : { ...cur, box };
      });
    doc.addEventListener("mouseup", onMouseUp);
    doc.addEventListener("mousedown", onDown);
    doc.addEventListener("keydown", onKeyDown);
    doc.addEventListener("keyup", onKeyUp);
    win?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      doc.removeEventListener("mouseup", onMouseUp);
      doc.removeEventListener("mousedown", onDown);
      doc.removeEventListener("keydown", onKeyDown);
      doc.removeEventListener("keyup", onKeyUp);
      win?.removeEventListener("scroll", onScroll);
    };
  }, [doc, paperId]);

  const { busy, save: saveMarks } = useMarkSave(paperId);
  /** Saves a selection (or an object taken whole): from the popover, or
   * dropped from a drag (`place`; null: the chat's destination, nothing
   * opened). */
  const saveSel = useCallback(
    async (
      selected: Pick<Selected, "range" | "object">,
      style: MarkStyle | null,
      color: MarkColor | null,
      drop?: DropPlace | null,
    ): Promise<boolean> => {
      if (paperId === null || !doc) return false;
      const obj = selected.object;
      return saveMarks({
        kind: obj ? obj.kind : "text",
        style: obj ? null : style,
        color,
        view: "html",
        ...(drop ? { place: drop } : drop === null ? { openCard: false } : {}),
        groups: async () => {
          // A mark needs its chunk ids and section: wait for them (or load
          // them again) rather than save it unanchored.
          let map;
          try {
            map = await ensureChunks(paperId);
          } catch {
            toast.error(t("marks.anchorsFailed", "Couldn't load where this passage sits in the paper. Try again."));
            return null;
          }
          if (obj) {
            const group = objectGroup(doc, obj, map);
            if (!group) {
              toast.error(t("marks.noAnchor", "This passage isn't tied to the paper's text, so it can't be marked."));
              return null;
            }
            return [group];
          }
          const { original, translated } = selectionParts(doc, selected.range, map);
          if (!original.length && !translated.length) {
            toast.message(t("marks.noWords", "There are no words in this selection to mark."));
            return null;
          }
          if (untied(translated) || original.some((p) => p.chunk_start === null)) {
            toast.error(t("marks.noAnchor", "This passage isn't tied to the paper's text, so it can't be marked."));
            return null;
          }
          // A selection across a section break: one mark per section; the
          // translated words, one mark per translated paragraph.
          return [...groupBySection(original, map), ...translationGroups(translated)];
        },
      });
    },
    [paperId, doc, ensureChunks, saveMarks, t],
  );
  const save = useCallback(
    async (style: MarkStyle | null, color: MarkColor | null) => {
      if (!selected || !doc) return;
      if (!(await saveSel(selected, style, color))) return;
      doc.getSelection()?.removeAllRanges();
      setSelected(null);
    },
    [selected, doc, saveSel],
  );

  // H5b.1 drag to note: a press on the selected words, or on a figure,
  // that moves drags it into a note (`markDrag/controller`). The mark is
  // drawn in the remembered style and the pen's colour.
  const saveSelRef = useRef(saveSel);
  useEffect(() => {
    saveSelRef.current = saveSel;
  }, [saveSel]);
  useEffect(() => {
    if (paperId === null || !doc?.body) return;
    const frame = (doc.defaultView?.frameElement as HTMLIFrameElement | null) ?? null;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary || latest.current.pen) return;
      if (useTrManyStore.getState().move?.paperId === paperId) return;
      const target = e.target as Element | null;
      const sel = doc.getSelection();
      const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      const inSel =
        range !== null &&
        rangeRects(range).some(
          (r) => e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2,
        );
      const fig = inSel
        ? undefined
        : markableObjects(doc).find((o) => o.kind === "figure" && !!target && o.el.contains(target));
      if (!inSel && !fig) return;
      const captured = fig ? null : range!.cloneRange();
      const quote = fig
        ? (fig.el.querySelector("figcaption")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60)
        : captured!.toString().replace(/\s+/g, " ").trim();
      if (!quote && !fig) return;
      // Keep the selection (no new one starts) and no native text drag.
      e.preventDefault();
      setSelected(null);
      const marks = useMarksStore.getState();
      const style = fig ? null : marks.markStyle;
      const color = marks.penColor;
      const frameBox = () => frame?.getBoundingClientRect() ?? null;
      armMarkDrag(
        {
          kind: fig ? "figure" : "text",
          paperId,
          quote,
          image: fig ? (figureImage(fig.el)?.src ?? null) : null,
          color,
          sourceRect: () => {
            const f = frameBox();
            const r = (fig ? fig.el : captured!).getBoundingClientRect();
            return f ? new DOMRect(r.left + f.left, r.top + f.top, r.width, Math.min(r.height, 60)) : null;
          },
          drop: async (place) => {
            const ok = await saveSelRef.current(
              fig ? { range: doc.createRange(), object: fig } : { range: captured! },
              style,
              color,
              place,
            );
            if (ok && !fig) clearIfStill(doc, captured!);
            return ok;
          },
          done: ({ clicked }) => {
            // A click on the selection (no drag) lets it go, as a click does.
            if (clicked && !fig) doc.getSelection()?.removeAllRanges();
          },
        },
        e,
        frame,
      );
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    return () => doc.removeEventListener("pointerdown", onPointerDown, true);
  }, [doc, paperId]);

  // With the highlighter on, a click on a figure or display equation marks
  // it whole in the pen colour (a click on a mark is the overlay's: erase).
  useEffect(() => {
    if (paperId === null || !doc?.body || !pen) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const sel = doc.getSelection();
      if (sel && !sel.isCollapsed) return; // the end of a stroke
      const target = e.target as Node | null;
      const obj = target ? markableObjects(doc).find((o) => o.el.contains(target)) : undefined;
      if (!obj) return;
      // Not the figure's lightbox or a link as well.
      e.preventDefault();
      e.stopPropagation();
      penSaveRef.current({
        view: "html",
        kind: obj.kind,
        pieces: async () => {
          let map;
          try {
            map = await useMarksStore.getState().ensureChunks(paperId);
          } catch {
            toast.error(tRef.current("marks.anchorsFailed", "Couldn't load where this passage sits in the paper. Try again."));
            return null;
          }
          const group = objectGroup(doc, obj, map);
          if (!group) {
            toast.error(tRef.current("marks.noAnchor", "This passage isn't tied to the paper's text, so it can't be marked."));
            return null;
          }
          return [{ section: group.section, piece: group.pieces[0]!, place: null }];
        },
      });
    };
    doc.addEventListener("click", onClick, true);
    return () => doc.removeEventListener("click", onClick, true);
  }, [doc, paperId, pen]);

  // ---- moving a mark onto the new translation ------------------------
  const move = useTrManyStore((s) => (s.move && s.move.paperId === paperId ? s.move : null));
  useEffect(() => {
    if (!move || !doc?.body || !onScreen || paperId === null) return;
    const { markId, n } = move;
    const t = tRef.current;
    const finish = () => useTrManyStore.getState().endMove(n);
    const mark = latest.current.marks.find((m) => m.id === markId);
    const source = handleRef.current?.paragraphOf(markId) ?? null;
    const lang = mark?.lang;
    const unavailable = () =>
      toast.message(t("trMany.noTranslation", "This paragraph's translation isn't available, so the mark can't be moved onto it."));
    if (!mark || !lang || !source) {
      unavailable();
      finish();
      return;
    }
    const style: MarkStyle = mark.style ?? "highlight";
    const colors = useMarksStore.getState().colors;
    const label = mark.color ? colorLabel(mark.color, colors.find((c) => c.color === mark.color)?.name, t) : "";
    const trLabels = {
      pending: t("canvas:translation.pending", "Translating…"),
      unavailable: t("canvas:translation.unavailable", "Translation unavailable"),
      retry: t("canvas:translation.retry", "Retry"),
    };
    /** The paragraph's translation in the mark's language: the one on
     * screen (once it has loaded), else one opened for this paragraph. */
    const open = async (): Promise<{ box: HTMLElement; opened: boolean } | null> => {
      for (let waited = 0; ; waited += REVEAL_EVERY_MS) {
        const live = translationUnder(source, lang);
        if (live) return { box: live, opened: false };
        const next = source.nextElementSibling;
        const there = next?.matches(TR_BOX) && !next.hasAttribute("data-ph-tr-leaving") ? next : null;
        if (!there) break;
        // Another language's, or one that failed: not one to move it onto.
        if (!sameLanguage(there.getAttribute(TR_LANG_ATTR), lang) || there.getAttribute("data-ph-tr-state") === "unavailable") {
          unavailable();
          return null;
        }
        if (waited >= REVEAL_WAIT_MS) return null;
        await new Promise((r) => setTimeout(r, REVEAL_EVERY_MS));
      }
      const block = extractBlocks(doc).find((b) => b.el === source);
      if (!block) {
        unavailable();
        return null;
      }
      const box = renderTranslation(block, "pending", trLabels);
      box.setAttribute(TR_LANG_ATTR, lang);
      try {
        // As the paper's own translation does: a re-render may have
        // renumbered the paragraphs the cache is kept under, so the server
        // moves the cache (and the marks on it) along first.
        const send = alignFirst(translateBlocks, {
          paperId,
          blocks: extractBlocks(doc).map(({ key, text }) => ({ key, text })),
          align: alignTranslations,
          onMarks: (ids) => marksChanged(paperId, ids),
        });
        const res = await send({ paper_content_id: paperId, language: lang, blocks: [{ key: block.key, text: block.text }] });
        if (res.marks_changed?.length) marksChanged(paperId, res.marks_changed);
        const r = res.results.find((x) => x.key === block.key);
        if (r?.status !== "ok" || !r.text) throw new Error("unavailable");
        renderTranslation(block, r, trLabels).setAttribute(TR_LANG_ATTR, lang);
        return { box, opened: true };
      } catch {
        collapseTranslation(box);
        unavailable();
        return null;
      }
    };
    const before: TrNow | null = mark.pieces.find((p) => !p.erased && !p.removed && !p.lost && p.tr_now)?.tr_now ?? null;
    const ctl = startRetarget(doc, {
      source,
      mark,
      labels: {
        was: t("trMany.barWas", {
          defaultValue: "What you marked ({{label}} · {{style}}):",
          label,
          style: t(`marks.style.${style}`, STYLE_NAME[style]),
        }),
        hintSuggest: t(
          "trMany.hintSuggest",
          "The dashed box is the closest sentence, only a suggestion. Pick another one, or select words in the new translation with the mouse.",
        ),
        hintOwn: t("trMany.hintOwn", "Using the words you selected. You can select again."),
        prev: t("trMany.prev", "Previous sentence"),
        next: t("trMany.next", "Next sentence"),
        cancel: t("trMany.cancel", "Cancel"),
        here: t("trMany.here", "Mark here"),
        group: t("trMany.barLabel", "Mark it on the new translation"),
        loading: t("trMany.loading", "Loading the new translation…"),
        unavailable: t("trMany.noTranslation", "This paragraph's translation isn't available, so the mark can't be moved onto it."),
      },
      open,
      close: (box) => collapseTranslation(box),
      onCommit: async (now) => {
        const out = await useMarksStore.getState().moveWords(markId, now);
        if (!out) return false;
        movedToastShown = true;
        toast(t("trMany.moved", "Marked on the new translation"), {
          id: MOVED_TOAST,
          action: { label: t("trMany.undo", "Undo"), onClick: () => void useMarksStore.getState().moveWords(markId, before, { undo: true }) },
        });
        return true;
      },
      onEnd: (how) => {
        finish();
        // Cancelled: back to the paragraph's 文; moved: to what is left of it.
        if (!handleRef.current?.focusMarker(markId)) doc.defaultView?.focus();
        if (how === "commit") useMarkNavStore.getState().closeCard();
      },
    });
    return () => {
      ctl.cancel();
      finish();
    };
  }, [move, doc, onScreen, paperId]);
  // The 復原 of a move belongs to the marks it changed: another paper drops it.
  useEffect(
    () => () => {
      if (!movedToastShown) return;
      movedToastShown = false;
      toast.dismiss(MOVED_TOAST);
    },
    [paperId],
  );

  // ---- the list of a paragraph's changed marks ----------------------
  const listFirst = list?.ids[0] ?? null;
  const listAnchor = useCallback((): ListAnchor | null => {
    const frame = doc?.defaultView?.frameElement;
    const handle = handleRef.current;
    if (!frame || !handle || listFirst === null) return null;
    const at = frame.getBoundingClientRect();
    const m = handle.markerRect(listFirst);
    const p = handle.paragraphRect(listFirst);
    if (!m || !p) return null;
    const shift = (r: DOMRect) => ({ left: r.left + at.left, right: r.right + at.left, top: r.top + at.top, bottom: r.bottom + at.top });
    return { marker: shift(m), paragraph: shift(p), viewport: { left: at.left, right: at.right, top: at.top, bottom: at.bottom } };
  }, [doc, listFirst]);
  const listSubscribe = useCallback(
    (onMove: () => void) => {
      const win = doc?.defaultView;
      const frame = win?.frameElement ?? null;
      win?.addEventListener("scroll", onMove, { passive: true });
      window.addEventListener("resize", onMove);
      const ro = frame && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onMove) : null;
      if (frame) ro?.observe(frame);
      return () => {
        win?.removeEventListener("scroll", onMove);
        window.removeEventListener("resize", onMove);
        ro?.disconnect();
      };
    },
    [doc],
  );
  const listMarks = list ? list.ids.flatMap((id) => marks.filter((m) => m.id === id)) : NO_MARKS;

  const objects = useHtmlObjects(doc, paperId !== null);
  const [overButton, setOverButton] = useState<string | null>(null);
  const openObject = (obj: HtmlObject) => {
    if (!doc) return;
    const win = doc.defaultView;
    const range = doc.createRange();
    range.selectNode(obj.el);
    doc.getSelection()?.removeAllRanges();
    setBounds({ width: win?.innerWidth ?? 0, height: win?.innerHeight ?? 0 });
    const r = obj.el.getBoundingClientRect();
    setSelected({
      doc,
      range,
      box: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
      pieces: [],
      keyboard: false,
      object: obj,
    });
  };

  if (paperId === null) return null;
  return (
    <>
      {objects.placed.map(({ obj, top, right }) => (
        <ObjectMarkButton
          key={obj.key}
          kind={obj.kind}
          shown={objects.hovered === obj.key || overButton === obj.key}
          // The highlighter marks an object with a click on it instead.
          disabled={pen !== null}
          style={{
            left: right,
            top,
            transform: obj.kind === "figure" ? "translate(calc(-100% - 6px), 6px)" : "translate(-100%, calc(-100% - 2px))",
          }}
          onHoverChange={(over) => setOverButton(over ? obj.key : null)}
          onActivate={() => openObject(obj)}
        />
      ))}
      <TrChangedList
        open={list !== null && onScreen && listMarks.length > 0}
        marks={listMarks}
        keyboard={list?.keyboard ?? false}
        anchor={listAnchor}
        subscribe={listSubscribe}
        onOpen={(id) => {
          useTrManyStore.getState().closeList();
          activateMark(paperId, id);
        }}
        onHover={(id) => useTrManyStore.getState().setHovered(id)}
        onClose={({ back }) => {
          useTrManyStore.getState().closeList();
          if (back && listFirst !== null) handleRef.current?.focusMarker(listFirst);
        }}
      />
      <MarkPopover
        open={selected !== null}
        anchor={selected?.box ?? null}
        bounds={bounds}
        colors={colors}
        busy={busy}
        target={selected?.object?.kind ?? "selection"}
        autoFocus={selected?.keyboard ?? false}
        destinationPaperId={paperId}
        onMark={(style, c) => void save(style, c)}
        onClose={(opts) => {
          setSelected(null);
          // Escape from the popover: back to the reader, selection kept.
          if (opts?.returnFocus) doc?.defaultView?.focus();
        }}
      />
    </>
  );
}
