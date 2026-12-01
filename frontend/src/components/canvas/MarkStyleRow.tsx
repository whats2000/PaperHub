/** The row of styles and colours of a mark:
 *
 *   [ Highlight | Underline | Wavy | Bar ]  ● ● ● ●  ○ (no colour)
 *
 * Under a selection (`MarkPopover`) a swatch marks it in the style chosen;
 * on a mark already made (`MarkRestylePopover`, `current`) the mark's own
 * style and colour are pressed and a pick changes it. */
import { useTranslation } from "react-i18next";

import { colorLabel } from "@/components/notes/blocks/markProps";
import { DEFAULT_PALETTE, MARK_STYLES, STYLE_NAME } from "@/lib/marks/palette";
import { cn } from "@/lib/utils";
import type { MarkColor, MarkColorInfo, MarkStyle } from "@/types/notes";

const STYLE_ICON: Record<MarkStyle, React.ReactNode> = {
  highlight: <span className="rounded-[2px] bg-current/25 px-0.5">ab</span>,
  underline: <span className="underline decoration-2 underline-offset-2">ab</span>,
  wavy: <span className="underline decoration-wavy decoration-[1.5px] underline-offset-2">ab</span>,
  bar: <span className="border-l-[2.5px] border-current pl-1">ab</span>,
};

export interface MarkStyleRowProps {
  /** A passage (a figure, an equation or a box has no style). */
  styled: boolean;
  /** The style chosen (of a mark: its own). */
  style: MarkStyle | null;
  colors: readonly MarkColorInfo[];
  /** A mark already made: its colour (absent: something is being marked). */
  current?: { color: MarkColor | null };
  busy?: boolean;
  onStyle: (style: MarkStyle) => void;
  onColor: (color: MarkColor | null) => void;
  className?: string;
  /** More actions at its end. */
  children?: React.ReactNode;
}

/** The ring round the current mark's swatch. */
const RING =
  "transition-shadow duration-150 group-aria-pressed:shadow-[0_0_0_2px_var(--popover),0_0_0_3.5px_var(--foreground)] motion-reduce:transition-none";

export function MarkStyleRow({
  styled,
  style,
  colors,
  current,
  busy = false,
  onStyle,
  onColor,
  className,
  children,
}: MarkStyleRowProps) {
  const { t } = useTranslation("notes");
  const names = new Map(colors.map((c) => [c.color, c.name]));
  const keys = colors.length ? colors.map((c) => c.color) : Object.keys(DEFAULT_PALETTE);
  // The mark's own colour always shows, even before the palette loads.
  if (current?.color && !keys.includes(current.color)) keys.push(current.color);
  const styleName = t(`marks.style.${style ?? "highlight"}`, STYLE_NAME[style ?? "highlight"]);
  // A highlight needs a colour: with it chosen, ○ is off.
  const needsColor = styled && style === "highlight";
  const noneLabel = needsColor && !busy
    ? t("marks.noColorHighlight", "A highlight needs a colour")
    : current
      ? t("marks.noColor", "No colour")
      : styled
        ? t("marks.markAsNoColor", { defaultValue: "{{style}}: no colour", style: styleName })
        : t("marks.objectNoColor", "Mark: no colour");
  const pressed = (color: MarkColor | null) => (current ? current.color === color : undefined);

  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      {styled && (
        <div role="group" aria-label={t("marks.styleGroup", "Style")} className="flex items-center gap-0.5">
          {MARK_STYLES.map((st) => (
            <button
              key={st}
              type="button"
              aria-pressed={style === st}
              aria-label={t(`marks.style.${st}`, STYLE_NAME[st])}
              title={t(`marks.style.${st}`, STYLE_NAME[st])}
              onClick={() => onStyle(st)}
              className={cn(
                "inline-flex h-[26px] items-center rounded-md px-1.5 text-[12px] text-muted-foreground transition-colors duration-150 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                current && "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                style === st && "bg-accent text-foreground",
              )}
            >
              {STYLE_ICON[st]}
            </button>
          ))}
          <span aria-hidden className="mx-[3px] h-[18px] w-px bg-border" />
        </div>
      )}
      {keys.map((color) => {
        const name = colorLabel(color, names.get(color), t);
        const label = current
          ? t("marks.colorNamed", { defaultValue: "Colour: {{name}}", name })
          : styled
            ? t("marks.markAs", { defaultValue: "{{style}}: {{name}}", style: styleName, name })
            : t("marks.objectAs", { defaultValue: "Mark: {{name}}", name });
        return (
          <button
            key={color}
            type="button"
            disabled={busy}
            aria-pressed={pressed(color)}
            aria-label={label}
            title={name}
            onClick={() => onColor(color)}
            className={cn(
              "group inline-flex h-[26px] items-center gap-0 rounded-full px-[5px] text-xs transition-[gap,background-color] duration-150 ease-out hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-50 motion-reduce:transition-none",
              // The name slides out beside its swatch; on a made mark the
              // row keeps its width (the name is in the tooltip).
              current
                ? "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                : "hover:gap-[5px] focus-visible:gap-[5px]",
            )}
          >
            <span
              aria-hidden
              className={cn("block size-3.5 shrink-0 rounded-full", current && RING)}
              style={{ background: `var(--hl-${color})` }}
            />
            {!current && (
              <span
                aria-hidden
                className="max-w-0 overflow-hidden whitespace-nowrap transition-[max-width] duration-150 ease-out group-hover:max-w-[90px] group-focus-visible:max-w-[90px] motion-reduce:transition-none"
              >
                {name}
              </span>
            )}
          </button>
        );
      })}
      <button
        type="button"
        // On a made mark it stays reachable, to say why it is off.
        disabled={current ? busy : busy || needsColor}
        aria-disabled={current && needsColor ? true : undefined}
        aria-pressed={pressed(null)}
        aria-label={noneLabel}
        title={noneLabel}
        onClick={() => {
          if (!needsColor) onColor(null);
        }}
        className={cn(
          "group inline-flex h-[26px] items-center rounded-full px-[5px] transition-colors duration-150 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-35",
          current &&
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-disabled:cursor-not-allowed aria-disabled:bg-transparent aria-disabled:opacity-35",
        )}
      >
        <span
          aria-hidden
          className={cn("block size-3.5 rounded-full border-[1.5px] border-muted-foreground", current && RING)}
        />
      </button>
      {children}
    </div>
  );
}
