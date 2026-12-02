/** A mark made on a translation whose words are gone, in its note block and
 * its note card (board item tr-many):
 *
 * - `TrChangedNotice`: one yellow dashed box under the block's tag line —
 *   what happened and its consequence ("the translation has changed; this
 *   mark isn't on the paper for now"), and on its right the one way back,
 *   重新標到新譯文 (under the text when narrow). It folds away with its
 *   height once the mark is on the new words.
 * - `TrNowLine`: the grey line under the words the user marked once it was
 *   put on words of the new translation — those words (the note keeps what
 *   was marked). It unfolds with its height.
 * - `TrMovedNotice`: a moved mark's note card says both, with 改標別的字. */
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { usePresence } from "@/hooks/usePresence";
import { movedWords } from "@/lib/marks/translationMarks";
import { cn } from "@/lib/utils";
import type { Mark } from "@/types/notes";

const FOLD = "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none";

/** A box that opens and closes with its height. */
function Fold({ open, children, className }: { open: boolean; children: React.ReactNode; className?: string }) {
  const { mounted } = usePresence(open, 200);
  return (
    <div
      data-state={open ? "open" : "closed"}
      inert={!open}
      className={cn(FOLD, open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0", className)}
    >
      <div className="min-h-0 overflow-hidden">{mounted && children}</div>
    </div>
  );
}

export function TrChangedNotice({
  open,
  testId,
  onMove,
  className,
  kind = "tr",
}: {
  open: boolean;
  testId: string;
  /** Its translation changed ("tr"), or it lost its place on the paper any
   * other way ("paper": deleted, its anchor gone); the cause is not said. */
  kind?: "tr" | "paper";
  /** 重新標到新譯文 (the button it was pressed on). */
  onMove: (from: HTMLElement) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Fold open={open}>
      <div
        data-testid={testId}
        data-kind={kind}
        className={cn(
          "flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border border-dashed border-amber-500/60 bg-amber-500/10 py-1 pr-1.5 pl-2 font-sans text-xs leading-[1.4] text-amber-700 dark:text-amber-300",
          className,
        )}
      >
        <TriangleAlert className="size-[13px] shrink-0" aria-hidden />
        <span className="min-w-0 flex-[1_1_180px]">
          {kind === "tr"
            ? t("notes:trMany.notice", "The translation has changed; this mark isn't on the paper for now")
            : t("notes:refLost.notice", "This mark isn't on the paper for now")}
        </span>
        <button
          type="button"
          tabIndex={open ? 0 : -1}
          data-ref-action="move"
          onClick={(e) => onMove(e.currentTarget)}
          className="ml-auto shrink-0 rounded-[5px] border border-amber-600/55 bg-background px-2.5 text-xs leading-[22px] font-medium whitespace-nowrap text-foreground transition-colors duration-150 hover:bg-amber-500/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
        >
          {kind === "tr"
            ? t("notes:trMany.move", "Mark it on the new translation")
            : t("notes:refLost.move", "Mark it on the paper again")}
        </button>
      </div>
    </Fold>
  );
}

export function TrNowLine({
  words,
  testId,
  className,
  kind = "tr",
}: {
  words: string | null;
  testId: string;
  className?: string;
  /** Moved off a changed translation ("tr"), or put back from a lost
   * reference ("paper"). */
  kind?: "tr" | "paper";
}) {
  const { t } = useTranslation();
  return (
    <Fold open={words !== null}>
      <p data-testid={testId} className={cn("mt-0.5 font-sans text-xs text-muted-foreground", className)}>
        {kind === "tr"
          ? t("notes:trMany.nowLine", { defaultValue: "New translation: “{{words}}”", words: words ?? "" })
          : t("notes:refLost.nowLine", { defaultValue: "Now on: “{{words}}”", words: words ?? "" })}
      </p>
    </Fold>
  );
}

/** The words a mark was made on, as the user marked them. */
const markedWords = (m: Mark) =>
  m.pieces
    .filter((p) => !p.erased && !p.removed)
    .map((p) => p.quote)
    .join(" … ");

export function TrMovedNotice({
  mark,
  open,
  onMove,
  className,
}: {
  mark: Mark;
  open: boolean;
  /** 改標別的字 (the button it was pressed on). */
  onMove: (from: HTMLElement) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const now = movedWords(mark);
  return (
    <Fold open={open && now !== null}>
      <div data-testid="tr-move-notice" data-kind="moved" className={cn("font-sans text-xs", className)}>
        <p className="text-muted-foreground">{t("notes:trMany.youMarked", "What you marked")}</p>
        <p
          className="mt-0.5 border-l-[3px] border-(--mc) pl-2 font-serif text-[13px] leading-relaxed text-foreground"
          style={{ ["--mc" as string]: mark.color ? `var(--hl-${mark.color})` : "var(--muted-foreground)" }}
        >
          {markedWords(mark)}
        </p>
        <p data-testid="tr-move-now" className="mt-1.5 text-muted-foreground">
          {t("notes:trMany.nowOn", "Now on the new translation")}
          {": "}
          <q className="text-foreground [quotes:'「'_'」']">{now}</q>
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button
            type="button"
            tabIndex={open ? 0 : -1}
            onClick={(e) => onMove(e.currentTarget)}
            className="inline-flex items-center rounded-md border border-border bg-background px-2 py-0.5 text-xs text-foreground transition-colors duration-150 hover:bg-accent motion-reduce:transition-none"
          >
            {t("notes:trMany.moveAgain", "Mark other words")}
          </button>
        </div>
      </div>
    </Fold>
  );
}
