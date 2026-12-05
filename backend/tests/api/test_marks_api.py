from pathlib import Path

import aiosqlite
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from paperhub.app import create_app
from paperhub.db.migrate import apply_schema

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PAPERHUB_PREWARM_MODELS", "0")
    monkeypatch.setenv("PAPERHUB_WORKSPACE", str(tmp_path))
    monkeypatch.setenv("PAPERHUB_BOOT_BANNER", "0")
    async with aiosqlite.connect(tmp_path / "paperhub.db") as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content (id, content_key, kind, arxiv_id, title, "
            "sections_json, source_path, source_dir_path, html_path) "
            "VALUES (1, 'arxiv:1', 'arxiv', '1', 'A Paper', "
            "'[{\"name\": \"Intro\"}]', 's', 'd', 'h')")
        await conn.commit()
    async with AsyncClient(transport=ASGITransport(app=create_app()),
                           base_url="http://test") as c:
        yield c


def _piece(q: str, start: int = 0) -> dict:
    return {"quote": q, "chunk_start": start, "chunk_end": start + len(q),
            "prefix": "", "suffix": ""}


def _body(**kw) -> dict:
    return {"paper_content_id": 1, "kind": "highlight", "color": "green",
            "view": "html", "pieces": [_piece("a key result")],
            "section_key": "Intro", **kw}


async def test_marks_roundtrip_and_saved_to(client: AsyncClient) -> None:
    r = await client.post("/marks", json=_body())
    assert r.status_code == 200, r.text
    out = r.json()
    mark = out["mark"]
    assert out["block"]["id"] == mark["block_id"]
    st = out["saved_to"]
    assert st["paper_title"] == "A Paper" and st["section"] == "Intro"
    assert st["part_index"] == 0 and st["part_count"] == 1
    listed = (await client.get("/marks", params={"paper_content_id": 1})).json()
    assert [m["id"] for m in listed] == [mark["id"]]
    assert listed[0]["part_label"] == "Intro" and listed[0]["note_id"] == st["note_id"]

    assert (await client.post("/marks", json=_body(kind="nonsense"))
            ).status_code == 422
    assert (await client.post("/marks", json=_body(paper_content_id=9))
            ).status_code == 404


async def test_mark_delete_restore_via_api(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body())).json()["mark"]
    mid = mark["id"]
    d = await client.delete(f"/marks/{mid}")
    assert d.status_code == 200 and d.json()["applied"] == [mark["block_id"]]
    assert (await client.get("/marks", params={"paper_content_id": 1})).json() == []
    assert (await client.post(f"/marks/{mid}/restore")).status_code == 200
    assert len((await client.get("/marks", params={"paper_content_id": 1})).json()) == 1
    assert (await client.delete("/marks/mk_nope")).status_code == 404


async def test_deleting_a_deleted_mark_is_a_200_not_a_409(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body())).json()["mark"]
    first = await client.delete(f"/marks/{mark['id']}")
    again = await client.delete(f"/marks/{mark['id']}")
    assert again.status_code == 200
    assert again.json()["applied"] == [mark["block_id"]]
    assert again.json()["revision"] == first.json()["revision"]
    assert again.json()["change_set_id"] is None


async def test_pieces_erase_restore_split(client: AsyncClient) -> None:
    mid = (await client.post("/marks", json=_body())).json()["mark"]["id"]
    joined = await client.post("/marks", json=_body(
        join_to=mid, pieces=[_piece("second", 50)]))
    assert joined.status_code == 200 and len(joined.json()["mark"]["pieces"]) == 2
    e = await client.delete(f"/marks/{mid}/pieces/0")
    assert e.status_code == 200 and e.json()["pieces"][0]["erased"] is True
    r = await client.post(f"/marks/{mid}/pieces/0/restore")
    assert "erased" not in r.json()["pieces"][0]
    assert (await client.delete(f"/marks/{mid}/pieces/7")).status_code == 422
    s = await client.post(f"/marks/{mid}/split")
    assert s.status_code == 200 and s.json()["id"] != mid
    # The original as it now is, so the reader needn't guess what moved.
    orig = s.json()["original"]
    assert orig["id"] == mid and orig["pieces"][1]["removed"] is True
    # One live piece left: the mark's state (a stale view), a conflict.
    assert (await client.post(f"/marks/{mid}/split")).status_code == 409


async def test_colors_patch(client: AsyncClient) -> None:
    cols = (await client.get("/marks/colors")).json()
    assert [c["color"] for c in cols] == ["green", "blue", "pink", "purple"]
    assert cols[0]["name"] == "Key result" and cols[0]["visible"] is True
    r = await client.patch("/marks/colors/green",
                           json={"name": "Result", "visible": False})
    assert r.status_code == 200
    assert (r.json()[0]["name"], r.json()[0]["visible"]) == ("Result", False)
    assert (await client.patch("/marks/colors/red", json={"name": "x"})
            ).status_code == 404


async def test_custom_colour_lifecycle(client: AsyncClient) -> None:
    r = await client.post("/marks/colors", json={"hex": "#1f8a8a", "name": ""})
    assert r.status_code == 422  # a label is required
    r = await client.post("/marks/colors", json={"hex": "#fde047", "name": "Y"})
    assert r.status_code == 422 and "yellow" in r.json()["detail"]
    r = await client.post("/marks/colors",
                          json={"hex": "#1f8a8a", "name": "To verify"})
    assert r.status_code == 200
    new = r.json()[-1]
    assert new["name"] == "To verify" and new["builtin"] is False
    order = [new["color"], "green", "blue", "pink", "purple"]
    r = await client.put("/marks/colors/order", json={"order": order})
    assert [c["color"] for c in r.json()] == order
    r = await client.delete(f"/marks/colors/{new['color']}")
    assert r.status_code == 200 and len(r.json()) == 4
    assert (await client.delete("/marks/colors/green")).status_code == 422


async def test_unexpected_store_error_is_a_500(
    client: AsyncClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    import paperhub.notes.marks as marks_mod

    def boom(*_a: object, **_k: object) -> None:
        raise RuntimeError("library bug")

    monkeypatch.setattr(marks_mod, "_validate", boom)
    async with AsyncClient(
        transport=ASGITransport(app=create_app(), raise_app_exceptions=False),
        base_url="http://test",
    ) as c:
        assert (await c.post("/marks", json=_body())).status_code == 500


async def test_short_mark_lands_as_an_inline_citation_and_undo_redo(
        client: AsyncClient) -> None:
    """[user, 2026-11-21] A short quote: an inline citation at the caret;
    Undo of its creation removes the chip, Redo puts it back."""
    r = await client.post("/marks", json=_body(
        pieces=[_piece("62%")], cite_at={"block_id": None, "offset": None}))
    assert r.status_code == 200, r.text
    out = r.json()
    mark, cite = out["mark"], out["cite"]
    assert out["block"] is None and cite["new_block"] is True
    assert mark["cite_block_id"] == cite["block_id"]
    assert mark["block_props"]["markId"] == mark["id"]
    r = await client.delete(f"/marks/{mark['id']}", params={
        "remove_cite": "true", "drop_block": cite["block_id"]})
    assert r.status_code == 200, r.text
    assert (await client.get("/marks", params={"paper_content_id": 1})
            ).json() == []
    r = await client.post(f"/marks/{mark['id']}/restore", json={
        "cite_at": {"block_id": cite["block_id"], "offset": 0}})
    assert r.status_code == 200, r.text
    [back] = (await client.get("/marks", params={"paper_content_id": 1})).json()
    assert back["cite_block_id"] == cite["block_id"]
    # A plain restore (no body) still works.
    await client.delete(f"/marks/{mark['id']}")
    assert (await client.post(f"/marks/{mark['id']}/restore")).status_code == 200


async def test_restyle_via_api(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body(kind="text", style="underline"))
            ).json()["mark"]
    url = f"/marks/{mark['id']}"
    r = await client.patch(url, json={"style": "wavy", "color": "blue"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["mark"]["style"], out["mark"]["color"]) == ("wavy", "blue")
    assert out["mark"]["block_props"]["color"] == "blue"
    assert out["redrawn"][0]["blocks"] == [mark["block_id"]]
    # null is a colour (none); a field not sent keeps its value.
    r = await client.patch(url, json={"color": None})
    assert (r.json()["mark"]["style"], r.json()["mark"]["color"]) == ("wavy", None)
    r = await client.patch(url, json={"style": "bar"})
    assert (r.json()["mark"]["style"], r.json()["mark"]["color"]) == ("bar", None)
    listed = (await client.get("/marks", params={"paper_content_id": 1})).json()
    assert (listed[0]["style"], listed[0]["color"]) == ("bar", None)


async def test_restyle_refusals_via_api(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body())).json()["mark"]
    url = f"/marks/{mark['id']}"
    assert (await client.patch(url, json={"color": None})).status_code == 422
    assert (await client.patch(url, json={"color": "teal"})).status_code == 422
    assert (await client.patch(url, json={})).status_code == 422
    assert (await client.patch(url, json={"colour": "blue"})).status_code == 422
    assert (await client.patch("/marks/mk_nope", json={"color": "blue"})
            ).status_code == 404
    await client.delete(url)
    assert (await client.patch(url, json={"color": "blue"})).status_code == 409


async def test_the_palette_route_is_not_taken_for_a_mark(client: AsyncClient) -> None:
    r = await client.patch("/marks/colors/green", json={"name": "Finding"})
    assert r.status_code == 200
    assert next(c for c in r.json() if c["color"] == "green")["name"] == "Finding"



async def test_moving_a_translation_mark_via_api(client: AsyncClient, tmp_path: Path) -> None:
    async with aiosqlite.connect(tmp_path / "paperhub.db") as conn:
        await conn.execute(
            "INSERT INTO translations (paper_content_id, block_key, language, "
            "source_hash, memory_hash, text, model) VALUES "
            "(1, 'h:0', '繁體中文', 'h2', 'm', '那隻貓待著。', 'x')")
        await conn.commit()
    piece = {**_piece("貓坐著"), "orig": "The cat sat.", "lang": "繁體中文", "source_ref": "h:0"}
    mark = (await client.post("/marks", json=_body(
        pieces=[piece], lang="繁體中文", source_ref="h:0"))).json()["mark"]
    now = {"quote": "那隻貓", "tr_start": 0, "tr_end": 3, "tr_prefix": "", "tr_suffix": "待著"}
    r = await client.put(f"/marks/{mark['id']}/translation-words", json={"now": now})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["status"] == "ok" and out["pieces"][0]["tr_now"]["hash"] == "h2"
    # One look: the block shows the words the mark is on now.
    assert out["block_props"]["quote"] == "那隻貓"
    bad =await client.put(f"/marks/{mark['id']}/translation-words",
                           json={"now": {**now, "quote": "狗"}})
    assert bad.status_code == 422
    # 復原 to words no longer there: back on its own words, not a 422.
    undone = await client.put(f"/marks/{mark['id']}/translation-words",
                              json={"now": {**now, "quote": "狗"}, "undo": True})
    assert undone.status_code == 200 and "tr_now" not in undone.json()["pieces"][0]
    back = await client.put(f"/marks/{mark['id']}/translation-words", json={"now": None})
    assert back.status_code == 200 and back.json()["status"] == "translation_changed"
    assert (await client.put("/marks/mk_nope/translation-words", json={"now": None})).status_code == 404
    # Deleted, its block still shown elsewhere: revive_on a block that does
    # not show it is refused; the undo field is accepted.
    await client.delete(f"/marks/{mark['id']}")
    refused = await client.put(f"/marks/{mark['id']}/translation-words",
                               json={"now": now, "revive_on": "b_nope"})
    assert refused.status_code == 409
    gone = await client.put(f"/marks/{mark['id']}/translation-words", json={"now": now})
    assert gone.status_code == 409


async def test_one_mark_deleted_too(client: AsyncClient) -> None:
    piece = {**_piece("貓坐著"), "orig": "The cat sat.", "lang": "繁體中文", "source_ref": "h:4"}
    mark = (await client.post("/marks", json=_body(
        pieces=[piece], lang="繁體中文", source_ref="h:4"))).json()["mark"]
    got = await client.get(f"/marks/{mark['id']}")
    assert got.status_code == 200 and got.json()["deleted_at"] is None
    await client.delete(f"/marks/{mark['id']}")
    gone = await client.get(f"/marks/{mark['id']}")
    assert gone.status_code == 200 and gone.json()["deleted_at"] is not None
    assert gone.json()["source_ref"] == mark["source_ref"]
    assert (await client.get("/marks/mk_nope")).status_code == 404


async def test_putting_a_mark_back_on_the_papers_own_words(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body(pieces=[_piece("hello")]))).json()["mark"]
    await client.delete(f"/marks/{mark['id']}")
    refused = await client.put(f"/marks/{mark['id']}/words", json={"pieces": [_piece("hi")], "revive_on": "b_nope"})
    assert refused.status_code == 409
    gone = await client.put(f"/marks/{mark['id']}/words", json={"pieces": [_piece("hi")]})
    assert gone.status_code == 409
    assert (await client.put("/marks/mk_nope/words", json={"pieces": [_piece("hi")]})).status_code == 404


async def test_a_move_says_what_the_mark_was_just_before(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body(pieces=[_piece("hello")]))).json()["mark"]
    new = {**_piece("hi"), "chunk_start": 0}
    out = (await client.put(f"/marks/{mark['id']}/words", json={"pieces": [new]})).json()
    assert out["prior"]["pieces"][0]["quote"] == "hello" and out["prior"]["status"] == "ok"
    assert "revived_from" not in out


async def test_a_move_of_a_deleted_mark_says_when_it_was_deleted(client: AsyncClient) -> None:
    mark = (await client.post("/marks", json=_body(pieces=[_piece("hello")]))).json()["mark"]
    out = (await client.put(f"/marks/{mark['id']}/words", json={"pieces": [_piece("hi")]})).json()
    assert out["prior"]["deleted_at"] is None
    bad = await client.put(f"/marks/{mark['id']}/words",
                           json={"pieces": [_piece("hi")], "delete_onto": "b_x", "deleted_at": "yesterday"})
    assert bad.status_code in (400, 422)
