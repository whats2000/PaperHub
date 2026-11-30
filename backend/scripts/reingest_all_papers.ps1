# backend/scripts/reingest_all_papers.ps1
# Operator-facing upgrade for papers ALREADY in the library: brings every
# existing paper up to the current pipeline so features added after it was
# ingested work on it too. Backs up workspace/paperhub.db first so a botched
# run can be rolled back by restoring the .bak copy.
#
# Stop the backend first (it holds the DB), run this, then start it again.
#
# Steps (each idempotent, run in order):
#   0. paperhub-apply-schema                 bring the schema up to date (the
#                                             routine the backend runs at start):
#                                             later steps reach tables added since
#                                             (the H5b notes layer); -DryRun names
#                                             the missing tables only
#   1. paperhub-migrate-mark-styles        Plan H5b.1: reading marks as kind + style
#                                             (highlight -> text/highlight, quote ->
#                                             text/underline no colour), palette hex
#   2. paperhub-reingest                      re-chunk with the current chunker
#                                             (spans unchanged: names updated in
#                                             place, chunk ids kept)
#   3. paperhub-repair-layout                 re-point figure/table index entries
#                                             at the paper's current chunks
#   4. paperhub-repair-section-names          rename non-heading section names
#                                             (raw LaTeX macros, PDF fragments) in
#                                             place + in digests / cards / ideas /
#                                             slide grounding
#   5. paperhub-repair-titles                 re-derive auto-picked PDF titles in
#                                             place (journal wordmarks, drop caps),
#                                             carried to FTS / digest / card hash
#   6. paperhub-backfill-assets               build a missing PaperAsset
#                                             (figures / equations / sections)
#   7. paperhub-backfill-assets --blocks-only Plan H1: Marker paragraph layout
#                                             (asset/blocks.json) for PDF papers,
#                                             needed by PDF bilingual reading
#   8. paperhub-backfill-figure-locations     where each figure sits in the reader
#                                             (LaTeX figure environment, PDF bbox),
#                                             commented-out figures dropped, multi-
#                                             panel figures composed, figures Marker
#                                             split joined; needs step 7's blocks
#   9. paperhub-backfill-figure-blocks       figures the HTML reader shows but the
#                                             asset lacks (wrapfigure, a teaser in
#                                             center, strip / listing floats, TikZ,
#                                             a first image commented out) get ids
#                                             after every used number; step 11
#                                             anchors them so they can be marked
# 10. paperhub-backfill-page-pdfs            a page PDF for every paper (LaTeX:
#                                             local pdflatex into asset/paper.pdf,
#                                             arXiv once on failure) and LaTeX
#                                             figures placed on it afresh
#                                             (--replace-places; writes only on change);
#                                             LaTeX papers also keep the compile's .aux
#                                             (label numbers for step 11's references)
# 11. paperhub-rerender-html                 re-render Citation Canvas HTML for
#                                             LaTeX papers with figure anchors and
#                                             the paper's figure numbers (chunks
#                                             untouched; skipped on -DryRun)
# 12. paperhub-reanchor-marks                Plan H5b.1: re-find every reading mark's
#                                             quote in the rendered HTML (after
#                                             step 11), follow renamed sections;
#                                             lost ones stay flagged
# 13. paperhub-backfill-figure-locations     --verify: every figure a [fig:]
#      --verify                               citation can open on (skipped on
#                                             -DryRun; fails on any that cannot)
# 14. paperhub-backfill-page-pdfs --verify   every paper has a page PDF (skipped
#                                             on -DryRun; unplaced figures warn)
# 15. paperhub-backfill-cards                Plan H3: a mechanism card per
#                                             document (digest + card LLM calls),
#                                             read by cross-domain ideation
# 16. paperhub-consolidate-domains           Plan H3: fold near-duplicate domain
#                                             tags, at most two per document
# 17. paperhub-narrow-idea-citations        Plan H3: narrow stored ideas'
#                                             citations to the mechanism's chunks
# 18. paperhub-repair-translations          Plan H1: drop cached translations
#                                             that echo the source or whose PDF
#                                             paragraph changed; merge language-
#                                             label aliases into one cache key
# 19. paperhub-migrate-idea-notes            Plan H5b.1: each idea's ideas.note
#                                             becomes an idea note (column kept)
# 20. paperhub-clear-auto-note-titles        Plan H5b.1: a note title auto-filled
#                                             from its paper / chat / idea is
#                                             cleared (the default shows instead)
# 21. paperhub-clean-empty-chats             Plan H5b.1: chats created just by
#                                             showing them (no messages, papers,
#                                             note text or links, still "New chat")
#                                             are soft-deleted; -DryRun lists them
# 22. paperhub-reconcile-mark-blocks        Plan H5b.1: a mark block whose colour /
#                                             style disagree with its mark row (an
#                                             agent recolour before Task 16) is
#                                             redrawn from the row, a system change
#                                             per note; nothing to redraw, no write
# 23. paperhub-backfill-table-borders   Plan H5b.1: every table without borders gets the Paper preset's lines (what it showed by default)
# 24. paperhub-repair-orphan-marks       Plan H5b.1: a reading mark with no block
#                                             or inline citation in its paper's note
#                                             (its last chip taken out before the
#                                             fix) is soft-deleted; -DryRun lists them
# 25. paperhub-backfill-mark-notes       H5b.1 drag to note: each mark records the
#                                             note that holds it (its paper's own note
#                                             for marks made before); -DryRun counts
# Steps 6-7 need the Marker service (`docker compose up -d marker`) for PDF
# papers; they are sequential and skip papers that already have the output.
#
# Usage:
#   .\scripts\reingest_all_papers.ps1                # full upgrade
#   .\scripts\reingest_all_papers.ps1 -DryRun        # preview only (no mutations)
#   .\scripts\reingest_all_papers.ps1 -SkipRechunk   # skip step 2 (names still repaired
#                                                    # in place; chunk rows and citations kept)
param(
    [switch]$DryRun,
    [switch]$SkipRechunk
)
$ErrorActionPreference = "Stop"

$workspace = (Resolve-Path (Join-Path $PSScriptRoot "..\workspace")).Path
$backend   = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$db        = Join-Path $workspace "paperhub.db"
$dbBak     = Join-Path $workspace "paperhub.db.bak"

if (-not (Test-Path $db)) { Write-Error "No paperhub.db at $db"; exit 1 }

if (-not $DryRun) {
    Write-Host "Backing up workspace/paperhub.db -> paperhub.db.bak..."
    Copy-Item $db $dbBak -Force
}

# CRITICAL: pin PAPERHUB_WORKSPACE to the absolute backend/workspace path so the
# CLIs hit the SAME DB the backend writes to, regardless of where the operator
# invoked this script from. Without this, `load_settings()` defaults to
# ./workspace relative to cwd and silently reports "0 paper(s)".
$env:PAPERHUB_WORKSPACE = $workspace

# Clear stale VIRTUAL_ENV so uv's mismatch WARNING (stderr) isn't promoted to a
# terminating NativeCommandError under ErrorActionPreference='Stop'.
$env:VIRTUAL_ENV = $null

$dry = @()
if ($DryRun) { $dry = @("--dry-run") }

function Invoke-Step([string]$label, [string[]]$cmd) {
    Write-Host "== $label : $($cmd -join ' ') (PAPERHUB_WORKSPACE=$workspace)"
    # --project anchors uv on the backend's pyproject.toml regardless of cwd.
    # The CLIs log to stderr; under 'Stop' PowerShell 5.1 would turn the first
    # log line into a terminating NativeCommandError, so judge by exit code.
    $ErrorActionPreference = "Continue"
    uv run --project $backend @cmd 2>&1 | ForEach-Object { "$_" }
    $ErrorActionPreference = "Stop"
    if ($LASTEXITCODE -ne 0) {
        Write-Error "$label exited $LASTEXITCODE; the DB before this run is at $dbBak"
        exit $LASTEXITCODE
    }
}

Invoke-Step "0/25 schema" (@("paperhub-apply-schema") + $dry)
Invoke-Step "1/25 mark styles" (@("paperhub-migrate-mark-styles") + $dry)
if (-not $SkipRechunk) {
    Invoke-Step "2/25 re-chunk" (@("paperhub-reingest") + $dry)
}
Invoke-Step "3/25 figure/table index" (@("paperhub-repair-layout") + $dry)
Invoke-Step "4/25 section names" (@("paperhub-repair-section-names") + $dry)
Invoke-Step "5/25 PDF titles" (@("paperhub-repair-titles") + $dry)
Invoke-Step "6/25 missing assets" (@("paperhub-backfill-assets") + $dry)
Invoke-Step "7/25 PDF paragraph layout" (@("paperhub-backfill-assets", "--blocks-only") + $dry)
Invoke-Step "8/25 figure locations" (@("paperhub-backfill-figure-locations") + $dry)
Invoke-Step "9/25 markable figures" (@("paperhub-backfill-figure-blocks") + $dry)
Invoke-Step "10/25 page PDFs" (@("paperhub-backfill-page-pdfs", "--replace-places") + $dry)
if (-not $DryRun) { Invoke-Step "11/25 Citation Canvas HTML" @("paperhub-rerender-html") }
Invoke-Step "12/25 note mark anchors" (@("paperhub-reanchor-marks") + $dry)
if (-not $DryRun) { Invoke-Step "13/25 figure citation check" @("paperhub-backfill-figure-locations", "--verify") }
if (-not $DryRun) { Invoke-Step "14/25 page PDF check" @("paperhub-backfill-page-pdfs", "--verify") }
Invoke-Step "15/25 ideation mechanism cards" (@("paperhub-backfill-cards") + $dry)
Invoke-Step "16/25 ideation domain consolidation" (@("paperhub-consolidate-domains") + $dry)
Invoke-Step "17/25 ideation citation narrowing" (@("paperhub-narrow-idea-citations") + $dry)
Invoke-Step "18/25 translation cache repair" (@("paperhub-repair-translations") + $dry)
Invoke-Step "19/25 idea notes into the notes store" (@("paperhub-migrate-idea-notes") + $dry)
Invoke-Step "20/25 auto-filled note titles" (@("paperhub-clear-auto-note-titles") + $dry)
Invoke-Step "21/25 empty chats" (@("paperhub-clean-empty-chats") + $dry)
Invoke-Step "22/25 mark blocks drawn from their marks" (@("paperhub-reconcile-mark-blocks") + $dry)
Invoke-Step "23/25 table borders" (@("paperhub-backfill-table-borders") + $dry)
Invoke-Step "24/25 marks with no place in their note" (@("paperhub-repair-orphan-marks") + $dry)
Invoke-Step "25/25 the note that holds each mark" (@("paperhub-backfill-mark-notes") + $dry)

if ($DryRun) { Write-Host "Done (dry run, nothing changed)." }
else { Write-Host "Done. DB backup at $dbBak (remove it when you've verified the result)." }
