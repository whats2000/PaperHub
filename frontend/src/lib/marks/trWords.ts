/** Whether the translated words a mark was made on are really gone: the one
 * answer for the paper, the note and the note card (Plan H5b.1).
 *
 * The paragraph's loaded translation, in the mark's language, decides; a
 * reader that has one reports what it sees (`sawWords`). Until then (and
 * with translation off, in another language, loading or failed, which say
 * nothing about the words) the last one seen counts, else what the server
 * stored. A newer stored status, or other words in the mark, start over. */
import { create } from "zustand";

import type { Mark, MarkPiece } from "@/types/notes";

interface Seen {
  /** What was judged: the status stored then, and the words. */
  of: string;
  found: boolean;
}

export const useTrWordsStore = create<{ seen: Readonly<Record<string, Seen>> }>()(() => ({ seen: {} }));

/** A piece the mark still shows (not erased, moved out or lost). */
export const isLivePiece = (p: MarkPiece) => !p.erased && !p.removed && !p.lost;

const judged = (m: Mark) => JSON.stringify([m.status, m.lang, m.pieces.filter(isLivePiece).map((p) => p.quote)]);

/** A loaded translation of the mark's paragraph, in its language, holds all
 * of its words (or not: one missing piece is a change of the whole mark, as
 * the server judges it). */
export function sawWords(m: Mark, found: boolean): void {
  const of = judged(m);
  const was = useTrWordsStore.getState().seen[m.id];
  if (was?.of === of && was.found === found) return;
  useTrWordsStore.setState((s) => ({ seen: { ...s.seen, [m.id]: { of, found } } }));
}

/** Whether a mark's translated words are gone. */
export function wordsGone(m: Mark, seen = useTrWordsStore.getState().seen): boolean {
  if (!m.lang || m.status === "lost") return false;
  const last = seen[m.id];
  return last?.of === judged(m) ? !last.found : m.status === "translation_changed";
}
