// What the Requests tabs share. Apart from the screen, so that the Review tab and the screen don't import each other.
import { useEffect, useState, type ReactNode } from "react";
import { passFocusTo } from "./parts";

export const emptyClass = "rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint";

export const workspaceCount = (votes: number) => `${votes} ${votes === 1 ? "workspace" : "workspaces"}`;

/** One request as a card. What can be done with it goes inside. */
export function RequestCard({ title, problem, votes, reports, children }: { title: string; problem?: string; votes?: number; reports?: number; children?: ReactNode }) {
  return (
    <article className="min-w-0 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {/* Takes focus when what had it leaves the card. */}
        <h2 tabIndex={-1} className="min-w-0 scroll-mt-20 text-sm font-medium break-words">{title}</h2>
        {votes !== undefined && (
          <span className="text-[13px] text-faint">
            {workspaceCount(votes)}{reports !== undefined && ` · ${reports} ${reports === 1 ? "report" : "reports"}`}
          </span>
        )}
      </div>
      {problem && <p className="mt-1.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-muted">{problem}</p>}
      {children}
    </article>
  );
}

/**
 * For after a save that may take away the button that was pressed. Focus goes to the card's heading, or to the screen's
 * when the card went too. A timeout, so that the dialog has closed by then: nothing behind an open one takes focus.
 */
export function focusAfterSave(inside: Element | null) {
  const heading = inside?.closest("article")?.querySelector("h2");
  setTimeout(() => passFocusTo(document.querySelector("h1"), heading ? [heading] : []));
}

/**
 * What a save in a dialog has to say. It fills the status line only once the dialog has closed: everything behind an
 * open one is inert, so a screen reader wouldn't hear it.
 */
export function useStatusAfter(dialogOpen: boolean) {
  const [next, setNext] = useState("");
  const [shown, setShown] = useState("");
  // A new dialog starts with nothing to say, or cancelling it would announce the last save again.
  useEffect(() => {
    if (dialogOpen) setNext("");
  }, [dialogOpen]);
  useEffect(() => {
    // Emptied meanwhile, so that the same words are heard again.
    if (dialogOpen) return setShown("");
    const timer = setTimeout(() => setShown(next));
    return () => clearTimeout(timer);
  }, [dialogOpen, next]);
  return [shown, setNext] as const;
}
