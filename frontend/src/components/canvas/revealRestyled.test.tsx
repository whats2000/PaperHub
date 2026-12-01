/** A pick made in a note brings its mark into view in the reader on screen
 * (board item mark-restyle), and does nothing else. */
import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BLOCKS, pdfMark, resetStores, stubRangeGeometry } from "@/components/canvas/__fixtures__/pdfMarks";
import { Reader } from "@/components/canvas/__fixtures__/pdfMarksReader";
import { listPaperBlocks } from "@/lib/api";
import { chunkMap } from "@/lib/marks/anchor";
import { attachHtmlMarks, type HtmlMarksHandle } from "@/lib/marks/htmlMarks";
import { useCanvasStore } from "@/store/canvas";
import { dropReveal, registerMarkAnchors, revealIfAway, useMarkNavStore } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useNotesPaneStore } from "@/store/notesPane";
import { REVEAL_WAIT_MS, useTranslationStore } from "@/store/translation";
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
  useCanvasStore.setState({ open: false, readerView: null, activePaperId: null });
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

  describe("while it glides there", () => {
    const gliding = async (others: Mark[] = []) => {
      open(pdfMark(LATER), "ready");
      act(() => void useMarksStore.setState({ marksByPaper: { 3: [pdfMark(LATER), ...others] } }));
      await pass(50);
      reveal();
      await pass(100);
      expect(top).toBeGreaterThan(50);
      expect(top).toBeLessThan(CENTRED - 50);
      moves = [];
    };
    const near = pdfMark({ id: "mk_0", pieces: [{ quote: "Robots", page: 0, rects: [[0.1, 0.9, 0.4, 0.92]] }] });

    it.each<[string, () => void]>([
      ["the user turns the wheel", () => void fireEvent.wheel(screen.getByTestId("reader"))],
      ["the user presses there", () => void fireEvent.pointerDown(screen.getByTestId("reader"))],
      ["the mark is deleted and comes back", () => {
        useMarksStore.setState({ marksByPaper: { 3: [] } });
        useMarksStore.setState({ marksByPaper: { 3: [pdfMark(LATER)] } });
      }],
      ["another view is shown", () => void useCanvasStore.setState({ readerView: { paperId: 3, kind: "html" } })],
      ["a citation in the chat is opened", () => useCanvasStore.setState((s) => ({ requestNonce: s.requestNonce + 1 }))],
    ])("the reader stops where it is: %s", async (_why, did) => {
      await gliding();
      act(did);
      await pass(2000);
      expect(moves).toEqual([]);
    });

    it("a newer pick of a mark in view stops it there", async () => {
      await gliding([near]);
      top = 600; // both pages partly in view, mk_0 among them
      reveal("mk_0");
      await pass(2000);
      expect(moves).toEqual([]);
    });

    it("so does one after the first mark, come into view, was picked again", async () => {
      const beside = pdfMark({ id: "mk_0", pieces: [{ quote: "Later", page: 1, rects: [[0.1, 0.45, 0.4, 0.47]] }] });
      await gliding([beside]);
      top = CENTRED - 150; // both marks in view, the glide not over
      reveal();
      reveal("mk_0");
      await pass(2000);
      expect(moves).toEqual([]);
    });

    it("picked again after the user stopped it, it goes there", async () => {
      await gliding();
      fireEvent.wheel(screen.getByTestId("reader"));
      reveal();
      await pass(2000);
      expect(Math.abs(top - CENTRED)).toBeLessThanOrEqual(1);
    });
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

describe("a pick made before the PDF reader is there", () => {
  const FIRST = { pieces: [{ quote: "Robots", page: 0, rects: [[0.1, 0.45, 0.4, 0.47] as [number, number, number, number]] }] };

  /** The reader's place, with or without a reader in it yet. In StrictMode,
   * as the app runs: every reader registers, leaves and registers again. */
  function Place({ page2 }: { page2?: "loading" | "ready" }) {
    return (
      <StrictMode>
        <div data-reader-body data-testid="place">
          {page2 ? <Reader page2={page2} /> : "Loading"}
        </div>
        <button type="button">In the note</button>
      </StrictMode>
    );
  }
  function early(readerView: ReturnType<typeof useCanvasStore.getState>["readerView"] = null, marks = [pdfMark(LATER)]) {
    resetStores(marks);
    useTranslationStore.setState({ reveal: null, enabledByPaper: {} });
    useCanvasStore.setState({
      open: true,
      activePaperId: 3,
      readerView,
      readerTabRequest: null,
      requestedPaperId: null,
    });
    const view = render(<Place />);
    return {
      /** The reader appears, as CitationCanvas does it: its view is
       * published once the reader has registered. */
      mount: async () => {
        view.rerender(<Place page2="loading" />);
        scrolls(screen.getByTestId("reader"));
        act(() => useCanvasStore.getState().setReaderView({ paperId: 3, kind: "pdf" }));
        await pass(400);
      },
      ready: async () => {
        view.rerender(<Place page2="ready" />);
        await pass(2500);
      },
    };
  }
  const centred = () => Math.abs(top - CENTRED) <= 1;

  it("the PDF still on its way, no reader published: it is shown once it can be, and nothing else changes", async () => {
    const r = early();
    reveal();
    await pass(2000);
    const before = { tr: useTranslationStore.getState(), canvas: useCanvasStore.getState() };
    await r.mount();
    expect(moves).toEqual([PAGE_2]);
    await r.ready();
    expect(centred()).toBe(true);
    expect(useTranslationStore.getState()).toEqual(before.tr);
    expect(useCanvasStore.getState()).toEqual({ ...before.canvas, readerView: { paperId: 3, kind: "pdf" } });
    expect(useMarkNavStore.getState().card).toBeNull();
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("the PDF tab of an HTML paper: its HTML reader does not take it, its PDF reader does", async () => {
    const html = vi.fn();
    const off = registerMarkAnchors(3, { kind: "html", viewport: () => null, find: () => null, scrollTo: html });
    const r = early({ paperId: 3, kind: "pdf" });
    reveal();
    await r.mount();
    await r.ready();
    expect(html).not.toHaveBeenCalled();
    expect(centred()).toBe(true);
    off();
  });

  it("only the newest pick counts", async () => {
    const r = early(null, [pdfMark(LATER), pdfMark({ id: "mk_0", ...FIRST })]);
    reveal();
    reveal("mk_0");
    await r.mount();
    await r.ready();
    expect(Math.abs(top - (360 + 8 - 200))).toBeLessThanOrEqual(1);
    expect(moves.some((m) => m >= PAGE_2)).toBe(false);
  });

  it("what is done elsewhere, and the page drawing the same mark again, keep it", async () => {
    const r = early();
    reveal();
    const note = screen.getByRole("button", { name: "In the note" });
    fireEvent.wheel(note);
    fireEvent.pointerDown(note);
    fireEvent.keyDown(note, { key: "ArrowDown" });
    act(() => void useMarksStore.setState({ marksByPaper: { 3: [pdfMark({ ...LATER, color: "pink" })] } }));
    act(() => useCanvasStore.getState().selectPaper(3));
    await r.mount();
    await r.ready();
    expect(centred()).toBe(true);
  });

  const canvas = (s: Partial<ReturnType<typeof useCanvasStore.getState>>) => useCanvasStore.setState(s);
  const drops: [string, () => void][] = [
    ["another paper was shown, and this one again", () => (canvas({ activePaperId: 8 }), canvas({ activePaperId: 3 }))],
    ["the reader closed and opened again", () => (canvas({ open: false }), canvas({ open: true }))],
    ["the notes tab came in front, then the reader's", () => {
      useNotesPaneStore.setState({ open: true, activeTab: "notes" });
      useNotesPaneStore.setState({ open: false, activeTab: "reader" });
    }],
    ["the paper turned out to open in its HTML view", () => (canvas({ readerView: { paperId: 3, kind: "html" } }), canvas({ readerView: { paperId: 3, kind: "pdf" } }))],
    ["the user turned the wheel where the reader will be", () => void fireEvent.wheel(screen.getByTestId("place"))],
    ["the user dragged there by touch", () => void fireEvent.touchMove(screen.getByTestId("place"))],
    ["the user pressed there", () => void fireEvent.pointerDown(screen.getByTestId("place"))],
    ["the user pressed a key there", () => void fireEvent.keyDown(screen.getByTestId("place"), { key: "PageDown" })],
    ["the mark was deleted and came back", () => {
      useMarksStore.setState({ marksByPaper: { 3: [] } });
      useMarksStore.setState({ marksByPaper: { 3: [pdfMark(LATER)] } });
    }],
    ["its colour was hidden and shown again", () => {
      useMarksStore.setState({ colors: [{ color: "green", name: "Key result", visible: false }, { color: "blue", name: "Method", visible: false }] });
      useMarksStore.setState({ colors: [] });
    }],
    ["Show my marks went off and on", () => (useMarksStore.setState({ showMarks: false }), useMarksStore.setState({ showMarks: true }))],
    ["a newer pick is of a mark that can't be shown", () => revealIfAway("mk_gone")],
    ["a source chip asked for another mark", () => useTranslationStore.setState({ reveal: { paperId: 3, markId: "mk_9", n: 999 } })],
    ["a citation in the chat was opened", () => canvas({ requestNonce: useCanvasStore.getState().requestNonce + 1 })],
    ["the PDF failed to load", () => dropReveal(3)],
  ];
  const settle = (act_: () => void) =>
    act(() => {
      act_();
      useTranslationStore.setState({ reveal: null });
    });

  it.each(drops)("dropped, the reader left alone: %s", async (_why, did) => {
    const r = early();
    reveal();
    settle(did);
    await r.mount();
    await r.ready();
    expect(moves).toEqual([]);
  });

  it("dropped in the HTML paper's PDF tab when the user goes to its HTML tab and back", async () => {
    const r = early({ paperId: 3, kind: "pdf" });
    reveal();
    act(() => { canvas({ readerView: { paperId: 3, kind: "html" } }); canvas({ readerView: { paperId: 3, kind: "pdf" } }); });
    await r.mount();
    await r.ready();
    expect(moves).toEqual([]);
  });

  it("another paper's PDF failing does not drop it", async () => {
    const r = early();
    reveal();
    act(() => dropReveal(8));
    await r.mount();
    expect(moves).toEqual([PAGE_2]);
  });

  it("a reader that opens much later is left alone", async () => {
    const r = early();
    reveal();
    await pass(REVEAL_WAIT_MS);
    await r.mount();
    await r.ready();
    expect(moves).toEqual([]);
  });

  it("the wait for the reader and for its page are one wait", async () => {
    const r = early();
    reveal();
    await pass(REVEAL_WAIT_MS - 1000);
    await r.mount();
    expect(moves).toEqual([PAGE_2]);
    await pass(1000);
    top = 40;
    await r.ready();
    expect(top).toBe(40);
  });

  describe("what its PDF reader is asked for", () => {
    const scrollTo = vi.fn();
    let offs: (() => void)[] = [];
    const register = () =>
      void offs.push(registerMarkAnchors(3, { kind: "pdf", viewport: () => null, find: () => null, scrollTo }));
    beforeEach(() => void scrollTo.mockReset());
    afterEach(() => {
      offs.forEach((off) => off());
      offs = [];
    });

    it("once, when it registers with its view already published (an HTML paper's PDF tab)", async () => {
      early({ paperId: 3, kind: "pdf" });
      const until = Date.now() + REVEAL_WAIT_MS;
      reveal();
      await pass(1000);
      register();
      register(); // registered again: it was taken already
      await pass(1000);
      expect(scrollTo.mock.calls).toEqual([["mk_1", until]]);
    });

    it("nothing, once the wait is over", async () => {
      early({ paperId: 3, kind: "pdf" });
      reveal();
      await pass(REVEAL_WAIT_MS);
      register();
      await pass(1000);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("nothing, for a pick made in the HTML view (its reader not there either)", async () => {
      early({ paperId: 3, kind: "html" });
      reveal();
      act(() => useCanvasStore.getState().setReaderView({ paperId: 3, kind: "pdf" }));
      register();
      await pass(1000);
      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  it("a pick on another paper than the one being opened asks for nothing", async () => {
    resetStores([pdfMark(LATER)]);
    useCanvasStore.setState({ open: true, activePaperId: 8, readerView: null });
    const view = render(<Place />);
    reveal();
    act(() => { canvas({ activePaperId: 3 }); });
    view.rerender(<Place page2="loading" />);
    scrolls(screen.getByTestId("reader"));
    act(() => { canvas({ readerView: { paperId: 3, kind: "pdf" } }); });
    await pass(1000);
    expect(moves).toEqual([]);
  });

  // The reader has it and waits for the mark's page: the same things end it.
  const late = drops.filter(([why]) => !why.startsWith("the user") && !why.startsWith("the paper turned out"));
  it.each(late)("taken, its page still loading, then dropped: %s", async (_why, did) => {
    const r = early();
    reveal();
    await r.mount();
    expect(moves).toEqual([PAGE_2]);
    settle(did);
    top = 40;
    await r.ready();
    expect(top).toBe(40);
  });

  it("taken, then a newer pick of a mark already in view: the reader stays there", async () => {
    const r = early(null, [pdfMark(LATER), pdfMark({ id: "mk_0", ...FIRST })]);
    reveal();
    await r.mount();
    top = 200;
    moves = [];
    reveal("mk_0");
    await r.ready();
    expect(moves).toEqual([]);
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
