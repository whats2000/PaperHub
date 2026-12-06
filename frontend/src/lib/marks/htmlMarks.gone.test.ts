/** A mark on a translation whose words are gone is not drawn on the paper
 * at all, nor its 文 (board item tr-many v6, replacing `tr-original`): its
 * note block says so and offers to put it on words of the new translation. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { chunkMap } from "@/lib/marks/anchor";
import { attachHtmlMarks, type HtmlMarksHandle, type HtmlMarksOptions } from "@/lib/marks/htmlMarks";
import { useTrWordsStore, wordsGone, wordsState } from "@/lib/marks/trWords";
import type { Mark, MarkColorInfo } from "@/types/notes";

const LANG = "繁體中文";
const SOURCE = "We predict the agent pose ahead of time.";
const TRANSLATED = "我們提前預測代理的姿態。";
const NEW = "全新的翻譯。";
const CHUNKS = chunkMap([{ id: 102, dom_id: "phchunk-2", section: "2 Method" }]);
const COLORS: MarkColorInfo[] = ["green", "blue", "purple"].map((color) => ({ color, name: color, visible: true }));

const boxHtml = (text: string, state = "ok", lang = LANG) =>
  `<div class="ph-tr" data-ph-tr-key="h:3" data-ph-tr-state="${state}" data-ph-tr-lang="${lang}"><div class="ph-tr-inner">${text}</div></div>`;

/** The paragraph takes two lines, at 40 and 64; its translation is at 100. */
function makeDoc(box = ""): Document {
  const doc = document.implementation.createHTMLDocument("paper");
  doc.body.innerHTML = `<p id="p1">Robots learn.</p><p id="p2"><span id="phchunk-2"></span>We predict the <a id="link" href="#ref">agent</a> pose ahead of time.</p>${box}`;
  return doc;
}

function trMark(id = "mt", over: Partial<Mark> = {}, quote = "預測代理的姿態"): Mark {
  return {
    id,
    paper_content_id: 3,
    block_id: `b_${id}`,
    kind: "text",
    style: "highlight",
    color: "purple",
    view: "html",
    pieces: [{ quote, orig: SOURCE, lang: LANG, source_ref: "h:3", chunk_start: 102, chunk_end: 102 }],
    lang: LANG,
    source_ref: "h:3",
    section_key: null,
    status: "ok",
    created_at: "2026-11-17T00:00:00Z",
    deleted_at: null,
    ...over,
  };
}
const gone = (id = "mt", over: Partial<Mark> = {}) => trMark(id, { status: "translation_changed", ...over });

let handles: HtmlMarksHandle[] = [];
function attach(doc: Document, over: Partial<HtmlMarksOptions> = {}): HtmlMarksHandle {
  const h = attachHtmlMarks(doc, {
    marks: [gone()],
    colors: COLORS,
    chunks: CHUNKS,
    visible: true,
    focusIds: null,
    dark: false,
    translation: null,
    ...over,
  });
  handles.push(h);
  return h;
}
const drawn = (doc: Document, id = "mt") =>
  Array.from(doc.querySelectorAll<HTMLElement>(`.ph-mk[data-mark="${id}"]:not([data-leaving])`));
const marker = (doc: Document, id = "mt") =>
  doc.querySelector<HTMLElement>(`.ph-mk-tr[data-mark="${id}"]:not([data-leaving])`);
const box = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width, el.style.height].map(Number.parseFloat);

let rects: MockInstance<(this: Range) => DOMRectList>;
beforeEach(() => {
  useTrWordsStore.setState({ seen: {}, looked: {} });
  rects = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
    const el = this.startContainer.nodeType === 1 ? (this.startContainer as Element) : this.startContainer.parentElement;
    if (el?.closest(".ph-tr")) return [new DOMRect(50, 100, 60, 20)] as unknown as DOMRectList;
    if (this.toString() === SOURCE) {
      return [new DOMRect(50, 40, 300, 20), new DOMRect(50, 64, 200, 20)] as unknown as DOMRectList;
    }
    return [new DOMRect(50, 40, 40, 20)] as unknown as DOMRectList;
  });
});
afterEach(() => {
  handles.forEach((h) => h.detach());
  handles = [];
  rects.mockRestore();
  vi.useRealTimers();
});

describe("a mark whose translated words are gone", () => {
  it("is not drawn on the paper, nor its 文, whatever translation shows", () => {
    for (const [html, translation] of [
      ["", null],
      [boxHtml("別の言語", "ok", "日本語"), "日本語"],
      [boxHtml("", "pending"), LANG],
      [boxHtml("", "unavailable"), LANG],
      [boxHtml(NEW), LANG],
    ] as const) {
      const doc = makeDoc(html);
      const h = attach(doc, { translation });
      expect(drawn(doc)).toHaveLength(0);
      expect(marker(doc)).toBeNull();
      expect(h.shownAs("mt")).toBeNull();
      expect(h.rects("mt")).toEqual([]);
    }
  });

  it("still knows its paragraph (to put it on the new translation there)", () => {
    const doc = makeDoc();
    const h = attach(doc);
    expect(h.paragraphOf("mt")).toBe(doc.getElementById("p2"));
  });

  it("goes by the loaded translation, whatever is stored, and stays gone with translation off", () => {
    const doc = makeDoc(boxHtml(NEW));
    const h = attach(doc, { marks: [trMark()], translation: LANG });
    expect(h.shownAs("mt")).toBeNull();
    expect(wordsGone(trMark())).toBe(true);
    doc.querySelector(".ph-tr")!.remove();
    h.update({ translation: null });
    expect(h.shownAs("mt")).toBeNull();
    expect(marker(doc)).toBeNull();
  });

  it("comes back on the translation once that holds its words again, and stays known to be there", () => {
    const doc = makeDoc(boxHtml(TRANSLATED));
    const mark = gone();
    const h = attach(doc, { marks: [mark], translation: LANG });
    expect(h.shownAs("mt")).toBe("text");
    expect(drawn(doc).map(box)).toEqual([[50, 100, 60, 20]]);
    expect(wordsGone(mark)).toBe(false);
    // Translation off: an ordinary 文, as its words are known to be there.
    doc.querySelector(".ph-tr")!.remove();
    h.update({ translation: null });
    expect(h.shownAs("mt")).toBe("marker");
    expect(marker(doc)).not.toBeNull();
  });

  it("is a 文 as before while a translation that is off, another language, loading or failed can't tell", () => {
    for (const [html, translation, reason] of [
      ["", null, "off"],
      [boxHtml("別の言語", "ok", "日本語"), "日本語", "off"],
      [boxHtml("", "pending"), LANG, "loading"],
      [boxHtml("", "unavailable"), LANG, "unavailable"],
      ["", LANG, "loading"],
    ] as const) {
      const doc = makeDoc(html);
      const h = attach(doc, { marks: [trMark()], translation });
      expect(drawn(doc)).toHaveLength(0);
      expect(h.shownAs("mt")).toBe("marker");
      expect(h.markerReason("mt")).toBe(reason);
    }
  });

  it("counts as gone when one of its pieces is (an erased piece doesn't count)", () => {
    const doc = makeDoc(boxHtml(TRANSLATED));
    const two = trMark();
    two.pieces = [two.pieces[0]!, { ...two.pieces[0]!, quote: "不見的字" }];
    const h = attach(doc, { marks: [two], translation: LANG });
    expect(h.shownAs("mt")).toBeNull();
    h.update({ marks: [{ ...two, pieces: [two.pieces[0]!, { ...two.pieces[1]!, erased: true }] }] });
    expect(h.shownAs("mt")).toBe("text");
  });

  it("fades out where it was when its words go (200 ms)", () => {
    vi.useFakeTimers();
    const doc = makeDoc(boxHtml(TRANSLATED));
    const h = attach(doc, { marks: [trMark()], translation: LANG });
    const before = drawn(doc);
    expect(before).toHaveLength(1);
    doc.querySelector(".ph-tr-inner")!.textContent = NEW;
    h.update({});
    expect(before[0]!.hasAttribute("data-leaving")).toBe(true);
    expect(drawn(doc)).toHaveLength(0);
    vi.advanceTimersByTime(300);
    expect(doc.querySelectorAll(".ph-mk")).toHaveLength(0);
  });
});

describe("what the reader says about the original paragraph", () => {
  const nowhere = (id = "mt", over: Partial<Mark> = {}) => {
    const m = gone(id, over);
    m.pieces = [{ ...m.pieces[0]!, orig: "Not in this paper." }];
    return m;
  };
  /** A paper in a window, with MathJax typesetting it. */
  function typesetting(body: string) {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    doc.body.innerHTML = body;
    const FrameRange = (frame.contentWindow as unknown as { Range: typeof Range }).Range;
    FrameRange.prototype.getClientRects = () => [new DOMRect(50, 40, 300, 20)] as unknown as DOMRectList;
    let finish!: () => void;
    let fail!: (e: Error) => void;
    const promise = new Promise<void>((ok, no) => {
      finish = ok;
      fail = no;
    });
    (frame.contentWindow as unknown as { MathJax: unknown }).MathJax = { startup: { promise } };
    return { doc, finish, fail };
  }
  const settled = (doc: Document) => new Promise<void>((r) => doc.defaultView!.requestAnimationFrame(() => setTimeout(r, 0)));
  afterEach(() => document.querySelectorAll("iframe").forEach((f) => f.remove()));

  it("found, or not found, once it has looked", () => {
    const here = gone();
    const lost = nowhere("ml");
    attach(makeDoc(), { marks: [here, lost] });
    expect([wordsState(here), wordsState(lost)]).toEqual(["gone", "kept"]);
  });

  it("nothing while the paper is still being typeset: not found is not final yet", async () => {
    for (const how of ["finish", "fail"] as const) {
      useTrWordsStore.setState({ seen: {}, looked: {} });
      const t = typesetting("<p>Robots learn.</p>");
      const lost = nowhere();
      attach(t.doc, { marks: [lost] });
      expect(useTrWordsStore.getState().looked).toEqual({});
      expect(wordsState(lost)).toBe("gone");
      if (how === "finish") t.finish();
      else t.fail(new Error("typesetting failed"));
      await settled(t.doc);
      await settled(t.doc);
      expect(wordsState(lost)).toBe("kept");
    }
  });

  it("looks again once typeset: a paragraph whose formulas could be read only then is found", async () => {
    // Half typeset: the formula's source can't be read yet.
    const t = typesetting('<p id="p2">We predict <span class="math inline"><mjx-container></mjx-container></span> ahead.</p>');
    const m = gone();
    m.pieces = [{ ...m.pieces[0]!, orig: "We predict $x$ ahead." }];
    const h = attach(t.doc, { marks: [m] });
    expect(h.shownAs("mt")).toBeNull();
    expect(wordsState(m)).toBe("gone");
    t.doc.querySelector("mjx-container")!.innerHTML = '<annotation encoding="application/x-tex">x</annotation>';
    t.finish();
    await settled(t.doc);
    await settled(t.doc);
    expect(wordsState(m)).toBe("gone");
    expect(useTrWordsStore.getState().looked.mt!.found).toBe(true);
  });

  it("goes back to found in a paper that holds it", () => {
    const m = gone();
    const empty = document.implementation.createHTMLDocument("paper");
    empty.body.innerHTML = "<p>Robots learn.</p>";
    attach(empty, { marks: [m] });
    expect(wordsState(m)).toBe("kept");
    attach(makeDoc(), { marks: [m] });
    expect(wordsState(m)).toBe("gone");
  });

  it("nothing of a mark it doesn't draw (a hidden colour); Show my marks off changes nothing", () => {
    const m = nowhere();
    attach(makeDoc(), { marks: [m], colors: COLORS.map((c) => ({ ...c, visible: c.color !== "purple" })) });
    expect(wordsState(m)).toBe("gone");
    const here = gone("mh");
    attach(makeDoc(), { marks: [here], visible: false });
    expect(wordsState(here)).toBe("gone");
    expect(useTrWordsStore.getState().looked.mh!.found).toBe(true);
  });
});

describe("a mark moved onto words of the new translation", () => {
  const moved = (over: Partial<Mark> = {}) =>
    trMark("mt", {
      pieces: [
        {
          quote: "預測代理的姿態",
          orig: SOURCE,
          lang: LANG,
          source_ref: "h:3",
          chunk_start: 102,
          chunk_end: 102,
          tr_now: { quote: "全新的翻譯", tr_start: 0, tr_end: 5, tr_prefix: "", tr_suffix: "。" },
        },
        { quote: "姿態", orig: SOURCE, lang: LANG, source_ref: "h:3", chunk_start: 102, chunk_end: 102, tr_folded: true },
      ],
      ...over,
    });

  it("is drawn on those words in a translation of its language, also one opened for that paragraph alone", () => {
    const doc = makeDoc(boxHtml(NEW));
    const h = attach(doc, { marks: [moved()], translation: null });
    expect(h.shownAs("mt")).toBe("text");
    expect(drawn(doc)).toHaveLength(1);
    expect(wordsGone(moved())).toBe(false);
  });

  it("is not drawn once those words are gone too", () => {
    const doc = makeDoc(boxHtml("又一個翻譯。"));
    const h = attach(doc, { marks: [moved()], translation: LANG });
    expect(h.shownAs("mt")).toBeNull();
    expect(marker(doc)).toBeNull();
  });
});
