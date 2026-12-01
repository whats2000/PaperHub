/** What a 文 marker says: its tooltip and its accessible name. */
import type { TFunction } from "i18next";

import { langShort } from "@/components/notes/blocks/markProps";
import { shownOnOriginal } from "@/store/translation";

/** `changed`: the marked words are gone and the original is marked. */
export function trMarkerLabel(t: TFunction, lang: string | null, changed: boolean): { title: string; name: string } {
  if (changed) {
    return {
      title: shownOnOriginal(t),
      name: t("notes:marks.trOnOriginalOpen", "The translation has changed. The original is shown now. Open its note"),
    };
  }
  const label = t("notes:marks.trMarker", {
    defaultValue: "A mark on the {{lang}} translation. Show it",
    lang: langShort(lang ?? ""),
  });
  return { title: label, name: label };
}
