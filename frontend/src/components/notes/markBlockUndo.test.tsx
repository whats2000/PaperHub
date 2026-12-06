/** Live bug B (2026-12-03, RoboTTT note 463): a paper-quote block deleted
 * in the note, then undone, must bring its block AND its mark back on the
 * server, with no stray delete afterwards. The note cited that mark inline
 * too, so the client "restored" the mark without its block and reloaded
 * the note: the editor's Ctrl+Z then undid the reload, not the delete. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "@/components/notes/NoteEditor";
import { API_BASE_URL } from "@/lib/api";
import { resetMarkHistory, resetMarkOps, undoKey, useMarksStore } from "@/store/marks";
import { clearPendingNoteOps, useNotesStore } from "@/store/notes";
import type { Mark, NoteBlock } from "@/types/notes";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
const toastFn = toast as unknown as ReturnType<typeof vi.fn>;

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
const QUOTE = blk("q1", {
  type: "paperQuote",
  props: { markId: "mk_1", kind: "text", style: "highlight", color: "green", quote: "agent pose", pieces: [], source: {} },
});
const MINE = blk("p1", { content: [{ type: "text", text: "Mine", styles: {} }], text: "Mine" });
const CITES = blk("p2", {
  content: [
    { type: "text", text: "see ", styles: {} },
    { type: "markCite", props: { markId: "mk_1", text: "", paperId: 3 } },
  ] as never,
  text: "see ",
});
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

/** The server, as notes/ops.py and notes/marks.py now behave. */
let srv: { blocks: Map<string, NoteBlock & { gone?: boolean }>; mark: Mark; revision: number; calls: string[] };

const live = () => [...srv.blocks.values()].filter((b) => !b.gone);
const usedElsewhere = (blockId: string) =>
  live().some(
    (b) =>
      b.id !== blockId &&
      (b.props.markId === "mk_1" || JSON.stringify(b.content ?? []).includes('"markId":"mk_1"')),
  );

function setup(blocks: NoteBlock[]) {
  resetMarkOps();
  resetMarkHistory();
  clearPendingNoteOps();
  toastFn.mockClear();
  srv = { blocks: new Map(blocks.map((b) => [b.id, { ...b }])), mark: { ...MARK }, revision: 4, calls: [] };
  useMarksStore.setState({ marksByPaper: { 3: [MARK] }, colors: [], penColor: "green" });
  useNotesStore.setState({
    notes: {
      7: {
        note: { id: 7, target_kind: "paper", target_id: "3", title: "Duo", revision: 4, updated_at: "" },
        blocks,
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
  const applied = (ids: string[]) => ({
    note_id: 7,
    revision: ++srv.revision,
    change_set_id: "cs",
    applied: ids,
    suggested: [],
    rejected: [],
    reparented: [],
  });
  server.use(
    http.get(`${API_BASE_URL}/marks/colors`, () => HttpResponse.json([])),
    http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json(srv.mark.deleted_at ? [] : [srv.mark])),
    http.get(`${API_BASE_URL}/notes/7`, () =>
      HttpResponse.json({
        note: { id: 7, target_kind: "paper", target_id: "3", title: "Duo", revision: srv.revision, updated_at: "" },
        blocks: live(),
        suggestions: [],
        comments: [],
      }),
    ),
    http.post(`${API_BASE_URL}/notes/7/ops`, async ({ request }) => {
      const body = (await request.json()) as { ops: { op: string; block_id: string; block?: Partial<NoteBlock> }[] };
      for (const o of body.ops) {
        srv.calls.push(`${o.op} ${o.block_id}`);
        const was = srv.blocks.get(o.block_id);
        if (o.op === "delete" && was) {
          was.gone = true;
          if (was.props.markId === "mk_1" && !usedElsewhere(o.block_id)) srv.mark = { ...srv.mark, deleted_at: "x" };
        } else if (o.op === "insert") {
          srv.blocks.set(o.block_id, { ...(was ?? blk(o.block_id, {})), ...o.block, gone: false });
          if (o.block?.props?.markId === "mk_1") srv.mark = { ...srv.mark, deleted_at: null, block_id: o.block_id };
        } else if (o.op === "update" && was) {
          Object.assign(was, o.block);
        }
      }
      return HttpResponse.json(applied(body.ops.map((o) => o.block_id)));
    }),
    http.post(`${API_BASE_URL}/marks/mk_1/restore`, () => {
      srv.calls.push("restore mk_1");
      srv.mark = { ...srv.mark, deleted_at: null };
      // A mark the note still cites comes back without its block.
      if (!usedElsewhere(srv.mark.block_id)) srv.blocks.get(srv.mark.block_id)!.gone = false;
      return HttpResponse.json(applied([]));
    }),
    http.delete(`${API_BASE_URL}/marks/mk_1`, () => {
      srv.calls.push("DELETE mk_1");
      srv.mark = { ...srv.mark, deleted_at: "x" };
      const b = srv.blocks.get(srv.mark.block_id);
      if (b) b.gone = true;
      return HttpResponse.json(applied([]));
    }),
  );
}

afterEach(() => {
  clearPendingNoteOps();
  server.resetHandlers();
});

async function mount() {
  act(() => {
    render(<NoteEditor noteId={7} variant="pane" />);
  });
  await screen.findByTestId("paper-ref-q1");
  const dom = document.querySelector<HTMLElement & { editor?: { view: EditorView } }>(".ProseMirror")!;
  return dom.editor!.view;
}

/** Types at the end of the user's own line (an older step of the editor's history). */
function type(view: EditorView, text: string) {
  act(() => {
    let end = 0;
    view.state.doc.descendants((n, pos) => {
      if (n.isText && n.text!.startsWith("Mine")) end = pos + n.nodeSize;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)).insertText(text));
  });
}

/** Longer than the editor's history groups edits (500 ms): the next edit is its own undo step. */
const pause = () => act(() => new Promise((r) => setTimeout(r, 650)));

/** Deletes the quote block as the user does: selected, then Backspace's transaction. */
function deleteQuote(view: EditorView) {
  act(() => {
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === "blockContainer" && n.attrs.id === "q1") {
        view.dispatch(view.state.tr.delete(pos, pos + n.nodeSize));
        return false;
      }
      return true;
    });
  });
}

/** Ctrl+Z with the caret in the note (the editor's own undo). */
function ctrlZInEditor(view: EditorView) {
  act(() => {
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)));
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true }));
  });
}

const settle = async () => {
  await act(async () => {
    await useNotesStore.getState().flush(7);
    await new Promise((r) => setTimeout(r, 60));
    await useNotesStore.getState().flush(7);
    await new Promise((r) => setTimeout(r, 60));
  });
};

const backOnServer = () => {
  expect(srv.blocks.get("q1")!.gone).toBe(false);
  expect(srv.mark).toMatchObject({ deleted_at: null, block_id: "q1" });
  expect(srv.calls).not.toContain("DELETE mk_1");
  expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_1"]);
};

describe.each([
  ["the note cites the mark inline too (note 463)", [QUOTE, MINE, CITES]],
  ["the quote block alone", [QUOTE, MINE]],
])("a quote block deleted in the note, then undone: %s", (_name, blocks) => {
  beforeEach(() => setup(blocks));

  it("Ctrl+Z in the editor brings the block and its mark back, and nothing deletes them again", async () => {
    const view = await mount();
    type(view, ")");
    await settle();
    await pause();
    deleteQuote(view);
    await pause();
    await settle();
    expect(srv.blocks.get("q1")!.gone).toBe(true);
    ctrlZInEditor(view);
    await settle();
    await waitFor(() => expect(view.dom.querySelector('[data-testid="paper-ref-q1"]')).not.toBeNull());
    backOnServer();
    // The undo took back the delete, not the typing before it.
    expect(view.state.doc.textContent).toContain("Mine)");
    // A later Ctrl+Z outside the note (the reader's history) has nothing of it to delete.
    act(() => undoKey(new KeyboardEvent("keydown", { key: "z", ctrlKey: true })));
    await settle();
    backOnServer();
  });
});

describe("the reader's history after the note's own undo (review: redo deleted a live mark)", () => {
  beforeEach(() => setup([QUOTE, MINE]));

  it("its delete is over: neither the reader's Ctrl+Z nor its redo touches the mark again", async () => {
    const view = await mount();
    deleteQuote(view);
    await settle();
    ctrlZInEditor(view);
    await settle();
    await waitFor(() => expect(view.dom.querySelector('[data-testid="paper-ref-q1"]')).not.toBeNull());
    const before = srv.calls.length;
    act(() => undoKey(new KeyboardEvent("keydown", { key: "z", ctrlKey: true })));
    act(() => undoKey(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: true })));
    await settle();
    expect(srv.calls.slice(before)).toEqual([]);
    backOnServer();
  });
});

describe("a quote block deleted alone: the notice's Undo", () => {
  beforeEach(() => setup([QUOTE, MINE]));

  it("brings the block and its mark back once; the editor's Ctrl+Z after it does not delete them again", async () => {
    const view = await mount();
    deleteQuote(view);
    await settle();
    const opts = toastFn.mock.calls.find((c) => c[0] === "Removed from the paper and the note")?.[1] as
      | { action: { onClick: () => void } }
      | undefined;
    expect(opts).toBeDefined();
    act(() => opts!.action.onClick());
    await settle();
    await waitFor(() => expect(view.dom.querySelector('[data-testid="paper-ref-q1"]')).not.toBeNull());
    backOnServer();
    expect(srv.calls.filter((c) => c === "restore mk_1")).toHaveLength(1);
  });
});
