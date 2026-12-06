"""A mark another live block of the note still shows outlives a block
delete however it comes: an Undo or Apply again of a change set too."""
from paperhub.notes.marks import create_mark, list_marks
from paperhub.notes.ops import BlockIn, Op, apply_ops, reapply_change_set, undo_change_set
from paperhub.notes.store import get_note, list_blocks
from tests.notes.test_marks import _in, _paper, _piece


async def _ins_copy(conn, note_id, after, props):
    note = await get_note(conn, note_id)
    res = await apply_ops(conn, note_id, base_revision=note.revision, actor="user",
                          ops=[Op(op="insert", after=after, block=BlockIn(type="paperQuote", props=props))])
    return res


async def _del(conn, note_id, bid):
    note = await get_note(conn, note_id)
    return await apply_ops(conn, note_id, base_revision=note.revision, actor="user",
                           ops=[Op(op="delete", block_id=bid)])


async def test_undo_change_set_drops_mark_a_live_copy_uses(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    c1 = await _ins_copy(conn, nid, a.id, a.props)
    b = c1.applied[0]
    await _del(conn, nid, a.id)  # mark moves to b
    [x] = await list_marks(conn, 1)
    assert x["block_id"] == b
    c3 = await _ins_copy(conn, nid, b, a.props)
    c = c3.applied[0]
    await undo_change_set(conn, c1.change_set_id)  # b deleted; c still live, shows mark
    live = [bl.id for bl in await list_blocks(conn, nid)]
    assert c in live and b not in live
    assert [y["id"] for y in await list_marks(conn, 1)] == [m["id"]], "mark lost though block c shows it"


async def test_reapply_delete_drops_mark_a_live_copy_uses(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    d = await _del(conn, nid, a.id)
    await undo_change_set(conn, d.change_set_id)
    c = (await _ins_copy(conn, nid, a.id, a.props)).applied[0]
    await reapply_change_set(conn, d.change_set_id)
    live = [bl.id for bl in await list_blocks(conn, nid)]
    assert c in live and a.id not in live
    assert [y["id"] for y in await list_marks(conn, 1)] == [m["id"]], "mark lost though block c shows it"


async def test_a_cut_then_a_later_paste_brings_the_mark_back_on_the_paste(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    nid = saved.note_id
    [a] = await list_blocks(conn, nid)
    await _del(conn, nid, a.id)  # cut
    assert await list_marks(conn, 1) == []
    b = (await _ins_copy(conn, nid, None, a.props)).applied[0]  # paste, later
    [x] = await list_marks(conn, 1)
    assert (x["id"], x["block_id"]) == (m["id"], b)


async def test_a_paste_into_another_note_does_not_bring_it_back(conn):
    from paperhub.notes.store import get_or_create_note

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    [a] = await list_blocks(conn, saved.note_id)
    await _del(conn, saved.note_id, a.id)
    other = await get_or_create_note(conn, target_kind="paper", target_id="2", title="Other")
    await _ins_copy(conn, other.id, None, a.props)
    assert await list_marks(conn, 1) == []
