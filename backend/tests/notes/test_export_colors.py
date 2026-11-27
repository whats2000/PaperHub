"""Text colour, background and cell colour in the exports (H5b.1)."""
from __future__ import annotations

import io
import re
import shutil
import zipfile
from typing import Any

import pytest

from paperhub.notes.export import note_to_markdown
from paperhub.notes.models import Block, Note
from paperhub.notes.pandoc import markdown_to_docx

NOTE = Note(id=1, target_kind="session", target_id="1", title="Notes",
            revision=1, updated_at="")
needs_pandoc = pytest.mark.skipif(shutil.which("pandoc") is None,
                                  reason="pandoc not installed")


def _txt(text: str, **styles: Any) -> dict[str, Any]:
    return {"type": "text", "text": text, "styles": styles}


def _para(*runs: dict[str, Any], bid: str = "p1") -> Block:
    return Block(id=bid, note_id=1, parent_id=None, type="paragraph", props={},
                 content=list(runs), text="", author="user", section_key=None,
                 changed_rev=1)


def _cell(content: Any, **props: Any) -> dict[str, Any]:
    runs = content if isinstance(content, list) else [_txt(content)]
    return {"type": "tableCell", "props": props, "content": runs}


def _table(rows: list[list[Any]], bid: str = "t1") -> Block:
    content = {"type": "tableContent", "columnWidths": [None] * len(rows[0]),
               "headerRows": 1, "rows": [{"cells": r} for r in rows]}
    return Block(id=bid, note_id=1, parent_id=None, type="table", props={},
                 content=content, text="", author="user", section_key=None,
                 changed_rev=1)


def _md(*blocks: Block) -> str:
    return note_to_markdown(NOTE, list(blocks), {})[0]


# --- Markdown -----------------------------------------------------------------

def test_text_colour_and_background_are_html_spans() -> None:
    md = _md(_para(_txt("one "), _txt("two", textColor="blue"), _txt(" and "),
                   _txt("three", backgroundColor="red")))
    assert 'one <span style="color:#0b6e99">two</span> and ' in md
    assert '<span style="background-color:#fbe4e4">three</span>' in md


def test_a_coloured_run_keeps_its_other_styles() -> None:
    md = _md(_para(_txt("key", bold=True, textColor="green")))
    assert '<span style="color:#4d6461">**key**</span>' in md


def test_unknown_colour_values_are_plain_text() -> None:
    md = _md(_para(_txt("a", textColor="#123456"), _txt(" b", backgroundColor="rgb(1, 2, 3)")))
    assert "span" not in md
    assert md.endswith("a b\n")


def test_a_coloured_table_is_an_html_table_with_its_cell_colours() -> None:
    md = _md(_table([
        [_cell("Method", backgroundColor="gray"), _cell("Roof")],
        [_cell("RoboTTT", textColor="red"),
         _cell([_txt("15", backgroundColor="orange"), _txt(" / 20")], backgroundColor="green")],
    ]))
    assert "<table>" in md and "| --- |" not in md
    assert '<th style="background-color:#ebeced">Method</th>' in md
    assert '<td style="color:#e03e3e">RoboTTT</td>' in md
    assert ('<td style="background-color:#ddedea">'
            '<span style="background-color:#f6e9d9">15</span> / 20</td>') in md


def test_a_table_with_only_coloured_words_stays_a_pipe_table() -> None:
    md = _md(_table([[_cell("a"), _cell("b")],
                     [_cell([_txt("x", textColor="blue")]), _cell("y")]]))
    assert '| <span style="color:#0b6e99">x</span> | y |' in md


@needs_pandoc
def test_pandoc_reads_the_coloured_html_table() -> None:
    import json
    import subprocess
    md = _md(_table([[_cell("a", backgroundColor="blue"), _cell("b")],
                     [_cell("x"), _cell("y")]]))
    html = md[md.index("<table>"):md.index("</table>") + len("</table>")]
    ast = json.loads(subprocess.run(
        ["pandoc", "--from", "html", "--to", "json"], input=html,
        capture_output=True, text=True, encoding="utf-8", check=True).stdout)
    [table] = [b for b in ast["blocks"] if b["t"] == "Table"]
    head_cell = table["c"][3][1][0][1][0]  # Cell: [attr, align, rowspan, colspan, blocks]
    [[key, css]] = head_cell[0][2]
    assert key == "style" and css.replace(" ", "") == "background-color:#ddebf1"


# --- Word -------------------------------------------------------------------

def _docx_xml(*blocks: Block) -> str:
    layouts: list[Any] = []
    md = note_to_markdown(NOTE, list(blocks), {}, merged_as="grid",
                          table_layouts=layouts)[0]
    docx = markdown_to_docx(md, {}, table_layouts=layouts)
    with zipfile.ZipFile(io.BytesIO(docx)) as z:
        return z.read("word/document.xml").decode("utf-8")


def _run_of(xml: str, text: str) -> str:
    m = re.search(rf"<w:r>(?:(?!</w:r>).)*?>{re.escape(text)}</w:t></w:r>", xml, re.S)
    assert m, text
    return m[0]


@needs_pandoc
def test_docx_keeps_text_colour_and_background() -> None:
    xml = _docx_xml(_para(_txt("one "), _txt("two", textColor="blue"), _txt(" "),
                          _txt("three", backgroundColor="red", bold=True)))
    assert '<w:color w:val="0B6E99" />' in _run_of(xml, "two")
    three = _run_of(xml, "three")
    assert 'w:fill="FBE4E4"' in three and "<w:b />" in three
    assert "<w:color" not in _run_of(xml, "one")


@needs_pandoc
def test_docx_keeps_cell_colours_and_the_words_own() -> None:
    xml = _docx_xml(_table([
        [_cell("Method", backgroundColor="gray"), _cell("Roof")],
        [_cell([_txt("Robo"), _txt("TTT", backgroundColor="pink")], textColor="red"),
         _cell("15", backgroundColor="green")],
    ]))
    tcs = re.findall(r"<w:tc>.*?</w:tc>", xml, re.S)
    assert 'w:fill="EBECED"' in tcs[0]
    assert "w:fill" not in tcs[1]
    assert '<w:color w:val="E03E3E" />' in _run_of(tcs[2], "Robo")
    # The words' own background, drawn as in body text: no cell text colour.
    ttt = _run_of(tcs[2], "TTT")
    assert 'w:fill="F4DFEB"' in ttt and "<w:color" not in ttt
    assert 'w:fill="DDEDEA"' in tcs[3]


# --- colours the menus no longer offer, and block colours ----------------------

def _blk(btype: str, *runs: dict[str, Any], bid: str = "b1", **props: Any) -> Block:
    return Block(id=bid, note_id=1, parent_id=None, type=btype, props=props,
                 content=list(runs), text="", author="user", section_key=None,
                 changed_rev=1)


def test_a_stored_yellow_is_exported_as_stored() -> None:
    """Yellow is no longer offered (it is the citation colour), but a yellow
    the user already stored is the user's: never dropped."""
    md = _md(_para(_txt("old", backgroundColor="yellow"), _txt(" too", textColor="yellow")))
    assert '<span style="background-color:#fbf3db">old</span>' in md
    assert '<span style="color:#dfab01"> too</span>' in md or '<span style="color:#dfab01">too</span>' in md


def test_a_block_colour_colours_its_words() -> None:
    md = _md(_blk("paragraph", _txt("whole "), _txt("own", textColor="red"),
                  backgroundColor="blue"),
             _blk("heading", _txt("Title"), bid="h1", level=2, textColor="green"))
    assert '<span style="background-color:#ddebf1">whole</span>' in md
    # A word's own text colour over the block's background.
    assert '<span style="color:#e03e3e;background-color:#ddebf1">own</span>' in md
    assert '## <span style="color:#4d6461">Title</span>' in md


def test_a_block_with_a_stored_yellow_keeps_it() -> None:
    md = _md(_blk("bulletListItem", _txt("item"), backgroundColor="yellow"))
    assert '- <span style="background-color:#fbf3db">item</span>' in md


@needs_pandoc
def test_docx_keeps_yellow_and_block_colours() -> None:
    xml = _docx_xml(_blk("paragraph", _txt("whole "), _txt("own", textColor="red"),
                         backgroundColor="yellow"))
    whole = _run_of(xml, "whole")
    assert 'w:fill="FBF3DB"' in whole and "<w:color" not in whole
    own = _run_of(xml, "own")
    assert '<w:color w:val="E03E3E" />' in own and 'w:fill="FBF3DB"' in own


def test_a_word_with_both_stored_colours_keeps_both() -> None:
    """Text from an older editor can hold both (the live note has red text
    on yellow, in a blue block): both are exported."""
    md = _md(_blk("paragraph", _txt("both", textColor="red", backgroundColor="yellow"),
                  backgroundColor="blue"))
    assert '<span style="color:#e03e3e;background-color:#fbf3db">both</span>' in md
