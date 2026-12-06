/**
 * Keep what a jump showed in view while the page above it is still loading.
 *
 * A jump to a mark's guess (the confirm strip and the start of the guessed
 * words) lands while the reader is still filling in: translation boxes open
 * above it, `content-visibility` placeholders resolve to their real heights,
 * images load. A one-shot `scrollIntoView` (smooth or not) aims at the
 * offset measured when it was called, so it lands thousands of pixels off
 * (live: the strip ended 718 px above the viewport after content above it
 * shrank by ~1430 px mid-glide). Here the target is measured every frame;
 * when it is out of view the scroller eases (or, with reduced motion,
 * jumps) until it is centred again (a target taller than the view: its top
 * near the top). A shift that leaves it in view is left alone.
 *
 * The user comes first: a wheel, touch, key or pointer down in the reader
 * stops it for good. It also ends by itself once nothing has needed a
 * correction for `quietMs`, and on `stop()`.
 *
 * Only `scrollTop` of the one scroller changes (never `scrollIntoView`,
 * which also slides the reader's overflow-hidden HTML/PDF track sideways:
 * lib/scrollWithin).
 */

/** Where the target is now, in client coordinates. */
export interface Region {
  top: number;
  bottom: number;
}

export interface KeepInViewOptions {
  /** What must show, looked up every frame. Null: nothing yet, it waits. */
  target: () => Region | null;
  /** The element whose `scrollTop` moves; its document's scroller (a
   * root scroller: the window is the view) is passed as that. */
  scroller: Element;
  /** Jump instead of easing (prefers-reduced-motion). */
  reduced?: boolean;
  /** Space kept free at the view's top and bottom (px). */
  margin?: number;
  /** Ends once nothing needed a correction for this long (ms). */
  quietMs?: number;
  /** "center" (default): out of view, it is centred again. "nearest": only
   * as far as it takes to show it (a strip growing at its bottom). */
  block?: "center" | "nearest";
}

export interface KeepInView {
  stop: () => void;
  readonly stopped: boolean;
}

const USER_INPUT = ["wheel", "touchstart", "touchmove", "pointerdown", "keydown"] as const;
const MARGIN = 24;
const QUIET_MS = 8000;
/** Eased: this share of the remaining distance per frame. */
const EASE = 0.2;

export function keepInView(o: KeepInViewOptions): KeepInView {
  const { scroller, target, reduced = false, margin = MARGIN, quietMs = QUIET_MS, block = "center" } = o;
  const doc = scroller.ownerDocument;
  const win = doc.defaultView;
  const isRoot = scroller === doc.scrollingElement || scroller === doc.documentElement;
  // The user's own input: anywhere in the reader's document for a root
  // scroller (its scrollbar too), else on the scroller and what is in it.
  const inputs: EventTarget = isRoot ? doc : scroller;
  const raf = (cb: () => void): number =>
    win?.requestAnimationFrame ? win.requestAnimationFrame(cb) : (setTimeout(cb, 16));
  const cancel = (id: number) => (win?.cancelAnimationFrame ? win.cancelAnimationFrame(id) : clearTimeout(id));

  let frame: number | null = null;
  let gliding = false;
  let lastMove = Date.now();
  const handle: KeepInView = {
    stopped: false,
    stop: () => {
      if (handle.stopped) return;
      (handle as { stopped: boolean }).stopped = true;
      if (frame !== null) cancel(frame);
      frame = null;
      for (const type of USER_INPUT) inputs.removeEventListener(type, onUser, true);
    },
  };
  function onUser() {
    handle.stop();
  }
  for (const type of USER_INPUT) inputs.addEventListener(type, onUser, { capture: true, passive: true });

  const view = () => (isRoot ? { top: 0, height: win?.innerHeight ?? scroller.clientHeight } : scroller.getBoundingClientRect());

  const tick = () => {
    frame = null;
    if (handle.stopped) return;
    const r = target();
    if (r) {
      const box = view();
      const room = box.height - 2 * margin;
      const fits = r.bottom - r.top <= room;
      const above = r.top - (box.top + margin);
      const below = r.bottom - (box.top + box.height - margin);
      // How far it is from where it should be (>0: below).
      const off = !fits
        ? above
        : block === "nearest"
          ? above < 0 ? above : below > 0 ? below : 0
          : (r.top + r.bottom) / 2 - (box.top + box.height / 2);
      const out = fits ? above < 0 || below > 0 : above < 0 || r.top > box.top + box.height / 2;
      if (out) gliding = true;
      if (gliding) {
        if (Math.abs(off) <= 1) gliding = false;
        else {
          const step = reduced ? off : Math.sign(off) * Math.max(1, Math.abs(off) * EASE);
          const before = scroller.scrollTop;
          scroller.scrollTop = before + step;
          // At the end of the page: as close as it gets.
          if (scroller.scrollTop === before) gliding = false;
          else lastMove = Date.now();
        }
      }
    }
    if (!gliding && Date.now() - lastMove >= quietMs) {
      handle.stop();
      return;
    }
    frame = raf(tick);
  };
  frame = raf(tick);
  return handle;
}
