"""paperhub-backfill-figure-blocks: papers ingested before the fix gain the
figures the reader shows but their asset lacks; existing ids are kept."""
from __future__ import annotations

from pathlib import Path

from paperhub.cli.backfill_figure_blocks import process_paper
from paperhub.pipelines.latex_to_asset import latex_source_to_asset
from paperhub.pipelines.paper_asset import read_paper_asset, write_paper_asset

_PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00"
        b"\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n"
        b"-\xb4\x00\x00\x00\x00IEND\xaeB`\x82")

FLAT = r"""\begin{center}\includegraphics{t.png}\end{center}

\begin{figure}\includegraphics{a.png}\caption{A.}\end{figure}
\begin{wrapfigure}{r}{3cm}\includegraphics{w.png}\caption{W.}\end{wrapfigure}
"""


def _paper(tmp_path: Path) -> tuple[Path, Path]:
    cache = tmp_path / "cache"
    src = cache / "source"
    src.mkdir(parents=True)
    for n in "taw":
        (src / f"{n}.png").write_bytes(_PNG + n.encode())
    (src / "main.tex").write_text("x", encoding="utf-8")
    (cache / "source.flattened.tex").write_text(FLAT, encoding="utf-8")
    write_paper_asset(latex_source_to_asset(src, FLAT, source_dir=cache), cache)
    return src / "main.tex", cache


def test_dry_run_reports_and_writes_nothing(tmp_path: Path) -> None:
    main, cache = _paper(tmp_path)
    before = (cache / "asset" / "figures.json").read_bytes()
    r = process_paper(str(main), cache, dry_run=True)
    assert r.status == "would_add" and r.added == ["fig-002", "fig-003"]
    assert (cache / "asset" / "figures.json").read_bytes() == before


def test_adds_once_then_unchanged(tmp_path: Path) -> None:
    main, cache = _paper(tmp_path)
    r = process_paper(str(main), cache, dry_run=False)
    assert r.status == "added" and r.added == ["fig-002", "fig-003"]
    asset = read_paper_asset(cache)
    assert asset is not None
    assert [(f.id, f.env_index, f.block_index) for f in asset.figures] == [
        ("fig-001", 0, None), ("fig-002", None, 0), ("fig-003", None, 1)]
    assert asset.figures[0].abs_image_path(cache).read_bytes().endswith(b"a")
    assert process_paper(str(main), cache, dry_run=False).status == "unchanged"


def test_not_applicable_papers(tmp_path: Path) -> None:
    main, cache = _paper(tmp_path)
    (cache / "paper.pdf").write_bytes(b"%PDF")  # the PDF reader shows this one
    assert process_paper(str(main), cache, dry_run=False).status == "pdf_reader"
    other = tmp_path / "other"
    other.mkdir()
    assert process_paper(None, other, dry_run=False).status == "not_latex"
    (other / "source.flattened.tex").write_text(FLAT, encoding="utf-8")
    assert process_paper(str(other / "main.tex"), other, dry_run=False).status == "no_asset"
