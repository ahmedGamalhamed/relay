import { PRIORITIES } from "@relay/shared";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent, type MouseEvent, type RefObject } from "react";
import { Link } from "react-router";
import { Button, buttonClass, dimmed } from "../components/ui/Button";
import { CopyButton } from "../components/ui/CodeBox";
import Dialog from "../components/ui/Dialog";
import { Field, Input, Select, Textarea } from "../components/ui/controls";
import { ErrorNote, Loading } from "../components/ui/feedback";
import { track } from "../lib/analytics";
import { splitList } from "../lib/github-url";
import { siteName } from "../lib/site";
import { claudeLink, startPrompt } from "../lib/start-link";
import { api, useAction, useApi, useWorkspace } from "./api";
import { onTicketClick, type OpenTicket } from "./board/useOpenTicket";
import { draftOf, onDraft } from "./drafts";
import { editOf, onEdit, showsSaved, whyNot } from "./edits";
import FormDialog from "./FormDialog";
import { ago, asksAboutReleases, boardColumns, capitalize, columnChange, columnOn, mergeLabel, openTicketMerge, readTicket, releaseNote, repoWarning, tooSoonAfterChange, workPath } from "./logic";
import { useMessage } from "./Message";
import { isSavedNow, notSaved, stillNotSaved } from "./messages";
import { HandoffCard, headingOf, Missing, Named, PageHead, Panel, passFocusTo, Status, useFocusLeaves, useKnownColumns } from "./parts";
import { watchPresses } from "./presses";
import type { Repo, Session, WorkData, WorkItem } from "./types";
import { ProofPanel } from "./screens/ProofPanel";

type Props = {
  /** Its number, also one from before, or its id. */
  id: string;
  /** Beside the board: one column, and the page stays the board's. */
  inPanel?: boolean;
  /** The board is saving a change to it, so what is here will be old. */
  isChanging?: boolean;
  /** Hears of the ticket each time that new data of it is shown. Always the same function. */
  onItem?: (item: WorkItem) => void;
  /** Opens another ticket in place of this one. */
  onOpen?: OpenTicket["open"];
};

/** Everything about one ticket, on its page and beside the board. */
export function TicketView({ id: name, inPanel, isChanging = false, onItem, onOpen }: Props) {
  const id = encodeURIComponent(name); // It can come from an address that anybody wrote.
  const { me, refresh } = useWorkspace();
  const change = useAction();
  const [savingBody, setSavingBody] = useState(0); // Saves on their way. A second can start before the first ends.
  const { data: reply, error, reload } = useApi<Record<string, unknown>>(`work/${id}`, { live: true, paused: change.busy || savingBody > 0 });
  const data = useMemo(() => reply && readTicket(reply), [reply]);
  // The session the dialog asks about. It stays the same when the ticket's own session changes meanwhile.
  const [takingOver, setTakingOver] = useState<Session | null>(null);
  // A change of repo or team that is asked about first.
  const [moving, setMoving] = useState<{ title: string; says: string; action: string; body: Record<string, string | null> } | null>(null);
  useKnownColumns(data ? [data.item] : undefined);
  // New data can add or take away what's above Start and Claim, and put one under a pointer that was aimed at the other.
  // Claiming by mistake would shut out the agent the person was about to start.
  const changedAt = useRef(0);
  useLayoutEffect(() => {
    changedAt.current = performance.now();
    if (data) onItem?.(data.item);
  }, [data]);
  const [isBehind, setIsBehind] = useState(false); // From the start of the board's change until it is shown here.
  const changes = useRef(0);
  useEffect(() => {
    if (isChanging) {
      changes.current++;
      setIsBehind(true);
    } else if (changes.current) {
      const mine = changes.current; // The next one can start before this has loaded.
      void reload().finally(() => mine === changes.current && setIsBehind(false));
    }
  }, [isChanging]);
  if (!data) {
    if (error?.status === 404) return <Missing title="This ticket doesn't exist" inPanel={inPanel}><p>It may be in another workspace.</p></Missing>;
    return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="work" />;
  }

  const { item, repo, followUps, latestHandoff, lastSession } = data;
  const held = lastSession?.status === "active" ? lastSession : null;
  const branch = latestHandoff?.gitBranch;
  /** What a link to another ticket does on a click. */
  const opens = (ticket: { id: string; number?: string | null }) => onOpen && ((event: MouseEvent) => onTicketClick(event, ticket, onOpen));
  const merged = mergeLabel(item);
  const stillOpen = openTicketMerge(item, latestHandoff);
  const canStart = item.status !== "released" && item.status !== "dropped";
  // Above the buttons while someone holds the ticket, so it's read before Start is pressed.
  const holder = lastSession && <p className="col-span-full text-[13px] leading-relaxed break-words text-faint">{held ? "Being worked on by" : "Last session:"} <span className="text-muted">{[lastSession.actorName, lastSession.machine, ago(lastSession.startedAt)].filter(Boolean).join(" · ")}</span></p>;
  const patch = (body: Record<string, string | null>) =>
    change.run(async () => {
      await api(`work/${id}`, { method: "PATCH", body });
      await refresh();
    });
  // Covers a session that changed on this page while the dialog was open. The page can be 15 seconds behind, and the
  // server takes over from whichever session is open by then.
  const claim = (agreed?: Session) =>
    change.run(async () => {
      await api(`work/${id}/claim`, { method: "POST", body: { machine: "web app", takeover: agreed !== undefined && agreed.id === lastSession?.id } });
      await refresh();
    });
  const isBusy = change.busy || isChanging || isBehind;
  const columns = boardColumns(me.teams.filter(({ id }) => id === item.teamId), me.columns);
  const column = columnOn(item, columns);
  const chooseRepo = (repoId: string) => {
    const to = me.repos.find((one) => one.id === repoId) ?? null;
    const warning = repoWarning(item, to);
    if (warning) setMoving({ title: to ? `Move to ${to.name}?` : "Take it out of its repo?", says: warning, action: "Change repo", body: { repoId: to?.id ?? null } });
    else void patch({ repoId: repoId || null });
  };
  // Each move uses up a number, and arrow keys change a select at once.
  const chooseTeam = (team: string) =>
    setMoving({
      title: `Move to ${me.teams.find(({ id }) => id === team)!.name}?`,
      says: `It gets a new number there. ${item.number ?? "Its old number"} still opens it.`,
      action: "Move ticket",
      body: { team },
    });
  const saveBody = async (body: string) => {
    setSavingBody((n) => n + 1);
    try {
      await api(`work/${id}`, { method: "PATCH", body: { body } });
    } finally {
      setSavingBody((n) => n - 1);
    }
  };

  return (
    <>
      <PageHead
        title={item.title}
        number={item.number}
        inPanel={inPanel}
        note={
          <>
            <span className="flex flex-wrap gap-x-2 gap-y-1">
              {repo && <><Link to={`/app/repos/${repo.slug}`} className="min-w-0 break-words hover:text-fg">{repo.name}</Link><span aria-hidden>·</span></>}
              <span>{capitalize(item.type)}</span>
              {repo?.repoUrl && <><span aria-hidden>·</span><a href={branch ? `${repo.repoUrl.replace(/\/$/, "")}/tree/${branch}` : repo.repoUrl} target="_blank" rel="noreferrer" className="min-w-0 break-words hover:text-fg">{branch ? `Branch ${branch}` : "Open repo"}</a></>}
              {merged && <><span aria-hidden>·</span>{item.mergedUrl ? <a href={item.mergedUrl} target="_blank" rel="noreferrer" className="hover:text-fg">{merged}</a> : <span>{merged}</span>}</>}
            </span>
            {item.follows && <span className="mt-1 block break-words">From: <Link to={workPath(item.follows)} onClick={opens(item.follows)} className="text-fg underline underline-offset-4"><Named item={item.follows} /></Link></span>}
          </>
        }
      />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      <ErrorNote message={change.error} className="mb-6" />
      <div className="grid items-start gap-6 page-lg:grid-cols-[minmax(0,1fr)_280px] page-lg:gap-8">
        <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 page-lg:order-2">
          <Panel>
            <div className="grid grid-cols-2 gap-4 page-lg:grid-cols-1">
              {held && holder}
              {canStart && <StartWithClaude prompt={startPrompt(item, repo?.repoUrl, window.location.origin)} changedAt={changedAt} />}
              <Button size="large" kind={canStart ? "quiet" : "main"} className="col-span-full" disabled={change.busy} onClick={(event) => { if (!tooSoonAfterChange(event, changedAt.current)) held ? setTakingOver(held) : void claim(); }}>{held ? "Take over" : latestHandoff ? "Resume" : "Claim"}</Button>
              {!held && holder}
              <Field label="Column">
                <Select disabled={isBusy} value={column?.id} onChange={(event) => void patch(columnChange(item, columns.find(({ id }) => id === event.target.value)!))}>
                  {columns.filter((one) => !one.off || one === column).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </Select>
              </Field>
              <Field label="Priority">
                <Select disabled={isBusy} value={item.priority || "medium"} onChange={(event) => void patch({ priority: event.target.value })}>
                  {PRIORITIES.map((priority) => <option key={priority} value={priority}>{capitalize(priority)}</option>)}
                </Select>
              </Field>
              {me.teams.length > 1 && item.teamId && (
                <Field label="Team">
                  <Select disabled={isBusy} value={item.teamId} onChange={(event) => chooseTeam(event.target.value)}>
                    {me.teams.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </Select>
                </Field>
              )}
              {(me.repos.length > 0 || repo) && (
                <Field label="Repo">
                  <Select disabled={isBusy} value={item.repoId || ""} onChange={(event) => chooseRepo(event.target.value)}>
                    <option value="">No repo</option>
                    {repo && !me.repos.some(({ id }) => id === repo.id) && <option value={repo.id}>{repo.name}</option>}
                    {me.repos.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </Select>
                </Field>
              )}
              <div className="col-span-full">
                <Field label="Assignee">
                  <Select disabled={isBusy} value={item.assigneeId || ""} onChange={(event) => void patch({ assigneeId: event.target.value || null })}>
                    <option value="">Unassigned</option>
                    {me.members.map((member) => member.user && <option key={member.id} value={member.user.id}>{member.user.name}</option>)}
                  </Select>
                </Field>
              </div>
            </div>
          </Panel>
          <div className="hidden page-lg:block"><Rules data={data} /></div>
        </aside>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
          {stillOpen && <p className="text-sm break-words text-muted">{stillOpen}</p>}
          <ReleaseQuestion item={item} repo={repo} />
          <ProofPanel item={item} checks={data.checks} handoff={latestHandoff} />
          {latestHandoff && <HandoffCard handoff={latestHandoff} latest />}
          <Details key={item.id} item={item} save={saveBody} />
          {!!followUps.length && (
            <Panel title="Follow-ups">
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-1 text-sm">
                {followUps.map((entry) => (
                  <li key={entry.id}>
                    <Link to={workPath(entry)} onClick={opens(entry)} className="-mx-2 flex min-h-9 items-center justify-between gap-4 rounded-lg px-2 py-1.5 hover:bg-raised">
                      <span className="min-w-0 break-words"><Named item={entry} /></span>
                      <span className="text-muted"><Status status={entry.status} /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Comments data={data} />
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
          <div className="page-lg:hidden"><Rules data={data} /></div>
        </div>
      </div>
      {moving && (
        <Dialog title={moving.title} onClose={() => setMoving(null)}>
          <p className="text-sm leading-relaxed text-muted">{moving.says}</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button kind="quiet" onClick={() => setMoving(null)}>Cancel</Button>
            <Button onClick={() => { setMoving(null); void patch(moving.body); }}>{moving.action}</Button>
          </div>
        </Dialog>
      )}
      {takingOver && (
        <Dialog title="Take over this work?" onClose={() => setTakingOver(null)}>
          <p className="text-sm leading-relaxed text-muted">{takingOver.actorName} is still working on this{takingOver.machine ? ` on ${takingOver.machine}` : ""}. Take over only if that session is gone. {siteName} will continue from its last commit.</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button kind="quiet" onClick={() => setTakingOver(null)}>Cancel</Button>
            <Button onClick={() => { setTakingOver(null); void claim(takingOver); }}>Take over</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

type Releases = NonNullable<Repo["mergeReleases"]>;

/** Stays on the page after the answer, to say what happens next. */
function ReleaseQuestion({ item, repo }: { item: WorkItem; repo: Repo | null }) {
  const [answer, setAnswer] = useState<Releases | null>(null);
  const saved = repo?.mergeReleases ?? null;
  const [shown, setShown] = useState(saved);
  const line = useRef<HTMLParagraphElement>(null);
  // Compared only when it changes: right after the answer, the page still has the repo from before it.
  if (saved !== shown) {
    setShown(saved);
    if (saved !== answer) setAnswer(null); // A teammate answered something else.
  }
  useLayoutEffect(() => {
    // Focus that was in the question is on the body now that it's gone. Anywhere else, the person has moved on.
    if (answer) {
      if (document.activeElement === document.body) line.current?.focus();
    } else if (document.activeElement === line.current) passFocusTo(headingOf(line.current));
  }, [answer]);
  const asking = asksAboutReleases(item, repo);
  return (
    <div className={asking || answer ? "min-w-0" : "hidden"}>
      {repo && asking && !answer && <AskAboutReleases slug={repo.slug} onAnswer={setAnswer} />}
      <p ref={line} role="status" tabIndex={-1} className="text-sm text-muted">{repo && answer && releaseNote(answer, item, repo)}</p>
    </div>
  );
}

/**
 * Opens Claude with a message about this ticket. It must not claim the ticket: the agent does, and would be refused.
 * The clicks stop here because Google's tag, listening on the document, records the address of every outside link pressed,
 * and this one holds the ticket's title.
 */
function StartWithClaude({ prompt, changedAt }: { prompt: string; changedAt: RefObject<number> }) {
  const box = useRef<HTMLDivElement>(null);
  useFocusLeaves(box); // A merge can release the ticket, and then it can't be started.
  return (
    <div ref={box} className="col-span-full grid gap-2">
      <a href={claudeLink(prompt)} target="_blank" rel="noreferrer" onClick={(event) => { event.stopPropagation(); if (tooSoonAfterChange(event, changedAt.current)) event.preventDefault(); else track("start_from_ticket", { how: "claude" }); }} onAuxClick={(event) => event.stopPropagation()} className={buttonClass("main", "large")}>Start with Claude</a>
      <div className="flex justify-center">
        <CopyButton text={prompt} label="Copy prompt" failedLabel="Couldn't copy" onCopied={() => track("start_from_ticket", { how: "copy" })} />
      </div>
      <p className="text-[13px] leading-relaxed text-faint">To run it on your computer, choose the computer in Claude before you send. <a href="/docs#start-from-phone" target="_blank" rel="noreferrer" className="text-muted underline underline-offset-4">How to set this up</a></p>
    </div>
  );
}

function AskAboutReleases({ slug, onAnswer }: { slug: string; onAnswer: (answer: Releases) => void }) {
  const { me, refresh } = useWorkspace();
  const { run, busy, error } = useAction();
  const buttons = useRef<HTMLDivElement>(null);
  const answered = useRef(false);
  useFocusLeaves(buttons, answered); // A teammate's answer takes the question away.
  const send = (mergeReleases: Releases) => {
    if (busy) return;
    void run(async () => {
      await api(`repos/${slug}`, { method: "PATCH", workspaceId: me.workspace.id, body: { mergeReleases } });
      answered.current = true;
      onAnswer(mergeReleases);
      await refresh();
    });
  };
  return (
    <Panel>
      <h2 className="text-sm font-medium">Does merging to main release this repo?</h2>
      <p className="mt-1 text-[13px] text-muted">You can change this under Edit on the repo's page.</p>
      <div ref={buttons} className="mt-4 flex flex-wrap gap-2">
        <Button className={dimmed} aria-disabled={busy} onClick={() => send("yes")}>Yes, release merged tickets</Button>
        <Button kind="quiet" className={dimmed} aria-disabled={busy} onClick={() => send("no")}>No</Button>
      </div>
      <ErrorNote message={error} className="mt-3" />
    </Panel>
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

/** For text that is still being saved when the person goes on to something else. `about` is the text, for the message. */
function useAfterLeaving(about: string) {
  const { refresh } = useWorkspace();
  const say = useMessage();
  const hasLeft = useRef(false);
  useEffect(() => () => void (hasLeft.current = true), []);
  const inFull = (what: string, why: string) => `${what} The text is still in its box there. ${why}`.trim();
  return {
    hasLeft,
    /** What shows the ticket by now can have loaded it before this was saved. */
    onSaved: () => {
      say(isSavedNow(about));
      if (hasLeft.current) void refresh();
    },
    /** `what` didn't work, and its box isn't there any more to say so. */
    onFailed: (what: string, why: string) => say(notSaved(about, inFull(what, why))),
    /** The message can still be on screen, and the reason has changed. */
    correct: (what: string, why: string) => say(stillNotSaved(about, inFull(what, why))),
    /** The message isn't true any more. */
    takeBack: () => say(isSavedNow(about)),
  };
}

/** Saves when the person leaves it, or the ticket. */
function Details({ item, save }: { item: WorkItem; save: (text: string) => Promise<unknown> }) {
  const edit = useMemo(() => editOf(item.id), [item.id]);
  const now = useSyncExternalStore(onEdit, edit.get);
  const { onSaved, onFailed, correct, takeBack } = useAfterLeaving(`details ${item.id}`);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const presses = useRef<ReturnType<typeof watchPresses>>(undefined);
  const what = `The details of ${item.number ?? item.title} aren't saved.`;
  const page = { save, onSaved, onFailed: (why: string) => onFailed(what, why), onFine: takeBack };
  const latest = useRef(page);
  latest.current = page;
  useLayoutEffect(() => {
    edit.open(item.body);
    presses.current = watchPresses(window);
    return () => {
      presses.current!.stop();
      edit.close(latest.current);
    };
  }, []);
  useLayoutEffect(() => edit.arrived(item.body), [item.body]);
  const why = whyNot(now);
  const isFine = why === null;
  const isCompared = now !== null && showsSaved(now);
  useEffect(() => (why === null ? takeBack() : correct(what, why)), [why]);
  const isIn = (element: EventTarget | null) => element instanceof Node && box.current!.contains(element);
  // What had the focus in the note can be gone. The note itself takes it, as a next Enter shouldn't save over what is new in it.
  useLayoutEffect(() => {
    if (now?.isFocused && document.activeElement === document.body) (isFine ? field : note).current!.focus({ preventScroll: true });
  }, [isFine, isCompared]);
  /** Going to the note isn't leaving: there the person chooses what happens to the text. Nor is another window, while there is a note. */
  const onBlur = ({ relatedTarget }: FocusEvent) => {
    if (isIn(relatedTarget)) return;
    if (document.hasFocus()) presses.current!.after(() => !isIn(document.activeElement) && edit.leave(latest.current));
    else if (isFine) edit.leave(page);
  };
  /** The buttons go once one is pressed. */
  const choose = (what: () => void) => {
    field.current?.focus();
    what();
  };
  return (
    <div ref={box} onFocus={() => edit.focus(item.body)} onBlur={onBlur} className="grid gap-1.5">
      <label className="grid gap-1.5 text-sm text-muted">
        <span className="flex justify-between gap-3">Details<span role="status" className="text-faint">{now?.isSending ? "Saving…" : now?.isSaved ? "Saved" : ""}</span></span>
        <Textarea
          ref={field}
          value={now?.text ?? item.body}
          placeholder="What needs to happen, and how you'll know it's done"
          onChange={(event) => edit.type(event.target.value, item.body)}
        />
      </label>
      {now && !isFine && (
        // A press anywhere in it keeps focus here. Safari doesn't give any to a button, so those leave it in the box.
        <div ref={note} role="alert" tabIndex={-1} className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-bad/40 px-3.5 py-2.5 text-sm outline-none">
          <p className="break-words text-bad">This text isn't saved. {why}</p>
          {isCompared && (
            <div>
              <p className="text-faint">Saved now:</p>
              <p tabIndex={0} className="mt-1 max-h-40 overflow-y-auto break-words whitespace-pre-wrap text-muted">{now.server || "Nothing"}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-2" onMouseDown={(event) => event.preventDefault()}>
            {/* By its key, so that a press on "Try again" doesn't end on "Save mine". */}
            <Button key={String(isCompared)} kind="quiet" className="max-md:min-h-11" onClick={() => choose(() => edit.tryAgain(page))}>{isCompared ? "Save mine" : "Try again"}</Button>
            <Button kind="quiet" className="max-md:min-h-11" onClick={() => choose(edit.useSaved)}>Use the saved text</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Comments({ data }: { data: WorkData }) {
  const { item } = data;
  const { refresh } = useWorkspace();
  const draft = draftOf(item.id);
  const comment = useSyncExternalStore(onDraft, draft.get);
  const isSending = useSyncExternalStore(onDraft, draft.isSending);
  const { run, error } = useAction();
  const { hasLeft, onFailed, takeBack } = useAfterLeaving(`comment ${item.id}`);
  const isEmpty = !comment;
  useEffect(() => {
    if (isEmpty) takeBack();
  }, [isEmpty]);
  const send = async () => {
    try {
      const isSent = await draft.send((body) => api(`work/${item.id}/comments`, { method: "POST", body: { body } }));
      if (!isSent) return;
      takeBack();
      await refresh();
    } catch (cause) {
      if (hasLeft.current) onFailed(`Your comment on ${item.number ?? item.title} wasn't sent.`, cause instanceof Error ? cause.message : "");
      throw cause;
    }
  };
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
        onSubmit={(event) => {
          event.preventDefault();
          void run(send);
        }}
      >
        <Input aria-label="Comment" value={comment} onChange={(event) => draft.set(event.target.value)} placeholder="Add a comment" className="min-w-0" />
        <Button type="submit" kind="quiet" disabled={isSending} className="min-h-10">Send</Button>
      </form>
      <ErrorNote message={error} className="mt-3" />
    </Panel>
  );
}

const blank = { summary: "", nextAction: "", resumeInstructions: "", done: "", remaining: "", filesTouched: "", decisions: "", blockers: "", gitBranch: "", gitCommit: "" };

function LeaveHandoff({ id }: { id: string }) {
  const [writing, setWriting] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button kind="quiet" onClick={() => { setWriting(true); setSaved(false); }}>Leave a handoff</Button>
      <p role="status" className="text-sm text-muted">{saved && "Saved. The next agent starts from it."}</p>
      {writing && <HandoffDialog id={id} onSaved={() => setSaved(true)} onClose={() => setWriting(false)} />}
    </div>
  );
}

function HandoffDialog({ id, onSaved, onClose }: { id: string; onSaved: () => void; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const [handoff, setHandoff] = useState(blank);
  const field = (name: keyof typeof blank) => ({
    value: handoff[name],
    onChange: (event: { target: { value: string } }) => setHandoff({ ...handoff, [name]: event.target.value }),
  });
  return (
    <FormDialog
      title="Leave a handoff"
      action="Save handoff"
      onClose={onClose}
      save={async () => {
        const { done, remaining, filesTouched, decisions, blockers, ...text } = handoff;
        const body = {
          ...text,
          done: splitList(done),
          remaining: splitList(remaining),
          filesTouched: splitList(filesTouched),
          decisions: splitList(decisions),
          blockers: splitList(blockers),
        };
        await api(`work/${id}/handoff`, { method: "POST", body });
        await refresh();
        onSaved();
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
    </FormDialog>
  );
}
