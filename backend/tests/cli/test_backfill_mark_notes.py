"""Each mark records the note that holds it (H5b.1 drag to note): marks
made before the column existed get their paper's own note, once; a mark
whose paper has no note is counted, never invented."""
from __future__ import annotations

import json
from pathlib import Path

import aiosqlite

from paperhub.cli.backfill_mark_notes import backfill
from paperhub.db.migrate import apply_schema
from paperhub.notes.store import get_or_create_note


async def _seed(db: Path) -> int:
    async with aiosqlite.connect(db) as conn:
        await apply_schema(conn)
        for pid in (7, 8):
            await conn.execute(
                "INSERT INTO paper_content (id, content_key, kind, sha256, "
                "title, source_path, source_dir_path, html_path) VALUES "
                "(?, ?, 'pdf_upload', ?, 'P', 's', 'd', 'h')",
                (pid, f"k{pid}", f"s{pid}"))
        pieces = json.dumps([{"quote": "q", "page": 0}])
        for mid, pid in (("mk_a", 7), ("mk_b", 7), ("mk_none", 8)):
            await conn.execute(
                "INSERT INTO note_marks (id, paper_content_id, block_id, kind, "
                "view, pieces_json, created_at, color, style) "
                "VALUES (?, ?, ?, 'text', 'pdf', ?, 'now', 'green', "
                "'highlight')", (mid, pid, "b_" + mid, pieces))
        await conn.commit()
        n = await get_or_create_note(conn, target_kind="paper", target_id="7",
                                     title="")
        return n.id


async def _note_ids(db: Path) -> dict[str, int | None]:
    async with (aiosqlite.connect(db) as conn,
                conn.execute("SELECT id, note_id FROM note_marks") as cur):
        return {str(r[0]): r[1] for r in await cur.fetchall()}


async def test_backfill_fills_once(tmp_path: Path) -> None:
    db = tmp_path / "p.db"
    note = await _seed(db)
    out = await backfill(db, dry_run=False)
    assert out == {"checked": 3, "filled": 2, "already": 0, "no_note": 1}
    assert await _note_ids(db) == {"mk_a": note, "mk_b": note, "mk_none": None}
    again = await backfill(db, dry_run=False)
    assert again == {"checked": 3, "filled": 0, "already": 2, "no_note": 1}


async def test_dry_run_writes_nothing(tmp_path: Path) -> None:
    db = tmp_path / "p.db"
    await _seed(db)
    out = await backfill(db, dry_run=True)
    assert out["filled"] == 2
    assert set((await _note_ids(db)).values()) == {None}
