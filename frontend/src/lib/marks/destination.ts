/** How a mark's destination reads (H5b.1 drag to note): "LoRA note",
 * "› 3. Low-rank intuition · after “ΔW is low rank…”" / "end of note".
 * Shared by the "放到 ▾" menu and the drag ghost. */
import type { TFunction } from "i18next";

import { useChatStore } from "@/store/chat";
import { destinationPlace } from "@/store/markDest";
import { useNotesStore } from "@/store/notes";
import type { NoteBlock } from "@/types/notes";

/** A block's first words: up to 16 characters, cut at a word when there
 * are words, without trailing punctuation. */
export function snippet(text: string): string {
  const flat = text.replace(/\[chunk:\d+\]/g, "").replace(/\s+/g, " ").trim();
  if (flat.length <= 16) return flat;
  let cut = flat.slice(0, 16);
  const space = cut.lastIndexOf(" ");
  if (space > 6) cut = cut.slice(0, space);
  return `${cut.replace(/[\s\p{P}]+$/u, "")}…`;
}

/** The heading the block sits under (a section or a heading above it). */
export function sectionOf(blocks: readonly NoteBlock[], blockId: string | null): string {
  let i = blockId === null ? blocks.length - 1 : blocks.findIndex((b) => b.id === blockId);
  for (; i >= 0; i--) {
    const b = blocks[i]!;
    if ((b.type === "heading" || b.type === "section") && b.text.trim()) return b.text.trim();
  }
  return "";
}

/** A paper's title as the chat or its note knows it. */
export function paperTitle(paperId: number): string {
  for (const refs of Object.values(useChatStore.getState().referencesBySession)) {
    const hit = refs.find((r) => r.paper_content_id === paperId);
    if (hit?.title) return hit.title;
  }
  const n = useNotesStore.getState();
  const id = n.byTarget[`paper:${paperId}`];
  const state = id === undefined ? undefined : n.notes[id];
  return state?.defaultTitle || state?.note.title || "";
}

/** A paper's short name: the part before a colon ("LoRA: Low-Rank
 * Adaptation…" → "LoRA"), else the whole title. */
export function shortTitle(title: string): string {
  const i = title.indexOf(":");
  return i >= 2 && i <= 40 ? title.slice(0, i).trim() : title;
}

/** "LoRA note". */
export function noteName(paperId: number, t: TFunction, title = paperTitle(paperId)): string {
  return t("notes:markDest.noteName", { defaultValue: "{{title}} note", title: shortTitle(title) });
}

/** Where a mark would land in `notePaperId`'s note, as a short phrase;
 * `blockId` overrides the remembered place (a drop line). */
export function placeText(notePaperId: number, t: TFunction, blockId?: string | null): string {
  const n = useNotesStore.getState();
  const noteId = n.byTarget[`paper:${notePaperId}`];
  const blocks = noteId === undefined ? [] : (n.notes[noteId]?.blocks ?? []);
  const id = blockId === undefined ? destinationPlace(notePaperId).blockId : blockId;
  let at = id === null ? undefined : blocks.find((b) => b.id === id);
  // An empty line says nothing: name the words above it.
  if (at && !at.text.trim()) {
    const i = blocks.indexOf(at);
    at = blocks.slice(0, i).reverse().find((b) => b.text.trim()) ?? at;
  }
  const section = at ? sectionOf(blocks, at.id) : "";
  const pos = at
    ? t("notes:markDest.after", { defaultValue: "after “{{text}}”", text: snippet(at.text) || "…" })
    : t("notes:markDest.end", "end of note");
  return section && at?.text.trim() !== section ? `› ${section} · ${pos}` : pos;
}
