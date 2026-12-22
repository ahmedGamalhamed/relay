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
    `);
  });
  await relay.devSignIn();
  assert.ok(columns(relay.sqlite, "projects").includes("repo_key"));
  const tokenColumns = columns(relay.sqlite, "api_tokens");
  assert.ok(tokenColumns.includes("client_name"));
  assert.ok(tokenColumns.includes("machine"));
  for (const column of ["oauth_client_id", "refresh_hash", "expires_at", "refresh_expires_at", "access"]) assert.ok(tokenColumns.includes(column), column);
  for (const column of ["registered_from", "last_token_at"]) assert.ok(columns(relay.sqlite, "oauth_clients").includes(column), column);
  const tables = objects(relay.sqlite, "table");
  assert.ok(tables.includes("notes"));
  assert.ok(tables.includes("revisions"));
  assert.ok(tables.includes("oauth_clients"));
  assert.ok(tables.includes("oauth_codes"));
  for (const index of ["idx_projects_repo_key", "idx_api_tokens_client", "idx_oauth_clients_from"]) assert.ok(objects(relay.sqlite, "index").includes(index), index);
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
