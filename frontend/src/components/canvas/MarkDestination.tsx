/** "放到 ▾" (H5b.1 drag to note): which note a mark goes to, shown only at
 * the moment of marking — the mark popover's second row, the figure's
 * popover and the highlighter's colour row. The default is the note and
 * place last edited this visit (another paper's note too), else the marked
 * paper's own note; the menu lists every paper's note of the chat, each
 * with where the mark would land, and a pick sticks for the next marks
 * until the caret goes into another note (Zotero 7's "Add to note";
 * Notion's "Move to" menu).
 *
 * The menu floats outside the popover (the popover never grows or moves):
 * it grows from its button and shrinks back into it, opening upward when
 * there is no room below. ↑ ↓ move, Enter picks, Escape closes back to the
 * button (a second Escape is the popover's). */
import { Check, ChevronDown, CornerDownRight, FileText } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { usePresence } from "@/hooks/usePresence";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/store/chat";
import {
  defaultDestinationPaper,
  destinationPaper,
  destinationPlace,
  useMarkDestStore,
} from "@/store/markDest";
import { useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

/** The menu is at least this wide (px). */
const MENU_MIN_WIDTH = 268;
const EDGE = 8;

/** A block's first words: up to 16 characters, cut at a word when there
 * are words, without trailing punctuation. */
function snippet(text: string): string {
  const flat = text
    .replace(/\[chunk:\d+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= 16) return flat;
  let cut = flat.slice(0, 16);
  const space = cut.lastIndexOf(" ");
  if (space > 6) cut = cut.slice(0, space);
  return `${cut.replace(/[\s\p{P}]+$/u, "")}…`;
}

/** The heading the block sits under (a section or a heading above it). */
function sectionOf(blocks: readonly NoteBlock[], blockId: string | null): string {
  let i = blockId === null ? blocks.length - 1 : blocks.findIndex((b) => b.id === blockId);
  for (; i >= 0; i--) {
    const b = blocks[i]!;
    if ((b.type === "heading" || b.type === "section") && b.text.trim()) return b.text.trim();
  }
  return "";
}

interface Row {
  paperId: number;
  /** "LoRA note". */
  name: string;
  /** "› 3. Low-rank intuition · after “ΔW is…”" / "end of note". */
  where: string;
}

/** Every enabled paper's note in the chat, with where a mark would land. */
function useRows(markedPaperId: number): { rows: Row[]; dest: number; def: number } {
  const { t } = useTranslation("notes");
  const chatId = useChatStore((s) => s.activeSessionId);
  const refs = useChatStore((s) => {
    const backend = s.sessions.find((x) => x.id === s.activeSessionId)?.backend_session_id;
    return backend == null ? undefined : s.referencesBySession[backend];
  });
  const byChat = useMarkDestStore((s) => s.byChat);
  const caretByChat = useMarkDestStore((s) => s.caretByChat);
  const notes = useNotesStore((s) => s.notes);
  const byTarget = useNotesStore((s) => s.byTarget);
  const lastCaret = useNotesStore((s) => s.lastCaret);
  return useMemo(() => {
    void byChat;
    void caretByChat;
    void lastCaret;
    const dest = destinationPaper(markedPaperId, chatId);
    const def = defaultDestinationPaper(markedPaperId, chatId);
    const papers = (refs ?? []).filter((r) => r.enabled);
    // The marked paper is always there (a paper shown but not in the chat).
    const list = papers.some((r) => r.paper_content_id === markedPaperId)
      ? papers
      : [{ paper_content_id: markedPaperId, title: "" }, ...papers];
    const rows = list.map((r) => {
      const noteId = byTarget[`paper:${r.paper_content_id}`];
      const state = noteId === undefined ? undefined : notes[noteId];
      const title = r.title || state?.defaultTitle || state?.note.title || "";
      const place = destinationPlace(r.paper_content_id);
      const blocks = state?.blocks ?? [];
      const at = place.blockId === null ? undefined : blocks.find((b) => b.id === place.blockId);
      const section = at ? sectionOf(blocks, at.id) : "";
      const pos = at
        ? t("markDest.after", { defaultValue: "after “{{text}}”", text: snippet(at.text) || "…" })
        : t("markDest.end", "end of note");
      const where = section && at?.text.trim() !== section ? `› ${section} · ${pos}` : pos;
      return {
        paperId: r.paper_content_id,
        name: t("markDest.noteName", { defaultValue: "{{title}} note", title }),
        where,
      };
    });
    return { rows, dest, def };
  }, [markedPaperId, chatId, refs, byChat, caretByChat, notes, byTarget, lastCaret, t]);
}

export interface MarkDestinationProps {
  /** The paper being marked. */
  paperId: number;
  className?: string;
}

export function MarkDestination({ paperId, className }: MarkDestinationProps) {
  const { t } = useTranslation("notes");
  const { rows, dest, def } = useRows(paperId);
  const chatId = useChatStore((s) => s.activeSessionId);
  const [open, setOpen] = useState(false);
  const [bump, setBump] = useState(0);
  const presence = usePresence(open, 150);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{
    top: number;
    left: number;
    width: number;
    up: boolean;
    originX: number;
  } | null>(null);
  const current = rows.find((r) => r.paperId === dest) ?? rows[0];

  // The notes the menu names: loaded once it opens (looking creates none).
  useEffect(() => {
    if (!open) return;
    const n = useNotesStore.getState();
    for (const r of rows) {
      if (n.byTarget[`paper:${r.paperId}`] === undefined)
        void n.loadTarget("paper", r.paperId).catch(() => undefined);
    }
    // Once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Placed from its button: below it, else above (no room), inside the window.
  useLayoutEffect(() => {
    if (!presence.mounted || !open) return;
    const tr = triggerRef.current?.getBoundingClientRect();
    if (!tr) return;
    const width = Math.min(Math.max(tr.width, MENU_MIN_WIDTH), window.innerWidth - 2 * EDGE);
    const left = Math.max(EDGE, Math.min(tr.left, window.innerWidth - width - EDGE));
    const h = listRef.current?.offsetHeight ?? 0;
    const up = tr.bottom + 4 + h > window.innerHeight - EDGE && tr.top - 4 - h >= EDGE;
    const top = up ? tr.top - 4 - h : tr.bottom + 4;
    const originX = Math.max(0, Math.min(width, tr.left + tr.width / 2 - left));
    setBox({ top, left, width, up, originX });
  }, [presence.mounted, open, rows.length]);

  // Opened: focus the chosen row.
  useEffect(() => {
    if (!open || !box) return;
    const opts = listRef.current?.querySelectorAll<HTMLElement>('[role="option"]');
    const chosen = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    (chosen ?? opts?.[0])?.focus({ preventScroll: true });
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, box === null]);

  // A press outside the menu and its button closes it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as Node | null;
      if (el && (listRef.current?.contains(el) || triggerRef.current?.contains(el))) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };
  const choose = (paper: number) => {
    if (chatId !== null) useMarkDestStore.getState().pick(chatId, paper === paperId ? null : paper);
    setBump((n) => n + 1);
    close(true);
  };
  const onListKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const opts = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [],
    );
    const at = opts.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === "ArrowDown" ? 1 : -1;
      opts[(at + step + opts.length) % opts.length]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      const paper = Number(opts[at]?.dataset.paper);
      if (Number.isInteger(paper)) choose(paper);
    } else if (e.key === "Escape") {
      // The menu's Escape: the popover stays open (it skips a handled one).
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") setOpen(false);
  };

  if (!current) return null;
  const cross = current.paperId !== paperId;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        data-cross={cross ? "true" : undefined}
        aria-label={t("markDest.triggerLabel", {
          defaultValue: "Put in: {{note}}, {{where}}",
          note: current.name,
          where: current.where,
        })}
        title={t("markDest.triggerHint", "Which note this mark goes to (Enter or ↓ to choose)")}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (open) return;
          if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
        className={cn(
          "flex h-[26px] w-full min-w-0 items-center gap-[5px] rounded-md px-1.5 text-left text-xs text-muted-foreground transition-colors duration-150 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none aria-expanded:bg-accent motion-reduce:transition-none",
          className,
        )}
      >
        <CornerDownRight aria-hidden className="size-3.5 shrink-0" />
        <span aria-hidden className="shrink-0">
          {t("markDest.put", "Put in")}
        </span>
        <b
          key={bump}
          aria-hidden
          className={cn(
            "min-w-[3em] shrink truncate font-semibold whitespace-nowrap",
            cross ? "text-blue-600 dark:text-blue-400" : "text-foreground",
            bump > 0 && "animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none",
          )}
        >
          {current.name}
        </b>
        <span aria-hidden className="min-w-0 flex-1 basis-0 truncate whitespace-nowrap">
          {current.where}
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {presence.mounted &&
        createPortal(
          <div
            ref={listRef}
            role="listbox"
            data-mark-dest-list
            aria-label={t("markDest.listLabel", "Which note this goes to")}
            data-state={presence.state}
            data-side={box?.up ? "above" : "below"}
            tabIndex={-1}
            style={{
              top: box?.top ?? -9999,
              left: box?.left ?? -9999,
              width: box?.width ?? MENU_MIN_WIDTH,
              transformOrigin: `${box?.originX ?? 0}px ${box?.up ? "bottom" : "top"}`,
            }}
            className={cn(
              "fixed z-[70] rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-md",
              "duration-150 ease-out data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
              "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
              "motion-reduce:animate-none",
            )}
            // Keep the reader's selection: a press here must not clear it.
            onMouseDown={(e) => e.preventDefault()}
            onKeyDown={onListKey}
          >
            <div className="px-2 pt-1 pb-0.5 text-[11px] text-muted-foreground">
              {t("markDest.listLabel", "Which note this goes to")}
            </div>
            {rows.map((r) => {
              const selected = r.paperId === dest;
              return (
                <button
                  key={r.paperId}
                  type="button"
                  role="option"
                  data-paper={r.paperId}
                  aria-selected={selected}
                  tabIndex={-1}
                  onClick={() => choose(r.paperId)}
                  className={cn(
                    "flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                    selected && "bg-accent",
                  )}
                >
                  {selected ? (
                    <Check aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  ) : (
                    <FileText
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5 text-[13px]">
                      <span className="min-w-0 truncate">{r.name}</span>
                      {r.paperId === def && (
                        <span className="shrink-0 rounded-full border border-border px-1.5 text-[10.5px] font-medium text-muted-foreground">
                          {t("markDest.lastEdited", "Last edited")}
                        </span>
                      )}
                    </span>
                    <small className="truncate text-[11.5px] text-muted-foreground">
                      {r.where}
                    </small>
                  </span>
                </button>
              );
            })}
            <div className="mt-1 border-t border-border px-2 pt-1 pb-0.5 text-[11px] text-muted-foreground">
              {t(
                "markDest.footer",
                "Your pick stays for the next marks until you click in another note",
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
