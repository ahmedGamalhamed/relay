// The column that a new ticket starts in, from what the person is doing on the page.
import { cardAt } from "./useCardFocus";

/** The one of the card or the new title that has focus, or the one that a phone shows. Null when there is none, as on another page. */
export function columnInUse(): string | null {
  const active = document.activeElement;
  const isIn = cardAt(active) !== null || active?.closest("[data-adding]");
  return (isIn && columnAround(active!)) || document.querySelector<HTMLElement>("[data-tabs] [aria-selected=true]")?.dataset.tab || null;
}

/** The column that something on the board belongs to. */
export function columnAround(element: Element | null | undefined): string | null {
  const { drop, column } = element?.closest<HTMLElement>("[data-drop], [data-column]")?.dataset ?? {};
  return drop ?? column ?? null;
}
