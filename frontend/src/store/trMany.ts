/** Putting a mark whose translated words are gone onto words of the new
 * translation (board item tr-many): the request the reader showing its
 * paper takes up (重新標到新譯文, or the note block's source link), and the
 * note block's short flash once it is done. The block of the mark being
 * put lights up while its words are chosen. */
import { create } from "zustand";

/** How long a block lights up once its mark is on the new words. */
export const DONE_MS = 1200;

export interface TrMove {
  paperId: number;
  markId: string;
  /** Where focus goes back when it ends without a change (取消 / Esc). */
  from: HTMLElement | null;
  n: number;
}

interface TrManyState {
  move: TrMove | null;
  /** The mark just put on new words: its block flashes, its source link
   * takes the focus. */
  done: { markId: string; n: number } | null;
  requestMove: (paperId: number, markId: string, from: HTMLElement | null) => void;
  endMove: (n: number) => void;
  markDone: (markId: string) => void;
}

let count = 0;
let doneTimer: ReturnType<typeof setTimeout> | undefined;

export const useTrManyStore = create<TrManyState>()((set, get) => ({
  move: null,
  done: null,
  requestMove: (paperId, markId, from) => set({ move: { paperId, markId, from, n: ++count } }),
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
