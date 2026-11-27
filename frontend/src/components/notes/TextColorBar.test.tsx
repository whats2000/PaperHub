import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "@/components/notes/NoteEditor";
import { cleanupEditors } from "@/components/notes/testEditor";
import { API_BASE_URL } from "@/lib/api";
import { clearPendingNoteOps, useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const server = setupServer();

const para = (id: string, text: string, noteId = 7): NoteBlock => ({
  id,
  note_id: noteId,
  parent_id: null,
  type: "paragraph",
  props: {},
  content: [{ type: "text", text, styles: {} }],
  text,
  author: "user",
  section_key: null,
  changed_rev: 1,
});

function seed(blocks: NoteBlock[]) {
  useNotesStore.setState({
    notes: {
      7: {
        note: { id: 7, target_kind: "paper", target_id: "3", title: "Attention", revision: 4, updated_at: "2026-11-16T00:00:00Z" },
        blocks,
        suggestions: [],
        comments: [],
        revision: 4,
      },
    },
    byTarget: { "paper:3": 7 },
    reloads: {},
  });
}

type PM = HTMLElement & {
  editor: {
    state: { doc: { descendants: (f: (n: { isText: boolean; text?: string }, pos: number) => void) => void } };
    commands: { setTextSelection: (r: { from: number; to: number }) => boolean; focus: () => boolean };
  };
};

function mount() {
  act(() => {
    render(
      <div>
        <button>outside</button>
        <NoteEditor noteId={7} variant="pane" />
      </div>,
    );
  });
  return document.querySelector(".ProseMirror") as PM;
}

function select(pm: PM, word: string) {
  let from = -1;
  pm.editor.state.doc.descendants((n, pos) => {
    if (from < 0 && n.isText && n.text!.includes(word)) from = pos + n.text!.indexOf(word);
  });
  act(() => {
    pm.editor.commands.focus();
    pm.editor.commands.setTextSelection({ from, to: from + word.length });
  });
}

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());
afterEach(() => {
  clearPendingNoteOps();
  server.resetHandlers();
  cleanupEditors();
});
beforeEach(() => {
  useNotesStore.setState({ colorNames: {}, retrying: {}, drafts: {}, folded: {}, focusOn: false, activePart: {}, lastColor: null });
  server.use(http.get(`${API_BASE_URL}/marks/colors`, () => HttpResponse.json([])));
});

const bar = async () => {
  await waitFor(() => expect(document.querySelector(".bn-formatting-toolbar")).not.toBeNull());
  return document.querySelector(".bn-formatting-toolbar") as HTMLElement;
};

describe("A▾ in the formatting bar", () => {
  it("sits after Hide and before Link, its A underlined in the text colour until a colour is used", async () => {
    seed([para("p1", "one two three")]);
    const pm = mount();
    await screen.findByText("one two three");
    select(pm, "two");
    const b = await bar();
    const order = [...b.querySelectorAll("[data-test]")].map((e) => e.getAttribute("data-test"));
    expect(order.indexOf("color")).toBe(order.indexOf("hidden") + 1);
    expect(order.indexOf("link")).toBeGreaterThan(order.indexOf("color"));
    const line = b.querySelector("[data-color-line]") as SVGElement;
    expect(line.style.stroke.toLowerCase()).toBe("currentcolor");
  });

  it("opens the swatches, colours the words, records the last colour and closes", async () => {
    seed([para("p1", "one two three")]);
    const pm = mount();
    await screen.findByText("one two three");
    select(pm, "two");
    const b = await bar();
    const btn = b.querySelector("[data-test=color]") as HTMLButtonElement;
    fireEvent.click(btn);
    const menu = await waitFor(() => { const m = document.querySelector("[data-note-color-popup]"); expect(m?.getAttribute("aria-label")).toBe("Text colour"); return m as HTMLElement; });
    expect(document.querySelector(".bn-formatting-toolbar [data-test=color]")).toHaveAttribute("aria-expanded", "true");
    // Outside the bar and the editor's box (the bar remounts its buttons and
    // unmounts at once; a popover in the note's box re-styles the note).
    expect(menu.closest(".bn-formatting-toolbar, .bn-container")).toBeNull();
    expect(menu.closest(".note-color-portal")).not.toBeNull();
    fireEvent.click(menu.querySelector("[aria-label='Blue text']")!);
    await waitFor(() => expect(pm.querySelector('[data-style-type="textColor"][data-value="blue"]')?.textContent).toBe("two"));
    expect(useNotesStore.getState().lastColor).toEqual({ kind: "text", color: "blue" });
    await waitFor(() => expect(menu.isConnected && !menu.hasAttribute("data-closed")).toBe(false));
    await waitFor(() => expect((document.querySelector(".bn-formatting-toolbar [data-color-line]") as SVGElement).style.stroke).toContain("blue-text"));
  });

  it("Esc closes the swatches and puts the focus back on A▾, the selection unchanged", async () => {
    seed([para("p1", "one two three")]);
    const pm = mount();
    await screen.findByText("one two three");
    select(pm, "two");
    const b = await bar();
    const btn = b.querySelector("[data-test=color]") as HTMLButtonElement;
    fireEvent.click(btn);
    const menu = await waitFor(() => { const m = document.querySelector("[data-note-color-popup]"); expect(m?.getAttribute("aria-label")).toBe("Text colour"); return m as HTMLElement; });
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector(".bn-formatting-toolbar [data-test=color]")));
    expect(window.getSelection()?.toString() || "two").toBe("two");
    expect(pm.querySelector("[data-style-type]")).toBeNull();
  });
});
