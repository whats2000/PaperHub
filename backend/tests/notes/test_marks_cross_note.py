"""H5b.1 drag to note: a mark of paper A filed in paper B's note. The mark
stays A's (drawn on A, listed with A's marks) while its block, its undo,
its inline citation and its orphan check all live in B's note."""
import json
from pathlib import Path

import pytest

from paperhub.cli.repair_orphan_marks import repair
from paperhub.notes.marks import (
    CiteAt,
    MarkIn,
    MarkInputError,
    create_mark,
    delete_mark,
    list_marks,
    restore_mark,
)
from paperhub.notes.ops import BlockIn, Op, apply_ops
from paperhub.notes.papers import paper_note
from paperhub.notes.store import get_note, list_blocks


def _piece(q, start=0):
    return {"quote": q, "chunk_start": start, "chunk_end": start + len(q),
            "prefix": "", "suffix": ""}


async def _papers(conn):
    for pid, title in ((1, "Paper A"), (2, "Paper B")):
        await conn.execute(
            "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
            "sections_json, source_path, source_dir_path, html_path) "
            "VALUES (?, ?, 'arxiv', ?, ?, ?, 's', 'd', 'h')",
            (pid, f"arxiv:{pid}", str(pid), title,
             json.dumps([{"name": "Method"}])))
    await conn.commit()


def _in(pieces, **kw):
    base = dict(paper_content_id=1, kind="text", style="highlight",
                color="green", view="html", pieces=pieces, section_key="Method")
    return MarkIn(**{**base, **kw})


async def _b_with_text(conn) -> int:
    note = await paper_note(conn, 2)
    await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                    ops=[Op(op="insert", block_id="b1", block=BlockIn(
                        type="paragraph",
                        content=[{"type": "text", "text": "first"}])),
                         Op(op="insert", block_id="b2", after="b1",
                            block=BlockIn(type="paragraph", content=[
                                {"type": "text", "text": "second"}]))])
    return note.id


LONG = "a passage long enough to be a reference block rather than a chip " * 2


async def test_a_mark_files_in_another_papers_note(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)], note_paper_id=2,
                                           hint_block_id="b1"))
    assert saved.note_id == b_note and saved.note_paper_id == 2
    assert [b.id for b in await list_blocks(conn, b_note)] == [
        "b1", m["block_id"], "b2"]
    block = next(b for b in await list_blocks(conn, b_note)
                 if b.id == m["block_id"])
    # The source chip names the marked paper, not the note's.
    assert block.props["paperId"] == 1
    a_note = await paper_note(conn, 1)
    assert await list_blocks(conn, a_note.id) == []
    [lm] = await list_marks(conn, 1)
    assert (lm["note_id"], lm["note_paper_id"]) == (b_note, 2)
    async with conn.execute("SELECT note_id FROM note_marks") as cur:
        assert (await cur.fetchone())[0] == b_note


async def test_an_own_note_mark_carries_no_paper_id(conn):
    await _papers(conn)
    m, saved = await create_mark(conn, _in([_piece(LONG)]))
    assert saved.note_paper_id == 1
    [b] = await list_blocks(conn, saved.note_id)
    assert "paperId" not in b.props


async def test_delete_and_restore_work_in_the_holding_note(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)], note_paper_id=2))
    res = await delete_mark(conn, m["id"])
    assert res.note_id == b_note
    assert m["block_id"] not in [b.id for b in await list_blocks(conn, b_note)]
    res = await restore_mark(conn, m["id"])
    assert res.note_id == b_note
    assert m["block_id"] in [b.id for b in await list_blocks(conn, b_note)]


async def test_a_short_quote_cites_inline_in_the_other_note(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, saved = await create_mark(conn, _in(
        [_piece("short")], note_paper_id=2,
        cite_at=CiteAt(block_id="b2", offset=None)))
    assert saved.note_id == b_note
    b2 = next(b for b in await list_blocks(conn, b_note) if b.id == "b2")
    chips = [r for r in b2.content if r.get("type") == "markCite"]
    assert chips and chips[0]["props"]["markId"] == m["id"]
    assert chips[0]["props"]["paperId"] == 1


async def test_a_drop_above_the_first_block(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)], note_paper_id=2,
                                       hint_at_start=True))
    assert [b.id for b in await list_blocks(conn, b_note)][0] == m["block_id"]


async def test_a_stroke_does_not_join_a_mark_in_another_note(conn):
    await _papers(conn)
    await _b_with_text(conn)
    m, _ = await create_mark(conn, _in([_piece(LONG)], note_paper_id=2))
    with pytest.raises(MarkInputError):
        await create_mark(conn, _in([_piece("more", 200)], join_to=m["id"]))
    # The same note: it joins.
    j, _ = await create_mark(conn, _in([_piece("more", 200)], join_to=m["id"],
                                       note_paper_id=2))
    assert j["id"] == m["id"]


async def test_its_last_chip_leaving_the_holding_note_deletes_it(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    m, _ = await create_mark(conn, _in(
        [_piece("short")], note_paper_id=2,
        cite_at=CiteAt(block_id="b2", offset=None)))
    note = await get_note(conn, b_note)
    await apply_ops(conn, b_note, base_revision=note.revision, actor="user",
                    ops=[Op(op="update", block_id="b2", block=BlockIn(
                        type="paragraph",
                        content=[{"type": "text", "text": "second"}]))])
    assert await list_marks(conn, 1) == []


async def test_orphan_repair_reads_the_holding_note(conn, tmp_path: Path):
    await _papers(conn)
    await _b_with_text(conn)
    await create_mark(conn, _in([_piece(LONG)], note_paper_id=2))
    # The paper's own note exists too (empty): the mark is not an orphan.
    await paper_note(conn, 1)
    await conn.commit()
    db = tmp_path / "notes.db"
    out = await repair(db, dry_run=True)
    assert out["checked"] == 1 and out["anchored"] == 1 and not out["orphans"]


async def test_unknown_note_paper_is_an_input_error(conn):
    await _papers(conn)
    with pytest.raises(MarkInputError):
        await create_mark(conn, _in([_piece(LONG)], note_paper_id=99))



async def test_a_drop_after_an_empty_line_lands_right_after_it(conn):
    await _papers(conn)
    b_note = await _b_with_text(conn)
    note = await get_note(conn, b_note)
    await apply_ops(conn, b_note, base_revision=note.revision, actor="user",
                    ops=[Op(op="insert", block_id="e1", after="b1",
                            block=BlockIn(type="paragraph"))])
    m, _ = await create_mark(conn, _in([_piece(LONG)], note_paper_id=2,
                                       hint_block_id="e1", hint_exact=True))
    assert [b.id for b in await list_blocks(conn, b_note)] == [
        "b1", "e1", m["block_id"], "b2"]
