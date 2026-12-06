/** Editing the words a mark is on (board items tr-many, tr-replace): the
 * request the reader showing its paper takes up (重新標到新譯文, the note
 * block's source link or Edit range, or — `quiet` — a click on the mark,
 * which shows faint knobs at its ends until one is dragged), and the note
 * block's short flash once it is done. The block of the mark lights up
 * while its words are chosen. */
import { create } from "zustand";

import { useCanvasStore } from "@/store/canvas";
import { useNotesPaneStore } from "@/store/notesPane";
import type { Mark } from "@/types/notes";

/** How long a block lights up once its mark is on the new words. */
export const DONE_MS = 1200;

export interface TrMove {
  paperId: number;
  markId: string;
  /** Where focus goes back when it ends without a change (取消 / Esc). */
  from: HTMLElement | null;
  /** The same control found again, when the note drew its block anew
   * meanwhile (`from` is then gone from the page). */
  again: string | null;
  /** The mark as its quote block keeps it, when it is not on the paper
   * any more (deleted): put back from there, as the same mark. */
  lost: Mark | null;
  /** The paper the reader showed before the jump (and its view), when the
   * jump opened another: 取消 puts it back. */
  back: { paperId: number; view: "html" | "pdf" | null } | null;
  n: number;
  /** Only the knobs of a clicked mark, nothing being edited yet: the page,
   * the note card and the notes act as if there were no move. */
  quiet: boolean;
  /** Woken from the mark's open note card: the card steps aside while the
   * words are chosen and comes back as it was when it ends. */
  fromCard: boolean;
  /** Quiet knobs that start hidden (back on the note card after an edit:
   * shown when the pointer comes near an end). */
  hidden: boolean;
}

interface TrManyState {
  move: TrMove | null;
  /** The mark just put on new words: its block flashes, its source link
   * takes the focus. */
  done: { markId: string; n: number } | null;
  requestMove: (
    paperId: number,
    markId: string,
    from: HTMLElement | null,
    lost?: Mark | null,
    back?: TrMove["back"],
    opts?: { quiet?: boolean; hidden?: boolean },
  ) => void;
  /** A knob of a quiet move was dragged: the edit starts. */
  wakeMove: (n: number, fromCard: boolean) => void;
  endMove: (n: number) => void;
  /** Bumped while the user types in a note card: the knobs step aside. */
  typing: number;
  noteTyping: () => void;
  markDone: (markId: string) => void;
}

let count = 0;

/** A selector for `from` that outlives its element: its reference block and
 * which of its controls it is (`data-ref-action`). */
function againOf(from: HTMLElement | null): string | null {
  const block = from?.closest<HTMLElement>('[data-testid^="paper-ref-"]')?.dataset.testid;
  const action = from?.closest<HTMLElement>("[data-ref-action]")?.dataset.refAction;
  return block && action ? `[data-testid="${CSS.escape(block)}"] [data-ref-action="${CSS.escape(action)}"]` : null;
}

/** How long the notes (their tab, or the paper and note they were on) may
 * take to come back before focus gives up. */
const BACK_MS = 6000;

/** Focus back where a move started (取消 / Esc): that control, or the same
 * one drawn anew; false when neither is on the page nor can come back.
 * Nothing stays changed: a jump that opened another paper (a mark filed in
 * another paper's note) puts the paper it came from back in the reader,
 * and with it its note and the block; with the reader and the notes as
 * tabs, the notes tab comes back to the front. Each with its own
 * transition; the control then takes the focus. */
export function focusBack(move: Pick<TrMove, "from" | "again"> & Partial<Pick<TrMove, "paperId" | "back">>): boolean {
  // The control as it shows now: the one pressed, else the same one of a
  // block drawn anew, a copy that shows (not one in a hidden editor).
  // (No layout to ask, as in tests: it shows.)
  const shows = (el: HTMLElement) => (typeof el.checkVisibility === "function" ? el.checkVisibility() : true);
  const find = (): HTMLElement | null => {
    if (move.from?.isConnected && shows(move.from)) return move.from;
    const all = move.again ? [...document.querySelectorAll<HTMLElement>(move.again)] : [];
    return all.find((el) => shows(el) && !el.closest("[inert]")) ?? all.find(shows) ?? null;
  };
  const focused = (el: HTMLElement) => {
    el.focus({ preventScroll: true });
    return document.activeElement === el;
  };
  // The jump opened another paper: it goes back first, whether or not the
  // pressed button still shows (取消 changes nothing).
  const back = move.back && move.back.paperId !== move.paperId ? move.back : null;
  if (back) {
    const canvas = useCanvasStore.getState();
    canvas.openPaper(back.paperId);
    if (back.view) canvas.requestReaderTab(back.paperId, back.view);
  }
  const first = find();
  if (!back) {
    if (!first) return false;
    if (!first.closest("[inert]") && focused(first)) return true;
  }
  const until = performance.now() + BACK_MS;
  let asked = false;
  const tryFocus = () => {
    const el = find();
    const behind = el?.closest("[inert]");
    if (el && !behind && focused(el)) return;
    if (behind?.id === "right-panel-pane-notes" && !asked) {
      asked = true;
      useNotesPaneStore.getState().setActiveTab("notes");
    }
    if (performance.now() < until) requestAnimationFrame(tryFocus);
  };
  tryFocus();
  return true;
}
let doneTimer: ReturnType<typeof setTimeout> | undefined;

export const useTrManyStore = create<TrManyState>()((set, get) => ({
  move: null,
  done: null,
  requestMove: (paperId, markId, from, lost = null, back = null, opts = {}) =>
    set({
      move: { paperId, markId, from, again: againOf(from), lost, back, n: ++count, quiet: opts.quiet === true, fromCard: false, hidden: opts.hidden === true },
    }),
  wakeMove: (n, fromCard) => {
    const m = get().move;
    if (m?.n === n && m.quiet) set({ move: { ...m, quiet: false, fromCard } });
  },
  typing: 0,
  noteTyping: () => set((s) => ({ typing: s.typing + 1 })),
  endMove: (n) => {
    if (get().move?.n === n) set({ move: null });
  },
  markDone: (markId) => {
    clearTimeout(doneTimer);
    const n = ++count;
    set({ done: { markId, n } });
    doneTimer = setTimeout(() => {
      if (get().done?.n === n) set({ done: null });
    }, DONE_MS);
  },
}));
