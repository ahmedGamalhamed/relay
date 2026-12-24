import { Button } from "../../components/ui/Button";
import Dialog from "../../components/ui/Dialog";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi, useWorkspace } from "../api";
import { ago, restoreMovesNote } from "../logic";
import type { NoteRow, Revision } from "../types";

const verbs = { create: "created", update: "changed", remove: "removed", restore: "restored" };
const fields = ["title", "name", "body", "description", "guide", "repoUrl", "mergeReleases", "enforcement"];

export function HistoryDialog({ entityType, entityId, place, onClose, onRestored }: { entityType: Revision["entityType"]; entityId: string; place?: Pick<NoteRow, "projectId" | "topicId">; onClose: () => void; onRestored?: () => void }) {
  const { data, error, reload } = useApi<Revision[]>(`revisions?entityType=${entityType}&entityId=${entityId}`);
  const { refresh } = useWorkspace();
  const restore = useAction();
  const put = (id: string) =>
    restore.run(async () => {
      await api(`revisions/${id}/restore`, { method: "POST" });
      await reload();
      if (entityType === "project") await refresh(); // The header and sidebar show the project's name.
      onRestored?.();
    });
  return (
    <Dialog title="History" onClose={onClose}>
      <ErrorNote message={restore.error} className="mb-4" />
      <ErrorNote message={error?.message} retry={reload} className="mb-4" />
      {!data && !error && <Loading what="history" />}
      {data && !data.length && <p className="text-sm text-faint">No history yet</p>}
      <ul className="grid gap-3">
        {data?.map((revision) => (
          <li key={revision.id} className="rounded-lg border border-line p-3 text-sm">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 text-[13px] text-muted">
                {[`${revision.changedBy ?? "someone"} ${verbs[revision.action]}`, revision.machine, ago(revision.changedAt)].filter(Boolean).join(" · ")}
              </p>
              {revision.action !== "create" && <Button kind="quiet" disabled={restore.busy} onClick={() => put(revision.id)}>Restore</Button>}
            </div>
            {revision.reason && <p className="mt-1 break-words text-[13px] text-muted">Reason: {revision.reason}</p>}
            {place && restoreMovesNote(revision, place) && <p className="mt-1 break-words text-[13px] text-muted">Restoring this also moves the note back to where it was filed then.</p>}
            {revision.snapshot && (
              <dl className="mt-2 grid gap-1.5">
                {fields.filter((key) => typeof revision.snapshot![key] === "string" && revision.snapshot![key]).map((key) => (
                  <div key={key}>
                    <dt className="text-xs text-faint">Before: {key}</dt>
                    <dd className="break-words whitespace-pre-wrap">{revision.snapshot![key] as string}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
