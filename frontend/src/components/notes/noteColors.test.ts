import { afterEach, describe, expect, it } from "vitest";

import {
  NOTE_COLORS,
  applyBlockColor,
  applyCellColor,
  blockColor,
  blockTakesColor,
  applyTextColor,
  cellColorState,
  colorName,
  isNoteColor,
  selectionColor,
} from "@/components/notes/noteColors";
import { selectCells } from "@/components/notes/tableMerge";
import { cleanupEditors, makeEditor, type AnyEditor } from "@/components/notes/testEditor";

afterEach(cleanupEditors);

/** Select `word` in the document's text. */
function select(editor: AnyEditor, word: string) {
  let from = -1;
  editor._tiptapEditor.state.doc.descendants((node, pos) => {
    if (from < 0 && node.isText && node.text!.includes(word)) from = pos + node.text!.indexOf(word);
  });
  editor._tiptapEditor.commands.setTextSelection({ from, to: from + word.length });
}

type Run = { type: string; text: string; styles: Record<string, unknown> };
const runs = (editor: AnyEditor, i = 0) => editor.document[i]!.content as unknown as Run[];

describe("the palette", () => {
  it("is BlockNote's colours without yellow (yellow is for citations)", () => {
    expect(NOTE_COLORS).toEqual(["gray", "brown", "orange", "green", "blue", "purple", "pink", "red"]);
    expect(isNoteColor("yellow")).toBe(false);
    expect(isNoteColor("rgb(1, 2, 3)")).toBe(false);
    expect(isNoteColor("blue")).toBe(true);
  });

  it("names each swatch by kind", () => {
    const en = (_k: string, fallback: string, o?: Record<string, string>) =>
      fallback.replace("{{color}}", o?.color ?? "");
    expect(colorName("text", "default", en)).toBe("Default text colour");
    expect(colorName("background", "default", en)).toBe("No background");
    expect(colorName("text", "blue", en)).toBe("Blue text");
    expect(colorName("background", "red", en)).toBe("Red background");
  });
});

describe("text colour", () => {
  const doc = [{ id: "p1", type: "paragraph", content: "one two three" }];

  it("colours only the selected words", () => {
    const editor = makeEditor([], doc);
    select(editor, "two");
    applyTextColor(editor, "text", "blue");
    expect(runs(editor)).toEqual([
      { type: "text", text: "one ", styles: {} },
      { type: "text", text: "two", styles: { textColor: "blue" } },
      { type: "text", text: " three", styles: {} },
    ]);
    expect(selectionColor(editor)).toEqual({ kind: "text", color: "blue" });
  });

  it("gives one piece of text one colour: a background replaces its text colour", () => {
    const editor = makeEditor([], doc);
    select(editor, "two");
    applyTextColor(editor, "text", "blue");
    select(editor, "two");
    applyTextColor(editor, "background", "red");
    expect(runs(editor)[1]).toEqual({ type: "text", text: "two", styles: { backgroundColor: "red" } });
    expect(selectionColor(editor)).toEqual({ kind: "background", color: "red" });
  });

  it("default clears the colour, as one undo step each", () => {
    const editor = makeEditor([], doc);
    select(editor, "two");
    applyTextColor(editor, "text", "green");
    select(editor, "two");
    applyTextColor(editor, "text", "default");
    expect(runs(editor)).toEqual([{ type: "text", text: "one two three", styles: {} }]);
    editor.undo();
    expect(runs(editor)[1]!.styles).toEqual({ textColor: "green" });
  });

  it("reads no current colour for plain or mixed text", () => {
    const editor = makeEditor([], doc);
    select(editor, "two");
    expect(selectionColor(editor)).toBeNull();
    applyTextColor(editor, "text", "blue");
    editor._tiptapEditor.commands.setTextSelection({ from: 1, to: 9 });
    expect(selectionColor(editor)).toBeNull();
  });

  it("keeps bold and the other styles", () => {
    const editor = makeEditor([], [{ id: "p1", type: "paragraph", content: [{ type: "text", text: "bold", styles: { bold: true } }] }]);
    select(editor, "bold");
    applyTextColor(editor, "background", "pink");
    expect(runs(editor)[0]!.styles).toEqual({ bold: true, backgroundColor: "pink" });
  });
});

const table = (cells: unknown[][]) => ({
  id: "t1",
  type: "table",
  content: { type: "tableContent", headerRows: 1, rows: cells.map((c) => ({ cells: c })) },
});
const cell = (text: string, props: Record<string, unknown> = {}) => ({
  type: "tableCell",
  props,
  content: [{ type: "text", text, styles: {} }],
});
type Cell = { props: Record<string, unknown>; content: Run[] };
const cellAt = (editor: AnyEditor, r: number, c: number) =>
  (editor.document[0]!.content as unknown as { rows: { cells: Cell[] }[] }).rows[r]!.cells[c]!;

describe("cell colour", () => {
  const doc = () => [
    table([
      [cell("Method"), cell("Roof")],
      [cell("RoboTTT"), cell("15 / 20", { backgroundColor: "green" })],
    ]),
  ];

  it("colours every selected cell, one colour a cell", () => {
    const editor = makeEditor([], doc());
    selectCells(editor, [1, 0], [1, 1]);
    applyCellColor(editor, "background", "blue");
    expect(cellAt(editor, 1, 0).props).toMatchObject({ backgroundColor: "blue", textColor: "default" });
    expect(cellAt(editor, 1, 1).props).toMatchObject({ backgroundColor: "blue", textColor: "default" });
    selectCells(editor, [1, 1], [1, 1]);
    applyCellColor(editor, "text", "red");
    expect(cellAt(editor, 1, 1).props).toMatchObject({ backgroundColor: "default", textColor: "red" });
    expect(cellAt(editor, 1, 0).props).toMatchObject({ backgroundColor: "blue" });
  });

  it("reads the selected cells' colour only when they share one", () => {
    const editor = makeEditor([], doc());
    selectCells(editor, [1, 1], [1, 1]);
    expect(cellColorState(editor._tiptapEditor.state)).toEqual({ kind: "background", color: "green" });
    selectCells(editor, [1, 0], [1, 1]);
    expect(cellColorState(editor._tiptapEditor.state)).toBeNull();
  });

  it("A▾ on words in a coloured cell colours the words and leaves the cell's colour", () => {
    const editor = makeEditor([], doc());
    select(editor, "20");
    expect(selectionColor(editor)).toBeNull();
    applyTextColor(editor, "background", "pink");
    const c = cellAt(editor, 1, 1);
    expect(c.props).toMatchObject({ backgroundColor: "green" });
    expect(c.content).toEqual([
      { type: "text", text: "15 / ", styles: {} },
      { type: "text", text: "20", styles: { backgroundColor: "pink" } },
    ]);
  });
});

describe("block colour (⋮⋮ → Colours…)", () => {
  const doc = () => [
    { id: "p1", type: "paragraph", content: "one" },
    { id: "p2", type: "paragraph", props: { backgroundColor: "yellow" }, content: "stored yellow" },
  ];

  it("sets one colour on the block, BlockNote's props, as one undo step", () => {
    const editor = makeEditor([], doc());
    applyBlockColor(editor, "p1", "background", "blue");
    expect(editor.getBlock("p1")!.props).toMatchObject({ backgroundColor: "blue", textColor: "default" });
    applyBlockColor(editor, "p1", "text", "red");
    expect(editor.getBlock("p1")!.props).toMatchObject({ backgroundColor: "default", textColor: "red" });
    editor.undo();
    expect(editor.getBlock("p1")!.props).toMatchObject({ backgroundColor: "blue" });
  });

  it("reads a block's palette colour; a stored yellow is kept but is no swatch", () => {
    const editor = makeEditor([], doc());
    applyBlockColor(editor, "p1", "background", "green");
    expect(blockColor(editor.getBlock("p1")!.props)).toEqual({ kind: "background", color: "green" });
    expect(blockColor(editor.getBlock("p2")!.props)).toBeNull();
    expect(editor.getBlock("p2")!.props).toMatchObject({ backgroundColor: "yellow" });
  });

  it("offers the colours only on blocks that hold them (not a table)", () => {
    const editor = makeEditor([], [...doc(), { id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: ["a"] }] } }]);
    expect(blockTakesColor(editor, editor.getBlock("p1")!)).toBe(true);
    expect(blockTakesColor(editor, editor.getBlock("t")!)).toBe(false);
  });
});
