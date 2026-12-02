/** Putting a mark whose translated words are gone onto words of the new
 * translation (board item tr-many): the request the reader showing its
 * paper takes up (重新標到新譯文, or the note block's source link), and the
 * note block's short flash once it is done. The block of the mark being
 * put lights up while its words are chosen. */
import { create } from "zustand";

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
  n: number;
}

interface TrManyState {
  move: TrMove | null;
  /** The mark just put on new words: its block flashes, its source link
   * takes the focus. */
  done: { markId: string; n: number } | null;
  requestMove: (paperId: number, markId: string, from: HTMLElement | null, lost?: Mark | null) => void;
  endMove: (n: number) => void;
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

/** How long the notes tab may take to come back before focus gives up. */
const TAB_BACK_MS = 600;

/** Focus back where a move started (取消 / Esc): that control, or the same
 * one drawn anew; false when neither is on the page. With the reader and
 * the notes as tabs, the jump brought the reader to the front: the notes
 * tab comes back first (its own transition), then the control takes the
 * focus once it can. */
export function focusBack(move: Pick<TrMove, "from" | "again">): boolean {
  const el = move.from?.isConnected ? move.from : move.again ? document.querySelector<HTMLElement>(move.again) : null;
  if (!el) return false;
  const behind = el.closest("[inert]");
  if (behind && behind.id === "right-panel-pane-notes") {
    useNotesPaneStore.getState().setActiveTab("notes");
    const until = performance.now() + TAB_BACK_MS;
    const tryFocus = () => {
      const now = el.isConnected ? el : move.again ? document.querySelector<HTMLElement>(move.again) : null;
      if (now && !now.closest("[inert]")) {
        now.focus({ preventScroll: true });
        return;
      }
      if (performance.now() < until) requestAnimationFrame(tryFocus);
    };
    requestAnimationFrame(tryFocus);
    return true;
  }
  el.focus({ preventScroll: true });
  return true;
}
let doneTimer: ReturnType<typeof setTimeout> | undefined;

export const useTrManyStore = create<TrManyState>()((set, get) => ({
  move: null,
  done: null,
  requestMove: (paperId, markId, from, lost = null) =>
    set({ move: { paperId, markId, from, again: againOf(from), lost, n: ++count } }),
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
