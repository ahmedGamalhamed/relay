import { env, waitUntil } from "cloudflare:workers";
import { and, desc, eq, getTableColumns, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  CLOSED_STATUSES,
  COLUMN_NAMES,
  MEMBER_ROLES,
  OPEN_STATUSES,
  WORK_STATUSES,
  WORKSPACE_CHANGED,
  WORKSPACE_HEADER,
  type WorkStatus,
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
  repos,
  rules,
  sessions,
  teamKeys,
  teamMembers,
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
  firebasePublicConfig,
  githubConfigured,
  readCookie,
  readEncodedCookie,
  safeNextPath,
  type SessionUser,
} from "./auth";
import { isReadOnly, READ_ONLY_REFUSAL } from "./access";
import { recordActivity } from "./activity";
import { handleAdmin, isAdmin } from "./admin";
import { readBoard, readClosed, readFilter, readPage } from "./board";
import { CLOSED_AT_ONCE } from "./board-columns";
import { addColumn, columnsOf, deleteColumn, findColumn, updateColumn } from "./columns";
import { notifyUser } from "./notify";
import { getWorkspaceBrief } from "./brief";
import {
  getHandoff,
  getLastSession,
  getLatestHandoff,
  openSessions,
  recordCommit,
  resumePacket,
  serializeHandoff,
  startSession,
} from "./handoff";
import { randomToken, sha256 } from "./crypto";
import { googleKeys, verifyFirebaseToken } from "./firebase-token";
import { followUpsOf } from "./follow-ups";
import { parseGithubRepo, repoKey } from "./github-url";
import { json, jsonWithTag, readJson, readText, redirect } from "./http";
import { id, inBatches, now, slugify } from "./ids";
import { checkMerges } from "./merges";
import { createRepo, publicRepo, updateRepo, type RepoChange } from "./repos";
import { ADDRESS_TAKEN } from "./repo-conflict";
import { agentAccess, boardWorkspaceId, closeNotice, isReviewer, setAgentsMaySend } from "./request-board";
import { draftFor, listForReview, review, waitingCount } from "./request-review";
import {
  answerRequest,
  listRequests,
  listYours,
  recordShipped,
  sendRequest,
  takeBackVote,
  voteCounts,
  voteFor,
  withdrawRequest,
} from "./requests";
import { matchesWords } from "./text-match";
import { changeWork, undoWork } from "./change-work";
import { asAdded, countWork, createWorkItem, publicWork, readWork, searchedNumber, total, totalBy, updateWorkItem } from "./work";
import { checksSoFar, DONE, leaveHandoff, type By } from "./work-status";
import { sessionBrief } from "./brief-text";
import { FORGET_AFTER, parseReport, parseStart, reportRun } from "./runs";
import { untrackedRuns } from "./facts";
import { readProof } from "./proof";
import { sendEmail } from "./email";
import { getGithubOverview } from "./github";
import { githubTokenColumns, requestGithubToken, withGithubToken } from "./github-token";
import {
  createCustomerPortalSession,
  handlePaddleWebhook,
  hostedBillingEnabled,
  paddlePublicConfig,
  workspaceHasHostedPlan,
  workspacePaymentOverdue,
} from "./paddle";
import { siteName } from "./site";
import { deleteTeam } from "./team-moves";
import { createTeam, findTeam, firstTeamWrites, joinTeam, keyOfTicket, leaveTeam, numbering, teamsFor, teamsOf, ticketFrom, ticketId, updateTeam, written } from "./teams";
import { getNote, listNotes, removeNote, saveNote, TOPIC_FULL } from "./notes";
import { writeContext, writeRule } from "./pages";
import { workOrder } from "./place";
import { listTopics, removeTopic, saveTopic, TOPIC_REMOVED, TOPICS_FULL, updateTopic } from "./topics";
import { listRevisions, recentChanges, restoreRevision, type EntityType, type Who } from "./revisions";
import { wipeWorkspace } from "./wipe";

type WorkRow = typeof workItems.$inferSelect;

/** A task in a list, with only the verdict of its proof. The checks behind it are on the task's own page. */
function listed<T extends { proof: string | null }>(item: T) {
  const verdict = readProof(item.proof)?.verdict;
  return { ...item, proof: verdict ? JSON.stringify({ verdict }) : null };
}

// Looked up apart from the items: an origin can be dropped, released or in another repo.
async function withFollows(db: Awaited<ReturnType<typeof getDb>>, workspaceId: string, items: WorkRow[]) {
  const ids = [...new Set(items.flatMap((item) => item.followsId || []))];
  const found = (
    await Promise.all(
      inBatches(ids).map((batch) =>
        db
          .select({ id: workItems.id, number: workItems.number, key: teamKeys.key, title: workItems.title })
          .from(workItems)
          .leftJoin(teamKeys, keyOfTicket)
          .where(and(eq(workItems.workspaceId, workspaceId), inArray(workItems.id, batch))),
      ),
    )
  ).flat();
  const origins = new Map(found.map(({ key, ...origin }) => [origin.id, { ...origin, number: written(key, origin.number) }]));
  const numbered = await numbering(db, workspaceId);
  return items.map((item) => ({ ...publicWork(numbered(item)), follows: origins.get(item.followsId || "") || null }));
}

/**
 * Whether a page asked for its team or repo without the tickets, which it gets from /api/board. A tab from before this
 * release asks for all in one and goes blank without them, so that form stays until such tabs are gone: this, `?items=0` and
 * `pageItems` can go once the board has been live for a release (written on 2026-12-30, before it was).
 */
const withoutItems = (url: URL) => url.searchParams.get("items") === "0";

/** The tickets for the page of a repo or a team: the open ones, the latest finished ones, and how many of those there are. */
async function pageItems(db: Awaited<ReturnType<typeof getDb>>, workspaceId: string, where: { repoId: string } | { teamId: string }) {
  const latest = (status: WorkStatus) => readWork(db, workspaceId, [status], where).orderBy(desc(workItems.updatedAt)).limit(CLOSED_AT_ONCE);
  const [open, released, dropped, closed] = await db.batch([
    readWork(db, workspaceId, OPEN_STATUSES, where).orderBy(asAdded),
    latest("released"),
    latest("dropped"),
    countWork(db, workspaceId, CLOSED_STATUSES, where),
  ]);
  return {
    items: await withDetails(db, workspaceId, [...open, ...released, ...dropped]),
    closed: { released: total(closed, "released"), dropped: total(closed, "dropped") },
    // As stored. The page puts each in the column where it shows such a ticket.
    closedByColumn: closed.map(({ status, columnId, many }) => ({ status, columnId, many })),
  };
}

// Lists don't show what was recorded for a handoff, and it can be long.
const { facts: _, ...listedHandoff } = getTableColumns(handoffs);

async function withDetails(
  db: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string,
  items: WorkRow[],
) {
  const batches = inBatches(items.map((item) => item.id));
  const rows = (
    await Promise.all(
      batches.map((ids) => db.select(listedHandoff).from(handoffs).where(inArray(handoffs.workItemId, ids)).orderBy(desc(handoffs.createdAt))),
    )
  ).flat();
  const latest = new Map<string, Omit<ReturnType<typeof serializeHandoff>, "facts">>();
  for (const row of rows) {
    if (latest.has(row.workItemId)) continue;
    const { facts: _, ...handoff } = serializeHandoff({ ...row, facts: null });
    latest.set(row.workItemId, handoff);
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
  return (await withFollows(db, workspaceId, items)).map((item) => ({
    ...listed(item),
    latestHandoff: latest.get(item.id) || null,
    lastSession: lastSessions.get(item.id) || null,
  }));
}

// The status by the name that people see.
const matchesQuery = (item: WorkRow, query: string) =>
  matchesWords(query, `${item.title} ${item.body} ${item.type} ${COLUMN_NAMES[item.status as WorkStatus]}`);

const who = (user: { name: string }): Who => ({ name: user.name, machine: null });
// Work and repo routes take the app's own sign-in and no token, so whoever uses them is a person.
const person = (user: { name: string }): By => ({ type: "human", name: user.name });

// The app's cards name the person who wrote a row. An agent's row carries the agent's name already.
async function withCreators<T extends { agent: string | null; createdByUserId: string | null }>(db: Awaited<ReturnType<typeof getDb>>, rows: T[]) {
  const ids = [...new Set(rows.flatMap((row) => (!row.agent && row.createdByUserId) || []))];
  const found = (
    await Promise.all(inBatches(ids).map((batch) => db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, batch))))
  ).flat();
  const names = new Map(found.map((user) => [user.id, user.name]));
  return rows.map((row) => ({ ...row, createdBy: (!row.agent && names.get(row.createdByUserId ?? "")) || null }));
}

// Tabs opened before the code said "repo" still send projectId, and without it they would reach the whole workspace.
// Can go once such tabs are gone.
const sentRepoId = (sent: { repoId?: string | null; projectId?: string | null }) => sent.repoId ?? sent.projectId ?? null;

// Turns the errors the writers throw on purpose into the right status.
async function writeAs(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    // Before "not found": a refusal can end that way by repeating a reviewer's reason.
    if (message.startsWith("Invalid ") || [TOPICS_FULL, TOPIC_REMOVED, TOPIC_FULL].includes(message)) return json({ error: message }, 400);
    if (message === ADDRESS_TAKEN) return json({ error: message }, 409);
    if (message.endsWith("not found")) return json({ error: message }, 404);
    if (message.startsWith("Nothing was saved: ")) return json({ error: message }, 409);
    if (message === "Nothing to restore" || message === "Title is required") return json({ error: message }, 400);
    throw error;
  }
}

async function requireUser(db: Awaited<ReturnType<typeof getDb>>, request: Request) {
  const user = await getSessionUser(db, request);
  if (!user) return { error: json({ error: "Unauthorized" }, 401) };
  return { user };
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
  const workspace = { id: workspaceId, name: `${name}'s workspace`, slug: slugify(`${name}-workspace`), createdAt: created };
  // At once, so that nobody finds a workspace without its owner or its team.
  await db.batch([
    db.insert(workspaces).values({ ...workspace, plan: "free", subscriptionStatus: "inactive" }),
    db.insert(members).values({ id: id("mem"), workspaceId, userId, role: "owner", createdAt: created }),
    ...firstTeamWrites(db, workspace, [userId]),
  ]);
  await db.insert(contextPages).values({
    id: id("ctx"),
    workspaceId,
    repoId: null,
    title: "Workspace context",
    body: "Describe how this workspace works, who is involved, and what good shipping looks like.",
    updatedAt: created,
  });
  await db.insert(rules).values({
    id: id("rule"),
    workspaceId,
    repoId: null,
    title: "Leave a handoff",
    body: "Before stopping, record what is done, what remains, and the next action.",
    enforcement: "Agents must call leave_handoff before ending a session.",
    updatedAt: created,
  });
  return workspaceId;
}

// Tells the app a sign-in just finished, so it can send Google Analytics sign_up or login once. Readable by the
// page, short-lived, and holding nothing about the person.
function signedInCookie(created: boolean, method: "github" | "google" | "email" | "firebase" | "dev", secure: string) {
  return `relay_signed_in=${created ? "sign_up" : "login"}.${method}; Path=/; SameSite=Lax; Max-Age=300${secure}`;
}

/** The primary address if GitHub has verified it, else another verified one that can receive mail. */
function verifiedGithubEmail(emails: Array<{ email: string; primary: boolean; verified: boolean }>): string | null {
  const verified = emails.filter((item) => item.verified === true);
  const chosen =
    verified.find((item) => item.primary) ?? verified.find((item) => !item.email.toLowerCase().endsWith("@users.noreply.github.com"));
  return chosen?.email.trim().toLowerCase() || null;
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
    if (isReadOnly(auth.token)) return json({ error: "This token is read-only, so it can't record commits" }, 403);
    const body = await readJson<Record<string, unknown>>(request).catch(() => ({}) as Record<string, unknown>);
    const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
    const commit = text(body.commit, 64);
    if (!/^[0-9a-f]{7,64}$/i.test(commit)) return json({ error: "A commit hash is required" }, 400);
    const work = text(body.work, 100);
    const result = await recordCommit(db, auth.workspace.id, repoKey(text(body.repo, 300)), {
      commit,
      branch: text(body.branch, 200) || "detached HEAD",
      subject: text(body.subject, 200),
      files: (Array.isArray(body.files) ? body.files : []).map((file) => text(file, 300)).filter(Boolean),
      machine: text(body.machine, 100) || null,
      // What leads to no ticket stays as it is, or the commit would go to a session by guess.
      workId: work ? ((await ticketFrom(db, auth.workspace.id, work)) ?? work) : undefined,
    });
    return json(result);
  }

  if (route === "agent/report" && method === "POST") {
    const auth = await getTokenWorkspace(db, request);
    if (!auth) return json({ error: "Unauthorized" }, 401);
    if (isReadOnly(auth.token)) return json({ error: READ_ONLY_REFUSAL }, 403);
    const body = await readText(request, 64 * 1024);
    if (body === null) return json({ error: "A report can be at most 64 KB" }, 413);
    return writeAs(async () => json(await reportRun(db, auth.workspace.id, parseReport(body))));
  }

  if (route === "agent/start" && method === "POST") {
    const auth = await getTokenWorkspace(db, request);
    if (!auth) return json({ error: "Unauthorized" }, 401);
    const body = await readText(request, 64 * 1024);
    if (body === null) return json({ error: "A start can be at most 64 KB" }, 413);
    return writeAs(async () => json(await sessionBrief(db, auth.workspace, parseStart(body), auth.token)));
  }

  if (route === "auth/config" && method === "GET") {
    return json({
      github: githubConfigured(),
      firebase: firebasePublicConfig(),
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
    const created = !user;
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
    const headers = new Headers();
    headers.append("set-cookie", await createSessionCookie(user.id, workspaceId, request));
    headers.append("set-cookie", signedInCookie(created, "dev", cookieSecure(request)));
    return json({ ok: true, next }, 200, headers);
  }

  if (route === "auth/firebase" && method === "POST") {
    const firebase = firebasePublicConfig();
    if (!firebase) return json({ error: "Google and email sign-in are not configured" }, 400);
    const body = await readJson<{ idToken?: unknown; next?: unknown }>(request).catch(() => ({}) as { idToken?: unknown; next?: unknown });
    const idToken = typeof body.idToken === "string" ? body.idToken.slice(0, 8000) : "";
    const identity = await verifyFirebaseToken(idToken, firebase.projectId, googleKeys);
    if (!identity) return json({ error: "That sign-in didn't work. Try again." }, 401);
    // Accounts are matched by email, so an address must be proven before it can open the account that uses it.
    if (!identity.emailVerified) return json({ error: "Confirm your email first: open the link we sent you, then sign in again." }, 403);
    const fallbackName = identity.email.split("@")[0];
    let user = await db.select().from(users).where(eq(users.email, identity.email)).get();
    const created = !user;
    if (!user) {
      user = {
        id: id("usr"),
        githubId: null,
        email: identity.email,
        name: identity.name || fallbackName,
        avatarUrl: identity.picture,
        ...githubTokenColumns({}),
        createdAt: now(),
      };
      await db.insert(users).values(user);
    } else if (!user.avatarUrl && identity.picture) {
      await db.update(users).set({ avatarUrl: identity.picture }).where(eq(users.id, user.id));
    }
    const workspaceId = await ensureWorkspaceForUser(db, user.id, user.name);
    const next = safeNextPath(typeof body.next === "string" ? body.next : null);
    const headers = new Headers();
    headers.append("set-cookie", await createSessionCookie(user.id, workspaceId, request));
    const signInMethod = identity.provider === "google.com" ? "google" : identity.provider === "password" ? "email" : "firebase";
    headers.append("set-cookie", signedInCookie(created, signInMethod, cookieSecure(request)));
    return json({ ok: true, next }, 200, headers);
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

    const askGithub = (path: string) =>
      fetch(`https://api.github.com${path}`, {
        headers: {
          authorization: `Bearer ${tokenJson.access_token}`,
          "user-agent": "relay-app",
          accept: "application/json",
        },
      });
    const [ghUserRes, emailsRes] = await Promise.all([askGithub("/user"), askGithub("/user/emails")]);
    const ghUser = ghUserRes.ok
      ? ((await ghUserRes.json()) as { id: number; login: string; name?: string; avatar_url?: string })
      : null;
    const emails: unknown = emailsRes.ok ? await emailsRes.json() : null;
    if (!ghUser?.id || !Array.isArray(emails)) return json({ error: "GitHub didn't answer as expected. Try signing in again." }, 502);
    // Accounts are matched by email, so only an address GitHub has verified counts. The email on /user doesn't say.
    const email = verifiedGithubEmail(emails);
    if (!email) return json({ error: "Your GitHub account has no verified email. Verify one in GitHub's email settings, then sign in again." }, 403);

    const githubId = String(ghUser.id);
    let user = await db.select().from(users).where(eq(users.githubId, githubId)).get();
    if (!user) {
      user = await db.select().from(users).where(eq(users.email, email)).get();
      if (user?.githubId) return json({ error: "The account with this email is linked to a different GitHub account. Sign in with that one." }, 409);
    }
    const created = !user;
    if (!user) {
      user = {
        id: id("usr"),
        githubId,
        email,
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
          githubId,
          name: ghUser.name || ghUser.login,
          avatarUrl: ghUser.avatar_url || null,
          ...githubTokenColumns(tokenJson),
        })
        .where(eq(users.id, user.id));
    }
    const workspaceId = await ensureWorkspaceForUser(db, user.id, user.name);
    const next = safeNextPath(readEncodedCookie(request, "relay_oauth_next"));
    const secure = cookieSecure(request);
    const headers = new Headers();
    headers.append("set-cookie", await createSessionCookie(user.id, workspaceId, request));
    headers.append("set-cookie", `relay_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
    headers.append("set-cookie", `relay_oauth_next=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
    headers.append("set-cookie", signedInCookie(created, "github", secure));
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
      const [team] = await teamsOf(db, invite.workspaceId);
      await db.batch([
        db.insert(members).values({
          id: id("mem"),
          workspaceId: invite.workspaceId,
          userId: auth.user.id,
          role: "member",
          createdAt: now(),
        }),
        joinTeam(db, invite.workspaceId, team.id, auth.user.id),
      ]);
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

  // Before anything is written. Tabs from before this was sent don't have it, and save where the session is.
  const meantFor = request.headers.get(WORKSPACE_HEADER);
  if (method !== "GET" && meantFor !== null && meantFor !== user.workspaceId) return json({ error: WORKSPACE_CHANGED }, 409);

  if (route.startsWith("admin/")) return handleAdmin(db, user, request, route);

  if (route === "me" && method === "GET") {
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, user.workspaceId)).get();
    const repoRows = await db.select().from(repos).where(eq(repos.workspaceId, user.workspaceId));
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
    const connectedToken = await db
      .select({ id: apiTokens.id })
      .from(apiTokens)
      .where(and(eq(apiTokens.workspaceId, user.workspaceId), eq(apiTokens.userId, user.id), isNotNull(apiTokens.lastUsedAt)))
      .get();
    const repoList = repoRows.map(publicRepo);
    // This also records the board's first use, which starts the 14 days of its notice.
    const access = workspace ? await agentAccess(db, workspace) : "none";
    // The switch and the notice reach the app as `requests` below, so the workspace goes without their columns.
    const { requestsOffAt, requestsNoticeClosedAt, ...shownWorkspace } = workspace ?? {};
    return json({
      user: { ...user, admin: isAdmin(user) },
      workspace: workspace && shownWorkspace,
      requests:
        access === "none"
          ? null
          : {
              reviewer: isReviewer(user),
              agentsMaySend: !requestsOffAt,
              notice: user.role === "owner" && !requestsNoticeClosedAt,
              ...(isReviewer(user) && { waiting: await waitingCount(db) }),
            },
      agentConnected: Boolean(connectedToken),
      workspaces: workspaceRows.map((row) => ({
        id: row.id,
        name: row.name,
        role: memberships.find((item) => item.workspaceId === row.id)?.role || "member",
      })),
      repos: repoList,
      // The same for a tab opened before the code said "repo", which goes blank without it. Can go with Release 3.
      projects: repoList,
      teams: await teamsFor(db, user.workspaceId, user.id),
      columns: await columnsOf(db, user.workspaceId),
      members: memberRows.map((row) => ({
        ...row,
        user: memberUsers.find((item) => item.id === row.userId) || null,
      })),
      paddle: paddlePublicConfig(),
      billing: {
        hosted: hostedBillingEnabled(),
        paid: workspace ? workspaceHasHostedPlan(workspace) : false,
        overdue: workspace ? workspacePaymentOverdue(workspace) : false,
      },
      unreadNotifications: (
        await db
          .select()
          .from(notifications)
          .where(and(eq(notifications.workspaceId, user.workspaceId), eq(notifications.userId, user.id)))
      ).filter((row) => !row.readAt).length,
    });
  }

  if (route === "requests/settings" && method === "PATCH") {
    if (!boardWorkspaceId()) return json({ error: "Requests not found" }, 404);
    if (user.role !== "owner") return json({ error: "Only owners can change this" }, 403);
    const body = await readJson<{ agentsMaySend?: boolean; closeNotice?: true } | null>(request).catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid settings: send an object" }, 400);
    if (body.agentsMaySend !== undefined && typeof body.agentsMaySend !== "boolean") {
      return json({ error: "Invalid agentsMaySend: send true or false" }, 400);
    }
    if (body.agentsMaySend !== undefined) await setAgentsMaySend(db, user.workspaceId, body.agentsMaySend);
    if (body.closeNotice === true) await closeNotice(db, user.workspaceId);
    return json({ ok: true });
  }

  // People can use the board whatever their workspace's switch and notice say: those are about its agents.
  if (route === "requests" || route.startsWith("requests/")) {
    if (!boardWorkspaceId()) return json({ error: "Requests not found" }, 404);
    const sender = { workspaceId: user.workspaceId, userId: user.id, agent: null };
    if (route === "requests" && method === "GET") {
      await recordShipped(db);
      return writeAs(async () =>
        json(
          await listRequests(db, user.workspaceId, {
            query: url.searchParams.get("q") ?? undefined,
            offset: Number(url.searchParams.get("offset")),
            status: url.searchParams.get("status") ?? undefined,
          }),
        ),
      );
    }
    if (route === "requests" && method === "POST") {
      const body = await readJson<Parameters<typeof sendRequest>[2]>(request);
      return writeAs(async () => {
        const sent = await sendRequest(db, sender, body ?? {});
        return json({ ...sent, counts: await voteCounts(db, user.workspaceId) }, 201);
      });
    }
    if (route === "requests/yours" && method === "GET") {
      await recordShipped(db);
      return json(await listYours(db, user.workspaceId));
    }
    const draftMatch = route.match(/^requests\/([^/]+)\/draft$/);
    const reviewMatch = route.match(/^requests\/([^/]+)\/review$/);
    const queue = route === "requests/review" && method === "GET";
    if (queue || (draftMatch && method === "GET") || (reviewMatch && method === "POST")) {
      if (!isReviewer(user)) return json({ error: "Only reviewers can do this" }, 403);
      if (queue) {
        await recordShipped(db);
        return json(await listForReview(db));
      }
      if (draftMatch) return writeAs(async () => json(await draftFor(db, draftMatch[1])));
      const body = await readJson<Parameters<typeof review>[3]>(request);
      return writeAs(async () => json(await review(db, { ...person(user), userId: user.id }, reviewMatch![1], body)));
    }
    const voteMatch = route.match(/^requests\/([^/]+)\/vote$/);
    if (voteMatch && method === "POST") {
      const body = await readJson<{ example: string }>(request);
      return writeAs(async () => {
        const vote = await voteFor(db, sender, voteMatch[1], body?.example);
        return json({ ...vote, counts: await voteCounts(db, user.workspaceId) });
      });
    }
    if (voteMatch && method === "DELETE") {
      return writeAs(async () => {
        await takeBackVote(db, user.workspaceId, voteMatch[1]);
        return json({ ok: true });
      });
    }
    const answerMatch = route.match(/^requests\/([^/]+)\/answer$/);
    if (answerMatch && method === "POST") {
      const body = await readJson<Parameters<typeof answerRequest>[3]>(request);
      return writeAs(async () => {
        await answerRequest(db, sender, answerMatch[1], body ?? {});
        return json({ ok: true });
      });
    }
    const requestMatch = route.match(/^requests\/([^/]+)$/);
    if (requestMatch && method === "DELETE") {
      return writeAs(async () => {
        await withdrawRequest(db, user.workspaceId, requestMatch[1]);
        return json({ ok: true });
      });
    }
  }

  if (route === "billing/portal" && method === "POST") {
    if (user.role !== "owner") return json({ error: "Only owners can open billing" }, 403);
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, user.workspaceId)).get();
    if (!workspace?.paddleCustomerId) return json({ error: "No Paddle customer is linked to this workspace" }, 400);
    try {
      const url = await createCustomerPortalSession(workspace.paddleCustomerId, workspace.paddleSubscriptionId, workspacePaymentOverdue(workspace));
      return json({ url });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not open billing portal" }, 400);
    }
  }

  if (route === "workspace/wipe" && method === "POST") {
    if (user.role !== "owner") return json({ error: "Only owners can wipe a workspace" }, 403);
    const body = await readJson<{ name?: unknown } | null>(request).catch(() => null);
    return writeAs(async () => {
      await wipeWorkspace(db, user.workspaceId, body?.name);
      return json({ ok: true });
    });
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
    const shown = OPEN_STATUSES.filter((status) => status !== "backlog");
    const items = await withDetails(db, user.workspaceId, await readWork(db, user.workspaceId, shown).orderBy(asAdded));
    const backlog = await countWork(db, user.workspaceId, ["backlog"]);
    const repoRows = await db.select().from(repos).where(eq(repos.workspaceId, user.workspaceId));
    const repoList = repoRows.map(publicRepo);
    const backlogByRepo = totalBy(backlog, "repoId");
    const reply = await jsonWithTag(request, {
      repos: repoList,
      // Both for a tab opened before the code said "repo", which goes blank without the first. Can go with Release 3.
      projects: repoList,
      backlogByProject: backlogByRepo,
      needsYou: items.filter((item) => item.status === "blocked" || item.status === "built"),
      inFlight: await openSessions(db, user.workspaceId),
      next: items.filter((item) => item.status === "next").sort(workOrder(await teamsOf(db, user.workspaceId), await columnsOf(db, user.workspaceId))),
      inbox: items.filter((item) => item.status === "inbox"),
      active: items.filter((item) => item.status === "active"),
      backlog: total(backlog),
      backlogByRepo,
      backlogByTeam: totalBy(backlog, "teamId"),
    });
    waitUntil(checkMerges(db, user.workspaceId, user.id, [...new Set(items.flatMap((item) => item.repoId ?? []))]));
    return reply;
  }

  if (route === "repos" && method === "GET") {
    const rows = await db.select().from(repos).where(eq(repos.workspaceId, user.workspaceId));
    return json(rows.map(publicRepo));
  }

  if (route === "repos" && method === "POST") {
    const body = await readJson<{ name: string; description?: string; repoUrl?: string }>(request);
    if (!body.name?.trim()) return json({ error: "Name is required" }, 400);
    return writeAs(async () => json(publicRepo(await createRepo(db, user.workspaceId, body, who(user), user.id)), 201));
  }

  const repoMatch = route.match(/^repos\/([^/]+)(?:\/(.*))?$/);
  if (repoMatch) {
    const slug = repoMatch[1];
    const rest = repoMatch[2] || "";
    const repo = await db
      .select()
      .from(repos)
      .where(and(eq(repos.workspaceId, user.workspaceId), eq(repos.slug, slug)))
      .get();
    if (!repo) return json({ error: "Repo not found" }, 404);

    if (!rest && method === "GET") {
      const tickets = withoutItems(url) ? null : await pageItems(db, user.workspaceId, { repoId: repo.id });
      const brief = await getWorkspaceBrief(db, user.workspaceId, repo.id);
      const untracked = await untrackedRuns(db, user.workspaceId, repo.id, now() - FORGET_AFTER);
      const reply = await jsonWithTag(request, { repo: publicRepo(repo), ...tickets, untracked, brief });
      if (!tickets) return reply; // The board checks its merges.
      waitUntil(checkMerges(db, user.workspaceId, user.id, [repo.id]));
      return reply;
    }

    if (!rest && method === "PATCH") {
      const body = await readJson<RepoChange>(request);
      return writeAs(async () => {
        await updateRepo(db, user.workspaceId, repo.id, body, who(user));
        const reply = json({ ok: true });
        if (body.mergeReleases === "yes") waitUntil(checkMerges(db, user.workspaceId, user.id, [repo.id], "at once"));
        return reply;
      });
    }

    if (rest === "brief" && method === "GET") {
      return json(await getWorkspaceBrief(db, user.workspaceId, repo.id));
    }

    if (rest === "github" && method === "GET") {
      if (!parseGithubRepo(repo.repoUrl)) {
        return json({ error: "Add a GitHub repo URL to sync branches, pull requests, and issues" }, 400);
      }
      try {
        return json(await withGithubToken(db, user.id, (token) => getGithubOverview(repo.repoUrl, token)));
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "GitHub sync failed" }, 400);
      }
    }
  }

  if (route === "board" && method === "GET") {
    return writeAs(async () => {
      const board = await readBoard(db, user.workspaceId, readPage(url.searchParams));
      const reply = await jsonWithTag(request, board);
      // As on Home, for the repos of the tickets that a merge can still move.
      const waiting = board.cards.filter((card) => !CLOSED_STATUSES.includes(card.status));
      waitUntil(checkMerges(db, user.workspaceId, user.id, [...new Set(waiting.flatMap((card) => card.repoId ?? []))]));
      return reply;
    });
  }

  if (route === "board/closed" && method === "GET") {
    const { searchParams } = url;
    const list = { column: searchParams.get("column"), status: searchParams.get("status") };
    const skip = Number(searchParams.get("skip"));
    return writeAs(async () => json(await readClosed(db, user.workspaceId, readPage(searchParams), list, readFilter(searchParams), skip)));
  }

  if (route === "teams" && method === "GET") {
    return json(await teamsFor(db, user.workspaceId, user.id));
  }

  if (route === "teams" && method === "POST") {
    const { name, key, shipsCode } = await readJson<Parameters<typeof createTeam>[2]>(request);
    return writeAs(async () => json(await createTeam(db, user.workspaceId, { name, key, shipsCode }, [user.id]), 201));
  }

  const teamMatch = route.match(/^teams\/([^/]+)(?:\/(.*))?$/);
  if (teamMatch) {
    const rest = teamMatch[2] || "";
    if (!rest && method === "DELETE" && user.role !== "owner") return json({ error: "Only owners can delete a team" }, 403);
    return writeAs(async () => {
      const team = await findTeam(db, user.workspaceId, teamMatch[1]);
      if (!rest && method === "GET") {
        const columns = await columnsOf(db, user.workspaceId, team.id);
        if (withoutItems(url)) return jsonWithTag(request, { team, columns });
        const { items, closed, closedByColumn } = await pageItems(db, user.workspaceId, { teamId: team.id });
        const reply = await jsonWithTag(request, { team, columns, items, closed, closedByColumn });
        // As on Home, for the repos of the tickets that a merge can still move.
        const waiting = items.filter((item) => !CLOSED_STATUSES.includes(item.status as WorkStatus));
        waitUntil(checkMerges(db, user.workspaceId, user.id, [...new Set(waiting.flatMap((item) => item.repoId ?? []))]));
        return reply;
      }
      if (rest === "triage" && method === "GET") {
        const waiting = await readWork(db, user.workspaceId, ["inbox"], { teamId: team.id }).orderBy(desc(workItems.updatedAt));
        return jsonWithTag(request, { team, items: await withDetails(db, user.workspaceId, waiting) });
      }
      if (!rest && method === "PATCH") {
        const { name, key, triage, position } = await readJson<Parameters<typeof updateTeam>[3]>(request);
        return json(await updateTeam(db, user.workspaceId, team.id, { name, key, triage, position }, user));
      }
      if (!rest && method === "DELETE") {
        const { moveTo } = await readJson<{ moveTo?: string }>(request).catch(() => ({}) as { moveTo?: string });
        await deleteTeam(db, user.workspaceId, team.id, String(moveTo ?? ""), user);
        return json({ ok: true });
      }
      if (rest === "members/me" && (method === "POST" || method === "DELETE")) {
        await (method === "POST" ? joinTeam(db, user.workspaceId, team.id, user.id) : leaveTeam(db, user.workspaceId, team.id, user.id));
        return json({ ok: true });
      }
      if (rest === "columns" && method === "POST") {
        return json(await addColumn(db, team.id, await readJson<Parameters<typeof addColumn>[2]>(request)), 201);
      }
      return json({ error: "Not found" }, 404);
    });
  }

  const columnMatch = route.match(/^columns\/([^/]+)$/);
  if (columnMatch && (method === "PATCH" || method === "DELETE")) {
    return writeAs(async () => {
      const column = await findColumn(db, user.workspaceId, columnMatch[1]);
      if (method === "DELETE") {
        await deleteColumn(db, column.id);
        return json({ ok: true });
      }
      const { name, position, hidden, status } = await readJson<Parameters<typeof updateColumn>[2] & { status?: string }>(request);
      if (status !== undefined && status !== column.status) throw new Error("Invalid status: a column keeps the one it was made with");
      return json(await updateColumn(db, column.id, { name, position, hidden }));
    });
  }

  if (route === "context" && method === "GET") {
    const repoId = sentRepoId(Object.fromEntries(url.searchParams));
    const rows = repoId
      ? await db
          .select()
          .from(contextPages)
          .where(and(eq(contextPages.workspaceId, user.workspaceId), eq(contextPages.repoId, repoId)))
      : await db
          .select()
          .from(contextPages)
          .where(and(eq(contextPages.workspaceId, user.workspaceId), isNull(contextPages.repoId)));
    return json(rows);
  }

  if (route === "context" && method === "POST") {
    const body = await readJson<{ title: string; body: string; repoId?: string | null }>(request);
    return writeAs(async () => json(await writeContext(db, user.workspaceId, { ...body, repoId: sentRepoId(body) }, who(user)), 201));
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
    const repoId = sentRepoId(Object.fromEntries(url.searchParams));
    const rows = repoId
      ? await db
          .select()
          .from(rules)
          .where(and(eq(rules.workspaceId, user.workspaceId), eq(rules.repoId, repoId)))
      : await db
          .select()
          .from(rules)
          .where(and(eq(rules.workspaceId, user.workspaceId), isNull(rules.repoId)));
    return json(rows);
  }

  if (route === "rules" && method === "POST") {
    const body = await readJson<{ title: string; body: string; enforcement?: string; repoId?: string | null }>(request);
    return writeAs(async () => json(await writeRule(db, user.workspaceId, { ...body, repoId: sentRepoId(body) }, who(user)), 201));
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
    const topicId = url.searchParams.get("topicId") || undefined;
    const rows = await listNotes(db, user.workspaceId, sentRepoId(Object.fromEntries(url.searchParams)) || null, { removed, topicId });
    return json(await withCreators(db, rows));
  }

  if (route === "notes" && method === "POST") {
    const body = await readJson<{ title: string; body: string; repoId?: string | null; topicId?: string | null }>(request);
    return writeAs(async () =>
      json(
        await saveNote(db, user.workspaceId, user.id, who(user), {
          title: String(body.title || "").trim(),
          body: String(body.body ?? ""),
          repoId: sentRepoId(body) || null,
          topicId: body.topicId ? String(body.topicId) : null,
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
        repoId: note.repoId,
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

  if (route === "topics" && method === "GET") {
    const removed = url.searchParams.get("removed") === "1";
    return json(await withCreators(db, await listTopics(db, user.workspaceId, { removed })));
  }

  if (route === "topics" && method === "POST") {
    const body = await readJson<{ name: string; description: string; guide?: string }>(request);
    return writeAs(async () => {
      const { topic } = await saveTopic(db, user.workspaceId, user.id, who(user), {
        name: String(body.name || ""),
        description: String(body.description ?? ""),
        guide: String(body.guide ?? ""),
        createOnly: true,
      });
      return json(topic, 201);
    });
  }

  const topicMatch = route.match(/^topics\/([^/]+)$/);
  if (topicMatch && method === "PATCH") {
    const body = await readJson<{ name?: string; description?: string; guide?: string }>(request);
    return writeAs(async () => {
      for (const field of ["name", "description", "guide"] as const) {
        if (body[field] !== undefined && typeof body[field] !== "string") throw new Error(`Invalid ${field}: send it as text`);
      }
      await updateTopic(db, user.workspaceId, topicMatch[1], who(user), body);
      return json({ ok: true });
    });
  }
  if (topicMatch && method === "DELETE") {
    const body = await readJson<{ reason?: string }>(request).catch(() => ({}) as { reason?: string });
    return writeAs(async () => {
      await removeTopic(db, user.workspaceId, topicMatch[1], who(user), body.reason?.trim() || "Removed in the app");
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
      const { mergeReleases, ...restored } = await restoreRevision(db, user.workspaceId, restoreMatch[1], who(user));
      const reply = json({ ok: true, ...restored });
      if (mergeReleases === "yes") waitUntil(checkMerges(db, user.workspaceId, user.id, [restored.entityId], "at once"));
      return reply;
    });
  }

  if (route === "changes" && method === "GET") {
    return json(await recentChanges(db, user.workspaceId, sentRepoId(Object.fromEntries(url.searchParams))));
  }

  if (route === "work" && method === "GET") {
    const status = url.searchParams.get("status");
    const type = url.searchParams.get("type");
    const repoId = sentRepoId(Object.fromEntries(url.searchParams));
    const priority = url.searchParams.get("priority");
    const assigneeId = url.searchParams.get("assigneeId");
    const query = (url.searchParams.get("q") || "").trim();
    const where = { repoId: repoId || undefined, type: type || undefined };
    let rows = await readWork(db, user.workspaceId, status ? [status] : OPEN_STATUSES, where).orderBy(desc(workItems.updatedAt));
    if (priority) rows = rows.filter((item) => item.priority === priority || item.severity === priority);
    if (assigneeId) rows = rows.filter((item) => item.assigneeId === assigneeId);
    if (query) rows = rows.filter((item) => matchesQuery(item, query));
    return json(await withDetails(db, user.workspaceId, rows));
  }

  if (route === "search" && method === "GET") {
    const query = (url.searchParams.get("q") || "").trim();
    const named = await searchedNumber(db, user.workspaceId, query);
    const open = await readWork(db, user.workspaceId, OPEN_STATUSES).orderBy(desc(workItems.updatedAt));
    const matches = query ? open.filter((item) => item.id !== named?.id && matchesQuery(item, query)) : open.slice(0, 20);
    return json(await withDetails(db, user.workspaceId, [...(named ? [named] : []), ...matches].slice(0, 30)));
  }

  if (route === "work" && method === "POST") {
    // `workspaceId` is the one that the ticket is meant for.
    const { id: givenId, workspaceId = user.workspaceId, ...body } = await readJson<Parameters<typeof createWorkItem>[3] & { id?: unknown; workspaceId?: unknown }>(request);
    if (workspaceId !== user.workspaceId) return json({ error: WORKSPACE_CHANGED }, 409);
    return writeAs(async () => {
      const item = await createWorkItem(db, user.workspaceId, { ...person(user), userId: user.id }, { ...body, repoId: sentRepoId(body) }, null, givenId);
      return json(publicWork((await numbering(db, user.workspaceId))(item)), 201);
    });
  }

  // Before the routes of one ticket, which would take these words for its id.
  if (route === "work/change" && method === "POST") {
    const body = await readJson<Parameters<typeof changeWork>[3]>(request);
    return writeAs(async () => json(await changeWork(db, user.workspaceId, { ...person(user), userId: user.id }, body)));
  }

  if (route === "work/undo" && method === "POST") {
    const body = await readJson<{ undo: Parameters<typeof undoWork>[3] } | null>(request);
    return writeAs(async () => json(await undoWork(db, user.workspaceId, { ...person(user), userId: user.id }, body?.undo ?? [])));
  }

  const workMatch = route.match(/^work\/([^/]+)(?:\/(.*))?$/);
  if (workMatch) {
    const workId = (await ticketId(db, user.workspaceId, workMatch[1])) ?? "";
    const item = await db
      .select()
      .from(workItems)
      .where(and(eq(workItems.id, workId), eq(workItems.workspaceId, user.workspaceId)))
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
      const repo = await db
        .select()
        .from(repos)
        .where(and(eq(repos.id, item.repoId ?? ""), eq(repos.workspaceId, user.workspaceId)))
        .get();
      const brief = await getWorkspaceBrief(db, user.workspaceId, item.repoId);
      const left = itemHandoffs.map(serializeHandoff);
      const latestHandoff = left[0] ?? null;
      const handedOver = left.find((handoff) => handoff.facts)?.facts ?? undefined;
      return jsonWithTag(request, {
        item: (await withFollows(db, user.workspaceId, [item]))[0],
        // A built task's are in its proof.
        checks: DONE.includes(item.status) ? [] : await checksSoFar(db, item, handedOver),
        repo: repo ? publicRepo(repo) : null,
        followUps: await followUpsOf(db, user.workspaceId, item.id),
        comments: itemComments,
        handoffs: left,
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
      const brief = await getWorkspaceBrief(db, user.workspaceId, item.repoId);
      return json({
        item: publicWork((await numbering(db, user.workspaceId))(item)),
        latestHandoff,
        lastSession,
        resume: resumePacket(latestHandoff),
        brief,
      });
    }

    if (!rest && method === "PATCH") {
      const body = await readJson<Parameters<typeof updateWorkItem>[4]>(request);
      return writeAs(async () => {
        const { number } = await updateWorkItem(db, user.workspaceId, item.id, { ...person(user), userId: user.id }, body);
        return json({ ok: true, number });
      });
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
      const nextStatus = body.status && WORK_STATUSES.includes(body.status) ? body.status : body.blockers?.length ? "blocked" : null;
      return writeAs(async () => {
        const { handoffId } = await leaveHandoff(db, item, { ...body, agent: user.name }, nextStatus, person(user));
        await notifyUser(db, {
          workspaceId: user.workspaceId,
          userId: item.assigneeId,
          title: "Handoff ready",
          body: body.summary,
          href: `/app/work/${item.id}`,
        });
        return json(await getHandoff(db, handoffId), 201);
      });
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
      const error = workspacePaymentOverdue(workspace)
        ? "Your last payment didn't go through. Update your card under Billing in Settings, then invite teammates"
        : "Subscribe to the hosted plan before inviting teammates";
      return json({ error }, 402);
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
    await db.batch([
      db.delete(apiTokens).where(and(eq(apiTokens.workspaceId, member.workspaceId), eq(apiTokens.userId, member.userId))),
      db.delete(teamMembers).where(and(eq(teamMembers.workspaceId, member.workspaceId), eq(teamMembers.userId, member.userId))),
      db.delete(members).where(eq(members.id, member.id)),
    ]);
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
    // An OAuth connection whose refresh token ran out is gone for the client; the next registration sweeps it.
    const live = rows.filter((row) => !row.oauthClientId || (row.refreshExpiresAt ?? 0) > now());
    return json(live.map(({ tokenHash, refreshHash, ...rest }) => rest));
  }

  if (route.startsWith("tokens/") && method === "GET") {
    const row = await db.select().from(apiTokens).where(eq(apiTokens.id, route.split("/")[1])).get();
    if (!row || row.workspaceId !== user.workspaceId) return json({ error: "Token not found" }, 404);
    const { id: tokenId, name, prefix, clientName, machine, lastUsedAt } = row;
    return json({ id: tokenId, name, prefix, clientName, machine, lastUsedAt });
  }

  if (route.startsWith("tokens/") && method === "DELETE") {
    const row = await db.select().from(apiTokens).where(eq(apiTokens.id, route.split("/")[1])).get();
    if (!row || row.workspaceId !== user.workspaceId) return json({ error: "Token not found" }, 404);
    if (row.userId !== user.id && user.role !== "owner") return json({ error: "Only the token's owner or a workspace owner can revoke it" }, 403);
    // The one hard delete: it's a credential, and removing the hash is what stops it working.
    await db.delete(apiTokens).where(eq(apiTokens.id, row.id));
    return json({ ok: true });
  }

  if (route === "tokens" && method === "POST") {
    const body = await readJson<{ name?: string; access?: string }>(request);
    if (body.access && body.access !== "full" && body.access !== "read") return json({ error: "access must be full or read" }, 400);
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
      access: body.access === "read" ? "read" : null,
    };
    await db.insert(apiTokens).values(token);
    return json({ ...token, token: raw, tokenHash: undefined }, 201);
  }

  if (route === "brief" && method === "GET") {
    return json(await getWorkspaceBrief(db, user.workspaceId, sentRepoId(Object.fromEntries(url.searchParams))));
  }

  return json({ error: "Not found" }, 404);
}

export type { SessionUser };
