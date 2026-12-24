import { useState } from "react";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { useApi, useReloadOn } from "../api";
import { ago } from "../logic";
import type { Revision } from "../types";
import { HistoryDialog } from "./HistoryDialog";

const verbs = { create: "created", update: "changed", remove: "removed", restore: "restored" };
const things = { note: "note", context: "context page", rule: "rule", project: "project", topic: "topic" };

export function RecentChanges({ projectId, refresh, onChanged }: { projectId?: string; refresh?: number; onChanged?: () => void }) {
  const { data, error, reload } = useApi<Revision[]>(`changes${projectId ? `?projectId=${projectId}` : ""}`);
  useReloadOn(refresh, reload);
  const [open, setOpen] = useState<Revision | null>(null);
  return (
    <section className="mt-10 min-w-0">
      <h2 className="mb-4 font-medium">Recent changes</h2>
      <ErrorNote message={error?.message} retry={reload} className="mb-4" />
      {!data && !error && <Loading what="changes" />}
      {data && !data.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">No changes yet</p>}
      {!!data?.length && (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {data.map((revision) => (
            <li key={revision.id}>
              <button type="button" onClick={() => setOpen(revision)} className="block w-full cursor-pointer px-4 py-3 text-left text-sm break-words transition-colors hover:bg-raised focus-visible:-outline-offset-2">
                {[`${revision.changedBy ?? "someone"} ${verbs[revision.action]} ${things[revision.entityType]} “${revision.title ?? ""}”`, revision.machine, ago(revision.changedAt)].filter(Boolean).join(" · ")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <HistoryDialog entityType={open.entityType} entityId={open.entityId} onClose={() => setOpen(null)}
          onRestored={() => { void reload(); onChanged?.(); }} />
      )}
    </section>
  );
}
