"""Marks made on a translation (H1 bilingual reading): are their words still
in the paragraph's cached translation?

A cached translation holds ``⟦n⟧`` placeholders where H1 protected an inline
item (math, a reference, code) and ``⟦BR⟧`` at a page or column break. The
reader shows the item itself, so a marked quote carries its rendered text
there: a formula as ``$TeX$``, anything else as its text.

What each placeholder stands for is known for a PDF paragraph (its formulas,
from Marker's blocks) and for an HTML paragraph whose rendered text still has
the hash the translation was made from (``notes/html_copies.py``). A known
placeholder holds only its own item:

* a formula is all or nothing: the whole ``$TeX$``, never another one or part
  of one. Under an HTML paragraph it may also be missing from the quote (a
  copied formula can't be read once MathJax has typeset it);
* other text is itself. A quote may start or end inside it, and between its
  words it may be numbered differently (a re-render renumbers references).

With an unknown placeholder nothing stored tells the right formula from a
wrong one. It may hold one formula or other text, but only *between* words
the quote and the translation share; a quote that starts or ends in one is
not there. It is never a wildcard that could swallow a whole quote.

The reader judges by the same rule (``findInTranslation`` in
``frontend/src/lib/marks/translationMarks.ts``); both are tested with
``frontend/src/lib/__fixtures__/translated_words``.

A mark whose words are gone is ``translation_changed`` (its quote is kept);
found again, it is ``ok``. Checked on re-anchor and whenever H1 writes a
new translation of the block into the cache (``recheck_translation_marks``).

A changed mark can be moved onto words of the new translation
(``retarget_mark``): its first live piece's ``tr_now`` holds those words
(and the hash of the text they were picked in), its other live pieces are
``tr_folded``; ``quote`` stays what the user marked. A piece is judged by
``judged_words``.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from paperhub.notes.html_copies import copies_by_hash
from paperhub.notes.inline_cite import has_cite
from paperhub.notes.mark_pieces import live_pieces
from paperhub.notes.marks import (
    BLOCK_TYPE,
    MARK_COLS,
    MarkConflict,
    MarkInputError,
    _get,
    _has_block,
    _note_id,
    _with_cross,
    block_props,
    mark_from_row,
    save_pieces,
    write_row,
)
from paperhub.notes.ops import BlockIn, Op, _apply_in_tx
from paperhub.notes.papers import tx
from paperhub.notes.store import get_note
from paperhub.pipelines.paper_asset import read_block_assets
from paperhub.translation.pdf_paragraphs import build_paragraphs
from paperhub.translation.placeholders import normalize_language

logger = logging.getLogger(__name__)

_PLACEHOLDER = re.compile(r"⟦(\w+)⟧")
CHANGED = "translation_changed"

_DIGITS = re.compile(r"[0-9]+")


def _unspaced(text: str) -> str:
    return "".join(c for c in text if not c.isspace())


def _is_formula(copy: str) -> bool:
    return len(copy) > 2 and copy[0] == copy[-1] == "$"


def _items(text: str, copies: Sequence[str | None]) -> list[tuple[bool, str | None]]:
    """The translation blind to whitespace: its characters (``False, c``)
    and its placeholders (``True``, what they hold; None: not known)."""
    out: list[tuple[bool, str | None]] = []
    last = 0
    for m in _PLACEHOLDER.finditer(text):
        out.extend((False, c) for c in _unspaced(text[last:m.start()]))
        last = m.end()
        token = m.group(1)
        if token == "BR":
            continue
        n = int(token) if token.isdigit() else len(copies)
        copy = copies[n] if n < len(copies) else None
        out.append((True, _unspaced(copy or "") or None))
    out.extend((False, c) for c in _unspaced(text[last:]))
    return out


def _after_unknown(q: str, i: int) -> set[int]:
    """Where the quote may go on after an unknown placeholder at ``i``:
    nothing, one formula, or other text (never both)."""
    if q[i:i + 1] == "$":
        end = q.find("$", i + 1)
        return {i} if end < 0 else {i, end + 1}
    end = q.find("$", i)
    return set(range(i, (len(q) if end < 0 else end) + 1))


def in_translation(quote: str, text: str, math: Sequence[str] | None = None,
                   *, copies: Sequence[str | None] | None = None) -> bool:
    """Whether a quote marked on a translation is in ``text`` (a cached
    translation), blind to whitespace. ``math``: a PDF paragraph's formulas
    (their TeX). ``copies``: what an HTML paragraph's placeholders read as.
    See the module docstring for how a placeholder is read."""
    q = _unspaced(quote)
    if not q:
        return True
    shown = math is not None  # a PDF card always shows its formulas
    held = [f"${t}$" for t in math] if math is not None else list(copies or ())
    n = len(q)
    at: set[int] = set()  # q[:i] matched, ending just here
    for placeholder, item in _items(text, held):
        if not placeholder:
            at = {i + 1 for i in at if q[i] == item}
            if q[0] == item:
                at.add(1)
        elif item is None:
            at = {j for i in at for j in _after_unknown(q, i)} - {n}
        elif _is_formula(item):
            at = {i + len(item) for i in at | {0} if q.startswith(item, i)} | (set() if shown else at)
        else:
            # It may start or end the quote, in whole or in part.
            if q in item or any(item.startswith(q[i:]) for i in at):
                return True
            number = re.compile(_DIGITS.sub("[0-9]+", re.escape(item)))
            renumbered = {m.end() for i in at if (m := number.match(q, i))} - {n}
            at = (
                {i + len(item) for i in at if q.startswith(item, i)}
                | renumbered
                | {len(item) - k for k in range(len(item)) if q.startswith(item[k:])}
            )
        if n in at:
            return True
    return False


async def _paragraph_math(conn: aiosqlite.Connection, pcid: int,
                          ) -> dict[str, list[str]]:
    """Each PDF paragraph's placeholder map (key -> its formulas), from the
    paper's Marker blocks; empty when it has none."""
    async with conn.execute(
        "SELECT source_dir_path FROM paper_content WHERE id = ?", (pcid,),
    ) as cur:
        row = await cur.fetchone()
    if row is None or not row[0]:
        return {}
    got = await asyncio.to_thread(read_block_assets, Path(str(row[0])))
    if got is None:
        return {}
    return {p.key: list(p.math) for p in build_paragraphs(got[0])}


async def _html_copies(conn: aiosqlite.Connection, pcid: int,
                       ) -> dict[str, tuple[str, ...] | None]:
    """What the paper's HTML placeholders stand for, by their paragraph's
    text hash (``copies_by_hash``); empty when it has no rendered HTML."""
    async with conn.execute(
        "SELECT html_path FROM paper_content WHERE id = ?", (pcid,),
    ) as cur:
        row = await cur.fetchone()
    if row is None or not row[0]:
        return {}

    def read() -> dict[str, tuple[str, ...] | None]:
        return copies_by_hash(Path(str(row[0])).read_text(encoding="utf-8"))

    try:
        return await asyncio.to_thread(read)
    except (OSError, UnicodeDecodeError) as exc:
        # Not known, so a quote that starts or ends in one counts as gone.
        logger.warning("translation placeholders not read: paper=%s error=%s",
                       pcid, f"{type(exc).__name__}: {exc}")
        return {}


class TranslationCheck:
    """Reads a paper's placeholder maps (PDF and HTML) once, and judges its
    translation marks against its cached translations."""

    def __init__(self, conn: aiosqlite.Connection, pcid: int) -> None:
        self._conn = conn
        self._pcid = pcid
        self._math: dict[str, list[str]] | None = None
        self._copies: dict[str, tuple[str, ...] | None] | None = None

    async def _row(self, key: str, lang: str) -> tuple[str, str] | None:
        async with self._conn.execute(
            "SELECT text, source_hash FROM translations WHERE paper_content_id = ? "
            "AND block_key = ? AND language = ?",
            (self._pcid, key, normalize_language(lang)),
        ) as cur:
            row = await cur.fetchone()
        return (str(row[0]), str(row[1])) if row is not None else None

    async def status(self, m: dict[str, Any], base: str) -> str:
        """The status a translation mark should have, given the status its
        anchor implies (``base``). A lost anchor stays lost; a translation
        not in the cache is not judged (the mark keeps being changed or
        not)."""
        if not m["lang"] or not m["source_ref"] or base == "lost":
            return base
        cached = await self._row(m["source_ref"], m["lang"])
        if cached is None:
            return CHANGED if m["status"] == CHANGED else base
        text, made_from = cached
        math: list[str] | None = None
        copies: tuple[str, ...] | None = None
        if str(m["source_ref"]).startswith("p:"):
            if self._math is None:
                self._math = await _paragraph_math(self._conn, self._pcid)
            math = self._math.get(m["source_ref"])
        elif _PLACEHOLDER.search(text):
            if self._copies is None:
                self._copies = await _html_copies(self._conn, self._pcid)
            copies = self._copies.get(made_from)
        live = [p for p in live_pieces(m["pieces"]) if not p.get("lost")]
        words = [w for w in map(judged_words, live) if w is not None]
        found = all(in_translation(w, text, math, copies=copies) for w in words)
        return base if found else CHANGED

    async def holds(self, m: dict[str, Any], quote: str) -> tuple[bool, str] | None:
        """Whether the mark's cached translation holds ``quote``, and the
        hash of the text it was made from; None with no cached translation."""
        cached = await self._row(m["source_ref"], m["lang"])
        if cached is None:
            return None
        probe = {**m, "pieces": [{"quote": quote}]}
        return await self.status(probe, "ok") == "ok", cached[1]


def judged_words(p: dict[str, Any]) -> str | None:
    """The translated words a piece is judged by: the words it was moved
    onto (``tr_now``), else the words marked; None for a piece folded into
    the first one by that move (``tr_folded``)."""
    if p.get("tr_folded"):
        return None
    now = p.get("tr_now")
    if isinstance(now, dict) and isinstance(now.get("quote"), str):
        return str(now["quote"])
    return str(p.get("quote") or "")


_NOW_KEYS = ("quote", "tr_start", "tr_end", "tr_prefix", "tr_suffix")
# Optional ``via`` of the new words: put back from a lost reference (its
# mark deleted or its anchor gone) rather than moved off a changed
# translation; the note then says "now on" instead of "new translation".
_VIA_LOST = "lost"


def _moved(pieces: list[dict[str, Any]], now: dict[str, Any] | None,
           made_from: str) -> list[dict[str, Any]]:
    """The pieces with the move applied: every earlier move cleared, then
    (``now``) the first live piece onto those words, the other live pieces
    folded into it."""
    out = [{k: v for k, v in p.items() if k not in ("tr_now", "tr_folded")}
           for p in pieces]
    if now is None:
        return out
    first = True
    for p in out:
        if p.get("erased") or p.get("removed") or p.get("lost"):
            continue
        if first:
            p["tr_now"] = {**{k: now[k] for k in _NOW_KEYS}, "hash": made_from}
            if now.get("via") == _VIA_LOST:
                p["tr_now"]["via"] = _VIA_LOST
            first = False
        else:
            p["tr_folded"] = True
    return out


def _check_view(view: str, pieces: list[dict[str, Any]]) -> None:
    """Pieces as a mark made in its view has them: on a PDF each on a page,
    on the HTML reader each placed in the paper's text (its chunks)."""
    for p in pieces:
        if view == "pdf" and not isinstance(p.get("page"), int):
            raise MarkInputError("a PDF mark's words need their page")
        if view == "html" and ("page" in p or "chunk_start" not in p):
            raise MarkInputError("an HTML mark's words need their place in the paper's text")


def _deleted_time(deleted_at: str | None) -> str:
    """The time an undo deletes a mark again at: the one it had before it
    was brought back (the paste-after-cut rule matches a mark to its
    block's delete by it), else now. ``MarkInputError``: not a time."""
    if deleted_at is None:
        return datetime.now(UTC).isoformat()
    try:
        datetime.fromisoformat(deleted_at)
    except ValueError as e:
        raise MarkInputError(f"deleted_at is not a time: {deleted_at!r}") from e
    return deleted_at


async def _delete_onto(conn: aiosqlite.Connection, m: dict[str, Any], block_id: str,
                       deleted_at: str | None = None) -> None:
    """The undo of a put-back: the mark deleted again on its old block id,
    at ``deleted_at`` (the time it had while deleted) when given.
    Refused (a conflict: the caller looks again) when that block is live
    again, or another live block of its note still shows it (a copy, an
    inline citation): deleting it then would lose a mark the note shows.
    The block it was put back on is the lost one again. Runs inside the
    caller's transaction."""
    note_id = await _note_id(conn, m)
    async with conn.execute(
        "SELECT id, payload_json FROM note_blocks WHERE note_id = ? AND deleted_at IS NULL",
        (note_id,),
    ) as cur:
        live = [(str(r[0]), json.loads(r[1])) for r in await cur.fetchall()]
    for bid, payload in live:
        if bid == block_id:
            raise MarkConflict(f"block {block_id} is back: mark {m['id']} stays")
        if bid == m["block_id"]:
            continue
        if (payload.get("props") or {}).get("markId") == m["id"] or has_cite(payload.get("content"), m["id"]):
            raise MarkConflict(f"block {bid} still shows mark {m['id']}")
    await write_row(conn, "UPDATE note_marks SET deleted_at = ?, block_id = ? WHERE id = ?",
                    (_deleted_time(deleted_at), block_id, m["id"]))
    m["deleted_at"], m["block_id"] = "x", block_id


async def _revive_on(conn: aiosqlite.Connection, m: dict[str, Any], block_id: str) -> None:
    """A deleted mark back on the live block that shows it (its quote block,
    whose reference was lost). One back already (the editor's undo, another
    tab) is a conflict: its undo must not delete it, so the caller looks
    again. Runs inside the caller's transaction."""
    if m["deleted_at"] is None:
        raise MarkConflict(f"mark {m['id']} is not deleted")
    # Only a block of the mark's own note can bring it back.
    async with conn.execute(
        "SELECT payload_json FROM note_blocks WHERE id = ? AND note_id = ? AND deleted_at IS NULL",
        (block_id, await _note_id(conn, m)),
    ) as cur:
        row = await cur.fetchone()
    shows = row is not None and (json.loads(row[0]).get("props") or {}).get("markId") == m["id"]
    if not shows:
        raise MarkConflict(f"block {block_id} does not show mark {m['id']}")
    await write_row(conn, "UPDATE note_marks SET deleted_at = NULL, block_id = ? WHERE id = ?",
                    (block_id, m["id"]))
    m["deleted_at"], m["block_id"] = None, block_id


async def reanchor_mark(conn: aiosqlite.Connection, mark_id: str,
                        pieces: list[dict[str, Any]], *, marked: str | None = None,
                        revive_on: str | None = None,
                        delete_onto: str | None = None,
                        deleted_at: str | None = None) -> dict[str, Any]:
    """Puts a mark made on the paper's own words on other words of it:
    ``pieces`` as a mark made on them would have them. Its quote block lost
    its reference (the mark deleted, its anchor gone) and the user confirmed
    where it is now. ``marked`` (the words the block keeps) stays the
    block's quote, so the note still says what was marked; the pieces say
    where it is now (``via`` "lost").

    ``revive_on`` brings a deleted mark back on that live block in the same
    step; ``delete_onto`` (the undo, with the old pieces) deletes it again
    (at ``deleted_at``, the time it had while deleted)
    on its old block id. ``MarkInputError``: a mark on a translation (its
    words move with ``retarget_mark``), or no words."""
    if not pieces or any(not isinstance(p.get("quote"), str) or not p["quote"].strip()
                         for p in pieces):
        raise MarkInputError("the new words need a quote")
    async with tx(conn):
        m = await _get(conn, mark_id)
        if m["lang"]:
            raise MarkInputError(f"mark {mark_id} was made on a translation")
        _check_view(m["view"], pieces)
        if revive_on is not None:
            await _revive_on(conn, m, revive_on)
        if m["deleted_at"] is not None:
            raise MarkConflict(f"mark {mark_id} is deleted")
        new = [dict(p) for p in pieces]
        if marked:
            new[0] = {**new[0], "marked": marked, "via": "lost"}
        m["pieces"] = new
        live = live_pieces(new)
        lost = [p for p in live if p.get("lost")]
        status = "lost" if live and len(lost) == len(live) else "partly_lost" if lost else "ok"
        await save_pieces(conn, m)
        await save_status(conn, m, status, "Mark put back on the paper")
        if delete_onto is not None:
            await _delete_onto(conn, m, delete_onto, deleted_at)
        return await _get(conn, mark_id)


async def retarget_mark(conn: aiosqlite.Connection, mark_id: str,
                        now: dict[str, Any] | None, *,
                        undo: bool = False, revive_on: str | None = None,
                        delete_onto: str | None = None,
                        deleted_at: str | None = None) -> dict[str, Any]:
    """Moves a mark made on a translation onto words of the paragraph's
    current translation (``now``: quote, tr_start, tr_end, tr_prefix,
    tr_suffix), or back to its own words (None: drawn on the original again
    while they are gone). The quote the user marked is kept; only the words
    it is judged and drawn by change. Its status follows; its block too.

    ``MarkInputError``: not a mark on a translation, or words that are not
    in the translation. ``MarkConflict``: deleted, or no translation cached
    to judge by (a stale view).

    ``undo`` (復原 of a move): words that are no longer in the translation
    (it was translated again since), or no translation cached, are not an
    error: the mark goes back to its own words, as gone as they are. Words
    still there are pinned to the current translation.

    ``revive_on`` (a quote block whose mark was deleted): the mark comes
    back on that live block, which must show it, and goes on ``now`` in the
    same step. ``delete_onto`` (the undo of that): after the move the mark
    is deleted again on its old block id (at ``deleted_at``, the time it had
    while deleted); no block is touched either way."""
    if now is not None:
        missing = [k for k in _NOW_KEYS if k not in now]
        if missing or not isinstance(now.get("quote"), str) or not now["quote"].strip():
            raise MarkInputError(f"the new words need {', '.join(_NOW_KEYS)}")
        if now.get("via", _VIA_LOST) != _VIA_LOST:
            raise MarkInputError(f"via can only be {_VIA_LOST!r}")
    async with tx(conn):
        m = await _get(conn, mark_id)
        if not m["lang"] or not m["source_ref"]:
            raise MarkInputError(f"mark {mark_id} was not made on a translation")
        if revive_on is not None:
            await _revive_on(conn, m, revive_on)
        if m["deleted_at"] is not None:
            raise MarkConflict(f"mark {mark_id} is deleted")
        check = TranslationCheck(conn, m["paper_content_id"])
        made_from = ""
        if now is not None:
            held = await check.holds(m, now["quote"])
            if undo and (held is None or not held[0]):
                now = None
            elif held is None:
                raise MarkConflict("this paragraph's translation is not cached")
            elif not held[0]:
                raise MarkInputError("those words are not in the paragraph's translation")
            else:
                made_from = held[1]
        if now is None:
            # Back on its own words, which were gone when it was moved: with
            # no translation cached to judge them by, they still are.
            m["status"] = CHANGED
        m["pieces"] = _moved(m["pieces"], now, made_from)
        base = ("partly_lost" if any(p.get("lost") for p in live_pieces(m["pieces"]))
                else "ok") if m["status"] != "lost" else "lost"
        status = await check.status(m, base)
        await save_pieces(conn, m)
        await save_status(conn, m, status,
                          "Mark moved onto the translation" if now else "Mark back on the original")
        if delete_onto is not None:
            await _delete_onto(conn, m, delete_onto, deleted_at)
        return await _get(conn, mark_id)


async def push_block(conn: aiosqlite.Connection, m: dict[str, Any],
                     summary: str) -> None:
    """A live mark's reference block shows the mark as it is now (an op,
    actor system), in the note that holds it: another paper's too. An inline
    citation reads the mark itself. Runs inside the caller's transaction."""
    if m["deleted_at"] is not None or not await _has_block(conn, m):
        return
    note_id = await _note_id(conn, m)
    note = await get_note(conn, note_id)
    if note is None:
        return
    await _with_cross(conn, m)
    await _apply_in_tx(
        conn, note_id, base_revision=note.revision,
        ops=[Op(op="update", block_id=m["block_id"],
                block=BlockIn(type=BLOCK_TYPE[m["kind"]], props=block_props(m)))],
        actor="system", run_id=None, summary=summary)


async def save_status(conn: aiosqlite.Connection, m: dict[str, Any],
                      status: str, summary: str) -> None:
    """A mark's new status, and its block with it. Runs inside the caller's
    transaction."""
    m["status"] = status
    await write_row(conn, "UPDATE note_marks SET status = ? WHERE id = ?",
                    (status, m["id"]))
    await push_block(conn, m, summary)


async def recheck_translation_marks(
    conn: aiosqlite.Connection, pcid: int, keys: list[str], language: str,
) -> list[str]:
    """After H1 wrote new translations of ``keys`` in ``language``: the marks
    made on them whose status changed (now ``translation_changed``, or ``ok``
    again), as ids. One write transaction; idempotent."""
    lang = normalize_language(language)
    wanted = set(keys)
    async with conn.execute(
        f"SELECT {MARK_COLS} FROM note_marks WHERE paper_content_id = ? "  # noqa: S608
        "AND lang IS NOT NULL AND source_ref IS NOT NULL", (pcid,),
    ) as cur:
        marks = [mark_from_row(r) for r in await cur.fetchall()]
    marks = [m for m in marks if m["source_ref"] in wanted
             and normalize_language(m["lang"]) == lang
             and m["status"] in ("ok", "partly_lost", CHANGED)]
    if not marks:
        return []
    check = TranslationCheck(conn, pcid)
    changed: list[str] = []
    async with tx(conn):
        for m in marks:
            base = ("partly_lost" if any(p.get("lost") for p in live_pieces(m["pieces"]))
                    else "ok")
            status = await check.status(m, base)
            if status == m["status"]:
                continue
            found = status != CHANGED
            await save_status(conn, m, status,
                              "Translation found" if found else "Translation changed")
            changed.append(m["id"])
    return changed
