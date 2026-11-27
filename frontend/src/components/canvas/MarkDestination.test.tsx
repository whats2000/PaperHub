/** "放到 ▾" (H5b.1 drag to note): which note a mark goes to, chosen at the
 * moment of marking. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useChatStore } from "@/store/chat";
import { destinationPaper, useMarkDestStore } from "@/store/markDest";
import { useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

import { MarkDestination } from "./MarkDestination";

const ref = (id: number, title: string) => ({
  papers_id: id,
  paper_content_id: id,
  enabled: true,
  added_at: "",
  arxiv_id: null,
  title,
  year: null,
  kind: "arxiv",
  is_private: false,
});

const block = (id: string, noteId: number, over: Partial<NoteBlock> = {}): NoteBlock => ({
  id,
  note_id: noteId,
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

const note = (id: number, paper: number, blocks: NoteBlock[]) => ({
  note: {
    id,
    target_kind: "paper" as const,
    target_id: String(paper),
    title: "",
    revision: 1,
    updated_at: "",
  },
  blocks,
  suggestions: [],
  comments: [],
  revision: 1,
});

beforeEach(() => {
  useMarkDestStore.setState({ byChat: {}, caretByChat: {} });
  useChatStore.setState({
    activeSessionId: 1,
    sessions: [{ id: 1, backend_session_id: 101 }] as never,
    referencesBySession: { 101: [ref(3, "RoboTTT"), ref(4, "LoRA"), ref(5, "Mamba")] },
  });
  useNotesStore.setState({
    notes: {
      10: note(10, 3, [block("a1", 10, { text: "the gate keeps TTT small" })]),
      20: note(20, 4, [
        block("h3", 20, { type: "heading", text: "3. Low-rank intuition" }),
        block("b1", 20, { text: "ΔW is low rank, so write it BA" }),
      ]) as never,
      30: note(30, 5, []),
    },
    byTarget: { "paper:3": 10, "paper:4": 20, "paper:5": 30 },
    lastCaret: {},
    lastCaretOffset: {},
    quoteTarget: null,
    loadTarget: vi.fn(() => Promise.resolve(0)),
  });
});

const trigger = () => screen.getByRole("button", { name: /Put in/ });

describe("the destination row", () => {
  it("names the marked paper's own note and its last edited block by default", () => {
    render(<MarkDestination paperId={3} />);
    expect(trigger()).toHaveTextContent("RoboTTT note");
    expect(trigger()).toHaveTextContent("after “the gate keeps…”");
  });

  it("follows the caret into another paper's note, with its section", () => {
    useMarkDestStore.getState().caretIn(20);
    useNotesStore.getState().setLastCaret(20, "b1");
    render(<MarkDestination paperId={3} />);
    expect(trigger()).toHaveTextContent("LoRA note");
    expect(trigger()).toHaveTextContent("› 3. Low-rank intuition · after “ΔW is low rank…”");
    expect(trigger()).toHaveAttribute("data-cross", "true");
  });

  it("a note with nothing in it: the note's end", () => {
    useMarkDestStore.getState().pick(1, 5);
    render(<MarkDestination paperId={3} />);
    expect(trigger()).toHaveTextContent("Mamba note");
    expect(trigger()).toHaveTextContent("end of note");
  });
});

describe("the menu", () => {
  it("opens from the keyboard on the chosen row and lists every paper's note with its place", async () => {
    render(<MarkDestination paperId={3} />);
    fireEvent.keyDown(trigger(), { key: "ArrowDown" });
    const list = await screen.findByRole("listbox", { name: "Which note this goes to" });
    const rows = within(list).getAllByRole("option");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("RoboTTT note"),
      expect.stringContaining("LoRA note"),
      expect.stringContaining("Mamba note"),
    ]);
    expect(rows[0]).toHaveAttribute("aria-selected", "true");
    expect(rows[0]).toHaveTextContent("Last edited");
    expect(rows[2]).toHaveTextContent("end of note");
    expect(document.activeElement).toBe(rows[0]);
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
  });

  it("↑↓ move, Enter picks and the pick sticks for the next marks", async () => {
    render(<MarkDestination paperId={3} />);
    fireEvent.keyDown(trigger(), { key: "Enter" });
    const list = await screen.findByRole("listbox");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    const rows = within(list).getAllByRole("option");
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(list, { key: "ArrowUp" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(destinationPaper(3)).toBe(4);
    await waitFor(() => expect(trigger()).toHaveAttribute("aria-expanded", "false"));
    expect(document.activeElement).toBe(trigger());
    expect(trigger()).toHaveTextContent("LoRA note");
  });

  it("Escape closes back to the button and leaves the popover's own Escape alone", async () => {
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    render(<MarkDestination paperId={3} />);
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox");
    fireEvent.keyDown(list, { key: "Escape" });
    // Handled here: an outer Escape listener never sees it as its own.
    expect(outer.mock.calls.every((c) => (c[0] as KeyboardEvent).defaultPrevented)).toBe(true);
    await waitFor(() => expect(trigger()).toHaveAttribute("aria-expanded", "false"));
    expect(document.activeElement).toBe(trigger());
    document.removeEventListener("keydown", outer);
  });

  it("grows from its button and shrinks back into it", async () => {
    render(<MarkDestination paperId={3} />);
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox");
    expect(list).toHaveAttribute("data-state", "open");
    expect(list.style.transformOrigin).toMatch(/px (top|bottom)$/);
    act(() => fireEvent.click(trigger()));
    expect(list).toHaveAttribute("data-state", "closed");
    expect(list.className).toMatch(/zoom-out-95/);
  });

  it("choosing the marked paper's own note clears the pick", async () => {
    useMarkDestStore.getState().pick(1, 4);
    render(<MarkDestination paperId={3} />);
    fireEvent.click(trigger());
    const list = await screen.findByRole("listbox");
    fireEvent.click(within(list).getAllByRole("option")[0]!);
    expect(useMarkDestStore.getState().byChat[1]).toBeUndefined();
  });
});
