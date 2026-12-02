/** Whether the translated words a mark was made on are really gone: the one
 * answer for the paper, the note and the note card (Plan H5b.1).
 *
 * The paragraph's loaded translation, in the mark's language, decides; a
 * reader that has one reports what it sees (`sawWords`). Until then (and
 * with translation off, in another language, loading or failed, which say
 * nothing about the words) the last one seen counts, else what the server
 * stored. A newer stored status, or other words in the mark, start over.
 *
 * With its words gone, a mark is not drawn: its block offers to put it on
 * words of the new translation (board item tr-many). A reader reports
 * whether it has found its original paragraph (`lookedForOriginal`), "not
 * found" only once that is final: then there is nothing to put it on. */
import { create } from "zustand";

import type { Mark, MarkPiece } from "@/types/notes";

interface Seen {
  /** What was judged: the status stored then, and the words. */
  of: string;
  found: boolean;
}

interface TrWordsStore {
  /** Whether each mark's words were there, when last seen. */
  seen: Readonly<Record<string, Seen>>;
  /** Whether each mark's original paragraph was found, when last looked for. */
  looked: Readonly<Record<string, Seen>>;
}

export const useTrWordsStore = create<TrWordsStore>()(() => ({ seen: {}, looked: {} }));

/** A piece the mark still shows (not erased, moved out or lost). */
export const isLivePiece = (p: MarkPiece) => !p.erased && !p.removed && !p.lost;

// The words it is judged by: those it was moved onto, if it was (a folded
// piece has none).
const judged = (m: Mark) =>
  JSON.stringify([
    m.status,
    m.lang,
    m.pieces.filter(isLivePiece).map((p) => (p.tr_folded ? null : (p.tr_now?.quote ?? p.quote))),
  ]);

const soughtIn = (m: Mark) =>
  JSON.stringify([m.paper_content_id, m.view, m.pieces.filter(isLivePiece).map((p) => [p.quote, p.orig])]);

/** A loaded translation of the mark's paragraph, in its language, holds all
 * of its words (or not: one missing piece is a change of the whole mark, as
 * the server judges it). */
export function sawWords(m: Mark, found: boolean): void {
  const of = judged(m);
  const was = useTrWordsStore.getState().seen[m.id];
  if (was?.of === of && was.found === found) return;
  useTrWordsStore.setState((s) => ({ seen: { ...s.seen, [m.id]: { of, found } } }));
}

/** A reader of the mark's paper found its original paragraph there (with a
 * place to draw it), or can say for certain that it isn't there. Not while
 * the paper is still loading or being typeset, nor for a mark it hides. */
export function lookedForOriginal(m: Mark, found: boolean): void {
  const of = soughtIn(m);
  const was = useTrWordsStore.getState().looked[m.id];
  if (was?.of === of && was.found === found) return;
  useTrWordsStore.setState((s) => ({ looked: { ...s.looked, [m.id]: { of, found } } }));
}

/** Whether a mark's translated words are gone. */
export function wordsGone(m: Mark, seen = useTrWordsStore.getState().seen): boolean {
  if (!m.lang || m.status === "lost") return false;
  const last = seen[m.id];
  return last?.of === judged(m) ? !last.found : m.status === "translation_changed";
}

/** A mark's words are in the translation (`there`); gone, and it waits to
 * be put on words of the new translation (`gone`); or gone, and a reader has
 * looked and its paragraph isn't in the paper, so the quote is only kept
 * (`kept`). */
export type WordsState = "there" | "gone" | "kept";

export function wordsState(m: Mark, s: TrWordsStore = useTrWordsStore.getState()): WordsState {
  if (!wordsGone(m, s.seen)) return "there";
  const last = s.looked[m.id];
  return last?.of === soughtIn(m) && !last.found ? "kept" : "gone";
}
