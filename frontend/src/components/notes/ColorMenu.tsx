/** The colour swatches both entries share: the formatting bar's A▾ (the
 * selected words) and the cell menu's Colours… (the selected cells).
 *
 * The last colour used (with its key, Ctrl+Shift+H) on top, then a row of
 * text colours and a row of backgrounds, default first, the hovered or
 * focused swatch's name underneath. The colour now applied is ringed blue.
 * Arrows move (rows of 9), Enter or Space applies, Esc closes (the caller
 * decides where the focus goes back). A `ui/` popover: it grows from its
 * anchor and shrinks back into it.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Popover, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import type { HandlePlacement } from "./cellHandleGeometry";
import { NOTE_COLORS, colorName, type ColorKind, type ColorValue, type PickedColor } from "./noteColors";

export type CloseReason = "escape" | "outside" | "pick";

const ROW = ["default", ...NOTE_COLORS] as ColorValue[];
const COLS = ROW.length;

function Swatch({
  kind,
  color,
  name,
  pressed,
  tabIndex,
  onShow,
  onPick,
  inLast,
  btnRef,
}: {
  kind: ColorKind;
  color: ColorValue;
  name: string;
  pressed?: boolean;
  tabIndex: number;
  onShow: (name: string) => void;
  onPick: () => void;
  inLast?: boolean;
  btnRef: (el: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      ref={btnRef}
      type="button"
      data-swatch=""
      data-kind={kind}
      data-color={color}
      data-in-last={inLast || undefined}
      aria-label={name}
      title={name}
      aria-pressed={inLast ? undefined : Boolean(pressed)}
      tabIndex={tabIndex}
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={() => onShow(name)}
      onFocus={() => onShow(name)}
      onClick={onPick}
      className="note-swatch"
    >
      A
    </button>
  );
}

export function ColorMenu({
  open,
  anchor,
  placement,
  label,
  current,
  last,
  onPick,
  onClose,
  container,
  finalFocus,
}: {
  open: boolean;
  anchor: HTMLElement;
  /** Where it opens (beside the cell handle); under `anchor` without one. */
  placement?: HandlePlacement;
  label: string;
  /** The colour now applied (null: none, the default text swatch rings). */
  current: PickedColor | null;
  last: PickedColor | null;
  onPick: (kind: ColorKind, color: ColorValue) => void;
  onClose: (reason: CloseReason) => void;
  container?: HTMLElement | null;
  finalFocus?: () => HTMLElement | boolean | void;
}) {
  const { t } = useTranslation();
  const tr = (key: string, fallback: string, o?: Record<string, string>) => t(key, fallback, o);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [name, setName] = useState("");
  // The last-used row as it was when the menu opened: a pick sets a new
  // last colour while the menu shrinks away, which must not grow it.
  const [shownLast, setShownLast] = useState(last);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setShownLast(last);
  }
  const off = shownLast && shownLast.color !== "default" ? 1 : 0;
  const isOn = (kind: ColorKind, color: ColorValue) =>
    current ? current.kind === kind && current.color === color : kind === "text" && color === "default";
  const pressedIndex = (["text", "background"] as const).flatMap((k) => ROW.map((c) => isOn(k, c))).indexOf(true);
  const start = pressedIndex >= 0 ? pressedIndex + off : off;
  const [focusAt, setFocusAt] = useState(start);
  const reason = useRef<CloseReason>("outside");

  const pick = (kind: ColorKind, color: ColorValue) => {
    reason.current = "pick";
    onPick(kind, color);
  };

  const move = (ev: KeyboardEvent<HTMLDivElement>) => {
    const list = buttons.current.filter(Boolean) as HTMLButtonElement[];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const n = list.length;
    const gi = i - off;
    let j: number | null = null;
    if (ev.key === "ArrowRight") j = i + 1;
    else if (ev.key === "ArrowLeft") j = i - 1;
    else if (ev.key === "ArrowDown") j = gi < 0 ? off : gi + COLS < n - off ? i + COLS : i;
    else if (ev.key === "ArrowUp") j = gi < 0 ? i : gi - COLS >= 0 ? i - COLS : off ? 0 : i;
    else if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      list[i]!.click();
      return;
    }
    if (j === null) return;
    ev.preventDefault();
    j = (j + n) % n;
    setFocusAt(j);
    list[j]!.focus();
  };

  let index = 0;
  const swatch = (kind: ColorKind, color: ColorValue, inLast = false): ReactNode => {
    const i = index++;
    return (
      <Swatch
        key={`${inLast ? "last" : kind}-${color}`}
        btnRef={(el) => void (buttons.current[i] = el)}
        kind={kind}
        color={color}
        name={colorName(kind, color, tr)}
        pressed={!inLast && isOn(kind, color)}
        inLast={inLast}
        tabIndex={i === focusAt ? 0 : -1}
        onShow={(nm) => {
          setName(nm);
          setFocusAt((f) => (document.activeElement === buttons.current[i] ? i : f));
        }}
        onPick={() => pick(kind, color)}
      />
    );
  };

  const textLabel = t("notes:textColors.text", "Text colour");
  const bgLabel = t("notes:textColors.background", "Background");

  return (
    <Popover
      open={open}
      onOpenChange={(o, details) => {
        if (o) return;
        reason.current = details.reason === "escape-key" ? "escape" : "outside";
        onClose(reason.current);
      }}
    >
      <PopoverContent
        anchor={placement?.anchor ?? anchor}
        side={placement?.side ?? "bottom"}
        align={placement?.align ?? "start"}
        sideOffset={placement?.sideOffset ?? 4}
        alignOffset={placement?.alignOffset ?? 0}
        container={container}
        role="dialog"
        aria-label={label}
        data-note-color-popup=""
        data-note-cell-popup={placement ? "" : undefined}
        initialFocus={() => buttons.current[start] ?? true}
        finalFocus={finalFocus ? () => finalFocus() ?? false : undefined}
        onMouseLeave={() => {
          const f = buttons.current.find((b) => b === document.activeElement);
          setName(f ? (f.getAttribute("aria-label") ?? "") : "");
        }}
        onKeyDown={move}
        className="w-[262px] origin-(--transform-origin) px-2 pt-2 pb-1.5 duration-150 motion-reduce:animate-none"
      >
        {off === 1 && shownLast && (
          <div className="mb-1.5 flex items-center gap-2 border-b border-border px-0.5 pb-2 text-xs text-muted-foreground">
            <span>{t("notes:textColors.lastUsed", "Last used")}</span>
            {swatch(shownLast.kind, shownLast.color, true)}
            <span className="min-w-0 truncate">
              {colorName(shownLast.kind, shownLast.color, tr)} · Ctrl+Shift+H
            </span>
          </div>
        )}
        <div className="px-0.5 pt-0.5 pb-1.5 text-xs text-muted-foreground">{textLabel}</div>
        <div role="group" aria-label={textLabel} className="note-swatch-row">
          {ROW.map((c) => swatch("text", c))}
        </div>
        <div className="px-0.5 pt-0.5 pb-1.5 text-xs text-muted-foreground">{bgLabel}</div>
        <div role="group" aria-label={bgLabel} className="note-swatch-row">
          {ROW.map((c) => swatch("background", c))}
        </div>
        <div aria-live="polite" className={cn("min-h-4 px-0.5 text-[11.5px] text-muted-foreground")}>
          {name}
        </div>
      </PopoverContent>
    </Popover>
  );
}
