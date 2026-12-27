import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const columns = (sqlite: any, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const objects = (sqlite: any, type: string) =>
  (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = ?").all(type) as Array<{ name: string }>).map((r) => r.name);
type Relay = ReturnType<typeof startRelay>;
const rows = (sqlite: any, sql: string) => sqlite.prepare(sql).all().map((row: object) => ({ ...row }));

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
      CREATE TABLE handoffs (
        id TEXT PRIMARY KEY,
        work_item_id TEXT NOT NULL,
        session_id TEXT,
        summary TEXT NOT NULL,
        done TEXT NOT NULL DEFAULT '[]',
        remaining TEXT NOT NULL DEFAULT '[]',
        files_touched TEXT NOT NULL DEFAULT '[]',
        decisions TEXT NOT NULL DEFAULT '[]',
        blockers TEXT NOT NULL DEFAULT '[]',
        next_action TEXT NOT NULL DEFAULT '',
        resume_instructions TEXT NOT NULL DEFAULT '',
        git_branch TEXT,
        git_commit TEXT,
        machine TEXT,
        agent TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO projects (id, workspace_id, name, slug, created_at) VALUES ('p1', 'w1', 'App', 'app', 1);
      INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at)
        VALUES ('i1', 'w1', 'p1', 'task', 'Old task', 'built', 1, 1);
      INSERT INTO handoffs (id, work_item_id, summary, created_at) VALUES ('h1', 'i1', 'Old handoff', 1);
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
  // Rows from before keep what they had: no proof, nothing required, written by an agent.
  assert.deepEqual(rows(relay.sqlite, "SELECT title, status, proof, built_by FROM work_items WHERE id = 'i1'"), [
    { title: "Old task", status: "built", proof: null, built_by: null },
  ]);
  assert.deepEqual(rows(relay.sqlite, "SELECT name, required_checks, require_proof FROM projects WHERE id = 'p1'"), [
    { name: "App", required_checks: "[]", require_proof: 0 },
  ]);
  assert.deepEqual(rows(relay.sqlite, "SELECT summary, facts, automatic FROM handoffs WHERE id = 'h1'"), [
    { summary: "Old handoff", facts: null, automatic: 0 },
  ]);
  for (const table of ["agent_runs", "run_checks"]) assert.ok(tables.includes(table), table);
  const run = relay.sqlite.prepare(
    `INSERT INTO agent_runs (id, workspace_id, agent, agent_session_id, script_version, started_at, last_seen_at)
     VALUES (?, 'w1', 'claude-code', 's1', '1', 1, 1)`,
  );
  run.run("r1");
  assert.throws(() => run.run("r2"), /UNIQUE/);
  const check = relay.sqlite.prepare(
    `INSERT INTO run_checks (id, run_id, workspace_id, tool_use_id, check_id, shown, core, subdir, kind, full, whole, result, ran_at)
     VALUES (?, 'r1', 'w1', 't1', ?, 'pnpm test', 'pnpm test', '', 'test', 1, 1, 'passed', 1)`,
  );
  check.run("c1", "k1");
  // One command can hold several checks.
  check.run("c2", "k2");
  assert.throws(() => check.run("c3", "k1"), /UNIQUE/);
  // Its workspace is older than the sign-in above, so hand it to that person's to read it through the app.
  relay.sqlite.exec("UPDATE notes SET workspace_id = (SELECT id FROM workspaces)");
  const read = (await (await relay.api("notes")).json()) as any[];
  assert.deepEqual(read.map(({ id, title, body, topicId }) => ({ id, title, body, topicId })), [
    { id: "note_old", title: "Run the tests", body: "pnpm test", topicId: null },
  ]);
});

const DRIZZLE = new URL("../apps/web/drizzle/", import.meta.url);
const FILES = readdirSync(DRIZZLE).filter((file) => file.endsWith(".sql")).sort();
const apply = (sqlite: any, files: string[]) => files.forEach((file) => sqlite.exec(readFileSync(new URL(file, DRIZZLE), "utf8")));
const drizzle = (sqlite: any, upTo: string) => apply(sqlite, FILES.filter((file) => file.slice(0, 4) <= upTo));
// versolle.com had every other file, such as 0011, 0013 and 0014, before the plugin's 0010. The board's 0015 is newer than
// all of them.
const [PLUGIN, REQUESTS] = ["0010", "0015"].map((number) => FILES.find((file) => file.startsWith(number))!);
const allBut = (...missing: string[]) => (sqlite: any) => apply(sqlite, FILES.filter((file) => !missing.includes(file)));
const beforePlugin = allBut(PLUGIN, REQUESTS);
const live = allBut(REQUESTS);
const REQUEST_TABLES = ["requests", "request_reports", "request_answers", "request_board"];

// Columns and indexes by name, since an upgrade adds columns at the end.
const shape = (sqlite: any, table: string) => ({
  columns: rows(sqlite, `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${table}') ORDER BY name`),
  indexes: rows(sqlite, `SELECT name, "unique", partial FROM pragma_index_list('${table}') WHERE origin = 'c' ORDER BY name`).map(
    (index: { name: string }) => ({ ...index, on: rows(sqlite, `SELECT name FROM pragma_index_info('${index.name}')`).map((c: { name: string }) => c.name) }),
  ),
});

test("every database ends with the same tables, whichever files it already had", async () => {
  const fresh = startRelay();
  await fresh.devSignIn();
  const tables = objects(fresh.sqlite, "table").filter((table) => !table.startsWith("sqlite_"));
  for (const table of ["agent_runs", "run_checks", "work_items", "projects", "handoffs", "sessions", "comments", "workspaces", ...REQUEST_TABLES]) assert.ok(tables.includes(table), table);
  const isSame = (name: string, { sqlite }: Relay) => {
    for (const table of tables) assert.deepEqual(shape(sqlite, table), shape(fresh.sqlite, table), `${name}: ${table}`);
  };
  const before: Record<string, (sqlite: any) => void> = {
    "from before both": (sqlite) => drizzle(sqlite, "0009"),
    "live, with all but 0015": live,
    "without 0010 and 0015": beforePlugin,
    "with 0015 but not 0010": allBut(PLUGIN),
    "with 0010 but not 0011": (sqlite) => drizzle(sqlite, "0010"),
  };
  for (const [name, setup] of Object.entries(before)) {
    const relay = startRelay(setup);
    await relay.devSignIn();
    isSame(name, relay);
  }
  // The same through the files alone. The CLI runs those a database lacks, so one from before the plugin gets 0010 late.
  isSame("all files in order", startRelay((sqlite) => apply(sqlite, FILES)));
  isSame("0010 and 0015 last", startRelay((sqlite) => (beforePlugin(sqlite), apply(sqlite, [PLUGIN, REQUESTS]))));
  const indexed = (table: string) => shape(fresh.sqlite, table).indexes.map((i: any) => `${i.unique ? "unique " : ""}${i.on.join(",")}`).sort();
  assert.deepEqual(indexed("agent_runs"), ["unique workspace_id,agent_session_id,agent_id", "work_item_id", "work_item_id,last_seen_at,id", "workspace_id,folder_hash,last_seen_at", "workspace_id,project_id,last_seen_at"]);
  assert.deepEqual(indexed("run_checks"), ["unique run_id,tool_use_id,check_id", "work_item_id,ran_at"]);
});

test("the live database keeps its workspaces and what the plugin recorded when it gets the requests board", async () => {
  const relay = startRelay((sqlite) => {
    live(sqlite);
    sqlite.exec(`
      INSERT INTO workspaces (id, name, slug, created_at) VALUES ('w1', 'Acme', 'acme', 1);
      INSERT INTO handoffs (id, work_item_id, summary, facts, automatic, created_at) VALUES ('h1', 'i1', 'Stopped', '{}', 1, 1);
      INSERT INTO agent_runs (id, workspace_id, agent, agent_session_id, script_version, started_at, last_seen_at)
        VALUES ('r1', 'w1', 'claude-code', 's1', '1', 1, 1);
    `);
    // As on versolle.com: the plugin's tables, and none of the board's.
    const tables = objects(sqlite, "table");
    assert.ok(tables.includes("agent_runs"));
    for (const table of REQUEST_TABLES) assert.ok(!tables.includes(table), table);
  });
  await relay.devSignIn();
  for (const table of REQUEST_TABLES) assert.deepEqual(rows(relay.sqlite, `SELECT * FROM ${table}`), [], table);
  // Nobody has switched the board off or closed its notice.
  assert.deepEqual(rows(relay.sqlite, "SELECT name, requests_off_at, requests_notice_closed_at FROM workspaces WHERE id = 'w1'"), [
    { name: "Acme", requests_off_at: null, requests_notice_closed_at: null },
  ]);
  assert.deepEqual(rows(relay.sqlite, "SELECT summary, facts, automatic FROM handoffs"), [{ summary: "Stopped", facts: "{}", automatic: 1 }]);
  assert.deepEqual(rows(relay.sqlite, "SELECT id, agent_session_id FROM agent_runs"), [{ id: "r1", agent_session_id: "s1" }]);
});

test("a database from before the plugin keeps its tasks, what is known of their merges, and its topics", async () => {
  const relay = startRelay((sqlite) => {
    beforePlugin(sqlite);
    sqlite.exec(`
      INSERT INTO projects (id, workspace_id, name, slug, merge_releases, created_at) VALUES ('p1', 'w1', 'App', 'app', 'yes', 1);
      INSERT INTO work_items (id, workspace_id, project_id, type, title, status, follows_id, merged_at, merged_pr, merge_acted, created_at, updated_at)
        VALUES ('i1', 'w1', 'p1', 'task', 'Merged', 'released', 'i0', 5, 34, 'released', 1, 1);
      INSERT INTO topics (id, workspace_id, name, description, guide, created_at, updated_at) VALUES ('t1', 'w1', 'seo', 'Search', '', 1, 1);
      INSERT INTO notes (id, workspace_id, topic_id, title, body, created_at, updated_at) VALUES ('n1', 'w1', 't1', 'Titles', 'Short', 1, 1);
    `);
    // Without the plugin's tables.
    assert.ok(!objects(sqlite, "table").includes("agent_runs"));
  });
  await relay.devSignIn();
  assert.ok(objects(relay.sqlite, "table").includes("agent_runs"));
  assert.deepEqual(rows(relay.sqlite, "SELECT topics.name, notes.title FROM notes JOIN topics ON topics.id = notes.topic_id"), [{ name: "seo", title: "Titles" }]);
  assert.deepEqual(rows(relay.sqlite, "SELECT status, follows_id, merged_at, merged_pr, merge_acted, proof, built_by FROM work_items"), [
    { status: "released", follows_id: "i0", merged_at: 5, merged_pr: 34, merge_acted: "released", proof: null, built_by: null },
  ]);
  assert.deepEqual(rows(relay.sqlite, "SELECT merge_releases, required_checks, require_proof FROM projects WHERE id = 'p1'"), [
    { merge_releases: "yes", required_checks: "[]", require_proof: 0 },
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

test("a half finished upgrade is completed, even by two requests at once", async () => {
  const relay = startRelay((sqlite) => {
    drizzle(sqlite, "0009");
    sqlite.exec("ALTER TABLE projects ADD COLUMN required_checks TEXT NOT NULL DEFAULT '[]'");
  });
  const replies = await Promise.all([relay.api("auth/config"), relay.api("auth/config")]);
  assert.deepEqual(replies.map((res) => res.status), [200, 200]);
  for (const column of ["required_checks", "require_proof"]) assert.ok(columns(relay.sqlite, "projects").includes(column), column);
  assert.ok(objects(relay.sqlite, "table").includes("agent_runs"));
});

test("the test database runs a batch in one transaction, as D1 does", async () => {
  const relay = startRelay();
  const db = relay.env.DB as D1Database;
  await db.prepare("CREATE TABLE t (id INTEGER PRIMARY KEY)").run();
  await assert.rejects(db.batch([db.prepare("INSERT INTO t VALUES (1)"), db.prepare("INSERT INTO t VALUES (1)")]), /UNIQUE/);
  assert.deepEqual(rows(relay.sqlite, "SELECT * FROM t"), []);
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
