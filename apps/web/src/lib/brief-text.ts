// The brief as text, which the Claude Code plugin puts in the agent's context when a session starts. It is there in
// every session, so it holds what was written or recorded and nothing else.
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agentRuns, apiTokens, handoffs, sessions, workItems } from "../db/schema";
import { isReadOnly } from "./access";
import { briefReads, toBrief } from "./brief";
import { factReads, readFacts, tasklessReads, type Facts, type Run } from "./facts";
import { serializeHandoff } from "./handoff";
import { factsReply, short } from "./mcp-replies";
import { READ_ONLY_RULES } from "./mcp-tools";
import { listNotes, notesForBrief } from "./notes";
import { pickProject, projectsByAge, type ProjectRow } from "./projects";
import { startRun, startWrites, type Start } from "./runs";

const LONGEST = 8000; // Claude Code cuts what a hook returns at 10,000.
const LIST_ROOM = 500; // For the titles of what a section leaves out, until it is clear how much room is left.
const LONGEST_TITLE = 200;

const NO_PROJECT = "No Versolle project for this repo. If the person wants work tracked, call open_project.";
const NO_PROJECT_READ_ONLY = "No Versolle project for this repo, and this connection is read-only, so it can't create one.";

/** Shown whole or not at all. Then its title is listed. */
type Part = { title: string; text: string };
type Section = {
  heading: string;
  parts: Part[];
  gap: string; // between parts
  what: string; // one of its parts, in a word
  where: string; // how to read the parts left out
  first?: number; // characters it can fill before the sections above it take the rest
};

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
/** For names and task titles. A rule or a note is never cut. */
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")}…` : text);

/** The titles that fit in `room`, and how many more there are. */
function leftOut(parts: Part[], room: number, what: string) {
  const named: string[] = [];
  let left = room - 20; // "; and 1234 more"
  for (const { title } of parts) {
    if (title.length > LONGEST_TITLE || title.length + 2 > left) continue;
    named.push(title);
    left -= title.length + 2;
  }
  const more = parts.length - named.length;
  if (!named.length) return `${more} ${what}${more === 1 ? "" : "s"}`;
  return named.join("; ") + (more ? `; and ${more} more` : "");
}

/** Puts in as many whole parts as there is room for, from the top. */
function fit(head: string, sections: Section[]): string {
  const shown = sections.map(() => new Set<Part>());
  const rooms = sections.map(() => LIST_ROOM);
  const missing = (i: number) => {
    const parts = sections[i].parts.filter((part) => !shown[i].has(part));
    return parts.length ? leftOut(parts, rooms[i], sections[i].what) : "";
  };
  const render = (i: number) => {
    const { heading, parts, gap, where } = sections[i];
    const titles = missing(i);
    const lines = parts.filter((part) => shown[i].has(part)).map((part) => part.text);
    if (titles) lines.push(`Not shown here: ${titles}${/[.!?]$/.test(titles) ? "" : "."}${where && ` ${where}`}`);
    return [heading, lines.join(gap)].filter(Boolean).join("\n");
  };
  const texts = sections.map((_, i) => render(i));
  const whole = () => [head, ...texts].join("\n\n");
  const fill = (i: number, limit: number) => {
    for (const part of sections[i].parts) {
      if (shown[i].has(part) || part.text.length > limit) continue;
      const before = texts[i];
      shown[i].add(part);
      texts[i] = render(i);
      if (texts[i].length <= limit && whole().length <= LONGEST) continue;
      shown[i].delete(part);
      texts[i] = before;
    }
  };
  sections.forEach(({ first }, i) => first && fill(i, first));
  sections.forEach((_, i) => fill(i, LONGEST));
  // What is still free goes to more titles.
  sections.forEach((_, i) => {
    rooms[i] = Math.max(rooms[i], missing(i).length + LONGEST - whole().length);
    texts[i] = render(i);
  });
  return whole();
}

const time = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const person = (name: string | null, machine: string | null) =>
  `${clip(oneLine(name || "an agent"), 80)}${machine ? ` on ${clip(oneLine(machine), 80)}` : ""}`;
const bullets = (entries: string[]) => entries.map((entry) => `\n- ${entry}`).join("");

// The rest of the text already says when a session has ended.
const STOPPED = { limit: "It stopped at a usage limit.", error: "Its last turn ended with an error.", ended: "" };

const recorded = (facts: Facts) => factsReply(facts, { filesTouched: [], gitBranch: null, gitCommit: null });

/** What was recorded, a part for each kind. */
function factParts(facts: Facts): Part[] {
  const { branch, commit, unpushed, shared, stopped, commits, files, uncommitted, checks } = recorded(facts);
  const git = [`branch ${branch || "detached HEAD"}`, commit && `commit ${commit}`, unpushed && `${unpushed} commit${unpushed === 1 ? "" : "s"} not pushed`];
  const notes = [shared && `${shared}.`, stopped && STOPPED[stopped]].filter(Boolean);
  const kinds: Array<[string, string | undefined]> = [
    ["Recorded git state", [`Recorded ${time(facts.at)}: ${git.filter(Boolean).join(", ")}.`, ...notes].join(" ")],
    ["Recorded checks", checks && `Recorded checks: ${checks.join("; ")}`],
    ["Uncommitted files", uncommitted && `Uncommitted files: ${uncommitted.join(", ")}`],
    ["Recorded commits", commits && `Recorded commits:${bullets(commits)}`],
    ["Changed files", files && `${uncommitted ? "Other changed files" : "Changed files"}: ${files.join(", ")}`],
  ];
  return kinds.flatMap(([title, text]) => (text ? { title, text } : []));
}

type Item = Pick<typeof workItems.$inferSelect, "id" | "title" | "status">;
type Claim = Pick<typeof sessions.$inferSelect, "id" | "actorName" | "machine">;

const named = (item: Item) => `${clip(oneLine(item.title), LONGEST_TITLE)} (${item.id})`;
function taskLine(item: Item, claim: Claim | undefined, own: string | null | undefined) {
  const holder = claim && (claim.id === own ? "this session" : person(claim.actorName, claim.machine));
  return `${named(item)}: ${item.status}${holder ? `, claimed by ${holder}` : item.status === "active" ? ", free" : ""}`;
}

function rulesSection(rules: ReturnType<typeof toBrief>["rules"], slug: string): Section[] {
  const parts = rules.map(({ id, title, body, enforcement }) => ({
    title: oneLine(title),
    text: [`### ${oneLine(title)} (${id})`, body.trim(), enforcement?.trim()].filter(Boolean).join("\n"),
  }));
  const where = `get_workspace_brief (project: "${slug}") has the text.`;
  return parts.length ? [{ heading: "## Rules", parts, gap: "\n\n", what: "rule", where }] : [];
}

type Handoff = ReturnType<typeof serializeHandoff>;

function handoffSection(item: Item, handoff: Handoff): Section {
  const { summary, nextAction, resumeInstructions, blockers, remaining, decisions, filesTouched, facts, gitBranch, gitCommit } = handoff;
  const same = facts && gitBranch === (facts.branch || "detached HEAD") && (!gitCommit || facts.commit?.startsWith(gitCommit));
  const git = [gitBranch && `branch ${gitBranch}`, gitCommit && `commit ${/^[0-9a-f]{40,}$/i.test(gitCommit) ? gitCommit.slice(0, 7) : gitCommit}`];
  const { uncommitted = [], files = [] } = facts ? recorded(facts) : {};
  const listed = new Set([...uncommitted, ...files]);
  const list = (title: string, entries: string[]) => ({ title, text: entries.length ? `${title}:${bullets(entries)}` : "" });
  const said = (title: string, text: string | false) => ({ title, text: text ? `${title}: ${text}` : "" });
  const parts = [
    said("Summary", summary),
    said("Next", nextAction),
    list("Blockers", blockers),
    list("Remaining", remaining),
    said("How to resume", resumeInstructions),
    list("Decisions", decisions),
    said("Git", !same && git.filter(Boolean).join(", ")),
    ...(facts ? factParts(facts) : []),
    said("Files touched", short(filesTouched.filter((file) => !listed.has(file))).join(", ")),
  ].filter((part) => part.text);
  const by = `${handoff.automatic ? "Written automatically for" : "Written by"} ${person(handoff.agent, handoff.machine)}`;
  return {
    heading: `## Latest handoff: ${named(item)}, ${item.status}\n${by}, ${time(handoff.createdAt)}.`,
    parts,
    gap: "\n",
    what: "part",
    where: `get_work (id: ${item.id}) has the rest.`,
    first: 1500,
  };
}

/** The rules, and the task the session holds with what was recorded for it. */
async function shortBrief(db: Db, workspaceId: string, project: ProjectRow, run: Run | undefined, writes: BatchItem<"sqlite">[]) {
  const work = run?.workItemId ?? "";
  const [r1, r2, r3, r4, r5, r6, [item], [claim], runs, checks] = await db.batch([
    ...briefReads(db, workspaceId, project.id),
    db.select().from(workItems).where(and(eq(workItems.id, work), eq(workItems.workspaceId, workspaceId))),
    db.select().from(sessions).where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active"), eq(sessions.workItemId, work))),
    ...factReads(db, work, { sessionId: run?.sessionId ?? undefined }),
    ...writes,
  ]);
  const sections = rulesSection(toBrief([r1, r2, r3, r4, r5, r6]).rules, project.slug);
  if (run && item) {
    const facts = readFacts(runs[0], checks);
    const body = item.body.trim();
    sections.push({
      heading: `## This session's task\n${taskLine(item, claim, run.sessionId)}.`,
      parts: [...(body ? [{ title: "Description", text: body }] : []), ...(facts ? factParts({ ...facts, stopped: null }) : [])],
      gap: "\n",
      what: "part",
      where: `get_work (id: ${item.id}) has the description.`,
      first: 2500,
    });
  } else if (run) {
    sections.push({ heading: "This session has no task.", parts: [], gap: "", what: "", where: "" });
  }
  return sections;
}

async function fullBrief(db: Db, workspaceId: string, project: ProjectRow, run: Run | undefined, writes: BatchItem<"sqlite">[]) {
  // Read again, because the session may just have claimed its task.
  const own = sql`(SELECT session_id FROM agent_runs WHERE id = ${run?.id ?? ""})`;
  const [r1, r2, r3, r4, r5, r6, notes, open, claims, [latest], runs, checks, [current]] = await db.batch([
    ...briefReads(db, workspaceId, project.id),
    listNotes(db, workspaceId, project.id),
    db
      .select({ id: workItems.id, title: workItems.title, status: workItems.status })
      .from(workItems)
      .where(
        and(
          eq(workItems.workspaceId, workspaceId),
          or(
            and(eq(workItems.projectId, project.id), inArray(workItems.status, ["active", "next", "blocked"])),
            // Whatever its status or project, a task this session holds is shown.
            sql`${workItems.id} = (SELECT work_item_id FROM sessions WHERE id = ${own} AND status = 'active')`,
          ),
        ),
      )
      .orderBy(desc(workItems.updatedAt)),
    db.select().from(sessions).where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active"))),
    // In a batch, two columns with the same name would come back as one.
    db
      .select({ handoff: handoffs, title: sql<string>`${workItems.title}`.as("work_title"), status: sql<string>`${workItems.status}`.as("work_status") })
      .from(handoffs)
      .innerJoin(workItems, eq(workItems.id, handoffs.workItemId))
      .where(eq(workItems.projectId, project.id))
      .orderBy(desc(handoffs.createdAt))
      .limit(1),
    ...tasklessReads(db, workspaceId, project.id, run?.id ?? ""),
    db.select({ session: agentRuns.sessionId }).from(agentRuns).where(eq(agentRuns.id, run?.id ?? "")),
    ...writes,
  ]);
  const brief = toBrief([r1, r2, r3, r4, r5, r6]);
  const { slug } = project;
  const sections = rulesSection(brief.rules, slug);
  if (latest) {
    const { handoff, title, status } = latest;
    sections.push(handoffSection({ id: handoff.workItemId, title, status }, serializeHandoff(handoff)));
  }

  const taskless = runs[0]?.run;
  const endedAt = taskless ? (taskless.endedAt ?? 0) + (taskless.clockOffset ?? 0) : 0;
  const facts = endedAt > (latest?.handoff.createdAt ?? 0) && readFacts(runs[0], checks);
  // Its commits can turn out to be a subagent's, for that one's task.
  if (facts && (facts.commits.length || facts.uncommitted.length || facts.checks.length)) {
    const heading = `## Last session, no task claimed\n${person(taskless.agent, taskless.machine)}, ended ${time(endedAt)}.`;
    sections.push({ heading, parts: factParts(facts), gap: "\n", what: "part", where: "", first: 800 });
  }

  const claimOf = (item: Item) => claims.find((claim) => claim.workItemId === item.id);
  const isOwn = (item: Item) => Boolean(current?.session) && claimOf(item)?.id === current.session;
  const work = [...open.filter(isOwn), ...open.filter((item) => !isOwn(item))].map((item) => ({
    title: clip(oneLine(item.title), LONGEST_TITLE - 1),
    text: `- ${taskLine(item, claimOf(item), current?.session)}`,
  }));
  if (work.length) {
    sections.push({ heading: "## Open work", parts: work, gap: "\n", what: "task", where: `list_work (project: "${slug}") has them all.`, first: 1500 });
  }
  const pages = (heading: string, what: string, where: string, entries: Array<{ id: string; title: string; body: string }>) => {
    const parts = entries.map(({ id, title, body }) => ({ title: oneLine(title), text: `### ${oneLine(title)} (${id})\n${body.trim()}`.trim() }));
    if (parts.length) sections.push({ heading, parts, gap: "\n\n", what, where });
  };
  pages("## Notes", "note", `search_notes (project: "${slug}") finds them.`, notesForBrief(notes, Infinity).full);
  pages("## Context", "page", `get_workspace_brief (project: "${slug}") has the text.`, brief.context);
  return sections;
}

/** The project's own checks. A broken list counts as none. */
function ownChecks(project: ProjectRow): string[] {
  try {
    const checks: unknown = JSON.parse(project.requiredChecks);
    return Array.isArray(checks) && checks.every((check) => typeof check === "string") ? checks : [];
  } catch {
    return [];
  }
}

/** Saves that a session started and returns its brief. A read-only connection gets the brief and stores nothing. */
export async function sessionBrief(
  db: Db,
  workspaceId: string,
  start: Start,
  token: typeof apiTokens.$inferSelect,
): Promise<{ text: string; project: string | null; checks: string[]; notice?: string }> {
  const readOnly = isReadOnly(token);
  const started = readOnly ? undefined : await startRun(db, workspaceId, start, token);
  const { run, notice } = started ?? {};
  const projects = started?.projects ?? (await projectsByAge(db, workspaceId));
  const project =
    pickProject(projects, { repoUrl: start.repo, project: start.project }) ?? projects.find((row) => row.id === run?.projectId);
  if (!project) {
    if (run) await db.batch(startWrites(db, run, undefined));
    return { text: readOnly ? NO_PROJECT_READ_ONLY : NO_PROJECT, project: null, checks: [] };
  }

  const compact = start.source === "compact";
  const head = [
    `Versolle brief for ${clip(oneLine(project.name), LONGEST_TITLE)}. open_project has already run: don't call it again. The project's slug is "${project.slug}".`,
    notice && clip(notice, 600),
    readOnly
      ? `This connection is read-only: you can look at everything and change nothing. ${READ_ONLY_RULES}`
      : "Run tests and other checks on their own, without pipes: after `pnpm test | tail`, Versolle can't tell whether the tests passed.",
    compact && "Notes and context are left out after a compaction. search_notes and get_workspace_brief have them.",
  ];
  const writes = run ? [...startWrites(db, run, project.id)] : [];
  const sections = await (compact ? shortBrief : fullBrief)(db, workspaceId, project, run, writes);
  return { text: fit(head.filter(Boolean).join("\n"), sections), project: project.slug, checks: ownChecks(project), ...(notice && { notice }) };
}
