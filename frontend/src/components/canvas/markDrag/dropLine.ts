/** Where a drag over a note drops (H5b.1 drag to note): the gap between two
 * top-level blocks, Notion's drop line. Pure geometry, kept apart so it is
 * testable without a layout engine. */

export interface BlockBox {
  id: string;
  top: number;
  bottom: number;
}

export interface DropGap {
  /** The block the drop goes right after (null: above the first block, or
   * an empty note). */
  after: string | null;
  /** Above the first block (a note with blocks). */
  atStart: boolean;
  /** Where the line is drawn (window y). */
  y: number;
}

/** The gap above the first block whose middle is below `y`; past the last
 * block's middle, after the last block. */
export function dropGap(blocks: readonly BlockBox[], y: number, emptyTop = 0): DropGap {
  if (!blocks.length) return { after: null, atStart: false, y: emptyTop };
  const idx = blocks.findIndex((b) => y < (b.top + b.bottom) / 2);
  if (idx === 0) return { after: null, atStart: true, y: blocks[0]!.top - 2 };
  if (idx < 0) {
    const last = blocks[blocks.length - 1]!;
    return { after: last.id, atStart: false, y: last.bottom + 2 };
  }
  const prev = blocks[idx - 1]!;
  const next = blocks[idx]!;
  return { after: prev.id, atStart: false, y: (prev.bottom + next.top) / 2 };
}
