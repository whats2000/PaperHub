/** The notes editor's side menu: BlockNote's own (`SideMenuController`,
 * `SideMenu`, its drag-and-drop and its ⋮⋮ menu), with its two buttons
 * drawn like every other control in the gutter: 16 × 24, a 16 px icon at
 * stroke 2 (14 / 14 px in a narrow pane; see gutter.css). Right to left the
 * 52 px gutter holds the fold toggle (FoldControls.tsx), ⋮⋮ and +, so the
 * menu sits one toggle's width (and a 2 px gap) left of the block. The ⋮⋮
 * menu is Delete and Colours… (the A▾ swatches for the whole block, in
 * place of BlockNote's Colors submenu, which offers yellow).
 */
import { SideMenuExtension, SuggestionMenu } from "@blocknote/core/extensions";
import {
  DragHandleMenu,
  RemoveBlockItem,
  SideMenu,
  SideMenuController,
  useBlockNoteEditor,
  useComponentsContext,
  useDictionary,
  useExtension,
  useExtensionState,
  usePortalElement,
  type SideMenuProps,
} from "@blocknote/react";
import { GripVertical, Plus } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useNotesStore } from "@/store/notes";

import { ColorMenu, type CloseReason } from "./ColorMenu";
import { afterNextFrame, useColorPortal } from "./colorPortal";
import { applyBlockColor, blockColor, blockTakesColor, type PickedColor } from "./noteColors";

/** + : a new line below the block, with the slash menu open (an empty line
 * takes the menu itself), as BlockNote's own button does. */
function AddButton() {
  const Components = useComponentsContext()!;
  const dict = useDictionary();
  const editor = useBlockNoteEditor();
  const suggestions = useExtension(SuggestionMenu);
  const block = useExtensionState(SideMenuExtension, { selector: (s) => s?.block });
  if (block === undefined) return null;
  const onClick = () => {
    const content = block.content;
    if (Array.isArray(content) && content.length === 0) {
      editor.setTextCursorPosition(block);
    } else {
      const line = editor.insertBlocks([{ type: "paragraph" }], block, "after")[0]!;
      editor.setTextCursorPosition(line);
    }
    suggestions.openSuggestionMenu("/");
  };
  return (
    <Components.SideMenu.Button
      className="bn-button note-gutter-btn"
      label={dict.side_menu.add_block_label}
      onClick={onClick}
      icon={<Plus aria-hidden data-test="dragHandleAdd" />}
    />
  );
}

/** ⋮⋮ : drag the block, or click for its menu (BlockNote's). */
function DragButton(props: SideMenuProps) {
  const Components = useComponentsContext()!;
  const dict = useDictionary();
  const sideMenu = useExtension(SideMenuExtension);
  const portalElement = usePortalElement();
  const block = useExtensionState(SideMenuExtension, { selector: (s) => s?.block });
  if (block === undefined) return null;
  const Menu = props.dragHandleMenu ?? NoteDragHandleMenu;
  return (
    <Components.Generic.Menu.Root
      onOpenChange={(open) => (open ? sideMenu.freezeMenu() : sideMenu.unfreezeMenu())}
      position="left"
      portalElement={portalElement}
    >
      <Components.Generic.Menu.Trigger>
        <Components.SideMenu.Button
          className="bn-button note-gutter-btn"
          label={dict.side_menu.drag_handle_label}
          draggable
          onDragStart={(e) => sideMenu.blockDragStart(e, block)}
          onDragEnd={sideMenu.blockDragEnd}
          icon={<GripVertical aria-hidden data-test="dragHandle" />}
        />
      </Components.Generic.Menu.Trigger>
      <Menu />
    </Components.Generic.Menu.Root>
  );
}

/** ⋮⋮ → Colours…: the A▾ swatches for the whole block (BlockNote's own
 * `textColor` / `backgroundColor` props), one colour a block. Held by
 * NoteSideMenu, which stays mounted while the side menu comes and goes. */
const BlockColorsContext = createContext<(blockId: string) => void>(() => {});

function BlockColorsItem() {
  const { t } = useTranslation();
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const open = useContext(BlockColorsContext);
  const block = useExtensionState(SideMenuExtension, { selector: (s) => s?.block });
  if (block === undefined || !blockTakesColor(editor, block)) return null;
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => open(block.id)}>
      {t("notes:textColors.blockItem", "Colours…")}
    </Components.Generic.Menu.Item>
  );
}

/** BlockNote's ⋮⋮ menu with its Colors submenu (which offers yellow, the
 * citation colour) replaced by Colours…. */
function NoteDragHandleMenu() {
  const dict = useDictionary();
  return (
    <DragHandleMenu>
      <RemoveBlockItem>{dict.drag_handle.delete_menuitem}</RemoveBlockItem>
      <BlockColorsItem />
    </DragHandleMenu>
  );
}

const dragHandleButton = () =>
  document.querySelector<HTMLElement>(".bn-side-menu [data-test=dragHandle]")?.closest<HTMLElement>("button") ?? null;

function useBlockColors() {
  const { t } = useTranslation();
  const editor = useBlockNoteEditor();
  const sideMenu = useExtension(SideMenuExtension);
  const portal = useColorPortal(editor);
  const last = useNotesStore((s) => s.lastColor);
  const setLast = useNotesStore((s) => s.setLastColor);
  const [target, setTarget] = useState<{ blockId: string; current: PickedColor | null } | null>(null);
  const [open, setOpen] = useState(false);
  const closedBy = useRef<CloseReason>("outside");
  const lastRect = useRef<DOMRect | null>(null);
  const anchor = useMemo(
    () => ({
      getBoundingClientRect: () => {
        const b = dragHandleButton();
        if (b) lastRect.current = b.getBoundingClientRect();
        return lastRect.current ?? new DOMRect();
      },
    }),
    [],
  );
  const openFor = useCallback(
    (blockId: string) => {
      const b = dragHandleButton();
      if (b) lastRect.current = b.getBoundingClientRect();
      const block = editor.getBlock(blockId);
      const current = blockColor(block?.props);
      // After the ⋮⋮ menu has closed (its exit, and its unfreeze): the ⋮⋮
      // stays while the swatches are open, as their anchor.
      window.setTimeout(() => {
        sideMenu.freezeMenu();
        setTarget({ blockId, current });
        setOpen(true);
      }, 150);
    },
    [editor, sideMenu],
  );
  const close = (reason: CloseReason) => {
    closedBy.current = reason;
    setOpen(false);
    // The ⋮⋮ stays until the menu has shrunk away and the focus is back on
    // it (Esc, finalFocus below), then follows the pointer again.
    window.setTimeout(() => sideMenu.unfreezeMenu(), 400);
  };
  const menu = target ? (
    <ColorMenu
      key={target.blockId}
      open={open}
      anchor={anchor as never}
      label={t("notes:textColors.blockTitle", "Block colour")}
      current={target.current}
      last={last}
      container={portal}
      onPick={(kind, color) => {
        close("pick");
        afterNextFrame(() => {
          applyBlockColor(editor, target.blockId, kind, color);
          if (color !== "default") setLast({ kind, color });
        });
      }}
      onClose={close}
      finalFocus={() => {
        if (closedBy.current === "escape") return dragHandleButton() ?? false;
        if (closedBy.current === "pick") editor.focus();
        return false;
      }}
    />
  ) : null;
  return { openFor, menu };
}

function NoteSideMenuView(props: SideMenuProps) {
  return (
    <SideMenu {...props}>
      <AddButton />
      <DragButton {...props} />
    </SideMenu>
  );
}

/** The side menu (pass `sideMenu={false}` to BlockNoteView). */
export function NoteSideMenu() {
  const colors = useBlockColors();
  return (
    <BlockColorsContext.Provider value={colors.openFor}>
      <SideMenuController sideMenu={NoteSideMenuView} />
      {colors.menu}
    </BlockColorsContext.Provider>
  );
}
