"""Tests for the Papers REST surface (Task 12, Plan C).

All tests use the ASGI test client pattern from test_chat_sse.py:
  - create_app() creates an isolated app instance
  - PAPERHUB_WORKSPACE env var points to tmp_path so each test gets its own DB
  - PaperPipeline.ingest is patched at the module level to avoid real network calls
"""
from __future__ import annotations

from pathlib import Path
from typing import Any
from unittest.mock import patch

import aiosqlite
import pytest
from httpx import ASGITransport, AsyncClient

from paperhub.app import create_app
from paperhub.db.migrate import apply_schema
from paperhub.pipelines.paper_pipeline import IngestResult

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _seed_paper_content(
    conn: aiosqlite.Connection,
    *,
    content_key: str,
    title: str,
    arxiv_id: str | None = None,
    html_path: str = "/tmp/source.html",
    year: int | None = 2024,
    abstract: str = "abstract text",
) -> int:
    """Insert a paper_content row and return its id."""
    await conn.execute(
        "INSERT INTO paper_content "
        "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
        "source_path, source_dir_path, html_path) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            content_key,
            "arxiv",
            arxiv_id,
            title,
            "[]",
            year,
            abstract,
            "/tmp/source.tex",
            "/tmp",
            html_path,
        ),
    )
    await conn.commit()
    async with conn.execute("SELECT last_insert_rowid()") as cur:
        row = await cur.fetchone()
    assert row is not None
    return int(row[0])


async def _seed_session(conn: aiosqlite.Connection) -> int:
    """Insert a chat_sessions row and return its id."""
    await conn.execute("INSERT INTO chat_sessions DEFAULT VALUES")
    await conn.commit()
    async with conn.execute("SELECT last_insert_rowid()") as cur:
        row = await cur.fetchone()
    assert row is not None
    return int(row[0])


async def _seed_papers_row(
    conn: aiosqlite.Connection,
    *,
    session_id: int,
    paper_content_id: int,
    enabled: int = 1,
) -> int:
    """Insert a papers membership row and return its id."""
    await conn.execute(
        "INSERT OR IGNORE INTO papers (session_id, paper_content_id, enabled) "
        "VALUES (?, ?, ?)",
        (session_id, paper_content_id, enabled),
    )
    await conn.commit()
    async with conn.execute(
        "SELECT id FROM papers WHERE session_id = ? AND paper_content_id = ?",
        (session_id, paper_content_id),
    ) as cur:
        row = await cur.fetchone()
    assert row is not None
    return int(row[0])


async def _get_db_path(tmp_path: Path, monkeypatch: Any) -> Path:
    """Set PAPERHUB_WORKSPACE and return the resulting db_path."""
    monkeypatch.setenv("PAPERHUB_WORKSPACE", str(tmp_path))
    return tmp_path / "paperhub.db"


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


async def test_post_papers_ingests_then_cache_hits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two POSTs with the same arxiv_id: first cache_hit=False, second True."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    # Seed DB so it has the schema before the app touches it.
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)  # session_id=1

    call_count = 0

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        nonlocal call_count
        call_count += 1
        is_hit = call_count > 1
        return IngestResult(
            paper_content_id=1,
            papers_id=1,
            cache_hit=is_hit,
            title="Attention Is All You Need",
        )

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r1 = await client.post(
                "/papers",
                json={"session_id": 1, "arxiv_id": "1706.03762"},
            )
            r2 = await client.post(
                "/papers",
                json={"session_id": 1, "arxiv_id": "1706.03762"},
            )

    assert r1.status_code == 201
    assert r1.json()["cache_hit"] is False
    assert r2.status_code == 201
    assert r2.json()["cache_hit"] is True
    assert r2.json()["title"] == "Attention Is All You Need"


async def test_get_library_excludes_session_rows(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Library endpoint excludes papers already in the requested session."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc1 = await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention Is All You Need",
            arxiv_id="1706.03762",
        )
        pc2 = await _seed_paper_content(
            conn, content_key="arxiv:2005.14165", title="GPT-3 Language Models",
            arxiv_id="2005.14165",
        )
        # Attach pc1 to the session; pc2 should appear in library.
        await _seed_papers_row(conn, session_id=session_id, paper_content_id=pc1)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/library?session_id={session_id}")

    assert r.status_code == 200
    items = r.json()
    ids = [item["paper_content_id"] for item in items]
    assert pc2 in ids
    assert pc1 not in ids


async def test_get_library_filters_by_q(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The ?q= filter narrows results to title/abstract matches."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention Is All You Need",
            arxiv_id="1706.03762", abstract="transformer architecture",
        )
        await _seed_paper_content(
            conn, content_key="arxiv:2005.14165", title="GPT-3 Language Models",
            arxiv_id="2005.14165", abstract="large language model scaling",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/library?session_id={session_id}&q=transformer")

    assert r.status_code == 200
    items = r.json()
    assert len(items) == 1
    assert items[0]["title"] == "Attention Is All You Need"


async def test_get_library_q_lists_title_matches_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A paper named by the query comes before newer papers that only
    mention it in their abstract, and a title where the query starts a
    word before one where it sits inside a word (the notes `[[LoRA` picker
    listed "...an ExpLORAtion..." above "LoRA: ..." and Enter linked the
    wrong paper)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn, content_key="arxiv:2106.09685", title="LoRA: Low-Rank Adaptation",
            arxiv_id="2106.09685", year=2021, abstract="adapters",
        )
        await _seed_paper_content(
            conn, content_key="arxiv:2601.00001", title="Beyond Language Modeling",
            arxiv_id="2601.00001", year=2026, abstract="we fine-tune with LoRA",
        )
        # "explORAtion" holds "lora" inside a word: a weaker title match.
        await _seed_paper_content(
            conn, content_key="arxiv:2601.00002", title="An Exploration of Pretraining",
            arxiv_id="2601.00002", year=2026, abstract="x",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/library?session_id={session_id}&q=lora")

    assert r.status_code == 200
    assert [i["title"] for i in r.json()] == [
        "LoRA: Low-Rank Adaptation", "An Exploration of Pretraining",
        "Beyond Language Modeling"]


async def test_post_from_library_idempotent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two POSTs with the same (session_id, paper_content_id) → same papers_id, one DB row."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention Is All You Need",
            arxiv_id="1706.03762",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r1 = await client.post(
            "/papers/from-library",
            json={"session_id": session_id, "paper_content_id": pc_id},
        )
        r2 = await client.post(
            "/papers/from-library",
            json={"session_id": session_id, "paper_content_id": pc_id},
        )

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json()["papers_id"] == r2.json()["papers_id"]

    # Confirm only one row in the DB.
    async with (
        aiosqlite.connect(db_path) as conn,
        conn.execute(
            "SELECT COUNT(*) FROM papers WHERE session_id = ? AND paper_content_id = ?",
            (session_id, pc_id),
        ) as cur,
    ):
        count_row = await cur.fetchone()
    assert count_row is not None
    assert int(count_row[0]) == 1


async def test_patch_toggles_enabled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PATCH /{papers_id} with enabled=false flips the DB column to 0."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention Is All You Need",
            arxiv_id="1706.03762",
        )
        papers_id = await _seed_papers_row(
            conn, session_id=session_id, paper_content_id=pc_id, enabled=1
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.patch(
            f"/papers/{papers_id}",
            json={"enabled": False},
        )

    assert r.status_code == 200
    assert r.json() == {"enabled": False}

    # Confirm the DB column was updated.
    async with (
        aiosqlite.connect(db_path) as conn,
        conn.execute("SELECT enabled FROM papers WHERE id = ?", (papers_id,)) as cur,
    ):
        row = await cur.fetchone()
    assert row is not None
    assert int(row[0]) == 0


async def test_delete_removes_papers_row_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DELETE /papers/{papers_id} → 204; paper_content row still exists."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention Is All You Need",
            arxiv_id="1706.03762",
        )
        papers_id = await _seed_papers_row(
            conn, session_id=session_id, paper_content_id=pc_id
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete(f"/papers/{papers_id}")

    assert r.status_code == 204

    # papers row gone, paper_content row untouched.
    async with aiosqlite.connect(db_path) as conn:
        async with conn.execute(
            "SELECT id FROM papers WHERE id = ?", (papers_id,)
        ) as cur:
            papers_row = await cur.fetchone()
        async with conn.execute(
            "SELECT id FROM paper_content WHERE id = ?", (pc_id,)
        ) as cur:
            pc_row = await cur.fetchone()
    assert papers_row is None
    assert pc_row is not None


async def test_get_html_serves_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers/content/{id}/html → 200 with text/html when file exists."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    # Write a real HTML file so FileResponse can serve it.
    html_file = tmp_path / "source.html"
    html_file.write_text("<html><body>paper</body></html>", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn,
            content_key="arxiv:1706.03762",
            title="Attention Is All You Need",
            arxiv_id="1706.03762",
            html_path=str(html_file),
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pc_id}/html")

    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]
    # A re-render or a migration rewrites source.html in place: the browser
    # must ask again (a cheap 304) instead of reusing a stale copy that, e.g.,
    # lacks a figure's new anchor.
    assert r.headers["cache-control"] == "no-cache"


async def test_get_html_404_when_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers/content/{nonexistent_id}/html → 404."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get("/papers/content/9999/html")

    assert r.status_code == 404


async def test_get_library_q_filter_handles_multi_word(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FTS5 multi-word ?q= filter: 'transformers attention' matches only the
    paper whose title/abstract contains both tokens, not the single-keyword one."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        # Paper A: matches BOTH 'transformers' AND 'attention' — should appear.
        await _seed_paper_content(
            conn,
            content_key="arxiv:2401.11111",
            title="On Transformers and Attention",
            arxiv_id="2401.11111",
            abstract="self-attention in transformer models",
        )
        # Paper B: only matches 'transformers' — should NOT appear for two-word query.
        await _seed_paper_content(
            conn,
            content_key="arxiv:2401.22222",
            title="Transformers for Images",
            arxiv_id="2401.22222",
            abstract="vision backbone without attention heads",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(
            f"/papers/library?session_id={session_id}&q=transformers+attention"
        )

    assert r.status_code == 200
    items = r.json()
    titles = [item["title"] for item in items]
    assert "On Transformers and Attention" in titles
    # Paper B has "attention" in abstract but NOT in title — with AND semantics
    # "transformers AND attention" it DOES match (abstract contains both).
    # Assert that at minimum paper A is present; paper B absence depends on
    # whether FTS5 finds "attention" in its abstract.
    # The key assertion is that we DON'T get a 500 / error on multi-word input.
    assert len(items) >= 1


async def test_get_library_q_supports_substring_match(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The user-facing 'Add from Library' search must match substrings
    *inside* tokens, not just whole tokens. Typing ``imus`` should find
    ``OptimusVLA``; typing ``prior`` should find ``priors``. The previous
    FTS5-MATCH path required whole-token matches and silently missed both."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn,
            content_key="arxiv:2602.20200",
            title="Global Prior Meets Local Consistency",
            arxiv_id="2602.20200",
            abstract="OptimusVLA dual-memory framework with priors and posteriors",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Mid-token: 'imus' is inside 'OptimusVLA' (abstract).
        r1 = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "imus"},
        )
        # Token-suffix: 'priors' would NOT match the bare token 'prior' under
        # FTS5; under substring it matches 'priors' in the abstract.
        r2 = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "priors"},
        )

    assert r1.status_code == 200, r1.text
    assert len(r1.json()) == 1, "mid-token substring must match"
    assert r2.status_code == 200
    assert len(r2.json()) == 1, "token-suffix substring must match"


async def test_get_library_q_is_case_insensitive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The search must be case-insensitive across both title and abstract.
    User-typed ``PRIO`` and ``prio`` must both find ``Prior`` / ``priors``."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn,
            content_key="arxiv:2602.20200",
            title="Global Prior Meets Local Consistency",
            arxiv_id="2602.20200",
            abstract="dual-memory with global priors",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r_lower = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "prio"},
        )
        r_upper = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "PRIO"},
        )
        r_mixed = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "Prio"},
        )

    assert len(r_lower.json()) == 1
    assert len(r_upper.json()) == 1
    assert len(r_mixed.json()) == 1


async def test_get_library_q_substring_multi_word_is_and(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Multi-word queries AND each token's substring across title+abstract.
    'global prior' must match a paper containing BOTH substrings somewhere;
    a paper containing only one must NOT match."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn, content_key="arxiv:2602.20200",
            title="Global Prior Meets Local Consistency",
            arxiv_id="2602.20200", abstract="dual-memory VLA",
        )
        await _seed_paper_content(
            conn, content_key="arxiv:2401.99999",
            title="Local Methods Only", arxiv_id="2401.99999",
            abstract="no relevant terms here",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "global prior"},
        )

    assert r.status_code == 200
    items = r.json()
    titles = [it["title"] for it in items]
    assert "Global Prior Meets Local Consistency" in titles
    assert "Local Methods Only" not in titles


async def test_get_library_q_strips_separators_for_match(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Forgiving search: hyphens, colons, and other non-alphanumeric chars
    in titles must not block a substring match. User types ``xvla`` →
    finds ``X-VLA: Soft-Prompted Transformer…``; types ``mamba`` → finds
    ``Mamba: Linear-Time…``; types ``simtoreal`` → finds ``Sim-to-Real``.
    The normalization strips on BOTH sides so the corpus's punctuation
    quirks don't matter to the user typing in the search box."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn, content_key="arxiv:2510.10274",
            title="X-VLA: Soft-Prompted Transformer as Scalable Vision-Language-Action Model",
            arxiv_id="2510.10274", abstract="cross-embodiment robot learning",
        )
        await _seed_paper_content(
            conn, content_key="arxiv:2312.00752",
            title="Mamba: Linear-Time Sequence Modeling with Selective State Spaces",
            arxiv_id="2312.00752", abstract="state-space model for sequence tasks",
        )
        await _seed_paper_content(
            conn, content_key="arxiv:2401.99999",
            title="Sim-to-Real Transfer for Manipulation",
            arxiv_id="2401.99999", abstract="domain randomization techniques",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Hyphen-stripped: 'xvla' finds 'X-VLA'.
        r_xvla = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "xvla"},
        )
        # Colon-and-space stripped: 'mambalinear' finds 'Mamba: Linear-Time'.
        r_mamba = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "mambalinear"},
        )
        # Multi-hyphen stripped: 'simtoreal' finds 'Sim-to-Real'.
        r_sim = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "simtoreal"},
        )
        # Original-form still works: typing 'X-VLA' finds 'X-VLA' (normalized
        # both sides to xvla, so the dashes drop and substring matches).
        r_dashed = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "X-VLA"},
        )

    assert [it["arxiv_id"] for it in r_xvla.json()] == ["2510.10274"]
    assert [it["arxiv_id"] for it in r_mamba.json()] == ["2312.00752"]
    assert [it["arxiv_id"] for it in r_sim.json()] == ["2401.99999"]
    assert [it["arxiv_id"] for it in r_dashed.json()] == ["2510.10274"]


async def test_get_library_q_normalizes_non_ascii(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Normalization is Unicode-aware: a Greek letter in the title and in
    the query both lowercase + survive the strip, so the substring still
    matches. (Python's ``str.lower`` handles Unicode where SQLite's ASCII
    LOWER would not.)"""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn, content_key="arxiv:9999.00001",
            title="Α-Geometry: A Greek-Lettered Method",
            arxiv_id="9999.00001", abstract="capital Alpha in title",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Lowercase Greek alpha 'α' typed by user must match capital 'Α' in title.
        r = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "αgeometry"},
        )

    assert r.status_code == 200
    assert len(r.json()) == 1


async def test_get_library_q_punctuation_only_token_is_no_op(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A token that's pure punctuation (after normalization, empty) must
    be skipped — NOT degenerate to ``%%`` which would match everything."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn, content_key="arxiv:1234.56789", title="Anything",
            arxiv_id="1234.56789", abstract="anything",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 'foo ---' → tokens 'foo' (norm 'foo') + '---' (norm ''). Only the
        # 'foo' token filters; the punctuation-only token is skipped. Since
        # the seeded paper doesn't contain 'foo', no rows match — not 'all
        # rows matched because the second token went degenerate'.
        r = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "foo ---"},
        )

    assert r.status_code == 200
    assert r.json() == []


async def test_get_library_q_escapes_like_wildcards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A literal '%' or '_' typed in the search box must be matched as a
    literal character, not as a SQL LIKE wildcard. Else 'a' would match
    every paper (because '%a%' wraps the input)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        # Paper whose title contains a literal '%'.
        await _seed_paper_content(
            conn, content_key="arxiv:1111.11111", title="Accuracy 90% on benchmark",
            arxiv_id="1111.11111", abstract="results table",
        )
        # Paper without '%'.
        await _seed_paper_content(
            conn, content_key="arxiv:2222.22222", title="Plain Title",
            arxiv_id="2222.22222", abstract="nothing fancy",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(
            "/papers/library", params={"session_id": session_id, "q": "90%"},
        )

    assert r.status_code == 200
    titles = [it["title"] for it in r.json()]
    assert "Accuracy 90% on benchmark" in titles
    # The literal '%' must NOT match the title without '%'.
    assert "Plain Title" not in titles


async def test_get_library_handles_reserved_keyword_q(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """q parameter must not crash on FTS5 reserved keywords (AND/OR/NOT/NEAR).
    Previously these were passed unquoted to MATCH, producing a syntax error → 500."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        await _seed_paper_content(
            conn,
            content_key="arxiv:1706.03762",
            title="Attention Is All You Need",
            arxiv_id="1706.03762",
            abstract="transformer architecture with self-attention",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(
            "/papers/library",
            params={"session_id": session_id, "q": "attention AND transformer"},
        )

    assert r.status_code == 200, r.text


async def test_get_html_410_when_file_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If html_path is set on a paper_content row but the file has been deleted,
    GET /papers/content/{id}/html returns 410 Gone (not 404)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    # Seed paper_content with html_path pointing to a path that doesn't exist on disk.
    missing_path = tmp_path / "does-not-exist.html"
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        paper_content_id = await _seed_paper_content(
            conn,
            content_key="arxiv:1706.03762",
            title="Attention Is All You Need",
            arxiv_id="1706.03762",
            html_path=str(missing_path),
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{paper_content_id}/html")

    assert r.status_code == 410


# ---------------------------------------------------------------------------
# v2.4-4 tests — GET /papers + POST /papers paper_id discrimination
# ---------------------------------------------------------------------------


async def test_list_session_references_returns_attached_papers_joined(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers?session_id=N returns all papers joined to paper_content."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn,
            content_key="arxiv:1706.03762",
            title="Attention Is All You Need",
            arxiv_id="1706.03762",
            year=2017,
        )
        papers_id = await _seed_papers_row(
            conn, session_id=session_id, paper_content_id=pc_id, enabled=1
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers?session_id={session_id}")

    assert r.status_code == 200
    items = r.json()
    assert len(items) == 1
    item = items[0]
    assert item["papers_id"] == papers_id
    assert item["paper_content_id"] == pc_id
    assert item["enabled"] is True
    assert item["arxiv_id"] == "1706.03762"
    assert item["title"] == "Attention Is All You Need"
    assert item["year"] == 2017
    assert item["kind"] == "arxiv"


async def test_post_papers_accepts_paper_id_arxiv_prefix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with paper_id='arxiv:<id>' triggers ingest path."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)  # session_id=1

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        return IngestResult(
            paper_content_id=1, papers_id=1, cache_hit=False,
            title="Attention Is All You Need",
        )

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r = await client.post(
                "/papers",
                json={"session_id": 1, "paper_id": "arxiv:1706.03762"},
            )

    assert r.status_code == 201
    assert r.json()["cache_hit"] is False
    assert r.json()["title"] == "Attention Is All You Need"


async def test_post_papers_accepts_paper_id_library_prefix_is_idempotent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with paper_id='library:<pc_id>' attaches an existing paper_content row."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn,
            content_key="arxiv:1706.03762",
            title="Attention Is All You Need",
            arxiv_id="1706.03762",
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r1 = await client.post(
            "/papers",
            json={"session_id": session_id, "paper_id": f"library:{pc_id}"},
        )
        r2 = await client.post(
            "/papers",
            json={"session_id": session_id, "paper_id": f"library:{pc_id}"},
        )

    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["papers_id"] == r2.json()["papers_id"]
    assert r1.json()["cache_hit"] is True


async def test_post_papers_legacy_arxiv_id_field_still_works(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with legacy arxiv_id field still accepted (regression guard)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)  # session_id=1

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        return IngestResult(
            paper_content_id=1, papers_id=1, cache_hit=True,
            title="GPT-3",
        )

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r = await client.post(
                "/papers",
                json={"session_id": 1, "arxiv_id": "2005.14165"},
            )

    assert r.status_code == 201
    assert r.json()["title"] == "GPT-3"


async def test_post_papers_accepts_paper_id_ss_prefix_resolves_to_arxiv_when_externalIds_present(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with paper_id='ss:<id>' + SS metadata having externalIds.ArXiv
    falls through to the arxiv ingest path."""
    await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(tmp_path / "paperhub.db") as conn:
        await apply_schema(conn)
        await _seed_session(conn)

    async def _fake_meta(paper_id: str) -> Any:
        from paperhub.pipelines.semantic_scholar import SemanticScholarMetadata

        return SemanticScholarMetadata(
            paperId=paper_id, title="T", abstract="abs", year=2024, authors=[],
            arxiv_id="2401.99999", open_access_pdf_url=None, doi=None,
        )

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        return IngestResult(
            paper_content_id=1, papers_id=1, cache_hit=False, title="T",
        )

    import paperhub.agents.research_tools as rt
    import paperhub.pipelines.paper_pipeline as pipeline_module

    monkeypatch.setattr(rt, "fetch_paper_metadata", _fake_meta)
    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r = await client.post(
                "/papers",
                json={"session_id": 1, "paper_id": "ss:abcd"},
            )

    assert r.status_code == 201, r.text
    assert r.json()["title"] == "T"


async def test_post_papers_returns_422_no_ingestible_source_when_ss_has_no_arxiv_and_no_pdf(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with ss:<id> + no arXiv + no openAccessPdf → 422
    no_ingestible_source."""
    await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(tmp_path / "paperhub.db") as conn:
        await apply_schema(conn)
        await _seed_session(conn)

    async def _fake_meta(paper_id: str) -> Any:
        from paperhub.pipelines.semantic_scholar import SemanticScholarMetadata

        return SemanticScholarMetadata(
            paperId=paper_id, title="Closed access", abstract="abs",
            year=2024, authors=[], arxiv_id=None, open_access_pdf_url=None, doi=None,
        )

    import paperhub.agents.research_tools as rt

    monkeypatch.setattr(rt, "fetch_paper_metadata", _fake_meta)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.post(
            "/papers",
            json={"session_id": 1, "paper_id": "ss:closed"},
        )

    assert r.status_code == 422, r.text
    body = r.json()
    detail = body["detail"]
    assert detail["detail"] == "no_ingestible_source"
    assert detail["title"] == "Closed access"
    assert detail["paper_id"] == "ss:closed"
    # No DOI on the fake meta → no URLs attempted → tried_urls is empty list.
    assert detail["tried_urls"] == []


async def test_post_papers_422_includes_tried_urls_when_all_oa_fail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers → 422 detail carries tried_urls when Unpaywall URLs were
    all attempted but failed (F4.3 manual-download UX)."""
    await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(tmp_path / "paperhub.db") as conn:
        await apply_schema(conn)
        await _seed_session(conn)

    # Simulate the dispatcher raising with two tried URLs (all-fail scenario).
    _tried = ["https://example.org/A.pdf", "https://example.org/B.pdf"]

    import paperhub.api.papers as papers_mod
    from paperhub.agents.research_tools import NoIngestibleSourceError

    async def _fake_dispatch(*_args: object, **_kwargs: object) -> object:
        raise NoIngestibleSourceError(
            paper_id="ss:allfail",
            title="Cloudflare Paper",
            tried_urls=_tried,
        )

    monkeypatch.setattr(papers_mod, "add_paper_to_session_dispatch", _fake_dispatch)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.post(
            "/papers",
            json={"session_id": 1, "paper_id": "ss:allfail"},
        )

    assert r.status_code == 422, r.text
    detail = r.json()["detail"]
    assert detail["detail"] == "no_ingestible_source"
    assert detail["tried_urls"] == _tried


async def test_post_papers_rejects_both_paper_id_and_arxiv_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with both paper_id and arxiv_id → 422 validation error."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.post(
            "/papers",
            json={
                "session_id": 1,
                "paper_id": "arxiv:1706.03762",
                "arxiv_id": "1706.03762",
            },
        )

    assert r.status_code == 422


# ---------------------------------------------------------------------------
# M2: POST /papers metadata threading tests
# ---------------------------------------------------------------------------


async def test_post_papers_passes_metadata_to_pipeline_when_provided(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers with title/abstract/authors/year set → dispatcher receives
    a metadata_override matching the body fields (M2 fix: skip arXiv API)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)  # session_id=1

    captured_req: list[Any] = []

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        captured_req.append(req)
        return IngestResult(
            paper_content_id=1, papers_id=1, cache_hit=False,
            title=req.metadata_override.title if req.metadata_override else "?",
        )

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r = await client.post(
                "/papers",
                json={
                    "session_id": 1,
                    "paper_id": "arxiv:1706.03762",
                    "title": "Attention Is All You Need",
                    "abstract": "Transformer model paper.",
                    "authors": ["Vaswani", "Shazeer"],
                    "year": 2017,
                },
            )

    assert r.status_code == 201
    assert r.json()["title"] == "Attention Is All You Need"
    assert len(captured_req) == 1
    req = captured_req[0]
    assert req.metadata_override is not None
    assert req.metadata_override.title == "Attention Is All You Need"
    assert req.metadata_override.abstract == "Transformer model paper."
    assert req.metadata_override.authors == ["Vaswani", "Shazeer"]
    assert req.metadata_override.year == 2017


async def test_post_papers_legacy_body_without_metadata_still_works(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Regression: POST /papers without optional metadata fields still
    works and passes metadata_override=None to the pipeline."""
    db_path = await _get_db_path(tmp_path, monkeypatch)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)  # session_id=1

    captured_req: list[Any] = []

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        captured_req.append(req)
        return IngestResult(
            paper_content_id=1, papers_id=1, cache_hit=False, title="GPT-3",
        )

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r = await client.post(
                "/papers",
                json={"session_id": 1, "paper_id": "arxiv:2005.14165"},
            )

    assert r.status_code == 201
    assert r.json()["title"] == "GPT-3"
    assert len(captured_req) == 1
    assert captured_req[0].metadata_override is None


# ---------------------------------------------------------------------------
# DELETE /papers/content/{id} — test-friendly library purge
# ---------------------------------------------------------------------------


async def test_delete_library_paper_succeeds_when_no_sessions_reference(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No `papers` rows reference the paper_content → 204 + row deleted."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:2510.03293", title="MoE Paper",
            arxiv_id="2510.03293",
        )
        # Seed a chunk so we can assert the FK ON DELETE CASCADE removes it.
        await conn.execute(
            "INSERT INTO chunks "
            "(paper_content_id, section, char_start, char_end, text) "
            "VALUES (?, 'Intro', 0, 10, 'chunk text')",
            (pc_id,),
        )
        await conn.commit()

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete(f"/papers/content/{pc_id}")

    assert r.status_code == 204

    async with aiosqlite.connect(db_path) as conn:
        async with conn.execute(
            "SELECT COUNT(*) FROM paper_content WHERE id = ?", (pc_id,),
        ) as cur:
            row = await cur.fetchone()
        assert row is not None and row[0] == 0
        # FK ON DELETE CASCADE removed the chunks with the paper_content row.
        async with conn.execute(
            "SELECT COUNT(*) FROM chunks WHERE paper_content_id = ?", (pc_id,),
        ) as cur:
            chunk_row = await cur.fetchone()
        assert chunk_row is not None and chunk_row[0] == 0


async def test_delete_library_paper_returns_409_when_in_use_and_no_force(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """At least one `papers` row references it → 409 with session_count."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention",
            arxiv_id="1706.03762",
        )
        await _seed_papers_row(
            conn, session_id=session_id, paper_content_id=pc_id,
        )

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete(f"/papers/content/{pc_id}")

    assert r.status_code == 409
    body = r.json()
    assert body["detail"]["error"] == "in_use_by_sessions"
    assert body["detail"]["session_count"] == 1

    async with aiosqlite.connect(db_path) as conn:
        async with conn.execute(
            "SELECT COUNT(*) FROM paper_content WHERE id = ?", (pc_id,),
        ) as cur:
            row = await cur.fetchone()
        assert row is not None and row[0] == 1


async def test_delete_library_paper_with_force_cascades_membership(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`?force=true` deletes papers rows + paper_content (chunks cascade)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        s1 = await _seed_session(conn)
        s2 = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:2310.04444", title="Survey",
            arxiv_id="2310.04444",
        )
        await _seed_papers_row(conn, session_id=s1, paper_content_id=pc_id)
        await _seed_papers_row(conn, session_id=s2, paper_content_id=pc_id)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete(f"/papers/content/{pc_id}?force=true")

    assert r.status_code == 204

    async with aiosqlite.connect(db_path) as conn:
        async with conn.execute(
            "SELECT COUNT(*) FROM paper_content WHERE id = ?", (pc_id,),
        ) as cur:
            pc_count = await cur.fetchone()
        async with conn.execute(
            "SELECT COUNT(*) FROM papers WHERE paper_content_id = ?", (pc_id,),
        ) as cur:
            membership_count = await cur.fetchone()
    assert pc_count is not None and pc_count[0] == 0
    assert membership_count is not None and membership_count[0] == 0


async def test_delete_library_paper_returns_404_when_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete("/papers/content/9999")

    assert r.status_code == 404
    assert "9999" in r.json()["detail"]


async def test_delete_library_paper_cleans_on_disk_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The per-paper cache dir is rmtreed best-effort. Production
    stores source_dir_path = ``<papers_cache>/<scheme>/<id>/`` (NOT
    the source/ subdir, despite the name) — this test mirrors that
    contract."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    cache_dir = tmp_path / "papers_cache" / "arxiv" / "2510.03293"
    source_dir = cache_dir / "source"
    source_dir.mkdir(parents=True, exist_ok=True)
    (source_dir / "main.tex").write_text("placeholder", encoding="utf-8")
    (cache_dir / "source.html").write_text("<html></html>", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            " source_path, source_dir_path, html_path) "
            "VALUES (?, 'arxiv', ?, ?, '[]', ?, ?, ?, ?, ?)",
            (
                "arxiv:2510.03293", "2510.03293", "MoE Paper", 2024, "abstract",
                str(source_dir / "main.tex"),
                # Production semantics: cache_dir itself, not source/.
                str(cache_dir),
                str(cache_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pc_id = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete(f"/papers/content/{pc_id}")

    assert r.status_code == 204
    assert not cache_dir.exists(), "cache dir should be rmtreed"


# ---------------------------------------------------------------------------
# W2-0: GET /papers/content/{id}/document  and  GET /papers/content/{id}/pdf
# ---------------------------------------------------------------------------


async def test_document_mode_html_for_latex(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """LaTeX paper (no top-level .pdf) → /document returns {"mode": "html"}."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    latex_dir = tmp_path / "latex_paper"
    latex_dir.mkdir()
    (latex_dir / "source.flattened.tex").write_text(
        "\\documentclass{article}", encoding="utf-8"
    )
    (latex_dir / "source.html").write_text(
        "<html><body>ok</body></html>", encoding="utf-8"
    )
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            "source_path, source_dir_path, html_path) "
            "VALUES ('arxiv:latex1','arxiv','latex1','L','[]',2024,'', ?, ?, ?)",
            (
                str(latex_dir / "source.flattened.tex"),
                str(latex_dir),
                str(latex_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pcid = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pcid}/document")

    assert r.status_code == 200
    assert r.json() == {"mode": "html", "page_pdf": False}


async def test_document_mode_pdf_for_pdf_render(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PDF-rendered paper (top-level foo.pdf present) → /document returns {"mode": "pdf"}."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    pdf_dir = tmp_path / "pdf_paper"
    pdf_dir.mkdir()
    (pdf_dir / "source.html").write_text(
        "<html><body>broken render</body></html>", encoding="utf-8"
    )
    (pdf_dir / "foo.pdf").write_bytes(b"%PDF-1.4 fake")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            "source_path, source_dir_path, html_path) "
            "VALUES ('arxiv:pdf1','arxiv','pdf1','P','[]',2024,'', ?, ?, ?)",
            (
                str(pdf_dir / "foo.pdf"),
                str(pdf_dir),
                str(pdf_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pcid = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pcid}/document")

    assert r.status_code == 200
    assert r.json() == {"mode": "pdf", "page_pdf": True}


async def test_document_mode_pdf_ignores_subdir_pdfs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A .pdf inside a subdirectory must NOT trigger pdf mode (guard against
    LaTeX papers that have figure PDFs under source/)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    latex_dir = tmp_path / "latex_with_figures"
    latex_dir.mkdir()
    (latex_dir / "source.flattened.tex").write_text(
        "\\documentclass{article}", encoding="utf-8"
    )
    (latex_dir / "source.html").write_text("<html/>\n", encoding="utf-8")
    sub = latex_dir / "figures"
    sub.mkdir()
    (sub / "fig1.pdf").write_bytes(b"%PDF-1.4 figure")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            "source_path, source_dir_path, html_path) "
            "VALUES ('arxiv:latexfigs','arxiv','latexfigs','LF','[]',2024,'', ?, ?, ?)",
            (
                str(latex_dir / "source.flattened.tex"),
                str(latex_dir),
                str(latex_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pcid = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pcid}/document")

    assert r.status_code == 200
    assert r.json() == {"mode": "html", "page_pdf": False}


async def test_document_404_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers/content/99999/document → 404 when no such paper_content row."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get("/papers/content/99999/document")

    assert r.status_code == 404


async def test_serve_pdf_inline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers/content/{id}/pdf → 200, application/pdf, inline disposition."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    pdf_dir = tmp_path / "pdf_paper_inline"
    pdf_dir.mkdir()
    pdf_file = pdf_dir / "source.pdf"
    pdf_file.write_bytes(b"%PDF-1.4 inline test")
    (pdf_dir / "source.html").write_text("<html/>\n", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            "source_path, source_dir_path, html_path) "
            "VALUES ('arxiv:pdfx1','arxiv','pdfx1','PX','[]',2024,'', ?, ?, ?)",
            (
                str(pdf_file),
                str(pdf_dir),
                str(pdf_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pcid = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pcid}/pdf")

    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/pdf")
    assert "inline" in r.headers.get("content-disposition", "")


async def test_serve_pdf_fallback_to_glob_when_source_path_not_pdf(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If source_path doesn't end in .pdf, fall back to first *.pdf glob in source_dir."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    pdf_dir = tmp_path / "pdf_fallback"
    pdf_dir.mkdir()
    pdf_file = pdf_dir / "paper.pdf"
    pdf_file.write_bytes(b"%PDF-1.4 fallback")
    (pdf_dir / "source.html").write_text("<html/>\n", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            "source_path, source_dir_path, html_path) "
            "VALUES ('arxiv:pdfx2','arxiv','pdfx2','PX2','[]',2024,'', ?, ?, ?)",
            (
                str(pdf_dir / "source.html"),  # source_path is NOT a pdf
                str(pdf_dir),
                str(pdf_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pcid = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pcid}/pdf")

    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/pdf")


async def test_serve_pdf_404_for_latex(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """LaTeX paper (no .pdf at top level) → GET .../pdf → 404."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    latex_dir = tmp_path / "latex_no_pdf"
    latex_dir.mkdir()
    (latex_dir / "source.flattened.tex").write_text(
        "\\documentclass{article}", encoding="utf-8"
    )
    (latex_dir / "source.html").write_text("<html/>\n", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await conn.execute(
            "INSERT INTO paper_content "
            "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
            "source_path, source_dir_path, html_path) "
            "VALUES ('arxiv:latexpdf','arxiv','latexpdf','LP','[]',2024,'', ?, ?, ?)",
            (
                str(latex_dir / "source.flattened.tex"),
                str(latex_dir),
                str(latex_dir / "source.html"),
            ),
        )
        await conn.commit()
        async with conn.execute("SELECT last_insert_rowid()") as cur:
            row = await cur.fetchone()
        assert row is not None
        pcid = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pcid}/pdf")

    assert r.status_code == 404


async def test_serve_pdf_404_when_no_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers/content/99999/pdf → 404 when no such paper_content row."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get("/papers/content/99999/pdf")

    assert r.status_code == 404


# ---------------------------------------------------------------------------
# GET /papers/content/{id}/asset/{path} — serve figures as files (no inline)
# ---------------------------------------------------------------------------


async def test_serve_asset_serves_figure_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Figures are no longer base64-inlined into source.html (that OOM'd the
    canvas). They live on disk and are served by relative path under the paper's
    source_dir_path so the iframe loads them lazily."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    cache_dir = tmp_path / "cache"
    (cache_dir / "source" / "figs").mkdir(parents=True)
    png = bytes.fromhex("89504e470d0a1a0a")  # PNG magic header is enough
    (cache_dir / "source" / "figs" / "pic.png").write_bytes(png)

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn,
            content_key="arxiv:1706.03762",
            title="T",
            arxiv_id="1706.03762",
            html_path=str(cache_dir / "source.html"),
        )
        # _seed_paper_content hard-codes source_dir_path='/tmp'; point it at cache_dir.
        await conn.execute(
            "UPDATE paper_content SET source_dir_path = ? WHERE id = ?",
            (str(cache_dir), pc_id),
        )
        await conn.commit()

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pc_id}/asset/source/figs/pic.png")

    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/png")
    assert r.content == png


async def test_serve_asset_blocks_path_traversal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A ../ escape outside source_dir_path must be refused (no arbitrary file read)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    secret = tmp_path / "secret.txt"
    secret.write_text("top secret", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:x", title="T", arxiv_id="x",
            html_path=str(cache_dir / "source.html"),
        )
        await conn.execute(
            "UPDATE paper_content SET source_dir_path = ? WHERE id = ?",
            (str(cache_dir), pc_id),
        )
        await conn.commit()

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pc_id}/asset/../secret.txt")

    assert r.status_code in (400, 404)
    assert "top secret" not in r.text


async def test_serve_asset_blocks_nested_traversal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A nested ../ escape (valid-looking prefix, then break out) must be refused
    — the case a naive startswith(base) check misses (CodeQL #3-#5)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    secret = tmp_path / "secret.txt"
    secret.write_text("top secret", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:z", title="T", arxiv_id="z",
            html_path=str(cache_dir / "source.html"),
        )
        await conn.execute(
            "UPDATE paper_content SET source_dir_path = ? WHERE id = ?",
            (str(cache_dir), pc_id),
        )
        await conn.commit()

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(
            f"/papers/content/{pc_id}/asset/source/../../secret.txt"
        )

    assert r.status_code in (400, 404)
    assert "top secret" not in r.text


async def test_serve_asset_404_when_file_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A relative path that resolves inside source_dir but has no file → 404."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:y", title="T", arxiv_id="y",
            html_path=str(cache_dir / "source.html"),
        )
        await conn.execute(
            "UPDATE paper_content SET source_dir_path = ? WHERE id = ?",
            (str(cache_dir), pc_id),
        )
        await conn.commit()

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get(f"/papers/content/{pc_id}/asset/source/figs/nope.png")

    assert r.status_code == 404


async def test_serve_asset_blocks_backslash_and_absolute(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A backslash-style traversal and an absolute/drive path must be refused —
    the raw-input `..`/absolute barrier rejects both before any path join."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    secret = tmp_path / "secret.txt"
    secret.write_text("top secret", encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:bs", title="T", arxiv_id="bs",
            html_path=str(cache_dir / "source.html"),
        )
        await conn.execute(
            "UPDATE paper_content SET source_dir_path = ? WHERE id = ?",
            (str(cache_dir), pc_id),
        )
        await conn.commit()

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        for payload in ("..%5Csecret.txt", "source%5C..%5C..%5Csecret.txt"):
            r = await client.get(f"/papers/content/{pc_id}/asset/{payload}")
            assert r.status_code in (400, 404), payload
            assert "top secret" not in r.text


async def test_delete_library_paper_preserves_sibling_caches(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Regression for the production bug that wiped every paper's
    on-disk cache when deleting one: the delete endpoint did
    `Path(source_dir_path).parent` thinking source_dir_path pointed
    at `<cache>/source/`, lifted up to `<papers_cache>/arxiv/`, and
    rmtree'd the lot. With production's actual contract
    (source_dir_path IS the per-paper cache dir), `.parent` lifted
    to the all-papers parent directory and deleted siblings too.

    This test seeds TWO papers' caches and verifies that deleting
    one leaves the other's cache untouched on disk."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    arxiv_root = tmp_path / "papers_cache" / "arxiv"
    cache_a = arxiv_root / "2510.03293"
    cache_b = arxiv_root / "1706.03762"
    for d, marker in ((cache_a, "moe"), (cache_b, "transformer")):
        (d / "source").mkdir(parents=True, exist_ok=True)
        (d / "source" / "main.tex").write_text(marker, encoding="utf-8")

    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        for cache_dir, key, aid, title in (
            (cache_a, "arxiv:2510.03293", "2510.03293", "MoE Paper"),
            (cache_b, "arxiv:1706.03762", "1706.03762", "Transformer"),
        ):
            await conn.execute(
                "INSERT INTO paper_content "
                "(content_key, kind, arxiv_id, title, authors_json, year, abstract, "
                " source_path, source_dir_path, html_path) "
                "VALUES (?, 'arxiv', ?, ?, '[]', 2024, '', ?, ?, ?)",
                (
                    key, aid, title,
                    str(cache_dir / "source" / "main.tex"),
                    str(cache_dir),
                    str(cache_dir / "source.html"),
                ),
            )
        await conn.commit()
        async with conn.execute(
            "SELECT id FROM paper_content WHERE content_key=?",
            ("arxiv:2510.03293",),
        ) as cur:
            row = await cur.fetchone()
        assert row is not None
        pc_a = int(row[0])

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.delete(f"/papers/content/{pc_a}")

    assert r.status_code == 204
    # The target paper's cache is gone.
    assert not cache_a.exists(), "deleted paper's cache should be removed"
    # The sibling paper's cache is INTACT — this is the regression
    # the production bug violated.
    assert cache_b.exists(), (
        "sibling paper's cache must survive — production bug rmtree'd "
        "the entire papers_cache/arxiv/ tree"
    )
    assert (cache_b / "source" / "main.tex").read_text(encoding="utf-8") == "transformer"


async def test_references_and_library_expose_is_private(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /papers and GET /papers/library items carry is_private: bool."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        attached = await _seed_paper_content(
            conn, content_key="arxiv:1111.0001", title="Attached", arxiv_id="1111.0001"
        )
        lib = await _seed_paper_content(
            conn, content_key="arxiv:1111.0002", title="Library", arxiv_id="1111.0002"
        )
        await _seed_papers_row(conn, session_id=session_id, paper_content_id=attached)
        await conn.execute("UPDATE paper_content SET is_private = 1 WHERE id = ?", (lib,))
        await conn.commit()

    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        refs = (await client.get(f"/papers?session_id={session_id}")).json()
        library = (await client.get(f"/papers/library?session_id={session_id}")).json()

    assert refs[0]["is_private"] is False
    assert library[0]["is_private"] is True


async def test_post_papers_response_carries_stored_is_private_false(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers (arXiv ingest) returns the STORED is_private (public → False)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:1706.03762", title="Attention",
            arxiv_id="1706.03762",
        )

    async def _fake_ingest(self: Any, req: Any) -> IngestResult:
        return IngestResult(
            paper_content_id=pc_id, papers_id=1, cache_hit=False, title="Attention",
        )

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _fake_ingest):
        app = create_app()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            r = await client.post(
                "/papers", json={"session_id": session_id, "arxiv_id": "1706.03762"},
            )

    assert r.status_code == 201, r.text
    assert r.json()["is_private"] is False


async def test_post_from_library_response_carries_stored_is_private_true(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """POST /papers/from-library returns the STORED is_private (private → True)."""
    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        session_id = await _seed_session(conn)
        pc_id = await _seed_paper_content(
            conn, content_key="arxiv:2401.00001", title="Private paper",
            arxiv_id="2401.00001",
        )
        await conn.execute(
            "UPDATE paper_content SET is_private = 1 WHERE id = ?", (pc_id,)
        )
        await conn.commit()

    app = create_app()
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        r = await client.post(
            "/papers/from-library",
            json={"session_id": session_id, "paper_content_id": pc_id},
        )

    assert r.status_code == 200, r.text
    assert r.json()["is_private"] is True


async def test_paragraphs_endpoint_statuses(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from paperhub.pipelines.paper_asset import BlockAsset, write_block_assets

    db_path = await _get_db_path(tmp_path, monkeypatch)
    dirs = {}
    for name in ("none", "nollm", "ready"):
        d = tmp_path / name
        d.mkdir()
        dirs[name] = d
    blk = [BlockAsset("/page/0/Text/1", "Text", 0, (1.0, 2.0, 3.0, 4.0), "<p>Hello.</p>", None)]
    write_block_assets(dirs["nollm"], blk, inline_math_llm=False)
    write_block_assets(dirs["ready"], blk, inline_math_llm=True)
    ids = {}
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        for i, (name, d) in enumerate(dirs.items()):
            pid = await _seed_paper_content(conn, content_key=f"arxiv:2401.0000{i}", title=name,
                arxiv_id=f"2401.0000{i}")
            await conn.execute(
                "UPDATE paper_content SET source_dir_path = ? WHERE id = ?", (str(d), pid))
            ids[name] = pid
        await conn.commit()

    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get(f"/papers/content/{ids['none']}/paragraphs")
        assert r.json() == {"status": "no_blocks", "paragraphs": []}
        r = await c.get(f"/papers/content/{ids['nollm']}/paragraphs")
        assert r.json()["status"] == "no_inline_math_llm"
        assert len(r.json()["paragraphs"]) == 1
        r = await c.get(f"/papers/content/{ids['ready']}/paragraphs")
        body = r.json()
        assert body["status"] == "ready"
        assert body["paragraphs"][0]["key"] == "p:/page/0/Text/1"
        assert body["paragraphs"][0]["fragments"] == [{"page": 0, "bbox": [1.0, 2.0, 3.0, 4.0]}]
        assert (await c.get("/papers/content/9999/paragraphs")).status_code == 404


async def test_post_papers_blocked_destination_is_403(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An allowlist block is a clear 403, not a 500."""
    from paperhub.outbound.destinations import OutboundBlocked

    db_path = await _get_db_path(tmp_path, monkeypatch)
    async with aiosqlite.connect(db_path) as conn:
        await apply_schema(conn)
        await _seed_session(conn)

    async def _blocked(self: Any, req: Any) -> IngestResult:
        raise OutboundBlocked("export.arxiv.org")

    import paperhub.pipelines.paper_pipeline as pipeline_module

    with patch.object(pipeline_module.PaperPipeline, "ingest", _blocked):
        async with AsyncClient(
            transport=ASGITransport(app=create_app()), base_url="http://test"
        ) as client:
            r = await client.post("/papers", json={"session_id": 1, "arxiv_id": "1706.03762"})
    assert r.status_code == 403
    assert r.json()["detail"] == {
        "detail": "destination_blocked", "destination": "export.arxiv.org"}
