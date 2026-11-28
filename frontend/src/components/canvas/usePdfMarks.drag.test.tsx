/** Dragging from the PDF view into a note (H5b.1 drag to note): a press on
 * the selected words, or on a figure, arms the shared drag controller, and a
 * drop files the mark as the popover would, at the drop's place. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DragSource } from "@/components/canvas/markDrag/controller";
import { BLOCKS, layOut, resetStores, stubRangeGeometry, type CreateMock } from "@/components/canvas/__fixtures__/pdfMarks";
import { Reader } from "@/components/canvas/__fixtures__/pdfMarksReader";
import { listPaperBlocks } from "@/lib/api";
import { useMarksStore } from "@/store/marks";
import type { PaperPageBlock } from "@/types/notes";

const { arm } = vi.hoisted(() => ({ arm: vi.fn() }));
vi.mock("@/components/canvas/markDrag/controller", async (orig) => ({
  ...(await orig<typeof import("@/components/canvas/markDrag/controller")>()),
  armMarkDrag: arm,
}));
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), listPaperBlocks: vi.fn() }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), message: vi.fn(), success: vi.fn() }),
}));

const FIG: PaperPageBlock = {
  block_id: "/page/0/Figure/3",
  type: "Figure",
  page: 0,
  box: [0.1, 0.3, 0.6, 0.6],
  text: "",
  section: "2 Method",
};
const CAP: PaperPageBlock = {
  block_id: "/page/0/Caption/4",
  type: "Caption",
  page: 0,
  box: [0.1, 0.61, 0.6, 0.64],
  text: "Figure 1: The robot.",
  section: "2 Method",
};

function select(): Range {
  const range = document.createRange();
  range.setStart(screen.getByTestId("s1").firstChild!, 0);
  range.setEnd(screen.getByTestId("s2").firstChild!, "from demos.".length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  return range;
}

let create: CreateMock;
beforeEach(() => {
  arm.mockReset();
  create = resetStores();
  useMarksStore.setState({ markStyle: "underline", penColor: "pink" });
  vi.mocked(listPaperBlocks).mockReset();
  vi.mocked(listPaperBlocks).mockResolvedValue([...BLOCKS, FIG, CAP]);
  stubRangeGeometry();
  // Each piece of a range: the box of the span it starts in.
  Range.prototype.getClientRects = function (this: Range) {
    const el = this.startContainer.parentElement;
    return [el ? el.getBoundingClientRect() : new DOMRect(30, 40, 270, 16)] as unknown as DOMRectList;
  };
});
afterEach(() => window.getSelection()?.removeAllRanges());

const source = (): DragSource => arm.mock.calls[0]![0] as DragSource;

describe("PDF drag to note", () => {
  it("a press on the selected words arms a text drag; its drop saves at the drop line", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    select();
    const down = fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45, isPrimary: true, button: 0 });
    // The selection is kept (no new one starts).
    expect(down).toBe(false);
    expect(arm).toHaveBeenCalledTimes(1);
    const s = source();
    expect(s).toMatchObject({ kind: "text", paperId: 3, quote: "Robots learn from demos.", color: "pink" });
    // A PDF page is in this document: no frame.
    expect(arm.mock.calls[0]![2]).toBeNull();
    expect(s.sourceRect()).not.toBeNull();
    await expect(s.drop({ notePaperId: 4, after: "b2", exact: true })).resolves.toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toMatchObject({
      view: "pdf",
      kind: "text",
      style: "underline",
      color: "pink",
      note_paper_id: 4,
      hint_block_id: "b2",
      hint_exact: true,
      section_key: "1 Introduction",
      pieces: [{ quote: "Robots learn from demos.", page: 0, block_id: "/page/0/Text/1" }],
    });
    // Filed: the selection goes.
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it("the ghost reads a selection across lines with a space where the line breaks", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    const range = document.createRange();
    range.setStart(screen.getByTestId("s1").firstChild!, 0);
    range.setEnd(screen.getByTestId("s3").firstChild!, "Next line".length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45, isPrimary: true, button: 0 });
    expect(source().quote).toBe("Robots learn from demos. Next line");
  });

  it("a drop after the reader left (another paper sprang in) still files the mark", async () => {
    const { unmount } = render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    select();
    fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45, isPrimary: true, button: 0 });
    const s = source();
    unmount();
    await expect(s.drop({ notePaperId: 4, after: null })).resolves.toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toMatchObject({ view: "pdf", note_paper_id: 4, section_key: "1 Introduction" });
  });

  it("a press on a figure arms a figure drag that files the figure whole", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    // 600 x 800 page: the figure spans x 60-360, y 240-480.
    fireEvent.pointerDown(screen.getByTestId("page-1"), { clientX: 200, clientY: 300, isPrimary: true, button: 0 });
    expect(arm).toHaveBeenCalledTimes(1);
    const s = source();
    expect(s).toMatchObject({ kind: "figure", paperId: 3, quote: "Figure 1: The robot." });
    await expect(s.drop({ notePaperId: 3, after: null, atStart: true })).resolves.toBe(true);
    expect(create.mock.calls[0]![0]).toMatchObject({
      view: "pdf",
      kind: "figure",
      hint_at_start: true,
      section_key: "2 Method",
      pieces: [{ page: 0, block_id: "/page/0/Figure/3", box: FIG.box, quote: "Figure 1: The robot." }],
    });
  });

  it("a drop on the Notes tab files at the chat's destination without opening a card", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    select();
    fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45, isPrimary: true, button: 0 });
    await expect(source().drop(null)).resolves.toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).not.toHaveProperty("hint_exact");
  });

  it("no drag off the selection, with the highlighter on, or with Box on", async () => {
    render(<Reader />);
    layOut();
    await waitFor(() => expect(listPaperBlocks).toHaveBeenCalledWith(3, 0));
    select();
    // Off the selection's lines (and no figure there).
    fireEvent.pointerDown(screen.getByTestId("s3"), { clientX: 60, clientY: 95, isPrimary: true, button: 0 });
    expect(arm).not.toHaveBeenCalled();
    act(() => void useMarksStore.setState({ penOn: true }));
    select();
    fireEvent.pointerDown(screen.getByTestId("s1"), { clientX: 60, clientY: 45, isPrimary: true, button: 0 });
    expect(arm).not.toHaveBeenCalled();
    act(() => void useMarksStore.setState({ penOn: false, boxOn: true }));
    fireEvent.pointerDown(screen.getByTestId("page-1"), { clientX: 200, clientY: 300, isPrimary: true, button: 0 });
    expect(arm).not.toHaveBeenCalled();
  });
});
