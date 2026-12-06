# A changed translation mark: off the paper, put back on the new translation (board `tr-many`, v6) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A mark whose translated words are gone is not drawn on the paper (no 文, no list). Its note block says so in one yellow box with 重新標到新譯文. That (or the block's source link) opens the paragraph's translation with the closest run of clauses already marked in the mark's style, two handles to adjust it, and a confirm strip; 確認 saves, with three ways back.

**Supersedes:** v3 of this plan (one 文 N per paragraph, the list, the card notice + button, 上一句／下一句, the dashed suggestion box) and the shipped item `tr-original` (drawing the mark on the whole original paragraph). Kept from v3: the storage and API (`PUT /marks/{id}/translation-words`, `tr_now` / `tr_folded`, the status recompute, `push_block`, undo after a re-translation), the finders that read `tr_now`, and `suggest.ts` (new candidates).

**Spec:** board item `tr-many` v6 `expect:` text (demo `scratchpad/trm/v5.js`), SRS §III-10.5 H5b bullet "Once the translated words are gone: not on the paper, and put back on the new translation".

## Decisions

- **Nothing on the paper.** `htmlMarks` draws nothing and no 文 for a gone mark (`wordsGone`); `paragraphOf` still finds its paragraph by `orig`. The PDF layer is back to its pre-`tr-original` drawing, minus a 文 for marks in `ctx.gone`. `shareParagraph`, the list (`TrChangedList`, `trList`), `CardMoveBar` and the original-place code go; `barPlace` moves to `lib/marks/barPlace.ts`.
- **Words state:** `there` / `gone` / `kept` (renamed from `original`).
- **Suggestion:** every contiguous run of clauses (one clause up to the whole paragraph), bigram Dice, only a trailing ，、；： trimmed (`closestSpan`). After a stale 確認 it is matched against the words the user chose.
- **One picker for both readers** (`lib/marks/wordPicker.ts`, vanilla DOM): `buildStrip` (label · style, 取消 確認, 當時標的 one line + 展開/收起, the tip, the stale line; colours as CSS variables so the iframe paper and the app card share it) and `attachPicker` (the preview in the mark's style, two slider handles, drag / text-drag / keys). `retarget.ts` composes them in the HTML paper; `TranslationCard` mounts them in the PDF card.
- **Store:** `moveMark(markId, now)` → `moved` (one `move` history entry: Ctrl+Z and the notice's 復原 undo it; the notice "已重新標到新譯文 · 復原") / `stale` (422: no toast) / `failed`. Undoing onto earlier new words that a re-translation lost says "已復原，但上次標的字已不在新譯文裡".
- **Translation on, as every jump** [user, 2026-12-02, overrides the demo]: `openMarkInReader(…, { move })` calls `showMark(markId, { reveal: false })` (translation on in the mark's language, the same notice and way back) and then `requestMove`; the flows use the reader's own translation (HTML: the paper's box; PDF: the pinned card) and never open or close one, so translation stays on after 確認 / 取消 / Esc.
- **Layers opt out of `content-visibility`** (`.ph-rt-layer`): the reader's lazy layout clipped the guess and the handles (user report: no guess, no handles).
- **trMany store:** `move {paperId, markId, from, n}` and `done {markId, n}` (the block flashes 1.2 s; its source link takes the focus). `openMarkInReader(…, { move: from })` opens the reader and requests the move; a reveal of a gone mark requests it too.
- **The block:** `TrChangedNotice` (one-line yellow box + button, folds), `TrNowLine` ("新譯文：「…」", unfolds), lit outline while moving, flash when done; the source link of a gone mark starts the move. The card: `TrChangedNotice`, and `TrMovedNotice` (改標別的字) for a moved mark.
- **Align bug** (root cause of the live 422 on `mk_g1o594yruk`): align moved marks only with rows it moved; rows re-translated under new numbers before align existed left the mark on another paragraph's number. `align._rehome_marks` compares each HTML translation mark's `orig` with the paragraph at its number and sends it home.

## Tasks

- [x] Backend: align sends a mark back to its paragraph (`test_translation_align.py`: two failing tests first). `fix(translation): send a mark back to the paragraph it was made on`.
- [x] `suggest.closestSpan` (tests first: whole → whole paragraph; short → short).
- [x] `moveMark` + the `move` history action (tests first: saved + notice, stale no error, 復原, Ctrl+Z, undo after re-translation).
- [x] `wordPicker` (strip + handles) and `retarget.ts` rewritten; tests.
- [x] HTML reader: gone marks not drawn; flow wiring (`useHtmlMarks`), reveal → move; tests (`htmlMarks.gone.test.ts`, `useHtmlMarks.trMany.test.tsx`).
- [x] PDF: layer back to pre-`tr-original` minus gone 文; card strip + handles; stale refetch; tests (`PdfMarksLayer.gone.test.tsx`).
- [x] Block / card notices, i18n ×4, SRS.
- [x] Gates; read-only live check; then the approved real write check.
