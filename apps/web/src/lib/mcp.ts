import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { MCP_TOOLS, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import { getDb, type Db } from "../db";
import { apiTokens, comments, projects, sessions, workItems } from "../db/schema";
import { READ_ONLY_REFUSAL, isReadOnly, mayCall } from "./access";
import { getTokenWorkspace } from "./auth";
import { recordActivity } from "./activity";
import { getWorkspaceBrief } from "./brief";
import { fileFollowUp, followUpsOf, leftovers } from "./follow-ups";
import {
  assertHandoffExists,
  getLastSession,
  getLatestHandoff,
  insertIf,
  startSession,
} from "./handoff";
import { id, now } from "./ids";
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
import type { Proof } from "./proof";
import { createProject, findProjectToOpen, openProject, updateProject } from "./projects";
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
import { getTopicByName, listTopicNames, listTopics, liveTopic, saveTopic } from "./topics";
import { assertAllowed, createWorkItem, updateWorkItem } from "./work";
import { leaveHandoff, setStatus, type By } from "./work-status";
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

function count(value: unknown) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

// People paste links from the app where a tool wants an id or a project slug.
function idsFromLinks(args: Record<string, unknown>) {
  const out = { ...args };
  for (const key of ["id", "parentId", "followsId", "project"]) {
    const link = typeof out[key] === "string" && (out[key] as string).match(/\/app\/(?:work|projects)\/([^/?#\s]+)/);
    if (link) out[key] = link[1];
  }
  const topic = typeof out.topic === "string" && out.topic.match(/\/app\/topics\/([^/?#\s]+)/);
  if (topic) out.topic = topic[1];
  return out;
}

async function findProject(db: Db, workspaceId: string, key: string) {
  const rows = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
  return rows.find((row) => row.id === key || row.slug === key) || null;
}

// An agent that guessed a name gets the ones there are, so its next call can be right.
async function findTopic(db: Db, workspaceId: string, name: string, readOnly: boolean) {
  const topic = await getTopicByName(db, workspaceId, name);
  if (topic) return topic;
  const names = (await listTopicNames(db, workspaceId)).map((row) => row.name);
  const none = `no topics yet.${readOnly ? "" : " save_topic creates one."}`;
  throw new Error(`Topic not found. This workspace has${names.length ? `: ${names.join(", ")}` : ` ${none}`}`);
}

async function createWork(
  db: Db,
  workspaceId: string,
  actor: By & { userId: string },
  type: string,
  args: Record<string, unknown>,
) {
  const project = await findProject(db, workspaceId, String(args.project || ""));
  if (!project) throw new Error("Project not found");
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const input = {
    projectId: project.id,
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
  if (existing) return { id: item.id, status: item.status, existing };
  return { id: item.id, status: item.status, ...(item.proof && { proof: (JSON.parse(item.proof) as Proof).reason }) };
}

// Added to the reply when a ticket is finished.
async function unfiled(db: Db, workspaceId: string, workItemId: string, remaining: string[]) {
  const found = leftovers(remaining, await followUpsOf(db, workspaceId, workItemId), workItemId);
  return found ? { leftovers: found } : {};
}

// Pages and rules belong to one project or to the whole workspace.
async function scopeProject(db: Db, workspaceId: string, args: Record<string, unknown>, what: string) {
  if (args.scope === "workspace") return null;
  if (!args.project) throw new Error(`project is required for a project ${what}`);
  const project = await findProject(db, workspaceId, String(args.project));
  if (!project) throw new Error("Project not found");
  return project.id;
}

function howToChoose(any: boolean, readOnly: boolean) {
  if (!any && readOnly) return "There are no projects yet, and this connection is read-only so it can't add one. Tell the person.";
  if (!any) return "There are no projects yet. To make one, call open_project again with folder (its name) and create: true.";
  const pick = "Call open_project again with project set to one of these. If you can't tell which, ask the person.";
  return readOnly ? pick : `${pick} Only if none fits, make a new one: folder (its name) and create: true.`;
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
  args: Record<string, unknown>,
  access: Access,
) {
  if (isRequestTool(name)) {
    // A client can remember the tools after they were turned off.
    if (access === "none") throw new Error(`Unknown tool: ${name}`);
    if (access !== "on") throw new Error("Sending requests to Versolle is turned off for this workspace.");
    return requestTool(db, workspaceId, userId, token, name, args);
  }
  if (name === "open_project") {
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const machine = text(args.machine);
    if (machine && machine !== token.machine) {
      await db.update(apiTokens).set({ machine }).where(eq(apiTokens.id, token.id));
    }
    const who = whoFor(token, args);
    const wanted = { repoUrl: text(args.repoUrl), folder: text(args.folder), project: text(args.project), create: args.create === true };
    const readOnly = isReadOnly(token);
    const opened = readOnly ? await findProjectToOpen(db, workspaceId, wanted) : await openProject(db, workspaceId, wanted, who);
    if ("choose" in opened) return { choose: opened.choose, next: howToChoose(opened.choose.length > 0, readOnly) };
    const { project, created } = opened;
    const items = await db.select().from(workItems).where(eq(workItems.projectId, project.id));
    const open = items.filter((item) => ["active", "next", "blocked"].includes(item.status));
    const activeSessions = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.projectId, project.id), eq(sessions.status, "active")));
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
      project,
      created,
      brief: await getWorkspaceBrief(db, workspaceId, project.id),
      notes: notesForBrief(await listNotes(db, workspaceId, project.id)),
      topics: topicsForBrief(await listTopicNames(db, workspaceId)),
      work: open,
      inbox: items.filter((item) => item.status === "inbox").length,
      inFlight: activeSessions.map(({ workItemId, actorName, machine }) => ({ workItemId, actorName, machine })),
      handoffs,
      requests: shipped,
    });
  }
  if (name === "create_project") {
    refuseProofSettings(args);
    const project = await createProject(
      db,
      workspaceId,
      { name: String(args.name || ""), description: args.description ? String(args.description) : undefined, repoUrl: args.repoUrl ? String(args.repoUrl) : null },
      whoFor(token, args),
    );
    // The Claude Code plugin reads these three (opened() in versolle.mjs), and installed copies can be older than this.
    return { slug: project.slug, name: project.name, repoUrl: project.repoUrl };
  }
  if (name === "update_project") {
    refuseProofSettings(args);
    const project = await findProject(db, workspaceId, String(args.project || ""));
    if (!project) throw new Error("Project not found");
    const changed = await updateProject(
      db,
      workspaceId,
      project.id,
      {
        name: args.name ? String(args.name) : undefined,
        description: typeof args.description === "string" ? args.description : undefined,
        repoUrl: args.repoUrl === undefined ? undefined : args.repoUrl ? String(args.repoUrl) : null,
      },
      whoFor(token, args),
    );
    return { slug: changed.slug, name: changed.name, repoUrl: changed.repoUrl };
  }
  if (name === "save_note") {
    const text = {
      id: args.id ? String(args.id) : undefined,
      title: String(args.title || "").trim(),
      body: String(args.body ?? ""),
      byAgent: true,
    };
    if (args.scope === "topic") {
      if (!args.topic) throw new Error("topic is required for a topic note");
      const topic = await findTopic(db, workspaceId, String(args.topic), isReadOnly(token));
      const note = await saveNote(db, workspaceId, userId, whoFor(token, args), { ...text, projectId: null, topicId: topic.id });
      return { id: note.id, title: note.title, scope: "topic", topic: topic.name };
    }
    const scope = args.scope === "workspace" ? "workspace" : "project";
    let projectId: string | null = null;
    if (scope === "project") {
      if (!args.project) throw new Error("project is required for a project note");
      const project = await findProject(db, workspaceId, String(args.project));
      if (!project) throw new Error("Project not found");
      projectId = project.id;
    }
    const note = await saveNote(db, workspaceId, userId, whoFor(token, args), { ...text, projectId });
    // A topic note corrected this way stays in its topic, and the reply says so.
    if (note.topicId) {
      const { name: topic } = await liveTopic(db, workspaceId, note.topicId);
      return { id: note.id, title: note.title, scope: "topic", topic };
    }
    return { id: note.id, title: note.title, scope: note.projectId ? "project" : "workspace" };
  }
  if (name === "remove_note") {
    await removeNote(db, workspaceId, String(args.id || ""), whoFor(token, args), String(args.reason || "").trim() || "Removed by an agent");
    return { ok: true };
  }
  if (name === "search_notes") {
    const project = args.project ? await findProject(db, workspaceId, String(args.project)) : null;
    if (args.project && !project) throw new Error("Project not found");
    const topic = args.topic ? await findTopic(db, workspaceId, String(args.topic), isReadOnly(token)) : null;
    const found = await searchNotes(db, workspaceId, project?.id ?? null, String(args.query || ""), topic?.id);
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
    const text = (field: "description" | "guide") => {
      const value = args[field] ?? undefined;
      if (value !== undefined && typeof value !== "string") throw new Error(`Invalid ${field}: send it as text`);
      return value;
    };
    const { topic, created } = await saveTopic(db, workspaceId, userId, whoFor(token, args), {
      name: String(args.name || ""),
      description: text("description"),
      guide: text("guide"),
      byAgent: true,
    });
    return { name: topic.name, description: topic.description, created };
  }
  if (name === "get_workspace_brief") {
    const project = args.project ? await findProject(db, workspaceId, String(args.project)) : null;
    return briefReply(await getWorkspaceBrief(db, workspaceId, project?.id));
  }
  if (name === "list_projects") {
    const rows = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
    return rows.map(({ slug, name, repoUrl }) => ({ slug, name, repoUrl }));
  }
  if (name === "get_now") {
    const items = await db.select().from(workItems).where(eq(workItems.workspaceId, workspaceId));
    const activeSessions = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")));
    const refs = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
    return {
      needsYou: listReply(items.filter((item) => item.status === "blocked" || item.status === "built"), refs),
      inFlight: activeSessions.map(({ workItemId, actorName, machine }) => ({ workItemId, actorName, machine })),
      next: listReply(items, refs, { status: "next" }),
      active: listReply(items, refs, { status: "active" }),
    };
  }
  if (name === "list_work") {
    // An empty list would read as "no work", so a filter that can't match anything is an error.
    assertAllowed("status", args.status, WORK_STATUSES);
    assertAllowed("type", args.type, WORK_TYPES);
    const rows = await db.select().from(workItems).where(eq(workItems.workspaceId, workspaceId));
    const refs = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
    const key = args.project ? String(args.project) : null;
    const project = key ? refs.find((row) => row.id === key || row.slug === key) : null;
    if (key && !project) throw new Error("Project not found");
    return listReply(rows, refs, {
      project: project?.id,
      status: args.status ? String(args.status) : undefined,
      type: args.type ? String(args.type) : undefined,
      query: typeof args.query === "string" ? args.query : undefined,
      offset: count(args.offset),
    });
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
    return workReply(item, itemComments, latest, lastSession, count(args.skipComments));
  }
  // Whoever has a token is an agent.
  const by: By = { type: "agent", name: whoFor(token, args).name };
  const actor = { ...by, userId };
  // create_issue, create_task, capture_idea, resume_work and update_progress are no longer listed: other tools
  // cover them. They still work for clients that remember the old list.
  if (name === "create_issue") return createWork(db, workspaceId, actor, "issue", args);
  if (name === "create_task") return createWork(db, workspaceId, actor, "task", args);
  if (name === "capture_idea") return createWork(db, workspaceId, actor, "idea", args);
  if (name === "create_work") return createWork(db, workspaceId, actor, String(args.type || ""), args);
  if (name === "update_work") {
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const itemId = String(args.id || "");
    const { status, says } = await updateWorkItem(db, workspaceId, itemId, actor, {
      title: text(args.title),
      body: typeof args.body === "string" ? args.body : undefined,
      type: text(args.type),
      status: text(args.status),
      priority: text(args.priority),
      severity: text(args.severity),
      parentId: args.parentId === undefined ? undefined : text(args.parentId) ?? null,
    });
    return { id: itemId, status, ...(says && { proof: says }) };
  }
  if (name === "write_context") {
    const edits = args.edits === undefined ? undefined : parseEdits(args.edits);
    if (edits && !args.id) throw new Error("edits needs the id of an existing page");
    if (edits && args.body !== undefined) throw new Error("Pass body or edits, not both");
    const projectId = args.id ? null : await scopeProject(db, workspaceId, args, "page");
    const page = await writeContext(
      db,
      workspaceId,
      {
        id: args.id ? String(args.id) : undefined,
        title: String(args.title || "").trim() || undefined,
        body: args.body === undefined ? undefined : String(args.body ?? ""),
        edits,
        projectId,
      },
      whoFor(token, args),
    );
    return { id: page.id, title: page.title, scope: page.projectId ? "project" : "workspace" };
  }
  if (name === "add_rule") {
    const projectId = await scopeProject(db, workspaceId, args, "rule");
    const rule = await writeRule(
      db,
      workspaceId,
      {
        title: String(args.title || "").trim() || undefined,
        body: String(args.body ?? ""),
        enforcement: args.enforcement ? String(args.enforcement) : null,
        projectId,
      },
      whoFor(token, args),
    );
    return { id: rule.id, title: rule.title, scope: rule.projectId ? "project" : "workspace" };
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

  const item = args.id
    ? await db
        .select()
        .from(workItems)
        .where(and(eq(workItems.id, String(args.id)), eq(workItems.workspaceId, workspaceId)))
        .get()
    : null;

  if (name === "claim_work" || name === "resume_work") {
    if (!item) throw new Error("Work item not found");
    if (name === "resume_work" && !(await getLastSession(db, item.id))) {
      throw new Error("No handoff to resume. Use claim_work to start this item.");
    }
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
    );
    const brief = await getWorkspaceBrief(db, workspaceId, item.projectId);
    return startReply(item, latestHandoff, brief, session.id);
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
    return { ok: true, status, ...(says && { proof: says }), ...(finished ? await unfiled(db, workspaceId, item.id, remaining) : {}) };
  }
  if (name === "block_work") {
    if (!item) throw new Error("Work item not found");
    const comment = {
      id: id("cmt"),
      workItemId: item.id,
      authorType: "agent",
      authorName: whoFor(token, args).name,
      body: `Blocked: ${String(args.reason || "")}`,
      createdAt: now(),
    };
    await setStatus(db, item, "blocked", by, { also: (still) => ({ adds: [insertIf(db, comments, comment, still)] }) });
    return { ok: true, status: "blocked" };
  }
  if (name === "mark_built") {
    if (!item) throw new Error("Work item not found");
    const latest = await assertHandoffExists(db, item.id);
    // A merge can release the ticket between the handoff and this call, and that is the newer news.
    const { status, says } = await setStatus(db, item, "built", by, { stays: "released" });
    return { ok: true, status, proof: says, ...(await unfiled(db, workspaceId, item.id, latest.remaining)) };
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
    const args = idsFromLinks((message.params?.arguments || {}) as Record<string, unknown>);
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
