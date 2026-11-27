/** The highlighter in the reader bar (Plan H5b.1): a second way to mark,
 * beside the selection popover. While it is on, every drag marks at once in
 * the pen colour, a click on a figure or an equation marks it whole, and a
 * click on a mark erases the piece under it. While it is on, a row grows
 * under the reader bar (`HighlighterRow`): the colours on the left and,
 * on the right, which note the strokes go to ("放到 ▾", H5b.1 drag to
 * note). The label names the colour; Escape (once no popover or menu is
 * open) or the button turns it off. Pen and Box turn each other off. */
import { Highlighter } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { MarkDestination } from "@/components/canvas/MarkDestination";
import { colorLabel } from "@/components/notes/blocks/markProps";
import { MARK_COLORS } from "@/lib/marks/htmlMarks";
import { hasOpenLayer } from "@/lib/openLayer";
import { cn } from "@/lib/utils";
import { useMarksStore } from "@/store/marks";
import type { MarkColor } from "@/types/notes";

export function HighlighterControl({ shown }: { shown: boolean }) {
  const { t } = useTranslation("notes");
  const on = useMarksStore((s) => s.penOn);
  const color = useMarksStore((s) => s.penColor);
  const colors = useMarksStore((s) => s.colors);
  const setPen = useMarksStore((s) => s.setPen);
  const names = new Map(colors.map((c) => [c.color, c.name]));
  const name = (c: MarkColor) => colorLabel(c, names.get(c), t);

  useEffect(() => {
    if (!shown && on) setPen(false);
  }, [shown, on, setPen]);
  useEffect(() => {
    if (!on) return;
    // On the window, after the document's own listeners: an Escape that a
    // popover, menu or dialog took (or one closing an open layer) is theirs.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || hasOpenLayer()) return;
      setPen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [on, setPen]);

  const pen = `var(--hl-${color})`;
  return (
    <span
      data-highlighter
      aria-hidden={!shown || undefined}
      inert={!shown ? true : undefined}
      className={cn(
        "inline-flex items-center gap-0.5 transition-opacity duration-150 motion-reduce:transition-none",
        !shown && "pointer-events-none opacity-0",
      )}
      style={{ ["--pen" as string]: pen }}
    >
      <button
        type="button"
        aria-pressed={on}
        title={t(
          "marks.highlighterHint",
          "Highlighter: drag across words to mark them at once; click a figure or equation to mark it; click a mark to erase it. Esc to stop.",
        )}
        onClick={() => {
          if (!on) window.getSelection()?.removeAllRanges();
          setPen(!on);
        }}
        className={cn(
          "inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition-[color,background-color,box-shadow] duration-150 motion-reduce:transition-none",
          on
            ? "bg-foreground/10 text-foreground shadow-[inset_0_-2px_0_var(--pen)]"
            : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <Highlighter aria-hidden className="size-3.5" />
        <GlidingLabel
          text={
            on
              ? t("marks.highlighterOn", { defaultValue: "Highlighter: {{name}}", name: name(color) })
              : t("marks.highlighter", "Highlighter")
          }
        />
      </button>
    </span>
  );
}

/** A label whose width glides to its new text (the colour name coming and
 * going), so the buttons beside it move smoothly instead of jumping. */
function GlidingLabel({ text }: { text: string }) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const o = outer.current;
    const w = inner.current?.offsetWidth ?? 0;
    // Not laid out (hidden, or no layout at all): its natural width.
    if (o) o.style.width = w > 0 ? `${w}px` : "";
  }, [text]);
  return (
    <span
      ref={outer}
      className="inline-block overflow-hidden whitespace-nowrap transition-[width] duration-200 ease-out motion-reduce:transition-none"
    >
      <span ref={inner} className="inline-block">
        {text}
      </span>
    </span>
  );
}

/** The highlighter's row under the reader bar: grows open while the pen
 * is on (its height, so the paper below glides) and folds back when it
 * goes off. The colours on the left; on the right, the note the strokes
 * go to. */
export function HighlighterRow({ paperId }: { paperId: number | null }) {
  const { t } = useTranslation("notes");
  const penOn = useMarksStore((s) => s.penOn);
  const color = useMarksStore((s) => s.penColor);
  const colors = useMarksStore((s) => s.colors);
  const setPen = useMarksStore((s) => s.setPen);
  const names = new Map(colors.map((c) => [c.color, c.name]));
  const on = penOn && paperId !== null;
  // The last paper stays through the fold.
  const [shownPaper, setShownPaper] = useState(paperId);
  if (paperId !== null && paperId !== shownPaper) setShownPaper(paperId);
  return (
    <div
      data-pen-row
      data-state={on ? "open" : "closed"}
      aria-hidden={!on || undefined}
      inert={!on ? true : undefined}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        on ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="@container/penrow flex min-w-0 items-center gap-1 border-b border-border px-2 py-1">
          <span
            role="group"
            aria-label={t("marks.highlighterColor", "Highlighter colour")}
            data-state={on ? "open" : "closed"}
            className="flex shrink-0 flex-wrap gap-0.5"
          >
            {(colors.length ? colors.map((x) => x.color) : MARK_COLORS).map((c) => {
              const name = colorLabel(c, names.get(c), t);
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={c === color}
                  aria-label={name}
                  title={name}
                  onClick={() => setPen(true, c)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-full px-[7px] text-[11.5px] text-muted-foreground transition-colors duration-150 hover:bg-muted motion-reduce:transition-none",
                    c === color && "bg-muted text-foreground shadow-[inset_0_0_0_1px_var(--border)]",
                  )}
                >
                  <span aria-hidden className="block size-3 shrink-0 rounded-full" style={{ background: `var(--hl-${c})` }} />
                  <span aria-hidden className="hidden @min-[480px]/penrow:inline">
                    {name}
                  </span>
                </button>
              );
            })}
          </span>
          <span className="min-w-2 flex-1" />
          {shownPaper !== null && (
            <span className="flex min-w-0 flex-[0_1_260px]">
              <MarkDestination paperId={shownPaper} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
