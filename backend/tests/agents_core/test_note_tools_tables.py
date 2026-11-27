"""The core agent reads and writes table blocks (H5b.1 Task 5)."""
from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock

import aiosqlite
import pytest

from paperhub.agents.core.note_tools import register_note_tools
from paperhub.agents.core.tools import (
    ToolContext,
    ToolOutcome,
    ToolRegistry,
    TurnEvidence,
)
from paperhub.llm.adapter import ToolCall
from paperhub.notes.models import table_rows
from paperhub.notes.ops import BlockIn, Op, apply_ops
from paperhub.notes.store import get_or_create_note, list_blocks
from paperhub.tracing.tracer import Tracer

pytestmark = pytest.mark.asyncio

GFM = "| a | b |\n|---|---|\n| 1 | 2 [chunk:5] [chunk:999] |"


def _ctx(conn: aiosqlite.Connection, tracer: Tracer) -> ToolContext:
    async def emit(_n: str, _p: dict[str, Any]) -> None:
        return None
    return ToolContext(
        conn=conn, tracer=tracer, session_id=1, run_id=1, settings=MagicMock(),
        adapter=MagicMock(), emit=emit, enabled_papers=[], history=[], state={})


async def _call(ctx: ToolContext, name: str, **args: Any) -> ToolOutcome:
    reg = ToolRegistry()
    register_note_tools(reg)
    return await reg.run(ctx, ToolCall(id="c1", name=name, arguments=args))


async def _chat_note(conn: aiosqlite.Connection) -> int:
    return (await get_or_create_note(
        conn, target_kind="session", target_id="1", title="New chat",
        session_id=1)).id


def _bold(text: str) -> list[dict[str, Any]]:
    return [{"type": "text", "text": text, "styles": {"bold": True}}]


RICH = {"type": "tableContent", "columnWidths": [None, None], "headerRows": 1,
        "rows": [
            {"cells": ["k", "v"]},
            {"cells": [_bold("ORR"), [
                {"type": "text", "text": "62% ", "styles": {}},
                {"type": "markCite", "props": {"markId": "m1", "text": "src"}}]]},
            {"cells": ["x", "y"]}]}


def _cell_texts(content: Any) -> list[list[str]]:
    return [["".join(r.get("text", "") for r in cell) for cell in row]
            for row in table_rows(content)]


async def test_edit_note_offers_a_table_as_a_gfm_string() -> None:
    reg = ToolRegistry()
    register_note_tools(reg)
    spec = reg.get("edit_note")
    assert "GFM pipe table" in spec.description
    item = spec.parameters["properties"]["ops"]["items"]
    assert item["properties"]["block"]["properties"]["content"] == {
        "type": "string"}


async def test_read_note_shows_a_table_as_gfm(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="user", ops=[
        Op(op="insert", block=BlockIn(type="table", content={
            "type": "tableContent", "columnWidths": [None, None],
            "headerRows": 1, "rows": [{"cells": ["指標", "值"]},
                                      {"cells": [_bold("ORR"), "62%"]}]}))])
    bid = res.applied[0]
    out = await _call(_ctx(migrated_db, fake_tracer), "read_note", note="chat")
    assert (f'<note_block id="{bid}" type="table" author="user">'
            "| 指標 | 值 |\n| --- | --- |\n| ORR | 62% |</note_block>") in out.content


async def test_read_note_marks_a_table_without_a_header_row(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    """GFM always draws its first row as a header: a table with none says
    so (header_row="none"), so the agent reads that row as data."""
    nid = await _chat_note(migrated_db)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="user", ops=[
        Op(op="insert", block=BlockIn(type="table", content={
            "type": "tableContent", "columnWidths": [None, None],
            "headerRows": 0, "rows": [{"cells": ["ORR", "62%"]},
                                      {"cells": ["DCR", "80%"]}]}))])
    bid = res.applied[0]
    out = await _call(_ctx(migrated_db, fake_tracer), "read_note", note="chat")
    assert (f'<note_block id="{bid}" type="table" header_row="none" '
            'author="user">| ORR | 62% |\n| --- | --- |\n| DCR | 80% |'
            "</note_block>") in out.content


async def test_read_note_shows_cell_citations_as_tags(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=RICH))])
    out = await _call(_ctx(migrated_db, fake_tracer), "read_note", note="chat")
    assert '| ORR | 62% <mark_cite mark="m1">src</mark_cite> |' in out.content


async def test_insert_a_gfm_table(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    ctx = _ctx(migrated_db, fake_tracer)
    ctx.evidence = TurnEvidence(chunks={5})
    out = await _call(ctx, "edit_note", note="chat", base_revision=0, ops=[
        {"op": "insert", "block": {"type": "table", "content": GFM}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    assert block.type == "table" and block.author == "ai"
    assert isinstance(block.content, dict) and block.content["headerRows"] == 1
    # An unread citation in a cell is marked, as in a paragraph.
    assert _cell_texts(block.content) == [
        ["a", "b"], ["1", "2 [chunk:5] [unsourced:not_read]"]]
    assert out.record["citations_removed"] == {"chunks": [999]}
    summary = out.record["summary"]
    assert summary["tables_added"] == [{"rows": 2, "cols": 2}]
    assert summary["added"] == 1
    assert out.events[0][1]["summary"] == summary


async def test_tables_added_replayed_from_the_trace(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.api.chat import _side_effects_from_trace

    await _chat_note(migrated_db)
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=0, ops=[
                          {"op": "insert", "block": {"type": "table",
                                                     "content": GFM}}])
    events = await _side_effects_from_trace(migrated_db, 1)
    assert events[0]["data"]["summary"]["tables_added"] == [
        {"rows": 2, "cols": 2}]
    assert events[0]["data"] == out.events[0][1]


async def test_no_tables_added_without_a_table(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    await _chat_note(migrated_db)
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=0, ops=[
                          {"op": "insert", "block": {"type": "paragraph",
                                                     "content": "x"}}])
    assert "tables_added" not in out.record["summary"]


async def test_malformed_gfm_is_rejected_with_its_reason(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=0, ops=[
                          {"op": "insert", "block": {
                              "type": "table", "content": "| a | b |\n| 1 | 2 |"}},
                          {"op": "insert", "block": {
                              "type": "paragraph", "content": "kept"}}])
    data = json.loads(out.content)
    assert data["rejected"][0]["reason"] == "invalid"
    assert data["rejected"][0]["op"] == 0
    assert "delimiter row" in data["rejected"][0]["hint"]
    assert [b.text for b in await list_blocks(migrated_db, nid)] == ["kept"]


async def test_update_keeps_unchanged_cells_runs(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=RICH))])
    bid = res.applied[0]
    ctx = _ctx(migrated_db, fake_tracer)
    await _call(ctx, "read_note", note="chat")
    # The model echoes what it read (the citation tag) and changes one cell.
    out = await _call(ctx, "edit_note", note="chat", base_revision=res.revision,
                      ops=[{"op": "update", "block_id": bid, "block": {
                          "type": "table", "content":
                          "| k | v |\n|---|---|\n"
                          '| ORR | 62% <mark_cite mark="m1">src</mark_cite> |\n'
                          "| x | z |"}}])
    assert not out.record.get("error"), out.content
    assert out.record["applied"] == [bid]
    [block] = await list_blocks(migrated_db, nid)
    rows = table_rows(block.content)  # type: ignore[arg-type]
    assert rows[1][0] == _bold("ORR")
    assert rows[1][1][1]["type"] == "markCite"
    assert rows[1][1][1]["props"]["markId"] == "m1"
    assert _cell_texts(block.content) == [
        ["k", "v"], ["ORR", "62% "], ["x", "z"]]
    assert "tables_added" not in out.record["summary"]
    assert out.record["summary"]["updated"] == 1


async def test_update_of_a_changed_cell_keeps_its_unchanged_runs(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=RICH))])
    bid = res.applied[0]
    ctx = _ctx(migrated_db, fake_tracer)
    out = await _call(ctx, "edit_note", note="chat", base_revision=res.revision,
                      ops=[{"op": "update", "block_id": bid, "block": {
                          "type": "table", "content":
                          "| k | v |\n|---|---|\n| ORR | 64% src |\n| x | y |"}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    cell = table_rows(block.content)[1][1]  # type: ignore[arg-type]
    assert any(r.get("type") == "markCite" for r in cell)
    assert out.record["inline"][0]["block_id"] == bid


# --- review fixes: rows moved / inserted, suggestions ----------------------

def _cite_cell(pre: str) -> list[dict[str, Any]]:
    return [{"type": "text", "text": pre, "styles": {"bold": True}},
            {"type": "text", "text": " ", "styles": {}},
            {"type": "markCite", "props": {"markId": "m1", "text": "Tab 2"}}]


SHIFT = {"type": "tableContent", "columnWidths": [None, None], "headerRows": 1,
         "rows": [{"cells": ["A", _cite_cell("62%")]},
                  {"cells": ["B", "70%"]}]}


async def _agent_table(conn: aiosqlite.Connection,
                       content: dict[str, Any]) -> tuple[int, str, int]:
    nid = await _chat_note(conn)
    res = await apply_ops(conn, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=content))])
    return nid, res.applied[0], res.revision


async def _update(ctx: ToolContext, bid: str, rev: int, gfm: str) -> ToolOutcome:
    out = await _call(ctx, "edit_note", note="chat", base_revision=rev, ops=[
        {"op": "update", "block_id": bid,
         "block": {"type": "table", "content": gfm}}])
    assert not out.record.get("error"), out.content
    return out


def _marks(cell: list[dict[str, Any]]) -> list[str]:
    return [r["props"]["markId"] for r in cell if r.get("type") == "markCite"]


async def test_row_inserted_above_a_rich_row_keeps_it_and_reports_truly(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid, bid, rev = await _agent_table(migrated_db, SHIFT)
    out = await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                        "| C | 55% |\n|---|---|\n| A | 62% Tab 2 |\n| B | 70% |")
    [block] = await list_blocks(migrated_db, nid)
    rows = table_rows(block.content)  # type: ignore[arg-type]
    assert rows[0][1] == [{"type": "text", "text": "55%", "styles": {}}]
    assert rows[1][1] == _cite_cell("62%")
    assert rows[2][0] == [{"type": "text", "text": "B", "styles": {}}]
    inline = out.record.get("inline") or [{"kept": [], "dropped": []}]
    assert all(not e["dropped"] for e in inline)
    assert [d["markId"] for e in inline for d in e["kept"]] == ["m1"]


async def test_new_row_with_the_same_words_gets_no_copied_citation(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid, bid, rev = await _agent_table(migrated_db, SHIFT)
    await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                  "| C | 55% Tab 2 |\n|---|---|\n| A | 62% Tab 2 |\n| B | 70% |")
    [block] = await list_blocks(migrated_db, nid)
    rows = table_rows(block.content)  # type: ignore[arg-type]
    assert rows[0][1] == [{"type": "text", "text": "55% Tab 2", "styles": {}}]
    assert _marks(rows[1][1]) == ["m1"]
    assert sum(len(_marks(c)) for r in rows for c in r) == 1


async def test_removed_row_lets_the_rows_below_keep_their_runs(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    content = {"type": "tableContent", "columnWidths": [None, None],
               "headerRows": 1, "rows": [
                   {"cells": ["k", "v"]}, {"cells": ["gone", "x"]},
                   {"cells": [_bold("ORR"), _cite_cell("62%")]}]}
    nid, bid, rev = await _agent_table(migrated_db, content)
    out = await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                        "| k | v |\n|---|---|\n| ORR | 62% Tab 2 |")
    [block] = await list_blocks(migrated_db, nid)
    rows = table_rows(block.content)  # type: ignore[arg-type]
    assert rows[1] == [_bold("ORR"), _cite_cell("62%")]
    assert all(not e["dropped"] for e in out.record.get("inline") or [])


async def test_removed_cited_row_reports_its_citation_dropped(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid, bid, rev = await _agent_table(migrated_db, SHIFT)
    out = await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                        "| B | 70% |\n|---|---|")
    [block] = await list_blocks(migrated_db, nid)
    assert _cell_texts(block.content) == [["B", "70%"]]
    [entry] = out.record["inline"]
    assert [d["markId"] for d in entry["dropped"]] == ["m1"]


async def test_accepted_suggestion_on_a_user_table_merges_per_cell(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.notes.ops import resolve_suggestion

    nid = await _chat_note(migrated_db)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="user", ops=[
        Op(op="insert", block=BlockIn(type="table", content=RICH))])
    bid = res.applied[0]
    out = await _update(_ctx(migrated_db, fake_tracer), bid, res.revision,
                        "| k | v |\n|---|---|\n| ORR | 62% src |\n| x | z |")
    [sugg] = out.record["suggested"]
    assert out.record["applied"] == []
    await resolve_suggestion(migrated_db, sugg["suggestion_id"], accept=True)
    [block] = await list_blocks(migrated_db, nid)
    rows = table_rows(block.content)  # type: ignore[arg-type]
    assert rows[1][0] == _bold("ORR")
    assert _marks(rows[1][1]) == ["m1"]
    assert _cell_texts(block.content)[2] == ["x", "z"]


# ------------------------------------------------- caption and notes (Task 13)

CAPTIONED = {"caption": 'Rates & "means"', "notes": "ORR, objective response.\n* $p<0.05$"}


async def _captioned(conn: aiosqlite.Connection, actor: Any = "user") -> tuple[int, str, int]:
    nid = await _chat_note(conn)
    res = await apply_ops(conn, nid, base_revision=0, actor=actor, ops=[
        Op(op="insert", block=BlockIn(type="table", props=CAPTIONED, content={
            "type": "tableContent", "columnWidths": [None, None],
            "headerRows": 1, "rows": [{"cells": ["k", "v"]},
                                      {"cells": ["ORR", "62%"]}]}))])
    return nid, res.applied[0], res.revision


async def test_read_note_shows_the_caption_and_the_notes(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.outbound.context import begin_turn, current_private

    _, bid, _ = await _captioned(migrated_db)
    begin_turn()
    out = await _call(_ctx(migrated_db, fake_tracer), "read_note", note="chat")
    assert (f'<note_block id="{bid}" type="table" '
            'caption="Rates &amp; &quot;means&quot;" author="user">'
            "| k | v |\n| --- | --- |\n| ORR | 62% |\n"
            "<table_notes>ORR, objective response.\n* $p&lt;0.05$</table_notes>"
            "</note_block>") in out.content
    # The caption and the notes are note material, private like the cells.
    [item] = [i for i in current_private() if i.kind == "note" and ":block:" in i.ref]
    assert item.text.startswith('Rates & "means"\n| k | v |')
    assert item.text.endswith("* $p<0.05$")


async def test_an_agent_update_keeps_the_caption_and_the_notes(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid, bid, rev = await _captioned(migrated_db, actor="agent")
    out = await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                        "| k | v |\n|---|---|\n| ORR | 70% |")
    assert out.record["applied"] == [bid]
    [block] = await list_blocks(migrated_db, nid)
    assert block.props == CAPTIONED
    assert _cell_texts(block.content)[1] == ["ORR", "70%"]


async def test_notes_echoed_back_in_an_update_set_the_notes(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid, bid, rev = await _captioned(migrated_db, actor="agent")
    out = await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                        "| k | v |\n|---|---|\n| ORR | 62% |\n"
                        "<table_notes>NR, not reached; $p&lt;0.01$</table_notes>")
    assert out.record["applied"] == [bid]
    [block] = await list_blocks(migrated_db, nid)
    assert block.props == {"caption": CAPTIONED["caption"],
                           "notes": "NR, not reached; $p<0.01$"}


# ------------------------------------------------- fix round 1 (Task 13)

async def test_a_changed_notes_on_a_user_table_is_a_suggestion_that_carries_it(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.notes.ops import resolve_suggestion

    nid, bid, rev = await _captioned(migrated_db, actor="user")
    out = await _update(_ctx(migrated_db, fake_tracer), bid, rev,
                        "| k | v |\n|---|---|\n| ORR | 62% |\n"
                        "<table_notes>NR, not reached</table_notes>")
    [sugg] = out.record["suggested"]
    async with migrated_db.execute(
        "SELECT proposed_json FROM note_suggestions WHERE id = ?",
        (sugg["suggestion_id"],),
    ) as cur:
        proposed = json.loads((await cur.fetchone())[0])  # type: ignore[index]
    # The proposal names the new notes (the review shows them changing).
    assert proposed["props"] == {"notes": "NR, not reached"}
    [block] = await list_blocks(migrated_db, nid)
    assert block.props == CAPTIONED  # nothing changes before the accept
    await resolve_suggestion(migrated_db, sugg["suggestion_id"], accept=True)
    [block] = await list_blocks(migrated_db, nid)
    assert block.props == {"caption": CAPTIONED["caption"], "notes": "NR, not reached"}


async def test_two_notes_tags_are_rejected_with_a_clear_reason(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid, bid, rev = await _captioned(migrated_db, actor="agent")
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=rev, ops=[{
                          "op": "update", "block_id": bid, "block": {
                              "type": "table", "content":
                              "| k | v |\n|---|---|\n| ORR | 62% |\n"
                              "<table_notes>a</table_notes>\n"
                              "<table_notes>b</table_notes>"}}])
    data = json.loads(out.content)
    [rej] = data["rejected"]
    assert rej["reason"] == "invalid"
    assert "one <table_notes>" in rej["hint"]
    assert "delimiter" not in rej["hint"] and "cell" not in rej["hint"]
    [block] = await list_blocks(migrated_db, nid)
    assert block.props == CAPTIONED


# ------------------------------------------------- borders (Plan H5b.1)

def _borders(rows: int, preset: str = "paper") -> str:
    from paperhub.notes.table_borders import dump_borders, preset_lines
    return dump_borders(preset_lines(rows, 2, 1, preset))  # type: ignore[arg-type]


async def test_agent_cannot_set_borders(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=0, ops=[
                          {"op": "insert", "block": {
                              "type": "table", "content": GFM,
                              "props": {"borders": _borders(2, "notion")}}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    assert "borders" not in block.props


async def test_agent_update_keeps_or_refits_the_stored_borders(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.notes.table_borders import parse_borders, preset_lines
    nid = await _chat_note(migrated_db)
    custom = _borders(3, "notion").replace('"11"', '"22"', 1)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=RICH,
                                      props={"borders": custom}))])
    bid = res.applied[0]
    ctx = _ctx(migrated_db, fake_tracer)
    out = await _call(ctx, "edit_note", note="chat", base_revision=res.revision, ops=[
        {"op": "update", "block_id": bid, "block": {
            "type": "table",
            "content": "| k | v |\n|---|---|\n| ORR | 70% |\n| x | z |",
            "props": {"borders": _borders(3)}}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    assert block.props["borders"] == custom
    read = await _call(ctx, "read_note", note="chat")
    assert "borders" not in read.content and "preset" not in read.content
    out = await _call(ctx, "edit_note", note="chat",
                      base_revision=res.revision + 1, ops=[
        {"op": "update", "block_id": bid, "block": {
            "type": "table",
            "content": "| k | v |\n|---|---|\n| ORR | 70% |\n| x | z |\n| n | m |"}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    assert parse_borders(block.props["borders"]) == preset_lines(4, 2, 1, "notion")


# ------------------------------------------------- merged cells (H5b.1)

def _mc(content: Any, **props: Any) -> dict[str, Any]:
    return {"type": "tableCell", "props": props,
            "content": content if isinstance(content, list) else
            ([{"type": "text", "text": content, "styles": {}}] if content else [])}


MERGED = {"type": "tableContent", "columnWidths": [None, None, None],
          "headerRows": 2, "rows": [
              {"cells": [_mc("Method", rowspan=2), _mc("成功恢復", colspan=2)]},
              {"cells": [_mc("Roof"), _mc("Tire")]},
              {"cells": [_mc(_bold("GDN")), _mc([
                  {"type": "text", "text": "18 ", "styles": {}},
                  {"type": "markCite", "props": {"markId": "m1", "text": "src"}}]),
                  _mc("17")]},
              {"cells": [_mc("TTT"), _mc("15"), _mc("14")]}]}


async def test_read_note_shows_merge_markers(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=MERGED))])
    out = await _call(_ctx(migrated_db, fake_tracer), "read_note", note="chat")
    assert "| Method | 成功恢復 | < |" in out.content
    assert "| ^ | Roof | Tire |" in out.content


async def test_agent_update_of_one_cell_keeps_merges_runs_and_borders(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.notes.table_borders import Borders, dump_borders, preset_lines
    nid = await _chat_note(migrated_db)
    base = preset_lines(4, 3, 2, "paper")
    custom = dump_borders(Borders("paper", base.h[:3] + ("202",) + base.h[4:], base.v))
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=MERGED,
                                      props={"borders": custom}))])
    bid = res.applied[0]
    ctx = _ctx(migrated_db, fake_tracer)
    out = await _call(ctx, "edit_note", note="chat", base_revision=res.revision, ops=[
        {"op": "update", "block_id": bid, "block": {"type": "table", "content":
         "| Method | 成功恢復 | < |\n| --- | --- | --- |\n| ^ | Roof | Tire |\n"
         '| GDN | 18 <mark_cite mark="m1">src</mark_cite> | 17 |\n'
         "| TTT (ours) | 15 | 14 |"}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    content = block.content
    assert isinstance(content, dict)
    assert content["rows"][0]["cells"][0]["props"]["rowspan"] == 2
    assert content["rows"][0]["cells"][1]["props"]["colspan"] == 2
    assert content["headerRows"] == 2
    rows = table_rows(content)
    assert rows[2][0] == _bold("GDN")
    assert rows[2][1][1]["type"] == "markCite"
    assert _cell_texts(content)[3] == ["TTT (ours)", "15", "14"]
    assert block.props["borders"] == custom


async def test_agent_insert_header_under_a_caret_gets_two_header_rows(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=0, ops=[{"op": "insert", "block": {
                          "type": "table", "content":
                          "| M | S | < |\n| --- | --- | --- |\n| ^ | a | b |\n"
                          "| x | 1 | 2 |"}}])
    assert not out.record.get("error"), out.content
    [block] = await list_blocks(migrated_db, nid)
    assert isinstance(block.content, dict) and block.content["headerRows"] == 2


async def test_a_caret_in_row_one_is_refused_with_a_reason(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    nid = await _chat_note(migrated_db)
    res = await apply_ops(migrated_db, nid, base_revision=0, actor="agent", ops=[
        Op(op="insert", block=BlockIn(type="table", content=RICH))])
    out = await _call(_ctx(migrated_db, fake_tracer), "edit_note", note="chat",
                      base_revision=res.revision, ops=[
                          {"op": "update", "block_id": res.applied[0], "block": {
                              "type": "table",
                              "content": "| ^ | a |\n|---|---|\n| 1 | 2 |"}}])
    assert "row 1, column 1" in out.content
    [block] = await list_blocks(migrated_db, nid)
    assert block.content == RICH


# ------------------------------------------------- cell colours (H5b.1 text colour)

def _cell(text: str, **props: str) -> dict[str, Any]:
    return {"type": "tableCell", "props": dict(props),
            "content": [{"type": "text", "text": text, "styles": {}}]}


COLOURED = {"type": "tableContent", "columnWidths": [None, None], "headerRows": 1,
            "rows": [
                {"cells": [_cell("k", backgroundColor="gray"), _cell("v", backgroundColor="gray")]},
                {"cells": [_cell("A"), _cell("62%", backgroundColor="green")]},
                {"cells": [_cell("B", textColor="red"), _cell("70%")]}]}


def _colours(content: Any) -> list[list[str]]:
    def one(cell: Any) -> str:
        props = cell.get("props") or {} if isinstance(cell, dict) else {}
        bg, fg = props.get("backgroundColor", "default"), props.get("textColor", "default")
        return f"bg:{bg}" if bg != "default" else f"fg:{fg}" if fg != "default" else ""
    return [[one(c) for c in row["cells"]] for row in content["rows"]]


async def test_agent_update_keeps_cell_colours_on_the_cells_it_keeps(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    """Cell colours are stored on the table, like its lines: an agent edit
    (GFM, no colours) leaves each cell its colour; a row it inserts has none,
    a row moved down by it keeps its own; a changed cell keeps its place's."""
    from paperhub.notes.ops import resolve_suggestion

    nid = await _chat_note(migrated_db)
    rev = 0
    for actor in ("agent", "user"):  # applied at once / a suggestion, accepted
        res = await apply_ops(migrated_db, nid, base_revision=rev, actor=actor, ops=[
            Op(op="insert", block=BlockIn(type="table", content=COLOURED))])
        bid = res.applied[0]
        ctx = _ctx(migrated_db, fake_tracer)
        read = await _call(ctx, "read_note", note="chat")
        assert "green" not in read.content and "backgroundColor" not in read.content
        out = await _update(ctx, bid, res.revision,
                            "| k | v |\n|---|---|\n| C | 55% |\n| A | 62% |\n| B | 71% |")
        assert not out.record.get("error"), out.content
        if actor == "user":
            [sugg] = out.record["suggested"]
            await resolve_suggestion(migrated_db, sugg["suggestion_id"], accept=True)
        block = next(b for b in await list_blocks(migrated_db, nid) if b.id == bid)
        assert isinstance(block.content, dict)
        assert _colours(block.content) == [["bg:gray", "bg:gray"], ["", ""],
                                           ["", "bg:green"], ["fg:red", ""]], actor
        rev = (await get_or_create_note(migrated_db, target_kind="session", target_id="1",
                                        title="New chat", session_id=1)).revision


async def test_agent_cannot_set_a_cell_colour(
    migrated_db: aiosqlite.Connection, fake_tracer: Tracer,
) -> None:
    from paperhub.notes.inline_merge import merge_table
    old = COLOURED
    new = {"type": "tableContent", "rows": [
        {"cells": ["k", "v"]},
        {"cells": [_cell("A", backgroundColor="blue"), "62%"]},
        {"cells": ["B", "70%"]}]}
    merged, _ = merge_table(old, new, {})
    assert _colours(merged) == [["bg:gray", "bg:gray"], ["", "bg:green"], ["fg:red", ""]]
