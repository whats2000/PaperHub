/** A mark on a PDF's own words put back from its quote block (ref-lost):
 * the strip, the guess and the handles over the page's text layer. */
import { afterEach, describe, expect, it, vi } from "vitest";

import { startPdfPutBack, type PdfPutBackHandle } from "@/lib/marks/pdfPutBack";
import type { Mark } from "@/types/notes";

const LABELS = {
  strip: {
    group: "編輯標記範圍",
    label: "方法 · 底線",
    cancel: "取消",
    confirm: "確認",
    found: "系統找到的最接近位置，請對照後確認",
    then: "當時標的字",
    now: "現在選到的字",
    tip: "拖曳兩端的圓點調整範圍（鍵盤：Tab 到圓點，用方向鍵）",
    none: "論文裡找不到相近的句子，請在論文上拖曳選字",
    stale: "",
  },
  picker: { start: "標記起點", end: "標記終點", startText: (w: string) => w, endText: (w: string) => w },
};
const MARK = {
  id: "mk_p",
  paper_content_id: 98,
  block_id: "b",
  kind: "text",
  style: "highlight",
  color: "blue",
  view: "pdf",
  pieces: [{ quote: "empathy as selfless care", page: 0 }],
  lang: null,
  source_ref: null,
  section_key: null,
  status: "ok",
  created_at: "",
  deleted_at: "lost",
} as Mark;

let handle: PdfPutBackHandle | null = null;
afterEach(() => {
  handle?.cancel();
  handle = null;
  document.body.innerHTML = "";
});

function page(text: string): HTMLElement {
  Range.prototype.getClientRects = () => [new DOMRect(10, 100, 200, 20)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 100, 200, 20);
  const el = document.createElement("div");
  el.setAttribute("data-page-number", "1");
  el.innerHTML = `<div class="textLayer"><span>${text}</span></div>`;
  document.body.appendChild(el);
  return el;
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>(".ph-rt-bar button")].find((b) => b.textContent === name)!;

describe("startPdfPutBack", () => {
  it("chooses the words on the page, puts the strip on the page, and 確認 hands over their range", async () => {
    const el = page("They saw empathy as selfless care and assistance to others.");
    const onCommit = vi.fn(() => Promise.resolve("moved" as const));
    const onEnd = vi.fn();
    handle = startPdfPutBack({ page: el, mark: MARK, color: "#33f", labels: LABELS, compare: true, onCommit, onEnd });
    expect(handle.words()).toBe("empathy as selfless care");
    expect(el.querySelector(".ph-rt-pdf .ph-rt")).not.toBeNull();
    expect(document.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(2);
    button("確認").click();
    await new Promise((r) => setTimeout(r, 0));
    const calls = onCommit.mock.calls as unknown as [Range][];
    expect(calls[0]![0].toString()).toBe("empathy as selfless care");
    expect(onEnd).toHaveBeenCalledWith("commit");
  });

  it("the knobs keep the paper's colours in the dark theme: the PDF page stays white", () => {
    document.documentElement.classList.add("dark");
    try {
      const el = page("They saw empathy as selfless care and assistance to others.");
      handle = startPdfPutBack({ page: el, mark: MARK, color: "#33f", labels: LABELS, compare: false, onCommit: vi.fn(), onEnd: vi.fn() });
      const layer = el.querySelector<HTMLElement>(".ph-rt-hd")!.parentElement!;
      expect(layer.style.getPropertyValue("--rt-hd")).toBe("#2f6be0");
      expect(layer.style.getPropertyValue("--rt-hd-ring")).toBe("#ffffff");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("nothing close: no guess, the strip asks for a drag, 確認 waits; Esc changes nothing", () => {
    const el = page("Keywords: long term care facility; nursing assistant.");
    const onCommit = vi.fn(() => Promise.resolve("moved" as const));
    const onEnd = vi.fn();
    handle = startPdfPutBack({ page: el, mark: { ...MARK, pieces: [{ quote: "完全不相干的一句話" }] }, color: "#33f", labels: LABELS, compare: true, onCommit, onEnd });
    expect(handle.words()).toBe("");
    expect(document.querySelector(".ph-rt-tip")!.textContent).toBe(LABELS.strip.none);
    expect(button("確認").disabled).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onEnd).toHaveBeenCalledWith("cancel");
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("startPdfPutBack when the mark changed elsewhere", () => {
  it("確認 answered `gone` ends it as cancelled, with nothing said", async () => {
    const el = page("They saw empathy as selfless care and assistance to others.");
    const onEnd = vi.fn();
    handle = startPdfPutBack({ page: el, mark: MARK, color: "#33f", labels: LABELS, compare: true, onCommit: () => Promise.resolve("gone"), onEnd });
    button("確認").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(onEnd).toHaveBeenCalledWith("cancel");
  });
});

describe("the strip and the guess stay in view while the pages above settle", () => {
  it("scrolls the reader to them, again when a page above grows; never after the user scrolls", async () => {
    vi.useFakeTimers();
    try {
      const reader = document.createElement("div");
      reader.style.overflowY = "auto";
      document.body.appendChild(reader);
      const el = page("They saw empathy as selfless care and assistance to others.");
      reader.appendChild(el);
      let top = 0;
      Object.defineProperty(reader, "scrollTop", {
        get: () => top,
        set: (v: number) => {
          top = Math.max(0, Math.round(v));
        },
        configurable: true,
      });
      const at = { y: 5000 };
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        if (this === reader) return new DOMRect(0, 0, 500, 600);
        if (this.closest(".ph-rt")) return new DOMRect(10, at.y - top, 300, 60);
        if (this.classList.contains("ph-rt-hd")) return new DOMRect(10, at.y + 70 - top, 10, 20);
        return new DOMRect(0, 0, 0, 0);
      });
      const inView = () => {
        const s = document.querySelector(".ph-rt-bar")!.getBoundingClientRect();
        return s.top >= 0 && s.bottom <= 600;
      };
      handle = startPdfPutBack({ page: el, mark: MARK, color: "#33f", labels: LABELS, compare: true, onCommit: vi.fn(), onEnd: vi.fn() });
      await vi.advanceTimersByTimeAsync(1500);
      expect(inView()).toBe(true);
      at.y += 3000;
      await vi.advanceTimersByTimeAsync(1500);
      expect(inView()).toBe(true);
      reader.dispatchEvent(new Event("wheel"));
      const theirs = top;
      at.y += 3000;
      await vi.advanceTimersByTimeAsync(1500);
      expect(top).toBe(theirs);
    } finally {
      handle?.cancel();
      handle = null;
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
