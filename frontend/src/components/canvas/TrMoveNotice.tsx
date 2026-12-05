/** A mark made on a translation whose words are gone, in its note block and
 * its note card (board item tr-many):
 *
 * - `TrChangedNotice`: one yellow dashed box under the block's tag line —
 *   what happened and its consequence ("the translation has changed; this
 *   mark isn't on the paper for now"), and on its right the one way back,
 *   重新標到新譯文 (under the text when narrow). It folds away with its
 *   height once the mark is on the new words.
 *
 * Once it is on other words, its block shows those words only, as if it had
 * been marked there (board item tr-replace): no second line. */
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import { usePresence } from "@/hooks/usePresence";
import { cn } from "@/lib/utils";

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
