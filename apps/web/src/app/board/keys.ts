// What a key does on the board, and where focus goes. Pressing is checked against the letter that was typed, or for a
// keyboard that types no Latin letters against the key's place.

export type Action =
  | "up" | "down" | "left" | "right" | "open" | "column" | "assignee" | "priority"
  | "moveUp" | "moveDown" | "moveTop" | "moveBottom" | "moveLeft" | "moveRight"
  | "select" | "selectTo" | "close" | "find" | "help";

type Typed = { key: string; code: string };
type Press = Typed & Pick<KeyboardEvent, "altKey" | "shiftKey" | "ctrlKey" | "metaKey">;

const isLatin = (key: string) => /^[a-z]$/i.test(key);

/** Whether a key is this letter, on any keyboard. Another Latin layout keeps its own letters. */
export const isLetter = ({ key, code }: Typed, letter: string) => (isLatin(key) ? key.toLowerCase() === letter : code === `Key${letter.toUpperCase()}`);

/** Ctrl or Cmd with Z. */
export const isUndo = (event: Press) => (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && isLetter(event, "z");

const named: Record<string, Action> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Enter: "open",
  Escape: "close",
  "Alt+ArrowUp": "moveUp",
  "Alt+ArrowDown": "moveDown",
  "Alt+Shift+ArrowUp": "moveTop",
  "Alt+Shift+ArrowDown": "moveBottom",
  "Shift+ArrowLeft": "moveLeft",
  "Shift+ArrowRight": "moveRight",
};
const letters: [string, Action][] = [["j", "down"], ["k", "up"], ["s", "column"], ["a", "assignee"], ["p", "priority"], ["x", "select"]];

export function boardAction(event: Press): Action | null {
  const { key, code, altKey, shiftKey } = event;
  if (event.ctrlKey || event.metaKey) return null;
  const action = named[`${altKey ? "Alt+" : ""}${shiftKey ? "Shift+" : ""}${key}`];
  if (action || altKey) return action ?? null;
  if (key === "/") return "find";
  if (key === "?") return "help";
  if (code === "Slash" && !isLatin(key)) return shiftKey ? "help" : "find";
  if (shiftKey) return isLetter(event, "x") ? "selectTo" : null;
  return letters.find(([letter]) => isLetter(event, letter))?.[1] ?? null;
}

/** Whether keys are for something else: a field that is typed in, or an open dialog. */
export const keysAreTaken = (target: EventTarget | null) =>
  Boolean((target instanceof Element && target.closest("input, textarea, select, [contenteditable]")) || document.querySelector("dialog[open]"));

/** Whether Escape closes the ticket beside the board: also from its fields, but not from others, which can have a use for it. */
export const closesTicket = (target: EventTarget | null) =>
  !document.querySelector("dialog[open]") && ((target instanceof Element && target.closest("[data-panel]") !== null) || !keysAreTaken(target));

/** The card that an arrow goes to, from the ids of the cards by column. Sideways it stays as far down as the column goes. */
export function nextFocus(columns: string[][], from: string, action: Action): string {
  const column = columns.findIndex((ids) => ids.includes(from));
  if (column < 0) return from;
  const at = columns[column].indexOf(from);
  if (action === "up" || action === "down") return columns[column][action === "up" ? at - 1 : at + 1] ?? from;
  if (action !== "left" && action !== "right") return from;
  const beside = action === "left" ? columns.slice(0, column).reverse() : columns.slice(column + 1);
  const next = beside.find((ids) => ids.length);
  return next ? next[Math.min(at, next.length - 1)] : from;
}

/** The card, or when it left the board the nearest one that was in its column, first those below it. `was` is from when it was there. */
export function stillThere(was: string[][], now: string[][], id: string | null): string | null {
  const here = new Set(now.flat());
  if (id && here.has(id)) return id;
  const ids = (id && was.find((column) => column.includes(id))) || [];
  const at = ids.indexOf(id ?? "");
  const near = [...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0)).reverse()];
  return near.find((one) => here.has(one)) ?? now.flat()[0] ?? null;
}

/** The next label that starts with what was typed, or -1. The same letter again goes to the one after it. */
export function findTyped(labels: string[], at: number, typed: string): number {
  const again = Array.from(typed).every((letter) => letter === typed[0]);
  const text = (again ? typed[0] : typed).toLocaleLowerCase();
  const first = again ? at + 1 : Math.max(at, 0);
  const found = labels.findIndex((_, i) => labels[(first + i) % labels.length].toLocaleLowerCase().startsWith(text));
  return found < 0 ? -1 : (first + found) % labels.length;
}
