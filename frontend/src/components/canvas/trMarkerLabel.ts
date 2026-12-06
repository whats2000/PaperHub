/** What a 文 marker says: its tooltip and its accessible name. A mark whose
 * words are gone has none (board item tr-many). */
import type { TFunction } from "i18next";

import { langShort } from "@/components/notes/blocks/markProps";

export function trMarkerLabel(t: TFunction, lang: string | null): string {
  return t("notes:marks.trMarker", {
    defaultValue: "A mark on the {{lang}} translation. Show it",
    lang: langShort(lang ?? ""),
  });
}
