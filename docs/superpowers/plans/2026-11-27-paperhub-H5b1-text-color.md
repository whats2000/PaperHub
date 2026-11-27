# H5b.1 — Text colour and background: the bar's A▾, the table's ⋮ → Colours…

> Executed inline (superpowers:executing-plans) by the porting agent. Steps are TDD: failing test, code, commit.

**Goal:** Port the approved demo feature `text-color` (board item `text-color`, `notes-demo.html` → `colorPop`, `TableW.colorMenu` / `applyColor`, `--tc-*` / `--bc-*`) into the notes editor, end to end: editor, store, agent table edits, Markdown and `.docx` export.

**Architecture:** Inline colours are BlockNote's own `textColor` / `backgroundColor` styles (already in the schema; the editor never offered them). A cell colour is BlockNote's own `tableCell` attribute `backgroundColor` / `textColor`; it lives in the table's `tableContent` next to `colspan` / `rowspan`, so it travels with the table like its lines do. One piece of text, and one cell, has one colour: picking one clears the other kind. The palette is BlockNote's minus yellow (yellow is for citations): gray, brown, orange, green, blue, purple, pink, red.

**Spec:** SRS §III-10.5 H5b, the notes editor bullets (updated by this change in its own `docs(srs)` commit).

## Rulings

1. **Values.** Palette names only (`gray` … `red`) or `default`. Anything else (a pasted `rgb(…)`, `yellow`) is dropped by the table clean-up and by export; the backend refuses a cell colour outside the palette and a cell with both kinds.
2. **Current colour** in the menu reads only the selected text's own marks, never the cell's colour. The last colour used is the viewer's (persisted in the notes store like `tablePreset`), shown as the A's underline (current text colour before any use) and as the menu's "Last used" row; Ctrl+Shift+H applies it to the selected text, or to the selected cells (a cell selection).
3. **Menu.** One swatch grid component for both entries: a row of 9 text swatches (default + 8), a row of 9 background swatches, the hovered/focused name underneath (aria-live), the current colour ringed blue (`aria-pressed`). Arrows move (rows of 9), Enter / Space apply, Esc closes: from A▾ back to A▾ with the selection unchanged, from the cell menu back to ⋮. It is a `ui/` popover (`zoom-in-95` from its anchor, `zoom-out-95` back into it, `motion-reduce:animate-none`), portalled into BlockNote's portal element so the bar stays open while focus is in it.
4. **Bar.** A▾ sits after Hide, before the separator and Link. The bar wraps (`flex-wrap`) and is at most the editor's width minus 16 px, so a narrow pane gets two rows instead of a clipped bar.
5. **Drawing.** Light mode keeps BlockNote's values. Dark mode overrides `--bn-colors-highlights-*-background` with the demo's Notion-like tints; text stays light. An inline background is drawn behind the words only (radius 3 px, padding 0 1px, cloned per line) and its words take the foreground colour; inside a coloured cell inline colours draw exactly the same.
6. **Agent edits.** The agent reads and writes tables as GFM (no colours). `merge_table` gives each new cell the colour of the old cell whose runs it took (same text: that cell; changed text in place: the cell in its place); new cells have none. Run-level colours survive through `preserve_runs` as other styles do.
7. **Export.** Markdown: `<span style="color:#…">` / `<span style="background-color:#…">` (light values); a table with any coloured cell is written as an HTML table (as merged tables are) with the cell's `style`. `.docx`: coloured text as pandoc spans with a custom character style `PaperHub Text <c>` / `PaperHub Background <c>`, whose colour / shading the post-pass writes into `styles.xml`; a coloured cell gets `w:shd` (background) or a run colour (text) in the table post-pass.
8. No migration: no stored note has a colour (the backend refused cell colours and no UI made inline ones).

## Tasks

1. Frontend palette + helpers (`noteColors.ts`): palette, names, `selectionColor`, `applyTextColor`, `cellColorState`, `applyCellColor`; tests against a real editor.
2. Table clean-up keeps palette cell / run colours, one per cell (`tableKeys.ts`); tests.
3. Swatch menu component (`ColorMenu.tsx`): layout, names, keys, pressed state; tests.
4. Formatting bar A▾ + Ctrl+Shift+H + store `lastColor` + wrapping; tests.
5. Cell menu "Colours…" + picker beside ⋮; tests.
6. CSS tokens and drawing (light / dark).
7. i18n in en / zh-TW / zh-CN / ja; guide row for Ctrl+Shift+H.
8. Backend: `check_table` accepts palette cell colours; `merge_table` keeps them; tests.
9. Backend export: Markdown spans + HTML coloured tables; `.docx` styles + cell shading; tests.
10. SRS bullets (`docs(srs)`).
11. Gates + live check on the :4173 / :8110 copy.
