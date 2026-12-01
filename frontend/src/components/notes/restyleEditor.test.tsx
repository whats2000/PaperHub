/** A mark's look is its mark's, never the editor's (board item
 * mark-restyle): the editor neither sends a look nor shows another one
 * than the paper, whatever its own undo brings back. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { redo, undo } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "@/components/notes/NoteEditor";
import { diffDocuments, toEditorBlocks, type EditorBlock } from "@/components/notes/sync";
import { API_BASE_URL } from "@/lib/api";
import { resetMarkHistory, resetMarkOps, useMarksStore } from "@/store/marks";
import { clearPendingNoteOps, pendingNoteOps, useNotesStore } from "@/store/notes";
import type { Mark, NoteBlock } from "@/types/notes";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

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
const REF = blk("q1", {
  type: "paperQuote",
  props: { markId: "mk_1", kind: "text", style: "highlight", color: "green", quote: "agent pose", pieces: [], source: {} },
});
const MINE = blk("p1", { content: [{ type: "text", text: "Mine", styles: {} }], text: "Mine" });
const MARK: Mark = {
  id: "mk_1",
  paper_content_id: 3,
  block_id: "q1",
  kind: "text",
  style: "highlight",
  color: "green",
  view: "html",
  pieces: [],
  lang: null,
  source_ref: null,
  section_key: null,
  status: "ok",
  created_at: "",
  deleted_at: null,
  note_id: 7,
};

let srv: { mark: Mark; revision: number; ops: { op: string; block_id: string; block?: { props: Record<string, unknown> } }[]; patches: unknown[] };

beforeEach(() => {
  resetMarkOps();
  resetMarkHistory();
  clearPendingNoteOps();
  srv = { mark: { ...MARK }, revision: 4, ops: [], patches: [] };
  useMarksStore.setState({ marksByPaper: { 3: [MARK] }, colors: [], penColor: "green" });
  useNotesStore.setState({
    notes: {
      7: {
        note: { id: 7, target_kind: "paper", target_id: "3", title: "Duo", revision: 4, updated_at: "" },
        blocks: [REF, MINE],
        suggestions: [],
        comments: [],
        revision: 4,
      },
    },
    byTarget: { "paper:3": 7 },
    reloads: {},
    drafts: {},
    localEdits: {},
    retrying: {},
    colorNames: {},
  });
  server.use(
    http.get(`${API_BASE_URL}/marks/colors`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([srv.mark])),
    http.patch(`${API_BASE_URL}/marks/mk_1`, async ({ request }) => {
      const body = (await request.json()) as Partial<Mark>;
      srv.patches.push(body);
      srv.mark = { ...srv.mark, ...body };
      srv.revision += 1;
      return HttpResponse.json({ mark: srv.mark, redrawn: [{ note_id: 7, revision: srv.revision, blocks: ["q1"] }] });
    }),
    http.post(`${API_BASE_URL}/notes/7/ops`, async ({ request }) => {
      const body = (await request.json()) as { ops: typeof srv.ops };
      srv.ops.push(...body.ops);
      srv.revision += 1;
      return HttpResponse.json({
        note_id: 7,
        revision: srv.revision,
        change_set_id: "cs",
        applied: body.ops.map((o) => o.block_id),
        suggested: [],
        rejected: [],
        reparented: [],
      });
    }),
  );
});
afterEach(() => {
  clearPendingNoteOps();
  server.resetHandlers();
});

describe("the editor's sync leaves a mark's look alone", () => {
  const tree = (props: Record<string, unknown>) => toEditorBlocks([{ ...REF, props: { ...REF.props, ...props } }]);

  it("another look alone is no edit", () => {
    expect(diffDocuments(tree({}), tree({ color: "blue", style: "wavy" }))).toEqual([]);
    expect(diffDocuments(tree({}), tree({ color: null }))).toEqual([]);
  });

  it("an edit of the block sends neither its style nor its colour, not even as removed", () => {
    const [op] = diffDocuments(tree({}), tree({ color: null, style: "wavy", quote: "other" }));
    expect(op).toMatchObject({ op: "update", block_id: "q1", block: { props: { markId: "mk_1", quote: "other" } } });
    expect(op!.block!.props).not.toHaveProperty("color");
    expect(op!.block!.props).not.toHaveProperty("style");
  });

  it("other blocks' own colours and styles are still edits", () => {
    const p = (textColor: string): EditorBlock[] => [{ id: "a", type: "paragraph", props: { textColor, style: "x" }, children: [] }];
    expect(diffDocuments(p("red"), p("blue"))).toHaveLength(1);
  });
});

async function mount() {
  act(() => {
    render(<NoteEditor noteId={7} variant="pane" />);
  });
  const ref = await screen.findByTestId("paper-ref-q1");
  const dom = document.querySelector<HTMLElement & { pmViewDesc?: { view?: EditorView }; editor?: { view: EditorView } }>(
    ".ProseMirror",
  )!;
  const view = dom.editor!.view;
  return { ref, view };
}

/** Types at the end of the user's own line. */
function type(view: EditorView, text: string) {
  act(() => {
    let end = 0;
    view.state.doc.descendants((n, pos) => {
      if (n.isText && n.text!.startsWith("Mine")) end = pos + n.nodeSize;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)).insertText(text));
  });
}
const look = (ref: HTMLElement) => [ref.dataset.style, ref.dataset.color];
const storedLook = () => {
  const p = useNotesStore.getState().notes[7]!.blocks.find((b) => b.id === "q1")!.props;
  return [p.style, p.color];
};
const restyle = (patch: Partial<Pick<Mark, "style" | "color">>) =>
  act(async () => {
    await useMarksStore.getState().restyle("mk_1", patch);
  });

describe("a restyle and the note editor", () => {
  it("what was typed and the restyle both stay; the caret does not move", async () => {
    const { ref, view } = await mount();
    type(view, " and more");
    const caret = view.state.selection.from;
    const doc = view.state.doc;
    await restyle({ style: "wavy", color: "blue" });
    expect(look(ref)).toEqual(["wavy", "blue"]);
    expect(view.state.selection.from).toBe(caret);
    expect(view.state.doc.eq(doc)).toBe(true);
    type(view, "!");
    await act(() => useNotesStore.getState().flush(7));
    expect(srv.ops.map((o) => [o.op, o.block_id])).toEqual([
      ["update", "p1"],
      ["update", "p1"],
    ]);
    expect(JSON.stringify(useNotesStore.getState().notes[7]!.blocks[1]!.content)).toContain("Mine and more");
    expect(storedLook()).toEqual(["wavy", "blue"]);
  });

  it("the editor's undo and redo take back typing only, never the mark's look", async () => {
    const { ref, view } = await mount();
    type(view, " typed");
    await restyle({ color: "blue" });
    const agree = () => {
      expect(look(ref)).toEqual(["highlight", "blue"]);
      expect(storedLook()).toEqual(["highlight", "blue"]);
      expect(useMarksStore.getState().marksByPaper[3]![0]!.color).toBe("blue");
    };
    act(() => void undo(view.state, view.dispatch));
    expect(view.state.doc.textContent).not.toContain("typed");
    agree();
    act(() => void redo(view.state, view.dispatch));
    expect(view.state.doc.textContent).toContain("typed");
    agree();
    await act(() => useNotesStore.getState().flush(7));
    expect(srv.patches).toEqual([{ color: "blue" }]);
    expect(srv.ops.every((o) => o.block_id === "p1")).toBe(true);
  });

  it("an old look the editor's undo brings back with the whole note is neither sent nor shown", async () => {
    const { view } = await mount();
    // Someone else's restyle, seen on a reload: the document is replaced,
    // and that replacement is an undo step of the editor.
    srv.mark = { ...MARK, color: "pink" };
    act(() => {
      useMarksStore.setState({ marksByPaper: { 3: [srv.mark] } });
      useNotesStore.setState((s) => ({
        notes: {
          7: { ...s.notes[7]!, blocks: [{ ...REF, props: { ...REF.props, color: "pink" } }, MINE] },
        },
        reloads: { 7: { seq: 1, blockIds: null } },
      }));
    });
    await waitFor(() => expect(screen.getByTestId("paper-ref-q1").dataset.color).toBe("pink"));
    const color = () => {
      let c: unknown = null;
      view.state.doc.descendants((n) => {
        if (n.type.name === "paperQuote") c = n.attrs.color;
      });
      return c;
    };
    expect(color()).toBe("pink");
    act(() => void undo(view.state, view.dispatch));
    // The editor's own copy really is the old one now ...
    expect(color()).toBe("green");
    // ... and nothing else is.
    expect(screen.getByTestId("paper-ref-q1").dataset.color).toBe("pink");
    expect(storedLook()).toEqual(["highlight", "pink"]);
    expect(pendingNoteOps(7).filter((o) => o.block_id === "q1")).toEqual([]);
  });

  it("with the paper's marks not loaded, they are fetched once and the block shows its mark", async () => {
    useMarksStore.setState({ marksByPaper: {} });
    srv.mark = { ...MARK, style: "bar", color: "purple" };
    const { ref } = await mount();
    await waitFor(() => expect(look(ref)).toEqual(["bar", "purple"]));
    expect(ref.style.getPropertyValue("--mc")).toBe("var(--hl-purple)");
  });

  it("a block drawn another way than its mark after a reload fetches the paper's marks again", async () => {
    const { ref } = await mount();
    srv.mark = { ...MARK, color: "blue" };
    act(() => {
      useNotesStore.setState((s) => ({
        notes: { 7: { ...s.notes[7]!, blocks: [{ ...REF, props: { ...REF.props, color: "blue" } }, MINE] } },
        reloads: { 7: { seq: 1, blockIds: null } },
      }));
    });
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]![0]!.color).toBe("blue"));
    await waitFor(() => expect(screen.getByTestId("paper-ref-q1").dataset.color).toBe("blue"));
    expect(ref).toBeDefined();
  });
});
