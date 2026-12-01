/** The row of styles and colours that changes a mark already made, opened
 * from its colour pill (`MarkStylePill`). It grows out of the pill and
 * shrinks back into it, follows the pill while open, and stays open while
 * picks apply at once; under the row it says which colour the next mark
 * takes. Escape closes it alone (the card under it stays), as does a press
 * outside, the pill again, or the pill leaving its note's view. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { MarkStyleRow } from "@/components/canvas/MarkStyleRow";
import { useLeaving } from "@/components/canvas/useLeaving";
import { colorLabel } from "@/components/notes/blocks/markProps";
import { useMarkLook } from "@/hooks/useMarkLook";
import { moveInRow } from "@/lib/moveInRow";
import { cn } from "@/lib/utils";
import { revealIfAway } from "@/store/markNav";
import { findPill, useMarkRestyleStore, type RestyleTarget } from "@/store/markRestyle";
import { useMarksStore } from "@/store/marks";
import type { MarkLookPatch } from "@/types/notes";

/** Distance kept from the pill and from the edges. */
const GAP = 4;
const EDGE = 8;
/** A note that reloads draws its pills again: how long the row waits. */
const REDRAW_MS = 120;

export function MarkRestylePopover() {
  const open = useMarkRestyleStore((s) => s.open);
  const items = useMemo(() => (open ? [open] : []), [open]);
  // Each opening shrinks back on its own, also when another pill opens.
  const shown = useLeaving(items);
  return (
    <>
      {shown.map((target) => (
        <RestyleRow key={target.id} target={target} leaving={target.leaving === true} />
      ))}
    </>
  );
}

interface Place {
  top: number;
  left: number;
  originX: number;
  up: boolean;
}

/** Beside the pill: under it, or over it when there is no room, inside the
 * notes pane (a pill there) or the window. Null: the pill is out of view. */
function placeRow(pill: HTMLElement, row: HTMLElement): Place | null {
  if (pill.checkVisibility && !pill.checkVisibility({ visibilityProperty: true })) return null;
  if (pill.closest('[data-testid="note-card"][data-state="closed"]')) return null;
  const a = pill.getBoundingClientRect();
  const scroller = pill.closest<HTMLElement>('[data-restyle-view], [data-testid="note-editor"][data-variant="pane"]');
  const view = scroller?.getBoundingClientRect();
  if (view && (a.bottom < view.top || a.top > view.bottom)) return null;
  const box =
    view && scroller!.dataset.variant === "pane"
      ? { top: view.top, bottom: view.bottom, left: view.left, right: view.right }
      : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
  // Its layout size: the entry's scale is not part of it.
  const { offsetWidth: w, offsetHeight: h } = row;
  const left = Math.max(box.left + EDGE, Math.min(a.left, box.right - w - EDGE));
  const up = a.bottom + GAP + h > box.bottom - EDGE && a.top - GAP - h >= box.top + GAP;
  return {
    top: up ? a.top - GAP - h : a.bottom + GAP,
    left,
    originX: Math.max(0, Math.min(w, a.left + a.width / 2 - left)),
    up,
  };
}

function RestyleRow({ target, leaving }: { target: RestyleTarget; leaving: boolean }) {
  const { t } = useTranslation("notes");
  const ref = useRef<HTMLDivElement>(null);
  const colors = useMarksStore((s) => s.colors);
  const penColor = useMarksStore((s) => s.penColor);
  const { markId, at } = target;
  const look = useMarkLook(markId, target.known);
  const styled = look.kind === "text";
  const [place, setPlace] = useState<Place | null>(null);
  const close = useMarkRestyleStore((s) => s.close);

  // Placed before it first paints, then frame by frame: its card follows
  // the paper, its note scrolls, its label changes width.
  useLayoutEffect(() => {
    if (leaving) return;
    let frame = 0;
    let gone: number | null = null;
    const track = () => {
      const pill = findPill(target.pill);
      const row = ref.current;
      const next = pill && row ? placeRow(pill, row) : null;
      if (next) {
        gone = null;
        setPlace((p) =>
          p && p.top === next.top && p.left === next.left && p.originX === next.originX && p.up === next.up ? p : next,
        );
      } else if (row) {
        const now = performance.now();
        gone ??= now;
        // Scrolled away or closed: at once. Not drawn: maybe being redrawn
        // (never the card's own pill: the card shows another mark then).
        if (pill || at === "card" || now - gone > REDRAW_MS) {
          close();
          return;
        }
      }
      frame = requestAnimationFrame(track);
    };
    track();
    return () => cancelAnimationFrame(frame);
  }, [leaving, target.pill, at, close]);

  useEffect(() => {
    if (leaving) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Before anything else that Escape would also close.
      e.preventDefault();
      e.stopImmediatePropagation();
      close({ refocus: true });
    };
    const onDown = (e: PointerEvent) => {
      const el = e.target as Node | null;
      if (el && (ref.current?.contains(el) || findPill(target.pill)?.contains(el))) return;
      close();
    };
    // A press in the HTML paper goes to its own document: focus moves there.
    const onBlur = () => {
      if (document.activeElement?.tagName === "IFRAME") close();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [leaving, target.pill, close]);

  // From the keyboard: focus on the mark's own style (or colour), once (a
  // row on its way out must not take the focus back from its pill).
  const focusFirst = target.keyboard && !leaving;
  useEffect(() => {
    if (!focusFirst) return;
    const row = ref.current;
    (row?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? row?.querySelector("button"))?.focus({
      preventScroll: true,
    });
  }, [focusFirst]);

  const pick = (patch: MarkLookPatch) => {
    void useMarksStore.getState().restyle(markId, patch, look);
    // Picked in a note: the paper comes to the mark.
    if (at !== "card") revealIfAway(markId);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    moveInRow(e);
    if (e.key !== "Tab") return;
    // Past either end: back to the pill, where the page's order goes on.
    const buttons = Array.from(e.currentTarget.querySelectorAll("button:not(:disabled)"));
    const end = e.shiftKey ? buttons[0] : buttons[buttons.length - 1];
    if (document.activeElement !== end) return;
    e.preventDefault();
    close({ refocus: true });
  };

  const penName = colorLabel(penColor, colors.find((c) => c.color === penColor)?.name, t);
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={
        styled ? t("marks.restyle", "Change style and colour") : t("marks.restyleColor", "Change colour")
      }
      data-testid="mark-restyle"
      data-restyle={markId}
      data-state={leaving ? "closed" : "open"}
      data-closed={leaving ? "" : undefined}
      data-side={place?.up ? "above" : "below"}
      style={{
        top: place?.top ?? -9999,
        left: place?.left ?? -9999,
        transformOrigin: `${place?.originX ?? 0}px ${place?.up ? "100%" : "0"}`,
      }}
      className={cn(
        "fixed z-[70] flex max-w-[calc(100vw-16px)] flex-col rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-md",
        !styled && "min-w-[200px]",
        "duration-150 ease-out fill-mode-forwards",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
        "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
        "motion-reduce:animate-none",
      )}
      // A press here leaves the focus (and a note's caret) where it is.
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
    >
      <MarkStyleRow
        styled={styled}
        style={look.style}
        colors={colors}
        current={{ color: look.color }}
        onStyle={(style) => pick({ style })}
        onColor={(color) => pick({ color })}
        className="flex-wrap"
      />
      {/* As wide as the row: the line never widens it. */}
      <div
        data-testid="mark-restyle-next"
        className="mt-1 flex w-0 min-w-full items-center gap-1.5 border-t border-border px-1.5 pt-1 pb-px text-[11px] text-muted-foreground"
      >
        <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ background: `var(--hl-${penColor})` }} />
        <span className="min-w-0 truncate">
          {look.color === penColor
            ? t("marks.nextSame", "The next mark uses this colour too")
            : t("marks.nextKeeps", { defaultValue: "The next mark still uses “{{name}}”", name: penName })}
        </span>
      </div>
    </div>,
    document.body,
  );
}
