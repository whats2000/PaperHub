/** Moving a mark whose translated words are gone onto words of the new
 * translation (board item tr-many), and back (復原). */
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "@/lib/api";
import { resetMarkOps, useMarksStore } from "@/store/marks";
import type { Mark, TrNow } from "@/types/notes";

const { toastFn, toastError } = vi.hoisted(() => ({ toastFn: vi.fn(), toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: toastError, success: vi.fn(), message: vi.fn() }) }));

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
