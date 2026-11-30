/** What the long-quote fold (QuoteFold.tsx) shares with the find bar.
 *
 * Folded above this many lines; then the head and tail lines shown. */
export const QUOTE_FOLD_MAX = 8;
export const QUOTE_FOLD_HEAD = 3;
export const QUOTE_FOLD_TAIL = 2;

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
