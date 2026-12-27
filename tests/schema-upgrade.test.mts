import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const columns = (sqlite: any, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const objects = (sqlite: any, type: string) =>
  (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = ?").all(type) as Array<{ name: string }>).map((r) => r.name);

test("a database from the previous version gains the new columns and tables", async () => {
  const relay = startRelay((sqlite) => {
    sqlite.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free',
        subscription_status TEXT NOT NULL DEFAULT 'inactive',
        paddle_customer_id TEXT,
        paddle_subscription_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        description TEXT,
        repo_url TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE api_tokens (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        prefix TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
      CREATE TABLE oauth_clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE work_items (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        parent_id TEXT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'inbox',
        priority TEXT,
        severity TEXT,
        assignee_id TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE comments (
        id TEXT PRIMARY KEY,
        work_item_id TEXT NOT NULL,
        author_type TEXT NOT NULL,
        author_name TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT,
        work_item_id TEXT,
        actor_type TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        machine TEXT,
        account_hint TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        created_by_user_id TEXT,
        agent TEXT,
        machine TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        updated_by TEXT,
        removed_at INTEGER
      );
      INSERT INTO notes (id, workspace_id, title, body, created_at, updated_at)
        VALUES ('note_old', 'w1', 'Run the tests', 'pnpm test', 1, 1);
    `);
  });
  await relay.devSignIn();
  assert.ok(columns(relay.sqlite, "projects").includes("repo_key"));
  const tokenColumns = columns(relay.sqlite, "api_tokens");
  assert.ok(tokenColumns.includes("client_name"));
  assert.ok(tokenColumns.includes("machine"));
  for (const column of ["oauth_client_id", "refresh_hash", "expires_at", "refresh_expires_at", "access"]) assert.ok(tokenColumns.includes(column), column);
  for (const column of ["registered_from", "last_token_at"]) assert.ok(columns(relay.sqlite, "oauth_clients").includes(column), column);
  for (const column of ["follows_id", "merged_at", "merged_pr", "merged_url", "merge_acted", "merge_basis", "merge_checked_at"]) assert.ok(columns(relay.sqlite, "work_items").includes(column), column);
  for (const column of ["merge_releases", "merges_checked_at", "merges_problem"]) assert.ok(columns(relay.sqlite, "projects").includes(column), column);
  const tables = objects(relay.sqlite, "table");
  assert.ok(tables.includes("notes"));
  // A row from before topics is in no topic.
  assert.deepEqual(
    { ...(relay.sqlite.prepare("SELECT title, body, topic_id FROM notes WHERE id = 'note_old'").get() as object) },
    { title: "Run the tests", body: "pnpm test", topic_id: null },
  );
  assert.ok(tables.includes("topics"));
  assert.ok(columns(relay.sqlite, "notes").includes("topic_id"));
  assert.ok(tables.includes("revisions"));
  assert.ok(tables.includes("oauth_clients"));
  assert.ok(tables.includes("oauth_codes"));
  assert.ok(tables.includes("paddle_subscriptions"));
  for (const index of ["idx_projects_repo_key", "idx_api_tokens_client", "idx_oauth_clients_from", "idx_work_follows", "idx_sessions_work", "idx_comments_work", "idx_topics_name", "idx_notes_topic"]) assert.ok(objects(relay.sqlite, "index").includes(index), index);
  for (const column of ["requests_off_at", "requests_notice_closed_at"]) assert.ok(columns(relay.sqlite, "workspaces").includes(column), column);
  for (const table of ["requests", "request_reports", "request_answers", "request_board"]) assert.ok(tables.includes(table), table);
  for (const index of ["idx_requests_state", "idx_requests_workspace", "idx_request_reports_day", "idx_request_reports_workspace", "idx_request_answers_ticket"]) assert.ok(objects(relay.sqlite, "index").includes(index), index);
  const unique = (table: string) =>
    (relay.sqlite.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number }>).filter((i) => i.unique).map((i) => i.name);
  assert.ok(unique("request_reports").includes("idx_request_reports_day"));
  assert.ok(unique("request_answers").includes("idx_request_answers_ticket"));
  // Its workspace is older than the sign-in above, so hand it to that person's to read it through the app.
  relay.sqlite.exec("UPDATE notes SET workspace_id = (SELECT id FROM workspaces)");
  const read = (await (await relay.api("notes")).json()) as any[];
  assert.deepEqual(read.map(({ id, title, body, topicId }) => ({ id, title, body, topicId })), [
    { id: "note_old", title: "Run the tests", body: "pnpm test", topicId: null },
  ]);
});

test("two projects can't share a repo key in one workspace", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const insert = (id: string, repoKey: string | null) =>
    relay.sqlite
      .prepare("INSERT INTO projects (id, workspace_id, name, slug, repo_key, created_at) VALUES (?, 'w1', ?, ?, ?, 1)")
      .run(id, id, id, repoKey);
  insert("a", "github.com/acme/app");
  assert.throws(() => insert("b", "github.com/acme/app"), /UNIQUE/);
  insert("c", null);
  insert("d", null);
});

test("the database is set up once, and again only after a setup that failed", async () => {
  const relay = startRelay();
  const db = relay.env.DB as { prepare: (sql: string) => unknown };
  const prepare = db.prepare;
  let setup: string[] = [];
  let broken = true;
  db.prepare = (sql) => {
    if (/^\s*(CREATE|ALTER|PRAGMA)\b/.test(sql)) setup.push(sql);
    if (broken && sql.includes("idx_work_follows")) throw new Error("D1 is down");
    return prepare(sql);
  };
  await assert.rejects(relay.api("health"), /D1 is down/);
  const statements = setup;
  assert.ok(statements.length > 20);

  broken = false;
  setup = [];
  assert.equal((await relay.api("health")).status, 200);
  assert.deepEqual(setup, statements);

  setup = [];
  assert.equal((await relay.api("health")).status, 200);
  assert.deepEqual(setup, []);
});
