import asyncio
import json
import logging
import shutil
from importlib.resources import files
from pathlib import Path

import aiosqlite

_LOG = logging.getLogger(__name__)


async def _fk_safe_rebuild(
    conn: aiosqlite.Connection,
    *,
    old_table: str,
    new_table: str,
    create_new_sql: str,
    copy_sql: str,
    recreate_sql: tuple[str, ...] = (),
) -> None:
    """SQLite table rebuild that cannot fire FK cascades on the implicit DROP.

    On SQLite, ``DROP TABLE <parent>`` performs an implicit DELETE of its rows,
    which FIRES foreign-key actions on child tables when ``PRAGMA foreign_keys``
    is ON — e.g. cascade-deleting ``tool_calls`` (ON DELETE CASCADE) or NULLing
    ``messages.run_id`` (ON DELETE SET NULL) when ``runs`` is rebuilt. The
    standard 12-step rebuild must therefore run with enforcement OFF.

    ``PRAGMA foreign_keys`` CANNOT be toggled inside a transaction (it is a
    silent no-op there), so this brackets the BEGIN/COMMIT: OFF is issued
    BEFORE ``BEGIN`` and ON is restored AFTER ``COMMIT``. After committing we
    run ``PRAGMA foreign_key_check`` (which inspects without mutating) and raise
    on any violation, so a genuinely broken rebuild still fails loudly instead
    of leaving dangling references. Callers MUST NOT wrap this in their own
    transaction (the OFF pragma would no-op).
    """
    await conn.execute("PRAGMA foreign_keys = OFF")
    await conn.execute("BEGIN")
    try:
        await conn.execute(create_new_sql)
        await conn.execute(copy_sql)
        await conn.execute(f"DROP TABLE {old_table}")
        await conn.execute(f"ALTER TABLE {new_table} RENAME TO {old_table}")
        for sql in recreate_sql:
            await conn.execute(sql)
        await conn.execute("COMMIT")
    except Exception:
        await conn.execute("ROLLBACK")
        await conn.execute("PRAGMA foreign_keys = ON")
        raise
    async with conn.execute("PRAGMA foreign_key_check") as cur:
        violations = await cur.fetchall()
    await conn.execute("PRAGMA foreign_keys = ON")
    if violations:
        raise RuntimeError(
            f"FK check failed after rebuilding {old_table}: {violations}"
        )


async def _rebuild_papers_table(conn: aiosqlite.Connection) -> None:
    """Rebuild the papers table to add ON DELETE RESTRICT to paper_content_id FK.

    Uses the FK-safe 12-step SQLite rebuild so the implicit DROP can't fire
    foreign-key actions on any (current or future) child of ``papers``.
    """
    await _fk_safe_rebuild(
        conn,
        old_table="papers",
        new_table="papers_new",
        create_new_sql="""
            CREATE TABLE papers_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
                paper_content_id INTEGER NOT NULL
                    REFERENCES paper_content(id) ON DELETE RESTRICT,
                enabled INTEGER NOT NULL DEFAULT 1,
                added_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE (session_id, paper_content_id)
            )
        """,
        copy_sql=(
            "INSERT INTO papers_new "
            "SELECT id, session_id, paper_content_id, enabled, added_at FROM papers"
        ),
    )


async def _rebuild_messages_table(conn: aiosqlite.Connection) -> None:
    """Rebuild the messages table to add REFERENCES runs(id) ON DELETE SET NULL
    to run_id, replacing the bare integer column.
    """
    await _fk_safe_rebuild(
        conn,
        old_table="messages",
        new_table="messages_new",
        create_new_sql="""
            CREATE TABLE messages_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
                content TEXT NOT NULL,
                run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        """,
        copy_sql=(
            "INSERT INTO messages_new "
            "SELECT id, session_id, role, content, run_id, created_at FROM messages"
        ),
    )


async def purge_deleted_sessions(
    conn: aiosqlite.Connection,
    retention_days: int,
    *,
    workspace_dir: Path | None = None,
) -> int:
    """Hard-delete soft-deleted sessions whose tombstone is older than the
    retention window. Cascades the DB rows (papers/messages/runs/tool_calls/
    decks/deck_slides/slide_style_overrides) AND removes each purged session's
    on-disk folder under ``workspace_dir/chat_session/<session_id>/`` when
    ``workspace_dir`` is provided.

    Returns the number of sessions purged. A retention of 0 purges every
    tombstoned session immediately. Requires ``PRAGMA foreign_keys = ON`` for
    the cascade (open_db sets this). Per-folder cleanup is best-effort: a
    missing or locked folder logs a warning and continues with the rest.
    """
    # Capture IDs first so we can remove their folders after the cascade.
    async with conn.execute(
        "SELECT id FROM chat_sessions "
        "WHERE deleted_at IS NOT NULL "
        "AND deleted_at < datetime('now', ?)",
        (f"-{int(retention_days)} days",),
    ) as cur:
        purged_ids = [row[0] for row in await cur.fetchall()]

    if not purged_ids:
        return 0

    del_cur = await conn.execute(
        "DELETE FROM chat_sessions "
        "WHERE deleted_at IS NOT NULL "
        "AND deleted_at < datetime('now', ?)",
        (f"-{int(retention_days)} days",),
    )
    await conn.commit()
    n_purged = (
        del_cur.rowcount if del_cur.rowcount is not None else len(purged_ids)
    )

    # Cascade to disk. Soft-fails per-folder so a missing/locked folder doesn't
    # block the rest. Each folder is workspace_dir/chat_session/<id>/.
    if workspace_dir is not None:
        sessions_root = Path(workspace_dir) / "chat_session"
        for sid in purged_ids:
            folder = sessions_root / str(sid)
            if folder.exists():
                try:
                    await asyncio.to_thread(shutil.rmtree, folder)
                except Exception as exc:  # noqa: BLE001
                    _LOG.warning(
                        "purge_deleted_sessions: failed to remove %s: %r",
                        folder, exc,
                    )
    return n_purged


async def sweep_orphan_session_folders(
    conn: aiosqlite.Connection, workspace_dir: Path
) -> int:
    """Remove ``workspace_dir/chat_session/<id>/`` folders whose id has NO row
    in ``chat_sessions`` (active or tombstoned). Defends against partial-write
    crashes during session creation and pre-fix leaks from before
    ``purge_deleted_sessions`` cascaded to disk.

    Only numeric subdirectories are considered — non-digit names (operator
    scratch like ``scratch/`` or ``tmp_data/``) are left alone. Best-effort
    per-folder: a failure logs and continues.

    Returns the number of folders removed.
    """
    sessions_root = Path(workspace_dir) / "chat_session"
    if not sessions_root.exists():
        return 0
    async with conn.execute("SELECT id FROM chat_sessions") as cur:
        db_ids = {row[0] for row in await cur.fetchall()}
    removed = 0
    for folder in sessions_root.iterdir():
        if not folder.is_dir():
            continue
        if not folder.name.isdigit():
            continue
        if int(folder.name) not in db_ids:
            try:
                await asyncio.to_thread(shutil.rmtree, folder)
                removed += 1
            except Exception as exc:  # noqa: BLE001
                _LOG.warning(
                    "sweep_orphan_session_folders: failed to remove %s: %r",
                    folder, exc,
                )
    return removed


async def _dedupe_implicit_feedback(conn: aiosqlite.Connection) -> None:
    """Plan H2: before schema.sql creates the partial unique index
    ``idx_feedback_implicit_run_trigger``, drop duplicate implicit rows of one
    ``(run_id, trigger)`` in an existing DB, keeping the newest (highest id).
    Idempotent; a no-op on a fresh DB, a DB without ``feedback`` or one that
    already has the index."""
    async with conn.execute(
        "SELECT name FROM sqlite_master WHERE name IN "
        "('feedback', 'idx_feedback_implicit_run_trigger')",
    ) as cur:
        names = {str(r[0]) for r in await cur.fetchall()}
    if "feedback" not in names or "idx_feedback_implicit_run_trigger" in names:
        return
    await conn.execute(
        "DELETE FROM feedback WHERE kind = 'implicit' AND trigger IS NOT NULL "
        "AND id NOT IN (SELECT MAX(id) FROM feedback WHERE kind = 'implicit' "
        "AND trigger IS NOT NULL GROUP BY run_id, trigger)",
    )
    await conn.commit()


# The current held_requests shape (schema.sql), for the CHECK rebuild.
HELD_REQUESTS_DDL = """CREATE TABLE {name} (
    id TEXT PRIMARY KEY,
    created_at TEXT,
    owner_id INTEGER NOT NULL DEFAULT 1,
    caller TEXT,
    kind TEXT,
    destination TEXT,
    text TEXT NOT NULL,
    reason TEXT,
    unattended INTEGER NOT NULL,
    run_id INTEGER,
    session_id INTEGER,
    status TEXT NOT NULL CHECK (status IN ('pending','sending','sent','discarded')),
    sent_text TEXT,
    log_id INTEGER,
    consumed_at TEXT,
    reserved_at TEXT,
    sending_at TEXT
)"""


async def has_table(conn: aiosqlite.Connection, name: str) -> bool:
    """Whether the database has a table (or virtual table) called ``name``."""
    async with conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
    ) as cur:
        return await cur.fetchone() is not None


async def apply_schema(conn: aiosqlite.Connection) -> None:
    sql = (files("paperhub.db") / "schema.sql").read_text(encoding="utf-8")
    await _dedupe_implicit_feedback(conn)
    await conn.executescript(sql)
    # executescript auto-commits; no explicit commit needed here.

    # -----------------------------------------------------------------------
    # Idempotent column-add for chat_sessions.deleted_at (soft-delete
    # tombstone). Pre-existing DBs created before this migration won't have it.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(chat_sessions)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "deleted_at" not in cols:
        await conn.execute("ALTER TABLE chat_sessions ADD COLUMN deleted_at TEXT")
        await conn.commit()

    # -----------------------------------------------------------------------
    # v2.30: Idempotent column-add for chat_sessions.forked_from_session_id
    # (fork lineage — the session a fork was branched FROM). A nullable
    # self-referential FK with ON DELETE SET NULL; SQLite permits adding it via
    # ALTER because the default is NULL. Pre-existing DBs created before the
    # fork feature won't have it.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(chat_sessions)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "forked_from_session_id" not in cols:
        await conn.execute(
            "ALTER TABLE chat_sessions ADD COLUMN forked_from_session_id "
            "INTEGER REFERENCES chat_sessions(id) ON DELETE SET NULL"
        )
        await conn.commit()

    # Plan H2: chat_sessions.forked_from_run_id (the answer a fork branched at;
    # pairs fork siblings for DPO). Nullable FK -> ALTER is allowed.
    async with conn.execute("PRAGMA table_info(chat_sessions)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "forked_from_run_id" not in cols:
        await conn.execute(
            "ALTER TABLE chat_sessions ADD COLUMN forked_from_run_id "
            "INTEGER REFERENCES runs(id) ON DELETE SET NULL"
        )
        await conn.commit()

    # Plan H3: chat_sessions.internal (hidden ideation tracing session).
    async with conn.execute("PRAGMA table_info(chat_sessions)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "internal" not in cols:
        await conn.execute(
            "ALTER TABLE chat_sessions ADD COLUMN internal "
            "INTEGER NOT NULL DEFAULT 0"
        )
        await conn.commit()
    # At most one internal session (guards the create race); after the ALTER
    # so old DBs have the column.
    await conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_sessions_internal "
        "ON chat_sessions(internal) WHERE internal = 1"
    )
    await conn.commit()

    # Plan H3: domains.manual (user-curated domains survive the orphan cleanup).
    async with conn.execute("PRAGMA table_info(domains)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "manual" not in cols:
        await conn.execute(
            "ALTER TABLE domains ADD COLUMN manual INTEGER NOT NULL DEFAULT 0"
        )
        await conn.commit()

    # Plan H3: mechanism_cards.slot (the card cache key covers the prompt slot;
    # cards cached before the column were built by ideation_card/v1).
    async with conn.execute("PRAGMA table_info(mechanism_cards)") as cur:
        card_cols = {row[1] for row in await cur.fetchall()}
    if "slot" not in card_cols:
        await conn.execute(
            "ALTER TABLE mechanism_cards ADD COLUMN slot TEXT NOT NULL "
            "DEFAULT 'ideation_card/v1'"
        )
        await conn.commit()

    # Plan H3: re-queue citation fetches that failed on the old request bug
    # (S2 400 "Unrecognized or unsupported fields: [authors.name]"). New HTTP
    # failures are recorded as ``error:HTTP<status>``, so this label only names
    # pre-fix rows and the delete is effectively one-time.
    await conn.execute(
        "DELETE FROM citation_fetch WHERE status = 'error:HTTPStatusError'"
    )
    await conn.commit()

    # Plan H2: mark review runs stored before ``REVIEW_RUN_JSON`` existed, so a
    # runs count can tell them from chat turns. Idempotent (NULL rows only).
    await conn.execute(
        "UPDATE runs SET routing_decision_json = '{\"intent\": \"feedback_review\"}' "
        "WHERE routing_decision_json IS NULL AND id IN "
        "(SELECT run_id FROM tool_calls WHERE tool = 'feedback:review')"
    )
    await conn.commit()

    # Plan H3: ideas.ever_saved (sticky; feeds the ideation save_rate).
    async with conn.execute("PRAGMA table_info(ideas)") as cur:
        idea_cols = {row[1] for row in await cur.fetchall()}
    if "ever_saved" not in idea_cols:
        await conn.execute(
            "ALTER TABLE ideas ADD COLUMN ever_saved INTEGER NOT NULL DEFAULT 0"
        )
        await conn.execute(
            "UPDATE ideas SET ever_saved = 1 WHERE status IN "
            "('saved','trying','worked','failed') OR prev_status IN "
            "('saved','trying','worked','failed')"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # Idempotent column-add for runs.search_results_json (paper-search cards
    # persisted per turn so they replay cross-device). Pre-existing DBs won't
    # have it.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(runs)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "search_results_json" not in cols:
        await conn.execute("ALTER TABLE runs ADD COLUMN search_results_json TEXT")
        await conn.commit()

    # -----------------------------------------------------------------------
    # F4.5: Idempotent column-add for runs.deck_version_id — records which
    # deck-version snapshot a turn stamped, so per-turn DeckChip cards in
    # the chat replay refer to the version produced by THAT turn (not just
    # the most recent one). NULL for non-slide runs.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(runs)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "deck_version_id" not in cols:
        await conn.execute("ALTER TABLE runs ADD COLUMN deck_version_id TEXT")
        await conn.commit()

    # -----------------------------------------------------------------------
    # F6 grounding: Idempotent column-add for deck_slides.source_sections_json —
    # per-slide source traceback (JSON [{paper_id, section_name, chunk_ids}])
    # resolved from each frame's % cite: marker. Pre-existing decks default to
    # '[]' (ungrounded) until regenerated.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(deck_slides)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "source_sections_json" not in cols:
        await conn.execute(
            "ALTER TABLE deck_slides ADD COLUMN source_sections_json "
            "TEXT NOT NULL DEFAULT '[]'"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # C4: Idempotent column-add migration for paper_content.abstract
    # (pre-existing DBs created before Plan C won't have this column).
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(paper_content)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "abstract" not in cols:
        await conn.execute(
            "ALTER TABLE paper_content ADD COLUMN abstract TEXT NOT NULL DEFAULT ''"
        )
        await conn.commit()
        # Rebuild FTS so the new column is indexed.
        await conn.execute(
            "INSERT INTO paper_content_fts(paper_content_fts) VALUES ('rebuild')"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # v2.10-2: Idempotent column-add for paper_content.sections_json
    # (pre-existing DBs created before this migration won't have the column).
    # Populated at re-ingest time by Plan C v2.10-5's paperhub-reingest CLI;
    # rows that haven't been re-ingested keep NULL.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(paper_content)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "sections_json" not in cols:
        await conn.execute(
            "ALTER TABLE paper_content ADD COLUMN sections_json TEXT"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # F2.1: Idempotent column-add for paper_content.asset_status
    # Tracks the PaperAsset build state for each paper.  Values:
    #   'latex' | 'pymupdf_only' | 'marker_pending' | 'marker_ready' | 'marker_failed'
    # NULL for rows ingested before Plan F2 (treated as "asset not yet built").
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(paper_content)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "asset_status" not in cols:
        await conn.execute(
            "ALTER TABLE paper_content ADD COLUMN asset_status TEXT"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # H0: Idempotent column-add for paper_content.is_private
    # Private-document flag set at upload time (0 = public, 1 = private).
    # Read by H2's export and H3's lock marker. Pre-H0 rows default to 0.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(paper_content)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "is_private" not in cols:
        await conn.execute(
            "ALTER TABLE paper_content ADD COLUMN is_private "
            "INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1))"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # W6-1: Idempotent column-add for chunks.dom_id
    # (pre-existing DBs created before Plan D Wave 6 won't have this column).
    # Populated at re-ingest / sentinel-injection time; rows that haven't been
    # processed keep NULL.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(chunks)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "dom_id" not in cols:
        await conn.execute(
            "ALTER TABLE chunks ADD COLUMN dom_id TEXT"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # A5: Ensure papers.paper_content_id FK has ON DELETE RESTRICT.
    # PRAGMA foreign_key_list returns rows where column 6 is `on_delete`.
    # -----------------------------------------------------------------------
    papers_fk_ok = False
    async with conn.execute("PRAGMA foreign_key_list('papers')") as cur:
        for row in await cur.fetchall():
            # row: (id, seq, table, from, to, on_update, on_delete, match)
            if row[3] == "paper_content_id" and row[6].upper() == "RESTRICT":
                papers_fk_ok = True
    if not papers_fk_ok:
        await _rebuild_papers_table(conn)

    # -----------------------------------------------------------------------
    # A6: Ensure messages.run_id FK references runs(id) ON DELETE SET NULL.
    # -----------------------------------------------------------------------
    messages_fk_ok = False
    async with conn.execute("PRAGMA foreign_key_list('messages')") as cur:
        for row in await cur.fetchall():
            # row: (id, seq, table, from, to, on_update, on_delete, match)
            if row[3] == "run_id" and row[6].upper() == "SET NULL":
                messages_fk_ok = True
    if not messages_fk_ok:
        await _rebuild_messages_table(conn)

    # -----------------------------------------------------------------------
    # v2.17 — memories governance columns (idempotent column-add).
    # status / supersedes / superseded_by support memory lifecycle management.
    # Pre-existing DBs created before Plan E won't have these columns.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(memories)") as cur:
        mem_cols = {r[1] for r in await cur.fetchall()}
    if "status" not in mem_cols:
        await conn.execute(
            "ALTER TABLE memories ADD COLUMN status TEXT NOT NULL DEFAULT 'active' "
            "CHECK (status IN ('active','superseded'))"
        )
    if "supersedes" not in mem_cols:
        await conn.execute(
            "ALTER TABLE memories ADD COLUMN supersedes INTEGER NULL "
            "REFERENCES memories(id) ON DELETE SET NULL"
        )
    if "superseded_by" not in mem_cols:
        await conn.execute(
            "ALTER TABLE memories ADD COLUMN superseded_by INTEGER NULL "
            "REFERENCES memories(id) ON DELETE SET NULL"
        )
    await conn.commit()

    # -----------------------------------------------------------------------
    # F2.1 A1: Idempotent column-add for chunks.match_text
    # Stores a markdown-stripped copy of chunk.text for the Citation Canvas
    # resolver (which matches a plain-text prefix against the PDF text layer).
    # NULL until a later task populates it; existing rows are unaffected.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(chunks)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "match_text" not in cols:
        await conn.execute(
            "ALTER TABLE chunks ADD COLUMN match_text TEXT"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # F2.1 A2': Idempotent column-add for chunks.page (INTEGER) + chunks.bbox
    # (TEXT, JSON [x0,y0,x1,y1]). Marker block-anchored chunks carry their
    # page index + union bbox so the Citation Canvas can draw a GEOMETRIC
    # highlight. NULL for non-Marker (LaTeX / PyMuPDF) chunks — unchanged.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(chunks)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "page" not in cols:
        await conn.execute("ALTER TABLE chunks ADD COLUMN page INTEGER")
        await conn.commit()
    if "bbox" not in cols:
        await conn.execute("ALTER TABLE chunks ADD COLUMN bbox TEXT")
        await conn.commit()

    # -----------------------------------------------------------------------
    # F2.1 A3: Idempotent column-add for paper_content.layout_json (TEXT, JSON
    # list of {kind,label,caption,page,chunk_id}). A per-paper index of figures
    # + tables so the paper_qa subagent can later fetch a floated/mis-filed
    # layout object by its label. Populated by the Marker upgrade path; NULL for
    # non-Marker (LaTeX / PyMuPDF) rows — unchanged.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(paper_content)") as cur:
        cols = {row[1] for row in await cur.fetchall()}
    if "layout_json" not in cols:
        await conn.execute(
            "ALTER TABLE paper_content ADD COLUMN layout_json TEXT"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # decks + deck_slides (v2.18 / v2.21, Plan F): created by schema.sql's
    # CREATE TABLE IF NOT EXISTS. deck_slides holds one row per final frame
    # (frame_tex + opt-in note_text/note_language + PDF page span). Future
    # column-adds go here, mirroring the chat_sessions.deleted_at pattern.
    # -----------------------------------------------------------------------

    # -----------------------------------------------------------------------
    # F4.5 (v2.25): Drop decks.theme + add decks.current_version_id + create
    # slide_style_overrides (§III-7). Idempotent.
    #
    # SQLite < 3.35 cannot DROP COLUMN directly, so we use the table-rebuild
    # pattern — `theme` had a NOT NULL default of 'metropolis', so dropping
    # it silently is safe (preamble is the source of truth in F4.5, resolved
    # via slide_style_overrides -> slide_style_global memory -> default file).
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(decks)") as cur:
        decks_cols = {row[1] for row in await cur.fetchall()}

    if "theme" in decks_cols or "current_version_id" not in decks_cols:
        # FK-safe atomic rebuild — the implicit DROP of `decks` would otherwise
        # cascade-delete its deck_slides children (ON DELETE CASCADE) while
        # foreign_keys is ON; _fk_safe_rebuild brackets that with the pragma OFF
        # and a post-commit foreign_key_check.
        await _fk_safe_rebuild(
            conn,
            old_table="decks",
            new_table="decks_new",
            create_new_sql="""
                CREATE TABLE decks_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id INTEGER NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
                    run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
                    tex_path TEXT NOT NULL,
                    pdf_path TEXT,
                    speaker_notes_json TEXT,
                    plan_json TEXT,
                    page_count INTEGER NOT NULL DEFAULT 0,
                    current_version_id TEXT,
                    contributing_paper_ids_json TEXT NOT NULL DEFAULT '[]',
                    status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','error')),
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                    UNIQUE (session_id)
                )
            """,
            copy_sql=(
                "INSERT INTO decks_new ("
                "id, session_id, run_id, tex_path, pdf_path, speaker_notes_json, "
                "plan_json, page_count, current_version_id, "
                "contributing_paper_ids_json, status, created_at, updated_at) "
                "SELECT id, session_id, run_id, tex_path, pdf_path, speaker_notes_json, "
                "plan_json, page_count, NULL, "
                "contributing_paper_ids_json, status, created_at, updated_at "
                "FROM decks"
            ),
        )

    # -----------------------------------------------------------------------
    # F4.5: memories.metadata column — a JSON blob the style_resolver uses to
    # tag the "remembered global slide style" memory row
    # (``json_extract(metadata, '$.kind') = 'slide_style_global'``). Idempotent
    # column-add; pre-existing DBs created before F4.5 won't have it.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(memories)") as cur:
        mem_cols = {row[1] for row in await cur.fetchall()}
    if "metadata" not in mem_cols:
        await conn.execute("ALTER TABLE memories ADD COLUMN metadata TEXT")
        await conn.commit()

    # Create slide_style_overrides if missing (pre-existing DBs created before
    # F4.5 won't have it; schema.sql will create it on fresh DBs but the
    # explicit guard keeps the migration safe for both paths).
    async with conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name='slide_style_overrides'"
    ) as cur:
        exists = await cur.fetchone()
    if not exists:
        await conn.execute(
            """
            CREATE TABLE slide_style_overrides (
                session_id INTEGER PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
                preamble_tex TEXT NOT NULL,
                source TEXT NOT NULL CHECK (source IN ('user_request','agent_inferred','global_memory_projection')),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
            """
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # Rebuild the FTS index from paper_content if the index is empty
    # but the source table has rows (handles upgrades from pre-FTS schemas).
    # -----------------------------------------------------------------------
    async with conn.execute("SELECT COUNT(*) FROM paper_content") as cur:
        pc_row = await cur.fetchone()
    pc_count: int = int(pc_row[0]) if pc_row is not None else 0
    async with conn.execute("SELECT COUNT(*) FROM paper_content_fts") as cur:
        fts_row = await cur.fetchone()
    fts_count: int = int(fts_row[0]) if fts_row is not None else 0
    if pc_count > 0 and fts_count == 0:
        await conn.execute(
            "INSERT INTO paper_content_fts(paper_content_fts) VALUES ('rebuild')"
        )
        await conn.commit()

    # -----------------------------------------------------------------------
    # A4 / FR-15: Expand runs.status CHECK to include 'interrupted'.
    # Pre-existing DBs have CHECK (status IN ('running','ok','error','cancelled'))
    # — the startup reconciler (A5) needs to write 'interrupted', so the
    # constraint must be widened. Rebuild using the 12-step SQLite pattern.
    # Guard: skip when the DDL already contains 'interrupted'.
    # -----------------------------------------------------------------------
    async with conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='runs'"
    ) as cur:
        runs_ddl_row = await cur.fetchone()
    if runs_ddl_row and "interrupted" not in runs_ddl_row[0]:
        # FK-safe rebuild — `runs` is the PARENT of tool_calls (ON DELETE
        # CASCADE) and messages/decks (ON DELETE SET NULL). The naive DROP-with-
        # foreign_keys-ON cascade-deleted real trace history on a live
        # workspace; _fk_safe_rebuild disables enforcement around the swap and
        # verifies integrity with foreign_key_check afterwards.
        await _fk_safe_rebuild(
            conn,
            old_table="runs",
            new_table="runs_new",
            create_new_sql="""
                CREATE TABLE runs_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id INTEGER NOT NULL
                        REFERENCES chat_sessions(id) ON DELETE CASCADE,
                    routing_decision_json TEXT,
                    search_results_json TEXT,
                    deck_version_id TEXT,
                    started_at TEXT NOT NULL DEFAULT (datetime('now')),
                    finished_at TEXT,
                    status TEXT NOT NULL DEFAULT 'running'
                        CHECK (status IN
                            ('running', 'ok', 'error', 'cancelled', 'interrupted'))
                )
            """,
            copy_sql=(
                "INSERT INTO runs_new "
                "(id, session_id, routing_decision_json, search_results_json, "
                "deck_version_id, started_at, finished_at, status) "
                "SELECT id, session_id, routing_decision_json, search_results_json, "
                "deck_version_id, started_at, finished_at, status FROM runs"
            ),
        )

    # -----------------------------------------------------------------------
    # Plan H4 (additive): agent-flow columns. Placed AFTER the runs rebuild
    # above, whose fixed copy list would otherwise drop them. pending_actions
    # and chunks_fts (+ triggers) come from schema.sql.
    # -----------------------------------------------------------------------
    async with conn.execute("PRAGMA table_info(runs)") as cur:
        run_cols = {row[1] for row in await cur.fetchall()}
    if "mode" not in run_cols:
        await conn.execute(
            "ALTER TABLE runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'pipeline'"
        )
    if "agent_record_json" not in run_cols:
        await conn.execute("ALTER TABLE runs ADD COLUMN agent_record_json TEXT")
    if "approved_held_id" not in run_cols:
        await conn.execute("ALTER TABLE runs ADD COLUMN approved_held_id TEXT")
    async with conn.execute("PRAGMA table_info(chat_sessions)") as cur:
        sess_cols = {row[1] for row in await cur.fetchall()}
    if "auto_approve" not in sess_cols:
        await conn.execute(
            "ALTER TABLE chat_sessions ADD COLUMN auto_approve "
            "INTEGER NOT NULL DEFAULT 0"
        )
    # Plan H5a: "Allow searches in this chat". Existing chats keep asking.
    if "allow_searches" not in sess_cols:
        await conn.execute(
            "ALTER TABLE chat_sessions ADD COLUMN allow_searches "
            "INTEGER NOT NULL DEFAULT 0"
        )
    # Plan H5a: a sent held request's approval is single use.
    async with conn.execute("PRAGMA table_info(held_requests)") as cur:
        held_cols = {row[1] for row in await cur.fetchall()}
    if "consumed_at" not in held_cols:
        await conn.execute("ALTER TABLE held_requests ADD COLUMN consumed_at TEXT")
    if "reserved_at" not in held_cols:
        await conn.execute("ALTER TABLE held_requests ADD COLUMN reserved_at TEXT")
    # H5a wave 3 (FR-02): each trace row names the tool call it belongs to
    # (parallel calls interleave their internal rows). Old rows stay NULL;
    # the timeline groups them by position.
    async with conn.execute("PRAGMA table_info(tool_calls)") as cur:
        tc_cols = {row[1] for row in await cur.fetchall()}
    if "tool_call_id" not in tc_cols:
        await conn.execute("ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT")
    await conn.commit()
    # Plan H5a: the 'sending' status (an unattended resend in flight) needs
    # the CHECK constraint rebuilt; idempotent on the marker.
    async with conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'held_requests'"
    ) as cur:
        held_sql = await cur.fetchone()
    if held_sql is not None and "'sending'" not in str(held_sql[0]):
        keep = ("id, created_at, owner_id, caller, kind, destination, text, reason, "
                "unattended, run_id, session_id, status, sent_text, log_id, "
                "consumed_at, reserved_at")
        await _fk_safe_rebuild(
            conn, old_table="held_requests", new_table="held_requests_new",
            create_new_sql=HELD_REQUESTS_DDL.format(name="held_requests_new"),
            copy_sql=f"INSERT INTO held_requests_new ({keep}) "
                     f"SELECT {keep} FROM held_requests",
        )

    # Backfill chunks_fts when it is empty while chunks is not. An external-
    # content table's own COUNT(*) mirrors the content table, so test the
    # docsize shadow table, which only holds really-indexed rows.
    async with conn.execute("SELECT COUNT(*) FROM chunks") as cur:
        n_chunks = int((await cur.fetchone() or (0,))[0])
    async with conn.execute("SELECT COUNT(*) FROM chunks_fts_docsize") as cur:
        n_indexed = int((await cur.fetchone() or (0,))[0])
    if n_chunks > 0 and n_indexed == 0:
        await conn.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')")
        await conn.commit()

    # Plan H5b.1: owner_id on note tables created before it was added
    # (additive only; CHECK/FK changes need a fresh table).
    for tbl in ("note_blocks", "note_block_history", "note_revisions"):
        async with conn.execute(f"PRAGMA table_info({tbl})") as cur:
            tcols = {row[1] for row in await cur.fetchall()}
        if "owner_id" not in tcols:
            await conn.execute(
                f"ALTER TABLE {tbl} ADD COLUMN owner_id INTEGER NOT NULL DEFAULT 1"
            )
            await conn.commit()

    # Plan H5b.1: a burst's idempotency key and stored result, so a retry
    # after a lost response returns the first result instead of applying
    # the ops twice.
    async with conn.execute("PRAGMA table_info(note_change_sets)") as cur:
        cs_cols = {row[1] for row in await cur.fetchall()}
    if "idempotency_key" not in cs_cols:
        await conn.execute(
            "ALTER TABLE note_change_sets ADD COLUMN idempotency_key TEXT")
    if "result_json" not in cs_cols:
        await conn.execute("ALTER TABLE note_change_sets ADD COLUMN result_json TEXT")
    await conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_note_change_sets_key "
        "ON note_change_sets(note_id, idempotency_key) "
        "WHERE idempotency_key IS NOT NULL")
    await conn.commit()

    # Plan H5b: the hash of a suggestion's block when it was made, so an
    # accept after the user changed the block shows it again (additive).
    async with conn.execute("PRAGMA table_info(note_suggestions)") as cur:
        if "base_hash" not in {row[1] for row in await cur.fetchall()}:
            await conn.execute(
                "ALTER TABLE note_suggestions ADD COLUMN base_hash TEXT")
            await conn.commit()

    # Plan H5b.1: first-contact revision on note_agent_reads (additive).
    async with conn.execute("PRAGMA table_info(note_agent_reads)") as cur:
        if "first_revision" not in {row[1] for row in await cur.fetchall()}:
            await conn.execute(
                "ALTER TABLE note_agent_reads ADD COLUMN first_revision INTEGER")
            await conn.commit()
    await conn.execute(  # the earliest contact an older row knows
        "UPDATE note_agent_reads SET first_revision = revision "
        "WHERE first_revision IS NULL")
    await conn.commit()

    # Plan H5b.1: same backfill for note_blocks_fts (live blocks only).
    async with conn.execute(
        "SELECT COUNT(*) FROM note_blocks WHERE deleted_at IS NULL"
    ) as cur:
        n_blocks = int((await cur.fetchone() or (0,))[0])
    async with conn.execute("SELECT COUNT(*) FROM note_blocks_fts_docsize") as cur:
        n_nb_indexed = int((await cur.fetchone() or (0,))[0])
    if n_blocks > 0 and n_nb_indexed == 0:
        await conn.execute(
            "INSERT INTO note_blocks_fts(rowid, text) "
            "SELECT rowid, text FROM note_blocks WHERE deleted_at IS NULL"
        )
        await conn.commit()

    # Plan H5b.1: a section block's text is its title (searchable); fill the
    # blocks written before that (the FTS update trigger re-indexes them).
    await conn.execute(
        "UPDATE note_blocks SET text = json_extract(payload_json, '$.props.title') "
        "WHERE type = 'section' AND text = '' "
        "AND COALESCE(json_extract(payload_json, '$.props.title'), '') != ''"
    )
    await conn.commit()

    # Plan H5b.1: marks as kind + style. A fresh table gets its default
    # colours filled here; an older one is rebuilt only by the operator
    # (paperhub-migrate-mark-styles, step 1 of reingest_all_papers.ps1),
    # never by the backend starting up on the user's library.
    # H5b.1 drag to note: the note that holds a mark (NULL: its paper's
    # own note, filled by paperhub-backfill-mark-notes).
    if (await has_table(conn, "note_marks")
            and "note_id" not in await _columns(conn, "note_marks")):
        await conn.execute("ALTER TABLE note_marks ADD COLUMN note_id "
                           "INTEGER REFERENCES notes(id)")
        await conn.commit()
    if await note_marks_legacy(conn):
        _LOG.warning("note_marks predates mark styles: run "
                     "`uv run paperhub-migrate-mark-styles` (backend stopped)")
    elif "hex" in await _columns(conn, "mark_colors"):
        from paperhub.notes.mark_colors import DEFAULTS

        await fill_default_colors(conn, DEFAULTS)
        await conn.commit()

    # Plan H2: a pending reviewer item whose run was rated explicitly is
    # resolved (idempotent; a no-op once nothing is pending).
    from paperhub.feedback.repo import resolve_superseded

    await resolve_superseded(conn)


async def reconcile_interrupted_runs(conn: aiosqlite.Connection) -> None:
    """Mark any leftover `running` runs as `interrupted` on startup (FR-15).

    At boot there are no in-flight runs — every run still marked `running` was
    left by a previous process that died. Reconcile in one transaction:

    1. **Pair invariant**: insert an empty assistant placeholder for every
       `running` run whose user message has no paired assistant message yet.
       The NOT EXISTS guard prevents a duplicate if an assistant row already
       exists (idempotent).
    2. **Status**: flip every `running` run to `interrupted` with
       ``finished_at = datetime('now')``.

    Uses INSERT + UPDATE only (no DDL), so this is NOT subject to the
    FK-rebuild hazard and does not need ``PRAGMA foreign_keys = OFF``.
    """
    await conn.execute("BEGIN")
    try:
        # Step 1: pair invariant — give each orphaned running run a placeholder
        # assistant row when it has a user message but no assistant message yet.
        await conn.execute(
            """
            INSERT INTO messages (session_id, run_id, role, content, created_at)
            SELECT m.session_id, m.run_id, 'assistant', '', datetime('now')
            FROM messages m
            JOIN runs r ON r.id = m.run_id
            WHERE r.status = 'running'
              AND m.role = 'user'
              AND NOT EXISTS (
                  SELECT 1 FROM messages a
                  WHERE a.run_id = m.run_id AND a.role = 'assistant'
              )
            """
        )
        # Step 2: flip all running runs to interrupted.
        await conn.execute(
            "UPDATE runs SET status = 'interrupted', finished_at = datetime('now') "
            "WHERE status = 'running'"
        )
        await conn.execute("COMMIT")
    except Exception:
        await conn.execute("ROLLBACK")
        raise


INTERRUPTED_ACTION_ERROR = "interrupted: the server stopped while this action ran"


async def reconcile_claimed_actions(conn: aiosqlite.Connection) -> None:
    """Fail every confirm-tier action still claimed at startup (H4 review
    #11): a claim (``result_json`` set, status ``pending``) whose process
    died would otherwise show `running` forever."""
    await conn.execute(
        "UPDATE pending_actions SET status = 'failed', result_json = ? "
        "WHERE status = 'pending' AND result_json IS NOT NULL",
        (json.dumps({"error": INTERRUPTED_ACTION_ERROR}),),
    )
    await conn.commit()


# Plan H5b.1 (2026-11-19): a mark's kind says WHAT was marked, its style HOW
# it is drawn. The shape note_marks is rebuilt into (schema.sql).
NOTE_MARKS_DDL = """CREATE TABLE {name} (
    id TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL DEFAULT 1,
    paper_content_id INTEGER NOT NULL REFERENCES paper_content(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('text', 'figure', 'equation', 'region')),
    style TEXT CHECK (style IN ('highlight', 'underline', 'wavy', 'bar')),
    color TEXT,
    view TEXT NOT NULL CHECK (view IN ('html', 'pdf')),
    pieces_json TEXT NOT NULL,
    lang TEXT,
    source_ref TEXT,
    section_key TEXT,
    status TEXT NOT NULL DEFAULT 'ok'
        CHECK (status IN ('ok', 'lost', 'partly_lost', 'translation_changed')),
    created_at TEXT NOT NULL,
    deleted_at TEXT,
    note_id INTEGER REFERENCES notes(id)
)"""
_MARK_KEEP = ("id, owner_id, paper_content_id, block_id, color, view, "
              "pieces_json, lang, source_ref, section_key, status, created_at, "
              "deleted_at")
# highlight -> text/highlight (colour kept); quote -> text/underline, no colour.
_KIND_SQL = "CASE WHEN kind IN ('highlight', 'quote') THEN 'text' ELSE kind END"
_STYLE_SQL = ("CASE kind WHEN 'highlight' THEN 'highlight' "
              "WHEN 'quote' THEN 'underline' END")
_COLOR_SQL = "CASE WHEN kind = 'quote' THEN NULL ELSE color END"
_BLOCKS_WHERE = (
    "type = 'paperQuote' "
    "AND json_extract(payload_json, '$.props.kind') IN ('highlight', 'quote')")


async def _columns(conn: aiosqlite.Connection, table: str) -> set[str]:
    async with conn.execute(f"PRAGMA table_info({table})") as cur:
        return {row[1] for row in await cur.fetchall()}


async def _count(conn: aiosqlite.Connection, sql: str) -> int:
    async with conn.execute(sql) as cur:
        return int((await cur.fetchone() or (0,))[0])


async def note_marks_legacy(conn: aiosqlite.Connection) -> bool:
    """Whether note_marks still has the highlight / quote kinds (no style)."""
    return (await has_table(conn, "note_marks")
            and "style" not in await _columns(conn, "note_marks"))


async def migrate_mark_styles(conn: aiosqlite.Connection, *,
                              dry_run: bool = False) -> dict[str, int]:
    """Move marks to kind + style and give the palette hex + order.

    Idempotent; a dry run counts what a real run would change. Returns
    ``{"highlight": n, "quote": n, "blocks": n, "colors": n, "rebuilt": 0|1}``.
    """
    from paperhub.notes.mark_colors import DEFAULTS

    out = {"highlight": 0, "quote": 0, "blocks": 0, "colors": 0, "rebuilt": 0}
    if not await has_table(conn, "note_marks"):
        return out
    legacy = await note_marks_legacy(conn)
    if legacy:
        out["rebuilt"] = 1
        for k in ("highlight", "quote"):
            out[k] = await _count(
                conn, f"SELECT COUNT(*) FROM note_marks WHERE kind = '{k}'")  # noqa: S608
    out["blocks"] = await _count(
        conn, f"SELECT COUNT(*) FROM note_blocks WHERE {_BLOCKS_WHERE}")  # noqa: S608
    cols = await _columns(conn, "mark_colors")
    if "hex" in cols:
        out["colors"] = await _count(
            conn, "SELECT COUNT(*) FROM mark_colors WHERE hex = ''")
    else:
        out["colors"] = await _count(conn, "SELECT COUNT(*) FROM mark_colors")
    if dry_run:
        return out
    if legacy:
        await _fk_safe_rebuild(
            conn, old_table="note_marks", new_table="note_marks_new",
            create_new_sql=NOTE_MARKS_DDL.format(name="note_marks_new"),
            copy_sql=(
                f"INSERT INTO note_marks_new ({_MARK_KEEP}, kind, style) "
                f"SELECT {_MARK_KEEP.replace('color,', f'{_COLOR_SQL},')}, "
                f"{_KIND_SQL}, {_STYLE_SQL} FROM note_marks"),
            recreate_sql=(
                "CREATE INDEX IF NOT EXISTS idx_note_marks_paper "
                "ON note_marks(paper_content_id, deleted_at)",),
        )
    # The marks' note blocks say the same (their props drive the editor).
    await conn.execute(
        "UPDATE note_blocks SET payload_json = json_set(payload_json, "
        "'$.props.style', CASE json_extract(payload_json, '$.props.kind') "
        "WHEN 'highlight' THEN 'highlight' ELSE 'underline' END, "
        "'$.props.color', CASE json_extract(payload_json, '$.props.kind') "
        "WHEN 'quote' THEN NULL "
        "ELSE json_extract(payload_json, '$.props.color') END, "
        f"'$.props.kind', 'text') WHERE {_BLOCKS_WHERE}")  # noqa: S608
    if "hex" not in cols:
        await conn.execute(
            "ALTER TABLE mark_colors ADD COLUMN hex TEXT NOT NULL DEFAULT ''")
    if "sort_order" not in cols:
        await conn.execute("ALTER TABLE mark_colors ADD COLUMN sort_order "
                           "INTEGER NOT NULL DEFAULT 0")
    await fill_default_colors(conn, DEFAULTS)
    await conn.commit()
    return out


async def fill_default_colors(conn: aiosqlite.Connection,
                              defaults: tuple[tuple[str, str, str, str], ...],
                              ) -> None:
    """The default colours' hex and order where not set yet (a no-op write
    once filled)."""
    for i, (key, _name, hex_, _dark) in enumerate(defaults):
        await conn.execute(
            "UPDATE mark_colors SET hex = ?, sort_order = ? "
            "WHERE color = ? AND hex = ''", (hex_, i, key))
