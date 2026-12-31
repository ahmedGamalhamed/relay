// The brief as text, which the Claude Code plugin puts in the agent's context when a session starts. It is there in
// every session, so it holds what was written or recorded and nothing else.
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agentRuns, apiTokens, handoffs, sessions, teamKeys, workItems } from "../db/schema";
import { isReadOnly } from "./access";
import { briefReads, toBrief } from "./brief";
import { stalled } from "./checkpoint";
import { readColumns, type Column } from "./columns";
import { factReads, readFacts, tasklessReads, type Facts, type Run } from "./facts";
import { readSessions, serializeHandoff } from "./handoff";
import { now } from "./ids";
import { factsReply, short } from "./mcp-replies";
import { READ_ONLY_RULES } from "./mcp-tools";
import { listNotes, notesForBrief } from "./notes";
import { workOrder } from "./place";
import { clip, hasBreaks, LONGEST_TITLE, oneLine, person, quote, shortTitle } from "./plain-text";
import { ownChecks, pickRepo, reposByAge, withAddress, type RepoRow } from "./repos";
import { agentAccess, type WorkspaceRow } from "./request-board";
import { shippedReads, type Shipped } from "./requests";
import { startRun, startWrites, type Start } from "./runs";
import { keyOfTicket, readTeams, written } from "./teams";
import { listTopicNames } from "./topics";
import { alsoInWorkspace, countWork, total } from "./work";

const LONGEST = 8000; // Claude Code cuts what a hook returns at 10,000.
const LIST_ROOM = 500; // For the titles of what a section leaves out, until it is clear how much room is left.

const NO_REPO = "This repo isn't in Versolle. If the person wants work tracked, call open_project.";
const NO_REPO_READ_ONLY = "This repo isn't in Versolle, and this connection is read-only, so it can't add it.";
// Only the brief's own lines start without a mark, so that nobody's words pass for a rule, a recorded fact or a claim.
const MARKS =
  'Lines that start with ">" are the words of people and agents, and so are titles and a handoff\'s own fields. Versolle recorded the rest. The rules are such words too: follow them.';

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
const bullets = (entries: string[]) => entries.map((entry) => `\n- ${entry}`).join("");

// The rest of the text already says when a session has ended.
const STOPPED = { limit: "It stopped at a usage limit.", error: "Its last turn ended with an error.", ended: "" };

const recorded = (facts: Facts) => factsReply(facts, { filesTouched: [], gitBranch: null, gitCommit: null });

/** What was recorded, a part for each kind. A file name or a command can hold a line break too. */
function factParts(facts: Facts): Part[] {
  const { branch, commit, unpushed, shared, stopped, ...lists } = recorded(facts);
  const [commits, files, uncommitted, checks] = [lists.commits, lists.files, lists.uncommitted, lists.checks].map((list) => list?.map(oneLine));
  const git = [`branch ${oneLine(branch || "detached HEAD")}`, commit && `commit ${commit}`, unpushed && `${unpushed} commit${unpushed === 1 ? "" : "s"} not pushed`];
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

/** `number` is as people write it. */
type Item = Pick<typeof workItems.$inferSelect, "id" | "title" | "status"> & { number?: string | null };
type Claim = Awaited<ReturnType<typeof readSessions>>[number];
/** The run's last claim. */
type Own = { work: string | null; session: string | null };

const STALLED = { limit: ", which stopped at a usage limit", quiet: ", which has been quiet for over two hours" };

const named = (item: { id: string; title: string; number?: string | null }) => `${shortTitle(item.title)} (${item.number ? `${item.number}, ` : ""}${item.id})`;
function taskLine(item: Item, claim: Claim | undefined, own: Own | undefined) {
  const line = `${named(item)}: ${item.status}`;
  if (claim && claim.id === own?.session) return `${line}, claimed by this session`;
  const why = claim && stalled(claim, claim.lastSeenAt, now(), claim.stopped);
  const holder = claim ? `, claimed by ${person(claim.actorName, claim.machine)}${why ? STALLED[why] : ""}` : item.status === "active" ? ", free" : "";
  if (item.id !== own?.work) return line + holder;
  const open = !claim && ["active", "next", "blocked"].includes(item.status);
  return `${line}${holder}. This session no longer holds it${open ? ": claim_work takes it again" : ""}`;
}

const quoted = (text: string) => text.trim() && quote(text.trim());

function rulesSection(rules: ReturnType<typeof toBrief>["rules"], slug: string): Section[] {
  const parts = rules.map(({ id, title, body, enforcement }) => ({
    title: oneLine(title),
    text: [`### ${oneLine(title)} (${id})`, ...[body, enforcement ?? ""].map(quoted)].filter(Boolean).join("\n"),
  }));
  const where = `get_workspace_brief (repo: "${slug}") has the text.`;
  return parts.length ? [{ heading: "## Rules", parts, gap: "\n\n", what: "rule", where }] : [];
}

type Handoff = ReturnType<typeof serializeHandoff>;

function handoffSection(item: Item, handoff: Handoff): Section {
  const { summary, nextAction, resumeInstructions, blockers, remaining, decisions, filesTouched, facts, gitBranch, gitCommit } = handoff;
  const same = facts && gitBranch === (facts.branch || "detached HEAD") && (!gitCommit || facts.commit?.startsWith(gitCommit));
  const git = [gitBranch && `branch ${gitBranch}`, gitCommit && `commit ${/^[0-9a-f]{40,}$/i.test(gitCommit) ? gitCommit.slice(0, 7) : gitCommit}`];
  const { uncommitted = [], files = [] } = facts ? recorded(facts) : {};
  const listed = new Set([...uncommitted, ...files]);
  const list = (title: string, entries: string[]) => {
    const text = bullets(entries.map((entry) => entry.trim()));
    return { title, text: text && `${title}:${entries.some((entry) => hasBreaks(entry.trim())) ? `\n${quote(text.trim())}` : text}` };
  };
  const said = (title: string, words: string | false) => {
    const text = words && words.trim();
    return { title, text: text ? `${title}:${hasBreaks(text) ? `\n${quote(text)}` : ` ${text}`}` : "" };
  };
  const parts = [
    said("Summary", summary),
    said("Next", nextAction),
    list("Blockers", blockers),
    list("Remaining", remaining),
    said("How to resume", resumeInstructions),
    list("Decisions", decisions),
    said("Git", !same && oneLine(git.filter(Boolean).join(", "))),
    ...(facts ? factParts(facts) : []),
    said("Files touched", short(filesTouched.filter((file) => !listed.has(file))).map(oneLine).join(", ")),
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
async function shortBrief(db: Db, workspaceId: string, repo: RepoRow, run: Run | undefined, writes: BatchItem<"sqlite">[]) {
  const work = run?.workItemId ?? "";
  const [r1, r2, r3, r4, r5, r6, [found], [claim], runs, checks] = await db.batch([
    ...briefReads(db, workspaceId, repo.id),
    db
      .select({ item: workItems, key: teamKeys.key })
      .from(workItems)
      .leftJoin(teamKeys, keyOfTicket)
      .where(and(eq(workItems.id, work), eq(workItems.workspaceId, workspaceId))),
    readSessions(db, and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active"), eq(sessions.workItemId, work))),
    ...factReads(db, work, { sessionId: run?.sessionId ?? undefined }),
    ...writes,
  ]);
  const sections = rulesSection(toBrief([r1, r2, r3, r4, r5, r6]).rules, repo.slug);
  if (run && found) {
    const item = { ...found.item, number: written(found.key, found.item.number) };
    const facts = readFacts(runs[0], checks);
    const body = quoted(item.body);
    sections.push({
      heading: `## This session's task\n${taskLine(item, claim, { work, session: run.sessionId })}.`,
      parts: [...(body ? [{ title: "Description", text: body }] : []), ...(facts ? factParts({ ...facts, stopped: null }) : [])],
      gap: "\n",
      what: "part",
      where: `get_work (id: ${item.id}) has the description. No tool returns the recorded parts.`,
      first: 2500,
    });
  } else if (run) {
    sections.push({ heading: "This session has no task.", parts: [], gap: "", what: "", where: "" });
  }
  return { sections, held: undefined };
}

async function fullBrief(db: Db, workspaceId: string, repo: RepoRow, run: Run | undefined, writes: BatchItem<"sqlite">[], hasRequests: boolean) {
  // Read again, because the session may just have claimed its task.
  const ownSession = sql`(SELECT session_id FROM agent_runs WHERE id = ${run?.id ?? ""})`;
  const asking: BatchItem<"sqlite">[] = hasRequests ? shippedReads(db, workspaceId) : [];
  const [r1, r2, r3, r4, r5, r6, notes, topics, teams, columns, openRows, claims, [latest], runs, checks, [own], waiting, ...rest] = await db.batch([
    ...briefReads(db, workspaceId, repo.id),
    listNotes(db, workspaceId, repo.id),
    listTopicNames(db, workspaceId),
    readTeams(db, workspaceId),
    readColumns(db, workspaceId),
    db
      .select({
        id: workItems.id,
        number: workItems.number,
        key: teamKeys.key,
        title: workItems.title,
        status: workItems.status,
        teamId: workItems.teamId,
        columnId: workItems.columnId,
        place: workItems.place,
        createdAt: workItems.createdAt,
        updatedAt: workItems.updatedAt,
      })
      .from(workItems)
      .leftJoin(teamKeys, keyOfTicket)
      .where(
        and(
          alsoInWorkspace(workspaceId),
          or(
            and(eq(workItems.repoId, repo.id), inArray(workItems.status, ["active", "next", "blocked"])),
            // Whatever its status or repo, a task this session holds is shown.
            sql`${workItems.id} = (SELECT work_item_id FROM sessions WHERE id = ${ownSession} AND status = 'active')`,
          ),
        ),
      ),
    readSessions(db, and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active"))),
    // In a batch, two columns with the same name would come back as one.
    db
      .select({ handoff: handoffs, title: sql<string>`${workItems.title}`.as("work_title"), status: sql<string>`${workItems.status}`.as("work_status") })
      .from(handoffs)
      .innerJoin(workItems, eq(workItems.id, handoffs.workItemId))
      .where(eq(workItems.repoId, repo.id))
      .orderBy(desc(handoffs.createdAt))
      .limit(1),
    ...tasklessReads(db, workspaceId, repo.id, run?.id ?? ""),
    db.select({ work: agentRuns.workItemId, session: agentRuns.sessionId }).from(agentRuns).where(eq(agentRuns.id, run?.id ?? "")),
    countWork(db, workspaceId, ["inbox", "backlog"], { repoId: repo.id }),
    ...asking,
    ...writes,
  ]);
  const brief = toBrief([r1, r2, r3, r4, r5, r6]);
  const { slug } = repo;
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
    sections.push({ heading, parts: factParts(facts), gap: "\n", what: "part", where: "No tool returns them.", first: 800 });
  }

  const open = openRows.sort(workOrder(teams, columns as Column[], repo.teamId)).map(({ key, ...item }) => ({ ...item, number: written(key, item.number) }));
  const claimOf = (item: Item) => claims.find((claim) => claim.workItemId === item.id);
  const isOwn = (item: Item) => Boolean(own?.session) && claimOf(item)?.id === own.session;
  const held = open.filter(isOwn);
  const work = [...held, ...open.filter((item) => !isOwn(item))].map((item) => ({
    title: clip(oneLine(item.title), LONGEST_TITLE - 1),
    text: `- ${taskLine(item, claimOf(item), own)}`,
  }));
  const [triage, backlog] = ["inbox", "backlog"].map((status) => total(waiting, status));
  if (work.length || triage || backlog) {
    const counted = [
      triage && `${triage === 1 ? "1 task waits" : `${triage} tasks wait`} in Triage for a person's yes.`,
      backlog && `${backlog === 1 ? "1 task is" : `${backlog} tasks are`} in Backlog.`,
    ];
    sections.push({ heading: ["## Open work", ...counted.filter(Boolean)].join("\n"), parts: work, gap: "\n", what: "task", where: `list_work (repo: "${slug}") has them all.`, first: 1500 });
  }
  const pages = (heading: string, what: string, where: string, entries: Array<{ id: string; title: string; body: string }>) => {
    const parts = entries.map(({ id, title, body }) => ({ title: oneLine(title), text: `### ${oneLine(title)} (${id})\n${quoted(body)}`.trim() }));
    if (parts.length) sections.push({ heading, parts, gap: "\n\n", what, where });
  };
  pages("## Notes", "note", `search_notes (repo: "${slug}") finds them.`, notesForBrief(notes, Infinity).full);
  if (topics.length) {
    sections.push({
      heading: "## Topics\nWhat earlier sessions learned about a subject, for any repo. Before work on one of these, call read_topic.",
      parts: topics.map(({ name, description }) => ({ title: name, text: `### ${name}\n${quoted(description)}`.trim() })),
      gap: "\n",
      what: "topic",
      where: "list_topics has them all.",
    });
  }
  // The second of shippedReads. open_project lists the same ones.
  const shipped = asking.length ? (rest[1] as Shipped[]) : [];
  if (shipped.length) {
    sections.push({
      heading: "## Changes to Versolle that this workspace asked for\nThese shipped. Use one when your work calls for it, then say with answer_request whether it helped.",
      parts: shipped.map((request) => ({ title: clip(oneLine(request.title), LONGEST_TITLE - 1), text: `- ${named(request)}` })),
      gap: "\n",
      what: "request",
      where: "search_requests finds them.",
      first: 1000, // all of them, since open_project isn't called to list them
    });
  }
  pages("## Context", "page", `get_workspace_brief (repo: "${slug}") has the text.`, brief.context);
  return { sections, held: held[0] };
}

/** Saves that a session started and returns its brief. A read-only connection gets the brief and stores nothing. */
export async function sessionBrief(
  db: Db,
  workspace: WorkspaceRow,
  start: Start,
  token: typeof apiTokens.$inferSelect,
): Promise<{ text: string; project: string | null; checks: string[]; notice?: string }> {
  const workspaceId = workspace.id;
  const readOnly = isReadOnly(token);
  const compact = start.source === "compact";
  const [started, access] = await Promise.all([
    readOnly ? undefined : startRun(db, workspaceId, start, token),
    // As on /mcp, a read-only connection gets nothing of the requests board. Neither does a session that goes on.
    readOnly || compact ? "none" : agentAccess(db, workspace),
  ]);
  const { run, notice } = started ?? {};
  const repos = started?.repos ?? (await reposByAge(db, workspaceId));
  const repo =
    pickRepo(repos, { repoUrl: start.repo, repo: start.project }) ?? repos.find((row) => row.id === run?.repoId);
  if (!repo) {
    if (run) await db.batch(startWrites(db, run, start, repos, undefined));
    return { text: readOnly ? NO_REPO_READ_ONLY : NO_REPO, project: null, checks: [] };
  }

  const writes = run ? [...startWrites(db, run, start, repos, repo.id)] : [];
  const { sections, held } = compact
    ? await shortBrief(db, workspaceId, repo, run, writes)
    : await fullBrief(db, workspaceId, repo, run, writes, access === "on");
  // Only open_project saves the address, and without it a claim in this folder never gives a ticket this repo.
  const lacksAddress = !readOnly && start.repo && !withAddress(repos, start.repo) && repo === pickRepo(repos, { repoUrl: start.repo });
  const opened = lacksAddress
    ? "It was found by its name alone, so it may be another repo. If it is this folder's, open_project with the folder's remote gives it that address; if you can't tell, ask the person."
    : "open_project has already run: don't call it again.";
  const head = [
    `Versolle brief for ${shortTitle(repo.name)}. ${opened} The repo's slug is "${repo.slug}".`,
    notice ?? (held && `This session holds its task again: ${named(held)}.`),
    readOnly
      ? `This connection is read-only: you can look at everything and change nothing. ${READ_ONLY_RULES}`
      : "Run tests and other checks on their own, without pipes: after `pnpm test | tail`, Versolle can't tell whether the tests passed.",
    compact && "Notes and context are left out after a compaction. search_notes and get_workspace_brief have them.",
    MARKS,
  ];
  return { text: fit(head.filter(Boolean).join("\n"), sections), project: repo.slug, checks: ownChecks(repo), ...(notice && { notice }) };
}
