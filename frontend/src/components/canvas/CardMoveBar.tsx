/** The bar a PDF paragraph's translation card shows while a mark whose words
 * are gone is moved onto words of the new translation (board item tr-many):
 * what was marked, a hint, 上一句 / 下一句, 取消 and 標在這裡. It opens and
 * closes with its height. */
import { usePresence } from "@/hooks/usePresence";

export interface MoveLabels {
  was: string;
  hintSuggest: string;
  hintOwn: string;
  prev: string;
  next: string;
  cancel: string;
  here: string;
  group: string;
}

export function CardMoveBar({
  open,
  labels,
  quote,
  own,
  canStep,
  onStep,
  onCancel,
  onCommit,
}: {
  open: boolean;
  labels: MoveLabels;
  quote: string;
  /** The words were selected by the user (not the suggestion). */
  own: boolean;
  canStep: boolean;
  onStep: (d: number) => void;
  onCancel: () => void;
  onCommit: () => void;
}) {
  const { mounted } = usePresence(open, 200);
  const button =
    "inline-flex items-center rounded-md border border-border bg-background px-2 py-0.5 text-xs text-foreground transition-colors duration-150 hover:bg-accent disabled:opacity-45 motion-reduce:transition-none";
  return (
    <div
      data-state={open ? "open" : "closed"}
      inert={!open}
      className="grid shrink-0 grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
    >
      <div className="min-h-0 overflow-hidden">
        {mounted && (
          <div
            role="group"
            aria-label={labels.group}
            data-testid="card-move-bar"
            className="mb-2 flex flex-col gap-1.5 rounded-lg border border-border bg-card px-2.5 py-2 text-[12.5px] leading-normal text-muted-foreground"
          >
            <div>
              {labels.was} <b className="font-semibold text-foreground">{quote}</b>
            </div>
            <div>{own ? labels.hintOwn : labels.hintSuggest}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" className={button} disabled={!canStep} onClick={() => onStep(-1)}>
                {labels.prev}
              </button>
              <button type="button" className={button} disabled={!canStep} onClick={() => onStep(1)}>
                {labels.next}
              </button>
              <span className="flex-1" />
              <button type="button" className={button} onClick={onCancel}>
                {labels.cancel}
              </button>
              <button
                type="button"
                data-move-commit=""
                className="inline-flex items-center rounded-md bg-primary px-2 py-0.5 text-xs text-primary-foreground transition-colors duration-150 hover:bg-primary/90 motion-reduce:transition-none"
                onClick={onCommit}
              >
                {labels.here}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
