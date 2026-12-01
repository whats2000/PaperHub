"""Changing a mark's style and colour after it was made (board item
mark-restyle): the mark's row and every block showing it change in one
transaction, through the notes' normal revision path."""
import json

import pytest

from paperhub.notes import marks as marks_mod
from paperhub.notes.marks import (
    CiteAt,
    MarkConflict,
    MarkInputError,
    create_mark,
    delete_mark,
    get_mark,
    restore_mark,
    restyle_mark,
)
from paperhub.notes.ops import BlockIn, Op, apply_ops, undo_change_set
from paperhub.notes.store import get_note, get_or_create_note, list_blocks
from tests.notes.test_marks_cross_note import LONG, _b_with_text, _in, _papers, _piece


async def _look(conn, mark_id):
    m = await get_mark(conn, mark_id)
    return m["style"], m["color"]


async def _props(conn, note_id, block_id):
    return next(b for b in await list_blocks(conn, note_id)
                if b.id == block_id).props


async def test_row_and_block_change_together_in_one_revision(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    old = await _props(conn, saved.note_id, m["block_id"])
    before = (await get_note(conn, saved.note_id)).revision
    out, redrawn = await restyle_mark(
        conn, m["id"], {"style": "wavy", "color": "blue"})
    assert (out["style"], out["color"]) == ("wavy", "blue")
    assert await _look(conn, m["id"]) == ("wavy", "blue")
    # Nothing else of the block moved.
    assert await _props(conn, saved.note_id, m["block_id"]) == {
        **old, "style": "wavy", "color": "blue"}
    rev = (await get_note(conn, saved.note_id)).revision
    assert rev == before + 1
    assert redrawn == [{"note_id": saved.note_id, "revision": rev,
                        "blocks": [m["block_id"]]}]


async def test_only_what_is_named_changes_and_none_is_a_colour(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)], style="underline"))
    await restyle_mark(conn, m["id"], {"color": None})
    assert await _look(conn, m["id"]) == ("underline", None)
    assert (await _props(conn, saved.note_id, m["block_id"])).get("color") is None
    await restyle_mark(conn, m["id"], {"style": "bar"})
    assert await _look(conn, m["id"]) == ("bar", None)
    await restyle_mark(conn, m["id"], {"style": "highlight", "color": "pink"})
    assert await _look(conn, m["id"]) == ("highlight", "pink")
    assert (await _props(conn, saved.note_id, m["block_id"]))["color"] == "pink"


@pytest.mark.parametrize(("patch", "why"), [
    ({"color": None}, "a highlight needs a colour"),
    ({"color": "teal"}, "unknown colour 'teal'"),
    ({"style": "zigzag"}, "unknown mark style 'zigzag'"),
    ({"style": None}, "unknown mark style None"),
])
async def test_an_impossible_look_is_refused_and_nothing_changes(conn, patch, why):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    rev = (await get_note(conn, saved.note_id)).revision
    with pytest.raises(MarkInputError, match=why):
        await restyle_mark(conn, m["id"], patch)
    assert await _look(conn, m["id"]) == ("highlight", "green")
    assert (await get_note(conn, saved.note_id)).revision == rev


@pytest.mark.parametrize("kind", ["figure", "equation", "region"])
async def test_an_object_mark_takes_a_colour_but_no_style(conn, kind):
    await _papers(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)], kind=kind, style=None))
    await restyle_mark(conn, m["id"], {"color": "purple"})
    assert await _look(conn, m["id"]) == (None, "purple")
    await restyle_mark(conn, m["id"], {"color": None, "style": None})
    assert await _look(conn, m["id"]) == (None, None)
    with pytest.raises(MarkInputError, match="has no style"):
        await restyle_mark(conn, m["id"], {"style": "wavy"})


async def test_the_look_it_already_has_writes_nothing(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    rev = (await get_note(conn, saved.note_id)).revision
    out, redrawn = await restyle_mark(
        conn, m["id"], {"style": "highlight", "color": "green"})
    assert out["color"] == "green" and redrawn == []
    assert (await get_note(conn, saved.note_id)).revision == rev


async def test_a_deleted_mark_conflicts_and_an_unknown_one_is_not_found(conn):
    await _papers(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)]))
    await delete_mark(conn, m["id"])
    with pytest.raises(MarkConflict):
        await restyle_mark(conn, m["id"], {"color": "blue"})
    await restore_mark(conn, m["id"])
    assert await _look(conn, m["id"]) == ("highlight", "green")
    with pytest.raises(LookupError):
        await restyle_mark(conn, "mk_nope", {"color": "blue"})


async def test_a_mark_filed_in_another_papers_note(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)], note_paper_id=2,
                                       hint_block_id="b1"))
    out, redrawn = await restyle_mark(conn, m["id"], {"color": "blue"})
    props = await _props(conn, b_note, m["block_id"])
    assert props["color"] == "blue" and props["paperId"] == 1
    assert [r["note_id"] for r in redrawn] == [b_note]
    # What Turn into reference block would insert still names its paper.
    assert out["cross"] is True


async def test_a_mark_on_a_translation_keeps_its_words_and_status(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in(
        [_piece(LONG)], lang="zh-TW", source_ref="h:4"))
    await conn.execute(
        "UPDATE note_marks SET status = 'translation_changed' WHERE id = ?",
        (m["id"],))
    await conn.commit()
    before = await get_mark(conn, m["id"])
    await restyle_mark(conn, m["id"], {"style": "bar", "color": None})
    after = await get_mark(conn, m["id"])
    assert after == {**before, "style": "bar", "color": None}
    props = await _props(conn, saved.note_id, m["block_id"])
    assert props["lang"] == "zh-TW" and props["sourceRef"] == "h:4"


async def test_an_inline_citation_mark_has_no_block_to_change(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, _ = await create_mark(conn, _in(
        [_piece("short")], note_paper_id=2,
        cite_at=CiteAt(block_id="b1", offset=0)))
    before = [b.model_dump() for b in await list_blocks(conn, b_note)]
    rev = (await get_note(conn, b_note)).revision
    out, redrawn = await restyle_mark(
        conn, m["id"], {"style": "wavy", "color": None})
    assert (out["style"], out["color"]) == ("wavy", None) and redrawn == []
    assert [b.model_dump() for b in await list_blocks(conn, b_note)] == before
    assert (await get_note(conn, b_note)).revision == rev


async def _copy(conn, m, target_id="5", block_id="copy1"):
    """A copy of the mark's block in a chat's note."""
    n = await get_or_create_note(conn, target_kind="session",
                                 target_id=target_id, title="")
    await apply_ops(
        conn, n.id, base_revision=n.revision, actor="user",
        ops=[Op(op="insert", block_id=block_id, block=BlockIn(
            type="paperQuote", props={
                "markId": m["id"], "kind": "text", "style": "highlight",
                "color": "green", "quote": LONG}))])
    return n.id


async def test_every_copy_follows_and_is_named(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    chat = await _copy(conn, m)
    _, redrawn = await restyle_mark(conn, m["id"], {"color": "blue"})
    assert (await _props(conn, chat, "copy1"))["color"] == "blue"
    assert {r["note_id"]: r["blocks"] for r in redrawn} == {
        saved.note_id: [m["block_id"]], chat: ["copy1"]}
    for r in redrawn:
        assert r["revision"] == (await get_note(conn, r["note_id"])).revision


async def test_copies_follow_when_its_own_block_is_not_in_its_note(conn):
    await _papers(conn)
    await _b_with_text(conn)
    m, _ = await create_mark(conn, _in(
        [_piece("short")], note_paper_id=2,
        cite_at=CiteAt(block_id="b1", offset=0)))
    chat = await _copy(conn, m)
    _, redrawn = await restyle_mark(
        conn, m["id"], {"style": "wavy", "color": "blue"})
    props = await _props(conn, chat, "copy1")
    assert (props["style"], props["color"]) == ("wavy", "blue")
    assert await _look(conn, m["id"]) == ("wavy", "blue")
    assert [(r["note_id"], r["blocks"]) for r in redrawn] == [(chat, ["copy1"])]


async def test_a_block_one_behind_its_mark_still_restyles_the_mark(conn):
    """The block already shows the asked colour (the row moved without
    it): the row is what the paper draws, so it changes too."""
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    await conn.execute("UPDATE note_marks SET color = 'pink' WHERE id = ?",
                       (m["id"],))
    await conn.commit()
    await restyle_mark(conn, m["id"], {"color": "green"})
    assert await _look(conn, m["id"]) == ("highlight", "green")
    assert (await _props(conn, saved.note_id, m["block_id"]))["color"] == "green"


async def test_a_failure_after_the_block_write_rolls_everything_back(conn, monkeypatch):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    rev = (await get_note(conn, saved.note_id)).revision
    real = marks_mod._apply

    async def after_write(*a, **kw):
        await real(*a, **kw)
        raise RuntimeError("disk full")
    monkeypatch.setattr(marks_mod, "_apply", after_write)
    with pytest.raises(RuntimeError, match="disk full"):
        await restyle_mark(conn, m["id"], {"color": "blue"})
    assert await _look(conn, m["id"]) == ("highlight", "green")
    assert (await _props(conn, saved.note_id, m["block_id"]))["color"] == "green"
    assert (await get_note(conn, saved.note_id)).revision == rev


async def test_the_change_is_the_users_in_history_and_undoable(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    await restyle_mark(conn, m["id"], {"color": "blue"})
    async with conn.execute(
        "SELECT before_json, after_json, actor FROM note_block_history "
        "WHERE block_id = ? ORDER BY id DESC LIMIT 1", (m["block_id"],),
    ) as cur:
        before, after, actor = await cur.fetchone()
    assert json.loads(before)["props"]["color"] == "green"
    assert json.loads(after)["props"]["color"] == "blue"
    assert actor == "user"
    async with conn.execute(
        "SELECT id FROM note_change_sets WHERE note_id = ? "
        "ORDER BY result_revision DESC LIMIT 1", (saved.note_id,),
    ) as cur:
        (cs,) = await cur.fetchone()
    await undo_change_set(conn, cs)
    assert await _look(conn, m["id"]) == ("highlight", "green")


async def test_a_pasted_copy_is_drawn_from_its_mark(conn):
    """The editor's copy of a block can hold the look from before a
    restyle: a new block showing the mark takes the mark's look."""
    await _papers(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)]))
    await restyle_mark(conn, m["id"], {"style": "bar", "color": "purple"})
    chat = await _copy(conn, m)
    props = await _props(conn, chat, "copy1")
    assert (props["style"], props["color"]) == ("bar", "purple")
