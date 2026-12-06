"""Moving a mark whose translated words are gone onto words of the new
translation (board item tr-many): the words it is judged by change, the
quote the user marked never does."""
import json

import pytest

from paperhub.notes.marks import (
    MarkConflict,
    MarkIn,
    MarkInputError,
    create_mark,
    delete_mark,
    list_marks,
)
from paperhub.notes.store import list_blocks
from paperhub.notes.translated import judged_words, recheck_translation_marks, retarget_mark

LANG = "繁體中文"


async def _changed_mark(conn, tmp_path, pieces=None):
    html = tmp_path / "source.html"
    html.write_text("<html><body><p>The cat sat.</p></body></html>", encoding="utf-8")
    await conn.execute(
        "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
        "sections_json, source_path, source_dir_path, html_path) "
        "VALUES (1, 'arxiv:1', 'arxiv', '1', 'A Paper', ?, 's', 'd', ?)",
        (json.dumps([{"name": "Intro"}]), str(html)))
    cur = await conn.execute(
        "INSERT INTO chunks (paper_content_id, section, char_start, char_end, "
        "text, dom_id) VALUES (1, 'Intro', 0, 12, 'The cat sat.', 'phchunk-0')")
    c = cur.lastrowid
    await _cache(conn, "貓坐著。")
    base = {"orig": "The cat sat.", "lang": LANG, "source_ref": "h:0",
            "chunk_start": c, "chunk_end": c}
    m, _ = await create_mark(conn, MarkIn(
        paper_content_id=1, kind="text", style="highlight", color="green", view="html",
        pieces=[{**base, **p} for p in (pieces or [{"quote": "貓坐著"}])],
        lang=LANG, source_ref="h:0", section_key="Intro"))
    # The paragraph is translated again: the words are gone.
    await _cache(conn, "那隻貓待在墊子上。", made_from="h2")
    assert await recheck_translation_marks(conn, 1, ["h:0"], LANG) == [m["id"]]
    return m


async def _cache(conn, text, made_from="h1"):
    await conn.execute(
        "INSERT INTO translations (paper_content_id, block_key, language, "
        "source_hash, memory_hash, text, model) VALUES (1, 'h:0', ?, ?, 'm', ?, "
        "'x') ON CONFLICT(paper_content_id, block_key, language) DO UPDATE "
        "SET text = excluded.text, source_hash = excluded.source_hash",
        (LANG, made_from, text))
    await conn.commit()


NOW = {"quote": "那隻貓", "tr_start": 0, "tr_end": 3, "tr_prefix": "", "tr_suffix": "待在墊子上"}


async def _block(conn, m):
    [lm] = [x for x in await list_marks(conn, 1) if x["id"] == m["id"]]
    [b] = [b for b in await list_blocks(conn, lm["note_id"]) if b.id == m["block_id"]]
    return lm, b


async def test_moving_it_onto_new_words_makes_it_ok_and_its_block_shows_them(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path)
    out = await retarget_mark(conn, m["id"], NOW)
    assert out["status"] == "ok"
    p = out["pieces"][0]
    assert p["quote"] == "貓坐著"
    assert p["tr_now"] == {**NOW, "hash": "h2"}
    lm, b = await _block(conn, m)
    assert lm["status"] == "ok" and "translationChanged" not in b.props
    # The block shows only the words the mark is on now (board item tr-replace).
    assert b.props["quote"] == "那隻貓"


async def test_back_onto_the_original_is_changed_again(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW)
    out = await retarget_mark(conn, m["id"], None)
    assert out["status"] == "translation_changed"
    assert "tr_now" not in out["pieces"][0]
    lm, b = await _block(conn, m)
    assert b.props["translationChanged"] is True
    assert b.props["quote"] == "貓坐著"


async def test_words_not_in_the_translation_are_refused(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path)
    with pytest.raises(MarkInputError):
        await retarget_mark(conn, m["id"], {**NOW, "quote": "一隻狗"})
    assert (await _block(conn, m))[0]["status"] == "translation_changed"


async def test_a_deleted_mark_is_a_conflict(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path)
    await delete_mark(conn, m["id"])
    with pytest.raises(MarkConflict):
        await retarget_mark(conn, m["id"], NOW)


async def test_a_mark_not_on_a_translation_is_refused(conn, tmp_path):
    await _changed_mark(conn, tmp_path)
    c = (await list_marks(conn, 1))[0]["pieces"][0]["chunk_start"]
    own, _ = await create_mark(conn, MarkIn(
        paper_content_id=1, kind="text", style="highlight", color="green", view="html",
        pieces=[{"quote": "The cat", "chunk_start": c, "chunk_end": c}], section_key="Intro"))
    with pytest.raises(MarkInputError):
        await retarget_mark(conn, own["id"], NOW)


async def test_the_other_pieces_fold_into_the_first(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path, [{"quote": "貓"}, {"quote": "坐著"}])
    out = await retarget_mark(conn, m["id"], NOW)
    a, b = out["pieces"]
    assert a["tr_now"]["quote"] == "那隻貓" and b.get("tr_folded") is True
    assert [judged_words(p) for p in out["pieces"]] == ["那隻貓", None]
    assert out["status"] == "ok"
    out = await retarget_mark(conn, m["id"], None)
    assert all("tr_now" not in p and "tr_folded" not in p for p in out["pieces"])


async def test_a_later_translation_judges_the_new_words(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW)
    # Translated again, still holding them: nothing to report.
    await _cache(conn, "那隻貓待在墊子上了。", made_from="h3")
    assert await recheck_translation_marks(conn, 1, ["h:0"], LANG) == []
    # Gone again.
    await _cache(conn, "一隻狗。", made_from="h4")
    assert await recheck_translation_marks(conn, 1, ["h:0"], LANG) == [m["id"]]


# ---- 復原 after the paragraph was translated again ----------------------

NOW2 = {"quote": "墊子上", "tr_start": 5, "tr_end": 8, "tr_prefix": "那隻貓待在", "tr_suffix": "。"}


async def test_undoing_the_first_move_always_works(conn, tmp_path):
    # (a) Its previous words were none: back to the original, whatever the
    # translation says now.
    m = await _changed_mark(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW)
    await _cache(conn, "一隻狗在睡覺。", made_from="h3")
    out = await retarget_mark(conn, m["id"], None, undo=True)
    assert out["status"] == "translation_changed"
    assert "tr_now" not in out["pieces"][0]


async def test_undo_to_words_no_longer_there_ends_on_the_original(conn, tmp_path):
    # (b) A later move undone after the paragraph changed: the earlier words
    # are gone, so the mark is honestly changed again, not an error.
    m = await _changed_mark(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW)
    await retarget_mark(conn, m["id"], NOW2)
    await _cache(conn, "一隻狗在墊子上。", made_from="h3")
    out = await retarget_mark(conn, m["id"], NOW, undo=True)
    assert out["status"] == "translation_changed"
    assert all("tr_now" not in p and "tr_folded" not in p for p in out["pieces"])
    lm, b = await _block(conn, m)
    assert b.props["translationChanged"] is True and b.props["quote"] == "貓坐著"
    # Not an undo: the same words are still refused.
    await retarget_mark(conn, m["id"], NOW2)
    with pytest.raises(MarkInputError):
        await retarget_mark(conn, m["id"], NOW)


async def test_undo_to_words_still_there_pins_them_to_the_current_text(conn, tmp_path):
    # (c) Still in the new translation: back on them, with its hash.
    m = await _changed_mark(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW)
    await retarget_mark(conn, m["id"], NOW2)
    await _cache(conn, "那隻貓待在墊子上了。", made_from="h3")
    out = await retarget_mark(conn, m["id"], NOW, undo=True)
    assert out["status"] == "ok"
    assert out["pieces"][0]["tr_now"] == {**NOW, "hash": "h3"}


async def test_undo_with_no_translation_cached_ends_on_the_original(conn, tmp_path):
    m = await _changed_mark(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW)
    await conn.execute("DELETE FROM translations")
    await conn.commit()
    out = await retarget_mark(conn, m["id"], NOW, undo=True)
    assert "tr_now" not in out["pieces"][0]
    assert out["status"] == "translation_changed"


# A quote block whose mark is deleted (live: RoboTTT 4bc5af91 -> mk_8jugblboyt):
# 確認 brings the mark back on that block and on the new words, in one step;
# its undo deletes it again exactly as it was, leaving every block alone.

async def _deleted_with_a_live_block(conn, tmp_path):
    from paperhub.notes.ops import BlockIn, Op, apply_ops
    from paperhub.notes.store import get_note

    m = await _changed_mark(conn, tmp_path)
    lm, b = await _block(conn, m)
    await delete_mark(conn, m["id"])
    note = await get_note(conn, lm["note_id"])
    res = await apply_ops(conn, note.id, base_revision=note.revision, actor="user",
                          ops=[Op(op="insert", after=None,
                                  block=BlockIn(type="paperQuote", props=b.props))])
    return m, lm, res.applied[0]


async def test_a_deleted_mark_comes_back_on_its_live_block_and_new_words(conn, tmp_path):
    m, before, live = await _deleted_with_a_live_block(conn, tmp_path)
    out = await retarget_mark(conn, m["id"], NOW, revive_on=live)
    assert (out["deleted_at"], out["block_id"], out["status"]) == (None, live, "ok")
    assert out["pieces"][0]["quote"] == "貓坐著"
    assert out["pieces"][0]["tr_now"]["quote"] == "那隻貓"
    [b] = [b for b in await list_blocks(conn, before["note_id"]) if b.id == live]
    assert b.props["markId"] == m["id"]
    blocks = [x.id for x in await list_blocks(conn, before["note_id"])]

    # The time it was deleted is put back exactly (the paste-after-cut
    # rule matches a mark to its block's delete by it).
    was = "2026-12-01T07:54:52.526042+00:00"
    back = await retarget_mark(conn, m["id"], None, undo=True, delete_onto=m["block_id"], deleted_at=was)
    assert back["deleted_at"] == was and back["block_id"] == m["block_id"]
    assert back["status"] == "translation_changed"
    assert all("tr_now" not in p for p in back["pieces"])
    assert [x.id for x in await list_blocks(conn, before["note_id"])] == blocks


async def test_reviving_on_a_block_that_does_not_show_it_is_refused(conn, tmp_path):
    m, _, _ = await _deleted_with_a_live_block(conn, tmp_path)
    with pytest.raises(MarkConflict):
        await retarget_mark(conn, m["id"], NOW, revive_on="b_nope")
    with pytest.raises(MarkConflict):
        await retarget_mark(conn, m["id"], NOW)


async def test_words_put_back_from_a_lost_reference_say_so(conn, tmp_path):
    m, _, live = await _deleted_with_a_live_block(conn, tmp_path)
    out = await retarget_mark(conn, m["id"], {**NOW, "via": "lost"}, revive_on=live)
    assert out["pieces"][0]["tr_now"]["via"] == "lost"
    with pytest.raises(MarkInputError):
        await retarget_mark(conn, m["id"], {**NOW, "via": "other"})


async def test_reviving_a_mark_that_is_back_already_is_a_conflict(conn, tmp_path):
    m, _, live = await _deleted_with_a_live_block(conn, tmp_path)
    await retarget_mark(conn, m["id"], NOW, revive_on=live)
    with pytest.raises(MarkConflict):
        await retarget_mark(conn, m["id"], NOW, revive_on=live)
