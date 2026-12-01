/** Follow keeps the note still while a restyle row is open, and goes on
 * after every way of closing it (board item mark-restyle). */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MarkRestylePopover } from "@/components/canvas/MarkRestylePopover";
import { MarkStylePill } from "@/components/canvas/MarkStylePill";
import { useCanvasStore } from "@/store/canvas";
import { useMarkRestyleStore } from "@/store/markRestyle";
import { useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

import { useFollowReading } from "./useFollowReading";

const blk = (id: string, section: string): NoteBlock => ({
  id, note_id: 7, parent_id: null, type: "paperQuote", props: { markId: `mk_${id}`, kind: "text", style: "wavy", color: "green", source: { section } },
  content: null, text: "", author: "user", section_key: null, changed_rev: 1,
});
const SECTIONS = ["1 Intro", "2 Method", "3 Results", "4 Limits"];

let scrolled: string[] = [];
let root: HTMLElement;
/** Where the pill is in its 400px-high note (jsdom lays nothing out). */
let pillTop = 100;

beforeEach(() => {
  scrolled = [];
  pillTop = 100;
  root = document.createElement("div");
  for (const id of ["a", "b", "c", "d"]) {
    const el = document.createElement("div");
    el.className = "bn-block-outer";
    el.dataset.id = id;
    el.scrollIntoView = () => void scrolled.push(id);
    root.appendChild(el);
  }
  useMarkRestyleStore.setState({ open: null });
  useNotesStore.setState({
    notes: {
      7: {
        note: {} as never,
        blocks: ["a", "b", "c", "d"].map((id, i) => blk(id, SECTIONS[i]!)),
        suggestions: [],
        comments: [],
        revision: 1,
      },
    },
    followOn: true,
    focusOn: false,
    activePart: {},
  });
  useCanvasStore.setState({ readingSection: { paperId: 3, heading: SECTIONS[0]!, within: [] } });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-mark-pill")) return new DOMRect(20, pillTop, 80, 18);
    if (this.getAttribute("data-testid") === "note-editor") return new DOMRect(0, 0, 600, 400);
    return new DOMRect(0, 0, 0, 0);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  useMarkRestyleStore.setState({ open: null });
  useCanvasStore.setState({ readingSection: null });
  useNotesStore.setState({ notes: {}, followOn: false, activePart: {} });
});

const LOOK = { kind: "text", style: "wavy", color: "green" } as const;
function Pane({ pills = ["mk_a"] }: { pills?: string[] }) {
  useFollowReading({ noteId: 7, paperId: 3, root });
  return (
    <>
      <div data-testid="note-editor" data-variant="pane">
        {pills.map((id) => (
          <MarkStylePill key={id} markId={id} look={LOOK} at="pane" blockId={id} />
        ))}
      </div>
      <button type="button">outside</button>
      <MarkRestylePopover />
    </>
  );
}
const read = (i: number) =>
  act(() => void useCanvasStore.setState({ readingSection: { paperId: 3, heading: SECTIONS[i]!, within: [] } }));
const pill = (id = "mk_a") => document.querySelector<HTMLElement>(`[data-mark-pill="${id}"]`)!;

describe("Follow and the restyle row", () => {
  const closings: [string, (rerender: (ui: React.ReactElement) => void) => void][] = [
    ["Escape", () => void fireEvent.keyDown(document.body, { key: "Escape" })],
    ["a press outside", () => void fireEvent.pointerDown(screen.getByText("outside"))],
    [
      "the pill again",
      () => {
        fireEvent.pointerDown(pill());
        fireEvent.click(pill(), { detail: 1 });
      },
    ],
    [
      "Tab past its end",
      () => {
        const none = screen.getByRole("button", { name: "No colour" });
        act(() => none.focus());
        fireEvent.keyDown(none, { key: "Tab" });
      },
    ],
    [
      "a press in the HTML paper",
      () => {
        const frame = document.createElement("iframe");
        document.body.appendChild(frame);
        const spy = vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
        act(() => void window.dispatchEvent(new Event("blur")));
        spy.mockRestore();
        frame.remove();
      },
    ],
    ["its pill scrolled out of view", () => void (pillTop = -500)],
    ["its pill gone (another note or tab)", (rerender) => rerender(<Pane pills={[]} />)],
  ];

  it.each(closings)("still while open; after %s it follows the next section", async (_how, close) => {
    const { rerender } = render(<Pane />);
    expect(scrolled).toEqual(["a"]);
    fireEvent.click(pill(), { detail: 1 });
    expect(useMarkRestyleStore.getState().open).not.toBeNull();
    read(1);
    read(2);
    expect(scrolled).toEqual(["a"]);
    expect(useNotesStore.getState().activePart[7]).toBe("start");
    close(rerender);
    await waitFor(() => expect(useMarkRestyleStore.getState().open).toBeNull());
    // Closing does not itself move the note ...
    expect(scrolled).toEqual(["a"]);
    // ... the reader going on does.
    read(3);
    expect(scrolled).toEqual(["a", "d"]);
    expect(useNotesStore.getState().activePart[7]).toBe("d");
  });

  it("stays still when another pill's row opens, until that one closes too", () => {
    render(<Pane pills={["mk_a", "mk_b"]} />);
    fireEvent.click(pill("mk_a"), { detail: 1 });
    fireEvent.pointerDown(pill("mk_b"));
    fireEvent.click(pill("mk_b"), { detail: 1 });
    read(1);
    expect(scrolled).toEqual(["a"]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    read(2);
    expect(scrolled).toEqual(["a", "c"]);
  });
});
