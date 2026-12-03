"""The undo of a put-back never deletes a mark a live block still shows."""
import pytest

from paperhub.notes.marks import MarkConflict, create_mark, delete_mark, list_marks
from paperhub.notes.ops import BlockIn, Op, apply_ops
from paperhub.notes.store import get_note, list_blocks
from paperhub.notes.translated import reanchor_mark
from tests.notes.test_marks import _in, _paper, _piece


async def _apply(conn, nid, ops):
    note = await get_note(conn, nid)
    return await apply_ops(conn, nid, base_revision=note.revision, actor="user", ops=ops)


async def test_undo_of_put_back_deletes_mark_two_live_blocks_show(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    # The mark deleted (the reader's Delete: a paste of its block later
    # stays a lost reference; a cut's mark would come back with the paste).
    await delete_mark(conn, m["id"])
    assert await list_marks(conn, 1) == []
    b = (await _apply(conn, nid, [Op(op="insert", after=None,
          block=BlockIn(type="paperQuote", props=a.props))])).applied[0]   # paste: a lost block
    out = await reanchor_mark(conn, m["id"], [_piece("hello there", 40)], marked="hello world", revive_on=b)
    assert out["deleted_at"] is None and out["block_id"] == b
    # The editor's Ctrl+Z of the cut puts block a back (as the editor's undo does).
    await _apply(conn, nid, [Op(op="insert", block_id=a.id, after=None,
                                block=BlockIn(type="paperQuote", props=a.props))])
    live = {x.id for x in await list_blocks(conn, nid)}
    assert {a.id, b} <= live
    # Toast 復原 of the put-back: refused (the client looks again).
    with pytest.raises(MarkConflict):
        await reanchor_mark(conn, m["id"], m["pieces"], delete_onto=a.id)
    live = {x.id for x in await list_blocks(conn, nid)}
    assert {a.id, b} <= live
    assert [x["id"] for x in await list_marks(conn, 1)] == [m["id"]], "undo deleted a mark two live blocks show"


async def test_undo_of_put_back_is_refused_while_an_inline_citation_shows_it(conn):
    from paperhub.notes.inline_cite import cite_run

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    await delete_mark(conn, m["id"])
    b = (await _apply(conn, nid, [Op(op="insert", after=None,
          block=BlockIn(type="paperQuote", props=a.props))])).applied[0]
    await reanchor_mark(conn, m["id"], [_piece("hello there", 40)], marked="hello world", revive_on=b)
    await _apply(conn, nid, [Op(op="insert", after=b, block=BlockIn(
        type="paragraph", content=[{"type": "text", "text": "see "}, cite_run(m["id"], 1)]))])
    with pytest.raises(MarkConflict):
        await reanchor_mark(conn, m["id"], m["pieces"], delete_onto=a.id)


async def test_undo_of_put_back_deletes_it_again_when_nothing_else_shows_it(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    await delete_mark(conn, m["id"])
    b = (await _apply(conn, nid, [Op(op="insert", after=None,
          block=BlockIn(type="paperQuote", props=a.props))])).applied[0]
    await reanchor_mark(conn, m["id"], [_piece("hello there", 40)], marked="hello world", revive_on=b)
    back = await reanchor_mark(conn, m["id"], m["pieces"], delete_onto=a.id)
    assert back["deleted_at"] is not None and back["block_id"] == a.id


async def test_undo_of_a_revive_puts_back_the_time_it_was_deleted(conn):
    """The paste-after-cut rule matches a mark to its block's delete by
    timestamp: the undo must leave the original time, not the undo's."""
    from paperhub.notes.marks import get_mark

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    await delete_mark(conn, m["id"])
    was = (await get_mark(conn, m["id"]))["deleted_at"]
    assert was is not None
    b = (await _apply(conn, nid, [Op(op="insert", after=None,
          block=BlockIn(type="paperQuote", props=a.props))])).applied[0]
    await reanchor_mark(conn, m["id"], [_piece("hello there", 40)], marked="hello world", revive_on=b)
    back = await reanchor_mark(conn, m["id"], m["pieces"], delete_onto=a.id, deleted_at=was)
    assert back["deleted_at"] == was and back["block_id"] == a.id


async def test_an_undo_with_a_time_that_is_not_one_is_refused(conn):
    from paperhub.notes.marks import MarkInputError

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    [a] = await list_blocks(conn, saved.note_id)
    await delete_mark(conn, m["id"])
    b = (await _apply(conn, saved.note_id, [Op(op="insert", after=None,
          block=BlockIn(type="paperQuote", props=a.props))])).applied[0]
    await reanchor_mark(conn, m["id"], [_piece("hello there", 40)], marked="hello world", revive_on=b)
    with pytest.raises(MarkInputError):
        await reanchor_mark(conn, m["id"], m["pieces"], delete_onto=a.id, deleted_at="yesterday")
