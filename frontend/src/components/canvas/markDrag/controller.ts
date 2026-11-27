/** Dragging a passage or a figure from the reader into a note (H5b.1 drag
 * to note; MarginNote / LiquidText drag excerpts, Notion's drop line).
 *
 * A press on the selected text (or on a figure) that moves 5px starts a
 * drag: a ghost follows the pointer and names where it would land. Over a
 * note in the notes pane a drop line shows the gap; over the 筆記 / 閱讀器
 * tabs (tabs layout) or a notes paper tab, a 0.5 s hover springs it open
 * (macOS spring-loaded folders), as a click on it would — the reader and
 * the notes stay synced. A drop on a paper tab files the mark at that
 * note's last edited place and opens it; a drop on the 筆記 tab files it
 * at the chat's destination. Escape or a drop anywhere else cancels: the
 * ghost flies back to where it came from.
 *
 * Pointer events of a press in the reader's iframe keep coming from that
 * iframe (in its coordinates) while it is shown, and from this document
 * once it is hidden: both are listened to. */
import { create } from "zustand";

import { prefersReducedMotion } from "@/lib/motion";
import { destinationPlace } from "@/store/markDest";
import { useNotesStore } from "@/store/notes";
import { useNotesPaneStore } from "@/store/notesPane";
import type { MarkColor } from "@/types/notes";

import { dropGap, type BlockBox } from "./dropLine";

/** How far the pointer moves before a press becomes a drag (px). */
export const DRAG_THRESHOLD = 5;
/** How long a hover on a tab takes to spring it open (ms). */
export const SPRING_MS = 500;
/** The ghost's exits (ms). */
export const SINK_MS = 160;
export const FLY_MS = 240;

export interface DropPlace {
  notePaperId: number;
  after: string | null;
  atStart?: boolean;
  /** Right after `after`, even an empty line (the drop line). */
  exact?: boolean;
}

export type DropTarget =
  | { type: "note"; notePaperId: number; after: string | null; atStart: boolean; line: { y: number; left: number; width: number } }
  | { type: "paperTab"; paperId: number; current: boolean }
  | { type: "notesTab" }
  | { type: "readerTab" }
  /** The chat's note: marks go to a paper's note. */
  | { type: "chatNote" }
  | null;

export interface DragSource {
  kind: "text" | "figure";
  paperId: number;
  /** The passage, or the figure's caption. */
  quote: string;
  /** A figure's image. */
  image?: string | null;
  color: MarkColor;
  /** Where it came from (window coordinates), for the fly-back. */
  sourceRect: () => DOMRect | null;
  /** Files the mark: at a place (a drop on a note or a paper tab), or at
   * the chat's destination without opening anything (`null`: a drop on the
   * 筆記 tab). */
  drop: (place: DropPlace | null) => Promise<boolean>;
  /** After it ended (dropped or not; `clicked`: it never moved). */
  done?: (r: { dropped: boolean; clicked: boolean }) => void;
}

export interface DragView {
  kind: "text" | "figure";
  paperId: number;
  quote: string;
  image: string | null;
  color: MarkColor;
  x: number;
  y: number;
  target: DropTarget;
  /** Following the pointer, sinking into its drop place, or flying back. */
  phase: "drag" | "sink" | "fly";
  /** Where a sink / fly goes (window coordinates). */
  to: { x: number; y: number } | null;
  /** The notes pane shows the reader's side (tabs layout, reader on top). */
  overReader: boolean;
}

export const useMarkDragStore = create<{ drag: DragView | null; took: number }>(() => ({ drag: null, took: 0 }));

interface Live {
  source: DragSource;
  frame: HTMLIFrameElement | null;
  x0: number;
  y0: number;
  x: number;
  y: number;
  started: boolean;
  target: DropTarget;
  springEl: HTMLElement | null;
  springTimer: ReturnType<typeof setTimeout> | null;
  scrollFrame: number;
  off: () => void;
}

let live: Live | null = null;
/** A spring is clicking a tab: that click is not the one after a drag. */
let springing = false;

/** Whether a drag is under way (a press armed or moving). */
export function markDragActive(): boolean {
  return live?.started === true;
}

/** A point of an event, in this window's coordinates. */
function point(e: PointerEvent | MouseEvent, frame: HTMLIFrameElement | null): { x: number; y: number } {
  const own = (e.target as Node | null)?.ownerDocument;
  if (frame && own && own !== document) {
    const r = frame.getBoundingClientRect();
    return { x: e.clientX + r.left, y: e.clientY + r.top };
  }
  return { x: e.clientX, y: e.clientY };
}

const notesPanel = () => document.querySelector<HTMLElement>("[data-note-pane-panel]");

/** The paper whose note the notes pane shows (null: the chat's note, or none). */
function panePaper(): number | null {
  const v = Number(notesPanel()?.dataset.notePaper);
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** The note's top-level blocks on screen, top to bottom. */
function blockBoxes(panel: HTMLElement): { boxes: BlockBox[]; editor: DOMRect | null } {
  const editor = panel.querySelector<HTMLElement>(".bn-editor");
  const group = editor?.querySelector<HTMLElement>(":scope > .bn-block-group") ?? editor?.querySelector<HTMLElement>(".bn-block-group");
  const boxes: BlockBox[] = [];
  for (const el of Array.from(group?.children ?? [])) {
    const id = (el as HTMLElement).dataset?.id;
    if (!id) continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 0) continue;
    boxes.push({ id, top: r.top, bottom: r.bottom });
  }
  return { boxes, editor: editor?.getBoundingClientRect() ?? null };
}

/** What is under the pointer. */
export function hitTest(x: number, y: number): DropTarget {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const panelTab = el.closest<HTMLElement>("#right-panel-tab-notes, #right-panel-tab-reader");
  if (panelTab) return panelTab.id.endsWith("notes") ? { type: "notesTab" } : { type: "readerTab" };
  const tab = el.closest<HTMLElement>("[data-notes-tabs] [role=tab]");
  const m = tab ? /-tab-paper-(\d+)$/.exec(tab.id) : null;
  if (m) {
    const id = Number(m[1]);
    // Its note, to say where the mark would land (looking creates none).
    const notes = useNotesStore.getState();
    if (notes.byTarget[`paper:${id}`] === undefined) void notes.loadTarget("paper", id).catch(() => undefined);
    return { type: "paperTab", paperId: id, current: panePaper() === id };
  }
  const panel = el.closest<HTMLElement>("[data-note-pane-panel]");
  if (panel) {
    const paper = panePaper();
    if (paper === null) return { type: "chatNote" };
    const { boxes, editor } = blockBoxes(panel);
    const gap = dropGap(boxes, y, editor?.top ?? panel.getBoundingClientRect().top + 8);
    const left = editor?.left ?? panel.getBoundingClientRect().left;
    const width = editor?.width ?? panel.getBoundingClientRect().width;
    return { type: "note", notePaperId: paper, after: gap.after, atStart: gap.atStart, line: { y: gap.y, left, width } };
  }
  return null;
}

/** The element a tab target names. */
function tabElement(t: DropTarget): HTMLElement | null {
  if (!t) return null;
  if (t.type === "notesTab") return document.getElementById("right-panel-tab-notes");
  if (t.type === "readerTab") return document.getElementById("right-panel-tab-reader");
  if (t.type === "paperTab") {
    return (
      Array.from(document.querySelectorAll<HTMLElement>("[data-notes-tabs] [role=tab]")).find((x) =>
        x.id.endsWith(`-tab-paper-${t.paperId}`),
      ) ?? null
    );
  }
  return null;
}

/** Whether a hover on this tab would switch something. */
function springs(t: DropTarget): boolean {
  if (!t) return false;
  const tab = useNotesPaneStore.getState().activeTab;
  if (t.type === "notesTab") return tab !== "notes";
  if (t.type === "readerTab") return tab !== "reader";
  return t.type === "paperTab" && !t.current;
}

function sameTab(a: DropTarget, b: DropTarget): boolean {
  if (!a || !b || a.type !== b.type) return false;
  return a.type !== "paperTab" || (b.type === "paperTab" && a.paperId === b.paperId);
}

function clearSpring(d: Live): void {
  if (d.springTimer) clearTimeout(d.springTimer);
  d.springTimer = null;
  if (d.springEl) {
    delete d.springEl.dataset.dragTarget;
    delete d.springEl.dataset.dragSpring;
  }
  d.springEl = null;
}

function spring(d: Live, t: DropTarget): void {
  const el = tabElement(t);
  if (d.springEl === el && el) return;
  clearSpring(d);
  if (!el) return;
  d.springEl = el;
  el.dataset.dragTarget = "";
  if (!springs(t)) return;
  el.dataset.dragSpring = "";
  d.springTimer = setTimeout(() => {
    d.springTimer = null;
    if (live !== d || !d.started) return;
    delete el.dataset.dragSpring;
    if (t?.type === "notesTab") useNotesPaneStore.getState().setActiveTab("notes");
    else if (t?.type === "readerTab") useNotesPaneStore.getState().setActiveTab("reader");
    // As a click on it would (both panes switch, as shipped).
    else if (t?.type === "paperTab") {
      springing = true;
      try {
        el.click();
      } finally {
        springing = false;
      }
    }
    // The pane changed under the pointer: read it again once drawn.
    requestAnimationFrame(() => {
      if (live === d) track(d);
    });
  }, SPRING_MS);
}

/** The note scrolls when the pointer nears its top or bottom edge. */
function autoScroll(d: Live): void {
  cancelAnimationFrame(d.scrollFrame);
  if (live !== d || d.target?.type !== "note") return;
  const scroller = notesPanel()?.querySelector<HTMLElement>(".bn-editor")?.closest<HTMLElement>("[data-note-scroll]") ?? scrollParent(notesPanel()?.querySelector(".bn-editor") ?? null);
  if (!scroller) return;
  const r = scroller.getBoundingClientRect();
  const v = d.y < r.top + 44 ? -Math.ceil((r.top + 44 - d.y) / 6) : d.y > r.bottom - 44 ? Math.ceil((d.y - (r.bottom - 44)) / 6) : 0;
  if (v) {
    scroller.scrollTop += v;
    track(d, false);
  }
  d.scrollFrame = requestAnimationFrame(() => autoScroll(d));
}

function scrollParent(el: Element | null): HTMLElement | null {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

function view(d: Live, patch: Partial<DragView> = {}): void {
  const s = d.source;
  // The reader is on top of Notes only while the Reader | Notes tabs are
  // on screen (side by side they are folded away, inert).
  const tabsShown = !!document.getElementById("right-panel-tab-notes") && !document.getElementById("right-panel-tab-notes")?.closest("[inert]");
  const overReader = tabsShown && useNotesPaneStore.getState().activeTab === "reader";
  useMarkDragStore.setState((cur) => ({
    drag: {
      kind: s.kind,
      paperId: s.paperId,
      quote: s.quote,
      image: s.image ?? null,
      color: s.color,
      x: d.x,
      y: d.y,
      target: d.target,
      phase: "drag",
      to: null,
      overReader,
      ...(cur.drag && cur.drag.phase !== "drag" ? { phase: cur.drag.phase, to: cur.drag.to } : {}),
      ...patch,
    },
  }));
}

function track(d: Live, scroll = true): void {
  const t = hitTest(d.x, d.y);
  const firstOverNote = t?.type === "note" && d.target?.type !== "note";
  if (t && (t.type === "notesTab" || t.type === "readerTab" || t.type === "paperTab")) {
    if (!sameTab(t, d.target)) clearSpring(d);
    spring(d, t);
  } else clearSpring(d);
  d.target = t;
  view(d);
  if (scroll && firstOverNote) autoScroll(d);
}

/** Ends a drag: the ghost leaves (sinks or flies), then the layer clears. */
function finish(d: Live, how: "sink" | "fly" | "none", to: { x: number; y: number } | null, r: { dropped: boolean; clicked: boolean }): void {
  clearSpring(d);
  cancelAnimationFrame(d.scrollFrame);
  d.off();
  document.body.style.userSelect = "";
  document.documentElement.removeAttribute("data-mark-dragging");
  if (live === d) live = null;
  if (how === "none" || prefersReducedMotion()) {
    useMarkDragStore.setState({ drag: null });
  } else {
    view(d, { phase: how, to });
    // The ghost clears itself once its exit has played (MarkDragLayer);
    // this is the backstop.
    setTimeout(() => {
      const cur = useMarkDragStore.getState().drag;
      if (cur && cur.phase === how) useMarkDragStore.setState({ drag: null });
    }, (how === "sink" ? SINK_MS : FLY_MS) + 1000);
  }
  d.source.done?.(r);
}

const centre = (r: DOMRect | null | undefined) => (r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);

/** Cancels the drag: the ghost flies back to its source (the reader comes
 * back first when the notes tab sprang over it). */
export function cancelMarkDrag(): void {
  const d = live;
  if (!d) return;
  if (!d.started) {
    finish(d, "none", null, { dropped: false, clicked: false });
    return;
  }
  const pane = useNotesPaneStore.getState();
  const back = () => {
    // Its source no longer shown (another paper sprang into the reader):
    // back toward the reader.
    const r = d.source.sourceRect();
    const home = r && r.width > 0 ? r : document.querySelector("[data-reader-body]")?.getBoundingClientRect();
    finish(d, "fly", centre(home), { dropped: false, clicked: false });
  };
  if (pane.open && pane.activeTab === "notes" && document.getElementById("right-panel-tab-reader")?.offsetParent) {
    pane.setActiveTab("reader");
    live = null;
    setTimeout(back, 60);
  } else back();
}

/** Files the mark once the ghost has sunk (and a tab flashed): saving
 * opens the note, and switching the panes would cut that motion short. */
function afterSink(fn: () => void): void {
  setTimeout(fn, prefersReducedMotion() ? 0 : SINK_MS + 20);
}

function drop(d: Live): void {
  const t = d.target;
  if (t?.type === "note") {
    finish(d, "sink", { x: t.line.left + 40, y: t.line.y }, { dropped: true, clicked: false });
    afterSink(() => void d.source.drop({ notePaperId: t.notePaperId, after: t.after, atStart: t.atStart, exact: true }));
    return;
  }
  if (t?.type === "paperTab") {
    const el = tabElement(t);
    finish(d, "sink", centre(el?.getBoundingClientRect()), { dropped: true, clicked: false });
    flash(el);
    // The note's last edited place (none: the server takes its end).
    const after = destinationPlace(t.paperId).blockId;
    afterSink(() => void d.source.drop({ notePaperId: t.paperId, after }));
    return;
  }
  if (t?.type === "notesTab" && useNotesPaneStore.getState().activeTab === "reader") {
    const el = tabElement(t);
    finish(d, "sink", centre(el?.getBoundingClientRect()), { dropped: true, clicked: false });
    flash(el);
    afterSink(() => void d.source.drop(null));
    return;
  }
  cancelMarkDrag();
}

/** A tab that took a drop flashes. */
function flash(el: HTMLElement | null): void {
  if (!el) return;
  delete el.dataset.dragTook;
  void el.offsetWidth;
  el.dataset.dragTook = "";
  setTimeout(() => delete el.dataset.dragTook, 520);
  useMarkDragStore.setState((s) => ({ took: s.took + 1 }));
}

/** A press on something draggable: a drag starts once it moves 5px. */
export function armMarkDrag(source: DragSource, e: PointerEvent, frame: HTMLIFrameElement | null): void {
  if (live) cancelMarkDrag();
  const p = point(e, frame);
  const d: Live = {
    source,
    frame,
    x0: p.x,
    y0: p.y,
    x: p.x,
    y: p.y,
    started: false,
    target: null,
    springEl: null,
    springTimer: null,
    scrollFrame: 0,
    off: () => undefined,
  };
  live = d;
  const docs = [document, ...(frame?.contentDocument && frame.contentDocument !== document ? [frame.contentDocument] : [])];
  const onMove = (ev: PointerEvent) => {
    if (live !== d) return;
    const q = point(ev, frame);
    d.x = q.x;
    d.y = q.y;
    if (!d.started) {
      if (Math.hypot(q.x - d.x0, q.y - d.y0) < DRAG_THRESHOLD) return;
      d.started = true;
      document.body.style.userSelect = "none";
      // Another paper's reader frame under the pointer would swallow the
      // moves and the release (markDrag.css): the frames let them through.
      document.documentElement.setAttribute("data-mark-dragging", "");
    }
    track(d);
  };
  const onUp = () => {
    if (live !== d) return;
    if (!d.started) {
      finish(d, "none", null, { dropped: false, clicked: true });
      return;
    }
    drop(d);
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || live !== d || !d.started) return;
    ev.preventDefault();
    ev.stopPropagation();
    cancelMarkDrag();
  };
  // A drag that ended over the source is no click on it.
  const onClick = (ev: MouseEvent) => {
    if (d.started && !springing) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };
  const noNative = (ev: Event) => ev.preventDefault();
  for (const doc of docs) {
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onUp, true);
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("dragstart", noNative, true);
  }
  const clickDoc = frame?.contentDocument ?? document;
  clickDoc.addEventListener("click", onClick, true);
  d.off = () => {
    for (const doc of docs) {
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onUp, true);
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("dragstart", noNative, true);
    }
    // The click after the release comes next: let it be swallowed first.
    setTimeout(() => clickDoc.removeEventListener("click", onClick, true), 0);
  };
}
