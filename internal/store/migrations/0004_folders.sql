-- Folders for Files. A folder's name is encrypted in `meta` like an item's; the server only
-- sees which folder holds what. Deleting a folder deletes what is inside it (done in Go, so
-- the encrypted chunk files go too).
CREATE TABLE folders (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,
  parent     TEXT REFERENCES folders(id) ON DELETE CASCADE, -- NULL = top level
  meta       BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX folders_owner_parent ON folders (owner, parent);

ALTER TABLE items ADD COLUMN folder TEXT REFERENCES folders(id) ON DELETE SET NULL;
CREATE INDEX items_folder ON items (folder) WHERE folder IS NOT NULL;
