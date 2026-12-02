/** Several marks whose translated words are gone on one paragraph (board
 * item tr-many): one 文 N, its list, and the mark brought forward. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useHtmlMarks } from "@/components/canvas/useHtmlMarks";
import { chunkMap } from "@/lib/marks/anchor";
import { useTrWordsStore } from "@/lib/marks/trWords";
import { useCanvasStore } from "@/store/canvas";
import { useMarkNavStore } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
import { useTrManyStore } from "@/store/trMany";
import type { Mark } from "@/types/notes";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), message: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

const SOURCE = "We predict the agent pose ahead of time.";
const PAPER = `<h2>2 Method</h2><p><span id="phchunk-1"></span>${SOURCE}</p><p>Next.</p>`;
const LANG = "繁體中文";

function frameDoc(): Document {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.body.innerHTML = PAPER;
  const FrameRange = (frame.contentWindow as unknown as { Range: typeof Range }).Range;
  FrameRange.prototype.getClientRects = () => [new DOMRect(10, 40, 300, 16)] as unknown as DOMRectList;
  FrameRange.prototype.getBoundingClientRect = () => new DOMRect(10, 40, 300, 16);
  return doc;
}

const gone = (id: string, style: Mark["style"], color: string, quote: string): Mark => ({
  id,
  paper_content_id: 3,
  block_id: `b_${id}`,
  kind: "text",
  style,
  color,
  view: "html",
  pieces: [{ quote, orig: SOURCE, lang: LANG, source_ref: "h:1", chunk_start: 102, chunk_end: 102 }],
  lang: LANG,
  source_ref: "h:1",
  section_key: "2 Method",
  status: "translation_changed",
  created_at: "",
  deleted_at: null,
  note_id: 7,
  note_paper_id: 9,
});

function Host({ doc }: { doc: Document }) {
  return <div>{useHtmlMarks({ paperId: 3, doc, isDark: false })}</div>;
}

const groupEls = (doc: Document, id: string) => Array.from(doc.querySelectorAll<HTMLElement>(`.ph-mk[data-mark="${id}"]:not([data-leaving])`));

beforeEach(() => {
  useTrWordsStore.setState({ seen: {}, looked: {} });
  useTrManyStore.setState({ list: null, hovered: null, flashed: null, move: null });
  useMarkNavStore.setState({ card: null, hovered: null });
  useCanvasStore.setState({ readerView: null, readerTabRequest: null });
  useMarksStore.setState({
    marksByPaper: {
      3: [gone("a", "highlight", "green", "預測代理的姿態"), gone("b", "bar", "pink", "提前預測"), gone("c", "underline", "blue", "代理")],
    },
    chunksByPaper: { 3: chunkMap([{ id: 102, dom_id: "phchunk-1", section: "2 Method" }]) },
    colors: ["green", "pink", "blue"].map((color) => ({ color, name: color, visible: true })),
    loadPaper: vi.fn(() => Promise.resolve()),
    loadColors: vi.fn(() => Promise.resolve()),
  });
});
afterEach(() => document.querySelectorAll("iframe").forEach((f) => f.remove()));

describe("文 N and its list in the reader", () => {
  it("opens the list from 文; a row brings its mark forward; Enter opens its card, which keeps it forward", () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    const wen = doc.querySelectorAll<HTMLElement>(".ph-mk-tr:not([data-leaving])");
    expect(wen).toHaveLength(1);
    expect(wen[0]!.textContent).toBe("文3");
    act(() => void wen[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    fireEvent.mouseEnter(screen.getAllByRole("option")[1]!);
    expect(groupEls(doc, "a").every((el) => el.hasAttribute("data-back"))).toBe(true);
    expect(groupEls(doc, "b").some((el) => el.hasAttribute("data-back"))).toBe(false);
    fireEvent.click(screen.getAllByRole("option")[1]!);
    expect(useTrManyStore.getState().list).toBeNull();
    expect(useMarkNavStore.getState().card?.markId).toBe("b");
    expect(groupEls(doc, "c").every((el) => el.hasAttribute("data-back"))).toBe(true);
    act(() => useMarkNavStore.getState().closeCard());
    expect(doc.querySelectorAll("[data-back]")).toHaveLength(0);
  });

  it("a second press on 文, or a press elsewhere in the paper, closes it", () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    const wen = doc.querySelector<HTMLElement>(".ph-mk-tr")!;
    const press = () => act(() => void wen.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
    press();
    expect(useTrManyStore.getState().list).not.toBeNull();
    press();
    expect(useTrManyStore.getState().list).toBeNull();
    press();
    act(() => void doc.querySelectorAll("p")[1]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 300 })));
    expect(useTrManyStore.getState().list).toBeNull();
  });

  it("from a note: the mark is brought forward for a moment", () => {
    vi.useFakeTimers();
    const doc = frameDoc();
    render(<Host doc={doc} />);
    act(() => useTrManyStore.getState().flashForward("c"));
    expect(groupEls(doc, "a").every((el) => el.hasAttribute("data-back"))).toBe(true);
    act(() => void vi.advanceTimersByTime(1100));
    expect(doc.querySelectorAll("[data-back]")).toHaveLength(0);
    vi.useRealTimers();
  });
});
