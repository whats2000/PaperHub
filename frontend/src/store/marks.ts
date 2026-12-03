/** Reading marks (Plan H5b.1): each paper's marks, the colours and their
 * names, and "Show my marks". A new mark lands as a block in the paper's
 * note on the server; an open notes editor is refreshed from there. */
import type { TFunction } from "i18next";
import { useMemo } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import { partsOfNote } from "@/components/notes/parts";
import {
  ApiError,
  createMark,
  deleteMark,
  erasePiece,
  getChunkAnchors,
  addMarkColor,
  deleteMarkColor,
  listMarkColors,
  listMarks,
  patchMarkColor,
  reorderMarkColors,
  restoreMark,
  restorePiece,
  restyleMark,
  splitMark,
  moveTranslationWords,
  putPaperWords,
} from "@/lib/api";
import i18n from "@/lib/i18n";
import { chunkMap, type ChunkMap } from "@/lib/marks/anchor";
import { lostKind } from "@/lib/marks/findLostQuote";
import { citeBlockOf } from "@/lib/marks/cites";
import { livePieceIndexes, type PenMark } from "@/lib/marks/pieces";
import { MARK_TYPES } from "@/lib/marks/blockTypes";
import { DEFAULT_PALETTE, kindAndStyle } from "@/lib/marks/palette";
import {
  keepCaretLine,
  notesShowingMark,
  onMarkBlocksChanged,
  onPaperMarksChanged,
  useNotesStore,
} from "@/store/notes";
import type {
  CiteAt,
  Mark,
  MarkColor,
  MarkColorInfo,
  MarkColorPatch,
  MarkCreated,
  MarkIn,
  MarkKind,
  MarkLook,
  MarkLookPatch,
  MarkStyle,
  SplitResult,
  MarkPiece,
  TrNow,
} from "@/types/notes";

/** The delete notice is short: Ctrl+Z undoes the delete any time later
 * [user, 2026-11-19]. */
const DELETE_NOTICE_MS = 2000;
/** One notice for a mark's delete (and its undo): a new one replaces it. */
const DELETE_TOAST = "mark-deleted";
/** The one "marked on the new translation · Undo" notice. */
export const MOVED_TOAST = "tr-many-moved";
let movedShown = false;

/** Takes that notice away (Ctrl+Z, another paper), if it is up. */
export function dismissMovedNotice(): void {
  if (!movedShown) return;
  movedShown = false;
  toast.dismiss(MOVED_TOAST);
}

/** The server no longer has what the client acted on (another tab, the
 * note pane, an earlier request): stale state, not a failure. */
function isStale(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 409 || err.status === 404);
}

/** How a move of a mark's words ended: saved; not saved because the
 * translation changed meanwhile (`stale`: the newest text is offered);
 * not saved because the mark or its block changed elsewhere (`gone`:
 * looked at again quietly, the move ends); or a real failure (said). */
export type MoveResult = "moved" | "stale" | "gone" | "failed";

/** A move's answer: the mark, what it was just before, and (revived) the
 * block id it had while deleted. */
type Moved = Mark & {
  revived_from?: string;
  prior?: { pieces: MarkPiece[]; status: Mark["status"]; deleted_at?: string | null };
};

/** One undoable mark action in the reader. A split is not one: the server
 * has no way to join two marks back (see the SRS). */
export type MarkAction =
  /** Marks deleted (one, or a note edit's several). */
  | { kind: "delete"; marks: [paperId: number, mark: Mark][] }
  /** A new mark (`cite`: it landed as an inline citation at that offset,
   * `newBlock`: in a paragraph made for it). */
  | { kind: "create"; paperId: number; mark: Mark; cite?: { blockId: string; offset: number; newBlock: boolean } }
  /** A highlighter stroke joined to an existing mark: its new pieces. */
  | { kind: "join"; paperId: number; markId: string; indexes: number[] }
  /** One piece erased (`deleted`: that left the mark empty, so it went). */
  | { kind: "erase"; paperId: number; mark: Mark; index: number; deleted: boolean }
  /** A mark drawn another way: only what changed, and the remembered
   * colour before and after (the same: the pick left it alone). */
  | {
      kind: "restyle";
      markId: string;
      before: MarkLookPatch;
      after: MarkLookPatch;
      pen: { before: MarkColor; after: MarkColor };
    }
  /** A mark whose translated words were gone, put on words of the new
   * translation (`after`) from where it was (`before`: its own words, null,
   * or other new words). */
  | {
      kind: "move";
      paperId: number;
      markId: string;
      before: TrNow | null;
      after: TrNow;
      /** It was deleted (a quote block whose reference was lost): brought
       * back on that block; its undo deletes it again on `from`. */
      /** `at`: when it was deleted, put back by its undo (a paste after a
       * cut matches a mark to its block's delete by it). */
      revived?: { on: string; from: string; mark: Mark; at?: string | null };
    }
  /** A mark on the paper's own words put back on words of it from its
   * quote block (its reference lost): `before` / `after` its pieces; a
   * deleted one came back on `revived.on` (its undo deletes it again on
   * `revived.from`). */
  | {
      kind: "words";
      paperId: number;
      markId: string;
      before: MarkPiece[];
      after: MarkPiece[];
      marked: string;
      /** `at`: when it was deleted, put back by its undo (a paste after a
       * cut matches a mark to its block's delete by it). */
      revived?: { on: string; from: string; mark: Mark; at?: string | null };
    }
  /** One user action that made several (a stroke or a selection across
   * sections): undone and redone together. */
  | { kind: "group"; actions: MarkAction[] };

/** The history keeps this many actions (the oldest go first). */
const HISTORY_MAX = 100;

/** The reader's mark actions, newest last: Ctrl+Z undoes the newest, then
 * the one before; Ctrl+Shift+Z / Ctrl+Y redo. No time limit, like any
 * app's undo; kept in memory while the page is open [user, 2026-11-19]. */
let undoStack: MarkAction[] = [];
let redoStack: MarkAction[] = [];

/** Applies an action's inverse (`undo`) or the action again (set by the store). */
let applyHandler: ((action: MarkAction, undo: boolean) => void) | null = null;

/** Who shows a mark an undo or redo drew another way (the reader). */
const restyledListeners = new Set<(markId: string) => void>();

/** Registers `fn` to hear of marks an undo or a redo restyled. */
export function onMarkRestyled(fn: (markId: string) => void): () => void {
  restyledListeners.add(fn);
  return () => restyledListeners.delete(fn);
}

/** One user action that makes several mark actions (a stroke across
 * sections): only the creates handed this group join its history entry. */
export interface MarkActionGroup {
  readonly actions: MarkAction[];
}

/** Runs one user action whose creates (given the group) become one
 * history entry, one Ctrl+Z. A create without the group is its own entry. */
export async function groupMarkActions<T>(run: (group: MarkActionGroup) => Promise<T>): Promise<T> {
  const group: MarkActionGroup = { actions: [] };
  try {
    return await run(group);
  } finally {
    const [first, ...rest] = group.actions;
    if (first && !rest.length) record(first);
    else if (first) record({ kind: "group", actions: group.actions });
  }
}

/** A new action: undoable, and what was undone can no longer be redone.
 * In a group: held there until the group ends. */
function record(action: MarkAction, group?: MarkActionGroup): void {
  if (group) {
    group.actions.push(action);
    return;
  }
  undoStack.push(action);
  if (undoStack.length > HISTORY_MAX) undoStack.splice(0, undoStack.length - HISTORY_MAX);
  redoStack = [];
}

/** Undoes one action of the history (already undone: nothing). */
function undoAction(action: MarkAction): void {
  const i = undoStack.indexOf(action);
  if (i < 0) return;
  undoStack.splice(i, 1);
  redoStack.push(action);
  applyHandler?.(action, true);
}

/** Does the newest undone action again. */
function redoLast(): void {
  const action = redoStack.pop();
  if (!action) return;
  undoStack.push(action);
  applyHandler?.(action, false);
}

/** An action that never happened after all (its request failed). */
function forgetAction(action: MarkAction): void {
  undoStack = undoStack.filter((a) => a !== action);
  redoStack = redoStack.filter((a) => a !== action);
}

/** Drops from the history the deletes of marks whose blocks are back (the
 * note's own undo brought them): undoing or redoing them would act on a
 * mark that is not as they left it. */
function forgetDeletesOf(blockIds: ReadonlySet<string>): void {
  const stale = (a: MarkAction): boolean =>
    a.kind === "delete" ? a.marks.some(([, m]) => blockIds.has(m.block_id)) : a.kind === "group" && a.actions.some(stale);
  undoStack = undoStack.filter((a) => !stale(a));
  redoStack = redoStack.filter((a) => !stale(a));
}

/** "Removed from the paper and the note", with Undo (of this action) and
 * the Ctrl+Z hint. */
function announceDeleted(action: MarkAction): void {
  const t = i18n.t.bind(i18n) as TFunction;
  toast(t("notes:marks.removedBoth", "Removed from the paper and the note"), {
    id: DELETE_TOAST,
    duration: DELETE_NOTICE_MS,
    description: t("notes:marks.undoHint", "Ctrl+Z to undo"),
    action: { label: t("notes:marks.undo", "Undo"), onClick: () => undoAction(action) },
  });
}

/** Test isolation: forget the undo / redo history. */
export function resetMarkHistory(): void {
  undoStack = [];
  redoStack = [];
}

/** Ctrl+Z (Cmd+Z) outside a text field undoes the newest mark action;
 * Ctrl+Shift+Z and Ctrl+Y redo. A text field (the note editor) keeps its
 * own undo; a colour pill is not one, though it can sit in the editor. */
export function undoKey(e: KeyboardEvent): void {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  const redo = (key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey);
  const undo = key === "z" && !e.shiftKey;
  if (!redo && !undo) return;
  const el = e.target;
  if (
    el instanceof HTMLElement &&
    !el.closest("[data-mark-pill]") &&
    (el.isContentEditable || el.closest("input, textarea, select, [contenteditable]"))
  ) {
    return;
  }
  if (undo) {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    e.preventDefault();
    undoAction(last);
  } else {
    if (!redoStack.length) return;
    e.preventDefault();
    redoLast();
  }
}
if (typeof window !== "undefined") window.addEventListener("keydown", undoKey);

interface MarksState {
  marksByPaper: Record<number, Mark[]>;
  /** Each paper's chunk spans, once loaded (absent: not loaded, or the
   * request failed — `ensureChunks` tries again). */
  chunksByPaper: Record<number, ChunkMap>;
  colors: MarkColorInfo[];
  /** "Show my marks": off hides every mark on the paper (kept, not deleted). */
  showMarks: boolean;
  /** What a jump to a mark showed for the moment (a hidden colour, Show my
   * marks off): each later jump there offers to hide it again, until it is
   * hidden again or made visible for good. */
  shownForNow: { colors: MarkColor[]; marks: boolean };
  setShowMarks: (on: boolean) => void;
  /** The Box tool (PDF pages): a drag draws a box instead of selecting
   * text. Turning it on turns the highlighter off. */
  boxOn: boolean;
  setBoxOn: (on: boolean) => void;
  /** The highlighter: every drag marks at once in `penColor` (the colour
   * chosen last, remembered). Turning it on turns Box off. */
  penOn: boolean;
  penColor: MarkColor;
  /** The style a selection is marked in (the popover's choice, remembered). */
  markStyle: MarkStyle;
  setMarkStyle: (style: MarkStyle) => void;
  /** Adds a labelled colour (the label is required); resolves to its key,
   * or rejects with the server's reason. */
  addColor: (hex: string, name: string) => Promise<MarkColor>;
  /** Deletes a custom colour no mark uses (the server refuses otherwise). */
  deleteColor: (color: MarkColor) => Promise<void>;
  /** The palette in this order (shown at once, put back on failure). */
  reorderColors: (order: MarkColor[]) => Promise<void>;
  /** The marks the pen made since it was turned on: a stroke joins one of
   * them. Turning the pen off ends the session. */
  penSession: PenMark[];
  setPen: (on: boolean, color?: MarkColor) => void;
  notePenMark: (mark: PenMark) => void;
  /** Loads a paper's marks and chunk spans. */
  loadPaper: (paperId: number) => Promise<void>;
  /** The paper's marks again, as the server has them (the reconcile after a
   * timed-out op): merged so a mark created while the request was out
   * stays, and dropped when aborted or overtaken by a newer refetch. Marks
   * only: the chunk anchors are not fetched. */
  refetchMarks: (paperId: number, signal?: AbortSignal) => Promise<void>;
  loadColors: () => Promise<void>;
  /** Renames a colour or shows / hides its marks (shown at once, kept on
   * the server; put back with a toast when the server refuses). */
  patchColor: (color: MarkColor, patch: MarkColorPatch) => Promise<void>;
  /** The paper's chunk spans, loading them (again) when they aren't here
   * yet. Throws when they can't be had. */
  ensureChunks: (paperId: number) => Promise<ChunkMap>;
  /** Saves a mark (its block lands in the paper's note), with no toast:
   * the card or the pane opens at it; unless `silent`, a failure is said
   * in a toast. With `group`, its undo joins that user action's entry. */
  create: (body: MarkIn, opts?: { silent?: boolean; signal?: AbortSignal; group?: MarkActionGroup }) => Promise<MarkCreated>;
  /** Deletes a mark and its block, with Undo (then Delete again). */
  remove: (markId: string) => Promise<void>;
  /** Erases one piece of a mark and keeps the rest, with Undo (then Erase
   * again); when the server finds the mark empty it is deleted (Undo, then
   * Delete again). Waits for pending strokes (`queueMarkOp`). */
  erase: (markId: string, index: number) => Promise<void>;
  /** The newest piece of a joined mark becomes its own mark. */
  split: (markId: string) => Promise<void>;
  /** Moves a mark whose translated words are gone onto words of the new
   * translation (`now`), or back to its own words (null): the mark as the
   * server then has it, or null when it couldn't (said in a toast). */
  moveWords: (markId: string, now: TrNow | null, opts?: { undo?: boolean }) => Promise<Mark | null>;
  /** 確認 in the reader: puts a mark whose translated words are gone onto
   * `now`, one history entry (Ctrl+Z, the notice's Undo). `stale`: those
   * words are not in the paragraph's translation any more (it was just
   * translated again), so nothing changed and nothing is said. */
  moveMark: (markId: string, now: TrNow, opts?: { lost?: Mark }) => Promise<MoveResult>;
  /** A mark on the paper's own words whose quote block lost its reference,
   * put on `pieces` (the words confirmed in the reader) as the same mark;
   * `lost`: it was deleted (its block's copy). One history entry, with the
   * notice's 復原. */
  putBackWords: (markId: string, pieces: MarkPiece[], opts: { marked: string; lost?: Mark }) => Promise<MoveResult>;
  /** Draws a mark another way: shown at once on the paper and in the notes,
   * saved in the order picked, undone with Ctrl+Z (no toast). A picked
   * colour is remembered. A highlight always has a colour: made one with
   * none, the mark takes the remembered colour. `known`: what the mark is,
   * when its paper's marks aren't loaded (its block says). */
  restyle: (markId: string, patch: MarkLookPatch, known?: MarkLook & { kind: MarkKind }) => Promise<void>;
}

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

/** Marks the server re-judged (a paragraph translated again): the paper's
 * marks and their open notes as the server now has them. */
export function marksChanged(paperId: number, markIds: readonly string[]): void {
  void useMarksStore
    .getState()
    .refetchMarks(paperId)
    .then(() => {
      const list = useMarksStore.getState().marksByPaper[paperId] ?? [];
      const notes = new Set(list.filter((m) => markIds.includes(m.id)).map((m) => m.note_id));
      notes.forEach((id) => refreshNote(id));
    })
    .catch(() => undefined);
}

/** Shows a note's new state in an open editor (the server changed it). */
function refreshNote(noteId: number | undefined): void {
  if (noteId === undefined) return;
  const notes = useNotesStore.getState();
  if (notes.notes[noteId]) void notes.loadNote(noteId).catch(() => undefined);
  // The mark made the note: an empty one shown for its paper shows it.
  else void notes.noteAppeared(noteId).catch(() => undefined);
}

/** Before a mark asks where it goes: the paper's note's last caret line,
 * even an empty one just made with Enter, and every edit not yet saved
 * reach the server first, so the mark lands at the caret and the note's
 * reload after it shows the user's edits. [user, 2026-11-23] */
export async function settleMarkPlace(paperId: number): Promise<void> {
  const n = useNotesStore.getState();
  const noteId = n.byTarget[`paper:${paperId}`];
  if (noteId === undefined || !n.notes[noteId]) return;
  if (n.quoteTarget?.noteId !== noteId) keepCaretLine(noteId);
  await n.flush(noteId).catch(() => undefined);
}

/** Where in the paper's note a new mark should go: right after the block
 * "Quote from the paper" marked, else right after the block the caret was
 * last in this visit (pane or card). Null (never placed, a reload, or that
 * block is gone) lets the server put it right after the block the user
 * last edited, else at the end of the note. [user, 2026-11-19 / 11-22] */
export function markHint(paperId: number): string | null {
  const n = useNotesStore.getState();
  const noteId = n.byTarget[`paper:${paperId}`];
  if (noteId === undefined) return null;
  if (n.quoteTarget?.noteId === noteId) return n.quoteTarget.blockId;
  const last = n.lastCaret[noteId];
  if (!last) return null;
  const blocks = n.notes[noteId]?.blocks;
  // A loaded note shows whether the block is still there; else the server checks.
  if (blocks && !blocks.some((b) => b.id === last)) return null;
  return last;
}

/** Where a short mark's inline citation goes: the note's last caret block
 * and offset (unknown offset: the block's end), else no block, and the
 * server takes the end of the block the user last edited (else a new
 * paragraph at the note's end). Null when "Quote from the paper" asked
 * for a reference block. [user, 2026-11-21 / 11-22] */
export function inlineCiteAt(paperId: number): CiteAt | null {
  const n = useNotesStore.getState();
  const noteId = n.byTarget[`paper:${paperId}`];
  if (noteId === undefined) return { block_id: null, offset: null };
  if (n.quoteTarget?.noteId === noteId) return null;
  const last = n.lastCaret[noteId];
  const blocks = n.notes[noteId]?.blocks;
  if (!last || (blocks && !blocks.some((b) => b.id === last))) return { block_id: null, offset: null };
  return { block_id: last, offset: n.lastCaretOffset[noteId] ?? null };
}

/** Focus: the marks quoted in the focused note of this paper's note (null
 * when Focus is off), so the others fade on the paper. */
export function useMarkFocusIds(paperId: number | null): ReadonlySet<string> | null {
  const noteId = useNotesStore((s) => (paperId === null ? undefined : s.byTarget[`paper:${paperId}`]));
  const focusOn = useNotesStore((s) => s.focusOn);
  const active = useNotesStore((s) => (noteId === undefined ? null : (s.activePart[noteId] ?? null)));
  const blocks = useNotesStore((s) => (noteId === undefined ? undefined : s.notes[noteId]?.blocks));
  return useMemo(() => {
    if (!focusOn || active === null || !blocks) return null;
    const part = partsOfNote(blocks).find((p) => p.id === active);
    if (!part) return null;
    return new Set(
      part.blocks.map((b) => b.props?.markId).filter((m): m is string => typeof m === "string" && m !== ""),
    );
  }, [focusOn, active, blocks]);
}

/** Mark operations that must not overtake each other: highlighter strokes
 * (a join), erase, restore, split and delete run one after another, in the
 * order the user made them. */
let markOps: Promise<unknown> = Promise.resolve();

/** How long one queued operation may take before it is given up. */
export const MARK_OP_TIMEOUT_MS = 20_000;
let opTimeoutMs = MARK_OP_TIMEOUT_MS;

/** A queued mark operation that took too long (it was aborted). */
export class MarkOpTimeout extends Error {
  constructor() {
    super("mark operation timed out");
  }
}

export interface MarkOpOptions {
  /** Says the op timed out (its own error toast). */
  onTimeout?: () => void;
  /** The paper the op changes: after a timeout its marks are fetched again. */
  paperId?: number | null;
}

/** Runs `op` within `ms`, else aborts it and fails with `MarkOpTimeout`. */
function within<T>(ms: number, op: (signal: AbortSignal) => Promise<T>, onTimeout?: () => void): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      onTimeout?.();
      reject(new MarkOpTimeout());
    }, ms);
  });
  return Promise.race([op(ctl.signal), late]).finally(() => clearTimeout(timer));
}

/** After a timeout: the paper's marks as the server has them. The request
 * may have landed there (the answer just came too late), so the client's
 * copy can't be trusted; the next queued op sees the refetched marks. */
async function reconcile(paperId: number): Promise<void> {
  await within(opTimeoutMs, (signal) => useMarksStore.getState().refetchMarks(paperId, signal)).catch(() => undefined);
}

/** Runs `op` after every operation queued before it. Each gets at most
 * `MARK_OP_TIMEOUT_MS`: then its requests are aborted (`signal`), `onTimeout`
 * says so (the op's own error toast), it fails with `MarkOpTimeout`, the
 * paper's marks are fetched again (`paperId`), and only then does the queue
 * carry on, so one hung request never blocks later strokes, erases, splits
 * or deletes, and a Retry sees what actually landed. An op stays quiet about
 * a failure once its signal has aborted (the timeout said it). */
export function queueMarkOp<T>(op: (signal: AbortSignal) => Promise<T>, opts: MarkOpOptions = {}): Promise<T> {
  const run = markOps.then(() => within(opTimeoutMs, op, opts.onTimeout));
  markOps = run.catch((err: unknown) =>
    err instanceof MarkOpTimeout && typeof opts.paperId === "number" ? reconcile(opts.paperId) : undefined,
  );
  return run;
}

/** Test isolation: forget pending mark operations (and set the timeout). */
export function resetMarkOps(timeoutMs = MARK_OP_TIMEOUT_MS): void {
  looksOut.clear();
  looksUnder.clear();
  markOps = Promise.resolve();
  opTimeoutMs = timeoutMs;
}

let colorsRequest: Promise<void> | null = null;
/** Per paper, the latest refetch: an older one's answer is dropped. */
const refetchGen = new Map<number, number>();
/** A sequence of local mark changes that don't wait in the queue (a create,
 * a join), and each mark's last one, so a refetch sent before the change
 * neither drops nor overwrites it. Kept only while a refetch is out: the
 * `since` of each refetch in flight. */
let changeSeq = 0;
const changedAt = new Map<string, number>();
const refetchesOut: number[] = [];

function noteLocalChange(markId: string): void {
  changeSeq += 1;
  if (refetchesOut.length > 0) changedAt.set(markId, changeSeq);
}

/** Restyles shown but not yet answered, oldest first, per mark, and the
 * look the server last had under them: whatever else brings the mark's row
 * in meanwhile is shown with them on top. */
const looksOut = new Map<string, MarkLookPatch[]>();
const looksUnder = new Map<string, MarkLook>();

const lookOf = (m: { style?: MarkStyle | null; color: MarkColor | null }): MarkLook => ({
  style: m.style ?? null,
  color: m.color,
});

/** A mark as it came from the server, with its waiting restyles on top. */
function withLooks(m: Mark): Mark {
  const out = looksOut.get(m.id);
  if (!out) return m;
  looksUnder.set(m.id, lookOf(m));
  return Object.assign({}, m, ...out) as Mark;
}

/** Forgets the changes no refetch in flight was sent before. */
function pruneLocalChanges(): void {
  if (refetchesOut.length === 0) {
    changedAt.clear();
    return;
  }
  const oldest = Math.min(...refetchesOut);
  for (const [id, seq] of changedAt) if (seq <= oldest) changedAt.delete(id);
}

/** Test hook: how many local changes are remembered. */
export function trackedMarkChanges(): number {
  return changedAt.size;
}
const chunkRequests = new Map<number, Promise<ChunkMap>>();

export const useMarksStore = create<MarksState>()(
  persist(
    (set, get) => {
      const t = i18n.t.bind(i18n) as TFunction;
      const put = (paperId: number, fn: (list: Mark[]) => Mark[]) =>
        set((s) => ({ marksByPaper: { ...s.marksByPaper, [paperId]: fn(s.marksByPaper[paperId] ?? []) } }));

      /** Deletes a mark, after any pending stroke has saved (a join to it
       * lands first, so it can't bring the mark back). */
      const removeNow = async (markId: string, signal: AbortSignal): Promise<void> => {
        const entry = Object.entries(get().marksByPaper)
          .map(([pid, list]) => [Number(pid), list.find((m) => m.id === markId)] as const)
          .find(([, m]) => m !== undefined);
        if (!entry) return;
        const [paperId, mark] = entry as [number, Mark];
        put(paperId, (list) => list.filter((m) => m.id !== markId));
        try {
          await deleteMark(markId, signal);
        } catch (err) {
          // Timed out: the delete may have landed; the refetch decides. Stale
          // (already gone): done, the server is asked what it has. Only a
          // definite failure puts the mark back.
          if (signal.aborted) return;
          if (isStale(err)) {
            resync(paperId);
          } else {
            put(paperId, (list) => (list.some((m) => m.id === markId) ? list : [...list, mark]));
            toast.error(t("notes:marks.deleteFailed", "Couldn't delete the mark."));
            return;
          }
        }
        refreshNote(mark.note_id);
        const action: MarkAction = { kind: "delete", marks: [[paperId, mark]] };
        record(action);
        announceDeleted(action);
      };

      /** The server's marks for a paper, quietly (stale state resolved). */
      const resync = (paperId: number) => void get().refetchMarks(paperId).catch(() => undefined);

      /** One step of an undo or redo, in the mark-op queue. Stale state
       * (409/404: the editor's undo, another tab got there first) resyncs
       * quietly; only a real failure says so. */
      const historyStep = (paperId: number, step: (signal: AbortSignal) => Promise<void>) => {
        const failed = () => toast.error(t("notes:marks.historyFailed", "Couldn't change the mark."));
        void queueMarkOp(async (signal) => {
          try {
            await step(signal);
          } catch (err) {
            if (signal.aborted) return;
            if (isStale(err)) resync(paperId);
            else failed();
          }
        }, { onTimeout: failed, paperId }).catch(() => undefined);
      };

      /** A deleted mark and its block back (no toast: it shows); `citeAt`:
       * its inline citation back there. */
      const restoreStep = (paperId: number, mark: Mark, citeAt?: CiteAt) =>
        historyStep(paperId, async (signal) => {
          try {
            await (citeAt ? restoreMark(mark.id, signal, citeAt) : restoreMark(mark.id, signal));
          } catch (err) {
            // Already back (the editor's undo, another tab): the server's copy.
            if (signal.aborted || !isStale(err)) throw err;
            resync(paperId);
          }
          put(paperId, (list) => (list.some((m) => m.id === mark.id) ? list : [...list, withLooks(mark)]));
          refreshNote(mark.note_id);
        });

      /** A mark and its block deleted again, with no notice; `cite`: its
       * inline citation taken out too. */
      const deleteStep = (paperId: number, mark: Mark, cite?: { dropBlock: string | null }) =>
        historyStep(paperId, async (signal) => {
          put(paperId, (list) => list.filter((m) => m.id !== mark.id));
          try {
            await (cite ? deleteMark(mark.id, signal, cite) : deleteMark(mark.id, signal));
          } finally {
            refreshNote(mark.note_id);
          }
        });

      /** One piece erased (`erase`) or put back, as the server then has the mark. */
      const pieceStep = (paperId: number, markId: string, index: number, erase: boolean, fallback?: Mark) =>
        historyStep(paperId, async (signal) => {
          const here = find(markId)?.[1];
          // Erasing a piece that is no longer live here (split off since):
          // nothing to take back; the server's copy decides.
          if (erase && here && !livePieceIndexes(here.pieces).includes(index)) {
            resync(paperId);
            return;
          }
          const res = await (erase ? erasePiece : restorePiece)(markId, index, signal);
          const prev = here ?? fallback;
          if (res.deleted_at !== null) put(paperId, (list) => list.filter((m) => m.id !== markId));
          else if (prev) upsert(paperId, prev, res);
          else resync(paperId);
          refreshNote(prev?.note_id);
        });

      /** The mark's look as it should show now: the server's with its
       * waiting restyles on top, on the paper and in the loaded notes. */
      const showLook = (markId: string) => {
        const under = looksUnder.get(markId);
        if (!under) return;
        const look = Object.assign({}, under, ...(looksOut.get(markId) ?? [])) as MarkLook;
        const at = find(markId);
        if (at) {
          noteLocalChange(markId);
          put(at[0], (list) => list.map((m) => (m.id === markId ? { ...m, ...look } : m)));
        }
        useNotesStore.getState().showMarkLook(markId, look);
      };

      /** Shows a restyle now and saves it after the operations queued before
       * it. `undone`: it never happened (its request failed). */
      const sendLook = (
        markId: string,
        patch: MarkLookPatch,
        known?: MarkLook,
        undone?: () => void,
      ): Promise<void> => {
        const mine = { ...patch };
        const here = find(markId)?.[1];
        const now = here ? lookOf(here) : (known ?? blockLook(markId));
        if (!looksOut.has(markId) && now) looksUnder.set(markId, now);
        looksOut.set(markId, [...(looksOut.get(markId) ?? []), mine]);
        showLook(markId);
        let settled = false;
        /** Its answer is in (`saved`: the look the server has now). */
        const settle = (saved?: MarkLook) => {
          if (settled) return;
          settled = true;
          if (saved) looksUnder.set(markId, saved);
          const rest = (looksOut.get(markId) ?? []).filter((p) => p !== mine);
          if (rest.length) looksOut.set(markId, rest);
          else looksOut.delete(markId);
          showLook(markId);
          if (!rest.length) looksUnder.delete(markId);
        };
        const failed = () => {
          settle();
          undone?.();
          toast.error(t("notes:marks.historyFailed", "Couldn't change the mark."));
        };
        const paperId = paperOf(markId);
        return queueMarkOp(
          async (signal) => {
            // What was typed in the notes showing it goes first: neither
            // change is then based on a note without the other.
            for (const id of notesShowingMark(markId)) {
              await useNotesStore.getState().flush(id).catch(() => undefined);
            }
            if (signal.aborted) return;
            try {
              const { mark, redrawn } = await restyleMark(markId, mine, signal);
              if (signal.aborted) return;
              settle(lookOf(mark));
              const at = find(markId);
              if (at) {
                put(at[0], (list) => list.map((m) => (m.id === markId ? { ...m, block_props: mark.block_props } : m)));
              }
              for (const r of redrawn) useNotesStore.getState().markBlocksRedrawn(r.note_id, r.revision, r.blocks);
            } catch (err) {
              if (signal.aborted) return;
              if (!isStale(err)) {
                failed();
                return;
              }
              // The mark is gone (its block deleted, another tab): what
              // the server has is shown.
              settle();
              undone?.();
              const pid = paperOf(markId);
              if (pid !== null) resync(pid);
              notesShowingMark(markId).forEach(refreshNote);
            }
          },
          { onTimeout: failed, paperId },
        ).catch(() => undefined);
      };

      /** The look of a mark whose paper isn't loaded, from a block showing it. */
      const blockLook = (markId: string): MarkLook | undefined => {
        for (const id of notesShowingMark(markId)) {
          const p = useNotesStore.getState().notes[id]!.blocks.find(
            (b) => MARK_TYPES.has(b.type) && b.props.markId === markId,
          )!.props;
          return {
            style: ((p.style as MarkStyle | undefined) || null) ?? null,
            color: ((p.color as MarkColor | undefined) || null) ?? null,
          };
        }
        return undefined;
      };

      /** The remembered colour from one to another, unless another was
       * chosen since; returns its way back. */
      const movePen = (from: MarkColor, to: MarkColor): (() => void) => {
        if (from === to || get().penColor !== from) return () => undefined;
        set({ penColor: to });
        return () => {
          if (get().penColor === to) set({ penColor: from });
        };
      };

      const restyle: MarksState["restyle"] = (markId, patch, known) => {
        const here = find(markId)?.[1];
        const now = here ? { ...lookOf(here), ...kindAndStyle(here) } : known;
        if (!now) return Promise.resolve();
        const next: MarkLook = { style: now.style, color: now.color };
        if (patch.style && now.kind === "text") next.style = patch.style;
        if (patch.color !== undefined) next.color = patch.color;
        if (next.style === "highlight" && next.color === null) {
          if (now.style === "highlight") return Promise.resolve(); // it needs its colour
          const { colors, penColor } = get();
          next.color = !colors.length || colors.some((c) => c.color === penColor) ? penColor : colors[0]!.color;
        }
        const before: MarkLookPatch = {};
        const after: MarkLookPatch = {};
        if (next.style !== now.style) {
          before.style = now.style;
          after.style = next.style;
        }
        if (next.color !== now.color) {
          before.color = now.color;
          after.color = next.color;
        }
        if (!Object.keys(after).length) return Promise.resolve();
        // A stroke joins only marks drawn as the pen draws.
        set((s) => ({ penSession: s.penSession.filter((m) => m.id !== markId) }));
        const was = get().penColor;
        const unpen = after.color ? movePen(was, after.color) : () => undefined;
        const action: MarkAction = { kind: "restyle", markId, before, after, pen: { before: was, after: get().penColor } };
        record(action);
        return sendLook(markId, after, { style: now.style, color: now.color }, () => {
          unpen();
          forgetAction(action);
        });
      };

      /** A note came in from the server: its blocks show their marks'
       * waiting restyles, and a block drawn another way than its mark here
       * means the paper's marks changed elsewhere. */
      useNotesStore.subscribe((s, prev) => {
        if (s.reloads === prev.reloads) return;
        const papers = new Set<number>();
        for (const id of Object.keys(s.reloads).map(Number)) {
          if (s.reloads[id] === prev.reloads[id]) continue;
          for (const b of s.notes[id]?.blocks ?? []) {
            const markId = b.props.markId;
            if (!MARK_TYPES.has(b.type) || typeof markId !== "string") continue;
            if (looksOut.has(markId)) {
              showLook(markId);
              continue;
            }
            const at = find(markId);
            if (!at) continue;
            const look = { ...lookOf(at[1]), ...kindAndStyle(at[1]) };
            const drawn = kindAndStyle({ kind: at[1].kind, style: (b.props.style as string | undefined) ?? null });
            if (((b.props.color as string | undefined) || null) !== look.color || drawn.style !== look.style) papers.add(at[0]);
          }
        }
        papers.forEach(resync);
      });

      /** An action's inverse (`undo`), or the action again. */
      const applyAction = (action: MarkAction, undo: boolean) => {
        switch (action.kind) {
          case "group":
            // Undo the newest first; redo in the order made.
            for (const a of undo ? [...action.actions].reverse() : action.actions) applyAction(a, undo);
            return;
          case "delete":
            for (const [pid, m] of action.marks) {
              if (undo) restoreStep(pid, m);
              else deleteStep(pid, m);
            }
            return;
          case "create": {
            // A short mark's chip goes with the undo and comes back with the redo.
            const cite = action.cite;
            if (undo) deleteStep(action.paperId, action.mark, cite && { dropBlock: cite.newBlock ? cite.blockId : null });
            else restoreStep(action.paperId, action.mark, cite && { block_id: cite.blockId, offset: cite.offset });
            return;
          }
          case "join":
            // Undo takes the stroke's pieces off again (newest first).
            for (const i of undo ? [...action.indexes].reverse() : action.indexes) {
              pieceStep(action.paperId, action.markId, i, undo);
            }
            return;
          case "erase":
            pieceStep(action.paperId, action.mark.id, action.index, !undo, action.mark);
            return;
          case "move":
            dismissMovedNotice();
            if (action.revived) {
              void reviveStep(action, undo);
              return;
            }
            void moveWords(action.markId, undo ? action.before : action.after, { undo }).then((m) => {
              // Back onto other new words that a translation since has lost:
              // it waits again, and says why.
              if (undo && action.before && m?.status === "translation_changed") {
                movedShown = true;
                toast(
                  t("notes:trMany.undoneGone", "Undone, but the words it was on last time are no longer in the new translation"),
                  { id: MOVED_TOAST },
                );
              }
            });
            return;
          case "words":
            void wordsStep(action, undo);
            return;
          case "restyle": {
            const { before, after } = action.pen;
            const [from, to] = undo ? [after, before] : [before, after];
            const unpen = movePen(from, to);
            void sendLook(action.markId, undo ? action.before : action.after, undefined, unpen);
            restyledListeners.forEach((fn) => fn(action.markId));
            return;
          }
        }
      };

      /** Whether the mark's own note still shows it other than in this
       * block: an inline citation of it, or another block of it. The
       * server's rule (notes/ops.py `keep_used`): a copy in another note
       * does not keep it, so its delete is said and undoable here too. */
      const stillUsed = (noteId: number, markId: string, blockId: string): boolean =>
        (useNotesStore.getState().notes[noteId]?.blocks ?? []).some(
          (b) =>
            b.id !== blockId &&
            ((MARK_TYPES.has(b.type) && b.props.markId === markId) || citeBlockOf([b], markId) !== null),
        );

      /** A note change deleted mark blocks or put one back (or the server
       * changed the note out of sight: `change` null): the reader follows
       * at once, and a delete says so with Undo. */
      onMarkBlocksChanged((noteId, change) => {
        // The editor's undo put a mark block back (the server revived its
        // mark): the reader's record of that delete is over, or its redo
        // would delete a live mark.
        if (change?.back?.length) forgetDeletesOf(new Set(change.back));
        const papers = new Set<number>();
        const gone: [number, Mark][] = [];
        let kept = false;
        for (const [pid, list] of Object.entries(get().marksByPaper)) {
          for (const m of list) {
            if (m.note_id !== noteId) continue;
            papers.add(Number(pid));
            if (!change?.deleted.includes(m.block_id)) continue;
            // Another live block still uses it (an inline citation of it, a
            // copy of its block): the server keeps it, so nothing is
            // restored or reloaded and the editor's own undo stays whole. Its
            // paper's marks are fetched again: on a copy, its block is that.
            if (stillUsed(noteId, m.id, m.block_id)) {
              kept = true;
              continue;
            }
            gone.push([Number(pid), m]);
          }
        }
        for (const [key, id] of Object.entries(useNotesStore.getState().byTarget)) {
          const pid = Number(key.slice("paper:".length));
          if (id === noteId && key.startsWith("paper:") && get().marksByPaper[pid]) papers.add(pid);
        }
        if (change && !gone.length && !change.revived && !kept) return;
        for (const [pid, m] of gone) put(pid, (list) => list.filter((x) => x.id !== m.id));
        papers.forEach(resync);
        if (gone.length) {
          const action: MarkAction = { kind: "delete", marks: gone };
          record(action);
          announceDeleted(action);
        }
      });

      /** A mark changed colour or style (from any note, e.g. an agent's
       * edit of a chat note's copy): its paper's marks are fetched again. */
      onPaperMarksChanged((paperIds) => {
        for (const pid of paperIds) if (get().marksByPaper[pid]) resync(pid);
      });

      // Ctrl+Z and the notice's Undo bring marks back through it.
      applyHandler = applyAction;

      const remove = (markId: string): Promise<void> =>
        queueMarkOp((signal) => removeNow(markId, signal), {
          onTimeout: () => toast.error(t("notes:marks.deleteFailed", "Couldn't delete the mark.")),
          paperId: paperOf(markId),
        }).catch(() => undefined);

      /** The paper a mark is on (null: not in the store). */
      const paperOf = (markId: string): number | null => {
        for (const [pid, list] of Object.entries(get().marksByPaper)) {
          if (list.some((m) => m.id === markId)) return Number(pid);
        }
        return null;
      };

      /** The paper and mark of an id. */
      const find = (markId: string): [number, Mark] | null => {
        for (const [pid, list] of Object.entries(get().marksByPaper)) {
          const m = list.find((x) => x.id === markId);
          if (m) return [Number(pid), m];
        }
        return null;
      };
      /** A mark as the server returned it, keeping what only the list has. */
      const replace = (paperId: number, prev: Mark, next: Mark) =>
        put(paperId, (list) =>
          list.map((m) =>
            m.id === prev.id ? withLooks({ ...next, note_id: prev.note_id, part_label: prev.part_label }) : m,
          ),
        );

      /** A mark the server has put back (or changed): in the list again. */
      const upsert = (paperId: number, prev: Mark, next: Mark) =>
        put(paperId, (list) => {
          const merged = withLooks({ ...next, note_id: prev.note_id, part_label: prev.part_label });
          return list.some((m) => m.id === next.id)
            ? list.map((m) => (m.id === next.id ? merged : m))
            : [...list, merged];
        });

      /** Erases one piece, after any pending stroke has saved. The server
       * decides whether that leaves the mark empty (then deleted). */
      const eraseNow = async (markId: string, index: number, signal: AbortSignal): Promise<void> => {
        const entry = find(markId);
        if (!entry) return;
        const [paperId, mark] = entry;
        if (!livePieceIndexes(mark.pieces).includes(index)) return;
        let res: Mark;
        try {
          res = await erasePiece(markId, index, signal);
        } catch (err) {
          if (isStale(err)) resync(paperId);
          else if (!signal.aborted) toast.error(t("notes:marks.eraseFailed", "Couldn't erase that piece."));
          return;
        }
        const deleted = res.deleted_at !== null;
        if (deleted) put(paperId, (list) => list.filter((m) => m.id !== markId));
        else replace(paperId, mark, res);
        refreshNote(mark.note_id);
        // Undone with Ctrl+Z; a piece erased shows on the paper (no toast),
        // a mark the erase emptied gets the delete notice.
        const action: MarkAction = { kind: "erase", paperId, mark, index, deleted };
        record(action);
        if (deleted) announceDeleted(action);
      };
      const erase = (markId: string, index: number): Promise<void> =>
        queueMarkOp((signal) => eraseNow(markId, index, signal), {
          onTimeout: () => toast.error(t("notes:marks.eraseFailed", "Couldn't erase that piece.")),
          paperId: paperOf(markId),
        }).catch(() => undefined);

      /** The newest piece its own mark, after any pending stroke has saved;
       * both marks as the server now has them. */
      const split = (markId: string): Promise<void> =>
        queueMarkOp(async (signal) => {
          const entry = find(markId);
          if (!entry) return;
          const [paperId, mark] = entry;
          let made: SplitResult;
          try {
            made = await splitMark(markId, signal);
          } catch (err) {
            if (isStale(err)) resync(paperId);
            else if (!signal.aborted) toast.error(t("notes:marks.splitFailed", "Couldn't split the mark."));
            return;
          }
          const { original, ...fresh } = made;
          replace(paperId, mark, original);
          upsert(paperId, mark, fresh);
          refreshNote(mark.note_id);
        }, {
          onTimeout: () => toast.error(t("notes:marks.splitFailed", "Couldn't split the mark.")),
          paperId: paperOf(markId),
        }).catch(() => undefined);

      /** The mark on new translated words, or back on its own, after the
       * operations queued before it. */
      const moveWords = async (markId: string, now: TrNow | null, opts: { undo?: boolean } = {}): Promise<Mark | null> => {
        const failed = () => toast.error(t("notes:marks.moveFailed", "Couldn't move the mark."));
        let out: Mark | null = null;
        await queueMarkOp(
          async (signal) => {
            const entry = find(markId);
            if (!entry) return;
            const [paperId, mark] = entry;
            try {
              // 復原: the paragraph may have been translated again since; the
              // server then puts it back on its own words (no error).
              out = await moveTranslationWords(markId, now, signal, opts.undo === true);
            } catch (err) {
              if (signal.aborted) return;
              if (isStale(err)) resync(paperId);
              failed();
              return;
            }
            replace(paperId, mark, out);
            refreshNote(mark.note_id);
          },
          { onTimeout: failed, paperId: paperOf(markId) },
        ).catch(() => undefined);
        return out;
      };

      /** A revived mark's undo (deleted again where it was, off the
       * reader) and its redo (back on its block and words). */
      const reviveStep = (action: Extract<MarkAction, { kind: "move" }>, undo: boolean) =>
        historyStep(action.paperId, async (signal) => {
          const r = action.revived!;
          if (undo) {
            await moveTranslationWords(action.markId, action.before, signal, true, { deleteOnto: r.from, deletedAt: r.at });
            put(action.paperId, (list) => list.filter((m) => m.id !== action.markId));
          } else {
            const out = await moveTranslationWords(action.markId, action.after, signal, false, { reviveOn: r.on });
            put(action.paperId, (list) => [...list.filter((m) => m.id !== action.markId), withLooks(out)]);
          }
          refreshNote(r.mark.note_id);
        });

      /** A put-back's undo (its old pieces; a revived one deleted again
       * where it was) and its redo. */
      const wordsStep = (action: Extract<MarkAction, { kind: "words" }>, undo: boolean) =>
        historyStep(action.paperId, async (signal) => {
          const r = action.revived;
          const out = await putPaperWords(
            action.markId,
            undo
              ? { pieces: action.before, ...(r ? { deleteOnto: r.from, deletedAt: r.at } : {}) }
              : { pieces: action.after, marked: action.marked, ...(r ? { reviveOn: r.on } : {}) },
            signal,
          );
          const keep = find(action.markId)?.[1];
          if (out.deleted_at !== null) put(action.paperId, (list) => list.filter((m) => m.id !== action.markId));
          else if (keep) replace(action.paperId, keep, out);
          else put(action.paperId, (list) => [...list, withLooks({ ...out, note_id: r?.mark.note_id ?? out.note_id })]);
          refreshNote(r?.mark.note_id ?? keep?.note_id ?? out.note_id);
        });

      const putBackWords = async (
        markId: string,
        pieces: MarkPiece[],
        opts: { marked: string; lost?: Mark },
      ): Promise<MoveResult> => {
        let result: MoveResult = "failed";
        await queueMarkOp(
          async (signal) => {
            const lost = find(markId) ? null : (opts.lost ?? null);
            const entry = find(markId) ?? (lost ? ([lost.paper_content_id, lost] as [number, Mark]) : null);
            if (!entry) return;
            const [paperId, mark] = entry;
            let out: Moved;
            try {
              out = await putPaperWords(
                markId,
                { pieces, marked: opts.marked, ...(lost ? { reviveOn: lost.block_id } : {}) },
                signal,
              );
            } catch (err) {
              if (signal.aborted) return;
              if (isStale(err)) {
                resync(paperId);
                result = "gone";
                return;
              }
              toast.error(t("notes:marks.moveFailed", "Couldn't move the mark."));
              return;
            }
            if (lost) put(paperId, (list) => [...list.filter((m) => m.id !== markId), withLooks({ ...out, note_id: lost.note_id })]);
            else replace(paperId, mark, out);
            refreshNote(mark.note_id);
            const action: MarkAction = {
              kind: "words",
              paperId,
              markId,
              // What it was just before, as the server had it.
              before: out.prior?.pieces ?? mark.pieces,
              after: pieces,
              marked: opts.marked,
              ...(lost ? { revived: { on: lost.block_id, from: out.revived_from ?? lost.block_id, mark: lost, at: out.prior?.deleted_at ?? null } } : {}),
            };
            record(action);
            result = "moved";
            movedShown = true;
            toast(t("notes:refLost.done", "Marked on the paper again"), {
              id: MOVED_TOAST,
              action: { label: t("notes:trMany.undo", "Undo"), onClick: () => undoAction(action) },
            });
          },
          { onTimeout: () => toast.error(t("notes:marks.moveFailed", "Couldn't move the mark.")), paperId: paperOf(markId) },
        ).catch(() => undefined);
        return result;
      };

      const moveMark = async (markId: string, now: TrNow, opts: { lost?: Mark } = {}): Promise<MoveResult> => {
        let result: MoveResult = "failed";
        await queueMarkOp(
          async (signal) => {
            // A quote block whose mark was deleted: it is not in the store.
            const lost = find(markId) ? null : (opts.lost ?? null);
            const entry = find(markId) ?? (lost ? ([lost.paper_content_id, lost] as [number, Mark]) : null);
            if (!entry) return;
            const [paperId, mark] = entry;
            const before = mark.pieces.find((p) => !p.erased && !p.removed && !p.lost && p.tr_now)?.tr_now ?? null;
            // Off a changed translation, or put back from a lost reference
            // (moved again: as it was put there before).
            const changed = lostKind(mark) === "tr";
            const via = changed ? undefined : before ? before.via : "lost";
            const words: TrNow = via ? { ...now, via } : now;
            let out: Moved;
            try {
              out = await moveTranslationWords(markId, words, signal, false, lost ? { reviveOn: lost.block_id } : {});
            } catch (err) {
              if (signal.aborted) return;
              if (err instanceof ApiError && err.status === 422) {
                result = "stale";
                return;
              }
              // Changed elsewhere (deleted, back already, its block gone):
              // stale state, not an error. Looked at again, quietly.
              if (isStale(err)) {
                resync(paperId);
                result = "gone";
                return;
              }
              toast.error(t("notes:marks.moveFailed", "Couldn't move the mark."));
              return;
            }
            // What it was just before, as the server had it: what 復原 puts back.
            const prior = out.prior?.pieces.find((p) => !p.erased && !p.removed && !p.lost && p.tr_now)?.tr_now;
            const was = out.prior ? (prior ?? null) : before;
            if (lost) put(paperId, (list) => [...list.filter((m) => m.id !== markId), withLooks(out)]);
            else replace(paperId, mark, out);
            refreshNote(mark.note_id);
            const action: MarkAction = {
              kind: "move",
              paperId,
              markId,
              before: was && {
                quote: was.quote,
                tr_start: was.tr_start,
                tr_end: was.tr_end,
                tr_prefix: was.tr_prefix,
                tr_suffix: was.tr_suffix,
                ...(was.via ? { via: was.via } : {}),
              },
              after: words,
              ...(lost ? { revived: { on: lost.block_id, from: out.revived_from ?? lost.block_id, mark: lost, at: out.prior?.deleted_at ?? null } } : {}),
            };
            record(action);
            result = "moved";
            movedShown = true;
            toast(changed ? t("notes:trMany.moved", "Marked on the new translation") : t("notes:refLost.done", "Marked on the paper again"), {
              id: MOVED_TOAST,
              action: { label: t("notes:trMany.undo", "Undo"), onClick: () => undoAction(action) },
            });
          },
          { onTimeout: () => toast.error(t("notes:marks.moveFailed", "Couldn't move the mark.")), paperId: paperOf(markId) },
        ).catch(() => undefined);
        return result;
      };

      return {
        marksByPaper: {},
        chunksByPaper: {},
        colors: [],
        showMarks: true,
        setShowMarks: (on) => set((s) => ({ showMarks: on, shownForNow: { ...s.shownForNow, marks: false } })),
        shownForNow: { colors: [], marks: false },
        boxOn: false,
        setBoxOn: (on) => set(on ? { boxOn: true, penOn: false, penSession: [] } : { boxOn: false }),
        penOn: false,
        penColor: "green",
        markStyle: "highlight",
        setMarkStyle: (markStyle) => set({ markStyle }),
        addColor: async (hex, name) => {
          const before = new Set(get().colors.map((c) => c.color));
          const colors = await addMarkColor({ hex, name: name.trim() });
          set({ colors });
          useNotesStore.setState({ colorNames: Object.fromEntries(colors.map((c) => [c.color, c.name])) });
          return colors.find((c) => !before.has(c.color))?.color ?? colors[colors.length - 1]!.color;
        },
        deleteColor: async (color) => {
          try {
            const colors = await deleteMarkColor(color);
            set({ colors });
          } catch {
            toast.error(t("notes:myMarks.deleteColorFailed", "Couldn't delete the colour: marks still use it."));
          }
        },
        reorderColors: async (order) => {
          const before = get().colors;
          const byKey = new Map(before.map((c) => [c.color, c]));
          set({ colors: order.map((k) => byKey.get(k)!).filter(Boolean) });
          try {
            set({ colors: await reorderMarkColors(order) });
          } catch {
            set({ colors: before });
            toast.error(t("notes:myMarks.saveFailed", "Couldn't save the colour."));
          }
        },
        penSession: [],
        setPen: (on, color) =>
          set((s) =>
            on
              ? { penOn: true, penColor: color ?? s.penColor, boxOn: false }
              : { penOn: false, penSession: [] },
          ),
        notePenMark: (mark) =>
          set((s) => (s.penOn ? { penSession: [...s.penSession.filter((m) => m.id !== mark.id), mark] } : {})),

        refetchMarks: async (paperId, signal) => {
          const gen = (refetchGen.get(paperId) ?? 0) + 1;
          refetchGen.set(paperId, gen);
          const since = changeSeq;
          refetchesOut.push(since);
          try {
            const marks = await listMarks(paperId, signal);
            // Aborted (its op timed out) or overtaken: a late snapshot.
            if (signal?.aborted || refetchGen.get(paperId) !== gen) return;
            // Changed here after the request went out: newer than its snapshot.
            const newer = (m: Mark) => (changedAt.get(m.id) ?? -1) > since;
            set((s) => {
              const local = s.marksByPaper[paperId] ?? [];
              const mine = new Map(local.filter(newer).map((m) => [m.id, m]));
              const ids = new Set(marks.map((m) => m.id));
              return {
                marksByPaper: {
                  ...s.marksByPaper,
                  [paperId]: [
                    ...marks.map((m) => mine.get(m.id) ?? withLooks(m)),
                    ...local.filter((m) => newer(m) && !ids.has(m.id)),
                  ],
                },
              };
            });
          } finally {
            refetchesOut.splice(refetchesOut.indexOf(since), 1);
            pruneLocalChanges();
          }
        },

        loadPaper: async (paperId) => {
          const chunks = get().ensureChunks(paperId).catch(() => undefined);
          const marks = await listMarks(paperId);
          set((s) => ({ marksByPaper: { ...s.marksByPaper, [paperId]: marks.map(withLooks) } }));
          await chunks;
        },

        ensureChunks: (paperId) => {
          const have = get().chunksByPaper[paperId];
          if (have) return Promise.resolve(have);
          let request = chunkRequests.get(paperId);
          if (!request) {
            request = getChunkAnchors(paperId)
              .then((anchors) => {
                const map = chunkMap(anchors);
                set((s) => ({ chunksByPaper: { ...s.chunksByPaper, [paperId]: map } }));
                return map;
              })
              .finally(() => chunkRequests.delete(paperId));
            chunkRequests.set(paperId, request);
          }
          return request;
        },

        loadColors: () => {
          colorsRequest ??= listMarkColors()
            .then((colors) => {
              set({ colors });
              useNotesStore.setState({ colorNames: Object.fromEntries(colors.map((c) => [c.color, c.name])) });
            })
            .catch(() => {
              colorsRequest = null; // try again next time
            });
          return colorsRequest;
        },

        patchColor: async (color, patch) => {
          // Shown or hidden by choice: no longer just for the moment.
          if (patch.visible !== undefined) {
            set((s) => ({ shownForNow: { ...s.shownForNow, colors: s.shownForNow.colors.filter((c) => c !== color) } }));
          }
          const before = get().colors;
          const show = (colors: MarkColorInfo[]) => {
            set({ colors });
            useNotesStore.setState({ colorNames: Object.fromEntries(colors.map((c) => [c.color, c.name])) });
          };
          show(before.map((c) => (c.color === color ? { ...c, ...patch } : c)));
          try {
            show(await patchMarkColor(color, patch));
          } catch {
            show(before);
            toast.error(t("notes:myMarks.saveFailed", "Couldn't save the colour."));
          }
        },

        create: async (body, opts) => {
          let res: MarkCreated;
          // An inline citation goes into a paragraph the user may be typing
          // in: their edits are saved first, so neither overwrites the other.
          const citeNote = body.cite_at
            ? useNotesStore.getState().byTarget[`paper:${body.note_paper_id ?? body.paper_content_id}`]
            : undefined;
          if (citeNote !== undefined && useNotesStore.getState().notes[citeNote]) {
            await useNotesStore.getState().flush(citeNote).catch(() => undefined);
          }
          try {
            res = await createMark(body, opts?.signal);
          } catch (err) {
            // `silent`: the caller says so itself (the highlighter, with Retry).
            if (!opts?.silent) toast.error(t("notes:marks.saveFailed", "Couldn't save the mark."));
            throw err;
          }
          const saved = res.saved_to;
          const mark: Mark = { ...res.mark, note_id: saved.note_id };
          noteLocalChange(mark.id);
          // `penColor` is the colour chosen last, whichever way the mark was
          // made (popover swatch, figure, box, drag, highlighter): the next
          // drag and the highlighter start from it. No colour keeps the last.
          if (body.color) set({ penColor: body.color });
          const before = (get().marksByPaper[body.paper_content_id] ?? []).find((m) => m.id === mark.id);
          put(body.paper_content_id, (list) => [...list.filter((m) => m.id !== mark.id), withLooks(mark)]);
          if (body.join_to && body.join_to === mark.id) {
            // The stroke's pieces were appended: indexes past the old ones.
            const live = livePieceIndexes(mark.pieces);
            const added = before ? live.filter((i) => i >= before.pieces.length) : live.slice(-1);
            if (added.length) record({ kind: "join", paperId: body.paper_content_id, markId: mark.id, indexes: added }, opts?.group);
          } else {
            const cite = res.cite
              ? { blockId: res.cite.block_id, offset: res.cite.offset - 1, newBlock: res.cite.new_block }
              : undefined;
            record({ kind: "create", paperId: body.paper_content_id, mark, ...(cite ? { cite } : {}) }, opts?.group);
          }
          const notes = useNotesStore.getState();
          if (body.hint_block_id && notes.quoteTarget?.blockId === body.hint_block_id) notes.setQuoteTarget(null);
          // The next mark goes after this one: marks in a row stay in order
          // (after an inline citation: right after the chip).
          if (res.cite) notes.setLastCaret(saved.note_id, res.cite.block_id, res.cite.offset);
          else if (!body.join_to && mark.block_id) notes.setLastCaret(saved.note_id, mark.block_id);
          refreshNote(saved.note_id);
          return res;
        },

        remove,
        erase,
        split,
        restyle,
        moveWords,
        moveMark,
        putBackWords,
      };
    },
    {
      name: "paperhub-marks-v1",
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({ showMarks: s.showMarks, penColor: s.penColor, markStyle: s.markStyle }),
    },
  ),
);

/** Every palette colour as `--hl-<key>` (light on :root, dark on .dark), so
 * a custom colour or a recoloured default draws wherever `var(--hl-*)` is
 * used. index.css keeps the defaults for before the palette loads. */
function writePaletteVars(colors: readonly MarkColorInfo[]): void {
  if (typeof document === "undefined") return;
  const own = (c: MarkColorInfo, dark: boolean) =>
    (dark ? c.dark : c.hex) || (dark ? DEFAULT_PALETTE[c.color]?.dark : DEFAULT_PALETTE[c.color]?.light);
  const vars = (dark: boolean) =>
    colors
      .filter((c) => /^[\w-]+$/.test(c.color) && own(c, dark))
      .map((c) => `--hl-${c.color}: ${own(c, dark)};`)
      .join(" ");
  let el = document.getElementById("ph-mark-palette");
  if (!el) {
    el = document.createElement("style");
    el.id = "ph-mark-palette";
    document.head.appendChild(el);
  }
  el.textContent = `:root { ${vars(false)} }\n.dark { ${vars(true)} }`;
}
useMarksStore.subscribe((s, prev) => {
  if (s.colors !== prev.colors) writePaletteVars(s.colors);
});

/** Test isolation: forget the colours request. */
export function resetMarksColorsRequest(): void {
  colorsRequest = null;
}
