package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Folder groups files. Meta is ciphertext (the name); the server sees only the tree.
type Folder struct {
	ID        string `json:"id"`
	Parent    string `json:"parent,omitempty"` // "" = top level
	Meta      []byte `json:"meta"`
	CreatedAt int64  `json:"created"`
	UpdatedAt int64  `json:"updated"`
}

// MaxFolders caps how many folders one person can have.
const MaxFolders = 10000

// MaxFolderDepth caps nesting, so paths stay sane and the tree walks stay cheap.
const MaxFolderDepth = 32

// ErrBadParent means the parent doesn't exist or the move would put a folder inside itself.
var ErrBadParent = errors.New("bad parent")

// ErrTooMany means the folder limit is reached.
var ErrTooMany = errors.New("too many folders")

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

const folderCols = `id, coalesce(parent, ''), meta, created_at, updated_at`

func scanFolder(sc interface{ Scan(...any) error }) (*Folder, error) {
	f := &Folder{}
	err := sc.Scan(&f.ID, &f.Parent, &f.Meta, &f.CreatedAt, &f.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return f, err
}

// ListFolders returns all of a user's folders.
func (s *Store) ListFolders(ctx context.Context, owner string) ([]*Folder, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+folderCols+` FROM folders WHERE owner = ? ORDER BY created_at, id`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Folder{}
	for rows.Next() {
		f, err := scanFolder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// GetFolder returns one of the owner's folders.
func (s *Store) GetFolder(ctx context.Context, owner, id string) (*Folder, error) {
	return scanFolder(s.DB.QueryRowContext(ctx, `SELECT `+folderCols+` FROM folders WHERE owner = ? AND id = ?`, owner, id))
}

type querier interface {
	QueryRowContext(ctx context.Context, q string, args ...any) *sql.Row
}

// depth is how many folders deep id is (1 = top level), checking it belongs to owner.
// ErrBadParent if it doesn't exist or isn't theirs.
func depth(ctx context.Context, q querier, owner, id string) (int, error) {
	var n int
	err := q.QueryRowContext(ctx, `WITH RECURSIVE up(id, parent, n) AS (
		SELECT id, parent, 1 FROM folders WHERE owner = ? AND id = ?
		UNION ALL SELECT f.id, f.parent, up.n + 1 FROM folders f JOIN up ON f.id = up.parent WHERE up.n <= ?
	) SELECT coalesce(max(n), 0) FROM up`, owner, id, MaxFolderDepth+1).Scan(&n)
	if err != nil {
		return 0, err
	}
	if n == 0 {
		return 0, ErrBadParent
	}
	return n, nil
}

// height is how many levels a folder's subtree has (1 = no subfolders).
func height(ctx context.Context, q querier, id string) (int, error) {
	var n int
	err := q.QueryRowContext(ctx, `WITH RECURSIVE down(id, n) AS (
		SELECT id, 1 FROM folders WHERE id = ?
		UNION ALL SELECT f.id, down.n + 1 FROM folders f JOIN down ON f.parent = down.id WHERE down.n <= ?
	) SELECT coalesce(max(n), 0) FROM down`, id, MaxFolderDepth+1).Scan(&n)
	return n, err
}

// CheckFolder reports ErrBadParent unless id is "" or one of owner's folders.
func (s *Store) CheckFolder(ctx context.Context, owner, id string) error {
	if id == "" {
		return nil
	}
	_, err := s.GetFolder(ctx, owner, id)
	if errors.Is(err, ErrNotFound) {
		return ErrBadParent
	}
	return err
}

// CreateFolder adds a folder. ErrExists if the id is taken, ErrBadParent if parent isn't theirs.
func (s *Store) CreateFolder(ctx context.Context, owner string, f *Folder) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM folders WHERE owner = ?`, owner).Scan(&count); err != nil {
		return err
	}
	if count >= MaxFolders {
		return ErrTooMany
	}
	if f.Parent != "" {
		d, err := depth(ctx, tx, owner, f.Parent)
		if err != nil {
			return err
		}
		if d >= MaxFolderDepth {
			return ErrBadParent
		}
	}
	now := time.Now().UnixMilli()
	f.CreatedAt, f.UpdatedAt = now, now
	_, err = tx.ExecContext(ctx, `INSERT INTO folders (id, owner, parent, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		f.ID, owner, nullable(f.Parent), f.Meta, now, now)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return ErrExists
		}
		return err
	}
	return tx.Commit()
}

// UpdateFolder renames (meta != nil) and/or moves (parent != nil; "" = top level) a folder.
// A folder can't move into itself or anything inside it.
func (s *Store) UpdateFolder(ctx context.Context, owner, id string, meta []byte, parent *string) (*Folder, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	cur, err := scanFolder(tx.QueryRowContext(ctx, `SELECT `+folderCols+` FROM folders WHERE owner = ? AND id = ?`, owner, id))
	if err != nil {
		return nil, err
	}
	if meta == nil {
		meta = cur.Meta
	}
	newParent := cur.Parent
	if parent != nil && *parent != cur.Parent {
		newParent = *parent
		if newParent != "" {
			if newParent == id {
				return nil, ErrBadParent
			}
			// Walk up from the new parent: meeting id means it's inside the folder being moved.
			var inside int
			if err := tx.QueryRowContext(ctx, `WITH RECURSIVE up(id, parent) AS (
				SELECT id, parent FROM folders WHERE owner = ? AND id = ?
				UNION SELECT f.id, f.parent FROM folders f JOIN up ON f.id = up.parent
			) SELECT count(*) FROM up WHERE id = ?`, owner, newParent, id).Scan(&inside); err != nil {
				return nil, err
			}
			if inside > 0 {
				return nil, ErrBadParent
			}
			d, err := depth(ctx, tx, owner, newParent)
			if err != nil {
				return nil, err
			}
			hgt, err := height(ctx, tx, id)
			if err != nil {
				return nil, err
			}
			if d+hgt > MaxFolderDepth {
				return nil, ErrBadParent
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE folders SET meta = ?, parent = ?, updated_at = ? WHERE owner = ? AND id = ?`,
		meta, nullable(newParent), time.Now().UnixMilli(), owner, id); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetFolder(ctx, owner, id)
}

// DeleteFolder removes a folder, everything under it, and the files in them.
// Returns the deleted folder ids and file ids (so their chunks can be removed).
func (s *Store) DeleteFolder(ctx context.Context, owner, id string) (folders, files []string, err error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	const tree = `WITH RECURSIVE sub(id) AS (
		SELECT id FROM folders WHERE owner = ? AND id = ?
		UNION SELECT f.id FROM folders f JOIN sub ON f.parent = sub.id
	) `
	ids := func(q string, args ...any) ([]string, error) {
		rows, err := tx.QueryContext(ctx, q, args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				return nil, err
			}
			out = append(out, v)
		}
		return out, rows.Err()
	}
	if folders, err = ids(tree+`SELECT id FROM sub`, owner, id); err != nil {
		return nil, nil, err
	}
	if len(folders) == 0 {
		return nil, nil, ErrNotFound
	}
	if files, err = ids(tree+`SELECT id FROM items WHERE owner = ? AND folder IN (SELECT id FROM sub)`, owner, id, owner); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, tree+`DELETE FROM items WHERE owner = ? AND folder IN (SELECT id FROM sub)`, owner, id, owner); err != nil {
		return nil, nil, err
	}
	// Children go with the parent (ON DELETE CASCADE).
	if _, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE owner = ? AND id = ?`, owner, id); err != nil {
		return nil, nil, err
	}
	return folders, files, tx.Commit()
}

// MoveItem puts a file in a folder ("" = top level).
func (s *Store) MoveItem(ctx context.Context, owner, id, folder string) (*Item, error) {
	res, err := s.DB.ExecContext(ctx, `UPDATE items SET folder = ? WHERE owner = ? AND id = ? AND kind = 'file'
		AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE owner = ? AND id = ?))`,
		nullable(folder), owner, id, nullable(folder), owner, folder)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if _, err := s.GetItem(ctx, owner, id); err != nil {
			return nil, err
		}
		return nil, ErrBadParent
	}
	return s.GetItem(ctx, owner, id)
}
