// Pieces several screens share.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Empty, ErrorNote } from "../components/ui/feedback";
import { Input, Textarea } from "../components/ui/controls";
import { siteName } from "../lib/site";
import { useAction, useWorkspace } from "./api";
import { ago, capitalize, changedField, mergeLabel } from "./logic";
import type { Handoff, WorkItem } from "./types";

export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} | ${siteName}`;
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

/** Keeps focus on a ticket's link when new data moves it to another list or column, which makes it a new element. */
export function useKeptFocus() {
  const focused = document.activeElement; // Read while rendering: afterwards the old link is gone.
  const opened = useRef(false);
  useLayoutEffect(() => {
    // The first time, it's the link that opened this screen.
    const gone = opened.current && focused instanceof HTMLAnchorElement && !focused.isConnected;
    opened.current = true;
    if (!gone) return;
    const links = Array.from(document.querySelectorAll<HTMLElement>("main a")).filter((link) => link.getAttribute("href") === focused.getAttribute("href"));
    // An Inbox row that goes may have passed focus to its section's heading already, which is nearer.
    queueMicrotask(() => {
      if (links.length || document.activeElement === document.body) passFocusTo(document.querySelector("h1"), links);
    });
  });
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
        const project = me.projects.find((entry) => entry.id === item.projectId)?.name;
        const handoff = item.latestHandoff;
        // The actions sit under the link on a phone and beside it on wider screens.
        return (
          <li key={item.id} className="flex flex-wrap items-center">
            <Link to={`/app/work/${item.id}`} className="flex min-w-0 flex-1 basis-full gap-3 px-4 py-3 transition-colors hover:bg-raised focus-visible:-outline-offset-2 sm:basis-0">
              <span className="flex h-5 items-center"><Status status={item.status} hideLabel /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium break-words">{item.title}</span>
                <span className="mt-0.5 block text-[13px] break-words text-faint">{[project, capitalize(item.type), item.priority || item.severity, mergeLabel(item)].filter(Boolean).join(" · ")}</span>
                {actions && item.follows && <span className="mt-1 block text-[13px] break-words text-muted">From: {item.follows.title}</span>}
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

export function HandoffCard({ handoff, latest }: { handoff: Handoff; latest?: boolean }) {
  const rows: [string, ReactNode][] = lists
    .filter(([key]) => handoff[key]?.length)
    .map(([key, label]) => [label, <span className={key === "filesTouched" ? mono : ""}>{handoff[key].join(", ")}</span>]);
  if (handoff.resumeInstructions) rows.push(["How to resume", handoff.resumeInstructions]);
  const git = [handoff.gitBranch, handoff.gitCommit?.slice(0, 7)].filter(Boolean).join(" · ");
  if (git) rows.push(["Git", <span className={mono}>{git}</span>]);
  return (
    <article className={`rounded-xl border p-5 ${latest ? "border-handoff-line bg-handoff-surface" : "border-line bg-surface"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
        <p className={`font-medium ${latest ? "text-handoff" : "text-muted"}`}>{latest ? "Latest handoff" : "Handoff"}</p>
        <p className="text-muted">{[handoff.agent, handoff.machine, ago(handoff.createdAt)].filter(Boolean).join(" · ")}</p>
      </div>
      <p className={`mt-2.5 leading-snug font-medium break-words ${latest ? "text-[17px]" : "text-sm"}`}>{handoff.summary}</p>
      <dl className="mt-4 space-y-2.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[110px_1fr]">
            <dt className="text-muted">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
        <div className={`grid gap-x-4 gap-y-0.5 sm:grid-cols-[110px_1fr] ${rows.length ? `border-t pt-2.5 ${latest ? "border-handoff-line" : "border-line"}` : ""}`}>
          <dt className="text-muted">Next</dt>
          <dd className="min-w-0 font-medium break-words">{handoff.nextAction || "No next step was left"}</dd>
        </div>
      </dl>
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
  const start = useRef(value); // What was in the box before typing.
  const field = useRef<HTMLLabelElement>(null);
  const { run, busy, error } = useAction();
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
    if (await run(() => save(change))) {
      saved.current = text;
      start.current = text;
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
      <label ref={field} className="grid gap-1.5 text-sm text-muted">
        <span className="flex justify-between gap-3">{label}<span role="status" className="text-faint">{busy ? "Saving…" : done && !error ? "Saved" : ""}</span></span>
        {multiline ? <Textarea {...box} /> : <Input {...box} />}
      </label>
      <ErrorNote message={error} retry={store} />
    </div>
  );
}
