import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { MCP_TOOLS, type WorkStatus, type WorkType } from "@relay/shared";
import { getDb } from "../db";
import { comments, projects, sessions, workItems } from "../db/schema";
import { getTokenWorkspace } from "./auth";
import { recordActivity } from "./activity";
import { getWorkspaceBrief } from "./brief";
import {
  assertHandoffExists,
  getLastSession,
  getLatestHandoff,
  saveHandoff,
  startSession,
} from "./handoff";
import { id, now } from "./ids";
import { briefReply, listReply, replyText, startReply, workReply } from "./mcp-replies";
import { siteName } from "./site";

type JsonRpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const TOOL_DEFS = [
  {
    name: "get_workspace_brief",
    description: "Load the rules and context without starting work. Skip it if you are about to claim or resume: those return the same.",
    inputSchema: {
      type: "object",
      properties: { project: { type: "string", description: "Project slug or id" } },
    },
  },
  {
    name: "get_now",
    description: "See what needs a human, what is in flight, and what is next, across projects.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description: "List projects in the workspace.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_work",
    description: "List open work, newest first: id, title, type, status, priority. Set status to see released or dropped work.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        status: { type: "string" },
        type: { type: "string" },
      },
    },
  },
  {
    name: "get_work",
    description: "Read one work item without starting it: description, newest comments, latest handoff.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "create_issue",
    description: "Create an issue in a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        severity: { type: "string" },
      },
      required: ["project", "title"],
    },
  },
  {
    name: "create_task",
    description: "Create a task in a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        priority: { type: "string" },
      },
      required: ["project", "title"],
    },
  },
  {
    name: "capture_idea",
    description: "Capture an idea in a project inbox.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
      },
      required: ["project", "title"],
    },
  },
  {
    name: "resume_work",
    description: "Start a session on work that has a handoff. Returns the task, the handoff, the rules and the context.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string", description: "This computer's hostname" },
        accountHint: { type: "string" },
        takeover: { type: "boolean" },
      },
      required: ["id"],
    },
  },
  {
    name: "claim_work",
    description: "Start a session on a work item. Returns the task, the rules, the context and the latest handoff if there is one.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string", description: "This computer's hostname" },
        accountHint: { type: "string" },
        takeover: { type: "boolean", description: "Replace a session that died. Only when a refused claim says you may" },
      },
      required: ["id"],
    },
  },
  {
    name: "update_progress",
    description: "Record a decision that changes the plan. Do not use it for routine progress: the handoff covers that.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "comment_work",
    description: "Add a comment to a work item.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "leave_handoff",
    description: "Call once, before stopping. Keep it short: what changed, what remains, the next action. Leave out fields with nothing to add. Branch, commit and files come from the git hook if it is installed.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        summary: { type: "string" },
        done: { type: "array", items: { type: "string" } },
        remaining: { type: "array", items: { type: "string" } },
        filesTouched: { type: "array", items: { type: "string" } },
        decisions: { type: "array", items: { type: "string" } },
        blockers: { type: "array", items: { type: "string" } },
        nextAction: { type: "string" },
        resumeInstructions: { type: "string" },
        gitBranch: { type: "string" },
        gitCommit: { type: "string" },
        machine: { type: "string" },
        agent: { type: "string" },
        status: { type: "string" },
      },
      required: ["id", "summary", "nextAction"],
    },
  },
  {
    name: "block_work",
    description: "Mark work blocked and record what a human must do.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        reason: { type: "string" },
        agent: { type: "string" },
      },
      required: ["id", "reason"],
    },
  },
  {
    name: "mark_built",
    description: "Mark work built but not released.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

function rpcResult(id: JsonRpc["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: JsonRpc["id"], message: string, code = -32000) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function textResult(data: unknown) {
  return { content: [{ type: "text", text: replyText(data) }] };
}

async function findProject(db: Awaited<ReturnType<typeof getDb>>, workspaceId: string, key: string) {
  const rows = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
  return rows.find((row) => row.id === key || row.slug === key) || null;
}

async function createWork(
  db: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string,
  userId: string,
  type: WorkType,
  args: Record<string, unknown>,
) {
  const project = await findProject(db, workspaceId, String(args.project || ""));
  if (!project) throw new Error("Project not found");
  const created = now();
  const item = {
    id: id("wrk"),
    workspaceId,
    projectId: project.id,
    parentId: null,
    type,
    title: String(args.title || "").trim(),
    body: String(args.body || ""),
    status: "inbox",
    priority: String(args.priority || "medium"),
    severity: args.severity ? String(args.severity) : type === "issue" ? "medium" : null,
    assigneeId: null,
    createdBy: userId,
    createdAt: created,
    updatedAt: created,
  };
  if (!item.title) throw new Error("Title is required");
  await db.insert(workItems).values(item);
  await recordActivity(db, {
    workspaceId,
    workItemId: item.id,
    actorName: "agent",
    kind: "create",
    body: `Created ${item.type}`,
  });
  return { id: item.id, status: item.status };
}

async function callTool(
  db: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string,
  userId: string,
  name: string,
  args: Record<string, unknown>,
) {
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
    const rows = await db.select().from(workItems).where(eq(workItems.workspaceId, workspaceId));
    const refs = await db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
    const key = args.project ? String(args.project) : null;
    const project = key ? refs.find((row) => row.id === key || row.slug === key) : null;
    if (key && !project) throw new Error("Project not found");
    return listReply(rows, refs, {
      project: project?.id,
      status: args.status ? String(args.status) : undefined,
      type: args.type ? String(args.type) : undefined,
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
    return workReply(item, itemComments, latest, lastSession);
  }
  if (name === "create_issue") return createWork(db, workspaceId, userId, "issue", args);
  if (name === "create_task") return createWork(db, workspaceId, userId, "task", args);
  if (name === "capture_idea") return createWork(db, workspaceId, userId, "idea", args);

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
    const { latestHandoff } = await startSession(
      db,
      item,
      {
        actorType: "agent",
        actorName: String(args.agent || "agent"),
        machine: args.machine ? String(args.machine) : null,
        accountHint: args.accountHint ? String(args.accountHint) : null,
      },
      args.takeover === true,
    );
    const brief = await getWorkspaceBrief(db, workspaceId, item.projectId);
    return startReply(item, latestHandoff, brief);
  }
  if (name === "update_progress" || name === "comment_work") {
    if (!item) throw new Error("Work item not found");
    const comment = {
      id: id("cmt"),
      workItemId: item.id,
      authorType: "agent",
      authorName: String(args.agent || "agent"),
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
    const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
    const text = (value: unknown) => (value ? String(value) : undefined);
    await saveHandoff(db, item, {
      summary: String(args.summary || ""),
      nextAction: text(args.nextAction),
      resumeInstructions: text(args.resumeInstructions),
      done: list(args.done),
      remaining: list(args.remaining),
      filesTouched: list(args.filesTouched),
      decisions: list(args.decisions),
      blockers: list(args.blockers),
      gitBranch: text(args.gitBranch),
      gitCommit: text(args.gitCommit),
      machine: text(args.machine),
      agent: text(args.agent),
    });
    const nextStatus = (args.status as WorkStatus) || ((args.blockers as string[])?.length ? "blocked" : item.status);
    await db.update(workItems).set({ status: nextStatus, updatedAt: now() }).where(eq(workItems.id, item.id));
    return { ok: true, status: nextStatus };
  }
  if (name === "block_work") {
    if (!item) throw new Error("Work item not found");
    await db.insert(comments).values({
      id: id("cmt"),
      workItemId: item.id,
      authorType: "agent",
      authorName: String(args.agent || "agent"),
      body: `Blocked: ${String(args.reason || "")}`,
      createdAt: now(),
    });
    await db.update(workItems).set({ status: "blocked", updatedAt: now() }).where(eq(workItems.id, item.id));
    return { ok: true, status: "blocked" };
  }
  if (name === "mark_built") {
    if (!item) throw new Error("Work item not found");
    await assertHandoffExists(db, item.id);
    await db.update(workItems).set({ status: "built", updatedAt: now() }).where(eq(workItems.id, item.id));
    return { ok: true, status: "built" };
  }
  throw new Error(`Unknown tool: ${name}`);
}

async function handleRpc(
  db: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string,
  userId: string,
  message: JsonRpc,
) {
  if (!message.method) return rpcError(message.id, "Invalid request", -32600);
  if (message.method === "initialize") {
    return rpcResult(message.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "relay", version: "0.1.0" },
    });
  }
  if (message.method === "notifications/initialized" || message.method === "ping") {
    return message.id === undefined ? null : rpcResult(message.id, {});
  }
  if (message.method === "tools/list") {
    return rpcResult(message.id, { tools: TOOL_DEFS.filter((tool) => MCP_TOOLS.includes(tool.name as never)) });
  }
  if (message.method === "tools/call") {
    const name = String(message.params?.name || "");
    const args = (message.params?.arguments || {}) as Record<string, unknown>;
    try {
      const result = await callTool(db, workspaceId, userId, name, args);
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
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": "Bearer" },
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
  const replies = [];
  for (const message of messages) {
    const reply = await handleRpc(db, auth.workspace.id, auth.user.id, message);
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
