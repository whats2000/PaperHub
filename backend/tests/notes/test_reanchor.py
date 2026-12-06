"""A mark on the paper's own words whose quote block lost its reference
(board item ref-lost): put back on words the user confirmed, as the same
mark; the block keeps the words it marked."""
import pytest

from paperhub.notes.marks import MarkConflict, MarkInputError, create_mark, delete_mark, list_marks
from paperhub.notes.ops import BlockIn, Op, apply_ops
from paperhub.notes.store import get_note, list_blocks
from paperhub.notes.translated import reanchor_mark
from tests.notes.test_marks import _in, _paper, _piece


async def _deleted_with_a_live_block(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    [b] = [b for b in await list_blocks(conn, saved.note_id) if b.id == m["block_id"]]
    await delete_mark(conn, m["id"])
    note = await get_note(conn, saved.note_id)
    res = await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                          ops=[Op(op="insert", after=None, block=BlockIn(type="paperQuote", props=b.props))])
    return m, saved.note_id, res.applied[0]


async def test_a_deleted_mark_comes_back_on_other_words_and_its_block_shows_them(conn):
    m, note_id, live = await _deleted_with_a_live_block(conn)
    new = [_piece("hello there", 40)]
    out = await reanchor_mark(conn, m["id"], new, marked="hello world", revive_on=live)
    assert (out["id"], out["deleted_at"], out["block_id"], out["status"]) == (m["id"], None, live, "ok")
    assert out["pieces"][0]["quote"] == "hello there"
    assert out["pieces"][0]["via"] == "lost" and out["pieces"][0]["marked"] == "hello world"
    [b] = [b for b in await list_blocks(conn, note_id) if b.id == live]
    # Only the words it is on now (board item tr-replace).
    assert b.props["quote"] == "hello there"
    # Undo: its old words, deleted again on its old block id; no block touched.
    blocks = [x.id for x in await list_blocks(conn, note_id)]
    back = await reanchor_mark(conn, m["id"], m["pieces"], delete_onto=m["block_id"])
    assert back["deleted_at"] is not None and back["block_id"] == m["block_id"]
    assert back["pieces"][0]["quote"] == "hello world" and "via" not in back["pieces"][0]
    assert [x.id for x in await list_blocks(conn, note_id)] == blocks
    assert await list_marks(conn, 1) == []


async def test_refused_shapes(conn):
    m, _, live = await _deleted_with_a_live_block(conn)
    with pytest.raises(MarkInputError):
        await reanchor_mark(conn, m["id"], [])
    # A block that does not show it (changed or gone meanwhile): stale state.
    with pytest.raises(MarkConflict):
        await reanchor_mark(conn, m["id"], [_piece("x")], revive_on="b_nope")
    with pytest.raises(MarkConflict):
        await reanchor_mark(conn, m["id"], [_piece("x")])
    await reanchor_mark(conn, m["id"], [_piece("x")], revive_on=live)
    with pytest.raises(MarkConflict):
        await reanchor_mark(conn, m["id"], [_piece("x")], revive_on=live)


async def test_a_live_mark_whose_anchor_is_gone_is_ok_again(conn):
    await _paper(conn)
    m, _ = await create_mark(conn, _in([{**_piece("hello"), "lost": True}]))
    await conn.execute("UPDATE note_marks SET status = 'lost' WHERE id = ?", (m["id"],))
    await conn.commit()
    out = await reanchor_mark(conn, m["id"], [_piece("hello", 9)], marked="hello")
    assert out["status"] == "ok"
    back = await reanchor_mark(conn, m["id"], [{**_piece("hello"), "lost": True}])
    assert back["status"] == "lost"


async def test_a_translation_mark_is_refused(conn):
    await _paper(conn)
    m, _ = await create_mark(conn, _in([{**_piece("貓"), "lang": "繁體中文", "source_ref": "h:0", "orig": "cat"}],
                                       lang="繁體中文", source_ref="h:0"))
    with pytest.raises(MarkInputError):
        await reanchor_mark(conn, m["id"], [_piece("cat")])


async def test_a_block_of_another_note_cannot_bring_it_back(conn):
    from paperhub.notes.store import get_or_create_note

    m, _, _ = await _deleted_with_a_live_block(conn)
    other = await get_or_create_note(conn, target_kind="paper", target_id="2", title="Other")
    blk = await apply_ops(conn, other.id, base_revision=other.revision, actor="user",
                          ops=[Op(op="insert", after=None, block=BlockIn(
                              type="paperQuote", props={"markId": m["id"], "quote": "hello world"}))])
    with pytest.raises(MarkConflict):
        await reanchor_mark(conn, m["id"], [_piece("x")], revive_on=blk.applied[0])


async def test_words_of_the_wrong_view_are_refused(conn):
    m, _, live = await _deleted_with_a_live_block(conn)
    with pytest.raises(MarkInputError):
        await reanchor_mark(conn, m["id"], [{"quote": "x", "page": 0}], revive_on=live)
    with pytest.raises(MarkInputError):
        await reanchor_mark(conn, m["id"], [{"quote": "x"}], revive_on=live)


async def test_another_owners_mark_is_not_found(conn):
    m, _, live = await _deleted_with_a_live_block(conn)
    await conn.execute("UPDATE note_marks SET owner_id = 2 WHERE id = ?", (m["id"],))
    await conn.commit()
    with pytest.raises(LookupError):
        await reanchor_mark(conn, m["id"], [_piece("x")], revive_on=live)
