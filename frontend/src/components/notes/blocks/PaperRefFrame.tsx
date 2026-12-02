/** What every reference from the paper shares: a bar in the mark colour,
 * paper serif in muted text, the "From the paper" tag, the translation tag
 * with Show original, the anchor-lost states and the source chip (it opens
 * the reader at the mark). Its look keeps it apart from
 * the user's own words. In the note card only the clicked reference is
 * tinted and every other one is a Show ↗ jumper; in the notes pane the
 * reference of the mark under the pointer on the paper is tinted.
 *
 * A mark made on a translation whose words are gone (board item tr-many)
 * says so in one yellow box with 重新標到新譯文; that, or its source link,
 * puts it on words of the new translation in the reader, the block lit up
 * meanwhile. Once it is there, the box folds away, the block flashes, its
 * source link takes the focus, and a grey line under what was marked says
 * which words of the new translation it is on. */
import { forwardRef, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FileText, Languages, Quote, Unlink } from "lucide-react";

import { MarkStylePill } from "@/components/canvas/MarkStylePill";
import { TrChangedNotice, TrNowLine } from "@/components/canvas/TrMoveNotice";
import { TranslationKept } from "@/components/notes/TranslationChanged";
import { useMarkById, useMarkGone, useMarkLook, useWordsState } from "@/hooks/useMarkLook";
import { cn } from "@/lib/utils";
import { truncatedTitle } from "@/lib/truncatedTitle";
import { getMark } from "@/lib/api";
import { useCanvasStore } from "@/store/canvas";
import { movedWords } from "@/lib/marks/translationMarks";
import { markedQuote } from "@/lib/marks/retarget";
import type { Mark, MarkKind, MarkStyle } from "@/types/notes";
import { openMarkInReader, useMarkNavStore } from "@/store/markNav";
import { useTrManyStore } from "@/store/trMany";

import {
  markPieces,
  markSource,
  langShort,
  useColorName,
  useNoteEditorContext,
  useRefPaper,
  whereLabel,
  type MarkProps,
} from "./markProps";

interface FrameProps {
  blockId: string;
  props: MarkProps;
  icon: ReactNode;
  /** The tag's first words, e.g. "From the paper"; the mark's colour pill
   * and the section / page follow. */
  label: string;
  /** Extra items at the end of the tag line. */
  tagExtra?: ReactNode;
  children: ReactNode;
}

export function PaperRefFrame({ blockId, props, icon, label, tagExtra, children }: FrameProps) {
  const { t } = useTranslation();
  // Drawn as its mark is now, not as this editor's copy says.
  const look = useMarkLook(props.markId, props);
  const colorName = useColorName(look.color ?? "");
  const src = markSource(props);
  const pieces = markPieces(props);
  const { card, turnIntoCite, noteId } = useNoteEditorContext();
  const { paperId, paperTitle } = useRefPaper(props);
  // A block whose mark is gone has no look to change.
  const gone = useMarkGone(paperId, props.markId);
  const restylable = props.markId !== "" && !gone;
  const where = whereLabel(src, t, paperTitle);
  const tag = [label, colorName, where].filter(Boolean).join(" · ");
  const bar = look.color ? `var(--hl-${look.color})` : "var(--muted-foreground)";
  const hovered = useMarkNavStore((s) => !card && !!props.markId && s.hovered === props.markId);
  // The card's clicked reference, or (the pane) the mark under the pointer.
  const target = card ? !!props.markId && card.markId === props.markId : hovered;
  // Crowded in the note card: the tag line on two lines.
  const headRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const head = headRef.current;
    if (!card || !head) return;
    const fit = () => {
      delete head.dataset.two;
      const what = head.querySelector("[data-head-what]")?.getBoundingClientRect().top ?? 0;
      const rest = [...head.querySelectorAll("[data-head-where], [data-head-act]")];
      if (rest.some((el) => el.getBoundingClientRect().top > what + 4)) head.dataset.two = "";
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(head);
    return () => ro.disconnect();
  }, [card]);
  // The note card says it itself for the mark it is for.
  const words = useWordsState(props.markId, props.translationChanged);
  const notice = card && target ? "there" : words;
  // Being put on words of the new translation (lit), or just put (a flash).
  const moving = useTrManyStore((s) => !!props.markId && s.move?.markId === props.markId);
  const done = useTrManyStore((s) => (props.markId && s.done?.markId === props.markId ? s.done.n : null));
  const mark = useMarkById(props.markId);
  // Put on other words than it marked: those words (the same ones: no line).
  const moved = props.lang && words === "there" && mark ? movedWords(mark) : null;
  const nowWords = moved !== null && mark && same(moved, markedQuote(mark)) ? null : moved;
  const nowKind = mark?.pieces.some((p) => p.tr_now?.via === "lost") ? "paper" : "tr";
  // Its mark is not on the paper any more (deleted): this block keeps its words.
  const deleted = gone && paperId !== null && props.markId !== "";
  // The mark as stored (its paragraph key moves with the paper; this
  // block's copy does not), else this block's copy; on this live block.
  const stored = useStoredMark(props.markId, deleted);
  const lostMark = useMemo(
    () =>
      deleted && paperId !== null
        ? stored
          ? { ...stored, block_id: blockId, note_id: noteId }
          : markFromBlock(props, blockId, paperId, noteId)
        : null,
    [deleted, stored, props, blockId, paperId, noteId],
  );
  // The original reference lost, however it was: one state, one way back.
  const lost = paperId !== null && (deleted || props.anchorLost || (!!props.lang && notice === "gone"));
  const lostAs = props.lang && (words === "gone" || stored?.status === "translation_changed") ? "tr" : "paper";
  /** 重新標回論文 / 重新標到新譯文 (or the source link): in the reader, where
   * its words are, to be put back. */
  const startMove = (from: HTMLElement) => {
    if (paperId === null || !props.markId) return;
    void openMarkInReader(props.markId, { paperId, move: from, ...(lostMark ? { lost: lostMark } : {}) });
  };
  const several = pieces.length > 1;
  // Before the number of pieces, in what comes before it (it never starts
  // a line). The margins are the row's gap, on this side of the dot.
  const piecesDot = several && <span className="-mr-1 ml-1 whitespace-pre">{"\u2060· "}</span>;

  return (
    <div
      data-testid={`paper-ref-${blockId}`}
      data-color={look.color || undefined}
      data-style={look.style || undefined}
      data-target={target ? "true" : undefined}
      contentEditable={false}
      data-moving={moving ? "true" : undefined}
      data-done={done !== null ? "true" : undefined}
      className={cn(
        "group/ref w-full rounded-r-md border-l-[3px] border-(--mc) py-0.5 pr-2 pl-2.5 transition-[background-color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
        target && "bg-[color-mix(in_srgb,var(--mc)_16%,transparent)]",
        moving && "bg-[color-mix(in_srgb,var(--ring)_8%,transparent)]",
        (moving || done !== null) && "shadow-[0_0_0_2px_color-mix(in_srgb,var(--ring)_45%,transparent)]",
      )}
      style={{ ["--mc" as string]: bar }}
    >
      <div
        ref={headRef}
        data-ref-head=""
        className={cn(
          "flex flex-wrap items-center gap-1 font-sans text-[10.5px] leading-4 text-muted-foreground",
          // The note card: "From the paper · pill" and where it is; crowded,
          // on two lines with the hover action on the first, in its own room.
          card && "data-[two]:[&>[data-head-act]]:order-2 data-[two]:[&>[data-head-where]]:order-3 data-[two]:[&>[data-head-where]]:basis-full",
        )}
      >
        <span data-head-what="" className={card ? "order-1 inline-flex min-w-0 flex-wrap items-center gap-1" : "contents"}>
          {icon}
          {restylable ? (
            <>
              <span className="shrink-0">{`${label} · `}</span>
              {/* The dot stays with the pill: where the section wraps to a line
                  of its own, that line starts with its name. The margin takes
                  back the row's gap (the dot's own space is the gap). */}
              <span className="inline-flex shrink-0 items-center gap-1">
                <MarkStylePill markId={props.markId} look={look} at={card ? "card-note" : "pane"} blockId={blockId} />
                {!card && (where || several) && (
                  <>
                    {" "}
                    <span className="-mr-1 whitespace-pre">{"· "}</span>
                  </>
                )}
              </span>
            </>
          ) : (
            <span>
              {card ? [label, colorName].filter(Boolean).join(" · ") : tag}
              {!card && piecesDot}
            </span>
          )}
        </span>
        <span data-head-where="" className={card ? "order-2 inline-flex min-w-0 flex-wrap items-center gap-1" : "contents"}>
          {card && (where || several) && <span className="whitespace-pre">{"· "}</span>}
          {where && (restylable || card) && (
            <span className="min-w-0">
              {where}
              {piecesDot}
            </span>
          )}
          {several && <span>{t("notes:ref.pieces", "{{count}} pieces", { count: pieces.length })}</span>}
          {props.lang && (
            <span
              className="ml-1 inline-flex items-center gap-0.5 rounded border border-border px-1"
              title={t("notes:ref.translatedTitle", "Marked on the {{lang}} translation", {
                lang: langShort(props.lang),
              })}
            >
              <b className="font-semibold">文</b>{" "}
              {t("notes:ref.translated", "Translated · {{lang}}", { lang: langShort(props.lang) })}
            </span>
          )}
          {tagExtra}
        </span>
        {card ? (
          // The note card: the hover action keeps its own room at the end of
          // the first line and never covers words (board item card-align).
          turnIntoCite &&
          props.kind === "text" &&
          props.markId && (
            <span
              data-head-act=""
              className="order-3 ml-auto flex rounded opacity-0 transition-opacity duration-150 group-hover/ref:opacity-100 has-[:focus-visible]:opacity-100 motion-reduce:transition-none"
            >
              <CiteButton onClick={() => turnIntoCite(blockId, props.markId)} />
            </span>
          )
        ) : (
          /* [user, 2026-11-21] Hover: the other form of the same mark. Unseen
             until then, so it takes no room: it hangs from the zero-width
             spacer at the row's end (the margin takes back its gap, so the
             spacer never wraps). With no room there it covers what is under
             it and moves nothing, on the block's own background. */
          <span className="relative -mr-1 ml-auto h-4">
            {turnIntoCite && props.kind === "text" && props.markId && (
              <span
                className="absolute top-0 right-1 flex rounded opacity-0 transition-[opacity,background-color] duration-150 group-hover/ref:opacity-100 has-[:focus-visible]:opacity-100 motion-reduce:transition-none"
                style={{
                  backgroundColor: target
                    ? "color-mix(in srgb, var(--mc) 16%, var(--note-table-surface, var(--background)))"
                    : "var(--note-table-surface, var(--background))",
                }}
              >
                <CiteButton onClick={() => turnIntoCite(blockId, props.markId)} />
              </span>
            )}
          </span>
        )}
      </div>
      {/* Lost however it was (deleted, its translation changed, its anchor
          gone): one box and the way back; the note card says it itself for
          the mark it is for. */}
      <TrChangedNotice
        open={lost}
        kind={lostAs}
        testId={`translation-changed-${blockId}`}
        className="mt-1"
        onMove={startMove}
      />
      {!lost && props.lang && (
        <>
          <TranslationKept
            open={notice === "kept"}
            testId={`translation-kept-${blockId}`}
            className="mt-1"
            lang={props.lang}
          />
        </>
      )}
      {!lost && props.piecesLost > 0 && (
        <div className="mt-1 inline-flex items-center gap-1 rounded-md border border-dashed border-amber-500/60 bg-amber-500/10 px-2 py-0.5 font-sans text-[11px] text-amber-700 dark:text-amber-300">
          <Unlink className="size-3 shrink-0" aria-hidden />
          {t("notes:ref.piecesLost", "{{lost}} of {{total}} pieces lost", {
            lost: props.piecesLost,
            total: pieces.length,
          })}
        </div>
      )}
      {children}
      {props.lang && <TrNowLine words={nowWords} kind={nowKind} testId={`translation-now-${blockId}`} />}
      <RefFooter
        blockId={blockId}
        props={props}
        where={where}
        gone={lost}
        onMove={startMove}
        focusNow={!card ? done : null}
      />
    </div>
  );
}

function RefFooter({
  blockId,
  props,
  where,
  gone,
  onMove,
  focusNow,
}: {
  blockId: string;
  props: MarkProps;
  where: string;
  /** Its reference is lost: the source link looks for its words in the
   * paper, to put it back. */
  gone: boolean;
  onMove: (from: HTMLElement) => void;
  /** Changes when the mark was just put on new words: the source link
   * takes the focus. */
  focusNow: number | null;
}) {
  const { t } = useTranslation();
  const { card } = useNoteEditorContext();
  // A mark filed here from another paper names that paper.
  const { paperId: paperContentId, paperTitle } = useRefPaper(props);
  const [open, setOpen] = useState(false);
  const origId = useId();
  const label = [paperTitle, where].filter(Boolean).join(" · ") || t("notes:ref.thePaper", "The paper");
  // The reader at the mark (scrolled to it, flashed) (the tabs go back);
  // a reference whose mark is gone opens the paper.
  const sourceRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusNow !== null) sourceRef.current?.focus({ preventScroll: true });
  }, [focusNow]);
  const openSource = (pid: number, from: HTMLElement) => {
    if (gone && props.markId) {
      onMove(from);
      return;
    }
    // The note card is beside the paper: there, the card's own jump.
    if (card && props.markId) {
      card.onJump(props.markId);
      return;
    }
    const opened = props.markId
      ? openMarkInReader(props.markId, { paperId: pid })
      : Promise.resolve(false);
    void opened.then((ok) => {
      if (!ok) useCanvasStore.getState().openPaper(pid);
    });
  };

  return (
    <>
      <div className="mt-0.5 flex flex-wrap items-center gap-1">
        {/* The same source chip in the note card and the pane (the card's
            jump keeps the card open: board item card-align). */}
        {paperContentId !== null && (
          <SourceChip ref={sourceRef} label={label} onOpen={(from) => openSource(paperContentId, from)} />
        )}
        {props.lang && props.orig && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={origId}
            className="px-1 font-sans text-[11px] text-muted-foreground underline hover:text-foreground"
            onClick={() => setOpen((o) => !o)}
          >
            <Languages className="mr-0.5 inline size-3" aria-hidden />
            {open
              ? t("notes:ref.hideOriginal", "Hide original")
              : t("notes:ref.showOriginal", "Show original")}
          </button>
        )}
      </div>
      {props.lang && props.orig && (
        <div
          id={origId}
          data-testid={`orig-${blockId}`}
          data-state={open ? "open" : "closed"}
          className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
        >
          <div className="min-h-0 overflow-hidden">
            <div className="pt-1 font-paper text-[12.5px] text-muted-foreground">{props.orig}</div>
          </div>
        </div>
      )}
    </>
  );
}

const storedMarks = new Map<string, Promise<Mark | null>>();

/** A deleted mark as the server keeps it (null: unknown, or not asked:
 * `on` false, which also forgets it, so the next loss asks again). */
function useStoredMark(markId: string, on: boolean): Mark | null {
  const [got, setGot] = useState<Mark | null>(null);
  useEffect(() => {
    if (!on || !markId) {
      storedMarks.delete(markId);
      return;
    }
    let live = true;
    let ask = storedMarks.get(markId);
    if (!ask) {
      ask = getMark(markId).catch(() => null);
      storedMarks.set(markId, ask);
    }
    void ask.then((m) => {
      if (live) setGot(m && m.id === markId ? m : null);
    });
    return () => {
      live = false;
    };
  }, [markId, on]);
  return on ? got : null;
}

/** Two runs of words that read the same, spacing aside. */
const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

/** A deleted mark as its quote block keeps it: what the reader looks for
 * in the paper, and what comes back as the same mark. */
function markFromBlock(props: MarkProps, blockId: string, paperId: number, noteId: number): Mark {
  const src = markSource(props);
  const ref = props.sourceRef || null;
  return {
    id: props.markId,
    paper_content_id: paperId,
    block_id: blockId,
    kind: (props.kind || "text") as MarkKind,
    style: (props.style || null) as MarkStyle | null,
    color: props.color || null,
    view: ref && !ref.startsWith("h:") ? "pdf" : "html",
    pieces: markPieces(props),
    lang: props.lang || null,
    source_ref: ref,
    section_key: src.section ?? null,
    status: props.translationChanged ? "translation_changed" : "ok",
    created_at: "",
    deleted_at: "lost",
    note_id: noteId,
  };
}

/** The source chip: "📄 paper · § section", 11 px, full radius, its label
 * cut short with the whole of it on hover. The pane's and the note card's
 * references, and the card's "the mark is off screen" line, use this one. */
export const SourceChip = forwardRef<
  HTMLButtonElement,
  { label: string; onOpen: (from: HTMLElement) => void; tabIndex?: number; className?: string }
>(function SourceChip({ label, onOpen, tabIndex, className }, ref) {
  const { t } = useTranslation();
  const openLabel = t("notes:ref.openInPaper", "Open in the paper");
  return (
    <button
      ref={ref}
      data-ref-action="source"
      type="button"
      tabIndex={tabIndex}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background px-2 font-sans text-[11px] text-muted-foreground transition-colors hover:text-foreground",
        className,
      )}
      aria-label={t("notes:ref.openInPaperNamed", "Open in the paper: {{where}}", { where: label })}
      title={openLabel}
      {...truncatedTitle(label, openLabel)}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      <FileText className="size-3 shrink-0" aria-hidden />
      <span data-truncate className="min-w-0 truncate">
        {label}
      </span>
    </button>
  );
});

/** Turn into inline citation (the other form of the same mark). */
function CiteButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="inline-flex items-center gap-0.5 rounded px-1 whitespace-nowrap text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground motion-reduce:transition-none"
      title={t("notes:ref.toCiteHint", "Cite it at the end of the line above instead")}
      aria-label={t("notes:ref.toCite", "Turn into inline citation")}
      onClick={onClick}
    >
      <Quote className="size-3" aria-hidden />
      {t("notes:ref.toCiteShort", "Inline citation")}
    </button>
  );
}
