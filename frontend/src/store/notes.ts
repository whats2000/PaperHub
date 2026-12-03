/** Notes (Plan H5b.1): loaded notes, the local edit queue and its sync.
 *
 * Edits apply to the local copy at once and are sent as one `postNoteOps`
 * per typing burst (600 ms quiet). Every result's `revision` becomes the base
 * of the next burst: the server rejects an op on a block changed after the
 * caller's base by anyone, so a stale base would reject our own edits.
 *
 * Nothing the user typed is dropped on the way:
 * - a burst whose request failed (network, 5xx, a lost response) is resent
 *   as-is under the same idempotency key, ahead of anything typed since,
 *   with backoff ("Not saved — retrying"); the server applies a key once;
 * - a burst the server refused (4xx) is dropped and the saved version shown,
 *   with every edit queued since re-applied on top;
 * - a conflicted block is replaced by the server's version; edits queued
 *   beside it stay (re-anchored when their anchor is gone).
 */
import { toast } from "sonner";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import {
  ApiError,
  createNoteComment,
  createNoteForTarget,
  getNote,
  getNoteForTarget,
  getPaperInfo,
  listMarkColors,
  postNoteOps,
  replyToNoteComment,
  resolveSuggestion as postSuggestionDecision,
  patchNoteTitle,
  setNoteCommentStatus,
} from "@/lib/api";
import { isNoteColor, type PickedColor } from "@/components/notes/noteColors";
import { PRESETS, type Preset } from "@/components/notes/tableBorders";
import i18n from "@/lib/i18n";
import { applyOpsLocally, blockText } from "@/lib/notes/ops";
import { MARK_TYPES } from "@/lib/marks/blockTypes";
import type {
  ApplyResult,
  MarkLook,
  Note,
  NoteBlock,
  NoteBlockIn,
  NoteComment,
  NoteCommentStatus,
  NoteDetail,
  NoteOp,
  NoteSuggestion,
  NoteTargetKind,
  RejectedOp,
} from "@/types/notes";

export const FLUSH_DELAY_MS = 600;

/** Waits before each retry of a burst the server could not take. */
export const RETRY_DELAYS_MS = [1000, 2000, 5000, 10000] as const;

export interface NoteState {
  note: Note;
  blocks: NoteBlock[];
  suggestions: NoteSuggestion[];
  comments: NoteComment[];
  /** The base revision of the next burst (the last result's revision). */
  revision: number;
  /** How many live chats the note is linked to (unknown until loaded). */
  sharedBy?: number;
  /** The title shown when the note's own is empty (the target's title). */
  defaultTitle?: string;
}

/** An edit one editor made: the blocks it changed (another editor shows them). */
export interface LocalEdit {
  seq: number;
  origin: string;
  blockIds: string[];
}

/** Blocks the server saved under another id than the one sent: open
 * editors re-key them in place (`pairs`: [sent id, saved id]). */
export interface NoteRenames {
  seq: number;
  pairs: [string, string][];
}

/** A bump tells open editors to reload `blockIds` (null = the whole note). */
export interface NoteReload {
  seq: number;
  blockIds: string[] | null;
}

/** Where the next quote from the reader lands ("/" Quote from the paper). */
export interface QuoteTarget {
  noteId: number;
  blockId: string;
}

export interface CaretTarget extends QuoteTarget {
  in?: "pane" | "card";
  /** Set: the caret goes at this offset in the block's text (right after
   * a new inline citation) instead of on a new line after it. */
  offset?: number;
  /** With `offset`: the inline citation it follows, waited for (the note
   * reload brings it in). */
  markId?: string;
}

interface NotesStore {
  notes: Record<number, NoteState>;
  /** `${kind}:${id}` -> note id. */
  byTarget: Record<string, number>;
  reloads: Record<number, NoteReload>;
  renames: Record<number, NoteRenames>;
  /** The last edit an editor made to each note (`origin`: which editor),
   * so another editor open on the same note (the note card and the notes
   * pane) takes the changed blocks in place. */
  localEdits: Record<number, LocalEdit>;
  /** Notes whose last burst failed and is waiting to be retried. */
  retrying: Record<number, boolean>;
  /** New blocks the server would not take, kept here unsaved: per note,
   * block id -> the insert that would save it. Re-applied over every
   * reload, never sent until the user edits one (one more try). */
  drafts: Record<number, Record<string, NoteOp>>;
  /** The note of a target: its saved note, else a local placeholder (id
   * < 0) that its first write saves (looking creates nothing). */
  loadTarget: (kind: NoteTargetKind, id: number) => Promise<number>;
  /** The note of a chat not on the server yet: a placeholder whose first
   * write creates the chat, then its note. */
  openChatDraft: (localSessionId: number) => number;
  /** Saved note id -> the placeholder it began as (its editor stays). */
  origins: Record<number, number>;
  /** The server saved note `noteId` (a mark, the agent): a placeholder
   * still empty for its target (or under `alsoKey`, a local chat's note)
   * shows it instead. */
  noteAppeared: (noteId: number, alsoKey?: string) => Promise<void>;
  loadNote: (noteId: number) => Promise<void>;
  /** Sets the page title (shown at once, saved to the server). */
  renameNote: (noteId: number, title: string) => Promise<void>;
  applyLocal: (noteId: number, ops: NoteOp[], origin?: string) => void;
  flush: (noteId: number) => Promise<void>;
  /** Draws a mark's blocks in the loaded notes in `look`, here only: a
   * mark's look is saved with the mark, never with the note. */
  showMarkLook: (markId: string, look: MarkLook) => void;
  /** The server redrew these blocks of a note with their mark: the next
   * edit builds on that revision. When something else changed the note in
   * between, it is loaded again once everything typed is saved. */
  markBlocksRedrawn: (noteId: number, revision: number, blockIds: readonly string[]) => void;
  onConflict: (noteId: number, rejected: RejectedOp[]) => Promise<void>;

  activePart: Record<number, string | null>;
  setActivePart: (noteId: number, partId: string | null) => void;
  focusOn: boolean;
  setFocusOn: (on: boolean) => void;
  followOn: boolean;
  setFollowOn: (on: boolean) => void;
  /** The floating table of contents at the notes pane's right edge. */
  tocOn: boolean;
  setTocOn: (on: boolean) => void;
  /** The preset the next new table (`/table`, a paste) takes: the last
   * one the viewer chose on a table (each table keeps its own lines). */
  tablePreset: Preset;
  setTablePreset: (preset: Preset) => void;
  /** The last text / background / cell colour the viewer picked (A▾, the
   * cell menu's Colours…): the A's underline, and what Ctrl+Shift+H applies.
   * The viewer's, kept in this browser like `tablePreset`. */
  lastColor: PickedColor | null;
  setLastColor: (c: PickedColor) => void;
  /** Whether a table's edges with no line show dashed while editing. */
  tableGuides: boolean;
  setTableGuides: (on: boolean) => void;
  /** The folded blocks per note (headings, § sections, list items; see
   * components/notes/folds.ts): the viewer's, kept in this browser. */
  folded: Record<number, string[]>;
  toggleFold: (noteId: number, blockId: string) => void;
  /** Sets a note's folded blocks (Fold all / Unfold all, a reveal). */
  setFolded: (noteId: number, blockIds: string[]) => void;
  /** Forgets the folds of blocks that no longer fold (deleted, turned into
   * a paragraph, nothing left under them). */
  keepFolds: (noteId: number, blockIds: ReadonlySet<string>) => void;
  quoteTarget: QuoteTarget | null;
  setQuoteTarget: (target: QuoteTarget | null) => void;
  /** The block the caret was last in, per note (the notes pane or the note
   * card), kept after the editor closes: a new mark goes right after it. */
  lastCaret: Record<number, string>;
  /** Where in that block's text the caret was (unknown: absent). */
  lastCaretOffset: Record<number, number>;
  setLastCaret: (noteId: number, blockId: string, offset?: number | null) => void;
  /** "Add note" on a reader selection: once the editor shows this block it
   * puts the caret on a line after it, then clears the request (dropped
   * after CARET_GIVE_UP_MS if the block never shows). */
  /** Where the caret goes after a new mark: a line after its block, in the
   * notes pane (Add note) or the note card (`in: "card"`, a highlight). */
  caretAfter: CaretTarget | null;
  setCaretAfter: (target: CaretTarget | null) => void;

  /** The user's names for the mark colours (empty until loaded). */
  colorNames: Record<string, string>;
  loadColors: () => Promise<void>;

  /** Starts a thread on `blockId` (sends the queued edits first: the block
   * must exist on the server). Returns the new thread. */
  addComment: (noteId: number, blockId: string, quote: string, text: string) => Promise<NoteComment>;
  replyComment: (noteId: number, commentId: string, text: string) => Promise<NoteComment>;
  /** `deleted` drops the thread from the list; `open` lists it again. */
  setCommentStatus: (noteId: number, commentId: string, status: NoteCommentStatus) => Promise<void>;

  /** `[[` link targets looked up this session, by `linkTargetKey`. */
  linkTargets: Record<string, LinkTargetInfo>;
  /** Looks a link's target up once a session (again after a failure, or
   * when the last lookup is older than `maxAgeMs`). */
  resolveLinkTarget: (kind: "note" | "paper", id: number, opts?: { maxAgeMs?: number }) => Promise<void>;

  /** Accepts or rejects one of the agent's suggestions (edits queued
   * before it are sent first), then shows the saved note — after `exit`
   * (the change animating out, told the server's result), when given. */
  resolveSuggestion: (
    noteId: number,
    suggestionId: string,
    accept: boolean,
    exit?: (res: ApplyResult) => Promise<void>,
  ) => Promise<ApplyResult>;
}

/** What a `[[` link's target looked like when last looked up: a note's
 * name, kind and lines, or only that a paper is still there. `dead`: deleted
 * (or never there); `failed`: the lookup failed, nothing is known. */
export interface LinkTargetInfo {
  status: "ok" | "dead" | "failed";
  /** When it was looked up (ms since the epoch; a loaded note: now). */
  checkedAt?: number;
  /** A note's target kind and id. */
  noteKind?: NoteTargetKind;
  targetId?: number;
  /** A note's display title, a paper's title ("" when it has none). */
  name?: string;
  /** A note's blocks, in document order (`content`: their inline runs,
   * for a preview that draws inline math). */
  blocks?: { id: string; type: string; text: string; content?: unknown }[];
}

/** A loaded note as a link target. */
export function noteTargetInfo(state: NoteState): LinkTargetInfo {
  return {
    status: state.note.deleted_at ? "dead" : "ok",
    checkedAt: Date.now(),
    noteKind: state.note.target_kind,
    targetId: Number(state.note.target_id),
    name: state.note.title || state.defaultTitle || "",
    blocks: state.blocks,
  };
}

/** The `linkTargets` key of a link's target. */
export const linkTargetKey = (kind: "note" | "paper", id: number) => `${kind}:${id}`;

/** localStorage that never throws (private windows, blocked site data). */
const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value);
    } catch {
      /* ignore */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch {
      /* ignore */
    }
  },
};

// The edit queue lives outside React state: it is never rendered.
const pending = new Map<number, NoteOp[]>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const inflight = new Map<number, Promise<void>>();
/** Bursts sent per note: a reload that saw a burst go out while it was
 * loading is stale (the server answered before that burst landed). */
const sentBursts = new Map<number, number>();
/** Notes the server changed beyond a saved burst (a recolour redrew other
 * blocks): reloaded once nothing of theirs is unsaved or in flight. */
const reloadDue = new Set<number>();
/** Failed attempts of the burst at the head of a note's queue. */
const attempts = new Map<number, number>();
/** A burst whose request failed in transit, resent as-is (same ops, base
 * and key) until it lands: if the first try was saved and only its response
 * lost, the server answers the key with that first result. */
interface Burst {
  ops: NoteOp[];
  base: number;
  key: string;
}
const inRetry = new Map<number, Burst>();
let colorsRequest: Promise<void> | null = null;

/** Notes not on the server yet: a target shown with no note gets a local
 * placeholder (a negative id) until its first write creates the note (and
 * the chat, when that is not on the server either). */
interface UnsavedTarget {
  kind: NoteTargetKind;
  /** The target's id; null for a chat not on the server yet. */
  id: number | null;
  localSessionId?: number;
}
const unsaved = new Map<number, UnsavedTarget>();
/** Placeholder -> the id the server saved it under. */
const aliases = new Map<number, number>();
const creating = new Map<number, Promise<number>>();
let nextPlaceholder = -1;
let sessionCreator: ((localSessionId: number) => Promise<number>) | null = null;

/** Who puts a local chat on the server (the chat store) when its note is
 * first written. */
export function setNoteSessionCreator(fn: (localSessionId: number) => Promise<number>): void {
  sessionCreator = fn;
}

/** A note worth a tab: a block with text, or a title the user set (the
 * target's own title, shown while the note's is empty, is not content). */
export function noteHasContent(state: NoteState | undefined): boolean {
  if (!state) return false;
  if (state.note.title.trim()) return true;
  return state.blocks.some((b) => {
    const text = blockText(b.type, b.props, b.content);
    // A table's text is its cells joined by " | ": an empty table is only those.
    return (b.type === "table" ? text.replace(/\|/g, "") : text).trim() !== "";
  });
}

/** A placeholder for a note the server does not have yet. */
export const isUnsavedNote = (id: number | null | undefined): boolean => typeof id === "number" && id < 0;

/** The id a note is saved under (a placeholder once saved: its saved id). */
export const savedNoteId = (id: number): number => aliases.get(id) ?? id;

/** Moves `from`'s entry of a per-note record to `to` (kept if `to` has one). */
function moveKey<T>(rec: Record<number, T>, from: number, to: number): Record<number, T> {
  if (!(from in rec)) return rec;
  const { [from]: value, ...rest } = rec;
  return to in rest ? rest : { ...rest, [to]: value as T };
}

/** Link target lookups in flight, by `linkTargetKey`. */
const linkRequests = new Map<string, Promise<void>>();

/** Forgets every link target lookup (tests). */
export function resetLinkTargets(): void {
  linkRequests.clear();
  useNotesStore.setState({ linkTargets: {} });
}

/** A note changed where this tab did not see it (the agent, a pick from
 * the `[[` picker's fresh outline): a lookup of it already made is made
 * again, so its chips show its headings as they are now. */
export function refreshLinkTarget(kind: "note" | "paper", id: number): void {
  const st = useNotesStore.getState();
  if (st.linkTargets[linkTargetKey(kind, id)]) void st.resolveLinkTarget(kind, id, { maxAgeMs: 0 });
}

const isGone = (err: unknown) => err instanceof ApiError && err.status === 404;

/** A link target as the server has it: never rejects. */
async function lookUpLinkTarget(kind: "note" | "paper", id: number): Promise<LinkTargetInfo> {
  try {
    const checkedAt = Date.now();
    if (kind === "paper") {
      const p = await getPaperInfo(id);
      return { status: "ok", checkedAt, name: p.title };
    }
    const d = await getNote(id);
    if (d.note.deleted_at) return { status: "dead", checkedAt };
    return {
      status: "ok",
      checkedAt,
      noteKind: d.note.target_kind,
      targetId: Number(d.note.target_id),
      name: d.note.title || d.default_title || "",
      blocks: d.blocks.map((b) => ({ id: b.id, type: b.type, text: b.text, content: b.content })),
    };
  } catch (err) {
    return { status: isGone(err) ? "dead" : "failed", checkedAt: Date.now() };
  }
}

/** Who keeps the reader's marks in step with notes (the marks store). */
type MarkBlocksListener = (
  noteId: number,
  change: { deleted: string[]; revived: boolean; back?: string[] } | null,
) => void;
const markBlockListeners = new Set<MarkBlocksListener>();

/** Registers `fn` to hear of note changes that may delete or revive marks. */
export function onMarkBlocksChanged(fn: MarkBlocksListener): () => void {
  markBlockListeners.add(fn);
  return () => markBlockListeners.delete(fn);
}

/** The server changed a note in ways the client didn't see op by op (an
 * agent edit, a change set undone or applied again): the reader's marks of
 * that note's paper are fetched again. */
export function noteMarksChanged(noteId: number): void {
  markBlockListeners.forEach((fn) => fn(noteId, null));
}

/** The loaded notes with a block showing this mark. */
export function notesShowingMark(markId: string): number[] {
  return Object.entries(useNotesStore.getState().notes)
    .filter(([, n]) => n.blocks.some((b) => MARK_TYPES.has(b.type) && b.props.markId === markId))
    .map(([id]) => Number(id));
}

/** Who redraws the reader when marks change colour (the marks store). */
type PaperMarksListener = (paperIds: readonly number[]) => void;
const paperMarksListeners = new Set<PaperMarksListener>();

/** Registers `fn` to hear of papers whose marks changed colour or style. */
export function onPaperMarksChanged(fn: PaperMarksListener): () => void {
  paperMarksListeners.add(fn);
  return () => paperMarksListeners.delete(fn);
}

/** A mark of these papers was recoloured or restyled (from any note): the
 * reader fetches their marks again. */
export function paperMarksChanged(paperIds: readonly number[]): void {
  if (!paperIds.length) return;
  paperMarksListeners.forEach((fn) => fn(paperIds));
}

/** After a change that recoloured marks (an agent edit, an accept, an undo):
 * the other open notes the server redrew reload, and the reader redraws the
 * marks' papers. `own` is the note the caller reloads itself. */
export function followRedraws(res: Pick<ApplyResult, "marks" | "redrawn">, own?: number): void {
  const notes = useNotesStore.getState();
  for (const r of res.redrawn ?? []) {
    if (r.note_id !== own && notes.notes[r.note_id]) void notes.loadNote(r.note_id).catch(() => undefined);
  }
  paperMarksChanged([...new Set((res.marks ?? []).map((m) => m.paper_id))]);
}

/** After a saved burst: blocks it deleted, and whether it put a mark block
 * back (the editor's undo of a delete revives the mark on the server). */
function tellMarkBlocks(noteId: number, ops: readonly NoteOp[], applied: ReadonlySet<string>): void {
  const deleted = ops
    .filter((o) => o.op === "delete" && o.block_id && applied.has(o.block_id))
    .map((o) => o.block_id!);
  // Mark blocks put back (the editor's undo of a delete): their ids.
  const back = ops
    .filter((o) => o.op === "insert" && o.block_id && applied.has(o.block_id) && !!o.block && MARK_TYPES.has(o.block.type))
    .map((o) => o.block_id!);
  const revived = back.length > 0;
  if (!deleted.length && !revived) return;
  markBlockListeners.forEach((fn) => fn(noteId, { deleted, revived, back }));
}
/** Who sends a note's caret line (its open editors). */
type KeepLineListener = (noteId: number, blockId: string) => void;
const keepLineListeners = new Set<KeepLineListener>();

/** Registers `fn` to be asked to send an empty line it holds. */
export function onKeepLine(fn: KeepLineListener): () => void {
  keepLineListeners.add(fn);
  return () => keepLineListeners.delete(fn);
}

/** A mark is about to go at the note's last caret: an empty line there (an
 * Enter, never sent while empty) is queued now, so the server knows the
 * place. The caller flushes the note. [user, 2026-11-23] */
export function keepCaretLine(rawId: number): void {
  const noteId = savedNoteId(rawId);
  const blockId = useNotesStore.getState().lastCaret[noteId];
  if (blockId) keepLineListeners.forEach((fn) => fn(noteId, blockId));
}

let caretTimer: ReturnType<typeof setTimeout> | undefined;
/** How long a caret request waits for its block (as "Open in notes" does). */
export const CARET_GIVE_UP_MS = 5000;

/** Drop every queued edit and pending flush without sending (test isolation). */
export function clearPendingNoteOps(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  pending.clear();
  attempts.clear();
  inRetry.clear();
  rebuilds.clear();
  unsaved.clear();
  aliases.clear();
  creating.clear();
  sentBursts.clear();
  reloadDue.clear();
}

/** The edits of a note not yet saved, in send order (a copy). */
export function pendingNoteOps(noteId: number): NoteOp[] {
  return [...(inRetry.get(noteId)?.ops ?? []), ...(pending.get(noteId) ?? [])];
}

/** Whether a chat's note holds words not saved yet (queued, being retried,
 * or its first save in flight), by the chat's local and backend ids. */
export function chatNoteHasUnsaved(localSessionId: number, backendId: number | null): boolean {
  const byTarget = useNotesStore.getState().byTarget;
  const ids = [byTarget[`local:${localSessionId}`], backendId === null ? undefined : byTarget[`session:${backendId}`]];
  return ids.some(
    (id) =>
      id !== undefined &&
      [id, savedNoteId(id)].some((n) => pendingNoteOps(n).length > 0 || creating.has(n)),
  );
}

function newBurstKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function mentions(op: NoteOp, id: string | null | undefined): boolean {
  return id != null && [op.block_id, op.after, op.before, op.parent_id].includes(id);
}

function queue(noteId: number, ops: NoteOp[]) {
  const q = pending.get(noteId) ?? [];
  for (const op of ops) {
    // Typing in one block is many updates: keep only its latest content,
    // unless something later in the queue touches that block (a delete and
    // an undo between two typing runs must keep their order).
    let same = -1;
    if (op.op === "update") {
      for (let i = q.length - 1; i >= 0; i--) {
        if (q[i]!.op === "update" && q[i]!.block_id === op.block_id) {
          same = i;
          break;
        }
      }
      if (same >= 0 && q.slice(same + 1).some((o) => mentions(o, op.block_id))) same = -1;
    }
    if (same >= 0) q[same] = op;
    else q.push(op);
  }
  pending.set(noteId, q);
}

/** `op` with every id in `ids` replaced by its new id. */
function rekeyOp(op: NoteOp, ids: Map<string, string>): NoteOp {
  let out = op;
  for (const f of ["block_id", "parent_id", "after", "before", "under_heading"] as const) {
    const v = op[f];
    if (typeof v === "string" && ids.has(v)) out = { ...out, [f]: ids.get(v)! };
  }
  return out;
}

function bump(reloads: Record<number, NoteReload>, noteId: number, blockIds: string[] | null) {
  return { ...reloads, [noteId]: { seq: (reloads[noteId]?.seq ?? 0) + 1, blockIds } };
}

type Placement = Pick<NoteOp, "parent_id" | "after" | "before">;

/** Where a block stood, named by blocks that are still there: after its
 * previous surviving sibling, else before its next one, else under its
 * parent (or where that parent stood). `exclude` is the block being placed. */
function placeInsteadOf(
  blocks: NoteBlock[],
  id: string,
  gone: Set<string>,
  exclude: string | null | undefined,
): Placement {
  const b = blocks.find((x) => x.id === id);
  if (!b) return { parent_id: null };
  const sibs = blocks.filter((x) => x.parent_id === b.parent_id && x.id !== exclude);
  const i = sibs.findIndex((x) => x.id === id);
  const prev = sibs.slice(0, i).reverse().find((x) => !gone.has(x.id));
  if (prev) return { parent_id: b.parent_id, after: prev.id };
  const next = sibs.slice(i + 1).find((x) => !gone.has(x.id));
  if (next) return { parent_id: b.parent_id, before: next.id };
  if (b.parent_id !== null && gone.has(b.parent_id)) {
    return placeInsteadOf(blocks, b.parent_id, gone, exclude);
  }
  return { parent_id: b.parent_id };
}

/** Queued ops placed by a block that is gone, placed where it stood. */
function reanchor(ops: NoteOp[], blocks: NoteBlock[], gone: Set<string>): NoteOp[] {
  return ops.map((op) => {
    const anchors = [op.after, op.before, op.parent_id];
    const lost = anchors.find((a) => a != null && gone.has(a));
    if (lost == null) return op;
    const placed: NoteOp = { ...op };
    delete placed.after;
    delete placed.before;
    delete placed.parent_id;
    return { ...placed, ...placeInsteadOf(blocks, lost, gone, op.block_id) };
  });
}

/** Blocks in document order (parents before children, siblings in order). */
function docOrder(blocks: NoteBlock[]): NoteBlock[] {
  const ids = new Set(blocks.map((b) => b.id));
  const kids = new Map<string | null, NoteBlock[]>();
  for (const b of blocks) {
    const p = b.parent_id !== null && ids.has(b.parent_id) ? b.parent_id : null;
    kids.set(p, [...(kids.get(p) ?? []), b]);
  }
  const out: NoteBlock[] = [];
  const walk = (p: string | null) => {
    for (const b of kids.get(p) ?? []) {
      out.push(b);
      walk(b.id);
    }
  };
  walk(null);
  return out;
}

/** How many times each client-new block's insert has been rebuilt in a row. */
const rebuilds = new Map<string, number>();

/** Fresh inserts for blocks this view created whose insert the server
 * refused (an anchor gone or moved elsewhere): each carries the block as it
 * is now (all its typing), placed in the server's tree after its nearest
 * previous sibling the server has (parent_id taken from that sibling), else
 * first under its parent, else at the end of the section above it, else at
 * the note end. A block refused again goes to the note end; a third refusal
 * makes it an unsaved draft (`drafted`) instead of resending it. */
function freshInserts(
  local: NoteBlock[],
  lost: Set<string>,
  server: NoteBlock[],
): { ops: NoteOp[]; appended: boolean; drafted: NoteBlock[] } {
  const parentOf = new Map(server.map((b) => [b.id, b.parent_id]));
  const order = docOrder(local);
  const ops: NoteOp[] = [];
  let appended = false;
  const drafted: NoteBlock[] = [];
  order.forEach((b, at) => {
    if (!lost.has(b.id)) return;
    const n = (rebuilds.get(b.id) ?? 0) + 1;
    rebuilds.set(b.id, n);
    if (n > 2) {
      drafted.push(b);
      return;
    }
    const block: NoteBlockIn = { type: b.type, props: b.props, content: b.content };
    if (b.section_key !== null) block.section_key = b.section_key;
    let placement: Placement & Pick<NoteOp, "under_heading">;
    if (n === 2) {
      placement = { parent_id: null };
      appended = true;
    } else {
      const sibs = local.filter((x) => x.parent_id === b.parent_id);
      const i = sibs.findIndex((x) => x.id === b.id);
      const prev = sibs.slice(0, i).reverse().find((x) => parentOf.has(x.id));
      const heading = order
        .slice(0, at)
        .reverse()
        .find((x) => (x.type === "section" || x.type === "heading") && parentOf.has(x.id));
      if (prev) {
        placement = { parent_id: parentOf.get(prev.id) ?? null, after: prev.id };
      } else if (b.parent_id !== null && parentOf.has(b.parent_id)) {
        const first = server.find((x) => x.parent_id === b.parent_id);
        placement = first ? { parent_id: b.parent_id, before: first.id } : { parent_id: b.parent_id };
      } else if (heading) {
        placement = { under_heading: heading.id };
      } else {
        placement = { parent_id: null };
      }
    }
    ops.push({ op: "insert", block_id: b.id, block, ...placement });
    parentOf.set(
      b.id,
      placement.under_heading ? (parentOf.get(placement.under_heading) ?? null) : (placement.parent_id ?? null),
    );
  });
  return { ops, appended, drafted };
}

/** A new block id, the editor's shape (a UUID). */
function newBlockId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** For each block whose sent update the server refused while it kept (or
 * deleted) its own version, the user's version as a new block right after
 * it: `local` is the local blocks with those copies in place. */
function keptVersions(
  local: NoteBlock[],
  rejected: RejectedOp[],
  sent: NoteOp[],
  lost: Set<string>,
): { local: NoteBlock[]; drafts: NoteBlock[] } {
  const drafts: NoteBlock[] = [];
  let out = local;
  for (const r of rejected) {
    if (!r.block_id || lost.has(r.block_id)) continue;
    if (!sent.some((o) => o.op === "update" && o.block_id === r.block_id)) continue;
    const mine = out.find((b) => b.id === r.block_id);
    if (!mine || !blockText(mine.type, mine.props, mine.content).trim()) continue;
    if (r.current && JSON.stringify(r.current.content) === JSON.stringify(mine.content)
        && JSON.stringify(r.current.props) === JSON.stringify(mine.props)) continue;
    const copy: NoteBlock = { ...mine, id: newBlockId(), author: "user", changed_rev: 0 };
    const at = out.indexOf(mine);
    // Right after the server's version; in the place of a deleted block.
    out = r.current ? [...out.slice(0, at + 1), copy, ...out.slice(at + 1)] : [...out.slice(0, at), copy, ...out.slice(at + 1)];
    drafts.push(copy);
  }
  return { local: out, drafts };
}

/** The insert that would save a draft, placed where it stands locally. */
function draftInsert(local: NoteBlock[], b: NoteBlock): NoteOp {
  const block: NoteBlockIn = { type: b.type, props: b.props, content: b.content };
  if (b.section_key !== null) block.section_key = b.section_key;
  const sibs = local.filter((x) => x.parent_id === b.parent_id);
  const prev = sibs[sibs.findIndex((x) => x.id === b.id) - 1];
  return prev
    ? { op: "insert", block_id: b.id, block, parent_id: b.parent_id, after: prev.id }
    : { op: "insert", block_id: b.id, block, parent_id: b.parent_id };
}

export const useNotesStore = create<NotesStore>()(
  persist(
    (set, get) => {
      const writeComments = (noteId: number, f: (list: NoteComment[]) => NoteComment[]) =>
        set((s) => {
          const cur = s.notes[noteId];
          return cur ? { notes: { ...s.notes, [noteId]: { ...cur, comments: f(cur.comments) } } } : {};
        });

      const schedule = (noteId: number, delay: number = FLUSH_DELAY_MS) => {
        // A burst waiting to be retried keeps its backoff: typing does not
        // hammer a failing server.
        if (attempts.has(noteId) && timers.has(noteId) && delay === FLUSH_DELAY_MS) return;
        clearTimeout(timers.get(noteId));
        timers.set(
          noteId,
          setTimeout(() => {
            timers.delete(noteId);
            void get().flush(noteId);
          }, delay),
        );
      };

      const setRetrying = (noteId: number, on: boolean) => {
        if ((get().retrying[noteId] ?? false) !== on) {
          set((s) => ({ retrying: { ...s.retrying, [noteId]: on } }));
        }
      };

      /** Keep new blocks the server would not take as unsaved drafts. */
      const keepDrafts = (noteId: number, local: NoteBlock[], blocks: NoteBlock[]) => {
        if (!blocks.length) return;
        const ids = new Set(blocks.map((b) => b.id));
        // Their queued edits are part of the draft now.
        const q = pending.get(noteId);
        if (q) pending.set(noteId, q.filter((o) => !(o.block_id && ids.has(o.block_id))));
        set((s) => ({
          drafts: {
            ...s.drafts,
            [noteId]: {
              ...(s.drafts[noteId] ?? {}),
              ...Object.fromEntries(blocks.map((b) => [b.id, draftInsert(local, b)])),
            },
          },
        }));
      };

      /** The note as the server sent it with the edits not yet saved put
       * back on top. Queued ops placed by a block the server no longer has
       * (and no queued insert creates) are placed where it stood. */
      const rebase = (
        noteId: number,
        serverBlocks: NoteBlock[],
        prepend?: (server: NoteBlock[]) => NoteOp[],
      ) => {
        const localBlocks = get().notes[noteId]?.blocks ?? [];
        const retry = inRetry.get(noteId)?.ops ?? [];
        const fresh = prepend ? prepend(serverBlocks) : [];
        const queued = [...fresh, ...(pending.get(noteId) ?? [])];
        const serverIds = new Set(serverBlocks.map((b) => b.id));
        const created = new Set(
          [...retry, ...queued].filter((o) => o.op === "insert").map((o) => o.block_id),
        );
        const gone = new Set(
          localBlocks.map((b) => b.id).filter((id) => !serverIds.has(id) && !created.has(id)),
        );
        const q = reanchor(queued, localBlocks, gone);
        if (queued.length) pending.set(noteId, q);
        return {
          blocks: applyOpsLocally(noteId, serverBlocks, [
            ...retry,
            ...q,
            ...Object.values(get().drafts[noteId] ?? {}),
          ]),
          unsaved: retry.length + q.length > 0,
        };
      };

      /** A reload a saved burst asked for (`reloadDue`), once the note has
       * nothing unsaved or in flight. One that a burst sent while it loaded
       * would show the note without that burst's edits: it is dropped and
       * asked for again, and the burst's flush runs it. Edits queued
       * meanwhile are put back on top by `rebase`. */
      const reloadWhenSaved = async (noteId: number) => {
        if (!reloadDue.has(noteId)) return;
        if (inflight.has(noteId) || inRetry.has(noteId) || pending.get(noteId)?.length) return;
        reloadDue.delete(noteId);
        const sent = sentBursts.get(noteId) ?? 0;
        try {
          const d = await getNote(noteId);
          if ((sentBursts.get(noteId) ?? 0) !== sent) {
            // Stale; that burst may already be saved (its flush found
            // nothing due), so try again now: it waits if still in flight.
            reloadDue.add(noteId);
            void reloadWhenSaved(noteId);
            return;
          }
          show(noteId, d);
        } catch {
          /* the next reload (or the next edit's answer) shows it */
        }
      };

      /** Load the saved note and put the edits not yet sent back on top. */
      const reload = async (noteId: number, prepend?: (server: NoteBlock[]) => NoteOp[]) => {
        show(noteId, await getNote(noteId), prepend);
      };

      /** Show the saved note `d` with the edits not yet sent on top. */
      const show = (noteId: number, d: NoteDetail, prepend?: (server: NoteBlock[]) => NoteOp[]) => {
        const { blocks, unsaved } = rebase(noteId, d.blocks, prepend);
        set((s) => {
          const cur = s.notes[noteId];
          return {
            notes: {
              ...s.notes,
              [noteId]: {
                note: d.note,
                blocks,
                suggestions: d.suggestions,
                comments: d.comments,
                sharedBy: d.shared_by,
                defaultTitle: d.default_title ?? cur?.defaultTitle,
                // Unsaved edits were made on the older base: keep it, so a
                // block changed meanwhile still comes back as a conflict.
                revision: unsaved && cur ? Math.min(cur.revision, d.note.revision) : d.note.revision,
              },
            },
            reloads: bump(s.reloads, noteId, null),
          };
        });
      };

      const resolveConflict = async (
        noteId: number,
        rejected: RejectedOp[],
        sent: NoteOp[],
      ): Promise<void> => {
        const ids = new Set(rejected.map((r) => r.block_id).filter(Boolean));
        const cur = get().notes[noteId];
        if (!ids.size || !cur) return;
        // Blocks this view created whose insert the server refused (an
        // anchor gone or moved in another view): the user's new text. Their
        // stale ops are dropped and one fresh insert per block, carrying its
        // current content, is placed once the note is reloaded.
        const lost = new Set(
          sent
            .filter(
              (o) =>
                o.op === "insert" &&
                o.block_id != null &&
                rejected.some((r) => r.block_id === o.block_id && !r.current),
            )
            .map((o) => o.block_id!),
        );
        // Edits OF a conflicted block were made on the version we lost to;
        // edits placed BESIDE it are the user's words and stay.
        const gone = new Set(
          rejected.filter((r) => r.block_id && !r.current && !lost.has(r.block_id)).map((r) => r.block_id),
        );
        const q = (pending.get(noteId) ?? []).filter((op) => !(op.block_id && ids.has(op.block_id)));
        pending.set(noteId, reanchor(q, cur.blocks, gone));
        // The server's version wins (another view, or the agent, changed or
        // deleted the block first), but what the user typed into it stays on
        // screen: a copy of their version right after it, an unsaved draft.
        const typed = keptVersions(cur.blocks, rejected, sent, lost);
        if (typed.drafts.length) keepDrafts(noteId, typed.local, typed.drafts);
        let rebuilt = { ops: [] as NoteOp[], appended: false, drafted: [] as NoteBlock[] };
        const rebuild = (server: NoteBlock[]) => {
          rebuilt = freshInserts(cur.blocks, lost, server);
          keepDrafts(noteId, cur.blocks, rebuilt.drafted);
          return rebuilt.ops;
        };

        toast(i18n.t("notes:conflict", "Updated from another view"));

        // Where blocks sit (an order change by another view, a move, a
        // block gone) is only known to the server: reload the note, the
        // unsaved edits re-applied on top.
        const notify = () => {
          if (rebuilt.appended) {
            toast(
              i18n.t(
                "notes:insertAppended",
                "A new line could not go where you put it, so it was saved at the end of the note.",
              ),
            );
          }
          if (rebuilt.drafted.length) {
            toast(
              i18n.t(
                "notes:insertNotSaved",
                "A new line could not be saved. It stays here, marked Not saved; edit it to try again.",
              ),
            );
          }
        };
        try {
          await reload(noteId, lost.size ? rebuild : undefined);
          notify();
          return;
        } catch {
          /* offline: fall back to the blocks we were given */
        }
        if (lost.size) {
          const known = cur.blocks.filter((b) => !lost.has(b.id) && !gone.has(b.id));
          pending.set(noteId, [...rebuild(known), ...(pending.get(noteId) ?? [])]);
          notify();
        }
        set((s) => {
          const now = s.notes[noteId];
          if (!now) return {};
          let blocks = now.blocks;
          for (const r of rejected) {
            if (!r.block_id || lost.has(r.block_id)) continue;
            const current = r.current;
            if (current) {
              blocks = blocks.some((b) => b.id === r.block_id)
                ? blocks.map((b) => (b.id === r.block_id ? current : b))
                : [...blocks, current];
            } else {
              const gonePlace = placeInsteadOf(blocks, r.block_id, gone, null);
              blocks = blocks
                .filter((b) => b.id !== r.block_id)
                .map((b) => (b.parent_id === r.block_id ? { ...b, parent_id: gonePlace.parent_id ?? null } : b));
            }
          }
          if (typed.drafts.length) {
            blocks = applyOpsLocally(
              noteId,
              blocks,
              typed.drafts.map((d) => draftInsert(typed.local, d)),
            );
          }
          return {
            notes: { ...s.notes, [noteId]: { ...now, blocks } },
            reloads: bump(s.reloads, noteId, null),
          };
        });
      };

      /** Blocks the server saved under a new id (one pasted from another
       * note kept its id there): re-key them here, in the edits queued
       * since and in the open editors, so the next edit finds them. */
      const rekey = (noteId: number, renamed: { from: string; to: string }[]) => {
        const ids = new Map(renamed.map((r) => [r.from, r.to]));
        const q = pending.get(noteId);
        if (q) pending.set(noteId, q.map((o) => rekeyOp(o, ids)));
        for (const [from, to] of ids) {
          const n = rebuilds.get(from);
          rebuilds.delete(from);
          if (n !== undefined) rebuilds.set(to, n);
        }
        const re = (id: string | null) => (id !== null ? (ids.get(id) ?? id) : id);
        set((s) => {
          const cur = s.notes[noteId];
          if (!cur) return {};
          const drafts = s.drafts[noteId];
          return {
            notes: {
              ...s.notes,
              [noteId]: {
                ...cur,
                blocks: cur.blocks.map((b) =>
                  ids.has(b.id) || (b.parent_id !== null && ids.has(b.parent_id))
                    ? { ...b, id: re(b.id)!, parent_id: re(b.parent_id) }
                    : b,
                ),
              },
            },
            drafts: drafts
              ? {
                  ...s.drafts,
                  [noteId]: Object.fromEntries(
                    Object.entries(drafts).map(([id, op]) => [re(id)!, rekeyOp(op, ids)]),
                  ),
                }
              : s.drafts,
            quoteTarget:
              s.quoteTarget?.noteId === noteId && ids.has(s.quoteTarget.blockId)
                ? { noteId, blockId: ids.get(s.quoteTarget.blockId)! }
                : s.quoteTarget,
            lastCaret:
              s.lastCaret[noteId] !== undefined && ids.has(s.lastCaret[noteId])
                ? { ...s.lastCaret, [noteId]: ids.get(s.lastCaret[noteId])! }
                : s.lastCaret,
            renames: {
              ...s.renames,
              [noteId]: { seq: (s.renames[noteId]?.seq ?? 0) + 1, pairs: [...ids] },
            },
          };
        });
      };

      const send = async (noteId: number) => {
        const state = get().notes[noteId];
        if (!state) return;
        let burst = inRetry.get(noteId);
        if (!burst) {
          const ops = pending.get(noteId);
          if (!ops?.length) return;
          pending.delete(noteId);
          burst = { ops, base: state.revision, key: newBurstKey() };
        }
        let res;
        sentBursts.set(noteId, (sentBursts.get(noteId) ?? 0) + 1);
        try {
          res = await postNoteOps(noteId, {
            base_revision: burst.base,
            ops: burst.ops,
            idempotency_key: burst.key,
          });
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
            // The server refused this burst: it can never land. Show the
            // saved version; edits queued since stay and are re-applied.
            inRetry.delete(noteId);
            attempts.delete(noteId);
            setRetrying(noteId, false);
            toast.error(
              i18n.t("notes:saveRefused", "Couldn't save that change. Showing the saved version."),
            );
            // New blocks in the refused burst are the user's new text: keep
            // them as unsaved drafts rather than lose them to the reload.
            const local = get().notes[noteId]?.blocks ?? [];
            const created = new Set(burst.ops.filter((o) => o.op === "insert").map((o) => o.block_id));
            const fresh = local.filter((b) => created.has(b.id));
            keepDrafts(noteId, local, fresh);
            if (fresh.length) {
              toast(
                i18n.t("notes:draftsKept", "New lines that could not be saved stay here, marked Not saved."),
              );
            }
            await reload(noteId).catch(() => undefined); // the queue is kept either way
            return;
          }
          // The server could not take it, or took it and the answer was
          // lost (offline, 5xx): resend this very burst later, ahead of
          // anything typed meanwhile.
          inRetry.set(noteId, burst);
          const n = (attempts.get(noteId) ?? 0) + 1;
          attempts.set(noteId, n);
          setRetrying(noteId, true);
          schedule(noteId, RETRY_DELAYS_MS[Math.min(n, RETRY_DELAYS_MS.length) - 1]);
          return;
        }
        inRetry.delete(noteId);
        attempts.delete(noteId);
        setRetrying(noteId, false);
        if (res.renamed?.length) rekey(noteId, res.renamed);
        const applied = new Set(res.applied);
        for (const id of applied) rebuilds.delete(id);
        tellMarkBlocks(noteId, burst.ops, applied);
        // A mark's last inline citation taken out (or put back): the server
        // deleted (or brought back) the mark; the reader follows.
        if (res.cited?.length) paperMarksChanged([...new Set(res.cited.map((c) => c.paper_id))]);
        if (res.marks?.length) {
          // A mark changed colour: its other blocks here were redrawn by the
          // server, so this note is reloaded once its edits are all saved
          // (flush); other notes follow now.
          reloadDue.add(noteId);
          followRedraws(res, noteId);
        }
        set((s) => {
          const cur = s.notes[noteId];
          if (!cur) return {};
          return {
            notes: {
              ...s.notes,
              [noteId]: {
                ...cur,
                revision: res.revision,
                note: { ...cur.note, revision: res.revision },
                blocks: cur.blocks.map((b) =>
                  applied.has(b.id) ? { ...b, changed_rev: res.revision } : b,
                ),
              },
            },
          };
        });
        if (res.rejected.length) await resolveConflict(noteId, res.rejected, burst.ops);
      };

      /** A placeholder's state, empty: what an editor shows before the
       * first write (nothing is created by looking). */
      const placeholder = (
        target: UnsavedTarget,
        key: string,
        extra: { defaultTitle?: string; sharedBy?: number } = {},
      ): number => {
        const ph = nextPlaceholder--;
        unsaved.set(ph, target);
        set((s) => ({
          notes: {
            ...s.notes,
            [ph]: {
              note: {
                id: ph,
                target_kind: target.kind,
                target_id: target.id === null ? "" : String(target.id),
                title: "",
                revision: 0,
                updated_at: "",
                deleted_at: null,
              },
              blocks: [],
              suggestions: [],
              comments: [],
              revision: 0,
              ...extra,
            },
          },
          byTarget: { ...s.byTarget, [key]: ph },
        }));
        return ph;
      };

      /** The placeholder's state under its saved note `d` (every per-note
       * entry moved; edits queued meanwhile follow it). Open editors keep
       * their editor (`origins`), so the user's typing is never cut. */
      const adopt = (ph: number, d: NoteDetail, key: string) => {
        const real = d.note.id;
        aliases.set(ph, real);
        unsaved.delete(ph);
        clearTimeout(timers.get(ph));
        timers.delete(ph);
        attempts.delete(ph);
        const q = pending.get(ph) ?? [];
        pending.delete(ph);
        if (q.length) pending.set(real, [...(pending.get(real) ?? []), ...q]);
        set((s) => {
          const cur = s.notes[ph];
          const prev = s.notes[real];
          // The server already had something (a mark saved meanwhile):
          // its blocks, the edits not yet sent put back on top.
          const serverHas = d.blocks.length > 0 || prev !== undefined;
          const blocks = serverHas
            ? applyOpsLocally(real, prev?.blocks ?? d.blocks, q)
            : (cur?.blocks ?? []).map((b) => ({ ...b, note_id: real }));
          const { [ph]: _gone, ...notes } = s.notes;
          void _gone;
          const byTarget = Object.fromEntries(
            Object.entries(s.byTarget).map(([k, v]) => [k, v === ph ? real : v]),
          );
          byTarget[key] = real;
          const reloads = moveKey(s.reloads, ph, real);
          const renote = <T extends { noteId: number }>(t: T | null): T | null =>
            t && t.noteId === ph ? { ...t, noteId: real } : t;
          return {
            notes: {
              ...notes,
              [real]: {
                note: { ...d.note, title: cur?.note.title || d.note.title },
                blocks,
                suggestions: prev?.suggestions ?? d.suggestions,
                comments: prev?.comments ?? d.comments,
                sharedBy: d.shared_by,
                defaultTitle: d.default_title ?? cur?.defaultTitle,
                revision: prev?.revision ?? d.note.revision,
              },
            },
            byTarget,
            origins: { ...s.origins, [real]: s.origins[ph] ?? ph },
            reloads: serverHas ? bump(reloads, real, null) : reloads,
            renames: moveKey(s.renames, ph, real),
            localEdits: moveKey(s.localEdits, ph, real),
            retrying: moveKey(s.retrying, ph, real),
            drafts: moveKey(s.drafts, ph, real),
            activePart: moveKey(s.activePart, ph, real),
            folded: moveKey(s.folded, ph, real),
            lastCaret: moveKey(s.lastCaret, ph, real),
            lastCaretOffset: moveKey(s.lastCaretOffset, ph, real),
            quoteTarget: renote(s.quoteTarget),
            caretAfter: renote(s.caretAfter),
          };
        });
      };

      /** Saves a placeholder's note: the chat first when it is not on the
       * server, then the note (idempotent: a second call is the same
       * note). Resolves with the saved id. */
      const materialize = (ph: number): Promise<number> => {
        const saved = aliases.get(ph);
        if (saved !== undefined) return Promise.resolve(saved);
        const known = creating.get(ph);
        if (known) return known;
        const p = (async () => {
          const target = unsaved.get(ph);
          if (!target) throw new Error(`note ${ph} has no target`);
          if (target.id === null) {
            if (!sessionCreator || target.localSessionId === undefined) {
              throw new Error("no chat to keep this note in");
            }
            target.id = await sessionCreator(target.localSessionId);
          }
          const d = await createNoteForTarget(target.kind, target.id);
          adopt(ph, d, `${target.kind}:${target.id}`);
          return d.note.id;
        })().finally(() => creating.delete(ph));
        creating.set(ph, p);
        return p;
      };

      return {
        notes: {},
        byTarget: {},
        origins: {},
        reloads: {},
        renames: {},
        localEdits: {},
        retrying: {},
        drafts: {},

        loadTarget: async (kind, id) => {
          const key = `${kind}:${id}`;
          const known = get().byTarget[key];
          if (known !== undefined) await get().flush(known);
          const got = await getNoteForTarget(kind, id);
          const shown = get().byTarget[key];
          if (got.note === null) {
            // No note yet: an empty placeholder, saved by the first write.
            if (shown !== undefined && isUnsavedNote(shown) && get().notes[shown]) {
              set((s) => {
                const cur = s.notes[shown];
                if (!cur) return {};
                return {
                  notes: {
                    ...s.notes,
                    [shown]: { ...cur, sharedBy: got.shared_by, defaultTitle: got.default_title ?? cur.defaultTitle },
                  },
                };
              });
              return shown;
            }
            return placeholder({ kind, id }, key, { sharedBy: got.shared_by, defaultTitle: got.default_title });
          }
          // A placeholder still being typed in stays until its own save.
          if (shown !== undefined && isUnsavedNote(shown) && (pending.get(shown)?.length || creating.has(shown))) {
            return shown;
          }
          if (shown !== undefined && isUnsavedNote(shown)) {
            // Saved elsewhere (a mark, the agent): the saved note replaces it.
            unsaved.delete(shown);
            set((s) => {
              const { [shown]: _gone, ...notes } = s.notes;
              void _gone;
              return { notes };
            });
          }
          const d = { ...got, note: got.note };
          const { blocks, unsaved: hasUnsaved } = rebase(d.note.id, d.blocks);
          set((s) => {
            const prev = s.notes[d.note.id];
            return {
              notes: {
                ...s.notes,
                [d.note.id]: {
                  note: d.note,
                  blocks,
                  suggestions: d.suggestions ?? prev?.suggestions ?? [],
                  comments: d.comments ?? prev?.comments ?? [],
                  sharedBy: d.shared_by,
                  defaultTitle: d.default_title ?? prev?.defaultTitle,
                  revision:
                    hasUnsaved && prev ? Math.min(prev.revision, d.note.revision) : d.note.revision,
                },
              },
              byTarget: { ...s.byTarget, [key]: d.note.id },
              reloads: prev ? bump(s.reloads, d.note.id, null) : s.reloads,
            };
          });
          return d.note.id;
        },

        noteAppeared: async (noteId, alsoKey) => {
          const s0 = get();
          if (s0.notes[noteId] || !Object.values(s0.byTarget).some(isUnsavedNote)) return;
          const d = await getNote(noteId);
          const key = `${d.note.target_kind}:${d.note.target_id}`;
          const byTarget = get().byTarget;
          const ph = [byTarget[key], alsoKey === undefined ? undefined : byTarget[alsoKey]].find(
            (id): id is number => id !== undefined && isUnsavedNote(id),
          );
          // One being typed in is saved by its own first write (the same note).
          if (ph === undefined || pending.get(ph)?.length || creating.has(ph)) return;
          unsaved.delete(ph);
          set((s) => {
            const { [ph]: _gone, ...notes } = s.notes;
            void _gone;
            const next = Object.fromEntries(
              Object.entries(s.byTarget).map(([k, v]) => [k, v === ph ? noteId : v]),
            );
            next[key] = noteId;
            return {
              notes: {
                ...notes,
                [noteId]: {
                  note: d.note,
                  blocks: d.blocks,
                  suggestions: d.suggestions,
                  comments: d.comments,
                  sharedBy: d.shared_by,
                  defaultTitle: d.default_title,
                  revision: d.note.revision,
                },
              },
              byTarget: next,
            };
          });
        },

        openChatDraft: (localSessionId) => {
          const key = `local:${localSessionId}`;
          const known = get().byTarget[key];
          if (known !== undefined && get().notes[known]) return known;
          return placeholder({ kind: "session", id: null, localSessionId }, key);
        },

        renameNote: async (noteId, title) => {
          // A title is a write: an unsaved note is saved first.
          let id = savedNoteId(noteId);
          const setTitle = (value: string, defaultTitle?: string) =>
            set((s) => {
              const cur = s.notes[id];
              if (!cur) return {};
              return {
                notes: {
                  ...s.notes,
                  [id]: {
                    ...cur,
                    note: { ...cur.note, title: value },
                    defaultTitle: defaultTitle ?? cur.defaultTitle,
                  },
                },
              };
            });
          const before = get().notes[id]?.note.title;
          setTitle(title);
          if (isUnsavedNote(id) && !title.trim()) return;
          try {
            if (isUnsavedNote(id)) id = await materialize(id);
            const d = await patchNoteTitle(id, title);
            // A newer rename may have been typed meanwhile: keep it.
            if (get().notes[id]?.note.title === title) setTitle(d.note.title, d.default_title);
          } catch (err) {
            id = savedNoteId(id);
            if (before !== undefined && get().notes[id]?.note.title === title) setTitle(before);
            toast.error(i18n.t("notes:title.saveFailed", "Couldn't save the title."));
            throw err;
          }
        },

        loadNote: async (noteId) => {
          await get().flush(noteId);
          const id = savedNoteId(noteId);
          if (isUnsavedNote(id)) return; // nothing saved yet
          await reload(id);
        },

        applyLocal: (rawId, ops, origin) => {
          if (!ops.length) return;
          const noteId = savedNoteId(rawId);
          set((s) => {
            const cur = s.notes[noteId];
            if (!cur) return {};
            const blockIds = [...new Set(ops.map((o) => o.block_id).filter((id): id is string => !!id))];
            return {
              notes: {
                ...s.notes,
                [noteId]: { ...cur, blocks: applyOpsLocally(noteId, cur.blocks, ops) },
              },
              localEdits: origin
                ? { ...s.localEdits, [noteId]: { seq: (s.localEdits[noteId]?.seq ?? 0) + 1, origin, blockIds } }
                : s.localEdits,
            };
          });
          // An edit of an unsaved draft is one more try at saving it; a
          // delete simply drops it (the server never had it).
          const drafts = get().drafts[noteId] ?? {};
          const touched = new Set(
            ops.map((o) => o.block_id).filter((id): id is string => !!id && id in drafts),
          );
          if (!touched.size) {
            queue(noteId, ops);
          } else {
            const local = get().notes[noteId]?.blocks ?? [];
            const rest = Object.fromEntries(Object.entries(drafts).filter(([id]) => !touched.has(id)));
            set((s) => ({ drafts: { ...s.drafts, [noteId]: rest } }));
            const retry = new Set([...touched].filter((id) => local.some((b) => b.id === id)));
            for (const id of retry) rebuilds.set(id, 0);
            const known = local.filter((b) => !(b.id in rest) && !retry.has(b.id));
            const fresh = freshInserts(local, retry, known).ops;
            // Refused again, it becomes a draft again rather than moving.
            for (const id of retry) rebuilds.set(id, 2);
            queue(noteId, [...fresh, ...ops.filter((o) => !(o.block_id && touched.has(o.block_id)))]);
          }
          schedule(noteId);
        },

        flush: async (rawId) => {
          let noteId = savedNoteId(rawId);
          clearTimeout(timers.get(noteId));
          timers.delete(noteId);
          if (isUnsavedNote(noteId)) {
            // The first write: save the note (and its chat) first.
            if (!pending.get(noteId)?.length) return;
            const ph = noteId;
            try {
              noteId = await materialize(ph);
            } catch (err) {
              // Only the network or the server's own trouble is retried;
              // anything else (the paper or chat gone, a local chat no
              // longer here) never will be. The words stay on screen and
              // the next edit tries again; a plain notice, not an error.
              const transient =
                err instanceof TypeError ||
                (err instanceof ApiError && (err.status >= 500 || err.status === 408 || err.status === 429));
              if (!transient) {
                attempts.delete(ph);
                setRetrying(ph, false);
                toast(i18n.t("notes:createFailed", "Couldn't save this note."));
                return;
              }
              const n = (attempts.get(ph) ?? 0) + 1;
              attempts.set(ph, n);
              setRetrying(ph, true);
              schedule(ph, RETRY_DELAYS_MS[Math.min(n, RETRY_DELAYS_MS.length) - 1]);
              return;
            }
            setRetrying(noteId, false);
            clearTimeout(timers.get(noteId));
            timers.delete(noteId);
          }
          // One burst at a time: the next one needs this one's revision.
          while (inflight.has(noteId)) await inflight.get(noteId);
          if (!inRetry.has(noteId) && !pending.get(noteId)?.length) return;
          const p = send(noteId);
          inflight.set(noteId, p);
          try {
            await p;
          } finally {
            inflight.delete(noteId);
          }
          if ((inRetry.has(noteId) || pending.get(noteId)?.length) && !timers.has(noteId)) {
            schedule(noteId);
          }
          void reloadWhenSaved(noteId);
        },

        showMarkLook: (markId, look) =>
          set((s) => {
            const notes = { ...s.notes };
            let changed = false;
            for (const id of notesShowingMark(markId)) {
              const cur = notes[id]!;
              const blocks = cur.blocks.map((b) => {
                if (!MARK_TYPES.has(b.type) || b.props.markId !== markId) return b;
                if ((b.props.style ?? null) === look.style && (b.props.color ?? null) === look.color) return b;
                const props = { ...b.props };
                delete props.style;
                delete props.color;
                if (look.style) props.style = look.style;
                if (look.color) props.color = look.color;
                changed = true;
                return { ...b, props };
              });
              notes[id] = { ...cur, blocks };
            }
            return changed ? { notes } : {};
          }),

        markBlocksRedrawn: (noteId, revision, blockIds) => {
          const cur = get().notes[noteId];
          if (!cur || cur.revision >= revision) return;
          if (cur.revision !== revision - 1) {
            reloadDue.add(noteId);
            void reloadWhenSaved(noteId);
            return;
          }
          const ids = new Set(blockIds);
          set((s) => ({
            notes: {
              ...s.notes,
              [noteId]: {
                ...cur,
                revision,
                note: { ...cur.note, revision },
                blocks: cur.blocks.map((b) => (ids.has(b.id) ? { ...b, changed_rev: revision } : b)),
              },
            },
          }));
        },

        onConflict: (noteId, rejected) => resolveConflict(noteId, rejected, []),

        activePart: {},
        setActivePart: (noteId, partId) =>
          set((s) => ({ activePart: { ...s.activePart, [savedNoteId(noteId)]: partId } })),
        focusOn: false,
        setFocusOn: (on) => set({ focusOn: on }),
        followOn: true,
        setFollowOn: (on) => set({ followOn: on }),
        tocOn: true,
        setTocOn: (on) => set({ tocOn: on }),
        tablePreset: "paper",
        setTablePreset: (preset) => set({ tablePreset: preset }),
        lastColor: null,
        setLastColor: (c) => set({ lastColor: c.color === "default" ? null : c }),
        tableGuides: true,
        setTableGuides: (on) => set({ tableGuides: on }),
        folded: {},
        toggleFold: (noteId, blockId) =>
          set((s) => {
            const cur = s.folded[noteId] ?? [];
            return {
              folded: {
                ...s.folded,
                [noteId]: cur.includes(blockId) ? cur.filter((d) => d !== blockId) : [...cur, blockId],
              },
            };
          }),
        setFolded: (noteId, blockIds) => set((s) => ({ folded: { ...s.folded, [noteId]: [...new Set(blockIds)] } })),
        keepFolds: (rawId, blockIds) => {
          const noteId = savedNoteId(rawId);
          const cur = get().folded[noteId] ?? [];
          const kept = cur.filter((d) => blockIds.has(d));
          if (kept.length !== cur.length) set((s) => ({ folded: { ...s.folded, [noteId]: kept } }));
        },
        quoteTarget: null,
        setQuoteTarget: (target) => set({ quoteTarget: target }),
        lastCaret: {},
        lastCaretOffset: {},
        setLastCaret: (rawId, blockId, offset) => {
          const noteId = savedNoteId(rawId);
          if (get().lastCaret[noteId] !== blockId) set((s) => ({ lastCaret: { ...s.lastCaret, [noteId]: blockId } }));
          const cur = get().lastCaretOffset[noteId];
          if (typeof offset === "number" ? cur !== offset : cur !== undefined) {
            set((s) => {
              const next = { ...s.lastCaretOffset };
              if (typeof offset === "number") next[noteId] = offset;
              else delete next[noteId];
              return { lastCaretOffset: next };
            });
          }
        },
        caretAfter: null,
        setCaretAfter: (target) => {
          set({ caretAfter: target });
          clearTimeout(caretTimer);
          // A block that never shows (the save was undone, another note
          // opened) must not move the caret on a later visit.
          if (target) {
            caretTimer = setTimeout(() => {
              if (get().caretAfter === target) set({ caretAfter: null });
            }, CARET_GIVE_UP_MS);
          }
        },

        addComment: async (rawId, blockId, quote, text) => {
          await get().flush(rawId);
          // The block must be on the server: an unsaved note is saved first.
          const noteId = savedNoteId(rawId);
          if (isUnsavedNote(noteId)) throw new Error("the note is not saved yet");
          const thread = await createNoteComment(noteId, { block_id: blockId, quote, text });
          writeComments(noteId, (list) => [...list, thread]);
          return thread;
        },
        replyComment: async (noteId, commentId, text) => {
          const thread = await replyToNoteComment(commentId, text);
          writeComments(noteId, (list) => list.map((c) => (c.id === commentId ? thread : c)));
          return thread;
        },
        setCommentStatus: async (noteId, commentId, status) => {
          const thread = await setNoteCommentStatus(commentId, status);
          writeComments(noteId, (list) => {
            if (status === "deleted") return list.filter((c) => c.id !== commentId);
            // A thread brought back after Delete is not in the list any more.
            return list.some((c) => c.id === commentId)
              ? list.map((c) => (c.id === commentId ? thread : c))
              : [...list, thread].sort((a, b) => a.created_at.localeCompare(b.created_at));
          });
        },

        resolveSuggestion: async (noteId, suggestionId, accept, exit) => {
          await get().flush(noteId);
          const res = await postSuggestionDecision(suggestionId, accept);
          await exit?.(res);
          await reload(noteId);
          followRedraws(res, noteId);
          return res;
        },

        linkTargets: {},
        resolveLinkTarget: (kind, id, opts) => {
          const key = linkTargetKey(kind, id);
          const known = get().linkTargets[key];
          const stale =
            opts?.maxAgeMs !== undefined && Date.now() - (known?.checkedAt ?? 0) >= opts.maxAgeMs;
          if (known && known.status !== "failed" && !stale) return Promise.resolve();
          const inflight = linkRequests.get(key);
          if (inflight) return inflight;
          const req: Promise<void> = lookUpLinkTarget(kind, id)
            .then((info) => {
              // A re-check lost in transit says nothing new: what was
              // known stays (only a 404 makes a known target dead).
              set((s) =>
                info.status === "failed" && s.linkTargets[key]?.status === "ok"
                  ? s
                  : { linkTargets: { ...s.linkTargets, [key]: info } },
              );
            })
            .finally(() => linkRequests.delete(key));
          linkRequests.set(key, req);
          return req;
        },

        colorNames: {},
        loadColors: () => {
          colorsRequest ??= listMarkColors()
            .then((rows) => {
              set({ colorNames: Object.fromEntries(rows.map((r) => [r.color, r.name])) });
            })
            .catch(() => {
              colorsRequest = null; // try again next time
            });
          return colorsRequest;
        },
      };
    },
    {
      name: "paperhub-notes-v1",
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({
        focusOn: s.focusOn,
        followOn: s.followOn,
        tocOn: s.tocOn,
        tablePreset: s.tablePreset,
        lastColor: s.lastColor,
        tableGuides: s.tableGuides,
        folded: s.folded,
      }),
      // A saved preset this build does not know is ignored (the default
      // stays); an older build's global table style is dropped.
      merge: (saved, current) => {
        const s = { ...((saved ?? {}) as Partial<NotesStore> & { tableStyle?: unknown }) };
        delete s.tableStyle;
        const preset = PRESETS.includes(s.tablePreset as Preset) ? s.tablePreset! : current.tablePreset;
        const guides = typeof s.tableGuides === "boolean" ? s.tableGuides : current.tableGuides;
        // A colour this build does not know (or a malformed one) is dropped.
        const lc = s.lastColor as Partial<PickedColor> | null | undefined;
        const lastColor =
          lc && (lc.kind === "text" || lc.kind === "background") && isNoteColor(lc.color)
            ? { kind: lc.kind, color: lc.color }
            : null;
        return { ...current, ...s, tablePreset: preset, tableGuides: guides, lastColor };
      },
    },
  ),
);

// Unsaved drafts live only in this page: while any note holds one, leaving
// or reloading the page asks first (the browser's own prompt).
const askBeforeLeaving = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = "";
};
let leaveGuard = false;
useNotesStore.subscribe((s) => {
  const want = Object.values(s.drafts).some((d) => Object.keys(d).length > 0);
  if (want === leaveGuard || typeof window === "undefined") return;
  leaveGuard = want;
  if (want) window.addEventListener("beforeunload", askBeforeLeaving);
  else window.removeEventListener("beforeunload", askBeforeLeaving);
});
