import type { KeyboardEvent } from "react";

/** ← / → (and Home / End) move between a row's actions. */
export function moveInRow(e: KeyboardEvent<HTMLDivElement>): void {
  if (e.target instanceof HTMLInputElement) return;
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const to =
    e.key === "ArrowRight" ? (at + 1) % buttons.length
    : e.key === "ArrowLeft" ? (at - 1 + buttons.length) % buttons.length
    : e.key === "Home" ? 0
    : e.key === "End" ? buttons.length - 1
    : null;
  if (to === null || !buttons.length) return;
  e.preventDefault();
  buttons[to]!.focus();
}
