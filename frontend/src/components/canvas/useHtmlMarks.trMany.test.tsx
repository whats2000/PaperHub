/** Several marks whose translated words are gone on one paragraph (board
 * item tr-many): one 文 N, its list, and the mark brought forward. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { useHtmlMarks } from "@/components/canvas/useHtmlMarks";
import { chunkMap } from "@/lib/marks/anchor";
import { useTrWordsStore } from "@/lib/marks/trWords";
import { useCanvasStore } from "@/store/canvas";
import { useMarkNavStore } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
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

beforeEach(() => {
  useTrWordsStore.setState({ seen: {}, looked: {} });
  useTrManyStore.setState({ list: null, hovered: null, flashed: null, move: null });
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

describe("文 N and its list in the reader", () => {
  it("opens the list from 文; a row brings its mark forward; Enter opens its card, which keeps it forward", () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    const wen = doc.querySelectorAll<HTMLElement>(".ph-mk-tr:not([data-leaving])");
    expect(wen).toHaveLength(1);
    expect(wen[0]!.textContent).toBe("文3");
    act(() => void wen[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    fireEvent.mouseEnter(screen.getAllByRole("option")[1]!);
    expect(groupEls(doc, "a").every((el) => el.hasAttribute("data-back"))).toBe(true);
    expect(groupEls(doc, "b").some((el) => el.hasAttribute("data-back"))).toBe(false);
    fireEvent.click(screen.getAllByRole("option")[1]!);
    expect(useTrManyStore.getState().list).toBeNull();
    expect(useMarkNavStore.getState().card?.markId).toBe("b");
    expect(groupEls(doc, "c").every((el) => el.hasAttribute("data-back"))).toBe(true);
    act(() => useMarkNavStore.getState().closeCard());
    expect(doc.querySelectorAll("[data-back]")).toHaveLength(0);
  });

  it("a second press on 文, or a press elsewhere in the paper, closes it", () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    const wen = doc.querySelector<HTMLElement>(".ph-mk-tr")!;
    const press = () => act(() => void wen.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
    press();
    expect(useTrManyStore.getState().list).not.toBeNull();
    // 文 takes no pointer events: a press there (on what is under it) is
    // not "outside", so the click after it closes the list.
    wen.getBoundingClientRect = () => new DOMRect(400, 20, 30, 18);
    act(() => void doc.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 410, clientY: 28 })));
    expect(useTrManyStore.getState().list).not.toBeNull();
    press();
    expect(useTrManyStore.getState().list).toBeNull();
    press();
    act(() => void doc.querySelectorAll("p")[1]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 300 })));
    expect(useTrManyStore.getState().list).toBeNull();
    // Esc in the paper (the focus on 文) closes it, and 文 opens it again.
    press();
    act(() => void doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(useTrManyStore.getState().list).toBeNull();
    press();
    expect(useTrManyStore.getState().list).not.toBeNull();
  });

  it("from a note: the mark is brought forward for a moment", () => {
    vi.useFakeTimers();
    const doc = frameDoc();
    render(<Host doc={doc} />);
    act(() => useTrManyStore.getState().flashForward("c"));
    expect(groupEls(doc, "a").every((el) => el.hasAttribute("data-back"))).toBe(true);
    act(() => void vi.advanceTimersByTime(1100));
    expect(doc.querySelectorAll("[data-back]")).toHaveLength(0);
    vi.useRealTimers();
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

  it("opens the paragraph's translation alone, and 取消 changes nothing and closes it again", async () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    act(() => useTrManyStore.getState().requestMove(3, "a", null));
    await settle();
    const box = doc.querySelector<HTMLElement>(".ph-tr")!;
    expect(box.getAttribute("data-ph-tr-lang")).toBe(LANG);
    // The cache is moved along a re-render's numbering first, as the paper's own translation does.
    expect(calls.filter((c) => c.url.includes("/translations")).map((c) => c.url.replace(/^.*\/translations/, "/translations"))).toEqual([
      "/translations/align",
      "/translations",
    ]);
    expect(doc.querySelector(".ph-rt-bar")!.textContent).toContain("預測代理的姿態");
    expect(doc.querySelectorAll(".ph-rt-sug").length).toBeGreaterThan(0);
    act(() => barButton(doc, "Cancel").click());
    expect(calls.filter((c) => c.method !== "GET" && !c.url.includes("/translations"))).toEqual([]);
    expect(box.hasAttribute("data-ph-tr-leaving")).toBe(true);
    expect(useTrManyStore.getState().move).toBeNull();
    expect(useMarksStore.getState().marksByPaper[3]![0]!.status).toBe("translation_changed");
  });

  it("標在這裡 moves it onto the chosen words, 文 counts one less, and 復原 puts it back", async () => {
    const doc = frameDoc();
    render(<Host doc={doc} />);
    act(() => useTrManyStore.getState().requestMove(3, "a", null));
    await settle();
    await act(async () => {
      barButton(doc, "Mark here").click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toContain("/marks/a/translation-words");
    expect((put.body as { now: { quote: string } }).now.quote).toBe("我們事先預測代理人的姿勢");
    expect(useMarksStore.getState().marksByPaper[3]!.find((m) => m.id === "a")!.status).toBe("ok");
    await settle();
    expect(doc.querySelector(".ph-mk-tr:not([data-leaving])")!.textContent).toBe("文2");
    // The paragraph's translation stays, with the mark on its words.
    expect(doc.querySelector(".ph-tr:not([data-ph-tr-leaving])")).not.toBeNull();
    const [message, opts] = toastFn.mock.calls.at(-1)! as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe("Marked on the new translation");
    expect(opts.action.label).toBe("Undo");
    await act(async () => {
      opts.action.onClick();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(calls.filter((c) => c.method === "PUT").at(-1)!.body).toEqual({ now: null, undo: true });
    expect(useMarksStore.getState().marksByPaper[3]!.find((m) => m.id === "a")!.status).toBe("translation_changed");
  });
});
