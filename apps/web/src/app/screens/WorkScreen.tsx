import { PRIORITIES, WORK_STATUSES } from "@relay/shared";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { Button } from "../../components/ui/Button";
import Dialog from "../../components/ui/Dialog";
import { Field, Input, Select, Textarea } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { splitList } from "../../lib/github-url";
import { siteName } from "../../lib/site";
import { api, useAction, useApi, useWorkspace } from "../api";
import { ago, asksAboutReleases, capitalize, mergeLabel, openTicketMerge } from "../logic";
import { HandoffCard, Missing, PageHead, Panel, SavedText, Status } from "../parts";
import type { Project, WorkData } from "../types";

export default function WorkScreen() {
  const { id = "" } = useParams();
  return <WorkView key={id} id={id} />;
}

function WorkView({ id }: { id: string }) {
  const { me, refresh } = useWorkspace();
  const { data, error, reload } = useApi<WorkData>(`work/${id}`);
  const change = useAction();
  const [takingOver, setTakingOver] = useState(false);
  if (!data) {
    if (error?.status === 404) return <Missing title="This work item doesn't exist"><p>It may be in another workspace.</p></Missing>;
    return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="work" />;
  }

  const { item, followUps, latestHandoff, lastSession } = data;
  const project = me.projects.find((entry) => entry.id === item.projectId);
  const held = lastSession?.status === "active" ? lastSession : null;
  const branch = latestHandoff?.gitBranch;
  const merged = mergeLabel(item);
  const stillOpen = openTicketMerge(item, latestHandoff);
  const patch = (body: Record<string, string | null>) =>
    change.run(async () => {
      await api(`work/${id}`, { method: "PATCH", body });
      await refresh();
    });
  const claim = () =>
    change.run(async () => {
      await api(`work/${id}/claim`, { method: "POST", body: { machine: "web app", takeover: Boolean(held) } });
      await refresh();
    });

  return (
    <>
      <PageHead
        title={item.title}
        note={
          <>
            <span className="flex flex-wrap gap-x-2 gap-y-1">
              {project && <><Link to={`/app/projects/${project.slug}`} className="min-w-0 break-words hover:text-fg">{project.name}</Link><span aria-hidden>·</span></>}
              <span>{capitalize(item.type)}</span>
              {project?.repoUrl && <><span aria-hidden>·</span><a href={branch ? `${project.repoUrl.replace(/\/$/, "")}/tree/${branch}` : project.repoUrl} target="_blank" rel="noreferrer" className="min-w-0 break-words hover:text-fg">{branch ? `Branch ${branch}` : "Open repo"}</a></>}
              {merged && <><span aria-hidden>·</span>{item.mergedUrl ? <a href={item.mergedUrl} target="_blank" rel="noreferrer" className="hover:text-fg">{merged}</a> : <span>{merged}</span>}</>}
            </span>
            {item.follows && <span className="mt-1 block break-words">From: <Link to={`/app/work/${item.follows.id}`} className="text-fg underline underline-offset-4">{item.follows.title}</Link></span>}
          </>
        }
      />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      <ErrorNote message={change.error} className="mb-6" />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-8">
        <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 lg:order-2">
          <Panel>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-1">
              <Button size="large" className="col-span-full" disabled={change.busy} onClick={() => (held ? setTakingOver(true) : void claim())}>{held ? "Take over" : latestHandoff ? "Resume" : "Claim"}</Button>
              {lastSession && <p className="col-span-full text-[13px] leading-relaxed break-words text-faint">{held ? "Being worked on by" : "Last session:"} <span className="text-muted">{[lastSession.actorName, lastSession.machine, ago(lastSession.startedAt)].filter(Boolean).join(" · ")}</span></p>}
              <Field label="Status">
                <Select disabled={change.busy} value={item.status} onChange={(event) => void patch({ status: event.target.value })}>
                  {WORK_STATUSES.map((status) => <option key={status} value={status}>{capitalize(status)}</option>)}
                </Select>
              </Field>
              <Field label="Priority">
                <Select disabled={change.busy} value={item.priority || "medium"} onChange={(event) => void patch({ priority: event.target.value })}>
                  {PRIORITIES.map((priority) => <option key={priority} value={priority}>{capitalize(priority)}</option>)}
                </Select>
              </Field>
              <div className="col-span-full">
                <Field label="Assignee">
                  <Select disabled={change.busy} value={item.assigneeId || ""} onChange={(event) => void patch({ assigneeId: event.target.value || null })}>
                    <option value="">Unassigned</option>
                    {me.members.map((member) => member.user && <option key={member.id} value={member.user.id}>{member.user.name}</option>)}
                  </Select>
                </Field>
              </div>
            </div>
          </Panel>
          <div className="hidden lg:block"><Rules data={data} /></div>
        </aside>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
          {stillOpen && <p className="text-sm break-words text-muted">{stillOpen}</p>}
          <ReleaseQuestion project={project} asking={asksAboutReleases(item, project)} />
          {latestHandoff && <HandoffCard handoff={latestHandoff} latest />}
          <SavedText name="body" label="Details" value={item.body} multiline placeholder="What needs to happen, and how you'll know it's done" save={(body) => api(`work/${id}`, { method: "PATCH", body })} />
          {!!followUps.length && (
            <Panel title="Follow-ups">
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-1 text-sm">
                {followUps.map((entry) => (
                  <li key={entry.id}>
                    <Link to={`/app/work/${entry.id}`} className="-mx-2 flex min-h-9 items-center justify-between gap-4 rounded-lg px-2 py-1.5 hover:bg-raised">
                      <span className="min-w-0 break-words">{entry.title}</span>
                      <span className="text-muted"><Status status={entry.status} /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Comments data={data} id={id} />
          <LeaveHandoff id={id} />
          {data.handoffs.length > 1 && (
            <section className="grid grid-cols-[minmax(0,1fr)] gap-3">
              <h2 className="text-sm font-medium">Earlier handoffs</h2>
              {data.handoffs.slice(1).map((handoff) => <HandoffCard key={handoff.id} handoff={handoff} />)}
            </section>
          )}
          <Panel title="Activity">
            {data.activity.length ? (
              <ol className="grid gap-3 text-sm">
                {data.activity.map((entry) => <li key={entry.id} className="min-w-0 break-words text-muted"><span className="text-fg">{entry.actorName}</span> · {entry.body} <span className="text-faint">· {ago(entry.createdAt)}</span></li>)}
              </ol>
            ) : <p className="text-sm text-faint">No activity yet</p>}
          </Panel>
          <div className="lg:hidden"><Rules data={data} /></div>
        </div>
      </div>
      {takingOver && held && (
        <Dialog title="Take over this work?" onClose={() => setTakingOver(false)}>
          <p className="text-sm leading-relaxed text-muted">{held.actorName} is still working on this{held.machine ? ` on ${held.machine}` : ""}. Take over only if that session is gone. {siteName} will continue from its last commit.</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button kind="quiet" onClick={() => setTakingOver(false)}>Cancel</Button>
            <Button onClick={() => { setTakingOver(false); void claim(); }}>Take over</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

const releaseAnswers = {
  yes: "Merged tickets now move to Released by themselves. This one moves in a moment.",
  no: "Merged tickets stay in Built until someone releases them.",
};

/** Stays on the page after the answer, to say what happens next. */
function ReleaseQuestion({ project, asking }: { project: Project | undefined; asking: boolean }) {
  const { refresh } = useWorkspace();
  const { run, busy, error } = useAction();
  const [answer, setAnswer] = useState<keyof typeof releaseAnswers | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  // The button that had focus is gone with the question.
  useEffect(() => {
    if (answer) line.current?.focus();
  }, [answer]);
  const send = (mergeReleases: keyof typeof releaseAnswers) => {
    if (busy || !project) return;
    void run(async () => {
      await api(`projects/${project.slug}`, { method: "PATCH", body: { mergeReleases } });
      setAnswer(mergeReleases);
      await refresh();
    });
  };
  // aria-disabled, not disabled: a disabled button loses focus.
  const dimmed = "aria-disabled:cursor-default aria-disabled:opacity-50";
  return (
    <div className={asking || answer ? "min-w-0" : "hidden"}>
      {asking && !answer && (
        <Panel>
          <h2 className="text-sm font-medium">Does merging to main release this project?</h2>
          <p className="mt-1 text-[13px] text-muted">You can change this in the project's settings.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button className={dimmed} aria-disabled={busy} onClick={() => send("yes")}>Yes, release merged tickets</Button>
            <Button kind="quiet" className={dimmed} aria-disabled={busy} onClick={() => send("no")}>No</Button>
          </div>
          <ErrorNote message={error} className="mt-3" />
        </Panel>
      )}
      <p ref={line} role="status" tabIndex={-1} className="text-sm text-muted">{answer && releaseAnswers[answer]}</p>
    </div>
  );
}

function Rules({ data }: { data: WorkData }) {
  const { rules } = data.brief;
  return (
    <Panel title="Rules agents get">
      {rules.length ? (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 text-sm">
          {rules.map((rule) => <li key={rule.id} className="break-words">{rule.title}{rule.body && <span className="mt-0.5 block text-[13px] text-faint">{rule.body}</span>}</li>)}
        </ul>
      ) : <p className="text-sm text-faint">No rules yet. <Link to="/app/context" className="text-muted underline underline-offset-4">Add one</Link></p>}
    </Panel>
  );
}

function Comments({ data, id }: { data: WorkData; id: string }) {
  const { refresh } = useWorkspace();
  const [comment, setComment] = useState("");
  const { run, busy, error } = useAction();
  return (
    <Panel title="Comments">
      {!!data.comments.length && (
        <ol className="mb-5 grid gap-4 text-sm">
          {data.comments.map((entry) => (
            <li key={entry.id} className="min-w-0">
              <p><span className="font-medium">{entry.authorName}</span> <span className="text-faint">· {ago(entry.createdAt)}</span></p>
              <p className="mt-1 break-words whitespace-pre-wrap text-muted">{entry.body}</p>
            </li>
          ))}
        </ol>
      )}
      <form
        className="flex gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!comment.trim() || busy) return;
          if (await run(() => api(`work/${id}/comments`, { method: "POST", body: { body: comment } }))) {
            setComment("");
            await refresh();
          }
        }}
      >
        <Input aria-label="Comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment" className="min-w-0" />
        <Button type="submit" kind="quiet" disabled={busy} className="min-h-10">Send</Button>
      </form>
      <ErrorNote message={error} className="mt-3" />
    </Panel>
  );
}

const blank = { summary: "", nextAction: "", resumeInstructions: "", done: "", remaining: "", filesTouched: "", decisions: "", blockers: "", gitBranch: "", gitCommit: "" };

function LeaveHandoff({ id }: { id: string }) {
  const { refresh } = useWorkspace();
  const [handoff, setHandoff] = useState(blank);
  const [saved, setSaved] = useState(false);
  const { run, busy, error } = useAction();
  const field = (name: keyof typeof blank) => ({
    value: handoff[name],
    onChange: (event: { target: { value: string } }) => {
      setHandoff({ ...handoff, [name]: event.target.value });
      setSaved(false);
    },
  });
  return (
    <Panel title="Leave a handoff">
      <form
        className="grid gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const { done, remaining, filesTouched, decisions, blockers, ...text } = handoff;
          const body = {
            ...text,
            done: splitList(done),
            remaining: splitList(remaining),
            filesTouched: splitList(filesTouched),
            decisions: splitList(decisions),
            blockers: splitList(blockers),
          };
          if (await run(() => api(`work/${id}/handoff`, { method: "POST", body }))) {
            setHandoff(blank);
            setSaved(true);
            await refresh();
          }
        }}
      >
        <Field label="What changed"><Input required {...field("summary")} /></Field>
        <Field label="Next step"><Input {...field("nextAction")} /></Field>
        <details>
          <summary className="min-h-9 cursor-pointer py-2 text-sm text-muted hover:text-fg">Add details</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label="Done, one per line"><Textarea {...field("done")} /></Field>
            <Field label="Left, one per line"><Textarea {...field("remaining")} /></Field>
            <Field label="Blockers, one per line"><Textarea {...field("blockers")} /></Field>
            <Field label="Decisions, one per line"><Textarea {...field("decisions")} /></Field>
            <Field label="Files, one per line"><Textarea {...field("filesTouched")} /></Field>
            <Field label="How to resume"><Textarea {...field("resumeInstructions")} /></Field>
            <Field label="Git branch"><Input {...field("gitBranch")} /></Field>
            <Field label="Git commit"><Input {...field("gitCommit")} /></Field>
          </div>
        </details>
        <ErrorNote message={error} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" disabled={busy}>Save handoff</Button>
          <p role="status" className="text-sm text-muted">{saved && "Saved. The next agent starts from it."}</p>
        </div>
      </form>
    </Panel>
  );
}
