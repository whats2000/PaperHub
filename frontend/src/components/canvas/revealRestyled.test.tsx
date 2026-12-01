/** A pick made in a note brings its mark into view in the reader on screen
 * (board item mark-restyle), and does nothing else. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BLOCKS, pdfMark, resetStores, stubRangeGeometry } from "@/components/canvas/__fixtures__/pdfMarks";
import { Reader } from "@/components/canvas/__fixtures__/pdfMarksReader";
import { listPaperBlocks } from "@/lib/api";
import { chunkMap } from "@/lib/marks/anchor";
import { attachHtmlMarks, type HtmlMarksHandle } from "@/lib/marks/htmlMarks";
import { useCanvasStore } from "@/store/canvas";
import { revealIfAway, useMarkNavStore } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useTranslationStore } from "@/store/translation";
import type { Mark, PaperPageBlock } from "@/types/notes";

vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), listPaperBlocks: vi.fn() }));
const { toastFn } = vi.hoisted(() => ({ toastFn: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: toastFn, message: toastFn }) }));

/** Where things are: a 400px-high reader over two 800px pages. */
let top = 0;
/** Every scrollTop the reader was given. */
let moves: number[] = [];
const PAGE_2 = 820;

/** A live element that scrolls (jsdom keeps no scroll position). */
function scrolls(el: Element) {
  (el as HTMLElement).style.overflowY = "auto";
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
      moves.push(v);
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  top = 0;
  moves = [];
  toastFn.mockReset();
  vi.mocked(listPaperBlocks).mockResolvedValue(BLOCKS);
  stubRangeGeometry();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (!this.isConnected) return new DOMRect(0, 0, 0, 0); // as a browser measures a removed element
    const el = this as HTMLElement;
    if (el.dataset.testid === "reader") return new DOMRect(0, 0, 600, 400);
    const page = el.closest<HTMLElement>("[data-page-number]");
    const at = (page?.dataset.pageNumber === "2" ? PAGE_2 : 0) - top;
    if (el === page) return new DOMRect(0, at, 600, 800);
    if (el.dataset.mark || el.dataset.trMarker) return new DOMRect(60, at + (Number.parseFloat(/[\d.]+(?=%)/.exec(el.style.top)![0]) / 100) * 800, 240, 16);
    return new DOMRect(0, at, 10, 10);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useCanvasStore.setState({ open: false, readerView: null });
});

const LATER = { pieces: [{ quote: "Later words", page: 1, rects: [[0.1, 0.5, 0.5, 0.52] as [number, number, number, number]] }] };
/** Scrolled so that the mark (half way down page 2) is centred. */
const CENTRED = PAGE_2 + 400 + 8 - 200;

function open(mark: Mark, page2: "loading" | "ready" = "loading") {
  resetStores([mark]);
  useTranslationStore.setState({ reveal: null, enabledByPaper: {} });
  useCanvasStore.setState({
    open: true,
    readerView: { paperId: 3, kind: "pdf" },
    readerTabRequest: null,
    requestedPaperId: null,
  });
  const view = render(<Reader page2={page2} />);
  scrolls(screen.getByTestId("reader"));
  return { ready: () => view.rerender(<Reader page2="ready" />) };
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const reveal = (id = "mk_1") => act(() => revealIfAway(id));

describe("a mark on a PDF page", () => {
  it("that is still loading: its page comes first, then the mark, and nothing else changes", async () => {
    const { ready } = open(pdfMark(LATER));
    const note = document.createElement("input");
    document.body.appendChild(note);
    note.focus();
    const before = { tr: useTranslationStore.getState(), canvas: useCanvasStore.getState() };
    reveal();
    await pass(400);
    expect(top).toBe(PAGE_2);
    ready();
    await pass(2500);
    expect(Math.abs(top - CENTRED)).toBeLessThanOrEqual(1);
    // No translation, card, paper, tab, view, ring or toast, and the focus stays.
    expect(useTranslationStore.getState()).toEqual(before.tr);
    expect(useCanvasStore.getState()).toEqual(before.canvas);
    expect(useMarkNavStore.getState().card).toBeNull();
    expect(document.querySelector<HTMLElement>('[data-mark="mk_1"]')!.style.boxShadow).toBe("");
    expect(toastFn).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(note);
    note.remove();
  });

  it("rapid picks while it loads move the reader once", async () => {
    const { ready } = open(pdfMark(LATER));
    for (let i = 0; i < 5; i++) {
      reveal();
      await pass(60);
    }
    expect(moves).toEqual([PAGE_2]);
    ready();
    await pass(2500);
    expect(Math.abs(top - CENTRED)).toBeLessThanOrEqual(1);
  });

  it("rapid picks while it glides there keep one steady glide, though each pick redraws the mark", async () => {
    const mark = pdfMark(LATER);
    open(mark, "ready");
    await pass(50);
    for (const color of ["pink", "purple", "green", "blue"]) {
      act(() => void useMarksStore.setState({ marksByPaper: { 3: [{ ...mark, color }] } }));
      reveal();
      await pass(250); // longer than the old drawing stays
    }
    await pass(2000);
    expect(Math.abs(top - CENTRED)).toBeLessThanOrEqual(1);
    // Never back the way it came.
    expect(moves).toEqual([...moves].sort((a, b) => a - b));
  });

  it("another mark's pick takes over from one still loading", async () => {
    const first = pdfMark({ id: "mk_0", pieces: [{ quote: "Robots", page: 0, rects: [[0.1, 0.45, 0.4, 0.47]] }] });
    const { ready } = open(pdfMark(LATER));
    useMarksStore.setState({ marksByPaper: { 3: [pdfMark(LATER), first] } });
    reveal();
    await pass(200);
    expect(top).toBe(PAGE_2);
    reveal("mk_0");
    ready();
    await pass(3000);
    expect(Math.abs(top - (360 + 8 - 200))).toBeLessThanOrEqual(1);
  });

  it("the user scrolling takes over: a page that loads later does not pull the reader back", async () => {
    const { ready } = open(pdfMark(LATER));
    reveal();
    await pass(200);
    fireEvent.wheel(screen.getByTestId("reader"));
    top = 40;
    ready();
    await pass(3000);
    expect(top).toBe(40);
  });

  it("opening another view of the paper stops it", async () => {
    const { ready } = open(pdfMark(LATER));
    reveal();
    await pass(200);
    act(() => void useCanvasStore.setState({ readerView: { paperId: 3, kind: "html" } }));
    top = 40;
    ready();
    await pass(3000);
    expect(top).toBe(40);
  });

  it("already in view: the reader does not move, nor with reduced motion", async () => {
    open(pdfMark({ pieces: [{ quote: "Robots", page: 0, rects: [[0.1, 0.1, 0.4, 0.12]] }] }));
    await pass(50);
    reveal();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    reveal();
    await pass(1000);
    expect(moves).toEqual([]);
  });

  it("with reduced motion it jumps there instead of gliding", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    open(pdfMark(LATER), "ready");
    await pass(50);
    reveal();
    await pass(500);
    expect(moves).toEqual([CENTRED]);
  });

  it("a mark on a translation comes as its 文 marker, with translation left off", async () => {
    const tr = pdfMark({
      lang: "zh-TW",
      pieces: [{ quote: "後面", page: 1, block_id: "/page/1/Text/1", box: [0.1, 0.5, 0.5, 0.52] }],
    });
    const { ready } = open(tr);
    vi.mocked(listPaperBlocks).mockResolvedValue([] as PaperPageBlock[]);
    reveal();
    await pass(400);
    expect(top).toBe(PAGE_2);
    ready();
    await pass(2500);
    expect(document.querySelector('[data-tr-marker="mk_1"]')).not.toBeNull();
    expect(Math.abs(top - CENTRED)).toBeLessThanOrEqual(20);
    expect(useTranslationStore.getState().enabledByPaper).toEqual({});
    expect(useTranslationStore.getState().reveal).toBeNull();
  });
});

describe("a mark the view on screen cannot show: the reader stays where it is", () => {
  const cases: [string, Partial<Mark>, () => void][] = [
    ["its colour is hidden", LATER, () => useMarksStore.setState({ colors: [{ color: "blue", name: "Method", visible: false }] })],
    ["Show my marks is off", LATER, () => useMarksStore.setState({ showMarks: false })],
    ["made in the HTML view, its page here unknown", { view: "html", pieces: [{ quote: "not in the PDF" }] }, () => undefined],
    ["a figure of the HTML view", { view: "html", kind: "figure", style: null, pieces: [{ quote: "", figure_id: "fig-001" }] }, () => undefined],
    ["its only piece was erased", { pieces: [{ ...LATER.pieces[0]!, erased: true }] }, () => undefined],
    ["its page is known but not its place", { pieces: [{ quote: "Later words", page: 1 }] }, () => undefined],
  ];
  it.each(cases)("%s", async (_why, over, set) => {
    const { ready } = open(pdfMark(over));
    act(set);
    reveal();
    await pass(400);
    ready();
    await pass(3000);
    expect(moves).toEqual([]);
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("drawn, but hidden with Show my marks", async () => {
    open(pdfMark(LATER), "ready");
    act(() => void useMarksStore.setState({ showMarks: false }));
    reveal();
    await pass(2000);
    expect(moves).toEqual([]);
  });
});

describe("a mark in the HTML reader", () => {
  let handle: HtmlMarksHandle | null = null;
  afterEach(() => {
    handle?.detach();
    document.querySelectorAll("iframe").forEach((f) => f.remove());
  });

  it("keeps one steady glide, though a pick replaces what it glides to (asked again or not)", async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    const win = frame.contentWindow as unknown as { Range: typeof Range; Element: typeof Element; innerHeight: number };
    doc.body.innerHTML = `<p><span id="phchunk-1"></span>We predict the agent pose ahead of time.</p>`;
    win.innerHeight = 400;
    const root = doc.scrollingElement ?? doc.documentElement;
    scrolls(root);
    win.Range.prototype.getClientRects = () => [new DOMRect(10, 30000 - top, 100, 16)] as unknown as DOMRectList;
    win.Element.prototype.getBoundingClientRect = function (this: Element) {
      if (!this.isConnected) return new DOMRect(0, 0, 0, 0);
      if (this.classList.contains("ph-mk")) return new DOMRect(10, 30000 - top, 100, 16);
      return new DOMRect(0, -top, 0, 0);
    };
    const mark = pdfMark({ view: "html", color: "green", pieces: [{ quote: "agent pose", chunk_start: 102, chunk_end: 102 }] });
    handle = attachHtmlMarks(doc, {
      marks: [mark],
      colors: [],
      chunks: chunkMap([{ id: 102, dom_id: "phchunk-1", section: null }]),
      visible: true,
      focusIds: null,
      dark: false,
    });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (const color of ["pink", "purple", "blue"]) {
      // Once the mark comes into view a pick no longer asks, but the glide
      // is not over yet.
      if (color !== "blue") handle.scrollTo("mk_1");
      handle.update({ marks: [{ ...mark, color }] });
      // Each old drawing goes while the glide is still on its way.
      await wait(60);
    }
    await wait(1800);
    expect(Math.abs(top - (30000 + 8 - 200))).toBeLessThanOrEqual(1);
    expect(moves).toEqual([...moves].sort((a, b) => a - b));
  });
});
