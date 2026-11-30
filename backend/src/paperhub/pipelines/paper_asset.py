# backend/src/paperhub/pipelines/paper_asset.py
"""Unified PaperAsset contract (SRS v2.19 §III-5.1).

Both ingestion paths (arXiv LaTeX, PDF→Marker) normalize to this file-based
bundle under <source_dir>/asset/ so it survives paper_content cache-hits and is
read directly by the F3 slide agent. No DB column — located via source_dir_path.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

_LOG = logging.getLogger("paperhub.paper_asset")


@dataclass(frozen=True)
class FigureAsset:
    id: str
    caption: str
    page: int | None
    section: str | None
    image_path: str            # relative to the asset dir, e.g. "figures/fig-001.png"
    # Where the figure sits in the reader, so a [fig:P/ID] citation can open
    # on it. PDF reader: its bbox in PDF points on ``page`` (0-based).
    bbox: tuple[float, float, float, float] | None = None
    # HTML reader (LaTeX papers): the ordinal of its figure environment in the
    # flattened source; the render puts a ``phfig-<id>`` anchor before it.
    env_index: int | None = None
    # A LaTeX figure outside figure environments (a wrapfigure, a teaser in
    # ``center``, ...): its ordinal among ``figure_blocks.figure_blocks``.
    block_index: int | None = None
    # A LaTeX figure of several images: how many panels its image composes.
    panels: int | None = None

    @property
    def in_latex_source(self) -> bool:
        """A LaTeX figure placed in the HTML reader (env or block)."""
        return self.env_index is not None or self.block_index is not None

    def abs_image_path(self, source_dir: Path) -> Path:
        return paper_asset_dir(source_dir) / self.image_path


@dataclass(frozen=True)
class EquationAsset:
    id: str
    latex: str
    section: str | None


@dataclass(frozen=True)
class SectionAsset:
    name: str
    order: int


@dataclass(frozen=True)
class PaperAsset:
    figures: list[FigureAsset] = field(default_factory=list)
    equations: list[EquationAsset] = field(default_factory=list)
    sections: list[SectionAsset] = field(default_factory=list)


def paper_asset_dir(source_dir: Path) -> Path:
    return Path(source_dir) / "asset"


def write_paper_asset(asset: PaperAsset, source_dir: Path) -> None:
    d = paper_asset_dir(source_dir)
    d.mkdir(parents=True, exist_ok=True)
    (d / "figures.json").write_text(
        json.dumps([asdict(f) for f in asset.figures], ensure_ascii=False, indent=2),
        encoding="utf-8")
    (d / "equations.json").write_text(
        json.dumps([asdict(e) for e in asset.equations], ensure_ascii=False, indent=2),
        encoding="utf-8")
    (d / "structure.json").write_text(
        json.dumps([asdict(s) for s in asset.sections], ensure_ascii=False, indent=2),
        encoding="utf-8")


_FIGURE_FIELDS = ("id", "caption", "page", "section", "image_path")


def _load(path: Path) -> object:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else []


def _known_fields(
    raw: object, fields: tuple[str, ...], origin: Path,
) -> list[dict[str, Any]]:
    """The entries of an asset json list, reduced to ``fields``.

    Asset files written by other tools or older/experimental pipeline versions
    may carry extra keys (``kind``, ``depth``); those are ignored. Entries
    missing a field are skipped with a warning, so one odd entry never makes
    the whole asset unreadable.
    """
    out: list[dict[str, Any]] = []
    for x in raw if isinstance(raw, list) else []:
        if not isinstance(x, dict) or any(k not in x for k in fields):
            _LOG.warning("skipping malformed entry in %s: %r", origin, x)
            continue
        out.append({k: x[k] for k in fields})
    return out


def _read_figures(raw: object, origin: Path) -> list[FigureAsset]:
    """Usable figures: known fields only, and imageless figures
    (``image_path == ""``, a TikZ figure never rasterised) are skipped."""
    figs: list[FigureAsset] = []
    # Optional location fields (absent in assets written before them).
    raw_by_id = {str(x.get("id")): x for x in raw if isinstance(x, dict)} \
        if isinstance(raw, list) else {}
    for x in _known_fields(raw, _FIGURE_FIELDS, origin):
        if not x["image_path"]:
            _LOG.warning("skipping imageless figure %s in %s", x["id"], origin)
            continue
        extra = raw_by_id.get(x["id"], {})
        bbox = extra.get("bbox")
        env_index = extra.get("env_index")
        block_index = extra.get("block_index")
        panels = extra.get("panels")
        figs.append(FigureAsset(
            **x,
            bbox=(tuple(float(v) for v in bbox)  # type: ignore[arg-type]
                  if isinstance(bbox, list) and len(bbox) == 4 else None),
            env_index=env_index if isinstance(env_index, int) else None,
            block_index=block_index if isinstance(block_index, int) else None,
            panels=panels if isinstance(panels, int) else None,
        ))
    return figs


def read_paper_asset(source_dir: Path) -> PaperAsset | None:
    d = paper_asset_dir(source_dir)
    fjson = d / "figures.json"
    if not fjson.exists():
        return None
    figs = _read_figures(json.loads(fjson.read_text(encoding="utf-8")), fjson)
    eqs_p = d / "equations.json"
    eqs = [
        EquationAsset(**x)
        for x in _known_fields(_load(eqs_p), ("id", "latex", "section"), eqs_p)
    ]
    sec_p = d / "structure.json"
    secs = [
        SectionAsset(**x)
        for x in _known_fields(_load(sec_p), ("name", "order"), sec_p)
    ]
    return PaperAsset(figures=figs, equations=eqs, sections=secs)


@dataclass(frozen=True)
class BlockAsset:
    """One Marker block, persisted for PDF bilingual reading (Plan H1).

    ``page`` is 0-based; ``bbox`` is (x0, y0, x1, y1) in Marker/PDF points.
    """

    block_id: str
    block_type: str
    page: int
    bbox: tuple[float, float, float, float]
    html: str
    section: str | None


def write_block_assets(
    source_dir: Path, blocks: list[BlockAsset], *, inline_math_llm: bool,
) -> None:
    """Write ``asset/blocks.json`` (Marker reading order). Additive: touches nothing else."""
    d = paper_asset_dir(source_dir)
    d.mkdir(parents=True, exist_ok=True)
    payload = {
        "inline_math_llm": inline_math_llm,
        "blocks": [{**asdict(b), "bbox": list(b.bbox)} for b in blocks],
    }
    # Atomic: a kill mid-write must never leave a truncated blocks.json.
    fd, tmp = tempfile.mkstemp(dir=d, prefix="blocks.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps(payload, ensure_ascii=False, indent=2))
        os.replace(tmp, d / "blocks.json")
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def read_block_assets(source_dir: Path) -> tuple[list[BlockAsset], bool] | None:
    p = paper_asset_dir(source_dir) / "blocks.json"
    if not p.exists():
        return None
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        blocks = [
            BlockAsset(**{**x, "bbox": tuple(float(v) for v in x["bbox"])})
            for x in raw["blocks"]
        ]
    except (ValueError, KeyError, TypeError) as exc:  # JSONDecodeError is a ValueError
        _LOG.warning("unreadable %s (%s) - treating as missing", p, exc)
        return None
    return blocks, bool(raw.get("inline_math_llm", False))
