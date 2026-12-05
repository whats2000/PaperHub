/** Putting a mark whose translated words are gone onto words of the new
 * translation, in the paper (board item tr-many, v6). */
import { afterEach, describe, expect, it, vi } from "vitest";

import { startRetarget, type RetargetHandle, type RetargetOptions } from "@/lib/marks/retarget";
import type { Mark } from "@/types/notes";

const NEWTR = "目前最先進的機器人基礎模型，大多只使用短期歷史。雖然機器人較長期的推理可以交給外部記憶體處理，但長的上下文仍然重要。";
const NEWER = "當前最先進的機器人基礎模型，多半只用短歷史。機器人較長期的推理雖可交由外部記憶庫處理，但長上下文依然重要。";
const LABELS: RetargetOptions["labels"] = {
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
    stale: "譯文剛又更新，已改到新版裡最接近的位置",
  },
  picker: {
    start: "標記起點",
    end: "標記終點",
    startText: (w) => `從「${w}…」開始`,
    endText: (w, n) => `到「…${w}」結束，共 ${n} 字`,
  },
};

const mark: Mark = {
  id: "mk",
  paper_content_id: 3,
  block_id: "b",
  kind: "text",
  style: "underline",
  color: "blue",
  view: "html",
  pieces: [{ quote: "機器人學中的較長遠推理可以委託給外部記憶庫" }],
  lang: "繁體中文",
  source_ref: "h:4",
  section_key: null,
  status: "translation_changed",
  created_at: "",
  deleted_at: null,
};

function makeDoc(): Document {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const FrameRange = (frame.contentWindow as unknown as { Range: typeof Range }).Range;
  FrameRange.prototype.getClientRects = () => [new DOMRect(10, 100, 200, 20)] as unknown as DOMRectList;
  FrameRange.prototype.getBoundingClientRect = () => new DOMRect(10, 100, 200, 20);
  doc.body.innerHTML = `<p id="src">Most state-of-the-art robot models.</p><div class="ph-tr" data-ph-tr-key="h:4" data-ph-tr-state="ok" data-ph-tr-lang="繁體中文" data-open><div class="ph-tr-inner">${NEWTR}</div></div><p>Next.</p>`;
  return doc;
}

let handle: RetargetHandle | null = null;
const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function start(doc: Document, over: Partial<RetargetOptions> = {}) {
  const box = doc.querySelector<HTMLElement>(".ph-tr")!;
  const opts: RetargetOptions = {
    source: doc.getElementById("src")!,
    mark,
    color: "#2f6fe0",
    handle: { color: "#2563eb", ring: "#fff" },
    labels: LABELS,
    open: vi.fn(() => Promise.resolve(box)),
    refresh: vi.fn(() => Promise.resolve(false)),
    onCommit: vi.fn(() => Promise.resolve("moved" as const)),
    onEnd: vi.fn(),
    compare: true,
    ...over,
  };
  handle = startRetarget(doc, opts);
  await settle();
  return opts;
}
const strip = (doc: Document) => doc.querySelector<HTMLElement>(".ph-rt-bar");
const button = (doc: Document, name: string) =>
  Array.from(doc.querySelectorAll<HTMLButtonElement>(".ph-rt-bar button")).find((b) => b.textContent === name)!;

afterEach(() => {
  handle?.cancel();
  handle = null;
  vi.restoreAllMocks();
  document.querySelectorAll("iframe").forEach((f) => f.remove());
});

describe("putting a changed mark on the new translation", () => {
  it("shows the strip over the translation: label, 取消 確認, the words marked then beside the words chosen now, the handle tip", async () => {
    const doc = makeDoc();
    await start(doc);
    const s = strip(doc)!;
    expect(doc.querySelector(".ph-tr-inner")!.firstElementChild!.classList.contains("ph-rt")).toBe(true);
    expect(s.textContent).toContain("方法 · 底線");
    const cmp = s.querySelector(".ph-rt-cmp")!;
    expect(cmp.textContent).toContain("當時標的字機器人學中的較長遠推理可以委託給外部記憶庫".slice(0, 5));
    expect(cmp.querySelectorAll("p")[0]!.textContent).toBe("機器人學中的較長遠推理可以委託給外部記憶庫");
    // The closest words chosen: compared, the differences marked.
    expect(cmp.querySelectorAll("p")[1]!.textContent).toBe("雖然機器人較長期的推理可以交給外部記憶體處理");
    expect(cmp.querySelectorAll("ins, del").length).toBeGreaterThan(0);
    expect(s.querySelector(".ph-rt-tip")!.textContent).toBe(LABELS.strip.tip);
    expect(button(doc, "確認").disabled).toBe(false);
  });

  it("chooses the closest clauses, with a handle at each end", async () => {
    const doc = makeDoc();
    await start(doc);
    expect(handle!.words()).toBe("雖然機器人較長期的推理可以交給外部記憶體處理");
    const hs = doc.querySelectorAll(".ph-rt-hd[data-on]");
    expect(hs.length).toBe(2);
    expect(hs[0]!.getAttribute("aria-label")).toBe("標記起點");
  });

  it("a lost reference whose words are still there: exactly those words", async () => {
    const doc = makeDoc();
    await start(doc, { mark: { ...mark, status: "ok", pieces: [{ quote: "但長的上下文仍然重要。" }] } });
    expect(handle!.words()).toBe("但長的上下文仍然重要。");
    expect(button(doc, "確認").disabled).toBe(false);
  });

  it("nothing close: no guess, no handles, the strip asks for a drag and 確認 waits", async () => {
    const doc = makeDoc();
    await start(doc, { mark: { ...mark, pieces: [{ quote: "完全不相干的一句話" }] } });
    expect(handle!.words()).toBe("");
    expect(doc.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(0);
    const tip = strip(doc)!.querySelector(".ph-rt-tip")!;
    expect(tip.textContent).toBe(LABELS.strip.none);
    expect(tip.classList.contains("ph-rt-none")).toBe(true);
    expect(button(doc, "確認").disabled).toBe(true);
  });

  it("Esc in the app (focus still on the button it started from) ends it too; typing in a field keeps it", async () => {
    const doc = makeDoc();
    const opts = await start(doc, { mark: { ...mark, pieces: [{ quote: "完全不相干的一句話" }] } });
    const field = document.createElement("textarea");
    document.body.appendChild(field);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(opts.onEnd).not.toHaveBeenCalled();
    field.remove();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(opts.onEnd).toHaveBeenCalledWith("cancel");
  });

  it("starts from the words it is on now (改標別的字)", async () => {
    const doc = makeDoc();
    const on: Mark = {
      ...mark,
      status: "ok",
      pieces: [{ quote: mark.pieces[0]!.quote, tr_now: { quote: "外部記憶體", tr_start: 33, tr_end: 38, tr_prefix: "", tr_suffix: "" } }],
    };
    await start(doc, { mark: on });
    expect(handle!.words()).toBe("外部記憶體");
  });

  it("確認 saves the chosen words with their place and context, then ends", async () => {
    const doc = makeDoc();
    const o = await start(doc);
    button(doc, "確認").click();
    await settle();
    const q = "雖然機器人較長期的推理可以交給外部記憶體處理";
    const at = NEWTR.indexOf(q);
    expect(o.onCommit).toHaveBeenCalledWith({
      quote: q,
      tr_start: at,
      tr_end: at + q.length,
      tr_prefix: NEWTR.slice(at - 16, at),
      tr_suffix: NEWTR.slice(at + q.length, at + q.length + 16),
    });
    expect(o.onEnd).toHaveBeenCalledWith("commit");
  });

  it("取消 and Esc change nothing, and leave the translation on", async () => {
    const doc = makeDoc();
    const o = await start(doc);
    button(doc, "取消").click();
    expect(o.onCommit).not.toHaveBeenCalled();
    expect(o.onEnd).toHaveBeenCalledWith("cancel");
    expect(doc.querySelector(".ph-tr")!.isConnected).toBe(true);

    const doc2 = makeDoc();
    const o2 = await start(doc2);
    doc2.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(o2.onCommit).not.toHaveBeenCalled();
    expect(o2.onEnd).toHaveBeenCalledWith("cancel");
    expect(doc2.querySelector(".ph-tr")!.hasAttribute("data-ph-tr-leaving")).toBe(false);
  });

  it("the translation just changed: nothing saved, the yellow line, the newest text, the closest place to the words chosen", async () => {
    const doc = makeDoc();
    const refresh = vi.fn((box: HTMLElement) => {
      box.querySelector(".ph-tr-inner")!.replaceChildren(doc.createTextNode(NEWER));
      return Promise.resolve(true);
    });
    const onCommit = vi.fn().mockResolvedValueOnce("stale").mockResolvedValueOnce("moved");
    const o = await start(doc, { refresh, onCommit });
    button(doc, "確認").click();
    await settle(40);
    expect(refresh).toHaveBeenCalled();
    expect(o.onEnd).not.toHaveBeenCalled();
    expect(doc.querySelector(".ph-rt-stw")!.getAttribute("data-state")).not.toBe("closed");
    expect(doc.querySelector(".ph-tr-inner")!.firstElementChild!.classList.contains("ph-rt")).toBe(true);
    expect(handle!.words()).toBe("機器人較長期的推理雖可交由外部記憶庫處理");
    button(doc, "確認").click();
    await settle();
    expect(onCommit).toHaveBeenLastCalledWith(expect.objectContaining({ quote: "機器人較長期的推理雖可交由外部記憶庫處理" }));
    expect(o.onEnd).toHaveBeenCalledWith("commit");
  });

  it("ends quietly when there is no translation to put it on", async () => {
    const doc = makeDoc();
    const o = await start(doc, { open: vi.fn(() => Promise.resolve(null)) });
    expect(strip(doc)).toBeNull();
    expect(o.onEnd).toHaveBeenCalledWith("cancel");
  });

  it("draws the guess and the handles in layers the reader's lazy layout doesn't clip", async () => {
    const doc = makeDoc();
    await start(doc);
    const layers = Array.from(doc.querySelectorAll<HTMLElement>(".ph-rt-layer"));
    expect(layers).toHaveLength(2);
    expect(doc.querySelector(".ph-rt-layer .ph-rt-pre")).not.toBeNull();
    expect(doc.querySelectorAll(".ph-rt-layer .ph-rt-hd[data-on]")).toHaveLength(2);
    // The paper puts `content-visibility: auto` on every top-level block:
    // a 0x0 layer under it paints nothing unless it opts out.
    expect(doc.getElementById("ph-rt-style")!.textContent).toMatch(/\.ph-rt-layer \{[^}]*content-visibility: visible; contain-intrinsic-size: none;/);
  });

  it("確認 leaves the translation on", async () => {
    const doc = makeDoc();
    const o = await start(doc);
    button(doc, "確認").click();
    await settle();
    expect(o.onEnd).toHaveBeenCalledWith("commit");
    expect(doc.querySelector(".ph-tr")!.hasAttribute("data-ph-tr-leaving")).toBe(false);
  });
});


describe("putting a mark back on the paper's own words (ref-lost)", () => {
  const PARA = "Most models use short context. In contrast, context length scales language models.";
  const onPaper = (quote: string): Mark => ({ ...mark, lang: null, source_ref: null, status: "ok", pieces: [{ quote }] });
  function paperDoc(): Document {
    const doc = makeDoc();
    doc.body.innerHTML = `<p id="src">${PARA}</p><p>Next.</p>`;
    return doc;
  }

  it("the strip goes above the paragraph; the exact words are chosen and 確認 saves their place in its text", async () => {
    const doc = paperDoc();
    const src = doc.getElementById("src")!;
    const opts = await start(doc, { mark: onPaper("context length scales"), onPaper: true, open: vi.fn(() => Promise.resolve(src)) });
    expect(src.previousElementSibling?.classList.contains("ph-rt")).toBe(true);
    expect(handle!.words()).toBe("context length scales");
    button(doc, "確認").click();
    await settle();
    const at = PARA.indexOf("context length scales");
    expect(opts.onCommit).toHaveBeenCalledWith(expect.objectContaining({ quote: "context length scales", tr_start: at, tr_end: at + 21 }));
  });

  it("nothing close in the paragraph: no guess, the strip asks for a drag", async () => {
    const doc = paperDoc();
    const src = doc.getElementById("src")!;
    await start(doc, { mark: onPaper("完全不相干的一句話"), onPaper: true, open: vi.fn(() => Promise.resolve(src)) });
    expect(handle!.words()).toBe("");
    expect(button(doc, "確認").disabled).toBe(true);
  });
});

describe("a move the server finds stale (the mark or its block changed elsewhere)", () => {
  it("ends it as cancelled; it is not offered again", async () => {
    const doc = makeDoc();
    const opts = await start(doc, { onCommit: vi.fn(() => Promise.resolve("gone" as const)) });
    button(doc, "確認").click();
    await settle();
    expect(opts.onEnd).toHaveBeenCalledWith("cancel");
    expect(opts.refresh).not.toHaveBeenCalled();
  });
});

describe("the strip and the guess stay in view while the page above them loads", () => {
  /** A fake layout: the paragraph sits `para.y` down the page; the strip
   * just under it (at the top of its translation), the start handle on the
   * guessed words below that. On screen: minus the scroll. */
  function laidOut(doc: Document) {
    const win = doc.defaultView!;
    const root = (doc.scrollingElement ?? doc.documentElement) as HTMLElement;
    let top = 0;
    Object.defineProperty(root, "scrollTop", {
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.round(v));
      },
      configurable: true,
    });
    Object.defineProperty(win, "innerHeight", { value: 600, configurable: true });
    const para = { y: 4000 };
    const at = (el: Element): number | null => {
      if (el.id === "src") return para.y;
      if (el.closest(".ph-rt")) return para.y + 40;
      if (el.classList.contains("ph-rt-hd")) return para.y + 110;
      return null;
    };
    vi.spyOn(win.Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const y = at(this);
      return y === null ? new DOMRect(0, 0, 0, 0) : new DOMRect(10, y - top, 300, 20);
    });
    const inView = (sel: string) => {
      const r = doc.querySelector(sel)!.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= 600;
    };
    return { para, inView, scrollTop: () => top };
  }

  it("scrolls to them, and again when content is inserted above after the jump; never after the user scrolls", async () => {
    vi.useFakeTimers();
    try {
      const doc = makeDoc();
      const box = doc.querySelector<HTMLElement>(".ph-tr")!;
      const L = laidOut(doc);
      handle = startRetarget(doc, {
        source: doc.getElementById("src")!,
        mark,
        color: "#2f6fe0",
        handle: { color: "#2563eb", ring: "#fff" },
        labels: LABELS,
        open: () => Promise.resolve(box),
        refresh: () => Promise.resolve(false),
        onCommit: () => Promise.resolve("moved" as const),
        onEnd: () => undefined,
        compare: true,
      });
      await vi.advanceTimersByTimeAsync(1500);
      expect(L.inView(".ph-rt-bar")).toBe(true);
      expect(L.inView('.ph-rt-hd[data-end="start"]')).toBe(true);
      // Earlier paragraphs' translations arrive above: 2500 px more.
      L.para.y += 2500;
      await vi.advanceTimersByTimeAsync(1500);
      expect(L.inView(".ph-rt-bar")).toBe(true);
      expect(L.inView('.ph-rt-hd[data-end="start"]')).toBe(true);
      // The user scrolls: that wins from now on.
      doc.dispatchEvent(new Event("wheel"));
      const theirs = L.scrollTop();
      L.para.y += 2500;
      await vi.advanceTimersByTimeAsync(1500);
      expect(L.scrollTop()).toBe(theirs);
    } finally {
      handle?.cancel();
      handle = null;
      vi.useRealTimers();
    }
  });
});

describe("a clicked mark's quiet knobs (board item tr-replace)", () => {
  const ok: Mark = { ...mark, status: "ok", pieces: [{ quote: "但長的上下文仍然重要。" }] };

  it("only faint knobs: no strip, no Esc of its own, until a knob is dragged; then the same strip, onWake once", async () => {
    const doc = makeDoc();
    const onWake = vi.fn();
    const opts = await start(doc, { mark: ok, compare: false, quiet: { onWake } });
    await settle(30);
    expect(strip(doc)).toBeNull();
    const knobs = doc.querySelectorAll<HTMLElement>(".ph-rt-hd[data-on]");
    expect(knobs.length).toBe(2);
    expect(knobs[0]!.hasAttribute("data-quiet")).toBe(true);
    // Esc is the page's (it closes the note card), not this.
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(opts.onEnd).not.toHaveBeenCalled();
    // A real drag of the end knob: the edit starts where the user is.
    const he = knobs[1]!;
    he.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 210, clientY: 130, bubbles: true }));
    he.dispatchEvent(new PointerEvent("pointermove", { clientX: 230, clientY: 130, bubbles: true }));
    he.dispatchEvent(new PointerEvent("pointermove", { clientX: 240, clientY: 130, bubbles: true }));
    expect(onWake).toHaveBeenCalledTimes(1);
    expect(strip(doc)).not.toBeNull();
    expect(strip(doc)!.querySelector(".ph-rt-cmp")).toBeNull();
    expect(he.hasAttribute("data-quiet")).toBe(false);
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(opts.onEnd).toHaveBeenCalledWith("cancel");
  });

  it("steps aside while the user types (setHidden) and comes back when the pointer nears an end", async () => {
    const doc = makeDoc();
    await start(doc, { mark: ok, compare: false, quiet: { onWake: vi.fn() } });
    await settle(30);
    handle!.setHidden(true);
    expect(doc.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(0);
    // Far away: still hidden.
    doc.dispatchEvent(new PointerEvent("pointermove", { clientX: 600, clientY: 600, bubbles: true }));
    expect(doc.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(0);
    const hs = doc.querySelector<HTMLElement>('.ph-rt-hd[data-end="start"]')!;
    hs.getBoundingClientRect = () => new DOMRect(-2, 76, 24, 24);
    doc.dispatchEvent(new PointerEvent("pointermove", { clientX: 5, clientY: 70, bubbles: true }));
    expect(doc.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(2);
  });

  it("with nothing to hold, it quietly shows nothing", async () => {
    const doc = makeDoc();
    const opts = await start(doc, { mark: { ...ok, pieces: [{ quote: "完全不相干的一句話" }] }, compare: false, quiet: { onWake: vi.fn() } });
    expect(doc.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(0);
    expect(strip(doc)).toBeNull();
    expect(opts.onEnd).toHaveBeenCalledWith("cancel");
  });
});
