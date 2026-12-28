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
CREATE INDEX IF NOT EXISTS idx_requests_state ON requests(state);
CREATE INDEX IF NOT EXISTS idx_requests_workspace ON requests(workspace_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_reports_day ON request_reports(request_id, workspace_id, day);
CREATE INDEX IF NOT EXISTS idx_request_reports_workspace ON request_reports(workspace_id, day);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_answers_ticket ON request_answers(request_id, workspace_id, ticket_id);
ALTER TABLE workspaces ADD COLUMN requests_off_at INTEGER;
ALTER TABLE workspaces ADD COLUMN requests_notice_closed_at INTEGER;
