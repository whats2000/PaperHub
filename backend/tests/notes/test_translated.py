import json
from pathlib import Path

import pytest

from paperhub.notes.html_copies import copies_by_hash
from paperhub.notes.marks import MarkIn, create_mark, list_marks
from paperhub.notes.store import list_blocks
from paperhub.notes.translated import in_translation, recheck_translation_marks
from paperhub.translation.placeholders import source_hash

LANG = "繁體中文"

# Shared with the reader (frontend/src/lib/marks/translatedWords.test.ts).
CASES = json.loads((
    Path(__file__).resolve().parents[3] / "frontend" / "src" / "lib"
    / "__fixtures__" / "translated_words" / "cases.json"
).read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES["html"], ids=lambda c: c["name"])
def test_the_words_under_an_html_paragraph_as_the_reader_judges_them(case):
    assert in_translation(case["quote"], case["text"], copies=case["copies"]) is case["found"]


@pytest.mark.parametrize("case", CASES["pdf"], ids=lambda c: c["name"])
def test_the_words_on_a_pdf_paragraph_as_the_reader_judges_them(case):
    math = [c[1:-1] for c in case["copies"]]
    assert in_translation(case["quote"], case["text"], math) is case["found"]


@pytest.mark.parametrize(("quote", "text"), [
    # Unrelated words never match, placeholder or not.
    ("完全不同的句子", "損失 ⟦0⟧ 隨時間下降。"),
    ("貓坐在墊子上", "一隻貓待在地毯上 ⟦1⟧。"),
    # A quote never starts or ends inside a placeholder.
    ("完全不同", "⟦0⟧"),
    ("隨時間下降。多的", "損失 ⟦0⟧ 隨時間下降。"),
    # Its words must appear in order, around the placeholder.
    ("損失下降", "損失 ⟦0⟧ 隨時間下降。"),
])
def test_in_translation_rejects_words_that_are_not_there(quote, text):
    assert in_translation(quote, text) is False


@pytest.mark.parametrize(("quote", "text", "math"), [
    # The reader leaves the HTML math out of the quote: the words around it.
    ("損失隨時間下降", "損失 ⟦0⟧ 隨時間下降。", None),
    # A citation the reader shows as text, between translated words.
    ("如[3]所示", "如⟦2⟧所示", None),
    # A PDF paragraph's formulas restored from its placeholder map.
    ("損失 $L_t$ 隨時間下降", "損失 ⟦0⟧ 隨⟦BR⟧時間下降。", ["L_t"]),
    ("貓 坐在墊子上", "貓坐在墊子上。", None),
])
def test_in_translation_finds_a_real_quote(quote, text, math):
    assert in_translation(quote, text, math) is True


def test_in_translation_with_the_map_rejects_other_math():
    assert in_translation("損失 $L_t$ 隨", "損失 ⟦0⟧ 隨", ["x^2"]) is False


# How the reader reads a rendered paragraph (made up; pandoc's markup).
COPIES_HTML = (
    '<html><body><p><span id="phchunk-0"></span>The speed '
    '<span class="math inline">BSL(vBSL)</span> grows<br />as in '
    '<a href="#fig:a" data-reference="fig:a">1</a> <span class="citation"></span>'
    '(<a class="citation">[12]</a>, <code>train()</code>).</p>'
    '<ul><li><p>Where <span class="math inline">BSL(aBSL)</span> is small.</p></li></ul>'
    '<p>Where <span class="math inline">BSL(bBSL)</span> is small.</p>'
    '<p>Plain <em>words</em>.</p></body></html>'
).replace("BSL", chr(92))


def test_an_html_paragraphs_placeholders_are_read_as_the_reader_numbers_them():
    by_hash = copies_by_hash(COPIES_HTML)
    sent = "The speed ⟦0⟧ grows as in ⟦1⟧ (⟦2⟧, ⟦3⟧)."
    # The empty citation is no placeholder; the paragraph's hash is its text's.
    assert by_hash[source_hash(sent)] == ("$v$", "1", "[12]", "train()")
    assert by_hash[source_hash("Plain words.")] == ()
    # The same text with other formulas: which paragraph can't be told.
    assert by_hash[source_hash("Where ⟦0⟧ is small.")] is None


async def _paper(conn, tmp_path):
    html = tmp_path / "source.html"
    html.write_text("<html><body><p><span id=\"phchunk-0\"></span>The cat sat."
                    "</p></body></html>", encoding="utf-8")
    await conn.execute(
        "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
        "sections_json, source_path, source_dir_path, html_path) "
        "VALUES (1, 'arxiv:1', 'arxiv', '1', 'A Paper', ?, 's', 'd', ?)",
        (json.dumps([{"name": "Intro"}]), str(html)))
    cur = await conn.execute(
        "INSERT INTO chunks (paper_content_id, section, char_start, char_end, "
        "text, dom_id) VALUES (1, 'Intro', 0, 12, 'The cat sat.', 'phchunk-0')")
    await conn.commit()
    return cur.lastrowid


async def _cache(conn, text, key="h:0"):
    await conn.execute(
        "INSERT INTO translations (paper_content_id, block_key, language, "
        "source_hash, memory_hash, text, model) VALUES (1, ?, ?, 'h', 'm', ?, "
        "'x') ON CONFLICT(paper_content_id, block_key, language) DO UPDATE "
        "SET text = excluded.text", (key, LANG, text))
    await conn.commit()


async def test_recheck_after_a_cache_rewrite(conn, tmp_path):
    c = await _paper(conn, tmp_path)
    await _cache(conn, "貓 ⟦0⟧ 坐著。")
    m, _ = await create_mark(conn, MarkIn(
        paper_content_id=1, kind="highlight", color="green", view="html",
        pieces=[{"quote": "貓坐著", "orig": "The cat sat.", "lang": LANG,
                 "source_ref": "h:0", "chunk_start": c, "chunk_end": c}],
        lang=LANG, source_ref="h:0", section_key="Intro"))
    # Nothing changed yet: nothing to report.
    assert await recheck_translation_marks(conn, 1, ["h:0"], LANG) == []
    await _cache(conn, "那隻貓 ⟦0⟧ 待著。")
    assert await recheck_translation_marks(conn, 1, ["h:0"], "Traditional Chinese") == [m["id"]]
    [lm] = await list_marks(conn, 1)
    assert lm["status"] == "translation_changed"
    [b] = [b for b in await list_blocks(conn, lm["note_id"]) if b.id == m["block_id"]]
    assert b.props["translationChanged"] is True and b.props["quote"] == "貓坐著"
    # Another block or language is not this mark's.
    assert await recheck_translation_marks(conn, 1, ["h:1"], LANG) == []
    # Back: ok again.
    await _cache(conn, "貓 ⟦0⟧ 坐著。")
    assert await recheck_translation_marks(conn, 1, ["h:0"], LANG) == [m["id"]]
    assert (await list_marks(conn, 1))[0]["status"] == "ok"


async def _formula_mark(conn, tmp_path, quote, html, text, made_from):
    """A mark on a translation that starts with a formula, judged again."""
    c = await _paper(conn, tmp_path)
    (tmp_path / "source.html").write_text(html, encoding="utf-8")
    await conn.execute(
        "INSERT INTO translations (paper_content_id, block_key, language, source_hash, "
        "memory_hash, text, model) VALUES (1, 'h:0', ?, ?, 'm', ?, 'x')",
        (LANG, source_hash(made_from), text))
    await conn.commit()
    await create_mark(conn, MarkIn(
        paper_content_id=1, kind="highlight", color="green", view="html",
        pieces=[{"quote": quote, "orig": "The speed $v$ grows.", "lang": LANG,
                 "source_ref": "h:0", "chunk_start": c, "chunk_end": c}],
        lang=LANG, source_ref="h:0", section_key="Intro"))
    await recheck_translation_marks(conn, 1, ["h:0"], LANG)
    return (await list_marks(conn, 1))[0]["status"]


SPEED = ('<html><body><p><span id="phchunk-0"></span>The speed '
         f'<span class="math inline">{chr(92)}(v{chr(92)})</span> grows.</p></body></html>')
SENT = "The speed ⟦0⟧ grows."


@pytest.mark.parametrize(("quote", "html", "made_from", "status"), [
    ("$v$ 的速度", SPEED, SENT, "ok"),
    # Another formula, or the formula's paragraph is another one now.
    ("$w$ 的速度", SPEED, SENT, "translation_changed"),
    ("$v$ 的速度", SPEED.replace("(v", "(w"), SENT, "translation_changed"),
    # The text translated isn't in this render: not known, so not there.
    ("$v$ 的速度", SPEED, "Another ⟦0⟧ paragraph.", "translation_changed"),
])
async def test_recheck_of_a_quote_that_starts_with_a_formula(
        conn, tmp_path, quote, html, made_from, status):
    assert await _formula_mark(
        conn, tmp_path, quote, html, "⟦0⟧ 的速度增加。", made_from) == status


async def test_recheck_without_the_rendered_html_says_not_there(conn, tmp_path):
    c = await _formula_mark(conn, tmp_path, "$v$ 的速度", SPEED, "⟦0⟧ 的速度增加。", SENT)
    assert c == "ok"
    (tmp_path / "source.html").unlink()
    [m] = await recheck_translation_marks(conn, 1, ["h:0"], LANG)
    assert (await list_marks(conn, 1))[0]["id"] == m
    assert (await list_marks(conn, 1))[0]["status"] == "translation_changed"


async def _cross_filed(conn, tmp_path):
    """A mark on paper 1's translation, filed in paper 2's note."""
    c = await _paper(conn, tmp_path)
    await conn.execute(
        "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
        "sections_json, source_path, source_dir_path, html_path) "
        "VALUES (2, 'arxiv:2', 'arxiv', '2', 'Paper B', '[]', 's', 'd', 'x')")
    await conn.commit()
    await _cache(conn, "貓坐著。")
    m, _ = await create_mark(conn, MarkIn(
        paper_content_id=1, kind="highlight", color="green", view="html",
        pieces=[{"quote": "貓坐著", "orig": "The cat sat.", "lang": LANG,
                 "source_ref": "h:0", "chunk_start": c, "chunk_end": c}],
        lang=LANG, source_ref="h:0", section_key="Intro", note_paper_id=2))
    return m


async def _block(conn, m):
    [lm] = await list_marks(conn, 1)
    [b] = [b for b in await list_blocks(conn, lm["note_id"]) if b.id == m["block_id"]]
    return lm, b


async def test_a_mark_filed_in_another_papers_note_says_its_translation_changed(conn, tmp_path):
    # Live (2026-12-01): the mark was translation_changed, its block was not.
    m = await _cross_filed(conn, tmp_path)
    assert (await _block(conn, m))[1].props["paperId"] == 1
    await _cache(conn, "那隻狗待著。")
    assert await recheck_translation_marks(conn, 1, ["h:0"], LANG) == [m["id"]]
    lm, b = await _block(conn, m)
    assert lm["status"] == "translation_changed" and b.props["translationChanged"] is True
    # It still names the paper it was made on.
    assert b.props["paperId"] == 1


async def test_reanchor_updates_a_block_filed_in_another_papers_note(conn, tmp_path):
    from paperhub.notes.anchors import reanchor_paper
    from paperhub.notes.papers import paper_note

    m = await _cross_filed(conn, tmp_path)
    await paper_note(conn, 1)  # paper 1 has a note of its own too
    await conn.commit()
    await _cache(conn, "那隻狗待著。")
    await reanchor_paper(conn, 1)
    lm, b = await _block(conn, m)
    assert lm["status"] == "translation_changed" and b.props["translationChanged"] is True


async def test_a_section_rename_reaches_a_mark_filed_in_another_papers_note(conn, tmp_path):
    from paperhub.notes.anchors import rename_note_sections
    from paperhub.notes.papers import tx

    m = await _cross_filed(conn, tmp_path)
    await conn.execute("UPDATE notes SET deleted_at = 'x' WHERE target_kind = 'paper' "
                       "AND target_id = '1'")  # paper 1 has no note of its own
    await conn.commit()
    async with tx(conn):
        await rename_note_sections(conn, 1, {"Intro": "Introduction"})
    lm, b = await _block(conn, m)
    assert lm["section_key"] == b.props["source"]["section"] == "Introduction"
    assert b.props["paperId"] == 1
