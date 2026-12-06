/** What the long-quote fold (QuoteFold.tsx) shares with the find bar.
 *
 * Per place: folded above `max` lines; then the `head` and `tail` lines
 * shown. The note card's references are narrow (364 px against the pane's
 * 606: about 1.7 times the lines), so it folds sooner and keeps less; both
 * hide at least 3 lines. */
export interface QuoteFoldLines {
  max: number;
  head: number;
  tail: number;
}
export type QuoteFoldPlace = "pane" | "card";
export const QUOTE_FOLD: Record<QuoteFoldPlace, QuoteFoldLines> = {
  pane: { max: 8, head: 3, tail: 2 },
  card: { max: 5, head: 2, tail: 1 },
};

export const QUOTE_REVEAL_EVENT = "paperhub:quote-reveal";

export interface QuoteRevealDetail {
  query: string;
  nth: number;
}

/** Find put its current match on the reference block `block` (the `nth`
 * occurrence of `query` in its quote): a folded quote expands when that hit
 * is not plainly shown in its head or tail. */
export function revealQuoteHit(block: Element, query: string, nth: number): void {
  const fold = block.matches("[data-quote-fold]") ? block : block.querySelector("[data-quote-fold]");
  fold?.dispatchEvent(new CustomEvent<QuoteRevealDetail>(QUOTE_REVEAL_EVENT, { detail: { query, nth } }));
}
