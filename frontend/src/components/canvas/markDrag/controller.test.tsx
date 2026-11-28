/** Dragging a passage into a note (H5b.1 drag to note): springs on tabs,
 * drops where released, Escape flies back. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useChatStore } from "@/store/chat";
import { useMarkDestStore } from "@/store/markDest";
import { useNotesPaneStore } from "@/store/notesPane";
import { useNotesStore } from "@/store/notes";

import { armMarkDrag, cancelMarkDrag, SINK_MS, useMarkDragStore, type DragSource } from "./controller";
import { MarkDragLayer } from "./MarkDragLayer";

const box = (top: number, height = 20, left = 500, width = 300) =>
  ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

let hits: Array<[(x: number, y: number) => boolean, Element]> = [];

function setUpDom() {
  const host = document.createElement("div");
  host.setAttribute("data-test-host", "");
  document.body.appendChild(host);
  host.innerHTML = `
    <div role="tablist" data-notes-tabs>
      <button role="tab" id="n-tab-paper-3">RoboTTT</button>
      <button role="tab" id="n-tab-paper-4">LoRA</button>
    </div>
    <div data-note-pane-panel data-note-paper="3">
      <div class="bn-editor"><div class="bn-block-group">
        <div data-id="b1">one</div><div data-id="b2">two</div>
      </div></div>
    </div>`;
  const tab4 = document.getElementById("n-tab-paper-4")!;
  const panel = document.querySelector("[data-note-pane-panel]")!;
  const editor = document.querySelector(".bn-editor")!;
  const [b1, b2] = Array.from(document.querySelectorAll("[data-id]"));
  editor.getBoundingClientRect = () => box(100, 200);
  b1!.getBoundingClientRect = () => box(100, 20);
  b2!.getBoundingClientRect = () => box(130, 20);
  tab4.getBoundingClientRect = () => box(10, 20, 600, 80);
  hits = [
    [(x, y) => y < 40 && x >= 600, tab4],
    [(_x, y) => y >= 90 && y < 400, b1!],
  ];
  void panel;
  document.elementFromPoint = (x: number, y: number) => hits.find(([f]) => f(x, y))?.[1] ?? null;
  return { tab4 };
}

const pointer = (type: string, x: number, y: number) => new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });

function source(over: Partial<DragSource> = {}): DragSource & { drop: ReturnType<typeof vi.fn>; done: ReturnType<typeof vi.fn> } {
  return {
    kind: "text",
    paperId: 3,
    quote: "a passage from the paper",
    color: "green",
    sourceRect: () => box(500, 20, 100, 200),
    drop: vi.fn(() => Promise.resolve(true)),
    done: vi.fn(),
    ...over,
  } as never;
}

function start(s: DragSource) {
  const down = pointer("pointerdown", 150, 500);
  Object.defineProperty(down, "target", { value: document.body });
  armMarkDrag(s, down, null);
}

beforeEach(() => {
  vi.useFakeTimers();
  useMarkDragStore.setState({ drag: null, took: 0 });
  useNotesPaneStore.setState({ open: true, activeTab: "notes" });
  useMarkDestStore.setState({ byChat: {}, caretByChat: {} });
  useChatStore.setState({ activeSessionId: 1, sessions: [{ id: 1, backend_session_id: 101 }] as never, referencesBySession: {} });
  useNotesStore.setState({ notes: {}, byTarget: {}, lastCaret: {}, lastCaretOffset: {}, quoteTarget: null });
});
afterEach(() => {
  cancelMarkDrag();
  vi.useRealTimers();
  document.querySelectorAll("[data-test-host]").forEach((n) => n.remove());
});

describe("a drag from the reader", () => {
  it("starts only after 5px; a click alone is a click", () => {
    setUpDom();
    const s = source();
    start(s);
    document.dispatchEvent(pointer("pointermove", 152, 501));
    expect(useMarkDragStore.getState().drag).toBeNull();
    document.dispatchEvent(pointer("pointerup", 152, 501));
    expect(s.done).toHaveBeenCalledWith({ dropped: false, clicked: true });
    expect(s.drop).not.toHaveBeenCalled();
  });

  it("over a note: a drop line in the gap, and the drop lands there", () => {
    setUpDom();
    const s = source();
    start(s);
    document.dispatchEvent(pointer("pointermove", 520, 135));
    const d = useMarkDragStore.getState().drag!;
    expect(d.target).toMatchObject({ type: "note", notePaperId: 3, after: "b1", atStart: false });
    document.dispatchEvent(pointer("pointerup", 520, 135));
    act(() => void vi.advanceTimersByTime(SINK_MS + 30));
    expect(s.drop).toHaveBeenCalledWith({ notePaperId: 3, after: "b1", atStart: false, exact: true });
    // The ghost sinks into the line, then leaves.
    expect(useMarkDragStore.getState().drag?.phase).toBe("sink");
    act(() => void vi.advanceTimersByTime(1200));
    expect(useMarkDragStore.getState().drag).toBeNull();
  });

  it("a 0.5 s hover on another paper's notes tab springs it (as a click), the drag goes on", () => {
    const { tab4 } = setUpDom();
    const click = vi.fn();
    tab4.addEventListener("click", click);
    start(source());
    document.dispatchEvent(pointer("pointermove", 620, 20));
    expect(tab4.dataset.dragSpring).toBe("");
    act(() => void vi.advanceTimersByTime(499));
    expect(click).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(2));
    expect(click).toHaveBeenCalledTimes(1);
    expect(useMarkDragStore.getState().drag?.phase).toBe("drag");
  });

  it("a drop on a paper tab files it at that note's last edited place", () => {
    setUpDom();
    useNotesStore.setState({
      byTarget: { "paper:4": 20 },
      notes: {
        20: {
          note: { id: 20, target_kind: "paper", target_id: "4", title: "", revision: 1, updated_at: "" },
          blocks: [{ id: "q9", note_id: 20, parent_id: null, type: "paragraph", props: {}, content: [], text: "x", author: "user", section_key: null, changed_rev: 3 }],
          suggestions: [],
          comments: [],
          revision: 1,
        },
      },
    });
    const s = source();
    start(s);
    document.dispatchEvent(pointer("pointermove", 620, 20));
    document.dispatchEvent(pointer("pointerup", 620, 20));
    // The note opens (both panes switch) only once the ghost has sunk into
    // the tab and the tab has flashed: the switch would cut them short.
    expect(s.drop).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(SINK_MS + 30));
    expect(s.drop).toHaveBeenCalledWith({ notePaperId: 4, after: "q9" });
  });

  it("while dragging, the readers' frames let the pointer through (another paper's frame never swallows the drop)", () => {
    setUpDom();
    const s = source();
    start(s);
    expect(document.documentElement.hasAttribute("data-mark-dragging")).toBe(false);
    document.dispatchEvent(pointer("pointermove", 520, 135));
    expect(document.documentElement.hasAttribute("data-mark-dragging")).toBe(true);
    document.dispatchEvent(pointer("pointerup", 520, 135));
    expect(document.documentElement.hasAttribute("data-mark-dragging")).toBe(false);
  });

  it("Escape cancels: nothing saved, the ghost flies back to its source", () => {
    setUpDom();
    const s = source();
    start(s);
    document.dispatchEvent(pointer("pointermove", 520, 135));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(s.drop).not.toHaveBeenCalled();
    expect(s.done).toHaveBeenCalledWith({ dropped: false, clicked: false });
    const d = useMarkDragStore.getState().drag!;
    expect(d.phase).toBe("fly");
    expect(d.to).toEqual({ x: 200, y: 510 });
  });

  it("the ghost names the note and where it would land", () => {
    setUpDom();
    useChatStore.setState({
      referencesBySession: {
        101: [{ papers_id: 4, paper_content_id: 4, enabled: true, added_at: "", arxiv_id: null, title: "LoRA", year: null, kind: "arxiv", is_private: false }],
      },
    });
    render(<MarkDragLayer />);
    start(source());
    act(() => {
      document.dispatchEvent(pointer("pointermove", 620, 20));
    });
    expect(screen.getByText("To LoRA note · end of note · hold to open")).toBeTruthy();
  });

  it("side by side (no Reader | Notes tabs on screen), the hint never asks to hold on Notes", () => {
    setUpDom();
    const bar = document.createElement("div");
    bar.setAttribute("inert", "");
    bar.setAttribute("data-test-host", "");
    bar.innerHTML = `<button role="tab" id="right-panel-tab-reader">Reader</button><button role="tab" id="right-panel-tab-notes">Notes</button>`;
    document.body.appendChild(bar);
    useNotesPaneStore.setState({ activeTab: "reader" });
    render(<MarkDragLayer />);
    start(source());
    act(() => {
      document.dispatchEvent(pointer("pointermove", 150, 560));
    });
    expect(screen.getByText("Drop it in a note · Esc to cancel")).toBeTruthy();
  });

  it("near the window's right or bottom edge the ghost sits on the pointer's other side, inside the window", () => {
    setUpDom();
    render(<MarkDragLayer />);
    start(source());
    act(() => {
      document.dispatchEvent(pointer("pointermove", window.innerWidth - 20, window.innerHeight - 10));
    });
    const ghost = document.querySelector<HTMLElement>("[data-mark-drag-ghost]")!;
    expect(ghost.style.transform).toBe(
      `translate(calc(${window.innerWidth - 34}px - 100%), calc(${window.innerHeight - 24}px - 100%))`,
    );
    act(() => {
      document.dispatchEvent(pointer("pointermove", 150, 560));
    });
    expect(ghost.style.transform).toBe("translate(164px, 574px)");
  });

  it("a cancel whose source is no longer shown (another paper sprang in) flies back to the reader", () => {
    setUpDom();
    const body = document.createElement("div");
    body.setAttribute("data-reader-body", "");
    body.setAttribute("data-test-host", "");
    body.getBoundingClientRect = () => box(100, 600, 900, 600);
    document.body.appendChild(body);
    const s = source({ sourceRect: () => box(0, 0, 0, 0) });
    start(s);
    document.dispatchEvent(pointer("pointermove", 520, 135));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(useMarkDragStore.getState().drag!.to).toEqual({ x: 1200, y: 400 });
  });
});

