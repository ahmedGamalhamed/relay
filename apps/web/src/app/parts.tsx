// Pieces several screens share.
import { Check, Minus, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Empty, ErrorNote } from "../components/ui/feedback";
import { Input, Textarea } from "../components/ui/controls";
import type { Facts } from "../lib/facts";
import { fewChecks, type Proof } from "../lib/proof";
import { siteName } from "../lib/site";
import { useAction, useWorkspace } from "./api";
import { ago, capitalize, changedField, checkWords, clock, count, verdictWords } from "./logic";
import type { Handoff, WorkItem } from "./types";

export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} | ${siteName}`;
  }, [title]);
}

export function PageHead({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  usePageTitle(title);
  return (
    <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl leading-tight font-medium tracking-[-0.025em] break-words">{title}</h1>
        {note && <div className="mt-1.5 text-sm text-muted">{note}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** For an address with nothing behind it. */
export function Missing({ title, children }: { title: string; children?: ReactNode }) {
  usePageTitle(title);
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
  next: "border border-faint",
  active: "bg-handoff",
  blocked: "bg-bad",
  built: "bg-ok",
  released: "border-2 border-ok",
  dropped: "bg-line",
};

export function Status({ status, hideLabel }: { status: string; hideLabel?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-sm">
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${dots[status] || "bg-faint"}`} />
      <span className={hideLabel ? "sr-only" : ""}>{capitalize(status)}</span>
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
        const [Icon, tone] = check.result === "failed" ? [X, "text-bad"] : check.result === "unknown" ? [Minus, "text-faint"] : [Check, check.full && !check.outdated ? "text-ok" : "text-faint"];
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

export function WorkList({ items, empty = "Nothing here" }: { items: WorkItem[]; empty?: string }) {
  const { me } = useWorkspace();
  const who = useWho();
  if (!items.length) return <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">{empty}</p>;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {items.map((item) => {
        const project = me.projects.find((entry) => entry.id === item.projectId)?.name;
        const handoff = item.latestHandoff;
        return (
          <li key={item.id}>
            <Link to={`/app/work/${item.id}`} className="flex gap-3 px-4 py-3 transition-colors hover:bg-raised focus-visible:-outline-offset-2">
              <span className="flex h-5 items-center"><Status status={item.status} hideLabel /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium break-words">{item.title}</span>
                <span className="mt-0.5 block text-[13px] text-faint">{[project, capitalize(item.type), item.priority || item.severity].filter(Boolean).join(" · ")}{verdictWords(item) && <> · <Verdict item={item} /></>}</span>
                {handoff && <span className="mt-1 block text-[13px] break-words text-muted">{handoff.nextAction ? `Next: ${handoff.nextAction}` : handoff.summary}</span>}
              </span>
              <span className="hidden max-w-[150px] shrink-0 truncate text-[13px] text-faint sm:block">{who(item)}</span>
            </Link>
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
        <div key={label} className={`grid gap-x-4 gap-y-0.5 ${stacked ? "" : "sm:grid-cols-[110px_1fr]"}`}>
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
          <div className={`mt-4 grid gap-6 ${split ? "sm:grid-cols-2" : ""}`}>
            <Recorded facts={facts} git={automatic && git} stacked={split} />
            {split && (
              <section className={`min-w-0 border-t pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6 ${line}`}>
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
};

/** Text that saves when you leave it. It sends only its own field, and keeps what you typed when saving fails. */
export function SavedText({ name, label, value, multiline, placeholder, save }: SavedTextProps) {
  const [text, setText] = useState(value);
  const [done, setDone] = useState(false);
  const saved = useRef(value);
  const { run, busy, error } = useAction();
  useEffect(() => {
    // Someone else's edit arrives here. Don't put it over text that isn't saved yet.
    const before = saved.current;
    saved.current = value;
    setText((current) => (current === before ? value : current));
  }, [value]);
  async function store() {
    const change = changedField(name, saved.current, text);
    if (!change) return;
    if (await run(() => save(change))) {
      saved.current = text;
      setDone(true);
    }
  }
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
      <label className="grid gap-1.5 text-sm text-muted">
        <span className="flex justify-between gap-3">{label}<span role="status" className="text-faint">{busy ? "Saving…" : done && !error ? "Saved" : ""}</span></span>
        {multiline ? <Textarea {...box} /> : <Input {...box} />}
      </label>
      <ErrorNote message={error} retry={store} />
    </div>
  );
}
