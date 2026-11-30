"""Figures the reader shows as an image but ``\\begin{figure}`` does not hold:
wrapfigure, a teaser in ``center``, an image-only paragraph, ``strip`` /
``listing`` / ``table`` floats holding an image, TikZ figures drawn to a png,
and figure environments whose first ``\\includegraphics`` does not show."""
from __future__ import annotations

from pathlib import Path

from paperhub.pipelines.figure_blocks import (
    figure_blocks,
    recognised_figures,
    substitute_tikz_pngs,
)
from paperhub.pipelines.sentinels import inject_sentinels

PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06"
       b"\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00"
       b"\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82")


def _src(tmp_path: Path, *names: str) -> Path:
    src = tmp_path / "source"
    for n in names:
        (src / n).parent.mkdir(parents=True, exist_ok=True)
        (src / n).write_bytes(PNG)
    return src


TEX = r"""\maketitle

\begin{center}
    \includegraphics[width=\textwidth]{figs/teaser.png}
\end{center}
Some text with an inline icon \includegraphics[height=1em]{figs/icon.png} here.

\begin{wrapfigure}{r}{0.4\textwidth}
\centering
\includegraphics[width=0.4\textwidth]{figs/wrap.png}
\caption{\textbf{Gating.} The gate.}
\end{wrapfigure}
\begin{figure}[t]\includegraphics{figs/normal.png}\caption{Normal.}\end{figure}

\begin{table}
\begin{tabular}{cc} \includegraphics[height=8pt]{figs/icon.png} & a \\ \end{tabular}
\end{table}

\noindent\includegraphics[width=\linewidth]{figs/alone.png}

% \begin{wrapfigure}{r}{0.3\textwidth}\includegraphics{figs/old.png}\end{wrapfigure}
\begin{comment}
\begin{center}\includegraphics{figs/old.png}\end{center}
\end{comment}
\begin{IEEEbiography}[{\includegraphics[width=1in]{figs/me.png}}]{Me} bio\end{IEEEbiography}
\begin{strip}
\centering
\includegraphics[width=0.95\linewidth]{figs/strip.png}
\captionof{figure}{\textbf{Spillage-aware.} Strip caption.}
\end{strip}
\begin{listing}
\caption{Task definition.}
\includegraphics[width=.49\textwidth]{figs/listing.png}
\end{listing}
"""

ALL = ("figs/teaser.png", "figs/icon.png", "figs/wrap.png", "figs/normal.png",
       "figs/alone.png", "figs/old.png", "figs/me.png", "figs/strip.png",
       "figs/listing.png")


def test_blocks_are_image_blocks_outside_figure_environments() -> None:
    blocks = figure_blocks(TEX)
    bodies = [TEX[b.start:b.end] for b in blocks]
    assert [b for b in bodies if "teaser" in b][0].startswith(r"\begin{center}")
    assert [b for b in bodies if "wrap.png" in b][0].startswith(r"\begin{wrapfigure}")
    assert [b for b in bodies if "alone" in b][0].startswith(r"\noindent")
    assert [b for b in bodies if "strip.png" in b][0].startswith(r"\begin{strip}")
    assert [b for b in bodies if "listing.png" in b][0].startswith(r"\begin{listing}")
    # Not figures: an inline icon, an icon in a table cell, an author photo,
    # anything commented out, a figure environment (numbered separately).
    joined = "".join(bodies)
    for name in ("icon", "me.png", "old.png", "normal.png"):
        assert name not in joined
    assert len(blocks) == 5
    assert [b.start for b in blocks] == sorted(b.start for b in blocks)


def test_block_ordinals_do_not_move_with_chunk_sentinels() -> None:
    starts = [0, TEX.index("Some text"), TEX.index(r"\noindent"), TEX.index("bio")]
    marked, _ = inject_sentinels(TEX, starts)
    assert len(figure_blocks(marked)) == len(figure_blocks(TEX))
    for a, b in zip(figure_blocks(TEX), figure_blocks(marked), strict=True):
        assert TEX[a.start:a.start + 20] == marked[b.start:b.start + 20]


def test_recognised_figures_resolve_images_and_captions(tmp_path: Path) -> None:
    src = _src(tmp_path, *ALL)
    found = recognised_figures(src, TEX)
    blocks = [f for f in found if f.kind == "block"]
    assert [f.index for f in blocks] == [0, 1, 2, 3, 4]
    assert [f.panels[0].resolved.name for f in blocks] == [
        "teaser.png", "wrap.png", "alone.png", "strip.png", "listing.png"]
    by_img = {f.panels[0].resolved.name: f for f in blocks}
    assert by_img["wrap.png"].caption == "Gating. The gate."
    assert by_img["strip.png"].caption == "Spillage-aware. Strip caption."
    assert by_img["listing.png"].caption == "Task definition."
    # The ordinary figure environment is recognised as env 0.
    envs = [f for f in found if f.kind == "env"]
    assert [(f.index, f.panels[0].resolved.name) for f in envs] == [(0, "normal.png")]


def test_block_without_a_shown_image_keeps_its_ordinal(tmp_path: Path) -> None:
    src = _src(tmp_path, "figs/wrap.png")  # the teaser's file is missing
    blocks = [f for f in recognised_figures(src, TEX) if f.kind == "block"]
    assert [f.index for f in blocks] == [1]


def test_teaser_caption_written_by_hand_after_the_block(tmp_path: Path) -> None:
    tex = r"""\begin{center}
    \includegraphics[width=\textwidth]{figs/teaser.png}
\end{center}
\vspace{-0.4cm}
\begingroup
\small
\refstepcounter{figure}\label{fig:pull}
\looseness=-1 Figure~\thefigure: \textbf{A long-context policy.} It imitates.
\par
"""
    found = recognised_figures(_src(tmp_path, "figs/teaser.png"), tex)
    assert [f.caption for f in found] == ["A long-context policy. It imitates."]


def test_figure_env_whose_first_image_is_commented_out(tmp_path: Path) -> None:
    tex = r"""\begin{figure}
% \includegraphics{imgs/gone.png}
\includegraphics{figs/fig1}
\caption{Shown.}
\end{figure}"""
    found = recognised_figures(_src(tmp_path, "figs/fig1.png"), tex)
    assert [(f.kind, f.index, f.panels[0].resolved.name, f.caption) for f in found] == [
        ("env", 0, "fig1.png", "Shown.")]


def test_commented_figure_env_is_not_recognised(tmp_path: Path) -> None:
    tex = "%\\begin{figure}\\includegraphics{figs/a.png}\\end{figure}\n"
    assert recognised_figures(_src(tmp_path, "figs/a.png"), tex) == []


TIKZ = r"""\begin{figure}
\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}
\caption{Drawn.}
\end{figure}
\begin{wrapfigure}{r}{0.4\textwidth}
\begin{tikzpicture}\draw (0,0) circle (1);\end{tikzpicture}
\caption{Circle.}
\end{wrapfigure}
"""


def test_tikz_units_map_to_their_rendered_pngs(tmp_path: Path) -> None:
    src = _src(tmp_path, "tikz-fig-001.png", "tikz-fig-002.png")
    sub = substitute_tikz_pngs(TIKZ, src)
    assert r"\includegraphics{tikz-fig-001.png}" in sub
    assert r"\includegraphics{tikz-fig-002.png}" in sub
    assert "tikzpicture" not in sub
    found = recognised_figures(src, TIKZ)
    assert [(f.kind, f.index, f.panels[0].resolved.name, f.caption) for f in found] == [
        ("env", 0, "tikz-fig-001.png", "Drawn."),
        ("block", 0, "tikz-fig-002.png", "Circle.")]
    # A TikZ figure that never rendered is a block all the same (its ordinal
    # is kept), it just has no image.
    assert len(figure_blocks(TIKZ)) == len(figure_blocks(sub)) == 1


def test_tikz_png_missing_leaves_the_env(tmp_path: Path) -> None:
    src = _src(tmp_path, "tikz-fig-002.png")
    sub = substitute_tikz_pngs(TIKZ, src)
    assert sub.count("tikzpicture") == 2  # the first stays as written
    assert [(f.kind, f.index) for f in recognised_figures(src, TIKZ)] == [("block", 0)]


# --- the asset: new figures get ids after every used number ---------------

from paperhub.pipelines.figure_blocks import (  # noqa: E402
    anchor_asset_figures,
    extend_latex_figures,
    plan_new_figures,
)
from paperhub.pipelines.latex_to_asset import latex_source_to_asset  # noqa: E402
from paperhub.pipelines.paper_asset import (  # noqa: E402
    paper_asset_dir,
    read_paper_asset,
    write_paper_asset,
)
from paperhub.pipelines.sentinels import postprocess_figure_sentinels  # noqa: E402

PAPER = r"""\maketitle

\begin{center}
\includegraphics[width=\textwidth]{figs/teaser.png}
\end{center}

\section{Method}
\begin{figure}\includegraphics{figs/a.png}\caption{First.}\end{figure}
\begin{wrapfigure}{r}{0.4\textwidth}
\includegraphics{figs/wrap.png}
\caption{Wrapped.}
\end{wrapfigure}
Text.
\begin{figure}\includegraphics{figs/b.png}\caption{Second.}\end{figure}
"""


def _ingested(tmp_path: Path) -> tuple[Path, Path]:
    src = tmp_path / "source"
    (src / "figs").mkdir(parents=True)
    for i, n in enumerate(("teaser", "a", "wrap", "b")):
        # distinct bytes per image so identity is checkable
        (src / "figs" / f"{n}.png").write_bytes(PNG + bytes([i]))
    write_paper_asset(latex_source_to_asset(src, PAPER, source_dir=tmp_path), tmp_path)
    return src, tmp_path


def _image_bytes(cache: Path) -> dict[str, bytes]:
    asset = read_paper_asset(cache)
    assert asset is not None
    return {f.id: f.abs_image_path(cache).read_bytes() for f in asset.figures}


def test_new_figures_get_ids_after_the_existing_ones(tmp_path: Path) -> None:
    src, cache = _ingested(tmp_path)
    before = _image_bytes(cache)
    assert sorted(before) == ["fig-001", "fig-002"]
    added = extend_latex_figures(cache, src, PAPER)
    assert [(f.id, f.block_index, f.caption, f.section) for f in added] == [
        ("fig-003", 0, "", None), ("fig-004", 1, "Wrapped.", "Method")]
    after = _image_bytes(cache)
    # Old ids keep their image; the new ones show the teaser and wrapfigure.
    assert {k: after[k] for k in before} == before
    assert after["fig-003"].endswith(bytes([0])) and after["fig-004"].endswith(bytes([2]))


def test_extending_twice_adds_nothing(tmp_path: Path) -> None:
    src, cache = _ingested(tmp_path)
    extend_latex_figures(cache, src, PAPER)
    first = (paper_asset_dir(cache) / "figures.json").read_text(encoding="utf-8")
    assert plan_new_figures(cache, src, PAPER) == []
    assert extend_latex_figures(cache, src, PAPER) == []
    assert (paper_asset_dir(cache) / "figures.json").read_text(encoding="utf-8") == first


def test_ids_skip_numbers_a_dropped_figure_still_holds(tmp_path: Path) -> None:
    """A figure dropped from the asset (commented out) keeps its image file,
    and a deck may still name it: its number is never handed out again."""
    src, cache = _ingested(tmp_path)
    (paper_asset_dir(cache) / "figures" / "fig-007.png").write_bytes(PNG)
    added = extend_latex_figures(cache, src, PAPER)
    assert [f.id for f in added] == ["fig-008", "fig-009"]


def test_no_asset_plans_nothing(tmp_path: Path) -> None:
    assert plan_new_figures(tmp_path, tmp_path, PAPER) is None
    assert extend_latex_figures(tmp_path, tmp_path, PAPER) == []


def test_every_figure_is_anchored_right_before_its_block(tmp_path: Path) -> None:
    src, cache = _ingested(tmp_path)
    extend_latex_figures(cache, src, PAPER)
    marked, _ = inject_sentinels(PAPER, [0, PAPER.index("Text.")])
    out, anchored = anchor_asset_figures(marked, cache)
    assert anchored == {"fig-001", "fig-002", "fig-003", "fig-004"}
    order = [out.index(f"PHFIGANCHOR{n}END") for n in ("003", "001", "004", "002")]
    assert order == sorted(order)
    for token, follows in (("PHFIGANCHOR003END", r"\begin{center}"),
                           ("PHFIGANCHOR004END", r"\begin{wrapfigure}")):
        assert out[out.index(token) + len(token):].lstrip().startswith(follows)
    # Only the anchors were added.
    html, found = postprocess_figure_sentinels(out)
    assert found == anchored
    for n in ("001", "002", "003", "004"):
        out = out.replace(f"PHFIGANCHOR{n}END", "")
    assert out == marked


def test_old_anchors_do_not_move_when_new_figures_join(tmp_path: Path) -> None:
    src, cache = _ingested(tmp_path)
    marked, _ = inject_sentinels(PAPER, [0, PAPER.index("Text.")])
    before, _ = anchor_asset_figures(marked, cache)
    extend_latex_figures(cache, src, PAPER)
    after, _ = anchor_asset_figures(marked, cache)
    for n in ("003", "004"):
        after = after.replace(f"PHFIGANCHOR{n}END", "")
    assert after == before


def test_an_image_that_cannot_be_drawn_is_not_planned(tmp_path: Path) -> None:
    """An EPS pymupdf cannot open shows nothing in the reader (paper 88):
    planning skips it, so the step stays a no-op on every run."""
    src, cache = _ingested(tmp_path)
    (src / "figs" / "wrap.png").unlink()
    (src / "figs" / "wrap.eps").write_bytes(b"%!PS-Adobe-3.0 EPSF-3.0\nnot really\n")
    tex = PAPER.replace("figs/wrap.png", "figs/wrap")  # resolves to the EPS
    planned = plan_new_figures(cache, src, tex)
    assert planned is not None
    assert [(f.kind, f.index) for _, f in planned] == [("block", 0)]
