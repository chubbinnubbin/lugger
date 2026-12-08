-- Lugger's first schema. Item contents live encrypted on disk (internal/blobs);
-- this database holds only ciphertext metadata, sizes and timestamps.

CREATE TABLE users (
  name             TEXT PRIMARY KEY,
  created_at       INTEGER NOT NULL,
  -- the browser's wrapped vault key (JSON, opaque to the server); NULL until set up
  vault            TEXT,
  -- sha256 of the vault token the browser derives from the vault key
  vault_token_hash BLOB,
  vault_updated_at INTEGER,
  last_seen_at     INTEGER
);

CREATE TABLE items (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('clip', 'code', 'note', 'file')),
  meta       BLOB NOT NULL,          -- encrypted JSON: title, name, language, type, device
  size       INTEGER NOT NULL,       -- plaintext bytes
  chunks     INTEGER NOT NULL,
  complete   INTEGER NOT NULL DEFAULT 0,
  pinned     INTEGER NOT NULL DEFAULT 0,
  rev        INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX items_owner_kind ON items (owner, kind, updated_at DESC);
CREATE INDEX items_incomplete ON items (complete, created_at) WHERE complete = 0;

-- Append-only: the triggers below refuse changes and deletes.
CREATE TABLE audit_log (
  id     INTEGER PRIMARY KEY,
  at     INTEGER NOT NULL,
  user   TEXT NOT NULL,
  action TEXT NOT NULL,
  item   TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE TABLE metric_points (
  name  TEXT NOT NULL,
  value REAL NOT NULL,
  at    INTEGER NOT NULL
);
CREATE INDEX metric_points_name_at ON metric_points (name, at);
