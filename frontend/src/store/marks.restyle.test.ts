/** Changing a mark's style and colour (board item mark-restyle): shown at
 * once, saved in order, in the one undo history, and never in the way of
 * what is being typed in a note. */
import { waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "@/lib/api";
import { resetMarkHistory, resetMarkOps, useMarksStore } from "@/store/marks";
import { clearPendingNoteOps, useNotesStore } from "@/store/notes";
import type { Mark, NoteBlock } from "@/types/notes";

const { toastFn, toastError } = vi.hoisted(() => ({ toastFn: vi.fn(), toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: toastError, success: vi.fn() }) }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

const MARK: Mark = {
  id: "mk_1",
  paper_content_id: 3,
  block_id: "b_q",
  kind: "text",
  style: "highlight",
  color: "green",
  view: "html",
  pieces: [{ quote: "agent pose" }],
  lang: null,
  source_ref: null,
  section_key: "2 Method",
  status: "ok",
  created_at: "2026-11-17T00:00:00Z",
  deleted_at: null,
  note_id: 7,
  note_paper_id: 3,
  part_label: "2 Method",
  cite_block_id: null,
};
const PALETTE = ["green", "blue", "pink", "purple"].map((color) => ({ color, name: color, visible: true }));

function block(id: string, noteId: number, type = "paperQuote"): NoteBlock {
  const mark = type === "paperQuote";
  return {
    id,
    note_id: noteId,
    parent_id: null,
    type: type as NoteBlock["type"],
    props: mark ? { markId: "mk_1", kind: "text", style: "highlight", color: "green", quote: "agent pose" } : {},
    content: mark ? null : [{ type: "text", text: "mine", styles: {} }],
    text: "",
    author: "user",
    section_key: null,
    changed_rev: 1,
  };
}

const note = (id: number, revision = 4) => ({
  id,
  target_kind: "paper" as const,
  target_id: "3",
  title: "",
  revision,
  updated_at: "",
});

/** The server: its mark, its notes' revision, every request in order. */
let srv: { mark: Mark; revision: number; log: string[]; patches: unknown[]; fail: (number | null)[]; gate: Promise<void> | null };

function seedNote(id = 7) {
  return {
    note: note(id),
    blocks: [block("b_q", id), block("p1", id, "paragraph")],
    suggestions: [],
    comments: [],
    revision: 4,
  };
}

beforeEach(() => {
  toastFn.mockReset();
  toastError.mockReset();
  resetMarkOps();
  resetMarkHistory();
  clearPendingNoteOps();
  srv = { mark: { ...MARK }, revision: 4, log: [], patches: [], fail: [], gate: null };
  useMarksStore.setState({ marksByPaper: { 3: [MARK] }, colors: PALETTE, penColor: "pink", penOn: false, penSession: [] });
  useNotesStore.setState({
    notes: { 7: seedNote() },
    byTarget: { "paper:3": 7 },
    reloads: {},
    retrying: {},
    drafts: {},
    localEdits: {},
  });
  server.use(
    http.patch(`${API_BASE_URL}/marks/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Partial<Mark>;
      srv.log.push(`PATCH ${String(params.id)} ${JSON.stringify(body)}`);
      srv.patches.push(body);
      const status = srv.fail.shift() ?? null;
      if (srv.gate) await srv.gate;
      if (status !== null) return HttpResponse.json({ detail: "no" }, { status });
      srv.mark = { ...srv.mark, ...body };
      srv.revision += 1;
      const row: Partial<Mark> = { ...srv.mark };
      for (const k of ["note_paper_id", "part_label", "cite_block_id"] as const) delete row[k];
      return HttpResponse.json({
        mark: { ...row, block_props: { markId: "mk_1", style: row.style, color: row.color } },
        redrawn: [{ note_id: 7, revision: srv.revision, blocks: ["b_q"] }],
      });
    }),
    http.get(`${API_BASE_URL}/marks`, () => {
      srv.log.push("GET marks");
      return HttpResponse.json([srv.mark]);
    }),
    http.get(`${API_BASE_URL}/notes/7`, () => {
      srv.log.push("GET note");
      const b = block("b_q", 7);
      b.props = { ...b.props, style: srv.mark.style, color: srv.mark.color };
      return HttpResponse.json({
        note: note(7, srv.revision),
        blocks: [b, block("p1", 7, "paragraph")],
        suggestions: [],
        comments: [],
      });
    }),
    http.post(`${API_BASE_URL}/notes/7/ops`, async ({ request }) => {
      const body = (await request.json()) as { base_revision: number; ops: { block_id: string }[] };
      srv.log.push(`OPS base ${body.base_revision}`);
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

const onPaper = () => {
  const m = useMarksStore.getState().marksByPaper[3]?.[0];
  return m && [m.style, m.color];
};
const inNote = () => {
  const p = useNotesStore.getState().notes[7]!.blocks.find((b) => b.id === "b_q")!.props;
  return [p.style, p.color ?? null];
};
const restyle = (patch: Parameters<ReturnType<typeof useMarksStore.getState>["restyle"]>[1], id = "mk_1") =>
  useMarksStore.getState().restyle(id, patch);
const key = (k: string, shiftKey = false, target: EventTarget = window) => {
  const e = new KeyboardEvent("keydown", { key: k, ctrlKey: true, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
};
function gate() {
  let open = () => {};
  srv.gate = new Promise<void>((r) => {
    open = () => {
      srv.gate = null;
      r();
    };
  });
  return () => open();
}

describe("useMarksStore.restyle", () => {
  it("shows on the paper and in the note at once, before the server answers", async () => {
    const open = gate();
    const done = restyle({ style: "wavy", color: "blue" });
    expect(onPaper()).toEqual(["wavy", "blue"]);
    expect(inNote()).toEqual(["wavy", "blue"]);
    open();
    await done;
    expect(srv.patches).toEqual([{ style: "wavy", color: "blue" }]);
    expect(onPaper()).toEqual(["wavy", "blue"]);
    expect(toastFn).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("sends only what changed, null for no colour, and nothing for the same look", async () => {
    await restyle({ style: "highlight", color: "green" });
    expect(srv.patches).toEqual([]);
    await restyle({ style: "bar", color: "green" });
    await restyle({ color: null });
    expect(srv.patches).toEqual([{ style: "bar" }, { color: null }]);
    expect(inNote()).toEqual(["bar", null]);
    expect("color" in useNotesStore.getState().notes[7]!.blocks[0]!.props).toBe(false);
  });

  it("keeps what only the list knows about the mark", async () => {
    await restyle({ color: "blue" });
    expect(useMarksStore.getState().marksByPaper[3]![0]).toMatchObject({
      note_id: 7,
      note_paper_id: 3,
      part_label: "2 Method",
      cite_block_id: null,
      block_props: { color: "blue" },
    });
  });

  it("rapid picks land in the order made, and an early answer never shows an older pick", async () => {
    const open = gate();
    const a = restyle({ color: "blue" });
    const b = restyle({ style: "wavy" });
    const c = restyle({ color: "purple" });
    const seen: unknown[] = [];
    const off = useMarksStore.subscribe(() => seen.push(JSON.stringify(onPaper())));
    open();
    await Promise.all([a, b, c]);
    off();
    expect(srv.patches).toEqual([{ color: "blue" }, { style: "wavy" }, { color: "purple" }]);
    expect(new Set(seen)).toEqual(new Set([JSON.stringify(["wavy", "purple"])]));
    expect(inNote()).toEqual(["wavy", "purple"]);
  });

  it("a real failure puts the look and the remembered colour back, says so once and leaves no history", async () => {
    srv.fail = [500];
    await restyle({ color: "blue" });
    expect(onPaper()).toEqual(["highlight", "green"]);
    expect(inNote()).toEqual(["highlight", "green"]);
    expect(useMarksStore.getState().penColor).toBe("pink");
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(key("z").defaultPrevented).toBe(false);
  });

  it("a failed pick leaves the later one that landed", async () => {
    srv.fail = [500, null];
    await Promise.all([restyle({ color: "blue" }), restyle({ style: "wavy" })]);
    expect(onPaper()).toEqual(["wavy", "green"]);
    expect(inNote()).toEqual(["wavy", "green"]);
  });

  it.each([404, 409])("stale state (%i) resyncs with no toast", async (status) => {
    srv.fail = [status];
    server.use(http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([])));
    await restyle({ color: "blue" });
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toEqual([]));
    expect(toastError).not.toHaveBeenCalled();
    expect(toastFn).not.toHaveBeenCalled();
    await waitFor(() => expect(srv.log).toContain("GET note"));
  });

  it("a request that never answers is given up, and the server's look is shown", async () => {
    resetMarkOps(40);
    srv.gate = new Promise(() => undefined);
    await restyle({ color: "blue" });
    await waitFor(() => expect(srv.log).toContain("GET marks"));
    await waitFor(() => expect(onPaper()).toEqual(["highlight", "green"]));
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("a refetch or a reopen of the paper while a pick waits does not undo what is shown", async () => {
    server.use(http.get(`${API_BASE_URL}/papers/content/3/chunk-anchors`, () => HttpResponse.json([])));
    const open = gate();
    const done = restyle({ color: "blue" });
    await useMarksStore.getState().refetchMarks(3);
    expect(onPaper()).toEqual(["highlight", "blue"]);
    await useMarksStore.getState().loadPaper(3);
    expect(onPaper()).toEqual(["highlight", "blue"]);
    open();
    await done;
    expect(onPaper()).toEqual(["highlight", "blue"]);
  });

  it("a refetch answering with the look from before the change never replaces it", async () => {
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    server.use(
      http.get(`${API_BASE_URL}/marks`, async () => {
        const old = { ...srv.mark };
        await held;
        return HttpResponse.json([old]);
      }),
    );
    const open = gate();
    const done = restyle({ color: "blue" });
    // Sent after the pick, read before the server changed the mark.
    const refetch = useMarksStore.getState().refetchMarks(3);
    await new Promise((r) => setTimeout(r, 20));
    open();
    await done;
    answer();
    await refetch;
    expect(onPaper()).toEqual(["highlight", "blue"]);
  });

  it("a colourless mark made a highlight takes the remembered colour; a highlight never loses its colour", async () => {
    const plain = { ...MARK, style: "underline" as const, color: null };
    srv.mark = plain;
    useMarksStore.setState({ marksByPaper: { 3: [plain] } });
    await restyle({ style: "highlight" });
    expect(srv.patches).toEqual([{ style: "highlight", color: "pink" }]);
    await restyle({ color: null });
    expect(srv.patches).toHaveLength(1);
    expect(onPaper()).toEqual(["highlight", "pink"]);
  });

  it("a figure takes a colour, never a style", async () => {
    const fig = { ...MARK, kind: "figure" as const, style: null };
    srv.mark = fig;
    useMarksStore.setState({ marksByPaper: { 3: [fig] } });
    await restyle({ style: "wavy", color: "blue" });
    expect(srv.patches).toEqual([{ color: "blue" }]);
    await restyle({ color: null });
    expect(onPaper()).toEqual([null, null]);
  });

  it("works for a mark whose paper is not loaded, from its block", async () => {
    useMarksStore.setState({ marksByPaper: {} });
    await useMarksStore.getState().restyle("mk_1", { color: "blue" }, { kind: "text", style: "highlight", color: "green" });
    expect(srv.patches).toEqual([{ color: "blue" }]);
    expect(inNote()).toEqual(["highlight", "blue"]);
    key("z");
    await waitFor(() => expect(inNote()).toEqual(["highlight", "green"]));
    expect(useMarksStore.getState().marksByPaper).toEqual({});
  });

  it("a mark on a translation keeps everything but its look", async () => {
    const tr = { ...MARK, lang: "zh-TW", source_ref: "h:4", status: "translation_changed" as const };
    srv.mark = tr;
    useMarksStore.setState({ marksByPaper: { 3: [tr] } });
    await restyle({ style: "bar", color: null });
    expect(useMarksStore.getState().marksByPaper[3]![0]).toMatchObject({ ...tr, style: "bar", color: null });
  });

  it("the pen no longer joins strokes to a mark that was restyled", async () => {
    useMarksStore.setState({ penOn: true, penSession: [{ id: "mk_1", color: "green", places: ["h:1"] }] });
    await restyle({ style: "wavy" });
    expect(useMarksStore.getState().penSession).toEqual([]);
  });
});

describe("the remembered colour", () => {
  const pen = () => useMarksStore.getState().penColor;

  it("follows a picked colour; a style alone and no colour keep it", async () => {
    await restyle({ style: "bar" });
    expect(pen()).toBe("pink");
    await restyle({ color: "blue" });
    expect(pen()).toBe("blue");
    await restyle({ color: null });
    expect(pen()).toBe("blue");
  });

  it("goes back with undo and forward with redo", async () => {
    await restyle({ color: "blue" });
    key("z");
    expect(pen()).toBe("pink");
    key("y");
    expect(pen()).toBe("blue");
  });

  it("an undo never takes back a colour chosen since", async () => {
    await restyle({ color: "blue" });
    useMarksStore.getState().setPen(true, "purple");
    key("z");
    expect(pen()).toBe("purple");
    expect(onPaper()).toEqual(["highlight", "green"]);
  });
});

describe("restyles in the one undo history", () => {
  it("undoes and redoes each pick in turn, at once, with no toast", async () => {
    await restyle({ style: "wavy" });
    await restyle({ color: null });
    key("z");
    expect(onPaper()).toEqual(["wavy", "green"]);
    key("z");
    expect(onPaper()).toEqual(["highlight", "green"]);
    expect(inNote()).toEqual(["highlight", "green"]);
    key("z", true);
    key("y");
    expect(onPaper()).toEqual(["wavy", null]);
    await waitFor(() =>
      expect(srv.patches).toEqual([
        { style: "wavy" },
        { color: null },
        { color: "green" },
        { style: "highlight" },
        { style: "wavy" },
        { color: null },
      ]),
    );
    expect(toastFn).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a colourless mark made a highlight goes back to both at once", async () => {
    const plain = { ...MARK, style: "underline" as const, color: null };
    srv.mark = plain;
    useMarksStore.setState({ marksByPaper: { 3: [plain] } });
    await restyle({ style: "highlight" });
    key("z");
    await waitFor(() => expect(srv.patches[1]).toEqual({ style: "underline", color: null }));
    expect(onPaper()).toEqual(["underline", null]);
  });

  it("undoing a delete, then the restyle before it, brings the mark back in its first look", async () => {
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => HttpResponse.json({})),
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, () => HttpResponse.json({})),
    );
    await restyle({ color: "blue" });
    await useMarksStore.getState().remove("mk_1");
    key("z");
    key("z");
    await waitFor(() => expect(srv.patches).toEqual([{ color: "blue" }, { color: "green" }]));
    await waitFor(() => expect(onPaper()).toEqual(["highlight", "green"]));
  });

  it("an undo that really fails shows the look the server still has", async () => {
    await restyle({ color: "blue" });
    srv.fail = [500];
    key("z");
    expect(onPaper()).toEqual(["highlight", "green"]);
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(onPaper()).toEqual(["highlight", "blue"]);
    expect(useMarksStore.getState().penColor).toBe("blue");
  });

  it("Ctrl+Z on a colour pill is the marks' undo, though it sits in the note; text fields keep theirs", async () => {
    await restyle({ color: "blue" });
    document.body.innerHTML = `<div contenteditable="true"><p id="text"></p>
      <div contenteditable="false"><button id="pill" data-mark-pill="mk_1"></button><button id="other"></button></div></div>
      <input id="field">`;
    for (const id of ["text", "field", "other"]) {
      expect(key("z", false, document.getElementById(id)!).defaultPrevented).toBe(false);
    }
    expect(onPaper()).toEqual(["highlight", "blue"]);
    expect(key("z", false, document.getElementById("pill")!).defaultPrevented).toBe(true);
    expect(onPaper()).toEqual(["highlight", "green"]);
    document.body.innerHTML = "";
  });
});

describe("a restyle beside typing in the same note", () => {
  const type = (text: string) =>
    useNotesStore.getState().applyLocal(7, [
      { op: "update", block_id: "p1", block: { type: "paragraph", props: {}, content: [{ type: "text", text, styles: {} }] } },
    ]);
  const text = () => JSON.stringify(useNotesStore.getState().notes[7]!.blocks.find((b) => b.id === "p1")!.content);

  it("saves what was typed first, and both stay with no reload of the note", async () => {
    type("typed before");
    await restyle({ color: "blue" });
    expect(srv.log).toEqual(["OPS base 4", 'PATCH mk_1 {"color":"blue"}']);
    expect(text()).toContain("typed before");
    expect(inNote()).toEqual(["highlight", "blue"]);
    expect(useNotesStore.getState().reloads[7]).toBeUndefined();
  });

  it("keeps what is typed while it saves, and the next edit builds on its revision", async () => {
    const open = gate();
    const done = restyle({ color: "blue" });
    await waitFor(() => expect(srv.patches).toHaveLength(1));
    type("typed meanwhile");
    open();
    await done;
    expect(text()).toContain("typed meanwhile");
    expect(useNotesStore.getState().notes[7]!.revision).toBe(5);
    await useNotesStore.getState().flush(7);
    // Based on the restyle: moving the restyled block next is no conflict.
    expect(srv.log.at(-1)).toBe("OPS base 5");
  });

  it("reloads the note when someone else changed it in between", async () => {
    srv.revision = 9;
    await restyle({ color: "blue" });
    await waitFor(() => expect(useNotesStore.getState().notes[7]!.revision).toBe(10));
    expect(srv.log).toContain("GET note");
    expect(inNote()).toEqual(["highlight", "blue"]);
  });
});
