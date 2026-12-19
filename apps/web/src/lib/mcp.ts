import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { MCP_TOOLS, type WorkStatus, type WorkType } from "@relay/shared";
import { getDb } from "../db";
import { comments, handoffs, projects, sessions, workItems } from "../db/schema";
import { getTokenWorkspace } from "./auth";
import { recordActivity } from "./activity";
import { getWorkspaceBrief } from "./brief";
import {
  assertClaimAllowed,
  assertHandoffExists,
  getLastSession,
  getLatestHandoff,
  resumePacket,
} from "./handoff";
import { id, now } from "./ids";

type JsonRpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const TOOL_DEFS = [
  {
    name: "get_workspace_brief",
    description: "Load merged workspace and project context plus rules. Call this first.",
    inputSchema: {
      type: "object",
      properties: { project: { type: "string", description: "Project slug or id" } },
    },
  },
  {
    name: "get_now",
    description: "See what needs a human, what is in flight, and what is next.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description: "List projects in the workspace.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_work",
    description: "List issues, tasks, ideas, and features.",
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
    description: "Get a work item with comments, sessions, and the latest handoff.",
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
    description: "Resume a work item from the latest handoff and start a session.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string" },
        accountHint: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "claim_work",
    description: "Claim a work item and start a session. Returns the latest handoff when one exists.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        agent: { type: "string" },
        machine: { type: "string" },
        accountHint: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "update_progress",
    description: "Write a progress comment on a work item.",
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
    description: "Leave a resume packet before stopping.",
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
      required: ["id", "summary"],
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
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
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
  return item;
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
    return getWorkspaceBrief(db, workspaceId, project?.id);
  }
  if (name === "list_projects") {
    return db.select().from(projects).where(eq(projects.workspaceId, workspaceId));
  }
  if (name === "get_now") {
    const items = await db.select().from(workItems).where(eq(workItems.workspaceId, workspaceId));
    const activeSessions = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")));
    return {
      needsYou: items.filter((item) => item.status === "blocked" || item.status === "built"),
      inFlight: activeSessions,
      next: items.filter((item) => item.status === "next"),
      active: items.filter((item) => item.status === "active"),
    };
  }
  if (name === "list_work") {
    let rows = await db.select().from(workItems).where(eq(workItems.workspaceId, workspaceId));
    if (args.project) {
      const project = await findProject(db, workspaceId, String(args.project));
      rows = rows.filter((item) => item.projectId === project?.id);
    }
    if (args.status) rows = rows.filter((item) => item.status === args.status);
    if (args.type) rows = rows.filter((item) => item.type === args.type);
    return rows;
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
    const brief = await getWorkspaceBrief(db, workspaceId, item.projectId);
    return { item, comments: itemComments, latestHandoff: latest, lastSession, resume: resumePacket(latest), brief };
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
    await assertClaimAllowed(db, item.id);
    const latestHandoff = await getLatestHandoff(db, item.id);
    if (name === "resume_work" && !latestHandoff) {
      throw new Error("No handoff to resume. Claim the work and leave a handoff when you stop.");
    }
    const session = {
      id: id("ses"),
      workspaceId,
      projectId: item.projectId,
      workItemId: item.id,
      actorType: "agent",
      actorName: String(args.agent || "agent"),
      machine: args.machine ? String(args.machine) : null,
      accountHint: args.accountHint ? String(args.accountHint) : null,
      status: "active",
      startedAt: now(),
      endedAt: null,
    };
    await db.insert(sessions).values(session);
    await db.update(workItems).set({ status: "active", updatedAt: now() }).where(eq(workItems.id, item.id));
    await recordActivity(db, {
      workspaceId,
      workItemId: item.id,
      actorName: session.actorName,
      kind: name === "resume_work" ? "resume" : "claim",
      body: `${name === "resume_work" ? "Resumed" : "Claimed"} on ${session.machine || "unknown machine"}`,
    });
    const brief = await getWorkspaceBrief(db, workspaceId, item.projectId);
    return {
      session,
      item: { ...item, status: "active" },
      latestHandoff,
      resume: resumePacket(latestHandoff),
      brief,
    };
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
    return comment;
  }
  if (name === "leave_handoff") {
    if (!item) throw new Error("Work item not found");
    const handoff = {
      id: id("hnd"),
      workItemId: item.id,
      sessionId: null,
      summary: String(args.summary || ""),
      done: JSON.stringify(args.done || []),
      remaining: JSON.stringify(args.remaining || []),
      filesTouched: JSON.stringify(args.filesTouched || []),
      decisions: JSON.stringify(args.decisions || []),
      blockers: JSON.stringify(args.blockers || []),
      nextAction: String(args.nextAction || ""),
      resumeInstructions: String(args.resumeInstructions || ""),
      gitBranch: args.gitBranch ? String(args.gitBranch) : null,
      gitCommit: args.gitCommit ? String(args.gitCommit) : null,
      machine: args.machine ? String(args.machine) : null,
      agent: String(args.agent || "agent"),
      createdAt: now(),
    };
    await db.insert(handoffs).values(handoff);
    const nextStatus = (args.status as WorkStatus) || ((args.blockers as string[])?.length ? "blocked" : item.status);
    await db.update(workItems).set({ status: nextStatus, updatedAt: now() }).where(eq(workItems.id, item.id));
    await db
      .update(sessions)
      .set({ status: "ended", endedAt: now() })
      .where(and(eq(sessions.workItemId, item.id), eq(sessions.status, "active")));
    await recordActivity(db, {
      workspaceId,
      workItemId: item.id,
      actorName: handoff.agent,
      kind: "handoff",
      body: handoff.summary,
    });
    return { ...handoff, done: args.done || [], remaining: args.remaining || [] };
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
    return new Response("Relay MCP", { status: 200 });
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
