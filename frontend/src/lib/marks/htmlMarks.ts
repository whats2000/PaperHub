/** Marks drawn over a paper rendered as HTML (Plan H5b.1).
 *
 * OVERLAY ONLY: the paper's nodes are never touched. One layer (`div.ph-mk-
 * layer`, behind the text) holds a box per line of each marked passage and a
 * margin icon for each note with no quote; one `<style id="ph-mk-style">`
 * styles them. The layer takes no pointer events: clicks and hovers are
 * hit-tested against the drawn boxes, so the text under a mark stays
 * selectable.
 *
 * A text mark is drawn in its style (palette.ts): a highlight is a box in
 * its colour, an underline a 2px line, a wavy underline a wave, a bar a
 * vertical line in the margin beside the lines it covers; with no colour
 * the line is a neutral grey. A note on a passage with no quote is a margin
 * icon (with a count when several share a line). Hidden colours are not drawn; "Show my marks" off fades the
 * layer out. A mark of several pieces (highlighter strokes joined) draws
 * each piece, the skipped words between them unmarked; a click reports the
 * piece under it. With the highlighter on (`pen`), a selection shows in the
 * pen colour and a hovered mark shows the dashed ring of "click to erase".
 *
 * A mark made on a translation (H1) is drawn in the translation under its
 * paragraph while that language is on screen; otherwise its paragraph shows
 * a 文 marker in the mark's colour (there is no reliable word alignment, so
 * no words of the original are marked for it). Once its words are really
 * gone (`trWords`), it is drawn on the whole original paragraph, whatever
 * translation shows, beside a dashed 文. Several such marks on one paragraph
 * share it (`shareParagraph`); a mark on the paper's own words there comes
 * first for a click, and so does a link. The markers are buttons in a layer
 * of their own (keyboard-reachable), hit-tested like the marks.
 */
import { prefersReducedMotion } from "@/lib/motion";
import { rangeBox, rangeRects } from "@/lib/rangeRects";
import { readerTrackSliding } from "@/lib/readerTrack";
import { glidingTo, scrollIntoViewStable } from "@/lib/findAndHighlight";
import { sameLanguage } from "@/lib/language";
import { buildTextIndex, findPiece, rangeAt, type ChunkMap, type TextIndex } from "@/lib/marks/anchor";
import { TR_LANG_ATTR } from "@/lib/htmlTranslation";
import {
  TR_BOX,
  findInTranslation,
  nowPiece,
  sourceParagraph,
  translationIndex,
  translationUnder,
} from "@/lib/marks/translationMarks";
import { barRadius, barSegments } from "@/lib/marks/barSpans";
import { barPlace, shareParagraph, slice, type Share } from "@/lib/marks/shareParagraph";
import { isLivePiece, lookedForOriginal, sawWords, wordsGone } from "@/lib/marks/trWords";
import { colorHex, DEFAULT_PALETTE, kindAndStyle } from "@/lib/marks/palette";
import type { Mark, MarkColor, MarkColorInfo, MarkPiece } from "@/types/notes";

export const MK_STYLE_ID = "ph-mk-style";
const LAYER_CLASS = "ph-mk-layer";
const TR_LAYER_CLASS = "ph-mk-trl";
const MARKER_CLASS = "ph-mk-tr";
const HOT_ATTR = "data-ph-mk-hot";
const PEN_ATTR = "data-ph-pen";
/** Matches the 200 ms fades below plus a margin. */
const LEAVE_MS = 220;
const FLASH_MS = 1600;
const ICON_SIZE = 16;
const ICON_GAP = 6;

/** The four default colours (the palette may hold more: `MarkColorInfo`). */
export const MARK_COLORS: readonly MarkColor[] = Object.keys(DEFAULT_PALETTE);
/** A bar sits this far left of the lines it covers, this wide. */
const BAR_GAP = 7;
const BAR_WIDTH = 3;
/** A 3px bar is hard to hit: it takes clicks this many px either side. */
const BAR_HIT_SLOP = 3;
/** Marks sharing a paragraph: the step from one line to the next below it,
 * and from one bar to the next. */
const LINE_STEP = 5;
const BAR_STEP = 5;
/** The panel's resize handle covers this much of the reader's left edge. */
const EDGE = 6;
const BAR_PLACE = { width: BAR_WIDTH, gap: BAR_GAP, step: BAR_STEP, edge: EDGE };
/** How much of a shared line or bar takes a click. */
const LINE_HIT = 4;
const SHARED_BAR_SLOP = 1;
/** A palette key safe to put in a CSS selector / custom property name. */
const SAFE_KEY = /^[\w-]+$/;

/** What a figure citation opens on, after its `phfig-NNN` anchor. */
const FIGURE_SEL = 'figure, div[class^="figure"], img';
/** A display equation (inline math stays part of the sentence's text). */
const DISPLAY_MATH = 'mjx-container[display="true"], .math.display, math[display="block"]';
const NOT_PAPER = ".ph-tr, [data-ph-overlay]";
/** Set on each markable figure, so an image block that is not a `<figure>`
 * (a teaser in `\begin{center}`) is ringed under the pen too. */
const FIGURE_ATTR = "data-ph-figure";
/** What a highlighter click marks whole (ringed on hover while the pen is on). */
const PEN_OBJECTS = `figure, div[class^="figure"], [${FIGURE_ATTR}], ${DISPLAY_MATH}`;

/** A figure or display equation a mark can take whole. */
export interface HtmlObject {
  key: string;
  el: HTMLElement;
  kind: "figure" | "equation";
  /** The asset figure id (`fig-001`) of a figure. */
  figureId: string | null;
}

/** The figure after a `phfig-NNN` anchor (as a [fig:] citation finds it). */
function figureAfter(anchor: Element, figures: readonly HTMLElement[]): HTMLElement | null {
  return figures.find((el) => anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) ?? null;
}

function paperFigures(doc: Document): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>(FIGURE_SEL)).filter((el) => !el.closest(NOT_PAPER));
}

/** A figure by its asset id (`fig-001` → after `#phfig-001`). */
export function figureById(doc: Document, figureId: string): HTMLElement | null {
  const anchor = doc.getElementById(`ph${figureId}`);
  return anchor ? figureAfter(anchor, paperFigures(doc)) : null;
}

/** A figure's image: the element itself when the figure is a bare image
 * block (no `<figure>` around it), else the first image inside it. */
export function figureImage(el: HTMLElement): HTMLImageElement | null {
  // By tag: the paper lives in an iframe, whose HTMLImageElement is its own.
  return el.tagName === "IMG" ? (el as HTMLImageElement) : el.querySelector("img");
}

/** The paper's figures (those with a `phfig` anchor) and display
 * equations, in document order. */
export function markableObjects(doc: Document): HtmlObject[] {
  const out: HtmlObject[] = [];
  const figures = paperFigures(doc);
  const taken = new Set<Element>();
  for (const anchor of Array.from(doc.querySelectorAll('span[id^="phfig-"]'))) {
    const el = figureAfter(anchor, figures);
    if (!el || taken.has(el)) continue;
    taken.add(el);
    el.setAttribute(FIGURE_ATTR, "");
    out.push({ key: anchor.id, el, kind: "figure", figureId: anchor.id.slice(2) });
  }
  Array.from(doc.querySelectorAll<HTMLElement>(DISPLAY_MATH))
    .filter((el) => !el.closest(NOT_PAPER) && !el.parentElement?.closest(DISPLAY_MATH))
    .forEach((el, i) => out.push({ key: `eq:${i}`, el, kind: "equation", figureId: null }));
  return out.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** The palette (index.css `--hl-*`), used when the app's tokens can't be read. */
export const MARK_PALETTE: Record<"light" | "dark", Record<MarkColor, string>> = {
  light: Object.fromEntries(Object.entries(DEFAULT_PALETTE).map(([k, v]) => [k, v.light])),
  dark: Object.fromEntries(Object.entries(DEFAULT_PALETTE).map(([k, v]) => [k, v.dark])),
};

/** The overlay's greys: the quote underline, the hover / flash ring, a
 * hovered icon's text and background. */
const NEUTRAL = {
  light: { neutral: "#7b7b7b", ring: "#8f8f8f", hotFg: "#262626" },
  dark: { neutral: "#8a8a8a", ring: "#bdbdbd", hotFg: "#f0f0f0" },
};

// The dark reader is the light page put through `invert(0.9)
// hue-rotate(180deg)` (applyIframeTheme), and the layer is part of the page.
// So in the dark theme each colour is drawn as the colour that this filter
// turns into the palette colour: what shows is the validated dark palette at
// its alpha over the dark page.
const HUE_180 = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
] as const;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function toHex(c: readonly number[]): string {
  return `#${c.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** The colour that the dark page's filter shows as `hex` (pre-image of
 * `hue-rotate(180deg)` after `invert(0.9)`; clamped to the gamut). */
export function darkPreimage(hex: string): string {
  const c = parseHex(hex);
  if (!c) return hex;
  const h = HUE_180.map((r) => r[0] * c[0] + r[1] * c[1] + r[2] * c[2]);
  return toHex(h.map((y) => (0.9 - y) / 0.8));
}

/** What the dark page's filter shows for a drawn colour. */
export function darkRendered(hex: string): string {
  const c = parseHex(hex);
  if (!c) return hex;
  const inv = c.map((v) => clamp01(0.9 - 0.8 * v));
  return toHex(HUE_180.map((r) => r[0] * inv[0]! + r[1] * inv[1]! + r[2] * inv[2]!));
}

// The layer sits behind the text (z-index -1: above the page background,
// below the words). Both layers are 0x0 boxes whose children sit outside
// them, so they opt out of the reader's `content-visibility: auto`
// (withBaseHref): its paint containment would clip every mark.
const STYLE = `
.${LAYER_CLASS} {
  position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: -1;
  pointer-events: none; transition: opacity 200ms ease-out;
  content-visibility: visible; contain-intrinsic-size: none;
}
.${LAYER_CLASS}[data-hidden] { opacity: 0; }
.ph-mk {
  position: absolute; border-radius: 2px;
  transition: opacity 200ms ease-out, box-shadow 150ms ease-out, background-color 200ms ease-out, outline-color 150ms ease-out;
  animation: ph-mk-in 200ms ease-out;
}
/* Drawn another way: the old drawing fades out under the new one. */
.ph-mk[data-restyle] { transition-duration: 150ms; animation-duration: 150ms; }
.ph-mk[data-style="highlight"] { background: color-mix(in srgb, var(--mk-c, var(--mk-neutral)) var(--mk-alpha), transparent); }
.ph-mk[data-style="underline"] { border-bottom: 2px solid var(--mk-c, var(--mk-neutral)); border-radius: 0; }
.ph-mk[data-style="wavy"] {
  border-radius: 0;
  background:
    linear-gradient(135deg, transparent 40%, var(--mk-c, var(--mk-neutral)) 40% 60%, transparent 60%) 0 100% / 6px 4px repeat-x,
    linear-gradient(45deg, transparent 40%, var(--mk-c, var(--mk-neutral)) 40% 60%, transparent 60%) 3px 100% / 6px 4px repeat-x;
}
.ph-mk[data-style="bar"] { background: var(--mk-c, var(--mk-neutral)); border-radius: 1.5px; }
.ph-mk[data-kind="figure"], .ph-mk[data-kind="equation"] {
  outline: 2px solid color-mix(in srgb, var(--mk-c, var(--mk-neutral)) 70%, transparent);
  outline-offset: 3px; border-radius: 4px;
}
.ph-mk[data-dim] { opacity: .25; }
.ph-mk[data-hot] { box-shadow: 0 0 0 1px var(--mk-ring); }
/* With the pen on, the hovered mark is what a click erases: a dashed ring
   fades in (and out) round it. */
html[${PEN_ATTR}] .ph-mk[data-kind="text"] { outline: 1.5px dashed transparent; outline-offset: 1px; }
html[${PEN_ATTR}] .ph-mk[data-hot] { box-shadow: none; outline-style: dashed; outline-color: var(--mk-hot-fg); }
/* On the original there is nothing to erase: the usual ring. */
html[${PEN_ATTR}] .ph-mk[data-place="original"] { outline: none; }
html[${PEN_ATTR}] .ph-mk[data-place="original"][data-hot] { box-shadow: 0 0 0 1px var(--mk-ring); }
.ph-mk[data-flash] { box-shadow: 0 0 0 3px var(--mk-ring); }
.ph-mk-icon {
  position: absolute; display: inline-flex; align-items: center; gap: 1px;
  height: ${ICON_SIZE}px; padding: 0 2px; border-radius: 4px; color: var(--mk-neutral);
  font: 500 10.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  transition: opacity 200ms ease-out, color 150ms ease-out, background-color 150ms ease-out, box-shadow 150ms ease-out;
  animation: ph-mk-in 200ms ease-out;
}
.ph-mk-icon svg { width: 12px; height: 12px; }
.ph-mk-icon[data-hot] { color: var(--mk-hot-fg); background: var(--mk-hot-bg); }
.ph-mk-icon[data-flash] { box-shadow: 0 0 0 2px var(--mk-ring); }
.ph-mk-icon[data-dim] { opacity: .3; }
.${TR_LAYER_CLASS} {
  position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 1;
  pointer-events: none; transition: opacity 200ms ease-out;
  content-visibility: visible; contain-intrinsic-size: none;
}
.${TR_LAYER_CLASS}[data-hidden] { opacity: 0; }
.${MARKER_CLASS} {
  position: absolute; box-sizing: border-box; width: ${ICON_SIZE + 2}px; height: ${ICON_SIZE + 2}px;
  margin: 0; padding: 0; border-radius: 5px; pointer-events: none;
  border: 1.5px solid var(--mk-c, var(--mk-neutral));
  background: color-mix(in srgb, var(--mk-c, var(--mk-neutral)) 18%, #fff);
  color: var(--mk-hot-fg);
  font: 600 11px/1 system-ui, -apple-system, "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif;
  display: inline-flex; align-items: center; justify-content: center;
  transition: opacity 200ms ease-out, background-color 150ms ease-out, border-color 150ms ease-out, box-shadow 150ms ease-out, top 200ms ease-out;
  animation: ph-mk-in 200ms ease-out;
}
.${MARKER_CLASS}[data-hot] { background: color-mix(in srgb, var(--mk-c, var(--mk-neutral)) 34%, #fff); }
.${MARKER_CLASS}[data-changed] { border-style: dashed; }
/* One 文 for several marks on a paragraph: it counts them, in no mark's colour. */
.${MARKER_CLASS}[data-count] { width: auto; min-width: ${ICON_SIZE + 2}px; padding: 0 4px; gap: 2px; font-variant-numeric: tabular-nums; }
/* One of them brought forward (a list row, its open card): the others fade back. */
.ph-mk[data-back] { opacity: .3; transition-duration: 150ms; }
.${MARKER_CLASS}[data-flash] { box-shadow: 0 0 0 3px var(--mk-ring); }
.${MARKER_CLASS}[data-dim] { opacity: .3; }
.${MARKER_CLASS}:focus-visible { outline: 2px solid var(--mk-ring); outline-offset: 2px; }
.ph-mk[data-leaving], .ph-mk-icon[data-leaving], .${MARKER_CLASS}[data-leaving] { opacity: 0; animation: none; }
@keyframes ph-mk-in { from { opacity: 0; } }
html[${HOT_ATTR}], html[${HOT_ATTR}] * { cursor: pointer; }
@media (prefers-reduced-motion: reduce) {
  .${LAYER_CLASS}, .ph-mk, .ph-mk-icon, .${TR_LAYER_CLASS}, .${MARKER_CLASS} { transition: none; animation: none; }
}
`;

export interface HtmlMarksOptions {
  marks: readonly Mark[];
  colors: readonly MarkColorInfo[];
  chunks: ChunkMap | null;
  /** "Show my marks": off hides every mark (nothing is deleted). */
  visible: boolean;
  /** Focus: marks outside this set fade (null: no focus). */
  focusIds: ReadonlySet<string> | null;
  dark: boolean;
  /** The highlighter's colour while it is on (null: off). */
  pen?: MarkColor | null;
  /** A click on a mark, with the index of the piece under it (null: not
   * one piece, e.g. a margin icon). */
  onClick?: (markId: string, piece: number | null) => void;
  onHover?: (markId: string | null) => void;
  /** The language of the translations on screen under the paragraphs
   * (null: translation off). */
  translation?: string | null;
  /** A click (or Enter) on a 文 marker: a mark on a translation whose words
   * are not on screen. */
  onMarker?: (markId: string) => void;
  /** A 文 marker's accessible name, and its tooltip when that is not the
   * same (`changed`: the marked words are gone). */
  markerLabel?: (mark: Mark, changed: boolean) => string;
  markerTitle?: (mark: Mark, changed: boolean) => string;
  /** A click (or Enter) on the one 文 of a paragraph holding several marks
   * whose words are gone, or on those marks there: all of them, in order. */
  onMarkers?: (markIds: string[], how: { keyboard: boolean }) => void;
  /** That 文's accessible name and tooltip. */
  markersLabel?: (count: number) => { name: string; title: string };
  /** The mark brought forward among those on its paragraph (a list row, its
   * open card): the others fade back (null: none). */
  forward?: string | null;
}

export interface HtmlMarksHandle {
  update: (next: Partial<HtmlMarksOptions>) => void;
  /** Rings a mark for a moment and glides it to the centre of the view
   *  (pass `scroll: false` to only ring it, e.g. a click on it); false if
   *  not drawn. */
  flash: (markId: string, scroll?: boolean) => boolean;
  /** Glides a drawn mark to the centre of the view, without ringing it. */
  scrollTo: (markId: string) => void;
  /** How a mark is drawn now: its words (`text`), the original paragraph
   * its words were translated from (`original`), a 文 marker, or not. */
  shownAs: (markId: string) => "text" | "original" | "marker" | null;
  /** Why a mark on a translation is not shown in its words: translation
   * off or in another language (`off`), its paragraph's translation still
   * on the way (`loading`), failed (`unavailable`), or loaded without them
   * (`changed`). Null when its words are shown. */
  markerReason: (markId: string) => "off" | "loading" | "unavailable" | "changed" | null;
  /** Where a mark is drawn, in the document's client coordinates: its line
   * boxes, else its 文 marker or its margin icon (empty: not drawn). */
  rects: (markId: string) => DOMRect[];
  /** The marks drawn on the same original paragraph as this one (its
   * words gone), in order; empty when it isn't drawn there. */
  groupOf: (markId: string) => string[];
  /** Where that paragraph's one 文 is, in the document's client coordinates. */
  markerRect: (markId: string) => DOMRect | null;
  /** Where that paragraph is, in the document's client coordinates. */
  paragraphRect: (markId: string) => DOMRect | null;
  /** The paragraph a mark on a translation translates (where its 文 is). */
  paragraphOf: (markId: string) => Element | null;
  /** Focus goes to the 文 of a mark (its paragraph's); false: none drawn. */
  focusMarker: (markId: string) => boolean;
  /** Removes every overlay node, style and listener. */
  detach: () => void;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Drawn {
  key: string;
  /** The marked passages (a quote mark), or none (a note with no quote). */
  ranges: Range[];
  /** The index in `mark.pieces` of each range. */
  rangePiece: (number | null)[];
  /** Where the ranges are: the paper's own words, a translation, or the
   * whole original paragraph of a mark whose translated words are gone. */
  place: "paper" | "translation" | "original";
  /** A figure or equation taken whole: one box around each range and each
   * of `targets`. */
  whole: boolean;
  targets: Element[];
  /** Where a note with no quote sits: its chunk spans. */
  spots: Element[];
  /** A mark on a translation whose words are not on screen: the paragraph
   * its 文 marker sits on, the marker and where it is; and whether the
   * words are gone. */
  marker: Element | null;
  changed: boolean;
  markerEl: HTMLElement | null;
  markerBox: Box | null;
  els: HTMLElement[];
  /** The style and colour `els` are drawn in (null: not drawn yet). */
  look: string | null;
  boxes: Box[];
  /** The piece each box draws (null: the whole object). */
  boxPiece: (number | null)[];
  /** A bar mark: its line in the margin beside each box, widened for the
   * pointer (`BAR_HIT_SLOP` either side), so the bar itself is clickable. */
  barHits: Box[];
  /** On the original: the mark's share of the paragraph, where its words
   * take a click, and its own line or bar. */
  share: Share | null;
  wordHits: Box[];
  ownHits: Box[];
}

interface Icon {
  el: HTMLElement;
  box: Box;
  marks: string[];
}

/** The pieces a mark shows on the paper (not erased, moved or lost). */
function livePieces(m: Mark) {
  return m.pieces.filter(isLivePiece);
}

/** The shown pieces with their index in `mark.pieces`. */
function shownPieces(m: Mark): [MarkPiece, number][] {
  return m.pieces.flatMap((p, i) => (isLivePiece(p) ? [[p, i] as [MarkPiece, number]] : []));
}

const hasQuote = (m: Mark) => livePieces(m).some((p) => typeof p.quote === "string" && p.quote.trim() !== "");

/** A piece of a mark made on the PDF tab, where the reading text holds it
 * (located when it was saved). */
const located = (p: MarkPiece) => typeof p.text_start === "number" && typeof p.text_end === "number";

/** Whether the HTML reader draws this mark. A mark made on the PDF tab
 * shows here where its text was found; one made on a translation, in the
 * translation or as a 文 marker. */
function drawable(m: Mark, hidden: ReadonlySet<string>): boolean {
  if (m.deleted_at !== null) return false;
  if (m.color !== null && hidden.has(m.color)) return false;
  const { kind } = kindAndStyle(m);
  if (m.lang) return m.view === "html" && kind === "text";
  if (m.view === "pdf") return kind === "text" && livePieces(m).some(located);
  return kind === "text" || kind === "figure" || kind === "equation";
}

const encloses = (a: DOMRect, b: DOMRect) =>
  a.left <= b.left + 1 && a.top <= b.top + 1 && a.right >= b.right - 1 && a.bottom >= b.bottom - 1;

/** One box per line: line boxes of the same line that touch are merged. A
 * range lists an element as well as what is in it (a wrapped `<em>` and its
 * text, a formula and its parts): a box inside another is left out. */
function lineBoxes(rects: Iterable<DOMRect>): DOMRect[] {
  const out: DOMRect[] = [];
  for (const r of rects) {
    if (r.width <= 0 || r.height <= 0) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.top - r.top) < 1.5 && Math.abs(last.height - r.height) < 1.5 && r.left <= last.right + 2) {
      out[out.length - 1] = new DOMRect(last.left, last.top, Math.max(last.right, r.right) - last.left, last.height);
    } else {
      out.push(new DOMRect(r.left, r.top, r.width, r.height));
    }
  }
  return out.filter((b, i) => !out.some((a, j) => j !== i && encloses(a, b) && (j < i || !encloses(b, a))));
}

const SVG_NS = "http://www.w3.org/2000/svg";

function iconSvg(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z", "M13 8H7", "M17 12H7"]) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

/** Each palette colour for the current theme: the app's `--hl-<key>`
 * token when set (the store writes one per colour), else the colour's own
 * hex / derived dark. */
function palette(colors: readonly MarkColorInfo[], dark: boolean): Record<MarkColor, string> {
  const keys = new Set<MarkColor>([...MARK_COLORS, ...colors.map((c) => c.color)]);
  const out: Record<MarkColor, string> = {};
  let css: CSSStyleDeclaration | null = null;
  try {
    css = getComputedStyle(document.documentElement);
  } catch {
    /* no app document: the colours' own values */
  }
  for (const c of keys) {
    if (!SAFE_KEY.test(c)) continue;
    const v = css?.getPropertyValue(`--hl-${c}`).trim() ?? "";
    const hex = parseHex(v) ? v : colorHex(colors, c, dark);
    if (hex) out[c] = hex;
  }
  return out;
}

function place(el: HTMLElement, box: Box): void {
  el.style.left = `${box.left}px`;
  el.style.top = `${box.top}px`;
  el.style.width = `${box.width}px`;
  el.style.height = `${box.height}px`;
}

function contains(box: Box, x: number, y: number): boolean {
  return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
}

const leftOf = (boxes: readonly Box[]) => Math.min(...boxes.map((b) => b.left));
const touch = (a: Box, b: Box) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

function setFlag(el: Element, name: string, on: boolean): void {
  if (on) el.setAttribute(name, "");
  else el.removeAttribute(name);
}

interface MathJaxStartup {
  MathJax?: { startup?: { promise?: Promise<unknown> } };
}

export function attachHtmlMarks(doc: Document, initial: HtmlMarksOptions): HtmlMarksHandle {
  let o = initial;
  const win = doc.defaultView;
  const root = doc.body ?? doc.documentElement;

  const style = doc.createElement("style");
  style.id = MK_STYLE_ID;
  style.textContent = STYLE;
  (doc.head ?? doc.documentElement).appendChild(style);

  const layer = doc.createElement("div");
  layer.className = LAYER_CLASS;
  layer.setAttribute("data-ph-overlay", "");
  layer.setAttribute("aria-hidden", "true");
  layer.style.pointerEvents = "none";
  root.appendChild(layer);

  // The 文 markers: buttons (focusable, named), so not under the layer's
  // aria-hidden; hit-tested like the marks.
  const trLayer = doc.createElement("div");
  trLayer.className = TR_LAYER_CLASS;
  trLayer.setAttribute("data-ph-overlay", "");
  root.appendChild(trLayer);

  const drawn = new Map<string, Drawn>();
  // The marks drawn on each original paragraph, by mark (see placeMarkers).
  let groups = new Map<string, string[]>();
  const groupOf = (id: string): string[] => groups.get(id) ?? [];
  let icons = new Map<string, Icon>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let hot: string | null = null;
  let index: TextIndex | null = null;
  let detached = false;
  // MathJax has typeset the paper (or failed, or isn't there): its reading
  // text is final, so a paragraph not found isn't in it.
  const typeset = (win as (Window & MathJaxStartup) | null)?.MathJax?.startup?.promise;
  let textFinal = typeset === undefined;
  // A new chunk map re-places every mark (it is the hint among repeats).
  let chunkGen = 0;
  // Each translation mark's source paragraph, found once by its own text:
  // a translation coming or going re-reads only that paragraph's
  // translation, never the whole paper.
  const sources = new Map<string, { key: string; el: Element | null }>();
  const sourceFor = (m: Mark, shown: [MarkPiece, number][]): Element | null => {
    const key = `${chunkGen}:${JSON.stringify(shown.map(([p]) => [p.orig, p.chunk_start, p.text_start]))}`;
    const hit = sources.get(m.id);
    // Not found (yet: MathJax may still be typesetting) is looked for again.
    if (hit && hit.key === key && hit.el?.isConnected) return hit.el;
    index ??= buildTextIndex(doc);
    const el = shown.map(([p]) => sourceParagraph(index!, p, o.chunks)).find((x) => x !== null) ?? null;
    sources.set(m.id, { key, el });
    return el;
  };

  const later = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };

  /** Fades an element out, then removes it. */
  const leave = (el: HTMLElement) => {
    el.setAttribute("data-leaving", "");
    if (prefersReducedMotion()) el.remove();
    else later(() => el.remove(), LEAVE_MS);
  };

  const origin = () => {
    const r = layer.getBoundingClientRect();
    return { left: r.left, top: r.top };
  };

  const theme = () => {
    const mode = o.dark ? "dark" : "light";
    const draw = (hex: string) => (o.dark ? darkPreimage(hex) : hex);
    const p = palette(o.colors, o.dark);
    for (const el of [layer, trLayer]) {
      el.style.setProperty("--mk-alpha", o.dark ? "32%" : "22%");
      for (const [c, hex] of Object.entries(p)) el.style.setProperty(`--mk-${c}`, draw(hex));
      el.style.setProperty("--mk-neutral", draw(NEUTRAL[mode].neutral));
      el.style.setProperty("--mk-ring", draw(NEUTRAL[mode].ring));
      el.style.setProperty("--mk-hot-fg", draw(NEUTRAL[mode].hotFg));
      // A dark veil on the light page; under the dark page's inversion, light.
      el.style.setProperty("--mk-hot-bg", "rgb(0 0 0 / 7%)");
    }
    // With the highlighter on, a selection shows in the pen colour, and the
    // figure or display equation under the pointer (what a click marks) is
    // ringed in it.
    style.textContent = [
      STYLE,
      `html[${PEN_ATTR}] :is(${PEN_OBJECTS}) { outline: 2px solid transparent; outline-offset: 3px; transition: outline-color 150ms ease-out; }`,
      `@media (prefers-reduced-motion: reduce) { html[${PEN_ATTR}] :is(${PEN_OBJECTS}) { transition: none; } }`,
      ...Object.entries(p).flatMap(([c, hex]) => [
        `.ph-mk[data-color="${c}"], .${MARKER_CLASS}[data-color="${c}"] { --mk-c: var(--mk-${c}); }`,
        `html[${PEN_ATTR}="${c}"] ::selection { background: color-mix(in srgb, ${draw(hex)} 45%, transparent); }`,
        `html[${PEN_ATTR}="${c}"] :is(${PEN_OBJECTS}):hover { outline-color: ${draw(hex)}; cursor: pointer; }`,
      ]),
    ].join("\n");
  };

  /** Positions every drawn mark and the margin icons from the live layout. */
  const layout = () => {
    if (detached) return;
    const at = origin();
    const lines = new Map<string, { box: Box; marks: string[] }>();
    const styles = new Map(o.marks.map((m) => [m.id, kindAndStyle(m).style]));
    const colorsNow = new Map(o.marks.map((m) => [m.id, m.color]));
    const viewRight = (doc.documentElement.clientWidth || win?.innerWidth || 0) - at.left;
    for (const [id, d] of drawn) {
      const boxes: Box[] = [];
      const boxPiece: (number | null)[] = [];
      if (d.whole) {
        for (const r of [...d.ranges.map(rangeBox), ...d.targets.map((x) => x.getBoundingClientRect())]) {
          if (r.width > 0 && r.height > 0) {
            boxes.push({ left: r.left - at.left, top: r.top - at.top, width: r.width, height: r.height });
            boxPiece.push(null);
          }
        }
      } else {
        d.ranges.forEach((range, ri) => {
          for (const r of lineBoxes(rangeRects(range))) {
            boxes.push({ left: r.left - at.left, top: r.top - at.top, width: r.width, height: r.height });
            boxPiece.push(d.rangePiece[ri] ?? null);
          }
        });
      }
      // A note with no quote: a margin icon on its passage's first line.
      for (const spot of d.spots) {
        const block = spot.parentElement?.closest("p, li, figcaption, td, th, dd, blockquote, h1, h2, h3, h4, h5, h6, div");
        if (!block) continue;
        const line = doc.createRange();
        line.selectNodeContents(block);
        const first = lineBoxes(rangeRects(line))[0] ?? block.getBoundingClientRect();
        const right = block.getBoundingClientRect().right - at.left + ICON_GAP;
        const left = Math.max(0, viewRight > 0 ? Math.min(right, viewRight - ICON_SIZE - 4) : right);
        const top = first.top - at.top + (first.height - ICON_SIZE) / 2;
        const key = `${Math.round(left)}:${Math.round(first.top - at.top)}`;
        const entry = lines.get(key) ?? { box: { left, top, width: ICON_SIZE + 10, height: ICON_SIZE }, marks: [] };
        if (!entry.marks.includes(id)) entry.marks.push(id);
        lines.set(key, entry);
      }
      d.boxes = boxes;
      d.boxPiece = boxPiece;
      d.share = null;
      d.barHits = [];
      d.wordHits = [];
      d.ownHits = [];
    }
    // The marks drawn whole on one paragraph share it.
    const sharing = new Map<Element, string[]>();
    for (const [id, d] of drawn) {
      if (d.place === "original" && d.marker) sharing.set(d.marker, [...(sharing.get(d.marker) ?? []), id]);
    }
    const crowded = new Set<string>();
    for (const ids of sharing.values()) {
      const lines = drawn.get(ids[0]!)!.boxes;
      const there = [...drawn].filter(([, x]) => x.place !== "original" && x.boxes.some((a) => lines.some((b) => touch(a, b))));
      const taken = {
        line: there.some(([id]) => styles.get(id) === "underline" || styles.get(id) === "wavy"),
        bar: there.some(([id, x]) => styles.get(id) === "bar" && Math.abs(leftOf(x.boxes) - leftOf(lines)) < BAR_STEP),
      };
      shareParagraph(ids.map((id) => styles.get(id) ?? null), taken).forEach((share, i) => {
        drawn.get(ids[i]!)!.share = share;
        if (taken.bar || ids.length > 1) crowded.add(ids[i]!);
      });
    }
    for (const [id, d] of drawn) {
      const { share } = d;
      const style = styles.get(id) ?? null;
      const line = share !== null && (style === "underline" || style === "wavy");
      // What each box of the mark covers: of a paragraph it shares, its part.
      const boxes = d.boxes.map((b) => {
        if (line) return { ...b, height: b.height + share.lane * LINE_STEP };
        if (!share?.words || style === "bar") return b;
        const [top, bottom] = slice(b.top, b.top + b.height, share.words);
        return { ...b, top, height: bottom - top };
      });
      if (share) {
        d.wordHits = d.boxes.map((b) => {
          if (!share.words) return { ...b, height: -1 };
          const [top, bottom] = slice(b.top, b.top + b.height, share.words);
          return { ...b, top, height: bottom - top };
        });
      }
      if (line) d.ownHits = boxes.map((b) => ({ ...b, top: b.top + b.height - LINE_HIT, height: LINE_HIT }));
      // Drawn another way now: every box fades out where it is while the
      // new ones fade in over it (the text under them never moves).
      const look = `${styles.get(id) ?? ""}|${colorsNow.get(id) ?? ""}`;
      const swap = d.look !== null && d.look !== look && d.els.length > 0;
      if (swap) {
        for (const el of d.els.splice(0)) {
          el.setAttribute("data-restyle", "");
          leave(el);
        }
      }
      d.look = look;
      // Reuse the mark's boxes (no re-animation on relayout); a mark drawn
      // anew fades in whole, not just its first line.
      const anew = d.els.length === 0;
      while (d.els.length > boxes.length) d.els.pop()!.remove();
      while (d.els.length < boxes.length) {
        const el = doc.createElement("div");
        el.className = "ph-mk";
        el.dataset.mark = id;
        if (swap) el.setAttribute("data-restyle", "");
        else if (!anew) el.style.animation = "none";
        layer.appendChild(el);
        d.els.push(el);
      }
      // A bar: a vertical line in the margin beside the lines it covers. The
      // lines stay a hit area (a click on the words still finds it), and so
      // is the bar itself, the part the reader sees and clicks.
      const bar = style === "bar";
      const barLeft = bar && boxes.length ? barPlace(leftOf(boxes), share?.lane ?? 0, BAR_PLACE) : 0;
      // Joined segments overlap 1px with square corners: no notch, no seam.
      const segs = bar ? barSegments(boxes.map((b) => ({ top: b.top, bottom: b.top + b.height })), 1) : [];
      const barEnd = segs.map((s) => s.bottom);
      boxes.forEach((b, i) => {
        const el = d.els[i]!;
        place(el, bar ? { left: barLeft, top: b.top, width: BAR_WIDTH, height: barEnd[i]! - b.top } : b);
        el.style.borderRadius = bar ? barRadius(segs[i]!, "1.5px") : "";
        el.style.boxSizing = line ? "border-box" : "";
      });
      if (bar) {
        const slop = crowded.has(id) ? SHARED_BAR_SLOP : BAR_HIT_SLOP;
        const hits = boxes.map((b, i) => ({ left: barLeft - slop, top: b.top, width: BAR_WIDTH + 2 * slop, height: barEnd[i]! - b.top }));
        if (share) d.ownHits = hits;
        else d.barHits = hits;
      }
    }
    const next = new Map<string, Icon>();
    for (const [key, line] of lines) {
      const prev = icons.get(key);
      const el = prev?.el ?? doc.createElement("div");
      if (!prev) {
        el.className = "ph-mk-icon";
        el.appendChild(iconSvg(doc));
        el.appendChild(doc.createElement("span"));
        layer.appendChild(el);
      }
      el.dataset.marks = line.marks.join(" ");
      el.lastElementChild!.textContent = line.marks.length > 1 ? String(line.marks.length) : "";
      el.style.left = `${line.box.left}px`;
      el.style.top = `${line.box.top}px`;
      next.set(key, { el, box: line.box, marks: line.marks });
    }
    for (const [key, icon] of icons) if (!next.has(key)) leave(icon.el);
    icons = next;
    placeMarkers(at, viewRight, lines);
    paint();
  };

  /** Each 文 marker on its paragraph's first line, right of it; markers
   * (and a note icon) on one line stack downwards. The marks drawn on one
   * original paragraph (their words gone) share one 文, the first one's;
   * where there is no room right of the paragraph it sits above the first
   * line, right-aligned, on no words. */
  const placeMarkers = (at: { left: number; top: number }, viewRight: number, lines: Map<string, unknown>) => {
    const used = new Map<string, number>();
    const byParagraph = new Map<Element, string[]>();
    for (const [id, d] of drawn) {
      if (d.place === "original" && d.marker) byParagraph.set(d.marker, [...(byParagraph.get(d.marker) ?? []), id]);
    }
    groups = new Map([...byParagraph.values()].flatMap((ids) => ids.map((id) => [id, ids] as [string, string[]])));
    for (const [id, d] of drawn) {
      if (!d.marker) continue;
      const group = d.place === "original" ? groupOf(id) : [];
      if (group.length && group[0] !== id) {
        if (d.markerEl) leave(d.markerEl);
        d.markerEl = null;
        d.markerBox = null;
        continue;
      }
      let el = d.markerEl;
      if (!el) {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = MARKER_CLASS;
        button.dataset.mark = id;
        trLayer.appendChild(button);
        el = d.markerEl = button;
      }
      const count = group.length > 1 ? String(group.length) : "";
      if (el.textContent !== `文${count}`) {
        el.textContent = "文";
        if (count) {
          const n = doc.createElement("span");
          n.textContent = count;
          el.appendChild(n);
        }
      }
      if (count) el.dataset.count = count;
      else delete el.dataset.count;
      const width = el.offsetWidth || (count ? ICON_SIZE + 12 : ICON_SIZE + 2);
      const line = doc.createRange();
      line.selectNodeContents(d.marker);
      const first = lineBoxes(rangeRects(line))[0] ?? d.marker.getBoundingClientRect();
      const para = d.marker.getBoundingClientRect();
      const right = para.right - at.left + ICON_GAP;
      const above =
        group.length > 0 && viewRight > 0 && right + width + 4 > viewRight ? aboveFirstLine(d.marker, first, para, width, at) : null;
      let box: Box;
      if (above) {
        box = above;
      } else {
        const left = Math.max(0, viewRight > 0 ? Math.min(right, viewRight - width - 4) : right);
        const key = `${Math.round(left)}:${Math.round(first.top - at.top)}`;
        const n = used.get(key) ?? (lines.has(key) ? 1 : 0);
        used.set(key, n + 1);
        box = { left, top: first.top - at.top + (first.height - ICON_SIZE) / 2 + n * (ICON_SIZE + 6), width, height: ICON_SIZE + 2 };
      }
      el.style.left = `${box.left}px`;
      el.style.top = `${box.top}px`;
      d.markerBox = box;
    }
  };

  /** Above a paragraph's first line, right-aligned to it, where no words of
   * what comes before it are (null: there are). */
  const aboveFirstLine = (
    paragraph: Element,
    first: DOMRect,
    para: DOMRect,
    width: number,
    at: { left: number; top: number },
  ): Box | null => {
    const box = { left: para.right - at.left - width, top: first.top - at.top - ICON_SIZE - 5, width, height: ICON_SIZE + 2 };
    const before = paragraph.previousElementSibling;
    if (before) {
      const r = doc.createRange();
      r.selectNodeContents(before);
      const last = lineBoxes(rangeRects(r)).at(-1);
      if (last && touch(box, { left: last.left - at.left, top: last.top - at.top, width: last.width, height: last.height })) return null;
    }
    return box;
  };

  /** Colour, focus and hover flags. */
  const paint = () => {
    const byId = new Map(o.marks.map((m) => [m.id, m]));
    for (const [id, d] of drawn) {
      const m = byId.get(id);
      if (!m) continue;
      const ks = kindAndStyle(m);
      for (const el of d.els) {
        el.dataset.kind = ks.kind;
        if (ks.style) el.dataset.style = ks.style;
        else delete el.dataset.style;
        if (m.color) el.dataset.color = m.color;
        else delete el.dataset.color;
        if (d.place === "original") el.dataset.place = d.place;
        else delete el.dataset.place;
        setFlag(el, "data-dim", o.focusIds !== null && !o.focusIds.has(id));
        setFlag(el, "data-hot", hot === id);
        const back = d.place === "original" && !!o.forward && o.forward !== id && groupOf(id).includes(o.forward);
        setFlag(el, "data-back", back);
      }
      if (d.markerEl) {
        const el = d.markerEl;
        // Several marks share it: it is none of theirs in particular.
        const group = groupOf(id);
        const several = group.length > 1;
        if (m.color && !several) el.dataset.color = m.color;
        else delete el.dataset.color;
        const ids = several ? group : [id];
        setFlag(el, "data-dim", o.focusIds !== null && !ids.some((x) => o.focusIds!.has(x)));
        setFlag(el, "data-hot", hot !== null && ids.includes(hot));
        setFlag(el, "data-changed", d.changed);
        const named = several ? o.markersLabel?.(group.length) : undefined;
        const label = named?.name ?? o.markerLabel?.(m, d.changed) ?? `文 ${m.lang ?? ""}`;
        el.setAttribute("aria-label", label);
        el.title = named?.title ?? o.markerTitle?.(m, d.changed) ?? label;
        el.tabIndex = o.visible ? 0 : -1;
      }
    }
    for (const icon of icons.values()) {
      setFlag(icon.el, "data-hot", hot !== null && icon.marks.includes(hot));
      setFlag(icon.el, "data-dim", o.focusIds !== null && !icon.marks.some((m) => o.focusIds!.has(m)));
    }
  };

  /** The chunk spans of a note with no quote. */
  const spotsOf = (m: Mark): Element[] => {
    const out: Element[] = [];
    for (const p of livePieces(m)) {
      const id = typeof p.chunk_start === "number" ? o.chunks?.byId.get(p.chunk_start)?.dom_id : undefined;
      const el = id ? doc.getElementById(id) : null;
      if (el) out.push(el);
    }
    return out;
  };

  /** Which marks are drawn, and where their pieces are in the document. */
  const sync = () => {
    const hidden = new Set(o.colors.filter((c) => !c.visible).map((c) => c.color));
    const want = new Map(o.marks.filter((m) => drawable(m, hidden)).map((m) => [m.id, m]));
    const gone = (d: Drawn) => {
      d.els.forEach(leave);
      if (d.markerEl) leave(d.markerEl);
    };
    for (const [id, d] of drawn) {
      if (want.has(id)) continue;
      gone(d);
      drawn.delete(id);
    }
    for (const [id, m] of want) {
      // A mark on a translation follows the translations on screen, so it
      // is placed again on every sync.
      const key = m.lang ? null : `${chunkGen}:${JSON.stringify(livePieces(m))}`;
      const prev = drawn.get(id);
      if (key !== null && prev?.key === key) continue;
      const ranges: Range[] = [];
      const rangePiece: (number | null)[] = [];
      let spots: Element[] = [];
      let targets: Element[] = [];
      const whole = m.kind === "figure" || m.kind === "equation";
      const figureId = livePieces(m).find((p) => typeof p.figure_id === "string")?.figure_id;
      /** Each shown piece's range (one not found is not drawn). */
      const placeEach = (find: (p: MarkPiece) => Range | null) => {
        for (const [p, i] of shownPieces(m)) {
          const r = find(p);
          if (r) {
            ranges.push(r);
            rangePiece.push(i);
          }
        }
      };
      let marker: Element | null = null;
      let place: Drawn["place"] = "paper";
      const changed = () => m.lang !== null && wordsGone(m);
      if (m.lang) {
        place = "translation";
        const shown = shownPieces(m);
        const source = sourceFor(m, shown);
        if (shown.length && (source || textFinal)) lookedForOriginal(m, source !== null);
        // Its words where they are on screen: all of them, or none (a piece
        // missing is a change of the whole mark). A mark moved onto new
        // words is looked for there; a piece folded by that move is not.
        // A translation in its language under the paragraph shows them,
        // the paper's or one opened for that paragraph alone.
        const sought = shown.filter(([p]) => nowPiece(p) !== null).length;
        const box = source ? translationUnder(source, m.lang) : null;
        if (box) {
          const tIndex = translationIndex(box);
          placeEach((p) => {
            const now = nowPiece(p);
            return now ? findInTranslation(tIndex, now, box) : null;
          });
          sawWords(m, ranges.length === sought);
        }
        // Else 文 on the paragraph; and with its words gone, the paragraph.
        if (!box || ranges.length < sought) {
          ranges.length = 0;
          rangePiece.length = 0;
          marker = source;
          if (source && changed()) {
            place = "original";
            const all = doc.createRange();
            all.selectNodeContents(source);
            ranges.push(all);
            rangePiece.push(null);
          }
        }
      } else if (m.view === "pdf") {
        index ??= buildTextIndex(doc);
        placeEach((p) => (located(p) ? rangeAt(index!, p.text_start as number, p.text_end as number) : null));
      } else if (m.kind === "figure" && typeof figureId === "string") {
        const el = figureById(doc, figureId);
        targets = el ? [el] : [];
      } else if (hasQuote(m)) {
        index ??= buildTextIndex(doc);
        placeEach((p) => findPiece(index!, p, o.chunks));
      } else {
        spots = spotsOf(m);
      }
      if (whole) spots = [];
      if (!ranges.length && !spots.length && !targets.length && !marker) {
        if (prev) gone(prev);
        drawn.delete(id);
        continue;
      }
      // What is drawn elsewhere now, or gives way to the 文 marker, fades
      // out where it was.
      const els = prev?.els ?? [];
      if ((!ranges.length && !targets.length) || prev?.place !== place) els.splice(0).forEach(leave);
      let markerEl = prev?.markerEl ?? null;
      if (!marker && markerEl) {
        leave(markerEl);
        markerEl = null;
      }
      drawn.set(id, {
        key: key ?? "",
        ranges,
        rangePiece,
        place,
        whole,
        targets,
        spots,
        marker,
        changed: marker !== null && changed(),
        markerEl,
        markerBox: null,
        els,
        look: prev?.look ?? null,
        boxes: [],
        boxPiece: [],
        barHits: [],
        share: null,
        wordHits: [],
        ownHits: [],
      });
    }
    index = null; // the document may change before the next sync
    setFlag(layer, "data-hidden", !o.visible);
    setFlag(trLayer, "data-hidden", !o.visible);
    if (o.visible) trLayer.removeAttribute("aria-hidden");
    else trLayer.setAttribute("aria-hidden", "true");
    if (o.pen) doc.documentElement.setAttribute(PEN_ATTR, o.pen);
    else doc.documentElement.removeAttribute(PEN_ATTR);
    layout();
  };

  /** The mark under a point. `original`: it is drawn on the original
   * paragraph, not on words the user marked. */
  const hitPiece = (x: number, y: number): { id: string; piece: number | null; marker?: boolean; original?: boolean } | null => {
    if (!o.visible) return null;
    const at = origin();
    const lx = x - at.left;
    const ly = y - at.top;
    for (const [id, d] of drawn) {
      if (d.markerBox && contains(d.markerBox, lx, ly)) return { id, piece: null, marker: true };
    }
    for (const icon of icons.values()) {
      if (contains(icon.box, lx, ly)) return icon.marks[0] ? { id: icon.marks[0], piece: null } : null;
    }
    let found: { id: string; piece: number | null } | null = null;
    let onWords = false;
    for (const [id, d] of drawn) {
      if (d.place === "original") continue;
      let i = d.boxes.findIndex((b) => contains(b, lx, ly));
      onWords ||= i >= 0;
      if (i < 0) i = d.barHits.findIndex((b) => contains(b, lx, ly));
      // A figure or equation taken whole is its one piece.
      if (i >= 0) found = { id, piece: d.whole ? 0 : (d.boxPiece[i] ?? null) };
    }
    // What is marked itself comes before a whole paragraph: that takes the
    // rest, its own line or bar first.
    if (onWords) return found;
    const original = (hits: "ownHits" | "wordHits") => {
      for (const [id, d] of drawn) {
        if (d[hits].some((b) => contains(b, lx, ly))) return { id, piece: null, original: true };
      }
      return null;
    };
    return original("ownHits") ?? found ?? original("wordHits");
  };
  const hit = (x: number, y: number): string | null => hitPiece(x, y)?.id ?? null;

  const setHot = (id: string | null) => {
    if (id === hot) return;
    hot = id;
    setFlag(doc.documentElement, HOT_ATTR, id !== null);
    paint();
    o.onHover?.(id);
  };

  const onMove = (e: MouseEvent) => setHot(hit(e.clientX, e.clientY));
  const onLeave = () => setHot(null);
  // Capture: a mark over a link or a figure takes the click, so the link is
  // not followed and the figure lightbox does not open as well.
  const onClick = (e: MouseEvent) => {
    // A 文 marker pressed from the keyboard (Enter / Space on it).
    const target = e.target as Element | null;
    const button = target?.nodeType === 1 ? target.closest(`.${MARKER_CLASS}`) : null;
    if (button && trLayer.contains(button)) {
      e.preventDefault();
      e.stopPropagation();
      const id = (button as HTMLElement).dataset.mark;
      if (id) openMarker(id, e.detail === 0);
      return;
    }
    const sel = doc.getSelection();
    if (sel && !sel.isCollapsed) return; // the end of a drag that selected text
    const found = hitPiece(e.clientX, e.clientY);
    if (found === null) return;
    // A whole paragraph leaves its links to be followed, and (with the
    // highlighter) its equations to be marked: the user didn't mark them.
    if (found.original && target?.nodeType === 1 && target.closest(o.pen ? `a[href], ${PEN_OBJECTS}` : "a[href]")) return;
    e.preventDefault();
    e.stopPropagation();
    if (found.marker) openMarker(found.id, false);
    else if (found.original && groupOf(found.id).length > 1 && o.onMarkers) o.onMarkers(groupOf(found.id), { keyboard: false });
    else o.onClick?.(found.id, found.piece);
  };
  /** A 文: of several marks on a paragraph, all of them; else its own. */
  const openMarker = (id: string, keyboard: boolean) => {
    const group = groupOf(id);
    if (group.length > 1 && o.onMarkers) o.onMarkers(group, { keyboard });
    else o.onMarker?.(id);
  };
  doc.addEventListener("mousemove", onMove);
  doc.addEventListener("click", onClick, true);
  doc.documentElement.addEventListener("mouseleave", onLeave);

  // Text moves when the paper reflows — a resize, translations opening under
  // paragraphs, MathJax typesetting, fonts loading: redraw on the next frame.
  let frame = 0;
  // A translation came, changed or went: marks on translations are placed
  // again (their words, or the 文 marker), not just laid out.
  let trChanged = false;
  const schedule = () => {
    if (frame || !win || detached) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      if (trChanged) {
        trChanged = false;
        sync();
      } else layout();
    });
  };
  const touchesTranslation = (r: MutationRecord) => {
    const el = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement;
    if (el?.closest(TR_BOX)) return true;
    return [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)].some(
      (n) => n.nodeType === 1 && (n as Element).matches(TR_BOX),
    );
  };
  const RO = (win as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver ?? globalThis.ResizeObserver;
  const resizes = RO ? new RO(schedule) : null;
  resizes?.observe(root);
  const MO = (win as (Window & { MutationObserver?: typeof MutationObserver }) | null)?.MutationObserver ?? globalThis.MutationObserver;
  const mutations = MO
    ? new MO((records) => {
        // Our own boxes and icons are not a reflow of the paper.
        const paper = records.filter(
          (r) => !layer.contains(r.target) && !trLayer.contains(r.target) && r.target !== style && !style.contains(r.target),
        );
        if (!paper.length) return;
        if (o.marks.some((m) => m.lang) && paper.some(touchesTranslation)) trChanged = true;
        schedule();
      })
    : null;
  mutations?.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-ph-tr-leaving", "data-ph-tr-state"],
  });
  win?.addEventListener("resize", schedule);
  void doc.fonts?.ready.then(schedule).catch(() => undefined);
  // Marks not found in the half-typeset text are looked for again.
  const onTypeset = () => {
    textFinal = true;
    trChanged = true;
    schedule();
  };
  void typeset?.then(onTypeset, onTypeset);

  theme();
  sync();

  /** What draws a mark: its boxes, else its 文 marker or margin icon. */
  const elsOf = (markId: string): HTMLElement[] => {
    const d = drawn.get(markId);
    if (!d) return [];
    if (d.els.length) return d.els;
    if (d.markerEl) return [d.markerEl];
    return [...icons.values()].filter((i) => i.marks.includes(markId)).map((i) => i.el);
  };

  /** Glides to the LIVE drawn element, re-measured each frame (lazy
   * `content-visibility` blocks, math and images shift it as they
   * render) — the citation jump's technique. Started after the reader
   * settled: a macrotask, then once its HTML/PDF track stops sliding.
   * `quiet`: one already on its way there goes on. */
  const glideTo = (markId: string, quiet = false) => {
    let waits = 0;
    const start = () => {
      const target = elsOf(markId)[0];
      if (detached || !target?.isConnected) return;
      if (readerTrackSliding() && waits++ < 40) return later(start, 50);
      const scroller = doc.scrollingElement ?? doc.documentElement;
      if (quiet && glidingTo(scroller, markId)) return;
      scrollIntoViewStable(target, "smooth", {
        scroller,
        reduced: prefersReducedMotion(),
        onFrame: layout,
        key: markId,
        // A restyle on the way draws it again.
        live: () => elsOf(markId)[0] ?? null,
      });
    };
    later(start, 0);
  };

  return {
    update: (next) => {
      const themeChanged = next.dark !== undefined && next.dark !== o.dark;
      if (next.chunks !== undefined && next.chunks !== o.chunks) chunkGen += 1;
      o = { ...o, ...next };
      if (themeChanged) theme();
      sync();
    },
    flash: (markId, scroll = true) => {
      const els = elsOf(markId);
      if (!els.length) return false;
      for (const el of els) el.setAttribute("data-flash", "");
      later(() => els.forEach((el) => el.removeAttribute("data-flash")), FLASH_MS);
      if (scroll) glideTo(markId);
      return true;
    },
    scrollTo: (markId) => glideTo(markId, true),
    rects: (markId) =>
      elsOf(markId)
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 || r.height > 0),
    shownAs: (markId) => {
      const d = drawn.get(markId);
      if (!d) return null;
      return d.els.length ? (d.place === "original" ? "original" : "text") : d.markerEl ? "marker" : null;
    },
    markerReason: (markId) => {
      const d = drawn.get(markId);
      const m = o.marks.find((x) => x.id === markId);
      if (!d?.marker || !m?.lang) return null;
      if (!sameLanguage(o.translation, m.lang)) return "off";
      const box = d.marker.nextElementSibling;
      if (!box?.matches(TR_BOX) || box.hasAttribute("data-ph-tr-leaving")) return "loading";
      const state = box.getAttribute("data-ph-tr-state");
      if (state === "unavailable") return "unavailable";
      if (state !== "ok" || !sameLanguage(box.getAttribute(TR_LANG_ATTR), m.lang)) return "loading";
      return "changed";
    },
    groupOf: (markId) => [...groupOf(markId)],
    markerRect: (markId) => {
      const owner = groupOf(markId)[0] ?? markId;
      const el = drawn.get(owner)?.markerEl;
      return el?.isConnected ? el.getBoundingClientRect() : null;
    },
    paragraphRect: (markId) => drawn.get(markId)?.marker?.getBoundingClientRect() ?? null,
    paragraphOf: (markId) => drawn.get(markId)?.marker ?? null,
    focusMarker: (markId) => {
      const el = drawn.get(groupOf(markId)[0] ?? markId)?.markerEl;
      if (!el?.isConnected) return false;
      (win?.frameElement as HTMLElement | null)?.focus?.({ preventScroll: true });
      el.focus({ preventScroll: true });
      return true;
    },
    detach: () => {
      detached = true;
      doc.removeEventListener("mousemove", onMove);
      doc.removeEventListener("click", onClick, true);
      doc.documentElement.removeEventListener("mouseleave", onLeave);
      resizes?.disconnect();
      mutations?.disconnect();
      win?.removeEventListener("resize", schedule);
      if (frame && win) win.cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      timers.clear();
      layer.remove();
      trLayer.remove();
      style.remove();
      doc.documentElement.removeAttribute(HOT_ATTR);
      doc.documentElement.removeAttribute(PEN_ATTR);
      drawn.clear();
      icons.clear();
    },
  };
}
