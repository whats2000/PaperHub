/** 取消 / Esc of a move: focus goes back to the control it started from,
 * even when the note drew that block anew meanwhile (live, note 463). */
import { afterEach, describe, expect, it } from "vitest";

import { focusBack, useTrManyStore } from "@/store/trMany";

const block = (id: string) => {
  const el = document.createElement("div");
  el.dataset.testid = `paper-ref-${id}`;
  el.innerHTML = `<button data-ref-action="move">Mark it again</button><button data-ref-action="source">Open</button>`;
  document.body.appendChild(el);
  return el;
};

afterEach(() => {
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
