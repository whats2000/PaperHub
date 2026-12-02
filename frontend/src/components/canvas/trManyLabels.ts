/** What the confirm strip and the handles say while a mark whose translated
 * words are gone is put on words of the new translation (board item
 * tr-many): the HTML reader and a PDF paragraph's translation card say the
 * same. */
import type { TFunction } from "i18next";

import { colorLabel } from "@/components/notes/blocks/markProps";
import { lostKind } from "@/lib/marks/findLostQuote";
import { STYLE_NAME } from "@/lib/marks/palette";
import type { PickerLabels, StripLabels } from "@/lib/marks/wordPicker";
import type { Mark, MarkColorInfo, MarkStyle } from "@/types/notes";

export function stripLabels(t: TFunction, mark: Mark, colors: readonly MarkColorInfo[]): StripLabels {
  const style: MarkStyle = mark.style ?? "highlight";
  const color = mark.color ? colorLabel(mark.color, colors.find((c) => c.color === mark.color)?.name, t) : "";
  const styleName = t(`notes:marks.style.${style}`, STYLE_NAME[style]);
  return {
    group:
      lostKind(mark) === "tr"
        ? t("notes:trMany.move", "Mark it on the new translation")
        : t("notes:refLost.move", "Mark it on the paper again"),
    label: [color, styleName].filter(Boolean).join(" · "),
    cancel: t("notes:trMany.cancel", "Cancel"),
    confirm: t("notes:trMany.confirm", "Confirm"),
    was: t("notes:trMany.was", "What you marked: "),
    more: t("notes:trMany.more", "More"),
    less: t("notes:trMany.less", "Less"),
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
