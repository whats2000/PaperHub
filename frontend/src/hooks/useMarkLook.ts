/** How a mark is drawn now. A mark's look belongs to the mark: every place
 * that shows it reads it here, never from an editor's own copy of a block
 * (the editor's undo may hold an older one). */
import { useEffect } from "react";

import { MARK_TYPES } from "@/lib/marks/blockTypes";
import { kindAndStyle } from "@/lib/marks/palette";
import { useTrWordsStore, wordsState, type WordsState } from "@/lib/marks/trWords";
import { useMarksStore } from "@/store/marks";
import { useNotesStore } from "@/store/notes";
import type { Mark, MarkKind, MarkLook } from "@/types/notes";

/** A block's or a mark's kind, style and colour, read the new way. */
export function readLook(p: { kind?: unknown; style?: unknown; color?: unknown }): MarkLook & { kind: MarkKind } {
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { ...kindAndStyle({ kind: text(p.kind), style: text(p.style) }), color: text(p.color) };
}

function findMark(byPaper: Record<number, Mark[]>, markId: string): Mark | undefined {
  if (!markId) return undefined;
  for (const list of Object.values(byPaper)) {
    const m = list.find((x) => x.id === markId);
    if (m) return m;
  }
  return undefined;
}

/** The mark as the marks store has it; else (its paper's marks aren't
 * loaded) a loaded note's saved block showing it; else `fallback`. */
export function useMarkLook(
  markId: string,
  fallback: { kind?: unknown; style?: unknown; color?: unknown },
): MarkLook & { kind: MarkKind } {
  const mark = useMarksStore((s) => findMark(s.marksByPaper, markId));
  const saved = useNotesStore((s) => {
    if (mark || !markId) return undefined;
    for (const n of Object.values(s.notes)) {
      const b = n.blocks.find((x) => MARK_TYPES.has(x.type) && x.props.markId === markId);
      if (b) return b.props;
    }
    return undefined;
  });
  return readLook(mark ?? saved ?? fallback);
}

/** The mark as the marks store has it, whichever paper it is on. */
export function useMarkById(markId: string): Mark | undefined {
  return useMarksStore((s) => findMark(s.marksByPaper, markId));
}

/** What became of a mark's translated words, as its paper shows it; else
 * (its paper's marks aren't loaded, so no reader has looked) whether they
 * are gone by `changed`. */
export function useWordsState(markId: string, changed: boolean): WordsState {
  const mark = useMarksStore((s) => findMark(s.marksByPaper, markId));
  return useTrWordsStore((s) => (mark ? wordsState(mark, s) : changed ? "gone" : "there"));
}

const asked = new Set<number>();

/** Loads a paper's marks once (a note can be open without its paper);
 * returns whether the paper's marks are here and `markId` is not one. */
export function useMarkGone(paperId: number | null, markId: string): boolean {
  const loaded = useMarksStore((s) => paperId !== null && s.marksByPaper[paperId] !== undefined);
  const known = useMarksStore((s) => findMark(s.marksByPaper, markId) !== undefined);
  useEffect(() => {
    if (paperId === null || loaded || !markId || asked.has(paperId)) return;
    asked.add(paperId);
    void useMarksStore
      .getState()
      .refetchMarks(paperId)
      .catch(() => undefined)
      .finally(() => asked.delete(paperId));
  }, [paperId, loaded, markId]);
  return loaded && !known;
}
