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
CREATE UNIQUE INDEX IF NOT EXISTS idx_topics_name ON topics(workspace_id, name);
ALTER TABLE notes ADD COLUMN topic_id TEXT;
CREATE INDEX IF NOT EXISTS idx_notes_topic ON notes(topic_id) WHERE topic_id IS NOT NULL;
