// What agents read back from the MCP tools. Every field here stays in the agent's context for the
// rest of its session, so send what it needs to act on and nothing else.
import { OPEN_STATUSES, type WorkspaceBrief, type WorkStatus } from "@relay/shared";
import type { Facts } from "./facts";
import type { Order, Ordered } from "./place";
import { checkWords } from "./proof.ts";
import { matchesWords } from "./text-match.ts";

const LIST_LIMIT = 30;
const COMMENT_LIMIT = 5;
const FACT_LIMIT = 20; // Entries in each list of a handoff's facts.
// A topic holds up to 300 notes of 8,000 characters, so a reply carries only some of them in full.
export const TOPIC_BUDGET = 8000;
export const TOPIC_TITLES = 100;
const TOPIC_IDS = 20;
const TOPIC_IDS_BUDGET = 24000;
// Stands for the id and JSON around a note that is sent in full.
const NOTE_WRAPPER = 70;
// Every session reads the topic list, so long descriptions must not fill it.
export const TOPICS_BRIEF_BUDGET = 3000;

type Item = Ordered & {
  number: string | null;
  repoId: string | null;
  type: string;
  title: string;
  body: string;
  priority: string | null;
  column?: string; // only when its status doesn't say it
};
type Handoff = {
  summary: string;
  nextAction: string;
  resumeInstructions: string;
  remaining: string[];
  blockers: string[];
  filesTouched: string[];
  decisions: string[];
  gitBranch: string | null;
  gitCommit: string | null;
  machine: string | null;
  agent: string | null;
  facts?: Facts | null;
};
type Session = { actorName: string; machine: string | null; status: string };
type Comment = { authorName: string; body: string; createdAt: number };
type RepoRef = { id: string; slug: string };

function withoutEmpty<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== null && entry !== "" && !(Array.isArray(entry) && !entry.length)),
  ) as Partial<T>;
}

export function replyText(data: unknown): string {
  return JSON.stringify(data);
}

const newestFirst: Order = (a, b) => b.updatedAt - a.updatedAt;

export function listReply(
  items: Item[],
  repos: RepoRef[],
  { order = newestFirst, ...filter }: { status?: string; query?: string; offset?: number; order?: Order } = {},
  first?: Item,
) {
  const matches = items
    .filter((item) => item.id !== first?.id)
    .filter((item) => (filter.status ? item.status === filter.status : OPEN_STATUSES.includes(item.status as WorkStatus)))
    .filter((item) => !filter.query || matchesWords(filter.query, `${item.title}\n${item.body}`))
    .sort(order);
  const rows = first ? [first, ...matches] : matches;
  const end = (filter.offset ?? 0) + LIST_LIMIT;
  const work = rows.slice(end - LIST_LIMIT, end).map((item) => ({
    id: item.id,
    number: item.number,
    title: item.title,
    type: item.type,
    status: item.status,
    ...(item.column && { column: item.column }),
    priority: item.priority,
    repo: repos.find((repo) => repo.id === item.repoId)?.slug,
  }));
  return rows.length > end ? { work, more: rows.length - end } : { work };
}

// Ids are only sent where an agent may go on to update a page or rule.
export function briefReply(brief: WorkspaceBrief, withIds = false) {
  return {
    rules: brief.rules.map(({ id, title, body, enforcement }) => withoutEmpty({ ...(withIds ? { id } : {}), title, body, enforcement })),
    context: brief.context.map(({ id, title, body }) => ({ ...(withIds ? { id } : {}), title, body })),
  };
}

export function short(entries: string[]) {
  const more = entries.length - FACT_LIMIT;
  return more > 0 ? [...entries.slice(0, FACT_LIMIT), `and ${more} more`] : entries;
}

/** What was recorded, without what the handoff itself already says. */
export function factsReply(facts: Facts, handoff: Pick<Handoff, "filesTouched" | "gitBranch" | "gitCommit">) {
  const listed = new Set([...handoff.filesTouched, ...facts.uncommitted]);
  // Failures first, so that a long list can't cut one off.
  const checks = [...facts.checks].sort((a, b) => Number(b.result === "failed") - Number(a.result === "failed"));
  return withoutEmpty({
    at: new Date(facts.at).toISOString().slice(0, 16) + "Z",
    branch: facts.branch === handoff.gitBranch ? null : facts.branch,
    commit: facts.commit === handoff.gitCommit ? null : (facts.commit?.slice(0, 7) ?? null),
    commits: short(facts.commits.map((commit) => `${commit.id.slice(0, 7)} ${commit.subject}`)),
    files: short(facts.files.filter((file) => !listed.has(file))),
    uncommitted: short(facts.uncommitted),
    unpushed: facts.unpushed || null,
    // Two commands can look the same once trimmed.
    checks: short([
      ...new Set(checks.map((check) => `${check.shown}${check.subdir ? ` in ${check.subdir}` : ""}: ${checkWords(check)}`)),
    ]),
    shared: facts.shared ? "May include another session's changes" : null,
    stopped: facts.stopped,
  });
}

function resume(handoff: Handoff) {
  const { summary, nextAction, resumeInstructions, remaining, blockers, filesTouched, decisions } = handoff;
  const { gitBranch, gitCommit, machine, agent } = handoff;
  return withoutEmpty({
    summary, nextAction, resumeInstructions, remaining, blockers, filesTouched, decisions,
    gitBranch, gitCommit, machine, agent,
    facts: handoff.facts ? factsReply(handoff.facts, handoff) : null,
  });
}

/** `session` is the claim's id. The plugin's script reads it and `work.id` from the reply to link its run to the task. */
export function startReply(item: Item, handoff: Handoff | null, brief: WorkspaceBrief, session: string) {
  return {
    work: { id: item.id, number: item.number, title: item.title, type: item.type, body: item.body },
    session,
    ...(handoff ? { resume: resume(handoff) } : {}),
    ...briefReply(brief),
  };
}

export function workReply(item: Item, comments: Comment[], handoff: Handoff | null, session: Session | null, skipComments = 0) {
  const end = Math.max(0, comments.length - skipComments);
  const older = Math.max(0, end - COMMENT_LIMIT);
  const shown = [...comments].sort((a, b) => a.createdAt - b.createdAt).slice(older, end);
  return {
    work: { id: item.id, number: item.number, title: item.title, type: item.type, status: item.status, ...(item.column && { column: item.column }), priority: item.priority, body: item.body },
    comments: shown.map((comment) => ({ by: comment.authorName, body: comment.body })),
    ...(older ? { olderComments: older } : {}),
    ...(handoff ? { resume: resume(handoff) } : {}),
    ...(session ? { lastSession: { actorName: session.actorName, machine: session.machine, status: session.status } } : {}),
  };
}

export function openReply(input: {
  repo: { slug: string; name: string; repoUrl: string | null };
  created: boolean;
  team?: string;
  withoutRepo?: number; // the team's open tickets that have no repo
  brief: WorkspaceBrief;
  notes: unknown;
  topics: Array<{ name: string; description?: string }>;
  work: Item[];
  order: Order;
  inbox: number;
  backlog: number;
  inFlight: Array<{ workItemId: string | null; number: string | null; actorName: string; machine: string | null }>;
  handoffs: Record<string, Handoff>;
  // What shipped that the workspace voted for and hasn't answered.
  requests?: Array<{ id: string; title: string }>;
}) {
  const { repo, created, team, withoutRepo, brief, notes, topics, work, order, inbox, backlog, inFlight, handoffs, requests } = input;
  const resumes = Object.fromEntries(Object.entries(handoffs).map(([itemId, handoff]) => [itemId, resume(handoff)]));
  return {
    project: { slug: repo.slug, name: repo.name, repoUrl: repo.repoUrl },
    created,
    ...(team && { team }),
    ...briefReply(brief, true),
    notes,
    topics,
    ...listReply(work, [], { order }),
    ...(inbox ? { inbox } : {}),
    ...(backlog ? { backlog } : {}),
    ...(withoutRepo ? { withoutRepo } : {}),
    ...(inFlight.length ? { inFlight } : {}),
    ...(Object.keys(resumes).length ? { handoffs: resumes } : {}),
    ...(requests?.length ? { requests } : {}),
    ...(created ? { next: `New repo: replace its context page (write_context id=${brief.context.find((page) => page.scope === "project")?.id ?? "<ctx id>"}) with what you learn from the README and the stack.` } : {}),
  };
}

/** Every topic's name, in the order given, with descriptions until the budget is used. */
export function topicsForBrief(topics: Array<{ name: string; description: string }>, budget = TOPICS_BRIEF_BUDGET) {
  let used = 0;
  return topics.map(({ name, description }): { name: string; description?: string } =>
    (used += name.length + description.length) <= budget ? { name, description } : { name },
  );
}

type FoundNote = { id: string; title: string; body: string; repoId: string | null; topicId: string | null };

/** A search's notes. Topic notes are long and shared by every repo, so only the first ones bring their text. */
export function notesFound(rows: FoundNote[], topicNames: Map<string, string>, budget = TOPIC_BUDGET): object[] {
  let used = 0;
  return rows.map(({ id, title, body, repoId, topicId }) => {
    if (!topicId) return { id, title, body, scope: repoId ? "repo" : "workspace" };
    const fits = (used += body.length) <= budget;
    return { id, title, ...(fits ? { body } : {}), scope: "topic", topic: topicNames.get(topicId) };
  });
}

type TopicNote = { id: string; title: string; body: string };

// How many of the leading notes go in full. Titles count too, or a topic of short notes would go out whole. The first
// one goes in full even when it alone passes the budget, so paging always moves on.
function inFull(notes: TopicNote[], budget: number) {
  let size = 0;
  const over = notes.findIndex((note, i) => (size += note.title.length + note.body.length + NOTE_WRAPPER) > budget && i > 0);
  return over < 0 ? notes.length : over;
}

/** One topic's notes, newest first: the leading ones in full, the next by title. With ids, those notes, in full while they fit. */
export function topicReply(
  topic: { name: string; description: string; guide: string },
  notes: TopicNote[],
  opts: { ids?: string[]; offset?: number },
): object {
  const full = ({ id, title, body }: TopicNote) => ({ id, title, body });
  const brief = ({ id, title }: TopicNote) => ({ id, title });
  if (opts.ids) {
    if (opts.ids.length > TOPIC_IDS) throw new Error(`Invalid ids: ${TOPIC_IDS} at most`);
    const ids = [...new Set(opts.ids)];
    const found = ids.map((id) => notes.find((note) => note.id === id));
    const missing = ids.filter((_, i) => !found[i]);
    const asked = found.flatMap((note) => (note ? [note] : []));
    const whole = inFull(asked, TOPIC_IDS_BUDGET);
    const titles = asked.slice(whole).map(brief);
    return {
      notes: asked.slice(0, whole).map(full),
      ...(titles.length ? { titles } : {}),
      ...(missing.length ? { missing } : {}),
    };
  }
  const offset = opts.offset ?? 0;
  const rest = notes.slice(offset);
  const whole = inFull(rest, TOPIC_BUDGET);
  const titles = rest.slice(whole, whole + TOPIC_TITLES).map(brief);
  const more = rest.length - whole - titles.length;
  // Later pages go to an agent that has read what the topic is for.
  const { name, description, guide } = topic;
  return {
    ...(offset ? {} : { name, description, guide }),
    notes: rest.slice(0, whole).map(full),
    titles,
    ...(more ? { more } : {}),
  };
}
