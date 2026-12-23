import { useState } from "react";
import { Button } from "../components/ui/Button";
import type { Me } from "./types";

/**
 * The privacy policy promises word in the app before data people already gave is used in a new way. Seeing merges is
 * one, for everyone whose GitHub access is kept. Closing the earlier version, which said it was coming, counts here too.
 */
export function MergeNotice({ user, onClose }: { user: Me["user"]; onClose: () => void }) {
  const flag = `versolle.mergeNotice.${user.id}`;
  const [closed, setClosed] = useState(() => localStorage.getItem(flag) === "1");
  if (!user.githubLinked || closed) return null;
  const close = () => {
    localStorage.setItem(flag, "1");
    setClosed(true);
    onClose();
  };
  return (
    <section aria-labelledby="merge-notice" className="mb-7 flex flex-wrap items-start justify-between gap-x-8 gap-y-4 rounded-xl border border-line bg-surface px-5 py-4">
      <div className="min-w-0 flex-1 basis-80">
        <h2 id="merge-notice" className="text-sm font-medium">Tickets now move when their pull request merges</h2>
        <p className="mt-1 max-w-[680px] text-sm leading-relaxed text-muted">
          To see merges, Versolle uses the GitHub access you gave when you signed in, sometimes while a teammate is using the workspace. It only reads, and everyone in the workspace can see which pull request merged.{" "}
          <a href="/privacy" target="_blank" rel="noreferrer" className="text-fg underline underline-offset-4">Read the privacy policy</a>
        </p>
      </div>
      <Button kind="quiet" onClick={close}>Got it</Button>
    </section>
  );
}
