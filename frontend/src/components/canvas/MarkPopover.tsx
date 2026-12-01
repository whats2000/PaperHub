/** The popover under a selection in the reader (Plan H5b.1):
 *
 *   [ Highlight | Underline | Wavy | Bar ]  ● ● ● ●  ○ (no colour)  ＋
 *
 * The style is a choice (remembered); a swatch marks the selection in that
 * style and colour, so every mark goes to the note at once (its note card
 * opens for the writing). A figure, an equation or a box has no style: only
 * the colours. ＋ adds a labelled colour (ColorEditor) and marks with it.
 *
 * H5b.1 drag to note: a second row says which note the mark goes to
 * ("放到 … ▾", `MarkDestination`); its menu floats outside the popover. */
import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ColorEditor } from "@/components/canvas/ColorEditor";
import { MarkDestination } from "@/components/canvas/MarkDestination";
import { MarkStyleRow } from "@/components/canvas/MarkStyleRow";
import { usePresence } from "@/hooks/usePresence";
import { placeSelectionPopover } from "@/lib/cardPlacement";
import { moveInRow } from "@/lib/moveInRow";
import { cn } from "@/lib/utils";
import { useMarksStore } from "@/store/marks";
import type { MarkColor, MarkColorInfo, MarkStyle } from "@/types/notes";

export interface SelectionBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface MarkPopoverProps {
  open: boolean;
  /** The selection's box, in the reader's coordinates. */
  anchor: SelectionBox | null;
  /** The reader's size: the popover stays inside it. */
  bounds: { width: number; height: number };
  colors: readonly MarkColorInfo[];
  /** A save is under way: the actions wait. */
  busy?: boolean;
  /** The selection was made from the keyboard: focus moves into the popover. */
  autoFocus?: boolean;
  /** What is being marked: a passage (the default), or a figure, an
   * equation or a box taken whole — then the plain action reads "Add to
   * note" (there is no passage to quote). */
  target?: "selection" | "figure" | "equation" | "box";
  /** Placed in the window (`anchor` and `bounds` in window coordinates):
   * a selection outside the reader, e.g. in the translation card. */
  fixed?: boolean;
  /** Mark it: in `style` (null for a figure, an equation or a box) and
   * `color` (null: no colour). */
  onMark: (style: MarkStyle | null, color: MarkColor | null) => void;
  /** `returnFocus`: Escape from inside the popover — focus goes back to
   * the reader. */
  onClose: (opts?: { returnFocus: boolean }) => void;
  /** The paper being marked: the second row says which note the mark goes
   * to (absent: no row, e.g. the standalone reader). */
  destinationPaperId?: number | null;
}

/** Before the first measure (four styles, the swatches, ○ and ＋). */
const ESTIMATE = { width: 400, height: 36 };

export function MarkPopover({
  open,
  anchor,
  bounds,
  colors,
  busy = false,
  autoFocus = false,
  target = "selection",
  fixed = false,
  onMark,
  onClose,
  destinationPaperId = null,
}: MarkPopoverProps) {
  const { t } = useTranslation("notes");
  const style = useMarksStore((s) => s.markStyle);
  const setStyle = useMarksStore((s) => s.setMarkStyle);
  const addColor = useMarksStore((s) => s.addColor);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const picker = usePresence(adding && open, 200);
  if (!open && adding) setAdding(false);
  const styled = target === "selection";
  const presence = usePresence(open && anchor !== null, 150);
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(ESTIMATE);
  // Closing keeps the last place, so the popover shrinks back where it was.
  const [shown, setShown] = useState(anchor);
  if (open && anchor && anchor !== shown) setShown(anchor);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !presence.mounted) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w && h && (w !== size.width || h !== size.height)) setSize({ width: w, height: h });
  }, [presence.mounted, size, shown]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Handled here: a mode the Escape would also stop (Box) waits for the next.
      e.preventDefault();
      const inside = ref.current?.contains(document.activeElement) ?? false;
      onCloseRef.current(inside ? { returnFocus: true } : undefined);
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      // The destination menu floats outside the popover: still the popover's.
      if (e.target instanceof Element && e.target.closest("[data-mark-dest-list]")) return;
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  // From the keyboard, focus moves to the first action.
  useEffect(() => {
    if (open && autoFocus) ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open, autoFocus, shown]);

  if (!presence.mounted || !shown) return null;
  const place = placeSelectionPopover({ selection: shown, size, bounds });

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={
        target === "figure"
          ? t("marks.popoverFigure", "Mark the figure")
          : target === "equation"
            ? t("marks.popoverEquation", "Mark the equation")
            : target === "box"
              ? t("marks.popoverBox", "Mark the box")
              : t("marks.popover", "Mark the selection")
      }
      data-state={presence.state}
      data-side={place.side}
      style={{ top: place.top, left: place.left }}
      className={cn(
        fixed ? "fixed z-[60]" : "absolute z-30",
        "flex flex-col rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-md",
        // A figure's row of colours is short: room to say where it goes.
        destinationPaperId !== null && !styled && "min-w-[236px]",
        "duration-150 ease-out data-[side=below]:origin-top data-[side=above]:origin-bottom",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
        "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
        "motion-reduce:animate-none",
      )}
      // Keep the reader's selection: a press here must not clear it.
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={moveInRow}
    >
      <MarkStyleRow
        styled={styled}
        style={style}
        colors={colors}
        busy={busy}
        onStyle={setStyle}
        onColor={(color) => onMark(styled ? style : null, color)}
      >
      <button
        type="button"
        disabled={busy}
        aria-expanded={adding}
        aria-label={t("colors.add", "Add a colour")}
        title={t("colors.add", "Add a colour")}
        onClick={() => {
          setAddError(null);
          setAdding((a) => !a);
        }}
        className="inline-flex h-[26px] items-center rounded-full px-[5px] text-muted-foreground transition-colors duration-150 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-50"
      >
        <Plus aria-hidden className="size-3.5" />
      </button>
      </MarkStyleRow>
      {destinationPaperId !== null && (
        // As wide as the actions above it: the row never widens the popover.
        <div className="mt-1 flex w-0 min-w-full border-t border-border pt-1">
          <MarkDestination paperId={destinationPaperId} />
        </div>
      )}
      {picker.mounted && (
        <div
          data-state={picker.state}
          className={cn(
            "absolute right-0 top-[calc(100%+4px)] origin-top-right rounded-[10px] border border-border bg-popover p-1 shadow-md",
            "duration-200 ease-out data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
            "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
            "motion-reduce:animate-none",
          )}
          // Typing here must not clear the reader's selection either.
          onMouseDown={(e) => e.stopPropagation()}
        >
          <ColorEditor
            colors={colors}
            busy={saving}
            error={addError}
            saveLabel={t("colors.addAndMark", "Add and mark")}
            onCancel={() => setAdding(false)}
            onSave={(hex, name) => {
              setSaving(true);
              setAddError(null);
              addColor(hex, name)
                .then((key) => {
                  setAdding(false);
                  onMark(styled ? style : null, key);
                })
                .catch(() => setAddError(t("colors.addFailed", "Couldn't add the colour.")))
                .finally(() => setSaving(false));
            }}
          />
        </div>
      )}
    </div>
  );
}
