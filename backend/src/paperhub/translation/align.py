"""Keep an HTML paper's cached translations on their paragraphs.

A cached translation is stored under its paragraph's number (``h:<n>``), so a
re-render that adds or removes a paragraph renumbers all that follow. Read by
number alone, every one of them is a miss, and each new translation overwrites
another paragraph's: the text is lost and the marks made on it are wrongly
``translation_changed``.

Before it translates, the reader sends the whole paper's paragraphs as they are
now. Only the whole paper can tell a paragraph that *moved* (its text is
elsewhere: its rows and marks follow it, nothing is re-translated) from one
that was *edited* (its text is nowhere: left as it is, and re-translating it
judges its marks as before).

A mark also keeps its paragraph's own text (``orig``). One whose number names
another paragraph (renumbered before its rows could follow it: they were
translated again under the new numbers) goes back to the paragraph with its
text, and is judged there; but a mark whose words are still found where it
is (its old number's cached translation) is never moved to lose them.
"""
from __future__ import annotations

import copy
import json
import logging
import re
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

import aiosqlite

from paperhub.notes.marks import MARK_COLS, mark_from_row, write_row
from paperhub.notes.papers import tx
from paperhub.notes.translated import (
    CHANGED,
    TranslationCheck,
    push_block,
    save_status,
)
from paperhub.translation.models import AlignResponse, TranslateBlock
from paperhub.translation.placeholders import normalize_language, source_hash

logger = logging.getLogger(__name__)

# One language's plan. Moves: old key -> new key. Drops: key -> where its text
# is now (a repeated row gives way to a newer one), or None: not in the paper.
_Moves = tuple[dict[str, str], dict[str, str | None]]


def _number(key: str) -> int:
    return int(key[2:])


def plan_moves(
    rows: Mapping[str, str],
    paper: Mapping[str, str],
    made: Mapping[str, str] | None = None,
) -> _Moves:
    """Where one language's rows belong. ``rows`` and ``paper`` map a paragraph
    key to its text's hash (as cached / as it is now); ``made`` says when each
    row was written. A row at its text's number stays. The others move to
    their text's free numbers, in order (a heading used twice); with fewer
    numbers than rows the newest are kept. A row that could not move is
    dropped only when another needs its number."""
    when = made or {}
    right = {k for k, h in rows.items() if paper.get(k) == h}
    places: dict[str, list[str]] = defaultdict(list)
    for key in sorted(paper, key=_number):
        places[paper[key]].append(key)
    loose: dict[str, list[str]] = defaultdict(list)
    for key in rows:
        if key not in right:
            loose[rows[key]].append(key)
    moves: dict[str, str] = {}
    for digest, keys in loose.items():
        free = [k for k in places.get(digest, ()) if k not in right]
        newest = sorted(keys, key=lambda k: (when.get(k, ""), -_number(k)), reverse=True)
        moves.update(zip(sorted(newest[:len(free)], key=_number), free, strict=False))
    drops: dict[str, str | None] = {}
    for key in moves.values():
        if key in rows and key not in moves:
            now = places.get(rows[key], [])
            drops[key] = min(now, key=lambda k: abs(_number(k) - _number(key)), default=None)
    return moves, drops


async def _plan(
    conn: aiosqlite.Connection, pid: int, paper: Mapping[str, str],
) -> dict[str, _Moves]:
    rows: dict[str, dict[str, str]] = defaultdict(dict)
    made: dict[str, dict[str, str]] = defaultdict(dict)
    async with conn.execute(
        "SELECT language, block_key, source_hash, created_at FROM translations "
        "WHERE paper_content_id = ? AND block_key GLOB 'h:[0-9]*'", (pid,),
    ) as cur:
        async for language, key, digest, at in cur:
            rows[str(language)][str(key)] = str(digest)
            made[str(language)][str(key)] = str(at)
    plan = {lang: plan_moves(have, paper, made[lang]) for lang, have in rows.items()}
    return {lang: p for lang, p in plan.items() if p[0]}


async def _move_rows(
    conn: aiosqlite.Connection, pid: int, plan: Mapping[str, _Moves],
) -> None:
    where = "paper_content_id = ? AND language = ? AND block_key = ?"
    for language, (moves, drops) in plan.items():
        for key in drops:
            await conn.execute(
                f"DELETE FROM translations WHERE {where}", (pid, language, key))  # noqa: S608
        # Off their numbers first, so a chain or a swap never collides.
        for old in moves:
            await conn.execute(
                f"UPDATE translations SET block_key = ? WHERE {where}",  # noqa: S608
                (f"moving:{old}", pid, language, old))
        for old, new in moves.items():
            await conn.execute(
                f"UPDATE translations SET block_key = ? WHERE {where}",  # noqa: S608
                (new, pid, language, f"moving:{old}"))


def _follow(m: dict[str, Any], old: str, new: str) -> None:
    m["source_ref"] = new
    for piece in m["pieces"]:
        if piece.get("source_ref") == old:
            piece["source_ref"] = new


async def _move_marks(
    conn: aiosqlite.Connection, pid: int, plan: Mapping[str, _Moves],
) -> tuple[list[str], list[str]]:
    """After the rows moved: the marks made on them follow. A mark on a
    dropped row follows its text to the row kept for it and is judged there
    (is it still worded so?); with its text gone it is
    ``translation_changed``. Deleted marks too: Undo brings them back."""
    async with conn.execute(
        f"SELECT {MARK_COLS} FROM note_marks WHERE paper_content_id = ? "  # noqa: S608
        "AND lang IS NOT NULL AND source_ref IS NOT NULL", (pid,),
    ) as cur:
        marks = [mark_from_row(r) for r in await cur.fetchall()]
    check = TranslationCheck(conn, pid)
    moved: list[str] = []
    changed: list[str] = []
    for m in marks:
        moves, drops = plan.get(normalize_language(m["lang"]), ({}, {}))
        key = m["source_ref"]
        if key not in moves and key not in drops:
            continue
        before = m["status"]
        target = moves.get(key) or drops.get(key)
        if target is not None:
            _follow(m, key, target)
            await write_row(
                conn, "UPDATE note_marks SET source_ref = ?, pieces_json = ? WHERE id = ?",
                (m["source_ref"], json.dumps(m["pieces"], ensure_ascii=False), m["id"]))
            moved.append(m["id"])
        if key in drops and before in ("ok", "partly_lost"):
            m["status"] = CHANGED if target is None else await check.status(m, before)
        if m["status"] != before:
            await save_status(conn, m, m["status"], "Translation changed")
            changed.append(m["id"])
        elif target is not None:
            await push_block(conn, m, "Translation moved")
    return moved, changed


_PLACEHOLDER = re.compile(r"⟦\w+⟧")


def _letters(text: str) -> str:
    """A paragraph's words only: the reader's text and the text a mark keeps
    differ in spacing, punctuation and placeholders."""
    return "".join(c for c in _PLACEHOLDER.sub("", text).lower() if c.isalnum())


def _dice(a: str, b: str) -> float:
    x = Counter(a[i:i + 2] for i in range(len(a) - 1))
    y = Counter(b[i:i + 2] for i in range(len(b) - 1))
    total = sum(x.values()) + sum(y.values())
    return 2 * sum((x & y).values()) / total if total else 0.0


_SAME = 0.9  # a paragraph that close is the one the mark was made on


def home_of(orig: str, key: str, paper: Mapping[str, str]) -> str | None:
    """Where a mark made on paragraph text ``orig`` belongs, given every
    paragraph's text now (``paper``): None when ``key`` still holds it (or
    nothing does); else the closest paragraph holding it, nearest by number."""
    want = _letters(orig)
    if not want:
        return None
    here = _letters(paper.get(key, ""))
    if here == want:
        return None
    best: tuple[float, int] | None = None
    home: str | None = None
    for k, text in paper.items():
        have = _letters(text)
        if not have or not 0.7 * len(want) <= len(have) <= 1.3 * len(want):
            continue
        score = 1.0 if have == want else _dice(want, have)
        rank = (score, -abs(_number(k) - _number(key)))
        if score >= _SAME and (best is None or rank > best):
            best, home = rank, k
    if home is None or home == key:
        return None
    if here and _dice(want, here) >= (best[0] if best else 1.0):
        return None
    return home


async def _rehome_marks(
    conn: aiosqlite.Connection, pid: int, paper: Mapping[str, str], *, write: bool,
) -> tuple[list[str], list[str]]:
    """Marks whose number names another paragraph than the one they were made
    on go back to it, and are judged there (``write``; else only counted)."""
    async with conn.execute(
        f"SELECT {MARK_COLS} FROM note_marks WHERE paper_content_id = ? "  # noqa: S608
        "AND lang IS NOT NULL AND source_ref GLOB 'h:[0-9]*'", (pid,),
    ) as cur:
        marks = [mark_from_row(r) for r in await cur.fetchall()]
    check = TranslationCheck(conn, pid)
    moved: list[str] = []
    changed: list[str] = []
    for m in marks:
        orig = next((str(p["orig"]) for p in m["pieces"] if p.get("orig")), "")
        key = str(m["source_ref"])
        home = home_of(orig, key, paper)
        if home is None:
            continue
        before = m["status"]
        there = copy.deepcopy(m)
        _follow(there, key, home)
        status = before
        if before in ("ok", "partly_lost", CHANGED):
            base = "partly_lost" if any(p.get("lost") for p in m["pieces"]) else "ok"
            status = await check.status(there, base)
            # Its words still found where it is (its number's cached
            # translation): moving it would lose them.
            if status == CHANGED and await check.status(m, base) != CHANGED:
                continue
        moved.append(m["id"])
        if not write:
            continue
        m = there
        await write_row(
            conn, "UPDATE note_marks SET source_ref = ?, pieces_json = ? WHERE id = ?",
            (m["source_ref"], json.dumps(m["pieces"], ensure_ascii=False), m["id"]))
        m["status"] = status
        if m["status"] != before:
            await save_status(conn, m, m["status"], "Translation found"
                              if m["status"] != CHANGED else "Translation changed")
            changed.append(m["id"])
        else:
            await push_block(conn, m, "Translation moved")
    return moved, changed


async def align_translations(
    conn: aiosqlite.Connection, pid: int, blocks: Sequence[TranslateBlock],
) -> AlignResponse:
    """Move the paper's cached translations, and the marks made on them, to
    their paragraphs' numbers now (``blocks``: every paragraph of the rendered
    paper). One transaction: all of it or none. Idempotent; writes nothing
    when the numbers already match."""
    paper = {b.key: source_hash(b.text) for b in blocks}
    texts = {b.key: b.text for b in blocks}
    if not await _plan(conn, pid, paper) and not (
            await _rehome_marks(conn, pid, texts, write=False))[0]:
        return AlignResponse()
    async with tx(conn):
        plan = await _plan(conn, pid, paper)  # again, under the write lock
        await _move_rows(conn, pid, plan)
        marks, changed = await _move_marks(conn, pid, plan)
        back, judged = await _rehome_marks(conn, pid, texts, write=True)
        marks += [m for m in back if m not in marks]
        changed += [m for m in judged if m not in changed]
    moved = sum(len(m) for m, _ in plan.values())
    dropped = sum(len(d) for _, d in plan.values())
    logger.info(
        "translations aligned: paper=%s moved=%s dropped=%s marks_moved=%s marks_changed=%s",
        pid, moved, {lang: sorted(d, key=_number) for lang, (_, d) in plan.items() if d},
        marks, changed)
    return AlignResponse(moved=moved, dropped=dropped, marks_moved=marks,
                         marks_changed=changed)
