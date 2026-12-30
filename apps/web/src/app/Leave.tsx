// The question before someone changes the workspace, joins one or signs out while something they typed isn't saved. It is
// beside the pages and not in the menu on a phone, as closing it would close that too.
import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, touch } from "../components/ui/Button";
import Dialog from "../components/ui/Dialog";
import { useWorkspace } from "./api";
import { forgetTyped } from "./forget";
import { useMessage } from "./Message";
import { withoutUnsaved } from "./messages";
import { goneWords, hasUnsaved, onUnsaved, unsavedWords } from "./unsaved";

type Leaving = { action: string; go: () => void };

const Leave = createContext<(action: string, go: () => void) => void>((_, go) => go());
/** Goes on at once when nothing would be lost, and else asks. `action` is what the person is doing, as in "sign out". */
export const useLeaving = () => useContext(Leave);

/** Lets go of all that was typed and isn't saved, and of what was said about it. */
export function useDiscard() {
  const say = useMessage();
  return () => {
    forgetTyped();
    say(withoutUnsaved);
  };
}

export function LeavePlace({ children }: { children: ReactNode }) {
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const words = useSyncExternalStore(onUnsaved, unsavedWords);
  const discard = useDiscard();
  const leave = useCallback((action: string, go: () => void) => (hasUnsaved() ? setLeaving({ action, go }) : go()), []);
  // Discarded, or saved while the question was open.
  useEffect(() => {
    if (!leaving || words) return;
    setLeaving(null);
    leaving.go();
  }, [leaving, words]);
  return (
    <Leave.Provider value={leave}>
      {children}
      {leaving && words && (
        <Dialog title="Discard what you typed?" onClose={() => setLeaving(null)}>
          <p className="text-sm leading-relaxed text-muted">{words}</p>
          <div data-first className="mt-6 flex justify-end gap-2">
            <Button kind="quiet" className={touch} onClick={() => setLeaving(null)}>Cancel</Button>
            <Button className={touch} onClick={discard}>Discard and {leaving.action}</Button>
          </div>
        </Dialog>
      )}
    </Leave.Provider>
  );
}

/** Above a page that isn't found any more and stays for what was typed. `openedIn` is its workspace. */
export function GoneNote({ what, openedIn }: { what: "board" | "repo"; openedIn: string }) {
  const { me } = useWorkspace();
  const words = useSyncExternalStore(onUnsaved, unsavedWords);
  const discard = useDiscard();
  const [why, stays] = goneWords(what, me.workspace.id !== openedIn);
  return (
    <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-bad/40 px-3.5 py-2.5 text-sm">
      <p className="min-w-0 break-words"><span className="text-bad">{why}</span> {stays} {words}</p>
      <Button kind="quiet" className={touch} onClick={discard}>Discard what you typed</Button>
    </div>
  );
}
