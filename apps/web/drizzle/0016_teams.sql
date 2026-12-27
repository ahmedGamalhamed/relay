ALTER TABLE work_items ADD COLUMN team_id TEXT;
ALTER TABLE work_items ADD COLUMN number INTEGER;
ALTER TABLE work_items ADD COLUMN column_id TEXT;
ALTER TABLE work_items ADD COLUMN repo_changed_at INTEGER;
ALTER TABLE projects ADD COLUMN team_id TEXT;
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
CREATE INDEX IF NOT EXISTS idx_teams_workspace ON teams(workspace_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_keys_key ON team_keys(workspace_id, key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_keys_current ON team_keys(team_id) WHERE current = 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_user ON team_members(team_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_board_columns_name ON board_columns(team_id, name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_former_numbers_number ON former_numbers(team_id, number);
-- project_id can be empty from here on. SQLite can only loosen a column by making the table again.
-- Columns you added to work_items yourself are lost here. Versolle's own upgrade, on its first request, keeps them.
CREATE TABLE work_items_next (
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
  repo_changed_at INTEGER
);
INSERT INTO work_items_next (rowid, id, workspace_id, project_id, parent_id, type, title, body, status, priority, severity, assignee_id, created_by, follows_id, merged_at, merged_pr, merged_url, merge_acted, merge_basis, merge_checked_at, created_at, updated_at, proof, built_by, team_id, number, column_id, repo_changed_at)
SELECT rowid, id, workspace_id, project_id, parent_id, type, title, body, status, priority, severity, assignee_id, created_by, follows_id, merged_at, merged_pr, merged_url, merge_acted, merge_basis, merge_checked_at, created_at, updated_at, proof, built_by, team_id, number, column_id, repo_changed_at FROM work_items;
DROP TABLE work_items;
ALTER TABLE work_items_next RENAME TO work_items;
CREATE INDEX IF NOT EXISTS idx_work_project ON work_items(project_id);
CREATE INDEX IF NOT EXISTS idx_work_status ON work_items(workspace_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_work_number ON work_items(team_id, number);
CREATE INDEX IF NOT EXISTS idx_work_team ON work_items(team_id, status, updated_at);
CREATE INDEX IF NOT EXISTS idx_work_project_status ON work_items(project_id, status, updated_at);
CREATE INDEX IF NOT EXISTS idx_work_follows ON work_items(follows_id) WHERE follows_id IS NOT NULL;
-- Each workspace without a team gets its first one, and each ticket without a team a place in it.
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
