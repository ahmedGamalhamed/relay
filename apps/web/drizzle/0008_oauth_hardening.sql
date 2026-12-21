ALTER TABLE api_tokens ADD COLUMN refresh_expires_at INTEGER;
ALTER TABLE oauth_clients ADD COLUMN registered_from TEXT;
ALTER TABLE oauth_clients ADD COLUMN last_token_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_api_tokens_client ON api_tokens(oauth_client_id) WHERE oauth_client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_oauth_clients_from ON oauth_clients(registered_from, created_at) WHERE registered_from IS NOT NULL;
