-- Share links. A share is a copy of one item, encrypted in the browser under a fresh key that
-- lives only in the link (after the #, which browsers never send), so the server still holds
-- only ciphertext. owner_meta is encrypted under the owner's own key: what was shared, and the
-- link key, so its owner can copy the link again. Chunks live in the blob store under the id.
CREATE TABLE shares (
  id            TEXT PRIMARY KEY,
  owner         TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('clip', 'code', 'note', 'file')),
  meta          BLOB NOT NULL,
  owner_meta    BLOB NOT NULL,
  size          INTEGER NOT NULL,          -- plaintext bytes
  chunks        INTEGER NOT NULL,
  complete      INTEGER NOT NULL DEFAULT 0,
  password      INTEGER NOT NULL DEFAULT 0, -- the key also needs a password (only the browser checks it)
  max_downloads INTEGER NOT NULL DEFAULT 0, -- 0 = no limit
  downloads     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_open_at  INTEGER
);
CREATE INDEX shares_owner ON shares (owner, created_at DESC);
CREATE INDEX shares_expires ON shares (expires_at);
