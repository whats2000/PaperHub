/** The colour pill and the row it opens (board item mark-restyle). */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MarkRestylePopover } from "@/components/canvas/MarkRestylePopover";
import { MarkStylePill } from "@/components/canvas/MarkStylePill";
import { NoteEditorContext, type MarkProps } from "@/components/notes/blocks/markProps";
import { PaperFigureView, PaperQuoteView } from "@/components/notes/blocks/RefViews";
import { readLook, useMarkLook } from "@/hooks/useMarkLook";
import { useCanvasStore } from "@/store/canvas";
import { registerMarkAnchors, revealIfAway, type ClientRect } from "@/store/markNav";
import { useMarkRestyleStore } from "@/store/markRestyle";
import { resetMarkHistory, resetMarkOps, useMarksStore } from "@/store/marks";
import { useNotesPaneStore } from "@/store/notesPane";
import { useNotesStore } from "@/store/notes";
import type { Mark, MarkColorInfo } from "@/types/notes";

const { restyleMark } = vi.hoisted(() => ({ restyleMark: vi.fn() }));
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), restyleMark }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), message: vi.fn() }) }));

const COLORS: MarkColorInfo[] = [
  { color: "green", name: "Key result", visible: true },
  { color: "blue", name: "Methods we reuse", visible: true },
  { color: "c_teal", name: "To verify", visible: false, hex: "#1f8a8a" },
];
const mark = (over: Partial<Mark> = {}): Mark => ({
  id: "mk_1",
  paper_content_id: 3,
  block_id: "q1",
  kind: "text",
  style: "wavy",
  color: "green",
  view: "html",
  pieces: [],
  lang: null,
  source_ref: null,
  section_key: null,
  status: "ok",
  created_at: "",
  deleted_at: null,
  ...over,
});

function seed(m: Mark = mark()) {
  useMarksStore.setState({ marksByPaper: { 3: [m] } });
}

beforeEach(() => {
  resetMarkOps();
  resetMarkHistory();
  useMarkRestyleStore.setState({ open: null });
  useMarksStore.setState({ marksByPaper: {}, colors: COLORS, penColor: "blue", penSession: [] });
  useNotesStore.setState({ notes: {}, byTarget: {}, colorNames: {}, reloads: {} });
  restyleMark.mockReset();
  restyleMark.mockImplementation((id: string, patch: Partial<Mark>) => {
    const m = Object.values(useMarksStore.getState().marksByPaper).flat().find((x) => x.id === id);
    return Promise.resolve({ mark: { ...(m ?? mark()), ...patch }, redrawn: [] });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Pill({ id = "mk_1", at = "card" as const }: { id?: string; at?: "card" | "pane" }) {
  const look = useMarkLook(id, { kind: "text", style: "wavy", color: "green" });
  return <MarkStylePill markId={id} look={look} at={at} blockId={at === "card" ? undefined : `b_${id}`} />;
}
function App({ children = <Pill /> }: { children?: React.ReactNode }) {
  return (
    <>
      {children}
      <button type="button">outside</button>
      <MarkRestylePopover />
    </>
  );
}
const pill = () => document.querySelector<HTMLElement>("[data-mark-pill]")!;
const row = () => screen.queryByRole("dialog");
/** A pointer click (a keyboard one has no detail). */
const click = (el: HTMLElement) => fireEvent.click(el, { detail: 1 });

describe("the colour pill", () => {
  it("is a button naming the colour, with its mark's id", () => {
    seed();
    render(<App />);
    const b = screen.getByRole("button", { name: "Change style and colour: Key result" });
    expect(b).toBe(pill());
    expect(b).toHaveAttribute("data-mark-pill", "mk_1");
    expect(b).toHaveAttribute("aria-haspopup", "dialog");
    expect(b).toHaveAttribute("aria-expanded", "false");
    expect(b).toHaveAttribute("title", "Change style and colour");
    expect(b.querySelector("svg")).not.toBeNull();
    expect(b.querySelector<HTMLElement>("[data-dot]")!.style.background).toBe("var(--hl-green)");
  });

  it("with no colour it reads No colour with a hollow dot, and still opens", () => {
    seed(mark({ color: null }));
    render(<App />);
    expect(pill()).toHaveTextContent("No colour");
    expect(pill().querySelector("[data-dot]")).toHaveAttribute("data-dot", "none");
    click(pill());
    expect(row()).not.toBeNull();
  });

  it("shows a hidden, custom colour by the user's own name", () => {
    seed(mark({ color: "c_teal" }));
    render(<App />);
    expect(pill()).toHaveTextContent("To verify");
    click(pill());
    expect(within(row()!).getByRole("button", { name: "Colour: To verify" })).toHaveAttribute("aria-pressed", "true");
  });

  it("a press neither moves the editor's caret nor drags the block", () => {
    seed();
    render(<App />);
    expect(fireEvent.mouseDown(pill())).toBe(false);
    expect(pill()).toHaveAttribute("draggable", "false");
    // Its parts take no pointer events: the editor sees a button.
    expect(pill().className).toContain("*:pointer-events-none");
    click(pill());
    expect(document.activeElement).toBe(pill());
  });
});

describe("the restyle row", () => {
  it("offers the styles and every colour, the mark's own pressed, and ○; no + here", () => {
    seed();
    render(<App />);
    click(pill());
    expect(pill()).toHaveAttribute("aria-expanded", "true");
    const r = within(row()!);
    expect(r.getAllByRole("button", { pressed: true }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Wavy",
      "Colour: Key result",
    ]);
    for (const name of ["Highlight", "Underline", "Bar", "Colour: Methods we reuse", "Colour: To verify", "No colour"]) {
      expect(r.getByRole("button", { name })).toBeEnabled();
    }
    expect(r.queryByRole("button", { name: "Add a colour" })).toBeNull();
  });

  it("a pick applies at once on the mark and its pill, and the row stays open", async () => {
    seed();
    render(<App />);
    click(pill());
    fireEvent.click(screen.getByRole("button", { name: "Bar" }));
    fireEvent.click(screen.getByRole("button", { name: "Colour: Methods we reuse" }));
    expect(useMarksStore.getState().marksByPaper[3]![0]).toMatchObject({ style: "bar", color: "blue" });
    expect(pill()).toHaveTextContent("Methods we reuse");
    expect(screen.getByRole("button", { name: "Bar" })).toHaveAttribute("aria-pressed", "true");
    expect(row()).toHaveAttribute("data-state", "open");
    await waitFor(() => expect(restyleMark.mock.calls.map((c) => c[1] as unknown)).toEqual([{ style: "bar" }, { color: "blue" }]));
  });

  it("says which colour the next mark takes", () => {
    seed();
    render(<App />);
    click(pill());
    const line = () => screen.getByTestId("mark-restyle-next").textContent;
    // The mark is green, the remembered colour is still blue.
    expect(line()).toBe("The next mark still uses “Methods we reuse”");
    fireEvent.click(screen.getByRole("button", { name: "Colour: To verify" }));
    expect(line()).toBe("The next mark uses this colour too");
    fireEvent.click(screen.getByRole("button", { name: "No colour" }));
    expect(line()).toBe("The next mark still uses “To verify”");
  });

  it("a highlight's ○ is off and says why; pressing it changes nothing", () => {
    seed(mark({ style: "highlight" }));
    render(<App />);
    click(pill());
    const none = screen.getByRole("button", { name: "A highlight needs a colour" });
    expect(none).toHaveAttribute("aria-disabled", "true");
    expect(none).toHaveAttribute("title", "A highlight needs a colour");
    fireEvent.click(none);
    expect(useMarksStore.getState().marksByPaper[3]![0]!.color).toBe("green");
    expect(restyleMark).not.toHaveBeenCalled();
    expect(row()).not.toBeNull();
  });

  it.each(["figure", "equation", "region"] as const)("a %s has colours and ○ only", (kind) => {
    seed(mark({ kind, style: null }));
    render(<App />);
    click(pill());
    expect(row()).toHaveAccessibleName("Change colour");
    expect(screen.queryByRole("button", { name: "Wavy" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "No colour" }));
    expect(useMarksStore.getState().marksByPaper[3]![0]!.color).toBeNull();
  });

  it("from the keyboard, focus goes to the current choice; arrows move; Tab past the end goes back to the pill", async () => {
    seed();
    render(<App />);
    fireEvent.click(pill(), { detail: 0 });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Wavy" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Bar" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(pill());
    await waitFor(() => expect(row()).toBeNull());
  });

  it("Escape closes the row alone, with its exit, and focus goes back to the pill", async () => {
    seed();
    const others = vi.fn();
    window.addEventListener("keydown", others);
    document.addEventListener("keydown", others);
    render(<App />);
    click(pill());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(others).not.toHaveBeenCalled();
    expect(pill()).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(pill());
    expect(screen.getByTestId("mark-restyle")).toHaveAttribute("data-state", "closed");
    await waitFor(() => expect(screen.queryByTestId("mark-restyle")).toBeNull());
    // The next Escape is anyone's again.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(others).toHaveBeenCalled();
    window.removeEventListener("keydown", others);
    document.removeEventListener("keydown", others);
  });

  it("closes on a press outside and on the pill again, not on a press in the row", () => {
    seed();
    render(<App />);
    const isOpen = () => useMarkRestyleStore.getState().open !== null;
    click(pill());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Bar" }));
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(screen.getByText("outside"));
    expect(isOpen()).toBe(false);
    fireEvent.pointerDown(pill());
    click(pill());
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(pill());
    click(pill());
    expect(isOpen()).toBe(false);
  });

  it("closes when the focus moves into the paper's frame, not when the window loses it", () => {
    seed();
    render(<App />);
    click(pill());
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(useMarkRestyleStore.getState().open).not.toBeNull();
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(useMarkRestyleStore.getState().open).toBeNull();
    frame.remove();
  });

  it("another pill's row opens as the first one shrinks back, each on its own mark", () => {
    useMarksStore.setState({ marksByPaper: { 3: [mark(), mark({ id: "mk_2", color: "blue" })] } });
    render(
      <App>
        <Pill at="pane" />
        <Pill id="mk_2" at="pane" />
      </App>,
    );
    const pills = document.querySelectorAll<HTMLElement>("[data-mark-pill]");
    click(pills[0]!);
    click(pills[1]!);
    expect(screen.getAllByTestId("mark-restyle").map((r) => [r.dataset.restyle, r.dataset.state])).toEqual(
      expect.arrayContaining([
        ["mk_1", "closed"],
        ["mk_2", "open"],
      ]),
    );
    expect(pills[0]).toHaveAttribute("aria-expanded", "false");
    expect(pills[1]).toHaveAttribute("aria-expanded", "true");
  });

  it("plays its exit even when its pill is gone (another note or tab opened)", async () => {
    seed();
    const { rerender } = render(<App />);
    click(pill());
    rerender(<App>{null}</App>);
    await waitFor(() => expect(screen.getByTestId("mark-restyle")).toHaveAttribute("data-state", "closed"));
    await waitFor(() => expect(screen.queryByTestId("mark-restyle")).toBeNull());
  });

  it("reduced motion: it is gone at once", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    seed();
    render(<App />);
    click(pill());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("mark-restyle")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("opens under its pill growing from the pill's middle, above it with no room, inside the note", () => {
    seed();
    const R = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height);
    let pillAt = R(500, 100, 80, 18);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.hasAttribute("data-mark-pill")) return pillAt;
      if (this.getAttribute("data-testid") === "note-editor") return R(300, 50, 400, 500);
      return R(0, 0, 0, 0);
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    const pane = (
      <div data-testid="note-editor" data-variant="pane">
        <Pill at="pane" />
      </div>
    );
    const { unmount } = render(<App>{pane}</App>);
    click(pill());
    let r = row()!;
    expect([r.dataset.side, r.style.top, r.style.left]).toEqual(["below", "122px", "432px"]); // 700 - 260 - 8
    expect(r.style.transformOrigin).toBe("108px 0px".replace("0px", "0")); // the pill's middle
    unmount();
    act(() => useMarkRestyleStore.setState({ open: null }));
    pillAt = R(320, 500, 80, 18);
    render(<App>{pane}</App>);
    click(pill());
    r = row()!;
    expect([r.dataset.side, r.style.top, r.style.left]).toEqual(["above", "436px", "320px"]);
    expect(r.style.transformOrigin).toBe("40px 100%");
  });
});

describe("the pill on a reference block", () => {
  const props = (over: Partial<MarkProps> = {}): MarkProps => ({
    markId: "mk_1",
    color: "green",
    kind: "text",
    style: "wavy",
    quote: "a passage",
    pieces: "[]",
    source: JSON.stringify({ section: "2 Method" }),
    lang: "",
    orig: "",
    sourceRef: "",
    translationChanged: false,
    anchorLost: false,
    piecesLost: 0,
    paperId: 0,
    ...over,
  });
  const inNote = (node: React.ReactNode) =>
    render(
      <NoteEditorContext.Provider value={{ noteId: 1, paperContentId: 3, paperTitle: "Duo" }}>
        {node}
        <MarkRestylePopover />
      </NoteEditorContext.Provider>,
    );

  /** The tag line without its hover actions (Edit range, Inline citation). */
  const headText = (row: Element) =>
    [...row.childNodes].filter((n) => !(n instanceof Element && n.hasAttribute("data-head-act"))).map((n) => n.textContent).join("");

  it("stands where the colour's name was, and the block follows its mark, not its own props", () => {
    seed(mark({ color: "blue", style: "bar" }));
    inNote(<PaperQuoteView id="q1" props={props()} />);
    const ref = screen.getByTestId("paper-ref-q1");
    expect(headText(ref.firstElementChild!)).toBe("From the paper · Methods we reuse · §2");
    expect([ref.dataset.style, ref.dataset.color]).toEqual(["bar", "blue"]);
    click(pill());
    fireEvent.click(screen.getByRole("button", { name: "Colour: Key result" }));
    expect(ref.dataset.color).toBe("green");
    expect(ref.style.getPropertyValue("--mc")).toBe("var(--hl-green)");
  });

  it("keeps the colour with its label, so where it is on a line of its own starts with its dot and name", () => {
    inNote(<PaperQuoteView id="q1" props={props()} />);
    const row = screen.getByTestId("paper-ref-q1").firstElementChild!;
    // The row wraps between its two groups, never inside the pill's.
    const what = row.querySelector("[data-head-what]")!;
    expect(what.contains(pill())).toBe(true);
    expect(what.textContent).toBe("From the paper · Key result");
    expect(row.querySelector("[data-head-where]")!.textContent).toBe(" · §2");
    expect(headText(row)).toBe("From the paper · Key result · §2");
  });

  it("has no dot after it with no section or page", () => {
    inNote(<PaperQuoteView id="q1" props={props({ source: "{}" })} />);
    expect(headText(screen.getByTestId("paper-ref-q1").firstElementChild!)).toBe("From the paper · Key result");
  });

  it("a figure's block has it too", () => {
    seed(mark({ kind: "figure", style: null }));
    inNote(<PaperFigureView id="q1" props={props({ kind: "figure", style: "" })} />);
    expect(pill()).toHaveTextContent("Key result");
  });

  it("works for a mark filed here from another paper, and for one on a translation", async () => {
    useMarksStore.setState({ marksByPaper: { 3: [], 9: [mark({ paper_content_id: 9, lang: "zh-TW", status: "translation_changed" })] } });
    inNote(<PaperQuoteView id="q1" props={props({ paperId: 9, lang: "zh-TW", translationChanged: true })} />);
    click(pill());
    fireEvent.click(screen.getByRole("button", { name: "Colour: Methods we reuse" }));
    expect(useMarksStore.getState().marksByPaper[9]![0]).toMatchObject({ color: "blue", status: "translation_changed", lang: "zh-TW" });
    await waitFor(() => expect(restyleMark).toHaveBeenCalledWith("mk_1", { color: "blue" }, expect.anything()));
  });

  it("a block whose mark is gone, or with no mark, keeps its plain label", () => {
    useMarksStore.setState({ marksByPaper: { 3: [] } });
    inNote(<PaperQuoteView id="q1" props={props()} />);
    expect(pill()).toBeNull();
    expect(screen.getByTestId("paper-ref-q1").firstElementChild!.textContent).toBe("From the paper · Key result · §2");
    inNote(<PaperQuoteView id="q2" props={props({ markId: "" })} />);
    expect(pill()).toBeNull();
  });
});

describe("readLook", () => {
  it("reads empty props, and marks from before kind and style", () => {
    expect(readLook({ kind: "", style: "", color: "" })).toEqual({ kind: "text", style: "highlight", color: null });
    expect(readLook({ kind: "quote", color: "green" })).toEqual({ kind: "text", style: "underline", color: "green" });
    expect(readLook({ kind: "figure", style: "wavy", color: "blue" })).toEqual({ kind: "figure", style: null, color: "blue" });
  });
});

describe("revealIfAway", () => {
  const rect = (top: number, bottom: number): ClientRect => ({ top, bottom, left: 0, right: 10, width: 10, height: bottom - top });
  const scrollTo = vi.fn();
  let at: ClientRect[];
  let off: () => void;
  beforeEach(() => {
    scrollTo.mockReset();
    seed();
    useCanvasStore.setState({ open: true, width: 700, readerView: { paperId: 3, kind: "html" } });
    useNotesPaneStore.setState({ open: false });
    off = registerMarkAnchors(3, {
      kind: "html",
      viewport: () => rect(100, 500),
      find: () => ({ rects: at, viewport: rect(100, 500) }),
      scrollTo,
    });
  });
  afterEach(() => off());

  it("scrolls the reader to a mark out of view, and leaves one in view alone", () => {
    at = [rect(200, 216)];
    revealIfAway("mk_1");
    expect(scrollTo).not.toHaveBeenCalled();
    at = [rect(900, 916)];
    revealIfAway("mk_1");
    expect(scrollTo).toHaveBeenCalledWith("mk_1");
  });

  it("never moves a reader that is behind the notes tab, closed, or on another paper", () => {
    at = [rect(900, 916)];
    useNotesPaneStore.setState({ open: true, activeTab: "notes" });
    revealIfAway("mk_1");
    useNotesPaneStore.setState({ open: false });
    useCanvasStore.setState({ open: false });
    revealIfAway("mk_1");
    useCanvasStore.setState({ open: true, readerView: { paperId: 8, kind: "html" } });
    revealIfAway("mk_1");
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
