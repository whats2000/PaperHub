/** Several marks on one original paragraph whose translated words are gone
 * (board item tr-many): the list of them its 文 opens, the mark brought
 * forward among them, and a request to move one onto words of the new
 * translation ("重新標到新譯文") that the reader showing its paper takes up. */
import { create } from "zustand";

/** How long a mark opened from a note (or 顯示 ↗, My marks) stays forward. */
export const FORWARD_MS = 1000;

export interface TrList {
  paperId: number;
  /** The marks on the paragraph, in order. */
  ids: string[];
  /** Opened from the keyboard: its first row takes focus. */
  keyboard: boolean;
  /** Tells one opening from the next. */
  n: number;
}

export interface TrMove {
  paperId: number;
  markId: string;
  /** Where focus goes back when it ends without a change (Cancel / Esc). */
  from: HTMLElement | null;
  n: number;
}

interface TrManyState {
  list: TrList | null;
  /** The list row under the pointer or keyboard focus. */
  hovered: string | null;
  /** A mark brought forward for a moment (opened from a note). */
  flashed: string | null;
  move: TrMove | null;
  openList: (paperId: number, ids: string[], keyboard: boolean) => void;
  closeList: () => void;
  setHovered: (markId: string | null) => void;
  flashForward: (markId: string) => void;
  requestMove: (paperId: number, markId: string, from: HTMLElement | null) => void;
  endMove: (n: number) => void;
}

let count = 0;
let flashTimer: ReturnType<typeof setTimeout> | undefined;

export const useTrManyStore = create<TrManyState>()((set, get) => ({
  list: null,
  hovered: null,
  flashed: null,
  move: null,
  openList: (paperId, ids, keyboard) => set({ list: { paperId, ids, keyboard, n: ++count }, hovered: null }),
  closeList: () => {
    if (get().list || get().hovered) set({ list: null, hovered: null });
  },
  setHovered: (hovered) => {
    if (get().hovered !== hovered) set({ hovered });
  },
  flashForward: (markId) => {
    clearTimeout(flashTimer);
    set({ flashed: markId });
    flashTimer = setTimeout(() => {
      if (get().flashed === markId) set({ flashed: null });
    }, FORWARD_MS);
  },
  requestMove: (paperId, markId, from) => set({ move: { paperId, markId, from, n: ++count }, list: null, hovered: null }),
  endMove: (n) => {
    if (get().move?.n === n) set({ move: null });
  },
}));

/** The mark brought forward on a paper's paragraphs: a list row, else one
 * opened from a note a moment ago, else the one being moved, else the open
 * card's (`card`). */
export function forwardMark(s: Pick<TrManyState, "hovered" | "flashed" | "move">, paperId: number, card: string | null): string | null {
  return s.hovered ?? s.flashed ?? (s.move?.paperId === paperId ? s.move.markId : null) ?? card;
}
