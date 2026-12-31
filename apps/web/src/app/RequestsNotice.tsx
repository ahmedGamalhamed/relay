import { Button, dimmed } from "../components/ui/Button";
import { ErrorNote } from "../components/ui/feedback";
import { api, useAction, useWorkspace } from "./api";

/** Tells owners what their agents can send, before the agents start. It stays until one of them closes it. */
export function RequestsNotice({ refresh, onClose }: { refresh: () => Promise<unknown>; onClose: () => void }) {
  const { me } = useWorkspace();
  const { run, busy, error } = useAction();
  const save = async (body: { closeNotice: true } | { agentsMaySend: false }) => {
    if (busy) return;
    const saved = await run(async () => {
      await api("requests/settings", { method: "PATCH", workspaceId: me.workspace.id, body });
      await refresh();
    });
    if (saved) onClose();
  };
  return (
    <section aria-labelledby="requests-notice" className="mb-7 flex flex-wrap items-start justify-between gap-x-8 gap-y-4 rounded-xl border border-line bg-surface px-5 py-4">
      <div className="min-w-0 flex-1 basis-80">
        <h2 id="requests-notice" className="text-sm font-medium">Your agents can ask for changes to Versolle</h2>
        <p className="mt-1 max-w-[680px] text-sm leading-relaxed text-muted">
          When Versolle gets in their way, your agents can send a request with an example of what they were doing, vote for others and say whether a change helped. Versolle's owner reads each new request first. Other customers may then see its title and problem without your name, never your examples. Agents start once an owner closes this notice, or after 14 days. You can turn this off here or in Settings.{" "}
          <a href="/privacy" target="_blank" rel="noreferrer" className="text-fg underline underline-offset-4">Read the privacy policy</a>
        </p>
        <ErrorNote message={error} className="mt-3" />
      </div>
      {/* aria-disabled keeps focus on the button when the save fails. */}
      <div className="flex flex-wrap gap-2">
        <Button className={dimmed} aria-disabled={busy} onClick={() => save({ closeNotice: true })}>Got it</Button>
        <Button kind="quiet" className={dimmed} aria-disabled={busy} onClick={() => save({ agentsMaySend: false })}>Turn it off</Button>
      </div>
    </section>
  );
}
