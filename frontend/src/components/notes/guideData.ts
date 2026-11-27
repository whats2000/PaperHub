/** The rows of the shortcuts guide, in the sections of the approved prototype. */

export type SectionId = "marks" | "lineStart" | "anywhere" | "lists" | "moving" | "keys" | "pane" | "paper";
export type Suffix = "plusSpace" | "plusEnter" | "onEmptyItem" | "atStart" | "inLastCell";
export type Sample = "bold" | "italic" | "underline" | "strike" | "code" | "hidden";

export interface Row {
  /** Catalog id: `notes:guide.rows.<id>` is the right cell, `.left.<id>` a plain left cell. */
  id: string;
  /** Literal key caps (shortcuts and Markdown are never translated). */
  keys?: string[];
  suffix?: Suffix;
  /** The left cell is a phrase, not key caps. */
  plainLeft?: string;
  right: string;
  /** A key cap closing the right cell (`notes:guide.rows.<id>Stops` follows it). */
  rightKey?: string;
  rightAfter?: string;
  /** The right cell shows the mark itself, rendered. */
  sample?: Sample;
}

export const GUIDE_SECTIONS: { id: SectionId; title: string; rows: Row[] }[] = [
  {
    id: "marks",
    title: "Marks as you type",
    rows: [
      { id: "bold", keys: ["**bold**"], right: "bold", sample: "bold" },
      { id: "italic", keys: ["*italic*", "_italic_"], right: "italic", sample: "italic" },
      { id: "underline", keys: ["__underline__"], right: "underline", sample: "underline" },
      { id: "strike", keys: ["~~strike~~"], right: "strike", sample: "strike" },
      { id: "code", keys: ["`code`"], right: "code", sample: "code" },
      { id: "hidden", keys: ["||hidden||"], right: "hidden", sample: "hidden" },
      { id: "inlineMath", keys: ["$x^2$"], right: "Inline equation (LaTeX); click it to edit" },
    ],
  },
  {
    id: "lineStart",
    title: "At the start of a line",
    rows: [
      { id: "heading", keys: ["#", "##", "###"], suffix: "plusSpace", right: "Heading 1–3" },
      { id: "bullet", keys: ["-"], suffix: "plusSpace", right: "• Bulleted list" },
      { id: "numbered", keys: ["1."], suffix: "plusSpace", right: "1. Numbered list" },
      { id: "todo", keys: ["[]"], suffix: "plusSpace", right: "☐ To-do" },
      { id: "quote", keys: ['"'], suffix: "plusSpace", right: "Quote" },
      { id: "divider", keys: ["---"], right: "Divider: starts a new note" },
      { id: "equation", keys: ["$$"], suffix: "plusEnter", right: "Block equation (a space works too)" },
      { id: "codeBlock", keys: ["```python"], suffix: "plusEnter", right: "Code block (a space works too)" },
    ],
  },
  {
    id: "anywhere",
    title: "Anywhere",
    rows: [
      { id: "slash", keys: ["/"], right: "Every block, incl. Quote from the paper" },
      { id: "toc", keys: ["/toc"], right: "Table of contents: a live list of the headings" },
      { id: "at", keys: ["@"], right: "Link a paper or section" },
      { id: "link", keys: ["[["], right: "Link a note or paper" },
      { id: "linkThisHeading", keys: ["[[#"], right: "Link a heading of this note (after a name: that note's)" },
      { id: "linkAnyHeading", keys: ["[[##"], right: "Link a heading in any note" },
      { id: "linkLabel", keys: ["|"], right: "In a [[ link: the display text follows" },
      { id: "select", plainLeft: "Select text", right: "Toolbar: bold … hide, colour, link, comment" },
      { id: "hover", plainLeft: "Hover a block", right: "+ add · ⋮⋮ drag or menu" },
      {
        id: "tableHandles",
        plainLeft: "Hover a table",
        right: "⠿ insert, align, delete or drag · ⋯ header row / column, caption, notes · + add",
      },
    ],
  },
  {
    id: "lists",
    title: "Lists",
    rows: [
      { id: "tab", keys: ["Tab"], right: "Nest under the line above" },
      { id: "shiftTab", keys: ["Shift+Tab"], right: "Step back out a level" },
      { id: "emptyEnter", keys: ["Enter"], suffix: "onEmptyItem", right: "Step out; again: back to text" },
      { id: "listBackspace", keys: ["Backspace"], suffix: "atStart", right: "Turn the item into text" },
    ],
  },
  {
    id: "moving",
    title: "Moving around",
    rows: [
      { id: "enter", keys: ["Enter"], right: "Split the line here" },
      { id: "backspace", keys: ["Backspace"], suffix: "atStart", right: "Join with the line above" },
      { id: "arrows", keys: ["↑", "↓"], right: "Move between blocks, incl. references" },
      { id: "altMove", keys: ["Alt+↑", "Alt+↓"], right: "Move the block (or the selected blocks) up or down" },
      { id: "tableTab", keys: ["Tab", "Shift+Tab"], right: "In a table: next / previous cell" },
      { id: "tableNewRow", keys: ["Tab"], suffix: "inLastCell", right: "In a table: a new row below" },
      { id: "clickRef", plainLeft: "Click a reference, heading or divider, then Enter", right: "New line below it" },
    ],
  },
  {
    id: "keys",
    title: "Keys",
    rows: [
      { id: "bius", keys: ["Ctrl+B", "I", "U"], right: "Bold, italic, underline" },
      { id: "ctrlE", keys: ["Ctrl+E"], right: "Inline code" },
      { id: "ctrlShiftS", keys: ["Ctrl+Shift+S"], right: "Strikethrough" },
      { id: "ctrlShiftM", keys: ["Ctrl+Shift+M"], right: "Comment" },
      { id: "ctrlShiftH", keys: ["Ctrl+Shift+H"], right: "Apply the last colour (text or selected cells)" },
      { id: "shiftEnter", keys: ["Shift+Enter"], right: "Line break" },
      { id: "ctrlEnter", keys: ["Ctrl+Enter"], right: "Leave a code block" },
      { id: "mathDone", keys: ["Enter", "Esc"], right: "In an equation: done (Shift+Enter: new line)" },
      { id: "find", keys: ["Ctrl+F"], right: "Find in the note (Enter: next, Shift+Enter: previous)" },
      { id: "cellMenu", keys: ["Ctrl+/", "⌘+/"], right: "Open the cell menu" },
    ],
  },
  {
    id: "pane",
    title: "The notes pane",
    rows: [
      { id: "following", plainLeft: "Following §2", right: "Click to stop the note scrolling with the paper" },
      { id: "focus", plainLeft: "Focus", right: "Fade the other notes and their marks", rightKey: "Esc", rightAfter: "stops" },
      { id: "fold", plainLeft: "⌄ by a heading or list item", right: "Fold what is under it (Ctrl+Shift+[ / ])" },
      { id: "trash", plainLeft: "Trash on a block", right: "Delete, with Undo" },
      { id: "tocRail", plainLeft: "Lines at the right edge", right: "Table of contents: hover to open, click to jump" },
      { id: "tablePresets", plainLeft: "⋯ › All borders / Paper", right: "Re-draws this table; the next new table uses it" },
      { id: "tableBorders", plainLeft: "Cell menu › Borders…", right: "Set any line between the selected cells, thin or thick" },
      { id: "tableMerge", plainLeft: "Cell menu › Merge / Split", right: "Join the selected cells into one, or split a merged one" },
    ],
  },
  {
    id: "paper",
    title: "On the paper",
    rows: [
      { id: "selectPaper", plainLeft: "Select text", right: "Pick a style and a colour: it goes to the note" },
      { id: "highlighter", plainLeft: "Highlighter", right: "Drag over words, or click a figure" },
      { id: "box", plainLeft: "Box", right: "Drag over a figure or equation" },
      { id: "clickMark", plainLeft: "Click a mark", right: "Opens its note" },
      {
        id: "inlineCite",
        plainLeft: "Mark a short passage",
        right: "It lands inline at the caret; hover a citation to switch form",
      },
    ],
  },
];

export const SUFFIX_EN: Record<Suffix, string> = {
  plusSpace: "+ space",
  plusEnter: "+ Enter",
  onEmptyItem: "on an empty item",
  atStart: "at the start",
  inLastCell: "in the last cell",
};
