/** Choosing the words a mark is on (board items tr-many, tr-replace): any
 * mark's range, and a mark whose words are gone, in the HTML reader, a PDF
 * page and a PDF paragraph's translation card alike. OVERLAY ONLY: the
 * words are never touched.
 *
 * `buildStrip` is the one confirm strip: the mark's label and style, 取消
 * and 確認, and a short line on the handles. A mark whose words were lost
 * also says this is the closest place found and shows 當時標的字 beside
 * 現在選到的字, the differences marked (`wordDiff`). A yellow line when the
 * translation changed while confirming. It opens and closes with its
 * height.
 *
 * `attachPicker` puts a knob at each end of the words: the start knob above
 * the first line, the end knob below the last (as Apple Books / iOS), each
 * a 24px box off the text, the line to the words drawn but not taking the
 * pointer, so words at either end stay selectable. Dragging a knob (past
 * 4px) moves that end (past the other end, they swap). `quiet` (a mark just
 * clicked): only the knobs, faint; the words keep the page's own selection.
 * Once woken (`wake`): the chosen words drawn in the mark's style, and a
 * drag across the words chooses new ones; a plain click keeps them. On a
 * knob: ←→ one character, Ctrl+←→ to the next punctuation, Home / End to
 * the paragraph's ends, Enter confirms. */
import { prefersReducedMotion } from "@/lib/motion";
import { rangeAt, type TextIndex } from "@/lib/marks/anchor";
import { rangeRects } from "@/lib/rangeRects";
import type { Span } from "@/lib/marks/suggest";
import type { MarkStyle } from "@/types/notes";

export const STYLE_ID = "ph-rt-style";
export const OPEN_MS = 200;
const FADE_MS = 150;
const PUNCT = /[，。；？！：、,.;:!?]/;

// ---- the pure parts --------------------------------------------------------

/** Where Ctrl+←→ stops: the start, after each punctuation, the end. */
export function stops(text: string): number[] {
  const out = new Set([0, text.length]);
  for (let i = 0; i < text.length; i++) if (PUNCT.test(text[i]!)) out.add(i + 1);
  return [...out].sort((a, b) => a - b);
}

/** One end of `span` moved to `at` (clamped to `0..n`); past the other end,
 * the two swap. Never empty. Returns the span and which end is moving now. */
export function moveEnd(span: Span, which: "start" | "end", at: number, n: number): { span: Span; which: "start" | "end" } {
  const o = Math.max(0, Math.min(n, at));
  let { start, end } = span;
  if (which === "start") start = o;
  else end = o;
  let w = which;
  if (start > end) {
    [start, end] = [end, start];
    w = which === "start" ? "end" : "start";
  }
  if (end - start < 1) {
    if (w === "start") start = Math.max(0, end - 1);
    else end = Math.min(n, start + 1);
    if (end - start < 1) end = Math.min(n, start + 1);
  }
  return { span: { start, end }, which: w };
}

/** Where a key on a handle at `cur` moves it (null: not one of its keys). */
export function keyTarget(key: string, ctrl: boolean, cur: number, text: string): number | null {
  const b = stops(text);
  if (key === "ArrowLeft") return ctrl ? ([...b].reverse().find((x) => x < cur) ?? 0) : cur - 1;
  if (key === "ArrowRight") return ctrl ? (b.find((x) => x > cur) ?? text.length) : cur + 1;
  if (key === "Home") return 0;
  if (key === "End") return text.length;
  return null;
}

// ---- styles ----------------------------------------------------------------

/** The strip and the handles. Colours are variables: the paper (an iframe,
 * light; the dark theme inverts the whole page) keeps the defaults, the app
 * sets them from its theme (`.ph-rt-app`). */
const STYLE = `
.ph-rt { --rt-bg: #fff; --rt-fg: #171717; --rt-muted: #6b6b6b; --rt-border: #d4d4d4; --rt-hover: #f5f5f5;
  --rt-ok-bg: #171717; --rt-ok-fg: #fff; --rt-warn: #b45309; --rt-ring: #8f8f8f;
  display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows ${OPEN_MS}ms ease-out, opacity ${OPEN_MS}ms ease-out; }
.ph-rt-app .ph-rt, .ph-rt.ph-rt-app { --rt-bg: var(--card); --rt-fg: var(--foreground); --rt-muted: var(--muted-foreground);
  --rt-border: var(--border); --rt-hover: var(--accent); --rt-ok-bg: var(--primary); --rt-ok-fg: var(--primary-foreground);
  --rt-ring: var(--ring); }
.dark .ph-rt-app .ph-rt, .dark .ph-rt.ph-rt-app { --rt-warn: #fcd34d; }
.ph-rt[data-state="open"] { grid-template-rows: 1fr; opacity: 1; }
.ph-rt > div { min-height: 0; overflow: hidden; }
.ph-rt-bar { margin: 2px 0 16px; border: 1px solid var(--rt-border); border-radius: 8px; background: var(--rt-bg); padding: 8px 10px;
  display: flex; flex-direction: column; gap: 6px; color: var(--rt-muted);
  font: 12.5px/1.5 system-ui, -apple-system, "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif; }
.ph-rt-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ph-rt-sp { flex: 1; }
.ph-rt-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--rt-fg); }
.ph-rt-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.ph-rt-bar button { display: inline-flex; align-items: center; border: 1px solid var(--rt-border); border-radius: 6px; padding: 2px 8px;
  font: inherit; font-size: 12px; background: var(--rt-bg); color: var(--rt-fg); cursor: pointer; transition: background-color 150ms ease-out, opacity 150ms ease-out; }
.ph-rt-bar button:hover { background: var(--rt-hover); }
.ph-rt-bar button.ph-rt-ok { background: var(--rt-ok-bg); border-color: var(--rt-ok-bg); color: var(--rt-ok-fg); }
.ph-rt-bar button.ph-rt-ok:hover { opacity: .9; }
.ph-rt-bar button.ph-rt-ok:disabled { opacity: .45; cursor: not-allowed; }
.ph-rt-bar button:focus-visible { outline: 2px solid var(--rt-ring); outline-offset: 1px; }
.ph-rt-found { font-size: 12px; font-weight: 600; color: var(--rt-fg); }
.ph-rt-cmp { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 6px 12px; }
.ph-rt-cmp .ph-rt-k { display: block; font-size: 11px; }
.ph-rt-cmp p { margin: 2px 0 0; border-left: 3px solid var(--rt-mc, var(--rt-border)); padding-left: 7px; font-size: 13px; line-height: 1.6;
  color: var(--rt-fg); max-height: 6.4em; overflow: auto; overflow-wrap: anywhere; }
.ph-rt-cmp del { color: var(--rt-muted); text-decoration: line-through; background: color-mix(in srgb, #ec4899 22%, transparent); border-radius: 2px; }
.ph-rt-cmp ins { text-decoration: none; background: color-mix(in srgb, #22c55e 30%, transparent); border-radius: 2px; }
.ph-rt-tip { font-size: 11.5px; }
.ph-rt-tip.ph-rt-none { color: var(--rt-fg); }
.ph-rt-stw { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows ${OPEN_MS}ms ease-out, opacity ${OPEN_MS}ms ease-out; }
.ph-rt-stw[data-state="open"] { grid-template-rows: 1fr; opacity: 1; }
.ph-rt-stw > div { min-height: 0; overflow: hidden; }
.ph-rt-stale { display: flex; gap: 5px; align-items: flex-start; color: var(--rt-warn); }
.ph-rt-stale svg { width: 13px; height: 13px; flex: none; margin-top: 3px; }
.ph-rt-pre { position: absolute; pointer-events: none; }
/* A 0x0 layer whose children sit outside it: the HTML paper puts
   content-visibility: auto on its top-level blocks (withBaseHref), whose
   paint containment would clip all of them. */
.ph-rt-layer { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none;
  content-visibility: visible; contain-intrinsic-size: none; }
/* The knob: a 24px box off the text (above the start, below the end); only
   it takes the pointer. The line to the words (.ph-rt-hb) never does. */
.ph-rt-hd { position: absolute; z-index: 3; width: 24px; height: 24px; margin: 0; padding: 0; border: 0; background: none; cursor: grab;
  touch-action: none; pointer-events: none; opacity: 0; transition: opacity ${FADE_MS}ms ease-out; }
.ph-rt-hd[data-on] { opacity: 1; pointer-events: auto; }
.ph-rt-hd[data-on][data-quiet] { opacity: .75; }
.ph-rt-hd[data-on][data-quiet]:hover, .ph-rt-hd[data-on][data-quiet]:focus-visible:not([data-pointer]), .ph-rt-hd[data-drag] { opacity: 1; }
/* A teardrop whose point meets the line: the start's above it, pointing
   down; the end's below it, pointing up. */
.ph-rt-hd::after { content: ""; position: absolute; left: 5px; top: 8px; width: 14px; height: 14px; border-radius: 50% 50% 0 50%;
  transform: rotate(45deg); background: var(--rt-hd); transition: left 150ms ease-out, top 150ms ease-out, width 150ms ease-out, height 150ms ease-out; }
.ph-rt-hd[data-end="end"]::after { top: 3px; border-radius: 0 50% 50% 50%; }
.ph-rt-hd[data-quiet]::after { left: 6px; top: 10px; width: 12px; height: 12px; }
.ph-rt-hd[data-end="end"][data-quiet]::after { top: 2px; }
.ph-rt-hd[data-on]:hover::after, .ph-rt-hd[data-drag]::after, .ph-rt-hd:focus-visible:not([data-pointer])::after { left: 3px; top: 3px; width: 18px; height: 18px; }
.ph-rt-hd[data-end="end"][data-on]:hover::after, .ph-rt-hd[data-end="end"][data-drag]::after, .ph-rt-hd[data-end="end"]:focus-visible:not([data-pointer])::after { top: 4px; }
.ph-rt-hd[data-drag], .ph-rt-hd:active { cursor: grabbing; }
.ph-rt-hd:focus { outline: none; }
/* The keyboard ring: a knob focused by the pointer (data-pointer, its
   focus moved by code during a drag) never shows it. */
.ph-rt-hd:focus-visible:not([data-pointer])::after { box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--rt-ring, #8f8f8f); }
.ph-rt-hb { position: absolute; z-index: 2; width: 2px; margin-left: -1px; border-radius: 1px; background: var(--rt-hd); pointer-events: none;
  opacity: 0; transition: opacity ${FADE_MS}ms ease-out; }
.ph-rt-hb[data-on] { opacity: 1; }
.ph-rt-hb[data-on][data-quiet] { opacity: .4; }
/* A light tint over the chosen words while the knobs show; fainter on a
   mark just clicked. Over the mark's own colour, so it shows on a highlight. */
.ph-rt-tints { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 1; pointer-events: none; opacity: 0;
  transition: opacity ${FADE_MS}ms ease-out; }
.ph-rt-tints[data-on] { opacity: 1; }
.ph-rt-tint { position: absolute; border-radius: 2px; pointer-events: none; background: color-mix(in srgb, var(--rt-hd) 24%, transparent); }
.ph-rt-tint[data-quiet] { background: color-mix(in srgb, var(--rt-hd) 18%, transparent); }
.ph-rt-text { cursor: text; user-select: none; -webkit-user-select: none; }
@media (prefers-reduced-motion: reduce) { .ph-rt, .ph-rt-stw, .ph-rt-hd, .ph-rt-hd::after, .ph-rt-hb, .ph-rt-tints, .ph-rt-bar button { transition: none; } }
`;

export function ensurePickStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE;
  (doc.head ?? doc.documentElement).appendChild(style);
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const ALERT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

/** Opens (or closes) a grid-rows wrapper with its height. */
function toggle(w: HTMLElement, open: boolean, after?: () => void): void {
  if (prefersReducedMotion()) {
    w.setAttribute("data-state", open ? "open" : "closed");
    after?.();
    return;
  }
  if (open) {
    void w.offsetHeight;
    (w.ownerDocument.defaultView ?? window).requestAnimationFrame(() => w.setAttribute("data-state", "open"));
  } else w.setAttribute("data-state", "closed");
  if (after) setTimeout(after, OPEN_MS + 20);
}

// ---- the strip ---------------------------------------------------------------

export interface StripLabels {
  /** The strip's accessible name (編輯標記範圍). */
  group: string;
  /** The mark: its colour's label and its style. */
  label: string;
  cancel: string;
  confirm: string;
  /** Its words lost: 系統找到的最接近位置，請對照後確認. */
  found: string;
  /** 當時標的字 */
  then: string;
  /** 現在選到的字 */
  now: string;
  tip: string;
  /** No words close to the marked ones: the user drags them. */
  none: string;
  stale: string;
}

export interface Strip {
  el: HTMLElement;
  ok: HTMLButtonElement;
  cancel: HTMLButtonElement;
  open: () => void;
  /** Closes with its height, then is removed. */
  close: () => void;
  setReady: (ready: boolean) => void;
  setStale: (on: boolean) => void;
  /** Nothing chosen (no close words found): the tip asks for a drag. */
  setNone: (on: boolean) => void;
  /** The words chosen now (compared with the words marked then). */
  setNow: (words: string) => void;
}

export interface DiffPart {
  text: string;
  kind: "same" | "del" | "ins";
}

/** Latin words whole, every other character on its own (CJK). */
const tokens = (t: string) => t.match(/[\p{L}\p{N}’'-]+(?<![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])|\s+|./gu) ?? [];

/** The words marked then against the words chosen now: what was dropped
 * (`del`, in `then`) and what was added (`ins`, in `now`), by the longest
 * common run of tokens. Neighbouring parts of one kind are joined. */
export function wordDiff(then: string, now: string): [DiffPart[], DiffPart[]] {
  const split = (t: string) => {
    const out: string[] = [];
    for (const tok of tokens(t)) {
      // A run of Han / kana is compared per character.
      if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(tok) && tok.length > 1) out.push(...Array.from(tok));
      else out.push(tok);
    }
    return out;
  };
  const A = split(then);
  const B = split(now);
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const x: DiffPart[] = [];
  const y: DiffPart[] = [];
  const push = (to: DiffPart[], text: string, kind: DiffPart["kind"]) => {
    const last = to[to.length - 1];
    if (last && last.kind === kind) last.text += text;
    else to.push({ text, kind });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      push(x, A[i++]!, "same");
      push(y, B[j++]!, "same");
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push(x, A[i++]!, "del");
    else push(y, B[j++]!, "ins");
  }
  while (i < n) push(x, A[i++]!, "del");
  while (j < m) push(y, B[j++]!, "ins");
  return [x, y];
}

function drawDiff(doc: Document, into: HTMLElement, parts: DiffPart[]): void {
  into.replaceChildren(
    ...parts.map((p) => (p.kind === "same" ? doc.createTextNode(p.text) : el(doc, p.kind, undefined, p.text))),
  );
}

export function buildStrip(
  doc: Document,
  o: {
    labels: StripLabels;
    /** The words the mark is on (its block's words). */
    quote: string;
    /** Its words were lost: the closest place found, compared with them. */
    compare: boolean;
    color: string;
    onCancel: () => void;
    onConfirm: () => void;
    app?: boolean;
  },
): Strip {
  ensurePickStyle(doc);
  const L = o.labels;
  const wrap = el(doc, "div", o.app ? "ph-rt ph-rt-app" : "ph-rt");
  wrap.setAttribute("data-ph-overlay", "");
  wrap.setAttribute("data-state", "closed");
  wrap.style.setProperty("--rt-mc", o.color);
  const holder = el(doc, "div");
  const bar = el(doc, "div", "ph-rt-bar");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", L.group);
  const row = el(doc, "div", "ph-rt-row");
  const chip = el(doc, "span", "ph-rt-chip");
  const dot = el(doc, "span", "ph-rt-dot");
  dot.style.background = o.color;
  chip.append(dot, doc.createTextNode(L.label));
  const button = (label: string, cls: string, fn: () => void) => {
    const b = el(doc, "button", cls, label);
    b.type = "button";
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    });
    return b;
  };
  const cancel = button(L.cancel, "ph-rt-cancel", o.onCancel);
  const ok = button(L.confirm, "ph-rt-ok", o.onConfirm);
  ok.disabled = true;
  row.append(chip, el(doc, "span", "ph-rt-sp"), cancel, ok);
  bar.append(row);
  // Its words lost: the closest place, 當時標的字 beside 現在選到的字.
  let thenP: HTMLElement | null = null;
  let nowP: HTMLElement | null = null;
  if (o.compare) {
    const cmp = el(doc, "div", "ph-rt-cmp");
    const col = (label: string) => {
      const d = el(doc, "div");
      const p = el(doc, "p");
      d.append(el(doc, "span", "ph-rt-k", label), p);
      cmp.appendChild(d);
      return p;
    };
    thenP = col(L.then);
    nowP = col(L.now);
    thenP.textContent = o.quote;
    bar.append(el(doc, "div", "ph-rt-found", L.found), cmp);
  }
  const tip = el(doc, "div", "ph-rt-tip", L.tip);
  tip.setAttribute("aria-live", "polite");
  const stw = el(doc, "div", "ph-rt-stw");
  stw.setAttribute("data-state", "closed");
  // Closed, it is not read out (its words are only folded away).
  stw.setAttribute("aria-hidden", "true");
  const stHold = el(doc, "div");
  const stale = el(doc, "div", "ph-rt-stale");
  stale.setAttribute("role", "status");
  stale.innerHTML = ALERT;
  stale.appendChild(el(doc, "span", undefined, L.stale));
  stHold.appendChild(stale);
  stw.appendChild(stHold);
  bar.append(tip, stw);
  holder.appendChild(bar);
  wrap.appendChild(holder);
  let closed = false;
  return {
    el: wrap,
    ok,
    cancel,
    open: () => toggle(wrap, true),
    close: () => {
      if (closed) return;
      closed = true;
      toggle(wrap, false, () => wrap.remove());
    },
    setReady: (ready) => {
      ok.disabled = !ready;
    },
    setNone: (on) => {
      const text = on ? L.none : L.tip;
      if (tip.textContent !== text) tip.textContent = text;
      tip.classList.toggle("ph-rt-none", on);
    },
    setStale: (on) => {
      if ((stw.getAttribute("data-state") === "open") === on) return;
      if (on) stw.removeAttribute("aria-hidden");
      else stw.setAttribute("aria-hidden", "true");
      toggle(stw, on);
    },
    setNow: (words) => {
      if (!thenP || !nowP) return;
      const [a, b] = wordDiff(o.quote, words);
      drawDiff(doc, thenP, a);
      drawDiff(doc, nowP, b);
    },
  };
}

// ---- the handles -------------------------------------------------------------

export interface PickerLabels {
  start: string;
  end: string;
  /** 從「…」開始 */
  startText: (words: string) => string;
  /** 到「…」結束，共 N 字 */
  endText: (words: string, count: number) => string;
}

export interface PickerOptions {
  doc: Document;
  /** The element holding the words (pointer drags on it pick words). */
  text: () => HTMLElement | null;
  index: () => TextIndex | null;
  /** Where the handles are drawn: an absolutely placed layer; they are
   * placed by its box. */
  layer: HTMLElement;
  /** Where the preview is drawn (behind the words; default `layer`), placed
   * by its box. */
  under?: HTMLElement;
  /** A press there is not on the words (the strip in among them). */
  ignore?: (target: Node) => boolean;
  style: MarkStyle;
  /** The mark's colour, as drawn here. */
  color: string;
  /** The handles' colour (knobs, lines and the tint), as drawn here. */
  handle: { color: string };
  labels: PickerLabels;
  onChange?: (span: Span) => void;
  onEnter: () => void;
  /** A mark just clicked: only the knobs, faint; no preview, and a press on
   * the words is the page's own (a selection). `wake` ends it. */
  quiet?: boolean;
  /** A knob was really dragged (past 4px) or moved by a key: the edit
   * starts (the caller wakes it and opens the strip). */
  onGrab?: () => void;
  /** The mark whose range this is: while woken, the mark as the page draws
   * it (`data-mark` / `data-card-mark`) is hidden, only the chosen words
   * show (one look). */
  markId?: string;
}

export interface Picker {
  set: (span: Span | null) => void;
  get: () => Span | null;
  redraw: () => void;
  handles: [HTMLButtonElement, HTMLButtonElement];
  /** Out of `quiet`: the chosen words drawn, a drag across them picks new ones. */
  wake: () => void;
  /** Hidden for now (the user is typing in the mark's note card). */
  setHidden: (hidden: boolean) => void;
  destroy: () => void;
}

/** The knob's box: 24px, off the text (above the start, below the end). */
export const KNOB = 24;
/** A press moves this far before it is a drag. */
const DRAG_PX = 4;

const WAVY =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='4'%3E%3Cpath d='M0 2Q2 0 4 2T8 2' fill='none' stroke='%23000' stroke-width='1.4'/%3E%3C/svg%3E\") repeat-x 0 0/8px 4px";

export function attachPicker(o: PickerOptions): Picker {
  const { doc, layer } = o;
  ensurePickStyle(doc);
  layer.style.setProperty("--rt-hd", o.handle.color);
  const pre = el(doc, "div");
  pre.setAttribute("aria-hidden", "true");
  const under = o.under ?? layer;
  under.appendChild(pre);
  const tints = el(doc, "div", "ph-rt-tints");
  tints.setAttribute("aria-hidden", "true");
  layer.appendChild(tints);
  const handle = (end: "start" | "end", label: string) => {
    const h = el(doc, "button", "ph-rt-hd");
    h.type = "button";
    h.dataset.end = end;
    h.setAttribute("role", "slider");
    h.setAttribute("aria-label", label);
    h.setAttribute("aria-valuemin", "0");
    h.tabIndex = -1;
    layer.appendChild(h);
    return h;
  };
  const hs = handle("start", o.labels.start);
  const he = handle("end", o.labels.end);
  // The lines from the knobs to the words: drawn, never taking the pointer.
  const bar = () => {
    const b = el(doc, "div", "ph-rt-hb");
    b.setAttribute("aria-hidden", "true");
    layer.appendChild(b);
    return b;
  };
  const bs = bar();
  const be = bar();
  let span: Span | null = null;
  let gone = false;
  let quiet = o.quiet === true;
  let hidden = false;
  // The mark as drawn, hidden while its range is edited.
  const veil = o.markId ? el(doc, "style") : null;
  const id = (o.markId ?? "").replace(/["\\]/g, "\\$&");
  const setVeil = (on: boolean) => {
    if (!veil) return;
    if (on && !veil.isConnected) {
      veil.textContent = `[data-mark="${id}"], [data-card-mark="${id}"] { visibility: hidden !important; }`;
      (doc.head ?? doc.documentElement).appendChild(veil);
    } else if (!on) veil.remove();
  };
  setVeil(!quiet);
  // While the knobs show, the mark's hover ring is off: the tint says
  // which words, a frame round each line would only crowd them.
  const calm = o.markId ? el(doc, "style") : null;
  const setCalm = (on: boolean) => {
    if (!calm) return;
    if (on && !calm.isConnected) {
      calm.textContent = `[data-mark="${id}"], [data-card-mark="${id}"] { box-shadow: none !important; }`;
      (doc.head ?? doc.documentElement).appendChild(calm);
    } else if (!on) calm.remove();
  };

  const box = () => layer.getBoundingClientRect();
  const lines = (s: Span): DOMRect[] => {
    const idx = o.index();
    const r = idx ? rangeAt(idx, s.start, s.end) : null;
    return r ? rangeRects(r) : [];
  };

  const redraw = () => {
    if (gone) return;
    pre.replaceChildren();
    const at = box();
    const below = under.getBoundingClientRect();
    const rects = span ? lines(span) : [];
    const on = rects.length > 0 && !hidden;
    for (const h of [hs, he, bs, be, tints]) {
      if (on) h.setAttribute("data-on", "");
      else h.removeAttribute("data-on");
      if (quiet) h.setAttribute("data-quiet", "");
      else h.removeAttribute("data-quiet");
    }
    hs.tabIndex = he.tabIndex = on ? 0 : -1;
    setCalm(on);
    // Hidden: the tint fades with the knobs, its rectangles kept till then.
    if (on) {
      tints.replaceChildren(
        ...rects.map((r) => {
          const t = el(doc, "div", "ph-rt-tint");
          if (quiet) t.setAttribute("data-quiet", "");
          Object.assign(t.style, { left: `${r.left - at.left}px`, top: `${r.top - at.top}px`, width: `${r.width}px`, height: `${r.height}px` });
          return t;
        }),
      );
    }
    if (!rects.length || !span) return;
    const a = rects[0]!;
    const z = rects[rects.length - 1]!;
    const px = (v: number) => `${v}px`;
    Object.assign(hs.style, { left: px(a.left - at.left - KNOB / 2), top: px(a.top - at.top - KNOB), width: px(KNOB), height: px(KNOB) });
    Object.assign(he.style, { left: px(z.right - at.left - KNOB / 2), top: px(z.bottom - at.top), width: px(KNOB), height: px(KNOB) });
    Object.assign(bs.style, { left: px(a.left - at.left), top: px(a.top - at.top), height: px(a.height) });
    Object.assign(be.style, { left: px(z.right - at.left), top: px(z.top - at.top), height: px(z.height) });
    const text = o.index()?.text ?? "";
    hs.setAttribute("aria-valuemax", String(text.length));
    he.setAttribute("aria-valuemax", String(text.length));
    hs.setAttribute("aria-valuenow", String(span.start));
    he.setAttribute("aria-valuenow", String(span.end));
    hs.setAttribute("aria-valuetext", o.labels.startText(text.slice(span.start, span.start + 8)));
    he.setAttribute("aria-valuetext", o.labels.endText(text.slice(Math.max(0, span.end - 8), span.end), span.end - span.start));
    // Quiet: the paper draws the mark itself.
    if (quiet) return;
    const c = o.color;
    const dx = below.left - at.left;
    const dy = below.top - at.top;
    const part = (css: Partial<CSSStyleDeclaration>) => {
      if (dx || dy) {
        css.left = `${parseFloat(css.left ?? "0") - dx}px`;
        css.top = `${parseFloat(css.top ?? "0") - dy}px`;
      }
      const d = el(doc, "div", "ph-rt-pre");
      Object.assign(d.style, css);
      pre.appendChild(d);
    };
    if (o.style === "bar") {
      const top = rects[0]!.top - at.top;
      const bottom = rects[rects.length - 1]!.bottom - at.top;
      const left = Math.min(...rects.map((r) => r.left)) - at.left;
      part({ left: `${left - 11}px`, top: `${top}px`, width: "3px", height: `${bottom - top}px`, background: c, borderRadius: "2px" });
    } else {
      for (const r of rects) {
        const base = { left: `${r.left - at.left}px`, width: `${r.width}px` };
        if (o.style === "highlight") {
          part({ ...base, top: `${r.top - at.top}px`, height: `${r.height}px`, background: `color-mix(in srgb, ${c} 26%, transparent)`, borderRadius: "2px" });
        } else if (o.style === "underline") {
          part({ ...base, top: `${r.bottom - at.top - 2}px`, height: "2px", background: c });
        } else {
          const d = { ...base, top: `${r.bottom - at.top - 3}px`, height: "4px", background: c } as Partial<CSSStyleDeclaration>;
          (d as Record<string, string>).webkitMask = WAVY;
          (d as Record<string, string>).mask = WAVY;
          part(d);
        }
      }
    }
  };

  const set = (s: Span | null) => {
    span = s;
    redraw();
    if (s) o.onChange?.(s);
  };

  /** The offset nearest a point: the closest line, then the character
   * whose middle is past the point. */
  const offsetAt = (x: number, y: number): number => {
    const idx = o.index();
    if (!idx || !idx.text.length) return 0;
    const cs: { l: number; r: number; t: number; b: number }[] = [];
    for (let i = 0; i < idx.text.length; i++) {
      const r = rangeAt(idx, i, i + 1);
      const b = r ? rangeRects(r)[0] : undefined;
      cs.push(b ? { l: b.left, r: b.right, t: b.top, b: b.bottom } : { l: NaN, r: NaN, t: NaN, b: NaN });
    }
    let line: number | null = null;
    let dy = Infinity;
    for (const c of cs) {
      if (Number.isNaN(c.t)) continue;
      const d = y < c.t ? c.t - y : y > c.b ? y - c.b : 0;
      if (d < dy - 0.5) {
        dy = d;
        line = c.t;
      }
    }
    if (line === null) return 0;
    let last = 0;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i]!;
      if (Number.isNaN(c.t) || Math.abs(c.t - line) >= 2) continue;
      if (x < (c.l + c.r) / 2) return i;
      last = i + 1;
    }
    return last;
  };

  const n = () => o.index()?.text.length ?? 0;
  const focus = (h: HTMLElement) => h.focus({ preventScroll: true });
  const setEnd = (which: "start" | "end", at: number) => {
    if (!span) return which;
    const got = moveEnd(span, which, at, n());
    set(got.span);
    return got.which;
  };

  const handles = [hs, he] as const;
  const cleanups: (() => void)[] = [];
  for (const h of handles) {
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      for (const k of handles) k.setAttribute("data-pointer", "");
      focus(h);
      h.setPointerCapture?.(e.pointerId);
      let which = h.dataset.end as "start" | "end";
      // The knob sits above the start and below the end: aim at the line.
      const dy = which === "start" ? KNOB / 2 + 4 : -(KNOB / 2 + 4);
      const x0 = e.clientX;
      const y0 = e.clientY;
      let going = false;
      const move = (ev: PointerEvent) => {
        if (!going) {
          // A press that hardly moves is not a drag.
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_PX) return;
          going = true;
          h.setAttribute("data-drag", "");
          o.onGrab?.();
        }
        const w = setEnd(which, offsetAt(ev.clientX, ev.clientY + dy));
        if (w !== which) {
          which = w;
          const k = w === "start" ? hs : he;
          k.setAttribute("data-pointer", "");
          focus(k);
        }
      };
      const up = () => {
        h.removeAttribute("data-drag");
        h.removeEventListener("pointermove", move);
        h.removeEventListener("pointerup", up);
        h.removeEventListener("pointercancel", up);
      };
      h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", up);
      h.addEventListener("pointercancel", up);
    };
    const key = (e: KeyboardEvent) => {
      for (const k of handles) k.removeAttribute("data-pointer");
      if (!span) return;
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        o.onEnter();
        return;
      }
      const which = h.dataset.end as "start" | "end";
      const to = keyTarget(e.key, e.ctrlKey || e.altKey || e.metaKey, which === "start" ? span.start : span.end, o.index()?.text ?? "");
      if (to === null) return;
      e.preventDefault();
      e.stopPropagation();
      o.onGrab?.();
      const w = setEnd(which, to);
      if (w !== which) focus(w === "start" ? hs : he);
    };
    // A knob's click is its own: not a click on the page (that closes the
    // note card or starts a selection).
    const click = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    // Focus that leaves: a later Tab back is the keyboard's.
    const blur = () => h.removeAttribute("data-pointer");
    h.addEventListener("pointerdown", down);
    h.addEventListener("keydown", key);
    h.addEventListener("click", click);
    h.addEventListener("blur", blur);
    cleanups.push(() => {
      h.removeEventListener("pointerdown", down);
      h.removeEventListener("keydown", key);
      h.removeEventListener("click", click);
      h.removeEventListener("blur", blur);
    });
  }

  // Dragging across the words picks new ones; a plain click keeps them.
  const onText = (e: PointerEvent) => {
    // Quiet: a press on the words is the page's own (a new selection).
    if (quiet) return;
    const t = o.text();
    // Nothing chosen yet (no words close to the marked ones): a drag picks the first.
    if (!t || e.button !== 0 || !t.contains(e.target as Node) || o.ignore?.(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.target as Element;
    target.setPointerCapture?.(e.pointerId);
    const a = offsetAt(e.clientX, e.clientY);
    const keep = span;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const b = offsetAt(ev.clientX, ev.clientY);
      if (b === a && !moved) return;
      moved = true;
      set(b === a ? keep : { start: Math.min(a, b), end: Math.max(a, b) });
    };
    const up = () => {
      doc.removeEventListener("pointermove", move, true);
      doc.removeEventListener("pointerup", up, true);
      doc.removeEventListener("pointercancel", up, true);
      if (!moved) set(keep);
    };
    doc.addEventListener("pointermove", move, true);
    doc.addEventListener("pointerup", up, true);
    doc.addEventListener("pointercancel", up, true);
  };
  doc.addEventListener("pointerdown", onText, true);
  cleanups.push(() => doc.removeEventListener("pointerdown", onText, true));

  // The guess and handles are placed in page coordinates: whatever moves the
  // words (translations or images arriving above them, the page or the
  // words resizing) moves them too, once per frame. [user bug, 2026-12-03:
  // they stayed 684 px above the words, over a figure]
  const win = doc.defaultView;
  const raf = (fn: () => void) => (win?.requestAnimationFrame ?? requestAnimationFrame)(fn);
  let frame = 0;
  const follow = () => {
    if (frame || gone) return;
    frame = raf(() => {
      frame = 0;
      redraw();
    });
  };
  const RO = (win as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver ?? globalThis.ResizeObserver;
  // A resize is reported after layout and before paint, once per frame:
  // re-placed there, the guess never shows a frame off the words.
  const ro = RO
    ? new RO(() => {
        if (!gone) redraw();
      })
    : null;
  ro?.observe(doc.documentElement);
  if (doc.body) ro?.observe(doc.body);
  const words = o.text();
  if (words) ro?.observe(words);
  // An image's load (capturing: it does not bubble) and the window resizing.
  doc.addEventListener("load", follow, true);
  win?.addEventListener("resize", follow);
  cleanups.push(() => {
    ro?.disconnect();
    doc.removeEventListener("load", follow, true);
    win?.removeEventListener("resize", follow);
  });
  const t0 = o.text();
  if (!quiet) t0?.classList.add("ph-rt-text");

  return {
    set,
    get: () => span,
    redraw,
    handles: [hs, he],
    wake: () => {
      if (!quiet || gone) return;
      quiet = false;
      setVeil(true);
      o.text()?.classList.add("ph-rt-text");
      redraw();
    },
    setHidden: (h) => {
      if (hidden === h) return;
      hidden = h;
      redraw();
    },
    destroy: () => {
      if (gone) return;
      gone = true;
      setVeil(false);
      setCalm(false);
      cleanups.forEach((f) => f());
      o.text()?.classList.remove("ph-rt-text");
      t0?.classList.remove("ph-rt-text");
      // The handles and the preview fade, then go.
      for (const h of handles) {
        h.removeAttribute("data-on");
        h.tabIndex = -1;
      }
      bs.removeAttribute("data-on");
      be.removeAttribute("data-on");
      tints.removeAttribute("data-on");
      pre.style.transition = `opacity ${FADE_MS}ms ease-out`;
      pre.style.opacity = "0";
      const remove = () => {
        pre.remove();
        tints.remove();
        hs.remove();
        he.remove();
        bs.remove();
        be.remove();
      };
      if (prefersReducedMotion()) remove();
      else setTimeout(remove, FADE_MS + 20);
    },
  };
}
