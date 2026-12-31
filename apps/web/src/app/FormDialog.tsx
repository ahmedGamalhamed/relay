import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/Button";
import Dialog from "../components/ui/Dialog";
import { ErrorNote } from "../components/ui/feedback";
import { useAction, useWorkspace } from "./api";
import { holdForm } from "./unsaved";

type Props = {
  title: string;
  /** The save button's words. With null there is none: the form has its own. */
  action?: string | null;
  /** Gets the workspace the form was opened in, for `api`: another tab can have changed it since. */
  save: (workspaceId: string) => Promise<unknown>;
  onClose: () => void;
  /** Leaves closing to the caller, which has something to show next. */
  stay?: boolean;
  children: ReactNode;
};

/** A form in a popup. It closes once `save` works. When that fails it stays, with what was typed and the reason. */
export default function FormDialog({ title, action = "Save", save, onClose, stay, children }: Props) {
  const { me } = useWorkspace();
  const [workspaceId] = useState(me.workspace.id);
  const [typed, setTyped] = useState(false);
  useEffect(() => (typed ? holdForm() : undefined), [typed]);
  const { run, busy, error } = useAction();
  // A browser can close a dialog in spite of `busy`. By the time the save ends, another one may be open in its place.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return (
    <Dialog title={title} onClose={onClose} keep={typed} busy={busy}>
      <form
        className="grid gap-4"
        onInput={() => setTyped(true)}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          if ((await run(() => save(workspaceId))) && !stay && open.current) onClose();
        }}
      >
        {children}
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <Button kind="quiet" disabled={busy} onClick={onClose}>Cancel</Button>
          {action !== null && <Button type="submit" disabled={busy}>{action}</Button>}
        </div>
      </form>
    </Dialog>
  );
}
