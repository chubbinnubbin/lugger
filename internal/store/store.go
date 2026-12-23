// Package store keeps Lugger's metadata in SQLite.
package store

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrationFS embed.FS

var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("conflict")
	ErrExists   = errors.New("already exists")
)

// Store wraps the SQLite database.
type Store struct {
	DB   *sql.DB
	Path string
}

// renameFromFerry moves a database made under the app's first name (Ferry) to lugger.db,
// together with its WAL files and backups, so an upgrade keeps everything.
func renameFromFerry(dir string) error {
	old := filepath.Join(dir, "ferry.db")
	if _, err := os.Stat(filepath.Join(dir, "lugger.db")); err == nil {
		return nil
	}
	if _, err := os.Stat(old); err != nil {
		return nil
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Rename(old+suffix, filepath.Join(dir, "lugger.db"+suffix)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	backups, _ := filepath.Glob(filepath.Join(dir, "backups", "ferry-*.db"))
	for _, b := range backups {
		os.Rename(b, filepath.Join(filepath.Dir(b), "lugger-"+strings.TrimPrefix(filepath.Base(b), "ferry-")))
	}
	return nil
}

// Open opens (creating if needed) the database in dir and runs pending migrations.
func Open(ctx context.Context, dir string) (*Store, error) {
	if err := renameFromFerry(dir); err != nil {
		return nil, fmt.Errorf("moving ferry.db to lugger.db: %w", err)
	}
	path := filepath.Join(dir, "lugger.db")
	dsn := "file:" + path + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	db.SetConnMaxIdleTime(5 * time.Minute)
	s := &Store{DB: db, Path: path}
	if err := s.migrate(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.DB.Close() }

// Migration is one numbered schema file.
type Migration struct {
	Version int
	Name    string
	SQL     string
}

// Migrations lists the migrations this build ships, oldest first.
func Migrations() ([]Migration, error) {
	entries, err := fs.ReadDir(migrationFS, "migrations")
	if err != nil {
		return nil, err
	}
	var out []Migration
	for _, e := range entries {
		base := strings.TrimSuffix(e.Name(), ".sql")
		num, name, ok := strings.Cut(base, "_")
		if !ok {
			return nil, fmt.Errorf("migration %s: want NNNN_name.sql", e.Name())
		}
		v, err := strconv.Atoi(num)
		if err != nil {
			return nil, fmt.Errorf("migration %s: %w", e.Name(), err)
		}
		b, err := migrationFS.ReadFile("migrations/" + e.Name())
		if err != nil {
			return nil, err
		}
		out = append(out, Migration{Version: v, Name: name, SQL: string(b)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version < out[j].Version })
	return out, nil
}

func (s *Store) migrate(ctx context.Context) error {
	if _, err := s.DB.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)`); err != nil {
		return err
	}
	ms, err := Migrations()
	if err != nil {
		return err
	}
	for _, m := range ms {
		var n int
		if err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM schema_migrations WHERE version = ?`, m.Version).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			continue
		}
		tx, err := s.DB.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, m.SQL); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %04d_%s: %w", m.Version, m.Name, err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
			m.Version, m.Name, time.Now().Unix()); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// AppliedMigrations returns how many migrations are recorded.
func (s *Store) AppliedMigrations(ctx context.Context) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM schema_migrations`).Scan(&n)
	return n, err
}

// ---- users and vaults ----

// User is one signed-in person.
type User struct {
	Name           string
	Vault          string // empty until set up
	VaultTokenHash []byte
}

// TouchUser creates the user row if needed and returns it.
func (s *Store) TouchUser(ctx context.Context, name string) (*User, error) {
	now := time.Now().Unix()
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO users (name, created_at, last_seen_at) VALUES (?, ?, ?)
		ON CONFLICT (name) DO UPDATE SET last_seen_at = excluded.last_seen_at
		WHERE users.last_seen_at IS NULL OR users.last_seen_at < excluded.last_seen_at - 60`, name, now, now); err != nil {
		return nil, err
	}
	u := &User{Name: name}
	var vault sql.NullString
	err := s.DB.QueryRowContext(ctx, `SELECT vault, vault_token_hash FROM users WHERE name = ?`, name).Scan(&vault, &u.VaultTokenHash)
	if err != nil {
		return nil, err
	}
	u.Vault = vault.String
	return u, nil
}

// HashToken is how vault tokens are stored.
func HashToken(token []byte) []byte {
	h := sha256.Sum256(token)
	return h[:]
}

// TokenOK reports whether token matches the user's vault token.
func (u *User) TokenOK(token []byte) bool {
	if len(u.VaultTokenHash) == 0 || len(token) == 0 {
		return false
	}
	return subtle.ConstantTimeCompare(HashToken(token), u.VaultTokenHash) == 1
}

// CreateVault sets a new user's vault. ErrExists if one is already set.
func (s *Store) CreateVault(ctx context.Context, user, vault string, token []byte) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE users SET vault = ?, vault_token_hash = ?, vault_updated_at = ? WHERE name = ? AND vault IS NULL`,
		vault, HashToken(token), time.Now().Unix(), user)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrExists
	}
	return nil
}

// ReplaceVault re-wraps the vault key (new passphrase). The token does not change.
func (s *Store) ReplaceVault(ctx context.Context, user, vault string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE users SET vault = ?, vault_updated_at = ? WHERE name = ? AND vault IS NOT NULL`,
		vault, time.Now().Unix(), user)
	return err
}

// ResetUser deletes a user's vault and every item; returns the deleted item ids.
func (s *Store) ResetUser(ctx context.Context, user string) ([]string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT id FROM items WHERE owner = ? UNION ALL SELECT id FROM shares WHERE owner = ?`, user, user)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if _, err := tx.ExecContext(ctx, `DELETE FROM items WHERE owner = ?`, user); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE owner = ?`, user); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM shares WHERE owner = ?`, user); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET vault = NULL, vault_token_hash = NULL, vault_updated_at = ? WHERE name = ?`, time.Now().Unix(), user); err != nil {
		return nil, err
	}
	return ids, tx.Commit()
}

// ---- items ----

// Item is one clipboard entry, snippet, note or file. Meta is ciphertext.
type Item struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Meta      []byte `json:"meta"`
	Size      int64  `json:"size"`
	Chunks    int    `json:"chunks"`
	Complete  bool   `json:"complete"`
	Pinned    bool   `json:"pinned"`
	Rev       int    `json:"rev"`
	CreatedAt int64  `json:"created"`
	UpdatedAt int64  `json:"updated"`
	Folder    string `json:"folder,omitempty"` // files only; "" = top level
}

const itemCols = `id, kind, meta, size, chunks, complete, pinned, rev, created_at, updated_at, coalesce(folder, '')`

func scanItem(sc interface{ Scan(...any) error }) (*Item, error) {
	it := &Item{}
	err := sc.Scan(&it.ID, &it.Kind, &it.Meta, &it.Size, &it.Chunks, &it.Complete, &it.Pinned, &it.Rev, &it.CreatedAt, &it.UpdatedAt, &it.Folder)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return it, err
}

// ListItems returns a user's complete items of one kind (all kinds when kind is ""), newest first.
func (s *Store) ListItems(ctx context.Context, owner, kind string) ([]*Item, error) {
	q := `SELECT ` + itemCols + ` FROM items WHERE owner = ? AND complete = 1`
	args := []any{owner}
	if kind != "" {
		q += ` AND kind = ?`
		args = append(args, kind)
	}
	q += ` ORDER BY updated_at DESC, id`
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Item{}
	for rows.Next() {
		it, err := scanItem(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// GetItem returns one of the owner's items, complete or not.
func (s *Store) GetItem(ctx context.Context, owner, id string) (*Item, error) {
	return scanItem(s.DB.QueryRowContext(ctx, `SELECT `+itemCols+` FROM items WHERE owner = ? AND id = ?`, owner, id))
}

// CreateItem records a new item. ErrExists if the id is taken.
func (s *Store) CreateItem(ctx context.Context, owner string, it *Item) error {
	now := time.Now().UnixMilli()
	it.CreatedAt, it.UpdatedAt, it.Rev = now, now, 1
	// Items and shares keep their chunks in one blob namespace: an id must be free in both.
	res, err := s.DB.ExecContext(ctx, `INSERT INTO items (id, owner, kind, meta, size, chunks, complete, pinned, rev, created_at, updated_at, folder)
		SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM shares WHERE id = ?)`,
		it.ID, owner, it.Kind, it.Meta, it.Size, it.Chunks, it.Complete, it.Pinned, now, now, nullable(it.Folder), it.ID)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return ErrExists
		}
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrExists
	}
	return nil
}

// CompleteItem marks an upload finished.
func (s *Store) CompleteItem(ctx context.Context, owner, id string) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE items SET complete = 1, updated_at = ? WHERE owner = ? AND id = ? AND complete = 0`,
		time.Now().UnixMilli(), owner, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// UpdateItem replaces meta (and size/rev when the body changed) if rev still matches.
func (s *Store) UpdateItem(ctx context.Context, owner, id string, wantRev int, meta []byte, size int64, bodyChanged bool) (*Item, error) {
	newRev := wantRev
	if bodyChanged {
		newRev++
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE items SET meta = ?, size = ?, rev = ?, updated_at = ? WHERE owner = ? AND id = ? AND rev = ? AND complete = 1`,
		meta, size, newRev, time.Now().UnixMilli(), owner, id, wantRev)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if _, err := s.GetItem(ctx, owner, id); err != nil {
			return nil, err
		}
		return nil, ErrConflict
	}
	return s.GetItem(ctx, owner, id)
}

// SetPinned pins or unpins an item.
func (s *Store) SetPinned(ctx context.Context, owner, id string, pinned bool) (*Item, error) {
	res, err := s.DB.ExecContext(ctx, `UPDATE items SET pinned = ? WHERE owner = ? AND id = ?`, pinned, owner, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.GetItem(ctx, owner, id)
}

// DeleteItem removes one item row.
func (s *Store) DeleteItem(ctx context.Context, owner, id string) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM items WHERE owner = ? AND id = ?`, owner, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteUnpinned removes a user's unpinned items of one kind and returns their ids.
func (s *Store) DeleteUnpinned(ctx context.Context, owner, kind string) ([]string, error) {
	return s.deleteWhere(ctx, `owner = ? AND kind = ? AND pinned = 0`, owner, kind)
}

// DeleteExpired removes unpinned clips older than cutoff and uploads abandoned before staleBefore.
func (s *Store) DeleteExpired(ctx context.Context, clipCutoff time.Time, staleBefore time.Time) ([]string, error) {
	var ids []string
	if !clipCutoff.IsZero() {
		got, err := s.deleteWhere(ctx, `kind = 'clip' AND pinned = 0 AND updated_at < ?`, clipCutoff.UnixMilli())
		if err != nil {
			return nil, err
		}
		ids = append(ids, got...)
	}
	got, err := s.deleteWhere(ctx, `complete = 0 AND created_at < ?`, staleBefore.UnixMilli())
	return append(ids, got...), err
}

func (s *Store) deleteWhere(ctx context.Context, where string, args ...any) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `DELETE FROM items WHERE `+where+` RETURNING id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// AllItemIDs returns every item and share id (for removing orphaned blobs).
func (s *Store) AllItemIDs(ctx context.Context) (map[string]bool, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM items UNION ALL SELECT id FROM shares`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// UsedBytes is the plaintext size of everything a user stores, share-link copies included.
func (s *Store) UsedBytes(ctx context.Context, owner string) (int64, error) {
	var n sql.NullInt64
	err := s.DB.QueryRowContext(ctx, `SELECT (SELECT coalesce(sum(size), 0) FROM items WHERE owner = ?) + (SELECT coalesce(sum(size), 0) FROM shares WHERE owner = ?)`, owner, owner).Scan(&n)
	return n.Int64, err
}

// ---- audit ----

// Audit appends one audit record.
func (s *Store) Audit(ctx context.Context, user, action, item, detail string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO audit_log (at, user, action, item, detail) VALUES (?, ?, ?, ?, ?)`,
		time.Now().UnixMilli(), user, action, item, detail)
	return err
}

// ---- metrics and About ----

// RecordMetric stores one hourly reading.
func (s *Store) RecordMetric(ctx context.Context, name string, value float64, at time.Time) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO metric_points (name, value, at) VALUES (?, ?, ?)`, name, value, at.Unix())
	return err
}

// PruneMetrics drops readings older than cutoff.
func (s *Store) PruneMetrics(ctx context.Context, cutoff time.Time) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM metric_points WHERE at < ?`, cutoff.Unix())
	return err
}

// Point is one metric reading.
type Point struct {
	At    int64   `json:"at"`
	Value float64 `json:"value"`
}

// Series returns a metric's readings since a time, oldest first.
func (s *Store) Series(ctx context.Context, name string, since time.Time) ([]Point, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT at, value FROM metric_points WHERE name = ? AND at >= ? ORDER BY at`, name, since.Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Point{}
	for rows.Next() {
		var p Point
		if err := rows.Scan(&p.At, &p.Value); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// KindCount is how many items and bytes of one kind exist.
type KindCount struct {
	Kind  string `json:"kind"`
	Items int64  `json:"items"`
	Bytes int64  `json:"bytes"`
}

// Counts returns item totals per kind across all users, and the number of users.
func (s *Store) Counts(ctx context.Context) ([]KindCount, int64, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT kind, count(*), coalesce(sum(size), 0) FROM items WHERE complete = 1 GROUP BY kind ORDER BY kind`)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []KindCount{}
	for rows.Next() {
		var k KindCount
		if err := rows.Scan(&k.Kind, &k.Items, &k.Bytes); err != nil {
			return nil, 0, err
		}
		out = append(out, k)
	}
	var users int64
	if err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM users`).Scan(&users); err != nil {
		return nil, 0, err
	}
	return out, users, rows.Err()
}

// SizeBytes is the database file size, WAL included.
func (s *Store) SizeBytes(ctx context.Context) (int64, error) {
	var pages, size int64
	if err := s.DB.QueryRowContext(ctx, `PRAGMA page_count`).Scan(&pages); err != nil {
		return 0, err
	}
	if err := s.DB.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&size); err != nil {
		return 0, err
	}
	return pages * size, nil
}

// SQLiteVersion returns the engine version.
func (s *Store) SQLiteVersion(ctx context.Context) (string, error) {
	var v string
	err := s.DB.QueryRowContext(ctx, `SELECT sqlite_version()`).Scan(&v)
	return v, err
}

// Ping checks the database answers.
func (s *Store) Ping(ctx context.Context) error {
	var one int
	return s.DB.QueryRowContext(ctx, `SELECT 1`).Scan(&one)
}

// ---- settings and storage ----

// Settings returns every stored setting.
func (s *Store) Settings(ctx context.Context) (map[string]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT key, value FROM settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

// SetSettings saves several settings in one transaction.
func (s *Store) SetSettings(ctx context.Context, by string, kv map[string]string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	for k, v := range kv {
		if _, err := tx.ExecContext(ctx, `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
			ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`, k, v, now, by); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UserQuota is a person's own allowance: nil = default, 0 = unlimited.
func (s *Store) UserQuota(ctx context.Context, user string) (*int64, error) {
	var q sql.NullInt64
	err := s.DB.QueryRowContext(ctx, `SELECT quota_bytes FROM users WHERE name = ?`, user).Scan(&q)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil || !q.Valid {
		return nil, err
	}
	return &q.Int64, nil
}

// SetUserQuota sets (or with nil clears) a person's own allowance.
func (s *Store) SetUserQuota(ctx context.Context, user string, quota *int64) error {
	var v any
	if quota != nil {
		v = *quota
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE users SET quota_bytes = ? WHERE name = ?`, v, user)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// TotalBytes is the plaintext size of everything stored, all people, unfinished uploads included.
func (s *Store) TotalBytes(ctx context.Context) (int64, error) {
	var n sql.NullInt64
	err := s.DB.QueryRowContext(ctx, `SELECT (SELECT coalesce(sum(size), 0) FROM items) + (SELECT coalesce(sum(size), 0) FROM shares)`).Scan(&n)
	return n.Int64, err
}

// UserUsage is one person's storage use.
type UserUsage struct {
	User     string `json:"user"`
	Items    int64  `json:"items"`
	Files    int64  `json:"files"`
	Bytes    int64  `json:"bytes"`
	Quota    *int64 `json:"quota"` // own allowance; null = default
	LastSeen int64  `json:"lastSeen"`
}

// Usage lists every person with what they store, biggest first.
func (s *Store) Usage(ctx context.Context) ([]UserUsage, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT u.name, count(i.id), coalesce(sum(i.kind = 'file'), 0),
		coalesce(sum(i.size), 0) + (SELECT coalesce(sum(size), 0) FROM shares sh WHERE sh.owner = u.name) AS bytes,
		u.quota_bytes, coalesce(u.last_seen_at, 0)
		FROM users u LEFT JOIN items i ON i.owner = u.name
		GROUP BY u.name ORDER BY bytes DESC, u.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserUsage{}
	for rows.Next() {
		var u UserUsage
		var q sql.NullInt64
		if err := rows.Scan(&u.User, &u.Items, &u.Files, &u.Bytes, &q, &u.LastSeen); err != nil {
			return nil, err
		}
		if q.Valid {
			u.Quota = &q.Int64
		}
		out = append(out, u)
	}
	return out, rows.Err()
}
