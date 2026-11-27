"""Record the note that holds each reading mark (H5b.1 drag to note).

A mark of one paper can now be filed in another paper's note, so each
``note_marks`` row names its note (``note_id``). Marks made before that
were all in their paper's own note: this step writes that note's id on
every row still without one. A mark whose paper has no note is counted
(``no_note``) and left NULL, which the server reads as "the paper's own
note" anyway. Idempotent: a second run fills nothing.

Usage:
    uv run paperhub-backfill-mark-notes --dry-run  # count only
    uv run paperhub-backfill-mark-notes            # write them
"""
from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

from paperhub.config import load_settings
from paperhub.db.connection import open_db
from paperhub.db.migrate import has_table

# The paper's own note: the live one, else the newest in the trash.
_PAPER_NOTE = (
    "SELECT n.id FROM notes n WHERE n.target_kind = 'paper' "
    "AND n.target_id = CAST(m.paper_content_id AS TEXT) "
    "ORDER BY n.deleted_at IS NOT NULL, n.id DESC LIMIT 1")


async def backfill(db_path: Path, *, dry_run: bool) -> dict[str, int]:
    """Counts: ``checked`` marks, ``filled`` (written, or would be on a dry
    run), ``already`` (had a note), ``no_note`` (their paper has none)."""
    out = {"checked": 0, "filled": 0, "already": 0, "no_note": 0}
    async with open_db(db_path) as conn:
        if not await has_table(conn, "note_marks"):
            return out
        async with conn.execute(
            f"SELECT m.id, m.note_id, ({_PAPER_NOTE}) FROM note_marks m",  # noqa: S608
        ) as cur:
            rows = await cur.fetchall()
        todo: list[tuple[int, str]] = []
        for mark_id, note_id, paper_note in rows:
            out["checked"] += 1
            if note_id is not None:
                out["already"] += 1
            elif paper_note is None:
                out["no_note"] += 1
            else:
                todo.append((int(paper_note), str(mark_id)))
        out["filled"] = len(todo)
        if dry_run or not todo:
            return out
        await conn.executemany(
            "UPDATE note_marks SET note_id = ? WHERE id = ? AND note_id IS NULL",
            todo)
        await conn.commit()
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)
    out = asyncio.run(backfill(load_settings().db_path, dry_run=args.dry_run))
    verb = "would fill" if args.dry_run else "filled"
    print(f"summary: checked={out['checked']} {verb}={out['filled']} "
          f"already={out['already']} no_note={out['no_note']}"
          + (" (dry run)" if args.dry_run else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
