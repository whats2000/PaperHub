/** The note card's own jump to a reference on ANOTHER paper: the reader
 * shows that paper and the card stays open, re-pointed at that mark (as a
 * jump on the same paper does). A tab switch or closing the reader by the
 * user still closes it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCanvasStore } from "@/store/canvas";
import { jumpToMark, useMarkNavStore, type NoteCardTarget } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useTranslationStore } from "@/store/translation";
import type { Mark } from "@/types/notes";

const { toastFn } = vi.hoisted(() => ({ toastFn: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: vi.fn(), message: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

const mark = (id: string, paper: number): Mark => ({
  id,
  paper_content_id: paper,
  block_id: `b_${id}`,
  kind: "text",
  style: "highlight",
  color: "green",
  view: "pdf",
  pieces: [{ quote: "words", page: 0 }],
  lang: null,
  source_ref: null,
  section_key: null,
  status: "ok",
  created_at: "",
  deleted_at: null,
});

let seen: (NoteCardTarget | null)[] = [];
let off: () => void = () => undefined;
// The canvas shows the paper asked for (CitationCanvas does this).
let shows: () => void = () => undefined;
beforeEach(() => {
  shows = useCanvasStore.subscribe((s) => {
    if (s.requestedPaperId !== null && s.activePaperId !== s.requestedPaperId) s.setActivePaperId(s.requestedPaperId);
  });
  useMarksStore.setState({ marksByPaper: { 3: [mark("mk_here", 3)], 5: [mark("mk_there", 5)] } });
  useCanvasStore.getState().openPaper(3);
  useTranslationStore.setState({ reveal: null });
  useMarkNavStore.getState().openCard(3, "mk_here");
  seen = [];
  off = useMarkNavStore.subscribe((s) => seen.push(s.card));
});
afterEach(() => {
  off();
  shows();
  useMarkNavStore.getState().closeCard();
  useTranslationStore.setState({ reveal: null });
});

const revealDone = () => {
  const r = useTranslationStore.getState().reveal!;
  useTranslationStore.getState().revealed(r.n);
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the card's jump to a reference on another paper", () => {
  it("shows that paper and keeps the card open, then points it at that mark", async () => {
    jumpToMark(5, "mk_there");
    await settle();
    expect(useCanvasStore.getState().activePaperId).toBe(5);
    expect(useTranslationStore.getState().reveal?.markId).toBe("mk_there");
    revealDone();
    expect(useMarkNavStore.getState().card).toMatchObject({ paperId: 5, markId: "mk_there" });
    // Never closed on the way.
    expect(seen.every((c) => c !== null)).toBe(true);
  });

  it("finds the mark's own paper even when given the card's", async () => {
    jumpToMark(3, "mk_there");
    await settle();
    expect(useCanvasStore.getState().activePaperId).toBe(5);
    revealDone();
    expect(useMarkNavStore.getState().card).toMatchObject({ paperId: 5, markId: "mk_there" });
    expect(seen.every((c) => c !== null)).toBe(true);
  });

  it("and back again the same way", async () => {
    jumpToMark(5, "mk_there");
    await settle();
    revealDone();
    jumpToMark(3, "mk_here");
    await settle();
    expect(useCanvasStore.getState().activePaperId).toBe(3);
    revealDone();
    expect(useMarkNavStore.getState().card).toMatchObject({ paperId: 3, markId: "mk_here" });
    expect(seen.every((c) => c !== null)).toBe(true);
  });

  it("a paper tab switched to by the user meanwhile still closes it", async () => {
    jumpToMark(5, "mk_there");
    await settle();
    useCanvasStore.getState().openPaper(9);
    expect(useMarkNavStore.getState().card).toBeNull();
    // ... and the reveal ending later does not bring it back.
    revealDone();
    expect(useMarkNavStore.getState().card).toBeNull();
  });
});

describe("without a jump from the card", () => {
  it("a paper tab switch closes the card, as before", () => {
    useCanvasStore.getState().openPaper(5);
    expect(useMarkNavStore.getState().card).toBeNull();
  });
});
