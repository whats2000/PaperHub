/** Where the next reading mark goes (H5b.1 drag to note): which paper's
 * note, per chat, kept in memory only.
 *
 * The destination follows the caret: a click in a paper's note makes that
 * note the place for the next marks — even a note of another paper than
 * the one being read (Zotero 7's "Add to note"; MarginNote's current
 * notebook). A pick from the "放到 ▾" menu does the same until the caret
 * goes into another note. Switching a tab in the notes pane's own tab bar,
 * or a reload, brings back the default: the marked paper's own note. The
 * reader and the notes pane stay synced [user, 2026-11-27]; the reader
 * moving (and the notes with it) keeps the destination. */
import { create } from "zustand";

import { useChatStore } from "@/store/chat";
import { useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

interface MarkDestState {
  /** Per chat (its local id): the paper whose note gets the next marks. */
  byChat: Record<number, number>;
  /** Per chat: the paper whose note the caret was last in this visit (the
   * menu's "Last edited" row). */
  caretByChat: Record<number, number>;
  /** The caret went into a note: a paper's note becomes the destination,
   * any other note (a chat's, an idea's) brings back the default. */
  caretIn: (noteId: number) => void;
  /** Picked in the "放到 ▾" menu (null: the default). */
  pick: (chatId: number, notePaperId: number | null) => void;
  /** A tab switched in the notes pane: back to the default. */
  reset: (chatId: number) => void;
}

const without = (map: Record<number, number>, key: number) => {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
};

export const useMarkDestStore = create<MarkDestState>()((set, get) => ({
  byChat: {},
  caretByChat: {},
  caretIn: (noteId) => {
    const chat = useChatStore.getState().activeSessionId;
    if (chat === null) return;
    const note = useNotesStore.getState().notes[noteId]?.note;
    if (!note) return;
    const paper = note.target_kind === "paper" ? Number(note.target_id) : NaN;
    if (Number.isInteger(paper)) {
      if (get().byChat[chat] !== paper || get().caretByChat[chat] !== paper) {
        set((s) => ({ byChat: { ...s.byChat, [chat]: paper }, caretByChat: { ...s.caretByChat, [chat]: paper } }));
      }
    } else set((s) => ({ byChat: without(s.byChat, chat), caretByChat: without(s.caretByChat, chat) }));
  },
  pick: (chatId, notePaperId) =>
    set((s) => ({
      byChat: notePaperId === null ? without(s.byChat, chatId) : { ...s.byChat, [chatId]: notePaperId },
    })),
  reset: (chatId) => set((s) => ({ byChat: without(s.byChat, chatId), caretByChat: without(s.caretByChat, chatId) })),
}));

/** The enabled papers of the active chat (undefined: not loaded yet). */
export function chatPaperIds(chatId: number | null = useChatStore.getState().activeSessionId): number[] | undefined {
  if (chatId === null) return undefined;
  const chat = useChatStore.getState();
  const backend = chat.sessions.find((x) => x.id === chatId)?.backend_session_id;
  if (backend == null) return undefined;
  return chat.referencesBySession[backend]?.filter((r) => r.enabled).map((r) => r.paper_content_id);
}

/** The paper whose note gets a mark made on `markedPaperId`: the chat's
 * destination while it is still one of the chat's papers, else the marked
 * paper's own note. */
export function destinationPaper(
  markedPaperId: number,
  chatId: number | null = useChatStore.getState().activeSessionId,
): number {
  if (chatId === null) return markedPaperId;
  return valid(useMarkDestStore.getState().byChat[chatId], markedPaperId, chatId);
}

/** Where a mark would go without a pick: the note the caret was last in
 * this visit, else the marked paper's own (the menu's "Last edited"). */
export function defaultDestinationPaper(
  markedPaperId: number,
  chatId: number | null = useChatStore.getState().activeSessionId,
): number {
  if (chatId === null) return markedPaperId;
  return valid(useMarkDestStore.getState().caretByChat[chatId], markedPaperId, chatId);
}

/** `paper` while it is still an enabled paper of the chat, else the
 * marked paper. */
function valid(paper: number | undefined, markedPaperId: number, chatId: number): number {
  if (paper === undefined || paper === markedPaperId) return markedPaperId;
  const papers = chatPaperIds(chatId);
  if (papers && !papers.includes(paper)) return markedPaperId;
  return paper;
}

export interface DestinationPlace {
  /** The block the mark goes right after (null: the note's end). */
  blockId: string | null;
  /** The caret's block this visit, the block the user edited last, or
   * the note's end. */
  kind: "caret" | "stored" | "end";
}

/** The block the user edited last (the highest change by the user; a tie:
 * the later block), as the server picks it when no caret is known. */
export function lastEditedBlock(blocks: readonly NoteBlock[]): string | null {
  let best: NoteBlock | null = null;
  for (const b of blocks) {
    if (b.author !== "user") continue;
    if (!best || b.changed_rev >= best.changed_rev) best = b;
  }
  return best?.id ?? null;
}

/** Where in `notePaperId`'s note a mark lands (Notion's "Move to" names
 * the page; this names the block too). */
export function destinationPlace(notePaperId: number): DestinationPlace {
  const n = useNotesStore.getState();
  const noteId = n.byTarget[`paper:${notePaperId}`];
  if (noteId === undefined) return { blockId: null, kind: "end" };
  const blocks = n.notes[noteId]?.blocks ?? [];
  if (n.quoteTarget?.noteId === noteId) return { blockId: n.quoteTarget.blockId, kind: "caret" };
  const caret = n.lastCaret[noteId];
  if (caret && blocks.some((b) => b.id === caret)) return { blockId: caret, kind: "caret" };
  const stored = lastEditedBlock(blocks);
  return stored ? { blockId: stored, kind: "stored" } : { blockId: null, kind: "end" };
}
