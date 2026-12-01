import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BLOCKS,
  layOut,
  pdfMark,
  place,
  resetStores,
  stubRangeGeometry,
  type CreateMock,
} from "@/components/canvas/__fixtures__/pdfMarks";
import { Reader } from "@/components/canvas/__fixtures__/pdfMarksReader";
import { lineGap, piecesFromFragments, selectionToPdfPieces } from "@/lib/marks/pdfGeometry";
import { listPaperBlocks } from "@/lib/api";
import { useMarksStore } from "@/store/marks";
import { useNotesPaneStore } from "@/store/notesPane";
import { useCanvasStore } from "@/store/canvas";
import { useMarkNavStore } from "@/store/markNav";
import { REVEAL_WAIT_MS, useTranslationStore } from "@/store/translation";

vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), listPaperBlocks: vi.fn() }));
const { toastFn, toastMessage } = vi.hoisted(() => ({ toastFn: vi.fn(), toastMessage: vi.fn() }));
vi.mock("sonner", () => ({
  toast: Object.assign(toastFn, { error: vi.fn(), message: toastMessage, success: vi.fn() }),
}));

function selectSpans(from: string, fromAt: number, to: string, toAt: number): Range {
  const range = document.createRange();
  range.setStart(screen.getByTestId(from).firstChild!, fromAt);
  range.setEnd(screen.getByTestId(to).firstChild!, toAt);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  return range;
}

let create: CreateMock;

beforeEach(() => {
  toastFn.mockReset();
  toastMessage.mockReset();
  create = resetStores();
  vi.mocked(listPaperBlocks).mockReset();
  vi.mocked(listPaperBlocks).mockResolvedValue(BLOCKS);
  stubRangeGeometry();
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

describe("a restyled mark on a PDF page", () => {
  it("cross-fades its two drawings in the same place, and still opens as the one mark", async () => {
    const m = pdfMark({ id: "m1", color: "green", pieces: [{ quote: "q", page: 0, rects: [[0.1, 0.1, 0.5, 0.12], [0.1, 0.13, 0.4, 0.15]] }] });
    useMarksStore.setState({ marksByPaper: { 3: [m] } });
    render(<Reader />);
    layOut();
    const drawings = () => Array.from(document.querySelectorAll<HTMLElement>('[data-mark="m1"]'));
    await waitFor(() => expect(drawings().length).toBeGreaterThan(0));
    const before = drawings();
    const at = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width];
    const places = before.map(at);
    act(() => void useMarksStore.setState({ marksByPaper: { 3: [{ ...m, style: "underline", color: "pink" }] } }));
    const old = drawings().filter((el) => el.dataset.leaving !== undefined);
    const now = drawings().filter((el) => el.dataset.leaving === undefined);
    // The very same elements, so they fade out rather than vanish.
    expect(old).toHaveLength(2);
    old.forEach((el, i) => expect(el).toBe(before[i]));
    expect(old.every((el) => el.dataset.style === "highlight" && el.style.opacity === "0")).toBe(true);
    expect(now.every((el) => el.dataset.style === "underline")).toBe(true);
    expect(now.map(at)).toEqual(places);
    for (const el of [...old, ...now]) expect(el.className).toContain("duration-150");
    await waitFor(() => expect(drawings()).toEqual(now));
  });
});

describe("selectionToPdfPieces", () => {
  it("keeps line boxes as page fractions and the Marker block that holds the selection", () => {
    render(<Reader />);
    layOut();
    const range = selectSpans("s1", 0, "s2", "from demos.".length);
    expect(selectionToPdfPieces(range, screen.getByTestId("reader"), { 0: BLOCKS })).toEqual([
      {
        quote: "Robots learn from demos.",
        raw: "Robots learn from demos.",
        page: 0,
        block_id: "/page/0/Text/1",
        section: "1 Introduction",
        rects: [[0.05, 0.05, 0.5, 0.07]],
        // The page text around it (none before: it starts the page).
        before: "",
        after: "\nNext line here.",
      },
    ]);
  });

  it("cuts a span the selection starts inside, and makes one piece per block", () => {
    render(<Reader />);
    layOut();
    const range = selectSpans("s1", "Robots ".length, "s3", "Next line".length);
    const pieces = selectionToPdfPieces(range, screen.getByTestId("reader"), { 0: BLOCKS });
    expect(pieces.map((p) => [p.quote, p.block_id])).toEqual([
      ["learn from demos.", "/page/0/Text/1"],
      ["Next line", "/page/0/Text/2"],
    ]);
    // "Robots " is 7 of the span's 13 characters: the box starts there.
    expect(pieces[0]!.rects[0]![0]).toBeCloseTo((30 + (120 * 7) / 13) / 600, 3);
    // The text around the selection rides on its first and last piece.
    expect([pieces[0]!.before, pieces[0]!.after, pieces[1]!.before, pieces[1]!.after]).toEqual([
      "Robots ", undefined, undefined, " here.",
    ]);
  });

  it("keeps a line-end hyphen in the quote (the server decides the word) and the lines in raw", () => {
    const line = (y: number): [number, number, number, number] => [0.05, y, 0.5, y + 0.02];
    const [p] = piecesFromFragments(
      [
        { page: 0, text: "an effec-", rects: [line(0.1)] },
        { page: 0, text: "tive model", rects: [line(0.13)] },
      ],
      {},
    );
    expect(p?.quote).toBe("an effec-tive model");
    expect(p?.raw).toBe("an effec-\ntive model");
  });

  it("puts a space between spans the page lays out a word apart (small caps, no space characters)", () => {
    const at = (x0: number, x1: number): [number, number, number, number] => [x0, 0.1, x1, 0.12];
    // LoRA's title from a LaTeX-compiled PDF: one span per word, no spaces.
    const [p] = piecesFromFragments(
      [
        { page: 0, text: "LORA:", rects: [at(0.1, 0.18)] },
        { page: 0, text: "LOW-RANK", rects: [at(0.19, 0.3)], gap: 0.4 },
        { page: 0, text: "ADAPTA", rects: [at(0.32, 0.4)], gap: 0.4 },
        { page: 0, text: "TION", rects: [at(0.4, 0.45)], gap: 0.01 },
      ],
      {},
    );
    expect(p?.raw).toBe("LORA: LOW-RANK ADAPTATION");
  });

  it("measures a span's gap in line heights, only on the same line", () => {
    const box = (left: number, right: number, top = 100) => ({ left, right, top, bottom: top + 10 });
    expect(lineGap(box(0, 50), box(54, 90))).toBeCloseTo(0.4);
    expect(lineGap(box(0, 50), box(50.5, 90))).toBeCloseTo(0.05);
    expect(lineGap(box(0, 50), box(0, 40, 120))).toBeNull();
  });

  it("without Marker blocks a piece has no block and no section", () => {
    render(<Reader />);
    layOut();
    const [piece] = selectionToPdfPieces(selectSpans("s1", 0, "s1", 6), screen.getByTestId("reader"), {});
    expect(piece).toMatchObject({ quote: "Robots", page: 0, block_id: null, section: null });
  });
});

describe("PDF text marks", () => {
  it("a selection opens the popover; a highlight saves one mark per section", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    selectSpans("s1", "Robots ".length, "s3", "Next line".length);
    fireEvent.mouseUp(screen.getByTestId("s3"));
    await screen.findByRole("toolbar", { name: "Mark the selection" });
    fireEvent.click(screen.getByRole("button", { name: "Highlight: Key result" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls.map((c) => [c[0].view, c[0].kind, c[0].color, c[0].section_key])).toEqual([
      ["pdf", "text", "green", "1 Introduction"],
      ["pdf", "text", "green", "2 Method"],
    ]);
    const piece = create.mock.calls[0]![0].pieces[0]!;
    expect(piece).toMatchObject({ quote: "learn from demos.", page: 0, block_id: "/page/0/Text/1" });
    expect(piece.rects).toHaveLength(1);
    // The section rides on the mark, not on the stored piece.
    expect(piece).not.toHaveProperty("section");
    // No toast on a normal save: the note card opens at the new mark.
    await waitFor(() => expect(useMarkNavStore.getState().card).not.toBeNull());
    expect(toastFn).not.toHaveBeenCalled();
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it("saves what was selected even after the text layer re-renders", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    selectSpans("s1", 0, "s2", "from demos.".length);
    fireEvent.mouseUp(screen.getByTestId("s2"));
    await screen.findByRole("toolbar", { name: "Mark the selection" });
    // A resize re-renders the text layer: the selected text nodes go.
    screen.getByTestId("s1").firstChild!.remove();
    screen.getByTestId("s2").firstChild!.remove();
    fireEvent.click(screen.getByRole("button", { name: "Highlight: Key result" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]![0]).toMatchObject({
      section_key: "1 Introduction",
      pieces: [{ quote: "Robots learn from demos.", page: 0, block_id: "/page/0/Text/1", rects: [[0.05, 0.05, 0.5, 0.07]] }],
    });
  });

  it("draws every style: highlight, a 2px underline, a wave and a bar in the margin", () => {
    const rect = [[0.3, 0.05, 0.5, 0.07]] as [number, number, number, number][];
    resetStores([
      pdfMark({ id: "hl", style: "highlight", color: "green", pieces: [{ quote: "Robots", page: 0, rects: rect }] }),
      pdfMark({ id: "un", style: "underline", color: "blue", pieces: [{ quote: "Robots", page: 0, rects: rect }] }),
      pdfMark({ id: "wv", style: "wavy", color: null, pieces: [{ quote: "Robots", page: 0, rects: rect }] }),
      pdfMark({ id: "br", style: "bar", color: "pink", pieces: [{ quote: "Robots", page: 0, rects: rect }] }),
    ]);
    render(<Reader />);
    layOut();
    const box = (id: string) => document.querySelector<HTMLElement>(`[data-pdf-marks] [data-mark="${id}"]`)!;
    expect(box("hl").dataset.style).toBe("highlight");
    expect(box("hl").style.background).toContain("color-mix");
    expect(box("un").style.borderBottom).toMatch(/^2px solid/);
    expect(box("wv").dataset.style).toBe("wavy");
    expect(box("wv").style.background).toContain("linear-gradient");
    // The bar: a thin line left of the words, as tall as the line.
    expect(box("br").style.width).toBe("0.4%");
    expect(Number.parseFloat(box("br").style.left)).toBeLessThan(30);
    expect(box("br").style.height).toBe("2%");
  });

  it("draws marks on a layer that takes no pointer events, hit-tested on click", () => {
    resetStores([
      pdfMark({
        pieces: [{ quote: "Robots", page: 0, block_id: "/page/0/Text/1", rects: [[0.05, 0.05, 0.25, 0.07]] }],
      }),
    ]);
    const openAt = vi.fn();
    // The notes pane beside the reader: a click opens the mark's block there.
    useNotesPaneStore.setState({ openAt, open: true });
    useCanvasStore.setState({ open: true, width: 900 });
    render(<Reader />);
    layOut();
    const layer = document.querySelector<HTMLElement>("[data-pdf-marks]")!;
    expect(layer.className).toContain("pointer-events-none");
    const box = layer.querySelector<HTMLElement>('[data-mark="mk_1"]')!;
    expect(box.style.left).toBe("5%");
    expect(box.style.width).toBe("20%");
    // A press on the text under the mark is the text's: selection still works.
    expect(fireEvent.mouseDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45 })).toBe(true);
    fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45 });
    fireEvent.click(screen.getByTestId("s1"), { clientX: 60, clientY: 45 });
    expect(openAt).toHaveBeenCalledWith({ kind: "paper", id: 3, noteId: 7, blockId: "nb1" });
    // Off the mark, nothing opens.
    openAt.mockReset();
    fireEvent.pointerDown(screen.getByTestId("s3"), { clientX: 60, clientY: 95 });
    fireEvent.click(screen.getByTestId("s3"), { clientX: 60, clientY: 95 });
    expect(openAt).not.toHaveBeenCalled();
  });

  it("draws a bar over several lines as one unbroken line (the line spacing filled)", () => {
    // Two lines 0.02 tall, 0.03 apart (0.01 of spacing between them).
    resetStores([
      pdfMark({ id: "br", style: "bar", color: "pink", pieces: [{ quote: "Robots", page: 0, rects: [[0.3, 0.05, 0.5, 0.07], [0.1, 0.08, 0.5, 0.1]] }] }),
    ]);
    render(<Reader />);
    layOut();
    const [first, second] = Array.from(document.querySelectorAll<HTMLElement>('[data-pdf-marks] [data-mark="br"]'));
    // Down to the next line, plus 0.1% of overlap; square corners at the joint.
    expect(Number.parseFloat(first!.style.height)).toBeCloseTo(3.1, 5);
    expect(Number.parseFloat(second!.style.height)).toBeCloseTo(2, 5);
    expect(first!.style.left).toBe(second!.style.left);
    expect(first!.style.borderRadius).toBe("1.5px 1.5px 0 0");
    expect(second!.style.borderRadius).toBe("0 0 1.5px 1.5px");
  });

  it("opens a bar mark's note card from a click on the bar in the margin", () => {
    // Words at x 180..300 (page 600 wide): the bar sits at 0.288..0.292 → 172.8..175.2 px.
    resetStores([
      pdfMark({ style: "bar", color: "pink", pieces: [{ quote: "Robots", page: 0, block_id: "/page/0/Text/1", rects: [[0.3, 0.05, 0.5, 0.07]] }] }),
    ]);
    useNotesPaneStore.setState({ openAt: vi.fn(), open: false });
    useMarkNavStore.setState({ card: null });
    render(<Reader />);
    layOut();
    const page = screen.getByTestId("page-1");
    for (const x of [174, 171]) {
      useMarkNavStore.setState({ card: null });
      fireEvent.pointerDown(page, { clientX: x, clientY: 48 });
      fireEvent.click(page, { clientX: x, clientY: 48 });
      expect(useMarkNavStore.getState().card).toMatchObject({ markId: "mk_1" });
    }
    // Well left of the bar: nothing.
    useMarkNavStore.setState({ card: null });
    fireEvent.pointerDown(page, { clientX: 150, clientY: 48 });
    fireEvent.click(page, { clientX: 150, clientY: 48 });
    expect(useMarkNavStore.getState().card).toBeNull();
  });

  it("opens the note card on a click when the notes pane is hidden", () => {
    resetStores([
      pdfMark({
        pieces: [{ quote: "Robots", page: 0, block_id: "/page/0/Text/1", rects: [[0.05, 0.05, 0.25, 0.07]] }],
      }),
    ]);
    const openAt = vi.fn();
    useNotesPaneStore.setState({ openAt, open: false });
    useMarkNavStore.setState({ card: null });
    const outside = vi.fn();
    window.addEventListener("click", outside);
    render(<Reader />);
    layOut();
    fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45 });
    fireEvent.click(screen.getByTestId("s1"), { clientX: 60, clientY: 45 });
    expect(openAt).not.toHaveBeenCalled();
    expect(useMarkNavStore.getState().card).toMatchObject({ paperId: 3, markId: "mk_1" });
    // The click stops at the page: the card does not take it for a click outside.
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener("click", outside);
  });

  it("hides the marks when Show my marks is off", () => {
    resetStores([pdfMark({ kind: "text", style: "underline", color: null, pieces: [{ quote: "Robots", page: 0, rects: [[0.05, 0.05, 0.25, 0.07]] }] })]);
    render(<Reader />);
    const layer = document.querySelector<HTMLElement>("[data-pdf-marks]")!;
    expect(layer.dataset.hidden).toBeUndefined();
    act(() => {
      useMarksStore.setState({ showMarks: false });
    });
    expect(layer.dataset.hidden).toBe("true");
  });
});

describe("Follow on a PDF", () => {
  it("reports the section of the Marker block at the top of the view", async () => {
    const onReading = vi.fn();
    render(<Reader onReading={onReading} />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalled());
    // Scrolled so the first block straddles the top of the view.
    place(screen.getByTestId("page-1"), 0, -50, 600, 800);
    fireEvent.scroll(screen.getByTestId("reader"));
    await waitFor(() => expect(onReading).toHaveBeenLastCalledWith("1 Introduction"));
    // Further down: the first block has gone above the top.
    place(screen.getByTestId("page-1"), 0, -90, 600, 800);
    fireEvent.scroll(screen.getByTestId("reader"));
    await waitFor(() => expect(onReading).toHaveBeenLastCalledWith("2 Method"));
  });
});

describe("marks made in the HTML view", () => {
  const htmlMark = (id: string, quote: string) =>
    pdfMark({
      id,
      view: "html",
      kind: "text", style: "highlight",
      color: "green",
      pieces: [{ quote, chunk_start: 101, chunk_end: 101, prefix: "", suffix: "" }],
    });

  it("show on the PDF wherever their quote is found in the text layer, math or not", async () => {
    resetStores([htmlMark("mh", "learn from demos."), htmlMark("mm", "Robots $x$ from demos. Next")]);
    render(<Reader />);
    layOut();
    await waitFor(() => expect(document.querySelector('[data-mark="mh"]')).not.toBeNull());
    const box = document.querySelector<HTMLElement>('[data-mark="mh"]')!;
    // "Robots " is 7 of the first span's 13 characters.
    expect(Number.parseFloat(box.style.left)).toBeCloseTo(((30 + (120 * 7) / 13) / 600) * 100, 1);
    expect(Number.parseFloat(box.style.width)).toBeCloseTo(((300 - (30 + (120 * 7) / 13)) / 600) * 100, 1);
    // Math in the quote is a gap; the match runs over two lines.
    expect(document.querySelectorAll('[data-mark="mm"]')).toHaveLength(2);
  });

  it("are drawn over a compound split at a line end, its hyphen joined on the page", async () => {
    resetStores([htmlMark("mc", "a self-supervised model")]);
    render(<Reader thirdLine="We train a self-" fourthLine="supervised model here." />);
    layOut();
    await waitFor(() => expect(document.querySelectorAll('[data-mark="mc"]')).toHaveLength(2));
  });

  it("are not drawn where the quote is not on the page", async () => {
    resetStores([htmlMark("mh", "learn from demos."), htmlMark("mx", "words that are not on this page")]);
    render(<Reader />);
    layOut();
    await waitFor(() => expect(document.querySelector('[data-mark="mh"]')).not.toBeNull());
    expect(document.querySelector('[data-mark="mx"]')).toBeNull();
  });
});

describe("showing a mark asked for (a source chip, My marks)", () => {
  afterEach(() => {
    vi.useRealTimers();
    useTranslationStore.setState({ reveal: null });
  });

  function ask(markId: string) {
    act(() => useTranslationStore.getState().requestReveal(3, markId, { fallback: true }));
  }

  it("flashes a mark the page draws", () => {
    resetStores([pdfMark({ pieces: [{ quote: "Robots", page: 0, rects: [[0.05, 0.05, 0.25, 0.07]] }] })]);
    render(<Reader />);
    layOut();
    ask("mk_1");
    expect(useTranslationStore.getState().reveal).toBeNull();
    expect(document.querySelector<HTMLElement>('[data-mark="mk_1"]')!.style.boxShadow).toContain("3px");
  });

  it("reveals without scrollIntoView (it would slide the HTML/PDF track sideways)", () => {
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    try {
      resetStores([pdfMark({ pieces: [{ quote: "Robots", page: 0, rects: [[0.05, 0.05, 0.25, 0.07]] }] })]);
      render(<Reader />);
      layOut();
      ask("mk_1");
      expect(useTranslationStore.getState().reveal).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("waits for the mark's page to render before trying the HTML view", () => {
    vi.useFakeTimers();
    // On page 2, which hasn't rendered.
    resetStores([pdfMark({ pieces: [{ quote: "Later words", page: 1, rects: [[0.1, 0.1, 0.4, 0.12]] }] })]);
    useCanvasStore.setState({ readerTabRequest: null });
    render(<Reader />);
    ask("mk_1");
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(useCanvasStore.getState().readerTabRequest).toBeNull();
    expect(useTranslationStore.getState().reveal).not.toBeNull();
    // Never rendered, within reason: it says so, and stays on the PDF.
    act(() => {
      vi.advanceTimersByTime(REVEAL_WAIT_MS);
    });
    expect(useTranslationStore.getState().reveal).toBeNull();
    expect(useCanvasStore.getState().readerTabRequest).toBeNull();
    expect(toastMessage).toHaveBeenCalledWith("This mark isn't drawn in the paper here.");
  });

  it("tries the HTML view for a passage its rendered page doesn't draw", () => {
    vi.useFakeTimers();
    resetStores([pdfMark({ pieces: [{ quote: "Robots", page: 0 }] })]);
    useCanvasStore.setState({ readerTabRequest: null });
    render(<Reader />);
    ask("mk_1");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useCanvasStore.getState().readerTabRequest).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useCanvasStore.getState().readerTabRequest).toMatchObject({ paperId: 3, tab: "html" });
  });

  it("never sends a box, figure or region to the HTML view", () => {
    vi.useFakeTimers();
    resetStores([pdfMark({ kind: "region", pieces: [{ quote: "a region", page: 0 }] })]);
    useCanvasStore.setState({ readerTabRequest: null });
    render(<Reader />);
    ask("mk_1");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(useCanvasStore.getState().readerTabRequest).toBeNull();
    expect(toastMessage).toHaveBeenCalledWith("This mark isn't drawn in the paper here.");
  });
});
