"""Make every figure the HTML reader shows markable, for papers ingested
before figures outside ``\\begin{figure}`` were recognised.

A figure is marked (and opened by a ``[fig:]`` citation) through its asset
entry and the ``phfig-NNN`` anchor the render puts before it. Ingest used to
recognise only figure environments whose first ``\\includegraphics``
resolves, so a wrapfigure, a teaser in ``center``, a ``strip`` / ``listing``
float, a TikZ figure or a figure whose first image is commented out had
neither. This step adds them to ``asset/figures.json`` with ids after every
number the paper has used (existing ids keep their image); the
``paperhub-rerender-html`` step that follows anchors them.

Only LaTeX papers shown in the HTML reader apply; a paper the reader shows as
a PDF reports ``pdf_reader``. Idempotent: a paper already done reports
``unchanged``.

Usage:
    uv run paperhub-backfill-figure-blocks --dry-run
    uv run paperhub-backfill-figure-blocks [--paper-content-id 99]
"""
from __future__ import annotations

import argparse
import asyncio
import logging
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

import aiosqlite

from paperhub.config import load_settings
from paperhub.pipelines.figure_blocks import extend_latex_figures, plan_new_figures

_LOG = logging.getLogger("paperhub.backfill_figure_blocks")


@dataclass
class BlockResult:
    # added | would_add | unchanged | pdf_reader | not_latex | no_asset
    status: str
    added: list[str] = field(default_factory=list)
    kinds: list[str] = field(default_factory=list)


def process_paper(source_path: str | None, cache_dir: Path, *, dry_run: bool) -> BlockResult:
    cache_dir = Path(cache_dir)
    flat = cache_dir / "source.flattened.tex"
    if source_path is None or not flat.is_file():
        return BlockResult("not_latex")
    if any(cache_dir.glob("*.pdf")):
        return BlockResult("pdf_reader")
    resource_dir = Path(source_path).parent
    flattened = flat.read_text(encoding="utf-8")
    planned = plan_new_figures(cache_dir, resource_dir, flattened)
    if planned is None:
        return BlockResult("no_asset")
    if not planned:
        return BlockResult("unchanged")
    kinds = [f"{f.kind}:{f.index}" for _, f in planned]
    if dry_run:
        return BlockResult("would_add", [fid for fid, _ in planned], kinds)
    added = extend_latex_figures(cache_dir, resource_dir, flattened)
    return BlockResult("added", [f.id for f in added], kinds)


async def _amain() -> int:
    parser = argparse.ArgumentParser(
        prog="paperhub-backfill-figure-blocks",
        description="Add the figures the reader shows but the asset lacks (idempotent).",
    )
    parser.add_argument("--paper-content-id", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true",
                        help="Report what would be added without writing.")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO,
                        format="%(asctime)s %(name)s %(levelname)s %(message)s")
    settings = load_settings()
    sql = "SELECT id, source_path, source_dir_path FROM paper_content"
    params: tuple[int, ...] = ()
    if args.paper_content_id is not None:
        sql += " WHERE id = ?"
        params = (args.paper_content_id,)
    counts: Counter[str] = Counter()
    figures = 0
    async with (aiosqlite.connect(settings.db_path) as conn,
                conn.execute(sql + " ORDER BY id", params) as cur):
        rows = [tuple(r) for r in await cur.fetchall()]
    for pid, source_path, sd in rows:
        if sd is None:
            counts["not_latex"] += 1
            continue
        try:
            r = process_paper(source_path, Path(sd), dry_run=args.dry_run)
        except Exception:  # noqa: BLE001 - per-paper recovery; reported below
            _LOG.exception("pcid=%d: error", pid)
            counts["error"] += 1
            continue
        counts[r.status] += 1
        figures += len(r.added)
        if r.added:
            _LOG.info("pcid=%d: %s %s (%s)", pid, r.status, r.added, ", ".join(r.kinds))
    _LOG.info("summary%s: %s, figures %s: %d", " (dry run)" if args.dry_run else "",
              dict(sorted(counts.items())), "to add" if args.dry_run else "added", figures)
    return 1 if counts["error"] else 0


def main() -> None:
    raise SystemExit(asyncio.run(_amain()))


if __name__ == "__main__":
    main()
