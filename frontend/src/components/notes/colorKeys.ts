/** Ctrl/Cmd+Shift+H: the last colour picked (A▾ or the cell menu's
 * Colours…) on the selected words, or on the selected cells. With none
 * picked yet, a toast says where to pick one. */
import { createExtension } from "@blocknote/core";
import { toast } from "sonner";

import i18n from "@/lib/i18n";
import { useNotesStore } from "@/store/notes";

import { applyCellColor, applyTextColor, isCellSelection } from "./noteColors";

export const colorKeys = createExtension({
  key: "paperhubColorKeys",
  keyboardShortcuts: {
    "Mod-Shift-h": ({ editor }) => {
      const state = editor.prosemirrorState;
      const cells = isCellSelection(state);
      if (!cells && state.selection.empty) return false;
      const last = useNotesStore.getState().lastColor;
      if (!last) {
        toast(
          i18n.t(
            "notes:textColors.noLast",
            "No colour used yet: pick one from A▾, or from a table's ⋮ → Colours…",
          ),
        );
        return true;
      }
      if (cells) applyCellColor(editor, last.kind, last.color);
      else applyTextColor(editor, last.kind, last.color);
      return true;
    },
  },
});
