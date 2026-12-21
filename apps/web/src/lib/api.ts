import { env } from "cloudflare:workers";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  MEMBER_ROLES,
  PRIORITIES,
  SEVERITIES,
  WORK_STATUSES,
  WORK_TYPES,
  type WorkStatus,
  type WorkType,
} from "@relay/shared";
import { getDb } from "../db";
import {
  activity,
  apiTokens,
  comments,
  contextPages,
  handoffs,
  invites,
  members,
  notifications,
  projects,
  rules,
  sessions,
  users,
  workItems,
  workspaces,
} from "../db/schema";
import {
  clearSessionCookie,
  cookieSecure,
  createSessionCookie,
  devLoginEnabled,
  getSessionUser,
  getTokenWorkspace,
  githubConfigured,
  readCookie,
  safeNextPath,
  type SessionUser,
} from "./auth";
import { recordActivity } from "./activity";
import { notifyUser } from "./notify";
import { getWorkspaceBrief } from "./brief";
import {
  getLastSession,
  getLatestHandoff,
  recordCommit,
  resumePacket,
  saveHandoff,
  serializeHandoff,
  startSession,
} from "./handoff";
import { randomToken, sha256 } from "./crypto";
import { parseGithubRepo, repoKey } from "./github-url";
import { json, readJson, redirect } from "./http";
import { id, now, slugify } from "./ids";
import { sendEmail } from "./email";
import { getGithubOverview } from "./github";
import { githubTokenColumns, requestGithubToken, withGithubToken } from "./github-token";
import {
  createCustomerPortalSession,
  handlePaddleWebhook,
  hostedBillingEnabled,
  paddlePublicConfig,
  workspaceHasHostedPlan,
} from "./paddle";
import { siteName } from "./site";
import { getNote, listNotes, removeNote, saveNote } from "./notes";
import { writeContext, writeRule } from "./pages";
import { listRevisions, recentChanges, restoreRevision, type EntityType, type Who } from "./revisions";

type WorkRow = typeof workItems.$inferSelect;

function serializeWork(item: WorkRow) {
  return item;
}

async function withLatestHandoffs(
  db: Awaited<ReturnType<typeof getDb>>,
  items: WorkRow[],
) {
  // D1 takes at most 100 values in a query, and each item is one.
  const batches: string[][] = [];
  for (let start = 0; start < items.length; start += 90) {
    batches.push(items.slice(start, start + 90).map((item) => item.id));
  }
  const rows = (
    await Promise.all(
      batches.map((ids) => db.select().from(handoffs).where(inArray(handoffs.workItemId, ids)).orderBy(desc(handoffs.createdAt))),
    )
  ).flat();
  const latest = new Map<string, ReturnType<typeof serializeHandoff>>();
  for (const row of rows) {
    if (!latest.has(row.workItemId)) latest.set(row.workItemId, serializeHandoff(row));
  }
  const sessionRows = (
    await Promise.all(
      batches.map((ids) => db.select().from(sessions).where(inArray(sessions.workItemId, ids)).orderBy(desc(sessions.startedAt))),
    )
  ).flat();
  const lastSessions = new Map<string, (typeof sessionRows)[number]>();
  for (const row of sessionRows) {
    if (row.workItemId && !lastSessions.has(row.workItemId)) lastSessions.set(row.workItemId, row);
  }
  return items.map((item) => ({
    ...serializeWork(item),
    latestHandoff: latest.get(item.id) || null,
    lastSession: lastSessions.get(item.id) || null,
  }));
}

function matchesQuery(item: WorkRow, query: string) {
  const haystack = `${item.title} ${item.body} ${item.type} ${item.status}`.toLowerCase();
  return haystack.includes(query);
}

const who = (user: { name: string }): Who => ({ name: user.name, machine: null });

// Turns the errors the writers throw on purpose into the right status.
async function writeAs(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    if (message.endsWith("not found")) return json({ error: message }, 404);
    if (message === "Another project already uses this repo") return json({ error: message }, 409);
    if (message === "Nothing to restore" || message === "Title is required") return json({ error: message }, 400);
    throw error;
  }
}

async function requireUser(db: Awaited<ReturnType<typeof getDb>>, request: Request) {
  const user = await getSessionUser(db, request);
  if (!user) return { error: json({ error: "Unauthorized" }, 401) };
  return { user };
}

async function uniqueSlug(db: Awaited<ReturnType<typeof getDb>>, workspaceId: string, name: string) {
  const base = slugify(name);
  let slug = base;
  let i = 2;
  while (true) {
    const existing = await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.slug, slug)))
      .get();
    if (!existing) return slug;
    slug = `${base}-${i}`;
    i += 1;
  }
}

async function ensureWorkspaceForUser(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: string,
  name: string,
) {
  const membership = await db.select().from(members).where(eq(members.userId, userId)).get();
  if (membership) return membership.workspaceId;
  const workspaceId = id("ws");
  const created = now();
  await db.insert(workspaces).values({
    id: workspaceId,
    name: `${name}'s workspace`,
    slug: slugify(`${name}-workspace`),
    plan: "free",
    subscriptionStatus: "inactive",
    createdAt: created,
  });
  await db.insert(members).values({
    id: id("mem"),
    workspaceId,
    userId,
    role: "owner",
    createdAt: created,
  });
  await db.insert(contextPages).values({
    id: id("ctx"),
    workspaceId,
    projectId: null,
    title: "Workspace context",
    body: "Describe how this workspace works, who is involved, and what good shipping looks like.",
    updatedAt: created,
  });
  await db.insert(rules).values({
    id: id("rule"),
    workspaceId,
    projectId: null,
    title: "Leave a handoff",
    body: "Before stopping, record what is done, what remains, and the next action.",
    enforcement: "Agents must call leave_handoff before ending a session.",
    updatedAt: created,
  });
  return workspaceId;
}

export async function handleApi(request: Request, path: string): Promise<Response> {
  const db = await getDb(env.DB);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const route = path.replace(/^\/+|\/+$/g, "");

  if (route === "health") return json({ ok: true });

  if (route === "billing/webhook" && method === "POST") {
    return handlePaddleWebhook(db, request);
  }

  if (route === "checkpoint" && method === "POST") {
    const auth = await getTokenWorkspace(db, request);
    if (!auth) return json({ error: "Unauthorized" }, 401);
    const body = await readJson<Record<string, unknown>>(request).catch(() => ({}) as Record<string, unknown>);
    const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
    const commit = text(body.commit, 64);
    if (!/^[0-9a-f]{7,64}$/i.test(commit)) return json({ error: "A commit hash is required" }, 400);
    const result = await recordCommit(db, auth.workspace.id, repoKey(text(body.repo, 300)), {
      commit,
      branch: text(body.branch, 200) || "detached HEAD",
      subject: text(body.subject, 200),
      files: (Array.isArray(body.files) ? body.files : []).map((file) => text(file, 300)).filter(Boolean),
      machine: text(body.machine, 100) || null,
      workId: text(body.work, 100) || undefined,
    });
    return json(result);
  }

  if (route === "auth/config" && method === "GET") {
    return json({
      github: githubConfigured(),
      devLogin: devLoginEnabled(),
      paddle: paddlePublicConfig(),
    });
  }

  if (route === "auth/dev" && method === "POST") {
    if (!devLoginEnabled()) return json({ error: "Dev login disabled" }, 403);
    const body = await readJson<{ name?: string; email?: string; next?: string }>(request);
    const email = (body.email || "dev@relay.local").trim().toLowerCase();
    const name = (body.name || "Local developer").trim();
    let user = await db.select().from(users).where(eq(users.email, email)).get();
    if (!user) {
      user = {
        id: id("usr"),
        githubId: null,
        email,
        name,
        avatarUrl: null,
        ...githubTokenColumns({}),
        createdAt: now(),
      };
      await db.insert(users).values(user);
    }
    const workspaceId = await ensureWorkspaceForUser(db, user.id, user.name);
    const next = safeNextPath(body.next || url.searchParams.get("next"));
    return json(
      { ok: true, next },
      200,
      { "set-cookie": await createSessionCookie(user.id, workspaceId, request) },
    );
  }

  if (route === "auth/github" && method === "GET") {
    if (!githubConfigured()) return json({ error: "GitHub OAuth is not configured" }, 400);
    const state = randomToken(16);
    const next = safeNextPath(url.searchParams.get("next"));
    const redirectUri = `${env.PUBLIC_APP_URL || url.origin}/api/auth/github/callback`;
    const github = new URL("https://github.com/login/oauth/authorize");
    github.searchParams.set("client_id", env.GITHUB_CLIENT_ID!);
    github.searchParams.set("redirect_uri", redirectUri);
    github.searchParams.set("scope", "read:user user:email repo");
    github.searchParams.set("state", state);
    const secure = cookieSecure(request);
    const headers = new Headers();
    headers.append("set-cookie", `relay_oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
    headers.append("set-cookie", `relay_oauth_next=${encodeURIComponent(next)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
    return redirect(github.toString(), headers);
  }

  if (route === "auth/github/callback" && method === "GET") {
    if (!githubConfigured()) return json({ error: "GitHub OAuth is not configured" }, 400);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const cookieState = readCookie(request, "relay_oauth_state");
    if (!code || !state || state !== cookieState) return json({ error: "Invalid OAuth state" }, 400);

    const tokenJson = await requestGithubToken({ code });
    if (!tokenJson.access_token) return json({ error: "GitHub token exchange failed" }, 400);

    const ghUserRes = await fetch("https://api.github.com/user", {
      headers: {
        authorization: `Bearer ${tokenJson.access_token}`,
        "user-agent": "relay-app",
        accept: "application/json",
      },
    });
    const ghUser = (await ghUserRes.json()) as {
      id: number;
      login: string;
      name?: string;
      email?: string;
      avatar_url?: string;
    };
    let email = ghUser.email;
    if (!email) {
      const emailsRes = await fetch("https://api.github.com/user/emails", {
        headers: {
          authorization: `Bearer ${tokenJson.access_token}`,
          "user-agent": "relay-app",
          accept: "application/json",
        },
      });
      const emails = (await emailsRes.json()) as Array<{ email: string; primary: boolean }>;
      email = emails.find((item) => item.primary)?.email || emails[0]?.email;
    }
    if (!email) return json({ error: "GitHub account has no email" }, 400);

    let user = await db.select().from(users).where(eq(users.githubId, String(ghUser.id))).get();
    if (!user) {
      user = await db.select().from(users).where(eq(users.email, email.toLowerCase())).get();
    }
    if (!user) {
      user = {
        id: id("usr"),
        githubId: String(ghUser.id),
        email: email.toLowerCase(),
        name: ghUser.name || ghUser.login,
        avatarUrl: ghUser.avatar_url || null,
        ...githubTokenColumns(tokenJson),
        createdAt: now(),
      };
      await db.insert(users).values(user);
    } else {
      await db
        .update(users)
        .set({
          githubId: String(ghUser.id),
          name: ghUser.name || ghUser.login,
          avatarUrl: ghUser.avatar_url || null,
          ...githubTokenColumns(tokenJson),
        })
        .where(eq(users.id, user.id));
    }
    const workspaceId = await ensureWorkspaceForUser(db, user.id, user.name);
    const next = safeNextPath(decodeURIComponent(readCookie(request, "relay_oauth_next") || "/app"));
    const secure = cookieSecure(request);
    const headers = new Headers();
    headers.append("set-cookie", await createSessionCookie(user.id, workspaceId, request));
    headers.append("set-cookie", `relay_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
    headers.append("set-cookie", `relay_oauth_next=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
    return redirect(next, headers);
  }

  if (route === "auth/logout" && method === "POST") {
    return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(request) });
  }

  if (route.startsWith("invites/") && method === "GET" && !route.endsWith("/accept")) {
    const token = route.split("/")[1];
    const invite = await db.select().from(invites).where(eq(invites.token, token)).get();
    if (!invite) return json({ error: "Invite not found" }, 404);
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, invite.workspaceId)).get();
    if (!workspace) return json({ error: "Invite not found" }, 404);
    return json({
      email: invite.email,
      workspaceName: workspace.name,
    });
  }

  if (route.startsWith("invites/") && method === "POST" && route.endsWith("/accept")) {
    const auth = await requireUser(db, request);
    if ("error" in auth) return auth.error;
    const token = route.split("/")[1];
    const invite = await db.select().from(invites).where(eq(invites.token, token)).get();
    if (!invite) return json({ error: "Invite not found" }, 404);
    if (invite.email && invite.email !== auth.user.email) {
      return json({ error: "This invite was sent to a different email" }, 403);
    }
    const existing = await db
      .select()
      .from(members)
      .where(and(eq(members.workspaceId, invite.workspaceId), eq(members.userId, auth.user.id)))
      .get();
    if (!existing) {
      await db.insert(members).values({
        id: id("mem"),
        workspaceId: invite.workspaceId,
        userId: auth.user.id,
        role: "member",
        createdAt: now(),
      });
    }
    await db.delete(invites).where(eq(invites.id, invite.id));
    return json(
      { ok: true },
      200,
      { "set-cookie": await createSessionCookie(auth.user.id, invite.workspaceId, request) },
    );
  }

  const auth = await requireUser(db, request);
  if ("error" in auth) return auth.error;
  const user = auth.user;

  if (route === "me" && method === "GET") {
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, user.workspaceId)).get();
    const projectRows = await db.select().from(projects).where(eq(projects.workspaceId, user.workspaceId));
    const memberRows = await db.select().from(members).where(eq(members.workspaceId, user.workspaceId));
    const memberUsers = memberRows.length
      ? await db
          // Not the whole row: it holds the member's GitHub tokens.
          .select({ id: users.id, name: users.name, email: users.email, avatarUrl: users.avatarUrl })
          .from(users)
          .where(inArray(users.id, memberRows.map((row) => row.userId)))
      : [];
    const memberships = await db.select().from(members).where(eq(members.userId, user.id));
    const workspaceRows = memberships.length
      ? await db.select().from(workspaces).where(inArray(workspaces.id, memberships.map((row) => row.workspaceId)))
      : [];
    return json({
      user,
      workspace,
      workspaces: workspaceRows.map((row) => ({
        id: row.id,
        name: row.name,
        role: memberships.find((item) => item.workspaceId === row.id)?.role || "member",
      })),
      projects: projectRows,
      members: memberRows.map((row) => ({
        ...row,
        user: memberUsers.find((item) => item.id === row.userId) || null,
      })),
      paddle: paddlePublicConfig(),
      billing: {
        hosted: hostedBillingEnabled(),
        paid: workspace ? workspaceHasHostedPlan(workspace) : false,
      },
      unreadNotifications: (
        await db
          .select()
          .from(notifications)
          .where(and(eq(notifications.workspaceId, user.workspaceId), eq(notifications.userId, user.id)))
      ).filter((row) => !row.readAt).length,
    });
  }

  if (route === "billing/portal" && method === "POST") {
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, user.workspaceId)).get();
    if (!workspace?.paddleCustomerId) return json({ error: "No Paddle customer is linked to this workspace" }, 400);
    try {
      const url = await createCustomerPortalSession(workspace.paddleCustomerId, workspace.paddleSubscriptionId);
      return json({ url });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not open billing portal" }, 400);
    }
  }

  if (route === "workspaces/switch" && method === "POST") {
    const body = await readJson<{ workspaceId: string }>(request);
    const membership = await db
      .select()
      .from(members)
      .where(and(eq(members.userId, user.id), eq(members.workspaceId, body.workspaceId)))
      .get();
    if (!membership) return json({ error: "Workspace not found" }, 404);
    return json(
      { ok: true },
      200,
      { "set-cookie": await createSessionCookie(user.id, membership.workspaceId, request) },
    );
  }

  if (route === "notifications" && method === "GET") {
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, user.workspaceId), eq(notifications.userId, user.id)))
      .orderBy(desc(notifications.createdAt));
    return json(rows.slice(0, 50));
  }

  if (route.startsWith("notifications/") && method === "POST") {
    const notificationId = route.split("/")[1];
    const row = await db.select().from(notifications).where(eq(notifications.id, notificationId)).get();
    if (!row || row.userId !== user.id) return json({ error: "Notification not found" }, 404);
    await db.update(notifications).set({ readAt: now() }).where(eq(notifications.id, row.id));
    return json({ ok: true });
  }

  if (route === "home" && method === "GET") {
    const items = await withLatestHandoffs(
      db,
      await db.select().from(workItems).where(eq(workItems.workspaceId, user.workspaceId)),
    );
    const byId = new Map(items.map((item) => [item.id, item]));
    const activeSessions = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.workspaceId, user.workspaceId), eq(sessions.status, "active")))
      .orderBy(desc(sessions.startedAt));
    return json({
      needsYou: items.filter((item) => item.status === "blocked" || item.status === "built"),
      inFlight: activeSessions.map((session) => {
        const item = byId.get(session.workItemId || "");
        return { ...session, workItem: item ? { title: item.title, status: item.status } : null };
      }),
      next: items.filter((item) => item.status === "next"),
      inbox: items.filter((item) => item.status === "inbox"),
      active: items.filter((item) => item.status === "active"),
    });
  }

  if (route === "projects" && method === "GET") {
    return json(await db.select().from(projects).where(eq(projects.workspaceId, user.workspaceId)));
  }

  if (route === "projects" && method === "POST") {
    const body = await readJson<{ name: string; description?: string; repoUrl?: string }>(request);
    if (!body.name?.trim()) return json({ error: "Name is required" }, 400);
    const created = now();
    const project = {
      id: id("prj"),
      workspaceId: user.workspaceId,
      name: body.name.trim(),
      slug: await uniqueSlug(db, user.workspaceId, body.name),
      description: body.description || "",
      repoUrl: body.repoUrl || null,
      createdAt: created,
    };
    await db.insert(projects).values(project);
    await db.insert(contextPages).values({
      id: id("ctx"),
      workspaceId: user.workspaceId,
      projectId: project.id,
      title: `${project.name} context`,
      body: project.description || "Add product intent, stack, environments, and current goals.",
      updatedAt: created,
    });
    return json(project, 201);
  }

  const projectMatch = route.match(/^projects\/([^/]+)(?:\/(.*))?$/);
  if (projectMatch) {
    const slug = projectMatch[1];
    const rest = projectMatch[2] || "";
    const project = await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, user.workspaceId), eq(projects.slug, slug)))
      .get();
    if (!project) return json({ error: "Project not found" }, 404);

    if (!rest && method === "GET") {
      const items = await db.select().from(workItems).where(eq(workItems.projectId, project.id));
      const brief = await getWorkspaceBrief(db, user.workspaceId, project.id);
      return json({ project, items: await withLatestHandoffs(db, items), brief });
    }

    if (!rest && method === "PATCH") {
      const body = await readJson<{ name?: string; description?: string; repoUrl?: string }>(request);
      await db
        .update(projects)
        .set({
          name: body.name ?? project.name,
          description: body.description ?? project.description,
          repoUrl: body.repoUrl ?? project.repoUrl,
        })
        .where(eq(projects.id, project.id));
      return json({ ok: true });
    }

    if (rest === "brief" && method === "GET") {
      return json(await getWorkspaceBrief(db, user.workspaceId, project.id));
    }

    if (rest === "github" && method === "GET") {
      if (!parseGithubRepo(project.repoUrl)) {
        return json({ error: "Add a GitHub repo URL to sync branches, pull requests, and issues" }, 400);
      }
      try {
        return json(await withGithubToken(db, user.id, (token) => getGithubOverview(project.repoUrl, token)));
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "GitHub sync failed" }, 400);
      }
    }
  }

  if (route === "context" && method === "GET") {
    const projectId = url.searchParams.get("projectId");
    const rows = projectId
      ? await db
          .select()
          .from(contextPages)
          .where(and(eq(contextPages.workspaceId, user.workspaceId), eq(contextPages.projectId, projectId)))
      : await db
          .select()
          .from(contextPages)
          .where(and(eq(contextPages.workspaceId, user.workspaceId), isNull(contextPages.projectId)));
    return json(rows);
  }

  if (route === "context" && method === "POST") {
    const body = await readJson<{ title: string; body: string; projectId?: string | null }>(request);
    return writeAs(async () => json(await writeContext(db, user.workspaceId, { ...body }, who(user)), 201));
  }

  const contextMatch = route.match(/^context\/([^/]+)$/);
  if (contextMatch && method === "PATCH") {
    const body = await readJson<{ title?: string; body?: string }>(request);
    return writeAs(async () => {
      await writeContext(db, user.workspaceId, { id: contextMatch[1], title: body.title, body: body.body }, who(user));
      return json({ ok: true });
    });
  }

  if (route === "rules" && method === "GET") {
    const projectId = url.searchParams.get("projectId");
    const rows = projectId
      ? await db
          .select()
          .from(rules)
          .where(and(eq(rules.workspaceId, user.workspaceId), eq(rules.projectId, projectId)))
      : await db
          .select()
          .from(rules)
          .where(and(eq(rules.workspaceId, user.workspaceId), isNull(rules.projectId)));
    return json(rows);
  }

  if (route === "rules" && method === "POST") {
    const body = await readJson<{ title: string; body: string; enforcement?: string; projectId?: string | null }>(request);
    return writeAs(async () => json(await writeRule(db, user.workspaceId, { ...body }, who(user)), 201));
  }

  const ruleMatch = route.match(/^rules\/([^/]+)$/);
  if (ruleMatch && method === "PATCH") {
    const body = await readJson<{ title?: string; body?: string; enforcement?: string }>(request);
    return writeAs(async () => {
      await writeRule(db, user.workspaceId, { id: ruleMatch[1], ...body }, who(user));
      return json({ ok: true });
    });
  }

  if (route === "notes" && method === "GET") {
    const removed = url.searchParams.get("removed") === "1";
    return json(await listNotes(db, user.workspaceId, url.searchParams.get("projectId") || null, { removed }));
  }

  if (route === "notes" && method === "POST") {
    const body = await readJson<{ title: string; body: string; projectId?: string | null }>(request);
    return writeAs(async () =>
      json(
        await saveNote(db, user.workspaceId, user.id, who(user), {
          title: String(body.title || "").trim(),
          body: String(body.body ?? ""),
          projectId: body.projectId || null,
        }),
        201,
      ),
    );
  }

  const noteMatch = route.match(/^notes\/([^/]+)$/);
  if (noteMatch && method === "PATCH") {
    const body = await readJson<{ title?: string; body?: string }>(request);
    return writeAs(async () => {
      const note = await getNote(db, user.workspaceId, noteMatch[1]);
      if (!note) throw new Error("Note not found");
      await saveNote(db, user.workspaceId, user.id, who(user), {
        id: note.id,
        title: body.title ?? note.title,
        body: body.body ?? note.body,
        projectId: note.projectId,
      });
      return json({ ok: true });
    });
  }
  if (noteMatch && method === "DELETE") {
    const body = await readJson<{ reason?: string }>(request).catch(() => ({}) as { reason?: string });
    return writeAs(async () => {
      await removeNote(db, user.workspaceId, noteMatch[1], who(user), body.reason?.trim() || "Removed in the app");
      return json({ ok: true });
    });
  }

  if (route === "revisions" && method === "GET") {
    const entityType = url.searchParams.get("entityType") as EntityType | null;
    const entityId = url.searchParams.get("entityId");
    if (!entityType || !entityId) return json({ error: "entityType and entityId are required" }, 400);
    return json(await listRevisions(db, user.workspaceId, entityType, entityId));
  }

  const restoreMatch = route.match(/^revisions\/([^/]+)\/restore$/);
  if (restoreMatch && method === "POST") {
    return writeAs(async () => {
      const restored = await restoreRevision(db, user.workspaceId, restoreMatch[1], who(user));
      return json({ ok: true, ...restored });
    });
  }

  if (route === "changes" && method === "GET") {
    return json(await recentChanges(db, user.workspaceId, url.searchParams.get("projectId")));
  }

  if (route === "work" && method === "GET") {
    const status = url.searchParams.get("status");
    const type = url.searchParams.get("type");
    const projectId = url.searchParams.get("projectId");
    const priority = url.searchParams.get("priority");
    const assigneeId = url.searchParams.get("assigneeId");
    const query = (url.searchParams.get("q") || "").trim().toLowerCase();
    let rows = await db.select().from(workItems).where(eq(workItems.workspaceId, user.workspaceId));
    if (status) rows = rows.filter((item) => item.status === status);
    if (type) rows = rows.filter((item) => item.type === type);
    if (projectId) rows = rows.filter((item) => item.projectId === projectId);
    if (priority) rows = rows.filter((item) => item.priority === priority || item.severity === priority);
    if (assigneeId) rows = rows.filter((item) => item.assigneeId === assigneeId);
    if (query) rows = rows.filter((item) => matchesQuery(item, query));
    rows.sort((a, b) => b.updatedAt - a.updatedAt);
    return json(await withLatestHandoffs(db, rows));
  }

  if (route === "search" && method === "GET") {
    const query = (url.searchParams.get("q") || "").trim().toLowerCase();
    const rows = await db.select().from(workItems).where(eq(workItems.workspaceId, user.workspaceId));
    const matches = query ? rows.filter((item) => matchesQuery(item, query)) : rows.slice(0, 20);
    matches.sort((a, b) => b.updatedAt - a.updatedAt);
    return json(await withLatestHandoffs(db, matches.slice(0, 30)));
  }

  if (route === "work" && method === "POST") {
    const body = await readJson<{
      projectId: string;
      type: WorkType;
      title: string;
      body?: string;
      status?: WorkStatus;
      priority?: string;
      severity?: string;
      parentId?: string;
      assigneeId?: string;
    }>(request);
    if (!WORK_TYPES.includes(body.type)) return json({ error: "Invalid type" }, 400);
    if (!body.title?.trim()) return json({ error: "Title is required" }, 400);
    const project = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, body.projectId), eq(projects.workspaceId, user.workspaceId)))
      .get();
    if (!project) return json({ error: "Project not found" }, 404);
    const created = now();
    const item = {
      id: id("wrk"),
      workspaceId: user.workspaceId,
      projectId: project.id,
      parentId: body.parentId || null,
      type: body.type,
      title: body.title.trim(),
      body: body.body || "",
      status: body.status && WORK_STATUSES.includes(body.status) ? body.status : "inbox",
      priority: body.priority && PRIORITIES.includes(body.priority as never) ? body.priority : "medium",
      severity: body.severity && SEVERITIES.includes(body.severity as never) ? body.severity : null,
      assigneeId: body.assigneeId || null,
      createdBy: user.id,
      createdAt: created,
      updatedAt: created,
    };
    await db.insert(workItems).values(item);
    await recordActivity(db, {
      workspaceId: user.workspaceId,
      workItemId: item.id,
      actorName: user.name,
      kind: "create",
      body: `Created ${item.type}`,
    });
    return json(item, 201);
  }

  const workMatch = route.match(/^work\/([^/]+)(?:\/(.*))?$/);
  if (workMatch) {
    const item = await db
      .select()
      .from(workItems)
      .where(and(eq(workItems.id, workMatch[1]), eq(workItems.workspaceId, user.workspaceId)))
      .get();
    if (!item) return json({ error: "Work item not found" }, 404);
    const rest = workMatch[2] || "";

    if (!rest && method === "GET") {
      const itemComments = await db
        .select()
        .from(comments)
        .where(eq(comments.workItemId, item.id))
        .orderBy(comments.createdAt);
      const itemHandoffs = await db
        .select()
        .from(handoffs)
        .where(eq(handoffs.workItemId, item.id))
        .orderBy(desc(handoffs.createdAt));
      const itemSessions = await db
        .select()
        .from(sessions)
        .where(eq(sessions.workItemId, item.id))
        .orderBy(desc(sessions.startedAt));
      const brief = await getWorkspaceBrief(db, user.workspaceId, item.projectId);
      const latestHandoff = itemHandoffs[0] ? serializeHandoff(itemHandoffs[0]) : null;
      return json({
        item,
        comments: itemComments,
        handoffs: itemHandoffs.map(serializeHandoff),
        sessions: itemSessions,
        latestHandoff,
        lastSession: itemSessions[0] || null,
        resume: resumePacket(latestHandoff),
        activity: await db
          .select()
          .from(activity)
          .where(eq(activity.workItemId, item.id))
          .orderBy(desc(activity.createdAt)),
        brief,
      });
    }

    if (rest === "resume" && method === "GET") {
      const latestHandoff = await getLatestHandoff(db, item.id);
      const lastSession = await getLastSession(db, item.id);
      const brief = await getWorkspaceBrief(db, user.workspaceId, item.projectId);
      return json({
        item,
        latestHandoff,
        lastSession,
        resume: resumePacket(latestHandoff),
        brief,
      });
    }

    if (!rest && method === "PATCH") {
      const body = await readJson<Partial<WorkRow>>(request);
      const nextStatus = body.status && WORK_STATUSES.includes(body.status as WorkStatus) ? body.status : item.status;
      await db
        .update(workItems)
        .set({
          title: body.title ?? item.title,
          body: body.body ?? item.body,
          status: nextStatus,
          priority: body.priority ?? item.priority,
          severity: body.severity ?? item.severity,
          assigneeId: body.assigneeId === undefined ? item.assigneeId : body.assigneeId,
          type: body.type && WORK_TYPES.includes(body.type as WorkType) ? body.type : item.type,
          updatedAt: now(),
        })
        .where(eq(workItems.id, item.id));
      if (body.status && body.status !== item.status) {
        await recordActivity(db, {
          workspaceId: user.workspaceId,
          workItemId: item.id,
          actorName: user.name,
          kind: "status",
          body: `Moved to ${body.status}`,
        });
      }
      if (body.assigneeId !== undefined && body.assigneeId !== item.assigneeId) {
        const assignee = body.assigneeId
          ? await db.select().from(users).where(eq(users.id, body.assigneeId)).get()
          : null;
        await recordActivity(db, {
          workspaceId: user.workspaceId,
          workItemId: item.id,
          actorName: user.name,
          kind: "assign",
          body: assignee ? `Assigned to ${assignee.name}` : "Unassigned",
        });
        await notifyUser(db, {
          workspaceId: user.workspaceId,
          userId: body.assigneeId,
          title: "Assigned to you",
          body: item.title,
          href: `/app/work/${item.id}`,
        });
      }
      if (body.status === "blocked" && item.status !== "blocked") {
        await notifyUser(db, {
          workspaceId: user.workspaceId,
          userId: item.assigneeId || user.id,
          title: "Work blocked",
          body: item.title,
          href: `/app/work/${item.id}`,
        });
      }
      return json({ ok: true });
    }

    if (rest === "comments" && method === "POST") {
      const body = await readJson<{ body: string }>(request);
      const comment = {
        id: id("cmt"),
        workItemId: item.id,
        authorType: "human",
        authorName: user.name,
        body: body.body,
        createdAt: now(),
      };
      await db.insert(comments).values(comment);
      await recordActivity(db, {
        workspaceId: user.workspaceId,
        workItemId: item.id,
        actorName: user.name,
        kind: "comment",
        body: body.body,
      });
      return json(comment, 201);
    }

    if (rest === "claim" && method === "POST") {
      const body: { machine?: string; actorName?: string; takeover?: boolean } = await readJson<{
        machine?: string;
        actorName?: string;
        takeover?: boolean;
      }>(request).catch(() => ({}));
      try {
        const { session, latestHandoff } = await startSession(
          db,
          item,
          { actorType: "human", actorName: body.actorName || user.name, machine: body.machine || null, accountHint: null },
          body.takeover === true,
        );
        return json({ ...session, latestHandoff, resume: resumePacket(latestHandoff) }, 201);
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "Cannot claim" }, 409);
      }
    }

    if (rest === "handoff" && method === "POST") {
      const body = await readJson<{
        summary: string;
        done?: string[];
        remaining?: string[];
        filesTouched?: string[];
        decisions?: string[];
        blockers?: string[];
        nextAction?: string;
        resumeInstructions?: string;
        gitBranch?: string;
        gitCommit?: string;
        machine?: string;
        status?: WorkStatus;
      }>(request);
      const handoff = await saveHandoff(db, item, { ...body, agent: user.name });
      const nextStatus =
        body.status && WORK_STATUSES.includes(body.status)
          ? body.status
          : body.blockers?.length
            ? "blocked"
            : item.status;
      await db.update(workItems).set({ status: nextStatus, updatedAt: now() }).where(eq(workItems.id, item.id));
      await notifyUser(db, {
        workspaceId: user.workspaceId,
        userId: item.assigneeId,
        title: "Handoff ready",
        body: body.summary,
        href: `/app/work/${item.id}`,
      });
      return json(handoff, 201);
    }
  }

  if (route === "invites" && method === "GET") {
    const rows = await db.select().from(invites).where(eq(invites.workspaceId, user.workspaceId));
    const origin = env.PUBLIC_APP_URL || url.origin;
    return json(rows.map((invite) => ({
      id: invite.id,
      email: invite.email,
      createdAt: invite.createdAt,
      url: `${origin}/invite/${invite.token}`,
    })));
  }

  if (route === "invites" && method === "POST") {
    if (user.role !== "owner") return json({ error: "Only owners can invite teammates" }, 403);
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, user.workspaceId)).get();
    if (hostedBillingEnabled() && workspace && !workspaceHasHostedPlan(workspace)) {
      return json({ error: "Subscribe to the hosted plan before inviting teammates" }, 402);
    }
    const body = await readJson<{ email: string }>(request);
    const email = (body.email || "").trim().toLowerCase();
    if (!email.includes("@")) return json({ error: "Invite email is required" }, 400);
    const invite = {
      id: id("inv"),
      workspaceId: user.workspaceId,
      email,
      token: randomToken(16),
      createdAt: now(),
    };
    await db.insert(invites).values(invite);
    const origin = env.PUBLIC_APP_URL || url.origin;
    const inviteUrl = `${origin}/invite/${invite.token}`;
    const emailed = await sendEmail({
      to: email,
      subject: `Join ${workspace?.name || `a ${siteName} workspace`}`,
      text: `${user.name} invited you to ${workspace?.name || `a ${siteName} workspace`}.\n\nAccept the invite: ${inviteUrl}`,
    });
    return json({ ...invite, url: inviteUrl, emailed: emailed.sent }, 201);
  }

  if (route.startsWith("members/") && method === "PATCH") {
    if (user.role !== "owner") return json({ error: "Only owners can change roles" }, 403);
    const memberId = route.split("/")[1];
    const body = await readJson<{ role: string }>(request);
    if (!MEMBER_ROLES.includes(body.role as never)) return json({ error: "Invalid role" }, 400);
    const member = await db.select().from(members).where(eq(members.id, memberId)).get();
    if (!member || member.workspaceId !== user.workspaceId) return json({ error: "Member not found" }, 404);
    await db.update(members).set({ role: body.role }).where(eq(members.id, member.id));
    return json({ ok: true });
  }

  if (route.startsWith("members/") && method === "DELETE") {
    if (user.role !== "owner") return json({ error: "Only owners can remove members" }, 403);
    const memberId = route.split("/")[1];
    const member = await db.select().from(members).where(eq(members.id, memberId)).get();
    if (!member || member.workspaceId !== user.workspaceId) return json({ error: "Member not found" }, 404);
    if (member.userId === user.id) return json({ error: "Owners cannot remove themselves" }, 400);
    await db.delete(members).where(eq(members.id, member.id));
    return json({ ok: true });
  }

  if (route.startsWith("invites/") && method === "DELETE") {
    if (user.role !== "owner") return json({ error: "Only owners can revoke invites" }, 403);
    const inviteId = route.split("/")[1];
    const invite = await db.select().from(invites).where(eq(invites.id, inviteId)).get();
    if (!invite || invite.workspaceId !== user.workspaceId) return json({ error: "Invite not found" }, 404);
    await db.delete(invites).where(eq(invites.id, invite.id));
    return json({ ok: true });
  }

  if (route === "tokens" && method === "GET") {
    const rows = await db.select().from(apiTokens).where(eq(apiTokens.workspaceId, user.workspaceId));
    return json(rows.map(({ tokenHash, ...rest }) => rest));
  }

  if (route.startsWith("tokens/") && method === "GET") {
    const row = await db.select().from(apiTokens).where(eq(apiTokens.id, route.split("/")[1])).get();
    if (!row || row.workspaceId !== user.workspaceId) return json({ error: "Token not found" }, 404);
    const { id: tokenId, name, prefix, clientName, machine, lastUsedAt } = row;
    return json({ id: tokenId, name, prefix, clientName, machine, lastUsedAt });
  }

  if (route === "tokens" && method === "POST") {
    const body = await readJson<{ name?: string }>(request);
    const raw = `rly_${randomToken(24)}`;
    const token = {
      id: id("tok"),
      workspaceId: user.workspaceId,
      userId: user.id,
      name: body.name || "Agent token",
      tokenHash: await sha256(raw),
      prefix: raw.slice(0, 10),
      createdAt: now(),
      lastUsedAt: null,
    };
    await db.insert(apiTokens).values(token);
    return json({ ...token, token: raw, tokenHash: undefined }, 201);
  }

  if (route === "brief" && method === "GET") {
    return json(await getWorkspaceBrief(db, user.workspaceId, url.searchParams.get("projectId")));
  }

  return json({ error: "Not found" }, 404);
}

export type { SessionUser };
