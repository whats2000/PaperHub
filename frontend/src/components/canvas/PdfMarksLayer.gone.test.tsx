/** On a PDF, a mark on a translation whose words are gone is not drawn and
 * has no 文 (board item tr-many v6, replacing `tr-original`); it is put on
 * words of the new translation in the paragraph's translation card. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BLOCKS, pdfMark, resetStores, stubRangeGeometry } from "@/components/canvas/__fixtures__/pdfMarks";
import { PdfMarksPage } from "@/components/canvas/PdfMarksLayer";
import { PdfTranslationLayer, PdfTranslationPage } from "@/components/canvas/PdfTranslationLayer";
import { PdfMarksProvider, usePdfMarks } from "@/components/canvas/usePdfMarks";
import { listPaperBlocks, translateBlocks } from "@/lib/api";
import { useTrWordsStore, wordsGone, wordsState } from "@/lib/marks/trWords";
import { useCanvasStore } from "@/store/canvas";
import { useMarksStore } from "@/store/marks";
import { useTrManyStore } from "@/store/trMany";
import { useTranslationStore } from "@/store/translation";
import type { Mark } from "@/types/notes";
import type { PdfParagraph, TranslateRequest } from "@/types/translation";

vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  listPaperBlocks: vi.fn(),
  translateBlocks: vi.fn(),
}));
const { toastFn } = vi.hoisted(() => ({ toastFn: vi.fn() }));
vi.mock("sonner", () => ({
  toast: Object.assign(toastFn, { error: vi.fn(), message: vi.fn(), success: vi.fn(), dismiss: vi.fn() }),
}));

const LANG = "繁體中文";
const KEY = "p:/page/0/Text/1";
/** Pages are 600 x 800 points, shown at 600 x 800 px. The paragraph is in
 * the left column, the right column and on the next page. */
const PARA: PdfParagraph = {
  key: KEY,
  text: "Robots learn⟦BR⟧ from demos⟦BR⟧ each day.",
  math: [],
  fragments: [
    { page: 0, bbox: [30, 600, 280, 640] },
    { page: 0, bbox: [320, 40, 570, 60] },
    { page: 1, bbox: [30, 40, 280, 60] },
  ],
};

function trMark(id: string, over: Partial<Mark> = {}): Mark {
  return pdfMark({
    id,
    color: "purple",
    status: "translation_changed",
    lang: LANG,
    source_ref: KEY,
    pieces: [
      {
        quote: "從示範學習",
        orig: "Robots learn from demos each day.",
        lang: LANG,
        source_ref: KEY,
        page: 0,
        block_id: "/page/0/Text/1",
        box: [0.05, 0.75, 0.47, 0.8],
      },
    ],
    ...over,
  });
}

const PARAS = [PARA];

function Reader({
  language = LANG,
  enabled = false,
  paragraphs = PARAS,
  known = true,
}: {
  language?: string;
  enabled?: boolean;
  paragraphs?: PdfParagraph[];
  known?: boolean;
}) {
  const readerRef = useRef<HTMLDivElement>(null);
  const { ctx, popover } = usePdfMarks({ paperId: 3, readerRef });
  return (
    <div>
      <div ref={readerRef} data-testid="reader" tabIndex={-1}>
        <PdfMarksProvider value={ctx}>
          <PdfTranslationLayer
            paperId={3}
            language={language}
            fullPaper={false}
            enabled={enabled}
            readerRef={readerRef}
            paragraphs={paragraphs}
            paragraphsKnown={known}
          >
            {[1, 2].map((n) => (
              <div key={n} className="react-pdf__Page" data-page-number={n} data-testid={`page-${n}`}>
                <div className="react-pdf__Page__textContent textLayer">
                  {n === 1 ? (
                    <>
                      <span data-testid="a1">Robots </span>
                      <span data-testid="a2">learn</span>
                      <span data-testid="b1">from demos</span>
                    </>
                  ) : (
                    <span data-testid="c1">each day.</span>
                  )}
                </div>
                <PdfTranslationPage pageNumber={n} renderedWidth={600} originalWidth={600} />
                <PdfMarksPage pageNumber={n} />
              </div>
            ))}
          </PdfTranslationLayer>
        </PdfMarksProvider>
      </div>
      {popover}
    </div>
  );
}

// jsdom has no layout: the spans' boxes by their test id.
const SPANS: Record<string, [number, number, number, number]> = {
  a1: [30, 600, 250, 18],
  a2: [30, 622, 120, 18],
  b1: [320, 40, 250, 18],
  c1: [30, 40, 200, 18],
};
const realRect = Element.prototype.getBoundingClientRect; // eslint-disable-line @typescript-eslint/unbound-method

const drawn = (id = "mt") =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-pdf-marks] [data-mark="${id}"]:not([data-leaving])`));
const marker = (id = "mt") => document.querySelector<HTMLElement>(`[data-tr-marker="${id}"]:not([data-leaving])`);
const ok = (text: string) => (req: TranslateRequest) =>
  Promise.resolve({
    results: req.blocks.map((b) => ({ key: b.key, status: "ok" as const, text, model: "m", stale_terminology: false })),
  });

beforeEach(() => {
  toastFn.mockReset();
  useTrManyStore.setState({ move: null, done: null });
  useTrWordsStore.setState({ seen: {}, looked: {} });
  resetStores([trMark("mt")]);
  vi.mocked(listPaperBlocks).mockResolvedValue(BLOCKS);
  vi.mocked(translateBlocks).mockReset().mockReturnValue(new Promise(() => undefined));
  stubRangeGeometry();
  useCanvasStore.setState({ readerView: null });
  useTranslationStore.setState({ language: "English", recent: [], enabledByPaper: {}, reveal: null, hintSeen: true });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const id = (this as HTMLElement).dataset?.testid ?? "";
    if (SPANS[id]) return new DOMRect(...SPANS[id]);
    if (id.startsWith("page-") || id === "reader") return new DOMRect(0, 0, 600, 800);
    return realRect.call(this);
  };
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = realRect;
  vi.useRealTimers();
});

function passOver() {
  fireEvent.pointerMove(screen.getByTestId("a1"), { clientX: 100, clientY: 610 });
  fireEvent.pointerLeave(screen.getByTestId("page-1"));
}

async function open(props: Parameters<typeof Reader>[0] = {}) {
  const r = render(<Reader {...props} />);
  await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
  return r;
}

describe("a mark whose translated words are gone, on a PDF", () => {
  it("is not drawn and has no 文, whatever translation shows", async () => {
    for (const props of [{}, { enabled: true, language: "日本語" }, { enabled: true }]) {
      const { unmount } = await open(props);
      expect(drawn()).toHaveLength(0);
      expect(marker()).toBeNull();
      unmount();
    }
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([trMark("mt")]);
  });

  it("is a 文 as before when its words are there", async () => {
    act(() => resetStores([trMark("mt", { status: "ok" })] as Mark[]) as unknown as void);
    await open();
    expect(drawn()).toHaveLength(0);
    expect(marker()).not.toBeNull();
  });

  it("goes by the loaded translation, the card closed: back again, a 文 again", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok("機器從示範學習。"));
    const flagged = trMark("mt");
    await open({ enabled: true });
    expect(marker()).toBeNull();
    // Asked for by a passing pointer; it arrives once that has left.
    passOver();
    await waitFor(() => expect(wordsGone(flagged)).toBe(false));
    await waitFor(() => expect(marker()).not.toBeNull());
  });

  it("asked to be shown: put on new words instead (the PDF on screen)", async () => {
    await open();
    act(() => useTranslationStore.getState().requestReveal(3, "mt"));
    await waitFor(() => expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "mt" }));
  });
});

describe("what the PDF reader says about the original paragraph", () => {
  const NO_PARAS: PdfParagraph[] = [];

  it("found; not found; and without geometry, not found either", async () => {
    const here = trMark("mt");
    const lost = trMark("ml");
    lost.pieces = [{ ...lost.pieces[0]!, orig: "Not in this paper." }];
    act(() => resetStores([here, lost]) as unknown as void);
    const first = await open();
    expect([wordsState(here), wordsState(lost)]).toEqual(["gone", "kept"]);
    first.unmount();
    await open({ paragraphs: [{ ...PARA, fragments: [] }] });
    expect(wordsState(here)).toBe("kept");
    expect(drawn()).toHaveLength(0);
  });

  it("nothing while the paragraphs aren't loaded (or failed to); a paper without any, once they are", async () => {
    const m = trMark("mt");
    const { rerender } = await open({ paragraphs: NO_PARAS, known: false });
    expect(useTrWordsStore.getState().looked).toEqual({});
    expect(wordsState(m)).toBe("gone");
    rerender(<Reader paragraphs={NO_PARAS} known />);
    expect(wordsState(m)).toBe("kept");
    rerender(<Reader paragraphs={PARAS} known />);
    expect(wordsState(m)).toBe("gone");
  });
});

describe("putting it on the new translation (tr-many)", () => {
  /** The reader as the app runs it: translation from the store. */
  function Live() {
    const on = useTranslationStore((s) => !!s.enabledByPaper[3]);
    const language = useTranslationStore((s) => s.language);
    return <Reader enabled={on} language={language} />;
  }
  const NEW = "機器人每天從示範中學習。";
  const strip = () => document.querySelector<HTMLElement>(".ph-rt-bar");
  // The card's words have boxes (the handles sit at their ends).
  beforeEach(() => {
    Range.prototype.getClientRects = () => [new DOMRect(30, 40, 200, 16)] as unknown as DOMRectList;
  });

  it("turns translation on as any jump does, pins the paragraph's card with the strip, and 取消 leaves both", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok(NEW));
    useCanvasStore.setState({ readerView: { paperId: 3, kind: "pdf" } as never });
    render(<Live />);
    await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
    act(() => useTrManyStore.getState().requestMove(3, "mt", null));
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: { 3: true }, language: LANG });
    await waitFor(() => expect(strip()).not.toBeNull(), { timeout: 3000 });
    expect(strip()!.querySelector(".ph-rt-cmp p")!.textContent).toContain("從示範學習");
    await waitFor(() => expect(document.querySelectorAll(".ph-rt-hd[data-on]")).toHaveLength(2));
    expect(toastFn.mock.calls[0]![0]).toBe("Translation turned on (繁中) to show this mark");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useTrManyStore.getState().move).toBeNull();
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: { 3: true }, language: LANG });
    await waitFor(() => expect(document.querySelector(".ph-rt-bar")).toBeNull());
    expect(document.querySelector("[data-card-content]")).not.toBeNull();
  });

  it("確認 saves the chosen words of the new translation", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok(NEW));
    const moveMark = vi.fn(() => Promise.resolve("moved" as const));
    useMarksStore.setState({ moveMark });
    useCanvasStore.setState({ readerView: { paperId: 3, kind: "pdf" } as never });
    render(<Live />);
    await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
    act(() => useTrManyStore.getState().requestMove(3, "mt", null));
    await waitFor(() => expect(document.querySelectorAll(".ph-rt-hd[data-on]")).toHaveLength(2), { timeout: 3000 });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
      await Promise.resolve();
    });
    expect(moveMark).toHaveBeenCalledTimes(1);
    const [, now] = moveMark.mock.calls[0]! as unknown as [string, { quote: string }];
    expect(NEW).toContain(now.quote);
    expect(useTrManyStore.getState().move).toBeNull();
    expect(useTrManyStore.getState().done?.markId).toBe("mt");
  });

  it("the translation just changed: nothing saved, the newest text asked for, the yellow line", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok(NEW));
    const moveMark = vi.fn(() => Promise.resolve("stale" as const));
    useMarksStore.setState({ moveMark });
    useCanvasStore.setState({ readerView: { paperId: 3, kind: "pdf" } as never });
    render(<Live />);
    await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
    act(() => useTrManyStore.getState().requestMove(3, "mt", null));
    await waitFor(() => expect(document.querySelectorAll(".ph-rt-hd[data-on]")).toHaveLength(2), { timeout: 3000 });
    const asked = vi.mocked(translateBlocks).mock.calls.length;
    vi.mocked(translateBlocks).mockImplementation(ok("機器人每天都從示範裡學。"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
      await Promise.resolve();
    });
    await waitFor(() => expect(vi.mocked(translateBlocks).mock.calls.length).toBeGreaterThan(asked));
    expect(useTrManyStore.getState().move).not.toBeNull();
    await waitFor(() => expect(document.querySelector(".ph-rt-stw")!.getAttribute("data-state")).toBe("open"));
  });
});
