# Several "translation changed" marks on one paragraph + re-mark on the new translation (board `tr-many`, v3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One dashed 文 (文 N) per original paragraph whose marks lost their translated words, a list that names each mark with its full quote, and a way to move a mark back onto words of the new translation (with 復原).

**Architecture:** The re-anchor is stored on the mark's pieces (`tr_now` on the first live piece, `tr_folded` on the others); `quote` never changes, so the note keeps what the user marked. Every finder of translated words (server `in_translation` status check, reader `findInTranslation`, `trWords` judging) reads `tr_now` when present. The reader groups original-drawn marks by paragraph, draws one marker, and hands the group to a React list over the iframe; the re-mark bar, suggestion and word picking live in the paper document (`lib/marks/retarget.ts`), like the translation overlay.

**Tech Stack:** FastAPI + aiosqlite (backend), React 19 + zustand + react-i18next + Vitest/RTL (frontend).

**Spec:** board item `tr-many` v3 `expect:` text (scratchpad `trm/build3.py`), SRS §III-10.5 H5b marks-on-translation bullet.

## How a mark on a translation is anchored today (read before coding)

- `note_marks` row: `lang`, `source_ref` (`h:<n>` HTML paragraph key / `p:<block>` PDF paragraph), `status` (`ok` / `partly_lost` / `lost` / `translation_changed`), `pieces_json`.
- A translation piece (`lib/marks/translationMarks.ts` `TranslationPiece`): `quote` (the translated words), `tr_start`/`tr_end`/`tr_prefix`/`tr_suffix` (place in the translation), `orig` (the paragraph's own text), plus the original paragraph's anchor (`chunk_start`, `prefix`, `text_start`, ...).
- Server status (`notes/translated.py` `TranslationCheck.status`): every live piece's `quote` must be `in_translation` of the cached `translations` row `(paper_content_id, source_ref, lang)`; else `translation_changed`. Rechecked when H1 writes a new translation.
- Reader (`lib/marks/trWords.ts`): `wordsGone` = last seen in a loaded translation (keyed by status + quotes), else stored status; `htmlMarks.ts` draws gone marks on the whole original paragraph (`place: "original"`), sharing it by `shareParagraph` (unchanged by this plan).

## Decisions

- **Stored re-anchor:** `PUT /marks/{id}/translation-words` body `{"now": {quote, tr_start, tr_end, tr_prefix, tr_suffix} | null}`. The server clears `tr_now` / `tr_folded` from every piece, then (non-null) puts `tr_now = {...now, hash: <translations.source_hash>}` on the first live piece and `tr_folded: true` on the other live pieces; verifies the words are `in_translation` of the cached translation (422 if not, 409 if no cached translation / mark deleted / no `lang`); recomputes status with `TranslationCheck`; writes `pieces_json` + `status` and pushes the reference block (actor system, as `save_status`). Returns the mark (`_out`). Undo = the same call with the previous `now` (null when it was on the original), so it restores the previous anchor exactly. No agent step: no tracer.
- **Language / hash:** the words are always in the mark's own `lang` (the reader opens that language's translation); `hash` records which translation they were picked in. `trWords.judged` includes the `tr_now` quote, so a re-anchor restarts the reader's judgement; the server answers `status: ok`, so `wordsState` is `there`.
- **Suggestion (client):** clauses of the new translation split after `，。；？！：、`; candidates = each clause and each pair of adjacent clauses; score = char-bigram Dice (punctuation and spaces dropped) against the marked quote; best first; 上一句／下一句 step through candidates in text order; trailing punctuation trimmed. Pure functions in `lib/marks/suggest.ts`.
- **Opening the paragraph's translation:** in the HTML reader, if a live box in the mark's language is under the paragraph, use it; else render a one-off box for that paragraph only (`translateBlocks` for its key → `renderTranslation`), collapsed again on 取消 / Esc, kept after 標在這裡. A box in another language under it: the paper is switched to the mark's language with the shipped `showMark` (rare; its toast keeps the way back). htmlMarks draws a mark in a live box of its language whether or not the paper's translation is on (so the one-off box shows the re-anchored mark).
- **Where a click goes:** 文 with one mark and a list row call the shipped `activateMark` (card, or the block in the visible notes pane); the 重新標到新譯文 button is in the card's notice and in the notes-pane reference's notice.
- **PDF:** the PDF layer groups its dashed markers per paragraph the same way and opens the same list; 重新標到新譯文 pins that paragraph's translation card with the bar on top; a selection in the card is the pick.

## Global Constraints

- zh-TW copy (approved, verbatim): list header 「譯文已變更，找不到你當初標的字，這些標記暫時標在整段原文上，不是你原本標的那一句。」; card notice 「譯文已變更：暫時標在整段原文上，不是你原本標的那一句」; button 「重新標到新譯文」; bar 「你當時標的（{{label}} · {{style}}）：」; hints 「虛線框是最接近的一句，只是建議。可以換一句，或直接用滑鼠在新譯文裡選字。」 / 「用你選的字。也可以再選一次。」; 「上一句」「下一句」「取消」「標在這裡」; toast 「已重新標到新譯文」 + 「復原」; reveal notice 「譯文已變更，暫時標在整段原文上」; card of a re-anchored mark 「你當時標的」「現在標在新譯文」「改標別的字」.
- Every string through `t()` in en / zh-TW / zh-CN / ja.
- Emphasis: others to opacity 0.3 over 150 ms; text never moves. Translation / bar expand 200 ms ease-out downward, collapse back; list zoom/fade from 文 and back; `prefers-reduced-motion` switches instantly.
- Hidden colours and deleted marks are neither drawn nor counted.

## Review Focus

- A mark with two live pieces re-anchored to one range: drawn once, judged once (`tr_folded` pieces skipped) — backend + frontend test.
- 復原 after the paper's translation was re-cached again: the previous `now` may no longer be in it → 422; the toast says it couldn't, nothing changes — store test.
- Re-anchoring while the mark was deleted elsewhere → 409, card closes as stale (existing `MarkConflict` path) — backend test.
- 400 px reader where the paragraph above ends at the right edge: 文 must still not cover a glyph (falls back below/at the right) — htmlMarks test.
- Switching paper while the 復原 toast is up: toast dismissed — hook test.

---

### Task 1: Backend — `tr_now` read by the status check, and the re-anchor call

**Files:** Modify `backend/src/paperhub/notes/translated.py`, `backend/src/paperhub/api/marks.py`; Test `backend/tests/notes/test_retarget.py`

**Interfaces — Produces:** `notes/translated.py`: `judged_words(p: dict) -> str | None` (the words a piece is judged by: `tr_now.quote`, else `quote`; None for a `tr_folded` piece); `async def retarget_mark(conn, mark_id: str, now: dict | None) -> dict`. API `PUT /marks/{id}/translation-words` → mark JSON.

- [ ] Tests: `test_retarget_sets_now_and_status_ok`, `test_retarget_none_restores_original_status_changed`, `test_retarget_words_not_in_translation_422`, `test_retarget_deleted_409`, `test_retarget_folds_other_pieces`, `test_recheck_uses_tr_now` (a later `recheck_translation_marks` keeps it ok / flags it again), `test_block_props_keep_original_quote`.
- [ ] Implement; `uv run pytest tests/notes/test_retarget.py`, ruff, mypy; commit `feat(marks): move a changed translation mark onto new words`.

### Task 2: Frontend data — types, finders, API, store

**Files:** `types/notes.ts`, `lib/marks/translationMarks.ts` (`nowPiece(p)`), `lib/marks/trWords.ts`, `lib/marks/htmlMarks.ts` + `lib/marks/pdfOriginal.ts` (find by `nowPiece`, skip folded), `lib/api.ts` (`retargetMark(markId, now)`), `store/marks.ts` (`retarget(markId, now): Promise<Mark | null>`), `lib/marks/suggest.ts`; tests beside each.

- [ ] Tests first: `suggest.test.ts` (demo sentence → 「雖然機器人較長期的推理可以交給外部記憶體處理」; next/prev order; trim), `trWords.test.ts` (tr_now restarts judgement), `translationMarks.test.ts` (`nowPiece`), `htmlMarks` drawing a `tr_now` mark in its box, store `retarget` upsert + error toast.
- [ ] Implement, vitest/tsc/eslint, commit.

### Task 3: One 文 per paragraph, narrow placement, list hand-off, emphasis

**Files:** `lib/marks/htmlMarks.ts` (+ tests `htmlMarks.original.test.ts`)

**Interfaces — Produces:** options `onMarkers(ids: string[], anchor: DOMRect)`, `forward: string | null`; handle `groupOf(markId): string[]`, `markerRect(markId): DOMRect | null`.

- [ ] Tests: 3 changed marks → one `.ph-mk-tr` reading `文3`, neutral border, `data-count`; one → `文`; a click on it / the original words with ≥2 → `onMarkers` with the ids; `forward` sets `data-back` on the others of the group (opacity .3, 150 ms); hidden colour not counted; narrow: right of the paragraph past the view → above the first line, right-aligned.
- [ ] Implement, commit.

### Task 4: The list (React) + card / pane notices + button

**Files:** Create `components/canvas/TrChangedList.tsx` (+ test), `store/retarget.ts`; Modify `components/canvas/useHtmlMarks.tsx`, `components/canvas/NoteCard.tsx`, `components/notes/blocks/PaperRefFrame.tsx`, `store/translation.ts` (reveal notice wording + 1 s forward), locales ×4.

- [ ] Tests: list renders header + rows (glyph, 「標籤 · 樣式」, full quote), ↑↓ Home End, Enter opens (`activateMark`), Esc focuses 文, Tab closes, hover sets forward; follows `onMarksMoved`; closes when 文 leaves the view; card shows the new notice, the full quote and the button; re-anchored card shows both quotes + 改標別的字.
- [ ] Implement, commit.

### Task 5: The re-mark flow in the paper document

**Files:** Create `lib/marks/retarget.ts` (+ test), Modify `lib/htmlTranslation.ts` (`collapseBox(box)` from `removeTranslations`), `components/canvas/useHtmlMarks.tsx`.

**Interfaces — Produces:** `startRetarget(doc, opts: { source: Element; mark: Mark; color: string; labels; fetchTranslation: () => Promise<TranslateResult>; onCommit(now): Promise<boolean>; onEnd(committed: boolean) }) => { cancel(): void }`.

- [ ] Tests: opens a one-off box when none (and collapses it on cancel); bar text; suggestion boxes over the best clause; step; a selection inside the box picks words + hint changes; 標在這裡 calls `onCommit` with `{quote,tr_start,tr_end,tr_prefix,tr_suffix}`; Esc / 取消 never calls it; focus back to the opener.
- [ ] Wire: commit → `store.retarget` → toast 「已重新標到新譯文」 + 復原 (`retarget(markId, prev)`); dismiss on paper change. Commit.

### Task 6: PDF

**Files:** `components/canvas/PdfMarksLayer.tsx`, `components/canvas/PdfTranslationLayer.tsx` (+ tests)

- [ ] One dashed 文 / 文 N per paragraph block, the same list; 重新標到新譯文 pins the paragraph's card with the bar; a selection in the card picks; same commit/undo. Commit.

### Task 7: SRS bullet (`docs(srs)` commit), gates, live read-only check.
