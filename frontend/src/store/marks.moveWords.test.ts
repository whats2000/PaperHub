/** Moving a mark whose translated words are gone onto words of the new
 * translation (board item tr-many), and back (復原). */
import { waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "@/lib/api";
import { resetMarkHistory, resetMarkOps, undoKey, useMarksStore } from "@/store/marks";
import type { Mark, TrNow } from "@/types/notes";

const { toastFn, toastError } = vi.hoisted(() => ({ toastFn: vi.fn(), toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: toastError, success: vi.fn(), message: vi.fn(), dismiss: vi.fn() }) }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

const MARK: Mark = {
  id: "mk_t",
  paper_content_id: 3,
  block_id: "b_q",
  kind: "text",
  style: "bar",
  color: "green",
  view: "html",
  pieces: [{ quote: "舊的字", lang: "繁體中文", source_ref: "h:4" }],
  lang: "繁體中文",
  source_ref: "h:4",
  section_key: "Intro",
  status: "translation_changed",
  created_at: "2026-11-17T00:00:00Z",
  deleted_at: null,
  note_id: 7,
  note_paper_id: 9,
  part_label: "Intro",
};
const NOW: TrNow = { quote: "新的字", tr_start: 2, tr_end: 5, tr_prefix: "這是", tr_suffix: "。" };

let sent: unknown[];
beforeEach(() => {
  sent = [];
  resetMarkOps();
  useMarksStore.setState({ marksByPaper: { 3: [MARK] } });
});
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
});

describe("moveWords", () => {
  it("sends the words and shows the mark as the server has it, the note's list fields kept", async () => {
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_t/translation-words`, async ({ request }) => {
        const body = (await request.json()) as { now: TrNow | null };
        sent.push(body);
        return HttpResponse.json({
          ...MARK,
          note_id: undefined,
          part_label: undefined,
          status: body.now ? "ok" : "translation_changed",
          pieces: [{ ...MARK.pieces[0], ...(body.now ? { tr_now: { ...body.now, hash: "h" } } : {}) }],
        });
      }),
      http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 })),
    );
    const out = await useMarksStore.getState().moveWords("mk_t", NOW);
    expect(sent).toEqual([{ now: NOW }]);
    expect(out?.status).toBe("ok");
    const m = useMarksStore.getState().marksByPaper[3]![0]!;
    expect(m.pieces[0]!.tr_now?.quote).toBe("新的字");
    expect(m.note_id).toBe(7);
    expect(m.part_label).toBe("Intro");
    await useMarksStore.getState().moveWords("mk_t", null);
    expect(sent[1]).toEqual({ now: null });
    expect(useMarksStore.getState().marksByPaper[3]![0]!.status).toBe("translation_changed");
  });

  it("復原 says it is an undo: the server then never refuses words gone since", async () => {
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_t/translation-words`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ ...MARK, status: "translation_changed" });
      }),
      http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 })),
    );
    const out = await useMarksStore.getState().moveWords("mk_t", NOW, { undo: true });
    expect(sent).toEqual([{ now: NOW, undo: true }]);
    expect(out?.status).toBe("translation_changed");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says so when it can't, and changes nothing", async () => {
    server.use(http.put(`${API_BASE_URL}/marks/mk_t/translation-words`, () => HttpResponse.json({ detail: "x" }, { status: 422 })));
    expect(await useMarksStore.getState().moveWords("mk_t", NOW)).toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(useMarksStore.getState().marksByPaper[3]![0]).toEqual(MARK);
  });
});

describe("moveMark (確認 in the reader)", () => {
  const answer = (status = 200) =>
    http.put(`${API_BASE_URL}/marks/mk_t/translation-words`, async ({ request }) => {
      const body = (await request.json()) as { now: TrNow | null; undo?: boolean };
      sent.push(body);
      if (status !== 200) return HttpResponse.json({ detail: "x" }, { status });
      return HttpResponse.json({
        ...MARK,
        status: body.now && !gone ? "ok" : "translation_changed",
        pieces: [{ ...MARK.pieces[0], ...(body.now && !gone ? { tr_now: { ...body.now, hash: "h" } } : {}) }],
      });
    });
  const notes = http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 }));
  let gone = false;
  beforeEach(() => {
    gone = false;
    resetMarkHistory();
  });
  const ctrlZ = () => undoKey(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true }));
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("saves the words and says so with 復原", async () => {
    server.use(answer(), notes);
    expect(await useMarksStore.getState().moveMark("mk_t", NOW)).toBe("moved");
    expect(sent).toEqual([{ now: NOW }]);
    const [message, opts] = toastFn.mock.calls[0]! as [string, { action: { label: string } }];
    expect([message, opts.action.label]).toEqual(["Marked on the new translation", "Undo"]);
  });

  it("the translation just changed (422): nothing saved, no error", async () => {
    server.use(answer(422), notes);
    expect(await useMarksStore.getState().moveMark("mk_t", NOW)).toBe("stale");
    expect(toastError).not.toHaveBeenCalled();
    expect(toastFn).not.toHaveBeenCalled();
    expect(useMarksStore.getState().marksByPaper[3]![0]).toEqual(MARK);
  });

  it("復原 in the notice puts it back where it was", async () => {
    server.use(answer(), notes);
    await useMarksStore.getState().moveMark("mk_t", NOW);
    const opts = toastFn.mock.calls[0]![1] as { action: { onClick: () => void } };
    opts.action.onClick();
    await settle();
    expect(sent[1]).toEqual({ now: null, undo: true });
    expect(useMarksStore.getState().marksByPaper[3]![0]!.status).toBe("translation_changed");
  });

  it("Ctrl+Z undoes it too, and the notice goes", async () => {
    server.use(answer(), notes);
    await useMarksStore.getState().moveMark("mk_t", NOW);
    ctrlZ();
    await settle();
    expect(sent[1]).toEqual({ now: null, undo: true });
    expect((toastFn as unknown as { dismiss: ReturnType<typeof vi.fn> }).dismiss).toHaveBeenCalledWith("tr-many-moved");
  });

  it("undoing a second move after a re-translation says the earlier words are gone", async () => {
    const moved: Mark = { ...MARK, status: "ok", pieces: [{ ...MARK.pieces[0]!, tr_now: { ...NOW, hash: "h" } }] };
    useMarksStore.setState({ marksByPaper: { 3: [moved] } });
    server.use(answer(), notes);
    await useMarksStore.getState().moveMark("mk_t", { ...NOW, quote: "別的字" });
    gone = true;
    ctrlZ();
    await settle();
    expect(sent[1]).toEqual({ now: { ...NOW }, undo: true });
    expect(toastFn).toHaveBeenCalledWith("Undone, but the words it was on last time are no longer in the new translation", expect.anything());
  });
});

describe("moveMark for a quote block whose mark was deleted (lost reference)", () => {
  const lost: Mark = { ...MARK, id: "mk_gone", block_id: "b_live", deleted_at: "lost" };
  it("brings it back on that block and the new words in one step; 復原 deletes it again where it was", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_gone/translation-words`, async ({ request }) => {
        const body = (await request.json()) as { now: TrNow | null; revive_on?: string; delete_onto?: string };
        bodies.push(body);
        if (body.revive_on) {
          return HttpResponse.json({ ...lost, deleted_at: null, status: "ok", revived_from: "b_old",
            pieces: [{ ...lost.pieces[0], tr_now: { ...body.now, hash: "h" } }],
            prior: { pieces: lost.pieces, status: lost.status, deleted_at: "2026-12-01T07:54:52.526042" } });
        }
        return HttpResponse.json({ ...lost, deleted_at: "2026-12-03", block_id: "b_old" });
      }),
      http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 })),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    resetMarkHistory();
    expect(await useMarksStore.getState().moveMark("mk_gone", NOW, { lost })).toBe("moved");
    expect(bodies[0]).toEqual({ now: NOW, revive_on: "b_live" });
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => [m.id, m.deleted_at])).toEqual([["mk_gone", null]]);
    const opts = toastFn.mock.calls.at(-1)![1] as { action: { onClick: () => void } };
    opts.action.onClick();
    await new Promise((r) => setTimeout(r, 30));
    // Deleted again at the time it had (a paste after a cut matches by it).
    expect(bodies[1]).toEqual({ now: null, undo: true, delete_onto: "b_old", deleted_at: "2026-12-01T07:54:52.526042" });
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
  });
});

describe("moveMark for a deleted mark whose translation did not change", () => {
  it("says the words were put back from a lost reference, and the notice says it is on the paper again", async () => {
    const lost: Mark = { ...MARK, id: "mk_ok", status: "ok", block_id: "b_live", deleted_at: "lost" };
    const bodies: unknown[] = [];
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_ok/translation-words`, async ({ request }) => {
        const body = (await request.json()) as { now: TrNow };
        bodies.push(body);
        return HttpResponse.json({ ...lost, deleted_at: null, revived_from: "b_old", pieces: [{ ...lost.pieces[0], tr_now: { ...body.now, hash: "h" } }] });
      }),
      http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 })),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    resetMarkHistory();
    expect(await useMarksStore.getState().moveMark("mk_ok", NOW, { lost })).toBe("moved");
    expect(bodies[0]).toEqual({ now: { ...NOW, via: "lost" }, revive_on: "b_live" });
    expect(toastFn.mock.calls.at(-1)![0]).toBe("Marked on the paper again");
  });
});

describe("putBackWords (a mark on the paper's own words, its reference lost)", () => {
  it("restores the same mark on the confirmed words and its block; 復原 puts its old words back and deletes it again", async () => {
    const old = [{ quote: "agent pose", chunk_start: 1, chunk_end: 1 }];
    const lost: Mark = { ...MARK, id: "mk_p", lang: null, source_ref: null, pieces: old, status: "ok", block_id: "b_live", deleted_at: "lost", note_id: 7 };
    const bodies: unknown[] = [];
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_p/words`, async ({ request }) => {
        const body = (await request.json()) as { pieces: unknown[]; revive_on?: string; delete_onto?: string };
        bodies.push(body);
        return body.revive_on
          ? HttpResponse.json({ ...lost, deleted_at: null, revived_from: "b_old", pieces: body.pieces,
              prior: { pieces: old, status: "lost", deleted_at: "2026-12-01T07:54:52.526042" } })
          : HttpResponse.json({ ...lost, deleted_at: "x", block_id: "b_old", pieces: body.pieces });
      }),
      http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 })),
    );
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    resetMarkHistory();
    const now = [{ quote: "the agent's pose", chunk_start: 2, chunk_end: 2 }];
    expect(await useMarksStore.getState().putBackWords("mk_p", now, { marked: "agent pose", lost })).toBe("moved");
    expect(bodies[0]).toEqual({ pieces: now, marked: "agent pose", revive_on: "b_live" });
    expect(useMarksStore.getState().marksByPaper[3]!.map((m) => [m.id, m.deleted_at])).toEqual([["mk_p", null]]);
    expect(toastFn.mock.calls.at(-1)![0]).toBe("Marked on the paper again");
    const opts = toastFn.mock.calls.at(-1)![1] as { action: { onClick: () => void } };
    opts.action.onClick();
    await new Promise((r) => setTimeout(r, 30));
    expect(bodies[1]).toEqual({ pieces: old, delete_onto: "b_old", deleted_at: "2026-12-01T07:54:52.526042" });
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([]);
  });
});

describe("a move the server refuses as stale (409)", () => {
  it("is quiet: the paper's marks are fetched again, no error, and it says `gone`", async () => {
    let refetched = 0;
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_t/translation-words`, () => HttpResponse.json({ detail: "x" }, { status: 409 })),
      http.get(`${API_BASE_URL}/marks`, () => {
        refetched += 1;
        return HttpResponse.json([]);
      }),
    );
    useMarksStore.setState({ marksByPaper: { 3: [MARK] } });
    expect(await useMarksStore.getState().moveMark("mk_t", NOW)).toBe("gone");
    await waitFor(() => expect(refetched).toBe(1));
    expect(toastError).not.toHaveBeenCalled();
  });

  it("undo puts back what the server said it was just before, not the client's copy", async () => {
    const bodies: { now: TrNow | null }[] = [];
    const serverBefore = { quote: "其他新詞", tr_start: 2, tr_end: 6, tr_prefix: "", tr_suffix: "", hash: "h0" };
    server.use(
      http.put(`${API_BASE_URL}/marks/mk_t/translation-words`, async ({ request }) => {
        const body = (await request.json()) as { now: TrNow | null };
        bodies.push(body);
        return HttpResponse.json({ ...MARK, status: "ok", prior: { pieces: [{ quote: "a", tr_now: serverBefore }], status: "ok" } });
      }),
      http.get(`${API_BASE_URL}/notes/:id`, () => HttpResponse.json({}, { status: 404 })),
    );
    useMarksStore.setState({ marksByPaper: { 3: [MARK] } });
    resetMarkHistory();
    await useMarksStore.getState().moveMark("mk_t", NOW);
    const opts = toastFn.mock.calls.at(-1)![1] as { action: { onClick: () => void } };
    opts.action.onClick();
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]!.now).toEqual({ quote: "其他新詞", tr_start: 2, tr_end: 6, tr_prefix: "", tr_suffix: "" });
  });
});
