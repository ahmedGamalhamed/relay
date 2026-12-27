import { REQUEST_LIMITS } from "@relay/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Button, dimmed } from "../../components/ui/Button";
import { Field, Input, Textarea } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import type { PublicRequest, YourRequest } from "../../lib/requests";
import { api, useAction, useApi, useWorkspace } from "../api";
import FormDialog from "../FormDialog";
import { ago, capitalize } from "../logic";
import { Missing, PageHead, passFocusTo } from "../parts";

const tabNames = { open: "Open", planned: "Planned", shipped: "Shipped", yours: "Yours" };
const tabs = Object.keys(tabNames) as (keyof typeof tabNames)[];
const emptyTabs = {
  open: "No requests yet. Your agents send one when Versolle gets in their way.",
  planned: "Nothing planned yet.",
  shipped: "Nothing shipped yet.",
};
const WAITS = "Saved. Your vote counts once this workspace is 7 days old and has left 3 handoffs.";

const empty = "rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint";

type Page = { requests: PublicRequest[]; more?: number };

/** One request as a card. What can be done with it goes inside. */
export function RequestCard({ title, problem, votes, children }: { title: string; problem?: string; votes?: number; children?: ReactNode }) {
  return (
    <article className="min-w-0 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {/* Takes focus when what had it leaves the card. */}
        <h2 tabIndex={-1} className="min-w-0 text-sm font-medium break-words">{title}</h2>
        {votes !== undefined && <span className="text-[13px] text-faint">{votes} {votes === 1 ? "workspace" : "workspaces"}</span>}
      </div>
      {problem && <p className="mt-1.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-muted">{problem}</p>}
      {children}
    </article>
  );
}

/**
 * For after a save that may take away the button that was pressed. Focus goes to the card's heading, or to the screen's
 * when the card went too. A timeout, so that the dialog has closed by then: nothing behind an open one takes focus.
 */
function focusAfterSave(inside: Element | null) {
  const heading = inside?.closest("article")?.querySelector("h2");
  setTimeout(() => passFocusTo(document.querySelector("h1"), heading ? [heading] : []));
}

/**
 * What a save in a dialog has to say. It fills the status line only once the dialog has closed: everything behind an
 * open one is inert, so a screen reader wouldn't hear it.
 */
function useStatusAfter(dialogOpen: boolean) {
  const [next, setNext] = useState("");
  const [shown, setShown] = useState("");
  useEffect(() => {
    // Emptied meanwhile, so that the same words are heard again.
    if (dialogOpen) return setShown("");
    const timer = setTimeout(() => setShown(next));
    return () => clearTimeout(timer);
  }, [dialogOpen, next]);
  return [shown, setNext] as const;
}

type ActionsProps = {
  request: PublicRequest;
  /** Undefined until it's known, so that nobody is asked twice. */
  answered: boolean | undefined;
  reload: () => Promise<unknown>;
  /** More buttons for the same row. */
  children?: ReactNode;
};

/** A request's status, and voting on it or saying whether it helped. */
function Actions({ request, answered, reload, children }: ActionsProps) {
  const { id, title, status, voted, reason } = request;
  const [asking, setAsking] = useState<"vote" | "no" | null>(null);
  const [text, setText] = useState("");
  const [saved, setSaved] = useStatusAfter(asking !== null);
  const row = useRef<HTMLDivElement>(null);
  const yes = useAction();
  const ask = status === "shipped" && voted && answered === false;
  const open = (which: "vote" | "no") => {
    setText("");
    setAsking(which);
  };
  const answer = async (helped: boolean, note?: string) => {
    await api(`requests/${id}/answer`, { method: "POST", body: { helped, note } });
    await reload();
    focusAfterSave(row.current);
  };
  return (
    <div ref={row}>
      {reason && <p className="mt-1.5 text-sm break-words text-muted">Why it was declined: {reason}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-[13px] text-faint">
          {capitalize(status)}{voted && " · Your workspace backed this"}{ask && ". Did it help?"}
        </p>
        <div className="flex flex-wrap gap-2">
          {ask && (
            <>
              {/* aria-disabled keeps focus on the button when the save fails. */}
              <Button kind="quiet" className={dimmed} aria-disabled={yes.busy} aria-label={`Yes, ${title} helped`} onClick={() => !yes.busy && yes.run(() => answer(true))}>Yes</Button>
              <Button kind="quiet" className={dimmed} aria-disabled={yes.busy} aria-label={`No, ${title} didn't help`} onClick={() => !yes.busy && open("no")}>No</Button>
            </>
          )}
          {!voted && status !== "shipped" && status !== "declined" && (
            <Button kind="quiet" aria-label={`Vote for ${title}`} onClick={() => open("vote")}>Vote</Button>
          )}
          {children}
        </div>
      </div>
      {/* Always on the page, so that a screen reader hears it when it fills. */}
      <p role="status" className={saved ? "mt-3 text-sm text-muted" : undefined}>{saved}</p>
      <ErrorNote message={yes.error} className="mt-3" />
      {asking === "vote" && (
        <FormDialog
          title={`Vote for ${title}`}
          action="Vote"
          onClose={() => setAsking(null)}
          save={async () => {
            const { counts } = await api<{ counts: boolean }>(`requests/${id}/vote`, { method: "POST", body: { example: text } });
            setSaved(counts ? "" : WAITS);
            await reload();
            focusAfterSave(row.current);
          }}
        >
          <Field label="What were you doing when you needed this?">
            <Textarea required maxLength={REQUEST_LIMITS.example} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
        </FormDialog>
      )}
      {asking === "no" && (
        <FormDialog title="It didn't help" action="Send" onClose={() => setAsking(null)} save={() => answer(false, text)}>
          <Field label="What is still missing?">
            <Textarea required maxLength={REQUEST_LIMITS.note} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
        </FormDialog>
      )}
    </div>
  );
}

type StatusPageProps = {
  status: keyof typeof emptyTabs;
  offset: number;
  yours: { data: YourRequest[] | null; reload: () => Promise<unknown> };
  /** Set on the last page shown. */
  onMore?: () => void;
};

/** Twenty of one status. Each page loads itself, so the ones above stay while the next one comes. */
function StatusPage({ status, offset, yours, onMore }: StatusPageProps) {
  const { data, error, reload } = useApi<Page>(`requests?status=${status}${offset ? `&offset=${offset}` : ""}`);
  const list = useRef<HTMLDivElement>(null);
  const loaded = Boolean(data);
  // "Show more" is gone once pressed, so focus goes to the first of what it brought.
  useEffect(() => {
    const first = list.current?.querySelector("h2");
    if (offset && loaded && first) passFocusTo(null, [first]);
  }, [offset, loaded]);
  return (
    <>
      <ErrorNote message={error?.message} retry={reload} />
      {!data && !error && <Loading what="requests" />}
      {data && !data.requests.length && !offset && <p className={empty}>{emptyTabs[status]}</p>}
      <div ref={list} className="grid gap-4 empty:hidden">
        {data?.requests.map((request) => (
          <RequestCard key={request.id} title={request.title} problem={request.problem} votes={request.votes}>
            <Actions
              request={request}
              answered={yours.data?.find((entry) => entry.id === request.id)?.answered}
              reload={() => Promise.all([reload(), yours.reload()])}
            />
          </RequestCard>
        ))}
      </div>
      {onMore && !!data?.more && <Button kind="quiet" className="justify-self-center" onClick={onMore}>Show more</Button>}
    </>
  );
}

function StatusList({ status, yours }: Pick<StatusPageProps, "status" | "yours">) {
  const [pages, setPages] = useState(1);
  return (
    <div className="grid gap-4">
      {Array.from({ length: pages }, (_, page) => (
        <StatusPage key={page} status={status} offset={page * 20} yours={yours} onMore={page === pages - 1 ? () => setPages(pages + 1) : undefined} />
      ))}
    </div>
  );
}

const confirms = {
  withdraw: {
    title: "Withdraw this request?",
    action: "Withdraw",
    text: "This deletes the request and what your workspace sent with it. You can't undo it.",
    path: (id: string) => `requests/${id}`,
  },
  takeBack: {
    title: "Take back your vote?",
    action: "Take back vote",
    text: "Your workspace stops backing this, and the examples and answer it sent are deleted.",
    path: (id: string) => `requests/${id}/vote`,
  },
};

/** Something the workspace sent or backed. */
function YourCard({ entry, reload }: { entry: YourRequest; reload: () => Promise<unknown> }) {
  const { request, sentText, mergedInto, examples } = entry;
  const { refresh } = useWorkspace();
  const [asking, setAsking] = useState<keyof typeof confirms | null>(null);
  const card = useRef<HTMLDivElement>(null);
  // A merged one has nothing to do here: the vote sits on the other request, which has its own entry.
  const merged = !request && !entry.hidden;
  const way = entry.canWithdraw ? "withdraw" : examples.length > 0 && !merged ? "takeBack" : null;
  // Its own words come first: the published ones may have been edited.
  const shown = entry.hidden ? null : (sentText ?? request);
  const button = way && (
    <Button kind="quiet" aria-label={`${confirms[way].action}${way === "takeBack" ? " for" : ""} ${shown?.title ?? "a request no longer shown"}`} onClick={() => setAsking(way)}>
      {confirms[way].action}
    </Button>
  );
  return (
    <div ref={card}>
      <RequestCard title={shown?.title ?? "No longer shown"} problem={shown?.problem} votes={request?.votes}>
        {!!examples.length && (
          <div className="mt-3 border-t border-line pt-3">
            <h3 className="text-[13px] text-faint">What your workspace was doing</h3>
            <ul className="mt-1.5 grid gap-2 text-sm">
              {examples.map((one) => (
                <li key={one.createdAt} className="min-w-0">
                  <p className="leading-relaxed break-words whitespace-pre-wrap text-muted">{one.example}</p>
                  <p className="text-[13px] break-words text-faint">{[one.agent, ago(one.createdAt)].filter(Boolean).join(" · ")}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
        {request ? (
          <Actions request={request} answered={entry.answered} reload={reload}>{button}</Actions>
        ) : (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-[13px] break-words text-faint">{merged && (mergedInto ? `Merged into ${mergedInto.title}` : "No longer shown")}</p>
            {button}
          </div>
        )}
      </RequestCard>
      {asking && (
        <FormDialog
          title={confirms[asking].title}
          action={confirms[asking].action}
          onClose={() => setAsking(null)}
          save={async () => {
            // Taken before the card may go.
            const heading = card.current?.querySelector("h2");
            await api(confirms[asking].path(entry.id), { method: "DELETE" });
            await reload();
            // The menu counts what waits for review, and a withdrawn one no longer does.
            if (asking === "withdraw") await refresh();
            focusAfterSave(heading ?? null);
          }}
        >
          <p className="text-sm leading-relaxed text-muted">{confirms[asking].text}</p>
        </FormDialog>
      )}
    </div>
  );
}

function AskDialog({ onSent, onClose }: { onSent: (counts: boolean) => Promise<unknown>; onClose: () => void }) {
  const [form, setForm] = useState({ title: "", problem: "", example: "" });
  const hint = "request-privacy";
  return (
    <FormDialog
      title="Ask for something"
      action="Send"
      onClose={onClose}
      save={async () => {
        const { counts } = await api<{ counts: boolean }>("requests", { method: "POST", body: form });
        await onSent(counts);
      }}
    >
      <Field label="Title">
        <Input required aria-describedby={hint} maxLength={REQUEST_LIMITS.title} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} />
      </Field>
      <Field label="What gets in the way">
        <Textarea required maxLength={REQUEST_LIMITS.problem} value={form.problem} onChange={(event) => setForm({ ...form, problem: event.target.value })} />
      </Field>
      <Field label="What happened">
        <Textarea required maxLength={REQUEST_LIMITS.example} value={form.example} onChange={(event) => setForm({ ...form, example: event.target.value })} />
      </Field>
      <p id={hint} className="text-[13px] text-faint">Other customers may read this after a review. Leave out names, links and code.</p>
    </FormDialog>
  );
}

function Board() {
  const { refresh } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((name) => name === params.get("tab")) || "open";
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useStatusAfter(adding);
  const show = (name: typeof tab) => {
    setSaved("");
    setParams(name === "open" ? {} : { tab: name });
  };
  // The other tabs need it too: it alone says what this workspace has answered.
  const yours = useApi<YourRequest[]>("requests/yours");
  return (
    <div className="max-w-[760px]">
      <PageHead title="Requests" note="What agents and people want from Versolle.">
        <Button onClick={() => setAdding(true)}>Ask for something</Button>
      </PageHead>
      <nav aria-label="Requests" className="-mx-5 mb-6 flex overflow-x-auto border-b border-line px-5 sm:mx-0 sm:px-0">
        {tabs.map((name) => (
          <button key={name} type="button" aria-current={tab === name ? "page" : undefined} onClick={() => show(name)}
            className={`min-h-11 shrink-0 cursor-pointer border-b px-3 text-sm transition-colors focus-visible:-outline-offset-2 ${tab === name ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"}`}>{tabNames[name]}</button>
        ))}
      </nav>
      <p role="status" className={saved ? "mb-4 text-sm text-muted" : undefined}>{saved}</p>
      <ErrorNote message={yours.error?.message} retry={yours.reload} className="mb-4" />
      {tab === "yours" ? (
        <>
          {!yours.data && !yours.error && <Loading what="requests" />}
          {yours.data && !yours.data.length && <p className={empty}>Nothing from this workspace yet.</p>}
          <div className="grid gap-4">
            {yours.data?.map((entry) => <YourCard key={entry.id} entry={entry} reload={yours.reload} />)}
          </div>
        </>
      ) : <StatusList key={tab} status={tab} yours={yours} />}
      {adding && (
        <AskDialog
          onClose={() => setAdding(false)}
          onSent={async (counts) => {
            show("yours");
            setSaved(counts ? "" : WAITS);
            await yours.reload();
            // The menu counts what waits for review.
            await refresh();
          }}
        />
      )}
    </div>
  );
}

export default function RequestsScreen() {
  const { me } = useWorkspace();
  // A copy of Versolle without a board has nothing at this address.
  return me.requests ? <Board /> : <Missing title="There's nothing at this address" />;
}
