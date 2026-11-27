/** Where the next mark goes (H5b.1 drag to note): per chat, in memory; it
 * follows the caret into a paper's note, a pick from the "放到 ▾" menu,
 * and resets on a notes-tab switch or a reload. */
import { beforeEach, describe, expect, it } from "vitest";

import { useChatStore } from "@/store/chat";
import { defaultDestinationPaper, destinationPaper, destinationPlace, useMarkDestStore } from "@/store/markDest";
import { useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

const ref = (id: number, enabled = true) => ({
  papers_id: id,
  paper_content_id: id,
  enabled,
  added_at: "",
  arxiv_id: null,
  title: `Paper ${id}`,
  year: null,
  kind: "arxiv",
  is_private: false,
});

const block = (id: string, over: Partial<NoteBlock> = {}): NoteBlock => ({
  id,
  note_id: 20,
  parent_id: null,
  type: "paragraph",
  props: {},
  content: [],
  text: id,
  author: "user",
  section_key: null,
  changed_rev: 1,
  ...over,
});

const noteOf = (id: number, paper: number, blocks: NoteBlock[] = []) => ({
  note: { id, target_kind: "paper" as const, target_id: String(paper), title: "", revision: 1, updated_at: "" },
  blocks,
  suggestions: [],
  comments: [],
});

beforeEach(() => {
  useMarkDestStore.setState({ byChat: {}, caretByChat: {} });
  useChatStore.setState({
    activeSessionId: 1,
    sessions: [{ id: 1, backend_session_id: 101 }, { id: 2, backend_session_id: 102 }] as never,
    referencesBySession: { 101: [ref(3), ref(4), ref(5, false)], 102: [ref(3), ref(4)] },
  });
  useNotesStore.setState({
    notes: { 10: noteOf(10, 3) as never, 20: noteOf(20, 4, [block("b1"), block("b2", { changed_rev: 5 })]) as never },
    byTarget: { "paper:3": 10, "paper:4": 20 },
    lastCaret: {},
    lastCaretOffset: {},
    quoteTarget: null,
  });
});

describe("destinationPaper", () => {
  it("is the marked paper's own note until something says otherwise", () => {
    expect(destinationPaper(3)).toBe(3);
  });

  it("follows the caret into another paper's note, for this chat only", () => {
    useMarkDestStore.getState().caretIn(20);
    expect(destinationPaper(3)).toBe(4);
    useChatStore.setState({ activeSessionId: 2 });
    expect(destinationPaper(3)).toBe(3);
    useChatStore.setState({ activeSessionId: 1 });
    expect(destinationPaper(3)).toBe(4);
  });

  it("a pick sticks until the caret goes into another note or the notes tab changes", () => {
    useMarkDestStore.getState().pick(1, 4);
    expect(destinationPaper(3)).toBe(4);
    useMarkDestStore.getState().caretIn(10);
    expect(destinationPaper(4)).toBe(3);
    useMarkDestStore.getState().pick(1, 4);
    useMarkDestStore.getState().reset(1);
    expect(destinationPaper(3)).toBe(3);
  });

  it("a caret in a chat's note goes back to the default", () => {
    useMarkDestStore.getState().pick(1, 4);
    useNotesStore.setState((s) => ({
      notes: { ...s.notes, 30: { ...noteOf(30, 0), note: { ...noteOf(30, 0).note, target_kind: "session", target_id: "101" } } as never },
    }));
    useMarkDestStore.getState().caretIn(30);
    expect(destinationPaper(3)).toBe(3);
  });

  it("the default (\"Last edited\") is the caret's note, not a pick", () => {
    useMarkDestStore.getState().caretIn(20);
    useMarkDestStore.getState().pick(1, 3);
    expect(destinationPaper(5)).toBe(3);
    expect(defaultDestinationPaper(5)).toBe(4);
    useMarkDestStore.getState().reset(1);
    expect(defaultDestinationPaper(5)).toBe(5);
  });

  it("falls back when the picked paper is no longer an enabled paper of the chat", () => {
    useMarkDestStore.getState().pick(1, 5);
    expect(destinationPaper(3)).toBe(3);
  });
});

describe("destinationPlace", () => {
  it("is the caret block, else the block last edited, else the note's end", () => {
    expect(destinationPlace(3)).toEqual({ blockId: null, kind: "end" });
    expect(destinationPlace(4)).toEqual({ blockId: "b2", kind: "stored" });
    useNotesStore.getState().setLastCaret(20, "b1");
    expect(destinationPlace(4)).toEqual({ blockId: "b1", kind: "caret" });
  });
});
