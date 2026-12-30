// The keys that work on the board, for whoever presses "?".
import BoardKeys from "../../components/ui/BoardKeys";
import Dialog from "../../components/ui/Dialog";

export function KeyList({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keys on the board" onClose={onClose}>
      <p className="mb-4 text-sm text-muted">Most of these work while a card has focus. Press Tab to get to one. With cards selected, S, A, P and the keys that move a card act on all of them.</p>
      <BoardKeys />
    </Dialog>
  );
}
