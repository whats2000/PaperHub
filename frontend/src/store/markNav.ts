/** Between the marks on the paper and the notes (Plan H5b.1): the note card a
 * click on a mark opens (the notes pane hidden), the mark the pointer is over
 * (its block tinted in the visible notes pane), and the ways to the reader
 * at a mark — a source chip, a Show ↗ jumper, My marks.
 *
 * The readers register where each drawn mark is on screen
 * (`registerMarkAnchors`), so the card can point at it. */
import type { TFunction } from "i18next";
import { toast } from "sonner";
import { create } from "zustand";

import i18n from "@/lib/i18n";
import { markInNote, noteBlockOfMark } from "@/lib/marks/cites";

import { useCanvasStore } from "@/store/canvas";
import { onMarkRestyled, useMarksStore } from "@/store/marks";
import { useNotesStore } from "@/store/notes";
import { rightPanelLayout, useNotesPaneStore } from "@/store/notesPane";
import { useSlidesStore } from "@/store/slides";
import { useTrManyStore } from "@/store/trMany";
import { REVEAL_WAIT_MS, useTranslationStore } from "@/store/translation";
import type { Mark } from "@/types/notes";

export interface NoteCardTarget {
  paperId: number;
  /** The mark clicked (its reference is the one tinted). */
  markId: string;
  /** The note of the section shown editable; null: the one quoting the mark. */
  partId: string | null;
  /** Tells two openings apart (the card re-points and glides). */
  n: number;
  /** Opened by a jump from the card itself: the keyboard focus goes to
   * the clicked reference's source chip. */
  focusRef?: boolean;
}

/** A rectangle in window (client) coordinates. */
export interface ClientRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

/** Where a drawn mark is: its line boxes and the reader's visible area. */
export interface MarkAnchor {
  rects: ClientRect[];
  viewport: ClientRect;
}

/** A reader's view of its drawn marks. */
export interface MarkAnchorSource {
  /** Which view of the paper it is (an HTML paper has both, one on screen). */
  kind: "html" | "pdf";
  find: (markId: string) => MarkAnchor | null;
  /** Scrolls the reader to a mark this view can show, and nothing else (a
   * page still loading comes first). Asked again for the same mark, what
   * is on its way goes on. `until`: when it stops waiting for the page. */
  scrollTo?: (markId: string, until?: number) => void;
  /** Stops `scrollTo` for that mark: the wait for its page, or the glide. */
  stopScrollTo?: (markId: string) => void;
  /** The reader's visible area (where an unplaced card docks). */
  viewport: () => ClientRect | null;
  /** Calls back when the marks may have moved: the reader scrolled, its box
   * moved or resized, a page drew its marks again. */
  subscribe?: (onMove: () => void) => () => void;
}

/** The open card's place: where it is and which side of the paragraph. */
export interface CardBox {
  top: number;
  bottom: number;
  side: "left" | "below" | "above";
}

interface MarkNavState {
  card: NoteCardTarget | null;
  /** Opens (or re-points) the note card at a mark (`focusRef`: a jump from
   * the card, focus to that reference's chip). */
  openCard: (paperId: number, markId: string, opts?: { focusRef?: boolean }) => void;
  /** Shows another note of the card's section editable. */
  showPart: (partId: string) => void;
  closeCard: () => void;
  /** The open card's place on screen, so the translation card stacks under it. */
  cardBox: CardBox | null;
  setCardBox: (box: CardBox | null) => void;
  /** The mark under the pointer while the notes pane is visible. */
  hovered: string | null;
  setHovered: (markId: string | null) => void;
}

let seq = 0;

export const useMarkNavStore = create<MarkNavState>()((set) => ({
  card: null,
  openCard: (paperId, markId, opts) =>
    set({ card: { paperId, markId, partId: null, n: ++seq, ...(opts?.focusRef ? { focusRef: true } : {}) } }),
  showPart: (partId) => set((s) => (s.card ? { card: { ...s.card, partId } } : {})),
  closeCard: () => set({ card: null }),
  cardBox: null,
  setCardBox: (box) =>
    set((s) =>
      s.cardBox?.top === box?.top && s.cardBox?.bottom === box?.bottom && s.cardBox?.side === box?.side
        ? {}
        : { cardBox: box },
    ),
  hovered: null,
  setHovered: (markId) => set((s) => (s.hovered === markId ? {} : { hovered: markId })),
}));

// ---- Where marks are on screen ---------------------------------------------

const sources = new Map<number, Set<MarkAnchorSource>>();

/** A reader shows `paperId`'s marks: they can be pointed at. */
export function registerMarkAnchors(paperId: number, source: MarkAnchorSource): () => void {
  let set = sources.get(paperId);
  if (!set) {
    set = new Set();
    sources.set(paperId, set);
  }
  set.add(source);
  offerReveal();
  return () => {
    set.delete(source);
    if (!set.size) sources.delete(paperId);
  };
}

/** The readers of `paperId` on screen: the view the reader shows (an HTML
 * paper keeps its other view mounted off screen). With no view published
 * (a reader outside the chat), every reader of the paper. */
function onScreen(paperId: number): MarkAnchorSource[] {
  const view = useCanvasStore.getState().readerView;
  const all = [...(sources.get(paperId) ?? [])];
  if (!view) return all;
  return view.paperId === paperId ? all.filter((s) => s.kind === view.kind) : [];
}

/** Where a mark is drawn now, in the view on screen (null: not drawn there). */
export function markAnchor(paperId: number, markId: string): MarkAnchor | null {
  for (const s of onScreen(paperId)) {
    const a = s.find(markId);
    if (a && a.rects.length) return a;
  }
  return null;
}

/** The visible area of the reader on screen showing `paperId`. */
export function readerViewport(paperId: number): ClientRect | null {
  for (const s of onScreen(paperId)) {
    const v = s.viewport();
    if (v) return v;
  }
  return null;
}

/** Calls back whenever a reader of `paperId` may have moved its marks. */
export function onMarksMoved(paperId: number, cb: () => void): () => void {
  const offs = [...(sources.get(paperId) ?? [])].map((s) => s.subscribe?.(cb) ?? (() => undefined));
  return () => offs.forEach((off) => off());
}

// ---- Paper ↔ note --------------------------------------------------------

/** Whether the notes pane is on screen beside the reader (side by side, or
 * its tab in front). */
export function notesPaneVisible(): boolean {
  const pane = useNotesPaneStore.getState();
  if (!pane.open) return false;
  const canvas = useCanvasStore.getState();
  const { layout } = rightPanelLayout({
    primaryOpen: canvas.open || useSlidesStore.getState().open,
    notesOpen: true,
    panelWidth: canvas.width,
    notesWidth: pane.notesWidth,
  });
  return layout !== "tabs" || pane.activeTab === "notes";
}

/** Whether the reader is on screen (side by side, or its tab in front). */
function readerVisible(): boolean {
  const canvas = useCanvasStore.getState();
  if (!canvas.open) return false;
  const pane = useNotesPaneStore.getState();
  const { layout } = rightPanelLayout({
    primaryOpen: true,
    notesOpen: pane.open,
    panelWidth: canvas.width,
    notesWidth: pane.notesWidth,
  });
  return layout !== "tabs" || pane.activeTab === "reader";
}

/** A mark that just changed somewhere else (its pill in a note, an undo):
 * when the reader on screen can show it but doesn't, it scrolls there. It
 * never opens a paper, a tab or the other view, turns translation on or
 * takes the focus, and stays put for a mark that view can't show. */
export function revealIfAway(markId: string): void {
  // The newest pick counts, whatever comes of it.
  if (pdfReveal?.markId !== markId) endReveal();
  const mark = findMark(markId);
  if (!mark || !readerVisible() || markHidden(mark)) return;
  const paperId = mark.paper_content_id;
  const source = onScreen(paperId)[0];
  if (!source) {
    if (pdfComing(paperId)) waitToReveal(paperId, markId, null);
    return;
  }
  const at = source.find(markId);
  if (at?.rects.length) {
    const { top, bottom } = at.viewport;
    if (at.rects.some((r) => Math.min(r.bottom, bottom) - Math.max(r.top, top) >= Math.min(12, r.height))) return;
  }
  if (source.kind === "pdf") waitToReveal(paperId, markId, source);
  else source.scrollTo?.(markId);
}

function markHidden(mark: Mark): boolean {
  const { showMarks, colors } = useMarksStore.getState();
  return !showMarks || colors.some((c) => c.color === mark.color && !c.visible);
}

/** No reader of the paper is on screen yet, and it may be its PDF's: the
 * PDF view is shown, or the paper itself is still being opened. */
function pdfComing(paperId: number): boolean {
  const { readerView: view, activePaperId } = useCanvasStore.getState();
  return view ? view.paperId === paperId && view.kind === "pdf" : activePaperId === paperId;
}

/** A mark asked for on a PDF still loading: kept until its reader takes it
 * (a reader registers only after its first paint), then until that reader
 * can show the mark, 30 s in all. One at a time. */
interface PdfReveal {
  paperId: number;
  markId: string;
  until: number;
  taken: MarkAnchorSource | null;
  stopWatching: () => void;
}
let pdfReveal: PdfReveal | null = null;

/** Ends what is waited for, and the glide there. With `next`, the same mark
 * asked for again goes on where a reader has it. */
function endReveal(next?: string): void {
  const r = pdfReveal;
  if (!r) return;
  pdfReveal = null;
  r.stopWatching();
  if (r.markId !== next) r.taken?.stopScrollTo?.(r.markId);
}

/** The paper's PDF failed to load: nothing is waited for there. */
export function dropReveal(paperId: number): void {
  if (pdfReveal?.paperId === paperId) endReveal();
}

function waitToReveal(paperId: number, markId: string, source: MarkAnchorSource | null): void {
  endReveal(markId);
  const { activePaperId, readerView, requestNonce } = useCanvasStore.getState();
  const asked = useTranslationStore.getState().reveal?.n;
  let published = readerView !== null;
  // Another paper or view, the reader out of sight, a citation or a source
  // chip opened, the mark deleted or hidden: it is not for this any more.
  const check = () => {
    const canvas = useCanvasStore.getState();
    const view = canvas.readerView;
    if (view) published = true;
    const reveal = useTranslationStore.getState().reveal;
    const mark = findMark(markId);
    const still =
      readerVisible() &&
      canvas.activePaperId === activePaperId &&
      canvas.requestNonce === requestNonce &&
      (view ? view.paperId === paperId && view.kind === "pdf" : !published) &&
      !(reveal && reveal.n !== asked) &&
      mark !== null &&
      !markHidden(mark);
    if (still) offerReveal();
    else endReveal();
  };
  // Before there is a reader to do it, what the user does where it will be.
  const onHand = (e: Event) => {
    if (!pdfReveal?.taken && e.target instanceof Element && e.target.closest("[data-reader-body]")) endReveal();
  };
  const hands = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
  const until = Date.now() + REVEAL_WAIT_MS;
  const timer = setTimeout(() => endReveal(), REVEAL_WAIT_MS);
  const offs = [useCanvasStore, useNotesPaneStore, useMarksStore, useTranslationStore].map((s) => s.subscribe(check));
  for (const type of hands) document.addEventListener(type, onHand, { capture: true, passive: true });
  pdfReveal = {
    paperId,
    markId,
    until,
    taken: source,
    stopWatching: () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
      for (const type of hands) document.removeEventListener(type, onHand, { capture: true });
    },
  };
  source?.scrollTo?.(markId, until);
}

/** Hands what is waited for to its reader. In a task of its own: in
 * StrictMode a reader registers, leaves and registers again at once. */
function offerReveal(): void {
  const r = pdfReveal;
  if (!r || r.taken) return;
  setTimeout(() => {
    if (pdfReveal !== r || r.taken) return;
    const view = useCanvasStore.getState().readerView;
    const source = onScreen(r.paperId).find((s) => s.kind === "pdf");
    // Its view is published after it registers.
    if (!view || !source) return;
    r.taken = source;
    source.scrollTo?.(r.markId, r.until);
  }, 0);
}

function findMark(markId: string): Mark | null {
  for (const list of Object.values(useMarksStore.getState().marksByPaper)) {
    const m = list.find((x) => x.id === markId);
    if (m) return m;
  }
  return null;
}

/** A click on a mark on the paper: with the notes pane visible, its block
 * there (scrolled to and flashed; the paper's marks are loaded first when
 * they aren't yet); otherwise the note card. */
export function activateMark(paperId: number, markId: string): void {
  const known = findMark(markId);
  // Filed in another paper's note: its card (the pane would switch the
  // reader to that paper) [user, 2026-11-27].
  const elsewhere = known?.note_paper_id !== undefined && known.note_paper_id !== paperId;
  if (!notesPaneVisible() || elsewhere) {
    useMarkNavStore.getState().openCard(paperId, markId);
    return;
  }
  const open = (mark: Mark | null) => {
    if (mark?.note_id === undefined) return false;
    const blocks = useNotesStore.getState().notes[mark.note_id]?.blocks;
    // No place in its note (neither its block nor a citation of it): the
    // pane has nothing to show; its card can still delete it.
    if (blocks && !markInNote(blocks, mark)) {
      useMarkNavStore.getState().openCard(paperId, markId);
      return true;
    }
    useNotesPaneStore
      .getState()
      .openAt({ kind: "paper", id: paperId, noteId: mark.note_id, blockId: noteBlockOfMark(blocks, mark) });
    return true;
  };
  if (open(findMark(markId))) return;
  void useMarksStore
    .getState()
    .loadPaper(paperId)
    .then(() => {
      if (!open(findMark(markId))) toast.message(t()("notes:marks.noteMissing", "This mark's note isn't available."));
    })
    .catch(() => toast.error(t()("notes:marks.noteMissing", "This mark's note isn't available.")));
}

/** A click on a 文 marker (a mark on a translation not on screen):
 * translation turns on to show it. With the notes pane visible its block
 * opens there too; otherwise its note card opens once the reader has shown
 * the mark (or has said why it can't: the card then opens unplaced). A
 * mark whose words are gone has no 文 (board item tr-many). */
export function activateMarker(paperId: number, markId: string): void {
  const tr = useTranslationStore;
  tr.getState().showMark(markId);
  if (notesPaneVisible()) {
    activateMark(paperId, markId);
    return;
  }
  openCardAfterReveal(paperId, markId);
}

/** Opens the mark's card once the reader has shown the mark (or said why it
 * can't): opened earlier, while the reader still slides to the other view,
 * the card finds no anchor and falls back to a place over the chat. */
function openCardAfterReveal(
  paperId: number,
  markId: string,
  still: () => boolean = () => true,
  opts?: { focusRef?: boolean },
): void {
  const tr = useTranslationStore;
  const reveal = tr.getState().reveal;
  const open = () => {
    if (still()) useMarkNavStore.getState().openCard(paperId, markId, opts);
  };
  if (!reveal || reveal.markId !== markId) {
    open();
    return;
  }
  const off = tr.subscribe((s) => {
    if (s.reveal?.n === reveal.n) return;
    off();
    open();
  });
}

const t = () => i18n.t.bind(i18n) as TFunction;

/** Jumping to a mark whose colour is hidden (or with "Show my marks" off):
 * it shows for now, with a toast to hide it again. Nothing is saved. */
function showHiddenFor(mark: Mark): void {
  const marks = useMarksStore.getState();
  const color = mark.color;
  const visible = color !== null && marks.colors.some((c) => c.color === color && c.visible);
  // Hidden now, or shown only for the moment by an earlier jump.
  const hiddenColor =
    color !== null && marks.colors.some((c) => c.color === color) && (!visible || marks.shownForNow.colors.includes(color))
      ? color
      : null;
  const marksOff = !marks.showMarks || marks.shownForNow.marks;
  if (!hiddenColor && !marksOff) return;
  const setVisible = (on: boolean) =>
    useMarksStore.setState((s) => ({
      colors: hiddenColor ? s.colors.map((c) => (c.color === hiddenColor ? { ...c, visible: on } : c)) : s.colors,
      ...(marksOff ? { showMarks: on } : {}),
      shownForNow: {
        colors: hiddenColor
          ? [...s.shownForNow.colors.filter((c) => c !== hiddenColor), ...(on ? [hiddenColor] : [])]
          : s.shownForNow.colors,
        marks: marksOff ? on : s.shownForNow.marks,
      },
    }));
  setVisible(true);
  toast(t()("notes:marks.showingHidden", "Showing a hidden colour"), {
    id: "marks-showing-hidden",
    action: { label: t()("notes:marks.hideAgain", "Hide again"), onClick: () => setVisible(false) },
  });
}

/** The pointer is over a mark (null: off it): its block is tinted in the
 * notes pane, when the pane is visible. */
export function hoverMark(markId: string | null): void {
  useMarkNavStore.getState().setHovered(markId !== null && notesPaneVisible() ? markId : null);
}

export interface OpenInReaderOptions {
  /** The mark's paper, when its marks may not be loaded yet. */
  paperId?: number;
  /** Put it on words of the new translation instead of showing it (its
   * translated words are gone); focus goes back here when that is
   * cancelled. */
  move?: HTMLElement | null;
  /** The mark as its quote block keeps it, for a block whose mark the
   * paper no longer has (deleted): the reader looks for its words there
   * and it comes back as the same mark. */
  lost?: Mark;
}

/** Opens the reader at a mark: its paper, in the view it was made in (the
 * other view is tried where its text is found when it isn't drawn there),
 * scrolled to it and flashed. A mark on a translation turns translation on
 * in its language first (`showMark`, which says so with a way back), unless
 * its words are gone: it is on the original. */
export async function openMarkInReader(markId: string, opts: OpenInReaderOptions = {}): Promise<boolean> {
  let mark = findMark(markId);
  // A lost one was looked for among the loaded marks already.
  if (!mark && opts.paperId !== undefined && !opts.lost) {
    await useMarksStore
      .getState()
      .loadPaper(opts.paperId)
      .catch(() => undefined);
    mark = findMark(markId);
  }
  // Not on the paper (its mark deleted): the words its block keeps.
  const lost = mark ? null : (opts.lost ?? null);
  mark ??= lost;
  if (!mark) return false;
  const paperId = mark.paper_content_id;
  const canvas = useCanvasStore.getState();
  // Where the reader was: 取消 of a put-back opened from another paper's
  // note goes back there.
  const back =
    canvas.activePaperId !== null && canvas.activePaperId !== paperId
      ? { paperId: canvas.activePaperId, view: canvas.readerView?.kind ?? null }
      : null;
  canvas.openPaper(paperId);
  canvas.requestReaderTab(paperId, mark.view);
  // As tabs, the reader comes to the front (side by side, both show).
  const pane = useNotesPaneStore.getState();
  if (pane.activeTab !== "reader") pane.setActiveTab("reader");
  showHiddenFor(mark);
  // Deleted: put back where its words are now, found from the words its
  // block keeps (on a translation, translation turned on as showMark does).
  if (lost) {
    if (lost.lang) useTranslationStore.getState().showMark(markId, { reveal: false, mark: lost });
    useTrManyStore.getState().requestMove(paperId, markId, opts.move ?? null, lost, back);
    return true;
  }
  // Its translated words gone: nothing on the paper to show. Translation
  // turns on as for any mark on a translation (with the way back), and the
  // reader puts it on words of the new translation (board item tr-many).
  if (opts.move !== undefined) {
    // (A mark on the paper's own words whose anchor is gone: no translation.)
    if (mark.lang) useTranslationStore.getState().showMark(markId, { reveal: false });
    useTrManyStore.getState().requestMove(paperId, markId, opts.move, null, back);
  } else if (mark.lang) useTranslationStore.getState().showMark(markId);
  else useTranslationStore.getState().requestReveal(paperId, markId, { fallback: true });
  return true;
}

// Ctrl+Z / redo of a restyle shows what changed.
onMarkRestyled(revealIfAway);

/** The card's own jump to a mark on another paper, while the reader goes
 * there: that paper showing is the jump, not the user leaving. */
let following: { paperId: number; markId: string } | null = null;

// The card belongs to the paper in the reader: closing the reader, or
// showing another paper there, closes it (with its exit). Its own jump to
// another paper's mark keeps it open: it re-points there.
useCanvasStore.subscribe((s) => {
  const card = useMarkNavStore.getState().card;
  if (!card) return;
  const elsewhere = s.activePaperId !== null && s.activePaperId !== card.paperId;
  if (s.open && elsewhere && following && s.activePaperId === following.paperId) return;
  if (!s.open || elsewhere) {
    following = null;
    useMarkNavStore.getState().closeCard();
  }
});

/** A jumper in the note card (a reference's source chip, Show ↗): the
 * mark's own paper scrolls to it, it flashes, and the card points at it. On
 * another paper the card stays open through the switch and re-points once
 * the reader has shown the mark (a tab switch or closing meanwhile still
 * closes it). */
export function jumpToMark(paperId: number, markId: string): void {
  const own = findMark(markId)?.paper_content_id ?? paperId;
  const card = useMarkNavStore.getState().card;
  const token = card && card.paperId !== own ? { paperId: own, markId } : null;
  if (token) following = token;
  const still = () => !token || (following === token && useMarkNavStore.getState().card !== null);
  void openMarkInReader(markId, { paperId: own }).then((ok) => {
    if (ok && still()) {
      openCardAfterReveal(
        own,
        markId,
        () => {
          const go = still();
          if (token && following === token) following = null;
          return go;
        },
        { focusRef: true },
      );
    } else if (token && following === token) following = null;
  });
}
