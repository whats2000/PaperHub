import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lookedForOriginal, sawWords, useTrWordsStore } from "@/lib/marks/trWords";
import { useMarksStore } from "@/store/marks";
import { useTrManyStore } from "@/store/trMany";
import type { Mark } from "@/types/notes";

import { NoteEditorContext, type MarkProps } from "./markProps";
import { PaperEquationView, PaperFigureView, PaperQuoteView } from "./RefViews";

function props(over: Partial<MarkProps>): MarkProps {
  return {
    markId: "mk_1",
    color: "",
    kind: "figure",
    style: "",
    quote: "",
    pieces: "[]",
    source: "{}",
    lang: "",
    orig: "",
    sourceRef: "",
    translationChanged: false,
    anchorLost: false,
    piecesLost: 0,
    paperId: 0,
    ...over,
  };
}

function inNote(node: React.ReactNode) {
  return render(
    <NoteEditorContext.Provider value={{ noteId: 1, paperContentId: 3, paperTitle: "Duo" }}>{node}</NoteEditorContext.Provider>,
  );
}

describe("paper reference blocks for whole objects", () => {
  it("a figure marked in the HTML reader shows the figure's image", () => {
    inNote(
      <PaperFigureView
        id="b1"
        props={props({ quote: "Figure 1: Robot arm.", pieces: JSON.stringify([{ quote: "Figure 1: Robot arm.", figure_id: "fig-001" }]) })}
      />,
    );
    const img = screen.getByRole("img", { name: "Figure 1: Robot arm." });
    expect(img.getAttribute("src")).toContain("/papers/content/3/figures/fig-001/image");
  });

  it("a figure filed in another paper's note shows its own paper's image (H5b.1 drag to note)", () => {
    inNote(
      <PaperFigureView
        id="b1"
        props={props({ paperId: 9, quote: "Figure 1: Robot arm.", pieces: JSON.stringify([{ quote: "Figure 1: Robot arm.", figure_id: "fig-001" }]) })}
      />,
    );
    expect(screen.getByRole("img", { name: "Figure 1: Robot arm." }).getAttribute("src")).toContain("/papers/content/9/figures/fig-001/image");
  });

  it("a PDF figure shows its page crop", () => {
    inNote(
      <PaperFigureView
        id="b1"
        props={props({ quote: "Fig. 2", pieces: JSON.stringify([{ quote: "Fig. 2", page: 1, box: [0.1, 0.2, 0.9, 0.6] }]) })}
      />,
    );
    expect(screen.getByRole("img", { name: "Fig. 2" }).getAttribute("src")).toContain("/page-crop?page=1");
  });

  it("says the LaTeX was transcribed by the model only when it was", () => {
    const pdf = JSON.stringify([{ quote: "E", latex: "E = mc^2", page: 0, box: [0.1, 0.1, 0.5, 0.2] }]);
    const { unmount } = inNote(<PaperEquationView id="b1" props={props({ kind: "equation", pieces: pdf })} />);
    expect(screen.getByText(/transcribed by the model/)).toBeTruthy();
    unmount();
    const html = JSON.stringify([{ quote: "$E = mc^2$", latex: "E = mc^2", latex_from: "source" }]);
    inNote(<PaperEquationView id="b1" props={props({ kind: "equation", pieces: html })} />);
    expect(screen.queryByText(/transcribed by the model/)).toBeNull();
  });

  it("draws a source equation without its \\label, which KaTeX would print as text", () => {
    const latex = String.raw`k = \frac{n \times c}{e} \label{eq:es}`;
    const pieces = JSON.stringify([{ quote: `$${latex}$`, latex, latex_from: "source" }]);
    const { container } = inNote(<PaperEquationView id="b1" props={props({ kind: "equation", pieces })} />);
    const math = container.querySelector(".katex")!;
    expect(math.textContent).not.toContain("label");
    expect(math.textContent).not.toContain("eq:es");
    expect(container.querySelector(".katex-error")).toBeNull();
  });
});

describe("a highlight of several pieces", () => {
  it("shows one quote in reading order with … between the pieces and the piece count", () => {
    inNote(
      <PaperQuoteView
        id="b1"
        props={props({
          kind: "highlight",
          color: "green",
          quote: "agent pose of time",
          // Drawn later piece first: shown in the paper's order.
          pieces: JSON.stringify([
            { quote: "of time", chunk_start: 2, text_start: 30 },
            { quote: "agent pose", chunk_start: 2, text_start: 5 },
          ]),
        })}
      />,
    );
    expect(screen.getByText("agent pose … of time")).toBeTruthy();
    expect(screen.getByText(/2 pieces/)).toBeTruthy();
  });
});

describe("a highlight of one selection across paragraphs", () => {
  it("shows the paragraphs on their own lines, with no …", () => {
    inNote(
      <PaperQuoteView
        id="b2"
        props={props({
          kind: "highlight",
          color: "green",
          quote: "end of one start of two",
          pieces: JSON.stringify([
            { quote: "end of one", chunk_start: 1, stroke: 0 },
            { quote: "start of two", chunk_start: 2, stroke: 0 },
          ]),
        })}
      />,
    );
    const quote = screen.getByText((_, el) => el?.tagName === "BLOCKQUOTE");
    expect(quote.textContent).toBe("end of one\nstart of two");
    expect(quote.className).toContain("whitespace-pre-line");
  });
});

describe("a quote with math, marked in the HTML reader", () => {
  it("draws its $…$ formulas, not the raw LaTeX", () => {
    const { container } = inNote(
      <PaperQuoteView
        id="b3"
        props={props({
          kind: "text",
          style: "highlight",
          quote: String.raw`optimizing over $\Theta$: $\begin{aligned} \max_{\Theta} x \label{eq:ft_add} \end{aligned}$`,
        })}
      />,
    );
    const quote = container.querySelector("blockquote")!;
    expect(quote.querySelectorAll(".katex")).toHaveLength(2);
    expect(quote.querySelector(".katex-display")).not.toBeNull();
    expect(quote.textContent).not.toContain("$");
    expect(quote.textContent).not.toContain("eq:ft_add");
  });
});


describe("a quote marked on a translation", () => {
  const tr = {
    kind: "highlight",
    color: "purple",
    quote: "預測代理的姿態",
    lang: "繁體中文",
    orig: "We predict the agent pose ahead of time.",
    sourceRef: "h:3",
    pieces: JSON.stringify([{ quote: "預測代理的姿態", lang: "繁體中文", source_ref: "h:3" }]),
  };

  it("is tagged as translated, with Show original", () => {
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    expect(screen.getByText(/Translated · 繁中/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Show original/ })).toBeTruthy();
    expect(screen.getByTestId("orig-b1").textContent).toContain("We predict the agent pose ahead of time.");
    expect(screen.queryByTestId("translation-changed-b1")).toBeNull();
  });

  beforeEach(() => {
    useTrWordsStore.setState({ seen: {}, looked: {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    useMarksStore.setState({ marksByPaper: {} });
  });
  const NOTICE = "The translation has changed; this mark isn't on the paper for now";
  const marked = (status: Mark["status"]) =>
    ({ id: "mk_1", lang: "繁體中文", status, pieces: [{ quote: "預測代理的姿態" }] }) as unknown as Mark;

  it("keeps its quote and Show original, and says the mark is not on the paper, when the translation changed", () => {
    inNote(<PaperQuoteView id="b1" props={props({ ...tr, translationChanged: true })} />);
    expect(screen.getByTestId("translation-changed-b1")).toHaveTextContent(NOTICE);
    expect(screen.getByText("預測代理的姿態")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Show original/ })).toBeTruthy();
  });

  it("says so as the paper shows the mark, not as this copy of the block does", () => {
    // Its mark changed, and the block was never told.
    useMarksStore.setState({ marksByPaper: { 9: [marked("translation_changed")] } });
    const { unmount } = inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    expect(screen.getByTestId("translation-changed-b1")).toHaveTextContent(NOTICE);
    unmount();
    useMarksStore.setState({ marksByPaper: { 9: [marked("ok")] } });
    inNote(<PaperQuoteView id="b1" props={props({ ...tr, translationChanged: true })} />);
    expect(screen.queryByTestId("translation-changed-b1")).toBeNull();
  });

  it("says only that the quote is kept once a reader has looked and its paragraph isn't in the paper", () => {
    vi.useFakeTimers();
    const KEPT = "Translation changed: these words are no longer in the 繁中 translation. Your quote is kept.";
    const mark = marked("translation_changed");
    useMarksStore.setState({ marksByPaper: { 9: [mark] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    expect(screen.getByTestId("translation-changed-b1")).toHaveTextContent(NOTICE);
    act(() => lookedForOriginal(mark, false));
    // The one closes as the other opens.
    const row = (id: string) => screen.getByTestId(id).closest<HTMLElement>("[data-state]")!.dataset.state;
    expect([row("translation-changed-b1"), row("translation-kept-b1")]).toEqual(["closed", "open"]);
    act(() => void vi.advanceTimersByTime(250));
    expect(screen.queryByTestId("translation-changed-b1")).toBeNull();
    expect(screen.getByTestId("translation-kept-b1")).toHaveTextContent(KEPT);
    expect(screen.getByText("預測代理的姿態")).toBeTruthy();
    // Found later: as before.
    act(() => lookedForOriginal(mark, true));
    act(() => void vi.advanceTimersByTime(250));
    expect(screen.getByTestId("translation-changed-b1")).toHaveTextContent(NOTICE);
    expect(screen.queryByTestId("translation-kept-b1")).toBeNull();
  });

  it("leaves it to the note card for the mark the card is for, not for its other references", () => {
    for (const [markId, says] of [
      ["mk_1", false],
      ["mk_2", true],
    ] as const) {
      const { unmount } = render(
        <NoteEditorContext.Provider value={{ noteId: 1, paperContentId: 3, paperTitle: "Duo", card: { markId, onJump: vi.fn() } }}>
          <PaperQuoteView id="b1" props={props({ ...tr, translationChanged: true })} />
        </NoteEditorContext.Provider>,
      );
      expect(screen.queryByTestId("translation-changed-b1") !== null).toBe(says);
      unmount();
    }
  });

  it("the notice opens and closes with its height, as the loaded translation says", () => {
    vi.useFakeTimers();
    const mark = marked("translation_changed");
    useMarksStore.setState({ marksByPaper: { 9: [mark] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    const row = screen.getByTestId("translation-changed-b1").closest<HTMLElement>("[data-state]")!;
    expect(row.dataset.state).toBe("open");
    expect(row.className).toContain("transition-[grid-template-rows,opacity] duration-200");
    expect(row.className).toContain("motion-reduce:transition-none");
    act(() => sawWords(mark, true));
    // Still there, closing, and out of reach meanwhile.
    expect(row.dataset.state).toBe("closed");
    expect(row.hasAttribute("inert")).toBe(true);
    expect(screen.getByTestId("translation-changed-b1")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(250));
    expect(screen.queryByTestId("translation-changed-b1")).toBeNull();
    act(() => sawWords(mark, false));
    expect(row.dataset.state).toBe("open");
    expect(screen.getByTestId("translation-changed-b1")).toHaveTextContent(NOTICE);
  });
});

describe("Turn into inline citation, shown on hover", () => {
  const view = (card: { markId: string; onJump: () => void } | null, turnIntoCite = vi.fn()) => {
    render(
      <NoteEditorContext.Provider value={{ noteId: 1, paperContentId: 3, paperTitle: "Duo", card, turnIntoCite }}>
        <PaperQuoteView id="b1" props={props({ kind: "text", quote: "q" })} />
      </NoteEditorContext.Provider>,
    );
    return { button: screen.getByRole("button", { name: "Turn into inline citation" }), turnIntoCite };
  };

  it("keeps its own room at the end of the first line, over no words, in the pane and the note card (board item card-align)", () => {
    for (const card of [null, { markId: "mk_1", onJump: vi.fn() }, { markId: "other", onJump: vi.fn() }]) {
      const { button } = view(card);
      const row = screen.getByTestId("paper-ref-b1").firstElementChild!;
      const act = button.parentElement!;
      expect(act.parentElement).toBe(row);
      expect(act).toHaveAttribute("data-head-act");
      expect(act.className).not.toContain("absolute");
      expect([...act.classList]).toEqual(expect.arrayContaining(["ml-auto", "opacity-0", "group-hover/ref:opacity-100"]));
      // Crowded, two lines: the action on the first, where it is on the second.
      expect(row.className).toContain("data-[two]:[&>[data-head-act]]:order-2");
      expect(row.className).toContain("data-[two]:[&>[data-head-where]]:basis-full");
      // No Show jumper any more: the source chip, as in the pane.
      expect(screen.queryByRole("button", { name: /Show this passage/ })).toBeNull();
      expect(screen.getByRole("button", { name: /Open in the paper/ })).toBeTruthy();
      cleanup();
    }
  });

  it("shows on hover and keyboard focus, and works while unseen (touch)", () => {
    const { button, turnIntoCite } = view(null);
    const layer = button.parentElement!;
    expect([...layer.classList]).toEqual(
      expect.arrayContaining(["opacity-0", "group-hover/ref:opacity-100", "has-[:focus-visible]:opacity-100"]),
    );
    expect(layer.className).toContain("motion-reduce:transition-none");
    expect(layer.className).not.toContain("pointer-events-none");
    // It covers nothing, so it has no background of its own.
    expect(layer.style.backgroundColor).toBe("");
    button.click();
    expect(turnIntoCite).toHaveBeenCalledWith("b1", "mk_1");
  });
});

describe("Edit range on hover in the notes pane (board item tr-replace)", () => {
  const mk = { id: "mk_1", paper_content_id: 3, block_id: "b1", kind: "text", style: "highlight", color: "green", view: "html",
    pieces: [{ quote: "q" }], lang: null, source_ref: null, section_key: null, status: "ok", created_at: "", deleted_at: null, note_id: 1 } as unknown as Mark;
  afterEach(() => {
    useMarksStore.setState({ marksByPaper: {} });
    useTrManyStore.setState({ move: null, done: null });
  });
  const view = (card: { markId: string; onJump: () => void } | null) =>
    render(
      <NoteEditorContext.Provider value={{ noteId: 1, paperContentId: 3, paperTitle: "Duo", card, turnIntoCite: vi.fn() }}>
        <PaperQuoteView id="b1" props={props({ kind: "text", quote: "q" })} />
      </NoteEditorContext.Provider>,
    );

  it("sits beside Inline citation, quiet until hover; a click edits the range on the paper, from this button", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [mk] } });
    view(null);
    const button = screen.getByRole("button", { name: "Edit range" });
    const act0 = button.closest("[data-head-act]")!;
    expect([...act0.classList]).toEqual(expect.arrayContaining(["opacity-0", "group-hover/ref:opacity-100"]));
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "mk_1" });
    expect(useTrManyStore.getState().move!.from).toBe(button);
  });

  it("not in the note card (its knobs are on the paper), and not on a lost reference (its own button)", () => {
    useMarksStore.setState({ marksByPaper: { 3: [mk] } });
    view({ markId: "mk_1", onJump: vi.fn() });
    expect(screen.queryByRole("button", { name: "Edit range" })).toBeNull();
    cleanup();
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    view(null);
    expect(screen.queryByRole("button", { name: "Edit range" })).toBeNull();
  });
});

describe("the quote caption", () => {
  const pieces = JSON.stringify([{ quote: "a" }, { quote: "b" }]);

  it.each([
    ["the section", "mk_1", JSON.stringify({ section: "2 Method", page: 0 }), "From the paper · No colour · §2 · p. 1· 2 pieces"],
    ["the colour", "mk_1", "{}", "From the paper · No colour · 2 pieces"],
    ["a mark that is gone", "", JSON.stringify({ section: "2 Method" }), "From the paper · §2· 2 pieces"],
  ])("a wrapped number of pieces starts with the number: its dot stays with %s", (_what, markId, source, text) => {
    inNote(<PaperQuoteView id="b1" props={props({ kind: "highlight", quote: "a b", markId, source, pieces })} />);
    const row = screen.getByTestId("paper-ref-b1").firstElementChild!;
    expect(row.textContent.replace(/\u2060/g, "")).toBe(text);
    const count = screen.getByText("2 pieces");
    expect(count.parentElement!.closest("[data-ref-head]")).toBe(row);
    expect(count.textContent).toBe("2 pieces");
    // Never alone at the start of a line inside the section's own lines:
    // the text before it in its line ends with its dot.
    const where = count.closest("[data-head-where]")!;
    const upTo = where.textContent.slice(0, where.textContent.indexOf("2 pieces")).replace(/⁠/g, "");
    expect(upTo.endsWith("· ")).toBe(true);
  });

  it("does not repeat a section named like the paper", () => {
    inNote(
      <PaperQuoteView
        id="b1"
        props={props({ kind: "highlight", quote: "q", source: JSON.stringify({ section: "duo ", page: 0 }) })}
      />,
    );
    expect(screen.getByTestId("paper-ref-b1").firstElementChild!.textContent).toBe("From the paper · No colour · p. 1");
  });

  it("keeps a section named otherwise", () => {
    inNote(
      <PaperQuoteView
        id="b1"
        props={props({ kind: "highlight", quote: "q", source: JSON.stringify({ section: "2 Method", page: 0 }) })}
      />,
    );
    expect(screen.getByTestId("paper-ref-b1").firstElementChild!.textContent).toBe("From the paper · No colour · §2 · p. 1");
  });
});

describe("putting a changed mark on the new translation, from its block (tr-many)", () => {
  const tr = {
    kind: "highlight",
    color: "purple",
    quote: "預測代理的姿態",
    lang: "繁體中文",
    orig: "We predict the agent pose ahead of time.",
    sourceRef: "h:3",
    pieces: JSON.stringify([{ quote: "預測代理的姿態", lang: "繁體中文", source_ref: "h:3" }]),
  };
  const base = { id: "mk_1", paper_content_id: 3, lang: "繁體中文", view: "html", deleted_at: null, note_id: 1 } as unknown as Mark;
  beforeEach(() => {
    useTrWordsStore.setState({ seen: {}, looked: {} });
    useTrManyStore.setState({ move: null, done: null });
  });
  afterEach(() => useMarksStore.setState({ marksByPaper: {} }));

  it("one box: what happened and 重新標到新譯文, which (or the source link) starts it in the reader", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [{ ...base, status: "translation_changed", pieces: [{ quote: "預測代理的姿態" }] }] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    const box = screen.getByTestId("translation-changed-b1");
    expect(box).toHaveTextContent("The translation has changed; this mark isn't on the paper for now");
    const button = within(box).getByRole("button", { name: "Mark it on the new translation" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    // (`from` by identity: a deep compare of a DOM node never ends.)
    expect(useTrManyStore.getState().move).toMatchObject({ paperId: 3, markId: "mk_1" });
    expect(useTrManyStore.getState().move!.from).toBe(button);
    act(() => useTrManyStore.setState({ move: null }));
    const source = screen.getByRole("button", { name: /Open in the paper/ });
    await act(async () => {
      fireEvent.click(source);
      await Promise.resolve();
    });
    expect(useTrManyStore.getState().move).toMatchObject({ markId: "mk_1" });
    expect(useTrManyStore.getState().move!.from).toBe(source);
  });

  it("lights up while its words are chosen, flashes once done, and its source link takes the focus", () => {
    useMarksStore.setState({ marksByPaper: { 3: [{ ...base, status: "translation_changed", pieces: [{ quote: "預測代理的姿態" }] }] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    const block = screen.getByTestId("paper-ref-b1");
    act(() => useTrManyStore.getState().requestMove(3, "mk_1", null));
    expect(block.dataset.moving).toBe("true");
    act(() => useTrManyStore.setState({ move: null }));
    act(() => useTrManyStore.getState().markDone("mk_1"));
    expect(block.dataset.done).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Open in the paper/ }));
  });

  it("once on new words: the box goes and the block shows only those words (tr-replace)", () => {
    const now = { quote: "預先估計代理的姿勢", tr_start: 0, tr_end: 9, tr_prefix: "", tr_suffix: "" };
    useMarksStore.setState({ marksByPaper: { 3: [{ ...base, status: "ok", pieces: [{ quote: "預測代理的姿態", tr_now: now }] }] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    expect(screen.queryByTestId("translation-changed-b1")).toBeNull();
    expect(screen.getByText("預先估計代理的姿勢")).toBeTruthy();
    expect(screen.queryByText("預測代理的姿態")).toBeNull();
    expect(screen.queryByText(/New translation/)).toBeNull();
  });
});

describe("a quote block whose original reference is lost (board item ref-lost)", () => {
  const tr = {
    kind: "text",
    style: "underline",
    color: "blue",
    quote: "預測代理的姿態",
    lang: "繁體中文",
    orig: "We predict the agent pose ahead of time.",
    sourceRef: "h:3",
    pieces: JSON.stringify([{ quote: "預測代理的姿態", orig: "We predict the agent pose ahead of time." }]),
  };
  const base = { id: "mk_1", paper_content_id: 3, lang: "繁體中文", view: "html", deleted_at: null, note_id: 1 } as unknown as Mark;
  beforeEach(() => {
    useTrWordsStore.setState({ seen: {}, looked: {} });
    useTrManyStore.setState({ move: null, done: null });
  });
  afterEach(() => useMarksStore.setState({ marksByPaper: {} }));

  it("its mark deleted: one box saying only that it isn't on the paper, and 重新標回論文 looks for its words there", async () => {
    // The paper's marks are loaded and this one is not among them.
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    const box = screen.getByTestId("translation-changed-b1");
    expect(box).toHaveAttribute("data-kind", "paper");
    expect(box).toHaveTextContent("This mark isn't on the paper for now");
    expect(box).not.toHaveTextContent(/delet|translation/i);
    const button = within(box).getByRole("button", { name: "Mark it on the paper again" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    const move = useTrManyStore.getState().move!;
    expect(move).toMatchObject({ paperId: 3, markId: "mk_1" });
    expect(move.from).toBe(button);
    // The mark as the block keeps it: what the reader looks for, and what comes back.
    expect(move.lost).toMatchObject({
      id: "mk_1",
      block_id: "b1",
      lang: "繁體中文",
      source_ref: "h:3",
      style: "underline",
      color: "blue",
      status: "ok",
      pieces: [{ quote: "預測代理的姿態" }],
    });
    // The source chip does the same.
    act(() => useTrManyStore.setState({ move: null }));
    const source = screen.getByRole("button", { name: /Open in the paper/ });
    await act(async () => {
      fireEvent.click(source);
      await Promise.resolve();
    });
    expect(useTrManyStore.getState().move!.from).toBe(source);
  });

  it("deleted after its translation changed: the approved tr-many words", () => {
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    inNote(<PaperQuoteView id="b1" props={props({ ...tr, translationChanged: true })} />);
    const box = screen.getByTestId("translation-changed-b1");
    expect(box).toHaveAttribute("data-kind", "tr");
    expect(box).toHaveTextContent("The translation has changed; this mark isn't on the paper for now");
    expect(within(box).getByRole("button", { name: "Mark it on the new translation" })).toBeTruthy();
  });

  it("put back on other words: the block shows only those words, no second line (tr-replace)", () => {
    const at = (quote: string) => ({ quote, tr_start: 0, tr_end: quote.length, tr_prefix: "", tr_suffix: "", via: "lost" as const });
    useMarksStore.setState({ marksByPaper: { 3: [{ ...base, status: "ok", pieces: [{ quote: "預測代理的姿態", tr_now: at("代理的姿勢") }] }] } });
    inNote(<PaperQuoteView id="b1" props={props(tr)} />);
    expect(screen.queryByTestId("translation-changed-b1")).toBeNull();
    expect(screen.getByText("代理的姿勢")).toBeTruthy();
    expect(screen.queryByText(/Now on/)).toBeNull();
  });
});

describe("a mark on the paper's own words put back from a lost reference", () => {
  const own = { kind: "text", color: "blue", quote: "agent pose", pieces: JSON.stringify([{ quote: "agent pose" }]) };
  const base = { id: "mk_1", paper_content_id: 3, lang: null, view: "html", deleted_at: null, note_id: 1, status: "ok" } as unknown as Mark;
  afterEach(() => useMarksStore.setState({ marksByPaper: {} }));

  it("shows one quote and never a second 'now on' line (tr-replace)", () => {
    useMarksStore.setState({ marksByPaper: { 3: [{ ...base, pieces: [{ quote: "the agent's pose", marked: "agent pose", via: "lost" }] }] } });
    inNote(<PaperQuoteView id="b1" props={props({ ...own, quote: "the agent's pose" })} />);
    expect(screen.getByText("the agent's pose")).toBeTruthy();
    expect(screen.queryByText(/Now on/)).toBeNull();
  });
});
