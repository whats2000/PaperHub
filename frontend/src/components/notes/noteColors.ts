/** Text colour, background and cell colour (the bar's A▾, the cell menu's
 * Colours…, Ctrl+Shift+H).
 *
 * Inline colours are BlockNote's own `textColor` / `backgroundColor` styles;
 * a cell's is its `tableCell` attribute of the same names. One piece of text,
 * and one cell, has one colour: picking one clears the other kind. The
 * palette is BlockNote's without yellow (yellow is for citations).
 */
import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

import { tableSelection } from "./tableMerge";

export const NOTE_COLORS = ["gray", "brown", "orange", "green", "blue", "purple", "pink", "red"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
export type ColorKind = "text" | "background";
export type ColorValue = NoteColor | "default";
export interface PickedColor {
  kind: ColorKind;
  color: ColorValue;
}

export const isNoteColor = (v: unknown): v is NoteColor =>
  typeof v === "string" && (NOTE_COLORS as readonly string[]).includes(v);

/** The mark / attribute of each kind. */
export const COLOR_ATTR: Record<ColorKind, "textColor" | "backgroundColor"> = {
  text: "textColor",
  background: "backgroundColor",
};

const COLOR_EN: Record<NoteColor, string> = {
  gray: "Gray",
  brown: "Brown",
  orange: "Orange",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  red: "Red",
};

type Translate = (key: string, fallback: string, options?: Record<string, string>) => string;

/** A swatch's name ("Blue text", "No background"). */
export function colorName(kind: ColorKind, color: ColorValue, t: Translate): string {
  if (color === "default") {
    return kind === "text"
      ? t("notes:textColors.defaultText", "Default text colour")
      : t("notes:textColors.noBackground", "No background");
  }
  const name = t(`notes:textColors.${color}`, COLOR_EN[color]);
  return kind === "text"
    ? t("notes:textColors.textNamed", "{{color}} text", { color: name })
    : t("notes:textColors.backgroundNamed", "{{color}} background", { color: name });
}

/** The CSS colour a swatch or the A's underline draws (the theme's value). */
export function colorVar(kind: ColorKind, color: NoteColor): string {
  return `var(--bn-colors-highlights-${color}-${kind === "text" ? "text" : "background"})`;
}

// --- text ----------------------------------------------------------------------

interface ColorEditor {
  _tiptapEditor: { view: EditorView; state: EditorState };
}

const viewOf = (editor: unknown) => (editor as ColorEditor)._tiptapEditor.view;

function colorOfMarks(marks: readonly Mark[]): PickedColor | null {
  for (const kind of ["background", "text"] as const) {
    const m = marks.find((x) => x.type.name === COLOR_ATTR[kind]);
    const v: unknown = m?.attrs.stringValue;
    if (isNoteColor(v)) return { kind, color: v };
  }
  return null;
}

/** The selected text's own colour (never its cell's): the colour every
 * selected character shares, else null (plain or mixed). */
export function selectionColor(editor: unknown): PickedColor | null {
  const state = viewOf(editor).state;
  const { from, to, empty } = state.selection;
  if (empty) return colorOfMarks(state.storedMarks ?? state.selection.$from.marks());
  let first: PickedColor | null | undefined;
  let mixed = false;
  state.doc.nodesBetween(from, to, (node) => {
    if (mixed) return false;
    if (!node.isText) return true;
    const c = colorOfMarks(node.marks);
    if (first === undefined) first = c;
    else if (first?.kind !== c?.kind || first?.color !== c?.color) mixed = true;
    return false;
  });
  return mixed || !first ? null : first;
}

/** Colour the selected text (`default`: no colour), as one undo step: both
 * kinds are cleared first, so a piece of text has one colour. */
export function applyTextColor(editor: unknown, kind: ColorKind, color: ColorValue): void {
  const view = viewOf(editor);
  const { state } = view;
  const tr = state.tr;
  const types = (["text", "background"] as const).map((k) => state.schema.marks[COLOR_ATTR[k]]).filter(Boolean);
  for (const range of state.selection.ranges) {
    const from = range.$from.pos;
    const to = range.$to.pos;
    if (from === to) continue;
    for (const type of types) tr.removeMark(from, to, type);
    if (color !== "default") {
      const type = state.schema.marks[COLOR_ATTR[kind]];
      if (type) tr.addMark(from, to, type.create({ stringValue: color }));
    }
  }
  if (tr.docChanged) view.dispatch(tr);
}

// --- cells ---------------------------------------------------------------------

/** The selected cells (a cell selection's, else the caret's cell) with
 * their document positions. */
function selectedCells(state: EditorState): { pos: number; node: PMNode }[] {
  const sel = state.selection;
  if (sel instanceof CellSelection) {
    const out: { pos: number; node: PMNode }[] = [];
    sel.forEachCell((node, pos) => out.push({ pos, node }));
    return out;
  }
  const t = tableSelection(state);
  if (!t) return [];
  const map = TableMap.get(t.table);
  const rect = { left: t.rect.c0, top: t.rect.r0, right: t.rect.c1 + 1, bottom: t.rect.r1 + 1 };
  return [...new Set(map.cellsInRect(rect))].map((rel) => {
    const pos = t.tablePos + 1 + rel;
    return { pos, node: state.doc.nodeAt(pos)! };
  });
}

function cellColor(node: PMNode): PickedColor | null {
  const bg: unknown = node.attrs.backgroundColor;
  if (isNoteColor(bg)) return { kind: "background", color: bg };
  const fg: unknown = node.attrs.textColor;
  return isNoteColor(fg) ? { kind: "text", color: fg } : null;
}

/** The selected cells' colour when they all share one, else null. */
export function cellColorState(state: EditorState): PickedColor | null {
  const cells = selectedCells(state);
  if (!cells.length) return null;
  const first = cellColor(cells[0]!.node);
  if (!first) return null;
  return cells.every((c) => {
    const x = cellColor(c.node);
    return x?.kind === first.kind && x.color === first.color;
  })
    ? first
    : null;
}

/** Whether a cell selection (one or more whole cells) is the selection. */
export const isCellSelection = (state: EditorState) => state.selection instanceof CellSelection;

/** Colour the selected cells, one colour a cell, as one undo step. */
export function applyCellColor(editor: unknown, kind: ColorKind, color: ColorValue): boolean {
  const view = viewOf(editor);
  const cells = selectedCells(view.state);
  if (!cells.length) return false;
  const tr: Transaction = view.state.tr;
  for (const { pos, node } of cells) {
    tr.setNodeMarkup(pos, undefined, {
      ...node.attrs,
      backgroundColor: kind === "background" ? color : "default",
      textColor: kind === "text" ? color : "default",
    });
  }
  view.dispatch(tr);
  return true;
}

// --- blocks (⋮⋮ → Colours…) ------------------------------------------------------

/** A block's palette colour from its props (BlockNote's `textColor` /
 * `backgroundColor`), the background first; a colour outside the palette
 * (a stored yellow) is kept on the block but rings no swatch. */
export function blockColor(props: Record<string, unknown> | undefined): PickedColor | null {
  const bg: unknown = props?.backgroundColor;
  if (isNoteColor(bg)) return { kind: "background", color: bg };
  const fg: unknown = props?.textColor;
  return isNoteColor(fg) ? { kind: "text", color: fg } : null;
}

interface BlockEditor {
  schema: { blockSchema: Record<string, { propSchema: Record<string, unknown> }> };
  updateBlock: (id: string, update: never) => unknown;
}

/** Whether a block's type has BlockNote's colour props (a table has none). */
export function blockTakesColor(editor: unknown, block: { type: string }): boolean {
  const props = (editor as BlockEditor).schema.blockSchema[block.type]?.propSchema ?? {};
  return "textColor" in props || "backgroundColor" in props;
}

/** One colour on a block (`default`: none), as one undo step. */
export function applyBlockColor(editor: unknown, blockId: string, kind: ColorKind, color: ColorValue): void {
  const ed = editor as BlockEditor & { getBlock: (id: string) => { type: string } | undefined };
  const block = ed.getBlock(blockId);
  if (!block) return;
  const has = ed.schema.blockSchema[block.type]?.propSchema ?? {};
  const props: Record<string, string> = {};
  if ("textColor" in has) props.textColor = kind === "text" ? color : "default";
  if ("backgroundColor" in has) props.backgroundColor = kind === "background" ? color : "default";
  ed.updateBlock(blockId, { props } as never);
}
