/** Moving a mark whose translated words are gone onto words of the new
 * translation, in the paper (board item tr-many). */
import { afterEach, describe, expect, it, vi } from "vitest";

import { startRetarget, type RetargetHandle, type RetargetOptions } from "@/lib/marks/retarget";
import type { Mark } from "@/types/notes";

const NEWTR = "目前最先進的機器人基礎模型，大多只使用短期歷史。雖然機器人較長期的推理可以交給外部記憶體處理，但長的上下文仍然重要。";
const LABELS = {
  was: "What you marked (Method · Underline):",
  hintSuggest: "suggest",
  hintOwn: "own",
  prev: "Previous sentence",
  next: "Next sentence",
  cancel: "Cancel",
  here: "Mark here",
  group: "Mark it on the new translation",
  loading: "Loading",
  unavailable: "Unavailable",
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

function makeDoc(withBox: boolean): Document {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const FrameRange = (frame.contentWindow as unknown as { Range: typeof Range }).Range;
  FrameRange.prototype.getClientRects = () => [new DOMRect(10, 100, 200, 20)] as unknown as DOMRectList;
  FrameRange.prototype.getBoundingClientRect = () => new DOMRect(10, 100, 200, 20);
  doc.body.innerHTML = `<p id="src">Most state-of-the-art robot models.</p>${
    withBox ? `<div class="ph-tr" data-ph-tr-key="h:4" data-ph-tr-state="ok" data-ph-tr-lang="繁體中文" data-open><div class="ph-tr-inner">${NEWTR}</div></div>` : ""
  }<p>Next.</p>`;
  return doc;
}

let handle: RetargetHandle | null = null;
const settle = () => new Promise((r) => setTimeout(r, 0));
async function start(doc: Document, over: Partial<RetargetOptions> = {}) {
  const box = doc.querySelector<HTMLElement>(".ph-tr")!;
  const opts: RetargetOptions = {
    source: doc.getElementById("src")!,
    mark,
    labels: LABELS,
    open: vi.fn(() => Promise.resolve({ box, opened: false })),
    close: vi.fn(),
    onCommit: vi.fn(() => Promise.resolve(true)),
    onEnd: vi.fn(),
    ...over,
  };
  handle = startRetarget(doc, opts);
  await settle();
  return opts;
}
const bar = (doc: Document) => doc.querySelector<HTMLElement>(".ph-rt-bar");
const button = (doc: Document, name: string) =>
  Array.from(doc.querySelectorAll<HTMLButtonElement>(".ph-rt-bar button")).find((b) => b.textContent === name)!;

afterEach(() => {
  handle?.cancel();
  handle = null;
  vi.restoreAllMocks();
  document.querySelectorAll("iframe").forEach((f) => f.remove());
});

describe("moving a mark onto the new translation", () => {
  it("shows what was marked above the translation and pre-selects the closest sentence, marking nothing yet", async () => {
    const doc = makeDoc(true);
    const o = await start(doc);
    const b = bar(doc)!;
    expect(b.closest(".ph-tr")).not.toBeNull();
    expect(b.closest("[data-ph-overlay]")).not.toBeNull();
    expect(b.textContent).toContain(LABELS.was);
    expect(b.textContent).toContain(mark.pieces[0]!.quote);
    expect(b.textContent).toContain("suggest");
    expect(handle!.words()).toBe("雖然機器人較長期的推理可以交給外部記憶體處理");
    expect(doc.querySelectorAll(".ph-rt-sug").length).toBeGreaterThan(0);
    expect(o.onCommit).not.toHaveBeenCalled();
  });

  it("steps to the next and previous sentence", async () => {
    const doc = makeDoc(true);
    await start(doc);
    const first = handle!.words();
    button(doc, "Next sentence").click();
    expect(handle!.words()).not.toBe(first);
    button(doc, "Previous sentence").click();
    expect(handle!.words()).toBe(first);
  });

  it("takes words selected in the translation instead", async () => {
    const doc = makeDoc(true);
    await start(doc);
    const text = Array.from(doc.querySelector(".ph-tr-inner")!.childNodes).find((n) => n.nodeType === 3) as Text;
    const at = NEWTR.indexOf("交給外部記憶體");
    const r = doc.createRange();
    r.setStart(text, at);
    r.setEnd(text, at + 7);
    doc.getSelection()!.removeAllRanges();
    doc.getSelection()!.addRange(r);
    doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(handle!.words()).toBe("交給外部記憶體");
    expect(bar(doc)!.textContent).toContain("own");
  });

  it("標在這裡 moves it onto those words: their place and context", async () => {
    const doc = makeDoc(true);
    const o = await start(doc);
    button(doc, "Mark here").click();
    await settle();
    const at = NEWTR.indexOf("雖然");
    expect(o.onCommit).toHaveBeenCalledWith({
      quote: "雖然機器人較長期的推理可以交給外部記憶體處理",
      tr_start: at,
      tr_end: at + 22,
      tr_prefix: NEWTR.slice(at - 16, at),
      tr_suffix: NEWTR.slice(at + 22, at + 38),
    });
    expect(o.onEnd).toHaveBeenCalledWith("commit");
    expect(o.close).not.toHaveBeenCalled();
    expect(bar(doc)?.closest("[data-state]")?.getAttribute("data-state")).toBe("closed");
  });

  it("Cancel or Esc changes nothing and closes a translation it opened", async () => {
    for (const how of ["button", "escape"] as const) {
      const doc = makeDoc(true);
      const box = doc.querySelector<HTMLElement>(".ph-tr")!;
      const o = await start(doc, { open: vi.fn(() => Promise.resolve({ box, opened: true })) });
      if (how === "button") button(doc, "Cancel").click();
      else doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      expect(o.onCommit).not.toHaveBeenCalled();
      expect(o.onEnd).toHaveBeenCalledWith("cancel");
      expect(o.close).toHaveBeenCalledWith(box);
      expect(doc.querySelectorAll(".ph-rt-sug")).toHaveLength(0);
      handle = null;
    }
  });

  it("a refused move stays open to try again", async () => {
    const doc = makeDoc(true);
    const o = await start(doc, { onCommit: vi.fn(() => Promise.resolve(false)) });
    button(doc, "Mark here").click();
    await settle();
    expect(o.onEnd).not.toHaveBeenCalled();
    expect(bar(doc)).not.toBeNull();
  });

  it("no translation to move it onto: ends at once", async () => {
    const doc = makeDoc(false);
    const o = await start(doc, { open: vi.fn(() => Promise.resolve(null)) });
    expect(o.onEnd).toHaveBeenCalledWith("cancel");
    expect(bar(doc)).toBeNull();
  });
});
