// The keys that work on the board. The list under "?" and the docs both show these.

/** Keys that are pressed together are one list. */
export const boardKeys: [keys: string[][], what: string][] = [
  [[["↑"], ["↓"], ["←"], ["→"]], "Go to another card"],
  [[["J"], ["K"]], "Go down, go up"],
  [[["Enter"]], "Open the ticket"],
  [[["S"]], "Choose a column"],
  [[["A"]], "Choose an assignee"],
  [[["P"]], "Choose a priority"],
  [[["Alt", "↑"], ["Alt", "↓"]], "Move the card one place"],
  [[["Alt", "Shift", "↑"], ["Alt", "Shift", "↓"]], "Move the card to the top or bottom"],
  [[["Shift", "←"], ["Shift", "→"]], "Move the card to the next column"],
  [[["X"], ["Shift", "X"]], "Select this card, or everything up to it"],
  [[["Ctrl", "Z"]], "Undo, while the message offers it"],
  [[["Escape"]], "Close what is open, or select nothing"],
  [[["C"]], "Capture work"],
  [[["/"]], "Find tickets"],
  [[["?"]], "List these keys"],
];

/** Said above the list. */
export const keysOnSelected = "With cards selected, S, A, P and the keys that move a card act on all of them.";

/** What a screen reader says for a sign. */
export const keyNames: Record<string, string> = { "↑": "Up", "↓": "Down", "←": "Left", "→": "Right" };
