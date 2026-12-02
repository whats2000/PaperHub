/** In a mark's note card (and its reference in the notes pane), for a mark
 * made on a translation (board item tr-many): with its words gone, the
 * words the user marked in full and 重新標到新譯文; moved onto words of the
 * new translation, both — what was marked then and what it is on now — and
 * 改標別的字. Either button asks the reader to start moving it. It opens and
 * closes with its height. */
import { useTranslation } from "react-i18next";

import { markedWords } from "@/lib/marks/trList";
import { usePresence } from "@/hooks/usePresence";
import { movedWords } from "@/lib/marks/translationMarks";
import type { WordsState } from "@/lib/marks/trWords";
import { cn } from "@/lib/utils";
import type { Mark } from "@/types/notes";

export function TrMoveNotice({
  mark,
  words,
  onMove,
  className,
  quote = true,
}: {
  mark: Mark | undefined;
  words: WordsState;
  onMove: (markId: string, from: HTMLElement) => void;
  className?: string;
  /** Show the words marked (a reference in the pane shows them itself). */
  quote?: boolean;
}) {
  const { t } = useTranslation();
  const now = mark ? movedWords(mark) : null;
  const kind = !mark?.lang ? null : words === "original" ? "changed" : now !== null && words === "there" ? "moved" : null;
  const open = kind !== null;
  const { mounted } = usePresence(open, 200);
  return (
    <div
      data-state={open ? "open" : "closed"}
      inert={!open}
      className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
    >
      <div className="min-h-0 overflow-hidden">
        {mounted && mark && (
          <div data-testid="tr-move-notice" data-kind={kind ?? undefined} className={cn("font-sans text-xs", className)}>
            {quote && (
              <>
                <p className="text-muted-foreground">{t("notes:trMany.youMarked", "What you marked")}</p>
                <p
                  className="mt-0.5 border-l-[3px] border-(--mc) pl-2 font-serif text-[13px] leading-relaxed text-foreground"
                  style={{ ["--mc" as string]: mark.color ? `var(--hl-${mark.color})` : "var(--muted-foreground)" }}
                >
                  {markedWords(mark)}
                </p>
              </>
            )}
            {kind === "moved" && (
              <p data-testid="tr-move-now" className="mt-1.5 text-muted-foreground">
                {t("notes:trMany.nowOn", "Now on the new translation")}
                {": "}
                <q className="text-foreground [quotes:'「'_'」']">{now}</q>
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={(e) => onMove(mark.id, e.currentTarget)}
                className={cn(
                  "inline-flex items-center rounded-md px-2 py-0.5 text-xs transition-colors duration-150 motion-reduce:transition-none",
                  kind === "changed"
                    ? "bg-primary text-primary-foreground hover:bg-primary/90"
                    : "border border-border bg-background text-foreground hover:bg-accent",
                )}
              >
                {kind === "moved" ? t("notes:trMany.moveAgain", "Mark other words") : t("notes:trMany.move", "Mark it on the new translation")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
