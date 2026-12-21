// What agents read back from the MCP tools. Every field here stays in the agent's context for the
// rest of its session, so send what it needs to act on and nothing else.
import type { WorkspaceBrief } from "@relay/shared";

const LIST_LIMIT = 30;
const COMMENT_LIMIT = 5;
const CLOSED = ["released", "dropped"];

type Item = {
  id: string;
  projectId: string;
  type: string;
  title: string;
  body: string;
  status: string;
  priority: string | null;
  updatedAt: number;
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
};
type Session = { actorName: string; machine: string | null; status: string };
type Comment = { authorName: string; body: string; createdAt: number };
type ProjectRef = { id: string; slug: string };

function withoutEmpty<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== null && entry !== "" && !(Array.isArray(entry) && !entry.length)),
  ) as Partial<T>;
}

export function replyText(data: unknown): string {
  return JSON.stringify(data);
}

export function listReply(
  items: Item[],
  projects: ProjectRef[],
  filter: { project?: string; status?: string; type?: string } = {},
) {
  const rows = items
    .filter((item) => (filter.status ? item.status === filter.status : !CLOSED.includes(item.status)))
    .filter((item) => !filter.type || item.type === filter.type)
    .filter((item) => !filter.project || item.projectId === filter.project)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const work = rows.slice(0, LIST_LIMIT).map((item) => ({
    id: item.id,
    title: item.title,
    type: item.type,
    status: item.status,
    priority: item.priority,
    project: projects.find((project) => project.id === item.projectId)?.slug,
  }));
  return rows.length > LIST_LIMIT ? { work, more: rows.length - LIST_LIMIT } : { work };
}

// Ids are only sent where an agent may go on to update a page or rule.
export function briefReply(brief: WorkspaceBrief, withIds = false) {
  return {
    rules: brief.rules.map(({ id, title, body, enforcement }) => withoutEmpty({ ...(withIds ? { id } : {}), title, body, enforcement })),
    context: brief.context.map(({ id, title, body }) => ({ ...(withIds ? { id } : {}), title, body })),
  };
}

function resume(handoff: Handoff) {
  const { summary, nextAction, resumeInstructions, remaining, blockers, filesTouched, decisions } = handoff;
  const { gitBranch, gitCommit, machine, agent } = handoff;
  return withoutEmpty({
    summary, nextAction, resumeInstructions, remaining, blockers, filesTouched, decisions,
    gitBranch, gitCommit, machine, agent,
  });
}

export function startReply(item: Item, handoff: Handoff | null, brief: WorkspaceBrief) {
  return {
    work: { id: item.id, title: item.title, type: item.type, body: item.body },
    ...(handoff ? { resume: resume(handoff) } : {}),
    ...briefReply(brief),
  };
}

export function workReply(item: Item, comments: Comment[], handoff: Handoff | null, session: Session | null) {
  const newest = [...comments].sort((a, b) => a.createdAt - b.createdAt).slice(-COMMENT_LIMIT);
  const older = comments.length - newest.length;
  return {
    work: { id: item.id, title: item.title, type: item.type, status: item.status, priority: item.priority, body: item.body },
    comments: newest.map((comment) => ({ by: comment.authorName, body: comment.body })),
    ...(older ? { olderComments: older } : {}),
    ...(handoff ? { resume: resume(handoff) } : {}),
    ...(session ? { lastSession: { actorName: session.actorName, machine: session.machine, status: session.status } } : {}),
  };
}

export function openReply(input: {
  project: { slug: string; name: string; repoUrl: string | null };
  created: boolean;
  brief: WorkspaceBrief;
  notes: unknown;
  work: Item[];
  inFlight: Array<{ workItemId: string | null; actorName: string; machine: string | null }>;
  handoffs: Record<string, Handoff>;
}) {
  const { project, created, brief, notes, work, inFlight, handoffs } = input;
  const resumes = Object.fromEntries(Object.entries(handoffs).map(([itemId, handoff]) => [itemId, resume(handoff)]));
  return {
    project: { slug: project.slug, name: project.name, repoUrl: project.repoUrl },
    created,
    ...briefReply(brief, true),
    notes,
    ...listReply(work, []),
    ...(inFlight.length ? { inFlight } : {}),
    ...(Object.keys(resumes).length ? { handoffs: resumes } : {}),
    ...(created ? { next: `New project: replace its context page (write_context id=${brief.context.find((page) => page.scope === "project")?.id ?? "<ctx id>"}) with what you learn from the README and the stack.` } : {}),
  };
}
