CREATE TABLE IF NOT EXISTS paddle_subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT,
  status TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paddle_subscriptions_workspace ON paddle_subscriptions(workspace_id);
