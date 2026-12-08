-- Profiles (name and email from SSO, look preferences that follow the person) and API tokens.
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN prefs TEXT;

-- An API token is lgt_<id>_<secret>. The server never sees the secret: the client derives
-- an auth value (stored here as SHA-256) and a wrapping key that unlocks `wrapped`
-- (the person's vault key, wrapped in their browser when the token was made).
CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  auth_hash    BLOB NOT NULL,
  wrapped      TEXT NOT NULL,
  can_write    INTEGER NOT NULL DEFAULT 0,
  kinds        TEXT NOT NULL,              -- comma list: clip,code,note,file
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  rotated_at   INTEGER,
  last_used_at INTEGER,
  last_used_ip TEXT,
  expires_at   INTEGER NOT NULL DEFAULT 0, -- 0 = never
  revoked_at   INTEGER
);
CREATE INDEX api_tokens_owner ON api_tokens (owner, created_at DESC);
