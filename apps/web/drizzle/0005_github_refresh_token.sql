ALTER TABLE users ADD COLUMN github_refresh_token TEXT;
ALTER TABLE users ADD COLUMN github_token_expires_at INTEGER;
ALTER TABLE users ADD COLUMN github_refresh_token_expires_at INTEGER;
ALTER TABLE users ADD COLUMN github_refresh_lock_until INTEGER;
