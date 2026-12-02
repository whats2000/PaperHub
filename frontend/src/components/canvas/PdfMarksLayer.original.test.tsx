/** On a PDF, a mark on a translation whose words are gone is drawn on each
 * block of the original paragraph (board item `tr-original`). */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BLOCKS, pdfMark, resetStores, stubRangeGeometry } from "@/components/canvas/__fixtures__/pdfMarks";
import { PdfMarksPage } from "@/components/canvas/PdfMarksLayer";
import { PdfTranslationLayer, PdfTranslationPage } from "@/components/canvas/PdfTranslationLayer";
import { PdfMarksProvider, usePdfMarks } from "@/components/canvas/usePdfMarks";
import { listPaperBlocks, translateBlocks } from "@/lib/api";
import { sawWords, useTrWordsStore, wordsGone, wordsState } from "@/lib/marks/trWords";
import { useCanvasStore } from "@/store/canvas";
import { markAnchor, useMarkNavStore } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useTrManyStore } from "@/store/trMany";
import { REVEAL_EVERY_MS, REVEAL_SETTLE_MS, REVEAL_WAIT_MS, useTranslationStore } from "@/store/translation";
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
const ON_ORIGINAL = "The translation has changed. Shown on the whole original paragraph for now.";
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
  const { ctx, popover } = usePdfMarks({ paperId: 3, readerRef, paragraphs });
  const size = { width: 600, height: 800 };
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
                <PdfMarksPage pageNumber={n} pageSize={size} />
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
const px = (el: HTMLElement) =>
  [el.style.left, el.style.top, el.style.width, el.style.height].map((v, i) =>
    Math.round((Number.parseFloat(v) / 100) * (i % 2 ? 800 : 600)),
  );
const ok = (text: string) => (req: TranslateRequest) =>
  Promise.resolve({
    results: req.blocks.map((b) => ({ key: b.key, status: "ok" as const, text, model: "m", stale_terminology: false })),
  });

beforeEach(() => {
  toastFn.mockReset();
  useTrManyStore.setState({ list: null, hovered: null, flashed: null, move: null });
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
  it("covers the lines of every block of its paragraph, across columns and pages, whatever translation shows", async () => {
    for (const props of [{}, { enabled: true, language: "日本語" }, { enabled: true }]) {
      const { unmount } = await open(props);
      expect(drawn().map(px)).toEqual([
        [30, 600, 250, 18],
        [30, 622, 120, 18],
        [320, 40, 250, 18],
        [30, 40, 200, 18],
      ]);
      expect(drawn().every((el) => el.dataset.style === "highlight" && el.dataset.place === "original")).toBe(true);
      expect(marker()!.title).toBe(ON_ORIGINAL);
      expect(marker()!.className).toContain("border-dashed");
      unmount();
    }
    // A paragraph's own words were marked: nothing of them is stored or sent.
    expect(useMarksStore.getState().marksByPaper[3]).toEqual([trMark("mt")]);
  });

  it("is only a 文 when its words are there, or its paragraph isn't in the paper", async () => {
    act(() => resetStores([trMark("mt", { status: "ok" })] as Mark[]) as unknown as void);
    const first = await open();
    expect(drawn()).toHaveLength(0);
    expect(marker()!.className).not.toContain("border-dashed");
    first.unmount();
    const lost = trMark("mt");
    lost.pieces = [{ ...lost.pieces[0]!, orig: "Not in this paper." }];
    act(() => resetStores([lost]) as unknown as void);
    await open();
    expect(drawn()).toHaveLength(0);
    expect(marker()!.className).not.toContain("border-dashed");
  });

  it("is where the note card points: its lines, not the 文", async () => {
    await open();
    const [line] = drawn();
    line!.getBoundingClientRect = () => new DOMRect(30, 600, 250, 18);
    marker()!.getBoundingClientRect = () => new DOMRect(280, 600, 18, 18);
    expect(markAnchor(3, "mt")!.rects.filter((r) => r.width > 0).map((r) => r.width)).toEqual([250]);
  });

  it("goes by the loaded translation, the card closed: gone, and back again", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok("機器從示範學習。"));
    const flagged = trMark("mt");
    await open({ enabled: true });
    // Asked for by a passing pointer; it arrives once that has left.
    passOver();
    await waitFor(() => expect(wordsGone(flagged)).toBe(false));
    await waitFor(() => expect(drawn()).toHaveLength(0));
    await waitFor(() => expect(marker()!.className).not.toContain("border-dashed"));
  });

  it("never takes another language's text for the mark's", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok("別の訳文。"));
    act(() => resetStores([trMark("mt", { status: "ok" })]) as unknown as void);
    const { rerender } = await open({ enabled: true, language: "日本語" });
    passOver();
    await waitFor(() => expect(translateBlocks).toHaveBeenCalled());
    await act(() => new Promise<void>((res) => setTimeout(res, 20)));
    vi.mocked(translateBlocks).mockReturnValue(new Promise(() => undefined));
    rerender(<Reader enabled language={LANG} />);
    await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
    expect(useTrWordsStore.getState().seen).toEqual({});
    expect(drawn()).toHaveLength(0);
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
    expect([wordsState(here), wordsState(lost)]).toEqual(["original", "kept"]);
    first.unmount();
    await open({ paragraphs: [{ ...PARA, fragments: [] }] });
    expect(wordsState(here)).toBe("kept");
    expect(drawn()).toHaveLength(0);
  });

  it("nothing while the paragraphs aren't loaded (or failed to); a paper without any, once they are", async () => {
    const m = trMark("mt");
    const { rerender } = await open({ paragraphs: NO_PARAS, known: false });
    expect(useTrWordsStore.getState().looked).toEqual({});
    expect(wordsState(m)).toBe("original");
    rerender(<Reader paragraphs={NO_PARAS} known />);
    expect(wordsState(m)).toBe("kept");
    rerender(<Reader paragraphs={PARAS} known />);
    expect(wordsState(m)).toBe("original");
  });

  it("opening it waits for them, and says nothing it doesn't know", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = await open({ paragraphs: NO_PARAS, known: false });
    act(() => void useTranslationStore.getState().showMark("mt"));
    act(() => void vi.advanceTimersByTime(2 * REVEAL_SETTLE_MS));
    expect(toastFn).not.toHaveBeenCalled();
    rerender(<Reader paragraphs={PARAS} known />);
    await waitFor(() => expect(toastFn.mock.calls).toEqual([[ON_ORIGINAL, { id: "tr-unshown" }]]));
    expect(drawn()).toHaveLength(4);
  });
});

describe("clicks on it", () => {
  const at = (x: number, y: number) => {
    fireEvent.pointerDown(screen.getByTestId("a1"), { clientX: x, clientY: y });
    fireEvent.click(screen.getByTestId("a1"), { clientX: x, clientY: y });
  };
  const opened = () => {
    const id = useMarkNavStore.getState().card?.markId ?? null;
    act(() => useMarkNavStore.getState().closeCard());
    return id;
  };

  it("open its note, from its lines or the 文, and leave translation as it is", async () => {
    await open();
    at(100, 610);
    expect(opened()).toBe("mt");
    act(() => marker()!.click());
    expect(opened()).toBe("mt");
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: {}, language: "English", reveal: null });
  });

  it("erase nothing with the highlighter on: they open its note", async () => {
    const erase = vi.fn();
    useMarksStore.setState({ penOn: true, erase });
    await open();
    fireEvent.pointerMove(screen.getByTestId("a1"), { clientX: 100, clientY: 610 });
    expect(drawn().some((el) => el.dataset.erase)).toBe(false);
    at(100, 610);
    expect(erase).not.toHaveBeenCalled();
    expect(opened()).toBe("mt");
  });

  it("go to a mark on the page's own words first", async () => {
    const own = pdfMark({ id: "own", pieces: [{ quote: "Robots", page: 0, rects: [[0.05, 0.75, 0.2, 0.7725]] }] });
    act(() => resetStores([own, trMark("mt")]) as unknown as void);
    await open();
    at(60, 610);
    expect(opened()).toBe("own");
    at(250, 610);
    expect(opened()).toBe("mt");
  });

  it("find each of several marks on the paragraph where it shows", async () => {
    act(
      () =>
        resetStores([
          trMark("h1"),
          trMark("h2", { color: "green" }),
          trMark("b1", { style: "bar" }),
          trMark("b2", { style: "bar", color: "green" }),
          trMark("u1", { style: "underline" }),
          trMark("u2", { style: "wavy" }),
        ]) as unknown as void,
    );
    await open();
    const box = (id: string) => {
      const b = drawn(id)[0]!;
      const n = (v: string, of: number) => (Number.parseFloat(v) / 100) * of;
      return { x: n(b.style.left, 600), y: n(b.style.top, 800), w: n(b.style.width, 600), h: n(b.style.height, 800) };
    };
    // Each is drawn; one dashed 文 counts them, and a click on any of them
    // (or on 文) opens their list instead of one of them (tr-many).
    const ids = ["h1", "h2", "b1", "b2", "u1", "u2"];
    for (const id of ids) expect(drawn(id).length).toBeGreaterThan(0);
    const wen = document.querySelectorAll<HTMLElement>("[data-tr-marker]:not([data-leaving])");
    expect(wen).toHaveLength(1);
    expect(wen[0]!.textContent).toBe("文6");
    expect(wen[0]!.className).toContain("border-dashed");
    const b = box("b1");
    at(b.x + b.w / 2, b.y + b.h / 2);
    expect(opened()).toBeNull();
    expect(useTrManyStore.getState().list?.ids).toEqual(ids);
    expect(screen.getAllByRole("option")).toHaveLength(6);
    // A row brings its mark forward; the others fade back.
    fireEvent.mouseEnter(screen.getAllByRole("option")[2]!);
    expect(drawn("h1").every((el) => el.dataset.back === "")).toBe(true);
    expect(drawn("b1").some((el) => el.dataset.back === "")).toBe(false);
    // A row opens its note.
    fireEvent.click(screen.getAllByRole("option")[2]!);
    expect(useTrManyStore.getState().list).toBeNull();
    expect(opened()).toBe("b1");
    // 文 opens it again; pressed again, it closes.
    act(() => wen[0]!.click());
    expect(useTrManyStore.getState().list?.ids).toEqual(ids);
    act(() => wen[0]!.click());
    expect(useTrManyStore.getState().list).toBeNull();
  });
});

describe("several on small text", () => {
  it("leave each its own part of a 12 px line", async () => {
    const [x, y, w] = SPANS.a1!;
    SPANS.a1 = [x, y, w, 12];
    try {
      act(
        () =>
          resetStores([trMark("h1"), trMark("h2", { color: "green" }), trMark("u1", { style: "underline" })]) as unknown as void,
      );
      await open();
      for (const [id, at] of [
        ["h1", 3],
        ["h2", 9],
        ["u1", 11],
      ] as const) {
        // Found where it shows (a click on any opens the paragraph's list).
        fireEvent.pointerMove(screen.getByTestId("a1"), { clientX: 100, clientY: y + at });
        // The one under the pointer is ringed.
        expect(["h1", "h2", "u1"].filter((m) => drawn(m).some((el) => el.style.boxShadow !== ""))).toEqual([id]);
      }
    } finally {
      SPANS.a1 = [x, y, w, 18];
    }
  });
});

describe("opening it", () => {
  const show = () =>
    act(() => {
      useTranslationStore.getState().showMark("mt");
    });

  it("flashes the original and says one thing, translation left off", async () => {
    await open();
    show();
    await waitFor(() => expect(toastFn.mock.calls).toEqual([[ON_ORIGINAL, { id: "tr-unshown" }]]));
    expect(drawn().every((el) => el.style.boxShadow !== "")).toBe(true);
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: {}, language: "English", reveal: null });
  });

  it("flashes the 文 and says only that it changed, when its paragraph isn't in the paper", async () => {
    const lost = trMark("mt");
    lost.pieces = [{ ...lost.pieces[0]!, orig: "Not in this paper." }];
    act(() => resetStores([lost]) as unknown as void);
    await open();
    show();
    await waitFor(() =>
      expect(toastFn.mock.calls).toEqual([["The translation changed since you marked it", { id: "tr-unshown" }]]),
    );
    expect(marker()!.style.boxShadow).not.toBe("");
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: {}, reveal: null });
  });

  it("flashes only the 文 when its paragraph has no translation: that is no change", async () => {
    act(() => resetStores([trMark("mt", { status: "ok" })]) as unknown as void);
    vi.mocked(translateBlocks).mockImplementation((req) =>
      Promise.resolve({
        results: req.blocks.map((b) => ({ key: b.key, status: "unavailable" as const, text: null, model: null, stale_terminology: false })),
      }),
    );
    useTranslationStore.setState({ enabledByPaper: { 3: true }, language: LANG });
    await open({ enabled: true });
    show();
    const why = "This paragraph's translation isn't available, so the mark can't be shown in it";
    await waitFor(() => expect(toastFn).toHaveBeenCalledWith(why, { id: "tr-unshown" }));
    expect(marker()!.style.boxShadow).not.toBe("");
    expect(drawn()).toHaveLength(0);
  });

  it("flashes only the 文 when its translation takes too long", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => resetStores([trMark("mt", { status: "ok" })]) as unknown as void);
    useTranslationStore.setState({ enabledByPaper: { 3: true }, language: LANG });
    await open({ enabled: true });
    show();
    act(() => void vi.advanceTimersByTime(REVEAL_WAIT_MS + 2 * REVEAL_EVERY_MS));
    expect(toastFn).toHaveBeenCalledWith("The translation didn't arrive in time to show this mark", { id: "tr-unshown" });
    expect(marker()!.style.boxShadow).not.toBe("");
    expect(drawn()).toHaveLength(0);
  });

  it("waits a moment for a translation on its way", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useTranslationStore.setState({ enabledByPaper: { 3: true }, language: LANG });
    await open({ enabled: true });
    show();
    act(() => void vi.advanceTimersByTime(REVEAL_SETTLE_MS - 2 * REVEAL_EVERY_MS));
    expect(toastFn).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(4 * REVEAL_EVERY_MS));
    expect(toastFn.mock.calls).toEqual([[ON_ORIGINAL, { id: "tr-unshown" }]]);
  });

  it("a change found once its card opened closes the card, flashes the original, and is one message", async () => {
    act(() => resetStores([trMark("mt", { status: "ok" })]) as unknown as void);
    vi.mocked(translateBlocks).mockImplementation(ok("全新的翻譯。"));
    const { rerender } = await open();
    show();
    rerender(<Reader enabled language={LANG} />);
    await waitFor(() => expect(toastFn).toHaveBeenCalledWith(ON_ORIGINAL, expect.anything()));
    const last = toastFn.mock.calls.at(-1)![1] as { id: string; description: string };
    expect([last.id, last.description]).toEqual(["tr-show-mark", "Translation turned on (繁中) to show this mark"]);
    await waitFor(() => expect(drawn().some((el) => el.style.boxShadow !== "")).toBe(true));
    expect(document.querySelector('[role="dialog"][aria-label="Translation"][data-state="open"]')).toBeNull();
  });

  it("redraws when its words are judged elsewhere", async () => {
    await open();
    expect(drawn()).toHaveLength(4);
    act(() => sawWords(trMark("mt"), true));
    await waitFor(() => expect(drawn()).toHaveLength(0));
    // It fades out where it was; none of it jumps elsewhere.
    expect(document.querySelectorAll('[data-mark="mt"][data-leaving]')).toHaveLength(4);
  });
});

describe("moving it onto the new translation (tr-many)", () => {
  /** The reader as the app runs it: translation from the store. */
  function Live() {
    const on = useTranslationStore((s) => !!s.enabledByPaper[3]);
    const language = useTranslationStore((s) => s.language);
    return <Reader enabled={on} language={language} />;
  }
  const NEW = "機器人每天從示範中學習。";

  it("pins the paragraph's translation card in the mark's language, picks words there, and 取消 puts translation back", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok(NEW));
    useCanvasStore.setState({ readerView: { paperId: 3, kind: "pdf" } as never });
    render(<Live />);
    await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
    act(() => useTrManyStore.getState().requestMove(3, "mt", null));
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: { 3: true }, language: LANG });
    const bar = await screen.findByTestId("card-move-bar", {}, { timeout: 3000 });
    expect(bar.textContent).toContain("從示範學習");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useTrManyStore.getState().move).toBeNull();
    expect(useTranslationStore.getState()).toMatchObject({ enabledByPaper: { 3: false }, language: "English" });
  });

  it("標在這裡 saves the chosen words of the new translation", async () => {
    vi.mocked(translateBlocks).mockImplementation(ok(NEW));
    const moveWords = vi.fn(() => Promise.resolve(trMark("mt", { status: "ok" })));
    useMarksStore.setState({ moveWords });
    useCanvasStore.setState({ readerView: { paperId: 3, kind: "pdf" } as never });
    render(<Live />);
    await act(() => new Promise<void>((res) => requestAnimationFrame(() => res())));
    act(() => useTrManyStore.getState().requestMove(3, "mt", null));
    await screen.findByTestId("card-move-bar", {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark here" }));
      await Promise.resolve();
    });
    expect(moveWords).toHaveBeenCalledTimes(1);
    const [, now] = moveWords.mock.calls[0]! as unknown as [string, { quote: string }];
    expect(NEW).toContain(now.quote);
    expect(useTrManyStore.getState().move).toBeNull();
    expect(toastFn.mock.calls.at(-1)![0]).toBe("Marked on the new translation");
  });
});
