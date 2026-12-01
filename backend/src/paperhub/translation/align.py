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
"""
from __future__ import annotations

import json
import logging
from collections import defaultdict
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


async def align_translations(
    conn: aiosqlite.Connection, pid: int, blocks: Sequence[TranslateBlock],
) -> AlignResponse:
    """Move the paper's cached translations, and the marks made on them, to
    their paragraphs' numbers now (``blocks``: every paragraph of the rendered
    paper). One transaction: all of it or none. Idempotent; writes nothing
    when the numbers already match."""
    paper = {b.key: source_hash(b.text) for b in blocks}
    if not await _plan(conn, pid, paper):
        return AlignResponse()
    async with tx(conn):
        plan = await _plan(conn, pid, paper)  # again, under the write lock
        await _move_rows(conn, pid, plan)
        marks, changed = await _move_marks(conn, pid, plan)
    moved = sum(len(m) for m, _ in plan.values())
    dropped = sum(len(d) for _, d in plan.values())
    logger.info(
        "translations aligned: paper=%s moved=%s dropped=%s marks_moved=%s marks_changed=%s",
        pid, moved, {lang: sorted(d, key=_number) for lang, (_, d) in plan.items() if d},
        marks, changed)
    return AlignResponse(moved=moved, dropped=dropped, marks_moved=marks,
                         marks_changed=changed)
