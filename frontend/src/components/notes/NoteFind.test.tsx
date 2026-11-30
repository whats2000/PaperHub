import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "@/components/notes/NoteEditor";
import { findMatches } from "@/components/notes/noteFind";
import { cleanupEditors, makeEditor } from "@/components/notes/testEditor";
import { API_BASE_URL } from "@/lib/api";
import { clearPendingNoteOps, useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const server = setupServer();

function blk(id: string, extra: Partial<NoteBlock>): NoteBlock {
  return {
    id,
    note_id: 7,
    parent_id: null,
    type: "paragraph",
    props: {},
    content: null,
    text: "",
    author: "user",
    section_key: null,
    changed_rev: 1,
    ...extra,
  };
}

const para = (id: string, text: string) => blk(id, { content: [{ type: "text", text, styles: {} }], text });

const quote = blk("q1", {
  type: "paperQuote",
  props: {
    markId: "mk_1",
    color: "green",
    kind: "highlight",
    quote: "attention is all you need",
    pieces: [{ quote: "attention is all you need", page: 2 }],
    source: { page: 2, section: "2 Method" },
  },
  text: "attention is all you need",
});

function seed(blocks: NoteBlock[]) {
  useNotesStore.setState({
    notes: {
      7: {
        note: {
          id: 7,
          target_kind: "paper",
          target_id: "3",
          title: "Attention",
          revision: 4,
          updated_at: "2026-11-16T00:00:00Z",
        },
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

type PMNode = { attrs: Record<string, unknown>; type: { name: string }; nodeSize: number };
type PM = HTMLElement & {
  editor: {
    state: {
      doc: { descendants: (f: (n: PMNode, pos: number) => boolean | void) => void; textBetween: (a: number, b: number, s?: string, l?: string) => string; nodeAt: (p: number) => PMNode | null };
      selection: { from: number; to: number; node?: PMNode; $from: { depth: number; node: (d: number) => PMNode } };
    };
    commands: { setTextSelection: (pos: number) => boolean };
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

const ctrlF = (el: Element) => fireEvent.keyDown(el, { key: "f", code: "KeyF", ctrlKey: true });
const findBox = () => screen.getByRole("textbox", { name: "Find in the note" });
const count = () => screen.getByTestId("note-find-count").textContent;
function typeQuery(q: string) {
  act(() => {
    fireEvent.change(findBox(), { target: { value: q } });
  });
}
const selected = (pm: PM) => {
  const { from, to } = pm.editor.state.selection;
  return pm.editor.state.doc.textBetween(from, to, " ", "\u0000");
};
const blockAtCaret = (pm: PM) => {
  const $f = pm.editor.state.selection.$from;
  for (let d = $f.depth; d > 0; d--) {
    const n = $f.node(d);
    if (n.type.name === "blockContainer") return n.attrs.id;
  }
  return null;
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => {
  clearPendingNoteOps();
  server.resetHandlers();
  cleanupEditors();
});
beforeEach(() => {
  useNotesStore.setState({ colorNames: {}, retrying: {}, drafts: {}, folded: {}, focusOn: false, activePart: {} });
  server.use(http.get(`${API_BASE_URL}/marks/colors`, () => HttpResponse.json([])));
});

describe("find in a note", () => {
  it("Ctrl+F in the editor opens the find bar; Esc slides it out and leaves the caret on the current match", async () => {
    seed([para("p1", "alpha beta"), para("p2", "gamma alpha")]);
    const pm = mount();
    await screen.findByText("gamma alpha");
    act(() => {
      pm.focus();
      pm.editor.commands.setTextSelection(2);
    });
    let notPrevented = true;
    act(() => {
      notPrevented = ctrlF(pm);
    });
    expect(notPrevented).toBe(false);
    expect(document.activeElement).toBe(findBox());
    const bar = screen.getByTestId("note-find");
    expect(bar.dataset.state).toBe("open");
    // It grows down from the toolbar (height), not a floating fade.
    expect(bar.className).toContain("note-find-in");
    typeQuery("alpha");
    expect(count()).toBe("1 / 2");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Enter" });
    });
    expect(count()).toBe("2 / 2");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Escape" });
    });
    // It slides back up (the exit class), then is gone.
    expect(bar.dataset.state).toBe("closed");
    expect(bar.className).toContain("note-find-out");
    act(() => {
      fireEvent.animationEnd(bar);
    });
    expect(screen.queryByTestId("note-find")).toBeNull();
    expect(blockAtCaret(pm)).toBe("p2");
    expect(selected(pm)).toBe("alpha");
  });

  it("counts case-insensitively, wraps with Enter / Shift+Enter / F3, and highlights every match", async () => {
    seed([para("p1", "Alpha alpha"), para("p2", "ALPHA")]);
    const pm = mount();
    await screen.findByText("ALPHA");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("alpha");
    expect(count()).toBe("1 / 3");
    expect(document.querySelectorAll(".ph-find").length).toBe(3);
    expect(document.querySelectorAll(".ph-find-current").length).toBe(1);
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Enter", shiftKey: true });
    });
    expect(count()).toBe("3 / 3");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "F3" });
    });
    expect(count()).toBe("1 / 3");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "F3", shiftKey: true });
    });
    expect(count()).toBe("3 / 3");
    typeQuery("zzz");
    expect(count()).toBe("0 / 0");
    expect(document.querySelectorAll(".ph-find").length).toBe(0);
  });

  it("scrolls to the match a frame after the keystroke (a scroll inside the typing event is cancelled)", async () => {
    seed([para("p1", "Alpha"), para("p2", "needle here")]);
    const pm = mount();
    await screen.findByText("needle here");
    const calls: Element[] = [];
    const spy = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(function (this: Element) {
        calls.push(this);
      });
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    try {
      act(() => {
        ctrlF(pm);
      });
      typeQuery("needle");
      expect(calls.filter((e) => e.classList.contains("ph-find-current"))).toHaveLength(0);
      act(() => {
        frames.splice(0).forEach((cb) => cb(0));
      });
      const scrolled = calls.filter((e) => e.classList.contains("ph-find-current"));
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0]!.textContent).toBe("needle");
    } finally {
      spy.mockRestore();
      raf.mockRestore();
    }
  });

  it("keeps the formatting toolbar away while find selects a match", async () => {
    seed([para("p1", "Alpha"), para("p2", "needle here")]);
    const pm = mount();
    await screen.findByText("needle here");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("needle");
    expect(selected(pm)).toBe("needle");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(document.querySelector(".bn-formatting-toolbar")).toBeNull();
    // Closed, the selected words are the user's selection: the toolbar is back.
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Escape" });
    });
    await waitFor(() => expect(document.querySelector(".bn-formatting-toolbar")).not.toBeNull());
  });

  it("finds CJK text", async () => {
    seed([para("p1", "注意力機制很重要"), para("p2", "自注意力")]);
    const pm = mount();
    await screen.findByText("自注意力");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("注意力");
    expect(count()).toBe("1 / 2");
  });

  it("unfolds the folds hiding a match when it becomes the current one", async () => {
    const h = blk("h", { type: "heading", props: { level: 2 }, content: [{ type: "text", text: "Sub", styles: {} }], text: "Sub" });
    const li = blk("li", { type: "bulletListItem", content: [{ type: "text", text: "Item", styles: {} }], text: "Item" });
    const li1 = blk("p2", { type: "bulletListItem", parent_id: "li", content: [{ type: "text", text: "hidden needle", styles: {} }], text: "hidden needle" });
    seed([para("p1", "first needle"), h, li, li1]);
    useNotesStore.setState({ folded: { 7: ["h", "li"] } });
    const pm = mount();
    await screen.findByText("hidden needle");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("needle");
    expect(count()).toBe("1 / 2");
    expect(useNotesStore.getState().folded[7]).toEqual(["h", "li"]);
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Enter" });
    });
    expect(useNotesStore.getState().folded[7] ?? []).toEqual([]);
    expect(blockAtCaret(pm)).toBe("p2");
  });

  it("matches an inline equation's LaTeX and a mention's label as one unit", async () => {
    seed([
      blk("p1", {
        content: [
          { type: "text", text: "see ", styles: {} },
          { type: "inlineMath", props: { latex: "x^2" } },
          { type: "text", text: " and ", styles: {} },
          { type: "mention", props: { kind: "paper", paperId: 3, sectionKey: "", label: "Transformer" } },
        ] as never,
        text: "see x^2 and Transformer",
      }),
    ]);
    const pm = mount();
    await screen.findByText("Transformer");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("x^");
    expect(count()).toBe("1 / 1");
    const sel = pm.editor.state.selection;
    expect(sel.node?.type.name).toBe("inlineMath");
    typeQuery("former");
    expect(count()).toBe("1 / 1");
    expect(pm.editor.state.selection.node?.type.name).toBe("mention");
  });

  it("matches a reference block's quote and puts the atom caret on it", async () => {
    seed([para("p1", "intro"), quote]);
    const pm = mount();
    await screen.findByText("intro");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("all you");
    expect(count()).toBe("1 / 1");
    expect(pm.editor.state.selection.node?.type.name).toBe("paperQuote");
    expect(document.querySelector("[data-atom-caret]")).not.toBeNull();
  });

  it("leaves Ctrl+F outside the editor to the browser", async () => {
    seed([para("p1", "alpha")]);
    mount();
    await screen.findByText("alpha");
    const outside = screen.getByRole("button", { name: "outside" });
    let notPrevented = false;
    act(() => {
      notPrevented = ctrlF(outside);
    });
    expect(notPrevented).toBe(true);
    expect(screen.queryByTestId("note-find")).toBeNull();
  });
  it("finds text inside a table cell and Enter selects it, with the table's block id", async () => {
    seed([
      para("p1", "needle first"),
      blk("t", {
        type: "table",
        content: {
          type: "tableContent",
          columnWidths: [null, null],
          headerRows: 1,
          rows: [{ cells: ["head", "x"] }, { cells: ["a needle", "b"] }],
        } as never,
        text: "head | x\na needle | b",
      }),
    ]);
    const pm = mount();
    await screen.findByText("needle first");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("needle");
    expect(count()).toBe("1 / 2");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Enter" });
    });
    expect(count()).toBe("2 / 2");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Escape" });
    });
    act(() => {
      fireEvent.animationEnd(screen.getByTestId("note-find"));
    });
    expect(selected(pm)).toBe("needle");
    expect(blockAtCaret(pm)).toBe("t");
  });
});

describe("findMatches in a table", () => {
  it("gives a match inside a cell the table block's id", () => {
    const editor = makeEditor([], [
      { id: "p", type: "paragraph", content: "needle" },
      {
        id: "t",
        type: "table",
        content: { type: "tableContent", columnWidths: [null], headerRows: 1, rows: [{ cells: ["h"] }, { cells: ["a needle"] }] },
      },
    ]);
    const hits = findMatches(editor.prosemirrorState.doc, "needle");
    expect(hits.map((h) => h.blockId)).toEqual(["p", "t"]);
  });
});

describe("find in a table's caption and notes", () => {
  const captioned = () => [
    {
      id: "t",
      type: "table",
      props: { caption: "Needle rates", notes: "n.s., not a needle" },
      content: { type: "tableContent", columnWidths: [null], headerRows: 1, rows: [{ cells: ["h"] }, { cells: ["a needle"] }] },
    },
  ];

  it("matches the caption first, then the cells, then the notes, with their offsets", () => {
    const editor = makeEditor([], captioned());
    const hits = findMatches(editor.prosemirrorState.doc, "NEEDLE");
    expect(hits.map((h) => [h.kind, h.blockId, h.at ?? null])).toEqual([
      ["caption", "t", [0, 6]],
      ["text", "t", null],
      ["notes", "t", [12, 18]],
    ]);
  });

  it("Ctrl+F finds caption and notes words and highlights them where they are drawn", async () => {
    seed([
      blk("t", {
        type: "table",
        props: { caption: "Needle rates", notes: "n.s., not a needle" },
        content: {
          type: "tableContent",
          columnWidths: [null, null],
          headerRows: 1,
          rows: [{ cells: ["head", "x"] }, { cells: ["a", "b"] }],
        } as never,
        text: "Needle rates\nhead | x\na | b\nn.s., not a needle",
      }),
    ]);
    const pm = mount();
    await screen.findByText("Needle rates", { exact: false });
    act(() => {
      ctrlF(pm);
    });
    typeQuery("needle");
    expect(count()).toBe("1 / 2");
    const caption = document.querySelector("[data-table-caption='caption']")!;
    expect(caption.querySelector(".ph-find-current")?.textContent).toBe("Needle");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Enter" });
    });
    expect(count()).toBe("2 / 2");
    const notes = document.querySelector("[data-table-caption='notes']")!;
    expect(notes.querySelector(".ph-find-current")?.textContent).toBe("needle");
    expect(caption.querySelector(".ph-find-current")).toBeNull();
    expect(caption.querySelector(".ph-find")?.textContent).toBe("Needle");
  });
});

describe("closing find on a caption or notes match (fix round 1)", () => {
  it("Esc leaves the notes open with the match selected, so typing edits there", async () => {
    seed([
      para("p1", "intro"),
      blk("t", {
        type: "table",
        props: { notes: "ORR, objective response" },
        content: {
          type: "tableContent",
          columnWidths: [null],
          headerRows: 1,
          rows: [{ cells: ["head"] }, { cells: ["a"] }],
        } as never,
        text: "head\na\nORR, objective response",
      }),
    ]);
    const pm = mount();
    await screen.findByText("intro");
    act(() => {
      ctrlF(pm);
    });
    typeQuery("objective");
    expect(count()).toBe("1 / 1");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Enter" });
    });
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Escape" });
    });
    const field = await waitFor(() => {
      const el = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Table notes" });
      expect(document.activeElement).toBe(el);
      return el;
    });
    expect([field.selectionStart, field.selectionEnd]).toEqual([5, 14]);
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe("objective");
  });

  it("a caption match closes into the caption field the same way", async () => {
    seed([
      blk("t", {
        type: "table",
        props: { caption: "Response rates" },
        content: {
          type: "tableContent",
          columnWidths: [null],
          headerRows: 1,
          rows: [{ cells: ["head"] }, { cells: ["a"] }],
        } as never,
        text: "Response rates\nhead\na",
      }),
    ]);
    const pm = mount();
    await screen.findByText("Response rates", { exact: false });
    act(() => {
      ctrlF(pm);
    });
    typeQuery("rates");
    act(() => {
      fireEvent.keyDown(findBox(), { key: "Escape" });
    });
    const field = await waitFor(() => {
      const el = screen.getByRole<HTMLInputElement>("textbox", { name: "Table caption" });
      expect(document.activeElement).toBe(el);
      return el;
    });
    expect([field.selectionStart, field.selectionEnd]).toEqual([9, 14]);
  });
});

describe("a find selection is used once (fix round 2)", () => {
  for (const part of ["notes", "caption"] as const) {
    it(`after closing find into the ${part} and finishing, a click edits with a plain caret`, async () => {
      const text = "ORR, objective response";
      seed([
        para("p1", "intro"),
        blk("t", {
          type: "table",
          props: { [part]: text },
          content: {
            type: "tableContent",
            columnWidths: [null],
            headerRows: 1,
            rows: [{ cells: ["head"] }, { cells: ["a"] }],
          } as never,
          text,
        }),
      ]);
      const pm = mount();
      await screen.findByText("intro");
      act(() => {
        ctrlF(pm);
      });
      typeQuery("objective");
      act(() => {
        fireEvent.keyDown(findBox(), { key: "Escape" });
      });
      const name = part === "notes" ? "Table notes" : "Table caption";
      const field = await waitFor(() => {
        const el = screen.getByRole<HTMLInputElement>("textbox", { name });
        expect(document.activeElement).toBe(el);
        expect(el.selectionEnd! - el.selectionStart!).toBe(9);
        return el;
      });
      act(() => {
        fireEvent.keyDown(field, { key: "Escape" });
      });
      expect(screen.queryByRole("textbox", { name })).toBeNull();
      const host = document.querySelector(`[data-table-caption='${part}']`)!;
      act(() => {
        fireEvent.click(host.querySelector("button")!);
      });
      const again = await waitFor(() => {
        const el = screen.getByRole<HTMLInputElement>("textbox", { name });
        expect(document.activeElement).toBe(el);
        return el;
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(again.selectionStart).toBe(again.selectionEnd);
    });
  }
});

describe("the find bar under the notes toolbar", () => {
  /** The pane: a find host under the toolbar, then the editor. */
  function Pane({ request }: { request: number }) {
    const [host, setHost] = useState<HTMLElement | null>(null);
    return (
      <div>
        <div role="toolbar" aria-label="Note tools" />
        <div ref={setHost} data-testid="find-host" />
        <NoteEditor noteId={7} variant="pane" findHost={host} findRequest={request} />
      </div>
    );
  }

  it("a find request (the toolbar's Find) opens a full-width strip in the host and focuses its field", async () => {
    seed([para("p1", "alpha beta"), para("p2", "gamma alpha")]);
    let view: ReturnType<typeof render> | undefined;
    act(() => {
      view = render(<Pane request={0} />);
    });
    await screen.findByText("gamma alpha");
    // A request already seen when the editor mounts opens nothing.
    expect(screen.queryByTestId("note-find")).toBeNull();
    act(() => view!.rerender(<Pane request={1} />));
    const bar = screen.getByTestId("note-find");
    expect(screen.getByTestId("find-host")).toContainElement(bar);
    expect(bar.dataset.state).toBe("open");
    expect(bar.className).toContain("w-full");
    expect(document.activeElement).toBe(findBox());
    // Search icon, the field, then the count and × at the right.
    const row = within(bar);
    const order = [findBox(), row.getByTestId("note-find-count"), row.getByRole("button", { name: "Close find" })];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    typeQuery("alpha");
    expect(count()).toBe("1 / 2");
  });

  it("× slides the strip back up, then it is gone; a second request reopens it", async () => {
    seed([para("p1", "alpha")]);
    let view: ReturnType<typeof render> | undefined;
    act(() => {
      view = render(<Pane request={0} />);
    });
    await screen.findByText("alpha");
    act(() => view!.rerender(<Pane request={1} />));
    const bar = screen.getByTestId("note-find");
    act(() => {
      fireEvent.click(within(bar).getByRole("button", { name: "Close find" }));
    });
    expect(bar.dataset.state).toBe("closed");
    expect(bar.className).toContain("note-find-out");
    act(() => {
      fireEvent.animationEnd(bar);
    });
    expect(screen.queryByTestId("note-find")).toBeNull();
    act(() => view!.rerender(<Pane request={2} />));
    expect(screen.getByTestId("note-find").dataset.state).toBe("open");
    expect(document.activeElement).toBe(findBox());
  });

  it("the note card's editor (no host) keeps its bar at the top of its own editor", async () => {
    seed([para("p1", "alpha")]);
    const pm = mount();
    await screen.findByText("alpha");
    act(() => {
      ctrlF(pm);
    });
    const bar = screen.getByTestId("note-find");
    expect(screen.getByTestId("note-editor")).toContainElement(bar);
  });
});

describe("find reaches a folded long quote (H5b.1 long quote)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Ctrl+F for a word in the folded middle expands that quote", async () => {
    // jsdom has no layout: the quote wraps to 20 lines of 21 px.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches("[data-quote-text]") ? new DOMRect(0, 0, 400, 20 * 21) : new DOMRect();
    });
    const text = "first words of the quote " + "filler ".repeat(60) + "hiddenword " + "filler ".repeat(30) + "last words";
    seed([
      para("p1", "intro"),
      blk("q2", {
        type: "paperQuote",
        props: { markId: "mk_2", color: "pink", kind: "text", quote: text, pieces: [{ quote: text }], source: {} },
        text,
      }),
    ]);
    const pm = mount();
    await screen.findByText("intro");
    expect(await screen.findByRole("button", { name: /more lines · Show all/ })).toBeTruthy();
    act(() => {
      ctrlF(pm);
    });
    typeQuery("hiddenword");
    expect(count()).toBe("1 / 1");
    expect(await screen.findByRole("button", { name: "Collapse quote" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more lines · Show all/ })).toBeNull();
  });
});
