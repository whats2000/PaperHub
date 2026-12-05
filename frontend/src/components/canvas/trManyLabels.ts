/** What the confirm strip and the handles say while a mark's range is
 * edited, its words there or lost (board items tr-many, tr-replace): the
 * HTML reader, a PDF page and a PDF paragraph's translation card say the
 * same. */
import type { TFunction } from "i18next";

import { colorLabel } from "@/components/notes/blocks/markProps";
import { wordsState } from "@/lib/marks/trWords";
import { STYLE_NAME } from "@/lib/marks/palette";
import type { PickerLabels, StripLabels } from "@/lib/marks/wordPicker";
import type { Mark, MarkColorInfo, MarkStyle } from "@/types/notes";

/** Its words were lost (deleted, its anchor or its translated words gone):
 * the strip shows the closest place beside the words marked then. */
export function wordsLost(mark: Mark, lost?: Mark | null): boolean {
  return !!lost || mark.status !== "ok" || (!!mark.lang && wordsState(mark) === "gone");
}

export function stripLabels(t: TFunction, mark: Mark, colors: readonly MarkColorInfo[]): StripLabels {
  const style: MarkStyle = mark.style ?? "highlight";
  const color = mark.color ? colorLabel(mark.color, colors.find((c) => c.color === mark.color)?.name, t) : "";
  const styleName = t(`notes:marks.style.${style}`, STYLE_NAME[style]);
  return {
    group: t("notes:markRange.group", "Edit the mark's range"),
    label: [color, styleName].filter(Boolean).join(" · "),
    cancel: t("notes:trMany.cancel", "Cancel"),
    confirm: t("notes:trMany.confirm", "Confirm"),
    found: t("notes:markRange.found", "The closest place found; compare them, then confirm"),
    then: t("notes:markRange.then", "Words marked then"),
    now: t("notes:markRange.now", "Words chosen now"),
    tip: t("notes:trMany.tip", "Drag the dots at either end to change the words (keyboard: Tab to a dot, then the arrow keys)"),
    none: t("notes:refLost.none", "No similar sentence found in the paper; drag across the paper to choose the words"),
    stale: t("notes:trMany.stale", "The translation was just updated; moved to the closest place in the new one"),
  };
}

export function pickLabels(t: TFunction): PickerLabels {
  return {
    start: t("notes:trMany.handleStart", "Start of the mark"),
    end: t("notes:trMany.handleEnd", "End of the mark"),
    startText: (words) => t("notes:trMany.handleStartText", { defaultValue: "Starts at “{{words}}…”", words }),
    endText: (words, count) => t("notes:trMany.handleEndText", { defaultValue: "Ends at “…{{words}}”, {{count}} characters", words, count }),
  };
}
