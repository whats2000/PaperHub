/** The drag's ghost and drop line (H5b.1 drag to note): the ghost follows
 * the pointer with the passage (or the figure) and a hint naming where it
 * would land; over a note, a line shows the gap it drops into (Notion).
 * A drop sinks the ghost into its place; a cancel flies it back to its
 * source. */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { noteName, placeText } from "@/lib/marks/destination";
import { cn } from "@/lib/utils";
import { destinationPaper } from "@/store/markDest";

import { FLY_MS, SINK_MS, useMarkDragStore, type DragView } from "./controller";
import "./markDrag.css";

/** The ghost's largest box (its `max-w`; a hint of up to four lines, or a
 * figure's image above it), to keep it inside the window. */
const GHOST_MAX_W = 230;
const GHOST_MAX_H_TEXT = 110;
const GHOST_MAX_H_FIGURE = 260;

function useHint(d: DragView): string {
  const { t } = useTranslation("notes");
  const target = d.target;
  if (target?.type === "note") {
    return t("markDrag.toNote", {
      defaultValue: "To {{note}} · {{where}}",
      note: noteName(target.notePaperId, t),
      where: target.atStart
        ? t("markDrag.atTop", "at the top")
        : placeText(target.notePaperId, t, target.after),
    });
  }
  if (target?.type === "paperTab") {
    const to = t("markDrag.toNote", {
      defaultValue: "To {{note}} · {{where}}",
      note: noteName(target.paperId, t),
      where: placeText(target.paperId, t),
    });
    return target.current ? to : `${to} · ${t("markDrag.holdToOpen", "hold to open")}`;
  }
  if (target?.type === "notesTab") {
    const dest = destinationPaper(d.paperId);
    return d.overReader
      ? t("markDrag.holdNotes", {
          defaultValue: "Hold to open Notes · let go: {{note}}",
          note: noteName(dest, t),
        })
      : t("markDrag.anywhere", "Drop it in a note · Esc to cancel");
  }
  if (target?.type === "chatNote") return t("markDrag.chatNote", "Marks go to a paper's note: hold on a paper tab");
  return d.overReader
    ? t("markDrag.toNotesTab", "Hold on Notes to open it · Esc to cancel")
    : t("markDrag.anywhere", "Drop it in a note · Esc to cancel");
}

function Ghost({ d }: { d: DragView }) {
  const hint = useHint(d);
  const leaving = d.phase !== "drag";
  // The exit starts from where the ghost was, a frame later.
  const [go, setGo] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const id = requestAnimationFrame(() => setGo(true));
    return () => cancelAnimationFrame(id);
  }, [leaving]);
  // Gone once the exit has played from where it started.
  useEffect(() => {
    if (!go) return;
    const phase = d.phase;
    const id = setTimeout(() => {
      if (useMarkDragStore.getState().drag?.phase === phase) useMarkDragStore.setState({ drag: null });
    }, phase === "sink" ? SINK_MS : FLY_MS);
    return () => clearTimeout(id);
  }, [go, d.phase]);
  // Below right of the pointer; where that would leave the window (the
  // notes tabs at its right edge, the end of a note), on its other side.
  const left = d.x + 14 + GHOST_MAX_W > window.innerWidth - 8 ? `calc(${d.x - 14}px - 100%)` : `${d.x + 14}px`;
  const tall = d.kind === "figure" && d.image ? GHOST_MAX_H_FIGURE : GHOST_MAX_H_TEXT;
  const top = d.y + 14 + tall > window.innerHeight - 8 ? `calc(${d.y - 14}px - 100%)` : `${d.y + 14}px`;
  const transform =
    leaving && go && d.to
      ? `translate(${d.to.x - 40}px, ${d.to.y - 16}px) scale(${d.phase === "sink" ? 0.4 : 0.55})`
      : `translate(${left}, ${top})`;
  const dot = <span aria-hidden className="block size-2.5 shrink-0 rounded-full" style={{ background: `var(--hl-${d.color})` }} />;
  return (
    <div
      data-mark-drag-ghost
      data-phase={d.phase}
      aria-hidden
      style={{
        transform,
        opacity: leaving && go ? 0 : 0.96,
        transition: leaving
          ? `transform ${d.phase === "sink" ? SINK_MS : FLY_MS - 20}ms ease-in, opacity ${d.phase === "sink" ? SINK_MS : FLY_MS - 20}ms ease-in`
          : undefined,
      }}
      className={cn(
        "pointer-events-none fixed top-0 left-0 z-[200] max-w-[230px] origin-top-left rounded-lg border border-border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-lg",
        "motion-reduce:transition-none",
      )}
    >
      {d.kind === "figure" && d.image && (
        <img src={d.image} alt="" className="mb-1 block w-32 rounded-sm bg-white" draggable={false} />
      )}
      <div className="flex min-w-0 items-center gap-1.5">
        {dot}
        <span className="min-w-0 truncate font-[family-name:var(--font-paper)] text-[13px]">
          {d.kind === "figure" ? d.quote : `“${d.quote.slice(0, 40)}${d.quote.length > 40 ? "…" : ""}”`}
        </span>
      </div>
      <div data-mark-drag-hint className="mt-0.5 text-[11px] text-muted-foreground">
        {hint}
      </div>
    </div>
  );
}

/** The drop line over a note: fades in, then glides from gap to gap. */
function Line({ d }: { d: DragView }) {
  const on = d.phase === "drag" && d.target?.type === "note";
  const [line, setLine] = useState<{ y: number; left: number; width: number } | null>(null);
  const target = d.target?.type === "note" ? d.target.line : null;
  if (target && (target.y !== line?.y || target.left !== line.left || target.width !== line.width)) setLine(target);
  if (!line) return null;
  return (
    <div
      data-mark-drop-line
      data-state={on ? "on" : "off"}
      aria-hidden
      style={{ transform: `translateY(${line.y - 1}px)`, left: line.left, width: line.width }}
      className={cn(
        "pointer-events-none fixed top-0 z-[190] h-[3px] rounded-full bg-blue-500 transition-[opacity,transform] duration-100 ease-out motion-reduce:transition-none",
        on ? "opacity-100" : "opacity-0",
      )}
    />
  );
}

export function MarkDragLayer() {
  const drag = useMarkDragStore((s) => s.drag);
  if (!drag) return null;
  return createPortal(
    <>
      <Line d={drag} />
      <Ghost key={drag.phase === "drag" ? "drag" : "leave"} d={drag} />
    </>,
    document.body,
  );
}
