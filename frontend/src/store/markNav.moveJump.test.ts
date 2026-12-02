/** Putting a changed translation mark on new words starts with the same jump
 * as showing any translation mark (board item tr-many): translation turned
 * on in the mark's language, said with a way back, and left on. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openMarkInReader } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useTrManyStore } from "@/store/trMany";
import { useTranslationStore } from "@/store/translation";
import type { Mark } from "@/types/notes";

const { toastFn } = vi.hoisted(() => ({ toastFn: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: vi.fn(), message: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

const mark = (id: string, status: Mark["status"]): Mark => ({
  id,
  paper_content_id: 3,
  block_id: `b_${id}`,
  kind: "text",
  style: "bar",
  color: "green",
  view: "html",
  pieces: [{ quote: "舊的字", lang: "繁體中文", source_ref: "h:5" }],
  lang: "繁體中文",
  source_ref: "h:5",
  section_key: null,
  status,
  created_at: "",
  deleted_at: null,
});

const translation = () => {
  const { language, enabledByPaper, recent } = useTranslationStore.getState();
  return { language, enabledByPaper, recent };
};

beforeEach(() => {
  toastFn.mockReset();
  useMarksStore.setState({ marksByPaper: { 3: [mark("ok1", "ok"), mark("gone1", "translation_changed")] } });
  useTrManyStore.setState({ move: null, done: null });
});
afterEach(() => useTranslationStore.setState({ reveal: null }));

describe("the jump to put a changed mark on new words", () => {
  it("leaves translation as a jump to any translation mark does, with the same notice and way back", async () => {
    const results = [];
    for (const [id, move] of [
      ["ok1", undefined],
      ["gone1", null],
    ] as const) {
      useTranslationStore.setState({ language: "English", recent: [], enabledByPaper: {}, reveal: null });
      toastFn.mockReset();
      await openMarkInReader(id, { paperId: 3, ...(move !== undefined ? { move } : {}) });
      const [message, opts] = toastFn.mock.calls[0] as [string, { action: { label: string } }];
      results.push({ ...translation(), message, way: opts.action.label });
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[0]).toMatchObject({ language: "繁體中文", enabledByPaper: { 3: true }, way: "Turn off" });
    // The confirm view opens on top of it.
    expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "gone1" });
  });

  it("asks no reader to show it (nothing is drawn): the confirm view is the jump's end", async () => {
    useTranslationStore.setState({ language: "English", enabledByPaper: {}, reveal: null });
    await openMarkInReader("gone1", { paperId: 3, move: null });
    expect(useTranslationStore.getState().reveal).toBeNull();
  });
});

describe("a quote block whose mark is gone from the client (deleted: lost reference)", () => {
  it("a translation mark: translation on the same way, and its words are put back from the block's copy", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    useTranslationStore.setState({ language: "English", recent: [], enabledByPaper: {}, reveal: null });
    const lost = { ...mark("gone1", "translation_changed"), block_id: "b_live", deleted_at: "lost" };
    expect(await openMarkInReader("gone1", { paperId: 3, move: null, lost })).toBe(true);
    expect(translation()).toMatchObject({ language: "繁體中文", enabledByPaper: { 3: true } });
    expect(toastFn.mock.calls[0]![0]).toBe("Translation turned on (繁中) to show this mark");
    expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "gone1", lost });
  });

  it("a mark on the paper's own words: put back the same way, translation left as it is", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    useTranslationStore.setState({ language: "English", recent: [], enabledByPaper: {}, reveal: null });
    const lost = { ...mark("gone2", "ok"), lang: null, source_ref: null, pieces: [{ quote: "agent pose", chunk_start: 42 }], deleted_at: "lost" } as Mark;
    expect(await openMarkInReader("gone2", { paperId: 3, move: null, lost })).toBe(true);
    expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "gone2", lost });
    expect(translation()).toMatchObject({ enabledByPaper: {} });
  });
});

describe("the jump remembers the paper it left", () => {
  it("another paper in the reader: kept for 取消; the same paper: none", async () => {
    const { useCanvasStore } = await import("@/store/canvas");
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    const lost = { ...mark("gone3", "ok"), lang: null, source_ref: null, deleted_at: "lost" } as Mark;
    useCanvasStore.setState({ activePaperId: 98, readerView: { paperId: 98, kind: "pdf" } } as never);
    await openMarkInReader("gone3", { paperId: 3, move: null, lost });
    expect(useTrManyStore.getState().move!.back).toEqual({ paperId: 98, view: "pdf" });
    useCanvasStore.setState({ activePaperId: 3 } as never);
    await openMarkInReader("gone3", { paperId: 3, move: null, lost });
    expect(useTrManyStore.getState().move!.back).toBeNull();
  });
});
