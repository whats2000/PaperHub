/** What a 文 marker says: its tooltip and its accessible name. */
import type { TFunction } from "i18next";

import { langShort } from "@/components/notes/blocks/markProps";
import { shownOnOriginal } from "@/store/translation";

/** `changed`: the marked words are gone and the original is marked. */
export function trMarkerLabel(t: TFunction, lang: string | null, changed: boolean): { title: string; name: string } {
  if (changed) {
    return {
      title: shownOnOriginal(t),
      name: t("notes:marks.trOnOriginalOpen", "The translation has changed. Shown on the whole original paragraph for now. Open its note"),
    };
  }
  const label = t("notes:marks.trMarker", {
    defaultValue: "A mark on the {{lang}} translation. Show it",
    lang: langShort(lang ?? ""),
  });
  return { title: label, name: label };
}

/** What the one 文 of several marks on a paragraph (their words gone) says. */
export function trManyLabel(t: TFunction, count: number): { title: string; name: string } {
  return {
    title: t("notes:trMany.header", "The translation has changed and the words you marked can't be found, so these marks are shown on the whole original paragraph for now, not on the sentence you marked."),
    name: t("notes:trMany.markerName", {
      defaultValue: "{{count}} marks whose translation has changed. Open the list",
      count,
    }),
  };
}
