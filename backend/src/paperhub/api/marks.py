"""Reading-marks REST surface (Plan H5b.1): highlights, quotes, figures,
equations and regions on a paper, each backed by a block in its paper note."""
from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import aiosqlite
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, model_validator

from paperhub.config import load_settings
from paperhub.db.connection import open_db
from paperhub.notes import marks as marks_store
from paperhub.notes.marks import (
    CiteAt,
    MarkConflict,
    MarkIn,
    MarkInputError,
    SavedTo,
    block_props,
)
from paperhub.notes.ops import ApplyResult
from paperhub.notes.store import list_blocks
from paperhub.notes.translated import reanchor_mark, retarget_mark

router = APIRouter(prefix="/marks", tags=["marks"])


class MarkCreated(BaseModel):
    mark: dict[str, Any]
    block: dict[str, Any] | None
    saved_to: SavedTo
    # A short mark landed as an inline citation: its block, the offset
    # just after the chip, and whether that paragraph was made for it.
    cite: dict[str, Any] | None = None


class RestoreIn(BaseModel):
    cite_at: CiteAt | None = None


class Restyle(BaseModel):
    """How to draw the mark now. A field left out keeps its value; a
    ``color`` sent as null is no colour."""
    model_config = ConfigDict(extra="forbid")

    style: str | None = None
    color: str | None = None

    @model_validator(mode="after")
    def _something(self) -> Restyle:
        if not self.model_fields_set:
            raise ValueError("send a style, a color, or both")
        return self


class Restyled(BaseModel):
    mark: dict[str, Any]
    # What changed in the notes with it: {note_id, revision, blocks}.
    redrawn: list[dict[str, Any]]


def _out(m: dict[str, Any]) -> dict[str, Any]:
    """A mark as the client gets it: with its reference block's props."""
    return {**m, "block_props": block_props(m)}


class TranslationWords(BaseModel):
    """Where a mark on a translation is drawn now: words of the paragraph's
    current translation, or None (its own words, gone: the original)."""
    model_config = ConfigDict(extra="forbid")

    now: dict[str, Any] | None
    # 復原 of a move: words no longer in the translation put the mark back
    # on its own words instead of being refused.
    undo: bool = False
    # A quote block whose mark was deleted: the mark comes back on that live
    # block (which shows it) and goes on ``now`` in one step ...
    revive_on: str | None = None
    # ... and the undo of that deletes it again on its old block id, at the
    # time it had while deleted (``prior.deleted_at``).
    delete_onto: str | None = None
    deleted_at: str | None = None


class PaperWords(BaseModel):
    """Where a mark on the paper's own words is now: pieces as a mark made
    on those words would have them (a lost reference put back)."""
    model_config = ConfigDict(extra="forbid")

    pieces: list[dict[str, Any]]
    # The words the quote block keeps: they stay its quote.
    marked: str | None = None
    revive_on: str | None = None
    delete_onto: str | None = None
    deleted_at: str | None = None


class ColorPatch(BaseModel):
    name: str | None = None
    visible: bool | None = None
    hex: str | None = None


class ColorNew(BaseModel):
    hex: str
    name: str


class ColorOrder(BaseModel):
    order: list[str]


@asynccontextmanager
async def _db() -> AsyncIterator[aiosqlite.Connection]:
    """A connection whose store errors map to HTTP statuses: unknown id 404,
    invalid input 422, a mark not in the state the request expects (a
    rejected block op, a mark deleted or changed elsewhere) 409; anything
    else is a 500."""
    async with open_db(load_settings().db_path) as conn:
        try:
            yield conn
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc
        except MarkInputError as exc:
            raise HTTPException(422, str(exc)) from exc
        except MarkConflict as exc:
            raise HTTPException(409, str(exc)) from exc


@router.post("", response_model=MarkCreated)
async def create_mark(body: MarkIn) -> MarkCreated:
    async with _db() as conn:
        mark, saved = await marks_store.create_mark(conn, body)
        cite = mark.pop("cite", None)
        block = next((b for b in await list_blocks(conn, saved.note_id)
                      if b.id == mark["block_id"]), None)
        mark["cite_block_id"] = cite["block_id"] if cite else None
        mark["note_paper_id"] = saved.note_paper_id
        mark["cross"] = saved.note_paper_id != mark["paper_content_id"]
        return MarkCreated(
            mark=_out(mark), block=block.model_dump() if block else None,
            saved_to=saved, cite=cite)


@router.get("/colors")
async def list_colors() -> list[dict[str, Any]]:
    async with _db() as conn:
        return await marks_store.colors(conn)


@router.patch("/colors/{color}")
async def patch_color(color: str, body: ColorPatch) -> list[dict[str, Any]]:
    async with _db() as conn:
        await marks_store.set_color(conn, color, name=body.name,
                                    visible=body.visible, hex=body.hex)
        return await marks_store.colors(conn)


@router.post("/colors")
async def add_color(body: ColorNew) -> list[dict[str, Any]]:
    """A new labelled colour (422 with the reason when refused)."""
    async with _db() as conn:
        await marks_store.add_color(conn, hex=body.hex, name=body.name)
        return await marks_store.colors(conn)


@router.put("/colors/order")
async def reorder_colors(body: ColorOrder) -> list[dict[str, Any]]:
    async with _db() as conn:
        await marks_store.reorder_colors(conn, body.order)
        return await marks_store.colors(conn)


@router.delete("/colors/{color}")
async def delete_color(color: str) -> list[dict[str, Any]]:
    async with _db() as conn:
        await marks_store.delete_color(conn, color)
        return await marks_store.colors(conn)


@router.get("")
async def list_marks(paper_content_id: int) -> list[dict[str, Any]]:
    async with _db() as conn:
        return await marks_store.list_marks(conn, paper_content_id)


def _with_prior(out: dict[str, Any], before: dict[str, Any], *, revived: bool) -> dict[str, Any]:
    """The answer to a move of a mark's words, with what it was just
    before (``prior``: its pieces, status and deletion time, as the server
    had them), which its undo puts back; a revived one also names the block
    id it had while deleted (``revived_from``), where its undo deletes it
    again at ``prior.deleted_at``."""
    out["prior"] = {"pieces": before["pieces"], "status": before["status"],
                    "deleted_at": before["deleted_at"]}
    if revived:
        out["revived_from"] = before["block_id"]
    return out


@router.get("/{mark_id}")
async def get_mark(mark_id: str) -> dict[str, Any]:
    """One mark as stored, a deleted one too: a quote block whose mark was
    deleted looks for its words in the paper as the mark has them now (its
    paragraph key moves with the paper; the block's copy does not)."""
    async with _db() as conn:
        return _out(await marks_store.get_mark(conn, mark_id))


@router.patch("/{mark_id}", response_model=Restyled)
async def restyle_mark(mark_id: str, body: Restyle) -> Restyled:
    async with _db() as conn:
        mark, redrawn = await marks_store.restyle_mark(
            conn, mark_id, body.model_dump(exclude_unset=True))
        return Restyled(mark=_out(mark), redrawn=redrawn)


@router.put("/{mark_id}/translation-words")
async def move_translation_words(mark_id: str, body: TranslationWords) -> dict[str, Any]:
    """Moves a mark whose translated words are gone onto words of the new
    translation (``now``), or back (null). The quote it keeps is the one
    the user marked."""
    async with _db() as conn:
        before = await marks_store.get_mark(conn, mark_id)
        out = _out(await retarget_mark(conn, mark_id, body.now, undo=body.undo,
                                       revive_on=body.revive_on,
                                       delete_onto=body.delete_onto,
                                       deleted_at=body.deleted_at))
        return _with_prior(out, before, revived=body.revive_on is not None)


@router.put("/{mark_id}/words")
async def put_paper_words(mark_id: str, body: PaperWords) -> dict[str, Any]:
    """Puts a mark made on the paper's own words on other words of it (its
    quote block's reference was lost): ``revive_on`` brings a deleted mark
    back on that block in the same step, ``delete_onto`` is its undo."""
    async with _db() as conn:
        before = await marks_store.get_mark(conn, mark_id)
        out = _out(await reanchor_mark(conn, mark_id, body.pieces, marked=body.marked,
                                       revive_on=body.revive_on, delete_onto=body.delete_onto,
                                       deleted_at=body.deleted_at))
        return _with_prior(out, before, revived=body.revive_on is not None)


@router.delete("/{mark_id}", response_model=ApplyResult)
async def delete_mark(mark_id: str, remove_cite: bool = False,
                      drop_block: str | None = None) -> ApplyResult:
    """``remove_cite`` (Undo of a short mark's creation) also takes its
    inline citation out; ``drop_block`` the paragraph made for it."""
    async with _db() as conn:
        return await marks_store.delete_mark(
            conn, mark_id, remove_cite=remove_cite, drop_block=drop_block)


@router.post("/{mark_id}/restore", response_model=ApplyResult)
async def restore_mark(mark_id: str, body: RestoreIn | None = None,
                       ) -> ApplyResult:
    """``cite_at`` (Redo of a short mark's creation) puts its inline
    citation back there."""
    async with _db() as conn:
        return await marks_store.restore_mark(
            conn, mark_id, body.cite_at if body else None)


@router.delete("/{mark_id}/pieces/{index}")
async def erase_piece(mark_id: str, index: int) -> dict[str, Any]:
    async with _db() as conn:
        return _out(await marks_store.erase_piece(conn, mark_id, index))


@router.post("/{mark_id}/pieces/{index}/restore")
async def restore_piece(mark_id: str, index: int) -> dict[str, Any]:
    async with _db() as conn:
        return _out(await marks_store.restore_piece(conn, mark_id, index))


@router.post("/{mark_id}/split")
async def split_mark(mark_id: str) -> dict[str, Any]:
    """The new mark, with ``original``: the mark it came from as it now is
    (its moved piece flagged ``removed``)."""
    async with _db() as conn:
        new = await marks_store.split_last_piece(conn, mark_id)
        return {**_out(new),
                "original": _out(await marks_store.get_mark(conn, mark_id))}
