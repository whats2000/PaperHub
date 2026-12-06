/** The note card (Plan H5b.1): a click on a mark with the notes pane hidden
 * opens the paper's note at that mark in a card in the gutter left of the
 * reader, its arrow at the mark, always on screen (it docks to the reader's
 * edge when the mark scrolls away), stacked above the PDF translation card.
 *
 * The note of the section that quotes the mark is editable; the section's
 * other notes are folded to one line each ("Note 1 · 2 blocks · …", click to
 * open one). Only the clicked reference is tinted; every other reference is
 * a Show ↗ jumper that scrolls the paper to its mark and re-points the card.
 * The trash deletes the mark (Undo, then Delete again). Escape, a click
 * outside or the close button closes it: it shrinks back toward the mark. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Languages, NotebookPen, PanelRightOpen, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { MarkStylePill } from "@/components/canvas/MarkStylePill";
import { TrChangedNotice } from "@/components/canvas/TrMoveNotice";
import { NoteEditor } from "@/components/notes/NoteEditor";
import { TranslationKept } from "@/components/notes/TranslationChanged";
import { langShort, sameName, sectionLabel, whereLabel } from "@/components/notes/blocks/markProps";
import { SourceChip } from "@/components/notes/blocks/PaperRefFrame";
import { partsOfNote, type Part } from "@/components/notes/parts";
import { readLook, useWordsState } from "@/hooks/useMarkLook";
import { usePresence } from "@/hooks/usePresence";
import { CARD_EDGE, NOTE_MIN_SIDE_PX, placeCard, type CardPlacement } from "@/lib/cardPlacement";
import { sameLanguage } from "@/lib/language";
import { markInNote, noteBlockOfMark } from "@/lib/marks/cites";
import { sectionOf, shortTitle } from "@/lib/marks/destination";
import { KNOB } from "@/lib/marks/wordPicker";
import { prefersReducedMotion } from "@/lib/motion";
import { ringBlock } from "@/lib/notes/reveal";
import { readerTrackSliding } from "@/lib/readerTrack";
import { truncatedTitle } from "@/lib/truncatedTitle";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvas";
import {
  jumpToMark,
  openMarkInReader,
  markAnchor,
  onMarksMoved,
  readerViewport,
  useMarkNavStore,
  type ClientRect,
  type NoteCardTarget,
} from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useNotesPaneStore } from "@/store/notesPane";
import { useNotesStore } from "@/store/notes";
import { useTranslationStore } from "@/store/translation";
import { useTrManyStore } from "@/store/trMany";
import type { NoteBlock } from "@/types/notes";

/** The card's exit (it shrinks back toward the mark). */
const EXIT_MS = 150;
/** Gap between the card and the reader. */
const CARD_GAP = 12;
/** How long the card follows its mark frame by frame after it opens or
 * re-points (the reader is still scrolling there). */
const FOLLOW_MS = 1200;
/** A re-pointed card glides to its new mark. */
const GLIDE_MS = 200;
/** What else is part of the card: menus and toasts it opens, the
 * translation card it stacks with. A click there is not "outside". */
const NOT_OUTSIDE = [
  ".bn-container",
  ".bn-ui-container",
  "[data-base-ui-portal]",
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  "[data-sonner-toaster]",
].join(", ");
/** A layer inside the card that takes Escape first. */
const OWN_LAYER = '.bn-suggestion-menu, [role="menu"]:not([data-closed]), [role="listbox"]:not([data-closed])';

export function NoteCard() {
  const card = useMarkNavStore((s) => s.card);
  // The last target stays shown through the exit.
  const [last, setLast] = useState<NoteCardTarget | null>(card);
  if (card && card !== last) setLast(card);
  const { mounted, state } = usePresence(card !== null, EXIT_MS);
  if (!mounted || !last) return null;
  return <NoteCardBody target={last} open={card !== null} state={state} />;
}

interface SectionNotes {
  sectionKey: string | null;
  parts: Part<NoteBlock>[];
  /** The part quoting the mark. */
  index: number;
}

/** The notes (parts) of the section holding `blockId`. */
function sectionNotes(blocks: NoteBlock[], blockId: string): SectionNotes | null {
  const all = partsOfNote(blocks);
  const at = all.findIndex((p) => p.blocks.some((b) => b.id === blockId));
  if (at < 0) return null;
  // A section's first part starts at its heading; the next ones at dividers.
  let start = at;
  while (start > 0 && all[start]!.dividerId !== null) start--;
  let end = at + 1;
  while (end < all.length && all[end]!.dividerId !== null) end++;
  const parts = all.slice(start, end);
  const head = parts[0]?.blocks[0];
  return {
    // A heading's key, or (no heading) the section its marks quote.
    sectionKey: head?.type === "section" ? (head.section_key ?? null) : (parts[0]?.sectionKey ?? null),
    parts,
    index: at - start,
  };
}

/** Widest the card gets. */
const CARD_MAX_WIDTH = 460;

/** A card with no mark to point at: at the top of the gutter left of the
 * reader (inside the reader's top when the gutter is too narrow), with no
 * arrow; with no reader at all, at the window's top left. */
function dockedPlacement(v: ClientRect | null, cardHeight: number): CardPlacement {
  const base = { arrowX: 0, arrowY: 0, activeFragment: 0, scrollFraction: 0 };
  if (!v) {
    const width = Math.min(CARD_MAX_WIDTH, window.innerWidth - 2 * CARD_GAP);
    return { ...base, side: "left", top: CARD_GAP, left: CARD_GAP, width, maxHeight: window.innerHeight - 2 * CARD_GAP };
  }
  const gutter = v.left - 2 * CARD_GAP;
  const maxHeight = Math.max(0, v.bottom - v.top - 2 * CARD_EDGE);
  if (gutter >= NOTE_MIN_SIDE_PX) {
    const width = Math.min(CARD_MAX_WIDTH, gutter);
    return { ...base, side: "left", top: v.top + CARD_EDGE, left: v.left - CARD_GAP - width, width, maxHeight };
  }
  const width = Math.min(CARD_MAX_WIDTH, v.right - v.left - 2 * CARD_GAP);
  return {
    ...base,
    side: "below",
    top: v.top + CARD_EDGE,
    left: v.left + CARD_GAP,
    width,
    maxHeight: Math.min(maxHeight, Math.max(cardHeight, Math.floor((v.bottom - v.top) * 0.45))),
  };
}

/** A folded note's first words. */
function firstWords(part: Part<NoteBlock>): string {
  const b = part.blocks.find((x) => x.type !== "section" && x.text.trim());
  const text = b?.text.replace(/\s+/g, " ").trim() ?? "";
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

function NoteCardBody({ target, open, state }: { target: NoteCardTarget; open: boolean; state: "open" | "closed" }) {
  const { t } = useTranslation("notes");
  const { paperId, markId } = target;
  const mark = useMarksStore((s) => s.marksByPaper[paperId]?.find((m) => m.id === markId));
  const marksLoaded = useMarksStore((s) => s.marksByPaper[paperId] !== undefined);
  const byTarget = useNotesStore((s) => s.byTarget[`paper:${paperId}`]);
  const noteId = mark?.note_id ?? byTarget;
  const note = useNotesStore((s) => (noteId === undefined ? undefined : s.notes[noteId]));
  const closeCard = useMarkNavStore((s) => s.closeCard);
  const showPart = useMarkNavStore((s) => s.showPart);

  // The paper's note, loaded once.
  useEffect(() => {
    const notes = useNotesStore.getState();
    if (noteId === undefined) void notes.loadTarget("paper", paperId).catch(() => undefined);
    else if (!notes.notes[noteId]) void notes.loadNote(noteId).catch(() => undefined);
  }, [noteId, paperId]);

  // The mark deleted (here or elsewhere): nothing left to show.
  useEffect(() => {
    if (open && marksLoaded && !mark) closeCard();
  }, [open, marksLoaded, mark, closeCard]);

  const section = useMemo(
    // A mark in its note as an inline citation: the part holding the chip.
    () => (note && mark ? sectionNotes(note.blocks, noteBlockOfMark(note.blocks, mark)) : null),
    [note, mark],
  );
  const current = section ? (section.parts.find((p) => p.id === target.partId) ?? section.parts[section.index]) : null;
  const currentIndex = section && current ? section.parts.indexOf(current) : -1;

  // ---- placement ------------------------------------------------------
  const cardRef = useRef<HTMLDivElement>(null);
  const editorWrapRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CardPlacement | null>(null);
  // Not pointing at its mark: it isn't drawn on screen (not loaded yet,
  // shown only in the translation card, a page still rendering). The card
  // then docks at the top of the gutter with no arrow and says so.
  const [unplaced, setUnplaced] = useState(false);
  // The opening the card last pointed for: while a page re-renders and its
  // mark is briefly gone, the card keeps its place instead of docking.
  const anchoredN = useRef<number | null>(null);
  const setCardBox = useMarkNavStore((s) => s.setCardBox);
  const n = target.n;
  // A text mark shows its knobs above its start and below its end
  // (tr-replace): the card keeps clear of them.
  const knobs = mark?.kind === "text";
  const place = useCallback(() => {
    // The HTML/PDF track is sliding: a placed card stays where it is; the
    // follow loop places it once the slide ends.
    if (anchoredN.current !== null && readerTrackSliding()) return;
    const anchor = markAnchor(paperId, markId);
    if (!anchor) {
      if (anchoredN.current === n) return;
      setUnplaced(true);
      setPlacement(dockedPlacement(readerViewport(paperId), cardRef.current?.offsetHeight ?? 0));
      return;
    }
    const v = anchor.viewport;
    const placeBy = (paraRects: typeof anchor.rects) => placeCard({
      paraRects,
      viewport: { top: v.top, bottom: v.bottom },
      gutter: { left: CARD_GAP, right: v.left - CARD_GAP },
      cardHeight: cardRef.current?.offsetHeight ?? 0,
      reader: { left: v.left, right: v.right },
      // Always on screen: docked to the edge the mark left by.
      pinned: true,
      // Room to read and write: 30% of the window (280–400px), as tall as
      // the reader less a margin; never under 280px [user, 2026-11-19].
      sideWidth: Math.min(400, Math.max(NOTE_MIN_SIDE_PX, window.innerWidth * 0.3)),
      edge: 20,
      // Never on the text being read: beside the reader down to a 280px
      // gutter, else over or under the mark, whichever has more room
      // [user, 2026-11-19].
      minSideWidth: NOTE_MIN_SIDE_PX,
      roomierSide: true,
    });
    // Over or under the mark: clear of its knobs too (above its start,
    // below its end). Beside the reader it never covers them.
    const first = placeBy(anchor.rects);
    const next =
      knobs && first && first.side !== "left"
        ? (placeBy(anchor.rects.map((r) => ({ ...r, top: r.top - KNOB, bottom: r.bottom + KNOB, height: r.height + 2 * KNOB }))) ?? first)
        : first;
    if (next) {
      anchoredN.current = n;
      setUnplaced(false);
      setPlacement(next);
    }
  }, [paperId, markId, n, knobs]);

  // Follows the mark: frame by frame while the reader scrolls to it, then on
  // every scroll and resize.
  // A re-pointed card glides there for a moment (scroll tracking never does).
  const [seenN, setSeenN] = useState(target.n);
  const [glidingN, setGlidingN] = useState<number | null>(null);
  if (seenN !== target.n) {
    setSeenN(target.n);
    setGlidingN(target.n);
  }
  const glide = glidingN === target.n;
  useEffect(() => {
    if (glidingN === null) return;
    const timer = setTimeout(() => setGlidingN(null), GLIDE_MS);
    return () => clearTimeout(timer);
  }, [glidingN]);
  useLayoutEffect(() => {
    if (!open) return;
    place();
    const until = performance.now() + FOLLOW_MS;
    let frame = 0;
    const follow = () => {
      place();
      if (performance.now() < until) frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [open, place]);
  // The reader switching view (the HTML | PDF tabs) moves what it shows.
  const readerView = useCanvasStore((s) => s.readerView);
  const shown = placement !== null;
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    schedule();
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    // The reader's scroll, its box moving or resizing, a page drawing again.
    const off = onMarksMoved(paperId, schedule);
    const el = cardRef.current;
    const ro = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (el) ro?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      off();
      ro?.disconnect();
    };
  }, [open, paperId, place, readerView, shown]);

  // The translation card stacks under this one.
  useLayoutEffect(() => {
    if (!open || !placement) {
      setCardBox(null);
      return;
    }
    const h = cardRef.current?.offsetHeight ?? 0;
    setCardBox({ top: placement.top, bottom: placement.top + Math.min(h, placement.maxHeight), side: placement.side });
  }, [open, placement, setCardBox]);
  useEffect(() => () => setCardBox(null), [setCardBox]);

  // ---- stepping aside while its mark's range is edited (tr-replace) ----
  // A knob dragged on the paper: the card steps aside (it stays mounted, so
  // its editor keeps the caret) and comes back as it was when the edit
  // ends, the focus where it last was in the card.
  const suspended = useTrManyStore(
    (s) => !!s.move && !s.move.quiet && s.move.fromCard && s.move.paperId === paperId && s.move.markId === markId,
  );
  const suspendedRef = useRef(suspended);
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) lastFocus.current = e.target;
    };
    card.addEventListener("focusin", onFocus);
    return () => card.removeEventListener("focusin", onFocus);
  });
  useEffect(() => {
    const was = suspendedRef.current;
    suspendedRef.current = suspended;
    if (was && !suspended && lastFocus.current?.isConnected) lastFocus.current.focus({ preventScroll: true });
  }, [suspended]);

  // ---- closing ----------------------------------------------------------
  /** Whether a layer of the card or its editor is open: Escape is its. */
  const layerOpen = () => !!(cardRef.current?.querySelector(OWN_LAYER) ?? document.querySelector(".bn-suggestion-menu"));
  // Escape on the card's own buttons: here, before the document hears it.
  // The editor's toolbar listens there, counts as open with a mark block
  // selected (it shows nothing then), and would take the key and the focus.
  const onOwnEscape = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
    const el = e.target as Node;
    if (!open || !cardRef.current?.contains(el) || editorWrapRef.current?.contains(el) || layerOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    closeCard();
  };
  useEffect(() => {
    if (!open) return;
    let downInside = false;
    const onDown = (e: PointerEvent) => {
      downInside = !!cardRef.current?.contains(e.target as Node);
    };
    const onClick = (e: MouseEvent) => {
      const inside = downInside;
      downInside = false;
      // Stepped aside: the edit on the paper owns the clicks.
      if (suspendedRef.current) return;
      const el = e.target as Element | null;
      if (inside || cardRef.current?.contains(el) || el?.closest?.(NOT_OUTSIDE)) return;
      closeCard();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || suspendedRef.current) return;
      // The editor's own menus close first.
      if (layerOpen()) return;
      e.preventDefault();
      closeCard();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("click", onClick);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, closeCard]);

  // ---- the clicked reference comes into view in the card -------------
  // ... and rings once per opening or re-point, as the notes pane rings a
  // revealed block (lib/notes/reveal: the same ring, for the same time).
  const bodyRef = useRef<HTMLDivElement>(null);
  const loaded = note !== undefined;
  const ringedN = useRef<number | null>(null);
  useEffect(() => {
    if (!open || !loaded) return;
    const timer = setTimeout(() => {
      const body = bodyRef.current;
      const el = body?.querySelector<HTMLElement>('[data-target="true"]');
      if (!body || !el) return;
      const delta = el.getBoundingClientRect().top - body.getBoundingClientRect().top;
      if (delta < 0 || delta > body.clientHeight - 24) body.scrollTop += delta - 8;
      const block = el.closest<HTMLElement>(".bn-block-outer");
      const id = block?.getAttribute("data-id");
      if (block && id && ringedN.current !== target.n) {
        ringedN.current = target.n;
        ringBlock(body, id, block);
        // A jump from the card: the keyboard is on the reference it went to.
        if (target.focusRef) el.querySelector<HTMLElement>('[data-ref-action="source"]')?.focus({ preventScroll: true });
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [open, loaded, target.n, target.focusRef, current?.id]);

  // Another note of the section opened: it glides in where it was folded.
  const shownPart = current?.id ?? null;
  const prevPart = useRef(shownPart);
  useLayoutEffect(() => {
    if (prevPart.current === shownPart) return;
    const had = prevPart.current;
    prevPart.current = shownPart;
    const el = editorWrapRef.current;
    if (had === null || !el || prefersReducedMotion() || typeof el.animate !== "function") return;
    el.animate(
      [
        { opacity: 0, transform: "translateY(-4px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 200, easing: "ease-out" },
    );
  }, [shownPart]);

  // ---- a mark on a translation whose words aren't on screen -----------
  const trEnabled = useTranslationStore((s) => !!s.enabledByPaper[paperId]);
  const trLanguage = useTranslationStore((s) => s.language);
  // With its words gone, no translation is offered.
  const words = useWordsState(mark?.id ?? "", false);
  const trOff = !!mark?.lang && words === "there" && !(trEnabled && sameLanguage(trLanguage, mark.lang));

  // A reference on another paper: that paper (the card follows it there).
  const onJump = useCallback((id: string, pid?: number) => jumpToMark(pid ?? paperId, id), [paperId]);
  const editorCard = useMemo(
    () => (current ? { partId: current.id, markId, onJump } : undefined),
    [current, markId, onJump],
  );

  if (!placement) return null;
  const side = placement.side;
  const inReader = side === "below" || side === "above";
  const arrowAt = inReader ? placement.arrowX + 5 : placement.arrowY + 5;
  const origin =
    side === "below" ? `${arrowAt}px top` : side === "above" ? `${arrowAt}px bottom` : `right ${arrowAt}px`;

  // The paper's own title (the note's page title is the user's).
  const paperTitle = note?.defaultTitle || note?.note.title || "";
  const count = section?.parts.length ?? 0;
  // A section named like the paper (a PDF's one section) is not said twice.
  const sameAsTitle = !!section?.sectionKey && sameName(section.sectionKey, paperTitle);
  const ownWhere = !section?.sectionKey
    ? ""
    : sameAsTitle
      ? count > 1
        ? t("noteCard.partOnly", { defaultValue: "· note {{index}} of {{count}}", index: currentIndex + 1, count })
        : ""
      : count > 1
        ? t("noteCard.where", {
            defaultValue: "› {{section}} · note {{index}} of {{count}}",
            section: sectionLabel(section.sectionKey),
            index: currentIndex + 1,
            count,
          })
        : t("noteCard.whereOne", { defaultValue: "› {{section}}", section: sectionLabel(section.sectionKey) });
  // Filed in another paper's note (H5b.1 drag to note): the card says
  // which note holds it, and opens that note.
  const holder = mark?.note_paper_id;
  const elsewhere = holder !== undefined && holder !== paperId;
  // There, the heading it sits under in that note (the paper's sections are
  // the other paper's).
  const noteHeading = elsewhere && note && mark ? sectionOf(note.blocks, noteBlockOfMark(note.blocks, mark)) : "";
  const where = elsewhere ? (noteHeading ? `› ${noteHeading}` : "") : ownWhere;
  const noteName = t("markDest.noteName", { defaultValue: "{{title}} note", title: shortTitle(paperTitle) });
  const heading = elsewhere ? t("noteCard.filedIn", { defaultValue: "Filed in {{note}}", note: noteName }) : paperTitle;
  const fullTitle = [heading, where].filter(Boolean).join(" ");
  // Its source chip's words, as its reference block's chip says them.
  const ownSource =
    [
      paperTitle,
      mark
        ? whereLabel(
            {
              section: mark.section_key ?? undefined,
              page: mark.pieces.find((p) => typeof p.page === "number")?.page,
            },
            t,
            paperTitle,
          )
        : "",
    ]
      .filter(Boolean)
      .join(" · ") || t("notes:ref.thePaper", "The paper");

  const folded = (part: Part<NoteBlock>, i: number) => {
    const n = part.blocks.filter((b) => b.type !== "section").length;
    const words = firstWords(part);
    return (
      <button
        key={part.id}
        type="button"
        data-testid={`note-card-part-${part.id}`}
        aria-expanded={false}
        onClick={() => showPart(part.id)}
        className="flex w-full min-w-0 items-center gap-[5px] rounded-[5px] py-[3px] pr-2 pl-[calc(var(--note-card-pad)-4.5px)] text-left text-[11.5px] whitespace-nowrap text-muted-foreground transition-colors duration-150 animate-in fade-in-0 hover:bg-accent hover:text-foreground motion-reduce:animate-none"
      >
        <ChevronRight className="size-3 shrink-0" aria-hidden />
        <span className="shrink-0">
          {t("noteCard.folded", { defaultValue: "Note {{index}} · {{count}} blocks", index: i + 1, count: n })}
        </span>
        {words && <span className="min-w-0 truncate">· {words}</span>}
      </button>
    );
  };

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={t("noteCard.label", "Note for this passage")}
      data-testid="note-card"
      onKeyDown={onOwnEscape}
      data-state={suspended ? "closed" : state}
      data-suspended={suspended ? "" : undefined}
      inert={suspended}
      data-side={side}
      style={{
        left: placement.left,
        top: placement.top,
        width: placement.width,
        maxHeight: placement.maxHeight,
        transformOrigin: origin,
        transition: glide && !prefersReducedMotion() ? "top 200ms ease-out, left 200ms ease-out, background-color 150ms ease-out" : undefined,
        // A sticky note in the mark's colour (no colour: warm paper).
        ["--sticky-mc" as string]: mark?.color ? `var(--hl-${mark.color})` : "var(--sticky-base)",
      }}
      className={cn(
        "note-card note-card-sticky fixed z-50 flex flex-col text-[13px] text-foreground outline-none",
        "duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
        "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-90",
        // Stepped aside: its exit plays and it stays out of sight after it.
        "data-[suspended]:fill-mode-forwards",
        "motion-reduce:animate-none",
      )}
    >
      <span
        aria-hidden="true"
        data-testid="note-card-arrow"
        data-unplaced={unplaced ? "true" : undefined}
        className={cn(
          "note-card-sticky-arrow absolute size-2.5 rotate-45",
          // No mark to point at: no arrow (it fades).
          "transition-opacity duration-150 ease-out motion-reduce:transition-none",
          unplaced && "opacity-0",
          side === "below"
            ? "-top-[6px] border-r-0 border-b-0"
            : side === "above"
              ? "-bottom-[6px] border-t-0 border-l-0"
              : "-right-[6px] border-b-0 border-l-0",
        )}
        style={inReader ? { left: placement.arrowX } : { top: placement.arrowY }}
      />
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border py-1.5 pr-1.5 pl-2.5 font-medium">
        <NotebookPen className="size-3.5 shrink-0" aria-hidden />
        <span
          data-testid="note-card-title"
          className="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden"
          {...truncatedTitle(fullTitle)}
        >
          {/* Both parts truncate; the section gives way first and the paper
              title keeps a share, so neither runs under the buttons. */}
          <span data-truncate className="min-w-[4rem] shrink truncate">
            {heading}
          </span>
          {where && <span className="min-w-0 shrink-[4] truncate">{where}</span>}
        </span>
        {/* What the mark's colour means to the user, and the way to change
            how the mark is drawn. */}
        {mark && <MarkStylePill key={markId} markId={markId} look={readLook(mark)} at="card" testId="note-card-color" />}
        <button
          type="button"
          aria-label={t("noteCard.delete", "Delete this mark")}
          title={t("noteCard.deleteHint", "Delete this mark (your own notes are kept)")}
          onClick={() => {
            void useMarksStore.getState().remove(markId);
            closeCard();
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
        >
          <Trash2 className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={t("noteCard.close", "Close")}
          onClick={closeCard}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      <div ref={bodyRef} data-restyle-view="" className="min-h-0 flex-1 overflow-y-auto py-1.5">
        <div
          data-state={unplaced ? "open" : "closed"}
          className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
        >
          <div className="min-h-0 overflow-hidden">
            <p
              data-testid="note-card-offscreen"
              className="mx-2.5 mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground"
            >
              <span>{t("noteCard.offScreen", "The mark is off screen")}</span>
              {/* The same source chip as its references (board item card-align). */}
              <SourceChip
                label={ownSource}
                tabIndex={unplaced ? 0 : -1}
                className="min-w-0"
                onOpen={() => jumpToMark(paperId, markId)}
              />
            </p>
          </div>
        </div>
        {mark?.lang && (
          <>
            {/* Its words gone: one box, and the way to put it on new ones.
                Put there, the block shows those words only (tr-replace). */}
            <TrChangedNotice
              open={words === "gone"}
              testId="note-card-changed"
              className="mx-2.5 mb-1.5"
              onMove={() => {
                // As the block's source link does: translation on, then the words chosen.
                void openMarkInReader(mark.id, { paperId, move: null });
                closeCard();
              }}
            />
            <TranslationKept open={words === "kept"} testId="note-card-kept" className="mx-2.5 mb-1.5" lang={mark.lang} />
          </>
        )}
        {mark?.lang && (
          <div
            data-state={trOff ? "open" : "closed"}
            inert={!trOff}
            className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
          >
            <div className="min-h-0 overflow-hidden">
              <p
                data-testid="note-card-translation"
                className="mx-2.5 mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground"
              >
                <span>
                  {t("noteCard.trMarkedIn", {
                    defaultValue: "Marked in {{lang}}; the paper is showing {{shown}}",
                    lang: langShort(mark.lang),
                    shown: trEnabled ? langShort(trLanguage) : t("noteCard.trOriginal", "the original"),
                  })}
                </span>
                <button
                  type="button"
                  tabIndex={trOff ? 0 : -1}
                  onClick={() => useTranslationStore.getState().showMark(markId)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-px text-foreground transition-colors hover:bg-accent"
                >
                  <Languages className="size-3" aria-hidden />
                  {trEnabled
                    ? t("noteCard.trSwitch", { defaultValue: "Switch to {{lang}}", lang: langShort(mark.lang) })
                    : t("noteCard.trTurnOn", "Turn on translation")}
                </button>
              </p>
            </div>
          </div>
        )}
        {note && mark && !markInNote(note.blocks, mark) ? (
          // No place in its note (its block and every citation of it gone):
          // nothing to edit here; the header's Delete still removes it.
          <p data-testid="note-card-missing" role="status" className="px-3 py-1.5 text-xs text-muted-foreground">
            {t("noteCard.missing", "This mark isn't in your note any more. Delete it here if you no longer need it.")}
          </p>
        ) : !note || !section || !current || noteId === undefined ? (
          <p role="status" className="px-3 py-1.5 text-xs text-muted-foreground">
            {t("loading", "Loading the note…")}
          </p>
        ) : (
          <>
            {section.parts.slice(0, currentIndex).map((p, i) => folded(p, i))}
            {/* Typing here: the knobs on the paper step aside (tr-replace). */}
            <div ref={editorWrapRef} onInputCapture={() => useTrManyStore.getState().noteTyping()}>
              <NoteEditor noteId={noteId} variant="card" card={editorCard} />
            </div>
            {section.parts.slice(currentIndex + 1).map((p, i) => folded(p, currentIndex + 1 + i))}
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-2.5 py-1.5 text-[11.5px] text-muted-foreground">
        <span className="min-w-0 truncate">{t("noteCard.footer", "Edit right here · saved automatically")}</span>
        <button
          type="button"
          disabled={noteId === undefined}
          onClick={() => {
            if (noteId === undefined) return;
            useNotesPaneStore
              .getState()
              .openAt({
                kind: "paper",
                id: elsewhere && holder !== undefined ? holder : paperId,
                noteId,
                blockId: mark ? noteBlockOfMark(note?.blocks, mark) : null,
              });
            closeCard();
          }}
          className="inline-flex max-w-[70%] min-w-0 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-foreground transition-colors hover:bg-accent disabled:opacity-50"
        >
          <PanelRightOpen className="size-3 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">
            {/* The title names the note already (記在 X 筆記). */}
            {t("noteCard.openInNotes", "Open in Notes")}
          </span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
