/** The notes formatting bar: B I U S · quote, code, hide, colour (A▾) ·
 * Link, Comment.
 *
 * Every tooltip names the Markdown and the key, so the bar teaches the
 * shortcuts. The Comment button starts a comment on the selection (`onComment`;
 * Ctrl+Shift+M does the same, bound in noteComments.tsx). A▾ opens the
 * colour swatches under it (ColorMenu.tsx); its A is underlined in the last
 * colour picked (the text's own colour before any), which Ctrl+Shift+H
 * applies (colorKeys.ts). The bar is never wider than the editor: in a
 * narrow pane it wraps to two rows instead of being cut off.
 */
import { SuggestionMenu } from "@blocknote/core/extensions";
import {
  FormattingToolbar,
  FormattingToolbarController,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  usePortalElement,
} from "@blocknote/react";
import { AtSign, Bold, Code, EyeOff, Italic, MessageSquare, Quote, Strikethrough, Underline } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { useTranslation } from "react-i18next";

import { useNotesStore } from "@/store/notes";

import { atomCaretKey } from "./atomCaret";
import { ColorMenu, type CloseReason } from "./ColorMenu";
import { applyTextColor, colorVar, selectionColor, type PickedColor } from "./noteColors";
import type { noteSchema } from "./schema";
import { selectionIsQuote, toggleQuote } from "./formatActions";
import { FORMAT_BUTTONS, formatHint, type FormatId } from "./formatButtons";

const ICONS: Record<FormatId, ReactNode> = {
  bold: <Bold className="size-4" />,
  italic: <Italic className="size-4" />,
  underline: <Underline className="size-4" />,
  strike: <Strikethrough className="size-4" />,
  quote: <Quote className="size-4" />,
  code: <Code className="size-4" />,
  hidden: <EyeOff className="size-4" />,
  color: null,
  link: <AtSign className="size-4" />,
  comment: <MessageSquare className="size-4" />,
};

type NoteBlockSchema = typeof noteSchema.blockSchema;
type NoteInlineSchema = typeof noteSchema.inlineContentSchema;
type NoteStyleSchema = typeof noteSchema.styleSchema;
type StyleId = "bold" | "italic" | "underline" | "strike" | "code" | "hidden";

function Separator() {
  return <span aria-hidden className="mx-0.5 w-px self-stretch bg-border" />;
}

/** A▾: the A underlined in the last colour picked, and a chevron that
 * turns while the swatches are open. */
function ColorButton({ current }: { current: PickedColor | null }) {
  const { t } = useTranslation();
  const C = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const portal = usePortalElement();
  const last = useNotesStore((s) => s.lastColor);
  const setLast = useNotesStore((s) => s.setLastColor);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const closedBy = useRef<CloseReason>("outside");
  const name = t("notes:format.color", "Text colour");
  const close = (reason: CloseReason) => {
    closedBy.current = reason;
    setOpen(false);
  };
  return (
    <>
      <C.FormattingToolbar.Button
        {...({ ref: setAnchor } as object)}
        className="bn-button note-color-button"
        data-test="color"
        label={name}
        mainTooltip={name}
        secondaryTooltip={formatHint("color", (k, en) => t(k, en))}
        aria-haspopup="dialog"
        aria-expanded={open}
        icon={
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m6 16 6-12 6 12" />
            <path d="M8 12h8" />
            <path
              data-color-line=""
              d="M4 21h16"
              strokeWidth={3}
              style={{ stroke: last ? colorVar(last.kind, last.color as never) : "currentColor" }}
            />
          </svg>
        }
        onClick={() => (open ? close("outside") : setOpen(true))}
      >
        <svg viewBox="0 0 24 24" className="note-color-chevron size-3" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m6 9 6 6 6-6" />
        </svg>
      </C.FormattingToolbar.Button>
      {anchor && (
        <ColorMenu
          open={open}
          anchor={anchor}
          label={name}
          current={current}
          last={last}
          container={portal}
          onPick={(kind, color) => {
            applyTextColor(editor, kind, color);
            if (color !== "default") setLast({ kind, color });
            close("pick");
          }}
          onClose={close}
          finalFocus={() => {
            // Esc: back on A▾, the selection as it was. A pick: the words
            // stay selected in the editor. Outside: where the click went.
            if (closedBy.current === "escape") return anchor.isConnected ? anchor : false;
            if (closedBy.current === "pick") editor.focus();
            return false;
          }}
        />
      )}
    </>
  );
}

/** Keeps the bar within the editor's width (16 px to spare), so it wraps. */
function useBarWidth(editor: { domElement?: HTMLElement | null }, probe: HTMLElement | null) {
  useLayoutEffect(() => {
    const bar = probe?.closest<HTMLElement>(".bn-formatting-toolbar");
    const host = editor.domElement;
    if (!bar || !host) return;
    const fit = () => {
      const w = host.getBoundingClientRect().width;
      if (w > 0) bar.style.maxWidth = `${Math.max(200, w - 16)}px`;
    };
    fit();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    ro?.observe(host);
    return () => ro?.disconnect();
  }, [editor, probe]);
}

function Bar({ onComment }: { onComment?: () => void }) {
  const { t } = useTranslation();
  const C = useComponentsContext()!;
  const editor = useBlockNoteEditor<NoteBlockSchema, NoteInlineSchema, NoteStyleSchema>();
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e.isEditable) return undefined;
      // A selected divider, equation or reference has no words to format
      // (BlockNote shows its bar for any selected block without text).
      if (e.prosemirrorState.selection instanceof NodeSelection) return undefined;
      // Nor does a table with the caret beside it (its cells all selected).
      if (atomCaretKey.getState(e.prosemirrorState)) return undefined;
      const styles = e.getActiveStyles() as Record<string, unknown>;
      return {
        bold: !!styles.bold,
        italic: !!styles.italic,
        underline: !!styles.underline,
        strike: !!styles.strike,
        code: !!styles.code,
        hidden: !!styles.hidden,
        quote: selectionIsQuote(e),
        color: selectionColor(e),
      };
    },
  });
  const [probe, setProbe] = useState<HTMLElement | null>(null);
  useBarWidth(editor, probe);
  if (!state) return null;

  const button = (
    id: FormatId,
    props: { onClick?: () => void; isSelected?: boolean; isDisabled?: boolean; children?: ReactNode },
  ) => {
    const name = t(`notes:format.${id}`, FORMAT_BUTTONS.find((b) => b.id === id)!.name);
    return (
      <C.FormattingToolbar.Button
        key={id}
        className="bn-button"
        data-test={id}
        label={name}
        mainTooltip={name}
        secondaryTooltip={formatHint(id, (k, en) => t(k, en))}
        icon={ICONS[id]}
        {...props}
      />
    );
  };
  const toggle = (id: StyleId) =>
    button(id, {
      isSelected: state[id],
      onClick: () => {
        editor.focus();
        editor.toggleStyles({ [id]: true });
      },
    });

  return (
    <FormattingToolbar>
      {toggle("bold")}
      {toggle("italic")}
      {toggle("underline")}
      {toggle("strike")}
      <Separator />
      {button("quote", {
        isSelected: state.quote,
        onClick: () => {
          editor.focus();
          toggleQuote(editor);
        },
      })}
      {toggle("code")}
      {toggle("hidden")}
      <ColorButton current={state.color} />
      <span ref={setProbe} aria-hidden className="mx-0.5 w-px self-stretch bg-border" />
      {button("link", {
        onClick: () => {
          editor.focus();
          editor.getExtension(SuggestionMenu)?.openSuggestionMenu("@");
        },
        children: <span className="text-[13px]">{t("notes:format.linkLabel", "Link")}</span>,
      })}
      {button("comment", {
        isDisabled: !onComment,
        onClick: onComment,
        children: <span className="text-[13px]">{t("notes:format.commentLabel", "Comment")}</span>,
      })}
    </FormattingToolbar>
  );
}

/** Mounts the bar in place of BlockNote's default (pass `formattingToolbar={false}`
 * to the view). */
export function NoteFormattingBar({ onComment, hidden = false }: { onComment?: () => void; hidden?: boolean }) {
  // `hidden`: find is open, its match selected in the note: the bar closes
  // (with its own fade) instead of covering the lines around the match.
  // Selected table cells have the table's own ⌄ cell menu, not a text bar
  // (text selected inside one cell is a text selection and keeps the bar).
  const editor = useBlockNoteEditor();
  const cells = useEditorState({
    editor,
    selector: ({ editor: e }) => e.prosemirrorState.selection instanceof CellSelection,
  });
  return (
    <FormattingToolbarController
      formattingToolbar={() => <Bar onComment={onComment} />}
      floatingUIOptions={hidden || cells ? HIDDEN : undefined}
    />
  );
}

const HIDDEN = { useFloatingOptions: { open: false } };
