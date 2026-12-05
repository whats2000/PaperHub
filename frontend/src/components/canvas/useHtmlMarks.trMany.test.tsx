/** Marks whose translated words are gone, in the HTML reader (board item
 * tr-many v6): nothing on the paper; put on words of the new translation
 * with the confirm strip and two handles. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { useHtmlMarks } from "@/components/canvas/useHtmlMarks";
import { chunkMap } from "@/lib/marks/anchor";
import { useTrWordsStore } from "@/lib/marks/trWords";
import { useCanvasStore } from "@/store/canvas";
import { useMarkNavStore } from "@/store/markNav";
import { resetMarkHistory, useMarksStore } from "@/store/marks";
import { useTranslationStore } from "@/store/translation";
import { useTrManyStore } from "@/store/trMany";
import type { Mark } from "@/types/notes";

const { toastFn, toastDismiss } = vi.hoisted(() => ({ toastFn: vi.fn(), toastDismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(toastFn, { error: vi.fn(), message: vi.fn(), success: vi.fn(), dismiss: toastDismiss }) }));

const SOURCE = "We predict the agent pose ahead of time.";
const PAPER = `<h2>2 Method</h2><p><span id="phchunk-1"></span>${SOURCE}</p><p>Next.</p>`;
const LANG = "繁體中文";

function frameDoc(): Document {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  // The reader's box: 文 and its paragraph are in view.
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const doc = frame.contentDocument!;
  doc.body.innerHTML = PAPER;
  const FrameRange = (frame.contentWindow as unknown as { Range: typeof Range }).Range;
  FrameRange.prototype.getClientRects = () => [new DOMRect(10, 40, 300, 16)] as unknown as DOMRectList;
  FrameRange.prototype.getBoundingClientRect = () => new DOMRect(10, 40, 300, 16);
  return doc;
}

const gone = (id: string, style: Mark["style"], color: string, quote: string): Mark => ({
  id,
  paper_content_id: 3,
  block_id: `b_${id}`,
  kind: "text",
  style,
  color,
  view: "html",
  pieces: [{ quote, orig: SOURCE, lang: LANG, source_ref: "h:1", chunk_start: 102, chunk_end: 102 }],
  lang: LANG,
  source_ref: "h:1",
  section_key: "2 Method",
  status: "translation_changed",
  created_at: "",
  deleted_at: null,
  note_id: 7,
  note_paper_id: 9,
});

function Host({ doc }: { doc: Document }) {
  return <div>{useHtmlMarks({ paperId: 3, doc, isDark: false })}</div>;
}

const groupEls = (doc: Document, id: string) => Array.from(doc.querySelectorAll<HTMLElement>(`.ph-mk[data-mark="${id}"]:not([data-leaving])`));
const wens = (doc: Document) => doc.querySelectorAll(".ph-mk-tr:not([data-leaving])");

beforeEach(() => {
  useTrWordsStore.setState({ seen: {}, looked: {} });
  useTrManyStore.setState({ move: null, done: null });
  resetMarkHistory();
  useMarkNavStore.setState({ card: null, hovered: null });
  useCanvasStore.setState({ readerView: null, readerTabRequest: null });
  useMarksStore.setState({
    marksByPaper: {
      3: [gone("a", "highlight", "green", "預測代理的姿態"), gone("b", "bar", "pink", "提前預測"), gone("c", "underline", "blue", "代理者")],
    },
    chunksByPaper: { 3: chunkMap([{ id: 102, dom_id: "phchunk-1", section: "2 Method" }]) },
    colors: ["green", "pink", "blue"].map((color) => ({ color, name: color, visible: true })),
    loadPaper: vi.fn(() => Promise.resolve()),
    loadColors: vi.fn(() => Promise.resolve()),
  });
});
afterEach(() => document.querySelectorAll("iframe").forEach((f) => f.remove()));

describe("marks whose words are gone, on the paper", () => {
  it("are not drawn, and have no 文 or list", () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    expect(["a", "b", "c"].flatMap((id) => groupEls(doc, id))).toEqual([]);
    expect(wens(doc).length).toBe(0);
    expect(screen.queryByTestId("tr-many-list")).toBeNull();
  });

  it("asked to be shown (a note's source link, My marks): put on new words instead", () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    act(() => useTranslationStore.getState().requestReveal(3, "b"));
    expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "b" });
  });
});

describe("重新標到新譯文 in the reader", () => {
  const NEWTR = "我們事先預測代理人的姿勢。這是第二句。";
  let calls: { method: string; url: string; body: unknown }[];
  let fetchMock: MockInstance<typeof fetch>;
  beforeEach(() => {
    calls = [];
    fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
      calls.push({ method: init?.method ?? "GET", url, body });
      const json = (v: unknown) => Promise.resolve(new Response(JSON.stringify(v)));
      if (url.endsWith("/translations/align")) return json({ moved: 0, dropped: 0, marks_moved: [], marks_changed: [] });
      if (url.endsWith("/translations")) {
        return json({ results: [{ key: "h:1", status: "ok", text: NEWTR, model: "m", stale_terminology: false }], marks_changed: [] });
      }
      if (url.includes("/translation-words")) {
        const m = useMarksStore.getState().marksByPaper[3]!.find((x) => url.includes(`/${x.id}/`))!;
        const now = (body as { now: unknown }).now;
        return json({ ...m, status: now ? "ok" : "translation_changed", pieces: [{ ...m.pieces[0], ...(now ? { tr_now: now } : {}) }] });
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });
  });
  afterEach(() => fetchMock.mockRestore());
  const settle = () => act(() => new Promise((r) => setTimeout(r, 260)));
  const barButton = (doc: Document, name: string) =>
    Array.from(doc.querySelectorAll<HTMLButtonElement>(".ph-rt-bar button")).find((b) => b.textContent === name)!;
  /** The paper's translation overlay (not mounted here) puts the
   * paragraph's translation under it once translation is on. */
  const overlay = (doc: Document) => {
    const p = doc.querySelectorAll("p")[0]!;
    p.insertAdjacentHTML(
      "afterend",
      `<div class="ph-tr" data-ph-tr-key="h:1" data-ph-tr-state="ok" data-ph-tr-lang="${LANG}" data-open><div class="ph-tr-inner">${NEWTR}</div></div>`,
    );
    return doc.querySelector<HTMLElement>(".ph-tr")!;
  };
  beforeEach(() => useTranslationStore.setState({ language: "English", recent: [], enabledByPaper: {}, reveal: null }));

  it("turns translation on as any jump does, and 取消 changes nothing, leaves it on and gives focus back", async () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    const from = document.createElement("button");
    document.body.appendChild(from);
    act(() => useTrManyStore.getState().requestMove(3, "a", from));
    expect(useTranslationStore.getState()).toMatchObject({ language: LANG, enabledByPaper: { 3: true } });
    const box = overlay(doc);
    await settle();
    await settle();
    // The paper's own translation: nothing fetched or opened for this.
    expect(calls.filter((c) => c.url.includes("/translations"))).toEqual([]);
    const bar = doc.querySelector(".ph-rt-bar")!;
    expect(bar.textContent).toContain("green · Highlight");
    // Its words lost: the words marked then, beside the closest ones chosen now.
    expect(bar.querySelector(".ph-rt-cmp p")!.textContent).toContain("預測代理的姿態");
    expect(bar.querySelector(".ph-rt-tip")!.textContent).toContain("Drag the dots");
    expect(doc.querySelectorAll(".ph-rt-hd[data-on]").length).toBe(2);
    expect(doc.activeElement).toBe(barButton(doc, "Confirm"));
    act(() => barButton(doc, "Cancel").click());
    expect(calls.filter((c) => c.method !== "GET" && !c.url.includes("/translations"))).toEqual([]);
    expect(box.hasAttribute("data-ph-tr-leaving")).toBe(false);
    expect(useTranslationStore.getState().enabledByPaper[3]).toBe(true);
    expect(useTrManyStore.getState().move).toBeNull();
    expect(useMarksStore.getState().marksByPaper[3]![0]!.status).toBe("translation_changed");
    expect(document.activeElement).toBe(from);
    from.remove();
  });

  it("確認 puts it on the chosen words, the block flashes, and 復原 puts it back", async () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    act(() => useTrManyStore.getState().requestMove(3, "a", null));
    overlay(doc);
    await settle();
    await act(async () => {
      barButton(doc, "Confirm").click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toContain("/marks/a/translation-words");
    expect((put.body as { now: { quote: string } }).now.quote).toBe("我們事先預測代理人的姿勢。");
    expect(useMarksStore.getState().marksByPaper[3]!.find((m) => m.id === "a")!.status).toBe("ok");
    expect(useTrManyStore.getState().done?.markId).toBe("a");
    await settle();
    // Translation stays on, the mark drawn on its new words; no 文 anywhere.
    expect(doc.querySelector(".ph-tr:not([data-ph-tr-leaving])")).not.toBeNull();
    expect(useTranslationStore.getState().enabledByPaper[3]).toBe(true);
    expect(groupEls(doc, "a").length).toBeGreaterThan(0);
    expect(wens(doc).length).toBe(0);
    const [message, opts] = toastFn.mock.calls.at(-1)! as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Mark range updated");
    expect(opts.action.label).toBe("Undo");
    await act(async () => {
      opts.action.onClick();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(calls.filter((c) => c.method === "PUT").at(-1)!.body).toEqual({ now: null, undo: true });
    expect(useMarksStore.getState().marksByPaper[3]!.find((m) => m.id === "a")!.status).toBe("translation_changed");
  });
});
