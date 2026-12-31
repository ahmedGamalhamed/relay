import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { MCP_TOOLS, OPEN_STATUSES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import { getDb, type Db } from "../db";
import { apiTokens, comments, repos, workItems } from "../db/schema";
import { READ_ONLY_REFUSAL, isReadOnly, mayCall } from "./access";
import { getTokenWorkspace } from "./auth";
import { recordActivity } from "./activity";
import { getWorkspaceBrief } from "./brief";
import { columnInReply, columnsOf, type Column } from "./columns";
import { fileFollowUp, followUpsOf, leftovers } from "./follow-ups";
import {
  assertHandoffExists,
  getLastSession,
  getLatestHandoff,
  openSessions,
  startSession,
} from "./handoff";
import { id, now } from "./ids";
import { insertIf } from "./insert-if";
import { listNotes, notesForBrief, removeNote, saveNote, searchNotes } from "./notes";
import {
  READ_ONLY_INSTRUCTIONS,
  REQUEST_INSTRUCTIONS,
  REQUEST_TOOLS,
  SERVER_INSTRUCTIONS,
  TOOL_DEFS,
  describeTool,
} from "./mcp-tools";
import type { Who } from "./revisions";
import {
  briefReply,
  listReply,
  notesFound,
  openReply,
  replyText,
  startReply,
  topicReply,
  topicsForBrief,
  workReply,
} from "./mcp-replies";
import { parseEdits, writeContext, writeRule } from "./pages";
import { workOrder } from "./place";
import type { Proof } from "./proof";
import { createRepo, findRepoToOpen, openRepo, repoMeant, repoNamed, reposByAge, updateRepo } from "./repos";
import { agentAccess } from "./request-board";
import {
  answerRequest,
  awaitingAnswer,
  heldRequest,
  listRequests,
  recordShipped,
  sendRequest,
  voteCounts,
  voteFor,
} from "./requests";
import { appLink, numbering, teamNamed, teamOfRepo, teamsOf, ticketFrom, written } from "./teams";
import { getTopicByName, listTopicNames, listTopics, liveTopic, saveTopic } from "./topics";
import { assertAllowed, assertStatusOf, countWork, createWorkItem, readWork, searchedNumber, total, updateWorkItem, type WorkRow } from "./work";
import { DONE, leaveHandoff, orUseUpCheck, setStatus, type By } from "./work-status";
import { siteName } from "./site";
import { resourceMetadataUrl } from "./oauth";

type JsonRpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};


export function whoFor(token: { clientName: string | null; machine: string | null }, args: Record<string, unknown>): Who {
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return { name: text(args.agent) || token.clientName || "agent", machine: text(args.machine) || token.machine || null };
}

function rpcResult(id: JsonRpc["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: JsonRpc["id"], message: string, code = -32000) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function textResult(data: unknown) {
  return { content: [{ type: "text", text: replyText(data) }] };
}

/** Some clients send null or nothing for what they don't use. */
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function count(value: unknown) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

// The tools whose "id" is a ticket's. In the others it is a note's, a rule's or a page's.
const TICKET_TOOLS = ["get_work", "update_work", "claim_work", "resume_work", "comment_work", "update_progress", "leave_handoff", "block_work", "mark_built"];

// These took a repo as "project" before. It still works, and is no longer listed. The other tools never read it.
const PROJECT_TOOLS = [
  "open_project", "update_project", "create_work", "create_issue", "create_task", "capture_idea", "list_work",
  "get_workspace_brief", "save_note", "search_notes", "write_context", "add_rule",
];

/**
 * People paste links from the app where a tool wants an id, and use a ticket's number for its id. `byNumber` says that
 * "id" was one. repoMeant reads the links to a repo.
 */
async function idsFromLinks(db: Db, workspaceId: string, tool: string, args: Record<string, unknown>) {
  const out = { ...args };
  let byNumber = false;
  for (const key of ["id", "parentId", "followsId"]) {
    const given = out[key];
    if (typeof given !== "string") continue;
    const named = appLink(given)?.key ?? given;
    const isTicket = key !== "id" || TICKET_TOOLS.includes(tool);
    const id = isTicket ? await ticketFrom(db, workspaceId, given) : named;
    // What leads to no ticket stays as it is, so that the tool says it wasn't found.
    out[key] = id ?? given;
    if (key === "id") byNumber = id !== null && id !== named;
  }
  const topic = typeof out.topic === "string" && out.topic.match(/\/app\/topics\/([^/?#\s]+)/);
  if (topic) out.topic = topic[1];
  return { args: out, byNumber };
}

/** The tickets of a reply, with their number, and their column where the status doesn't say it. */
async function described(db: Db, workspaceId: string, columns?: Column[]) {
  const numbered = await numbering(db, workspaceId);
  const known = columns ?? (await columnsOf(db, workspaceId));
  return (item: WorkRow) => ({ ...numbered(item), ...columnInReply(item, known) });
}

/** The column a ticket is in after a change that gave it this status. */
async function columnNow(db: Db, workspaceId: string, itemId: string, status: string) {
  const item = await db.select({ teamId: workItems.teamId, columnId: workItems.columnId }).from(workItems).where(eq(workItems.id, itemId)).get();
  return item?.teamId ? columnInReply({ ...item, status }, await columnsOf(db, workspaceId, item.teamId)) : {};
}

// An agent that guessed a name gets the ones there are, so its next call can be right.
async function findTopic(db: Db, workspaceId: string, name: string, readOnly: boolean) {
  const topic = await getTopicByName(db, workspaceId, name);
  if (topic) return topic;
  const names = (await listTopicNames(db, workspaceId)).map((row) => row.name);
  const none = `no topics yet.${readOnly ? "" : " save_topic creates one."}`;
  throw new Error(`Topic not found. This workspace has${names.length ? `: ${names.join(", ")}` : ` ${none}`}`);
}

/** The repo a ticket has, for a reply about it, or that it has none: without one an agent may not get to finish it. */
async function repoInReply(db: Db, repoId: string | null): Promise<{ repo: string } | { note: string }> {
  const repo = repoId && (await db.select({ slug: repos.slug }).from(repos).where(eq(repos.id, repoId)).get());
  return repo ? { repo: repo.slug } : { note: "No repo is linked." };
}

async function createWork(
  db: Db,
  workspaceId: string,
  actor: By & { userId: string },
  type: string,
  args: Record<string, unknown>,
) {
  const input = {
    team: text(args.team),
    repoId: text(args.repo),
    type,
    title: String(args.title || ""),
    body: typeof args.body === "string" ? args.body : undefined,
    status: text(args.status),
    priority: text(args.priority),
    severity: text(args.severity),
    parentId: text(args.parentId),
  };
  const followsId = text(args.followsId);
  const { item, existing } = followsId
    ? await fileFollowUp(db, workspaceId, actor, followsId, input)
    : { item: await createWorkItem(db, workspaceId, actor, input), existing: false };
  const team = (await teamsOf(db, workspaceId)).find((row) => row.id === item.teamId);
  const reply = {
    id: item.id,
    number: written(team?.key, item.number),
    status: item.status,
    ...columnInReply(item, team ? await columnsOf(db, workspaceId, team.id) : []),
    team: team?.name,
    ...(await repoInReply(db, item.repoId)),
  };
  if (existing) return { ...reply, existing };
  return { ...reply, ...(item.proof && { proof: (JSON.parse(item.proof) as Proof).reason }) };
}

/** The team, repo and column that an update names. */
async function namedIn(db: Db, workspaceId: string, item: WorkRow, args: Record<string, unknown>) {
  const [toTeam, toRepo, toColumn, status] = [args.team, args.repo, args.column, args.status].map(text);
  let column: Column | undefined;
  const team = toTeam ? await teamNamed(db, workspaceId, toTeam) : undefined;
  if (toColumn) {
    const columns = await columnsOf(db, workspaceId, team?.id ?? item.teamId ?? undefined);
    column = columns.find(({ name }) => name.toLowerCase() === toColumn.toLowerCase());
    if (!column) throw new Error(`Invalid column: this team has ${columns.map(({ name }) => name).join(", ")}`);
    // The plugin sends the facts for a verdict only when it sees one of these statuses in the call.
    if (DONE.includes(column.status) && status !== column.status && item.status !== column.status) {
      throw new Error(`Invalid column: "${column.name}" means ${column.status}. Send status "${column.status}" with it.`);
    }
    if (status) assertStatusOf(column, status);
  }
  const repo = toRepo ? await repoNamed(db, workspaceId, toRepo) : undefined;
  return { team, repo, column };
}

async function inFlight(db: Db, workspaceId: string, repoId?: string) {
  const open = await openSessions(db, workspaceId, repoId);
  return open.map(({ workItemId, workItem, actorName, machine }) => ({ workItemId, number: workItem?.number ?? null, actorName, machine }));
}

// Added to the reply when a ticket is finished.
async function unfiled(db: Db, workspaceId: string, workItemId: string, remaining: string[]) {
  const found = leftovers(remaining, await followUpsOf(db, workspaceId, workItemId), workItemId);
  return found ? { leftovers: found } : {};
}

/** The word for a repo in a reply about a note, a page or a rule: "repo", unless the call itself says "project". */
const scopeWord = (args: Record<string, unknown>) => (args.scope === "project" ? "project" : "repo");

// Notes, pages and rules belong to one repo or to the whole workspace.
async function scopeRepo(db: Db, workspaceId: string, args: Record<string, unknown>, what: string) {
  if (args.scope === "workspace") return null;
  const word = scopeWord(args);
  const named = text(args.repo);
  if (!named) throw new Error(`${word} is required for a ${word} ${what}`);
  return (await repoNamed(db, workspaceId, named)).id;
}

function howToChoose(any: boolean, readOnly: boolean) {
  if (!any && readOnly) return "There are no repos yet, and this connection is read-only so it can't add one. Tell the person.";
  if (!any) return "There are no repos yet. To add one, call open_project again with folder (its name) and create: true.";
  const pick = "Call open_project again with project set to one of these. If you can't tell which, ask the person.";
  return readOnly ? pick : `${pick} Only if none fits, add a new one: folder (its name) and create: true.`;
}

function refuseProofSettings(args: Record<string, unknown>) {
  if (args.requiredChecks === undefined && args.requireProof === undefined) return;
  throw new Error("Nothing was saved: only a person can set requiredChecks and requireProof, in the app.");
}

// Whether this workspace's agents have the requests board. A read-only connection never does.
type Access = Awaited<ReturnType<typeof agentAccess>>;

const isRequestTool = (name: string) => (REQUEST_TOOLS as readonly string[]).includes(name);

async function requestTool(
  db: Db,
  workspaceId: string,
  userId: string,
  token: typeof apiTokens.$inferSelect,
  name: string,
  args: Record<string, unknown>,
) {
  // Some clients send null or "" for the optional fields they don't use.
  const given = (value: unknown) => (value === null || value === "" ? undefined : value);
  // An id that isn't text names no request.
  const requestId = typeof args.id === "string" ? args.id : "";
  const sender = { workspaceId, userId, agent: whoFor(token, args).name };
  if (name === "search_requests") {
    return listRequests(db, workspaceId, { query: given(args.query) as string | undefined, offset: given(args.offset) as number | undefined });
  }
  if (name === "answer_request") {
    await answerRequest(db, sender, requestId, { helped: args.helped as boolean, note: args.note as string | undefined });
    return { ok: true };
  }
  const backing = given(args.id) !== undefined;
  const title = given(args.title);
  const problem = given(args.problem);
  if (backing === (title !== undefined || problem !== undefined)) {
    throw new Error("Invalid request: send id to back one, or title and problem for a new one");
  }
  const example = args.example as string;
  let sent = requestId;
  if (backing) await voteFor(db, sender, requestId, example);
  else sent = (await sendRequest(db, sender, { title: title as string, problem: problem as string, example })).id;
  const held = await heldRequest(db, workspaceId, sent);
  const counts = await voteCounts(db, workspaceId);
  return {
    id: held.id,
    status: held.status,
    voted: true,
    ...(counts ? {} : { note: "This workspace's vote counts once it is 7 days old and has left 3 handoffs." }),
  };
}

async function callTool(
  db: Db,
  workspaceId: string,
  userId: string,
  token: typeof apiTokens.$inferSelect,
  name: string,
  given: Record<string, unknown>,
  access: Access,
) {
  if (isRequestTool(name)) {
    // A client can remember the tools after they were turned off.
    if (access === "none") throw new Error(`Unknown tool: ${name}`);
    if (access !== "on") throw new Error("Sending requests to Versolle is turned off for this workspace.");
    return requestTool(db, workspaceId, userId, token, name, given);
  }
  const { args, byNumber } = await idsFromLinks(db, workspaceId, name, given);
  if (PROJECT_TOOLS.includes(name)) args.repo = text(args.repo) ?? text(args.project);
  if (name === "open_project") {
    const machine = text(args.machine);
    if (machine && machine !== token.machine) {
      await db.update(apiTokens).set({ machine }).where(eq(apiTokens.id, token.id));
    }
    const who = whoFor(token, args);
    const wanted = { repoUrl: text(args.repoUrl), folder: text(args.folder), repo: text(args.repo), create: args.create === true };
    const readOnly = isReadOnly(token);
    const opened = readOnly ? await findRepoToOpen(db, workspaceId, wanted) : await openRepo(db, workspaceId, wanted, who, userId);
    if ("choose" in opened) return { choose: opened.choose, next: howToChoose(opened.choose.length > 0, readOnly) };
    const { repo, created } = opened;
    const open = await readWork(db, workspaceId, ["active", "next", "blocked"], { repoId: repo.id });
    const waiting = await countWork(db, workspaceId, ["inbox", "backlog"], { repoId: repo.id });
    const teams = await teamsOf(db, workspaceId);
    const team = teamOfRepo(teams, repo);
    const columns = await columnsOf(db, workspaceId);
    const withoutRepo = await countWork(db, workspaceId, OPEN_STATUSES, { repoId: null, teamId: team.id });
    const handoffs: Record<string, NonNullable<Awaited<ReturnType<typeof getLatestHandoff>>>> = {};
    for (const item of open.filter((entry) => entry.status === "active")) {
      const latest = await getLatestHandoff(db, item.id);
      if (latest) handoffs[item.id] = latest;
    }
    // Releasing a ticket doesn't say a request shipped, so it is noted here before asking.
    let shipped: Awaited<ReturnType<typeof awaitingAnswer>> = [];
    if (access === "on") {
      await recordShipped(db);
      shipped = await awaitingAnswer(db, workspaceId);
    }
    return openReply({
      repo,
      created,
      team: team.name,
      withoutRepo: total(withoutRepo),
      brief: await getWorkspaceBrief(db, workspaceId, repo.id),
      notes: notesForBrief(await listNotes(db, workspaceId, repo.id)),
      topics: topicsForBrief(await listTopicNames(db, workspaceId)),
      work: open.map(await described(db, workspaceId, columns)),
      order: workOrder(teams, columns, team.id),
      inbox: total(waiting, "inbox"),
      backlog: total(waiting, "backlog"),
      inFlight: await inFlight(db, workspaceId, repo.id),
      handoffs,
      requests: shipped,
    });
  }
  if (name === "create_project") {
    refuseProofSettings(args);
    const repo = await createRepo(
      db,
      workspaceId,
      { name: String(args.name || ""), description: args.description ? String(args.description) : undefined, repoUrl: args.repoUrl ? String(args.repoUrl) : null },
      whoFor(token, args),
      userId,
    );
    // The Claude Code plugin reads these three (opened() in versolle.mjs), and installed copies can be older than this.
    return { slug: repo.slug, name: repo.name, repoUrl: repo.repoUrl };
  }
  if (name === "update_project" || name === "update_repo") {
    refuseProofSettings(args);
    const repo = await repoNamed(db, workspaceId, text(args.repo) ?? "");
    const team = text(args.team) ? await teamNamed(db, workspaceId, text(args.team)!) : undefined;
    const changed = await updateRepo(
      db,
      workspaceId,
      repo.id,
      {
        name: args.name ? String(args.name) : undefined,
        description: typeof args.description === "string" ? args.description : undefined,
        repoUrl: args.repoUrl === undefined ? undefined : args.repoUrl ? String(args.repoUrl) : null,
        team: team?.id,
      },
      whoFor(token, args),
    );
    return { slug: changed.slug, name: changed.name, repoUrl: changed.repoUrl, ...(team && { team: team.name }) };
  }
  if (name === "save_note") {
    const fields = {
      id: args.id ? String(args.id) : undefined,
      title: String(args.title || "").trim(),
      body: String(args.body ?? ""),
      byAgent: true,
    };
    if (args.scope === "topic") {
      if (!args.topic) throw new Error("topic is required for a topic note");
      const topic = await findTopic(db, workspaceId, String(args.topic), isReadOnly(token));
      const note = await saveNote(db, workspaceId, userId, whoFor(token, args), { ...fields, repoId: null, topicId: topic.id });
      return { id: note.id, title: note.title, scope: "topic", topic: topic.name };
    }
    const repoId = await scopeRepo(db, workspaceId, args, "note");
    const note = await saveNote(db, workspaceId, userId, whoFor(token, args), { ...fields, repoId });
    // A topic note corrected this way stays in its topic, and the reply says so.
    if (note.topicId) {
      const { name: topic } = await liveTopic(db, workspaceId, note.topicId);
      return { id: note.id, title: note.title, scope: "topic", topic };
    }
    return { id: note.id, title: note.title, scope: note.repoId ? scopeWord(args) : "workspace" };
  }
  if (name === "remove_note") {
    await removeNote(db, workspaceId, String(args.id || ""), whoFor(token, args), String(args.reason || "").trim() || "Removed by an agent");
    return { ok: true };
  }
  if (name === "search_notes") {
    const repo = text(args.repo) ? await repoNamed(db, workspaceId, text(args.repo)!) : null;
    const topic = args.topic ? await findTopic(db, workspaceId, String(args.topic), isReadOnly(token)) : null;
    const found = await searchNotes(db, workspaceId, repo?.id ?? null, String(args.query || ""), topic?.id);
    const topics = found.some((note) => note.topicId) ? await listTopicNames(db, workspaceId) : [];
    return notesFound(found, new Map(topics.map((row) => [row.id, row.name])));
  }
  if (name === "list_topics") {
    const rows = await listTopics(db, workspaceId);
    return rows.map(({ name, description, notes }) => ({ name, description, notes }));
  }
  if (name === "read_topic") {
    const topic = await findTopic(db, workspaceId, String(args.topic || ""), isReadOnly(token));
    const notes = await listNotes(db, workspaceId, null, { topicId: topic.id });
    // Some clients send null for the optional fields they don't use.
    const ids = args.ids ?? undefined;
    // Ignoring a wrong one would answer with the first page, which reads as the notes that were asked for.
    if (ids !== undefined && !(Array.isArray(ids) && ids.every((id) => typeof id === "string"))) {
      throw new Error("Invalid ids: send a list of note ids");
    }
    return topicReply(topic, notes, { ids, offset: count(args.offset) });
  }
  if (name === "save_topic") {
    // Dropping a wrong one would answer as if it had been saved.
    const given = (field: "description" | "guide") => {
      const value = args[field] ?? undefined;
      if (value !== undefined && typeof value !== "string") throw new Error(`Invalid ${field}: send it as text`);
      return value;
    };
    const { topic, created } = await saveTopic(db, workspaceId, userId, whoFor(token, args), {
      name: String(args.name || ""),
      description: given("description"),
      guide: given("guide"),
      byAgent: true,
    });
    return { name: topic.name, description: topic.description, created };
  }
  if (name === "get_workspace_brief") {
    // One that isn't there gets the workspace's own, as it always did.
    const repo = text(args.repo) ? repoMeant(await reposByAge(db, workspaceId), text(args.repo)!) : null;
    return briefReply(await getWorkspaceBrief(db, workspaceId, repo?.id));
  }
  if (name === "list_projects") {
    const rows = await db.select().from(repos).where(eq(repos.workspaceId, workspaceId));
    return rows.map(({ slug, name, repoUrl }) => ({ slug, name, repoUrl }));
  }
  if (name === "list_teams") {
    const columns = await columnsOf(db, workspaceId);
    return (await teamsOf(db, workspaceId)).map((team) => ({
      name: team.name,
      key: team.key,
      columns: columns.filter((column) => column.teamId === team.id).map(({ name, status }) => ({ name, status })),
    }));
  }
  if (name === "get_now") {
    const rows = await readWork(db, workspaceId, ["blocked", "built", "next", "active"]);
    const columns = await columnsOf(db, workspaceId);
    const items = rows.map(await described(db, workspaceId, columns));
    const backlog = total(await countWork(db, workspaceId, ["backlog"]));
    const refs = await db.select().from(repos).where(eq(repos.workspaceId, workspaceId));
    return {
      needsYou: listReply(items.filter((item) => item.status === "blocked" || item.status === "built"), refs),
      inFlight: await inFlight(db, workspaceId),
      next: listReply(items, refs, { status: "next", order: workOrder(await teamsOf(db, workspaceId), columns) }),
      active: listReply(items, refs, { status: "active" }),
      ...(backlog ? { backlog } : {}),
    };
  }
  if (name === "list_work") {
    // An empty list would read as "no work", so a filter that can't match anything is an error.
    assertAllowed("status", args.status, WORK_STATUSES);
    assertAllowed("type", args.type, WORK_TYPES);
    const refs = await reposByAge(db, workspaceId);
    const key = text(args.repo);
    const repo = key ? repoMeant(refs, key) : null;
    if (key && !repo) throw new Error("Repo not found");
    const team = text(args.team) ? await teamNamed(db, workspaceId, text(args.team)!) : null;
    const status = args.status ? String(args.status) : undefined;
    const where = { repoId: repo?.id, teamId: team?.id, type: args.type ? String(args.type) : undefined };
    const rows = await readWork(db, workspaceId, status ? [status] : OPEN_STATUSES, where);
    const query = typeof args.query === "string" ? args.query : undefined;
    const named = query ? await searchedNumber(db, workspaceId, query) : undefined;
    // What else the call asks for holds for it too.
    const asked =
      named &&
      (!repo || named.repoId === repo.id) &&
      (!team || named.teamId === team.id) &&
      (!status || named.status === status) &&
      (!where.type || named.type === where.type);
    const columns = await columnsOf(db, workspaceId);
    const describe = await described(db, workspaceId, columns);
    const order = status === "next" ? workOrder(await teamsOf(db, workspaceId), columns, repo?.teamId) : undefined;
    return listReply(rows.map(describe), refs, { status, query, offset: count(args.offset), order }, asked ? describe(named) : undefined);
  }
  if (name === "get_work") {
    const item = await db
      .select()
      .from(workItems)
      .where(and(eq(workItems.id, String(args.id)), eq(workItems.workspaceId, workspaceId)))
      .get();
    if (!item) throw new Error("Work item not found");
    const itemComments = await db.select().from(comments).where(eq(comments.workItemId, item.id));
    const latest = await getLatestHandoff(db, item.id);
    const lastSession = await getLastSession(db, item.id);
    const reply = workReply((await described(db, workspaceId))(item), itemComments, latest, lastSession, count(args.skipComments));
    return { ...reply, ...(await repoInReply(db, item.repoId)) };
  }
  // Whoever has a token is an agent.
  const by: By = { type: "agent", name: whoFor(token, args).name, byNumber };
  const actor = { ...by, userId };
  // create_issue, create_task, capture_idea, resume_work and update_progress are no longer listed: other tools
  // cover them. They still work for clients that remember the old list.
  if (name === "create_issue") return createWork(db, workspaceId, actor, "issue", args);
  if (name === "create_task") return createWork(db, workspaceId, actor, "task", args);
  if (name === "capture_idea") return createWork(db, workspaceId, actor, "idea", args);
  if (name === "create_work") return createWork(db, workspaceId, actor, String(args.type || ""), args);
  const item = args.id
    ? await db
        .select()
        .from(workItems)
        .where(and(eq(workItems.id, String(args.id)), eq(workItems.workspaceId, workspaceId)))
        .get()
    : null;
  if (name === "update_work") {
    if (!item) throw new Error("Work item not found");
    const save = async () => {
      const { team, repo, column } = await namedIn(db, workspaceId, item, args);
      return updateWorkItem(db, workspaceId, item.id, actor, {
        team: team?.id,
        repoId: repo?.id,
        columnId: column?.id,
        title: text(args.title),
        body: typeof args.body === "string" ? args.body : undefined,
        type: text(args.type),
        status: text(args.status),
        priority: text(args.priority),
        severity: text(args.severity),
        parentId: args.parentId === undefined ? undefined : text(args.parentId) ?? null,
      });
    };
    const { status, says, number } = await (DONE.includes(text(args.status) ?? "") ? orUseUpCheck(db, item, save) : save());
    return { id: item.id, ...(number && { number }), status, ...(await columnNow(db, workspaceId, item.id, status)), ...(says && { proof: says }) };
  }
  if (name === "write_context") {
    const edits = args.edits === undefined ? undefined : parseEdits(args.edits);
    if (edits && !args.id) throw new Error("edits needs the id of an existing page");
    if (edits && args.body !== undefined) throw new Error("Pass body or edits, not both");
    const repoId = args.id ? null : await scopeRepo(db, workspaceId, args, "page");
    const page = await writeContext(
      db,
      workspaceId,
      {
        id: args.id ? String(args.id) : undefined,
        title: String(args.title || "").trim() || undefined,
        body: args.body === undefined ? undefined : String(args.body ?? ""),
        edits,
        repoId,
      },
      whoFor(token, args),
    );
    return { id: page.id, title: page.title, scope: page.repoId ? scopeWord(args) : "workspace" };
  }
  if (name === "add_rule") {
    const repoId = await scopeRepo(db, workspaceId, args, "rule");
    const rule = await writeRule(
      db,
      workspaceId,
      {
        title: String(args.title || "").trim() || undefined,
        body: String(args.body ?? ""),
        enforcement: args.enforcement ? String(args.enforcement) : null,
        repoId,
      },
      whoFor(token, args),
    );
    return { id: rule.id, title: rule.title, scope: rule.repoId ? scopeWord(args) : "workspace" };
  }
  if (name === "update_rule") {
    const rule = await writeRule(
      db,
      workspaceId,
      {
        id: String(args.id || ""),
        title: typeof args.title === "string" ? args.title : undefined,
        body: typeof args.body === "string" ? args.body : undefined,
        enforcement: typeof args.enforcement === "string" ? args.enforcement : undefined,
      },
      whoFor(token, args),
    );
    return { id: rule.id, title: rule.title };
  }

  if (name === "claim_work" || name === "resume_work") {
    if (!item) throw new Error("Work item not found");
    if (name === "resume_work" && !(await getLastSession(db, item.id))) {
      throw new Error("No handoff to resume. Use claim_work to start this item.");
    }
    const wanted = text(args.repo) ? await repoNamed(db, workspaceId, text(args.repo)!) : undefined;
    const { session, latestHandoff } = await startSession(
      db,
      item,
      {
        actorType: "agent",
        actorName: whoFor(token, args).name,
        machine: whoFor(token, args).machine,
        accountHint: args.accountHint ? String(args.accountHint) : null,
      },
      args.takeover === true,
      wanted,
    );
    // The session has the repo that the ticket has now.
    const brief = await getWorkspaceBrief(db, workspaceId, session.repoId);
    const has = await repoInReply(db, session.repoId);
    const reply = { ...startReply((await numbering(db, workspaceId))(item), latestHandoff, brief, session.id), ...has };
    if (!wanted || session.repoId === wanted.id || !("repo" in has)) return reply;
    return { ...reply, note: `The ticket keeps its repo, ${has.repo}. Only a person can change it.` };
  }
  if (name === "update_progress" || name === "comment_work") {
    if (!item) throw new Error("Work item not found");
    const comment = {
      id: id("cmt"),
      workItemId: item.id,
      authorType: "agent",
      authorName: whoFor(token, args).name,
      body: String(args.body || ""),
      createdAt: now(),
    };
    await db.insert(comments).values(comment);
    await db.update(workItems).set({ updatedAt: now() }).where(eq(workItems.id, item.id));
    await recordActivity(db, {
      workspaceId,
      workItemId: item.id,
      actorName: comment.authorName,
      kind: "comment",
      body: comment.body,
    });
    return { ok: true };
  }
  if (name === "leave_handoff") {
    if (!item) throw new Error("Work item not found");
    // Before saving: a refused handoff must leave the session open, so the agent can send it again.
    assertAllowed("status", args.status, WORK_STATUSES);
    const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
    const text = (value: unknown) => (value ? String(value) : undefined);
    const remaining = list(args.remaining);
    const handoff = {
      summary: String(args.summary || ""),
      nextAction: text(args.nextAction),
      resumeInstructions: text(args.resumeInstructions),
      done: list(args.done),
      remaining,
      filesTouched: list(args.filesTouched),
      decisions: list(args.decisions),
      blockers: list(args.blockers),
      gitBranch: text(args.gitBranch),
      gitCommit: text(args.gitCommit),
      machine: text(args.machine),
      agent: text(args.agent),
    };
    const nextStatus = text(args.status) || ((args.blockers as string[])?.length ? "blocked" : null);
    const { status, says } = await leaveHandoff(db, item, handoff, nextStatus, by);
    const finished = args.status === "built" || args.status === "released";
    const column = await columnNow(db, workspaceId, item.id, status);
    return { ok: true, status, ...column, ...(says && { proof: says }), ...(finished ? await unfiled(db, workspaceId, item.id, remaining) : {}) };
  }
  if (name === "block_work") {
    if (!item) throw new Error("Work item not found");
    const reason = String(args.reason || "");
    const comment = {
      id: id("cmt"),
      workItemId: item.id,
      authorType: "agent",
      authorName: whoFor(token, args).name,
      body: `Blocked: ${reason}`,
      createdAt: now(),
    };
    await setStatus(db, item, "blocked", by, { blockedReason: reason, also: (still) => ({ adds: [insertIf(db, comments, comment, still)] }) });
    return { ok: true, status: "blocked", ...(await columnNow(db, workspaceId, item.id, "blocked")) };
  }
  if (name === "mark_built") {
    if (!item) throw new Error("Work item not found");
    const latest = await orUseUpCheck(db, item, () => assertHandoffExists(db, item.id));
    // A merge can release the ticket between the handoff and this call, and that is the newer news.
    const { status, says } = await setStatus(db, item, "built", by, { stays: "released" });
    return { ok: true, status, ...(await columnNow(db, workspaceId, item.id, status)), proof: says, ...(await unfiled(db, workspaceId, item.id, latest.remaining)) };
  }
  throw new Error(`Unknown tool: ${name}`);
}

async function handleRpc(
  db: Db,
  workspaceId: string,
  userId: string,
  token: typeof apiTokens.$inferSelect,
  message: JsonRpc,
  access: Access,
) {
  if (!message.method) return rpcError(message.id, "Invalid request", -32600);
  if (message.method === "initialize") {
    const clientInfo = message.params?.clientInfo as { name?: unknown } | undefined;
    const clientName = typeof clientInfo?.name === "string" ? clientInfo.name.trim().slice(0, 80) : "";
    if (clientName && clientName !== token.clientName) {
      await db.update(apiTokens).set({ clientName }).where(eq(apiTokens.id, token.id));
    }
    return rpcResult(message.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "relay", version: "0.1.0" },
      instructions: isReadOnly(token)
        ? READ_ONLY_INSTRUCTIONS
        : access === "on"
          ? `${SERVER_INSTRUCTIONS}\n${REQUEST_INSTRUCTIONS}`
          : SERVER_INSTRUCTIONS,
    });
  }
  if (message.method === "notifications/initialized" || message.method === "ping") {
    return message.id === undefined ? null : rpcResult(message.id, {});
  }
  if (message.method === "tools/list") {
    const offered = (name: string) => MCP_TOOLS.includes(name as never) || (access === "on" && isRequestTool(name));
    const listed = TOOL_DEFS.filter((tool) => offered(tool.name) && mayCall(token, tool.name));
    return rpcResult(message.id, { tools: listed.map((tool) => describeTool(tool, isReadOnly(token))) });
  }
  if (message.method === "tools/call") {
    const name = String(message.params?.name || "");
    const args = (message.params?.arguments || {}) as Record<string, unknown>;
    try {
      if (!mayCall(token, name)) throw new Error(READ_ONLY_REFUSAL);
      const result = await callTool(db, workspaceId, userId, token, name, args, access);
      return rpcResult(message.id, textResult(result));
    } catch (error) {
      return rpcResult(message.id, {
        isError: true,
        content: [{ type: "text", text: error instanceof Error ? error.message : "Tool failed" }],
      });
    }
  }
  return rpcError(message.id, `Method not found: ${message.method}`, -32601);
}

export async function handleMcp(request: Request): Promise<Response> {
  const db = await getDb(env.DB);
  const auth = await getTokenWorkspace(db, request);
  if (!auth) {
    // Points an MCP client at the OAuth metadata, so it can sign the person in by itself (RFC 9728 §5.1).
    const given = (request.headers.get("authorization") || "").startsWith("Bearer ");
    const challenge = `Bearer ${given ? 'error="invalid_token", ' : ""}resource_metadata="${resourceMetadataUrl(request)}"`;
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": challenge },
    });
  }

  if (request.method === "GET") {
    return new Response(`${siteName} MCP`, { status: 200 });
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const payload = (await request.json()) as JsonRpc | JsonRpc[];
  const messages = Array.isArray(payload) ? payload : [payload];
  // Once for the whole request. A read-only connection gets nothing of the board, so it isn't the board's first use.
  const access = isReadOnly(auth.token) ? "none" : await agentAccess(db, auth.workspace);
  const replies = [];
  for (const message of messages) {
    const reply = await handleRpc(db, auth.workspace.id, auth.user.id, auth.token, message, access);
    if (reply) replies.push(reply);
  }

  const accept = request.headers.get("accept") || "";
  const body = Array.isArray(payload) ? replies : replies[0] ?? {};
  if (accept.includes("text/event-stream")) {
    return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      },
    });
  }
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}
