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
  created_at INTEGER NOT NULL,
  required_checks TEXT NOT NULL DEFAULT '[]',
  require_proof INTEGER NOT NULL DEFAULT 0,
  team_id TEXT
);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  triage INTEGER NOT NULL DEFAULT 1,
  ships_code INTEGER NOT NULL DEFAULT 1,
  last_number INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS team_keys (
  workspace_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  key TEXT NOT NULL,
  current INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS team_members (
  workspace_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS board_columns (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  position INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS former_numbers (
  workspace_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  work_item_id TEXT NOT NULL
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
  project_id TEXT,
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
  updated_at INTEGER NOT NULL,
  proof TEXT,
  built_by TEXT,
  team_id TEXT,
  number INTEGER,
  column_id TEXT,
  repo_changed_at INTEGER,
  place REAL,
  blocked_reason TEXT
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
  ended_at INTEGER,
  run_id TEXT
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
  created_at INTEGER NOT NULL,
  facts TEXT,
  automatic INTEGER NOT NULL DEFAULT 0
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
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  agent TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT '',
  machine TEXT,
  folder_hash TEXT,
  work_item_id TEXT,
  session_id TEXT,
  claims TEXT,
  commits_seen TEXT,
  state TEXT,
  state_at INTEGER,
  clock_offset INTEGER,
  status_check_at INTEGER,
  stopped TEXT,
  ended_at INTEGER,
  resumed_at INTEGER,
  ends TEXT,
  script_version TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS run_checks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT '',
  workspace_id TEXT NOT NULL,
  work_item_id TEXT,
  tool_use_id TEXT NOT NULL,
  check_id TEXT NOT NULL,
  shown TEXT NOT NULL,
  core TEXT NOT NULL,
  subdir TEXT NOT NULL,
  kind TEXT NOT NULL,
  full INTEGER NOT NULL,
  whole INTEGER NOT NULL,
  result TEXT NOT NULL,
  why TEXT,
  content_id TEXT,
  listed TEXT,
  ran_at INTEGER NOT NULL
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(workspace_id, agent_session_id, agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(workspace_id, project_id, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_agent_runs_folder ON agent_runs(workspace_id, folder_hash, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_agent_runs_work ON agent_runs(work_item_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_taskless ON agent_runs(work_item_id, last_seen_at, id) WHERE work_item_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_run_checks_once ON run_checks(run_id, tool_use_id, check_id);
CREATE INDEX IF NOT EXISTS idx_run_checks_work ON run_checks(work_item_id, ran_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_topics_name ON topics(workspace_id, name);
CREATE INDEX IF NOT EXISTS idx_requests_state ON requests(state);
CREATE INDEX IF NOT EXISTS idx_requests_workspace ON requests(workspace_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_reports_day ON request_reports(request_id, workspace_id, day);
CREATE INDEX IF NOT EXISTS idx_request_reports_workspace ON request_reports(workspace_id, day);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_answers_ticket ON request_answers(request_id, workspace_id, ticket_id);
CREATE INDEX IF NOT EXISTS idx_teams_workspace ON teams(workspace_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_keys_key ON team_keys(workspace_id, key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_keys_current ON team_keys(team_id) WHERE current = 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_user ON team_members(team_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_board_columns_name ON board_columns(team_id, name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_former_numbers_number ON former_numbers(team_id, number);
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
  projects: ["repo_key TEXT", "merge_releases TEXT", "merges_checked_at INTEGER", "merges_problem TEXT", "required_checks TEXT NOT NULL DEFAULT '[]'", "require_proof INTEGER NOT NULL DEFAULT 0", "team_id TEXT"],
  work_items: ["follows_id TEXT", "merged_at INTEGER", "merged_pr INTEGER", "merged_url TEXT", "merge_acted TEXT", "merge_basis TEXT", "merge_checked_at INTEGER", "proof TEXT", "built_by TEXT", "team_id TEXT", "number INTEGER", "column_id TEXT", "repo_changed_at INTEGER", "place REAL", "blocked_reason TEXT"],
  sessions: ["run_id TEXT"],
  handoffs: ["facts TEXT", "automatic INTEGER NOT NULL DEFAULT 0"],
  api_tokens: ["client_name TEXT", "machine TEXT", "oauth_client_id TEXT", "refresh_hash TEXT", "expires_at INTEGER", "refresh_expires_at INTEGER", "access TEXT"],
  oauth_clients: ["registered_from TEXT", "last_token_at INTEGER"],
  notes: ["topic_id TEXT"],
};

// What an added column starts with, where that comes from the row. It goes in one transaction with the ALTER: a request that
// stops in between would leave the column empty, and the next one would find it there and not fill it.
const FILL_ADDED: Record<string, string> = {
  "work_items.place": "UPDATE work_items SET place = -updated_at", // the order the board showed before there were places
};

// Indexes on columns that an ALTER may add, so they run after the ALTER statements.
const AFTER_ALTER_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash)",
  "CREATE INDEX IF NOT EXISTS idx_api_tokens_refresh ON api_tokens(refresh_hash) WHERE refresh_hash IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_api_tokens_client ON api_tokens(oauth_client_id) WHERE oauth_client_id IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_oauth_clients_from ON oauth_clients(registered_from, created_at) WHERE registered_from IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_repo_key ON projects(workspace_id, repo_key) WHERE repo_key IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS idx_notes_topic ON notes(topic_id) WHERE topic_id IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_work_number ON work_items(team_id, number)",
  "CREATE INDEX IF NOT EXISTS idx_work_team ON work_items(team_id, status, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_work_project_status ON work_items(project_id, status, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_work_place ON work_items(column_id, place)",
  "CREATE INDEX IF NOT EXISTS idx_work_follows ON work_items(follows_id) WHERE follows_id IS NOT NULL",
];

const split = (sql: string) =>
  sql
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
const INIT = split(INIT_SQL);

// Read from the text above, so work_items there has to keep one column per line, with no comments or table constraints.
const WORK_TABLE = "CREATE TABLE IF NOT EXISTS work_items (";
const WORK_COLUMNS = INIT.find((statement) => statement.startsWith(WORK_TABLE))!.slice(WORK_TABLE.length, -1);
const WORK_NAMES = WORK_COLUMNS.trim().split("\n").map((line) => line.trim().split(" ")[0]);

type Column = { name: string; type: string; notnull: number };

// SQLite can only drop a NOT NULL by making the table again. Another request may have done that already and people may have
// used the result, so this copies all of our columns, with the rowid, which orders tickets of the same moment. Columns that
// someone added to their own copy by hand come along with their name, type and values.
function loosenWork(found: Column[]) {
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const added = found.filter((column) => !WORK_NAMES.includes(column.name.toLowerCase()));
  const names = ["rowid", ...WORK_NAMES, ...added.map((column) => quoted(column.name))].join(", ");
  return [
    `CREATE TABLE work_items_next (${WORK_COLUMNS})`,
    ...added.map((column) => `ALTER TABLE work_items_next ADD COLUMN ${quoted(column.name)} ${column.type}`),
    `INSERT INTO work_items_next (${names}) SELECT ${names} FROM work_items`,
    "DROP TABLE work_items",
    "ALTER TABLE work_items_next RENAME TO work_items",
    ...[...INIT, ...AFTER_ALTER_SQL].filter((statement) => statement.includes(" ON work_items(")),
  ];
}

// Tickets of a deleted workspace stay without a team, or every start would try again.
const UNPLACED_SQL = "SELECT 1 FROM work_items WHERE team_id IS NULL AND EXISTS (SELECT 1 FROM workspaces WHERE id = work_items.workspace_id) LIMIT 1";

// Gives each workspace without a team its first one, then each ticket without a team a place in it. The team's own row comes
// last, because the rows before it are only for a workspace that has no team: nobody who left a team is put back in it, and
// no renamed column is made again. The key is made from the slug, which is the name and "-workspace", as suggestKey would.
const PLACE_WORK = split(`
INSERT OR IGNORE INTO team_keys (workspace_id, team_id, key, current)
SELECT id, 'team_' || id, COALESCE(NULLIF(UPPER(SUBSTR(REPLACE(LTRIM(
  CASE WHEN slug = 'workspace' THEN '' WHEN slug LIKE '%-workspace' THEN SUBSTR(slug, 1, LENGTH(slug) - 10) ELSE slug END,
  '0123456789-'), '-', ''), 1, 3)), ''), 'TEAM'), 1
FROM workspaces WHERE NOT EXISTS (SELECT 1 FROM teams WHERE workspace_id = workspaces.id);
INSERT OR IGNORE INTO team_members (workspace_id, team_id, user_id)
SELECT workspace_id, 'team_' || workspace_id, user_id
FROM members WHERE workspace_id IN (SELECT id FROM workspaces) AND NOT EXISTS (SELECT 1 FROM teams WHERE workspace_id = members.workspace_id);
WITH first (status, name, position) AS (
  VALUES ('inbox', 'Triage', 0), ('backlog', 'Backlog', 1), ('next', 'Next', 2), ('active', 'Active', 3),
    ('blocked', 'Blocked', 4), ('built', 'Built', 5), ('released', 'Released', 6), ('dropped', 'Dropped', 7)
)
INSERT OR IGNORE INTO board_columns (id, workspace_id, team_id, name, status, position)
SELECT 'col_team_' || workspaces.id || '_' || first.status, workspaces.id, 'team_' || workspaces.id, first.name, first.status, first.position
FROM workspaces CROSS JOIN first WHERE NOT EXISTS (SELECT 1 FROM teams WHERE workspace_id = workspaces.id);
INSERT OR IGNORE INTO teams (id, workspace_id, name, position, created_at)
SELECT 'team_' || id, id, name, 0, created_at
FROM workspaces WHERE NOT EXISTS (SELECT 1 FROM teams WHERE workspace_id = workspaces.id);
UPDATE work_items SET team_id = placed.team_id, number = placed.number, column_id = (
  SELECT id FROM board_columns WHERE team_id = placed.team_id AND status = work_items.status ORDER BY position, id LIMIT 1
)
FROM (
  SELECT work.id, teams.id AS team_id, teams.last_number + ROW_NUMBER() OVER (PARTITION BY work.workspace_id ORDER BY work.created_at, work.rowid) AS number
  FROM work_items AS work JOIN teams ON teams.id = (SELECT id FROM teams WHERE workspace_id = work.workspace_id ORDER BY position, id LIMIT 1)
  WHERE work.team_id IS NULL
) AS placed
WHERE work_items.id = placed.id;
UPDATE teams SET last_number = (SELECT MAX(number) FROM work_items WHERE team_id = teams.id)
WHERE last_number < (SELECT MAX(number) FROM work_items WHERE team_id = teams.id);
`);

export async function ensureSchema(db: D1Database) {
  const run = (statements: string[]) => db.batch<Column>(statements.map((statement) => db.prepare(statement)));
  const tables = Object.keys(ADDED_COLUMNS);
  // Every Worker's first request waits for this, and the plugin's hooks give up after a few seconds, so it is all sent at
  // once. The columns are read too, so databases that are up to date skip the ALTER statements.
  const results = await run([...INIT, ...tables.map((table) => `PRAGMA table_info(${table})`)]);
  const reads = results.slice(INIT.length);
  const existing = new Map<string, Column>(reads.flatMap((read, i) => read.results.map((row) => [`${tables[i]}.${row.name}`, row] as const)));
  for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
    for (const column of columns) {
      const name = `${table}.${column.split(" ")[0]}`;
      if (existing.has(name)) continue;
      const add = `ALTER TABLE ${table} ADD COLUMN ${column}`;
      try {
        if (FILL_ADDED[name]) await run([add, FILL_ADDED[name]]);
        else await db.prepare(add).run();
      } catch (error) {
        // Another request can add the column first.
        if (!String(error).includes("duplicate column")) throw error;
      }
    }
  }
  // In one transaction, because a workspace without tickets gets its team only here.
  if (existing.get("work_items.project_id")?.notnull) {
    const found = [...existing].filter(([key]) => key.startsWith("work_items.")).map(([, column]) => column);
    await run([...loosenWork(found), ...PLACE_WORK]);
  }
  // A Worker from before teams can still add tickets during a deploy.
  const unplaced = (await run([...AFTER_ALTER_SQL, UNPLACED_SQL])).at(-1)!;
  if (unplaced.results.length) await run(PLACE_WORK);
}
