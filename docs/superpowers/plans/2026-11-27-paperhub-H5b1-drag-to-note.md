# H5b.1 Drag to note — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reading mark of paper A can be filed in paper B's note — through a "放到 ▾" destination in the mark popover, the figure popover and the highlighter row, or by dragging a selection / figure into the notes — while every shipped mark behaviour stays.

**Architecture:** The server stores which note holds each mark (`note_marks.note_id`, nullable = the paper's own note, backfilled). The frontend keeps a per-chat, in-memory destination (`store/markDest.ts`: which paper's note) that follows the caret and the dropdown; the save path sends it as `note_paper_id`. A mark filed in another paper's note opens the note card instead of the notes pane, so the reader never switches. A pointer-driven drag layer (`components/canvas/markDrag/`) shows a ghost, a Notion drop line, springs on tabs and files the mark where it is released.

**Tech Stack:** FastAPI + aiosqlite (backend), React 19 + Zustand + BlockNote + Tailwind v4 + react-i18next (frontend), Vitest/RTL, pytest.

**Spec:** board item `drag-to-note` (demo `notes-demo.html`, texts in `dtn_texts.txt`); SRS `docs/superpowers/specs/2026-05-17-paperhub-srs.md` H5b marks/notes bullets (updated in the last task).

## Decision (user, 2026-11-27): the panes always stay synced

The reader and the notes pane keep showing the same paper (shipped). Nothing decouples them: no held note, no `.dtn-held` chip. Consequences, all binding:

- The destination remembers **which note and which place** per chat, in memory. It survives the reader (and with it the notes) moving to another paper. It resets when the user clicks into another note, switches a tab in the **notes pane's own tab bar**, or reloads.
- A mark that lands in **another paper's note** is not opened in the notes pane (that would switch the reader). The shipped note card opens beside the mark instead, headed 「記在 B 筆記 › §」 with 「在 B 筆記中開啟」; that link switches both panes as shipped. A mark into the paper's own note keeps `openAfterMark` as shipped.
- During a drag, a 0.5 s hover on a notes paper tab switches that tab **as shipped (both panes)** and the drag continues; a drop on a paper tab files the mark at that note's last edited place, then switches to it (both panes).
- Side by side: as shipped — no card while the notes pane is on screen for an own-note mark; the block scrolls into view and flashes.
- Follow: unchanged (the panes never come apart).
- Clicking a cross-note mark on the paper opens its card (never the notes pane), for the same reason.

## Global Constraints

- `uv` only; Conventional Commits, focused, each ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; never push/merge.
- Do not edit the text-color agent's files: `ColorMenu.tsx`, `FormattingBar.tsx`, `NoteTableHandles.tsx`, `TextColorBar.test.tsx`, `noteColors.ts`, `tableKeys.ts`, backend table check/merge/export colour code. Never stage `backend/src/paperhub/notes/markdown_inline.py` / `backend/tests/notes/test_markdown_inline.py`.
- Every user-facing string through `t()` in en / zh-TW / zh-CN / ja (`notes` namespace, new `markDest.*` / `markDrag.*` keys); re-read each locale file before editing.
- Every appear / disappear animates in the gesture's direction and respects `prefers-reduced-motion`.
- The migration runs on the copy workspace only (`D:/paperhub-scratch-h5b1-t11`), dry run then real; the live workspace waits for the user.
- Measurements to hit: mark popover ≈290 × 36 px plus one destination row ≈68 px total; the dropdown floats and never resizes or moves the popover.

## Review Focus

1. A destination note deleted or its paper removed from the chat while picked → falls back to the marked paper's own note (test in Task 4).
2. Switching chat and back → the destination shown is that chat's, never the previous chat's (Task 4).
3. A highlighter stroke whose pen-session mark lives in another note than the current destination → the server refuses the join (422) and the stroke becomes its own mark (Task 2 + existing `refusedJoin` path).
4. Undo / redo of a cross-note mark → the block leaves / returns in B's note, not A's (Task 2 test on delete/restore through `_note_id`).
5. A drag cancelled with Esc after the tabs sprang to notes → the reader tab comes back and the ghost flies to the source (Task 8).

---

### Task 1: `note_marks.note_id` column + backfill CLI

**Files:**
- Modify: `backend/src/paperhub/db/schema.sql` (note_marks), `backend/src/paperhub/db/migrate.py` (idempotent `ALTER TABLE note_marks ADD COLUMN note_id INTEGER REFERENCES notes(id)`)
- Create: `backend/src/paperhub/cli/backfill_mark_notes.py`, `backend/tests/cli/test_backfill_mark_notes.py`
- Modify: `backend/pyproject.toml` (`paperhub-backfill-mark-notes`), `backend/scripts/reingest_all_papers.ps1` (step 24/24)

**Interfaces:** Produces `async def backfill(db_path: Path, *, dry_run: bool) -> dict[str, int]` returning `{"checked", "filled", "already", "no_note"}`.

- [ ] Test: a legacy row (`note_id` NULL) gets its paper's note id; a second run fills 0; `--dry-run` writes nothing; a mark whose paper has no note counts `no_note`.
- [ ] Implement; run `uv run pytest tests/cli/test_backfill_mark_notes.py`.
- [ ] Wire step `24/24 marks: the note that holds each` into the script header + `Invoke-Step`.
- [ ] Commit `feat(notes): store the note that holds each mark`.

### Task 2: marks filed in any paper's note (server)

**Files:** `backend/src/paperhub/notes/marks.py`, `backend/src/paperhub/api/marks.py`, `backend/src/paperhub/notes/ops.py` (`_follow_cites`), `backend/src/paperhub/cli/repair_orphan_marks.py`; tests `backend/tests/notes/test_marks_cross_note.py`.

**Interfaces:**
- `MarkIn.note_paper_id: int | None = None` (the paper whose note gets the mark; None = its own), `MarkIn.hint_at_start: bool = False` (a drop above the first block).
- `SavedTo.note_paper_id: int`; mark dicts carry `note_id` and `note_paper_id`.
- `block_props(m)` adds `"paperId": m["paper_content_id"]` only when `m.get("cross")`.

- [ ] Tests: create with `note_paper_id=B` → block in B's note, `saved_to.note_id == B note`, row `note_id` set, block props carry `paperId`; `list_marks(A)` reports `note_id`/`note_paper_id` B; delete + restore touch B's note; an inline citation of a short quote lands at B's `cite_at`; `hint_at_start` puts the block first; join into a mark of another note → `MarkInputError`; `_follow_cites` deletes the mark when its last chip leaves **its own** (B) note and ignores copies elsewhere; orphan repair checks the mark's own note.
- [ ] Implement: `_note_id(conn, m)` = `m["note_id"]` or the paper note; every `paper_note(conn, m[...])` for a mark goes through it; `_insert_row` writes `note_id`; `list_marks` loads blocks per note.
- [ ] `uv run pytest tests/notes -q`, `uv run ruff check src tests`, `uv run mypy src`.
- [ ] Commit `feat(notes): file a mark in another paper's note`.

### Task 3: frontend types + destination resolution

**Files:** `frontend/src/types/notes.ts`, `frontend/src/store/marks.ts` (`markHint`, `inlineCiteAt`, `settleMarkPlace`, `create`), tests `store/marks.test.ts`.

**Interfaces:** `markHint(paperId, notePaperId = paperId)`, `inlineCiteAt(paperId, notePaperId = paperId)`, `settleMarkPlace(notePaperId)`; `MarkIn.note_paper_id?`, `MarkIn.hint_at_start?`; `Mark.note_paper_id?`.

- [ ] Tests: hint/cite read the destination note's caret; create flushes the destination note before an inline cite.
- [ ] Implement, run, commit `feat(notes): resolve a mark's place in any paper's note`.

### Task 4: per-chat destination store

**Files:** Create `frontend/src/store/markDest.ts` + `markDest.test.ts`; modify `NoteEditor.tsx` (`onSelectionChange` → `caretIn`), `NotesPane.tsx` (`selectPaperTab` / chat tab → `reset`).

**Interfaces:**
```ts
interface MarkDestState { byChat: Record<number, number>; caretIn(noteId: number): void; pick(chatId: number, notePaperId: number | null): void; reset(chatId: number): void; }
function destinationPaper(chatId: number | null, markedPaperId: number): number // falls back to markedPaperId when the picked paper is not an enabled paper of the chat
function destinationPlace(notePaperId: number): { blockId: string | null; kind: "caret" | "stored" | "end" }
```
- [ ] Tests: caret in B's note sets B for the active chat; caret in a chat / idea note clears it; notes-tab reset; another chat keeps its own; a picked paper no longer in the chat falls back.
- [ ] Implement, run, commit `feat(notes): remember where the next mark goes`.

### Task 5: save path + cross-note card

**Files:** `components/canvas/useMarkSave.ts`, `store/markNav.ts` (`activateMark`), `components/canvas/NoteCard.tsx`, tests `useMarkSave.test.ts`, `NoteCard.test.tsx`.

- [ ] Tests: a save with destination B sends `note_paper_id: B`; afterwards the card opens (`openCard`) and the notes pane is NOT asked to open, even with the pane visible; an own-note save keeps `openAfterMark`; clicking a cross-note mark opens its card; the card header reads 「記在 {{note}} › {{section}}」 and its button 「在 {{note}}中開啟」 opens B (`openAt({kind:"paper", id: B})`).
- [ ] Implement (`saveOptions.place` override for drops: `{ notePaperId, afterBlockId | "start" }`), run, commit `feat(notes): open a mark filed elsewhere in its card`.

### Task 6: the "放到 ▾" destination control

**Files:** Create `components/canvas/MarkDestination.tsx` + test; modify `MarkPopover.tsx` (second row when `paperId` given), `useHtmlMarks.tsx`, `usePdfMarks.tsx` (pass `paperId`), `HighlighterControl.tsx` + `CitationCanvas.tsx` (pen row under the bar: colours left, destination right, grows 200 ms).

- [ ] Tests: the trigger names note, section and 「…」之後 / 筆記結尾; Enter / ↓ opens the listbox focused on the selected row; ↑↓ move, Enter picks (store `pick`), Esc closes back to the trigger and a second Esc closes the popover; one row per enabled chat paper, 「上次編輯」 on the default; opening it does not change the popover's size; `data-state` open/closed with origin at the trigger.
- [ ] Implement (portal layer, `transform-origin` at the trigger, upward when no room), run, commit `feat(canvas): choose the note a mark goes to`.

### Task 7: i18n

- [ ] Add `markDest.*`, `markDrag.*`, `noteCard.filedIn*` keys to all four `notes.json`; `npx vitest run src/locales/parity.test.ts`; commit `feat(i18n): translate the mark destination and drag`.

### Task 8: drag into notes

**Files:** Create `components/canvas/markDrag/useMarkDrag.ts`, `DragGhost.tsx`, `dropLine.ts` (+ tests `dropLine.test.ts`, `useMarkDrag.test.tsx`); modify `useHtmlMarks.tsx` (start from a selected range / a figure), `RightPanel.tsx` (spring on the 筆記 / 閱讀器 tabs), `NotesTabs.tsx` (paper tabs as spring + drop targets), `NotesPane.tsx` (drop line over the editor).

- [ ] Tests: `dropIndex(blockRects, y)` picks the gap above the first block whose midpoint is below `y`; a drop saves with `place: { notePaperId, afterBlockId }` (`"start"` above the first block); a 500 ms hover on a paper tab calls the shipped tab select; a drop on a paper tab saves at that note's place and switches; Esc cancels with the ghost flying back; the ghost hint names note + position.
- [ ] Implement, run, commit `feat(canvas): drag a passage or figure into a note`.

### Task 9: SRS + gates + migration on the copy + live check

- [ ] `docs(srs)` commit updating the H5b marks / notes bullets with the decision above.
- [ ] Gates: `npx vitest run src/components/canvas src/components/notes src/store src/locales`, `npm run typecheck`, `npm run lint`, `npm run build`; backend `uv run pytest tests/notes tests/cli`, `uv run ruff check src tests`, `uv run mypy src`.
- [ ] Copy: `paperhub-apply-schema`, `paperhub-backfill-mark-notes --dry-run` then real; counts in the report.
- [ ] Live on :8111 / :4174 at 580 / 715 / 400 px, light + dark: measurements, per-frame samples of every open/close path, cross-paper mark via dropdown and via paper-tab drop with the reader unswitched, reload.
