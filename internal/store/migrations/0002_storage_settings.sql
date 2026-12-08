-- Storage limits an admin can change in Settings › Storage (environment variables are the defaults).
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

-- Per-person storage allowance in bytes. NULL = the default for everyone, 0 = no limit.
ALTER TABLE users ADD COLUMN quota_bytes INTEGER;
