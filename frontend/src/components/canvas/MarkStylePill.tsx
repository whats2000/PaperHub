/** A mark's colour as the control that changes how it is drawn (a Notion
 * select pill): dot, the colour's label, ▾. With no colour it reads "○ No
 * colour ▾". A press opens the row of styles and colours from it
 * (`MarkRestylePopover`). Used in the note card's header and on every
 * reference block. */
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";

import { colorLabel } from "@/components/notes/blocks/markProps";
import { cn } from "@/lib/utils";
import { useMarkRestyleStore, type PillPlace } from "@/store/markRestyle";
import { useMarksStore } from "@/store/marks";
import { useNotesStore } from "@/store/notes";
import type { MarkKind, MarkLook } from "@/types/notes";

export interface MarkStylePillProps {
  markId: string;
  look: MarkLook & { kind: MarkKind };
  at: PillPlace;
  /** Its reference block (the card's header has none). */
  blockId?: string;
  testId?: string;
}

export function MarkStylePill({ markId, look, at, blockId, testId }: MarkStylePillProps) {
  const { t } = useTranslation("notes");
  const key = `${at}:${blockId ?? ""}:${markId}`;
  const open = useMarkRestyleStore((s) => s.open?.pill === key);
  const toggle = useMarkRestyleStore((s) => s.toggle);
  const fromPalette = useMarksStore((s) => s.colors.find((c) => c.color === look.color)?.name);
  const fromNotes = useNotesStore((s) => (look.color ? s.colorNames[look.color] : undefined));
  const name = look.color
    ? colorLabel(look.color, fromPalette ?? fromNotes, t)
    : t("marks.noColor", "No colour");
  return (
    <button
      type="button"
      data-testid={testId}
      data-mark-pill={markId}
      data-pill-key={key}
      data-at={at}
      draggable={false}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={t("marks.restyleNamed", { defaultValue: "Change style and colour: {{name}}", name })}
      title={t("marks.restyle", "Change style and colour")}
      // In a note the press must not move the caret, select the block or
      // drag it: the pill takes focus itself, and (its parts taking no
      // pointer events) the editor sees the button and leaves it alone.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        toggle({ pill: key, markId, at, known: look, keyboard: e.detail === 0 });
      }}
      className={cn(
        "group/pill inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-foreground/20 pr-1 pl-[7px] font-sans font-normal whitespace-nowrap text-foreground",
        "transition-[background-color,border-color] duration-150 hover:border-foreground/40 hover:bg-foreground/[0.06] aria-expanded:border-foreground/40 aria-expanded:bg-foreground/[0.06]",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
        "*:pointer-events-none",
        at === "card" ? "h-5 max-w-[9rem] text-[11px]/none" : "h-[18px] max-w-[12rem] text-[10.5px]/none",
      )}
    >
      <span
        aria-hidden
        data-dot={look.color ?? "none"}
        className={cn(
          "size-[7px] shrink-0 rounded-full transition-colors duration-150 motion-reduce:transition-none",
          !look.color && "border-[1.5px] border-muted-foreground",
        )}
        style={look.color ? { background: `var(--hl-${look.color})` } : undefined}
      />
      <span className="min-w-0 truncate leading-[1.4]">{name}</span>
      <ChevronDown
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground opacity-55 transition-[opacity,color,rotate] duration-150 ease-out group-hover/pill:text-foreground group-hover/pill:opacity-100 group-focus-visible/pill:text-foreground group-focus-visible/pill:opacity-100 group-aria-expanded/pill:rotate-180 group-aria-expanded/pill:text-foreground group-aria-expanded/pill:opacity-100 motion-reduce:transition-none"
      />
    </button>
  );
}
