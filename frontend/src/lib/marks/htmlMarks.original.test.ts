/** A mark on a translation whose words are gone is drawn on the original
 * paragraph (board item `tr-original`). */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { chunkMap } from "@/lib/marks/anchor";
import { attachHtmlMarks, MK_STYLE_ID, type HtmlMarksHandle, type HtmlMarksOptions } from "@/lib/marks/htmlMarks";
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
const markers = (doc: Document) => Array.from(doc.querySelectorAll<HTMLElement>(".ph-mk-tr:not([data-leaving])"));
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
  it("covers the whole original paragraph in its own style and colour, with a dashed 文, whatever translation shows", () => {
    for (const [html, translation] of [
      ["", null],
      [boxHtml("別の言語", "ok", "日本語"), "日本語"],
      [boxHtml("", "pending"), LANG],
      [boxHtml("", "unavailable"), LANG],
      [boxHtml(NEW), LANG],
    ] as const) {
      const doc = makeDoc(html);
      const h = attach(doc, { translation });
      expect(drawn(doc).map(box)).toEqual([
        [50, 40, 300, 20],
        [50, 64, 200, 20],
      ]);
      expect(drawn(doc).every((el) => el.dataset.style === "highlight" && el.dataset.color === "purple")).toBe(true);
      expect(marker(doc)!.hasAttribute("data-changed")).toBe(true);
      expect(h.shownAs("mt")).toBe("original");
      expect(doc.getElementById(MK_STYLE_ID)!.textContent).toContain(".ph-mk-tr[data-changed] { border-style: dashed; }");
    }
  });

  it("paints nothing twice: an element that wraps is listed with its own text, a formula with its parts", () => {
    const doc = makeDoc();
    rects.mockImplementation(
      () =>
        [
          new DOMRect(50, 40, 200, 20), // text
          new DOMRect(250, 40, 100, 20), // <em>, on two lines
          new DOMRect(50, 64, 80, 20),
          new DOMRect(250, 40, 100, 20), // its text
          new DOMRect(50, 64, 80, 20),
          new DOMRect(140, 60, 60, 28), // a formula
          new DOMRect(145, 66, 10, 12), // its parts
          new DOMRect(160, 62, 30, 24),
        ] as unknown as DOMRectList,
    );
    attach(doc);
    expect(drawn(doc).map(box)).toEqual([
      [50, 40, 300, 20],
      [50, 64, 80, 20],
      [140, 60, 60, 28],
    ]);
  });

  it("is where the note card points: its lines, not the 文", () => {
    const doc = makeDoc();
    const h = attach(doc);
    const [line] = drawn(doc);
    line!.getBoundingClientRect = () => new DOMRect(50, 40, 300, 20);
    expect(h.rects("mt").map((r) => r.width)).toEqual([300]);
  });

  it("is drawn from the loaded translation, whatever is stored, and stays there with translation off", () => {
    const doc = makeDoc(boxHtml(NEW));
    const h = attach(doc, { marks: [trMark()], translation: LANG });
    expect(h.shownAs("mt")).toBe("original");
    doc.querySelector(".ph-tr")!.remove();
    h.update({ translation: null });
    expect(h.shownAs("mt")).toBe("original");
  });

  it("goes back to the translation once that holds its words again, and stays known to be there", () => {
    const doc = makeDoc(boxHtml(TRANSLATED));
    const mark = gone();
    const h = attach(doc, { marks: [mark], translation: LANG });
    expect(h.shownAs("mt")).toBe("text");
    expect(drawn(doc).map(box)).toEqual([[50, 100, 60, 20]]);
    expect(marker(doc)).toBeNull();
    expect(wordsGone(mark)).toBe(false);
    // Translation off: an ordinary 文, as its words are known to be there.
    doc.querySelector(".ph-tr")!.remove();
    h.update({ translation: null });
    expect(h.shownAs("mt")).toBe("marker");
    expect(drawn(doc)).toHaveLength(0);
    expect(marker(doc)!.hasAttribute("data-changed")).toBe(false);
  });

  it("is never on the original for a translation that is off, another language, loading or failed", () => {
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

  it("counts as gone when one of its pieces is, and is drawn once, never in both places", () => {
    const doc = makeDoc(boxHtml(TRANSLATED));
    const two = trMark();
    two.pieces = [two.pieces[0]!, { ...two.pieces[0]!, quote: "不見的字" }];
    const h = attach(doc, { marks: [two], translation: LANG });
    expect(h.shownAs("mt")).toBe("original");
    expect(drawn(doc).map(box).every(([, top]) => top! < 100)).toBe(true);
    // An erased piece doesn't count.
    h.update({ marks: [{ ...two, pieces: [two.pieces[0]!, { ...two.pieces[1]!, erased: true }] }] });
    expect(h.shownAs("mt")).toBe("text");
  });

  it("follows its paragraph when the paragraphs are renumbered", () => {
    const doc = makeDoc(boxHtml(TRANSLATED).replace("h:3", "h:9"));
    expect(attach(doc, { marks: [trMark()], translation: LANG }).shownAs("mt")).toBe("text");
  });

  it("is not drawn when its paragraph isn't found, as before", () => {
    const doc = makeDoc();
    const lost = gone();
    lost.pieces = [{ ...lost.pieces[0]!, orig: "Not in this paper." }];
    expect(attach(doc, { marks: [lost] }).shownAs("mt")).toBeNull();
    expect(marker(doc)).toBeNull();
  });

  it("hides with its colour, and dims with Focus", () => {
    const doc = makeDoc();
    const h = attach(doc, { focusIds: new Set(["other"]) });
    expect(drawn(doc)).toHaveLength(2);
    expect(drawn(doc).every((el) => el.hasAttribute("data-dim"))).toBe(true);
    h.update({ colors: COLORS.map((c) => ({ ...c, visible: c.color !== "purple" })) });
    expect(h.shownAs("mt")).toBeNull();
  });

  it("fades every old line out and every new line in as it moves (200 ms each)", () => {
    vi.useFakeTimers();
    const doc = makeDoc(boxHtml(NEW));
    const h = attach(doc, { marks: [trMark()], translation: LANG });
    const before = drawn(doc);
    expect(before.map((el) => el.style.animation)).toEqual(["", ""]);
    doc.querySelector(".ph-tr-inner")!.textContent = TRANSLATED;
    h.update({});
    // The old ones fade out where they were; none becomes the new one.
    expect(before.every((el) => el.hasAttribute("data-leaving") && !el.hasAttribute("data-restyle"))).toBe(true);
    expect(before.map(box)[1]).toEqual([50, 64, 200, 20]);
    expect(drawn(doc).map(box)).toEqual([[50, 100, 60, 20]]);
    const back = drawn(doc);
    doc.querySelector(".ph-tr-inner")!.textContent = NEW;
    h.update({});
    expect(back[0]!.hasAttribute("data-leaving")).toBe(true);
    expect(drawn(doc).map((el) => el.style.animation)).toEqual(["", ""]);
    vi.advanceTimersByTime(300);
    expect(doc.querySelectorAll(".ph-mk")).toHaveLength(2);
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
    expect([wordsState(here), wordsState(lost)]).toEqual(["original", "kept"]);
  });

  it("nothing while the paper is still being typeset: not found is not final yet", async () => {
    for (const how of ["finish", "fail"] as const) {
      useTrWordsStore.setState({ seen: {}, looked: {} });
      const t = typesetting("<p>Robots learn.</p>");
      const lost = nowhere();
      attach(t.doc, { marks: [lost] });
      expect(useTrWordsStore.getState().looked).toEqual({});
      expect(wordsState(lost)).toBe("original");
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
    expect(wordsState(m)).toBe("original");
    t.doc.querySelector("mjx-container")!.innerHTML = '<annotation encoding="application/x-tex">x</annotation>';
    t.finish();
    await settled(t.doc);
    await settled(t.doc);
    expect(wordsState(m)).toBe("original");
    expect(useTrWordsStore.getState().looked.mt!.found).toBe(true);
    expect(marker(t.doc)!.hasAttribute("data-changed")).toBe(true);
  });

  it("goes back to found in a paper that holds it", () => {
    const m = gone();
    const empty = document.implementation.createHTMLDocument("paper");
    empty.body.innerHTML = "<p>Robots learn.</p>";
    attach(empty, { marks: [m] });
    expect(wordsState(m)).toBe("kept");
    attach(makeDoc(), { marks: [m] });
    expect(wordsState(m)).toBe("original");
  });

  it("nothing of a mark it doesn't draw (a hidden colour); Show my marks off changes nothing", () => {
    const m = nowhere();
    attach(makeDoc(), { marks: [m], colors: COLORS.map((c) => ({ ...c, visible: c.color !== "purple" })) });
    expect(wordsState(m)).toBe("original");
    const here = gone("mh");
    attach(makeDoc(), { marks: [here], visible: false });
    expect(wordsState(here)).toBe("original");
    expect(useTrWordsStore.getState().looked.mh!.found).toBe(true);
  });
});

describe("clicks on a mark on the original", () => {
  const click = (doc: Document, x: number, y: number, el: Element = doc.body) => {
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y });
    el.dispatchEvent(ev);
    return ev;
  };

  it("open the mark: no piece is under the pointer (the English is not the marked text)", () => {
    const doc = makeDoc();
    const onClick = vi.fn();
    attach(doc, { onClick, pen: "green" });
    click(doc, 100, 70);
    expect(onClick.mock.calls).toEqual([["mt", null]]);
    // Nothing there to erase: no "click to erase" ring either.
    expect(drawn(doc).every((el) => el.dataset.place === "original")).toBe(true);
    expect(doc.getElementById(MK_STYLE_ID)!.textContent).toContain('.ph-mk[data-place="original"] { outline: none; }');
  });

  it("leave a link in the paragraph to its own click", () => {
    const doc = makeDoc();
    const onClick = vi.fn();
    attach(doc, { onClick });
    click(doc, 100, 50);
    expect(onClick).toHaveBeenCalledTimes(1);
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 100, clientY: 50 });
    doc.getElementById("link")!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("go to a mark on the paper's own words there first, whichever was made first", () => {
    const own = trMark("own", { lang: null, source_ref: null, color: "green" });
    own.pieces = [{ quote: "pose ahead", chunk_start: 102, chunk_end: 102 }];
    for (const marks of [
      [own, gone()],
      [gone(), own],
    ]) {
      const doc = makeDoc();
      const onClick = vi.fn();
      attach(doc, { marks, onClick });
      click(doc, 60, 50); // both
      click(doc, 200, 50); // the paragraph only
      expect(onClick.mock.calls).toEqual([
        ["own", 0],
        ["mt", null],
      ]);
    }
  });

  it("find each of several highlights on one paragraph where it shows", () => {
    const doc = makeDoc();
    const onClick = vi.fn();
    attach(doc, { marks: [gone("a"), gone("b", { color: "green" })], onClick });
    expect(drawn(doc, "a").map(box)[0]).toEqual([50, 40, 300, 10]);
    expect(drawn(doc, "b").map(box)[0]).toEqual([50, 50, 300, 10]);
    click(doc, 100, 44);
    click(doc, 100, 56);
    expect(onClick.mock.calls.map((c) => c[0] as string)).toEqual(["a", "b"]);
    // One 文 for the paragraph, counting both.
    expect(markers(doc)).toHaveLength(1);
    expect(markers(doc)[0]!.textContent).toBe("文2");
  });

  it("find each of several bars and lines where it shows", () => {
    const doc = makeDoc();
    const onClick = vi.fn();
    attach(doc, {
      marks: [
        gone("b1", { style: "bar" }),
        gone("b2", { style: "bar", color: "green" }),
        gone("u1", { style: "underline" }),
        gone("u2", { style: "wavy", color: "green" }),
      ],
      onClick,
    });
    const bars = ["b1", "b2"].map((id) => {
      const [l, t, w, h] = box(drawn(doc, id)[0]!);
      return [l! + w! / 2, t! + h! / 2] as const;
    });
    expect(new Set(bars.map(([x]) => x)).size).toBe(2);
    // A line is drawn along its box's bottom.
    const lines = ["u1", "u2"].map((id) => {
      const [l, t, , h] = box(drawn(doc, id)[0]!);
      return [l! + 100, t! + h! - 1] as const;
    });
    expect(lines[0]![1]).not.toBe(lines[1]![1]);
    for (const [x, y] of [...bars, ...lines]) click(doc, x, y);
    expect(onClick.mock.calls.map((c) => c[0] as string)).toEqual(["b1", "b2", "u1", "u2"]);
  });

  it("keep beside the bar of a mark on the paper's own words there", () => {
    const own = trMark("own", { lang: null, source_ref: null, color: "green", style: "bar" });
    own.pieces = [{ quote: "pose ahead", chunk_start: 102, chunk_end: 102 }];
    const doc = makeDoc();
    attach(doc, { marks: [gone("a", { style: "bar" }), own] });
    const [l1] = box(drawn(doc, "a")[0]!);
    const [l2] = box(drawn(doc, "own")[0]!);
    expect(Math.abs(l1! - l2!)).toBeGreaterThanOrEqual(4);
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

  it("goes back to the original once those words are gone too", () => {
    const doc = makeDoc(boxHtml("又一個翻譯。"));
    const h = attach(doc, { marks: [moved()], translation: LANG });
    expect(h.shownAs("mt")).toBe("original");
  });
});

describe("several marks whose words are gone on one paragraph (tr-many)", () => {
  const three = () => [gone("a"), gone("b", { color: "green", style: "underline" }), gone("c", { color: "blue", style: "bar" })];
  const click = (doc: Document, x: number, y: number, el: Element = doc.body) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y }));

  it("are all drawn, with one dashed 文 that counts them, in no mark's colour", () => {
    const doc = makeDoc();
    const h = attach(doc, { marks: three() });
    for (const id of ["a", "b", "c"]) expect(drawn(doc, id).length).toBeGreaterThan(0);
    expect(markers(doc)).toHaveLength(1);
    const m = markers(doc)[0]!;
    expect(m.textContent).toBe("文3");
    expect(m.dataset.count).toBe("3");
    expect(m.hasAttribute("data-changed")).toBe(true);
    expect(m.dataset.color).toBeUndefined();
    expect(h.groupOf("b")).toEqual(["a", "b", "c"]);
    expect(h.markerRect("c")).not.toBeNull();
    expect(h.focusMarker("b")).toBe(true);
  });

  it("one mark: a plain 文 in its colour", () => {
    const doc = makeDoc();
    attach(doc, { marks: [gone("a")] });
    expect(markers(doc)[0]!.textContent).toBe("文");
    expect(markers(doc)[0]!.dataset.color).toBe("purple");
  });

  it("a hidden colour or a deleted mark is not drawn or counted", () => {
    const doc = makeDoc();
    const marks = [...three(), gone("d", { deleted_at: "2026-11-20T00:00:00Z" })];
    attach(doc, { marks, colors: COLORS.map((c) => ({ ...c, visible: c.color !== "green" })) });
    expect(markers(doc)[0]!.textContent).toBe("文2");
  });

  it("文, or the original words, open the list of them; one mark opens its own", () => {
    const doc = makeDoc();
    const onMarkers = vi.fn();
    const onMarker = vi.fn();
    const onClick = vi.fn();
    attach(doc, { marks: three(), onMarkers, onMarker, onClick });
    markers(doc)[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    click(doc, 100, 70);
    // A press on 文 from the keyboard (no pointer): its first row takes focus.
    expect(onMarkers.mock.calls).toEqual([
      [["a", "b", "c"], { keyboard: true }],
      [["a", "b", "c"], { keyboard: false }],
    ]);
    expect(onClick).not.toHaveBeenCalled();
    const one = makeDoc();
    attach(one, { marks: [gone("a")], onMarkers, onMarker });
    markers(one)[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onMarker.mock.calls).toEqual([["a"]]);
  });

  it("brings one forward: the others of the paragraph fade back, the text and 文 stay", () => {
    const doc = makeDoc();
    const h = attach(doc, { marks: three() });
    const before = ["a", "b", "c"].map((id) => drawn(doc, id).map(box));
    h.update({ forward: "b" });
    expect(drawn(doc, "a").every((el) => el.hasAttribute("data-back"))).toBe(true);
    expect(drawn(doc, "c").every((el) => el.hasAttribute("data-back"))).toBe(true);
    expect(drawn(doc, "b").some((el) => el.hasAttribute("data-back"))).toBe(false);
    expect(markers(doc)[0]!.hasAttribute("data-back")).toBe(false);
    expect(["a", "b", "c"].map((id) => drawn(doc, id).map(box))).toEqual(before);
    expect(doc.getElementById(MK_STYLE_ID)!.textContent).toContain(".ph-mk[data-back] { opacity: .3;");
    h.update({ forward: null });
    expect(doc.querySelectorAll("[data-back]")).toHaveLength(0);
  });

  it("with no room right of the paragraph, 文 sits above its first line, right-aligned, on no words", () => {
    const doc = makeDoc();
    Object.defineProperty(doc.documentElement, "clientWidth", { configurable: true, value: 360 });
    doc.getElementById("p2")!.getBoundingClientRect = () => new DOMRect(50, 40, 300, 44);
    attach(doc, { marks: three() });
    const [l, t, w] = box(markers(doc)[0]!);
    expect(t! + 18).toBeLessThanOrEqual(40);
    expect(l! + (w || 18)).toBeLessThanOrEqual(350);
    expect(l!).toBeGreaterThan(300);
    // The same for one mark.
    const one = makeDoc();
    Object.defineProperty(one.documentElement, "clientWidth", { configurable: true, value: 360 });
    one.getElementById("p2")!.getBoundingClientRect = () => new DOMRect(50, 40, 300, 44);
    attach(one, { marks: [gone("a")] });
    expect(box(markers(one)[0]!)[1]! + 18).toBeLessThanOrEqual(40);
  });
});
