"""Figures the legacy ``\\begin{figure}`` numbering misses, so the HTML reader
can mark every image it shows as one figure.

``latex_source_to_asset`` numbers figure environments whose FIRST
``\\includegraphics`` resolves. It misses:

* figure environments whose first image is commented out / not shipped while
  a later one shows, and those drawn in TikZ (rendered to ``tikz-fig-NNN.png``
  by :func:`~paperhub.pipelines.tikz_figures.rasterize_tikz_figures`) —
  located like any figure environment, by ``env_index``;
* images outside a figure environment: ``wrapfigure`` / ``SCfigure`` /
  ``strip`` / ``listing`` / ``table`` floats, a teaser in ``center`` or
  ``minipage``, an image alone in its paragraph — located by ``block_index``,
  their ordinal among :func:`figure_blocks`.

Block ordinals are syntactic (an image block counts whether or not its file
resolves), so a figure stored with a ``block_index`` keeps pointing at the
same block. :func:`extend_latex_figures` adds the figures an asset lacks with
ids after every number the paper has used, so stored ``fig-NNN`` references
(marks, decks, citations) keep their image.
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field, replace
from pathlib import Path

import pymupdf

from paperhub.pipelines.figure_numbers import _strip_comments
from paperhub.pipelines.latex_to_asset import (
    _COMMENT_ENV_RE,
    _FIGURE_ENV_RE,
    _REF_CMD_RE,
    PanelSource,
    _braced,
    _clean_caption,
    _current_section,
    _section_map,
    _stage_figure,
    figure_env_starts,
    figure_envs,
    figure_panels,
    in_latex_comment,
    main_caption,
    stage_panels,
)
from paperhub.pipelines.paper_asset import (
    FigureAsset,
    paper_asset_dir,
    read_paper_asset,
    write_paper_asset,
)
from paperhub.pipelines.sentinels import inject_figure_sentinels
from paperhub.pipelines.tikz_figures import rasterize_tikz_figures, tikz_unit_png, tikz_units

logger = logging.getLogger(__name__)

_BEGIN_END_RE = re.compile(r"\\(begin|end)\s*\{([^}]*)\}")
_IG_RE = re.compile(r"\\includegraphics\s*(\[[^\]]*\])?\s*\{([^}]+)\}")
# A size in text units marks an inline icon, not a figure.
_INLINE_SIZE_RE = re.compile(
    r"(?:height|width|totalheight)\s*=\s*[\d.]*\s*(?:em|ex)\b|\\baselineskip|\\fontcharht"
    r"|\\ht\\strutbox")
# Floats (other than figure / figure*) whose image is a figure of the paper.
FLOAT_ENVS = frozenset({
    "wrapfigure", "wrapfigure*", "SCfigure", "SCfigure*", "sidewaysfigure",
    "sidewaysfigure*", "strip", "listing", "listing*", "table", "table*",
    "sidewaystable", "floatingfigure", "wrapfloat", "marginfigure", "figwindow",
    "teaserfigure",
})
# Layout blocks a stand-alone image sits in (a teaser after \maketitle).
BLOCK_ENVS = frozenset({"center", "flushleft", "flushright", "minipage", "adjustbox"})
# An image inside these is not a figure block: figure environments are numbered
# by env_index; table cells, author photos, code and math are not figures.
_SKIP_ENVS = frozenset({
    "figure", "figure*", "comment",
    "tabular", "tabular*", "tabularx", "tabulary", "longtable", "array",
    "NiceTabular", "NiceTabular*", "tblr", "longtblr", "supertabular",
    "IEEEbiography", "IEEEbiographynophoto", "biography",
    "verbatim", "verbatim*", "lstlisting", "minted",
    "equation", "equation*", "align", "align*", "gather", "gather*", "math",
    "displaymath", "tikzpicture", "forest", "circuitikz", "pgfpicture",
})
_TOKEN_RE = re.compile(r"PH(?:CHUNK|FIG)ANCHOR\d+END")
# What may share a paragraph with a stand-alone image.
_LAYOUT_RE = re.compile(
    r"\\(?:centering|noindent|hfill|vfill|par|leavevmode|smallskip|medskip|bigskip"
    r"|newline|linebreak|null)\b|\\[vh]space\*?\s*\{[^}]*\}|\\\\(?:\[[^\]]*\])?")
_BLANK_LINE_RE = re.compile(r"\n[ \t]*\n")
_LEAD_RE = re.compile(r"(?:\s|PH(?:CHUNK|FIG)ANCHOR\d+END)*")


@dataclass(frozen=True)
class _Env:
    name: str
    begin: int        # at ``\begin``
    body: int         # after ``\begin{name}``
    end_start: int    # at ``\end`` (len(text) when never closed)
    end: int          # after ``\end{name}``


@dataclass(frozen=True)
class ImageBlock:
    """An image block outside figure environments; ``text[start:end]``."""

    start: int
    end: int


@dataclass(frozen=True)
class FoundFigure:
    """A figure the reader shows, as the new rules see it."""

    kind: str                # "env" (a figure environment) | "block"
    index: int               # env_index | block_index
    start: int
    caption: str
    section: str | None
    panels: list[PanelSource] = field(default_factory=list)


def _envs(text: str) -> list[_Env]:
    """Every environment that is part of the document (``\\begin`` not in a
    ``%`` comment), matched by name."""
    out: list[_Env] = []
    stack: list[tuple[str, int, int]] = []
    for m in _BEGIN_END_RE.finditer(text):
        if in_latex_comment(text, m.start()):
            continue
        name = m.group(2).strip()
        if m.group(1) == "begin":
            stack.append((name, m.start(), m.end()))
            continue
        if not any(n == name for n, _, _ in stack):
            continue
        while stack:
            n, b, body = stack.pop()
            out.append(_Env(n, b, body, m.start(), m.end()))
            if n == name:
                break
    out += [_Env(n, b, body, len(text), len(text)) for n, b, body in stack]
    return sorted(out, key=lambda e: e.begin)


def _sites(text: str) -> list[tuple[int, int, str | None]]:
    """``(start, end, options)`` of every image: an ``\\includegraphics`` or
    a TikZ drawing (one image each), in document order."""
    units = [(s, e) for s, e, _ in tikz_units(text)]
    sites: list[tuple[int, int, str | None]] = [(s, e, None) for s, e in units]
    for m in _IG_RE.finditer(text):
        if not any(s <= m.start() < e for s, e in units):
            sites.append((m.start(), m.end(), m.group(1) or ""))
    return sorted(sites)


def _image_only(text: str, lo: int, hi: int) -> bool:
    """Whether ``text[lo:hi]`` holds nothing but images and layout commands."""
    rest = _strip_comments(text[lo:hi])
    rest = _IG_RE.sub(" ", rest)
    for s, e, _ in sorted(tikz_units(rest), reverse=True):
        rest = rest[:s] + " " + rest[e:]
    rest = _LAYOUT_RE.sub(" ", _TOKEN_RE.sub(" ", rest))
    return not rest.replace("{", "").replace("}", "").strip()


def _paragraph(text: str, pos: int, end: int, inner: _Env | None) -> tuple[int, int]:
    lo = inner.body if inner else 0
    hi = inner.end_start if inner else len(text)
    before = [m.end() for m in _BLANK_LINE_RE.finditer(text, lo, pos)]
    after = _BLANK_LINE_RE.search(text, end, hi)
    return (before[-1] if before else lo), (after.start() if after else hi)


def figure_blocks(text: str) -> list[ImageBlock]:
    """Image blocks outside figure environments, in document order (the
    position is the ``block_index``). Several images in one block are one
    figure. Commented-out images, inline icons, table cells, author photos and
    images in figure environments are not blocks."""
    envs = _envs(text)
    comments = [(c.start(), c.end()) for c in _COMMENT_ENV_RE.finditer(text)
                if not in_latex_comment(text, c.start())]
    spans: set[tuple[int, int]] = set()
    for s, e, opts in _sites(text):
        if in_latex_comment(text, s) or any(a <= s < b for a, b in comments):
            continue
        if opts and _INLINE_SIZE_RE.search(opts):
            continue
        around = [v for v in envs if v.body <= s < v.end_start]
        if any(v.name in _SKIP_ENVS for v in around):
            continue
        floats = [v for v in around if v.name in FLOAT_ENVS]
        blocks = [v for v in around if v.name in BLOCK_ENVS]
        if floats or blocks:
            c = (floats or blocks)[0]
            spans.add((c.begin, c.end))
            continue
        lo, hi = _paragraph(text, s, e, around[-1] if around else None)
        if not _image_only(text, lo, hi):
            continue
        start = _LEAD_RE.match(text, lo)
        spans.add((start.end() if start else lo, len(text[:hi].rstrip())))
    return [ImageBlock(a, b) for a, b in sorted(spans)]


def figure_block_starts(text: str) -> list[int]:
    """Start offset of every image block, by ``block_index``."""
    return [b.start for b in figure_blocks(text)]


def substitute_tikz_pngs(text: str, resource_dir: Path) -> str:
    """``text`` with each TikZ drawing whose rendered png exists in
    ``resource_dir`` replaced by ``\\includegraphics`` of it — what the render
    shows (``rasterize_tikz_figures`` names them the same way)."""
    out = text
    for i, (s, e, _) in reversed(list(enumerate(tikz_units(text), start=1))):
        png = tikz_unit_png(i)
        if (resource_dir / png).is_file():
            out = out[:s] + f"\\includegraphics{{{png}}}" + out[e:]
    return out


_CAPTIONOF_RE = re.compile(r"\\captionof\*?\s*\{[^}]*\}")
_HAND_CAPTION_RE = re.compile(r"\\thefigure\s*[:.]")
_HAND_CAPTION_WINDOW = 600


def _block_caption(text: str, block: ImageBlock) -> str:
    """A block's caption: its ``\\caption`` / ``\\captionof``, else one
    written by hand right after it (``\\refstepcounter{figure}`` …
    ``Figure~\\thefigure: …``, a teaser after ``\\maketitle``)."""
    body = text[block.start:block.end]
    cap = main_caption(body)
    if cap:
        return cap
    stripped = _strip_comments(body)
    for m in _CAPTIONOF_RE.finditer(stripped):
        long = _braced(stripped, m.end(), "{", "}")
        if long is not None:
            return _clean_caption(_REF_CMD_RE.sub("", long[0]).replace("\\ ", " "))
    after = _strip_comments(text[block.end:block.end + _HAND_CAPTION_WINDOW])
    hand = _HAND_CAPTION_RE.search(after)
    if hand is None or "\\refstepcounter{figure}" not in after[:hand.start()] \
            or _IG_RE.search(after, 0, hand.start()):
        return ""
    tail = after[hand.end():]
    stop = re.search(r"\\par\b|\n[ \t]*\n|\\endgroup", tail)
    return _clean_caption(_REF_CMD_RE.sub("", tail[:stop.start() if stop else len(tail)]))


def recognised_figures(resource_dir: Path, flattened: str) -> list[FoundFigure]:
    """Every figure the reader shows as an image: figure environments with an
    image that resolves (any of their images, TikZ drawings included) and
    image blocks with one, in document order per kind."""
    text = substitute_tikz_pngs(flattened, resource_dir)
    sec_map = _section_map(text)
    comments = [(c.start(), c.end()) for c in _COMMENT_ENV_RE.finditer(text)
                if not in_latex_comment(text, c.start())]
    found: list[FoundFigure] = []
    for k, m in enumerate(_FIGURE_ENV_RE.finditer(text)):
        if in_latex_comment(text, m.start()) or any(a <= m.start() < b for a, b in comments):
            continue
        panels = figure_panels(_strip_comments(m.group(1)), resource_dir)
        if panels:
            found.append(FoundFigure(
                "env", k, m.start(), main_caption(m.group(1)),
                _current_section(m.start(), sec_map), panels))
    for k, b in enumerate(figure_blocks(text)):
        panels = figure_panels(_strip_comments(text[b.start:b.end]), resource_dir)
        if panels:
            found.append(FoundFigure(
                "block", k, b.start, _block_caption(text, b),
                _current_section(b.start, sec_map), panels))
    return found


_FIG_NUM_RE = re.compile(r"^fig-(\d+)")


def next_figure_number(
    figures: list[FigureAsset], cache_dir: Path, resource_dir: Path, flattened: str,
) -> int:
    """The first figure number no reference can mean yet: past every stored
    id, every staged ``fig-NNN`` image (a figure dropped from the asset keeps
    its file, and maybe a deck's reference) and every number the legacy
    numbering hands out."""
    used = [int(m.group(1)) for f in figures if (m := _FIG_NUM_RE.match(f.id))]
    fig_dir = paper_asset_dir(cache_dir) / "figures"
    if fig_dir.is_dir():
        used += [int(m.group(1)) for p in fig_dir.iterdir()
                 if (m := _FIG_NUM_RE.match(p.name))]
    used.append(len(figure_envs(resource_dir, flattened)))
    return max(used) + 1


def _key(f: FigureAsset) -> tuple[str, int] | None:
    if f.block_index is not None:
        return ("block", f.block_index)
    if f.env_index is not None:
        return ("env", f.env_index)
    return None


def _drawable(path: Path) -> bool:
    """Whether the image can be staged: a raster file, or a PDF / EPS that
    pymupdf opens (an EPS it cannot open shows nothing in the reader)."""
    if path.suffix.lower() not in (".pdf", ".eps", ".ps"):
        return True
    try:
        with pymupdf.open(path):  # type: ignore[no-untyped-call]
            return True
    except Exception:  # noqa: BLE001 — any open failure: not drawable
        return False


def plan_new_figures(
    cache_dir: Path, resource_dir: Path, flattened: str,
) -> list[tuple[str, FoundFigure]] | None:
    """``(new id, figure)`` for each figure the reader shows that the asset
    lacks; None when the paper has no asset."""
    asset = read_paper_asset(cache_dir)
    if asset is None:
        return None
    have = {k for f in asset.figures if (k := _key(f)) is not None}
    new = [f for f in recognised_figures(resource_dir, flattened)
           if (f.kind, f.index) not in have
           and all(_drawable(p.resolved) for p in f.panels)]
    n = next_figure_number(asset.figures, cache_dir, resource_dir, flattened)
    return [(f"fig-{n + i:03d}", f) for i, f in enumerate(new)]


def extend_latex_figures(
    cache_dir: Path, resource_dir: Path, flattened: str,
) -> list[FigureAsset]:
    """Add the figures the asset lacks (ids after every used number) and
    write it; returns the figures added. Idempotent."""
    planned = plan_new_figures(cache_dir, resource_dir, flattened)
    asset = read_paper_asset(cache_dir)
    if not planned or asset is None:
        return []
    figures_dir = paper_asset_dir(cache_dir) / "figures"
    added: list[FigureAsset] = []
    for fid, f in planned:
        n = int(fid[4:])
        try:
            image_path = (stage_panels(f.panels, figures_dir, n) if len(f.panels) > 1
                          else _stage_figure(f.panels[0].resolved, figures_dir, n))
        except Exception:  # noqa: BLE001 — pymupdf / IO errors
            logger.warning("figure_blocks: failed to stage %s (%s %d)", fid, f.kind,
                           f.index, exc_info=True)
            continue
        added.append(FigureAsset(
            id=fid, caption=f.caption, page=None, section=f.section,
            image_path=image_path,
            env_index=f.index if f.kind == "env" else None,
            block_index=f.index if f.kind == "block" else None,
            panels=len(f.panels) if len(f.panels) > 1 else None,
        ))
    if added:
        write_paper_asset(replace(asset, figures=[*asset.figures, *added]), cache_dir)
    return added


def anchor_asset_figures(
    marked: str, cache_dir: Path, *, blocks: bool = True,
) -> tuple[str, set[str]]:
    """Put each asset figure's ``phfig`` sentinel before its figure
    environment or image block in the (chunk-sentinel-marked) render source;
    returns the anchored ids. ``blocks=False`` anchors figure environments
    only (when the block ordinals cannot be trusted for this text)."""
    asset = read_paper_asset(cache_dir)
    if asset is None:
        return marked, set()
    env_starts = figure_env_starts(marked)
    block_starts = figure_block_starts(marked) if blocks else []
    starts = sorted(set(env_starts) | set(block_starts))
    at = {p: i for i, p in enumerate(starts)}
    figures: list[tuple[str, int]] = []
    for f in asset.figures:
        if f.block_index is not None:
            if f.block_index < len(block_starts):
                figures.append((f.id, at[block_starts[f.block_index]]))
        elif f.env_index is not None and f.env_index < len(env_starts):
            figures.append((f.id, at[env_starts[f.env_index]]))
    return inject_figure_sentinels(marked, starts, figures)


def prepare_figures(
    marked: str, flattened: str, *, preamble: str, resource_dir: Path, cache_dir: Path,
) -> tuple[str, set[str]]:
    """The render's figure pass: draw TikZ figures to png, add the figures the
    asset lacks (now that their images exist), then anchor every figure.
    Returns the marked text and the anchored ids."""
    tikzed = rasterize_tikz_figures(marked, preamble=preamble, out_dir=resource_dir)
    try:
        extend_latex_figures(cache_dir, resource_dir, flattened)
    except Exception:  # noqa: BLE001 — never block a render on new figures
        logger.warning("figure_blocks: extending the asset failed", exc_info=True)
    # A TikZ \foreach that fails to compile is dropped, which would shift
    # every later block: anchor blocks only when none went missing.
    same = len(figure_blocks(marked)) == len(figure_blocks(tikzed))
    if not same:
        logger.warning("figure_blocks: TikZ pass changed the image blocks; "
                       "anchoring figure environments only")
    return anchor_asset_figures(tikzed, cache_dir, blocks=same)
