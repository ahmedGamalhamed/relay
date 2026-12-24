import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button } from "../../components/ui/Button";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi } from "../api";
import { Missing, PageHead, Panel } from "../parts";
import type { Topic } from "../types";
import { HistoryDialog } from "./HistoryDialog";
import { NotesPanel } from "./NotesPanel";
import { TopicDialog } from "./TopicsScreen";

export default function TopicScreen() {
  const { name = "" } = useParams();
  return <TopicView key={name} name={name} />;
}

function TopicView({ name }: { name: string }) {
  const navigate = useNavigate();
  const { data, error, reload } = useApi<Topic[]>("topics");
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const action = useAction();
  if (!data) return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="topic" />;
  const topic = data.find((entry) => entry.name === name);
  if (!topic) return <Missing title="There's no topic at this address" />;

  // The old address has nothing behind it, so it doesn't stay in the browser's history.
  const move = (to: string) => navigate(`/app/topics/${to}`, { replace: true });
  // Restoring an earlier version can bring back an earlier name.
  const restored = () => action.run(async () => {
    const now = (await api<Topic[]>("topics")).find((entry) => entry.id === topic.id);
    if (now && now.name !== name) move(now.name);
    else await reload();
  });
  const remove = () => action.run(async () => {
    await api(`topics/${topic.id}`, { method: "DELETE", body: {} });
    navigate("/app/topics");
  });

  return (
    <>
      <PageHead title={topic.name} note={<p className="break-words">{topic.description}</p>}>
        <Button kind="quiet" onClick={() => setEditing(true)}>Edit</Button>
        <Button kind="quiet" onClick={() => setHistory(true)}>History</Button>
        <Button kind="quiet" disabled={action.busy} onClick={remove}>Remove topic</Button>
      </PageHead>
      <ErrorNote message={action.error} className="mb-6" />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      <Panel title="Guide" className="mb-10">
        {topic.guide
          ? <p className="text-sm leading-relaxed break-words whitespace-pre-wrap text-muted">{topic.guide}</p>
          : <p className="text-sm text-faint">No guide yet</p>}
      </Panel>
      <NotesPanel topicId={topic.id} />
      {editing && (
        <TopicDialog
          topic={topic}
          save={async (change) => {
            await api(`topics/${topic.id}`, { method: "PATCH", body: change });
            // Loading first would find no topic by the old name.
            if (change.name) move(change.name);
            else await reload();
          }}
          onClose={() => setEditing(false)}
        />
      )}
      {history && <HistoryDialog entityType="topic" entityId={topic.id} onClose={() => setHistory(false)} onRestored={() => void restored()} />}
    </>
  );
}
