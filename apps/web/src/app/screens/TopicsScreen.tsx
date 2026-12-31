import { topicNameProblem } from "@relay/shared";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button";
import { Field, Input, Textarea } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi } from "../api";
import FormDialog from "../FormDialog";
import { ago, changedFields, noteByline } from "../logic";
import { PageHead } from "../parts";
import type { Revision, Topic } from "../types";

async function restoreTopic(id: string) {
  const revisions = await api<Revision[]>(`revisions?entityType=topic&entityId=${id}`);
  const last = revisions.find((revision) => revision.action === "remove");
  if (!last) throw new Error("There's nothing to restore for this topic.");
  await api(`revisions/${last.id}/restore`, { method: "POST" });
}

/** A field with a line under it that says what to write. */
function Hinted({ label, hint, children }: { label: string; hint: string; children: (hintId: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Field label={label}>{children(id)}</Field>
      <p id={id} className="text-[13px] text-faint">{hint}</p>
    </div>
  );
}

type DialogProps = {
  /** The one being edited. Without it, this adds one. */
  topic?: Topic;
  /** Removed topics, whose names are still taken. Adding offers to restore one instead. */
  removed?: Topic[];
  /** Gets every field for a new one, and only what changed for an edit. */
  save: (change: Record<string, string>, workspaceId: string) => Promise<unknown>;
  restore?: (id: string) => Promise<unknown>;
  onClose: () => void;
};

export function TopicDialog({ topic, removed, save, restore, onClose }: DialogProps) {
  // As the dialog opened. The page can load someone else's edit meanwhile.
  const [before] = useState({ name: topic?.name ?? "", description: topic?.description ?? "", guide: topic?.guide ?? "" });
  const [now, setNow] = useState(before);
  const taken = removed?.find((entry) => entry.name === now.name);
  const problem = now.name === before.name ? null : topicNameProblem(now.name);
  return (
    <FormDialog
      title={topic ? "Edit topic" : "Add topic"}
      action={taken ? null : "Save"}
      onClose={onClose}
      save={async (workspaceId) => {
        if (taken) return restore?.(taken.id);
        const change = topic ? changedFields(before, now) : now;
        if (change) await save(change, workspaceId);
      }}
    >
      <div>
        <Field label="Name">
          <Input
            required
            autoCapitalize="none"
            spellCheck={false}
            value={now.name}
            onChange={(event) => {
              // Stops the form from being sent while the name can't be used.
              event.target.setCustomValidity(topicNameProblem(event.target.value) ?? "");
              setNow({ ...now, name: event.target.value });
            }}
          />
        </Field>
        {now.name && problem && <ErrorNote message={problem} className="mt-2" />}
        <div className={taken ? "mt-2 flex flex-wrap items-center justify-between gap-3" : undefined}>
          {/* Always on the page, so that a screen reader hears it when it fills. */}
          <p role="status" className="text-sm text-muted">{taken ? "A removed topic has this name" : ""}</p>
          {taken && <Button type="submit">Restore it</Button>}
        </div>
      </div>
      {!taken && (
        <>
          <Hinted label="Description" hint="What it covers and when an agent should open it">
            {(hint) => <Textarea required aria-describedby={hint} value={now.description} onChange={(event) => setNow({ ...now, description: event.target.value })} />}
          </Hinted>
          <Hinted label="Guide" hint="What belongs here and how to write a note for it">
            {(hint) => <Textarea className="min-h-48!" aria-describedby={hint} value={now.guide} onChange={(event) => setNow({ ...now, guide: event.target.value })} />}
          </Hinted>
        </>
      )}
    </FormDialog>
  );
}

const card = "block min-w-0 rounded-xl border border-line bg-surface p-4";

function Summary({ topic }: { topic: Topic }) {
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="min-w-0 text-sm font-medium break-words">{topic.name}</h2>
        <span className="text-[13px] text-faint">{topic.notes} {topic.notes === 1 ? "note" : "notes"}</span>
      </div>
      <p className="mt-1.5 text-sm leading-relaxed break-words text-muted">{topic.description}</p>
      <p className="mt-3 text-[13px] break-words text-faint">{noteByline(topic)} · {ago(topic.updatedAt)}</p>
    </>
  );
}

export default function TopicsScreen() {
  const [showRemoved, setShowRemoved] = useState(false);
  const [adding, setAdding] = useState(false);
  const live = useApi<Topic[]>("topics");
  // Loaded from the start: adding a topic has to know which names removed ones hold.
  const removed = useApi<Topic[]>("topics?removed=1");
  const list = showRemoved ? removed : live;
  const action = useAction();
  const reload = () => Promise.all([live.reload(), removed.reload()]);
  const restore = async (id: string) => {
    await restoreTopic(id);
    await reload();
  };
  return (
    <>
      <PageHead title="Topics" note="What your agents learned about a subject, for every repo.">
        <Button kind="quiet" aria-pressed={showRemoved} onClick={() => setShowRemoved(!showRemoved)}>{showRemoved ? "Hide removed" : "Removed"}</Button>
        <Button onClick={() => {
          void removed.reload();
          setAdding(true);
        }}>Add topic</Button>
      </PageHead>
      <ErrorNote message={action.error} className="mb-4" />
      {/* The removed list counts too: without it, adding can't offer to restore a name. */}
      <ErrorNote message={(live.error ?? removed.error)?.message} retry={reload} className="mb-4" />
      {!list.data && !list.error && <Loading what="topics" />}
      {list.data && !list.data.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">{showRemoved ? "No removed topics" : "No topics yet. Your agents add one when they learn something another repo could use."}</p>}
      <div className="grid gap-4">
        {list.data?.map((topic) => showRemoved ? (
          <article key={topic.id} className={card}>
            <Summary topic={topic} />
            <div className="mt-4 flex justify-end">
              <Button kind="quiet" disabled={action.busy} aria-label={`Restore ${topic.name}`} onClick={() => action.run(() => restore(topic.id))}>Restore</Button>
            </div>
          </article>
        ) : (
          <Link key={topic.id} to={`/app/topics/${topic.name}`} className={`${card} transition-colors hover:bg-raised`}>
            <Summary topic={topic} />
          </Link>
        ))}
      </div>
      {adding && (
        <TopicDialog
          removed={removed.data ?? []}
          restore={restore}
          save={async (body, workspaceId) => {
            await api("topics", { method: "POST", workspaceId, body });
            if (showRemoved) setShowRemoved(false); // A new topic wouldn't show among the removed ones.
            await reload();
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}
