/** 取消 / Esc of a move: focus goes back to the control it started from,
 * even when the note drew that block anew meanwhile (live, note 463). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusBack, useTrManyStore } from "@/store/trMany";

const block = (id: string) => {
  const el = document.createElement("div");
  el.dataset.testid = `paper-ref-${id}`;
  el.innerHTML = `<button data-ref-action="move">Mark it again</button><button data-ref-action="source">Open</button>`;
  document.body.appendChild(el);
  return el;
};

// jsdom has no checkVisibility: here an element shows unless it sits in a [data-hidden] copy.
const proto = Element.prototype as unknown as { checkVisibility?: (this: Element) => boolean };
beforeEach(() => {
  proto.checkVisibility = function (this: Element) {
    return !this.closest("[data-hidden]");
  };
});

afterEach(() => {
  delete proto.checkVisibility;
  document.body.innerHTML = "";
  useTrManyStore.setState({ move: null });
});

describe("focusBack", () => {
  it("the control itself while it is on the page", () => {
    const from = block("b1").querySelector<HTMLElement>('[data-ref-action="source"]')!;
    useTrManyStore.getState().requestMove(3, "mk", from);
    expect(focusBack(useTrManyStore.getState().move!)).toBe(true);
    expect(document.activeElement).toBe(from);
  });

  it("the same control of the block drawn anew", () => {
    const old = block("b1");
    useTrManyStore.getState().requestMove(3, "mk", old.querySelector<HTMLElement>('[data-ref-action="move"]'));
    old.remove();
    const fresh = block("b1").querySelector<HTMLElement>('[data-ref-action="move"]')!;
    expect(focusBack(useTrManyStore.getState().move!)).toBe(true);
    expect(document.activeElement).toBe(fresh);
  });

  it("nothing to go back to", () => {
    const old = block("b1");
    useTrManyStore.getState().requestMove(3, "mk", old.querySelector<HTMLElement>("button"));
    old.remove();
    expect(focusBack(useTrManyStore.getState().move!)).toBe(false);
  });
});

describe("focusBack with the reader and the notes as tabs", () => {
  it("brings the notes tab back, then focuses the control once its tab is in front", async () => {
    const { useNotesPaneStore } = await import("@/store/notesPane");
    useNotesPaneStore.setState({ activeTab: "reader" });
    const pane = document.createElement("div");
    pane.id = "right-panel-pane-notes";
    pane.setAttribute("inert", "");
    document.body.appendChild(pane);
    const b = block("b1");
    pane.appendChild(b);
    const from = b.querySelector<HTMLElement>('[data-ref-action="move"]')!;
    useTrManyStore.getState().requestMove(3, "mk", from);
    expect(focusBack(useTrManyStore.getState().move!)).toBe(true);
    expect(useNotesPaneStore.getState().activeTab).toBe("notes");
    expect(document.activeElement).not.toBe(from);
    // The tab comes to the front (what RightPanel does for the active tab).
    pane.removeAttribute("inert");
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(from);
  });
});

describe("focusBack after a jump that opened another paper", () => {
  it("puts the paper it came from back in the reader, then focuses the control once its note shows it again", async () => {
    const { useCanvasStore } = await import("@/store/canvas");
    const openPaper = vi.fn();
    const requestReaderTab = vi.fn();
    useCanvasStore.setState({ openPaper, requestReaderTab } as never);
    const old = block("b1");
    const from = old.querySelector<HTMLElement>('[data-ref-action="move"]')!;
    useTrManyStore.getState().requestMove(99, "mk", from, null, { paperId: 98, view: "pdf" });
    // The jump opened paper 99: the pane shows its note, not this block.
    old.remove();
    expect(focusBack(useTrManyStore.getState().move!)).toBe(true);
    expect(openPaper).toHaveBeenCalledWith(98);
    expect(requestReaderTab).toHaveBeenCalledWith(98, "pdf");
    // Paper 98 back: its note shows the block again.
    const fresh = block("b1").querySelector<HTMLElement>('[data-ref-action="move"]')!;
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(fresh);
  });

  it("the same paper: nothing to put back, false when the control is gone", () => {
    const old = block("b1");
    useTrManyStore.getState().requestMove(98, "mk", old.querySelector<HTMLElement>("button"), null, null);
    old.remove();
    expect(focusBack(useTrManyStore.getState().move!)).toBe(false);
  });
});

describe("focusBack and a hidden copy of the block", () => {
  it("skips a copy that does not show (another editor of the same note) for the one that does", () => {
    const hidden = block("b1");
    hidden.setAttribute("data-hidden", "");
    const old = block("b1");
    useTrManyStore.getState().requestMove(3, "mk", old.querySelector<HTMLElement>('[data-ref-action="move"]'));
    old.remove();
    const shown = block("b1").querySelector<HTMLElement>('[data-ref-action="move"]')!;
    expect(focusBack(useTrManyStore.getState().move!)).toBe(true);
    expect(document.activeElement).toBe(shown);
  });
});

describe("focusBack after a jump to another paper, the button still showing", () => {
  it("still puts the paper it came from back (取消 changes nothing)", async () => {
    const { useCanvasStore } = await import("@/store/canvas");
    const openPaper = vi.fn();
    const requestReaderTab = vi.fn();
    useCanvasStore.setState({ openPaper, requestReaderTab } as never);
    const from = block("b1").querySelector<HTMLElement>('[data-ref-action="move"]')!;
    useTrManyStore.getState().requestMove(99, "mk", from, null, { paperId: 98, view: "html" });
    expect(focusBack(useTrManyStore.getState().move!)).toBe(true);
    expect(openPaper).toHaveBeenCalledWith(98);
    await new Promise((r) => setTimeout(r, 30));
    expect(document.activeElement).toBe(from);
  });
});
