/** The list a paragraph's 文 N opens (board item tr-many): the marks on that
 * original paragraph whose translated words are gone, each by its style,
 * "label · style" and the full words the user marked. It sits under the
 * paragraph (beside 文 when there is no room there), follows the reader as
 * it scrolls and closes once 文 leaves the view. A row under the pointer or
 * keyboard focus brings its mark forward; Enter or a click opens its note;
 * ↑↓ Home End move, Esc goes back to 文, Tab closes. It grows from 文 and
 * shrinks back into it. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { colorLabel } from "@/components/notes/blocks/markProps";
import { useNotesStore } from "@/store/notes";
import { listHeader, markedWords, placeList, WIDTH, type ListAnchor, type Placed } from "@/lib/marks/trList";
import { usePresence } from "@/hooks/usePresence";
import { STYLE_NAME } from "@/lib/marks/palette";
import { cn } from "@/lib/utils";
import type { Mark, MarkStyle } from "@/types/notes";

export type { ListAnchor } from "@/lib/marks/trList";

const EXIT_MS = 150;

export interface TrChangedListProps {
  open: boolean;
  marks: readonly Mark[];
  /** Opened from the keyboard: the first row takes focus. */
  keyboard: boolean;
  anchor: () => ListAnchor | null;
  /** Calls back whenever the anchor may have moved; returns the unsubscribe. */
  subscribe: (onMove: () => void) => () => void;
  onOpen: (markId: string) => void;
  onHover: (markId: string | null) => void;
  /** `back`: focus goes back to 文. */
  onClose: (opts: { back: boolean }) => void;
}

/** A small "ab" drawn in the mark's style and colour. */
export function StyleGlyph({ style, color }: { style: MarkStyle | null | undefined; color: string | null }) {
  const c = color ? `var(--hl-${color})` : "var(--muted-foreground)";
  const s: CSSProperties =
    style === "underline"
      ? { borderBottom: `2px solid ${c}` }
      : style === "wavy"
        ? { textDecoration: `underline wavy ${c}`, textDecorationThickness: "1.5px", textUnderlineOffset: "3px" }
        : style === "bar"
          ? { borderLeft: `3px solid ${c}`, paddingLeft: 4 }
          : { background: `color-mix(in srgb, ${c} 32%, transparent)`, borderRadius: 2 };
  return (
    <span aria-hidden data-glyph={style ?? "highlight"} className="inline-block px-[3px] font-serif text-sm leading-5" style={s}>
      ab
    </span>
  );
}

function Row({ mark, onOpen, onHover }: { mark: Mark; onOpen: (id: string) => void; onHover: (id: string) => void }) {
  const { t } = useTranslation();
  // As the colour pill names it: the user's own name, else the default in
  // the UI language.
  const custom = useNotesStore((s) => (mark.color ? s.colorNames[mark.color] : undefined));
  const label = mark.color ? colorLabel(mark.color, custom, t) : "";
  const style: MarkStyle = mark.style ?? "highlight";
  const styleName = t(`notes:marks.style.${style}`, STYLE_NAME[style]);
  return (
    <button
      type="button"
      role="option"
      aria-selected={false}
      tabIndex={-1}
      data-mark={mark.id}
      onMouseEnter={() => onHover(mark.id)}
      onFocus={() => onHover(mark.id)}
      onClick={() => onOpen(mark.id)}
      className="grid w-full grid-cols-[30px_minmax(0,1fr)] items-start gap-2 rounded-md px-[7px] py-1.5 text-left outline-none transition-colors duration-150 hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
    >
      <span className="mt-px justify-self-center">
        <StyleGlyph style={mark.style} color={mark.color} />
      </span>
      <span className="min-w-0">
        <b className="block text-xs font-semibold">{[label, styleName].filter(Boolean).join(" · ")}</b>
        <small className="block text-xs leading-normal break-words text-muted-foreground">{markedWords(mark)}</small>
      </span>
    </button>
  );
}

export function TrChangedList(props: TrChangedListProps) {
  const { mounted, state } = usePresence(props.open, EXIT_MS);
  // The last marks stay shown through the exit.
  const [last, setLast] = useState(props.marks);
  if (props.open && props.marks !== last) setLast(props.marks);
  if (!mounted) return null;
  return <ListBody {...props} marks={props.open ? props.marks : last} state={state} />;
}

function ListBody({
  open,
  marks,
  keyboard,
  anchor,
  subscribe,
  onOpen,
  onHover,
  onClose,
  state,
}: TrChangedListProps & { state: "open" | "closed" }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  const place = useCallback(() => {
    const a = anchor();
    const el = ref.current;
    const next = a ? placeList(a, el?.offsetHeight ?? 0) : null;
    if (!next) {
      if (open) closeRef.current({ back: false });
      return;
    }
    setPlaced((p) => (p && p.left === next.left && p.top === next.top && p.width === next.width ? p : next));
  }, [anchor, open]);
  useLayoutEffect(() => {
    place();
  }, [place, marks]);
  useEffect(() => (open ? subscribe(place) : undefined), [open, subscribe, place]);

  // From the keyboard: the first row.
  useEffect(() => {
    if (open && keyboard) ref.current?.querySelector<HTMLElement>('[role="option"]')?.focus({ preventScroll: true });
  }, [open, keyboard]);

  // A press outside closes it (one on 文 or the paragraph is the reader's).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeRef.current({ back: false });
    };
    // Esc anywhere in the app (focus still on 文, say) goes back to 文.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closeRef.current({ back: true });
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const rows = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = ({ ArrowDown: at + 1, ArrowUp: at < 0 ? rows.length - 1 : at - 1, Home: 0, End: rows.length - 1 } as Record<string, number>)[e.key];
    if (to !== undefined && rows.length) {
      e.preventDefault();
      rows[(to + rows.length) % rows.length]!.focus({ preventScroll: true });
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose({ back: true });
    } else if (e.key === "Tab") {
      e.preventDefault();
      onClose({ back: true });
    }
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={t("notes:trMany.listLabel", "The marks on this paragraph")}
      data-testid="tr-many-list"
      data-state={state}
      onKeyDown={onKeyDown}
      style={{
        left: placed?.left ?? -9999,
        top: placed?.top ?? -9999,
        width: placed?.width ?? WIDTH,
        transformOrigin: placed?.origin,
      }}
      className={cn(
        "fixed z-50 max-h-[340px] overflow-y-auto rounded-lg border border-border bg-popover p-[5px] text-popover-foreground shadow-md",
        "duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
        "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
        "motion-reduce:animate-none",
      )}
    >
      <p className="px-[7px] pt-1 pb-[7px] text-xs leading-[1.45] text-amber-700 dark:text-amber-300">{listHeader(t)}</p>
      <div
        role="listbox"
        aria-label={t("notes:trMany.listLabel", "The marks on this paragraph")}
        onMouseLeave={() => {
          const el = document.activeElement as HTMLElement | null;
          const focused = el && ref.current?.contains(el) && el.matches(":focus-visible") ? (el.dataset.mark ?? null) : null;
          onHover(focused);
        }}
      >
        {marks.map((m) => (
          <Row key={m.id} mark={m} onOpen={onOpen} onHover={onHover} />
        ))}
      </div>
    </div>,
    document.body,
  );
}
