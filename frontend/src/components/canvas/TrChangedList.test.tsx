import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TrChangedList } from "@/components/canvas/TrChangedList";
import { placeList, type ListAnchor } from "@/lib/marks/trList";
import type { Mark } from "@/types/notes";

const mark = (id: string, style: Mark["style"], color: string, quote: string): Mark => ({
  id,
  paper_content_id: 99,
  block_id: `b_${id}`,
  kind: "text",
  style,
  color,
  view: "html",
  pieces: [{ quote, lang: "繁體中文", source_ref: "h:4" }],
  lang: "繁體中文",
  source_ref: "h:4",
  section_key: "Introduction",
  status: "translation_changed",
  created_at: "",
  deleted_at: null,
});
const LONG = "我們該如何建構能夠學習並利用任意長上下文的視動態策略？".repeat(3);
const MARKS = [mark("a", "highlight", "green", "上下文長度已成為大型語言模型的重要擴展軸心。"), mark("b", "bar", "pink", LONG), mark("c", "underline", "blue", "機器人學中的較長遠推理")];
const ANCHOR: ListAnchor = {
  marker: { left: 560, right: 580, top: 446, bottom: 464 },
  paragraph: { left: 30, right: 548, top: 444, bottom: 634 },
  viewport: { left: 20, right: 600, top: 90, bottom: 1000 },
};

function setup(over: Partial<React.ComponentProps<typeof TrChangedList>> = {}) {
  const props = {
    open: true,
    marks: MARKS,
    keyboard: false,
    anchor: () => ANCHOR,
    subscribe: () => () => undefined,
    onOpen: vi.fn(),
    onHover: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  const r = render(<TrChangedList {...props} />);
  return { ...props, ...r };
}

describe("the list of a paragraph's changed marks", () => {
  it("says what happened and names each mark: its style, label · style, the full words marked", () => {
    setup();
    const list = screen.getByTestId("tr-many-list");
    expect(list.textContent).toContain("shown on the whole original paragraph for now, not on the sentence you marked");
    const rows = screen.getAllByRole("option");
    expect(rows).toHaveLength(3);
    expect(rows[1]!.textContent).toContain("Bar");
    expect(rows[1]!.textContent).toContain(LONG);
    expect(rows.map((r) => r.querySelector("[data-glyph]")!.getAttribute("data-glyph"))).toEqual(["highlight", "bar", "underline"]);
  });

  it("sits under the paragraph, or beside 文 when there is no room, and closes once 文 is out of view", () => {
    expect(placeList(ANCHOR, 200)).toMatchObject({ top: 642, left: 220 });
    const low = { ...ANCHOR, paragraph: { ...ANCHOR.paragraph, bottom: 900 } };
    expect(placeList(low, 200)!.top).toBe(470);
    expect(placeList({ ...ANCHOR, marker: { ...ANCHOR.marker, top: 40, bottom: 58 } }, 200)).toBeNull();
    const narrow = { ...ANCHOR, viewport: { ...ANCHOR.viewport, left: 0, right: 400 }, marker: { left: 372, right: 392, top: 420, bottom: 438 } };
    const p = placeList(narrow, 200)!;
    expect(p.left).toBeGreaterThanOrEqual(12);
    expect(p.left + p.width).toBeLessThanOrEqual(388);
  });

  it("is moved with the keyboard: ↓ ↑ Home End; Enter opens, Esc goes back to 文, Tab closes", () => {
    const { onOpen, onClose, onHover } = setup({ keyboard: true });
    const rows = screen.getAllByRole("option");
    expect(document.activeElement).toBe(rows[0]);
    const list = screen.getByTestId("tr-many-list");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    expect(onHover).toHaveBeenLastCalledWith("b");
    fireEvent.keyDown(list, { key: "End" });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(list, { key: "Home" });
    fireEvent.keyDown(list, { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.click(rows[2]!);
    expect(onOpen).toHaveBeenCalledWith("c");
    fireEvent.keyDown(list, { key: "Escape" });
    expect(onClose).toHaveBeenLastCalledWith({ back: true });
    fireEvent.keyDown(list, { key: "Tab" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("Esc with the focus elsewhere in the app goes back to 文 too", () => {
    const { onClose } = setup();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith({ back: true });
  });

  it("brings the mark under the pointer forward, and lets go when the pointer leaves", () => {
    const { onHover } = setup();
    fireEvent.mouseEnter(screen.getAllByRole("option")[1]!);
    expect(onHover).toHaveBeenLastCalledWith("b");
    fireEvent.mouseLeave(screen.getByRole("listbox"));
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("closes on a press outside it, and shrinks back before it goes", () => {
    vi.useFakeTimers();
    const { onClose, rerender, ...p } = setup();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledWith({ back: false });
    rerender(<TrChangedList {...p} onClose={onClose} open={false} />);
    expect(screen.getByTestId("tr-many-list").dataset.state).toBe("closed");
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByTestId("tr-many-list")).toBeNull();
    vi.useRealTimers();
  });

  it("follows the reader: placed again when it scrolls", () => {
    let move = () => undefined as void;
    let a = ANCHOR;
    setup({ anchor: () => a, subscribe: (fn) => ((move = fn), () => undefined) });
    const top = screen.getByTestId("tr-many-list").style.top;
    a = { ...ANCHOR, paragraph: { ...ANCHOR.paragraph, bottom: 600 } };
    act(() => move());
    expect(screen.getByTestId("tr-many-list").style.top).not.toBe(top);
  });
});
