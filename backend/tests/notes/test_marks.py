import json

import aiosqlite
import pytest

import paperhub.notes.marks as marks_mod
from paperhub.notes.marks import (
    MarkIn,
    colors,
    create_mark,
    delete_mark,
    erase_piece,
    list_marks,
    restore_mark,
    restore_piece,
    set_color,
    split_last_piece,
)
from paperhub.notes.ops import BlockIn, Op, apply_ops
from paperhub.notes.papers import paper_note
from paperhub.notes.store import get_note, list_blocks


def _piece(q, start=0):
    return {"quote": q, "chunk_start": start, "chunk_end": start + len(q),
            "prefix": "", "suffix": ""}


async def _paper(conn):
    await conn.execute(
        "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
        "sections_json, source_path, source_dir_path, html_path) "
        "VALUES (1, 'arxiv:1', 'arxiv', '1', 'A Paper', ?, 's', 'd', 'h')",
        (json.dumps([{"name": "Intro"}, {"name": "Method"}]),))
    await conn.commit()


def _in(pieces, **kw):
    base = dict(paper_content_id=1, kind="text", style="highlight", color="green",
                view="html", pieces=pieces, section_key="Method")
    return MarkIn(**{**base, **kw})


async def test_create_mark_builds_quote_block(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello world")]))
    assert saved.paper_title == "A Paper" and saved.section == "Method"
    assert (saved.part_index, saved.part_count) == (0, 1)
    blocks = await list_blocks(conn, saved.note_id)
    assert [b.type for b in blocks] == ["paperQuote"]  # no heading
    b = blocks[0]
    assert b.id == m["block_id"] and b.text == "hello world"
    assert b.props["markId"] == m["id"] and b.props["color"] == "green"
    assert b.props["source"] == {"section": "Method"}
    [lm] = await list_marks(conn, 1)
    assert lm["block_id"] == b.id and lm["note_id"] == saved.note_id
    assert lm["part_label"] == "Method"


async def test_join_appends_piece(conn):
    await _paper(conn)
    m, _ = await create_mark(conn, _in([_piece("one")]))
    m2, _ = await create_mark(conn, _in([_piece("two", 9)], join_to=m["id"]))
    assert m2["id"] == m["id"] and len(m2["pieces"]) == 2
    note = await paper_note(conn, 1)
    b = [x for x in await list_blocks(conn, note.id)
         if x.id == m["block_id"]][0]
    assert b.text == "one … two" and len(b.props["pieces"]) == 2
    assert len(await list_marks(conn, 1)) == 1


async def test_split_last_piece(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("one"), _piece("two", 9)]))
    new = await split_last_piece(conn, m["id"])
    assert [p["quote"] for p in new["pieces"]] == ["two"]
    blocks = await list_blocks(conn, saved.note_id)
    assert [b.id for b in blocks] == [m["block_id"], new["block_id"]]
    assert [b.text for b in blocks] == ["one", "two"]
    assert len(await list_marks(conn, 1)) == 2


async def test_delete_and_restore_mark_keeps_user_text(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("quoted")]))
    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="insert", block_id="mine", after=m["block_id"],
                            block=BlockIn(type="paragraph", content=[
                                {"type": "text", "text": "my thought"}]))])
    await delete_mark(conn, m["id"])
    assert await list_marks(conn, 1) == []
    texts = [b.text for b in await list_blocks(conn, note.id)]
    assert texts == ["my thought"]  # no heading was added
    await restore_mark(conn, m["id"])
    texts = [b.text for b in await list_blocks(conn, note.id)]
    assert texts == ["quoted", "my thought"]
    assert len(await list_marks(conn, 1)) == 1


async def test_erase_piece_keeps_rest(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("one"), _piece("two", 9)]))
    out = await erase_piece(conn, m["id"], 0)
    assert out["pieces"][0]["erased"] is True
    blocks = await list_blocks(conn, saved.note_id)
    assert blocks[0].text == "two"
    back = await restore_piece(conn, m["id"], 0)
    assert "erased" not in back["pieces"][0]
    assert (await list_blocks(conn, saved.note_id))[0].text == "one\ntwo"  # one save: a paragraph break
    # erasing every piece removes the mark; restoring one brings it back
    await erase_piece(conn, m["id"], 0)
    await erase_piece(conn, m["id"], 1)
    assert await list_marks(conn, 1) == []
    await restore_piece(conn, m["id"], 1)
    assert (await list_marks(conn, 1))[0]["id"] == m["id"]
    assert (await list_blocks(conn, saved.note_id))[0].text == "two"


async def test_colors_seeded_and_renamed(conn):
    cs = await colors(conn)
    assert [(c["color"], c["name"]) for c in cs] == [
        ("green", "Key result"), ("blue", "Method"), ("pink", "Question"),
        ("purple", "Disagree")]
    assert all(c["visible"] for c in cs)
    await set_color(conn, "blue", name="Approach", visible=False)
    blue = [c for c in await colors(conn) if c["color"] == "blue"][0]
    assert (blue["name"], blue["visible"]) == ("Approach", False)


async def _note_rev(conn, note_id):
    return (await get_note(conn, note_id)).revision


async def test_delete_of_a_mark_already_gone_is_a_quiet_success(conn):
    """The block's delete in the editor took the mark; the reader's Delete
    on the same mark (sent before it heard) succeeds and writes nothing."""
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("x")]))
    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="delete", block_id=m["block_id"])])
    async with conn.execute("SELECT deleted_at FROM note_marks WHERE id = ?",
                            (m["id"],)) as cur:
        gone_at = (await cur.fetchone())[0]
    assert gone_at is not None
    before = await get_note(conn, note.id)
    async with conn.execute("SELECT COUNT(*) FROM note_change_sets") as cur:
        sets = (await cur.fetchone())[0]
    res = await delete_mark(conn, m["id"])
    assert res.applied == [m["block_id"]] and res.rejected == []
    assert res.change_set_id is None and res.revision == before.revision
    async with conn.execute("SELECT deleted_at FROM note_marks WHERE id = ?",
                            (m["id"],)) as cur:
        assert (await cur.fetchone())[0] == gone_at
    async with conn.execute("SELECT COUNT(*) FROM note_change_sets") as cur:
        assert (await cur.fetchone())[0] == sets
    assert (await get_note(conn, note.id)).revision == before.revision


async def test_restore_of_a_live_mark_is_a_quiet_success(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("x")]))
    before = await get_note(conn, saved.note_id)
    res = await restore_mark(conn, m["id"])
    assert res.applied == [m["block_id"]] and res.change_set_id is None
    assert (await get_note(conn, saved.note_id)).revision == before.revision
    assert [x["id"] for x in await list_marks(conn, 1)] == [m["id"]]


async def test_editor_undo_reinserting_a_deleted_mark_block_revives_the_mark(conn):
    """Backspace on a mark block, then Ctrl+Z in the editor: the editor
    re-sends the block as an insert under its own id; the server brings
    back both the block and its mark."""
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    note = await get_note(conn, saved.note_id)
    [blk] = await list_blocks(conn, note.id)
    res = await apply_ops(conn, note.id, base_revision=note.revision,
                          actor="user",
                          ops=[Op(op="delete", block_id=blk.id)])
    assert await list_marks(conn, 1) == []
    res = await apply_ops(
        conn, note.id, base_revision=res.revision, actor="user",
        ops=[Op(op="insert", block_id=blk.id, after=None,
                block=BlockIn(type=blk.type, props=blk.props,
                              content=blk.content))])
    assert res.applied == [blk.id] and not res.renamed
    [back] = await list_marks(conn, 1)
    assert back["id"] == m["id"] and back["block_id"] == blk.id
    assert [b.id for b in await list_blocks(conn, note.id)] == [blk.id]


async def test_failed_mark_insert_leaves_no_orphan_block(conn, monkeypatch):
    await _paper(conn)
    note = await paper_note(conn, 1)
    before = await _note_rev(conn, note.id)
    monkeypatch.setattr(marks_mod, "_INSERT", "INSERT INTO nope VALUES (?)")
    with pytest.raises(aiosqlite.OperationalError):
        await create_mark(conn, _in([_piece("x")]))
    assert await list_blocks(conn, note.id) == []
    assert await _note_rev(conn, note.id) == before


async def test_invalid_kind_or_view_writes_nothing(conn):
    await _paper(conn)
    for kw in ({"kind": "bogus"}, {"view": "epub"}):
        with pytest.raises(ValueError):
            await create_mark(conn, _in([_piece("x")], **kw))
    note = await paper_note(conn, 1)
    assert await list_blocks(conn, note.id) == []


async def test_join_must_match_paper_colour_kind_and_be_live(conn):
    await _paper(conn)
    m, _ = await create_mark(conn, _in([_piece("one")]))
    with pytest.raises(ValueError):
        await create_mark(conn, _in([_piece("t")], join_to=m["id"],
                                    color="blue"))
    with pytest.raises(ValueError):
        await create_mark(conn, _in([_piece("t")], join_to=m["id"],
                                    kind="quote"))
    with pytest.raises(ValueError):
        await create_mark(conn, _in([_piece("t")], join_to=m["id"],
                                    paper_content_id=2))
    await delete_mark(conn, m["id"])
    with pytest.raises(ValueError):
        await create_mark(conn, _in([_piece("t")], join_to=m["id"]))


async def test_restore_piece_does_not_revive_user_deleted_mark(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("one"), _piece("two", 9)]))
    await erase_piece(conn, m["id"], 0)
    await delete_mark(conn, m["id"])  # the user deleted it on purpose
    await restore_piece(conn, m["id"], 0)
    assert await list_marks(conn, 1) == []
    await restore_mark(conn, m["id"])  # block props are synced on restore
    blocks = await list_blocks(conn, saved.note_id)
    assert blocks[0].text == "one\ntwo"  # one save: a paragraph break


async def _sets(conn):
    async with conn.execute("SELECT COUNT(*) FROM note_change_sets") as cur:
        return (await cur.fetchone())[0]


async def test_erasing_an_erased_piece_writes_nothing(conn):
    """A second erase of the same piece (a stale view) changes nothing."""
    await _paper(conn)
    m, _ = await create_mark(conn, _in([_piece("a"), _piece("b", 5)]))
    first = await erase_piece(conn, m["id"], 0)
    sets = await _sets(conn)
    again = await erase_piece(conn, m["id"], 0)
    assert again["pieces"] == first["pieces"]
    assert await _sets(conn) == sets


async def test_erase_or_split_of_a_mark_deleted_elsewhere_is_a_conflict(conn):
    """The mark is gone (its block deleted in the note): a stale erase or
    split is a conflict (409: resync), not invalid input."""
    from paperhub.notes.marks import MarkConflict

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("a"), _piece("b", 5)]))
    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="delete", block_id=m["block_id"])])
    with pytest.raises(MarkConflict):
        await erase_piece(conn, m["id"], 0)
    with pytest.raises(MarkConflict):
        await split_last_piece(conn, m["id"])


async def test_split_of_a_one_piece_mark_is_a_conflict(conn):
    """Split is offered for two live pieces; one left (erased in another
    view) is the mark's state, not bad input."""
    from paperhub.notes.marks import MarkConflict

    await _paper(conn)
    m, _ = await create_mark(conn, _in([_piece("a")]))
    with pytest.raises(MarkConflict):
        await split_last_piece(conn, m["id"])


async def test_split_keeps_piece_indexes_stable(conn):
    await _paper(conn)
    m, _ = await create_mark(conn, _in(
        [_piece("a"), _piece("b", 5), _piece("c", 9)]))
    await erase_piece(conn, m["id"], 0)
    new = await split_last_piece(conn, m["id"])
    assert [p["quote"] for p in new["pieces"]] == ["c"]
    [orig] = [x for x in await list_marks(conn, 1) if x["id"] == m["id"]]
    assert [p["quote"] for p in orig["pieces"]] == ["a", "b", "c"]
    assert orig["pieces"][0].get("erased") and orig["pieces"][2].get("removed")
    back = await restore_piece(conn, m["id"], 0)
    assert "erased" not in back["pieces"][0]
    with pytest.raises(ValueError):
        await restore_piece(conn, m["id"], 2)  # moved to another mark


async def test_no_section_lands_at_note_end_and_bounds_raise(conn):
    await _paper(conn)
    a, saved = await create_mark(conn, _in([_piece("a")]))
    b, _ = await create_mark(conn, _in([_piece("b")], section_key=None))
    blocks = await list_blocks(conn, saved.note_id)
    assert [x.id for x in blocks][-1] == b["block_id"]
    for fn in (erase_piece, restore_piece):
        for i in (-1, 5):
            with pytest.raises(ValueError):
                await fn(conn, a["id"], i)


async def test_block_delete_takes_its_mark_and_undo_brings_it_back(conn):
    """Deleting a mark's block through the op engine (the editor, the
    agent) deletes the mark with it; undo / restore brings both back."""
    from paperhub.notes.ops import restore_blocks, undo_change_set

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    note = await get_note(conn, saved.note_id)
    res = await apply_ops(conn, note.id, base_revision=note.revision,
                          actor="user",
                          ops=[Op(op="delete", block_id=m["block_id"])])
    assert res.applied == [m["block_id"]]
    assert await list_marks(conn, 1) == []
    await undo_change_set(conn, res.change_set_id)
    [back] = await list_marks(conn, 1)
    assert back["id"] == m["id"]

    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="delete", block_id=m["block_id"])])
    assert await list_marks(conn, 1) == []
    await restore_blocks(conn, note.id, [m["block_id"]], actor="user")
    assert [x["id"] for x in await list_marks(conn, 1)] == [m["id"]]


async def test_quote_reads_in_reading_order_pieces_keep_stroke_order(conn):
    await _paper(conn)

    def at(q, chunk, text_start):
        return {**_piece(q, chunk), "text_start": text_start,
                "text_end": text_start + len(q)}

    m, saved = await create_mark(conn, _in([at("ahead of time", 4, 80)]))
    m2, _ = await create_mark(conn, _in([at("We predict", 4, 10)], join_to=m["id"]))
    # Stored in stroke order: indexes stay put for erase / restore / split.
    assert [p["quote"] for p in m2["pieces"]] == ["ahead of time", "We predict"]
    [b] = [x for x in await list_blocks(conn, saved.note_id) if x.id == m["block_id"]]
    # Shown (and read by the agent, searched) in reading order.
    assert b.text == "We predict … ahead of time"
    # Split still moves the newest piece.
    new = await split_last_piece(conn, m["id"])
    assert [p["quote"] for p in new["pieces"]] == ["We predict"]


async def test_pdf_quote_reads_by_page_then_top(conn):
    await _paper(conn)
    lower = {"quote": "lower", "page": 0, "rects": [[0.1, 0.5, 0.3, 0.52]]}
    upper = {"quote": "upper", "page": 0, "rects": [[0.1, 0.2, 0.3, 0.22]]}
    first = {"quote": "page one", "page": 1, "rects": [[0.1, 0.1, 0.3, 0.12]]}
    m, saved = await create_mark(conn, _in([first, lower, upper], view="pdf"))
    [b] = [x for x in await list_blocks(conn, saved.note_id) if x.id == m["block_id"]]
    assert b.text == "upper\nlower\npage one"  # one save


async def test_one_stroke_across_paragraphs_reads_as_paragraphs(conn):
    """"…" stands for skipped words only: the pieces of one selection or
    stroke across paragraphs are joined by a paragraph break; pieces of
    strokes joined later, by "…"."""
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("end of one", 1), _piece("start of two", 2)]))
    assert [p["stroke"] for p in m["pieces"]] == [0, 0]
    m2, _ = await create_mark(conn, _in([_piece("later words", 3)], join_to=m["id"]))
    assert [p["stroke"] for p in m2["pieces"]] == [0, 0, 1]
    [b] = [x for x in await list_blocks(conn, saved.note_id) if x.id == m["block_id"]]
    assert b.text == "end of one\nstart of two … later words"


async def test_restore_mark_brings_back_the_last_erased_piece(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in(
        [_piece("a"), _piece("b", 5), _piece("c", 9)]))
    await erase_piece(conn, m["id"], 0)
    await erase_piece(conn, m["id"], 2)
    await erase_piece(conn, m["id"], 1)  # the last live piece: the mark goes
    assert await list_marks(conn, 1) == []
    await restore_mark(conn, m["id"])
    [back] = await list_marks(conn, 1)
    assert [bool(p.get("erased")) for p in back["pieces"]] == [True, False, True]
    assert "erased_seq" not in back["pieces"][1]
    [b] = [x for x in await list_blocks(conn, saved.note_id) if x.id == m["block_id"]]
    assert b.text == "b"


async def test_restore_mark_with_legacy_erased_pieces_takes_the_last_by_index(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("a"), _piece("b", 5)]))
    await erase_piece(conn, m["id"], 1)
    await erase_piece(conn, m["id"], 0)
    # Pieces erased before the erase order was recorded carry no sequence.
    rec = await marks_mod._get(conn, m["id"])
    rec["pieces"] = [{k: v for k, v in p.items() if k != "erased_seq"}
                     for p in rec["pieces"]]
    await marks_mod.save_pieces(conn, rec)
    await conn.commit()
    await restore_mark(conn, m["id"])
    [back] = await list_marks(conn, 1)
    assert [bool(p.get("erased")) for p in back["pieces"]] == [True, False]


async def test_block_undo_of_an_erase_delete_revives_a_piece(conn):
    from paperhub.notes.ops import restore_blocks

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("a"), _piece("b", 5)]))
    await erase_piece(conn, m["id"], 0)
    await erase_piece(conn, m["id"], 1)
    await restore_blocks(conn, saved.note_id, [m["block_id"]], actor="user")
    [back] = await list_marks(conn, 1)
    assert [bool(p.get("erased")) for p in back["pieces"]] == [True, False]


def test_joined_quote_matches_the_frontend_on_the_shared_cases():
    """``frontend/src/lib/__fixtures__/joined_quote/cases.json`` is read by
    both sides (``pieces.test.ts`` too): the same pieces, the same quote."""
    from pathlib import Path

    from paperhub.notes.marks import joined_quote
    cases = json.loads((Path(__file__).resolve().parents[3] / "frontend" / "src" / "lib"
                        / "__fixtures__" / "joined_quote" / "cases.json").read_text(encoding="utf-8"))
    for case in cases:
        assert joined_quote(case["pieces"]) == case["quote"], case["name"]



# --- [user, 2026-11-19] marks add no headings; they land at the caret ----

async def _para_after(conn, note_id, after, text):
    note = await get_note(conn, note_id)
    res = await apply_ops(conn, note_id, base_revision=note.revision,
                          actor="user", ops=[Op(op="insert", after=after,
                          block=BlockIn(type="paragraph", content=text))])
    return res.applied[0]


async def test_mark_on_a_note_without_headings_adds_no_section(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    blocks = await list_blocks(conn, saved.note_id)
    assert [b.type for b in blocks] == ["paperQuote"]
    assert saved.section == "Method"
    [lm] = await list_marks(conn, 1)
    assert lm["part_label"] == "Method"


async def test_mark_lands_right_after_the_caret_block_in_a_row(conn):
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    y = await _para_after(conn, note.id, x, "y")
    m1, _ = await create_mark(conn, _in([_piece("one")], hint_block_id=x))
    m2, _ = await create_mark(conn, _in([_piece("two")],
                                        hint_block_id=m1["block_id"]))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [x, m1["block_id"], m2["block_id"], y]


async def test_no_caret_or_deleted_caret_block_goes_after_the_last_edit(conn):
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    y = await _para_after(conn, note.id, x, "y")
    m1, _ = await create_mark(conn, _in([_piece("one")]))
    n = await get_note(conn, note.id)
    await apply_ops(conn, note.id, base_revision=n.revision, actor="user",
                    ops=[Op(op="delete", block_id=x)])
    m2, _ = await create_mark(conn, _in([_piece("two")], hint_block_id=x))
    m3, _ = await create_mark(conn, _in([_piece("three")],
                                        hint_block_id="b_unknown"))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [y, m1["block_id"], m2["block_id"], m3["block_id"]]


async def _edit(conn, note_id, block_id, text, actor="user"):
    n = await get_note(conn, note_id)
    await apply_ops(conn, note_id, base_revision=n.revision, actor=actor,
                    ops=[Op(op="update", block_id=block_id,
                            block=BlockIn(type="paragraph", content=text))])


async def test_no_caret_goes_after_the_block_the_user_edited_last(conn):
    # After a page reload (no caret this visit) the mark goes right after
    # the block the user last changed, not at the end. [user, 2026-11-22]
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    y = await _para_after(conn, note.id, x, "y")
    z = await _para_after(conn, note.id, y, "z")
    await _edit(conn, note.id, x, "x edited")
    m, _ = await create_mark(conn, _in([_piece("one")]))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [x, m["block_id"], y, z]


async def test_a_block_the_agent_wrote_does_not_count_as_an_edit(conn):
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    n = await get_note(conn, note.id)
    res = await apply_ops(conn, note.id, base_revision=n.revision,
                          actor="agent", ops=[Op(op="insert", after=x,
                          block=BlockIn(type="paragraph", content="ai"))])
    ai = res.applied[0]
    y = await _para_after(conn, note.id, ai, "y")
    await _edit(conn, note.id, x, "x again")
    await _edit(conn, note.id, ai, "ai again", actor="agent")
    m, _ = await create_mark(conn, _in([_piece("one")]))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [x, m["block_id"], ai, y]


async def test_a_deleted_last_edit_falls_back_to_the_one_before(conn):
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    y = await _para_after(conn, note.id, x, "y")
    await _edit(conn, note.id, x, "x edited")
    n = await get_note(conn, note.id)
    await apply_ops(conn, note.id, base_revision=n.revision, actor="user",
                    ops=[Op(op="delete", block_id=x)])
    z = await _para_after(conn, note.id, y, "z")
    await _edit(conn, note.id, y, "y edited")
    m, _ = await create_mark(conn, _in([_piece("one")]))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [y, m["block_id"], z]


async def test_a_note_the_user_never_edited_takes_the_mark_at_the_end(conn):
    await _paper(conn)
    note = await paper_note(conn, 1)
    n = await get_note(conn, note.id)
    res = await apply_ops(conn, note.id, base_revision=n.revision,
                          actor="agent", ops=[
                              Op(op="insert", block=BlockIn(
                                  type="paragraph", content="a")),
                              Op(op="insert", block=BlockIn(
                                  type="paragraph", content="b"))])
    a, b = res.applied
    m, _ = await create_mark(conn, _in([_piece("one")]))
    ids = [x.id for x in await list_blocks(conn, note.id)]
    assert ids == [a, b, m["block_id"]]


async def test_a_heading_does_not_decide_placement(conn):
    await _paper(conn)
    note = await paper_note(conn, 1)
    res = await apply_ops(conn, note.id, base_revision=note.revision,
                          actor="user", ops=[
                              Op(op="insert", block=BlockIn(
                                  type="section", props={"title": "Method"},
                                  section_key="Method")),
                              Op(op="insert", block=BlockIn(
                                  type="paragraph", content="tail"))])
    sec, tail = res.applied
    p = await _para_after(conn, note.id, None, "other")
    m, _ = await create_mark(conn, _in([_piece("two")], hint_block_id=sec))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [sec, m["block_id"], tail, p]


async def test_a_caret_on_an_empty_line_puts_the_quote_in_its_place(conn):
    # Enter, then a mark: the quote goes where the empty line is and the
    # line, the caret's, moves under it to write on (Notion). A line with
    # words keeps the quote after it. [user, 2026-11-23]
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    line = await _para_after(conn, note.id, x, [])  # as the editor sends
    y = await _para_after(conn, note.id, line, "y")
    await _edit(conn, note.id, y, "y edited")
    m1, _ = await create_mark(conn, _in([_piece("one")], hint_block_id=line))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [x, m1["block_id"], line, y]
    # The next mark (its hint: the new quote) follows it, above the line.
    m2, _ = await create_mark(conn, _in([_piece("two")],
                                        hint_block_id=m1["block_id"]))
    ids = [b.id for b in await list_blocks(conn, note.id)]
    assert ids == [x, m1["block_id"], m2["block_id"], line, y]


async def test_a_short_mark_at_an_empty_line_goes_into_that_line(conn):
    from paperhub.notes.marks import CiteAt
    await _paper(conn)
    note = await paper_note(conn, 1)
    x = await _para_after(conn, note.id, None, "x")
    line = await _para_after(conn, note.id, x, [])  # as the editor sends
    y = await _para_after(conn, note.id, line, "y")
    await _edit(conn, note.id, y, "y edited")
    m, _ = await create_mark(conn, _in([_piece("62%")], hint_block_id=line,
                                       cite_at=CiteAt(block_id=line, offset=0)))
    assert m["cite"] == {"block_id": line, "offset": 1, "new_block": False}
    blocks = await list_blocks(conn, note.id)
    assert [b.id for b in blocks] == [x, line, y]
    assert blocks[1].content[0]["type"] == "markCite"


# Live bug B (2026-12-03, RoboTTT note 463): a mark's block was deleted
# while the note still cited the mark inline, and (2026-11-22) a paste had
# copied a mark block with the same markId. A mark another live block still
# uses must not go with one of its blocks.

async def test_deleting_a_mark_block_keeps_a_mark_the_note_still_cites(conn):
    from paperhub.notes.inline_cite import cite_run

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    cite = await _para_after(conn, saved.note_id, m["block_id"],
                             [{"type": "text", "text": "see "}, cite_run(m["id"], 1)])
    note = await get_note(conn, saved.note_id)
    res = await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                          ops=[Op(op="delete", block_id=m["block_id"])])
    assert res.applied == [m["block_id"]]
    [still] = await list_marks(conn, 1)
    assert still["id"] == m["id"]
    assert any(b.id == cite for b in await list_blocks(conn, saved.note_id))
    # The editor's undo puts the block back: one mark, live, on its block.
    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="insert", block_id=m["block_id"], after=None,
                            block=BlockIn(type="paperQuote", props={"markId": m["id"]}))])
    [back] = await list_marks(conn, 1)
    assert (back["id"], back["block_id"]) == (m["id"], m["block_id"])


async def test_deleting_one_of_two_blocks_of_a_mark_keeps_it_on_the_other(conn):
    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    note = await get_note(conn, saved.note_id)
    blocks = await list_blocks(conn, saved.note_id)
    copy = await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                           ops=[Op(op="insert", after=m["block_id"],
                                   block=BlockIn(type="paperQuote", props=blocks[0].props))])
    copy_id = copy.applied[0]
    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="delete", block_id=m["block_id"])])
    [still] = await list_marks(conn, 1)
    assert (still["id"], still["block_id"]) == (m["id"], copy_id)
    # The last one goes: the mark goes with it, and comes back with it.
    note = await get_note(conn, saved.note_id)
    res = await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                          ops=[Op(op="delete", block_id=copy_id)])
    assert await list_marks(conn, 1) == []
    from paperhub.notes.ops import undo_change_set
    await undo_change_set(conn, res.change_set_id)
    assert [x["id"] for x in await list_marks(conn, 1)] == [m["id"]]


async def test_a_block_turned_into_a_chip_in_one_call_keeps_its_mark(conn):
    from paperhub.notes.inline_cite import cite_run

    await _paper(conn)
    m, saved = await create_mark(conn, _in([_piece("hello")]))
    p = await _para_after(conn, saved.note_id, m["block_id"], "see")
    note = await get_note(conn, saved.note_id)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user", ops=[
        Op(op="delete", block_id=m["block_id"]),
        Op(op="update", block_id=p, block=BlockIn(
            type="paragraph", content=[{"type": "text", "text": "see "}, cite_run(m["id"], 1)])),
    ])
    assert [x["id"] for x in await list_marks(conn, 1)] == [m["id"]]
