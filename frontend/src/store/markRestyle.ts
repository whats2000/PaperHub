/** Which colour pill has its row of styles and colours open (one at a
 * time). The row is drawn by one host beside the note card
 * (`MarkRestylePopover`), so it still shrinks back when its pill is gone
 * (another note or tab opened). */
import { create } from "zustand";

import type { MarkKind, MarkLook } from "@/types/notes";

/** Where a pill sits: the note card's header, a reference block in the
 * notes pane, or one in the note card. */
export type PillPlace = "card" | "pane" | "card-note";

export interface RestyleTarget {
  /** The pill (its `data-pill-key`), found again if the note redraws it. */
  pill: string;
  markId: string;
  at: PillPlace;
  /** What the mark was when opened (its paper's marks may not be loaded). */
  known: MarkLook & { kind: MarkKind };
  /** Opened from the keyboard: focus goes to the current choice. */
  keyboard: boolean;
  /** Tells two openings apart. */
  id: string;
}

interface MarkRestyleState {
  open: RestyleTarget | null;
  /** A press on a pill: its row opens, or closes when it is the open one. */
  toggle: (target: Omit<RestyleTarget, "id">) => void;
  /** `refocus`: focus goes back to the pill. */
  close: (opts?: { refocus: boolean }) => void;
}

let seq = 0;

/** A pill on the page (null: not drawn now). */
export function findPill(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-pill-key="${CSS.escape(key)}"]`);
}

export const useMarkRestyleStore = create<MarkRestyleState>()((set, get) => ({
  open: null,
  toggle: (target) =>
    set((s) => ({ open: s.open?.pill === target.pill ? null : { ...target, id: `restyle-${++seq}` } })),
  close: (opts) => {
    const was = get().open;
    if (!was) return;
    set({ open: null });
    if (opts?.refocus) findPill(was.pill)?.focus({ preventScroll: true });
  },
}));
