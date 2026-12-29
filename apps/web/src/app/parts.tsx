// Pieces several screens share.
import { COLUMN_NAMES, type WorkStatus } from "@relay/shared";
import { Check, Minus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { Empty, ErrorNote } from "../components/ui/feedback";
import { Input, Textarea } from "../components/ui/controls";
import type { Facts } from "../lib/facts";
import { checkWords, fewChecks, isClean, type Proof } from "../lib/proof";
import { siteName } from "../lib/site";
import { useAction, useWorkspace } from "./api";
import { ago, capitalize, changedField, clock, count, mergeLabel, verdictWords, workPath } from "./logic";
import type { Handoff, WorkItem } from "./types";

/** Null leaves the page's title as it is. */
export function usePageTitle(title: string | null) {
  useEffect(() => {
    if (title !== null) document.title = `${title} | ${siteName}`;
  }, [title]);
}

/** Moves focus to the first of these still on the page, or else to the heading. The page doesn't scroll. */
export function passFocusTo(heading: HTMLElement | null, first: HTMLElement[] = []) {
  // Once React has finished removing what it's removing. Leaving the screen disconnects them all.
  queueMicrotask(() => {
    const target = [...first, heading].find((element) => element?.isConnected);
    if (!target) return;
    if (target === heading) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  });
}

/** The heading of what this is a part of: the ticket beside the board, or else the page. */
export const headingOf = (element: Element | null) => element?.closest("[data-panel]")?.querySelector<HTMLElement>("h2") ?? document.querySelector("h1");

/** When what holds focus leaves the page with this box, moves it to the heading, not to the top of the page. */
export function useFocusLeaves(box: RefObject<HTMLElement | null>, done?: RefObject<boolean>) {
  // A layout effect's cleanup runs while they're still in the page.
  useLayoutEffect(() => {
    const element = box.current;
    return () => {
      if (!done?.current && element?.contains(document.activeElement)) passFocusTo(headingOf(element));
    };
  }, []);
}

/** Keeps focus on a ticket's link when new data moves it to another list or column, which makes it a new element. */
export function useKeptFocus() {
  const focused = document.activeElement; // Read while rendering: afterwards the old link is gone.
  const isInPanel = focused?.closest("[data-panel]"); // The board looks after that.
  const opened = useRef(false);
  useLayoutEffect(() => {
    // The first time, it's the link that opened this screen.
    const gone = opened.current && !isInPanel && focused instanceof HTMLAnchorElement && !focused.isConnected;
    opened.current = true;
    if (!gone) return;
    const links = Array.from(document.querySelectorAll<HTMLElement>("main a")).filter((link) => link.getAttribute("href") === focused.getAttribute("href"));
    // A Triage row that goes may have passed focus to its section's heading already, which is nearer.
    queueMicrotask(() => {
      if (links.length || document.activeElement === document.body) passFocusTo(document.querySelector("h1"), links);
    });
  });
}

/** The app has the columns from `me`, which doesn't refresh by itself. Loads it again when a ticket is in one it doesn't know. */
export function useKnownColumns(items: { columnId?: string | null }[] | undefined) {
  const { me, refresh } = useWorkspace();
  const unknown = items?.find(({ columnId }) => columnId && !me.columns.some((column) => column.id === columnId))?.columnId;
  // Once for each column, so it asks no more when `me` still doesn't have it.
  useEffect(() => {
    if (unknown) void refresh();
  }, [unknown]);
}

/** A ticket's title after its number, if it has one. */
export function Named({ item: { number, title } }: { item: { number?: string | null; title: string } }) {
  return <>{number && <span className="font-normal whitespace-nowrap text-muted">{number}</span>} {title}</>;
}

/** With `number`, the title is a ticket's. In the panel it heads the ticket and not the page, and the number is above it. */
export function PageHead({ title, number, note, children, inPanel }: { title: string; number?: string | null; note?: ReactNode; children?: ReactNode; inPanel?: boolean }) {
  usePageTitle(inPanel ? null : title);
  if (inPanel) {
    return (
      <div className="mb-5">
        <h2 className="text-lg leading-snug font-medium tracking-[-0.015em] break-words">{title}</h2>
        {note && <div className="mt-1.5 text-sm text-muted">{note}</div>}
      </div>
    );
  }
  return (
    <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl leading-tight font-medium tracking-[-0.025em] break-words"><Named item={{ number, title }} /></h1>
        {note && <div className="mt-1.5 text-sm text-muted">{note}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** For an address with nothing behind it. */
export function Missing({ title, children, inPanel }: { title: string; children?: ReactNode; inPanel?: boolean }) {
  usePageTitle(inPanel ? null : title);
  if (inPanel) return <div role="alert"><Empty title={title}>{children}</Empty></div>;
  return (
    <Empty title={title}>
      {children}
      <p className="mt-4"><Link to="/app" className="text-fg underline underline-offset-4">Go to Home</Link></p>
    </Empty>
  );
}

export function Panel({ title, children, className = "" }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-line bg-surface p-5 ${className}`}>
      {title && <h2 className="mb-4 text-sm font-medium">{title}</h2>}
      {children}
    </section>
  );
}

const dots: Record<string, string> = {
  inbox: "border border-dashed border-faint",
  // A smaller dot than the filled ones, which stand for work that was started.
  backlog: "border-2 border-transparent bg-muted bg-clip-padding",
  next: "border border-faint",
  active: "bg-handoff",
  blocked: "bg-bad",
  built: "bg-ok",
  released: "border-2 border-ok",
  dropped: "bg-line",
};

/** With `label`, the name of a column that has this status, which can be long. */
export function Status({ status, hideLabel, label }: { status: string; hideLabel?: boolean; label?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 text-sm ${label ? "min-w-0" : "shrink-0"}`}>
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${dots[status] || "bg-faint"}`} />
      <span className={hideLabel ? "sr-only" : "min-w-0 break-words"}>{label ?? COLUMN_NAMES[status as WorkStatus] ?? status}</span>
    </span>
  );
}

/** A built task's verdict in words, for lists. */
export function Verdict({ item, className = "" }: { item: WorkItem; className?: string }) {
  const words = verdictWords(item);
  return words && <span className={`${words === "Verified" ? "text-ok" : "text-muted"} ${className}`}>{words}</span>;
}

/** Each check with what came of it. */
export function Checks({ checks }: { checks: Proof["checks"] }) {
  return (
    <ul className="grid gap-1.5 text-sm">
      {checks.map((check, index) => {
        const [Icon, tone] = check.result === "failed" ? [X, "text-bad"] : check.result === "unknown" ? [Minus, "text-faint"] : [Check, isClean(check) ? "text-ok" : "text-faint"];
        return (
          <li key={index} className="flex gap-2.5">
            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${tone}`} />
            <span className="min-w-0 wrap-anywhere">
              <span className={mono}>{check.shown}</span>{check.subdir && <> in <span className={mono}>{check.subdir}</span></>}{" "}
              <span className="text-muted">{checkWords(check)} · <time dateTime={new Date(check.ranAt).toISOString()} className="whitespace-nowrap">{clock(check.ranAt)}</time></span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The person it's assigned to, or else the agent that last worked on it. */
export function useWho() {
  const { me } = useWorkspace();
  return (item: WorkItem) =>
    me.members.find((member) => item.assigneeId && member.user?.id === item.assigneeId)?.user?.name ||
    item.lastSession?.actorName ||
    item.latestHandoff?.agent ||
    "Unassigned";
}

/** With `actions`, a follow-up also says where it came from. */
export function WorkList({ items, empty = "Nothing here", actions }: { items: WorkItem[]; empty?: string; actions?: (item: WorkItem) => ReactNode }) {
  const { me } = useWorkspace();
  const who = useWho();
  if (!items.length) return <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">{empty}</p>;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {items.map((item) => {
        const repo = me.repos.find((entry) => entry.id === item.repoId)?.name;
        const handoff = item.latestHandoff;
        // The actions sit under the link on a phone and beside it on wider screens.
        return (
          <li key={item.id} className="flex flex-wrap items-center">
            <Link to={workPath(item)} className="flex min-w-0 flex-1 basis-full gap-3 px-4 py-3 transition-colors hover:bg-raised focus-visible:-outline-offset-2 sm:basis-0">
              <span className="flex h-5 items-center"><Status status={item.status} hideLabel /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium break-words"><Named item={item} /></span>
                <span className="mt-0.5 block text-[13px] break-words text-faint">{[repo, capitalize(item.type), item.priority || item.severity, mergeLabel(item)].filter(Boolean).join(" · ")}{verdictWords(item) && <> · <Verdict item={item} /></>}</span>
                {actions && item.follows && <span className="mt-1 block text-[13px] break-words text-muted">From: <Named item={item.follows} /></span>}
                {handoff && <span className="mt-1 block text-[13px] break-words text-muted">{handoff.nextAction ? `Next: ${handoff.nextAction}` : handoff.summary}</span>}
              </span>
              <span className="hidden max-w-[150px] shrink-0 truncate text-[13px] text-faint sm:block">{who(item)}</span>
            </Link>
            {actions?.(item)}
          </li>
        );
      })}
    </ul>
  );
}

const lists: [keyof Pick<Handoff, "done" | "remaining" | "blockers" | "decisions" | "filesTouched">, string][] = [
  ["done", "Done"],
  ["remaining", "Left"],
  ["blockers", "Blockers"],
  ["decisions", "Decisions"],
  ["filesTouched", "Files"],
];
const mono = "font-mono text-[12.5px]";

type Row = [label: string, value: ReactNode];

/** Labels beside their values, or above them where the card has two columns. */
function Rows({ rows, stacked }: { rows: Row[]; stacked?: boolean }) {
  return (
    <dl className="space-y-2.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className={`grid gap-x-4 gap-y-0.5 ${stacked ? "" : "page-sm:grid-cols-[110px_1fr]"}`}>
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const FEW = 5;
/** A list of commits or files. A long one opens on request. */
function Entries({ entries }: { entries: string[] }) {
  const list = (some: string[]) => <ul className={`grid gap-0.5 ${mono}`}>{some.map((entry, index) => <li key={index}>{entry}</li>)}</ul>;
  if (!entries.length) return "None";
  return (
    <>
      {list(entries.slice(0, FEW))}
      {entries.length > FEW && (
        <details>
          <summary className="min-h-9 cursor-pointer py-2 text-muted hover:text-fg">{entries.length - FEW} more</summary>
          {list(entries.slice(FEW))}
        </details>
      )}
    </>
  );
}

const STOPPED = { limit: "The session stopped at a usage limit.", error: "The session's last turn ended with an error.", ended: "" };

function Recorded({ facts, git, stacked }: { facts: Facts; git: ReactNode; stacked: boolean }) {
  const { branch, commit, commits, files, uncommitted, unpushed, checks, shared, stopped } = facts;
  const others = files.filter((file) => !uncommitted.includes(file));
  const rows: Row[] = [["Branch", <span className={mono}>{[branch || "detached HEAD", commit?.slice(0, 7)].filter(Boolean).join(" · ")}</span>]];
  if (git) rows.push(["Last commit", git]);
  if (commits.length) rows.push(["Commits", <Entries entries={commits.map(({ id, subject }) => `${id.slice(0, 7)} ${subject}`)} />]);
  rows.push(["Uncommitted files", <Entries entries={uncommitted} />]);
  if (unpushed) rows.push(["Not pushed", count(unpushed, "commit")]);
  if (others.length) rows.push([uncommitted.length ? "Other changed files" : "Changed files", <Entries entries={others} />]);
  const shown = fewChecks(checks);
  const more = checks.length - shown.length;
  rows.push(["Checks", checks.length ? <><Checks checks={shown} />{more > 0 && <p className="mt-1.5 text-muted">and {more} more</p>}</> : "None"]);
  const notes = [shared && "May include another session's changes.", stopped && STOPPED[stopped]].filter(Boolean).join(" ");
  return (
    <section className="min-w-0">
      <h3 className="mb-3 text-sm font-medium">Recorded <span className="font-normal text-muted">· {clock(facts.at)}</span></h3>
      <Rows rows={rows} stacked={stacked} />
      {notes && <p className="mt-3 text-[13px] text-muted">{notes}</p>}
    </section>
  );
}

/** Whose words a handoff has. In the app, people leave them too. */
export function useSays() {
  const { me } = useWorkspace();
  return (handoff: Handoff) => (me.members.some((member) => member.user?.name === handoff.agent) ? `${handoff.agent} says` : "Agent says");
}

/** What was recorded and what the agent wrote are two parts. A handoff with no facts has only the words. */
export function HandoffCard({ handoff, latest }: { handoff: Handoff; latest?: boolean }) {
  const says = useSays();
  const { facts } = handoff;
  const automatic = Boolean(handoff.automatic);
  const known = new Set(facts ? [...facts.files, ...facts.uncommitted] : []);
  const files = handoff.filesTouched.filter((file) => !known.has(file));
  const words: Row[] = lists
    .filter(([key]) => (key === "filesTouched" ? files : handoff[key])?.length)
    // An automatic handoff takes over the files of the one before it. An agent's own list stays whole.
    .map(([key, label]) => [label, <span className={key === "filesTouched" ? mono : ""}>{(automatic && key === "filesTouched" ? files : handoff[key]).join(", ")}</span>]);
  if (handoff.resumeInstructions && !automatic) words.push(["How to resume", handoff.resumeInstructions]);
  const sameGit = facts && handoff.gitBranch === (facts.branch || "detached HEAD") && (!handoff.gitCommit || facts.commit?.startsWith(handoff.gitCommit));
  const gitText = !sameGit && [handoff.gitBranch, handoff.gitCommit?.slice(0, 7)].filter(Boolean).join(" · ");
  const git = gitText && <span className={mono}>{gitText}</span>;
  if (git && !(automatic && facts)) words.push(["Git", git]);
  const next: Row = ["Next", automatic ? handoff.resumeInstructions : <span className="font-medium">{handoff.nextAction || "No next step was left"}</span>];
  const line = latest ? "border-handoff-line" : "border-line";
  const summary = (
    <p className={`leading-snug font-medium wrap-anywhere ${latest ? "text-[17px]" : "text-sm"}`}>{automatic ? handoff.summary.replace(/^Recorded automatically\. /, "") : handoff.summary}</p>
  );
  const nextRow = (stacked: boolean) => <div className={words.length ? `mt-2.5 border-t pt-2.5 ${line}` : ""}><Rows rows={[next]} stacked={stacked} /></div>;
  const split = Boolean(facts && (!automatic || words.length));
  return (
    <article className={`rounded-xl border p-5 ${latest ? "border-handoff-line bg-handoff-surface" : "border-line bg-surface"}`}>
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
        <p className={`font-medium ${latest ? "text-handoff" : "text-muted"}`}>{latest ? "Latest handoff" : "Handoff"}{automatic && " · Recorded automatically"}</p>
        <p className="text-muted">{[handoff.agent, handoff.machine, ago(handoff.createdAt)].filter(Boolean).join(" · ")}</p>
      </div>
      {(!facts || automatic) && summary}
      {facts ? (
        <>
          <div className={`mt-4 grid gap-6 ${split ? "page-sm:grid-cols-2" : ""}`}>
            <Recorded facts={facts} git={automatic && git} stacked={split} />
            {split && (
              <section className={`min-w-0 border-t pt-5 page-sm:border-t-0 page-sm:border-l page-sm:pt-0 page-sm:pl-6 ${line}`}>
                <h3 className="mb-3 text-sm font-medium">{automatic ? <>From the handoff before <span className="font-normal text-muted">· may be out of date</span></> : says(handoff)}</h3>
                {!automatic && <div className="mb-4">{summary}</div>}
                <Rows rows={words} stacked />
                {!automatic && nextRow(true)}
              </section>
            )}
          </div>
          {automatic && <div className={`mt-4 border-t pt-4 ${line}`}><Rows rows={[next]} /></div>}
        </>
      ) : (
        <div className="mt-4"><Rows rows={words} />{nextRow(false)}</div>
      )}
    </article>
  );
}

type SavedTextProps = {
  name: string;
  label: string;
  value: string;
  multiline?: boolean;
  placeholder?: string;
  save: (change: Record<string, string>) => Promise<unknown>;
  /** What was typed here before, and couldn't be saved. */
  unsaved?: string;
};

/** Text that saves when you leave it, or the screen. It sends only its own field, and keeps what you typed when saving fails. */
export function SavedText({ name, label, value, multiline, placeholder, save, unsaved }: SavedTextProps) {
  const [text, setText] = useState(unsaved || value);
  const [done, setDone] = useState(false);
  const saved = useRef(value);
  const start = useRef(value); // What was in the box before typing.
  const field = useRef<HTMLLabelElement>(null);
  const { run, busy, error, setError } = useAction();
  const sending = useRef<string | null>(null);
  const showSaved = () => {
    start.current = saved.current;
    setText(saved.current);
  };
  useEffect(() => {
    saved.current = value;
    // Someone else's edit arrives here. Don't put it over text that isn't saved yet, or under the cursor: leaving the
    // box shows it.
    if (text === start.current && !field.current?.contains(document.activeElement)) showSaved();
  }, [value]);
  async function store() {
    const change = changedField(name, start.current, text);
    // Nothing typed, or typed and undone. Sending it would put the old text over an edit that arrived meanwhile.
    if (!change) return showSaved();
    if (sending.current === text) return; // Leaving the box and the screen come together.
    sending.current = text;
    if (await run(() => save(change))) {
      saved.current = text;
      start.current = text;
      setDone(true);
    }
    if (sending.current === text) sending.current = null;
  }
  useEffect(() => {
    if (unsaved) setError("This wasn't saved.");
  }, []);
  const leave = useRef(store);
  leave.current = store;
  useEffect(() => () => void leave.current(), []);
  const box = {
    value: text,
    placeholder,
    onBlur: store,
    onChange: (event: { target: { value: string } }) => {
      setText(event.target.value);
      setDone(false);
    },
  };
  return (
    <div className="grid gap-1.5">
      <label ref={field} className="grid gap-1.5 text-sm text-muted">
        <span className="flex justify-between gap-3">{label}<span role="status" className="text-faint">{busy ? "Saving…" : done && !error ? "Saved" : ""}</span></span>
        {multiline ? <Textarea {...box} /> : <Input {...box} />}
      </label>
      <ErrorNote message={error} retry={store} />
    </div>
  );
}
