export const INIT_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  github_id TEXT,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  github_access_token TEXT,
  github_refresh_token TEXT,
  github_token_expires_at INTEGER,
  github_refresh_token_expires_at INTEGER,
  github_refresh_lock_until INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  subscription_status TEXT NOT NULL DEFAULT 'inactive',
  paddle_customer_id TEXT,
  paddle_subscription_id TEXT,
  created_at INTEGER NOT NULL,
  requests_off_at INTEGER,
  requests_notice_closed_at INTEGER
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  email TEXT NOT NULL,
  token TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT,
  repo_url TEXT,
  repo_key TEXT,
  merge_releases TEXT,
  merges_checked_at INTEGER,
  merges_problem TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS context_pages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  enforcement TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS work_items (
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
  follows_id TEXT,
  merged_at INTEGER,
  merged_pr INTEGER,
  merged_url TEXT,
  merge_acted TEXT,
  merge_basis TEXT,
  merge_checked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL,
  author_type TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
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
CREATE TABLE IF NOT EXISTS handoffs (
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
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  prefix TEXT NOT NULL,
  client_name TEXT,
  machine TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  oauth_client_id TEXT,
  refresh_hash TEXT,
  expires_at INTEGER,
  refresh_expires_at INTEGER,
  access TEXT
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  registered_from TEXT,
  last_token_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paddle_events (
  event_id TEXT PRIMARY KEY,
  processed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paddle_subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT,
  status TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  href TEXT NOT NULL,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  work_item_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoints (
  session_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  git_branch TEXT NOT NULL,
  git_commit TEXT NOT NULL,
  subject TEXT NOT NULL,
  machine TEXT,
  commits INTEGER NOT NULL DEFAULT 0,
  files_touched TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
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
  removed_at INTEGER,
  topic_id TEXT
);
CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  guide TEXT NOT NULL,
  created_by_user_id TEXT,
  agent TEXT,
  machine TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  removed_at INTEGER
);
CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  title TEXT NOT NULL,
  snapshot TEXT,
  reason TEXT,
  changed_by TEXT,
  machine TEXT,
  changed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  user_id TEXT,
  agent TEXT,
  title TEXT NOT NULL,
  problem TEXT NOT NULL,
  original_title TEXT NOT NULL,
  original_problem TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new',
  decline_reason TEXT,
  ticket_id TEXT,
  merged_into TEXT,
  published_at INTEGER,
  shipped_at INTEGER,
  reopened_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS request_reports (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent TEXT,
  example TEXT NOT NULL,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS request_answers (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  ticket_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent TEXT,
  helped INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS request_board (
  workspace_id TEXT PRIMARY KEY,
  opened_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_workspace ON members(workspace_id);
CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id);
CREATE INDEX IF NOT EXISTS idx_work_project ON work_items(project_id);
CREATE INDEX IF NOT EXISTS idx_work_status ON work_items(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_context_workspace ON context_pages(workspace_id);
CREATE INDEX IF NOT EXISTS idx_rules_workspace ON rules(workspace_id);
CREATE INDEX IF NOT EXISTS idx_handoffs_work ON handoffs(work_item_id);
CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_sessions_work ON sessions(work_item_id, started_at);
CREATE INDEX IF NOT EXISTS idx_comments_work ON comments(work_item_id);
CREATE INDEX IF NOT EXISTS idx_activity_work ON activity(work_item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_paddle_subscriptions_workspace ON paddle_subscriptions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_notes_workspace ON notes(workspace_id, project_id);
CREATE INDEX IF NOT EXISTS idx_revisions_entity ON revisions(entity_type, entity_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_revisions_workspace ON revisions(workspace_id, changed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_topics_name ON topics(workspace_id, name);
CREATE INDEX IF NOT EXISTS idx_requests_state ON requests(state);
CREATE INDEX IF NOT EXISTS idx_requests_workspace ON requests(workspace_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_reports_day ON request_reports(request_id, workspace_id, day);
CREATE INDEX IF NOT EXISTS idx_request_reports_workspace ON request_reports(workspace_id, day);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_answers_ticket ON request_answers(request_id, workspace_id, ticket_id);
`;

// Columns that databases created by an earlier version are missing, per table.
const ADDED_COLUMNS: Record<string, string[]> = {
  users: [
    "github_access_token TEXT",
    "github_refresh_token TEXT",
    "github_token_expires_at INTEGER",
    "github_refresh_token_expires_at INTEGER",
    "github_refresh_lock_until INTEGER",
  ],
  workspaces: ["requests_off_at INTEGER", "requests_notice_closed_at INTEGER"],
  projects: ["repo_key TEXT", "merge_releases TEXT", "merges_checked_at INTEGER", "merges_problem TEXT"],
  work_items: ["follows_id TEXT", "merged_at INTEGER", "merged_pr INTEGER", "merged_url TEXT", "merge_acted TEXT", "merge_basis TEXT", "merge_checked_at INTEGER"],
  api_tokens: ["client_name TEXT", "machine TEXT", "oauth_client_id TEXT", "refresh_hash TEXT", "expires_at INTEGER", "refresh_expires_at INTEGER", "access TEXT"],
  oauth_clients: ["registered_from TEXT", "last_token_at INTEGER"],
  notes: ["topic_id TEXT"],
};

// Indexes on columns that an ALTER may add, so they run after the ALTER statements.
const AFTER_ALTER_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash)",
  "CREATE INDEX IF NOT EXISTS idx_api_tokens_refresh ON api_tokens(refresh_hash) WHERE refresh_hash IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_api_tokens_client ON api_tokens(oauth_client_id) WHERE oauth_client_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_oauth_clients_from ON oauth_clients(registered_from, created_at) WHERE registered_from IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_repo_key ON projects(workspace_id, repo_key) WHERE repo_key IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_notes_topic ON notes(topic_id) WHERE topic_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_work_follows ON work_items(follows_id) WHERE follows_id IS NOT NULL",
];

export async function ensureSchema(db: D1Database) {
  const statements = INIT_SQL.split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await db.prepare(statement).run();
  }
  // Read first, so databases that are up to date skip the ALTER statements.
  const tables = Object.keys(ADDED_COLUMNS);
  const reads = await db.batch<{ name: string }>(tables.map((table) => db.prepare(`PRAGMA table_info(${table})`)));
  const existing = new Set(reads.flatMap((read, i) => read.results.map((row) => `${tables[i]}.${row.name}`)));
  for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
    for (const column of columns) {
      if (existing.has(`${table}.${column.split(" ")[0]}`)) continue;
      try {
        await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column}`).run();
      } catch (error) {
        // Another request can add the column first.
        if (!String(error).includes("duplicate column")) throw error;
      }
    }
  }
  for (const statement of AFTER_ALTER_SQL) await db.prepare(statement).run();
}
