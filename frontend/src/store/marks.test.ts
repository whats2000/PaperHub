import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";

import { API_BASE_URL } from "@/lib/api";
import {
  MarkOpTimeout,
  inlineCiteAt,
  markHint,
  queueMarkOp,
  groupMarkActions,
  resetMarkHistory,
  resetMarkOps,
  trackedMarkChanges,
  useMarksStore,
} from "@/store/marks";
import { useNotesStore } from "@/store/notes";
import type { Mark, MarkCreated, NoteBlock } from "@/types/notes";

const { toastFn, toastError } = vi.hoisted(() => ({ toastFn: vi.fn(), toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: toastError, success: vi.fn() }) }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const MARK: Mark = {
  id: "mk_1",
  paper_content_id: 3,
  block_id: "b_q",
  kind: "text", style: "highlight",
  color: "green",
  view: "html",
  pieces: [{ quote: "agent pose", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
  lang: null,
  source_ref: null,
  section_key: "2 Method",
  status: "ok",
  created_at: "2026-11-17T00:00:00Z",
  deleted_at: null,
};

function block(id: string, type: string, props: Record<string, unknown> = {}): NoteBlock {
  return {
    id,
    note_id: 7,
    parent_id: null,
    type: type as NoteBlock["type"],
    props,
    content: [],
    text: "",
    author: "user",
    section_key: null,
    changed_rev: 1,
  };
}

const note = {
  id: 7,
  target_kind: "paper" as const,
  target_id: "3",
  title: "Duo-Virtual Spaces",
  revision: 4,
  updated_at: "2026-11-17T00:00:00Z",
};

let noteLoads = 0;

beforeEach(() => {
  toastFn.mockReset();
  toastError.mockReset();
  noteLoads = 0;
  resetMarkOps();
  resetMarkHistory();
  useMarksStore.setState({ marksByPaper: {}, chunksByPaper: {} });
  useNotesStore.setState({
    notes: {
      7: {
        note,
        blocks: [block("s2", "section"), block("p1", "paragraph"), block("d1", "divider"), block("p2", "paragraph")],
        suggestions: [],
        comments: [],
        revision: 4,
      },
    },
    byTarget: { "paper:3": 7 },
    quoteTarget: null,
    activePart: {},
    lastCaret: {},
  });
  server.use(
    http.get(`${API_BASE_URL}/notes/7`, () => {
      noteLoads += 1;
      return HttpResponse.json({ note, blocks: [], suggestions: [], comments: [] });
    }),
  );
});

describe("useMarksStore.create", () => {
  it("adds the mark and refreshes the open note, with no toast", async () => {
    const created: MarkCreated = {
      mark: MARK,
      block: null,
      saved_to: { note_id: 7, paper_title: "Duo-Virtual Spaces", section: "2 Method", part_index: 1, part_count: 2 },
    };
    let body: unknown = null;
    server.use(
      http.post(`${API_BASE_URL}/marks`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(created);
      }),
    );
    useNotesStore.setState({ quoteTarget: { noteId: 7, blockId: "p1" } });
    await useMarksStore.getState().create({
      paper_content_id: 3,
      kind: "text", style: "highlight",
      color: "green",
      view: "html",
      pieces: MARK.pieces,
      section_key: "2 Method",
      hint_block_id: "p1",
    });
    expect(body).toMatchObject({ hint_block_id: "p1", section_key: "2 Method" });
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([{ ...MARK, note_id: 7 }]);
    // A normal save (its section, the note in view) says nothing.
    expect(toastFn).not.toHaveBeenCalled();
    // "Quote from the paper" points at one quote: the next goes to the section.
    expect(useNotesStore.getState().quoteTarget).toBeNull();
    await waitFor(() => expect(noteLoads).toBe(1));
  });

  it("remembers the colour of each mark made, so the next drag and the highlighter use it", async () => {
    const created = (color: string | null): MarkCreated => ({
      mark: { ...MARK, color },
      block: null,
      saved_to: { note_id: 7, paper_title: "Duo-Virtual Spaces", section: "2 Method", part_index: 1, part_count: 2 },
    });
    let next: string | null = "blue";
    server.use(http.post(`${API_BASE_URL}/marks`, () => HttpResponse.json(created(next))));
    useMarksStore.setState({ penColor: "green" });
    const base = { paper_content_id: 3, kind: "text" as const, style: "underline" as const, view: "html" as const, pieces: MARK.pieces, section_key: "2 Method" };
    await useMarksStore.getState().create({ ...base, color: "blue" });
    expect(useMarksStore.getState().penColor).toBe("blue");
    // A mark with no colour keeps the last real colour (a highlight needs one).
    next = null;
    await useMarksStore.getState().create({ ...base, color: null });
    expect(useMarksStore.getState().penColor).toBe("blue");
  });

  it("does not change the remembered colour when the save fails", async () => {
    server.use(http.post(`${API_BASE_URL}/marks`, () => HttpResponse.json({ detail: "x" }, { status: 500 })));
    useMarksStore.setState({ penColor: "green" });
    await expect(
      useMarksStore.getState().create({
        paper_content_id: 3, kind: "text", style: "highlight", color: "pink", view: "html", pieces: MARK.pieces, section_key: "2 Method",
      }),
    ).rejects.toBeTruthy();
    expect(useMarksStore.getState().penColor).toBe("green");
  });
});

describe("useMarksStore.remove", () => {
  it("deletes with Undo, then a plain Mark restored", async () => {
    const calls: string[] = [];
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => {
        calls.push("delete");
        return HttpResponse.json({ revision: 5, applied: ["b_q"], rejected: [], change_set_id: null });
      }),
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, () => {
        calls.push("restore");
        return HttpResponse.json({ revision: 6, applied: ["b_q"], rejected: [], change_set_id: null });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().remove("mk_1");
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
    expect(toastFn.mock.lastCall?.[0]).toBe("Removed from the paper and the note");

    const undo = (toastFn.mock.lastCall![1] as { action: { label: string; onClick: () => void } }).action;
    expect(undo.label).toBe("Undo");
    undo.onClick();
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toHaveLength(1));
    // The mark is back on screen: no toast says so.
    await waitFor(() => expect(calls).toEqual(["delete", "restore"]));
    expect(toastFn).toHaveBeenCalledTimes(1);
  });
});

describe("markHint", () => {
  it("is the quote target first, then the note's last caret block, else null (end of note)", () => {
    // [user, 2026-11-19] Never placed the caret: the server appends.
    expect(markHint(3)).toBeNull();
    // Headings and parts no longer decide placement.
    useNotesStore.setState({ activePart: { 7: "d1" } });
    expect(markHint(3)).toBeNull();
    useNotesStore.getState().setLastCaret(7, "p1");
    expect(markHint(3)).toBe("p1");
    useNotesStore.setState({ quoteTarget: { noteId: 7, blockId: "p2" } });
    expect(markHint(3)).toBe("p2");
  });

  it("drops a caret block that was deleted since", () => {
    useNotesStore.getState().setLastCaret(7, "gone");
    expect(markHint(3)).toBeNull();
  });

  it("moves the last caret onto each new mark so marks in a row stay in order", async () => {
    server.use(
      http.post(`${API_BASE_URL}/marks`, () =>
        HttpResponse.json({
          mark: { ...MARK, block_id: "b_new" },
          block: null,
          saved_to: { note_id: 7, paper_title: "x", section: null, part_index: 0, part_count: 1 },
        }),
      ),
    );
    useNotesStore.getState().setLastCaret(7, "p1");
    await useMarksStore.getState().create({
      paper_content_id: 3, kind: "text", style: "highlight", color: "green", view: "html",
      pieces: MARK.pieces, section_key: null, hint_block_id: "p1",
    });
    expect(useNotesStore.getState().lastCaret[7]).toBe("b_new");
  });
});

describe("where a mark goes with no caret this visit (a reload, another device)", () => {
  // [user, 2026-11-22] The server puts it after the block the user last
  // edited (the agent's blocks do not count), else at the note's end: the
  // reader sends no block of its own.
  it("markHint sends none, and none for a caret block deleted since", () => {
    expect(markHint(3)).toBeNull();
    useNotesStore.getState().setLastCaret(7, "gone");
    expect(markHint(3)).toBeNull();
  });

  it("inlineCiteAt names no block (offset: the block's end)", () => {
    expect(inlineCiteAt(3)).toEqual({ block_id: null, offset: null });
    useNotesStore.getState().setLastCaret(7, "gone", 4);
    expect(inlineCiteAt(3)).toEqual({ block_id: null, offset: null });
    useNotesStore.getState().setLastCaret(7, "p1", 2);
    expect(inlineCiteAt(3)).toEqual({ block_id: "p1", offset: 2 });
  });
});

describe("the highlighter (pen)", () => {
  it("turns the pen and Box off each other, keeps its colour, and ends the session when off", () => {
    const s = () => useMarksStore.getState();
    s().setBoxOn(true);
    s().setPen(true, "blue");
    expect(s()).toMatchObject({ penOn: true, penColor: "blue", boxOn: false });
    s().notePenMark({ id: "mk_1", color: "blue", places: ["h:1"] });
    expect(s().penSession).toHaveLength(1);
    s().setBoxOn(true);
    expect(s()).toMatchObject({ penOn: false, boxOn: true, penColor: "blue", penSession: [] });
    // Back on: the colour chosen last.
    s().setPen(true);
    expect(s()).toMatchObject({ penOn: true, penColor: "blue", boxOn: false });
    s().setPen(false);
    expect(s().penSession).toEqual([]);
  });
});

describe("useMarksStore.erase", () => {
  const TWO: Mark = {
    ...MARK,
    note_id: 7,
    pieces: [
      { quote: "agent pose", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" },
      { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" },
    ],
  };

  it("erases one piece and keeps the rest, with no toast; Ctrl+Z puts it back", async () => {
    const calls: string[] = [];
    const erased = { ...TWO, pieces: [TWO.pieces[0], { ...TWO.pieces[1], erased: true }] };
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1/pieces/1`, () => {
        calls.push("erase");
        return HttpResponse.json({ ...erased, note_id: undefined });
      }),
      http.post(`${API_BASE_URL}/marks/mk_1/pieces/1/restore`, () => {
        calls.push("restore");
        return HttpResponse.json({ ...TWO, note_id: undefined });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [TWO] } });
    await useMarksStore.getState().erase("mk_1", 1);
    const after = useMarksStore.getState().marksByPaper[3]![0]!;
    expect(after.pieces[0]!.erased).toBeUndefined();
    expect(after.pieces[1]!.erased).toBe(true);
    expect(after.note_id).toBe(7);
    expect(toastFn).not.toHaveBeenCalled();

    ctrl("z");
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]![0]!.pieces[1]!.erased).toBeUndefined());
    expect(toastFn).not.toHaveBeenCalled();
    expect(calls).toEqual(["erase", "restore"]);
  });

  it("the server decides a mark left empty is deleted: Undo, then a plain Mark restored", async () => {
    const calls: string[] = [];
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1/pieces/0`, () => {
        calls.push("erase");
        return HttpResponse.json({ ...MARK, pieces: [{ ...MARK.pieces[0], erased: true }], deleted_at: "2026-11-17T01:00:00Z" });
      }),
      http.post(`${API_BASE_URL}/marks/mk_1/pieces/0/restore`, () => {
        calls.push("restore");
        return HttpResponse.json(MARK);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().erase("mk_1", 0);
    expect(calls).toEqual(["erase"]);
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
    expect(toastFn.mock.lastCall?.[0]).toBe("Removed from the paper and the note");
    const undo = (toastFn.mock.lastCall![1] as { action: { label: string; onClick: () => void } }).action;
    undo.onClick();
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toMatchObject([{ id: "mk_1", note_id: 7 }]));
    expect(calls).toEqual(["erase", "restore"]);
  });

  it("waits for a pending stroke: the erase sees the joined mark, not the copy from before", async () => {
    let finishJoin!: () => void;
    const joined: Mark = {
      ...MARK,
      note_id: 7,
      pieces: [MARK.pieces[0]!, { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
    };
    const calls: string[] = [];
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1/pieces/0`, () => {
        calls.push("erase");
        return HttpResponse.json({ ...joined, pieces: [{ ...joined.pieces[0], erased: true }, joined.pieces[1]] });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    // A stroke joining a second piece is still saving.
    const join = queueMarkOp(
      () =>
        new Promise<void>((resolve) => {
          finishJoin = () => {
            useMarksStore.setState({ marksByPaper: { 3: [joined] } });
            calls.push("join");
            resolve();
          };
        }),
    );
    const erase = useMarksStore.getState().erase("mk_1", 0);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual([]);
    finishJoin();
    await Promise.all([join, erase]);
    expect(calls).toEqual(["join", "erase"]);
    // The joined piece stays: only the first was erased.
    const after = useMarksStore.getState().marksByPaper[3]!;
    expect(after).toHaveLength(1);
    expect(after[0]!.pieces[1]!.erased).toBeUndefined();
  });
});

describe("useMarksStore.split", () => {
  it("makes the newest piece its own mark", async () => {
    const two: Mark = {
      ...MARK,
      note_id: 7,
      pieces: [MARK.pieces[0]!, { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
    };
    const split: Mark = { ...MARK, id: "mk_2", block_id: "b_2", pieces: [two.pieces[1]!] };
    // The server's original, as it now is: the piece it moved is flagged.
    const original: Mark = { ...two, note_id: undefined, pieces: [two.pieces[0]!, { ...two.pieces[1]!, removed: true }] };
    server.use(http.post(`${API_BASE_URL}/marks/mk_1/split`, () => HttpResponse.json({ ...split, original })));
    // The client's copy is stale (a third piece it never heard of is not
    // guessed at): the store takes the server's.
    useMarksStore.setState({ marksByPaper: { 3: [{ ...two, pieces: [two.pieces[0]!] }] } });
    await useMarksStore.getState().split("mk_1");
    const list = useMarksStore.getState().marksByPaper[3]!;
    expect(list.map((m) => m.id)).toEqual(["mk_1", "mk_2"]);
    expect(list[0]!.pieces).toHaveLength(2);
    expect(list[0]!.pieces[1]!.removed).toBe(true);
    expect(list[0]!.note_id).toBe(7);
    expect(list[1]).not.toHaveProperty("original");
    expect(list[1]).toMatchObject({ id: "mk_2", note_id: 7 });
  });
});

describe("the mark-op queue", () => {
  it("gives up a hung op: its own error toast, then the queue carries on", async () => {
    resetMarkOps(40);
    const onTimeout = vi.fn();
    let aborted = false;
    const hung = queueMarkOp((signal) => {
      signal.addEventListener("abort", () => (aborted = true));
      return new Promise<never>(() => undefined);
    }, { onTimeout });
    const next = queueMarkOp(() => Promise.resolve("next"));
    await expect(hung).rejects.toBeInstanceOf(MarkOpTimeout);
    await expect(next).resolves.toBe("next");
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(aborted).toBe(true);
  });

  it("an erase whose request never answers says so once, and a later split still runs", async () => {
    resetMarkOps(40);
    const calls: string[] = [];
    const two: Mark = {
      ...MARK,
      note_id: 7,
      pieces: [MARK.pieces[0]!, { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
    };
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1/pieces/0`, () => {
        calls.push("erase");
        return new Promise<never>(() => undefined);
      }),
      http.post(`${API_BASE_URL}/marks/mk_1/split`, () => {
        calls.push("split");
        return HttpResponse.json({ ...MARK, id: "mk_2", pieces: [two.pieces[1]], original: two });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [two] } });
    await useMarksStore.getState().erase("mk_1", 0);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith("Couldn't erase that piece.");
    await useMarksStore.getState().split("mk_1");
    expect(calls).toEqual(["erase", "split"]);
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe("useMarksStore.remove in the queue", () => {
  it("a delete made while a join is saving waits for it", async () => {
    const calls: string[] = [];
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => {
        calls.push("delete");
        return HttpResponse.json({ revision: 5, applied: ["b_q"], rejected: [], change_set_id: null });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    let finishJoin!: () => void;
    const join = queueMarkOp(
      () =>
        new Promise<void>((resolve) => {
          finishJoin = () => {
            calls.push("join");
            resolve();
          };
        }),
    );
    const del = useMarksStore.getState().remove("mk_1");
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual([]);
    // Not taken off the paper yet either: the join may still change it.
    expect(useMarksStore.getState().marksByPaper[3]).toHaveLength(1);
    finishJoin();
    await Promise.all([join, del]);
    expect(calls).toEqual(["join", "delete"]);
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
  });
});

describe("an op that reached the server but timed out", () => {
  it("is followed by one refetch, so the store matches the server", async () => {
    resetMarkOps(40);
    const two: Mark = {
      ...MARK,
      note_id: 7,
      pieces: [MARK.pieces[0]!, { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
    };
    // The server's copy: the erase lands there, its answer never arrives.
    let onServer: Mark = two;
    let refetches = 0;
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1/pieces/0`, () => {
        onServer = { ...two, pieces: [{ ...two.pieces[0]!, erased: true }, two.pieces[1]!] };
        return new Promise<never>(() => undefined);
      }),
      http.get(`${API_BASE_URL}/marks`, () => {
        refetches += 1;
        return HttpResponse.json([onServer]);
      }),
      http.get(`${API_BASE_URL}/papers/content/3/chunk-anchors`, () => HttpResponse.json([])),
    );
    useMarksStore.setState({ marksByPaper: { 3: [two] } });
    await useMarksStore.getState().erase("mk_1", 0);
    expect(toastError).toHaveBeenCalledWith("Couldn't erase that piece.");
    // The next op runs after the reconcile.
    await queueMarkOp(() => Promise.resolve());
    expect(refetches).toBe(1);
    expect(useMarksStore.getState().marksByPaper[3]![0]!.pieces[0]!.erased).toBe(true);
  });
});

describe("the refetch after a timeout", () => {
  /** A queued op that never answers on paper 3: its timeout starts a refetch. */
  const hangOnPaper3 = () =>
    queueMarkOp(() => new Promise<never>(() => undefined), { paperId: 3 }).catch(() => undefined);

  it("a refetch that itself timed out never writes its late snapshot", async () => {
    resetMarkOps(40);
    const stale: Mark = { ...MARK, id: "mk_stale" };
    server.use(
      http.get(`${API_BASE_URL}/marks`, async () => {
        await new Promise((r) => setTimeout(r, 150));
        return HttpResponse.json([stale]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await hangOnPaper3();
    // The refetch times out too; the queue moves on.
    await queueMarkOp(() => Promise.resolve());
    // A later op's result, after the refetch was given up.
    const later: Mark = { ...MARK, id: "mk_later", note_id: 7 };
    useMarksStore.setState({ marksByPaper: { 3: [later] } });
    await new Promise((r) => setTimeout(r, 250));
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_later"]);
  });

  it("refetches marks only (not the chunk anchors) and keeps a mark created meanwhile", async () => {
    resetMarkOps(400);
    let anchors = 0;
    const made: Mark = { ...MARK, id: "mk_new", block_id: "b_new" };
    server.use(
      http.get(`${API_BASE_URL}/papers/content/3/chunk-anchors`, () => {
        anchors += 1;
        return new Promise<never>(() => undefined);
      }),
      http.post(`${API_BASE_URL}/marks`, () =>
        HttpResponse.json({
          mark: made,
          block: null,
          saved_to: { note_id: 7, paper_title: "Duo", section: "2 Method", part_index: 0, part_count: 1 },
        }),
      ),
      http.get(`${API_BASE_URL}/marks`, async () => {
        // A selection's mark (not queued) lands while the refetch is out.
        await useMarksStore.getState().create({
          paper_content_id: 3,
          kind: "text", style: "highlight",
          color: "green",
          view: "html",
          pieces: MARK.pieces,
          section_key: "2 Method",
        });
        // The snapshot was taken before it.
        return HttpResponse.json([MARK]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    resetMarkOps(40);
    await hangOnPaper3();
    const started = Date.now();
    await queueMarkOp(() => Promise.resolve());
    // The queue was not held by the chunk-anchor fetch (it never answers).
    expect(Date.now() - started).toBeLessThan(200);
    expect(anchors).toBe(0);
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id).sort()).toEqual(["mk_1", "mk_new"]);
  });
});


describe("the refetch merge", () => {
  const created = (mark: Mark): MarkCreated => ({
    mark,
    block: null,
    saved_to: { note_id: 7, paper_title: "Duo", section: "2 Method", part_index: 0, part_count: 1 },
  });
  const body = {
    paper_content_id: 3,
    kind: "text" as const, style: "highlight" as const,
    color: "green" as const,
    view: "html" as const,
    pieces: MARK.pieces,
    section_key: "2 Method",
  };

  it("a deleted mark whose delete landed but timed out does not come back", async () => {
    resetMarkOps(40);
    let onServer: Mark[] = [];
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => {
        onServer = [MARK];
        return HttpResponse.json(created(MARK));
      }),
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => {
        onServer = [];
        return new Promise<never>(() => undefined);
      }),
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json(onServer)),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    // M is the latest create before the refetch goes out.
    await useMarksStore.getState().create(body);
    await useMarksStore.getState().remove("mk_1");
    await queueMarkOp(() => Promise.resolve());
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
  });

  it("a mark made before the refetch and gone from the server (another tab) is dropped", async () => {
    resetMarkOps(40);
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => HttpResponse.json(created(MARK))),
      // Deleted elsewhere: the server no longer has it.
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([])),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    await useMarksStore.getState().create(body);
    await queueMarkOp(() => new Promise<never>(() => undefined), { paperId: 3 }).catch(() => undefined);
    await queueMarkOp(() => Promise.resolve());
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
  });

  it("a refetch keeps a change made after it went out and drops one made before (the > boundary)", async () => {
    const replies: ((marks: Mark[]) => void)[] = [];
    let n = 0;
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => HttpResponse.json(created({ ...MARK, id: `mk_${++n}` }))),
      http.get(
        `${API_BASE_URL}/marks`,
        () => new Promise<Response>((res) => replies.push((m) => res(HttpResponse.json(m)))),
      ),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    const first = useMarksStore.getState().refetchMarks(3);
    await useMarksStore.getState().create(body); // mk_1, while the first is out
    // The second refetch goes out with mk_1's change as its own `since`:
    // its snapshot already decides mk_1 (not newer, so dropped when gone).
    const second = useMarksStore.getState().refetchMarks(3);
    await useMarksStore.getState().create(body); // mk_2, after it went out
    await waitFor(() => expect(replies).toHaveLength(2));
    replies[1]!([]); // the server has neither
    await second;
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_2"]);
    replies[0]!([]); // the first, overtaken, writes nothing
    await first;
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_2"]);
  });

  it("a timed-out delete is not undone locally: the refetch decides, and a refused one comes back", async () => {
    resetMarkOps(40);
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => new Promise<never>(() => undefined)),
      // The refetch can't settle it either (it hangs too).
      http.get(`${API_BASE_URL}/marks`, () => new Promise<never>(() => undefined)),
      http.delete(`${API_BASE_URL}/marks/mk_2`, () => HttpResponse.json({ detail: "no" }, { status: 500 })),
    );
    const other: Mark = { ...MARK, id: "mk_2", block_id: "b_2", note_id: 7 };
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }, other] } });
    await useMarksStore.getState().remove("mk_1");
    await queueMarkOp(() => Promise.resolve());
    // Unknown outcome: not put back as if the delete had failed.
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_2"]);
    expect(toastError).toHaveBeenCalledTimes(1);
    // A definite failure: the mark is still there.
    await useMarksStore.getState().remove("mk_2");
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_2"]);
    expect(toastError).toHaveBeenCalledTimes(2);
  });

  it("an older refetch answering after a newer one started never writes", async () => {
    const stale: Mark = { ...MARK, id: "mk_stale" };
    const fresh: Mark = { ...MARK, id: "mk_fresh" };
    let calls = 0;
    server.use(
      http.get(`${API_BASE_URL}/marks`, async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise((r) => setTimeout(r, 60));
          return HttpResponse.json([stale]);
        }
        return HttpResponse.json([fresh]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    // Neither is aborted: only the generation tells them apart.
    const older = useMarksStore.getState().refetchMarks(3);
    const newer = useMarksStore.getState().refetchMarks(3);
    await Promise.all([older, newer]);
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_fresh"]);
  });

  it("a join made while the refetch is out shows, not the snapshot's older copy", async () => {
    const joined: Mark = {
      ...MARK,
      pieces: [MARK.pieces[0]!, { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
    };
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => HttpResponse.json(created(joined))),
      http.get(`${API_BASE_URL}/marks`, async () => {
        // A join (not queued) lands while the refetch is out.
        await useMarksStore.getState().create({ ...body, join_to: "mk_1" });
        // The snapshot was taken before it.
        return HttpResponse.json([MARK]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().refetchMarks(3);
    const marks = useMarksStore.getState().marksByPaper[3]!;
    expect(marks).toHaveLength(1);
    expect(marks[0]!.pieces).toHaveLength(2);
  });

  it("keeps no record of local changes once no refetch needs it", async () => {
    let n = 0;
    const make = () => created({ ...MARK, id: `mk_${(n += 1)}`, block_id: `b_${n}` });
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => HttpResponse.json(make())),
      http.get(`${API_BASE_URL}/marks`, async () => {
        await useMarksStore.getState().create(body);
        expect(trackedMarkChanges()).toBe(1);
        return HttpResponse.json([]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    // No refetch out: nothing to remember.
    for (let i = 0; i < 3; i += 1) await useMarksStore.getState().create(body);
    expect(trackedMarkChanges()).toBe(0);
    await useMarksStore.getState().refetchMarks(3);
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_4"]);
    expect(trackedMarkChanges()).toBe(0);
  });
});

type Action = { label: string; onClick: () => void };
const lastAction = () => (toastFn.mock.lastCall![1] as { action: Action }).action;

describe("a mark's block deleted in the note (live bug A)", () => {
  it("leaves the reader at once, with a notice to undo; the editor's undo shows it again", async () => {
    let serverMarks: Mark[] = [];
    server.use(
      http.post(`${API_BASE_URL}/notes/7/ops`, () =>
        HttpResponse.json({ note_id: 7, revision: 5, applied: ["b_q"], rejected: [], suggested: [], reparented: [], change_set_id: "cs" }),
      ),
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json(serverMarks)),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    const notes = useNotesStore.getState();
    notes.applyLocal(7, [{ op: "delete", block_id: "b_q" }]);
    await notes.flush(7);
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toEqual([]));
    expect(toastFn).toHaveBeenCalledWith(
      "Removed from the paper and the note",
      expect.objectContaining({ id: "mark-deleted", description: "Ctrl+Z to undo" }),
    );

    serverMarks = [{ ...MARK, note_id: 7 }];
    notes.applyLocal(7, [
      { op: "insert", block_id: "b_q", block: { type: "paperQuote", props: { markId: "mk_1" } } as never, after: "p1" },
    ]);
    await notes.flush(7);
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toHaveLength(1));
  });

  it("an agent or change-set change to the note resyncs the paper's marks", async () => {
    server.use(http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([])));
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    const { noteMarksChanged } = await import("@/store/notes");
    noteMarksChanged(7);
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toEqual([]));
  });

  it("a mark recoloured from another note resyncs its paper (Task 16)", async () => {
    server.use(http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([{ ...MARK, note_id: 7, color: "blue" }])));
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }], 4: [] } });
    const { paperMarksChanged } = await import("@/store/notes");
    paperMarksChanged([3, 99]);
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]?.[0]?.color).toBe("blue"));
  });
});

describe("a mark action on stale state (409/404) resyncs quietly", () => {
  const stale = (status: number) => () => new HttpResponse("gone", { status });

  it.each([409, 404])("delete answered %i is a success: no error, the notice with Undo", async (status) => {
    server.use(http.delete(`${API_BASE_URL}/marks/mk_1`, stale(status)), http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([])));
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().remove("mk_1");
    expect(toastError).not.toHaveBeenCalled();
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
    expect(toastFn.mock.lastCall?.[0]).toBe("Removed from the paper and the note");
  });

  it("restore answered 409 is a success: the mark is back from the server", async () => {
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => HttpResponse.json({ revision: 5, applied: [], rejected: [] })),
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, stale(409)),
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([{ ...MARK, note_id: 7 }])),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().remove("mk_1");
    lastAction().onClick();
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toHaveLength(1));
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["erase", (s: ReturnType<typeof useMarksStore.getState>) => s.erase("mk_1", 0), "delete", "/marks/mk_1/pieces/0"],
    ["split", (s: ReturnType<typeof useMarksStore.getState>) => s.split("mk_1"), "post", "/marks/mk_1/split"],
  ] as const)("%s answered 409 refetches the marks, no error", async (_n, act, method, path) => {
    let lists = 0;
    server.use(
      http[method](`${API_BASE_URL}${path}`, stale(409)),
      http.get(`${API_BASE_URL}/marks`, () => {
        lists += 1;
        return HttpResponse.json([]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await act(useMarksStore.getState());
    await waitFor(() => expect(lists).toBe(1));
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a 500 still says so", async () => {
    server.use(http.delete(`${API_BASE_URL}/marks/mk_1`, stale(500)));
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().remove("mk_1");
    expect(toastError).toHaveBeenCalled();
  });
});

describe("Ctrl+Z in the reader", () => {
  it("undoes the delete while its notice shows, not while typing in an input", async () => {
    let restores = 0;
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => HttpResponse.json({ revision: 5, applied: [], rejected: [] })),
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, () => {
        restores += 1;
        return HttpResponse.json({ revision: 6, applied: [], rejected: [] });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().remove("mk_1");
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    await waitFor(() => expect(useMarksStore.getState().marksByPaper[3]).toHaveLength(1));
    expect(restores).toBe(1);
    // The notice is gone: a second Ctrl+Z does nothing more.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    expect(restores).toBe(1);
    input.remove();
  });


  it("keeps no time limit: Ctrl+Z long after the notice closed still undoes", async () => {
    let restores = 0;
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => HttpResponse.json({ revision: 5, applied: [], rejected: [] })),
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, () => {
        restores += 1;
        return HttpResponse.json({ revision: 6, applied: [], rejected: [] });
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await useMarksStore.getState().remove("mk_1");
      expect(toastFn).toHaveBeenLastCalledWith(
        "Removed from the paper and the note",
        expect.objectContaining({ duration: 2000, description: "Ctrl+Z to undo" }),
      );
      vi.advanceTimersByTime(60 * 60 * 1000);
      ctrl("z");
      await waitFor(() => expect(restores).toBe(1));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the mark undo / redo history", () => {
  const TWO: Mark = {
    ...MARK,
    note_id: 7,
    pieces: [MARK.pieces[0]!, { quote: "of time", chunk_start: 11, chunk_end: 11, prefix: "", suffix: "" }],
  };
  const NEW: Mark = { ...MARK, id: "mk_2", block_id: "b_2", note_id: 7 };
  const created = (mark: Mark): MarkCreated => ({
    mark,
    block: null,
    saved_to: { note_id: 7, paper_title: "", section: "2 Method", part_index: 0, part_count: 1 },
  });
  let calls: string[] = [];
  const ok = (name: string, body: unknown = { revision: 1, applied: [], rejected: [] }) => () => {
    calls.push(name);
    return HttpResponse.json(body as never);
  };

  beforeEach(() => {
    calls = [];
    server.use(
      http.post(`${API_BASE_URL}/marks`, ok("create", created(NEW))),
      http.delete(`${API_BASE_URL}/marks/mk_2`, ok("delete mk_2")),
      http.post(`${API_BASE_URL}/marks/mk_2/restore`, ok("restore mk_2")),
      http.delete(`${API_BASE_URL}/marks/mk_1/pieces/1`, ok("erase 1", { ...TWO, pieces: [TWO.pieces[0], { ...TWO.pieces[1], erased: true }] })),
      http.post(`${API_BASE_URL}/marks/mk_1/pieces/1/restore`, ok("restore 1", TWO)),
    );
  });

  const body = { paper_content_id: 3, kind: "text", style: "highlight", color: "green", view: "html", pieces: [] } as never;

  it("undoes mixed actions newest first, redoes them in order, and a new action clears redo", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [TWO] } });
    await useMarksStore.getState().create(body);
    await useMarksStore.getState().erase("mk_1", 1);
    calls = [];
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["restore 1"]));
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["restore 1", "delete mk_2"]));
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_1"]);
    ctrl("z", { shiftKey: true });
    await waitFor(() => expect(calls).toEqual(["restore 1", "delete mk_2", "restore mk_2"]));
    ctrl("y");
    await waitFor(() => expect(calls).toEqual(["restore 1", "delete mk_2", "restore mk_2", "erase 1"]));
    // Undo once, then a new action: nothing is left to redo.
    ctrl("z");
    await waitFor(() => expect(calls).toHaveLength(5));
    await useMarksStore.getState().erase("mk_1", 1);
    const before = calls.length;
    ctrl("y");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toHaveLength(before);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("undoes a join by erasing the piece the stroke added, and redo puts it back", async () => {
    server.use(http.post(`${API_BASE_URL}/marks`, ok("join", created(TWO))));
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().create({ ...(body as object), join_to: "mk_1" } as never);
    calls = [];
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["erase 1"]));
    ctrl("y");
    await waitFor(() => expect(calls).toEqual(["erase 1", "restore 1"]));
  });

  it("one stroke across two sections is one entry: one Ctrl+Z removes both marks, one redo restores both", async () => {
    let n = 0;
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => {
        n += 1;
        calls.push("create");
        return HttpResponse.json(created({ ...NEW, id: `mk_s${n}`, block_id: `b_s${n}` }));
      }),
      http.delete(`${API_BASE_URL}/marks/:id`, ({ params }) => ok(`delete ${String(params.id)}`)()),
      http.post(`${API_BASE_URL}/marks/:id/restore`, ({ params }) => ok(`restore ${String(params.id)}`)()),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    await groupMarkActions(async (group) => {
      await useMarksStore.getState().create(body, { group });
      await useMarksStore.getState().create(body, { group });
    });
    calls = [];
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["delete mk_s2", "delete mk_s1"]));
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
    ctrl("y");
    await waitFor(() => expect(calls).toEqual(["delete mk_s2", "delete mk_s1", "restore mk_s1", "restore mk_s2"]));
    expect(useMarksStore.getState().marksByPaper[3]).toHaveLength(2);
    // Nothing older to undo: the group was one entry.
    ctrl("z");
    await waitFor(() => expect(calls).toHaveLength(6));
    ctrl("z");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toHaveLength(6);
  });

  it("a create from another path while a group is saving is its own entry", async () => {
    let n = 0;
    server.use(
      http.post(`${API_BASE_URL}/marks`, () => {
        n += 1;
        return HttpResponse.json(created({ ...NEW, id: `mk_s${n}`, block_id: `b_s${n}` }));
      }),
      http.delete(`${API_BASE_URL}/marks/:id`, ({ params }) => ok(`delete ${String(params.id)}`)()),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    await groupMarkActions(async (group) => {
      await useMarksStore.getState().create(body, { group }); // mk_s1
      await useMarksStore.getState().create(body); // mk_s2: another path, no group
      await useMarksStore.getState().create(body, { group }); // mk_s3
    });
    calls = [];
    // The group ended last, so it is the newest entry; the stray one is next.
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["delete mk_s3", "delete mk_s1"]));
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["delete mk_s3", "delete mk_s1", "delete mk_s2"]));
  });

  it("ignores the keys inside an input or a contenteditable", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [TWO] } });
    await useMarksStore.getState().erase("mk_1", 1);
    calls = [];
    const input = document.createElement("input");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(input, editable);
    for (const el of [input, editable]) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
    input.remove();
    editable.remove();
  });

  it("an undo answered 409 resyncs quietly, no error toast", async () => {
    let lists = 0;
    server.use(
      http.post(`${API_BASE_URL}/marks/mk_1/pieces/1/restore`, () => new HttpResponse("gone", { status: 409 })),
      http.get(`${API_BASE_URL}/marks`, () => {
        lists += 1;
        return HttpResponse.json([TWO]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [TWO] } });
    await useMarksStore.getState().erase("mk_1", 1);
    ctrl("z");
    await waitFor(() => expect(lists).toBe(1));
    expect(toastError).not.toHaveBeenCalled();
  });

  it("an undo answered 500 says so", async () => {
    server.use(http.post(`${API_BASE_URL}/marks/mk_1/pieces/1/restore`, () => new HttpResponse("boom", { status: 500 })));
    useMarksStore.setState({ marksByPaper: { 3: [TWO] } });
    await useMarksStore.getState().erase("mk_1", 1);
    ctrl("z");
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Couldn't change the mark."));
  });

  it("the delete notice's Undo undoes that delete, not a newer action", async () => {
    server.use(
      http.delete(`${API_BASE_URL}/marks/mk_1`, ok("delete mk_1")),
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, ok("restore mk_1")),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    await useMarksStore.getState().remove("mk_1");
    const notice = toastFn.mock.lastCall![1] as { action: { onClick: () => void } };
    await useMarksStore.getState().create(body);
    calls = [];
    notice.action.onClick();
    await waitFor(() => expect(calls).toEqual(["restore mk_1"]));
    // Ctrl+Z now undoes the create.
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["restore mk_1", "delete mk_2"]));
  });
});

function ctrl(key: string, extra: KeyboardEventInit = {}): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, ...extra }));
}

describe("a short mark as an inline citation [user, 2026-11-21]", () => {
  const CHIP: Mark = { ...MARK, id: "mk_c", block_id: "b_c", note_id: 7 };
  const placed = { block_id: "p1", offset: 4, new_block: false };
  let calls: string[] = [];
  beforeEach(() => {
    calls = [];
    server.use(
      http.post(`${API_BASE_URL}/marks`, () =>
        HttpResponse.json({
          mark: CHIP,
          block: null,
          saved_to: { note_id: 7, paper_title: "", section: null, part_index: 0, part_count: 1 },
          cite: placed,
        } satisfies MarkCreated),
      ),
      http.delete(`${API_BASE_URL}/marks/mk_c`, ({ request }) => {
        calls.push(`delete ${new URL(request.url).search}`);
        return HttpResponse.json({ revision: 1, applied: [], rejected: [] });
      }),
      http.post(`${API_BASE_URL}/marks/mk_c/restore`, async ({ request }) => {
        calls.push(`restore ${await request.text()}`);
        return HttpResponse.json({ revision: 1, applied: [], rejected: [] });
      }),
    );
  });
  const body = {
    paper_content_id: 3, kind: "text", style: "highlight", color: "green", view: "html",
    pieces: [{ quote: "62%" }], section_key: null, cite_at: { block_id: "p1", offset: 3 },
  } as never;

  it("puts the note's last caret just after the chip", async () => {
    await useMarksStore.getState().create(body);
    expect(useNotesStore.getState().lastCaret[7]).toBe("p1");
    expect(useNotesStore.getState().lastCaretOffset[7]).toBe(4);
  });

  it("undo removes the chip and redo puts it back where it was", async () => {
    await useMarksStore.getState().create(body);
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["delete ?remove_cite=true"]));
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
    ctrl("y");
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(JSON.parse(calls[1]!.slice("restore ".length))).toEqual({ cite_at: { block_id: "p1", offset: 3 } });
  });

  it("undo of a chip in a paragraph made for it drops that paragraph too", async () => {
    server.use(
      http.post(`${API_BASE_URL}/marks`, () =>
        HttpResponse.json({
          mark: CHIP,
          block: null,
          saved_to: { note_id: 7, paper_title: "", section: null, part_index: 0, part_count: 1 },
          cite: { block_id: "p9", offset: 1, new_block: true },
        } satisfies MarkCreated),
      ),
    );
    await useMarksStore.getState().create(body);
    ctrl("z");
    await waitFor(() => expect(calls).toEqual(["delete ?remove_cite=true&drop_block=p9"]));
  });

  it("a reference block turned into a chip in the editor keeps its mark", async () => {
    server.use(
      http.post(`${API_BASE_URL}/notes/7/ops`, () =>
        HttpResponse.json({ note_id: 7, revision: 5, applied: ["b_c", "p1"], rejected: [], suggested: [], reparented: [], change_set_id: "cs" }),
      ),
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([CHIP])),
    );
    useMarksStore.setState({ marksByPaper: { 3: [CHIP] } });
    const notes = useNotesStore.getState();
    notes.applyLocal(7, [
      { op: "delete", block_id: "b_c" },
      {
        op: "update",
        block_id: "p1",
        block: { type: "paragraph", props: {}, content: [{ type: "markCite", props: { markId: "mk_c", text: "", paperId: 3 } }] },
      } as never,
    ]);
    await notes.flush(7);
    // The server keeps it (the chip still uses it): nothing to restore.
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_c"]);
    expect(toastFn).not.toHaveBeenCalled();
  });
});

describe("a mark block deleted while another block still uses the mark (live bug B, 2026-12-03)", () => {
  const ops = http.post(`${API_BASE_URL}/notes/7/ops`, () =>
    HttpResponse.json({ note_id: 7, revision: 5, applied: ["b_q"], rejected: [], suggested: [], reparented: [], change_set_id: "cs" }),
  );
  const cited = { ...block("p9", "paragraph"), content: [{ type: "markCite", props: { markId: "mk_1", text: "", paperId: 3 } }] } as unknown as NoteBlock;
  const copy = block("b_copy", "paperQuote", { markId: "mk_1" });

  it.each([
    ["an inline citation", cited],
    ["a copy of its block", copy],
  ])("%s: the mark stays, nothing is restored or deleted, the note is not reloaded (its undo stays)", async (_n, other) => {
    const calls: string[] = [];
    server.use(
      ops,
      http.post(`${API_BASE_URL}/marks/mk_1/restore`, () => {
        calls.push("restore");
        return HttpResponse.json({ revision: 6, applied: [], rejected: [] });
      }),
      http.delete(`${API_BASE_URL}/marks/mk_1`, () => {
        calls.push("delete");
        return HttpResponse.json({ revision: 6, applied: [], rejected: [] });
      }),
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([{ ...MARK, note_id: 7 }])),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    useNotesStore.setState((s) => ({
      notes: { 7: { ...s.notes[7]!, blocks: [...s.notes[7]!.blocks, block("b_q", "paperQuote", { markId: "mk_1" }), other] } },
    }));
    const notes = useNotesStore.getState();
    notes.applyLocal(7, [{ op: "delete", block_id: "b_q" }]);
    await notes.flush(7);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(noteLoads).toBe(0);
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => m.id)).toEqual(["mk_1"]);
    expect(toastFn).not.toHaveBeenCalledWith("Removed from the paper and the note", expect.anything());
  });
});

describe("a copy of the block in another note does not keep the mark (the server's rule)", () => {
  it("deleting its block in its own note says so, with Undo", async () => {
    server.use(
      http.post(`${API_BASE_URL}/notes/7/ops`, () =>
        HttpResponse.json({ note_id: 7, revision: 5, applied: ["b_q"], rejected: [], suggested: [], reparented: [], change_set_id: "cs" }),
      ),
      http.get(`${API_BASE_URL}/marks`, () => HttpResponse.json([])),
    );
    useMarksStore.setState({ marksByPaper: { 3: [{ ...MARK, note_id: 7 }] } });
    useNotesStore.setState((s) => ({
      notes: {
        7: { ...s.notes[7]!, blocks: [...s.notes[7]!.blocks, block("b_q", "paperQuote", { markId: "mk_1" })] },
        8: { ...s.notes[7]!, note: { ...s.notes[7]!.note, id: 8 }, blocks: [block("b_copy", "paperQuote", { markId: "mk_1" })] },
      },
    }));
    const notes = useNotesStore.getState();
    notes.applyLocal(7, [{ op: "delete", block_id: "b_q" }]);
    await notes.flush(7);
    await waitFor(() => expect(toastFn).toHaveBeenCalledWith("Removed from the paper and the note", expect.anything()));
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
  });
});
