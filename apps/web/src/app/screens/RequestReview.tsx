// The board's owners read what came in and publish, merge, decline or build it. A request's text comes from strangers,
// so it is only ever shown as plain text.
import { REQUEST_LIMITS } from "@relay/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button";
import { Field, Input, Select, Textarea } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import type { ReviewAction, ReviewRequest } from "../../lib/request-review";
import { api, ApiError, useApi, useWorkspace } from "../api";
import FormDialog from "../FormDialog";
import { capitalize, changedFields, mergeTargets, reviewActions, shownTicket } from "../logic";
import { passFocusTo } from "../parts";
import { emptyClass, focusAfterSave, RequestCard, useStatusAfter, workspaceCount } from "../RequestCard";

type Action = ReviewAction["action"];
const labels: Record<Action, string> = {
  publish: "Publish",
  build: "Build",
  merge: "Merge into…",
  decline: "Decline",
  reopen: "Reopen",
  edit: "Edit",
  unpublish: "Unpublish",
};
const counted = ["new", "open", "planned", "shipped", "declined"];
const note = "text-sm leading-relaxed break-words text-muted";
const small = "text-[13px] break-words text-faint";
const link = "text-fg underline underline-offset-4";

/** The first two of a card's examples or answers. The rest open on request. */
function FirstTwo({ items, what }: { items: ReactNode[]; what: string }) {
  const list = (from: number, to?: number) => (
    <ul className="grid gap-2">
      {items.slice(from, to).map((item, n) => <li key={n} className="min-w-0">{item}</li>)}
    </ul>
  );
  return (
    <div className="mt-3 grid gap-2 border-t border-line pt-3">
      {list(0, 2)}
      {items.length > 2 && (
        <details>
          <summary className="min-h-9 cursor-pointer py-1.5 text-[13px] text-muted hover:text-fg">
            {items.length - 2} more<span className="sr-only"> {what}</span>
          </summary>
          {list(2)}
        </details>
      )}
    </div>
  );
}

type CardProps = {
  request: ReviewRequest;
  /** What the last save here has to say. */
  saved: string;
  onAct: (action: Action, card: Element | null) => void;
};

function ReviewCard({ request, saved, onAct }: CardProps) {
  const { id, title, problem, votes, reports, status, reason, ticketId, uncounted, examples, answers } = request;
  const now = answers.filter((one) => !one.earlier);
  const helped = now.filter((one) => one.helped).length;
  const older = reports - examples.length;
  return (
    <div id={`request-${id}`} className="min-w-0 scroll-mt-20">
      <RequestCard title={title} problem={problem} votes={votes} reports={reports}>
        {reason && <p className={`mt-1.5 ${note}`}>Why it was declined: {reason}</p>}
        {!!examples.length && (
          <FirstTwo
            what={`examples for ${title}`}
            items={examples.map((one) => (
              <>
                <p className={`whitespace-pre-wrap ${note}`}>{one.example}</p>
                {one.agent && <p className={small}>{one.agent}</p>}
              </>
            ))}
          />
        )}
        {older > 0 && <p className={`mt-2 ${small}`}>{older} older {older === 1 ? "report isn't" : "reports aren't"} shown.</p>}
        {!!answers.length && (
          <FirstTwo
            what={`answers about ${title}`}
            items={answers.map((one) => (
              <>
                {one.note && <p className={`whitespace-pre-wrap ${note}`}>{one.note}</p>}
                <p className={small}>{[one.helped ? "Helped" : "Didn't help", one.agent, one.earlier && "about an earlier release"].filter(Boolean).join(" · ")}</p>
              </>
            ))}
          />
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className={`min-w-0 ${small}`}>
            {capitalize(status)}
            {now.length > 0 && ` · ${helped} helped, ${now.length - helped} didn't`}
            {uncounted > 0 && ` · ${uncounted} more from ${uncounted === 1 ? "a new workspace" : "new workspaces"}`}
            {ticketId && <> · <Link to={`/app/work/${ticketId}`} aria-label={`Open the ticket for ${title}`} className={link}>Open the ticket</Link></>}
          </p>
          <div className="flex flex-wrap gap-2">
            {reviewActions(request).map((action) => (
              <Button key={action} kind="quiet" aria-label={`${labels[action].replace("…", "")}: ${title}`} onClick={(event) => onAct(action, event.currentTarget.closest("article"))}>
                {labels[action]}
              </Button>
            ))}
          </div>
        </div>
        {/* Always on the page, so that a screen reader hears it when it fills. */}
        <p role="status" className={saved ? "mt-3 text-sm text-muted" : undefined}>{saved}</p>
      </RequestCard>
    </div>
  );
}

type Text = { title: string; problem: string };
const textOf = ({ title, problem }: ReviewRequest): Text => ({ title, problem });

/** The request's title and problem, to edit, with what was sent beside whatever differs from it. */
function RequestText({ request, text, onChange }: { request: ReviewRequest; text: Text; onChange: (text: Text) => void }) {
  return (
    <>
      <div className="grid gap-1.5">
        <Field label="Title">
          <Input required maxLength={REQUEST_LIMITS.title} value={text.title} onChange={(event) => onChange({ ...text, title: event.target.value })} />
        </Field>
        {text.title !== request.originalTitle && <p className={small}>Sent as: {request.originalTitle}</p>}
      </div>
      <div className="grid gap-1.5">
        <Field label="Problem">
          <Textarea required maxLength={REQUEST_LIMITS.problem} value={text.problem} onChange={(event) => onChange({ ...text, problem: event.target.value })} />
        </Field>
        {text.problem !== request.originalProblem && <p className={`whitespace-pre-wrap ${small}`}>Sent as: {request.originalProblem}</p>}
      </div>
      <p className={small}>Other customers can read a published title and problem. Leave out names, links and code.</p>
    </>
  );
}

type DialogProps = {
  request: ReviewRequest;
  send: (body: ReviewAction, message: string) => Promise<unknown>;
  onClose: () => void;
};

function TextDialog({ action, request, send, onClose }: DialogProps & { action: "publish" | "edit" }) {
  const [text, setText] = useState(() => textOf(request));
  return (
    <FormDialog
      title={`${labels[action]} ${request.title}`}
      action={action === "publish" ? "Publish" : "Save"}
      onClose={onClose}
      // Only what changed, so that an untouched field never overwrites another reviewer's edit.
      save={() => send({ action, ...changedFields(textOf(request), text) }, action === "publish" ? "Published." : "Saved.")}
    >
      <RequestText request={request} text={text} onChange={setText} />
    </FormDialog>
  );
}

function MergeDialog({ request, list, send, onClose }: DialogProps & { list: ReviewRequest[] }) {
  const [query, setQuery] = useState("");
  const [into, setInto] = useState("");
  const targets = mergeTargets(list, request.id, query);
  return (
    <FormDialog
      title={`Merge ${request.title} into another`}
      action="Merge"
      onClose={onClose}
      save={async () => {
        const target = targets.find((one) => one.id === into);
        if (!target) throw new Error("Choose the request to merge into.");
        await send({ action: "merge", into }, `Merged into ${target.title}.`);
      }}
    >
      <p className={note}>Its votes move to the one you choose, and its sender is pointed there. You can't undo this.</p>
      <Field label="Search Open and Planned requests by title">
        <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </Field>
      {targets.length ? (
        <fieldset className="max-h-60 min-w-0 overflow-y-auto">
          <legend className="sr-only">Merge into</legend>
          {targets.map((one) => (
            <label key={one.id} className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-raised">
              <input type="radio" name="into" checked={into === one.id} onChange={() => setInto(one.id)} />
              <span className="min-w-0">
                <span className="block text-sm break-words">{one.title}</span>
                <span className={`block ${small}`}>{capitalize(one.status)} · {workspaceCount(one.votes)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : <p className={small}>No Open or Planned request matches.</p>}
    </FormDialog>
  );
}

function DeclineDialog({ request, send, onClose }: DialogProps) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog title={`Decline ${request.title}`} action="Decline" onClose={onClose} save={() => send({ action: "decline", reason }, "Declined.")}>
      <p className={note}>
        {request.publishedBefore ? "Everyone can see this request, and will see your reason." : "Only the workspace that sent it will see your reason."}
      </p>
      <Field label="Reason">
        <Textarea required maxLength={REQUEST_LIMITS.reason} value={reason} onChange={(event) => setReason(event.target.value)} />
      </Field>
    </FormDialog>
  );
}

type Ticket = { title: string; body: string };

function BuildDialog({ request, send, onClose }: DialogProps) {
  const { me } = useWorkspace();
  const key = `versolle.requestProject.${me.workspace.id}`;
  const draft = useApi<Ticket>(`requests/${request.id}/draft`);
  const [text, setText] = useState(() => textOf(request));
  const [typed, setTyped] = useState<Partial<Ticket>>({});
  const [chosen, setChosen] = useState(() => localStorage.getItem(key));
  const ticket = draft.data && shownTicket(draft.data, textOf(request), text, typed);
  // The last one may be gone since.
  const projectId = (me.projects.find((project) => project.id === chosen) ?? me.projects[0])?.id;
  return (
    <FormDialog
      title={`Build ${request.title}`}
      action={ticket && projectId ? "Build" : null}
      onClose={onClose}
      save={async () => {
        // Enter in a field submits even without the button.
        if (!ticket || !projectId) throw new Error("The ticket isn't ready to be made yet.");
        await send({ action: "build", projectId, ...changedFields(textOf(request), text), ticketTitle: ticket.title, ticketBody: ticket.body }, "Ticket made.");
        localStorage.setItem(key, projectId);
      }}
    >
      <RequestText request={request} text={text} onChange={setText} />
      <ErrorNote message={draft.error?.message} retry={draft.reload} />
      {!ticket && !draft.error && <Loading what="the ticket" />}
      {ticket && (
        <>
          <Field label="Ticket title">
            <Input required value={ticket.title} onChange={(event) => setTyped({ ...typed, title: event.target.value })} />
          </Field>
          <Field label="Ticket text">
            <Textarea required className="min-h-40" value={ticket.body} onChange={(event) => setTyped({ ...typed, body: event.target.value })} />
          </Field>
          <p className={small}>A ticket field follows your edits to the request until you type in it.</p>
        </>
      )}
      {projectId ? (
        <Field label="Project">
          <Select value={projectId} onChange={(event) => setChosen(event.target.value)}>
            {me.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
        </Field>
      ) : <p className={note}>There's no project for the ticket yet. Make one with New project on Home.</p>}
    </FormDialog>
  );
}

function ReviewDialog({ action, list, ...props }: DialogProps & { action: Action; list: ReviewRequest[] }) {
  const { request, send, onClose } = props;
  const { title, ticketId } = request;
  switch (action) {
    case "publish":
    case "edit":
      return <TextDialog action={action} {...props} />;
    case "merge":
      return <MergeDialog list={list} {...props} />;
    case "decline":
      return <DeclineDialog {...props} />;
    case "build":
      return <BuildDialog {...props} />;
    case "unpublish":
      return (
        <FormDialog title={`Unpublish ${title}?`} action="Unpublish" onClose={onClose} save={() => send({ action }, "Unpublished.")}>
          <p className={note}>It goes back to New. Other workspaces that backed it see "no longer shown" in its place.</p>
          {ticketId && (
            <p className={note}>
              Its ticket stays. Check the ticket's text too. <Link to={`/app/work/${ticketId}`} className={link}>Open the ticket</Link>
            </p>
          )}
        </FormDialog>
      );
    case "reopen":
      return (
        <FormDialog title={`Reopen ${title}?`} action="Reopen" onClose={onClose} save={() => send({ action }, "Reopened.")}>
          <p className={note}>It goes back to Open and loses its link to the ticket. Its votes and answers stay.</p>
        </FormDialog>
      );
  }
}

type Asking = { action: Action; request: ReviewRequest; card: Element | null };

/** Everything the reviewers can act on, those waiting for them first. */
export default function RequestReview() {
  const { refresh } = useWorkspace();
  const { data, error, reload } = useApi<ReviewRequest[]>("requests/review");
  const [asking, setAsking] = useState<Asking | null>(null);
  const [savedId, setSavedId] = useState("");
  const [saved, setSaved] = useStatusAfter(asking !== null);
  // A ticket's text links to one request. It is shown once, not again after each reload.
  const wanted = useSearchParams()[0].get("id");
  const arrived = useRef(false);
  const loaded = Boolean(data);
  useEffect(() => {
    if (!loaded || arrived.current) return;
    arrived.current = true;
    const card = document.getElementById(`request-${wanted}`);
    const heading = card?.querySelector("h2");
    if (!heading) return;
    passFocusTo(null, [heading]);
    // After focus has moved, and at once: the page's smooth scrolling gets cut short.
    setTimeout(() => card!.scrollIntoView({ block: "start", behavior: "instant" }));
  }, [loaded]);

  const send = async ({ request, card }: Asking, body: ReviewAction, message: string) => {
    try {
      await api(`requests/${request.id}/review`, { method: "POST", body });
    } catch (refusal) {
      // The list behind the dialog is out of date and would offer the same button again. Not waited for, and a failed
      // load shows on the page, so the dialog says why at once. Not when signed out: loading then goes to sign-in, and
      // what was typed would be lost.
      if (!(refusal instanceof ApiError && refusal.status === 401)) void reload();
      throw refusal;
    }
    setSavedId(request.id);
    setSaved(message);
    await reload();
    // The menu counts what waits for review.
    await refresh();
    focusAfterSave(card);
    // A card can move down the list when its status changes, out of sight.
    setTimeout(() => document.activeElement?.scrollIntoView({ block: "nearest", behavior: "instant" }));
  };
  const numbers = counted
    .map((status) => ({ status, n: data?.filter((one) => one.status === status).length ?? 0 }))
    .filter((one) => one.n > 0);

  return (
    <div className="grid gap-4">
      <ErrorNote message={error?.message} retry={reload} />
      {!data && !error && <Loading what="requests" />}
      {data && !data.length && <p className={emptyClass}>Nothing to review yet.</p>}
      {!!numbers.length && <p className="text-[13px] text-faint">{numbers.map((one) => `${capitalize(one.status)} ${one.n}`).join(" · ")}</p>}
      {/* For a card that left the list, as a merged one does. */}
      <p role="status" className="text-sm text-muted empty:sr-only">{data?.some((one) => one.id === savedId) ? "" : saved}</p>
      {data?.map((request) => (
        <ReviewCard
          key={request.id}
          request={request}
          saved={savedId === request.id ? saved : ""}
          onAct={(action, card) => setAsking({ action, request, card })}
        />
      ))}
      {asking && (
        <ReviewDialog
          key={`${asking.action} ${asking.request.id}`}
          action={asking.action}
          request={asking.request}
          list={data ?? []}
          send={(body, message) => send(asking, body, message)}
          onClose={() => {
            setAsking(null);
            // After a refusal, the button that opened the dialog may be gone. Focus then goes to its card.
            setTimeout(() => document.activeElement === document.body && focusAfterSave(asking.card));
          }}
        />
      )}
    </div>
  );
}
