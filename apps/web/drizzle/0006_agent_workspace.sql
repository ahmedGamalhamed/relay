ALTER TABLE projects ADD COLUMN repo_key TEXT;
ALTER TABLE api_tokens ADD COLUMN client_name TEXT;
ALTER TABLE api_tokens ADD COLUMN machine TEXT;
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
CREATE INDEX IF NOT EXISTS idx_notes_workspace ON notes(workspace_id, project_id);
CREATE INDEX IF NOT EXISTS idx_revisions_entity ON revisions(entity_type, entity_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_revisions_workspace ON revisions(workspace_id, changed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_repo_key ON projects(workspace_id, repo_key) WHERE repo_key IS NOT NULL;
