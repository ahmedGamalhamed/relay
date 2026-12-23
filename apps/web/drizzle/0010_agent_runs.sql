ALTER TABLE projects ADD COLUMN required_checks TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN require_proof INTEGER NOT NULL DEFAULT 0;
ALTER TABLE work_items ADD COLUMN proof TEXT;
ALTER TABLE work_items ADD COLUMN built_by TEXT;
ALTER TABLE sessions ADD COLUMN run_id TEXT;
ALTER TABLE handoffs ADD COLUMN facts TEXT;
ALTER TABLE handoffs ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0;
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(workspace_id, agent_session_id, agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(workspace_id, project_id, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_agent_runs_folder ON agent_runs(workspace_id, folder_hash, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_agent_runs_work ON agent_runs(work_item_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_taskless ON agent_runs(work_item_id, last_seen_at, id) WHERE work_item_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_run_checks_once ON run_checks(run_id, tool_use_id, check_id);
CREATE INDEX IF NOT EXISTS idx_run_checks_work ON run_checks(work_item_id, ran_at);
