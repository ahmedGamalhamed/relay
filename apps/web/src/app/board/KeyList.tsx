// The keys that work on the board, for whoever presses "?".
import Dialog from "../../components/ui/Dialog";

/** Keys that are pressed together are one list. */
const rows: [keys: string[][], what: string][] = [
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
const names: Record<string, string> = { "↑": "Up", "↓": "Down", "←": "Left", "→": "Right" };

const Key = ({ name }: { name: string }) => (
  <kbd className="inline-flex min-w-6 justify-center rounded-md border border-line bg-raised px-1.5 py-0.5 font-sans text-xs text-fg">
    {names[name] ? <><span aria-hidden>{name}</span><span className="sr-only">{names[name]}</span></> : name}
  </kbd>
);

export function KeyList({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keys on the board" onClose={onClose}>
      <p className="mb-4 text-sm text-muted">Most of these work while a card has focus. Press Tab to get to one. With cards selected, S, A, P and the keys that move a card act on all of them.</p>
      <dl className="divide-y divide-line text-sm">
        {rows.map(([keys, what]) => (
          <div key={what} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
            <dt className="order-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {keys.map((together) => <span key={together.join()} className="flex items-center gap-1">{together.map((name) => <Key key={name} name={name} />)}</span>)}
            </dt>
            <dd className="text-muted">{what}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
