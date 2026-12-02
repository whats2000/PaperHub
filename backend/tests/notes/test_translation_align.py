"""A re-render renumbers an HTML paper's paragraphs (``h:<n>``). Their cached
translations, and the marks made on them, follow the paragraphs' text: RoboTTT's
figure migration (2026-11-30) added three anchor-only paragraphs, and the next
reading re-translated 86 unchanged paragraphs over each other's rows."""
import json

import pytest

from paperhub.notes.marks import MarkIn, create_mark, list_marks
from paperhub.notes.store import list_blocks
from paperhub.translation.align import align_translations, plan_moves
from paperhub.translation.models import TranslateBlock
from paperhub.translation.placeholders import source_hash

LANG = "繁體中文"


def test_plan_moves_shifts_by_text_not_by_number():
    rows = {"h:3": "a", "h:4": "b", "h:5": "c"}
    # One paragraph added before all of them: every number is one higher.
    assert plan_moves(rows, {"h:4": "a", "h:5": "b", "h:6": "c"}) == (
        {"h:3": "h:4", "h:4": "h:5", "h:5": "h:6"}, {})


def test_plan_moves_is_a_no_op_when_the_numbers_match():
    rows = {"h:1": "a", "h:2": "b"}
    assert plan_moves(rows, {"h:1": "a", "h:2": "b", "h:3": "new"}) == ({}, {})


def test_plan_moves_leaves_an_edited_paragraph_where_it_is():
    # h:2's source text changed: its row is not another paragraph's.
    assert plan_moves({"h:1": "a", "h:2": "old"}, {"h:1": "a", "h:2": "edited"}) == ({}, {})


def test_plan_moves_drops_only_a_gone_paragraph_whose_number_is_taken():
    # "gone" is no longer in the paper, and "a" now has its number.
    assert plan_moves({"h:1": "a", "h:2": "gone"}, {"h:2": "a"}) == (
        {"h:1": "h:2"}, {"h:2": None})


def test_plan_moves_keeps_repeated_text_in_order():
    rows = {"h:1": "same", "h:2": "x", "h:3": "same", "h:10": "same"}
    moves, drops = plan_moves(rows, {"h:2": "same", "h:3": "x", "h:4": "same", "h:11": "same"})
    assert moves == {"h:1": "h:2", "h:2": "h:3", "h:3": "h:4", "h:10": "h:11"}
    assert drops == {}


def test_plan_moves_never_moves_a_row_that_is_already_right():
    # h:3 holds "same" and still should; only h:9 is out of place.
    assert plan_moves({"h:3": "same", "h:9": "same"}, {"h:3": "same", "h:7": "same"}) == (
        {"h:9": "h:7"}, {})


def test_plan_moves_handles_a_swap():
    moves, drops = plan_moves({"h:1": "a", "h:2": "b"}, {"h:1": "b", "h:2": "a"})
    assert moves == {"h:1": "h:2", "h:2": "h:1"} and drops == {}


def test_plan_moves_keeps_the_newer_of_two_rows_for_one_paragraph():
    # "a" is in the paper once but cached twice: an old row left by an earlier
    # numbering (h:1) and a later translation (h:2). The newer one is kept,
    # and the old one, whose number "b" needs, hands its marks to it.
    rows = {"h:0": "b", "h:1": "a", "h:2": "a"}
    moves, drops = plan_moves(rows, {"h:1": "b", "h:5": "a"},
                              {"h:0": "2026-11-19", "h:1": "2026-11-07", "h:2": "2026-11-19"})
    assert moves == {"h:0": "h:1", "h:2": "h:5"}
    assert drops == {"h:1": "h:5"}


async def _paper(conn, tmp_path, pid=1):
    html = tmp_path / f"source{pid}.html"
    html.write_text('<html><body><p><span id="phchunk-0"></span>The cat sat.'
                    "</p></body></html>", encoding="utf-8")
    await conn.execute(
        "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
        "sections_json, source_path, source_dir_path, html_path) "
        "VALUES (?, ?, 'arxiv', ?, ?, ?, 's', 'd', ?)",
        (pid, f"arxiv:{pid}", str(pid), f"Paper {pid}",
         json.dumps([{"name": "Intro"}]), str(html)))
    cur = await conn.execute(
        "INSERT INTO chunks (paper_content_id, section, char_start, char_end, "
        "text, dom_id) VALUES (?, 'Intro', 0, 12, 'The cat sat.', 'phchunk-0')", (pid,))
    await conn.commit()
    return cur.lastrowid


async def _cache(conn, key, source, text, pid=1, language=LANG, at="2026-11-19"):
    await conn.execute(
        "INSERT INTO translations (paper_content_id, block_key, language, source_hash, "
        "memory_hash, text, model, created_at) VALUES (?, ?, ?, ?, 'm', ?, 'x', ?)",
        (pid, key, language, source_hash(source), text, at))
    await conn.commit()


async def _rows(conn, pid=1):
    async with conn.execute(
        "SELECT block_key, language, text, created_at FROM translations "
        "WHERE paper_content_id = ? ORDER BY language, block_key", (pid,)) as cur:
        return [tuple(r) for r in await cur.fetchall()]


async def _mark(conn, chunk, key, quote, pid=1, orig="The cat sat.", **over):
    m, _ = await create_mark(conn, MarkIn(
        paper_content_id=pid, kind="highlight", color="green", view="html",
        pieces=[{"quote": quote, "orig": orig, "lang": LANG,
                 "source_ref": key, "chunk_start": chunk, "chunk_end": chunk}],
        lang=LANG, source_ref=key, section_key="Intro", **over))
    return m


def _blocks(**texts):
    return [TranslateBlock(key=k.replace("_", ":"), text=t) for k, t in texts.items()]


async def test_rows_and_marks_follow_their_paragraphs(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The cat sat.", "貓坐著。")
    await _cache(conn, "h:1", "The dog ran.", "狗跑了。")
    await _cache(conn, "h:0", "The cat sat.", "猫が座った。", language="日本語")
    cat = await _mark(conn, c, "h:0", "貓坐著")
    dog = await _mark(conn, c, "h:1", "狗跑了", orig="The dog ran.")

    got = await align_translations(conn, 1, _blocks(h_1="The cat sat.", h_2="The dog ran."))
    assert got.moved == 3 and got.marks_changed == []
    assert sorted(got.marks_moved) == sorted([cat["id"], dog["id"]])
    # The same text in both languages, not re-translated (its time is kept).
    assert await _rows(conn) == [
        ("h:1", "日本語", "猫が座った。", "2026-11-19"),
        ("h:1", LANG, "貓坐著。", "2026-11-19"),
        ("h:2", LANG, "狗跑了。", "2026-11-19")]
    marks = {m["id"]: m for m in await list_marks(conn, 1)}
    assert [marks[cat["id"]]["source_ref"], marks[dog["id"]]["source_ref"]] == ["h:1", "h:2"]
    assert {p["source_ref"] for p in marks[cat["id"]]["pieces"]} == {"h:1"}
    assert {m["status"] for m in marks.values()} == {"ok"}
    # Their note blocks name the new paragraph too.
    note = marks[cat["id"]]["note_id"]
    refs = {b.id: b.props.get("sourceRef") for b in await list_blocks(conn, note)}
    assert [refs[cat["block_id"]], refs[dog["block_id"]]] == ["h:1", "h:2"]

    # Again: nothing to do, and nothing is written.
    before = conn.total_changes
    again = await align_translations(conn, 1, _blocks(h_1="The cat sat.", h_2="The dog ran."))
    assert again.moved == 0 and conn.total_changes == before


async def test_a_gone_paragraph_whose_number_is_taken_changes_its_marks(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The cat sat.", "貓坐著。")
    await _cache(conn, "h:1", "Removed text.", "已刪除的句子。")
    kept = await _mark(conn, c, "h:0", "貓坐著")
    gone = await _mark(conn, c, "h:1", "已刪除", orig="Removed text.")
    got = await align_translations(conn, 1, _blocks(h_1="The cat sat."))
    assert (got.moved, got.dropped, got.marks_changed) == (1, 1, [gone["id"]])
    marks = {m["id"]: m for m in await list_marks(conn, 1)}
    assert marks[kept["id"]]["status"] == "ok"
    # Its words are gone, its quote is kept.
    assert marks[gone["id"]]["status"] == "translation_changed"
    assert marks[gone["id"]]["pieces"][0]["quote"] == "已刪除"


async def test_marks_on_a_repeated_row_follow_the_text_and_are_judged_there(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The dog ran.", "狗跑了。")
    await _cache(conn, "h:1", "The cat sat.", "貓坐著。", at="2026-11-07")
    await _cache(conn, "h:2", "The cat sat.", "那隻貓坐著。")
    still = await _mark(conn, c, "h:1", "貓坐著")  # also in the newer translation
    await _cache(conn, "h:7", "Other.", "其他。")
    got = await align_translations(conn, 1, _blocks(h_1="The dog ran.", h_5="The cat sat."))
    assert (got.moved, got.dropped) == (2, 1)
    assert got.marks_moved == [still["id"]] and got.marks_changed == []
    [m] = await list_marks(conn, 1)
    assert (m["source_ref"], m["status"]) == ("h:5", "ok")
    assert [r[:3:2] for r in await _rows(conn) if r[0] == "h:5"] == [("h:5", "那隻貓坐著。")]


async def test_a_mark_whose_words_are_not_in_the_kept_row_says_so(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The dog ran.", "狗跑了。")
    await _cache(conn, "h:1", "The cat sat.", "貓咪待著。", at="2026-11-07")
    await _cache(conn, "h:2", "The cat sat.", "貓坐著。")
    m = await _mark(conn, c, "h:1", "貓咪待著")
    got = await align_translations(conn, 1, _blocks(h_1="The dog ran.", h_5="The cat sat."))
    assert got.marks_moved == got.marks_changed == [m["id"]]
    [now] = await list_marks(conn, 1)
    assert (now["source_ref"], now["status"]) == ("h:5", "translation_changed")


async def test_an_edited_paragraph_keeps_its_row_and_its_mark(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The cat sat.", "貓坐著。")
    m = await _mark(conn, c, "h:0", "貓坐著")
    got = await align_translations(conn, 1, _blocks(h_0="The cat sat down."))
    assert (got.moved, got.dropped, got.marks_changed) == (0, 0, [])
    assert (await list_marks(conn, 1))[0]["source_ref"] == m["source_ref"] == "h:0"
    assert [r[0] for r in await _rows(conn)] == ["h:0"]


async def test_pdf_rows_and_other_papers_are_not_touched(conn, tmp_path):
    await _paper(conn, tmp_path)
    await _paper(conn, tmp_path, pid=2)
    await _cache(conn, "p:/page/0/Text/1", "The cat sat.", "貓坐著。")
    await _cache(conn, "h:0", "The cat sat.", "貓。", pid=2)
    got = await align_translations(conn, 1, _blocks(h_5="The cat sat."))
    assert got.moved == 0
    assert [r[0] for r in await _rows(conn)] == ["p:/page/0/Text/1"]
    assert [r[0] for r in await _rows(conn, 2)] == ["h:0"]


async def test_a_deleted_mark_follows_too_so_undo_finds_its_words(conn, tmp_path):
    from paperhub.notes.marks import delete_mark

    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The cat sat.", "貓坐著。")
    m = await _mark(conn, c, "h:0", "貓坐著")
    await delete_mark(conn, m["id"])
    await align_translations(conn, 1, _blocks(h_3="The cat sat."))
    async with conn.execute(
        "SELECT source_ref, status, deleted_at IS NOT NULL FROM note_marks") as cur:
        assert tuple(await cur.fetchone()) == ("h:3", "ok", 1)


async def test_nothing_is_kept_when_a_step_fails(conn, tmp_path, monkeypatch):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The cat sat.", "貓坐著。")
    await _mark(conn, c, "h:0", "貓坐著")

    async def boom(*a, **k):
        raise RuntimeError("disk full")

    monkeypatch.setattr("paperhub.translation.align._move_marks", boom)
    with pytest.raises(RuntimeError):
        await align_translations(conn, 1, _blocks(h_1="The cat sat."))
    assert [r[0] for r in await _rows(conn)] == ["h:0"]
    assert (await list_marks(conn, 1))[0]["source_ref"] == "h:0"


# RoboTTT (paper 99), 2026-12-01: its paragraphs were renumbered and the
# reader re-translated them by number before align existed. The rows ended up
# right (h:5 holds the Introduction's paragraph, h:4 the heading), so align
# had no row to move and left mark mk_g1o594yruk on h:4: moving it onto new
# words then checked them against the heading's translation (422).

async def _changed(conn, m):
    await conn.execute("UPDATE note_marks SET status = 'translation_changed' WHERE id = ?",
                       (m["id"],))
    await conn.commit()


async def test_a_mark_left_on_another_paragraphs_number_goes_back_to_its_own(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:4", "Introduction", "引言")
    await _cache(conn, "h:5", "Most models use short context. In contrast, LLMs scale it.",
                 "多數模型只用短的上下文。相較之下，語言模型擴展了它。")
    # Its stored paragraph text was read from the chunks: spaced differently.
    m = await _mark(conn, c, "h:4", "大多數模型都用短上下文",
                    orig="Most models use short context . In contrast, LLMs scale it.")
    await _changed(conn, m)
    blocks = _blocks(h_4="Introduction",
                     h_5="Most models use short context. In contrast, LLMs scale it.")
    got = await align_translations(conn, 1, blocks)
    assert got.moved == 0 and got.marks_moved == [m["id"]] and got.marks_changed == []
    [now] = await list_marks(conn, 1)
    assert now["source_ref"] == "h:5"
    assert {p["source_ref"] for p in now["pieces"]} == {"h:5"}
    # Judged where it is now: its words are not in that translation either.
    assert now["status"] == "translation_changed"
    refs = {b.id: b.props.get("sourceRef") for b in await list_blocks(conn, now["note_id"])}
    assert refs[now["block_id"]] == "h:5"
    # Then there is nothing more to do.
    before = conn.total_changes
    again = await align_translations(conn, 1, blocks)
    assert again.marks_moved == [] and conn.total_changes == before


async def test_a_mark_back_on_its_paragraph_is_found_there(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:4", "Introduction", "引言")
    await _cache(conn, "h:5", "The cat sat.", "貓坐著。")
    m = await _mark(conn, c, "h:4", "貓坐著")
    await _changed(conn, m)
    got = await align_translations(conn, 1, _blocks(h_4="Introduction", h_5="The cat sat."))
    assert got.marks_moved == [m["id"]] and got.marks_changed == [m["id"]]
    [now] = await list_marks(conn, 1)
    assert (now["source_ref"], now["status"]) == ("h:5", "ok")


async def test_a_mark_whose_paragraph_is_nowhere_stays(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:0", "The cat sat down.", "貓坐下了。")
    m = await _mark(conn, c, "h:0", "貓坐著")
    await _changed(conn, m)
    got = await align_translations(conn, 1, _blocks(h_0="The cat sat down.", h_1="A dog."))
    assert got.marks_moved == []
    assert (await list_marks(conn, 1))[0]["source_ref"] == "h:0"


# RoboTTT, 2026-12-02 (deleted mark mk_iftxn65a5m): its paragraph is now
# h:21, but its old number h:19 still holds a cached translation with its
# words (h:19 is no paragraph of the paper any more). h:21's translation is
# worded differently. Moving it there turned an ok mark into
# translation_changed: a mark is never moved onto a paragraph where it would
# lose words it still has.

async def test_a_mark_that_would_lose_its_words_by_moving_stays(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "h:19", "Gating keeps the pretrained knowledge.", "閘控保留了預訓練的知識。")
    await _cache(conn, "h:21", "Gating keeps the pretrained knowledge .", "閘控機制保存預訓練模型的知識。")
    m = await _mark(conn, c, "h:19", "閘控保留了預訓練的知識",
                    orig="Gating keeps the pretrained knowledge.")
    got = await align_translations(conn, 1, _blocks(
        h_20="Computation flow.", h_21="Gating keeps the pretrained knowledge ."))
    assert got.marks_moved == [] and got.marks_changed == []
    [now] = await list_marks(conn, 1)
    assert (now["source_ref"], now["status"]) == ("h:19", "ok")
    assert m["status"] == "ok"
