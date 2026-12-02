/** What every reference from the paper shares: a bar in the mark colour,
 * paper serif in muted text, the "From the paper" tag, the translation tag
 * with Show original, the anchor-lost states and the source chip (it opens
 * the reader at the mark). Its look keeps it apart from
 * the user's own words. In the note card only the clicked reference is
 * tinted and every other one is a Show ↗ jumper; in the notes pane the
 * reference of the mark under the pointer on the paper is tinted. */
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, FileText, Languages, Quote, Unlink } from "lucide-react";

import { MarkStylePill } from "@/components/canvas/MarkStylePill";
import { TrMoveNotice } from "@/components/canvas/TrMoveNotice";
import { TranslationChanged, TranslationKept } from "@/components/notes/TranslationChanged";
import { useMarkGone, useMarkLook, useWordsState } from "@/hooks/useMarkLook";
import { cn } from "@/lib/utils";
import { truncatedTitle } from "@/lib/truncatedTitle";
import { useCanvasStore } from "@/store/canvas";
import { openMarkInReader, useMarkNavStore } from "@/store/markNav";
import { useMarksStore } from "@/store/marks";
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
  const { card, turnIntoCite } = useNoteEditorContext();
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
  const jumper = card && props.markId && !target ? card : null;
  // The note card says it itself for the mark it is for.
  const words = useWordsState(props.markId, props.translationChanged);
  const notice = card && target ? "there" : words;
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
      className={cn(
        "group/ref w-full rounded-r-md border-l-[3px] border-(--mc) py-0.5 pr-2 pl-2.5 transition-colors duration-200 ease-out motion-reduce:transition-none",
        target && "bg-[color-mix(in_srgb,var(--mc)_16%,transparent)]",
      )}
      style={{ ["--mc" as string]: bar }}
    >
      <div className="flex flex-wrap items-center gap-1 font-sans text-[10.5px] leading-4 text-muted-foreground">
        {icon}
        {restylable ? (
          <>
            <span className="shrink-0">{`${label} · `}</span>
            {/* The dot stays with the pill: where the section wraps to a line
                of its own, that line starts with its name. The margin takes
                back the row's gap (the dot's own space is the gap). */}
            <span className="inline-flex shrink-0 items-center gap-1">
              <MarkStylePill markId={props.markId} look={look} at={card ? "card-note" : "pane"} blockId={blockId} />
              {(where || several) && (
                <>
                  {" "}
                  <span className="-mr-1 whitespace-pre">{"· "}</span>
                </>
              )}
            </span>
            {where && (
              <span className="min-w-0">
                {where}
                {piecesDot}
              </span>
            )}
          </>
        ) : (
          <span>
            {tag}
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
        {/* [user, 2026-11-21] Hover: the other form of the same mark. Unseen
            until then, so it takes no room: it hangs from the zero-width
            spacer at the row's end (the margin takes back its gap, so the
            spacer never wraps). With no room there it covers what is under
            it and moves nothing, on the block's own background. */}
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
              <button
                type="button"
                className="inline-flex items-center gap-0.5 rounded px-1 whitespace-nowrap text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground motion-reduce:transition-none"
                title={t("notes:ref.toCiteHint", "Cite it at the end of the line above instead")}
                aria-label={t("notes:ref.toCite", "Turn into inline citation")}
                onClick={() => turnIntoCite(blockId, props.markId)}
              >
                <Quote className="size-3" aria-hidden />
                {t("notes:ref.toCiteShort", "Inline citation")}
              </button>
            </span>
          )}
        </span>
        {jumper && (
          <button
            type="button"
            className="inline-flex items-center gap-0.5 rounded px-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title={t("notes:noteCard.showHint", "Show this passage in the paper")}
            aria-label={t("notes:noteCard.showNamed", "Show this passage in the paper: {{where}}", { where: tag })}
            onClick={() => jumper.onJump(props.markId)}
          >
            {t("notes:noteCard.show", "Show")}
            <ArrowUpRight className="size-3" aria-hidden />
          </button>
        )}
      </div>
      {props.anchorLost && (
        <div className="mt-1 flex items-center gap-1 rounded-md border border-dashed border-amber-500/60 bg-amber-500/10 px-2 py-1 font-sans text-xs text-amber-700 dark:text-amber-300">
          <Unlink className="size-3 shrink-0" aria-hidden />
          {t(
            "notes:ref.anchorLost",
            "Anchor lost: not found after the paper was re-ingested. Your quote is kept.",
          )}
        </div>
      )}
      {!props.anchorLost && props.lang && (
        <>
          <TranslationChanged open={notice === "original"} testId={`translation-changed-${blockId}`} className="mt-1">
            {t(
              "notes:ref.translationChanged",
              "The translation has changed, so the original is marked in the paper. Below is the translation you marked.",
            )}
          </TranslationChanged>
          <TranslationKept
            open={notice === "kept"}
            testId={`translation-kept-${blockId}`}
            className="mt-1"
            lang={props.lang}
          />
          {/* The note card has its own; the pane's starts the move in the
              reader, opened at the mark. */}
          {!card && paperId !== null && (
            <PaneMove markId={props.markId} paperId={paperId} words={words} />
          )}
        </>
      )}
      {!props.anchorLost && props.piecesLost > 0 && (
        <div className="mt-1 inline-flex items-center gap-1 rounded-md border border-dashed border-amber-500/60 bg-amber-500/10 px-2 py-0.5 font-sans text-[11px] text-amber-700 dark:text-amber-300">
          <Unlink className="size-3 shrink-0" aria-hidden />
          {t("notes:ref.piecesLost", "{{lost}} of {{total}} pieces lost", {
            lost: props.piecesLost,
            total: pieces.length,
          })}
        </div>
      )}
      {children}
      <RefFooter blockId={blockId} props={props} where={where} />
    </div>
  );
}

function RefFooter({ blockId, props, where }: { blockId: string; props: MarkProps; where: string }) {
  const { t } = useTranslation();
  const { card } = useNoteEditorContext();
  // A mark filed here from another paper names that paper.
  const { paperId: paperContentId, paperTitle } = useRefPaper(props);
  const [open, setOpen] = useState(false);
  const origId = useId();
  const label = [paperTitle, where].filter(Boolean).join(" · ") || t("notes:ref.thePaper", "The paper");
  const openLabel = t("notes:ref.openInPaper", "Open in the paper");
  // The reader at the mark (scrolled to it, flashed) (the tabs go back);
  // a reference whose mark is gone opens the paper.
  const openSource = (pid: number) => {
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
        {/* The card is beside the paper already: its references jump instead. */}
        {paperContentId !== null && !card && (
          <button
            type="button"
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background px-2 font-sans text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            aria-label={t("notes:ref.openInPaperNamed", "Open in the paper: {{where}}", { where: label })}
            title={openLabel}
            {...truncatedTitle(label, openLabel)}
            onClick={() => openSource(paperContentId)}
          >
            <FileText className="size-3 shrink-0" aria-hidden />
            <span data-truncate className="min-w-0 truncate">
              {label}
            </span>
          </button>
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

/** A reference in the notes pane: moving its mark onto words of the new
 * translation (board item tr-many) starts in the reader, at the mark. */
function PaneMove({ markId, paperId, words }: { markId: string; paperId: number; words: ReturnType<typeof useWordsState> }) {
  const mark = useMarksStore((s) => s.marksByPaper[paperId]?.find((m) => m.id === markId));
  return (
    <TrMoveNotice
      mark={mark}
      words={words}
      quote={false}
      className="mt-1.5"
      onMove={(id) => {
        void openMarkInReader(id, { paperId }).then((ok) => {
          if (ok) useTrManyStore.getState().requestMove(paperId, id, null);
        });
      }}
    />
  );
}
