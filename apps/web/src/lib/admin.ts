// The site owner's view of every account and workspace, for /app/admin. It only reads. The account is the one whose
// email is in RELAY_ADMIN_EMAIL, and accounts can trust their email: every way to sign in requires a verified one.
// Never select a whole row here: users, tokens and invites hold sign-in secrets.
import { env } from "cloudflare:workers";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import type { SessionUser } from "./auth";
import { json } from "./http";
import { now } from "./ids";
import { hostedBillingEnabled, workspaceHasHostedPlan, workspacePaymentOverdue } from "./paddle";
import { adminContentFrom } from "./site";

const DAY = 86_400_000;
const DAYS = 30;
const PAGE = 50;

const ownerEmail = () => env.RELAY_ADMIN_EMAIL?.trim().toLowerCase() || null;

export function isAdmin(user: Pick<SessionUser, "email">): boolean {
  const owner = ownerEmail();
  return owner !== null && user.email.trim().toLowerCase() === owner;
}

/** Whether people here must be told that the site's owner can read their workspace. On the hosted site, always. */
export const ownerReadsContent = () => ownerEmail() !== null || hostedBillingEnabled();

const contentOpen = () => now() >= Date.parse(adminContentFrom);

const reply = (data: unknown, status = 200) => json(data, status, { "cache-control": "private, no-store" });
// Word for word what an unknown address gives, so nobody learns that there is something here.
const notFound = () => json({ error: "Not found" }, 404);

type Row = { id: string; title: string | null; meta: string; body: string; at: number };
type Kind = { count: SQL; rows: SQL };

/**
 * What a workspace holds, by kind. `columns` gives each row's id, title, the short facts beside it (`meta`, a JSON list),
 * its text (`body`, a JSON object of label and text) and time.
 */
function kinds(workspaceId: string): Record<string, Kind> {
  const kind = (columns: SQL, from: SQL): Kind => ({ count: sql`SELECT count(*) FROM ${from}`, rows: sql`SELECT ${columns} FROM ${from}` });
  const inProject = (table: SQL) => sql`(SELECT name FROM projects WHERE id = ${table}.project_id)`;
  const ofTicket = (table: SQL) => sql`${table} t JOIN work_items w ON w.id = t.work_item_id WHERE w.workspace_id = ${workspaceId}`;
  const own = (table: SQL) => sql`${table} t WHERE t.workspace_id = ${workspaceId}`;
  const removed = sql`CASE WHEN t.removed_at IS NOT NULL THEN 'removed' END`;
  const t = sql`t`;
  return {
    projects: kind(sql`t.id, t.name AS title, json_array(t.repo_url) AS meta, json_object('', t.description) AS body, t.created_at AS at`, own(sql`projects`)),
    tickets: kind(
      sql`t.id, t.title, json_array(t.type, t.status, t.priority, t.severity, ${inProject(t)}) AS meta, json_object('', t.body) AS body, t.updated_at AS at`,
      own(sql`work_items`),
    ),
    handoffs: kind(
      sql`t.id, w.title, json_array(t.agent, t.machine, t.git_branch, substr(t.git_commit, 1, 7), CASE WHEN t.automatic THEN 'automatic' END) AS meta,
        json_object('', t.summary, 'Next', t.next_action, 'Done', t.done, 'Left', t.remaining, 'Decisions', t.decisions, 'Blockers', t.blockers,
          'Files', t.files_touched, 'How to resume', t.resume_instructions) AS body, t.created_at AS at`,
      ofTicket(sql`handoffs`),
    ),
    comments: kind(sql`t.id, w.title, json_array(t.author_name, t.author_type) AS meta, json_object('', t.body) AS body, t.created_at AS at`, ofTicket(sql`comments`)),
    notes: kind(
      sql`t.id, t.title, json_array(t.agent, t.machine, ${inProject(t)}, (SELECT name FROM topics WHERE id = t.topic_id), ${removed}) AS meta, json_object('', t.body) AS body, t.updated_at AS at`,
      own(sql`notes`),
    ),
    context: kind(sql`t.id, t.title, json_array(${inProject(t)}) AS meta, json_object('', t.body) AS body, t.updated_at AS at`, own(sql`context_pages`)),
    rules: kind(sql`t.id, t.title, json_array(${inProject(t)}) AS meta, json_object('', t.body, 'Enforcement', t.enforcement) AS body, t.updated_at AS at`, own(sql`rules`)),
    topics: kind(sql`t.id, t.name AS title, json_array(t.agent, t.machine, ${removed}) AS meta, json_object('', t.description, 'Guide', t.guide) AS body, t.updated_at AS at`, own(sql`topics`)),
    sessions: kind(
      sql`t.id, (SELECT title FROM work_items WHERE id = t.work_item_id) AS title, json_array(t.actor_name, t.machine, t.account_hint, t.status) AS meta,
        (SELECT json_object('Branch', c.git_branch, 'Last commit', substr(c.git_commit, 1, 7) || ' ' || c.subject, 'Commits', c.commits, 'Files', c.files_touched)
          FROM checkpoints c WHERE c.session_id = t.id) AS body, t.started_at AS at`,
      own(sql`sessions`),
    ),
    checks: kind(
      sql`t.id, t.shown AS title, json_array(t.result, t.kind, t.subdir, (SELECT title FROM work_items WHERE id = t.work_item_id)) AS meta, '{}' AS body, t.ran_at AS at`,
      own(sql`run_checks`),
    ),
    changes: kind(
      sql`t.id, t.title, json_array(t.action, CASE t.entity_type WHEN 'project' THEN 'repo' ELSE t.entity_type END, t.changed_by, t.machine) AS meta, json_object('Reason', t.reason, 'Before', t.snapshot) AS body, t.changed_at AS at`,
      own(sql`revisions`),
    ),
    activity: kind(
      sql`t.id, (SELECT title FROM work_items WHERE id = t.work_item_id) AS title, json_array(t.kind, t.actor_name) AS meta, json_object('', t.body) AS body, t.created_at AS at`,
      own(sql`activity`),
    ),
    // Never the token: whoever has it can join the workspace.
    invites: kind(sql`t.id, t.email AS title, '[]' AS meta, '{}' AS body, t.created_at AS at`, own(sql`invites`)),
  };
}

/** A list saved as JSON as one item per line, and any other text as it is. */
function plain(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text.startsWith("[")) return text;
  try {
    const list: unknown = JSON.parse(text);
    if (Array.isArray(list) && list.every((entry) => typeof entry === "string")) return list.join("\n");
  } catch {
    // Text that only starts like a list.
  }
  return text;
}

const shown = ({ id, title, meta, body, at }: Row) => ({
  id,
  title: title ?? "",
  meta: (JSON.parse(meta) as unknown[]).filter(Boolean).join(" · "),
  body: Object.entries(JSON.parse(body ?? "{}") as Record<string, unknown>)
    .map(([label, value]) => [label, plain(value)])
    .filter(([, text]) => text)
    .map(([label, text]) => (label ? `${label}: ${text}` : text))
    .join("\n\n"),
  at,
});

async function overview(db: Db) {
  const week = now() - 7 * DAY;
  const totals = (await db.get<Record<string, number>>(sql`SELECT
    (SELECT count(*) FROM users) AS users,
    (SELECT count(*) FROM users WHERE created_at >= ${week}) AS users_week,
    (SELECT count(DISTINCT user_id) FROM api_tokens WHERE last_used_at IS NOT NULL) AS using_ever,
    (SELECT count(DISTINCT user_id) FROM api_tokens WHERE last_used_at >= ${week}) AS using_week,
    (SELECT count(*) FROM projects) AS projects,
    (SELECT count(*) FROM work_items) AS tickets,
    (SELECT count(*) FROM handoffs) AS handoffs,
    (SELECT count(*) FROM notes WHERE removed_at IS NULL) AS notes`))!;
  const plans = await db.all<{ plan: string; subscriptionStatus: string; many: number }>(
    sql`SELECT plan, subscription_status AS "subscriptionStatus", count(*) AS many FROM workspaces GROUP BY 1, 2`,
  );
  const sum = (rows: typeof plans) => rows.reduce((total, row) => total + row.many, 0);
  // Days are UTC, like everything else the server counts.
  const today = Math.floor(now() / DAY);
  const first = today - DAYS + 1;
  const perDay = async (table: SQL, time: SQL, only: SQL) => {
    const rows = await db.all<{ day: number; many: number }>(sql`SELECT ${time} / 86400000 AS day, count(*) AS many FROM ${table} WHERE ${time} >= ${first * DAY} AND ${only} GROUP BY 1`);
    return new Map(rows.map((row) => [row.day, row.many]));
  };
  const signUps = await perDay(sql`users`, sql`created_at`, sql`1`);
  const claims = await perDay(sql`sessions`, sql`started_at`, sql`actor_type = 'agent'`);
  return {
    users: { total: totals.users, week: totals.users_week },
    usingAgents: { ever: totals.using_ever, week: totals.using_week },
    workspaces: { total: sum(plans), paid: sum(plans.filter(workspaceHasHostedPlan)), overdue: sum(plans.filter(workspacePaymentOverdue)) },
    stored: { projects: totals.projects, tickets: totals.tickets, handoffs: totals.handoffs, notes: totals.notes },
    days: Array.from({ length: DAYS }, (_, i) => ({
      day: new Date((first + i) * DAY).toISOString().slice(0, 10),
      signUps: signUps.get(first + i) ?? 0,
      claims: claims.get(first + i) ?? 0,
    })),
  };
}

type Asked = { q: string; offset: number };

function asked(request: Request): Asked & { kind: string } {
  const query = new URL(request.url).searchParams;
  return {
    q: (query.get("q") ?? "").trim().toLowerCase().slice(0, 200),
    offset: Math.max(0, Math.floor(Number(query.get("offset")) || 0)),
    kind: query.get("kind") ?? "",
  };
}

// instr, not LIKE, where % and _ would match anything.
const has = (column: SQL, q: string) => sql`instr(lower(${column}), ${q}) > 0`;

async function listUsers(db: Db, { q, offset }: Asked) {
  const where = q ? sql`${has(sql`email`, q)} OR ${has(sql`name`, q)}` : sql`1`;
  const rows = await db.all<{ github: number } & Record<string, unknown>>(sql`
    SELECT u.id, u.email, u.name, u.created_at AS "createdAt", u.github_id IS NOT NULL AS github,
      (SELECT count(*) FROM members WHERE user_id = u.id) AS workspaces,
      (SELECT count(*) FROM api_tokens WHERE user_id = u.id) AS agents,
      (SELECT max(last_used_at) FROM api_tokens WHERE user_id = u.id) AS "lastAgentUse"
    FROM (SELECT id, email, name, created_at, github_id FROM users WHERE ${where} ORDER BY created_at DESC, id LIMIT ${PAGE} OFFSET ${offset}) u
    ORDER BY u.created_at DESC, u.id`);
  const count = await db.get<{ total: number }>(sql`SELECT count(*) AS total FROM users WHERE ${where}`);
  return { rows: rows.map((row) => ({ ...row, github: Boolean(row.github) })), total: count!.total };
}

/** One workspace, or a page of them. */
async function workspaceRows(db: Db, chosen: SQL) {
  const rows = await db.all<{ plan: string; subscriptionStatus: string } & Record<string, unknown>>(sql`
    SELECT w.id, w.name, w.plan, w.subscription_status AS "subscriptionStatus", w.paddle_customer_id AS "paddleCustomerId", w.created_at AS "createdAt",
      (SELECT u.email FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) AS owner,
      (SELECT count(*) FROM members WHERE workspace_id = w.id) AS members,
      (SELECT count(*) FROM projects WHERE workspace_id = w.id) AS projects,
      (SELECT count(*) FROM work_items WHERE workspace_id = w.id) AS tickets,
      (SELECT count(*) FROM notes WHERE workspace_id = w.id AND removed_at IS NULL) AS notes,
      (SELECT count(*) FROM sessions WHERE workspace_id = w.id AND actor_type = 'agent') AS claims,
      nullif(max(
        coalesce((SELECT max(updated_at) FROM work_items WHERE workspace_id = w.id), 0),
        coalesce((SELECT max(updated_at) FROM notes WHERE workspace_id = w.id), 0),
        coalesce((SELECT max(started_at) FROM sessions WHERE workspace_id = w.id), 0),
        coalesce((SELECT max(last_seen_at) FROM agent_runs WHERE workspace_id = w.id), 0),
        coalesce((SELECT max(last_used_at) FROM api_tokens WHERE workspace_id = w.id), 0)), 0) AS "lastActive"
    FROM (SELECT * FROM workspaces ${chosen}) w
    ORDER BY w.created_at DESC, w.id`);
  return rows.map(({ subscriptionStatus, ...row }) => ({
    ...row,
    plan: workspacePaymentOverdue({ subscriptionStatus }) ? "overdue" : workspaceHasHostedPlan({ plan: row.plan, subscriptionStatus }) ? "paid" : "free",
  }));
}

async function listWorkspaces(db: Db, { q, offset }: Asked) {
  const where = q
    ? sql`${has(sql`name`, q)} OR id IN (SELECT m.workspace_id FROM members m JOIN users u ON u.id = m.user_id WHERE ${has(sql`u.email`, q)})`
    : sql`1`;
  const rows = await workspaceRows(db, sql`WHERE ${where} ORDER BY created_at DESC, id LIMIT ${PAGE} OFFSET ${offset}`);
  const count = await db.get<{ total: number }>(sql`SELECT count(*) AS total FROM workspaces WHERE ${where}`);
  return { rows, total: count!.total };
}

async function userDetail(db: Db, id: string) {
  const user = await db.get<{ github: number; githubAccess: number } & Record<string, unknown>>(sql`
    SELECT id, email, name, created_at AS "createdAt", github_id IS NOT NULL AS github, github_access_token IS NOT NULL AS "githubAccess" FROM users WHERE id = ${id}`);
  if (!user) return null;
  const workspaces = await db.all(sql`
    SELECT w.id, w.name, m.role, m.created_at AS "joinedAt" FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ${id} ORDER BY m.created_at`);
  const agents = await db.all<{ machine: string | null }>(sql`
    SELECT t.id, t.name, t.client_name AS "clientName", t.machine, CASE WHEN t.access IS NULL THEN 'full' ELSE 'read' END AS access,
      t.created_at AS "createdAt", t.last_used_at AS "lastUsedAt", w.name AS workspace
    FROM api_tokens t LEFT JOIN workspaces w ON w.id = t.workspace_id WHERE t.user_id = ${id} ORDER BY t.last_used_at DESC, t.created_at DESC`);
  return {
    user: { ...user, github: Boolean(user.github), githubAccess: Boolean(user.githubAccess) },
    workspaces,
    agents: contentOpen() ? agents : agents.map((agent) => ({ ...agent, machine: null })),
  };
}

async function workspaceDetail(db: Db, id: string) {
  const [workspace] = await workspaceRows(db, sql`WHERE id = ${id}`);
  if (!workspace) return null;
  const members = await db.all(sql`
    SELECT u.id, u.name, u.email, m.role, m.created_at AS "joinedAt" FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ${id} ORDER BY m.created_at`);
  const all = Object.entries(kinds(id));
  const counts = await db.get<Record<string, number>>(sql`SELECT ${sql.join(all.map(([name, kind]) => sql`(${kind.count}) AS ${sql.identifier(name)}`), sql`, `)}`);
  return { workspace, members, counts, contentOpen: contentOpen(), contentFrom: adminContentFrom };
}

async function content(db: Db, workspaceId: string, { kind: name, offset }: Asked & { kind: string }) {
  const all = kinds(workspaceId);
  const known = Object.hasOwn(all, name) && (await db.get(sql`SELECT id FROM workspaces WHERE id = ${workspaceId}`));
  if (!known) return null;
  const rows = await db.all<Row>(sql`${all[name].rows} ORDER BY at DESC, t.id LIMIT ${PAGE} OFFSET ${offset}`);
  const count = await db.get<{ total: number }>(sql`SELECT (${all[name].count}) AS total`);
  return { rows: rows.map(shown), total: count!.total };
}

export async function handleAdmin(db: Db, user: SessionUser, request: Request, route: string): Promise<Response> {
  if (!isAdmin(user) || request.method !== "GET") return notFound();
  const [, area, id, part, ...more] = route.split("/");
  if (more.length || (part !== undefined && part !== "content")) return notFound();
  const query = asked(request);
  let found: unknown = null;
  if (area === "overview" && !id) found = await overview(db);
  else if (area === "users" && !part) found = id ? await userDetail(db, id) : await listUsers(db, query);
  else if (area === "workspaces" && !part) found = id ? await workspaceDetail(db, id) : await listWorkspaces(db, query);
  else if (area === "workspaces" && !contentOpen()) return reply({ error: `What workspaces hold can be read from ${adminContentFrom}, the date in the privacy policy` }, 403);
  else if (area === "workspaces") found = await content(db, id, query);
  return found ? reply(found) : notFound();
}
