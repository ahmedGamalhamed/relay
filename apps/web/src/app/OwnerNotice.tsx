import { useState } from "react";
import { Button } from "../components/ui/Button";
import { adminContentFrom } from "../lib/site";
import { longDay } from "./logic";

/** The privacy policy promises word in the app before data people already gave is used in a new way. */
export function OwnerNotice({ userId, onClose }: { userId: string; onClose: () => void }) {
  const flag = `versolle.ownerNotice.${userId}`;
  const [closed, setClosed] = useState(() => localStorage.getItem(flag) === "1");
  if (closed) return null;
  const close = () => {
    localStorage.setItem(flag, "1");
    setClosed(true);
    onClose();
  };
  return (
    <section aria-labelledby="owner-notice" className="mb-7 flex flex-wrap items-start justify-between gap-x-8 gap-y-4 rounded-xl border border-line bg-surface px-5 py-4">
      <div className="min-w-0 flex-1 basis-80">
        <h2 id="owner-notice" className="text-sm font-medium">From {longDay(adminContentFrom)}, the person who runs Versolle can read your workspace</h2>
        <p className="mt-1 max-w-[680px] text-sm leading-relaxed text-muted">
          That includes your tasks, notes and handoffs, and what your agents reported. It's used to help with problems and decide what to improve. Only that one account can open it, it can't change anything there, and it never sees your passwords or tokens.{" "}
          <a href="/privacy" target="_blank" rel="noreferrer" className="text-fg underline underline-offset-4">Read the privacy policy</a>
        </p>
      </div>
      <Button kind="quiet" onClick={close}>Got it</Button>
    </section>
  );
}
