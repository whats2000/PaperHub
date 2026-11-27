import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { colorKeys } from "@/components/notes/colorKeys";
import { selectCells } from "@/components/notes/tableMerge";
import { cleanupEditors, makeEditor, press, type AnyEditor } from "@/components/notes/testEditor";
import { useNotesStore } from "@/store/notes";

const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));

afterEach(cleanupEditors);
beforeEach(() => {
  useNotesStore.setState({ lastColor: null });
  toast.mockReset();
});

const ctrlShiftH = (editor: AnyEditor) => press(editor, { key: "h", ctrlKey: true, shiftKey: true });

function select(editor: AnyEditor, word: string) {
  let from = -1;
  editor._tiptapEditor.state.doc.descendants((node, pos) => {
    if (from < 0 && node.isText && node.text!.includes(word)) from = pos + node.text!.indexOf(word);
  });
  editor._tiptapEditor.commands.setTextSelection({ from, to: from + word.length });
}

describe("Ctrl+Shift+H", () => {
  it("applies the last colour to the selected words", () => {
    const editor = makeEditor([colorKeys], [{ id: "p", type: "paragraph", content: "one two" }]);
    useNotesStore.getState().setLastColor({ kind: "text", color: "blue" });
    select(editor, "two");
    ctrlShiftH(editor);
    expect((editor.document[0]!.content as { styles: object }[])[1]!.styles).toEqual({ textColor: "blue" });
  });

  it("applies it to the selected cells", () => {
    const editor = makeEditor([colorKeys], [
      {
        id: "t",
        type: "table",
        content: { type: "tableContent", rows: [{ cells: ["a", "b"] }, { cells: ["c", "d"] }] },
      },
    ]);
    useNotesStore.getState().setLastColor({ kind: "background", color: "green" });
    selectCells(editor, [0, 0], [0, 1]);
    ctrlShiftH(editor);
    const rows = (editor.document[0]!.content as { rows: { cells: { props: Record<string, unknown> }[] }[] }).rows;
    expect(rows[0]!.cells.map((c) => c.props.backgroundColor)).toEqual(["green", "green"]);
    expect(rows[1]!.cells.map((c) => c.props.backgroundColor)).toEqual(["default", "default"]);
  });

  it("says how to pick one first when no colour was used yet", () => {
    const editor = makeEditor([colorKeys], [{ id: "p", type: "paragraph", content: "one two" }]);
    select(editor, "two");
    ctrlShiftH(editor);
    expect(toast).toHaveBeenCalledTimes(1);
    expect((editor.document[0]!.content as { styles: object }[])[0]!.styles).toEqual({});
  });
});
